-- zora/domains.lua — AdGuard-grade DNS domain blocker (dnsmasq servers-file + addnhosts)
-- Dnsmasq 2.93 re-reads --servers-file on SIGHUP without restarting; main files are
-- truncated in-place to preserve inode across ujail bind-mounts.

local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"
local util = require "zora.util"

local ORIG_SYS_EXEC = sys.exec
local M, D = {}, {}
local MAX_MANUAL_DOMAINS, HITS_CACHE_TTL, DNSHITS_FLUSH_SEC = 5000, 3, 900
local MAX_RECENT_HITS, MAX_HOUR_DOMAINS, MAX_HOUR_CLIENTS = 300, 80, 30
local ATTR_CACHE_MAX, QUERY_CACHE_MAX = 512, 2048
local _attr_cache = { key = nil, entries = {}, count = 0, q_entries = {}, q_count = 0 }
local HITS_CACHE_FILE, HITS_CURSOR_FILE = "/tmp/zora-dnshits-cache.json", "/tmp/zora-dnshits-cursor.json"
local MONTHS = { Jan = 1, Feb = 2, Mar = 3, Apr = 4, May = 5, Jun = 6, Jul = 7, Aug = 8, Sep = 9, Oct = 10, Nov = 11, Dec = 12 }

local get_dnsmasq_upstream, compute_skipped_parents, count_skipped_parents, load_readonly, save_meta, collect_hits_doc

function M.adaptive_max_domains(meminfo_path)
	local kb = type(meminfo_path) == "number" and meminfo_path or nil
	if not kb then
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
	if kb < 262144 then return 15000 elseif kb < 524288 then return 30000 elseif kb < 1048576 then return 60000 end
	return 150000
end

M.MAX_DOMAINS = M.adaptive_max_domains()
local function max_domains() return tonumber(D.MAX_DOMAINS) or M.MAX_DOMAINS end
M.max_domains = max_domains

-- Normalize both compact feed entries (string/number feed id) and legacy/manual table entries.
function M.entry_meta(v)
	local tv = type(v)
	if tv == "table" then return v end
	if tv == "string" or tv == "number" then return { source = "feed", feed = tostring(v), since = 0, note = "" } end
	return {}
end

local function invalidate_attr_cache()
	_attr_cache.key, _attr_cache.entries, _attr_cache.count = nil, {}, 0
	_attr_cache.q_entries, _attr_cache.q_count = {}, 0
end

local function stat_key_of(path)
	local st = fs.stat(path)
	if not st then return nil end
	return tostring(tonumber(st.mtime) or 0) .. ":" .. tostring(tonumber(st.size) or 0) .. ":" .. tostring(tonumber(st.ino) or 0)
end

function M.setup(deps) D = deps or {}; invalidate_attr_cache() end
local trim, shq, err = util.trim, util.shq, util.err
local function ok(t) t = util.ok(t); t.running = true; return t end
local function is_feed_raw(raw) local tr = type(raw); return tr == "table" and raw.source == "feed" or (tr == "string" or tr == "number") end
local function normalize_domain(name) return trim(name):lower():gsub("^%*?%.?", ""):gsub("%.$", "") end
local function now_ts() return D.now_fn and D.now_fn() or os.time() end
local function sdir() return D.STATE_DIR or (type(D.domain_file) == "string" and D.domain_file:match("^(.+)/[^/]+$")) or "/etc/zora" end
local function domain_file_path() return D.domain_file or (sdir() .. "/domains.json") end
local function meta_path() return D.meta_file or (sdir() .. "/domains.meta.json") end
local function hosts_path() return D.hosts or (sdir() .. "/domainblock.hosts") end
local function servers_path() return D.servers_file or (sdir() .. "/domainblock.servers") end
local function hits_cache_path() return D.hits_cache or HITS_CACHE_FILE end
local function dnshits_path() return D.dnshits_file or (sdir() .. "/dnshits.json") end
local function dnshits_tmp_path() return D.dnshits_tmp_file or "/tmp/zora-dnshits.json" end
local function dnshits_cursor_path() return D.dnshits_cursor or HITS_CURSOR_FILE end
local function feeds_path() return D.feeds_file or (sdir() .. "/feeds.json") end

local function compute_attr_cache_key(sf_ok)
	local df = domain_file_path()
	local dsk = stat_key_of(df)
	if not dsk then return nil end
	local ff = feeds_path()
	local ups = sf_ok and (get_dnsmasq_upstream() ~= "" and "1" or "0") or "0"
	local ac_key = df .. "|" .. dsk .. "|" .. ff .. "|" .. (stat_key_of(ff) or "0:0:0") .. "|" .. (sf_ok and "1" or "0") .. "|" .. ups
	if _attr_cache.key ~= ac_key then
		_attr_cache.key, _attr_cache.entries, _attr_cache.count = ac_key, {}, 0
		_attr_cache.q_entries, _attr_cache.q_count = {}, 0
	end
	return ac_key
end

-- Zero-fork native UCI read in production; respects D.exec or stubbed luci.sys.exec in tests.
local function uci_get_opt(path)
	if type(D.exec) == "function" then return trim(D.exec("uci -q get " .. path .. " 2>/dev/null") or "") end
	if sys.exec ~= ORIG_SYS_EXEC then return trim(sys.exec("uci -q get " .. path .. " 2>/dev/null") or "") end
	local val, uerr = util.uci_get_path(path)
	if uerr == "no_uci" then return trim(sys.exec("uci -q get " .. path .. " 2>/dev/null") or "") end
	return trim(val or "")
end

local function load_feed_names()
	local map, f = {}, jsonm.load_cached(feeds_path(), function() return nil end)
	if type(f) == "table" and type(f.feeds) == "table" then
		for _, fd in ipairs(f.feeds) do
			if type(fd) == "table" and fd.id ~= nil then map[tostring(fd.id)] = tostring(fd.name or "") end
		end
	end
	return map
end

local function parse_logread_ts(line, fallback_ts)
	local mon, day, hh, mm, ss, yr = line:match("^%a+%s+(%a+)%s+(%d+)%s+(%d+):(%d+):(%d+)%s+(%d+)")
	local m = MONTHS[mon]
	if m and day and yr then
		local ok_t, t = pcall(os.time, { year = tonumber(yr), month = m, day = tonumber(day), hour = tonumber(hh), min = tonumber(mm), sec = tonumber(ss) })
		if ok_t and t then return t end
	end
	return fallback_ts
end

local function resolve_block_attr(d, ldom, feed_names, sf_ok, skipped_parent)
	local rule
	if not sf_ok then
		if d.names[ldom] == nil then return nil end
		rule = ldom
	else
		rule = M.match_suffix(d.names, ldom)
		if not rule or (skipped_parent and skipped_parent[rule]) then return nil end
	end
	local meta = M.entry_meta(d.names[rule])
	local source = meta.source or "manual"
	local feed_id = (meta.feed ~= nil) and tostring(meta.feed) or ""
	local feed_name = (feed_id ~= "" and feed_names and feed_names[feed_id]) or ""
	local note = (type(meta.note) == "string") and meta.note or ""
	local blocked_by
	if source == "feed" then
		blocked_by = (feed_name ~= "" and feed_name) or (note ~= "" and (note:gsub("^feed:%s*", ""))) or (feed_id ~= "" and ("Feed #" .. feed_id) or "feed")
	else
		blocked_by = note ~= "" and ("manual: " .. note) or "manual"
	end
	return { rule = rule, source = source, feed = feed_id, feed_name = feed_name, blocked_by = blocked_by, mode = sf_ok and "suffix" or "hosts" }
end

local function trim_count_map(tbl, cap)
	local n = 0; for _ in pairs(tbl) do n = n + 1 end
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
	local min_hr, changed = math.floor((now - math.max(1, tonumber(days) or 30) * 86400) / 3600), false
	for hk in pairs(st.hours) do
		local hn = tonumber(hk)
		if not hn or hn < min_hr then st.hours[hk] = nil; changed = true end
	end
	if #st.recent > MAX_RECENT_HITS then
		local keep = {}; for i = 1, MAX_RECENT_HITS do keep[i] = st.recent[i] end
		st.recent = keep; changed = true
	end
	return changed
end

local function load_dnshits_store()
	local st = jsonm.load(dnshits_tmp_path(), function() return nil end)
	if type(st) ~= "table" then
		st = jsonm.load(dnshits_path(), function() return { updated_at = 0, hours = {}, recent = {}, last_flush = 0, dirty = false } end)
	end
	st.hours = type(st.hours) == "table" and st.hours or {}
	st.recent = type(st.recent) == "table" and st.recent or {}
	st.last_flush = tonumber(st.last_flush) or 0; st.dirty = (st.dirty == true)
	return st
end

local function with_lock(fn)
	local lk = jsonm.lock(domain_file_path(), 3)
	if not lk then return err("busy, retry") end
	local ok_r, r1, r2 = pcall(fn)
	jsonm.unlock(lk)
	if not ok_r then return err(tostring(r1)) end
	return r1, r2
end
M.with_lock = with_lock

-- ---------- 状态 & 元数据 sidecar (<200B) ----------
local function empty_doc() return { enabled = true, paused_until = 0, names = {}, allow = {} } end
local function normalize_doc(d)
	if type(d) ~= "table" then d = empty_doc() end
	if type(d.names) ~= "table" then d.names = {} end
	if type(d.allow) ~= "table" then d.allow = {} end
	if d.enabled == nil then d.enabled = true end
	d.paused_until = tonumber(d.paused_until) or 0
	return d
end

-- Always uncached so mutators never mutate a shared cache entry.
function M.load() return normalize_doc((D.load_json_map or jsonm.load)(domain_file_path(), empty_doc)) end

load_readonly = function()
	local path = domain_file_path()
	if jsonm.load_cached and fs.stat(path) then return normalize_doc(jsonm.load_cached(path, empty_doc)) end
	return M.load()
end

local function compute_meta(d, now, skipped_n)
	local cnt, manual_cnt, feed_cnt, allow_cnt, feed_counts = 0, 0, 0, 0, {}
	for _, raw in pairs(d.names or {}) do
		cnt = cnt + 1
		local tr = type(raw)
		if tr == "string" or tr == "number" then
			feed_cnt = feed_cnt + 1
			local fid = tostring(raw)
			if fid ~= "" then feed_counts[fid] = (feed_counts[fid] or 0) + 1 end
		elseif tr == "table" then
			if raw.source == "feed" then feed_cnt = feed_cnt + 1 else manual_cnt = manual_cnt + 1 end
			local rf = raw.feed
			if rf ~= nil and rf ~= false then
				local fid = tostring(rf)
				if fid ~= "" then feed_counts[fid] = (feed_counts[fid] or 0) + 1 end
			end
		else
			manual_cnt = manual_cnt + 1
		end
	end
	for _ in pairs(d.allow or {}) do allow_cnt = allow_cnt + 1 end
	local sp_no_ups = count_skipped_parents(d, "")
	local sp = skipped_n ~= nil and (tonumber(skipped_n) or 0) or ((get_dnsmasq_upstream() == "") and sp_no_ups or 0)
	local df = domain_file_path()
	local st = fs.stat(df)
	return {
		enabled = (d.enabled ~= false), paused_until = tonumber(d.paused_until) or 0,
		count = cnt, manual_count = manual_cnt, feed_count = feed_cnt, allow_count = allow_cnt,
		feed_counts = feed_counts,
		skipped_parent = sp, skipped_parent_no_ups = sp_no_ups,
		src_mtime = st and (tonumber(st.mtime) or 0) or 0, src_size = st and (tonumber(st.size) or 0) or 0,
		src_ino = st and (tonumber(st.ino) or 0) or 0, src_file = df, updated = tonumber(now) or now_ts(),
	}
end

save_meta = function(d, now, skipped_n)
	local meta = compute_meta(d, now, skipped_n)
	jsonm.save(meta_path(), meta)
	return meta
end

function M.load_meta(now)
	local df = domain_file_path()
	local st = fs.stat(df)
	if not st then
		return { enabled = true, paused_until = 0, count = 0, manual_count = 0, feed_count = 0, allow_count = 0,
			feed_counts = {}, skipped_parent = 0, skipped_parent_no_ups = 0, src_mtime = 0, src_size = 0, src_ino = 0, src_file = df, updated = tonumber(now) or now_ts() }
	end
	local mtime, size, ino = tonumber(st.mtime) or 0, tonumber(st.size) or 0, tonumber(st.ino) or 0
	local meta = jsonm.load_cached(meta_path(), function() return nil end)
	if type(meta) == "table" and tonumber(meta.src_mtime) == mtime and tonumber(meta.src_size) == size
		and tonumber(meta.src_ino) == ino and (meta.src_file == nil or meta.src_file == df)
		and meta.count ~= nil and type(meta.feed_counts) == "table" then
		return meta
	end
	local d = load_readonly()
	local fresh = save_meta(d, now)
	d = nil
	if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	return fresh
end

function M.save(d)
	local path = domain_file_path()
	local ok_s = (D.save_json_map or jsonm.save)(path, d)
	if ok_s then jsonm.invalidate_cache(path); invalidate_attr_cache(); save_meta(d, now_ts()) end
	return ok_s
end

function M.is_token(tok)
	if type(tok) ~= "string" or #tok < 4 or #tok > 253 then return false end
	if not tok:match("^[%w][%w%.%-]*$") or not tok:find(".", 1, true) or tok:match("^[%d%.]+$") then return false end
	local tld = tok:match("%.([%a]+)$")
	if not tld or #tld < 2 or #tld > 24 then return false end
	return not (tok:match("%.lan$") or tok:match("%.local$") or tok:match("%.arpa$") or tok:match("%.localhost$"))
end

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
	return not (pu > 0 and (now or now_ts()) < pu)
end

get_dnsmasq_upstream = function()
	if D.upstream ~= nil then return D.upstream end
	local raw = uci_get_opt("dhcp.@dnsmasq[0].server")
	if raw ~= "" then
		for tok in raw:gmatch("[^%s]+") do
			if not tok:find("/", 1, true) and tok ~= "" then return tok end
		end
	end
	for _, rf in ipairs(D.resolv_files or { "/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto" }) do
		local fh = io.open(rf, "r")
		if fh then
			for line in fh:lines() do
				local ns = line:match("^%s*nameserver%s+([%x:%.]+)")
				if ns and ns ~= "" then fh:close(); return ns end
			end
			fh:close()
		end
	end
	return ""
end

local function serversfile_state()
	local sf, cur = servers_path(), uci_get_opt("dhcp.@dnsmasq[0].serversfile")
	if cur == sf then return true, "" end
	return false, cur
end

local function is_serversfile_ok()
	if D.serversfile_ok ~= nil then return D.serversfile_ok == true end
	return (serversfile_state()) == true
end

-- O(|allow| * depth) ancestor scan instead of scanning 120k names.
compute_skipped_parents = function(d, upstream)
	local skipped = {}
	if upstream ~= "" then return skipped end
	local allow = type(d.allow) == "table" and d.allow or {}
	if next(allow) == nil then return skipped end
	local names, has_child_allow = type(d.names) == "table" and d.names or {}, {}
	for al in pairs(allow) do
		local cur = al
		while true do
			local dot = cur:find(".", 1, true)
			if not dot then break end
			cur = cur:sub(dot + 1)
			if cur ~= "" then has_child_allow[cur] = true end
		end
	end
	for parent in pairs(has_child_allow) do
		if names[parent] ~= nil and not M.match_suffix(allow, parent) then skipped[parent] = true end
	end
	return skipped
end

count_skipped_parents = function(d, upstream)
	if upstream ~= "" then return 0 end
	local n = 0; for _ in pairs(compute_skipped_parents(d, upstream)) do n = n + 1 end
	return n
end

local function write_hosts(f, d, now)
	if not is_active(d, now) then f:write("# generated by zora - disabled or paused\n"); return end
	f:write("# generated by zora - edits are lost on the next refresh\n")
	local allow, skipped_map, keys = type(d.allow) == "table" and d.allow or {}, compute_skipped_parents(d, get_dnsmasq_upstream()), {}
	for name in pairs(d.names) do keys[#keys + 1] = name end
	table.sort(keys)
	for _, name in ipairs(keys) do
		if not M.match_suffix(allow, name) and not skipped_map[name] then f:write("0.0.0.0 ", name, "\n:: ", name, "\n") end
	end
end

local function write_servers(f, d, now)
	if not is_active(d, now) then
		if f then f:write("# generated by zora - disabled or paused\n") end
		return 0, 0
	end
	local allow, upstream = type(d.allow) == "table" and d.allow or {}, get_dnsmasq_upstream()
	if not f then
		local skipped_parent, blocked_cnt = count_skipped_parents(d, upstream), 0
		if next(allow) == nil then
			for _ in pairs(d.names) do blocked_cnt = blocked_cnt + 1 end
		else
			for name in pairs(d.names) do if not M.match_suffix(allow, name) then blocked_cnt = blocked_cnt + 1 end end
			blocked_cnt = blocked_cnt - skipped_parent
		end
		return blocked_cnt, skipped_parent
	end
	f:write("# generated by zora - edits are lost on the next refresh\n")
	local skipped_map, blocked_cnt, skipped_parent, keys = compute_skipped_parents(d, upstream), 0, 0, {}
	for name in pairs(d.names) do keys[#keys + 1] = name end
	table.sort(keys)
	for _, name in ipairs(keys) do
		if not M.match_suffix(allow, name) then
			if skipped_map[name] then skipped_parent = skipped_parent + 1
			else f:write("server=/", name, "/\n"); blocked_cnt = blocked_cnt + 1 end
		end
	end
	if upstream ~= "" then
		local akeys = {}; for al in pairs(allow) do akeys[#akeys + 1] = al end; table.sort(akeys)
		for _, al in ipairs(akeys) do
			if M.match_suffix(d.names, al) then f:write("server=/", al, "/", upstream, "\n") end
		end
	end
	return blocked_cnt, skipped_parent
end

function M.render_hosts(d_in)
	local loaded_d = (type(d_in) ~= "table")
	local path, d_orig, now = hosts_path(), loaded_d and load_readonly() or normalize_doc(d_in), now_ts()
	local d, feat = d_orig, jsonm.load_features and jsonm.load_features(sdir()) or nil
	if feat and feat.adblock == false then d = { enabled = false, paused_until = 0, names = {}, allow = {} } end

	local ok_main, f = false, io.open(path, "w")
	if f then write_hosts(f, d, now); if f:close() ~= false then util.chmod_644(path); ok_main = true end end

	local ok_live, live_dir = false, D.live_hosts_dir == nil and "/tmp/hosts" or D.live_hosts_dir
	if live_dir ~= "" and fs.stat(live_dir, "type") == "dir" then
		local live_path, live_tmp = live_dir .. "/zora-domainblock.hosts", live_dir .. "/.zora-domainblock." .. tostring(nixio.getpid()) .. ".tmp"
		local lf = io.open(live_tmp, "w")
		if lf then
			write_hosts(lf, d, now)
			if lf:close() ~= false then
				util.chmod_644(live_tmp)
				if os.rename(live_tmp, live_path) then ok_live = true else os.remove(live_tmp) end
			else os.remove(live_tmp) end
		end
	end

	-- Keep servers-file synced (inode-preserving truncate for ujail bind-mount)
	local sf, rendered_sp = servers_path(), nil
	local sf_f = io.open(sf, "w")
	if sf_f then
		local _, sp = write_servers(sf_f, d, now)
		if d == d_orig and is_active(d_orig, now) then rendered_sp = sp end
		if sf_f:close() ~= false then util.chmod_644(sf) end
	end
	invalidate_attr_cache()
	save_meta(d_orig, now, rendered_sp)
	if loaded_d then
		d, d_orig = nil, nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	end
	return ok_main or ok_live
end

function M.ensure_entry()
	local path, sf, changed, listed, conflict = hosts_path(), servers_path(), false, false, ""
	local fh = io.popen("uci -q get dhcp.@dnsmasq[0].addnhosts 2>/dev/null", "r")
	if fh then
		for line in fh:lines() do if line:find(path, 1, true) then listed = true end end
		fh:close()
	end
	if not listed and sys.call(string.format("uci add_list dhcp.@dnsmasq[0].addnhosts=%s", shq(path))) == 0 then changed = true end
	local cur_sf = uci_get_opt("dhcp.@dnsmasq[0].serversfile")
	if cur_sf == "" then
		if sys.call(string.format("uci set dhcp.@dnsmasq[0].serversfile=%s", shq(sf))) == 0 then changed = true end
	elseif cur_sf ~= sf then conflict = cur_sf end
	if changed and sys.call("uci commit dhcp") ~= 0 then changed = false end
	return changed, conflict
end

function M.apply(d_in)
	M.render_hosts(d_in)
	sys.call("kill -HUP $(pidof dnsmasq) 2>/dev/null")
	os.remove(hits_cache_path())
end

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

function M.check_resume(now)
	local t = now or now_ts()
	local pu_fast = tonumber(M.load_meta(t).paused_until) or 0
	if pu_fast <= 0 or t < pu_fast then return false end
	return with_lock(function()
		local d = M.load()
		local pu = tonumber(d.paused_until) or 0
		if pu > 0 and t >= pu then d.paused_until = 0; M.save(d); M.apply(d); return true end
		return false
	end) == true
end

local function dns_logging() return (uci_get_opt("dhcp.@dnsmasq[0].logqueries") == "1") end

function M.dns_topology()
	local upstream, sf_ok, sf_conflict = get_dnsmasq_upstream(), serversfile_state()
	local oc_en, oc_hijack = uci_get_opt("openclash.config.enable"), uci_get_opt("openclash.config.dns_hijack")
	local hijack_mode, note
	if oc_en == "1" and oc_hijack ~= "" and oc_hijack ~= "0" then
		hijack_mode, note = "openclash_hijack", "OpenClash DNS hijack detected; disable redirect or forward via dnsmasq"
	elseif upstream:find("#5399", 1, true) then
		hijack_mode, note = "honk_behind_dnsmasq", "dnsmasq intercepts first, then forwards allowed queries to honk (:5399)"
	elseif upstream ~= "" then
		hijack_mode, note = "dnsmasq_upstream", "dnsmasq intercepts first, then forwards allowed queries to " .. upstream
	else
		hijack_mode, note = "dnsmasq_direct", "dnsmasq handles DNS directly"
	end
	if sf_conflict ~= "" then note = note .. "; serversfile conflict: " .. sf_conflict end
	return { mode = hijack_mode, upstream = upstream, hijacked = (hijack_mode == "openclash_hijack"),
		serversfile_registered = sf_ok, serversfile_conflict = sf_conflict, rule_mode = sf_ok and "suffix" or "exact", note = note }
end

function M.adguard_status()
	local now = now_ts()
	local meta, feat = M.load_meta(now), jsonm.load_features and jsonm.load_features(sdir()) or nil
	local pu, feat_on, topo = tonumber(meta.paused_until) or 0, (not feat) or (feat.adblock ~= false), M.dns_topology()
	local paused, active = (pu > 0 and pu > now), is_active(meta, now) and feat_on
	local skipped_parent = (active and topo.upstream == "") and (tonumber(meta.skipped_parent_no_ups) or tonumber(meta.skipped_parent) or 0) or 0
	return ok({
		enabled = (meta.enabled ~= false), feature_enabled = feat_on, active = active,
		paused = paused, paused_until = paused and pu or 0,
		count = tonumber(meta.count) or 0, manual_count = tonumber(meta.manual_count) or 0,
		feed_count = tonumber(meta.feed_count) or 0, allow_count = tonumber(meta.allow_count) or 0,
		skipped_parent = skipped_parent, serversfile_conflict = topo.serversfile_conflict,
		upstream_available = (topo.upstream ~= ""), max_domains = max_domains(),
		log_enabled = dns_logging(), topology = topo,
	})
end

-- ---------- Persistent Hit History & Rule Attribution ----------
collect_hits_doc = function(now, d_in, keep_d)
	now = tonumber(now) or now_ts()
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	if feat and (feat.adblock == false or feat.dns_radar == false) then return 0, d_in end
	if not dns_logging() then return 0, d_in end
	local d, loaded_d, meta = d_in, false, nil
	if type(d) ~= "table" then
		meta = M.load_meta(now)
		if not is_active(meta, now) then return 0, nil end
	else
		if not is_active(d, now) then return 0, d end
	end
	local empty_blocklist = (type(d) ~= "table" and meta ~= nil and (tonumber(meta.count) or 0) == 0
		and ((tonumber(meta.src_size) or 0) > 0 or D.load_json_map == nil))

	local lk = jsonm.lock(dnshits_path(), 2)
	if not lk then return 0, d end
	local ok_c, added = pcall(function()
		local cur = jsonm.load(dnshits_cursor_path(), function() return {} end)
		local last_line, last_run_count, cur_ts = type(cur.last_line) == "string" and cur.last_line or "", tonumber(cur.last_run_count) or 0, tonumber(cur.ts) or 0
		local lines = {}
		if type(D.fetch_dns_log_lines) == "function" then
			lines = D.fetch_dns_log_lines() or {}
		else
			local tmp = "/tmp/zora-dnshits." .. tostring(nixio.getpid()) .. ".log"
			sys.call("logread 2>/dev/null | grep -F 'query[' | tail -n 4000 > " .. shq(tmp) .. " 2>/dev/null")
			local fh = io.open(tmp, "r")
			if fh then for line in fh:lines() do lines[#lines + 1] = line end; fh:close() end
			os.remove(tmp)
		end

		local start_idx, found_last = 1, false
		if last_line ~= "" then
			local match_indices = {}
			for i = 1, #lines do if lines[i]:sub(1, 160) == last_line then match_indices[#match_indices + 1] = i end end
			if #match_indices > 0 then
				found_last = true
				start_idx = (last_run_count >= 1 and #match_indices >= last_run_count) and (match_indices[last_run_count] + 1) or (match_indices[#match_indices] + 1)
			end
		end
		local cursor_evicted = (last_line ~= "" and not found_last)

		local st = load_dnshits_store()
		local feed_names, sf_ok, ac_key, skipped_parent, init_done = nil, nil, nil, nil, false
		local n_added, max_seen_ts, newest_recent = 0, 0, {}
		local newest_line = #lines > 0 and lines[#lines]:sub(1, 160) or last_line
		local newest_run_count = last_run_count
		if #lines > 0 then
			newest_run_count = 0
			for i = 1, #lines do if lines[i]:sub(1, 160) == newest_line then newest_run_count = newest_run_count + 1 end end
		end

		for i = start_idx, #lines do
			local line = lines[i]
			local ts_val = parse_logread_ts(line, 0)
			if ts_val > max_seen_ts then max_seen_ts = ts_val end
			if not empty_blocklist and not (cursor_evicted and cur_ts > 0 and ts_val > 0 and ts_val <= cur_ts) then
				local dom, ip = line:match("query%[%w+%]%s+(%S+)%s+from%s+([%x:%.]+)")
				if dom and ip then
					local ldom = dom:lower():gsub("%.$", "")
					if not init_done then
						feed_names, sf_ok, init_done = load_feed_names(), is_serversfile_ok(), true
						if type(d_in) ~= "table" then ac_key = compute_attr_cache_key(sf_ok) end
					end
					local attr, cached = nil, nil
					if ac_key then cached = _attr_cache.q_entries[ldom] end
					if cached ~= nil then
						attr = cached or nil
					else
						if type(d) ~= "table" then d = load_readonly(); loaded_d = true end
						if skipped_parent == nil and sf_ok then skipped_parent = compute_skipped_parents(d, get_dnsmasq_upstream()) end
						if not M.match_suffix(d.allow, ldom) then
							attr = resolve_block_attr(d, ldom, feed_names, sf_ok, skipped_parent)
						end
						if ac_key then
							if _attr_cache.q_entries[ldom] == nil then
								if _attr_cache.q_count >= QUERY_CACHE_MAX then _attr_cache.q_entries, _attr_cache.q_count = {}, 0 end
								_attr_cache.q_count = _attr_cache.q_count + 1
							end
							_attr_cache.q_entries[ldom] = attr or false
						end
					end
					if attr then
						local ts = (ts_val > 0) and ts_val or now
						local hk = tostring(math.floor(ts / 3600))
						local hb = st.hours[hk]
						if type(hb) ~= "table" then hb = { total = 0, d = {}, c = {} }; st.hours[hk] = hb end
						hb.total = (tonumber(hb.total) or 0) + 1
						hb.d = type(hb.d) == "table" and hb.d or {}; hb.c = type(hb.c) == "table" and hb.c or {}
						hb.d[ldom] = (tonumber(hb.d[ldom]) or 0) + 1; hb.c[ip] = (tonumber(hb.c[ip]) or 0) + 1
						newest_recent[#newest_recent + 1] = {
							ts = ts, domain = ldom, ip = ip, rule = attr.rule, source = attr.source,
							feed = attr.feed, feed_name = attr.feed_name, blocked_by = attr.blocked_by, mode = attr.mode,
						}
						n_added = n_added + 1
					end
				end
			end
		end

		local pol = jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
		local pruned = prune_dnshits_store(st, now, pol.dnshits_days)
		if n_added > 0 then
			local merged = {}
			for i = #newest_recent, 1, -1 do merged[#merged + 1] = newest_recent[i]; if #merged >= MAX_RECENT_HITS then break end end
			for i = 1, #st.recent do if #merged >= MAX_RECENT_HITS then break end; merged[#merged + 1] = st.recent[i] end
			st.recent = merged
			for _, hb in pairs(st.hours) do
				if type(hb.d) == "table" then trim_count_map(hb.d, MAX_HOUR_DOMAINS) end
				if type(hb.c) == "table" then trim_count_map(hb.c, MAX_HOUR_CLIENTS) end
			end
			st.dirty = true; st.updated = now; st.updated_at = now
			jsonm.save(dnshits_tmp_path(), st)
		elseif pruned then
			st.dirty = true; st.updated = now; st.updated_at = now
			jsonm.save(dnshits_tmp_path(), st)
		end

		if #lines > 0 and (newest_line ~= last_line or newest_run_count ~= last_run_count) then
			jsonm.save(dnshits_cursor_path(), {
				last_line = newest_line, last_run_count = newest_run_count,
				ts = (max_seen_ts > 0) and math.max(cur_ts, max_seen_ts) or math.max(cur_ts, now),
			})
		end
		return n_added
	end)
	jsonm.unlock(lk)
	if loaded_d and not keep_d then
		d = nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	end
	return (ok_c and added or 0), d
end

function M.collect_hits(now) local added = collect_hits_doc(now, nil); return added end

function M.flush_hits(now, force)
	now = tonumber(now) or now_ts()
	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	if not lk then return { ok = false, flushed = false, error = "busy" } end
	local ok_f, res = pcall(function()
		local st = load_dnshits_store()
		if not force and not st.dirty then return { ok = true, flushed = false, reason = "clean" } end
		if not force and (now - (tonumber(st.last_flush) or 0)) < DNSHITS_FLUSH_SEC then return { ok = true, flushed = false, reason = "cooldown" } end
		st.dirty = false; st.last_flush = now; st.updated = now; st.updated_at = now
		if not jsonm.save(p_dnshits, st) then return { ok = false, flushed = false, error = "save failed" } end
		jsonm.save(dnshits_tmp_path(), st)
		return { ok = true, flushed = true, last_flush = now }
	end)
	jsonm.unlock(lk)
	return ok_f and res or { ok = false, flushed = false, error = tostring(res) }
end

function M.apply_storage_policy()
	local now, p_dnshits = now_ts(), dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	if not lk then return false end
	local ok_p, res = pcall(function()
		local st = load_dnshits_store()
		local pol = jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
		if prune_dnshits_store(st, now, pol.dnshits_days) then
			st.dirty = false; st.last_flush = now; st.updated = now; st.updated_at = now
			local ok_flash = jsonm.save(p_dnshits, st); jsonm.save(dnshits_tmp_path(), st); return ok_flash
		end
		return true
	end)
	jsonm.unlock(lk); os.remove(hits_cache_path())
	return ok_p and res ~= false
end

function M.clear_hits()
	local p_dnshits = dnshits_path()
	local lk = jsonm.lock(p_dnshits, 3)
	os.remove(dnshits_tmp_path()); os.remove(p_dnshits); os.remove(dnshits_cursor_path()); os.remove(hits_cache_path())
	if lk then jsonm.unlock(lk) end
	return true
end

local function normalize_hits_range(rng)
	local r = tostring(rng or "24h"):lower()
	return (r == "1h" or r == "24h" or r == "7d" or r == "30d" or r == "all") and r or "24h"
end

function M.hits(limit, range, opts)
	limit, range = tonumber(limit) or 50, normalize_hits_range(range)
	local skip_collect = (type(opts) == "table" and opts.skip_collect == true)
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	local function empty_hits(en, f_en, extra)
		local r = { success = true, running = true, enabled = en, feature_enabled = f_en, range = range, hits = {}, top_domains = {}, top_clients = {}, series = {}, count = 0 }
		for k, v in pairs(extra or {}) do r[k] = v end; return r
	end
	if feat and (feat.adblock == false or feat.dns_radar == false) then return empty_hits(false, false) end
	local now, log_on = now_ts(), dns_logging()
	local meta, pol = M.load_meta(now), jsonm.load_storage_policy and jsonm.load_storage_policy(sdir()) or { dnshits_days = 30 }
	local pu = tonumber(meta.paused_until) or 0
	if not is_active(meta, now) then return empty_hits(log_on, true, { paused = (pu > now), retention_days = pol.dnshits_days }) end
	if not log_on then return empty_hits(false, true, { retention_days = pol.dnshits_days }) end

	local d, fresh_cache = nil, false
	if not skip_collect then
		local cfile = hits_cache_path()
		local c = jsonm.load_cached(cfile, function() return nil end)
		fresh_cache = (type(c) == "table" and c.ts and (now - (tonumber(c.ts) or 0)) < HITS_CACHE_TTL)
		if not fresh_cache then local _; _, d = collect_hits_doc(now, nil, true); jsonm.save(cfile, { ts = now }) end
	end

	local st, feed_names, cur_hr = load_dnshits_store(), load_feed_names(), math.floor(now / 3600)
	local persisted_hours, hr_min_seen = 0, nil
	for hk in pairs(st.hours) do
		persisted_hours = persisted_hours + 1
		local hn = tonumber(hk)
		if hn and (not hr_min_seen or hn < hr_min_seen) then hr_min_seen = hn end
	end

	local bsz, b0, bucket_hours, num_buckets, start_hr, min_hr, cutoff = 300, 0, 1, 24, cur_hr - 23, 0, 0
	if range == "1h" then
		b0 = math.floor(now / bsz) * bsz - 11 * bsz; cutoff = b0
	else
		if range == "7d" then bucket_hours, num_buckets = 12, 14
		elseif range == "30d" then bucket_hours, num_buckets = 24, 30
		elseif range == "all" then
			local span_h = hr_min_seen and math.max(24, cur_hr - hr_min_seen + 1) or 24
			bucket_hours = (span_h > 60 * 24) and math.ceil(span_h / 60) or 24
			num_buckets = math.min(60, math.max(1, math.ceil(span_h / bucket_hours)))
		end
		start_hr = cur_hr - (num_buckets * bucket_hours) + 1
		min_hr, cutoff = start_hr, start_hr * 3600
	end

	local total_cnt, dom_counts, cli_counts, filtered_recent, last_ts_by_dom, recent_attr_by_dom = 0, {}, {}, {}, {}, {}
	local function mk_attr(rec)
		local a = { rule = rec.rule or rec.domain, source = rec.source or "manual", feed = rec.feed or "",
			feed_name = rec.feed_name or "", blocked_by = rec.blocked_by or "manual", mode = rec.mode or "suffix" }
		if a.source == "feed" and a.feed ~= "" and feed_names[a.feed] and feed_names[a.feed] ~= "" then
			a.feed_name = feed_names[a.feed]; a.blocked_by = feed_names[a.feed]
		end
		return a
	end
	for _, rec in ipairs(st.recent) do
		local rts = tonumber(rec.ts) or 0
		if rec.domain and not recent_attr_by_dom[rec.domain] then recent_attr_by_dom[rec.domain] = mk_attr(rec) end
		if rts >= cutoff then
			if #filtered_recent < limit then
				local item = mk_attr(rec); item.ts = rts; item.domain = rec.domain; item.ip = rec.ip
				filtered_recent[#filtered_recent + 1] = item
			end
			if rec.domain and (not last_ts_by_dom[rec.domain] or rts > last_ts_by_dom[rec.domain]) then last_ts_by_dom[rec.domain] = rts end
		end
	end

	local series, bmap = {}, {}
	if range == "1h" then
		for _, rec in ipairs(st.recent) do
			local rts = tonumber(rec.ts) or 0
			if rts >= cutoff then
				local bi = math.max(0, math.min(11, math.floor((rts - b0) / bsz)))
				bmap[bi] = (bmap[bi] or 0) + 1; total_cnt = total_cnt + 1
				if rec.domain then dom_counts[rec.domain] = (dom_counts[rec.domain] or 0) + 1 end
				if rec.ip then cli_counts[rec.ip] = (cli_counts[rec.ip] or 0) + 1 end
			end
		end
		local cur_hb = st.hours[tostring(cur_hr)]
		local cur_tot = (type(cur_hb) == "table") and (tonumber(cur_hb.total) or 0) or 0
		if #st.recent >= MAX_RECENT_HITS and cur_tot > total_cnt then
			local obi = math.max(0, math.min(11, math.floor((cur_hr * 3600 - b0) / bsz)))
			bmap[obi] = (bmap[obi] or 0) + (cur_tot - total_cnt); total_cnt = cur_tot
		end
		for bi = 0, 11 do series[#series + 1] = { ts = b0 + bi * bsz, count = bmap[bi] or 0 } end
	else
		for hk, hb in pairs(st.hours) do
			local hn = tonumber(hk)
			if hn and hn >= min_hr and hn <= cur_hr and type(hb) == "table" then
				local ht = tonumber(hb.total) or 0; total_cnt = total_cnt + ht
				local bi = math.floor((hn - start_hr) / bucket_hours)
				if bi >= 0 and bi < num_buckets then bmap[bi] = (bmap[bi] or 0) + ht end
				for dm, cnt in pairs(type(hb.d) == "table" and hb.d or {}) do dom_counts[dm] = (dom_counts[dm] or 0) + (tonumber(cnt) or 0) end
				for ip, cnt in pairs(type(hb.c) == "table" and hb.c or {}) do cli_counts[ip] = (cli_counts[ip] or 0) + (tonumber(cnt) or 0) end
			end
		end
		for bi = 0, num_buckets - 1 do series[#series + 1] = { ts = (start_hr + bi * bucket_hours) * 3600, count = bmap[bi] or 0 } end
	end

	local ranked_doms = {}
	for dm, cnt in pairs(dom_counts) do ranked_doms[#ranked_doms + 1] = { domain = dm, count = cnt, last_ts = last_ts_by_dom[dm] or 0 } end
	table.sort(ranked_doms, function(a, b) if a.count ~= b.count then return a.count > b.count end; return (a.last_ts or 0) > (b.last_ts or 0) end)

	local sf_ok, skipped_parent, out_doms, loaded_d, ac_key = nil, nil, {}, (d ~= nil), nil
	for i = 1, math.min(20, #ranked_doms) do
		local entry, attr = ranked_doms[i], nil
		local dm = entry.domain
		if d == nil and recent_attr_by_dom[dm] then
			attr = recent_attr_by_dom[dm]
		else
			if sf_ok == nil then
				sf_ok = is_serversfile_ok()
				ac_key = compute_attr_cache_key(sf_ok)
			end
			local cached = nil
			if d == nil and ac_key then cached = _attr_cache.entries[dm] end
			if cached ~= nil then
				attr = cached or nil
			else
				if d == nil then d = load_readonly(); loaded_d = true end
				if skipped_parent == nil and sf_ok then skipped_parent = compute_skipped_parents(d, get_dnsmasq_upstream()) end
				attr = resolve_block_attr(d, dm, feed_names, sf_ok, skipped_parent)
				if ac_key then
					if _attr_cache.entries[dm] == nil then
						if _attr_cache.count >= ATTR_CACHE_MAX then _attr_cache.entries, _attr_cache.count = {}, 0 end
						_attr_cache.count = _attr_cache.count + 1
					end
					_attr_cache.entries[dm] = attr or false
				end
			end
		end
		out_doms[i] = { domain = dm, count = entry.count, rule = attr and attr.rule or dm,
			source = attr and attr.source or "removed", feed = attr and attr.feed or "",
			feed_name = attr and attr.feed_name or "", blocked_by = attr and attr.blocked_by or "removed",
			mode = attr and attr.mode or "suffix", last_ts = entry.last_ts }
	end
	if loaded_d then
		d, skipped_parent = nil, nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	end

	local top_clients, out_cli = {}, {}
	for ip, cnt in pairs(cli_counts) do top_clients[#top_clients + 1] = { ip = ip, count = cnt } end
	table.sort(top_clients, function(a, b) return a.count > b.count end)
	for i = 1, math.min(10, #top_clients) do out_cli[i] = top_clients[i] end

	return { success = true, running = true, enabled = true, feature_enabled = true, range = range,
		hits = filtered_recent, top_domains = out_doms, top_clients = out_cli, series = series,
		count = total_cnt, persisted_hours = persisted_hours, retention_days = pol.dnshits_days, cached = fresh_cache }
end

function M.togglelog(on_)
	local on = (on_ ~= false and on_ ~= "0" and on_ ~= "false")
	sys.call(string.format("uci set dhcp.@dnsmasq[0].logqueries=%s; uci commit dhcp", on and "1" or "0"))
	sys.call("/etc/init.d/dnsmasq reload >/dev/null 2>&1")
	os.remove(hits_cache_path())
	return ok({ enabled = on })
end

function M.list(q, limit)
	local d, now, query = load_readonly(), now_ts(), trim(q):lower()
	local lim = tonumber(limit) or 500
	if lim < 1 then lim = 500 elseif lim > 2000 then lim = 2000 end
	local total, matched_cnt, has_allow, out = 0, 0, (next(d.allow) ~= nil), {}
	local by_since = function(a, b) return (a.since or 0) > (b.since or 0) end

	local function build_row_raw(name, raw)
		local is_allowed, tr = has_allow and (M.match_suffix(d.allow, name) ~= nil) or false, type(raw)
		if tr == "table" then
			return { domain = name, since = raw.since, note = raw.note, source = raw.source or "manual", feed = raw.feed, allowed = is_allowed, shadowed = is_allowed }
		elseif tr == "string" or tr == "number" then
			return { domain = name, since = 0, note = "", source = "feed", feed = tostring(raw), allowed = is_allowed, shadowed = is_allowed }
		end
		return { domain = name, since = nil, note = nil, source = "manual", feed = nil, allowed = is_allowed, shadowed = is_allowed }
	end

	if query == "" then
		local meta = M.load_meta(now)
		local use_meta = (type(meta) == "table" and (tonumber(meta.src_size) or 0) > 0)
		local expected_manual, man_rows, feed_rows, man_seen = use_meta and (tonumber(meta.manual_count) or 0) or nil, {}, {}, 0
		if use_meta then total = tonumber(meta.count) or 0; matched_cnt = total end
		for name, raw in pairs(d.names) do
			if not use_meta then total = total + 1; matched_cnt = matched_cnt + 1 end
			if not is_feed_raw(raw) then man_seen = man_seen + 1; man_rows[man_seen] = build_row_raw(name, raw)
			elseif #feed_rows < lim then feed_rows[#feed_rows + 1] = build_row_raw(name, raw) end
			if use_meta and man_seen >= expected_manual and #feed_rows >= lim then break end
		end
		table.sort(man_rows, by_since); table.sort(feed_rows, by_since)
		for _, b in ipairs({ man_rows, feed_rows }) do
			for i = 1, #b do if #out >= lim then break end; out[#out + 1] = b[i] end
		end
	else
		local dot_q = "." .. query
		local r0, r1_man, r1_feed, r2_man, r2_feed = {}, {}, {}, {}, {}
		for name, raw in pairs(d.names) do
			total = total + 1
			local ld = name:lower()
			if ld:find(query, 1, true) then
				matched_cnt = matched_cnt + 1
				local is_feed = is_feed_raw(raw)
				if ld == query then r0[#r0 + 1] = build_row_raw(name, raw)
				elseif #ld > #dot_q and ld:sub(-#dot_q) == dot_q then
					if not is_feed then r1_man[#r1_man + 1] = build_row_raw(name, raw)
					elseif #r1_feed < lim then r1_feed[#r1_feed + 1] = build_row_raw(name, raw) end
				else
					if not is_feed then r2_man[#r2_man + 1] = build_row_raw(name, raw)
					elseif #r2_feed < lim then r2_feed[#r2_feed + 1] = build_row_raw(name, raw) end
				end
			end
		end
		table.sort(r1_man, by_since); table.sort(r1_feed, by_since); table.sort(r2_man, by_since); table.sort(r2_feed, by_since)
		for _, bucket in ipairs({ r0, r1_man, r1_feed, r2_man, r2_feed }) do
			for i = 1, #bucket do if #out >= lim then break end; out[#out + 1] = bucket[i] end
			if #out >= lim then break end
		end
	end

	local allow_list = {}
	for name, meta in pairs(d.allow) do
		local m = type(meta) == "table" and meta or {}
		allow_list[#allow_list + 1] = { name = name, since = m.since, note = m.note }
	end
	table.sort(allow_list, by_since)

	local pu = tonumber(d.paused_until) or 0
	return { success = true, running = true, enabled = d.enabled, paused = (pu > 0 and pu > now),
		paused_until = (pu > 0 and pu > now) and pu or 0, count = total, matched = matched_cnt,
		items = out, allow = allow_list, allow_count = #allow_list,
		max_domains = max_domains(), file = hosts_path(), servers_file = servers_path() }
end

function M.add(name, note)
	local norm = normalize_domain(name)
	if not M.is_token(norm) then return err("not a domain") end
	return with_lock(function()
		local d, dot = M.load(), norm:find(".", 1, true)
		local parent_allow = dot and M.match_suffix(d.allow, norm:sub(dot + 1)) or nil
		if parent_allow then return err("domain is shadowed by parent allowlist: " .. parent_allow) end
		local cleared_allow = d.allow[norm] ~= nil
		if cleared_allow then d.allow[norm] = nil end
		if d.names[norm] ~= nil then
			if cleared_allow then M.save(d); M.apply(d) end
			return ok({ domain = norm, duplicate = true })
		end
		-- Manual headroom: feeds filling max_domains() must never lock out manual rules.
		local manual_cnt = 0
		for _, raw in pairs(d.names) do if not is_feed_raw(raw) then manual_cnt = manual_cnt + 1 end end
		if manual_cnt >= MAX_MANUAL_DOMAINS then return err("domain list is full") end
		d.names[norm] = { since = now_ts(), source = "manual", note = (type(note) == "string" and trim(note) ~= "") and trim(note) or nil }
		M.save(d); M.apply(d)
		return ok({ domain = norm })
	end)
end

function M.del(name)
	local norm = normalize_domain(name)
	return with_lock(function()
		local d = M.load()
		if d.names[norm] == nil then return err("not in the list") end
		d.names[norm] = nil; M.save(d); M.apply(d)
		return ok({})
	end)
end

-- Keep feed-sourced entries shadowed in d.names so allow_del restores blocking immediately.
function M.allow_add(name, note)
	local norm = normalize_domain(name)
	if not M.is_token(norm) then return err("not a domain") end
	return with_lock(function()
		local d = M.load()
		d.allow[norm] = { since = now_ts(), note = (type(note) == "string" and trim(note) ~= "") and trim(note) or nil }
		local had_block = d.names[norm] ~= nil
		if had_block and not is_feed_raw(d.names[norm]) then d.names[norm] = nil end
		M.save(d); M.apply(d)
		local cnt, allow_cnt = 0, 0
		for _ in pairs(d.names) do cnt = cnt + 1 end
		for _ in pairs(d.allow) do allow_cnt = allow_cnt + 1 end
		return ok({ name = norm, removed_block = had_block, count = cnt, allow_count = allow_cnt })
	end)
end

function M.allow_del(name)
	local norm = normalize_domain(name)
	return with_lock(function()
		local d = M.load(); d.allow[norm] = nil; M.save(d); M.apply(d)
		local allow_cnt = 0; for _ in pairs(d.allow) do allow_cnt = allow_cnt + 1 end
		return ok({ name = norm, allow_count = allow_cnt })
	end)
end

function M.pause(seconds)
	local secs = tonumber(seconds) or 0
	return with_lock(function()
		local d = M.load()
		d.paused_until = secs <= 0 and 0 or (now_ts() + math.floor(math.min(secs, 86400 * 7)))
		M.save(d); M.apply(d); os.remove(hits_cache_path())
		return ok({ paused = d.paused_until > 0, paused_until = d.paused_until, enabled = d.enabled })
	end)
end

function M.toggle(on_)
	return with_lock(function()
		local d = M.load()
		d.enabled = not (on_ == false or on_ == "0" or on_ == "false")
		if d.enabled then d.paused_until = 0 end
		M.save(d); M.apply(d); os.remove(hits_cache_path())
		return ok({ enabled = d.enabled, paused_until = d.paused_until })
	end)
end

return M
