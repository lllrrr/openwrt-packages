#!/usr/bin/env lua
-- zora 回归测试 (Lua 5.1 兼容)。在路由器上运行:
--   lua test/run_tests.lua

package.path = "./root/usr/lib/lua/?.lua;/usr/lib/lua/?.lua;" .. package.path

local jsonc = require "luci.jsonc"
local netm = require "zora.net"
local jsonm = require "zora.json"
local appsm = require "zora.apps"
local presetsm = require "zora.app_presets"
local dnslearn = require "zora.dnslearn"
local proxym = require "zora.proxy"
local modm = require "zora.modules"
local presm = require "zora.presence"
local sysm = require "zora.system"
local verm = require "zora.version"
local domm = require "zora.domains"
local nfs = require "nixio.fs"

local pass, fail = 0, 0
local function check(name, cond)
	if cond then
		pass = pass + 1
		print("PASS " .. name)
	else
		fail = fail + 1
		print("FAIL " .. name)
	end
end

-- ---------- 1. zora.net ----------
check("normalize_ip valid IPv4", netm.normalize_ip("1.2.3.4") == "1.2.3.4")
check("normalize_ip valid IPv4 CIDR", netm.normalize_ip("1.2.3.0/24") == "1.2.3.0/24")
check("normalize_ip rejects space injection", netm.normalize_ip("1.2.3.4 foo") == nil)
check("normalize_ip rejects semicolon injection", netm.normalize_ip("1.2.3.4; drop") == nil)
check("normalize_ip rejects non-ip", netm.normalize_ip("not an ip") == nil)
check("normalize_ip rejects octet > 255", netm.normalize_ip("1.2.3.999") == nil)

check("normalize_ip valid IPv6", netm.normalize_ip("2001:db8::1") == "2001:db8::1")
check("normalize_ip valid IPv6 CIDR", netm.normalize_ip("FE80::1/64") == "fe80::1/64")
check("normalize_ip rejects :::", netm.normalize_ip(":::") == nil)
check("normalize_ip rejects 1:::2", netm.normalize_ip("1:::2") == nil)
check("normalize_ip rejects :1::2", netm.normalize_ip(":1::2") == nil)
check("normalize_ip rejects 2001:db8::1::2", netm.normalize_ip("2001:db8::1::2") == nil)

check("normalize_ip rejects nil", netm.normalize_ip(nil) == nil)
check("normalize_ip rejects number", netm.normalize_ip(123) == nil)
check("normalize_ip rejects table", netm.normalize_ip({}) == nil)

check("cidr_match inside", netm.cidr_match("192.168.1.42", "192.168.1.0/24") == true)
check("cidr_match outside", netm.cidr_match("192.168.2.42", "192.168.1.0/24") == false)
check("cidr_match /32", netm.cidr_match("10.0.0.1", "10.0.0.1/32") == true)

check("normalize_mac colon", netm.normalize_mac("AA:BB:CC:DD:EE:FF") == "aa:bb:cc:dd:ee:ff")
check("normalize_mac dash", netm.normalize_mac("aa-bb-cc-dd-ee-ff") == "aa:bb:cc:dd:ee:ff")
check("normalize_mac invalid", netm.normalize_mac("zz:bb:cc:dd:ee:ff") == nil)
check("normalize_mac non-string", netm.normalize_mac(12345) == nil)

-- ---------- 2. zora.dnslearn ----------
local function be16(n)
	return string.char(math.floor(n / 256) % 256, n % 256)
end

local function build_dns_test_packet()
	local eth = string.rep("\0", 12) .. string.char(0x08, 0x00)
	local qname = string.char(12) .. "sns-video-bd" .. string.char(6) .. "xhscdn" .. string.char(3) .. "com" .. string.char(0)
	local question = qname .. be16(1) .. be16(1)
	-- DNS header (12B): id=0x1234, flags=0x8180, qd=1, an=2, ns=0, ar=0
	local dnshdr = be16(0x1234) .. be16(0x8180) .. be16(1) .. be16(2) .. be16(0) .. be16(0)
	-- Answer 1: CNAME sns-video-bd.xhscdn.com (ptr 0x0c) -> sns-cdn.xhscdn.com (ptr 0x19)
	local cname_rdata = string.char(7) .. "sns-cdn" .. string.char(0xc0, 0x19)
	local ans1 = string.char(0xc0, 0x0c) .. be16(5) .. be16(1) .. string.char(0, 0, 0, 60)
		.. be16(#cname_rdata) .. cname_rdata
	-- Answer 2: A for sns-cdn.xhscdn.com (ptr 0x35 = 53) -> 180.97.33.12
	local ans2 = string.char(0xc0, 0x35) .. be16(1) .. be16(1) .. string.char(0, 0, 0, 60)
		.. be16(4) .. string.char(180, 97, 33, 12)

	local dns_payload = dnshdr .. question .. ans1 .. ans2
	local udp = be16(53) .. be16(54321) .. be16(8 + #dns_payload) .. be16(0)
	local ip = string.char(0x45, 0x00) .. be16(20 + #udp + #dns_payload)
		.. be16(1) .. be16(0) .. string.char(64, 17, 0, 0)
		.. string.char(192, 168, 1, 5) .. string.char(192, 168, 1, 10)
	return eth .. ip .. udp .. dns_payload
end

local dns_pkt = build_dns_test_packet()
local dns_names, dns_ips = dnslearn.parse_dns_packet(dns_pkt, 1)
check("dnslearn extracts QNAME sns-video-bd.xhscdn.com",
	type(dns_names) == "table" and dns_names[1] == "sns-video-bd.xhscdn.com")
check("dnslearn extracts CNAME sns-cdn.xhscdn.com",
	type(dns_names) == "table" and dns_names[2] == "sns-cdn.xhscdn.com")
check("dnslearn extracts A 180.97.33.12",
	type(dns_ips) == "table" and dns_ips[1] == "180.97.33.12")

-- ---------- 3. zora.json atomic save/load & lock/unlock ----------
local tmpdir = "/tmp/zora-test"
os.execute("rm -rf " .. tmpdir .. " 2>/dev/null")
os.execute("mkdir -p " .. tmpdir .. " 2>/dev/null")
jsonm.setup(tmpdir)

local state_f = tmpdir .. "/state.json"
local ok_save = jsonm.save(state_f, { a = 1, b = { 2, 3 } })
check("zora.json atomic save succeeds", ok_save == true)
local raw = jsonm.load(state_f, function() return {} end)
check("zora.json load round-trip", type(raw) == "table" and raw.a == 1 and type(raw.b) == "table" and raw.b[2] == 3)
local leftover = os.execute("ls " .. state_f .. ".*.tmp >/dev/null 2>&1") == 0
check("zora.json leaves no .tmp file", leftover == false)

local lk = jsonm.lock(state_f, 2)
check("zora.json lock acquires handle", lk ~= false and lk ~= nil)
jsonm.unlock(lk)
local lk2 = jsonm.lock(state_f, 2)
check("zora.json lock re-acquires after unlock", lk2 ~= false and lk2 ~= nil)
jsonm.unlock(lk2)

-- ---------- 4. zora.apps + zora.app_presets ----------
local apps_db = {
	seq = 2,
	apps = {
		{ id = 1, name = "DOUYIN", class = "video", sigs = { { proto = "tcp", dport = "", host = "custom.douyin.example", dict = "" } } },
		{ id = 2, name = "CustomApp", class = "other", sigs = { { proto = "tcp", dport = "443", host = "example.org", dict = "" } } },
	}
}
local appstats_f = tmpdir .. "/appstats.json"
local appips_f = tmpdir .. "/app_ips.json"
local qos_f = tmpdir .. "/app_qos.json"
local prefs_f = tmpdir .. "/ui_prefs.json"

jsonm.save(appstats_f, { day = os.date("%Y-%m-%d"), apps = { DOUYIN = 1234 }, dev = {} })
jsonm.save(appips_f, { DOUYIN = { "1.1.1.1" } })
jsonm.save(qos_f, { seq = 1, rules = { { id = 1, ip = "", app = "DOUYIN", dscp = "cs1", action = "dscp" } } })

local deps = {
	APPSTAT_FILE = appstats_f,
	APPIPS_FILE = appips_f,
	PREFS_FILE = prefs_f,
	QOS_FILE = qos_f,
	QOS_LEVELS = { cs1 = "1:15", ef = "1:11" },
	SAMPLE_PCAP = tmpdir .. "/sample.pcap",
	SAMPLE_STATE = tmpdir .. "/sample.json",
	load_apps = function() return apps_db end,
	save_apps = function(d) apps_db = d; return true end,
	load_appips = function() return jsonm.load(appips_f, function() return {} end) end,
	load_qos = function() return jsonm.load(qos_f, function() return { seq = 0, rules = {} } end) end,
	render_qos_rules = function() return true end,
	apply_qos = function() return true end,
	collect_devices = function() return {} end,
	collect_devices_lite = function() return {} end,
	load_json_map = function(a, b) return jsonm.load(a, b) end,
	save_json_map = function(a, b) return jsonm.save(a, b) end,
	load_state = function() return {} end,
	save_state = function() return true end,
	normalize_ip = function(v) return netm.normalize_ip(v) end,
	notify_event = function() return 0 end,
	read_all = function(p)
		local fh = io.open(p, "r")
		if not fh then return nil end
		local d = fh:read("*a"); fh:close(); return d
	end,
	trim = function(s) return (s:gsub("^%s+", ""):gsub("%s+$", "")) end,
	sig_usable = function(sig, cls)
		if (sig.host and sig.host ~= "") or (sig.ip and sig.ip ~= "") then return true end
		if not sig.dport or sig.dport == "" or cls ~= "game" then return false end
		return true
	end,
	ok = function(t) t = t or {}; t.success = true; t.running = true; return t end,
	err = function(m) return { success = false, running = true, error = m } end,
	sample_running = function() return false end,
	parse_pcap = function() return {} end,
}
appsm.setup(deps)

-- 4a. seed_presets alias folding & migration
local renames = appsm.seed_presets(apps_db, true)
check("seed_presets sets preset_ver", apps_db.preset_ver == presetsm.version)
check("seed_presets folds DOUYIN alias", renames["DOUYIN"] ~= nil)
local folded_st = jsonm.load(appstats_f, function() return {} end)
local target_name = renames["DOUYIN"]
check("seed_presets migrates appstats", folded_st.apps and folded_st.apps["DOUYIN"] == nil and folded_st.apps[target_name] == 1234)
local folded_ips = jsonm.load(appips_f, function() return {} end)
check("seed_presets migrates app_ips", folded_ips["DOUYIN"] == nil and type(folded_ips[target_name]) == "table" and folded_ips[target_name][1] == "1.1.1.1")
local folded_qos = jsonm.load(qos_f, function() return {} end)
check("seed_presets migrates app_qos", folded_qos.rules and folded_qos.rules[1] and folded_qos.rules[1].app == target_name)

-- 4b. prefsset validation
local p_ok = appsm.prefsset('{"poll_sec":2,"sort":"bytes","bento":[{"id":"clients","w":8,"h":2,"visible":true}]}')
check("prefsset accepts valid object", p_ok and p_ok.success == true and p_ok.prefs and p_ok.prefs.poll_sec == 2)
local p_lang_zh = appsm.prefsset('{"lang":"zh"}')
check("prefsset accepts lang=zh", p_lang_zh and p_lang_zh.success == true and p_lang_zh.prefs and p_lang_zh.prefs.lang == "zh")
local p_lang_en = appsm.prefsset('{"lang":"en"}')
check("prefsset accepts lang=en", p_lang_en and p_lang_en.success == true and p_lang_en.prefs and p_lang_en.prefs.lang == "en")
local p_lang_auto = appsm.prefsset('{"lang":"auto"}')
local p_lang_auto_get = appsm.prefsget()
check("prefsset accepts lang=auto and persists", p_lang_auto and p_lang_auto.success == true and p_lang_auto.prefs and p_lang_auto.prefs.lang == "auto" and p_lang_auto_get and p_lang_auto_get.prefs and p_lang_auto_get.prefs.lang == "auto")
local p_lang_fr = appsm.prefsset('{"lang":"fr"}')
check("prefsset rejects lang=fr", p_lang_fr and p_lang_fr.success == false)
local p_lang_num = appsm.prefsset('{"lang":1}')
check("prefsset rejects non-string lang", p_lang_num and p_lang_num.success == false)
local p_wp_bing = appsm.prefsset('{"wallpaper":"bing"}')
check("prefsset accepts wallpaper=bing", p_wp_bing and p_wp_bing.success == true and p_wp_bing.prefs and p_wp_bing.prefs.wallpaper == "bing")
local p_wp_solid = appsm.prefsset('{"wallpaper":"solid"}')
check("prefsset accepts wallpaper=solid", p_wp_solid and p_wp_solid.success == true and p_wp_solid.prefs and p_wp_solid.prefs.wallpaper == "solid")
local p_wp_other = appsm.prefsset('{"wallpaper":"other"}')
check("prefsset rejects wallpaper=other", p_wp_other and p_wp_other.success == false)
local p_wp_num = appsm.prefsset('{"wallpaper":123}')
check("prefsset rejects non-string wallpaper", p_wp_num and p_wp_num.success == false)
local p_arr = appsm.prefsset('[1,2,3]')
check("prefsset rejects JSON array", p_arr and p_arr.success == false)
local p_bad_poll = appsm.prefsset('{"poll_sec":99}')
check("prefsset rejects out-of-range poll_sec", p_bad_poll and p_bad_poll.success == false)
local p_bad_type = appsm.prefsset('{"sort":123}')
check("prefsset rejects non-string sort", p_bad_type and p_bad_type.success == false)

-- 4c. sigadd validation
local s_tld = appsm.sigadd("CustomApp", "tcp", "443", "com")
check("sigadd rejects TLD hijack 'com'", s_tld and s_tld.success == false)
local s_dp = appsm.sigadd("CustomApp", "tcp", "80 or 1", "good.example.com")
check("sigadd rejects invalid dport '80 or 1'", s_dp and s_dp.success == false)
local s_ok = appsm.sigadd("CustomApp", "tcp", "443", "good.example.com")
check("sigadd accepts valid host + dport", s_ok and s_ok.success == true)

-- 4d. qosadd validation
local q_bad1 = appsm.qosadd("1.2.3.4 foo", "CustomApp", "cs1")
check("qosadd rejects bad ip (space)", q_bad1 and q_bad1.success == false)
local q_bad2 = appsm.qosadd("1.2.3.4; drop", "CustomApp", "cs1")
check("qosadd rejects bad ip (semicolon)", q_bad2 and q_bad2.success == false)
local q_bad_app = appsm.qosadd("1.2.3.4", "bad;app{}", "cs1")
check("qosadd rejects injection in app name", q_bad_app and q_bad_app.success == false)
local q_ok = appsm.qosadd("1.2.3.4", "CustomApp", "cs1")
check("qosadd accepts valid ip + app", q_ok and q_ok.success == true)
local q_noip = appsm.qosadd("", "CustomApp", "cs1")
check("qosadd accepts empty ip + app", q_noip and q_ok.success == true and q_noip.success == true)

-- ---------- 5. zora.proxy ----------
local empty_conns = proxym.fetch_connections({ engine = "none" })
check("proxy fetch_connections engine=none returns empty", type(empty_conns) == "table" and #empty_conns == 0)
local lat_nil, lat_err = proxym.probe_proxy_latency({ engine = "none" })
check("proxy probe_proxy_latency engine=none returns nil + reason", lat_nil == nil and type(lat_err) == "string" and lat_err ~= "")

local clash_sample = jsonc.stringify({
	connections = {
		{
			id = "c-direct",
			upload = 120,
			download = 340,
			chains = { "DIRECT" },
			rule = "GEOIP,CN,DIRECT",
			metadata = {
				sourceIP = "192.168.1.10", sourcePort = "50001",
				destinationIP = "223.5.5.5", destinationPort = "53",
				network = "udp", host = "",
			},
		},
		{
			id = "c-final",
			upload = 500,
			download = 1500,
			chains = { "HK-01", "Final" },
			rule = "MATCH",
			metadata = {
				sourceIP = "192.168.1.10", sourcePort = "50002",
				destinationIP = "1.2.3.4", destinationPort = "443",
				network = "tcp", host = "api.example.com",
			},
		},
	},
})
local orig_exec = os.execute
proxym.setup({ read_all = function() return clash_sample end })
os.execute = function() return 0 end
local ok_fc, c_norm = pcall(proxym.fetch_connections, { engine = "openclash", clash_api = "http://127.0.0.1:9090", secret = "" })
os.execute = orig_exec
proxym.setup({})
check("proxy normalizes Clash direct connection (is_direct=true, is_final=false)",
	ok_fc and type(c_norm) == "table" and c_norm[1] and c_norm[1].is_direct == true and c_norm[1].is_final == false)
check("proxy normalizes Clash final connection (is_direct=false, is_final=true)",
	ok_fc and type(c_norm) == "table" and c_norm[2] and c_norm[2].is_direct == false and c_norm[2].is_final == true
	and c_norm[2].node == "HK-01" and c_norm[2].outbound == "Final" and c_norm[2].domain == "api.example.com")

-- 5b. Honk native UUID chain + group selection fallback resolution
local honk_nodes_sample = jsonc.stringify({
	nodes = {
		{ id = "n-tyo", name = "acck_tyo", protocol = "vless" },
		{ id = "n-sg",  name = "🇸🇬 新加坡01", protocol = "trojan" },
		{ id = "n-dir", name = "direct", protocol = "direct" },
	}
})
local honk_groups_sample = jsonc.stringify({
	{ id = "g-polaris", name = "Polaris", selection = { tcp_member_id = "n-tyo", udp_member_id = "n-tyo" } },
	{ id = "g-google",  name = "Google",  selection = { tcp_member_id = "g-polaris", udp_member_id = "g-polaris" } },
	{ id = "g-auto",    name = "auto",    selection = { tcp_member_id = "n-sg", udp_member_id = "n-sg" } },
})
local honk_conns_sample = jsonc.stringify({
	tcp = {
		{
			id = "hc-1", src = "192.168.1.10:51001", dst = "142.250.1.1:443",
			domain = "www.youtube.com", outbound = "Video",
			chain = { "g-auto", "n-sg" }, upload_bytes = "100", download_bytes = "200",
		},
		{
			id = "hc-2", src = "192.168.1.10:51002", dst = "172.217.1.1:443",
			domain = "api.google.com", outbound = "Google",
			chain = {}, upload_bytes = "300", download_bytes = "400",
		},
		{
			id = "hc-3", src = "192.168.1.10:51003", dst = "223.5.5.5:443",
			domain = "ali.example.cn", outbound = "D1rect",
			chain = { "n-dir" }, upload_bytes = "10", download_bytes = "20",
		},
	},
	udp = {},
})
local honk_read_idx = 0
local honk_payloads = { honk_conns_sample, honk_nodes_sample, honk_groups_sample }
proxym.setup({
	read_all = function()
		honk_read_idx = honk_read_idx + 1
		return honk_payloads[honk_read_idx] or ""
	end
})
os.execute = function() return 0 end
local ok_hc, h_norm = pcall(proxym.fetch_connections, { engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "s" })
os.execute = orig_exec
proxym.setup({})
check("honk resolves leaf node from chain UUID",
	ok_hc and type(h_norm) == "table" and h_norm[1] and h_norm[1].node == "🇸🇬 新加坡01" and h_norm[1].is_direct == false)
check("honk resolves leaf node recursively from group selection when chain is empty",
	ok_hc and type(h_norm) == "table" and h_norm[2] and h_norm[2].node == "acck_tyo" and h_norm[2].outbound == "Google" and h_norm[2].is_direct == false)
check("honk marks D1rect -> direct node as is_direct=true",
	ok_hc and type(h_norm) == "table" and h_norm[3] and h_norm[3].is_direct == true)

-- 5c. proxy url_encode, fetch_group_now & select_node (Clash API + Honk native API)
do
	check("proxy url_encode preserves unreserved chars",
		proxym.url_encode("Proxy-1_a.b~") == "Proxy-1_a.b~")
	check("proxy url_encode encodes spaces, slashes, and UTF-8 bytes",
		proxym.url_encode("My Group/HK") == "My%20Group%2FHK"
		and proxym.url_encode("节点 01") == "%E8%8A%82%E7%82%B9%2001")

	local s_nil = proxym.select_node({ engine = "openclash", clash_api = "http://127.0.0.1:9090" }, "", "HK-01")
	local s_badn = proxym.select_node({ engine = "openclash", clash_api = "http://127.0.0.1:9090" }, "Proxy", "bad\nnode")
	local s_none = proxym.select_node({ engine = "none" }, "Proxy", "HK-01")
	check("proxy select_node rejects empty group, control chars, and engine=none",
		s_nil == false and s_badn == false and s_none == false)

	-- Clash API PUT /proxies/<encoded_group> with {"name": node_name}
	local cap_cmd, cap_body = "", ""
	local mock_code, mock_resp = "204", ""
	proxym.setup({
		read_all = function(p)
			if p:find("zora-proxy-code.", 1, true) then return mock_code end
			if p:find("zora-proxy-resp.", 1, true) then return mock_resp end
			return ""
		end
	})
	os.execute = function(cmd)
		cap_cmd = tostring(cmd or "")
		local bf = cap_cmd:match("%-%-data%-binary%s+@'([^']+)'")
		if bf then
			local fh = io.open(bf, "r")
			if fh then cap_body = fh:read("*a") or ""; fh:close() end
		end
		return 0
	end
	local ok_cl, cl_ok, cl_msg = pcall(proxym.select_node,
		{ engine = "openclash", clash_api = "http://127.0.0.1:9090", secret = "tok123" },
		"My Group/1", "HK-01")
	local cap_cmd1, cap_body1 = cap_cmd, cap_body
	mock_code, mock_resp = "400", '{"message":"Selector update error"}'
	local ok_cl2, cl_fail, cl_err = pcall(proxym.select_node,
		{ engine = "singbox", clash_api = "http://127.0.0.1:9090", secret = "" },
		"Proxy", "MissingNode")
	os.execute = orig_exec
	proxym.setup({})
	local parsed_cl_body = jsonc.parse(cap_body1)
	check("proxy select_node sends Clash API PUT with encoded group & JSON body",
		ok_cl and cl_ok == true and cl_msg == "ok"
		and cap_cmd1:find("-X PUT", 1, true) ~= nil
		and cap_cmd1:find("/proxies/My%20Group%2F1", 1, true) ~= nil
		and cap_cmd1:find("Authorization: Bearer tok123", 1, true) ~= nil
		and type(parsed_cl_body) == "table" and parsed_cl_body.name == "HK-01")
	check("proxy select_node surfaces Clash API 400 error message",
		ok_cl2 and cl_fail == false and cl_err == "Selector update error")

	-- Honk native API PUT /api/v1/groups/<group_id>/selection with {"member_id": ..., "network": "both"}
	local h_cmd, h_body = "", ""
	local h_idx = 0
	local h_fetches = { honk_nodes_sample, honk_groups_sample }
	proxym.setup({
		read_all = function(p)
			if p:find("zora-proxy-code.", 1, true) then return "200" end
			if p:find("zora-proxy-resp.", 1, true) then return "{}" end
			h_idx = h_idx + 1
			return h_fetches[h_idx] or ""
		end
	})
	os.execute = function(cmd)
		local s = tostring(cmd or "")
		if s:find("-X PUT", 1, true) then
			h_cmd = s
			local bf = s:match("%-%-data%-binary%s+@'([^']+)'")
			if bf then
				local fh = io.open(bf, "r")
				if fh then h_body = fh:read("*a") or ""; fh:close() end
			end
		end
		return 0
	end
	local ok_hk, hk_ok, hk_msg = pcall(proxym.select_node,
		{ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "hsec" },
		"Polaris", "🇸🇬 新加坡01")
	-- Also test fetch_group_now resolving nested group Google -> Polaris -> acck_tyo
	h_idx = 0
	local ok_gn, gnow = pcall(proxym.fetch_group_now,
		{ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "hsec" })
	os.execute = orig_exec
	proxym.setup({})
	local parsed_hk_body = jsonc.parse(h_body)
	check("proxy select_node sends Honk native PUT /api/v1/groups/{id}/selection",
		ok_hk and hk_ok == true and hk_msg == "ok"
		and h_cmd:find("/api/v1/groups/g-polaris/selection", 1, true) ~= nil
		and type(parsed_hk_body) == "table" and parsed_hk_body.member_id == "n-sg"
		and parsed_hk_body.network == "both")
	check("proxy fetch_group_now resolves Honk group_now recursively",
		ok_gn and type(gnow) == "table" and gnow["Polaris"] == "acck_tyo"
		and gnow["Google"] == "acck_tyo" and gnow["auto"] == "🇸🇬 新加坡01")
end

-- ---------- 6. zora.modules ----------
local mod_appstats_f = tmpdir .. "/mod_appstats.json"
jsonm.save(mod_appstats_f, {
	day = os.date("%Y-%m-%d"),
	apps = {},
	dev = {},
	proxy = { ["Proxy"] = 5000 },
	node = { ["HK-01"] = 5000 },
	ph = { ["api.example.com"] = { b = 5000, g = { ["Proxy"] = 5000 }, n = { ["HK-01"] = 5000 } } },
})
local mock_engine = { engine = "none", label = "未启用" }
modm.setup({
	STATE_DIR = tmpdir,
	APPSTAT_FILE = mod_appstats_f,
	AUTODIR_DRY = tmpdir .. "/autodirect-dry.log",
	autodirect_running = function() return false end,
	LOGIN_LOG = tmpdir .. "/login.log",
	PENDING_FILE = tmpdir .. "/pending.json",
	DOMAIN_FILE = tmpdir .. "/domains.json",
	GROUPS_FILE = tmpdir .. "/groups.json",
	load_json_map = deps.load_json_map,
	save_json_map = deps.save_json_map,
	load_apps = deps.load_apps,
	classify_flow = function() return nil end,
	collect_devices_lite = deps.collect_devices_lite,
	geo_lookup = function() return nil end,
	domain_hits = function() return { enabled = false, count = 0, hits = {} } end,
	group_list = function() return { groups = {} } end,
	port_list = function() return { rules = {} } end,
	port_presets = function() return { presets = {} } end,
	read_all = deps.read_all,
	trim = deps.trim,
	shq = jsonm.shq,
	ok = deps.ok,
	err = deps.err,
	proxy = {
		detect = function() return mock_engine end,
		fetch_connections = function() return {} end,
		probe_proxy_latency = function() return nil end,
		fetch_group_now = function() return { Proxy = "HK-01" } end,
		select_node = function(info, g, n)
			if g == "FailGrp" then return false, "rejected" end
			return true, "ok"
		end,
		invalidate_meta = function() end,
	},
})

local pl0 = modm.proxyledger()
check("modules proxyledger available=false + reason when engine=none",
	pl0 and pl0.available == false and type(pl0.reason) == "string" and pl0.reason ~= "")
local ad0 = modm.autodirectview()
check("modules autodirectview available=false, writable=false + reason when engine=none",
	ad0 and ad0.available == false and ad0.writable == false and type(ad0.reason) == "string" and ad0.reason ~= "")
local act0 = modm.autodirectact("prioritize", "foo.com")
check("modules autodirectact prioritize returns success=false when engine=none",
	act0 and act0.success == false)
local lf0 = modm.liveflows(30, "all", "")
check("modules liveflows returns direct_only + engine=none when engine=none",
	lf0 and lf0.mode == "direct_only" and lf0.engine == "none")

mock_engine = { engine = "openclash", label = "OpenClash" }
local ad1 = modm.autodirectview()
check("modules autodirectview available=true, writable=false on openclash",
	ad1 and ad1.available == true and ad1.writable == false
	and ad1.enabled == false and ad1.run_hour == 2
	and type(ad1.dry_run) == "table" and ad1.dry_run.running == false
	and ad1.dry_run.ts == 0 and type(ad1.dry_run.log) == "table" and #ad1.dry_run.log == 0)

do
	local ad_cfg_path = tmpdir .. "/autodirect.json"
	jsonm.save(ad_cfg_path, { enabled = false, run_hour = 2, max_new = 40, exclude = { "sffyn.com" } })
	local en1 = modm.autodirectact("set_enabled", "1")
	local cfg1 = jsonm.load(ad_cfg_path, function() return {} end)
	check("modules autodirectact set_enabled=1 persists and preserves other keys",
		en1 and en1.success == true and en1.ok == true and en1.enabled == true
		and cfg1.enabled == true and cfg1.max_new == 40
		and type(cfg1.exclude) == "table" and cfg1.exclude[1] == "sffyn.com")

	local en0 = modm.autodirectact("set_enabled", "0")
	local cfg0 = jsonm.load(ad_cfg_path, function() return {} end)
	check("modules autodirectact set_enabled=0 persists enabled=false",
		en0 and en0.success == true and en0.ok == true and en0.enabled == false
		and cfg0.enabled == false and cfg0.max_new == 40)

	local en_bad = modm.autodirectact("set_enabled", "maybe")
	check("modules autodirectact set_enabled rejects invalid value",
		en_bad and en_bad.success == false)

	local hr_ok = modm.autodirectact("set_hour", "4")
	local hr_bad1 = modm.autodirectact("set_hour", "24")
	local hr_bad2 = modm.autodirectact("set_hour", "-1")
	check("modules autodirectact set_hour validates 0..23 and persists",
		hr_ok and hr_ok.success == true and hr_ok.ok == true and hr_ok.run_hour == 4
		and hr_bad1 and hr_bad1.success == false
		and hr_bad2 and hr_bad2.success == false)

	-- Write 25 lines to dry-run log and verify build_autodirectview returns last 20 lines + mtime
	local dry_f = io.open(tmpdir .. "/autodirect-dry.log", "w")
	for i = 1, 25 do dry_f:write("dry line " .. tostring(i) .. "\n") end
	dry_f:close()

	modm.autodirectact("set_enabled", "1")
	local ad2 = modm.autodirectview()
	check("modules autodirectview returns enabled, run_hour, and dry_run tail (20 lines + mtime)",
		ad2 and ad2.enabled == true and ad2.run_hour == 4
		and type(ad2.dry_run) == "table" and ad2.dry_run.running == false
		and type(ad2.dry_run.ts) == "number" and ad2.dry_run.ts > 0
		and type(ad2.dry_run.log) == "table" and #ad2.dry_run.log == 20
		and ad2.dry_run.log[1] == "dry line 6" and ad2.dry_run.log[20] == "dry line 25")
	modm.autodirectact("set_enabled", "0")
	check("modules _is_autodirect_cmdline matches real zora-autodirect invocations and ignores log-file args",
		modm._is_autodirect_cmdline("/bin/sh\0/usr/sbin/zora-autodirect\0dry\0") == true
		and modm._is_autodirect_cmdline("/usr/sbin/zora-autodirect\0run\0") == true
		and modm._is_autodirect_cmdline("busybox\0sh\0/usr/sbin/zora-autodirect\0dry\0") == true
		and modm._is_autodirect_cmdline("grep\0-rnE\0foo\0/tmp/zora-autodirect-dry.log\0") == false
		and modm._is_autodirect_cmdline("ash\0-c\0cat /tmp/zora-autodirect-dry.log\0") == false
		and modm._is_autodirect_cmdline("") == false)
end
local bset = modm.proxybudgetset('{"kind":"node","name":"HK-01","mult":2,"limit_gb":100}')
check("modules proxybudgetset persists node budget",
	bset and bset.success == true and bset.entry and bset.entry.mult == 2 and bset.entry.limit_gb == 100)
local pl1 = modm.proxyledger()
local hk_node = nil
for _, n in ipairs((pl1 and pl1.nodes) or {}) do
	if n.name == "HK-01" then hk_node = n; break end
end
check("modules proxyledger computes effective_bytes == bytes * 2",
	hk_node ~= nil and hk_node.bytes == 5000 and hk_node.effective_bytes == hk_node.bytes * 2 and hk_node.limit_gb == 100)

do
	local ps_bad1 = modm.proxyselect("", "HK-01")
	local ps_bad2 = modm.proxyselect("Proxy", "bad\rnode")
	local ps_fail = modm.proxyselect("FailGrp", "HK-01")
	local ps_ok = modm.proxyselect("Proxy", "HK-01")
	check("modules proxyselect validates inputs & propagates engine result",
		ps_bad1 and ps_bad1.success == false
		and ps_bad2 and ps_bad2.success == false
		and ps_fail and ps_fail.success == false and ps_fail.error == "rejected"
		and ps_ok and ps_ok.success == true and ps_ok.group == "Proxy" and ps_ok.node == "HK-01" and ps_ok.engine == "openclash")
	local saved_eng = mock_engine
	mock_engine = { engine = "none", label = "未启用" }
	local ps_none = modm.proxyselect("Proxy", "HK-01")
	mock_engine = saved_eng
	check("modules proxyselect fails cleanly when engine=none",
		ps_none and ps_none.success == false)
end

-- 6b. Bug 1: pseudo-node detection & GB byte-unit false-positive rejection
check("is_info_pseudo_node flags Traffic: 64.75 GB / 200 GB", modm.is_info_pseudo_node("Traffic: 64.75 GB / 200 GB") == true)
check("is_info_pseudo_node flags 剩余流量：270.75 GB", modm.is_info_pseudo_node("剩余流量：270.75 GB") == true)
check("is_info_pseudo_node flags 套餐到期 / 官网 / Expire:",
	modm.is_info_pseudo_node("套餐到期：2027-01-01") == true
	and modm.is_info_pseudo_node("官网：example.com") == true
	and modm.is_info_pseudo_node("Expire: 2027-01-01") == true)
check("is_info_pseudo_node ignores real node", modm.is_info_pseudo_node("🇬🇧英国") == false and modm.is_info_pseudo_node("acck_tyo") == false)

check("infer_node_cc does NOT match 200 GB or 64.75GB as GB",
	modm.infer_node_cc("Traffic: 64.75 GB / 200 GB") == ""
	and modm.infer_node_cc("剩余流量：270.75 GB") == ""
	and modm.infer_node_cc("Node 64.75GB") == "")
check("infer_node_cc matches real GB/UK/IATA/country nodes",
	modm.infer_node_cc("[GB] 01") == "GB"
	and modm.infer_node_cc("GB-01") == "GB"
	and modm.infer_node_cc("GB01") == "GB"
	and modm.infer_node_cc("United Kingdom | 01") == "GB"
	and modm.infer_node_cc("🇬🇧英国") == "GB"
	and modm.infer_node_cc("acck_tyo") == "JP"
	and modm.infer_node_cc("zgo_osa") == "JP")

-- ---------- 7. zora.presence ----------
local pres_tmp = tmpdir .. "/zora-presence.json"
local pres_file = tmpdir .. "/presence.json"
local pres_live = tmpdir .. "/zora-traffic-live.json"
local pres_hist = tmpdir .. "/zora-traffic-hist.json"
local pres_known = tmpdir .. "/known_devices.json"

local t0 = 1766450000
local cur_slot_t0 = math.floor(t0 / 900) * 900
local past_slot_2h = cur_slot_t0 - 7200
local past_hkey_2h = os.date("%Y-%m-%d %H", past_slot_2h)
local past_slot_1h = cur_slot_t0 - 3600
local past_hkey_1h = os.date("%Y-%m-%d %H", past_slot_1h)

jsonm.save(pres_known, {
	["aa:bb:cc:dd:ee:01"] = { first = t0 - 100000, assumed = false },
	["aa:bb:cc:dd:ee:02"] = { first = t0 - 50000, assumed = false },
})
jsonm.save(pres_hist, {
	hours = {
		[past_hkey_2h] = {
			du = 1000, dd = 9000, pu = 0, pd = 0,
			dev = {
				["192.168.1.10"] = { 1000, 9000, 0, 0 },
				["192.168.1.20"] = { 100, 200, 0, 0 }, -- < 4KB => slot state 1
			},
		},
		[past_hkey_1h] = {
			du = 500, dd = 5000, pu = 0, pd = 0,
			dev = {
				["192.168.1.10"] = { 500, 5000, 0, 0 },
			},
		},
	},
	days = {},
})
jsonm.save(pres_live, {
	ts = t0,
	dt = 2,
	bps = { ["192.168.1.10"] = { du = 500, dd = 2000, pu = 0, pd = 0 } },
	conns = { ["192.168.1.10"] = 6 },
})

local mock_devs = {
	{ mac = "aa:bb:cc:dd:ee:01", ip = "192.168.1.10", host = "MacBook", vendor = "Apple", blocked = false },
	{ mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.20", host = "Echo", vendor = "Amazon", blocked = false },
	{ mac = "aa:bb:cc:dd:ee:03", ip = "192.168.1.30", host = "Phone", vendor = "Apple", blocked = false },
}
local mock_neigh_str = ""
local mock_now = t0
local mock_l2_alive = {}
local mock_l2_probed = {}

presm.setup({
	STATE_DIR = tmpdir,
	PRESENCE_TMP = pres_tmp,
	PRESENCE_FILE = pres_file,
	LIVE_FILE = pres_live,
	HIST_TMP = pres_hist,
	HIST_FILE = pres_hist,
	KNOWN_FILE = pres_known,
	collect_devices_lite = function() return mock_devs end,
	read_neigh = function() return mock_neigh_str end,
	probe_l2_batch = function(ips)
		local out = {}
		for _, ip in ipairs(ips or {}) do
			mock_l2_probed[ip] = (mock_l2_probed[ip] or 0) + 1
			if mock_l2_alive[ip] then out[ip] = true end
		end
		return out
	end,
	load_json_map = deps.load_json_map,
	save_json_map = deps.save_json_map,
	read_all = deps.read_all,
	trim = deps.trim,
	ok = deps.ok,
	err = deps.err,
	now_fn = function() return mock_now end,
})

-- Cold boot: STALE accepted once for .20, .10 active via REACHABLE+live, .30 FAILED
mock_neigh_str = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:02 STALE\n"
	.. "192.168.1.30 lladdr aa:bb:cc:dd:ee:03 FAILED\n"

local pv0 = presm.view(t0)
check("presence view initializes & returns 96 slots",
	pv0 and pv0.success == true and pv0.slot_sec == 900 and pv0.slot_count == 96
	and pv0.end_ts - pv0.start_ts == 95 * 900)

local dev_map0 = {}
for _, dv in ipairs(pv0.devices or {}) do dev_map0[dv.mac] = dv end
local d1 = dev_map0["aa:bb:cc:dd:ee:01"]
local d2 = dev_map0["aa:bb:cc:dd:ee:02"]
local d3 = dev_map0["aa:bb:cc:dd:ee:03"]

check("presence cold boot marks REACHABLE active & STALE online, ignores FAILED",
	d1 and d1.online == true and d1.active == true and #d1.slots == 96 and d1.slots[96] == 2
	and d2 and d2.online == true and d2.slots[96] == 1
	and d3 and d3.online == false and d3.slots[96] == 0)

local idx_2h = math.floor((past_slot_2h - pv0.start_ts) / 900) + 1
check("presence backfills past slots from traffic_history.json (2 for >=4KB, 1 for <4KB)",
	d1 and d1.slots[idx_2h] == 2 and d2 and d2.slots[idx_2h] == 1 and d1.bytes_24h > 0)

-- Transition-only backfill: .10 (active in all observed hours) => 0 inferred events;
-- .20 (active at -2h, 0 at -1h) => 1 inferred offline event at -1h hour boundary
local inf_d1, inf_d2 = 0, 0
local inf_d2_ev = nil
for _, ev in ipairs(pv0.events or {}) do
	if ev.inferred == true and ev.mac == "aa:bb:cc:dd:ee:01" then inf_d1 = inf_d1 + 1 end
	if ev.inferred == true and ev.mac == "aa:bb:cc:dd:ee:02" then
		inf_d2 = inf_d2 + 1
		inf_d2_ev = ev
	end
end
check("presence transition-only backfill skips always-online .10 & infers .20 offline flip",
	inf_d1 == 0 and inf_d2 == 1 and inf_d2_ev and inf_d2_ev.kind == "offline"
	and inf_d2_ev.duration_s == 3600)

-- Advance 60s (< 90s hysteresis): .20 disappears from neigh, stays online (no live offline event)
mock_now = t0 + 60
mock_neigh_str = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:02 FAILED\n"
presm.sample(mock_now)
local pv1 = presm.view(mock_now)
local dev_map1 = {}
for _, dv in ipairs(pv1.devices or {}) do dev_map1[dv.mac] = dv end
local live_ev_cnt1 = 0
for _, ev in ipairs(pv1.events or {}) do
	if ev.inferred ~= true then live_ev_cnt1 = live_ev_cnt1 + 1 end
end
check("presence 90s hysteresis holds .20 online at +60s",
	dev_map1["aa:bb:cc:dd:ee:02"] and dev_map1["aa:bb:cc:dd:ee:02"].online == true
	and live_ev_cnt1 == 0)

-- Advance to +95s (>= 90s hysteresis): 1st L2 probe failure holds .20 online (miss_count=1); .30 comes online
mock_now = t0 + 95
mock_neigh_str = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:02 STALE\n"
	.. "192.168.1.30 lladdr aa:bb:cc:dd:ee:03 REACHABLE\n"
presm.sample(mock_now)
-- Rapid call at +98s (< 10s min interval) must be guarded & not duplicate work
presm.sample(t0 + 98)
local guarded_doc = jsonm.load(pres_tmp, function() return {} end)
check("presence 10s min interval guard skips rapid sample at +98s",
	guarded_doc and guarded_doc.last_sample == mock_now)
local pv1b = presm.view(mock_now)
local dev_map1b = {}
for _, dv in ipairs(pv1b.devices or {}) do dev_map1b[dv.mac] = dv end
check("presence holds .20 online after 1st L2 probe miss",
	dev_map1b["aa:bb:cc:dd:ee:02"] and dev_map1b["aa:bb:cc:dd:ee:02"].online == true
	and (mock_l2_probed["192.168.1.20"] or 0) == 1)

-- Advance to +110s: 2nd consecutive L2 probe failure cleanly marks .20 offline (ts=last_seen=t0)
mock_now = t0 + 110
presm.sample(mock_now)
local pv2 = presm.view(mock_now)
local dev_map2 = {}
for _, dv in ipairs(pv2.devices or {}) do dev_map2[dv.mac] = dv end
local ev_on30, ev_off20 = nil, nil
for _, ev in ipairs(pv2.events or {}) do
	if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:03" and ev.kind == "online" then ev_on30 = ev end
	if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:02" and ev.kind == "offline" then ev_off20 = ev end
end
check("presence marks .20 offline after 2 L2 probe misses (ts=last_seen) & emits online/offline events",
	dev_map2["aa:bb:cc:dd:ee:02"] and dev_map2["aa:bb:cc:dd:ee:02"].online == false
	and dev_map2["aa:bb:cc:dd:ee:03"] and dev_map2["aa:bb:cc:dd:ee:03"].online == true
	and ev_on30 ~= nil and ev_on30.ts == (t0 + 95) and ev_on30.vendor == "Apple"
	and ev_off20 ~= nil and ev_off20.ts == t0 and ev_off20.vendor == "Amazon")

-- Advance to +900s: .20 reconnects -> online event carries duration_s = 900 (offline_since=t0)
mock_now = t0 + 900
mock_neigh_str = "192.168.1.10 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:02 REACHABLE\n"
	.. "192.168.1.30 lladdr aa:bb:cc:dd:ee:03 REACHABLE\n"
presm.sample(mock_now)
local pv3 = presm.view(mock_now)
local dev_map3 = {}
for _, dv in ipairs(pv3.devices or {}) do dev_map3[dv.mac] = dv end
local ev_reconn20 = nil
for _, ev in ipairs(pv3.events or {}) do
	if ev.inferred ~= true and ev.mac == "aa:bb:cc:dd:ee:02" and ev.kind == "online" then
		ev_reconn20 = ev
	end
end
check("presence reconnect event computes offline_since duration_s=900",
	ev_reconn20 ~= nil and ev_reconn20.ts == mock_now and ev_reconn20.duration_s == 900)
check("presence classifies always_online & reports steady_online / flapped_devices",
	dev_map3["aa:bb:cc:dd:ee:01"] and dev_map3["aa:bb:cc:dd:ee:01"].always_online == true
	and dev_map3["aa:bb:cc:dd:ee:02"] and dev_map3["aa:bb:cc:dd:ee:02"].always_online == false
	and pv3.summary and pv3.summary.steady_online == 1 and pv3.summary.flapped_devices == 2)

-- 7b. Quiet STALE wired server answering L2 probe stays online with 0 false offline flaps;
--     genuinely disconnected device failing L2 probe twice transitions offline cleanly.
local pres_tmp2 = tmpdir .. "/zora-presence-l2.json"
local pres_file2 = tmpdir .. "/presence-l2.json"
local wired_devs = {
	{ mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.10", host = "PVE", vendor = "Proxmox", blocked = false },
	{ mac = "aa:bb:cc:dd:ee:20", ip = "192.168.1.20", host = "QNAP", vendor = "QNAP", blocked = false },
}
local wired_now = t0 + 3600
local wired_l2_alive = { ["192.168.1.10"] = true }
local wired_l2_probed = {}
local wired_neigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:10 REACHABLE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:20 REACHABLE\n"
presm.setup({
	STATE_DIR = tmpdir,
	PRESENCE_TMP = pres_tmp2,
	PRESENCE_FILE = pres_file2,
	LIVE_FILE = tmpdir .. "/no-live.json",
	HIST_TMP = tmpdir .. "/no-hist.json",
	HIST_FILE = tmpdir .. "/no-hist.json",
	KNOWN_FILE = pres_known,
	collect_devices_lite = function() return wired_devs end,
	read_neigh = function() return wired_neigh end,
	probe_l2_batch = function(ips)
		local out = {}
		for _, ip in ipairs(ips or {}) do
			wired_l2_probed[ip] = (wired_l2_probed[ip] or 0) + 1
			if wired_l2_alive[ip] then out[ip] = true end
		end
		return out
	end,
	load_json_map = deps.load_json_map,
	save_json_map = deps.save_json_map,
	read_all = deps.read_all,
	trim = deps.trim,
	ok = deps.ok,
	err = deps.err,
	now_fn = function() return wired_now end,
})
presm.sample(wired_now)
-- Both hosts age to STALE and stay quiet past 90s grace; PVE replies to L2 ARP, QNAP does not
wired_neigh = "192.168.1.10 lladdr aa:bb:cc:dd:ee:10 STALE\n"
	.. "192.168.1.20 lladdr aa:bb:cc:dd:ee:20 STALE\n"
wired_now = wired_now + 100
presm.sample(wired_now)
wired_now = wired_now + 15
presm.sample(wired_now)
wired_now = wired_now + 100
presm.sample(wired_now)
local pv_l2 = presm.view(wired_now)
local l2_map = {}
for _, dv in ipairs(pv_l2.devices or {}) do l2_map[dv.mac] = dv end
local pve_ev, qnap_off = 0, 0
for _, ev in ipairs(pv_l2.events or {}) do
	if ev.mac == "aa:bb:cc:dd:ee:10" then pve_ev = pve_ev + 1 end
	if ev.mac == "aa:bb:cc:dd:ee:20" and ev.kind == "offline" then qnap_off = qnap_off + 1 end
end
check("presence keeps quiet STALE wired PVE online via L2 probe with 0 false offline events",
	l2_map["aa:bb:cc:dd:ee:10"] and l2_map["aa:bb:cc:dd:ee:10"].online == true
	and l2_map["aa:bb:cc:dd:ee:10"].last_seen == wired_now
	and l2_map["aa:bb:cc:dd:ee:10"].slots[96] >= 1
	and (wired_l2_probed["192.168.1.10"] or 0) >= 2
	and pve_ev == 0)
check("presence marks disconnected QNAP offline cleanly after 2 consecutive L2 probe misses",
	l2_map["aa:bb:cc:dd:ee:20"] and l2_map["aa:bb:cc:dd:ee:20"].online == false
	and (wired_l2_probed["192.168.1.20"] or 0) == 2
	and qnap_off == 1)

-- ---------- 8. zora.version & zora.system (semver + current_version + hot update guards) ----------
check("zora.version returns 3.7.0", verm == "3.7.0")
check("compare_semver equal without/with v",
	sysm.compare_semver("3.1.0", "3.1.0") == 0
	and sysm.compare_semver("v3.1.0", "3.1.0") == 0
	and sysm.compare_semver("3.1.0", "v3.1.0") == 0)
check("compare_semver less/greater across minor/patch/multi-digit",
	sysm.compare_semver("3.1.0", "v3.2.0") == -1
	and sysm.compare_semver("3.10.0", "3.2.0") == 1
	and sysm.compare_semver("3.1.0", "3.1.1") == -1
	and sysm.compare_semver("4.0.0", "3.9.9") == 1)

local ver_f = tmpdir .. "/version"
local st_f = tmpdir .. "/update-status.json"
local chk_f = tmpdir .. "/update-check.json"
sysm.setup({
	version_file = ver_f,
	update_status_file = st_f,
	update_check_cache = chk_f,
	deps = { read_all = deps.read_all, load_json_map = deps.load_json_map, save_json_map = deps.save_json_map },
})
check("current_version falls back to zora.version when version file missing",
	sysm.current_version() == "3.7.0")
local vf = io.open(ver_f, "w")
if vf then vf:write("  3.2.1 \n"); vf:close() end
check("current_version reads and trims version file",
	sysm.current_version() == "3.2.1")
local vf2 = io.open(ver_f, "w")
if vf2 then vf2:write("   \n"); vf2:close() end
check("current_version falls back to 3.7.0 when version file is blank",
	sysm.current_version() == "3.7.0")

local ust_idle = sysm.updatestatus()
check("updatestatus returns idle + current when status file absent",
	ust_idle and ust_idle.success == true and ust_idle.state == "idle" and ust_idle.current == "3.7.0")

local bad_tag1 = sysm.updateapply("3.2.0; rm -rf /")
local bad_tag2 = sysm.updateapply("$(id)")
check("updateapply rejects shell injection version tags",
	bad_tag1 and bad_tag1.success == false and bad_tag2 and bad_tag2.success == false)

-- 8b. updatecheck redirect fallback on GitHub API 403 rate limit
local mock_api_code, mock_api_body, mock_red_line = "403", "", ""
sysm.setup({
	version_file = ver_f,
	update_status_file = st_f,
	update_check_cache = chk_f,
	deps = {
		read_all = function(p)
			if p:find("zora-upd-code.", 1, true) then return mock_api_code end
			if p:find("zora-upd-api.", 1, true) then return mock_api_body end
			if p:find("zora-upd-red.", 1, true) then return mock_red_line end
			return deps.read_all(p)
		end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
	},
})
os.execute = function() return 0 end
mock_red_line = "302 https://github.com/rheatin/zora/releases/tag/v3.8.0\n"
local ok_u1, u1 = pcall(sysm.updatecheck, true)
mock_red_line = "302 https://github.com/rheatin/zora/releases/tag/v3.7.0\n"
local ok_u2, u2 = pcall(sysm.updatecheck, true)
mock_red_line = "302 https://github.com/rheatin/zora/releases\n"
local ok_u3, u3 = pcall(sysm.updatecheck, true)
mock_red_line = "000 \n"
local ok_u4, u4 = pcall(sysm.updatecheck, true)
os.execute = orig_exec
check("updatecheck 403 falls back to redirect & detects newer version",
	ok_u1 and u1 and u1.status == "update_available" and u1.has_update == true
	and u1.latest == "3.8.0" and u1.tag_name == "v3.8.0"
	and u1.html_url == "https://github.com/rheatin/zora/releases/tag/v3.8.0"
	and u1.tarball_url == "https://github.com/rheatin/zora/releases/download/v3.8.0/zora-3.8.0.tar.gz"
	and u1.sha_url == "https://github.com/rheatin/zora/releases/download/v3.8.0/zora-3.8.0.tar.gz.sha256")
check("updatecheck 403 redirect same version reports up_to_date",
	ok_u2 and u2 and u2.status == "up_to_date" and u2.has_update == false and u2.latest == "3.7.0")
check("updatecheck 403 redirect to /releases reports no_release",
	ok_u3 and u3 and u3.status == "no_release" and u3.has_update == false)
check("updatecheck 403 with unreachable redirect reports offline HTTP 403",
	ok_u4 and u4 and u4.status == "offline" and u4.error == "HTTP 403")

-- 8c. Bing daily wallpaper get & refresh (JPEG magic, size > 20KB, 6h cache, safe error handling)
local bing_img_f = tmpdir .. "/bing-daily.jpg"
local bing_meta_f = tmpdir .. "/bing.json"
local bing_cache_f = tmpdir .. "/zora-bing.json"
local today_ymd = os.date("%Y%m%d")
local mock_bing_api = jsonc.stringify({
	images = {
		{
			startdate = today_ymd,
			url = "/th?id=OHR.Test_ZH-CN1234_1920x1080.jpg",
			title = "Alpine Dawn",
			copyright = "Alpine Dawn (© Test)",
		},
	},
})
local mock_bing_bytes = "\255\216\255\224" .. string.rep("A", 24000)
local bing_exec_cnt = 0
sysm.setup({
	bing_img = bing_img_f,
	bing_meta = bing_meta_f,
	bing_cache = bing_cache_f,
	deps = {
		read_all = function(p)
			if p:find("zora-bing-api.", 1, true) then return mock_bing_api end
			return deps.read_all(p)
		end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
	},
})
local wp0 = sysm.wallpaper_get()
check("wallpaper_get reports ready=false when image missing",
	wp0 and wp0.success == true and wp0.ready == false and wp0.url == "")

os.execute = function(cmd)
	if type(cmd) == "string" and cmd:find("curl ", 1, true) and cmd:find("bing-daily.jpg.tmp.", 1, true) then
		bing_exec_cnt = bing_exec_cnt + 1
		local outp = cmd:match("%-o%s+'([^']+)'")
		if outp and mock_bing_bytes then
			local fh = io.open(outp, "wb")
			if fh then fh:write(mock_bing_bytes); fh:close() end
		end
	end
	return 0
end
local ok_wp1, wp1 = pcall(sysm.wallpaper_refresh, false)
local ok_wp2, wp2 = pcall(sysm.wallpaper_refresh, false)
local bing_cnt_cached = bing_exec_cnt
local wp_get1 = sysm.wallpaper_get()
-- Corrupt image on forced refresh must fail WITHOUT deleting existing good image
mock_bing_bytes = "NOTAJPEG"
local ok_wp3, wp3 = pcall(sysm.wallpaper_refresh, true)
local wp_get2 = sysm.wallpaper_get()
os.execute = orig_exec
check("wallpaper_refresh installs valid JPEG, writes meta, and caches for 6h",
	ok_wp1 and wp1 and wp1.success == true and wp1.ready == true and wp1.cached == false
	and wp1.title == "Alpine Dawn" and wp1.startdate == today_ymd
	and ok_wp2 and wp2 and wp2.success == true and wp2.cached == true and bing_cnt_cached == 1
	and wp_get1 and wp_get1.ready == true and wp_get1.url == ("/luci-static/zora/bing-daily.jpg?d=" .. today_ymd))
check("wallpaper_refresh rejects invalid JPEG and preserves existing good wallpaper",
	ok_wp3 and wp3 and wp3.success == false
	and wp_get2 and wp_get2.ready == true and wp_get2.title == "Alpine Dawn")
sysm.setup({})

-- ---------- 9. zora.domains (ujail inode-preserving render_hosts + /tmp/hosts mirror) ----------
do
	check("domains.is_token accepts valid hostnames & rejects bad tokens",
		domm.is_token("ad.doubleclick.net") == true
		and domm.is_token("com") == false
		and domm.is_token("1.2.3.4") == false
		and domm.is_token("router.lan") == false
		and domm.is_token("bad host.com") == false)

	local dom_file = tmpdir .. "/domains.json"
	local dom_hosts = tmpdir .. "/domainblock.hosts"
	local live_dir = tmpdir .. "/tmp_hosts"
	os.execute("mkdir -p " .. live_dir .. " 2>/dev/null")
	local live_hosts = live_dir .. "/zora-domainblock.hosts"

	domm.setup({
		domain_file = dom_file,
		hosts = dom_hosts,
		live_hosts_dir = live_dir,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
	})

	jsonm.save(dom_file, {
		enabled = true,
		names = { ["ad.example.test"] = { since = 1, source = "manual" } },
	})
	local ok_r1 = domm.render_hosts()
	local ino1 = nfs.stat(dom_hosts, "ino")
	local body_m1 = deps.read_all(dom_hosts) or ""
	local body_l1 = deps.read_all(live_hosts) or ""
	local leftover_live = os.execute("ls " .. live_dir .. "/.zora-domainblock.*.tmp >/dev/null 2>&1") == 0
	check("domains.render_hosts writes main + live_hosts_dir files with no leftover tmp",
		ok_r1 == true and ino1 ~= nil and leftover_live == false
		and body_m1:find("0.0.0.0 ad.example.test\n", 1, true) ~= nil
		and body_m1:find(":: ad.example.test\n", 1, true) ~= nil
		and body_l1:find("0.0.0.0 ad.example.test\n", 1, true) ~= nil
		and body_l1:find(":: ad.example.test\n", 1, true) ~= nil)

	-- Updating list must overwrite main file IN-PLACE (same inode!) and refresh live mirror
	jsonm.save(dom_file, {
		enabled = true,
		names = {
			["ad.example.test"] = { since = 1, source = "manual" },
			["tracker.example.test"] = { since = 2, source = "manual" },
		},
	})
	local ok_r2 = domm.render_hosts()
	local ino2 = nfs.stat(dom_hosts, "ino")
	local body_m2 = deps.read_all(dom_hosts) or ""
	local body_l2 = deps.read_all(live_hosts) or ""
	check("domains.render_hosts preserves main file inode across updates (ujail safe)",
		ok_r2 == true and ino2 == ino1
		and body_m2:find("0.0.0.0 tracker.example.test\n", 1, true) ~= nil
		and body_l2:find("0.0.0.0 tracker.example.test\n", 1, true) ~= nil)

	-- Disabling must NOT unlink main file (same inode!) and must clear both files
	jsonm.save(dom_file, {
		enabled = false,
		names = { ["ad.example.test"] = { since = 1, source = "manual" } },
	})
	local ok_r3 = domm.render_hosts()
	local ino3 = nfs.stat(dom_hosts, "ino")
	local body_m3 = deps.read_all(dom_hosts) or ""
	local body_l3 = deps.read_all(live_hosts) or ""
	check("domains.render_hosts preserves inode & clears both files when disabled",
		ok_r3 == true and ino3 == ino1
		and body_m3:find("0.0.0.0", 1, true) == nil
		and body_l3:find("0.0.0.0", 1, true) == nil)

	-- 9b. Persistent Domain Allowlist (feed-refresh-proof + server-side search + override semantics)
	local lsys = require "luci.sys"
	local orig_sys_call = lsys.call
	local hup_calls = 0
	lsys.call = function(cmd)
		if type(cmd) == "string" and cmd:find("kill -HUP", 1, true) then
			hup_calls = hup_calls + 1
		end
		return 0
	end
	local ok_al_test, al_err = pcall(function()
		local feedm_al = require "zora.feeds"
		jsonm.save(dom_file, {
			enabled = true,
			names = {
				["t.co"] = { since = 100, source = "feed", feed = "19", note = "feed: Peter Lowe" },
				["ads.doubleclick.net"] = { since = 200, source = "feed", feed = "19", note = "feed: Peter Lowe" },
				["tracker.t.co.example.org"] = { since = 300, source = "manual" },
			},
		})
		-- Server-side search before allowing t.co (exact match ranks first even with newer substring matches)
		local l_pre = domm.list("T.CO")
		check("domains.list(q) performs case-insensitive substring search and ranks exact match first",
			l_pre and l_pre.success == true and l_pre.count == 3
			and type(l_pre.items) == "table" and #l_pre.items == 2
			and l_pre.items[1] and l_pre.items[1].domain == "t.co"
			and type(l_pre.allow) == "table" and l_pre.allow_count == 0)

		-- allow_add shadows feed-sourced t.co in names (for instant allow_del restore), persists in allow, omits from hosts, and HUPs dnsmasq
		local r_al = domm.allow_add("  T.CO. ", "Twitter")
		local body_al = deps.read_all(dom_hosts) or ""
		local body_al_live = deps.read_all(live_hosts) or ""
		local st_al = domm.load()
		check("domains.allow_add shadows feed t.co in names, stores in allow, and omits from hosts",
			r_al and r_al.success == true and r_al.name == "t.co"
			and r_al.removed_block == true and r_al.count == 3 and r_al.allow_count == 1
			and st_al.names["t.co"] ~= nil and st_al.names["t.co"].source == "feed"
			and st_al.allow["t.co"] ~= nil and st_al.allow["t.co"].note == "Twitter"
			and body_al:find("0.0.0.0 t.co\n", 1, true) == nil
			and body_al:find("0.0.0.0 ads.doubleclick.net\n", 1, true) ~= nil
			and body_al_live:find("0.0.0.0 t.co\n", 1, true) == nil
			and hup_calls >= 1)

		-- Defensive write_hosts: even if names still had t.co alongside allow, render_hosts skips it
		st_al.names["t.co"] = { since = 999, source = "feed", feed = "19" }
		domm.save(st_al)
		domm.render_hosts()
		local body_def = deps.read_all(dom_hosts) or ""
		check("domains.render_hosts skips any domain present in allow even if present in names",
			body_def:find("0.0.0.0 t.co\n", 1, true) == nil
			and body_def:find(":: t.co\n", 1, true) == nil)
		st_al.names["t.co"] = nil
		domm.save(st_al)

		-- feeds.merge_feed_domains keeps shadowed t.co in names while still adding other feed domains
		feedm_al.setup({
			MAX_DOMAINS = 20000,
			load_domains = function() return domm.load() end,
			save_domains = function(doc) return domm.save(doc) end,
		})
		local changed = feedm_al.merge_feed_domains(
			{ id = 19, name = "Peter Lowe Ad Servers" },
			{ ["t.co"] = true, ["ads.doubleclick.net"] = true, ["new-ad.example.net"] = true },
			500
		)
		local st_after_feed = domm.load()
		check("feeds.merge_feed_domains shadows allowed t.co while adding other feed domains",
			changed == 2
			and st_after_feed.names["t.co"] == "19"
			and domm.entry_meta(st_after_feed.names["t.co"]).source == "feed"
			and st_after_feed.names["new-ad.example.net"] == "19"
			and st_after_feed.allow["t.co"] ~= nil)

		-- domains.list("t.co") shows t.co in allow and marks shadowed entry in items
		local l_post = domm.list("t.co")
		local tco_item = nil
		for _, it in ipairs(l_post.items or {}) do
			if it.domain == "t.co" then tco_item = it end
		end
		check("domains.list returns allow & allow_count and marks shadowed t.co as allowed",
			l_post and l_post.allow_count == 1
			and type(l_post.allow) == "table" and #l_post.allow == 1
			and l_post.allow[1].name == "t.co" and l_post.allow[1].note == "Twitter"
			and tco_item ~= nil and tco_item.allowed == true and tco_item.shadowed == true)

		-- allow_del removes t.co from allow
		local r_del = domm.allow_del("t.co")
		local st_del = domm.load()
		check("domains.allow_del removes domain from allow",
			r_del and r_del.success == true and r_del.name == "t.co" and r_del.allow_count == 0
			and st_del.allow["t.co"] == nil)

		-- Explicit domains.add("t.co") clears prior allow so manual block wins
		domm.allow_add("t.co", "temp")
		local r_blk = domm.add("t.co")
		local st_blk = domm.load()
		local body_blk = deps.read_all(dom_hosts) or ""
		check("domains.add clears allow so explicit manual block wins",
			r_blk and r_blk.success == true
			and st_blk.allow["t.co"] == nil
			and st_blk.names["t.co"] ~= nil
			and body_blk:find("0.0.0.0 t.co\n", 1, true) ~= nil)

		-- Rejects invalid domain token
		local r_bad = domm.allow_add("not_a_domain")
		check("domains.allow_add rejects invalid domain tokens",
			r_bad and r_bad.success == false)
	end)
	lsys.call = orig_sys_call
	if not ok_al_test then
		check("domains allowlist test block ran without error: " .. tostring(al_err), false)
	end
end

-- ---------- 10. zora.traffic.devicetraffic ----------
do
	local trm = require "zora.traffic"
	local dt_hist = tmpdir .. "/devicetraffic-hist.json"
	local dt_live = tmpdir .. "/devicetraffic-live.json"
	local dt_now = os.time({ year = 2026, month = 6, day = 15, hour = 14, min = 30, sec = 0 })

	trm.setup({
		HIST_TMP = dt_hist,
		HIST_FILE = dt_hist,
		LIVE_FILE = dt_live,
		now_fn = function() return dt_now end,
	})

	local bad_ips = { "", "   ", "not-an-ip", "192.168.1.999", "192.168.1.10/24", "2001:db8::1", 123 }
	local all_bad_ok = true
	for _, bip in ipairs(bad_ips) do
		local r = trm.devicetraffic(bip)
		if not (type(r) == "table" and r.ok == false and r.error == "invalid ip"
			and type(r.days) == "table" and #r.days == 0
			and type(r.hours) == "table" and #r.hours == 0
			and type(r.available_days) == "table" and #r.available_days == 0) then
			all_bad_ok = false
		end
	end
	local r_nil = trm.devicetraffic(nil)
	check("traffic.devicetraffic rejects invalid IPs with ok=false and empty arrays",
		all_bad_ok and r_nil and r_nil.ok == false and #r_nil.days == 0 and #r_nil.hours == 0 and #r_nil.available_days == 0)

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

	local res_all = trm.devicetraffic(" 192.168.1.10 ")
	check("traffic.devicetraffic returns metadata & retention",
		res_all and res_all.ok == true and res_all.ip == "192.168.1.10"
		and res_all.today == "2026-06-15" and res_all.now_hour == "14"
		and res_all.retention and res_all.retention.days == 30 and res_all.retention.hours == 168)

	check("traffic.devicetraffic sorts days descending, includes today even if 0, skips absent past days",
		#res_all.days == 3
		and res_all.days[1].day == "2026-06-15" and res_all.days[1].total == 0
		and res_all.days[2].day == "2026-06-14"
		and res_all.days[2].direct == 300 and res_all.days[2].proxy == 700
		and res_all.days[2].up == 400 and res_all.days[2].dn == 600 and res_all.days[2].total == 1000
		and res_all.days[3].day == "2026-06-01" and res_all.days[3].total == 260)

	check("traffic.devicetraffic returns available_days descending from hist.hours",
		#res_all.available_days == 2
		and res_all.available_days[1] == "2026-06-15"
		and res_all.available_days[2] == "2026-06-14")

	check("traffic.devicetraffic returns all non-zero hours ascending when day omitted",
		#res_all.hours == 3
		and res_all.hours[1].key == "2026-06-14 08" and res_all.hours[1].day == "2026-06-14" and res_all.hours[1].hour == "08"
		and res_all.hours[1].direct == 120 and res_all.hours[1].proxy == 300
		and res_all.hours[1].up == 140 and res_all.hours[1].dn == 280 and res_all.hours[1].total == 420
		and res_all.hours[2].key == "2026-06-14 15" and res_all.hours[2].total == 580
		and res_all.hours[3].key == "2026-06-15 10" and res_all.hours[3].total == 50)

	local res_day = trm.devicetraffic("192.168.1.10", " 2026-06-14 ")
	check("traffic.devicetraffic filters hours by day (including 0-byte existing buckets)",
		res_day and res_day.ok == true and #res_day.hours == 3
		and res_day.hours[1].key == "2026-06-14 08" and res_day.hours[1].total == 420
		and res_day.hours[2].key == "2026-06-14 09" and res_day.hours[2].total == 0
		and res_day.hours[3].key == "2026-06-14 15" and res_day.hours[3].total == 580
		and #res_day.available_days == 2)

	local res_old = trm.devicetraffic("192.168.1.10", "2026-06-01")
	check("traffic.devicetraffic returns empty hours for daily-only day",
		res_old and res_old.ok == true and #res_old.hours == 0 and #res_old.days == 3)

	-- 10b. STUN verdict cache persistence in tmpfs & surfacing in syshealth().gateway.stun
	local stun_cache_f = tmpdir .. "/zora-stun-cache.json"
	local stun_now = dt_now + 120
	trm.setup({
		STUN_CACHE = stun_cache_f,
		now_fn = function() return stun_now end,
		err = deps.err,
	})

	local sh_empty = trm.syshealth()
	check("traffic.syshealth omits gateway.stun when cache file is absent",
		sh_empty and sh_empty.success == true and type(sh_empty.gateway) == "table" and sh_empty.gateway.stun == nil)

	local mock_stun_out = jsonc.stringify({
		success = true,
		local_port = 45678,
		ok = true,
		fullcone = true,
		verdict = "EIM / Fullcone consistent",
		unique_ports = 1,
		unique_ips = 1,
		results = {
			{ server = "stun1:3478", region = "CN", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun2:3478", region = "CN", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun3:3478", region = "CN", ok = false, mapped = "", ip = "", port = 0, error = "timed out" },
			{ server = "stun4:3478", region = "INTL", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun5:3478", region = "INTL", ok = true, mapped = "1.2.3.4:45678", ip = "1.2.3.4", port = 45678, error = "" },
			{ server = "stun6:19302", region = "INTL", ok = false, mapped = "", ip = "", port = 0, error = "timed out" },
		},
	})
	os.execute = function(cmd)
		local outp = type(cmd) == "string" and cmd:match(">%s+'([^']+)'") or nil
		if outp then
			local fh = io.open(outp, "w")
			if fh then fh:write(mock_stun_out); fh:close() end
		end
		return 0
	end
	local ok_st, st_res = pcall(trm.stuncheck)
	os.execute = orig_exec
	check("traffic.stuncheck attaches ts/ok_count/total_count and saves compact tmpfs cache",
		ok_st and type(st_res) == "table" and st_res.success == true
		and st_res.ts == stun_now and st_res.ok_count == 4 and st_res.total_count == 6)

	local sh_cached = trm.syshealth()
	local gs = sh_cached and sh_cached.gateway and sh_cached.gateway.stun or nil
	check("traffic.syshealth surfaces cached STUN verdict on gateway.stun",
		type(gs) == "table"
		and gs.ok == true and gs.fullcone == true
		and gs.verdict == "EIM / Fullcone consistent"
		and gs.ok_count == 4 and gs.total_count == 6 and gs.proxied_count == 0
		and gs.unique_ports == 1 and gs.unique_ips == 1
		and gs.local_port == 45678 and gs.ts == stun_now
		and gs.results == nil)

	-- STUN with proxied outlier persists proxied_count and excludes proxied from ok_count/total_count
	local mock_stun_proxied = jsonc.stringify({
		success = true,
		local_port = 45679,
		wan_ip = "116.1.2.3",
		ok = true,
		fullcone = true,
		verdict = "EIM / Fullcone consistent",
		unique_ports = 1,
		unique_ips = 1,
		ok_count = 4,
		total_count = 5,
		proxied_count = 1,
		results = {
			{ server = "stun.chat.bilibili.com:3478", region = "CN", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.miwifi.com:3478", region = "CN", ok = false, mapped = "", ip = "", port = 0, proxied = false, error = "timed out" },
			{ server = "stun.douyucdn.cn:18000", region = "CN", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.voipbuster.com:3478", region = "INTL", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.cloudflare.com:3478", region = "INTL", ok = true, mapped = "116.1.2.3:45679", ip = "116.1.2.3", port = 45679, proxied = false, error = "" },
			{ server = "stun.l.google.com:19302", region = "INTL", ok = true, mapped = "34.1.2.3:61000", ip = "34.1.2.3", port = 61000, proxied = true, error = "" },
		},
	})
	os.execute = function(cmd)
		local outp = type(cmd) == "string" and cmd:match(">%s+'([^']+)'") or nil
		if outp then
			local fh = io.open(outp, "w")
			if fh then fh:write(mock_stun_proxied); fh:close() end
		end
		return 0
	end
	local ok_stp, st_prox = pcall(trm.stuncheck)
	os.execute = orig_exec
	local sh_prox = trm.syshealth()
	local gsp = sh_prox and sh_prox.gateway and sh_prox.gateway.stun or nil
	check("traffic.stuncheck persists proxied_count=1 and direct ok_count/total_count in tmpfs cache",
		ok_stp and type(st_prox) == "table" and st_prox.fullcone == true
		and st_prox.ok_count == 4 and st_prox.total_count == 5 and st_prox.proxied_count == 1
		and st_prox.cn_ok == 2 and st_prox.intl_ok == 3
		and type(gsp) == "table" and gsp.fullcone == true and gsp.proxied_count == 1
		and gsp.ok_count == 4 and gsp.total_count == 5 and gsp.cn_ok == 2 and gsp.intl_ok == 3)

	jsonm.save(stun_cache_f, { ts = stun_now, verdict = "" })
	local sh_bad = trm.syshealth()
	check("traffic.syshealth ignores cached STUN entry with empty verdict",
		sh_bad and sh_bad.gateway and sh_bad.gateway.stun == nil)

	trm.setup({})
end

-- ---------- 11. IP/CIDR classification, alias labels & geosite manual preservation ----------
;(function()
	local feedm = require "zora.feeds"
	local cls_apps = {
		seq = 2,
		apps = {
			{
				id = 1, name = "APPLE-CN", class = "other", feed = "7", generic = true,
				sigs = {
					{ proto = "tcp", dport = "", host = "apple.com.cn", dict = "" },
					{ proto = "tcp", dport = "", host = "appleconnect.apple.com", dict = "" },
				},
			},
			{
				id = 2, name = "APPLE", class = "other", feed = "7", generic = true,
				sigs = {
					{ proto = "tcp", dport = "", host = "apple.com", dict = "" },
				},
			},
		},
	}
	local learned = {}
	local idx_inv = 0
	appsm.setup({
		APPSTAT_FILE = appstats_f,
		APPIPS_FILE = appips_f,
		PREFS_FILE = prefs_f,
		QOS_FILE = qos_f,
		QOS_LEVELS = deps.QOS_LEVELS,
		load_apps = function() return cls_apps end,
		save_apps = function(d) cls_apps = d; return true end,
		load_appips = deps.load_appips,
		load_qos = deps.load_qos,
		apply_qos = deps.apply_qos,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		normalize_ip = netm.normalize_ip,
		is_private_ip = netm.is_private_ip,
		learn_app_ip = function(app, ip) learned[#learned + 1] = app .. "|" .. ip end,
		invalidate_idx = function() idx_inv = idx_inv + 1 end,
		trim = deps.trim,
		sig_usable = deps.sig_usable,
		ok = deps.ok,
		err = deps.err,
	})

	-- 11a. sigadd with ip + host stores manual=true, ip, host and upgrades existing host-only sig
	local r_bad_ip = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "not-an-ip")
	local r_priv_ip = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "192.168.1.50")
	local r_priv_cidr = appsm.sigadd("APPLE-CN", "", "", "", "10.0.0.0/8")
	check("sigadd rejects invalid and private/LAN IPs and CIDRs",
		r_bad_ip and r_bad_ip.success == false
		and r_priv_ip and r_priv_ip.success == false
		and r_priv_cidr and r_priv_cidr.success == false)

	local r_ip_host = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "114.94.64.6")
	local sl1 = appsm.siglist("APPLE-CN")
	local found_ac = nil
	local ac_cnt = 0
	for _, s in ipairs((sl1 and sl1.sigs) or {}) do
		if s.host == "appleconnect.apple.com" then
			found_ac = s
			ac_cnt = ac_cnt + 1
		end
	end
	check("sigadd with ip + host stores manual=true, ip, host, upgrades host-only sig, learns IP & invalidates IDX",
		r_ip_host and r_ip_host.success == true
		and ac_cnt == 1 and found_ac ~= nil
		and found_ac.ip == "114.94.64.6" and found_ac.host == "appleconnect.apple.com"
		and found_ac.manual == true
		and learned[1] == "APPLE-CN|114.94.64.6" and idx_inv >= 1)

	-- Deduplicating repeat call must not accumulate duplicate sigs
	local r_ip_dup = appsm.sigadd("APPLE-CN", "", "", "appleconnect.apple.com", "114.94.64.6")
	check("sigadd deduplicates identical ip + host sig",
		r_ip_dup and r_ip_dup.success == true and r_ip_dup.count == r_ip_host.count)

	-- 11b. sigadd promotes bare IPv4 / CIDR typed into host box into ip
	local r_prom = appsm.sigadd("APPLE-CN", "", "", "114.94.64.7", "")
	local r_cidr = appsm.sigadd("APPLE-CN", "", "", "17.253.0.0/16", "")
	local sl2 = appsm.siglist("APPLE-CN")
	local found_p1, found_p2 = nil, nil
	for _, s in ipairs((sl2 and sl2.sigs) or {}) do
		if s.ip == "114.94.64.7" then found_p1 = s end
		if s.ip == "17.253.0.0/16" then found_p2 = s end
	end
	check("sigadd promotes bare IPv4 & CIDR typed into host into ip with empty host",
		r_prom and r_prom.success == true and found_p1 ~= nil and found_p1.host == "" and found_p1.manual == true
		and r_cidr and r_cidr.success == true and found_p2 ~= nil and found_p2.host == "" and found_p2.manual == true)

	-- Add a CIDR with alias to test exact-over-CIDR preference
	local r_cidr_alias = appsm.sigadd("APPLE-CN", "", "", "cdn.apple-cn.example", "114.94.64.0/24")
	check("sigadd accepts CIDR + alias host", r_cidr_alias and r_cidr_alias.success == true)

	-- 11c. feeds.merge_geosite preserves manual=true / ip sigs across daily refresh,
	-- skips CHINA-LIST, and prunes previously imported feed-owned CHINA-LIST
	cls_apps.apps[#cls_apps.apps + 1] = {
		id = 3, name = "CHINA-LIST", class = "other", feed = "7", generic = true,
		sigs = { { proto = "tcp", dport = "", host = "cn", dict = "" } },
	}
	feedm.setup({
		load_apps = function() return cls_apps end,
		save_apps = function(d) cls_apps = d; return true end,
	})
	local made, updated, skipped = feedm.merge_geosite(
		{ id = 7, cls = "other" },
		{
			["APPLE-CN"] = { "apple.com.cn", "new-feed.apple.cn" },
			["APPLE"] = { "apple.com" },
			["CHINA-LIST"] = { "cn", "qq.com", "baidu.com" },
		})
	local sl_after = appsm.siglist("APPLE-CN")
	local has_new_feed, has_manual_ip, has_prom_ip = false, false, false
	for _, s in ipairs((sl_after and sl_after.sigs) or {}) do
		if s.host == "new-feed.apple.cn" then has_new_feed = true end
		if s.ip == "114.94.64.6" and s.host == "appleconnect.apple.com" and s.manual == true then
			has_manual_ip = true
		end
		if s.ip == "114.94.64.7" and s.manual == true then
			has_prom_ip = true
		end
	end
	local has_china_list = false
	for _, a in ipairs(cls_apps.apps or {}) do
		if a.name == "CHINA-LIST" then has_china_list = true end
	end
	check("feeds.merge_geosite refreshes feed domains while preserving manual/IP sigs",
		updated == 2 and has_new_feed and has_manual_ip and has_prom_ip)
	check("feeds.merge_geosite skips CHINA-LIST and prunes previously imported CHINA-LIST",
		skipped == 1 and has_china_list == false)

	-- 11d. Real zora.core IDX.build / classify_flow / IDX.ip_alias on generic=true app
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local core_fn, core_err = loadfile("./root/usr/libexec/rpcd/zora.core")
	check("zora.core compiles cleanly under Lua 5.1", core_fn ~= nil and core_err == nil)

	local s_pos = core_src:find("local function port_in(", 1, true)
	local e_pos = core_src:find("local function lan_prefix(", 1, true)
	check("zora.core classify_flow block located for harness", s_pos ~= nil and e_pos ~= nil and e_pos > s_pos)
	if s_pos and e_pos then
		local chunk = [[
			local netm = require "zora.net"
			local cidr_match = netm.cidr_match
			local APPIPS_FILE = ""
			local function load_json_map(_, def) return def() end
			local IDX = {}
		]] .. core_src:sub(s_pos, e_pos - 1) .. "\nreturn IDX, classify_flow, sig_usable\n"
		local loader, lerr = loadstring(chunk, "zora_classify_harness")
		check("zora.core classify_flow harness compiles", loader ~= nil and lerr == nil)
		if loader then
			local IDX_t, classify_fn, sig_usable_fn = loader()
			check("sig_usable returns true for IP-only signature",
				sig_usable_fn({ proto = "", dport = "", host = "", ip = "114.94.64.6" }, "other") == true)

			-- IP-only flow (domain == "") matches generic=true app APPLE-CN via explicit idx.ip
			local app_ip, conf_ip = classify_fn(cls_apps, "tcp", 443, "114.94.64.6", "")
			check("classify_flow matches IP-only flow on generic=true app APPLE-CN",
				app_ip ~= nil and app_ip.name == "APPLE-CN" and conf_ip == "high")

			-- IDX.ip_alias resolves exact IP alias over CIDR alias, and falls back to CIDR alias for sibling IP
			check("IDX.ip_alias resolves exact IP alias appleconnect.apple.com over CIDR",
				IDX_t.ip_alias(cls_apps, "114.94.64.6") == "appleconnect.apple.com")
			check("IDX.ip_alias falls back to CIDR alias for sibling IP in /24",
				IDX_t.ip_alias(cls_apps, "114.94.64.99") == "cdn.apple-cn.example")
			check("IDX.ip_alias returns empty string for unknown IP",
				IDX_t.ip_alias(cls_apps, "8.8.8.8") == "")

			-- Flow with host resolved from ip_alias also classifies as APPLE-CN
			local app_dom, conf_dom = classify_fn(cls_apps, "tcp", 443, "114.94.64.6", "appleconnect.apple.com")
			check("classify_flow matches combined host+ip signature by host on APPLE-CN",
				app_dom ~= nil and app_dom.name == "APPLE-CN" and conf_dom == "high")

			-- 11e. Bare TLD guard & suffix-over-label priority (CHINA-LIST "cn" & Bilibili 4K MCDN/PCDN)
			local prio_apps = {
				seq = 4,
				apps = {
					{
						id = 1, name = "CHINA-LIST", class = "other", feed = "16", generic = true,
						sigs = {
							{ proto = "tcp", dport = "", host = "cn", dict = "" },
							{ proto = "tcp", dport = "", host = "xn--fiqs8s", dict = "" },
							{ proto = "tcp", dport = "", host = "weirdtld", dict = "" },
						},
					},
					{
						id = 2, name = "BareAppleLabel", class = "other", curated = true, generic = false,
						sigs = {
							{ proto = "tcp", dport = "", host = "apple", dict = "" },
						},
					},
					{
						id = 3, name = "APPLE-CN", class = "other", feed = "16", generic = true,
						sigs = {
							{ proto = "tcp", dport = "", host = "appleconnect.apple.com", dict = "", manual = true },
						},
					},
					{
						id = 4, name = "哔哩哔哩", class = "video", curated = true, generic = false,
						sigs = {
							{ proto = "", dport = "", host = "bilivideo.cn", dict = "" },
							{ proto = "", dport = "", host = "mcdn.bilivideo.cn", dict = "" },
							{ proto = "", dport = "", host = "edge.mountaintoys.cn", dict = "" },
							{ proto = "", dport = "", host = "mountaintoys.cn", dict = "" },
							{ proto = "", dport = "", host = "kuiniuca.com", dict = "" },
						},
					},
				},
			}
			local b1 = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", "upos-sz-mirror.bilivideo.cn")
			local b2 = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", "xy123.mcdn.bilivideo.cn")
			local b3 = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", "ebf529o.edge.mountaintoys.cn")
			local cn_other = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", "unrelated.example.cn")
			local weird_other = classify_fn(prio_apps, "tcp", 443, "1.2.3.4", "unrelated.example.weirdtld")
			check("classify_flow matches Bilibili 4K CDN/MCDN/PCDN domains and is never hijacked by bare 'cn' TLD",
				b1 ~= nil and b1.name == "哔哩哔哩"
				and b2 ~= nil and b2.name == "哔哩哔哩"
				and b3 ~= nil and b3.name == "哔哩哔哩"
				and cn_other == nil and weird_other == nil)
			local ac_prio = classify_fn(prio_apps, "tcp", 443, "114.94.64.6", "appleconnect.apple.com")
			check("classify_flow suffix_match beats bare idx.label (appleconnect.apple.com -> APPLE-CN over 'apple')",
				ac_prio ~= nil and ac_prio.name == "APPLE-CN")

			-- 11f. Two-tier IDX.appip_lookup + IDX.is_learnable_app_ip hygiene guard
			check("IDX.is_learnable_app_ip accepts routable public IPv4 addresses",
				IDX_t.is_learnable_app_ip("123.125.103.173") == true
				and IDX_t.is_learnable_app_ip("140.82.113.4") == true
				and IDX_t.is_learnable_app_ip("100.63.0.1") == true
				and IDX_t.is_learnable_app_ip("172.15.0.1") == true
				and IDX_t.is_learnable_app_ip("172.32.0.1") == true
				and IDX_t.is_learnable_app_ip("198.20.0.1") == true)
			check("IDX.is_learnable_app_ip rejects private, loopback, fake-IP, CGNAT, multicast, non-IPv4, and public DNS",
				IDX_t.is_learnable_app_ip("") == false
				and IDX_t.is_learnable_app_ip(nil) == false
				and IDX_t.is_learnable_app_ip("2001:db8::1") == false
				and IDX_t.is_learnable_app_ip("1.2.3.256") == false
				and IDX_t.is_learnable_app_ip("0.0.0.0") == false
				and IDX_t.is_learnable_app_ip("127.0.0.1") == false
				and IDX_t.is_learnable_app_ip("10.0.0.1") == false
				and IDX_t.is_learnable_app_ip("192.168.1.50") == false
				and IDX_t.is_learnable_app_ip("172.16.0.1") == false
				and IDX_t.is_learnable_app_ip("172.31.255.254") == false
				and IDX_t.is_learnable_app_ip("169.254.1.1") == false
				and IDX_t.is_learnable_app_ip("100.64.0.1") == false
				and IDX_t.is_learnable_app_ip("100.127.255.1") == false
				and IDX_t.is_learnable_app_ip("198.18.0.1") == false
				and IDX_t.is_learnable_app_ip("198.19.255.1") == false
				and IDX_t.is_learnable_app_ip("224.0.0.1") == false
				and IDX_t.is_learnable_app_ip("1.1.1.1") == false
				and IDX_t.is_learnable_app_ip("1.0.0.1") == false
				and IDX_t.is_learnable_app_ip("8.8.8.8") == false
				and IDX_t.is_learnable_app_ip("8.8.4.4") == false
				and IDX_t.is_learnable_app_ip("9.9.9.9") == false
				and IDX_t.is_learnable_app_ip("149.112.112.112") == false
				and IDX_t.is_learnable_app_ip("223.5.5.5") == false
				and IDX_t.is_learnable_app_ip("223.6.6.6") == false
				and IDX_t.is_learnable_app_ip("119.29.29.29") == false
				and IDX_t.is_learnable_app_ip("114.114.114.114") == false
				and IDX_t.is_learnable_app_ip("180.76.76.76") == false)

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
				CLOUDFLARE = { "104.16.1.1" },
				APPLE = { "104.16.1.1" },
			}
			IDX_t.appip_rev = nil
			IDX_t.appip_rev_gen = nil
			IDX_t.appip_src = nil

			local t1_hit = IDX_t.appip_lookup(tier_apps, "203.0.113.10")
			local t1_cls, t1_conf = classify_fn(tier_apps, "tcp", 443, "203.0.113.10", "")
			check("IDX.appip_lookup Tier 1 non-generic learned IP beats Tier 2 generic",
				t1_hit ~= nil and t1_hit.name == "CuratedApp"
				and t1_cls ~= nil and t1_cls.name == "CuratedApp" and t1_conf == "high")

			local t2_hit = IDX_t.appip_lookup(tier_apps, "123.125.103.173")
			local t2_cls, t2_conf = classify_fn(tier_apps, "tcp", 443, "123.125.103.173", "")
			check("IDX.appip_lookup Tier 2 resolves unambiguous single-owner generic IP (XIAOMI 123.125.103.173)",
				t2_hit ~= nil and t2_hit.name == "XIAOMI"
				and t2_cls ~= nil and t2_cls.name == "XIAOMI" and t2_conf == "high")

			local t2_amb = IDX_t.appip_lookup(tier_apps, "104.16.1.1")
			local t2_amb_cls = classify_fn(tier_apps, "tcp", 443, "104.16.1.1", "")
			check("IDX.appip_lookup Tier 2 returns nil for ambiguous IP claimed by two generic apps",
				t2_amb == nil and t2_amb_cls == nil)

			check("IDX.appip_lookup ignores polluted IPs (1.1.1.1, 198.18.0.1, 192.168.1.50)",
				IDX_t.appip_lookup(tier_apps, "1.1.1.1") == nil
				and IDX_t.appip_lookup(tier_apps, "198.18.0.1") == nil
				and IDX_t.appip_lookup(tier_apps, "192.168.1.50") == nil
				and classify_fn(tier_apps, "tcp", 443, "1.1.1.1", "") == nil
				and classify_fn(tier_apps, "tcp", 443, "198.18.0.1", "") == nil
				and classify_fn(tier_apps, "tcp", 443, "192.168.1.50", "") == nil)

			-- Reset synthetic appips before subsequent liveflows checks
			IDX_t.appips = {}
			IDX_t.appip_rev = nil
			IDX_t.appip_rev_gen = nil
			IDX_t.appip_src = nil

			check("zora.core learn_app_ip guards with IDX.is_learnable_app_ip",
				core_src:find("if not app or not IDX.is_learnable_app_ip(ip) then return end", 1, true) ~= nil)
			local dl_fn, dl_err = loadfile("./root/usr/sbin/zora-dnslearn")
			local dl_src = deps.read_all("./root/usr/sbin/zora-dnslearn") or ""
			check("zora-dnslearn compiles cleanly with 24h TTL and startup cache hydration",
				dl_fn ~= nil and dl_err == nil
				and dl_src:find("local TTL_SEC = 86400", 1, true) ~= nil
				and dl_src:find("hydrate_cache(last_flush)", 1, true) ~= nil)

			-- End-to-end check with modules.liveflows using ip_alias + classify_flow
			local orig_eng = mock_engine
			mock_engine = { engine = "honk", label = "Honk" }
			modm.setup({
				STATE_DIR = tmpdir,
				APPSTAT_FILE = mod_appstats_f,
				LOGIN_LOG = tmpdir .. "/login.log",
				PENDING_FILE = tmpdir .. "/pending.json",
				DOMAIN_FILE = tmpdir .. "/domains.json",
				GROUPS_FILE = tmpdir .. "/groups.json",
				load_json_map = deps.load_json_map,
				save_json_map = deps.save_json_map,
				load_apps = function() return cls_apps end,
				classify_flow = function(a, p, pt, ip, h) return classify_fn(a, p, pt, ip, h) end,
				ip_alias = function(a, ip) return IDX_t.ip_alias(a, ip) end,
				collect_devices_lite = deps.collect_devices_lite,
				geo_lookup = function() return nil end,
				domain_hits = function() return { enabled = false, count = 0, hits = {} } end,
				group_list = function() return { groups = {} } end,
				port_list = function() return { rules = {} } end,
				port_presets = function() return { presets = {} } end,
				read_all = deps.read_all,
				trim = deps.trim,
				shq = jsonm.shq,
				ok = deps.ok,
				err = deps.err,
				proxy = {
					detect = function() return mock_engine end,
					fetch_connections = function()
						return {
							{
								src_ip = "192.168.1.10", src_port = 52000,
								dst_ip = "114.94.64.6", dst_port = 443,
								network = "tcp", domain = "",
								outbound = "direct", node = "",
								up = 1024, dn = 4096, is_direct = true, is_final = false,
							},
						}
					end,
					probe_proxy_latency = function() return nil end,
				},
			})
			local lf_ip = modm.liveflows(30, "all", "114.94.64.6")
			mock_engine = orig_eng
			local row = lf_ip and lf_ip.flows and lf_ip.flows[1]
			check("modules.liveflows resolves domain=appleconnect.apple.com and app=APPLE-CN for 114.94.64.6",
				row ~= nil and row.dst_ip == "114.94.64.6"
				and row.domain == "appleconnect.apple.com" and row.app == "APPLE-CN")

			-- 11f. Geosite bare-token filter, skip list, alias pruning & curated zero-hijack classification
			do
				local pb_s = core_src:find("local function pb_varint(", 1, true)
				local pb_e = core_src:find("-- Domain types:", 1, true)
				local pb_loader = pb_s and pb_e and loadstring(core_src:sub(pb_s, pb_e - 1) .. "\nreturn pb_field\n", "zora_pb")
				local pb_field_fn = pb_loader and pb_loader()
				check("zora.core pb_field compiles for geosite_categories test", type(pb_field_fn) == "function")

				local function enc_varint(n)
					local out = {}
					while n >= 128 do
						out[#out + 1] = string.char((n % 128) + 128)
						n = math.floor(n / 128)
					end
					out[#out + 1] = string.char(n)
					return table.concat(out)
				end
				local function enc_bytes(tag, b)
					return enc_varint(tag * 8 + 2) .. enc_varint(#b) .. b
				end
				local function enc_uint(tag, v)
					return enc_varint(tag * 8) .. enc_varint(v)
				end
				local function enc_geosite_entry(code, items)
					local parts = { enc_bytes(1, code) }
					for _, it in ipairs(items) do
						parts[#parts + 1] = enc_bytes(2, enc_uint(1, it[1]) .. enc_bytes(2, it[2]))
					end
					return enc_bytes(1, table.concat(parts))
				end

				local gs_blob = table.concat({
					enc_geosite_entry("ALIBABA", {
						{ 2, "alipay" }, { 2, "taobao" }, { 2, "tmall" }, { 2, "alibaba" },
						{ 2, "alibabagroup.com" }, { 3, "cdn.alibaba.com" }, { 0, "ali-substr" },
					}),
					enc_geosite_entry("GOOGLE-REGISTRY-TLD", {
						{ 2, "app" }, { 2, "dev" }, { 2, "day" },
					}),
					enc_geosite_entry("BARE-ONLY", {
						{ 2, "cn" }, { 2, "apple" }, { 3, "google" },
					}),
				})

				local curated_db = {
					seq = 4,
					apps = {
						{
							id = 1, name = "GOOGLE-REGISTRY-TLD", class = "other", feed = "16", generic = true,
							sigs = { { proto = "tcp", dport = "", host = "app", dict = "" } },
						},
						{
							id = 2, name = "CONNECTIVITY-CHECK", class = "other", feed = "16", generic = true,
							sigs = { { proto = "tcp", dport = "", host = "connectivitycheck.gstatic.com", dict = "" } },
						},
						{
							id = 3, name = "WIN-SPY", class = "other", feed = "16", generic = true,
							sigs = { { proto = "tcp", dport = "", host = "telemetry.microsoft.com", dict = "" } },
						},
						{
							id = 4, name = "APPLE-CN", class = "other", feed = "16", generic = true,
							sigs = {
								{ proto = "tcp", dport = "", host = "apple.com.cn", dict = "" },
								{ proto = "", dport = "", host = "", ip = "114.94.64.6", dict = "", manual = true },
							},
						},
					},
				}

				feedm.setup({
					pb_field = pb_field_fn,
					load_apps = function() return curated_db end,
					save_apps = function(d) curated_db = d; return true end,
				})

				local parsed_cats = feedm.geosite_categories(gs_blob)
				check("feeds.geosite_categories drops dot-free bare tokens and bare-only categories",
					type(parsed_cats) == "table"
					and type(parsed_cats["ALIBABA"]) == "table"
					and #parsed_cats["ALIBABA"] == 2
					and parsed_cats["ALIBABA"][1] == "alibabagroup.com"
					and parsed_cats["ALIBABA"][2] == "cdn.alibaba.com"
					and parsed_cats["GOOGLE-REGISTRY-TLD"] == nil
					and parsed_cats["BARE-ONLY"] == nil)

				check("feeds.is_routing_geosite skips google-registry-tld, connectivity-check, win-spy & *-tld",
					feedm.is_routing_geosite("google-registry-tld") == true
					and feedm.is_routing_geosite("connectivity-check") == true
					and feedm.is_routing_geosite("win-spy") == true
					and feedm.is_routing_geosite("custom-tld") == true
					and feedm.is_routing_geosite("apple-cn") == false)

				-- Seed all curated presets (v6, 102 presets), then add legacy feed twins to verify merge_geosite pruning
				appsm.seed_presets(curated_db, false)
				local cf_preset = nil
				local cf_has_1111 = false
				for _, p in ipairs(presetsm.presets or {}) do
					if p.name == "Cloudflare" then
						cf_preset = p
						for _, h in ipairs(p.hosts or {}) do
							if h == "one.one.one.one" then cf_has_1111 = true end
						end
					end
				end
				check("app_presets bumped to version 6 with 102 curated presets including Cloudflare (one.one.one.one)",
					presetsm.version == 6 and #presetsm.presets == 102 and curated_db.preset_ver == 6
					and cf_preset ~= nil and cf_has_1111 == true)

				curated_db.seq = curated_db.seq + 1
				curated_db.apps[#curated_db.apps + 1] = {
					id = curated_db.seq, name = "BILIBILI-GAME", class = "other", feed = "16", generic = false,
					sigs = {
						{ proto = "tcp", dport = "", host = "biligame.com", dict = "" },
						{ proto = "", dport = "", host = "manual.biligame.test", ip = "198.51.100.10", dict = "", manual = true },
					},
				}
				curated_db.seq = curated_db.seq + 1
				curated_db.apps[#curated_db.apps + 1] = {
					id = curated_db.seq, name = "GOOGLE-DEEPMIND", class = "other", feed = "16", generic = false,
					sigs = { { proto = "tcp", dport = "", host = "deepmind.com", dict = "" } },
				}

				feedm.merge_geosite({ id = 16, cls = "other" }, {
					["GOOGLE-REGISTRY-TLD"] = { "app", "dev", "day", "registry.google" },
					["CONNECTIVITY-CHECK"] = { "connectivitycheck.gstatic.com" },
					["WIN-SPY"] = { "telemetry.microsoft.com" },
					["ALIBABA"] = { "alipay", "taobao", "alibabagroup.com" },
					["GOOGLE"] = { "google", "app", "google.com", "googleapis.com" },
					["APPLE"] = { "apple", "apple.com" },
					["APPLE-CN"] = { "apple.com.cn" },
					["BILIBILI-GAME"] = { "biligame.com" },
					["GOOGLE-DEEPMIND"] = { "deepmind.com" },
				})

				local by_n = {}
				local bare_feed_cnt = 0
				for _, a in ipairs(curated_db.apps) do
					by_n[a.name] = a
					if a.feed then
						for _, sg in ipairs(a.sigs or {}) do
							if sg.host and sg.host ~= "" and not sg.host:find(".", 1, true) then
								bare_feed_cnt = bare_feed_cnt + 1
							end
						end
					end
				end

				local acn_has_ip = false
				for _, sg in ipairs((by_n["APPLE-CN"] and by_n["APPLE-CN"].sigs) or {}) do
					if sg.ip == "114.94.64.6" and sg.manual == true then acn_has_ip = true end
				end
				local bili_migrated_manual = false
				for _, sg in ipairs((by_n["哔哩哔哩"] and by_n["哔哩哔哩"].sigs) or {}) do
					if sg.ip == "198.51.100.10" and sg.manual == true then bili_migrated_manual = true end
				end
				check("feeds.merge_geosite prunes skipped/aliased feed apps, drops bare tokens & preserves manual/IP sigs",
					bare_feed_cnt == 0
					and by_n["GOOGLE-REGISTRY-TLD"] == nil
					and by_n["CONNECTIVITY-CHECK"] == nil
					and by_n["WIN-SPY"] == nil
					and by_n["BILIBILI-GAME"] == nil
					and by_n["GOOGLE-DEEPMIND"] == nil
					and acn_has_ip == true
					and bili_migrated_manual == true)

				-- Curated zero-hijack classification checks across all target domains
				local function cls_name(h)
					local a = classify_fn(curated_db, "tcp", 443, "1.2.3.4", h)
					return a and a.name or nil
				end
				check("curated zero-hijack classification matches Slack, 支付宝, Gemini, Steam, HuggingFace & Webex",
					cls_name("app.slack.com") == "Slack"
					and cls_name("mobilegw-sibling.alipay.com") == "支付宝"
					and cls_name("aistudio.google.com") == "Gemini"
					and cls_name("daily-cloudcode-pa.googleapis.com") == "Gemini"
					and cls_name("dl.steam.clngaa.com") == "Steam"
					and cls_name("us.aws.cdn.hf.co") == "HuggingFace"
					and cls_name("locus-a.wbx2.com") == "Webex")
			end
		end
	end
end)()

-- ---------- 12. zora.evlog ----------
;(function()
	local evm = require "zora.evlog"
	local ev_dir = tmpdir .. "/evlog"
	os.execute("mkdir -p " .. ev_dir .. " 2>/dev/null")
	local ev_file = ev_dir .. "/events.log"
	local dbg_flag = ev_dir .. "/debug.flag"
	local login_f = ev_dir .. "/login.log"
	local audit_f = ev_dir .. "/block-audit.log"
	local ad_f = ev_dir .. "/autodirect.log"
	local upd_f = ev_dir .. "/update.log"

	local fake_now = 1775800000
	evm.setup({
		STATE_DIR = ev_dir,
		EVLOG_FILE = ev_file,
		DEBUG_FLAG = dbg_flag,
		LOGIN_LOG = login_f,
		AUDIT_LOG = audit_f,
		AUTODIRECT_LOG = ad_f,
		UPDATE_LOG = upd_f,
		lock = jsonm.lock,
		unlock = jsonm.unlock,
		skip_syslog = true,
		now_fn = function() return fake_now end,
	})

	-- 12a. debug fast-path skips when disabled, writes when enabled
	check("evlog.debug_enabled defaults to false", evm.debug_enabled() == false)
	local skip_ok = evm.append("debug", "daemon", "honkpoll", "should skip", { ms = 3 })
	check("evlog.append skips debug when disabled (zero I/O)",
		skip_ok == false and nfs.stat(ev_file) == nil)

	local dbg_on = evm.debug_set(true)
	check("evlog.debug_set(true) enables debug and logs info entry",
		dbg_on and dbg_on.ok == true and dbg_on.success == true and dbg_on.debug == true and evm.debug_enabled() == true)

	fake_now = fake_now + 1
	local dbg_w = evm.append("debug", "daemon", "honkpoll", "poll ok\r\nline2", { ms = 4, tag = "trace_alpha" })
	check("evlog.append writes debug when enabled and sanitizes newlines", dbg_w == true)

	local dbg_off = evm.debug_set(false)
	check("evlog.debug_set(false) disables debug",
		dbg_off and dbg_off.ok == true and dbg_off.debug == false and evm.debug_enabled() == false)

	fake_now = fake_now + 1
	check("evlog.append skips debug again after disable",
		evm.append("debug", "daemon", "honkpoll", "ignored again") == false)

	-- 12b. append error/warn/info + mirrored auth entry + synthetic historical logs
	fake_now = fake_now + 1
	evm.append("error", "action", "qosadd", "invalid dscp", { ip = "192.168.1.99", ms = 7 })
	local auth_ts = fake_now + 1
	evm.append("warn", "auth", "ssh_failure", evm.format_auth_msg("203.0.113.5", "root", "bad password"),
		{ ip = "203.0.113.5", user = "root", kind = "ssh", result = "failure" }, auth_ts)

	-- Synthetic login.log (contains 1 duplicate of mirrored entry + 1 unique success entry)
	local lf = io.open(login_f, "w")
	lf:write(tostring(auth_ts) .. "|ssh|failure|203.0.113.5|root|bad password\n")
	lf:write(tostring(auth_ts - 5) .. "|luci|success|192.168.1.10|root|auth=cookie\n")
	lf:close()

	-- Synthetic block-audit.log
	local af = io.open(audit_f, "w")
	af:write("2026-04-10 10:00:00\tblock\taa:bb:cc:dd:ee:01\t192.168.1.50\tmanual\n")
	af:close()

	-- Synthetic autodirect.log
	local adf = io.open(ad_f, "w")
	adf:write("[2026-04-10 02:00:01] INFO run start\n")
	adf:write("[2026-04-10 02:00:02] WARN restoring pre-run honk source\n")
	adf:write("[2026-04-10 02:00:03] ERROR honk API unreachable\n")
	adf:close()

	-- Synthetic zora-update.log
	local uf = io.open(upd_f, "w")
	uf:write("[2026-04-10 03:00:00] update started\n")
	uf:close()

	local all_res = evm.list({ limit = 250 })
	check("evlog.list merges ring + login.log + block-audit + autodirect + update and deduplicates mirrored auth",
		all_res and all_res.ok == true and all_res.success == true
		and all_res.total == 11
		and all_res.counts.all == 11
		and all_res.counts.error == 2
		and all_res.counts.warn == 2
		and all_res.counts.info == 6
		and all_res.counts.debug == 1
		and all_res.sources.auth == 2
		and all_res.sources.action == 4
		and all_res.sources.daemon == 4
		and all_res.sources.system == 1)

	-- Verify newline sanitization on the debug entry and descending ts order
	local found_sanitized = false
	local sorted_ok = true
	for i, e in ipairs(all_res.entries) do
		if i > 1 and all_res.entries[i - 1].ts < e.ts then sorted_ok = false end
		if e.event == "honkpoll" and e.level == "debug" then
			found_sanitized = (e.msg == "poll ok line2") and (not e.msg:find("[\r\n]"))
		end
	end
	check("evlog.list sorts descending by ts and preserves sanitized JSONL msg", sorted_ok and found_sanitized)

	-- 12c. Filter by level, source, and substring q (including meta) while counts stay pre-filter
	local err_only = evm.list({ level = "error" })
	check("evlog.list filters by level=error while keeping accurate pre-filter counts",
		err_only and err_only.total == 2 and #err_only.entries == 2
		and err_only.counts.all == 11 and err_only.counts.error == 2 and err_only.sources.daemon == 4)

	local auth_only = evm.list({ source = "auth" })
	check("evlog.list filters by source=auth",
		auth_only and auth_only.total == 2 and auth_only.entries[1].source == "auth"
		and auth_only.entries[1].event == "ssh_failure" and auth_only.entries[1].level == "warn"
		and auth_only.entries[2].event == "luci_success" and auth_only.entries[2].level == "info")

	local q_meta = evm.list({ q = "TRACE_ALPHA" })
	check("evlog.list case-insensitive substring q matches serialized meta",
		q_meta and q_meta.total == 1 and q_meta.entries[1].event == "honkpoll" and q_meta.counts.debug == 1)

	-- 12d. Synthetic syslog merge when skip_syslog=false
	evm.setup({
		STATE_DIR = ev_dir,
		EVLOG_FILE = ev_file,
		DEBUG_FLAG = dbg_flag,
		LOGIN_LOG = login_f,
		AUDIT_LOG = audit_f,
		AUTODIRECT_LOG = ad_f,
		UPDATE_LOG = upd_f,
		skip_syslog = false,
		fetch_syslog = function()
			return table.concat({
				"Fri Apr 10 12:00:01 2026 daemon.err honk[421]: NFQUEUE listener failed",
				"Fri Apr 10 12:00:02 2026 daemon.warn dnsmasq[100]: warning cache full",
				"Fri Apr 10 12:00:03 2026 user.info unrelated[99]: ignore me",
			}, "\n")
		end,
		now_fn = function() return fake_now end,
	})
	local sys_res = evm.list({ source = "system" })
	check("evlog.list merges matching syslog lines with inferred error/warn levels and ignores unrelated",
		sys_res and sys_res.total == 3 and sys_res.counts.error == 3 and sys_res.counts.warn == 3)

	-- 12e. Hysteresis trim keeps ring bounded and clear() resets cleanly
	local ring_f = ev_dir .. "/ring.log"
	evm.setup({
		STATE_DIR = ev_dir .. "/empty_state",
		EVLOG_FILE = ring_f,
		DEBUG_FLAG = dbg_flag,
		UPDATE_LOG = ev_dir .. "/no_update.log",
		MAX_LINES = 8,
		TRIM_LINES = 12,
		TRIM_BYTES = 262144,
		lock = jsonm.lock,
		unlock = jsonm.unlock,
		skip_syslog = true,
		now_fn = function() return fake_now end,
	})
	for i = 1, 15 do
		fake_now = fake_now + 1
		evm.append("info", "action", "ev_" .. tostring(i), "msg_" .. tostring(i))
	end
	local trimmed = evm.list({ limit = 100 })
	local leftover_tmp = os.execute("ls " .. ring_f .. ".*.tmp >/dev/null 2>&1") == 0
	check("evlog hysteresis trim bounds ring size and retains newest entries without leftover .tmp",
		trimmed and trimmed.total == 11 and trimmed.entries[1].event == "ev_15"
		and trimmed.entries[trimmed.total].event == "ev_5" and leftover_tmp == false)

	local clr = evm.clear()
	local after_clr = evm.list({ limit = 100 })
	check("evlog.clear resets ring and writes single auditable info entry",
		clr and clr.ok == true and clr.success == true
		and after_clr and after_clr.total == 1
		and after_clr.entries[1].level == "info"
		and after_clr.entries[1].event == "evlog_clear"
		and after_clr.entries[1].msg == "event log cleared")
end)()

-- ---------- 13. tagview conntrack marked-flow parsing ----------
;(function()
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	check("HANDLERS.tagview declares marked_flows in arrays",
		core_src:find('tagview%s*=.-arrays%s*=%s*{[^}]*"marked_flows"') ~= nil)

	local dscp_s = core_src:find("local DSCP_NAMES = {", 1, true)
	local dscp_e = core_src:find("local DSCP_ROLE = {", 1, true)
	local fn_s = core_src:find("function IDX.parse_tagview_conntrack(", 1, true)
	local fn_e = core_src:find("function methods.tagview()", 1, true)
	check("zora.core parse_tagview_conntrack block located for harness",
		dscp_s ~= nil and dscp_e ~= nil and fn_s ~= nil and fn_e ~= nil and fn_e > fn_s)

	if dscp_s and dscp_e and fn_s and fn_e then
		local chunk = [[
			local IDX = {}
			function IDX.ip_alias(apps, ip)
				return (apps and apps.aliases and apps.aliases[ip]) or ""
			end
		]] .. core_src:sub(dscp_s, dscp_e - 1) .. "\n" .. core_src:sub(fn_s, fn_e - 1) .. "\nreturn IDX.parse_tagview_conntrack\n"
		local loader, lerr = loadstring(chunk, "zora_tagview_harness")
		check("zora.core parse_tagview_conntrack harness compiles", loader ~= nil and lerr == nil)
		if loader then
			local parse_ct = loader()
			local dns_ips = {
				["1.1.1.1"] = { h = "one.one.one.one", t = 1700000000 },
				["159.223.2.137"] = { h = "", t = 1700000000 },
			}
			local mock_apps = {
				aliases = {
					["8.8.8.8"] = "dns.google",
					["159.223.2.137"] = "peer.example.net",
				},
			}

			-- 13a. Basic ef/cs5/af11/cs0/unmapped/ipv6/direction/byte-sum/tie-break verification
			local sample = table.concat({
				-- cs0 (mark=128 -> dscp 0) and mark=0 must be skipped from marked_flows
				"ipv4     2 tcp      6 432000 ESTABLISHED src=192.168.1.20 dst=93.184.216.34 sport=51000 dport=443 packets=10 bytes=99999 src=93.184.216.34 dst=192.168.1.20 sport=443 dport=51000 packets=10 bytes=99999 [ASSURED] mark=128 zone=0 use=2",
				"ipv4     2 udp      17 30 src=192.168.1.21 dst=9.9.9.9 sport=52000 dport=53 packets=1 bytes=60 src=9.9.9.9 dst=192.168.1.21 sport=53 dport=52000 packets=1 bytes=120 mark=0 zone=0 use=2",
				-- ef (mark=174 -> dscp 46), outbound LAN -> WAN, bytes=1000+2500=3500, dns_ips hit
				"ipv4     2 udp      17 120 src=192.168.1.50 dst=1.1.1.1 sport=55555 dport=443 packets=5 bytes=1000 src=1.1.1.1 dst=192.168.1.50 sport=443 dport=55555 packets=8 bytes=2500 [ASSURED] mark=174 zone=0 use=2",
				-- af11 (mark=138 -> dscp 10), bytes=516+1296=1812, empty dns_ips falls back to ip_alias
				"ipv4     2 udp      17 150 src=192.168.1.90 dst=159.223.2.137 sport=34567 dport=6881 packets=4 bytes=516 src=159.223.2.137 dst=192.168.1.90 sport=6881 dport=34567 packets=4 bytes=1296 [ASSURED] mark=138 zone=0 use=2",
				-- cs5 (mark=168 -> dscp 40), inbound WAN -> LAN (dst is LAN -> client_ip=192.168.1.88, rem_ip=8.8.8.8), bytes=400+600=1000
				"ipv4     2 udp      17 40 src=8.8.8.8 dst=192.168.1.88 sport=53 dport=53000 packets=2 bytes=400 src=192.168.1.88 dst=8.8.8.8 sport=53000 dport=53 packets=2 bytes=600 mark=168 zone=0 use=2",
				-- tie-break on equal bytes=500: cs5 (40) vs ef (46) -> ef must sort before cs5
				"ipv4     2 icmp     1 6 src=192.168.1.176 dst=119.29.29.29 type=8 code=0 id=1 packets=2 bytes=250 src=119.29.29.29 dst=116.147.152.53 type=0 code=0 id=1 packets=2 bytes=250 mark=168 zone=0 use=2",
				"ipv4     2 udp      17 16 src=116.147.152.53 dst=223.5.5.5 sport=44471 dport=53 packets=2 bytes=200 src=223.5.5.5 dst=116.147.152.53 sport=53 dport=44471 packets=2 bytes=300 mark=174 zone=0 use=2",
				-- unmapped dscp (mark=131 -> dscp 3 -> "0x03")
				"ipv4     2 tcp      6 60 ESTABLISHED src=192.168.1.99 dst=4.2.2.1 sport=40000 dport=80 packets=1 bytes=100 src=4.2.2.1 dst=192.168.1.99 sport=80 dport=40000 packets=1 bytes=150 mark=131 zone=0 use=2",
				-- ipv6 marked flow counts in total/dscp but not IPv4 marked_flows
				"ipv6     10 tcp     6 13 TIME_WAIT src=2408:823c::1 dst=2406:da18::1 sport=443 dport=55555 packets=1 bytes=9000 src=2406:da18::1 dst=2408:823c::1 sport=55555 dport=443 packets=1 bytes=9000 mark=174 zone=0 use=2",
			}, "\n")

			local mlist, total, top_flows, marked_total = parse_ct(sample:gmatch("[^\n]+"), "192.168.1.", dns_ips, mock_apps)
			check("tagview parser counts all conntrack lines in total and skips cs0/ipv6 in marked_total",
				total == 9 and marked_total == 6 and #top_flows == 6 and #mlist == 5)
			check("tagview parser sums both directions and enriches ef flow from dns_ips",
				top_flows[1].dscp == 46 and top_flows[1].dscp_name == "ef"
				and top_flows[1].proto == "udp" and top_flows[1].src == "192.168.1.50"
				and top_flows[1].dst == "1.1.1.1" and top_flows[1].dport == 443
				and top_flows[1].domain == "one.one.one.one" and top_flows[1].bytes == 3500)
			check("tagview parser parses af11 and falls back to IDX.ip_alias when dns_ips entry empty",
				top_flows[2].dscp == 10 and top_flows[2].dscp_name == "af11"
				and top_flows[2].dst == "159.223.2.137" and top_flows[2].domain == "peer.example.net"
				and top_flows[2].bytes == 1812)
			check("tagview parser identifies LAN client on inbound flow and enriches via ip_alias",
				top_flows[3].dscp == 40 and top_flows[3].dscp_name == "cs5"
				and top_flows[3].src == "192.168.1.88" and top_flows[3].dst == "8.8.8.8"
				and top_flows[3].domain == "dns.google" and top_flows[3].bytes == 1000)
			check("tagview parser tie-breaks equal bytes by dscp descending (ef > cs5) and keeps fallback dst",
				top_flows[4].bytes == 500 and top_flows[4].dscp == 46 and top_flows[4].src == "116.147.152.53" and top_flows[4].dst == "223.5.5.5"
				and top_flows[5].bytes == 500 and top_flows[5].dscp == 40 and top_flows[5].proto == "icmp" and top_flows[5].dport == 0)
			check("tagview parser formats unknown dscp as hex 0x%02x",
				top_flows[6].dscp == 3 and top_flows[6].dscp_name == "0x03" and top_flows[6].bytes == 250)

			-- 13b. Top-30 cap and descending sort on 34 marked flows
			local many = {}
			for i = 1, 34 do
				local b_up = i * 100
				local b_dn = i * 50
				local mk = (i % 2 == 0) and 174 or 138 -- ef or af11
				many[#many + 1] = string.format(
					"ipv4     2 tcp      6 60 ESTABLISHED src=192.168.1.%d dst=198.51.100.%d sport=40000 dport=443 packets=2 bytes=%d src=198.51.100.%d dst=192.168.1.%d sport=443 dport=40000 packets=2 bytes=%d mark=%d zone=0 use=2",
					10 + i, i, b_up, i, 10 + i, b_dn, mk)
			end
			-- Add one cs0 line with huge bytes to prove it never enters top 30
			many[#many + 1] = "ipv4     2 tcp      6 60 ESTABLISHED src=192.168.1.2 dst=198.51.100.99 sport=40000 dport=443 packets=99 bytes=9999999 src=198.51.100.99 dst=192.168.1.2 sport=443 dport=40000 packets=99 bytes=9999999 mark=128 zone=0 use=2"
			local big_text = table.concat(many, "\n")
			local _, big_total, big_top, big_marked = parse_ct(big_text:gmatch("[^\n]+"), "192.168.1.", {}, nil)
			local desc_ok = true
			for i = 2, #big_top do
				if big_top[i - 1].bytes < big_top[i].bytes then desc_ok = false end
			end
			check("tagview parser caps marked_flows at top 30 sorted descending while tracking full marked_total",
				big_total == 35 and big_marked == 34 and #big_top == 30
				and desc_ok and big_top[1].bytes == 5100 and big_top[1].dst == "198.51.100.34"
				and big_top[30].bytes == 750 and big_top[30].dst == "198.51.100.5")

			-- 13c. Inbound WAN DNAT, inbound-to-router WAN, outbound LAN->WAN, router-originated WAN DNS, and DDNS guard
			local nat_dns = {
				["112.19.242.77"] = { h = "p210-imap.mail.icloud.com.cn", t = 1700000000 },
				["116.147.152.53"] = { h = "termix.ofchar.online", t = 1700000000 },
			}
			local nat_wan_ips = { ["116.147.152.53"] = true }
			local nat_sample = table.concat({
				-- 1) Outbound LAN->WAN (SNAT reply dst is router WAN IP)
				"ipv4     2 tcp      6 432000 ESTABLISHED src=192.168.1.113 dst=112.19.242.77 sport=54320 dport=993 packets=10 bytes=3000 src=112.19.242.77 dst=116.147.152.53 sport=993 dport=54320 packets=12 bytes=2000 [ASSURED] mark=174 zone=0 use=2",
				-- 2) Inbound WAN DNAT P2P flow (orig dst is router WAN IP, reply src is LAN client 192.168.1.90)
				"ipv4     2 udp      17 150 src=142.215.164.105 dst=116.147.152.53 sport=6882 dport=34567 packets=20 bytes=2000 src=192.168.1.90 dst=142.215.164.105 sport=34567 dport=6882 packets=18 bytes=2000 [ASSURED] mark=138 zone=0 use=2",
				-- 3) Inbound-to-router WAN flow (no LAN side, orig dst is router WAN IP)
				"ipv4     2 tcp      6 120 ESTABLISHED src=8.8.8.8 dst=116.147.152.53 sport=54321 dport=1443 packets=8 bytes=1500 src=116.147.152.53 dst=8.8.8.8 sport=1443 dport=54321 packets=8 bytes=1500 [ASSURED] mark=168 zone=0 use=2",
				-- 4) Router-originated outbound WAN DNS flow
				"ipv4     2 udp      17 20 src=116.147.152.53 dst=221.6.4.66 sport=45123 dport=53 packets=2 bytes=1000 src=221.6.4.66 dst=116.147.152.53 sport=53 dport=45123 packets=2 bytes=1000 [ASSURED] mark=174 zone=0 use=2",
				-- 5) LAN flow targeting router WAN IP must never resolve router DDNS via dns_ips
				"ipv4     2 tcp      6 60 ESTABLISHED src=192.168.1.50 dst=116.147.152.53 sport=51234 dport=1443 packets=4 bytes=500 src=116.147.152.53 dst=192.168.1.50 sport=1443 dport=51234 packets=4 bytes=500 [ASSURED] mark=138 zone=0 use=2",
			}, "\n")
			local _, nat_total, nat_top, nat_marked = parse_ct(nat_sample:gmatch("[^\n]+"), "192.168.1.", nat_dns, mock_apps, nat_wan_ips)
			check("tagview NAT regression parses all 5 flows", nat_total == 5 and nat_marked == 5 and #nat_top == 5)
			check("tagview outbound LAN->WAN resolves remote IP, dport 993, and domain",
				nat_top[1].src == "192.168.1.113" and nat_top[1].dst == "112.19.242.77"
				and nat_top[1].dport == 993 and nat_top[1].domain == "p210-imap.mail.icloud.com.cn")
			check("tagview inbound WAN DNAT P2P resolves remote peer 142.215.164.105:6882 and skips router DDNS",
				nat_top[2].src == "192.168.1.90" and nat_top[2].dst == "142.215.164.105"
				and nat_top[2].dport == 6882 and nat_top[2].domain ~= "termix.ofchar.online" and nat_top[2].domain == "")
			check("tagview inbound-to-router WAN resolves remote peer 8.8.8.8:1443 and skips router DDNS",
				nat_top[3].src == "116.147.152.53" and nat_top[3].dst == "8.8.8.8"
				and nat_top[3].dport == 1443 and nat_top[3].domain == "dns.google" and nat_top[3].domain ~= "termix.ofchar.online")
			check("tagview router-originated WAN DNS resolves remote IP 221.6.4.66:53",
				nat_top[4].src == "116.147.152.53" and nat_top[4].dst == "221.6.4.66"
				and nat_top[4].dport == 53)
			check("tagview never resolves router WAN IP via dns_ips DDNS",
				nat_top[5].src == "192.168.1.50" and nat_top[5].dst == "116.147.152.53"
				and nat_top[5].dport == 1443 and nat_top[5].domain == "")
		end
	end
end)()

-- ---------- 14. Offline device rename resolution (presence + trafficlive + zora.core) ----------
;(function()
	local trm = require "zora.traffic"
	local off_dir = tmpdir .. "/offline_rename"
	os.execute("mkdir -p " .. off_dir .. " 2>/dev/null")
	local off_ptmp = off_dir .. "/zora-presence.json"
	local off_pfile = off_dir .. "/presence.json"
	local off_live = off_dir .. "/zora-traffic-live.json"
	local off_hist = off_dir .. "/zora-traffic-hist.json"
	local off_known = off_dir .. "/known_devices.json"
	local off_names = off_dir .. "/names.json"
	local off_limits = off_dir .. "/limits.json"
	local off_now = os.time({ year = 2026, month = 6, day = 15, hour = 15, min = 0, sec = 0 })

	-- Seed checkpoint only (no tmp file yet) to test p_file fallback & most-recent-MAC tie break
	jsonm.save(off_pfile, {
		created_ts = off_now - 7200,
		last_sample = off_now - 10,
		last_flush = off_now - 10,
		backfilled_at = off_now - 7200,
		hist_events_backfilled = off_now - 7200,
		devs = {
			["aa:bb:cc:dd:ee:09"] = {
				mac = "aa:bb:cc:dd:ee:09", ip = "192.168.1.100", name = "OldOwner", vendor = "V0",
				online = false, last_seen = off_now - 3600, first_seen = off_now - 7200, slots = {},
			},
			["aa:bb:cc:dd:ee:10"] = {
				mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.100", name = "", vendor = "Generic",
				online = false, offline_since = off_now - 600, last_seen = off_now - 600, first_seen = off_now - 7200, slots = {},
			},
			["aa:bb:cc:dd:ee:11"] = {
				mac = "aa:bb:cc:dd:ee:11", ip = "", name = "NoIP", vendor = "",
				online = false, last_seen = off_now - 300, first_seen = off_now - 7200, slots = {},
			},
			["aa:bb:cc:dd:ee:12"] = {
				mac = "aa:bb:cc:dd:ee:12", ip = "192.168.1.102", name = "", vendor = "",
				online = false, last_seen = off_now - 200, first_seen = off_now - 7200, slots = {},
			},
		},
		events = {
			{ ts = off_now - 600, kind = "offline", mac = "aa:bb:cc:dd:ee:10", ip = "192.168.1.100", name = "", vendor = "Generic", duration_s = 1200, inferred = false },
			{ ts = off_now - 900, kind = "offline", mac = "aa:bb:cc:dd:ee:09", ip = "192.168.1.100", name = "OldOwner", vendor = "V0", duration_s = 300, inferred = false },
		},
	})
	jsonm.save(off_names, {
		["AA:BB:CC:DD:EE:10"] = "ENICS",
		["aa:bb:cc:dd:ee:20"] = "KnownBox",
	})
	jsonm.save(off_known, {
		["aa:bb:cc:dd:ee:20"] = { first = off_now - 86400, last_ip = "192.168.1.101" },
	})
	jsonm.save(off_live, { ts = off_now, dt = 2, bps = {}, conns = {}, capped = {} })
	jsonm.save(off_limits, { rules = {} })
	jsonm.save(off_hist, {
		updated = off_now,
		days = {
			["2026-06-15"] = {
				du = 300, dd = 600, pu = 0, pd = 0,
				dev = {
					["192.168.1.100"] = { 100, 200, 0, 0 },
					["192.168.1.101"] = { 100, 200, 0, 0 },
					["192.168.1.102"] = { 100, 200, 0, 0 },
				},
			},
		},
		hours = {},
	})

	presm.setup({
		STATE_DIR = off_dir,
		PRESENCE_TMP = off_ptmp,
		PRESENCE_FILE = off_pfile,
		LIVE_FILE = off_live,
		HIST_TMP = off_hist,
		HIST_FILE = off_hist,
		KNOWN_FILE = off_known,
		NAME_FILE = off_names,
		collect_devices_lite = function() return {} end,
		load_names = function() return jsonm.load(off_names, function() return {} end) end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		read_all = deps.read_all,
		trim = deps.trim,
		ok = deps.ok,
		err = deps.err,
		now_fn = function() return off_now end,
	})

	-- 14a. presence.ip_to_mac falls back to checkpoint, selects most-recently-seen MAC per IP, skips empty IP
	local ipmap = presm.ip_to_mac()
	check("presence.ip_to_mac selects most-recently-seen MAC per IP from fallback checkpoint",
		ipmap["192.168.1.100"] == "aa:bb:cc:dd:ee:10"
		and ipmap["192.168.1.102"] == "aa:bb:cc:dd:ee:12"
		and ipmap[""] == nil)

	-- 14b. presence.update_name atomically updates dev + matching events in PRESENCE_TMP
	local upd_ok = presm.update_name("AA-BB-CC-DD-EE-10", "  ENICS  ")
	local updated_doc = jsonm.load(off_ptmp, function() return nil end)
	check("presence.update_name updates dev and matching event names in tmp presence doc",
		upd_ok == true and type(updated_doc) == "table"
		and updated_doc.devs["aa:bb:cc:dd:ee:10"].name == "ENICS"
		and updated_doc.events[1].name == "ENICS"
		and updated_doc.events[2].name == "OldOwner")

	-- 14c. presence.view prioritizes custom names[mac] for offline devices & events even if doc/dev name is stale
	updated_doc.devs["aa:bb:cc:dd:ee:10"].name = "StaleDocName"
	updated_doc.events[1].name = "StaleEventName"
	jsonm.save(off_ptmp, updated_doc)
	local pv_off = presm.view(off_now)
	local found_dev, found_ev = nil, nil
	for _, dv in ipairs(pv_off.devices or {}) do
		if dv.mac == "aa:bb:cc:dd:ee:10" then found_dev = dv end
	end
	for _, ev in ipairs(pv_off.events or {}) do
		if ev.mac == "aa:bb:cc:dd:ee:10" then found_ev = ev end
	end
	check("presence.view applies names[mac] with highest priority to offline devices and events",
		found_dev ~= nil and found_dev.name == "ENICS" and found_dev.online == false
		and found_ev ~= nil and found_ev.name == "ENICS")

	-- 14d. traffic.trafficlive resolves custom name for offline device even when collect_devices_lite() is empty
	trm.setup({
		HIST_TMP = off_hist,
		HIST_FILE = off_hist,
		LIVE_FILE = off_live,
		LIMIT_FILE = off_limits,
		KNOWN_FILE = off_known,
		NAME_FILE = off_names,
		collect_devices_lite = function()
			-- Empty for .100 and .101 (offline), and empty-string fields for .102 (tests Lua "" truthiness!)
			return {
				{ ip = "192.168.1.102", mac = "", host = "", vendor = "EmptyHostVendor", online = false, blocked = false },
			}
		end,
		load_names = function() return jsonm.load(off_names, function() return {} end) end,
		ip_to_mac = function() return presm.ip_to_mac() end,
		now_fn = function() return off_now end,
	})
	local tl_off = trm.trafficlive("today")
	local row_by_ip = {}
	for _, r in ipairs(tl_off.devices or {}) do row_by_ip[r.ip] = r end
	check("traffic.trafficlive resolves offline custom name via presence.ip_to_mac + names.json",
		row_by_ip["192.168.1.100"] ~= nil
		and row_by_ip["192.168.1.100"].mac == "aa:bb:cc:dd:ee:10"
		and row_by_ip["192.168.1.100"].name == "ENICS")
	check("traffic.trafficlive resolves offline custom name via known_devices last_ip fallback",
		row_by_ip["192.168.1.101"] ~= nil
		and row_by_ip["192.168.1.101"].mac == "aa:bb:cc:dd:ee:20"
		and row_by_ip["192.168.1.101"].name == "KnownBox")
	check("traffic.trafficlive treats empty mac/host strings as absent (Lua '' truthiness)",
		row_by_ip["192.168.1.102"] ~= nil
		and row_by_ip["192.168.1.102"].mac == "aa:bb:cc:dd:ee:12"
		and row_by_ip["192.168.1.102"].name == "EmptyHostVendor")

	-- 14e. zora.core rename invalidates /tmp/zora-devmeta.json & syncs presence.update_name
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local ren_s = core_src:find("function methods.rename(", 1, true)
	local ren_e = ren_s and core_src:find("function methods.sync(", ren_s, true)
	local ren_body = (ren_s and ren_e) and core_src:sub(ren_s, ren_e - 1) or ""
	check("zora.core methods.rename invalidates /tmp/zora-devmeta.json and calls presence.update_name",
		ren_body:find('fs%.unlink%("/tmp/zora%-devmeta%.json"%)') ~= nil
		and ren_body:find("IDX%.presence%.update_name") ~= nil)
end)()

-- ---------- 15. zora.devapps (per-device Screen-Time usage + dual-plane honk blocking) ----------
;(function()
	local devapps = require "zora.devapps"
	local da_dir = tmpdir .. "/devapps_test"
	os.execute("mkdir -p " .. da_dir .. " 2>/dev/null")
	local da_tmp = da_dir .. "/zora-devapps.json"
	local da_ckpt = da_dir .. "/devapps.json"
	local da_appstat = da_dir .. "/appstats.json"
	local da_known = da_dir .. "/known_devices.json"
	local da_qos = {
		seq = 3,
		rules = {
			{ id = 11, ip = "192.168.1.100", app = "YouTube", action = "block" },
			{ id = 12, ip = "192.168.1.100", app = "Bilibili", action = "dscp", dscp = "af41" },
			{ id = 13, ip = "", app = "TikTok", action = "block" },
		},
	}

	local t_base = os.time({ year = 2026, month = 6, day = 15, hour = 14, min = 10, sec = 10 })
	local cur_now = t_base

	devapps.setup({
		jsonm = jsonm,
		DEVAPPS_TMP = da_tmp,
		DEVAPPS_FILE = da_ckpt,
		APPSTAT_FILE = da_appstat,
		KNOWN_FILE = da_known,
		collect_devices_lite = function() return {} end, -- offline device test
		ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end,
		load_names = function() return { ["AA:BB:CC:DD:EE:10"] = "ENICS" } end,
		load_qos = function() return da_qos end,
		now_fn = function() return cur_now end,
		ok = deps.ok,
		err = deps.err,
	})

	-- 15a. Heartbeat filter (< 6144 B in a minute does NOT count an active minute)
	devapps.record_batch(t_base, {
		{ ip = "192.168.1.100", app = "YouTube", bytes = 3000 },
		{ ip = "192.168.1.100", app = "BackgroundPing", bytes = 2048 },
	})
	local v1 = devapps.view("192.168.1.100", "", "today", t_base + 5)
	local by_app1 = {}
	for _, a in ipairs(v1.apps or {}) do by_app1[a.name] = a end
	check("devapps 6KB/min heartbeat filter ignores <6144B for active minutes",
		v1 and v1.success == true
		and by_app1["YouTube"] and by_app1["YouTube"].bytes == 3000 and by_app1["YouTube"].mins == 0
		and by_app1["BackgroundPing"] and by_app1["BackgroundPing"].mins == 0)

	-- 15b. Crossing 6144B in same minute counts exactly 1 minute; extra bytes in same minute deduped
	devapps.record_batch(t_base + 15, {
		{ ip = "192.168.1.100", app = "YouTube", bytes = 3144 }, -- 3000 + 3144 == 6144
	})
	devapps.record_batch(t_base + 30, {
		{ ip = "192.168.1.100", app = "YouTube", bytes = 50000 }, -- still minute 14:10 -> must NOT add 2nd min
	})
	local v2 = devapps.view("192.168.1.100", "", "today", t_base + 35)
	local by_app2 = {}
	for _, a in ipairs(v2.apps or {}) do by_app2[a.name] = a end
	check("devapps counts 1 active minute at 6144B and deduplicates within the same minute",
		by_app2["YouTube"] and by_app2["YouTube"].bytes == 56144 and by_app2["YouTube"].mins == 1)

	-- 15c. Next minute + another hour (15:05) + 900s checkpoint
	local t_min2 = t_base + 60 -- 14:11:10
	devapps.record_batch(t_min2, {
		{ ip = "192.168.1.100", app = "YouTube", bytes = 7000 },
		{ ip = "192.168.1.100", app = "Bilibili", bytes = 12000 },
	})
	local t_hr15 = t_base + 3300 -- 15:05:10 (>= 900s later -> triggers checkpoint)
	devapps.record_batch(t_hr15, {
		{ ip = "192.168.1.100", app = "Bilibili", bytes = 25000 },
	})
	local ckpt_doc = jsonm.load(da_ckpt, function() return nil end)
	check("devapps checkpoints atomically to persistent file after 900s",
		type(ckpt_doc) == "table" and tonumber(ckpt_doc.last_ckpt) == t_hr15)

	-- 15d. appstats.json byte floor merge + offline names.json + active_now + qos join + 24h array
	jsonm.save(da_appstat, {
		day = "2026-06-15",
		apps = { YouTube = 200000, TikTok = 90000 },
		dev = {
			["192.168.1.100"] = {
				YouTube = 200000, -- higher than devapps (63144) -> floor lifts to 200000
				TikTok = 90000,   -- absent in devapps -> appears immediately from appstats floor
			},
		},
		hist = {
			["2026-06-14"] = {
				apps = { YouTube = 40000 },
				dev = { ["192.168.1.100"] = { YouTube = 40000 } },
			},
		},
	})

	local v3 = devapps.view("192.168.1.100", "", "today", t_hr15 + 30)
	local by_app3 = {}
	for _, a in ipairs(v3.apps or {}) do by_app3[a.name] = a end
	check("devapps.view resolves offline custom name ENICS via ip_to_mac + names.json",
		v3.ip == "192.168.1.100" and v3.mac == "aa:bb:cc:dd:ee:10" and v3.name == "ENICS")
	check("devapps.view merges appstats byte floor and preserves active minutes",
		by_app3["YouTube"] and by_app3["YouTube"].bytes == 200000 and by_app3["YouTube"].mins == 2
		and by_app3["TikTok"] and by_app3["TikTok"].bytes == 90000 and by_app3["TikTok"].mins == 0
		and by_app3["Bilibili"] and by_app3["Bilibili"].bytes == 37000 and by_app3["Bilibili"].mins == 2)
	check("devapps.view marks active_now within 90s and excludes older apps",
		by_app3["Bilibili"].active == true and by_app3["YouTube"].active == false
		and #v3.active_now == 1 and v3.active_now[1] == "Bilibili")
	check("devapps.view joins qos.json blocked, dscp, rule_id, and global_blocked",
		by_app3["YouTube"].blocked == true and by_app3["YouTube"].rule_id == 11
		and by_app3["Bilibili"].blocked == false and by_app3["Bilibili"].dscp == "af41" and by_app3["Bilibili"].rule_id == 12
		and by_app3["TikTok"].blocked == false and by_app3["TikTok"].global_blocked == true)
	check("devapps.view returns 24 hourly buckets with accurate 14h and 15h totals",
		type(v3.hours) == "table" and #v3.hours == 24
		and v3.hours[1].hour == "00" and v3.hours[24].hour == "23"
		and v3.hours[15].hour == "14" and v3.hours[15].total_bytes == 77192 and v3.hours[15].total_mins == 3
		and v3.hours[16].hour == "15" and v3.hours[16].total_bytes == 25000 and v3.hours[16].total_mins == 1)

	local v_yday = devapps.view("", "AA:BB:CC:DD:EE:10", "yesterday", t_hr15 + 30)
	check("devapps.view supports MAC-only lookup and yesterday appstats floor",
		v_yday.ip == "192.168.1.100" and v_yday.name == "ENICS" and v_yday.total_bytes == 40000)

	-- 15e. Rolling 7-day pruning
	for d_off = 1, 9 do
		local ts = t_base + d_off * 86400
		devapps.record_batch(ts, { { ip = "192.168.1.100", app = "YouTube", bytes = 8000 } })
	end
	local pruned_doc = jsonm.load(da_tmp, function() return {} end)
	local day_cnt = 0
	for _ in pairs(pruned_doc.days or {}) do day_cnt = day_cnt + 1 end
	check("devapps prunes rolling history to at most 7 days",
		day_cnt == 7 and pruned_doc.days["2026-06-15"] == nil and pruned_doc.days["2026-06-24"] ~= nil)

	-- 15f. apps.appstats resolves offline custom name ENICS in dev[] and per_app[], and qosadd blocks trusted proxy
	appsm.setup({
		APPSTAT_FILE = da_appstat,
		APPIPS_FILE = appips_f,
		PREFS_FILE = prefs_f,
		QOS_FILE = qos_f,
		KNOWN_FILE = da_known,
		QOS_LEVELS = deps.QOS_LEVELS,
		load_apps = deps.load_apps,
		save_apps = deps.save_apps,
		load_appips = deps.load_appips,
		load_qos = deps.load_qos,
		apply_qos = deps.apply_qos,
		collect_devices = function() return {} end,
		collect_devices_lite = function() return {} end,
		load_names = function() return { ["AA:BB:CC:DD:EE:10"] = "ENICS" } end,
		ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end,
		is_trusted_proxy = function(ip) return ip == "192.168.1.5" end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		normalize_ip = netm.normalize_ip,
		trim = deps.trim,
		sig_usable = deps.sig_usable,
		ok = deps.ok,
		err = deps.err,
	})
	local as_res = appsm.appstats("week")
	check("apps.appstats resolves offline custom name ENICS in dev[] and per_app[]",
		as_res and #as_res.dev == 1 and as_res.dev[1].name == "ENICS" and as_res.dev[1].mac == "aa:bb:cc:dd:ee:10"
		and as_res.per_app["YouTube"] and as_res.per_app["YouTube"][1].name == "ENICS")
	local tp_blk = appsm.qosadd("192.168.1.5", "YouTube", "block")
	check("apps.qosadd refuses to block a trusted proxy IP",
		tp_blk and tp_blk.success == false)

	-- 15g. Dual-plane honk zora.dae routing renderer + trusted_proxies protection
	local sample_apps = {
		apps = {
			{
				name = "YouTube",
				sigs = {
					{ host = "youtube.com" },
					{ host = "googlevideo.com" },
					{ host = "bad host; inject" }, -- must be filtered out
					{ host = "1.2.3.4" },          -- IP must be filtered out
					{ host = "nodot" },            -- single label must be filtered out
				},
			},
			{ name = "TikTok", sigs = { { host = "tiktok.com" }, { host = "tiktokcdn.com" } } },
			{ name = "GameA", sigs = { { host = "gamea.example.com" } } },
		},
	}
	local sample_qos = {
		rules = {
			{ id = 1, ip = "192.168.1.100", app = "YouTube", action = "block" },
			{ id = 2, ip = "192.168.1.5", app = "YouTube", action = "block" },     -- trusted proxy: MUST skip
			{ id = 3, ip = "192.168.1.0/24", app = "YouTube", action = "block" },  -- CIDR contains trusted proxy .5: MUST skip
			{ id = 4, ip = "", app = "TikTok", action = "block" },
			{ id = 5, ip = "", app = "GameA", action = "dscp", dscp = "ef" },
		},
	}
	local sample_ips = { GameA = { "203.0.113.10", "198.18.0.5" } }
	local tmap = { ["192.168.1.5"] = true }
	local dae_body, dip_n, blk_n = devapps.render_honk_routing(
		sample_qos, sample_ips, sample_apps,
		function(ip) return tmap[ip] == true end,
		tmap
	)
	local pos_blk = dae_body:find("sip(192.168.1.100) && domain(suffix: googlevideo.com, suffix: youtube.com) -> block", 1, true)
	local pos_glb = dae_body:find("domain(suffix: tiktok.com, suffix: tiktokcdn.com) -> block", 1, true)
	local pos_dip = dae_body:find("dip(203.0.113.10) && !dport(53) -> direct(must)", 1, true)
	check("devapps.render_honk_routing emits per-device & global block rules before direct bypass",
		dip_n == 1 and blk_n == 2
		and pos_blk ~= nil and pos_glb ~= nil and pos_dip ~= nil
		and pos_blk < pos_dip and pos_glb < pos_dip)
	check("devapps.render_honk_routing never blocks trusted proxy IP or CIDR containing it and filters invalid hosts",
		dae_body:find("192.168.1.5", 1, true) == nil
		and dae_body:find("192.168.1.0/24", 1, true) == nil
		and dae_body:find("inject", 1, true) == nil
		and dae_body:find("1.2.3.4", 1, true) == nil
		and dae_body:find("nodot", 1, true) == nil
		and dae_body:find("198.18.0.5", 1, true) == nil)

	local empty_dae, e_dip, e_blk = devapps.render_honk_routing({ rules = {} }, sample_ips, sample_apps, nil, {})
	check("devapps.render_honk_routing reconciles cleanly to empty template when all rules removed",
		e_dip == 0 and e_blk == 0 and empty_dae:find("no per-app QoS addresses learned yet", 1, true) ~= nil)
end)()

-- ---------- 16. Scheduled per-device per-app blocking (Phase 2) ----------
;(function()
	local devapps = require "zora.devapps"

	-- 16a. normalize_schedule & format_schedule
	local s_nil, e_nil = devapps.normalize_schedule(nil)
	local s_emp, e_emp = devapps.normalize_schedule("")
	local s_alw, e_alw = devapps.normalize_schedule("always")
	check("devapps.normalize_schedule returns nil (no err) for nil, empty, and 'always'",
		s_nil == nil and e_nil == nil
		and s_emp == nil and e_emp == nil
		and s_alw == nil and e_alw == nil
		and devapps.format_schedule(nil) == "")

	local s_def, e_def = devapps.normalize_schedule("09:00-17:00")
	check("devapps.normalize_schedule defaults days to 1..7 and formats canonically",
		e_def == nil and type(s_def) == "table"
		and s_def.start == "09:00" and s_def.stop == "17:00" and #s_def.days == 7
		and devapps.format_schedule(s_def) == "09:00-17:00@1,2,3,4,5,6,7")

	local s_ov, e_ov = devapps.normalize_schedule("22:00-07:00@5,1,3,2,4,1")
	check("devapps.normalize_schedule deduplicates & sorts days for overnight window",
		e_ov == nil and type(s_ov) == "table"
		and s_ov.start == "22:00" and s_ov.stop == "07:00"
		and devapps.format_schedule(s_ov) == "22:00-07:00@1,2,3,4,5")

	local s_tbl, e_tbl = devapps.normalize_schedule({ start = "21:30", ["end"] = "06:45", days = { 7, 6, 6 } })
	check("devapps.normalize_schedule accepts table with 'end' alias",
		e_tbl == nil and type(s_tbl) == "table"
		and devapps.format_schedule(s_tbl) == "21:30-06:45@6,7")

	local b1, eb1 = devapps.normalize_schedule("10:00-10:00")
	local b2, eb2 = devapps.normalize_schedule("25:00-07:00")
	local b3, eb3 = devapps.normalize_schedule("22:00-07:60")
	local b4, eb4 = devapps.normalize_schedule("22:00-07:00@0,8")
	local b5, eb5 = devapps.normalize_schedule("22:00-07:00@")
	local b6, eb6 = devapps.normalize_schedule("not-a-schedule")
	check("devapps.normalize_schedule rejects start==stop, bad times, and bad days",
		b1 == nil and eb1 ~= nil
		and b2 == nil and eb2 ~= nil
		and b3 == nil and eb3 ~= nil
		and b4 == nil and eb4 ~= nil
		and b5 == nil and eb5 ~= nil
		and b6 == nil and eb6 ~= nil)

	-- 16b. is_schedule_active: same-day [start, stop) and overnight Mon-Fri wrap
	-- 2026-06-15 is Monday (wday=2 -> iso_wday=1); 16=Tue, 19=Fri, 20=Sat, 21=Sun
	local function mk_ts(day, h, m)
		return os.time({ year = 2026, month = 6, day = day, hour = h, min = m, sec = 0 })
	end
	local sch_day = devapps.normalize_schedule("09:00-17:00@1,2,3,4,5")
	check("devapps.is_schedule_active handles same-day inclusive start / exclusive end",
		devapps.is_schedule_active(nil, mk_ts(15, 12, 0)) == true
		and devapps.is_schedule_active(sch_day, mk_ts(15, 8, 59)) == false
		and devapps.is_schedule_active(sch_day, mk_ts(15, 9, 0)) == true
		and devapps.is_schedule_active(sch_day, mk_ts(15, 16, 59)) == true
		and devapps.is_schedule_active(sch_day, mk_ts(15, 17, 0)) == false
		and devapps.is_schedule_active(sch_day, mk_ts(20, 12, 0)) == false)

	local sch_night = devapps.normalize_schedule("22:00-07:00@1,2,3,4,5")
	check("devapps.is_schedule_active handles overnight Mon-Fri wrap accurately",
		devapps.is_schedule_active(sch_night, mk_ts(15, 21, 59)) == false -- Mon 21:59
		and devapps.is_schedule_active(sch_night, mk_ts(15, 23, 30)) == true  -- Mon 23:30
		and devapps.is_schedule_active(sch_night, mk_ts(16, 1, 30)) == true   -- Tue 01:30 (Mon wrap)
		and devapps.is_schedule_active(sch_night, mk_ts(16, 7, 0)) == false   -- Tue 07:00 (exclusive)
		and devapps.is_schedule_active(sch_night, mk_ts(20, 1, 30)) == true   -- Sat 01:30 (Fri wrap!)
		and devapps.is_schedule_active(sch_night, mk_ts(20, 23, 30)) == false -- Sat 23:30
		and devapps.is_schedule_active(sch_night, mk_ts(21, 1, 30)) == false  -- Sun 01:30
		and devapps.is_schedule_active(sch_night, mk_ts(15, 1, 30)) == false) -- Mon 01:30 (Sun not in days)

	-- 16c. render_honk_routing omits inactive scheduled blocks & emits active ones
	local s_apps = {
		apps = {
			{ name = "YouTube", sigs = { { host = "youtube.com" } } },
			{ name = "TikTok", sigs = { { host = "tiktok.com" } } },
		},
	}
	local s_qos = {
		rules = {
			{ id = 21, ip = "192.168.1.100", app = "YouTube", action = "block", schedule = sch_night },
			{ id = 22, ip = "192.168.1.100", app = "TikTok", action = "block" }, -- always active
		},
	}
	local dae_wait, _, blk_wait = devapps.render_honk_routing(s_qos, {}, s_apps, nil, {}, mk_ts(15, 14, 0))
	local dae_act, _, blk_act = devapps.render_honk_routing(s_qos, {}, s_apps, nil, {}, mk_ts(15, 23, 30))
	check("devapps.render_honk_routing omits inactive scheduled block and emits active one",
		blk_wait == 1
		and dae_wait:find("youtube.com", 1, true) == nil
		and dae_wait:find("tiktok.com", 1, true) ~= nil
		and blk_act == 2
		and dae_act:find("sip(192.168.1.100) && domain(suffix: youtube.com) -> block", 1, true) ~= nil
		and dae_act:find("sip(192.168.1.100) && domain(suffix: tiktok.com) -> block", 1, true) ~= nil)

	-- 16d. schedule_signature deterministic transition detection across boundaries
	local sig_rules = {
		rules = {
			{ id = 30, ip = "192.168.1.100", app = "YouTube", action = "block", schedule = sch_night },
			{ id = 10, ip = "192.168.1.100", app = "Bilibili", action = "block", schedule = sch_day },
			{ id = 20, ip = "192.168.1.100", app = "TikTok", action = "block" }, -- always -> omitted from sig
		},
	}
	local sig_before = devapps.schedule_signature(sig_rules, mk_ts(15, 21, 59))
	local sig_after  = devapps.schedule_signature(sig_rules, mk_ts(15, 22, 0))
	local sig_day    = devapps.schedule_signature(sig_rules.rules, mk_ts(15, 10, 0))
	local sig_empty  = devapps.schedule_signature({ rules = { { id = 1, app = "TikTok", action = "block" } } }, mk_ts(15, 10, 0))
	check("devapps.schedule_signature detects transitions deterministically across window boundaries",
		sig_before == "10:0,30:0"
		and sig_after == "10:0,30:1"
		and sig_day == "10:1,30:0"
		and sig_before ~= sig_after
		and sig_empty == "")

	-- 16e. apps.qosadd in-place schedule update & apps.qoslist active_now + devapps.view schedule fields
	local p2_dir = tmpdir .. "/devapps_p2"
	os.execute("mkdir -p " .. p2_dir .. " 2>/dev/null")
	local p2_qos_f = p2_dir .. "/qos.json"
	local p2_now = mk_ts(15, 14, 0) -- Mon 14:00 (outside 22:00-07:00)
	local p2_applied = 0
	jsonm.save(p2_qos_f, { seq = 0, rules = {} })

	appsm.setup({
		APPSTAT_FILE = p2_dir .. "/appstats.json",
		APPIPS_FILE = p2_dir .. "/appips.json",
		PREFS_FILE = p2_dir .. "/prefs.json",
		QOS_FILE = p2_qos_f,
		KNOWN_FILE = p2_dir .. "/known.json",
		QOS_LEVELS = deps.QOS_LEVELS,
		load_apps = deps.load_apps,
		save_apps = deps.save_apps,
		load_appips = function() return {} end,
		load_qos = function() return jsonm.load(p2_qos_f, function() return { seq = 0, rules = {} } end) end,
		apply_qos = function() p2_applied = p2_applied + 1; return true end,
		normalize_schedule = devapps.normalize_schedule,
		format_schedule = devapps.format_schedule,
		is_schedule_active = devapps.is_schedule_active,
		now_fn = function() return p2_now end,
		collect_devices = function() return {} end,
		collect_devices_lite = function() return {} end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		normalize_ip = netm.normalize_ip,
		trim = deps.trim,
		sig_usable = deps.sig_usable,
		ok = deps.ok,
		err = deps.err,
	})

	local bad_add = appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-22:00")
	check("apps.qosadd rejects invalid schedule on block rule",
		bad_add and bad_add.success == false)

	local r_add1 = appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-07:00@1,2,3,4,5")
	local ql1 = appsm.qoslist()
	check("apps.qosadd creates scheduled block rule and qoslist reports active_now=false outside window",
		r_add1 and r_add1.success == true and r_add1.id == 1
		and r_add1.schedule_str == "22:00-07:00@1,2,3,4,5"
		and ql1 and #ql1.rules == 1
		and ql1.rules[1].schedule_str == "22:00-07:00@1,2,3,4,5"
		and ql1.rules[1].active_now == false)

	p2_now = mk_ts(15, 23, 30) -- Mon 23:30 (inside 22:00-07:00)
	local ql2 = appsm.qoslist()
	check("apps.qoslist reports active_now=true inside scheduled window",
		ql2 and #ql2.rules == 1 and ql2.rules[1].active_now == true)

	local r_upd = appsm.qosadd("192.168.1.100", "YouTube", "block", "09:00-17:00@1,2,3,4,5")
	local ql3 = appsm.qoslist()
	check("apps.qosadd updates existing block rule schedule in place without duplicating",
		r_upd and r_upd.success == true and r_upd.id == 1 and r_upd.updated == true
		and ql3 and #ql3.rules == 1
		and ql3.rules[1].id == 1
		and ql3.rules[1].schedule_str == "09:00-17:00@1,2,3,4,5"
		and ql3.rules[1].active_now == false)

	local r_alw = appsm.qosadd("192.168.1.100", "YouTube", "block", "always")
	local ql4 = appsm.qoslist()
	check("apps.qosadd clears schedule back to always when passed 'always'",
		r_alw and r_alw.success == true and r_alw.id == 1 and r_alw.schedule_str == ""
		and ql4 and #ql4.rules == 1
		and ql4.rules[1].schedule == nil and ql4.rules[1].schedule_str == ""
		and ql4.rules[1].active_now == true and p2_applied == 3)

	-- Verify devapps.view exposes schedule, schedule_str, and block_active
	appsm.qosadd("192.168.1.100", "YouTube", "block", "22:00-07:00@1,2,3,4,5")
	devapps.setup({
		jsonm = jsonm,
		DEVAPPS_TMP = p2_dir .. "/zora-devapps.json",
		DEVAPPS_FILE = p2_dir .. "/devapps.json",
		APPSTAT_FILE = p2_dir .. "/appstats.json",
		KNOWN_FILE = p2_dir .. "/known.json",
		collect_devices_lite = function() return {} end,
		ip_to_mac = function() return { ["192.168.1.100"] = "aa:bb:cc:dd:ee:10" } end,
		load_names = function() return {} end,
		load_qos = function() return jsonm.load(p2_qos_f, function() return { seq = 0, rules = {} } end) end,
		ok = deps.ok,
		err = deps.err,
	})
	local vw_wait = devapps.view("192.168.1.100", "", "today", mk_ts(15, 14, 0))
	local vw_act  = devapps.view("192.168.1.100", "", "today", mk_ts(15, 23, 30))
	check("devapps.view exposes schedule, schedule_str, and block_active accurately",
		vw_wait and #vw_wait.apps == 1
		and vw_wait.apps[1].blocked == true
		and vw_wait.apps[1].schedule_str == "22:00-07:00@1,2,3,4,5"
		and vw_wait.apps[1].block_active == false
		and vw_act and #vw_act.apps == 1
		and vw_act.apps[1].block_active == true)
end)()

-- ---------- 16. Presence & trafficlive zombie-conntrack / ARP-0x0 accuracy ----------
;(function()
	local trm = require "zora.traffic"
	local z_dir = tmpdir .. "/zombie_presence"
	os.execute("mkdir -p " .. z_dir .. " 2>/dev/null")
	local z_ptmp = z_dir .. "/zora-presence.json"
	local z_pfile = z_dir .. "/presence.json"
	local z_live = z_dir .. "/zora-traffic-live.json"
	local z_hist = z_dir .. "/zora-traffic-hist.json"
	local z_known = z_dir .. "/known_devices.json"
	local z_limits = z_dir .. "/limits.json"
	local z_names = z_dir .. "/names.json"

	local z_now = 1766500000
	local z_day = os.date("%Y-%m-%d", z_now)
	local z_hkey = os.date("%Y-%m-%d %H", z_now)

	jsonm.save(z_known, {
		["aa:bb:cc:dd:ee:91"] = { first = z_now - 7200, assumed = false },
		["aa:bb:cc:dd:ee:92"] = { first = z_now - 7200, assumed = false },
		["aa:bb:cc:dd:ee:93"] = { first = z_now - 7200, assumed = false },
		["aa:bb:cc:dd:ee:94"] = { first = z_now - 7200, assumed = false },
	})
	jsonm.save(z_hist, {
		hours = {
			[z_hkey] = {
				du = 1000, dd = 1000, pu = 0, pd = 0,
				dev = {
					["192.168.1.192"] = { 500, 500, 0, 0 },
					["192.168.1.193"] = { 500, 500, 0, 0 },
				},
			},
		},
		days = {
			[z_day] = {
				du = 1000, dd = 1000, pu = 0, pd = 0,
				dev = {
					["192.168.1.192"] = { 500, 500, 0, 0 },
					["192.168.1.193"] = { 500, 500, 0, 0 },
				},
			},
		},
	})
	jsonm.save(z_limits, { rules = {} })
	jsonm.save(z_names, {})

	-- Initial live file: all 4 devices start online (REACHABLE)
	local function write_live(ts, bps_map, conns_map)
		jsonm.save(z_live, { ts = ts, dt = 2, bps = bps_map, conns = conns_map })
	end
	write_live(z_now, {
		["192.168.1.192"] = { du = 0, dd = 0, pu = 0, pd = 0 },
		["192.168.1.193"] = { du = 100, dd = 200, pu = 0, pd = 0 },
	}, {
		["192.168.1.192"] = 5, -- zombie APNs :5223 TCP conntrack with 0 B/s
		["192.168.1.193"] = 2,
	})

	local z_devs = {
		{ mac = "aa:bb:cc:dd:ee:91", ip = "192.168.1.192", host = "ZombiePhone", vendor = "Apple", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:92", ip = "192.168.1.193", host = "ActiveBps",   vendor = "Apple", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:93", ip = "192.168.1.194", host = "ReachablePC", vendor = "Intel", blocked = false },
		{ mac = "aa:bb:cc:dd:ee:94", ip = "192.168.1.195", host = "ArpingBox",   vendor = "Dell",  blocked = false },
	}
	local z_neigh = "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 REACHABLE\n"
		.. "192.168.1.193 lladdr aa:bb:cc:dd:ee:92 REACHABLE\n"
		.. "192.168.1.194 lladdr aa:bb:cc:dd:ee:93 REACHABLE\n"
		.. "192.168.1.195 lladdr aa:bb:cc:dd:ee:94 REACHABLE\n"
	local z_l2_alive = { ["192.168.1.195"] = true }
	local z_l2_probed = {}

	presm.setup({
		STATE_DIR = z_dir,
		PRESENCE_TMP = z_ptmp,
		PRESENCE_FILE = z_pfile,
		LIVE_FILE = z_live,
		HIST_TMP = z_hist,
		HIST_FILE = z_hist,
		KNOWN_FILE = z_known,
		collect_devices_lite = function() return z_devs end,
		read_neigh = function() return z_neigh end,
		probe_l2_batch = function(ips)
			local out = {}
			for _, ip in ipairs(ips or {}) do
				z_l2_probed[ip] = (z_l2_probed[ip] or 0) + 1
				if z_l2_alive[ip] then out[ip] = true end
			end
			return out
		end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		read_all = deps.read_all,
		trim = deps.trim,
		ok = deps.ok,
		err = deps.err,
		now_fn = function() return z_now end,
	})

	-- Cold sample: all 4 online
	presm.sample(z_now)

	-- .192 walks out of Wi-Fi: STALE/FAILED neigh, 0 B/s, h_delta=0, but conns=5 lingers!
	-- .193 has STALE neigh but bps > 0 (must stay online)
	-- .194 has REACHABLE neigh, 0 B/s (must stay online)
	-- .195 has STALE neigh, 0 B/s, but responds to arping L2 probe (must stay online)
	z_neigh = "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 STALE\n"
		.. "192.168.1.193 lladdr aa:bb:cc:dd:ee:92 STALE\n"
		.. "192.168.1.194 lladdr aa:bb:cc:dd:ee:93 REACHABLE\n"
		.. "192.168.1.195 lladdr aa:bb:cc:dd:ee:94 STALE\n"

	-- +95s (past 90s grace): 1st L2 probe miss for .192, L2 probe pass for .195
	z_now = z_now + 95
	write_live(z_now, {
		["192.168.1.192"] = { du = 0, dd = 0, pu = 0, pd = 0 },
		["192.168.1.193"] = { du = 128, dd = 256, pu = 0, pd = 0 },
	}, {
		["192.168.1.192"] = 5,
		["192.168.1.193"] = 2,
	})
	presm.sample(z_now)

	-- +110s: .192 neigh turns FAILED, still conns=5 and 0 B/s -> 2nd L2 probe miss => offline
	z_neigh = "192.168.1.192 lladdr aa:bb:cc:dd:ee:91 FAILED\n"
		.. "192.168.1.193 lladdr aa:bb:cc:dd:ee:92 STALE\n"
		.. "192.168.1.194 lladdr aa:bb:cc:dd:ee:93 REACHABLE\n"
		.. "192.168.1.195 lladdr aa:bb:cc:dd:ee:94 STALE\n"
	z_now = z_now + 15
	write_live(z_now, {
		["192.168.1.192"] = { du = 0, dd = 0, pu = 0, pd = 0 },
		["192.168.1.193"] = { du = 128, dd = 256, pu = 0, pd = 0 },
	}, {
		["192.168.1.192"] = 5,
		["192.168.1.193"] = 2,
	})
	presm.sample(z_now)

	local pv_z = presm.view(z_now)
	local zm = {}
	for _, dv in ipairs(pv_z.devices or {}) do zm[dv.mac] = dv end

	check("presence does NOT keep zombie-conntrack (conns>0, bps=0, STALE/FAILED) device online",
		zm["aa:bb:cc:dd:ee:91"] ~= nil
		and zm["aa:bb:cc:dd:ee:91"].online == false
		and (z_l2_probed["192.168.1.192"] or 0) == 2)
	check("presence keeps device online via bps>0, neigh.live=true, or arping L2 success",
		zm["aa:bb:cc:dd:ee:92"] and zm["aa:bb:cc:dd:ee:92"].online == true
		and zm["aa:bb:cc:dd:ee:93"] and zm["aa:bb:cc:dd:ee:93"].online == true
		and zm["aa:bb:cc:dd:ee:94"] and zm["aa:bb:cc:dd:ee:94"].online == true
		and (z_l2_probed["192.168.1.195"] or 0) >= 1)

	-- 16b. trafficlive does NOT mark dev.online=false client online solely from conns>0 with 0 B/s
	trm.setup({
		HIST_TMP = z_hist,
		HIST_FILE = z_hist,
		LIVE_FILE = z_live,
		LIMIT_FILE = z_limits,
		KNOWN_FILE = z_known,
		NAME_FILE = z_names,
		collect_devices_lite = function()
			return {
				{ ip = "192.168.1.192", mac = "aa:bb:cc:dd:ee:91", host = "ZombiePhone", vendor = "Apple", online = false, blocked = false },
				{ ip = "192.168.1.193", mac = "aa:bb:cc:dd:ee:92", host = "ActiveBps",   vendor = "Apple", online = false, blocked = false },
				{ ip = "192.168.1.194", mac = "aa:bb:cc:dd:ee:93", host = "ReachablePC", vendor = "Intel", online = true,  blocked = false },
			}
		end,
		load_names = function() return {} end,
		ip_to_mac = function() return presm.ip_to_mac() end,
		now_fn = function() return z_now end,
	})
	-- Add .194 to hist so it appears in trafficlive rows
	jsonm.save(z_hist, {
		hours = {
			[z_hkey] = {
				du = 1500, dd = 1500, pu = 0, pd = 0,
				dev = {
					["192.168.1.192"] = { 500, 500, 0, 0 },
					["192.168.1.193"] = { 500, 500, 0, 0 },
					["192.168.1.194"] = { 500, 500, 0, 0 },
				},
			},
		},
		days = {
			[z_day] = {
				du = 1500, dd = 1500, pu = 0, pd = 0,
				dev = {
					["192.168.1.192"] = { 500, 500, 0, 0 },
					["192.168.1.193"] = { 500, 500, 0, 0 },
					["192.168.1.194"] = { 500, 500, 0, 0 },
				},
			},
		},
	})
	local tl_z = trm.trafficlive("today")
	local zrow = {}
	for _, r in ipairs(tl_z.devices or {}) do zrow[r.ip] = r end
	check("trafficlive keeps dev.online=false client offline even when conns>0 at 0 B/s",
		zrow["192.168.1.192"] ~= nil
		and zrow["192.168.1.192"].conns == 5
		and zrow["192.168.1.192"].online == false
		and zrow["192.168.1.193"] ~= nil and zrow["192.168.1.193"].online == true
		and zrow["192.168.1.194"] ~= nil and zrow["192.168.1.194"].online == true
		and tl_z.summary and tl_z.summary.active_hosts == 2)

	-- 16c. Structural verification for ARP Flags=0x0 filter, IDX.read_presence_online, and arping -w 2
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local pres_src = deps.read_all("./root/usr/lib/lua/zora/presence.lua") or ""
	check("zora.core skips /proc/net/arp Flags==0x0 and uses IDX.read_presence_online",
		core_src:find('flags ~= "0x0"', 1, true) ~= nil
		and core_src:find("IDX.read_presence_online = function", 1, true) ~= nil
		and core_src:find("IDX.parse_neigh_state = function", 1, true) ~= nil)
	check("presence.lua uses arping -w 2 for DTIM wake margin",
		pres_src:find("arping -q -I br-lan -f -c 2 -w 2", 1, true) ~= nil)
end)()

-- ---------- 17. Device type classification (guess_type) & manual icon override (deviceiconset) ----------
;(function()
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""

	-- 17a. Extract and test real guess_type() from zora.core
	local gt_start = core_src:find("local function guess_type(", 1, true)
	local gt_end = core_src:find("\n-- ============================================================\n-- Whitelist,", gt_start or 1, true)
	check("zora.core guess_type block located for harness", gt_start ~= nil and gt_end ~= nil and gt_end > gt_start)
	if gt_start and gt_end then
		local gt_chunk = core_src:sub(gt_start, gt_end) .. "\nreturn guess_type\n"
		local gt_loader, gt_err = loadstring(gt_chunk, "zora_guess_type_harness")
		check("zora.core guess_type compiles cleanly", gt_loader ~= nil and gt_err == nil)
		if gt_loader then
			local gt = gt_loader()
			check("guess_type classifies PVE-SmartPlug as iot (NOT server)",
				gt("PVE-SmartPlug", "Espressif") == "iot"
				and gt("PVE-SmartPlug", "Proxmox") == "iot"
				and gt("PVE-Switch", "") == "iot"
				and gt("TP-Link-Plug", "TP-Link") == "iot"
				and gt("Smart-Outlet", "") == "iot")
			check("guess_type classifies Apple-Shufang/Woshi/Keting as apple (NOT iot via 'fan')",
				gt("Apple-Shufang", "Apple") == "apple"
				and gt("Apple-Shufang", "") == "apple"
				and gt("Apple-Woshi", "Apple") == "apple"
				and gt("Apple-Keting", "Apple") == "apple")
			check("guess_type still matches real fans via word boundary / explicit compounds",
				gt("zhimi.fan.za5", "Xiaomi") == "iot"
				and gt("StandingFan", "Xiaomi") == "iot"
				and gt("AirFan", "") == "iot")
			check("guess_type classifies HomePod as speaker",
				gt("HomePod-Mini", "Apple") == "speaker")
			check("guess_type classifies Chars-Air, Mac, MacBook, iMac as computer",
				gt("Chars-Air", "Apple") == "computer"
				and gt("Mac", "Apple") == "computer"
				and gt("mac", "") == "computer"
				and gt("MacBook-Pro", "Apple") == "computer"
				and gt("iMac", "Apple") == "computer")
			check("guess_type classifies Docker 02:42: MAC prefix as server",
				gt("", "", "02:42:ac:11:00:02") == "server"
				and gt("a1b2c3d4", "", "02:42:AC:11:00:09") == "server")
			check("guess_type classifies tp-link, asus, rt-ac, be6500 as network",
				gt("TP-Link-XDR5480", "") == "network"
				and gt("ASUS-RT-AC68U", "") == "network"
				and gt("RT-AC86U", "") == "network"
				and gt("BE6500", "Xiaomi") == "network")
			check("guess_type classifies qnap-ups and word-bounded ups as server without false positive on backups",
				gt("QNAP-UPS", "") == "server"
				and gt("APC-UPS", "") == "server"
				and gt("backups", "") == "unknown")
			check("guess_type preserves Nintendo Switch as console and respects custom alias over raw host",
				gt("Nintendo-Switch", "Nintendo") == "console"
				and gt("Switch", "Nintendo") == "console"
				and gt("PVE-SmartPlug", "Proxmox", "aa:bb:cc:dd:ee:ff", "pve") == "iot"
				and gt("书房设备", "Apple", "aa:bb:cc:dd:ee:ff", "MacBook-Pro") == "computer")
		end
	end

	-- 17b. Extract and test real methods.deviceiconset() from zora.core
	local di_start = core_src:find("function methods.deviceiconset(", 1, true)
	local di_end = core_src:find("\n-- Called from the init script at boot:", di_start or 1, true)
	check("zora.core deviceiconset block located for harness", di_start ~= nil and di_end ~= nil and di_end > di_start)
	if di_start and di_end then
		local icons_path = tmpdir .. "/device_icons.json"
		local unlinked = {}
		local di_chunk = [[
			local deps_arg = ...
			local methods = {}
			local IDX = { dev_icons_file = deps_arg.icons_path }
			local normalize_mac = deps_arg.normalize_mac
			local lock_acquire = deps_arg.lock_acquire
			local lock_release = deps_arg.lock_release
			local load_json_map = deps_arg.load_json_map
			local save_json_map = deps_arg.save_json_map
			local fs = { unlink = function(p) deps_arg.unlinked[#deps_arg.unlinked + 1] = p end }
			local ok = deps_arg.ok
			local err = deps_arg.err
		]] .. core_src:sub(di_start, di_end) .. "\nreturn methods.deviceiconset\n"
		local di_loader, di_err = loadstring(di_chunk, "zora_deviceiconset_harness")
		check("zora.core deviceiconset compiles cleanly", di_loader ~= nil and di_err == nil)
		if di_loader then
			local set_icon = di_loader({
				icons_path = icons_path,
				normalize_mac = netm.normalize_mac,
				lock_acquire = jsonm.lock,
				lock_release = jsonm.unlock,
				load_json_map = jsonm.load,
				save_json_map = jsonm.save,
				unlinked = unlinked,
				ok = deps.ok,
				err = deps.err,
			})
			local r_bad_mac = set_icon("not-a-mac", "homepod")
			check("deviceiconset rejects invalid MAC",
				r_bad_mac and r_bad_mac.success == false and r_bad_mac.error == "invalid mac")
			local r_bad_ic1 = set_icon("aa:bb:cc:dd:ee:01", "HomePod")
			local r_bad_ic2 = set_icon("aa:bb:cc:dd:ee:01", "-bad")
			local r_bad_ic3 = set_icon("aa:bb:cc:dd:ee:01", "../evil")
			local r_bad_ic4 = set_icon("aa:bb:cc:dd:ee:01", string.rep("a", 33))
			check("deviceiconset rejects uppercase, leading dash, traversal, and >32-char icons",
				r_bad_ic1.success == false and r_bad_ic2.success == false
				and r_bad_ic3.success == false and r_bad_ic4.success == false)
			local r_set = set_icon("AA-BB-CC-DD-EE-01", "homepod_mini-1")
			local doc_set = jsonm.load(icons_path, function() return {} end)
			check("deviceiconset normalizes MAC, persists icon, and invalidates /tmp/zora-devmeta.json",
				r_set and r_set.success == true
				and r_set.mac == "aa:bb:cc:dd:ee:01" and r_set.icon == "homepod_mini-1"
				and doc_set["aa:bb:cc:dd:ee:01"] == "homepod_mini-1"
				and unlinked[#unlinked] == "/tmp/zora-devmeta.json")
			local r_clr = set_icon("aa:bb:cc:dd:ee:01", "")
			local doc_clr = jsonm.load(icons_path, function() return {} end)
			check("deviceiconset clears override when icon is empty string",
				r_clr and r_clr.success == true and r_clr.icon == ""
				and doc_clr["aa:bb:cc:dd:ee:01"] == nil)
		end
	end

	-- 17c. Registration in zora.core list/HANDLERS, collect_devices(_lite), and both ACL files
	local list_out = ""
	local p_list = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	if p_list then list_out = p_list:read("*a") or ""; p_list:close() end
	local list_tbl = jsonc.parse(list_out)
	check("deviceiconset is registered in zora.core list with mac and icon args",
		type(list_tbl) == "table" and type(list_tbl.deviceiconset) == "table"
		and list_tbl.deviceiconset.mac == "" and list_tbl.deviceiconset.icon == "")
	check("zora.core wires IDX.dev_icons_file, HANDLERS.deviceiconset, and icon on collect_devices(_lite)",
		core_src:find('IDX.dev_icons_file = STATE_DIR .. "/device_icons.json"', 1, true) ~= nil
		and core_src:find("deviceiconset      = { f = function() return methods.deviceiconset(req.mac, req.icon) end", 1, true) ~= nil)

	local function acl_has_write(path, method)
		local raw_acl = deps.read_all(path) or ""
		local parsed = jsonc.parse(raw_acl)
		if type(parsed) ~= "table" then return false end
		for _, v in pairs(parsed) do
			local arr = type(v) == "table" and v.write and v.write.ubus and v.write.ubus["zora.core"]
			if type(arr) == "table" then
				for _, m in ipairs(arr) do
					if m == method then return true end
				end
			end
		end
		return false
	end
	check("deviceiconset is granted in both zora-core.json and luci-theme-zora.json ACL write lists",
		acl_has_write("./root/usr/share/rpcd/acl.d/zora-core.json", "deviceiconset")
		and acl_has_write("./luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json", "deviceiconset"))
end)()

-- ---------- 18. zora.devapps concrete endpoints tracking & appendpoints RPC ----------
;(function()
	local devapps = require "zora.devapps"
	local ep_dir = tmpdir .. "/devapps_ep_test"
	os.execute("mkdir -p " .. ep_dir .. " 2>/dev/null")
	local ep_tmp = ep_dir .. "/zora-devapps.json"
	local ep_ckpt = ep_dir .. "/devapps.json"
	local ep_dests = ep_dir .. "/zora-app-dests.json"
	local ep_appstat = ep_dir .. "/appstats.json"
	local ep_known = ep_dir .. "/known_devices.json"
	local ep_qos = ep_dir .. "/app_qos.json"

	jsonm.save(ep_appstat, { day = "2026-06-20", apps = {}, dev = {} })
	jsonm.save(ep_known, {
		["aa:bb:cc:dd:ee:21"] = { last_ip = "192.168.1.113" },
		["aa:bb:cc:dd:ee:22"] = { last_ip = "192.168.1.114" },
		["aa:bb:cc:dd:ee:23"] = { last_ip = "192.168.1.115" },
	})
	jsonm.save(ep_qos, { seq = 0, rules = {} })

	devapps.setup({
		jsonm = jsonm,
		DEVAPPS_TMP = ep_tmp,
		DEVAPPS_FILE = ep_ckpt,
		DESTS_TMP = ep_dests,
		APPSTAT_FILE = ep_appstat,
		KNOWN_FILE = ep_known,
		load_names = function()
			return {
				["aa:bb:cc:dd:ee:21"] = "MacBook-Pro",
				["aa:bb:cc:dd:ee:22"] = "iPhone-16",
				["aa:bb:cc:dd:ee:23"] = "iPad-Air",
			}
		end,
		ip_to_mac = function()
			return {
				["192.168.1.113"] = "aa:bb:cc:dd:ee:21",
				["192.168.1.114"] = "aa:bb:cc:dd:ee:22",
				["192.168.1.115"] = "aa:bb:cc:dd:ee:23",
			}
		end,
		collect_devices_lite = function() return {} end,
		load_qos = function() return jsonm.load(ep_qos, function() return { seq = 0, rules = {} } end) end,
		ok = deps.ok,
		err = deps.err,
	})

	local t0 = os.time({ year = 2026, month = 6, day = 20, hour = 10, min = 0, sec = 0 })

	-- 18a. Entries without host/dst_ip do NOT create dests_file (zero extra IO), but record in devapps
	devapps.record_batch(t0, {
		{ ip = "192.168.1.115", app = "GitHub", bytes = 9000 },
	})
	check("devapps.record_batch does not write dests_file when entries lack host/dst_ip",
		nfs.stat(ep_dests) == nil)

	-- 18b. Entries with host/dst_ip/mode/outbound populate tmpfs dests_file, merge multiple IPs (MRU, cap 6)
	devapps.record_batch(t0 + 10, {
		{ ip = "192.168.1.113", app = "GitHub", bytes = 10000, host = "API.GitHub.COM.", dst_ip = "140.82.113.1", mode = "proxy", outbound = "Proxy" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 2000,  host = "api.github.com",  dst_ip = "140.82.113.2", mode = "direct", outbound = "direct" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 3000,  host = "api.github.com",  dst_ip = "140.82.113.3", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000,  host = "api.github.com",  dst_ip = "140.82.113.4", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000,  host = "api.github.com",  dst_ip = "140.82.113.5", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000,  host = "api.github.com",  dst_ip = "140.82.113.6", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000,  host = "api.github.com",  dst_ip = "140.82.113.7", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 1000,  host = "api.github.com",  dst_ip = "140.82.113.2", mode = "proxy", outbound = "HK-Auto" },
		{ ip = "192.168.1.113", app = "GitHub", bytes = 5000,  host = "",                dst_ip = "140.82.121.4", mode = "direct", outbound = "direct" },
		{ ip = "192.168.1.114", app = "GitHub", bytes = 25000, host = "api.github.com",  dst_ip = "140.82.113.9", mode = "proxy", outbound = "JP-Node" },
		{ ip = "192.168.1.114", app = "GitHub", bytes = 4000,  host = "raw.githubusercontent.com", dst_ip = "185.199.108.133", mode = "proxy", outbound = "JP-Node" },
	})

	local ddoc = jsonm.load(ep_dests, function() return nil end)
	local rec_api = ddoc and ddoc.devs and ddoc.devs["192.168.1.113"] and ddoc.devs["192.168.1.113"].GitHub and ddoc.devs["192.168.1.113"].GitHub["api.github.com"]
	local rec_ip  = ddoc and ddoc.devs and ddoc.devs["192.168.1.113"] and ddoc.devs["192.168.1.113"].GitHub and ddoc.devs["192.168.1.113"].GitHub["140.82.121.4"]
	check("devapps.record_batch populates tmpfs dests with lowercase key, d/p split, MRU 6-IP cap, and IP-only entry",
		type(ddoc) == "table" and ddoc.v == 1 and ddoc.day == "2026-06-20"
		and type(rec_api) == "table" and rec_api.h == "api.github.com"
		and rec_api.d == 2000 and rec_api.p == 18000 and rec_api.n == 8 and rec_api.g == "HK-Auto"
		and type(rec_api.ips) == "table" and #rec_api.ips == 6 and rec_api.ips[1] == "140.82.113.2"
		and type(rec_ip) == "table" and rec_ip.h == "" and rec_ip.d == 5000 and rec_ip.p == 0 and rec_ip.ips[1] == "140.82.121.4")

	-- 18c. Device x App query (by IP and by MAC-only) + active 30s window
	local big_sigs, big_learned = {}, {}
	for i = 1, 40 do
		big_sigs[i] = "s" .. i .. ".github.com"
		big_learned[i] = "140.82.1." .. i
	end
	local dv_ep = devapps.endpoints("GitHub", "192.168.1.113", "", t0 + 25, {
		sigs = big_sigs, learned_ips = big_learned, app_class = "dev", app_display = "GitHub",
	})
	local dv_mac = devapps.endpoints("GitHub", "", "AA:BB:CC:DD:EE:21", t0 + 50, {})
	check("devapps.endpoints per-(device, app) returns sorted endpoints, active<=30s, MAC lookup, and 30-item meta caps",
		dv_ep and dv_ep.success == true and dv_ep.ip == "192.168.1.113" and dv_ep.mac == "aa:bb:cc:dd:ee:21"
		and dv_ep.total_bytes == 25000 and dv_ep.direct_bytes == 7000 and dv_ep.proxy_bytes == 18000
		and #dv_ep.endpoints == 2 and dv_ep.endpoints[1].key == "api.github.com" and dv_ep.endpoints[1].active == true
		and dv_ep.endpoints[2].key == "140.82.121.4" and dv_ep.endpoints[2].host == ""
		and #dv_ep.devices == 0 and #dv_ep.sigs == 30 and #dv_ep.learned_ips == 30
		and dv_mac and dv_mac.ip == "192.168.1.113" and #dv_mac.endpoints == 2 and dv_mac.endpoints[1].active == false)

	-- 18d. Global App rollup merges endpoints across devices & builds devices array from dests + devapps
	local gl_ep = devapps.endpoints("GitHub", "", "", t0 + 20, { sigs = { "github.com" }, learned_ips = { "140.82.113.1" } })
	local gl_devs = {}
	for _, dv in ipairs(gl_ep.devices or {}) do gl_devs[dv.ip] = dv end
	check("devapps.endpoints global rollup merges endpoints (dev_count=2, ips union<=6) and merges devapps devices",
		gl_ep and gl_ep.success == true and gl_ep.ip == ""
		and gl_ep.total_bytes == 54000 and gl_ep.direct_bytes == 7000 and gl_ep.proxy_bytes == 47000
		and #gl_ep.endpoints == 3
		and gl_ep.endpoints[1].key == "api.github.com" and gl_ep.endpoints[1].bytes == 45000
		and gl_ep.endpoints[1].dev_count == 2 and #gl_ep.endpoints[1].ips <= 6
		and #gl_ep.devices == 3
		and gl_ep.devices[1].ip == "192.168.1.114" and gl_ep.devices[1].name == "iPhone-16" and gl_ep.devices[1].bytes == 29000
		and gl_ep.devices[2].ip == "192.168.1.113" and gl_ep.devices[2].name == "MacBook-Pro" and gl_ep.devices[2].bytes == 25000
		and gl_devs["192.168.1.115"] ~= nil and gl_devs["192.168.1.115"].name == "iPad-Air" and gl_devs["192.168.1.115"].bytes == 9000)

	-- 18e. Top-20 eviction (>24 entries): keeps top 20 by bytes + preserves recent (now - t <= 300) up to 24
	local ev_batch = {}
	for i = 1, 24 do
		ev_batch[#ev_batch + 1] = {
			ip = "192.168.1.113", app = "EvictApp", bytes = i * 1000,
			host = string.format("h%02d.example.com", i), dst_ip = "10.0.0." .. i, mode = "direct",
		}
	end
	devapps.record_batch(t0, ev_batch)
	-- 600s later add 1 tiny fresh destination -> triggers >24 eviction: old h01..h04 evicted, top 20 (h05..h24) + fresh tiny kept = 21
	devapps.record_batch(t0 + 600, {
		{ ip = "192.168.1.113", app = "EvictApp", bytes = 100, host = "fresh.example.com", dst_ip = "10.0.1.1", mode = "direct" },
	})
	local ev_res = devapps.endpoints("EvictApp", "192.168.1.113", "", t0 + 605, {})
	local ev_keys = {}
	for _, ep in ipairs(ev_res.endpoints or {}) do ev_keys[ep.key] = true end
	check("devapps Top-20 eviction drops old low-byte entries (>300s) while keeping top 20 and recent entry",
		#ev_res.endpoints == 21 and ev_keys["h24.example.com"] == true and ev_keys["h05.example.com"] == true
		and ev_keys["fresh.example.com"] == true and ev_keys["h01.example.com"] == nil and ev_keys["h04.example.com"] == nil)

	-- 18f. Day rollover auto-clears dests_file
	local t_next = os.time({ year = 2026, month = 6, day = 21, hour = 0, min = 5, sec = 0 })
	devapps.record_batch(t_next, {
		{ ip = "192.168.1.113", app = "GitHub", bytes = 500, host = "gist.github.com", dst_ip = "140.82.113.8", mode = "proxy", outbound = "Proxy" },
	})
	local rolled = devapps.endpoints("GitHub", "", "", t_next + 5, {})
	check("devapps dests auto-clears on day rollover",
		#rolled.endpoints == 1 and rolled.endpoints[1].key == "gist.github.com" and rolled.total_bytes == 500)

	-- 18g. Registration in zora.core list + HANDLERS + both ACL read lists
	local list_out2 = ""
	local p_list2 = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	if p_list2 then list_out2 = p_list2:read("*a") or ""; p_list2:close() end
	local list_tbl2 = jsonc.parse(list_out2)
	check("appendpoints is registered in zora.core list with app, ip, mac args",
		type(list_tbl2) == "table" and type(list_tbl2.appendpoints) == "table"
		and list_tbl2.appendpoints.app == "" and list_tbl2.appendpoints.ip == "" and list_tbl2.appendpoints.mac == "")

	local function acl_has_read(path, method)
		local raw_acl = deps.read_all(path) or ""
		local parsed = jsonc.parse(raw_acl)
		if type(parsed) ~= "table" then return false end
		for _, v in pairs(parsed) do
			local arr = type(v) == "table" and v.read and v.read.ubus and v.read.ubus["zora.core"]
			if type(arr) == "table" then
				for _, m in ipairs(arr) do
					if m == method then return true end
				end
			end
		end
		return false
	end
	check("appendpoints is granted in both zora-core.json and luci-theme-zora.json ACL read lists",
		acl_has_read("./root/usr/share/rpcd/acl.d/zora-core.json", "appendpoints")
		and acl_has_read("./luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json", "appendpoints"))

	-- 18h. Extract and test real methods.appendpoints() from zora.core with nil optional fields
	local core_src2 = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local ae_start = core_src2:find("function methods.appendpoints(", 1, true)
	local ae_end = core_src2:find("\n-- jsonc renders empty tables", ae_start or 1, true)
	if ae_start and ae_end then
		local ae_chunk = [[
			local deps_arg = ...
			local methods = {}
			local IDX = {
				devapps = deps_arg.devapps,
				collect_devices_lite = function()
					return { { ip = "192.168.1.113", mac = "aa:bb:cc:dd:ee:21", host = "MacBook-Pro" } }
				end,
			}
			local trim = deps_arg.trim
			local normalize_mac = deps_arg.normalize_mac
			local err = deps_arg.err
			local load_apps = function()
				return { apps = { { name = "GitHub", class = "dev", sigs = { { host = "github.com" }, { ip = "140.82.113.0/24" } } } } }
			end
			local load_appips = function()
				return { GitHub = { "140.82.113.8" } }
			end
		]] .. core_src2:sub(ae_start, ae_end) .. "\nreturn methods.appendpoints\n"
		local ae_loader, ae_err = loadstring(ae_chunk, "zora_appendpoints_harness")
		check("zora.core methods.appendpoints compiles and handles nil fields safely",
			ae_loader ~= nil and ae_err == nil)
		if ae_loader then
			local fn = ae_loader({ devapps = devapps, trim = deps.trim, normalize_mac = netm.normalize_mac, err = deps.err })
			local r_nil = fn(nil, nil, nil)
			local r_ok = fn("github", nil, nil)
			check("zora.core methods.appendpoints rejects nil app and resolves sigs/learned_ips on case-insensitive match",
				r_nil and r_nil.success == false
				and r_ok and r_ok.success == true and r_ok.app == "GitHub"
				and #r_ok.sigs == 2 and r_ok.sigs[1] == "github.com" and r_ok.sigs[2] == "140.82.113.0/24"
				and #r_ok.learned_ips == 1 and r_ok.learned_ips[1] == "140.82.113.8")
		end
	end
end)()

-- ---------- 19. RRD traffic.series + Proxy Ledger daily/stale/prune + Storage status/clean ----------
;(function()
	local trm = require "zora.traffic"
	local rrd_dir = tmpdir .. "/rrd_test"
	os.execute("mkdir -p " .. rrd_dir .. " 2>/dev/null")
	local rrd_now = os.time({ year = 2026, month = 6, day = 15, hour = 14, min = 30, sec = 0 })
	local rrd_live = rrd_dir .. "/live.json"
	local rrd_hist = rrd_dir .. "/hist.json"
	local rrd_mins = rrd_dir .. "/mins.json"
	local rrd_mincur = rrd_dir .. "/mincur.json"
	local rrd_mins_ckpt = rrd_dir .. "/traffic_mins.json"
	local rrd_lock = rrd_dir .. "/traffic.lock"

	-- Seed 1s ring covering [rrd_now - 180 .. rrd_now]
	local ring = {}
	for i = 180, 0, -2 do
		ring[#ring + 1] = { ts = rrd_now - i, dd = 100, du = 50, pd = 200, pu = 25, dn = 300, up = 75 }
	end
	jsonm.save(rrd_live, { ts = rrd_now, dt = 2, bps = {}, conns = {}, capped = {}, ring = ring })

	-- Seed 1m mins covering last 24h (sample buckets) + current minute in mincur
	local mpts = {}
	local cur_min = math.floor(rrd_now / 60) * 60
	for i = 1440, 1, -1 do
		local mt = cur_min - i * 60
		mpts[#mpts + 1] = { mt, 600, 300, 1200, 150 }
	end
	jsonm.save(rrd_mins, { v = 1, last_flush = rrd_now - 100, pts = mpts })
	jsonm.save(rrd_mincur, { t = cur_min, dd = 1000, du = 500, pd = 2000, pu = 250 })

	-- Seed 1h hours (7d + 30d) and 1d days (60d)
	local hours_tbl, days_tbl = {}, {}
	for h = 0, 720 do
		local hk = os.date("%Y-%m-%d %H", rrd_now - h * 3600)
		hours_tbl[hk] = { dd = 36000, du = 18000, pd = 72000, pu = 9000 }
	end
	for d = 0, 59 do
		local dk = os.date("%Y-%m-%d", rrd_now - d * 86400)
		days_tbl[dk] = { dd = 864000, du = 432000, pd = 1728000, pu = 216000 }
	end
	jsonm.save(rrd_hist, { updated = rrd_now, hours = hours_tbl, days = days_tbl })

	trm.setup({
		LIVE_FILE = rrd_live,
		HIST_TMP = rrd_hist,
		HIST_FILE = rrd_hist,
		MINS_TMP = rrd_mins,
		MINCUR_TMP = rrd_mincur,
		MINS_FILE = rrd_mins_ckpt,
		LOCK_FILE = rrd_lock,
		now_fn = function() return rrd_now end,
		ok = deps.ok,
		err = deps.err,
	})

	-- 19a. Tier selection & downsampling
	local s3m = trm.series({ span = "3m" })
	check("traffic.series span=3m selects 1s tier with step_sec=1 and exact totals",
		s3m and s3m.ok == true and s3m.resolution == "1s" and s3m.step_sec == 1
		and #s3m.points == #ring and s3m.totals.dd == #ring * 100 and s3m.peak_bps == 375)

	local s1h = trm.series({ span = "1h" })
	check("traffic.series span=1h selects 1m tier, merges live mincur, step_sec=60",
		s1h and s1h.ok == true and s1h.resolution == "1m" and s1h.step_sec == 60
		and #s1h.points == 61
		and s1h.points[#s1h.points].t == cur_min and s1h.points[#s1h.points].dd == 1000
		and s1h.totals.dd == 60 * 600 + 1000)

	local s24h = trm.series({ span = "24h", max_points = 120 })
	check("traffic.series span=24h selects 1m tier and downsamples <= max_points preserving totals",
		s24h and s24h.ok == true and s24h.resolution == "1m"
		and #s24h.points <= 120 and s24h.step_sec > 60 and (s24h.step_sec % 60 == 0)
		and s24h.totals.dd == 1440 * 600 + 1000)

	local scust_past = trm.series({ start_ts = rrd_now - 3600, end_ts = rrd_now - 3420 })
	check("traffic.series custom 3m window in past selects 1m tier",
		scust_past and scust_past.ok == true and scust_past.resolution == "1m" and scust_past.step_sec == 60
		and #scust_past.points == 4)

	local scust_live = trm.series({ start_ts = rrd_now - 120, end_ts = rrd_now })
	check("traffic.series custom window covered by live ring selects 1s tier and clamps min span to 180s",
		scust_live and scust_live.ok == true and scust_live.resolution == "1s"
		and (scust_live.end_ts - scust_live.start_ts) == 180)

	local s7d = trm.series({ span = "7d" })
	check("traffic.series span=7d selects 1h tier with <= 180 points",
		s7d and s7d.ok == true and s7d.resolution == "1h" and s7d.step_sec == 3600 and #s7d.points <= 180)

	local s30d = trm.series({ span = "30d", max_points = 90 })
	check("traffic.series span=30d selects 1h tier and downsamples <= max_points",
		s30d and s30d.ok == true and s30d.resolution == "1h"
		and #s30d.points <= 90 and s30d.step_sec >= 3600 and (s30d.step_sec % 3600 == 0))

	local s60d = trm.series({ start_ts = rrd_now - 50 * 86400, end_ts = rrd_now })
	check("traffic.series >31d window selects 1d tier with step_sec=86400",
		s60d and s60d.ok == true and s60d.resolution == "1d" and s60d.step_sec == 86400 and #s60d.points == 51)

	-- Fallback to 1d on 30d when hist.hours is empty but hist.days exists
	jsonm.save(rrd_hist, { updated = rrd_now, hours = {}, days = days_tbl })
	local s30d_d = trm.series({ span = "30d" })
	check("traffic.series span=30d falls back to 1d when hist.hours absent",
		s30d_d and s30d_d.ok == true and s30d_d.resolution == "1d" and s30d_d.step_sec == 86400)

	-- traffic.reset wipes mins + mincur + mins checkpoint
	jsonm.save(rrd_mins_ckpt, { v = 1, last_flush = rrd_now, pts = mpts })
	local r_rst = trm.reset()
	check("traffic.reset wipes mins tmpfs, mincur, and flash checkpoint",
		r_rst and r_rst.success == true
		and nfs.stat(rrd_mins) == nil and nfs.stat(rrd_mincur) == nil and nfs.stat(rrd_mins_ckpt) == nil)
	trm.setup({})

	-- 19b. Proxy ledger daily buckets, AutoDirect/D1rect exclusion, stale filter & prune
	local pl_dir = tmpdir .. "/pl_test"
	os.execute("mkdir -p " .. pl_dir .. " 2>/dev/null")
	local pl_appstat = pl_dir .. "/appstats.json"
	local pl_now = os.time({ year = 2026, month = 6, day = 15, hour = 12, min = 0, sec = 0 })
	local d_today = os.date("%Y-%m-%d", pl_now)
	local d_yday = os.date("%Y-%m-%d", pl_now - 86400)
	local d_5d = os.date("%Y-%m-%d", pl_now - 5 * 86400)
	local d_10d = os.date("%Y-%m-%d", pl_now - 10 * 86400)
	local d_prev_m = "2026-05-20"

	jsonm.save(pl_appstat, {
		day = d_today,
		apps = { YouTube = 9999 },
		dev = { ["192.168.1.10"] = { YouTube = 9999 } },
		hist = { [d_yday] = { apps = { YouTube = 1111 }, dev = {} } },
		proxy = {
			["Proxy"] = 10000,
			["OldGroup"] = 4000,
			["AutoDirect"] = 8888,
			["D1rect"] = 7777,
			["direct"] = 6666,
		},
		node = {
			["HK-01"] = 10000,
			["DeadNode"] = 4000,
			["direct"] = 5000,
		},
		ph = {
			["yt.example.com"] = { b = 10000, g = { ["Proxy"] = 10000 }, n = { ["HK-01"] = 10000 } },
			["old.example.com"] = { b = 4000, g = { ["OldGroup"] = 4000 }, n = { ["DeadNode"] = 4000 } },
			["cn.example.cn"] = { b = 8888, g = { ["AutoDirect"] = 8888 }, n = { ["direct"] = 8888 } },
		},
		pdays = {
			[d_today] = {
				g = { ["Proxy"] = 1000, ["AutoDirect"] = 500, ["OldGroup"] = 100 },
				n = { ["HK-01"] = 1000, ["DeadNode"] = 100 },
				h = { ["yt.example.com"] = { b = 1000, g = { ["Proxy"] = 1000 }, n = { ["HK-01"] = 1000 } } },
			},
			[d_yday] = {
				g = { ["Proxy"] = 2000, ["D1rect"] = 300 },
				n = { ["HK-01"] = 2000 },
				h = { ["yt.example.com"] = { b = 2000, g = { ["Proxy"] = 2000 }, n = { ["HK-01"] = 2000 } } },
			},
			[d_5d] = {
				g = { ["Proxy"] = 3000 },
				n = { ["HK-01"] = 3000 },
				h = {},
			},
			[d_10d] = {
				g = { ["Proxy"] = 4000 },
				n = { ["HK-01"] = 4000 },
				h = {},
			},
			[d_prev_m] = {
				g = { ["Proxy"] = 9000 },
				n = { ["HK-01"] = 9000 },
				h = {},
			},
		},
	})
	jsonm.save(pl_dir .. "/proxy_budget.json", {
		groups = { ["Proxy"] = { mult = 1, limit_gb = 50 }, ["OldGroup"] = { mult = 2, limit_gb = 10 } },
		nodes = { ["HK-01"] = { mult = 1.5, limit_gb = 100 }, ["DeadNode"] = { mult = 1, limit_gb = 5 } },
	})

	local pl_eng = { engine = "honk", label = "Honk" }
	modm.setup({
		STATE_DIR = pl_dir,
		TMP_DIR = pl_dir .. "/tmp",
		APPSTAT_FILE = pl_appstat,
		APPIPS_FILE = pl_dir .. "/app_ips.json",
		LOGIN_LOG = pl_dir .. "/login.log",
		EVLOG_FILE = pl_dir .. "/tmp/zora-events.log",
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		read_all = deps.read_all,
		trim = deps.trim,
		shq = jsonm.shq,
		ok = deps.ok,
		err = deps.err,
		now_fn = function() return pl_now end,
		proxy = {
			detect = function() return pl_eng end,
			fetch_group_now = function() return { Proxy = "HK-01" } end,
			fetch_nodes_health = function() return { ["HK-01"] = { latency_ms = 30 } }, { { name = "HK-01" } } end,
		},
	})

	local function by_name(arr)
		local m = {}
		for _, it in ipairs(arr or {}) do m[it.name] = it end
		return m
	end

	local r_today = modm.proxyledger("today", "")
	local r_yday = modm.proxyledger("yesterday", "")
	local r_7d = modm.proxyledger("7d", "")
	local r_month = modm.proxyledger("month", "")
	local r_tot_hide = modm.proxyledger("total", "")
	local r_tot_show = modm.proxyledger("total", "1")

	local g_today = by_name(r_today.groups)
	local g_yday = by_name(r_yday.groups)
	local g_7d = by_name(r_7d.groups)
	local g_month = by_name(r_month.groups)
	local g_hide = by_name(r_tot_hide.groups)
	local g_show = by_name(r_tot_show.groups)
	local n_show = by_name(r_tot_show.nodes)

	check("proxyledger aggregates today/yesterday/7d/month/total daily buckets accurately",
		g_today["Proxy"] and g_today["Proxy"].bytes == 1000
		and g_yday["Proxy"] and g_yday["Proxy"].bytes == 2000
		and g_7d["Proxy"] and g_7d["Proxy"].bytes == 6000
		and g_month["Proxy"] and g_month["Proxy"].bytes == 10000
		and g_hide["Proxy"] and g_hide["Proxy"].bytes == 10000)

	check("proxyledger strips AutoDirect/D1rect/direct from groups, nodes & hosts",
		g_show["AutoDirect"] == nil and g_show["D1rect"] == nil and g_show["direct"] == nil
		and n_show["direct"] == nil
		and g_today["AutoDirect"] == nil and g_yday["D1rect"] == nil)

	check("proxyledger filters stale policies when show_stale~=1 and annotates active when show_stale=1",
		g_hide["OldGroup"] == nil and g_hide["Proxy"].active == true
		and r_tot_hide.stale_groups >= 1 and r_tot_hide.stale_nodes >= 1 and r_tot_hide.stale_count >= 2
		and g_show["OldGroup"] ~= nil and g_show["OldGroup"].active == false
		and n_show["DeadNode"] ~= nil and n_show["DeadNode"].active == false)

	local pr_bad = modm.proxyledgerprune("invalid")
	local pr_stale = modm.proxyledgerprune("stale")
	local st_after_stale = jsonm.load(pl_appstat, function() return {} end)
	local b_after_stale = jsonm.load(pl_dir .. "/proxy_budget.json", function() return {} end)
	check("proxyledgerprune stale removes non-proxy & stale policies from appstats + budgets while keeping active",
		pr_bad and pr_bad.success == false
		and pr_stale and pr_stale.ok == true
		and st_after_stale.proxy["Proxy"] == 10000
		and st_after_stale.proxy["OldGroup"] == nil and st_after_stale.proxy["AutoDirect"] == nil and st_after_stale.proxy["D1rect"] == nil
		and st_after_stale.node["HK-01"] == 10000 and st_after_stale.node["DeadNode"] == nil
		and st_after_stale.pdays[d_today].g["OldGroup"] == nil and st_after_stale.pdays[d_today].g["AutoDirect"] == nil
		and b_after_stale.groups["OldGroup"] == nil and b_after_stale.groups["Proxy"] ~= nil
		and b_after_stale.nodes["DeadNode"] == nil and b_after_stale.nodes["HK-01"] ~= nil
		and st_after_stale.apps["YouTube"] == 9999)

	local pr_all = modm.proxyledgerprune("all")
	local st_after_all = jsonm.load(pl_appstat, function() return {} end)
	check("proxyledgerprune all clears proxy/node/ph/pdays while preserving apps/dev/hist",
		pr_all and pr_all.ok == true
		and next(st_after_all.proxy) == nil and next(st_after_all.node) == nil
		and next(st_after_all.ph) == nil and next(st_after_all.pdays) == nil
		and st_after_all.apps["YouTube"] == 9999 and st_after_all.hist[d_yday] ~= nil)

	-- 19c. storagestatus & storageclean (confirm guard, legacy cleanup, selective preservation)
	local st_dir = tmpdir .. "/storage_test"
	local st_tmp = st_dir .. "/tmp"
	os.execute("mkdir -p " .. st_tmp .. " 2>/dev/null")
	local function write_str(p, s)
		local fh = io.open(p, "w")
		if fh then fh:write(s); fh:close() end
	end
	jsonm.save(st_dir .. "/appstats.json", {
		day = d_today,
		apps = { YouTube = 5000 },
		dev = { ["192.168.1.10"] = { YouTube = 5000 } },
		hist = { [d_yday] = { apps = { YouTube = 200 } } },
		proxy = { ["Proxy"] = 12345 },
		node = { ["HK-01"] = 12345 },
		ph = { ["api.test"] = { b = 12345, g = { ["Proxy"] = 12345 }, n = { ["HK-01"] = 12345 } } },
		pdays = { [d_today] = { g = { ["Proxy"] = 12345 }, n = { ["HK-01"] = 12345 }, h = {} } },
	})
	write_str(st_dir .. "/app_ips.json", '{"YouTube":["1.2.3.4"]}')
	write_str(st_dir .. "/traffic_history.json", '{"hours":{},"days":{}}')
	write_str(st_dir .. "/traffic_mins.json", '{"v":1,"pts":[]}')
	write_str(st_tmp .. "/zora-traffic-live.json", '{"ts":1}')
	write_str(st_dir .. "/presence.json", '{"devs":{}}')
	write_str(st_tmp .. "/zora-presence.json", '{"devs":{}}')
	write_str(st_dir .. "/devapps.json", '{"days":{}}')
	write_str(st_tmp .. "/zora-devapps.json", '{"days":{}}')
	write_str(st_tmp .. "/zora-app-dests.json", '{"d":{}}')
	write_str(st_dir .. "/login.log", "1|ssh|success|1.2.3.4|root|ok\n")
	write_str(st_dir .. "/block-audit.log", "2026-06-15\tblock\taa:bb:cc:dd:ee:01\n")
	write_str(st_tmp .. "/zora-events.log", '{"ts":1,"msg":"hi"}\n')
	write_str(st_dir .. "/fakeip.json", '{"old":1}')
	write_str(st_dir .. "/honk_seen.json", '{"old":2}')

	modm.setup({
		STATE_DIR = st_dir,
		TMP_DIR = st_tmp,
		APPSTAT_FILE = st_dir .. "/appstats.json",
		APPIPS_FILE = st_dir .. "/app_ips.json",
		LOGIN_LOG = st_dir .. "/login.log",
		EVLOG_FILE = st_tmp .. "/zora-events.log",
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		read_all = deps.read_all,
		trim = deps.trim,
		shq = jsonm.shq,
		ok = deps.ok,
		err = deps.err,
	})

	local ss1 = modm.storagestatus()
	local ss_by_id = {}
	for _, it in ipairs((ss1 and ss1.items) or {}) do ss_by_id[it.id] = it end
	check("storagestatus returns all 8 datasets including legacy when obsolete remnants exist",
		ss1 and ss1.ok == true and ss1.flash_total_bytes > 0 and ss1.tmpfs_total_bytes > 0
		and ss_by_id.traffic and ss_by_id.proxyledger and ss_by_id.appstats
		and ss_by_id.presence and ss_by_id.devapps and ss_by_id.loginlog
		and ss_by_id.evlog and ss_by_id.evlog.location == "tmpfs"
		and ss_by_id.legacy and ss_by_id.legacy.bytes > 0 and #ss_by_id.legacy.files == 2)

	local sc_no1 = modm.storageclean("legacy", "")
	local sc_no2 = modm.storageclean("legacy", "true")
	check("storageclean rejects calls when confirm ~= 'yes' without deleting files",
		sc_no1 and sc_no1.success == false and sc_no2 and sc_no2.success == false
		and nfs.stat(st_dir .. "/fakeip.json") ~= nil)

	local sc_leg = modm.storageclean("legacy", "yes")
	local ss2 = modm.storagestatus()
	local has_leg2 = false
	for _, it in ipairs((ss2 and ss2.items) or {}) do if it.id == "legacy" then has_leg2 = true end end
	check("storageclean legacy deletes obsolete files and storagestatus omits legacy afterward",
		sc_leg and sc_leg.ok == true and sc_leg.cleaned == true and sc_leg.freed_bytes > 0
		and nfs.stat(st_dir .. "/fakeip.json") == nil and nfs.stat(st_dir .. "/honk_seen.json") == nil
		and has_leg2 == false)

	local sc_as = modm.storageclean("appstats", "yes")
	local st_as = jsonm.load(st_dir .. "/appstats.json", function() return {} end)
	check("storageclean appstats clears apps/dev/hist while preserving proxy/node/ph/pdays",
		sc_as and sc_as.ok == true
		and next(st_as.apps) == nil and next(st_as.dev) == nil and next(st_as.hist) == nil
		and st_as.proxy["Proxy"] == 12345 and st_as.node["HK-01"] == 12345)

	local sc_pres = modm.storageclean("presence", "yes")
	local sc_da = modm.storageclean("devapps", "yes")
	local sc_ll = modm.storageclean("loginlog", "yes")
	local sc_ev = modm.storageclean("evlog", "yes")
	local sc_tr = modm.storageclean("traffic", "yes")
	local sc_bad = modm.storageclean("unknown_target", "yes")
	check("storageclean handles presence, devapps, loginlog, evlog, traffic & rejects unknown target",
		sc_pres.ok == true and nfs.stat(st_dir .. "/presence.json") == nil and nfs.stat(st_tmp .. "/zora-presence.json") == nil
		and sc_da.ok == true and nfs.stat(st_dir .. "/devapps.json") == nil and nfs.stat(st_tmp .. "/zora-app-dests.json") == nil
		and sc_ll.ok == true and (nfs.stat(st_dir .. "/login.log", "size") or -1) == 0
		and sc_ev.ok == true and (nfs.stat(st_tmp .. "/zora-events.log", "size") or -1) == 0
		and sc_tr.ok == true and nfs.stat(st_dir .. "/traffic_mins.json") == nil
		and sc_bad and sc_bad.success == false)

	-- 19d. Verify new RPCs are registered in zora.core list
	local list_out3 = ""
	local p_list3 = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	if p_list3 then list_out3 = p_list3:read("*a") or ""; p_list3:close() end
	local list_tbl3 = jsonc.parse(list_out3)
	check("zora.core list registers trafficseries, proxyledger args, proxyledgerprune, storagestatus, storageclean",
		type(list_tbl3) == "table"
		and type(list_tbl3.trafficseries) == "table" and list_tbl3.trafficseries.span == "" and list_tbl3.trafficseries.max_points == ""
		and type(list_tbl3.proxyledger) == "table" and list_tbl3.proxyledger.range == "" and list_tbl3.proxyledger.show_stale == ""
		and type(list_tbl3.proxyledgerprune) == "table" and list_tbl3.proxyledgerprune.mode == ""
		and type(list_tbl3.storagestatus) == "table"
		and type(list_tbl3.storageclean) == "table" and list_tbl3.storageclean.target == "" and list_tbl3.storageclean.confirm == ""
		and type(list_tbl3.storagepolicyset) == "table" and list_tbl3.storagepolicyset.payload == ""
		and type(list_tbl3.appdel) == "table" and list_tbl3.appdel.id == "" and list_tbl3.appdel.confirm == ""
		and type(list_tbl3.wallpaperupload) == "table" and list_tbl3.wallpaperupload.action == "")
end)()


-- 20. v3.7.0: Storage Retention Policy, Log Byte-Cap, Custom App Delete Guard, and Custom Wallpaper
;(function()
	local vdir = tmpdir .. "/v351"
	os.execute("mkdir -p " .. vdir)

	-- 20a. Storage policy clamping, bounds, save & same-second cache invalidation
	local c1 = jsonm.clamp_storage_policy({
		traffic_1m_days = 999, traffic_1h_days = 1, traffic_1d_days = 730,
		ledger_days = 180, app_days = 180, presence_days = 0,
		log_max_kb = 16384, evlog_max_lines = 50000
	})
	check("clamp_storage_policy enforces generous x86 bounds (up to 730d / 16384KB)",
		c1.traffic_1m_days == 90 and c1.traffic_1h_days == 7 and c1.traffic_1d_days == 730
		and c1.ledger_days == 180 and c1.app_days == 180 and c1.presence_days == 1
		and c1.log_max_kb == 16384 and c1.evlog_max_lines == 20000)

	local sp1 = jsonm.save_storage_policy(vdir, { traffic_1d_days = 365, log_max_kb = 2048 })
	local lp1 = jsonm.load_storage_policy(vdir)
	local sp2 = jsonm.save_storage_policy(vdir, { traffic_1d_days = 730, log_max_kb = 64 })
	local lp2 = jsonm.load_storage_policy(vdir)
	check("save/load_storage_policy persists and invalidates same-second cache",
		sp1 and lp1.traffic_1d_days == 365 and lp1.log_max_kb == 2048
		and sp2 and lp2.traffic_1d_days == 730 and lp2.log_max_kb == 64)

	-- 20b. trim_lines_to_limits enforces BOTH line count and byte cap
	local big_lines = {}
	for i = 1, 200 do
		big_lines[i] = string.format("%04d:%s", i, string.rep("X", 500))
	end
	local kept = jsonm.trim_lines_to_limits(big_lines, 150, 10 * 1024)
	local total_b = 0
	for _, ln in ipairs(kept) do total_b = total_b + #ln + 1 end
	check("trim_lines_to_limits caps bytes <= 10KB while keeping newest entries",
		#kept > 0 and #kept <= 25 and total_b <= 10 * 1024 and kept[#kept] == big_lines[200])

	-- 20c. modules.storagepolicyset validation + immediate trimming
	local modm = require "zora.modules"
	local sdir = vdir .. "/st"
	local stmp = vdir .. "/tmp"
	os.execute("mkdir -p " .. sdir .. " " .. stmp)
	local pdays = {}
	local hist = {}
	for d = 1, 20 do
		local dk = string.format("2026-01-%02d", d)
		pdays[dk] = { ["HK"] = d * 100 }
		hist[dk] = { apps = { Test = d * 10 } }
	end
	jsonm.save(sdir .. "/appstats.json", { day = "2026-01-21", apps = {}, dev = {}, pdays = pdays, hist = hist })
	local lg = io.open(sdir .. "/login.log", "w")
	for i = 1, 300 do lg:write("1700000000|login|ok|192.168.1.2|root|" .. string.rep("L", 400) .. "\n") end
	lg:close()
	modm.setup({
		STATE_DIR = sdir,
		APPSTAT_FILE = sdir .. "/appstats.json",
		LOGIN_LOG = sdir .. "/login.log",
		HIST_FILE = sdir .. "/traffic_hist.json",
		HIST_TMP = stmp .. "/zora-traffic-hist.json",
		MINS_FILE = sdir .. "/traffic_mins.json",
		MINS_TMP = stmp .. "/zora-traffic-mins.json",
		LIVE_TMP = stmp .. "/zora-traffic-live.json",
		PRESENCE_FILE = sdir .. "/presence.json",
		PRESENCE_TMP = stmp .. "/zora-presence.json",
		DEVAPPS_FILE = sdir .. "/devapps.json",
		DEVAPPS_TMP = stmp .. "/zora-devapps.json",
		DESTS_TMP = stmp .. "/zora-app-dests.json",
		EVLOG_FILE = stmp .. "/zora-events.log",
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, d) return jsonm.save(p, d) end,
		ok = function(d) d = d or {}; d.success = true; return d end,
		err = function(m) return { success = false, error = m } end,
	})
	local bad_arr = modm.storagepolicyset("[1,2,3]")
	local bad_unk = modm.storagepolicyset('{"unknown_key":5}')
	local bad_nan = modm.storagepolicyset('{"traffic_1d_days":"abc"}')
	check("storagepolicyset rejects array, unknown field, and non-numeric value",
		bad_arr and bad_arr.success == false
		and bad_unk and bad_unk.success == false
		and bad_nan and bad_nan.success == false)

	local good_sp = modm.storagepolicyset('{"ledger_days":7,"app_days":3,"log_max_kb":64}')
	local st_after = jsonm.load(sdir .. "/appstats.json", function() return {} end)
	local pcnt, hcnt = 0, 0
	for _ in pairs(st_after.pdays or {}) do pcnt = pcnt + 1 end
	for _ in pairs(st_after.hist or {}) do hcnt = hcnt + 1 end
	local nfs2 = require "nixio.fs"
	local lsz_after = (nfs2.stat(sdir .. "/login.log", "size") or 999999)
	check("storagepolicyset immediately trims appstats pdays, hist, and oversized login.log",
		good_sp and good_sp.ok == true and pcnt == 7 and hcnt == 3 and lsz_after <= 64 * 1024)

	-- 20d. apps.appdel protects built-in apps, requires confirm=yes, cleans appstats, applist reports manual count
	local apdb = {
		apps = {
			{ id = 1, name = "BuiltInApp", class = "web", curated = true, sigs = { { host = "a.com" } } },
			{ id = 2, name = "CustomApp", class = "custom", sigs = { { host = "custom.test", manual = true } } },
		}
	}
	local ap_stat_f = vdir .. "/appstat_del.json"
	jsonm.save(ap_stat_f, { day = "2026-01-01", apps = { BuiltInApp = 100, CustomApp = 500 }, dev = { ["192.168.1.9"] = { CustomApp = 500 } }, hist = { ["2025-12-31"] = { apps = { CustomApp = 300 } } } })
	appsm.setup({
		load_apps = function() return apdb end,
		save_apps = function(d) apdb = d end,
		APPSTAT_FILE = ap_stat_f,
		PREFS_FILE = vdir .. "/ui_prefs.json",
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, d) return jsonm.save(p, d) end,
		ok = function(d) d = d or {}; d.success = true; return d end,
		err = function(m) return { success = false, error = m } end,
	})
	local al = appsm.applist()
	local cust_row = nil
	for _, r in ipairs(al.apps or {}) do if r.name == "CustomApp" then cust_row = r end end
	local del_noconf = appsm.appdel("2", "")
	local del_builtin = appsm.appdel("1", "yes")
	local del_ok = appsm.appdel("2", "yes")
	local st_clean = jsonm.load(ap_stat_f, function() return {} end)
	check("appdel enforces confirm=yes, blocks built-in app, deletes custom app & scrubs stats, applist counts manual",
		cust_row and cust_row.custom == true and cust_row.manual == 1
		and del_noconf and del_noconf.success == false
		and del_builtin and del_builtin.success == false
		and del_ok and del_ok.success == true and #apdb.apps == 1
		and st_clean.apps.CustomApp == nil and st_clean.dev["192.168.1.9"].CustomApp == nil
		and st_clean.hist["2025-12-31"].apps.CustomApp == nil)

	-- 20e. prefsset accepts wallpaper=custom & valid wallpaper_url, rejects unsafe URL
	local p_wpc = appsm.prefsset('{"wallpaper":"custom","wallpaper_url":"https://example.com/bg.jpg"}')
	local p_wpbad1 = appsm.prefsset('{"wallpaper_url":"javascript:alert(1)"}')
	local p_wpbad2 = appsm.prefsset('{"wallpaper_url":"https://example.com/a)b.jpg"}')
	check("prefsset validates wallpaper=custom and safe wallpaper_url",
		p_wpc and p_wpc.success == true and p_wpc.prefs.wallpaper == "custom" and p_wpc.prefs.wallpaper_url == "https://example.com/bg.jpg"
		and p_wpbad1 and p_wpbad1.success == false
		and p_wpbad2 and p_wpbad2.success == false)

	-- 20f. system.wallpaper_upload chunked JPEG upload, magic-byte check, and clear
	local cwp_img = vdir .. "/custom-wallpaper.jpg"
	local cwp_tmp = vdir .. "/custom-wallpaper.b64"
	sysm.setup({
		bing_img = vdir .. "/bing-daily.jpg",
		bing_meta = vdir .. "/bing.json",
		bing_cache = vdir .. "/zora-bing.json",
		custom_wp_img = cwp_img,
		custom_wp_tmp = cwp_tmp,
	})
	local fake_jpg_b64 = "/9j/" .. string.rep("AAAA", 40)
	local u_s = sysm.wallpaper_upload("start", fake_jpg_b64:sub(1, 60), 0)
	local u_c = sysm.wallpaper_upload("chunk", fake_jpg_b64:sub(61), 1)
	local u_ok = sysm.wallpaper_upload("commit", "", 2)
	local wg1 = sysm.wallpaper_get()
	local bad_s = sysm.wallpaper_upload("start", string.rep("AAAA", 40), 0)
	local bad_commit = sysm.wallpaper_upload("commit", "", 1)
	local u_clr = sysm.wallpaper_upload("clear", "", 0)
	local wg2 = sysm.wallpaper_get()
	check("wallpaper_upload supports chunked JPEG upload, rejects non-image magic, and clears cleanly",
		u_s and u_s.success == true and u_c and u_c.success == true
		and u_ok and u_ok.success == true and u_ok.custom_ready == true and u_ok.custom_size > 100
		and wg1 and wg1.custom_ready == true and wg1.custom_url:find("custom-wallpaper.jpg", 1, true) ~= nil
		and bad_s and bad_s.success == true and bad_commit and bad_commit.success == false
		and u_clr and u_clr.success == true and wg2 and wg2.custom_ready == false)
end)()

-- 22. Plug-and-play features.json + AdGuard DNS Protection (servers-file, snooze, AdBlock parser)
;(function()
	local f_fresh = tmpdir .. "/feat_fresh"
	local f_exist = tmpdir .. "/feat_exist"
	os.execute("mkdir -p " .. f_fresh .. " " .. f_exist)
	-- Simulate fresh-install default empty files created by install.sh/postinst
	jsonm.save(f_fresh .. "/blocked.json", {})
	jsonm.save(f_fresh .. "/blocked_ips.json", {})
	jsonm.save(f_fresh .. "/names.json", {})
	jsonm.save(f_exist .. "/apps.json", { seq = 0, apps = {} })

	local lf_fresh = jsonm.load_features(f_fresh)
	local lf_exist = jsonm.load_features(f_exist)
	check("features defaults to light mode on fresh install (even with postinst empty files) and full mode on existing upgrade",
		lf_fresh.profile == "light" and lf_fresh.adblock == false and lf_fresh.dns_learn == false
		and lf_fresh.implicit == true and lf_fresh.recommended_full == true
		and lf_exist.profile == "full" and lf_exist.adblock == true and lf_exist.dns_learn == true)

	local sf1 = jsonm.save_features(f_fresh, "full")
	local lf1 = jsonm.load_features(f_fresh)
	local sf2 = jsonm.save_features(f_fresh, { dns_learn = false })
	local lf2 = jsonm.load_features(f_fresh)
	check("save_features supports presets, partial overrides, and same-second cache invalidation",
		sf1 and lf1.profile == "full" and lf1.adblock == true
		and sf2 and lf2.profile == "custom" and lf2.adblock == true and lf2.dns_learn == false)

	-- AdGuard domains.lua: servers-file suffix blocking + allowlist override + snooze + instant restore
	local ddir = tmpdir .. "/adguard_dom"
	os.execute("mkdir -p " .. ddir)
	jsonm.save_features(ddir, "full")
	local dom_f = ddir .. "/domainblock.json"
	local hosts_f = ddir .. "/domainblock.hosts"
	local srv_f = ddir .. "/domainblock.servers"
	local fake_t = 1700000000
	local dm = require "zora.domains"
	dm.setup({
		STATE_DIR = ddir,
		domain_file = dom_f,
		hosts = hosts_f,
		servers_file = srv_f,
		live_hosts_dir = "",
		upstream = "127.0.0.1#5399",
		now_fn = function() return fake_t end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	jsonm.save(dom_f, {
		enabled = true,
		paused_until = 0,
		names = { ["ads.example.com"] = { since = fake_t, source = "feed", feed = "1" } },
		allow = {},
	})
	dm.allow_add("good.ads.example.com", "keep")
	dm.render_hosts()
	local f_s = io.open(srv_f, "r"); local s_txt = f_s and f_s:read("*a") or ""; if f_s then f_s:close() end
	check("domains render_hosts writes servers-file suffix rule and allowlist upstream override",
		s_txt:find("server=/ads.example.com/\n", 1, true) ~= nil
		and s_txt:find("server=/good.ads.example.com/127.0.0.1#5399\n", 1, true) ~= nil)

	-- Shadowed feed entry stays in d.names so allow_del restores immediately
	dm.allow_add("ads.example.com", "unblock")
	local lst_al = dm.list("")
	dm.allow_del("ads.example.com")
	dm.render_hosts()
	local f_s2 = io.open(srv_f, "r"); local s_txt2 = f_s2 and f_s2:read("*a") or ""; if f_s2 then f_s2:close() end
	check("allow_add shadows feed entry and allow_del restores blocking immediately",
		lst_al.count == 1 and lst_al.items[1].allowed == true
		and s_txt2:find("server=/ads.example.com/\n", 1, true) ~= nil)

	-- Snooze pause & auto-resume
	dm.pause(300)
	local f_sp = io.open(srv_f, "r"); local s_paused = f_sp and f_sp:read("*a") or ""; if f_sp then f_sp:close() end
	local r_early = dm.check_resume(fake_t + 100)
	local r_due = dm.check_resume(fake_t + 301)
	local f_sr = io.open(srv_f, "r"); local s_resumed = f_sr and f_sr:read("*a") or ""; if f_sr then f_sr:close() end
	check("domain pause writes empty servers-file and check_resume restores after expiry",
		s_paused:find("server=/", 1, true) == nil
		and r_early == false and r_due == true
		and s_resumed:find("server=/ads.example.com/\n", 1, true) ~= nil)

	-- Upgrade marker /domains.json and partial/malformed features.json must stay on Full base
	local f_dom_upg = tmpdir .. "/feat_dom_upg"
	os.execute("mkdir -p " .. f_dom_upg)
	jsonm.save(f_dom_upg .. "/domains.json", { enabled = true, names = {} })
	local lf_dom_upg = jsonm.load_features(f_dom_upg)
	local ff_part = io.open(f_dom_upg .. "/features.json", "w")
	if ff_part then ff_part:write('{"dns_learn":false}'); ff_part:close() end
	local lf_dom_part = jsonm.load_features(f_dom_upg)
	local ff_bad = io.open(f_dom_upg .. "/features.json", "w")
	if ff_bad then ff_bad:write('{corrupt'); ff_bad:close() end
	local lf_dom_bad = jsonm.load_features(f_dom_upg)
	check("features recognizes domains.json upgrade marker and preserves full base for partial/corrupt files",
		lf_dom_upg.profile == "full" and lf_dom_upg.adblock == true
		and lf_dom_part.adblock == true and lf_dom_part.feeds == true and lf_dom_part.dns_learn == false
		and lf_dom_bad.profile == "full" and lf_dom_bad.adblock == true)

	-- Empty upstream skips parent suffix with warning; resolv.conf.auto provides fallback upstream
	local ddir_nu = tmpdir .. "/adguard_noups"
	os.execute("mkdir -p " .. ddir_nu)
	jsonm.save_features(ddir_nu, "full")
	local dom_nu = ddir_nu .. "/domains.json"
	local srv_nu = ddir_nu .. "/domainblock.servers"
	local hcache_nu = ddir_nu .. "/hits_cache.json"
	local dm_nu = require "zora.domains"
	dm_nu.setup({
		STATE_DIR = ddir_nu,
		domain_file = dom_nu,
		hosts = ddir_nu .. "/domainblock.hosts",
		servers_file = srv_nu,
		hits_cache = hcache_nu,
		live_hosts_dir = "",
		upstream = "",
		now_fn = function() return fake_t end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	jsonm.save(dom_nu, {
		enabled = true, paused_until = 0,
		names = { ["ads.example.com"] = { since = fake_t, source = "manual" } },
		allow = { ["good.ads.example.com"] = { since = fake_t } },
	})
	dm_nu.render_hosts()
	local ag_nu = dm_nu.adguard_status()
	local f_snu = io.open(srv_nu, "r"); local s_nu = f_snu and f_snu:read("*a") or ""; if f_snu then f_snu:close() end
	check("adguard_status reports skipped_parent when upstream is empty and child is allowed",
		s_nu:find("server=/ads.example.com/", 1, true) == nil
		and ag_nu.skipped_parent == 1 and ag_nu.upstream_available == false)

	-- resolv.conf.auto fallback upstream resolution
	local rauto = ddir_nu .. "/resolv.conf.auto"
	local rf = io.open(rauto, "w"); if rf then rf:write("# auto\nnameserver 223.5.5.5\n"); rf:close() end
	local lsys_d = require "luci.sys"
	local orig_exec_d = lsys_d.exec
	local orig_call_d = lsys_d.call
	local orig_popen_d = io.popen
	lsys_d.exec = function(cmd)
		if cmd:find("serversfile", 1, true) then return "/etc/other/custom.servers\n" end
		return ""
	end
	lsys_d.call = function() return 0 end
	io.popen = function(cmd, mode)
		if type(cmd) == "string" and cmd:find("addnhosts", 1, true) then
			return { lines = function() return function() return nil end end, close = function() end }
		end
		return orig_popen_d(cmd, mode)
	end
	dm_nu.setup({
		STATE_DIR = ddir_nu,
		domain_file = dom_nu,
		hosts = ddir_nu .. "/domainblock.hosts",
		servers_file = srv_nu,
		hits_cache = hcache_nu,
		live_hosts_dir = "",
		resolv_files = { rauto },
		now_fn = function() return fake_t end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local topo_nu = dm_nu.dns_topology()
	local ch_e, conflict_e = dm_nu.ensure_entry()
	lsys_d.exec = orig_exec_d
	lsys_d.call = orig_call_d
	io.popen = orig_popen_d
	check("domains falls back to resolv.conf.auto upstream and reports serversfile conflict without overwriting",
		topo_nu.upstream == "223.5.5.5"
		and topo_nu.serversfile_conflict == "/etc/other/custom.servers"
		and conflict_e == "/etc/other/custom.servers")

	-- hits() gates on BOTH adblock and dns_radar features, and allow_del invalidates hits cache
	jsonm.save(hcache_nu, { ts = fake_t, count = 2, hits = { { domain = "ads.example.com", ip = "192.168.1.9" } } })
	jsonm.save_features(ddir_nu, { adblock = false, dns_radar = true })
	local h_off = dm_nu.hits(10)
	local ag_off = dm_nu.adguard_status()
	jsonm.save_features(ddir_nu, { adblock = true, dns_radar = false })
	local h_radar_off = dm_nu.hits(10)
	jsonm.save_features(ddir_nu, { adblock = true, dns_radar = true })
	dm_nu.allow_del("good.ads.example.com")
	local c_after_inv = nfs.stat(hcache_nu)
	check("domains.hits gates on adblock/dns_radar features and allow_del invalidates hits cache",
		h_off.feature_enabled == false and h_off.enabled == false and h_off.count == 0 and #h_off.hits == 0
		and h_radar_off.feature_enabled == false and h_radar_off.enabled == false and h_radar_off.count == 0
		and ag_off.feature_enabled == false and ag_off.active == false
		and c_after_inv == nil)

	-- with_lock and check_resume fail closed when lock acquisition fails
	local orig_lock = jsonm.lock
	jsonm.lock = function() return false end
	local ran_unlocked = false
	local lk_busy = dm_nu.with_lock(function() ran_unlocked = true; return "should-not-run" end)
	local cr_busy = dm_nu.check_resume(fake_t + 9999)
	jsonm.lock = orig_lock
	check("domains.with_lock and check_resume fail closed when lock is busy",
		ran_unlocked == false and type(lk_busy) == "table" and lk_busy.success == false and cr_busy == false)

	-- AdBlock parser & presets in feeds.lua (including hosts inline ## comment)
	local fm = require "zora.feeds"
	fm.setup({ is_domain_token = dm.is_token })
	local k1, d1 = fm.parse_adblock_line("||tracker.example.com^")
	local k2, d2 = fm.parse_adblock_line("@@||ok.tracker.example.com^")
	local k3, d3 = fm.parse_adblock_line("0.0.0.0 bad.hosts.example ## inline comment")
	local k4 = fm.parse_adblock_line("! AdBlock comment")
	local k5 = fm.parse_adblock_line("example.com##.ad-banner")
	local k6 = fm.parse_adblock_line("||cdn.example.com^$third-party,script")
	local k7 = fm.parse_adblock_line("0.0.0.0 example.com##.ad")
	check("feeds parse_adblock_line handles ||domain^, @@||allow^, hosts with ## comment, and skips cosmetic/$ rules",
		k1 == "block" and d1 == "tracker.example.com"
		and k2 == "allow" and d2 == "ok.tracker.example.com"
		and k3 == "block" and d3 == "bad.hosts.example"
		and k4 == "comment" and k5 == "skip" and k6 == "skip" and k7 == "skip"
		and type(fm.ADGUARD_PRESETS) == "table" and #fm.ADGUARD_PRESETS >= 3)

	-- feedlist counts domain entries + skipped, and feeddel cleans BOTH names and allow tagged with feed id
	local fdir = tmpdir .. "/adguard_feed_del"
	os.execute("mkdir -p " .. fdir)
	local f_feeds = fdir .. "/feeds.json"
	local f_doms = fdir .. "/domains.json"
	local applied_after_del = 0
	jsonm.save(f_feeds, {
		seq = 7,
		feeds = {
			{ id = 7, name = "AG Test", url = "https://example.com/list.txt", kind = "domain", enabled = true, interval = 86400, last_count = 1, last_skipped = 4, last_allow = 1 },
		},
	})
	jsonm.save(f_doms, {
		enabled = true,
		names = {
			["feedad.example.com"] = { since = 1, source = "feed", feed = "7" },
			["manual.example.com"] = { since = 1, source = "manual" },
		},
		allow = {
			["feedok.example.com"] = { since = 1, feed = "7" },
			["manualok.example.com"] = { since = 1 },
		},
	})
	fm.setup({
		FEEDS_FILE = f_feeds,
		IPSTATE_FILE = fdir .. "/ipstate.json",
		DOMAIN_FILE = f_doms,
		MAX_DOMAINS = 2,
		is_domain_token = dm.is_token,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		save_ipstate = function() end,
		load_domains = function() return jsonm.load(f_doms, function() return { names = {}, allow = {} } end) end,
		save_domains = function(v) return jsonm.save(f_doms, v) end,
		apply_domains = function() applied_after_del = applied_after_del + 1 end,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() end,
		load_state = function() return {} end,
		render_rules = function() end,
		reload_firewall = function() end,
		lock_acquire = function(p, t) return jsonm.lock(p, t) end,
		lock_release = function(lk) return jsonm.unlock(lk) end,
	})
	local fl = fm.feedlist()
	-- feeddel must propagate lock-busy error instead of silently returning success
	fm.setup({
		FEEDS_FILE = f_feeds,
		IPSTATE_FILE = fdir .. "/ipstate.json",
		DOMAIN_FILE = f_doms,
		MAX_DOMAINS = 2,
		is_domain_token = dm.is_token,
		with_domain_lock = function() return nil, "busy, retry" end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		save_ipstate = function() end,
		load_domains = function() return jsonm.load(f_doms, function() return { names = {}, allow = {} } end) end,
		save_domains = function(v) return jsonm.save(f_doms, v) end,
		apply_domains = function() applied_after_del = applied_after_del + 1 end,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() end,
		load_state = function() return {} end,
		render_rules = function() end,
		reload_firewall = function() end,
		lock_acquire = function(p, t) return jsonm.lock(p, t) end,
		lock_release = function(lk) return jsonm.unlock(lk) end,
	})
	local del_busy = fm.feeddel(7)
	check("feeds.feeddel returns error instead of ok when domain lock is busy",
		del_busy and del_busy.success == false and del_busy.error == "busy, retry")
	-- Restore feed entry and test real feeddel removing ONLY allow entry still triggers apply_domains
	jsonm.save(f_feeds, {
		seq = 7,
		feeds = {
			{ id = 7, name = "AG Test", url = "https://example.com/list.txt", kind = "domain", enabled = true, interval = 86400, last_count = 1, last_skipped = 4, last_allow = 1 },
		},
	})
	fm.setup({
		FEEDS_FILE = f_feeds,
		IPSTATE_FILE = fdir .. "/ipstate.json",
		DOMAIN_FILE = f_doms,
		MAX_DOMAINS = 2,
		is_domain_token = dm.is_token,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		save_ipstate = function() end,
		load_domains = function() return jsonm.load(f_doms, function() return { names = {}, allow = {} } end) end,
		save_domains = function(v) return jsonm.save(f_doms, v) end,
		apply_domains = function() applied_after_del = applied_after_del + 1 end,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() end,
		load_state = function() return {} end,
		render_rules = function() end,
		reload_firewall = function() end,
		lock_acquire = function(p, t) return jsonm.lock(p, t) end,
		lock_release = function(lk) return jsonm.unlock(lk) end,
	})
	local fd_only_allow = jsonm.load(f_doms, function() return { names = {}, allow = {} } end)
	fd_only_allow.names["feedad.example.com"] = nil
	jsonm.save(f_doms, fd_only_allow)
	fm.feeddel(7)
	local fd_after = jsonm.load(f_doms, function() return { names = {}, allow = {} } end)
	check("feeds feedlist counts domain/skipped and feeddel removes feed allow entries and applies",
		fl.feeds and fl.feeds[1] and fl.feeds[1].imported == 1 and fl.feeds[1].skipped == 4 and fl.feeds[1].allow_count == 1
		and fd_after.allow["feedok.example.com"] == nil
		and fd_after.allow["manualok.example.com"] ~= nil
		and fd_after.names["manual.example.com"] ~= nil
		and applied_after_del == 1)

	-- modules feature gates: dns_learn capability, dnsradar, and featuresset stop_dnslearn callback
	local mdir = tmpdir .. "/feat_mod_gate"
	os.execute("mkdir -p " .. mdir)
	jsonm.save_features(mdir, { dns_learn = false, dns_radar = false, adblock = true })
	local stopped_dl = 0
	local modg = require "zora.modules"
	modg.setup({
		STATE_DIR = mdir,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		domain_hits = function() error("should not query domain_hits when dns_radar is disabled") end,
		stop_dnslearn = function() stopped_dl = stopped_dl + 1 end,
		read_all = deps.read_all,
		trim = deps.trim,
		shq = jsonm.shq,
		proxy = { detect = function() return { engine = "none", label = "None" } end },
		ok = function(t) t = t or {}; t.success = true; return t end,
		err = function(m) return { success = false, error = m } end,
	})
	local caps_g = modg.capabilities(true)
	local dr_g = modg.dnsradar()
	jsonm.save_features(mdir, { dns_learn = true })
	modg.featuresset({ dns_learn = false })
	check("modules gates dns_learn/dns_radar and stops dnslearn on disable",
		caps_g.dns_learn == false
		and dr_g.feature_enabled == false and dr_g.hit_count == 0
		and stopped_dl == 1)

	-- Persistent DNS hit history: rule attribution, cursor dedup, time granularity, storage policy & cleanup
	local pdir = tmpdir .. "/dnshits_persist"
	os.execute("mkdir -p " .. pdir)
	jsonm.save_features(pdir, "full")
	jsonm.save_storage_policy(pdir, { dnshits_days = 7 })
	local p_dom = pdir .. "/domains.json"
	local p_feeds = pdir .. "/feeds.json"
	local p_hits = pdir .. "/dnshits.json"
	local p_hits_tmp = pdir .. "/dnshits_tmp.json"
	local p_cur = pdir .. "/cursor.json"
	local p_cache = pdir .. "/cache.json"
	local p_now = 1798258800 -- 2026-12-26 04:20:00 UTC (exact hour boundary math)
	jsonm.save(p_feeds, { seq = 3, feeds = { { id = 3, name = "Anti-AD (CN)", kind = "domain" } } })
	jsonm.save(p_dom, {
		enabled = true, paused_until = 0,
		names = {
			["ads.example.com"] = { since = 1, source = "feed", feed = "3", note = "feed: Anti-AD (CN)" },
			["bad.manual.org"] = { since = 1, source = "manual", note = "telemetry" },
		},
		allow = { ["ok.ads.example.com"] = { since = 1 } },
	})
	-- Pre-seed an expired 10-day-old bucket and a 2-day-old bucket
	jsonm.save(p_hits, {
		updated_at = p_now,
		hours = {
			[tostring(math.floor((p_now - 10 * 86400) / 3600))] = { total = 5, d = { ["old.example.com"] = 5 }, c = { ["192.168.1.2"] = 5 } },
			[tostring(math.floor((p_now - 2 * 86400) / 3600))] = { total = 9, d = { ["ads.example.com"] = 9 }, c = { ["192.168.1.5"] = 9 } },
		},
		recent = {},
	})
	local log_lines = {
		os.date("%a %b %d %H:%M:%S %Y", p_now - 120) .. " daemon.info dnsmasq[1]: 100 192.168.1.10/1111 query[A] sub.ads.example.com from 192.168.1.10",
		os.date("%a %b %d %H:%M:%S %Y", p_now - 115) .. " daemon.info dnsmasq[1]: 101 192.168.1.10/1112 query[A] ok.ads.example.com from 192.168.1.10",
		os.date("%a %b %d %H:%M:%S %Y", p_now - 60)  .. " daemon.info dnsmasq[1]: 102 192.168.1.11/2222 query[A] bad.manual.org from 192.168.1.11",
	}
	local orig_exec_h = require("luci.sys").exec
	require("luci.sys").exec = function(cmd)
		if type(cmd) == "string" and cmd:find("logqueries", 1, true) then return "1\n" end
		return orig_exec_h(cmd)
	end
	local dm_p = require "zora.domains"
	dm_p.setup({
		STATE_DIR = pdir,
		domain_file = p_dom,
		feeds_file = p_feeds,
		dnshits_file = p_hits,
		dnshits_tmp_file = p_hits_tmp,
		dnshits_cursor = p_cur,
		hits_cache = p_cache,
		hosts = pdir .. "/domainblock.hosts",
		servers_file = pdir .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = true,
		upstream = "1.1.1.1",
		now_fn = function() return p_now end,
		fetch_dns_log_lines = function() return log_lines end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local added1 = dm_p.collect_hits(p_now)
	local added2 = dm_p.collect_hits(p_now) -- cursor dedup must skip duplicates
	local old_hr_key = tostring(math.floor((p_now - 10 * 86400) / 3600))
	local st_tmp_before_flush = jsonm.load(p_hits_tmp, function() return {} end)
	local st_flash_before_flush = jsonm.load(p_hits, function() return {} end)
	local fl_p = dm_p.flush_hits(p_now, false)
	local h_24 = dm_p.hits(20, "24h")
	local h_7d = dm_p.hits(20, "7d")
	local h_1h = dm_p.hits(20, "1h")
	local st_p = jsonm.load(p_hits, function() return {} end)
	local feed_hit, man_hit = nil, nil
	for _, it in ipairs(h_24.hits or {}) do
		if it.domain == "sub.ads.example.com" then feed_hit = it end
		if it.domain == "bad.manual.org" then man_hit = it end
	end
	local mod_p = require "zora.modules"
	mod_p.setup({
		STATE_DIR = pdir,
		DNSHITS_FILE = p_hits,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		dnshits_clear = function() return dm_p.clear_hits() end,
		dnshits_apply_policy = function() return dm_p.apply_storage_policy() end,
		ok = function(t) t = t or {}; t.success = true; return t end,
		err = function(m) return { success = false, error = m } end,
	})
	local ss_p = mod_p.storagestatus()
	local has_dnshits_row = false
	for _, row in ipairs(ss_p.items or {}) do
		if row.id == "dnshits" and row.bytes > 0 then has_dnshits_row = true end
	end
	local sc_p = mod_p.storageclean("dnshits", "yes")
	require("luci.sys").exec = orig_exec_h
	check("domains persistent dnshits writes tmpfs first, flushes to flash, attributes feed/manual/suffix, dedups cursor & prunes by storage_policy",
		added1 == 2 and added2 == 0
		and st_tmp_before_flush.dirty == true and st_tmp_before_flush.hours[old_hr_key] == nil
		and st_flash_before_flush.hours[old_hr_key] ~= nil
		and fl_p.ok == true and fl_p.flushed == true
		and st_p.hours[old_hr_key] == nil and st_p.dirty == false
		and feed_hit ~= nil and feed_hit.source == "feed" and feed_hit.blocked_by == "Anti-AD (CN)" and feed_hit.rule == "ads.example.com" and feed_hit.mode == "suffix"
		and man_hit ~= nil and man_hit.source == "manual" and man_hit.blocked_by == "manual: telemetry"
		and h_24.count == 2 and h_7d.count == 11 and #h_1h.series == 12 and #h_24.series == 24 and #h_7d.series == 14
		and h_24.retention_days == 7
		and has_dnshits_row == true and sc_p.success == true and nfs.stat(p_hits) == nil and nfs.stat(p_hits_tmp) == nil)

	-- Verify new RPCs in zora.core list
	local p_l4 = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	local l4 = p_l4 and p_l4:read("*a") or ""; if p_l4 then p_l4:close() end
	local t4 = jsonc.parse(l4)
	check("zora.core list registers domainpause, adguardstatus, feedpresets, featuresget, featuresset",
		type(t4) == "table"
		and type(t4.domainpause) == "table"
		and type(t4.adguardstatus) == "table"
		and type(t4.feedpresets) == "table"
		and type(t4.featuresget) == "table"
		and type(t4.featuresset) == "table")
end)()

-- ---------- 21. Game QoS AND/OR modes, boolean expression compiler & dry_run ----------
;(function()
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local p_start = core_src:find("IDX.normalize_game_mode = function(", 1, true)
	local p_end = core_src:find("\n-- ---- 流量标记诊断", p_start or 1, true)
	local m_start = core_src:find("local function load_gameqos()", 1, true)
	local m_end = core_src:find("\nfunction render_qos_rules()", m_start or 1, true)
	check("zora.core Game QoS blocks located for harness",
		p_start ~= nil and p_end ~= nil and p_end > p_start
		and m_start ~= nil and m_end ~= nil and m_end > m_start)
	if not (p_start and p_end and m_start and m_end) then return end

	local gdir = tmpdir .. "/gameqos"
	os.execute("mkdir -p " .. gdir .. " 2>/dev/null")
	local gqos_file = gdir .. "/gameqos.json"

	local harness_src = [[
		local deps_arg = ...
		local IDX = {}
		local methods = {}
		local STATE_DIR = deps_arg.STATE_DIR
		local GAME_DSCP = "ef"
		local TAG_DSCP = { realtime = "ef", video = "cs4", normal = "cs0", background = "af11", bulk = "cs1" }
		local TIER_ORDER = { "realtime", "video", "normal", "background", "bulk" }
		local TIER_FOR_GROUP = {}
		local load_json_map = deps_arg.load_json_map
		local save_json_map = deps_arg.save_json_map
		local load_apps = deps_arg.load_apps
		local load_qos = deps_arg.load_qos
		local load_appips = deps_arg.load_appips
		local honk_group_targets = function() return {} end
		local normalize_ip = deps_arg.normalize_ip
		local is_trusted_proxy = function() return false end
		local set_name_for = function(a) return "app_" .. tostring(a) end
		local apply_qos = deps_arg.apply_qos
		local shq = deps_arg.shq
		local sys = deps_arg.sys
		local nixio = { getpid = function() return 4242 end }
		local ok = deps_arg.ok
		local err = deps_arg.err
	]] .. core_src:sub(p_start, p_end) .. "\n" .. core_src:sub(m_start, m_end)
	   .. "\nreturn { IDX = IDX, methods = methods, render_game_qos = render_game_qos }\n"

	local loader, lerr = loadstring(harness_src, "zora_gameqos_harness")
	check("zora.core Game QoS harness compiles cleanly under Lua 5.1", loader ~= nil and lerr == nil)
	if not loader then return end

	local mock_apps = {
		apps = {
			{
				id = 1, name = "TestGame", class = "game",
				sigs = {
					{ proto = "udp", dport = "3074" },
					{ proto = "tcp", dport = "9001" },
					{ proto = "tcp", dport = "443" }, -- generic, must be ignored
				},
			},
		},
	}
	local apply_calls = 0
	local nft_exec_res = "\n__RC__=0"
	local env = loader({
		STATE_DIR = gdir,
		load_json_map = jsonm.load,
		save_json_map = jsonm.save,
		load_apps = function() return mock_apps end,
		load_qos = function() return { seq = 0, rules = {} } end,
		load_appips = function() return {} end,
		normalize_ip = netm.normalize_ip,
		apply_qos = function() apply_calls = apply_calls + 1; return true end,
		shq = jsonm.shq,
		sys = {
			exec = function(cmd)
				if cmd:find("nft -c -f", 1, true) then return nft_exec_res end
				return ""
			end,
		},
		ok = deps.ok,
		err = deps.err,
	})

	-- 21a. mode="and" with max_len=300 & "!443, !53" -> single atomic rule
	local _, rules_and = env.render_game_qos({}, {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443, !53" } },
	})
	check("mode=and with max_len=300 & '!443, !53' emits single atomic rule",
		#rules_and == 1
		and rules_and[1] == 'ip saddr 192.168.1.250 meta l4proto udp meta length < 300 udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-and:192.168.1.250"')

	-- 21b. mode="or" and legacy mode="both" emit separate length + port rules
	local _, rules_or = env.render_game_qos({}, {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "or", max_len = 512, extra_ports = "!443, !53" } },
	})
	local _, rules_both = env.render_game_qos({}, {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "both", max_len = 512, extra_ports = "!443, !53" } },
	})
	local or_joined = table.concat(rules_or, "\n")
	check("mode=or and legacy mode=both produce identical separate length + port rules",
		#rules_or == #rules_both and #rules_or == 4
		and or_joined == table.concat(rules_both, "\n")
		and or_joined:find('meta l4proto udp meta length < 512 ip dscp set ef counter comment "game:udp:192.168.1.250"', 1, true) ~= nil
		and or_joined:find('meta l4proto udp udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-except:192.168.1.250"', 1, true) ~= nil
		and or_joined:find('meta l4proto udp udp dport 3074 ip dscp set ef counter comment "game:udp-ports:192.168.1.250"', 1, true) ~= nil
		and or_joined:find('meta l4proto tcp tcp dport 9001 ip dscp set ef counter comment "game:tcp:192.168.1.250"', 1, true) ~= nil)

	-- 21c. mode="small" does NOT emit game:tcp:<ip> even when apps.json has game TCP sig
	local _, rules_small = env.render_game_qos({}, {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "small", max_len = 400, extra_ports = "3074 | tcp:7000-7100" } },
	})
	local small_joined = table.concat(rules_small, "\n")
	check("mode=small emits ONLY UDP meta length rule and never game:tcp",
		#rules_small == 1
		and small_joined:find('meta l4proto udp meta length < 400 ip dscp set ef counter comment "game:udp:192.168.1.250"', 1, true) ~= nil
		and small_joined:find("game:tcp:", 1, true) == nil)

	-- 21d. Compound expression & keyword forms (AND/OR) + tighter len bound + legacy array
	local p_comp, e_comp = env.IDX.parse_game_expr("len<300 & !443, !53 | 3074, 27015-27030 | tcp:7000-7100")
	check("parse_game_expr compiles compound 3-branch expression accurately",
		p_comp ~= nil and e_comp == nil and #p_comp.branches == 3
		and p_comp.branches[1].proto == "udp" and p_comp.branches[1].len_op == "<" and p_comp.branches[1].len_val == 300
		and table.concat(p_comp.branches[1].neg, ",") == "53,443"
		and p_comp.branches[2].proto == "udp" and table.concat(p_comp.branches[2].pos, ",") == "3074,27015-27030"
		and p_comp.branches[3].proto == "tcp" and table.concat(p_comp.branches[3].pos, ",") == "7000-7100")

	local p_kw, e_kw = env.IDX.parse_game_expr("len<=512 AND !443 OR tcp:7000-7100")
	check("parse_game_expr compiles keyword AND/OR expression",
		p_kw ~= nil and e_kw == nil and #p_kw.branches == 2
		and p_kw.branches[1].proto == "udp" and p_kw.branches[1].len_op == "<=" and p_kw.branches[1].len_val == 512
		and table.concat(p_kw.branches[1].neg, ",") == "443"
		and p_kw.branches[2].proto == "tcp" and table.concat(p_kw.branches[2].pos, ",") == "7000-7100")

	local p_tight = env.IDX.parse_game_expr("len<=500 & len<300 & !443")
	local p_arr = env.IDX.parse_game_expr({ "27015-27030", "3074" })
	check("parse_game_expr keeps tighter len bound and supports legacy array input",
		p_tight and p_tight.branches[1].len_op == "<" and p_tight.branches[1].len_val == 300
		and p_arr and #p_arr.branches == 1 and table.concat(p_arr.branches[1].pos, ",") == "3074,27015-27030")

	-- Render compound expression under mode="ports"
	local _, rules_ports = env.render_game_qos({}, {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "ports", max_len = 512,
			extra_ports = "len<300 & !443, !53 | 3074, 27015-27030 | tcp:7000-7100" } },
	})
	local pj = table.concat(rules_ports, "\n")
	check("mode=ports renders all 3 compound branches without standalone meta length rule",
		pj:find('meta l4proto udp meta length < 300 udp dport != { 53, 443 }', 1, true) ~= nil
		and pj:find('meta l4proto udp udp dport { 3074, 27015-27030 }', 1, true) ~= nil
		and pj:find('meta l4proto tcp tcp dport 7000-7100', 1, true) ~= nil
		and pj:find('meta length < 512', 1, true) == nil)

	-- 21e. Validation rejects invalid expressions & modes
	local bad_eq, err_eq = env.IDX.parse_game_expr("=443")
	local bad_mix, err_mix = env.IDX.parse_game_expr("tcp:443 & udp:3074")
	local bad_hi, err_hi = env.IDX.parse_game_expr("99999")
	local bad_len, err_len = env.IDX.parse_game_expr("len<10")
	local bad_or, err_or = env.IDX.parse_game_expr("3074 |")
	local bad_and, err_and = env.IDX.parse_game_expr("3074 &")
	check("parse_game_expr rejects =443, tcp&udp mix, 99999, len<10, trailing | and &",
		bad_eq == nil and type(err_eq) == "string"
		and bad_mix == nil and tostring(err_mix):find("cannot mix tcp and udp", 1, true) ~= nil
		and bad_hi == nil and type(err_hi) == "string"
		and bad_len == nil and tostring(err_len):find("invalid length", 1, true) ~= nil
		and bad_or == nil and tostring(err_or):find("empty OR branch", 1, true) ~= nil
		and bad_and == nil and tostring(err_and):find("empty AND clause", 1, true) ~= nil)

	local bad_mode = env.methods.gameqosset(true, { { ip = "192.168.1.250", mode = "xor", max_len = 300 } }, nil, nil, "1")
	check("gameqosset rejects invalid mode", bad_mode and bad_mode.success == false and tostring(bad_mode.error):find("invalid mode", 1, true) ~= nil)

	-- 21f. gameqosset dry_run="1" returns game_rules & nft_valid without overwriting gameqos.json
	jsonm.save(gqos_file, { enabled = false, devices = { { ip = "192.168.1.10", mode = "small", max_len = 200, extra_ports = "" } }, extra_ports = {}, interval = 10 })
	local before_raw = deps.read_all(gqos_file)
	local dry_ok = env.methods.gameqosset(true, {
		{ ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443, !53" },
	}, nil, 15, "1")
	local after_raw = deps.read_all(gqos_file)
	check("gameqosset dry_run=1 returns game_rules and nft_valid=true without modifying gameqos.json or calling apply_qos",
		dry_ok and dry_ok.success == true and dry_ok.dry_run == true
		and dry_ok.nft_valid == true and dry_ok.nft_error == ""
		and type(dry_ok.game_rules) == "table" and #dry_ok.game_rules == 1
		and dry_ok.game_rules[1] == 'ip saddr 192.168.1.250 meta l4proto udp meta length < 300 udp dport != { 53, 443 } ip dscp set ef counter comment "game:udp-and:192.168.1.250"'
		and type(dry_ok.devices) == "table" and dry_ok.devices[1].mode == "and" and dry_ok.devices[1].extra_ports == "!53, !443"
		and before_raw == after_raw and apply_calls == 0)

	nft_exec_res = "Error: syntax error near unexpected token\n__RC__=1"
	local dry_fail = env.methods.gameqosset(true, {
		{ ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" },
	}, nil, nil, true)
	check("gameqosset dry_run captures nft -c failure in nft_valid=false and nft_error",
		dry_fail and dry_fail.success == true and dry_fail.dry_run == true
		and dry_fail.nft_valid == false and dry_fail.nft_error:find("syntax error", 1, true) ~= nil)

	-- 21g. Verify zora.core list exposes dry_run on gameqosset
	local list_out = ""
	local p_list = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	if p_list then list_out = p_list:read("*a") or ""; p_list:close() end
	local list_tbl = jsonc.parse(list_out)
	check("zora.core list registers dry_run parameter on gameqosset",
		type(list_tbl) == "table" and type(list_tbl.gameqosset) == "table" and list_tbl.gameqosset.dry_run == "")
end)()

-- ---------- 22. AppID 4-layer suffix priority, excluded tombstones, sigrestore & greatfire cleanup ----------
;(function()
	local appsm = require "zora.apps"
	local feedm = require "zora.feeds"
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""

	-- 22a. Strict 4-layer suffix matching (IDX.build + IDX.suffix_match + classify_flow)
	local s_pos = core_src:find("local function port_in(", 1, true)
	local e_pos = core_src:find("local function lan_prefix(", 1, true)
	local chunk = [[
		local netm = require "zora.net"
		local cidr_match = netm.cidr_match
		local APPIPS_FILE = ""
		local function load_json_map(_, def) return def() end
		local IDX = {}
	]] .. core_src:sub(s_pos, e_pos - 1) .. "\nreturn IDX, classify_flow\n"
	local loader, lerr = loadstring(chunk, "zora_4layer_harness")
	check("4-layer suffix harness compiles cleanly", loader ~= nil and lerr == nil)
	if loader then
		local IDX_4, classify_4 = loader()

		-- Layer 0 (manual=true) beats Layer 1 (curated), Layer 2 (feed), Layer 3 (generic) even with shorter parent domain
		local db_man = {
			seq = 4,
			apps = {
				{
					id = 1, name = "ManualOverride", class = "other", feed = "16", generic = true,
					sigs = { { proto = "", dport = "", host = "claude.ai", dict = "", manual = true } },
				},
				{
					id = 2, name = "CuratedClaude", class = "ai", curated = true, generic = false,
					sigs = { { proto = "", dport = "", host = "downloads.claude.ai", dict = "" } },
				},
				{
					id = 3, name = "FeedClaude", class = "other", feed = "16", generic = false,
					sigs = { { proto = "tcp", dport = "", host = "downloads.claude.ai", dict = "" } },
				},
				{
					id = 4, name = "GenericUmbrella", class = "other", feed = "16", generic = true,
					sigs = { { proto = "tcp", dport = "", host = "downloads.claude.ai", dict = "" } },
				},
			},
		}
		local built_man = IDX_4.build(db_man)
		local sm_man = IDX_4.suffix_match(built_man, "downloads.claude.ai")
		local cf_man, conf_man = classify_4(db_man, "tcp", 443, "1.2.3.4", "downloads.claude.ai")
		check("Layer 0 manual rule (claude.ai) beats Layer 1/2/3 longer exact subdomain (downloads.claude.ai)",
			sm_man ~= nil and sm_man.name == "ManualOverride"
			and cf_man ~= nil and cf_man.name == "ManualOverride" and conf_man == "high")

		-- Layer 1 (curated Claude with claude.ai) beats Layer 2/3 longer subdomain (downloads.claude.ai)
		local db_cur = {
			seq = 3,
			apps = {
				{
					id = 1, name = "Claude", class = "ai", curated = true, generic = false,
					sigs = { { proto = "", dport = "", host = "claude.ai", dict = "" } },
				},
				{
					id = 2, name = "FeedSub", class = "other", feed = "16", generic = false,
					sigs = { { proto = "tcp", dport = "", host = "api.claude.ai", dict = "" } },
				},
				{
					id = 3, name = "GenericFeed", class = "other", feed = "16", generic = true,
					sigs = { { proto = "tcp", dport = "", host = "downloads.claude.ai", dict = "" } },
				},
			},
		}
		local built_cur = IDX_4.build(db_cur)
		local sm_cur1 = IDX_4.suffix_match(built_cur, "downloads.claude.ai")
		local sm_cur2 = IDX_4.suffix_match(built_cur, "api.claude.ai")
		local cf_cur1 = classify_4(db_cur, "tcp", 443, "1.2.3.4", "downloads.claude.ai")
		check("Layer 1 curated (claude.ai) beats Layer 2/3 feed longer subdomains (downloads/api.claude.ai)",
			sm_cur1 ~= nil and sm_cur1.name == "Claude"
			and sm_cur2 ~= nil and sm_cur2.name == "Claude"
			and cf_cur1 ~= nil and cf_cur1.name == "Claude")

		-- Same-layer longest-suffix wins (curated Gemini vs curated GoogleApis)
		local db_same = {
			seq = 2,
			apps = {
				{
					id = 1, name = "GoogleApis", class = "cloud", curated = true, generic = false,
					sigs = { { proto = "", dport = "", host = "googleapis.com", dict = "" } },
				},
				{
					id = 2, name = "Gemini", class = "ai", curated = true, generic = false,
					sigs = { { proto = "", dport = "", host = "generativelanguage.googleapis.com", dict = "" } },
				},
			},
		}
		local cf_gem = classify_4(db_same, "tcp", 443, "1.2.3.4", "v1beta.generativelanguage.googleapis.com")
		local cf_gap = classify_4(db_same, "tcp", 443, "1.2.3.4", "storage.googleapis.com")
		check("Same-layer longest-suffix wins (Gemini generativelanguage.googleapis.com over googleapis.com)",
			cf_gem ~= nil and cf_gem.name == "Gemini"
			and cf_gap ~= nil and cf_gap.name == "GoogleApis")

		-- label_manual strictly beats non-manual label
		local db_lbl = {
			seq = 2,
			apps = {
				{
					id = 1, name = "CuratedLabel", class = "other", curated = true, generic = false,
					sigs = { { proto = "", dport = "", host = "mycorp", dict = "" } },
				},
				{
					id = 2, name = "ManualLabel", class = "other", feed = "16", generic = true,
					sigs = { { proto = "", dport = "", host = "mycorp", dict = "", manual = true } },
				},
			},
		}
		local cf_lbl = classify_4(db_lbl, "tcp", 443, "1.2.3.4", "portal.mycorp.example")
		check("label_manual strictly beats non-manual label",
			cf_lbl ~= nil and cf_lbl.name == "ManualLabel")
	end

	-- 22b. Persistent excluded tombstones, sigdel / sigadd / sigrestore & greatfire-* pruning
	local ex_dir = tmpdir .. "/appid_excl"
	os.execute("mkdir -p " .. ex_dir .. " 2>/dev/null")
	local ex_db = {
		seq = 3,
		apps = {
			{
				id = 1, name = "CUSTOMFEED", class = "other", feed = "16", generic = false,
				sigs = {
					{ proto = "tcp", dport = "", host = "drop.feed.example", dict = "" },
					{ proto = "tcp", dport = "", host = "keep.feed.example", dict = "" },
				},
			},
			{
				id = 2, name = "GREATFIRE-ANALYZER", class = "other", feed = "16", generic = false,
				sigs = {
					{ proto = "tcp", dport = "", host = "one.one.one.one", dict = "" },
					{ proto = "tcp", dport = "", host = "downloads.claude.ai", dict = "" },
				},
			},
			{
				id = 3, name = "GREATFIRE-MANUAL", class = "other", feed = "16", generic = false,
				sigs = {
					{ proto = "tcp", dport = "", host = "custom.gf.example", dict = "", manual = true },
				},
			},
		},
	}
	local ex_inv = 0
	appsm.setup({
		APPSTAT_FILE = ex_dir .. "/appstats.json",
		APPIPS_FILE = ex_dir .. "/appips.json",
		PREFS_FILE = ex_dir .. "/prefs.json",
		QOS_FILE = ex_dir .. "/qos.json",
		QOS_LEVELS = deps.QOS_LEVELS,
		load_apps = function() return ex_db end,
		save_apps = function(d) ex_db = d; return true end,
		load_appips = deps.load_appips,
		load_qos = deps.load_qos,
		apply_qos = deps.apply_qos,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		normalize_ip = netm.normalize_ip,
		is_private_ip = netm.is_private_ip,
		learn_app_ip = function() end,
		invalidate_idx = function() ex_inv = ex_inv + 1 end,
		trim = deps.trim,
		sig_usable = deps.sig_usable,
		ok = deps.ok,
		err = deps.err,
	})
	feedm.setup({
		load_apps = function() return ex_db end,
		save_apps = function(d) ex_db = d; return true end,
	})

	check("feeds.is_routing_geosite matches greatfire-analyzer and greatfire*",
		feedm.is_routing_geosite("greatfire-analyzer") == true
		and feedm.is_routing_geosite("greatfire") == true
		and feedm.is_routing_geosite("greatfire-test") == true)

	appsm.seed_presets(ex_db, false)
	local function find_app(name)
		for _, a in ipairs(ex_db.apps or {}) do
			if a.name == name then return a end
		end
		return nil
	end
	local function find_sig_idx(app, host)
		for i, sg in ipairs((app and app.sigs) or {}) do
			if sg.host == host then return i end
		end
		return nil
	end
	local function has_excl(app, key)
		for _, ek in ipairs((app and app.excluded) or {}) do
			if ek == key then return true end
		end
		return false
	end

	check("seed_presets prunes feed-owned non-curated GREATFIRE-ANALYZER (0 manual rules) while keeping manual twin",
		find_app("GREATFIRE-ANALYZER") == nil
		and find_app("GREATFIRE-MANUAL") ~= nil
		and find_app("Cloudflare") ~= nil
		and find_sig_idx(find_app("Cloudflare"), "one.one.one.one") ~= nil)

	-- sigdel on curated non-manual rule records excluded tombstone; seed_presets does not resurrect it
	local cf_app = find_app("Cloudflare")
	local idx_1111 = find_sig_idx(cf_app, "one.one.one.one")
	local del_cf = appsm.sigdel("Cloudflare", idx_1111)
	appsm.seed_presets(ex_db, false)
	local cf_after_seed = find_app("Cloudflare")
	local sl_cf = appsm.siglist("Cloudflare")
	check("sigdel on curated non-manual rule records excluded tombstone and survives seed_presets",
		del_cf and del_cf.success == true and del_cf.excluded_count == 1
		and has_excl(cf_after_seed, "one.one.one.one") == true
		and find_sig_idx(cf_after_seed, "one.one.one.one") == nil
		and sl_cf and type(sl_cf.excluded) == "table" and sl_cf.excluded[1] == "one.one.one.one")

	-- sigdel on feed non-manual rule records excluded tombstone; merge_geosite does not resurrect it
	local feed_app = find_app("CUSTOMFEED")
	local idx_drop = find_sig_idx(feed_app, "drop.feed.example")
	local del_feed = appsm.sigdel("CUSTOMFEED", idx_drop)
	feedm.merge_geosite({ id = 16, cls = "other" }, {
		["CUSTOMFEED"] = { "drop.feed.example", "keep.feed.example", "added.feed.example" },
	})
	local feed_after = find_app("CUSTOMFEED")
	check("sigdel on feed non-manual rule records excluded tombstone and survives merge_geosite",
		del_feed and del_feed.success == true and del_feed.excluded_count == 1
		and has_excl(feed_after, "drop.feed.example") == true
		and find_sig_idx(feed_after, "drop.feed.example") == nil
		and find_sig_idx(feed_after, "keep.feed.example") ~= nil
		and find_sig_idx(feed_after, "added.feed.example") ~= nil)

	-- sigdel on manual=true rule does NOT add to excluded
	local add_man = appsm.sigadd("Cloudflare", "", "", "manual-temp.cloudflare.test", "")
	local idx_man = find_sig_idx(find_app("Cloudflare"), "manual-temp.cloudflare.test")
	local del_man = appsm.sigdel("Cloudflare", idx_man)
	check("sigdel on manual=true rule does NOT add tombstone to excluded",
		add_man and add_man.success == true
		and del_man and del_man.success == true
		and has_excl(find_app("Cloudflare"), "manual-temp.cloudflare.test") == false
		and has_excl(find_app("Cloudflare"), "one.one.one.one") == true)

	-- sigadd of a previously excluded rule clears it from excluded
	local readd_1111 = appsm.sigadd("Cloudflare", "", "", "one.one.one.one", "")
	check("sigadd of previously excluded rule clears tombstone from excluded",
		readd_1111 and readd_1111.success == true
		and has_excl(find_app("Cloudflare"), "one.one.one.one") == false
		and find_sig_idx(find_app("Cloudflare"), "one.one.one.one") ~= nil)

	-- sigrestore(name) clears excluded and restores built-in preset rules immediately
	local idx_wk = find_sig_idx(find_app("Cloudflare"), "workers.dev")
	appsm.sigdel("Cloudflare", idx_wk)
	local pre_restore_missing = (find_sig_idx(find_app("Cloudflare"), "workers.dev") == nil)
		and has_excl(find_app("Cloudflare"), "workers.dev")
	local rest_res = appsm.sigrestore("Cloudflare")
	check("sigrestore clears excluded tombstones and restores built-in preset rules immediately",
		pre_restore_missing == true
		and rest_res and rest_res.success == true and rest_res.ok == true and rest_res.name == "Cloudflare"
		and type(rest_res.excluded) == "table" and #rest_res.excluded == 0
		and find_app("Cloudflare").excluded == nil
		and find_sig_idx(find_app("Cloudflare"), "workers.dev") ~= nil)

	-- 22c. ACL & RPC registration parity for sigrestore
	local list_out = ""
	local p_list = io.popen("lua ./root/usr/libexec/rpcd/zora.core list </dev/null 2>/dev/null", "r")
	if p_list then list_out = p_list:read("*a") or ""; p_list:close() end
	local list_tbl = jsonc.parse(list_out)
	local function acl_has_write_22(path, method)
		local parsed = jsonc.parse(deps.read_all(path) or "")
		if type(parsed) ~= "table" then return false end
		for _, v in pairs(parsed) do
			local arr = type(v) == "table" and v.write and v.write.ubus and v.write.ubus["zora.core"]
			if type(arr) == "table" then
				for _, m in ipairs(arr) do
					if m == method then return true end
				end
			end
		end
		return false
	end
	check("sigrestore registered in zora.core list and both ACL write lists",
		type(list_tbl) == "table" and type(list_tbl.sigrestore) == "table" and list_tbl.sigrestore.name == ""
		and acl_has_write_22("./root/usr/share/rpcd/acl.d/zora-core.json", "sigrestore")
		and acl_has_write_22("./luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json", "sigrestore"))
end)()

-- ---------- 23. Group curfew: permanent block ("0"), timed ("30"), overnight ("") & batched reload ----------
;(function()
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local cf_s = core_src:find("function methods.curfew(", 1, true)
	local cf_e = core_src:find("\n-- ---- port restrictions", cf_s or 1, true)
	local ex_s = core_src:find("function methods.expire()", 1, true)
	local ex_e = core_src:find("\n-- Called once a minute by the watcher:", ex_s or 1, true)
	check("zora.core curfew & expire blocks located for harness",
		cf_s ~= nil and cf_e ~= nil and cf_e > cf_s
		and ex_s ~= nil and ex_e ~= nil and ex_e > ex_s)
	if not (cf_s and cf_e and ex_s and ex_e) then return end

	local chunk = [[
		local d = ...
		local methods = {}
		local IDX = { audit = d.audit }
		local devm = { update_state = d.update_state }
		local fs = { unlink = d.unlink }
		local RULE_FILE = "/tmp/zora-test-rule.nft"
		local load_groups = d.load_groups
		local parse_leases = d.parse_leases
		local parse_static_hosts = d.parse_static_hosts
		local collect_devices = d.collect_devices
		local normalize_mac = d.normalize_mac
		local wl_has = d.wl_has
		local is_trusted_proxy = d.is_trusted_proxy
		local render_rules = d.render_rules
		local reload_firewall = d.reload_firewall
		local load_ipstate = d.load_ipstate
		local notify_event = d.notify_event
		local ok = d.ok
		local err = d.err
	]] .. core_src:sub(cf_s, cf_e) .. "\n" .. core_src:sub(ex_s, ex_e) .. "\nreturn methods\n"

	local loader, lerr = loadstring(chunk, "zora_curfew_harness")
	check("zora.core curfew & expire harness compiles cleanly under Lua 5.1",
		loader ~= nil and lerr == nil)
	if not loader then return end

	local state_map = {}
	local render_calls, reload_calls = 0, 0
	local audits = {}
	local unlinked = {}

	local m = loader({
		load_groups = function()
			return {
				groups = {
					{
						id = 1,
						name = "Monitor",
						macs = {
							"AA-BB-CC-DD-EE-01",
							"aa:bb:cc:dd:ee:02",
							"aa:bb:cc:dd:ee:03", -- whitelisted
							"aa:bb:cc:dd:ee:04", -- trusted proxy IP
							"not-a-mac",
						},
					},
				},
			}
		end,
		parse_leases = function()
			return {
				["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.101", host = "cam-1" },
				["aa:bb:cc:dd:ee:04"] = { ip = "192.168.1.250", host = "lucky-proxy" },
			}
		end,
		parse_static_hosts = function()
			return {}
		end,
		collect_devices = function()
			return {
				{ mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.102", host = "cam-2" },
			}
		end,
		normalize_mac = netm.normalize_mac,
		wl_has = function(mac) return mac == "aa:bb:cc:dd:ee:03" end,
		is_trusted_proxy = function(ip) return ip == "192.168.1.250" end,
		update_state = function(fn)
			local r = fn(state_map)
			if r == false then return false end
			return true
		end,
		audit = function(act, mac, ip, detail)
			audits[#audits + 1] = { act = act, mac = mac, ip = ip, detail = detail }
		end,
		render_rules = function()
			render_calls = render_calls + 1
			return true
		end,
		reload_firewall = function()
			reload_calls = reload_calls + 1
		end,
		load_ipstate = function() return {} end,
		unlink = function(p) unlinked[#unlinked + 1] = p end,
		notify_event = function() end,
		ok = deps.ok,
		err = deps.err,
	})

	-- 23a. Permanent block via explicit "0"
	local r_perm = m.curfew(1, "0")
	local st1 = state_map["aa:bb:cc:dd:ee:01"]
	local st2 = state_map["aa:bb:cc:dd:ee:02"]
	check("curfew(gid, '0') permanently blocks non-whitelisted/non-proxy MACs in 1 batched reload",
		r_perm and r_perm.success == true and r_perm.blocked == 2
		and r_perm.minutes == 0 and r_perm.permanent == true
		and render_calls == 1 and reload_calls == 1
		and st1 ~= nil and st1.expires == nil and st1.source == "curfew" and st1.ip == "192.168.1.101" and st1.host == "cam-1"
		and st2 ~= nil and st2.expires == nil and st2.source == "curfew" and st2.ip == "192.168.1.102" and st2.host == "cam-2"
		and state_map["aa:bb:cc:dd:ee:03"] == nil
		and state_map["aa:bb:cc:dd:ee:04"] == nil
		and #audits == 2 and audits[1].detail == "curfew" and audits[2].detail == "curfew")

	-- Permanent curfew entries survive methods.expire()
	local r_exp1 = m.expire()
	check("curfew(gid, '0') permanent blocks survive methods.expire()",
		r_exp1 and r_exp1.success == true and type(r_exp1.expired) == "table" and #r_exp1.expired == 0
		and state_map["aa:bb:cc:dd:ee:01"] ~= nil and state_map["aa:bb:cc:dd:ee:02"] ~= nil
		and reload_calls == 1)

	-- 23b. Timed block via "30"
	local t_before = os.time()
	local r_30 = m.curfew(1, "30")
	local t_after = os.time()
	local e1 = state_map["aa:bb:cc:dd:ee:01"] and state_map["aa:bb:cc:dd:ee:01"].expires
	local e2 = state_map["aa:bb:cc:dd:ee:02"] and state_map["aa:bb:cc:dd:ee:02"].expires
	check("curfew(gid, '30') sets expires > now, permanent == false, and batches reload once",
		r_30 and r_30.success == true and r_30.blocked == 2
		and r_30.minutes == 30 and r_30.permanent == false
		and render_calls == 2 and reload_calls == 2
		and type(e1) == "number" and e1 >= t_before + 1800 and e1 <= t_after + 1800
		and type(e2) == "number" and e2 >= t_before + 1800 and e2 <= t_after + 1800
		and audits[#audits].detail == "curfew (temporary)")

	-- Backdated timed entries expire cleanly
	state_map["aa:bb:cc:dd:ee:01"].expires = t_before - 10
	state_map["aa:bb:cc:dd:ee:02"].expires = t_before - 10
	local r_exp2 = m.expire()
	check("timed curfew blocks are removed by methods.expire() once expired",
		r_exp2 and r_exp2.success == true and #r_exp2.expired == 2
		and state_map["aa:bb:cc:dd:ee:01"] == nil and state_map["aa:bb:cc:dd:ee:02"] == nil)

	-- 23c. Empty string "" preserves backward-compatible overnight 08:00 fallback
	local t_ov = os.time()
	local r_empty = m.curfew(1, "")
	local ov_exp = state_map["aa:bb:cc:dd:ee:01"] and state_map["aa:bb:cc:dd:ee:01"].expires
	check("curfew(gid, '') preserves backward-compatible overnight 08:00 fallback",
		r_empty and r_empty.success == true and r_empty.blocked == 2
		and type(r_empty.minutes) == "number" and r_empty.minutes >= 5
		and r_empty.permanent == false
		and type(ov_exp) == "number" and ov_exp > t_ov)

	-- 23d. Unknown group returns error without reloading firewall
	local reloads_before_err = reload_calls
	local r_missing = m.curfew(999, "0")
	check("curfew on unknown group returns error without reloading firewall",
		r_missing and r_missing.success == false and r_missing.error == "no such group"
		and reload_calls == reloads_before_err)
end)()

-- ---------- 24. Reusable Time Profiles, group multi-select schedule binding & cascade delete ----------
;(function()
	local devm_mod = require "zora.devices"
	local core_src = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""

	-- Verify devices.load_groups normalizes missing schedules field to {}
	local grp_file_24 = tmpdir .. "/groups_24.json"
	local sched_file_24 = tmpdir .. "/schedule_24.json"
	jsonm.save(grp_file_24, { seq = 1, groups = { { id = 1, name = "Legacy", macs = { "aa:bb:cc:dd:ee:01" } } } })
	devm_mod.setup({ groups = grp_file_24, schedule = sched_file_24 })
	local lg24 = devm_mod.load_groups()
	check("devices.load_groups initializes missing grp.schedules to empty table",
		type(lg24.groups) == "table" and #lg24.groups == 1
		and type(lg24.groups[1].schedules) == "table" and #lg24.groups[1].schedules == 0)

	-- Extract real sched helpers, group methods & schedule methods from zora.core
	local sh_s = core_src:find("local function save_sched(sc)", 1, true)
	local sh_e = core_src:find("\n-- ============================================================\n-- Notifications", sh_s or 1, true)
	local gr_s = core_src:find("function split_macs(v)", 1, true)
	local gr_e = core_src:find("\n-- Curfew:", gr_s or 1, true)
	local sm_s = core_src:find("function methods.schedlist()", 1, true)
	local sm_e = core_src:find("\n-- End-to-end probe:", sm_s or 1, true)
	check("zora.core schedule & group blocks located for Section 24 harness",
		sh_s ~= nil and sh_e ~= nil and sh_e > sh_s
		and gr_s ~= nil and gr_e ~= nil and gr_e > gr_s
		and sm_s ~= nil and sm_e ~= nil and sm_e > sm_s)
	if not (sh_s and sh_e and gr_s and gr_e and sm_s and sm_e) then return end

	local chunk = [[
		local d = ...
		local methods = {}
		local IDX = {}
		local devm = { update_state = d.update_state }
		local fs = { unlink = d.unlink }
		local RULE_FILE = "/tmp/zora-test-rule-24.nft"
		local SCHED_FILE = d.SCHED_FILE
		local GROUPS_FILE = d.GROUPS_FILE
		local load_sched = d.load_sched
		local load_groups = d.load_groups
		local save_json_map = d.save_json_map
		local parse_leases = d.parse_leases
		local parse_static_hosts = d.parse_static_hosts
		local collect_devices = d.collect_devices
		local normalize_mac = d.normalize_mac
		local wl_has = d.wl_has
		local is_trusted_proxy = d.is_trusted_proxy
		local render_rules = d.render_rules
		local reload_firewall = d.reload_firewall
		local load_ipstate = d.load_ipstate
		local trim = d.trim
		local ok = d.ok
		local err = d.err
	]] .. core_src:sub(sh_s, sh_e) .. "\n"
	   .. core_src:sub(gr_s, gr_e) .. "\n"
	   .. core_src:sub(sm_s, sm_e) .. "\nreturn methods, IDX\n"

	local loader, lerr = loadstring(chunk, "zora_sched_profiles_harness")
	check("zora.core schedule/group harness compiles cleanly under Lua 5.1",
		loader ~= nil and lerr == nil)
	if not loader then return end

	-- Fresh state files for end-to-end persistence checks
	jsonm.save(grp_file_24, { seq = 0, groups = {} })
	jsonm.save(sched_file_24, { seq = 0, rules = {} })

	local state_map = {
		["aa:bb:cc:dd:ee:05"] = { since = 1000, source = "manual", host = "manual-box", ip = "192.168.1.105" },
		["aa:bb:cc:dd:ee:06"] = { since = 1000, source = "curfew", host = "curfew-box", ip = "192.168.1.106" },
	}
	local render_calls, reload_calls = 0, 0
	local m, idx24 = loader({
		SCHED_FILE = sched_file_24,
		GROUPS_FILE = grp_file_24,
		load_sched = devm_mod.load_sched,
		load_groups = devm_mod.load_groups,
		save_json_map = jsonm.save,
		parse_leases = function()
			return {
				["aa:bb:cc:dd:ee:01"] = { ip = "192.168.1.101", host = "kid-ipad" },
				["aa:bb:cc:dd:ee:04"] = { ip = "192.168.1.250", host = "lucky-proxy" },
			}
		end,
		parse_static_hosts = function() return {} end,
		collect_devices = function()
			return {
				{ mac = "aa:bb:cc:dd:ee:02", ip = "192.168.1.102", host = "kid-switch" },
			}
		end,
		normalize_mac = netm.normalize_mac,
		wl_has = function(mac) return mac == "aa:bb:cc:dd:ee:03" end,
		is_trusted_proxy = function(ip) return ip == "192.168.1.250" end,
		update_state = function(fn)
			local r = fn(state_map)
			if r == false then return false end
			return true
		end,
		render_rules = function() render_calls = render_calls + 1; return true end,
		reload_firewall = function() reload_calls = reload_calls + 1 end,
		load_ipstate = function() return {} end,
		unlink = function() end,
		trim = deps.trim,
		ok = deps.ok,
		err = deps.err,
	})

	-- 24a. schedadd("", ...) creates a reusable Time Profile template (mac == nil, is_template == true)
	local r_tpl = m.schedadd("", "1,2,3,4,5", "23:00", "07:00", "Weeknight")
	check("schedadd('', '1,2,3,4,5', '23:00', '07:00', 'Weeknight') creates reusable template",
		r_tpl and r_tpl.success == true and type(r_tpl.id) == "number"
		and type(r_tpl.rule) == "table"
		and r_tpl.rule.mac == nil and r_tpl.rule.is_template == true
		and r_tpl.rule.name == "Weeknight"
		and type(r_tpl.rule.bound_groups) == "table" and #r_tpl.rule.bound_groups == 0)

	-- Empty name on template defaults to "start-stop"
	local now24 = os.time()
	local t24 = os.date("*t", now24)
	local wday24 = tonumber(os.date("%w", now24)) or 0
	local cur_m = t24.hour * 60 + t24.min
	local act_s_m = (cur_m - 60) % 1440
	local act_e_m = (cur_m + 60) % 1440
	local act_start = string.format("%02d:%02d", math.floor(act_s_m / 60), act_s_m % 60)
	local act_stop  = string.format("%02d:%02d", math.floor(act_e_m / 60), act_e_m % 60)
	local off_day = (wday24 + 2) % 7

	local r_inact = m.schedadd(nil, tostring(off_day), "01:00", "02:00", "")
	local r_act = m.schedadd("", "0,1,2,3,4,5,6", act_start, act_stop, "ActiveNow")
	local sid1 = r_tpl.id
	local sid_inact = r_inact.id
	local sid_act = r_act.id
	check("template with empty name defaults to 'start-stop' and active profile evaluates active=true",
		r_inact and r_inact.success == true and r_inact.rule.name == "01:00-02:00"
		and r_inact.rule.mac == nil and r_inact.rule.is_template == true and r_inact.rule.active == false
		and r_act and r_act.success == true and r_act.rule.active == true)

	-- 24b. Create group & bind multiple schedules via groupset(gid, nil, nil, { ... })
	local ga = m.groupadd("Kids", {
		"AA-BB-CC-DD-EE-01",
		"aa:bb:cc:dd:ee:02",
		"aa:bb:cc:dd:ee:03", -- whitelisted
		"aa:bb:cc:dd:ee:04", -- trusted proxy IP
		"aa:bb:cc:dd:ee:05", -- existing manual block
		"aa:bb:cc:dd:ee:06", -- existing curfew block
	})
	local gid = ga.id
	local gs1 = m.groupset(gid, nil, nil, { sid_inact, sid1, sid1, 0, -5, "bad" })
	local gl1 = m.grouplist()
	local sl1 = m.schedlist()
	local bg_sid1, bg_inact
	for _, r in ipairs(sl1.rules or {}) do
		if r.id == sid1 then bg_sid1 = r.bound_groups end
		if r.id == sid_inact then bg_inact = r.bound_groups end
	end
	check("groupset(gid, nil, nil, {sid2, sid1, dup, invalid}) saves sorted deduped schedules & exposes bound_groups",
		gs1 and gs1.success == true
		and gs1.name == "Kids" and gs1.count == 6
		and #gs1.schedules == 2 and gs1.schedules[1] == sid1 and gs1.schedules[2] == sid_inact
		and gl1 and #gl1.groups == 1 and #gl1.groups[1].schedules == 2
		and type(bg_sid1) == "table" and bg_sid1[1] == "Kids"
		and type(bg_inact) == "table" and bg_inact[1] == "Kids")

	-- Updating only name/macs with schedules==nil preserves existing bound schedules
	local gs_keep = m.groupset(gid, "Kids Devices", nil, nil)
	check("groupset with schedules == nil preserves bound schedules and updates name",
		gs_keep and gs_keep.success == true and gs_keep.name == "Kids Devices"
		and #gs_keep.schedules == 2 and gs_keep.schedules[1] == sid1 and gs_keep.schedules[2] == sid_inact)

	-- 24c. schedeval() blocks all group MACs when ANY bound profile is active,
	-- skips wl_has & is_trusted_proxy, preserves manual/curfew blocks, and unblocks when inactive
	local reloads_before = reload_calls
	local gs_act = m.groupset(gid, nil, nil, { sid_inact, sid_act })
	check("binding active profile triggers schedeval: blocks group MACs, skips whitelist/proxy, preserves manual/curfew",
		gs_act and gs_act.success == true and reload_calls > reloads_before
		and state_map["aa:bb:cc:dd:ee:01"] ~= nil and state_map["aa:bb:cc:dd:ee:01"].source == "schedule"
		and state_map["aa:bb:cc:dd:ee:01"].ip == "192.168.1.101" and state_map["aa:bb:cc:dd:ee:01"].host == "kid-ipad"
		and state_map["aa:bb:cc:dd:ee:02"] ~= nil and state_map["aa:bb:cc:dd:ee:02"].source == "schedule"
		and state_map["aa:bb:cc:dd:ee:02"].ip == "192.168.1.102" and state_map["aa:bb:cc:dd:ee:02"].host == "kid-switch"
		and state_map["aa:bb:cc:dd:ee:03"] == nil -- whitelisted skipped
		and state_map["aa:bb:cc:dd:ee:04"] == nil -- trusted proxy skipped
		and state_map["aa:bb:cc:dd:ee:05"] ~= nil and state_map["aa:bb:cc:dd:ee:05"].source == "manual"
		and state_map["aa:bb:cc:dd:ee:06"] ~= nil and state_map["aa:bb:cc:dd:ee:06"].source == "curfew")

	-- Disabling the active profile unblocks all "schedule" entries while preserving manual/curfew blocks
	local tog_off = m.schedtoggle(sid_act, false)
	check("schedeval unblocks all 'schedule' entries once bound profiles become inactive, preserving manual/curfew",
		tog_off and tog_off.success == true
		and state_map["aa:bb:cc:dd:ee:01"] == nil
		and state_map["aa:bb:cc:dd:ee:02"] == nil
		and state_map["aa:bb:cc:dd:ee:05"] ~= nil and state_map["aa:bb:cc:dd:ee:05"].source == "manual"
		and state_map["aa:bb:cc:dd:ee:06"] ~= nil and state_map["aa:bb:cc:dd:ee:06"].source == "curfew")

	-- 24d. scheddel(sid) cascades and prunes sid from every group's schedules in groups.json
	m.schedtoggle(sid_act, true)
	check("re-enabling active profile re-blocks group MACs",
		state_map["aa:bb:cc:dd:ee:01"] ~= nil and state_map["aa:bb:cc:dd:ee:01"].source == "schedule")
	local r_del = m.scheddel(sid_act)
	local gl_after = devm_mod.load_groups()
	local g_after = gl_after.groups and gl_after.groups[1] or nil
	check("scheddel cascades: removes deleted sid from groups.json and unblocks schedule entries",
		r_del and r_del.success == true
		and g_after ~= nil and type(g_after.schedules) == "table"
		and #g_after.schedules == 1 and g_after.schedules[1] == sid_inact
		and state_map["aa:bb:cc:dd:ee:01"] == nil
		and state_map["aa:bb:cc:dd:ee:02"] == nil)

	-- 24e. groupset comma-string schedules ("2,1" -> {1, 2}), "" clears all, nil preserves
	local gs_csv = m.groupset(gid, nil, nil, tostring(sid_inact) .. "," .. tostring(sid1))
	check("groupset with comma-string schedules='2,1' binds sorted deduped IDs {sid1, sid_inact}",
		gs_csv and gs_csv.success == true
		and type(gs_csv.schedules) == "table" and #gs_csv.schedules == 2
		and gs_csv.schedules[1] == sid1 and gs_csv.schedules[2] == sid_inact)

	local gs_nil = m.groupset(gid, "Kids Preserved", nil, nil)
	check("groupset with schedules=nil preserves existing comma-bound schedules",
		gs_nil and gs_nil.success == true and gs_nil.name == "Kids Preserved"
		and type(gs_nil.schedules) == "table" and #gs_nil.schedules == 2
		and gs_nil.schedules[1] == sid1 and gs_nil.schedules[2] == sid_inact)

	local gs_clr = m.groupset(gid, nil, nil, "")
	local gl_clr = devm_mod.load_groups()
	local g_clr = gl_clr.groups and gl_clr.groups[1] or nil
	check("groupset with schedules='' clears bound schedules to {} and persists",
		gs_clr and gs_clr.success == true
		and type(gs_clr.schedules) == "table" and #gs_clr.schedules == 0
		and g_clr ~= nil and type(g_clr.schedules) == "table" and #g_clr.schedules == 0)

	-- Verify RPC schema in zora.core declares string params on groupadd & groupset
	local list_s = core_src:find("groupadd     =", 1, true)
	local list_e = core_src:find("curfew       =", list_s or 1, true)
	local list_frag = (list_s and list_e) and core_src:sub(list_s, list_e) or ""
	check("zora.core RPC list schema declares string macs/schedules on groupadd and groupset",
		list_frag:find('groupadd     = { name = "", macs = "", schedules = "" }', 1, true) ~= nil
		and list_frag:find('groupset     = { id = "", name = "", macs = "", schedules = "" }', 1, true) ~= nil)

	-- 24f. modules.autodirectact("set_config", ...) & ("run") + autodirectview().config
	local ad_dir = tmpdir .. "/ad24"
	os.execute("mkdir -p " .. ad_dir)
	local ad_cfg_f = ad_dir .. "/autodirect.json"
	jsonm.save(ad_cfg_f, { source_id = "src-keep-42", enabled = false, run_hour = 2 })

	local ad_engine = { engine = "honk", label = "Honk" }
	local ad_running = false
	modm.setup({
		STATE_DIR = ad_dir,
		APPSTAT_FILE = ad_dir .. "/appstats.json",
		AUTODIR_DRY = ad_dir .. "/autodirect-dry.log",
		autodirect_running = function() return ad_running end,
		load_json_map = deps.load_json_map,
		save_json_map = deps.save_json_map,
		read_all = deps.read_all,
		trim = deps.trim,
		shq = jsonm.shq,
		ok = deps.ok,
		err = deps.err,
		proxy = {
			detect = function() return ad_engine end,
			fetch_connections = function() return {} end,
		},
	})

	local sc_bad = modm.autodirectact("set_config", "{bad json")
	check("autodirectact set_config rejects invalid JSON",
		sc_bad and sc_bad.success == false)

	local sc_ok = modm.autodirectact("set_config", jsonc.stringify({
		enabled = true,
		run_hour = 29,        -- clamps to 23
		max_new = 999,        -- clamps to 200
		retest_max = -5,      -- clamps to 0
		retry_days = 0,       -- clamps to 1
		tls_max = 0.1,        -- clamps to 0.5
		probe_timeout = 120,  -- clamps to 60
		exclude = { " SFFYN.COM ", "foo-bar.example.cn", "sffyn.com", "nodot", "bad;rm -rf /", "a..b.com", ".leading.com" },
	}))
	local raw_saved = jsonm.load(ad_cfg_f, function() return {} end)
	local adv = modm.autodirectview()
	local c = adv and adv.config or nil
	check("autodirectact set_config validates, clamps, preserves source_id, filters exclude & reflects in autodirectview().config",
		sc_ok and sc_ok.success == true
		and sc_ok.enabled == true and sc_ok.run_hour == 23
		and raw_saved.source_id == "src-keep-42"
		and type(c) == "table"
		and adv.enabled == true and adv.run_hour == 23
		and c.enabled == true and c.run_hour == 23
		and c.max_new == 200 and c.retest_max == 0 and c.retry_days == 1
		and c.tls_max == 0.5 and c.probe_timeout == 60
		and type(c.exclude) == "table" and #c.exclude == 2
		and c.exclude[1] == "sffyn.com" and c.exclude[2] == "foo-bar.example.cn")

	-- Test manual run: requires caps.autodirect, rejects overlap, spawns when idle
	local orig_exec24 = os.execute
	local orig_access24 = nfs.access
	local spawned_cmd = nil
	os.execute = function(cmd) spawned_cmd = cmd; return 0 end
	nfs.access = function(p)
		if p == "/usr/sbin/zora-autodirect" then return true end
		return orig_access24(p)
	end

	ad_engine = { engine = "none", label = "未启用" }
	local r_unavail = modm.autodirectact("run", "")
	ad_engine = { engine = "honk", label = "Honk" }
	ad_running = true
	local r_busy = modm.autodirectact("run", "")
	ad_running = false
	local r_start = modm.autodirectact("run", "")

	os.execute = orig_exec24
	nfs.access = orig_access24
	check("autodirectact run enforces caps.autodirect, guards overlapping run, and spawns zora-autodirect run",
		r_unavail and r_unavail.success == false
		and r_busy and r_busy.success == false
		and r_start and r_start.success == true and r_start.started == true
		and type(spawned_cmd) == "string"
		and spawned_cmd:find("/usr/sbin/zora-autodirect run >>", 1, true) ~= nil)
end)()

-- ---------- 25. PR #11 regressions: dnshits tmpfs flush, attribution, series alignment, feedlist & QoS/AppID gating ----------
;(function()
	local rdir = tmpdir .. "/pr11_regressions"
	os.execute("mkdir -p " .. rdir .. " 2>/dev/null")
	local dm22 = require "zora.domains"
	local fm22 = require "zora.feeds"
	local mod22 = require "zora.modules"
	local orig_sys_exec = require("luci.sys").exec
	require("luci.sys").exec = function(cmd)
		if type(cmd) == "string" and cmd:find("logqueries", 1, true) then return "1\n" end
		return orig_sys_exec(cmd)
	end

	-- 22a. Coalesced tmpfs-only collect_hits, 900s dirty-gated flush_hits & skip_collect
	local cdir = rdir .. "/coalesce"
	os.execute("mkdir -p " .. cdir .. " 2>/dev/null")
	jsonm.save_features(cdir, "full")
	jsonm.save_storage_policy(cdir, { dnshits_days = 30 })
	local c_dom = cdir .. "/domains.json"
	local c_feeds = cdir .. "/feeds.json"
	local c_flash = cdir .. "/dnshits.json"
	local c_tmp = cdir .. "/dnshits_tmp.json"
	local c_cur = cdir .. "/cursor.json"
	local c_cache = cdir .. "/cache.json"
	local t0 = 1798262400 -- 2026-12-26 05:20:00 UTC
	jsonm.save(c_feeds, { seq = 1, feeds = {} })
	jsonm.save(c_dom, {
		enabled = true, paused_until = 0,
		names = { ["ads.example.com"] = { since = 1, source = "manual", note = "ads" } },
		allow = {},
	})
	local fetch_calls = 0
	local cur_logs = {
		os.date("%a %b %d %H:%M:%S %Y", t0 - 30) .. " daemon.info dnsmasq[1]: 200 192.168.1.20/1001 query[A] ads.example.com from 192.168.1.20",
	}
	dm22.setup({
		STATE_DIR = cdir,
		domain_file = c_dom,
		feeds_file = c_feeds,
		dnshits_file = c_flash,
		dnshits_tmp_file = c_tmp,
		dnshits_cursor = c_cur,
		hits_cache = c_cache,
		hosts = cdir .. "/domainblock.hosts",
		servers_file = cdir .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = true,
		upstream = "1.1.1.1",
		now_fn = function() return t0 end,
		fetch_dns_log_lines = function() fetch_calls = fetch_calls + 1; return cur_logs end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local c_add1 = dm22.collect_hits(t0)
	local tmp_exists_1 = nfs.stat(c_tmp) ~= nil
	local flash_absent_1 = nfs.stat(c_flash) == nil
	fetch_calls = 0
	local h_skip = dm22.hits(40, "24h", { skip_collect = true })
	local skip_no_logread = (fetch_calls == 0 and h_skip.count == 1)
	-- Initial flush writes flash (last_flush was 0, elapsed >= 900)
	local fl_init = dm22.flush_hits(t0, false)
	local flash_after_init = jsonm.load(c_flash, function() return {} end)
	-- New hit at t0+100 sets dirty=true, but flush within 900s must return cooldown without touching flash
	cur_logs[#cur_logs + 1] = os.date("%a %b %d %H:%M:%S %Y", t0 + 60) .. " daemon.info dnsmasq[1]: 201 192.168.1.20/1002 query[A] ads.example.com from 192.168.1.20"
	local c_add2 = dm22.collect_hits(t0 + 100)
	local fl_cool = dm22.flush_hits(t0 + 100, false)
	local flash_after_cool = jsonm.load(c_flash, function() return {} end)
	-- At >= 900s elapsed, flush writes flash
	local fl_due = dm22.flush_hits(t0 + 900, false)
	local flash_after_due = jsonm.load(c_flash, function() return {} end)
	-- With no new hits, subsequent flush at t0+2000 returns clean with 0 flash writes
	local fl_clean = dm22.flush_hits(t0 + 2000, false)
	local flash_after_clean = jsonm.load(c_flash, function() return {} end)
	check("domains collect_hits writes tmpfs only, flush_hits enforces 900s cooldown & dirty gate, skip_collect avoids logread",
		c_add1 == 1 and tmp_exists_1 and flash_absent_1
		and skip_no_logread
		and fl_init.ok == true and fl_init.flushed == true and flash_after_init.updated_at == t0
		and c_add2 == 1 and fl_cool.ok == true and fl_cool.flushed == false and fl_cool.reason == "cooldown"
		and flash_after_cool.updated_at == t0
		and fl_due.ok == true and fl_due.flushed == true and flash_after_due.updated_at == (t0 + 900)
		and fl_clean.ok == true and fl_clean.flushed == false and fl_clean.reason == "clean"
		and flash_after_clean.updated_at == (t0 + 900))

	-- 22b. Attribution (addnhosts exact vs skipped_parent) & cursor eviction timestamp guard
	local adir = rdir .. "/attr_hosts"
	os.execute("mkdir -p " .. adir .. " 2>/dev/null")
	jsonm.save_features(adir, "full")
	jsonm.save_storage_policy(adir, { dnshits_days = 30 })
	local a_dom = adir .. "/domains.json"
	local a_feeds = adir .. "/feeds.json"
	jsonm.save(a_feeds, { seq = 1, feeds = {} })
	jsonm.save(a_dom, {
		enabled = true, paused_until = 0,
		names = {
			["ads.example.com"] = { since = 1, source = "manual", note = "exact" },
			["bad.manual.org"] = { since = 1, source = "manual", note = "other" },
		},
		allow = {},
	})
	local host_logs = {
		os.date("%a %b %d %H:%M:%S %Y", t0 - 80) .. " daemon.info dnsmasq[1]: 300 192.168.1.30/1001 query[A] sub.ads.example.com from 192.168.1.30",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 70) .. " daemon.info dnsmasq[1]: 301 192.168.1.30/1002 query[A] ads.example.com from 192.168.1.30",
	}
	dm22.setup({
		STATE_DIR = adir,
		domain_file = a_dom,
		feeds_file = a_feeds,
		dnshits_file = adir .. "/dnshits.json",
		dnshits_tmp_file = adir .. "/dnshits_tmp.json",
		dnshits_cursor = adir .. "/cursor.json",
		hits_cache = adir .. "/cache.json",
		hosts = adir .. "/domainblock.hosts",
		servers_file = adir .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = false,
		upstream = "1.1.1.1",
		now_fn = function() return t0 end,
		fetch_dns_log_lines = function() return host_logs end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local host_added = dm22.collect_hits(t0)
	local host_hits = dm22.hits(20, "24h", { skip_collect = true })
	check("domains addnhosts mode (serversfile_ok=false) ignores subdomains and attributes exact domain with mode=hosts",
		host_added == 1 and host_hits.count == 1
		and #host_hits.hits == 1
		and host_hits.hits[1].domain == "ads.example.com"
		and host_hits.hits[1].rule == "ads.example.com"
		and host_hits.hits[1].mode == "hosts")

	-- serversfile_ok=true, upstream="" with child allow ok.ads.example.com -> parent ads.example.com skipped
	local sdir22 = rdir .. "/attr_skipped_parent"
	os.execute("mkdir -p " .. sdir22 .. " 2>/dev/null")
	jsonm.save_features(sdir22, "full")
	jsonm.save_storage_policy(sdir22, { dnshits_days = 30 })
	local sp_dom = sdir22 .. "/domains.json"
	local sp_feeds = sdir22 .. "/feeds.json"
	jsonm.save(sp_feeds, { seq = 1, feeds = {} })
	jsonm.save(sp_dom, {
		enabled = true, paused_until = 0,
		names = {
			["ads.example.com"] = { since = 1, source = "manual", note = "parent" },
			["bad.manual.org"] = { since = 1, source = "manual", note = "active" },
		},
		allow = { ["ok.ads.example.com"] = { since = 1 } },
	})
	local sp_logs = {
		os.date("%a %b %d %H:%M:%S %Y", t0 - 90) .. " daemon.info dnsmasq[1]: 310 192.168.1.31/1001 query[A] ads.example.com from 192.168.1.31",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 85) .. " daemon.info dnsmasq[1]: 311 192.168.1.31/1002 query[A] sub.ads.example.com from 192.168.1.31",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 80) .. " daemon.info dnsmasq[1]: 312 192.168.1.31/1003 query[A] ok.ads.example.com from 192.168.1.31",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 75) .. " daemon.info dnsmasq[1]: 313 192.168.1.31/1004 query[A] bad.manual.org from 192.168.1.31",
	}
	dm22.setup({
		STATE_DIR = sdir22,
		domain_file = sp_dom,
		feeds_file = sp_feeds,
		dnshits_file = sdir22 .. "/dnshits.json",
		dnshits_tmp_file = sdir22 .. "/dnshits_tmp.json",
		dnshits_cursor = sdir22 .. "/cursor.json",
		hits_cache = sdir22 .. "/cache.json",
		hosts = sdir22 .. "/domainblock.hosts",
		servers_file = sdir22 .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = true,
		upstream = "",
		now_fn = function() return t0 end,
		fetch_dns_log_lines = function() return sp_logs end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local sp_added = dm22.collect_hits(t0)
	local sp_hits = dm22.hits(20, "24h", { skip_collect = true })
	check("domains serversfile mode with empty upstream & child allow skips parent attribution",
		sp_added == 1 and sp_hits.count == 1
		and #sp_hits.hits == 1
		and sp_hits.hits[1].domain == "bad.manual.org"
		and sp_hits.hits[1].mode == "suffix")

	-- Cursor eviction double-count guard: last_line missing -> skip ts <= cur.ts, count only ts > cur.ts
	local edir = rdir .. "/cursor_evict"
	os.execute("mkdir -p " .. edir .. " 2>/dev/null")
	jsonm.save_features(edir, "full")
	jsonm.save_storage_policy(edir, { dnshits_days = 30 })
	local e_dom = edir .. "/domains.json"
	local e_feeds = edir .. "/feeds.json"
	local e_cur = edir .. "/cursor.json"
	jsonm.save(e_feeds, { seq = 1, feeds = {} })
	jsonm.save(e_dom, {
		enabled = true, paused_until = 0,
		names = { ["bad.manual.org"] = { since = 1, source = "manual" } },
		allow = {},
	})
	jsonm.save(e_cur, { last_line = "Sun Dec 20 00:00:00 2026 daemon.info dnsmasq[1]: evicted-line", ts = t0 - 100 })
	local evict_logs = {
		os.date("%a %b %d %H:%M:%S %Y", t0 - 120) .. " daemon.info dnsmasq[1]: 320 192.168.1.32/1001 query[A] bad.manual.org from 192.168.1.32",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 100) .. " daemon.info dnsmasq[1]: 321 192.168.1.32/1002 query[A] bad.manual.org from 192.168.1.32",
		os.date("%a %b %d %H:%M:%S %Y", t0 - 40)  .. " daemon.info dnsmasq[1]: 322 192.168.1.32/1003 query[A] bad.manual.org from 192.168.1.32",
	}
	dm22.setup({
		STATE_DIR = edir,
		domain_file = e_dom,
		feeds_file = e_feeds,
		dnshits_file = edir .. "/dnshits.json",
		dnshits_tmp_file = edir .. "/dnshits_tmp.json",
		dnshits_cursor = e_cur,
		hits_cache = edir .. "/cache.json",
		hosts = edir .. "/domainblock.hosts",
		servers_file = edir .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = true,
		upstream = "1.1.1.1",
		now_fn = function() return t0 end,
		fetch_dns_log_lines = function() return evict_logs end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local ev_added = dm22.collect_hits(t0)
	local ev_hits = dm22.hits(20, "24h", { skip_collect = true })
	check("domains cursor eviction guard skips ts <= cur.ts and counts only newer ts > cur.ts",
		ev_added == 1 and ev_hits.count == 1
		and #ev_hits.hits == 1 and ev_hits.hits[1].ts == (t0 - 40))

	-- 22c. Series bucket alignment: sum(series[i].count) == count across 1h, 24h, 7d, 30d
	local bdir = rdir .. "/series_align"
	os.execute("mkdir -p " .. bdir .. " 2>/dev/null")
	jsonm.save_features(bdir, "full")
	jsonm.save_storage_policy(bdir, { dnshits_days = 60 })
	local b_dom = bdir .. "/domains.json"
	local b_feeds = bdir .. "/feeds.json"
	local b_tmp = bdir .. "/dnshits_tmp.json"
	jsonm.save(b_feeds, { seq = 1, feeds = {} })
	jsonm.save(b_dom, {
		enabled = true, paused_until = 0,
		names = { ["ads.example.com"] = { since = 1, source = "manual" } },
		allow = {},
	})
	local b_now = 1798262590 -- mid-5-minute bucket (05:23:10 UTC) to stress boundary alignment
	local cur_hr_b = math.floor(b_now / 3600)
	jsonm.save(b_tmp, {
		updated_at = b_now,
		last_flush = b_now,
		dirty = false,
		hours = {
			[tostring(cur_hr_b)]            = { total = 4,  d = { ["ads.example.com"] = 4  }, c = { ["192.168.1.40"] = 4  } },
			[tostring(cur_hr_b - 5)]        = { total = 7,  d = { ["ads.example.com"] = 7  }, c = { ["192.168.1.40"] = 7  } },
			[tostring(cur_hr_b - 23)]       = { total = 3,  d = { ["ads.example.com"] = 3  }, c = { ["192.168.1.40"] = 3  } },
			[tostring(cur_hr_b - 24)]       = { total = 6,  d = { ["ads.example.com"] = 6  }, c = { ["192.168.1.40"] = 6  } },
			[tostring(cur_hr_b - 3 * 24)]   = { total = 11, d = { ["ads.example.com"] = 11 }, c = { ["192.168.1.40"] = 11 } },
			[tostring(cur_hr_b - 15 * 24)]  = { total = 13, d = { ["ads.example.com"] = 13 }, c = { ["192.168.1.40"] = 13 } },
			[tostring(cur_hr_b - 40 * 24)]  = { total = 19, d = { ["ads.example.com"] = 19 }, c = { ["192.168.1.40"] = 19 } },
		},
		recent = {
			{ ts = b_now - 3500, domain = "ads.example.com", ip = "192.168.1.40", rule = "ads.example.com", source = "manual", blocked_by = "manual", mode = "suffix" },
			{ ts = b_now - 1800, domain = "ads.example.com", ip = "192.168.1.40", rule = "ads.example.com", source = "manual", blocked_by = "manual", mode = "suffix" },
			{ ts = b_now - 300,  domain = "ads.example.com", ip = "192.168.1.40", rule = "ads.example.com", source = "manual", blocked_by = "manual", mode = "suffix" },
			{ ts = b_now - 10,   domain = "ads.example.com", ip = "192.168.1.40", rule = "ads.example.com", source = "manual", blocked_by = "manual", mode = "suffix" },
		},
	})
	dm22.setup({
		STATE_DIR = bdir,
		domain_file = b_dom,
		feeds_file = b_feeds,
		dnshits_file = bdir .. "/dnshits.json",
		dnshits_tmp_file = b_tmp,
		dnshits_cursor = bdir .. "/cursor.json",
		hits_cache = bdir .. "/cache.json",
		hosts = bdir .. "/domainblock.hosts",
		servers_file = bdir .. "/domainblock.servers",
		live_hosts_dir = "",
		serversfile_ok = true,
		upstream = "1.1.1.1",
		now_fn = function() return b_now end,
		fetch_dns_log_lines = function() return {} end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	local align_ok = true
	for _, rng in ipairs({ "1h", "24h", "7d", "30d" }) do
		local hr = dm22.hits(40, rng, { skip_collect = true })
		local ssum = 0
		for _, pt in ipairs(hr.series or {}) do ssum = ssum + (tonumber(pt.count) or 0) end
		if not (hr.count > 0 and ssum == hr.count) then align_ok = false end
	end
	check("domains series bucket sum equals count across 1h, 24h, 7d, 30d", align_ok)

	-- 22d. Domain feed active count: feedlist() reports imported == 0 (not stale fd.last_count) when 0 entries in domains.json
	local fdir22 = rdir .. "/feed_empty_count"
	os.execute("mkdir -p " .. fdir22 .. " 2>/dev/null")
	local f22_feeds = fdir22 .. "/feeds.json"
	local f22_doms = fdir22 .. "/domains.json"
	jsonm.save(f22_feeds, {
		seq = 9,
		feeds = {
			{ id = 9, name = "Empty Domain Feed", url = "https://example.com/ad.txt", kind = "domain", enabled = true, interval = 86400, last_count = 42, last_skipped = 0 },
		},
	})
	jsonm.save(f22_doms, { enabled = true, names = {}, allow = {} })
	fm22.setup({
		FEEDS_FILE = f22_feeds,
		IPSTATE_FILE = fdir22 .. "/ipstate.json",
		DOMAIN_FILE = f22_doms,
		MAX_DOMAINS = 100,
		is_domain_token = dm22.is_token,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		save_ipstate = function() end,
		load_domains = function() return jsonm.load(f22_doms, function() return { names = {}, allow = {} } end) end,
		save_domains = function(v) return jsonm.save(f22_doms, v) end,
		apply_domains = function() end,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() end,
		load_state = function() return {} end,
		render_rules = function() end,
		reload_firewall = function() end,
		lock_acquire = function(p, t) return jsonm.lock(p, t) end,
		lock_release = function(lk) return jsonm.unlock(lk) end,
	})
	local fl22 = fm22.feedlist()
	local row9 = fl22 and fl22.feeds and fl22.feeds[1] or nil
	check("feeds feedlist reports imported=0 instead of stale last_count when domains.json has 0 entries for domain feed",
		row9 ~= nil and row9.id == 9 and row9.imported == 0 and row9.last_count == 42)

	-- 22e. Game QoS vs AppID gating, featuresset apply_qos, gameqosset auto-enable & modules_snapshot skip_collect
	local core_src22 = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local p_s22 = core_src22:find("IDX.normalize_game_mode = function(", 1, true)
	local p_e22 = core_src22:find("\n-- ---- 流量标记诊断", p_s22 or 1, true)
	local m_s22 = core_src22:find("local function load_gameqos()", 1, true)
	local m_e22 = core_src22:find("\nfunction render_qos_rules()", m_s22 or 1, true)
	local qdir22 = rdir .. "/qos_gating"
	os.execute("mkdir -p " .. qdir22 .. " 2>/dev/null")
	local h22_src = [[
		local deps_arg = ...
		local IDX = {}
		local methods = {}
		local STATE_DIR = deps_arg.STATE_DIR
		local jsonm = deps_arg.jsonm
		local GAME_DSCP = "ef"
		local TAG_DSCP = { realtime = "ef", video = "cs4", normal = "cs0", background = "af11", bulk = "cs1" }
		local TIER_ORDER = { "realtime", "video", "normal", "background", "bulk" }
		local TIER_FOR_GROUP = {}
		local load_json_map = deps_arg.load_json_map
		local save_json_map = deps_arg.save_json_map
		local load_apps = deps_arg.load_apps
		local load_qos = deps_arg.load_qos
		local load_appips = deps_arg.load_appips
		local honk_group_targets = function() return {} end
		local normalize_ip = deps_arg.normalize_ip
		local is_trusted_proxy = function() return false end
		local set_name_for = function(a) return "app_" .. tostring(a) end
		local apply_qos = deps_arg.apply_qos
		local shq = deps_arg.shq
		local sys = deps_arg.sys
		local nixio = { getpid = function() return 4242 end }
		local ok = deps_arg.ok
		local err = deps_arg.err
	]] .. core_src22:sub(p_s22, p_e22) .. "\n" .. core_src22:sub(m_s22, m_e22)
	   .. "\nreturn { IDX = IDX, methods = methods }\n"
	local loader22 = loadstring(h22_src, "zora_pr11_qos_harness")
	local q22_apply_calls = 0
	local env22 = loader22 and loader22({
		STATE_DIR = qdir22,
		jsonm = jsonm,
		load_json_map = jsonm.load,
		save_json_map = jsonm.save,
		load_apps = function()
			return { apps = { { id = 1, name = "GameA", class = "game", sigs = { { proto = "udp", dport = "3074" } } } } }
		end,
		load_qos = function()
			return { seq = 1, rules = { { id = 1, app = "bilibili", dscp = "cs4", action = "dscp" } } }
		end,
		load_appips = function()
			return { bilibili = { "1.2.3.4/32" } }
		end,
		normalize_ip = netm.normalize_ip,
		apply_qos = function() q22_apply_calls = q22_apply_calls + 1; return true end,
		shq = jsonm.shq,
		sys = { exec = function() return "\n__RC__=0" end },
		ok = deps.ok,
		err = deps.err,
	}) or nil
	jsonm.save(qdir22 .. "/gameqos.json", {
		enabled = true,
		devices = { { ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" } },
		extra_ports = {},
	})
	-- appid=true, game_qos=false -> keeps per-app QoS sets & DSCP rules, omits game rules
	jsonm.save_features(qdir22, { appid = true, game_qos = false })
	local rs_app_only = env22 and env22.IDX.build_qos_ruleset() or ""
	check("IDX.build_qos_ruleset emits per-app QoS sets/DSCP and omits game rules when appid=true, game_qos=false",
		rs_app_only:find("set app_bilibili", 1, true) ~= nil
		and rs_app_only:find("ip daddr @app_bilibili ip dscp set cs4", 1, true) ~= nil
		and rs_app_only:find("ip dscp set cs0", 1, true) ~= nil
		and rs_app_only:find("game:", 1, true) == nil)

	-- appid=false, game_qos=false -> emits clean delete table inet zora_tag teardown
	jsonm.save_features(qdir22, { appid = false, game_qos = false })
	local rs_teardown = env22 and env22.IDX.build_qos_ruleset() or ""
	check("IDX.build_qos_ruleset emits clean delete table inet zora_tag teardown when appid=false, game_qos=false",
		rs_teardown:find("table inet zora_tag\ndelete table inet zora_tag", 1, true) ~= nil
		and rs_teardown:find("chain post", 1, true) == nil
		and rs_teardown:find("set app_bilibili", 1, true) == nil)

	-- methods.gameqosset(true, ...) when game_qos==false auto-enables game_qos=true in features.json
	jsonm.save_features(qdir22, { appid = true, game_qos = false })
	local gq_auto = env22 and env22.methods.gameqosset(true, {
		{ ip = "192.168.1.250", mode = "and", max_len = 300, extra_ports = "!443" },
	}) or nil
	local feat_after_auto = jsonm.load_features(qdir22)
	check("methods.gameqosset(true) auto-enables game_qos feature when disabled and returns auto_enabled_feature=true",
		gq_auto ~= nil and gq_auto.success == true and gq_auto.enabled == true
		and gq_auto.auto_enabled_feature == true
		and feat_after_auto.game_qos == true
		and q22_apply_calls == 1)

	-- modules.featuresset({ game_qos = false }) invokes D.apply_qos() immediately
	-- modules.modules_snapshot("dns_radar") passes { skip_collect = true } to D.domain_hits
	local m22_apply_qos = 0
	local snap_opts_seen = nil
	jsonm.save_features(qdir22, { game_qos = true, adblock = true, dns_radar = true, dns_learn = false })
	mod22.setup({
		STATE_DIR = qdir22,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		apply_qos = function() m22_apply_qos = m22_apply_qos + 1 end,
		domain_hits = function(lim, rng, opts)
			snap_opts_seen = opts
			return { enabled = true, count = 0, hits = {}, top_domains = {}, top_clients = {}, series = {} }
		end,
		ok = function(t) t = t or {}; t.success = true; return t end,
		err = function(m) return { success = false, error = m } end,
	})
	local fs_res = mod22.featuresset({ game_qos = false })
	local snap_res = mod22.modules_snapshot("dns_radar")
	check("modules featuresset({game_qos=false}) invokes D.apply_qos and modules_snapshot(dns_radar) passes skip_collect=true",
		fs_res and fs_res.success == true and m22_apply_qos == 1
		and snap_res and snap_res.success == true
		and type(snap_opts_seen) == "table" and snap_opts_seen.skip_collect == true)

	require("luci.sys").exec = orig_sys_exec
end)()

-- ---------- 25b. Adaptive MAX_DOMAINS, compact feed storage, timed IP blocks & long-range trafficlive ----------
;(function()
	local dm25 = require "zora.domains"
	local fm25 = require "zora.feeds"
	local tr25 = require "zora.traffic"
	local mod25 = require "zora.modules"
	local dir25 = tmpdir .. "/sec25"
	os.execute("mkdir -p " .. dir25 .. " 2>/dev/null")

	-- 25.1 Adaptive MAX_DOMAINS tier scaling (numeric kB & /proc/meminfo file)
	check("domains.adaptive_max_domains scales cleanly across RAM tiers (<256M/<512M/<1G/>=1G)",
		dm25.adaptive_max_domains(131072) == 15000
		and dm25.adaptive_max_domains(262144) == 30000
		and dm25.adaptive_max_domains(524288) == 60000
		and dm25.adaptive_max_domains(1048576) == 150000
		and dm25.adaptive_max_domains(2097152) == 150000)

	local memf = dir25 .. "/meminfo"
	local mfh = io.open(memf, "w")
	mfh:write("MemTotal:        2048000 kB\nMemFree:         1024000 kB\n")
	mfh:close()
	check("domains.adaptive_max_domains parses MemTotal kB from meminfo file",
		dm25.adaptive_max_domains(memf) == 150000)

	-- 25.2 Compact feed storage + entry_meta + manual headroom invariant when feeds fill max_domains
	local dom_f25 = dir25 .. "/domains.json"
	local feeds_f25 = dir25 .. "/feeds.json"
	local hosts_f25 = dir25 .. "/domainblock.hosts"
	local sf_f25 = dir25 .. "/domainblock.servers"
	local orig_call25 = require("luci.sys").call
	require("luci.sys").call = function(cmd)
		local out_p = type(cmd) == "string" and cmd:match("-o%s+'([^']+)'") or nil
		if out_p then
			local fh = io.open(out_p, "w")
			if fh then
				fh:write("! Synthetic AdGuard feed with 8 unique block domains + 2 dupes + 1 allow\n")
				fh:write("||ad1.example.com^\n||ad2.example.com^\n||ad3.example.com^\n")
				fh:write("||ad4.example.com^\n||ad5.example.com^\n||ad6.example.com^\n")
				fh:write("||ad7.example.com^\n||ad8.example.com^\n")
				fh:write("||ad1.example.com^\n||ad8.example.com^\n")
				fh:write("@@||ok.example.com^\n")
				fh:close()
			end
			return 0
		end
		return 0
	end

	dm25.setup({
		STATE_DIR = dir25,
		MAX_DOMAINS = 3,
		domain_file = dom_f25,
		hosts = hosts_f25,
		servers_file = sf_f25,
		live_hosts_dir = "",
		feeds_file = feeds_f25,
		upstream = "127.0.0.1#5399",
		serversfile_ok = true,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
	})
	fm25.setup({
		FEEDS_FILE = feeds_f25,
		IPSTATE_FILE = dir25 .. "/ipstate.json",
		DOMAIN_FILE = dom_f25,
		MAX_FEED_IPS = 20000,
		MAX_DOMAINS = 3,
		entry_meta = dm25.entry_meta,
		with_domain_lock = dm25.with_lock,
		is_domain_token = dm25.is_token,
		normalize_ip = netm.normalize_ip,
		is_trusted_proxy = function() return false end,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		save_ipstate = function() end,
		load_domains = dm25.load,
		save_domains = dm25.save,
		apply_domains = function() end,
		load_apps = function() return { seq = 0, apps = {} } end,
		save_apps = function() end,
		load_state = function() return {} end,
		render_rules = function() end,
		reload_firewall = function() end,
		apply_ip_delta = function() end,
		lock_acquire = function(p, t) return jsonm.lock(p, t) end,
		lock_release = function(lk) return jsonm.unlock(lk) end,
		shq = jsonm.shq,
		read_all = deps.read_all,
	})

	local fadd25 = fm25.feedadd("BigAdList", "https://example.com/big-ad.txt", 86400, "domain")
	local fid25 = fadd25 and fadd25.id
	local fref25 = fm25.feedrefresh(fid25)
	local fl25 = fm25.feedlist()
	local frow25 = fl25 and fl25.feeds and fl25.feeds[1]
	local dom_doc25 = dm25.load()
	local compact_ok = true
	local feed_stored = 0
	for _, v in pairs(dom_doc25.names or {}) do
		feed_stored = feed_stored + 1
		if type(v) ~= "string" or v ~= tostring(fid25) then compact_ok = false end
	end

	check("feeds.feedrefresh reports true upstream last_total=8, imported=3, truncated=true, cap=MAX_DOMAINS(3)",
		fref25 and fref25.success == true
		and fref25.total == 8 and fref25.truncated == true and fref25.cap == 3
		and frow25 ~= nil and frow25.total == 8 and frow25.last_count == 3 and frow25.imported == 3
		and feed_stored == 3 and compact_ok == true)

	-- Manual domainadd MUST succeed even though feeds filled max_domains (3/3)
	local madd25 = dm25.add("manual-headroom.example.com", "manual override")
	local ag25 = dm25.adguard_status()
	local dlist25 = dm25.list("", 2)
	local ddoc_after25 = dm25.load()
	check("domains.add succeeds when feeds fill max_domains (manual headroom) and domains.list respects limit",
		madd25 and madd25.success == true
		and type(ddoc_after25.names["manual-headroom.example.com"]) == "table"
		and ddoc_after25.names["manual-headroom.example.com"].source == "manual"
		and ag25 and ag25.manual_count == 1 and ag25.feed_count == 3 and ag25.count == 4 and ag25.max_domains == 3
		and dlist25 and dlist25.count == 4 and dlist25.matched == 4 and #dlist25.items == 2
		and dlist25.items[1].domain == "manual-headroom.example.com"
		and dlist25.items[2].source == "feed" and dlist25.items[2].feed == tostring(fid25))

	-- allow_add keeps compact string feed entry shadowed; feeddel removes compact feed entries & keeps manual
	local first_feed_dom = nil
	for k, v in pairs(ddoc_after25.names) do
		if type(v) == "string" then first_feed_dom = k; break end
	end
	local al25 = first_feed_dom and dm25.allow_add(first_feed_dom, "false positive")
	local after_al25 = dm25.load()
	local fdel25 = fm25.feeddel(fid25)
	local after_del25 = dm25.load()
	check("allow_add shadows compact feed entry and feeddel prunes compact feed entries while keeping manual",
		al25 and al25.success == true and after_al25.names[first_feed_dom] == tostring(fid25)
		and fdel25 and fdel25.success == true
		and after_del25.names[first_feed_dom] == nil
		and after_del25.names["manual-headroom.example.com"] ~= nil)

	require("luci.sys").call = orig_call25

	-- 25.3 Timed IP blocklist (minutes / expires) + iplist + expire() + ingressradar recent_blocks
	local core_src25 = deps.read_all("./root/usr/libexec/rpcd/zora.core") or ""
	local il_s = core_src25:find("function methods.iplist(", 1, true)
	local il_e = core_src25:find("\nfunction methods.ipdel(", il_s or 1, true)
	local ex_s25 = core_src25:find("function methods.expire()", 1, true)
	local ex_e25 = core_src25:find("\n-- Called once a minute by the watcher:", ex_s25 or 1, true)
	check("zora.core iplist/ipadd/expire blocks located for Section 25 harness",
		il_s ~= nil and il_e ~= nil and il_e > il_s and ex_s25 ~= nil and ex_e25 ~= nil and ex_e25 > ex_s25)
	if il_s and il_e and ex_s25 and ex_e25 then
		local h25_src = [[
			local d = ...
			local methods = {}
			local devm = { update_state = d.update_state }
			local fs = { unlink = d.unlink }
			local RULE_FILE = d.RULE_FILE
			local IP_CATS = { "manual", "auto", "feed", "import", "other" }
			local ip_category = function(meta) return (meta and meta.source) or "manual" end
			local ip_counters = function() return {} end
			local load_feeds = function() return { feeds = {} } end
			local is_private_ip = function() return false end
			local geo_lookup = function() return nil end
			local normalize_ip = d.normalize_ip
			local is_trusted_proxy = d.is_trusted_proxy
			local load_ipstate = d.load_ipstate
			local update_ipstate = d.update_ipstate
			local load_state = d.load_state
			local render_rules = d.render_rules
			local reload_firewall = d.reload_firewall
			local set_element_live = d.set_element_live
			local notify_event = d.notify_event
			local ok = d.ok
			local err = d.err
		]] .. core_src25:sub(il_s, il_e) .. "\n" .. core_src25:sub(ex_s25, ex_e25) .. "\nreturn methods\n"
		local ld25, lerr25 = loadstring(h25_src, "zora_ip_ttl_harness")
		check("zora.core timed IP block harness compiles under Lua 5.1", ld25 ~= nil and lerr25 == nil)
		if ld25 then
			local ip_file25 = dir25 .. "/blocked_ips.json"
			local live_dels, render25, reload25 = {}, 0, 0
			local m25 = ld25({
				RULE_FILE = dir25 .. "/90-zora-block.nft",
				normalize_ip = netm.normalize_ip,
				is_trusted_proxy = function() return false end,
				load_ipstate = function() return jsonm.load(ip_file25, function() return {} end) end,
				update_ipstate = function(fn)
					local st = jsonm.load(ip_file25, function() return {} end)
					fn(st)
					return jsonm.save(ip_file25, st)
				end,
				update_state = function(fn) fn({}); return false end,
				load_state = function() return {} end,
				render_rules = function() render25 = render25 + 1; return true end,
				reload_firewall = function() reload25 = reload25 + 1 end,
				set_element_live = function(ip, is_add)
					if not is_add then live_dels[#live_dels + 1] = ip end
					return true
				end,
				unlink = function() end,
				notify_event = function() end,
				ok = deps.ok,
				err = deps.err,
			})
			local t_now25 = os.time()
			local r_timed = m25.ipadd("203.0.113.55", "scanner", "manual", "1", "", "60")
			local r_upd = m25.ipadd("203.0.113.55", "", "", "", "", "120")
			local r_perm = m25.ipadd("203.0.113.66", "permanent", "manual", "1", "", "0")
			local ipl25 = m25.iplist("100", "")
			local by_ip25 = {}
			for _, row in ipairs(ipl25.ips or {}) do by_ip25[row.ip] = row end
			check("methods.ipadd writes/updates expires and methods.iplist exposes expires",
				r_timed and r_timed.success == true and type(r_timed.expires) == "number"
				and r_timed.expires >= t_now25 + 3590 and r_timed.expires <= t_now25 + 3610
				and r_upd and r_upd.success == true and r_upd.updated == true
				and r_upd.expires >= t_now25 + 7190 and r_upd.expires <= t_now25 + 7210
				and r_perm and r_perm.success == true and r_perm.expires == nil
				and by_ip25["203.0.113.55"] ~= nil and by_ip25["203.0.113.55"].expires == r_upd.expires
				and by_ip25["203.0.113.66"] ~= nil and by_ip25["203.0.113.66"].expires == nil)

			-- modules.ingressradar exposes expires on recent_blocks
			mod25.setup({
				STATE_DIR = dir25,
				LOGIN_LOG = dir25 .. "/login.log",
				PENDING_FILE = dir25 .. "/pending.json",
				load_json_map = function(p, fn) return jsonm.load(p, fn) end,
				save_json_map = function(p, v) return jsonm.save(p, v) end,
				collect_devices_lite = function() return {} end,
				geo_lookup = function() return nil end,
				read_all = deps.read_all,
				trim = deps.trim,
				ok = deps.ok,
				err = deps.err,
			})
			local ir25 = mod25.ingressradar()
			local rb_55 = nil
			for _, b in ipairs(ir25 and ir25.recent_blocks or {}) do
				if b.ip == "203.0.113.55" then rb_55 = b end
			end
			check("modules.ingressradar recent_blocks includes expires for timed IP block",
				rb_55 ~= nil and rb_55.expires == r_upd.expires)

			-- Backdate .55 past now and verify methods.expire() removes .55 live while keeping permanent .66
			local raw_ips25 = jsonm.load(ip_file25, function() return {} end)
			raw_ips25["203.0.113.55"].expires = t_now25 - 15
			jsonm.save(ip_file25, raw_ips25)
			local renders_before = render25
			local exp_res25 = m25.expire()
			local after_exp25 = jsonm.load(ip_file25, function() return {} end)
			check("methods.expire() auto-removes expired timed IP live and preserves permanent IP block",
				exp_res25 and exp_res25.success == true
				and #exp_res25.expired == 1 and exp_res25.expired[1] == "203.0.113.55"
				and #live_dels == 1 and live_dels[1] == "203.0.113.55"
				and render25 == renders_before + 1
				and after_exp25["203.0.113.55"] == nil
				and after_exp25["203.0.113.66"] ~= nil)
		end
	end

	-- 25.4 Long-range & custom time window support in traffic.live / traffic.trafficlive / traffic.series
	local t_now_tr = os.time({ year = 2026, month = 7, day = 15, hour = 14, min = 30, sec = 0 })
	local hist_f25 = dir25 .. "/traffic_history.json"
	local live_f25 = dir25 .. "/traffic_live.json"
	local lim_f25 = dir25 .. "/limits.json"
	local function day_key_offset(days_ago)
		local tm = os.date("*t", t_now_tr)
		local t = os.time({ year = tm.year, month = tm.month, day = tm.day - days_ago, hour = 12 })
		return os.date("%Y-%m-%d", t), t
	end
	local d200 = day_key_offset(200)
	local d150 = day_key_offset(150)
	local d100 = day_key_offset(100)
	local d10, t_d10 = day_key_offset(10)
	local d5, t_d5 = day_key_offset(5)
	local d0 = day_key_offset(0)
	local h_base = os.time({ year = 2026, month = 7, day = 15, hour = 8, min = 0, sec = 0 })
	local h_k1 = os.date("%Y-%m-%d %H", h_base)
	local h_k2 = os.date("%Y-%m-%d %H", h_base + 3 * 3600)
	jsonm.save(hist_f25, {
		updated = t_now_tr,
		days = {
			[d200] = { du = 100, dd = 200, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 100, 200, 0, 0 } } },
			[d150] = { du = 300, dd = 400, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 300, 400, 0, 0 } } },
			[d100] = { du = 500, dd = 600, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 500, 600, 0, 0 } } },
			[d10]  = { du = 700, dd = 800, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 700, 800, 0, 0 } } },
			[d5]   = { du = 900, dd = 1000, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 900, 1000, 0, 0 } } },
			[d0]   = { du = 50, dd = 50, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 50, 50, 0, 0 } } },
		},
		hours = {
			[h_k1] = { du = 111, dd = 222, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 111, 222, 0, 0 } } },
			[h_k2] = { du = 333, dd = 444, pu = 0, pd = 0, dev = { ["192.168.1.10"] = { 333, 444, 0, 0 } } },
		},
	})
	jsonm.save(live_f25, { ts = t_now_tr, bps = {}, conns = {}, capped = {}, ring = {} })
	jsonm.save(lim_f25, { rules = {} })
	tr25.setup({
		STATE_DIR = dir25,
		HIST_TMP = dir25 .. "/hist_tmp.json",
		HIST_FILE = hist_f25,
		LIVE_FILE = live_f25,
		LIMIT_FILE = lim_f25,
		NAME_FILE = dir25 .. "/names.json",
		KNOWN_FILE = dir25 .. "/known.json",
		MINS_TMP = dir25 .. "/mins_tmp.json",
		MINS_FILE = dir25 .. "/mins.json",
		MINCUR_TMP = dir25 .. "/mincur_tmp.json",
		now_fn = function() return t_now_tr end,
		collect_devices_lite = function() return {} end,
		ip_to_mac = function() return {} end,
	})

	local r90 = tr25.live("90d")
	local r180 = tr25.live("180d")
	local rall = tr25.live("all")
	local rcust_d = tr25.live("custom", t_d10, t_d5)
	local rcust_h = tr25.live("custom", h_base, h_base + 5 * 3600)
	local s180 = tr25.series({ span = "180d", max_points = 200 })
	local sall = tr25.series({ span = "all", max_points = 250 })

	check("traffic.live supports 90d, 180d, all ranges with accurate day counts and totals",
		r90 and r90.success == true and #r90.series == 90 and r90.summary.total_bytes == 3500
		and r180 and r180.success == true and #r180.series == 180 and r180.summary.total_bytes == 5300
		and rall and rall.success == true and #rall.series == 201 and rall.summary.total_bytes == 5600)

	check("traffic.live('custom', start_ts, end_ts) supports both multi-day daily and short hourly windows",
		rcust_d and rcust_d.success == true and #rcust_d.series == 6 and rcust_d.summary.total_bytes == 3400
		and rcust_h and rcust_h.success == true and #rcust_h.series == 6 and rcust_h.summary.total_bytes == 1110)

	check("traffic.series supports 180d and all spans",
		s180 and s180.success == true and #s180.points >= 180
		and sall and sall.success == true and #sall.points >= 200)

	-- 25.5 Geosite AppID feedlist count, auto-discovered upstream DNS & real Honk node latency
	local geo_feeds_f = dir25 .. "/geo_feeds.json"
	jsonm.save(geo_feeds_f, {
		seq = 2,
		feeds = {
			{ id = 1, name = "Geosite AppID", url = "https://example.com/geosite.dat", enabled = true, kind = "geosite", last_count = 1335 },
			{ id = 2, name = "App Fallback", url = "https://example.com/apps.json", enabled = true, kind = "app", last_count = 42 },
		},
	})
	fm25.setup({
		FEEDS_FILE = geo_feeds_f,
		load_json_map = function(p, fn) return jsonm.load(p, fn) end,
		save_json_map = function(p, v) return jsonm.save(p, v) end,
		load_ipstate = function() return {} end,
		load_domains = function() return { names = {} } end,
		load_apps = function()
			return {
				seq = 3,
				apps = {
					{ id = 1, name = "APPLE-CN", feed = "1", sigs = {} },
					{ id = 2, name = "BILIBILI", feed = "1", sigs = {} },
					{ id = 3, name = "ManualApp", sigs = {} },
				},
			}
		end,
	})
	local gfl = fm25.feedlist()
	local by_gname = {}
	for _, r in ipairs((gfl and gfl.feeds) or {}) do by_gname[r.name] = r end
	check("feeds.feedlist counts active apps in apps.json for kind=geosite/app instead of 0",
		by_gname["Geosite AppID"] ~= nil and by_gname["Geosite AppID"].imported == 2
		and by_gname["App Fallback"] ~= nil and by_gname["App Fallback"].imported == 42)

	-- modules.discover_upstream_dns: Honk config.dae -> resolv.conf.auto -> 223.5.5.5
	local honk_cfg25 = dir25 .. "/config.dae"
	local res_auto25 = dir25 .. "/resolv.conf.auto"
	local res_loop25 = dir25 .. "/resolv.loop"
	local hf25 = io.open(honk_cfg25, "w")
	hf25:write([[
global { log_level: warn }
dns {
    bind: '127.0.0.1:5399'
    upstream {
        # isp_dns: 'udp://9.9.9.9:53' -> direct
        local_loop: 'udp://127.0.0.1:53' -> direct
        isp_dns: 'udp://221.6.4.66:53' -> direct
        fast_dns: 'https://1.1.1.1/dns-query' -> proxy
        isp_dns6: 'udp://[2408:8000:aaaa::]:53' -> direct
    }
}
]])
	hf25:close()
	local rf25 = io.open(res_auto25, "w")
	rf25:write("# Interface wan\nnameserver 127.0.0.1\nnameserver 2408:8000:aaaa::\nnameserver 58.240.57.33\n")
	rf25:close()
	local lf25 = io.open(res_loop25, "w")
	lf25:write("nameserver 127.0.0.1\n")
	lf25:close()

	check("modules.discover_upstream_dns parses Honk config.dae udp://221.6.4.66:53, resolv.conf.auto, and 223.5.5.5 fallback",
		mod25.discover_upstream_dns({ honk_config = honk_cfg25, resolv_auto = res_auto25, resolv_conf = res_loop25 }) == "221.6.4.66"
		and mod25.discover_upstream_dns({ honk_config = dir25 .. "/missing.dae", resolv_auto = res_auto25, resolv_conf = res_loop25 }) == "58.240.57.33"
		and mod25.discover_upstream_dns({ honk_config = dir25 .. "/missing.dae", resolv_auto = dir25 .. "/missing.auto", resolv_conf = res_loop25 }) == "223.5.5.5")

	-- proxy.probe_proxy_latency: Honk native /api/v1/nodes + /api/v1/groups active selection & fallback
	local pm25 = require "zora.proxy"
	local mock_nodes25 = {
		nodes = {
			{ id = "n-blk", name = "block", protocol = "block", health = {} },
			{ id = "n-dir", name = "direct", protocol = "direct", health = { { latency_ms = 1.0, state = "healthy" } } },
			{ id = "n-hk1", name = "HK-01", protocol = "trojan", health = { { moving_avg_ms = 60.4, avg10_ms = 65.0, latency_ms = 70.0, state = "healthy" } } },
			{ id = "n-jp1", name = "JP-01", protocol = "hysteria2", health = { { avg10_ms = 100.0, latency_ms = 120.0, state = "healthy" } } },
			{ id = "n-us1", name = "US-01", protocol = "trojan", health = { { latency_ms = 300.0, state = "healthy" } } },
			{ id = "n-bad", name = "BAD-01", protocol = "trojan", health = { { moving_avg_ms = 999.0, state = "unhealthy" } } },
		},
	}
	local mock_groups25 = {
		{ id = "g-hk", name = "hk", selection = { tcp_member_id = "n-hk1" } },
		{ id = "g-auto", name = "auto", selection = { tcp_member_id = "g-jp" } },
		{ id = "g-jp", name = "jp", selection = { tcp_member_id = "n-jp1" } },
	}
	pm25.setup({
		fetch_json = function(url)
			if url:find("/api/v1/nodes", 1, true) then return mock_nodes25 end
			if url:find("/api/v1/groups", 1, true) then return mock_groups25 end
			return nil
		end,
	})
	local h_ms_multi, h_lbl_multi = pm25.probe_proxy_latency({ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "" })
	check("proxy.probe_proxy_latency averages active selected Honk nodes via moving_avg_ms/avg10_ms",
		h_ms_multi == 80.2 and h_lbl_multi == "Honk nodes")

	-- Single active selected node returns exact node name
	mock_groups25 = { { id = "g-hk", name = "hk", selection = { tcp_member_id = "n-hk1" } } }
	local h_ms_one, h_lbl_one = pm25.probe_proxy_latency({ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "" })
	check("proxy.probe_proxy_latency returns active node name when one Honk node is selected",
		h_ms_one == 60.4 and h_lbl_one == "HK-01")

	-- Empty group selections fall back to all healthy nodes (60.4 + 100.0 + 300.0) / 3 = 153.5
	mock_groups25 = {}
	local h_ms_all, h_lbl_all = pm25.probe_proxy_latency({ engine = "honk", api = "http://127.0.0.1:9527", clash_api = "" })
	check("proxy.probe_proxy_latency falls back to all healthy Honk nodes when no group selection matches",
		h_ms_all == 153.5 and h_lbl_all == "Honk nodes")
	pm25.setup({})

	-- devapps.reclassify_dest: retroactive re-bucketing across dests & devapps totals
	local rc_dir = tmpdir .. "/devapps_reclassify"
	os.execute("mkdir -p " .. rc_dir)
	local devapps_rc = require "zora.devapps"
	local t_rc = os.time({ year = 2026, month = 6, day = 20, hour = 16, min = 10, sec = 0 })
	devapps_rc.setup({
		STATE_DIR = rc_dir,
		DEVAPPS_TMP = rc_dir .. "/zora-devapps.json",
		DEVAPPS_FILE = rc_dir .. "/devapps.json",
		DESTS_TMP = rc_dir .. "/zora-app-dests.json",
		APPSTAT_FILE = rc_dir .. "/appstats.json",
		KNOWN_FILE = rc_dir .. "/known.json",
		now_fn = function() return t_rc end,
		ip_to_mac = function() return { ["192.168.1.120"] = "aa:bb:cc:dd:ee:30" } end,
	})
	devapps_rc.record_batch(t_rc, {
		{ ip = "192.168.1.120", app = "未识别", bytes = 12000, host = "foo.example.com", dst_ip = "203.0.113.10", mode = "proxy", outbound = "Proxy" },
		{ ip = "192.168.1.120", app = "未识别", bytes = 4000,  host = "keep.other.net",  dst_ip = "203.0.113.20", mode = "direct", outbound = "direct" },
	})
	local rc_res = devapps_rc.reclassify_dest("MyApp", "foo.example.com", "")
	local ep_new = devapps_rc.endpoints("MyApp", "192.168.1.120", "", t_rc + 5, {})
	local ep_old = devapps_rc.endpoints("未识别", "192.168.1.120", "", t_rc + 5, {})
	local vw_rc = devapps_rc.view("192.168.1.120", "", "today", t_rc + 5)
	local vw_by_app = {}
	for _, a in ipairs((vw_rc and vw_rc.apps) or {}) do vw_by_app[a.name] = a.bytes end
	check("devapps.reclassify_dest moves matching endpoint out of 未识别 into MyApp and shifts bytes cleanly",
		rc_res and rc_res.moved == 1 and rc_res.bytes == 12000
		and rc_res.by_src and rc_res.by_src["未识别"] == 12000
		and rc_res.by_dev and rc_res.by_dev["192.168.1.120"] and rc_res.by_dev["192.168.1.120"]["未识别"] == 12000
		and ep_new and #ep_new.endpoints == 1 and ep_new.endpoints[1].key == "foo.example.com" and ep_new.total_bytes == 12000
		and ep_old and #ep_old.endpoints == 1 and ep_old.endpoints[1].key == "keep.other.net" and ep_old.total_bytes == 4000
		and vw_by_app["MyApp"] == 12000 and vw_by_app["未识别"] == 4000)
end)()

os.execute("rm -rf " .. tmpdir .. " 2>/dev/null")

print(string.format("\n%d passed, %d failed", pass, fail))
if fail > 0 then os.exit(1) end
os.exit(0)
