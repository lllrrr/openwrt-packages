-- zora/proxy.lua — Multi-engine proxy detector & normalized connection adapter
-- Supports: honk, openclash, mihomo (Nikki / standalone), singbox (Clash API), none. Pure Lua 5.1, zero flash churn.

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local _orig_os_execute, _orig_sys_exec = os.execute, sys.exec
local M, D = {}, {}
local CACHE_FILE, CACHE_TTL, HEALTH_CACHE_TTL, HONK_META_TTL = "/tmp/zora-proxy-engine.json", 15, 8, 8
local _health_cache, _honk_meta_cache, _req_cache = nil, nil, nil

local CLASH_SKIP_TYPES = {
	Selector = true, URLTest = true, Fallback = true, LoadBalance = true,
	Relay = true, Direct = true, Reject = true, RejectDrop = true,
	Compatible = true, Pass = true, PassRule = true, Block = true,
}

local PROXY_BINS = {
	clash = true, mihomo = true, clash_meta = true, ["clash-meta"] = true,
}

local P = {
	GROUP_SKIP = { DIRECT = true, REJECT = true, ["REJECT-DROP"] = true, PASS = true, ["PASS-RULE"] = true, COMPATIBLE = true, GLOBAL = true },
	CLASH_GROUP_TYPES = { Selector = true, URLTest = true, Fallback = true, LoadBalance = true, Relay = true },
	cfg_seq = 0,
}

local function trim(s) if D.trim then return D.trim(s) end return util and util.trim(s) or (tostring(s or ""):match("^%s*(.-)%s*$")) end
local function shq(v) if D.shq then return D.shq(v) end return util and util.shq(v) or jsonm.shq(v) end
local function read_all(p)
	if D.read_all then return D.read_all(p) end
	if util and util.read_all then return util.read_all(p) end
	local f = io.open(p, "r"); if not f then return nil end
	local raw = f:read("*a"); f:close(); return raw
end
local function load_json_map(p, s) if D.load_json_map then return D.load_json_map(p, s) end return jsonm.load(p, s) end
local function save_json_map(p, t) if D.save_json_map then return D.save_json_map(p, t) end return jsonm.save(p, t) end
local function exec_cmd(cmd) if D.exec then return D.exec(cmd) end return sys.exec(cmd) end
local function round1(v) return math.floor(v * 10 + 0.5) / 10 end

local function is_real_exec()
	return not D.mock_exec and (not D.exec or D.exec == _orig_sys_exec) and sys.exec == _orig_sys_exec
end

local function can_use_native_http()
	if not util or not util.http_request then return false end
	if D.native_http == false then return false end
	if D.native_http == true then return true end
	return os.execute == _orig_os_execute and is_real_exec()
end

local function is_localhost_url(url)
	return type(url) == "string" and (url:match("^http://127%.0%.0%.1[:/]") ~= nil or url:match("^http://localhost[:/]") ~= nil)
end

local function status_code_str(code)
	local n = tonumber(code)
	return (n and n >= 100 and n <= 599) and string.format("%03d", math.floor(n)) or "000"
end

local function auth_headers(secret, extra)
	local h = extra or {}
	if secret and secret ~= "" then h["Authorization"] = "Bearer " .. secret end
	return h
end

function P.write_curl_auth_cfg(secret)
	if type(secret) ~= "string" or secret == "" then return "", nil end
	P.cfg_seq = (P.cfg_seq or 0) + 1
	local pid = tostring((nixio and nixio.getpid) and nixio.getpid() or 0)
	local cfg_path = "/tmp/zora-proxy-auth." .. pid .. "." .. tostring(P.cfg_seq) .. ".cfg"
	local esc = secret:gsub("[\r\n%z]", ""):gsub("\\", "\\\\"):gsub('"', '\\"')
	local line = 'header = "Authorization: Bearer ' .. esc .. '"\n'
	os.remove(cfg_path)
	local ok_o, fd = pcall(function() return nixio and nixio.open and nixio.open(cfg_path, "w", 384) end)
	if ok_o and fd then
		local ok_w = pcall(function()
			if fd.writeall then fd:writeall(line) else fd:write(line) end
			fd:close()
		end)
		if ok_w then return "-K " .. shq(cfg_path) .. " ", cfg_path end
		pcall(function() fd:close() end)
		os.remove(cfg_path)
	end
	local f0 = io.open(cfg_path, "wb")
	if not f0 then return "", nil end
	f0:close()
	local ok_c, ch_r = pcall(fs.chmod, cfg_path, "600")
	if not ok_c or not ch_r then os.execute("chmod 600 " .. shq(cfg_path) .. " >/dev/null 2>&1") end
	local f = io.open(cfg_path, "wb")
	if not f then os.remove(cfg_path); return "", nil end
	f:write(line); f:close()
	return "-K " .. shq(cfg_path) .. " ", cfg_path
end

local function local_http(method, url, headers, body, timeout)
	if not can_use_native_http() or not is_localhost_url(url) then return nil, nil, false end
	local ok_req, resp, code = pcall(util.http_request, method, url, headers or {}, body, tonumber(timeout) or 3)
	if not ok_req or (resp == nil and (code == "no_socket" or code == "not_local")) then return nil, nil, false end
	-- Transport failure (body == nil): never treat an errno (e.g. 111 ECONNREFUSED) as an HTTP status code
	if resp == nil then return nil, "000", true end
	return resp, code, true
end

local function uci_get(pkg, sec, opt)
	if util and util.uci_get and is_real_exec() then
		local ok_g, v, uerr = pcall(util.uci_get, pkg, sec, opt)
		if ok_g and uerr ~= "no_uci" then return trim(v or "") end
	end
	return trim(exec_cmd("uci -q get " .. pkg .. "." .. sec .. "." .. opt .. " 2>/dev/null") or "")
end

local function proc_running_name(name)
	if util and util.proc_find and is_real_exec() then
		local ok_p, pids = pcall(util.proc_find, function(_, cmd, comm)
			if comm == name then return true end
			if type(cmd) ~= "string" or cmd == "" then return false end
			local a0 = cmd:match("^([^%z%s]+)") or ""
			return (a0:match("([^/]+)$") or a0) == name
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	return trim(exec_cmd("pidof " .. shq(name) .. " 2>/dev/null") or "") ~= ""
end

local function proc_running_substr(substr)
	local sub = tostring(substr or ""):lower()
	if sub == "" then return false end
	local function cmd_base(cmd)
		if type(cmd) ~= "string" or cmd == "" then return "" end
		local a0 = cmd:find("%z") and (cmd:match("^([^%z]+)") or "") or (cmd:match("^([^%s]+)") or "")
		return a0:match("([^/]+)$") or a0
	end
	local function matches(cmd, comm)
		if type(cmd) ~= "string" or cmd == "" then return false end
		if not (PROXY_BINS[comm] or PROXY_BINS[cmd_base(cmd)]) then return false end
		return cmd:lower():find(sub, 1, true) ~= nil
	end
	if util and util.proc_find and is_real_exec() then
		local ok_p, pids = pcall(util.proc_find, function(_, cmd, comm)
			return matches(cmd, comm)
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	if is_real_exec() and fs and type(fs.dir) == "function" then
		local ok_d, iter = pcall(fs.dir, "/proc")
		if ok_d and iter then
			for entry in iter do
				if entry:match("^%d+$") then
					local cmd = read_all("/proc/" .. entry .. "/cmdline") or ""
					local comm = trim(read_all("/proc/" .. entry .. "/comm") or "")
					if matches(cmd, comm) then return true end
				end
			end
			return false
		end
	end
	local raw = exec_cmd("pgrep -l -f " .. shq(substr) .. " 2>/dev/null") or ""
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		local rest = line:match("^%s*%d+%s+(.+)$")
		if rest and PROXY_BINS[cmd_base(rest)] then return true end
	end
	return false
end

local function info_key(info)
	if type(info) ~= "table" then return "" end
	return tostring(info.engine or "") .. "|" .. tostring(info.api or "") .. "|" .. tostring(info.clash_api or "")
end

local function new_req_cache()
	return { json = {}, health = {}, group_now = {}, group_names = {}, providers = {}, version = {}, conns = {}, latency = {} }
end

function M.setup(deps) D = deps or {}; _health_cache, _honk_meta_cache, _req_cache = nil, nil, nil end
function M.invalidate_meta() _honk_meta_cache, _health_cache = nil, nil; if _req_cache then _req_cache = new_req_cache() end end
function M.begin_req_cache() _req_cache = new_req_cache() end
function M.end_req_cache() _req_cache = nil end

local function url_encode(str)
	return (tostring(str or ""):gsub("([^%w%-%_%.%~])", function(c) return string.format("%%%02X", string.byte(c)) end))
end
M.url_encode = url_encode

local function http_code(url, secret, timeout)
	local resp, code, used = local_http("GET", url, auth_headers(secret), nil, tonumber(timeout) or 1)
	if used then return (resp == nil) and "000" or status_code_str(code) end
	local auth_arg, auth_cfg = P.write_curl_auth_cfg(secret)
	local cmd = string.format("curl -s -m %d %s-o /dev/null -w '%%{http_code}' %s 2>/dev/null",
		tonumber(timeout) or 1, auth_arg, shq(url))
	local out = exec_cmd(cmd) or ""
	if auth_cfg then os.remove(auth_cfg) end
	return (trim(out)):match("^(%d%d%d)$") or "000"
end

local function parse_json_table(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	local ok_, parsed = pcall(jsonc.parse, raw)
	return (ok_ and type(parsed) == "table") and parsed or nil
end

local function fetch_json(url, secret, timeout)
	if _req_cache and _req_cache.json and _req_cache.json[url] ~= nil then return _req_cache.json[url].val end
	local doc
	if D.fetch_json then
		doc = D.fetch_json(url, secret, timeout)
	else
		local resp, _, used = local_http("GET", url, auth_headers(secret), nil, tonumber(timeout) or 3)
		if used then
			doc = parse_json_table(resp)
		else
			local tmp = "/tmp/zora-proxy-fetch." .. tostring(nixio.getpid()) .. ".json"
			local auth_arg, auth_cfg = P.write_curl_auth_cfg(secret)
			os.execute(string.format("curl -s -m %d %s%s -o %s 2>/dev/null",
				tonumber(timeout) or 3, auth_arg, shq(url), shq(tmp)))
			if auth_cfg then os.remove(auth_cfg) end
			doc = parse_json_table(read_all(tmp) or "")
			os.remove(tmp)
		end
	end
	if _req_cache and _req_cache.json then _req_cache.json[url] = { val = doc } end
	return doc
end

local function put_json(url, secret, body_tbl, timeout)
	local payload = jsonc.stringify(body_tbl) or "{}"
	local resp, code, used = local_http("PUT", url, auth_headers(secret, { ["Content-Type"] = "application/json" }), payload, tonumber(timeout) or 3)
	if used then return (resp == nil) and "000" or status_code_str(code), trim(type(resp) == "string" and resp or "") end

	local pid = tostring(nixio.getpid())
	local body_tmp, out_tmp, code_tmp = "/tmp/zora-proxy-req." .. pid .. ".json", "/tmp/zora-proxy-resp." .. pid .. ".txt", "/tmp/zora-proxy-code." .. pid .. ".txt"
	local bf = io.open(body_tmp, "w")
	if not bf then return "000", "write temp request failed" end
	bf:write(payload); bf:close()
	local auth_arg, auth_cfg = P.write_curl_auth_cfg(secret)
	os.execute(string.format("curl -s -m %d -X PUT -H 'Content-Type: application/json' %s--data-binary @%s %s -o %s -w '%%{http_code}' > %s 2>/dev/null",
		tonumber(timeout) or 3, auth_arg, shq(body_tmp), shq(url), shq(out_tmp), shq(code_tmp)))
	if auth_cfg then os.remove(auth_cfg) end
	local cstr = trim(read_all(code_tmp) or ""):match("^(%d%d%d)$") or "000"
	local rstr = trim(read_all(out_tmp) or "")
	os.remove(body_tmp); os.remove(out_tmp); os.remove(code_tmp)
	return cstr, rstr
end

local LOCAL_BIND_HEX = {
	["0100007F"] = true, ["7F000001"] = true, ["00000000"] = true,
	["0000000000000000FFFF00000100007F"] = true,
	["00000000000000000000000000000000"] = true,
	["00000000000000000000000000000001"] = true,
}

local function port_listening_9090()
	if _req_cache and _req_cache.port_9090 ~= nil then return _req_cache.port_9090 end
	local res = false
	if util and util.tcp_port_listening and is_real_exec() then
		local ok_p, listening = pcall(util.tcp_port_listening, 9090)
		if ok_p then
			res = (listening == true)
			if _req_cache then _req_cache.port_9090 = res end
			return res
		end
	end
	for _, path in ipairs({ "/proc/net/tcp", "/proc/net/tcp6" }) do
		local f = io.open(path, "r")
		if f then
			local first = true
			for line in f:lines() do
				if first then first = false
				else
					local laddr, st = line:match("^%s*%d+:%s+(%S+)%s+%S+%s+(%S+)")
					if st == "0A" and laddr then
						local hex_ip, hex_port = laddr:match("^([^:]+):(%x+)$")
						if hex_port and hex_port:upper() == "2382" and LOCAL_BIND_HEX[hex_ip:upper()] then
							f:close(); res = true
							if _req_cache then _req_cache.port_9090 = res end
							return res
						end
					end
				end
			end
			f:close()
		end
	end
	if _req_cache then _req_cache.port_9090 = res end
	return res
end

local function read_honk_secret()
	local s = uci_get("honk", "config", "secret")
	if s ~= "" then return s end
	s = trim(read_all("/etc/zora/honk_secret.txt") or "")
	if s ~= "" then return s end
	local auth = read_all("/etc/honk/inc/auth.dae") or ""
	if auth ~= "" then
		s = auth:match("secret:%s*'([^']+)'") or auth:match('secret:%s*"([^"]+)"') or ""
		if s ~= "" then return s end
	end
	local dae = read_all("/etc/honk/config.dae") or ""
	if dae ~= "" then
		s = dae:match("native_api%s*{[^}]*secret:%s*'([^']+)'") or dae:match('native_api%s*{[^}]*secret:%s*"([^"]+)"')
			or dae:match("secret:%s*'([^']+)'") or dae:match('secret:%s*"([^"]+)"') or ""
	end
	return s
end
M.read_honk_secret = read_honk_secret

local function normalize_ctrl(ctrl)
	ctrl = trim(ctrl or ""):gsub("^https?://", ""):gsub("/+$", "")
	if ctrl == "" then return "" end
	if ctrl:sub(1, 1) == ":" then ctrl = "127.0.0.1" .. ctrl
	elseif ctrl:sub(1, 8) == "0.0.0.0:" then ctrl = "127.0.0.1:" .. ctrl:sub(9)
	elseif ctrl:sub(1, 5) == "[::]:" then ctrl = "127.0.0.1:" .. ctrl:sub(6) end
	return ctrl:match("^[%w%.%-:%[%]]+$") and ctrl or ""
end

function P.split_cmdline(raw)
	local argv = {}
	if type(raw) ~= "string" or raw == "" then return argv end
	if raw:find("%z") then
		for part in raw:gmatch("([^%z]+)") do argv[#argv + 1] = part end
	else
		for part in raw:gmatch("%S+") do argv[#argv + 1] = part end
	end
	return argv
end

function P.find_proc_argvs(name)
	local out = {}
	local function consider(cmd, comm)
		local argv = P.split_cmdline(cmd)
		local a0 = argv[1] or ""
		local base = a0:match("([^/]+)$") or a0
		if comm == name or base == name then
			out[#out + 1] = { cmd = table.concat(argv, " "), argv = argv }
		end
	end
	if util and util.proc_find and is_real_exec() then
		local ok_p = pcall(util.proc_find, function(_, cmd, comm)
			consider(cmd or "", comm or "")
			return false
		end)
		if ok_p then return out end
	end
	if is_real_exec() and fs and type(fs.dir) == "function" then
		local ok_d, iter = pcall(fs.dir, "/proc")
		if ok_d and iter then
			for entry in iter do
				if entry:match("^%d+$") then
					consider(read_all("/proc/" .. entry .. "/cmdline") or "", trim(read_all("/proc/" .. entry .. "/comm") or ""))
				end
			end
		end
	end
	return out
end

function P.extract_flag_arg(argv, flag)
	if type(argv) ~= "table" then return nil end
	local eq = flag .. "="
	for i = 1, #argv do
		local a = argv[i]
		if a == flag and argv[i + 1] and argv[i + 1] ~= "" then return argv[i + 1]
		elseif a:sub(1, #eq) == eq then
			local v = a:sub(#eq + 1)
			if v ~= "" then return v end
		end
	end
	return nil
end

function P.strip_yaml_val(v)
	v = trim(v or "")
	if v == "" then return "" end
	local q = v:sub(1, 1)
	if q == "'" or q == '"' then
		local inner = v:match("^" .. q .. "(.-)" .. q)
		return inner and trim(inner) or ""
	end
	return trim(v:gsub("%s+#.*$", ""))
end

function P.parse_yaml_clash_ctrl(raw)
	if type(raw) ~= "string" or raw == "" then return "", "" end
	local ctrl, secret = "", ""
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		local clean = line:gsub("\r$", "")
		if ctrl == "" then
			local ev = clean:match("^external%-controller%s*:%s*(.*)$")
			if ev then ctrl = normalize_ctrl(P.strip_yaml_val(ev)) end
		end
		if secret == "" then
			local sv = clean:match("^secret%s*:%s*(.*)$")
			if sv then secret = P.strip_yaml_val(sv) end
		end
		if ctrl ~= "" and secret ~= "" then break end
	end
	return ctrl, secret
end

function P.read_nikki_ctrl()
	for _, path in ipairs({ "/etc/nikki/run/config.yaml", "/etc/nikki/config.yaml" }) do
		local raw = read_all(path)
		if raw and raw ~= "" then
			local ctrl, sec = P.parse_yaml_clash_ctrl(raw)
			if ctrl ~= "" then return ctrl, sec, path end
		end
	end
	local listen = trim(uci_get("nikki", "mixin", "api_listen"))
	local pnum = tonumber(uci_get("nikki", "mixin", "api_port"))
	local sec = uci_get("nikki", "mixin", "api_secret")
	local ctrl = ""
	if listen ~= "" then
		if listen:find(":", 1, true) then
			ctrl = normalize_ctrl(listen)
		elseif pnum and pnum >= 1 and pnum <= 65535 then
			ctrl = normalize_ctrl(listen .. ":" .. tostring(math.floor(pnum)))
		else
			ctrl = normalize_ctrl(listen .. ":9090")
		end
	elseif pnum and pnum >= 1 and pnum <= 65535 then
		ctrl = "127.0.0.1:" .. tostring(math.floor(pnum))
	end
	if ctrl == "" then ctrl = "127.0.0.1:9090" end
	return ctrl, sec, (fs.access("/etc/nikki/run/config.yaml") ~= nil and "/etc/nikki/run/config.yaml" or "")
end

function P.mihomo_config_candidates(argvs)
	local paths, seen = {}, {}
	local function add(p)
		if type(p) == "string" and p ~= "" and not seen[p] then seen[p] = true; paths[#paths + 1] = p end
	end
	local list = argvs
	if type(list) ~= "table" then
		list = {}
		for _, proc in ipairs(P.find_proc_argvs("mihomo")) do
			local cl = proc.cmd:lower()
			if not cl:find("openclash", 1, true) and not cl:find("nikki", 1, true) then
				list[#list + 1] = proc
			end
		end
	end
	for _, proc in ipairs(list) do
		local fp = P.extract_flag_arg(proc.argv, "-f")
		if fp then add(fp) end
		local dp = P.extract_flag_arg(proc.argv, "-d")
		if dp then
			dp = dp:gsub("/+$", "")
			add(dp .. "/config.yaml")
			add(dp .. "/config.yml")
		end
	end
	add("/etc/mihomo/config.yaml")
	add("/etc/mihomo/config.yml")
	add("/var/run/mihomo/config.yaml")
	return paths
end

function P.find_mihomo_config(argvs)
	for _, p in ipairs(P.mihomo_config_candidates(argvs)) do
		if fs.access(p) ~= nil then return p end
	end
	return nil
end

function P.read_mihomo_ctrl(argvs)
	local fallback_path = ""
	for _, path in ipairs(P.mihomo_config_candidates(argvs)) do
		local raw = read_all(path)
		if raw and raw ~= "" then
			if fallback_path == "" then fallback_path = path end
			local ctrl, sec = P.parse_yaml_clash_ctrl(raw)
			if ctrl ~= "" then return ctrl, sec, path end
		end
	end
	return "127.0.0.1:9090", "", fallback_path
end

function P.extract_flag_args(argv, flags)
	local out = {}
	if type(argv) ~= "table" or type(flags) ~= "table" then return out end
	local i = 1
	while i <= #argv do
		local a = argv[i]
		for _, flag in ipairs(flags) do
			local eq = flag .. "="
			if a == flag and argv[i + 1] and argv[i + 1] ~= "" then
				out[#out + 1] = argv[i + 1]
				i = i + 1
				break
			elseif a:sub(1, #eq) == eq then
				local v = a:sub(#eq + 1)
				if v ~= "" then out[#out + 1] = v end
				break
			end
		end
		i = i + 1
	end
	return out
end

function P.singbox_config_candidates()
	local paths, seen = {}, {}
	local function add(p)
		if type(p) == "string" and p ~= "" and not p:lower():find("wg-home", 1, true) and not seen[p] then
			seen[p] = true; paths[#paths + 1] = p
		end
	end
	local function add_dir(cd)
		if type(cd) ~= "string" or cd == "" then return end
		local dir = cd:gsub("/+$", "")
		if dir == "" or dir:lower():find("wg-home", 1, true) then return end
		add(dir .. "/config.json")
		if fs and type(fs.dir) == "function" then
			local ok_d, iter = pcall(fs.dir, dir)
			if ok_d and iter then
				local jfiles = {}
				for entry in iter do
					if type(entry) == "string" and entry ~= "config.json" and entry:match("%.json$") then
						jfiles[#jfiles + 1] = entry
					end
				end
				table.sort(jfiles)
				for _, jf in ipairs(jfiles) do add(dir .. "/" .. jf) end
			end
		end
	end
	for _, proc in ipairs(P.find_proc_argvs("sing-box")) do
		if not proc.cmd:lower():find("wg-home", 1, true) then
			for _, cp in ipairs(P.extract_flag_args(proc.argv, { "-c", "--config" })) do
				add(cp)
			end
			for _, cd in ipairs(P.extract_flag_args(proc.argv, { "-C", "--config-directory" })) do
				add_dir(cd)
			end
		end
	end
	add("/etc/sing-box/config.json")
	add("/var/run/homeproxy/sing-box-c.json")
	add("/var/run/sing-box/config.json")
	return paths
end

function P.find_singbox_config()
	for _, p in ipairs(P.singbox_config_candidates()) do
		if fs.access(p) ~= nil then return p end
	end
	return nil
end

local function read_singbox_ctrl()
	local fallback_path = ""
	for _, path in ipairs(P.singbox_config_candidates()) do
		local raw = read_all(path)
		if raw and raw ~= "" then
			if fallback_path == "" then fallback_path = path end
			local doc = parse_json_table(raw)
			if doc and type(doc.experimental) == "table" and type(doc.experimental.clash_api) == "table" then
				local ca = doc.experimental.clash_api
				local ctrl = normalize_ctrl(ca.external_controller or "")
				if ctrl ~= "" then return ctrl, tostring(ca.secret or ""), path end
			end
		end
	end
	local pnum = tonumber(uci_get("homeproxy", "infra", "clash_api_port"))
	if pnum and pnum >= 1 and pnum <= 65535 then
		return "127.0.0.1:" .. tostring(math.floor(pnum)), uci_get("homeproxy", "infra", "clash_api_secret"), fallback_path
	end
	return "127.0.0.1:9090", "", fallback_path
end

M.singbox_config_candidates = P.singbox_config_candidates
M.find_singbox_config = P.find_singbox_config
M.find_mihomo_config = P.find_mihomo_config

local function split_host_port(addr)
	addr = tostring(addr or "")
	if addr == "" then return "", 0 end
	local ip6, p6 = addr:match("^%[([^%]]+)%]:(%d+)$")
	if ip6 then return ip6, tonumber(p6) or 0 end
	local ip4, p4 = addr:match("^([^:]+):(%d+)$")
	if ip4 then return ip4, tonumber(p4) or 0 end
	return addr, 0
end

local function is_alive_http_code(code)
	return code == "200" or code == "401" or code == "403"
end

local function probe_clash_status(base, secret, paths)
	local auth_code = nil
	for _, p in ipairs(paths) do
		local code = http_code(base .. p, secret, 1)
		if code == "200" then return "200" end
		if is_alive_http_code(code) and not auth_code then auth_code = code end
	end
	return auth_code
end

local function probe_engine()
	local has_ad = (fs.access("/usr/sbin/zora-autodirect") ~= nil)
	if is_alive_http_code(http_code("http://127.0.0.1:9527/api/v1/groups", "", 1)) then
		return {
			engine = "honk", label = "Honk", api = "http://127.0.0.1:9527",
			clash_api = port_listening_9090() and "http://127.0.0.1:9090" or "",
			secret = read_honk_secret(), autodirect = has_ad,
		}
	end

	-- Prefer an authenticated HTTP 200 Clash API match over a 401/403 fallback.
	local auth_fallback = nil
	local function take_clash(code, cand)
		if code == "200" then return cand end
		if is_alive_http_code(code) and not auth_fallback then auth_fallback = cand end
		return nil
	end

	local oc_en = uci_get("openclash", "config", "enable")
	local oc_port_n = tonumber(uci_get("openclash", "config", "cn_port"))
	local oc_port = (oc_port_n and oc_port_n >= 1 and oc_port_n <= 65535) and tostring(math.floor(oc_port_n)) or "9090"
	local oc_secret, oc_base = uci_get("openclash", "config", "dashboard_password"), "http://127.0.0.1:" .. oc_port
	if proc_running_name("clash") or proc_running_substr("openclash") or (oc_en == "1" and fs.access("/etc/init.d/openclash") ~= nil) then
		local hit = take_clash(probe_clash_status(oc_base, oc_secret, { "/proxies" }), {
			engine = "openclash", label = "OpenClash", api = oc_base, clash_api = oc_base, secret = oc_secret, autodirect = has_ad,
		})
		if hit then return hit end
	end

	local mihomo_procs = P.find_proc_argvs("mihomo")
	local nikki_running, standalone_procs = false, {}
	for _, proc in ipairs(mihomo_procs) do
		local cl = proc.cmd:lower()
		if cl:find("nikki", 1, true) then
			nikki_running = true
		elseif not cl:find("openclash", 1, true) then
			standalone_procs[#standalone_procs + 1] = proc
		end
	end

	-- Nikki (OpenWrt LuCI wrapper for Mihomo)
	local has_nikki_init = (fs.access("/etc/init.d/nikki") ~= nil)
	if nikki_running or (has_nikki_init and (uci_get("nikki", "config", "enabled") == "1" or proc_running_substr("nikki"))) then
		local nk_ctrl, nk_sec, nk_cfg = P.read_nikki_ctrl()
		if nk_ctrl ~= "" then
			local nk_base = "http://" .. nk_ctrl
			local hit = take_clash(probe_clash_status(nk_base, nk_sec, { "/version", "/proxies" }), {
				engine = "mihomo", label = "Nikki", api = nk_base, clash_api = nk_base,
				secret = nk_sec, config_path = (nk_cfg ~= "" and nk_cfg or nil), autodirect = has_ad,
			})
			if hit then return hit end
		end
	end

	-- Standalone Mihomo
	if #standalone_procs > 0 or fs.access("/etc/init.d/mihomo") ~= nil or fs.access("/usr/bin/mihomo") ~= nil then
		local mh_ctrl, mh_sec, mh_cfg = P.read_mihomo_ctrl(standalone_procs)
		if mh_ctrl ~= "" then
			local mh_base = "http://" .. mh_ctrl
			local hit = take_clash(probe_clash_status(mh_base, mh_sec, { "/version", "/proxies" }), {
				engine = "mihomo", label = "Mihomo", api = mh_base, clash_api = mh_base,
				secret = mh_sec, config_path = (mh_cfg ~= "" and mh_cfg or nil), autodirect = has_ad,
			})
			if hit then return hit end
		end
	end

	-- sing-box / HomeProxy
	if proc_running_name("sing-box") then
		local ctrl, sb_secret, sb_cfg = read_singbox_ctrl()
		if ctrl ~= "" then
			local sb_base = "http://" .. ctrl
			local hit = take_clash(probe_clash_status(sb_base, sb_secret, { "/proxies", "/version" }), {
				engine = "singbox", label = "sing-box", api = sb_base, clash_api = sb_base,
				secret = sb_secret, config_path = (sb_cfg ~= "" and sb_cfg or nil), autodirect = has_ad,
			})
			if hit then return hit end
		end
	end

	-- Direct Clash API :9090 fallback (containers, custom init scripts, etc.)
	if port_listening_9090() or not is_real_exec() or D.fetch_json ~= nil then
		local fb_base = "http://127.0.0.1:9090"
		local vdoc = fetch_json(fb_base .. "/version", "", 1)
		if type(vdoc) == "table" then
			local vstr = tostring(vdoc.version or ""):lower()
			if vdoc.meta == true or vstr:find("mihomo", 1, true) or vstr:find("meta", 1, true) then
				return { engine = "mihomo", label = "Mihomo", api = fb_base, clash_api = fb_base, secret = "", autodirect = has_ad }
			elseif vstr:find("sing-box", 1, true) or vstr:find("singbox", 1, true) then
				return { engine = "singbox", label = "sing-box", api = fb_base, clash_api = fb_base, secret = "", autodirect = has_ad }
			end
		else
			local pdoc = fetch_json(fb_base .. "/proxies", "", 1)
			if type(pdoc) == "table" and type(pdoc.proxies) == "table" then
				return { engine = "mihomo", label = "Mihomo", api = fb_base, clash_api = fb_base, secret = "", autodirect = has_ad }
			end
		end
	end

	if auth_fallback then return auth_fallback end
	return { engine = "none", label = "未启用", api = "", clash_api = "", secret = "", autodirect = false }
end

function M.detect(force)
	if not force and _req_cache and _req_cache.detect then
		if _req_cache.detect.engine == "honk" and (not _req_cache.detect.secret or _req_cache.detect.secret == "") then
			_req_cache.detect.secret = read_honk_secret()
		end
		return _req_cache.detect
	end
	local now = os.time()
	if not force then
		local cached = load_json_map(CACHE_FILE, function() return nil end)
		if cached and cached.ts and type(cached.info) == "table" and cached.info.engine then
			local age = now - (tonumber(cached.ts) or 0)
			if age >= 0 and age < CACHE_TTL then
				if cached.info.engine == "honk" and (not cached.info.secret or cached.info.secret == "") then
					cached.info.secret = read_honk_secret()
					if cached.info.secret ~= "" then save_json_map(CACHE_FILE, { ts = now, info = cached.info }) end
				end
				if _req_cache then _req_cache.detect = cached.info end
				return cached.info
			end
		end
	end
	local info = probe_engine()
	save_json_map(CACHE_FILE, { ts = now, info = info })
	if _req_cache then _req_cache.detect = info end
	return info
end

local function check_is_direct(outbound, node)
	local ob, nd = tostring(outbound or ""):lower(), tostring(node or ""):lower()
	return ob == "direct" or ob == "autodirect" or nd == "direct" or (ob == "d1rect" and (nd == "" or nd == "direct"))
end

local function check_is_final(outbound, rule)
	local ob, rl = tostring(outbound or ""):lower(), tostring(rule or ""):lower()
	return ob:find("final", 1, true) ~= nil or rl == "match" or rl == "final" or rl == "default"
end

local function parse_honk_health(n)
	local lat, st = nil, nil
	if type(n.health) == "table" and type(n.health[1]) == "table" then
		local h1 = n.health[1]
		local raw_ms = tonumber(h1.moving_avg_ms) or tonumber(h1.avg10_ms) or tonumber(h1.latency_ms)
		if raw_ms and raw_ms > 0 then lat = round1(raw_ms) end
		if h1.state ~= nil and tostring(h1.state) ~= "" then st = tostring(h1.state) end
	end
	return lat, st
end

local function is_real_honk_node(n)
	if type(n) ~= "table" or not n.name or n.name == "" then return false end
	local name, proto = tostring(n.name), n.protocol and tostring(n.protocol) or ""
	return name ~= "block" and name ~= "direct" and proto:lower() ~= "block" and proto:lower() ~= "direct"
end

local function load_honk_meta(info, force)
	if not force and _req_cache and _req_cache.honk_meta then return _req_cache.honk_meta end
	local now = os.time()
	if not force and not D.read_all and _honk_meta_cache
		and (now - (_honk_meta_cache.ts or 0)) >= 0 and (now - (_honk_meta_cache.ts or 0)) < HONK_META_TTL then
		if _req_cache then _req_cache.honk_meta = _honk_meta_cache end
		return _honk_meta_cache
	end

	local meta = {
		ts = now, node_by_id = {}, node_by_name = {}, node_id_by_name = {},
		node_id_by_lower = {}, group_by_id = {}, group_by_name = {}, group_by_lower = {},
	}
	local ndoc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
	if type(ndoc) == "table" and type(ndoc.nodes) == "table" then
		for _, n in ipairs(ndoc.nodes) do
			if type(n) == "table" and n.id and n.name and n.name ~= "" then
				local id, name = tostring(n.id), tostring(n.name)
				meta.node_by_id[id], meta.node_by_name[name] = name, name
				meta.node_id_by_name[name], meta.node_id_by_lower[name:lower()] = id, id
			end
		end
	end
	local gdoc = fetch_json(info.api .. "/api/v1/groups", info.secret, 2)
	if type(gdoc) == "table" then
		for _, g in ipairs(type(gdoc.groups) == "table" and gdoc.groups or gdoc) do
			if type(g) == "table" and g.id and g.name and g.name ~= "" then
				local gid, gname = tostring(g.id), tostring(g.name)
				meta.group_by_id[gid], meta.group_by_name[gname], meta.group_by_lower[gname:lower()] = g, g, g
			end
		end
	end
	if not D.read_all then _honk_meta_cache = meta end
	if _req_cache then _req_cache.honk_meta = meta end
	return meta
end

local function resolve_honk_member(meta, id, net, depth, visited)
	if not id or id == "" or depth > 8 or visited[id] then return "" end
	visited[id] = true
	local nname = meta.node_by_id[id]
	if nname and nname ~= "" then return nname end
	local g = meta.group_by_id[id]
	if type(g) == "table" and type(g.selection) == "table" then
		local sel = g.selection
		local next_id = (net == "udp") and (sel.udp_member_id or sel.tcp_member_id) or (sel.tcp_member_id or sel.udp_member_id)
		if next_id and next_id ~= "" then return resolve_honk_member(meta, tostring(next_id), net, depth + 1, visited) end
	end
	return ""
end

local function resolve_honk_route(meta, c, net, cm)
	local node, grp = (cm and cm.leaf) or "", (cm and cm.group) or ""
	local outbound = (c.outbound and c.outbound ~= "") and tostring(c.outbound) or grp
	local chain = type(c.chain) == "table" and c.chain or {}
	if outbound == "" and #chain > 0 then
		local g0 = meta.group_by_id[tostring(chain[1] or "")]
		if type(g0) == "table" and g0.name and g0.name ~= "" then outbound = tostring(g0.name) end
	end
	if node == "" and #chain > 0 then
		for i = #chain, 1, -1 do
			local nn = meta.node_by_id[tostring(chain[i] or "")]
			if nn and nn ~= "" then node = nn; break end
		end
		if node == "" then node = resolve_honk_member(meta, tostring(chain[#chain] or ""), net, 0, {}) end
	end
	if node == "" and outbound ~= "" then
		local g = meta.group_by_name[outbound] or meta.group_by_lower[outbound:lower()]
		if g and g.id then node = resolve_honk_member(meta, tostring(g.id), net, 0, {})
		elseif meta.node_by_name[outbound] then node = meta.node_by_name[outbound] end
	end
	if node:lower() == "block" then node = "" end
	return outbound, node
end

local function build_clash_map(clash_api, secret)
	local map = {}
	if not clash_api or clash_api == "" then return map end
	local doc = fetch_json(clash_api .. "/connections", secret, 3)
	if not doc then return map end
	for _, c in ipairs(doc.connections or {}) do
		local ch, m = c.chains or {}, c.metadata or {}
		local h = (m.host and m.host ~= "" and m.host) or (m.sniffHost and m.sniffHost ~= "" and m.sniffHost) or ""
		if (#ch > 0 or h ~= "") and m.sourceIP and m.destinationIP then
			local k = tostring(m.sourceIP) .. ":" .. tostring(tonumber(m.sourcePort) or 0)
				.. "|" .. tostring(m.destinationIP) .. ":" .. tostring(tonumber(m.destinationPort) or 0)
			map[k] = { leaf = tostring(ch[1] or ""), group = tostring(ch[#ch] or ""), host = h, rule = tostring(c.rule or "") }
		end
	end
	return map
end

function M.fetch_connections(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {} end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.conns and _req_cache.conns[ck] ~= nil then return _req_cache.conns[ck] end

	local out = {}
	if info.engine == "honk" then
		local doc = fetch_json(info.api .. "/api/v1/connections?limit=500&detail=full", info.secret, 3)
		if doc then
			local meta = load_honk_meta(info)
			local cmap = (info.clash_api and info.clash_api ~= "") and build_clash_map(info.clash_api, info.secret) or {}
			local function take_honk(c, default_net)
				local src_ip, src_port = split_host_port(c.src)
				local dst_ip, dst_port = split_host_port(c.dst)
				local net = tostring(c.network or default_net):lower()
				local cm = cmap[src_ip .. ":" .. tostring(src_port) .. "|" .. dst_ip .. ":" .. tostring(dst_port)]
				local outbound, node = resolve_honk_route(meta, c, net, cm)
				local domain = (c.domain and c.domain ~= "") and tostring(c.domain) or ((cm and cm.host) or "")
				local rule = (c.rule and tostring(c.rule)) or (cm and cm.rule) or ""
				local is_direct = check_is_direct(outbound, node)
				if is_direct and node:lower() == "direct" then node = "" end
				out[#out + 1] = {
					id = tostring(c.id or ""), src_ip = src_ip, src_port = src_port, dst_ip = dst_ip, dst_port = dst_port,
					network = net, domain = domain, outbound = outbound, node = node,
					up = tonumber(c.upload_bytes or 0) or 0, dn = tonumber(c.download_bytes or 0) or 0,
					is_direct = is_direct, is_final = check_is_final(outbound, rule),
				}
			end
			for _, c in ipairs(doc.tcp or {}) do take_honk(c, "tcp") end
			for _, c in ipairs(doc.udp or {}) do take_honk(c, "udp") end
		end
	else
		local doc = fetch_json(info.clash_api .. "/connections", info.secret, 3)
		if doc then
			for _, c in ipairs(doc.connections or {}) do
				local m, ch = c.metadata or {}, c.chains or {}
				local node = tostring(ch[1] or "")
				local outbound = tostring(ch[#ch] or node or "")
				local domain = (m.host and m.host ~= "" and m.host) or (m.sniffHost and m.sniffHost ~= "" and m.sniffHost) or ""
				out[#out + 1] = {
					id = tostring(c.id or ""), src_ip = tostring(m.sourceIP or ""), src_port = tonumber(m.sourcePort) or 0,
					dst_ip = tostring(m.destinationIP or ""), dst_port = tonumber(m.destinationPort) or 0,
					network = tostring(m.network or "tcp"):lower(), domain = tostring(domain), outbound = outbound, node = node,
					up = tonumber(c.upload or 0) or 0, dn = tonumber(c.download or 0) or 0,
					is_direct = check_is_direct(outbound, node), is_final = check_is_final(outbound, tostring(c.rule or "")),
				}
			end
		end
	end
	if ck and _req_cache.conns then _req_cache.conns[ck] = out end
	return out
end

function M.probe_proxy_latency(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return nil, "未启用代理内核" end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.latency and _req_cache.latency[ck] ~= nil then
		return _req_cache.latency[ck].ms, _req_cache.latency[ck].lbl
	end
	local function ret(ms, lbl)
		if ck and _req_cache.latency then _req_cache.latency[ck] = { ms = ms, lbl = lbl } end
		return ms, lbl
	end

	if info.engine == "honk" and info.api and info.api ~= "" then
		local ndoc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
		local gdoc = fetch_json(info.api .. "/api/v1/groups", info.secret, 2)
		if type(ndoc) == "table" and type(ndoc.nodes) == "table" then
			local node_by_id, all_sum, all_cnt, all_first = {}, 0, 0, ""
			for _, n in ipairs(ndoc.nodes) do
				if is_real_honk_node(n) then
					local lat, st = parse_honk_health(n)
					local stl = st and st:lower() or ""
					local healthy = (lat ~= nil) and (stl == "" or (stl ~= "unhealthy" and stl ~= "dead" and stl ~= "down"))
					if n.id and tostring(n.id) ~= "" then
						node_by_id[tostring(n.id)] = { name = tostring(n.name), ms = lat, healthy = healthy }
					end
					if healthy then
						all_sum, all_cnt = all_sum + lat, all_cnt + 1
						if all_first == "" then all_first = tostring(n.name) end
					end
				end
			end
			local group_by_id = {}
			local glist = (type(gdoc) == "table" and (type(gdoc.groups) == "table" and gdoc.groups or gdoc)) or {}
			for _, g in ipairs(glist) do
				if type(g) == "table" and g.id and tostring(g.id) ~= "" then group_by_id[tostring(g.id)] = g end
			end
			local function resolve_leaf_id(id, depth, visited)
				if not id or id == "" or depth > 8 or visited[id] then return nil end
				visited[id] = true
				if node_by_id[id] then return id end
				local g = group_by_id[id]
				local nxt = type(g) == "table" and type(g.selection) == "table" and (g.selection.tcp_member_id or g.selection.udp_member_id) or nil
				return (nxt and tostring(nxt) ~= "") and resolve_leaf_id(tostring(nxt), depth + 1, visited) or nil
			end
			local sel_sum, sel_cnt, sel_first, seen_sel = 0, 0, "", {}
			for _, g in ipairs(glist) do
				local sid = type(g) == "table" and type(g.selection) == "table" and (g.selection.tcp_member_id or g.selection.udp_member_id) or nil
				if sid and tostring(sid) ~= "" then
					local leaf_id = resolve_leaf_id(tostring(sid), 0, {})
					if leaf_id and not seen_sel[leaf_id] then
						seen_sel[leaf_id] = true
						local rec = node_by_id[leaf_id]
						if rec and rec.healthy and rec.ms then
							sel_sum, sel_cnt = sel_sum + rec.ms, sel_cnt + 1
							if sel_first == "" then sel_first = rec.name end
						end
					end
				end
			end
			if sel_cnt > 0 then return ret(round1(sel_sum / sel_cnt), (sel_cnt == 1) and sel_first or "Honk nodes")
			elseif all_cnt > 0 then return ret(round1(all_sum / all_cnt), (all_cnt == 1) and all_first or "Honk nodes") end
		end
	end

	local target = (info.clash_api ~= "" and (info.clash_api .. "/proxies")) or (info.api .. "/api/v1/groups")
	local code, api_ms, raw
	local s1, us1 = nil, nil
	if nixio and nixio.gettimeofday then s1, us1 = nixio.gettimeofday() end
	local lresp, lcode, used = local_http("GET", target, auth_headers(info.secret), nil, 2)
	if used then
		code = (lresp == nil) and "000" or status_code_str(lcode)
		if code == "000" then return ret(nil, "代理 API 无响应") end
		local elapsed = 0.1
		if s1 and nixio and nixio.gettimeofday then
			local s2, us2 = nixio.gettimeofday()
			if s2 then elapsed = (s2 - s1) * 1000 + (us2 - us1) / 1000 end
		end
		api_ms = math.max(0.1, round1(elapsed))
		raw = type(lresp) == "string" and lresp or ""
	else
		local tmp = "/tmp/zora-proxy-lat." .. tostring(nixio.getpid()) .. ".json"
		local auth_arg, auth_cfg = P.write_curl_auth_cfg(info.secret)
		local stat = trim(exec_cmd(string.format("curl -s -m 2 %s%s -o %s -w '%%{http_code} %%{time_total}' 2>/dev/null",
			auth_arg, shq(target), shq(tmp))) or "")
		if auth_cfg then os.remove(auth_cfg) end
		raw = read_all(tmp) or ""; os.remove(tmp)
		local tstr; code, tstr = stat:match("^(%d%d%d)%s+([%d%.]+)$")
		if not code or code == "000" then return ret(nil, "代理 API 无响应") end
		api_ms = math.max(0.1, round1((tonumber(tstr) or 0) * 1000))
	end

	local node_sum, node_cnt, active_node = 0, 0, ""
	local doc = parse_json_table(raw)
	if doc and type(doc.proxies) == "table" then
		local proxies = doc.proxies
		for _, g in pairs(proxies) do
			if type(g) == "table" and g.now and g.now ~= "" then
				local leaf = proxies[g.now]
				if type(leaf) == "table" and type(leaf.history) == "table" and #leaf.history > 0 then
					local last = leaf.history[#leaf.history]
					local d = type(last) == "table" and tonumber(last.delay) or 0
					if d and d > 0 then
						node_sum, node_cnt = node_sum + d, node_cnt + 1
						if active_node == "" then active_node = tostring(g.now) end
					end
				end
			end
		end
	end
	if node_cnt > 0 then return ret(round1(node_sum / node_cnt), (node_cnt == 1 and active_node ~= "") and active_node or "Proxy nodes") end
	return ret(api_ms, "Proxy API")
end

local function collect_clash_nodes(clash_api, secret, add_node)
	local cdoc = fetch_json(clash_api .. "/proxies", secret, 2)
	if type(cdoc) ~= "table" or type(cdoc.proxies) ~= "table" then return end
	local pnames = {}
	for pname in pairs(cdoc.proxies) do pnames[#pnames + 1] = tostring(pname) end
	table.sort(pnames)
	for _, pname in ipairs(pnames) do
		local p = cdoc.proxies[pname]
		if type(p) == "table" and pname ~= "" and pname ~= "block" and pname ~= "DIRECT" and pname ~= "REJECT" and pname:upper() ~= "PASS-RULE" then
			local ptype = tostring(p.type or "")
			if not CLASH_SKIP_TYPES[ptype] and not p.all then
				local lat = nil
				if type(p.history) == "table" and #p.history > 0 then
					local last = p.history[#p.history]
					local d = type(last) == "table" and tonumber(last.delay) or nil
					if d and d > 0 then lat = round1(d) end
				end
				add_node(pname, ptype, lat, lat and "healthy" or nil)
			end
		end
	end
end

function M.fetch_nodes_health(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {}, {} end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.health and _req_cache.health[ck] ~= nil then
		return _req_cache.health[ck].by_name, _req_cache.health[ck].nodes
	end
	local now = os.time()
	if _health_cache and _health_cache.engine == info.engine
		and (now - (_health_cache.ts or 0)) >= 0 and (now - (_health_cache.ts or 0)) < HEALTH_CACHE_TTL then
		if ck and _req_cache.health then _req_cache.health[ck] = { by_name = _health_cache.by_name, nodes = _health_cache.nodes } end
		return _health_cache.by_name, _health_cache.nodes
	end

	local by_name, nodes = {}, {}
	local function add_node(name, protocol, latency_ms, state)
		if not name or name == "" then return end
		local ex = by_name[name]
		if ex then
			if (not ex.latency_ms) and latency_ms then ex.latency_ms = latency_ms end
			if (not ex.protocol or ex.protocol == "") and protocol and protocol ~= "" then ex.protocol = protocol end
			if (not ex.state or ex.state == "") and state and state ~= "" then ex.state = state end
			return
		end
		local rec = {
			latency_ms = latency_ms,
			protocol = (protocol and protocol ~= "") and protocol or nil,
			state = (state and state ~= "") and state or nil,
		}
		by_name[name] = rec
		nodes[#nodes + 1] = { name = name, protocol = rec.protocol, latency_ms = rec.latency_ms, state = rec.state }
	end

	if info.engine == "honk" and info.api ~= "" then
		local doc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
		if type(doc) == "table" and type(doc.nodes) == "table" then
			for _, n in ipairs(doc.nodes) do
				if is_real_honk_node(n) then
					local lat, st = parse_honk_health(n)
					add_node(tostring(n.name), n.protocol and tostring(n.protocol) or "", lat, st)
				end
			end
		end
		if info.clash_api ~= "" and (#nodes == 0 or port_listening_9090()) then
			collect_clash_nodes(info.clash_api, info.secret, add_node)
		end
	elseif (info.engine == "openclash" or info.engine == "mihomo" or info.engine == "singbox") and info.clash_api ~= "" then
		collect_clash_nodes(info.clash_api, info.secret, add_node)
	end

	for _, item in ipairs(nodes) do
		local rec = by_name[item.name]
		if rec then item.latency_ms, item.protocol, item.state = rec.latency_ms, rec.protocol, rec.state end
	end
	_health_cache = { ts = now, engine = info.engine, by_name = by_name, nodes = nodes }
	if ck and _req_cache.health then _req_cache.health[ck] = { by_name = by_name, nodes = nodes } end
	return by_name, nodes
end

function M.fetch_group_now(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {} end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.group_now and _req_cache.group_now[ck] ~= nil then return _req_cache.group_now[ck] end

	local out = {}
	if info.engine == "honk" and info.api and info.api ~= "" then
		local meta = load_honk_meta(info, false)
		for gname, g in pairs(meta.group_by_name) do
			local sel_id = type(g) == "table" and type(g.selection) == "table" and (g.selection.tcp_member_id or g.selection.udp_member_id) or nil
			if sel_id and tostring(sel_id) ~= "" then
				local sid = tostring(sel_id)
				local leaf = resolve_honk_member(meta, sid, "tcp", 0, {})
				if leaf ~= "" then out[gname] = leaf
				elseif type(meta.group_by_id[sid]) == "table" and meta.group_by_id[sid].name then out[gname] = tostring(meta.group_by_id[sid].name) end
			end
		end
	elseif info.clash_api and info.clash_api ~= "" then
		local cdoc = fetch_json(info.clash_api .. "/proxies", info.secret, 2)
		if type(cdoc) == "table" and type(cdoc.proxies) == "table" then
			local proxies = cdoc.proxies
			local function resolve_clash_now(name, depth, seen)
				if not name or name == "" or depth > 8 or seen[name] then return "" end
				seen[name] = true
				local p = proxies[name]
				if type(p) == "table" and p.now and tostring(p.now) ~= "" then
					local nxt = tostring(p.now)
					local leaf = resolve_clash_now(nxt, depth + 1, seen)
					return leaf ~= "" and leaf or nxt
				end
				return name
			end
			for gname, p in pairs(proxies) do
				if type(p) == "table" and p.now and tostring(p.now) ~= "" then
					local gn, first = tostring(gname), tostring(p.now)
					local leaf = resolve_clash_now(first, 0, { [gn] = true })
					out[gn] = leaf ~= "" and leaf or first
				end
			end
		end
	end
	if ck and _req_cache.group_now then _req_cache.group_now[ck] = out end
	return out
end

function M.fetch_group_names(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {} end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.group_names and _req_cache.group_names[ck] ~= nil then return _req_cache.group_names[ck] end

	local out, seen = {}, {}
	local function add_group(name)
		if type(name) ~= "string" then return end
		local g = trim(name)
		if g == "" or #g > 128 or g:find("[\r\n%z]") or P.GROUP_SKIP[g:upper()] or seen[g] then return end
		seen[g] = true
		out[#out + 1] = g
	end

	if info.engine == "honk" and info.api and info.api ~= "" then
		local gdoc = fetch_json(info.api .. "/api/v1/groups", info.secret, 2)
		if type(gdoc) == "table" then
			for _, g in ipairs(type(gdoc.groups) == "table" and gdoc.groups or gdoc) do
				if type(g) == "table" and type(g.name) == "string" then add_group(g.name)
				elseif type(g) == "string" then add_group(g) end
			end
		end
	elseif info.clash_api and info.clash_api ~= "" then
		local cdoc = fetch_json(info.clash_api .. "/proxies", info.secret, 2)
		if type(cdoc) == "table" and type(cdoc.proxies) == "table" then
			for gname, p in pairs(cdoc.proxies) do
				if type(p) == "table" and (type(p.all) == "table" or P.CLASH_GROUP_TYPES[tostring(p.type or "")]) then
					add_group(tostring(gname))
				end
			end
		end
	end
	table.sort(out)
	if ck and _req_cache.group_names then _req_cache.group_names[ck] = out end
	return out
end

function M.fetch_clash_rule_providers(info)
	info = info or M.detect(false)
	if not info or not info.clash_api or info.clash_api == "" then return nil end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.providers and _req_cache.providers[ck] ~= nil then return _req_cache.providers[ck].val end
	local doc = fetch_json(info.clash_api .. "/providers/rules", info.secret, 2)
	local provs = (type(doc) == "table" and type(doc.providers) == "table") and doc.providers or nil
	if ck and _req_cache.providers then _req_cache.providers[ck] = { val = provs } end
	return provs
end

function M.fetch_clash_version(info)
	info = info or M.detect(false)
	if not info or not info.clash_api or info.clash_api == "" then return nil end
	local ck = _req_cache and info_key(info) or nil
	if ck and _req_cache.version and _req_cache.version[ck] ~= nil then return _req_cache.version[ck].val end
	local doc = fetch_json(info.clash_api .. "/version", info.secret, 2)
	if ck and _req_cache.version then _req_cache.version[ck] = { val = doc } end
	return doc
end

local function parse_api_error(resp, code)
	if resp and resp ~= "" then
		local doc = parse_json_table(resp)
		if doc then
			local m = doc.error or doc.message
			if type(m) == "table" and m.message then m = m.message end
			if type(m) == "string" and m ~= "" then return m end
		end
		if #resp <= 160 then return resp end
	end
	return "HTTP " .. tostring(code or "000")
end

local function select_via_clash(clash_api, secret, gname, nname)
	local code, resp = put_json(clash_api .. "/proxies/" .. url_encode(gname), secret, { name = nname }, 3)
	if code == "200" or code == "204" then M.invalidate_meta(); return true, "ok" end
	return false, parse_api_error(resp, code)
end

function M.select_node(info, group_name, node_name)
	if type(group_name) ~= "string" or type(node_name) ~= "string" then return false, "invalid group or node" end
	local gname, nname = trim(group_name), trim(node_name)
	if gname == "" or #gname > 128 or gname:find("[\r\n%z]") then return false, "invalid group" end
	if nname == "" or #nname > 128 or nname:find("[\r\n%z]") then return false, "invalid node" end
	info = info or M.detect(false)
	if not info or info.engine == "none" then return false, "proxy engine not running" end

	local has_clash = info.clash_api and info.clash_api ~= ""
	if info.engine == "honk" then
		if not info.api or info.api == "" then
			if has_clash then return select_via_clash(info.clash_api, info.secret, gname, nname) end
			return false, "honk api unavailable"
		end
		local meta = load_honk_meta(info, true)
		local grp = meta.group_by_name[gname] or meta.group_by_lower[gname:lower()]
		if not grp or not grp.id then
			if has_clash then return select_via_clash(info.clash_api, info.secret, gname, nname) end
			return false, "group not found: " .. gname
		end
		local gid = tostring(grp.id)
		local member_id = meta.node_id_by_name[nname] or meta.node_id_by_lower[nname:lower()]
		if not member_id then
			local ng = meta.group_by_name[nname] or meta.group_by_lower[nname:lower()]
			if ng and ng.id then member_id = tostring(ng.id) end
		end
		if not member_id then
			local gdetail = fetch_json(info.api .. "/api/v1/groups/" .. url_encode(gid), info.secret, 2)
			if type(gdetail) == "table" and type(gdetail.members) == "table" then
				local nlow = nname:lower()
				for _, mem in ipairs(gdetail.members) do
					if type(mem) == "table" and mem.id and mem.name then
						local mn = tostring(mem.name)
						if mn == nname or mn:lower() == nlow then member_id = tostring(mem.id); break end
					end
				end
			end
		end
		if not member_id or member_id == "" then
			if has_clash then return select_via_clash(info.clash_api, info.secret, gname, nname) end
			return false, "node not found: " .. nname
		end
		local code, resp = put_json(info.api .. "/api/v1/groups/" .. url_encode(gid) .. "/selection", info.secret, { member_id = member_id, network = "both" }, 3)
		if code == "200" or code == "204" then M.invalidate_meta(); return true, "ok" end
		if code == "000" and has_clash then return select_via_clash(info.clash_api, info.secret, gname, nname) end
		return false, parse_api_error(resp, code)
	end

	if has_clash then return select_via_clash(info.clash_api, info.secret, gname, nname) end
	return false, "clash api unavailable"
end

return M
