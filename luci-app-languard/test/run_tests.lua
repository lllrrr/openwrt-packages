#!/usr/bin/env lua
-- zora 回归测试 (Lua 5.1 兼容)。在路由器上运行:
--   lua test/run_tests.lua

package.path = "./root/usr/lib/lua/?.lua;/usr/lib/lua/?.lua;" .. package.path

local jsonc    = require "luci.jsonc"
local lsys     = require "luci.sys"
local nfs      = require "nixio.fs"
local netm     = require "zora.net"
local jsonm    = require "zora.json"
local appsm    = require "zora.apps"
local presetsm = require "zora.app_presets"
local dnslearn = require "zora.dnslearn"
local proxym   = require "zora.proxy"
local modm     = require "zora.modules"
local presm    = require "zora.presence"
local sysm     = require "zora.system"
local verm     = require "zora.version"
local domm     = require "zora.domains"
local feedm    = require "zora.feeds"
local trm      = require "zora.traffic"
local devapps  = require "zora.devapps"
local evm      = require "zora.evlog"
local devm     = require "zora.devices"
local ntfm     = require "zora.notify"

local pass, fail = 0, 0
local function check(name, cond)
	if cond then pass = pass + 1; print("PASS " .. name)
	else fail = fail + 1; print("FAIL " .. name) end
end

-- ---------- Shared Test Harness Helpers ----------
local NONE = {}
local H = { tmp_seq = 0, list_cache = nil }

local function read_all(p)
	local fh = io.open(p, "r")
	if not fh then return nil end
	local d = fh:read("*a"); fh:close(); return d
end

local function write_all(p, s, bin)
	local fh = io.open(p, bin and "wb" or "w")
	if fh then fh:write(s); fh:close() end
end

local function trim(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end
local function ok_fn(t) t = t or {}; t.success = true; t.running = true; return t end
local function err_fn(m) return { success = false, running = true, error = m } end
local function load_j(p, def)
	return jsonm.load(p, type(def) == "function" and def or function() return def or {} end)
end

local function sig_usable(sig, cls)
	if (sig.host and sig.host ~= "") or (sig.ip and sig.ip ~= "") then return true end
	return (sig.dport and sig.dport ~= "" and cls == "game") == true
end

local function by_key(arr, k)
	local m = {}
	for _, it in ipairs(arr or {}) do if it[k] ~= nil then m[it[k]] = it end end
	return m
end

local function mk_ts(y, mo, d, h, mi, s)
	return os.time({ year = y, month = mo, day = d, hour = h or 0, min = mi or 0, sec = s or 0 })
end

local function dns_log(ts, qid, ip, dom)
	return os.date("%a %b %d %H:%M:%S %Y", ts)
		.. string.format(" daemon.info dnsmasq[1]: %d %s/1001 query[A] %s from %s", qid, ip, dom, ip)
end

-- Shared protobuf wire encoders (strict Lua 5.1 arithmetic, zero bitwise ops)
local function enc_varint(n)
	local out = {}
	while n >= 128 do
		out[#out + 1] = string.char((n % 128) + 128)
		n = math.floor(n / 128)
	end
	out[#out + 1] = string.char(n)
	return table.concat(out)
end
local function enc_str(tag, b) return enc_varint(tag * 8 + 2) .. enc_varint(#b) .. b end
local function enc_field(tag, v) return enc_varint(tag * 8) .. enc_varint(v) end

local function with_tmpdir(fn)
	H.tmp_seq = H.tmp_seq + 1
	local dir = string.format("/tmp/zora-test-%d-%d", os.time(), H.tmp_seq)
	os.execute("rm -rf " .. dir .. " && mkdir -p " .. dir .. " 2>/dev/null")
	jsonm.setup(dir)
	local ok_run, run_err = pcall(fn, dir)
	os.execute("rm -rf " .. dir .. " 2>/dev/null")
	if jsonm.invalidate_cache then jsonm.invalidate_cache() end
	if not ok_run then error(run_err, 0) end
end

local function with_exec(mock_fn, body)
	local orig = os.execute
	os.execute = mock_fn
	local ok_run, r1, r2, r3 = pcall(body)
	os.execute = orig
	if not ok_run then error(r1, 0) end
	return r1, r2, r3
end

local function with_sys(ov, body)
	local o_exec, o_call, o_popen, o_acc = lsys.exec, lsys.call, io.popen, nfs.access
	if ov.exec then lsys.exec = ov.exec end
	if ov.call then lsys.call = ov.call end
	if ov.popen then io.popen = ov.popen end
	if ov.access then nfs.access = ov.access end
	local ok_run, r1, r2 = pcall(body)
	lsys.exec, lsys.call, io.popen, nfs.access = o_exec, o_call, o_popen, o_acc
	if not ok_run then error(r1, 0) end
	return r1, r2
end

H.core_src = read_all("./root/usr/libexec/rpcd/zora.core") or ""

local function extract_core_slice(core_src, start_pat, end_pat)
	local s = core_src:find(start_pat, 1, true)
	local e = s and core_src:find(end_pat, s, true)
	if s and e and e > s then return core_src:sub(s, e - 1) end
	return nil
end

local function compile_harness(name, code, env)
	local fn, lerr = loadstring(code, name)
	if not fn then return nil, lerr end
	if env then
		local e = {}
		for k, v in pairs(env) do e[k] = v end
		setmetatable(e, { __index = _G })
		setfenv(fn, e)
	end
	return fn, nil
end

local function core_list()
	if H.list_cache == nil then
		local p = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
		local out = p and p:read("*a") or ""
		if p then p:close() end
		H.list_cache = jsonc.parse(out) or false
	end
	return H.list_cache or nil
end

local function acl_has(kind, method)
	local paths = {
		"./root/usr/share/rpcd/acl.d/zora-core.json",
		"./luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json",
	}
	for _, path in ipairs(paths) do
		local parsed = jsonc.parse(read_all(path) or "")
		local hit = false
		if type(parsed) == "table" then
			for _, v in pairs(parsed) do
				local arr = type(v) == "table" and v[kind] and v[kind].ubus and v[kind].ubus["zora.core"]
				if type(arr) == "table" then
					for _, m in ipairs(arr) do if m == method then hit = true; break end end
				end
				if hit then break end
			end
		end
		if not hit then return false end
	end
	return true
end

local function make_l2_probe(alive)
	local probed = {}
	return function(ips)
		local out = {}
		for _, ip in ipairs(ips or {}) do
			probed[ip] = (probed[ip] or 0) + 1
			if alive[ip] then out[ip] = true end
		end
		return out
	end, probed
end

local function make_mock_deps(dir, overrides)
	local tmp = (overrides and overrides.TMP_DIR) or dir
	local d = {
		STATE_DIR = dir, TMP_DIR = tmp, jsonm = jsonm,
		APPSTAT_FILE = dir .. "/appstats.json", APPIPS_FILE = dir .. "/app_ips.json",
		PREFS_FILE = dir .. "/ui_prefs.json", QOS_FILE = dir .. "/app_qos.json",
		QOS_LEVELS = { cs1 = "1:15", ef = "1:11" },
		SAMPLE_PCAP = dir .. "/sample.pcap", SAMPLE_STATE = dir .. "/sample.json",
		LOGIN_LOG = dir .. "/login.log", PENDING_FILE = dir .. "/pending.json",
		DOMAIN_FILE = dir .. "/domains.json", GROUPS_FILE = dir .. "/groups.json",
		FEEDS_FILE = dir .. "/feeds.json", IPSTATE_FILE = dir .. "/ipstate.json",
		KNOWN_FILE = dir .. "/known_devices.json", NAME_FILE = dir .. "/names.json",
		LIMIT_FILE = dir .. "/limits.json", LIMIT_NFT = tmp .. "/92-zora-limit.nft", LOCK_FILE = dir .. "/traffic.lock",
		HIST_FILE = dir .. "/traffic_history.json", HIST_TMP = tmp .. "/zora-traffic-hist.json",
		MINS_FILE = dir .. "/traffic_mins.json", MINS_TMP = tmp .. "/zora-traffic-mins.json",
		LIVE_FILE = tmp .. "/zora-traffic-live.json", MINCUR_TMP = tmp .. "/zora-traffic-mincur.json",
		HONK_CT = tmp .. "/zora-traffic-honk.json", NF_CT = tmp .. "/zora-traffic-ct.json",
		CT_APP = tmp .. "/zora-ct-app.json", WAN_CT = tmp .. "/zora-traffic-wan.json",
		LAN_CACHE = tmp .. "/zora-lan.json", FLUSH_TS_FILE = tmp .. "/zora-traffic-flush.ts",
		STUN_CACHE = tmp .. "/zora-stun-cache.json",
		PRESENCE_FILE = dir .. "/presence.json", PRESENCE_TMP = tmp .. "/zora-presence.json",
		DEVAPPS_FILE = dir .. "/devapps.json", DEVAPPS_TMP = tmp .. "/zora-devapps.json",
		DESTS_TMP = tmp .. "/zora-app-dests.json",
		AUTODIR_DRY = dir .. "/autodirect-dry.log",
		EVLOG_FILE = tmp .. "/zora-events.log", DEBUG_FLAG = dir .. "/debug.flag",
		AUDIT_LOG = dir .. "/block-audit.log", AUTODIRECT_LOG = dir .. "/autodirect.log",
		UPDATE_LOG = dir .. "/update.log",
		domain_file = dir .. "/domains.json", feeds_file = dir .. "/feeds.json",
		hosts = dir .. "/domainblock.hosts", servers_file = dir .. "/domainblock.servers",
		dnshits_file = dir .. "/dnshits.json", dnshits_tmp_file = tmp .. "/dnshits_tmp.json",
		dnshits_cursor = dir .. "/cursor.json", hits_cache = dir .. "/cache.json",
		live_hosts_dir = "",
		load_json_map = jsonm.load, save_json_map = jsonm.save,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() return true end,
		load_appips = function() return load_j(dir .. "/app_ips.json") end,
		load_qos = function() return load_j(dir .. "/app_qos.json", { seq = 0, rules = {} }) end,
		load_state = function() return {} end, save_state = function() return true end,
		load_ipstate = function() return {} end, save_ipstate = function() end,
		load_domains = function() return load_j(dir .. "/domains.json", { names = {}, allow = {} }) end,
		save_domains = function(v) return jsonm.save(dir .. "/domains.json", v) end,
		apply_domains = function() end, render_qos_rules = function() return true end,
		apply_qos = function() return true end, render_rules = function() end,
		reload_firewall = function() end, apply_ip_delta = function() end,
		collect_devices = function() return {} end, collect_devices_lite = function() return {} end,
		load_names = function() return load_j(dir .. "/names.json") end,
		ip_to_mac = function() return {} end,
		normalize_ip = netm.normalize_ip, is_private_ip = netm.is_private_ip,
		is_trusted_proxy = function() return false end, is_domain_token = domm.is_token,
		classify_flow = function() return nil end, geo_lookup = function() return nil end,
		domain_hits = function() return { enabled = false, count = 0, hits = {} } end,
		group_list = function() return { groups = {} } end,
		port_list = function() return { rules = {} } end,
		port_presets = function() return { presets = {} } end,
		autodirect_running = function() return false end,
		notify_event = function() return 0 end, sample_running = function() return false end,
		parse_pcap = function() return {} end,
		read_all = read_all, trim = trim, shq = jsonm.shq, sig_usable = sig_usable,
		ok = ok_fn, err = err_fn,
		lock = jsonm.lock, unlock = jsonm.unlock,
		lock_acquire = jsonm.lock, lock_release = jsonm.unlock,
	}
	if overrides then
		for k, v in pairs(overrides) do d[k] = (v == NONE) and nil or v end
	end
	return d
end

local function build_classify_harness(name)
	local body = extract_core_slice(H.core_src, "local function port_in(", "local function lan_prefix(")
	if not body then return nil, "slice not found", nil end
	local code = "local IDX = {}\n" .. body .. "\nreturn IDX, classify_flow, sig_usable\n"
	local env = {
		netm = netm, cidr_match = netm.cidr_match, APPIPS_FILE = "",
		load_json_map = function(_, def) return def() end,
	}
	local fn, lerr = compile_harness(name or "zora_classify_harness", code, env)
	return fn, lerr, body
end

local function build_gameqos_harness(dir, name, ov)
	local p_s = extract_core_slice(H.core_src, "IDX.normalize_game_mode = function(", "\n-- ---- 流量标记诊断")
	local m_s = extract_core_slice(H.core_src, "local function load_gameqos()", "\nfunction render_qos_rules()")
	if not (p_s and m_s) then return nil, "slice not found", false end
	local code = p_s .. "\n" .. m_s .. "\nreturn { IDX = IDX, methods = methods, render_game_qos = render_game_qos }\n"
	local env = {
		IDX = {}, methods = {}, STATE_DIR = dir,
		GAME_DSCP = "ef",
		TAG_DSCP = { realtime = "ef", video = "cs4", normal = "cs0", background = "af11", bulk = "cs1" },
		TIER_ORDER = { "realtime", "video", "normal", "background", "bulk" },
		TIER_FOR_GROUP = {},
		load_json_map = jsonm.load, save_json_map = jsonm.save,
		load_apps = function() return { apps = {} } end,
		load_qos = function() return { seq = 0, rules = {} } end,
		load_appips = function() return {} end,
		honk_group_targets = function() return {} end,
		normalize_ip = netm.normalize_ip,
		is_trusted_proxy = function() return false end,
		set_name_for = function(a) return "app_" .. tostring(a) end,
		apply_qos = function() return true end,
		shq = jsonm.shq, sys = { exec = function() return "\n__RC__=0" end },
		nixio = { getpid = function() return 4242 end },
		ok = ok_fn, err = err_fn,
	}
	if ov then for k, v in pairs(ov) do env[k] = v end end
	local fn, lerr = compile_harness(name or "zora_gameqos_harness", code, env)
	return fn, lerr, true
end

-- ---------- 1. zora.net ----------
do
	for _, c in ipairs({
		{ "normalize_ip valid IPv4", "1.2.3.4", "1.2.3.4" },
		{ "normalize_ip valid IPv4 CIDR", "1.2.3.0/24", "1.2.3.0/24" },
		{ "normalize_ip rejects space injection", "1.2.3.4 foo", nil },
		{ "normalize_ip rejects semicolon injection", "1.2.3.4; drop", nil },
		{ "normalize_ip rejects non-ip", "not an ip", nil },
		{ "normalize_ip rejects octet > 255", "1.2.3.999", nil },
		{ "normalize_ip valid IPv6", "2001:db8::1", "2001:db8::1" },
		{ "normalize_ip valid IPv6 CIDR", "FE80::1/64", "fe80::1/64" },
		{ "normalize_ip rejects :::", ":::", nil },
		{ "normalize_ip rejects 1:::2", "1:::2", nil },
		{ "normalize_ip rejects :1::2", ":1::2", nil },
		{ "normalize_ip rejects 2001:db8::1::2", "2001:db8::1::2", nil },
		{ "normalize_ip rejects nil", nil, nil },
		{ "normalize_ip rejects number", 123, nil },
		{ "normalize_ip rejects table", {}, nil },
	}) do check(c[1], netm.normalize_ip(c[2]) == c[3]) end

	for _, c in ipairs({
		{ "cidr_match inside", "192.168.1.42", "192.168.1.0/24", true },
		{ "cidr_match outside", "192.168.2.42", "192.168.1.0/24", false },
		{ "cidr_match /32", "10.0.0.1", "10.0.0.1/32", true },
	}) do check(c[1], netm.cidr_match(c[2], c[3]) == c[4]) end

	for _, c in ipairs({
		{ "normalize_mac colon", "AA:BB:CC:DD:EE:FF", "aa:bb:cc:dd:ee:ff" },
		{ "normalize_mac dash", "aa-bb-cc-dd-ee-ff", "aa:bb:cc:dd:ee:ff" },
		{ "normalize_mac invalid", "zz:bb:cc:dd:ee:ff", nil },
		{ "normalize_mac non-string", 12345, nil },
	}) do check(c[1], netm.normalize_mac(c[2]) == c[3]) end
end

-- ---------- 2. zora.dnslearn ----------
do
	local function be16(n) return string.char(math.floor(n / 256) % 256, n % 256) end
	local eth = string.rep("\0", 12) .. string.char(0x08, 0x00)
	local qname = string.char(12) .. "sns-video-bd" .. string.char(6) .. "xhscdn" .. string.char(3) .. "com" .. string.char(0)
	local dnshdr = be16(0x1234) .. be16(0x8180) .. be16(1) .. be16(2) .. be16(0) .. be16(0)
	local cname_r = string.char(7) .. "sns-cdn" .. string.char(0xc0, 0x19)
	local ans1 = string.char(0xc0, 0x0c) .. be16(5) .. be16(1) .. string.char(0, 0, 0, 60) .. be16(#cname_r) .. cname_r
	local ans2 = string.char(0xc0, 0x35) .. be16(1) .. be16(1) .. string.char(0, 0, 0, 60) .. be16(4) .. string.char(180, 97, 33, 12)
	local pay = dnshdr .. qname .. be16(1) .. be16(1) .. ans1 .. ans2
	local udp = be16(53) .. be16(54321) .. be16(8 + #pay) .. be16(0)
	local ip = string.char(0x45, 0x00) .. be16(20 + #udp + #pay) .. be16(1) .. be16(0)
		.. string.char(64, 17, 0, 0) .. string.char(192, 168, 1, 5) .. string.char(192, 168, 1, 10)
	local names, ips = dnslearn.parse_dns_packet(eth .. ip .. udp .. pay, 1)
	check("dnslearn extracts QNAME sns-video-bd.xhscdn.com", type(names) == "table" and names[1] == "sns-video-bd.xhscdn.com")
	check("dnslearn extracts CNAME sns-cdn.xhscdn.com", type(names) == "table" and names[2] == "sns-cdn.xhscdn.com")
	check("dnslearn extracts A 180.97.33.12", type(ips) == "table" and ips[1] == "180.97.33.12")
end

-- ---------- 3. zora.json atomic save/load & lock/unlock ----------
with_tmpdir(function(dir)
	local sf = dir .. "/state.json"
	check("zora.json atomic save succeeds", jsonm.save(sf, { a = 1, b = { 2, 3 } }) == true)
	local raw = load_j(sf)
	check("zora.json load round-trip", type(raw) == "table" and raw.a == 1 and type(raw.b) == "table" and raw.b[2] == 3)
	check("zora.json leaves no .tmp file", (os.execute("ls " .. sf .. ".*.tmp >/dev/null 2>&1") == 0) == false)
	local lk = jsonm.lock(sf, 2)
	check("zora.json lock acquires handle", lk ~= false and lk ~= nil)
	jsonm.unlock(lk)
	local lk2 = jsonm.lock(sf, 2)
	check("zora.json lock re-acquires after unlock", lk2 ~= false and lk2 ~= nil)
	jsonm.unlock(lk2)
end)

-- ---------- 4. zora.apps + zora.app_presets ----------
with_tmpdir(function(dir)
	local apps_db = {
		seq = 2,
		apps = {
			{ id = 1, name = "DOUYIN", class = "video", sigs = { { proto = "tcp", dport = "", host = "custom.douyin.example", dict = "" } } },
			{ id = 2, name = "CustomApp", class = "other", sigs = { { proto = "tcp", dport = "443", host = "example.org", dict = "" } } },
		},
	}
	local as_f, ai_f, q_f = dir .. "/appstats.json", dir .. "/app_ips.json", dir .. "/app_qos.json"
	jsonm.save(as_f, { day = os.date("%Y-%m-%d"), apps = { DOUYIN = 1234 }, dev = {} })
	jsonm.save(ai_f, { DOUYIN = { "1.1.1.1" } })
	jsonm.save(q_f, { seq = 1, rules = { { id = 1, ip = "", app = "DOUYIN", dscp = "cs1", action = "dscp" } } })
	appsm.setup(make_mock_deps(dir, {
		load_apps = function() return apps_db end,
		save_apps = function(d) apps_db = d; return true end,
	}))

	-- 4a. seed_presets alias folding & migration
	local renames = appsm.seed_presets(apps_db, true)
	local tgt = renames["DOUYIN"]
	check("seed_presets sets preset_ver", apps_db.preset_ver == presetsm.version)
	check("seed_presets folds DOUYIN alias", tgt ~= nil)
	local fst, fip, fqs = load_j(as_f), load_j(ai_f), load_j(q_f)
	check("seed_presets migrates unified appstats ledger", fst and tonumber(fst.v) == 2 and fst.days and fst.days[os.date("%Y-%m-%d")] and fst.days[os.date("%Y-%m-%d")].daily["_unassigned"][tgt].b == 1234)
	check("seed_presets migrates app_ips", fip["DOUYIN"] == nil and type(fip[tgt]) == "table" and fip[tgt][1] == "1.1.1.1")
	check("seed_presets migrates app_qos", fqs.rules and fqs.rules[1] and fqs.rules[1].app == tgt)

	-- 4b. prefsset validation (13 checks)
	for _, c in ipairs({
		{ "prefsset accepts valid object", '{"poll_sec":2,"sort":"bytes","bento":[{"id":"clients","w":8,"h":2,"visible":true}]}', true, "poll_sec", 2 },
		{ "prefsset accepts lang=zh", '{"lang":"zh"}', true, "lang", "zh" },
		{ "prefsset accepts lang=en", '{"lang":"en"}', true, "lang", "en" },
		{ "prefsset accepts lang=auto and persists", '{"lang":"auto"}', true, "lang", "auto", true },
		{ "prefsset rejects lang=fr", '{"lang":"fr"}', false },
		{ "prefsset rejects non-string lang", '{"lang":1}', false },
		{ "prefsset accepts wallpaper=bing", '{"wallpaper":"bing"}', true, "wallpaper", "bing" },
		{ "prefsset accepts wallpaper=solid", '{"wallpaper":"solid"}', true, "wallpaper", "solid" },
		{ "prefsset rejects wallpaper=other", '{"wallpaper":"other"}', false },
		{ "prefsset rejects non-string wallpaper", '{"wallpaper":123}', false },
		{ "prefsset rejects JSON array", '[1,2,3]', false },
		{ "prefsset rejects out-of-range poll_sec", '{"poll_sec":99}', false },
		{ "prefsset rejects non-string sort", '{"sort":123}', false },
	}) do
		local r = appsm.prefsset(c[2])
		local ok_c = r and r.success == c[3]
		if ok_c and c[4] then ok_c = r.prefs and r.prefs[c[4]] == c[5] end
		if ok_c and c[6] then local g = appsm.prefsget(); ok_c = g and g.prefs and g.prefs[c[4]] == c[5] end
		check(c[1], ok_c)
	end

	-- 4c. sigadd validation (3 checks)
	for _, c in ipairs({
		{ "sigadd rejects TLD hijack 'com'", "443", "com", false },
		{ "sigadd rejects invalid dport '80 or 1'", "80 or 1", "good.example.com", false },
		{ "sigadd accepts valid host + dport", "443", "good.example.com", true },
	}) do
		local r = appsm.sigadd("CustomApp", "tcp", c[2], c[3])
		check(c[1], r and r.success == c[4])
	end

	-- 4d. qosadd validation (5 checks)
	for _, c in ipairs({
		{ "qosadd rejects bad ip (space)", "1.2.3.4 foo", "CustomApp", false },
		{ "qosadd rejects bad ip (semicolon)", "1.2.3.4; drop", "CustomApp", false },
		{ "qosadd rejects injection in app name", "1.2.3.4", "bad;app{}", false },
		{ "qosadd accepts valid ip + app", "1.2.3.4", "CustomApp", true },
		{ "qosadd accepts empty ip + app", "", "CustomApp", true },
	}) do
		local r = appsm.qosadd(c[2], c[3], "cs1")
		check(c[1], r and r.success == c[4])
	end
end)

-- ---------- 5. zora.proxy ----------
do
	local empty_c = proxym.fetch_connections({ engine = "none" })
	check("proxy fetch_connections engine=none returns empty", type(empty_c) == "table" and #empty_c == 0)
	local lat_n, lat_e = proxym.probe_proxy_latency({ engine = "none" })
	check("proxy probe_proxy_latency engine=none returns nil + reason", lat_n == nil and type(lat_e) == "string" and lat_e ~= "")

	local clash_sample = jsonc.stringify({
		connections = {
			{ id = "c-direct", upload = 120, download = 340, chains = { "DIRECT" }, rule = "GEOIP,CN,DIRECT",
			  metadata = { sourceIP = "192.168.1.10", sourcePort = "50001", destinationIP = "223.5.5.5", destinationPort = "53", network = "udp", host = "" } },
			{ id = "c-final", upload = 500, download = 1500, chains = { "HK-01", "Final" }, rule = "MATCH",
			  metadata = { sourceIP = "192.168.1.10", sourcePort = "50002", destinationIP = "1.2.3.4", destinationPort = "443", network = "tcp", host = "api.example.com" } },
		},
	})
	proxym.setup({ read_all = function() return clash_sample end })
	local c_norm = with_exec(function() return 0 end, function()
		return proxym.fetch_connections({ engine = "openclash", clash_api = "http://127.0.0.1:9090", secret = "" })
	end)
	proxym.setup({})
	check("proxy normalizes Clash direct connection (is_direct=true, is_final=false)",
		type(c_norm) == "table" and c_norm[1] and c_norm[1].is_direct == true and c_norm[1].is_final == false)
	check("proxy normalizes Clash final connection (is_direct=false, is_final=true)",
		type(c_norm) == "table" and c_norm[2] and c_norm[2].is_direct == false and c_norm[2].is_final == true
		and c_norm[2].node == "HK-01" and c_norm[2].outbound == "Final" and c_norm[2].domain == "api.example.com")

	-- 5b. Honk native UUID chain + group selection fallback resolution
	local honk_nodes = jsonc.stringify({
		nodes = {
			{ id = "n-tyo", name = "acck_tyo", protocol = "vless" },
			{ id = "n-sg", name = "🇸🇬 新加坡01", protocol = "trojan" },
			{ id = "n-dir", name = "direct", protocol = "direct" },
		},
	})
	local honk_groups = jsonc.stringify({
		{ id = "g-polaris", name = "Polaris", selection = { tcp_member_id = "n-tyo", udp_member_id = "n-tyo" } },
		{ id = "g-google", name = "Google", selection = { tcp_member_id = "g-polaris", udp_member_id = "g-polaris" } },
		{ id = "g-auto", name = "auto", selection = { tcp_member_id = "n-sg", udp_member_id = "n-sg" } },
	})
	local honk_conns = jsonc.stringify({
		tcp = {
			{ id = "hc-1", src = "192.168.1.10:51001", dst = "142.250.1.1:443", domain = "www.youtube.com", outbound = "Video", chain = { "g-auto", "n-sg" }, upload_bytes = "100", download_bytes = "200" },
			{ id = "hc-2", src = "192.168.1.10:51002", dst = "172.217.1.1:443", domain = "api.google.com", outbound = "Google", chain = {}, upload_bytes = "300", download_bytes = "400" },
			{ id = "hc-3", src = "192.168.1.10:51003", dst = "223.5.5.5:443", domain = "ali.example.cn", outbound = "D1rect", chain = { "n-dir" }, upload_bytes = "10", download_bytes = "20" },
		},
		udp = {},
	})
	local hi, hpay = 0, { honk_conns, honk_nodes, honk_groups }
	proxym.setup({ read_all = function() hi = hi + 1; return hpay[hi] or "" end })
	local h_norm = with_exec(function() return 0 end, function()
		return proxym.fetch_connections({ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "s" })
	end)
	proxym.setup({})
	check("honk resolves leaf node from chain UUID", type(h_norm) == "table" and h_norm[1] and h_norm[1].node == "🇸🇬 新加坡01" and h_norm[1].is_direct == false)
	check("honk resolves leaf node recursively from group selection when chain is empty",
		type(h_norm) == "table" and h_norm[2] and h_norm[2].node == "acck_tyo" and h_norm[2].outbound == "Google" and h_norm[2].is_direct == false)
	check("honk marks D1rect -> direct node as is_direct=true", type(h_norm) == "table" and h_norm[3] and h_norm[3].is_direct == true)

	-- 5c. proxy url_encode, fetch_group_now & select_node (Clash API + Honk native API)
	check("proxy url_encode preserves unreserved chars", proxym.url_encode("Proxy-1_a.b~") == "Proxy-1_a.b~")
	check("proxy url_encode encodes spaces, slashes, and UTF-8 bytes",
		proxym.url_encode("My Group/HK") == "My%20Group%2FHK" and proxym.url_encode("节点 01") == "%E8%8A%82%E7%82%B9%2001")
	check("proxy select_node rejects empty group, control chars, and engine=none",
		proxym.select_node({ engine = "openclash", clash_api = "http://127.0.0.1:9090" }, "", "HK-01") == false
		and proxym.select_node({ engine = "openclash", clash_api = "http://127.0.0.1:9090" }, "Proxy", "bad\nnode") == false
		and proxym.select_node({ engine = "none" }, "Proxy", "HK-01") == false)

	local cap_cmd, cap_body, cap_auth, mcode, mresp = "", "", "", "204", ""
	proxym.setup({
		read_all = function(p)
			if p:find("zora-proxy-code.", 1, true) then return mcode end
			if p:find("zora-proxy-resp.", 1, true) then return mresp end
			return ""
		end,
	})
	local function put_capture(cmd)
		local s = tostring(cmd or "")
		if s:find("-X PUT", 1, true) then
			cap_cmd = s
			local bf = s:match("%-%-data%-binary%s+@'([^']+)'")
			if bf then cap_body = read_all(bf) or "" end
			local kf = s:match("%-K%s+'([^']+)'")
			cap_auth = kf and (read_all(kf) or "") or ""
		end
		return 0
	end
	local cl_ok, cl_msg, cl_fail, cl_err, cmd1, body1, auth1
	with_exec(put_capture, function()
		cl_ok, cl_msg = proxym.select_node({ engine = "openclash", clash_api = "http://127.0.0.1:9090", secret = "tok123" }, "My Group/1", "HK-01")
		cmd1, body1, auth1 = cap_cmd, cap_body, cap_auth
		mcode, mresp = "400", '{"message":"Selector update error"}'
		cl_fail, cl_err = proxym.select_node({ engine = "singbox", clash_api = "http://127.0.0.1:9090", secret = "" }, "Proxy", "MissingNode")
	end)
	local pb1 = jsonc.parse(body1)
	check("proxy select_node sends Clash API PUT with encoded group, -K auth cfg & JSON body",
		cl_ok == true and cl_msg == "ok" and cmd1:find("-X PUT", 1, true) ~= nil
		and cmd1:find("/proxies/My%20Group%2F1", 1, true) ~= nil
		and cmd1:find("tok123", 1, true) == nil
		and auth1:find("Authorization: Bearer tok123", 1, true) ~= nil
		and type(pb1) == "table" and pb1.name == "HK-01")
	check("proxy select_node surfaces Clash API 400 error message", cl_fail == false and cl_err == "Selector update error")

	local hf_idx, hf_list = 0, { honk_nodes, honk_groups }
	cap_cmd, cap_body, cap_auth = "", "", ""
	proxym.setup({
		read_all = function(p)
			if p:find("zora-proxy-code.", 1, true) then return "200" end
			if p:find("zora-proxy-resp.", 1, true) then return "{}" end
			hf_idx = hf_idx + 1; return hf_list[hf_idx] or ""
		end,
	})
	local hk_ok, hk_msg, gnow
	with_exec(put_capture, function()
		local hinfo = { engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "hsec" }
		hk_ok, hk_msg = proxym.select_node(hinfo, "Polaris", "🇸🇬 新加坡01")
		hf_idx = 0
		gnow = proxym.fetch_group_now(hinfo)
	end)
	proxym.setup({})
	local phb = jsonc.parse(cap_body)
	check("proxy select_node sends Honk native PUT /api/v1/groups/{id}/selection",
		hk_ok == true and hk_msg == "ok" and cap_cmd:find("/api/v1/groups/g-polaris/selection", 1, true) ~= nil
		and cap_cmd:find("hsec", 1, true) == nil
		and cap_auth:find("Authorization: Bearer hsec", 1, true) ~= nil
		and type(phb) == "table" and phb.member_id == "n-sg" and phb.network == "both")
	check("proxy fetch_group_now resolves Honk group_now recursively",
		type(gnow) == "table" and gnow["Polaris"] == "acck_tyo" and gnow["Google"] == "acck_tyo" and gnow["auto"] == "🇸🇬 新加坡01")

	-- 5d. Multi-engine Auto-Direct parity: proxy/modules exports, H.valid_provider_path & zora-autodirect static guards
	check("proxy.lua & modules.lua expose multi-engine Auto-Direct helpers and autodirectstatus",
		type(proxym.singbox_config_candidates) == "function"
		and type(proxym.fetch_group_names) == "function"
		and type(proxym.fetch_clash_rule_providers) == "function"
		and type(proxym.fetch_clash_version) == "function"
		and type(modm.autodirectstatus) == "function")

	local mod_src = read_all("./root/usr/lib/lua/zora/modules.lua") or read_all("/usr/lib/lua/zora/modules.lua") or ""
	check("modules.lua defines H.valid_provider_path scoped to /etc/zora/providers",
		mod_src:find("function H.valid_provider_path(", 1, true) ~= nil
		and mod_src:find('H.PROVIDERS_ROOT or "/etc/zora/providers"', 1, true) ~= nil)

	with_tmpdir(function(adp_dir)
		modm.setup(make_mock_deps(adp_dir))
		local bad1 = modm.autodirectact("set_config", jsonc.stringify({ provider_path = "/etc/passwd" }))
		local bad2 = modm.autodirectact("set_config", jsonc.stringify({ provider_path = "/etc/zora/providers/../passwd" }))
		local bad3 = modm.autodirectact("set_config", jsonc.stringify({ provider_path = "/etc/zora/providers/bad path.yaml" }))
		local good1 = modm.autodirectact("set_config", jsonc.stringify({ provider_path = "/etc/zora/providers/test-autodirect.yaml" }))
		check("H.valid_provider_path rejects out-of-root/traversal/unsafe paths and accepts /etc/zora/providers/*",
			bad1.success == false and bad2.success == false and bad3.success == false
			and good1.success == true and good1.config and good1.config.provider_path == "/etc/zora/providers/test-autodirect.yaml")
	end)

	local ad_src = read_all("./root/usr/sbin/zora-autodirect") or read_all("/usr/sbin/zora-autodirect") or ""
	check("zora-autodirect passes auth via curl -K - (no argv secret), enforces valid_provider_path/PROVIDERS_ROOT and strict behavior/format checks",
		ad_src ~= ""
		and ad_src:find('-H "Authorization: Bearer', 1, true) == nil
		and ad_src:find("-H 'Authorization: Bearer", 1, true) == nil
		and ad_src:find("curl -K -", 1, true) ~= nil
		and ad_src:find("valid_provider_path()", 1, true) ~= nil
		and ad_src:find("PROVIDERS_ROOT=/etc/zora/providers", 1, true) ~= nil
		and ad_src:find("normalize_mihomo_behavior", 1, true) ~= nil
		and ad_src:find("normalize_mihomo_format", 1, true) ~= nil)
end

-- ---------- 6. zora.modules ----------
with_tmpdir(function(dir)
	jsonm.save(dir .. "/appstats.json", {
		day = os.date("%Y-%m-%d"), apps = {}, dev = {},
		proxy = { Proxy = 5000 }, node = { ["HK-01"] = 5000 },
		ph = { ["api.example.com"] = { b = 5000, g = { Proxy = 5000 }, n = { ["HK-01"] = 5000 } } },
	})
	local mock_eng = { engine = "none", label = "未启用" }
	modm.setup(make_mock_deps(dir, {
		proxy = {
			detect = function() return mock_eng end,
			fetch_connections = function() return {} end,
			probe_proxy_latency = function() return nil end,
			fetch_group_now = function() return { Proxy = "HK-01" } end,
			select_node = function(_, g) if g == "FailGrp" then return false, "rejected" end return true, "ok" end,
			invalidate_meta = function() end,
		},
	}))

	local pl0, ad0, act0, lf0 = modm.proxyledger(), modm.autodirectview(), modm.autodirectact("prioritize", "foo.com"), modm.liveflows(30, "all", "")
	check("modules proxyledger available=false + reason when engine=none", pl0 and pl0.available == false and type(pl0.reason) == "string" and pl0.reason ~= "")
	check("modules autodirectview available=false, writable=false + reason when engine=none", ad0 and ad0.available == false and ad0.writable == false and type(ad0.reason) == "string" and ad0.reason ~= "")
	check("modules autodirectact prioritize returns success=false when engine=none", act0 and act0.success == false)
	check("modules liveflows returns direct_only + engine=none when engine=none", lf0 and lf0.mode == "direct_only" and lf0.engine == "none")

	mock_eng = { engine = "openclash", label = "OpenClash" }
	local ad1 = modm.autodirectview()
	check("modules autodirectview available=true, writable=false on openclash",
		ad1 and ad1.available == true and ad1.writable == false and ad1.enabled == false and ad1.run_hour == 2
		and type(ad1.dry_run) == "table" and ad1.dry_run.running == false and ad1.dry_run.ts == 0 and #ad1.dry_run.log == 0)

	local ad_cfg = dir .. "/autodirect.json"
	jsonm.save(ad_cfg, { enabled = false, run_hour = 2, max_new = 40, exclude = { "sffyn.com" } })
	local en1 = modm.autodirectact("set_enabled", "1")
	local cfg1 = load_j(ad_cfg)
	check("modules autodirectact set_enabled=1 persists and preserves other keys",
		en1 and en1.success == true and en1.ok == true and en1.enabled == true
		and cfg1.enabled == true and cfg1.max_new == 40 and type(cfg1.exclude) == "table" and cfg1.exclude[1] == "sffyn.com")
	local en0 = modm.autodirectact("set_enabled", "0")
	local cfg0 = load_j(ad_cfg)
	check("modules autodirectact set_enabled=0 persists enabled=false",
		en0 and en0.success == true and en0.ok == true and en0.enabled == false and cfg0.enabled == false and cfg0.max_new == 40)
	check("modules autodirectact set_enabled rejects invalid value", modm.autodirectact("set_enabled", "maybe").success == false)
	local hok, hb1, hb2 = modm.autodirectact("set_hour", "4"), modm.autodirectact("set_hour", "24"), modm.autodirectact("set_hour", "-1")
	check("modules autodirectact set_hour validates 0..23 and persists",
		hok and hok.success == true and hok.ok == true and hok.run_hour == 4 and hb1.success == false and hb2.success == false)

	local dry_lines = {}
	for i = 1, 25 do dry_lines[i] = "dry line " .. i end
	write_all(dir .. "/autodirect-dry.log", table.concat(dry_lines, "\n") .. "\n")
	modm.autodirectact("set_enabled", "1")
	local ad2 = modm.autodirectview()
	check("modules autodirectview returns enabled, run_hour, and dry_run tail (20 lines + mtime)",
		ad2 and ad2.enabled == true and ad2.run_hour == 4 and ad2.dry_run.running == false
		and type(ad2.dry_run.ts) == "number" and ad2.dry_run.ts > 0
		and #ad2.dry_run.log == 20 and ad2.dry_run.log[1] == "dry line 6" and ad2.dry_run.log[20] == "dry line 25")
	modm.autodirectact("set_enabled", "0")
	check("modules _is_autodirect_cmdline matches real zora-autodirect invocations and ignores log-file args",
		modm._is_autodirect_cmdline("/bin/sh\0/usr/sbin/zora-autodirect\0dry\0") == true
		and modm._is_autodirect_cmdline("/usr/sbin/zora-autodirect\0run\0") == true
		and modm._is_autodirect_cmdline("busybox\0sh\0/usr/sbin/zora-autodirect\0dry\0") == true
		and modm._is_autodirect_cmdline("grep\0-rnE\0foo\0/tmp/zora-autodirect-dry.log\0") == false
		and modm._is_autodirect_cmdline("ash\0-c\0cat /tmp/zora-autodirect-dry.log\0") == false
		and modm._is_autodirect_cmdline("") == false)

	local bset = modm.proxybudgetset('{"kind":"node","name":"HK-01","mult":2,"limit_gb":100}')
	check("modules proxybudgetset persists node budget", bset and bset.success == true and bset.entry and bset.entry.mult == 2 and bset.entry.limit_gb == 100)
	local hk_n = by_key((modm.proxyledger() or {}).nodes, "name")["HK-01"]
	check("modules proxyledger computes effective_bytes == bytes * 2",
		hk_n ~= nil and hk_n.bytes == 5000 and hk_n.effective_bytes == 10000 and hk_n.limit_gb == 100)

	local ps1, ps2, psf, pso = modm.proxyselect("", "HK-01"), modm.proxyselect("Proxy", "bad\rnode"), modm.proxyselect("FailGrp", "HK-01"), modm.proxyselect("Proxy", "HK-01")
	check("modules proxyselect validates inputs & propagates engine result",
		ps1.success == false and ps2.success == false and psf.success == false and psf.error == "rejected"
		and pso.success == true and pso.group == "Proxy" and pso.node == "HK-01" and pso.engine == "openclash")
	mock_eng = { engine = "none", label = "未启用" }
	check("modules proxyselect fails cleanly when engine=none", modm.proxyselect("Proxy", "HK-01").success == false)

	-- 6b. Bug 1: pseudo-node detection & GB byte-unit false-positive rejection (6 checks)
	check("is_info_pseudo_node flags Traffic: 64.75 GB / 200 GB", modm.is_info_pseudo_node("Traffic: 64.75 GB / 200 GB") == true)
	check("is_info_pseudo_node flags 剩余流量：270.75 GB", modm.is_info_pseudo_node("剩余流量：270.75 GB") == true)
	check("is_info_pseudo_node flags 套餐到期 / 官网 / Expire:",
		modm.is_info_pseudo_node("套餐到期：2027-01-01") == true
		and modm.is_info_pseudo_node("官网：example.com") == true
		and modm.is_info_pseudo_node("Expire: 2027-01-01") == true)
	check("is_info_pseudo_node ignores real node", modm.is_info_pseudo_node("🇬🇧英国") == false and modm.is_info_pseudo_node("acck_tyo") == false)
	check("infer_node_cc does NOT match 200 GB or 64.75GB as GB",
		modm.infer_node_cc("Traffic: 64.75 GB / 200 GB") == "" and modm.infer_node_cc("剩余流量：270.75 GB") == "" and modm.infer_node_cc("Node 64.75GB") == "")
	check("infer_node_cc matches real GB/UK/IATA/country nodes",
		modm.infer_node_cc("[GB] 01") == "GB" and modm.infer_node_cc("GB-01") == "GB" and modm.infer_node_cc("GB01") == "GB"
		and modm.infer_node_cc("United Kingdom | 01") == "GB" and modm.infer_node_cc("🇬🇧英国") == "GB"
		and modm.infer_node_cc("acck_tyo") == "JP" and modm.infer_node_cc("zgo_osa") == "JP")
end)

-- ---------- 7. zora.presence ----------
with_tmpdir(function(dir)
	local t0 = 1766450000
	local slot2h = math.floor(t0 / 900) * 900 - 7200
	local h2h, h1h = os.date("%Y-%m-%d %H", slot2h), os.date("%Y-%m-%d %H", slot2h + 3600)
	local p_hist = dir .. "/traffic_history.json"
	jsonm.save(dir .. "/known_devices.json", {
		["aa:bb:cc:dd:ee:01"] = { first = t0 - 100000, assumed = false },
		["aa:bb:cc:dd:ee:02"] = { first = t0 - 50000, assumed = false },
	})
	jsonm.save(p_hist, {
		hours = {
			[h2h] = { du = 1000, dd = 9000, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 1000, 9000, 0, 0 }, ["192.168.1.20"] = { 100, 200, 0, 0 } } },
			[h1h] = { du = 500, dd = 5000, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 500, 5000, 0, 0 } } },
		},
		days = {},
	})
	jsonm.save(dir .. "/zora-traffic-live.json", {
		ts = t0, dt = 2, bps = { ["192.168.1.10"] = { du = 500, dd = 2000, pu = 0, pd = 0 } }, conns = { ["192.168.1.10"] = 6 },
	})
	local mdevs = {
		{ mac = "aa:bb:cc:dd:ee:01", ip = "192.168.1.10", host = "MacBook", vendor = "Apple", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.20", host = "Echo", vendor = "Amazon", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:03", ip = "192.168.1.30", host = "Phone", vendor = "Apple", blocked = false },
	}
	local mneigh, mnow = "", t0
	local probe_fn, probed = make_l2_probe({})
	presm.setup(make_mock_deps(dir, {
		HIST_TMP = p_hist, HIST_FILE = p_hist,
		collect_devices_lite = function() return mdevs end,
		read_neigh = function() return mneigh end,
		probe_l2_batch = probe_fn,
		now_fn = function() return mnow end,
	}))

	mneigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:02 STALE\n192.168.1.30 lladdr aa:bb:cc:dd:ee:03 FAILED\n"
	local pv0 = presm.view(t0)
	check("presence view initializes & returns 96 slots", pv0 and pv0.success == true and pv0.slot_sec == 900 and pv0.slot_count == 96 and pv0.end_ts - pv0.start_ts == 95 * 900)
	local dm0 = by_key(pv0.devices, "mac")
	local d1, d2, d3 = dm0["aa:bb:cc:dd:ee:01"], dm0["aa:bb:cc:dd:ee:02"], dm0["aa:bb:cc:dd:ee:03"]
	check("presence cold boot marks REACHABLE active & STALE online, ignores FAILED",
		d1 and d1.online and d1.active and #d1.slots == 96 and d1.slots[96] == 2
		and d2 and d2.online and d2.slots[96] == 1 and d3 and d3.online == false and d3.slots[96] == 0)
	local idx2h = math.floor((slot2h - pv0.start_ts) / 900) + 1
	check("presence backfills past slots from traffic_history.json (2 for >=4KB, 1 for <4KB)",
		d1.slots[idx2h] == 2 and d2.slots[idx2h] == 1 and d1.bytes_24h > 0)

	local inf1, inf2, inf2_ev = 0, 0, nil
	for _, ev in ipairs(pv0.events or {}) do
		if ev.inferred == true and ev.mac == "aa:bb:cc:dd:ee:01" then inf1 = inf1 + 1 end
		if ev.inferred == true and ev.mac == "aa:bb:cc:dd:ee:02" then inf2 = inf2 + 1; inf2_ev = ev end
	end
	check("presence transition-only backfill skips always-online .10 & infers .20 offline flip",
		inf1 == 0 and inf2 == 1 and inf2_ev and inf2_ev.kind == "offline" and inf2_ev.duration_s == 3600)

	mnow = t0 + 60
	mneigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:02 FAILED\n"
	presm.sample(mnow)
	local pv1, live_ev1 = presm.view(mnow), 0
	for _, ev in ipairs(pv1.events or {}) do if ev.inferred ~= true then live_ev1 = live_ev1 + 1 end end
	check("presence 90s hysteresis holds .20 online at +60s", by_key(pv1.devices, "mac")["aa:bb:cc:dd:ee:02"].online == true and live_ev1 == 0)

	mnow = t0 + 95
	mneigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:02 STALE\n192.168.1.30 lladdr aa:bb:cc:dd:ee:03 REACHABLE\n"
	presm.sample(mnow); presm.sample(t0 + 98)
	check("presence 10s min interval guard skips rapid sample at +98s", load_j(dir .. "/zora-presence.json").last_sample == mnow)
	check("presence holds .20 online after 1st L2 probe miss",
		by_key(presm.view(mnow).devices, "mac")["aa:bb:cc:dd:ee:02"].online == true and (probed["192.168.1.20"] or 0) == 1)

	mnow = t0 + 110; presm.sample(mnow)
	local pv2 = presm.view(mnow)
	local dm2, ev_on30, ev_off20 = by_key(pv2.devices, "mac"), nil, nil
	for _, ev in ipairs(pv2.events or {}) do
		if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:03" and ev.kind == "online" then ev_on30 = ev end
		if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:02" and ev.kind == "offline" then ev_off20 = ev end
	end
	check("presence marks .20 offline after 2 L2 probe misses (ts=last_seen) & emits online/offline events",
		dm2["aa:bb:cc:dd:ee:02"].online == false and dm2["aa:bb:cc:dd:ee:03"].online == true
		and ev_on30 and ev_on30.ts == t0 + 95 and ev_on30.vendor == "Apple"
		and ev_off20 and ev_off20.ts == t0 and ev_off20.vendor == "Amazon")

	mnow = t0 + 900
	mneigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:02 REACHABLE\n192.168.1.30 lladdr aa:bb:cc:dd:ee:03 REACHABLE\n"
	presm.sample(mnow)
	local pv3, ev_rec = presm.view(mnow), nil
	local dm3 = by_key(pv3.devices, "mac")
	for _, ev in ipairs(pv3.events or {}) do
		if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:02" and ev.kind == "online" then ev_rec = ev end
	end
	check("presence reconnect event computes offline_since duration_s=900", ev_rec and ev_rec.ts == mnow and ev_rec.duration_s == 900)
	check("presence classifies always_online & reports steady_online / flapped_devices",
		dm3["aa:bb:cc:dd:ee:01"].always_online == true and dm3["aa:bb:cc:dd:ee:02"].always_online == false
		and pv3.summary and pv3.summary.steady_online == 1 and pv3.summary.flapped_devices == 2)

	-- 7b. Quiet STALE wired server answering L2 probe stays online; disconnected fails cleanly
	local wdevs = {
		{ mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.10", host = "PVE", vendor = "Proxmox", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:20", ip = "192.168.1.20", host = "QNAP", vendor = "QNAP", blocked = false },
	}
	local wnow, wneigh = t0 + 3600, "192.168.1.10 lladdr aa:bb:cc:dd:ee:10 REACHABLE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:20 REACHABLE\n"
	local wprobe, wprobed = make_l2_probe({ ["192.168.1.10"] = true })
	presm.setup(make_mock_deps(dir, {
		PRESENCE_TMP = dir .. "/zora-presence-l2.json", PRESENCE_FILE = dir .. "/presence-l2.json",
		LIVE_FILE = dir .. "/no-live.json", HIST_TMP = dir .. "/no-hist.json", HIST_FILE = dir .. "/no-hist.json",
		collect_devices_lite = function() return wdevs end,
		read_neigh = function() return wneigh end, probe_l2_batch = wprobe, now_fn = function() return wnow end,
	}))
	presm.sample(wnow)
	wneigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:10 STALE\n192.168.1.20 lladdr aa:bb:cc:dd:ee:20 STALE\n"
	for _, dt in ipairs({ 100, 15, 100 }) do wnow = wnow + dt; presm.sample(wnow) end
	local pvl = presm.view(wnow)
	local l2m, pve_ev, qnap_off = by_key(pvl.devices, "mac"), 0, 0
	for _, ev in ipairs(pvl.events or {}) do
		if ev.mac == "aa:bb:cc:dd:ee:10" then pve_ev = pve_ev + 1 end
		if ev.mac == "aa:bb:cc:dd:ee:20" and ev.kind == "offline" then qnap_off = qnap_off + 1 end
	end
	check("presence keeps quiet STALE wired PVE online via L2 probe with 0 false offline events",
		l2m["aa:bb:cc:dd:ee:10"].online == true and l2m["aa:bb:cc:dd:ee:10"].last_seen == wnow
		and l2m["aa:bb:cc:dd:ee:10"].slots[96] >= 1 and (wprobed["192.168.1.10"] or 0) >= 2 and pve_ev == 0)
	check("presence marks disconnected QNAP offline cleanly after 2 consecutive L2 probe misses",
		l2m["aa:bb:cc:dd:ee:20"].online == false and (wprobed["192.168.1.20"] or 0) == 2 and qnap_off == 1)
end)

-- ---------- 8. zora.version & zora.system (semver + current_version + hot update guards) ----------
with_tmpdir(function(dir)
	check("zora.version returns 4.4.0", verm == "4.4.0")
	check("compare_semver equal without/with v",
		sysm.compare_semver("3.1.0", "3.1.0") == 0 and sysm.compare_semver("v3.1.0", "3.1.0") == 0 and sysm.compare_semver("3.1.0", "v3.1.0") == 0)
	check("compare_semver less/greater across minor/patch/multi-digit",
		sysm.compare_semver("3.1.0", "v3.2.0") == -1 and sysm.compare_semver("3.10.0", "3.2.0") == 1
		and sysm.compare_semver("3.1.0", "3.1.1") == -1 and sysm.compare_semver("4.0.0", "3.9.9") == 1)

	local ver_f, st_f, chk_f = dir .. "/version", dir .. "/update-status.json", dir .. "/update-check.json"
	local base_sdeps = { read_all = read_all, load_json_map = jsonm.load, save_json_map = jsonm.save }
	sysm.setup({ version_file = ver_f, update_status_file = st_f, update_check_cache = chk_f, deps = base_sdeps })
	check("current_version falls back to zora.version when version file missing", sysm.current_version() == "4.4.0")
	write_all(ver_f, "  3.2.1 \n")
	check("current_version reads and trims version file", sysm.current_version() == "3.2.1")
	write_all(ver_f, "   \n")
	check("current_version falls back to 4.4.0 when version file is blank", sysm.current_version() == "4.4.0")
	local ust = sysm.updatestatus()
	check("updatestatus returns idle + current when status file absent",
		ust and ust.success == true and ust.state == "idle" and ust.current == "4.4.0")
	check("updateapply rejects shell injection version tags",
		sysm.updateapply("3.2.0; rm -rf /").success == false and sysm.updateapply("$(id)").success == false)

	-- 8b. updatecheck redirect fallback on GitHub API 403 rate limit
	local m_code, m_body, m_red = "403", "", ""
	sysm.setup({
		version_file = ver_f, update_status_file = st_f, update_check_cache = chk_f,
		deps = {
			read_all = function(p)
				if p:find("zora-upd-code.", 1, true) then return m_code end
				if p:find("zora-upd-api.", 1, true) then return m_body end
				if p:find("zora-upd-red.", 1, true) then return m_red end
				return read_all(p)
			end,
			load_json_map = jsonm.load, save_json_map = jsonm.save,
		},
	})
	local u1, u2, u3, u4
	with_exec(function() return 0 end, function()
		m_red = "302 https://github.com/rheatin/zora/releases/tag/v9.9.9\n"; u1 = sysm.updatecheck(true)
		m_red = "302 https://github.com/rheatin/zora/releases/tag/v4.4.0\n"; u2 = sysm.updatecheck(true)
		m_red = "302 https://github.com/rheatin/zora/releases\n"; u3 = sysm.updatecheck(true)
		m_red = "000 \n"; u4 = sysm.updatecheck(true)
	end)
	check("updatecheck 403 falls back to redirect & detects newer version",
		u1 and u1.status == "update_available" and u1.has_update == true and u1.latest == "9.9.9" and u1.tag_name == "v9.9.9"
		and u1.html_url == "https://github.com/rheatin/zora/releases/tag/v9.9.9"
		and u1.tarball_url == "https://github.com/rheatin/zora/releases/download/v9.9.9/zora-9.9.9.tar.gz"
		and u1.sha_url == "https://github.com/rheatin/zora/releases/download/v9.9.9/zora-9.9.9.tar.gz.sha256")
	check("updatecheck 403 redirect same version reports up_to_date", u2 and u2.status == "up_to_date" and u2.has_update == false and u2.latest == "4.4.0")
	check("updatecheck 403 redirect to /releases reports no_release", u3 and u3.status == "no_release" and u3.has_update == false)
	check("updatecheck 403 with unreachable redirect reports offline HTTP 403", u4 and u4.status == "offline" and u4.error == "HTTP 403")

	-- 8c. Bing daily wallpaper get & refresh
	local today_ymd = os.date("%Y%m%d")
	local bing_api = jsonc.stringify({ images = { { startdate = today_ymd, url = "/th?id=OHR.Test_ZH-CN1234_1920x1080.jpg", title = "Alpine Dawn", copyright = "Alpine Dawn (© Test)" } } })
	local bing_bytes, bing_cnt = "\255\216\255\224" .. string.rep("A", 24000), 0
	sysm.setup({
		bing_img = dir .. "/bing-daily.jpg", bing_meta = dir .. "/bing.json", bing_cache = dir .. "/zora-bing.json",
		deps = {
			read_all = function(p) return p:find("zora-bing-api.", 1, true) and bing_api or read_all(p) end,
			load_json_map = jsonm.load, save_json_map = jsonm.save,
		},
	})
	local wp0 = sysm.wallpaper_get()
	check("wallpaper_get reports ready=false when image missing", wp0 and wp0.success == true and wp0.ready == false and wp0.url == "")
	local wp1, wp2, wp3, cnt_cached, wpg1, wpg2
	with_exec(function(cmd)
		if type(cmd) == "string" and cmd:find("curl ", 1, true) and cmd:find("bing-daily.jpg.tmp.", 1, true) then
			bing_cnt = bing_cnt + 1
			local outp = cmd:match("%-o%s+'([^']+)'")
			if outp and bing_bytes then write_all(outp, bing_bytes, true) end
		end
		return 0
	end, function()
		wp1 = sysm.wallpaper_refresh(false)
		wp2 = sysm.wallpaper_refresh(false)
		cnt_cached = bing_cnt
		wpg1 = sysm.wallpaper_get()
		bing_bytes = "NOTAJPEG"
		wp3 = sysm.wallpaper_refresh(true)
		wpg2 = sysm.wallpaper_get()
	end)
	check("wallpaper_refresh installs valid JPEG, writes meta, and caches for 6h",
		wp1 and wp1.success == true and wp1.ready == true and wp1.cached == false and wp1.title == "Alpine Dawn" and wp1.startdate == today_ymd
		and wp2 and wp2.success == true and wp2.cached == true and cnt_cached == 1
		and wpg1 and wpg1.ready == true and wpg1.url == ("/luci-static/zora/bing-daily.jpg?d=" .. today_ymd))
	check("wallpaper_refresh rejects invalid JPEG and preserves existing good wallpaper",
		wp3 and wp3.success == false and wpg2 and wpg2.ready == true and wpg2.title == "Alpine Dawn")
	sysm.setup({})
end)

-- ---------- 9. zora.domains (ujail inode-preserving render_hosts + /tmp/hosts mirror + allowlist) ----------
with_tmpdir(function(dir)
	check("domains.is_token accepts valid hostnames & rejects bad tokens",
		domm.is_token("ad.doubleclick.net") == true and domm.is_token("com") == false
		and domm.is_token("1.2.3.4") == false and domm.is_token("router.lan") == false and domm.is_token("bad host.com") == false)

	local dom_f, dom_h, live_d = dir .. "/domains.json", dir .. "/domainblock.hosts", dir .. "/tmp_hosts"
	os.execute("mkdir -p " .. live_d .. " 2>/dev/null")
	local live_h = live_d .. "/zora-domainblock.hosts"
	domm.setup(make_mock_deps(dir, { domain_file = dom_f, hosts = dom_h, live_hosts_dir = live_d }))

	jsonm.save(dom_f, { enabled = true, names = { ["ad.example.test"] = { since = 1, source = "manual" } } })
	local r1 = domm.render_hosts()
	local ino1, bm1, bl1 = nfs.stat(dom_h, "ino"), read_all(dom_h) or "", read_all(live_h) or ""
	check("domains.render_hosts writes main + live_hosts_dir files with no leftover tmp",
		r1 == true and ino1 ~= nil and (os.execute("ls " .. live_d .. "/.zora-domainblock.*.tmp >/dev/null 2>&1") == 0) == false
		and bm1:find("0.0.0.0 ad.example.test\n", 1, true) ~= nil and bm1:find(":: ad.example.test\n", 1, true) ~= nil
		and bl1:find("0.0.0.0 ad.example.test\n", 1, true) ~= nil and bl1:find(":: ad.example.test\n", 1, true) ~= nil)

	jsonm.save(dom_f, { enabled = true, names = { ["ad.example.test"] = { since = 1, source = "manual" }, ["tracker.example.test"] = { since = 2, source = "manual" } } })
	local r2 = domm.render_hosts()
	check("domains.render_hosts preserves main file inode across updates (ujail safe)",
		r2 == true and nfs.stat(dom_h, "ino") == ino1
		and (read_all(dom_h) or ""):find("0.0.0.0 tracker.example.test\n", 1, true) ~= nil
		and (read_all(live_h) or ""):find("0.0.0.0 tracker.example.test\n", 1, true) ~= nil)

	jsonm.save(dom_f, { enabled = false, names = { ["ad.example.test"] = { since = 1, source = "manual" } } })
	local r3 = domm.render_hosts()
	check("domains.render_hosts preserves inode & clears both files when disabled",
		r3 == true and nfs.stat(dom_h, "ino") == ino1
		and (read_all(dom_h) or ""):find("0.0.0.0", 1, true) == nil and (read_all(live_h) or ""):find("0.0.0.0", 1, true) == nil)

	-- 9b. Persistent Domain Allowlist
	local hup = 0
	with_sys({ call = function(cmd) if type(cmd) == "string" and cmd:find("kill -HUP", 1, true) then hup = hup + 1 end return 0 end }, function()
		jsonm.save(dom_f, {
			enabled = true,
			names = {
				["t.co"] = { since = 100, source = "feed", feed = "19", note = "feed: Peter Lowe" },
				["ads.doubleclick.net"] = { since = 200, source = "feed", feed = "19", note = "feed: Peter Lowe" },
				["tracker.t.co.example.org"] = { since = 300, source = "manual" },
			},
		})
		local lpre = domm.list("T.CO")
		check("domains.list(q) performs case-insensitive substring search and ranks exact match first",
			lpre and lpre.success and lpre.count == 3 and #lpre.items == 2 and lpre.items[1].domain == "t.co" and lpre.allow_count == 0)

		local ral = domm.allow_add("  T.CO. ", "Twitter")
		local bal, ball, stal = read_all(dom_h) or "", read_all(live_h) or "", domm.load()
		check("domains.allow_add shadows feed t.co in names, stores in allow, and omits from hosts",
			ral and ral.success and ral.name == "t.co" and ral.removed_block and ral.count == 3 and ral.allow_count == 1
			and stal.names["t.co"] and stal.names["t.co"].source == "feed" and stal.allow["t.co"] and stal.allow["t.co"].note == "Twitter"
			and bal:find("0.0.0.0 t.co\n", 1, true) == nil and bal:find("0.0.0.0 ads.doubleclick.net\n", 1, true) ~= nil
			and ball:find("0.0.0.0 t.co\n", 1, true) == nil and hup >= 1)

		stal.names["t.co"] = { since = 999, source = "feed", feed = "19" }
		domm.save(stal); domm.render_hosts()
		local bdef = read_all(dom_h) or ""
		check("domains.render_hosts skips any domain present in allow even if present in names",
			bdef:find("0.0.0.0 t.co\n", 1, true) == nil and bdef:find(":: t.co\n", 1, true) == nil)
		stal.names["t.co"] = nil; domm.save(stal)

		feedm.setup(make_mock_deps(dir, { MAX_DOMAINS = 20000, load_domains = domm.load, save_domains = domm.save }))
		local chg = feedm.merge_feed_domains({ id = 19, name = "Peter Lowe Ad Servers" },
			{ ["t.co"] = true, ["ads.doubleclick.net"] = true, ["new-ad.example.net"] = true }, 500)
		local saf = domm.load()
		check("feeds.merge_feed_domains shadows allowed t.co while adding other feed domains",
			chg == 2 and saf.names["t.co"] == "19" and domm.entry_meta(saf.names["t.co"]).source == "feed"
			and saf.names["new-ad.example.net"] == "19" and saf.allow["t.co"] ~= nil)

		local lpost = domm.list("t.co")
		local tco = by_key(lpost.items, "domain")["t.co"]
		check("domains.list returns allow & allow_count and marks shadowed t.co as allowed",
			lpost and lpost.allow_count == 1 and #lpost.allow == 1 and lpost.allow[1].name == "t.co"
			and lpost.allow[1].note == "Twitter" and tco and tco.allowed == true and tco.shadowed == true)

		local rdel = domm.allow_del("t.co")
		check("domains.allow_del removes domain from allow",
			rdel and rdel.success and rdel.name == "t.co" and rdel.allow_count == 0 and domm.load().allow["t.co"] == nil)

		domm.allow_add("t.co", "temp")
		local rblk = domm.add("t.co")
		local sblk = domm.load()
		check("domains.add clears allow so explicit manual block wins",
			rblk and rblk.success and sblk.allow["t.co"] == nil and sblk.names["t.co"] ~= nil
			and (read_all(dom_h) or ""):find("0.0.0.0 t.co\n", 1, true) ~= nil)
		check("domains.allow_add rejects invalid domain tokens", domm.allow_add("not_a_domain").success == false)
	end)
end)

-- ---------- 10. zora.traffic.devicetraffic & STUN ----------
with_tmpdir(function(dir)
	local dt_hist, dt_live, stun_f = dir .. "/hist.json", dir .. "/live.json", dir .. "/stun.json"
	local dt_now = mk_ts(2026, 6, 15, 14, 30, 0)
	trm.setup(make_mock_deps(dir, { HIST_TMP = dt_hist, HIST_FILE = dt_hist, LIVE_FILE = dt_live, STUN_CACHE = stun_f, now_fn = function() return dt_now end }))

	local all_bad = true
	for _, bip in ipairs({ "", "   ", "not-an-ip", "192.168.1.999", "192.168.1.10/24", "2001:db8::1", 123 }) do
		local r = trm.devicetraffic(bip)
		if not (type(r) == "table" and r.ok == false and r.error == "invalid ip" and #r.days == 0 and #r.hours == 0 and #r.available_days == 0) then all_bad = false end
	end
	local r_nil = trm.devicetraffic(nil)
	check("traffic.devicetraffic rejects invalid IPs with ok=false and empty arrays",
		all_bad and r_nil and r_nil.ok == false and #r_nil.days == 0 and #r_nil.hours == 0 and #r_nil.available_days == 0)

	jsonm.save(dt_hist, {
		updated = dt_now,
		days = {
			["2026-06-15"] = { du = 50, dd = 50, pu = 0, pd = 0, dev = { ["192.168.1.99"] = { 50, 50, 0, 0 } } },
			["2026-06-14"] = { du = 100, dd = 200, pu = 300, pd = 400, dev = { ["192.168.1.10"] = { 100, 200, 300, 400 } } },
			["2026-06-13"] = { du = 10, dd = 20, pu = 0, pd = 0, dev = { ["192.168.1.99"] = { 10, 20, 0, 0 } } },
			["2026-06-01"] = { du = 50, dd = 60, pu = 70, pd = 80, dev = { ["192.168.1.10"] = { 50, 60, 70, 80 } } },
		},
		hours = {
			["2026-06-15 10"] = { dev = { ["192.168.1.10"] = { 5, 10, 15, 20 } } },
			["2026-06-14 15"] = { dev = { ["192.168.1.10"] = { 60, 120, 200, 200 } } },
			["2026-06-14 09"] = { dev = { ["192.168.1.99"] = { 10, 10, 0, 0 } } },
			["2026-06-14 08"] = { dev = { ["192.168.1.10"] = { 40, 80, 100, 200 } } },
		},
	})
	local ra = trm.devicetraffic(" 192.168.1.10 ")
	check("traffic.devicetraffic returns metadata & retention",
		ra and ra.ok and ra.ip == "192.168.1.10" and ra.today == "2026-06-15" and ra.now_hour == "14" and ra.retention.days == 30 and ra.retention.hours == 168)
	check("traffic.devicetraffic sorts days descending, includes today even if 0, skips absent past days",
		#ra.days == 3 and ra.days[1].day == "2026-06-15" and ra.days[1].total == 0
		and ra.days[2].day == "2026-06-14" and ra.days[2].direct == 300 and ra.days[2].proxy == 700
		and ra.days[2].up == 400 and ra.days[2].dn == 600 and ra.days[2].total == 1000
		and ra.days[3].day == "2026-06-01" and ra.days[3].total == 260)
	check("traffic.devicetraffic returns available_days descending from hist.hours",
		#ra.available_days == 2 and ra.available_days[1] == "2026-06-15" and ra.available_days[2] == "2026-06-14")
	check("traffic.devicetraffic returns all non-zero hours ascending when day omitted",
		#ra.hours == 3 and ra.hours[1].key == "2026-06-14 08" and ra.hours[1].day == "2026-06-14" and ra.hours[1].hour == "08"
		and ra.hours[1].direct == 120 and ra.hours[1].proxy == 300 and ra.hours[1].up == 140 and ra.hours[1].dn == 280 and ra.hours[1].total == 420
		and ra.hours[2].key == "2026-06-14 15" and ra.hours[2].total == 580 and ra.hours[3].key == "2026-06-15 10" and ra.hours[3].total == 50)
	local rd = trm.devicetraffic("192.168.1.10", " 2026-06-14 ")
	check("traffic.devicetraffic filters hours by day (including 0-byte existing buckets)",
		rd and rd.ok and #rd.hours == 3 and rd.hours[1].total == 420 and rd.hours[2].key == "2026-06-14 09" and rd.hours[2].total == 0 and rd.hours[3].total == 580 and #rd.available_days == 2)
	local ro = trm.devicetraffic("192.168.1.10", "2026-06-01")
	check("traffic.devicetraffic returns empty hours for daily-only day", ro and ro.ok and #ro.hours == 0 and #ro.days == 3)

	-- 10b. STUN verdict cache persistence in tmpfs & surfacing in syshealth().gateway.stun
	dt_now = dt_now + 120
	local sh0 = trm.syshealth()
	check("traffic.syshealth omits gateway.stun when cache file is absent", sh0 and sh0.success and type(sh0.gateway) == "table" and sh0.gateway.stun == nil)

	local function run_stun(payload)
		local raw = jsonc.stringify(payload)
		return with_exec(function(cmd)
			local outp = type(cmd) == "string" and cmd:match(">%s+'([^']+)'") or nil
			if outp then write_all(outp, raw) end
			return 0
		end, trm.stuncheck)
	end
	local st1 = run_stun({
		success = true, local_port = 45678, ok = true, fullcone = true, verdict = "EIM / Fullcone consistent", unique_ports = 1, unique_ips = 1,
		results = {
			{ server = "stun1:3478", region = "CN", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun2:3478", region = "CN", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun3:3478", region = "CN", ok = false, mapped = "", ip = "", port = 0, error = "timed out" },
			{ server = "stun4:3478", region = "INTL", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun5:3478", region = "INTL", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun6:19302", region = "INTL", ok = false, mapped = "", ip = "", port = 0, error = "timed out" },
		},
	})
	check("traffic.stuncheck attaches ts/ok_count/total_count and saves compact tmpfs cache",
		st1 and st1.success and st1.ts == dt_now and st1.ok_count == 4 and st1.total_count == 6)
	local gs = (trm.syshealth().gateway or {}).stun
	check("traffic.syshealth surfaces cached STUN verdict on gateway.stun",
		type(gs) == "table" and gs.ok and gs.fullcone and gs.verdict == "EIM / Fullcone consistent"
		and gs.ok_count == 4 and gs.total_count == 6 and gs.proxied_count == 0
		and gs.unique_ports == 1 and gs.unique_ips == 1 and gs.local_port == 45678 and gs.ts == dt_now and gs.results == nil)

	local stp = run_stun({
		success = true, local_port = 45679, wan_ip = "116.1.2.3", ok = true, fullcone = true, verdict = "EIM / Fullcone consistent",
		unique_ports = 1, unique_ips = 1, ok_count = 4, total_count = 5, proxied_count = 1,
		results = {
			{ server = "stun.chat.bilibili.com:3478", region = "CN", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.miwifi.com:3478", region = "CN", ok = false, mapped = "", ip = "", port = 0, proxied = false, error = "timed out" },
			{ server = "stun.douyucdn.cn:18000", region = "CN", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.voipbuster.com:3478", region = "INTL", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.cloudflare.com:3478", region = "INTL", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.l.google.com:19302", region = "INTL", ok = true, mapped = "34.1.2.3:61000", ip = "34.1.2.3", port = 61000, proxied = true, error = "" },
		},
	})
	local gsp = (trm.syshealth().gateway or {}).stun
	check("traffic.stuncheck persists proxied_count=1 and direct ok_count/total_count in tmpfs cache",
		stp and stp.fullcone and stp.ok_count == 4 and stp.total_count == 5 and stp.proxied_count == 1
		and stp.cn_ok == 2 and stp.intl_ok == 3 and gsp and gsp.fullcone and gsp.proxied_count == 1
		and gsp.ok_count == 4 and gsp.total_count == 5 and gsp.cn_ok == 2 and gsp.intl_ok == 3)

	jsonm.save(stun_f, { ts = dt_now, verdict = "" })
	check("traffic.syshealth ignores cached STUN entry with empty verdict", (trm.syshealth().gateway or {}).stun == nil)
	trm.setup({})
end)

-- ---------- 11. IP/CIDR classification, alias labels & geosite manual preservation ----------
with_tmpdir(function(dir)
	local cls_apps = {
		seq = 2,
		apps = {
			{ id = 1, name = "APPLE-CN", class = "other", feed = "7", generic = true,
			  sigs = { { proto = "tcp", dport = "", host = "apple.com.cn", dict = "" }, { proto = "tcp", dport = "", host = "appleconnect.apple.com", dict = "" } } },
			{ id = 2, name = "APPLE", class = "other", feed = "7", generic = true,
			  sigs = { { proto = "tcp", dport = "", host = "apple.com", dict = "" } } },
		},
	}
	local learned, idx_inv = {}, 0
	appsm.setup(make_mock_deps(dir, {
		load_apps = function() return cls_apps end,
		save_apps = function(d) cls_apps = d; return true end,
		learn_app_ip = function(app, ip) learned[#learned + 1] = app .. "|" .. ip end,
		invalidate_idx = function() idx_inv = idx_inv + 1 end,
	}))

	-- 11a-b. sigadd IP/CIDR validation, upgrade, dedup & bare IP promotion
	check("sigadd rejects invalid and private/LAN IPs and CIDRs",
		appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "not-an-ip").success == false
		and appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "192.168.1.50").success == false
		and appsm.sigadd("APPLE-CN", "", "", "", "10.0.0.0/8").success == false)

	local r_ih = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "114.94.64.6")
	local found_ac, ac_cnt = nil, 0
	for _, s in ipairs((appsm.siglist("APPLE-CN").sigs) or {}) do
		if s.host == "appleconnect.apple.com" then found_ac = s; ac_cnt = ac_cnt + 1 end
	end
	check("sigadd with ip + host stores manual=true, ip, host, upgrades host-only sig, learns IP & invalidates IDX",
		r_ih.success and ac_cnt == 1 and found_ac and found_ac.ip == "114.94.64.6" and found_ac.manual == true
		and learned[1] == "APPLE-CN|114.94.64.6" and idx_inv >= 1)
	local r_dup = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "114.94.64.6")
	check("sigadd deduplicates identical ip + host sig", r_dup.success and r_dup.count == r_ih.count)

	local r_prom = appsm.sigadd("APPLE-CN", "", "", "114.94.64.7", "")
	local r_cidr = appsm.sigadd("APPLE-CN", "", "", "17.253.0.0/16", "")
	local sl2 = by_key(appsm.siglist("APPLE-CN").sigs, "ip")
	check("sigadd promotes bare IPv4 & CIDR typed into host into ip with empty host",
		r_prom.success and sl2["114.94.64.7"] and sl2["114.94.64.7"].host == "" and sl2["114.94.64.7"].manual == true
		and r_cidr.success and sl2["17.253.0.0/16"] and sl2["17.253.0.0/16"].host == "" and sl2["17.253.0.0/16"].manual == true)
	check("sigadd accepts CIDR + alias host", appsm.sigadd("APPLE-CN", "", "", "cdn.apple-cn.example", "114.94.64.0/24").success == true)

	-- 11c. feeds.merge_geosite preserves manual/IP sigs & prunes CHINA-LIST
	cls_apps.apps[#cls_apps.apps + 1] = { id = 3, name = "CHINA-LIST", class = "other", feed = "7", generic = true, sigs = { { proto = "tcp", dport = "", host = "cn", dict = "" } } }
	feedm.setup({ load_apps = function() return cls_apps end, save_apps = function(d) cls_apps = d; return true end })
	local _, updated, skipped = feedm.merge_geosite({ id = 7, cls = "other" }, {
		["APPLE-CN"] = { "apple.com.cn", "new-feed.apple.cn" }, ["APPLE"] = { "apple.com" }, ["CHINA-LIST"] = { "cn", "qq.com", "baidu.com" },
	})
	local has_nf, has_mip, has_pip = false, false, false
	for _, s in ipairs((appsm.siglist("APPLE-CN").sigs) or {}) do
		if s.host == "new-feed.apple.cn" then has_nf = true end
		if s.ip == "114.94.64.6" and s.host == "appleconnect.apple.com" and s.manual == true then has_mip = true end
		if s.ip == "114.94.64.7" and s.manual == true then has_pip = true end
	end
	check("feeds.merge_geosite refreshes feed domains while preserving manual/IP sigs", updated == 2 and has_nf and has_mip and has_pip)
	check("feeds.merge_geosite skips CHINA-LIST and prunes previously imported CHINA-LIST",
		skipped == 1 and by_key(cls_apps.apps, "name")["CHINA-LIST"] == nil)

	-- 11d. Real zora.core IDX.build / classify_flow / IDX.ip_alias
	local core_fn, core_err = loadfile("./root/usr/libexec/rpcd/zora.core")
	check("zora.core compiles cleanly under Lua 5.1", core_fn ~= nil and core_err == nil)
	local loader, lerr, slice = build_classify_harness("zora_classify_harness")
	check("zora.core classify_flow block located for harness", slice ~= nil)
	check("zora.core classify_flow harness compiles", loader ~= nil and lerr == nil)
	if loader then
		local IDX_t, classify_fn, sig_usable_fn = loader()
		check("sig_usable returns true for IP-only signature", sig_usable_fn({ proto = "", dport = "", host = "", ip = "114.94.64.6" }, "other") == true)
		local app_ip, conf_ip = classify_fn(cls_apps, "tcp", 443, "114.94.64.6", "")
		check("classify_flow matches IP-only flow on generic=true app APPLE-CN", app_ip and app_ip.name == "APPLE-CN" and conf_ip == "high")
		check("IDX.ip_alias resolves exact IP alias appleconnect.apple.com over CIDR", IDX_t.ip_alias(cls_apps, "114.94.64.6") == "appleconnect.apple.com")
		check("IDX.ip_alias falls back to CIDR alias for sibling IP in /24", IDX_t.ip_alias(cls_apps, "114.94.64.99") == "cdn.apple-cn.example")
		check("IDX.ip_alias returns empty string for unknown IP", IDX_t.ip_alias(cls_apps, "8.8.8.8") == "")
		local app_dom, conf_dom = classify_fn(cls_apps, "tcp", 443, "114.94.64.6", "appleconnect.apple.com")
		check("classify_flow matches combined host+ip signature by host on APPLE-CN", app_dom and app_dom.name == "APPLE-CN" and conf_dom == "high")

		-- 11e. Bare TLD guard & suffix-over-label priority
		local prio_apps = {
			seq = 4,
			apps = {
				{ id = 1, name = "CHINA-LIST", class = "other", feed = "16", generic = true, sigs = { { host = "cn" }, { host = "xn--fiqs8s" }, { host = "weirdtld" } } },
				{ id = 2, name = "BareAppleLabel", class = "other", curated = true, generic = false, sigs = { { host = "apple" } } },
				{ id = 3, name = "APPLE-CN", class = "other", feed = "16", generic = true, sigs = { { host = "appleconnect.apple.com", manual = true } } },
				{ id = 4, name = "哔哩哔哩", class = "video", curated = true, generic = false,
				  sigs = { { host = "bilivideo.cn" }, { host = "mcdn.bilivideo.cn" }, { host = "edge.mountaintoys.cn" }, { host = "mountaintoys.cn" }, { host = "kuiniuca.com" } } },
			},
		}
		local function pcls(h) local a = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", h); return a and a.name or nil end
		check("classify_flow matches Bilibili 4K CDN/MCDN/PCDN domains and is never hijacked by bare 'cn' TLD",
			pcls("upos-sz-mirror.bilivideo.cn") == "哔哩哔哩" and pcls("xy123.mcdn.bilivideo.cn") == "哔哩哔哩"
			and pcls("ebf529o.edge.mountaintoys.cn") == "哔哩哔哩" and pcls("unrelated.example.cn") == nil and pcls("unrelated.example.weirdtld") == nil)
		check("classify_flow suffix_match beats bare idx.label (appleconnect.apple.com -> APPLE-CN over 'apple')",
			pcls("appleconnect.apple.com") == "APPLE-CN")

		-- 11f. Two-tier IDX.appip_lookup + IDX.is_learnable_app_ip hygiene guard
		local ok_pub = true
		for _, ip in ipairs({ "123.125.103.173", "140.82.113.4", "100.63.0.1", "172.15.0.1", "172.32.0.1", "198.20.0.1" }) do
			if not IDX_t.is_learnable_app_ip(ip) then ok_pub = false end
		end
		check("IDX.is_learnable_app_ip accepts routable public IPv4 addresses", ok_pub)
		local ok_rej = IDX_t.is_learnable_app_ip(nil) == false
		for _, ip in ipairs({ "", "2001:db8::1", "1.2.3.256", "0.0.0.0", "127.0.0.1", "10.0.0.1", "192.168.1.50",
			"172.16.0.1", "172.31.255.254", "169.254.1.1", "100.64.1.1", "100.127.255.1", "198.18.0.1", "198.19.255.1",
			"224.1.1.1", "1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "149.112.112.112", "223.5.5.5",
			"223.6.6.6", "119.29.29.29", "114.114.114.114", "180.76.76.76" }) do
			if IDX_t.is_learnable_app_ip(ip) ~= false then ok_rej = false end
		end
		check("IDX.is_learnable_app_ip rejects private, loopback, fake-IP, CGNAT, multicast, non-IPv4, and public DNS", ok_rej)

		local tier_apps = {
			seq = 4,
			apps = {
				{ id = 1, name = "CuratedApp", class = "other", curated = true, generic = false, sigs = { { host = "curated.example" } } },
				{ id = 2, name = "XIAOMI", class = "other", feed = "16", generic = true, sigs = { { host = "mi.com" } } },
				{ id = 3, name = "CLOUDFLARE", class = "other", feed = "16", generic = true, sigs = { { host = "cloudflare.com" } } },
				{ id = 4, name = "APPLE", class = "other", feed = "16", generic = true, sigs = { { host = "apple.com" } } },
			},
		}
		IDX_t.appips = {
			CuratedApp = { "203.0.113.10", "1.1.1.1", "198.18.0.1", "192.168.1.50" },
			XIAOMI = { "123.125.103.173", "123.125.103.173", "203.0.113.10" },
			CLOUDFLARE = { "104.16.1.1" }, APPLE = { "104.16.1.1" },
		}
		IDX_t.appip_rev, IDX_t.appip_rev_gen, IDX_t.appip_src = nil, nil, nil
		local t1_h, t1_c, t1_f = IDX_t.appip_lookup(tier_apps, "203.0.113.10"), classify_fn(tier_apps, "tcp", 443, "203.0.113.10", "")
		check("IDX.appip_lookup Tier 1 non-generic learned IP beats Tier 2 generic",
			t1_h and t1_h.name == "CuratedApp" and t1_c and t1_c.name == "CuratedApp" and t1_f == "high")
		local t2_h, t2_c, t2_f = IDX_t.appip_lookup(tier_apps, "123.125.103.173"), classify_fn(tier_apps, "tcp", 443, "123.125.103.173", "")
		check("IDX.appip_lookup Tier 2 resolves unambiguous single-owner generic IP (XIAOMI 123.125.103.173)",
			t2_h and t2_h.name == "XIAOMI" and t2_c and t2_c.name == "XIAOMI" and t2_f == "high")
		check("IDX.appip_lookup Tier 2 returns nil for ambiguous IP claimed by two generic apps",
			IDX_t.appip_lookup(tier_apps, "104.16.1.1") == nil and classify_fn(tier_apps, "tcp", 443, "104.16.1.1", "") == nil)
		check("IDX.appip_lookup ignores polluted IPs (1.1.1.1, 198.18.0.1, 192.168.1.50)",
			IDX_t.appip_lookup(tier_apps, "1.1.1.1") == nil and IDX_t.appip_lookup(tier_apps, "198.18.0.1") == nil
			and IDX_t.appip_lookup(tier_apps, "192.168.1.50") == nil and classify_fn(tier_apps, "tcp", 443, "1.1.1.1", "") == nil
			and classify_fn(tier_apps, "tcp", 443, "198.18.0.1", "") == nil and classify_fn(tier_apps, "tcp", 443, "192.168.1.50", "") == nil)
		IDX_t.appips, IDX_t.appip_rev, IDX_t.appip_rev_gen, IDX_t.appip_src = {}, nil, nil, nil

		check("zora.core learn_app_ip guards with IDX.is_learnable_app_ip",
			H.core_src:find("if not app or not IDX.is_learnable_app_ip(ip) then return end", 1, true) ~= nil)
		local dl_fn, dl_err = loadfile("./root/usr/sbin/zora-dnslearn")
		local dl_src = read_all("./root/usr/sbin/zora-dnslearn") or ""
		check("zora-dnslearn compiles cleanly with 24h TTL and startup cache hydration",
			dl_fn ~= nil and dl_err == nil and dl_src:find("local TTL_SEC = 86400", 1, true) ~= nil and dl_src:find("hydrate_cache(last_flush)", 1, true) ~= nil)

		modm.setup(make_mock_deps(dir, {
			load_apps = function() return cls_apps end,
			classify_flow = function(a, p, pt, ip, h) return classify_fn(a, p, pt, ip, h) end,
			ip_alias = function(a, ip) return IDX_t.ip_alias(a, ip) end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				fetch_connections = function()
					return { { src_ip = "192.168.1.10", src_port = 52000, dst_ip = "114.94.64.6", dst_port = 443, network = "tcp", domain = "", outbound = "direct", node = "", up = 1024, dn = 4096, is_direct = true, is_final = false } }
				end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local row = ((modm.liveflows(30, "all", "114.94.64.6") or {}).flows or {})[1]
		check("modules.liveflows resolves domain=appleconnect.apple.com and app=APPLE-CN for 114.94.64.6",
			row and row.dst_ip == "114.94.64.6" and row.domain == "appleconnect.apple.com" and row.app == "APPLE-CN")

		-- Geosite bare-token filter, skip list, alias pruning & curated zero-hijack
		local pb_s = extract_core_slice(H.core_src, "local function pb_varint(", "-- Domain types:")
		local pb_ld = pb_s and compile_harness("zora_pb", pb_s .. "\nreturn pb_field\n")
		local pb_field_fn = pb_ld and pb_ld()
		check("zora.core pb_field compiles for geosite_categories test", type(pb_field_fn) == "function")
		local function enc_gs(code, items)
			local parts = { enc_str(1, code) }
			for _, it in ipairs(items) do parts[#parts + 1] = enc_str(2, enc_field(1, it[1]) .. enc_str(2, it[2])) end
			return enc_str(1, table.concat(parts))
		end
		local gs_blob = table.concat({
			enc_gs("ALIBABA", { { 2, "alipay" }, { 2, "taobao" }, { 2, "tmall" }, { 2, "alibaba" }, { 2, "alibabagroup.com" }, { 3, "cdn.alibaba.com" }, { 0, "ali-substr" } }),
			enc_gs("GOOGLE-REGISTRY-TLD", { { 2, "app" }, { 2, "dev" }, { 2, "day" } }),
			enc_gs("BARE-ONLY", { { 2, "cn" }, { 2, "apple" }, { 3, "google" } }),
		})
		local curated_db = {
			seq = 4,
			apps = {
				{ id = 1, name = "GOOGLE-REGISTRY-TLD", class = "other", feed = "16", generic = true, sigs = { { host = "app" } } },
				{ id = 2, name = "CONNECTIVITY-CHECK", class = "other", feed = "16", generic = true, sigs = { { host = "connectivitycheck.gstatic.com" } } },
				{ id = 3, name = "WIN-SPY", class = "other", feed = "16", generic = true, sigs = { { host = "telemetry.microsoft.com" } } },
				{ id = 4, name = "APPLE-CN", class = "other", feed = "16", generic = true, sigs = { { host = "apple.com.cn" }, { host = "", ip = "114.94.64.6", manual = true } } },
			},
		}
		feedm.setup({ pb_field = pb_field_fn, load_apps = function() return curated_db end, save_apps = function(d) curated_db = d; return true end })
		local pcats = feedm.geosite_categories(gs_blob)
		check("feeds.geosite_categories drops dot-free bare tokens and bare-only categories",
			type(pcats) == "table" and type(pcats["ALIBABA"]) == "table" and #pcats["ALIBABA"] == 2
			and pcats["ALIBABA"][1] == "alibabagroup.com" and pcats["ALIBABA"][2] == "cdn.alibaba.com"
			and pcats["GOOGLE-REGISTRY-TLD"] == nil and pcats["BARE-ONLY"] == nil)
		check("feeds.is_routing_geosite skips google-registry-tld, connectivity-check, win-spy & *-tld",
			feedm.is_routing_geosite("google-registry-tld") and feedm.is_routing_geosite("connectivity-check")
			and feedm.is_routing_geosite("win-spy") and feedm.is_routing_geosite("custom-tld") and not feedm.is_routing_geosite("apple-cn"))

		appsm.seed_presets(curated_db, false)
		local cf_p, cf_1111 = by_key(presetsm.presets, "name")["Cloudflare"], false
		for _, h in ipairs((cf_p and cf_p.hosts) or {}) do if h == "one.one.one.one" then cf_1111 = true end end
		check("app_presets bumped to version 6 with 102 curated presets including Cloudflare (one.one.one.one)",
			presetsm.version == 6 and #presetsm.presets == 102 and curated_db.preset_ver == 6 and cf_p ~= nil and cf_1111)

		curated_db.seq = curated_db.seq + 1
		curated_db.apps[#curated_db.apps + 1] = { id = curated_db.seq, name = "BILIBILI-GAME", class = "other", feed = "16", generic = false,
			sigs = { { host = "biligame.com" }, { host = "manual.biligame.test", ip = "198.51.100.10", manual = true } } }
		curated_db.seq = curated_db.seq + 1
		curated_db.apps[#curated_db.apps + 1] = { id = curated_db.seq, name = "GOOGLE-DEEPMIND", class = "other", feed = "16", generic = false, sigs = { { host = "deepmind.com" } } }
		feedm.merge_geosite({ id = 16, cls = "other" }, {
			["GOOGLE-REGISTRY-TLD"] = { "app", "dev", "day", "registry.google" }, ["CONNECTIVITY-CHECK"] = { "connectivitycheck.gstatic.com" },
			["WIN-SPY"] = { "telemetry.microsoft.com" }, ["ALIBABA"] = { "alipay", "taobao", "alibabagroup.com" },
			["GOOGLE"] = { "google", "app", "google.com", "googleapis.com" }, ["APPLE"] = { "apple", "apple.com" },
			["APPLE-CN"] = { "apple.com.cn" }, ["BILIBILI-GAME"] = { "biligame.com" }, ["GOOGLE-DEEPMIND"] = { "deepmind.com" },
		})
		local by_n, bare_cnt = by_key(curated_db.apps, "name"), 0
		for _, a in ipairs(curated_db.apps) do
			if a.feed then for _, sg in ipairs(a.sigs or {}) do if sg.host and sg.host ~= "" and not sg.host:find(".", 1, true) then bare_cnt = bare_cnt + 1 end end end
		end
		local acn_ip, bili_man = false, false
		for _, sg in ipairs((by_n["APPLE-CN"] and by_n["APPLE-CN"].sigs) or {}) do if sg.ip == "114.94.64.6" and sg.manual then acn_ip = true end end
		for _, sg in ipairs((by_n["哔哩哔哩"] and by_n["哔哩哔哩"].sigs) or {}) do if sg.ip == "198.51.100.10" and sg.manual then bili_man = true end end
		check("feeds.merge_geosite prunes skipped/aliased feed apps, drops bare tokens & preserves manual/IP sigs",
			bare_cnt == 0 and not by_n["GOOGLE-REGISTRY-TLD"] and not by_n["CONNECTIVITY-CHECK"] and not by_n["WIN-SPY"]
			and not by_n["BILIBILI-GAME"] and not by_n["GOOGLE-DEEPMIND"] and acn_ip and bili_man)

		local function cn(h) local a = classify_fn(curated_db, "tcp", 443, "1.2.3.4", h); return a and a.name or nil end
		check("curated zero-hijack classification matches Slack, 支付宝, Gemini, Steam, HuggingFace & Webex",
			cn("app.slack.com") == "Slack" and cn("mobilegw-sibling.alipay.com") == "支付宝"
			and cn("aistudio.google.com") == "Gemini" and cn("daily-cloudcode-pa.googleapis.com") == "Gemini"
			and cn("dl.steam.clngaa.com") == "Steam" and cn("us.aws.cdn.hf.co") == "HuggingFace" and cn("locus-a.wbx2.com") == "Webex")
	end
end)

-- ---------- 12. zora.evlog ----------
with_tmpdir(function(dir)
	local ev_f, now = dir .. "/zora-events.log", 1775800000
	local function setup_ev(ov)
		local o = { skip_syslog = true, now_fn = function() return now end }
		if ov then for k, v in pairs(ov) do o[k] = v end end
		evm.setup(make_mock_deps(dir, o))
	end
	setup_ev()

	-- 12a. debug fast-path
	check("evlog.debug_enabled defaults to false", evm.debug_enabled() == false)
	check("evlog.append skips debug when disabled (zero I/O)", evm.append("debug", "daemon", "honkpoll", "should skip", { ms = 3 }) == false and nfs.stat(ev_f) == nil)
	local d_on = evm.debug_set(true)
	check("evlog.debug_set(true) enables debug and logs info entry", d_on and d_on.ok and d_on.success and d_on.debug and evm.debug_enabled())
	now = now + 1
	check("evlog.append writes debug when enabled and sanitizes newlines", evm.append("debug", "daemon", "honkpoll", "poll ok\r\nline2", { ms = 4, tag = "trace_alpha" }) == true)
	local d_off = evm.debug_set(false)
	check("evlog.debug_set(false) disables debug", d_off and d_off.ok and d_off.debug == false and evm.debug_enabled() == false)
	now = now + 1
	check("evlog.append skips debug again after disable", evm.append("debug", "daemon", "honkpoll", "ignored again") == false)

	-- 12b-c. append + historical logs + dedup + sorting + filters
	now = now + 1
	evm.append("error", "action", "qosadd", "invalid dscp", { ip = "192.168.1.99", ms = 7 })
	local auth_ts = now + 1
	evm.append("warn", "auth", "ssh_failure", evm.format_auth_msg("203.0.113.5", "root", "bad password"),
		{ ip = "203.0.113.5", user = "root", kind = "ssh", result = "failure" }, auth_ts)
	write_all(dir .. "/login.log", auth_ts .. "|ssh|failure|203.0.113.5|root|bad password\n" .. (auth_ts - 5) .. "|luci|success|192.168.1.10|root|auth=cookie\n")
	write_all(dir .. "/block-audit.log", "2026-04-10 10:00:00	block	aa:bb:cc:dd:ee:01	192.168.1.50	manual\n")
	write_all(dir .. "/autodirect.log", "[2026-04-10 02:00:01] INFO run start\n[2026-04-10 02:00:02] WARN restoring pre-run honk source\n[2026-04-10 02:00:03] ERROR honk API unreachable\n")
	write_all(dir .. "/update.log", "[2026-04-10 03:00:00] update started\n")

	local ar = evm.list({ limit = 250 })
	check("evlog.list merges ring + login.log + block-audit + autodirect + update and deduplicates mirrored auth",
		ar and ar.ok and ar.success and ar.total == 11 and ar.counts.all == 11 and ar.counts.error == 2 and ar.counts.warn == 2
		and ar.counts.info == 6 and ar.counts.debug == 1 and ar.sources.auth == 2 and ar.sources.action == 4 and ar.sources.daemon == 4 and ar.sources.system == 1)
	local san, srt = false, true
	for i, e in ipairs(ar.entries) do
		if i > 1 and ar.entries[i - 1].ts < e.ts then srt = false end
		if e.event == "honkpoll" and e.level == "debug" then san = (e.msg == "poll ok line2") and not e.msg:find("[\r\n]") end
	end
	check("evlog.list sorts descending by ts and preserves sanitized JSONL msg", srt and san)

	local er = evm.list({ level = "error" })
	check("evlog.list filters by level=error while keeping accurate pre-filter counts",
		er and er.total == 2 and #er.entries == 2 and er.counts.all == 11 and er.counts.error == 2 and er.sources.daemon == 4)
	local au = evm.list({ source = "auth" })
	check("evlog.list filters by source=auth",
		au and au.total == 2 and au.entries[1].source == "auth" and au.entries[1].event == "ssh_failure" and au.entries[1].level == "warn"
		and au.entries[2].event == "luci_success" and au.entries[2].level == "info")
	local qm = evm.list({ q = "TRACE_ALPHA" })
	check("evlog.list case-insensitive substring q matches serialized meta", qm and qm.total == 1 and qm.entries[1].event == "honkpoll" and qm.counts.debug == 1)

	-- 12d. Synthetic syslog merge
	setup_ev({
		skip_syslog = false,
		fetch_syslog = function()
			return "Fri Apr 10 12:00:01 2026 daemon.err honk[421]: NFQUEUE listener failed\n"
				.. "Fri Apr 10 12:00:02 2026 daemon.warn dnsmasq[100]: warning cache full\n"
				.. "Fri Apr 10 12:00:03 2026 user.info unrelated[99]: ignore me"
		end,
	})
	local sr = evm.list({ source = "system" })
	check("evlog.list merges matching syslog lines with inferred error/warn levels and ignores unrelated",
		sr and sr.total == 3 and sr.counts.error == 3 and sr.counts.warn == 3)

	-- 12e. Hysteresis trim & clear
	local rf = dir .. "/ring.log"
	evm.setup(make_mock_deps(dir .. "/empty_state", {
		EVLOG_FILE = rf, DEBUG_FLAG = dir .. "/debug.flag", UPDATE_LOG = dir .. "/no_update.log",
		MAX_LINES = 8, TRIM_LINES = 12, TRIM_BYTES = 262144, skip_syslog = true, now_fn = function() return now end,
	}))
	for i = 1, 15 do now = now + 1; evm.append("info", "action", "ev_" .. i, "msg_" .. i) end
	local tr = evm.list({ limit = 100 })
	check("evlog hysteresis trim bounds ring size and retains newest entries without leftover .tmp",
		tr and tr.total == 11 and tr.entries[1].event == "ev_15" and tr.entries[tr.total].event == "ev_5"
		and (os.execute("ls " .. rf .. ".*.tmp >/dev/null 2>&1") == 0) == false)
	local clr, aclr = evm.clear(), evm.list({ limit = 100 })
	check("evlog.clear resets ring and writes single auditable info entry",
		clr and clr.ok and clr.success and aclr and aclr.total == 1 and aclr.entries[1].level == "info"
		and aclr.entries[1].event == "evlog_clear" and aclr.entries[1].msg == "event log cleared")
end)

-- ---------- 13. tagview conntrack marked-flow parsing ----------
do
	check("HANDLERS.tagview declares marked_flows in arrays", H.core_src:find('tagview%s*=.-arrays%s*=%s*{[^}]*"marked_flows"') ~= nil)
	local dscp_s = extract_core_slice(H.core_src, "local DSCP_NAMES = {", "local DSCP_ROLE = {")
	local fn_s = extract_core_slice(H.core_src, "function IDX.parse_tagview_conntrack(", "function methods.tagview()")
	check("zora.core parse_tagview_conntrack block located for harness", dscp_s ~= nil and fn_s ~= nil)
	if dscp_s and fn_s then
		local env = { IDX = { ip_alias = function(apps, ip) return (apps and apps.aliases and apps.aliases[ip]) or "" end } }
		local ld, lerr = compile_harness("zora_tagview_harness", dscp_s .. "\n" .. fn_s .. "\nreturn IDX.parse_tagview_conntrack\n", env)
		check("zora.core parse_tagview_conntrack harness compiles", ld ~= nil and lerr == nil)
		if ld then
			local parse_ct = ld()
			local dns_ips = { ["1.1.1.1"] = { h = "one.one.one.one", t = 1700000000 }, ["159.223.2.137"] = { h = "", t = 1700000000 } }
			local mock_apps = { aliases = { ["8.8.8.8"] = "dns.google", ["159.223.2.137"] = "peer.example.net" } }
			local sample = table.concat({
				"ipv4     2 tcp      6 432000 ESTABLISHED src=192.168.1.20 dst=93.184.216.34 sport=51000 dport=443 packets=10 bytes=99999 src=93.184.216.34 dst=192.168.1.20 sport=443 dport=51000 packets=10 bytes=99999 [ASSURED] mark=128 zone=0 use=2",
				"ipv4     2 udp      17 30 src=192.168.1.21 dst=9.9.9.9 sport=52000 dport=53 packets=1 bytes=60 src=9.9.9.9 dst=192.168.1.21 sport=53 dport=52000 packets=1 bytes=120 mark=0 zone=0 use=2",
				"ipv4     2 udp      17 120 src=192.168.1.50 dst=1.1.1.1 sport=55555 dport=443 packets=5 bytes=1000 src=1.1.1.1 dst=192.168.1.50 sport=443 dport=55555 packets=8 bytes=2500 [ASSURED] mark=174 zone=0 use=2",
				"ipv4     2 udp      17 150 src=192.168.1.90 dst=159.223.2.137 sport=34567 dport=6881 packets=4 bytes=516 src=159.223.2.137 dst=192.168.1.90 sport=6881 dport=34567 packets=4 bytes=1296 [ASSURED] mark=138 zone=0 use=2",
				"ipv4     2 udp      17 40 src=8.8.8.8 dst=192.168.1.88 sport=53 dport=53000 packets=2 bytes=400 src=192.168.1.88 dst=8.8.8.8 sport=53000 dport=53 packets=2 bytes=600 mark=168 zone=0 use=2",
				"ipv4     2 icmp     1 6 src=192.168.1.176 dst=119.29.29.29 type=8 code=0 id=1 packets=2 bytes=250 src=119.29.29.29 dst=116.147.152.53 type=0 code=0 id=1 packets=2 bytes=250 mark=168 zone=0 use=2",
				"ipv4     2 udp      17 16 src=116.147.152.53 dst=223.5.5.5 sport=44471 dport=53 packets=2 bytes=200 src=223.5.5.5 dst=116.147.152.53 sport=53 dport=44471 packets=2 bytes=300 mark=174 zone=0 use=2",
				"ipv4     2 tcp      6 60 ESTABLISHED src=192.168.1.99 dst=4.2.2.1 sport=40000 dport=80 packets=1 bytes=100 src=4.2.2.1 dst=192.168.1.99 sport=80 dport=40000 packets=1 bytes=150 mark=131 zone=0 use=2",
				"ipv6     10 tcp     6 13 TIME_WAIT src=2408:823c::1 dst=2406:da18::1 sport=443 dport=55555 packets=1 bytes=9000 src=2406:da18::1 dst=2408:823c::1 sport=55555 dport=443 packets=1 bytes=9000 mark=174 zone=0 use=2",
			}, "\n")
			local mlist, tot, tf, mtot = parse_ct(sample:gmatch("[^\n]+"), "192.168.1.", dns_ips, mock_apps)
			check("tagview parser counts all conntrack lines in total and skips cs0/ipv6 in marked_total", tot == 9 and mtot == 6 and #tf == 6 and #mlist == 5)
			check("tagview parser sums both directions and enriches ef flow from dns_ips",
				tf[1].dscp == 46 and tf[1].dscp_name == "ef" and tf[1].proto == "udp" and tf[1].src == "192.168.1.50"
				and tf[1].dst == "1.1.1.1" and tf[1].dport == 443 and tf[1].domain == "one.one.one.one" and tf[1].bytes == 3500)
			check("tagview parser parses af11 and falls back to IDX.ip_alias when dns_ips entry empty",
				tf[2].dscp == 10 and tf[2].dscp_name == "af11" and tf[2].dst == "159.223.2.137" and tf[2].domain == "peer.example.net" and tf[2].bytes == 1812)
			check("tagview parser identifies LAN client on inbound flow and enriches via ip_alias",
				tf[3].dscp == 40 and tf[3].dscp_name == "cs5" and tf[3].src == "192.168.1.88" and tf[3].dst == "8.8.8.8" and tf[3].domain == "dns.google" and tf[3].bytes == 1000)
			check("tagview parser tie-breaks equal bytes by dscp descending (ef > cs5) and keeps fallback dst",
				tf[4].bytes == 500 and tf[4].dscp == 46 and tf[4].src == "116.147.152.53" and tf[4].dst == "223.5.5.5"
				and tf[5].bytes == 500 and tf[5].dscp == 40 and tf[5].proto == "icmp" and tf[5].dport == 0)
			check("tagview parser formats unknown dscp as hex 0x%02x", tf[6].dscp == 3 and tf[6].dscp_name == "0x03" and tf[6].bytes == 250)

			local many = {}
			for i = 1, 34 do
				many[i] = string.format("ipv4 2 tcp 6 60 ESTABLISHED src=192.168.1.%d dst=198.51.100.%d sport=40000 dport=443 packets=2 bytes=%d src=198.51.100.%d dst=192.168.1.%d sport=443 dport=40000 packets=2 bytes=%d mark=%d zone=0 use=2",
					10 + i, i, i * 100, i, 10 + i, i * 50, (i % 2 == 0) and 174 or 138)
			end
			many[35] = "ipv4 2 tcp 6 60 ESTABLISHED src=192.168.1.2 dst=198.51.100.99 sport=40000 dport=443 packets=99 bytes=9999999 src=198.51.100.99 dst=192.168.1.2 sport=443 dport=40000 packets=99 bytes=9999999 mark=128 zone=0 use=2"
			local _, btot, btop, bmk = parse_ct(table.concat(many, "\n"):gmatch("[^\n]+"), "192.168.1.", {}, nil)
			local dok = true
			for i = 2, #btop do if btop[i - 1].bytes < btop[i].bytes then dok = false end end
			check("tagview parser caps marked_flows at top 30 sorted descending while tracking full marked_total",
				btot == 35 and bmk == 34 and #btop == 30 and dok and btop[1].bytes == 5100 and btop[1].dst == "198.51.100.34"
				and btop[30].bytes == 750 and btop[30].dst == "198.51.100.5")

			local nat_dns = { ["112.19.242.77"] = { h = "p210-imap.mail.icloud.com.cn", t = 1700000000 }, ["116.147.152.53"] = { h = "termix.ofchar.online", t = 1700000000 } }
			local nat_s = table.concat({
				"ipv4 2 tcp 6 432000 ESTABLISHED src=192.168.1.113 dst=112.19.242.77 sport=54320 dport=993 packets=10 bytes=3000 src=112.19.242.77 dst=116.147.152.53 sport=993 dport=54320 packets=12 bytes=2000 [ASSURED] mark=174 zone=0 use=2",
				"ipv4 2 udp 17 150 src=142.215.164.105 dst=116.147.152.53 sport=6882 dport=34567 packets=20 bytes=2000 src=192.168.1.90 dst=142.215.164.105 sport=34567 dport=6882 packets=18 bytes=2000 [ASSURED] mark=138 zone=0 use=2",
				"ipv4 2 tcp 6 120 ESTABLISHED src=8.8.8.8 dst=116.147.152.53 sport=54321 dport=1443 packets=8 bytes=1500 src=116.147.152.53 dst=8.8.8.8 sport=1443 dport=54321 packets=8 bytes=1500 [ASSURED] mark=168 zone=0 use=2",
				"ipv4 2 udp 17 20 src=116.147.152.53 dst=221.6.4.66 sport=45123 dport=53 packets=2 bytes=1000 src=221.6.4.66 dst=116.147.152.53 sport=53 dport=45123 packets=2 bytes=1000 [ASSURED] mark=174 zone=0 use=2",
				"ipv4 2 tcp 6 60 ESTABLISHED src=192.168.1.50 dst=116.147.152.53 sport=51234 dport=1443 packets=4 bytes=500 src=116.147.152.53 dst=192.168.1.50 sport=1443 dport=51234 packets=4 bytes=500 [ASSURED] mark=138 zone=0 use=2",
			}, "\n")
			local _, ntot, ntop, nmk = parse_ct(nat_s:gmatch("[^\n]+"), "192.168.1.", nat_dns, mock_apps, { ["116.147.152.53"] = true })
			check("tagview NAT regression parses all 5 flows", ntot == 5 and nmk == 5 and #ntop == 5)
			check("tagview outbound LAN->WAN resolves remote IP, dport 993, and domain",
				ntop[1].src == "192.168.1.113" and ntop[1].dst == "112.19.242.77" and ntop[1].dport == 993 and ntop[1].domain == "p210-imap.mail.icloud.com.cn")
			check("tagview inbound WAN DNAT P2P resolves remote peer 142.215.164.105:6882 and skips router DDNS",
				ntop[2].src == "192.168.1.90" and ntop[2].dst == "142.215.164.105" and ntop[2].dport == 6882 and ntop[2].domain == "")
			check("tagview inbound-to-router WAN resolves remote peer 8.8.8.8:1443 and skips router DDNS",
				ntop[3].src == "116.147.152.53" and ntop[3].dst == "8.8.8.8" and ntop[3].dport == 1443 and ntop[3].domain == "dns.google")
			check("tagview router-originated WAN DNS resolves remote IP 221.6.4.66:53",
				ntop[4].src == "116.147.152.53" and ntop[4].dst == "221.6.4.66" and ntop[4].dport == 53)
			check("tagview never resolves router WAN IP via dns_ips DDNS",
				ntop[5].src == "192.168.1.50" and ntop[5].dst == "116.147.152.53" and ntop[5].dport == 1443 and ntop[5].domain == "")
		end
	end
end

-- ---------- 14. Offline device rename resolution (presence + trafficlive + zora.core) ----------
with_tmpdir(function(dir)
	local now = mk_ts(2026, 6, 15, 15, 0, 0)
	local pfile, ptmp, hfile = dir .. "/presence.json", dir .. "/zora-presence.json", dir .. "/traffic_history.json"
	jsonm.save(pfile, {
		created_ts = now - 7200, last_sample = now - 10, last_flush = now - 10, backfilled_at = now - 7200, hist_events_backfilled = now - 7200,
		devs = {
			["aa:bb:cc:dd:ee:09"] = { mac = "aa:bb:cc:dd:ee:09", ip = "192.168.1.100", name = "OldOwner", vendor = "V0", online = false, last_seen = now - 3600, first_seen = now - 7200, slots = {} },
			["aa:bb:cc:dd:ee:10"] = { mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.100", name = "", vendor = "Generic", online = false, offline_since = now - 600, last_seen = now - 600, first_seen = now - 7200, slots = {} },
			["aa:bb:cc:dd:ee:11"] = { mac = "aa:bb:cc:dd:ee:11", ip = "", name = "NoIP", vendor = "", online = false, last_seen = now - 300, first_seen = now - 7200, slots = {} },
			["aa:bb:cc:dd:ee:12"] = { mac = "aa:bb:cc:dd:ee:12", ip = "192.168.1.102", name = "", vendor = "", online = false, last_seen = now - 200, first_seen = now - 7200, slots = {} },
		},
		events = {
			{ ts = now - 600, kind = "offline", mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.100", name = "", vendor = "Generic", duration_s = 1200, inferred = false },
			{ ts = now - 900, kind = "offline", mac = "aa:bb:cc:dd:ee:09", ip = "192.168.1.100", name = "OldOwner", vendor = "V0", duration_s = 300, inferred = false },
		},
	})
	jsonm.save(dir .. "/names.json", { ["AA:BB:CC:DD:EE:10"] = "ENICS", ["aa:bb:cc:dd:ee:20"] = "KnownBox" })
	jsonm.save(dir .. "/known_devices.json", { ["aa:bb:cc:dd:ee:20"] = { first = now - 86400, last_ip = "192.168.1.101" } })
	jsonm.save(dir .. "/zora-traffic-live.json", { ts = now, dt = 2, bps = {}, conns = {}, capped = {} })
	jsonm.save(dir .. "/limits.json", { rules = {} })
	jsonm.save(hfile, { updated = now, hours = {}, days = { ["2026-06-15"] = { du = 300, dd = 600, pu = 0, pd = 0,
		dev = { ["192.168.1.100"] = { 100, 200, 0, 0 }, ["192.168.1.101"] = { 100, 200, 0, 0 }, ["192.168.1.102"] = { 100, 200, 0, 0 } } } } })

	presm.setup(make_mock_deps(dir, { HIST_TMP = hfile, HIST_FILE = hfile, now_fn = function() return now end }))
	local ipmap = presm.ip_to_mac()
	check("presence.ip_to_mac selects most-recently-seen MAC per IP from fallback checkpoint",
		ipmap["192.168.1.100"] == "aa:bb:cc:dd:ee:10" and ipmap["192.168.1.102"] == "aa:bb:cc:dd:ee:12" and ipmap[""] == nil)

	local upd = presm.update_name("AA-BB-CC-DD-EE-10", "  ENICS  ")
	local udoc = load_j(ptmp, function() return nil end)
	check("presence.update_name updates dev and matching event names in tmp presence doc",
		upd == true and type(udoc) == "table" and udoc.devs["aa:bb:cc:dd:ee:10"].name == "ENICS"
		and udoc.events[1].name == "ENICS" and udoc.events[2].name == "OldOwner")

	udoc.devs["aa:bb:cc:dd:ee:10"].name = "StaleDocName"; udoc.events[1].name = "StaleEventName"; jsonm.save(ptmp, udoc)
	local pvo = presm.view(now)
	local fdev, fev = by_key(pvo.devices, "mac")["aa:bb:cc:dd:ee:10"], by_key(pvo.events, "mac")["aa:bb:cc:dd:ee:10"]
	check("presence.view applies names[mac] with highest priority to offline devices and events",
		fdev and fdev.name == "ENICS" and fdev.online == false and fev and fev.name == "ENICS")

	trm.setup(make_mock_deps(dir, {
		HIST_TMP = hfile, HIST_FILE = hfile, now_fn = function() return now end, ip_to_mac = presm.ip_to_mac,
		collect_devices_lite = function() return { { ip = "192.168.1.102", mac = "", host = "", vendor = "EmptyHostVendor", online = false, blocked = false } } end,
	}))
	local rows = by_key((trm.trafficlive("today") or {}).devices, "ip")
	check("traffic.trafficlive resolves offline custom name via presence.ip_to_mac + names.json",
		rows["192.168.1.100"] and rows["192.168.1.100"].mac == "aa:bb:cc:dd:ee:10" and rows["192.168.1.100"].name == "ENICS")
	check("traffic.trafficlive resolves offline custom name via known_devices last_ip fallback",
		rows["192.168.1.101"] and rows["192.168.1.101"].mac == "aa:bb:cc:dd:ee:20" and rows["192.168.1.101"].name == "KnownBox")
	check("traffic.trafficlive treats empty mac/host strings as absent (Lua '' truthiness)",
		rows["192.168.1.102"] and rows["192.168.1.102"].mac == "aa:bb:cc:dd:ee:12" and rows["192.168.1.102"].name == "EmptyHostVendor")

	local ren = extract_core_slice(H.core_src, "function methods.rename(", "function methods.sync(") or ""
	check("zora.core methods.rename invalidates /tmp/zora-devmeta.json and calls presence.update_name",
		ren:find('fs%.unlink%("/tmp/zora%-devmeta%.json"%)') ~= nil and ren:find("IDX%.presence%.update_name") ~= nil)
end)

-- ---------- 15. zora.devapps (per-device Screen-Time usage + dual-plane honk blocking) ----------
with_tmpdir(function(dir)
	local da_qos = { seq = 3, rules = {
		{ id = 11, ip = "192.168.1.100", app = "YouTube", action = "block" },
		{ id = 12, ip = "192.168.1.100", app = "Bilibili", action = "dscp", dscp = "af41" },
		{ id = 13, ip = "", app = "TikTok", action = "block" },
	} }
	local t0 = mk_ts(2026, 6, 15, 14, 10, 10)
	devapps.setup(make_mock_deps(dir, {
		ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end,
		load_names = function() return { ["AA:BB:CC:DD:EE:10"] = "ENICS" } end,
		load_qos = function() return da_qos end,
		now_fn = function() return t0 end,
	}))

	devapps.record_batch(t0, { { ip = "192.168.1.100", app = "YouTube", bytes = 3000 }, { ip = "192.168.1.100", app = "BackgroundPing", bytes = 2048 } })
	local v1 = devapps.view("192.168.1.100", "", "today", t0 + 5)
	local ba1 = by_key(v1.apps, "name")
	check("devapps 6KB/min heartbeat filter ignores <6144B for active minutes",
		v1 and v1.success and ba1.YouTube.bytes == 3000 and ba1.YouTube.mins == 0 and ba1.BackgroundPing.mins == 0)

	devapps.record_batch(t0 + 15, { { ip = "192.168.1.100", app = "YouTube", bytes = 3144 } })
	devapps.record_batch(t0 + 30, { { ip = "192.168.1.100", app = "YouTube", bytes = 50000 } })
	local ba2 = by_key(devapps.view("192.168.1.100", "", "today", t0 + 35).apps, "name")
	check("devapps counts 1 active minute at 6144B and deduplicates within the same minute",
		ba2.YouTube and ba2.YouTube.bytes == 56144 and ba2.YouTube.mins == 1)

	devapps.record_batch(t0 + 60, { { ip = "192.168.1.100", app = "YouTube", bytes = 7000 }, { ip = "192.168.1.100", app = "Bilibili", bytes = 12000 } })
	local t_hr15 = t0 + 3300
	devapps.record_batch(t_hr15, { { ip = "192.168.1.100", app = "Bilibili", bytes = 25000 } })
	local ckpt = load_j(dir .. "/appstats.json", function() return nil end)
	check("devapps persists to unified v2 appstats ledger", type(ckpt) == "table" and tonumber(ckpt.v) == 2 and ckpt.days and ckpt.days["2026-06-15"] and ckpt.days["2026-06-15"].hours)

	local v3 = devapps.view("192.168.1.100", "", "today", t_hr15 + 30)
	local ba3 = by_key(v3.apps, "name")
	check("devapps.view resolves offline custom name ENICS via ip_to_mac + names.json",
		v3.ip == "192.168.1.100" and v3.mac == "aa:bb:cc:dd:ee:10" and v3.name == "ENICS")
	check("devapps.view reads unified ledger without appstats double-count/floor drift",
		ba3.YouTube and ba3.YouTube.bytes == 63144 and ba3.YouTube.mins == 2 and ba3.Bilibili and ba3.Bilibili.bytes == 37000 and ba3.Bilibili.mins == 2)
	check("devapps.view marks active_now within 90s and excludes older apps",
		ba3.Bilibili.active == true and ba3.YouTube.active == false and #v3.active_now == 1 and v3.active_now[1] == "Bilibili")
	check("devapps.view joins qos.json blocked, dscp, rule_id, and global_blocked",
		ba3.YouTube.blocked == true and ba3.YouTube.rule_id == 11 and ba3.Bilibili.blocked == false and ba3.Bilibili.dscp == "af41"
		and ba3.Bilibili.rule_id == 12 and ba3.TikTok == nil and v3.hourly_available == true)
	check("devapps.view returns 24 hourly buckets with accurate 14h and 15h totals",
		#v3.hours == 24 and v3.hours[1].hour == "00" and v3.hours[24].hour == "23"
		and v3.hours[15].hour == "14" and v3.hours[15].total_bytes == 77192 and v3.hours[15].total_mins == 3
		and v3.hours[16].hour == "15" and v3.hours[16].total_bytes == 25000 and v3.hours[16].total_mins == 1)
	local vy = devapps.view("", "AA:BB:CC:DD:EE:10", "yesterday", t_hr15 + 30)
	check("devapps.view MAC-only lookup resolves device; empty yesterday is zero", vy.ip == "192.168.1.100" and vy.name == "ENICS" and vy.total_bytes == 0 and vy.hourly_available == true)

	for d_off = 1, 9 do devapps.record_batch(t0 + d_off * 86400, { { ip = "192.168.1.100", app = "YouTube", bytes = 8000 } }) end
	local pdoc, dcnt = load_j(dir .. "/appstats.json"), 0
	for _ in pairs(pdoc.days or {}) do dcnt = dcnt + 1 end
	check("devapps prunes unified rolling history to at most 7 days", dcnt == 7 and pdoc.days["2026-06-15"] == nil and pdoc.days["2026-06-24"] ~= nil)

	appsm.setup(make_mock_deps(dir, {
		load_names = function() return { ["AA:BB:CC:DD:EE:10"] = "ENICS" } end,
		ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end,
		is_trusted_proxy = function(ip) return ip == "192.168.1.5" end,
	}))
	local asr = appsm.appstats("custom", "2026-06-20", "2026-06-24")
	check("apps.appstats resolves offline custom name ENICS in dev[] and per_app[] from unified ledger",
		asr and #asr.dev == 1 and asr.dev[1].name == "ENICS" and asr.dev[1].mac == "aa:bb:cc:dd:ee:10" and asr.per_app.YouTube[1].name == "ENICS"
		and asr.hourly_available == true and asr.apps[1].bytes == asr.dev[1].bytes)
	check("apps.qosadd refuses to block a trusted proxy IP", appsm.qosadd("192.168.1.5", "YouTube", "block").success == false)

	local s_apps = { apps = {
		{ name = "YouTube", sigs = { { host = "youtube.com" }, { host = "googlevideo.com" }, { host = "bad host; inject" }, { host = "1.2.3.4" }, { host = "nodot" } } },
		{ name = "TikTok", sigs = { { host = "tiktok.com" }, { host = "tiktokcdn.com" } } },
		{ name = "GameA", sigs = { { host = "gamea.example.com" } } },
	} }
	local s_qos = { rules = {
		{ id = 1, ip = "192.168.1.100", app = "YouTube", action = "block" },
		{ id = 2, ip = "192.168.1.5", app = "YouTube", action = "block" },
		{ id = 3, ip = "192.168.1.0/24", app = "YouTube", action = "block" },
		{ id = 4, ip = "", app = "TikTok", action = "block" },
		{ id = 5, ip = "", app = "GameA", action = "dscp", dscp = "ef" },
	} }
	local s_ips, tmap = { GameA = { "203.0.113.10", "198.18.0.5" } }, { ["192.168.1.5"] = true }
	local dae, dip_n, blk_n = devapps.render_honk_routing(s_qos, s_ips, s_apps, function(ip) return tmap[ip] == true end, tmap)
	local p_blk = dae:find("sip(192.168.1.100) && domain(suffix: googlevideo.com, suffix: youtube.com) -> block", 1, true)
	local p_glb = dae:find("domain(suffix: tiktok.com, suffix: tiktokcdn.com) -> block", 1, true)
	local p_dip = dae:find("dip(203.0.113.10) && !dport(53) -> direct(must)", 1, true)
	check("devapps.render_honk_routing emits per-device & global block rules before direct bypass",
		dip_n == 1 and blk_n == 2 and p_blk and p_glb and p_dip and p_blk < p_dip and p_glb < p_dip)
	check("devapps.render_honk_routing never blocks trusted proxy IP or CIDR containing it and filters invalid hosts",
		not dae:find("192.168.1.5", 1, true) and not dae:find("192.168.1.0/24", 1, true)
		and not dae:find("inject", 1, true) and not dae:find("1.2.3.4", 1, true)
		and not dae:find("nodot", 1, true) and not dae:find("198.18.0.5", 1, true))
	local edae, edip, eblk = devapps.render_honk_routing({ rules = {} }, s_ips, s_apps, nil, {})
	check("devapps.render_honk_routing reconciles cleanly to empty template when all rules removed",
		edip == 0 and eblk == 0 and edae:find("no per-app QoS addresses learned yet", 1, true) ~= nil)
end)

-- ---------- 15b. devapps unified ledger DHCP reuse guard + daemon checkpoint/dirty ----------
with_tmpdir(function(dir)
	local appledger = require "zora.app_ledger"
	local now = os.time()
	local today = os.date("%Y-%m-%d", now)
	local yday = appledger.shift_day(today, 1)
	local mac_a, mac_b = "aa:aa:aa:aa:aa:01", "bb:bb:bb:bb:bb:02"
	jsonm.save(dir .. "/zora-appstats.json", {
		v = 2, day = today, updated = now,
		days = {
			[yday] = {
				devs = { [mac_a] = { ip = "192.168.1.50", mac = mac_a } },
				hours = { ["10"] = { [mac_a] = { AppA = { b = 1000, u = 100, d = 900 } } } },
				daily = {}, lasts = {}, low = {},
			},
			[today] = {
				devs = { [mac_b] = { ip = "192.168.1.50", mac = mac_b } },
				hours = { ["11"] = { [mac_b] = { AppB = { b = 2000, u = 200, d = 1800 } } } },
				daily = {}, lasts = {}, low = {},
			},
		},
		proxy = {}, node = {}, ph = {}, pdays = {},
		_min = { key = "", k = 0, devs = {} },
	})
	devapps.setup(make_mock_deps(dir, {
		ip_to_mac = function() return { ["192.168.1.50"] = mac_b } end,
		collect_devices_lite = function() return {} end,
		load_names = function() return {} end,
		now_fn = function() return now end,
	}))
	local vb = devapps.view("192.168.1.50", mac_b, "week", now)
	local va = devapps.view("192.168.1.50", mac_a, "week", now)
	local vbh, vah = by_key(vb.hours, "hour"), by_key(va.hours, "hour")
	check("devapps.view DHCP IP reuse stays scoped to resolved MAC across week",
		vb.total_bytes == 2000 and va.total_bytes == 1000
		and vbh["10"].total_bytes == 0 and vbh["11"].total_bytes == 2000
		and vah["10"].total_bytes == 1000 and vah["11"].total_bytes == 0)

	local dir2 = dir .. "/daemon_ckpt"
	nfs.mkdirr(dir2)
	local t0 = mk_ts(2026, 6, 15, 11, 0, 0)
	local prev_daemon = rawget(_G, "ZORA_DAEMON")
	local ok_d, err_d = pcall(function()
		rawset(_G, "ZORA_DAEMON", true)
		devapps.setup(make_mock_deps(dir2, {
			ip_to_mac = function() return { ["192.168.1.50"] = mac_b } end,
			collect_devices_lite = function() return {} end,
			load_names = function() return {} end,
			now_fn = function() return t0 end,
		}))
		devapps.record_batch(t0, { { ip = "192.168.1.50", app = "YouTube", bytes = 1000 } })
		local state_throttled = jsonm.load(dir2 .. "/appstats.json", function() return nil end)
		devapps.record_batch(t0 + 900, { { ip = "192.168.1.50", app = "YouTube", bytes = 2000 } })
		local state_ckpt = jsonm.load(dir2 .. "/appstats.json", function() return nil end)
		local day = os.date("%Y-%m-%d", t0)
		local hh = os.date("%H", t0 + 900)
		local row = state_ckpt and state_ckpt.days and state_ckpt.days[day] and state_ckpt.days[day].hours
			and state_ckpt.days[day].hours[hh] and state_ckpt.days[day].hours[hh][mac_b]
			and state_ckpt.days[day].hours[hh][mac_b].YouTube
		check("devapps daemon periodic 900s checkpoint persists buffered tmpfs totals",
			state_throttled == nil and row and row.b == 3000)
	end)
	rawset(_G, "ZORA_DAEMON", prev_daemon)
	if not ok_d then error(err_d, 0) end
end)

-- ---------- 16. Scheduled per-device per-app blocking (Phase 2) ----------
with_tmpdir(function(dir)
	local s_nil, e_nil = devapps.normalize_schedule(nil)
	local s_emp, e_emp = devapps.normalize_schedule("")
	local s_alw, e_alw = devapps.normalize_schedule("always")
	check("devapps.normalize_schedule returns nil (no err) for nil, empty, and 'always'",
		s_nil == nil and e_nil == nil and s_emp == nil and e_emp == nil and s_alw == nil and e_alw == nil and devapps.format_schedule(nil) == "")

	local s_def, e_def = devapps.normalize_schedule("09:00-17:00")
	check("devapps.normalize_schedule defaults days to 1..7 and formats canonically",
		e_def == nil and s_def and s_def.start == "09:00" and s_def.stop == "17:00" and #s_def.days == 7
		and devapps.format_schedule(s_def) == "09:00-17:00@1,2,3,4,5,6,7")
	local s_ov, e_ov = devapps.normalize_schedule("22:00-07:00@5,1,3,2,4,1")
	check("devapps.normalize_schedule deduplicates & sorts days for overnight window",
		e_ov == nil and s_ov and s_ov.start == "22:00" and s_ov.stop == "07:00" and devapps.format_schedule(s_ov) == "22:00-07:00@1,2,3,4,5")
	local s_tbl, e_tbl = devapps.normalize_schedule({ start = "21:30", ["end"] = "06:45", days = { 7, 6, 6 } })
	check("devapps.normalize_schedule accepts table with 'end' alias",
		e_tbl == nil and s_tbl and devapps.format_schedule(s_tbl) == "21:30-06:45@6,7")

	local bad_sch_ok = true
	for _, s in ipairs({ "10:00-10:00", "25:00-07:00", "22:00-07:60", "22:00-07:00@0,8", "22:00-07:00@", "not-a-schedule" }) do
		local sv, ev = devapps.normalize_schedule(s)
		if sv ~= nil or ev == nil then bad_sch_ok = false end
	end
	check("devapps.normalize_schedule rejects start==stop, bad times, and bad days", bad_sch_ok)

	local function ts6(day, h, m) return mk_ts(2026, 6, day, h, m, 0) end
	local sch_day = devapps.normalize_schedule("09:00-17:00@1,2,3,4,5")
	check("devapps.is_schedule_active handles same-day inclusive start / exclusive end",
		devapps.is_schedule_active(nil, ts6(15, 12, 0)) == true
		and devapps.is_schedule_active(sch_day, ts6(15, 8, 59)) == false and devapps.is_schedule_active(sch_day, ts6(15, 9, 0)) == true
		and devapps.is_schedule_active(sch_day, ts6(15, 16, 59)) == true and devapps.is_schedule_active(sch_day, ts6(15, 17, 0)) == false
		and devapps.is_schedule_active(sch_day, ts6(20, 12, 0)) == false)
	local sch_night = devapps.normalize_schedule("22:00-07:00@1,2,3,4,5")
	check("devapps.is_schedule_active handles overnight Mon-Fri wrap accurately",
		devapps.is_schedule_active(sch_night, ts6(15, 21, 59)) == false and devapps.is_schedule_active(sch_night, ts6(15, 23, 30)) == true
		and devapps.is_schedule_active(sch_night, ts6(16, 1, 30)) == true and devapps.is_schedule_active(sch_night, ts6(16, 7, 0)) == false
		and devapps.is_schedule_active(sch_night, ts6(20, 1, 30)) == true and devapps.is_schedule_active(sch_night, ts6(20, 23, 30)) == false
		and devapps.is_schedule_active(sch_night, ts6(21, 1, 30)) == false and devapps.is_schedule_active(sch_night, ts6(15, 1, 30)) == false)

	local s_apps = { apps = { { name = "YouTube", sigs = { { host = "youtube.com" } } }, { name = "TikTok", sigs = { { host = "tiktok.com" } } } } }
	local s_qos = { rules = { { id = 21, ip = "192.168.1.100", app = "YouTube", action = "block", schedule = sch_night }, { id = 22, ip = "192.168.1.100", app = "TikTok", action = "block" } } }
	local dw, _, bw = devapps.render_honk_routing(s_qos, {}, s_apps, nil, {}, ts6(15, 14, 0))
	local da, _, ba = devapps.render_honk_routing(s_qos, {}, s_apps, nil, {}, ts6(15, 23, 30))
	check("devapps.render_honk_routing omits inactive scheduled block and emits active one",
		bw == 1 and not dw:find("youtube.com", 1, true) and dw:find("tiktok.com", 1, true) ~= nil and ba == 2
		and da:find("sip(192.168.1.100) && domain(suffix: youtube.com) -> block", 1, true) ~= nil
		and da:find("sip(192.168.1.100) && domain(suffix: tiktok.com) -> block", 1, true) ~= nil)

	local sig_rules = { rules = {
		{ id = 30, ip = "192.168.1.100", app = "YouTube", action = "block", schedule = sch_night },
		{ id = 10, ip = "192.168.1.100", app = "Bilibili", action = "block", schedule = sch_day },
		{ id = 20, ip = "192.168.1.100", app = "TikTok", action = "block" },
	} }
	local sb, sa = devapps.schedule_signature(sig_rules, ts6(15, 21, 59)), devapps.schedule_signature(sig_rules, ts6(15, 22, 0))
	local sd = devapps.schedule_signature(sig_rules.rules, ts6(15, 10, 0))
	local se = devapps.schedule_signature({ rules = { { id = 1, app = "TikTok", action = "block" } } }, ts6(15, 10, 0))
	check("devapps.schedule_signature detects transitions deterministically across window boundaries",
		sb == "10:0,30:0" and sa == "10:0,30:1" and sd == "10:1,30:0" and sb ~= sa and se == "")

	local p2_now, p2_applied = ts6(15, 14, 0), 0
	jsonm.save(dir .. "/app_qos.json", { seq = 0, rules = {} })
	appsm.setup(make_mock_deps(dir, {
		apply_qos = function() p2_applied = p2_applied + 1; return true end,
		normalize_schedule = devapps.normalize_schedule, format_schedule = devapps.format_schedule,
		is_schedule_active = devapps.is_schedule_active, now_fn = function() return p2_now end,
	}))
	check("apps.qosadd rejects invalid schedule on block rule", appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-22:00").success == false)
	local r_a1, ql1 = appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-07:00@1,2,3,4,5"), appsm.qoslist()
	check("apps.qosadd creates scheduled block rule and qoslist reports active_now=false outside window",
		r_a1.success and r_a1.id == 1 and r_a1.schedule_str == "22:00-07:00@1,2,3,4,5"
		and #ql1.rules == 1 and ql1.rules[1].schedule_str == "22:00-07:00@1,2,3,4,5" and ql1.rules[1].active_now == false)
	p2_now = ts6(15, 23, 30)
	local ql2 = appsm.qoslist()
	check("apps.qoslist reports active_now=true inside scheduled window", #ql2.rules == 1 and ql2.rules[1].active_now == true)
	local r_upd, ql3 = appsm.qosadd("192.168.1.100", "YouTube", "block", "09:00-17:00@1,2,3,4,5"), appsm.qoslist()
	check("apps.qosadd updates existing block rule schedule in place without duplicating",
		r_upd.success and r_upd.id == 1 and r_upd.updated and #ql3.rules == 1 and ql3.rules[1].id == 1
		and ql3.rules[1].schedule_str == "09:00-17:00@1,2,3,4,5" and ql3.rules[1].active_now == false)
	local r_alw, ql4 = appsm.qosadd("192.168.1.100", "YouTube", "block", "always"), appsm.qoslist()
	check("apps.qosadd clears schedule back to always when passed 'always'",
		r_alw.success and r_alw.id == 1 and r_alw.schedule_str == "" and #ql4.rules == 1
		and ql4.rules[1].schedule == nil and ql4.rules[1].schedule_str == "" and ql4.rules[1].active_now == true and p2_applied == 3)

	appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-07:00@1,2,3,4,5")
	devapps.setup(make_mock_deps(dir, { ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end }))
	local vw_w, vw_a = devapps.view("192.168.1.100", "", "today", ts6(15, 14, 0)), devapps.view("192.168.1.100", "", "today", ts6(15, 23, 30))
	check("devapps.view exposes schedule, schedule_str, and block_active accurately",
		#vw_w.apps == 1 and vw_w.apps[1].blocked and vw_w.apps[1].schedule_str == "22:00-07:00@1,2,3,4,5"
		and vw_w.apps[1].block_active == false and #vw_a.apps == 1 and vw_a.apps[1].block_active == true)
end)

-- ---------- 16b. Presence & trafficlive zombie-conntrack / ARP-0x0 accuracy ----------
with_tmpdir(function(dir)
	local z_now = 1766500000
	local z_day, z_hkey = os.date("%Y-%m-%d", z_now), os.date("%Y-%m-%d %H", z_now)
	local z_hist, z_live = dir .. "/traffic_history.json", dir .. "/zora-traffic-live.json"
	jsonm.save(dir .. "/known_devices.json", {
		["aa:bb:cc:dd:ee:91"] = { first = z_now - 7200, assumed = false }, ["aa:bb:cc:dd:ee:92"] = { first = z_now - 7200, assumed = false },
		["aa:bb:cc:dd:ee:93"] = { first = z_now - 7200, assumed = false }, ["aa:bb:cc:dd:ee:94"] = { first = z_now - 7200, assumed = false },
	})
	local function save_zh(devs)
		local b = { du = 500 * devs, dd = 500 * devs, pu = 0, pd = 0, dev = { ["192.168.1.192"] = { 500, 500, 0, 0 }, ["192.168.1.193"] = { 500, 500, 0, 0 } } }
		if devs == 3 then b.dev["192.168.1.194"] = { 500, 500, 0, 0 } end
		jsonm.save(z_hist, { hours = { [z_hkey] = b }, days = { [z_day] = b } })
	end
	local function save_zl(ts, du, dd)
		jsonm.save(z_live, { ts = ts, dt = 2,
			bps = { ["192.168.1.192"] = { du = 0, dd = 0, pu = 0, pd = 0 }, ["192.168.1.193"] = { du = du, dd = dd, pu = 0, pd = 0 } },
			conns = { ["192.168.1.192"] = 5, ["192.168.1.193"] = 2 } })
	end
	save_zh(2); save_zl(z_now, 100, 200); jsonm.save(dir .. "/limits.json", { rules = {} }); jsonm.save(dir .. "/names.json", {})

	local z_devs = {
		{ mac = "aa:bb:cc:dd:ee:91", ip = "192.168.1.192", host = "ZombiePhone", vendor = "Apple", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:92", ip = "192.168.1.193", host = "ActiveBps", vendor = "Apple", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:93", ip = "192.168.1.194", host = "ReachablePC", vendor = "Intel", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:94", ip = "192.168.1.195", host = "ArpingBox", vendor = "Dell", blocked = false },
	}
	local z_neigh = "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 REACHABLE\n192.168.1.193 lladdr aa:bb:cc:dd:ee:92 REACHABLE\n192.168.1.194 lladdr aa:bb:cc:dd:ee:93 REACHABLE\n192.168.1.195 lladdr aa:bb:cc:dd:ee:94 REACHABLE\n"
	local zprobe, zprobed = make_l2_probe({ ["192.168.1.195"] = true })
	presm.setup(make_mock_deps(dir, {
		HIST_TMP = z_hist, HIST_FILE = z_hist, LIVE_FILE = z_live,
		collect_devices_lite = function() return z_devs end, read_neigh = function() return z_neigh end,
		probe_l2_batch = zprobe, now_fn = function() return z_now end,
	}))
	presm.sample(z_now)
	z_neigh = "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 STALE\n192.168.1.193 lladdr aa:bb:cc:dd:ee:92 STALE\n192.168.1.194 lladdr aa:bb:cc:dd:ee:93 REACHABLE\n192.168.1.195 lladdr aa:bb:cc:dd:ee:94 STALE\n"
	z_now = z_now + 95; save_zl(z_now, 128, 256); presm.sample(z_now)
	z_neigh = z_neigh:gsub("192%.168%.1%.192 lladdr aa:bb:cc:dd:ee:91 STALE", "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 FAILED")
	z_now = z_now + 15; save_zl(z_now, 128, 256); presm.sample(z_now)

	local zm = by_key(presm.view(z_now).devices, "mac")
	check("presence does NOT keep zombie-conntrack (conns>0, bps=0, STALE/FAILED) device online",
		zm["aa:bb:cc:dd:ee:91"] and zm["aa:bb:cc:dd:ee:91"].online == false and (zprobed["192.168.1.192"] or 0) == 2)
	check("presence keeps device online via bps>0, neigh.live=true, or arping L2 success",
		zm["aa:bb:cc:dd:ee:92"].online and zm["aa:bb:cc:dd:ee:93"].online and zm["aa:bb:cc:dd:ee:94"].online and (zprobed["192.168.1.195"] or 0) >= 1)

	save_zh(3)
	trm.setup(make_mock_deps(dir, {
		HIST_TMP = z_hist, HIST_FILE = z_hist, LIVE_FILE = z_live, now_fn = function() return z_now end, ip_to_mac = presm.ip_to_mac,
		collect_devices_lite = function() return {
			{ ip = "192.168.1.192", mac = "aa:bb:cc:dd:ee:91", host = "ZombiePhone", vendor = "Apple", online = false, blocked = false },
			{ ip = "192.168.1.193", mac = "aa:bb:cc:dd:ee:92", host = "ActiveBps", vendor = "Apple", online = false, blocked = false },
			{ ip = "192.168.1.194", mac = "aa:bb:cc:dd:ee:93", host = "ReachablePC", vendor = "Intel", online = true, blocked = false },
		} end,
	}))
	local tl_z = trm.trafficlive("today")
	local zrow = by_key(tl_z.devices, "ip")
	check("trafficlive keeps dev.online=false client offline even when conns>0 at 0 B/s",
		zrow["192.168.1.192"].conns == 5 and zrow["192.168.1.192"].online == false
		and zrow["192.168.1.193"].online and zrow["192.168.1.194"].online and tl_z.summary.active_hosts == 2)

	local pres_src = read_all("./root/usr/lib/lua/zora/presence.lua") or ""
	check("zora.core skips /proc/net/arp Flags==0x0 and uses IDX.read_presence_online",
		H.core_src:find('flags ~= "0x0"', 1, true) ~= nil
		and H.core_src:find("IDX.read_presence_online = function", 1, true) ~= nil
		and H.core_src:find("IDX.parse_neigh_state = function", 1, true) ~= nil)
	check("presence.lua uses arping -w 2 for DTIM wake margin", pres_src:find("arping -q -I br-lan -f -c 2 -w 2", 1, true) ~= nil)
end)

-- ---------- 17. Device type classification (guess_type) & manual icon override (deviceiconset) ----------
with_tmpdir(function(dir)
	-- 17a. guess_type()
	local gt_s = extract_core_slice(H.core_src, "local function guess_type(", "\n-- ============================================================\n-- Whitelist,")
	check("zora.core guess_type block located for harness", gt_s ~= nil)
	if gt_s then
		local gt_ld, gt_err = compile_harness("zora_guess_type_harness", gt_s .. "\nreturn guess_type\n")
		check("zora.core guess_type compiles cleanly", gt_ld ~= nil and gt_err == nil)
		if gt_ld then
			local gt = gt_ld()
			for _, g in ipairs({
				{ "guess_type classifies PVE-SmartPlug as iot (NOT server)", { { "PVE-SmartPlug", "Espressif", nil, nil, "iot" }, { "PVE-SmartPlug", "Proxmox", nil, nil, "iot" }, { "PVE-Switch", "", nil, nil, "iot" }, { "TP-Link-Plug", "TP-Link", nil, nil, "iot" }, { "Smart-Outlet", "", nil, nil, "iot" } } },
				{ "guess_type classifies Apple-Shufang/Woshi/Keting as apple (NOT iot via 'fan')", { { "Apple-Shufang", "Apple", nil, nil, "apple" }, { "Apple-Shufang", "", nil, nil, "apple" }, { "Apple-Woshi", "Apple", nil, nil, "apple" }, { "Apple-Keting", "Apple", nil, nil, "apple" } } },
				{ "guess_type still matches real fans via word boundary / explicit compounds", { { "zhimi.fan.za5", "Xiaomi", nil, nil, "iot" }, { "StandingFan", "Xiaomi", nil, nil, "iot" }, { "AirFan", "", nil, nil, "iot" } } },
				{ "guess_type classifies HomePod as speaker", { { "HomePod-Mini", "Apple", nil, nil, "speaker" } } },
				{ "guess_type classifies Chars-Air, Mac, MacBook, iMac as computer", { { "Chars-Air", "Apple", nil, nil, "computer" }, { "Mac", "Apple", nil, nil, "computer" }, { "mac", "", nil, nil, "computer" }, { "MacBook-Pro", "Apple", nil, nil, "computer" }, { "iMac", "Apple", nil, nil, "computer" } } },
				{ "guess_type classifies Docker 02:42: MAC prefix as server", { { "", "", "02:42:ac:11:00:02", nil, "server" }, { "a1b2c3d4", "", "02:42:AC:11:00:09", nil, "server" } } },
				{ "guess_type classifies tp-link, asus, rt-ac, be6500 as network", { { "TP-Link-XDR5480", "", nil, nil, "network" }, { "ASUS-RT-AC68U", "", nil, nil, "network" }, { "RT-AC86U", "", nil, nil, "network" }, { "BE6500", "Xiaomi", nil, nil, "network" } } },
				{ "guess_type classifies qnap-ups and word-bounded ups as server without false positive on backups", { { "QNAP-UPS", "", nil, nil, "server" }, { "APC-UPS", "", nil, nil, "server" }, { "backups", "", nil, nil, "unknown" } } },
				{ "guess_type preserves Nintendo Switch as console and respects custom alias over raw host", { { "Nintendo-Switch", "Nintendo", nil, nil, "console" }, { "Switch", "Nintendo", nil, nil, "console" }, { "PVE-SmartPlug", "Proxmox", "aa:bb:cc:dd:ee:ff", "pve", "iot" }, { "书房设备", "Apple", "aa:bb:cc:dd:ee:ff", "MacBook-Pro", "computer" } } },
			}) do
				local ok_g = true
				for _, t in ipairs(g[2]) do if gt(t[1], t[2], t[3], t[4]) ~= t[5] then ok_g = false end end
				check(g[1], ok_g)
			end
		end
	end

	-- 17b. methods.deviceiconset()
	local di_s = extract_core_slice(H.core_src, "function methods.deviceiconset(", "\n-- Called from the init script at boot:")
	check("zora.core deviceiconset block located for harness", di_s ~= nil)
	if di_s then
		local icons_p, unlinked = dir .. "/device_icons.json", {}
		local di_ld, di_err = compile_harness("zora_deviceiconset_harness", di_s .. "\nreturn methods.deviceiconset\n", {
			methods = {}, IDX = { dev_icons_file = icons_p }, normalize_mac = netm.normalize_mac,
			lock_acquire = jsonm.lock, lock_release = jsonm.unlock, load_json_map = jsonm.load, save_json_map = jsonm.save,
			fs = { unlink = function(p) unlinked[#unlinked + 1] = p end }, ok = ok_fn, err = err_fn,
		})
		check("zora.core deviceiconset compiles cleanly", di_ld ~= nil and di_err == nil)
		if di_ld then
			local set_ic = di_ld()
			local r_bm = set_ic("not-a-mac", "homepod")
			check("deviceiconset rejects invalid MAC", r_bm and r_bm.success == false and r_bm.error == "invalid mac")
			check("deviceiconset rejects uppercase, leading dash, traversal, and >64-char icons",
				set_ic("aa:bb:cc:dd:ee:01", "HomePod").success == false and set_ic("aa:bb:cc:dd:ee:01", "-bad").success == false
				and set_ic("aa:bb:cc:dd:ee:01", "../evil").success == false and set_ic("aa:bb:cc:dd:ee:01", string.rep("a", 65)).success == false)
			local r_set = set_ic("AA-BB-CC-DD-EE-01", "homepod_mini-1")
			check("deviceiconset normalizes MAC, persists icon, and invalidates /tmp/zora-devmeta.json",
				r_set.success and r_set.mac == "aa:bb:cc:dd:ee:01" and r_set.icon == "homepod_mini-1"
				and load_j(icons_p)["aa:bb:cc:dd:ee:01"] == "homepod_mini-1" and unlinked[#unlinked] == "/tmp/zora-devmeta.json")
			local r_clr = set_ic("aa:bb:cc:dd:ee:01", "")
			check("deviceiconset clears override when icon is empty string",
				r_clr.success and r_clr.icon == "" and load_j(icons_p)["aa:bb:cc:dd:ee:01"] == nil)
		end
	end

	-- 17c. Registration & ACL
	local lt = core_list()
	check("deviceiconset is registered in zora.core list with mac and icon args",
		type(lt) == "table" and type(lt.deviceiconset) == "table" and lt.deviceiconset.mac == "" and lt.deviceiconset.icon == "")
	check("zora.core wires IDX.dev_icons_file, HANDLERS.deviceiconset, and icon on collect_devices(_lite)",
		H.core_src:find('IDX.dev_icons_file = STATE_DIR .. "/device_icons.json"', 1, true) ~= nil
		and H.core_src:find("deviceiconset      = { f = function() return methods.deviceiconset(req.mac, req.icon) end", 1, true) ~= nil)
	check("deviceiconset is granted in both zora-core.json and luci-theme-zora.json ACL write lists", acl_has("write", "deviceiconset"))
end)

-- ---------- 18. zora.devapps concrete endpoints tracking & appendpoints RPC ----------
with_tmpdir(function(dir)
	local ep_dests = dir .. "/zora-app-dests.json"
	jsonm.save(dir .. "/appstats.json", { day = "2026-06-20", apps = {}, dev = {} })
	jsonm.save(dir .. "/known_devices.json", { ["aa:bb:cc:dd:ee:21"] = { last_ip = "192.168.1.113" }, ["aa:bb:cc:dd:ee:22"] = { last_ip = "192.168.1.114" }, ["aa:bb:cc:dd:ee:23"] = { last_ip = "192.168.1.115" } })
	jsonm.save(dir .. "/app_qos.json", { seq = 0, rules = {} })
	devapps.setup(make_mock_deps(dir, {
		load_names = function() return { ["aa:bb:cc:dd:ee:21"] = "MacBook-Pro", ["aa:bb:cc:dd:ee:22"] = "iPhone-16", ["aa:bb:cc:dd:ee:23"] = "iPad-Air" } end,
		ip_to_mac = function() return { ["192.168.1.113"] = "aa:bb:cc:dd:ee:21", ["192.168.1.114"] = "aa:bb:cc:dd:ee:22", ["192.168.1.115"] = "aa:bb:cc:dd:ee:23" } end,
	}))

	local t0 = mk_ts(2026, 6, 20, 10, 0, 0)
	devapps.record_batch(t0, { { ip = "192.168.1.115", app = "GitHub", bytes = 9000 } })
	check("devapps.record_batch does not write dests_file when entries lack host/dst_ip", nfs.stat(ep_dests) == nil)

	devapps.record_batch(t0 + 10, {
		{ ip = "192.168.1.113", app = "GitHub", bytes = 10000, host = "API.GitHub.COM.", dst_ip = "140.82.113.1", mode = "proxy", outbound = "Proxy" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 2000, host = "api.github.com", dst_ip = "140.82.113.2", mode = "direct", outbound = "direct" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 3000, host = "api.github.com", dst_ip = "140.82.113.3", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000, host = "api.github.com", dst_ip = "140.82.113.4", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000, host = "api.github.com", dst_ip = "140.82.113.6", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000, host = "api.github.com", dst_ip = "140.82.113.7", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000, host = "api.github.com", dst_ip = "140.82.113.2", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 5000, host = "", dst_ip = "140.82.121.4", mode = "direct", outbound = "direct" },
		{ ip = "192.168.1.114", app = "GitHub", bytes = 25000, host = "api.github.com", dst_ip = "140.82.113.9", mode = "proxy", outbound = "JP-Node" },
		{ ip = "192.168.1.114", app = "GitHub", bytes = 4000, host = "raw.githubusercontent.com", dst_ip = "185.199.108.133", mode = "proxy", outbound = "JP-Node" },
	})
	local ddoc = load_j(ep_dests, function() return nil end)
	local g113 = ddoc and ddoc.devs and ddoc.devs["192.168.1.113"] and ddoc.devs["192.168.1.113"].GitHub
	local ra, ri = g113 and g113["api.github.com"], g113 and g113["140.82.121.4"]
	check("devapps.record_batch populates tmpfs dests with lowercase key, d/p split, MRU 6-IP cap, and IP-only entry",
		ddoc and ddoc.v == 1 and ddoc.day == "2026-06-20" and ra and ra.h == "api.github.com" and ra.d == 2000 and ra.p == 18000
		and ra.n == 8 and ra.g == "HK-Auto" and #ra.ips == 6 and ra.ips[1] == "140.82.113.2"
		and ri and ri.h == "" and ri.d == 5000 and ri.p == 0 and ri.ips[1] == "140.82.121.4")

	local bsigs, blrn = {}, {}
	for i = 1, 40 do bsigs[i] = "s" .. i .. ".github.com"; blrn[i] = "140.82.1." .. i end
	local dve = devapps.endpoints("GitHub", "192.168.1.113", "", t0 + 25, { sigs = bsigs, learned_ips = blrn, app_class = "dev", app_display = "GitHub" })
	local dvm = devapps.endpoints("GitHub", "", "AA:BB:CC:DD:EE:21", t0 + 50, {})
	check("devapps.endpoints per-(device, app) returns sorted endpoints, active<=30s, MAC lookup, and 30-item meta caps",
		dve.success and dve.ip == "192.168.1.113" and dve.mac == "aa:bb:cc:dd:ee:21" and dve.total_bytes == 25000
		and dve.direct_bytes == 7000 and dve.proxy_bytes == 18000 and #dve.endpoints == 2
		and dve.endpoints[1].key == "api.github.com" and dve.endpoints[1].active and dve.endpoints[2].key == "140.82.121.4"
		and dve.endpoints[2].host == "" and #dve.devices == 0 and #dve.sigs == 30 and #dve.learned_ips == 30
		and dvm.ip == "192.168.1.113" and #dvm.endpoints == 2 and dvm.endpoints[1].active == false)

	local gle = devapps.endpoints("GitHub", "", "", t0 + 20, { sigs = { "github.com" }, learned_ips = { "140.82.113.1" } })
	local gld = by_key(gle.devices, "ip")
	check("devapps.endpoints global rollup merges endpoints (dev_count=2, ips union<=6) and merges devapps devices",
		gle.success and gle.ip == "" and gle.total_bytes == 54000 and gle.direct_bytes == 7000 and gle.proxy_bytes == 47000
		and #gle.endpoints == 3 and gle.endpoints[1].key == "api.github.com" and gle.endpoints[1].bytes == 45000
		and gle.endpoints[1].dev_count == 2 and #gle.endpoints[1].ips <= 6 and #gle.devices == 3
		and gle.devices[1].ip == "192.168.1.114" and gle.devices[1].name == "iPhone-16" and gle.devices[1].bytes == 29000
		and gle.devices[2].ip == "192.168.1.113" and gle.devices[2].name == "MacBook-Pro" and gle.devices[2].bytes == 25000
		and gld["192.168.1.115"] and gld["192.168.1.115"].name == "iPad-Air" and gld["192.168.1.115"].bytes == 9000)

	local evb = {}
	for i = 1, 24 do evb[i] = { ip = "192.168.1.113", app = "EvictApp", bytes = i * 1000, host = string.format("h%02d.example.com", i), dst_ip = "10.0.0." .. i, mode = "direct" } end
	devapps.record_batch(t0, evb)
	devapps.record_batch(t0 + 600, { { ip = "192.168.1.113", app = "EvictApp", bytes = 100, host = "fresh.example.com", dst_ip = "10.0.1.1", mode = "direct" } })
	local evr = devapps.endpoints("EvictApp", "192.168.1.113", "", t0 + 605, {})
	local evk = by_key(evr.endpoints, "key")
	check("devapps Top-20 eviction drops old low-byte entries (>300s) while keeping top 20 and recent entry",
		#evr.endpoints == 21 and evk["h24.example.com"] ~= nil and evk["h05.example.com"] ~= nil
		and evk["fresh.example.com"] ~= nil and evk["h01.example.com"] == nil and evk["h04.example.com"] == nil)

	local t_nx = mk_ts(2026, 6, 21, 0, 5, 0)
	devapps.record_batch(t_nx, { { ip = "192.168.1.113", app = "GitHub", bytes = 500, host = "gist.github.com", dst_ip = "140.82.113.8", mode = "proxy", outbound = "Proxy" } })
	local rld = devapps.endpoints("GitHub", "", "", t_nx + 5, {})
	check("devapps dests auto-clears on day rollover", #rld.endpoints == 1 and rld.endpoints[1].key == "gist.github.com" and rld.total_bytes == 500)

	local lt = core_list()
	check("appendpoints is registered in zora.core list with app, ip, mac args",
		type(lt) == "table" and type(lt.appendpoints) == "table" and lt.appendpoints.app == "" and lt.appendpoints.ip == "" and lt.appendpoints.mac == "")
	check("appendpoints is granted in both zora-core.json and luci-theme-zora.json ACL read lists", acl_has("read", "appendpoints"))

	local ae_s = extract_core_slice(H.core_src, "function methods.appendpoints(", "\n-- jsonc renders empty tables")
	if ae_s then
		local ae_ld, ae_err = compile_harness("zora_appendpoints_harness", ae_s .. "\nreturn methods.appendpoints\n", {
			methods = {}, trim = trim, normalize_mac = netm.normalize_mac, err = err_fn,
			IDX = { devapps = devapps, collect_devices_lite = function() return { { ip = "192.168.1.113", mac = "aa:bb:cc:dd:ee:21", host = "MacBook-Pro" } } end },
			load_apps = function() return { apps = { { name = "GitHub", class = "dev", sigs = { { host = "github.com" }, { ip = "140.82.113.0/24" } } } } } end,
			load_appips = function() return { GitHub = { "140.82.113.8" } } end,
			load_json_map = function() return {} end,
		})
		check("zora.core methods.appendpoints compiles and handles nil fields safely", ae_ld ~= nil and ae_err == nil)
		if ae_ld then
			local fn = ae_ld()
			local rn, ro = fn(nil, nil, nil), fn("github", nil, nil)
			check("zora.core methods.appendpoints rejects nil app and resolves sigs/learned_ips on case-insensitive match",
				rn and rn.success == false and ro and ro.success and ro.app == "GitHub"
				and #ro.sigs == 2 and ro.sigs[1] == "github.com" and ro.sigs[2] == "140.82.113.0/24"
				and #ro.learned_ips == 1 and ro.learned_ips[1] == "140.82.113.8")
		end
	end
end)

-- ---------- 19. RRD traffic.series + Proxy Ledger daily/stale/prune + Storage status/clean ----------
with_tmpdir(function(dir)
	local r_now = mk_ts(2026, 6, 15, 14, 30, 0)
	local r_live, r_hist, r_mins, r_cur, r_ckpt = dir .. "/live.json", dir .. "/hist.json", dir .. "/mins.json", dir .. "/mincur.json", dir .. "/traffic_mins.json"
	local ring, mpts, htbl, dtbl = {}, {}, {}, {}
	for i = 180, 0, -2 do ring[#ring + 1] = { ts = r_now - i, dd = 100, du = 50, pd = 200, pu = 25, dn = 300, up = 75 } end
	local cur_min = math.floor(r_now / 60) * 60
	for i = 1440, 1, -1 do mpts[#mpts + 1] = { cur_min - i * 60, 600, 300, 1200, 150 } end
	for h = 0, 720 do htbl[os.date("%Y-%m-%d %H", r_now - h * 3600)] = { dd = 36000, du = 18000, pd = 72000, pu = 9000 } end
	for d = 0, 59 do dtbl[os.date("%Y-%m-%d", r_now - d * 86400)] = { dd = 864000, du = 432000, pd = 1728000, pu = 216000 } end
	jsonm.save(r_live, { ts = r_now, dt = 2, bps = {}, conns = {}, capped = {}, ring = ring })
	jsonm.save(r_mins, { v = 1, last_flush = r_now - 100, pts = mpts })
	jsonm.save(r_cur, { t = cur_min, dd = 1000, du = 500, pd = 2000, pu = 250 })
	jsonm.save(r_hist, { updated = r_now, hours = htbl, days = dtbl })

	trm.setup(make_mock_deps(dir, { LIVE_FILE = r_live, HIST_TMP = r_hist, HIST_FILE = r_hist, MINS_TMP = r_mins, MINCUR_TMP = r_cur, MINS_FILE = r_ckpt, now_fn = function() return r_now end }))
	local s3m = trm.series({ span = "3m" })
	check("traffic.series span=3m selects 1s tier with step_sec=1 and exact totals",
		s3m.ok and s3m.resolution == "1s" and s3m.step_sec == 1 and #s3m.points == #ring and s3m.totals.dd == #ring * 100 and s3m.peak_bps == 375)
	local s1h = trm.series({ span = "1h" })
	check("traffic.series span=1h selects 1m tier, merges live mincur, step_sec=60",
		s1h.ok and s1h.resolution == "1m" and s1h.step_sec == 60 and #s1h.points == 61
		and s1h.points[#s1h.points].t == cur_min and s1h.points[#s1h.points].dd == 1000 and s1h.totals.dd == 60 * 600 + 1000)
	local s24 = trm.series({ span = "24h", max_points = 120 })
	check("traffic.series span=24h selects 1m tier and downsamples <= max_points preserving totals",
		s24.ok and s24.resolution == "1m" and #s24.points <= 120 and s24.step_sec > 60 and s24.step_sec % 60 == 0 and s24.totals.dd == 1440 * 600 + 1000)
	local scp = trm.series({ start_ts = r_now - 3600, end_ts = r_now - 3420 })
	check("traffic.series custom 3m window in past selects 1m tier", scp.ok and scp.resolution == "1m" and scp.step_sec == 60 and #scp.points == 4)
	local scl = trm.series({ start_ts = r_now - 120, end_ts = r_now })
	check("traffic.series custom window covered by live ring selects 1s tier and clamps min span to 180s",
		scl.ok and scl.resolution == "1s" and (scl.end_ts - scl.start_ts) == 180)
	local s7d = trm.series({ span = "7d" })
	check("traffic.series span=7d selects 1h tier with <= 180 points", s7d.ok and s7d.resolution == "1h" and s7d.step_sec == 3600 and #s7d.points <= 180)
	local s30 = trm.series({ span = "30d", max_points = 90 })
	check("traffic.series span=30d selects 1h tier and downsamples <= max_points",
		s30.ok and s30.resolution == "1h" and #s30.points <= 90 and s30.step_sec >= 3600 and s30.step_sec % 3600 == 0)
	local s60 = trm.series({ start_ts = r_now - 50 * 86400, end_ts = r_now })
	check("traffic.series >31d window selects 1d tier with step_sec=86400", s60.ok and s60.resolution == "1d" and s60.step_sec == 86400 and #s60.points == 51)
	jsonm.save(r_hist, { updated = r_now, hours = {}, days = dtbl })
	local s30d = trm.series({ span = "30d" })
	check("traffic.series span=30d falls back to 1d when hist.hours absent", s30d.ok and s30d.resolution == "1d" and s30d.step_sec == 86400)
	jsonm.save(r_ckpt, { v = 1, last_flush = r_now, pts = mpts })
	local r_rst = trm.reset()
	check("traffic.reset wipes mins tmpfs, mincur, and flash checkpoint",
		r_rst.success and nfs.stat(r_mins) == nil and nfs.stat(r_cur) == nil and nfs.stat(r_ckpt) == nil)
	trm.setup({})

	-- 19b. Proxy ledger daily buckets, AutoDirect/D1rect exclusion, stale filter & prune
	local pl_dir = dir .. "/pl"; os.execute("mkdir -p " .. pl_dir .. " 2>/dev/null")
	local pl_as, pl_now = pl_dir .. "/appstats.json", mk_ts(2026, 6, 15, 12, 0, 0)
	local d0, d1, d5, d10 = os.date("%Y-%m-%d", pl_now), os.date("%Y-%m-%d", pl_now - 86400), os.date("%Y-%m-%d", pl_now - 5 * 86400), os.date("%Y-%m-%d", pl_now - 10 * 86400)
	jsonm.save(pl_as, {
		day = d0, apps = { YouTube = 9999 }, dev = { ["192.168.1.10"] = { YouTube = 9999 } }, hist = { [d1] = { apps = { YouTube = 1111 }, dev = {} } },
		proxy = { Proxy = 10000, OldGroup = 4000, AutoDirect = 8888, D1rect = 7777, direct = 6666 },
		node = { ["HK-01"] = 10000, DeadNode = 4000, direct = 5000 },
		ph = {
			["yt.example.com"] = { b = 10000, g = { Proxy = 10000 }, n = { ["HK-01"] = 10000 } },
			["old.example.com"] = { b = 4000, g = { OldGroup = 4000 }, n = { DeadNode = 4000 } },
			["cn.example.cn"] = { b = 8888, g = { AutoDirect = 8888 }, n = { direct = 8888 } },
		},
		pdays = {
			[d0] = { g = { Proxy = 1000, AutoDirect = 500, OldGroup = 100 }, n = { ["HK-01"] = 1000, DeadNode = 100 }, h = { ["yt.example.com"] = { b = 1000, g = { Proxy = 1000 }, n = { ["HK-01"] = 1000 } } } },
			[d1] = { g = { Proxy = 2000, D1rect = 300 }, n = { ["HK-01"] = 2000 }, h = { ["yt.example.com"] = { b = 2000, g = { Proxy = 2000 }, n = { ["HK-01"] = 2000 } } } },
			[d5] = { g = { Proxy = 3000 }, n = { ["HK-01"] = 3000 }, h = {} },
			[d10] = { g = { Proxy = 4000 }, n = { ["HK-01"] = 4000 }, h = {} },
			["2026-05-20"] = { g = { Proxy = 9000 }, n = { ["HK-01"] = 9000 }, h = {} },
		},
	})
	jsonm.save(pl_dir .. "/proxy_budget.json", {
		groups = { Proxy = { mult = 1, limit_gb = 50 }, OldGroup = { mult = 2, limit_gb = 10 } },
		nodes = { ["HK-01"] = { mult = 1.5, limit_gb = 100 }, DeadNode = { mult = 1, limit_gb = 5 } },
	})
	modm.setup(make_mock_deps(pl_dir, {
		TMP_DIR = pl_dir .. "/tmp", now_fn = function() return pl_now end,
		proxy = {
			detect = function() return { engine = "honk", label = "Honk" } end,
			fetch_group_now = function() return { Proxy = "HK-01" } end,
			fetch_nodes_health = function() return { ["HK-01"] = { latency_ms = 30 } }, { { name = "HK-01" } } end,
		},
	}))
	local rt, ry, r7, rm, rth, rts = modm.proxyledger("today", ""), modm.proxyledger("yesterday", ""), modm.proxyledger("7d", ""), modm.proxyledger("month", ""), modm.proxyledger("total", ""), modm.proxyledger("total", "1")
	local gt, gy, g7, gm, gh, gs, ns = by_key(rt.groups, "name"), by_key(ry.groups, "name"), by_key(r7.groups, "name"), by_key(rm.groups, "name"), by_key(rth.groups, "name"), by_key(rts.groups, "name"), by_key(rts.nodes, "name")
	check("proxyledger aggregates today/yesterday/7d/month/total daily buckets accurately",
		gt.Proxy.bytes == 1000 and gy.Proxy.bytes == 2000 and g7.Proxy.bytes == 6000 and gm.Proxy.bytes == 10000 and gh.Proxy.bytes == 10000)
	check("proxyledger strips AutoDirect/D1rect/direct from groups, nodes & hosts",
		not gs.AutoDirect and not gs.D1rect and not gs.direct and not ns.direct and not gt.AutoDirect and not gy.D1rect)
	check("proxyledger filters stale policies when show_stale~=1 and annotates active when show_stale=1",
		not gh.OldGroup and gh.Proxy.active and rth.stale_groups >= 1 and rth.stale_nodes >= 1 and rth.stale_count >= 2
		and gs.OldGroup and gs.OldGroup.active == false and ns.DeadNode and ns.DeadNode.active == false)

	local pr_b, pr_s = modm.proxyledgerprune("invalid"), modm.proxyledgerprune("stale")
	local st_s, b_s = load_j(pl_as), load_j(pl_dir .. "/proxy_budget.json")
	check("proxyledgerprune stale removes non-proxy & stale policies from appstats + budgets while keeping active",
		pr_b.success == false and pr_s.ok and st_s.proxy.Proxy == 10000 and not st_s.proxy.OldGroup and not st_s.proxy.AutoDirect and not st_s.proxy.D1rect
		and st_s.node["HK-01"] == 10000 and not st_s.node.DeadNode and not st_s.pdays[d0].g.OldGroup and not st_s.pdays[d0].g.AutoDirect
		and not b_s.groups.OldGroup and b_s.groups.Proxy ~= nil and not b_s.nodes.DeadNode and b_s.nodes["HK-01"] ~= nil
		and tonumber(st_s.v) == 2 and st_s.days[d0].daily["192.168.1.10"].YouTube.b == 9999 and st_s.days[d1] ~= nil)
	local pr_a, st_a = modm.proxyledgerprune("all"), load_j(pl_as)
	check("proxyledgerprune all clears proxy/node/ph/pdays while preserving unified days",
		pr_a.ok and next(st_a.proxy) == nil and next(st_a.node) == nil and next(st_a.ph) == nil and next(st_a.pdays) == nil
		and tonumber(st_a.v) == 2 and st_a.days[d0].daily["192.168.1.10"].YouTube.b == 9999 and st_a.days[d1] ~= nil)

	-- 19c. storagestatus & storageclean
	local sd, st = dir .. "/st", dir .. "/st/tmp"
	os.execute("mkdir -p " .. st .. " 2>/dev/null")
	jsonm.save(sd .. "/appstats.json", {
		day = d0, apps = { YouTube = 5000 }, dev = { ["192.168.1.10"] = { YouTube = 5000 } }, hist = { [d1] = { apps = { YouTube = 200 } } },
		proxy = { Proxy = 12345 }, node = { ["HK-01"] = 12345 },
		ph = { ["api.test"] = { b = 12345, g = { Proxy = 12345 }, n = { ["HK-01"] = 12345 } } },
		pdays = { [d0] = { g = { Proxy = 12345 }, n = { ["HK-01"] = 12345 }, h = {} } },
	})
	for _, f in ipairs({
		{ sd .. "/app_ips.json", '{"YouTube":["1.2.3.4"]}' }, { sd .. "/traffic_history.json", '{"hours":{},"days":{}}' },
		{ sd .. "/traffic_mins.json", '{"v":1,"pts":[]}' }, { st .. "/zora-traffic-live.json", '{"ts":1}' },
		{ sd .. "/presence.json", '{"devs":{}}' }, { st .. "/zora-presence.json", '{"devs":{}}' },
		{ sd .. "/devapps.json", '{"days":{}}' }, { st .. "/zora-devapps.json", '{"days":{}}' },
		{ st .. "/zora-app-dests.json", '{"d":{}}' }, { sd .. "/login.log", "1|ssh|success|1.2.3.4|root|ok\n" },
		{ sd .. "/block-audit.log", "2026-06-15	block	aa:bb:cc:dd:ee:01\n" }, { st .. "/zora-events.log", '{"ts":1,"msg":"hi"}\n' },
		{ sd .. "/fakeip.json", '{"old":1}' }, { sd .. "/honk_seen.json", '{"old":2}' },
	}) do write_all(f[1], f[2]) end
	modm.setup(make_mock_deps(sd, { TMP_DIR = st }))

	local ss1 = modm.storagestatus()
	local ssi = by_key(ss1.items, "id")
	check("storagestatus returns unified datasets including legacy when obsolete remnants exist",
		ss1.ok and ss1.flash_total_bytes > 0 and ss1.tmpfs_total_bytes > 0 and ssi.traffic and ssi.proxyledger and ssi.appstats
		and ssi.presence and not ssi.devapps and ssi.loginlog and ssi.evlog and ssi.evlog.location == "tmpfs" and ssi.legacy and ssi.legacy.bytes > 0 and #ssi.legacy.files == 2)
	check("storageclean rejects calls when confirm ~= 'yes' without deleting files",
		modm.storageclean("legacy", "").success == false and modm.storageclean("legacy", "true").success == false and nfs.stat(sd .. "/fakeip.json") ~= nil)
	local sc_leg = modm.storageclean("legacy", "yes")
	check("storageclean legacy deletes obsolete files and storagestatus omits legacy afterward",
		sc_leg.ok and sc_leg.cleaned and sc_leg.freed_bytes > 0 and not nfs.stat(sd .. "/fakeip.json")
		and not nfs.stat(sd .. "/honk_seen.json") and by_key(modm.storagestatus().items, "id").legacy == nil)
	local sc_as, st_as = modm.storageclean("appstats", "yes"), load_j(sd .. "/appstats.json")
	check("storageclean appstats clears unified day ledger while preserving proxy/node/ph/pdays",
		sc_as.ok and tonumber(st_as.v) == 2 and next(st_as.days) == nil and st_as.proxy.Proxy == 12345 and st_as.node["HK-01"] == 12345)
	check("storageclean handles presence, devapps, loginlog, evlog, traffic & rejects unknown target",
		modm.storageclean("presence", "yes").ok and not nfs.stat(sd .. "/presence.json") and not nfs.stat(st .. "/zora-presence.json")
		and modm.storageclean("devapps", "yes").ok and not nfs.stat(sd .. "/devapps.json") and not nfs.stat(st .. "/zora-app-dests.json")
		and modm.storageclean("loginlog", "yes").ok and (nfs.stat(sd .. "/login.log", "size") or -1) == 0
		and modm.storageclean("evlog", "yes").ok and (nfs.stat(st .. "/zora-events.log", "size") or -1) == 0
		and modm.storageclean("traffic", "yes").ok and not nfs.stat(sd .. "/traffic_mins.json")
		and modm.storageclean("unknown_target", "yes").success == false)

	-- 19d. Verify new RPCs are registered in zora.core list
	local lt = core_list()
	check("zora.core list registers trafficseries, proxyledger args, proxyledgerprune, storagestatus, storageclean",
		type(lt) == "table" and lt.trafficseries and lt.trafficseries.span == "" and lt.trafficseries.max_points == ""
		and lt.proxyledger and lt.proxyledger.range == "" and lt.proxyledger.show_stale == ""
		and lt.proxyledgerprune and lt.proxyledgerprune.mode == "" and lt.storagestatus
		and lt.storageclean and lt.storageclean.target == "" and lt.storageclean.confirm == ""
		and lt.storagepolicyset and lt.storagepolicyset.payload == ""
		and lt.appdel and lt.appdel.id == "" and lt.appdel.confirm == "" and lt.wallpaperupload and lt.wallpaperupload.action == "")
end)

-- ---------- 20. Storage Retention Policy, Log Byte-Cap, Custom App Delete Guard, and Custom Wallpaper ----------
with_tmpdir(function(dir)
	local c1 = jsonm.clamp_storage_policy({ traffic_1m_days = 999, traffic_1h_days = 1, traffic_1d_days = 730, ledger_days = 180, app_days = 180, presence_days = 0, log_max_kb = 16384, evlog_max_lines = 50000 })
	check("clamp_storage_policy enforces generous x86 bounds (up to 730d / 16384KB)",
		c1.traffic_1m_days == 90 and c1.traffic_1h_days == 7 and c1.traffic_1d_days == 730 and c1.ledger_days == 180
		and c1.app_days == 180 and c1.presence_days == 1 and c1.log_max_kb == 16384 and c1.evlog_max_lines == 20000)

	local sp1 = jsonm.save_storage_policy(dir, { traffic_1d_days = 365, log_max_kb = 2048 })
	local lp1 = jsonm.load_storage_policy(dir)
	local sp2 = jsonm.save_storage_policy(dir, { traffic_1d_days = 730, log_max_kb = 64 })
	local lp2 = jsonm.load_storage_policy(dir)
	check("save/load_storage_policy persists and invalidates same-second cache",
		sp1 and lp1.traffic_1d_days == 365 and lp1.log_max_kb == 2048 and sp2 and lp2.traffic_1d_days == 730 and lp2.log_max_kb == 64)

	local big = {}
	for i = 1, 200 do big[i] = string.format("%04d:%s", i, string.rep("X", 500)) end
	local kept, tb = jsonm.trim_lines_to_limits(big, 150, 10 * 1024), 0
	for _, ln in ipairs(kept) do tb = tb + #ln + 1 end
	check("trim_lines_to_limits caps bytes <= 10KB while keeping newest entries",
		#kept > 0 and #kept <= 25 and tb <= 10 * 1024 and kept[#kept] == big[200])

	local sdir, stmp = dir .. "/st", dir .. "/tmp"
	os.execute("mkdir -p " .. sdir .. " " .. stmp .. " 2>/dev/null")
	local pdays, hist = {}, {}
	for d = 1, 20 do
		local dk = string.format("2026-01-%02d", d)
		pdays[dk] = { HK = d * 100 }; hist[dk] = { apps = { Test = d * 10 } }
	end
	jsonm.save(sdir .. "/appstats.json", { day = "2026-01-21", apps = {}, dev = {}, pdays = pdays, hist = hist })
	write_all(sdir .. "/login.log", string.rep("1700000000|login|ok|192.168.1.2|root|" .. string.rep("L", 400) .. "\n", 300))
	modm.setup(make_mock_deps(sdir, { TMP_DIR = stmp, HIST_FILE = sdir .. "/traffic_hist.json", LIVE_TMP = stmp .. "/zora-traffic-live.json" }))
	check("storagepolicyset rejects array, unknown field, and non-numeric value",
		modm.storagepolicyset("[1,2,3]").success == false and modm.storagepolicyset('{"unknown_key":5}').success == false
		and modm.storagepolicyset('{"traffic_1d_days":"abc"}').success == false)
	local gsp = modm.storagepolicyset('{"ledger_days":7,"app_days":3,"log_max_kb":64}')
	local sta, pcnt, dcnt = load_j(sdir .. "/appstats.json"), 0, 0
	for _ in pairs(sta.pdays or {}) do pcnt = pcnt + 1 end
	for _ in pairs(sta.days or {}) do dcnt = dcnt + 1 end
	check("storagepolicyset immediately trims unified appstats pdays/days and oversized login.log",
		gsp.ok and pcnt == 7 and dcnt == 3 and tonumber(sta.v) == 2 and (nfs.stat(sdir .. "/login.log", "size") or 999999) <= 64 * 1024)

	local apdb = { apps = {
		{ id = 1, name = "BuiltInApp", class = "web", curated = true, sigs = { { host = "a.com" } } },
		{ id = 2, name = "CustomApp", class = "custom", sigs = { { host = "custom.test", manual = true } } },
	} }
	local ap_f = dir .. "/appstat_del.json"
	jsonm.save(ap_f, { day = "2026-01-01", apps = { BuiltInApp = 100, CustomApp = 500 }, dev = { ["192.168.1.9"] = { CustomApp = 500 } }, hist = { ["2025-12-31"] = { apps = { CustomApp = 300 } } } })
	appsm.setup(make_mock_deps(dir, { APPSTAT_FILE = ap_f, load_apps = function() return apdb end, save_apps = function(d) apdb = d end }))
	local crow = by_key(appsm.applist().apps, "name").CustomApp
	local d_nc, d_bi, d_ok = appsm.appdel("2", ""), appsm.appdel("1", "yes"), appsm.appdel("2", "yes")
	local stc = load_j(ap_f)
	local del_custom_gone = stc and tonumber(stc.v) == 2
	if del_custom_gone then
		for _, day in pairs(stc.days or {}) do
			for _, apps in pairs(day.daily or {}) do if apps.CustomApp then del_custom_gone = false end end
			for _, hmap in pairs(day.hours or {}) do for _, apps in pairs(hmap) do if apps.CustomApp then del_custom_gone = false end end end
		end
	end
	check("appdel enforces confirm=yes, blocks built-in app, deletes custom app & scrubs stats, applist counts manual",
		crow and crow.custom and crow.manual == 1 and d_nc.success == false and d_bi.success == false and d_ok.success
		and #apdb.apps == 1 and del_custom_gone)

	local pw = appsm.prefsset('{"wallpaper":"custom","wallpaper_url":"https://example.com/bg.jpg"}')
	check("prefsset validates wallpaper=custom and safe wallpaper_url",
		pw.success and pw.prefs.wallpaper == "custom" and pw.prefs.wallpaper_url == "https://example.com/bg.jpg"
		and appsm.prefsset('{"wallpaper_url":"javascript:alert(1)"}').success == false
		and appsm.prefsset('{"wallpaper_url":"https://example.com/a)b.jpg"}').success == false)

	sysm.setup({ bing_img = dir .. "/bing-daily.jpg", bing_meta = dir .. "/bing.json", bing_cache = dir .. "/zora-bing.json", custom_wp_img = dir .. "/custom-wallpaper.jpg", custom_wp_tmp = dir .. "/custom-wallpaper.b64" })
	local b64 = "/9j/" .. string.rep("AAAA", 40)
	local us, uc, uo = sysm.wallpaper_upload("start", b64:sub(1, 60), 0), sysm.wallpaper_upload("chunk", b64:sub(61), 1), sysm.wallpaper_upload("commit", "", 2)
	local wg1 = sysm.wallpaper_get()
	local bs, bc = sysm.wallpaper_upload("start", string.rep("AAAA", 40), 0), sysm.wallpaper_upload("commit", "", 1)
	local ucl, wg2 = sysm.wallpaper_upload("clear", "", 0), sysm.wallpaper_get()
	check("wallpaper_upload supports chunked JPEG upload, rejects non-image magic, and clears cleanly",
		us.success and uc.success and uo.success and uo.custom_ready and uo.custom_size > 100
		and wg1.custom_ready and wg1.custom_url:find("custom-wallpaper.jpg", 1, true) ~= nil
		and bs.success and bc.success == false and ucl.success and wg2.custom_ready == false)
end)

-- ---------- 20b. Plug-and-play features.json + AdGuard DNS Protection ----------
with_tmpdir(function(dir)
	local ff, fe = dir .. "/fresh", dir .. "/exist"
	os.execute("mkdir -p " .. ff .. " " .. fe .. " 2>/dev/null")
	jsonm.save(ff .. "/blocked.json", {}); jsonm.save(ff .. "/blocked_ips.json", {}); jsonm.save(ff .. "/names.json", {})
	jsonm.save(fe .. "/apps.json", { seq = 0, apps = {} })
	local lff, lfe = jsonm.load_features(ff), jsonm.load_features(fe)
	check("features defaults to light mode on fresh install (even with postinst empty files) and full mode on existing upgrade",
		lff.profile == "light" and not lff.adblock and not lff.dns_learn and lff.implicit and lff.recommended_full
		and lfe.profile == "full" and lfe.adblock and lfe.dns_learn)

	local sf1, lf1 = jsonm.save_features(ff, "full"), jsonm.load_features(ff)
	local sf2, lf2 = jsonm.save_features(ff, { dns_learn = false }), jsonm.load_features(ff)
	check("save_features supports presets, partial overrides, and same-second cache invalidation",
		sf1 and lf1.profile == "full" and lf1.adblock and sf2 and lf2.profile == "custom" and lf2.adblock and not lf2.dns_learn)

	local dd = dir .. "/ag"; os.execute("mkdir -p " .. dd .. " 2>/dev/null")
	jsonm.save_features(dd, "full")
	local dom_f, srv_f, fake_t = dd .. "/domainblock.json", dd .. "/domainblock.servers", 1700000000
	domm.setup(make_mock_deps(dd, { domain_file = dom_f, servers_file = srv_f, upstream = "127.0.0.1#5399", now_fn = function() return fake_t end }))
	jsonm.save(dom_f, { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = fake_t, source = "feed", feed = "1" } }, allow = {} })
	domm.allow_add("good.ads.example.com", "keep"); domm.render_hosts()
	local stxt = read_all(srv_f) or ""
	check("domains render_hosts writes servers-file suffix rule and allowlist upstream override",
		stxt:find("server=/ads.example.com/\n", 1, true) ~= nil and stxt:find("server=/good.ads.example.com/127.0.0.1#5399\n", 1, true) ~= nil)

	domm.allow_add("ads.example.com", "unblock")
	local lal = domm.list("")
	domm.allow_del("ads.example.com"); domm.render_hosts()
	check("allow_add shadows feed entry and allow_del restores blocking immediately",
		lal.count == 1 and lal.items[1].allowed and (read_all(srv_f) or ""):find("server=/ads.example.com/\n", 1, true) ~= nil)

	domm.pause(300)
	local spaused = read_all(srv_f) or ""
	local re, rd = domm.check_resume(fake_t + 100), domm.check_resume(fake_t + 301)
	check("domain pause writes empty servers-file and check_resume restores after expiry",
		not spaused:find("server=/", 1, true) and not re and rd and (read_all(srv_f) or ""):find("server=/ads.example.com/\n", 1, true) ~= nil)

	local fdu = dir .. "/dom_upg"; os.execute("mkdir -p " .. fdu .. " 2>/dev/null")
	jsonm.save(fdu .. "/domains.json", { enabled = true, names = {} })
	local ldu = jsonm.load_features(fdu)
	write_all(fdu .. "/features.json", '{"dns_learn":false}')
	local ldp = jsonm.load_features(fdu)
	write_all(fdu .. "/features.json", '{corrupt')
	local ldb = jsonm.load_features(fdu)
	check("features recognizes domains.json upgrade marker and preserves full base for partial/corrupt files",
		ldu.profile == "full" and ldu.adblock and ldp.adblock and ldp.feeds and not ldp.dns_learn and ldb.profile == "full" and ldb.adblock)

	local dnu = dir .. "/ag_nu"; os.execute("mkdir -p " .. dnu .. " 2>/dev/null")
	jsonm.save_features(dnu, "full")
	local dnu_f, snu_f, hnu_f = dnu .. "/domains.json", dnu .. "/domainblock.servers", dnu .. "/hits_cache.json"
	domm.setup(make_mock_deps(dnu, { domain_file = dnu_f, servers_file = snu_f, hits_cache = hnu_f, upstream = "", now_fn = function() return fake_t end }))
	jsonm.save(dnu_f, { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = fake_t, source = "manual" } }, allow = { ["good.ads.example.com"] = { since = fake_t } } })
	domm.render_hosts()
	local agnu = domm.adguard_status()
	check("adguard_status reports skipped_parent when upstream is empty and child is allowed",
		not (read_all(snu_f) or ""):find("server=/ads.example.com/", 1, true) and agnu.skipped_parent == 1 and agnu.upstream_available == false)

	local rauto = dnu .. "/resolv.conf.auto"
	write_all(rauto, "# auto\nnameserver 223.5.5.5\n")
	local topo_nu, conf_e
	local orig_popen_nu = io.popen
	with_sys({
		exec = function(cmd) return cmd:find("serversfile", 1, true) and "/etc/other/custom.servers\n" or "" end,
		call = function() return 0 end,
		popen = function(cmd, mode)
			if type(cmd) == "string" and cmd:find("addnhosts", 1, true) then
				return { lines = function() return function() return nil end end, close = function() end }
			end
			return orig_popen_nu(cmd, mode)
		end,
	}, function()
		domm.setup(make_mock_deps(dnu, { domain_file = dnu_f, servers_file = snu_f, hits_cache = hnu_f, resolv_files = { rauto }, now_fn = function() return fake_t end }))
		topo_nu = domm.dns_topology()
		local _, ce = domm.ensure_entry(); conf_e = ce
	end)
	check("domains falls back to resolv.conf.auto upstream and reports serversfile conflict without overwriting",
		topo_nu.upstream == "223.5.5.5" and topo_nu.serversfile_conflict == "/etc/other/custom.servers" and conf_e == "/etc/other/custom.servers")

	jsonm.save(hnu_f, { ts = fake_t, count = 2, hits = { { domain = "ads.example.com", ip = "192.168.1.9" } } })
	jsonm.save_features(dnu, { adblock = false, dns_radar = true })
	local hoff, agoff = domm.hits(10), domm.adguard_status()
	jsonm.save_features(dnu, { adblock = true, dns_radar = false })
	local hroff = domm.hits(10)
	jsonm.save_features(dnu, { adblock = true, dns_radar = true })
	domm.allow_del("good.ads.example.com")
	check("domains.hits gates on adblock/dns_radar features and allow_del invalidates hits cache",
		not hoff.feature_enabled and not hoff.enabled and hoff.count == 0 and #hoff.hits == 0
		and not hroff.feature_enabled and not hroff.enabled and hroff.count == 0
		and not agoff.feature_enabled and not agoff.active and nfs.stat(hnu_f) == nil)

	local orig_lk, ran_u = jsonm.lock, false
	jsonm.lock = function() return false end
	local lkb, crb = domm.with_lock(function() ran_u = true; return "bad" end), domm.check_resume(fake_t + 9999)
	jsonm.lock = orig_lk
	check("domains.with_lock and check_resume fail closed when lock is busy",
		not ran_u and type(lkb) == "table" and lkb.success == false and crb == false)

	feedm.setup({ is_domain_token = domm.is_token })
	local k1, d1 = feedm.parse_adblock_line("||tracker.example.com^")
	local k2, d2 = feedm.parse_adblock_line("@@||ok.tracker.example.com^")
	local k3, d3 = feedm.parse_adblock_line("0.0.0.0 bad.hosts.example ## inline comment")
	check("feeds parse_adblock_line handles ||domain^, @@||allow^, hosts with ## comment, and skips cosmetic/$ rules",
		k1 == "block" and d1 == "tracker.example.com" and k2 == "allow" and d2 == "ok.tracker.example.com"
		and k3 == "block" and d3 == "bad.hosts.example" and feedm.parse_adblock_line("! AdBlock comment") == "comment"
		and feedm.parse_adblock_line("example.com##.ad-banner") == "skip"
		and feedm.parse_adblock_line("||cdn.example.com^$third-party,script") == "skip"
		and feedm.parse_adblock_line("0.0.0.0 example.com##.ad") == "skip" and #feedm.ADGUARD_PRESETS >= 3)

	local fdir = dir .. "/ag_fdel"; os.execute("mkdir -p " .. fdir .. " 2>/dev/null")
	local f_feeds, f_doms, app_cnt = fdir .. "/feeds.json", fdir .. "/domains.json", 0
	local feed_doc = { seq = 7, feeds = { { id = 7, name = "AG Test", url = "https://example.com/list.txt", kind = "domain", enabled = true, interval = 86400, last_count = 1, last_skipped = 4, last_allow = 1 } } }
	jsonm.save(f_feeds, feed_doc)
	jsonm.save(f_doms, { enabled = true, names = { ["feedad.example.com"] = { since = 1, source = "feed", feed = "7" }, ["manual.example.com"] = { since = 1, source = "manual" } },
		allow = { ["feedok.example.com"] = { since = 1, feed = "7" }, ["manualok.example.com"] = { since = 1 } } })
	local function setup_fdel(ov)
		local o = { MAX_DOMAINS = 2, apply_domains = function() app_cnt = app_cnt + 1 end }
		if ov then for k, v in pairs(ov) do o[k] = v end end
		feedm.setup(make_mock_deps(fdir, o))
	end
	setup_fdel()
	local fl = feedm.feedlist()
	setup_fdel({ with_domain_lock = function() return nil, "busy, retry" end })
	local db = feedm.feeddel(7)
	check("feeds.feeddel returns error instead of ok when domain lock is busy", db and db.success == false and db.error == "busy, retry")
	jsonm.save(f_feeds, feed_doc); setup_fdel()
	local fdoa = load_j(f_doms); fdoa.names["feedad.example.com"] = nil; jsonm.save(f_doms, fdoa)
	feedm.feeddel(7)
	local fda = load_j(f_doms)
	check("feeds feedlist counts domain/skipped and feeddel removes feed allow entries and applies",
		fl.feeds[1].imported == 1 and fl.feeds[1].skipped == 4 and fl.feeds[1].allow_count == 1
		and not fda.allow["feedok.example.com"] and fda.allow["manualok.example.com"] and fda.names["manual.example.com"] and app_cnt == 1)

	local mdir = dir .. "/mgate"; os.execute("mkdir -p " .. mdir .. " 2>/dev/null")
	jsonm.save_features(mdir, { dns_learn = false, dns_radar = false, adblock = true })
	local stop_dl = 0
	modm.setup(make_mock_deps(mdir, {
		domain_hits = function() error("should not query domain_hits when dns_radar is disabled") end,
		stop_dnslearn = function() stop_dl = stop_dl + 1 end,
		proxy = { detect = function() return { engine = "none", label = "None" } end },
	}))
	local cg, drg = modm.capabilities(true), modm.dnsradar()
	jsonm.save_features(mdir, { dns_learn = true }); modm.featuresset({ dns_learn = false })
	check("modules gates dns_learn/dns_radar and stops dnslearn on disable",
		not cg.dns_learn and not drg.feature_enabled and drg.hit_count == 0 and stop_dl == 1)

	local pdir = dir .. "/dnshits"; os.execute("mkdir -p " .. pdir .. " 2>/dev/null")
	jsonm.save_features(pdir, "full"); jsonm.save_storage_policy(pdir, { dnshits_days = 7 })
	local p_now, p_hits, p_htmp = 1798258800, pdir .. "/dnshits.json", pdir .. "/dnshits_tmp.json"
	jsonm.save(pdir .. "/feeds.json", { seq = 3, feeds = { { id = 3, name = "Anti-AD (CN)", kind = "domain" } } })
	jsonm.save(pdir .. "/domains.json", { enabled = true, paused_until = 0,
		names = { ["ads.example.com"] = { since = 1, source = "feed", feed = "3", note = "feed: Anti-AD (CN)" }, ["bad.manual.org"] = { since = 1, source = "manual", note = "telemetry" } },
		allow = { ["ok.ads.example.com"] = { since = 1 } } })
	local old_hk = tostring(math.floor((p_now - 10 * 86400) / 3600))
	jsonm.save(p_hits, { updated_at = p_now, recent = {}, hours = {
		[old_hk] = { total = 5, d = { ["old.example.com"] = 5 }, c = { ["192.168.1.2"] = 5 } },
		[tostring(math.floor((p_now - 2 * 86400) / 3600))] = { total = 9, d = { ["ads.example.com"] = 9 }, c = { ["192.168.1.5"] = 9 } },
	} })
	local plogs = { dns_log(p_now - 120, 100, "192.168.1.10", "sub.ads.example.com"), dns_log(p_now - 115, 101, "192.168.1.10", "ok.ads.example.com"), dns_log(p_now - 60, 102, "192.168.1.11", "bad.manual.org") }
	with_sys({ exec = function(cmd) return (type(cmd) == "string" and cmd:find("logqueries", 1, true)) and "1\n" or "" end }, function()
		domm.setup(make_mock_deps(pdir, { serversfile_ok = true, upstream = "1.1.1.1", now_fn = function() return p_now end, fetch_dns_log_lines = function() return plogs end }))
		local a1, a2 = domm.collect_hits(p_now), domm.collect_hits(p_now)
		local st_tb, st_fb = load_j(p_htmp), load_j(p_hits)
		local flp, h24, h7d, h1h, stp = domm.flush_hits(p_now, false), domm.hits(20, "24h"), domm.hits(20, "7d"), domm.hits(20, "1h"), load_j(p_hits)
		local hb = by_key(h24.hits, "domain")
		local fh, mh = hb["sub.ads.example.com"], hb["bad.manual.org"]
		modm.setup(make_mock_deps(pdir, { DNSHITS_FILE = p_hits, dnshits_clear = domm.clear_hits, dnshits_apply_policy = domm.apply_storage_policy }))
		local dr = by_key(modm.storagestatus().items, "id").dnshits
		local scp = modm.storageclean("dnshits", "yes")
		check("domains persistent dnshits writes tmpfs first, flushes to flash, attributes feed/manual/suffix, dedups cursor & prunes by storage_policy",
			a1 == 2 and a2 == 0 and st_tb.dirty and not st_tb.hours[old_hk] and st_fb.hours[old_hk] ~= nil
			and flp.ok and flp.flushed and not stp.hours[old_hk] and stp.dirty == false
			and fh and fh.source == "feed" and fh.blocked_by == "Anti-AD (CN)" and fh.rule == "ads.example.com" and fh.mode == "suffix"
			and mh and mh.source == "manual" and mh.blocked_by == "manual: telemetry"
			and h24.count == 2 and h7d.count == 11 and #h1h.series == 12 and #h24.series == 24 and #h7d.series == 14
			and h24.retention_days == 7 and dr and dr.bytes > 0 and scp.success and not nfs.stat(p_hits) and not nfs.stat(p_htmp))
	end)

	local lt = core_list()
	check("zora.core list registers domainpause, adguardstatus, feedpresets, featuresget, featuresset",
		type(lt) == "table" and lt.domainpause and lt.adguardstatus and lt.feedpresets and lt.featuresget and lt.featuresset)
end)

-- ---------- 21. Game QoS AND/OR modes, boolean expression compiler & dry_run ----------
with_tmpdir(function(dir)
	local apply_calls, nft_res = 0, "\n__RC__=0"
	local mock_apps = { apps = { { id = 1, name = "TestGame", class = "game", sigs = { { proto = "udp", dport = "3074" }, { proto = "tcp", dport = "9001" }, { proto = "tcp", dport = "443" } } } } }
	local ld, lerr, located = build_gameqos_harness(dir, "zora_gameqos_harness", {
		load_apps = function() return mock_apps end,
		apply_qos = function() apply_calls = apply_calls + 1; return true end,
		sys = { exec = function(cmd) return cmd:find("nft -c -f", 1, true) and nft_res or "" end },
	})
	check("zora.core Game QoS blocks located for harness", located == true)
	if not located then return end
	check("zora.core Game QoS harness compiles cleanly under Lua 5.1", ld ~= nil and lerr == nil)
	if not ld then return end
	local env = ld()

	local _, r_and = env.render_game_qos({}, { enabled = true, devices = { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443, !53" } } })
	check("mode=and with max_len=300 & '!443, !53' emits single atomic rule",
		#r_and == 1 and r_and[1] == 'ip saddr 192.168.1.250 meta l4proto udp meta length < 300 udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-and:192.168.1.250"')

	local _, r_or = env.render_game_qos({}, { enabled = true, devices = { { ip = "192.168.1.250", mode = "or", max_len = 512, extra_ports = "!443, !53" } } })
	local _, r_both = env.render_game_qos({}, { enabled = true, devices = { { ip = "192.168.1.250", mode = "both", max_len = 512, extra_ports = "!443, !53" } } })
	local oj = table.concat(r_or, "\n")
	check("mode=or and legacy mode=both produce identical separate length + port rules",
		#r_or == #r_both and #r_or == 4 and oj == table.concat(r_both, "\n")
		and oj:find('meta l4proto udp meta length < 512 ip dscp set ef counter comment "game:udp:192.168.1.250"', 1, true) ~= nil
		and oj:find('meta l4proto udp udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-except:192.168.1.250"', 1, true) ~= nil
		and oj:find('meta l4proto udp udp dport 3074 ip dscp set ef counter comment "game:udp-ports:192.168.1.250"', 1, true) ~= nil
		and oj:find('meta l4proto tcp tcp dport 9001 ip dscp set ef counter comment "game:tcp:192.168.1.250"', 1, true) ~= nil)

	local _, r_sm = env.render_game_qos({}, { enabled = true, devices = { { ip = "192.168.1.250", mode = "small", max_len = 400, extra_ports = "3074 | tcp:7000-7100" } } })
	local sj = table.concat(r_sm, "\n")
	check("mode=small emits ONLY UDP meta length rule and never game:tcp",
		#r_sm == 1 and sj:find('meta l4proto udp meta length < 400 ip dscp set ef counter comment "game:udp:192.168.1.250"', 1, true) ~= nil and not sj:find("game:tcp:", 1, true))

	local pc, ec = env.IDX.parse_game_expr("len<300 & !443, !53 | 3074, 27015-27030 | tcp:7000-7100")
	check("parse_game_expr compiles compound 3-branch expression accurately",
		pc and ec == nil and #pc.branches == 3 and pc.branches[1].proto == "udp" and pc.branches[1].len_op == "<" and pc.branches[1].len_val == 300
		and table.concat(pc.branches[1].neg, ",") == "53,443" and pc.branches[2].proto == "udp" and table.concat(pc.branches[2].pos, ",") == "3074,27015-27030"
		and pc.branches[3].proto == "tcp" and table.concat(pc.branches[3].pos, ",") == "7000-7100")

	local pk, ek = env.IDX.parse_game_expr("len<=512 AND !443 OR tcp:7000-7100")
	check("parse_game_expr compiles keyword AND/OR expression",
		pk and ek == nil and #pk.branches == 2 and pk.branches[1].proto == "udp" and pk.branches[1].len_op == "<=" and pk.branches[1].len_val == 512
		and table.concat(pk.branches[1].neg, ",") == "443" and pk.branches[2].proto == "tcp" and table.concat(pk.branches[2].pos, ",") == "7000-7100")

	local pt, pa = env.IDX.parse_game_expr("len<=500 & len<300 & !443"), env.IDX.parse_game_expr({ "27015-27030", "3074" })
	check("parse_game_expr keeps tighter len bound and supports legacy array input",
		pt and pt.branches[1].len_op == "<" and pt.branches[1].len_val == 300 and pa and #pa.branches == 1 and table.concat(pa.branches[1].pos, ",") == "3074,27015-27030")

	local _, r_pt = env.render_game_qos({}, { enabled = true, devices = { { ip = "192.168.1.250", mode = "ports", max_len = 512, extra_ports = "len<300 & !443, !53 | 3074, 27015-27030 | tcp:7000-7100" } } })
	local pj = table.concat(r_pt, "\n")
	check("mode=ports renders all 3 compound branches without standalone meta length rule",
		pj:find('meta l4proto udp meta length < 300 udp dport != { 53, 443 }', 1, true) ~= nil
		and pj:find('meta l4proto udp udp dport { 3074, 27015-27030 }', 1, true) ~= nil
		and pj:find('meta l4proto tcp tcp dport 7000-7100', 1, true) ~= nil and not pj:find('meta length < 512', 1, true))

	local bad_expr_ok = true
	for _, b in ipairs({ { "=443" }, { "tcp:443 & udp:3074", "cannot mix tcp and udp" }, { "99999" }, { "len<10", "invalid length" }, { "3074 |", "empty OR branch" }, { "3074 &", "empty AND clause" } }) do
		local v, e = env.IDX.parse_game_expr(b[1])
		if v ~= nil or type(e) ~= "string" or (b[2] and not e:find(b[2], 1, true)) then bad_expr_ok = false end
	end
	check("parse_game_expr rejects =443, tcp&udp mix, 99999, len<10, trailing | and &", bad_expr_ok)

	local bm = env.methods.gameqosset(true, { { ip = "192.168.1.250", mode = "xor", max_len = 300 } }, nil, nil, "1")
	check("gameqosset rejects invalid mode", bm and bm.success == false and tostring(bm.error):find("invalid mode", 1, true) ~= nil)

	local gf = dir .. "/gameqos.json"
	jsonm.save(gf, { enabled = false, devices = { { ip = "192.168.1.10", mode = "small", max_len = 200, extra_ports = "" } }, extra_ports = {}, interval = 10 })
	local bef = read_all(gf)
	local dok = env.methods.gameqosset(true, { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443, !53" } }, nil, 15, "1")
	check("gameqosset dry_run=1 returns game_rules and nft_valid=true without modifying gameqos.json or calling apply_qos",
		dok.success and dok.dry_run and dok.nft_valid and dok.nft_error == "" and #dok.game_rules == 1
		and dok.game_rules[1] == 'ip saddr 192.168.1.250 meta l4proto udp meta length < 300 udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-and:192.168.1.250"'
		and dok.devices[1].mode == "and" and dok.devices[1].extra_ports == "!53, !443" and bef == read_all(gf) and apply_calls == 0)

	nft_res = "Error: syntax error near unexpected token\n__RC__=1"
	local df = env.methods.gameqosset(true, { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" } }, nil, nil, true)
	check("gameqosset dry_run captures nft -c failure in nft_valid=false and nft_error",
		df.success and df.dry_run and df.nft_valid == false and df.nft_error:find("syntax error", 1, true) ~= nil)

	local lt = core_list()
	check("zora.core list registers dry_run parameter on gameqosset", type(lt) == "table" and type(lt.gameqosset) == "table" and lt.gameqosset.dry_run == "")
end)

-- ---------- 22. AppID 4-layer suffix priority, excluded tombstones, sigrestore & greatfire cleanup ----------
with_tmpdir(function(dir)
	local ld4, err4 = build_classify_harness("zora_4layer_harness")
	check("4-layer suffix harness compiles cleanly", ld4 ~= nil and err4 == nil)
	if ld4 then
		local IDX4, cls4 = ld4()
		local db_man = { seq = 4, apps = {
			{ id = 1, name = "ManualOverride", class = "other", feed = "16", generic = true, sigs = { { host = "claude.ai", manual = true } } },
			{ id = 2, name = "CuratedClaude", class = "ai", curated = true, generic = false, sigs = { { host = "downloads.claude.ai" } } },
			{ id = 3, name = "FeedClaude", class = "other", feed = "16", generic = false, sigs = { { proto = "tcp", host = "downloads.claude.ai" } } },
			{ id = 4, name = "GenericUmbrella", class = "other", feed = "16", generic = true, sigs = { { proto = "tcp", host = "downloads.claude.ai" } } },
		} }
		local sm_m = IDX4.suffix_match(IDX4.build(db_man), "downloads.claude.ai")
		local cf_m, cfm = cls4(db_man, "tcp", 443, "1.2.3.4", "downloads.claude.ai")
		check("Layer 0 manual rule (claude.ai) beats Layer 1/2/3 longer exact subdomain (downloads.claude.ai)",
			sm_m and sm_m.name == "ManualOverride" and cf_m and cf_m.name == "ManualOverride" and cfm == "high")

		local db_cur = { seq = 3, apps = {
			{ id = 1, name = "Claude", class = "ai", curated = true, generic = false, sigs = { { host = "claude.ai" } } },
			{ id = 2, name = "FeedSub", class = "other", feed = "16", generic = false, sigs = { { proto = "tcp", host = "api.claude.ai" } } },
			{ id = 3, name = "GenericFeed", class = "other", feed = "16", generic = true, sigs = { { proto = "tcp", host = "downloads.claude.ai" } } },
		} }
		local bc = IDX4.build(db_cur)
		local sc1, sc2, cc1 = IDX4.suffix_match(bc, "downloads.claude.ai"), IDX4.suffix_match(bc, "api.claude.ai"), cls4(db_cur, "tcp", 443, "1.2.3.4", "downloads.claude.ai")
		check("Layer 1 curated (claude.ai) beats Layer 2/3 feed longer subdomains (downloads/api.claude.ai)",
			sc1 and sc1.name == "Claude" and sc2 and sc2.name == "Claude" and cc1 and cc1.name == "Claude")

		local db_same = { seq = 2, apps = {
			{ id = 1, name = "GoogleApis", class = "cloud", curated = true, generic = false, sigs = { { host = "googleapis.com" } } },
			{ id = 2, name = "Gemini", class = "ai", curated = true, generic = false, sigs = { { host = "generativelanguage.googleapis.com" } } },
		} }
		local cg, cga = cls4(db_same, "tcp", 443, "1.2.3.4", "v1beta.generativelanguage.googleapis.com"), cls4(db_same, "tcp", 443, "1.2.3.4", "storage.googleapis.com")
		check("Same-layer longest-suffix wins (Gemini generativelanguage.googleapis.com over googleapis.com)", cg and cg.name == "Gemini" and cga and cga.name == "GoogleApis")

		local db_lbl = { seq = 2, apps = {
			{ id = 1, name = "CuratedLabel", class = "other", curated = true, generic = false, sigs = { { host = "mycorp" } } },
			{ id = 2, name = "ManualLabel", class = "other", feed = "16", generic = true, sigs = { { host = "mycorp", manual = true } } },
		} }
		local cl = cls4(db_lbl, "tcp", 443, "1.2.3.4", "portal.mycorp.example")
		check("label_manual strictly beats non-manual label", cl and cl.name == "ManualLabel")
	end

	-- 22b. Persistent excluded tombstones, sigdel / sigadd / sigrestore & greatfire-* pruning
	local ex_db = { seq = 3, apps = {
		{ id = 1, name = "CUSTOMFEED", class = "other", feed = "16", generic = false, sigs = { { proto = "tcp", dport = "", host = "drop.feed.example", dict = "" }, { proto = "tcp", dport = "", host = "keep.feed.example", dict = "" } } },
		{ id = 2, name = "GREATFIRE-ANALYZER", class = "other", feed = "16", generic = false, sigs = { { proto = "tcp", dport = "", host = "one.one.one.one", dict = "" }, { proto = "tcp", dport = "", host = "downloads.claude.ai", dict = "" } } },
		{ id = 3, name = "GREATFIRE-MANUAL", class = "other", feed = "16", generic = false, sigs = { { proto = "tcp", dport = "", host = "custom.gf.example", dict = "", manual = true } } },
	} }
	appsm.setup(make_mock_deps(dir, { load_apps = function() return ex_db end, save_apps = function(d) ex_db = d; return true end, learn_app_ip = function() end, invalidate_idx = function() end }))
	feedm.setup({ load_apps = function() return ex_db end, save_apps = function(d) ex_db = d; return true end })

	check("feeds.is_routing_geosite matches greatfire-analyzer and greatfire*",
		feedm.is_routing_geosite("greatfire-analyzer") and feedm.is_routing_geosite("greatfire") and feedm.is_routing_geosite("greatfire-test"))

	appsm.seed_presets(ex_db, false)
	local function fapp(n) return by_key(ex_db.apps, "name")[n] end
	local function fsig(a, h) for i, sg in ipairs((a and a.sigs) or {}) do if sg.host == h then return i end end end
	local function hexcl(a, k) for _, ek in ipairs((a and a.excluded) or {}) do if ek == k then return true end end return false end

	check("seed_presets prunes feed-owned non-curated GREATFIRE-ANALYZER (0 manual rules) while keeping manual twin",
		not fapp("GREATFIRE-ANALYZER") and fapp("GREATFIRE-MANUAL") ~= nil and fapp("Cloudflare") ~= nil and fsig(fapp("Cloudflare"), "one.one.one.one") ~= nil)

	local dcf = appsm.sigdel("Cloudflare", fsig(fapp("Cloudflare"), "one.one.one.one"))
	appsm.seed_presets(ex_db, false)
	local cfa, slc = fapp("Cloudflare"), appsm.siglist("Cloudflare")
	check("sigdel on curated non-manual rule records excluded tombstone and survives seed_presets",
		dcf.success and dcf.excluded_count == 1 and hexcl(cfa, "one.one.one.one") and not fsig(cfa, "one.one.one.one") and slc.excluded[1] == "one.one.one.one")

	local dfd = appsm.sigdel("CUSTOMFEED", fsig(fapp("CUSTOMFEED"), "drop.feed.example"))
	feedm.merge_geosite({ id = 16, cls = "other" }, { CUSTOMFEED = { "drop.feed.example", "keep.feed.example", "added.feed.example" } })
	local fa = fapp("CUSTOMFEED")
	check("sigdel on feed non-manual rule records excluded tombstone and survives merge_geosite",
		dfd.success and dfd.excluded_count == 1 and hexcl(fa, "drop.feed.example") and not fsig(fa, "drop.feed.example")
		and fsig(fa, "keep.feed.example") ~= nil and fsig(fa, "added.feed.example") ~= nil)

	local am = appsm.sigadd("Cloudflare", "", "", "manual-temp.cloudflare.test", "")
	local dm = appsm.sigdel("Cloudflare", fsig(fapp("Cloudflare"), "manual-temp.cloudflare.test"))
	check("sigdel on manual=true rule does NOT add tombstone to excluded",
		am.success and dm.success and not hexcl(fapp("Cloudflare"), "manual-temp.cloudflare.test") and hexcl(fapp("Cloudflare"), "one.one.one.one"))

	local ra = appsm.sigadd("Cloudflare", "", "", "one.one.one.one", "")
	check("sigadd of previously excluded rule clears tombstone from excluded",
		ra.success and not hexcl(fapp("Cloudflare"), "one.one.one.one") and fsig(fapp("Cloudflare"), "one.one.one.one") ~= nil)

	appsm.sigdel("Cloudflare", fsig(fapp("Cloudflare"), "workers.dev"))
	local pre_m = not fsig(fapp("Cloudflare"), "workers.dev") and hexcl(fapp("Cloudflare"), "workers.dev")
	local rr = appsm.sigrestore("Cloudflare")
	check("sigrestore clears excluded tombstones and restores built-in preset rules immediately",
		pre_m and rr.success and rr.ok and rr.name == "Cloudflare" and #rr.excluded == 0 and fapp("Cloudflare").excluded == nil and fsig(fapp("Cloudflare"), "workers.dev") ~= nil)

	local lt = core_list()
	check("sigrestore registered in zora.core list and both ACL write lists",
		type(lt) == "table" and type(lt.sigrestore) == "table" and lt.sigrestore.name == "" and acl_has("write", "sigrestore"))
end)

-- ---------- 23. Group curfew: permanent block ("0"), timed ("30"), overnight ("") & batched reload ----------
do
	local cf_s = extract_core_slice(H.core_src, "function methods.curfew(", "\n-- ---- port restrictions")
	local ex_s = extract_core_slice(H.core_src, "function methods.expire()", "\n-- Called once a minute by the watcher:")
	check("zora.core curfew & expire blocks located for harness", cf_s ~= nil and ex_s ~= nil)
	if cf_s and ex_s then
		local smap, r_cnt, rl_cnt, audits = {}, 0, 0, {}
		local ld, lerr = compile_harness("zora_curfew_harness", cf_s .. "\n" .. ex_s .. "\nreturn methods\n", {
			methods = {}, RULE_FILE = "/tmp/zora-test-rule.nft",
			IDX = { audit = function(a, mc, ip, dt) audits[#audits + 1] = { act = a, mac = mc, ip = ip, detail = dt } end },
			devm = { update_state = function(fn) return fn(smap) ~= false end },
			fs = { unlink = function() end },
			load_groups = function() return { groups = { { id = 1, name = "Monitor", macs = { "AA-BB-CC-DD-EE-01", "aa:bb:cc:dd:ee:02", "aa:bb:cc:dd:ee:03", "aa:bb:cc:dd:ee:04", "not-a-mac" } } } } end,
			parse_leases = function() return { ["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.101", host = "cam-1" }, ["aa:bb:cc:dd:ee:04"] = { ip = "192.168.1.250", host = "lucky-proxy" } } end,
			parse_static_hosts = function() return {} end,
			collect_devices = function() return { { mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.102", host = "cam-2" } } end,
			normalize_mac = netm.normalize_mac, wl_has = function(mc) return mc == "aa:bb:cc:dd:ee:03" end,
			is_trusted_proxy = function(ip) return ip == "192.168.1.250" end,
			render_rules = function() r_cnt = r_cnt + 1; return true end, reload_firewall = function() rl_cnt = rl_cnt + 1 end,
			load_ipstate = function() return {} end, notify_event = function() end, ok = ok_fn, err = err_fn,
		})
		check("zora.core curfew & expire harness compiles cleanly under Lua 5.1", ld ~= nil and lerr == nil)
		if ld then
			local m = ld()
			local rp = m.curfew(1, "0")
			local s1, s2 = smap["aa:bb:cc:dd:ee:01"], smap["aa:bb:cc:dd:ee:02"]
			check("curfew(gid, '0') permanently blocks non-whitelisted/non-proxy MACs in 1 batched reload",
				rp.success and rp.blocked == 2 and rp.minutes == 0 and rp.permanent and r_cnt == 1 and rl_cnt == 1
				and s1 and s1.expires == nil and s1.source == "curfew" and s1.ip == "192.168.1.101" and s1.host == "cam-1"
				and s2 and s2.expires == nil and s2.source == "curfew" and s2.ip == "192.168.1.102" and s2.host == "cam-2"
				and not smap["aa:bb:cc:dd:ee:03"] and not smap["aa:bb:cc:dd:ee:04"] and #audits == 2 and audits[1].detail == "curfew" and audits[2].detail == "curfew")
			local re1 = m.expire()
			check("curfew(gid, '0') permanent blocks survive methods.expire()",
				re1.success and #re1.expired == 0 and smap["aa:bb:cc:dd:ee:01"] ~= nil and smap["aa:bb:cc:dd:ee:02"] ~= nil and rl_cnt == 1)

			local tb = os.time()
			local r30 = m.curfew(1, "30")
			local ta = os.time()
			local e1, e2 = smap["aa:bb:cc:dd:ee:01"].expires, smap["aa:bb:cc:dd:ee:02"].expires
			check("curfew(gid, '30') sets expires > now, permanent == false, and batches reload once",
				r30.success and r30.blocked == 2 and r30.minutes == 30 and not r30.permanent and r_cnt == 2 and rl_cnt == 2
				and e1 >= tb + 1800 and e1 <= ta + 1800 and e2 >= tb + 1800 and e2 <= ta + 1800 and audits[#audits].detail == "curfew (temporary)")
			smap["aa:bb:cc:dd:ee:01"].expires, smap["aa:bb:cc:dd:ee:02"].expires = tb - 10, tb - 10
			local re2 = m.expire()
			check("timed curfew blocks are removed by methods.expire() once expired",
				re2.success and #re2.expired == 2 and not smap["aa:bb:cc:dd:ee:01"] and not smap["aa:bb:cc:dd:ee:02"])

			local tov, remp = os.time(), m.curfew(1, "")
			local ove = smap["aa:bb:cc:dd:ee:01"] and smap["aa:bb:cc:dd:ee:01"].expires
			check("curfew(gid, '') preserves backward-compatible overnight 08:00 fallback",
				remp.success and remp.blocked == 2 and type(remp.minutes) == "number" and remp.minutes >= 5 and not remp.permanent and type(ove) == "number" and ove > tov)
			local rb = rl_cnt
			local rm = m.curfew(999, "0")
			check("curfew on unknown group returns error without reloading firewall", rm.success == false and rm.error == "no such group" and rl_cnt == rb)
		end
	end
end

-- ---------- 24. Reusable Time Profiles, group multi-select schedule binding & cascade delete ----------
with_tmpdir(function(dir)
	local gf, sf = dir .. "/groups_24.json", dir .. "/schedule_24.json"
	jsonm.save(gf, { seq = 1, groups = { { id = 1, name = "Legacy", macs = { "aa:bb:cc:dd:ee:01" } } } })
	devm.setup({ groups = gf, schedule = sf })
	local lg = devm.load_groups()
	check("devices.load_groups initializes missing grp.schedules to empty table",
		#lg.groups == 1 and type(lg.groups[1].schedules) == "table" and #lg.groups[1].schedules == 0)

	local sh_s = extract_core_slice(H.core_src, "local function save_sched(sc)", "\n-- ============================================================\n-- Notifications")
	local gr_s = extract_core_slice(H.core_src, "function split_macs(v)", "\n-- Curfew:")
	local sm_s = extract_core_slice(H.core_src, "function methods.schedlist()", "\n-- End-to-end probe:")
	check("zora.core schedule & group blocks located for Section 24 harness", sh_s ~= nil and gr_s ~= nil and sm_s ~= nil)
	if sh_s and gr_s and sm_s then
		local smap = {
			["aa:bb:cc:dd:ee:05"] = { since = 1000, source = "manual", host = "manual-box", ip = "192.168.1.105" },
			["aa:bb:cc:dd:ee:06"] = { since = 1000, source = "curfew", host = "curfew-box", ip = "192.168.1.106" },
		}
		local rl_cnt = 0
		local ld, lerr = compile_harness("zora_sched_profiles_harness", sh_s .. "\n" .. gr_s .. "\n" .. sm_s .. "\nreturn methods, IDX\n", {
			methods = {}, IDX = {}, RULE_FILE = dir .. "/rule-24.nft", SCHED_FILE = sf, GROUPS_FILE = gf,
			devm = { update_state = function(fn) return fn(smap) ~= false end }, fs = { unlink = function() end },
			load_sched = devm.load_sched, load_groups = devm.load_groups, save_json_map = jsonm.save,
			parse_leases = function() return { ["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.101", host = "kid-ipad" }, ["aa:bb:cc:dd:ee:04"] = { ip = "192.168.1.250", host = "lucky-proxy" } } end,
			parse_static_hosts = function() return {} end,
			collect_devices = function() return { { mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.102", host = "kid-switch" } } end,
			normalize_mac = netm.normalize_mac, wl_has = function(mc) return mc == "aa:bb:cc:dd:ee:03" end,
			is_trusted_proxy = function(ip) return ip == "192.168.1.250" end,
			render_rules = function() return true end, reload_firewall = function() rl_cnt = rl_cnt + 1 end,
			load_ipstate = function() return {} end, trim = trim, ok = ok_fn, err = err_fn,
		})
		check("zora.core schedule/group harness compiles cleanly under Lua 5.1", ld ~= nil and lerr == nil)
		if ld then
			jsonm.save(gf, { seq = 0, groups = {} }); jsonm.save(sf, { seq = 0, rules = {} })
			local m = ld()
			local r_tpl = m.schedadd("", "1,2,3,4,5", "23:00", "07:00", "Weeknight")
			check("schedadd('', '1,2,3,4,5', '23:00', '07:00', 'Weeknight') creates reusable template",
				r_tpl.success and type(r_tpl.id) == "number" and r_tpl.rule.mac == nil and r_tpl.rule.is_template
				and r_tpl.rule.name == "Weeknight" and #r_tpl.rule.bound_groups == 0)

			local now = os.time()
			local t24 = os.date("*t", now)
			local cm = t24.hour * 60 + t24.min
			local as_m, ae_m = (cm - 60) % 1440, (cm + 60) % 1440
			local r_in = m.schedadd(nil, tostring(((tonumber(os.date("%w", now)) or 0) + 2) % 7), "01:00", "02:00", "")
			local r_ac = m.schedadd("", "0,1,2,3,4,5,6", string.format("%02d:%02d", math.floor(as_m / 60), as_m % 60), string.format("%02d:%02d", math.floor(ae_m / 60), ae_m % 60), "ActiveNow")
			local sid1, s_in, s_ac = r_tpl.id, r_in.id, r_ac.id
			check("template with empty name defaults to 'start-stop' and active profile evaluates active=true",
				r_in.success and r_in.rule.name == "01:00-02:00" and r_in.rule.mac == nil and r_in.rule.is_template and not r_in.rule.active and r_ac.success and r_ac.rule.active)

			local gid = m.groupadd("Kids", { "AA-BB-CC-DD-EE-01", "aa:bb:cc:dd:ee:02", "aa:bb:cc:dd:ee:03", "aa:bb:cc:dd:ee:04", "aa:bb:cc:dd:ee:05", "aa:bb:cc:dd:ee:06" }).id
			local gs1, gl1, sl1 = m.groupset(gid, nil, nil, { s_in, sid1, sid1, 0, -5, "bad" }), m.grouplist(), by_key(m.schedlist().rules, "id")
			check("groupset(gid, nil, nil, {sid2, sid1, dup, invalid}) saves sorted deduped schedules & exposes bound_groups",
				gs1.success and gs1.name == "Kids" and gs1.count == 6 and #gs1.schedules == 2 and gs1.schedules[1] == sid1 and gs1.schedules[2] == s_in
				and #gl1.groups == 1 and #gl1.groups[1].schedules == 2 and sl1[sid1].bound_groups[1] == "Kids" and sl1[s_in].bound_groups[1] == "Kids")

			local gsk = m.groupset(gid, "Kids Devices", nil, nil)
			check("groupset with schedules == nil preserves bound schedules and updates name",
				gsk.success and gsk.name == "Kids Devices" and #gsk.schedules == 2 and gsk.schedules[1] == sid1 and gsk.schedules[2] == s_in)

			local rlb = rl_cnt
			local gsa = m.groupset(gid, nil, nil, { s_in, s_ac })
			check("binding active profile triggers schedeval: blocks group MACs, skips whitelist/proxy, preserves manual/curfew",
				gsa.success and rl_cnt > rlb and smap["aa:bb:cc:dd:ee:01"].source == "schedule" and smap["aa:bb:cc:dd:ee:01"].ip == "192.168.1.101" and smap["aa:bb:cc:dd:ee:01"].host == "kid-ipad"
				and smap["aa:bb:cc:dd:ee:02"].source == "schedule" and smap["aa:bb:cc:dd:ee:02"].ip == "192.168.1.102" and smap["aa:bb:cc:dd:ee:02"].host == "kid-switch"
				and not smap["aa:bb:cc:dd:ee:03"] and not smap["aa:bb:cc:dd:ee:04"] and smap["aa:bb:cc:dd:ee:05"].source == "manual" and smap["aa:bb:cc:dd:ee:06"].source == "curfew")

			local toff = m.schedtoggle(s_ac, false)
			check("schedeval unblocks all 'schedule' entries once bound profiles become inactive, preserving manual/curfew",
				toff.success and not smap["aa:bb:cc:dd:ee:01"] and not smap["aa:bb:cc:dd:ee:02"]
				and smap["aa:bb:cc:dd:ee:05"].source == "manual" and smap["aa:bb:cc:dd:ee:06"].source == "curfew")

			m.schedtoggle(s_ac, true)
			check("re-enabling active profile re-blocks group MACs", smap["aa:bb:cc:dd:ee:01"] and smap["aa:bb:cc:dd:ee:01"].source == "schedule")
			local rdel = m.scheddel(s_ac)
			local gaft = devm.load_groups().groups[1]
			check("scheddel cascades: removes deleted sid from groups.json and unblocks schedule entries",
				rdel.success and gaft and #gaft.schedules == 1 and gaft.schedules[1] == s_in and not smap["aa:bb:cc:dd:ee:01"] and not smap["aa:bb:cc:dd:ee:02"])

			local as_str = string.format("%02d:%02d", math.floor(as_m / 60), as_m % 60)
			local ae_str = string.format("%02d:%02d", math.floor(ae_m / 60), ae_m % 60)
			local in_day = tostring(((tonumber(os.date("%w", now)) or 0) + 2) % 7)
			check("schedset rejects invalid time, identical start/stop, empty days, and unknown id",
				m.schedset(9999, "1,2", "22:00", "06:00", "Missing").success == false
				and m.schedset(9999, "1,2", "22:00", "06:00", "Missing").error == "no such rule"
				and m.schedset(s_in, "1,2", "25:00", "06:00", "BadTime").error == "time must be HH:MM"
				and m.schedset(s_in, "1,2", "08:00", "08:00", "Same").error == "start and end must differ"
				and m.schedset(s_in, "", "22:00", "06:00", "NoDays").error == "pick at least one day")

			m.schedtoggle(s_in, false)
			local rl_ed = rl_cnt
			local r_ed1 = m.schedset(s_in, "0,1,2,3,4,5,6", as_str, ae_str, "  Edited Active  ")
			check("schedset edits name/days/start/stop in place, preserves id & bound_groups, re-enables, and triggers schedeval",
				r_ed1.success and r_ed1.id == s_in and r_ed1.rule.id == s_in and r_ed1.rule.name == "Edited Active"
				and r_ed1.rule.start == as_str and r_ed1.rule.stop == ae_str and #r_ed1.rule.days == 7
				and r_ed1.rule.enabled and r_ed1.rule.active and r_ed1.rule.is_template
				and #r_ed1.rule.bound_groups == 1 and r_ed1.rule.bound_groups[1] == "Kids Devices"
				and rl_cnt > rl_ed
				and smap["aa:bb:cc:dd:ee:01"] and smap["aa:bb:cc:dd:ee:01"].source == "schedule"
				and smap["aa:bb:cc:dd:ee:02"] and smap["aa:bb:cc:dd:ee:02"].source == "schedule"
				and not smap["aa:bb:cc:dd:ee:03"] and not smap["aa:bb:cc:dd:ee:04"]
				and smap["aa:bb:cc:dd:ee:05"].source == "manual" and smap["aa:bb:cc:dd:ee:06"].source == "curfew")

			local rl_ed2 = rl_cnt
			local r_ed2 = m.schedset(s_in, in_day, "01:00", "02:00", "")
			check("schedset with empty template name falls back to 'start-stop', preserves bound_groups, and unblocks via schedeval",
				r_ed2.success and r_ed2.id == s_in and r_ed2.rule.name == "01:00-02:00"
				and #r_ed2.rule.days == 1 and not r_ed2.rule.active
				and #r_ed2.rule.bound_groups == 1 and r_ed2.rule.bound_groups[1] == "Kids Devices"
				and rl_cnt > rl_ed2 and not smap["aa:bb:cc:dd:ee:01"] and not smap["aa:bb:cc:dd:ee:02"]
				and smap["aa:bb:cc:dd:ee:05"].source == "manual" and smap["aa:bb:cc:dd:ee:06"].source == "curfew")

			local gcsv = m.groupset(gid, nil, nil, s_in .. "," .. sid1)
			check("groupset with comma-string schedules='2,1' binds sorted deduped IDs {sid1, sid_inact}",
				gcsv.success and #gcsv.schedules == 2 and gcsv.schedules[1] == sid1 and gcsv.schedules[2] == s_in)
			local gnil = m.groupset(gid, "Kids Preserved", nil, nil)
			check("groupset with schedules=nil preserves existing comma-bound schedules",
				gnil.success and gnil.name == "Kids Preserved" and #gnil.schedules == 2 and gnil.schedules[1] == sid1 and gnil.schedules[2] == s_in)
			local gclr = m.groupset(gid, nil, nil, "")
			check("groupset with schedules='' clears bound schedules to {} and persists",
				gclr.success and #gclr.schedules == 0 and #devm.load_groups().groups[1].schedules == 0)

			local lf = extract_core_slice(H.core_src, "groupadd     =", "curfew       =") or ""
			check("zora.core RPC list schema declares string macs/schedules/policy on groupadd and groupset",
				lf:find('groupadd     = { name = "", macs = "", schedules = "", policy = "" }', 1, true) ~= nil
				and lf:find('groupset     = { id = "", name = "", macs = "", schedules = "", policy = "" }', 1, true) ~= nil)
			local s_lf = extract_core_slice(H.core_src, "schedlist   =", "schedeval   =") or ""
			check("schedset is declared in RPC_SCHEMA, wired in HANDLERS, and granted in both write ACLs",
				s_lf:find('schedset    = { id = "", days = "", start = "", stop = "", name = "" }', 1, true) ~= nil
				and H.core_src:find('schedset%s*=%s*{.-methods%.schedset%(req%.id, req%.days, req%.start, req%.stop, req%.name%)') ~= nil
				and acl_has("write", "schedset"))
		end
	end

	-- 24f. modules.autodirectact("set_config", ...) & ("run") + autodirectview().config / groups / last_run
	local ad_dir = dir .. "/ad24"; os.execute("mkdir -p " .. ad_dir .. " 2>/dev/null")
	jsonm.save(ad_dir .. "/autodirect.json", { source_id = "src-keep-42", exclude_migrated = true, enabled = false, run_hour = 2 })
	jsonm.save(ad_dir .. "/autodirect_state.json", {
		updated = 1798262400, members = { ["domain(suffix: example.com)"] = {} }, rejected = { ["domain(full: bad.test)"] = { n = 3, t = 1798262000 } },
		last_run = { ts = 1798262400, status = "failed", error = "honk 主配置含 listener secret", added = 3, dropped = 1, tested = 12, consecutive_failures = 2 },
	})
	jsonm.save(ad_dir .. "/appstats.json", { ph = { ["custom-src.example.org"] = { g = { Fallback = 4096 }, b = 4096 } } })
	local ad_eng, ad_run = { engine = "honk", label = "Honk" }, false
	modm.setup(make_mock_deps(ad_dir, {
		autodirect_running = function() return ad_run end,
		honk_groups = function() return { "Proxy", "DirectPool", "Fallback", "DirectPool" } end,
		proxy = { detect = function() return ad_eng end, fetch_connections = function() return {} end },
	}))
	check("autodirectact set_config rejects invalid JSON", modm.autodirectact("set_config", "{bad json").success == false)
	check("autodirectact set_config rejects invalid source_group/target_group values",
		modm.autodirectact("set_config", jsonc.stringify({ source_group = "" })).success == false
		and modm.autodirectact("set_config", jsonc.stringify({ source_group = "bad group" })).success == false
		and modm.autodirectact("set_config", jsonc.stringify({ target_group = "bad\ngroup" })).success == false
		and modm.autodirectact("set_config", jsonc.stringify({ target_group = string.rep("a", 65) })).success == false
		and modm.autodirectact("set_config", jsonc.stringify({ source_group = 123 })).success == false)
	local sc_ok = modm.autodirectact("set_config", jsonc.stringify({
		enabled = true, run_hour = 29, max_new = 999, retest_max = -5, retry_days = 0, tls_max = 0.1, probe_timeout = 120,
		source_group = "Fallback", target_group = "DirectPool",
		exclude = { " SFFYN.COM ", "foo-bar.example.cn", "sffyn.com", "nodot", "bad;rm -rf /", "a..b.com", ".leading.com" },
	}))
	local adv = modm.autodirectview()
	local c, ad_saved, lr = adv and adv.config, load_j(ad_dir .. "/autodirect.json"), adv and adv.last_run
	local has_custom_cand = false
	for _, cand in ipairs(adv and adv.candidates or {}) do
		if cand.domain == "custom-src.example.org" and cand.bytes == 4096 then has_custom_cand = true end
	end
	check("autodirectact set_config validates, clamps, preserves source_id & exclude_migrated, filters exclude & reflects in autodirectview().config",
		sc_ok.success and sc_ok.enabled and sc_ok.run_hour == 23
		and ad_saved.source_id == "src-keep-42" and ad_saved.exclude_migrated == true
		and c and adv.enabled and adv.run_hour == 23 and c.enabled and c.run_hour == 23 and c.max_new == 200
		and c.retest_max == 0 and c.retry_days == 1 and c.tls_max == 0.5 and c.probe_timeout == 60
		and c.source_group == "Fallback" and c.target_group == "DirectPool"
		and #c.exclude == 2 and c.exclude[1] == "sffyn.com" and c.exclude[2] == "foo-bar.example.cn"
		and has_custom_cand)
	check("autodirectview returns sorted unique honk groups and extended last_run fields",
		type(adv.groups) == "table" and #adv.groups == 3
		and adv.groups[1] == "DirectPool" and adv.groups[2] == "Fallback" and adv.groups[3] == "Proxy"
		and lr and lr.updated == 1798262400 and lr.members_count == 1 and lr.rejected_count == 1
		and lr.ts == 1798262400 and lr.status == "failed" and lr.error == "honk 主配置含 listener secret"
		and lr.added == 3 and lr.dropped == 1 and lr.tested == 12 and lr.consecutive_failures == 2)
	ad_eng = { engine = "none", label = "未启用" }
	local adv_none = modm.autodirectview()
	ad_eng = { engine = "openclash", label = "OpenClash" }
	local adv_oc = modm.autodirectview()
	ad_eng = { engine = "honk", label = "Honk" }
	check("autodirectview returns empty groups when proxy is none or non-honk",
		type(adv_none.groups) == "table" and #adv_none.groups == 0
		and type(adv_oc.groups) == "table" and #adv_oc.groups == 0)
	local ad_handler_line = H.core_src:match("autodirectview%s*=%s*{%s*f%s*=[^\n]+") or ""
	check("zora.core HANDLERS.autodirectview.arrays includes groups",
		ad_handler_line:find('"groups"', 1, true) ~= nil)

	local spawned, orig_acc = nil, nfs.access
	local r_un, r_bu, r_st
	with_exec(function(cmd) spawned = cmd; return 0 end, function()
		with_sys({ access = function(p) return p == "/usr/sbin/zora-autodirect" or orig_acc(p) end }, function()
			ad_eng = { engine = "none", label = "未启用" }; r_un = modm.autodirectact("run", "")
			ad_eng = { engine = "honk", label = "Honk" }; ad_run = true; r_bu = modm.autodirectact("run", "")
			ad_run = false; r_st = modm.autodirectact("run", "")
		end)
	end)
	check("autodirectact run enforces caps.autodirect, guards overlapping run, and spawns zora-autodirect run",
		r_un.success == false and r_bu.success == false and r_st.success and r_st.started
		and type(spawned) == "string" and spawned:find("/usr/sbin/zora-autodirect run >>", 1, true) ~= nil)
end)

-- ---------- 25. PR #11 regressions: dnshits tmpfs flush, attribution, series alignment, feedlist & QoS/AppID gating ----------
with_tmpdir(function(dir)
	local t0 = 1798262400
	local function sub(name) local d = dir .. "/" .. name; os.execute("mkdir -p " .. d .. " 2>/dev/null"); return d end
	with_sys({ exec = function(cmd) return (type(cmd) == "string" and cmd:find("logqueries", 1, true)) and "1\n" or "" end }, function()
		-- 25a. Coalesced tmpfs-only collect_hits, 900s dirty-gated flush_hits & skip_collect
		local cd = sub("coalesce")
		jsonm.save_features(cd, "full"); jsonm.save_storage_policy(cd, { dnshits_days = 30 })
		jsonm.save(cd .. "/feeds.json", { seq = 1, feeds = {} })
		jsonm.save(cd .. "/domains.json", { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = 1, source = "manual", note = "ads" } }, allow = {} })
		local fcalls, clogs = 0, { dns_log(t0 - 30, 200, "192.168.1.20", "ads.example.com") }
		domm.setup(make_mock_deps(cd, { serversfile_ok = true, upstream = "1.1.1.1", now_fn = function() return t0 end, fetch_dns_log_lines = function() fcalls = fcalls + 1; return clogs end }))
		local a1 = domm.collect_hits(t0)
		local tmp1, fl0 = nfs.stat(cd .. "/dnshits_tmp.json") ~= nil, nfs.stat(cd .. "/dnshits.json") == nil
		fcalls = 0
		local hsk = domm.hits(40, "24h", { skip_collect = true })
		local skip_ok = (fcalls == 0 and hsk.count == 1)
		local fl1 = domm.flush_hits(t0, false)
		local u1 = load_j(cd .. "/dnshits.json").updated_at
		clogs[2] = dns_log(t0 + 60, 201, "192.168.1.20", "ads.example.com")
		local a2, flc = domm.collect_hits(t0 + 100), domm.flush_hits(t0 + 100, false)
		local uc = load_j(cd .. "/dnshits.json").updated_at
		local fld = domm.flush_hits(t0 + 900, false)
		local ud = load_j(cd .. "/dnshits.json").updated_at
		local fln = domm.flush_hits(t0 + 2000, false)
		check("domains collect_hits writes tmpfs only, flush_hits enforces 900s cooldown & dirty gate, skip_collect avoids logread",
			a1 == 1 and tmp1 and fl0 and skip_ok
			and fl1.ok and fl1.flushed and u1 == t0 and a2 == 1 and flc.ok and not flc.flushed and flc.reason == "cooldown" and uc == t0
			and fld.ok and fld.flushed and ud == t0 + 900 and fln.ok and not fln.flushed and fln.reason == "clean" and load_j(cd .. "/dnshits.json").updated_at == t0 + 900)

		-- 25b. Attribution (addnhosts exact vs skipped_parent) & cursor eviction timestamp guard
		local ad = sub("attr_hosts")
		jsonm.save_features(ad, "full"); jsonm.save_storage_policy(ad, { dnshits_days = 30 })
		jsonm.save(ad .. "/feeds.json", { seq = 1, feeds = {} })
		jsonm.save(ad .. "/domains.json", { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = 1, source = "manual", note = "exact" }, ["bad.manual.org"] = { since = 1, source = "manual", note = "other" } }, allow = {} })
		local hlogs = { dns_log(t0 - 80, 300, "192.168.1.30", "sub.ads.example.com"), dns_log(t0 - 70, 301, "192.168.1.30", "ads.example.com") }
		domm.setup(make_mock_deps(ad, { serversfile_ok = false, upstream = "1.1.1.1", now_fn = function() return t0 end, fetch_dns_log_lines = function() return hlogs end }))
		local ha, hh = domm.collect_hits(t0), domm.hits(20, "24h", { skip_collect = true })
		check("domains addnhosts mode (serversfile_ok=false) ignores subdomains and attributes exact domain with mode=hosts",
			ha == 1 and hh.count == 1 and #hh.hits == 1 and hh.hits[1].domain == "ads.example.com" and hh.hits[1].rule == "ads.example.com" and hh.hits[1].mode == "hosts")

		local sd = sub("attr_skip")
		jsonm.save_features(sd, "full"); jsonm.save_storage_policy(sd, { dnshits_days = 30 })
		jsonm.save(sd .. "/feeds.json", { seq = 1, feeds = {} })
		jsonm.save(sd .. "/domains.json", { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = 1, source = "manual" }, ["bad.manual.org"] = { since = 1, source = "manual" } }, allow = { ["ok.ads.example.com"] = { since = 1 } } })
		local splogs = { dns_log(t0 - 90, 310, "192.168.1.31", "ads.example.com"), dns_log(t0 - 85, 311, "192.168.1.31", "sub.ads.example.com"), dns_log(t0 - 80, 312, "192.168.1.31", "ok.ads.example.com"), dns_log(t0 - 75, 313, "192.168.1.31", "bad.manual.org") }
		domm.setup(make_mock_deps(sd, { serversfile_ok = true, upstream = "", now_fn = function() return t0 end, fetch_dns_log_lines = function() return splogs end }))
		local sa, sh = domm.collect_hits(t0), domm.hits(20, "24h", { skip_collect = true })
		check("domains serversfile mode with empty upstream & child allow skips parent attribution",
			sa == 1 and sh.count == 1 and #sh.hits == 1 and sh.hits[1].domain == "bad.manual.org" and sh.hits[1].mode == "suffix")

		local ed = sub("cursor_evict")
		jsonm.save_features(ed, "full"); jsonm.save_storage_policy(ed, { dnshits_days = 30 })
		jsonm.save(ed .. "/feeds.json", { seq = 1, feeds = {} })
		jsonm.save(ed .. "/domains.json", { enabled = true, paused_until = 0, names = { ["bad.manual.org"] = { since = 1, source = "manual" } }, allow = {} })
		jsonm.save(ed .. "/cursor.json", { last_line = "Sun Dec 20 00:00:00 2026 daemon.info dnsmasq[1]: evicted-line", ts = t0 - 100 })
		local evlogs = { dns_log(t0 - 120, 320, "192.168.1.32", "bad.manual.org"), dns_log(t0 - 100, 321, "192.168.1.32", "bad.manual.org"), dns_log(t0 - 40, 322, "192.168.1.32", "bad.manual.org") }
		domm.setup(make_mock_deps(ed, { serversfile_ok = true, upstream = "1.1.1.1", now_fn = function() return t0 end, fetch_dns_log_lines = function() return evlogs end }))
		local ea, eh = domm.collect_hits(t0), domm.hits(20, "24h", { skip_collect = true })
		check("domains cursor eviction guard skips ts <= cur.ts and counts only newer ts > cur.ts",
			ea == 1 and eh.count == 1 and #eh.hits == 1 and eh.hits[1].ts == t0 - 40)

		-- 25c. Series bucket alignment across 1h, 24h, 7d, 30d
		local bd, b_now = sub("series_align"), 1798262590
		jsonm.save_features(bd, "full"); jsonm.save_storage_policy(bd, { dnshits_days = 60 })
		jsonm.save(bd .. "/feeds.json", { seq = 1, feeds = {} })
		jsonm.save(bd .. "/domains.json", { enabled = true, paused_until = 0, names = { ["ads.example.com"] = { since = 1, source = "manual" } }, allow = {} })
		local ch, hrs = math.floor(b_now / 3600), {}
		for _, p in ipairs({ { 0, 4 }, { 5, 7 }, { 23, 3 }, { 24, 6 }, { 72, 11 }, { 360, 13 }, { 960, 19 } }) do
			hrs[tostring(ch - p[1])] = { total = p[2], d = { ["ads.example.com"] = p[2] }, c = { ["192.168.1.40"] = p[2] } }
		end
		local rec = {}
		for _, off in ipairs({ 3500, 1800, 300, 10 }) do
			rec[#rec + 1] = { ts = b_now - off, domain = "ads.example.com", ip = "192.168.1.40", rule = "ads.example.com", source = "manual", blocked_by = "manual", mode = "suffix" }
		end
		jsonm.save(bd .. "/dnshits_tmp.json", { updated_at = b_now, last_flush = b_now, dirty = false, hours = hrs, recent = rec })
		domm.setup(make_mock_deps(bd, { serversfile_ok = true, upstream = "1.1.1.1", now_fn = function() return b_now end, fetch_dns_log_lines = function() return {} end }))
		local al_ok = true
		for _, rng in ipairs({ "1h", "24h", "7d", "30d" }) do
			local hr, ssum = domm.hits(40, rng, { skip_collect = true }), 0
			for _, pt in ipairs(hr.series or {}) do ssum = ssum + (tonumber(pt.count) or 0) end
			if not (hr.count > 0 and ssum == hr.count) then al_ok = false end
		end
		check("domains series bucket sum equals count across 1h, 24h, 7d, 30d", al_ok)

		-- 25d. Domain feed active count reports imported=0 instead of stale last_count
		local fd = sub("feed_empty")
		jsonm.save(fd .. "/feeds.json", { seq = 9, feeds = { { id = 9, name = "Empty Domain Feed", url = "https://example.com/ad.txt", kind = "domain", enabled = true, interval = 86400, last_count = 42, last_skipped = 0 } } })
		jsonm.save(fd .. "/domains.json", { enabled = true, names = {}, allow = {} })
		feedm.setup(make_mock_deps(fd, { MAX_DOMAINS = 100 }))
		local row9 = (feedm.feedlist().feeds or {})[1]
		check("feeds feedlist reports imported=0 instead of stale last_count when domains.json has 0 entries for domain feed",
			row9 and row9.id == 9 and row9.imported == 0 and row9.last_count == 42)

		-- 25e. Game QoS vs AppID gating, featuresset apply_qos, gameqosset auto-enable & modules_snapshot skip_collect
		local qd, qapp = sub("qos_gating"), 0
		local ld22 = build_gameqos_harness(qd, "zora_pr11_qos_harness", {
			jsonm = jsonm,
			load_apps = function() return { apps = { { id = 1, name = "GameA", class = "game", sigs = { { proto = "udp", dport = "3074" } } } } } end,
			load_qos = function() return { seq = 1, rules = { { id = 1, app = "bilibili", dscp = "cs4", action = "dscp" } } } end,
			load_appips = function() return { bilibili = { "1.2.3.4/32" } } end,
			apply_qos = function() qapp = qapp + 1; return true end,
		})
		local env22 = ld22 and ld22() or nil
		jsonm.save(qd .. "/gameqos.json", { enabled = true, devices = { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" } }, extra_ports = {} })
		jsonm.save_features(qd, { appid = true, game_qos = false })
		local rsa = env22 and env22.IDX.build_qos_ruleset() or ""
		check("IDX.build_qos_ruleset emits per-app QoS sets/DSCP and omits game rules when appid=true, game_qos=false",
			rsa:find("set app_bilibili", 1, true) ~= nil and rsa:find("ip daddr @app_bilibili ip dscp set cs4", 1, true) ~= nil
			and rsa:find("ip dscp set cs0", 1, true) ~= nil and not rsa:find("game:", 1, true))

		jsonm.save_features(qd, { appid = false, game_qos = false })
		local rst = env22 and env22.IDX.build_qos_ruleset() or ""
		check("IDX.build_qos_ruleset emits clean delete table inet zora_tag teardown when appid=false, game_qos=false",
			rst:find("table inet zora_tag\ndelete table inet zora_tag", 1, true) ~= nil and not rst:find("chain post", 1, true) and not rst:find("set app_bilibili", 1, true))

		jsonm.save_features(qd, { appid = true, game_qos = false })
		local gqa = env22 and env22.methods.gameqosset(true, { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" } }) or nil
		check("methods.gameqosset(true) auto-enables game_qos feature when disabled and returns auto_enabled_feature=true",
			gqa and gqa.success and gqa.enabled and gqa.auto_enabled_feature and jsonm.load_features(qd).game_qos == true and qapp == 1)

		local m22_aq, snap_opts = 0, nil
		jsonm.save_features(qd, { game_qos = true, adblock = true, dns_radar = true, dns_learn = false })
		modm.setup(make_mock_deps(qd, {
			apply_qos = function() m22_aq = m22_aq + 1 end,
			domain_hits = function(_, _, opts) snap_opts = opts; return { enabled = true, count = 0, hits = {}, top_domains = {}, top_clients = {}, series = {} } end,
		}))
		local fsr, snr = modm.featuresset({ game_qos = false }), modm.modules_snapshot("dns_radar")
		check("modules featuresset({game_qos=false}) invokes D.apply_qos and modules_snapshot(dns_radar) passes skip_collect=true",
			fsr.success and m22_aq == 1 and snr.success and type(snap_opts) == "table" and snap_opts.skip_collect == true)
	end)
end)

-- ---------- 25b. Adaptive MAX_DOMAINS, compact feed storage, timed IP blocks & long-range trafficlive ----------
with_tmpdir(function(dir)
	-- 25.1 Adaptive MAX_DOMAINS tier scaling
	check("domains.adaptive_max_domains scales cleanly across RAM tiers (<256M/<512M/<1G/>=1G)",
		domm.adaptive_max_domains(131072) == 15000 and domm.adaptive_max_domains(262144) == 30000
		and domm.adaptive_max_domains(524288) == 60000 and domm.adaptive_max_domains(1048576) == 150000 and domm.adaptive_max_domains(2097152) == 150000)
	local memf = dir .. "/meminfo"
	write_all(memf, "MemTotal:        2048000 kB\nMemFree:         1024000 kB\n")
	check("domains.adaptive_max_domains parses MemTotal kB from meminfo file", domm.adaptive_max_domains(memf) == 150000)

	-- 25.2 Compact feed storage + entry_meta + manual headroom invariant
	with_sys({ call = function(cmd)
		local outp = type(cmd) == "string" and cmd:match("-o%s+'([^']+)'") or nil
		if outp then
			write_all(outp, "! Synthetic AdGuard feed\n||ad1.example.com^\n||ad2.example.com^\n||ad3.example.com^\n||ad4.example.com^\n||ad5.example.com^\n||ad6.example.com^\n||ad7.example.com^\n||ad8.example.com^\n||ad1.example.com^\n||ad8.example.com^\n@@||ok.example.com^\n")
		end
		return 0
	end }, function()
		domm.setup(make_mock_deps(dir, { MAX_DOMAINS = 3, upstream = "127.0.0.1#5399", serversfile_ok = true }))
		feedm.setup(make_mock_deps(dir, { MAX_FEED_IPS = 20000, MAX_DOMAINS = 3, entry_meta = domm.entry_meta, with_domain_lock = domm.with_lock, load_domains = domm.load, save_domains = domm.save }))
		local fid = feedm.feedadd("BigAdList", "https://example.com/big-ad.txt", 86400, "domain").id
		local fref = feedm.feedrefresh(fid)
		local frow = (feedm.feedlist().feeds or {})[1]
		local ddoc, comp_ok, fcnt = domm.load(), true, 0
		for _, v in pairs(ddoc.names or {}) do fcnt = fcnt + 1; if v ~= tostring(fid) then comp_ok = false end end
		check("feeds.feedrefresh reports true upstream last_total=8, imported=3, truncated=true, cap=MAX_DOMAINS(3)",
			fref.success and fref.total == 8 and fref.truncated and fref.cap == 3 and frow and frow.total == 8 and frow.last_count == 3 and frow.imported == 3 and fcnt == 3 and comp_ok)

		local madd = domm.add("manual-headroom.example.com", "manual override")
		local ag, dl, da = domm.adguard_status(), domm.list("", 2), domm.load()
		check("domains.add succeeds when feeds fill max_domains (manual headroom) and domains.list respects limit",
			madd.success and type(da.names["manual-headroom.example.com"]) == "table" and da.names["manual-headroom.example.com"].source == "manual"
			and ag.manual_count == 1 and ag.feed_count == 3 and ag.count == 4 and ag.max_domains == 3
			and dl.count == 4 and dl.matched == 4 and #dl.items == 2 and dl.items[1].domain == "manual-headroom.example.com"
			and dl.items[2].source == "feed" and dl.items[2].feed == tostring(fid))

		local fdom = nil
		for k, v in pairs(da.names) do if type(v) == "string" then fdom = k; break end end
		local al = domm.allow_add(fdom, "false positive")
		local aal = domm.load()
		local fdel = feedm.feeddel(fid)
		local adel = domm.load()
		check("allow_add shadows compact feed entry and feeddel prunes compact feed entries while keeping manual",
			al.success and aal.names[fdom] == tostring(fid) and fdel.success and not adel.names[fdom] and adel.names["manual-headroom.example.com"] ~= nil)
	end)

	-- 25.3 Timed IP blocklist (minutes / expires) + iplist + expire() + ingressradar recent_blocks
	local il_s = extract_core_slice(H.core_src, "function methods.iplist(", "\nfunction methods.ipdel(")
	local ex_s = extract_core_slice(H.core_src, "function methods.expire()", "\n-- Called once a minute by the watcher:")
	check("zora.core iplist/ipadd/expire blocks located for Section 25 harness", il_s ~= nil and ex_s ~= nil)
	if il_s and ex_s then
		local ipf, ldels, r25 = dir .. "/blocked_ips.json", {}, 0
		local ld25, err25 = compile_harness("zora_ip_ttl_harness", il_s .. "\n" .. ex_s .. "\nreturn methods\n", {
			methods = {}, RULE_FILE = dir .. "/90-zora-block.nft", IP_CATS = { "manual", "auto", "feed", "import", "other" },
			devm = { update_state = function(fn) fn({}); return false end }, fs = { unlink = function() end },
			ip_category = function(m) return (m and m.source) or "manual" end, ip_counters = function() return {} end,
			load_feeds = function() return { feeds = {} } end, is_private_ip = function() return false end, geo_lookup = function() return nil end,
			normalize_ip = netm.normalize_ip, is_trusted_proxy = function() return false end,
			load_ipstate = function() return load_j(ipf) end,
			update_ipstate = function(fn) local st = load_j(ipf); fn(st); return jsonm.save(ipf, st) end,
			load_state = function() return {} end, render_rules = function() r25 = r25 + 1; return true end, reload_firewall = function() end,
			set_element_live = function(ip, is_add) if not is_add then ldels[#ldels + 1] = ip end return true end,
			notify_event = function() end, ok = ok_fn, err = err_fn,
		})
		check("zora.core timed IP block harness compiles under Lua 5.1", ld25 ~= nil and err25 == nil)
		if ld25 then
			local m25, tn = ld25(), os.time()
			local rt, ru, rp = m25.ipadd("203.0.113.55", "scanner", "manual", "1", "", "60"), m25.ipadd("203.0.113.55", "", "", "", "", "120"), m25.ipadd("203.0.113.66", "permanent", "manual", "1", "", "0")
			local by_ip = by_key(m25.iplist("100", "").ips, "ip")
			check("methods.ipadd writes/updates expires and methods.iplist exposes expires",
				rt.success and rt.expires >= tn + 3590 and rt.expires <= tn + 3610
				and ru.success and ru.updated and ru.expires >= tn + 7190 and ru.expires <= tn + 7210
				and rp.success and rp.expires == nil
				and by_ip["203.0.113.55"] and by_ip["203.0.113.55"].expires == ru.expires
				and by_ip["203.0.113.66"] and by_ip["203.0.113.66"].expires == nil)

			modm.setup(make_mock_deps(dir))
			local rb55 = by_key((modm.ingressradar() or {}).recent_blocks, "ip")["203.0.113.55"]
			check("modules.ingressradar recent_blocks includes expires for timed IP block", rb55 and rb55.expires == ru.expires)

			local rawi = load_j(ipf); rawi["203.0.113.55"].expires = tn - 15; jsonm.save(ipf, rawi)
			local rb = r25
			local er, ae = m25.expire(), load_j(ipf)
			check("methods.expire() auto-removes expired timed IP live and preserves permanent IP block",
				er.success and #er.expired == 1 and er.expired[1] == "203.0.113.55"
				and #ldels == 1 and ldels[1] == "203.0.113.55" and r25 == rb + 1
				and not ae["203.0.113.55"] and ae["203.0.113.66"] ~= nil)
		end
	end

	-- 25.4 Long-range & custom time window support in traffic.live / traffic.series
	local t_tr = mk_ts(2026, 7, 15, 14, 30, 0)
	local function d_off(n)
		local tm = os.date("*t", t_tr)
		local t = os.time({ year = tm.year, month = tm.month, day = tm.day - n, hour = 12 })
		return os.date("%Y-%m-%d", t), t
	end
	local d200, d150, d100, d0 = d_off(200), d_off(150), d_off(100), d_off(0)
	local d10, td10 = d_off(10)
	local d5, td5 = d_off(5)
	local hb = mk_ts(2026, 7, 15, 8, 0, 0)
	jsonm.save(dir .. "/traffic_history.json", {
		updated = t_tr,
		days = {
			[d200] = { du = 100, dd = 200, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 100, 200, 0, 0 } } },
			[d150] = { du = 300, dd = 400, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 300, 400, 0, 0 } } },
			[d100] = { du = 500, dd = 600, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 500, 600, 0, 0 } } },
			[d10]  = { du = 700, dd = 800, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 700, 800, 0, 0 } } },
			[d5]   = { du = 900, dd = 1000, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 900, 1000, 0, 0 } } },
			[d0]   = { du = 50, dd = 50, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 50, 50, 0, 0 } } },
		},
		hours = {
			[os.date("%Y-%m-%d %H", hb)] = { du = 111, dd = 222, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 111, 222, 0, 0 } } },
			[os.date("%Y-%m-%d %H", hb + 3 * 3600)] = { du = 333, dd = 444, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 333, 444, 0, 0 } } },
		},
	})
	jsonm.save(dir .. "/zora-traffic-live.json", { ts = t_tr, bps = {}, conns = {}, capped = {}, ring = {} })
	jsonm.save(dir .. "/limits.json", { rules = {} })
	trm.setup(make_mock_deps(dir, { HIST_TMP = dir .. "/hist_tmp_absent.json", now_fn = function() return t_tr end }))

	local r90, r180, rall = trm.live("90d"), trm.live("180d"), trm.live("all")
	local rcd, rch = trm.live("custom", td10, td5), trm.live("custom", hb, hb + 5 * 3600)
	local s180, sall = trm.series({ span = "180d", max_points = 200 }), trm.series({ span = "all", max_points = 250 })
	check("traffic.live supports 90d, 180d, all ranges with accurate day counts and totals",
		r90.success and #r90.series == 90 and r90.summary.total_bytes == 3500
		and r180.success and #r180.series == 180 and r180.summary.total_bytes == 5300
		and rall.success and #rall.series == 201 and rall.summary.total_bytes == 5600)
	check("traffic.live('custom', start_ts, end_ts) supports both multi-day daily and short hourly windows",
		rcd.success and #rcd.series == 6 and rcd.summary.total_bytes == 3400 and rch.success and #rch.series == 6 and rch.summary.total_bytes == 1110)
	check("traffic.series supports 180d and all spans", s180.success and #s180.points >= 180 and sall.success and #sall.points >= 200)

	-- 25.5 Geosite AppID feedlist count, auto-discovered upstream DNS, real Honk latency & reclassify_dest
	local gf = dir .. "/geo_feeds.json"
	jsonm.save(gf, { seq = 2, feeds = {
		{ id = 1, name = "Geosite AppID", url = "https://example.com/geosite.dat", enabled = true, kind = "geosite", last_count = 1335 },
		{ id = 2, name = "App Fallback", url = "https://example.com/apps.json", enabled = true, kind = "app", last_count = 42 },
	} })
	feedm.setup(make_mock_deps(dir, {
		FEEDS_FILE = gf,
		load_domains = function() return { names = {} } end,
		load_apps = function() return { seq = 3, apps = { { id = 1, name = "APPLE-CN", feed = "1", sigs = {} }, { id = 2, name = "BILIBILI", feed = "1", sigs = {} }, { id = 3, name = "ManualApp", sigs = {} } } } end,
	}))
	local by_g = by_key(feedm.feedlist().feeds, "name")
	check("feeds.feedlist counts active apps in apps.json for kind=geosite/app instead of 0",
		by_g["Geosite AppID"] and by_g["Geosite AppID"].imported == 2 and by_g["App Fallback"] and by_g["App Fallback"].imported == 42)

	local hcfg, rauto, rloop = dir .. "/config.dae", dir .. "/resolv.conf.auto", dir .. "/resolv.loop"
	write_all(hcfg, "global { log_level: warn }\ndns {\n  bind: '127.0.0.1:5399'\n  upstream {\n    # isp_dns: 'udp://9.9.9.9:53' -> direct\n    local_loop: 'udp://127.0.0.1:53' -> direct\n    isp_dns: 'udp://221.6.4.66:53' -> direct\n    fast_dns: 'https://1.1.1.1/dns-query' -> proxy\n    isp_dns6: 'udp://[2408:8000:aaaa::]:53' -> direct\n  }\n}\n")
	write_all(rauto, "# Interface wan\nnameserver 127.0.0.1\nnameserver 2408:8000:aaaa::\nnameserver 58.240.57.33\n")
	write_all(rloop, "nameserver 127.0.0.1\n")
	check("modules.discover_upstream_dns parses Honk config.dae udp://221.6.4.66:53, resolv.conf.auto, and 223.5.5.5 fallback",
		modm.discover_upstream_dns({ honk_config = hcfg, resolv_auto = rauto, resolv_conf = rloop }) == "221.6.4.66"
		and modm.discover_upstream_dns({ honk_config = dir .. "/missing.dae", resolv_auto = rauto, resolv_conf = rloop }) == "58.240.57.33"
		and modm.discover_upstream_dns({ honk_config = dir .. "/missing.dae", resolv_auto = dir .. "/missing.auto", resolv_conf = rloop }) == "223.5.5.5")

	local mnodes = { nodes = {
		{ id = "n-blk", name = "block", protocol = "block", health = {} },
		{ id = "n-dir", name = "direct", protocol = "direct", health = { { latency_ms = 1.0, state = "healthy" } } },
		{ id = "n-hk1", name = "HK-01", protocol = "trojan", health = { { moving_avg_ms = 60.4, avg10_ms = 65.0, latency_ms = 70.0, state = "healthy" } } },
		{ id = "n-jp1", name = "JP-01", protocol = "hysteria2", health = { { avg10_ms = 100.0, latency_ms = 120.0, state = "healthy" } } },
		{ id = "n-us1", name = "US-01", protocol = "trojan", health = { { latency_ms = 300.0, state = "healthy" } } },
		{ id = "n-bad", name = "BAD-01", protocol = "trojan", health = { { moving_avg_ms = 999.0, state = "unhealthy" } } },
	} }
	local mgroups = { { id = "g-hk", name = "hk", selection = { tcp_member_id = "n-hk1" } }, { id = "g-auto", name = "auto", selection = { tcp_member_id = "g-jp" } }, { id = "g-jp", name = "jp", selection = { tcp_member_id = "n-jp1" } } }
	proxym.setup({ fetch_json = function(u) return u:find("/api/v1/nodes", 1, true) and mnodes or (u:find("/api/v1/groups", 1, true) and mgroups or nil) end })
	local hinfo = { engine = "honk", api = "http://127.0.0.1:9527", clash_api = "" }
	local hm, hl = proxym.probe_proxy_latency(hinfo)
	check("proxy.probe_proxy_latency averages active selected Honk nodes via moving_avg_ms/avg10_ms", hm == 80.2 and hl == "Honk nodes")
	mgroups = { { id = "g-hk", name = "hk", selection = { tcp_member_id = "n-hk1" } } }
	local ho, hlo = proxym.probe_proxy_latency(hinfo)
	check("proxy.probe_proxy_latency returns active node name when one Honk node is selected", ho == 60.4 and hlo == "HK-01")
	mgroups = {}
	local ha, hla = proxym.probe_proxy_latency(hinfo)
	check("proxy.probe_proxy_latency falls back to all healthy Honk nodes when no group selection matches", ha == 153.5 and hla == "Honk nodes")
	proxym.setup({})

	local rcd2 = dir .. "/rc"; os.execute("mkdir -p " .. rcd2 .. " 2>/dev/null")
	local trc = mk_ts(2026, 6, 20, 16, 10, 0)
	devapps.setup(make_mock_deps(rcd2, { now_fn = function() return trc end, ip_to_mac = function() return { ["192.168.1.120"] = "aa:bb:cc:dd:ee:30" } end }))
	devapps.record_batch(trc, {
		{ ip = "192.168.1.120", app = "未识别", bytes = 12000, host = "foo.example.com", dst_ip = "203.0.113.10", mode = "proxy", outbound = "Proxy" },
		{ ip = "192.168.1.120", app = "未识别", bytes = 4000, host = "keep.other.net", dst_ip = "203.0.113.20", mode = "direct", outbound = "direct" },
	})
	local rcr = devapps.reclassify_dest("MyApp", "foo.example.com", "")
	local epn, epo = devapps.endpoints("MyApp", "192.168.1.120", "", trc + 5, {}), devapps.endpoints("未识别", "192.168.1.120", "", trc + 5, {})
	local vba = by_key((devapps.view("192.168.1.120", "", "today", trc + 5) or {}).apps, "name")
	check("devapps.reclassify_dest moves matching endpoint out of 未识别 into MyApp and shifts bytes cleanly",
		rcr and rcr.moved == 1 and rcr.bytes == 12000 and rcr.by_src["未识别"] == 12000
		and rcr.by_dev["192.168.1.120"]["未识别"] == 12000
		and #epn.endpoints == 1 and epn.endpoints[1].key == "foo.example.com" and epn.total_bytes == 12000
		and #epo.endpoints == 1 and epo.endpoints[1].key == "keep.other.net" and epo.total_bytes == 4000
		and vba.MyApp.bytes == 12000 and vba["未识别"].bytes == 4000)

	-- 25.6 Daily Traffic Report name resolution, dailyreporttest fallback & alertcfgget last_report_day
	local drd = dir .. "/daily_report"; os.execute("mkdir -p " .. drd .. " 2>/dev/null")
	local t_dr = mk_ts(2026, 7, 10, 9, 0, 0)
	local dr_yday, dr_today = os.date("%Y-%m-%d", t_dr - 86400), os.date("%Y-%m-%d", t_dr)
	jsonm.save(drd .. "/names.json", {
		["aa:bb:cc:dd:ee:01"] = "LivingRoom-NAS",
		["aa:bb:cc:dd:ee:02"] = "Offline-MacBook",
	})
	jsonm.save(drd .. "/known_devices.json", {
		["aa:bb:cc:dd:ee:02"] = { ip = "192.168.1.22", host = "macbook-known" },
		["aa:bb:cc:dd:ee:03"] = { last_ip = "192.168.1.23", host = "printer-known" },
	})
	jsonm.save(drd .. "/alert_cfg.json", { report_hour = 8, report_top = 5 })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = dr_yday })
	jsonm.save(drd .. "/traffic_history.json", {
		days = {
			[dr_yday] = {
				du = 1000, dd = 3000, pu = 2000, pd = 4000, wrx = 7000, wtx = 3000,
				dev = {
					["192.168.1.21"] = { 500, 1500, 1000, 2000 }, -- 5000: online, empty host "", custom name wins
					["192.168.1.22"] = { 200, 800, 500, 1000 },  -- 2500: offline, in known + names -> custom name wins
					["192.168.1.23"] = { 100, 400, 300, 500 },   -- 1300: offline, in known only -> known.host wins
					["192.168.1.24"] = { 100, 200, 100, 300 },   -- 700: online, host="" & name="" -> vendor wins
					["192.168.1.25"] = { 100, 100, 100, 200 },   -- 500: unknown -> ip fallback
				},
			},
		},
		hours = {},
	})
	local sent_log = {}
	trm.setup(make_mock_deps(drd, {
		HIST_TMP = drd .. "/hist_tmp_absent.json",
		ALERT_CFG = drd .. "/alert_cfg.json",
		ALERT_STATE = drd .. "/alert_state.json",
		now_fn = function() return t_dr end,
		collect_devices_lite = function()
			return {
				{ ip = "192.168.1.21", mac = "aa:bb:cc:dd:ee:01", name = "IgnoredName", host = "", vendor = "Synology" },
				{ ip = "192.168.1.24", mac = "aa:bb:cc:dd:ee:04", name = "", host = "", vendor = "Apple Inc." },
			}
		end,
		notify_event = function(ev, title, body)
			sent_log[#sent_log + 1] = { ev = ev, title = title, body = body }
			return 2
		end,
	}))
	local ac_res = trm.alertcfgget()
	check("traffic.alertcfgget returns last_report_day alongside config",
		ac_res and ac_res.success and ac_res.last_report_day == dr_yday and ac_res.config and ac_res.config.report_top == 5)
	local dr_title, dr_body, dr_meta = trm.build_daily_report(dr_yday, 5)
	check("traffic.build_daily_report resolves names.json > dv.name > dv.host > known.host > vendor > ip without empty-string bug",
		dr_title == ("每日流量日报 (" .. dr_yday .. ")")
		and dr_meta and #dr_meta.top == 5
		and dr_meta.top[1].name == "LivingRoom-NAS"
		and dr_meta.top[2].name == "Offline-MacBook"
		and dr_meta.top[3].name == "printer-known"
		and dr_meta.top[4].name == "Apple Inc."
		and dr_meta.top[5].name == "192.168.1.25"
		and dr_body:find("#1 LivingRoom-NAS (192.168.1.21):", 1, true) ~= nil
		and dr_body:find("#4 Apple Inc. (192.168.1.24):", 1, true) ~= nil)
	local dr_test = trm.dailyreporttest()
	check("traffic.dailyreporttest sends yesterday report and returns sent count, title, body, day",
		dr_test and dr_test.success and dr_test.sent == 2 and dr_test.day == dr_yday and dr_test.preview == false
		and #sent_log == 1 and sent_log[1].ev == "daily_report" and sent_log[1].title == dr_title)
	-- Fallback to today preview when yesterday has no traffic
	jsonm.save(drd .. "/traffic_history.json", {
		days = {
			[dr_today] = { du = 500, dd = 1500, pu = 0, pd = 0, wrx = 1500, wtx = 500, dev = { ["192.168.1.21"] = { 500, 1500, 0, 0 } } },
		},
		hours = {},
	})
	trm.setup(make_mock_deps(drd, {
		HIST_TMP = drd .. "/hist_tmp_absent.json",
		ALERT_CFG = drd .. "/alert_cfg.json",
		ALERT_STATE = drd .. "/alert_state.json",
		now_fn = function() return t_dr end,
		collect_devices_lite = function() return { { ip = "192.168.1.21", mac = "aa:bb:cc:dd:ee:01", host = "" } } end,
		notify_event = function() return 0 end,
	}))
	local dr_fb = trm.dailyreporttest()
	check("traffic.dailyreporttest falls back to today preview when yesterday is empty and succeeds even if sent=0",
		dr_fb and dr_fb.success and dr_fb.sent == 0 and dr_fb.day == dr_today and dr_fb.preview == true
		and dr_fb.title:find("今日实时预览", 1, true) ~= nil
		and dr_fb.body:find("LivingRoom-NAS", 1, true) ~= nil
		and acl_has("write", "dailyreporttest"))
end)

-- ---------- 25.7 Notify channel routing, Auto-Direct summary & Daily Digest P0/P1 ----------
with_tmpdir(function(dir)
	local nf = dir .. "/notify.json"
	local events_list = { "auto_block", "new_device", "expire", "final_fallback", "dep_down", "dep_up", "daily_report", "sys_alert", "qos_alert", "autodirect_change", "autodirect_patrol" }
	ntfm.setup({ notify_file = nf, state_dir = dir, shq = jsonm.shq, events = events_list })
	jsonm.save(nf, {
		seq = 3,
		channels = {
			{ id = 1, type = "webhook", name = "all", url = "https://example.com/a", enabled = true },
			{ id = 2, type = "webhook", name = "alerts", url = "https://example.com/b", enabled = true, events = { "sys_alert" } },
			{ id = 3, type = "webhook", name = "digest", url = "https://example.com/c", enabled = true, events = { "daily_report" } },
		},
		events = { auto_block = true, new_device = true, expire = false, final_fallback = true, dep_down = true, dep_up = true, daily_report = true, sys_alert = true, qos_alert = true },
	})
	local loaded = ntfm.load()
	check("notify defaults include autodirect_change=true and autodirect_patrol=false on old configs",
		loaded.events.autodirect_change == true and loaded.events.autodirect_patrol == false)
	local calls = {}
	local orig_send = ntfm.send
	ntfm.send = function(ch, ev) calls[#calls + 1] = ch.id; return true end
	local function clear_calls() for i = #calls, 1, -1 do calls[i] = nil end end
	clear_calls()
	local n_sys = ntfm.event("sys_alert", "t", "b")
	check("notify.event filters per-channel events for sys_alert (all + alerts only)",
		n_sys == 2 and #calls == 2 and calls[1] == 1 and calls[2] == 2)
	clear_calls()
	local n_dig = ntfm.event("daily_report", "t", "b")
	check("notify.event filters per-channel events for daily_report (all + digest only)",
		n_dig == 2 and #calls == 2 and calls[1] == 1 and calls[2] == 3)
	clear_calls()
	local n_pat = ntfm.event("autodirect_patrol", "t", "b")
	check("notify.event respects global autodirect_patrol=false default", n_pat == 0 and #calls == 0)
	ntfm.setevents("auto_block,new_device,expire,final_fallback,dep_down,dep_up,daily_report,sys_alert,qos_alert,autodirect_change,autodirect_patrol")
	clear_calls()
	local n_pat2 = ntfm.event("autodirect_patrol", "t", "b")
	check("notify.event delivers enabled autodirect_patrol only to matching channels", n_pat2 == 1 and #calls == 1 and calls[1] == 1)
	local g = ntfm.get()
	local ch2 = by_key(g.channels, "id")[2]
	check("notify.get exposes channel events filter", ch2 and type(ch2.events) == "table" and ch2.events[1] == "sys_alert")
	local sc1 = ntfm.setchannel(2, "sys_alert,autodirect_change")
	local ch2b = by_key(ntfm.get().channels, "id")[2]
	check("notify.setchannel updates channel events array", sc1 and sc1.success and ch2b and #ch2b.events == 2 and ch2b.events[1] == "autodirect_change" and ch2b.events[2] == "sys_alert")
	local sc_bad = ntfm.setchannel(2, "bogus_event")
	local sc_none = ntfm.setchannel(999, "")
	check("notify.setchannel rejects unknown events and missing channels", sc_bad and sc_bad.success == false and sc_none and sc_none.success == false)
	local sc_clear = ntfm.setchannel(2, "")
	local ch2c = by_key(ntfm.get().channels, "id")[2]
	check("notify.setchannel clears filter when empty/all", sc_clear and sc_clear.success and ch2c and type(ch2c.events) == "table" and #ch2c.events == 0)
	local sc_json = ntfm.setchannel(2, '["sys_alert","sys_alert","autodirect_change"]')
	local ch2j = by_key(ntfm.get().channels, "id")[2]
	check("notify.setchannel parses JSON array strings, dedupes and sorts events",
		sc_json and sc_json.success and ch2j and #ch2j.events == 2 and ch2j.events[1] == "autodirect_change" and ch2j.events[2] == "sys_alert")
	local sc_empty_json = ntfm.setchannel(2, "[]")
	local ch2e = by_key(ntfm.get().channels, "id")[2]
	check("notify.setchannel treats [] as no filter", sc_empty_json and sc_empty_json.success and ch2e and #ch2e.events == 0)
	local sc_all = ntfm.setchannel(2, "all")
	local ch2a = by_key(ntfm.get().channels, "id")[2]
	check("notify.setchannel accepts literal all", sc_all and sc_all.success and ch2a and #ch2a.events == 0)
	local sc_garbage = ntfm.setchannel(2, "[bad json")
	local sc_unknown_json = ntfm.setchannel(2, '["bogus_event"]')
	check("notify.setchannel rejects malformed/unknown JSON array filters", sc_garbage and sc_garbage.success == false and sc_unknown_json and sc_unknown_json.success == false)
	ntfm.send = orig_send
end)

with_tmpdir(function(drd)
	local t = mk_ts(2026, 7, 15, 9, 0, 0)
	local yday = os.date("%Y-%m-%d", t - 86400)
	local today = os.date("%Y-%m-%d", t)
	local ds = mk_ts(2026, 7, 14, 0, 0, 0)
	local prev1 = os.date("%Y-%m-%d", t - 2 * 86400)
	local prev2 = os.date("%Y-%m-%d", t - 3 * 86400)
	local sent_log = {}
	local function notify_spy(ev, title, body)
		sent_log[#sent_log + 1] = { ev = ev, title = title, body = body }
		return 1
	end
	jsonm.save(drd .. "/names.json", { ["aa:bb:cc:dd:ee:50"] = "Laptop" })
	jsonm.save(drd .. "/known_devices.json", { ["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.1", host = "router" } })
	jsonm.save(drd .. "/pending.json", { ["aa:bb:cc:dd:ee:99"] = { first = ds + 3600, ip = "192.168.1.99", host = "new-phone" } })
	write_all(drd .. "/block-audit.log",
		yday .. " 12:00:00	block	aa:bb:cc:dd:ee:99	203.0.113.9	manual\n" ..
		yday .. " 13:00:00	unblock	aa:bb:cc:dd:ee:99	203.0.113.9	manual\n")
	write_all(drd .. "/login.log", tostring(ds + 7200) .. "|web|failure|203.0.113.9|admin|bad\n")
	jsonm.save(drd .. "/autodirect_state.json", { members = { ["domain(suffix: example.com)"] = {} }, rejected = {}, updated = t - 3600,
		last_summary = { ts = t - 3600, kept = 42, dropped = 1, added = 3, new_probed = 40, suspects = 4, failed = 37, convicted = 2, deferred = 1, error = "" } })
	local hk = tostring(math.floor((ds + 3600) / 3600))
	jsonm.save(drd .. "/dnshits.json", { hours = { [hk] = { total = 5, d = { ["ads.example.com"] = 3, ["track.example.com"] = 2 }, c = {} } }, recent = {} })
	jsonm.save(drd .. "/appstats.json", {
		day = today, apps = { CurrentApp = 999 },
		hist = { [yday] = { apps = { AppA = 1048576, AppB = 2048 } } },
		pdays = { [yday] = { g = { GroupA = 2048 }, n = { NodeA = 4096 } } },
		proxy = { GroupOld = 999 }, node = { NodeOld = 999 },
	})
	jsonm.save(drd .. "/alert_cfg.json", { report_hour = 0, report_top = 3 })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "", last_sys_at = ds + 5000 })
	jsonm.save(drd .. "/traffic_history.json", {
		days = {
			[yday] = { du = 1000, dd = 2000, pu = 3000, pd = 4000, wrx = 5000, wtx = 6000,
				dev = { ["192.168.1.50"] = { 100, 200, 300, 400 }, ["192.168.1.51"] = { 10, 20, 30, 40 } } },
			[prev1] = { du = 10000, dd = 10000, pu = 10000, pd = 10000, dev = {} },
			[prev2] = { du = 10000, dd = 10000, pu = 10000, pd = 10000, dev = {} },
		},
		hours = {},
	})
	local tr_deps = make_mock_deps(drd, {
		HIST_TMP = drd .. "/hist_tmp_absent.json",
		HIST_FILE = drd .. "/traffic_history.json",
		ALERT_CFG = drd .. "/alert_cfg.json",
		ALERT_STATE = drd .. "/alert_state.json",
		DNSHITS_FILE = drd .. "/dnshits.json",
		DNSHITS_TMP_FILE = drd .. "/dnshits_tmp.json",
		AUTODIRECT_STATE = drd .. "/autodirect_state.json",
		now_fn = function() return t end,
		collect_devices_lite = function() return { { ip = "192.168.1.50", mac = "aa:bb:cc:dd:ee:50", host = "Laptop" } } end,
		notify_event = notify_spy,
	})
	trm.setup(tr_deps)
	local all_sections = { traffic = true, top_clients = true, autodirect = true, security = true, dns_block = true, proxy_ledger = true, apps = true, health = true }
	local d_title, d_body, d_meta = trm.build_daily_report(yday, 3, { report_format = "compact", report_sections = all_sections })
	check("traffic.build_daily_report composes all P0/P1 sections from real data",
		d_title == ("每日流量日报 (" .. yday .. ")")
		and d_body:find("总流量:", 1, true) ~= nil
		and d_body:find("#1 Laptop (192.168.1.50):", 1, true) ~= nil
		and d_body:find("自动巡检: 保留 42 · 新增 3 · 回退 1 · 冷却 2", 1, true) ~= nil
		and d_body:find("安全与准入: 封禁 1 · 新设备 1 · 登录失败 1", 1, true) ~= nil
		and d_body:find("DNS 拦截: 总计 5 次", 1, true) ~= nil
		and d_body:find("ads.example.com (3)", 1, true) ~= nil
		and d_body:find("代理账本: GroupA 2.0 KB", 1, true) ~= nil
		and d_body:find("应用统计: #1 AppA 1.0 MB", 1, true) ~= nil
		and d_body:find("系统健康:", 1, true) ~= nil
		and d_meta and d_meta.total == 10000 and d_meta.security.blocked == 1
		and d_meta.autodirect.kept == 42 and d_meta.dns_block.total == 5
		and d_meta.proxy_ledger.groups[1].name == "GroupA" and d_meta.apps[1].name == "AppA")
	local det_title, det_body = trm.build_daily_report(yday, 3, { report_format = "detailed", report_sections = all_sections })
	check("traffic.build_daily_report detailed format adds section headings and breakdown lines",
		det_title == d_title
		and det_body:find("【流量总览】", 1, true) ~= nil
		and det_body:find("方向明细:", 1, true) ~= nil
		and det_body:find("探测明细: 新探 40 · 复测 4 · 失败 37 · 延后 1", 1, true) ~= nil
		and det_body:find("封禁: 1 · 解封: 1", 1, true) ~= nil
		and det_body:find("分流组 GroupA: 2.0 KB", 1, true) ~= nil
		and det_body:find("#1 AppA: 1.0 MB", 1, true) ~= nil
		and det_body:find("Conntrack:", 1, true) ~= nil
		and det_body:find("【流量总览】", 1, true) ~= d_body:find("【流量总览】", 1, true))
	local off_title, off_body = trm.build_daily_report(yday, 3, { report_format = "compact", report_sections = {
		traffic = true, top_clients = false, autodirect = false, security = false,
		dns_block = false, proxy_ledger = false, apps = false, health = false } })
	check("traffic.build_daily_report omits disabled sections",
		off_body and off_body:find("总流量:", 1, true) ~= nil
		and off_body:find("自动巡检", 1, true) == nil
		and off_body:find("安全与准入", 1, true) == nil
		and off_body:find("DNS 拦截", 1, true) == nil)

	local ac10 = trm.alertcfgset(7, 4, 85, 180, "1", 20, "1", 2, 15, jsonc.stringify({
		report_days = { 1, 3, 5 }, report_mode = "anomaly_only", report_format = "detailed",
		report_sections = { traffic = true, top_clients = false, autodirect = true, security = false,
			dns_block = true, proxy_ledger = false, apps = false, health = false },
	}))
	local acg = trm.alertcfgget()
	check("traffic.alertcfgset accepts 10th report_opts JSON and alertcfgget returns normalized fields",
		ac10 and ac10.success and acg.config.report_hour == 7 and acg.config.report_top == 4
		and #acg.config.report_days == 3 and acg.config.report_days[1] == 1 and acg.config.report_days[3] == 5
		and acg.config.report_mode == "anomaly_only" and acg.config.report_format == "detailed"
		and acg.config.report_sections.traffic == true and acg.config.report_sections.top_clients == false
		and acg.config.report_sections.dns_block == true and acg.config.report_sections.health == false)
	local ac9 = trm.alertcfgset(8, 3, 80, 200, "1", 30, "1", 1, 30)
	local acg2 = trm.alertcfgget()
	check("traffic.alertcfgset 9-arg compatibility preserves existing report_opts",
		ac9 and ac9.success and acg2.config.report_hour == 8 and acg2.config.report_top == 3
		and #acg2.config.report_days == 3 and acg2.config.report_mode == "anomaly_only" and acg2.config.report_format == "detailed")
	local ac_bad = trm.alertcfgset(8, 3, 80, 200, "1", 30, "1", 1, 30, "{bad json")
	check("traffic.alertcfgset rejects invalid report_opts JSON", ac_bad and ac_bad.success == false)
	local sent_before = #sent_log
	local pv = trm.dailyreportpreview(jsonc.stringify({ report_format = "detailed", report_sections = {
		traffic = true, top_clients = false, autodirect = false, security = false,
		dns_block = false, proxy_ledger = false, apps = false, health = false } }))
	check("traffic.dailyreportpreview returns title/body/meta without sending",
		pv and pv.success and pv.title == d_title and pv.body:find("【流量总览】", 1, true) ~= nil
		and pv.body:find("自动巡检", 1, true) == nil and pv.meta and pv.meta.day == yday
		and #sent_log == sent_before and pv.sent == 0)
	local pv_top = trm.dailyreportpreview(jsonc.stringify({ report_top = 1, report_sections = {
		traffic = true, top_clients = true, autodirect = false, security = false,
		dns_block = false, proxy_ledger = false, apps = false, health = false } }))
	check("traffic.dailyreportpreview honors report_top override from opts",
		pv_top and pv_top.success and pv_top.body:find("#1 Laptop", 1, true) ~= nil
		and pv_top.body:find("#2", 1, true) == nil and pv_top.body:find("192.168.1.51", 1, true) == nil)

	-- check_alerts: report_days gating, always mode, anomaly_only suppression/sending
	local iso_today = ((os.date("*t", t).wday + 5) % 7) + 1
	local other_day = (iso_today % 7) + 1
	local all_days = { 1, 2, 3, 4, 5, 6, 7 }
	local function clear_sent() for i = #sent_log, 1, -1 do sent_log[i] = nil end end
	local function count_daily() local n = 0; for _, e in ipairs(sent_log) do if e.ev == "daily_report" then n = n + 1 end end; return n end
	local function set_report_cfg(days, mode)
		trm.alertcfgset(0, 3, 80, 200, "1", 30, "1", 1, 30, jsonc.stringify({
			report_days = days, report_mode = mode, report_format = "compact",
			report_sections = { traffic = true, top_clients = true, autodirect = false, security = false,
				dns_block = false, proxy_ledger = false, apps = false, health = false },
		}))
	end
	set_report_cfg(all_days, "always")
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	clear_sent()
	trm.check_alerts(t)
	local st_after = load_j(drd .. "/alert_state.json", {})
	check("traffic.check_alerts sends daily report on selected day and marks last_report_day",
		count_daily() == 1 and st_after.last_report_day == today)
	set_report_cfg({ other_day }, "always")
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	clear_sent()
	trm.check_alerts(t)
	local st_after2 = load_j(drd .. "/alert_state.json", {})
	check("traffic.check_alerts skips daily report when today is not in report_days",
		count_daily() == 0 and st_after2.last_report_day == "2000-01-01")

	-- anomaly_only with no anomaly should suppress sending but mark the day evaluated
	write_all(drd .. "/block-audit.log", "")
	jsonm.save(drd .. "/pending.json", {})
	jsonm.save(drd .. "/known_devices.json", { ["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.1", host = "router" } })
	jsonm.save(drd .. "/autodirect_state.json", { members = {}, rejected = {}, updated = 0 })
	set_report_cfg(all_days, "anomaly_only")
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	clear_sent()
	trm.check_alerts(t)
	local st_an0 = load_j(drd .. "/alert_state.json", {})
	check("traffic.check_alerts anomaly_only suppresses normal daily report and marks last_report_day",
		count_daily() == 0 and st_an0.last_report_day == today)
	-- anomaly: Auto-Direct dropped > 0 triggers send
	jsonm.save(drd .. "/autodirect_state.json", { last_summary = { ts = t - 3600, kept = 40, dropped = 2, added = 0, new_probed = 0, suspects = 0, failed = 0, convicted = 0, deferred = 0, error = "" } })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	clear_sent()
	trm.check_alerts(t)
	local st_an1 = load_j(drd .. "/alert_state.json", {})
	check("traffic.check_alerts anomaly_only sends daily report on Auto-Direct drop",
		count_daily() == 1 and st_an1.last_report_day == today)
end)

with_tmpdir(function(drd)
	local t = mk_ts(2026, 7, 15, 9, 0, 0)
	local yday = os.date("%Y-%m-%d", t - 86400)
	local today = os.date("%Y-%m-%d", t)
	local ds = mk_ts(2026, 7, 14, 0, 0, 0)
	local prev1 = os.date("%Y-%m-%d", t - 2 * 86400)
	local prev2 = os.date("%Y-%m-%d", t - 3 * 86400)
	local sent_log = {}
	local function spy(ev, title, body)
		sent_log[#sent_log + 1] = { ev = ev, title = title, body = body }
		return 1
	end
	local function clear_sent() for i = #sent_log, 1, -1 do sent_log[i] = nil end end
	local function count_daily()
		local n = 0
		for _, e in ipairs(sent_log) do if e.ev == "daily_report" then n = n + 1 end end
		return n
	end
	jsonm.save(drd .. "/names.json", { ["aa:bb:cc:dd:ee:50"] = "Laptop" })
	jsonm.save(drd .. "/known_devices.json", {})
	jsonm.save(drd .. "/pending.json", {})
	write_all(drd .. "/block-audit.log", "")
	write_all(drd .. "/login.log", "")
	jsonm.save(drd .. "/autodirect_state.json", { members = {}, rejected = {}, updated = 0 })
	jsonm.save(drd .. "/appstats.json", { pdays = {}, proxy = { GroupOld = 12345 }, node = { NodeOld = 67890 } })
	jsonm.save(drd .. "/alert_cfg.json", { report_hour = 0, report_top = 3 })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	jsonm.save(drd .. "/traffic_history.json", {
		days = {
			[yday] = { du = 1000, dd = 2000, pu = 3000, pd = 4000, wrx = 5000, wtx = 6000,
				dev = { ["192.168.1.50"] = { 100, 200, 300, 400 } } },
			[prev1] = { du = 10000, dd = 10000, pu = 10000, pd = 10000, dev = {} },
			[prev2] = { du = 10000, dd = 10000, pu = 10000, pd = 10000, dev = {} },
		},
		hours = {},
	})
	trm.setup(make_mock_deps(drd, {
		HIST_TMP = drd .. "/hist_tmp_absent.json",
		HIST_FILE = drd .. "/traffic_history.json",
		ALERT_CFG = drd .. "/alert_cfg.json",
		ALERT_STATE = drd .. "/alert_state.json",
		DNSHITS_FILE = drd .. "/dnshits.json",
		DNSHITS_TMP_FILE = drd .. "/dnshits_tmp.json",
		AUTODIRECT_STATE = drd .. "/autodirect_state.json",
		now_fn = function() return t end,
		collect_devices_lite = function() return { { ip = "192.168.1.50", mac = "aa:bb:cc:dd:ee:50", host = "Laptop" } } end,
		notify_event = spy,
	}))
	local h1_title, h1_body, h1_meta = trm.build_daily_report(yday, 3, { report_format = "compact", report_sections = {
		traffic = false, top_clients = false, autodirect = false, security = false, dns_block = false,
		proxy_ledger = true, apps = false, health = false } })
	check("H1 report_proxy_stats returns empty when pdays[day] missing instead of lifetime totals",
		h1_title ~= nil and h1_body:find("GroupOld", 1, true) == nil and h1_body:find("NodeOld", 1, true) == nil
		and h1_body:find("代理账本: 暂无记录", 1, true) ~= nil
		and h1_meta and h1_meta.proxy_ledger and #h1_meta.proxy_ledger.groups == 0 and #h1_meta.proxy_ledger.nodes == 0)
	jsonm.save(drd .. "/known_devices.json", {
		["aa:bb:cc:dd:ee:01"] = { first = ds + 100, host = "known-a" },
		["aa:bb:cc:dd:ee:02"] = { first = ds + 200, assumed = true, host = "assumed" },
		["aa:bb:cc:dd:ee:03"] = { first = ds + 300, host = "dup-known" },
	})
	jsonm.save(drd .. "/pending.json", {
		["aa:bb:cc:dd:ee:03"] = { first = ds + 400, ip = "192.168.1.3" },
		["aa:bb:cc:dd:ee:04"] = { first = ds + 500, ip = "192.168.1.4" },
	})
	local m2_title, m2_body, m2_meta = trm.build_daily_report(yday, 3, { report_format = "compact", report_sections = {
		traffic = false, top_clients = false, autodirect = false, security = true, dns_block = false,
		proxy_ledger = false, apps = false, health = false } })
	check("M2 report_security_stats dedupes MAC across known/pending and skips assumed devices",
		m2_meta and m2_meta.security and m2_meta.security.new_devices == 3
		and m2_body:find("新设备 3", 1, true) ~= nil)
	jsonm.save(drd .. "/known_devices.json", {})
	jsonm.save(drd .. "/pending.json", {})
	local function set_anomaly_cfg()
		trm.alertcfgset(0, 3, 80, 200, "1", 30, "1", 1, 30, jsonc.stringify({
			report_days = { 1, 2, 3, 4, 5, 6, 7 }, report_mode = "anomaly_only", report_format = "compact",
			report_sections = { traffic = true, top_clients = false, autodirect = false, security = false,
				dns_block = false, proxy_ledger = false, apps = false, health = false },
		}))
	end
	set_anomaly_cfg()
	jsonm.save(drd .. "/autodirect_state.json", { last_summary = { ts = ds - 7 * 86400, kept = 40, dropped = 2, added = 0,
		new_probed = 0, suspects = 0, failed = 0, convicted = 0, deferred = 0, error = "" } })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01", last_oom = "old oom" })
	clear_sent()
	trm.check_alerts(t)
	local st_h2a = load_j(drd .. "/alert_state.json", {})
	check("H2 stale Auto-Direct summary and sticky last_oom without last_oom_at do not trigger anomaly_only",
		count_daily() == 0 and st_h2a.last_report_day == today)
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01", last_oom = "old oom", last_oom_at = ds + 1000 })
	clear_sent()
	trm.check_alerts(t)
	local st_h2b = load_j(drd .. "/alert_state.json", {})
	check("H2 fresh last_oom_at triggers anomaly_only daily report",
		count_daily() == 1 and st_h2b.last_report_day == today)
	jsonm.save(drd .. "/autodirect_state.json", { last_summary = { ts = ds + 3600, kept = 40, dropped = 1, added = 0,
		new_probed = 0, suspects = 0, failed = 0, convicted = 0, deferred = 0, error = "" } })
	jsonm.save(drd .. "/alert_state.json", { last_report_day = "2000-01-01" })
	clear_sent()
	trm.check_alerts(t)
	local st_h2c = load_j(drd .. "/alert_state.json", {})
	check("H2 fresh Auto-Direct summary within window triggers anomaly_only daily report",
		count_daily() == 1 and st_h2c.last_report_day == today)
	trm.alertcfgset(0, 3, 80, 200, "1", 30, "1", 1, 30, jsonc.stringify({ report_days = { 0, 1, 7 }, report_mode = "always" }))
	local acd = trm.alertcfgget().config.report_days
	check("norm_report_days maps day 0 to Sunday (7)", acd and #acd == 2 and acd[1] == 1 and acd[2] == 7)
end)

with_tmpdir(function(drd)
	local t = mk_ts(2026, 7, 15, 9, 0, 0)
	local today = os.date("%Y-%m-%d", t)
	local sent = 0
	jsonm.save(drd .. "/traffic_history.json", { days = {
		[today] = { du = 500, dd = 1500, pu = 0, pd = 0, wrx = 1500, wtx = 500,
			dev = { ["192.168.1.21"] = { 500, 1500, 0, 0 } } },
	}, hours = {} })
	jsonm.save(drd .. "/alert_cfg.json", { report_hour = 0, report_top = 3 })
	jsonm.save(drd .. "/alert_state.json", {})
	jsonm.save(drd .. "/names.json", { ["aa:bb:cc:dd:ee:01"] = "TodayHost" })
	jsonm.save(drd .. "/known_devices.json", {})
	jsonm.save(drd .. "/pending.json", {})
	trm.setup(make_mock_deps(drd, {
		HIST_TMP = drd .. "/hist_tmp_absent.json",
		HIST_FILE = drd .. "/traffic_history.json",
		ALERT_CFG = drd .. "/alert_cfg.json",
		ALERT_STATE = drd .. "/alert_state.json",
		now_fn = function() return t end,
		collect_devices_lite = function() return { { ip = "192.168.1.21", mac = "aa:bb:cc:dd:ee:01", host = "" } } end,
		notify_event = function() sent = sent + 1; return 1 end,
	}))
	local pv_fb = trm.dailyreportpreview()
	check("traffic.dailyreportpreview falls back to today without sending",
		pv_fb and pv_fb.success and pv_fb.day == today and pv_fb.preview == true
		and pv_fb.title:find("今日实时预览", 1, true) ~= nil
		and pv_fb.body:find("TodayHost", 1, true) ~= nil
		and sent == 0)
end)

with_tmpdir(function(dir)
	local ad_src = read_all("./root/usr/sbin/zora-autodirect") or ""
	check("zora-autodirect persists last_summary and dispatches autodirect_change/autodirect_patrol",
		ad_src:find("last_summary", 1, true) ~= nil
		and ad_src:find("autodirect_change", 1, true) ~= nil
		and ad_src:find("autodirect_patrol", 1, true) ~= nil
		and ad_src:find("persist_summary", 1, true) ~= nil
		and ad_src:find("guard_or_abort", 1, true) ~= nil
		and ad_src:find("restore FAILED", 1, true) ~= nil
		and ad_src:find("SUM_KEPT=$kept", 1, true) ~= nil)
	check("zora-autodirect includes configurable groups, main source discovery, null-safe selection snapshot, legacy exclude migration & result tracking",
		ad_src:find("SOURCE_GROUP", 1, true) ~= nil
		and ad_src:find("TARGET_GROUP", 1, true) ~= nil
		and ad_src:find("snapshot_selections", 1, true) ~= nil
		and ad_src:find("group_exists", 1, true) ~= nil
		and ad_src:find('select(.kind=="main")', 1, true) ~= nil
		and ad_src:find("listener_secret_source", 1, true) ~= nil
		and ad_src:find("migrate_exclusions", 1, true) ~= nil
		and ad_src:find("LEGACY_EXCLUDE_SEED", 1, true) ~= nil
		and ad_src:find("record_result", 1, true) ~= nil
		and ad_src:find("consecutive_failures", 1, true) ~= nil
		and ad_src:find("RESULT_RECORDED", 1, true) ~= nil)
	local dry_arm = ad_src:match("dry%)%s*(.-);;") or ""
	check("zora-autodirect dry mode stays read-only and does not invoke migrate_exclusions",
		dry_arm ~= "" and dry_arm:find("migrate_exclusions", 1, true) == nil and dry_arm:find("load_cfg ro", 1, true) ~= nil)
	local sh_rc = os.execute("sh -n ./root/usr/sbin/zora-autodirect >/dev/null 2>&1")
	check("zora-autodirect passes POSIX sh -n syntax check", sh_rc == 0 or sh_rc == true)
	local jq_rc = os.execute("command -v jq >/dev/null 2>&1")
	if jq_rc == 0 or jq_rc == true then
		local jq_expr = ad_src:match("jq %-r %-%-slurpfile nd \"[^\"]+\" '([^']+)'")
		check("zora-autodirect snapshot_selections jq filter extracted", jq_expr ~= nil and jq_expr ~= "")
		if jq_expr then
			local nf, gf, ff, of = dir .. "/nodes.json", dir .. "/groups.json", dir .. "/snap.jq", dir .. "/snap.out"
			write_all(nf, '{"nodes":[{"id":"n1","name":"NodeA"},{"id":"n2","name":"NodeB"},{"id":null,"name":"BadNull"}]}')
			write_all(gf, '['
				.. '{"id":"g-null","name":"NullSel","policy":{"kind":"selector"},"selection":{"tcp_member_id":null,"udp_member_id":null}},'
				.. '{"id":"g-node","name":"NodeSel","policy":{"kind":"selector"},"selection":{"tcp_member_id":"n1","udp_member_id":"n2"}},'
				.. '{"id":"g-auto","name":"AutoPool","policy":{"kind":"min_moving_avg"},"selection":{"tcp_member_id":"n1","udp_member_id":"n2"}},'
				.. '{"id":"g-nest","name":"NestedSel","policy":{"kind":"selector"},"selection":{"tcp_member_id":"g-auto","udp_member_id":"unknown-9"}}'
				.. ']')
			write_all(ff, jq_expr)
			local run_rc = os.execute("jq -r --slurpfile nd " .. nf .. " -f " .. ff .. " " .. gf .. " > " .. of .. " 2>/dev/null")
			local out_txt = read_all(of) or ""
			local expected = table.concat({
				"AutoPool\t-\t-",
				"NestedSel\tAutoPool\tunknown-9",
				"NodeSel\tNodeA\tNodeB",
				"NullSel\t-\t-",
			}, "\n") .. "\n"
			check("snapshot_selections jq filter handles null member_ids, node IDs, nested group IDs & non-selector groups",
				(run_rc == 0 or run_rc == true) and out_txt == expected)
		end
	end
	local cl = core_list()
	check("zora.core list exposes notifychannelset, dailyreportpreview and alertcfgset report_opts",
		cl and cl.notifychannelset and cl.dailyreportpreview and cl.alertcfgset
		and cl.alertcfgset.report_opts ~= nil)
	check("zora.core notify events include autodirect_change and autodirect_patrol",
		H.core_src:find('"autodirect_change"', 1, true) ~= nil and H.core_src:find('"autodirect_patrol"', 1, true) ~= nil)
	check("ACL parity grants dailyreportpreview read and notifychannelset write",
		acl_has("read", "dailyreportpreview") and acl_has("write", "notifychannelset"))
end)

-- ---------- 25.8 Curfew Policy Granularity (wan_only / infra_only / full_isolate) & nftables render_rules ----------
with_tmpdir(function(dir)
	-- Policy normalization & strictest-wins merge
	local p_def = devm.norm_policy(nil, "wan_only")
	check("devm.norm_policy defaults to wan_only + reject + local services enabled",
		p_def.scope == "wan_only" and p_def.action == "reject" and p_def.allow_dhcp and p_def.allow_dns and p_def.allow_ping and p_def.allow_lan_fwd and p_def.allow_local_ports == "")

	local p_inf = devm.norm_policy('{"scope":"infra_only","action":"drop","allow_dhcp":true,"allow_dns":true,"allow_ping":true,"allow_local_ports":"8123, 1443, 8123, bad, 70000, 0"}', "wan_only")
	check("devm.norm_policy parses JSON infra_only and deduplicates/sorts valid local ports",
		p_inf.scope == "infra_only" and p_inf.action == "drop" and p_inf.allow_dhcp and p_inf.allow_dns and p_inf.allow_ping and p_inf.allow_local_ports == "1443,8123")

	local p_iso = devm.norm_policy({ scope = "full_isolate", allow_dhcp = true, allow_dns = true, allow_local_ports = "80" }, "wan_only")
	check("devm.norm_policy forces all allows off in full_isolate",
		p_iso.scope == "full_isolate" and p_iso.action == "drop" and not p_iso.allow_dhcp and not p_iso.allow_dns and not p_iso.allow_lan_fwd and p_iso.allow_local_ports == "")

	local pm1 = devm.merge_policy(p_def, p_inf)
	check("devm.merge_policy(wan_only, infra_only) converges to stricter infra_only + drop + infra ports",
		pm1.scope == "infra_only" and pm1.action == "drop" and pm1.allow_local_ports == "1443,8123")

	local p_inf2 = devm.norm_policy({ scope = "infra_only", action = "reject", allow_dns = false, allow_local_ports = "8123,9000" }, "wan_only")
	local pm2 = devm.merge_policy(p_inf, p_inf2)
	check("devm.merge_policy intersects ports and ANDs flags across two infra_only policies",
		pm2.scope == "infra_only" and pm2.action == "drop" and not pm2.allow_dns and pm2.allow_local_ports == "8123")

	local pm3 = devm.merge_policy(p_inf, p_iso)
	check("devm.merge_policy upgrades to full_isolate when combined with full_isolate",
		pm3.scope == "full_isolate" and not pm3.allow_dhcp)

	-- render_rules output across all 3 scopes
	local rr_s = extract_core_slice(H.core_src, "function render_rules(state)", "\nlocal function probe_online()")
	check("zora.core render_rules block located for curfew policy harness", rr_s ~= nil)
	if rr_s then
		local rfile = dir .. "/90-zora-block.nft"
		local ld, lerr = compile_harness("zora_render_rules_harness", rr_s .. "\nreturn render_rules\n", {
			RULE_FILE = rfile, devm = devm,
			IDX = { detect_lan_dev = function() return "br-lan" end },
			sorted_keys = function(t) local k = {}; for x in pairs(t) do k[#k + 1] = x end; table.sort(k); return k end,
			load_ports = function() return { rules = {} } end,
			load_ipstate = function() return {} end,
			fs = { mkdirr = function() end },
			nixio = { getpid = function() return 4242 end },
		})
		check("render_rules compiles cleanly under Lua 5.1", ld ~= nil and lerr == nil)
		if ld then
			local rr = ld()
			local okr = rr({
				["aa:bb:cc:dd:ee:01"] = { source = "curfew", policy = p_def },
				["aa:bb:cc:dd:ee:02"] = { source = "curfew", policy = p_inf },
				["aa:bb:cc:dd:ee:03"] = { source = "manual" },
			})
			local txt = read_all(rfile) or ""
			check("render_rules writes wan_only TPROXY unicast reject + oifname != br-lan forward rule",
				okr == true
				and txt:find('ether saddr aa:bb:cc:dd:ee:01 fib daddr type unicast counter reject with icmpx type admin-prohibited comment "zora:aa:bb:cc:dd:ee:01"', 1, true) ~= nil
				and txt:find('ether saddr aa:bb:cc:dd:ee:01 oifname != "br-lan" counter reject with icmpx type admin-prohibited comment "zora:aa:bb:cc:dd:ee:01"', 1, true) ~= nil)
			check("render_rules writes infra_only DHCP/NDP/DNS/Ping/local-port accepts before catch-all drop",
				txt:find('ether saddr aa:bb:cc:dd:ee:02 udp dport { 67, 68 } accept', 1, true) ~= nil
				and txt:find('ether saddr aa:bb:cc:dd:ee:02 fib daddr type { local, broadcast, multicast } meta l4proto { tcp, udp } th dport 53 accept', 1, true) ~= nil
				and txt:find('ether saddr aa:bb:cc:dd:ee:02 fib daddr type local meta l4proto { tcp, udp } th dport { 1443, 8123 } accept', 1, true) ~= nil
				and txt:find('ether saddr aa:bb:cc:dd:ee:02 counter drop comment "zora:aa:bb:cc:dd:ee:02"', 1, true) ~= nil)
			check("render_rules keeps manual security block as full_isolate unconditional drop in both chains",
				txt:find('ether saddr aa:bb:cc:dd:ee:03 counter drop comment "zora:aa:bb:cc:dd:ee:03"', 1, true) ~= nil
				and txt:find('aa:bb:cc:dd:ee:03 oifname', 1, true) == nil)
		end
	end
end)

-- ---------- 26. Phase 1: json.load_cached size cap, IDX thin stubs & apps summary, traffic daemon mode ----------
with_tmpdir(function(dir)
	-- 26a. json.load_cached size cap (CACHE_MAX_BYTES == 512 * 1024)
	check("json.CACHE_MAX_BYTES is 512 KB", jsonm.CACHE_MAX_BYTES == 512 * 1024)

	local sp = dir .. "/small.json"
	jsonm.save(sp, { k = "v1", n = 1 })
	local s1 = jsonm.load_cached(sp, function() return {} end)
	local s2 = jsonm.load_cached(sp, function() return {} end)
	check("json.load_cached caches small (<512KB) file and returns same table ref",
		type(s1) == "table" and s1.k == "v1" and s1.n == 1 and s1 == s2)

	jsonm.save(sp, { k = "v2", n = 2 })
	local s3 = jsonm.load_cached(sp, function() return {} end)
	check("json.load_cached misses after save/replace on small file",
		type(s3) == "table" and s3.k == "v2" and s3.n == 2 and s3 ~= s1)

	-- Grow the SAME path past 512 KB via raw write (without invalidate_cache) to verify eviction + bypass
	local big_pad = string.rep("x", 540 * 1024)
	local bf = io.open(sp, "w")
	bf:write('{"tag":"big","pad":"', big_pad, '"}')
	bf:close()
	local b1 = jsonm.load_cached(sp, function() return {} end)
	local b2 = jsonm.load_cached(sp, function() return {} end)
	check("json.load_cached parses >512KB file accurately without caching and evicts prior entry",
		type(b1) == "table" and b1.tag == "big" and type(b1.pad) == "string" and #b1.pad == #big_pad
		and type(b2) == "table" and b2.tag == "big" and b1 ~= b2 and b1 ~= s3)

	-- Shrink back below 512 KB and verify fresh cache entry is populated cleanly
	jsonm.save(sp, { k = "v3", n = 3 })
	local s4 = jsonm.load_cached(sp, function() return {} end)
	local s5 = jsonm.load_cached(sp, function() return {} end)
	check("json.load_cached resumes caching once file shrinks below 512KB",
		type(s4) == "table" and s4.k == "v3" and s4 ~= s3 and s4 == s5)

	-- 26b. IDX.load_apps_summary, apps.lua applist non-mutation, IDX.build thin stubs, IDX.get_or_build APPIPS isolation
	local apps_p = dir .. "/apps.json"
	local appips_p = dir .. "/app_ips.json"
	local appstat_p = dir .. "/appstats.json"
	local sample_apps = {
		seq = 4, _norm_ver = 1,
		apps = {
			{ id = 1, name = "YouTube", class = "video", curated = true, sigs = {
				{ host = "youtube.com", manual = true },
				{ host = "*.googlevideo.com" },
				{ ip = "142.250.1.1", host = "yt.example.com" },
			} },
			{ id = 2, name = "MyApp", class = "work", curated = false, feed = false, generic = false, sigs = {
				{ host = "myapp", manual = true },
				{ dport = "7777", proto = "udp", manual = true },
			} },
			{ id = 3, name = "Cloudflare", class = "infra", generic = true, sigs = {
				{ host = "cloudflare.com" },
			} },
			{ id = 4, name = "FeedApp", class = "web", feed = true, sigs = {
				{ host = "feedapp.example.net" },
			} },
		},
	}
	jsonm.save(apps_p, sample_apps)
	jsonm.save(appips_p, { YouTube = { "142.250.1.2" } })
	jsonm.save(appstat_p, { day = "2026-12-27", apps = { YouTube = 5000, MyApp = 12000 } })

	local idx_s = extract_core_slice(H.core_src, "IDX.invalidate_apps_cache = function()", "\nfunction IDX.get(apps)")
	check("zora.core IDX cache & build slice located for Phase 1 harness", idx_s ~= nil)
	if idx_s then
		local IDX_env = {
			NORM_VER = 1,
			file_stat_key = function(path)
				if not path or path == "" then return nil end
				local st = nfs.stat(path)
				return st and (tostring(st.ino or 0) .. ":" .. tostring(st.mtime or 0) .. ":" .. tostring(st.size or 0)) or ""
			end,
			normalize_apps = function() end,
		}
		local idx_code = "local load_apps, save_apps\n" .. idx_s .. "\nreturn IDX, load_apps\n"
		local idx_ld, idx_err = compile_harness("zora_phase1_idx_harness", idx_code, {
			IDX = IDX_env, APPS_FILE = apps_p, APPIPS_FILE = appips_p, STATE_DIR = dir,
			load_json_map = jsonm.load, save_json_map = jsonm.save,
			lock_acquire = jsonm.lock, lock_release = jsonm.unlock,
			netm = netm, cidr_match = netm.cidr_match, jsonm = jsonm, fs = nfs, nixio = nixio,
			read_all = read_all,
		})
		check("zora.core Phase 1 IDX harness compiles cleanly", idx_ld ~= nil and idx_err == nil)
		if idx_ld then
			local IDX_p = idx_ld()
			local sum1 = IDX_p.load_apps_summary()
			local sum2 = IDX_p.load_apps_summary()
			local sby = by_key(sum1 and sum1.apps or {}, "name")
			check("IDX.load_apps_summary caches exact summary fields for curated/custom/generic/feed apps",
				sum1 == sum2 and type(sum1.apps) == "table" and #sum1.apps == 4
				and sby.YouTube and sby.YouTube.id == 1 and sby.YouTube.class == "video" and sby.YouTube.curated == true
				and sby.YouTube.custom == false and sby.YouTube.generic == false and sby.YouTube.sigs == 3 and sby.YouTube.manual == 1 and sby.YouTube.bytes == nil
				and sby.MyApp and sby.MyApp.custom == true and sby.MyApp.curated == false and sby.MyApp.sigs == 2 and sby.MyApp.manual == 2
				and sby.Cloudflare and sby.Cloudflare.generic == true and sby.Cloudflare.custom == false and sby.Cloudflare.sigs == 1 and sby.Cloudflare.manual == 0
				and sby.FeedApp and sby.FeedApp.curated == false and sby.FeedApp.custom == false and sby.FeedApp.generic == false and sby.FeedApp.sigs == 1 and sby.FeedApp.manual == 0)

			appsm.setup(make_mock_deps(dir, {
				APPSTAT_FILE = appstat_p,
				load_apps_summary = IDX_p.load_apps_summary,
			}))
			local al1 = appsm.applist()
			check("appsm.applist merges bytes from summary sorted desc without mutating cached summary",
				al1 and al1.success and al1.day == "2026-12-27" and #al1.apps == 4
				and al1.apps[1].name == "MyApp" and al1.apps[1].bytes == 12000
				and al1.apps[2].name == "YouTube" and al1.apps[2].bytes == 5000
				and sby.MyApp.bytes == nil and sby.YouTube.bytes == nil)

			jsonm.save(appstat_p, { day = "2026-12-27", apps = { YouTube = 99000, MyApp = 12000 } })
			local al2 = appsm.applist()
			check("appsm.applist picks up updated appstats without rebuilding or mutating apps summary",
				al2 and al2.apps[1].name == "YouTube" and al2.apps[1].bytes == 99000
				and IDX_p.load_apps_summary() == sum1 and sby.YouTube.bytes == nil)

			-- Thin stubs on IDX.build(apps)
			local ro1 = IDX_p.load_apps_ro()
			local built = IDX_p.build(ro1)
			local st_suf = built.suffix_layers[0]["youtube.com"]
			local st_wc = built.suffix_layers[1]["googlevideo.com"]
			local st_lbl = built.label_manual["myapp"]
			local st_sub = built.substr[1] and built.substr[1].app
			local st_ip = built.ip[1] and built.ip[1].app
			local st_port = built.port[1] and built.port[1].app
			check("IDX.build retains thin app stubs (no .sigs table) across all index layers",
				st_suf and st_suf.name == "YouTube" and st_suf.sigs == nil
				and st_wc and st_wc.name == "YouTube" and st_wc.sigs == nil
				and st_lbl and st_lbl.name == "MyApp" and st_lbl.sigs == nil
				and st_sub and st_sub.name == "YouTube" and st_sub.sigs == nil
				and st_ip and st_ip.name == "YouTube" and st_ip.sigs == nil
				and st_port and st_port.name == "MyApp" and st_port.sigs == nil)

			-- IDX.get_or_build does NOT rebuild when APPIPS_FILE changes, ONLY when APPS_FILE changes
			local ix1 = IDX_p.get_or_build(ro1)
			jsonm.save(appips_p, { YouTube = { "142.250.1.2", "142.250.1.99" }, MyApp = { "203.0.113.5" } })
			local ix2 = IDX_p.get_or_build(ro1)
			check("IDX.get_or_build does NOT rebuild when APPIPS_FILE changes", ix2 == ix1)

			sample_apps.apps[#sample_apps.apps + 1] = { id = 5, name = "ExtraApp", class = "web", sigs = { { host = "extra.example.com" } } }
			jsonm.save(apps_p, sample_apps)
			local ro2 = IDX_p.load_apps_ro()
			local ix3 = IDX_p.get_or_build(ro2)
			check("IDX.get_or_build rebuilds when APPS_FILE changes",
				ix3 ~= ix1 and ix3.suffix_layers[1]["extra.example.com"] and ix3.suffix_layers[1]["extra.example.com"].name == "ExtraApp")

			-- IDX.ensure_index builds index + summary without pinning raw apps.json in IDX._apps_cache
			IDX_p.invalidate_apps_cache()
			local ix_e1 = IDX_p.ensure_index()
			local ix_e2 = IDX_p.get_or_build(IDX_p.CACHED_APPS)
			local ix_e3 = IDX_p.get_or_build(nil)
			check("IDX.ensure_index populates _idx_cache + _apps_summary without retaining _apps_cache",
				ix_e1 ~= nil and ix_e1 == ix_e2 and ix_e1 == ix_e3
				and IDX_p._apps_cache == nil
				and IDX_p._apps_summary ~= nil and #IDX_p._apps_summary.apps == 5)
		end
	end

	-- 26b2. domains.lua _attr_cache O(1) hit, negative cache, and invalidation
	do
		local ddir = dir .. "/dom_attr_cache"
		nfs.mkdirr(ddir)
		local df, ff, dhf = ddir .. "/domains.json", ddir .. "/feeds.json", ddir .. "/dnshits.json"
		local dh_tmp = ddir .. "/dnshits.tmp.json"
		local now_a = mk_ts(2026, 6, 15, 14, 0, 0)
		local hk = tostring(math.floor(now_a / 3600))
		jsonm.save(ddir .. "/features.json", { adblock = true, dns_radar = true })
		jsonm.save(ff, { feeds = { { id = 7, name = "AdListA" } } })
		-- Force >512KB bypass? Even for small file, count explicit load_json_map / load_cached via stub
		jsonm.save(df, { enabled = true, paused_until = 0, names = { ["ads.example.com"] = "7" }, allow = {} })
		jsonm.save(dhf, { updated_at = now_a, last_flush = now_a, dirty = false, recent = {}, hours = { [hk] = { total = 5, d = { ["ads.example.com"] = 3, ["gone.example.com"] = 2 }, c = { ["192.168.1.10"] = 5 } } } })
		jsonm.save(dh_tmp, { updated_at = now_a, last_flush = now_a, dirty = false, recent = {}, hours = { [hk] = { total = 5, d = { ["ads.example.com"] = 3, ["gone.example.com"] = 2 }, c = { ["192.168.1.10"] = 5 } } } })
		local load_cnt = 0
		local orig_lc = jsonm.load_cached
		jsonm.load_cached = function(p, def)
			if p == df then load_cnt = load_cnt + 1 end
			return orig_lc(p, def)
		end
		local ok_ac, err_ac = pcall(function()
			domm.setup(make_mock_deps(ddir, {
				domain_file = df, feeds_file = ff, dnshits_file = dhf, dnshits_tmp_file = dh_tmp,
				meta_file = ddir .. "/domains.meta.json", hosts = ddir .. "/d.hosts", servers_file = ddir .. "/d.servers",
				hits_cache = ddir .. "/hits.cache.json", dnshits_cursor = ddir .. "/cursor.json",
				live_hosts_dir = "", serversfile_ok = true, upstream = "127.0.0.1#5399",
				now_fn = function() return now_a end,
				exec = function(cmd) if cmd:find("logqueries", 1, true) then return "1" end; return "" end,
			}))
			domm.load_meta(now_a)
			load_cnt = 0
			local h1 = domm.hits(20, "24h", { skip_collect = true })
			local c1 = load_cnt
			local h2 = domm.hits(20, "24h", { skip_collect = true })
			local c2 = load_cnt
			local td1 = by_key(h1 and h1.top_domains or {}, "domain")
			local td2 = by_key(h2 and h2.top_domains or {}, "domain")
			check("domains.hits caches both positive and negative attributions without reloading domains.json",
				c1 == 1 and c2 == 1
				and td1["ads.example.com"] and td1["ads.example.com"].blocked_by == "AdListA"
				and td1["gone.example.com"] and td1["gone.example.com"].source == "removed"
				and td2["ads.example.com"] and td2["ads.example.com"].blocked_by == "AdListA"
				and td2["gone.example.com"] and td2["gone.example.com"].source == "removed")
			-- Mutate feeds.json -> stat key mismatch invalidates _attr_cache automatically
			jsonm.save(ff, { feeds = { { id = 7, name = "AdListRenamed" } } })
			local h3 = domm.hits(20, "24h", { skip_collect = true })
			local td3 = by_key(h3 and h3.top_domains or {}, "domain")
			check("domains.hits invalidates _attr_cache when feeds.json changes",
				load_cnt == 2 and td3["ads.example.com"] and td3["ads.example.com"].blocked_by == "AdListRenamed")
		end)
		jsonm.load_cached = orig_lc
		if not ok_ac then check("domains.lua _attr_cache test ran without error: " .. tostring(err_ac), false) end
	end

	-- 26c. traffic.poll / flush / trafficreset parity under _G.ZORA_DAEMON = true vs legacy mode
	local function run_traffic_scenario(daemon_mode, tag)
		local sdir = dir .. "/tr_" .. tag
		nfs.mkdirr(sdir)
		local empty_ct = sdir .. "/empty_ct"
		local f = io.open(empty_ct, "w"); f:close()
		local t0 = mk_ts(2026, 6, 15, 14, 0, 0)
		local hkey = os.date("%Y-%m-%d %H", t0)
		local dkey = os.date("%Y-%m-%d", t0)
		jsonm.save(sdir .. "/zora-lan.json", { ts = t0, ip = "192.168.1.1", prefix = "192.168.1." })
		jsonm.save(sdir .. "/limits.json", { rules = {} })

		local prev_daemon = rawget(_G, "ZORA_DAEMON")
		rawset(_G, "ZORA_DAEMON", daemon_mode and true or nil)
		local ok_s, res = pcall(function()
			trm.setup(make_mock_deps(sdir, {
				lan_prefix = function() return "192.168.1." end,
				NF_CONNTRACK = empty_ct,
				wan_bytes_fn = function(ts) return (ts - t0) * 1000, (ts - t0) * 500 end,
				now_fn = function() return t0 + 14 end,
			}))
			local function mk_honk(d_up, d_dn, p_up, p_dn)
				return {
					tcp = {
						{ id = "h-dir-1", src = "192.168.1.50:50001", outbound = "direct", upload_bytes = d_up, download_bytes = d_dn },
						{ id = "h-prx-1", src = "192.168.1.50:50002", outbound = "Proxy", upload_bytes = p_up, download_bytes = p_dn },
					},
					udp = {},
				}
			end
			-- Poll 1 (t0): cold baseline + enters 8s warmup
			trm.poll(t0, mk_honk(1000, 2000, 3000, 4000))
			-- Poll 2 (t0+10): past warmup, accounts delta (+1000 du, +4000 dd, +2000 pu, +8000 pd)
			trm.poll(t0 + 10, mk_honk(2000, 6000, 5000, 12000))
			-- Poll 3 (t0+12): +500 du, +1500 dd, +1000 pu, +3000 pd
			trm.poll(t0 + 12, mk_honk(2500, 7500, 6000, 15000))
			-- Poll 4 (t0+14): +250 du, +750 dd, +500 pu, +1500 pd (inside 5s deferred hist & live write window in daemon mode)
			trm.poll(t0 + 14, mk_honk(2750, 8250, 6500, 16500))

			local live_disk_throttled = jsonm.load(sdir .. "/zora-traffic-live.json", function() return {} end)
			local series_before_flush = trm.series({ span = "1h" })
			local tl_before_flush = trm.trafficlive("today")
			local ram_ring = (type(tl_before_flush) == "table" and type(tl_before_flush.live_ring) == "table") and tl_before_flush.live_ring or {}
			if daemon_mode then
				trm.shutdown_flush(t0 + 14)
			end
			local live_before_flush = jsonm.load(sdir .. "/zora-traffic-live.json", function() return {} end)

			-- Flush at t0+70 (>50s flush window) so HIST_FILE + HIST_TMP + MINS_TMP are committed
			trm.flush(t0 + 70)
			local hist_disk = jsonm.load(sdir .. "/traffic_history.json", function() return {} end)
			local mins_disk = jsonm.load(sdir .. "/zora-traffic-mins.json", function() return {} end)

			-- Reset and verify cleanup of both disk files and daemon in-memory caches
			local r_reset = trm.trafficreset()
			local hist_after_reset = jsonm.load(sdir .. "/traffic_history.json", function() return {} end)
			local tl_after_reset = trm.trafficlive("today")

			return {
				ram_ring_n = #ram_ring,
				ram_ring_last = ram_ring[#ram_ring],
				disk_throttled_ring_n = type(live_disk_throttled.ring) == "table" and #live_disk_throttled.ring or 0,
				ring_n = type(live_before_flush.ring) == "table" and #live_before_flush.ring or 0,
				ring_last = type(live_before_flush.ring) == "table" and live_before_flush.ring[#live_before_flush.ring] or nil,
				bps50 = live_before_flush.bps and live_before_flush.bps["192.168.1.50"] or nil,
				ser_tot = series_before_flush and series_before_flush.totals or nil,
				tl_sum = tl_before_flush and tl_before_flush.summary or nil,
				hb = hist_disk.hours and hist_disk.hours[hkey] or nil,
				db = hist_disk.days and hist_disk.days[dkey] or nil,
				mins_n = type(mins_disk.pts) == "table" and #mins_disk.pts or 0,
				reset_ok = r_reset and r_reset.success == true,
				reset_empty_disk = next(hist_after_reset.hours or {}) == nil and next(hist_after_reset.days or {}) == nil,
				reset_live_gone = nfs.stat(sdir .. "/zora-traffic-live.json") == nil and nfs.stat(sdir .. "/zora-traffic-honk.json") == nil,
				reset_tl_zero = tl_after_reset and tl_after_reset.summary and tl_after_reset.summary.total_bytes == 0,
			}
		end)
		rawset(_G, "ZORA_DAEMON", prev_daemon)
		assert(ok_s, tostring(res))
		return res
	end

	local tr_leg = run_traffic_scenario(false, "legacy")
	local tr_dae = run_traffic_scenario(true, "daemon")
	check("_G.ZORA_DAEMON cleanly restored to nil after daemon mode test", rawget(_G, "ZORA_DAEMON") == nil)
	check("traffic.poll in ZORA_DAEMON=true serves fresh ring from RAM while throttling live tmpfs writes, and matches legacy after shutdown_flush",
		tr_dae.ram_ring_n == 3 and tr_dae.ram_ring_last and tr_leg.ring_last
		and tr_dae.ram_ring_last.dd == tr_leg.ring_last.dd and tr_dae.ram_ring_last.pd == tr_leg.ring_last.pd
		and tr_dae.disk_throttled_ring_n < 3
		and tr_dae.ring_n == tr_leg.ring_n and tr_dae.ring_n == 3
		and tr_dae.ring_last and tr_leg.ring_last
		and tr_dae.ring_last.dd == tr_leg.ring_last.dd and tr_dae.ring_last.du == tr_leg.ring_last.du
		and tr_dae.ring_last.pd == tr_leg.ring_last.pd and tr_dae.ring_last.pu == tr_leg.ring_last.pu
		and tr_dae.bps50 and tr_leg.bps50 and tr_dae.bps50.dd == tr_leg.bps50.dd and tr_dae.bps50.pd == tr_leg.bps50.pd
		and tr_dae.ser_tot and tr_leg.ser_tot
		and tr_dae.ser_tot.dd == 6250 and tr_dae.ser_tot.du == 1750 and tr_dae.ser_tot.pd == 12500 and tr_dae.ser_tot.pu == 3500
		and tr_dae.ser_tot.dd == tr_leg.ser_tot.dd and tr_dae.ser_tot.pd == tr_leg.ser_tot.pd
		and tr_dae.tl_sum and tr_leg.tl_sum
		and tr_dae.tl_sum.direct_dn == tr_leg.tl_sum.direct_dn and tr_dae.tl_sum.proxy_dn == tr_leg.tl_sum.proxy_dn
		and tr_dae.tl_sum.total_bytes == tr_leg.tl_sum.total_bytes and tr_dae.tl_sum.total_bytes == 24000)
	check("traffic.flush in ZORA_DAEMON=true persists identical hist/dev/wan/mins totals to disk",
		tr_dae.hb and tr_leg.hb and tr_dae.db and tr_leg.db
		and tr_dae.hb.dd == 6250 and tr_dae.hb.du == 1750 and tr_dae.hb.pd == 12500 and tr_dae.hb.pu == 3500
		and tr_dae.hb.dd == tr_leg.hb.dd and tr_dae.hb.du == tr_leg.hb.du and tr_dae.hb.pd == tr_leg.hb.pd and tr_dae.hb.pu == tr_leg.hb.pu
		and tr_dae.hb.wrx == tr_leg.hb.wrx and tr_dae.hb.wtx == tr_leg.hb.wtx
		and tr_dae.db.dev["192.168.1.50"] and tr_leg.db.dev["192.168.1.50"]
		and tr_dae.db.dev["192.168.1.50"].pd == tr_leg.db.dev["192.168.1.50"].pd
		and tr_dae.mins_n == tr_leg.mins_n and tr_dae.mins_n >= 1)
	check("traffic.trafficreset in ZORA_DAEMON=true clears disk files and in-memory daemon caches",
		tr_dae.reset_ok and tr_dae.reset_empty_disk and tr_dae.reset_live_gone and tr_dae.reset_tl_zero
		and tr_leg.reset_ok and tr_leg.reset_empty_disk and tr_leg.reset_live_gone and tr_leg.reset_tl_zero)
end)

-- ---------- 27. WAN Pulse Persistence, Hourly Rollup, and Storage Policy ----------
with_tmpdir(function(dir)
	-- 27a. wan_pulse_days default (7) and clamping (1..90)
	local p_def = jsonm.clamp_storage_policy({})
	local p_lo  = jsonm.clamp_storage_policy({ wan_pulse_days = 0 })
	local p_hi  = jsonm.clamp_storage_policy({ wan_pulse_days = 365 })
	local p_mid = jsonm.clamp_storage_policy({ wan_pulse_days = 14 })
	check("storage_policy defaults wan_pulse_days=7 and clamps to [1, 90]",
		p_def.wan_pulse_days == 7 and p_lo.wan_pulse_days == 1
		and p_hi.wan_pulse_days == 90 and p_mid.wan_pulse_days == 14)

	-- 27b. wanpulse_sample hourly rollup, 900s dirty-gated checkpoint, cold-boot restore, pruning & storage integration
	local sd, st = dir .. "/wp_state", dir .. "/wp_tmp"
	nfs.mkdirr(sd); nfs.mkdirr(st)
	local wp_tmp = st .. "/zora-wan-pulse.json"
	local wp_persist = sd .. "/wan_pulse.json"
	local wp_target = st .. "/zora-wan-target.json"
	local cur_ping, cur_dns, cur_prx, cur_ip = "time=10.0 ms", 8.0, 42.0, "203.0.113.10"
	local cur_now = mk_ts(2026, 6, 15, 10, 0, 0)
	local function mock_exec(cmd)
		if cmd:find("network%.interface%.wan'", 1, false) then
			return jsonc.stringify({
				up = true, uptime = 3600, l3_device = "pppoe-wan",
				["ipv4-address"] = { { address = cur_ip } },
				route = { { target = "0.0.0.0", mask = 0, nexthop = "203.0.113.1" } },
			})
		elseif cmd:find("network%.interface%.wan6'", 1, false) then
			return "{}"
		elseif cmd:find("^ping ") then
			return cur_ping or ""
		elseif cmd:find("^tc %-s class") then
			return ""
		end
		return ""
	end

	with_sys({ exec = mock_exec }, function()
		modm.setup(make_mock_deps(sd, {
			TMP_DIR = st,
			WAN_PULSE_FILE = wp_tmp,
			WAN_PULSE_PERSIST = wp_persist,
			WAN_TARGET_FILE = wp_target,
			HONK_CONFIG = sd .. "/no_honk.dae",
			RESOLV_AUTO = sd .. "/no_resolv.auto",
			RESOLV_CONF = sd .. "/no_resolv.conf",
			exec = mock_exec,
			now_fn = function() return cur_now end,
			probe_dns_ms = function() return cur_dns end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				probe_proxy_latency = function() return cur_prx, "HK-01" end,
			},
		}))

		-- Seed a 10-day-old bucket (pruned under 7d default) and a 2-day-old bucket (kept under 7d, pruned under 1d)
		local t0 = mk_ts(2026, 6, 15, 10, 5, 0)
		local old_h_ts = math.floor((t0 - 10 * 86400) / 3600) * 3600
		local kept_h_ts = math.floor((t0 - 2 * 86400) / 3600) * 3600
		jsonm.save(wp_persist, {
			ts = kept_h_ts, wan_ip = "203.0.113.9", wan_ip6 = "", last_flush = t0 - 100, dirty = false,
			samples = { { ts = kept_h_ts, cn_ms = 12.0, cn_loss = 0, dns_ms = 6.0, proxy_ms = 30.0 } },
			hourly = {
				{ h = os.date("%Y-%m-%d %H", old_h_ts), ts = old_h_ts, n = 4, cn_sum = 80, cn_n = 4, cn_max = 25, dns_sum = 20, dns_n = 4, proxy_sum = 160, proxy_n = 4, loss = 0, drops = 0 },
				{ h = os.date("%Y-%m-%d %H", kept_h_ts), ts = kept_h_ts, n = 2, cn_sum = 24, cn_n = 2, cn_max = 14, dns_sum = 12, dns_n = 2, proxy_sum = 60, proxy_n = 2, loss = 0, drops = 0 },
			},
			ip_changes = {
				{ ts = old_h_ts, kind = "ipv4", old_ip = "203.0.113.1", new_ip = "203.0.113.2" },
				{ ts = kept_h_ts, kind = "ipv4", old_ip = "203.0.113.2", new_ip = "203.0.113.9" },
			},
		})

		-- Cold-boot read (tmpfs missing) restores persist doc cleanly
		local wp_boot = modm.wanpulse()
		check("wanpulse cold-boot restores samples, hourly, and ip_changes from persist file when tmpfs missing",
			wp_boot.success == true and #wp_boot.samples == 1 and #wp_boot.hourly == 2
			and wp_boot.persisted_hours == 2 and wp_boot.retention_days == 7
			and wp_boot.hourly[2].cn_ms == 12.0 and wp_boot.hourly[2].dns_ms == 6.0
			and wp_boot.hourly[2].proxy_ms == 30.0 and #wp_boot.ip_changes == 2)

		-- Sample 1 at t0 (100s since last_flush < 900s): writes tmpfs only, prunes >7d entries, leaves flash untouched
		local persist_before = read_all(wp_persist)
		cur_now = t0; cur_ping = "time=10.0 ms"; cur_dns = 8.0; cur_prx = 40.0; cur_ip = "203.0.113.10"
		local d1 = modm.wanpulse_sample(t0)
		local persist_after_1 = read_all(wp_persist)
		check("wanpulse_sample within 900s window writes tmpfs only, prunes >7d history, and leaves persist untouched",
			d1.dirty == true and nfs.stat(wp_tmp) ~= nil and persist_after_1 == persist_before
			and #d1.hourly == 2 and d1.hourly[1].ts == kept_h_ts and #d1.ip_changes == 2)

		-- Samples 2 & 3 in the same hour: check avg cn_ms/dns_ms/proxy_ms, cn_max, loss, loss_pct
		cur_now = t0 + 15; cur_ping = "time=20.0 ms"; cur_dns = 12.0; cur_prx = 60.0
		modm.wanpulse_sample(t0 + 15)
		cur_now = t0 + 30; cur_ping = ""; cur_dns = 10.0; cur_prx = 50.0
		modm.wanpulse_sample(t0 + 30)

		local wp_agg = modm.wanpulse()
		local hb = wp_agg.hourly[#wp_agg.hourly]
		check("wanpulse hourly rollup computes avg cn_ms/dns_ms/proxy_ms, cn_max, loss, and loss_pct accurately",
			hb and hb.h == os.date("%Y-%m-%d %H", t0) and hb.n == 3
			and hb.cn_ms == 15.0 and hb.cn_max == 20.0
			and hb.dns_ms == 10.0 and hb.proxy_ms == 50.0
			and hb.loss == 1 and hb.loss_pct == 33.3)

		-- wanpulse_flush before 900s elapsed (non-forced) skips flash write
		local fl_early = modm.wanpulse_flush(t0 + 500, false)
		check("wanpulse_flush skips flash write before 900s interval elapses",
			fl_early.ok == true and fl_early.flushed == false and read_all(wp_persist) == persist_before)

		-- wanpulse_flush after >=900s elapsed commits checkpoint and clears dirty flag
		local fl_due = modm.wanpulse_flush(t0 + 900, false)
		local persisted = load_j(wp_persist)
		check("wanpulse_flush checkpoints to persist after 900s and clears dirty flag",
			fl_due.ok == true and fl_due.flushed == true and persisted.dirty == false
			and persisted.last_flush == t0 + 900 and #persisted.hourly == 2 and persisted.hourly[2].n == 3)

		-- Clean doc does not re-flush
		local fl_clean = modm.wanpulse_flush(t0 + 2000, false)
		check("wanpulse_flush skips flash write when document is clean",
			fl_clean.ok == true and fl_clean.flushed == false)

		-- Sample at t0+1900 (>=900s since last_flush=t0+900) auto-checkpoints to flash
		cur_now = t0 + 1900; cur_ping = "time=14.0 ms"; cur_dns = 9.0; cur_prx = 45.0
		local d_ckpt = modm.wanpulse_sample(t0 + 1900)
		local p_ckpt = load_j(wp_persist)
		check("wanpulse_sample auto-checkpoints to flash once >=900s elapsed since last_flush",
			d_ckpt.dirty == false and d_ckpt.last_flush == t0 + 1900
			and p_ckpt.last_flush == t0 + 1900 and p_ckpt.dirty == false)

		-- Cold-boot restore after tmpfs wipe recovers all checkpointed data
		os.remove(wp_tmp)
		local wp_cold = modm.wanpulse()
		check("wanpulse recovers checkpointed samples and hourly buckets after tmpfs removal",
			wp_cold.success == true and #wp_cold.samples == 5 and wp_cold.persisted_hours == 2)

		-- storagepolicyset updates wan_pulse_days=1, prunes 2d-old bucket/ip_change, and flushes checkpoint
		local gsp = modm.storagepolicyset('{"wan_pulse_days":1}')
		local p_pruned = load_j(wp_persist)
		local ss_wp = by_key(modm.storagestatus().items, "id").wan_pulse
		check("storagepolicyset prunes wan_pulse to new wan_pulse_days and flushes checkpoint",
			gsp.ok == true and gsp.policy.wan_pulse_days == 1
			and #p_pruned.hourly == 1 and p_pruned.hourly[1].h == os.date("%Y-%m-%d %H", t0)
			and #p_pruned.ip_changes == 1 and p_pruned.dirty == false)
		local wp_mins_file = sd .. "/wan_pulse_mins.json"
		local wp_mins_tmp = st .. "/zora-wan-pulse-mins.json"
		local wp_mincur_tmp = st .. "/zora-wan-pulse-mincur.json"
		check("storagestatus exposes wan_pulse flash+tmpfs item with retention_days",
			ss_wp and ss_wp.location == "flash+tmpfs" and ss_wp.flash_bytes > 0 and ss_wp.tmpfs_bytes > 0
			and ss_wp.retention_days == 1 and #ss_wp.files >= 2 and ss_wp.retention:find("1m", 1, true) ~= nil)

		-- storageclean("wan_pulse", "yes") deletes all persist and tmpfs files (including 1m RRD) cleanly
		local sc_wp = modm.storageclean("wan_pulse", "yes")
		local ss_after = by_key(modm.storagestatus().items, "id").wan_pulse
		check("storageclean wan_pulse deletes both persist and tmpfs files including wan_pulse_mins.json",
			sc_wp.ok == true and sc_wp.cleaned == true and sc_wp.freed_bytes > 0
			and nfs.stat(wp_persist) == nil and nfs.stat(wp_tmp) == nil
			and nfs.stat(wp_mins_file) == nil and nfs.stat(wp_mins_tmp) == nil and nfs.stat(wp_mincur_tmp) == nil
			and ss_after and ss_after.bytes == 0)
	end)

	-- 27c. 1-minute compact RRD rollover, cold-boot restore, 900s dirty-gated flush & wanpulseseries
	local sd2, st2 = dir .. "/wp2_state", dir .. "/wp2_tmp"
	nfs.mkdirr(sd2); nfs.mkdirr(st2)
	local wp2_tmp = st2 .. "/zora-wan-pulse.json"
	local wp2_persist = sd2 .. "/wan_pulse.json"
	local wp2_mins_tmp = st2 .. "/zora-wan-pulse-mins.json"
	local wp2_mincur_tmp = st2 .. "/zora-wan-pulse-mincur.json"
	local wp2_mins_file = sd2 .. "/wan_pulse_mins.json"
	local wp2_target = st2 .. "/zora-wan-target.json"
	local p2_ping, p2_dns, p2_prx = "time=12.0 ms", 7.0, 35.0
	local p2_now = mk_ts(2026, 6, 15, 12, 0, 0)
	local fail_mins_save = false
	local function mock_exec2(cmd)
		if cmd:find("network%.interface%.wan'", 1, false) then
			return jsonc.stringify({
				up = true, uptime = 7200, l3_device = "pppoe-wan",
				["ipv4-address"] = { { address = "198.51.100.5" } },
				route = { { target = "0.0.0.0", mask = 0, nexthop = "198.51.100.1" } },
			})
		elseif cmd:find("network%.interface%.wan6'", 1, false) then
			return "{}"
		elseif cmd:find("^ping ") then
			return p2_ping or ""
		end
		return ""
	end

	with_sys({ exec = mock_exec2 }, function()
		modm.setup(make_mock_deps(sd2, {
			TMP_DIR = st2,
			WAN_PULSE_FILE = wp2_tmp,
			WAN_PULSE_PERSIST = wp2_persist,
			WAN_PULSE_MINS_TMP = wp2_mins_tmp,
			WAN_PULSE_MINCUR_TMP = wp2_mincur_tmp,
			WAN_PULSE_MINS_FILE = wp2_mins_file,
			WAN_TARGET_FILE = wp2_target,
			HONK_CONFIG = sd2 .. "/no_honk.dae",
			RESOLV_AUTO = sd2 .. "/no_resolv.auto",
			RESOLV_CONF = sd2 .. "/no_resolv.conf",
			exec = mock_exec2,
			now_fn = function() return p2_now end,
			probe_dns_ms = function() return p2_dns end,
			save_json_map = function(path, tbl)
				if fail_mins_save and path == wp2_mins_file then return false end
				return jsonm.save(path, tbl)
			end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				probe_proxy_latency = function() return p2_prx, "JP-01" end,
			},
		}))

		-- Minute 12:00 (2 samples: 10ms + 30ms -> avg 20.0, max 30.0) and Minute 12:01 (1 loss sample -> cn=-1, loss=1)
		local m0 = mk_ts(2026, 6, 15, 12, 0, 0)
		p2_now = m0; p2_ping = "time=10.0 ms"; p2_dns = 6.0; p2_prx = 30.0
		modm.wanpulse_sample(m0)
		p2_now = m0 + 15; p2_ping = "time=30.0 ms"; p2_dns = 10.0; p2_prx = 50.0
		modm.wanpulse_sample(m0 + 15)
		-- Cross minute boundary to 12:01: rolls over 12:00 into tmpfs mins without flashing (<900s since m0 initial flush)
		local mins_flash_before = read_all(wp2_mins_file)
		p2_now = m0 + 60; p2_ping = ""; p2_dns = 8.0; p2_prx = nil
		modm.wanpulse_sample(m0 + 60)
		local mins_tmp_doc = load_j(wp2_mins_tmp)
		local mins_flash_after = read_all(wp2_mins_file)
		check("wanpulse_sample rolls over minute into compact 7-tuple in tmpfs without premature flash write",
			type(mins_tmp_doc) == "table" and mins_tmp_doc.dirty == true
			and #mins_tmp_doc.pts == 1 and mins_tmp_doc.pts[1][1] == m0
			and mins_tmp_doc.pts[1][2] == 20.0 and mins_tmp_doc.pts[1][3] == 30.0
			and mins_tmp_doc.pts[1][4] == 8.0 and mins_tmp_doc.pts[1][5] == 40.0
			and mins_tmp_doc.pts[1][6] == 0 and mins_tmp_doc.pts[1][7] == 0
			and mins_flash_after == mins_flash_before)

		-- Failed flash write restores dirty=true; subsequent flush at >=900s succeeds and merges active mcur without double-counting
		fail_mins_save = true
		p2_now = m0 + 960
		local fl_fail = modm.wanpulse_flush(p2_now, false)
		fail_mins_save = false
		local fl_ok = modm.wanpulse_flush(p2_now, false)
		local mins_disk = load_j(wp2_mins_file)
		check("wanpulse_flush restores dirty on flash failure and checkpoints 1m RRD with -1 sentinels on retry",
			fl_fail.ok == false and fl_ok.ok == true and fl_ok.flushed == true
			and type(mins_disk) == "table" and mins_disk.dirty == false and mins_disk.last_flush == p2_now
			and #mins_disk.pts == 2 and mins_disk.pts[2][1] == m0 + 60
			and mins_disk.pts[2][2] == -1 and mins_disk.pts[2][3] == -1
			and mins_disk.pts[2][4] == 8.0 and mins_disk.pts[2][5] == -1 and mins_disk.pts[2][6] == 1)

		-- Cold-boot restore of 1m RRD after tmpfs wipe
		os.remove(wp2_mins_tmp); os.remove(wp2_mincur_tmp); os.remove(wp2_tmp)
		local wp2_boot = modm.wanpulse()
		check("wanpulse cold-boot restores persisted_mins, min_ts, max_ts from wan_pulse_mins.json",
			wp2_boot.success == true and wp2_boot.persisted_mins == 2
			and wp2_boot.min_ts == m0 and wp2_boot.max_ts >= m0 + 60)

		-- 27d. wanpulseseries across 15s / 1m / 1h / custom / downsampling / summary / available_days
		local base_now = mk_ts(2026, 6, 15, 14, 0, 0)
		p2_now = base_now
		-- Seed 75 live 15s samples (verifies 120-cap in tmpfs & 60-cap in build_wanpulse),
		-- 120 1m tuples (2h ending at base_now), and 5 days of hourly buckets (120h)
		local seed_samples = {}
		for i = 0, 74 do
			local ts_i = base_now - (74 - i) * 15
			local is_loss = (i == 10 or i == 20 or i == 30)
			seed_samples[#seed_samples + 1] = {
				ts = ts_i,
				cn_ms = is_loss and nil or (10.0 + (i % 10)),
				cn_loss = is_loss and 1 or 0,
				dns_ms = 5.0 + (i % 4),
				proxy_ms = 40.0 + (i % 6),
				drops = (i % 25 == 0) and 2 or 0,
			}
		end
		local seed_hourly = {}
		local h0 = math.floor((base_now - 5 * 86400) / 3600) * 3600
		for i = 0, 119 do
			local hts = h0 + i * 3600
			seed_hourly[#seed_hourly + 1] = {
				h = os.date("%Y-%m-%d %H", hts), ts = hts, n = 20,
				cn_sum = 300 + (i % 5) * 20, cn_n = 20, cn_max = 35.0 + (i % 10),
				dns_sum = 140, dns_n = 20, proxy_sum = 900, proxy_n = 20,
				loss = (i % 10 == 0) and 1 or 0, drops = (i % 20 == 0) and 3 or 0,
			}
		end
		jsonm.save(wp2_tmp, {
			ts = base_now, wan_ip = "198.51.100.5", wan_ip6 = "",
			wan_target = "223.5.5.5", dns_target = "114.114.114.114:53", proxy_target = "JP-01",
			proxy_active = true, last_flush = base_now, dirty = false,
			samples = seed_samples, hourly = seed_hourly, ip_changes = {},
		})
		local seed_mpts = {}
		for i = 0, 119 do
			local mts = base_now - (119 - i) * 60
			local peak = (i == 55) and 188.5 or (15.0 + (i % 10))
			seed_mpts[#seed_mpts + 1] = {
				mts,
				10.0 + (i % 20),
				peak,
				6.0,
				45.0,
				(i % 12 == 0) and 1 or 0,
				(i % 30 == 0) and 2 or 0,
			}
		end
		jsonm.save(wp2_mins_tmp, { v = 1, last_flush = base_now, dirty = false, pts = seed_mpts })
		os.remove(wp2_mincur_tmp)

		-- build_wanpulse keeps snapshot lean (<=60 samples) even when tmpfs holds 75
		local wp_lean = modm.wanpulse()
		check("build_wanpulse trims snapshot samples to 60 while keeping full tmpfs ring",
			#wp_lean.samples == 60 and wp_lean.samples[60].ts == base_now and wp_lean.persisted_mins == 120)

		-- 15m -> 15s resolution
		local s15 = modm.wanpulseseries({ span = "15m" })
		check("wanpulseseries 15m uses 15s resolution with accurate summary and metadata",
			s15.ok == true and s15.resolution == "15s" and s15.step_sec == 15
			and #s15.points == 61 and s15.summary.count == 61
			and s15.summary.cn_min == 10.0 and s15.summary.cn_max == 19.0
			and s15.summary.cn_p95 == 19.0 and s15.summary.loss_cnt == 2
			and s15.summary.loss_pct == 3.3 and s15.summary.drops == 4
			and s15.proxy_active == true and s15.wan_target == "223.5.5.5"
			and #s15.available_days >= 5)

		-- 1h & 24h -> 1m resolution
		local s1h = modm.wanpulseseries({ span = "1h" })
		local s24h = modm.wanpulseseries({ span = "24h" })
		check("wanpulseseries 1h and 24h select 1m resolution",
			s1h.ok == true and s1h.resolution == "1m" and s1h.step_sec == 60 and #s1h.points == 61
			and s24h.ok == true and s24h.resolution == "1m" and #s24h.points == 120
			and s24h.summary.cn_max == 188.5 and s24h.summary.loss_cnt == 10 and s24h.summary.drops == 8)

		-- 7d -> 1h resolution
		local s7d = modm.wanpulseseries({ span = "7d" })
		check("wanpulseseries 7d selects 1h resolution with hourly probe loss_pct",
			s7d.ok == true and s7d.resolution == "1h" and s7d.step_sec == 3600
			and #s7d.points == 120 and s7d.summary.count == 120
			and s7d.summary.loss_cnt == 12 and s7d.summary.loss_pct == 0.5 and s7d.summary.drops == 18)

		-- Custom brush range + downsampling preserving cn_max and summing loss/drops
		local s_ds = modm.wanpulseseries({
			start_ts = base_now - 119 * 60, end_ts = base_now, max_points = 30,
		})
		local ds_peak, ds_loss, ds_drops = 0, 0, 0
		for _, pt in ipairs(s_ds.points) do
			if pt.cn_max and pt.cn_max > ds_peak then ds_peak = pt.cn_max end
			ds_loss = ds_loss + (pt.loss or 0)
			ds_drops = ds_drops + (pt.drops or 0)
		end
		check("wanpulseseries custom brush downsamples <=max_points preserving peak cn_max and loss/drops sums",
			s_ds.ok == true and s_ds.resolution == "1m" and #s_ds.points <= 30 and s_ds.step_sec == 240
			and ds_peak == 188.5 and ds_loss == 10 and ds_drops == 8
			and s_ds.summary.count == 120 and s_ds.summary.cn_max == 188.5
			and s_ds.summary.loss_cnt == 10 and s_ds.summary.drops == 8)

		-- Custom historical 20m brush outside 15s ring falls back to 1m cleanly
		local s_hist = modm.wanpulseseries({ start_ts = base_now - 5400, end_ts = base_now - 4200 })
		check("wanpulseseries custom short range outside 15s live ring falls back to 1m",
			s_hist.ok == true and s_hist.resolution == "1m" and #s_hist.points == 21)

		-- available_days is sorted ascending and unique
		local days_sorted = (#s7d.available_days >= 5)
		for i = 2, #s7d.available_days do
			if s7d.available_days[i] <= s7d.available_days[i - 1] then days_sorted = false; break end
		end
		check("wanpulseseries available_days is sorted unique YYYY-MM-DD across tiers", days_sorted)

		-- storagepolicyset prunes old 1m RRD tuples alongside hourly buckets, and storageclean removes all 5 files
		local old_m_ts = base_now - 3 * 86400
		local mpts_with_old = { { old_m_ts, 11.0, 12.0, 5.0, 30.0, 0, 0 } }
		for _, pt in ipairs(seed_mpts) do mpts_with_old[#mpts_with_old + 1] = pt end
		jsonm.save(wp2_mins_tmp, { v = 1, last_flush = base_now, dirty = false, pts = mpts_with_old })
		local pol_res = modm.storagepolicyset('{"wan_pulse_days":1}')
		local mins_pruned = load_j(wp2_mins_file)
		check("storagepolicyset prunes wan_pulse_mins.json to new wan_pulse_days",
			pol_res.ok == true and type(mins_pruned) == "table" and #mins_pruned.pts == 120
			and mins_pruned.pts[1][1] == seed_mpts[1][1] and mins_pruned.dirty == false)
		local sc2 = modm.storageclean("wan_pulse", "yes")
		check("storageclean wan_pulse removes all 5 flash+tmpfs files including wan_pulse_mins.json",
			sc2.ok == true and sc2.cleaned == true
			and nfs.stat(wp2_persist) == nil and nfs.stat(wp2_mins_file) == nil
			and nfs.stat(wp2_tmp) == nil and nfs.stat(wp2_mins_tmp) == nil and nfs.stat(wp2_mincur_tmp) == nil)

		-- ACL & zora.core RPC schema lockstep for wanpulseseries
		local lt = core_list()
		check("wanpulseseries is registered in zora.core RPC_SCHEMA and both ACL read lists",
			acl_has("read", "wanpulseseries")
			and type(lt) == "table" and type(lt.wanpulseseries) == "table"
			and lt.wanpulseseries.span == "" and lt.wanpulseseries.start_ts == ""
			and lt.wanpulseseries.end_ts == "" and lt.wanpulseseries.max_points == "")
	end)
end)

-- ---------- 28. Directional up_bytes / dn_bytes across zora.apps & zora.devapps ----------
with_tmpdir(function(dir)
	-- 28a. apps.applist() & apps.appstats("today" / "week") with directional maps + legacy fallback
	do
		local now_t = os.time()
		local today, yday = os.date("%Y-%m-%d", now_t), os.date("%Y-%m-%d", now_t - 86400)
		local as_f = dir .. "/appstats.json"
		local apps_db = {
			seq = 2,
			apps = {
				{ id = 1, name = "YouTube", class = "video", sigs = { { proto = "tcp", dport = "", host = "youtube.com", dict = "" } } },
				{ id = 2, name = "CustomUp", class = "other", sigs = { { proto = "tcp", dport = "", host = "upload.example.com", dict = "" } } },
			},
		}
		jsonm.save(as_f, {
			day = today,
			apps = { YouTube = 15000, CustomUp = 5000 },
			apps_up = { YouTube = 3000, CustomUp = 4000 },
			apps_dn = { YouTube = 12000, CustomUp = 1000 },
			dev = {
				["192.168.1.10"] = { YouTube = 10000, CustomUp = 5000 },
				["192.168.1.20"] = { YouTube = 5000 },
			},
			dev_up = {
				["192.168.1.10"] = { YouTube = 2000, CustomUp = 4000 },
				["192.168.1.20"] = { YouTube = 1000 },
			},
			dev_dn = {
				["192.168.1.10"] = { YouTube = 8000, CustomUp = 1000 },
				["192.168.1.20"] = { YouTube = 4000 },
			},
			hist = {
				[yday] = {
					apps = { YouTube = 6000, CustomUp = 2000 },
					apps_up = { YouTube = 1000, CustomUp = 1500 },
					apps_dn = { YouTube = 5000, CustomUp = 500 },
					dev = { ["192.168.1.10"] = { YouTube = 6000, CustomUp = 2000 } },
					dev_up = { ["192.168.1.10"] = { YouTube = 1000, CustomUp = 1500 } },
					dev_dn = { ["192.168.1.10"] = { YouTube = 5000, CustomUp = 500 } },
				},
			},
		})
		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = as_f,
			load_apps = function() return apps_db end,
			save_apps = function(d) apps_db = d; return true end,
		}))

		local al = appsm.applist()
		local al_m = by_key(al.apps, "name")
		check("apps.applist exposes up_bytes and dn_bytes per app",
			al.success == true
			and al_m.YouTube and al_m.YouTube.bytes == 15000 and al_m.YouTube.up_bytes == 3000 and al_m.YouTube.dn_bytes == 12000
			and al_m.CustomUp and al_m.CustomUp.bytes == 5000 and al_m.CustomUp.up_bytes == 4000 and al_m.CustomUp.dn_bytes == 1000)

		-- Also verify load_apps_summary fast path in applist()
		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = as_f,
			load_apps_summary = function()
				return { { id = 1, name = "YouTube", class = "video", sigs = 1, manual = 0 } }
			end,
			load_apps = function() return apps_db end,
			save_apps = function(d) apps_db = d; return true end,
		}))
		local al_s = appsm.applist()
		check("apps.applist summary path exposes up_bytes and dn_bytes",
			al_s.success == true and #al_s.apps == 1
			and al_s.apps[1].bytes == 15000 and al_s.apps[1].up_bytes == 3000 and al_s.apps[1].dn_bytes == 12000)

		-- appstats("today")
		local st_today = appsm.appstats("today")
		local a_t = by_key(st_today.apps, "name")
		local d_t = by_key(st_today.dev, "ip")
		local d10_apps = by_key(d_t["192.168.1.10"] and d_t["192.168.1.10"].apps, "name")
		local pa_yt = by_key(st_today.per_app.YouTube, "ip")
		check("apps.appstats today aggregates up_bytes/dn_bytes on apps, dev, dev.apps and per_app",
			st_today.success == true
			and a_t.YouTube.bytes == 15000 and a_t.YouTube.up_bytes == 3000 and a_t.YouTube.dn_bytes == 12000
			and a_t.CustomUp.bytes == 5000 and a_t.CustomUp.up_bytes == 4000 and a_t.CustomUp.dn_bytes == 1000
			and d_t["192.168.1.10"].bytes == 15000 and d_t["192.168.1.10"].up_bytes == 6000 and d_t["192.168.1.10"].dn_bytes == 9000
			and d10_apps.YouTube.up_bytes == 2000 and d10_apps.YouTube.dn_bytes == 8000
			and d10_apps.CustomUp.up_bytes == 4000 and d10_apps.CustomUp.dn_bytes == 1000
			and pa_yt["192.168.1.10"].up_bytes == 2000 and pa_yt["192.168.1.10"].dn_bytes == 8000
			and pa_yt["192.168.1.20"].up_bytes == 1000 and pa_yt["192.168.1.20"].dn_bytes == 4000)

		-- appstats("week") sums today + hist
		local st_week = appsm.appstats("week")
		local a_w = by_key(st_week.apps, "name")
		local d_w = by_key(st_week.dev, "ip")
		local pa_w_yt = by_key(st_week.per_app.YouTube, "ip")
		check("apps.appstats week aggregates up_bytes/dn_bytes across today and historical buckets",
			a_w.YouTube.bytes == 21000 and a_w.YouTube.up_bytes == 4000 and a_w.YouTube.dn_bytes == 17000
			and a_w.CustomUp.bytes == 7000 and a_w.CustomUp.up_bytes == 5500 and a_w.CustomUp.dn_bytes == 1500
			and d_w["192.168.1.10"].bytes == 23000 and d_w["192.168.1.10"].up_bytes == 8500 and d_w["192.168.1.10"].dn_bytes == 14500
			and pa_w_yt["192.168.1.10"].bytes == 16000 and pa_w_yt["192.168.1.10"].up_bytes == 3000 and pa_w_yt["192.168.1.10"].dn_bytes == 13000)

		-- appdel clears CustomUp from the unified ledger across today and historical days
		local del_r = appsm.appdel(2, "yes")
		local st_after_del = appsm.appstats("week")
		local ad_w = by_key(st_after_del.apps, "name")
		local ad_t = by_key(appsm.appstats("today").apps, "name")
		local ad_d = by_key(st_after_del.dev, "ip")
		local ad_pa = by_key(st_after_del.per_app.YouTube or {}, "ip")
		check("apps.appdel clears app rows from unified ledger across today and historical buckets",
			del_r.success == true
			and ad_w.CustomUp == nil and ad_t.CustomUp == nil
			and ad_w.YouTube and ad_w.YouTube.bytes == 21000 and ad_w.YouTube.up_bytes == 4000 and ad_w.YouTube.dn_bytes == 17000
			and ad_d["192.168.1.10"].bytes == 16000 and ad_d["192.168.1.10"].up_bytes == 3000 and ad_d["192.168.1.10"].dn_bytes == 13000
			and load_j(as_f).v == 2
			and load_j(as_f).days[yday].daily["192.168.1.10"].CustomUp == nil)

		-- seed_presets migrates apps_up/apps_dn/dev_up/dev_dn on alias fold
		local mig_f = dir .. "/appstats_mig.json"
		local mig_db = { seq = 1, apps = { { id = 1, name = "DOUYIN", class = "video", sigs = { { proto = "tcp", dport = "", host = "x.douyin.example", dict = "" } } } } }
		jsonm.save(mig_f, {
			day = today,
			apps = { DOUYIN = 500 }, apps_up = { DOUYIN = 120 }, apps_dn = { DOUYIN = 380 },
			dev = { ["192.168.1.10"] = { DOUYIN = 500 } },
			dev_up = { ["192.168.1.10"] = { DOUYIN = 120 } },
			dev_dn = { ["192.168.1.10"] = { DOUYIN = 380 } },
		})
		os.remove(dir .. "/zora-appstats.json")
		appsm.setup(make_mock_deps(dir, { APPSTAT_FILE = mig_f, load_apps = function() return mig_db end, save_apps = function(d) mig_db = d; return true end }))
		local rn = appsm.seed_presets(mig_db, true)
		local tgt = rn["DOUYIN"]
		local mig_st = load_j(mig_f)
		local mig_row = mig_st and mig_st.days and mig_st.days[today] and mig_st.days[today].daily
			and mig_st.days[today].daily["192.168.1.10"] and mig_st.days[today].daily["192.168.1.10"][tgt]
		check("apps.seed_presets migrates up/dn rows on alias fold in unified ledger",
			tgt ~= nil and mig_st.v == 2 and mig_row
			and mig_row.b == 500 and mig_row.u == 120 and mig_row.d == 380
			and mig_st.days[today].daily["192.168.1.10"].DOUYIN == nil)

		-- Legacy scalar-only appstats.json yields up_bytes==0, dn_bytes==0 with exact bytes
		local leg_f = dir .. "/appstats_legacy.json"
		jsonm.save(leg_f, {
			day = today,
			apps = { YouTube = 9999 },
			dev = { ["192.168.1.50"] = { YouTube = 9999 } },
		})
		if jsonm.invalidate_cache then jsonm.invalidate_cache() end
		os.remove(dir .. "/zora-appstats.json")
		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = leg_f,
			load_apps = function() return { seq = 1, apps = { { id = 1, name = "YouTube", class = "video", sigs = {} } } } end,
		}))
		local al_leg = appsm.applist()
		local st_leg = appsm.appstats("today")
		check("apps.applist and apps.appstats handle legacy scalar-only appstats.json safely",
			al_leg.apps[1].bytes == 9999 and al_leg.apps[1].up_bytes == 0 and al_leg.apps[1].dn_bytes == 0
			and st_leg.apps[1].bytes == 9999 and st_leg.apps[1].up_bytes == 0 and st_leg.apps[1].dn_bytes == 0
			and st_leg.dev[1].bytes == 9999 and st_leg.dev[1].up_bytes == 0 and st_leg.dev[1].dn_bytes == 0
			and st_leg.dev[1].apps[1].up_bytes == 0 and st_leg.dev[1].apps[1].dn_bytes == 0
			and st_leg.per_app.YouTube[1].up_bytes == 0 and st_leg.per_app.YouTube[1].dn_bytes == 0)
	end

	-- 28b. devapps.record_batch + view + endpoints + reclassify_dest conservation
	do
		local dd = dir .. "/devapps_dir"; os.execute("mkdir -p " .. dd .. " 2>/dev/null")
		local t1 = mk_ts(2026, 7, 15, 10, 5, 0)
		local t2 = mk_ts(2026, 7, 15, 11, 5, 0)
		local cur_t = t1
		devapps.setup(make_mock_deps(dd, {
			now_fn = function() return cur_t end,
			ip_to_mac = function()
				return {
					["192.168.1.31"] = "aa:bb:cc:dd:ee:31",
					["192.168.1.32"] = "aa:bb:cc:dd:ee:32",
				}
			end,
		}))

		-- Hour 10: two devices + two endpoints under "未识别" (one will be reclassified) + one under "GitHub"
		devapps.record_batch(t1, {
			{ ip = "192.168.1.31", app = "未识别", bytes = 10000, up = 2000, dn = 8000, host = "cdn.move.example", dst_ip = "198.51.100.11", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.31", app = "未识别", bytes = 5000, up = 1000, dn = 4000, host = "stay.other.example", dst_ip = "198.51.100.12", mode = "direct", outbound = "direct" },
			{ ip = "192.168.1.31", app = "GitHub", bytes = 8000, up = 6000, dn = 2000, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.32", app = "GitHub", bytes = 4000, up = 500, dn = 3500, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
		})
		-- Hour 11: more traffic on 192.168.1.31 for "未识别" so shift_hours spans 2 hours
		cur_t = t2
		devapps.record_batch(t2, {
			{ ip = "192.168.1.31", app = "未识别", bytes = 5000, up = 2500, dn = 2500, host = "stay.other.example", dst_ip = "198.51.100.12", mode = "direct", outbound = "direct" },
		})

		-- Verify devapps.view reports directional totals on top-level, apps[], and hours[]
		local vw = devapps.view("192.168.1.31", "", "today", t2 + 10)
		local vw_a = by_key(vw.apps, "name")
		local vw_h = by_key(vw.hours, "hour")
		local h10_a = by_key(vw_h["10"].apps, "name")
		local h11_a = by_key(vw_h["11"].apps, "name")
		check("devapps.view reports accurate up_bytes/dn_bytes on top-level, apps, and hourly breakdowns",
			vw.total_bytes == 28000 and vw.total_up_bytes == 11500 and vw.total_dn_bytes == 16500
			and vw_a["未识别"].bytes == 20000 and vw_a["未识别"].up_bytes == 5500 and vw_a["未识别"].dn_bytes == 14500
			and vw_a.GitHub.bytes == 8000 and vw_a.GitHub.up_bytes == 6000 and vw_a.GitHub.dn_bytes == 2000
			and vw_h["10"].total_bytes == 23000 and vw_h["10"].total_up_bytes == 9000 and vw_h["10"].total_dn_bytes == 14000
			and h10_a["未识别"].up_bytes == 3000 and h10_a["未识别"].dn_bytes == 12000
			and h10_a.GitHub.up_bytes == 6000 and h10_a.GitHub.dn_bytes == 2000
			and vw_h["11"].total_bytes == 5000 and vw_h["11"].total_up_bytes == 2500 and vw_h["11"].total_dn_bytes == 2500
			and h11_a["未识别"].up_bytes == 2500 and h11_a["未识别"].dn_bytes == 2500)

		-- Verify devapps.endpoints (global and single-device) reports directional totals on top-level, endpoints[], and devices[]
		local ep_g = devapps.endpoints("GitHub", "", "", t2 + 10, {})
		local ep_g_devs = by_key(ep_g.devices, "ip")
		local ep_d = devapps.endpoints("GitHub", "192.168.1.31", "", t2 + 10, {})
		check("devapps.endpoints aggregates up_bytes/dn_bytes across global endpoints, devices, and single-device view",
			ep_g.total_bytes == 12000 and ep_g.up_bytes == 6500 and ep_g.dn_bytes == 5500
			and #ep_g.endpoints == 1 and ep_g.endpoints[1].up_bytes == 6500 and ep_g.endpoints[1].dn_bytes == 5500
			and ep_g_devs["192.168.1.31"].up_bytes == 6000 and ep_g_devs["192.168.1.31"].dn_bytes == 2000
			and ep_g_devs["192.168.1.32"].up_bytes == 500 and ep_g_devs["192.168.1.32"].dn_bytes == 3500
			and ep_d.total_bytes == 8000 and ep_d.up_bytes == 6000 and ep_d.dn_bytes == 2000
			and ep_d.endpoints[1].up_bytes == 6000 and ep_d.endpoints[1].dn_bytes == 2000)

		-- Verify reclassify_dest conserves bytes, up_bytes, dn_bytes across dests, apps, and multi-hour buckets
		local rc = devapps.reclassify_dest("MovedApp", "cdn.move.example", "")
		local vw_after = devapps.view("192.168.1.31", "", "today", t2 + 20)
		local vwa = by_key(vw_after.apps, "name")
		local vwh = by_key(vw_after.hours, "hour")
		local sum_h_b, sum_h_u, sum_h_d = 0, 0, 0
		for _, hr in ipairs(vw_after.hours) do
			sum_h_b = sum_h_b + hr.total_bytes
			sum_h_u = sum_h_u + hr.total_up_bytes
			sum_h_d = sum_h_d + hr.total_dn_bytes
		end
		local ep_m = devapps.endpoints("MovedApp", "192.168.1.31", "", t2 + 20, {})
		local ep_u = devapps.endpoints("未识别", "192.168.1.31", "", t2 + 20, {})
		check("devapps.reclassify_dest conserves bytes, up_bytes and dn_bytes across dests, apps and hours",
			rc.moved == 1 and rc.bytes == 10000 and rc.up_bytes == 2000 and rc.dn_bytes == 8000
			and rc.by_src["未识别"] == 10000 and rc.by_src_up["未识别"] == 2000 and rc.by_src_dn["未识别"] == 8000
			and ep_m.total_bytes == 10000 and ep_m.up_bytes == 2000 and ep_m.dn_bytes == 8000
			and ep_u.total_bytes == 10000 and ep_u.up_bytes == 3500 and ep_u.dn_bytes == 6500
			and vwa.MovedApp.bytes == 10000 and vwa.MovedApp.up_bytes == 2000 and vwa.MovedApp.dn_bytes == 8000
			and vwa["未识别"].bytes == 10000 and vwa["未识别"].up_bytes == 3500 and vwa["未识别"].dn_bytes == 6500
			and vw_after.total_bytes == 28000 and vw_after.total_up_bytes == 11500 and vw_after.total_dn_bytes == 16500
			and sum_h_b == 28000 and sum_h_u == 11500 and sum_h_d == 16500
			and vwh["10"].total_up_bytes == 9000 and vwh["10"].total_dn_bytes == 14000
			and vwh["11"].total_up_bytes == 2500 and vwh["11"].total_dn_bytes == 2500)

		-- Legacy record_batch without up/dn omits u/d keys for JSON compactness and reports 0 cleanly
		local dd_leg = dir .. "/devapps_leg"; os.execute("mkdir -p " .. dd_leg .. " 2>/dev/null")
		devapps.setup(make_mock_deps(dd_leg, {
			now_fn = function() return t1 end,
			ip_to_mac = function() return { ["192.168.1.40"] = "aa:bb:cc:dd:ee:40" } end,
		}))
		devapps.record_batch(t1, {
			{ ip = "192.168.1.40", app = "LegacyApp", bytes = 7000, host = "old.example.com", dst_ip = "203.0.113.40", mode = "direct", outbound = "direct" },
		})
		local raw_doc = load_j(dd_leg .. "/appstats.json")
		local raw_dest = load_j(dd_leg .. "/zora-app-dests.json")
		local leg_day = os.date("%Y-%m-%d", t1)
		local leg_arow = raw_doc.days[leg_day].hours[os.date("%H", t1)]["aa:bb:cc:dd:ee:40"].LegacyApp
		local leg_eprec = raw_dest.devs["192.168.1.40"].LegacyApp["old.example.com"]
		local vw_leg = devapps.view("192.168.1.40", "", "today", t1 + 5)
		local ep_leg = devapps.endpoints("LegacyApp", "192.168.1.40", "", t1 + 5, {})
		check("devapps keeps JSON compact when up/dn are absent and reports 0 cleanly",
			leg_arow.u == nil and leg_arow.d == nil and leg_eprec.u == nil and leg_eprec.dn == nil
			and vw_leg.total_bytes == 7000 and vw_leg.total_up_bytes == 0 and vw_leg.total_dn_bytes == 0
			and vw_leg.apps[1].up_bytes == 0 and vw_leg.apps[1].dn_bytes == 0
			and ep_leg.total_bytes == 7000 and ep_leg.up_bytes == 0 and ep_leg.dn_bytes == 0
			and ep_leg.endpoints[1].up_bytes == 0 and ep_leg.endpoints[1].dn_bytes == 0)
	end
end)

-- ---------- 29. Zero-overhead real-time per-connection rates (up_bps / dn_bps) in liveflows ----------
with_tmpdir(function(dir)
	-- 29a. traffic.poll populates M.get_flow_rates() for Honk/Clash (id + 4-tuple) and nf_conntrack (outbound + inbound NAT)
	do
		local sdir = dir .. "/flow_rates_poll"
		nfs.mkdirr(sdir)
		local ct_file = sdir .. "/nf_conntrack"
		local t0 = mk_ts(2026, 8, 1, 12, 0, 0)
		jsonm.save(sdir .. "/zora-lan.json", { ts = t0, ip = "192.168.1.1", prefix = "192.168.1." })
		jsonm.save(sdir .. "/limits.json", { rules = {} })

		local function write_ct(out_b1, out_b2, in_b1, in_b2)
			write_all(ct_file, table.concat({
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51000 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51000 packets=20 bytes=%d [ASSURED] mark=0 use=2", out_b1, out_b2),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=8.8.8.8 dst=203.0.113.1 sport=5353 dport=8080 packets=10 bytes=%d src=192.168.1.60 dst=8.8.8.8 sport=8080 dport=5353 packets=20 bytes=%d [ASSURED] mark=0 use=2", in_b1, in_b2),
			}, "\n") .. "\n")
		end

		trm.setup(make_mock_deps(sdir, {
			lan_prefix = function() return "192.168.1." end,
			NF_CONNTRACK = ct_file,
			wan_bytes_fn = function() return 0, 0 end,
			now_fn = function() return t0 + 12 end,
		}))

		-- Poll 1 (t0): cold baseline + enters warmup
		write_ct(1000, 4000, 5000, 2000)
		trm.poll(t0, {
			tcp = { { id = "hk-1", network = "TCP", src = "192.168.1.10:50100", dst = "93.184.216.34:443", domain = "api.github.com", outbound = "Proxy", upload_bytes = 1000, download_bytes = 2000 } },
			udp = { { id = "hk-u1", src = "192.168.1.10:50200", dst = "8.8.4.4:443", outbound = "Proxy", upload_bytes = 500, download_bytes = 1500 } },
		})
		local fr0, fr0_ts = trm.get_flow_rates()
		local dr0, dr0_ts = trm.get_dest_rates()
		check("traffic.get_flow_rates and get_dest_rates are empty during cold/warmup poll",
			type(fr0) == "table" and next(fr0) == nil and fr0_ts == t0
			and type(dr0) == "table" and #dr0 == 0 and dr0_ts == t0)

		-- Poll 2 (t0 + 10): past 8s warmup, dt = 10
		write_ct(3000, 14000, 15000, 6000)
		trm.poll(t0 + 10, {
			tcp = { { id = "hk-1", network = "TCP", src = "192.168.1.10:50100", dst = "93.184.216.34:443", domain = "api.github.com", outbound = "Proxy", upload_bytes = 3500, download_bytes = 12000 } },
			udp = { { id = "hk-u1", src = "192.168.1.10:50200", dst = "8.8.4.4:443", outbound = "Proxy", upload_bytes = 1500, download_bytes = 6500 } },
		})
		local fr1, fr1_ts = trm.get_flow_rates()
		local dr1, dr1_ts = trm.get_dest_rates()
		local r_id = fr1["id:hk-1"]
		local r_4t = fr1["tcp|192.168.1.10:50100>93.184.216.34:443"]
		local r_u = fr1["udp|192.168.1.10:50200>8.8.4.4:443"]
		local r_out = fr1["tcp|192.168.1.50:51000>1.1.1.1:443"]
		local r_in = fr1["tcp|192.168.1.60:8080>8.8.8.8:5353"]
		check("traffic.poll populates exact per-connection rates for Honk (id + 4-tuple) and direct nf_conntrack (outbound + inbound NAT)",
			fr1_ts == t0 + 10
			and r_id and r_id.up_bps == 250 and r_id.dn_bps == 1000 and r_id.ts == t0 + 10
			and r_4t == r_id
			and r_u and r_u.up_bps == 100 and r_u.dn_bps == 500
			and r_out and r_out.up_bps == 200 and r_out.dn_bps == 1000
			and r_in and r_in.up_bps == 400 and r_in.dn_bps == 1000)

		local dr_map = {}
		for _, item in ipairs(dr1) do dr_map[item.src_ip .. "|" .. item.dst_ip .. "|" .. item.domain] = item end
		local d_hk1 = dr_map["192.168.1.10|93.184.216.34|api.github.com"]
		local d_hku = dr_map["192.168.1.10|8.8.4.4|"]
		local d_out = dr_map["192.168.1.50|1.1.1.1|"]
		local d_in = dr_map["192.168.1.60|8.8.8.8|"]
		check("traffic.poll populates M.get_dest_rates() for Honk and direct nf_conntrack",
			dr1_ts == t0 + 10 and #dr1 == 4
			and d_hk1 and d_hk1.up_bps == 250 and d_hk1.dn_bps == 1000
			and d_hku and d_hku.up_bps == 100 and d_hku.dn_bps == 500
			and d_out and d_out.up_bps == 200 and d_out.dn_bps == 1000
			and d_in and d_in.up_bps == 400 and d_in.dn_bps == 1000)

		-- Poll 3 (t0 + 12): no byte delta -> fresh table replaces previous rates (zero stale entries)
		trm.poll(t0 + 12, {
			tcp = { { id = "hk-1", network = "TCP", src = "192.168.1.10:50100", dst = "93.184.216.34:443", domain = "api.github.com", outbound = "Proxy", upload_bytes = 3500, download_bytes = 12000 } },
			udp = {},
		})
		local fr2, fr2_ts = trm.get_flow_rates()
		local dr2, dr2_ts = trm.get_dest_rates()
		check("traffic.poll replaces S.flow_rates and S.dest_rates each pass so idle flows drop to empty",
			fr2_ts == t0 + 12 and next(fr2) == nil and dr2_ts == t0 + 12 and #dr2 == 0)
	end

	-- 29b. modules.liveflows attaches up_bps/dn_bps, sorts active ahead of idle, rejects stale >5s, and supports CLI fallback
	do
		local mdir = dir .. "/liveflows_rates"
		nfs.mkdirr(mdir)
		local ct_file = mdir .. "/nf_conntrack"
		local cur_now = 1700000100
		write_all(ct_file, table.concat({
			"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51000 dport=443 packets=10 bytes=5000 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51000 packets=20 bytes=10000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=8.8.8.8 dst=203.0.113.1 sport=5353 dport=8080 packets=10 bytes=15000 src=192.168.1.60 dst=8.8.8.8 sport=8080 dport=5353 packets=20 bytes=6000 [ASSURED] mark=0 use=2",
		}, "\n") .. "\n")

		local mock_rates = {
			["id:hk-fast"] = { up_bps = 500, dn_bps = 4500, ts = cur_now - 2 },
			["tcp|192.168.1.10:50101>93.184.216.35:443"] = { up_bps = 100, dn_bps = 900, ts = cur_now - 2 },
			["tcp|192.168.1.50:51000>1.1.1.1:443"] = { up_bps = 200, dn_bps = 1800, ts = cur_now - 2 },
			["tcp|192.168.1.60:8080>8.8.8.8:5353"] = { up_bps = 300, dn_bps = 2700, ts = cur_now - 2 },
		}
		local mock_rates_ts = cur_now - 2
		local mock_conns = {
			{ id = "hk-idle-big", src_ip = "192.168.1.10", src_port = 50100, dst_ip = "93.184.216.34", dst_port = 443, network = "tcp", domain = "big-idle.example", outbound = "Proxy", node = "HK-01", up = 1000000, dn = 9000000, is_direct = false, is_final = false },
			{ id = "hk-idle-small", src_ip = "192.168.1.10", src_port = 50102, dst_ip = "93.184.216.36", dst_port = 443, network = "tcp", domain = "small-idle.example", outbound = "Proxy", node = "HK-01", up = 1000, dn = 2000, is_direct = false, is_final = false },
			{ id = "hk-fast", src_ip = "192.168.1.10", src_port = 50103, dst_ip = "93.184.216.37", dst_port = 443, network = "tcp", domain = "fast.example", outbound = "Proxy", node = "HK-01", up = 500, dn = 4500, is_direct = false, is_final = false },
			{ id = "hk-4tuple-only", src_ip = "192.168.1.10", src_port = 50101, dst_ip = "93.184.216.35", dst_port = 443, network = "tcp", domain = "tuple.example", outbound = "Proxy", node = "HK-01", up = 200, dn = 800, is_direct = false, is_final = false },
		}

		modm.setup(make_mock_deps(mdir, {
			now_fn = function() return cur_now end,
			NF_CONNTRACK = ct_file,
			HONK_SEEN = mdir .. "/missing-honk-seen.json",
			NF_CT = mdir .. "/missing-nf-ct.json",
			flow_rates = function() return mock_rates, mock_rates_ts end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				fetch_connections = function() return mock_conns end,
				probe_proxy_latency = function() return nil end,
			},
		}))

		local lf_fresh = modm.liveflows(30, "all", "")
		local fl = lf_fresh and lf_fresh.flows or {}
		-- Expected order:
		-- 1. fast.example (5000 B/s)
		-- 2. 192.168.1.60:8080>8.8.8.8:5353 inbound NAT (3000 B/s)
		-- 3. 192.168.1.50:51000>1.1.1.1:443 outbound direct (2000 B/s)
		-- 4. tuple.example matched via 4-tuple (1000 B/s)
		-- 5. big-idle.example (0 B/s, 10,000,000 bytes)
		-- 6. small-idle.example (0 B/s, 3,000 bytes)
		check("modules.liveflows attaches up_bps/dn_bps and ranks active flows ahead of idle flows by live rate",
			#fl == 6
			and fl[1].domain == "fast.example" and fl[1].up_bps == 500 and fl[1].dn_bps == 4500
			and fl[2].src_ip == "192.168.1.60" and fl[2].src_port == 8080 and fl[2].dst_ip == "8.8.8.8" and fl[2].up_bps == 300 and fl[2].dn_bps == 2700
			and fl[3].src_ip == "192.168.1.50" and fl[3].dst_ip == "1.1.1.1" and fl[3].up_bps == 200 and fl[3].dn_bps == 1800
			and fl[4].domain == "tuple.example" and fl[4].up_bps == 100 and fl[4].dn_bps == 900
			and fl[5].domain == "big-idle.example" and fl[5].up_bps == 0 and fl[5].dn_bps == 0
			and fl[6].domain == "small-idle.example" and fl[6].up_bps == 0 and fl[6].dn_bps == 0)

		-- Stale rates (> 5s old): ignored, all up_bps/dn_bps == 0, sorted strictly by descending bytes
		mock_rates_ts = cur_now - 6
		local lf_stale = modm.liveflows(30, "all", "")
		local fls = lf_stale and lf_stale.flows or {}
		check("modules.liveflows ignores stale flow_rates (>5s) and preserves cumulative bytes sort for idle flows",
			#fls == 6
			and fls[1].domain == "big-idle.example" and fls[1].up_bps == 0 and fls[1].dn_bps == 0
			and fls[2].src_ip == "192.168.1.60" and fls[2].bytes == 21000 and fls[2].up_bps == 0 and fls[2].dn_bps == 0
			and fls[3].src_ip == "192.168.1.50" and fls[3].bytes == 15000 and fls[3].up_bps == 0 and fls[3].dn_bps == 0
			and fls[4].domain == "fast.example" and fls[4].bytes == 5000 and fls[4].up_bps == 0 and fls[4].dn_bps == 0
			and fls[5].domain == "small-idle.example" and fls[5].bytes == 3000
			and fls[6].domain == "tuple.example" and fls[6].bytes == 1000)

		-- CLI fallback: nf_ct snapshot within [1, 60]s estimates direct rates (including inbound NAT swap)
		local nf_ct_f = mdir .. "/zora-traffic-ct.json"
		jsonm.save(nf_ct_f, {
			["tcp|192.168.1.50:51000>1.1.1.1:443"] = { 1000, 2000, cur_now - 10 },
			["tcp|8.8.8.8:5353>203.0.113.1:8080"] = { 5000, 2000, cur_now - 10 },
		})
		modm.setup(make_mock_deps(mdir, {
			now_fn = function() return cur_now end,
			NF_CONNTRACK = ct_file,
			HONK_SEEN = mdir .. "/missing-honk-seen.json",
			NF_CT = nf_ct_f,
			flow_rates = function() return nil, 0 end,
			proxy = {
				detect = function() return { engine = "none", label = "Direct" } end,
				fetch_connections = function() return {} end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local lf_cli = modm.liveflows(30, "all", "")
		local flc = lf_cli and lf_cli.flows or {}
		check("modules.liveflows CLI fallback computes direct outbound and inbound NAT rates from zora-traffic-ct.json",
			#flc == 2
			and flc[1].src_ip == "192.168.1.60" and flc[1].up_bps == 400 and flc[1].dn_bps == 1000
			and flc[2].src_ip == "192.168.1.50" and flc[2].up_bps == 400 and flc[2].dn_bps == 800)

		check("zora.core wires IDX.traffic.get_flow_rates into IDX.modules.setup",
			H.core_src:find("flow_rates = function() if IDX.traffic and IDX.traffic.get_flow_rates", 1, true) ~= nil)
	end

	-- 29c. devapps.endpoints joins live dest_rates with zero double-counting, zero cross-app leakage, stale rejection, and live-rate ranking
	do
		local ddir = dir .. "/devapps_dest_rates"
		nfs.mkdirr(ddir)
		local t1 = mk_ts(2026, 8, 1, 14, 0, 0)
		local now_t = t1 + 120 -- past DEST_ACTIVE_SEC (30s) so active requires live speed
		devapps.setup(make_mock_deps(ddir, {
			now_fn = function() return now_t end,
			ip_to_mac = function()
				return {
					["192.168.1.71"] = "aa:bb:cc:dd:ee:71",
					["192.168.1.72"] = "aa:bb:cc:dd:ee:72",
				}
			end,
		}))

		devapps.record_batch(t1, {
			-- Device .71 (larger cumulative bytes: 68000 for GitHub)
			{ ip = "192.168.1.71", app = "GitHub", bytes = 50000, up = 5000, dn = 45000, host = "big-idle.github.com", dst_ip = "140.82.113.1", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "GitHub", bytes = 5000, up = 1000, dn = 4000, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "GitHub", bytes = 3000, up = 500, dn = 2500, host = "api.github.com", dst_ip = "140.82.113.6", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "GitHub", bytes = 3000, up = 500, dn = 2500, host = "cdn.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "GitHub", bytes = 3000, up = 500, dn = 2500, host = "cdn.github.com", dst_ip = "104.16.1.1", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "GitHub", bytes = 4000, up = 1000, dn = 3000, host = "direct.github.com", dst_ip = "198.51.100.77", mode = "direct", outbound = "direct" },
			-- Device .71 UnrelatedApp (both distinct IP and shared CDN IP 104.16.1.1)
			{ ip = "192.168.1.71", app = "UnrelatedApp", bytes = 12000, up = 2000, dn = 10000, host = "other.cdn.example", dst_ip = "104.16.1.1", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.71", app = "UnrelatedApp", bytes = 9000, up = 1000, dn = 8000, host = "noise.other.example", dst_ip = "9.9.9.9", mode = "proxy", outbound = "Proxy" },
			-- Device .72 (smaller cumulative bytes: 23000 for GitHub, but higher live speed!)
			{ ip = "192.168.1.72", app = "GitHub", bytes = 20000, up = 2000, dn = 18000, host = "big-idle.github.com", dst_ip = "140.82.113.1", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.72", app = "GitHub", bytes = 3000, up = 500, dn = 2500, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
		})

		local live_rates = {
			-- Exact domain match (uppercase + trailing dot normalized) on .71 -> api.github.com (+100 / +900)
			{ src_ip = "192.168.1.71", dst_ip = "140.82.113.5", domain = "API.GitHub.com.", up_bps = 100, dn_bps = 900 },
			-- Multi-IP fallback match on .71 second IP (140.82.113.6) -> api.github.com (+50 / +450)
			{ src_ip = "192.168.1.71", dst_ip = "140.82.113.6", domain = "", up_bps = 50, dn_bps = 450 },
			-- Shared IP (140.82.113.5 belongs to both api.github.com=8000B and cdn.github.com=6000B): must assign ONCE to highest-bytes api.github.com (+20 / +80)
			{ src_ip = "192.168.1.71", dst_ip = "140.82.113.5", domain = "", up_bps = 20, dn_bps = 80 },
			-- Direct flow resolved through dns_ips -> direct.github.com (+300 / +1700)
			{ src_ip = "192.168.1.71", dst_ip = "198.51.100.77", domain = "", up_bps = 300, dn_bps = 1700 },
			-- Device .72 live flow (higher total rate than .71 despite fewer bytes) -> api.github.com (+500 / +4500)
			{ src_ip = "192.168.1.72", dst_ip = "140.82.113.5", domain = "api.github.com", up_bps = 500, dn_bps = 4500 },
			-- Unrelated app distinct IP -> must not leak
			{ src_ip = "192.168.1.71", dst_ip = "9.9.9.9", domain = "noise.other.example", up_bps = 9999, dn_bps = 9999 },
			-- Unrelated app sharing CDN IP 104.16.1.1 -> must not leak into cdn.github.com
			{ src_ip = "192.168.1.71", dst_ip = "104.16.1.1", domain = "other.cdn.example", up_bps = 8888, dn_bps = 8888 },
		}
		local dns_ips = { ["198.51.100.77"] = { h = "direct.github.com", t = now_t - 5 } }

		-- App-wide fresh join
		local g = devapps.endpoints("GitHub", "", "", now_t, {
			dest_rates = live_rates, dest_rates_ts = now_t - 2, dns_ips = dns_ips,
		})
		check("devapps.endpoints (app-wide) joins live rates accurately, prevents double-counting & cross-app leakage, and ranks active ahead of idle",
			g.up_bps == 970 and g.dn_bps == 7630
			and #g.endpoints == 4
			and g.endpoints[1].key == "api.github.com" and g.endpoints[1].up_bps == 670 and g.endpoints[1].dn_bps == 5930 and g.endpoints[1].active == true
			and g.endpoints[2].key == "direct.github.com" and g.endpoints[2].up_bps == 300 and g.endpoints[2].dn_bps == 1700 and g.endpoints[2].active == true
			and g.endpoints[3].key == "big-idle.github.com" and g.endpoints[3].up_bps == 0 and g.endpoints[3].dn_bps == 0 and g.endpoints[3].active == false
			and g.endpoints[4].key == "cdn.github.com" and g.endpoints[4].up_bps == 0 and g.endpoints[4].dn_bps == 0 and g.endpoints[4].active == false
			and #g.devices == 2
			and g.devices[1].ip == "192.168.1.72" and g.devices[1].up_bps == 500 and g.devices[1].dn_bps == 4500 and g.devices[1].active == true
			and g.devices[2].ip == "192.168.1.71" and g.devices[2].up_bps == 470 and g.devices[2].dn_bps == 3130 and g.devices[2].active == true)

		-- Per-device fresh join (.71 only; .72 flows excluded, direct.github.com 2000B/s beats api.github.com 1600B/s)
		local d71 = devapps.endpoints("GitHub", "192.168.1.71", "", now_t, {
			dest_rates = live_rates, dest_rates_ts = now_t - 1, dns_ips = dns_ips,
		})
		check("devapps.endpoints (per-device) scopes live rates strictly to target device and ranks by live speed",
			d71.up_bps == 470 and d71.dn_bps == 3130
			and #d71.endpoints == 4
			and d71.endpoints[1].key == "direct.github.com" and d71.endpoints[1].up_bps == 300 and d71.endpoints[1].dn_bps == 1700 and d71.endpoints[1].active == true
			and d71.endpoints[2].key == "api.github.com" and d71.endpoints[2].up_bps == 170 and d71.endpoints[2].dn_bps == 1430 and d71.endpoints[2].active == true
			and d71.endpoints[3].key == "big-idle.github.com" and d71.endpoints[3].up_bps == 0 and d71.endpoints[3].dn_bps == 0 and d71.endpoints[3].active == false
			and d71.endpoints[4].key == "cdn.github.com" and d71.endpoints[4].up_bps == 0 and d71.endpoints[4].dn_bps == 0 and d71.endpoints[4].active == false)

		-- Stale dest_rates (>5s) ignored; falls back to descending cumulative bytes order
		local gs = devapps.endpoints("GitHub", "", "", now_t, {
			dest_rates = live_rates, dest_rates_ts = now_t - 6, dns_ips = dns_ips,
		})
		check("devapps.endpoints ignores stale dest_rates (>5s) and preserves cumulative bytes ordering",
			gs.up_bps == 0 and gs.dn_bps == 0
			and gs.endpoints[1].key == "big-idle.github.com" and gs.endpoints[1].up_bps == 0 and gs.endpoints[1].dn_bps == 0 and gs.endpoints[1].active == false
			and gs.endpoints[2].key == "api.github.com" and gs.endpoints[2].up_bps == 0 and gs.endpoints[2].dn_bps == 0
			and gs.endpoints[3].key == "cdn.github.com" and gs.endpoints[3].up_bps == 0 and gs.endpoints[3].dn_bps == 0
			and gs.endpoints[4].key == "direct.github.com" and gs.endpoints[4].up_bps == 0 and gs.endpoints[4].dn_bps == 0
			and gs.devices[1].ip == "192.168.1.71" and gs.devices[1].up_bps == 0 and gs.devices[1].dn_bps == 0 and gs.devices[1].active == false
			and gs.devices[2].ip == "192.168.1.72" and gs.devices[2].up_bps == 0 and gs.devices[2].dn_bps == 0 and gs.devices[2].active == false)

		check("zora.core wires IDX.traffic.get_dest_rates and dns_ips into methods.appendpoints",
			H.core_src:find("IDX.traffic.get_dest_rates", 1, true) ~= nil
			and H.core_src:find("dest_rates = dr, dest_rates_ts = dr_ts, dns_ips = dns_ips", 1, true) ~= nil)
	end
end)

-- ---------- 30. True 4-way app traffic counters (dd/du/pd/pu) across apps.lua & devapps.lua ----------
with_tmpdir(function(dir)
	-- 30a. apps.applist, apps.appstats (today/yesterday/week), appdel, seed_presets migration & legacy fallback
	do
		local now = os.time()
		local today, yday = os.date("%Y-%m-%d", now), os.date("%Y-%m-%d", now - 86400)
		local as_f = dir .. "/appstats_4w.json"
		local apps_db = {
			seq = 2,
			apps = {
				{ id = 1, name = "YouTube", class = "video", curated = true, sigs = { { host = "youtube.com" } } },
				{ id = 2, name = "Custom4W", class = "other", curated = false, sigs = { { host = "custom4w.example", manual = true } } },
			},
		}
		jsonm.save(as_f, {
			day = today,
			apps = { YouTube = 15000, Custom4W = 5000 },
			apps_up = { YouTube = 3000, Custom4W = 3500 },
			apps_dn = { YouTube = 12000, Custom4W = 1500 },
			apps_4w = { YouTube = { 2000, 500, 10000, 2500 }, Custom4W = { 1000, 3000, 500, 500 } },
			dev = {
				["192.168.1.10"] = { YouTube = 10000, Custom4W = 5000 },
				["192.168.1.20"] = { YouTube = 5000 },
			},
			dev_up = {
				["192.168.1.10"] = { YouTube = 2000, Custom4W = 3500 },
				["192.168.1.20"] = { YouTube = 1000 },
			},
			dev_dn = {
				["192.168.1.10"] = { YouTube = 8000, Custom4W = 1500 },
				["192.168.1.20"] = { YouTube = 4000 },
			},
			dev_4w = {
				["192.168.1.10"] = { YouTube = { 1500, 400, 6500, 1600 }, Custom4W = { 1000, 3000, 500, 500 } },
				["192.168.1.20"] = { YouTube = { 500, 100, 3500, 900 } },
			},
			hist = {
				[yday] = {
					apps = { YouTube = 6000, Custom4W = 2000 },
					apps_up = { YouTube = 1000, Custom4W = 1200 },
					apps_dn = { YouTube = 5000, Custom4W = 800 },
					apps_4w = { YouTube = { 1000, 200, 4000, 800 }, Custom4W = { 600, 1000, 200, 200 } },
					dev = { ["192.168.1.10"] = { YouTube = 6000, Custom4W = 2000 } },
					dev_up = { ["192.168.1.10"] = { YouTube = 1000, Custom4W = 1200 } },
					dev_dn = { ["192.168.1.10"] = { YouTube = 5000, Custom4W = 800 } },
					dev_4w = { ["192.168.1.10"] = { YouTube = { 1000, 200, 4000, 800 }, Custom4W = { 600, 1000, 200, 200 } } },
				},
			},
		})
		if jsonm.invalidate_cache then jsonm.invalidate_cache() end
		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = as_f,
			load_apps = function() return apps_db end,
			save_apps = function(d) apps_db = d; return true end,
		}))

		local al = appsm.applist()
		local al_m = by_key(al.apps, "name")
		check("apps.applist exposes dd_bytes/du_bytes/pd_bytes/pu_bytes from apps_4w",
			al.success == true
			and al_m.YouTube.bytes == 15000 and al_m.YouTube.up_bytes == 3000 and al_m.YouTube.dn_bytes == 12000
			and al_m.YouTube.dd_bytes == 2000 and al_m.YouTube.du_bytes == 500
			and al_m.YouTube.pd_bytes == 10000 and al_m.YouTube.pu_bytes == 2500
			and al_m.Custom4W.dd_bytes == 1000 and al_m.Custom4W.du_bytes == 3000
			and al_m.Custom4W.pd_bytes == 500 and al_m.Custom4W.pu_bytes == 500)

		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = as_f,
			load_apps_summary = function()
				return { { id = 1, name = "YouTube", class = "video", sigs = 1, manual = 0 } }
			end,
			load_apps = function() return apps_db end,
			save_apps = function(d) apps_db = d; return true end,
		}))
		local al_s = appsm.applist()
		check("apps.applist summary path exposes 4-way counters",
			al_s.success == true and #al_s.apps == 1
			and al_s.apps[1].dd_bytes == 2000 and al_s.apps[1].du_bytes == 500
			and al_s.apps[1].pd_bytes == 10000 and al_s.apps[1].pu_bytes == 2500)

		local st_t = appsm.appstats("today")
		local a_t, d_t = by_key(st_t.apps, "name"), by_key(st_t.dev, "ip")
		local d10_a = by_key(d_t["192.168.1.10"].apps, "name")
		local pa_yt = by_key(st_t.per_app.YouTube, "ip")
		check("apps.appstats today aggregates 4-way counters on apps, dev, dev.apps and per_app",
			a_t.YouTube.dd_bytes == 2000 and a_t.YouTube.du_bytes == 500 and a_t.YouTube.pd_bytes == 10000 and a_t.YouTube.pu_bytes == 2500
			and d_t["192.168.1.10"].dd_bytes == 2500 and d_t["192.168.1.10"].du_bytes == 3400
			and d_t["192.168.1.10"].pd_bytes == 7000 and d_t["192.168.1.10"].pu_bytes == 2100
			and d10_a.YouTube.dd_bytes == 1500 and d10_a.YouTube.du_bytes == 400 and d10_a.YouTube.pd_bytes == 6500 and d10_a.YouTube.pu_bytes == 1600
			and d10_a.Custom4W.dd_bytes == 1000 and d10_a.Custom4W.du_bytes == 3000 and d10_a.Custom4W.pd_bytes == 500 and d10_a.Custom4W.pu_bytes == 500
			and pa_yt["192.168.1.10"].dd_bytes == 1500 and pa_yt["192.168.1.10"].pu_bytes == 1600
			and pa_yt["192.168.1.20"].dd_bytes == 500 and pa_yt["192.168.1.20"].du_bytes == 100
			and pa_yt["192.168.1.20"].pd_bytes == 3500 and pa_yt["192.168.1.20"].pu_bytes == 900)

		local st_w = appsm.appstats("week")
		local a_w, d_w = by_key(st_w.apps, "name"), by_key(st_w.dev, "ip")
		local pa_w_yt = by_key(st_w.per_app.YouTube, "ip")
		check("apps.appstats week sums 4-way counters across today and historical buckets",
			a_w.YouTube.dd_bytes == 3000 and a_w.YouTube.du_bytes == 700 and a_w.YouTube.pd_bytes == 14000 and a_w.YouTube.pu_bytes == 3300
			and a_w.Custom4W.dd_bytes == 1600 and a_w.Custom4W.du_bytes == 4000 and a_w.Custom4W.pd_bytes == 700 and a_w.Custom4W.pu_bytes == 700
			and d_w["192.168.1.10"].dd_bytes == 4100 and d_w["192.168.1.10"].du_bytes == 4600
			and d_w["192.168.1.10"].pd_bytes == 11200 and d_w["192.168.1.10"].pu_bytes == 3100
			and pa_w_yt["192.168.1.10"].dd_bytes == 2500 and pa_w_yt["192.168.1.10"].du_bytes == 600
			and pa_w_yt["192.168.1.10"].pd_bytes == 10500 and pa_w_yt["192.168.1.10"].pu_bytes == 2400)

		-- appdel clears Custom4W 4-way rows from the unified ledger across today + history
		local del_r = appsm.appdel(2, "yes")
		local st_del = appsm.appstats("week")
		local a_del, d_del = by_key(st_del.apps, "name"), by_key(st_del.dev, "ip")
		local d10_del = by_key(d_del["192.168.1.10"] and d_del["192.168.1.10"].apps, "name")
		local raw_del = load_j(as_f)
		local raw_today = raw_del.days[today].daily
		check("apps.appdel clears 4-way app rows in current and historical unified ledger days",
			del_r.success == true and raw_del.v == 2
			and a_del.Custom4W == nil and a_del.YouTube ~= nil
			and a_del.YouTube.dd_bytes == 3000 and a_del.YouTube.du_bytes == 700 and a_del.YouTube.pd_bytes == 14000 and a_del.YouTube.pu_bytes == 3300
			and d_del["192.168.1.10"].Custom4W == nil and d10_del.Custom4W == nil and d10_del.YouTube ~= nil
			and raw_today._unassigned == nil
			and raw_today["192.168.1.10"] and raw_today["192.168.1.10"].Custom4W == nil
			and raw_del.days[yday].daily["192.168.1.10"].Custom4W == nil)

		-- seed_presets merges & migrates apps_4w and dev_4w across current and hist on alias fold
		local mig_f = dir .. "/appstats_4w_mig.json"
		local mig_db = { seq = 1, apps = { { id = 1, name = "DOUYIN", class = "video", sigs = { { proto = "tcp", dport = "", host = "x.douyin.example", dict = "" } } } } }
		jsonm.save(mig_f, {
			day = today,
			apps = { DOUYIN = 500, ["抖音"] = 1000 },
			apps_4w = { DOUYIN = { 100, 50, 250, 100 }, ["抖音"] = { 400, 100, 300, 200 } },
			dev = { ["192.168.1.10"] = { DOUYIN = 500, ["抖音"] = 1000 } },
			dev_4w = { ["192.168.1.10"] = { DOUYIN = { 100, 50, 250, 100 }, ["抖音"] = { 400, 100, 300, 200 } } },
			hist = {
				[yday] = {
					apps = { DOUYIN = 300 },
					apps_4w = { DOUYIN = { 60, 40, 150, 50 } },
					dev = { ["192.168.1.10"] = { DOUYIN = 300 } },
					dev_4w = { ["192.168.1.10"] = { DOUYIN = { 60, 40, 150, 50 } } },
				},
			},
		})
		os.remove(dir .. "/zora-appstats.json")
		appsm.setup(make_mock_deps(dir, { APPSTAT_FILE = mig_f, load_apps = function() return mig_db end, save_apps = function(d) mig_db = d; return true end }))
		local rn = appsm.seed_presets(mig_db, true)
		local tgt = rn["DOUYIN"]
		local mig_st = load_j(mig_f)
		local cur_row = mig_st and mig_st.days and mig_st.days[today] and mig_st.days[today].daily
			and mig_st.days[today].daily["192.168.1.10"] and mig_st.days[today].daily["192.168.1.10"][tgt]
		local hist_row = mig_st and mig_st.days and mig_st.days[yday] and mig_st.days[yday].daily
			and mig_st.days[yday].daily["192.168.1.10"] and mig_st.days[yday].daily["192.168.1.10"][tgt]
		check("apps.seed_presets migrates and merges 4-way rows in current and historical ledger days",
			tgt ~= nil and mig_st.v == 2
			and mig_st.days[today].daily["192.168.1.10"].DOUYIN == nil
			and cur_row and cur_row.dd == 500 and cur_row.du == 150 and cur_row.pd == 550 and cur_row.pu == 300
			and hist_row and hist_row.dd == 60 and hist_row.du == 40 and hist_row.pd == 150 and hist_row.pu == 50)

		-- Legacy fallback without apps_4w/dev_4w defaults 4-way fields to 0 while keeping legacy fields intact
		local leg_f = dir .. "/appstats_4w_legacy.json"
		jsonm.save(leg_f, {
			day = today,
			apps = { YouTube = 7777 }, apps_up = { YouTube = 1111 }, apps_dn = { YouTube = 6666 },
			dev = { ["192.168.1.50"] = { YouTube = 7777 } },
			dev_up = { ["192.168.1.50"] = { YouTube = 1111 } },
			dev_dn = { ["192.168.1.50"] = { YouTube = 6666 } },
		})
		if jsonm.invalidate_cache then jsonm.invalidate_cache() end
		os.remove(dir .. "/zora-appstats.json")
		appsm.setup(make_mock_deps(dir, {
			APPSTAT_FILE = leg_f,
			load_apps = function() return { seq = 1, apps = { { id = 1, name = "YouTube", class = "video", sigs = {} } } } end,
		}))
		local al_l, st_l = appsm.applist(), appsm.appstats("today")
		check("apps.applist and apps.appstats default 4-way fields to 0 on legacy appstats.json",
			al_l.apps[1].bytes == 7777 and al_l.apps[1].up_bytes == 1111 and al_l.apps[1].dn_bytes == 6666
			and al_l.apps[1].dd_bytes == 0 and al_l.apps[1].du_bytes == 0 and al_l.apps[1].pd_bytes == 0 and al_l.apps[1].pu_bytes == 0
			and st_l.apps[1].dd_bytes == 0 and st_l.apps[1].du_bytes == 0 and st_l.apps[1].pd_bytes == 0 and st_l.apps[1].pu_bytes == 0
			and st_l.dev[1].dd_bytes == 0 and st_l.dev[1].pu_bytes == 0
			and st_l.dev[1].apps[1].dd_bytes == 0 and st_l.dev[1].apps[1].pd_bytes == 0
			and st_l.per_app.YouTube[1].du_bytes == 0 and st_l.per_app.YouTube[1].pu_bytes == 0)
	end

	-- 30b. devapps.record_batch (direct + proxy) -> view + endpoints + merge_dev_bucket + st.dev_4w fallback + reclassify_dest conservation
	do
		local dd = dir .. "/devapps_4w"
		nfs.mkdirr(dd)
		local t1 = mk_ts(2026, 9, 10, 10, 5, 0)
		local t2 = mk_ts(2026, 9, 10, 11, 5, 0)
		local cur_t, known_mac = t1, {}
		devapps.setup(make_mock_deps(dd, {
			now_fn = function() return cur_t end,
			ip_to_mac = function() return known_mac end,
		}))

		-- First record .81 before MAC is known (stored under IP key), then resolve MAC to exercise merge_dev_bucket
		devapps.record_batch(t1, {
			{ ip = "192.168.1.81", app = "未识别", bytes = 4000, up = 800, dn = 3200, host = "direct.stay.example", dst_ip = "198.51.100.81", mode = "direct", outbound = "direct" },
		})
		known_mac = { ["192.168.1.81"] = "aa:bb:cc:dd:ee:81", ["192.168.1.82"] = "aa:bb:cc:dd:ee:82" }
		devapps.record_batch(t1 + 10, {
			{ ip = "192.168.1.81", app = "未识别", bytes = 10000, up = 2000, dn = 8000, host = "cdn.move4w.example", dst_ip = "198.51.100.82", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.81", app = "未识别", bytes = 3000, up = 600, dn = 2400, host = "cdn.move4w.example", dst_ip = "198.51.100.82", mode = "direct", outbound = "direct" },
			{ ip = "192.168.1.81", app = "GitHub", bytes = 9000, up = 6000, dn = 3000, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
			{ ip = "192.168.1.81", app = "GitHub", bytes = 2000, up = 400, dn = 1600, host = "direct.github.com", dst_ip = "198.51.100.85", mode = "direct", outbound = "direct" },
			{ ip = "192.168.1.82", app = "GitHub", bytes = 5000, up = 1000, dn = 4000, host = "api.github.com", dst_ip = "140.82.113.5", mode = "proxy", outbound = "Proxy" },
			-- Today_map fallback device (.83 has no host/dst_ip so not in dests, only in doc.days)
			{ ip = "192.168.1.83", app = "GitHub", bytes = 1500, up = 500, dn = 1000, mode = "direct", outbound = "direct" },
		})
		cur_t = t2
		devapps.record_batch(t2, {
			{ ip = "192.168.1.81", app = "未识别", bytes = 5000, up = 2500, dn = 2500, host = "direct.stay.example", dst_ip = "198.51.100.81", mode = "direct", outbound = "direct" },
		})

		-- Verify compact JSON omits zero 4-way keys (e.g., direct.stay.example has no pd/pu)
		local raw_dest = load_j(dd .. "/zora-app-dests.json")
		local stay_rec = raw_dest.devs["192.168.1.81"]["未识别"]["direct.stay.example"]
		local gh_p_rec = raw_dest.devs["192.168.1.81"].GitHub["api.github.com"]
		check("devapps.record_dests omits zero 4-way fields for compact JSON",
			stay_rec.dd == 5700 and stay_rec.du == 3300 and stay_rec.pd == nil and stay_rec.pu == nil
			and gh_p_rec.pd == 3000 and gh_p_rec.pu == 6000 and gh_p_rec.dd == nil and gh_p_rec.du == nil)

		-- Verify devapps.view (including merge_dev_bucket IP->MAC merge)
		local vw = devapps.view("192.168.1.81", "", "today", t2 + 10)
		local vw_a, vw_h = by_key(vw.apps, "name"), by_key(vw.hours, "hour")
		local h10_a, h11_a = by_key(vw_h["10"].apps, "name"), by_key(vw_h["11"].apps, "name")
		check("devapps.view exposes exact 4-way totals on top-level, apps, hours, and per-hour apps",
			vw.total_bytes == 33000 and vw.total_up_bytes == 12300 and vw.total_dn_bytes == 20700
			and vw.total_dd_bytes == 9700 and vw.total_du_bytes == 4300
			and vw.total_pd_bytes == 11000 and vw.total_pu_bytes == 8000
			and vw_a["未识别"].dd_bytes == 8100 and vw_a["未识别"].du_bytes == 3900
			and vw_a["未识别"].pd_bytes == 8000 and vw_a["未识别"].pu_bytes == 2000
			and vw_a.GitHub.dd_bytes == 1600 and vw_a.GitHub.du_bytes == 400
			and vw_a.GitHub.pd_bytes == 3000 and vw_a.GitHub.pu_bytes == 6000
			and vw_h["10"].total_dd_bytes == 7200 and vw_h["10"].total_du_bytes == 1800
			and vw_h["10"].total_pd_bytes == 11000 and vw_h["10"].total_pu_bytes == 8000
			and h10_a["未识别"].dd_bytes == 5600 and h10_a["未识别"].du_bytes == 1400
			and h10_a["未识别"].pd_bytes == 8000 and h10_a["未识别"].pu_bytes == 2000
			and vw_h["11"].total_dd_bytes == 2500 and vw_h["11"].total_du_bytes == 2500
			and vw_h["11"].total_pd_bytes == 0 and vw_h["11"].total_pu_bytes == 0
			and h11_a["未识别"].dd_bytes == 2500 and h11_a["未识别"].du_bytes == 2500)

		-- Verify devapps.endpoints (global + single-device + today_map fallback)
		local ep_g = devapps.endpoints("GitHub", "", "", t2 + 10, {})
		local ep_g_eps, ep_g_devs = by_key(ep_g.endpoints, "key"), by_key(ep_g.devices, "ip")
		local ep_d = devapps.endpoints("GitHub", "192.168.1.81", "", t2 + 10, {})
		local ep_d_eps = by_key(ep_d.endpoints, "key")
		check("devapps.endpoints aggregates 4-way counters across top-level, endpoints, devices, and today_map fallback",
			ep_g.total_bytes == 16000 and ep_g.direct_bytes == 2000 and ep_g.proxy_bytes == 14000
			and ep_g.dd_bytes == 1600 and ep_g.du_bytes == 400 and ep_g.pd_bytes == 7000 and ep_g.pu_bytes == 7000
			and ep_g_eps["api.github.com"].pd_bytes == 7000 and ep_g_eps["api.github.com"].pu_bytes == 7000
			and ep_g_eps["api.github.com"].dd_bytes == 0 and ep_g_eps["api.github.com"].du_bytes == 0
			and ep_g_eps["direct.github.com"].dd_bytes == 1600 and ep_g_eps["direct.github.com"].du_bytes == 400
			and ep_g_devs["192.168.1.81"].dd_bytes == 1600 and ep_g_devs["192.168.1.81"].du_bytes == 400
			and ep_g_devs["192.168.1.81"].pd_bytes == 3000 and ep_g_devs["192.168.1.81"].pu_bytes == 6000
			and ep_g_devs["192.168.1.82"].pd_bytes == 4000 and ep_g_devs["192.168.1.82"].pu_bytes == 1000
			and ep_g_devs["192.168.1.83"].dd_bytes == 1000 and ep_g_devs["192.168.1.83"].du_bytes == 500
			and ep_d.dd_bytes == 1600 and ep_d.du_bytes == 400 and ep_d.pd_bytes == 3000 and ep_d.pu_bytes == 6000
			and ep_d_eps["api.github.com"].pd_bytes == 3000 and ep_d_eps["api.github.com"].pu_bytes == 6000
			and ep_d_eps["direct.github.com"].dd_bytes == 1600 and ep_d_eps["direct.github.com"].du_bytes == 400)

		-- Verify devapps.reclassify_dest exact 4-way conservation + by_src_4w/by_dev_4w
		local rc = devapps.reclassify_dest("Moved4W", "cdn.move4w.example", "")
		local vw_after = devapps.view("192.168.1.81", "", "today", t2 + 20)
		local vwa, vwh = by_key(vw_after.apps, "name"), by_key(vw_after.hours, "hour")
		local sh_dd, sh_du, sh_pd, sh_pu = 0, 0, 0, 0
		for _, hr in ipairs(vw_after.hours) do
			sh_dd, sh_du = sh_dd + hr.total_dd_bytes, sh_du + hr.total_du_bytes
			sh_pd, sh_pu = sh_pd + hr.total_pd_bytes, sh_pu + hr.total_pu_bytes
		end
		local ep_m = devapps.endpoints("Moved4W", "192.168.1.81", "", t2 + 20, {})
		local ep_u = devapps.endpoints("未识别", "192.168.1.81", "", t2 + 20, {})
		local s4 = rc.by_src_4w and rc.by_src_4w["未识别"]
		local d4 = rc.by_dev_4w and rc.by_dev_4w["192.168.1.81"] and rc.by_dev_4w["192.168.1.81"]["未识别"]
		check("devapps.reclassify_dest returns by_src_4w/by_dev_4w and conserves 4-way bytes across dests, apps, and hours",
			rc.moved == 1 and rc.bytes == 13000
			and s4 and s4[1] == 2400 and s4[2] == 600 and s4[3] == 8000 and s4[4] == 2000
			and d4 and d4[1] == 2400 and d4[2] == 600 and d4[3] == 8000 and d4[4] == 2000
			and ep_m.dd_bytes == 2400 and ep_m.du_bytes == 600 and ep_m.pd_bytes == 8000 and ep_m.pu_bytes == 2000
			and ep_u.dd_bytes == 5700 and ep_u.du_bytes == 3300 and ep_u.pd_bytes == 0 and ep_u.pu_bytes == 0
			and vwa.Moved4W.dd_bytes == 2400 and vwa.Moved4W.du_bytes == 600
			and vwa.Moved4W.pd_bytes == 8000 and vwa.Moved4W.pu_bytes == 2000
			and vwa["未识别"].dd_bytes == 5700 and vwa["未识别"].du_bytes == 3300
			and vwa["未识别"].pd_bytes == 0 and vwa["未识别"].pu_bytes == 0
			and vw_after.total_dd_bytes == 9700 and vw_after.total_du_bytes == 4300
			and vw_after.total_pd_bytes == 11000 and vw_after.total_pu_bytes == 8000
			and sh_dd == 9700 and sh_du == 4300 and sh_pd == 11000 and sh_pu == 8000
			and vwh["10"].total_dd_bytes == 7200 and vwh["10"].total_du_bytes == 1800
			and vwh["10"].total_pd_bytes == 11000 and vwh["10"].total_pu_bytes == 8000
			and vwh["11"].total_dd_bytes == 2500 and vwh["11"].total_du_bytes == 2500)

		-- A stale legacy-scale appstats write cannot override or double-count the v2 ledger
		jsonm.save(dd .. "/appstats.json", {
			day = os.date("%Y-%m-%d", t2),
			apps = { FloorApp = 12000 },
			dev = { ["192.168.1.81"] = { FloorApp = 12000 } },
			dev_up = { ["192.168.1.81"] = { FloorApp = 4000 } },
			dev_dn = { ["192.168.1.81"] = { FloorApp = 8000 } },
			dev_4w = { ["192.168.1.81"] = { FloorApp = { 3000, 1000, 5000, 3000 } } },
		})
		local vw_fl = devapps.view("192.168.1.81", "", "today", t2 + 25)
		local vwf_a = by_key(vw_fl.apps, "name")
		appsm.setup(make_mock_deps(dd, { APPSTAT_FILE = dd .. "/appstats.json" }))
		local as_fl = appsm.appstats("custom", os.date("%Y-%m-%d", t2), os.date("%Y-%m-%d", t2))
		local as_fl_dev = by_key(as_fl.dev, "ip")["192.168.1.81"]
		check("unified ledger ignores stale legacy appstats floor with zero double-count drift",
			vwf_a.FloorApp == nil and vw_fl.total_bytes == vw_after.total_bytes
			and vw_fl.total_dd_bytes == 9700 and vw_fl.total_du_bytes == 4300
			and vw_fl.total_pd_bytes == 11000 and vw_fl.total_pu_bytes == 8000
			and as_fl_dev and as_fl_dev.bytes == vw_fl.total_bytes
			and as_fl_dev.dd_bytes == 9700 and as_fl_dev.du_bytes == 4300
			and as_fl_dev.pd_bytes == 11000 and as_fl_dev.pu_bytes == 8000)

		-- Legacy record_batch without up/dn omits 4-way fields on disk and defaults to 0
		local dd_l = dir .. "/devapps_4w_leg"
		nfs.mkdirr(dd_l)
		devapps.setup(make_mock_deps(dd_l, {
			now_fn = function() return t1 end,
			ip_to_mac = function() return { ["192.168.1.89"] = "aa:bb:cc:dd:ee:89" } end,
		}))
		devapps.record_batch(t1, {
			{ ip = "192.168.1.89", app = "Legacy4W", bytes = 7000, host = "leg.example", dst_ip = "203.0.113.89", mode = "proxy", outbound = "Proxy" },
		})
		local raw_l_doc = load_j(dd_l .. "/appstats.json")
		local raw_l_dst = load_j(dd_l .. "/zora-app-dests.json")
		local l_arow = raw_l_doc.days[os.date("%Y-%m-%d", t1)].hours[os.date("%H", t1)]["aa:bb:cc:dd:ee:89"].Legacy4W
		local l_ep = raw_l_dst.devs["192.168.1.89"].Legacy4W["leg.example"]
		local vw_l = devapps.view("192.168.1.89", "", "today", t1 + 5)
		local ep_l = devapps.endpoints("Legacy4W", "192.168.1.89", "", t1 + 5, {})
		check("devapps omits 4-way fields for legacy up/dn-free entries and defaults to 0",
			l_arow.dd == nil and l_arow.du == nil and l_arow.pd == nil and l_arow.pu == nil
			and l_ep.dd == nil and l_ep.du == nil and l_ep.pd == nil and l_ep.pu == nil
			and vw_l.total_dd_bytes == 0 and vw_l.total_du_bytes == 0 and vw_l.total_pd_bytes == 0 and vw_l.total_pu_bytes == 0
			and vw_l.apps[1].dd_bytes == 0 and vw_l.apps[1].pu_bytes == 0
			and ep_l.dd_bytes == 0 and ep_l.du_bytes == 0 and ep_l.pd_bytes == 0 and ep_l.pu_bytes == 0
			and ep_l.endpoints[1].dd_bytes == 0 and ep_l.endpoints[1].pu_bytes == 0)
	end
end)

-- ---------- 31. Honk secret resolution (zora.core honk_secret & zora.proxy read_honk_secret) ----------
do
	local hs_s = extract_core_slice(H.core_src, "local function honk_secret()", "\nlocal function honk_get(")
	check("zora.core honk_secret block located for harness", hs_s ~= nil)
	if hs_s then
		local uci_val, files = "", {}
		local idx_t = { uci_get_path = function() return uci_val end }
		local hs_ld, hs_err = compile_harness("zora_honk_secret_harness", hs_s .. "\nreturn honk_secret, IDX\n", {
			IDX = idx_t,
			STATE_DIR = "/etc/zora",
			read_all = function(p) return files[p] end,
		})
		check("zora.core honk_secret harness compiles under Lua 5.1", hs_ld ~= nil and hs_err == nil)
		if hs_ld then
			local hs, hidx = hs_ld()
			check("zora.core exposes IDX.read_honk_secret", hidx.read_honk_secret == hs)

			-- Missing everywhere (config.dae has no inline secret): returns "" and never poisons cache
			files = { ["/etc/honk/config.dae"] = "global { log_level: warn }\ninclude { 'inc/auth.dae' }\n" }
			local s0 = hs()
			check("zora.core honk_secret returns '' without poisoning IDX.honk_secret when absent",
				s0 == "" and hidx.honk_secret == nil)

			-- honk_secret.txt appears later -> resolves trimmed secret immediately and caches non-empty value
			files["/etc/zora/honk_secret.txt"] = "  sec-from-file\r\n"
			hidx.honk_secret = ""
			local s1 = hs()
			check("zora.core honk_secret recovers after empty miss/empty cache and trims honk_secret.txt",
				s1 == "sec-from-file" and hidx.honk_secret == "sec-from-file")

			-- inc/auth.dae single-quoted & double-quoted when honk_secret.txt & config.dae inline secret absent
			hidx.honk_secret = nil
			files["/etc/zora/honk_secret.txt"] = nil
			files["/etc/honk/inc/auth.dae"] = "native_api {\n  secret: 'sec-auth-sq'\n}\n"
			local s2 = hs()
			hidx.honk_secret = nil
			files["/etc/honk/inc/auth.dae"] = 'native_api {\n  secret: "sec-auth-dq"\n}\n'
			local s3 = hs()
			check("zora.core honk_secret resolves single- and double-quoted secret from /etc/honk/inc/auth.dae",
				s2 == "sec-auth-sq" and s3 == "sec-auth-dq")

			-- Fallback to /etc/honk/config.dae (single- and double-quoted) and UCI priority
			hidx.honk_secret = nil
			files["/etc/honk/inc/auth.dae"] = nil
			files["/etc/honk/config.dae"] = 'native_api { listen: "127.0.0.1:9527"; secret: "sec-cfg-dq" }\n'
			local s4 = hs()
			hidx.honk_secret = nil
			uci_val = "  sec-uci-val \n"
			local s5 = hs()
			check("zora.core honk_secret falls back to config.dae and honors trimmed UCI secret first",
				s4 == "sec-cfg-dq" and s5 == "sec-uci-val")
		end
	end

	-- zora.proxy read_honk_secret & detect() empty-secret recovery
	local p_uci, p_files = "", { ["/etc/honk/config.dae"] = "global { log_level: warn }\ninclude { 'inc/auth.dae' }\n" }
	local p_cache = nil
	proxym.setup({
		mock_exec = true,
		exec = function() return p_uci end,
		read_all = function(p) return p_files[p] end,
		load_json_map = function() return p_cache end,
		save_json_map = function(_, doc) p_cache = doc; return true end,
	})
	local ps0 = proxym.read_honk_secret()
	p_files["/etc/zora/honk_secret.txt"] = "  proxy-file-sec \n"
	local ps1 = proxym.read_honk_secret()
	p_files["/etc/zora/honk_secret.txt"] = nil
	p_files["/etc/honk/inc/auth.dae"] = "secret: 'proxy-auth-sq'\n"
	local ps2 = proxym.read_honk_secret()
	p_files["/etc/honk/inc/auth.dae"] = 'secret: "proxy-auth-dq"\n'
	local ps3 = proxym.read_honk_secret()
	p_files["/etc/honk/inc/auth.dae"] = nil
	p_files["/etc/honk/config.dae"] = 'native_api { secret: "proxy-cfg-dq" }\n'
	local ps4 = proxym.read_honk_secret()
	p_uci = " proxy-uci-sec \n"
	local ps5 = proxym.read_honk_secret()
	check("proxy.read_honk_secret resolves honk_secret.txt, inc/auth.dae ('/' and '\"'), config.dae, UCI and never poisons empty cache",
		ps0 == "" and ps1 == "proxy-file-sec" and ps2 == "proxy-auth-sq"
		and ps3 == "proxy-auth-dq" and ps4 == "proxy-cfg-dq" and ps5 == "proxy-uci-sec")

	-- Cached honk detect entry with empty secret refreshes secret once auth.dae appears
	p_uci = ""
	p_files = { ["/etc/honk/inc/auth.dae"] = "secret: 'recovered-sec'\n" }
	p_cache = { ts = os.time(), info = { engine = "honk", label = "Honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "" } }
	local det = proxym.detect(false)
	check("proxy.detect re-reads honk secret when cached honk info has empty secret",
		det and det.engine == "honk" and det.secret == "recovered-sec")
	proxym.setup({})
end

-- ---------- 32. 3-engine zora.wg + extensible zora.tunnels registry ----------
do
	local wgm = require "zora.wg"
	local tunnelsm = require "zora.tunnels"

	-- 32a. _b64_to_hex / _hex_to_b64 roundtrip on a 32-byte key
	local key1_b64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
	local key1_hex = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
	local key2_b64 = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8="
	local key2_hex = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f"
	check("zora.wg _b64_to_hex / _hex_to_b64 roundtrip on 32-byte key",
		wgm._b64_to_hex(key1_b64) == key1_hex
		and wgm._hex_to_b64(key1_hex) == key1_b64
		and wgm._b64_to_hex(key2_b64) == key2_hex
		and wgm._hex_to_b64(key2_hex) == key2_b64)

	-- 32b. _parse_wg_conf / _format_wg_conf roundtrip
	local sample_conf = table.concat({
		"[Interface]",
		"PrivateKey = " .. key1_b64,
		"ListenPort = 51820",
		"Address = 10.66.0.1/24",
		"MTU = 1380",
		"",
		"[Peer]",
		"PublicKey = " .. key1_b64,
		"AllowedIPs = 10.66.0.2/32, fd00::2/128",
		"PersistentKeepalive = 25",
		"",
		"[Peer]",
		"PublicKey = " .. key2_b64,
		"AllowedIPs = 10.66.0.3/32",
		"",
	}, "\n")
	local ep1 = wgm._parse_wg_conf(sample_conf)
	local formatted = wgm._format_wg_conf(ep1)
	local ep2 = wgm._parse_wg_conf(formatted)
	check("zora.wg _parse_wg_conf / _format_wg_conf roundtrip preserves interface and peers",
		ep1.private_key == key1_b64 and ep1.listen_port == 51820 and ep1.mtu == 1380
		and ep1.address[1] == "10.66.0.1/24" and #ep1.peers == 2
		and ep2.private_key == key1_b64 and ep2.listen_port == 51820 and #ep2.peers == 2
		and ep2.peers[1].public_key == key1_b64
		and ep2.peers[1].allowed_ips[1] == "10.66.0.2/32"
		and ep2.peers[1].allowed_ips[2] == "fd00::2/128"
		and ep2.peers[1].persistent_keepalive == 25
		and ep2.peers[2].public_key == key2_b64)

	-- 32c. _parse_uapi_get (endpoint, handshake, rx/tx, hex->b64 pubkey)
	local uapi_raw = table.concat({
		"listen_port=51820",
		"fwmark=0",
		"public_key=" .. key1_hex,
		"endpoint=203.0.113.5:41234",
		"last_handshake_time_sec=1700000170",
		"rx_bytes=123456",
		"tx_bytes=654321",
		"allowed_ip=10.66.0.2/32",
		"public_key=" .. key2_hex,
		"endpoint=(none)",
		"last_handshake_time_sec=1699999000",
		"rx_bytes=10",
		"tx_bytes=20",
		"allowed_ip=10.66.0.3/32",
		"errno=0",
		"",
	}, "\n")
	local uapi = wgm._parse_uapi_get(uapi_raw)
	local up1, up2 = uapi.peers[key1_b64], uapi.peers[key2_b64]
	check("zora.wg _parse_uapi_get decodes hex pubkey, endpoint, handshake, and rx/tx bytes",
		uapi.listen_port == 51820 and uapi.errno == 0 and up1 ~= nil and up2 ~= nil
		and up1.endpoint == "203.0.113.5:41234" and up1.last_handshake == 1700000170
		and up1.rx_bytes == 123456 and up1.tx_bytes == 654321
		and up1.allowed_ips[1] == "10.66.0.2/32" and up2.endpoint == "")

	-- 32d. _parse_wg_dump (kernel dump parsing)
	local dump_raw = table.concat({
		"priv_ignored\tserver_pub_b64\t51820\toff",
		key1_b64 .. "\t(none)\t198.51.100.9:51234\t10.66.0.2/32\t1700000180\t4096\t8192\t25",
		key2_b64 .. "\t(none)\t(none)\t10.66.0.3/32\t0\t0\t0\toff",
	}, "\n")
	local dump = wgm._parse_wg_dump(dump_raw)
	local dp1, dp2 = dump.peers[key1_b64], dump.peers[key2_b64]
	check("zora.wg _parse_wg_dump parses kernel interface and peer telemetry",
		dump.public_key == "server_pub_b64" and dump.listen_port == 51820
		and dp1 ~= nil and dp1.endpoint == "198.51.100.9:51234"
		and dp1.last_handshake == 1700000180 and dp1.rx_bytes == 4096 and dp1.tx_bytes == 8192
		and dp1.allowed_ips[1] == "10.66.0.2/32"
		and dp2 ~= nil and dp2.endpoint == "" and dp2.last_handshake == 0)

	-- 32e. Mock wireguard-go & kernel M.get()
	with_tmpdir(function(dir)
		local conf_path = dir .. "/wg0.conf"
		local meta_path = dir .. "/wg-peers.json"
		write_all(conf_path, sample_conf)
		jsonm.save(meta_path, {
			server_public_key = "server_pub_b64",
			peers = { [key1_b64] = { name = "Laptop" }, [key2_b64] = { name = "Tablet" } },
		})

		wgm.setup({
			engine_override = "wireguard-go", iface = "wg0",
			conf = conf_path, peers_file = meta_path,
			init = dir .. "/wg-go", rcdir = dir .. "/rc.d",
			mock_now = 1700000200, mock_uapi = uapi_raw,
			mock_ip_addr = {
				addr = "2: wg0 inet 10.66.0.1/24 scope global wg0",
				link = "2: wg0: <POINTOPOINT,UP> mtu 1380",
			},
			mock_exec = function(cmd)
				if cmd:find("wireguard%-go %-%-version") then return "wireguard-go v0.0.20230223" end
				if cmd:find("ps w") then return "123 wireguard-go wg0" end
				return ""
			end,
		})
		local wgo_r = wgm.get()
		check("zora.wg mock wireguard-go M.get() returns engine, online_peers, and peer telemetry",
			wgo_r and wgo_r.success == true and wgo_r.engine == "wireguard-go"
			and wgo_r.interface == "wg0" and wgo_r.service_running == true
			and wgo_r.online_peers == 1 and #wgo_r.peers == 2 and wgo_r.mtu == 1380
			and wgo_r.peers[1].name == "Laptop" and wgo_r.peers[1].online == true
			and wgo_r.peers[1].endpoint == "203.0.113.5:41234"
			and wgo_r.peers[1].rx_bytes == 123456 and wgo_r.peers[1].tx_bytes == 654321
			and wgo_r.peers[2].name == "Tablet" and wgo_r.peers[2].online == false)

		wgm.setup({
			engine_override = "kernel", iface = "wg0",
			peers_file = meta_path, mock_now = 1700000200,
			mock_uci = {
				["network.wg0"] = "interface",
				["network.wg0.proto"] = "wireguard",
				["network.wg0.listen_port"] = "51820",
				["network.wg0.addresses"] = { "10.66.0.1/24" },
				["network.wg0.mtu"] = "1420",
				["network.p1"] = "wireguard_wg0",
				["network.p1.public_key"] = key1_b64,
				["network.p1.allowed_ips"] = { "10.66.0.2/32" },
				["network.p1.description"] = "Phone",
			},
			mock_wg_dump = dump_raw,
			mock_exec = function(cmd)
				if cmd:find("wg %-%-version") then return "wireguard-tools v1.0.20210914" end
				return ""
			end,
		})
		local krn_r = wgm.get()
		check("zora.wg mock kernel M.get() returns engine='kernel' and dump telemetry",
			krn_r and krn_r.success == true and krn_r.engine == "kernel"
			and krn_r.interface == "wg0" and krn_r.listen_port == 51820
			and krn_r.service_running == true and krn_r.online_peers == 1 and #krn_r.peers == 1
			and krn_r.peers[1].endpoint == "198.51.100.9:51234"
			and krn_r.peers[1].rx_bytes == 4096 and krn_r.peers[1].tx_bytes == 8192
			and krn_r.peers[1].online == true)
		wgm.setup({})
	end)

	-- 32f. zora.tunnels M.snapshot() with mocked probes (all 5 providers & summary counts)
	tunnelsm.setup({
		probes = {
			wireguard = function() return { id = "wireguard", kind = "vpn", label = "WireGuard", installed = true, running = true, managed = true, engine = "wireguard-go", interface = "wg0", peer_count = 2, online_peers = 1, ips = { "10.66.0.1/24" } } end,
			tailscale = function() return { id = "tailscale", kind = "mesh", label = "Tailscale", installed = true, running = false, managed = false, engine = "tailscaled", ips = {} } end,
			zerotier = function() return { id = "zerotier", kind = "mesh", label = "ZeroTier", installed = false, running = false, managed = false, ips = {} } end,
			socks_http = function() return { id = "socks_http", kind = "proxy_inbound", label = "SOCKS5 / HTTP", installed = true, running = true, managed = false, listen = ":1080", ips = {} } end,
			https_proxy = function() return { id = "https_proxy", kind = "proxy_inbound", label = "HTTPS / Reverse Proxy", installed = false, running = false, managed = false, ips = {} } end,
		},
	})
	local tsnap = tunnelsm.snapshot()
	local ids = {}
	for i, p in ipairs(tsnap.providers or {}) do ids[i] = p.id end
	local aids = tunnelsm.active_ids()
	check("zora.tunnels M.snapshot() returns all 5 providers and accurate summary counts",
		tsnap.success == true and tsnap.running == true
		and #ids == 5 and ids[1] == "wireguard" and ids[2] == "tailscale"
		and ids[3] == "zerotier" and ids[4] == "socks_http" and ids[5] == "https_proxy"
		and tsnap.summary and tsnap.summary.installed == 3 and tsnap.summary.active == 2
		and #aids == 3 and aids[1] == "wireguard" and aids[2] == "tailscale" and aids[3] == "socks_http")
	tunnelsm.setup({})

	-- 32g. tunnelsget RPC & ACL lockstep
	local lt = core_list()
	check("tunnelsget is registered in zora.core list and both ACL read lists",
		type(lt) == "table" and type(lt.tunnelsget) == "table" and acl_has("read", "tunnelsget"))
end

-- ---------- 33. Unified Tunnel Ingress discovery, traffic accounting & live-flow tagging ----------
do
	local tunnelsm = require "zora.tunnels"
	local mock_ip_out = table.concat({
		"2: br-lan    inet 192.168.1.1/24 brd 192.168.1.255 scope global br-lan",
		"5: wg0    inet 10.66.0.1/24 scope global wg0",
		"6: tailscale0    inet 100.64.1.1/32 scope global tailscale0",
		"7: zt0abc123    inet 10.147.20.1/24 brd 10.147.20.255 scope global zt0abc123",
	}, "\n") .. "\n"
	tunnelsm.setup({
		exec = function(cmd)
			if cmd:find("ip %-o %-4 addr show") then return mock_ip_out end
			return ""
		end,
		wg = {
			get = function()
				return {
					success = true, service_running = true, interface = "wg0",
					addresses = { "10.66.0.1/24" },
					peers = {
						{ name = "iPhone", tunnel_ip = "10.66.0.4", allowed_ips = { "10.66.0.4/32" }, online = true, endpoint = "112.81.77.8:54028" },
						{ name = "MacBook Pro", tunnel_ip = "10.66.0.2", allowed_ips = { "10.66.0.2/32" }, online = true, endpoint = "192.168.1.113:56611" },
					},
				}
			end,
		},
	})

	-- 33a. zora.tunnels.match_ingress()
	local now_t = 1700001000
	local m_wg = tunnelsm.match_ingress("10.66.0.4", now_t)
	local m_wg_loc = tunnelsm.match_ingress("10.66.0.2", now_t)
	local m_wg_self = tunnelsm.match_ingress("10.66.0.1", now_t)
	local m_wg_anon = tunnelsm.match_ingress("10.66.0.99", now_t)
	local m_ts = tunnelsm.match_ingress("100.64.0.9", now_t)
	local m_ts_self = tunnelsm.match_ingress("100.64.1.1", now_t)
	local m_zt = tunnelsm.match_ingress("10.147.20.5", now_t)
	local m_lan = tunnelsm.match_ingress("192.168.1.50", now_t)
	local m_pub = tunnelsm.match_ingress("8.8.8.8", now_t)
	check("zora.tunnels.match_ingress matches WG/TS/ZT peers with self_ip & is_local_endpoint and excludes router-self, LAN & public IPs",
		m_wg and m_wg.ingress == "wg" and m_wg.tag == "WG" and m_wg.name == "iPhone" and m_wg.online == true and m_wg.self_ip == "10.66.0.1"
		and m_wg.is_local_endpoint == false
		and m_wg_loc and m_wg_loc.ingress == "wg" and m_wg_loc.tag == "WG" and m_wg_loc.name == "MacBook Pro" and m_wg_loc.online == true and m_wg_loc.self_ip == "10.66.0.1"
		and m_wg_loc.is_local_endpoint == true
		and m_wg_self == nil
		and m_wg_anon and m_wg_anon.ingress == "wg" and m_wg_anon.tag == "WG" and m_wg_anon.name == "" and m_wg_anon.self_ip == "10.66.0.1"
		and m_wg_anon.is_local_endpoint == false
		and m_ts and m_ts.ingress == "tailscale" and m_ts.tag == "TS" and m_ts.self_ip == "100.64.1.1" and m_ts.is_local_endpoint == false
		and m_ts_self == nil
		and m_zt and m_zt.ingress == "zerotier" and m_zt.tag == "ZT" and m_zt.self_ip == "10.147.20.1" and m_zt.is_local_endpoint == false
		and m_lan == nil and m_pub == nil)

	-- 33b. traffic.poll() + trafficlive() accounts WG Honk proxy, direct WAN & remote WG->home LAN server; ignores home-LAN WG peer->LAN, WG->router self, outer UDP & LAN->LAN
	with_tmpdir(function(dir)
		local sdir = dir .. "/ingress_traffic"
		nfs.mkdirr(sdir)
		local ct_file = sdir .. "/nf_conntrack"
		local t0 = mk_ts(2026, 8, 1, 12, 0, 0)
		jsonm.save(sdir .. "/zora-lan.json", { ts = t0, ip = "192.168.1.5", prefix = "192.168.1." })
		jsonm.save(sdir .. "/limits.json", { rules = {} })

		local function write_ct(wan_u, wan_d, jf_u, jf_d, self_u, self_d, out_u, out_d, ll_u, ll_d, loc_jf_u, loc_jf_d, loc_wan_u, loc_wan_d)
			write_all(ct_file, table.concat({
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=1.1.1.1 sport=51234 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51234 packets=20 bytes=%d [ASSURED] mark=0 use=2", wan_u, wan_d),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=192.168.1.20 sport=51235 dport=8096 packets=10 bytes=%d src=192.168.1.20 dst=10.66.0.4 sport=8096 dport=51235 packets=20 bytes=%d [ASSURED] mark=0 use=2", jf_u, jf_d),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=192.168.1.5 sport=51236 dport=443 packets=10 bytes=%d src=192.168.1.5 dst=10.66.0.4 sport=443 dport=51236 packets=20 bytes=%d [ASSURED] mark=0 use=2", self_u, self_d),
				string.format("ipv4     2 udp     17 180 src=10.66.0.4 dst=10.66.0.1 sport=51237 dport=53 packets=10 bytes=%d src=10.66.0.1 dst=10.66.0.4 sport=53 dport=51237 packets=20 bytes=%d [ASSURED] mark=0 use=2", self_u, self_d),
				string.format("ipv4     2 udp     17 180 src=203.0.113.1 dst=198.51.100.2 sport=51820 dport=51820 packets=10 bytes=%d src=198.51.100.2 dst=203.0.113.1 sport=51820 dport=51820 packets=10 bytes=%d [ASSURED] mark=0 use=2", out_u, out_d),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=192.168.1.20 sport=51238 dport=8096 packets=10 bytes=%d src=192.168.1.20 dst=192.168.1.50 sport=8096 dport=51238 packets=20 bytes=%d [ASSURED] mark=0 use=2", ll_u, ll_d),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.2 dst=192.168.1.20 sport=52100 dport=8096 packets=10 bytes=%d src=192.168.1.20 dst=10.66.0.2 sport=8096 dport=52100 packets=20 bytes=%d [ASSURED] mark=0 use=2", loc_jf_u, loc_jf_d),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.20 dst=10.66.0.2 sport=44445 dport=55556 packets=10 bytes=%d src=10.66.0.2 dst=192.168.1.20 sport=55556 dport=44445 packets=20 bytes=%d [ASSURED] mark=0 use=2", loc_jf_d, loc_jf_u),
				string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.2 dst=8.8.8.8 sport=52101 dport=443 packets=10 bytes=%d src=8.8.8.8 dst=203.0.113.1 sport=443 dport=52101 packets=20 bytes=%d [ASSURED] mark=0 use=2", loc_wan_u, loc_wan_d),
			}, "\n") .. "\n")
		end

		trm.setup(make_mock_deps(sdir, {
			lan_prefix = function() return "192.168.1." end,
			NF_CONNTRACK = ct_file,
			wan_bytes_fn = function() return 0, 0 end,
			now_fn = function() return t0 + 10 end,
			match_ingress = function(ip, now) return tunnelsm.match_ingress(ip, now) end,
		}))

		write_ct(1000, 4000, 100, 5000, 1000, 2000, 1000, 1000, 1000, 1000, 500, 5000, 400, 1600)
		trm.poll(t0, {
			tcp = { { id = "wg-hk-1", network = "tcp", src = "10.66.0.4:52000", dst = "93.184.216.34:443", domain = "example.com", outbound = "Proxy", upload_bytes = 500, download_bytes = 1500 } },
			udp = {},
		})
		write_ct(3000, 12000, 300, 15000, 71000, 82000, 99999, 99999, 61000, 91000, 5500, 55000, 1400, 6600)
		trm.poll(t0 + 10, {
			tcp = { { id = "wg-hk-1", network = "tcp", src = "10.66.0.4:52000", dst = "93.184.216.34:443", domain = "example.com", outbound = "Proxy", upload_bytes = 3500, download_bytes = 11500 } },
			udp = {},
		})

		local tl = trm.trafficlive("today")
		local devs = by_key((tl and tl.devices) or {}, "ip")
		local wg_row = devs["10.66.0.4"]
		local loc_row = devs["10.66.0.2"]
		local wg_rates = trm.get_flow_rates() or {}
		local jf_rate = wg_rates["tcp|10.66.0.4:51235>192.168.1.20:8096"]
		local loc_wan_rate = wg_rates["tcp|10.66.0.2:52101>8.8.8.8:443"]
		-- Scheme A (Home WAN-exit direction): WG->1.1.1.1 adds du=2000, dd=8000;
		-- WG downloading 10000B from Home LAN 192.168.1.20 (200B request) leaves pppoe-wan as du+=10000, dd+=200.
		-- Local-endpoint WG peer (10.66.0.2): skips 10.66.0.2<->192.168.1.20 (zero WAN bytes), keeps 10.66.0.2->8.8.8.8 (du=1000, dd=5000).
		check("traffic.poll + trafficlive accounts remote WG->LAN (Scheme A), excludes local-endpoint WG->LAN while keeping local-endpoint WG->WAN, router self, outer UDP & LAN->LAN",
			wg_row ~= nil
			and wg_row.direct_up == 12000 and wg_row.direct_dn == 8200
			and wg_row.proxy_up == 3000 and wg_row.proxy_dn == 10000
			and jf_rate ~= nil and jf_rate.up_bps == 1000 and jf_rate.dn_bps == 20
			and wg_row.ingress == "wg" and wg_row.ingress_tag == "WG"
			and wg_row.name == "iPhone" and wg_row.online == true
			and loc_row ~= nil
			and loc_row.direct_up == 1000 and loc_row.direct_dn == 5000
			and loc_row.proxy_up == 0 and loc_row.proxy_dn == 0
			and loc_row.ingress == "wg" and loc_row.ingress_tag == "WG"
			and loc_row.name == "MacBook Pro" and loc_row.online == true
			and wg_rates["tcp|10.66.0.2:52100>192.168.1.20:8096"] == nil
			and wg_rates["tcp|10.66.0.2:55556>192.168.1.20:44445"] == nil
			and loc_wan_rate ~= nil and loc_wan_rate.up_bps == 100 and loc_wan_rate.dn_bps == 500
			and devs["203.0.113.1"] == nil and devs["198.51.100.2"] == nil
			and devs["192.168.1.5"] == nil and devs["10.66.0.1"] == nil
			and devs["192.168.1.50"] == nil and devs["192.168.1.20"] == nil)

		-- 33c. modules.liveflows() includes remote WG<->LAN (Scheme A + outbound=LAN) & local-endpoint WG->WAN; excludes local-endpoint WG<->LAN, router self, outer UDP & LAN->LAN
		local mdir = dir .. "/ingress_liveflows"
		nfs.mkdirr(mdir)
		local mct = mdir .. "/nf_conntrack"
		write_all(mct, table.concat({
			"ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=1.1.1.1 sport=51234 dport=443 packets=10 bytes=2000 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51234 packets=20 bytes=8000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=192.168.1.20 sport=51235 dport=8096 packets=10 bytes=200 src=192.168.1.20 dst=10.66.0.4 sport=8096 dport=51235 packets=20 bytes=10000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.20 dst=10.66.0.4 sport=44444 dport=55555 packets=10 bytes=6000 src=10.66.0.4 dst=192.168.1.20 sport=55555 dport=44444 packets=20 bytes=300 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.4 dst=192.168.1.5 sport=51236 dport=443 packets=10 bytes=4000 src=192.168.1.5 dst=10.66.0.4 sport=443 dport=51236 packets=20 bytes=4000 [ASSURED] mark=0 use=2",
			"ipv4     2 udp     17 180 src=10.66.0.4 dst=10.66.0.1 sport=51237 dport=53 packets=10 bytes=3000 src=10.66.0.1 dst=10.66.0.4 sport=53 dport=51237 packets=20 bytes=3000 [ASSURED] mark=0 use=2",
			"ipv4     2 udp     17 180 src=203.0.113.1 dst=198.51.100.2 sport=51820 dport=51820 packets=10 bytes=9000 src=198.51.100.2 dst=203.0.113.1 sport=51820 dport=51820 packets=10 bytes=9000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=192.168.1.20 sport=51238 dport=8096 packets=10 bytes=9000 src=192.168.1.20 dst=192.168.1.50 sport=8096 dport=51238 packets=20 bytes=9000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.2 dst=192.168.1.20 sport=52100 dport=8096 packets=10 bytes=300 src=192.168.1.20 dst=10.66.0.2 sport=8096 dport=52100 packets=20 bytes=25000 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.20 dst=10.66.0.2 sport=44445 dport=55556 packets=10 bytes=12000 src=10.66.0.2 dst=192.168.1.20 sport=55556 dport=44445 packets=20 bytes=400 [ASSURED] mark=0 use=2",
			"ipv4     2 tcp      6 431999 ESTABLISHED src=10.66.0.2 dst=8.8.8.8 sport=52101 dport=443 packets=10 bytes=1000 src=8.8.8.8 dst=203.0.113.1 sport=443 dport=52101 packets=20 bytes=5000 [ASSURED] mark=0 use=2",
		}, "\n") .. "\n")
		local mct_prev = mdir .. "/zora-traffic-ct.json"
		jsonm.save(mct_prev, {
			["tcp|10.66.0.4:51235>192.168.1.20:8096"] = { 100, 5000, now_t - 10 },
			["tcp|192.168.1.20:44444>10.66.0.4:55555"] = { 1000, 100, now_t - 10 },
		})
		modm.setup(make_mock_deps(mdir, {
			now_fn = function() return now_t end,
			NF_CONNTRACK = mct,
			HONK_SEEN = mdir .. "/missing-honk-seen.json",
			NF_CT = mct_prev,
			load_json_map = function(p, def)
				if p == "/tmp/zora-lan.json" then return { ts = now_t, ip = "192.168.1.5", prefix = "192.168.1." } end
				return jsonm.load(p, def)
			end,
			match_ingress = function(ip, now) return tunnelsm.match_ingress(ip, now) end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				fetch_connections = function()
					return {
						{ id = "wg-flow-1", src_ip = "10.66.0.4", src_port = 52000, dst_ip = "93.184.216.34", dst_port = 443, network = "tcp", domain = "example.com", outbound = "Proxy", node = "JP-01", up = 3000, dn = 10000, is_direct = false, is_final = false },
						{ id = "lan-flow-1", src_ip = "192.168.1.10", src_port = 50000, dst_ip = "93.184.216.35", dst_port = 443, network = "tcp", domain = "lan.example", outbound = "Proxy", node = "JP-01", up = 1000, dn = 2000, is_direct = false, is_final = false },
					}
				end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local lf = modm.liveflows(30, "all", "")
		local fl = (lf and lf.flows) or {}
		local f_wg_hk, f_wg_ct, f_wg_jf, f_wg_jf_in, f_wg_rself, f_wg_tself, f_outer, f_lan_lan, f_lan, f_loc_jf, f_loc_jf_in, f_loc_wan
		for _, r in ipairs(fl) do
			if r.src_ip == "10.66.0.4" and r.dst_ip == "93.184.216.34" then f_wg_hk = r
			elseif r.src_ip == "10.66.0.4" and r.dst_ip == "1.1.1.1" then f_wg_ct = r
			elseif r.src_ip == "10.66.0.4" and r.dst_ip == "192.168.1.20" and r.dst_port == 8096 then f_wg_jf = r
			elseif r.src_ip == "10.66.0.4" and r.dst_ip == "192.168.1.20" and r.dst_port == 44444 then f_wg_jf_in = r
			elseif r.src_ip == "10.66.0.4" and r.dst_ip == "192.168.1.5" then f_wg_rself = r
			elseif r.src_ip == "10.66.0.4" and r.dst_ip == "10.66.0.1" then f_wg_tself = r
			elseif r.src_ip == "10.66.0.2" and r.dst_ip == "192.168.1.20" and r.dst_port == 8096 then f_loc_jf = r
			elseif r.src_ip == "10.66.0.2" and r.dst_ip == "192.168.1.20" and r.dst_port == 44445 then f_loc_jf_in = r
			elseif r.src_ip == "10.66.0.2" and r.dst_ip == "8.8.8.8" then f_loc_wan = r
			elseif r.src_ip == "203.0.113.1" or r.dst_ip == "198.51.100.2" then f_outer = r
			elseif r.src_ip == "192.168.1.50" and r.dst_ip == "192.168.1.20" then f_lan_lan = r
			elseif r.src_ip == "192.168.1.10" then f_lan = r end
		end
		check("modules.liveflows aligns remote WG<->LAN (Scheme A + outbound=LAN), keeps local-endpoint WG->WAN, excludes local-endpoint WG<->LAN, router self, outer UDP & LAN->LAN",
			#fl == 6
			and f_wg_hk and f_wg_hk.dev_name == "iPhone" and f_wg_hk.ingress == "wg" and f_wg_hk.ingress_tag == "WG"
			and f_wg_ct and f_wg_ct.dev_name == "iPhone" and f_wg_ct.ingress == "wg" and f_wg_ct.ingress_tag == "WG"
			and f_wg_ct.up == 2000 and f_wg_ct.dn == 8000 and f_wg_ct.outbound == "direct"
			and f_wg_jf and f_wg_jf.dev_name == "iPhone" and f_wg_jf.ingress == "wg" and f_wg_jf.ingress_tag == "WG"
			and f_wg_jf.up == 10000 and f_wg_jf.dn == 200 and f_wg_jf.outbound == "LAN"
			and f_wg_jf.up_bps == 500 and f_wg_jf.dn_bps == 10
			and f_wg_jf_in and f_wg_jf_in.up == 6000 and f_wg_jf_in.dn == 300 and f_wg_jf_in.outbound == "LAN"
			and f_wg_jf_in.up_bps == 500 and f_wg_jf_in.dn_bps == 20
			and f_loc_jf == nil and f_loc_jf_in == nil
			and f_loc_wan and f_loc_wan.dev_name == "MacBook Pro" and f_loc_wan.ingress == "wg" and f_loc_wan.ingress_tag == "WG"
			and f_loc_wan.up == 1000 and f_loc_wan.dn == 5000 and f_loc_wan.outbound == "direct"
			and f_wg_rself == nil and f_wg_tself == nil and f_outer == nil and f_lan_lan == nil
			and f_lan and f_lan.ingress == "" and f_lan.ingress_tag == "")
	end)
	tunnelsm.setup({})
end

-- ---------- 34. Custom device icon storage (customiconsget / customiconset) & XSS-proof SVG validator ----------
do
	-- 34a. Registration in zora.core RPC schema, HANDLERS, IDX.custom_icons_file, and both ACL files
	local lt = core_list()
	check("customiconsget and customiconset are registered in zora.core RPC schema",
		type(lt) == "table" and type(lt.customiconsget) == "table" and type(lt.customiconset) == "table"
		and lt.customiconset.key == "" and lt.customiconset.label == "" and lt.customiconset.bg == ""
		and lt.customiconset.stroke == "" and lt.customiconset.body == "" and lt.customiconset.vb == "")
	check("zora.core wires IDX.custom_icons_file and HANDLERS for customiconsget/customiconset",
		H.core_src:find('IDX.custom_icons_file = STATE_DIR .. "/custom_icons.json"', 1, true) ~= nil
		and H.core_src:find("customiconsget     = { f = function() return methods.customiconsget() end }", 1, true) ~= nil
		and H.core_src:find("customiconset      = { f = function() return methods.customiconset(req.key, req.label, req.bg, req.stroke, req.body, req.vb) end", 1, true) ~= nil)
	check("customiconsget (read) and customiconset (write) are granted in both ACL files",
		acl_has("read", "customiconsget") and acl_has("write", "customiconset"))
	check("iconsearch is registered in zora.core RPC schema, HANDLERS, and both read ACL files",
		type(lt) == "table" and type(lt.iconsearch) == "table"
		and lt.iconsearch.q == "" and lt.iconsearch.limit == ""
		and H.core_src:find('iconsearch         = { f = function() return methods.iconsearch(req.q, req.limit) end, arrays = { "icons" } }', 1, true) ~= nil
		and acl_has("read", "iconsearch"))

	-- 34b. Harness tests for deviceiconset 64-char limit, IDX.valid_svg_body, customiconsget & customiconset
	with_tmpdir(function(dir)
		local ci_s = extract_core_slice(H.core_src, "function methods.deviceiconset(", "\n-- Called from the init script at boot:")
		check("zora.core custom icon block located for harness", ci_s ~= nil)
		if ci_s then
			local dev_p, cust_p = dir .. "/device_icons.json", dir .. "/custom_icons.json"
			local ci_ld, ci_err = compile_harness("zora_customicons_harness", ci_s .. "\nreturn methods, IDX\n", {
				methods = {}, IDX = { dev_icons_file = dev_p, custom_icons_file = cust_p },
				normalize_mac = netm.normalize_mac,
				lock_acquire = jsonm.lock, lock_release = jsonm.unlock,
				load_json_map = jsonm.load, save_json_map = jsonm.save,
				fs = { unlink = function() end }, ok = ok_fn, err = err_fn,
			})
			check("zora.core custom icon block compiles cleanly under Lua 5.1", ci_ld ~= nil and ci_err == nil)
			if ci_ld then
				local m, hidx = ci_ld()
				local long_ext = "ext-mdi-air-conditioner-smart-livingroom" -- 40 chars
				local r_ext = m.deviceiconset("aa:bb:cc:dd:ee:02", long_ext)
				check("deviceiconset accepts 40-char ext-mdi-air-conditioner keys",
					#long_ext == 40 and r_ext and r_ext.success and r_ext.icon == long_ext
					and m.deviceiconset("aa:bb:cc:dd:ee:02", "ext-mdi-air-conditioner").success == true)

				local valid_svg = '<path d="M0 0h24v24H0z"/><circle cx="12" cy="12" r="4"/>'
				check("IDX.valid_svg_body accepts clean SVG geometry",
					hidx.valid_svg_body(valid_svg) == true
					and hidx.valid_svg_body('<g stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="1" width="10" height="10"/><line x1="0" y1="0" x2="5" y2="5"/><polyline points="0,0 4,4"/><polygon points="0,0 4,4 0,4"/><ellipse cx="6" cy="6" rx="2" ry="3"/></g>') == true)

				check("IDX.valid_svg_body rejects script, onclick, javascript:, image, use, foreignObject, style=, and >4096B",
					hidx.valid_svg_body('<script>alert(1)</script>') == false
					and hidx.valid_svg_body('<path d="M0 0" onclick="alert(1)"/>') == false
					and hidx.valid_svg_body('<path d="M0 0" OnLoad = "x()"/>') == false
					and hidx.valid_svg_body('<a href="javascript:alert(1)"><path d="M0 0"/></a>') == false
					and hidx.valid_svg_body('<image href="https://evil.example/x.png"/>') == false
					and hidx.valid_svg_body('<use xlink:href="#x"/>') == false
					and hidx.valid_svg_body('<foreignObject><div/></foreignObject>') == false
					and hidx.valid_svg_body('<path d="M0 0" style="fill:red"/>') == false
					and hidx.valid_svg_body('<path d="M0 0" style = "fill:red"/>') == false
					and hidx.valid_svg_body('<!-- comment --><path d="M0 0"/>') == false
					and hidx.valid_svg_body('<?xml version="1.0"?><path d="M0 0"/>') == false
					and hidx.valid_svg_body('<svg><path d="M0 0"/></svg>') == false
					and hidx.valid_svg_body(string.rep('<path d="M0 0"/>', 300)) == false
					and hidx.valid_svg_body('') == false)

				local r_save = m.customiconset("ext-mdi-air-conditioner", "  " .. string.rep("A", 50) .. "  ", "", "true", valid_svg, "")
				local r_get = m.customiconsget()
				check("customiconset saves validated icon with defaults/trim and customiconsget returns it",
					r_save and r_save.success and r_save.key == "ext-mdi-air-conditioner"
					and r_save.icon.bg == "#2C2C2E" and r_save.icon.vb == "0 0 24 24"
					and r_save.icon.stroke == true and #r_save.icon.label == 40
					and r_get and r_get.success and r_get.icons["ext-mdi-air-conditioner"] ~= nil)

				check("customiconset rejects bad keys, bad bg, bad viewBox, and unsafe SVG body",
					m.customiconset("mdi-bad", "Bad", "#112233", "0", valid_svg, "0 0 24 24").success == false
					and m.customiconset("ext-ok", "BadBg", "red", "0", valid_svg, "0 0 24 24").success == false
					and m.customiconset("ext-ok", "BadVb", "#112233", "0", valid_svg, "0 0 24").success == false
					and m.customiconset("ext-ok", "Xss", "#112233", "0", '<script>alert(1)</script>', "0 0 24 24").success == false)

				local r_del = m.customiconset("ext-mdi-air-conditioner", "", "", "", "", "")
				local r_get2 = m.customiconsget()
				check("customiconset deletes icon when body is empty string",
					r_del and r_del.success and r_del.deleted == true
					and r_get2 and r_get2.success and r_get2.icons["ext-mdi-air-conditioner"] == nil)

				-- Verify 128-icon cap and in-place update allowance
				local seed = {}
				for i = 1, 128 do seed["ext-cap-" .. i] = { label = "x", bg = "#2C2C2E", stroke = false, body = valid_svg, vb = "0 0 24 24" } end
				jsonm.save(cust_p, seed)
				check("customiconset enforces 128-icon cap for new keys while allowing updates to existing keys",
					m.customiconset("ext-cap-129", "New", "#2C2C2E", "0", valid_svg, "0 0 24 24").success == false
					and m.customiconset("ext-cap-1", "Updated", "#112233", "1", valid_svg, "0 0 24 24").success == true)

				-- 34c. methods.iconsearch sanitization, alias resolution, filtering & error path
				local fetched_urls = {}
				hidx.icon_fetch = function(url)
					fetched_urls[#fetched_urls + 1] = url
					if url:find("/search?", 1, true) then
						return { icons = { "lucide:wifi", "mdi:router-wireless", "mdi:router-alias", "evil:hack", "mdi:bad;cmd", "simple-icons:apple" } }
					elseif url:find("/lucide.json?", 1, true) then
						return { width = 24, height = 24, icons = { wifi = { body = '<path d="M1 1"/>' } } }
					elseif url:find("/mdi.json?", 1, true) then
						return {
							width = 24, height = 24,
							icons = { ["router-wireless"] = { body = '<path d="M2 2"/>', width = 24, height = 24 } },
							aliases = { ["router-alias"] = { parent = "router-wireless" } },
						}
					elseif url:find("/simple-icons.json?", 1, true) then
						return { width = 24, height = 24, icons = { apple = { body = string.rep("x", 4100) } } }
					end
					return nil
				end
				local r_empty = m.iconsearch("!!!;;;$$$", 10)
				local r_long = m.iconsearch(string.rep("a", 65), 10)
				local r_ok = m.iconsearch("  wi-fi; $(rm)  home ", 10)
				check("iconsearch rejects empty/oversized queries and sanitizes/resolves icons + aliases while dropping >4096B",
					r_empty and r_empty.success and #r_empty.icons == 0
					and r_long and r_long.success and #r_long.icons == 0
					and r_ok and r_ok.success and r_ok.query == "wi-fi rm home"
					and #r_ok.icons == 3
					and r_ok.icons[1].prefix == "lucide" and r_ok.icons[1].name == "wifi"
					and r_ok.icons[2].prefix == "mdi" and r_ok.icons[2].name == "router-wireless"
					and r_ok.icons[3].prefix == "mdi" and r_ok.icons[3].name == "router-alias"
					and r_ok.icons[3].body == '<path d="M2 2"/>'
					and fetched_urls[1]:find("query=wi-fi%20rm%20home&prefixes=lucide,mdi,simple-icons&limit=32", 1, true) ~= nil)

				hidx.icon_fetch = function() return nil end
				local r_err = m.iconsearch("wifi", 5)
				check("iconsearch returns clean error when iconify is unreachable",
					r_err and r_err.success == false and r_err.error == "iconify unreachable")
			end
		end
	end)
end

-- ---------- 35. Multi-VLAN / Multi-Subnet LAN Support ----------
do
	local utilm = require "zora.util"

	-- 35a. zora.util + zora.net Multi-LAN Discovery
	check("util.netmask_to_plen converts /24, /22, /25, /16 and rejects non-contiguous masks",
		utilm.netmask_to_plen("255.255.255.0") == 24
		and utilm.netmask_to_plen("255.255.252.0") == 22
		and utilm.netmask_to_plen("255.255.255.128") == 25
		and utilm.netmask_to_plen("255.255.0.0") == 16
		and utilm.netmask_to_plen("255.0.255.0") == nil)

	local excl_ok = true
	for _, d in ipairs({ "lo", "pppoe-wan", "wg0", "tailscale0", "zt0", "docker0", "veth123", "dae0", "ifb-pppoe-wan" }) do
		if not netm.is_excluded_lan_dev(d) then excl_ok = false end
	end
	local allow_ok = true
	for _, d in ipairs({ "br-lan", "br-lan.10", "br-iot", "br-guest", "eth2.20" }) do
		if netm.is_excluded_lan_dev(d) then allow_ok = false end
	end
	check("net.is_excluded_lan_dev rejects non-LAN/virtual devs and allows LAN/VLAN bridges",
		excl_ok and allow_ok)

	local topo_ts = 1700000000
	local multi_topo = netm.build_lan_topology({
		{ dev = "br-lan",    ip = "192.168.1.5",    plen = 24 },
		{ dev = "br-lan.10", ip = "10.10.0.1",      plen = 22 },
		{ dev = "br-iot",    ip = "192.168.50.129", plen = 25 },
	}, { ts = topo_ts })

	check("net.is_lan_client_ip matches all 3 subnets (/24, /22, /25) and rejects out-of-range, router IPs & public IPs",
		netm.is_lan_client_ip("192.168.1.50", multi_topo) == true
		and netm.is_lan_client_ip("10.10.3.200", multi_topo) == true
		and netm.is_lan_client_ip("192.168.50.200", multi_topo) == true
		and netm.is_lan_client_ip("192.168.50.10", multi_topo) == false
		and netm.is_lan_client_ip("192.168.1.5", multi_topo) == false
		and netm.is_lan_client_ip("10.10.0.1", multi_topo) == false
		and netm.is_lan_client_ip("192.168.50.129", multi_topo) == false
		and netm.is_lan_client_ip("8.8.8.8", multi_topo) == false)

	local lpm_topo = netm.build_lan_topology({
		{ dev = "br-lan.10",  ip = "10.10.0.1", plen = 22 },
		{ dev = "br-lan.103", ip = "10.10.3.1", plen = 24 },
	}, { ts = topo_ts })
	check("net.dev_for_ip resolves exact LAN device across VLANs including longest-prefix match",
		netm.dev_for_ip("192.168.1.50", multi_topo) == "br-lan"
		and netm.dev_for_ip("10.10.3.200", multi_topo) == "br-lan.10"
		and netm.dev_for_ip("192.168.50.200", multi_topo) == "br-iot"
		and netm.dev_for_ip("192.168.50.10", multi_topo) == nil
		and netm.dev_for_ip("10.10.3.200", lpm_topo) == "br-lan.103"
		and netm.dev_for_ip("10.10.1.200", lpm_topo) == "br-lan.10")

	local cidrs = netm.lan_cidrs(multi_topo)
	check("net.lan_cidrs returns canonical multi-VLAN CIDRs in order",
		type(cidrs) == "table" and #cidrs == 3
		and cidrs[1] == "192.168.1.0/24"
		and cidrs[2] == "10.10.0.0/22"
		and cidrs[3] == "192.168.50.128/25")

	-- 35b. zora.traffic Multi-VLAN accounting & limit nft generation
	with_tmpdir(function(dir)
		netm.setup({ lan_topology = multi_topo, lan_cache = false })
		local ok_35b, err_35b = pcall(function()
			local t0 = mk_ts(2026, 8, 1, 12, 0, 0)
			local ct_file = dir .. "/nf_conntrack"
			local lim_nft = dir .. "/92-zora-limit.nft"
			jsonm.save(dir .. "/limits.json", { rules = {} })
			local function write_ct(lan_u, lan_d, v22_u, v22_d, iot_u, iot_d, r1_u, r2_u, r3_u, iv_u, iv_d)
				write_all(ct_file, table.concat({
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51001 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51001 packets=20 bytes=%d [ASSURED] mark=0 use=2", lan_u, lan_d),
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.10.3.200 dst=8.8.8.8 sport=51002 dport=443 packets=10 bytes=%d src=8.8.8.8 dst=203.0.113.1 sport=443 dport=51002 packets=20 bytes=%d [ASSURED] mark=0 use=2", v22_u, v22_d),
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.50.200 dst=9.9.9.9 sport=51003 dport=443 packets=10 bytes=%d src=9.9.9.9 dst=203.0.113.1 sport=443 dport=51003 packets=20 bytes=%d [ASSURED] mark=0 use=2", iot_u, iot_d),
					-- All 3 router gateway IPs must be excluded
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.5 dst=1.1.1.1 sport=52001 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=52001 packets=10 bytes=%d [ASSURED] mark=0 use=2", r1_u, r1_u),
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=10.10.0.1 dst=1.1.1.1 sport=52002 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=52002 packets=10 bytes=%d [ASSURED] mark=0 use=2", r2_u, r2_u),
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.50.129 dst=1.1.1.1 sport=52003 dport=443 packets=10 bytes=%d src=1.1.1.1 dst=203.0.113.1 sport=443 dport=52003 packets=10 bytes=%d [ASSURED] mark=0 use=2", r3_u, r3_u),
					-- Inter-VLAN LAN-to-LAN traffic must be ignored
					string.format("ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=10.10.3.200 sport=53001 dport=8080 packets=10 bytes=%d src=10.10.3.200 dst=192.168.1.50 sport=8080 dport=53001 packets=10 bytes=%d [ASSURED] mark=0 use=2", iv_u, iv_d),
				}, "\n") .. "\n")
			end

			trm.setup(make_mock_deps(dir, {
				lan_topology = multi_topo,
				NF_CONNTRACK = ct_file,
				LIMIT_NFT = lim_nft,
				wan_bytes_fn = function() return 0, 0 end,
				now_fn = function() return t0 + 10 end,
				-- Even with match_ingress active, VLAN clients must stay LAN (ingress == "")
				match_ingress = function(ip)
					if ip == "10.10.3.200" or ip == "192.168.50.200" then
						return { ingress = "wg", tag = "WG", name = "MisclassifiedTunnel", online = true }
					end
					return nil
				end,
			}))

			write_ct(1000, 2000, 1000, 3000, 500, 1500, 100, 100, 100, 1000, 1000)
			trm.poll(t0, {
				tcp = {
					{ id = "mv-hk-1", network = "tcp", src = "10.10.3.200:54001", dst = "93.184.216.34:443", domain = "vlan.example", outbound = "Proxy", upload_bytes = 500, download_bytes = 1000 },
					{ id = "mv-hk-r", network = "tcp", src = "10.10.0.1:54002", dst = "93.184.216.34:443", domain = "router.example", outbound = "Proxy", upload_bytes = 500, download_bytes = 1000 },
				},
				udp = {},
			})
			write_ct(3000, 8000, 4000, 13000, 2500, 9500, 9000, 9000, 9000, 51000, 61000)
			trm.poll(t0 + 10, {
				tcp = {
					{ id = "mv-hk-1", network = "tcp", src = "10.10.3.200:54001", dst = "93.184.216.34:443", domain = "vlan.example", outbound = "Proxy", upload_bytes = 2500, download_bytes = 9000 },
					{ id = "mv-hk-r", network = "tcp", src = "10.10.0.1:54002", dst = "93.184.216.34:443", domain = "router.example", outbound = "Proxy", upload_bytes = 5500, download_bytes = 9000 },
				},
				udp = {},
			})

			local tl = trm.trafficlive("today")
			local devs = by_key((tl and tl.devices) or {}, "ip")
			local d_lan, d_v22, d_iot = devs["192.168.1.50"], devs["10.10.3.200"], devs["192.168.50.200"]
			check("traffic.poll + trafficlive tracks all 3 VLANs with ingress=='' and excludes router IPs & inter-VLAN traffic",
				d_lan ~= nil and d_lan.direct_up == 2000 and d_lan.direct_dn == 6000 and d_lan.ingress == ""
				and d_v22 ~= nil and d_v22.direct_up == 3000 and d_v22.direct_dn == 10000
				and d_v22.proxy_up == 2000 and d_v22.proxy_dn == 8000 and d_v22.ingress == ""
				and d_iot ~= nil and d_iot.direct_up == 2000 and d_iot.direct_dn == 8000 and d_iot.ingress == ""
				and devs["192.168.1.5"] == nil and devs["10.10.0.1"] == nil and devs["192.168.50.129"] == nil)

			local r_gw1, r_gw2, r_gw3, r_ok1, r_ok2, nft_txt
			with_sys({ call = function() return 0 end }, function()
				r_gw1 = trm.limitset("192.168.1.5", "", 10, 10, 0, "", "", "", true, "gw1")
				r_gw2 = trm.limitset("10.10.0.1", "", 10, 10, 0, "", "", "", true, "gw2")
				r_gw3 = trm.limitset("192.168.50.129", "", 10, 10, 0, "", "", "", true, "gw3")
				r_ok1 = trm.limitset("10.10.3.200", "", 5, 10, 0, "", "", "", true, "vlan10")
				r_ok2 = trm.limitset("192.168.50.200", "", 2, 4, 0, "", "", "", true, "iot")
				nft_txt = read_all(lim_nft) or ""
			end)
			check("traffic.limitset rejects all 3 router gateway IPs and build_limit_nft emits multi-LAN iifname/oifname & router IP sets",
				r_gw1 and r_gw1.success == false
				and r_gw2 and r_gw2.success == false
				and r_gw3 and r_gw3.success == false
				and r_ok1 and r_ok1.success == true
				and r_ok2 and r_ok2.success == true
				and nft_txt:find('iifname { "br-lan", "br-lan.10", "br-iot" }', 1, true) ~= nil
				and nft_txt:find('oifname { "br-lan", "br-lan.10", "br-iot" }', 1, true) ~= nil
				and nft_txt:find("ip daddr != { 10.10.0.1, 192.168.1.5, 192.168.50.129 }", 1, true) ~= nil
				and nft_txt:find("ip saddr != { 10.10.0.1, 192.168.1.5, 192.168.50.129 }", 1, true) ~= nil
				and nft_txt:find("ip saddr 10.10.3.200", 1, true) ~= nil
				and nft_txt:find("ip daddr 192.168.50.200", 1, true) ~= nil)

			-- 35c. zora.modules.liveflows Multi-VLAN
			local mdir = dir .. "/mv_liveflows"
			nfs.mkdirr(mdir)
			local mct = mdir .. "/nf_conntrack"
			write_all(mct, table.concat({
				"ipv4     2 tcp      6 431999 ESTABLISHED src=10.10.3.200 dst=8.8.8.8 sport=55001 dport=443 packets=10 bytes=2000 src=8.8.8.8 dst=203.0.113.1 sport=443 dport=55001 packets=20 bytes=6000 [ASSURED] mark=0 use=2",
				"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.50.200 dst=9.9.9.9 sport=55002 dport=443 packets=10 bytes=1000 src=9.9.9.9 dst=203.0.113.1 sport=443 dport=55002 packets=20 bytes=4000 [ASSURED] mark=0 use=2",
				"ipv4     2 tcp      6 431999 ESTABLISHED src=10.10.0.1 dst=1.1.1.1 sport=55003 dport=443 packets=10 bytes=3000 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=55003 packets=20 bytes=3000 [ASSURED] mark=0 use=2",
				"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.50.129 dst=1.1.1.1 sport=55004 dport=443 packets=10 bytes=3000 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=55004 packets=20 bytes=3000 [ASSURED] mark=0 use=2",
				"ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=10.10.3.200 sport=55005 dport=8080 packets=10 bytes=9000 src=10.10.3.200 dst=192.168.1.50 sport=8080 dport=55005 packets=20 bytes=9000 [ASSURED] mark=0 use=2",
			}, "\n") .. "\n")

			modm.setup(make_mock_deps(mdir, {
				now_fn = function() return topo_ts + 20 end,
				lan_topology = multi_topo,
				NF_CONNTRACK = mct,
				HONK_SEEN = mdir .. "/missing-honk-seen.json",
				NF_CT = mdir .. "/missing-nf-ct.json",
				proxy = {
					detect = function() return { engine = "honk", label = "Honk" } end,
					fetch_connections = function()
						return {
							{ id = "lf-v22", src_ip = "10.10.3.200", src_port = 56001, dst_ip = "93.184.216.34", dst_port = 443, network = "tcp", domain = "v22.example", outbound = "Proxy", node = "HK-01", up = 1500, dn = 4500, is_direct = false, is_final = false },
							{ id = "lf-iot", src_ip = "192.168.50.200", src_port = 56002, dst_ip = "93.184.216.35", dst_port = 443, network = "tcp", domain = "iot.example", outbound = "Proxy", node = "HK-01", up = 800, dn = 2400, is_direct = false, is_final = false },
							{ id = "lf-gw", src_ip = "10.10.0.1", src_port = 56003, dst_ip = "93.184.216.36", dst_port = 443, network = "tcp", domain = "gw.example", outbound = "Proxy", node = "HK-01", up = 999, dn = 999, is_direct = false, is_final = false },
						}
					end,
					probe_proxy_latency = function() return nil end,
				},
			}))

			local lf = modm.liveflows(30, "all", "")
			local fl = (lf and lf.flows) or {}
			local f_hk_v22, f_hk_iot, f_ct_v22, f_ct_iot, f_gw, f_iv
			for _, r in ipairs(fl) do
				if r.src_ip == "10.10.3.200" and r.dst_ip == "93.184.216.34" then f_hk_v22 = r
				elseif r.src_ip == "192.168.50.200" and r.dst_ip == "93.184.216.35" then f_hk_iot = r
				elseif r.src_ip == "10.10.3.200" and r.dst_ip == "8.8.8.8" then f_ct_v22 = r
				elseif r.src_ip == "192.168.50.200" and r.dst_ip == "9.9.9.9" then f_ct_iot = r
				elseif r.src_ip == "10.10.0.1" or r.src_ip == "192.168.50.129" or r.src_ip == "192.168.1.5" then f_gw = r
				elseif r.src_ip == "192.168.1.50" and r.dst_ip == "10.10.3.200" then f_iv = r
				end
			end
			check("modules.liveflows includes Honk & direct WAN flows from /22 & /25 VLANs and excludes router IPs & inter-VLAN local traffic",
				f_hk_v22 ~= nil and f_hk_v22.domain == "v22.example" and f_hk_v22.ingress == ""
				and f_hk_iot ~= nil and f_hk_iot.domain == "iot.example" and f_hk_iot.ingress == ""
				and f_ct_v22 ~= nil and f_ct_v22.is_direct == true and f_ct_v22.ingress == ""
				and f_ct_iot ~= nil and f_ct_iot.is_direct == true and f_ct_iot.ingress == ""
				and f_gw == nil and f_iv == nil)
		end)
		trm.setup({})
		netm.setup({ reset = true })
		if not ok_35b then error(err_35b, 0) end
	end)

	-- 35d. zora.dnslearn.parse_frame SLL2 (linktype == 276) + ifindex filtering & 802.1Q tag
	local function be16(n) return string.char(math.floor(n / 256) % 256, n % 256) end
	local function be32(n)
		local b1 = math.floor(n / 16777216) % 256
		local b2 = math.floor(n / 65536) % 256
		local b3 = math.floor(n / 256) % 256
		local b4 = n % 256
		return string.char(b1, b2, b3, b4)
	end
	local qname = string.char(3) .. "api" .. string.char(7) .. "example" .. string.char(3) .. "com" .. string.char(0)
	local dnshdr = be16(0x4321) .. be16(0x8180) .. be16(1) .. be16(1) .. be16(0) .. be16(0)
	local ans = string.char(0xc0, 0x0c) .. be16(1) .. be16(1) .. be32(60) .. be16(4) .. string.char(93, 184, 216, 34)
	local pay = dnshdr .. qname .. be16(1) .. be16(1) .. ans
	local udp = be16(53) .. be16(53000) .. be16(8 + #pay) .. be16(0)
	local ip4 = string.char(0x45, 0x00) .. be16(20 + #udp + #pay) .. be16(1) .. be16(0)
		.. string.char(64, 17, 0, 0) .. string.char(10, 10, 0, 1) .. string.char(10, 10, 3, 200)

	local sll2_plain = be16(0x0800) .. be16(0) .. be32(7) .. string.rep("\0", 12) .. ip4 .. udp .. pay
	local n_ok, i_ok = dnslearn.parse_frame(sll2_plain, 276, { [7] = true })
	local n_2arg, i_2arg = dnslearn.parse_frame(sll2_plain, 276)
	local n_deny, i_deny = dnslearn.parse_frame(sll2_plain, 276, { [9] = true })
	check("dnslearn.parse_frame decodes SLL2 (linktype=276) when ifindex allowed and drops non-LAN ifindexes",
		type(n_ok) == "table" and n_ok[1] == "api.example.com"
		and type(i_ok) == "table" and i_ok[1] == "93.184.216.34"
		and type(n_2arg) == "table" and n_2arg[1] == "api.example.com"
		and type(i_2arg) == "table" and i_2arg[1] == "93.184.216.34"
		and n_deny == nil and i_deny == nil)

	local sll2_vlan = be16(0x8100) .. be16(0) .. be32(7) .. string.rep("\0", 12) .. be16(10) .. be16(0x0800) .. ip4 .. udp .. pay
	local nv_ok, iv_ok = dnslearn.parse_frame(sll2_vlan, 276, { [7] = true })
	local nv_deny, iv_deny = dnslearn.parse_frame(sll2_vlan, 276, { [9] = true })
	check("dnslearn.parse_frame decodes 802.1Q-tagged SLL2 (0x8100) and enforces allow_ifindexes",
		type(nv_ok) == "table" and nv_ok[1] == "api.example.com"
		and type(iv_ok) == "table" and iv_ok[1] == "93.184.216.34"
		and nv_deny == nil and iv_deny == nil)
end

-- ---------- 36. Daemon Phase 0 + Phase 1 Performance & Integration Regressions ----------
do
	local utilm = require "zora.util"
	local wgm = require "zora.wg"
	local tunnelsm = require "zora.tunnels"

	-- 36a. util.ubus_call("zora.core", ...) self-call deadlock guard
	local u_res, u_err = utilm.ubus_call("zora.core", "status", {})
	local u_bad, u_berr = utilm.ubus_call("", "status", {})
	check("util.ubus_call rejects zora.core self-call with nil, 'self_call'",
		u_res == nil and u_err == "self_call" and u_bad == nil and u_berr == "invalid_args")

	-- 36b. domains.load_meta().feed_counts + lazy collect_hits skipping domains.json parse on 0 new DNS log lines
	with_tmpdir(function(dir)
		local ddir = dir .. "/dom_meta"
		nfs.mkdirr(ddir)
		local dom_f = ddir .. "/domains.json"
		local t0 = 1798300000
		jsonm.save_features(ddir, "full")
		jsonm.save_storage_policy(ddir, { dnshits_days = 30 })
		jsonm.save(ddir .. "/feeds.json", { seq = 2, feeds = { { id = 1, name = "Ads1" }, { id = 2, name = "Ads2" } } })

		local log_lines = { dns_log(t0 - 15, 301, "192.168.1.30", "ad1.example.com") }
		local dom_reads = 0
		local orig_load_cached = jsonm.load_cached
		local ok_36b, err_36b = pcall(function()
			with_sys({ exec = function(cmd) return (type(cmd) == "string" and cmd:find("logqueries", 1, true)) and "1\n" or "" end }, function()
				domm.setup(make_mock_deps(ddir, {
					serversfile_ok = true, upstream = "1.1.1.1",
					now_fn = function() return t0 end,
					fetch_dns_log_lines = function() return log_lines end,
					load_json_map = function(p, def)
						if p == dom_f then dom_reads = dom_reads + 1 end
						return jsonm.load(p, def)
					end,
				}))
				domm.save({
					enabled = true, paused_until = 0,
					names = {
						["ad1.example.com"] = "1",
						["ad2.example.com"] = "1",
						["ad3.example.com"] = { source = "feed", feed = "2" },
						["man.example.com"] = { source = "manual", note = "manual" },
					},
					allow = {},
				})
				local meta = domm.load_meta(t0)
				check("domains.load_meta computes per-feed feed_counts and manual/feed totals",
					type(meta) == "table" and meta.count == 4 and meta.manual_count == 1 and meta.feed_count == 3
					and type(meta.feed_counts) == "table" and meta.feed_counts["1"] == 2 and meta.feed_counts["2"] == 1)

				-- First collect_hits advances cursor past line 1
				local added1 = domm.collect_hits(t0)
				-- Spy on jsonm.load_cached for domains.json during second call with 0 new log lines
				dom_reads = 0
				jsonm.load_cached = function(p, def)
					if p == dom_f then dom_reads = dom_reads + 1 end
					return orig_load_cached(p, def)
				end
				local added2 = domm.collect_hits(t0 + 10)
				check("domains.collect_hits skips parsing domains.json when 0 new DNS log lines exist",
					added1 == 1 and added2 == 0 and dom_reads == 0)
			end)
		end)
		jsonm.load_cached = orig_load_cached
		if not ok_36b then error(err_36b, 0) end
	end)

	-- 36c. feeds.feedlist() uses load_domains_meta + load_apps_summary without calling load_domains/load_apps + feeds.has_due_feeds
	with_tmpdir(function(dir)
		local fdir = dir .. "/feeds_meta"
		nfs.mkdirr(fdir)
		jsonm.save(fdir .. "/feeds.json", {
			seq = 3,
			feeds = {
				{ id = 1, name = "DomFeed", url = "https://example.com/d.txt", kind = "domain", enabled = true, interval = 86400, last = 1000 },
				{ id = 2, name = "AppFeed", url = "https://example.com/a.dat", kind = "geosite", enabled = true, interval = 86400, last = 1000 },
				{ id = 3, name = "IpFeed", url = "https://example.com/i.txt", kind = "ip", enabled = true, interval = 3600, last = 1000 },
			},
		})
		local meta_calls, sum_calls, full_dom_calls, full_app_calls = 0, 0, 0, 0
		feedm.setup(make_mock_deps(fdir, {
			load_ipstate = function() return { ["203.0.113.10"] = { feed = 3 }, ["203.0.113.11"] = { feed = 3 } } end,
			load_domains_meta = function() meta_calls = meta_calls + 1; return { feed_counts = { ["1"] = 42 } } end,
			load_apps_summary = function()
				sum_calls = sum_calls + 1
				return { apps = { { id = 1, name = "AppA", feed = "2" }, { id = 2, name = "AppB", feed = "2" }, { id = 3, name = "AppC" } } }
			end,
			load_domains = function() full_dom_calls = full_dom_calls + 1; return { names = {} } end,
			load_apps = function() full_app_calls = full_app_calls + 1; return { apps = {} } end,
		}))
		local fl = feedm.feedlist()
		local by_id = by_key(fl and fl.feeds or {}, "id")
		local due_early = feedm.has_due_feeds(1000 + 1800)
		local due_now = feedm.has_due_feeds(1000 + 3601)
		check("feeds.feedlist uses load_domains_meta + load_apps_summary (never full load_domains/load_apps) and feeds.has_due_feeds checks due intervals",
			fl and fl.success == true
			and meta_calls == 1 and sum_calls == 1 and full_dom_calls == 0 and full_app_calls == 0
			and by_id[1] and by_id[1].imported == 42
			and by_id[2] and by_id[2].imported == 2
			and by_id[3] and by_id[3].imported == 2
			and due_early == false and due_now == true)
	end)

	-- 36d. traffic.get_conn_snapshot (fresh in daemon mode, nil when stale or non-daemon) + traffic.shutdown_flush
	with_tmpdir(function(dir)
		local tdir = dir .. "/tr_snap"
		nfs.mkdirr(tdir)
		local ct_f = tdir .. "/nf_conntrack"
		write_all(ct_f, "ipv4     2 tcp      6 431999 ESTABLISHED src=192.168.1.50 dst=1.1.1.1 sport=51001 dport=443 packets=5 bytes=1200 src=1.1.1.1 dst=203.0.113.1 sport=443 dport=51001 packets=10 bytes=4800 [ASSURED] mark=0 use=2\n")
		local t0 = mk_ts(2026, 6, 15, 10, 0, 0)
		local prev_daemon = rawget(_G, "ZORA_DAEMON")
		local ok_36d, err_36d = pcall(function()
			rawset(_G, "ZORA_DAEMON", true)
			trm.setup(make_mock_deps(tdir, {
				lan_prefix = function() return "192.168.1." end,
				NF_CONNTRACK = ct_f,
				wan_bytes_fn = function(ts) return (ts - t0) * 100, (ts - t0) * 50 end,
				now_fn = function() return t0 + 12 end,
			}))
			local function mk_h(u, d)
				return { tcp = { { id = "s1", src = "192.168.1.50:52000", dst = "93.184.216.34:443", outbound = "Proxy", upload_bytes = u, download_bytes = d } }, udp = {} }
			end
			trm.poll(t0, mk_h(100, 200))
			local snap_ok = trm.get_conn_snapshot(t0 + 1, 2)
			local snap_stale = trm.get_conn_snapshot(t0 + 5, 2)
			rawset(_G, "ZORA_DAEMON", nil)
			local snap_nondaemon = trm.get_conn_snapshot(t0, 2)
			rawset(_G, "ZORA_DAEMON", true)
			trm.poll(t0 + 10, mk_h(600, 2200))
			trm.poll(t0 + 12, mk_h(900, 3400))
			local live_before = jsonm.load(tdir .. "/zora-traffic-live.json", function() return {} end)
			local sf_ok = trm.shutdown_flush(t0 + 12)
			local live_after = jsonm.load(tdir .. "/zora-traffic-live.json", function() return {} end)
			local hist_after = jsonm.load(tdir .. "/traffic_history.json", function() return {} end)
			check("traffic.get_conn_snapshot returns fresh snapshot only in daemon mode within max_age and shutdown_flush commits buffered state",
				type(snap_ok) == "table" and snap_ok.ts == t0 and type(snap_ok.ct) == "table" and #snap_ok.ct == 1
				and type(snap_ok.honk) == "table" and #snap_ok.honk == 1
				and snap_stale == nil and snap_nondaemon == nil
				and type(live_before.ring) == "table" and #live_before.ring == 1
				and sf_ok == true and type(live_after.ring) == "table" and #live_after.ring == 2
				and type(hist_after.days) == "table" and next(hist_after.days) ~= nil)
		end)
		rawset(_G, "ZORA_DAEMON", prev_daemon)
		trm.setup({})
		if not ok_36d then error(err_36d, 0) end
	end)

	-- 36e. devapps daemon RAM cache + 30s tmpfs write throttle + shutdown_flush
	with_tmpdir(function(dir)
		local ddir = dir .. "/devapps_ram"
		nfs.mkdirr(ddir)
		local t0 = mk_ts(2026, 6, 15, 11, 0, 0)
		local prev_daemon = rawget(_G, "ZORA_DAEMON")
		local ok_36e, err_36e = pcall(function()
			rawset(_G, "ZORA_DAEMON", true)
			devapps.setup(make_mock_deps(ddir, {
				collect_devices_lite = function() return { { ip = "192.168.1.50", mac = "aa:bb:cc:dd:ee:01", host = "MacBook" } } end,
				ip_to_mac = function() return { ["192.168.1.50"] = "aa:bb:cc:dd:ee:01" } end,
			}))
			devapps.record_batch(t0, {
				{ ip = "192.168.1.50", app = "YouTube", bytes = 1000, up = 200, dn = 800, host = "googlevideo.com", dst_ip = "142.250.1.1", mode = "proxy", outbound = "Proxy" },
			})
			-- Second batch within 30s tmpfs write throttle: updates RAM immediately, suppresses tmpfs disk write
			devapps.record_batch(t0 + 10, {
				{ ip = "192.168.1.50", app = "YouTube", bytes = 2500, up = 500, dn = 2000, host = "googlevideo.com", dst_ip = "142.250.1.1", mode = "proxy", outbound = "Proxy" },
			})
			local view_ram = devapps.view("192.168.1.50", nil, "today", t0 + 10)
			local disk_throttled = jsonm.load(ddir .. "/zora-appstats.json", function() return {} end)
			local state_throttled = jsonm.load(ddir .. "/appstats.json", function() return {} end)
			local sf_ok = devapps.shutdown_flush(t0 + 10)
			local disk_flushed = jsonm.load(ddir .. "/zora-appstats.json", function() return {} end)
			local state_flushed = jsonm.load(ddir .. "/appstats.json", function() return {} end)
			local day_k, hh_k = os.date("%Y-%m-%d", t0), os.date("%H", t0)
			local function row_b(doc)
				local day = doc and doc.days and doc.days[day_k]
				return day and day.hours and day.hours[hh_k] and day.hours[hh_k]["aa:bb:cc:dd:ee:01"]
					and day.hours[hh_k]["aa:bb:cc:dd:ee:01"].YouTube and day.hours[hh_k]["aa:bb:cc:dd:ee:01"].YouTube.b
			end
			local v_yt = view_ram and view_ram.apps and view_ram.apps[1] or nil
			check("devapps serves fresh RAM totals during 30s tmpfs throttle and persists on shutdown_flush",
				v_yt ~= nil and v_yt.name == "YouTube" and v_yt.bytes == 3500
				and row_b(disk_throttled) == 1000 and row_b(state_throttled) == nil
				and sf_ok == true
				and row_b(disk_flushed) == 3500 and row_b(state_flushed) == 3500)
		end)
		rawset(_G, "ZORA_DAEMON", prev_daemon)
		if not ok_36e then error(err_36e, 0) end
	end)

	-- 36f. wg.invalidate_cache + tunnels.snapshot 5s daemon TTL cache
	do
		local probe_calls = 0
		local mock_probes = {
			wireguard = function() probe_calls = probe_calls + 1; return { id = "wireguard", kind = "vpn", label = "WireGuard", installed = true, running = true } end,
			tailscale = function() return { id = "tailscale", kind = "vpn", label = "Tailscale", installed = false, running = false } end,
			zerotier = function() return { id = "zerotier", kind = "vpn", label = "ZeroTier", installed = false, running = false } end,
			socks_http = function() return { id = "socks_http", kind = "proxy", label = "SOCKS/HTTP", installed = false, running = false } end,
			https_proxy = function() return { id = "https_proxy", kind = "proxy", label = "HTTPS Proxy", installed = false, running = false } end,
		}
		local prev_daemon = rawget(_G, "ZORA_DAEMON")
		local ok_36f, err_36f = pcall(function()
			tunnelsm.setup({ probes = mock_probes })
			rawset(_G, "ZORA_DAEMON", true)
			local s1 = tunnelsm.snapshot()
			local s2 = tunnelsm.snapshot()
			local c_cached = probe_calls
			wgm.invalidate_cache()
			local s3 = tunnelsm.snapshot()
			local c_after_wg_inv = probe_calls
			local s4 = tunnelsm.snapshot(true)
			local c_after_force = probe_calls
			rawset(_G, "ZORA_DAEMON", nil)
			tunnelsm.snapshot()
			tunnelsm.snapshot()
			local c_nondaemon = probe_calls
			check("tunnels.snapshot caches for 5s in daemon mode, wg.invalidate_cache clears it, and non-daemon always probes fresh",
				s1 == s2 and c_cached == 1
				and s3 ~= s2 and c_after_wg_inv == 2
				and s4 ~= s3 and c_after_force == 3
				and c_nondaemon == 5)
		end)
		rawset(_G, "ZORA_DAEMON", prev_daemon)
		tunnelsm.setup({})
		if not ok_36f then error(err_36f, 0) end
	end

	-- 36g. modules.build_liveflows reuses conn_snapshot and pre-filters before AppID classify
	with_tmpdir(function(dir)
		local ldir = dir .. "/lf_snap"
		nfs.mkdirr(ldir)
		local cur_now = 1700001000
		local fetch_calls, classify_calls = 0, 0
		modm.setup(make_mock_deps(ldir, {
			now_fn = function() return cur_now end,
			lan_topology = netm.build_lan_topology({ { dev = "br-lan", ip = "192.168.1.1", plen = 24 } }, { ts = cur_now }),
			DNS_IPS = ldir .. "/missing_dns_ips.json",
			NF_CONNTRACK = ldir .. "/missing_nf_conntrack",
			HONK_SEEN = ldir .. "/missing_honk_seen.json",
			NF_CT = ldir .. "/missing_nf_ct.json",
			conn_snapshot = function(now_arg, max_age)
				return {
					ts = cur_now,
					honk = {
						{ id = "h1", src_ip = "192.168.1.50", src_port = 50001, dst_ip = "93.184.216.34", dst_port = 443, proto = "tcp", domain = "proxy-only.example", outbound = "Proxy", node = "HK-01", up = 1000, dn = 5000 },
						{ id = "h2", src_ip = "192.168.1.60", src_port = 50002, dst_ip = "93.184.216.35", dst_port = 443, proto = "tcp", domain = "other-ip.example", outbound = "direct", node = "", up = 500, dn = 1500 },
					},
					ct = {
						{ proto = "tcp", orig_src = "192.168.1.50", orig_dst = "1.1.1.1", rep_src = "1.1.1.1", orig_sport = 51000, orig_dport = 443, orig_bytes = 2000, rep_bytes = 8000 },
						{ proto = "tcp", orig_src = "192.168.1.60", orig_dst = "8.8.8.8", rep_src = "8.8.8.8", orig_sport = 51001, orig_dport = 443, orig_bytes = 1000, rep_bytes = 3000 },
					},
				}
			end,
			classify_flow = function(_, net, dp, dip, dom)
				classify_calls = classify_calls + 1
				if dip == "1.1.1.1" then return { name = "Cloudflare" }, "high" end
				return nil
			end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				fetch_connections = function() fetch_calls = fetch_calls + 1; return {} end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local lf = modm.liveflows(30, "direct", "192.168.1.50")
		local fl = lf and lf.flows or {}
		check("modules.liveflows reuses conn_snapshot (0 fetch_connections, works without /proc/net/nf_conntrack) and pre-filters before AppID classify",
			fetch_calls == 0 and #fl == 1 and fl[1].src_ip == "192.168.1.50" and fl[1].dst_ip == "1.1.1.1"
			and fl[1].app == "Cloudflare" and lf.total_active == 4 and classify_calls == 1)
	end)

	-- 36h. modules.build_proxymap passes { skip_mins = true } to build_wanpulse
	with_tmpdir(function(dir)
		local pdir = dir .. "/pm_skip_mins"
		nfs.mkdirr(pdir)
		local wp_tmp = pdir .. "/zora-wan-pulse.json"
		local wp_persist = pdir .. "/wan_pulse.json"
		local mins_tmp = pdir .. "/zora-wan-pulse-mins.json"
		local mins_file = pdir .. "/wan_pulse_mins.json"
		jsonm.save(wp_tmp, {
			ts = 1700000000, wan_dev = "pppoe-wan", wan_up = true, wan_uptime = 3600,
			wan_ip = "203.0.113.10", wan_ip6 = "", wan_target = "223.5.5.5", wan_target_label = "Public",
			dns_target = "1.1.1.1:53", proxy_target = "", jitter_ms = 1.0, loss_pct = 0,
			latest = { ts = 1700000000, cn_ms = 10, cn_loss = 0, dns_ms = 12 },
			samples = { { ts = 1700000000, cn_ms = 10, cn_loss = 0, dns_ms = 12 } },
			hourly = {}, ip_changes = {}, last_flush = 1700000000, dirty = false,
		})
		jsonm.save(mins_tmp, { pts = { { 1700000000, 10, 10, 12, 20, 0, 1 } } })
		jsonm.save(mins_file, { pts = {} })
		local mins_reads = 0
		local function spy_load(p, def)
			if p == mins_tmp or p == mins_file then mins_reads = mins_reads + 1 end
			return jsonm.load(p, def)
		end
		modm.setup(make_mock_deps(pdir, {
			WAN_PULSE_FILE = wp_tmp,
			WAN_PULSE_PERSIST = wp_persist,
			WAN_PULSE_MINS_TMP = mins_tmp,
			WAN_PULSE_MINS_FILE = mins_file,
			WAN_PULSE_MINCUR_TMP = pdir .. "/zora-wan-pulse-mincur.json",
			load_json_map = spy_load,
			load_json_cached = spy_load,
			proxy = {
				detect = function() return { engine = "none", label = "Direct" } end,
				fetch_proxies = function() return nil end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local pm = modm.proxymap()
		local reads_after_pm = mins_reads
		local wp = modm.wanpulse()
		local reads_after_wp = mins_reads
		check("modules.proxymap skips loading wan_pulse_mins via { skip_mins = true } while modules.wanpulse loads it",
			pm and pm.success == true and reads_after_pm == 0
			and wp and wp.success == true and reads_after_wp >= 1 and wp.persisted_mins == 1)
	end)

	-- 36i. zora.core Batch E integration wiring assertions
	check("zora.core wires Phase 0/1 daemon hooks (zora_daemon_shutdown, ouienrich, feedrefreshdue, dict_sigs, conn_snapshot, load_domains_meta, load_apps_summary)",
		H.core_src:find("function zora_daemon_shutdown()", 1, true) ~= nil
		and H.core_src:find("ouienrich", 1, true) ~= nil
		and H.core_src:find("feedrefreshdue", 1, true) ~= nil
		and H.core_src:find("dict_sigs", 1, true) ~= nil
		and H.core_src:find("load_domains_meta = domm.load_meta", 1, true) ~= nil
		and H.core_src:find("load_apps_summary = IDX.load_apps_summary", 1, true) ~= nil
		and H.core_src:find("conn_snapshot = function", 1, true) ~= nil
		and H.core_src:find("nft list table inet zora_block", 1, true) ~= nil
		and H.core_src:find("IDX.selfcheck_cached(15)", 1, true) ~= nil
		and H.core_src:find("IDX.has_pending_oui(now)", 1, true) ~= nil)
end

-- ============================================================
-- 37. GeoIP v2/v3 (.xdb IPv4+IPv6), UrlPack feeds & GeoIP enrichment
-- ============================================================
do
	local geoip = require "zora.geoip"
	local wgm = require "zora.wg"

	local function pack_u16le(n)
		return string.char(n % 256, math.floor(n / 256) % 256)
	end
	local function pack_u32le(n)
		return string.char(
			n % 256,
			math.floor(n / 256) % 256,
			math.floor(n / 65536) % 256,
			math.floor(n / 16777216) % 256
		)
	end
	local function ipv4_u32(a, b, c, d)
		return a * 16777216 + b * 65536 + c * 256 + d
	end
	local function ipv6_be16(g)
		return string.char(
			math.floor(g[1] / 256), g[1] % 256, math.floor(g[2] / 256), g[2] % 256,
			math.floor(g[3] / 256), g[3] % 256, math.floor(g[4] / 256), g[4] % 256,
			math.floor(g[5] / 256), g[5] % 256, math.floor(g[6] / 256), g[6] % 256,
			math.floor(g[7] / 256), g[7] % 256, math.floor(g[8] / 256), g[8] % 256
		)
	end

	local function build_xdb_v4(path, rows)
		local hdr = pack_u16le(3) .. pack_u16le(0) .. pack_u32le(1700000000)
			.. pack_u32le(0) .. pack_u32le(0) .. pack_u16le(4) .. string.rep("\0", 256 - 18)
		local data_base = 256 + 65536 * 8
		local data_parts, data_off, buckets = {}, data_base, {}
		for _, r in ipairs(rows) do
			local reg = r.region
			local d_ptr = data_off
			data_parts[#data_parts + 1] = reg
			data_off = data_off + #reg
			local bk = r.s[1] * 256 + r.s[2]
			buckets[bk] = buckets[bk] or {}
			buckets[bk][#buckets[bk] + 1] = {
				s_u32 = ipv4_u32(r.s[1], r.s[2], r.s[3], r.s[4]),
				e_u32 = ipv4_u32(r.e[1], r.e[2], r.e[3], r.e[4]),
				d_len = #reg,
				d_ptr = d_ptr,
			}
		end
		local data_blob = table.concat(data_parts)
		local seg_parts, seg_off, vec_patches = {}, data_base + #data_blob, {}
		for bk, list in pairs(buckets) do
			table.sort(list, function(a, b) return a.s_u32 < b.s_u32 end)
			local s_ptr = seg_off
			for _, it in ipairs(list) do
				seg_parts[#seg_parts + 1] = pack_u32le(it.s_u32) .. pack_u32le(it.e_u32)
					.. pack_u16le(it.d_len) .. pack_u32le(it.d_ptr)
				seg_off = seg_off + 14
			end
			vec_patches[bk] = { s_ptr = s_ptr, e_ptr = seg_off - 14 }
		end
		local fh = assert(io.open(path, "wb"))
		fh:write(hdr)
		fh:write(string.rep("\0", 65536 * 8))
		fh:write(data_blob)
		fh:write(table.concat(seg_parts))
		for bk, vp in pairs(vec_patches) do
			fh:seek("set", 256 + bk * 8)
			fh:write(pack_u32le(vp.s_ptr) .. pack_u32le(vp.e_ptr))
		end
		fh:close()
	end

	local function build_xdb_v6(path, rows)
		local hdr = pack_u16le(3) .. pack_u16le(0) .. pack_u32le(1700000000)
			.. pack_u32le(0) .. pack_u32le(0) .. pack_u16le(6) .. string.rep("\0", 256 - 18)
		local data_base = 256 + 65536 * 8
		local data_parts, data_off, buckets = {}, data_base, {}
		for _, r in ipairs(rows) do
			local reg = r.region
			local d_ptr = data_off
			data_parts[#data_parts + 1] = reg
			data_off = data_off + #reg
			local sb, eb = ipv6_be16(r.s), ipv6_be16(r.e)
			local b1, b2 = sb:byte(1, 2)
			local bk = b1 * 256 + b2
			buckets[bk] = buckets[bk] or {}
			buckets[bk][#buckets[bk] + 1] = {
				s_be = sb,
				e_be = eb,
				d_len = #reg,
				d_ptr = d_ptr,
			}
		end
		local data_blob = table.concat(data_parts)
		local seg_parts, seg_off, vec_patches = {}, data_base + #data_blob, {}
		for bk, list in pairs(buckets) do
			table.sort(list, function(a, b) return a.s_be < b.s_be end)
			local s_ptr = seg_off
			for _, it in ipairs(list) do
				seg_parts[#seg_parts + 1] = it.s_be .. it.e_be
					.. pack_u16le(it.d_len) .. pack_u32le(it.d_ptr)
				seg_off = seg_off + 38
			end
			vec_patches[bk] = { s_ptr = s_ptr, e_ptr = seg_off - 38 }
		end
		local fh = assert(io.open(path, "wb"))
		fh:write(hdr)
		fh:write(string.rep("\0", 65536 * 8))
		fh:write(data_blob)
		fh:write(table.concat(seg_parts))
		for bk, vp in pairs(vec_patches) do
			fh:seek("set", 256 + bk * 8)
			fh:write(pack_u32le(vp.s_ptr) .. pack_u32le(vp.e_ptr))
		end
		fh:close()
	end

	-- 37a. Synthetic binary IPv4/IPv6 .xdb inspection, lookup, private filtering & short formatting
	with_tmpdir(function(dir)
		local v4_path = dir .. "/ip2region_v4.xdb"
		local v6_path = dir .. "/ip2region_v6.xdb"
		local bad_path = dir .. "/garbage.xdb"
		build_xdb_v4(v4_path, {
			{ s = { 1, 2, 3, 4 }, e = { 1, 2, 3, 4 }, region = "中国|上海|上海|电信|CN" },
			{ s = { 1, 2, 3, 5 }, e = { 1, 2, 3, 5 }, region = "中国|香港|香港|Cloudflare|HK" },
			{ s = { 8, 8, 8, 8 }, e = { 8, 8, 8, 8 }, region = "美国|0|0|0|US" },
		})
		build_xdb_v6(v6_path, {
			{ s = { 0x240e, 0x1234, 0, 0, 0, 0, 0, 1 }, e = { 0x240e, 0x1234, 0, 0, 0, 0, 0, 1 }, region = "中国|广东省|深圳市|电信|CN" },
		})
		write_all(bad_path, "not-an-xdb-binary-payload-at-all")

		local i4 = geoip.inspect_xdb(v4_path)
		local i6 = geoip.inspect_xdb(v6_path)
		local ib, ib_err = geoip.inspect_xdb(bad_path)
		check("geoip.inspect_xdb identifies v4/v6 .xdb headers and rejects non-xdb garbage",
			i4 and i4.ok == true and i4.family == "v4" and i4.ip_version == 4
			and i6 and i6.ok == true and i6.family == "v6" and i6.ip_version == 6
			and ib == nil and type(ib_err) == "string" and ib_err ~= "")

		geoip.setup({
			CFG_FILE = dir .. "/geoip.json",
			MANAGED_DIR = dir .. "/ipdb",
			DL_STATUS_FILE = dir .. "/dl.json",
			V4_CANDIDATES = { v4_path },
			V6_CANDIDATES = { v6_path },
		})
		local r_v4 = geoip.lookup("1.2.3.4")
		local r_v6 = geoip.lookup("240e:1234::1")
		local miss4 = geoip.lookup("9.9.9.9")
		local miss6 = geoip.lookup("2001:4860::1")
		local p_lan = geoip.lookup("192.168.1.1")
		local p_10 = geoip.lookup("10.0.0.1")
		local p_ll = geoip.lookup("fe80::1")
		local p_ula = geoip.lookup("fc00::1")
		local p_lo6 = geoip.lookup("::1")
		check("geoip.lookup resolves exact IPv4 & IPv6 entries and returns nil on misses/private/ULA/link-local",
			r_v4 == "中国|上海|上海|电信|CN"
			and r_v6 == "中国|广东省|深圳市|电信|CN"
			and miss4 == nil and miss6 == nil
			and p_lan == nil and p_10 == nil and p_ll == nil and p_ula == nil and p_lo6 == nil)

		check("geoip.short deduplicates province/city tokens and omits empty/zero fields",
			geoip.short("1.2.3.4") == "上海 · 电信"
			and geoip.short("1.2.3.5") == "香港 · Cloudflare"
			and geoip.short("8.8.8.8") == "美国"
			and geoip.short("240e:1234::1") == "广东 · 深圳 · 电信"
			and geoip.short("192.168.1.1") == "")
		geoip.setup({})
	end)

	-- 37b. geoip.status local-first vs managed auto-detect, geoip.set validation, geoip.delete safety
	with_tmpdir(function(dir)
		local mdir = dir .. "/managed"
		local ext_dir = dir .. "/external"
		nfs.mkdirr(mdir)
		nfs.mkdirr(ext_dir)
		local ext_v4 = ext_dir .. "/ip2region_v4.xdb"
		local ext_v6 = ext_dir .. "/ip2region_v6.xdb"
		local mgd_v4 = mdir .. "/ip2region_v4.xdb"
		build_xdb_v4(ext_v4, { { s = { 1, 1, 1, 1 }, e = { 1, 1, 1, 1 }, region = "美国|0|0|Cloudflare|US" } })
		build_xdb_v6(ext_v6, { { s = { 0x240e, 0x1234, 0, 0, 0, 0, 0, 1 }, e = { 0x240e, 0x1234, 0, 0, 0, 0, 0, 1 }, region = "中国|上海|上海|电信|CN" } })

		geoip.setup({
			CFG_FILE = dir .. "/geoip.json",
			MANAGED_DIR = mdir,
			DL_STATUS_FILE = dir .. "/dl.json",
			V4_CANDIDATES = { mgd_v4, ext_v4 },
			V6_CANDIDATES = { mdir .. "/ip2region_v6.xdb", ext_v6 },
		})
		local st_ext = geoip.status()
		build_xdb_v4(mgd_v4, { { s = { 1, 2, 3, 4 }, e = { 1, 2, 3, 4 }, region = "中国|上海|上海|电信|CN" } })
		geoip.close_all()
		local st_mgd = geoip.status()
		check("geoip.status distinguishes external auto-detected .xdb vs MANAGED_DIR managed .xdb",
			st_ext and st_ext.success == true and st_ext.v4.active == true and st_ext.v4.path == ext_v4 and st_ext.v4.source == "system"
			and st_mgd and st_mgd.success == true and st_mgd.v4.active == true and st_mgd.v4.path == mgd_v4 and st_mgd.v4.source == "managed")

		local bad_miss = geoip.set({ v4_path = dir .. "/nope.xdb" })
		local bad_fam = geoip.set({ v4_path = ext_v6 })
		local ok_custom = geoip.set({ v4_path = ext_v4 })
		local st_cust = geoip.status()
		check("geoip.set rejects missing file and wrong IP family, and accepts valid custom .xdb path",
			bad_miss and bad_miss.success == false
			and bad_fam and bad_fam.success == false
			and ok_custom and ok_custom.success == true
			and st_cust and st_cust.v4.active == true and st_cust.v4.path == ext_v4 and st_cust.v4.source == "custom")

		local del_ext = geoip.delete(ext_v4)
		local ext_still_there = io.open(ext_v4, "rb")
		if ext_still_there then ext_still_there:close() end
		local del_mgd = geoip.delete("ip2region_v4")
		local mgd_after = io.open(mgd_v4, "rb")
		if mgd_after then mgd_after:close() end
		check("geoip.delete removes managed .xdb cleanly and strictly refuses external paths outside MANAGED_DIR",
			del_ext and del_ext.success == false and ext_still_there ~= nil
			and del_mgd and del_mgd.success == true and mgd_after == nil)
		geoip.setup({})
	end)

	-- 37c. feeds.parse_urlpack, feeds.merge_urlpack, feeds.feeddel cleanup & feeds.feedpresets
	with_tmpdir(function(dir)
		local apps_db = {
			seq = 2,
			apps = {
				{ id = 1, name = "微信", class = "social", curated = true, sigs = { { proto = "tcp", host = "weixin.qq.com" } } },
				{ id = 2, name = "测试游戏", class = "other", feed = "1", sigs = {
					{ proto = "tcp", host = "old.example.net" },
					{ proto = "tcp", host = "manual.example.net", manual = true },
					{ proto = "udp", ip = "198.51.100.7" },
				} },
			},
		}
		feedm.setup(make_mock_deps(dir, {
			load_apps = function() return apps_db end,
			save_apps = function(d) apps_db = d; return true end,
		}))
		local added = feedm.feedadd("CN UrlPack", "https://example.com/appdpi.urlpack", 604800, "urlpack")
		local fid = added and added.id
		local raw_up = table.concat({
			"# sample urlpack",
			"[cats]",
			"1\t视频直播",
			"2\t电竞游戏",
			"3\t人工智能",
			"[urls]",
			"test-video.example.com\t测试视频\t1",
			"*.cdn.example.com\t测试视频\t1",
			"game.example.net\t测试游戏\t2",
			"bad..invalid\t测试游戏\t2",
			"ai.example.org\t测试AI\t3",
			"curated.example.com\t微信\t1",
		}, "\n")
		local parsed = feedm.parse_urlpack(raw_up)
		check("feeds.parse_urlpack parses [cats]/[urls], maps Zora classes, and filters invalid domains",
			parsed["测试视频"] and parsed["测试视频"].class == "video" and #parsed["测试视频"].domains == 2
			and parsed["测试游戏"] and parsed["测试游戏"].class == "game" and #parsed["测试游戏"].domains == 1
			and parsed["测试AI"] and parsed["测试AI"].class == "ai" and #parsed["测试AI"].domains == 1)

		local made, updated, skipped = feedm.merge_urlpack({ id = fid, kind = "urlpack" }, parsed)
		local by_name = {}
		for _, a in ipairs(apps_db.apps) do by_name[a.name] = a end
		local has_man, has_ip, has_new_dom, has_old_dom = false, false, false, false
		for _, s in ipairs((by_name["测试游戏"] and by_name["测试游戏"].sigs) or {}) do
			if s.host == "manual.example.net" and s.manual == true then has_man = true end
			if s.ip == "198.51.100.7" then has_ip = true end
			if s.host == "game.example.net" then has_new_dom = true end
			if s.host == "old.example.net" then has_old_dom = true end
		end
		check("feeds.merge_urlpack protects curated apps, preserves manual/IP sigs, maps classes, and stamps feed id",
			made == 2 and updated == 1 and skipped == 1
			and by_name["微信"] and #by_name["微信"].sigs == 1 and by_name["微信"].sigs[1].host == "weixin.qq.com" and by_name["微信"].feed == nil
			and by_name["测试视频"] and by_name["测试视频"].class == "video" and tostring(by_name["测试视频"].feed) == tostring(fid)
			and by_name["测试AI"] and by_name["测试AI"].class == "ai" and tostring(by_name["测试AI"].feed) == tostring(fid)
			and by_name["测试游戏"] and by_name["测试游戏"].class == "game"
			and has_man and has_ip and has_new_dom and not has_old_dom)

		local del_r = feedm.feeddel(fid)
		local residue = 0
		for _, a in ipairs(apps_db.apps) do
			if tostring(a.feed or "") == tostring(fid) then residue = residue + 1 end
		end
		check("feeds.feeddel removes urlpack feed apps with zero residue while preserving curated apps",
			del_r and del_r.success == true and residue == 0 and #apps_db.apps == 1 and apps_db.apps[1].name == "微信")

		local pr = feedm.feedpresets()
		local groups, ids = {}, {}
		for _, p in ipairs((pr and pr.presets) or {}) do
			groups[p.group] = true
			ids[p.id] = p
		end
		check("feeds.feedpresets exposes both adblock and appid groups including zora-urlpack-cn, loyalsoldier-geosite, v2fly-dlc",
			pr and pr.success == true and groups["adblock"] == true and groups["appid"] == true
			and ids["zora-urlpack-cn"] and ids["zora-urlpack-cn"].kind == "urlpack"
			and ids["loyalsoldier-geosite"] and ids["loyalsoldier-geosite"].kind == "geosite"
			and ids["v2fly-dlc"] and ids["v2fly-dlc"].kind == "geosite")
	end)

	-- 37d. Backend GeoIP enrichment in liveflows, dnsradar, devapps.endpoints, wg.get & evlog.list
	with_tmpdir(function(dir)
		local cur_now = 1700002000
		local geo_map = {
			["1.2.3.4"] = "上海 · 电信",
			["8.8.8.8"] = "美国",
			["93.184.216.34"] = "美国 · Edgecast",
			["203.0.113.5"] = "香港 · Cloudflare",
		}
		local lf_geo_calls = 0
		local function stub_geo(ip)
			return geo_map[ip] or ""
		end
		local function spy_lf_geo(ip)
			lf_geo_calls = lf_geo_calls + 1
			return geo_map[ip] or ""
		end

		jsonm.save_features(dir, "full")
		local dns_ips_path = dir .. "/dns_ips.json"
		jsonm.save(dns_ips_path, {
			["1.2.3.4"] = { h = "sh.example.com", t = cur_now - 5, a = "WeChat" },
			["8.8.8.8"] = { h = "dns.google", t = cur_now - 10, a = "Google" },
		})

		modm.setup(make_mock_deps(dir, {
			now_fn = function() return cur_now end,
			lan_topology = netm.build_lan_topology({ { dev = "br-lan", ip = "192.168.1.1", plen = 24 } }, { ts = cur_now }),
			DNS_IPS = dns_ips_path,
			NF_CONNTRACK = dir .. "/missing_ct",
			HONK_SEEN = dir .. "/missing_honk.json",
			NF_CT = dir .. "/missing_nf.json",
			geo_short = spy_lf_geo,
			conn_snapshot = function()
				return {
					ts = cur_now,
					honk = {
						{ id = "h1", src_ip = "192.168.1.50", src_port = 50001, dst_ip = "1.2.3.4", dst_port = 443, proto = "tcp", domain = "a.example", outbound = "direct", up = 5000, dn = 9000 },
						{ id = "h2", src_ip = "192.168.1.50", src_port = 50002, dst_ip = "93.184.216.34", dst_port = 443, proto = "tcp", domain = "b.example", outbound = "Proxy", node = "US-01", up = 2000, dn = 4000 },
						{ id = "h3", src_ip = "192.168.1.50", src_port = 50003, dst_ip = "203.0.113.5", dst_port = 443, proto = "tcp", domain = "c.example", outbound = "Proxy", node = "HK-01", up = 1000, dn = 2000 },
						{ id = "h4", src_ip = "192.168.1.50", src_port = 50004, dst_ip = "1.2.3.4", dst_port = 8443, proto = "tcp", domain = "d.example", outbound = "direct", up = 500, dn = 1000 },
						{ id = "h5", src_ip = "192.168.1.50", src_port = 50005, dst_ip = "192.168.1.99", dst_port = 80, proto = "tcp", domain = "lan.local", outbound = "direct", up = 400, dn = 600 },
						{ id = "h6", src_ip = "192.168.1.50", src_port = 50006, dst_ip = "8.8.8.8", dst_port = 443, proto = "tcp", domain = "e.example", outbound = "direct", up = 100, dn = 200 },
					},
					ct = {},
				}
			end,
			proxy = {
				detect = function() return { engine = "honk", label = "Honk" } end,
				fetch_connections = function() return {} end,
				probe_proxy_latency = function() return nil end,
			},
		}))
		local lf = modm.liveflows(5, "all", "")
		local fl = lf and lf.flows or {}
		check("modules.liveflows attaches dst_geo post-truncation (only top-N public IPs looked up)",
			#fl == 5 and fl[1].dst_ip == "1.2.3.4" and fl[1].dst_geo == "上海 · 电信"
			and fl[2].dst_ip == "93.184.216.34" and fl[2].dst_geo == "美国 · Edgecast"
			and fl[3].dst_ip == "203.0.113.5" and fl[3].dst_geo == "香港 · Cloudflare"
			and fl[4].dst_ip == "1.2.3.4" and fl[4].dst_geo == "上海 · 电信"
			and fl[5].dst_ip == "192.168.1.99" and fl[5].dst_geo == ""
			and lf_geo_calls == 3)

		local dr = modm.dnsradar("24h")
		local s_by_ip = by_key(dr and dr.samples or {}, "ip")
		check("modules.dnsradar attaches samples[].geo via geo_short",
			s_by_ip["1.2.3.4"] and s_by_ip["1.2.3.4"].geo == "上海 · 电信"
			and s_by_ip["8.8.8.8"] and s_by_ip["8.8.8.8"].geo == "美国")

		devapps.setup(make_mock_deps(dir, {
			now_fn = function() return cur_now end,
			ip_to_mac = function() return { ["192.168.1.50"] = "aa:bb:cc:dd:ee:01" } end,
			geo_short = stub_geo,
		}))
		devapps.record_batch(cur_now, {
			{ ip = "192.168.1.50", app = "TestApp", bytes = 10000, up = 2000, dn = 8000, host = "api.testapp.example", dst_ip = "1.2.3.4", mode = "direct" },
		})
		local ep_r = devapps.endpoints("TestApp", "", "", cur_now, { learned_ips = { "8.8.8.8" } })
		check("devapps.endpoints attaches ip_geos map for endpoint and learned public IPs",
			ep_r and ep_r.success == true and type(ep_r.ip_geos) == "table"
			and ep_r.ip_geos["1.2.3.4"] == "上海 · 电信"
			and ep_r.ip_geos["8.8.8.8"] == "美国")

		local k1_b64 = wgm._bytes_to_b64(string.rep("A", 32))
		local k1_hex = wgm._b64_to_hex(k1_b64)
		local wg_conf = dir .. "/wg0.conf"
		local wg_meta = dir .. "/wg-peers.json"
		write_all(wg_conf, table.concat({
			"[Interface]",
			"PrivateKey = " .. k1_b64,
			"Address = 10.66.0.1/24",
			"ListenPort = 51820",
			"",
			"[Peer]",
			"PublicKey = " .. k1_b64,
			"AllowedIPs = 10.66.0.2/32",
			"",
		}, "\n"))
		jsonm.save(wg_meta, { server_public_key = "srv_pub", peers = { [k1_b64] = { name = "Phone" } } })
		wgm.setup({
			engine_override = "wireguard-go", iface = "wg0",
			conf = wg_conf, peers_file = wg_meta,
			init = dir .. "/wg-go", rcdir = dir .. "/rc.d",
			mock_now = cur_now,
			geo_short = stub_geo,
			mock_uapi = table.concat({
				"listen_port=51820",
				"public_key=" .. k1_hex,
				"endpoint=203.0.113.5:41234",
				"last_handshake_time_sec=" .. tostring(cur_now - 10),
				"rx_bytes=1024",
				"tx_bytes=2048",
				"allowed_ip=10.66.0.2/32",
				"errno=0",
				"",
			}, "\n"),
			mock_ip_addr = { addr = "2: wg0 inet 10.66.0.1/24 scope global wg0", link = "2: wg0: <POINTOPOINT,UP> mtu 1380" },
			mock_exec = function(cmd)
				if cmd:find("wireguard%-go %-%-version") then return "wireguard-go v0.0.20230223" end
				if cmd:find("ps w") then return "123 wireguard-go wg0" end
				return ""
			end,
		})
		local wgr = wgm.get()
		check("wg.get attaches peers[].endpoint_geo via geo_short",
			wgr and wgr.success == true and #wgr.peers == 1
			and wgr.peers[1].endpoint == "203.0.113.5:41234"
			and wgr.peers[1].endpoint_geo == "香港 · Cloudflare")
		wgm.setup({})

		evm.setup(make_mock_deps(dir, {
			now_fn = function() return cur_now end,
			geo_short = stub_geo,
		}))
		evm.append("warn", "auth", "ssh_failure", "root@1.2.3.4 failed", { ip = "1.2.3.4", user = "root" }, cur_now)
		local evr = evm.list({ limit = 10 })
		check("evlog.list attaches entries[].geo from meta.ip via geo_short",
			evr and evr.success == true and #(evr.entries or {}) >= 1
			and evr.entries[1].geo == "上海 · 电信")
	end)

	-- 37e. zora.core RPC schema, HANDLERS & dual ACL registration for GeoIP RPCs
	local cl = core_list()
	check("geoipstatus/geoipset/geoipdownload/geoipdel registered in zora.core RPC_SCHEMA, HANDLERS, and both ACL files",
		cl ~= nil
		and cl.geoipstatus ~= nil and cl.geoipset ~= nil and cl.geoipdownload ~= nil and cl.geoipdel ~= nil
		and H.core_src:find('geoipstatus        = { f = function() return methods.geoipstatus() end, arrays = { "presets", "local_found" } }', 1, true) ~= nil
		and H.core_src:find("geoipset           =", 1, true) ~= nil
		and H.core_src:find("geoipdownload      =", 1, true) ~= nil
		and H.core_src:find("geoipdel           =", 1, true) ~= nil
		and H.core_src:find("geo_short = IDX.geo_short", 1, true) ~= nil
		and H.core_src:find("top_flows[i].geo = IDX.geo_short(top_flows[i].dst)", 1, true) ~= nil
		and acl_has("read", "geoipstatus")
		and acl_has("write", "geoipset")
		and acl_has("write", "geoipdownload")
		and acl_has("write", "geoipdel"))
end

print(string.format("\n%d passed, %d failed", pass, fail))
if fail > 0 then os.exit(1) end
os.exit(0)
