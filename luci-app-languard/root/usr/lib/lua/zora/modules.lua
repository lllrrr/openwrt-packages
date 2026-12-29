-- zora/modules.lua — Capability discovery & 7 boutique console modules
--
-- Pure Lua 5.1 (no bitwise ops, zero flash churn on hot probes,
-- PID-scoped temp files, atomic writes via zora.json).

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"

local M, D = {}, {}
local PATHS = {
	CAPS_CACHE = "/tmp/zora-caps-cache.json", DNS_IPS = "/tmp/zora-dns-ips.json",
	DNS_CLS_CACHE = "/tmp/zora-dns-cls-cache.json", WAN_PULSE = "/tmp/zora-wan-pulse.json",
	WAN_PULSE_PERSIST = "/etc/zora/wan_pulse.json",
	WAN_PULSE_MINS_TMP = "/tmp/zora-wan-pulse-mins.json",
	WAN_PULSE_MINCUR_TMP = "/tmp/zora-wan-pulse-mincur.json",
	WAN_PULSE_MINS_FILE = "/etc/zora/wan_pulse_mins.json",
	WAN_TARGET = "/tmp/zora-wan-target.json", LAN_CACHE = "/tmp/zora-lan.json",
	AUTODIR_DRY = "/tmp/zora-autodirect-dry.log",
}
local WAN_PULSE_FLUSH_SEC, WAN_PULSE_MAX_SAMPLES = 900, 120

-- Holds optional zora.util handle, internal helpers & per-request snapshot cache
-- (keeps top-level locals well below Lua 5.1's 200-local limit).
local H = { orig_sys_exec = sys.exec, snap = nil }
do
	local ok_u, um = pcall(require, "zora.util")
	if ok_u and type(um) == "table" then H.util = um end
	local ok_n, nm = pcall(require, "zora.net")
	if ok_n and type(nm) == "table" then H.netm = nm end
end

local function empty_tbl() return {} end
local function nil_fn() return nil end
local function sdir() return D.STATE_DIR or "/etc/zora" end
local function trim(s)
	if D.trim then return D.trim(s) end
	if H.util and H.util.trim then return H.util.trim(s) end
	return (tostring(s or ""):match("^%s*(.-)%s*$"))
end
local function shq(v) return (D.shq or (H.util and H.util.shq) or jsonm.shq)(v) end
local function read_all(path)
	if D.read_all then return D.read_all(path) end
	if H.util and H.util.read_all then return H.util.read_all(path) end
	local f = io.open(path, "r")
	if not f then return nil end
	local raw = f:read("*a"); f:close(); return raw
end
local function load_json_map(path, shape) return (D.load_json_map or jsonm.load)(path, shape) end
local function save_json_map(path, tbl)
	local r = (D.save_json_map or jsonm.save)(path, tbl)
	if jsonm and jsonm.invalidate_cache then jsonm.invalidate_cache(path) end
	return r
end
local function ok(tbl)
	if D.ok then return D.ok(tbl) end
	tbl = (H.util and H.util.ok) and H.util.ok(tbl) or (tbl or {})
	tbl.success, tbl.running = true, true; return tbl
end
local function err(msg)
	if D.err then return D.err(msg) end
	local r = (H.util and H.util.err and msg ~= nil) and H.util.err(msg) or { success = false, error = msg }
	r.running = true; return r
end
local function chmod_644(path)
	if H.util and H.util.chmod_644 then return H.util.chmod_644(path) end
	local okc, r = pcall(fs.chmod, path, "644")
	if not okc or not r then os.execute("chmod 644 " .. shq(path) .. " >/dev/null 2>&1") end
end
local function get_proxy()
	if D.proxy then return D.proxy end
	local pm = require "zora.proxy"
	pm.setup({ shq = shq, read_all = read_all, trim = trim, load_json_map = load_json_map, save_json_map = save_json_map })
	D.proxy = pm; return pm
end

function M.setup(deps) D = deps or {}; H.snap = nil; H.wp_mcur = nil; H.honk_groups_cache = nil end
function H.exec(cmd) return (D.exec or sys.exec)(cmd) end
function H.is_real_exec()
	return (not D.mock_exec) and (not D.exec or D.exec == H.orig_sys_exec) and (sys.exec == H.orig_sys_exec)
end
function H.uci_get_path(path)
	if H.is_real_exec() and H.util and H.util.uci_get_path then
		local ok_g, v, uerr = pcall(H.util.uci_get_path, path)
		if ok_g and uerr ~= "no_uci" then return trim(v or "") end
	end
	return trim(H.exec("uci -q get " .. path .. " 2>/dev/null") or "")
end
function H.proc_running_name(name)
	if H.is_real_exec() and H.util and H.util.proc_find then
		local ok_p, pids = pcall(H.util.proc_find, function(_, cmd, comm)
			if comm == name then return true end
			if type(cmd) ~= "string" or cmd == "" then return false end
			local a0 = cmd:match("^([^%z%s]+)") or ""
			return (a0:match("([^/]+)$") or a0) == name
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	return trim(H.exec("pidof " .. shq(name) .. " 2>/dev/null") or "") ~= ""
end
function H.load_json_cached(path, def_fn)
	if D.load_json_cached then return D.load_json_cached(path, def_fn) end
	if D.load_json_map and D.load_json_map ~= jsonm.load then return D.load_json_map(path, def_fn) end
	if jsonm and jsonm.load_cached then return jsonm.load_cached(path, def_fn) end
	return load_json_map(path, def_fn)
end
function H.cached_json(path, def_fn)
	if H.snap and H.snap.json then
		local hit = H.snap.json[path]
		if hit ~= nil then return hit.val end
		local v = H.load_json_cached(path, def_fn); H.snap.json[path] = { val = v }; return v
	end
	return H.load_json_cached(path, def_fn)
end
function H.get_devices_lite()
	if H.snap and H.snap.devs ~= nil then return H.snap.devs end
	local devs = D.collect_devices_lite and D.collect_devices_lite() or {}
	if H.snap then H.snap.devs = devs end; return devs
end
function H.get_apps()
	if H.snap and H.snap.apps_loaded then return H.snap.apps end
	local apps = D.load_apps and D.load_apps() or nil
	if H.snap then H.snap.apps, H.snap.apps_loaded = apps, true end; return apps
end
function H.apps_sig()
	local sd = sdir()
	local apath, ipath = sd .. "/apps.json", D.APPIPS_FILE or (sd .. "/app_ips.json")
	local st1 = fs.stat(apath)
	if type(st1) ~= "table" then return nil end
	local st2 = fs.stat(ipath)
	return apath .. "|" .. tostring(st1.mtime or 0) .. ":" .. tostring(st1.size or 0) .. "|" .. ipath .. "|"
		.. tostring((type(st2) == "table" and st2.mtime) or 0) .. ":" .. tostring((type(st2) == "table" and st2.size) or 0)
end
function H.count_keys(t)
	if type(t) ~= "table" then return 0 end
	local n = 0; for _ in pairs(t) do n = n + 1 end; return n
end
function H.take_n(arr, n)
	local out = {}; for i = 1, math.min(n, #arr) do out[i] = arr[i] end; return out
end
function H.index_devices(field, lower)
	local map = {}
	for _, dv in ipairs(H.get_devices_lite()) do local k = dv[field]; if k then map[lower and k:lower() or k] = dv end end
	return map
end
function H.read_mem_mb()
	local mf = io.open("/proc/meminfo", "r")
	if not mf then return 0 end
	local first = mf:read("*l") or ""; mf:close()
	return math.floor((tonumber(first:match("(%d+)")) or 0) / 1024)
end
function H.atomic_write_text(path, content)
	local tmp = path .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w"); if not f then return false, "open" end
	local okw, okc = f:write(content), f:close()
	if not okw or okc == false or not os.rename(tmp, path) then os.remove(tmp); return false, "rename" end
	return true
end
function H.parse_json_obj(raw, max_len, bad_msg, json_msg, reject_arr, arr_msg)
	local p = raw
	if type(p) == "string" then
		if p == "" or #p > max_len then return nil, bad_msg end
		local okp, parsed = pcall(jsonc.parse, p)
		if not okp or type(parsed) ~= "table" then return nil, json_msg end
		p = parsed
	end
	if type(p) ~= "table" then return nil, arr_msg or bad_msg end
	if reject_arr and #p > 0 then return nil, arr_msg or json_msg end
	return p
end
function H.clean_geo_ip(ip)
	if type(ip) ~= "string" then return "" end
	local s = trim(ip)
	if s == "" then return "" end
	local v6 = s:match("^%[([^%]]+)%]")
	if v6 then s = v6 else
		local v4 = s:match("^(%d+%.%d+%.%d+%.%d+):%d+$")
		if v4 then s = v4 end
	end
	s = s:gsub("/%d+$", ""):gsub("%%.*$", "")
	return trim(s)
end
function H.extract_ep_ip(ep)
	if type(ep) ~= "string" then return "" end
	local s = trim(ep)
	if s == "" or s == "(none)" then return "" end
	local v6 = s:match("^%[([^%]]+)%]:%d+$") or s:match("^%[([^%]]+)%]$")
	if v6 then return v6 end
	local v4 = s:match("^(%d+%.%d+%.%d+%.%d+):%d+$") or s:match("^(%d+%.%d+%.%d+%.%d+)$")
	if v4 then return v4 end
	if s:find(":", 1, true) and s:match("^[0-9a-fA-F:]+$") then return s end
	return ""
end
function H.is_private_or_special(ip)
	if type(ip) ~= "string" or ip == "" then return true end
	if ip:find(":", 1, true) then
		local s = ip:gsub("^%[", ""):gsub("%]$", ""):gsub("/%d+$", ""):gsub("%%.*$", ""):lower()
		local mapped = s:match("^::ffff:(%d+%.%d+%.%d+%.%d+)$")
		if mapped then return H.is_private_or_special(mapped) end
		if s == "" or s == "::" or s == "::1" or not s:match("^[0-9a-f:]+$") or s:find(":::", 1, true) then return true end
		if not s:find("::", 1, true) then
			local _, colons = s:gsub(":", "")
			if colons ~= 7 then return true end
		end
		local first = s:match("^([0-9a-f]+):")
		if not first or #first > 4 then return true end
		local h = tonumber(first, 16)
		if not h or h == 0 or (h >= 0xfe80 and h <= 0xfebf) or (h >= 0xfc00 and h <= 0xfdff) or h >= 0xff00 then return true end
		return false
	end
	local a, b = ip:match("^(%d+)%.(%d+)%."); a, b = tonumber(a), tonumber(b)
	if not a or not b then return true end
	return a == 10 or a == 127 or a == 0 or a >= 224 or (a == 192 and b == 168)
		or (a == 172 and b >= 16 and b <= 31) or (a == 100 and b >= 64 and b <= 127) or (a == 169 and b == 254)
end
function H.valid_ingress_peer(peer_ip, r_ip_or_topo, self_ip)
	if type(peer_ip) ~= "string" or peer_ip == "" then return false end
	if type(r_ip_or_topo) == "table" then
		if type(r_ip_or_topo.router_ips) == "table" and r_ip_or_topo.router_ips[peer_ip] == true then return false end
		if type(r_ip_or_topo.primary_ip) == "string" and peer_ip == r_ip_or_topo.primary_ip then return false end
	elseif type(r_ip_or_topo) == "string" and r_ip_or_topo ~= "" and peer_ip == r_ip_or_topo then
		return false
	end
	if self_ip and self_ip ~= "" and peer_ip == self_ip then return false end
	local a, b = peer_ip:match("^(%d+)%.(%d+)%.")
	a, b = tonumber(a), tonumber(b)
	if not a or not b then return false end
	return a ~= 0 and a ~= 127 and a < 224 and not (a == 169 and b == 254)
end
function H.clean_dev(d)
	if type(d) ~= "string" then return nil end
	d = trim(d):match("^([^%s]+)")
	if not d or d == "" or not d:match("^[%w%-%._]+$") then return nil end
	return d
end
function H.get_lan_topo(now)
	if H.snap and type(H.snap.lan_topo) == "table" then return H.snap.lan_topo end
	now = tonumber(now) or (D.now_fn and D.now_fn()) or os.time()
	local topo = nil
	if D.lan_topology ~= nil then
		local src = (type(D.lan_topology) == "function") and D.lan_topology(now) or D.lan_topology
		if type(src) == "table" then
			if type(src.subnets) == "table" and type(src.router_ips) == "table" and type(src.devs) == "table" then
				topo = src
			elseif H.netm and H.netm.build_lan_topology then
				local list = (type(src.subnets) == "table") and src.subnets or src
				topo = H.netm.build_lan_topology(list, { ts = now })
				if type(src.router_ips) == "table" then
					for ip, v in pairs(src.router_ips) do if v == true then topo.router_ips[ip] = true end end
				end
			end
		end
	end
	if not topo and D.load_json_map and D.load_json_map ~= jsonm.load then
		local c = H.cached_json(PATHS.LAN_CACHE, nil_fn)
		if type(c) == "table" and c.ts and (now - (tonumber(c.ts) or 0)) < 60 then
			if type(c.subnets) == "table" and #c.subnets > 0 and H.netm and H.netm.build_lan_topology then
				topo = H.netm.build_lan_topology(c.subnets, { ts = tonumber(c.ts) or now })
				if type(c.router_ips) == "table" then
					for ip, v in pairs(c.router_ips) do if v == true then topo.router_ips[ip] = true end end
				end
			elseif type(c.ip) == "string" and c.ip ~= "" and H.netm and H.netm.build_lan_topology then
				topo = H.netm.build_lan_topology({ { dev = c.dev or "br-lan", ip = c.ip, plen = tonumber(c.plen) or 24 } }, { ts = tonumber(c.ts) or now })
			end
		end
	end
	if not topo and H.netm and H.netm.get_lan_topology then
		local ok_t, t = pcall(H.netm.get_lan_topology, now)
		if ok_t and type(t) == "table" and type(t.subnets) == "table" and #t.subnets > 0 then
			topo = t
		end
	end
	if not topo then
		local dev = "br-lan"
		local ip = (not H.is_real_exec() and H.uci_get_path("network.lan.ipaddr"):match("(%d+%.%d+%.%d+%.%d+)")) or "192.168.1.1"
		local p = ip:match("^(%d+%.%d+%.%d+%.)") or "192.168.1."
		if H.netm and H.netm.build_lan_topology then
			topo = H.netm.build_lan_topology({ { dev = dev, ip = ip, plen = 24 } }, { ts = now })
		else
			topo = {
				v = 2, ts = now, devs = { dev }, dev_set = { [dev] = true },
				router_ips = { [ip] = true }, primary_dev = dev, primary_ip = ip, primary_prefix = p,
				subnets = {},
			}
		end
	end
	if H.snap then H.snap.lan_topo = topo end
	return topo
end
function H.detect_lan_dev()
	local topo = H.get_lan_topo()
	if type(topo) == "table" then
		if type(topo.primary_dev) == "string" and topo.primary_dev ~= "" then return topo.primary_dev end
		if type(topo.devs) == "table" and type(topo.devs[1]) == "string" and topo.devs[1] ~= "" then return topo.devs[1] end
	end
	return "br-lan"
end
function H.detect_wan_dev()
	local rf = io.open("/proc/net/route", "r")
	if rf then
		local first = true
		for line in rf:lines() do
			if first then first = false
			else
				local iface, dest, flags = line:match("^(%S+)%s+(%x+)%s+%x+%s+(%x+)")
				if iface and dest == "00000000" and flags and ((tonumber(flags, 16) or 0) % 2) == 1 then
					local d = H.clean_dev(iface)
					if d and d ~= "lo" then rf:close(); return d end
				end
			end
		end
		rf:close()
	end
	if H.util and H.util.uci_get_path then
		local ok1, v1 = pcall(H.util.uci_get_path, "network.wan.device")
		local d1 = ok1 and H.clean_dev(v1) or nil
		if d1 and d1 ~= "lo" then return d1 end
		local ok2, v2 = pcall(H.util.uci_get_path, "network.wan.ifname")
		local d2 = ok2 and H.clean_dev(v2) or nil
		if d2 and d2 ~= "lo" then return d2 end
	end
	if fs.access("/sys/class/net/pppoe-wan") ~= nil then return "pppoe-wan" end
	return "eth1"
end
function H.get_lan_info(now)
	if H.snap and H.snap.lan_ip and H.snap.lan_prefix then return H.snap.lan_ip, H.snap.lan_prefix end
	local topo = H.get_lan_topo(now)
	local ip = (type(topo) == "table" and type(topo.primary_ip) == "string" and topo.primary_ip ~= "") and topo.primary_ip
		or (type(topo) == "table" and type(topo.subnets) == "table" and topo.subnets[1] and topo.subnets[1].ip)
		or "192.168.1.1"
	local p = (type(topo) == "table" and type(topo.primary_prefix) == "string" and topo.primary_prefix ~= "") and topo.primary_prefix
		or ip:match("^(%d+%.%d+%.%d+%.)") or "192.168.1."
	if H.snap then H.snap.lan_ip, H.snap.lan_prefix = ip, p end
	return ip, p
end
function H.split_fields(line, sep)
	local out = {}; for v in (tostring(line or "") .. sep):gmatch("([^" .. sep .. "]*)" .. sep) do out[#out + 1] = v end; return out
end
function H.geo_fields(ip, map_cn)
	if not D.geo_lookup then return "", "", "", "" end
	local cip = H.clean_geo_ip(ip)
	if cip == "" or H.is_private_or_special(cip) then return "", "", "", "" end
	local g = D.geo_lookup(cip); if type(g) ~= "string" or g == "" or g:match("^Reserved") then return "", "", "", "" end
	local parts = H.split_fields(g, "|")
	local ctry, prov, city, isp, iso = trim(parts[1] or ""), trim(parts[2] or ""), trim(parts[3] or ""), trim(parts[4] or ""), trim(parts[5] or "")
	local cc = ""
	if iso ~= "" and iso ~= "0" then cc = iso elseif map_cn ~= false and ctry == "中国" then cc = "CN" elseif ctry ~= "" and ctry ~= "0" then cc = ctry end
	return cc, (prov == "0" and "" or prov), (city == "0" and "" or city), (isp == "0" and "" or isp)
end
function H.geo_country(ip) local cc = H.geo_fields(ip, false); return cc end
function H.geo_short(ip)
	local cip = H.clean_geo_ip(ip)
	if cip == "" or H.is_private_or_special(cip) then return "" end
	if type(D.geo_short) == "function" then
		local r = D.geo_short(cip)
		return (type(r) == "string") and trim(r) or ""
	end
	local cc, prov, city, isp = H.geo_fields(cip, false)
	if isp == "内网IP" then isp = "" end
	local place = ""
	if cc == "CN" or cc == "中国" then
		if prov ~= "" and city ~= "" then
			if prov == city or city:sub(1, #prov) == prov then place = city
			elseif prov:sub(1, #city) == city then place = prov
			else place = prov .. "/" .. city end
		elseif prov ~= "" then place = prov
		elseif city ~= "" then place = city
		else place = cc end
	elseif cc ~= "" then
		place = cc
	elseif prov ~= "" and city ~= "" then
		place = (prov == city) and city or (prov .. "/" .. city)
	elseif prov ~= "" then
		place = prov
	elseif city ~= "" then
		place = city
	end
	if place ~= "" and isp ~= "" and isp ~= place then return place .. " · " .. isp end
	if place ~= "" then return place end
	return isp
end
function H.valid_domain_token(t)
	return type(t) == "string" and #t >= 1 and #t <= 128 and not t:find("..", 1, true)
		and (t:match("^[A-Za-z0-9]$") ~= nil or t:match("^[A-Za-z0-9][A-Za-z0-9%.%-]*[A-Za-z0-9]$") ~= nil)
end
function H.valid_safe_target(t) return type(t) == "string" and #t >= 1 and #t <= 128 and not t:find("[%s%c\"';{}]") end
function H.is_finite_num(v) local n = tonumber(v); if not n or n ~= n or n >= math.huge or n <= -math.huge then return nil end; return n end
function H.clamp_num(v, lo, hi, def, as_int)
	local n = H.is_finite_num(v); if not n then return def end
	if as_int then n = math.floor(n) end; if n < lo then return lo elseif n > hi then return hi end; return n
end

-- ---------- 1. Capability Discovery ----------

function H.probe_shell_caps(force)
	local now = os.time()
	if not force then
		local c = H.cached_json(PATHS.CAPS_CACHE, nil_fn)
		if c and c.ts then
			local age = now - (tonumber(c.ts) or 0)
			if age >= 0 and age < 30 then return c end
		end
	end
	local has_tcpdump = fs.access("/usr/sbin/tcpdump") ~= nil or fs.access("/usr/bin/tcpdump") ~= nil
		or sys.call("command -v tcpdump >/dev/null 2>&1") == 0
	local has_wg_native = (fs.access("/sys/class/net/wg0") ~= nil)
		or (fs.access("/etc/wg-home/wg0.conf") ~= nil)
		or (fs.access("/etc/init.d/wg-go") ~= nil)
		or (fs.access("/usr/bin/wireguard-go") ~= nil)
		or ((fs.access("/usr/bin/wg") ~= nil) and (H.uci_get_path("network.wg0") ~= ""))
	local res = {
		ts = now, qosmate = (sys.call("nft list table inet dscptag >/dev/null 2>&1") == 0),
		wg_home = has_wg_native or (fs.access("/etc/wg-home/config.json") ~= nil) or H.proc_running_name("sing-box"),
		lucky = H.proc_running_name("lucky"), has_tcpdump = has_tcpdump,
		tcpdump_running = has_tcpdump and H.proc_running_name("tcpdump"),
	}
	save_json_map(PATHS.CAPS_CACHE, res)
	return res
end

function H.any_file(paths)
	for i = 1, #paths do
		if fs.access(paths[i]) ~= nil then return true end
	end
	return false
end

function H.has_jq()
	return H.any_file({ "/usr/bin/jq", "/bin/jq", "/usr/local/bin/jq", "/opt/homebrew/bin/jq" })
end

function H.strip_yaml_scalar(v)
	v = trim(v or "")
	if v == "" then return "" end
	local q = v:sub(1, 1)
	if q == "'" or q == '"' then
		local inner = v:match("^" .. q .. "(.-)" .. q)
		return inner and trim(inner) or ""
	end
	return trim(v:gsub("%s+#.*$", ""))
end

function H.find_yaml_provider_path(p_info, prov_name)
	if type(prov_name) ~= "string" or prov_name == "" then return "" end
	local pm = get_proxy()
	local cands, seen = {}, {}
	local function add(p)
		if type(p) == "string" and p ~= "" and not seen[p] then seen[p] = true; cands[#cands + 1] = p end
	end
	if type(p_info) == "table" and type(p_info.config_path) == "string" then add(p_info.config_path) end
	if pm and type(pm.find_mihomo_config) == "function" then add(pm.find_mihomo_config()) end
	add("/etc/nikki/run/config.yaml")
	add("/etc/mihomo/config.yaml")
	add("/etc/mihomo/config.yml")
	add("/var/run/mihomo/config.yaml")
	if type(p_info) == "table" and p_info.engine == "openclash" then
		add(H.uci_get_path("openclash.config.config_path"))
	end
	local want_low = prov_name:lower()
	for _, cfg_path in ipairs(cands) do
		local raw = read_all(cfg_path)
		if type(raw) == "string" and raw ~= "" then
			local in_rp, in_item, item_indent = false, false, 0
			for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
				local clean = line:gsub("\r$", "")
				if clean:match("^%s*$") or clean:match("^%s*#") then
					-- skip blanks and comments
				else
					local ind = #(clean:match("^(%s*)") or "")
					if ind == 0 then
						in_rp = (clean:match("^rule%-providers%s*:") ~= nil)
						in_item, item_indent = false, 0
					elseif in_rp then
						if in_item then
							if ind <= item_indent then
								in_item, item_indent = false, 0
							else
								local pv = clean:match("^%s+path%s*:%s*(.*)$")
								if pv then
									local parsed = H.strip_yaml_scalar(pv)
									if parsed ~= "" then return parsed end
								end
							end
						end
						if not in_item then
							local k = clean:match("^%s+([^:%s]+)%s*:")
							if k then
								k = H.strip_yaml_scalar(k)
								if k == prov_name or k:lower() == want_low then
									in_item, item_indent = true, ind
								end
							end
						end
					end
				end
			end
		end
	end
	return ""
end

function H.json_quote_str(s)
	local ok_j, enc = pcall(jsonc.stringify, tostring(s or ""))
	if ok_j and type(enc) == "string" and enc:sub(1, 1) == '"' and enc:sub(-1) == '"' then
		return enc
	end
	local esc = tostring(s or ""):gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\b", "\\b"):gsub("\f", "\\f"):gsub("\n", "\\n"):gsub("\r", "\\r"):gsub("\t", "\\t"):gsub("[%c]", function(c)
		return string.format("\\u%04x", string.byte(c))
	end)
	return '"' .. esc .. '"'
end

function H.write_curl_auth_cfg(secret)
	if type(secret) ~= "string" or secret == "" then return "", nil end
	H.curl_cfg_seq = (H.curl_cfg_seq or 0) + 1
	local pid = tostring((nixio and nixio.getpid) and nixio.getpid() or 0)
	local cfg_path = "/tmp/zora-mod-auth." .. pid .. "." .. tostring(H.curl_cfg_seq) .. ".cfg"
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

function H.normalize_mihomo_behavior(beh)
	local b = trim(tostring(beh or "")):lower()
	if b == "domain" or b == "classical" then return b end
	return nil, b
end

function H.normalize_mihomo_format(fmt, path)
	local p_low = trim(tostring(path or "")):lower()
	if p_low:match("%.mrs$") then
		local rf = trim(tostring(fmt or "")):lower()
		return nil, (rf ~= "" and rf or ".mrs")
	end
	local f = trim(tostring(fmt or "")):lower()
	if f == "yaml" or f == "yml" or f == "yamlrule" then return "yaml" end
	if f == "text" or f == "textrule" then return "text" end
	if f == "" then
		if p_low:match("%.yaml$") or p_low:match("%.yml$") then return "yaml" end
		if p_low:match("%.txt$") or p_low:match("%.list$") then return "text" end
		return nil, "unknown"
	end
	return nil, f
end

function H.find_singbox_rule_set(p_info, want_name)
	local pm = get_proxy()
	local cands, seen = {}, {}
	local function add(p)
		if type(p) == "string" and p ~= "" and not p:lower():find("wg-home", 1, true) and not seen[p] then
			seen[p] = true; cands[#cands + 1] = p
		end
	end
	if type(p_info) == "table" and type(p_info.config_path) == "string" then add(p_info.config_path) end
	if pm and type(pm.singbox_config_candidates) == "function" then
		for _, cp in ipairs(pm.singbox_config_candidates() or {}) do add(cp) end
	elseif pm and type(pm.find_singbox_config) == "function" then
		add(pm.find_singbox_config())
	end
	add("/etc/sing-box/config.json")
	add("/var/run/homeproxy/sing-box-c.json")
	add("/var/run/sing-box/config.json")
	local want_low = tostring(want_name or "zora-autodirect"):lower()
	local aliases = { [want_low] = true, ["zora-autodirect"] = true, ["zora_autodirect"] = true, ["autodirect"] = true }
	for _, cfg_path in ipairs(cands) do
		local raw = read_all(cfg_path)
		if type(raw) == "string" and raw ~= "" then
			local ok_p, doc = pcall(jsonc.parse, raw)
			if ok_p and type(doc) == "table" and type(doc.route) == "table" and type(doc.route.rule_set) == "table" then
				local best = nil
				for _, rs in ipairs(doc.route.rule_set) do
					if type(rs) == "table" and tostring(rs.type or ""):lower() == "local" then
						local tag = trim(tostring(rs.tag or ""))
						local rpath = trim(tostring(rs.path or ""))
						local tlow = tag:lower()
						if tag ~= "" and (tlow == want_low or aliases[tlow] or rpath:find("/etc/zora/providers/", 1, true) ~= nil) then
							local fmt = trim(tostring(rs.format or "")):lower()
							if fmt == "" then fmt = rpath:match("%.srs$") and "binary" or "source" end
							local rec = { tag = tag, path = rpath, format = fmt }
							if tlow == want_low then return rec end
							if not best then best = rec end
						end
					end
				end
				if best then return best end
			end
		end
	end
	return nil
end

function H.parse_semver_ge_1_10(ver_str)
	if type(ver_str) ~= "string" or ver_str == "" then return false end
	local maj, min = ver_str:match("(%d+)%.(%d+)")
	maj, min = tonumber(maj), tonumber(min)
	if not maj or not min then return false end
	return maj > 1 or (maj == 1 and min >= 10)
end

function H.probe_autodirect_adapter(p_info)
	local eng = (type(p_info) == "table" and type(p_info.engine) == "string" and p_info.engine ~= "") and p_info.engine or "none"
	local lbl = (type(p_info) == "table" and type(p_info.label) == "string" and p_info.label ~= "") and p_info.label or eng
	if H.snap and type(H.snap.ad_info) == "table" and H.snap.ad_info.engine == eng then
		return H.snap.ad_info
	end

	local has_ad_script = (fs.access("/usr/sbin/zora-autodirect") ~= nil)
	local has_jq = H.has_jq()
	local ad_raw = H.cached_json(sdir() .. "/autodirect.json", empty_tbl)
	local ad_cfg = H.norm_autodirect_cfg(ad_raw)
	local raw_cfg_path = (type(ad_raw) == "table" and type(ad_raw.provider_path) == "string") and trim(ad_raw.provider_path) or ""
	local res = {
		engine = eng,
		engine_label = lbl,
		adapter = "none",
		writable = false,
		mounted = false,
		provider_name = "",
		provider_path = "",
		provider_format = "",
		mount_hint = "",
		reason = "",
		singbox_version = "",
		script_installed = has_ad_script,
		jq_installed = has_jq,
	}

	if eng == "none" then
		res.reason = "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核"
	elseif eng == "honk" then
		res.adapter = "honk_api"
		res.mounted = true
		res.provider_name = ad_cfg.target_group or "AutoDirect"
		res.provider_format = "dae"
		res.writable = (has_ad_script and has_jq) and true or false
		if not has_ad_script then res.reason = "未安装 /usr/sbin/zora-autodirect"
		elseif not has_jq then res.reason = "未安装 jq，AutoDirect 无法自动写入规则" end
	elseif eng == "mihomo" or eng == "openclash" then
		res.adapter = "mihomo_rule_provider"
		local want_name = (type(ad_cfg.provider_name) == "string" and ad_cfg.provider_name ~= "") and ad_cfg.provider_name or "zora-autodirect"
		local def_path = (type(ad_cfg.provider_path) == "string" and ad_cfg.provider_path ~= "") and ad_cfg.provider_path or "/etc/zora/providers/autodirect.yaml"
		local pm = get_proxy()
		local provs = (pm and type(pm.fetch_clash_rule_providers) == "function") and pm.fetch_clash_rule_providers(p_info) or nil
		local matched_name, matched_prov = nil, nil
		if type(provs) == "table" then
			local want_low = want_name:lower()
			local aliases = { [want_low] = true, ["zora-autodirect"] = true, ["zora_autodirect"] = true, ["autodirect"] = true }
			for pname, pv in pairs(provs) do
				if type(pv) == "table" and tostring(pv.vehicleType or ""):lower() == "file" then
					local pstr = tostring(pname)
					local plow = pstr:lower()
					if pstr == want_name or plow == want_low then
						matched_name, matched_prov = pstr, pv; break
					elseif not matched_name and aliases[plow] then
						matched_name, matched_prov = pstr, pv
					end
				end
			end
		end
		if matched_name and matched_prov then
			res.mounted = true
			res.provider_name = matched_name
			local rpath = (raw_cfg_path ~= "") and raw_cfg_path or trim(tostring(matched_prov.path or ""))
			if rpath == "" then rpath = H.find_yaml_provider_path(p_info, matched_name) end
			if rpath == "" then rpath = "/etc/zora/providers/autodirect.yaml" end
			res.provider_path = rpath
			local beh_ok, beh_raw = H.normalize_mihomo_behavior(matched_prov.behavior)
			local fmt_ok, fmt_raw = H.normalize_mihomo_format(matched_prov.format, rpath)
			res.provider_format = fmt_ok or fmt_raw or ""
			if not beh_ok or not fmt_ok then
				local db = beh_ok or ((beh_raw and beh_raw ~= "") and beh_raw or "unknown")
				local df = fmt_ok or ((fmt_raw and fmt_raw ~= "") and fmt_raw or "unknown")
				res.writable = false
				res.reason = "Unsupported Mihomo rule-provider behavior/format (behavior=" .. db .. ", format=" .. df .. "); only behavior=domain|classical and format=yaml|text are supported"
			elseif not H.valid_provider_path(rpath) then
				res.writable = false
				res.reason = "Provider path '" .. rpath .. "' is invalid or outside /etc/zora/providers/ (or is a symlink); move the provider file under /etc/zora/providers/"
			else
				res.writable = (has_ad_script and has_jq) and true or false
				if not has_ad_script then res.reason = "未安装 /usr/sbin/zora-autodirect"
				elseif not has_jq then res.reason = "未安装 jq，AutoDirect 无法自动写入规则" end
			end
		else
			res.mounted = false
			res.writable = false
			res.provider_name = want_name
			res.provider_path = def_path
			res.provider_format = "yaml"
			res.mount_hint = table.concat({
				"# Mihomo v1.19+: set SAFE_PATHS=/etc/zora/providers",
				"rule-providers:",
				"  " .. want_name .. ":",
				"    type: file",
				"    behavior: domain",
				"    format: yaml",
				"    path: " .. def_path,
				"",
				"rules:",
				"  - RULE-SET," .. want_name .. ",DIRECT",
			}, "\n")
			res.reason = "未在 " .. lbl .. " 中挂载文件型 rule-provider（" .. want_name .. "），当前仅提供兜底观测；请按提示挂载后即可零重启热写入"
		end
	elseif eng == "singbox" then
		res.adapter = "singbox_rule_set"
		local want_name = (type(ad_cfg.provider_name) == "string" and ad_cfg.provider_name ~= "") and ad_cfg.provider_name or "zora-autodirect"
		local def_path = (type(ad_cfg.provider_path) == "string" and ad_cfg.provider_path ~= "") and ad_cfg.provider_path or "/etc/zora/providers/autodirect.json"
		local pm = get_proxy()
		local sv = ""
		if pm and type(pm.fetch_clash_version) == "function" then
			local vdoc = pm.fetch_clash_version(p_info)
			if type(vdoc) == "table" and type(vdoc.version) == "string" then
				sv = vdoc.version:match("(%d+%.%d+[%.%d%-a-zA-Z]*)") or trim(vdoc.version)
			end
		end
		if sv == "" and H.is_real_exec() and fs.access("/usr/bin/sing-box") ~= nil then
			local raw_v = H.exec("sing-box version 2>/dev/null") or ""
			sv = raw_v:match("sing%-box%s+version%s+(%d+%.%d+[%.%d%-a-zA-Z]*)") or ""
		end
		res.singbox_version = sv
		local ver_ok = H.parse_semver_ge_1_10(sv)
		local rs = H.find_singbox_rule_set(p_info, want_name)
		local q_name = H.json_quote_str(want_name)
		local q_path = H.json_quote_str(def_path)
		local hint = table.concat({
			"{",
			'  "route": {',
			'    "rule_set": [',
			"      {",
			'        "type": "local",',
			'        "tag": ' .. q_name .. ",",
			'        "format": "source",',
			'        "path": ' .. q_path,
			"      }",
			"    ],",
			'    "rules": [',
			"      {",
			'        "rule_set": ' .. q_name .. ",",
			'        "outbound": "direct"',
			"      }",
			"    ]",
			"  }",
			"}",
		}, "\n")
		if sv ~= "" and not ver_ok then
			res.mounted = (rs ~= nil)
			res.writable = false
			res.provider_name = (rs and rs.tag ~= "" and rs.tag) or want_name
			res.provider_path = (raw_cfg_path ~= "") and raw_cfg_path or ((rs and rs.path ~= "" and rs.path) or def_path)
			res.provider_format = (rs and rs.format ~= "" and rs.format) or "source"
			res.mount_hint = rs and "" or hint
			res.reason = "sing-box " .. sv .. " < 1.10 does not support fsnotify auto-reload for local rule_set; upgrade to >= 1.10"
		elseif rs then
			res.mounted = true
			res.provider_name = (rs.tag ~= "" and rs.tag) or want_name
			res.provider_path = (raw_cfg_path ~= "") and raw_cfg_path or ((rs.path ~= "" and rs.path) or def_path)
			res.provider_format = (rs.format ~= "" and rs.format) or (res.provider_path:match("%.srs$") and "binary" or "source")
			if sv == "" or not ver_ok then
				res.writable = false
				res.reason = "Unable to determine sing-box version; sing-box >= 1.10 is required for fsnotify auto-reload of local rule_set"
			elseif not H.valid_provider_path(res.provider_path) then
				res.writable = false
				res.reason = "Provider path '" .. res.provider_path .. "' is invalid or outside /etc/zora/providers/ (or is a symlink); move the rule_set file under /etc/zora/providers/"
			elseif res.provider_format == "binary" and not H.any_file({ "/usr/bin/sing-box", "/usr/sbin/sing-box", "/usr/local/bin/sing-box" }) then
				res.writable = false
				res.reason = "未找到 sing-box 可执行文件，无法编译 .srs 二进制规则集"
			else
				res.writable = (has_ad_script and has_jq) and true or false
				if not has_ad_script then res.reason = "未安装 /usr/sbin/zora-autodirect"
				elseif not has_jq then res.reason = "未安装 jq，AutoDirect 无法自动写入规则" end
			end
		else
			res.mounted = false
			res.writable = false
			res.provider_name = want_name
			res.provider_path = def_path
			res.provider_format = "source"
			res.mount_hint = hint
			res.reason = "未在 sing-box 配置中挂载本地 rule_set（" .. want_name .. "），当前仅提供兜底观测；请按提示添加后即可零重启热写入"
		end
	else
		res.reason = "当前代理内核（" .. lbl .. "）不支持 AutoDirect 自动写入（仅提供兜底观测）"
	end

	if H.snap then H.snap.ad_info = res end
	return res
end

function H.build_caps_deps(p, sc, ad_info, dns_learn, domain_log, t_snap)
	local p_run = (p.engine ~= "none")
	local p_inst = p_run or H.any_file({
		"/etc/init.d/honk", "/usr/bin/honk",
		"/etc/init.d/openclash",
		"/usr/bin/sing-box", "/etc/init.d/sing-box",
		"/etc/init.d/homeproxy",
		"/etc/init.d/mihomo", "/etc/init.d/nikki",
		"/usr/bin/mihomo", "/etc/mihomo/config.yaml", "/etc/nikki/run/config.yaml",
	})
	local q_run = (sc.qosmate and true or false)
	local q_inst = q_run or H.any_file({ "/etc/init.d/qosmate", "/etc/config/qosmate", "/etc/qosmate.sh" })
	local l_run = (sc.lucky and true or false)
	local l_inst = l_run or H.any_file({ "/etc/init.d/lucky", "/usr/bin/lucky", "/etc/config/lucky" })
	local ad = type(ad_info) == "table" and ad_info or H.probe_autodirect_adapter(p)
	local has_ad_script = ad.script_installed and true or false
	local has_jq = ad.jq_installed and true or false
	local has_dl_script = (fs.access("/usr/sbin/zora-dnslearn") ~= nil)
	local geo_v4 = H.any_file({
		"/etc/zora/ipdb/ip2region_v4.xdb",
		"/etc/zora/ipdb/custom_v4.xdb",
		"/etc/config/lucky.daji/ipdb/ip2region_v4.xdb",
		"/usr/share/ip2region/ip2region_v4.xdb",
		"/etc/ip2region/ip2region_v4.xdb",
	})
	local geo_v6 = H.any_file({
		"/etc/zora/ipdb/ip2region_v6.xdb",
		"/etc/zora/ipdb/custom_v6.xdb",
		"/etc/config/lucky.daji/ipdb/ip2region_v6.xdb",
		"/usr/share/ip2region/ip2region_v6.xdb",
		"/etc/ip2region/ip2region_v6.xdb",
	})
	local wg_run, wg_inst, wg_eng = false, (sc.wg_home and true or false), ""
	if type(t_snap) == "table" and type(t_snap.providers) == "table" then
		for _, pr in ipairs(t_snap.providers) do
			if type(pr) == "table" and pr.id == "wireguard" then
				wg_run = pr.running and true or false
				wg_inst = wg_inst or (pr.installed and true or false)
				wg_eng = tostring(pr.engine or "")
				break
			end
		end
	end
	if not wg_run then
		wg_run = (fs.access("/sys/class/net/wg0") ~= nil)
			or (H.proc_running_name("wireguard-go") and true or false)
			or ((fs.access("/etc/wg-home/config.json") ~= nil) and (H.proc_running_name("sing-box") and true or false))
	end
	wg_inst = wg_inst or wg_run or H.any_file({
		"/usr/bin/wg", "/usr/bin/wireguard-go",
		"/etc/init.d/wg-go", "/etc/init.d/wg-home",
		"/etc/wg-home/wg0.conf", "/etc/wg-home/config.json",
	})
	local dm_run = H.proc_running_name("dnsmasq") and true or false
	local dm_inst = dm_run or H.any_file({ "/etc/init.d/dnsmasq", "/usr/sbin/dnsmasq" })
	local st3 = function(run, inst) return run and "running" or (inst and "stopped" or "missing") end
	local ad_st = ad.writable and "running"
		or ((p_run and (p.engine ~= "honk" or (has_ad_script and has_jq))) and "readonly" or "missing")
	return {
		proxy = {
			status = st3(p_run, p_inst),
			engine = p.engine,
			label = p.label,
		},
		qosmate = {
			status = st3(q_run, q_inst),
		},
		wg = {
			status = st3(wg_run, wg_inst),
			engine = wg_eng,
		},
		dns_learn = {
			status = st3(dns_learn and true or false, sc.has_tcpdump and has_dl_script),
			backend = (sc.has_tcpdump and has_dl_script) and "tcpdump" or "none",
			tcpdump_installed = sc.has_tcpdump and true or false,
		},
		autodirect = {
			status = ad_st,
			script_installed = has_ad_script,
			jq_installed = has_jq,
			proxy_engine = p.engine,
			adapter = ad.adapter,
			writable = ad.writable,
			mounted = ad.mounted,
			provider_name = ad.provider_name,
			provider_path = ad.provider_path,
			provider_format = ad.provider_format,
			mount_hint = ad.mount_hint,
			reason = ad.reason,
			singbox_version = ad.singbox_version,
		},
		geoip = {
			status = (geo_v4 or geo_v6) and "running" or "missing",
			v4 = geo_v4,
			v6 = geo_v6,
		},
		lucky = {
			status = st3(l_run, l_inst),
		},
		dnsmasq = {
			status = st3(dm_run, dm_inst),
			logqueries = domain_log and true or false,
		},
	}
end

function M.capabilities(force)
	if not force and H.snap and H.snap.caps then return H.snap.caps end
	local p, sc = get_proxy().detect(force), H.probe_shell_caps(force)
	local ad_info = H.probe_autodirect_adapter(p)
	local autodirect = ad_info.writable and true or false
	local autodirect_reason = ad_info.reason or ""

	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	local dns_learn, dns_learn_reason = false, ""
	if feat and feat.dns_learn == false then dns_learn_reason = "被动 DNS 学习已在功能模块中关闭"
	elseif not sc.has_tcpdump then dns_learn_reason = "tcpdump 未安装，被动 DNS 学习未启用"
	elseif fs.access("/usr/sbin/zora-dnslearn") == nil then dns_learn_reason = "zora-dnslearn 未安装，被动 DNS 学习未启用"
	else
		dns_learn = (sc.tcpdump_running or fs.access(PATHS.DNS_IPS) ~= nil) and true or false
		if not dns_learn then dns_learn_reason = "被动 DNS 学习进程未运行" end
	end

	local tunnels = {}
	local t_snap = D.tunnels_status and D.tunnels_status() or nil
	if type(t_snap) == "table" and type(t_snap.providers) == "table" then
		for _, pr in ipairs(t_snap.providers) do
			if type(pr) == "table" and type(pr.id) == "string" and pr.id ~= "" and (pr.installed or pr.running) then
				tunnels[#tunnels + 1] = pr.id
			end
		end
	end
	local domain_log = (H.uci_get_path("dhcp.@dnsmasq[0].logqueries") == "1")
	local mem_mb = H.read_mem_mb()
	local res = {
		proxy_engine = p.engine, proxy_label = p.label, proxy_active = (p.engine ~= "none"),
		autodirect = autodirect, autodirect_reason = autodirect_reason,
		dns_learn = dns_learn, dns_learn_reason = dns_learn_reason,
		domain_log = domain_log,
		qosmate = sc.qosmate and true or false, wg_home = sc.wg_home and true or false,
		lucky = sc.lucky and true or false, tunnels = tunnels, features = feat, mem_total_mb = mem_mb,
		recommend_full = (feat and feat.profile == "light" and mem_mb >= 512) and true or false,
	}
	res.deps = H.build_caps_deps(p, sc, ad_info, dns_learn, domain_log, t_snap)
	if H.snap then H.snap.caps = res end
	return res
end

-- ---------- 2. Module #1: Proxy Quota & Node Ledger ----------

H.NON_PROXY_OB = { [""] = true, direct = true, d1rect = true, autodirect = true, block = true, reject = true, dns = true, pass = true }
H.LEDGER_RANGES = { today = true, yesterday = true, ["7d"] = true, month = true, total = true }
local function is_non_proxy_ob(name) return H.NON_PROXY_OB[tostring(name or ""):lower()] == true end
local function budget_file() return sdir() .. "/proxy_budget.json" end
local function load_budgets(for_write)
	local loader = for_write and load_json_map or H.cached_json
	local b = loader(budget_file(), function() return { nodes = {}, groups = {} } end)
	if for_write then
		if type(b.nodes) ~= "table" then b.nodes = {} end
		if type(b.groups) ~= "table" then b.groups = {} end
		return b
	end
	return {
		nodes = type(b.nodes) == "table" and b.nodes or {},
		groups = type(b.groups) == "table" and b.groups or {},
	}
end
local function top_host_list(hmap, limit)
	local arr = {}
	for host, bytes in pairs(hmap or {}) do
		local b = tonumber(bytes) or 0
		if b > 0 then arr[#arr + 1] = { host = host, bytes = b } end
	end
	table.sort(arr, function(a, b) return a.bytes > b.bytes end)
	return H.take_n(arr, limit or 5)
end
local function top_key(m)
	local best_k, best_v = "", -1
	for k, v in pairs(m or {}) do
		local n = tonumber(v) or 0
		if n > best_v then best_k, best_v = k, n end
	end
	return best_k
end
function H.fetch_active_proxy_entities(caps)
	if H.snap and H.snap.active_proxy then local ap = H.snap.active_proxy; return ap[1], ap[2], ap[3], ap[4] end
	local ag, an = {}, {}
	local pm = (caps and caps.proxy_active) and get_proxy() or nil
	local info = (pm and pm.detect) and pm.detect(false) or nil
	if not info or info.engine == "none" then
		if H.snap then H.snap.active_proxy = { ag, an, false, false } end
		return ag, an, false, false
	end
	local gnow_leaves = {}
	if pm.fetch_group_now then
		local ok_g, gnow = pcall(pm.fetch_group_now, info)
		if ok_g and type(gnow) == "table" then
			for gname, leaf in pairs(gnow) do
				local gs, ls = tostring(gname or ""), tostring(leaf or "")
				if gs ~= "" and not is_non_proxy_ob(gs) then ag[gs] = true end
				if ls ~= "" and not is_non_proxy_ob(ls) then gnow_leaves[ls] = true end
			end
		end
	end
	if pm.fetch_nodes_health then
		local ok_n, by_name = pcall(pm.fetch_nodes_health, info)
		if ok_n and type(by_name) == "table" then
			for nname in pairs(by_name) do
				local ns = tostring(nname or "")
				if ns ~= "" and not is_non_proxy_ob(ns) then an[ns] = true end
			end
		end
	end
	for ls in pairs(gnow_leaves) do if not ag[ls] then an[ls] = true end end
	local has_g, has_n = (next(ag) ~= nil), (next(an) ~= nil)
	if H.snap then H.snap.active_proxy = { ag, an, has_g, has_n } end
	return ag, an, has_g, has_n
end
function H.add_ob_bytes(dst, val, hb)
	if type(val) == "table" then
		for k, b in pairs(val) do dst[k] = (dst[k] or 0) + (tonumber(b) or 0) end
	elseif type(val) == "string" and val ~= "" then dst[val] = (dst[val] or 0) + hb end
end
function H.clean_ob_map(raw_val, hb, hosts_agg, host)
	local src = type(raw_val) == "table" and raw_val
		or (type(raw_val) == "string" and raw_val ~= "" and { [raw_val] = hb } or {})
	local clean, sum, has_raw = {}, 0, false
	for k, b in pairs(src) do
		has_raw = true
		if not is_non_proxy_ob(k) then
			local v = tonumber(b) or 0
			if v > 0 then
				clean[k], sum = v, sum + v
				hosts_agg[k] = hosts_agg[k] or {}
				hosts_agg[k][host] = (hosts_agg[k][host] or 0) + v
			end
		end
	end
	return clean, sum, has_raw
end
function H.build_ledger_rows(src_map, has_live, active_set, budget_map, hosts_map, include_stale)
	local rows = {}
	for name, raw_b in pairs(src_map) do
		if not is_non_proxy_ob(name) then
			local is_act = (not has_live) or (active_set[name] == true)
			if include_stale or is_act then
				local bytes, cfg = tonumber(raw_b) or 0, budget_map[name]
				local mult = (type(cfg) == "table" and tonumber(cfg.mult)) or 1
				rows[#rows + 1] = {
					name = name, bytes = bytes, mult = mult, effective_bytes = math.floor(bytes * mult),
					limit_gb = (type(cfg) == "table" and tonumber(cfg.limit_gb)) or 0,
					active = is_act, top_hosts = top_host_list(hosts_map[name], 5),
				}
			end
		end
	end
	table.sort(rows, function(a, b)
		if a.effective_bytes ~= b.effective_bytes then return a.effective_bytes > b.effective_bytes end
		return a.name < b.name
	end)
	return rows
end

local function build_proxyledger(caps, range, show_stale)
	local is_default = (range == nil and show_stale == nil)
	if is_default and H.snap and H.snap.proxy_ledger then return H.snap.proxy_ledger end
	local r = trim(tostring(range or "")):lower()
	local rng = H.LEDGER_RANGES[r] and r or "total"
	local include_stale = (show_stale == true or show_stale == "1" or show_stale == 1 or show_stale == "true")

	if not caps.proxy_active then
		local res = ok({
			available = false, engine = "none", range = rng, show_stale = include_stale,
			reason = "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗",
			stale_groups = 0, stale_nodes = 0, stale_count = 0, groups = {}, nodes = {}, hosts = {}, budgets = {},
		})
		if is_default and H.snap then H.snap.proxy_ledger = res end
		return res
	end

	local st, budgets = H.cached_json(D.APPSTAT_FILE or (sdir() .. "/appstats.json"), empty_tbl), load_budgets()
	local active_g, active_n, has_live_g, has_live_n = H.fetch_active_proxy_entities(caps)
	local all_g, all_n = {}, {}
	local function add_keys(dst, src) for k in pairs(src or {}) do dst[k] = true end end
	add_keys(all_g, st.proxy); add_keys(all_n, st.node)
	for _, pd in pairs(st.pdays or {}) do if type(pd) == "table" then add_keys(all_g, pd.g); add_keys(all_n, pd.n) end end
	add_keys(all_g, budgets.groups); add_keys(all_n, budgets.nodes)
	local function count_stale(all_k, has_live, act)
		local n = 0; for k in pairs(all_k) do if is_non_proxy_ob(k) or (has_live and not act[k]) then n = n + 1 end end; return n
	end
	local stale_groups, stale_nodes = count_stale(all_g, has_live_g, active_g), count_stale(all_n, has_live_n, active_n)

	local g_map, n_map, ph_map
	if rng == "total" then
		g_map, n_map, ph_map = type(st.proxy) == "table" and st.proxy or {}, type(st.node) == "table" and st.node or {}, type(st.ph) == "table" and st.ph or {}
	else
		g_map, n_map, ph_map = {}, {}, {}
		local now = (D.now_fn and D.now_fn()) or os.time()
		local today, yesterday, month_pfx, days_7d = os.date("%Y-%m-%d", now), os.date("%Y-%m-%d", now - 86400), os.date("%Y-%m-", now), {}
		if rng == "7d" then for i = 0, 6 do days_7d[os.date("%Y-%m-%d", now - i * 86400)] = true end end
		for d, pd in pairs(st.pdays or {}) do
			if type(d) == "string" and type(pd) == "table" and ((rng == "today" and d == today)
				or (rng == "yesterday" and d == yesterday) or (rng == "7d" and days_7d[d])
				or (rng == "month" and d:sub(1, 8) == month_pfx)) then
				for g, v in pairs(pd.g or {}) do g_map[g] = (g_map[g] or 0) + (tonumber(v) or 0) end
				for n, v in pairs(pd.n or {}) do n_map[n] = (n_map[n] or 0) + (tonumber(v) or 0) end
				for host, e0 in pairs(pd.h or {}) do
					if type(e0) == "table" then
						local dst = ph_map[host] or { b = 0, g = {}, n = {} }; ph_map[host] = dst
						local hb = tonumber(e0.b) or 0; dst.b = dst.b + hb
						H.add_ob_bytes(dst.g, e0.g, hb); H.add_ob_bytes(dst.n, e0.n, hb)
					end
				end
			end
		end
	end

	local group_hosts, node_hosts, hosts_list = {}, {}, {}
	for host, e0 in pairs(ph_map) do
		if type(e0) == "table" then
			local hb = tonumber(e0.b) or 0
			local clean_g, clean_g_sum, has_raw_g = H.clean_ob_map(e0.g, hb, group_hosts, host)
			local clean_n, eff_hb = H.clean_ob_map(e0.n, hb, node_hosts, host), has_raw_g and clean_g_sum or hb
			if eff_hb > 0 then hosts_list[#hosts_list + 1] = { host = host, bytes = eff_hb, group = top_key(clean_g), node = top_key(clean_n) } end
		end
	end
	table.sort(hosts_list, function(a, b) return a.bytes > b.bytes end)

	local res = ok({
		available = true, engine = caps.proxy_engine, engine_label = caps.proxy_label,
		range = rng, show_stale = include_stale,
		stale_groups = stale_groups, stale_nodes = stale_nodes, stale_count = stale_groups + stale_nodes,
		groups = H.build_ledger_rows(g_map, has_live_g, active_g, budgets.groups, group_hosts, include_stale),
		nodes = H.build_ledger_rows(n_map, has_live_n, active_n, budgets.nodes, node_hosts, include_stale),
		hosts = H.take_n(hosts_list, 30), budgets = budgets,
	})
	if is_default and H.snap then H.snap.proxy_ledger = res end
	return res
end

function M.proxyledger(range, show_stale) return build_proxyledger(M.capabilities(false), range, show_stale) end

function H.prune_keys(tbl, pred)
	if type(tbl) ~= "table" then return 0 end
	local rm = {}
	for k in pairs(tbl) do if pred(k) then rm[#rm + 1] = k end end
	for _, k in ipairs(rm) do tbl[k] = nil end
	return #rm
end

function M.proxyledgerprune(mode)
	mode = trim(tostring(mode or "")):lower()
	if mode ~= "stale" and mode ~= "all" then return err("mode must be stale or all") end
	local sd = sdir()
	local appstat_path = D.APPSTAT_FILE or (sd .. "/appstats.json")
	local app_paths = { app = appstat_path, app_tmp = D.APPSTAT_TMP or ((D.TMP_DIR or "/tmp") .. "/zora-appstats.json"), dev = D.DEVAPPS_FILE or (sd .. "/devapps.json"), dev_tmp = D.DEVAPPS_TMP or ((D.TMP_DIR or "/tmp") .. "/zora-devapps.json") }
	local lk = jsonm.lock(appstat_path, 5)
	if not lk then return err("busy") end
	local ok_al, al = pcall(require, "zora.app_ledger")
	local st
	if ok_al and al then st = al.load(app_paths, os.date("%Y-%m-%d", (D.now_fn and D.now_fn()) or os.time()))
	else st = load_json_map(appstat_path, empty_tbl) end
	if type(st.proxy) ~= "table" then st.proxy = {} end
	if type(st.node) ~= "table" then st.node = {} end
	if type(st.ph) ~= "table" then st.ph = {} end
	local function save_st()
		if ok_al and al then return al.save(app_paths, st) end
		return save_json_map(appstat_path, st) ~= false
	end
	if mode == "all" then
		local rg, rn, rh = H.count_keys(st.proxy), H.count_keys(st.node), H.count_keys(st.ph)
		st.proxy, st.node, st.ph, st.pdays = {}, {}, {}, {}
		local saved = save_st()
		jsonm.unlock(lk)
		if not saved then return err("cannot save appstats") end
		return ok({ ok = true, mode = "all", removed = rg + rn, removed_groups = rg, removed_nodes = rn, removed_hosts = rh })
	end

	local active_g, active_n, has_live_g, has_live_n = H.fetch_active_proxy_entities(M.capabilities(false))
	local function stale_g(k) return is_non_proxy_ob(k) or (has_live_g and not active_g[k]) end
	local function stale_n(k) return is_non_proxy_ob(k) or (has_live_n and not active_n[k]) end
	local removed_hosts = 0
	local function prune_ph_map(ph_tbl)
		if type(ph_tbl) ~= "table" then return end
		local rm_h = {}
		for host, e in pairs(ph_tbl) do
			if type(e) == "table" then
				if type(e.g) == "table" then H.prune_keys(e.g, stale_g) elseif type(e.g) == "string" and stale_g(e.g) then e.g = {} end
				if type(e.n) == "table" then H.prune_keys(e.n, stale_n) elseif type(e.n) == "string" and stale_n(e.n) then e.n = {} end
				if (type(e.g) ~= "table" or next(e.g) == nil) and (type(e.n) ~= "table" or next(e.n) == nil) then rm_h[#rm_h + 1] = host end
			end
		end
		for _, host in ipairs(rm_h) do ph_tbl[host] = nil; removed_hosts = removed_hosts + 1 end
	end

	local removed_groups, removed_nodes = H.prune_keys(st.proxy, stale_g), H.prune_keys(st.node, stale_n)
	prune_ph_map(st.ph)
	for _, pd in pairs(type(st.pdays) == "table" and st.pdays or {}) do
		if type(pd) == "table" then H.prune_keys(pd.g, stale_g); H.prune_keys(pd.n, stale_n); prune_ph_map(pd.h) end
	end
	local saved = save_st()
	jsonm.unlock(lk)
	if not saved then return err("cannot save appstats") end

	local removed_budgets, bpath = 0, budget_file()
	local blk = jsonm.lock(bpath, 5)
	if blk then
		local b = load_budgets(true)
		removed_budgets = H.prune_keys(b.groups, stale_g) + H.prune_keys(b.nodes, stale_n)
		if removed_budgets > 0 then save_json_map(bpath, b) end
		jsonm.unlock(blk)
	end
	return ok({
		ok = true, mode = "stale", removed = removed_groups + removed_nodes,
		removed_groups = removed_groups, removed_nodes = removed_nodes,
		removed_hosts = removed_hosts, removed_budgets = removed_budgets,
	})
end

function M.proxybudgetset(payload)
	local p, perr = H.parse_json_obj(payload, 4096, "invalid payload", "invalid JSON")
	if not p then return err(perr) end
	local kind, name = tostring(p.kind or ""), trim(p.name or "")
	if kind ~= "node" and kind ~= "group" then return err("kind must be node or group") end
	if name == "" or #name > 128 or name:find("[\r\n%z]") then return err("invalid name") end
	local mult = p.mult == nil and 1 or H.is_finite_num(p.mult)
	if not mult or mult < 0.1 or mult > 20 then return err("mult must be 0.1..20") end
	local limit_gb = p.limit_gb == nil and 0 or H.is_finite_num(p.limit_gb)
	if not limit_gb or limit_gb < 0 or limit_gb > 100000 then return err("limit_gb must be 0..100000") end
	local path = budget_file()
	local lk = jsonm.lock(path, 5); if not lk then return err("busy") end
	local b = load_budgets(true)
	local bucket = (kind == "node") and b.nodes or b.groups
	bucket[name] = { mult = mult, limit_gb = limit_gb }
	local saved = save_json_map(path, b); jsonm.unlock(lk)
	if not saved then return err("cannot save proxy budget") end
	return ok({ budgets = b, entry = { kind = kind, name = name, mult = mult, limit_gb = limit_gb } })
end

-- ---------- 3. Module #2: AutoDirect & Final Fallback Console ----------

H.SHELL_BINS = { ["/bin/sh"] = true, sh = true, ["/bin/ash"] = true, ash = true, ["/bin/dash"] = true, dash = true, ["/bin/bash"] = true, bash = true }
H.AD_NUM_FIELDS = {
	{ "run_hour", 0, 23, 2, true }, { "max_new", 1, 200, 40, true }, { "retest_max", 0, 100, 10, true },
	{ "retry_days", 1, 90, 7, true }, { "tls_max", 0.5, 30, 5, false }, { "probe_timeout", 3, 60, 12, true },
}
H.AD_ACTIONS = {
	prioritize = true, unprioritize = true, ignore = true,
	dry_run = true, run = true,
	set_enabled = true, set_hour = true, set_config = true,
	probe_one = true, add_member = true, route_to = true,
}

function H.read_priority_lines(path)
	local list, set = {}, {}
	for line in (read_all(path) or ""):gmatch("[^\n]+") do
		local s = trim(line:gsub("\r", ""))
		if s ~= "" and s:sub(1, 1) ~= "#" then list[#list + 1] = s; set[s:lower()] = true end
	end
	return list, set
end
function H.host_in_priority(host, pri_set)
	local h = tostring(host or ""):lower()
	if h == "" then return false end
	if pri_set[h] then return true end
	local pos = 1
	while true do
		local dot = h:find(".", pos, true)
		if not dot then return false end
		if pri_set[h:sub(dot + 1)] then return true end
		pos = dot + 1
	end
end
function H.tail_lines(path, n)
	local f = io.open(path, "r")
	if not f then return {} end
	local ring = {}
	for line in f:lines() do
		ring[#ring + 1] = line
		if #ring > n then table.remove(ring, 1) end
	end
	f:close()
	return ring
end
function H.is_final_group(g) local gl = tostring(g or ""):lower(); return gl == "final" or gl == "match" or gl == "default" end
function H.autodir_dry_path() return D.AUTODIR_DRY or PATHS.AUTODIR_DRY end

function M._is_autodirect_cmdline(cmd)
	if type(cmd) ~= "string" or cmd == "" then return false end
	local argv = {}
	for part in cmd:gmatch("([^%z]+)") do argv[#argv + 1] = part; if #argv >= 3 then break end end
	local a1, a2, a3 = argv[1] or "", argv[2] or "", argv[3] or ""
	local function is_bin(s) return s == "/usr/sbin/zora-autodirect" or s == "zora-autodirect" or s:match("/zora%-autodirect$") ~= nil end
	return is_bin(a1) or (H.SHELL_BINS[a1] == true and is_bin(a2))
		or ((a1 == "/bin/busybox" or a1 == "busybox") and (a2 == "sh" or a2 == "ash") and is_bin(a3))
end
function H.is_autodirect_running()
	if D.autodirect_running then return D.autodirect_running() and true or false end
	local lock_pid = trim(read_all("/var/run/zora-autodirect.lock/pid") or "")
	if lock_pid:match("^%d+$") and fs.access("/proc/" .. lock_pid) then return true end
	local it = fs.dir("/proc")
	if it then
		for entry in it do
			if entry:match("^%d+$") and M._is_autodirect_cmdline(read_all("/proc/" .. entry .. "/cmdline") or "") then return true end
		end
		return false
	end
	return trim(sys.exec("pidof zora-autodirect 2>/dev/null") or "") ~= ""
end
function H.valid_honk_group(v)
	return type(v) == "string" and v ~= "" and #v <= 64 and not v:find("[%s%c]")
end
function H.norm_autodirect_exclude(v)
	local out, seen = {}, {}
	if type(v) ~= "table" then return out end
	for _, item in ipairs(v) do
		if type(item) == "string" then
			local s = trim(item):lower()
			if s ~= "" and #s <= 128 and s:find(".", 1, true) and not s:find("..", 1, true)
				and s:match("^[%w%.%-]+$") and s:match("^[%w]") and s:match("[%w]$") and not seen[s] then
				seen[s] = true; out[#out + 1] = s
			end
		end
	end
	return out
end
function H.valid_provider_name(v)
	return type(v) == "string" and #v >= 1 and #v <= 64 and v:match("^[A-Za-z0-9%.%_%-]+$") ~= nil
end
function H.valid_provider_path(v)
	if type(v) ~= "string" or v == "" or #v > 256 then return false end
	local root = H.PROVIDERS_ROOT or "/etc/zora/providers"
	local prefix = root .. "/"
	if v:sub(1, #prefix) ~= prefix then return false end
	local rel = v:sub(#prefix + 1)
	if rel == "" or rel:sub(-1) == "/" then return false end
	if v:find("..", 1, true) then return false end
	if v:find("[%s%c\"'\\;|$`{}]") or v:find("%z") then return false end
	if fs and type(fs.lstat) == "function" then
		local rst = fs.lstat(root)
		if type(rst) == "table" then
			if rst.type == "lnk" or rst.type ~= "dir" then return false end
			if type(fs.realpath) == "function" then
				local rreal = fs.realpath(root)
				if not rreal or rreal ~= root then return false end
			end
		end
		local cur = v:match("^(.+)/[^/]+$")
		local nearest = nil
		while cur and cur ~= root and #cur > #root do
			local cst = fs.lstat(cur)
			if type(cst) == "table" then
				if cst.type == "lnk" or cst.type ~= "dir" then return false end
				if not nearest then nearest = cur end
			end
			cur = cur:match("^(.+)/[^/]+$")
		end
		if not nearest and type(rst) == "table" then nearest = root end
		local tst = fs.lstat(v)
		if type(tst) == "table" then
			if tst.type == "lnk" or tst.type ~= "reg" then return false end
			if type(fs.realpath) == "function" then
				local treal = fs.realpath(v)
				if not treal or treal:sub(1, #prefix) ~= prefix then return false end
			end
		elseif nearest and type(fs.realpath) == "function" then
			local preal = fs.realpath(nearest)
			if not preal or (preal ~= root and preal:sub(1, #prefix) ~= prefix) then return false end
		end
	end
	return true
end
function H.valid_probe_domain(t)
	return H.valid_domain_token(t) and t:find(".", 1, true) ~= nil and t:match("^[%d%.]+$") == nil
end
function H.norm_autodirect_cfg(raw)
	if type(raw) ~= "table" then raw = {} end
	local sg = H.valid_honk_group(raw.source_group) and raw.source_group or "Final"
	local tg = H.valid_honk_group(raw.target_group) and raw.target_group or "AutoDirect"
	local cfg = {
		enabled = (raw.enabled == true),
		source_group = sg,
		target_group = tg,
		exclude = H.norm_autodirect_exclude(raw.exclude),
	}
	if type(raw.provider_name) == "string" then
		local pn = trim(raw.provider_name)
		if H.valid_provider_name(pn) then cfg.provider_name = pn end
	end
	if type(raw.provider_path) == "string" then
		local pp = trim(raw.provider_path)
		if H.valid_provider_path(pp) then cfg.provider_path = pp end
	end
	for _, f in ipairs(H.AD_NUM_FIELDS) do cfg[f[1]] = H.clamp_num(raw[f[1]], f[2], f[3], f[4], f[5]) end
	return cfg
end
function H.ad_default_cfg()
	return {
		enabled = false, run_hour = 2, max_new = 40, retest_max = 10, retry_days = 7, tls_max = 5, probe_timeout = 12,
		source_group = "Final", target_group = "AutoDirect",
	}
end
function H.honk_group_names(caps)
	if not caps or not caps.proxy_active then return {} end
	local function collect(list)
		local out, seen = {}, {}
		if type(list) == "table" then
			for _, g in ipairs(list) do
				local name = type(g) == "table" and g.name or g
				if type(name) == "string" then
					local s = trim(name)
					if s ~= "" and #s <= 128 and not s:find("[\r\n%z]") and not seen[s] then seen[s] = true; out[#out + 1] = s end
				end
			end
			table.sort(out)
		end
		return out
	end
	if caps.proxy_engine ~= "honk" then
		if H.snap and H.snap.clash_groups then return H.snap.clash_groups end
		local pm = get_proxy()
		local info = (pm and type(pm.detect) == "function") and pm.detect(false) or nil
		local res = (pm and type(pm.fetch_group_names) == "function") and collect(pm.fetch_group_names(info)) or {}
		if H.snap then H.snap.clash_groups = res end
		return res
	end
	if D.honk_groups then
		local list = type(D.honk_groups) == "function" and D.honk_groups(caps) or D.honk_groups
		return collect(list)
	end
	if H.snap and H.snap.honk_groups then return H.snap.honk_groups end
	local now = os.time()
	if H.is_daemon() and H.honk_groups_cache and now >= H.honk_groups_cache.ts and (now - H.honk_groups_cache.ts) < 8 then
		return H.honk_groups_cache.list
	end
	local pm = get_proxy()
	local info = (pm and type(pm.detect) == "function") and pm.detect(false) or nil
	local api = (type(info) == "table" and type(info.api) == "string" and info.api ~= "") and info.api or "http://127.0.0.1:9527"
	local sec = (type(info) == "table" and type(info.secret) == "string" and info.secret ~= "") and info.secret
		or trim(read_all(sdir() .. "/honk_secret.txt") or read_all("/etc/zora/honk_secret.txt") or "")
	local raw = nil
	if H.is_real_exec() and H.util and type(H.util.http_request) == "function" then
		local hdrs = (sec ~= "") and { ["Authorization"] = "Bearer " .. sec } or {}
		local ok_r, resp, code = pcall(H.util.http_request, "GET", api .. "/api/v1/groups", hdrs, nil, 2)
		if ok_r and type(resp) == "string" and resp ~= "" then
			raw = resp
		elseif not ok_r or (resp == nil and (code == "no_socket" or code == "not_local")) then
			raw = nil
		else
			raw = ""
		end
	end
	if raw == nil then
		local auth_arg, auth_cfg = H.write_curl_auth_cfg(sec)
		raw = H.exec("curl -s --max-time 2 " .. auth_arg .. shq(api .. "/api/v1/groups") .. " 2>/dev/null") or ""
		if auth_cfg then os.remove(auth_cfg) end
	end
	local doc = nil
	if raw ~= "" then
		local ok_p, parsed = pcall(jsonc.parse, raw)
		if ok_p and type(parsed) == "table" then doc = parsed end
	end
	local arr = type(doc) == "table" and (type(doc.groups) == "table" and doc.groups or doc) or nil
	local res = collect(arr)
	if H.snap then H.snap.honk_groups = res end
	if H.is_daemon() and #res > 0 then H.honk_groups_cache = { ts = now, list = res } end
	return res
end
function H.update_autodirect_cfg(sd, def_fn, mutate_fn)
	local cpath = sd .. "/autodirect.json"
	local lk = jsonm.lock(cpath, 5)
	if not lk then return nil, "busy" end
	local raw = load_json_map(cpath, def_fn)
	if type(raw) ~= "table" then raw = {} end
	local ret, merr = mutate_fn(raw)
	if merr then jsonm.unlock(lk); return nil, merr end
	local saved = save_json_map(cpath, raw)
	if saved then chmod_644(cpath) end
	jsonm.unlock(lk)
	if not saved then return nil, "cannot save autodirect config" end
	return ret
end

local function build_autodirectview(caps)
	local sd = sdir()
	local ad_cfg = H.norm_autodirect_cfg(H.cached_json(sd .. "/autodirect.json", empty_tbl))
	local dry_path = H.autodir_dry_path()
	local dry_st = fs.stat(dry_path)
	local dry_info = {
		running = H.is_autodirect_running(),
		ts = (type(dry_st) == "table" and tonumber(dry_st.mtime)) or 0,
		log = H.tail_lines(dry_path, 20),
	}
	local ad_dep = (type(caps) == "table" and type(caps.deps) == "table" and type(caps.deps.autodirect) == "table") and caps.deps.autodirect or {}
	if not caps.proxy_active then
		return ok({
			available = false, writable = false, mounted = false, engine = "none",
			adapter = ad_dep.adapter or "none",
			provider_name = ad_dep.provider_name or "",
			provider_path = ad_dep.provider_path or "",
			provider_format = ad_dep.provider_format or "",
			mount_hint = ad_dep.mount_hint or "",
			singbox_version = ad_dep.singbox_version or "",
			reason = "未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核，暂无兜底分流数据",
			enabled = ad_cfg.enabled, run_hour = ad_cfg.run_hour, config = ad_cfg, dry_run = dry_info,
			groups = {}, candidates = {}, priorities = {}, last_run = {},
		})
	end

	local fw = H.cached_json(sd .. "/final_seen.json", function() return { seen = {}, pending = {} } end)
	local fw_seen = type(fw.seen) == "table" and fw.seen or {}
	local fw_pending = type(fw.pending) == "table" and fw.pending or {}
	local ad_st = H.cached_json(sd .. "/autodirect_state.json", function() return { members = {}, rejected = {} } end)
	local pri_list, pri_set = H.read_priority_lines(sd .. "/autodirect-priority.txt")
	local st = H.cached_json(D.APPSTAT_FILE or (sd .. "/appstats.json"), empty_tbl)

	local cand_map = {}
	for target, e in pairs(fw_pending) do
		if not fw_seen[target] and type(e) == "table" then
			cand_map[target] = { domain = target, bytes = tonumber(e.b) or 0, hits = tonumber(e.n) or 1, in_priority = H.host_in_priority(target, pri_set) }
		end
	end
	local sg_low = ad_cfg.source_group:lower()
	local function is_src_group(g) return H.is_final_group(g) or tostring(g or ""):lower() == sg_low end
	for host, e0 in pairs(st.ph or {}) do
		if type(e0) == "table" and not fw_seen[host] then
			local fb = 0
			if type(e0.g) == "table" then
				for g, gb in pairs(e0.g) do if is_src_group(g) then fb = fb + (tonumber(gb) or 0) end end
			elseif type(e0.g) == "string" and is_src_group(e0.g) then fb = tonumber(e0.b) or 0 end
			if fb > 0 then
				local cur = cand_map[host]
				if cur then if fb > cur.bytes then cur.bytes = fb end
				else cand_map[host] = { domain = host, bytes = fb, hits = 1, in_priority = H.host_in_priority(host, pri_set) } end
			end
		end
	end

	local cand_arr = {}
	for _, c in pairs(cand_map) do cand_arr[#cand_arr + 1] = c end
	table.sort(cand_arr, function(a, b)
		if a.bytes ~= b.bytes then return a.bytes > b.bytes end
		if a.hits ~= b.hits then return a.hits > b.hits end
		return a.domain < b.domain
	end)
	local lr = type(ad_st.last_run) == "table" and ad_st.last_run or {}
	return ok({
		available = true,
		writable = (ad_dep.writable ~= nil) and (ad_dep.writable and true or false) or (caps.autodirect and true or false),
		mounted = ad_dep.mounted and true or false,
		adapter = ad_dep.adapter or "none",
		provider_name = ad_dep.provider_name or "",
		provider_path = ad_dep.provider_path or "",
		provider_format = ad_dep.provider_format or "",
		mount_hint = ad_dep.mount_hint or "",
		singbox_version = ad_dep.singbox_version or "",
		engine = caps.proxy_engine, engine_label = caps.proxy_label,
		reason = (ad_dep.reason ~= nil and ad_dep.reason ~= "") and ad_dep.reason or (caps.autodirect_reason or ""),
		enabled = ad_cfg.enabled, run_hour = ad_cfg.run_hour, config = ad_cfg, dry_run = dry_info,
		groups = H.honk_group_names(caps),
		candidates = H.take_n(cand_arr, 40), priorities = pri_list,
		last_run = {
			updated = tonumber(ad_st.updated) or 0, members_count = H.count_keys(ad_st.members),
			rejected_count = H.count_keys(ad_st.rejected), log = H.tail_lines(sd .. "/autodirect.log", 15),
			ts = tonumber(lr.ts) or 0,
			status = type(lr.status) == "string" and lr.status or "",
			error = type(lr.error) == "string" and lr.error or "",
			added = tonumber(lr.added) or 0,
			dropped = tonumber(lr.dropped) or 0,
			tested = tonumber(lr.tested) or 0,
			consecutive_failures = tonumber(lr.consecutive_failures) or 0,
		},
	})
end

function M.autodirectview() return build_autodirectview(M.capabilities(false)) end

function M.autodirectstatus()
	local p = get_proxy().detect(false)
	local ad = H.probe_autodirect_adapter(p)
	local out = {}
	for k, v in pairs(ad) do out[k] = v end
	return ok(out)
end

function H.cleanup_autodirect_candidate(sd, target)
	local dequeued = false
	local pri_path = sd .. "/autodirect-priority.txt"
	if fs.access(pri_path) ~= nil then
		local lk = jsonm.lock(pri_path, 5)
		if lk then
			local lines, changed = {}, false
			for line in (read_all(pri_path) or ""):gmatch("[^\n]+") do
				local clean = line:gsub("\r", ""); local t = trim(clean)
				if t ~= "" and t:sub(1, 1) ~= "#" and t:lower() == target then
					changed, dequeued = true, true
				else
					lines[#lines + 1] = clean
				end
			end
			if changed then H.atomic_write_text(pri_path, table.concat(lines, "\n") .. (#lines > 0 and "\n" or "")) end
			jsonm.unlock(lk)
		end
	end
	local fpath = sd .. "/final_seen.json"
	if fs.access(fpath) ~= nil then
		local lk = jsonm.lock(fpath, 5)
		if lk then
			local fw = load_json_map(fpath, function() return { seen = {}, pending = {}, hour = 0 } end)
			local changed = false
			if type(fw.pending) == "table" and fw.pending[target] ~= nil then fw.pending[target] = nil; changed = true end
			if type(fw.seen) == "table" and fw.seen[target] ~= nil then fw.seen[target] = nil; changed = true end
			if changed then save_json_map(fpath, fw); chmod_644(fpath) end
			jsonm.unlock(lk)
		end
	end
	return dequeued
end

function H.run_autodirect_json(subcmd, target)
	if fs.access("/usr/sbin/zora-autodirect") == nil then return nil, "未安装 /usr/sbin/zora-autodirect" end
	if H.is_autodirect_running() then return nil, "AutoDirect 正在运行中，请稍候" end
	local raw = H.exec(string.format("nice -n 19 /usr/sbin/zora-autodirect %s %s 2>&1", subcmd, shq(target))) or ""
	local last_line = ""
	for line in raw:gmatch("[^\n]+") do
		local t = trim(line:gsub("\r", ""))
		if t ~= "" then last_line = t end
	end
	local ok_p, parsed = pcall(jsonc.parse, last_line)
	if not ok_p or type(parsed) ~= "table" then
		local detail = trim(raw):sub(1, 200)
		return nil, (detail ~= "" and ("zora-autodirect " .. subcmd .. " failed: " .. detail) or ("zora-autodirect " .. subcmd .. " returned invalid json"))
	end
	if parsed.success ~= true then
		local msg = (type(parsed.error) == "string" and parsed.error ~= "") and parsed.error or ("zora-autodirect " .. subcmd .. " failed")
		return nil, msg
	end
	return parsed, nil
end

function M.autodirectact(action, target, group)
	action = tostring(action or "")
	if not H.AD_ACTIONS[action] then return err("invalid action") end
	local sd = sdir()

	if action == "set_config" then
		local p, perr = H.parse_json_obj(target, 8192, "invalid config payload", "invalid JSON")
		if not p then return err(perr) end
		local cfg, uerr = H.update_autodirect_cfg(sd, empty_tbl, function(raw)
			if p.enabled ~= nil then
				if type(p.enabled) == "boolean" then raw.enabled = p.enabled
				elseif p.enabled == 1 or p.enabled == "1" or p.enabled == "true" then raw.enabled = true
				elseif p.enabled == 0 or p.enabled == "0" or p.enabled == "false" then raw.enabled = false
				else return nil, "invalid enabled value" end
			end
			for _, f in ipairs(H.AD_NUM_FIELDS) do
				if p[f[1]] ~= nil then
					local v = H.is_finite_num(p[f[1]])
					if not v then return nil, "invalid " .. f[1] end
					raw[f[1]] = H.clamp_num(v, f[2], f[3], f[4], f[5])
				end
			end
			if p.exclude ~= nil then
				if type(p.exclude) ~= "table" then return nil, "invalid exclude list" end
				raw.exclude = H.norm_autodirect_exclude(p.exclude)
			end
			if p.source_group ~= nil then
				if not H.valid_honk_group(p.source_group) then return nil, "invalid source_group" end
				raw.source_group = p.source_group
			end
			if p.target_group ~= nil then
				if not H.valid_honk_group(p.target_group) then return nil, "invalid target_group" end
				raw.target_group = p.target_group
			end
			if p.provider_name ~= nil then
				if type(p.provider_name) ~= "string" then return nil, "invalid provider_name" end
				local pn = trim(p.provider_name)
				if pn == "" then raw.provider_name = nil
				elseif not H.valid_provider_name(pn) then return nil, "invalid provider_name"
				else raw.provider_name = pn end
			end
			if p.provider_path ~= nil then
				if type(p.provider_path) ~= "string" then return nil, "invalid provider_path" end
				local pp = trim(p.provider_path)
				if pp == "" then raw.provider_path = nil
				elseif not H.valid_provider_path(pp) then return nil, "invalid provider_path"
				else raw.provider_path = pp end
			end
			local c = H.norm_autodirect_cfg(raw)
			for k, v in pairs(c) do raw[k] = v end
			return c
		end)
		if not cfg then return err(uerr) end
		return ok({ config = cfg, enabled = cfg.enabled, run_hour = cfg.run_hour })
	end

	local function set_single_cfg(key, val, act)
		local _, uerr = H.update_autodirect_cfg(sd, H.ad_default_cfg, function(cfg) cfg[key] = val; return true end)
		if uerr then return err(uerr) end
		return ok({ ok = true, action = act, [key] = val })
	end
	if action == "set_enabled" then
		local v = trim(tostring(target or "")):lower()
		if v == "1" or v == "true" then return set_single_cfg("enabled", true, "set_enabled")
		elseif v == "0" or v == "false" then return set_single_cfg("enabled", false, "set_enabled")
		else return err("invalid enabled value") end
	end
	if action == "set_hour" then
		local raw_h = trim(tostring(target or ""))
		if not raw_h:match("^%d+$") then return err("invalid run_hour") end
		local hr = tonumber(raw_h)
		if not hr or hr < 0 or hr > 23 then return err("run_hour must be 0..23") end
		return set_single_cfg("run_hour", hr, "set_hour")
	end
	if action == "ignore" then
		target = trim(target or "")
		if not H.valid_safe_target(target) then return err("invalid target") end
		local fpath = sd .. "/final_seen.json"
		local lk = jsonm.lock(fpath, 5); if not lk then return err("busy") end
		local fw = load_json_map(fpath, function() return { seen = {}, pending = {}, hour = 0 } end)
		fw.seen, fw.pending = type(fw.seen) == "table" and fw.seen or {}, type(fw.pending) == "table" and fw.pending or {}
		fw.seen[target], fw.pending[target] = os.time(), nil
		local saved = save_json_map(fpath, fw); jsonm.unlock(lk)
		if not saved then return err("cannot save final_seen") end
		return ok({ action = "ignore", target = target })
	end

	if action == "route_to" then
		target = trim(target or ""):lower()
		if not H.valid_probe_domain(target) then return err("invalid domain target") end
		local grp = trim(tostring(group or ""))
		if grp == "" or #grp > 128 or grp:find("[%c]") or grp:find("%z") then return err("invalid group") end
		local p_info = get_proxy().detect(false)
		local eng = (type(p_info) == "table" and type(p_info.engine) == "string" and p_info.engine ~= "") and p_info.engine or "none"
		local lbl = (type(p_info) == "table" and type(p_info.label) == "string" and p_info.label ~= "") and p_info.label or eng
		local ad_cfg = H.norm_autodirect_cfg(H.cached_json(sd .. "/autodirect.json", empty_tbl))
		local tgrp = ad_cfg.target_group or "AutoDirect"
		if grp == tgrp or (eng ~= "honk" and eng ~= "none" and grp:lower() == "direct") then
			local adapter = H.probe_autodirect_adapter(p_info)
			if not adapter.writable then
				return err((adapter.reason and adapter.reason ~= "") and adapter.reason or "AutoDirect 不可用")
			end
			local parsed, aerr = H.run_autodirect_json("add", target)
			if not parsed then return err(aerr) end
			if jsonm and jsonm.invalidate_cache then jsonm.invalidate_cache(sd .. "/autodirect_state.json") end
			local dequeued = H.cleanup_autodirect_candidate(sd, target)
			local mpath = sd .. "/manual_routes.json"
			if fs.access(mpath) ~= nil then
				local mlk = jsonm.lock(mpath, 3)
				if mlk then
					local mr = load_json_map(mpath, empty_tbl)
					if mr[target] ~= nil then mr[target] = nil; save_json_map(mpath, mr); chmod_644(mpath) end
					jsonm.unlock(mlk)
				end
			end
			return ok({
				action = "route_to",
				group = grp,
				target = (type(parsed.target) == "string" and parsed.target ~= "") and parsed.target or target,
				rule = tostring(parsed.rule or ""),
				already_member = parsed.already_member == true,
				dequeued = dequeued,
			})
		end
		if eng ~= "honk" and eng ~= "none" then
			return err(lbl .. " 暂仅支持分流至直连（AutoDirect / DIRECT），不支持自定义规则组 '" .. grp .. "'")
		end
		if not grp:match("^[A-Za-z0-9_%-]+$") then return err("invalid group") end
		if eng == "none" then return err("未检测到代理内核") end
		return err("当前 Lua 回退后端暂不支持 Honk 自定义规则组 '" .. grp .. "' 的手动分流，请使用 zorad 或分流至 " .. tgrp)
	end

	local p_info = get_proxy().detect(false)
	local adapter = H.probe_autodirect_adapter(p_info)
	if not adapter.writable then
		return err((adapter.reason and adapter.reason ~= "") and adapter.reason or "AutoDirect 不可用")
	end

	if action == "prioritize" or action == "unprioritize" then
		target = trim(target or ""):lower()
		if not H.valid_domain_token(target) then return err("invalid domain target") end
		local pri_path = sd .. "/autodirect-priority.txt"
		local lk = jsonm.lock(pri_path, 5); if not lk then return err("busy") end
		local lines, exists = {}, false
		for line in (read_all(pri_path) or ""):gmatch("[^\n]+") do
			local clean = line:gsub("\r", ""); local t = trim(clean)
			if t ~= "" and t:sub(1, 1) ~= "#" and t:lower() == target then
				exists = true; if action == "prioritize" then lines[#lines + 1] = clean end
			else lines[#lines + 1] = clean end
		end
		if action == "prioritize" and not exists then lines[#lines + 1] = target end
		local okw, wkind = H.atomic_write_text(pri_path, table.concat(lines, "\n") .. "\n"); jsonm.unlock(lk)
		if not okw then return err(wkind == "open" and "cannot write priority file" or "cannot update priority file") end
		return ok({ action = action, target = target })
	end
	if action == "probe_one" then
		target = trim(target or ""):lower()
		if not H.valid_probe_domain(target) then return err("invalid domain target") end
		local parsed, perr = H.run_autodirect_json("probe", target)
		if not parsed then return err(perr) end
		return ok({ probe = parsed })
	end
	if action == "add_member" then
		target = trim(target or ""):lower()
		if not H.valid_probe_domain(target) then return err("invalid domain target") end
		local parsed, aerr = H.run_autodirect_json("add", target)
		if not parsed then return err(aerr) end
		if jsonm and jsonm.invalidate_cache then jsonm.invalidate_cache(sd .. "/autodirect_state.json") end
		local dequeued = H.cleanup_autodirect_candidate(sd, target)
		return ok({
			target = (type(parsed.target) == "string" and parsed.target ~= "") and parsed.target or target,
			rule = tostring(parsed.rule or ""),
			already_member = parsed.already_member == true,
			dequeued = dequeued,
		})
	end
	if action == "run" then
		if H.is_autodirect_running() then return err("AutoDirect 正在运行中，请稍候") end
		os.execute(string.format("nice -n 19 /usr/sbin/zora-autodirect run >> %s 2>&1 &", shq(sd .. "/autodirect.log")))
		return ok({ started = true })
	end
	os.execute(string.format("nice -n 19 /usr/sbin/zora-autodirect dry > %s 2>&1 &", shq(H.autodir_dry_path())))
	return ok({ started = true })
end

-- ---------- 4. Module #3: Live Flows ----------

local function classify_high(apps, proto, dport, dst_ip, host)
	if not D.classify_flow or not apps then return "" end
	local app, conf = D.classify_flow(apps, proto, dport, dst_ip, host)
	return (app and conf == "high" and type(app) == "table" and app.name) or ""
end

H.FLOW_MODES = { all = true, proxy = true, direct = true, final = true }

local function build_liveflows(caps, limit, filter_mode, filter_ip)
	limit = math.min(60, math.max(5, tonumber(limit) or 30))
	filter_mode = H.FLOW_MODES[tostring(filter_mode or "all")] and tostring(filter_mode or "all") or "all"
	filter_ip = trim(filter_ip or "")
	local now = (D.now_fn and D.now_fn()) or os.time()
	local topo = H.get_lan_topo(now)
	local dns_ips, dev_by_ip = H.cached_json(D.DNS_IPS or PATHS.DNS_IPS, empty_tbl), H.index_devices("ip")
	local apps_loaded, apps, seen_4t = false, nil, {}
	local rates, rates_ts = nil, 0
	if D.flow_rates then rates, rates_ts = D.flow_rates() end
	local rts = tonumber(rates_ts) or 0
	local rates_fresh = (type(rates) == "table" and rts > 0 and (now - rts) <= 5 and (rts - now) <= 5)
	local snap = (type(D.conn_snapshot) == "function") and D.conn_snapshot(now, 2) or nil
	local dom_memo = {}
	local function ensure_apps()
		if not apps_loaded then apps_loaded, apps = true, H.get_apps() end
		return apps
	end
	local function resolve_dom(dom, dip)
		if dom == "" and dip and dip ~= "" and type(dns_ips[dip]) == "table" then dom = dns_ips[dip].h or "" end
		if dom == "" and dip and dip ~= "" and D.ip_alias then dom = D.ip_alias(ensure_apps(), dip) or "" end
		return dom
	end
	local function classify_cached(net, dp, dip, dom)
		if not D.classify_flow then return "" end
		local k = net .. "|" .. tostring(dp) .. "|" .. tostring(dip) .. "|" .. tostring(dom)
		local v = dom_memo[k]
		if v ~= nil then return v end
		local r = classify_high(ensure_apps(), net, dp, dip, dom)
		dom_memo[k] = r
		return r
	end
	local function match_client(sip)
		if not sip or sip == "" then return false, nil end
		if H.netm and H.netm.is_lan_client_ip then
			if H.netm.is_lan_client_ip(sip, topo) then return true, nil end
		else
			local r_ip = topo and topo.primary_ip or "192.168.1.1"
			local prefix = topo and topo.primary_prefix or "192.168.1."
			if sip == r_ip then return false, nil end
			if sip:sub(1, #prefix) == prefix then return true, nil end
		end
		if type(topo) == "table" and type(topo.router_ips) == "table" and topo.router_ips[sip] == true then
			return false, nil
		end
		if D.match_ingress then
			local ing = D.match_ingress(sip, now)
			if ing then return true, ing end
		end
		return false, nil
	end
	local total_active, filtered = 0, {}
	local function push_flow(sip, sp, dip, dp, net, dom_raw, ob, node, up, dn, is_dir, is_fin, up_bps, dn_bps, ing)
		total_active = total_active + 1
		local pass = filter_mode == "all" or (filter_mode == "proxy" and not is_dir)
			or (filter_mode == "direct" and is_dir) or (filter_mode == "final" and is_fin)
		if not pass or (filter_ip ~= "" and sip ~= filter_ip and dip ~= filter_ip) then
			return
		end
		local dom = resolve_dom(dom_raw, dip)
		local dv = dev_by_ip[sip]
		local dname = (dv and ((dv.host and dv.host ~= "" and dv.host) or (dv.vendor and dv.vendor ~= "" and dv.vendor))) or (ing and ing.name) or ""
		filtered[#filtered + 1] = {
			src_ip = sip, src_port = sp, dst_ip = dip, dst_port = dp, network = net, domain = dom,
			outbound = ob, node = node, up = up, dn = dn, bytes = up + dn,
			up_bps = tonumber(up_bps) or 0, dn_bps = tonumber(dn_bps) or 0,
			is_direct = is_dir, is_final = is_fin, kind = is_dir and "direct" or "proxy",
			app = classify_cached(net, dp, dip, dom),
			dev_name = dname,
			ingress = (ing and ing.ingress) or "",
			ingress_tag = (ing and ing.tag) or "",
		}
	end

	if caps.proxy_active then
		local pm = get_proxy()
		local honk_seen, hs_dt, hs_loaded = nil, nil, false
		local use_snap_honk = (caps.proxy_engine == "honk" and type(snap) == "table" and type(snap.honk) == "table")
		local conns = use_snap_honk and snap.honk or pm.fetch_connections(pm.detect(false))
		local gnow = nil
		if use_snap_honk and pm and type(pm.fetch_group_now) == "function" then
			local ok_g, gn = pcall(pm.fetch_group_now, pm.detect(false))
			if ok_g and type(gn) == "table" then gnow = gn end
		end
		for _, c in ipairs(conns or {}) do
			local sip = c.src_ip or ""
			local ok_c, ing = match_client(sip)
			if ok_c then
				local net = string.lower(tostring((c.network and c.network ~= "" and c.network)
					or (c.proto and c.proto ~= "" and c.proto) or "tcp"))
				local sp, dip, dp = c.src_port or 0, c.dst_ip or "", c.dst_port or 0
				local k4 = net .. "|" .. sip .. ":" .. tostring(sp) .. ">" .. dip .. ":" .. tostring(dp)
				seen_4t[k4] = true
				local ubps, dbps = 0, 0
				local cid = tostring(c.id or "")
				if rates_fresh then
					local r = (cid ~= "" and rates["id:" .. cid]) or rates[k4]
					if type(r) == "table" then ubps, dbps = tonumber(r.up_bps) or 0, tonumber(r.dn_bps) or 0 end
				else
					if not hs_loaded then
						hs_loaded = true
						local hs_path = D.HONK_SEEN or "/tmp/zora-honk-seen.json"
						local st = fs.stat(hs_path)
						if type(st) == "table" and tonumber(st.mtime) then
							local age = now - tonumber(st.mtime)
							if age >= -5 and age <= 60 then
								hs_dt = math.max(1, math.min(60, age))
								honk_seen = load_json_map(hs_path, nil_fn)
							end
						end
					end
					if type(honk_seen) == "table" and hs_dt and cid ~= "" then
						local old = honk_seen[cid]
						if type(old) == "table" then
							local du = (tonumber(c.up or 0) or 0) - (tonumber(old.u) or 0)
							local dd = (tonumber(c.dn or 0) or 0) - (tonumber(old.d) or 0)
							if du > 0 then ubps = math.floor(du / hs_dt) end
							if dd > 0 then dbps = math.floor(dd / hs_dt) end
						end
					end
				end
				local ob = c.outbound or ""
				local node = c.node or ""
				local is_dir, is_fin
				if use_snap_honk and c.is_direct == nil then
					local obl = ob:lower()
					if node == "" and gnow and ob ~= "" and gnow[ob] then node = gnow[ob] end
					local ndl = node:lower()
					is_dir = (obl == "direct" or obl == "autodirect" or ndl == "direct" or (obl == "d1rect" and (ndl == "" or ndl == "direct")))
					if is_dir and ndl == "direct" then node = "" end
					is_fin = (obl:find("final", 1, true) ~= nil)
				else
					is_dir = c.is_direct and true or false
					is_fin = c.is_final and true or false
				end
				push_flow(sip, sp, dip, dp, net, c.domain or "", ob, node,
					c.up or 0, c.dn or 0, is_dir, is_fin, ubps, dbps, ing)
			end
		end
	end

	local nf_ct, nf_ct_loaded = nil, false
	local function handle_ct_row(proto, os_, od_, rs_, sp1, dp1, b1, b2)
		local lan_ip, rem_ip, is_in, ing
		if os_ and od_ then
			local ok_o, ing_o = match_client(os_)
			if ok_o and ((ing_o and H.valid_ingress_peer(od_, topo, type(ing_o) == "table" and ing_o.self_ip or nil)
				and not (type(ing_o) == "table" and ing_o.is_local_endpoint and H.is_private_or_special(od_)))
				or (not ing_o and not H.is_private_or_special(od_))) then
				lan_ip, rem_ip, is_in, ing = os_, od_, false, ing_o
			elseif rs_ then
				local ok_r, ing_r = match_client(rs_)
				if ok_r and ((ing_r and H.valid_ingress_peer(os_, topo, type(ing_r) == "table" and ing_r.self_ip or nil)
					and not (type(ing_r) == "table" and ing_r.is_local_endpoint and H.is_private_or_special(os_)))
					or (not ing_r and not H.is_private_or_special(os_))) then
					lan_ip, rem_ip, is_in, ing = rs_, os_, true, ing_r
				end
			end
		end
		if lan_ip and rem_ip and (b1 + b2) > 0 then
			local lport, rport = is_in and dp1 or sp1, is_in and sp1 or dp1
			local k4 = proto .. "|" .. lan_ip .. ":" .. tostring(lport) .. ">" .. rem_ip .. ":" .. tostring(rport)
			if not seen_4t[k4] then
				seen_4t[k4] = true
				-- Tunnel<->LAN bytes cross pppoe-wan in reverse: LAN serving a remote WG peer is home WAN upload.
				local is_ing_lan = (ing ~= nil and H.is_private_or_special(rem_ip))
				local dir_in = is_in
				if is_ing_lan then dir_in = not dir_in end
				local ubps, dbps = 0, 0
				if rates_fresh then
					local r = rates[k4]
					if type(r) == "table" then ubps, dbps = tonumber(r.up_bps) or 0, tonumber(r.dn_bps) or 0 end
				else
					if not nf_ct_loaded then
						nf_ct_loaded = true
						nf_ct = load_json_map(D.NF_CT or "/tmp/zora-traffic-ct.json", nil_fn)
					end
					if type(nf_ct) == "table" then
						local ct_key = proto .. "|" .. os_ .. ":" .. tostring(sp1) .. ">" .. od_ .. ":" .. tostring(dp1)
						local old = nf_ct[ct_key]
						if type(old) == "table" then
							local old_ts = tonumber(old[3]) or 0
							local ct_dt = now - old_ts
							if old_ts > 0 and ct_dt >= 1 and ct_dt <= 60 then
								local d1 = b1 - (tonumber(old[1]) or 0)
								local d2 = b2 - (tonumber(old[2]) or 0)
								local du_ct = dir_in and d2 or d1
								local dd_ct = dir_in and d1 or d2
								if du_ct > 0 then ubps = math.floor(du_ct / ct_dt) end
								if dd_ct > 0 then dbps = math.floor(dd_ct / ct_dt) end
							end
						end
					end
				end
				push_flow(lan_ip, lport, rem_ip, rport, proto, "",
					is_ing_lan and "LAN" or "direct", "", dir_in and b2 or b1, dir_in and b1 or b2, true, false, ubps, dbps, ing)
			end
		end
	end

	if type(snap) == "table" and type(snap.ct) == "table" then
		for _, e in ipairs(snap.ct) do
			if type(e) == "table" and (e.proto == "tcp" or e.proto == "udp" or e.proto == "icmp") then
				handle_ct_row(e.proto, e.orig_src, e.orig_dst, e.rep_src,
					tonumber(e.orig_sport) or 0, tonumber(e.orig_dport) or 0,
					tonumber(e.orig_bytes) or 0, tonumber(e.rep_bytes) or 0)
			end
		end
	else
		local cf = io.open(D.NF_CONNTRACK or "/proc/net/nf_conntrack", "r")
		if cf then
			for line in cf:lines() do
				local proto = line:match("^ipv4%s+%d+%s+(%S+)")
				if proto == "tcp" or proto == "udp" or proto == "icmp" then
					local os_, rs_, idx = nil, nil, 0
					for s in line:gmatch("src=(%d+%.%d+%.%d+%.%d+)") do
						idx = idx + 1
						if idx == 1 then os_ = s elseif idx == 2 then rs_ = s; break end
					end
					local od_ = line:match("dst=(%d+%.%d+%.%d+%.%d+)")
					if os_ and od_ then
						local b1, b2, bi = 0, 0, 0
						for b in line:gmatch("bytes=(%d+)") do
							bi = bi + 1
							if bi == 1 then b1 = tonumber(b) or 0 elseif bi == 2 then b2 = tonumber(b) or 0; break end
						end
						if b1 + b2 > 0 then
							local sp1, dp1 = tonumber(line:match("sport=(%d+)")) or 0, tonumber(line:match("dport=(%d+)")) or 0
							handle_ct_row(proto, os_, od_, rs_, sp1, dp1, b1, b2)
						end
					end
				end
			end
			cf:close()
		end
	end

	table.sort(filtered, function(a, b)
		local ra = (a.up_bps or 0) + (a.dn_bps or 0)
		local rb = (b.up_bps or 0) + (b.dn_bps or 0)
		if ra ~= rb then return ra > rb end
		return a.bytes > b.bytes
	end)
	-- Apply GeoIP strictly AFTER Top-N truncation (control-plane only).
	local flows, geo_memo = H.take_n(filtered, limit), {}
	for i = 1, #flows do
		local f = flows[i]
		local dip = f.dst_ip
		if type(dip) == "string" and dip ~= "" and not H.is_private_or_special(dip) then
			local g = geo_memo[dip]
			if g == nil then g = H.geo_short(dip); geo_memo[dip] = g end
			f.dst_geo = g
		else
			f.dst_geo = ""
		end
	end
	return ok({
		flows = flows, mode = caps.proxy_active and "4way" or "direct_only",
		engine = caps.proxy_engine, engine_label = caps.proxy_label,
		total_active = total_active, matched = #filtered,
	})
end

function M.liveflows(limit, filter_mode, filter_ip) return build_liveflows(M.capabilities(false), limit, filter_mode, filter_ip) end

-- ---------- 5. Module #4: WAN Pulse & QoS Telemetry ----------

function H.ubus_iface_status(name)
	if H.is_real_exec() and H.util and type(H.util.ubus_call) == "function" then
		local doc, uerr = H.util.ubus_call("network.interface." .. name, "status", {})
		if type(doc) == "table" then return doc end
		if uerr ~= "no_ubus" then return nil end
	end
	local raw = H.exec("ubus call " .. shq("network.interface." .. name) .. " status 2>/dev/null") or ""
	if raw == "" then return nil end
	local ok_, doc = pcall(jsonc.parse, raw)
	return (ok_ and type(doc) == "table") and doc or nil
end
function H.is_valid_nonloopback_ipv4(ip)
	if type(ip) ~= "string" or ip == "" then return false end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	return a ~= nil and b ~= nil and c ~= nil and d ~= nil
		and a <= 255 and b <= 255 and c <= 255 and d <= 255 and a ~= 127 and a ~= 0
end
function H.parse_honk_upstream_dns(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	local lines = {}
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do lines[#lines + 1] = (line:gsub("#.*$", "")) end
	local depth, dns_depth, up_depth = 0, nil, nil
	for seg, br in table.concat(lines, "\n"):gmatch("([^{}]*)([{}]?)") do
		if seg == "" and br == "" then break end
		if up_depth ~= nil then
			for ip in seg:gmatch("udp://(%d+%.%d+%.%d+%.%d+):53") do
				if H.is_valid_nonloopback_ipv4(ip) then return ip end
			end
		end
		if br == "{" then
			depth = depth + 1
			if dns_depth == nil and (seg:match("^%s*dns%s*$") or seg:match("[%s;]dns%s*$")) then dns_depth = depth
			elseif dns_depth ~= nil and up_depth == nil and (seg:match("^%s*upstream%s*$") or seg:match("[%s;]upstream%s*$")) then up_depth = depth end
		elseif br == "}" then
			if up_depth ~= nil and depth == up_depth then up_depth = nil end
			if dns_depth ~= nil and depth == dns_depth then dns_depth = nil end
			if depth > 0 then depth = depth - 1 end
		end
	end
	return nil
end
function H.parse_resolv_dns(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	for line in raw:gmatch("[^\n]+") do
		local ip = (line:gsub("#.*$", "")):match("^%s*nameserver%s+(%d+%.%d+%.%d+%.%d+)%s*$")
		if ip and H.is_valid_nonloopback_ipv4(ip) then return ip end
	end
	return nil
end

function M.discover_upstream_dns(opts)
	opts = type(opts) == "table" and opts or {}
	return H.parse_honk_upstream_dns(read_all(opts.honk_config or D.HONK_CONFIG or "/etc/honk/config.dae"))
		or H.parse_resolv_dns(read_all(opts.resolv_auto or D.RESOLV_AUTO or "/tmp/resolv.conf.d/resolv.conf.auto"))
		or H.parse_resolv_dns(read_all(opts.resolv_conf or D.RESOLV_CONF or "/etc/resolv.conf"))
		or "223.5.5.5"
end

function H.discover_wan_gateway(wan_st)
	if type(wan_st) == "table" then
		local v4 = wan_st["ipv4-address"]
		if type(v4) == "table" and type(v4[1]) == "table" and H.is_valid_nonloopback_ipv4(tostring(v4[1].ptpaddress or "")) then
			return tostring(v4[1].ptpaddress)
		end
		for _, rt in ipairs(type(wan_st.route) == "table" and wan_st.route or {}) do
			if type(rt) == "table" and tostring(rt.target or "") == "0.0.0.0" and (tonumber(rt.mask) or -1) == 0
				and H.is_valid_nonloopback_ipv4(tostring(rt.nexthop or "")) then return tostring(rt.nexthop) end
		end
	end
	local gw = (H.exec("ip -4 route show default 2>/dev/null") or ""):match("default%s+via%s+(%d+%.%d+%.%d+%.%d+)")
	return (gw and H.is_valid_nonloopback_ipv4(gw)) and gw or nil
end
function H.ping_responds(ip)
	return H.is_valid_nonloopback_ipv4(ip)
		and (H.exec("ping -c 1 -W 1 " .. shq(ip) .. " 2>/dev/null") or ""):match("time=([%d%.]+)") ~= nil
end
function H.discover_wan_target(isp_dns, wan_st, now)
	now = tonumber(now) or os.time()
	local cache_path, gw_ip = D.WAN_TARGET_FILE or PATHS.WAN_TARGET, H.discover_wan_gateway(wan_st)
	local cached = load_json_map(cache_path, nil_fn)
	local age = type(cached) == "table" and (now - (tonumber(cached.ts) or 0)) or -1
	if type(cached) == "table" and H.is_valid_nonloopback_ipv4(cached.ip)
		and type(cached.label) == "string" and cached.label ~= "" and age >= 0 and age < 600
		and (cached.label ~= "WAN GW" or not gw_ip or gw_ip == cached.ip) then
		return cached.ip, cached.label
	end
	local ip, label = "223.5.5.5", "Public"
	if gw_ip and H.ping_responds(gw_ip) then ip, label = gw_ip, "WAN GW"
	elseif isp_dns and isp_dns ~= "" and isp_dns ~= "223.5.5.5" and H.ping_responds(isp_dns) then ip, label = isp_dns, "ISP DNS" end
	save_json_map(cache_path, { ip = ip, label = label, ts = now })
	return ip, label
end
function H.probe_local_dns_ms(seed, target_ip)
	local dst = (type(target_ip) == "string" and target_ip ~= "") and target_ip or "127.0.0.1"
	local ok_s, sock = pcall(nixio.socket, "inet", "dgram")
	if not ok_s or not sock then return nil end
	local id = (tonumber(seed) or os.time()) % 65536
	local hi, lo = math.floor(id / 256) % 256, id % 256
	local pkt = string.char(hi, lo, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 3) .. "www"
		.. string.char(5) .. "baidu" .. string.char(3) .. "com" .. string.char(0, 0, 1, 0, 1)
	local dns_ms = nil
	local ok_run = pcall(function()
		pcall(function() sock:setsockopt("socket", "rcvtimeo", 1, 0) end)
		local s1, us1 = nixio.gettimeofday()
		if not sock:sendto(pkt, dst, 53) then return end
		if nixio.poll and nixio.poll_flags then
			local n = nixio.poll({ { fd = sock, events = nixio.poll_flags("in") } }, 1000)
			if not (n and n > 0) then return end
		end
		local resp = sock:recv(512)
		if not resp or #resp < 12 then return end
		local r1, r2 = resp:byte(1, 2)
		if r1 ~= hi or r2 ~= lo then return end
		local s2, us2 = nixio.gettimeofday()
		dns_ms = math.floor(math.max(0.1, (s2 - s1) * 1000 + (us2 - us1) / 1000) * 10 + 0.5) / 10
	end)
	pcall(function() sock:close() end)
	return ok_run and dns_ms or nil
end
function H.read_q11_drops(wan_dev)
	local in_11 = false
	for line in (H.exec("tc -s class show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""):gmatch("[^\n]+") do
		if line:match("^class%s+hfsc%s+1:11%s+") then in_11 = true
		elseif line:match("^class%s+") then in_11 = false
		elseif in_11 then local dr = line:match("dropped%s+(%d+)"); if dr then return tonumber(dr) or 0 end end
	end
	return 0
end
function H.compute_pulse_stats(samples)
	if #samples == 0 then return 0, 0 end
	local losses, dsum, dcnt, prev_ms = 0, 0, 0, nil
	for _, s in ipairs(samples) do
		if s.cn_loss == 1 or not s.cn_ms then losses, prev_ms = losses + 1, nil
		else
			local cur = tonumber(s.cn_ms)
			if cur then if prev_ms then dsum, dcnt = dsum + math.abs(cur - prev_ms), dcnt + 1 end; prev_ms = cur end
		end
	end
	return (dcnt > 0 and (math.floor((dsum * 10 / dcnt) + 0.5) / 10) or 0), math.floor((losses * 1000 / #samples) + 0.5) / 10
end
function H.first_addr(list) return (type(list) == "table" and type(list[1]) == "table" and list[1].address) or "" end
function H.round1(x) return math.floor((tonumber(x) or 0) * 10 + 0.5) / 10 end
function H.wanpulse_tmp_path()
	if type(D.WAN_PULSE_FILE) == "string" and D.WAN_PULSE_FILE ~= "" then return D.WAN_PULSE_FILE end
	if type(D.TMP_DIR) == "string" and D.TMP_DIR ~= "" then return D.TMP_DIR .. "/zora-wan-pulse.json" end
	return PATHS.WAN_PULSE
end
function H.wanpulse_persist_path()
	if type(D.WAN_PULSE_PERSIST) == "string" and D.WAN_PULSE_PERSIST ~= "" then return D.WAN_PULSE_PERSIST end
	if type(D.STATE_DIR) == "string" and D.STATE_DIR ~= "" then return D.STATE_DIR .. "/wan_pulse.json" end
	return PATHS.WAN_PULSE_PERSIST
end
function H.wanpulse_mins_tmp_path()
	if type(D.WAN_PULSE_MINS_TMP) == "string" and D.WAN_PULSE_MINS_TMP ~= "" then return D.WAN_PULSE_MINS_TMP end
	if type(D.TMP_DIR) == "string" and D.TMP_DIR ~= "" then return D.TMP_DIR .. "/zora-wan-pulse-mins.json" end
	return PATHS.WAN_PULSE_MINS_TMP
end
function H.wanpulse_mincur_tmp_path()
	if type(D.WAN_PULSE_MINCUR_TMP) == "string" and D.WAN_PULSE_MINCUR_TMP ~= "" then return D.WAN_PULSE_MINCUR_TMP end
	if type(D.TMP_DIR) == "string" and D.TMP_DIR ~= "" then return D.TMP_DIR .. "/zora-wan-pulse-mincur.json" end
	return PATHS.WAN_PULSE_MINCUR_TMP
end
function H.wanpulse_mins_file_path()
	if type(D.WAN_PULSE_MINS_FILE) == "string" and D.WAN_PULSE_MINS_FILE ~= "" then return D.WAN_PULSE_MINS_FILE end
	if type(D.STATE_DIR) == "string" and D.STATE_DIR ~= "" then return D.STATE_DIR .. "/wan_pulse_mins.json" end
	return PATHS.WAN_PULSE_MINS_FILE
end
function H.is_daemon() return rawget(_G, "ZORA_DAEMON") == true end
function H.wanpulse_keep_days(keep_days)
	local d = tonumber(keep_days)
	if not d then
		local pol = jsonm.load_storage_policy(D.STATE_DIR)
		d = tonumber(pol and pol.wan_pulse_days) or 7
	end
	d = math.floor(d + 0.5)
	if d < 1 then d = 1 elseif d > 90 then d = 90 end
	return d
end
function H.new_wp_mcur(min_ts)
	return {
		t = min_ts, n = 0, cn_sum = 0, cn_n = 0, cn_max = -1,
		dns_sum = 0, dns_n = 0, proxy_sum = 0, proxy_n = 0,
		loss = 0, drops = 0, dirty = false,
	}
end
function H.load_wp_mcur()
	if H.is_daemon() and type(H.wp_mcur) == "table" then return H.wp_mcur end
	local mc = load_json_map(H.wanpulse_mincur_tmp_path(), nil_fn)
	if type(mc) == "table" and tonumber(mc.t) then
		if H.is_daemon() then H.wp_mcur = mc end
		return mc
	end
	return nil
end
function H.save_wp_mcur(mc)
	if H.is_daemon() then H.wp_mcur = mc end
	return save_json_map(H.wanpulse_mincur_tmp_path(), mc)
end
function H.wp_mincur_to_tuple(mc)
	local t = math.floor((tonumber(mc.t) or 0) / 60) * 60
	local cn_n, dns_n, prx_n = tonumber(mc.cn_n) or 0, tonumber(mc.dns_n) or 0, tonumber(mc.proxy_n) or 0
	local cn_avg = (cn_n > 0) and H.round1((tonumber(mc.cn_sum) or 0) / cn_n) or -1
	local cn_max = (cn_n > 0 and (tonumber(mc.cn_max) or -1) >= 0) and H.round1(tonumber(mc.cn_max)) or -1
	local dns_avg = (dns_n > 0) and H.round1((tonumber(mc.dns_sum) or 0) / dns_n) or -1
	local prx_avg = (prx_n > 0) and H.round1((tonumber(mc.proxy_sum) or 0) / prx_n) or -1
	return { t, cn_avg, cn_max, dns_avg, prx_avg, math.max(0, math.floor(tonumber(mc.loss) or 0)), math.max(0, math.floor(tonumber(mc.drops) or 0)) }
end
function H.wp_mcur_add(mc, sample, dq_drops)
	mc.n = (tonumber(mc.n) or 0) + 1
	local v_cn = tonumber(sample.cn_ms)
	if v_cn and v_cn >= 0 then
		mc.cn_sum = math.floor(((tonumber(mc.cn_sum) or 0) + v_cn) * 100 + 0.5) / 100
		mc.cn_n = (tonumber(mc.cn_n) or 0) + 1
		local prev_max = tonumber(mc.cn_max)
		if not prev_max or prev_max < 0 or v_cn > prev_max then mc.cn_max = H.round1(v_cn) end
	end
	local v_dns = tonumber(sample.dns_ms)
	if v_dns and v_dns >= 0 then
		mc.dns_sum = math.floor(((tonumber(mc.dns_sum) or 0) + v_dns) * 100 + 0.5) / 100
		mc.dns_n = (tonumber(mc.dns_n) or 0) + 1
	end
	local v_prx = tonumber(sample.proxy_ms)
	if v_prx and v_prx >= 0 then
		mc.proxy_sum = math.floor(((tonumber(mc.proxy_sum) or 0) + v_prx) * 100 + 0.5) / 100
		mc.proxy_n = (tonumber(mc.proxy_n) or 0) + 1
	end
	if (tonumber(sample.cn_loss) or 0) > 0 then
		mc.loss = (tonumber(mc.loss) or 0) + (tonumber(sample.cn_loss) or 1)
	end
	if (tonumber(dq_drops) or 0) > 0 then
		mc.drops = (tonumber(mc.drops) or 0) + dq_drops
	end
	mc.dirty = true
end
function H.load_wp_mins()
	local function is_valid(d)
		return type(d) == "table" and type(d.pts) == "table" and (#d.pts > 0 or (tonumber(d.last_flush) or 0) > 0)
	end
	local doc = load_json_map(H.wanpulse_mins_tmp_path(), nil_fn)
	local empty = false
	if not is_valid(doc) then
		doc = load_json_map(H.wanpulse_mins_file_path(), nil_fn)
		if not is_valid(doc) then
			doc = { v = 1, last_flush = 0, dirty = false, pts = {} }
			empty = true
		end
	end
	doc.v = 1
	doc.last_flush = tonumber(doc.last_flush) or 0
	doc.dirty = (doc.dirty == true)
	if type(doc.pts) ~= "table" then doc.pts = {} end
	return doc, empty
end
function H.upsert_wp_min(pts, tuple, keep_days)
	if type(pts) ~= "table" then pts = {} end
	if type(tuple) ~= "table" or not tonumber(tuple[1]) then return pts end
	local min_ts = math.floor((tonumber(tuple[1]) or 0) / 60) * 60
	tuple[1] = min_ts
	local n = #pts
	if n == 0 or (tonumber(pts[n][1]) or 0) < min_ts then
		pts[n + 1] = tuple
	elseif (tonumber(pts[n][1]) or 0) == min_ts then
		pts[n] = tuple
	else
		local found = false
		for i = n - 1, 1, -1 do
			local ti = tonumber(pts[i][1]) or 0
			if ti == min_ts then pts[i] = tuple; found = true; break
			elseif ti < min_ts then table.insert(pts, i + 1, tuple); found = true; break end
		end
		if not found then table.insert(pts, 1, tuple) end
	end
	local max_mins = math.min(H.wanpulse_keep_days(keep_days), 30) * 1440
	local excess = #pts - max_mins
	if excess > 0 then
		local trimmed = {}
		for i = excess + 1, #pts do trimmed[#trimmed + 1] = pts[i] end
		return trimmed
	end
	return pts
end
function H.prune_wp_mins(mdoc, now, keep_days)
	if type(mdoc) ~= "table" then return false end
	now = tonumber(now) or (D.now_fn and D.now_fn()) or os.time()
	local days = math.min(H.wanpulse_keep_days(keep_days), 30)
	local cutoff, max_mins = now - days * 86400, days * 1440
	local changed = false
	if type(mdoc.pts) ~= "table" then mdoc.pts = {}; return false end
	local kept, prev_t, need_sort = {}, -1, false
	for _, p in ipairs(mdoc.pts) do
		local pt = (type(p) == "table") and tonumber(p[1]) or nil
		if pt and pt >= cutoff then
			if pt < prev_t then need_sort = true end
			prev_t = pt
			kept[#kept + 1] = p
		else
			changed = true
		end
	end
	if need_sort then
		table.sort(kept, function(a, b) return (tonumber(a[1]) or 0) < (tonumber(b[1]) or 0) end)
		changed = true
	end
	if #kept > max_mins then
		changed = true
		local trimmed = {}
		for i = #kept - max_mins + 1, #kept do trimmed[#trimmed + 1] = kept[i] end
		kept = trimmed
	end
	mdoc.pts = kept
	return changed
end
function H.load_wp_mins_merged()
	local mdoc = H.load_wp_mins()
	local mcur = H.load_wp_mcur()
	if type(mcur) == "table" and tonumber(mcur.t) and (tonumber(mcur.n) or 0) > 0 then
		mdoc.pts = H.upsert_wp_min(mdoc.pts, H.wp_mincur_to_tuple(mcur))
	end
	return mdoc
end
function H.flush_wp_mins(now, force, keep_days, seed_last_flush)
	local mdoc, m_empty = H.load_wp_mins()
	local mcur = H.load_wp_mcur()
	local mcur_has_new = (type(mcur) == "table" and tonumber(mcur.t) ~= nil and (tonumber(mcur.n) or 0) > 0 and mcur.dirty ~= false)
	if m_empty and not mcur_has_new then return true, false end
	if m_empty and (tonumber(seed_last_flush) or 0) > 0 then
		mdoc.last_flush = tonumber(seed_last_flush)
	end
	local is_dirty = (mdoc.dirty == true) or mcur_has_new
	if not is_dirty then return true, false end
	if not (force == true or (now - (tonumber(mdoc.last_flush) or 0)) >= WAN_PULSE_FLUSH_SEC) then
		return true, false
	end
	-- Upsert active mcur by min_ts (replaces existing entry, zero double-counting)
	if mcur_has_new then
		mdoc.pts = H.upsert_wp_min(mdoc.pts, H.wp_mincur_to_tuple(mcur), keep_days)
	end
	H.prune_wp_mins(mdoc, now, keep_days)
	local prev_flush = tonumber(mdoc.last_flush) or 0
	mdoc.last_flush = now; mdoc.dirty = false
	if save_json_map(H.wanpulse_mins_file_path(), mdoc) == false then
		mdoc.dirty = true; mdoc.last_flush = prev_flush
		return false, false
	end
	save_json_map(H.wanpulse_mins_tmp_path(), mdoc)
	if mcur_has_new then
		mcur.dirty = false
		H.save_wp_mcur(mcur)
	end
	return true, true
end
local function is_nonempty_wanpulse(doc)
	if type(doc) ~= "table" then return false end
	if type(doc.samples) == "table" and #doc.samples > 0 then return true end
	if type(doc.hourly) == "table" and #doc.hourly > 0 then return true end
	if type(doc.ip_changes) == "table" and #doc.ip_changes > 0 then return true end
	return tonumber(doc.ts) ~= nil
end
local function load_wanpulse_doc()
	local doc = load_json_map(H.wanpulse_tmp_path(), nil_fn)
	local empty = false
	if not is_nonempty_wanpulse(doc) then
		doc = load_json_map(H.wanpulse_persist_path(), nil_fn)
		if not is_nonempty_wanpulse(doc) then
			doc = { samples = {}, hourly = {}, ip_changes = {}, wan_ip = "", wan_ip6 = "", last_flush = 0, dirty = false }
			empty = true
		end
	end
	if type(doc.samples) ~= "table" then doc.samples = {} end
	if type(doc.hourly) ~= "table" then doc.hourly = {} end
	if type(doc.ip_changes) ~= "table" then doc.ip_changes = {} end
	if doc.wan_ip == nil then doc.wan_ip = "" end
	if doc.wan_ip6 == nil then doc.wan_ip6 = "" end
	return doc, empty
end
local function prune_wanpulse_doc(doc, now, keep_days)
	if type(doc) ~= "table" then return false end
	now = tonumber(now) or (D.now_fn and D.now_fn()) or os.time()
	local days = H.wanpulse_keep_days(keep_days)
	local cutoff = now - days * 86400
	local changed = false
	if type(doc.hourly) ~= "table" then
		doc.hourly = {}
	else
		local kept = {}
		for _, b in ipairs(doc.hourly) do
			local bts = type(b) == "table" and tonumber(b.ts) or nil
			if bts and bts >= cutoff then kept[#kept + 1] = b else changed = true end
		end
		table.sort(kept, function(a, b) return (tonumber(a.ts) or 0) < (tonumber(b.ts) or 0) end)
		local max_h = days * 24 + 2
		if #kept > max_h then
			changed = true
			local trimmed = {}
			for i = #kept - max_h + 1, #kept do trimmed[#trimmed + 1] = kept[i] end
			kept = trimmed
		end
		doc.hourly = kept
	end
	if type(doc.ip_changes) ~= "table" then
		doc.ip_changes = {}
	else
		local kept_ip = {}
		for _, c in ipairs(doc.ip_changes) do
			local cts = type(c) == "table" and tonumber(c.ts) or nil
			if cts and cts >= cutoff then kept_ip[#kept_ip + 1] = c else changed = true end
		end
		if #kept_ip > 50 then
			changed = true
			local trimmed = {}
			for i = #kept_ip - 50 + 1, #kept_ip do trimmed[#trimmed + 1] = kept_ip[i] end
			kept_ip = trimmed
		end
		doc.ip_changes = kept_ip
	end
	return changed
end

function M.wanpulse_sample(now)
	now = tonumber(now) or (D.now_fn and D.now_fn()) or os.time()
	local caps = M.capabilities(false)
	local wan_st, wan6_st = H.ubus_iface_status("wan") or {}, H.ubus_iface_status("wan6")
	local wan_dev = H.clean_dev(wan_st.l3_device) or H.clean_dev(wan_st.device) or H.detect_wan_dev()

	local wan_ip, wan_ip6 = H.first_addr(wan_st["ipv4-address"]), H.first_addr(wan_st["ipv6-address"])
	if wan_ip6 == "" and type(wan6_st) == "table" then
		wan_ip6 = H.first_addr(wan6_st["ipv6-address"])
		if wan_ip6 == "" then
			local pfx = wan6_st["ipv6-prefix"]
			if type(pfx) == "table" and type(pfx[1]) == "table" and pfx[1].address then
				wan_ip6 = tostring(pfx[1].address) .. "/" .. tostring(pfx[1].mask or 64)
			end
		end
	end

	local isp_dns = M.discover_upstream_dns()
	local wan_target, wan_target_label = H.discover_wan_target(isp_dns, wan_st, now)
	local ping_ms = (H.exec("ping -c 1 -W 2 " .. shq(wan_target) .. " 2>/dev/null") or ""):match("time=([%d%.]+)")
	local cn_ms = ping_ms and (math.floor((tonumber(ping_ms) or 0) * 10 + 0.5) / 10) or nil
	local proxy_ms, proxy_target = nil, ""
	if caps.proxy_active then
		local pm = get_proxy()
		local pms, psrc = pm.probe_proxy_latency(pm.detect(false))
		proxy_ms = pms
		if type(psrc) == "string" and psrc ~= "" then proxy_target = psrc
		elseif type(psrc) == "table" and type(psrc.node) == "string" and psrc.node ~= "" then proxy_target = psrc.node end
	end

	local doc = load_wanpulse_doc()
	local keep_days = H.wanpulse_keep_days()
	local function rec_ip(kind, old_ip, new_ip)
		if new_ip == "" or new_ip == old_ip then return end
		if old_ip ~= "" or #doc.ip_changes == 0 then
			doc.ip_changes[#doc.ip_changes + 1] = { ts = now, kind = kind, old_ip = old_ip, new_ip = new_ip }
			while #doc.ip_changes > 50 do table.remove(doc.ip_changes, 1) end
		end
	end
	rec_ip("ipv4", tostring(doc.wan_ip or ""), wan_ip)
	rec_ip("ipv6", tostring(doc.wan_ip6 or ""), wan_ip6)

	local prev_q11 = (#doc.samples > 0 and tonumber(doc.samples[#doc.samples].q11_drops)) or tonumber(doc.last_q11_drops)
	local dns_ms
	if D.probe_dns_ms then dns_ms = D.probe_dns_ms(now, isp_dns)
	else dns_ms = H.probe_local_dns_ms(now, isp_dns) end
	local sample = {
		ts = now, cn_ms = cn_ms, cn_loss = cn_ms and 0 or 1, dns_ms = dns_ms,
		proxy_ms = proxy_ms, q11_drops = caps.qosmate and H.read_q11_drops(wan_dev) or nil,
	}
	local dq_drops = 0
	local v_q11 = tonumber(sample.q11_drops)
	if v_q11 and v_q11 >= 0 then
		if prev_q11 ~= nil then
			local dq = (v_q11 >= prev_q11) and (v_q11 - prev_q11) or v_q11
			if dq > 0 then dq_drops = dq; sample.drops = dq end
		end
		doc.last_q11_drops = v_q11
	end
	doc.samples[#doc.samples + 1] = sample
	while #doc.samples > WAN_PULSE_MAX_SAMPLES do table.remove(doc.samples, 1) end

	-- Update compact 1-minute RRD accumulator and roll over on minute boundary
	local min_ts = math.floor(now / 60) * 60
	local mcur = H.load_wp_mcur()
	if type(mcur) == "table" and tonumber(mcur.t) and tonumber(mcur.t) ~= min_ts then
		if (tonumber(mcur.n) or 0) > 0 then
			local mdoc, m_empty = H.load_wp_mins()
			if m_empty and (tonumber(doc.last_flush) or 0) > 0 then
				mdoc.last_flush = tonumber(doc.last_flush)
			end
			mdoc.pts = H.upsert_wp_min(mdoc.pts, H.wp_mincur_to_tuple(mcur), keep_days)
			H.prune_wp_mins(mdoc, now, keep_days)
			mdoc.dirty = true
			save_json_map(H.wanpulse_mins_tmp_path(), mdoc)
		end
		mcur = H.new_wp_mcur(min_ts)
	elseif not (type(mcur) == "table" and tonumber(mcur.t) == min_ts) then
		mcur = H.new_wp_mcur(min_ts)
	end
	H.wp_mcur_add(mcur, sample, dq_drops)
	H.save_wp_mcur(mcur)

	-- Update compact hourly rollup bucket
	local hkey, hts = os.date("%Y-%m-%d %H", now), math.floor(now / 3600) * 3600
	local b = doc.hourly[#doc.hourly]
	if not (type(b) == "table" and b.h == hkey) then
		b = nil
		for i = #doc.hourly, 1, -1 do
			if type(doc.hourly[i]) == "table" and doc.hourly[i].h == hkey then b = doc.hourly[i]; break end
		end
		if not b then
			b = { h = hkey, ts = hts, n = 0, cn_sum = 0, cn_n = 0, dns_sum = 0, dns_n = 0, proxy_sum = 0, proxy_n = 0, loss = 0, drops = 0 }
			doc.hourly[#doc.hourly + 1] = b
		end
	end
	b.n = (tonumber(b.n) or 0) + 1
	local v_cn = tonumber(sample.cn_ms)
	if v_cn and v_cn >= 0 then
		b.cn_sum = math.floor(((tonumber(b.cn_sum) or 0) + v_cn) * 100 + 0.5) / 100
		b.cn_n = (tonumber(b.cn_n) or 0) + 1
		local prev_max = tonumber(b.cn_max)
		if not prev_max or v_cn > prev_max then b.cn_max = H.round1(v_cn) end
	end
	local v_dns = tonumber(sample.dns_ms)
	if v_dns and v_dns >= 0 then
		b.dns_sum = math.floor(((tonumber(b.dns_sum) or 0) + v_dns) * 100 + 0.5) / 100
		b.dns_n = (tonumber(b.dns_n) or 0) + 1
	end
	local v_prx = tonumber(sample.proxy_ms)
	if v_prx and v_prx >= 0 then
		b.proxy_sum = math.floor(((tonumber(b.proxy_sum) or 0) + v_prx) * 100 + 0.5) / 100
		b.proxy_n = (tonumber(b.proxy_n) or 0) + 1
	end
	if (tonumber(sample.cn_loss) or 0) > 0 then
		b.loss = (tonumber(b.loss) or 0) + (tonumber(sample.cn_loss) or 1)
	end
	if dq_drops > 0 then
		b.drops = (tonumber(b.drops) or 0) + dq_drops
	end

	prune_wanpulse_doc(doc, now, keep_days)

	-- Clone latest so luci.jsonc.stringify does not treat the shared reference with doc.samples[#] as a cycle (emitting null)
	local latest = {}
	for k, v in pairs(sample) do latest[k] = v end
	local jitter_ms, loss_pct = H.compute_pulse_stats(doc.samples)
	doc.ts, doc.wan_dev, doc.wan_up, doc.wan_uptime = now, wan_dev, (wan_st.up == true), tonumber(wan_st.uptime) or 0
	doc.wan_ip, doc.wan_ip6, doc.wan_target, doc.wan_target_label = wan_ip, wan_ip6, wan_target, wan_target_label
	doc.dns_target, doc.proxy_target, doc.jitter_ms, doc.loss_pct, doc.latest = isp_dns .. ":53", proxy_target, jitter_ms, loss_pct, latest
	doc.proxy_active = caps.proxy_active and true or false
	doc.dirty = true
	-- 900s dirty-gated flash checkpoint for both hourly doc and 1m RRD
	local doc_prev_flush = tonumber(doc.last_flush) or 0
	if doc.dirty == true and (now - doc_prev_flush) >= WAN_PULSE_FLUSH_SEC then
		doc.last_flush = now; doc.dirty = false
		if save_json_map(H.wanpulse_persist_path(), doc) == false then
			doc.dirty = true; doc.last_flush = doc_prev_flush
		end
	end
	H.flush_wp_mins(now, false, keep_days, doc_prev_flush)
	save_json_map(H.wanpulse_tmp_path(), doc)
	return doc
end

function M.wanpulse_flush(now, force)
	now = tonumber(now) or (D.now_fn and D.now_fn()) or os.time()
	local doc, is_empty = load_wanpulse_doc()
	local keep_days = H.wanpulse_keep_days()
	local doc_prev_flush = (not is_empty) and (tonumber(doc.last_flush) or 0) or 0
	local ok_all, flushed_any = true, false
	if not is_empty and doc.dirty == true and (force == true or (now - doc_prev_flush) >= WAN_PULSE_FLUSH_SEC) then
		doc.last_flush = now; doc.dirty = false
		if save_json_map(H.wanpulse_persist_path(), doc) == false then
			doc.dirty = true; doc.last_flush = doc_prev_flush
			ok_all = false
		else
			save_json_map(H.wanpulse_tmp_path(), doc)
			flushed_any = true
		end
	end
	local ok_m, fl_m = H.flush_wp_mins(now, force, keep_days, doc_prev_flush)
	if not ok_m then ok_all = false end
	if fl_m then flushed_any = true end
	if not ok_all then return { ok = false, flushed = flushed_any } end
	if flushed_any then return { ok = true, flushed = true, last_flush = now } end
	return { ok = true, flushed = false }
end

H.WP_SPAN_SECS = {
	["15m"] = 900, ["1h"] = 3600, ["6h"] = 21600, ["24h"] = 86400,
	["7d"] = 604800, ["30d"] = 2592000, ["90d"] = 7776000,
}

function M.wanpulseseries(opts)
	opts = type(opts) == "table" and opts or {}
	local now = (D.now_fn and D.now_fn()) or os.time()
	local max_pts = math.max(30, math.min(360, math.floor(tonumber(opts.max_points) or 160)))
	local span = trim(tostring(opts.span or "")):lower()
	local rs, re = tonumber(opts.start_ts), tonumber(opts.end_ts)
	local has_custom = (rs ~= nil and re ~= nil and re > rs)
	local s_ts, e_ts
	if has_custom then
		s_ts, e_ts = math.floor(rs), math.floor(re)
		if e_ts > now + 60 then e_ts = now + 60 end
		if e_ts - s_ts < 120 then s_ts = e_ts - 120 end
	elseif H.WP_SPAN_SECS[span] then
		s_ts, e_ts = now - H.WP_SPAN_SECS[span], now
	elseif span == "all" then
		s_ts, e_ts = 0, now
	else
		span = "15m"; s_ts, e_ts = now - 900, now
	end

	local doc = load_wanpulse_doc()
	local live_samples = type(doc.samples) == "table" and doc.samples or {}
	local mpts = H.load_wp_mins_merged().pts or {}
	local hourly = type(doc.hourly) == "table" and doc.hourly or {}

	local earliest, day_set = nil, {}
	local function track_ts(t)
		t = tonumber(t)
		if not t or t <= 0 then return end
		if not earliest or t < earliest then earliest = t end
		day_set[os.date("%Y-%m-%d", t)] = true
	end
	for _, s in ipairs(live_samples) do if type(s) == "table" then track_ts(s.ts) end end
	for _, p in ipairs(mpts) do if type(p) == "table" then track_ts(p[1]) end end
	for _, b in ipairs(hourly) do if type(b) == "table" then track_ts(b.ts) end end
	local available_days = {}
	for dk in pairs(day_set) do available_days[#available_days + 1] = dk end
	table.sort(available_days)

	if not has_custom and span == "all" then
		s_ts = (earliest and earliest > 0 and earliest < e_ts) and earliest or (e_ts - 900)
		if e_ts - s_ts < 120 then s_ts = e_ts - 120 end
	end

	local function pos_ms(v)
		v = tonumber(v)
		return (v ~= nil and v >= 0) and H.round1(v) or nil
	end

	-- Extract normalized candidate points for each tier within [s_ts, e_ts]
	local pts_15s, prev_q = {}, nil
	for _, s in ipairs(live_samples) do
		if type(s) == "table" then
			local t = tonumber(s.ts)
			local cur_q = tonumber(s.q11_drops)
			local dp = tonumber(s.drops)
			if dp == nil then
				if cur_q and cur_q >= 0 and prev_q ~= nil then
					dp = (cur_q >= prev_q) and (cur_q - prev_q) or cur_q
				else
					dp = 0
				end
			end
			if cur_q and cur_q >= 0 then prev_q = cur_q end
			if t and t >= s_ts and t <= e_ts then
				local cn = pos_ms(s.cn_ms)
				pts_15s[#pts_15s + 1] = {
					ts = t, cn_ms = cn, cn_max = cn,
					dns_ms = pos_ms(s.dns_ms), proxy_ms = pos_ms(s.proxy_ms),
					loss = (tonumber(s.cn_loss) or 0) > 0 and math.floor(tonumber(s.cn_loss) or 1) or 0,
					drops = math.max(0, math.floor(dp or 0)),
				}
			end
		end
	end
	table.sort(pts_15s, function(a, b) return a.ts < b.ts end)

	local m_start, m_end, pts_1m = math.floor(s_ts / 60) * 60, math.floor(e_ts / 60) * 60, {}
	for _, p in ipairs(mpts) do
		if type(p) == "table" then
			local t = tonumber(p[1])
			if t and t >= m_start and t <= m_end then
				local cn = pos_ms(p[2])
				pts_1m[#pts_1m + 1] = {
					ts = t, cn_ms = cn, cn_max = pos_ms(p[3]) or cn,
					dns_ms = pos_ms(p[4]), proxy_ms = pos_ms(p[5]),
					loss = math.max(0, math.floor(tonumber(p[6]) or 0)),
					drops = math.max(0, math.floor(tonumber(p[7]) or 0)),
				}
			end
		end
	end
	table.sort(pts_1m, function(a, b) return a.ts < b.ts end)

	local h_start, h_end, pts_1h, hourly_probes = math.floor(s_ts / 3600) * 3600, math.floor(e_ts / 3600) * 3600, {}, 0
	for _, b in ipairs(hourly) do
		if type(b) == "table" then
			local t = tonumber(b.ts)
			if t and t >= h_start and t <= h_end then
				local cn_n, dns_n, prx_n = tonumber(b.cn_n) or 0, tonumber(b.dns_n) or 0, tonumber(b.proxy_n) or 0
				local cn = (cn_n > 0) and H.round1((tonumber(b.cn_sum) or 0) / cn_n) or nil
				local cn_mx = (cn_n > 0 and tonumber(b.cn_max)) and H.round1(tonumber(b.cn_max)) or cn
				pts_1h[#pts_1h + 1] = {
					ts = t, cn_ms = cn, cn_max = cn_mx,
					dns_ms = (dns_n > 0) and H.round1((tonumber(b.dns_sum) or 0) / dns_n) or nil,
					proxy_ms = (prx_n > 0) and H.round1((tonumber(b.proxy_sum) or 0) / prx_n) or nil,
					loss = math.max(0, math.floor(tonumber(b.loss) or 0)),
					drops = math.max(0, math.floor(tonumber(b.drops) or 0)),
				}
				hourly_probes = hourly_probes + (tonumber(b.n) or 0)
			end
		end
	end
	table.sort(pts_1h, function(a, b) return a.ts < b.ts end)

	-- Resolution selection with graceful fallback when preferred tier has 0 points in range
	local has_live, has_mins, has_hourly = (#pts_15s > 0), (#pts_1m > 0), (#pts_1h > 0)
	local dur, res, base_step, raw_pts = e_ts - s_ts, nil, nil, nil
	if (not has_custom and span == "15m") or (dur <= 1800 and has_live) then
		res, base_step, raw_pts = "15s", 15, pts_15s
	elseif dur <= 72 * 3600 and has_mins then
		res, base_step, raw_pts = "1m", 60, pts_1m
	elseif has_hourly then
		res, base_step, raw_pts = "1h", 3600, pts_1h
	elseif has_mins then
		res, base_step, raw_pts = "1m", 60, pts_1m
	elseif has_live then
		res, base_step, raw_pts = "15s", 15, pts_15s
	else
		if dur <= 1800 then res, base_step = "15s", 15
		elseif dur <= 72 * 3600 then res, base_step = "1m", 60
		else res, base_step = "1h", 3600 end
		raw_pts = {}
	end
	if #raw_pts == 0 then
		if res == "15s" then
			if has_mins then res, base_step, raw_pts = "1m", 60, pts_1m
			elseif has_hourly then res, base_step, raw_pts = "1h", 3600, pts_1h end
		elseif res == "1m" then
			if has_hourly then res, base_step, raw_pts = "1h", 3600, pts_1h
			elseif has_live then res, base_step, raw_pts = "15s", 15, pts_15s end
		else
			if has_mins then res, base_step, raw_pts = "1m", 60, pts_1m
			elseif has_live then res, base_step, raw_pts = "15s", 15, pts_15s end
		end
	end

	-- Exact window summary over pre-downsample points
	local cn_vals, cn_sum, cn_min, cn_max = {}, 0, nil, nil
	local dns_sum, dns_n, prx_sum, prx_n = 0, 0, 0, 0
	local loss_cnt, drops_sum, m_denom = 0, 0, 0
	for _, p in ipairs(raw_pts) do
		if p.cn_ms ~= nil then
			cn_vals[#cn_vals + 1] = p.cn_ms
			cn_sum = cn_sum + p.cn_ms
			if not cn_min or p.cn_ms < cn_min then cn_min = p.cn_ms end
			if not cn_max or p.cn_ms > cn_max then cn_max = p.cn_ms end
		end
		if p.cn_max ~= nil and (not cn_max or p.cn_max > cn_max) then cn_max = p.cn_max end
		if p.dns_ms ~= nil then dns_sum = dns_sum + p.dns_ms; dns_n = dns_n + 1 end
		if p.proxy_ms ~= nil then prx_sum = prx_sum + p.proxy_ms; prx_n = prx_n + 1 end
		loss_cnt = loss_cnt + (p.loss or 0)
		drops_sum = drops_sum + (p.drops or 0)
		m_denom = m_denom + math.max(1, (p.cn_ms ~= nil and 1 or 0) + (p.loss or 0))
	end
	local cn_p95 = nil
	if #cn_vals > 0 then
		table.sort(cn_vals)
		local p95_i = math.max(1, math.min(#cn_vals, math.ceil(#cn_vals * 0.95)))
		cn_p95 = H.round1(cn_vals[p95_i])
	end
	local loss_pct = 0
	if #raw_pts > 0 and loss_cnt > 0 then
		local denom = (res == "1h" and hourly_probes > 0) and hourly_probes
			or (res == "15s" and #raw_pts)
			or m_denom
		if denom > 0 then loss_pct = H.round1(math.min(100, loss_cnt * 100 / denom)) end
	end
	local summary = {
		cn_avg = (#cn_vals > 0) and H.round1(cn_sum / #cn_vals) or nil,
		cn_p95 = cn_p95,
		cn_max = cn_max and H.round1(cn_max) or nil,
		cn_min = cn_min and H.round1(cn_min) or nil,
		dns_avg = (dns_n > 0) and H.round1(dns_sum / dns_n) or nil,
		proxy_avg = (prx_n > 0) and H.round1(prx_sum / prx_n) or nil,
		loss_cnt = loss_cnt,
		loss_pct = loss_pct,
		drops = drops_sum,
		count = #raw_pts,
	}

	-- Stride downsampling preserving peak cn_max and summing loss & drops
	local step_sec, pts = base_step, raw_pts
	if #raw_pts > max_pts then
		local k = math.ceil(#raw_pts / max_pts)
		step_sec = base_step * k
		pts = {}
		local i = 1
		while i <= #raw_pts do
			local j = math.min(#raw_pts, i + k - 1)
			local c_sum, c_n, c_max = 0, 0, nil
			local d_sum, d_n, p_sum, p_n, l_sum, dr_sum = 0, 0, 0, 0, 0, 0
			for idx = i, j do
				local r = raw_pts[idx]
				if r.cn_ms ~= nil then
					c_sum = c_sum + r.cn_ms; c_n = c_n + 1
					if not c_max or r.cn_ms > c_max then c_max = r.cn_ms end
				end
				if r.cn_max ~= nil and (not c_max or r.cn_max > c_max) then c_max = r.cn_max end
				if r.dns_ms ~= nil then d_sum = d_sum + r.dns_ms; d_n = d_n + 1 end
				if r.proxy_ms ~= nil then p_sum = p_sum + r.proxy_ms; p_n = p_n + 1 end
				l_sum = l_sum + (r.loss or 0)
				dr_sum = dr_sum + (r.drops or 0)
			end
			pts[#pts + 1] = {
				ts = raw_pts[i].ts,
				cn_ms = (c_n > 0) and H.round1(c_sum / c_n) or nil,
				cn_max = c_max and H.round1(c_max) or nil,
				dns_ms = (d_n > 0) and H.round1(d_sum / d_n) or nil,
				proxy_ms = (p_n > 0) and H.round1(p_sum / p_n) or nil,
				loss = l_sum,
				drops = dr_sum,
			}
			i = j + 1
		end
	end

	local proxy_active = doc.proxy_active
	if proxy_active == nil then
		local caps = M.capabilities(false)
		proxy_active = caps and caps.proxy_active == true or false
	end
	return ok({
		ok = true,
		resolution = res,
		step_sec = step_sec,
		start_ts = s_ts,
		end_ts = e_ts,
		min_ts = earliest or s_ts,
		max_ts = now,
		available_days = available_days,
		points = pts,
		summary = summary,
		proxy_active = proxy_active == true,
		wan_target = doc.wan_target or "",
		dns_target = doc.dns_target or "",
		proxy_target = doc.proxy_target or "",
	})
end

local function build_wanpulse(caps, opts)
	if H.snap and H.snap.wan_pulse then return H.snap.wan_pulse end
	local skip_mins = (type(opts) == "table" and opts.skip_mins == true)
	local doc, is_empty = load_wanpulse_doc()
	if is_empty then doc = M.wanpulse_sample() end
	local pol = jsonm.load_storage_policy(D.STATE_DIR)
	local hourly_out = {}
	for _, b in ipairs(type(doc.hourly) == "table" and doc.hourly or {}) do
		if type(b) == "table" then
			local n = tonumber(b.n) or 0
			local cn_n = tonumber(b.cn_n) or 0
			local dns_n = tonumber(b.dns_n) or 0
			local prx_n = tonumber(b.proxy_n) or 0
			local loss = tonumber(b.loss) or 0
			hourly_out[#hourly_out + 1] = {
				ts = tonumber(b.ts) or 0,
				h = tostring(b.h or ""),
				n = n,
				cn_ms = (cn_n > 0) and H.round1((tonumber(b.cn_sum) or 0) / cn_n) or nil,
				cn_max = (cn_n > 0 and tonumber(b.cn_max)) and H.round1(tonumber(b.cn_max)) or nil,
				dns_ms = (dns_n > 0) and H.round1((tonumber(b.dns_sum) or 0) / dns_n) or nil,
				proxy_ms = (prx_n > 0) and H.round1((tonumber(b.proxy_sum) or 0) / prx_n) or nil,
				loss = loss,
				loss_pct = (n > 0) and H.round1(loss * 100 / n) or 0,
				drops = tonumber(b.drops) or 0,
			}
		end
	end
	local all_samples = type(doc.samples) == "table" and doc.samples or {}
	local snap_samples = all_samples
	if #all_samples > 60 then
		snap_samples = {}
		for i = #all_samples - 59, #all_samples do snap_samples[#snap_samples + 1] = all_samples[i] end
	end
	local mpts = skip_mins and {} or (H.load_wp_mins_merged().pts or {})
	local min_ts, max_ts = nil, nil
	local function upd_bounds(t)
		t = tonumber(t)
		if not t or t <= 0 then return end
		if not min_ts or t < min_ts then min_ts = t end
		if not max_ts or t > max_ts then max_ts = t end
	end
	for _, s in ipairs(all_samples) do if type(s) == "table" then upd_bounds(s.ts) end end
	if #mpts > 0 then upd_bounds(mpts[1][1]); upd_bounds(mpts[#mpts][1]) end
	for _, b in ipairs(hourly_out) do upd_bounds(b.ts) end
	local now_ts = (D.now_fn and D.now_fn()) or os.time()

	local out = {}
	for k, v in pairs(doc) do
		if k ~= "dirty" and k ~= "last_flush" and k ~= "last_q11_drops" then out[k] = v end
	end
	out.samples = snap_samples
	out.hourly = hourly_out
	local geo_memo = {}
	local function memo_geo(ip)
		if type(ip) ~= "string" or ip == "" then return "" end
		local v = geo_memo[ip]
		if v ~= nil then return v end
		v = H.geo_short(ip)
		geo_memo[ip] = v
		return v
	end
	out.wan_ip_geo = memo_geo(out.wan_ip)
	out.wan_ip6_geo = memo_geo(out.wan_ip6)
	local ip_changes_out = {}
	local raw_changes = type(doc.ip_changes) == "table" and doc.ip_changes or {}
	local ch_start = (#raw_changes > 50) and (#raw_changes - 49) or 1
	for i = ch_start, #raw_changes do
		local c = raw_changes[i]
		if type(c) == "table" then
			local row = {}
			for ck, cv in pairs(c) do row[ck] = cv end
			row.old_geo = memo_geo(c.old_ip)
			row.new_geo = memo_geo(c.new_ip)
			ip_changes_out[#ip_changes_out + 1] = row
		end
	end
	out.ip_changes = ip_changes_out
	out.retention_days = tonumber(pol and pol.wan_pulse_days) or 7
	out.persisted_mins = #mpts
	out.persisted_hours = #hourly_out
	out.min_ts = min_ts or tonumber(doc.ts) or now_ts
	out.max_ts = max_ts or tonumber(doc.ts) or now_ts
	if not out.wan_target or out.wan_target == "" then out.wan_target, out.wan_target_label = "223.5.5.5", out.wan_target_label or "Public" end
	if not out.dns_target or out.dns_target == "" then out.dns_target = M.discover_upstream_dns() .. ":53" end
	if out.proxy_target == nil then out.proxy_target = "" end
	out.proxy_active, out.proxy_label, out.qosmate = caps.proxy_active and true or false, caps.proxy_label, caps.qosmate and true or false
	local res = ok(out)
	if H.snap and not skip_mins then H.snap.wan_pulse = res end
	return res
end

function M.wanpulse() return build_wanpulse(M.capabilities(false)) end

-- ---------- 6. Module #5: Ingress & Edge Security Radar ----------

function M.ingressradar()
	if H.snap and H.snap.ingress_radar then return H.snap.ingress_radar end
	local now_ts, sd = os.time(), sdir()
	local cutoff = now_ts - 86400
	local dev_by_mac = H.index_devices("mac", true)
	local known = H.cached_json(sd .. "/known_devices.json", empty_tbl)
	local oui_cache = H.cached_json(sd .. "/oui_cache.json", empty_tbl)

	local pending = {}
	for mac, meta in pairs(H.cached_json(D.PENDING_FILE or (sd .. "/pending.json"), empty_tbl)) do
		local ml = tostring(mac):lower()
		if not known[ml] and type(meta) == "table" then
			local dv, oui_e = dev_by_mac[ml], oui_cache[ml:sub(1, 8)]
			pending[#pending + 1] = {
				mac = ml, ip = (dv and dv.ip) or meta.ip or "", host = (dv and dv.host) or meta.host or "",
				vendor = (dv and dv.vendor) or (type(oui_e) == "table" and oui_e.v) or "",
				first = tonumber(meta.first) or 0, online = dv and dv.online or false,
			}
		end
	end
	table.sort(pending, function(a, b) return a.first > b.first end)

	local fail_24h, cc_counts = 0, {}
	local lf = io.open(D.LOGIN_LOG or (sd .. "/login.log"), "r")
	if lf then
		for line in lf:lines() do
			local ts_s, _, result, ip = line:match("^(%d+)|([^|]*)|([^|]*)|([^|]*)")
			if ts_s and result == "failure" and (tonumber(ts_s) or 0) >= cutoff then
				fail_24h = fail_24h + 1
				local cc = H.geo_country(ip)
				if cc ~= "" then cc_counts[cc] = (cc_counts[cc] or 0) + 1 end
			end
		end
		lf:close()
	end
	local cc_arr = {}
	for cc, cnt in pairs(cc_counts) do cc_arr[#cc_arr + 1] = { cc = cc, count = cnt } end
	table.sort(cc_arr, function(a, b) if a.count ~= b.count then return a.count > b.count end; return a.cc < b.cc end)

	local auto_24h, active_blocks, feed_rules, block_arr = 0, 0, 0, {}
	for ip, meta in pairs(H.cached_json(sd .. "/blocked_ips.json", empty_tbl)) do
		if type(meta) == "table" then
			local exp = tonumber(meta.expires)
			if not (exp and exp > 0 and exp <= now_ts) then
				local ts = tonumber(meta.since) or 0
				if meta.source == "auto" and ts >= cutoff then auto_24h = auto_24h + 1 end
				if meta.source == "feed" then
					feed_rules = feed_rules + 1
				else
					active_blocks = active_blocks + 1
					block_arr[#block_arr + 1] = { ip = ip, note = meta.note or "", source = meta.source or "manual", ts = ts, expires = meta.expires }
				end
			end
		end
	end
	table.sort(block_arr, function(a, b) return a.ts > b.ts end)
	local recent_blocks = H.take_n(block_arr, 50)
	for _, b in ipairs(recent_blocks) do b.cc = H.geo_country(b.ip) end

	local patched = ((read_all("/usr/share/ucode/luci/dispatcher.uc") or ""):find("zora-realip", 1, true) ~= nil)
	local has_proxy = next(H.cached_json(sd .. "/trusted_proxies.json", empty_tbl)) ~= nil
	local res = ok({
		countries = H.take_n(cc_arr, 8), recent_blocks = recent_blocks, pending = pending,
		active_blocks = active_blocks, feed_rules = feed_rules,
		fail_24h = fail_24h, auto_24h = auto_24h, realip_ok = patched or (not has_proxy),
	})
	if H.snap then H.snap.ingress_radar = res end
	return res
end

-- ---------- 6b. Proxy Map (Hub + Ingress + Egress Topology) ----------

H.NODE_FLAGS = {
	{ "🇭🇰", "HK" }, { "🇹🇼", "TW" }, { "🇲🇴", "MO" }, { "🇯🇵", "JP" }, { "🇸🇬", "SG" }, { "🇰🇷", "KR" }, { "🇺🇸", "US" }, { "🇩🇪", "DE" },
	{ "🇬🇧", "GB" }, { "🇫🇷", "FR" }, { "🇳🇱", "NL" }, { "🇨🇦", "CA" }, { "🇦🇺", "AU" }, { "🇮🇳", "IN" }, { "🇷🇺", "RU" }, { "🇹🇷", "TR" },
	{ "🇧🇷", "BR" }, { "🇲🇾", "MY" }, { "🇹🇭", "TH" }, { "🇻🇳", "VN" }, { "🇵🇭", "PH" }, { "🇮🇩", "ID" }, { "🇦🇪", "AE" }, { "🇨🇭", "CH" },
	{ "🇸🇪", "SE" }, { "🇫🇮", "FI" }, { "🇳🇴", "NO" }, { "🇮🇹", "IT" }, { "🇪🇸", "ES" }, { "🇵🇱", "PL" }, { "🇮🇪", "IE" }, { "🇮🇱", "IL" },
	{ "🇿🇦", "ZA" }, { "🇨🇱", "CL" }, { "🇦🇷", "AR" }, { "🇨🇴", "CO" }, { "🇸🇦", "SA" }, { "🇺🇦", "UA" }, { "🇳🇿", "NZ" },
}
-- Each row: { CC, kw1, kw2, ... } in exact match precedence order
H.NODE_KW = {
	{ "HK", "香港", "hong kong", "hongkong" }, { "TW", "台湾", "台灣", "台北", "臺北", "taiwan", "taipei" },
	{ "MO", "澳门", "澳門", "macau", "macao" }, { "JP", "日本", "东京", "東京", "大阪", "japan", "tokyo", "osaka" },
	{ "SG", "新加坡", "狮城", "獅城", "singapore" }, { "KR", "韩国", "韓國", "首尔", "首爾", "korea", "seoul" },
	{ "US", "美国", "美國", "洛杉矶", "洛杉磯", "圣何塞", "聖何塞", "西雅图", "西雅圖", "硅谷", "纽约", "紐約", "united states", "los angeles", "san jose", "seattle", "new york", "silicon valley" },
	{ "DE", "德国", "德國", "法兰克福", "法蘭克福", "germany", "frankfurt" },
	{ "GB", "英国", "英國", "伦敦", "倫敦", "united kingdom", "britain", "london", "england" },
	{ "FR", "法国", "法國", "巴黎", "france", "paris" }, { "NL", "荷兰", "荷蘭", "阿姆斯特丹", "netherlands", "amsterdam" },
	{ "CA", "加拿大", "多伦多", "温哥华", "canada", "toronto", "vancouver" },
	{ "AU", "澳大利亚", "澳洲", "悉尼", "墨尔本", "australia", "sydney", "melbourne" },
	{ "IN", "印度", "孟买", "india", "mumbai" }, { "RU", "俄罗斯", "俄羅斯", "莫斯科", "russia", "moscow" },
	{ "TR", "土耳其", "伊斯坦布尔", "turkey", "istanbul" }, { "BR", "巴西", "圣保罗", "brazil" },
	{ "MY", "马来西亚", "馬來西亞", "吉隆坡", "malaysia" }, { "TH", "泰国", "泰國", "曼谷", "thailand", "bangkok" },
	{ "VN", "越南", "河内", "胡志明", "vietnam" }, { "PH", "菲律宾", "菲律賓", "马尼拉", "philippines", "manila" },
	{ "ID", "印度尼西亚", "印尼", "雅加达", "indonesia", "jakarta" }, { "AE", "阿联酋", "阿聯酋", "迪拜", "dubai" },
	{ "CH", "瑞士", "苏黎世", "switzerland", "zurich" }, { "SE", "瑞典", "斯德哥尔摩", "sweden", "stockholm" },
	{ "FI", "芬兰", "赫尔辛基", "finland", "helsinki" }, { "NO", "挪威", "奥斯陆", "norway", "oslo" },
	{ "IT", "意大利", "米兰", "罗马", "italy", "milan" }, { "ES", "西班牙", "马德里", "spain", "madrid" },
	{ "PL", "波兰", "华沙", "poland", "warsaw" }, { "IE", "爱尔兰", "都柏林", "ireland", "dublin" },
	{ "IL", "以色列", "特拉维夫", "israel" }, { "ZA", "南非", "约翰内斯堡", "south africa", "johannesburg" },
	{ "CL", "智利", "圣地亚哥", "chile" }, { "AR", "阿根廷", "argentina" }, { "CO", "哥伦比亚", "波哥大", "colombia" },
	{ "SA", "沙特", "吉达", "saudi" }, { "UA", "乌克兰", "基辅", "ukraine" }, { "NZ", "新西兰", "奥克兰", "new zealand" },
}
H.NODE_TOKENS = {
	{ "HK", "HKG", "HK" }, { "TW", "TPE", "KHH", "TWN", "TW" }, { "MO", "MFM", "MO" },
	{ "JP", "TYO", "OSA", "NRT", "KIX", "JPN", "JP" }, { "SG", "SIN", "SGP", "SG" }, { "KR", "ICN", "SEL", "KOR", "KR" },
	{ "US", "USA", "LAX", "SJC", "SEA", "NYC", "DFW", "ORD", "US" }, { "DE", "FRA", "DEU", "DE" },
	{ "GB", "UK", "LON", "LHR", "GBR" }, { "FR", "CDG", "FR" }, { "NL", "AMS", "NLD", "NL" },
	{ "CA", "YYZ", "YVR", "CA" }, { "AU", "SYD", "MEL", "AUS", "AU" }, { "IN", "BOM", "IND" },
	{ "RU", "MOW", "SVO", "RUS", "RU" }, { "TR", "IST", "TUR", "TR" }, { "BR", "GRU", "BRA", "BR" },
	{ "MY", "KUL", "MYS", "MY" }, { "TH", "BKK", "THA", "TH" }, { "VN", "SGN", "HAN", "VNM", "VN" },
	{ "PH", "MNL", "PHL", "PH" }, { "ID", "CGK", "IDN" }, { "AE", "DXB", "UAE", "AE" }, { "CH", "ZRH", "CH" },
	{ "SE", "ARN" }, { "FI", "HEL" }, { "NO", "OSL" }, { "IT", "MXP" }, { "ES", "MAD" },
	{ "PL", "WAW" }, { "IE", "DUB" }, { "IL", "TLV" }, { "ZA", "JNB" },
}
H.PSEUDO_KW_RAW = { "剩余流量", "套餐到期", "距离下次重置", "下次重置", "到期时间", "流量重置", "重置日", "重置时间", "官网", "订阅", "最新网址", "建议：", "建议:", "请切换", "公告", "客服", "续费", "有效期" }
H.PSEUDO_KW_LOW = { "traffic:", "traffic：", "expire:", "expire：", "expired:", "reset:", "reset：", "remaining", "bandwidth", "website:", "subscription", "notice:", "support:" }

local function is_info_pseudo_node(name)
	local s = trim(name or "")
	if s == "" then return false end
	for _, kw in ipairs(H.PSEUDO_KW_RAW) do if s:find(kw, 1, true) then return true end end
	local low = s:lower()
	for _, kw in ipairs(H.PSEUDO_KW_LOW) do if low:find(kw, 1, true) then return true end end
	return low:find("%d+%.?%d*%s*[kmgtp]?b%s*/%s*%d+%.?%d*%s*[kmgtp]?b") ~= nil
end

local function infer_node_cc(name)
	name = tostring(name or "")
	if name == "" then return "" end
	for _, pair in ipairs(H.NODE_FLAGS) do if name:find(pair[1], 1, true) then return pair[2] end end
	local lower = name:lower()
	for _, row in ipairs(H.NODE_KW) do
		for i = 2, #row do if lower:find(row[i], 1, true) then return row[1] end end
	end
	local up = name:upper()
	local padded = " " .. up .. " "
	for _, row in ipairs(H.NODE_TOKENS) do
		for i = 2, #row do if padded:find("[^A-Z]" .. row[i] .. "[^A-Z]") then return row[1] end end
	end
	-- Guarded GB country tag match: never match byte quantities like "64.75 GB" or "200GB"
	local cleaned = up:gsub("%d[%d%.]*%s*[KMGTPE]?B", " ")
	if cleaned:find("%[%s*GB%s*%]") or cleaned:find("%(%s*GB%s*%)") or cleaned:find("【%s*GB%s*】") then return "GB" end
	if (" " .. cleaned .. " "):find("[^A-Z0-9]GB[-_|%d%s]") then
		if not up:find("%d[%d%.%s]*GB") or up:find("[^%d%.%s]GB[-_|%d]") or up:find("^GB[-_|%d]") then return "GB" end
	end
	return ""
end

M.is_info_pseudo_node = is_info_pseudo_node
M.infer_node_cc = infer_node_cc

local function build_proxymap(caps)
	local now, wp = os.time(), build_wanpulse(caps, { skip_mins = true })
	local wan_ip, wan_ip6 = tostring(wp.wan_ip or ""), tostring(wp.wan_ip6 or "")
	local hub_cc, hub_prov, hub_city, hub_isp = H.geo_fields(wan_ip)
	local latest = type(wp.latest) == "table" and wp.latest or {}
	local hub = {
		wan_dev = tostring(wp.wan_dev or ""), wan_up = wp.wan_up and true or false, wan_ip = wan_ip, wan_ip6 = wan_ip6,
		cn_ms = latest.cn_ms, dns_ms = latest.dns_ms, proxy_ms = latest.proxy_ms,
		loss_pct = tonumber(wp.loss_pct) or 0, cc = hub_cc, province = hub_prov, city = hub_city, isp = hub_isp,
	}
	if wan_ip6 ~= "" then
		hub.wan_ip6_geo = (type(wp.wan_ip6_geo) == "string") and wp.wan_ip6_geo or H.geo_short(wan_ip6)
	end
	local trusted_proxies = {}
	for _, item in ipairs(D.trusted_proxies and D.trusted_proxies() or {}) do
		local ip = type(item) == "table" and item.ip or item
		if type(ip) == "string" and ip ~= "" then
			local cc, _, city, isp = H.geo_fields(ip); trusted_proxies[#trusted_proxies + 1] = { ip = ip, cc = cc, city = city, isp = isp }
		end
	end
	local wg_feat_on = (not (caps and caps.features) or caps.features.wg ~= false)
	local wg_raw = (wg_feat_on and D.wg_status) and D.wg_status() or nil
	local wg_ok, wg_peers = (type(wg_raw) == "table" and wg_raw.success == true), {}
	for _, pr in ipairs((wg_ok and type(wg_raw.peers) == "table") and wg_raw.peers or {}) do
		if type(pr) == "table" then
			local ep = tostring(pr.endpoint or "")
			local ep_geo = (type(pr.endpoint_geo) == "string" and pr.endpoint_geo ~= "") and pr.endpoint_geo or ""
			if ep_geo == "" and ep ~= "" then
				local ep_ip = H.extract_ep_ip(ep)
				if ep_ip ~= "" then ep_geo = H.geo_short(ep_ip) end
			end
			wg_peers[#wg_peers + 1] = {
				name = tostring(pr.name or ""), public_key = tostring(pr.public_key or ""),
				tunnel_ip = tostring(pr.tunnel_ip or ""), allowed_ips = type(pr.allowed_ips) == "table" and pr.allowed_ips or {},
				endpoint = ep, endpoint_geo = ep_geo, last_handshake = tonumber(pr.last_handshake) or 0,
				rx_bytes = tonumber(pr.rx_bytes) or 0, tx_bytes = tonumber(pr.tx_bytes) or 0,
				online = pr.online and true or false,
			}
		end
	end
	local wg_online = 0
	if wg_ok and wg_raw.online_peers ~= nil then
		wg_online = tonumber(wg_raw.online_peers) or 0
	else
		for _, pr in ipairs(wg_peers) do if pr.online then wg_online = wg_online + 1 end end
	end
	local wg_info = {
		available = (wg_feat_on and caps.wg_home) and true or false,
		running = wg_ok and (wg_raw.service_running and true or false) or false,
		listening = wg_ok and (wg_raw.listening and true or false) or false,
		engine = wg_ok and tostring(wg_raw.engine or "") or "",
		interface = wg_ok and tostring(wg_raw.interface or "") or "",
		version = wg_ok and tostring(wg_raw.version or "") or "",
		endpoint_host = wg_ok and tostring(wg_raw.endpoint_host or "") or "",
		listen_port = wg_ok and (tonumber(wg_raw.listen_port) or 0) or 0,
		addresses = (wg_ok and type(wg_raw.addresses) == "table") and wg_raw.addresses or {},
		server_public_key = wg_ok and tostring(wg_raw.server_public_key or "") or "",
		mtu = wg_ok and wg_raw.mtu or nil, peer_count = #wg_peers, online_peers = wg_online, peers = wg_peers,
	}

	local ir, pl = M.ingressradar(), build_proxyledger(caps)
	local pl_node_map, node_groups = {}, {}
	for _, n in ipairs(pl.nodes or {}) do if n.name and n.name ~= "" then pl_node_map[n.name] = n end end
	for _, h in ipairs(pl.hosts or {}) do
		if h.node and h.node ~= "" and h.group and h.group ~= "" then node_groups[h.node] = node_groups[h.node] or {}; node_groups[h.node][h.group] = true end
	end
	local proxy_mod = get_proxy()
	local info = caps.proxy_active and proxy_mod.detect(false) or nil
	local active_info = (info and info.engine ~= "none") and info or nil
	local health_map, health_nodes = {}, {}
	if active_info and proxy_mod.fetch_nodes_health then health_map, health_nodes = proxy_mod.fetch_nodes_health(active_info) end

	local live_node, direct_reg_map, active_proxy_flows, active_direct_flows = {}, {}, 0, 0
	for _, f in ipairs(active_info and (proxy_mod.fetch_connections(active_info) or {}) or {}) do
		local fbytes = (tonumber(f.up) or 0) + (tonumber(f.dn) or 0)
		if f.is_direct then
			active_direct_flows = active_direct_flows + 1
			local dcc = H.geo_country(f.dst_ip)
			if dcc == "" and f.dst_ip and f.dst_ip ~= "" and not H.is_private_or_special(f.dst_ip) then dcc = "UN" end
			if dcc ~= "" then
				local dr = direct_reg_map[dcc] or { cc = dcc, active_flows = 0, hosts = {} }; direct_reg_map[dcc] = dr
				dr.active_flows = dr.active_flows + 1
				local hname = (f.domain and f.domain ~= "" and f.domain) or (f.dst_ip or "")
				if hname ~= "" then dr.hosts[hname] = (dr.hosts[hname] or 0) + (fbytes > 0 and fbytes or 1) end
			end
		else
			active_proxy_flows = active_proxy_flows + 1
			local nname = (f.node and f.node ~= "" and f.node) or (f.outbound and f.outbound ~= "" and f.outbound) or ""
			if nname ~= "" then
				local lv = live_node[nname] or { active_flows = 0, live_bytes = 0, up = 0, dn = 0, hosts = {} }; live_node[nname] = lv
				lv.active_flows, lv.live_bytes = lv.active_flows + 1, lv.live_bytes + fbytes
				lv.up, lv.dn = lv.up + (tonumber(f.up) or 0), lv.dn + (tonumber(f.dn) or 0)
				if f.domain and f.domain ~= "" then lv.hosts[f.domain] = (lv.hosts[f.domain] or 0) + (fbytes > 0 and fbytes or 1) end
				if f.outbound and f.outbound ~= "" then node_groups[nname] = node_groups[nname] or {}; node_groups[nname][f.outbound] = true end
			end
		end
	end
	local group_now = (active_info and proxy_mod.fetch_group_now and proxy_mod.fetch_group_now(active_info)) or {}

	local cand_names, seen_names = {}, {}
	local function add_cand(name) if name and name ~= "" and not seen_names[name] then seen_names[name] = true; cand_names[#cand_names + 1] = name end end
	for name in pairs(live_node) do add_cand(name) end
	for _, n in ipairs(pl.nodes or {}) do add_cand(n.name) end
	for _, n in ipairs(health_nodes or {}) do add_cand(n.name) end

	local egress_nodes, total_proxy_bytes = {}, 0
	for _, name in ipairs(cand_names) do
		local lv, pn, hm = live_node[name], pl_node_map[name], health_map[name]
		local has_health = hm ~= nil and (hm.latency_ms ~= nil or (hm.state ~= nil and hm.state ~= ""))
		local include = lv ~= nil or pn ~= nil or has_health or (hm ~= nil and active_info ~= nil and active_info.engine == "honk")
		local tot_b, act_f = pn and (tonumber(pn.bytes) or 0) or 0, lv and lv.active_flows or 0
		if include and not (is_info_pseudo_node(name) and tot_b == 0 and act_f == 0) then
			total_proxy_bytes = total_proxy_bytes + tot_b
			local grps, merged_hosts = {}, {}
			if node_groups[name] then for gname in pairs(node_groups[name]) do grps[#grps + 1] = gname end; table.sort(grps) end
			for _, th in ipairs((pn and type(pn.top_hosts) == "table") and pn.top_hosts or {}) do
				if th.host and th.host ~= "" then merged_hosts[th.host] = (merged_hosts[th.host] or 0) + (tonumber(th.bytes) or 0) end
			end
			if lv then for dh, db in pairs(lv.hosts) do if not merged_hosts[dh] then merged_hosts[dh] = db end end end
			egress_nodes[#egress_nodes + 1] = {
				name = name, cc = infer_node_cc(name),
				protocol = hm and hm.protocol or nil, latency_ms = hm and hm.latency_ms or nil, state = hm and hm.state or nil,
				active_flows = act_f, live_bytes = lv and lv.live_bytes or 0, total_bytes = tot_b,
				effective_bytes = pn and (tonumber(pn.effective_bytes) or 0) or 0, mult = pn and (tonumber(pn.mult) or 1) or 1,
				groups = grps, top_hosts = top_host_list(merged_hosts, 5),
			}
		end
	end
	if total_proxy_bytes == 0 and type(pl.groups) == "table" then
		for _, g in ipairs(pl.groups) do total_proxy_bytes = total_proxy_bytes + (tonumber(g.bytes) or 0) end
	end
	table.sort(egress_nodes, function(a, b)
		if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end
		if a.live_bytes ~= b.live_bytes then return a.live_bytes > b.live_bytes end
		if a.total_bytes ~= b.total_bytes then return a.total_bytes > b.total_bytes end
		return a.name < b.name
	end)

	local reg_map, reg_hosts = {}, {}
	for _, n in ipairs(egress_nodes) do
		local rcc = (n.cc ~= "" and n.cc) or "UN"
		local r = reg_map[rcc]
		if not r then r = { cc = rcc, kind = "proxy", node_count = 0, active_flows = 0, total_bytes = 0, min_latency_ms = nil, nodes = {} }; reg_map[rcc], reg_hosts[rcc] = r, {} end
		r.node_count, r.active_flows, r.total_bytes = r.node_count + 1, r.active_flows + n.active_flows, r.total_bytes + n.total_bytes
		if n.latency_ms and (not r.min_latency_ms or n.latency_ms < r.min_latency_ms) then r.min_latency_ms = n.latency_ms end
		r.nodes[#r.nodes + 1] = n.name
		for _, th in ipairs(n.top_hosts or {}) do
			if th.host and th.host ~= "" then reg_hosts[rcc][th.host] = (reg_hosts[rcc][th.host] or 0) + (tonumber(th.bytes) or 0) end
		end
	end
	local egress_regions, direct_regions = {}, {}
	for rcc, r in pairs(reg_map) do r.top_hosts = top_host_list(reg_hosts[rcc], 5); egress_regions[#egress_regions + 1] = r end
	table.sort(egress_regions, function(a, b)
		if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end
		if a.total_bytes ~= b.total_bytes then return a.total_bytes > b.total_bytes end
		return a.cc < b.cc
	end)
	for _, dr in pairs(direct_reg_map) do
		local sh = {}; for _, item in ipairs(top_host_list(dr.hosts, 5)) do sh[#sh + 1] = item.host end
		direct_regions[#direct_regions + 1] = { cc = dr.cc, active_flows = dr.active_flows, sample_hosts = sh }
	end
	table.sort(direct_regions, function(a, b) if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end; return a.cc < b.cc end)

	local ingresses = (D.tunnels_status and ((D.tunnels_status() or {}).providers)) or {}
	if type(ingresses) ~= "table" then ingresses = {} end
	return ok({
		ts = now, engine = caps.proxy_engine, engine_label = caps.proxy_label, hub = hub,
		trusted_proxies = trusted_proxies, lucky = caps.lucky and true or false, wg = wg_info, ingresses = ingresses,
		attack_countries = type(ir.countries) == "table" and ir.countries or {},
		fail_24h = tonumber(ir.fail_24h) or 0, auto_24h = tonumber(ir.auto_24h) or 0, realip_ok = ir.realip_ok and true or false,
		egress_nodes = egress_nodes, egress_regions = egress_regions, group_now = group_now,
		direct_egress = { active_flows = active_direct_flows, cn_ms = hub.cn_ms, regions = direct_regions },
		active_proxy_flows = active_proxy_flows, active_direct_flows = active_direct_flows, total_proxy_bytes = total_proxy_bytes,
	})
end

function M.proxymap() return build_proxymap(M.capabilities(false)) end

function M.proxyselect(group_name, node_name)
	if type(group_name) ~= "string" or type(node_name) ~= "string" then return err("invalid group or node") end
	local gname, nname = trim(group_name), trim(node_name)
	if gname == "" or #gname > 128 or gname:find("[\r\n%z]") then return err("invalid group") end
	if nname == "" or #nname > 128 or nname:find("[\r\n%z]") then return err("invalid node") end
	local proxy_mod = get_proxy()
	local info = proxy_mod.detect(false)
	if not info or info.engine == "none" then return err("未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核") end
	if not proxy_mod.select_node then return err("proxy engine does not support node selection") end
	local ok_sel, msg = proxy_mod.select_node(info, gname, nname)
	if not ok_sel then return err(tostring(msg or "select failed")) end
	if proxy_mod.invalidate_meta then proxy_mod.invalidate_meta() end
	return ok({ group = gname, node = nname, engine = info.engine, message = msg or "ok" })
end

-- ---------- 7. Module #6: DNS Radar & Passive Learning ----------

local function build_dnsradar(caps, range, opts)
	local feat = (caps and caps.features) or (jsonm.load_features and jsonm.load_features(sdir())) or nil
	if feat and feat.dns_radar == false then
		return ok({
			feature_enabled = false, domain_log = false, range = tostring(range or "24h"),
			hits = {}, top_domains = {}, hit_count = 0, top_clients = {}, series = {},
			dns_learn_active = false, dns_learn_reason = "DNS 命中雷达已在功能模块中关闭",
			learned_count = 0, samples = {}, dnssec_proxy = false,
		})
	end
	local dh = (D.domain_hits and D.domain_hits(40, range or "24h", opts))
		or { enabled = false, count = 0, hits = {}, top_domains = {}, top_clients = {}, series = {} }
	local hits, dev_by_ip, cli_arr = type(dh.hits) == "table" and dh.hits or {}, H.index_devices("ip"), {}
	local function add_cli(ip, cnt)
		local dv = ip and dev_by_ip[ip] or nil
		cli_arr[#cli_arr + 1] = { ip = ip, count = cnt, name = (dv and (dv.host or dv.vendor)) or "" }
	end
	if type(dh.top_clients) == "table" and #dh.top_clients > 0 then
		for _, c in ipairs(dh.top_clients) do add_cli(c.ip, tonumber(c.count) or 0) end
	else
		local cli_map = {}
		for _, h in ipairs(hits) do if h.ip and h.ip ~= "" then cli_map[h.ip] = (cli_map[h.ip] or 0) + 1 end end
		for ip, cnt in pairs(cli_map) do add_cli(ip, cnt) end
		table.sort(cli_arr, function(a, b) return a.count > b.count end)
	end
	for _, h in ipairs(hits) do local dv = h.ip and dev_by_ip[h.ip] or nil; if dv then h.name = dv.host or dv.vendor or "" end end

	-- O(N) top-15 selection avoids sorting up to 4096 entries in Lua
	local learned_count, top, min_ts, min_idx = 0, {}, nil, 0
	for ip, e in pairs(H.cached_json(D.DNS_IPS or PATHS.DNS_IPS, empty_tbl)) do
		learned_count = learned_count + 1
		if type(e) == "table" then
			local ts = tonumber(e.t) or 0
			if #top < 15 then
				local idx = #top + 1
				top[idx] = { ip = ip, host = tostring(e.h or ""), ts = ts, app_hint = type(e.a) == "string" and e.a or nil }
				if min_ts == nil or ts < min_ts then min_ts, min_idx = ts, idx end
			elseif ts > min_ts then
				top[min_idx] = { ip = ip, host = tostring(e.h or ""), ts = ts, app_hint = type(e.a) == "string" and e.a or nil }
				min_ts, min_idx = top[1].ts, 1
				for j = 2, 15 do if top[j].ts < min_ts then min_ts, min_idx = top[j].ts, j end end
			end
		end
	end
	table.sort(top, function(a, b) return a.ts > b.ts end)

	local samples = {}
	if #top > 0 then
		-- Skip load_apps() / IDX.build (~107 ms) unless >= 1 sample is uncached.
		local apps_already = (H.snap and H.snap.apps_loaded) and true or false
		local sig = (not apps_already and D.classify_flow) and H.apps_sig() or nil
		local cls_map = nil
		if sig then
			local cls_doc = load_json_map(PATHS.DNS_CLS_CACHE, nil_fn)
			cls_map = (type(cls_doc) == "table" and cls_doc.sig == sig and type(cls_doc.map) == "table") and cls_doc.map or {}
		end
		local need_apps = false
		if D.classify_flow then
			for i = 1, #top do
				local e = top[i]
				if e.app_hint == nil and (not cls_map or cls_map[e.ip .. "|" .. e.host] == nil) then need_apps = true; break end
			end
		end
		local apps, cls_dirty = need_apps and H.get_apps() or nil, false
		for i = 1, #top do
			local e, app_name = top[i], nil
			if e.app_hint ~= nil then app_name = e.app_hint
			else
				local k = e.ip .. "|" .. e.host
				if cls_map and cls_map[k] ~= nil then app_name = cls_map[k]
				else
					app_name = classify_high(apps, "tcp", 443, e.ip, e.host)
					if cls_map and apps ~= nil then cls_map[k] = app_name; cls_dirty = true end
				end
			end
			samples[i] = { ip = e.ip, host = e.host, app = app_name or "", ts = e.ts, geo = H.geo_short(e.ip) }
		end
		if cls_dirty and sig and cls_map then
			if H.count_keys(cls_map) > 256 then
				local fresh = {}
				for i = 1, #top do fresh[top[i].ip .. "|" .. top[i].host] = samples[i].app end
				cls_map = fresh
			end
			save_json_map(PATHS.DNS_CLS_CACHE, { sig = sig, map = cls_map })
		end
	end

	local dnssec_proxy = false
	for line in (read_all("/etc/dnsmasq.conf") or ""):gmatch("[^\n]+") do
		if line:match("^%s*proxy%-dnssec%s*$") or line:match("^%s*proxy%-dnssec%s*#") then dnssec_proxy = true; break end
	end
	return ok({
		feature_enabled = true, domain_log = dh.enabled and true or false,
		range = dh.range or tostring(range or "24h"), hits = hits,
		top_domains = type(dh.top_domains) == "table" and dh.top_domains or {},
		hit_count = tonumber(dh.count) or #hits, top_clients = H.take_n(cli_arr, 10),
		series = type(dh.series) == "table" and dh.series or {},
		persisted_hours = tonumber(dh.persisted_hours) or 0, retention_days = tonumber(dh.retention_days) or 30,
		dns_learn_active = caps.dns_learn and true or false, dns_learn_reason = caps.dns_learn_reason or "",
		learned_count = learned_count, samples = samples, dnssec_proxy = dnssec_proxy,
	})
end

function M.dnsradar(range) return build_dnsradar(M.capabilities(false), range) end
function M.devicetimeline()
	if H.snap and H.snap.device_timeline then return H.snap.device_timeline end
	if D.presence_view then
		local res = D.presence_view()
		if H.snap then H.snap.device_timeline = res end
		return res
	end
	return err("presence module missing")
end

-- ---------- 8. Batched Single-VM Snapshot & Features ----------

function M.modules_snapshot(wants_csv)
	local pm = get_proxy()
	if pm and pm.begin_req_cache then pm.begin_req_cache() end
	H.snap = { json = {} }
	local ok_run, res = pcall(function()
		local caps, out, keys = M.capabilities(false), {}, {}
		if type(wants_csv) == "table" then
			for _, k in ipairs(wants_csv) do keys[#keys + 1] = trim(k) end
		elseif type(wants_csv) == "string" and wants_csv ~= "" then
			for k in (wants_csv .. ","):gmatch("([^,]*),") do local tk = trim(k); if tk ~= "" then keys[#keys + 1] = tk end end
		end
		local builders = {
			proxy_ledger = function() return build_proxyledger(caps) end,
			autodirect = function() return build_autodirectview(caps) end,
			live_flows = function() return build_liveflows(caps, 30, "all", "") end,
			wan_pulse = function() return build_wanpulse(caps) end,
			ingress_radar = function() return M.ingressradar() end,
			dns_radar = function() return build_dnsradar(caps, nil, { skip_collect = true }) end,
			proxy_map = function() return build_proxymap(caps) end,
			device_timeline = function() return M.devicetimeline() end,
			groups_curfew = function()
				local g = D.group_list and D.group_list() or { groups = {} }
				local p = D.port_list and D.port_list() or { rules = {} }
				local ps = D.port_presets and D.port_presets() or { presets = {} }
				return { groups = g.groups or {}, ports = p.rules or {}, presets = ps.presets or {} }
			end,
		}
		builders.liveflows, builders.proxymap, builders.devicetimeline = builders.live_flows, builders.proxy_map, builders.device_timeline
		for _, k in ipairs(keys) do if builders[k] then out[k] = builders[k]() end end
		return ok({ capabilities = caps, modules = out })
	end)
	H.snap = nil
	if pm and pm.end_req_cache then pm.end_req_cache() end
	if not ok_run then error(res) end
	return res
end

function M.featuresget()
	local feat, mem_mb = jsonm.load_features(sdir()), H.read_mem_mb()
	return ok({
		features = feat, profile = feat.profile, mem_total_mb = mem_mb,
		recommend_full = (feat.profile == "light" and mem_mb >= 512) and true or false,
		presets = { light = jsonm.FEATURES_LIGHT, full = jsonm.FEATURES_FULL },
	})
end

function M.featuresset(payload)
	local raw = payload
	if type(raw) == "string" and raw ~= "light" and raw ~= "full" then
		local parsed, perr = H.parse_json_obj(raw, 2048, "invalid payload", "invalid json payload", true, "invalid json payload")
		if not parsed then return err(perr) end
		raw = parsed
	end
	if type(raw) ~= "string" and type(raw) ~= "table" then return err("invalid features payload") end
	-- CE-17b: preserve explicit boolean overrides alongside profile shortcut
	if type(raw) == "table" and (raw.profile == "light" or raw.profile == "full") then
		local preset = (raw.profile == "light") and jsonm.FEATURES_LIGHT or jsonm.FEATURES_FULL
		local keys = jsonm.FEATURE_KEYS or { "adblock", "feeds", "dns_learn", "dns_radar", "appid", "game_qos", "presence", "wg" }
		local merged = {}
		for _, k in ipairs(keys) do
			if type(raw[k]) == "boolean" then merged[k] = raw[k] else merged[k] = (preset[k] == true) end
		end
		raw = merged
	end
	local val, serr, prev = jsonm.save_features(sdir(), raw)
	if not val then return err(serr or "save failed") end
	prev = prev or val
	if prev.adblock ~= val.adblock and D.apply_domains then pcall(D.apply_domains) end
	if prev.dns_learn ~= false and val.dns_learn == false and D.stop_dnslearn then pcall(D.stop_dnslearn) end
	if (((prev.game_qos ~= false) ~= (val.game_qos ~= false)) or ((prev.appid ~= false) ~= (val.appid ~= false))) and D.apply_qos then
		pcall(D.apply_qos)
	end
	return ok({ ok = true, features = val, profile = val.profile })
end

-- ---------- 9. Unified Storage & Data Management ----------

function H.storage_paths()
	local sd, td = sdir(), D.TMP_DIR or "/tmp"
	return {
		sd = sd, td = td,
		appstat = D.APPSTAT_FILE or (sd .. "/appstats.json"), appips = D.APPIPS_FILE or (sd .. "/app_ips.json"),
		traffic_flash = { D.HIST_FILE or (sd .. "/traffic_history.json"), D.MINS_FILE or (sd .. "/traffic_mins.json") },
		traffic_tmpfs = {
			D.LIVE_FILE or (td .. "/zora-traffic-live.json"), D.HIST_TMP or (td .. "/zora-traffic-hist.json"),
			D.MINS_TMP or (td .. "/zora-traffic-mins.json"), D.MINCUR_TMP or (td .. "/zora-traffic-mincur.json"),
			td .. "/zora-traffic-honk.json", td .. "/zora-traffic-ct.json",
			td .. "/zora-traffic-wan.json", td .. "/zora-ct-app.json", td .. "/zora-traffic-flush.ts",
		},
		presence_flash = { D.PRESENCE_FILE or (sd .. "/presence.json") }, presence_tmpfs = { D.PRESENCE_TMP or (td .. "/zora-presence.json") },
		devapps_flash = { D.DEVAPPS_FILE or (sd .. "/devapps.json") }, devapps_tmpfs = { D.DEVAPPS_TMP or (td .. "/zora-devapps.json"), D.DESTS_TMP or (td .. "/zora-app-dests.json") },
		loginlog_flash = { D.LOGIN_LOG or (sd .. "/login.log"), sd .. "/block-audit.log" },
		evlog_tmpfs = { D.EVLOG_FILE or (td .. "/zora-events.log") },
		dnshits_flash = { D.DNSHITS_FILE or (sd .. "/dnshits.json") }, dnshits_tmpfs = { td .. "/zora-dnshits-cursor.json", td .. "/zora-dnshits-cache.json" },
		wan_pulse_flash = { H.wanpulse_persist_path(), H.wanpulse_mins_file_path() },
		wan_pulse_tmpfs = { H.wanpulse_tmp_path(), H.wanpulse_mins_tmp_path(), H.wanpulse_mincur_tmp_path() },
		legacy_flash = { sd .. "/fakeip.json", sd .. "/ct_seen.json", sd .. "/honk_pending.json", sd .. "/honk_seen.json" },
	}
end
function H.stat_file_bytes(path)
	local st = fs.stat(path)
	if type(st) == "table" then return tonumber(st.size) or 0, true end
	return 0, false
end
function H.sum_path_list(paths, seen_set)
	local total, files = 0, {}
	for _, p in ipairs(paths or {}) do
		local sz, exists = H.stat_file_bytes(p)
		if exists then
			total, files[#files + 1] = total + sz, p
			if seen_set and seen_set[p] == nil then seen_set[p] = sz end
		end
	end
	return total, files
end
function H.merge_lists(a, b)
	local out = {}
	for _, p in ipairs(a or {}) do out[#out + 1] = p end
	for _, p in ipairs(b or {}) do out[#out + 1] = p end
	return out
end

function M.storagestatus()
	local sp, pol = H.storage_paths(), jsonm.load_storage_policy(D.STATE_DIR)
	local seen_flash, seen_tmpfs, items = {}, {}, {}
	local function build_proxyledger_item()
		local st_app = load_json_map(sp.appstat, empty_tbl)
		local counts = {
			groups = H.count_keys(st_app.proxy), nodes = H.count_keys(st_app.node),
			hosts = H.count_keys(st_app.ph), days = H.count_keys(st_app.pdays),
		}
		local pl_est = 0
		if counts.groups + counts.nodes + counts.hosts + counts.days > 0 then
			local ok_e, enc = pcall(jsonc.stringify, { proxy = st_app.proxy or {}, node = st_app.node or {}, ph = st_app.ph or {}, pdays = st_app.pdays or {} })
			if ok_e and type(enc) == "string" then pl_est = #enc end
		end
		local _, exists = H.stat_file_bytes(sp.appstat)
		return {
			id = "proxyledger", location = "flash", flash_bytes = pl_est, tmpfs_bytes = 0, bytes = pl_est,
			counts = counts, retention = string.format("%dd daily + total", pol.ledger_days),
			cleanable = true, files = exists and { sp.appstat } or {},
		}
	end

	-- Embedded proxyledger is not added to seen_flash so appstats.json is never double-counted.
	local specs = {
		{ id = "traffic", loc = "flash+tmpfs", f = sp.traffic_flash, t = sp.traffic_tmpfs,
			ret = string.format("3m(1s) · %dd(1m) · %dd(1h) · %dd(1d)", pol.traffic_1m_days, pol.traffic_1h_days, pol.traffic_1d_days) },
		{ custom = build_proxyledger_item },
		{ id = "appstats", loc = "flash+tmpfs", f = { sp.appstat, sp.appips }, t = { sp.td .. "/zora-appstats.json", sp.td .. "/zora-app-dests.json" }, ret = string.format("%dd rolling · 7d hourly", pol.app_days) },
		{ id = "presence", loc = "flash+tmpfs", f = sp.presence_flash, t = sp.presence_tmpfs,
			ret = string.format("25h slots · 300 events · %dd offline", pol.presence_days) },
		{ id = "loginlog", loc = "flash", f = sp.loginlog_flash, ret = string.format("rolling ≤%dKB", pol.log_max_kb) },
		{ id = "evlog", loc = "tmpfs", t = sp.evlog_tmpfs, ret = string.format("%d–%d lines / %dKB", pol.evlog_max_lines, pol.evlog_max_lines + 200, pol.log_max_kb) },
		{ id = "dnshits", loc = "flash+tmpfs", f = sp.dnshits_flash, t = sp.dnshits_tmpfs, ret = string.format("%dd hourly + 300 recent", pol.dnshits_days or 30) },
		{ id = "wan_pulse", loc = "flash+tmpfs", f = sp.wan_pulse_flash, t = sp.wan_pulse_tmpfs, ret = string.format("30m(15s) · %dd(1m) · %dd(1h)", math.min(pol.wan_pulse_days or 7, 30), pol.wan_pulse_days or 7), retention_days = pol.wan_pulse_days or 7 },
		{ id = "legacy", loc = "flash", f = sp.legacy_flash, ret = "obsolete", nonzero = true },
	}
	for _, spec in ipairs(specs) do
		if spec.custom then items[#items + 1] = spec.custom()
		else
			local fb, ff, tb, tf = 0, {}, 0, {}
			if spec.f then fb, ff = H.sum_path_list(spec.f, seen_flash) end
			if spec.t then tb, tf = H.sum_path_list(spec.t, seen_tmpfs) end
			local tot = fb + tb
			if not spec.nonzero or tot > 0 then
				items[#items + 1] = {
					id = spec.id, location = spec.loc, flash_bytes = fb, tmpfs_bytes = tb, bytes = tot,
					retention = spec.ret, retention_days = spec.retention_days, cleanable = true, files = (spec.f and spec.t) and H.merge_lists(ff, tf) or (spec.f and ff or tf),
				}
			end
		end
	end
	local flash_total, tmpfs_total = 0, 0
	for _, sz in pairs(seen_flash) do flash_total = flash_total + sz end
	for _, sz in pairs(seen_tmpfs) do tmpfs_total = tmpfs_total + sz end
	return ok({ ok = true, flash_total_bytes = flash_total, tmpfs_total_bytes = tmpfs_total, policy = pol, items = items })
end

function H.trim_text_log_cap(path, max_lines, max_bytes)
	if not path or path == "" or H.stat_file_bytes(path) <= max_bytes then return true end
	local fh = io.open(path, "r")
	if not fh then return true end
	local lines = {}
	for line in fh:lines() do if line ~= "" then lines[#lines + 1] = line end end
	fh:close()
	return (H.atomic_write_text(path, table.concat(jsonm.trim_lines_to_limits(lines, max_lines, max_bytes), "\n") .. "\n"))
end
function H.prune_oldest_keys(tbl, max_keep)
	if type(tbl) ~= "table" then return false end
	local keys = {}
	for k in pairs(tbl) do keys[#keys + 1] = k end
	if #keys <= max_keep then return false end
	table.sort(keys)
	for i = 1, #keys - max_keep do tbl[keys[i]] = nil end
	return true
end

function M.storagepolicyset(payload)
	local raw, perr = H.parse_json_obj(payload, 4096, "invalid payload", "invalid json payload", true, "payload must be object")
	if not raw then return err(perr) end
	local cur, merged = jsonm.load_storage_policy(D.STATE_DIR), {}
	for k, v in pairs(cur) do merged[k] = v end
	for k, v in pairs(raw) do
		if jsonm.STORAGE_POLICY_DEFAULTS[k] == nil then return err("unknown policy field: " .. tostring(k)) end
		local n = H.is_finite_num(v)
		if not n then return err("invalid value for " .. tostring(k)) end
		merged[k] = n
	end
	local pol, serr = jsonm.save_storage_policy(D.STATE_DIR, merged)
	if not pol then return err(serr or "save failed") end

	local warnings = {}
	local function run_hook(name, fn)
		if fn then local ok_h, r_h = pcall(fn); if not ok_h or r_h == false then warnings[#warnings + 1] = name end end
	end
	run_hook("traffic", D.traffic_apply_policy)
	local sp = H.storage_paths()
	local lk = jsonm.lock(sp.appstat, 3)
	if lk then
		local ok_al, al = pcall(require, "zora.app_ledger")
		if ok_al and al then
			local today = os.date("%Y-%m-%d", (D.now_fn and D.now_fn()) or os.time())
			local doc = al.load({ app = sp.appstat, app_tmp = sp.td .. "/zora-appstats.json", dev = sp.sd .. "/devapps.json", dev_tmp = sp.td .. "/zora-devapps.json" }, today)
			if al.apply_retention(doc, today, pol.app_days, pol.ledger_days, math.min(7, pol.app_days)) then
				if not al.save({ app = sp.appstat, app_tmp = sp.td .. "/zora-appstats.json", dev = sp.sd .. "/devapps.json", dev_tmp = sp.td .. "/zora-devapps.json" }, doc) then warnings[#warnings + 1] = "appstat" end
			end
		else
			local st = load_json_map(sp.appstat, nil_fn)
			if type(st) == "table" then
				local c1, c2 = H.prune_oldest_keys(st.pdays, pol.ledger_days), H.prune_oldest_keys(st.hist, pol.app_days)
				if (c1 or c2) and save_json_map(sp.appstat, st) == false then warnings[#warnings + 1] = "appstat" end
			end
		end
		jsonm.unlock(lk)
	end
	for _, h in ipairs({ { "devapps", D.devapps_apply_policy }, { "presence", D.presence_apply_policy }, { "evlog", D.evlog_apply_policy }, { "dnshits", D.dnshits_apply_policy } }) do
		run_hook(h[1], h[2])
	end
	local wp_now = (D.now_fn and D.now_fn()) or os.time()
	local wp_doc, wp_empty = load_wanpulse_doc()
	if not wp_empty then
		local wp_changed = prune_wanpulse_doc(wp_doc, wp_now, pol.wan_pulse_days)
		if wp_changed or wp_doc.dirty == true then
			local prev_flush = tonumber(wp_doc.last_flush) or 0
			wp_doc.last_flush = wp_now; wp_doc.dirty = false
			if save_json_map(H.wanpulse_persist_path(), wp_doc) == false then
				wp_doc.dirty = true; wp_doc.last_flush = prev_flush
				warnings[#warnings + 1] = "wan_pulse"
			end
			save_json_map(H.wanpulse_tmp_path(), wp_doc)
		end
	end
	local wp_mdoc, wp_m_empty = H.load_wp_mins()
	if not wp_m_empty then
		local wp_m_changed = H.prune_wp_mins(wp_mdoc, wp_now, pol.wan_pulse_days)
		if wp_m_changed or wp_mdoc.dirty == true then
			local prev_mflush = tonumber(wp_mdoc.last_flush) or 0
			wp_mdoc.last_flush = wp_now; wp_mdoc.dirty = false
			if save_json_map(H.wanpulse_mins_file_path(), wp_mdoc) == false then
				wp_mdoc.dirty = true; wp_mdoc.last_flush = prev_mflush
				warnings[#warnings + 1] = "wan_pulse_mins"
			end
			save_json_map(H.wanpulse_mins_tmp_path(), wp_mdoc)
		end
	end
	local cap_b = pol.log_max_kb * 1024
	if not H.trim_text_log_cap(sp.loginlog_flash[1], 5000, cap_b) then warnings[#warnings + 1] = "login_log" end
	if not H.trim_text_log_cap(sp.loginlog_flash[2], 1000, cap_b) then warnings[#warnings + 1] = "audit_log" end
	return ok({ ok = true, policy = pol, storage = M.storagestatus(), warnings = #warnings > 0 and warnings or nil })
end

function M.storageclean(target, confirm)
	if tostring(confirm or "") ~= "yes" then return err("confirmation required: confirm=yes") end
	target = trim(tostring(target or "")):lower()
	local sp = H.storage_paths()
	local function apply_files(paths, trunc)
		local freed = 0
		for _, p in ipairs(paths or {}) do
			local sz, exists = H.stat_file_bytes(p)
			if exists then
				if trunc then local f = io.open(p, "w"); if f then f:close() end else os.remove(p) end
				freed = freed + sz
			end
		end
		return freed
	end
	local function sum_all(lists)
		local tot = 0; for _, lst in ipairs(lists) do tot = tot + (H.sum_path_list(lst) or 0) end; return tot
	end
	local function is_fail(r) return type(r) == "table" and (r.success == false or r.ok == false) end
	local function cleaned_res(freed) return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, freed) }) end

	local specs = {
		traffic = { lists = { sp.traffic_flash, sp.traffic_tmpfs }, hook = D.traffic_reset },
		presence = { lists = { sp.presence_tmpfs, sp.presence_flash } },
		loginlog = { lists = { sp.loginlog_flash }, trunc = true },
		evlog = { lists = { sp.evlog_tmpfs }, hook = D.evlog_clear, trunc = true },
		dnshits = { lists = { sp.dnshits_flash, sp.dnshits_tmpfs }, hook = D.dnshits_clear, pcall_hook = true },
		wan_pulse = { lists = { sp.wan_pulse_tmpfs, sp.wan_pulse_flash } },
		legacy = { lists = { sp.legacy_flash } },
	}
	local spec = specs[target]
	if spec then
		if target == "wan_pulse" then H.wp_mcur = nil end
		if spec.hook then
			local b1 = sum_all(spec.lists)
			if spec.pcall_hook then pcall(spec.hook)
			else local r = spec.hook(); if is_fail(r) then return r end end
			return cleaned_res(b1 - sum_all(spec.lists))
		end
		local freed = 0
		for _, lst in ipairs(spec.lists) do freed = freed + apply_files(lst, spec.trunc) end
		return cleaned_res(freed)
	elseif target == "proxyledger" then
		local b1, r = H.stat_file_bytes(sp.appstat), M.proxyledgerprune("all")
		if is_fail(r) then return r end
		return cleaned_res(b1 - H.stat_file_bytes(sp.appstat))
	elseif target == "devapps" or target == "appstats" then
		local app_tmp = D.APPSTAT_TMP or (sp.td .. "/zora-appstats.json")
		local dest_tmp = D.DESTS_TMP or (sp.td .. "/zora-app-dests.json")
		local dev_ckpt = D.DEVAPPS_FILE or (sp.sd .. "/devapps.json")
		local dev_tmp = D.DEVAPPS_TMP or (sp.td .. "/zora-devapps.json")
		local is_appstats = (target == "appstats")
		local function sum_ledger_bytes()
			local tot = H.stat_file_bytes(sp.appstat) + H.stat_file_bytes(app_tmp)
				+ H.stat_file_bytes(dev_ckpt) + H.stat_file_bytes(dev_tmp) + H.stat_file_bytes(dest_tmp)
			if is_appstats then tot = tot + H.stat_file_bytes(sp.appips) end
			return tot
		end
		local b1 = sum_ledger_bytes()
		local _, ex_a = H.stat_file_bytes(sp.appstat)
		local _, ex_at = H.stat_file_bytes(app_tmp)
		local _, ex_d = H.stat_file_bytes(dev_ckpt)
		local _, ex_dt = H.stat_file_bytes(dev_tmp)
		local had_ledger = ex_a or ex_at or ex_d or ex_dt
		if is_appstats or had_ledger then
			local lk = jsonm.lock(sp.appstat, 5); if not lk then return err("busy") end
			local ok_al, al = pcall(require, "zora.app_ledger")
			local ok_c, saved = pcall(function()
				if ok_al and al then
					local today = os.date("%Y-%m-%d", (D.now_fn and D.now_fn()) or os.time())
					local paths = { app = sp.appstat, app_tmp = app_tmp, dev = dev_ckpt, dev_tmp = dev_tmp }
					local doc = al.load(paths, today)
					al.clear_app_data(doc)
					return al.save(paths, doc)
				else
					local st = load_json_map(sp.appstat, empty_tbl)
					st.apps, st.dev, st.low, st.hist = {}, {}, nil, {} -- preserve proxy ledger fields
					st.apps_up, st.apps_dn, st.dev_up, st.dev_dn = {}, {}, {}, {}
					st.apps_4w, st.dev_4w = {}, {}
					local s_ok = save_json_map(sp.appstat, st)
					os.remove(app_tmp)
					return s_ok
				end
			end)
			jsonm.unlock(lk)
			if not ok_c or not saved then return err("cannot save appstats") end
		end
		apply_files(sp.devapps_tmpfs, false)
		apply_files(sp.devapps_flash, false)
		os.remove(dest_tmp)
		if is_appstats then
			save_json_map(sp.appips, {}); if D.invalidate_idx then pcall(D.invalidate_idx) end
		end
		return cleaned_res(b1 - sum_ledger_bytes())
	end
	return err("invalid target: " .. target)
end

return M
