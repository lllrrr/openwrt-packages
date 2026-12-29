-- zora/traffic.lua — Dual-source 4-way traffic accounting, rate/CT limits, syshealth & STUN check
-- Hot 1s samples & baselines live in /tmp (tmpfs); flash checkpoints are dirty-gated.
-- Rate & soft conntrack limits live in standalone table inet zora_limit (92-zora-limit.nft).

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local M, D = {}, {}
local P = {
	LIVE = "/tmp/zora-traffic-live.json", HONK_CT = "/tmp/zora-traffic-honk.json",
	NF_CT = "/tmp/zora-traffic-ct.json", CT_APP = "/tmp/zora-ct-app.json",
	WAN_CT = "/tmp/zora-traffic-wan.json", HIST_TMP = "/tmp/zora-traffic-hist.json",
	FLUSH_TS = "/tmp/zora-traffic-flush.ts", LAN_CACHE = "/tmp/zora-lan.json",
	LOCK = "/tmp/zora-traffic.lock", HIST_FILE = "/etc/zora/traffic_history.json",
	LIMIT_FILE = "/etc/zora/limits.json", LIMIT_NFT = "/usr/share/nftables.d/ruleset-post/92-zora-limit.nft",
	ALERT_STATE = "/etc/zora/alert_state.json", ALERT_CFG = "/etc/zora/alert_cfg.json",
	CPU_STAT = "/tmp/zora-cpu-stat", WAN_PULSE = "/tmp/zora-wan-pulse.json",
	WAN_PULSE_ALT = "/tmp/zora-wanpulse.json", STUN_CACHE = "/tmp/zora-stun-cache.json",
}
local RRD = {
	MINS_TMP = "/tmp/zora-traffic-mins.json", MINCUR_TMP = "/tmp/zora-traffic-mincur.json",
	MINS_FILE = "/etc/zora/traffic_mins.json", MINS_MAX = 10080,
	MINS_FLUSH_SEC = 900, HOURS_MAX = 720, DAYS_MAX = 90,
}
local S = {
	hist_mem = nil, hist_stat_key = nil, hist_tmp_ts = 0, hist_tmp_dirty = false,
	live_mem = nil, live_disk_key = nil, live_save_ts = 0, live_dirty = false,
	conn_snap = nil, oom_cache = nil,
	honk_ct = nil, nf_ct = nil, wan_ct = nil, mincur = nil, mincur_ts = 0,
	ct_app_mem = nil, ct_app_ts = 0, ct_save_ts = 0,
	flow_rates = {}, dest_rates = {}, flow_rates_ts = 0,
	gw_static = nil, df_cache = nil,
}
S.util = util
S.netm = (pcall(require, "zora.net") and require("zora.net")) or nil

local function is_daemon()
	return rawget(_G, "ZORA_DAEMON") == true
end

local function file_stat_key(path)
	local st = fs.stat(path)
	if not st then return nil end
	return tostring(tonumber(st.mtime) or 0) .. ":" .. tostring(tonumber(st.size) or 0) .. ":" .. tostring(tonumber(st.ino) or 0)
end

local function hist_disk_key()
	local tk = file_stat_key(D.HIST_TMP or P.HIST_TMP)
	if tk then return "t:" .. tk end
	local fk = file_stat_key(D.HIST_FILE or P.HIST_FILE)
	if fk then return "f:" .. fk end
	return "none"
end

local function clear_daemon_caches()
	S.hist_mem = nil
	S.hist_stat_key = nil
	S.hist_tmp_ts = 0
	S.hist_tmp_dirty = false
	S.live_mem = nil
	S.live_disk_key = nil
	S.live_save_ts = 0
	S.live_dirty = false
	S.conn_snap = nil
	S.oom_cache = nil
	S.honk_ct = nil
	S.nf_ct = nil
	S.wan_ct = nil
	S.mincur = nil
	S.mincur_ts = 0
	S.ct_app_mem = nil
	S.ct_app_ts = 0
	S.ct_save_ts = 0
	S.flow_rates = {}
	S.dest_rates = {}
	S.flow_rates_ts = 0
end

local trim = util and util.trim or function(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end
local function shq(v) if D.shq then return D.shq(v) end return util and util.shq(v) or jsonm.shq(v) end
local function now_ts() if D.now_fn then return D.now_fn() end return os.time() end

local function read_raw(path)
	if D.read_all then return D.read_all(path) end
	if util and util.read_all then return util.read_all(path) end
	local f = io.open(path, "r"); if not f then return nil end
	local s = f:read("*a"); f:close(); return s
end

local function load_json(path, fallback)
	local f = io.open(path, "r"); if not f then return fallback() end
	local raw = f:read("*a") or ""; f:close()
	if raw == "" then return fallback() end
	local ok, v = pcall(jsonc.parse, raw)
	return (ok and type(v) == "table") and v or fallback()
end

local function save_json(path, tbl)
	local dir = path:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) end
	local tmp = path .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w"); if not f then return false end
	local ok, enc = pcall(jsonc.stringify, tbl)
	if not ok or not enc then f:close(); os.remove(tmp); return false end
	local okw, okc = f:write(enc), f:close()
	if not okw or okc == false or not os.rename(tmp, path) then os.remove(tmp); return false end
	if jsonm and jsonm.invalidate_cache then jsonm.invalidate_cache(path) end
	return true
end

function S.live_disk_key_now()
	return file_stat_key(D.LIVE_FILE or P.LIVE) or "none"
end

function S.load_live(default_fn)
	local path = D.LIVE_FILE or P.LIVE
	if is_daemon() then
		local cur_key = file_stat_key(path) or "none"
		if S.live_mem and S.live_disk_key == cur_key then
			return S.live_mem
		end
		local lv = load_json(path, function() return nil end)
		if type(lv) == "table" then
			S.live_mem = lv
			S.live_disk_key = cur_key
			S.live_dirty = false
			return lv
		end
		S.live_mem = nil
		S.live_disk_key = cur_key
		S.live_dirty = false
		return default_fn and default_fn() or nil
	end
	S.live_mem = nil
	S.live_disk_key = nil
	S.live_dirty = false
	return load_json(path, default_fn or function() return nil end)
end

function S.split_hp(s)
	if type(s) ~= "string" or s == "" then return "", 0 end
	local ip, p = s:match("^%[([^%]]+)%]:(%d+)$")
	if ip then return ip, tonumber(p) or 0 end
	ip, p = s:match("^([^:]+):(%d+)$")
	if ip then return ip, tonumber(p) or 0 end
	return s, 0
end

local function with_lock(fn, retry)
	local fd = nixio.open(D.LOCK_FILE or P.LOCK, "w+"); if not fd then return nil end
	local locked = fd:lock("tlock")
	if not locked and retry then
		local deadline = os.time() + 2
		while not locked and os.time() < deadline do nixio.nanosleep(0, 20000000); locked = fd:lock("tlock") end
	end
	if not locked then fd:close(); return nil end
	local ok, res = pcall(fn)
	fd:lock("ulock"); fd:close()
	return ok and res or nil
end

local function read_num(path)
	local f = io.open(path, "r"); if not f then return nil end
	local s = f:read("*l"); f:close(); return tonumber(s)
end

local function read_trimmed_file(path)
	local s = read_raw(path); if not s then return nil end
	s = trim(s); return s ~= "" and s or nil
end

local function is_private_or_special(ip)
	if not ip then return true end
	local a, b = ip:match("^(%d+)%.(%d+)%.")
	a, b = tonumber(a), tonumber(b)
	if not a then return true end
	return a == 10 or a == 127 or a == 0 or (a == 192 and b == 168)
		or (a == 172 and b >= 16 and b <= 31) or (a == 100 and b >= 64 and b <= 127)
		or (a == 169 and b == 254) or a >= 224
end

local function clean_dev(d)
	if type(d) ~= "string" then return nil end
	d = trim(d):match("^([^%s]+)")
	if not d or d == "" or not d:match("^[%w%-%._]+$") then return nil end
	return d
end

local function detect_lan_dev()
	if fs.access("/sys/class/net/br-lan") ~= nil then return "br-lan" end
	if util and util.uci_get_path then
		local ok1, v1 = pcall(util.uci_get_path, "network.lan.device")
		local d1 = ok1 and clean_dev(v1) or nil
		if d1 and d1 ~= "lo" then return d1 end
		local ok2, v2 = pcall(util.uci_get_path, "network.lan.ifname")
		local d2 = ok2 and clean_dev(v2) or nil
		if d2 and d2 ~= "lo" then return d2 end
	end
	return "br-lan"
end

local function detect_wan_dev(wp)
	local rf = io.open("/proc/net/route", "r")
	if rf then
		local first = true
		for line in rf:lines() do
			if first then first = false
			else
				local iface, dest, flags = line:match("^(%S+)%s+(%x+)%s+%x+%s+(%x+)")
				if iface and dest == "00000000" and flags and ((tonumber(flags, 16) or 0) % 2) == 1 then
					local d = clean_dev(iface)
					if d and d ~= "lo" then rf:close(); return d end
				end
			end
		end
		rf:close()
	end
	if util and util.uci_get_path then
		local ok1, v1 = pcall(util.uci_get_path, "network.wan.device")
		local d1 = ok1 and clean_dev(v1) or nil
		if d1 and d1 ~= "lo" then return d1 end
		local ok2, v2 = pcall(util.uci_get_path, "network.wan.ifname")
		local d2 = ok2 and clean_dev(v2) or nil
		if d2 and d2 ~= "lo" then return d2 end
	end
	if wp then
		local d = clean_dev(wp.wan_dev)
		if d and d ~= "lo" then return d end
	end
	if fs.access("/sys/class/net/pppoe-wan") ~= nil then return "pppoe-wan" end
	return "eth1"
end

local function get_lan_info(now)
	now = now or os.time()
	local lan_cache = D.LAN_CACHE or P.LAN_CACHE
	local c = load_json(lan_cache, function() return nil end)
	if c and c.ts and (now - (tonumber(c.ts) or 0)) < 60 and c.ip and c.prefix then return c.ip, c.prefix end
	local lan_dev, ip = detect_lan_dev(), nil
	if util and util.uci_get_path then
		local ok_u, v = pcall(util.uci_get_path, "network.lan.ipaddr")
		if ok_u and type(v) == "string" then ip = v:match("(%d+%.%d+%.%d+%.%d+)") end
	end
	if not ip and util and util.iface_ipv4 then
		local ok_i, v = pcall(util.iface_ipv4, lan_dev)
		if ok_i and type(v) == "string" then ip = v:match("(%d+%.%d+%.%d+%.%d+)") end
	end
	if not ip then
		ip = (sys.exec("uci -q get network.lan.ipaddr 2>/dev/null") or ""):match("(%d+%.%d+%.%d+%.%d+)")
			or (sys.exec("ip -4 addr show dev " .. shq(lan_dev) .. " 2>/dev/null") or ""):match("inet%s+(%d+%.%d+%.%d+%.%d+)") or "192.168.1.1"
	end
	local p = (D.lan_prefix and D.lan_prefix()) or ip:match("^(%d+%.%d+%.%d+%.)")
	if p and not p:match("%.$") then p = p .. "." end
	p = p or "192.168.1."
	save_json(lan_cache, { ts = now, ip = ip, prefix = p })
	return ip, p
end

local function norm_ip4(s)
	if type(s) ~= "string" then return nil end
	local a, b, c, d = trim(s):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	return string.format("%d.%d.%d.%d", a, b, c, d), a
end

function S.is_router_ip(ip, topo)
	if type(ip) ~= "string" or ip == "" then return false end
	if type(topo) == "string" then return ip == topo end
	return type(topo) == "table" and type(topo.router_ips) == "table" and topo.router_ips[ip] == true
end

function S.is_lan_client(ip, topo)
	if type(ip) ~= "string" or ip == "" then return false end
	if S.netm and S.netm.is_lan_client_ip then
		return S.netm.is_lan_client_ip(ip, topo)
	end
	if S.is_router_ip(ip, topo) then return false end
	local pfx = type(topo) == "table" and topo.primary_prefix or nil
	return type(pfx) == "string" and pfx ~= "" and ip:sub(1, #pfx) == pfx
end

function S.get_lan_topo(now)
	now = now or now_ts()
	if D.lan_topology ~= nil then
		local t = (type(D.lan_topology) == "function") and D.lan_topology(now) or D.lan_topology
		if type(t) == "table" then
			if type(t.subnets) == "table" and type(t.router_ips) == "table" and type(t.dev_set) == "table" then
				return t
			end
			if S.netm and S.netm.build_lan_topology then
				return S.netm.build_lan_topology(t, { ts = now, skip_exclude = true })
			end
			return t
		end
	end
	if D.lan_prefix ~= nil then
		local pfx = (type(D.lan_prefix) == "function") and D.lan_prefix() or D.lan_prefix
		if type(pfx) == "string" and pfx ~= "" then
			if not pfx:match("%.$") then pfx = pfx .. "." end
			local r_ip = get_lan_info(now)
			local ip = (type(r_ip) == "string" and r_ip:sub(1, #pfx) == pfx) and r_ip or (pfx .. "1")
			if norm_ip4(ip) and S.netm and S.netm.build_lan_topology then
				return S.netm.build_lan_topology({ { dev = detect_lan_dev(), ip = ip, plen = 24 } }, { ts = now, skip_exclude = true })
			end
		end
	end
	if S.netm and S.netm.get_lan_topology then
		local topo = S.netm.get_lan_topology(now)
		if type(topo) == "table" and type(topo.subnets) == "table" and #topo.subnets > 0 then
			return topo
		end
	end
	local r_ip, pfx = get_lan_info(now)
	local dev = detect_lan_dev()
	local ip = (type(r_ip) == "string" and norm_ip4(r_ip)) or ((pfx or "192.168.1.") .. "1")
	if S.netm and S.netm.build_lan_topology then
		return S.netm.build_lan_topology({ { dev = dev, ip = ip, plen = 24 } }, { ts = now, skip_exclude = true })
	end
	return {
		devs = { dev }, dev_set = { [dev] = true }, router_ips = { [ip] = true },
		primary_dev = dev, primary_ip = ip, primary_prefix = pfx or "192.168.1.", subnets = {},
	}
end

local function valid_lan_ip(ip, r_ip_or_topo)
	local norm, a = norm_ip4(tostring(ip or ""))
	if not norm or a == 0 or a == 127 or a >= 224 then return nil end
	if type(r_ip_or_topo) == "table" then
		if S.is_router_ip(norm, r_ip_or_topo) then return nil end
		if r_ip_or_topo.primary_ip and norm == r_ip_or_topo.primary_ip then return nil end
	elseif type(r_ip_or_topo) == "string" and norm == r_ip_or_topo then
		return nil
	end
	return norm
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") or m == "00:00:00:00:00:00" then return nil end
	return m
end

local function arp_mac_to_ip(topo)
	local m, f = {}, io.open("/proc/net/arp", "r")
	local dev_set = (type(topo) == "table" and type(topo.dev_set) == "table" and next(topo.dev_set) ~= nil) and topo.dev_set or nil
	if f then
		local first = true
		for line in f:lines() do
			if first then first = false
			else
				local ip, _, _, mac, _, dev = line:match("^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)%s+(%S+)%s+(%S+)")
				if not ip then
					ip, _, _, mac = line:match("^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)")
				end
				if ip and mac and mac ~= "00:00:00:00:00:00" then
					if not dev_set or (dev and dev_set[dev] == true) then
						m[mac:lower()] = ip
					end
				end
			end
		end
		f:close()
	end
	return m
end

local function load_hist()
	if is_daemon() then
		local cur_key = hist_disk_key()
		if S.hist_mem and S.hist_stat_key == cur_key then
			return S.hist_mem
		end
		local h = load_json(D.HIST_TMP or P.HIST_TMP, function()
			return load_json(D.HIST_FILE or P.HIST_FILE, function() return { hours = {}, days = {}, updated = 0 } end)
		end)
		if type(h.hours) ~= "table" then h.hours = {} end
		if type(h.days) ~= "table" then h.days = {} end
		S.hist_mem = h
		S.hist_stat_key = cur_key
		S.hist_tmp_dirty = false
		return h
	end
	if S.hist_mem then return S.hist_mem end
	local h = load_json(D.HIST_TMP or P.HIST_TMP, function()
		return load_json(D.HIST_FILE or P.HIST_FILE, function() return { hours = {}, days = {}, updated = 0 } end)
	end)
	if type(h.hours) ~= "table" then h.hours = {} end
	if type(h.days) ~= "table" then h.days = {} end
	S.hist_mem = h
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
	bucket.du, bucket.dd = (bucket.du or 0) + dup_u, (bucket.dd or 0) + dup_d
	bucket.pu, bucket.pd = (bucket.pu or 0) + pup_u, (bucket.pd or 0) + pup_d
	if not bucket.dev then bucket.dev = {} end
	local d = bucket.dev[ip]; if not d then d = { 0, 0, 0, 0 }; bucket.dev[ip] = d end
	d[1], d[2], d[3], d[4] = d[1] + dup_u, d[2] + dup_d, d[3] + pup_u, d[4] + pup_d
end

local function fmt_4way(du, dd, pu, pd, extra)
	local r = extra or {}
	r.du, r.dd, r.pu, r.pd = du, dd, pu, pd
	r.direct, r.proxy = du + dd, pu + pd
	r.up, r.dn = du + pu, dd + pd
	r.total = du + dd + pu + pd
	return r
end

function RRD.load_mins()
	local doc = load_json(D.MINS_TMP or RRD.MINS_TMP, function()
		return load_json(D.MINS_FILE or RRD.MINS_FILE, function() return { v = 1, last_flush = 0, pts = {} } end)
	end)
	if type(doc) ~= "table" then doc = { v = 1, last_flush = 0, pts = {} } end
	if type(doc.pts) ~= "table" then
		doc.pts = {}
		if type(doc.m) == "table" then
			local ks = {}
			for k in pairs(doc.m) do local n = tonumber(k); if n then ks[#ks + 1] = n end end
			table.sort(ks)
			for _, t in ipairs(ks) do
				local v = doc.m[tostring(t)] or doc.m[t]
				if type(v) == "table" then
					doc.pts[#doc.pts + 1] = { math.floor(t / 60) * 60, tonumber(v[1]) or 0, tonumber(v[2]) or 0, tonumber(v[3]) or 0, tonumber(v[4]) or 0 }
				end
			end
			doc.m = nil
		end
	end
	doc.v, doc.last_flush, doc.dirty = 1, tonumber(doc.last_flush) or 0, (doc.dirty == true)
	return doc
end

function RRD.upsert_min(pts, min_ts, dd, du, pd, pu)
	min_ts = math.floor((tonumber(min_ts) or 0) / 60) * 60
	dd, du, pd, pu = tonumber(dd) or 0, tonumber(du) or 0, tonumber(pd) or 0, tonumber(pu) or 0
	local n = #pts
	local function add_to(p)
		p[2], p[3] = (tonumber(p[2]) or 0) + dd, (tonumber(p[3]) or 0) + du
		p[4], p[5] = (tonumber(p[4]) or 0) + pd, (tonumber(p[5]) or 0) + pu
	end
	if n == 0 or (tonumber(pts[n][1]) or 0) < min_ts then pts[n + 1] = { min_ts, dd, du, pd, pu }
	elseif (tonumber(pts[n][1]) or 0) == min_ts then add_to(pts[n])
	else
		local found = false
		for i = n - 1, 1, -1 do
			local ti = tonumber(pts[i][1]) or 0
			if ti == min_ts then add_to(pts[i]); found = true; break
			elseif ti < min_ts then table.insert(pts, i + 1, { min_ts, dd, du, pd, pu }); found = true; break end
		end
		if not found then table.insert(pts, 1, { min_ts, dd, du, pd, pu }) end
	end
	local pol = jsonm.load_storage_policy(D.STATE_DIR)
	local max_mins = (pol and pol.traffic_1m_days or 7) * 1440
	local excess = #pts - max_mins
	if excess > 0 then
		local trimmed = {}
		for i = excess + 1, #pts do trimmed[#trimmed + 1] = pts[i] end
		return trimmed
	end
	return pts
end

function RRD.load_mins_merged()
	local doc = RRD.load_mins()
	local mcur
	if is_daemon() and S.mincur ~= nil then
		mcur = S.mincur
	else
		mcur = load_json(D.MINCUR_TMP or RRD.MINCUR_TMP, function() return nil end)
	end
	if type(mcur) == "table" and tonumber(mcur.t) then
		doc.pts = RRD.upsert_min(doc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
	end
	return doc
end

function RRD.parse_day_ts(dstr)
	local y, mo, dy = tostring(dstr or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
	return y and os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(dy), hour = 0, min = 0, sec = 0 }) or nil
end

function RRD.parse_hour_ts(hstr)
	local y, mo, dy, hr = tostring(hstr or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)%s+(%d%d)$")
	return y and os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(dy), hour = tonumber(hr), min = 0, sec = 0 }) or nil
end

local function is_honk_proxy(c)
	local ob = tostring(c.outbound or ""):lower()
	if ob == "block" or ob == "reject" then return nil end
	if ob == "direct" or ob == "autodirect" or ob == "d1rect" or ob == "" then
		return (type(c.chain) == "table" and #c.chain > 0)
	end
	return true
end

local function load_limits()
	local path = D.LIMIT_FILE or D.LIMITS_FILE or P.LIMIT_FILE
	local cfg = jsonm.load_cached(path, function() return { rules = {} } end)
	if type(cfg) ~= "table" or type(cfg.rules) ~= "table" then return { rules = {} } end
	return cfg
end
local function load_limits_rw()
	local path = D.LIMIT_FILE or D.LIMITS_FILE or P.LIMIT_FILE
	local cfg = load_json(path, function() return { rules = {} } end)
	if type(cfg.rules) ~= "table" then cfg.rules = {} end
	return cfg
end
local function save_limits(cfg) return save_json(D.LIMIT_FILE or D.LIMITS_FILE or P.LIMIT_FILE, cfg) end

-- Keep hm_to_min + rule_schedule_active contiguous before build_limit_nft (extracted by test/pbt_lua.lua)
local function hm_to_min(s)
	local h, m = tostring(s or ""):match("^(%d%d?):(%d%d)$")
	if not h then return nil end
	h, m = tonumber(h), tonumber(m)
	if not h or not m or h < 0 or h > 23 or m < 0 or m > 59 then return nil end
	return h * 60 + m
end

local function rule_schedule_active(r, now)
	if r.enabled == false then return false end
	local start_m, stop_m = hm_to_min(r.start), hm_to_min(r.stop)
	if not start_m or not stop_m or start_m == stop_m then return true end
	local t = os.date("*t", now or os.time())
	local wday_iso = (t.wday == 1) and 7 or (t.wday - 1)
	local yday_iso = (wday_iso == 1) and 7 or (wday_iso - 1)
	local cur_m = t.hour * 60 + t.min
	local has_days = (type(r.days) == "table" and #r.days > 0)
	local function day_in(target_day)
		if not has_days then return true end
		for _, d in ipairs(r.days) do if tonumber(d) == target_day then return true end end
		return false
	end
	if start_m < stop_m then return day_in(wday_iso) and cur_m >= start_m and cur_m < stop_m end
	return (cur_m >= start_m and day_in(wday_iso)) or (cur_m < stop_m and day_in(yday_iso))
end

local function build_limit_nft(cfg, now, capped)
	local topo = S.get_lan_topo(now)
	local devs, rips = {}, {}
	if type(topo) == "table" and type(topo.devs) == "table" then
		for i = 1, #topo.devs do
			local d = clean_dev(topo.devs[i])
			if d then devs[#devs + 1] = d end
		end
	end
	if #devs == 0 then devs[1] = detect_lan_dev() end
	if type(topo) == "table" and type(topo.router_ips) == "table" then
		for rip, v in pairs(topo.router_ips) do
			if v == true and norm_ip4(rip) then rips[#rips + 1] = rip end
		end
		table.sort(rips)
	end
	if #rips == 0 then
		local fallback_ip = (type(topo) == "table" and topo.primary_ip) or get_lan_info(now) or "192.168.1.1"
		rips[1] = fallback_ip
	end
	local dev_expr
	if #devs == 1 then
		dev_expr = '"' .. devs[1] .. '"'
	else
		local q = {}
		for i = 1, #devs do q[i] = '"' .. devs[i] .. '"' end
		dev_expr = "{ " .. table.concat(q, ", ") .. " }"
	end
	local rip_expr = (#rips == 1) and rips[1] or ("{ " .. table.concat(rips, ", ") .. " }")

	local fwd_lines, in_lines, out_lines, active_cnt = {}, {}, {}, 0
	for _, r in ipairs(cfg.rules or {}) do
		local ip = valid_lan_ip(r.ip, topo)
		if ip and rule_schedule_active(r, now) then
			local up, dn, ct_lim = tonumber(r.up_mbps) or 0, tonumber(r.down_mbps) or 0, tonumber(r.ct_limit) or 0
			if ct_lim > 0 and capped[ip] then
				fwd_lines[#fwd_lines + 1] = string.format('\tip saddr %s ct state new counter drop comment "zora-ctcap:%s"', ip, ip)
				in_lines[#in_lines + 1] = string.format('\tiifname %s ip saddr %s ip daddr != %s ct state new counter drop comment "zora-ctcap:%s"', dev_expr, ip, rip_expr, ip)
				active_cnt = active_cnt + 1
			end
			if up > 0 then
				local kb = math.max(16, math.floor(up * 125))
				local burst = math.max(64, math.floor(kb / 2))
				fwd_lines[#fwd_lines + 1] = string.format('\tip saddr %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:up:%s"', ip, kb, burst, ip)
				in_lines[#in_lines + 1] = string.format('\tiifname %s ip saddr %s ip daddr != %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:up:%s"', dev_expr, ip, rip_expr, kb, burst, ip)
				active_cnt = active_cnt + 1
			end
			if dn > 0 then
				local kb = math.max(16, math.floor(dn * 125))
				local burst = math.max(64, math.floor(kb / 2))
				fwd_lines[#fwd_lines + 1] = string.format('\tip daddr %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:dn:%s"', ip, kb, burst, ip)
				out_lines[#out_lines + 1] = string.format('\toifname %s ip daddr %s ip saddr != %s limit rate over %d kbytes/second burst %d kbytes counter drop comment "zora-lim:dn:%s"', dev_expr, ip, rip_expr, kb, burst, ip)
				active_cnt = active_cnt + 1
			end
		end
	end
	if active_cnt == 0 then return nil end

	local lines = {
		"# Generated by luci.zora (traffic.lua) - do not edit by hand",
		"# Revert: rm " .. P.LIMIT_NFT .. " && nft delete table inet zora_limit", "",
		"table inet zora_limit", "delete table inet zora_limit", "",
		"table inet zora_limit {",
		"\tchain limit_fwd {", "\t\ttype filter hook forward priority -2; policy accept;",
	}
	if #fwd_lines > 0 then
		lines[#lines + 1] = "\t\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12 } ip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return"
		for _, l in ipairs(fwd_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"; lines[#lines + 1] = "\tchain limit_in {"; lines[#lines + 1] = "\t\ttype filter hook input priority -2; policy accept;"
	if #in_lines > 0 then
		lines[#lines + 1] = '\tip daddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return'
		for _, l in ipairs(in_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"; lines[#lines + 1] = "\tchain limit_out {"; lines[#lines + 1] = "\t\ttype filter hook output priority -2; policy accept;"
	if #out_lines > 0 then
		lines[#lines + 1] = '\tip saddr { 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 224.0.0.0/4, 255.255.255.255 } return'
		for _, l in ipairs(out_lines) do lines[#lines + 1] = l end
	end
	lines[#lines + 1] = "\t}"; lines[#lines + 1] = "}"
	return table.concat(lines, "\n") .. "\n"
end

function M.apply_limits(now, force, capped_override)
	now = now or os.time()
	local limit_nft = D.LIMIT_NFT or P.LIMIT_NFT
	local capped = capped_override
	if type(capped) ~= "table" then
		local prev_live = S.load_live(function() return {} end)
		capped = type(prev_live.capped) == "table" and prev_live.capped or {}
	end
	local txt, disk = build_limit_nft(load_limits(), now, capped), read_raw(limit_nft)
	if not txt then
		if not force and disk == nil then return true end
		fs.unlink(limit_nft)
		sys.call("nft delete table inet zora_limit 2>/dev/null || true")
		return true
	end
	if not force and disk == txt then return true end
	local dir = limit_nft:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) end
	local tmp = limit_nft .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w"); if not f then return false end
	local okw, okc = f:write(txt), f:close()
	if not okw or okc == false or sys.call("nft -c -f " .. shq(tmp) .. " >/dev/null 2>&1") ~= 0 or not os.rename(tmp, limit_nft) then
		os.remove(tmp); return false
	end
	return sys.call("nft -f " .. shq(limit_nft) .. " >/dev/null 2>&1") == 0
end

local function retain_recent_ct(prev, cur, now)
	if not prev then return end
	for k, old in pairs(prev) do
		if not cur[k] then
			local ts = tonumber(old[3]) or now
			if (now - ts) < 180 then cur[k] = { old[1], old[2], ts } end
		end
	end
end

function S.is_tracked_ip(ip, topo, now)
	if not ip or ip == "" or S.is_router_ip(ip, topo) then return false end
	if S.is_lan_client(ip, topo) then return true end
	if D.match_ingress and D.match_ingress(ip, now) ~= nil then return true end
	return false
end

function S.valid_ingress_peer(peer_ip, topo, self_ip)
	if type(peer_ip) ~= "string" or peer_ip == "" or S.is_router_ip(peer_ip, topo) then return false end
	if self_ip and self_ip ~= "" and peer_ip == self_ip then return false end
	local a, b = peer_ip:match("^(%d+)%.(%d+)%.")
	a, b = tonumber(a), tonumber(b)
	if not a or not b then return false end
	return a ~= 0 and a ~= 127 and a < 224 and not (a == 169 and b == 254)
end

function M.poll(now, honk_doc)
	return with_lock(function()
		local daemon = is_daemon()
		if not daemon then S.hist_mem = nil; S.conn_snap = nil end
		now = now or os.time()
		local save_ct = (not daemon) or S.ct_save_ts == 0 or (now - S.ct_save_ts) >= 15 or now < S.ct_save_ts
		local topo = S.get_lan_topo(now)
		local mac2ip = arp_mac_to_ip(topo)
		local live = S.load_live(function() return { ts = 0, bps = {}, capped = {} } end)
		local ring = (type(live) == "table" and type(live.ring) == "table") and live.ring or {}
		local capped = type(live.capped) == "table" and live.capped or {}
		local gap = (live.ts and live.ts > 0) and (now - live.ts) or 999999
		local dt = (gap >= 1 and gap <= 30) and gap or 1
		local warmup_start = (gap > 120) and now or (tonumber(live.warmup_ts) or 0)
		local in_warmup = (warmup_start > 0 and (now - warmup_start) < 8)
		if not in_warmup then warmup_start = 0 end

		local delta, flow_rates, dest_rates = {}, {}, {}
		local snap_honk = (daemon and type(honk_doc) == "table") and {} or nil
		local snap_ct = daemon and {} or nil
		local function add_d(ip, du, dd, pu, pd)
			if not S.is_tracked_ip(ip, topo, now) or du + dd + pu + pd <= 0 then return end
			local d = delta[ip]; if not d then d = { 0, 0, 0, 0 }; delta[ip] = d end
			d[1], d[2], d[3], d[4] = d[1] + du, d[2] + dd, d[3] + pu, d[4] + pd
		end

		local honk_ct_path = D.HONK_CT or P.HONK_CT
		local nf_ct_path = D.NF_CT or P.NF_CT
		local ct_app_path = D.CT_APP or P.CT_APP
		local wan_ct_path = D.WAN_CT or P.WAN_CT

		if type(honk_doc) == "table" then
			local prev_h
			if daemon then
				if S.honk_ct == nil then S.honk_ct = load_json(honk_ct_path, function() return nil end) end
				prev_h = S.honk_ct
			else
				prev_h = load_json(honk_ct_path, function() return nil end)
			end
			local h_cold, cur_h = (prev_h == nil or next(prev_h) == nil or gap > 120), {}
			local function take_h(c, def_net)
				local id = c.id; if not id then return end
				local up, dn = tonumber(c.upload_bytes or 0) or 0, tonumber(c.download_bytes or 0) or 0
				cur_h[id] = { up, dn, now }
				local src_s, dst_s = tostring(c.src or ""), tostring(c.dst or "")
				local net_s = string.lower(tostring((c.network and c.network ~= "" and c.network) or def_net or "tcp"))
				if snap_honk and #snap_honk < 500 then
					local sip, sp = S.split_hp(src_s)
					if sip == "" and c.src_mac then sip = mac2ip[tostring(c.src_mac):lower()] or "" end
					local dip, dp = S.split_hp(dst_s)
					snap_honk[#snap_honk + 1] = {
						id = tostring(id),
						src_ip = sip, src_port = sp,
						dst_ip = dip, dst_port = dp,
						domain = tostring(c.domain or ""),
						outbound = tostring(c.outbound or ""),
						chain = (type(c.chain) == "table") and c.chain or nil,
						proto = net_s,
						up = up, dn = dn,
					}
				end
				if h_cold or in_warmup then return end
				local old = prev_h and prev_h[id]
				local du, dd = up - (old and tonumber(old[1]) or 0), dn - (old and tonumber(old[2]) or 0)
				if du < 0 then du = up end; if dd < 0 then dd = dn end
				if du + dd <= 0 then return end
				local ubps, dbps = math.floor(du / dt), math.floor(dd / dt)
				local r_rec = { up_bps = ubps, dn_bps = dbps, ts = now }
				flow_rates["id:" .. tostring(id)] = r_rec
				if src_s ~= "" and dst_s ~= "" then
					flow_rates[net_s .. "|" .. src_s .. ">" .. dst_s] = r_rec
				end
				local is_proxy = is_honk_proxy(c); if is_proxy == nil then return end
				local ip = tostring(c.src or ""):match("^(%d+%.%d+%.%d+%.%d+)") or (c.src_mac and mac2ip[tostring(c.src_mac):lower()])
				if not ip then return end
				if ubps + dbps > 0 then
					local src_ip = src_s:match("^(%d+%.%d+%.%d+%.%d+)") or ip
					local dst_ip = dst_s:match("^(%d+%.%d+%.%d+%.%d+)") or ""
					dest_rates[#dest_rates + 1] = {
						src_ip = src_ip, dst_ip = dst_ip, domain = tostring(c.domain or ""),
						up_bps = ubps, dn_bps = dbps,
					}
				end
				if is_proxy then add_d(ip, 0, 0, du, dd) else add_d(ip, du, dd, 0, 0) end
			end
			for _, c in ipairs(honk_doc.tcp or {}) do take_h(c, "tcp") end
			for _, c in ipairs(honk_doc.udp or {}) do take_h(c, "udp") end
			retain_recent_ct(prev_h, cur_h, now)
			if daemon then
				S.honk_ct = cur_h
				if save_ct then save_json(honk_ct_path, cur_h) end
			else
				save_json(honk_ct_path, cur_h)
			end
		end

		local prev_ct
		if daemon then
			if S.nf_ct == nil then S.nf_ct = load_json(nf_ct_path, function() return nil end) end
			prev_ct = S.nf_ct
		else
			prev_ct = load_json(nf_ct_path, function() return nil end)
		end
		local ct_cold = (prev_ct == nil or next(prev_ct) == nil or gap > 120)
		local ct_app, ct_app_n, ct_app_dirty = nil, 0, false
		if not ct_cold and not in_warmup then
			if daemon then
				if S.ct_app_mem == nil then S.ct_app_mem = load_json(ct_app_path, function() return {} end) end
				ct_app = S.ct_app_mem
			else
				ct_app = load_json(ct_app_path, function() return {} end)
			end
			for _ in pairs(ct_app) do ct_app_n = ct_app_n + 1 end
		end
		local cur_ct, conns, cf = {}, {}, io.open(D.NF_CONNTRACK or "/proc/net/nf_conntrack", "r")
		if cf then
			for line in cf:lines() do
				local proto = line:match("^ipv4%s+%d+%s+(%S+)")
				if proto == "tcp" or proto == "udp" or proto == "icmp" then
					local os_, od_, rs_, idx = nil, line:match("dst=(%d+%.%d+%.%d+%.%d+)"), nil, 0
					for s in line:gmatch("src=(%d+%.%d+%.%d+%.%d+)") do
						idx = idx + 1; if idx == 1 then os_ = s elseif idx == 2 then rs_ = s; break end
					end
					if os_ and od_ then
						local ip, is_in, wan_flip
						if not S.is_router_ip(os_, topo) then
							if S.is_lan_client(os_, topo) then
								if not is_private_or_special(od_) then ip, is_in = os_, false end
							elseif D.match_ingress then
								local ing = D.match_ingress(os_, now)
								if ing and S.valid_ingress_peer(od_, topo, type(ing) == "table" and ing.self_ip or nil) then
									-- Tunnel<->LAN bytes cross pppoe-wan in reverse; skip when peer is physically on home LAN (zero WAN bytes).
									if not (type(ing) == "table" and ing.is_local_endpoint and is_private_or_special(od_)) then
										ip, is_in, wan_flip = os_, false, is_private_or_special(od_)
									end
								end
							end
						end
						if not ip and rs_ and not S.is_router_ip(rs_, topo) then
							if S.is_lan_client(rs_, topo) then
								if not is_private_or_special(os_) then ip, is_in = rs_, true end
							elseif D.match_ingress then
								local ing = D.match_ingress(rs_, now)
								if ing and S.valid_ingress_peer(os_, topo, type(ing) == "table" and ing.self_ip or nil) then
									if not (type(ing) == "table" and ing.is_local_endpoint and is_private_or_special(os_)) then
										ip, is_in, wan_flip = rs_, true, is_private_or_special(os_)
									end
								end
							end
						end
						if ip then
							conns[ip] = (conns[ip] or 0) + 1
							local b1, b2, bi = 0, 0, 0
							for b in line:gmatch("bytes=(%d+)") do
								bi = bi + 1; if bi == 1 then b1 = tonumber(b) or 0 elseif bi == 2 then b2 = tonumber(b) or 0; break end
							end
							local sp1, dp1 = line:match("sport=(%d+)") or "0", line:match("dport=(%d+)") or "0"
							local key = proto .. "|" .. os_ .. ":" .. sp1 .. ">" .. od_ .. ":" .. dp1
							cur_ct[key] = { b1, b2, now }
							if snap_ct and #snap_ct < 500 and (b1 + b2) > 0 then
								snap_ct[#snap_ct + 1] = {
									proto = proto,
									orig_src = os_, orig_dst = od_,
									orig_sport = tonumber(sp1) or 0, orig_dport = tonumber(dp1) or 0,
									rep_src = rs_,
									orig_bytes = b1, rep_bytes = b2,
								}
							end
							if not ct_cold and not in_warmup then
								local old = prev_ct and prev_ct[key]
								local d1, d2 = b1 - (old and tonumber(old[1]) or 0), b2 - (old and tonumber(old[2]) or 0)
								if d1 < 0 then d1 = b1 end; if d2 < 0 then d2 = b2 end
								if d1 + d2 > 0 then
									local dir_in = is_in
									if wan_flip then dir_in = not dir_in end
									local du_ct, dd_ct = dir_in and d2 or d1, dir_in and d1 or d2
									add_d(ip, du_ct, dd_ct, 0, 0)
									local rem_ip = is_in and os_ or od_
									local lport = is_in and dp1 or sp1
									local rport = is_in and sp1 or dp1
									local k4 = proto .. "|" .. ip .. ":" .. lport .. ">" .. rem_ip .. ":" .. rport
									local ubps, dbps = math.floor(du_ct / dt), math.floor(dd_ct / dt)
									flow_rates[k4] = { up_bps = ubps, dn_bps = dbps, ts = now }
									if ubps + dbps > 0 then
										dest_rates[#dest_rates + 1] = {
											src_ip = ip, dst_ip = rem_ip, domain = "",
											up_bps = ubps, dn_bps = dbps,
										}
									end
									if ct_app then
										local cak = ip .. "|" .. rem_ip .. "|" .. proto .. "|" .. dp1
										local prev_e = ct_app[cak]
										if type(prev_e) == "table" then
											prev_e.u = (tonumber(prev_e.u) or 0) + du_ct
											prev_e.d = (tonumber(prev_e.d) or 0) + dd_ct
											ct_app_dirty = true
										elseif type(prev_e) == "number" then
											ct_app[cak] = { u = du_ct, d = prev_e + dd_ct }
											ct_app_dirty = true
										elseif ct_app_n < 1200 then
											ct_app[cak] = { u = du_ct, d = dd_ct }
											ct_app_n = ct_app_n + 1; ct_app_dirty = true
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
		retain_recent_ct(prev_ct, cur_ct, now)
		if daemon then
			S.nf_ct = cur_ct
			if save_ct then save_json(nf_ct_path, cur_ct) end
			if ct_app_dirty and (S.ct_app_ts == 0 or (now - S.ct_app_ts) >= 15 or now < S.ct_app_ts) then
				if save_json(ct_app_path, ct_app) then S.ct_app_ts = now end
			end
		else
			save_json(nf_ct_path, cur_ct)
			if ct_app_dirty then save_json(ct_app_path, ct_app) end
		end

		local wan_rx, wan_tx
		if D.wan_bytes_fn then
			wan_rx, wan_tx = D.wan_bytes_fn(now)
			wan_rx, wan_tx = tonumber(wan_rx) or 0, tonumber(wan_tx) or 0
		else
			local wan_dev = detect_wan_dev()
			wan_rx = read_num("/sys/class/net/" .. wan_dev .. "/statistics/rx_bytes") or 0
			wan_tx = read_num("/sys/class/net/" .. wan_dev .. "/statistics/tx_bytes") or 0
		end
		local prev_w, d_wrx, d_wtx
		if daemon then
			if S.wan_ct == nil then S.wan_ct = load_json(wan_ct_path, function() return nil end) end
			prev_w, d_wrx, d_wtx = S.wan_ct, 0, 0
		else
			prev_w, d_wrx, d_wtx = load_json(wan_ct_path, function() return nil end), 0, 0
		end
		if prev_w and prev_w.rx and prev_w.tx and gap <= 120 and not in_warmup then
			d_wrx = (wan_rx >= prev_w.rx) and (wan_rx - prev_w.rx) or wan_rx
			d_wtx = (wan_tx >= prev_w.tx) and (wan_tx - prev_w.tx) or wan_tx
		end
		local cur_w = { rx = wan_rx, tx = wan_tx, ts = now }
		if daemon then
			S.wan_ct = cur_w
			if save_ct then save_json(wan_ct_path, cur_w) end
			if save_ct then S.ct_save_ts = now end
		else
			save_json(wan_ct_path, cur_w)
		end

		local hist_tmp_path = D.HIST_TMP or P.HIST_TMP
		local hist = load_hist()
		local hkey, dkey = os.date("%Y-%m-%d %H", now), os.date("%Y-%m-%d", now)
		local day_rollover = (hist.days[dkey] == nil)
		local bps, tot_du, tot_dd, tot_pu, tot_pd, raw_du, raw_dd, raw_pu, raw_pd = {}, 0, 0, 0, 0, 0, 0, 0, 0
		for ip, d in pairs(delta) do
			raw_du, raw_dd, raw_pu, raw_pd = raw_du + d[1], raw_dd + d[2], raw_pu + d[3], raw_pd + d[4]
			local du_r, dd_r, pu_r, pd_r = math.floor(d[1] / dt), math.floor(d[2] / dt), math.floor(d[3] / dt), math.floor(d[4] / dt)
			bps[ip] = { du = du_r, dd = dd_r, pu = pu_r, pd = pd_r }
			tot_du, tot_dd, tot_pu, tot_pd = tot_du + du_r, tot_dd + dd_r, tot_pu + pu_r, tot_pd + pd_r
		end

		local any_bytes = (raw_du + raw_dd + raw_pu + raw_pd + d_wrx + d_wtx) > 0
		if any_bytes or day_rollover then
			local db = hist.days[dkey]
			if not db then db = { du = 0, dd = 0, pu = 0, pd = 0, wrx = 0, wtx = 0, dev = {} }; hist.days[dkey] = db end
			if any_bytes then
				local hb = hist.hours[hkey]
				if not hb then hb = { du = 0, dd = 0, pu = 0, pd = 0, wrx = 0, wtx = 0, dev = {} }; hist.hours[hkey] = hb end
				hb.wrx, hb.wtx = (hb.wrx or 0) + d_wrx, (hb.wtx or 0) + d_wtx
				db.wrx, db.wtx = (db.wrx or 0) + d_wrx, (db.wtx or 0) + d_wtx
				for ip, d in pairs(delta) do add_bucket(hb, ip, d[1], d[2], d[3], d[4]); add_bucket(db, ip, d[1], d[2], d[3], d[4]) end
			end
			local sp_pol = jsonm.load_storage_policy(D.STATE_DIR)
			prune_ring(hist.hours, (sp_pol and sp_pol.traffic_1h_days or 30) * 24)
			prune_ring(hist.days, (sp_pol and sp_pol.traffic_1d_days or 90))
			hist.updated, hist.dirty = now, true
			if daemon then
				S.hist_tmp_dirty = true
				if day_rollover or S.hist_tmp_ts == 0 or (now - S.hist_tmp_ts) >= 5 or now < S.hist_tmp_ts then
					if save_json(hist_tmp_path, hist) then
						S.hist_stat_key = hist_disk_key()
						S.hist_tmp_ts = now
						S.hist_tmp_dirty = false
					end
				end
			else
				save_json(hist_tmp_path, hist)
			end
		elseif daemon and S.hist_tmp_dirty and ((now - S.hist_tmp_ts) >= 5 or now < S.hist_tmp_ts) then
			if save_json(hist_tmp_path, hist) then
				S.hist_stat_key = hist_disk_key()
				S.hist_tmp_ts = now
				S.hist_tmp_dirty = false
			end
		end

		if not in_warmup then
			local sample = {
				ts = now, dt = dt, dn = tot_dd + tot_pd, up = tot_du + tot_pu,
				dd = tot_dd, du = tot_du, pd = tot_pd, pu = tot_pu,
				bdd = raw_dd, bdu = raw_du, bpd = raw_pd, bpu = raw_pu,
			}
			if ring[#ring] and ring[#ring].ts == now then ring[#ring] = sample else ring[#ring + 1] = sample end
			while #ring > 180 do table.remove(ring, 1) end

			local min_ts = math.floor(now / 60) * 60
			local mcur_path, mtmp_path = D.MINCUR_TMP or RRD.MINCUR_TMP, D.MINS_TMP or RRD.MINS_TMP
			local mcur
			if daemon then
				if S.mincur == nil then S.mincur = load_json(mcur_path, function() return nil end) end
				mcur = S.mincur
			else
				mcur = load_json(mcur_path, function() return nil end)
			end
			local min_rollover = false
			if type(mcur) == "table" and tonumber(mcur.t) and tonumber(mcur.t) ~= min_ts then
				local prev_sum = (tonumber(mcur.dd) or 0) + (tonumber(mcur.du) or 0) + (tonumber(mcur.pd) or 0) + (tonumber(mcur.pu) or 0)
				local mdoc = RRD.load_mins()
				mdoc.pts = RRD.upsert_min(mdoc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
				if prev_sum > 0 then mdoc.dirty = true end
				save_json(mtmp_path, mdoc)
				mcur = { t = min_ts, dd = raw_dd, du = raw_du, pd = raw_pd, pu = raw_pu }
				min_rollover = true
			elseif type(mcur) == "table" and tonumber(mcur.t) == min_ts then
				mcur.dd, mcur.du = (tonumber(mcur.dd) or 0) + raw_dd, (tonumber(mcur.du) or 0) + raw_du
				mcur.pd, mcur.pu = (tonumber(mcur.pd) or 0) + raw_pd, (tonumber(mcur.pu) or 0) + raw_pu
			else
				mcur = { t = min_ts, dd = raw_dd, du = raw_du, pd = raw_pd, pu = raw_pu }
				min_rollover = true
			end
			if daemon then
				S.mincur = mcur
				if min_rollover or S.mincur_ts == 0 or (now - S.mincur_ts) >= 5 or now < S.mincur_ts then
					if save_json(mcur_path, mcur) then S.mincur_ts = now end
				end
			else
				save_json(mcur_path, mcur)
			end
		end

		local cap_changed = false
		for _, r in ipairs(load_limits().rules or {}) do
			local ip, lim = r.ip, tonumber(r.ct_limit) or 0
			if ip and lim > 0 and rule_schedule_active(r, now) then
				local c = conns[ip] or 0
				if not capped[ip] and c >= lim then
					capped[ip], cap_changed = true, true
					if D.notify_event then
						pcall(D.notify_event, "ct_cap", "Conntrack cap triggered: " .. ip,
							string.format("%s reached %d/%d connections; new connections temporarily dropped.", ip, c, lim))
					end
				elseif capped[ip] and c <= math.floor(lim * 0.85) then
					capped[ip], cap_changed = nil, true
				end
			elseif ip and capped[ip] then
				capped[ip], cap_changed = nil, true
			end
		end
		if cap_changed then M.apply_limits(now, true, capped) end

		S.flow_rates = flow_rates
		S.dest_rates = dest_rates
		S.flow_rates_ts = now
		local new_live = { ts = now, dt = dt, warmup_ts = warmup_start, bps = bps, conns = conns, capped = capped, ring = ring }
		local live_path = D.LIVE_FILE or P.LIVE
		if daemon then
			S.conn_snap = { ts = now, honk = snap_honk, ct = snap_ct }
			S.live_mem = new_live
			S.live_dirty = true
			if day_rollover or cap_changed or S.live_save_ts == 0 or (now - S.live_save_ts) >= 5 or now < S.live_save_ts then
				if save_json(live_path, new_live) then
					S.live_disk_key = S.live_disk_key_now()
					S.live_save_ts = now
					S.live_dirty = false
				end
			end
		else
			S.conn_snap = nil
			S.live_mem = nil
			S.live_disk_key = nil
			S.live_dirty = false
			save_json(live_path, new_live)
		end
		return true
	end)
end

function M.get_conn_snapshot(now, max_age)
	if not is_daemon() then return nil end
	local snap = S.conn_snap
	if type(snap) ~= "table" or not tonumber(snap.ts) then return nil end
	local ts = tonumber(now) or now_ts()
	local lim = tonumber(max_age) or 2
	if math.abs(ts - snap.ts) <= lim then
		return snap
	end
	return nil
end

function M.get_flow_rates()
	return S.flow_rates, S.flow_rates_ts
end

function M.get_dest_rates()
	return S.dest_rates, S.flow_rates_ts
end

-- CE-16b: dirty-gated flash writes for traffic_history.json & traffic_mins.json
function M.flush(now)
	now = now or os.time()
	local daemon = is_daemon()
	local fts = D.FLUSH_TS_FILE or P.FLUSH_TS
	if now - (read_num(fts) or 0) >= 50 then
		with_lock(function()
			if not daemon then S.hist_mem = nil end
			local hist_tmp_path = D.HIST_TMP or P.HIST_TMP
			local hist = load_hist()
			if hist.dirty == true then
				hist.dirty = false
				if save_json(D.HIST_FILE or P.HIST_FILE, hist) then
					if save_json(hist_tmp_path, hist) and daemon then
						S.hist_stat_key = hist_disk_key()
						S.hist_tmp_ts = now
						S.hist_tmp_dirty = false
					end
					local tmp = fts .. "." .. tostring(nixio.getpid()) .. ".tmp"
					local f = io.open(tmp, "w")
					if f then f:write(tostring(now)); f:close(); os.rename(tmp, fts) end
				else
					hist.dirty = true
				end
			elseif daemon and S.hist_tmp_dirty then
				if save_json(hist_tmp_path, hist) then
					S.hist_stat_key = hist_disk_key()
					S.hist_tmp_ts = now
					S.hist_tmp_dirty = false
				end
			end

			local mcur_path, mtmp_path, mfile_path = D.MINCUR_TMP or RRD.MINCUR_TMP, D.MINS_TMP or RRD.MINS_TMP, D.MINS_FILE or RRD.MINS_FILE
			local mdoc = RRD.load_mins()
			local mcur = (daemon and S.mincur ~= nil) and S.mincur or load_json(mcur_path, function() return nil end)
			local m_tmp_dirty = false
			if type(mcur) == "table" and tonumber(mcur.t) then
				local dsum = (tonumber(mcur.dd) or 0) + (tonumber(mcur.du) or 0) + (tonumber(mcur.pd) or 0) + (tonumber(mcur.pu) or 0)
				if dsum > 0 or #mdoc.pts == 0 or (tonumber(mdoc.pts[#mdoc.pts][1]) or 0) < tonumber(mcur.t) then
					mdoc.pts = RRD.upsert_min(mdoc.pts, tonumber(mcur.t), mcur.dd, mcur.du, mcur.pd, mcur.pu)
					mcur.dd, mcur.du, mcur.pd, mcur.pu = 0, 0, 0, 0
					save_json(mcur_path, mcur); m_tmp_dirty = true
					if daemon then S.mincur = mcur; S.mincur_ts = now end
					if dsum > 0 then mdoc.dirty = true end
				end
			end
			local need_ckpt = (mdoc.dirty == true) and (#mdoc.pts > 0) and (now - (tonumber(mdoc.last_flush) or 0) >= RRD.MINS_FLUSH_SEC)
			if need_ckpt then mdoc.last_flush, mdoc.dirty, m_tmp_dirty = now, false, true end
			if m_tmp_dirty then save_json(mtmp_path, mdoc) end
			if need_ckpt then save_json(mfile_path, mdoc) end
			if daemon and S.live_dirty and S.live_mem then
				if save_json(D.LIVE_FILE or P.LIVE, S.live_mem) then
					S.live_disk_key = S.live_disk_key_now()
					S.live_save_ts = now
					S.live_dirty = false
				end
			end
		end, true)
	elseif daemon and ((S.hist_tmp_dirty and S.hist_mem) or (S.live_dirty and S.live_mem)) then
		with_lock(function()
			if S.hist_tmp_dirty and S.hist_mem then
				local hist_tmp_path = D.HIST_TMP or P.HIST_TMP
				if save_json(hist_tmp_path, S.hist_mem) then
					S.hist_stat_key = hist_disk_key()
					S.hist_tmp_ts = now
					S.hist_tmp_dirty = false
				end
			end
			if S.live_dirty and S.live_mem then
				if save_json(D.LIVE_FILE or P.LIVE, S.live_mem) then
					S.live_disk_key = S.live_disk_key_now()
					S.live_save_ts = now
					S.live_dirty = false
				end
			end
		end, true)
	end
	M.apply_limits(now, false)
	if M.check_alerts then pcall(M.check_alerts, now) end
	return true
end

function M.shutdown_flush(now)
	now = tonumber(now) or now_ts()
	local need_flush = false
	local ok_tmp = with_lock(function()
		local live_path = D.LIVE_FILE or P.LIVE
		local hist_tmp_path = D.HIST_TMP or P.HIST_TMP
		local mcur_path = D.MINCUR_TMP or RRD.MINCUR_TMP
		local honk_ct_path = D.HONK_CT or P.HONK_CT
		local nf_ct_path = D.NF_CT or P.NF_CT
		local wan_ct_path = D.WAN_CT or P.WAN_CT
		local ct_app_path = D.CT_APP or P.CT_APP

		if S.live_mem ~= nil then
			if save_json(live_path, S.live_mem) then
				S.live_disk_key = S.live_disk_key_now()
				S.live_save_ts = now
				S.live_dirty = false
			end
		end
		if S.hist_mem ~= nil then
			if S.hist_mem.dirty == true or S.hist_tmp_dirty then need_flush = true end
			if save_json(hist_tmp_path, S.hist_mem) then
				S.hist_stat_key = hist_disk_key()
				S.hist_tmp_ts = now
				S.hist_tmp_dirty = false
			end
		end
		if S.mincur ~= nil then
			local msum = (tonumber(S.mincur.dd) or 0) + (tonumber(S.mincur.du) or 0) + (tonumber(S.mincur.pd) or 0) + (tonumber(S.mincur.pu) or 0)
			if msum > 0 then need_flush = true end
			if save_json(mcur_path, S.mincur) then S.mincur_ts = now end
		end
		if S.honk_ct ~= nil then save_json(honk_ct_path, S.honk_ct) end
		if S.nf_ct ~= nil then save_json(nf_ct_path, S.nf_ct) end
		if S.wan_ct ~= nil then save_json(wan_ct_path, S.wan_ct) end
		if S.honk_ct ~= nil or S.nf_ct ~= nil or S.wan_ct ~= nil then S.ct_save_ts = now end
		if S.ct_app_mem ~= nil and next(S.ct_app_mem) ~= nil then
			if save_json(ct_app_path, S.ct_app_mem) then S.ct_app_ts = now end
		end
		return true
	end, true)
	if need_flush then
		pcall(M.flush, now)
		-- Ensure dirty history is also committed to flash even if M.flush hit its 50s throttle window.
		if S.hist_mem ~= nil and S.hist_mem.dirty == true then
			with_lock(function()
				if S.hist_mem ~= nil and S.hist_mem.dirty == true then
					S.hist_mem.dirty = false
					if save_json(D.HIST_FILE or P.HIST_FILE, S.hist_mem) then
						if save_json(D.HIST_TMP or P.HIST_TMP, S.hist_mem) and is_daemon() then
							S.hist_stat_key = hist_disk_key()
							S.hist_tmp_ts = now
							S.hist_tmp_dirty = false
						end
						local fts = D.FLUSH_TS_FILE or P.FLUSH_TS
						local tmp = fts .. "." .. tostring(nixio.getpid()) .. ".tmp"
						local f = io.open(tmp, "w")
						if f then f:write(tostring(now)); f:close(); os.rename(tmp, fts) end
					else
						S.hist_mem.dirty = true
					end
				end
			end, true)
		end
	end
	return ok_tmp == true
end

function M.pop_ct_app()
	local ct_app_path = D.CT_APP or P.CT_APP
	return with_lock(function()
		if is_daemon() and S.ct_app_mem ~= nil then
			local d = S.ct_app_mem
			S.ct_app_mem = {}
			S.ct_app_ts = 0
			os.remove(ct_app_path)
			return d
		end
		local d = load_json(ct_app_path, function() return {} end)
		os.remove(ct_app_path)
		if is_daemon() then S.ct_app_mem = {}; S.ct_app_ts = 0 end
		return d
	end, true)
end

function M.apply_storage_policy()
	return with_lock(function()
		local daemon = is_daemon()
		if not daemon then S.hist_mem = nil end
		local pol = jsonm.load_storage_policy(D.STATE_DIR)
		local max_mins, max_hours, max_days = (pol and pol.traffic_1m_days or 7) * 1440, (pol and pol.traffic_1h_days or 30) * 24, (pol and pol.traffic_1d_days or 90)
		local hist = load_hist()
		prune_ring(hist.hours, max_hours); prune_ring(hist.days, max_days)
		local hist_tmp_path = D.HIST_TMP or P.HIST_TMP
		local ok1, ok2 = save_json(hist_tmp_path, hist), save_json(D.HIST_FILE or P.HIST_FILE, hist)
		if daemon and ok1 then
			S.hist_stat_key = hist_disk_key()
			S.hist_tmp_ts = now_ts()
			S.hist_tmp_dirty = false
		end
		local mdoc, ok3, ok4 = RRD.load_mins(), true, true
		if type(mdoc.pts) == "table" and #mdoc.pts > max_mins then
			local trimmed = {}
			for i = (#mdoc.pts - max_mins) + 1, #mdoc.pts do trimmed[#trimmed + 1] = mdoc.pts[i] end
			mdoc.pts = trimmed
			ok3, ok4 = save_json(D.MINS_TMP or RRD.MINS_TMP, mdoc), save_json(D.MINS_FILE or RRD.MINS_FILE, mdoc)
		end
		return (ok1 ~= false) and (ok2 ~= false) and (ok3 ~= false) and (ok4 ~= false)
	end, true)
end

function M.trafficreset()
	return with_lock(function()
		clear_daemon_caches()
		local empty = { hours = {}, days = {}, updated = os.time() }
		save_json(D.HIST_TMP or P.HIST_TMP, empty); save_json(D.HIST_FILE or P.HIST_FILE, empty)
		for _, path in ipairs({
			D.MINS_TMP or RRD.MINS_TMP, D.MINCUR_TMP or RRD.MINCUR_TMP, D.MINS_FILE or RRD.MINS_FILE,
			D.HONK_CT or P.HONK_CT, D.NF_CT or P.NF_CT, D.CT_APP or P.CT_APP, D.WAN_CT or P.WAN_CT,
			D.LIVE_FILE or P.LIVE, D.FLUSH_TS_FILE or P.FLUSH_TS,
		}) do os.remove(path) end
		if D.ok then return D.ok({ reset = true }) end
		return { ok = true, success = true, reset = true }
	end, true) or (D.err and D.err("busy, retry") or { ok = false, success = false, error = "busy, retry" })
end
M.reset = M.trafficreset

local SPAN_SECS = { ["1h"] = 3600, ["24h"] = 86400, ["7d"] = 7 * 86400, ["30d"] = 30 * 86400, ["90d"] = 90 * 86400, ["180d"] = 180 * 86400 }

-- Multi-Resolution RRD Traffic Series (preserves CE-7 3m dt/bdd conservation & CE-8 1m partial-hour backfill)
function M.series(args, start_ts_arg, end_ts_arg, max_points_arg)
	local span, raw_s, raw_e, raw_max
	if type(args) == "table" then span, raw_s, raw_e, raw_max = args.span, args.start_ts, args.end_ts, args.max_points
	else span, raw_s, raw_e, raw_max = args, start_ts_arg, end_ts_arg, max_points_arg end

	local now = now_ts()
	span = trim(span or ""):lower()
	local max_pts = math.max(30, math.min(360, math.floor(tonumber(raw_max) or 180)))
	local rs, re = tonumber(raw_s), tonumber(raw_e)
	local has_custom = (rs ~= nil and re ~= nil and re > rs)
	local s_ts, e_ts
	if has_custom then
		s_ts, e_ts = math.floor(rs), math.floor(re)
		if e_ts - s_ts < 180 then s_ts = e_ts - 180 end
	elseif SPAN_SECS[span] then s_ts, e_ts = now - SPAN_SECS[span], now
	elseif span == "all" then s_ts, e_ts = 0, now
	else span = "3m"; s_ts, e_ts = now - 180, now end

	local live = S.load_live(function() return {} end)
	local ring = (type(live) == "table" and type(live.ring) == "table") and live.ring or {}
	local ring_min_ts = nil
	for i = 1, #ring do
		local t = type(ring[i]) == "table" and tonumber(ring[i].ts) or nil
		if t and (not ring_min_ts or t < ring_min_ts) then ring_min_ts = t end
	end

	local mpts = RRD.load_mins_merged().pts or {}
	if not is_daemon() then S.hist_mem = nil end
	local hist = load_hist()
	local earliest = nil
	local function consider_ts(t) if t and (not earliest or t < earliest) then earliest = t end end
	consider_ts(ring_min_ts)
	if #mpts > 0 then consider_ts(tonumber(mpts[1][1])) end
	local has_hours_overlap, has_days_overlap = false, false
	for hk in pairs(hist.hours or {}) do
		local ht = RRD.parse_hour_ts(hk); consider_ts(ht)
		if ht and ht + 3600 >= s_ts and ht <= e_ts then has_hours_overlap = true end
	end
	for dk in pairs(hist.days or {}) do
		local dt_ = RRD.parse_day_ts(dk); consider_ts(dt_)
		if dt_ and dt_ + 86400 >= s_ts and dt_ <= e_ts then has_days_overlap = true end
	end
	if not earliest then earliest = s_ts end
	if not has_custom and span == "all" then
		s_ts = (earliest and earliest > 0 and earliest < e_ts) and earliest or (e_ts - 86400)
		if e_ts - s_ts < 180 then s_ts = e_ts - 180 end
	end

	local m_start, m_end, has_mins_overlap = math.floor(s_ts / 60) * 60, math.floor(e_ts / 60) * 60, false
	for i = 1, #mpts do
		local t = tonumber(mpts[i][1]) or 0
		if t >= m_start and t <= m_end then has_mins_overlap = true; break
		elseif t > m_end then break end
	end

	local dur, res, base_step = e_ts - s_ts, nil, nil
	if (not has_custom and span == "3m") or (dur <= 600 and ring_min_ts ~= nil and s_ts >= ring_min_ts - 5) then res, base_step = "1s", 1
	elseif (not has_custom and (span == "1h" or span == "24h")) or (dur <= 48 * 3600 and s_ts >= now - 7 * 86400 - 60 and has_mins_overlap) then res, base_step = "1m", 60
	elseif dur <= 31 * 86400 and (has_hours_overlap or not has_days_overlap) then res, base_step = "1h", 3600
	else res, base_step = "1d", 86400 end

	local pts, pt_dts = {}, nil
	if res == "1s" then
		local raw_1s = {}
		for i = 1, #ring do
			local p = ring[i]
			local t = type(p) == "table" and tonumber(p.ts) or nil
			if t and t >= s_ts and t <= e_ts then
				local pdt = math.max(1, tonumber(p.dt) or 1)
				raw_1s[#raw_1s + 1] = {
					t = t, dt = pdt,
					dd = (p.bdd ~= nil) and (tonumber(p.bdd) or 0) or ((tonumber(p.dd) or 0) * pdt),
					du = (p.bdu ~= nil) and (tonumber(p.bdu) or 0) or ((tonumber(p.du) or 0) * pdt),
					pd = (p.bpd ~= nil) and (tonumber(p.bpd) or 0) or ((tonumber(p.pd) or 0) * pdt),
					pu = (p.bpu ~= nil) and (tonumber(p.bpu) or 0) or ((tonumber(p.pu) or 0) * pdt),
				}
			end
		end
		table.sort(raw_1s, function(a, b) return a.t < b.t end)
		pt_dts = {}
		for i = 1, #raw_1s do
			local r = raw_1s[i]
			pts[i], pt_dts[i] = { t = r.t, dd = r.dd, du = r.du, pd = r.pd, pu = r.pu }, r.dt
		end
	elseif res == "1m" then
		local by_t, mpts_first_ts = {}, (#mpts > 0 and tonumber(mpts[1][1])) or (m_end + 60)
		local first_hr_key, first_hr_slots, first_hr_m = nil, 0, { dd = 0, du = 0, pd = 0, pu = 0 }
		if #mpts > 0 and tonumber(mpts[1][1]) then
			local tm_f = os.date("*t", mpts_first_ts)
			first_hr_slots = tm_f.min or 0
			if first_hr_slots > 0 then
				first_hr_key = string.format("%04d-%02d-%02d %02d", tm_f.year, tm_f.month, tm_f.day, tm_f.hour)
				for i = 1, #mpts do
					local p = mpts[i]; local pt = tonumber(p[1]) or 0
					if pt >= mpts_first_ts + 3600 then break end
					if os.date("%Y-%m-%d %H", pt) == first_hr_key then
						first_hr_m.dd = first_hr_m.dd + (tonumber(p[2]) or 0)
						first_hr_m.du = first_hr_m.du + (tonumber(p[3]) or 0)
						first_hr_m.pd = first_hr_m.pd + (tonumber(p[4]) or 0)
						first_hr_m.pu = first_hr_m.pu + (tonumber(p[5]) or 0)
					end
				end
			end
		end
		for i = 1, #mpts do
			local p = mpts[i]; local t = tonumber(p[1]) or 0
			if t >= m_start and t <= m_end then by_t[t] = p elseif t > m_end then break end
		end
		local function split_hr(total, slots, idx)
			if total <= 0 or slots <= 0 then return 0 end
			return math.floor(total / slots) + ((idx < (total % slots)) and 1 or 0)
		end
		local hours, t = (type(hist.hours) == "table") and hist.hours or {}, m_start
		while t <= m_end do
			local p = by_t[t]
			if p then
				pts[#pts + 1] = { t = t, dd = tonumber(p[2]) or 0, du = tonumber(p[3]) or 0, pd = tonumber(p[4]) or 0, pu = tonumber(p[5]) or 0 }
			elseif t < mpts_first_ts then
				local tm = os.date("*t", t)
				local hk = string.format("%04d-%02d-%02d %02d", tm.year, tm.month, tm.day, tm.hour)
				local h = hours[hk]
				if h then
					local m_idx = tm.min or 0
					if first_hr_key and hk == first_hr_key and first_hr_slots > 0 then
						pts[#pts + 1] = {
							t = t,
							dd = split_hr(math.max(0, (tonumber(h.dd) or 0) - first_hr_m.dd), first_hr_slots, m_idx),
							du = split_hr(math.max(0, (tonumber(h.du) or 0) - first_hr_m.du), first_hr_slots, m_idx),
							pd = split_hr(math.max(0, (tonumber(h.pd) or 0) - first_hr_m.pd), first_hr_slots, m_idx),
							pu = split_hr(math.max(0, (tonumber(h.pu) or 0) - first_hr_m.pu), first_hr_slots, m_idx),
						}
					else
						pts[#pts + 1] = {
							t = t, dd = split_hr(tonumber(h.dd) or 0, 60, m_idx), du = split_hr(tonumber(h.du) or 0, 60, m_idx),
							pd = split_hr(tonumber(h.pd) or 0, 60, m_idx), pu = split_hr(tonumber(h.pu) or 0, 60, m_idx),
						}
					end
				else pts[#pts + 1] = { t = t, dd = 0, du = 0, pd = 0, pu = 0 } end
			else pts[#pts + 1] = { t = t, dd = 0, du = 0, pd = 0, pu = 0 } end
			t = t + 60
		end
	elseif res == "1h" then
		local tm_s, tm_e = os.date("*t", s_ts), os.date("*t", e_ts)
		local t = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day, hour = tm_s.hour, min = 0, sec = 0 })
		local h_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = tm_e.hour, min = 0, sec = 0 })
		while t <= h_end do
			local b = hist.hours[os.date("%Y-%m-%d %H", t)]
			pts[#pts + 1] = { t = t, dd = b and (tonumber(b.dd) or 0) or 0, du = b and (tonumber(b.du) or 0) or 0, pd = b and (tonumber(b.pd) or 0) or 0, pu = b and (tonumber(b.pu) or 0) or 0 }
			t = t + 3600
		end
	else
		local tm_s, tm_e = os.date("*t", s_ts), os.date("*t", e_ts)
		local d_end, day_i = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = 0, min = 0, sec = 0 }), 0
		while true do
			local t = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day + day_i, hour = 0, min = 0, sec = 0 })
			if t > d_end then break end
			local b = hist.days[os.date("%Y-%m-%d", t)]
			pts[#pts + 1] = { t = t, dd = b and (tonumber(b.dd) or 0) or 0, du = b and (tonumber(b.du) or 0) or 0, pd = b and (tonumber(b.pd) or 0) or 0, pu = b and (tonumber(b.pu) or 0) or 0 }
			day_i = day_i + 1
		end
	end

	local step_sec = base_step
	if #pts > max_pts then
		local k, ds, ds_dts, i = math.ceil(#pts / max_pts), {}, pt_dts and {} or nil, 1
		while i <= #pts do
			local j, dd, du, pd, pu, sum_dt = math.min(#pts, i + k - 1), 0, 0, 0, 0, 0
			for m = i, j do
				local p = pts[m]
				dd, du, pd, pu = dd + p.dd, du + p.du, pd + p.pd, pu + p.pu
				if pt_dts then sum_dt = sum_dt + (pt_dts[m] or base_step) end
			end
			ds[#ds + 1] = { t = pts[i].t, dd = dd, du = du, pd = pd, pu = pu }
			if ds_dts then ds_dts[#ds_dts + 1] = math.max(1, sum_dt) end
			i = j + 1
		end
		pts, pt_dts, step_sec = ds, ds_dts, base_step * k
	end

	local totals, peak_bps = { dd = 0, du = 0, pd = 0, pu = 0 }, 0
	for i = 1, #pts do
		local p = pts[i]
		totals.dd, totals.du, totals.pd, totals.pu = totals.dd + p.dd, totals.du + p.du, totals.pd + p.pd, totals.pu + p.pu
		local p_sec = (pt_dts and pt_dts[i] and pt_dts[i] > 0) and pt_dts[i] or step_sec
		peak_bps = math.max(peak_bps, math.floor((p.dd + p.du + p.pd + p.pu) / p_sec))
	end

	return {
		ok = true, success = true, resolution = res, step_sec = step_sec,
		start_ts = s_ts, end_ts = e_ts, min_ts = earliest, max_ts = now,
		points = pts, totals = totals, peak_bps = peak_bps,
	}
end

local function norm_hour_key(s)
	s = tostring(s or ""):gsub("T", " ")
	local d, h = s:match("^(%d%d%d%d%-%d%d%-%d%d)%s+(%d%d)")
	if d and h then return d .. " " .. h, d end
	d = s:match("^(%d%d%d%d%-%d%d%-%d%d)$")
	return nil, d
end

local function load_names()
	local raw
	if D.load_names then raw = D.load_names() else raw = load_json(D.NAME_FILE or "/etc/zora/names.json", function() return {} end) end
	local out = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do local nm = norm_mac(k); if nm and type(v) == "string" and v ~= "" then out[nm] = v end end
	end
	return out
end

local function load_offline_ip_to_mac()
	local map, pmap = {}, nil
	if D.ip_to_mac then
		local ok_p, res = pcall(D.ip_to_mac); if ok_p and type(res) == "table" then pmap = res end
	else
		local ok_req, prsm = pcall(require, "zora.presence")
		if ok_req and type(prsm) == "table" and prsm.ip_to_mac then
			local ok_p, res = pcall(prsm.ip_to_mac); if ok_p and type(res) == "table" then pmap = res end
		end
	end
	if type(pmap) == "table" then
		for ip, mac in pairs(pmap) do local nm = norm_mac(mac); if type(ip) == "string" and ip ~= "" and nm then map[ip] = nm end end
	end
	local known = load_json(D.KNOWN_FILE or "/etc/zora/known_devices.json", function() return {} end)
	if type(known) == "table" then
		for mac, v in pairs(known) do
			local nm = norm_mac(mac)
			if nm and type(v) == "table" then
				local kip = (type(v.ip) == "string" and v.ip ~= "" and v.ip) or (type(v.last_ip) == "string" and v.last_ip ~= "" and v.last_ip) or nil
				if kip and not map[kip] then map[kip] = nm end
			end
		end
	end
	return map
end

local function format_limit_rule(r, now, include_ip)
	local out = {
		up_mbps = tonumber(r.up_mbps) or 0, down_mbps = tonumber(r.down_mbps) or 0,
		ct_limit = tonumber(r.ct_limit) or 0, days = r.days or {},
		start = r.start or "", stop = r.stop or "",
		enabled = r.enabled ~= false, active = rule_schedule_active(r, now), note = r.note or "",
	}
	if include_ip then out.ip, out.mac = r.ip, r.mac or "" end
	return out
end

function M.trafficlive(range, day_sel, start_at, end_at, start_ts, end_ts)
	range = tostring(range or "today")
	day_sel = tostring(day_sel or ""):match("^(%d%d%d%d%-%d%d%-%d%d)$") or ""
	start_at, end_at = tostring(start_at or ""), tostring(end_at or "")
	local s_ts, e_ts = tonumber(start_ts) or (start_at ~= "" and tonumber(start_at) or nil), tonumber(end_ts) or (end_at ~= "" and tonumber(end_at) or nil)
	local now = now_ts()
	local live = S.load_live(function() return { ts = 0, bps = {}, conns = {}, capped = {} } end)
	if not is_daemon() then S.hist_mem = nil end
	local hist, lcfg = load_hist(), load_limits()

	local rule_by_ip = {}
	for _, r in ipairs(lcfg.rules or {}) do if r.ip then rule_by_ip[r.ip] = r end end
	local names, ip_to_mac, by_ip_dev = load_names(), load_offline_ip_to_mac(), {}
	for _, d in ipairs((D.collect_devices_lite and D.collect_devices_lite()) or (D.collect_devices and D.collect_devices()) or {}) do
		if d.ip and d.ip ~= "" then by_ip_dev[d.ip] = d end
	end

	local dkeys, daily_rows = {}, {}
	for k in pairs(hist.days or {}) do dkeys[#dkeys + 1] = k end
	table.sort(dkeys, function(a, b) return a > b end)
	for _, k in ipairs(dkeys) do
		local b = hist.days[k] or {}
		daily_rows[#daily_rows + 1] = fmt_4way(b.du or 0, b.dd or 0, b.pu or 0, b.pd or 0, { day = k, wan_rx = b.wrx or 0, wan_tx = b.wtx or 0 })
	end

	local agg_dev, sum_wrx, sum_wtx, series = {}, 0, 0, {}
	local function merge_bucket(b)
		if not b then return end
		sum_wrx, sum_wtx = sum_wrx + (b.wrx or 0), sum_wtx + (b.wtx or 0)
		for ip, arr in pairs(b.dev or {}) do
			local a = agg_dev[ip]; if not a then a = { 0, 0, 0, 0 }; agg_dev[ip] = a end
			a[1], a[2], a[3], a[4] = a[1] + (arr[1] or 0), a[2] + (arr[2] or 0), a[3] + (arr[3] or 0), a[4] + (arr[4] or 0)
		end
	end
	local function push_pt(label, key, b, ts)
		local du, dd, pu, pd = b and (b.du or 0) or 0, b and (b.dd or 0) or 0, b and (b.pu or 0) or 0, b and (b.pd or 0) or 0
		series[#series + 1] = { label = label, key = key, ts = ts, du = du, dd = dd, pu = pu, pd = pd, direct = du + dd, proxy = pu + pd, up = du + pu, dn = dd + pd }
	end
	local function push_day_hours(day_str)
		merge_bucket(hist.days[day_str])
		for h = 0, 23 do local k = string.format("%s %02d", day_str, h); push_pt(string.format("%02d", h), k, hist.hours[k]) end
	end
	local function push_days_span(start_t, end_t)
		local tm_s, tm_e = os.date("*t", start_t), os.date("*t", end_t)
		local d_end, day_i = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = 0, min = 0, sec = 0 }), 0
		while true do
			local t = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day + day_i, hour = 0, min = 0, sec = 0 })
			if t > d_end then break end
			local k = os.date("%Y-%m-%d", t); merge_bucket(hist.days[k]); push_pt(os.date("%m-%d", t), k, hist.days[k], t)
			day_i = day_i + 1
		end
	end
	local function bucket_total(b)
		if type(b) ~= "table" then return 0 end
		return (tonumber(b.du) or 0) + (tonumber(b.dd) or 0) + (tonumber(b.pu) or 0) + (tonumber(b.pd) or 0)
	end
	-- CE-8: blended days + hours cutoff for custom ranges
	local function compute_h_cutoff(kf, kt)
		local hkeys = {}
		for k in pairs(hist.hours or {}) do hkeys[#hkeys + 1] = k end
		table.sort(hkeys)
		local oldest_hk = hkeys[1]
		local oldest_h_day = oldest_hk and oldest_hk:sub(1, 10) or "9999-12-31"
		local h_cutoff_day = oldest_h_day
		if oldest_hk and oldest_hk:sub(12, 13) ~= "00" and hist.days and hist.days[oldest_h_day]
			and kf <= (oldest_h_day .. " 00") and kt >= (oldest_h_day .. " 23") then
			local hr_sum = 0
			for _, hk in ipairs(hkeys) do
				local hd = hk:sub(1, 10)
				if hd == oldest_h_day then hr_sum = hr_sum + bucket_total(hist.hours[hk]) elseif hd > oldest_h_day then break end
			end
			if bucket_total(hist.days[oldest_h_day]) > hr_sum then
				local od_ts = RRD.parse_day_ts(oldest_h_day)
				if od_ts then
					local tm_o = os.date("*t", od_ts)
					h_cutoff_day = os.date("%Y-%m-%d", os.time({ year = tm_o.year, month = tm_o.month, day = tm_o.day + 1, hour = 0, min = 0, sec = 0 }))
				end
			end
		end
		return hkeys, oldest_hk, h_cutoff_day
	end

	local is_hist = (day_sel ~= "" or range == "custom" or range == "yesterday")
	if day_sel ~= "" then
		range = "day"; push_day_hours(day_sel)
	elseif range == "custom" and (s_ts or e_ts) then
		e_ts = math.floor(e_ts or now); s_ts = math.floor(s_ts or (e_ts - 86400))
		if s_ts > e_ts then s_ts, e_ts = e_ts, s_ts end
		local kf, kt = os.date("%Y-%m-%d %H", s_ts), os.date("%Y-%m-%d %H", e_ts)
		local df, dt_ = kf:sub(1, 10), kt:sub(1, 10)
		if e_ts - s_ts <= 72 * 3600 then
			local has_h, has_d = false, false
			for hk in pairs(hist.hours or {}) do if hk >= kf and hk <= kt then has_h = true; break end end
			if not has_h then for dk in pairs(hist.days or {}) do if dk >= df and dk <= dt_ then has_d = true; break end end end
			if has_h or not has_d then
				local _, oldest_hk, h_cutoff_day = compute_h_cutoff(kf, kt)
				local tm_s, tm_e = os.date("*t", s_ts), os.date("*t", e_ts)
				local h_start = os.time({ year = tm_s.year, month = tm_s.month, day = tm_s.day, hour = tm_s.hour, min = 0, sec = 0 })
				local h_end = os.time({ year = tm_e.year, month = tm_e.month, day = tm_e.day, hour = tm_e.hour, min = 0, sec = 0 })
				if oldest_hk then
					for i = #dkeys, 1, -1 do
						local dk = dkeys[i]
						if dk >= df and dk <= dt_ and dk < h_cutoff_day then
							local b = hist.days[dk]; merge_bucket(b); push_pt(dk:sub(6), dk, b, RRD.parse_day_ts(dk))
						end
					end
					local cut_ts = RRD.parse_day_ts(h_cutoff_day)
					if cut_ts and cut_ts > h_start then h_start = cut_ts end
				end
				local t = h_start
				while t <= h_end do
					local k = os.date("%Y-%m-%d %H", t); local b = hist.hours[k]
					merge_bucket(b); push_pt((df == dt_) and os.date("%H", t) or os.date("%m-%d %H", t), k, b, t); t = t + 3600
				end
			else push_days_span(s_ts, e_ts) end
		else push_days_span(s_ts, e_ts) end
	elseif range == "custom" and (start_at ~= "" or end_at ~= "") then
		local h1, d1 = norm_hour_key(start_at); local h2, d2 = norm_hour_key(end_at)
		if d1 or d2 then
			local kf, kt = h1 or (d1 and (d1 .. " 00")) or "0000-00-00 00", h2 or (d2 and (d2 .. " 23")) or "9999-12-31 23"
			if kf > kt then kf, kt = kt, kf end
			local df, dt_ = kf:sub(1, 10), kt:sub(1, 10)
			local hkeys, _, h_cutoff_day = compute_h_cutoff(kf, kt)
			for i = #dkeys, 1, -1 do
				local dk = dkeys[i]
				if dk >= df and dk <= dt_ and dk < h_cutoff_day then local b = hist.days[dk]; merge_bucket(b); push_pt(dk:sub(6), dk, b) end
			end
			for _, hk in ipairs(hkeys) do
				if hk >= kf and hk <= kt and hk:sub(1, 10) >= h_cutoff_day then local b = hist.hours[hk]; merge_bucket(b); push_pt(hk:sub(6), hk, b) end
			end
		end
	elseif range == "yesterday" then push_day_hours(os.date("%Y-%m-%d", now - 86400))
	elseif range == "today" then push_day_hours(os.date("%Y-%m-%d", now))
	elseif range == "this_week" then
		local tm = os.date("*t", now); local wday_iso = (tm.wday == 1) and 7 or (tm.wday - 1)
		push_days_span(os.time({ year = tm.year, month = tm.month, day = tm.day - (wday_iso - 1), hour = 0 }), os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0 }))
	elseif range == "this_month" then
		local tm = os.date("*t", now)
		push_days_span(os.time({ year = tm.year, month = tm.month, day = 1, hour = 0 }), os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0 }))
	elseif range == "24h" then
		for i = 23, 0, -1 do local t = now - i * 3600; local k = os.date("%Y-%m-%d %H", t); local b = hist.hours[k]; merge_bucket(b); push_pt(os.date("%H", t), k, b, t) end
	elseif range == "7d" or range == "30d" or range == "90d" or range == "180d" then
		local ndays, tm = tonumber(range:match("^(%d+)d$")) or 30, os.date("*t", now)
		push_days_span(os.time({ year = tm.year, month = tm.month, day = tm.day - (ndays - 1), hour = 0, min = 0, sec = 0 }), os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0, min = 0, sec = 0 }))
	elseif range == "all" then
		local tm = os.date("*t", now)
		local today_t = os.time({ year = tm.year, month = tm.month, day = tm.day, hour = 0, min = 0, sec = 0 })
		local oldest_t = (#dkeys > 0 and RRD.parse_day_ts(dkeys[#dkeys])) or today_t
		push_days_span(math.min(oldest_t, today_t), today_t)
	end

	local dev_days_map = {}
	for _, k in ipairs(dkeys) do
		local b = hist.days[k]
		if b and b.dev then
			for ip, arr in pairs(b.dev) do
				local du, dd, pu, pd = arr[1] or 0, arr[2] or 0, arr[3] or 0, arr[4] or 0
				if du + dd + pu + pd > 0 then
					dev_days_map[ip] = dev_days_map[ip] or {}
					dev_days_map[ip][#dev_days_map[ip] + 1] = fmt_4way(du, dd, pu, pd, { day = k })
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

	local topo = S.get_lan_topo(now)
	local lan_dev = (type(topo) == "table" and topo.primary_dev) or detect_lan_dev()
	local lan_devs = (type(topo) == "table" and type(topo.devs) == "table" and #topo.devs > 0) and topo.devs or { lan_dev }
	local rows, tot_du, tot_dd, tot_pu, tot_pd, tot_du_bps, tot_dd_bps, tot_pu_bps, tot_pd_bps, active_hosts = {}, 0, 0, 0, 0, 0, 0, 0, 0, 0
	for ip in pairs(all_ips) do
		local a = agg_dev[ip] or { 0, 0, 0, 0 }
		local bp = (not is_hist and (live.bps or {})[ip]) or { du = 0, dd = 0, pu = 0, pd = 0 }
		local dev, r = by_ip_dev[ip], rule_by_ip[ip]
		local c_cnt = (not is_hist) and ((live.conns or {})[ip] or 0) or 0
		local du_b, dd_b, pu_b, pd_b = bp.du or 0, bp.dd or 0, bp.pu or 0, bp.pd or 0
		local up_bps, dn_bps, tot = du_b + pu_b, dd_b + pd_b, a[1] + a[2] + a[3] + a[4]
		tot_du, tot_dd, tot_pu, tot_pd = tot_du + a[1], tot_dd + a[2], tot_pu + a[3], tot_pd + a[4]
		tot_du_bps, tot_dd_bps, tot_pu_bps, tot_pd_bps = tot_du_bps + du_b, tot_dd_bps + dd_b, tot_pu_bps + pu_b, tot_pd_bps + pd_b
		local raw_mac = (dev and dev.mac and dev.mac ~= "" and dev.mac) or (r and r.mac and r.mac ~= "" and r.mac) or ip_to_mac[ip] or ""
		local mac = norm_mac(raw_mac) or raw_mac
		local ing = ((not S.is_lan_client(ip, topo)) and D.match_ingress) and D.match_ingress(ip, now) or nil
		local is_online = (dev and dev.online == true) or ((up_bps + dn_bps) > 0)
			or (ing ~= nil and (ing.online == true or c_cnt > 0))
		if is_online then active_hosts = active_hosts + 1 end
		local name = (mac ~= "" and names[mac] and names[mac] ~= "" and names[mac])
			or (dev and ((dev.host and dev.host ~= "" and dev.host) or (dev.vendor and dev.vendor ~= "" and dev.vendor)))
			or (r and r.note and r.note ~= "" and r.note)
			or (ing and type(ing.name) == "string" and ing.name ~= "" and ing.name) or ""
		rows[#rows + 1] = {
			ip = ip, mac = mac, name = name, online = is_online, blocked = dev and dev.blocked or false,
			ingress = (ing and ing.ingress) or "", ingress_tag = (ing and ing.tag) or "",
			direct_up = a[1], direct_dn = a[2], proxy_up = a[3], proxy_dn = a[4],
			direct = a[1] + a[2], proxy = a[3] + a[4], up = a[1] + a[3], dn = a[2] + a[4], total = tot,
			up_bps = up_bps, dn_bps = dn_bps, direct_up_bps = du_b, direct_dn_bps = dd_b, proxy_up_bps = pu_b, proxy_dn_bps = pd_b,
			conns = c_cnt, ct_limit = r and tonumber(r.ct_limit) or 0, ct_capped = ((live.capped or {})[ip] == true),
			days = dev_days_map[ip] or {}, rule = r and format_limit_rule(r, now, false) or nil,
		}
	end
	table.sort(rows, function(x, y) if x.total ~= y.total then return x.total > y.total end return (x.up_bps + x.dn_bps) > (y.up_bps + y.dn_bps) end)

	return {
		success = true, range = range, day = day_sel, start_at = start_at, end_at = end_at, start_ts = s_ts, end_ts = e_ts,
		ts = now, sample_ts = live.ts or 0, wan_dev = detect_wan_dev(), lan_dev = lan_dev, lan_devs = lan_devs,
		summary = {
			up_bps = tot_du_bps + tot_pu_bps, dn_bps = tot_dd_bps + tot_pd_bps,
			direct_up_bps = tot_du_bps, direct_dn_bps = tot_dd_bps, proxy_up_bps = tot_pu_bps, proxy_dn_bps = tot_pd_bps,
			direct_up = tot_du, direct_dn = tot_dd, proxy_up = tot_pu, proxy_dn = tot_pd,
			direct_bytes = tot_du + tot_dd, proxy_bytes = tot_pu + tot_pd, up_bytes = tot_du + tot_pu, dn_bytes = tot_dd + tot_pd,
			total_bytes = tot_du + tot_dd + tot_pu + tot_pd, wan_rx = sum_wrx, wan_tx = sum_wtx, active_hosts = active_hosts,
			ct_count = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0,
			ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144,
		},
		daily = daily_rows, devices = rows, series = series,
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

function M.devicetraffic(ip, day)
	local norm_ip = norm_ip4(ip)
	if not norm_ip then
		return { ok = false, success = false, error = "invalid ip", days = {}, hours = {}, available_days = {}, hourly_days = {} }
	end
	local day_filter = (type(day) == "string" and trim(day):match("^%d%d%d%d%-%d%d%-%d%d$")) or ""
	local now = now_ts()
	local today, now_hour = os.date("%Y-%m-%d", now), os.date("%H", now)
	if not is_daemon() then S.hist_mem = nil end
	local hist = load_hist()
	local live = S.load_live(function() return nil end)
	local has_live = type(live) == "table" and ((tonumber(live.ts) or 0) > 0
		or (type(live.bps) == "table" and live.bps[norm_ip] ~= nil) or (type(live.conns) == "table" and live.conns[norm_ip] ~= nil))

	local dkeys, has_today_key = {}, false
	for k in pairs(hist.days or {}) do
		if type(k) == "string" and k:match("^%d%d%d%d%-%d%d%-%d%d$") then
			dkeys[#dkeys + 1] = k; if k == today then has_today_key = true end
		end
	end
	if not has_today_key and has_live then dkeys[#dkeys + 1] = today end
	table.sort(dkeys, function(a, b) return a > b end)

	local days = {}
	for _, dkey in ipairs(dkeys) do
		local b = hist.days and hist.days[dkey]
		local arr = (type(b) == "table" and type(b.dev) == "table") and b.dev[norm_ip] or nil
		local du, dd, pu, pd = arr and (tonumber(arr[1]) or 0) or 0, arr and (tonumber(arr[2]) or 0) or 0, arr and (tonumber(arr[3]) or 0) or 0, arr and (tonumber(arr[4]) or 0) or 0
		if du + dd + pu + pd > 0 or dkey == today then
			days[#days + 1] = fmt_4way(du, dd, pu, pd, { day = dkey })
			if #days >= 30 then break end
		end
	end

	local hkeys = {}
	for k in pairs(hist.hours or {}) do
		if type(k) == "string" and k:match("^%d%d%d%d%-%d%d%-%d%d %d%d$") then hkeys[#hkeys + 1] = k end
	end
	table.sort(hkeys)
	local avail_set, hours = {}, {}
	for i = math.max(1, #hkeys - 167), #hkeys do
		local hkey = hkeys[i]; local hday = hkey:sub(1, 10)
		avail_set[hday] = true
		if day_filter == "" or hday == day_filter then
			local hb = hist.hours[hkey]
			if type(hb) == "table" then
				local arr = type(hb.dev) == "table" and hb.dev[norm_ip] or nil
				local du, dd, pu, pd = arr and (tonumber(arr[1]) or 0) or 0, arr and (tonumber(arr[2]) or 0) or 0, arr and (tonumber(arr[3]) or 0) or 0, arr and (tonumber(arr[4]) or 0) or 0
				if du + dd + pu + pd > 0 or day_filter ~= "" then
					hours[#hours + 1] = fmt_4way(du, dd, pu, pd, { key = hkey, day = hday, hour = hkey:sub(12, 13) })
				end
			end
		end
	end
	local available_days, hourly_days = {}, {}
	for dk in pairs(avail_set) do available_days[#available_days + 1] = dk end
	table.sort(available_days, function(a, b) return a > b end)
	for i, dk in ipairs(available_days) do hourly_days[i] = dk end

	return {
		ok = true, success = true, ip = norm_ip, day = day_filter, today = today, now_hour = now_hour,
		retention = { days = 30, hours = 168 }, days = days, hours = hours,
		available_days = available_days, hourly_days = hourly_days,
	}
end

local function clear_capped(ip)
	with_lock(function()
		local live_path = D.LIVE_FILE or P.LIVE
		local live = S.load_live(function() return nil end)
		if live and type(live.capped) == "table" and live.capped[ip] then
			live.capped[ip] = nil
			if save_json(live_path, live) and is_daemon() then
				S.live_mem = live
				S.live_disk_key = S.live_disk_key_now()
				S.live_save_ts = now_ts()
				S.live_dirty = false
			end
		end
	end, true)
end

function M.limitlist()
	local cfg, now, out = load_limits(), os.time(), {}
	for _, r in ipairs(cfg.rules or {}) do out[#out + 1] = format_limit_rule(r, now, true) end
	return { success = true, rules = out }
end

local function parse_nonneg_finite(v, default)
	if v == nil or v == "" then return default end
	local n = tonumber(v)
	return (n and n == n and n < math.huge and n >= 0) and n or nil
end

function M.limitset(ip, mac, up_mbps, down_mbps, ct_limit, days, start, stop_, enabled, note)
	local now = os.time()
	ip = valid_lan_ip(ip, S.get_lan_topo(now))
	if not ip then return D.err("invalid LAN IP") end
	local up, dn, ct_raw = parse_nonneg_finite(up_mbps, 0), parse_nonneg_finite(down_mbps, 0), parse_nonneg_finite(ct_limit, 0)
	if not up or not dn or not ct_raw then return D.err("up_mbps, down_mbps and ct_limit must be finite non-negative numbers") end
	local ct = math.floor(ct_raw)
	local en = not (enabled == false or enabled == "false" or enabled == "0" or enabled == 0)
	start, stop_ = tostring(start or ""), tostring(stop_ or "")
	if start ~= "" and not hm_to_min(start) then return D.err("invalid start time (HH:MM)") end
	if stop_ ~= "" and not hm_to_min(stop_) then return D.err("invalid stop time (HH:MM)") end

	-- CE-14: map days="0" -> 7 (Sunday)
	local day_list, seen_day = {}, {}
	local function add_day(v)
		local n = tonumber(v); if not n then return end
		n = math.floor(n); if n == 0 then n = 7 end
		if n >= 1 and n <= 7 and not seen_day[n] then seen_day[n] = true; day_list[#day_list + 1] = n end
	end
	if type(days) == "table" then for _, v in ipairs(days) do add_day(v) end
	elseif type(days) == "string" and days ~= "" then for v in days:gmatch("%d+") do add_day(v) end
	elseif type(days) == "number" then add_day(days) end

	local cfg = load_limits_rw()
	local entry = { ip = ip, mac = tostring(mac or ""), up_mbps = up, down_mbps = dn, ct_limit = ct, days = day_list, start = start, stop = stop_, enabled = en, note = tostring(note or ""):sub(1, 64) }
	local found = false
	for i, r in ipairs(cfg.rules) do if r.ip == ip then cfg.rules[i] = entry; found = true; break end end
	if not found then cfg.rules[#cfg.rules + 1] = entry end
	if not save_limits(cfg) then return D.err("cannot save limits") end
	if ct == 0 then clear_capped(ip) end
	M.apply_limits(now, true)
	return D.ok({ rule = entry })
end

function M.limitdel(ip)
	ip = tostring(ip or ""):match("^(%d+%.%d+%.%d+%.%d+)$")
	if not ip then return D.err("invalid IP") end
	local cfg, keep, removed = load_limits_rw(), {}, false
	for _, r in ipairs(cfg.rules) do if r.ip == ip then removed = true else keep[#keep + 1] = r end end
	if not removed then return D.err("no such rule") end
	cfg.rules = keep; save_limits(cfg)
	clear_capped(ip); M.apply_limits(os.time(), true)
	return D.ok({})
end

local QOS_TIER_LABELS = { ["1:11"] = "Realtime (EF)", ["1:12"] = "Interactive (CS5/AF)", ["1:13"] = "Default (CS0)", ["1:14"] = "Streaming", ["1:15"] = "Bulk (CS1)" }

local function parse_tc_dir(iface, dir)
	local out, qmap, cur_parent = {}, {}, nil
	if type(iface) ~= "string" or iface == "" then return out end
	local qif = shq(iface)
	for line in (sys.exec("tc -s qdisc show dev " .. qif .. " 2>/dev/null") or ""):gmatch("[^\n]+") do
		local p = line:match("^qdisc%s+%S+%s+%S+%s+parent%s+(1:%d+)")
		if p then cur_parent = p; qmap[p] = qmap[p] or {} end
		if cur_parent then
			local q = qmap[cur_parent]
			local pk, av, dr = line:match("pk_delay%s+(%S+)"), line:match("av_delay%s+(%S+)"), line:match("^%s*drops%s+(%d+)")
			if pk then q.pk_delay = pk end; if av then q.av_delay = av end; if dr then q.q_drops = tonumber(dr) or 0 end
		end
	end
	local cur = nil
	for line in (sys.exec("tc -s class show dev " .. qif .. " 2>/dev/null") or ""):gmatch("[^\n]+") do
		local cid = line:match("^class%s+hfsc%s+(1:1[1-5])%s+")
		if cid then
			cur = { id = cid, label = QOS_TIER_LABELS[cid] or cid, dir = dir, bytes = 0, pkts = 0, drops = 0, overlimits = 0,
				av_delay = (qmap[cid] and qmap[cid].av_delay) or "-", pk_delay = (qmap[cid] and qmap[cid].pk_delay) or "-" }
			out[#out + 1] = cur
		elseif cur then
			local b, pk, dr, ov = line:match("Sent%s+(%d+)%s+bytes%s+(%d+)%s+pkt%s+%(dropped%s+(%d+),%s+overlimits%s+(%d+)")
			if b then
				cur.bytes, cur.pkts, cur.drops, cur.overlimits = tonumber(b) or 0, tonumber(pk) or 0, tonumber(dr) or 0, tonumber(ov) or 0
				if qmap[cur.id] and (qmap[cur.id].q_drops or 0) > cur.drops then cur.drops = qmap[cur.id].q_drops end
				cur = nil
			end
		end
	end
	table.sort(out, function(a, b) return a.id < b.id end)
	return out
end

local REPORT_SECTION_DEF = {
	traffic = true, top_clients = true, autodirect = true, security = true,
	dns_block = false, proxy_ledger = false, apps = false, health = false,
}
local REPORT_SECTION_KEYS = { "traffic", "top_clients", "autodirect", "security", "dns_block", "proxy_ledger", "apps", "health" }
local ALERT_DEF = {
	report_hour = 8, report_top = 3, report_days = { 1, 2, 3, 4, 5, 6, 7 }, report_mode = "always", report_format = "compact",
	report_sections = { traffic = true, top_clients = true, autodirect = true, security = true,
		dns_block = false, proxy_ledger = false, apps = false, health = false },
	ct_pct = 80, mem_avail_mb = 200, oom_enabled = true, sys_cooldown_min = 30,
	qos_check_down = true, qos_rt_drop_min = 1, qos_cooldown_min = 30,
}

local function clamp_num(v, lo, hi, fb)
	local n = tonumber(v); if not n then return fb end
	return math.max(lo, math.min(hi, math.floor(n)))
end
local function to_bool_val(v, fb)
	if v == nil or v == "" then return fb end
	if type(v) == "boolean" then return v end
	if type(v) == "number" then return v ~= 0 end
	local s = tostring(v):lower()
	if s == "0" or s == "false" or s == "off" or s == "no" then return false end
	return true
end
local function default_report_sections()
	local t = {}; for k, v in pairs(REPORT_SECTION_DEF) do t[k] = v end; return t
end
local function default_report_days() return { 1, 2, 3, 4, 5, 6, 7 } end
local function norm_report_days(raw)
	if type(raw) == "string" then
		local t = {}
		for p in raw:gmatch("[^,;%s]+") do local n = tonumber(p); if n then t[#t + 1] = n end end
		raw = t
	end
	if type(raw) ~= "table" then return default_report_days() end
	local seen, out = {}, {}
	for k, v in pairs(raw) do
		local n = nil
		if type(k) == "number" then n = tonumber(v)
		elseif v == true or v == 1 or v == "1" or v == "true" then n = tonumber(k) end
		if n then n = math.floor(n); if n == 0 then n = 7 end; if n >= 1 and n <= 7 and not seen[n] then seen[n] = true; out[#out + 1] = n end end
	end
	table.sort(out)
	if #out == 0 then return default_report_days() end
	return out
end
local function norm_report_sections(raw, base)
	local out = default_report_sections()
	if type(base) == "table" then
		for _, k in ipairs(REPORT_SECTION_KEYS) do if base[k] ~= nil then out[k] = to_bool_val(base[k], out[k]) end end
	end
	if type(raw) == "table" then
		for _, k in ipairs(REPORT_SECTION_KEYS) do if raw[k] ~= nil then out[k] = to_bool_val(raw[k], out[k]) end end
	end
	return out
end
local function norm_report_mode(v, fb)
	local s = tostring(v or ""):lower()
	if s == "anomaly_only" or s == "anomaly" then return "anomaly_only" end
	if s == "always" or s == "daily" then return "always" end
	return fb or "always"
end
local function norm_report_format(v, fb)
	local s = tostring(v or ""):lower()
	if s == "detailed" or s == "detail" then return "detailed" end
	if s == "compact" then return "compact" end
	return fb or "compact"
end
local function apply_report_opts(cfg, report_opts)
	if report_opts == nil or report_opts == "" then return cfg, nil end
	local p = report_opts
	if type(p) == "string" then
		local ok_p, parsed = pcall(jsonc.parse, p)
		if not ok_p or type(parsed) ~= "table" then return nil, "invalid report_opts" end
		p = parsed
	end
	if type(p) ~= "table" then return nil, "invalid report_opts" end
	if p.report_days ~= nil then
		if type(p.report_days) ~= "table" and type(p.report_days) ~= "string" then return nil, "invalid report_days" end
		cfg.report_days = norm_report_days(p.report_days)
	end
	if p.report_mode ~= nil then
		local m = tostring(p.report_mode):lower()
		if m ~= "always" and m ~= "anomaly_only" and m ~= "anomaly" and m ~= "daily" then return nil, "invalid report_mode" end
		cfg.report_mode = norm_report_mode(m, cfg.report_mode)
	end
	if p.report_format ~= nil then
		local f = tostring(p.report_format):lower()
		if f ~= "compact" and f ~= "detailed" and f ~= "detail" then return nil, "invalid report_format" end
		cfg.report_format = norm_report_format(f, cfg.report_format)
	end
	if p.report_sections ~= nil then
		if type(p.report_sections) ~= "table" then return nil, "invalid report_sections" end
		cfg.report_sections = norm_report_sections(p.report_sections, cfg.report_sections)
	end
	if p.report_top ~= nil then cfg.report_top = clamp_num(p.report_top, 1, 10, cfg.report_top or 3) end
	if p.report_hour ~= nil then cfg.report_hour = clamp_num(p.report_hour, 0, 23, cfg.report_hour or 8) end
	return cfg, nil
end

local function load_alert_cfg()
	local c = load_json(D.ALERT_CFG or P.ALERT_CFG, function() return {} end)
	c.report_hour = clamp_num(c.report_hour, 0, 23, ALERT_DEF.report_hour)
	c.report_top = clamp_num(c.report_top, 1, 10, ALERT_DEF.report_top)
	c.ct_pct = clamp_num(c.ct_pct, 10, 99, ALERT_DEF.ct_pct)
	c.mem_avail_mb = clamp_num(c.mem_avail_mb, 32, 1500, ALERT_DEF.mem_avail_mb)
	c.oom_enabled = to_bool_val(c.oom_enabled, ALERT_DEF.oom_enabled)
	c.sys_cooldown_min = clamp_num(c.sys_cooldown_min, 1, 1440, ALERT_DEF.sys_cooldown_min)
	c.qos_check_down = to_bool_val(c.qos_check_down, ALERT_DEF.qos_check_down)
	c.qos_rt_drop_min = clamp_num(c.qos_rt_drop_min, 1, 100000, ALERT_DEF.qos_rt_drop_min)
	c.qos_cooldown_min = clamp_num(c.qos_cooldown_min, 1, 1440, ALERT_DEF.qos_cooldown_min)
	c.report_days = norm_report_days(c.report_days or ALERT_DEF.report_days)
	c.report_mode = norm_report_mode(c.report_mode, ALERT_DEF.report_mode)
	c.report_format = norm_report_format(c.report_format, ALERT_DEF.report_format)
	c.report_sections = norm_report_sections(c.report_sections, ALERT_DEF.report_sections)
	return c
end

function M.alertcfgget()
	local st = load_json(D.ALERT_STATE or P.ALERT_STATE, function() return {} end)
	return { success = true, config = load_alert_cfg(), last_report_day = (type(st.last_report_day) == "string" and st.last_report_day) or "" }
end

function M.alertcfgset(report_hour, report_top, ct_pct, mem_avail_mb, oom_enabled, sys_cooldown_min, qos_check_down, qos_rt_drop_min, qos_cooldown_min, report_opts)
	local cfg = load_alert_cfg()
	cfg.report_hour = clamp_num(report_hour, 0, 23, cfg.report_hour or 8)
	cfg.report_top = clamp_num(report_top, 1, 10, cfg.report_top or 3)
	cfg.ct_pct = clamp_num(ct_pct, 10, 99, cfg.ct_pct or 80)
	cfg.mem_avail_mb = clamp_num(mem_avail_mb, 32, 1500, cfg.mem_avail_mb or 200)
	cfg.oom_enabled = to_bool_val(oom_enabled, cfg.oom_enabled ~= false)
	cfg.sys_cooldown_min = clamp_num(sys_cooldown_min, 1, 1440, cfg.sys_cooldown_min or 30)
	cfg.qos_check_down = to_bool_val(qos_check_down, cfg.qos_check_down ~= false)
	cfg.qos_rt_drop_min = clamp_num(qos_rt_drop_min, 1, 100000, cfg.qos_rt_drop_min or 1)
	cfg.qos_cooldown_min = clamp_num(qos_cooldown_min, 1, 1440, cfg.qos_cooldown_min or 30)
	local applied, aerr = apply_report_opts(cfg, report_opts)
	if not applied then return D.err(aerr) end
	if not save_json(D.ALERT_CFG or P.ALERT_CFG, cfg) then return D.err("cannot save alert config") end
	return D.ok({ config = cfg })
end

local function fmt_bytes_short(n)
	n = tonumber(n) or 0
	local u, i = { "B", "KB", "MB", "GB", "TB" }, 1
	while n >= 1024 and i < #u do n = n / 1024; i = i + 1 end
	return string.format(i == 1 and "%.0f %s" or "%.1f %s", n, u[i])
end

local function first_nonempty(...)
	for i = 1, select("#", ...) do
		local v = select(i, ...)
		if type(v) == "string" and v ~= "" then return v end
	end
	return nil
end

local function report_state_dir()
	if type(D.STATE_DIR) == "string" and D.STATE_DIR ~= "" then return D.STATE_DIR end
	local dir = tostring(D.HIST_FILE or P.HIST_FILE or ""):match("^(.+)/[^/]+$")
	return dir or "/etc/zora"
end
local function day_epoch(day_str)
	local y, m, d = tostring(day_str or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
	if not y then return nil end
	return os.time({ year = tonumber(y), month = tonumber(m), day = tonumber(d), hour = 0, min = 0, sec = 0 })
end

local function report_autodirect_summary()
	local st = load_json(D.AUTODIRECT_STATE or (report_state_dir() .. "/autodirect_state.json"), function() return {} end)
	local s = st.last_summary
	if type(s) == "table" then
		return {
			ts = tonumber(s.ts) or 0, kept = tonumber(s.kept) or 0, dropped = tonumber(s.dropped) or 0,
			added = tonumber(s.added) or 0, new_probed = tonumber(s.new_probed) or 0,
			suspects = tonumber(s.suspects) or 0, failed = tonumber(s.failed) or 0,
			convicted = tonumber(s.convicted) or 0, deferred = tonumber(s.deferred) or 0,
			error = tostring(s.error or ""),
		}
	end
	local members, rejected = 0, 0
	for _ in pairs(type(st.members) == "table" and st.members or {}) do members = members + 1 end
	for _ in pairs(type(st.rejected) == "table" and st.rejected or {}) do rejected = rejected + 1 end
	local upd = tonumber(st.updated) or 0
	if upd > 0 or members > 0 or rejected > 0 then
		return { ts = upd, kept = members, dropped = 0, added = 0, new_probed = 0,
			suspects = 0, failed = 0, convicted = rejected, deferred = 0, error = "", fallback = true }
	end
	return nil
end

local function report_security_stats(day_str)
	local out = { blocked = 0, unblocked = 0, new_devices = 0, login_fail = 0 }
	local audit = read_raw(D.AUDIT_LOG or (report_state_dir() .. "/block-audit.log")) or ""
	for line in audit:gmatch("[^\n]+") do
		local ts, kind = line:match("^([^\t]*)\t([^\t]*)")
		if ts and ts:sub(1, 10) == day_str then
			if kind == "block" then out.blocked = out.blocked + 1
			elseif kind == "unblock" then out.unblocked = out.unblocked + 1 end
		end
	end
	local ds = day_epoch(day_str)
	if ds then
		local de = ds + 86400
		local function count_new_devices()
			local seen = {}
			local paths = {
				D.KNOWN_FILE or (report_state_dir() .. "/known_devices.json"),
				D.PENDING_FILE or (report_state_dir() .. "/pending.json"),
			}
			for _, path in ipairs(paths) do
				local t = load_json(path, function() return {} end)
				for mac, v in pairs(type(t) == "table" and t or {}) do
					if type(v) == "table" and v.assumed ~= true then
						local first = tonumber(v.first)
						if first and first >= ds and first < de then seen[tostring(mac):lower()] = true end
					end
				end
			end
			local n = 0
			for _ in pairs(seen) do n = n + 1 end
			return n
		end
		out.new_devices = count_new_devices()
		local login = read_raw(D.LOGIN_LOG or (report_state_dir() .. "/login.log")) or ""
		for line in login:gmatch("[^\n]+") do
			local ts, result = line:match("^(%d+)|[^|]*|([^|]*)")
			local n = tonumber(ts)
			if n and result == "failure" and n >= ds and n < de then out.login_fail = out.login_fail + 1 end
		end
	end
	return out
end

local function report_dns_stats(day_str)
	local flash = D.DNSHITS_FILE or (report_state_dir() .. "/dnshits.json")
	local tmp = D.DNSHITS_TMP_FILE or "/tmp/zora-dnshits.json"
	local st = load_json(tmp, function() return nil end)
	if type(st) ~= "table" or next(st) == nil then
		local fst = load_json(flash, function() return nil end)
		if type(fst) == "table" and next(fst) ~= nil then st = fst
		elseif type(st) ~= "table" then st = {} end
	end
	if type(st) ~= "table" then st = {} end
	local total, doms, ds = 0, {}, day_epoch(day_str)
	local de = ds and (ds + 86400)
	local used_hours = false
	if ds and type(st.hours) == "table" then
		for hk, hb in pairs(st.hours) do
			local hn = tonumber(hk)
			if hn and type(hb) == "table" then
				local ts = hn * 3600
				if ts >= ds and ts < de then
					used_hours = true
					total = total + (tonumber(hb.total) or 0)
					for dm, cnt in pairs(type(hb.d) == "table" and hb.d or {}) do
						doms[dm] = (doms[dm] or 0) + (tonumber(cnt) or 0)
					end
				end
			end
		end
	end
	if not used_hours and ds and type(st.recent) == "table" then
		for _, rec in ipairs(st.recent) do
			local rts = tonumber(rec.ts)
			if rts and rts >= ds and rts < de then
				total = total + 1
				if rec.domain then doms[rec.domain] = (doms[rec.domain] or 0) + 1 end
			end
		end
	end
	local ranked = {}
	for dm, cnt in pairs(doms) do ranked[#ranked + 1] = { domain = dm, count = cnt } end
	table.sort(ranked, function(a, b)
		if a.count ~= b.count then return a.count > b.count end
		return tostring(a.domain) < tostring(b.domain)
	end)
	return total, ranked
end

local function report_proxy_stats(day_str)
	local st = load_json(D.APPSTAT_FILE or (report_state_dir() .. "/appstats.json"), function() return {} end)
	local pd = type(st.pdays) == "table" and st.pdays[day_str] or nil
	local g, n = {}, {}
	if type(pd) == "table" then g, n = pd.g, pd.n end
	local skip = { direct = true, block = true, reject = true, autodirect = true, dns = true, pass = true, [""] = true }
	local function ranked(map)
		local arr = {}
		for k, v in pairs(type(map) == "table" and map or {}) do
			local b = tonumber(type(v) == "table" and v.b or v) or 0
			if b > 0 and not skip[tostring(k):lower()] then arr[#arr + 1] = { name = tostring(k), bytes = b } end
		end
		table.sort(arr, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a.name < b.name end)
		return arr
	end
	return ranked(g), ranked(n)
end

local function report_apps_stats(day_str)
	local ok_l, al = pcall(require, "zora.app_ledger")
	if not ok_l then return {} end
	local sd = report_state_dir()
	local doc = al.load({ app = D.APPSTAT_FILE or (sd .. "/appstats.json"), app_tmp = "/tmp/zora-appstats.json", dev = sd .. "/devapps.json", dev_tmp = "/tmp/zora-devapps.json" }, day_str)
	local day = doc.days and doc.days[day_str]
	local apps = type(day) == "table" and al.day_app_rows(day) or {}
	local arr = {}
	for k, r in pairs(apps) do
		local b = tonumber(type(r) == "table" and r.b or r) or 0
		if b > 0 then arr[#arr + 1] = { name = tostring(k), bytes = b } end
	end
	table.sort(arr, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a.name < b.name end)
	return arr
end

local function report_health_stats(day_str)
	local out = { ct_pct = 0, mem_avail_mb = 0, oom = 0, qos_drops = 0, alerts = 0 }
	local ok_h, h = pcall(M.syshealth)
	if ok_h and type(h) == "table" then
		out.ct_pct = tonumber(h.conntrack and h.conntrack.pct) or 0
		out.mem_avail_mb = math.floor((tonumber(h.memory and h.memory.avail_kb) or 0) / 1024)
		out.oom = tonumber(h.system and h.system.oom_count) or 0
		if type(h.qos) == "table" then
			local drops = 0
			for _, c in ipairs(type(h.qos.up) == "table" and h.qos.up or {}) do if c.id == "1:11" then drops = drops + (tonumber(c.drops) or 0) end end
			for _, c in ipairs(type(h.qos.down) == "table" and h.qos.down or {}) do if c.id == "1:11" then drops = drops + (tonumber(c.drops) or 0) end end
			out.qos_drops = drops
		end
	end
	local ast = load_json(D.ALERT_STATE or P.ALERT_STATE, function() return {} end)
	local ds = day_epoch(day_str)
	local de = ds and (ds + 86400)
	local function in_day(ts)
		local n = tonumber(ts); return n and ds and n >= ds and n < de
	end
	if in_day(ast.last_sys_at) then out.alerts = out.alerts + 1 end
	if in_day(ast.last_qos_at) then out.alerts = out.alerts + 1 end
	return out
end

local function report_has_anomaly(day_str, cfg, meta)
	local sec = report_security_stats(day_str)
	if sec.blocked > 0 or sec.new_devices > 0 then return true end
	local ds = day_epoch(day_str)
	local de = ds and (ds + 86400)
	local sum = report_autodirect_summary()
	if sum and ds then
		local sts = tonumber(sum.ts) or 0
		if sts >= ds and sts < ds + 2 * 86400 and (sum.dropped > 0 or (type(sum.error) == "string" and sum.error ~= "")) then return true end
	end
	local ast = load_json(D.ALERT_STATE or P.ALERT_STATE, function() return {} end)
	local function in_day(ts) local n = tonumber(ts); return n and ds and n >= ds and n < de end
	if in_day(ast.last_sys_at) or in_day(ast.last_qos_at) or in_day(ast.last_oom_at) then return true end
	if meta and ds and tonumber(meta.total) then
		local h = load_hist()
		local prev_tot, n = 0, 0
		for i = 1, 7 do
			local b = h.days and h.days[os.date("%Y-%m-%d", ds - i * 86400)]
			if type(b) == "table" then
				local t = (b.du or 0) + (b.dd or 0) + (b.pu or 0) + (b.pd or 0)
				if t > 0 then prev_tot = prev_tot + t; n = n + 1 end
			end
		end
		if n >= 2 then local avg = prev_tot / n; if meta.total > avg * 2 then return true end end
	end
	return false
end

local function build_daily_report(day_str, top_n, opts)
	if not is_daemon() then S.hist_mem = nil end
	local b = (load_hist().days or {})[day_str]
	if not b then return nil end
	local du, dd, pu, pd = b.du or 0, b.dd or 0, b.pu or 0, b.pd or 0
	local tot = du + dd + pu + pd
	if tot <= 0 then return nil end
	local dir, prx = du + dd, pu + pd
	local d_pct = math.floor(dir * 100 / tot + 0.5)

	local cfg = load_alert_cfg()
	local o = {}
	if type(opts) == "table" then o = opts
	elseif type(opts) == "string" and opts ~= "" then
		local ok_o, parsed = pcall(jsonc.parse, opts)
		if ok_o and type(parsed) == "table" then o = parsed end
	end
	local fmt = norm_report_format(o.report_format or o.format, cfg.report_format or "compact")
	local sections = norm_report_sections(o.report_sections or o.sections, cfg.report_sections)
	local limit = math.max(1, math.min(10, math.floor(tonumber(top_n or o.report_top or cfg.report_top) or 3)))

	local names, ip_to_mac = load_names(), load_offline_ip_to_mac()
	local known_raw = load_json(D.KNOWN_FILE or "/etc/zora/known_devices.json", function() return {} end)
	local known = {}
	if type(known_raw) == "table" then
		for mac, v in pairs(known_raw) do
			local nm = norm_mac(mac)
			if nm and type(v) == "table" then
				known[nm] = v
				local kip = first_nonempty(v.ip, v.last_ip)
				if kip and not ip_to_mac[kip] then ip_to_mac[kip] = nm end
			end
		end
	end
	local by_ip_dev = {}
	for _, dv in ipairs((D.collect_devices_lite and D.collect_devices_lite()) or (D.collect_devices and D.collect_devices()) or {}) do
		if type(dv) == "table" and type(dv.ip) == "string" and dv.ip ~= "" then
			by_ip_dev[dv.ip] = dv
			local dm = norm_mac(dv.mac)
			if dm then ip_to_mac[dv.ip] = dm end
		end
	end

	local ranked = {}
	for ip, arr in pairs(b.dev or {}) do
		local t = (arr[1] or 0) + (arr[2] or 0) + (arr[3] or 0) + (arr[4] or 0)
		if t > 0 then
			local dv = by_ip_dev[ip]
			local mac = norm_mac(dv and dv.mac) or ip_to_mac[ip]
			local kn = mac and known[mac] or nil
			local label = first_nonempty(
				mac and names[mac] or nil,
				dv and dv.name or nil,
				dv and dv.host or nil,
				kn and kn.host or nil,
				dv and dv.vendor or nil,
				ip
			) or ip
			ranked[#ranked + 1] = { ip = ip, name = label, tot = t, dn = (arr[2] or 0) + (arr[4] or 0), up = (arr[1] or 0) + (arr[3] or 0) }
		end
	end
	table.sort(ranked, function(a, c)
		if a.tot ~= c.tot then return a.tot > c.tot end
		return tostring(a.ip) < tostring(c.ip)
	end)

	local lines, detailed = {}, fmt == "detailed"
	local function add(s) if s and s ~= "" then lines[#lines + 1] = s end end
	local function heading(s) if detailed then add("【" .. s .. "】") end end

	local meta = { day = day_str, total = tot, direct = dir, proxy = prx, top = ranked, format = fmt, sections = sections }
	if sections.traffic then
		heading("流量总览")
		add(string.format("总流量: %s (入站 ↓%s / 出站 ↑%s)", fmt_bytes_short(tot), fmt_bytes_short(dd + pd), fmt_bytes_short(du + pu)))
		add(string.format("直连: %s (%d%%) · 代理: %s (%d%%)", fmt_bytes_short(dir), d_pct, fmt_bytes_short(prx), 100 - d_pct))
		add(string.format("WAN 基准: ↓%s / ↑%s", fmt_bytes_short(b.wrx or 0), fmt_bytes_short(b.wtx or 0)))
		if detailed then add(string.format("方向明细: 直连 ↓%s ↑%s · 代理 ↓%s ↑%s", fmt_bytes_short(dd), fmt_bytes_short(du), fmt_bytes_short(pd), fmt_bytes_short(pu))) end
	end
	if sections.top_clients then
		heading("Top 终端")
		for i = 1, math.min(limit, #ranked) do
			local r = ranked[i]
			local who = (r.name ~= r.ip) and (r.name .. " (" .. r.ip .. ")") or r.ip
			add(string.format("#%d %s: %s [↓%s ↑%s]", i, who, fmt_bytes_short(r.tot), fmt_bytes_short(r.dn), fmt_bytes_short(r.up)))
		end
	end
	if sections.autodirect then
		local sum = report_autodirect_summary()
		heading("自动巡检")
		if sum then
			add(string.format("自动巡检: 保留 %d · 新增 %d · 回退 %d · 冷却 %d", sum.kept, sum.added, sum.dropped, sum.convicted))
			if detailed then
				add(string.format("探测明细: 新探 %d · 复测 %d · 失败 %d · 延后 %d", sum.new_probed, sum.suspects, sum.failed, sum.deferred))
				if sum.error ~= "" then add("异常: " .. sum.error) end
			elseif sum.error ~= "" then add("异常: " .. sum.error) end
			meta.autodirect = sum
		else
			add("自动巡检: 暂无运行摘要")
		end
	end
	if sections.security then
		local sec = report_security_stats(day_str)
		heading("安全与准入")
		if detailed then
			add(string.format("封禁: %d · 解封: %d", sec.blocked, sec.unblocked))
			add(string.format("新设备接入: %d · 登录失败: %d", sec.new_devices, sec.login_fail))
		else
			local line = string.format("安全与准入: 封禁 %d · 新设备 %d", sec.blocked, sec.new_devices)
			if sec.login_fail > 0 then line = line .. string.format(" · 登录失败 %d", sec.login_fail) end
			add(line)
		end
		meta.security = sec
	end
	if sections.dns_block then
		local total, ranked_doms = report_dns_stats(day_str)
		heading("DNS 拦截")
		if total > 0 then
			if detailed then
				add(string.format("DNS 拦截: 总计 %d 次", total))
				for i = 1, math.min(limit, #ranked_doms) do add(string.format("#%d %s: %d", i, ranked_doms[i].domain, ranked_doms[i].count)) end
			else
				local tops = {}
				for i = 1, math.min(limit, #ranked_doms) do tops[#tops + 1] = string.format("%s (%d)", ranked_doms[i].domain, ranked_doms[i].count) end
				add(string.format("DNS 拦截: 总计 %d 次%s", total, #tops > 0 and (" · Top: " .. table.concat(tops, ", ")) or ""))
			end
		else
			add("DNS 拦截: 暂无记录")
		end
		meta.dns_block = { total = total, top = ranked_doms }
	end
	if sections.proxy_ledger then
		local groups, nodes = report_proxy_stats(day_str)
		heading("代理账本")
		if #groups > 0 or #nodes > 0 then
			if detailed then
				for i = 1, math.min(limit, #groups) do add(string.format("分流组 %s: %s", groups[i].name, fmt_bytes_short(groups[i].bytes))) end
				for i = 1, math.min(limit, #nodes) do add(string.format("节点 %s: %s", nodes[i].name, fmt_bytes_short(nodes[i].bytes))) end
			else
				local parts = {}
				for i = 1, math.min(limit, #groups) do parts[#parts + 1] = string.format("%s %s", groups[i].name, fmt_bytes_short(groups[i].bytes)) end
				if #parts == 0 then for i = 1, math.min(limit, #nodes) do parts[#parts + 1] = string.format("%s %s", nodes[i].name, fmt_bytes_short(nodes[i].bytes)) end end
				add("代理账本: " .. table.concat(parts, " · "))
			end
		else
			add("代理账本: 暂无记录")
		end
		meta.proxy_ledger = { groups = groups, nodes = nodes }
	end
	if sections.apps then
		local apps = report_apps_stats(day_str)
		heading("应用统计")
		if #apps > 0 then
			if detailed then
				for i = 1, math.min(limit, #apps) do add(string.format("#%d %s: %s", i, apps[i].name, fmt_bytes_short(apps[i].bytes))) end
			else
				local parts = {}
				for i = 1, math.min(limit, #apps) do parts[#parts + 1] = string.format("#%d %s %s", i, apps[i].name, fmt_bytes_short(apps[i].bytes)) end
				add("应用统计: " .. table.concat(parts, " · "))
			end
		else
			add("应用统计: 暂无记录")
		end
		meta.apps = apps
	end
	if sections.health then
		local health = report_health_stats(day_str)
		heading("系统健康")
		if detailed then
			add(string.format("Conntrack: %.1f%% · 可用内存: %d MB · OOM: %d · QoS 1:11 丢包: %d", health.ct_pct, health.mem_avail_mb, health.oom, health.qos_drops))
			if health.alerts > 0 then add(string.format("系统告警: %d", health.alerts)) end
		else
			local line = string.format("系统健康: CT %.1f%% · 可用内存 %d MB · OOM %d", health.ct_pct, health.mem_avail_mb, health.oom)
			if health.alerts > 0 then line = line .. string.format(" · 告警 %d", health.alerts) end
			add(line)
		end
		meta.health = health
	end
	if #lines == 0 then add("（未启用任何日报内容模块）") end
	return "每日流量日报 (" .. day_str .. ")", table.concat(lines, "\n"), meta
end

M.build_daily_report = build_daily_report

local function build_report_preview(report_opts)
	local now, cfg = now_ts(), load_alert_cfg()
	local applied, aerr = apply_report_opts(cfg, report_opts)
	if not applied then return nil, aerr end
	local yday, today = os.date("%Y-%m-%d", now - 86400), os.date("%Y-%m-%d", now)
	local target_day, preview = yday, false
	local title, body, meta = build_daily_report(yday, cfg.report_top, cfg)
	if not title then
		target_day, preview = today, true
		title, body, meta = build_daily_report(today, cfg.report_top, cfg)
		if title then
			title = "每日流量日报 (" .. today .. ") (今日实时预览 · 昨日暂无数据)"
		else
			title = "每日流量日报 (" .. today .. ") (今日实时预览 · 昨日暂无数据)"
			body = "昨日与今日暂未采集到流量数据。"
			meta = { day = today, total = 0, direct = 0, proxy = 0, top = {}, format = cfg.report_format, sections = cfg.report_sections }
		end
	end
	return { title = title, body = body, meta = meta, day = target_day, preview = preview }, nil
end

function M.dailyreportpreview(report_opts)
	local res, perr = build_report_preview(report_opts)
	if not res then return D.err(perr or "cannot build report") end
	local out = { success = true, title = res.title, body = res.body, meta = res.meta, day = res.day, preview = res.preview, sent = 0 }
	return D.ok and D.ok(out) or out
end

function M.dailyreporttest()
	local res, perr = build_report_preview(nil)
	if not res then return D.err(perr or "cannot build report") end
	local sent = 0
	if D.notify_event then
		local ok_n, n_sent = pcall(D.notify_event, "daily_report", res.title, res.body)
		if ok_n then sent = tonumber(n_sent) or 0 end
	end
	local out = { success = true, sent = sent, title = res.title, body = res.body, meta = res.meta, day = res.day, preview = res.preview }
	return D.ok and D.ok(out) or out
end

function M.check_alerts(now)
	if not D.notify_event then return end
	now = now or os.time()
	local cfg, st, dirty = load_alert_cfg(), load_json(D.ALERT_STATE or P.ALERT_STATE, function() return {} end), false

	local tm, today = os.date("*t", now), os.date("%Y-%m-%d", now)
	local iso_day = ((tm.wday + 5) % 7) + 1
	local day_selected = false
	for _, d in ipairs(cfg.report_days or {}) do if tonumber(d) == iso_day then day_selected = true; break end end
	if st.last_report_day ~= today and day_selected and tm.hour >= (tonumber(cfg.report_hour) or 8) then
		local yday = os.date("%Y-%m-%d", now - 86400)
		local title, body, meta = build_daily_report(yday, cfg.report_top, cfg)
		local allow = true
		if cfg.report_mode == "anomaly_only" then allow = report_has_anomaly(yday, cfg, meta) end
		if title and body and allow then pcall(D.notify_event, "daily_report", title, body) end
		st.last_report_day, dirty = today, true
	end

	local ct_count, ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0, read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144
	local ct_pct, m_avail_mb, mf = ct_max > 0 and (ct_count * 100 / ct_max) or 0, 0, io.open("/proc/meminfo", "r")
	if mf then
		for line in mf:lines() do local a = line:match("^MemAvailable:%s+(%d+)"); if a then m_avail_mb = math.floor((tonumber(a) or 0) / 1024); break end end
		mf:close()
	end
	local oom_last = trim(sys.exec("dmesg 2>/dev/null | grep -i 'Killed process' | tail -n 1") or "")
	local oom_new = false
	if st.last_oom == nil then st.last_oom, dirty = oom_last, true
	elseif cfg.oom_enabled ~= false and oom_last ~= "" and oom_last ~= st.last_oom then oom_new, st.last_oom, st.last_oom_at, dirty = true, oom_last, now, true end
	local ct_thr, mem_thr, sys_cd, sys_issues = tonumber(cfg.ct_pct) or 80, tonumber(cfg.mem_avail_mb) or 200, (tonumber(cfg.sys_cooldown_min) or 30) * 60, {}
	if ct_pct >= ct_thr then sys_issues[#sys_issues + 1] = string.format("Conntrack 占用 %.1f%% (%d/%d ≥ %d%%)", ct_pct, ct_count, ct_max, ct_thr) end
	if m_avail_mb > 0 and m_avail_mb < mem_thr then sys_issues[#sys_issues + 1] = string.format("可用内存仅 %d MB (< %d MB)", m_avail_mb, mem_thr) end
	if oom_new then sys_issues[#sys_issues + 1] = "检测到新的 OOM kill: " .. oom_last:sub(1, 120) end
	if #sys_issues > 0 and (oom_new or (now - (tonumber(st.last_sys_at) or 0)) >= sys_cd) then
		st.last_sys_at, dirty = now, true
		pcall(D.notify_event, "sys_alert", "路由器系统资源告警", table.concat(sys_issues, "\n"))
	end

	local qos_installed = (fs.access("/etc/init.d/qosmate") ~= nil)
	local wan_dev = detect_wan_dev()
	local ifb_dev = "ifb-" .. wan_dev
	local qos_ok = qos_installed and ((sys.exec("tc qdisc show dev " .. shq(wan_dev) .. " 2>/dev/null | grep -q hfsc && echo active || true") or ""):match("active") ~= nil) or false
	local rt_up_d, rt_dn_d = 0, 0
	if qos_ok then
		for _, c in ipairs(parse_tc_dir(wan_dev, "up")) do if c.id == "1:11" then rt_up_d = c.drops or 0 end end
		if fs.access("/sys/class/net/" .. ifb_dev) ~= nil then
			for _, c in ipairs(parse_tc_dir(ifb_dev, "down")) do if c.id == "1:11" then rt_dn_d = c.drops or 0 end end
		end
	end
	local qos_drop_thr, qos_cd, qos_issues = tonumber(cfg.qos_rt_drop_min) or 1, (tonumber(cfg.qos_cooldown_min) or 30) * 60, {}
	if qos_installed and not qos_ok and cfg.qos_check_down ~= false then
		qos_issues[#qos_issues + 1] = wan_dev .. " 未检测到 HFSC 队列，QoSmate 可能已停止"
	elseif qos_ok and (st.last_rt_drops_up == nil or st.last_rt_drops_dn == nil) then
		st.last_rt_drops_up, st.last_rt_drops_dn, dirty = rt_up_d, rt_dn_d, true
	elseif qos_ok then
		local du_d, dd_d = rt_up_d - (tonumber(st.last_rt_drops_up) or 0), rt_dn_d - (tonumber(st.last_rt_drops_dn) or 0)
		if du_d >= qos_drop_thr then qos_issues[#qos_issues + 1] = string.format("上行 1:11 (EF 实时队列) 新增丢包 %d (阈值 %d)", du_d, qos_drop_thr) end
		if dd_d >= qos_drop_thr then qos_issues[#qos_issues + 1] = string.format("下行 1:11 (EF 实时队列) 新增丢包 %d (阈值 %d)", dd_d, qos_drop_thr) end
		if du_d ~= 0 or dd_d ~= 0 then st.last_rt_drops_up, st.last_rt_drops_dn, dirty = rt_up_d, rt_dn_d, true end
	end
	if #qos_issues > 0 and (now - (tonumber(st.last_qos_at) or 0)) >= qos_cd then
		st.last_qos_at, dirty = now, true
		pcall(D.notify_event, "qos_alert", "QoSmate 队列异常告警", table.concat(qos_issues, "\n"))
	end
	if dirty then save_json(D.ALERT_STATE or P.ALERT_STATE, st) end
end

local function get_gw_static()
	if S.gw_static then return S.gw_static end
	local hostname = read_trimmed_file("/proc/sys/kernel/hostname") or "OpenWrt"
	local kernel = read_trimmed_file("/proc/sys/kernel/osrelease") or ((read_raw("/proc/version") or ""):match("Linux version%s+(%S+)") or "")
	local openwrt_ver, ow_rel, ow_arch = "", "", ""
	for line in (read_raw("/etc/openwrt_release") or ""):gmatch("[^\n]+") do
		local k, v = line:match("^([A-Z0-9_]+)%s*=%s*(.+)$")
		if k and v then
			v = trim(v):gsub("^['\"]", ""):gsub("['\"]$", "")
			if k == "DISTRIB_DESCRIPTION" and v ~= "" then openwrt_ver = v
			elseif k == "DISTRIB_RELEASE" and v ~= "" then ow_rel = v
			elseif k == "DISTRIB_ARCH" and v ~= "" then ow_arch = v end
		end
	end
	if openwrt_ver == "" then openwrt_ver = ow_rel end

	local model = read_trimmed_file("/tmp/sysinfo/model") or ""
	if model == "" then
		local prod, vend = read_trimmed_file("/sys/devices/virtual/dmi/id/product_name") or "", read_trimmed_file("/sys/devices/virtual/dmi/id/sys_vendor") or ""
		if prod == "Default string" or prod == "To be filled by O.E.M." then prod = "" end
		if vend == "Default string" or vend == "To be filled by O.E.M." then vend = "" end
		if prod ~= "" and vend ~= "" and prod:sub(1, #vend):lower() ~= vend:lower() then model = vend .. " " .. prod
		elseif prod ~= "" then model = prod end
	end

	local cpu_model, cpu_cores, cf = "", 0, io.open("/proc/cpuinfo", "r")
	if cf then
		for line in cf:lines() do
			if line:match("^processor%s*:") then cpu_cores = cpu_cores + 1
			elseif cpu_model == "" then
				local m = line:match("^model name%s*:%s*(.+)$") or line:match("^Hardware%s*:%s*(.+)$")
					or line:match("^Processor%s*:%s*(.+)$") or line:match("^cpu model%s*:%s*(.+)$")
				if m then cpu_model = trim(m):gsub("%s+", " ") end
			end
		end
		cf:close()
	end
	if cpu_cores < 1 then cpu_cores = 1 end

	if model == "" or cpu_model == "" or openwrt_ver == "" or ow_arch == "" then
		local ok_b, b = pcall(jsonc.parse, sys.exec("ubus call system board 2>/dev/null") or "")
		if ok_b and type(b) == "table" then
			if model == "" then model = trim(b.model or b.board_name or "") end
			if cpu_model == "" and b.system then cpu_model = trim(b.system):gsub("%s+", " ") end
			if openwrt_ver == "" and type(b.release) == "table" then openwrt_ver = trim(b.release.description or b.release.version or "") end
			if ow_arch == "" and type(b.release) == "table" then ow_arch = trim(b.release.target or "") end
		end
	end
	if ow_arch == "" then ow_arch = trim(sys.exec("uname -m 2>/dev/null") or "") end
	if cpu_model == "" then cpu_model = ow_arch end
	if model == "" then model = hostname end
	S.gw_static = { hostname = hostname, model = model, arch = ow_arch, cpu_model = cpu_model, cpu_cores = cpu_cores, openwrt_ver = openwrt_ver, kernel = kernel }
	return S.gw_static
end

local function read_cpu_pct(now, load1, cpu_cores)
	local sf = io.open("/proc/stat", "r")
	local line = sf and sf:read("*l") or nil
	if sf then sf:close() end
	local pct = nil
	local function fallback_pct()
		return math.floor(math.max(0, math.min(100, ((tonumber(load1) or 0) / math.max(1, cpu_cores or 1)) * 100)) * 10 + 0.5) / 10
	end
	if line and line:match("^cpu%s+") then
		local nums = {}
		for tok in line:sub(4):gmatch("%d+") do nums[#nums + 1] = tonumber(tok) or 0 end
		if #nums >= 4 then
			local idle_all = (nums[4] or 0) + (nums[5] or 0)
			local total = (nums[1] or 0) + (nums[2] or 0) + (nums[3] or 0) + idle_all + (nums[6] or 0) + (nums[7] or 0) + (nums[8] or 0)
			local prev = load_json(P.CPU_STAT, function() return nil end)
			if prev and prev.total and prev.idle then
				local dt_total, dt_idle = total - (tonumber(prev.total) or 0), idle_all - (tonumber(prev.idle) or 0)
				if dt_total > 0 then
					dt_idle = math.max(0, math.min(dt_total, dt_idle))
					pct = math.floor(((dt_total - dt_idle) * 1000) / dt_total + 0.5) / 10
				elseif prev.pct ~= nil then pct = tonumber(prev.pct) end
			end
			if pct == nil then pct = fallback_pct() end
			save_json(P.CPU_STAT, { total = total, idle = idle_all, pct = pct, ts = now })
		end
	end
	return pct ~= nil and pct or fallback_pct()
end

local function read_temp_c()
	local best = nil
	for _, p in ipairs({
		"/sys/class/thermal/thermal_zone0/temp", "/sys/class/thermal/thermal_zone1/temp",
		"/sys/class/hwmon/hwmon0/temp1_input", "/sys/class/hwmon/hwmon1/temp1_input",
		"/sys/class/hwmon/hwmon0/temp2_input", "/sys/class/hwmon/hwmon1/temp2_input",
	}) do
		local v = read_num(p)
		if v and v >= 1000 and v <= 120000 and (not best or v > best) then best = v end
	end
	return best and (math.floor(best / 100 + 0.5) / 10) or nil
end

local function read_storage(now)
	if S.df_cache and (now - (S.df_cache.ts or 0)) < 30 then return S.df_cache.data end
	local pick_overlay, pick_root = nil, nil
	for line in (sys.exec("df -Pk /overlay / 2>/dev/null") or ""):gmatch("[^\n]+") do
		if not line:match("^Filesystem") then
			local tot, used, avail, pct_s, mnt = line:match("^%S+%s+(%d+)%s+(%d+)%s+(%d+)%s+(%d+)%%%s+(.+)$")
			if tot and mnt then
				mnt, tot, used, avail = trim(mnt), tonumber(tot) or 0, tonumber(used) or 0, tonumber(avail) or 0
				local rec = { total_kb = tot, used_kb = used, avail_kb = avail, pct = tot > 0 and (math.floor(used * 1000 / tot + 0.5) / 10) or (tonumber(pct_s) or 0), mount = mnt }
				if mnt == "/overlay" then pick_overlay = rec elseif mnt == "/" then pick_root = rec end
			end
		end
	end
	local data = pick_overlay or pick_root
	S.df_cache = { ts = now, data = data }
	return data
end

local function load_wan_pulse(now)
	local wp = load_json(P.WAN_PULSE, function() return load_json(P.WAN_PULSE_ALT, function() return nil end) end)
	local fresh = (wp ~= nil and (now - (tonumber(wp.ts) or 0)) <= 600)
	return wp, fresh
end

local function geo_parse_wan(ip)
	if not D.geo_lookup or not ip or ip == "" or is_private_or_special(ip) then return "", nil end
	local g = D.geo_lookup(ip)
	if not g or g == "" or g:match("^Reserved") then return "", nil end
	local parts = {}
	for v in (tostring(g) .. "|"):gmatch("([^|]*)|") do
		local t = trim(v); parts[#parts + 1] = (t == "0") and "" or t
	end
	local ctry, prov, city, isp, iso = parts[1] or "", parts[2] or "", parts[3] or "", parts[4] or "", parts[5] or ""
	local cc = (iso ~= "") and iso or ((ctry == "中国") and "CN" or ctry)
	return isp, { city = city, province = prov, isp = isp, cc = cc }
end

function S.uci_get(path)
	local u = S.util
	if u and type(u.uci_get_path) == "function" then
		local ok_g, v = pcall(u.uci_get_path, path, sys.exec)
		if ok_g then return trim(v or "") end
	end
	return trim(sys.exec("uci -q get " .. shq(path) .. " 2>/dev/null") or "")
end

function S.find_proc_name(name, fallback_cmd)
	local u = S.util
	if u and type(u.proc_find) == "function" then
		local ok_p, pids = pcall(u.proc_find, function(_, cmdline, comm)
			if comm == name then return true end
			local argv0 = (cmdline or ""):match("^([^%z]+)") or ""
			local base = argv0:match("([^/]+)$") or argv0
			return base == name
		end)
		if ok_p and type(pids) == "table" then
			if #pids > 0 then
				table.sort(pids)
				return tostring(pids[1])
			end
			return ""
		end
	end
	return trim(sys.exec(fallback_cmd .. " 2>/dev/null") or "")
end

function S.find_proc_cmd(substr, fallback_cmd)
	local u = S.util
	if u and type(u.proc_find) == "function" then
		local ok_p, pids = pcall(u.proc_find, function(_, cmdline, comm)
			local cl = (cmdline or ""):gsub("%z", " ")
			return cl:find(substr, 1, true) ~= nil or (comm or ""):find(substr, 1, true) ~= nil
		end)
		if ok_p and type(pids) == "table" then
			if #pids > 0 then
				table.sort(pids)
				return tostring(pids[1])
			end
			return ""
		end
	end
	return trim(sys.exec(fallback_cmd .. " 2>/dev/null") or "")
end

function S.check_zorawatch()
	local u = S.util
	if u and type(u.pid_alive) == "function" then
		local raw = read_raw("/var/run/zora-watch.pid")
		local p = raw and raw:match("^%s*(%d+)") or nil
		if p and u.pid_alive(tonumber(p)) then return p end
		return ""
	end
	return trim(sys.exec("p=$(awk '{print $1}' /var/run/zora-watch.pid 2>/dev/null); [ -n \"$p\" ] && kill -0 \"$p\" 2>/dev/null && echo \"$p\"") or "")
end

function M.syshealth()
	local now = now_ts()
	local ct_count, ct_max = read_num("/proc/sys/net/netfilter/nf_conntrack_count") or 0, read_num("/proc/sys/net/netfilter/nf_conntrack_max") or 262144
	local ct_drop, ct_early, ct_insfail, sf = 0, 0, 0, io.open("/proc/net/stat/nf_conntrack", "r")
	if sf then
		local first = true
		for line in sf:lines() do
			if first then first = false
			else
				local f = {}
				for tok in line:gmatch("%S+") do f[#f + 1] = tonumber(tok, 16) or 0 end
				ct_insfail, ct_drop, ct_early = ct_insfail + (f[10] or 0), ct_drop + (f[11] or 0), ct_early + (f[12] or 0)
			end
		end
		sf:close()
	end

	local m_tot, m_avail, mf = 0, 0, io.open("/proc/meminfo", "r")
	if mf then
		for line in mf:lines() do
			local v = line:match("^MemTotal:%s+(%d+)"); if v then m_tot = tonumber(v) or 0 end
			local a = line:match("^MemAvailable:%s+(%d+)"); if a then m_avail = tonumber(a) or 0 end
		end
		mf:close()
	end
	local m_used = math.max(0, m_tot - m_avail)
	local l1, l5, l15 = (read_raw("/proc/loadavg") or "0 0 0"):match("^(%S+)%s+(%S+)%s+(%S+)")
	local up_s = tonumber((read_raw("/proc/uptime") or "0"):match("^(%d+)")) or 0
	local gws = get_gw_static()
	local cpu_pct, temp_c, storage = read_cpu_pct(now, l1, gws.cpu_cores), read_temp_c(), read_storage(now)
	local topo = S.get_lan_topo(now)
	local lan_dev = (type(topo) == "table" and topo.primary_dev) or detect_lan_dev()
	local lan_devs = (type(topo) == "table" and type(topo.devs) == "table" and #topo.devs > 0) and topo.devs or { lan_dev }
	local lan_subnets = (S.netm and S.netm.lan_cidrs) and S.netm.lan_cidrs(topo) or {}
	local l_ip = (type(topo) == "table" and topo.primary_ip) or get_lan_info(now) or ""
	local l_mac = (read_trimmed_file("/sys/class/net/" .. lan_dev .. "/address") or ""):upper()

	local wp, wp_fresh = load_wan_pulse(now)
	local wan_dev, wan_up = detect_wan_dev(wp), false
	if wan_dev ~= "" then
		local oper = read_trimmed_file("/sys/class/net/" .. wan_dev .. "/operstate") or ""
		wan_up = (oper == "up") or (wan_dev:match("^ppp") and oper == "unknown") or (read_trimmed_file("/sys/class/net/" .. wan_dev .. "/carrier") == "1")
	end
	if not wan_up and wp_fresh and wp.wan_up == true then wan_up = true end

	local wan_ip = (wp_fresh and type(wp.wan_ip) == "string" and wp.wan_ip ~= "") and wp.wan_ip or ""
	if wan_ip == "" and wan_dev ~= "" then
		if S.util and type(S.util.iface_ipv4) == "function" then
			local ok_i, wip = pcall(S.util.iface_ipv4, wan_dev)
			if ok_i and type(wip) == "string" and wip ~= "" then wan_ip = wip end
		end
		if wan_ip == "" then
			wan_ip = (sys.exec("ip -4 addr show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""):match("inet%s+(%d+%.%d+%.%d+%.%d+)") or ""
		end
	end
	local wan_ip6 = (wp and type(wp.wan_ip6) == "string") and wp.wan_ip6 or ""
	local wan_isp, wan_loc = geo_parse_wan(wan_ip)
	local latest = (wp and type(wp.latest) == "table") and wp.latest or nil

	local oom_cnt, oom_last = 0, ""
	if is_daemon() and type(S.oom_cache) == "table" and (now - (S.oom_cache.ts or 0)) < 60 and now >= (S.oom_cache.ts or 0) then
		oom_cnt, oom_last = S.oom_cache.cnt or 0, S.oom_cache.last or ""
	else
		for line in (sys.exec("dmesg 2>/dev/null | grep -i 'Killed process' | tail -n 5") or ""):gmatch("[^\n]+") do
			oom_cnt, oom_last = oom_cnt + 1, line:sub(1, 140)
		end
		if is_daemon() then
			S.oom_cache = { ts = now, cnt = oom_cnt, last = oom_last }
		end
	end

	local function run_check(check_cmd)
		if type(check_cmd) == "function" then return trim(check_cmd() or "") end
		return trim(sys.exec(check_cmd .. " 2>/dev/null") or "")
	end
	local function svc(id, label, check_cmd)
		local p = run_check(check_cmd)
		local up = (p ~= "")
		return { id = id, name = id, label = label, ok = up, installed = true, optional = false, state = up and "running" or "down", detail = (up and p or "stopped") }
	end
	local function opt_svc(id, name, label, installed, check_cmd)
		if not installed then
			return { id = id, name = name, label = label, ok = true, installed = false, optional = true, state = "not_installed", detail = "未安装（可选）" }
		end
		local p = run_check(check_cmd)
		local up = (p ~= "")
		return { id = id, name = name, label = label, ok = up, installed = true, optional = true, state = up and "running" or "down", detail = up and p or "stopped" }
	end
	local p_info = { engine = "none", label = "未启用" }
	local ok_prx, prxm = pcall(require, "zora.proxy")
	if ok_prx and prxm and prxm.detect then p_info = prxm.detect(false) or p_info end
	local p_active = (p_info.engine ~= nil and p_info.engine ~= "none")
	local proxy_installed = p_active
		or (fs.access("/etc/init.d/honk") ~= nil) or (fs.access("/usr/bin/honk-core") ~= nil) or (fs.access("/etc/honk/config.dae") ~= nil)
		or (fs.access("/etc/init.d/openclash") ~= nil)
		or (fs.access("/etc/init.d/mihomo") ~= nil) or (fs.access("/etc/init.d/nikki") ~= nil)
		or (fs.access("/usr/bin/mihomo") ~= nil) or (fs.access("/etc/mihomo/config.yaml") ~= nil) or (fs.access("/etc/nikki/run/config.yaml") ~= nil)
		or (fs.access("/etc/init.d/homeproxy") ~= nil) or (fs.access("/etc/init.d/sing-box") ~= nil)
	local honk_svc
	if not proxy_installed then
		honk_svc = { id = "honk", name = "honk", label = "代理内核", engine = "none", ok = true, running = false, installed = false, optional = true, state = "not_installed", detail = "未安装（可选）" }
	elseif p_active then
		honk_svc = { id = "honk", name = p_info.engine or "honk", label = p_info.label or p_info.engine, engine = p_info.engine, ok = true, running = true, installed = true, optional = true, state = "running", detail = (p_info.label or p_info.engine) .. " active" }
	else
		honk_svc = { id = "honk", name = "honk", label = "代理内核", engine = "none", ok = false, running = false, installed = true, optional = true, state = "down", detail = "stopped" }
	end
	local ifb_dev = "ifb-" .. wan_dev
	local qos_ok = (wan_dev ~= "") and ((sys.exec("tc qdisc show dev " .. shq(wan_dev) .. " 2>/dev/null | grep -q hfsc && echo active || true") or ""):match("active") ~= nil) or false
	local qos_installed = qos_ok or (fs.access("/etc/init.d/qosmate") ~= nil) or (fs.access("/etc/config/qosmate") ~= nil)
	local qos_svc
	if not qos_installed then
		qos_svc = { id = "qosmate", name = "qosmate", label = "QoSmate (HFSC+CAKE)", ok = true, installed = false, optional = true, state = "not_installed", detail = "未安装（可选）" }
	elseif qos_ok then
		qos_svc = { id = "qosmate", name = "qosmate", label = "QoSmate (HFSC+CAKE)", ok = true, installed = true, optional = true, state = "running", detail = "active" }
	else
		qos_svc = { id = "qosmate", name = "qosmate", label = "QoSmate (HFSC+CAKE)", ok = false, installed = true, optional = true, state = "down", detail = "inactive" }
	end
	local wg0_present = (fs.access("/sys/class/net/wg0") ~= nil) or (S.uci_get("network.wg0") ~= "")
	local has_wg_kernel = wg0_present and ((fs.access("/sys/module/wireguard") ~= nil) or (fs.access("/usr/bin/wg") ~= nil))
	local has_wg_go = (fs.access("/etc/init.d/wg-go") ~= nil) or (fs.access("/usr/bin/wireguard-go") ~= nil) or (fs.access("/etc/wg-home/wg0.conf") ~= nil)
	local has_wg_sb = (fs.access("/etc/wg-home/config.json") ~= nil) or (fs.access("/etc/init.d/wg-home") ~= nil)
	local wg_installed, wg_label, wg_check = false, "WireGuard", ""
	if has_wg_kernel and (fs.access("/var/run/wireguard/wg0.sock") == nil) and ((fs.access("/sys/module/wireguard") ~= nil) or not has_wg_go) then
		wg_installed, wg_label = true, "WireGuard (kernel)"
		wg_check = function()
			local st = fs.stat("/sys/class/net/wg0")
			return (st and st.type == "dir") and "wg0" or ""
		end
	elseif has_wg_go then
		wg_installed, wg_label = true, "WireGuard (wireguard-go)"
		wg_check = function()
			local p = S.find_proc_cmd("wireguard-go", "pgrep -f wireguard-go | head -n1")
			if p ~= "" then return p end
			local st = fs.stat("/sys/class/net/wg0")
			return (st and st.type == "dir") and "wg0" or ""
		end
	elseif has_wg_sb then
		wg_installed, wg_label = true, "WireGuard (sing-box)"
		wg_check = function()
			return S.find_proc_cmd("wg-home/config.json", "pgrep -f 'wg-home/config.json' | head -n1")
		end
	end
	local lucky_installed = (fs.access("/etc/init.d/lucky") ~= nil) or (fs.access("/usr/bin/lucky") ~= nil) or (fs.access("/usr/sbin/lucky") ~= nil)
	local st = load_json(D.STUN_CACHE or P.STUN_CACHE, function() return nil end)

	local function resolve_br_ports(dev)
		if not dev or dev == "" then return {} end
		local it = fs.dir("/sys/class/net/" .. dev .. "/brif")
		if not it then
			local base = dev:match("^(.+)%.%d+$")
			if base and base ~= "" then it = fs.dir("/sys/class/net/" .. base .. "/brif") end
		end
		if not it then return {} end
		local ports = {}
		for p in it do if p ~= "." and p ~= ".." then ports[#ports + 1] = p end end
		table.sort(ports)
		return ports
	end
	local wan_phys = S.uci_get("network.wan.device")
	if wan_phys == "" or wan_phys:sub(1, 1) == "@" then wan_phys = wan_dev end
	local wan_br = resolve_br_ports(wan_phys)
	if #wan_br > 0 then wan_phys = wan_br[1] end
	local lan_br = resolve_br_ports(lan_dev)
	local lan_phys = (#lan_br == 1 and lan_br[1]) or (#lan_br > 1 and (lan_br[1] .. "+" .. (#lan_br - 1))) or lan_dev
	local dnssec_proxy = false
	local df = io.open("/etc/dnsmasq.conf", "r")
	if df then
		for line in df:lines() do
			if line:match("^%s*proxy%-dnssec%s*$") or line:match("^%s*proxy%-dnssec%s*#") then dnssec_proxy = true; break end
		end
		df:close()
	end

	return {
		success = true, ts = now, wan_dev = wan_dev, lan_dev = lan_dev,
		conntrack = { count = ct_count, max = ct_max, pct = ct_max > 0 and math.floor(ct_count * 1000 / ct_max) / 10 or 0, drop = ct_drop, early_drop = ct_early, insert_failed = ct_insfail },
		memory = { total_kb = m_tot, avail_kb = m_avail, used_kb = m_used, pct = m_tot > 0 and math.floor(m_used * 1000 / m_tot) / 10 or 0 },
		system = { load1 = l1 or "0", load5 = l5 or "0", load15 = l15 or "0", uptime_s = up_s, cpu_pct = cpu_pct, cpu_cores = gws.cpu_cores, temp_c = temp_c, oom_count = oom_cnt, oom_last = oom_last },
		gateway = {
			hostname = gws.hostname, model = gws.model, arch = gws.arch, cpu_model = gws.cpu_model, cpu_cores = gws.cpu_cores,
			openwrt_ver = gws.openwrt_ver, kernel = gws.kernel, cpu_pct = cpu_pct, temp_c = temp_c, uptime_s = up_s,
			storage = storage, lan_dev = lan_dev, lan_devs = lan_devs, lan_subnets = lan_subnets, lan_phys = lan_phys, lan_ip = l_ip, lan_mac = l_mac,
			wan_dev = wan_dev, wan_phys = wan_phys, wan_up = wan_up, wan_ip = wan_ip, wan_ip6 = wan_ip6,
			wan_isp = wan_isp, wan_loc = wan_loc, wan_latency_ms = latest and (latest.cn_ms or latest.proxy_ms or latest.dns_ms) or nil,
			wan_loss_pct = wp and tonumber(wp.loss_pct) or nil,
			wan_latency = latest and { cn_ms = latest.cn_ms, proxy_ms = latest.proxy_ms, dns_ms = latest.dns_ms } or nil,
			dnssec_proxy = dnssec_proxy,
			stun = (type(st) == "table" and type(st.verdict) == "string" and st.verdict ~= "") and st or nil,
		},
		services = {
			honk_svc,
			qos_svc,
			opt_svc("wghome", "wg-home", wg_label, wg_installed, wg_check),
			opt_svc("lucky", "lucky", "Lucky", lucky_installed, function() return S.find_proc_name("lucky", "pidof lucky") end),
			svc("dnsmasq", "Dnsmasq", function() return S.find_proc_name("dnsmasq", "pidof dnsmasq") end),
			svc("zorawatch", "Zora Watcher", S.check_zorawatch),
		},
		qos = {
			active = qos_ok,
			up = qos_ok and parse_tc_dir(wan_dev, "up") or {},
			down = (qos_ok and fs.access("/sys/class/net/" .. ifb_dev) ~= nil) and parse_tc_dir(ifb_dev, "down") or {},
		},
	}
end

function M.stuncheck()
	local has_py3 = (fs.access("/usr/bin/python3") ~= nil) or (fs.access("/usr/local/bin/python3") ~= nil)
		or (os.execute("command -v python3 >/dev/null 2>&1") == 0)
	if not has_py3 then
		return (D.err or function(m) return { success = false, error = m } end)("python3 未安装（STUN 探测为可选功能）")
	end
	local wp, wp_fresh = load_wan_pulse(now_ts())
	local wan_dev = detect_wan_dev(wp)
	local wan_ip = (wan_dev ~= "" and ((sys.exec("ip -4 addr show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""):match("inet%s+(%d+%.%d+%.%d+%.%d+)") or "")) or ""
	if wan_ip == "" and wp_fresh and type(wp.wan_ip) == "string" and wp.wan_ip ~= "" then wan_ip = wp.wan_ip end

	local py = [=[
import socket, struct, os, json
def is_public_ipv4(ip):
    try:
        p = [int(x) for x in ip.split(".")]
        if len(p) != 4 or any(x < 0 or x > 255 for x in p): return False
        a, b = p[0], p[1]
        return not (a in (0, 10, 127) or a >= 224 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168) or (a == 169 and b == 254) or (a == 100 and 64 <= b <= 127))
    except Exception: return False
servers = [("stun.chat.bilibili.com",3478,"CN"),("stun.miwifi.com",3478,"CN"),("stun.douyucdn.cn",18000,"CN"),("stun.voipbuster.com",3478,"INTL"),("stun.cloudflare.com",3478,"INTL"),("stun.l.google.com",19302,"INTL")]
wan_ip = os.environ.get("ZORA_WAN_IP", "").strip()
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); sock.settimeout(2.2); sock.bind(("0.0.0.0", 0))
local_port, results = sock.getsockname()[1], []
for host, port, region in servers:
    rec = {"server": f"{host}:{port}", "region": region, "ok": False, "mapped": "", "ip": "", "port": 0, "proxied": False, "error": ""}
    try:
        req = struct.pack("!HHI12s", 0x0001, 0, 0x2112A442, os.urandom(12))
        sock.sendto(req, socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_DGRAM)[0][4])
        data, _ = sock.recvfrom(2048); off = 20
        while len(data) >= 20 and off + 4 <= len(data):
            atype, alen = struct.unpack("!HH", data[off:off+4]); val = data[off+4:off+4+alen]
            if atype in (0x0020, 0x0001) and alen >= 8 and val[1] == 0x01:
                mp = struct.unpack("!H", val[2:4])[0] ^ (0x2112 if atype == 0x0020 else 0)
                mip = socket.inet_ntoa(bytes(b ^ c for b, c in zip(val[4:8], struct.pack("!I", 0x2112A442))) if atype == 0x0020 else val[4:8])
                rec.update(ok=True, mapped=f"{mip}:{mp}", ip=mip, port=mp); break
            off += 4 + ((alen + 3) & ~3)
        if not rec["ok"]: rec["error"] = "no mapped addr"
    except Exception as e: rec["error"] = str(e)[:60]
    results.append(rec)
sock.close()
ok_res = [r for r in results if r["ok"]]
cn_res, intl_res = [r for r in ok_res if r["region"] == "CN"], [r for r in ok_res if r["region"] == "INTL"]
if is_public_ipv4(wan_ip):
    for r in ok_res:
        if r["ip"] and r["ip"] != wan_ip: r["proxied"] = True
else:
    ic = {}
    for r in ok_res:
        if r["ip"]: ic[r["ip"]] = ic.get(r["ip"], 0) + 1
    if ic:
        maj_ip, maj_cnt = max(ic.items(), key=lambda kv: kv[1])
        outliers = [r for r in ok_res if r["ip"] != maj_ip]
        if maj_cnt >= 2 and len(outliers) == 1 and outliers[0]["region"] == "INTL": outliers[0]["proxied"] = True
direct_ok = [r for r in results if r["ok"] and not r.get("proxied")]
direct_cn = [r for r in direct_ok if r["region"] == "CN"]
judge_set = direct_cn if len(direct_cn) >= 2 else (direct_ok if len(direct_ok) >= 2 else None)
if judge_set is not None:
    jp, ji = {r["port"] for r in judge_set}, {r["ip"] for r in judge_set}
    fullcone, ok_flag = (len(jp) == 1 and len(ji) == 1), True
    verdict = "EIM / Fullcone consistent" if fullcone else f"Symmetric / divergent ({len(jp)} direct ports)"
else:
    jp, ji, fullcone, ok_flag, verdict = {r["port"] for r in direct_ok}, {r["ip"] for r in direct_ok}, False, False, "inconclusive"
print(json.dumps({"success": True, "local_port": local_port, "wan_ip": wan_ip, "ok": ok_flag, "fullcone": fullcone, "verdict": verdict,
    "unique_ports": len(jp), "unique_ips": len(ji), "all_unique_ports": len({r["port"] for r in ok_res}), "all_unique_ips": len({r["ip"] for r in ok_res}),
    "cn_ok": len(cn_res), "intl_ok": len(intl_res), "intl_diverged": bool(intl_res and cn_res and ({r["ip"] for r in intl_res} != {r["ip"] for r in cn_res} or {r["port"] for r in intl_res} != {r["port"] for r in cn_res})),
    "ok_count": len(direct_ok), "total_count": len([r for r in results if not r.get("proxied")]), "proxied_count": sum(1 for r in results if r["ok"] and r.get("proxied")), "results": results}))
]=]
	local pid = tostring(nixio.getpid())
	local tmp, out_f = "/tmp/zora-stun." .. pid .. ".py", "/tmp/zora-stun." .. pid .. ".out"
	local f = io.open(tmp, "w"); if not f then return D.err("cannot write stun probe") end
	f:write(py); f:close(); os.remove(out_f)
	os.execute("ZORA_WAN_IP=" .. shq(wan_ip) .. " python3 " .. shq(tmp) .. " > " .. shq(out_f) .. " 2>/dev/null")
	local rf = io.open(out_f, "r")
	local raw = rf and rf:read("*a") or ""
	if rf then rf:close() end
	os.remove(tmp); os.remove(out_f)
	local ok, doc = pcall(jsonc.parse, raw)
	if ok and type(doc) == "table" then
		if doc.success then
			local now = now_ts()
			local res = type(doc.results) == "table" and doc.results or {}
			local ok_cnt, total_cnt, proxied_cnt, cn_cnt, intl_cnt = 0, 0, 0, 0, 0
			for i = 1, #res do
				local r = res[i]
				if type(r) == "table" then
					if r.ok then
						if r.region == "CN" then cn_cnt = cn_cnt + 1 elseif r.region == "INTL" then intl_cnt = intl_cnt + 1 end
					end
					if r.proxied then if r.ok then proxied_cnt = proxied_cnt + 1 end
					else total_cnt = total_cnt + 1; if r.ok then ok_cnt = ok_cnt + 1 end end
				end
			end
			if doc.ok_count == nil then doc.ok_count = ok_cnt end
			if doc.total_count == nil then doc.total_count = total_cnt end
			if doc.proxied_count == nil then doc.proxied_count = proxied_cnt end
			if doc.cn_ok == nil then doc.cn_ok = cn_cnt end
			if doc.intl_ok == nil then doc.intl_ok = intl_cnt end
			doc.ts = now
			save_json(D.STUN_CACHE or P.STUN_CACHE, {
				ts = now, ok = doc.ok == true, fullcone = doc.fullcone == true, verdict = doc.verdict,
				unique_ports = tonumber(doc.unique_ports) or 0, unique_ips = tonumber(doc.unique_ips) or 0,
				ok_count = tonumber(doc.ok_count) or ok_cnt, total_count = tonumber(doc.total_count) or total_cnt,
				proxied_count = tonumber(doc.proxied_count) or proxied_cnt, cn_ok = tonumber(doc.cn_ok) or cn_cnt,
				intl_ok = tonumber(doc.intl_ok) or intl_cnt, intl_diverged = doc.intl_diverged == true, local_port = tonumber(doc.local_port) or 0,
			})
		end
		return doc
	end
	return D.err("stun probe failed")
end

function M.setup(deps) D = deps or {}; clear_daemon_caches() end

return M
