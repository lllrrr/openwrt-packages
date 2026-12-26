-- zora/traffic.lua — 双源精确流量统计 (直连/代理 × 入站/出站 × 每日/设备)、
--                    分时限速、单机连接数保护、系统健康与 STUN 自检
--
-- 设计要点:
--   1) 零重复双源融合 + 冷启动基线保护:
--      - 首次采集(无基线文件或超过 120s 未采样)仅建立快照基线，不把旧连接历史累计字节灌入今日流量
--      - 直连流量: 扫描 /proc/net/nf_conntrack (排除 LAN/组播/本机; 实测与 honk 零 4 元组重叠)
--      - 代理流量: 复用 honk_poll 已拉取的 /api/v1/connections 响应 (limit=1000)
--      - 同时记录物理 pppoe-wan rx_bytes/tx_bytes 增量作为基准对比，验证统计覆盖率
--   2) 零闪存磨损 + 跨 rpcd 进程无状态一致性:
--      - 1 秒采样状态与速率、capped、flush 时间戳全部保存在 /tmp (tmpfs)
--      - 仅在 tick() (约每分钟) 原子刷盘到 /etc/zora/traffic_history.json
--   3) 与 fw4 / zora_block / zora_tag / QoSmate 完全隔离:
--      - 限速与连接数保护独立写在 table inet zora_limit
--        (/usr/share/nftables.d/ruleset-post/92-zora-limit.nft)

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"

local M = {}
local D = {}

local LIVE_FILE      = "/tmp/zora-traffic-live.json"
local HONK_CT_FILE   = "/tmp/zora-traffic-honk.json"
local NF_CT_FILE     = "/tmp/zora-traffic-ct.json"
local CT_APP_FILE    = "/tmp/zora-ct-app.json"
local WAN_CT_FILE    = "/tmp/zora-traffic-wan.json"
local HIST_TMP       = "/tmp/zora-traffic-hist.json"
local FLUSH_TS_FILE  = "/tmp/zora-traffic-flush.ts"
local LAN_CACHE_FILE = "/tmp/zora-lan.json"
local LOCK_FILE      = "/tmp/zora-traffic.lock"
local HIST_FILE      = "/etc/zora/traffic_history.json"
local LIMIT_FILE     = "/etc/zora/limits.json"
local LIMIT_NFT      = "/usr/share/nftables.d/ruleset-post/92-zora-limit.nft"
local ALERT_STATE    = "/etc/zora/alert_state.json"
local ALERT_CFG_FILE = "/etc/zora/alert_cfg.json"
local CPU_STAT_FILE  = "/tmp/zora-cpu-stat"
local WAN_PULSE_FILE = "/tmp/zora-wan-pulse.json"
local WAN_PULSE_ALT  = "/tmp/zora-wanpulse.json"
local STUN_CACHE     = "/tmp/zora-stun-cache.json"

local RRD = {
	MINS_TMP       = "/tmp/zora-traffic-mins.json",
	MINCUR_TMP     = "/tmp/zora-traffic-mincur.json",
	MINS_FILE      = "/etc/zora/traffic_mins.json",
	MINS_MAX       = 10080, -- 7 days of 1m buckets
	MINS_FLUSH_SEC = 900,   -- 15 min flash checkpoint
	HOURS_MAX      = 720,   -- 30 days of 1h buckets
	DAYS_MAX       = 90,    -- 90 days of 1d buckets
}

local _hist_mem = nil
local _gw_static = nil
local _df_cache = nil

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function shq(v)
	if D.shq then return D.shq(v) end
	return jsonm.shq(v)
end

local function read_raw(path)
	if D.read_all then return D.read_all(path) end
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*a")
	f:close()
	return s
end

local function load_json(path, fallback)
	local f = io.open(path, "r")
	if not f then return fallback() end
	local raw = f:read("*a") or ""
	f:close()
	if raw == "" then return fallback() end
	local ok, v = pcall(jsonc.parse, raw)
	if ok and type(v) == "table" then return v end
	return fallback()
end

local function save_json(path, tbl)
	local dir = path:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) end
	local tmp = path .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w")
	if not f then return false end
	local ok, enc = pcall(jsonc.stringify, tbl)
	if not ok or not enc then f:close(); os.remove(tmp); return false end
	local okw = f:write(enc)
	local okc = f:close()
	if not okw or okc == false then os.remove(tmp); return false end
	if not os.rename(tmp, path) then os.remove(tmp); return false end
	return true
end

local function with_lock(fn, retry)
	local fd = nixio.open(D.LOCK_FILE or LOCK_FILE, "w+")
	if not fd then return nil end
	local locked = fd:lock("tlock")
	if not locked and retry then
		local deadline = os.time() + 2
		while not locked and os.time() < deadline do
			nixio.nanosleep(0, 20000000)
			locked = fd:lock("tlock")
		end
	end
	if not locked then
		fd:close()
		return nil
	end
	local ok, res = pcall(fn)
	fd:lock("ulock")
	fd:close()
	if not ok then return nil end
	return res
end

local function read_num(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*l")
	f:close()
	return tonumber(s)
end

local function is_private_or_special(ip)
	if not ip then return true end
	local a, b = ip:match("^(%d+)%.(%d+)%.")
	a, b = tonumber(a), tonumber(b)
	if not a then return true end
	if a == 10 or a == 127 or a == 0 then return true end
	if a == 192 and b == 168 then return true end
	if a == 172 and b >= 16 and b <= 31 then return true end
	if a == 100 and b >= 64 and b <= 127 then return true end
	if a == 169 and b == 254 then return true end
	if a >= 224 then return true end
	return false
end

local function get_lan_info(now)
	now = now or os.time()
	local c = load_json(LAN_CACHE_FILE, function() return nil end)
	if c and c.ts and (now - (tonumber(c.ts) or 0)) < 60 and c.ip and c.prefix then
		return c.ip, c.prefix
	end
	local ip = sys.exec("uci -q get network.lan.ipaddr 2>/dev/null") or ""
	ip = ip:match("(%d+%.%d+%.%d+%.%d+)")
	if not ip then
		ip = (sys.exec("ip -4 addr show dev br-lan 2>/dev/null") or ""):match("inet%s+(%d+%.%d+%.%d+%.%d+)") or "192.168.1.1"
	end
	local p = (D.lan_prefix and D.lan_prefix()) or ip:match("^(%d+%.%d+%.%d+%.)")
	if p and not p:match("%.$") then p = p .. "." end
	p = p or "192.168.1."
	save_json(LAN_CACHE_FILE, { ts = now, ip = ip, prefix = p })
	return ip, p
end

local function valid_lan_ip(ip, r_ip)
	local a, b, c, d = tostring(ip or ""):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	local norm = string.format("%d.%d.%d.%d", a, b, c, d)
	if norm == r_ip then return nil end
	if a == 0 or a == 127 or a >= 224 then return nil end
	return norm
end

local function arp_mac_to_ip()
	local m = {}
	local f = io.open("/proc/net/arp", "r")
	if f then
		local first = true
		for line in f:lines() do
			if first then first = false
			else
				local ip, _, _, mac = line:match("^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)")
				if ip and mac and mac ~= "00:00:00:00:00:00" then
					m[mac:lower()] = ip
				end
			end
		end
		f:close()
	end
	return m
end

local function load_hist()
	if _hist_mem then return _hist_mem end
	local htmp = D.HIST_TMP or HIST_TMP
	local hfile = D.HIST_FILE or HIST_FILE
	local h = load_json(htmp, function()
		return load_json(hfile, function()
			return { hours = {}, days = {}, updated = 0 }
		end)
	end)
	if type(h.hours) ~= "table" then h.hours = {} end
	if type(h.days) ~= "table" then h.days = {} end
	_hist_mem = h
	return h
end

local function prune_ring(tbl, keep)
	local keys = {}
	for k in pairs(tbl) do keys[#keys + 1] = k end
	if #keys <= keep then return end
	table.sort(keys)
	for i = 1, #keys - keep do tbl[keys[i]] = nil end
end

local function add_bucket(bucket, ip, dup_u, dup_d, pup_u, pup_d)
	bucket.du = (bucket.du or 0) + dup_u
	bucket.dd = (bucket.dd or 0) + dup_d
	bucket.pu = (bucket.pu or 0) + pup_u
	bucket.pd = (bucket.pd or 0) + pup_d
	if not bucket.dev then bucket.dev = {} end
	local d = bucket.dev[ip]
	if not d then d = { 0, 0, 0, 0 }; bucket.dev[ip] = d end -- {du, dd, pu, pd}
	d[1] = d[1] + dup_u
	d[2] = d[2] + dup_d
	d[3] = d[3] + pup_u
	d[4] = d[4] + pup_d
end

function RRD.load_mins()
	local mtmp = D.MINS_TMP or RRD.MINS_TMP
	local mfile = D.MINS_FILE or RRD.MINS_FILE
	local doc = load_json(mtmp, function()
		return load_json(mfile, function()
			return { v = 1, last_flush = 0, pts = {} }
		end)
	end)
	if type(doc) ~= "table" then doc = { v = 1, last_flush = 0, pts = {} } end
	if type(doc.pts) ~= "table" then
		doc.pts = {}
		if type(doc.m) == "table" then
			local ks = {}
			for k in pairs(doc.m) do
				local n = tonumber(k)
				if n then ks[#ks + 1] = n end
			end
			table.sort(ks)
			for _, t in ipairs(ks) do
				local v = doc.m[tostring(t)] or doc.m[t]
				if type(v) == "table" then
					doc.pts[#doc.pts + 1] = {
						math.floor(t / 60) * 60,
						tonumber(v[1]) or 0, tonumber(v[2]) or 0,
						tonumber(v[3]) or 0, tonumber(v[4]) or 0,
					}
				end
			end
			doc.m = nil
		end
	end
	doc.v = 1
	doc.last_flush = tonumber(doc.last_flush) or 0
	return doc
end

function RRD.upsert_min(pts, min_ts, dd, du, pd, pu)
	min_ts = math.floor((tonumber(min_ts) or 0) / 60) * 60
	dd, du = tonumber(dd) or 0, tonumber(du) or 0
	pd, pu = tonumber(pd) or 0, tonumber(pu) or 0
	local n = #pts
	if n == 0 or (tonumber(pts[n][1]) or 0) < min_ts then
		pts[n + 1] = { min_ts, dd, du, pd, pu }
	elseif (tonumber(pts[n][1]) or 0) == min_ts then
		local p = pts[n]
		p[2] = (tonumber(p[2]) or 0) + dd
		p[3] = (tonumber(p[3]) or 0) + du
		p[4] = (tonumber(p[4]) or 0) + pd
		p[5] = (tonumber(p[5]) or 0) + pu
	else
		local found = false
		for i = n - 1, 1, -1 do
			local ti = tonumber(pts[i][1]) or 0
			if ti == min_ts then
				local p = pts[i]
				p[2] = (tonumber(p[2]) or 0) + dd
				p[3] = (tonumber(p[3]) or 0) + du
				p[4] = (tonumber(p[4]) or 0) + pd
				p[5] = (tonumber(p[5]) or 0) + pu
				found = true
				break
			elseif ti < min_ts then
				table.insert(pts, i + 1, { min_ts, dd, du, pd, pu })
				found = true
				break
			end
		end
		if not found then
			table.insert(pts, 1, { min_ts, dd, du, pd, pu })
		end
	end
	local pol = jsonm.load_storage_policy(D.STATE_DIR)
	local max_mins = (pol and pol.traffic_1m_days or 7) * 1440
	local excess = #pts - max_mins
	if excess > 0 then
		local trimmed = {}
		for i = excess + 1, #pts do
			trimmed[#trimmed + 1] = pts[i]
		end
		return trimmed
	end
	return pts
end

function RRD.load_mins_merged()
	local doc = RRD.load_mins()
	local mcur = load_json(D.MINCUR_TMP or RRD.MINCUR_TMP, function() return nil end)
	if type(mcur) == "table" and tonumber(mcur.t) then
		doc.pts = RRD.upsert_min(doc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
	end
	return doc
end

function RRD.parse_day_ts(dstr)
	local y, mo, dy = tostring(dstr or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
	if not y then return nil end
	return os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(dy), hour = 0, min = 0, sec = 0 })
end

function RRD.parse_hour_ts(hstr)
	local y, mo, dy, hr = tostring(hstr or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)%s+(%d%d)$")
	if not y then return nil end
	return os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(dy), hour = tonumber(hr), min = 0, sec = 0 })
end

-- ---- 精确判定 honk 连接是否走代理 ----
local function is_honk_proxy(c)
	local ob = tostring(c.outbound or ""):lower()
	if ob == "block" or ob == "reject" then return nil end -- 忽略
	local has_chain = (type(c.chain) == "table" and #c.chain > 0)
	if ob == "direct" or ob == "autodirect" or ob == "d1rect" or ob == "" then
		return has_chain
	end
	return true
end

-- ---- 限速与连接数保护规则 ----
local function load_limits()
	local cfg = load_json(D.LIMIT_FILE or LIMIT_FILE, function() return { rules = {} } end)
	if type(cfg.rules) ~= "table" then cfg.rules = {} end
	return cfg
end

local function save_limits(cfg)
	return save_json(D.LIMIT_FILE or LIMIT_FILE, cfg)
end

local function hm_to_min(s)
	local h, m = tostring(s or ""):match("^(%d%d?):(%d%d)$")
	if not h then return nil end
	h, m = tonumber(h), tonumber(m)
	if not h or not m or h < 0 or h > 23 or m < 0 or m > 59 then return nil end
	return h * 60 + m
end

local function rule_schedule_active(r, now)
	if r.enabled == false then return false end
	local start_m = hm_to_min(r.start)
	local stop_m = hm_to_min(r.stop)
	if not start_m or not stop_m or start_m == stop_m then
		return true
	end
	local t = os.date("*t", now or os.time())
	local wday_iso = (t.wday == 1) and 7 or (t.wday - 1) -- 1=Mon..7=Sun
	local yday_iso = (wday_iso == 1) and 7 or (wday_iso - 1)
	local cur_m = t.hour * 60 + t.min
	local has_days = (type(r.days) == "table" and #r.days > 0)
	local function day_in(target_day)
		if not has_days then return true end
		for _, d in ipairs(r.days) do
			if tonumber(d) == target_day then return true end
		end
		return false
	end
	if start_m < stop_m then
		return day_in(wday_iso) and cur_m >= start_m and cur_m < stop_m
	else
		return (cur_m >= start_m and day_in(wday_iso))
			or (cur_m < stop_m and day_in(yday_iso))
	end
end

local function build_limit_nft(cfg, now, capped)
	local r_ip = get_lan_info(now)
	local fwd_lines, in_lines, out_lines = {}, {}, {}
	local active_cnt = 0

	for _, r in ipairs(cfg.rules or {}) do
		local ip = valid_lan_ip(r.ip, r_ip)
		if ip and rule_schedule_active(r, now) then
			local up = tonumber(r.up_mbps) or 0
			local dn = tonumber(r.down_mbps) or 0
			local ct_lim = tonumber(r.ct_limit) or 0

			if ct_lim > 0 and capped[ip] then
				fwd_lines[#fwd_lines + 1] = string.format(
					'\tip saddr %s ct state new counter drop comment "zora-ctcap:%s"', ip, ip)
				in_lines[#in_lines + 1] = string.format(
					'\tiifname "br-lan" ip saddr %s ip daddr != %s ct state new counter drop comment "zora-ctcap:%s"',
					ip, r_ip, ip)
				active_cnt = active_cnt + 1
			end

			if up > 0 then
				local kb = math.max(16, math.floor(up * 125))
				local burst = math.max(64, math.floor(kb / 2))
				fwd_lines[#fwd_lines + 1] = string.format(
					'\tip saddr %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:up:%s"',
					ip, kb, burst, ip)
				in_lines[#in_lines + 1] = string.format(
					'\tiifname "br-lan" ip saddr %s ip daddr != %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:up:%s"',
					ip, r_ip, kb, burst, ip)
				active_cnt = active_cnt + 1
			end

			if dn > 0 then
				local kb = math.max(16, math.floor(dn * 125))
				local burst = math.max(64, math.floor(kb / 2))
				fwd_lines[#fwd_lines + 1] = string.format(
					'\tip daddr %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:dn:%s"',
					ip, kb, burst, ip)
				out_lines[#out_lines + 1] = string.format(
					'\toifname "br-lan" ip daddr %s ip saddr != %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:dn:%s"',
					ip, r_ip, kb, burst, ip)
				active_cnt = active_cnt + 1
			end
		end
	end

	if active_cnt == 0 then return nil end

	local bypass = '\tip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return'
	local bypass_src = '\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return'
	local lines = {
		"# Generated by luci.zora (traffic.lua) - do not edit by hand",
		"# Revert: rm " .. LIMIT_NFT .. " && nft delete table inet zora_limit",
		"",
		"table inet zora_limit",
		"delete table inet zora_limit",
		"",
		"table inet zora_limit {",
		"\tchain limit_fwd {",
		"\t\ttype filter hook forward priority -2; policy accept;",
	}
	if #fwd_lines > 0 then
		lines[#lines + 1] = "\t\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12 } ip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return"
		for _, l in ipairs(fwd_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"
	lines[#lines + 1] = "\tchain limit_in {"
	lines[#lines + 1] = "\t\ttype filter hook input priority -2; policy accept;"
	if #in_lines > 0 then
		lines[#lines + 1] = bypass
		for _, l in ipairs(in_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"
	lines[#lines + 1] = "\tchain limit_out {"
	lines[#lines + 1] = "\t\ttype filter hook output priority -2; policy accept;"
	if #out_lines > 0 then
		lines[#lines + 1] = bypass_src
		for _, l in ipairs(out_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"
	lines[#lines + 1] = "}"
	return table.concat(lines, "\n") .. "\n"
end

function M.apply_limits(now, force, capped_override)
	now = now or os.time()
	local capped = capped_override
	if type(capped) ~= "table" then
		local prev_live = load_json(LIVE_FILE, function() return {} end)
		capped = type(prev_live.capped) == "table" and prev_live.capped or {}
	end

	local cfg = load_limits()
	local txt = build_limit_nft(cfg, now, capped)
	local disk = read_raw(LIMIT_NFT)

	if not txt then
		if not force and disk == nil then return true end
		fs.unlink(LIMIT_NFT)
		sys.call("nft delete table inet zora_limit 2>/dev/null || true")
		return true
	end

	if not force and disk == txt then return true end

	local dir = LIMIT_NFT:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) end
	local tmp = LIMIT_NFT .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w")
	if not f then return false end
	local okw = f:write(txt)
	local okc = f:close()
	if not okw or okc == false then os.remove(tmp); return false end

	if sys.call("nft -c -f " .. shq(tmp) .. " >/dev/null 2>&1") ~= 0 then
		os.remove(tmp)
		return false
	end
	if not os.rename(tmp, LIMIT_NFT) then
		os.remove(tmp)
		return false
	end
	return sys.call("nft -f " .. shq(LIMIT_NFT) .. " >/dev/null 2>&1") == 0
end

-- ---- 双源采样主入口 (由 honkpoll 每 1 秒调用，带 flock 防并发竞争) ----
function M.poll(now, honk_doc)
	return with_lock(function()
	_hist_mem = nil -- 每次持锁重读最新 tmpfs，避免跨 rpcd 进程陈旧缓存
	now = now or os.time()
	local r_ip, prefix = get_lan_info(now)
	local mac2ip = arp_mac_to_ip()

	local live = load_json(D.LIVE_FILE or LIVE_FILE, function() return { ts = 0, bps = {}, capped = {} } end)
	local ring = (type(live) == "table" and type(live.ring) == "table") and live.ring or {}
	local capped = type(live.capped) == "table" and live.capped or {}
	local gap = (live.ts and live.ts > 0) and (now - live.ts) or 999999
	local dt = (gap >= 1 and gap <= 30) and gap or 1
	local warmup_start = tonumber(live.warmup_ts) or 0
	if gap > 120 then warmup_start = now end
	local in_warmup = (warmup_start > 0 and (now - warmup_start) < 8)
	if not in_warmup then warmup_start = 0 end

	-- 1) Source A: honk-core /api/v1/connections (冷启动仅建基线)
	local delta = {}
	local function add_d(ip, du, dd, pu, pd)
		if not ip or ip == r_ip or ip:sub(1, #prefix) ~= prefix then return end
		if du + dd + pu + pd <= 0 then return end
		local d = delta[ip]
		if not d then d = { 0, 0, 0, 0 }; delta[ip] = d end
		d[1] = d[1] + du
		d[2] = d[2] + dd
		d[3] = d[3] + pu
		d[4] = d[4] + pd
	end

	if type(honk_doc) == "table" then
		local prev_h = load_json(HONK_CT_FILE, function() return nil end)
		local h_cold = (prev_h == nil or next(prev_h) == nil or gap > 120)
		local cur_h = {}
		local function take_h(c)
			local id = c.id
			if not id then return end
			local up = tonumber(c.upload_bytes or 0) or 0
			local dn = tonumber(c.download_bytes or 0) or 0
			cur_h[id] = { up, dn, now }
			if h_cold or in_warmup then return end
			local old = prev_h and prev_h[id]
			local du = up - (old and tonumber(old[1]) or 0)
			local dd = dn - (old and tonumber(old[2]) or 0)
			if du < 0 then du = up end
			if dd < 0 then dd = dn end
			if du + dd <= 0 then return end
			local is_proxy = is_honk_proxy(c)
			if is_proxy == nil then return end -- block/reject
			local ip = tostring(c.src or ""):match("^(%d+%.%d+%.%d+%.%d+)")
			if not ip and c.src_mac then ip = mac2ip[tostring(c.src_mac):lower()] end
			if not ip then return end
			if is_proxy then
				add_d(ip, 0, 0, du, dd)
			else
				add_d(ip, du, dd, 0, 0)
			end
		end
		for _, c in ipairs(honk_doc.tcp or {}) do take_h(c) end
		for _, c in ipairs(honk_doc.udp or {}) do take_h(c) end
		if prev_h then
			for id, old in pairs(prev_h) do
				if not cur_h[id] then
					local ts = tonumber(old[3]) or now
					if (now - ts) < 180 then cur_h[id] = { old[1], old[2], ts } end
				end
			end
		end
		save_json(HONK_CT_FILE, cur_h)
	end

	-- 2) Source B: /proc/net/nf_conntrack
	local prev_ct = load_json(NF_CT_FILE, function() return nil end)
	local ct_cold = (prev_ct == nil or next(prev_ct) == nil or gap > 120)
	local ct_app, ct_app_n, ct_app_dirty = nil, 0, false
	if not ct_cold and not in_warmup then
		ct_app = load_json(CT_APP_FILE, function() return {} end)
		for _ in pairs(ct_app) do ct_app_n = ct_app_n + 1 end
	end
	local cur_ct = {}
	local conns = {}
	local cf = io.open("/proc/net/nf_conntrack", "r")
	if cf then
		for line in cf:lines() do
			local proto = line:match("^ipv4%s+%d+%s+(%S+)")
			if proto == "tcp" or proto == "udp" or proto == "icmp" then
				local os_, od_, rs_, b1, b2, sp1, dp1
				local idx = 0
				for s in line:gmatch("src=(%d+%.%d+%.%d+%.%d+)") do
					idx = idx + 1
					if idx == 1 then os_ = s
					elseif idx == 2 then rs_ = s; break end
				end
				od_ = line:match("dst=(%d+%.%d+%.%d+%.%d+)")
				if os_ and od_ then
					local ip, is_in
					if os_ ~= r_ip and os_:sub(1, #prefix) == prefix and not is_private_or_special(od_) then
						ip, is_in = os_, false
					elseif rs_ and rs_ ~= r_ip and rs_:sub(1, #prefix) == prefix and not is_private_or_special(os_) then
						ip, is_in = rs_, true
					end
					if ip then
						conns[ip] = (conns[ip] or 0) + 1
						local bi = 0
						for b in line:gmatch("bytes=(%d+)") do
							bi = bi + 1
							if bi == 1 then b1 = tonumber(b) or 0
							elseif bi == 2 then b2 = tonumber(b) or 0; break end
						end
						b1, b2 = b1 or 0, b2 or 0
						sp1 = line:match("sport=(%d+)") or "0"
						dp1 = line:match("dport=(%d+)") or "0"
						local key = proto .. "|" .. os_ .. ":" .. sp1 .. ">" .. od_ .. ":" .. dp1
						cur_ct[key] = { b1, b2, now }
						if not ct_cold and not in_warmup then
							local old = prev_ct and prev_ct[key]
							local d1 = b1 - (old and tonumber(old[1]) or 0)
							local d2 = b2 - (old and tonumber(old[2]) or 0)
							if d1 < 0 then d1 = b1 end
							if d2 < 0 then d2 = b2 end
							if d1 + d2 > 0 then
								if is_in then
									add_d(ip, d2, d1, 0, 0)
								else
									add_d(ip, d1, d2, 0, 0)
								end
								if ct_app then
									local cak = ip .. "|" .. (is_in and os_ or od_) .. "|" .. proto .. "|" .. dp1
									if ct_app[cak] ~= nil then
										ct_app[cak] = ct_app[cak] + d1 + d2
										ct_app_dirty = true
									elseif ct_app_n < 1200 then
										ct_app[cak] = d1 + d2
										ct_app_n = ct_app_n + 1
										ct_app_dirty = true
									end
								end
							end
						end
					end
				end
			end
		end
		cf:close()
	end
	if prev_ct then
		for key, old in pairs(prev_ct) do
			if not cur_ct[key] then
				local ts = tonumber(old[3]) or now
				if (now - ts) < 180 then cur_ct[key] = { old[1], old[2], ts } end
			end
		end
	end
	save_json(NF_CT_FILE, cur_ct)
	if ct_app_dirty then save_json(CT_APP_FILE, ct_app) end

	-- 3) WAN 物理口基准计数
	local wan_rx = read_num("/sys/class/net/pppoe-wan/statistics/rx_bytes") or 0
	local wan_tx = read_num("/sys/class/net/pppoe-wan/statistics/tx_bytes") or 0
	local prev_w = load_json(WAN_CT_FILE, function() return nil end)
	local d_wrx, d_wtx = 0, 0
	if prev_w and prev_w.rx and prev_w.tx and gap <= 120 and not in_warmup then
		if wan_rx >= prev_w.rx then d_wrx = wan_rx - prev_w.rx else d_wrx = wan_rx end
		if wan_tx >= prev_w.tx then d_wtx = wan_tx - prev_w.tx else d_wtx = wan_tx end
	end
	save_json(WAN_CT_FILE, { rx = wan_rx, tx = wan_tx, ts = now })

	-- 4) 更新内存历史桶 (分钟 10080 槽 + 小时 720 槽 + 天 90 槽)
	local hist = load_hist()
	local hkey = os.date("%Y-%m-%d %H", now)
	local dkey = os.date("%Y-%m-%d", now)
	local hb = hist.hours[hkey]
	if not hb then hb = { du = 0, dd = 0, pu = 0, pd = 0, wrx = 0, wtx = 0, dev = {} }; hist.hours[hkey] = hb end
	local db = hist.days[dkey]
	if not db then db = { du = 0, dd = 0, pu = 0, pd = 0, wrx = 0, wtx = 0, dev = {} }; hist.days[dkey] = db end

	hb.wrx = (hb.wrx or 0) + d_wrx
	hb.wtx = (hb.wtx or 0) + d_wtx
	db.wrx = (db.wrx or 0) + d_wrx
	db.wtx = (db.wtx or 0) + d_wtx

	local bps = {}
	local tot_du, tot_dd, tot_pu, tot_pd = 0, 0, 0, 0
	local raw_du, raw_dd, raw_pu, raw_pd = 0, 0, 0, 0
	for ip, d in pairs(delta) do
		add_bucket(hb, ip, d[1], d[2], d[3], d[4])
		add_bucket(db, ip, d[1], d[2], d[3], d[4])
		raw_du = raw_du + d[1]
		raw_dd = raw_dd + d[2]
		raw_pu = raw_pu + d[3]
		raw_pd = raw_pd + d[4]
		local du_r = math.floor(d[1] / dt)
		local dd_r = math.floor(d[2] / dt)
		local pu_r = math.floor(d[3] / dt)
		local pd_r = math.floor(d[4] / dt)
		bps[ip] = {
			du = du_r,
			dd = dd_r,
			pu = pu_r,
			pd = pd_r,
		}
		tot_du = tot_du + du_r
		tot_dd = tot_dd + dd_r
		tot_pu = tot_pu + pu_r
		tot_pd = tot_pd + pd_r
	end
	if not in_warmup then
		local sample = {
			ts = now,
			dn = tot_dd + tot_pd,
			up = tot_du + tot_pu,
			dd = tot_dd,
			du = tot_du,
			pd = tot_pd,
			pu = tot_pu,
		}
		if ring[#ring] and ring[#ring].ts == now then
			ring[#ring] = sample
		else
			ring[#ring + 1] = sample
		end
		while #ring > 180 do
			table.remove(ring, 1)
		end

		-- 1m rollup: accumulate exact poll byte deltas in tiny tmpfs mincur;
		-- roll into MINS_TMP once per minute so 2s poll stays O(1)
		local min_ts = math.floor(now / 60) * 60
		local mcur_path = D.MINCUR_TMP or RRD.MINCUR_TMP
		local mtmp_path = D.MINS_TMP or RRD.MINS_TMP
		local mcur = load_json(mcur_path, function() return nil end)
		if type(mcur) == "table" and tonumber(mcur.t) and tonumber(mcur.t) ~= min_ts then
			local mdoc = RRD.load_mins()
			mdoc.pts = RRD.upsert_min(mdoc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
			save_json(mtmp_path, mdoc)
			mcur = { t = min_ts, dd = raw_dd, du = raw_du, pd = raw_pd, pu = raw_pu }
		elseif type(mcur) == "table" and tonumber(mcur.t) == min_ts then
			mcur.dd = (tonumber(mcur.dd) or 0) + raw_dd
			mcur.du = (tonumber(mcur.du) or 0) + raw_du
			mcur.pd = (tonumber(mcur.pd) or 0) + raw_pd
			mcur.pu = (tonumber(mcur.pu) or 0) + raw_pu
		else
			mcur = { t = min_ts, dd = raw_dd, du = raw_du, pd = raw_pd, pu = raw_pu }
		end
		save_json(mcur_path, mcur)
	end
	local sp_pol = jsonm.load_storage_policy(D.STATE_DIR)
	prune_ring(hist.hours, (sp_pol and sp_pol.traffic_1h_days or 30) * 24)
	prune_ring(hist.days, (sp_pol and sp_pol.traffic_1d_days or 90))
	hist.updated = now
	save_json(D.HIST_TMP or HIST_TMP, hist)

	-- 5) 软连接数上限迟滞保护 (状态持久化在 LIVE_FILE.capped)
	local lcfg = load_limits()
	local cap_changed = false
	for _, r in ipairs(lcfg.rules or {}) do
		local ip = r.ip
		local lim = tonumber(r.ct_limit) or 0
		if ip and lim > 0 and rule_schedule_active(r, now) then
			local c = conns[ip] or 0
			if not capped[ip] and c >= lim then
				capped[ip] = true
				cap_changed = true
				if D.notify_event then
					pcall(D.notify_event, "ct_cap", "Conntrack cap triggered: " .. ip,
						string.format("%s reached %d/%d connections; new connections temporarily dropped.", ip, c, lim))
				end
			elseif capped[ip] and c <= math.floor(lim * 0.85) then
				capped[ip] = nil
				cap_changed = true
			end
		elseif ip and capped[ip] then
			capped[ip] = nil
			cap_changed = true
		end
	end
	if cap_changed then M.apply_limits(now, true, capped) end

	save_json(D.LIVE_FILE or LIVE_FILE, {
		ts = now,
		dt = dt,
		warmup_ts = warmup_start,
		bps = bps,
		conns = conns,
		capped = capped,
		ring = ring,
	})
	return true
	end)
end

function M.flush(now)
	now = now or os.time()
	local fts = D.FLUSH_TS_FILE or FLUSH_TS_FILE
	local last_flush = read_num(fts) or 0
	if now - last_flush >= 50 then
		with_lock(function()
			_hist_mem = nil
			if save_json(D.HIST_FILE or HIST_FILE, load_hist()) then
				local tmp = fts .. "." .. tostring(nixio.getpid()) .. ".tmp"
				local f = io.open(tmp, "w")
				if f then
					f:write(tostring(now))
					f:close()
					os.rename(tmp, fts)
				end
			end

			-- Flush uncommitted mincur into tmpfs MINS_TMP; checkpoint flash MINS_FILE every 900s
			local mcur_path = D.MINCUR_TMP or RRD.MINCUR_TMP
			local mtmp_path = D.MINS_TMP or RRD.MINS_TMP
			local mfile_path = D.MINS_FILE or RRD.MINS_FILE
			local mdoc = RRD.load_mins()
			local mcur = load_json(mcur_path, function() return nil end)
			local m_dirty = false
			if type(mcur) == "table" and tonumber(mcur.t) then
				local dsum = (tonumber(mcur.dd) or 0) + (tonumber(mcur.du) or 0)
					+ (tonumber(mcur.pd) or 0) + (tonumber(mcur.pu) or 0)
				if dsum > 0 or #mdoc.pts == 0 or (tonumber(mdoc.pts[#mdoc.pts][1]) or 0) < tonumber(mcur.t) then
					mdoc.pts = RRD.upsert_min(mdoc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
					mcur.dd, mcur.du, mcur.pd, mcur.pu = 0, 0, 0, 0
					save_json(mcur_path, mcur)
					m_dirty = true
				end
			end
			local need_ckpt = (#mdoc.pts > 0) and (now - (tonumber(mdoc.last_flush) or 0) >= RRD.MINS_FLUSH_SEC)
			if need_ckpt then
				mdoc.last_flush = now
				m_dirty = true
			end
			if m_dirty then
				save_json(mtmp_path, mdoc)
			end
			if need_ckpt then
				save_json(mfile_path, mdoc)
			end
		end, true)
	end
	M.apply_limits(now, false)
	if M.check_alerts then pcall(M.check_alerts, now) end
	return true
end

function M.pop_ct_app()
	return with_lock(function()
		local d = load_json(CT_APP_FILE, function() return {} end)
		os.remove(CT_APP_FILE)
		return d
	end, true)
end

function M.apply_storage_policy()
	return with_lock(function()
		local pol = jsonm.load_storage_policy(D.STATE_DIR)
		local max_mins = (pol and pol.traffic_1m_days or 7) * 1440
		local max_hours = (pol and pol.traffic_1h_days or 30) * 24
		local max_days = (pol and pol.traffic_1d_days or 90)
		local hist = load_hist()
		prune_ring(hist.hours, max_hours)
		prune_ring(hist.days, max_days)
		local ok1 = save_json(D.HIST_TMP or HIST_TMP, hist)
		local ok2 = save_json(D.HIST_FILE or HIST_FILE, hist)
		local mdoc = RRD.load_mins()
		local ok3, ok4 = true, true
		if type(mdoc.pts) == "table" and #mdoc.pts > max_mins then
			local trimmed = {}
			for i = (#mdoc.pts - max_mins) + 1, #mdoc.pts do
				trimmed[#trimmed + 1] = mdoc.pts[i]
			end
			mdoc.pts = trimmed
			ok3 = save_json(D.MINS_TMP or RRD.MINS_TMP, mdoc)
			ok4 = save_json(D.MINS_FILE or RRD.MINS_FILE, mdoc)
		end
		return (ok1 ~= false) and (ok2 ~= false) and (ok3 ~= false) and (ok4 ~= false)
	end, true)
end

function M.trafficreset()
	return with_lock(function()
		_hist_mem = { hours = {}, days = {}, updated = os.time() }
		save_json(D.HIST_TMP or HIST_TMP, _hist_mem)
		save_json(D.HIST_FILE or HIST_FILE, _hist_mem)
		os.remove(D.MINS_TMP or RRD.MINS_TMP)
		os.remove(D.MINCUR_TMP or RRD.MINCUR_TMP)
		os.remove(D.MINS_FILE or RRD.MINS_FILE)
		os.remove(HONK_CT_FILE)
		os.remove(NF_CT_FILE)
		os.remove(CT_APP_FILE)
		os.remove(WAN_CT_FILE)
		os.remove(D.LIVE_FILE or LIVE_FILE)
		os.remove(D.FLUSH_TS_FILE or FLUSH_TS_FILE)
		return D.ok and D.ok({ reset = true }) or { ok = true, success = true, reset = true }
	end, true) or (D.err and D.err("busy, retry") or { ok = false, success = false, error = "busy, retry" })
end
M.reset = M.trafficreset

-- ---- RPC: Multi-Resolution RRD Traffic Series ----
-- Bucket contract: dd/du/pd/pu are ALWAYS total bytes in that bucket across every tier,
-- so rate_bps = bytes / step_sec uniformly for 1s, 1m, 1h, 1d and downsampled buckets.
function M.series(args, start_ts_arg, end_ts_arg, max_points_arg)
	local span, raw_s, raw_e, raw_max
	if type(args) == "table" then
		span = args.span
		raw_s = args.start_ts
		raw_e = args.end_ts
		raw_max = args.max_points
	else
		span = args
		raw_s = start_ts_arg
		raw_e = end_ts_arg
		raw_max = max_points_arg
	end

	local now = (D.now_fn and D.now_fn()) or os.time()
	span = trim(span or ""):lower()

	local max_pts = tonumber(raw_max) or 180
	if max_pts < 30 then max_pts = 30
	elseif max_pts > 360 then max_pts = 360
	else max_pts = math.floor(max_pts) end

	local rs, re = tonumber(raw_s), tonumber(raw_e)
	local has_custom = (rs ~= nil and re ~= nil and re > rs)
	local s_ts, e_ts
	if has_custom then
		s_ts = math.floor(rs)
		e_ts = math.floor(re)
		if e_ts - s_ts < 180 then
			s_ts = e_ts - 180
		end
	else
		if span == "1h" then
			s_ts, e_ts = now - 3600, now
		elseif span == "24h" then
			s_ts, e_ts = now - 86400, now
		elseif span == "7d" then
			s_ts, e_ts = now - 7 * 86400, now
		elseif span == "30d" then
			s_ts, e_ts = now - 30 * 86400, now
		elseif span == "90d" then
			s_ts, e_ts = now - 90 * 86400, now
		elseif span == "180d" then
			s_ts, e_ts = now - 180 * 86400, now
		elseif span == "all" then
			s_ts, e_ts = 0, now
		else
			span = "3m"
			s_ts, e_ts = now - 180, now
		end
	end

	local live = load_json(D.LIVE_FILE or LIVE_FILE, function() return {} end)
	local ring = (type(live) == "table" and type(live.ring) == "table") and live.ring or {}
	local ring_min_ts = nil
	for i = 1, #ring do
		local t = type(ring[i]) == "table" and tonumber(ring[i].ts) or nil
		if t and (not ring_min_ts or t < ring_min_ts) then ring_min_ts = t end
	end

	local mdoc = RRD.load_mins_merged()
	local mpts = mdoc.pts or {}
	_hist_mem = nil
	local hist = load_hist()

	-- Compute earliest available timestamp across all tiers
	local earliest = nil
	local function consider_ts(t)
		if t and (not earliest or t < earliest) then earliest = t end
	end
	consider_ts(ring_min_ts)
	if #mpts > 0 then consider_ts(tonumber(mpts[1][1])) end
	local has_hours_overlap = false
	for hk in pairs(hist.hours or {}) do
		local ht = RRD.parse_hour_ts(hk)
		consider_ts(ht)
		if ht and ht + 3600 >= s_ts and ht <= e_ts then
			has_hours_overlap = true
		end
	end
	local has_days_overlap = false
	for dk in pairs(hist.days or {}) do
		local dt = RRD.parse_day_ts(dk)
		consider_ts(dt)
		if dt and dt + 86400 >= s_ts and dt <= e_ts then
			has_days_overlap = true
		end
	end
	if not earliest then earliest = s_ts end
	if not has_custom and span == "all" then
		s_ts = (earliest and earliest > 0 and earliest < e_ts) and earliest or (e_ts - 86400)
		if e_ts - s_ts < 180 then s_ts = e_ts - 180 end
	end

	local m_start = math.floor(s_ts / 60) * 60
	local m_end = math.floor(e_ts / 60) * 60
	local has_mins_overlap = false
	for i = 1, #mpts do
		local t = tonumber(mpts[i][1]) or 0
		if t >= m_start and t <= m_end then
			has_mins_overlap = true
			break
		elseif t > m_end then
			break
		end
	end

	local dur = e_ts - s_ts
	local res, base_step
	if (not has_custom and span == "3m")
		or (dur <= 600 and ring_min_ts ~= nil and s_ts >= ring_min_ts - 5) then
		res, base_step = "1s", 1
	elseif (not has_custom and (span == "1h" or span == "24h"))
		or (dur <= 48 * 3600 and s_ts >= now - 7 * 86400 - 60 and has_mins_overlap) then
		res, base_step = "1m", 60
	elseif dur <= 31 * 86400 and (has_hours_overlap or not has_days_overlap) then
		res, base_step = "1h", 3600
	else
		res, base_step = "1d", 86400
	end

	local pts = {}
	if res == "1s" then
		for i = 1, #ring do
			local p = ring[i]
			if type(p) == "table" then
				local t = tonumber(p.ts)
				if t and t >= s_ts and t <= e_ts then
					pts[#pts + 1] = {
						t = t,
						dd = tonumber(p.dd) or 0,
						du = tonumber(p.du) or 0,
						pd = tonumber(p.pd) or 0,
						pu = tonumber(p.pu) or 0,
					}
				end
			end
		end
		table.sort(pts, function(a, b) return a.t < b.t end)
	elseif res == "1m" then
		local by_t = {}
		local m_min_ts = (#mpts > 0) and tonumber(mpts[1][1]) or nil
		local m_min_hr = m_min_ts and (math.floor(m_min_ts / 3600) * 3600) or (m_end + 3600)
		for i = 1, #mpts do
			local p = mpts[i]
			local t = tonumber(p[1]) or 0
			if t >= m_start and t <= m_end then
				by_t[t] = p
			elseif t > m_end then
				break
			end
		end
		local hours = (type(hist.hours) == "table") and hist.hours or {}
		local t = m_start
		while t <= m_end do
			local p = by_t[t]
			if p then
				pts[#pts + 1] = {
					t = t,
					dd = tonumber(p[2]) or 0,
					du = tonumber(p[3]) or 0,
					pd = tonumber(p[4]) or 0,
					pu = tonumber(p[5]) or 0,
				}
			elseif t < m_min_hr then
				local h = hours[os.date("%Y-%m-%d %H", t)]
				pts[#pts + 1] = {
					t = t,
					dd = h and math.floor((tonumber(h.dd) or 0) / 60) or 0,
					du = h and math.floor((tonumber(h.du) or 0) / 60) or 0,
					pd = h and math.floor((tonumber(h.pd) or 0) / 60) or 0,
					pu = h and math.floor((tonumber(h.pu) or 0) / 60) or 0,
				}
			else
				pts[#pts + 1] = { t = t, dd = 0, du = 0, pd = 0, pu = 0 }
			end
			t = t + 60
		end
	elseif res == "1h" then
		local tm_s = os.date("*t", s_ts)
		local h_start = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day, hour = tm_s.hour, min = 0, sec = 0 })
		local tm_e = os.date("*t", e_ts)
		local h_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = tm_e.hour, min = 0, sec = 0 })
		local t = h_start
		while t <= h_end do
			local b = hist.hours[os.date("%Y-%m-%d %H", t)]
			pts[#pts + 1] = {
				t = t,
				dd = b and (tonumber(b.dd) or 0) or 0,
				du = b and (tonumber(b.du) or 0) or 0,
				pd = b and (tonumber(b.pd) or 0) or 0,
				pu = b and (tonumber(b.pu) or 0) or 0,
			}
			t = t + 3600
		end
	else
		local tm_s = os.date("*t", s_ts)
		local tm_e = os.date("*t", e_ts)
		local d_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = 0, min = 0, sec = 0 })
		local day_i = 0
		while true do
			local t = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day + day_i, hour = 0, min = 0, sec = 0 })
			if t > d_end then break end
			local b = hist.days[os.date("%Y-%m-%d", t)]
			pts[#pts + 1] = {
				t = t,
				dd = b and (tonumber(b.dd) or 0) or 0,
				du = b and (tonumber(b.du) or 0) or 0,
				pd = b and (tonumber(b.pd) or 0) or 0,
				pu = b and (tonumber(b.pu) or 0) or 0,
			}
			day_i = day_i + 1
		end
	end

	local step_sec = base_step
	if #pts > max_pts then
		local k = math.ceil(#pts / max_pts)
		local ds = {}
		local i = 1
		while i <= #pts do
			local j = math.min(#pts, i + k - 1)
			local dd, du, pd, pu = 0, 0, 0, 0
			for m = i, j do
				local p = pts[m]
				dd = dd + p.dd
				du = du + p.du
				pd = pd + p.pd
				pu = pu + p.pu
			end
			ds[#ds + 1] = { t = pts[i].t, dd = dd, du = du, pd = pd, pu = pu }
			i = j + 1
		end
		pts = ds
		step_sec = base_step * k
	end

	local totals = { dd = 0, du = 0, pd = 0, pu = 0 }
	local peak_bps = 0
	for i = 1, #pts do
		local p = pts[i]
		totals.dd = totals.dd + p.dd
		totals.du = totals.du + p.du
		totals.pd = totals.pd + p.pd
		totals.pu = totals.pu + p.pu
		local rate = math.floor((p.dd + p.du + p.pd + p.pu) / step_sec)
		if rate > peak_bps then peak_bps = rate end
	end

	return {
		ok = true,
		success = true,
		resolution = res,
		step_sec = step_sec,
		start_ts = s_ts,
		end_ts = e_ts,
		min_ts = earliest,
		max_ts = now,
		points = pts,
		totals = totals,
		peak_bps = peak_bps,
	}
end

-- ---- RPC: 4 维精确流量 + 每日总计 + 每设备每日明细 ----
local function norm_hour_key(s)
	s = tostring(s or ""):gsub("T", " ")
	local d, h = s:match("^(%d%d%d%d%-%d%d%-%d%d)%s+(%d%d)")
	if d and h then return d .. " " .. h, d end
	d = s:match("^(%d%d%d%d%-%d%d%-%d%d)$")
	if d then return nil, d end
	return nil, nil
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") then return nil end
	if m == "00:00:00:00:00:00" then return nil end
	return m
end

local function load_names()
	local raw = nil
	if D.load_names then
		raw = D.load_names()
	else
		raw = load_json(D.NAME_FILE or "/etc/zora/names.json", function() return {} end)
	end
	if type(raw) ~= "table" then return {} end
	local out = {}
	for k, v in pairs(raw) do
		local nm = norm_mac(k)
		if nm and type(v) == "string" and v ~= "" then
			out[nm] = v
		end
	end
	return out
end

local function load_offline_ip_to_mac()
	local map = {}
	local pmap = nil
	if D.ip_to_mac then
		local ok_p, res = pcall(D.ip_to_mac)
		if ok_p and type(res) == "table" then pmap = res end
	else
		local ok_req, prsm = pcall(require, "zora.presence")
		if ok_req and type(prsm) == "table" and prsm.ip_to_mac then
			local ok_p, res = pcall(prsm.ip_to_mac)
			if ok_p and type(res) == "table" then pmap = res end
		end
	end
	if type(pmap) == "table" then
		for ip, mac in pairs(pmap) do
			local nm = norm_mac(mac)
			if type(ip) == "string" and ip ~= "" and nm then
				map[ip] = nm
			end
		end
	end
	local known = load_json(D.KNOWN_FILE or "/etc/zora/known_devices.json", function() return {} end)
	if type(known) == "table" then
		for mac, v in pairs(known) do
			local nm = norm_mac(mac)
			if nm and type(v) == "table" then
				local kip = (type(v.ip) == "string" and v.ip ~= "" and v.ip)
					or (type(v.last_ip) == "string" and v.last_ip ~= "" and v.last_ip)
					or nil
				if kip and not map[kip] then
					map[kip] = nm
				end
			end
		end
	end
	return map
end

function M.trafficlive(range, day_sel, start_at, end_at, start_ts, end_ts)
	range = tostring(range or "today")
	day_sel = tostring(day_sel or ""):match("^(%d%d%d%d%-%d%d%-%d%d)$") or ""
	start_at = tostring(start_at or "")
	end_at = tostring(end_at or "")
	local s_ts = tonumber(start_ts)
	local e_ts = tonumber(end_ts)
	if not s_ts and start_at ~= "" then s_ts = tonumber(start_at) end
	if not e_ts and end_at ~= "" then e_ts = tonumber(end_at) end
	local now = (D.now_fn and D.now_fn()) or os.time()
	local live = load_json(D.LIVE_FILE or LIVE_FILE, function() return { ts = 0, bps = {}, conns = {}, capped = {} } end)
	_hist_mem = nil
	local hist = load_hist()
	local lcfg = load_limits()

	local rule_by_ip = {}
	for _, r in ipairs(lcfg.rules or {}) do
		if r.ip then rule_by_ip[r.ip] = r end
	end

	local names = load_names()
	local ip_to_mac = load_offline_ip_to_mac()
	local by_ip_dev = {}
	local dev_list = (D.collect_devices_lite and D.collect_devices_lite())
		or (D.collect_devices and D.collect_devices()) or {}
	for _, d in ipairs(dev_list) do
		if d.ip and d.ip ~= "" then by_ip_dev[d.ip] = d end
	end

	-- 1) 每日总流量列表 (近 30 天, 倒序)
	local dkeys = {}
	for k in pairs(hist.days or {}) do dkeys[#dkeys + 1] = k end
	table.sort(dkeys, function(a, b) return a > b end)
	local daily_rows = {}
	for _, k in ipairs(dkeys) do
		local b = hist.days[k] or {}
		local du, dd, pu, pd = b.du or 0, b.dd or 0, b.pu or 0, b.pd or 0
		daily_rows[#daily_rows + 1] = {
			day = k,
			du = du, dd = dd, pu = pu, pd = pd,
			direct = du + dd, proxy = pu + pd,
			up = du + pu, dn = dd + pd,
			total = du + dd + pu + pd,
			wan_rx = b.wrx or 0, wan_tx = b.wtx or 0,
		}
	end

	-- 2) 聚合所选范围或指定日期
	local agg_dev = {}
	local sum_wrx, sum_wtx = 0, 0
	local function merge_bucket(b)
		if not b then return end
		sum_wrx = sum_wrx + (b.wrx or 0)
		sum_wtx = sum_wtx + (b.wtx or 0)
		if not b.dev then return end
		for ip, arr in pairs(b.dev) do
			local a = agg_dev[ip]
			if not a then a = { 0, 0, 0, 0 }; agg_dev[ip] = a end
			a[1] = a[1] + (arr[1] or 0)
			a[2] = a[2] + (arr[2] or 0)
			a[3] = a[3] + (arr[3] or 0)
			a[4] = a[4] + (arr[4] or 0)
		end
	end

	local series = {}
	local function push_pt(label, key, b, ts)
		local du = b and (b.du or 0) or 0
		local dd = b and (b.dd or 0) or 0
		local pu = b and (b.pu or 0) or 0
		local pd = b and (b.pd or 0) or 0
		series[#series + 1] = {
			label = label, key = key, ts = ts,
			du = du, dd = dd, pu = pu, pd = pd,
			direct = du + dd, proxy = pu + pd,
			up = du + pu, dn = dd + pd,
		}
	end
	local function push_day_hours(day_str)
		merge_bucket(hist.days[day_str])
		for h = 0, 23 do
			local k = string.format("%s %02d", day_str, h)
			push_pt(string.format("%02d", h), k, hist.hours[k])
		end
	end
	local function push_days_span(start_t, end_t)
		local tm_s = os.date("*t", start_t)
		local tm_e = os.date("*t", end_t)
		local d_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = 0, min = 0, sec = 0 })
		local day_i = 0
		while true do
			local t = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day + day_i, hour = 0, min = 0, sec = 0 })
			if t > d_end then break end
			local k = os.date("%Y-%m-%d", t)
			merge_bucket(hist.days[k])
			push_pt(os.date("%m-%d", t), k, hist.days[k], t)
			day_i = day_i + 1
		end
	end

	local is_hist = (day_sel ~= "" or range == "custom" or range == "yesterday")

	if day_sel ~= "" then
		range = "day"
		push_day_hours(day_sel)
	elseif range == "custom" and (s_ts or e_ts) then
		e_ts = math.floor(e_ts or now)
		s_ts = math.floor(s_ts or (e_ts - 86400))
		if s_ts > e_ts then s_ts, e_ts = e_ts, s_ts end
		local dur = e_ts - s_ts
		local kf = os.date("%Y-%m-%d %H", s_ts)
		local kt = os.date("%Y-%m-%d %H", e_ts)
		local df, dt = kf:sub(1, 10), kt:sub(1, 10)
		if dur <= 72 * 3600 then
			local has_h, has_d = false, false
			for hk in pairs(hist.hours or {}) do
				if hk >= kf and hk <= kt then has_h = true; break end
			end
			if not has_h then
				for dk in pairs(hist.days or {}) do
					if dk >= df and dk <= dt then has_d = true; break end
				end
			end
			if has_h or not has_d then
				local tm_s = os.date("*t", s_ts)
				local h_start = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day, hour = tm_s.hour, min = 0, sec = 0 })
				local tm_e = os.date("*t", e_ts)
				local h_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = tm_e.hour, min = 0, sec = 0 })
				local t = h_start
				while t <= h_end do
					local k = os.date("%Y-%m-%d %H", t)
					local b = hist.hours[k]
					merge_bucket(b)
					push_pt((df == dt) and os.date("%H", t) or os.date("%m-%d %H", t), k, b, t)
					t = t + 3600
				end
			else
				push_days_span(s_ts, e_ts)
			end
		else
			push_days_span(s_ts, e_ts)
		end
	elseif range == "custom" and (start_at ~= "" or end_at ~= "") then
		local h1, d1 = norm_hour_key(start_at)
		local h2, d2 = norm_hour_key(end_at)
		if d1 or d2 then
			local kf = h1 or (d1 and (d1 .. " 00")) or "0000-00-00 00"
			local kt = h2 or (d2 and (d2 .. " 23")) or "9999-12-31 23"
			if kf > kt then kf, kt = kt, kf end
			local df, dt = kf:sub(1, 10), kt:sub(1, 10)
			local hkeys = {}
			for k in pairs(hist.hours or {}) do hkeys[#hkeys + 1] = k end
			table.sort(hkeys)
			local oldest_h_day = hkeys[1] and hkeys[1]:sub(1, 10) or "9999-12-31"
			for i = #dkeys, 1, -1 do
				local dk = dkeys[i]
				if dk >= df and dk <= dt and dk < oldest_h_day then
					local b = hist.days[dk]
					merge_bucket(b)
					push_pt(dk:sub(6), dk, b)
				end
			end
			for _, hk in ipairs(hkeys) do
				if hk >= kf and hk <= kt then
					local b = hist.hours[hk]
					merge_bucket(b)
					push_pt(hk:sub(6), hk, b)
				end
			end
		end
	elseif range == "yesterday" then
		push_day_hours(os.date("%Y-%m-%d", now - 86400))
	elseif range == "today" then
		push_day_hours(os.date("%Y-%m-%d", now))
	elseif range == "this_week" then
		local tm = os.date("*t", now)
		local wday_iso = (tm.wday == 1) and 7 or (tm.wday - 1)
		local start_t = os.time({ year = tm.year, month = tm.month, day = tm.day - (wday_iso - 1), hour = 0 })
		local today_t = os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0 })
		push_days_span(start_t, today_t)
	elseif range == "this_month" then
		local tm = os.date("*t", now)
		local start_t = os.time({ year = tm.year, month = tm.month, day = 1, hour = 0 })
		local today_t = os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0 })
		push_days_span(start_t, today_t)
	elseif range == "24h" then
		for i = 23, 0, -1 do
			local t = now - i * 3600
			local k = os.date("%Y-%m-%d %H", t)
			local b = hist.hours[k]
			merge_bucket(b)
			push_pt(os.date("%H", t), k, b, t)
		end
	elseif range == "7d" or range == "30d" or range == "90d" or range == "180d" then
		local ndays = tonumber(range:match("^(%d+)d$")) or 30
		local tm = os.date("*t", now)
		local start_t = os.time({ year = tm.year, month = tm.month, day = tm.day - (ndays - 1), hour = 0, min = 0, sec = 0 })
		local today_t = os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0, min = 0, sec = 0 })
		push_days_span(start_t, today_t)
	elseif range == "all" then
		local tm = os.date("*t", now)
		local today_t = os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0, min = 0, sec = 0 })
		local oldest_t = today_t
		if #dkeys > 0 then
			local od = RRD.parse_day_ts(dkeys[#dkeys])
			if od and od < oldest_t then oldest_t = od end
		end
		push_days_span(oldest_t, today_t)
	end

	-- 3) 预计算每台设备的每日明细 (最近 30 天)
	local dev_days_map = {}
	for _, k in ipairs(dkeys) do
		local b = hist.days[k]
		if b and b.dev then
			for ip, arr in pairs(b.dev) do
				local du, dd, pu, pd = arr[1] or 0, arr[2] or 0, arr[3] or 0, arr[4] or 0
				if du + dd + pu + pd > 0 then
					local list = dev_days_map[ip]
					if not list then list = {}; dev_days_map[ip] = list end
					list[#list + 1] = {
						day = k, du = du, dd = dd, pu = pu, pd = pd,
						direct = du + dd, proxy = pu + pd,
						up = du + pu, dn = dd + pd,
						total = du + dd + pu + pd,
					}
				end
			end
		end
	end

	local all_ips = {}
	for ip in pairs(agg_dev) do all_ips[ip] = true end
	if not is_hist then
		for ip in pairs(live.bps or {}) do all_ips[ip] = true end
		for ip in pairs(live.conns or {}) do all_ips[ip] = true end
	end
	for ip in pairs(rule_by_ip) do all_ips[ip] = true end

	local rows = {}
	local tot_du, tot_dd, tot_pu, tot_pd = 0, 0, 0, 0
	local tot_du_bps, tot_dd_bps, tot_pu_bps, tot_pd_bps = 0, 0, 0, 0
	local active_hosts = 0

	for ip in pairs(all_ips) do
		local a = agg_dev[ip] or { 0, 0, 0, 0 }
		local bp = (not is_hist) and ((live.bps or {})[ip]) or { du = 0, dd = 0, pu = 0, pd = 0 }
		local dev = by_ip_dev[ip]
		local r = rule_by_ip[ip]
		local c_cnt = (not is_hist) and ((live.conns or {})[ip] or 0) or 0
		local du_b, dd_b, pu_b, pd_b = bp.du or 0, bp.dd or 0, bp.pu or 0, bp.pd or 0
		local up_bps = du_b + pu_b
		local dn_bps = dd_b + pd_b
		local tot = a[1] + a[2] + a[3] + a[4]
		tot_du = tot_du + a[1]; tot_dd = tot_dd + a[2]
		tot_pu = tot_pu + a[3]; tot_pd = tot_pd + a[4]
		tot_du_bps = tot_du_bps + du_b; tot_dd_bps = tot_dd_bps + dd_b
		tot_pu_bps = tot_pu_bps + pu_b; tot_pd_bps = tot_pd_bps + pd_b
		local is_online = (dev and dev.online == true) or ((up_bps + dn_bps) > 0)
		if is_online then
			active_hosts = active_hosts + 1
		end
		local raw_mac = (dev and dev.mac and dev.mac ~= "" and dev.mac)
			or (r and r.mac and r.mac ~= "" and r.mac)
			or ip_to_mac[ip] or ""
		local mac = norm_mac(raw_mac) or raw_mac
		local custom = (mac ~= "" and names[mac] and names[mac] ~= "" and names[mac]) or nil
		local name = custom
			or (dev and ((dev.host and dev.host ~= "" and dev.host) or (dev.vendor and dev.vendor ~= "" and dev.vendor)))
			or (r and r.note and r.note ~= "" and r.note)
			or ""
		rows[#rows + 1] = {
			ip = ip,
			mac = mac,
			name = name,
			online = is_online,
			blocked = dev and dev.blocked or false,
			direct_up = a[1], direct_dn = a[2],
			proxy_up = a[3], proxy_dn = a[4],
			direct = a[1] + a[2], proxy = a[3] + a[4],
			up = a[1] + a[3], dn = a[2] + a[4],
			total = tot,
			up_bps = up_bps, dn_bps = dn_bps,
			direct_up_bps = du_b, direct_dn_bps = dd_b,
			proxy_up_bps = pu_b, proxy_dn_bps = pd_b,
			conns = c_cnt,
			ct_limit = r and tonumber(r.ct_limit) or 0,
			ct_capped = ((live.capped or {})[ip] == true),
			days = dev_days_map[ip] or {},
			rule = r and {
				up_mbps = tonumber(r.up_mbps) or 0,
				down_mbps = tonumber(r.down_mbps) or 0,
				ct_limit = tonumber(r.ct_limit) or 0,
				days = r.days or {},
				start = r.start or "",
				stop = r.stop or "",
				enabled = r.enabled ~= false,
				active = rule_schedule_active(r, now),
				note = r.note or "",
			} or nil,
		}
	end

	table.sort(rows, function(x, y)
		if x.total ~= y.total then return x.total > y.total end
		return (x.up_bps + x.dn_bps) > (y.up_bps + y.dn_bps)
	end)

	local ct_count = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0
	local ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144

	return {
		success = true,
		range = range,
		day = day_sel,
		start_at = start_at,
		end_at = end_at,
		start_ts = s_ts,
		end_ts = e_ts,
		ts = now,
		sample_ts = live.ts or 0,
		summary = {
			up_bps = tot_du_bps + tot_pu_bps,
			dn_bps = tot_dd_bps + tot_pd_bps,
			direct_up_bps = tot_du_bps, direct_dn_bps = tot_dd_bps,
			proxy_up_bps = tot_pu_bps, proxy_dn_bps = tot_pd_bps,
			direct_up = tot_du, direct_dn = tot_dd,
			proxy_up = tot_pu, proxy_dn = tot_pd,
			direct_bytes = tot_du + tot_dd,
			proxy_bytes = tot_pu + tot_pd,
			up_bytes = tot_du + tot_pu,
			dn_bytes = tot_dd + tot_pd,
			total_bytes = tot_du + tot_dd + tot_pu + tot_pd,
			wan_rx = sum_wrx, wan_tx = sum_wtx,
			active_hosts = active_hosts,
			ct_count = ct_count,
			ct_max = ct_max,
		},
		daily = daily_rows,
		devices = rows,
		series = series,
		live_ring = (not is_hist and type(live.ring) == "table") and live.ring or {},
	}
end

function M.live(range, a2, a3, a4, a5, a6)
	if (range == "custom" or tonumber(a2) ~= nil) and a4 == nil and a5 == nil and a6 == nil
		and (tonumber(a2) ~= nil or tonumber(a3) ~= nil) then
		return M.trafficlive(range, "", "", "", a2, a3)
	end
	return M.trafficlive(range, a2, a3, a4, a5, a6)
end

local function norm_ip4(s)
	if type(s) ~= "string" then return nil end
	s = trim(s)
	local a, b, c, d = s:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then
		return nil
	end
	return string.format("%d.%d.%d.%d", a, b, c, d)
end

-- ---- RPC: 单设备历史流量按需明细 (近 30 天日级 + 近 168 小时小时级) ----
function M.devicetraffic(ip, day)
	local norm_ip = norm_ip4(ip)
	if not norm_ip then
		return {
			ok = false,
			success = false,
			error = "invalid ip",
			days = {},
			hours = {},
			available_days = {},
			hourly_days = {},
		}
	end

	local day_filter = ""
	if type(day) == "string" then
		local d = trim(day)
		if d:match("^%d%d%d%d%-%d%d%-%d%d$") then
			day_filter = d
		end
	end

	local now = (D.now_fn and D.now_fn()) or os.time()
	local today = os.date("%Y-%m-%d", now)
	local now_hour = os.date("%H", now)

	_hist_mem = nil
	local hist = load_hist()
	local live = load_json(D.LIVE_FILE or LIVE_FILE, function() return nil end)
	local has_live = type(live) == "table" and (
		(tonumber(live.ts) or 0) > 0
		or (type(live.bps) == "table" and live.bps[norm_ip] ~= nil)
		or (type(live.conns) == "table" and live.conns[norm_ip] ~= nil)
	)

	-- 1) 每日明细 (最多 30 天, 按 YYYY-MM-DD 降序)
	local dkeys = {}
	local has_today_key = false
	for k in pairs(hist.days or {}) do
		if type(k) == "string" and k:match("^%d%d%d%d%-%d%d%-%d%d$") then
			dkeys[#dkeys + 1] = k
			if k == today then has_today_key = true end
		end
	end
	if not has_today_key and has_live then
		dkeys[#dkeys + 1] = today
	end
	table.sort(dkeys, function(a, b) return a > b end)

	local days = {}
	for _, dkey in ipairs(dkeys) do
		local b = hist.days and hist.days[dkey]
		local arr = (type(b) == "table" and type(b.dev) == "table") and b.dev[norm_ip] or nil
		local du = arr and (tonumber(arr[1]) or 0) or 0
		local dd = arr and (tonumber(arr[2]) or 0) or 0
		local pu = arr and (tonumber(arr[3]) or 0) or 0
		local pd = arr and (tonumber(arr[4]) or 0) or 0
		local tot = du + dd + pu + pd
		if tot > 0 or dkey == today then
			days[#days + 1] = {
				day = dkey,
				du = du, dd = dd, pu = pu, pd = pd,
				direct = du + dd, proxy = pu + pd,
				up = du + pu, dn = dd + pd,
				total = tot,
			}
			if #days >= 30 then break end
		end
	end

	-- 2) 小时明细 (最多 168 小时, 按 "YYYY-MM-DD HH" 升序) & 小时粒度覆盖日期
	local hkeys = {}
	for k in pairs(hist.hours or {}) do
		if type(k) == "string" and k:match("^%d%d%d%d%-%d%d%-%d%d %d%d$") then
			hkeys[#hkeys + 1] = k
		end
	end
	table.sort(hkeys)

	local h_start = (#hkeys > 168) and (#hkeys - 167) or 1
	local avail_set = {}
	local hours = {}
	for i = h_start, #hkeys do
		local hkey = hkeys[i]
		local hday = hkey:sub(1, 10)
		avail_set[hday] = true
		if day_filter == "" or hday == day_filter then
			local hb = hist.hours[hkey]
			if type(hb) == "table" then
				local arr = type(hb.dev) == "table" and hb.dev[norm_ip] or nil
				local du = arr and (tonumber(arr[1]) or 0) or 0
				local dd = arr and (tonumber(arr[2]) or 0) or 0
				local pu = arr and (tonumber(arr[3]) or 0) or 0
				local pd = arr and (tonumber(arr[4]) or 0) or 0
				local tot = du + dd + pu + pd
				if tot > 0 or day_filter ~= "" then
					hours[#hours + 1] = {
						key = hkey,
						day = hday,
						hour = hkey:sub(12, 13),
						du = du, dd = dd, pu = pu, pd = pd,
						direct = du + dd, proxy = pu + pd,
						up = du + pu, dn = dd + pd,
						total = tot,
					}
				end
			end
		end
	end

	local available_days = {}
	local hourly_days = {}
	for dk in pairs(avail_set) do
		available_days[#available_days + 1] = dk
	end
	table.sort(available_days, function(a, b) return a > b end)
	for i, dk in ipairs(available_days) do hourly_days[i] = dk end

	return {
		ok = true,
		success = true,
		ip = norm_ip,
		day = day_filter,
		today = today,
		now_hour = now_hour,
		retention = { days = 30, hours = 168 },
		days = days,
		hours = hours,
		available_days = available_days,
		hourly_days = hourly_days,
	}
end

-- ---- RPC: 限速与连接数保护 CRUD ----
function M.limitlist()
	local cfg = load_limits()
	local now = os.time()
	local out = {}
	for _, r in ipairs(cfg.rules or {}) do
		out[#out + 1] = {
			ip = r.ip, mac = r.mac or "",
			up_mbps = tonumber(r.up_mbps) or 0,
			down_mbps = tonumber(r.down_mbps) or 0,
			ct_limit = tonumber(r.ct_limit) or 0,
			days = r.days or {},
			start = r.start or "", stop = r.stop or "",
			enabled = r.enabled ~= false,
			active = rule_schedule_active(r, now),
			note = r.note or "",
		}
	end
	return { success = true, rules = out }
end

local function parse_nonneg_finite(v, default)
	if v == nil or v == "" then return default end
	local n = tonumber(v)
	if not n or n ~= n or n >= math.huge or n < 0 then return nil end
	return n
end

function M.limitset(ip, mac, up_mbps, down_mbps, ct_limit, days, start, stop_, enabled, note)
	local now = os.time()
	local r_ip = get_lan_info(now)
	ip = valid_lan_ip(ip, r_ip)
	if not ip then return D.err("invalid LAN IP") end

	local up = parse_nonneg_finite(up_mbps, 0)
	local dn = parse_nonneg_finite(down_mbps, 0)
	local ct_raw = parse_nonneg_finite(ct_limit, 0)
	if not up or not dn or not ct_raw then
		return D.err("up_mbps, down_mbps and ct_limit must be finite non-negative numbers")
	end
	local ct = math.floor(ct_raw)
	local en = not (enabled == false or enabled == "false" or enabled == "0" or enabled == 0)

	start = tostring(start or "")
	stop_ = tostring(stop_ or "")
	if start ~= "" and not hm_to_min(start) then return D.err("invalid start time (HH:MM)") end
	if stop_ ~= "" and not hm_to_min(stop_) then return D.err("invalid stop time (HH:MM)") end

	local day_list = {}
	if type(days) == "table" then
		for _, v in ipairs(days) do
			local n = tonumber(v)
			if n and n >= 1 and n <= 7 then day_list[#day_list + 1] = n end
		end
	elseif type(days) == "string" and days ~= "" then
		for v in days:gmatch("%d+") do
			local n = tonumber(v)
			if n and n >= 1 and n <= 7 then day_list[#day_list + 1] = n end
		end
	end

	local cfg = load_limits()
	local entry = {
		ip = ip, mac = tostring(mac or ""),
		up_mbps = up, down_mbps = dn, ct_limit = ct,
		days = day_list, start = start, stop = stop_,
		enabled = en, note = tostring(note or ""):sub(1, 64),
	}

	local found = false
	for i, r in ipairs(cfg.rules) do
		if r.ip == ip then cfg.rules[i] = entry; found = true; break end
	end
	if not found then cfg.rules[#cfg.rules + 1] = entry end
	if not save_limits(cfg) then return D.err("cannot save limits") end

	if ct == 0 then
		with_lock(function()
			local live = load_json(LIVE_FILE, function() return nil end)
			if live and type(live.capped) == "table" and live.capped[ip] then
				live.capped[ip] = nil
				save_json(LIVE_FILE, live)
			end
		end, true)
	end

	M.apply_limits(now, true)
	return D.ok({ rule = entry })
end

function M.limitdel(ip)
	ip = tostring(ip or ""):match("^(%d+%.%d+%.%d+%.%d+)$")
	if not ip then return D.err("invalid IP") end
	local cfg = load_limits()
	local keep, removed = {}, false
	for _, r in ipairs(cfg.rules) do
		if r.ip == ip then removed = true else keep[#keep + 1] = r end
	end
	if not removed then return D.err("no such rule") end
	cfg.rules = keep
	save_limits(cfg)

	with_lock(function()
		local live = load_json(LIVE_FILE, function() return nil end)
		if live and type(live.capped) == "table" and live.capped[ip] then
			live.capped[ip] = nil
			save_json(LIVE_FILE, live)
		end
	end, true)

	M.apply_limits(os.time(), true)
	return D.ok({})
end

-- ---- RPC: 路由器健康与 QoSmate 5 档只读监控 ----
local QOS_TIER_LABELS = {
	["1:11"] = "Realtime (EF)",
	["1:12"] = "Interactive (CS5/AF)",
	["1:13"] = "Default (CS0)",
	["1:14"] = "Streaming",
	["1:15"] = "Bulk (CS1)",
}

local function parse_tc_dir(iface, dir)
	local out = {}
	local ctxt = sys.exec("tc -s class show dev " .. iface .. " 2>/dev/null") or ""
	local qtxt = sys.exec("tc -s qdisc show dev " .. iface .. " 2>/dev/null") or ""

	local qmap = {}
	local cur_parent = nil
	for line in qtxt:gmatch("[^\n]+") do
		local p = line:match("^qdisc%s+%S+%s+%S+%s+parent%s+(1:%d+)")
		if p then cur_parent = p; qmap[p] = qmap[p] or {} end
		if cur_parent then
			local q = qmap[cur_parent]
			local pk = line:match("pk_delay%s+(%S+)")
			if pk then q.pk_delay = pk end
			local av = line:match("av_delay%s+(%S+)")
			if av then q.av_delay = av end
			local dr = line:match("^%s*drops%s+(%d+)")
			if dr then q.q_drops = tonumber(dr) or 0 end
		end
	end

	local cur = nil
	for line in ctxt:gmatch("[^\n]+") do
		local cid = line:match("^class%s+hfsc%s+(1:1[1-5])%s+")
		if cid then
			cur = { id = cid, label = QOS_TIER_LABELS[cid] or cid, dir = dir,
			        bytes = 0, pkts = 0, drops = 0, overlimits = 0,
			        av_delay = (qmap[cid] and qmap[cid].av_delay) or "-",
			        pk_delay = (qmap[cid] and qmap[cid].pk_delay) or "-" }
			out[#out + 1] = cur
		elseif cur then
			local b, pk, dr, ov = line:match("Sent%s+(%d+)%s+bytes%s+(%d+)%s+pkt%s+%(dropped%s+(%d+),%s+overlimits%s+(%d+)")
			if b then
				cur.bytes = tonumber(b) or 0
				cur.pkts = tonumber(pk) or 0
				cur.drops = tonumber(dr) or 0
				cur.overlimits = tonumber(ov) or 0
				if qmap[cur.id] and (qmap[cur.id].q_drops or 0) > cur.drops then
					cur.drops = qmap[cur.id].q_drops
				end
				cur = nil
			end
		end
	end
	table.sort(out, function(a, b) return a.id < b.id end)
	return out
end

local function default_alert_cfg()
	return {
		report_hour = 8,
		report_top = 3,
		ct_pct = 80,
		mem_avail_mb = 200,
		oom_enabled = true,
		sys_cooldown_min = 30,
		qos_check_down = true,
		qos_rt_drop_min = 1,
		qos_cooldown_min = 30,
	}
end

local function load_alert_cfg()
	local def = default_alert_cfg()
	local c = load_json(ALERT_CFG_FILE, function() return {} end)
	for k, v in pairs(def) do
		if c[k] == nil then c[k] = v end
	end
	return c
end

function M.alertcfgget()
	return { success = true, config = load_alert_cfg() }
end

function M.alertcfgset(report_hour, report_top, ct_pct, mem_avail_mb, oom_enabled, sys_cooldown_min, qos_check_down, qos_rt_drop_min, qos_cooldown_min)
	local function clamp(v, lo, hi, fallback)
		local n = tonumber(v)
		if not n then return fallback end
		n = math.floor(n)
		if n < lo then return lo end
		if n > hi then return hi end
		return n
	end
	local function to_bool(v, fallback)
		if v == nil or v == "" then return fallback end
		return not (v == false or v == "false" or v == "0" or v == 0)
	end
	local cfg = {
		report_hour      = clamp(report_hour, 0, 23, 8),
		report_top       = clamp(report_top, 1, 10, 3),
		ct_pct           = clamp(ct_pct, 10, 99, 80),
		mem_avail_mb     = clamp(mem_avail_mb, 32, 1500, 200),
		oom_enabled      = to_bool(oom_enabled, true),
		sys_cooldown_min = clamp(sys_cooldown_min, 1, 1440, 30),
		qos_check_down   = to_bool(qos_check_down, true),
		qos_rt_drop_min  = clamp(qos_rt_drop_min, 1, 100000, 1),
		qos_cooldown_min = clamp(qos_cooldown_min, 1, 1440, 30),
	}
	if not save_json(ALERT_CFG_FILE, cfg) then return D.err("cannot save alert config") end
	return D.ok({ config = cfg })
end

local function fmt_bytes_short(n)
	n = tonumber(n) or 0
	local u = { "B", "KB", "MB", "GB", "TB" }
	local i = 1
	while n >= 1024 and i < #u do n = n / 1024; i = i + 1 end
	return string.format(i == 1 and "%.0f %s" or "%.1f %s", n, u[i])
end

function M.check_alerts(now)
	if not D.notify_event then return end
	now = now or os.time()
	local cfg = load_alert_cfg()
	local st = load_json(ALERT_STATE, function() return {} end)
	local dirty = false

	-- 1) 每日流量日报
	local tm = os.date("*t", now)
	local today = os.date("%Y-%m-%d", now)
	if st.last_report_day ~= today and tm.hour >= (tonumber(cfg.report_hour) or 8) then
		local yday = os.date("%Y-%m-%d", now - 86400)
		_hist_mem = nil
		local hist = load_hist()
		local b = hist.days and hist.days[yday]
		if b and ((b.du or 0) + (b.dd or 0) + (b.pu or 0) + (b.pd or 0) > 0) then
			local du, dd, pu, pd = b.du or 0, b.dd or 0, b.pu or 0, b.pd or 0
			local tot = du + dd + pu + pd
			local dir, prx = du + dd, pu + pd
			local d_pct = tot > 0 and math.floor(dir * 100 / tot + 0.5) or 0
			local p_pct = tot > 0 and (100 - d_pct) or 0

			local by_ip = {}
			local devs = (D.collect_devices_lite and D.collect_devices_lite())
				or (D.collect_devices and D.collect_devices()) or {}
			for _, dv in ipairs(devs) do
				if dv.ip then by_ip[dv.ip] = dv.host or dv.vendor or dv.ip end
			end
			local ranked = {}
			for ip, arr in pairs(b.dev or {}) do
				local t = (arr[1] or 0) + (arr[2] or 0) + (arr[3] or 0) + (arr[4] or 0)
				if t > 0 then
					ranked[#ranked + 1] = { ip = ip, name = by_ip[ip] or ip, tot = t,
						dn = (arr[2] or 0) + (arr[4] or 0), up = (arr[1] or 0) + (arr[3] or 0) }
				end
			end
			table.sort(ranked, function(a, c) return a.tot > c.tot end)
			local lines = {
				string.format("总流量: %s (入站 ↓%s / 出站 ↑%s)", fmt_bytes_short(tot), fmt_bytes_short(dd + pd), fmt_bytes_short(du + pu)),
				string.format("直连: %s (%d%%) · 代理: %s (%d%%)", fmt_bytes_short(dir), d_pct, fmt_bytes_short(prx), p_pct),
				string.format("WAN 基准: ↓%s / ↑%s", fmt_bytes_short(b.wrx or 0), fmt_bytes_short(b.wtx or 0)),
			}
			local topn = tonumber(cfg.report_top) or 3
			for i = 1, math.min(topn, #ranked) do
				local r = ranked[i]
				lines[#lines + 1] = string.format("#%d %s (%s): %s [↓%s ↑%s]", i, r.name, r.ip, fmt_bytes_short(r.tot), fmt_bytes_short(r.dn), fmt_bytes_short(r.up))
			end
			pcall(D.notify_event, "daily_report", "每日流量日报 (" .. yday .. ")", table.concat(lines, "\n"))
		end
		st.last_report_day = today
		dirty = true
	end

	-- 2) 系统资源水位 & 新 OOM 告警
	local ct_count = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0
	local ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144
	local ct_pct = ct_max > 0 and (ct_count * 100 / ct_max) or 0
	local m_avail_mb = 0
	local mf = io.open("/proc/meminfo", "r")
	if mf then
		for line in mf:lines() do
			local a = line:match("^MemAvailable:%s+(%d+)")
			if a then m_avail_mb = math.floor((tonumber(a) or 0) / 1024); break end
		end
		mf:close()
	end
	local oom_last = (sys.exec("dmesg 2>/dev/null | grep -i 'Killed process' | tail -n 1") or ""):gsub("^%s+", ""):gsub("%s+$", "")
	local oom_new = false
	if st.last_oom == nil then
		st.last_oom = oom_last
		dirty = true
	elseif cfg.oom_enabled ~= false and oom_last ~= "" and oom_last ~= st.last_oom then
		oom_new = true
		st.last_oom = oom_last
		dirty = true
	end
	local ct_thr = tonumber(cfg.ct_pct) or 80
	local mem_thr = tonumber(cfg.mem_avail_mb) or 200
	local sys_cd = (tonumber(cfg.sys_cooldown_min) or 30) * 60
	local sys_issues = {}
	if ct_pct >= ct_thr then sys_issues[#sys_issues + 1] = string.format("Conntrack 占用 %.1f%% (%d/%d ≥ %d%%)", ct_pct, ct_count, ct_max, ct_thr) end
	if m_avail_mb > 0 and m_avail_mb < mem_thr then sys_issues[#sys_issues + 1] = string.format("可用内存仅 %d MB (< %d MB)", m_avail_mb, mem_thr) end
	if oom_new then sys_issues[#sys_issues + 1] = "检测到新的 OOM kill: " .. oom_last:sub(1, 120) end
	if #sys_issues > 0 and (oom_new or (now - (tonumber(st.last_sys_at) or 0)) >= sys_cd) then
		st.last_sys_at = now
		dirty = true
		pcall(D.notify_event, "sys_alert", "路由器系统资源告警", table.concat(sys_issues, "\n"))
	end

	-- 3) QoSmate 异常 / 1:11 实时队列新增丢包
	local qos_ok = (sys.exec("tc qdisc show dev pppoe-wan 2>/dev/null | grep -q hfsc && echo active || true") or ""):match("active") ~= nil
	local rt_up_d, rt_dn_d = 0, 0
	if qos_ok then
		for _, c in ipairs(parse_tc_dir("pppoe-wan", "up")) do if c.id == "1:11" then rt_up_d = c.drops or 0 end end
		for _, c in ipairs(parse_tc_dir("ifb-pppoe-wan", "down")) do if c.id == "1:11" then rt_dn_d = c.drops or 0 end end
	end
	local qos_drop_thr = tonumber(cfg.qos_rt_drop_min) or 1
	local qos_cd = (tonumber(cfg.qos_cooldown_min) or 30) * 60
	local qos_issues = {}
	if not qos_ok and cfg.qos_check_down ~= false then
		qos_issues[#qos_issues + 1] = "pppoe-wan 未检测到 HFSC 队列，QoSmate 可能已停止"
	elseif qos_ok and (st.last_rt_drops_up == nil or st.last_rt_drops_dn == nil) then
		st.last_rt_drops_up, st.last_rt_drops_dn = rt_up_d, rt_dn_d
		dirty = true
	elseif qos_ok then
		local du_d = rt_up_d - (tonumber(st.last_rt_drops_up) or 0)
		local dd_d = rt_dn_d - (tonumber(st.last_rt_drops_dn) or 0)
		if du_d >= qos_drop_thr then qos_issues[#qos_issues + 1] = string.format("上行 1:11 (EF 实时队列) 新增丢包 %d (阈值 %d)", du_d, qos_drop_thr) end
		if dd_d >= qos_drop_thr then qos_issues[#qos_issues + 1] = string.format("下行 1:11 (EF 实时队列) 新增丢包 %d (阈值 %d)", dd_d, qos_drop_thr) end
		if du_d ~= 0 or dd_d ~= 0 then
			st.last_rt_drops_up, st.last_rt_drops_dn = rt_up_d, rt_dn_d
			dirty = true
		end
	end
	if #qos_issues > 0 and (now - (tonumber(st.last_qos_at) or 0)) >= qos_cd then
		st.last_qos_at = now
		dirty = true
		pcall(D.notify_event, "qos_alert", "QoSmate 队列异常告警", table.concat(qos_issues, "\n"))
	end

	if dirty then save_json(ALERT_STATE, st) end
end

local function read_trimmed_file(path)
	local s = read_raw(path)
	if not s then return nil end
	s = trim(s)
	if s == "" then return nil end
	return s
end

local function get_gw_static()
	if _gw_static then return _gw_static end

	local hostname = read_trimmed_file("/proc/sys/kernel/hostname") or "OpenWrt"
	local kernel = read_trimmed_file("/proc/sys/kernel/osrelease")
	if not kernel then
		local ver = read_raw("/proc/version") or ""
		kernel = ver:match("Linux version%s+(%S+)") or ""
	end

	local openwrt_ver, ow_rel, ow_arch = "", "", ""
	local rel_raw = read_raw("/etc/openwrt_release")
	if rel_raw then
		for line in rel_raw:gmatch("[^\n]+") do
			local k, v = line:match("^([A-Z0-9_]+)%s*=%s*(.+)$")
			if k and v then
				v = trim(v):gsub("^['\"]", ""):gsub("['\"]$", "")
				if k == "DISTRIB_DESCRIPTION" and v ~= "" then openwrt_ver = v
				elseif k == "DISTRIB_RELEASE" and v ~= "" then ow_rel = v
				elseif k == "DISTRIB_ARCH" and v ~= "" then ow_arch = v
				end
			end
		end
	end
	if openwrt_ver == "" then openwrt_ver = ow_rel end

	local model = read_trimmed_file("/tmp/sysinfo/model") or ""
	if model == "" then
		local prod = read_trimmed_file("/sys/devices/virtual/dmi/id/product_name") or ""
		local vend = read_trimmed_file("/sys/devices/virtual/dmi/id/sys_vendor") or ""
		if prod == "Default string" or prod == "To be filled by O.E.M." then prod = "" end
		if vend == "Default string" or vend == "To be filled by O.E.M." then vend = "" end
		if prod ~= "" and vend ~= "" and prod:sub(1, #vend):lower() ~= vend:lower() then
			model = vend .. " " .. prod
		elseif prod ~= "" then
			model = prod
		end
	end

	local cpu_model, cpu_cores = "", 0
	local cf = io.open("/proc/cpuinfo", "r")
	if cf then
		for line in cf:lines() do
			if line:match("^processor%s*:") then
				cpu_cores = cpu_cores + 1
			elseif cpu_model == "" then
				local m = line:match("^model name%s*:%s*(.+)$")
					or line:match("^Hardware%s*:%s*(.+)$")
					or line:match("^Processor%s*:%s*(.+)$")
					or line:match("^cpu model%s*:%s*(.+)$")
				if m then cpu_model = trim(m):gsub("%s+", " ") end
			end
		end
		cf:close()
	end
	if cpu_cores < 1 then cpu_cores = 1 end

	if model == "" or cpu_model == "" or openwrt_ver == "" or ow_arch == "" then
		local bout = sys.exec("ubus call system board 2>/dev/null") or ""
		local ok_b, b = pcall(jsonc.parse, bout)
		if ok_b and type(b) == "table" then
			if model == "" then
				model = trim(b.model or b.board_name or "")
			end
			if cpu_model == "" and b.system then
				cpu_model = trim(b.system):gsub("%s+", " ")
			end
			if openwrt_ver == "" and type(b.release) == "table" then
				openwrt_ver = trim(b.release.description or b.release.version or "")
			end
			if ow_arch == "" and type(b.release) == "table" then
				ow_arch = trim(b.release.target or "")
			end
		end
	end

	if ow_arch == "" then
		ow_arch = trim(sys.exec("uname -m 2>/dev/null") or "")
	end
	if cpu_model == "" then cpu_model = ow_arch end
	if model == "" then model = hostname end

	_gw_static = {
		hostname = hostname,
		model = model,
		arch = ow_arch,
		cpu_model = cpu_model,
		cpu_cores = cpu_cores,
		openwrt_ver = openwrt_ver,
		kernel = kernel,
	}
	return _gw_static
end

local function read_cpu_pct(now, load1, cpu_cores)
	local sf = io.open("/proc/stat", "r")
	local line = sf and sf:read("*l") or nil
	if sf then sf:close() end
	local pct = nil
	if line and line:match("^cpu%s+") then
		local nums = {}
		for tok in line:sub(4):gmatch("%d+") do
			nums[#nums + 1] = tonumber(tok) or 0
		end
		if #nums >= 4 then
			local user = nums[1] or 0
			local nice = nums[2] or 0
			local sys_t = nums[3] or 0
			local idle = nums[4] or 0
			local iowait = nums[5] or 0
			local irq = nums[6] or 0
			local softirq = nums[7] or 0
			local steal = nums[8] or 0
			local idle_all = idle + iowait
			local total = user + nice + sys_t + idle + iowait + irq + softirq + steal

			local prev = load_json(CPU_STAT_FILE, function() return nil end)
			if prev and prev.total and prev.idle then
				local dt_total = total - (tonumber(prev.total) or 0)
				local dt_idle = idle_all - (tonumber(prev.idle) or 0)
				if dt_total > 0 then
					if dt_idle < 0 then dt_idle = 0 end
					if dt_idle > dt_total then dt_idle = dt_total end
					pct = math.floor(((dt_total - dt_idle) * 1000) / dt_total + 0.5) / 10
				elseif prev.pct ~= nil then
					pct = tonumber(prev.pct)
				end
			end
			if pct == nil then
				local approx = ((tonumber(load1) or 0) / math.max(1, cpu_cores or 1)) * 100
				if approx > 100 then approx = 100 end
				if approx < 0 then approx = 0 end
				pct = math.floor(approx * 10 + 0.5) / 10
			end
			save_json(CPU_STAT_FILE, { total = total, idle = idle_all, pct = pct, ts = now })
		end
	end
	if pct == nil then
		local approx = ((tonumber(load1) or 0) / math.max(1, cpu_cores or 1)) * 100
		if approx > 100 then approx = 100 end
		pct = math.floor(approx * 10 + 0.5) / 10
	end
	return pct
end

local function read_temp_c()
	local paths = {
		"/sys/class/thermal/thermal_zone0/temp",
		"/sys/class/thermal/thermal_zone1/temp",
		"/sys/class/hwmon/hwmon0/temp1_input",
		"/sys/class/hwmon/hwmon1/temp1_input",
		"/sys/class/hwmon/hwmon0/temp2_input",
		"/sys/class/hwmon/hwmon1/temp2_input",
	}
	local best = nil
	for _, p in ipairs(paths) do
		local v = read_num(p)
		if v and v >= 1000 and v <= 120000 then
			if not best or v > best then best = v end
		end
	end
	if not best then return nil end
	return math.floor(best / 100 + 0.5) / 10
end

local function read_storage(now)
	if _df_cache and (now - (_df_cache.ts or 0)) < 30 then
		return _df_cache.data
	end
	local out = sys.exec("df -Pk /overlay / 2>/dev/null") or ""
	local pick_overlay, pick_root = nil, nil
	for line in out:gmatch("[^\n]+") do
		if not line:match("^Filesystem") then
			local tot, used, avail, pct_s, mnt = line:match("^%S+%s+(%d+)%s+(%d+)%s+(%d+)%s+(%d+)%%%s+(.+)$")
			if tot and mnt then
				mnt = trim(mnt)
				tot = tonumber(tot) or 0
				used = tonumber(used) or 0
				avail = tonumber(avail) or 0
				local pct = tot > 0 and (math.floor(used * 1000 / tot + 0.5) / 10) or (tonumber(pct_s) or 0)
				local rec = { total_kb = tot, used_kb = used, avail_kb = avail, pct = pct, mount = mnt }
				if mnt == "/overlay" then pick_overlay = rec
				elseif mnt == "/" then pick_root = rec
				end
			end
		end
	end
	local data = pick_overlay or pick_root
	_df_cache = { ts = now, data = data }
	return data
end

local function detect_wan_dev(wp)
	if fs.access("/sys/class/net/pppoe-wan") ~= nil then
		return "pppoe-wan"
	end
	local rf = io.open("/proc/net/route", "r")
	if rf then
		local first = true
		for line in rf:lines() do
			if first then first = false
			else
				local iface, dest = line:match("^(%S+)%s+(%S+)")
				if iface and dest == "00000000" then
					rf:close()
					return iface
				end
			end
		end
		rf:close()
	end
	if wp and type(wp.wan_dev) == "string" and wp.wan_dev ~= "" then
		return wp.wan_dev
	end
	return ""
end

local function geo_parse_wan(ip)
	if not D.geo_lookup or not ip or ip == "" or is_private_or_special(ip) then
		return "", nil
	end
	local g = D.geo_lookup(ip)
	if not g or g == "" or g:match("^Reserved") then
		return "", nil
	end
	local parts = {}
	for v in (tostring(g) .. "|"):gmatch("([^|]*)|") do
		parts[#parts + 1] = trim(v)
	end
	local ctry = parts[1] or ""
	local prov = parts[2] or ""
	local city = parts[3] or ""
	local isp = parts[4] or ""
	local iso = parts[5] or ""
	if ctry == "0" then ctry = "" end
	if prov == "0" then prov = "" end
	if city == "0" then city = "" end
	if isp == "0" then isp = "" end
	if iso == "0" then iso = "" end
	local cc = iso
	if cc == "" then
		if ctry == "中国" then cc = "CN" else cc = ctry end
	end
	return isp, {
		city = city,
		province = prov,
		isp = isp,
		cc = cc,
	}
end

function M.syshealth()
	local now = os.time()
	local ct_count = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0
	local ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144
	local ct_drop, ct_early, ct_insfail = 0, 0, 0
	local sf = io.open("/proc/net/stat/nf_conntrack", "r")
	if sf then
		local first = true
		for line in sf:lines() do
			if first then first = false
			else
				local f = {}
				for tok in line:gmatch("%S+") do f[#f + 1] = tonumber(tok, 16) or 0 end
				ct_insfail = ct_insfail + (f[10] or 0)
				ct_drop = ct_drop + (f[11] or 0)
				ct_early = ct_early + (f[12] or 0)
			end
		end
		sf:close()
	end

	local m_tot, m_avail = 0, 0
	local mf = io.open("/proc/meminfo", "r")
	if mf then
		for line in mf:lines() do
			local v = line:match("^MemTotal:%s+(%d+)")
			if v then m_tot = tonumber(v) or 0 end
			local a = line:match("^MemAvailable:%s+(%d+)")
			if a then m_avail = tonumber(a) or 0 end
		end
		mf:close()
	end
	local m_used = math.max(0, m_tot - m_avail)

	local la = read_raw("/proc/loadavg") or "0 0 0"
	local l1, l5, l15 = la:match("^(%S+)%s+(%S+)%s+(%S+)")
	local up_s = tonumber((read_raw("/proc/uptime") or "0"):match("^(%d+)")) or 0

	local gws = get_gw_static()
	local cpu_pct = read_cpu_pct(now, l1, gws.cpu_cores)
	local temp_c = read_temp_c()
	local storage = read_storage(now)

	local l_ip = get_lan_info(now) or ""
	local l_mac = (read_trimmed_file("/sys/class/net/br-lan/address") or ""):upper()

	local wp = load_json(WAN_PULSE_FILE, function()
		return load_json(WAN_PULSE_ALT, function() return nil end)
	end)
	local wp_ts = wp and (tonumber(wp.ts) or 0) or 0
	local wp_fresh = (wp ~= nil and (now - wp_ts) <= 600)

	local wan_dev = detect_wan_dev(wp)
	local wan_up = false
	if wan_dev ~= "" then
		local oper = read_trimmed_file("/sys/class/net/" .. wan_dev .. "/operstate") or ""
		if oper == "up" or (wan_dev:match("^ppp") and oper == "unknown") then
			wan_up = true
		elseif read_trimmed_file("/sys/class/net/" .. wan_dev .. "/carrier") == "1" then
			wan_up = true
		end
	end
	if not wan_up and wp_fresh and wp.wan_up == true then
		wan_up = true
	end

	local wan_ip = ""
	if wp_fresh and type(wp.wan_ip) == "string" and wp.wan_ip ~= "" then
		wan_ip = wp.wan_ip
	elseif wan_dev ~= "" then
		local ip_out = sys.exec("ip -4 addr show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""
		wan_ip = ip_out:match("inet%s+(%d+%.%d+%.%d+%.%d+)") or ""
	end
	local wan_ip6 = (wp and type(wp.wan_ip6) == "string") and wp.wan_ip6 or ""
	local wan_isp, wan_loc = geo_parse_wan(wan_ip)
	local latest = (wp and type(wp.latest) == "table") and wp.latest or nil
	local wan_lat_ms = latest and (latest.cn_ms or latest.proxy_ms or latest.dns_ms) or nil
	local wan_loss = wp and tonumber(wp.loss_pct) or nil

	local oom_out = sys.exec("dmesg 2>/dev/null | grep -i 'Killed process' | tail -n 5") or ""
	local oom_cnt, oom_last = 0, ""
	for line in oom_out:gmatch("[^\n]+") do
		oom_cnt = oom_cnt + 1
		oom_last = line:sub(1, 140)
	end

	local function svc(id, label, check_cmd)
		local p = (sys.exec(check_cmd .. " 2>/dev/null") or ""):gsub("^%s+", ""):gsub("%s+$", "")
		return { id = id, label = label, ok = (p ~= ""), detail = (p ~= "" and p or "stopped") }
	end
	local p_info = { engine = "none", label = "未启用" }
	local ok_prx, prxm = pcall(require, "zora.proxy")
	if ok_prx and prxm and prxm.detect then
		p_info = prxm.detect(false) or p_info
	end
	local p_active = (p_info.engine ~= nil and p_info.engine ~= "none")
	local honk_svc = {
		id = "honk",
		label = p_info.label or (p_active and p_info.engine or "未启用"),
		engine = p_info.engine or "none",
		ok = p_active,
		running = p_active,
		detail = p_active and ((p_info.label or p_info.engine) .. " active") or "未启用代理内核",
	}
	if not p_active then honk_svc.optional = true end
	local qos_ok = (sys.exec("tc qdisc show dev pppoe-wan 2>/dev/null | grep -q hfsc && echo active || true") or ""):match("active") ~= nil
	local services = {
		honk_svc,
		{ id = "qosmate", label = "QoSmate (HFSC+CAKE)", ok = qos_ok, detail = qos_ok and "active" or "inactive" },
		svc("wghome", "WireGuard (sing-box)", "pgrep -f 'wg-home/config.json' | head -n1"),
		svc("lucky", "Lucky", "pidof lucky"),
		svc("dnsmasq", "Dnsmasq", "pidof dnsmasq"),
		svc("zorawatch", "Zora Watcher", "p=$(awk '{print $1}' /var/run/zora-watch.pid 2>/dev/null); [ -n \"$p\" ] && kill -0 \"$p\" 2>/dev/null && echo \"$p\""),
	}

	local st = load_json(D.STUN_CACHE or STUN_CACHE, function() return nil end)
	local stun_cached = (type(st) == "table" and type(st.verdict) == "string" and st.verdict ~= "") and st or nil

	return {
		success = true,
		ts = now,
		conntrack = {
			count = ct_count,
			max = ct_max,
			pct = ct_max > 0 and math.floor(ct_count * 1000 / ct_max) / 10 or 0,
			drop = ct_drop,
			early_drop = ct_early,
			insert_failed = ct_insfail,
		},
		memory = {
			total_kb = m_tot,
			avail_kb = m_avail,
			used_kb = m_used,
			pct = m_tot > 0 and math.floor(m_used * 1000 / m_tot) / 10 or 0,
		},
		system = {
			load1 = l1 or "0", load5 = l5 or "0", load15 = l15 or "0",
			uptime_s = up_s,
			cpu_pct = cpu_pct,
			cpu_cores = gws.cpu_cores,
			temp_c = temp_c,
			oom_count = oom_cnt,
			oom_last = oom_last,
		},
		gateway = {
			hostname = gws.hostname,
			model = gws.model,
			arch = gws.arch,
			cpu_model = gws.cpu_model,
			cpu_cores = gws.cpu_cores,
			openwrt_ver = gws.openwrt_ver,
			kernel = gws.kernel,
			cpu_pct = cpu_pct,
			temp_c = temp_c,
			uptime_s = up_s,
			storage = storage,
			lan_ip = l_ip,
			lan_mac = l_mac,
			wan_dev = wan_dev,
			wan_up = wan_up,
			wan_ip = wan_ip,
			wan_ip6 = wan_ip6,
			wan_isp = wan_isp,
			wan_loc = wan_loc,
			wan_latency_ms = wan_lat_ms,
			wan_loss_pct = wan_loss,
			wan_latency = latest and {
				cn_ms = latest.cn_ms,
				proxy_ms = latest.proxy_ms,
				dns_ms = latest.dns_ms,
			} or nil,
			stun = stun_cached,
		},
		services = services,
		qos = {
			active = qos_ok,
			up = parse_tc_dir("pppoe-wan", "up"),
			down = parse_tc_dir("ifb-pppoe-wan", "down"),
		},
	}
end

-- ---- RPC: 一键 Fullcone STUN 自检 ----
function M.stuncheck()
	local now_pre = (D.now_fn and D.now_fn()) or os.time()
	local wp = load_json(WAN_PULSE_FILE, function()
		return load_json(WAN_PULSE_ALT, function() return nil end)
	end)
	local wp_ts = wp and (tonumber(wp.ts) or 0) or 0
	local wp_fresh = (wp ~= nil and (now_pre - wp_ts) <= 600)
	local wan_dev = detect_wan_dev(wp)
	local wan_ip = ""
	if wan_dev ~= "" then
		local ip_out = sys.exec("ip -4 addr show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""
		wan_ip = ip_out:match("inet%s+(%d+%.%d+%.%d+%.%d+)") or ""
	end
	if wan_ip == "" and wp_fresh and type(wp.wan_ip) == "string" and wp.wan_ip ~= "" then
		wan_ip = wp.wan_ip
	end

	local py = [=[
import socket, struct, os, json

def is_public_ipv4(ip):
    if not ip:
        return False
    try:
        p = [int(x) for x in ip.split(".")]
        if len(p) != 4 or any(x < 0 or x > 255 for x in p):
            return False
        a, b = p[0], p[1]
        if a in (0, 10, 127) or a >= 224:
            return False
        if a == 172 and 16 <= b <= 31:
            return False
        if a == 192 and b == 168:
            return False
        if a == 169 and b == 254:
            return False
        if a == 100 and 64 <= b <= 127:
            return False
        return True
    except Exception:
        return False

servers = [
    ("stun.chat.bilibili.com", 3478, "CN"),
    ("stun.miwifi.com", 3478, "CN"),
    ("stun.douyucdn.cn", 18000, "CN"),
    ("stun.voipbuster.com", 3478, "INTL"),
    ("stun.cloudflare.com", 3478, "INTL"),
    ("stun.l.google.com", 19302, "INTL"),
]

wan_ip = os.environ.get("ZORA_WAN_IP", "").strip()
wan_is_pub = is_public_ipv4(wan_ip)

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.settimeout(2.2)
sock.bind(("0.0.0.0", 0))
local_port = sock.getsockname()[1]

results = []

for host, port, region in servers:
    rec = {"server": f"{host}:{port}", "region": region, "ok": False, "mapped": "", "ip": "", "port": 0, "proxied": False, "error": ""}
    try:
        txid = os.urandom(12)
        req = struct.pack("!HHI12s", 0x0001, 0, 0x2112A442, txid)
        addr = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_DGRAM)[0][4]
        sock.sendto(req, addr)
        data, _ = sock.recvfrom(2048)
        if len(data) >= 20:
            off = 20
            while off + 4 <= len(data):
                atype, alen = struct.unpack("!HH", data[off:off+4])
                val = data[off+4:off+4+alen]
                if atype == 0x0020 and alen >= 8 and val[1] == 0x01:
                    mp = struct.unpack("!H", val[2:4])[0] ^ 0x2112
                    mip = socket.inet_ntoa(bytes(b ^ c for b, c in zip(val[4:8], struct.pack("!I", 0x2112A442))))
                    rec.update(ok=True, mapped=f"{mip}:{mp}", ip=mip, port=mp)
                    break
                elif atype == 0x0001 and alen >= 8 and val[1] == 0x01:
                    mp = struct.unpack("!H", val[2:4])[0]
                    mip = socket.inet_ntoa(val[4:8])
                    rec.update(ok=True, mapped=f"{mip}:{mp}", ip=mip, port=mp)
                    break
                off += 4 + ((alen + 3) & ~3)
            if not rec["ok"]:
                rec["error"] = "no mapped addr"
    except Exception as e:
        rec["error"] = str(e)[:60]
    results.append(rec)

sock.close()

# Filter out STUN probes intercepted by a transparent proxy (e.g. honk) so
# proxy egress IP/port does not trigger a false Symmetric NAT verdict.
ok_res = [r for r in results if r["ok"]]
all_ports = {r["port"] for r in ok_res}
all_ips = {r["ip"] for r in ok_res}
cn_res = [r for r in ok_res if r["region"] == "CN"]
intl_res = [r for r in ok_res if r["region"] == "INTL"]
cn_ok = len(cn_res)
intl_ok = len(intl_res)
cn_ports = {r["port"] for r in cn_res}
cn_ips = {r["ip"] for r in cn_res}
intl_ports = {r["port"] for r in intl_res}
intl_ips = {r["ip"] for r in intl_res}

if wan_is_pub:
    for r in ok_res:
        if r["ip"] and r["ip"] != wan_ip:
            r["proxied"] = True
else:
    ip_counts = {}
    for r in ok_res:
        if r["ip"]:
            ip_counts[r["ip"]] = ip_counts.get(r["ip"], 0) + 1
    if ip_counts:
        maj_ip, maj_cnt = max(ip_counts.items(), key=lambda kv: kv[1])
        if maj_cnt >= 2:
            outliers = [r for r in ok_res if r["ip"] != maj_ip]
            if len(outliers) == 1 and outliers[0]["region"] == "INTL":
                outliers[0]["proxied"] = True

direct_ok = [r for r in results if r["ok"] and not r.get("proxied")]
direct_cn = [r for r in direct_ok if r["region"] == "CN"]
proxied_cnt = sum(1 for r in results if r["ok"] and r.get("proxied"))
intl_diverged = bool(intl_ok > 0 and cn_ok > 0 and (intl_ips != cn_ips or intl_ports != cn_ports))

# Judge NAT type on direct WAN endpoints (excluding proxied replies). Prefer
# direct CN endpoints when >=2 reply so proxy-routed or TPROXY-redialed INTL
# probes (e.g. Google/Cloudflare via honk/OpenClash) never cause false Symmetric verdicts.
if len(direct_cn) >= 2:
    judge_set = direct_cn
    judge_ports = {r["port"] for r in judge_set}
    judge_ips = {r["ip"] for r in judge_set}
    fullcone = (len(judge_ports) == 1 and len(judge_ips) == 1)
    ok_flag = True
    verdict = "EIM / Fullcone consistent" if fullcone else f"Symmetric / divergent ({len(judge_ports)} direct ports)"
elif len(direct_ok) >= 2:
    judge_set = direct_ok
    judge_ports = {r["port"] for r in judge_set}
    judge_ips = {r["ip"] for r in judge_set}
    fullcone = (len(judge_ports) == 1 and len(judge_ips) == 1)
    ok_flag = True
    verdict = "EIM / Fullcone consistent" if fullcone else f"Symmetric / divergent ({len(judge_ports)} direct ports)"
else:
    judge_ports = {r["port"] for r in direct_ok}
    judge_ips = {r["ip"] for r in direct_ok}
    fullcone = False
    ok_flag = False
    verdict = "inconclusive"

print(json.dumps({
    "success": True,
    "local_port": local_port,
    "wan_ip": wan_ip,
    "ok": ok_flag,
    "fullcone": fullcone,
    "verdict": verdict,
    "unique_ports": len(judge_ports),
    "unique_ips": len(judge_ips),
    "all_unique_ports": len(all_ports),
    "all_unique_ips": len(all_ips),
    "cn_ok": cn_ok,
    "intl_ok": intl_ok,
    "intl_diverged": intl_diverged,
    "ok_count": len(direct_ok),
    "total_count": len([r for r in results if not r.get("proxied")]),
    "proxied_count": proxied_cnt,
    "results": results,
}))
]=]
	local pid = tostring(nixio.getpid())
	local tmp = "/tmp/zora-stun." .. pid .. ".py"
	local out_f = "/tmp/zora-stun." .. pid .. ".out"
	local f = io.open(tmp, "w")
	if not f then return D.err("cannot write stun probe") end
	f:write(py)
	f:close()
	os.remove(out_f)
	os.execute("ZORA_WAN_IP=" .. shq(wan_ip) .. " python3 " .. shq(tmp) .. " > " .. shq(out_f) .. " 2>/dev/null")
	local rf = io.open(out_f, "r")
	local raw = rf and rf:read("*a") or ""
	if rf then rf:close() end
	os.remove(tmp)
	os.remove(out_f)
	local ok, doc = pcall(jsonc.parse, raw)
	if ok and type(doc) == "table" then
		if doc.success then
			local now = (D.now_fn and D.now_fn()) or os.time()
			local res = type(doc.results) == "table" and doc.results or {}
			local ok_cnt, total_cnt, proxied_cnt, cn_cnt, intl_cnt = 0, 0, 0, 0, 0
			for i = 1, #res do
				if type(res[i]) == "table" then
					if res[i].ok then
						if res[i].region == "CN" then
							cn_cnt = cn_cnt + 1
						elseif res[i].region == "INTL" then
							intl_cnt = intl_cnt + 1
						end
					end
					if res[i].proxied then
						if res[i].ok then proxied_cnt = proxied_cnt + 1 end
					else
						total_cnt = total_cnt + 1
						if res[i].ok then ok_cnt = ok_cnt + 1 end
					end
				end
			end
			if doc.ok_count == nil then doc.ok_count = ok_cnt end
			if doc.total_count == nil then doc.total_count = total_cnt end
			if doc.proxied_count == nil then doc.proxied_count = proxied_cnt end
			if doc.cn_ok == nil then doc.cn_ok = cn_cnt end
			if doc.intl_ok == nil then doc.intl_ok = intl_cnt end
			doc.ts = now
			save_json(D.STUN_CACHE or STUN_CACHE, {
				ts = now,
				ok = doc.ok == true,
				fullcone = doc.fullcone == true,
				verdict = doc.verdict,
				unique_ports = tonumber(doc.unique_ports) or 0,
				unique_ips = tonumber(doc.unique_ips) or 0,
				ok_count = tonumber(doc.ok_count) or ok_cnt,
				total_count = tonumber(doc.total_count) or total_cnt,
				proxied_count = tonumber(doc.proxied_count) or proxied_cnt,
				cn_ok = tonumber(doc.cn_ok) or cn_cnt,
				intl_ok = tonumber(doc.intl_ok) or intl_cnt,
				intl_diverged = doc.intl_diverged == true,
				local_port = tonumber(doc.local_port) or 0,
			})
		end
		return doc
	end
	return D.err("stun probe failed")
end

function M.setup(deps)
	D = deps or {}
	_hist_mem = nil
end

return M
