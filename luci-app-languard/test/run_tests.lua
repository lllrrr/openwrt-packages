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
	ad1 and ad1.available == true and ad1.writable == false)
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
check("zora.version returns 3.1.0", verm == "3.1.0")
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
	sysm.current_version() == "3.1.0")
local vf = io.open(ver_f, "w")
if vf then vf:write("  3.2.1 \n"); vf:close() end
check("current_version reads and trims version file",
	sysm.current_version() == "3.2.1")
local vf2 = io.open(ver_f, "w")
if vf2 then vf2:write("   \n"); vf2:close() end
check("current_version falls back to 3.1.0 when version file is blank",
	sysm.current_version() == "3.1.0")

local ust_idle = sysm.updatestatus()
check("updatestatus returns idle + current when status file absent",
	ust_idle and ust_idle.success == true and ust_idle.state == "idle" and ust_idle.current == "3.1.0")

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
mock_red_line = "302 https://github.com/rheatin/zora/releases/tag/v3.2.0\n"
local ok_u1, u1 = pcall(sysm.updatecheck, true)
mock_red_line = "302 https://github.com/rheatin/zora/releases/tag/v3.1.0\n"
local ok_u2, u2 = pcall(sysm.updatecheck, true)
mock_red_line = "302 https://github.com/rheatin/zora/releases\n"
local ok_u3, u3 = pcall(sysm.updatecheck, true)
mock_red_line = "000 \n"
local ok_u4, u4 = pcall(sysm.updatecheck, true)
os.execute = orig_exec
check("updatecheck 403 falls back to redirect & detects newer version",
	ok_u1 and u1 and u1.status == "update_available" and u1.has_update == true
	and u1.latest == "3.2.0" and u1.tag_name == "v3.2.0"
	and u1.html_url == "https://github.com/rheatin/zora/releases/tag/v3.2.0"
	and u1.tarball_url == "https://github.com/rheatin/zora/releases/download/v3.2.0/zora-3.2.0.tar.gz"
	and u1.sha_url == "https://github.com/rheatin/zora/releases/download/v3.2.0/zora-3.2.0.tar.gz.sha256")
check("updatecheck 403 redirect same version reports up_to_date",
	ok_u2 and u2 and u2.status == "up_to_date" and u2.has_update == false and u2.latest == "3.1.0")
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

os.execute("rm -rf " .. tmpdir .. " 2>/dev/null")

print(string.format("\n%d passed, %d failed", pass, fail))
if fail > 0 then os.exit(1) end
os.exit(0)
