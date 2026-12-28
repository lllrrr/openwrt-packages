-- zora/wg.lua — Multi-engine WireGuard management (wireguard-go, kernel, sing-box).
local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"
local netm = require "zora.net"
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local _orig_sys_exec = sys.exec
local SVC_ACTIONS = { start = true, stop = true, restart = true, enable = true, disable = true }
local B64_ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
-- RFC 8410 16-byte PKCS#8 DER prefix for a raw 32-byte X25519 private key.
local X25519_DER_HDR = "\048\046\002\001\000\048\005\006\003\043\101\110\004\034\004\032"
local M, S, E, cfg, _ver_cache = {}, {}, {}, {}, nil
local WG_GET_CACHE_TTL = 5

function M.invalidate_cache()
	S.get_cache = nil
	S.get_cache_ts = 0
	local tm = package.loaded["zora.tunnels"]
	if type(tm) == "table" and type(tm.invalidate_cache) == "function" then
		pcall(tm.invalidate_cache)
	end
end

local shq = util and util.shq or jsonm.shq
local trim = util and util.trim or function(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end
local read_all = util and util.read_all or function(p)
	local f = io.open(p, "rb"); if not f then return nil end
	local r = f:read("*a"); f:close(); return r
end
local B64_ENC, B64_DEC = {}, {}
for i = 0, 63 do local ch = B64_ABC:sub(i + 1, i + 1); B64_ENC[i] = ch; B64_DEC[ch] = i end

function M.setup(opts)
	cfg = opts or {}
	-- Preserve legacy sing-box callers passing a .json path via opts.conf.
	if cfg.conf and cfg.conf:sub(-5) == ".json" and not cfg.sb_conf then
		cfg.sb_conf, cfg.conf = cfg.conf, "/etc/wg-home/wg0.conf"
		if cfg.init and not cfg.sb_init then cfg.sb_init, cfg.init = cfg.init, "/etc/init.d/wg-go" end
	end
	cfg.iface = cfg.iface or "wg0"
	cfg.conf = cfg.conf or "/etc/wg-home/wg0.conf"
	cfg.sb_conf = cfg.sb_conf or "/etc/wg-home/config.json"
	cfg.sock = cfg.sock or ("/var/run/wireguard/" .. cfg.iface .. ".sock")
	cfg.init = cfg.init or "/etc/init.d/wg-go"
	cfg.sb_init = cfg.sb_init or "/etc/init.d/wg-home"
	cfg.rcdir = cfg.rcdir or "/etc/rc.d"
	cfg.peers_file = cfg.peers_file or "/etc/zora/wg-peers.json"
	cfg.endpoint_host = cfg.endpoint_host or ""
	cfg.lan_dns = cfg.lan_dns or "192.168.1.1"
	cfg.lan_subnet = cfg.lan_subnet or "192.168.1.0/24"
	cfg.server_public_key = cfg.server_public_key or ""
	cfg.geo_short = (type(cfg.geo_short) == "function") and cfg.geo_short or nil
	_ver_cache = nil
	M.invalidate_cache()
end

function S.ok(t) t = t or {}; t.success = true; t.running = true; return t end
function S.err(msg) return { success = false, running = true, error = msg } end
function S.now()
	return type(cfg.mock_now) == "function" and cfg.mock_now() or (type(cfg.mock_now) == "number" and cfg.mock_now or os.time())
end
function S.is_real_exec()
	return not cfg.mock_exec and (not cfg.exec or cfg.exec == _orig_sys_exec) and sys.exec == _orig_sys_exec
end
function S.exec_fn()
	return type(cfg.mock_exec) == "function" and cfg.mock_exec or (type(cfg.exec) == "function" and cfg.exec or nil)
end
function S.exec(cmd) local fn = S.exec_fn(); return (fn and fn(cmd) or sys.exec(cmd)) or "" end
function S.call(cmd)
	local fn = S.exec_fn(); if not fn then return sys.call(cmd) end
	local out, rc = fn(cmd); return type(rc) == "number" and rc or ((out == false) and 1 or 0)
end
function S.exec_ok(cmd)
	if S.is_real_exec() then return sys.call(cmd .. " >/dev/null 2>&1") == 0 end
	local out, rc = (S.exec_fn() or sys.exec)(cmd .. " >/dev/null 2>&1 && echo 1")
	if type(rc) == "number" then return rc == 0 end
	if type(out) == "boolean" then return out end
	return type(out) == "string" and (trim(out) == "1" or out:find("__RC__0", 1, true) ~= nil)
end

-- Pure Lua 5.1 Base64 <-> Bytes <-> Hex codecs (arithmetic only, no bitwise ops).
function M._bytes_to_b64(raw)
	if type(raw) ~= "string" then return nil end
	local out = {}
	for i = 1, #raw, 3 do
		local b1, b2, b3 = raw:byte(i), raw:byte(i + 1), raw:byte(i + 2)
		local v = b1 * 65536 + (b2 or 0) * 256 + (b3 or 0)
		out[#out + 1] = B64_ENC[math.floor(v / 262144)] .. B64_ENC[math.floor(v / 4096) % 64]
			.. (b2 and B64_ENC[math.floor(v / 64) % 64] or "=") .. (b3 and B64_ENC[v % 64] or "=")
	end
	return table.concat(out)
end
function M._b64_to_bytes(s)
	if type(s) ~= "string" then return nil end
	s = s:gsub("%s+", ""); local n = #s
	if n == 0 then return "" elseif n % 4 ~= 0 then return nil end
	local out = {}
	for i = 1, n, 4 do
		local s1, s2, s3, s4 = s:sub(i, i), s:sub(i + 1, i + 1), s:sub(i + 2, i + 2), s:sub(i + 3, i + 3)
		local v1, v2, p3, p4 = B64_DEC[s1], B64_DEC[s2], (s3 == "="), (s4 == "=")
		if not v1 or not v2 or (p3 and not p4) or ((p3 or p4) and i + 3 < n) then return nil end
		local v3, v4 = p3 and 0 or B64_DEC[s3], p4 and 0 or B64_DEC[s4]
		if not v3 or not v4 then return nil end
		local v = v1 * 262144 + v2 * 4096 + v3 * 64 + v4
		out[#out + 1] = string.char(math.floor(v / 65536))
		if not p3 then out[#out + 1] = string.char(math.floor(v / 256) % 256) end
		if not p4 then out[#out + 1] = string.char(v % 256) end
	end
	return table.concat(out)
end
function M._b64_to_hex(s)
	local raw = M._b64_to_bytes(s); if not raw then return nil end
	local out = {}; for i = 1, #raw do out[i] = string.format("%02x", raw:byte(i)) end
	return table.concat(out)
end
function M._hex_to_b64(h)
	if type(h) ~= "string" then return nil end
	h = h:gsub("%s+", "")
	if #h % 2 ~= 0 or h:find("[^0-9a-fA-F]") then return nil end
	local out = {}; for i = 1, #h, 2 do out[#out + 1] = string.char(tonumber(h:sub(i, i + 1), 16)) end
	return M._bytes_to_b64(table.concat(out))
end

-- Pure parsers exported for unit tests.
function S.split_csv(val)
	local res = {}
	if type(val) ~= "string" or val == "" then return res end
	for p in (val .. ","):gmatch("([^,]*),") do p = trim(p); if p ~= "" then res[#res + 1] = p end end
	return res
end
function M._parse_wg_conf(raw)
	local ep, sec, cur = { private_key = "", listen_port = nil, address = {}, mtu = nil, peers = {} }, nil, nil
	if type(raw) ~= "string" then return ep end
	local function flush() if cur and cur.public_key ~= "" then ep.peers[#ep.peers + 1] = cur end cur = nil end
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		line = trim((line:gsub("\r$", "")):gsub("%s*[#;].*$", ""))
		local hdr = line:match("^%[([%w_%-]+)%]$")
		if hdr then
			flush(); sec = hdr:lower()
			if sec == "peer" then cur = { public_key = "", allowed_ips = {} } end
		elseif line ~= "" then
			local k, v = line:match("^([^=]+)=(.*)$")
			if k then
				k, v = trim(k):lower(), trim(v)
				if sec == "interface" then
					if k == "privatekey" then ep.private_key = v
					elseif k == "listenport" then ep.listen_port = tonumber(v)
					elseif k == "address" then for _, a in ipairs(S.split_csv(v)) do ep.address[#ep.address + 1] = a end
					elseif k == "mtu" then ep.mtu = tonumber(v) end
				elseif sec == "peer" and cur then
					if k == "publickey" then cur.public_key = v
					elseif k == "presharedkey" then cur.preshared_key = v
					elseif k == "allowedips" then for _, a in ipairs(S.split_csv(v)) do cur.allowed_ips[#cur.allowed_ips + 1] = a end
					elseif k == "endpoint" then cur.endpoint = v
					elseif k == "persistentkeepalive" then cur.persistent_keepalive = tonumber(v) end
				end
			end
		end
	end
	flush(); return ep
end
function M._format_wg_conf(ep)
	-- Only emit standard wg/wireguard-go keys so wg setconf & UAPI init accept it.
	local out = { "[Interface]" }
	if ep.private_key and ep.private_key ~= "" then out[#out + 1] = "PrivateKey = " .. ep.private_key end
	if ep.listen_port then out[#out + 1] = "ListenPort = " .. tostring(ep.listen_port) end
	for _, p in ipairs(ep.peers or {}) do
		if p.public_key and p.public_key ~= "" then
			out[#out + 1] = ""; out[#out + 1] = "[Peer]"; out[#out + 1] = "PublicKey = " .. p.public_key
			if p.preshared_key and p.preshared_key ~= "" then out[#out + 1] = "PresharedKey = " .. p.preshared_key end
			if p.allowed_ips and #p.allowed_ips > 0 then out[#out + 1] = "AllowedIPs = " .. table.concat(p.allowed_ips, ", ") end
			if p.endpoint and p.endpoint ~= "" then out[#out + 1] = "Endpoint = " .. p.endpoint end
			if p.persistent_keepalive and p.persistent_keepalive > 0 then out[#out + 1] = "PersistentKeepalive = " .. tostring(p.persistent_keepalive) end
		end
	end
	out[#out + 1] = ""; return table.concat(out, "\n")
end
function M._parse_uapi_get(raw)
	local res, cur = { listen_port = nil, fwmark = nil, errno = 0, peers = {}, peer_list = {} }, nil
	if type(raw) ~= "string" then return res end
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		local k, v = (line:gsub("\r$", "")):match("^([^=]+)=(.*)$")
		if k == "public_key" then
			local b64 = M._hex_to_b64(v)
			cur = b64 and { public_key = b64, endpoint = "", last_handshake = 0, rx_bytes = 0, tx_bytes = 0, allowed_ips = {} } or nil
			if cur then res.peers[b64] = cur; res.peer_list[#res.peer_list + 1] = cur end
		elseif k == "errno" then res.errno = tonumber(v) or 0; cur = nil
		elseif cur and k then
			if k == "endpoint" then cur.endpoint = (v ~= "" and v ~= "(none)") and v or ""
			elseif k == "last_handshake_time_sec" then cur.last_handshake = tonumber(v) or 0
			elseif k == "rx_bytes" then cur.rx_bytes = tonumber(v) or 0
			elseif k == "tx_bytes" then cur.tx_bytes = tonumber(v) or 0
			elseif k == "allowed_ip" and v ~= "" then cur.allowed_ips[#cur.allowed_ips + 1] = v end
		elseif k then
			if k == "listen_port" then res.listen_port = tonumber(v)
			elseif k == "fwmark" then res.fwmark = tonumber(v) end
		end
	end
	return res
end
function M._parse_wg_dump(raw)
	local res, first = { public_key = "", listen_port = nil, peers = {}, peer_list = {} }, true
	if type(raw) ~= "string" then return res end
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		line = line:gsub("\r$", "")
		if line ~= "" then
			local f = {}; for part in (line .. "\t"):gmatch("([^\t]*)\t") do f[#f + 1] = part end
			if first then
				first = false
				if f[2] and f[2] ~= "" and f[2] ~= "(none)" then res.public_key = f[2] end
				res.listen_port = tonumber(f[3])
			elseif #f >= 7 and f[1] and f[1] ~= "" then
				local p = {
					public_key = f[1], endpoint = (f[3] and f[3] ~= "" and f[3] ~= "(none)") and f[3] or "",
					allowed_ips = (f[4] and f[4] ~= "" and f[4] ~= "(none)") and S.split_csv(f[4]) or {},
					last_handshake = tonumber(f[5]) or 0, rx_bytes = tonumber(f[6]) or 0, tx_bytes = tonumber(f[7]) or 0,
				}
				res.peers[p.public_key] = p; res.peer_list[#res.peer_list + 1] = p
			end
		end
	end
	return res
end

-- Secret file I/O (mode 600), validation, IP allocation, metadata & lock.
function S.tmp_path(tag)
	S.tmp_seq = (S.tmp_seq or 0) + 1
	return "/tmp/zora-wg-" .. (tag or "t") .. "-" .. tostring((nixio and nixio.getpid) and nixio.getpid() or 0) .. "-" .. os.time() .. "-" .. S.tmp_seq
end
function S.write_secret_file(path, data)
	local ok_o, fd = pcall(function() return nixio and nixio.open and nixio.open(path, "w", 384) end)
	if ok_o and fd then fd:writeall(data); fd:close(); return true end
	local f = io.open(path, "wb"); if not f then return false end
	f:write(data); f:close(); S.call("chmod 600 " .. shq(path)); return true
end
function S.write_file_600(path, data)
	local tmp = path .. ".tmp-" .. tostring((nixio and nixio.getpid) and nixio.getpid() or 0)
	if not S.write_secret_file(tmp, data) then return false end
	if os.rename(tmp, path) then return true end
	local ok_w = S.write_secret_file(path, data); os.remove(tmp); return ok_w
end
function S.valid_pubkey(k) return type(k) == "string" and #k == 44 and k:match("^[A-Za-z0-9%+%/%=]+$") ~= nil end
function S.sanitise_name(name) name = trim((tostring(name or "")):gsub("[%c]", " ")); return #name > 48 and name:sub(1, 48) or name end
function S.valid_cidr4(v) local n = netm.normalize_ip(v); return (n and n:match("^%d+%.%d+%.%d+%.%d+/%d+$")) and n or nil end
function S.find_peer(ep, pubkey)
	for i, p in ipairs(ep.peers or {}) do if p.public_key == pubkey then return p, i end end
	return nil, nil
end
function S.alloc_ip(ep)
	local ip, plen = ((ep.address or {})[1] or ""):match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
	local base = ip and netm.ipv4_to_int(ip); plen = tonumber(plen)
	if not base or not plen or plen < 8 or plen > 30 then return nil end
	local size = 2 ^ (32 - plen); local net = base - (base % size); local used = { [base] = true }
	for _, p in ipairs(ep.peers or {}) do
		for _, a in ipairs(p.allowed_ips or {}) do
			local pip = tostring(a):match("^(%d+%.%d+%.%d+%.%d+)")
			local n = pip and netm.ipv4_to_int(pip); if n then used[n] = true end
		end
	end
	for n = net + 1, net + size - 2 do
		if not used[n] then return netm.int_to_ipv4(n), netm.int_to_ipv4(net) .. "/" .. plen end
	end
	return nil
end
function S.load_meta()
	local m = jsonm.load(cfg.peers_file, function() return { server_public_key = cfg.server_public_key, peers = {} } end)
	if type(m.peers) ~= "table" then m.peers = {} end
	if not m.server_public_key or m.server_public_key == "" then m.server_public_key = cfg.server_public_key end
	return m
end
function S.with_lock(fn)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then return S.err("another WireGuard change is in progress, try again") end
	local res = fn(); jsonm.unlock(lk); return res
end

-- Keypair generation & pubkey derivation: Priority 1 wg -> 2 openssl -> 3 sing-box.
function S.derive_pubkey(priv_b64)
	if not S.valid_pubkey(priv_b64) then return nil end
	local kt = S.tmp_path("priv")
	if S.write_secret_file(kt, priv_b64 .. "\n") then
		local pub = trim(S.exec("wg pubkey < " .. shq(kt) .. " 2>/dev/null")); os.remove(kt)
		if S.valid_pubkey(pub) then return pub end
	end
	local raw = M._b64_to_bytes(priv_b64)
	if raw and #raw == 32 then
		local dt, ut = S.tmp_path("der"), S.tmp_path("pub")
		if S.write_secret_file(dt, X25519_DER_HDR .. raw) then
			S.call("umask 077; openssl pkey -inform DER -in " .. shq(dt) .. " -pubout -outform DER -out " .. shq(ut) .. " 2>/dev/null")
			local uder = read_all(ut); os.remove(dt); os.remove(ut)
			if uder and #uder >= 32 then
				local pub = M._bytes_to_b64(uder:sub(-32)); if S.valid_pubkey(pub) then return pub end
			end
		else os.remove(dt) end
	end
	return nil
end
function S.gen_keypair()
	local priv = trim(S.exec("wg genkey 2>/dev/null"))
	if S.valid_pubkey(priv) then
		local pub = S.derive_pubkey(priv); if S.valid_pubkey(pub) then return priv, pub end
	end
	local kt, pt, ut = S.tmp_path("key"), S.tmp_path("pder"), S.tmp_path("uder")
	if S.call("umask 077; openssl genpkey -algorithm X25519 -out " .. shq(kt) .. " 2>/dev/null") == 0 then
		S.call("umask 077; openssl pkey -in " .. shq(kt) .. " -outform DER -out " .. shq(pt) .. " 2>/dev/null")
		S.call("umask 077; openssl pkey -in " .. shq(kt) .. " -pubout -outform DER -out " .. shq(ut) .. " 2>/dev/null")
		local pder, uder = read_all(pt), read_all(ut); os.remove(kt); os.remove(pt); os.remove(ut)
		if pder and #pder >= 32 and uder and #uder >= 32 then
			local p1, p2 = M._bytes_to_b64(pder:sub(-32)), M._bytes_to_b64(uder:sub(-32))
			if S.valid_pubkey(p1) and S.valid_pubkey(p2) then return p1, p2 end
		end
	else os.remove(kt); os.remove(pt); os.remove(ut) end
	local out = S.exec("sing-box generate wg-keypair 2>/dev/null")
	local p1, p2 = out:match("PrivateKey:%s*([A-Za-z0-9%+%/%=]+)"), out:match("PublicKey:%s*([A-Za-z0-9%+%/%=]+)")
	return (S.valid_pubkey(p1) and S.valid_pubkey(p2)) and p1 or nil, p2
end

-- UCI abstraction supporting real uci CLI and cfg.mock_uci (function or table).
function S.uci(op, a, b)
	if type(cfg.mock_uci) == "function" then return cfg.mock_uci(op, a, b) end
	local mt = type(cfg.mock_uci) == "table" and cfg.mock_uci or nil
	if mt then
		if op == "get" then return mt[a]
		elseif op == "set" then mt[a] = tostring(b); return true
		elseif op == "commit" then return true
		elseif op == "delete" then
			mt[a] = nil; local pref = a .. "."
			for k in pairs(mt) do if type(k) == "string" and k:sub(1, #pref) == pref then mt[k] = nil end end
			return true
		elseif op == "add" then
			S.uci_seq = (S.uci_seq or 0) + 1; local sec = "cfg" .. S.uci_seq; mt[a .. "." .. sec] = b; return sec
		elseif op == "add_list" then
			local cur = mt[a]
			if type(cur) == "table" then cur[#cur + 1] = tostring(b)
			elseif cur ~= nil then mt[a] = { tostring(cur), tostring(b) }
			else mt[a] = { tostring(b) } end
			return true
		elseif op == "show" then
			if type(mt._show) == "string" then return mt._show end
			local lines, keys, pref = {}, {}, a .. "."
			for k in pairs(mt) do if type(k) == "string" and (k == a or k:sub(1, #pref) == pref) then keys[#keys + 1] = k end end
			table.sort(keys)
			for _, k in ipairs(keys) do
				local v = mt[k]
				if type(v) == "table" then
					local q = {}; for _, it in ipairs(v) do q[#q + 1] = "'" .. tostring(it) .. "'" end
					lines[#lines + 1] = k .. "=" .. table.concat(q, " ")
				elseif not k:match("^[^%.]+%.[^%.]+%.") then lines[#lines + 1] = k .. "=" .. tostring(v)
				else lines[#lines + 1] = k .. "='" .. tostring(v) .. "'" end
			end
			return table.concat(lines, "\n")
		end
	end
	if op == "get" then local v = trim(S.exec("uci -q get " .. shq(a) .. " 2>/dev/null")); return v ~= "" and v or nil
	elseif op == "show" then return S.exec("uci -q show " .. shq(a) .. " 2>/dev/null")
	elseif op == "add" then local v = trim(S.exec("uci -q add " .. shq(a) .. " " .. shq(b) .. " 2>/dev/null")); return v ~= "" and v or nil
	elseif op == "set" or op == "add_list" then return S.call("uci -q " .. op .. " " .. shq(a .. "=" .. tostring(b)) .. " 2>/dev/null") == 0
	else return S.call("uci -q " .. op .. " " .. shq(a) .. " 2>/dev/null") == 0 end
end

-- Engine auto-detection & shared system probes.
function S.detect_engine()
	if cfg.engine_override and cfg.engine_override ~= "" then return cfg.engine_override end
	local has_wg = nil
	if S.is_real_exec() and fs and type(fs.access) == "function" then
		local ok_a, r = pcall(fs.access, "/usr/bin/wg", "x")
		if ok_a then has_wg = (r and true or false) end
	end
	if has_wg == nil then has_wg = S.exec_ok("[ -x /usr/bin/wg ]") end
	if has_wg and (fs.access("/sys/module/wireguard") or S.uci("get", "network." .. cfg.iface .. ".proto") == "wireguard") then return "kernel" end
	if fs.access("/usr/bin/wireguard-go") or fs.access(cfg.init) or fs.access(cfg.sock) or fs.access(cfg.conf) then return "wireguard-go" end
	if fs.access(cfg.sb_conf) then return "sing-box" end
	return nil
end
function S.listening(port)
	if not port then return false end
	local pnum = tonumber(port)
	if S.is_real_exec() and pnum and util and util.udp_port_listening then
		local ok_p, up = pcall(util.udp_port_listening, pnum); if ok_p then return up == true end
	end
	return S.exec("netstat -uln 2>/dev/null"):find(":" .. tostring(port) .. " ", 1, true) ~= nil
end
function S.poll_listen(action, port)
	if action == "start" or action == "restart" then
		for _ = 1, 6 do if S.listening(port) then break end S.call("sleep 1") end
	elseif action == "stop" then
		for _ = 1, 3 do if not S.listening(port) then break end S.call("sleep 1") end
	end
end
function S.rc_enabled(token)
	if not cfg.rcdir or cfg.rcdir == "" then return false end
	if S.is_real_exec() then
		local it = fs.dir(cfg.rcdir)
		if it then
			for e in it do if type(e) == "string" and e:find(token, 1, true) ~= nil then return true end end
			return false
		end
		if not fs.stat(cfg.rcdir) then return false end
	end
	return S.exec("ls " .. shq(cfg.rcdir) .. " 2>/dev/null"):find(token, 1, true) ~= nil
end
function S.ip_live_info()
	local a_out, l_out = "", ""
	if type(cfg.mock_ip_addr) == "function" then a_out, l_out = cfg.mock_ip_addr("addr", cfg.iface) or "", cfg.mock_ip_addr("link", cfg.iface) or ""
	elseif type(cfg.mock_ip_addr) == "table" then a_out, l_out = cfg.mock_ip_addr.addr or "", cfg.mock_ip_addr.link or ""
	elseif cfg.mock_ip_addr ~= nil then a_out, l_out = tostring(cfg.mock_ip_addr), tostring(cfg.mock_ip_addr)
	else
		a_out = S.exec("ip -o -4 addr show dev " .. shq(cfg.iface) .. " 2>/dev/null")
		l_out = S.exec("ip -o link show dev " .. shq(cfg.iface) .. " 2>/dev/null")
	end
	local addrs = {}
	for cidr in a_out:gmatch("inet%s+(%d+%.%d+%.%d+%.%d+/%d+)") do addrs[#addrs + 1] = cidr end
	return addrs, tonumber(l_out:match("mtu%s+(%d+)")) or tonumber(a_out:match("mtu%s+(%d+)"))
end
function S.cached_ver(bin, cmd, cache_file)
	if S.is_real_exec() and bin then
		local st = fs.stat(bin)
		if type(st) == "table" then
			local key = bin .. ":" .. tostring(st.mtime or 0) .. ":" .. tostring(st.size or 0)
			if _ver_cache and _ver_cache.key == key then return _ver_cache.val end
			local disk = cache_file and jsonm.load(cache_file, function() return nil end)
			if type(disk) == "table" and disk.key == key and type(disk.val) == "string" then
				_ver_cache = { key = key, val = disk.val }; return disk.val
			end
			local val = trim((S.exec(cmd):match("^([^\n]*)") or "")); _ver_cache = { key = key, val = val }
			if val ~= "" and cache_file then jsonm.save(cache_file, _ver_cache) end
			return val
		end
	end
	return trim((S.exec(cmd):match("^([^\n]*)") or ""))
end

-- Backend 1: wireguard-go (INI + UAPI socket + /etc/init.d/wg-go)
local WGO = {}
function WGO.can_uapi() return type(cfg.mock_uapi) == "function" or fs.access(cfg.sock) end
function WGO.uapi_get()
	local raw = cfg.mock_uapi ~= nil and (type(cfg.mock_uapi) == "function" and cfg.mock_uapi("get=1\n\n") or tostring(cfg.mock_uapi))
		or (fs.access(cfg.sock) and S.exec("printf 'get=1\\n\\n' | socat -t2 - UNIX-CONNECT:" .. shq(cfg.sock) .. " 2>/dev/null") or nil)
	return (raw and raw ~= "") and M._parse_uapi_get(raw) or nil
end
function WGO.uapi_set(payload)
	if type(cfg.mock_uapi) == "function" then
		local out = cfg.mock_uapi(payload) or ""; local eno = tonumber(out:match("errno=(%d+)"))
		return (eno == nil or eno == 0), out
	end
	if not fs.access(cfg.sock) then return false, "uapi socket unavailable" end
	local tmp = S.tmp_path("uapi"); if not S.write_secret_file(tmp, payload) then return false, "failed to stage UAPI command" end
	local out = S.exec("socat -t2 - UNIX-CONNECT:" .. shq(cfg.sock) .. " < " .. shq(tmp) .. " 2>/dev/null"); os.remove(tmp)
	local eno = tonumber(out:match("errno=(%d+)"))
	return (eno ~= nil and eno == 0) or (eno == nil and not S.is_real_exec()), out
end
function WGO.load_ep()
	local raw = read_all(cfg.conf); if not raw then return nil, nil, S.err("wireguard-go config is missing or unreadable") end
	local ep, meta = M._parse_wg_conf(raw), S.load_meta()
	local live_addrs, live_mtu = S.ip_live_info()
	if #live_addrs > 0 then ep.address = live_addrs
	elseif #ep.address == 0 then
		ep.address = (type(meta.address) == "table" and #meta.address > 0) and meta.address
			or (type(meta.address) == "string" and meta.address ~= "" and { meta.address } or { "10.66.0.1/24" })
	end
	ep.mtu = live_mtu or ep.mtu or tonumber(meta.mtu) or 1280
	return raw, ep
end
function WGO.running()
	if S.is_real_exec() and util and util.proc_find then
		local ok_p, pids = pcall(util.proc_find, function(_, c) return type(c) == "string" and c:find("wireguard-go", 1, true) ~= nil end)
		if ok_p and type(pids) == "table" and #pids > 0 then return true end
	elseif S.exec("ps w 2>/dev/null"):find("wireguard-go", 1, true) ~= nil then return true end
	return WGO.uapi_get() ~= nil
end
function WGO.enabled() return S.rc_enabled(cfg.init:match("([^/]+)$") or "wg-go") end
function WGO.version() return S.cached_ver("/usr/bin/wireguard-go", "wireguard-go --version 2>&1", "/tmp/zora-wgo-ver.json") end
function WGO.telemetry() return WGO.uapi_get() end
function WGO.apply_peer(prev_raw, ep, pubkey, allowed_ips, remove)
	if not S.write_file_600(cfg.conf, M._format_wg_conf(ep)) then return false, "writing wg0.conf failed" end
	if not WGO.can_uapi() then return true end
	local hex = M._b64_to_hex(pubkey); if not hex then return false, "bad peer public key" end
	local lines = { "set=1", "public_key=" .. hex }
	if remove then lines[#lines + 1] = "remove=true"
	else
		lines[#lines + 1] = "replace_allowed_ips=true"
		for _, a in ipairs(allowed_ips or {}) do lines[#lines + 1] = "allowed_ip=" .. a end
	end
	lines[#lines + 1] = ""; lines[#lines + 1] = ""
	local ok_u, out = WGO.uapi_set(table.concat(lines, "\n"))
	if not ok_u then S.write_file_600(cfg.conf, prev_raw); return false, "UAPI hot-apply failed: " .. trim(out or "") end
	return true
end
function WGO.apply_settings(prev_raw, ep, chg)
	if not S.write_file_600(cfg.conf, M._format_wg_conf(ep)) then return false, "writing wg0.conf failed" end
	if chg.listen_port and WGO.can_uapi() and not WGO.uapi_set("set=1\nlisten_port=" .. tostring(ep.listen_port) .. "\n\n") then
		S.write_file_600(cfg.conf, prev_raw); return false, "UAPI listen_port update failed"
	end
	if chg.address or chg.mtu then
		local meta = S.load_meta()
		if chg.address then meta.address = ep.address end
		if chg.mtu then meta.mtu = ep.mtu end
		jsonm.save(cfg.peers_file, meta)
	end
	if WGO.running() then
		if chg.address and ep.address[1] then S.call("ip addr replace " .. shq(ep.address[1]) .. " dev " .. shq(cfg.iface) .. " 2>/dev/null") end
		if chg.mtu and ep.mtu then S.call("ip link set dev " .. shq(cfg.iface) .. " mtu " .. tostring(ep.mtu) .. " 2>/dev/null") end
	end
	return true
end
function WGO.apply_key(prev_raw, ep)
	if not S.write_file_600(cfg.conf, M._format_wg_conf(ep)) then return false, "writing wg0.conf failed" end
	if WGO.can_uapi() then
		local hex = M._b64_to_hex(ep.private_key); if not hex then return false, "bad private key" end
		if not WGO.uapi_set("set=1\nprivate_key=" .. hex .. "\n\n") then
			S.write_file_600(cfg.conf, prev_raw); return false, "UAPI private_key update failed"
		end
	end
	return true
end
function WGO.service(action, ep) S.call(shq(cfg.init) .. " " .. action .. " >/dev/null 2>&1"); S.poll_listen(action, ep.listen_port) end
E["wireguard-go"] = WGO

-- Backend 2: kernel (kmod-wireguard + wg CLI + UCI network.<iface>)
local KRN = {}
local function uci_unq(s) local i = s:match("^'(.*)'$"); return i and i:gsub("'\\''", "'") or s end
local function uci_list(s)
	local out = {}
	if s:find("'", 1, true) then for it in s:gmatch("'(.-)'") do if it ~= "" then out[#out + 1] = it end end
	else for it in (s .. " "):gmatch("([^%s,]+)[%s,]+") do if it ~= "" then out[#out + 1] = it end end end
	return out
end
function KRN.load_ep()
	local raw, ptype, secs, order = S.uci("show", "network") or "", "wireguard_" .. cfg.iface, {}, {}
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		line = trim(line:gsub("\r$", ""))
		local sn, opt, val = line:match("^network%.([^%.=]+)%.([^=]+)=(.*)$")
		if sn then
			if not secs[sn] then secs[sn] = {}; order[#order + 1] = sn end; secs[sn][opt] = val
		else
			local s2, stype = line:match("^network%.([^%.=]+)=(.+)$")
			if s2 then if not secs[s2] then secs[s2] = {}; order[#order + 1] = s2 end; secs[s2]._type = uci_unq(stype) end
		end
	end
	local ifc = secs[cfg.iface]
	if not ifc or uci_unq(ifc.proto or "") ~= "wireguard" then return nil, nil, S.err("kernel wireguard interface " .. cfg.iface .. " is not configured") end
	local ep = {
		private_key = uci_unq(ifc.private_key or ""), listen_port = tonumber(uci_unq(ifc.listen_port or "")),
		address = ifc.addresses and uci_list(ifc.addresses) or {}, mtu = tonumber(uci_unq(ifc.mtu or "")), peers = {},
	}
	if #ep.address == 0 then
		local la, lm = S.ip_live_info(); ep.address = (#la > 0) and la or { "10.66.0.1/24" }
		if not ep.mtu and lm then ep.mtu = lm end
	end
	for _, sn in ipairs(order) do
		local st = secs[sn]
		if st._type == ptype and st.public_key then
			ep.peers[#ep.peers + 1] = {
				_uci_sec = sn, public_key = uci_unq(st.public_key),
				preshared_key = st.preshared_key and uci_unq(st.preshared_key) or nil,
				allowed_ips = st.allowed_ips and uci_list(st.allowed_ips) or {},
				description = st.description and uci_unq(st.description) or "",
			}
		end
	end
	return ep, ep
end
function KRN.telemetry()
	local raw = cfg.mock_wg_dump ~= nil and (type(cfg.mock_wg_dump) == "function" and cfg.mock_wg_dump(cfg.iface) or tostring(cfg.mock_wg_dump))
		or S.exec("wg show " .. shq(cfg.iface) .. " dump 2>/dev/null")
	return (raw and raw ~= "") and M._parse_wg_dump(raw) or nil
end
function KRN.running() return KRN.telemetry() ~= nil end
function KRN.enabled() return S.uci("get", "network." .. cfg.iface .. ".disabled") ~= "1" end
function KRN.version() return S.cached_ver("/usr/bin/wg", "wg --version 2>/dev/null", "/tmp/zora-wg-ver.json") end
function KRN.apply_peer(_, ep, pubkey, allowed_ips, remove, peer_obj, name)
	local running = KRN.running()
	if remove then
		if peer_obj and peer_obj._uci_sec then S.uci("delete", "network." .. peer_obj._uci_sec) end
		S.uci("commit", "network")
		if running then S.call("wg set " .. shq(cfg.iface) .. " peer " .. shq(pubkey) .. " remove 2>/dev/null") end
		return true
	end
	local sec = peer_obj and peer_obj._uci_sec
	if not sec then
		sec = S.uci("add", "network", "wireguard_" .. cfg.iface); if not sec then return false, "uci add wireguard peer failed" end
		S.uci("set", "network." .. sec .. ".public_key", pubkey)
		S.uci("set", "network." .. sec .. ".route_allowed_ips", "1")
		if name and name ~= "" then S.uci("set", "network." .. sec .. ".description", name) end
	else S.uci("delete", "network." .. sec .. ".allowed_ips") end
	for _, a in ipairs(allowed_ips or {}) do S.uci("add_list", "network." .. sec .. ".allowed_ips", a) end
	S.uci("commit", "network")
	if running then S.call("wg set " .. shq(cfg.iface) .. " peer " .. shq(pubkey) .. " allowed-ips " .. shq(table.concat(allowed_ips or {}, ",")) .. " 2>/dev/null") end
	return true
end
function KRN.apply_settings(_, ep, chg)
	local base = "network." .. cfg.iface
	if chg.listen_port then S.uci("set", base .. ".listen_port", ep.listen_port) end
	if chg.address then
		S.uci("delete", base .. ".addresses")
		for _, a in ipairs(ep.address or {}) do S.uci("add_list", base .. ".addresses", a) end
	end
	if chg.mtu then if ep.mtu then S.uci("set", base .. ".mtu", ep.mtu) else S.uci("delete", base .. ".mtu") end end
	S.uci("commit", "network")
	if KRN.running() then S.call("ifup " .. shq(cfg.iface) .. " >/dev/null 2>&1") end
	return true
end
function KRN.apply_key(_, ep)
	S.uci("set", "network." .. cfg.iface .. ".private_key", ep.private_key); S.uci("commit", "network")
	if KRN.running() then
		local kt = S.tmp_path("kpriv")
		if S.write_secret_file(kt, ep.private_key .. "\n") then
			S.call("wg set " .. shq(cfg.iface) .. " private-key " .. shq(kt) .. " 2>/dev/null"); os.remove(kt)
		end
	end
	return true
end
function KRN.rename_peer(peer_obj, name)
	if peer_obj and peer_obj._uci_sec then
		if name ~= "" then S.uci("set", "network." .. peer_obj._uci_sec .. ".description", name)
		else S.uci("delete", "network." .. peer_obj._uci_sec .. ".description") end
		S.uci("commit", "network")
	end
end
function KRN.service(action, ep)
	local qif = shq(cfg.iface)
	if action == "start" then S.call("ifup " .. qif .. " >/dev/null 2>&1")
	elseif action == "stop" then S.call("ifdown " .. qif .. " >/dev/null 2>&1")
	elseif action == "restart" then S.call("ifdown " .. qif .. " >/dev/null 2>&1 && ifup " .. qif .. " >/dev/null 2>&1")
	elseif action == "enable" then S.uci("delete", "network." .. cfg.iface .. ".disabled"); S.uci("commit", "network")
	elseif action == "disable" then S.uci("set", "network." .. cfg.iface .. ".disabled", "1"); S.uci("commit", "network") end
	S.poll_listen(action, ep.listen_port)
end
E["kernel"] = KRN

-- Backend 3: sing-box (JSON /etc/wg-home/config.json compat fallback)
local SB = {}
function SB.load_ep()
	local raw = (cfg.sb_conf and cfg.sb_conf ~= "") and read_all(cfg.sb_conf)
	if not raw then return nil, nil, S.err("wg-home config is missing or unreadable") end
	local okp, doc = pcall(jsonc.parse, raw)
	if not okp or type(doc) ~= "table" then return nil, nil, S.err("wg-home config is missing or unreadable") end
	for _, e in ipairs(doc.endpoints or {}) do if e.type == "wireguard" then return doc, e end end
	return nil, nil, S.err("no wireguard endpoint in the wg-home config")
end
function SB.running()
	if not cfg.sb_conf or cfg.sb_conf == "" then return false end
	if S.is_real_exec() and util and util.proc_find then
		local ok_p, pids = pcall(util.proc_find, function(_, c)
			return type(c) == "string" and c:find("sing-box", 1, true) ~= nil and c:find(cfg.sb_conf, 1, true) ~= nil
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	return S.exec("ps w 2>/dev/null"):find(cfg.sb_conf, 1, true) ~= nil
end
function SB.enabled() return S.rc_enabled(cfg.sb_init:match("([^/]+)$") or "wg-home") end
function SB.version() return S.cached_ver("/usr/bin/sing-box", "sing-box version 2>/dev/null", "/tmp/zora-sb-ver.json") end
function SB.telemetry() return nil end
local function sb_rollback(bak, restart)
	S.call("cp " .. shq(bak) .. " " .. shq(cfg.sb_conf)); S.call("chmod 600 " .. shq(cfg.sb_conf)); os.remove(bak)
	if restart then S.call(shq(cfg.sb_init) .. " restart >/dev/null 2>&1") end
end
function SB.apply(doc, respect_stopped)
	local bak = cfg.sb_conf .. ".bak-" .. tostring((nixio and nixio.getpid) and nixio.getpid() or 0) .. "-" .. os.time()
	if S.call("cp " .. shq(cfg.sb_conf) .. " " .. shq(bak)) ~= 0 then os.remove(bak); return false, "backup of the current config failed" end
	if not jsonm.save(cfg.sb_conf, doc) then os.remove(bak); return false, "writing the new config failed" end
	S.call("chmod 600 " .. shq(cfg.sb_conf))
	local out = S.exec("sing-box check -c " .. shq(cfg.sb_conf) .. " 2>&1; echo __RC__$?")
	if tonumber(out:match("__RC__(%d+)")) ~= 0 then
		sb_rollback(bak, false); return false, "sing-box rejected the new config, rolled back: " .. trim((out:gsub("__RC__%d+", ""))):sub(-200)
	end
	if respect_stopped and not SB.running() then os.remove(bak); return true end
	S.call(shq(cfg.sb_init) .. " restart >/dev/null 2>&1")
	local ep; for _, e in ipairs(doc.endpoints or {}) do if e.type == "wireguard" then ep = e; break end end
	for _ = 1, 6 do if ep and S.listening(ep.listen_port) then os.remove(bak); return true end S.call("sleep 1") end
	sb_rollback(bak, true); return false, "wg-home did not come back after the restart, rolled back"
end
function SB.apply_peer(doc, _, _, _, remove, peer_obj) return SB.apply(doc, (not remove) and peer_obj ~= nil) end
function SB.apply_settings(doc) return SB.apply(doc, true) end
function SB.apply_key(doc) return SB.apply(doc, true) end
function SB.service(action, ep) S.call(shq(cfg.sb_init) .. " " .. action .. " >/dev/null 2>&1"); S.poll_listen(action, ep.listen_port) end
E["sing-box"] = SB

-- Shared backend dispatch & public API.
function S.backend()
	local eng = S.detect_engine()
	if not eng or not E[eng] then return nil, nil, S.err("no WireGuard engine detected") end
	return eng, E[eng]
end
function S.resolve_server_pub(meta, ep, tele)
	if meta.server_public_key and meta.server_public_key ~= "" then return meta.server_public_key end
	if tele and tele.public_key and tele.public_key ~= "" then return tele.public_key end
	return (ep.private_key and ep.private_key ~= "") and (S.derive_pubkey(ep.private_key) or "") or ""
end

function S.extract_endpoint_ip(ep)
	if type(ep) ~= "string" or ep == "" then return nil end
	local v6 = ep:match("^%[([^%]]+)%]")
	if v6 and v6 ~= "" then return v6 end
	local v4 = ep:match("^([^:]+):%d+$")
	if v4 and v4 ~= "" then return v4 end
	return ep
end

function M.get(force)
	local daemon = rawget(_G, "ZORA_DAEMON") == true
	if force == true then M.invalidate_cache() end
	local now_c = daemon and S.now() or nil
	if daemon and not force and S.get_cache ~= nil and S.get_cache_ts
		and now_c >= S.get_cache_ts and (now_c - S.get_cache_ts) < WG_GET_CACHE_TTL then
		return S.get_cache
	end
	local function cache_ret(r)
		if daemon then
			S.get_cache = r
			S.get_cache_ts = S.now()
		end
		return r
	end
	local eng, b, eb = S.backend(); if not b then return cache_ret(eb) end
	local _, ep, e = b.load_ep(); if not ep then return cache_ret(e) end
	local meta, tele, now, peers, online_cnt = S.load_meta(), b.telemetry(), S.now(), {}, 0
	for _, p in ipairs(ep.peers or {}) do
		local first, t = (p.allowed_ips or {})[1] or "", tele and tele.peers and tele.peers[p.public_key]
		local hs = t and t.last_handshake or 0; local is_on = (hs > 0 and (now - hs) <= 180)
		if is_on then online_cnt = online_cnt + 1 end
		local mname = (meta.peers[p.public_key] or {}).name
		local ep_str = t and t.endpoint or ""
		local ep_geo = ""
		if ep_str ~= "" and type(cfg.geo_short) == "function" then
			local eip = S.extract_endpoint_ip(ep_str)
			if eip and eip ~= "" then
				local ok_g, g = pcall(cfg.geo_short, eip)
				if ok_g and type(g) == "string" then ep_geo = g end
			end
		end
		peers[#peers + 1] = {
			name = (mname and mname ~= "") and mname or (p.description or ""),
			public_key = p.public_key, allowed_ips = p.allowed_ips or {}, tunnel_ip = (first:gsub("/%d+$", "")),
			endpoint = ep_str, endpoint_geo = ep_geo, last_handshake = hs,
			rx_bytes = t and t.rx_bytes or 0, tx_bytes = t and t.tx_bytes or 0, online = is_on,
		}
	end
	local port = ep.listen_port or (tele and tele.listen_port)
	return cache_ret(S.ok({
		engine = eng, interface = cfg.iface, listen_port = port, addresses = ep.address or {}, mtu = ep.mtu,
		server_public_key = S.resolve_server_pub(meta, ep, tele), endpoint_host = cfg.endpoint_host,
		listening = S.listening(port), service_running = b.running(), enabled = b.enabled(),
		version = b.version(), online_peers = online_cnt, peers = peers,
	}))
end

function M.add(name)
	return S.with_lock(function()
		local _, b, eb = S.backend(); if not b then return eb end
		name = S.sanitise_name(name)
		local doc, ep, e = b.load_ep(); if not ep then return e end
		local priv, pub = S.gen_keypair(); if not priv then return S.err("WireGuard keypair generation failed") end
		local ip, subnet = S.alloc_ip(ep); if not ip then return S.err("no free address left in the tunnel subnet") end
		if name == "" then name = "device-" .. ip:match("(%d+)$") end
		local aips = { ip .. "/32" }
		ep.peers = ep.peers or {}; ep.peers[#ep.peers + 1] = { public_key = pub, allowed_ips = aips }
		local applied, why = b.apply_peer(doc, ep, pub, aips, false, nil, name)
		if not applied then return S.err(why) end
		local meta = S.load_meta(); meta.peers[pub] = { name = name }
		local spub = S.resolve_server_pub(meta, ep, b.telemetry())
		if spub ~= "" then meta.server_public_key = spub end
		jsonm.save(cfg.peers_file, meta)
		M.invalidate_cache()
		local lines = { "[Interface]", "PrivateKey = " .. priv, "Address = " .. ip .. "/32", "DNS = " .. cfg.lan_dns }
		if ep.mtu and ep.mtu > 0 then lines[#lines + 1] = "MTU = " .. tostring(ep.mtu) end
		lines[#lines + 1] = ""; lines[#lines + 1] = "[Peer]"; lines[#lines + 1] = "PublicKey = " .. spub
		lines[#lines + 1] = "Endpoint = " .. cfg.endpoint_host .. ":" .. tostring(ep.listen_port or 443)
		lines[#lines + 1] = "AllowedIPs = " .. cfg.lan_subnet .. ", " .. subnet
		lines[#lines + 1] = "PersistentKeepalive = 25"; lines[#lines + 1] = ""
		return S.ok({ name = name, public_key = pub, private_key = priv, address = ip .. "/32", config = table.concat(lines, "\n") })
	end)
end

function M.del(pubkey)
	return S.with_lock(function()
		if not S.valid_pubkey(pubkey) then return S.err("bad public key") end
		local _, b, eb = S.backend(); if not b then return eb end
		local doc, ep, e = b.load_ep(); if not ep then return e end
		local peer, idx = S.find_peer(ep, pubkey); if not idx then return S.err("peer not found") end
		table.remove(ep.peers, idx)
		local applied, why = b.apply_peer(doc, ep, pubkey, nil, true, peer); if not applied then return S.err(why) end
		local meta = S.load_meta(); meta.peers[pubkey] = nil; jsonm.save(cfg.peers_file, meta)
		M.invalidate_cache()
		return S.ok({ removed = pubkey })
	end)
end

function M.service(action)
	return S.with_lock(function()
		action = trim(tostring(action or ""))
		if not SVC_ACTIONS[action] then return S.err("unknown service action: " .. action) end
		local eng, b, eb = S.backend(); if not b then return eb end
		local _, ep, e = b.load_ep(); if not ep then return e end
		b.service(action, ep)
		M.invalidate_cache()
		local st = { listening = S.listening(ep.listen_port), service_running = b.running(), enabled = b.enabled() }
		local res = S.ok(st); res.action, res.engine = action, eng
		if (action == "start" or action == "restart") and not st.listening then
			res.success, res.error = false, "WireGuard (" .. eng .. ") did not start listening on port " .. tostring(ep.listen_port)
		elseif action == "stop" and st.listening then
			res.success, res.error = false, "WireGuard (" .. eng .. ") is still listening after stop"
		end
		return res
	end)
end

function M.set(o)
	return S.with_lock(function()
		o = o or {}
		local eng, b, eb = S.backend(); if not b then return eb end
		local doc, ep, e = b.load_ep(); if not ep then return e end
		local chg, changed = {}, false
		if o.listen_port ~= nil and o.listen_port ~= "" then
			local n = tonumber(o.listen_port)
			if not n or n ~= math.floor(n) or n < 1 or n > 65535 then return S.err("listen_port must be an integer between 1 and 65535") end
			ep.listen_port, chg.listen_port, changed = n, true, true
		end
		if o.address ~= nil and o.address ~= "" then
			local norm = S.valid_cidr4(o.address)
			if not norm then return S.err("address must be a single IPv4 CIDR, e.g. 10.66.0.1/24") end
			ep.address, chg.address, changed = { norm }, true, true
		end
		if o.mtu ~= nil then
			if o.mtu == "" or tonumber(o.mtu) == 0 then ep.mtu, chg.mtu, changed = nil, true, true
			else
				local n = tonumber(o.mtu)
				if not n or n ~= math.floor(n) or n < 576 or n > 9000 then return S.err("mtu must be an integer between 576 and 9000, or 0 to clear") end
				ep.mtu, chg.mtu, changed = n, true, true
			end
		end
		if not changed then return S.err("nothing to change: no fields provided") end
		local applied, why = b.apply_settings(doc, ep, chg); if not applied then return S.err(why) end
		M.invalidate_cache()
		local res = S.ok({ listening = S.listening(ep.listen_port), service_running = b.running(), enabled = b.enabled() })
		res.engine, res.listen_port, res.addresses, res.mtu = eng, ep.listen_port, ep.address or {}, ep.mtu
		return res
	end)
end

function M.peerips(pubkey, allowed)
	return S.with_lock(function()
		if not S.valid_pubkey(pubkey) then return S.err("bad public key") end
		local raw = {}
		if type(allowed) == "table" then for _, v in ipairs(allowed) do raw[#raw + 1] = v end
		elseif type(allowed) == "string" then raw = S.split_csv(allowed)
		else return S.err("allowed_ips must be a comma-separated list of IPv4 CIDRs") end
		if #raw == 0 then return S.err("allowed_ips must not be empty") end
		local norm, seen = {}, {}
		for _, v in ipairs(raw) do
			local n = S.valid_cidr4(v); if not n then return S.err("invalid IPv4 CIDR in allowed_ips: " .. tostring(v)) end
			if not seen[n] then seen[n] = true; norm[#norm + 1] = n end
		end
		local _, b, eb = S.backend(); if not b then return eb end
		local doc, ep, e = b.load_ep(); if not ep then return e end
		local peer = S.find_peer(ep, pubkey); if not peer then return S.err("peer not found") end
		peer.allowed_ips = norm
		local applied, why = b.apply_peer(doc, ep, pubkey, norm, false, peer); if not applied then return S.err(why) end
		M.invalidate_cache()
		return S.ok({ public_key = pubkey, allowed_ips = norm })
	end)
end

function M.rename(pubkey, name)
	return S.with_lock(function()
		if not S.valid_pubkey(pubkey) then return S.err("bad public key") end
		name = S.sanitise_name(name)
		local _, b, eb = S.backend(); if not b then return eb end
		local _, ep, e = b.load_ep(); if not ep then return e end
		local peer = S.find_peer(ep, pubkey); if not peer then return S.err("peer not found") end
		local meta = S.load_meta()
		meta.peers[pubkey] = (name ~= "") and { name = name } or nil
		if not jsonm.save(cfg.peers_file, meta) then return S.err("writing the names file failed") end
		if b.rename_peer then b.rename_peer(peer, name) end
		M.invalidate_cache()
		return S.ok({ public_key = pubkey, name = name })
	end)
end

function M.keygen()
	return S.with_lock(function()
		local _, b, eb = S.backend(); if not b then return eb end
		local doc, ep, e = b.load_ep(); if not ep then return e end
		local priv, pub = S.gen_keypair(); if not priv then return S.err("WireGuard keypair generation failed") end
		ep.private_key = priv
		local applied, why = b.apply_key(doc, ep); if not applied then return S.err(why) end
		local meta = S.load_meta(); meta.server_public_key = pub
		M.invalidate_cache()
		if not jsonm.save(cfg.peers_file, meta) then return S.err("server key changed but recording the new public key failed") end
		return S.ok({ server_public_key = pub })
	end)
end

return M
