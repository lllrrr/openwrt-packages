-- zora/domains.lua — AdGuard-grade DNS domain blocker (dnsmasq servers-file + addnhosts)
--
-- Dnsmasq 2.93 (OpenWrt 25.12) re-reads --servers-file on SIGHUP without restarting:
--   server=/domain/               -> NXDOMAIN for domain and ALL *.domain subdomains
--   server=/allow.sub.domain/UP   -> allowlist override forwarded to real upstream (e.g. honk 127.0.0.1#5399)
-- Main files are truncated in-place to preserve inode across ujail bind-mounts.

local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"

local M = {}

local D = {}
local MAX_MANUAL_DOMAINS = 5000

-- Scale domain capacity to router RAM so 2 GB boxes hold full AdGuard lists without starving 128 MB devices.
function M.adaptive_max_domains(meminfo_path)
	local kb = nil
	if type(meminfo_path) == "number" then
		kb = meminfo_path
	else
		local p = (type(meminfo_path) == "string" and meminfo_path ~= "") and meminfo_path or "/proc/meminfo"
		local fh = io.open(p, "r")
		if fh then
			for line in fh:lines() do
				local m = line:match("^MemTotal:%s*(%d+)")
				if m then kb = tonumber(m); break end
			end
			fh:close()
		end
	end
	if not kb then return 30000 end
	if kb < 262144 then return 15000 end
	if kb < 524288 then return 30000 end
	if kb < 1048576 then return 60000 end
	return 150000
end

M.MAX_DOMAINS = M.adaptive_max_domains()

local function max_domains()
	return tonumber(D.MAX_DOMAINS) or M.MAX_DOMAINS
end
M.max_domains = max_domains

-- Normalize both compact feed entries (string/number feed id) and legacy/manual table entries.
function M.entry_meta(v)
	local tv = type(v)
	if tv == "table" then return v end
	if tv == "string" or tv == "number" then
		return { source = "feed", feed = tostring(v), since = 0, note = "" }
	end
	return {}
end
local HITS_CACHE_FILE = "/tmp/zora-dnshits-cache.json"
local HITS_CURSOR_FILE = "/tmp/zora-dnshits-cursor.json"
local HITS_CACHE_TTL = 3
local DNSHITS_FLUSH_SEC = 900
local MAX_RECENT_HITS = 300
local MAX_HOUR_DOMAINS = 80
local MAX_HOUR_CLIENTS = 30

local MONTHS = {
	Jan = 1, Feb = 2, Mar = 3, Apr = 4, May = 5, Jun = 6,
	Jul = 7, Aug = 8, Sep = 9, Oct = 10, Nov = 11, Dec = 12,
}

local function shq(v)
	return "'" .. tostring(v or ""):gsub("'", "'\\''") .. "'"
end

function M.setup(deps)
	D = deps or {}
end

local function ok(t)
	t = t or {}
	t.success = true
	t.running = true
	return t
end

local function err(m) return { success = false, error = m } end

local function trim(s) return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", "")) end

local function normalize_domain(name)
	return trim(name):lower():gsub("^%*?%.?", ""):gsub("%.$", "")
end

local function now_ts()
	if D.now_fn then return D.now_fn() end
	return os.time()
end

local function sdir()
	return D.STATE_DIR or (type(D.domain_file) == "string" and D.domain_file:match("^(.+)/[^/]+$")) or "/etc/zora"
end

local function hosts_path()
	return D.hosts or (sdir() .. "/domainblock.hosts")
end

local function servers_path()
	return D.servers_file or (sdir() .. "/domainblock.servers")
end

local function hits_cache_path()
	return D.hits_cache or HITS_CACHE_FILE
end

local function dnshits_path()
	return D.dnshits_file or (sdir() .. "/dnshits.json")
end

local function dnshits_tmp_path()
	return D.dnshits_tmp_file or "/tmp/zora-dnshits.json"
end

local function dnshits_cursor_path()
	return D.dnshits_cursor or HITS_CURSOR_FILE
end

local function feeds_path()
	return D.feeds_file or (sdir() .. "/feeds.json")
end

local function load_feed_names()
	local map = {}
	local f = jsonm.load(feeds_path(), function() return nil end)
	if type(f) == "table" and type(f.feeds) == "table" then
		for _, fd in ipairs(f.feeds) do
			if type(fd) == "table" and fd.id ~= nil then
				map[tostring(fd.id)] = tostring(fd.name or "")
			end
		end
	end
	return map
end

local function parse_logread_ts(line, fallback_ts)
	local mon, day, hh, mm, ss, yr = line:match("^%a+%s+(%a+)%s+(%d+)%s+(%d+):(%d+):(%d+)%s+(%d+)")
	local m = MONTHS[mon]
	if m and day and yr then
		local ok_t, t = pcall(os.time, {
			year = tonumber(yr), month = m, day = tonumber(day),
			hour = tonumber(hh), min = tonumber(mm), sec = tonumber(ss),
		})
		if ok_t and t then return t end
	end
	return fallback_ts
end

local function resolve_block_attr(d, ldom, feed_names, sf_ok, skipped_parent)
	local rule
	if not sf_ok then
		-- Exact addnhosts mode only blocks exact entries in d.names
		if d.names[ldom] == nil then return nil end
		rule = ldom
	else
		rule = M.match_suffix(d.names, ldom)
		if not rule then return nil end
		if skipped_parent and skipped_parent[rule] then return nil end
	end
	local meta = M.entry_meta(d.names[rule])
	local source = meta.source or "manual"
	local feed_id = (meta.feed ~= nil) and tostring(meta.feed) or ""
	local feed_name = (feed_id ~= "" and feed_names and feed_names[feed_id]) or ""
	local note = (type(meta.note) == "string") and meta.note or ""
	local blocked_by
	if source == "feed" then
		if feed_name ~= "" then
			blocked_by = feed_name
		elseif note ~= "" then
			blocked_by = (note:gsub("^feed:%s*", ""))
		else
			blocked_by = feed_id ~= "" and ("Feed #" .. feed_id) or "feed"
		end
	else
		blocked_by = note ~= "" and ("manual: " .. note) or "manual"
	end
	local mode = sf_ok and "suffix" or "hosts"
	return {
		rule = rule,
		source = source,
		feed = feed_id,
		feed_name = feed_name,
		blocked_by = blocked_by,
		mode = mode,
	}
end

local function trim_count_map(tbl, cap)
	local n = 0
	for _ in pairs(tbl) do n = n + 1 end
	if n <= cap then return end
	local arr = {}
	for k, v in pairs(tbl) do arr[#arr + 1] = { k = k, v = tonumber(v) or 0 } end
	table.sort(arr, function(a, b) return a.v > b.v end)
	for i = cap + 1, #arr do tbl[arr[i].k] = nil end
end

local function prune_dnshits_store(st, now, days)
	if type(st) ~= "table" then return false end
	st.hours = type(st.hours) == "table" and st.hours or {}
	st.recent = type(st.recent) == "table" and st.recent or {}
	local keep_days = tonumber(days) or 30
	if keep_days < 1 then keep_days = 1 end
	local min_hr = math.floor((now - keep_days * 86400) / 3600)
	local changed = false
	for hk in pairs(st.hours) do
		local hn = tonumber(hk)
		if not hn or hn < min_hr then
			st.hours[hk] = nil
			changed = true
		end
	end
	if #st.recent > MAX_RECENT_HITS then
		local keep = {}
		for i = 1, MAX_RECENT_HITS do keep[i] = st.recent[i] end
		st.recent = keep
		changed = true
	end
	return changed
end

local function load_dnshits_store()
	local st = jsonm.load(dnshits_tmp_path(), function() return nil end)
	if type(st) ~= "table" then
		st = jsonm.load(dnshits_path(), function()
			return { updated_at = 0, hours = {}, recent = {}, last_flush = 0, dirty = false }
		end)
	end
	st.hours = type(st.hours) == "table" and st.hours or {}
	st.recent = type(st.recent) == "table" and st.recent or {}
	st.last_flush = tonumber(st.last_flush) or 0
	st.dirty = (st.dirty == true)
	return st
end

local function with_lock(fn)
	local p = D.domain_file or (sdir() .. "/domains.json")
	local lk = jsonm.lock(p, 3)
	if not lk then return err("busy, retry") end
	local ok_r, r1, r2 = pcall(fn)
	jsonm.unlock(lk)
	if not ok_r then return err(tostring(r1)) end
	return r1, r2
end
M.with_lock = with_lock

-- ---------- 状态 ----------
function M.load()
	local d = D.load_json_map(D.domain_file, function()
		return { enabled = true, paused_until = 0, names = {}, allow = {} }
	end)
	d.names = type(d.names) == "table" and d.names or {}
	d.allow = type(d.allow) == "table" and d.allow or {}
	if d.enabled == nil then d.enabled = true end
	d.paused_until = tonumber(d.paused_until) or 0
	return d
end

function M.save(d)
	return D.save_json_map(D.domain_file, d)
end

-- 只接受主机名。带路径、通配符或纯数字末段的都拒掉,
-- 免得把正文和版本号写进名单。
function M.is_token(tok)
	if type(tok) ~= "string" then return false end
	if #tok < 4 or #tok > 253 then return false end
	if not tok:match("^[%w][%w%.%-]*$") then return false end
	if not tok:find(".", 1, true) then return false end
	if tok:match("^[%d%.]+$") then return false end
	local tld = tok:match("%.([%a]+)$")
	if not tld or #tld < 2 or #tld > 24 then return false end
	if tok:match("%.lan$") or tok:match("%.local$") or tok:match("%.arpa$")
		or tok:match("%.localhost$") then return false end
	return true
end

-- Check exact match or any parent domain against a lookup set (hierarchical allow/block).
function M.match_suffix(map, domain)
	if type(map) ~= "table" or type(domain) ~= "string" or domain == "" then return nil end
	local cur = domain:lower()
	while cur and cur ~= "" do
		if map[cur] ~= nil then return cur end
		local dot = cur:find(".", 1, true)
		if not dot then break end
		cur = cur:sub(dot + 1)
	end
	return nil
end

local function is_active(d, now)
	if not d.enabled then return false end
	local pu = tonumber(d.paused_until) or 0
	if pu > 0 and (now or now_ts()) < pu then return false end
	return true
end

local function chmod644(p)
	-- rpcd 的 umask 很严,dnsmasq 以非特权身份跑,读不到权限过紧的文件
	local okm, r = pcall(fs.chmod, p, "644")
	if not okm or not r then
		os.execute("chmod 644 " .. shq(p) .. " >/dev/null 2>&1")
	end
end

local function get_dnsmasq_upstream()
	if D.upstream ~= nil then return D.upstream end
	local raw = trim(sys.exec("uci -q get dhcp.@dnsmasq[0].server 2>/dev/null") or "")
	if raw ~= "" then
		for tok in raw:gmatch("[^%s]+") do
			-- Pick first plain upstream IP or IP#port (skip /domain/ rules)
			if not tok:find("/", 1, true) and tok ~= "" then
				return tok
			end
		end
	end
	-- OpenWrt default upstreams live in resolv.conf.auto when UCI server is empty
	local rfiles = D.resolv_files or { "/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto" }
	for _, rf in ipairs(rfiles) do
		local fh = io.open(rf, "r")
		if fh then
			for line in fh:lines() do
				local ns = line:match("^%s*nameserver%s+([%x:%.]+)")
				if ns and ns ~= "" then
					fh:close()
					return ns
				end
			end
			fh:close()
		end
	end
	return ""
end

local function serversfile_state()
	local sf = servers_path()
	local cur = trim(sys.exec("uci -q get dhcp.@dnsmasq[0].serversfile 2>/dev/null") or "")
	if cur == sf then return true, "" end
	if cur ~= "" then return false, cur end
	return false, ""
end

local function is_serversfile_ok()
	if D.serversfile_ok ~= nil then return D.serversfile_ok == true end
	local sf_ok = serversfile_state()
	return sf_ok == true
end

-- Return set of blocked parent domains skipped by write_servers when a child is allowlisted
-- and no real upstream is available to emit an allowlist override.
local function compute_skipped_parents(d, upstream)
	local skipped = {}
	if upstream ~= "" then return skipped end
	local allow = type(d.allow) == "table" and d.allow or {}
	local has_child_allow = {}
	for al in pairs(allow) do
		local cur = al
		while true do
			local dot = cur:find(".", 1, true)
			if not dot then break end
			cur = cur:sub(dot + 1)
			if cur ~= "" then has_child_allow[cur] = true end
		end
	end
	for name in pairs(d.names or {}) do
		if not M.match_suffix(allow, name) and has_child_allow[name] then
			skipped[name] = true
		end
	end
	return skipped
end

local function write_hosts(f, d, now)
	if not is_active(d, now) then
		f:write("# generated by zora - disabled or paused\n")
		return
	end
	f:write("# generated by zora - edits are lost on the next refresh\n")
	local allow = type(d.allow) == "table" and d.allow or {}
	for name in pairs(d.names) do
		if not M.match_suffix(allow, name) then
			f:write("0.0.0.0 ", name, "\n")
			f:write(":: ", name, "\n")
		end
	end
end

-- Build dnsmasq --servers-file content for true AdGuard-grade suffix blocking.
-- Supports allowlist overrides on subdomains when an upstream server is known (e.g. honk 127.0.0.1#5399).
local function write_servers(f, d, now)
	if not is_active(d, now) then
		if f then f:write("# generated by zora - disabled or paused\n") end
		return 0, 0
	end
	if f then f:write("# generated by zora - edits are lost on the next refresh\n") end
	local allow = type(d.allow) == "table" and d.allow or {}
	local upstream = get_dnsmasq_upstream()
	local skipped_map = compute_skipped_parents(d, upstream)

	local blocked_cnt, skipped_parent = 0, 0
	local keys = {}
	for name in pairs(d.names) do keys[#keys + 1] = name end
	table.sort(keys)
	for _, name in ipairs(keys) do
		if not M.match_suffix(allow, name) then
			-- If a subdomain is allowlisted and we don't have a real upstream to emit an override,
			-- skip blocking the parent suffix so we never break the allowlisted subdomain.
			if skipped_map[name] then
				skipped_parent = skipped_parent + 1
			else
				if f then f:write("server=/", name, "/\n") end
				blocked_cnt = blocked_cnt + 1
			end
		end
	end
	if f and upstream ~= "" then
		local akeys = {}
		for al in pairs(allow) do akeys[#akeys + 1] = al end
		table.sort(akeys)
		for _, al in ipairs(akeys) do
			if M.match_suffix(d.names, al) then
				f:write("server=/", al, "/", upstream, "\n")
			end
		end
	end
	return blocked_cnt, skipped_parent
end

function M.render_hosts()
	local path = hosts_path()
	local d = M.load()
	local now = now_ts()
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	if feat and feat.adblock == false then
		d = { enabled = false, paused_until = 0, names = {}, allow = {} }
	end

	local ok_main = false
	local f = io.open(path, "w")
	if f then
		write_hosts(f, d, now)
		if f:close() ~= false then
			chmod644(path)
			ok_main = true
		end
	end

	local ok_live = false
	local live_dir = D.live_hosts_dir
	if live_dir == nil then live_dir = "/tmp/hosts" end
	if live_dir ~= "" and fs.stat(live_dir, "type") == "dir" then
		local live_path = live_dir .. "/zora-domainblock.hosts"
		local live_tmp = live_dir .. "/.zora-domainblock." .. tostring(nixio.getpid()) .. ".tmp"
		local lf = io.open(live_tmp, "w")
		if lf then
			write_hosts(lf, d, now)
			if lf:close() ~= false then
				chmod644(live_tmp)
				if os.rename(live_tmp, live_path) then
					ok_live = true
				else
					os.remove(live_tmp)
				end
			else
				os.remove(live_tmp)
			end
		end
	end

	-- Also keep servers-file synced (inode-preserving truncate for ujail bind-mount)
	local sf = servers_path()
	local sf_f = io.open(sf, "w")
	if sf_f then
		write_servers(sf_f, d, now)
		if sf_f:close() ~= false then
			chmod644(sf)
		end
	end

	return ok_main or ok_live
end

-- dnsmasq 只有在 addnhosts/serversfile 里登记后才会读这些文件;只补一次,不是每次刷新
function M.ensure_entry()
	local path = hosts_path()
	local sf = servers_path()
	local changed = false
	local listed = false
	local conflict = ""
	local fh = io.popen("uci -q get dhcp.@dnsmasq[0].addnhosts 2>/dev/null", "r")
	if fh then
		for line in fh:lines() do
			if line:find(path, 1, true) then listed = true end
		end
		fh:close()
	end
	if not listed then
		if sys.call(string.format("uci add_list dhcp.@dnsmasq[0].addnhosts=%s", shq(path))) == 0 then
			changed = true
		end
	end
	local cur_sf = trim(sys.exec("uci -q get dhcp.@dnsmasq[0].serversfile 2>/dev/null") or "")
	if cur_sf == "" then
		if sys.call(string.format("uci set dhcp.@dnsmasq[0].serversfile=%s", shq(sf))) == 0 then
			changed = true
		end
	elseif cur_sf ~= sf then
		conflict = cur_sf
	end
	if changed then
		if sys.call("uci commit dhcp") ~= 0 then
			changed = false
		end
	end
	return changed, conflict
end

-- 只写文件并 HUP。写 uci 条目属于启动期基础设施,放在 ensure() 里。
function M.apply()
	M.render_hosts()
	sys.call("kill -HUP $(pidof dnsmasq) 2>/dev/null")
	os.remove(hits_cache_path())
end

-- 启动路径专用:确保登记,缺了就重启一次 dnsmasq(HUP 读不到新 uci 条目)
function M.ensure()
	M.render_hosts()
	local changed, conflict = M.ensure_entry()
	if changed then
		sys.call("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
		return ok({ restarted = true, serversfile_conflict = conflict })
	end
	sys.call("kill -HUP $(pidof dnsmasq) 2>/dev/null")
	return ok({ restarted = false, serversfile_conflict = conflict })
end

-- Called from periodic tick: auto-resume once paused_until expires (zero flash churn otherwise)
function M.check_resume(now)
	local res = with_lock(function()
		local d = M.load()
		local pu = tonumber(d.paused_until) or 0
		if pu > 0 and (now or now_ts()) >= pu then
			d.paused_until = 0
			M.save(d)
			M.apply()
			return true
		end
		return false
	end)
	return res == true
end

local function dns_logging()
	return (trim(sys.exec("uci -q get dhcp.@dnsmasq[0].logqueries 2>/dev/null") or "") == "1")
end

-- Detect whether dnsmasq sits in front of honk/upstream or is bypassed by OpenClash DNS hijack.
function M.dns_topology()
	local upstream = get_dnsmasq_upstream()
	local sf_ok, sf_conflict = serversfile_state()
	local oc_en = trim(sys.exec("uci -q get openclash.config.enable 2>/dev/null") or "")
	local oc_hijack = trim(sys.exec("uci -q get openclash.config.dns_hijack 2>/dev/null") or "")
	local hijack_mode = "none"
	local note = ""
	if oc_en == "1" and oc_hijack ~= "" and oc_hijack ~= "0" then
		hijack_mode = "openclash_hijack"
		note = "OpenClash DNS hijack detected; disable redirect or forward via dnsmasq"
	elseif upstream:find("#5399", 1, true) then
		hijack_mode = "honk_behind_dnsmasq"
		note = "dnsmasq intercepts first, then forwards allowed queries to honk (:5399)"
	elseif upstream ~= "" then
		hijack_mode = "dnsmasq_upstream"
		note = "dnsmasq intercepts first, then forwards allowed queries to " .. upstream
	else
		hijack_mode = "dnsmasq_direct"
		note = "dnsmasq handles DNS directly"
	end
	if sf_conflict ~= "" then
		note = note .. "; serversfile conflict: " .. sf_conflict
	end
	return {
		mode = hijack_mode,
		upstream = upstream,
		hijacked = (hijack_mode == "openclash_hijack"),
		serversfile_registered = sf_ok,
		serversfile_conflict = sf_conflict,
		rule_mode = sf_ok and "suffix" or "exact",
		note = note,
	}
end

function M.adguard_status()
	local d = M.load()
	local now = now_ts()
	local cnt, allow_cnt, manual_cnt, feed_cnt = 0, 0, 0, 0
	for _, raw in pairs(d.names) do
		cnt = cnt + 1
		local meta = M.entry_meta(raw)
		if meta.source == "feed" then
			feed_cnt = feed_cnt + 1
		else
			manual_cnt = manual_cnt + 1
		end
	end
	for _ in pairs(d.allow) do allow_cnt = allow_cnt + 1 end
	local pu = tonumber(d.paused_until) or 0
	local paused = (pu > 0 and pu > now)
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	local feat_on = (not feat) or (feat.adblock ~= false)
	local active = is_active(d, now) and feat_on
	local skipped_parent = 0
	if active then
		local _, sp = write_servers(nil, d, now)
		skipped_parent = sp
	end
	local topo = M.dns_topology()
	return ok({
		enabled = d.enabled,
		feature_enabled = feat_on,
		active = active,
		paused = paused,
		paused_until = paused and pu or 0,
		count = cnt,
		manual_count = manual_cnt,
		feed_count = feed_cnt,
		allow_count = allow_cnt,
		skipped_parent = skipped_parent,
		serversfile_conflict = topo.serversfile_conflict,
		upstream_available = (topo.upstream ~= ""),
		max_domains = max_domains(),
		log_enabled = dns_logging(),
		topology = topo,
	})
end

-- ---------- Persistent Hit History & Rule Attribution ----------
function M.collect_hits(now)
	now = tonumber(now) or now_ts()
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	if feat and (feat.adblock == false or feat.dns_radar == false) then return 0 end
	local d = M.load()
	if not is_active(d, now) or not dns_logging() then return 0 end

	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 2)
	if not lk then return 0 end
	local ok_c, added = pcall(function()
		local cur = jsonm.load(dnshits_cursor_path(), function() return {} end)
		local last_line = type(cur.last_line) == "string" and cur.last_line or ""
		local cur_ts = tonumber(cur.ts) or 0

		local lines = {}
		if type(D.fetch_dns_log_lines) == "function" then
			lines = D.fetch_dns_log_lines() or {}
		else
			-- rpcd worker io.popen on large logread can hang; use PID tmpfile
			local tmp = "/tmp/zora-dnshits." .. tostring(nixio.getpid()) .. ".log"
			sys.call("logread 2>/dev/null | grep -F 'query[' | tail -n 4000 > " .. shq(tmp) .. " 2>/dev/null")
			local fh = io.open(tmp, "r")
			if fh then
				for line in fh:lines() do lines[#lines + 1] = line end
				fh:close()
			end
			os.remove(tmp)
		end

		local start_idx = 1
		local found_last = false
		if last_line ~= "" then
			for i = #lines, 1, -1 do
				if lines[i]:sub(1, 160) == last_line then
					start_idx = i + 1
					found_last = true
					break
				end
			end
		end
		local cursor_evicted = (last_line ~= "" and not found_last)

		local feed_names = load_feed_names()
		local sf_ok = is_serversfile_ok()
		local skipped_parent = sf_ok and compute_skipped_parents(d, get_dnsmasq_upstream()) or nil
		local st = load_dnshits_store()
		local n_added = 0
		local max_seen_ts = 0
		local newest_recent = {}
		local newest_line = #lines > 0 and lines[#lines]:sub(1, 160) or last_line

		for i = start_idx, #lines do
			local line = lines[i]
			local ts_val = parse_logread_ts(line, 0)
			if ts_val > max_seen_ts then max_seen_ts = ts_val end
			-- When high log volume evicts last_line past the 4000-line tail, skip already-counted timestamps
			if not (cursor_evicted and cur_ts > 0 and ts_val > 0 and ts_val <= cur_ts) then
				local dom, ip = line:match("query%[%w+%]%s+(%S+)%s+from%s+([%x:%.]+)")
				if dom and ip then
					local ldom = dom:lower():gsub("%.$", "")
					if not M.match_suffix(d.allow, ldom) then
						local attr = resolve_block_attr(d, ldom, feed_names, sf_ok, skipped_parent)
						if attr then
							local ts = (ts_val > 0) and ts_val or now
							local hk = tostring(math.floor(ts / 3600))
							local hb = st.hours[hk]
							if type(hb) ~= "table" then
								hb = { total = 0, d = {}, c = {} }
								st.hours[hk] = hb
							end
							hb.total = (tonumber(hb.total) or 0) + 1
							hb.d = type(hb.d) == "table" and hb.d or {}
							hb.c = type(hb.c) == "table" and hb.c or {}
							hb.d[ldom] = (tonumber(hb.d[ldom]) or 0) + 1
							hb.c[ip] = (tonumber(hb.c[ip]) or 0) + 1
							newest_recent[#newest_recent + 1] = {
								ts = ts,
								domain = ldom,
								ip = ip,
								rule = attr.rule,
								source = attr.source,
								feed = attr.feed,
								feed_name = attr.feed_name,
								blocked_by = attr.blocked_by,
								mode = attr.mode,
							}
							n_added = n_added + 1
						end
					end
				end
			end
		end

		local pol = jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
		local pruned = prune_dnshits_store(st, now, pol.dnshits_days)

		if n_added > 0 then
			-- Merge newest_recent in reverse (newest first) ahead of previous recent entries
			local merged = {}
			for i = #newest_recent, 1, -1 do
				merged[#merged + 1] = newest_recent[i]
				if #merged >= MAX_RECENT_HITS then break end
			end
			if #merged < MAX_RECENT_HITS then
				for i = 1, #st.recent do
					merged[#merged + 1] = st.recent[i]
					if #merged >= MAX_RECENT_HITS then break end
				end
			end
			st.recent = merged
			-- Bound per-hour map growth so long retention stays compact on flash
			for _, hb in pairs(st.hours) do
				if type(hb.d) == "table" then trim_count_map(hb.d, MAX_HOUR_DOMAINS) end
				if type(hb.c) == "table" then trim_count_map(hb.c, MAX_HOUR_CLIENTS) end
			end
			st.dirty = true
			st.updated = now
			st.updated_at = now
			jsonm.save(dnshits_tmp_path(), st)
		elseif pruned then
			st.dirty = true
			st.updated = now
			st.updated_at = now
			jsonm.save(dnshits_tmp_path(), st)
		end

		if newest_line ~= last_line then
			local next_ts = (max_seen_ts > 0) and math.max(cur_ts, max_seen_ts) or math.max(cur_ts, now)
			jsonm.save(dnshits_cursor_path(), { last_line = newest_line, ts = next_ts })
		end
		return n_added
	end)
	jsonm.unlock(lk)
	return ok_c and added or 0
end

function M.flush_hits(now, force)
	now = tonumber(now) or now_ts()
	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	if not lk then return { ok = false, flushed = false, error = "busy" } end
	local ok_f, res = pcall(function()
		local st = load_dnshits_store()
		if not force and not st.dirty then
			return { ok = true, flushed = false, reason = "clean" }
		end
		if not force and (now - (tonumber(st.last_flush) or 0)) < DNSHITS_FLUSH_SEC then
			return { ok = true, flushed = false, reason = "cooldown" }
		end
		st.dirty = false
		st.last_flush = now
		st.updated = now
		st.updated_at = now
		if not jsonm.save(p_dnshits, st) then
			return { ok = false, flushed = false, error = "save failed" }
		end
		jsonm.save(dnshits_tmp_path(), st)
		return { ok = true, flushed = true, last_flush = now }
	end)
	jsonm.unlock(lk)
	if not ok_f then return { ok = false, flushed = false, error = tostring(res) } end
	return res
end

function M.apply_storage_policy()
	local now = now_ts()
	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	if not lk then return false end
	local ok_p, res = pcall(function()
		local st = load_dnshits_store()
		local pol = jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
		if prune_dnshits_store(st, now, pol.dnshits_days) then
			st.dirty = false
			st.last_flush = now
			st.updated = now
			st.updated_at = now
			local ok_flash = jsonm.save(p_dnshits, st)
			jsonm.save(dnshits_tmp_path(), st)
			return ok_flash
		end
		return true
	end)
	jsonm.unlock(lk)
	os.remove(hits_cache_path())
	return ok_p and res ~= false
end

function M.clear_hits()
	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	os.remove(dnshits_tmp_path())
	os.remove(p_dnshits)
	os.remove(dnshits_cursor_path())
	os.remove(hits_cache_path())
	if lk then jsonm.unlock(lk) end
	return true
end

local function normalize_hits_range(rng)
	local r = tostring(rng or "24h"):lower()
	if r == "1h" or r == "24h" or r == "7d" or r == "30d" or r == "all" then
		return r
	end
	return "24h"
end

function M.hits(limit, range, opts)
	limit = tonumber(limit) or 50
	range = normalize_hits_range(range)
	local skip_collect = (type(opts) == "table" and opts.skip_collect == true)
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	if feat and (feat.adblock == false or feat.dns_radar == false) then
		return { success = true, running = true, enabled = false, feature_enabled = false, range = range, hits = {}, top_domains = {}, top_clients = {}, series = {}, count = 0 }
	end
	local d = M.load()
	local now = now_ts()
	local log_on = dns_logging()
	local pol = jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
	if not is_active(d, now) then
		return { success = true, running = true, enabled = log_on, feature_enabled = true, paused = (d.paused_until > now), range = range, hits = {}, top_domains = {}, top_clients = {}, series = {}, count = 0, retention_days = pol.dnshits_days }
	end
	if not log_on then
		return { success = true, running = true, enabled = false, feature_enabled = true, range = range, hits = {}, top_domains = {}, top_clients = {}, series = {}, count = 0, retention_days = pol.dnshits_days }
	end

	local fresh_cache = false
	if not skip_collect then
		-- Refresh hot store at most once per HITS_CACHE_TTL seconds
		local cfile = hits_cache_path()
		local c = jsonm.load(cfile, function() return nil end)
		fresh_cache = (type(c) == "table" and c.ts and (now - (tonumber(c.ts) or 0)) < HITS_CACHE_TTL)
		if not fresh_cache then
			M.collect_hits(now)
			jsonm.save(cfile, { ts = now })
		end
	end

	local st = load_dnshits_store()
	local feed_names = load_feed_names()
	local sf_ok = is_serversfile_ok()
	local skipped_parent = sf_ok and compute_skipped_parents(d, get_dnsmasq_upstream()) or nil

	local cur_hr = math.floor(now / 3600)
	local persisted_hours = 0
	local hr_min_seen = nil
	for hk in pairs(st.hours) do
		persisted_hours = persisted_hours + 1
		local hn = tonumber(hk)
		if hn and (not hr_min_seen or hn < hr_min_seen) then hr_min_seen = hn end
	end

	-- Compute exact bucket grid first so cutoff/min_hr match series[1] and sum(series) == count
	local bsz = 300
	local b0 = 0
	local bucket_hours = 1
	local num_buckets = 24
	local start_hr = cur_hr - 23
	local min_hr = 0
	local cutoff = 0

	if range == "1h" then
		b0 = math.floor(now / bsz) * bsz - 11 * bsz
		cutoff = b0
	else
		if range == "24h" then
			bucket_hours = 1
			num_buckets = 24
			start_hr = cur_hr - 23
		elseif range == "7d" then
			bucket_hours = 12
			num_buckets = 14
			start_hr = cur_hr - (num_buckets * bucket_hours) + 1
		elseif range == "30d" then
			bucket_hours = 24
			num_buckets = 30
			start_hr = cur_hr - (num_buckets * bucket_hours) + 1
		elseif range == "all" then
			local span_h = hr_min_seen and math.max(24, cur_hr - hr_min_seen + 1) or 24
			bucket_hours = (span_h > 60 * 24) and math.ceil(span_h / 60) or 24
			num_buckets = math.min(60, math.max(1, math.ceil(span_h / bucket_hours)))
			start_hr = cur_hr - (num_buckets * bucket_hours) + 1
		end
		min_hr = start_hr
		cutoff = start_hr * 3600
	end

	local total_cnt = 0
	local dom_counts, cli_counts = {}, {}
	local filtered_recent = {}
	local last_ts_by_dom = {}

	for _, rec in ipairs(st.recent) do
		local rts = tonumber(rec.ts) or 0
		if rts >= cutoff then
			if #filtered_recent < limit then
				-- Backfill feed name dynamically if feed was renamed
				local item = {
					ts = rts,
					domain = rec.domain,
					ip = rec.ip,
					rule = rec.rule or rec.domain,
					source = rec.source or "manual",
					feed = rec.feed or "",
					feed_name = rec.feed_name or "",
					blocked_by = rec.blocked_by or "manual",
					mode = rec.mode or "suffix",
				}
				if item.source == "feed" and item.feed ~= "" and feed_names[item.feed] and feed_names[item.feed] ~= "" then
					item.feed_name = feed_names[item.feed]
					item.blocked_by = feed_names[item.feed]
				end
				filtered_recent[#filtered_recent + 1] = item
			end
			if rec.domain and (not last_ts_by_dom[rec.domain] or rts > last_ts_by_dom[rec.domain]) then
				last_ts_by_dom[rec.domain] = rts
			end
		end
	end

	local series = {}
	if range == "1h" then
		-- Fine 5-minute buckets [b0, b0 + 3600) aligned with cutoff = b0
		local bmap = {}
		for _, rec in ipairs(st.recent) do
			local rts = tonumber(rec.ts) or 0
			if rts >= cutoff then
				local bi = math.floor((rts - b0) / bsz)
				if bi < 0 then bi = 0 elseif bi > 11 then bi = 11 end
				bmap[bi] = (bmap[bi] or 0) + 1
				total_cnt = total_cnt + 1
				if rec.domain then dom_counts[rec.domain] = (dom_counts[rec.domain] or 0) + 1 end
				if rec.ip then cli_counts[rec.ip] = (cli_counts[rec.ip] or 0) + 1 end
			end
		end
		-- If recent ring overflowed (>300 hits/hr), fold missing current-hour delta into its bucket
		local cur_hb = st.hours[tostring(cur_hr)]
		local cur_tot = (type(cur_hb) == "table") and (tonumber(cur_hb.total) or 0) or 0
		if #st.recent >= MAX_RECENT_HITS and cur_tot > total_cnt then
			local overflow = cur_tot - total_cnt
			local obi = math.floor((cur_hr * 3600 - b0) / bsz)
			if obi < 0 then obi = 0 elseif obi > 11 then obi = 11 end
			bmap[obi] = (bmap[obi] or 0) + overflow
			total_cnt = cur_tot
		end
		for bi = 0, 11 do
			series[#series + 1] = { ts = b0 + bi * bsz, count = bmap[bi] or 0 }
		end
	else
		local bmap = {}
		for hk, hb in pairs(st.hours) do
			local hn = tonumber(hk)
			if hn and hn >= min_hr and hn <= cur_hr and type(hb) == "table" then
				local ht = tonumber(hb.total) or 0
				total_cnt = total_cnt + ht
				local bi = math.floor((hn - start_hr) / bucket_hours)
				if bi >= 0 and bi < num_buckets then
					bmap[bi] = (bmap[bi] or 0) + ht
				end
				if type(hb.d) == "table" then
					for dm, cnt in pairs(hb.d) do
						dom_counts[dm] = (dom_counts[dm] or 0) + (tonumber(cnt) or 0)
					end
				end
				if type(hb.c) == "table" then
					for ip, cnt in pairs(hb.c) do
						cli_counts[ip] = (cli_counts[ip] or 0) + (tonumber(cnt) or 0)
					end
				end
			end
		end
		for bi = 0, num_buckets - 1 do
			series[#series + 1] = { ts = (start_hr + bi * bucket_hours) * 3600, count = bmap[bi] or 0 }
		end
	end

	local top_domains = {}
	for dm, cnt in pairs(dom_counts) do
		local attr = resolve_block_attr(d, dm, feed_names, sf_ok, skipped_parent)
		top_domains[#top_domains + 1] = {
			domain = dm,
			count = cnt,
			rule = attr and attr.rule or dm,
			source = attr and attr.source or "removed",
			feed = attr and attr.feed or "",
			feed_name = attr and attr.feed_name or "",
			blocked_by = attr and attr.blocked_by or "removed",
			mode = attr and attr.mode or "suffix",
			last_ts = last_ts_by_dom[dm] or 0,
		}
	end
	table.sort(top_domains, function(a, b)
		if a.count ~= b.count then return a.count > b.count end
		return (a.last_ts or 0) > (b.last_ts or 0)
	end)
	local out_doms = {}
	for i = 1, math.min(20, #top_domains) do out_doms[i] = top_domains[i] end

	local top_clients = {}
	for ip, cnt in pairs(cli_counts) do
		top_clients[#top_clients + 1] = { ip = ip, count = cnt }
	end
	table.sort(top_clients, function(a, b) return a.count > b.count end)
	local out_cli = {}
	for i = 1, math.min(10, #top_clients) do out_cli[i] = top_clients[i] end

	return {
		success = true,
		running = true,
		enabled = true,
		feature_enabled = true,
		range = range,
		hits = filtered_recent,
		top_domains = out_doms,
		top_clients = out_cli,
		series = series,
		count = total_cnt,
		persisted_hours = persisted_hours,
		retention_days = pol.dnshits_days,
		cached = fresh_cache,
	}
end

function M.togglelog(on_)
	local on = (on_ ~= false and on_ ~= "0" and on_ ~= "false")
	sys.call(string.format("uci set dhcp.@dnsmasq[0].logqueries=%s; uci commit dhcp",
		on and "1" or "0"))
	sys.call("/etc/init.d/dnsmasq reload >/dev/null 2>&1")
	os.remove(hits_cache_path())
	return ok({ enabled = on })
end

function M.list(q, limit)
	local d = M.load()
	local now = now_ts()
	local query = trim(q):lower()
	local lim = tonumber(limit) or 500
	if lim < 1 then lim = 500 elseif lim > 2000 then lim = 2000 end
	local total = 0
	local matched_cnt = 0

	local function build_row(name, m)
		local is_allowed = M.match_suffix(d.allow, name) ~= nil
		return {
			domain = name, since = m.since, note = m.note,
			source = m.source or "manual", feed = m.feed,
			allowed = is_allowed,
			shadowed = is_allowed,
		}
	end

	local out = {}
	if query == "" then
		local man_rows, feed_rows = {}, {}
		for name, raw in pairs(d.names) do
			total = total + 1
			matched_cnt = matched_cnt + 1
			local m = M.entry_meta(raw)
			if (m.source or "manual") ~= "feed" then
				man_rows[#man_rows + 1] = build_row(name, m)
			elseif #feed_rows < lim then
				feed_rows[#feed_rows + 1] = build_row(name, m)
			end
		end
		table.sort(man_rows, function(a, b) return (a.since or 0) > (b.since or 0) end)
		table.sort(feed_rows, function(a, b) return (a.since or 0) > (b.since or 0) end)
		for i = 1, #man_rows do
			if #out >= lim then break end
			out[#out + 1] = man_rows[i]
		end
		for i = 1, #feed_rows do
			if #out >= lim then break end
			out[#out + 1] = feed_rows[i]
		end
	else
		local dot_q = "." .. query
		local r0, r1_man, r1_feed, r2_man, r2_feed = {}, {}, {}, {}, {}
		for name, raw in pairs(d.names) do
			total = total + 1
			local ld = name:lower()
			if ld:find(query, 1, true) then
				matched_cnt = matched_cnt + 1
				local rk = 2
				if ld == query then rk = 0
				elseif #ld > #dot_q and ld:sub(-#dot_q) == dot_q then rk = 1 end
				local m = M.entry_meta(raw)
				local is_feed = (m.source == "feed")
				if rk == 0 then
					r0[#r0 + 1] = build_row(name, m)
				elseif rk == 1 then
					if not is_feed then
						r1_man[#r1_man + 1] = build_row(name, m)
					elseif #r1_feed < lim then
						r1_feed[#r1_feed + 1] = build_row(name, m)
					end
				else
					if not is_feed then
						r2_man[#r2_man + 1] = build_row(name, m)
					elseif #r2_feed < lim then
						r2_feed[#r2_feed + 1] = build_row(name, m)
					end
				end
			end
		end
		local by_since = function(a, b) return (a.since or 0) > (b.since or 0) end
		table.sort(r1_man, by_since)
		table.sort(r1_feed, by_since)
		table.sort(r2_man, by_since)
		table.sort(r2_feed, by_since)
		for _, bucket in ipairs({ r0, r1_man, r1_feed, r2_man, r2_feed }) do
			for i = 1, #bucket do
				if #out >= lim then break end
				out[#out + 1] = bucket[i]
			end
			if #out >= lim then break end
		end
	end

	local allow_list = {}
	for name, meta in pairs(d.allow) do
		local m = type(meta) == "table" and meta or {}
		allow_list[#allow_list + 1] = { name = name, since = m.since, note = m.note }
	end
	table.sort(allow_list, function(a, b) return (a.since or 0) > (b.since or 0) end)

	local pu = tonumber(d.paused_until) or 0
	return {
		success = true, running = true, enabled = d.enabled,
		paused = (pu > 0 and pu > now),
		paused_until = (pu > 0 and pu > now) and pu or 0,
		count = total, matched = matched_cnt, domains = out, items = out,
		allow = allow_list, allow_count = #allow_list,
		max_domains = max_domains(),
		file = hosts_path(),
		servers_file = servers_path(),
	}
end

function M.add(name, note)
	local norm = normalize_domain(name)
	if not M.is_token(norm) then return err("not a domain") end
	return with_lock(function()
		local d = M.load()
		local cleared_allow = d.allow[norm] ~= nil
		if cleared_allow then d.allow[norm] = nil end
		if d.names[norm] ~= nil then
			if cleared_allow then
				M.save(d)
				M.apply()
			end
			return ok({ domain = norm, duplicate = true })
		end
		-- Manual headroom: feeds filling max_domains() must never lock out manual rules.
		local manual_cnt = 0
		for _, raw in pairs(d.names) do
			local m = M.entry_meta(raw)
			if (m.source or "manual") ~= "feed" then
				manual_cnt = manual_cnt + 1
			end
		end
		if manual_cnt >= MAX_MANUAL_DOMAINS then return err("domain list is full") end
		local clean_note = (type(note) == "string" and trim(note) ~= "") and trim(note) or nil
		d.names[norm] = { since = now_ts(), source = "manual", note = clean_note }
		M.save(d)
		M.apply()
		return ok({ domain = norm })
	end)
end

function M.del(name)
	local norm = normalize_domain(name)
	return with_lock(function()
		local d = M.load()
		if d.names[norm] == nil then return err("not in the list") end
		d.names[norm] = nil
		M.save(d)
		M.apply()
		return ok({})
	end)
end

-- Keep feed-sourced entries shadowed in d.names so allow_del restores blocking immediately.
function M.allow_add(name, note)
	local norm = normalize_domain(name)
	if not M.is_token(norm) then return err("not a domain") end
	return with_lock(function()
		local d = M.load()
		local clean_note = (type(note) == "string" and trim(note) ~= "") and trim(note) or nil
		d.allow[norm] = { since = now_ts(), note = clean_note }
		local had_block = false
		if d.names[norm] ~= nil then
			had_block = true
			local m = M.entry_meta(d.names[norm])
			if (m.source or "manual") ~= "feed" then
				d.names[norm] = nil
			end
		end
		M.save(d)
		M.apply()
		local cnt, allow_cnt = 0, 0
		for _ in pairs(d.names) do cnt = cnt + 1 end
		for _ in pairs(d.allow) do allow_cnt = allow_cnt + 1 end
		return ok({ name = norm, removed_block = had_block, count = cnt, allow_count = allow_cnt })
	end)
end

function M.allow_del(name)
	local norm = normalize_domain(name)
	return with_lock(function()
		local d = M.load()
		d.allow[norm] = nil
		M.save(d)
		M.apply()
		local allow_cnt = 0
		for _ in pairs(d.allow) do allow_cnt = allow_cnt + 1 end
		return ok({ name = norm, allow_count = allow_cnt })
	end)
end

function M.pause(seconds)
	local secs = tonumber(seconds) or 0
	return with_lock(function()
		local d = M.load()
		if secs <= 0 then
			d.paused_until = 0
		else
			if secs > 86400 * 7 then secs = 86400 * 7 end
			d.paused_until = now_ts() + math.floor(secs)
		end
		M.save(d)
		M.apply()
		os.remove(hits_cache_path())
		return ok({ paused = d.paused_until > 0, paused_until = d.paused_until, enabled = d.enabled })
	end)
end

function M.toggle(on_)
	return with_lock(function()
		local d = M.load()
		d.enabled = not (on_ == false or on_ == "0" or on_ == "false")
		if d.enabled then d.paused_until = 0 end
		M.save(d)
		M.apply()
		os.remove(hits_cache_path())
		return ok({ enabled = d.enabled, paused_until = d.paused_until })
	end)
end

return M
