-- zora/wg.lua — wg-home (sing-box WireGuard endpoint) management.
local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"
local netm = require "zora.net"
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local _orig_sys_exec = sys.exec
local VER_CACHE_FILE = "/tmp/zora-sb-ver.json"
local _ver_cache = nil
local SVC_ACTIONS = { start = true, stop = true, restart = true, enable = true, disable = true }

local M = {}
local cfg = {}

function M.setup(opts)
	cfg = opts or {}
	cfg.peers_file = cfg.peers_file or "/etc/zora/wg-peers.json"
	cfg.init = cfg.init or "/etc/init.d/wg-home"
	cfg.rcdir = cfg.rcdir or "/etc/rc.d"
	_ver_cache = nil
end

local shq = util and util.shq or jsonm.shq
local trim = util and util.trim or function(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end
local read_all = util and util.read_all or function(p) local f = io.open(p, "rb"); if not f then return nil end local r = f:read("*a"); f:close(); return r end

local function is_real_exec()
	return not cfg.mock_exec and (not cfg.exec or cfg.exec == _orig_sys_exec) and sys.exec == _orig_sys_exec
end

local function ok(t) t = t or {}; t.success = true; t.running = true; return t end
local function err(msg) return { success = false, running = true, error = msg } end

local function load_ep()
	if not cfg.conf then return nil, nil, err("wg-home config is missing or unreadable") end
	local raw = read_all(cfg.conf)
	if not raw then return nil, nil, err("wg-home config is missing or unreadable") end
	local okp, doc = pcall(jsonc.parse, raw)
	if not okp or type(doc) ~= "table" then return nil, nil, err("wg-home config is missing or unreadable") end
	for _, e in ipairs(doc.endpoints or {}) do
		if e.type == "wireguard" then return doc, e end
	end
	return nil, nil, err("no wireguard endpoint in the wg-home config")
end

local function load_meta()
	local m = jsonm.load(cfg.peers_file, function() return { server_public_key = cfg.server_public_key, peers = {} } end)
	if type(m.peers) ~= "table" then m.peers = {} end
	if not m.server_public_key or m.server_public_key == "" then m.server_public_key = cfg.server_public_key end
	return m
end

local function listening(port)
	if not port then return false end
	local pnum = tonumber(port)
	if is_real_exec() and pnum and util and util.udp_port_listening then
		local ok_p, up = pcall(util.udp_port_listening, pnum)
		if ok_p then return up == true end
	end
	return (sys.exec("netstat -uln 2>/dev/null") or ""):find(":" .. tostring(port) .. " ", 1, true) ~= nil
end

local function service_running()
	if not cfg.conf or cfg.conf == "" then return false end
	if is_real_exec() and util and util.proc_find then
		local ok_p, pids = pcall(util.proc_find, function(_, cmd)
			return type(cmd) == "string" and cmd:find("sing-box", 1, true) ~= nil and cmd:find(cfg.conf, 1, true) ~= nil
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	return (sys.exec("ps w 2>/dev/null") or ""):find(cfg.conf, 1, true) ~= nil
end

local function service_enabled()
	if not cfg.rcdir or cfg.rcdir == "" then return false end
	if is_real_exec() then
		local it = fs.dir(cfg.rcdir)
		if it then
			for entry in it do
				if type(entry) == "string" and entry:find("wg-home", 1, true) ~= nil then return true end
			end
			return false
		end
		if not fs.stat(cfg.rcdir) then return false end
	end
	return (sys.exec("ls " .. shq(cfg.rcdir) .. " 2>/dev/null") or ""):find("wg-home", 1, true) ~= nil
end

local function sb_version()
	if is_real_exec() then
		local st = fs.stat("/usr/bin/sing-box")
		if type(st) == "table" then
			local key = tostring(st.mtime or 0) .. ":" .. tostring(st.size or 0)
			if _ver_cache and _ver_cache.key == key then return _ver_cache.val end
			local disk = jsonm.load(VER_CACHE_FILE, function() return nil end)
			if type(disk) == "table" and disk.key == key and type(disk.val) == "string" then
				_ver_cache = { key = key, val = disk.val }
				return disk.val
			end
			local val = trim(((sys.exec("sing-box version 2>/dev/null") or ""):match("^([^\n]*)") or ""))
			_ver_cache = { key = key, val = val }
			if val ~= "" then jsonm.save(VER_CACHE_FILE, _ver_cache) end
			return val
		end
	end
	return trim(((sys.exec("sing-box version 2>/dev/null") or ""):match("^([^\n]*)") or ""))
end

local function svc_state(port)
	return { listening = listening(port), service_running = service_running(), enabled = service_enabled() }
end

local function rollback_conf(bak, restart)
	sys.call("cp " .. shq(bak) .. " " .. shq(cfg.conf))
	sys.call("chmod 600 " .. shq(cfg.conf))
	os.remove(bak)
	if restart then sys.call(shq(cfg.init) .. " restart >/dev/null 2>&1") end
end

local function apply(doc, respect_stopped)
	local bak = cfg.conf .. ".bak-" .. tostring(nixio.getpid()) .. "-" .. os.time()
	if sys.call("cp " .. shq(cfg.conf) .. " " .. shq(bak)) ~= 0 then
		os.remove(bak); return false, "backup of the current config failed"
	end
	if not jsonm.save(cfg.conf, doc) then
		os.remove(bak); return false, "writing the new config failed"
	end
	sys.call("chmod 600 " .. shq(cfg.conf))

	local out = sys.exec("sing-box check -c " .. shq(cfg.conf) .. " 2>&1; echo __RC__$?") or ""
	if tonumber(out:match("__RC__(%d+)")) ~= 0 then
		rollback_conf(bak, false)
		return false, "sing-box rejected the new config, rolled back: " .. trim((out:gsub("__RC__%d+", ""))):sub(-200)
	end
	if respect_stopped and not service_running() then os.remove(bak); return true, nil, false end

	sys.call(shq(cfg.init) .. " restart >/dev/null 2>&1")
	local ep
	for _, e in ipairs(doc.endpoints or {}) do if e.type == "wireguard" then ep = e; break end end
	for _ = 1, 6 do
		if ep and listening(ep.listen_port) then os.remove(bak); return true, nil, true end
		sys.call("sleep 1")
	end
	rollback_conf(bak, true)
	return false, "wg-home did not come back after the restart, rolled back"
end

local function alloc_ip(ep)
	local ip, plen = ((ep.address or {})[1] or ""):match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
	local base = ip and netm.ipv4_to_int(ip)
	plen = tonumber(plen)
	if not base or not plen or plen < 8 or plen > 30 then return nil end
	local size = 2 ^ (32 - plen)
	local net = base - (base % size)
	local used = { [base] = true }
	for _, p in ipairs(ep.peers or {}) do
		for _, a in ipairs(p.allowed_ips or {}) do
			local pip = tostring(a):match("^(%d+%.%d+%.%d+%.%d+)")
			local n = pip and netm.ipv4_to_int(pip)
			if n then used[n] = true end
		end
	end
	for n = net + 1, net + size - 2 do
		if not used[n] then return netm.int_to_ipv4(n), netm.int_to_ipv4(net) .. "/" .. plen end
	end
	return nil
end

local function valid_pubkey(k) return type(k) == "string" and #k == 44 and k:match("^[A-Za-z0-9%+%/%=]+$") ~= nil end
local function sanitise_name(name) name = trim((tostring(name or "")):gsub("[%c]", " ")); return #name > 48 and name:sub(1, 48) or name end
local function valid_cidr4(v) local n = netm.normalize_ip(v); return (n and n:match("^%d+%.%d+%.%d+%.%d+/%d+$")) and n or nil end

local function find_peer(ep, pubkey)
	for i, p in ipairs(ep.peers or {}) do
		if p.public_key == pubkey then return p, i end
	end
	return nil, nil
end

local function gen_keypair()
	local out = sys.exec("sing-box generate wg-keypair 2>/dev/null") or ""
	local priv = out:match("PrivateKey:%s*([A-Za-z0-9%+%/%=]+)")
	local pub = out:match("PublicKey:%s*([A-Za-z0-9%+%/%=]+)")
	if not valid_pubkey(priv) or not valid_pubkey(pub) then return nil, nil end
	return priv, pub
end

local function with_lock(fn)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then return err("another WireGuard change is in progress, try again") end
	local res = fn()
	jsonm.unlock(lk)
	return res
end

function M.get()
	local _, ep, e = load_ep(); if not ep then return e end
	local meta, peers = load_meta(), {}
	for _, p in ipairs(ep.peers or {}) do
		local first = (p.allowed_ips or {})[1] or ""
		peers[#peers + 1] = {
			name = (meta.peers[p.public_key] or {}).name or "",
			public_key = p.public_key, allowed_ips = p.allowed_ips or {},
			tunnel_ip = (first:gsub("/%d+$", "")),
		}
	end
	return ok({
		listen_port = ep.listen_port, addresses = ep.address or {}, mtu = ep.mtu,
		server_public_key = meta.server_public_key, endpoint_host = cfg.endpoint_host,
		listening = listening(ep.listen_port), service_running = service_running(),
		enabled = service_enabled(), version = sb_version(), peers = peers,
	})
end

function M.add(name)
	return with_lock(function()
		name = sanitise_name(name)
		local doc, ep, e = load_ep(); if not ep then return e end
		local priv, pub = gen_keypair()
		if not priv then return err("sing-box keypair generation failed") end
		local ip, subnet = alloc_ip(ep)
		if not ip then return err("no free address left in the tunnel subnet") end
		if name == "" then name = "device-" .. ip:match("(%d+)$") end
		ep.peers = ep.peers or {}
		ep.peers[#ep.peers + 1] = { public_key = pub, allowed_ips = { ip .. "/32" } }
		local applied, why = apply(doc); if not applied then return err(why) end
		local meta = load_meta(); meta.peers[pub] = { name = name }; jsonm.save(cfg.peers_file, meta)
		local conf = table.concat({
			"[Interface]", "PrivateKey = " .. priv, "Address = " .. ip .. "/32", "DNS = " .. cfg.lan_dns, "",
			"[Peer]", "PublicKey = " .. (meta.server_public_key or ""),
			"Endpoint = " .. cfg.endpoint_host .. ":" .. tostring(ep.listen_port or 443),
			"AllowedIPs = " .. cfg.lan_subnet .. ", " .. subnet, "PersistentKeepalive = 25", "",
		}, "\n")
		return ok({ name = name, public_key = pub, private_key = priv, address = ip .. "/32", config = conf })
	end)
end

function M.del(pubkey)
	return with_lock(function()
		if not valid_pubkey(pubkey) then return err("bad public key") end
		local doc, ep, e = load_ep(); if not ep then return e end
		local _, idx = find_peer(ep, pubkey); if not idx then return err("peer not found") end
		table.remove(ep.peers, idx)
		local applied, why = apply(doc); if not applied then return err(why) end
		local meta = load_meta(); meta.peers[pubkey] = nil; jsonm.save(cfg.peers_file, meta)
		return ok({ removed = pubkey })
	end)
end

function M.service(action)
	return with_lock(function()
		action = trim(tostring(action or ""))
		if not SVC_ACTIONS[action] then return err("unknown service action: " .. action) end
		local _, ep, e = load_ep(); if not ep then return e end
		sys.call(shq(cfg.init) .. " " .. action .. " >/dev/null 2>&1")
		if action == "start" or action == "restart" then
			for _ = 1, 6 do if listening(ep.listen_port) then break end sys.call("sleep 1") end
		elseif action == "stop" then
			for _ = 1, 3 do if not listening(ep.listen_port) then break end sys.call("sleep 1") end
		end
		local st = svc_state(ep.listen_port)
		local res = ok(st); res.action = action
		if (action == "start" or action == "restart") and not st.listening then
			res.success = false; res.error = "wg-home did not start listening on port " .. tostring(ep.listen_port)
		elseif action == "stop" and st.listening then
			res.success = false; res.error = "wg-home is still listening after stop"
		end
		return res
	end)
end

function M.set(o)
	return with_lock(function()
		o = o or {}
		local doc, ep, e = load_ep(); if not ep then return e end
		local changed = false
		if o.listen_port ~= nil and o.listen_port ~= "" then
			local n = tonumber(o.listen_port)
			if not n or n ~= math.floor(n) or n < 1 or n > 65535 then return err("listen_port must be an integer between 1 and 65535") end
			ep.listen_port = n; changed = true
		end
		if o.address ~= nil and o.address ~= "" then
			local norm = valid_cidr4(o.address)
			if not norm then return err("address must be a single IPv4 CIDR, e.g. 10.66.0.1/24") end
			ep.address = { norm }; changed = true
		end
		if o.mtu ~= nil then
			if o.mtu == "" or tonumber(o.mtu) == 0 then ep.mtu = nil; changed = true
			else
				local n = tonumber(o.mtu)
				if not n or n ~= math.floor(n) or n < 576 or n > 9000 then return err("mtu must be an integer between 576 and 9000, or 0 to clear") end
				ep.mtu = n; changed = true
			end
		end
		if not changed then return err("nothing to change: no fields provided") end
		local applied, why = apply(doc, true); if not applied then return err(why) end
		local res = ok(svc_state(ep.listen_port))
		res.listen_port, res.addresses, res.mtu = ep.listen_port, ep.address or {}, ep.mtu
		return res
	end)
end

function M.peerips(pubkey, allowed)
	return with_lock(function()
		if not valid_pubkey(pubkey) then return err("bad public key") end
		local raw = {}
		if type(allowed) == "table" then
			for _, v in ipairs(allowed) do raw[#raw + 1] = v end
		elseif type(allowed) == "string" then
			for part in (allowed .. ","):gmatch("([^,]*),") do
				part = trim(part); if part ~= "" then raw[#raw + 1] = part end
			end
		else return err("allowed_ips must be a comma-separated list of IPv4 CIDRs") end
		if #raw == 0 then return err("allowed_ips must not be empty") end
		local norm, seen = {}, {}
		for _, v in ipairs(raw) do
			local n = valid_cidr4(v)
			if not n then return err("invalid IPv4 CIDR in allowed_ips: " .. tostring(v)) end
			if not seen[n] then seen[n] = true; norm[#norm + 1] = n end
		end
		local doc, ep, e = load_ep(); if not ep then return e end
		local peer = find_peer(ep, pubkey); if not peer then return err("peer not found") end
		peer.allowed_ips = norm
		local applied, why = apply(doc, true); if not applied then return err(why) end
		return ok({ public_key = pubkey, allowed_ips = norm })
	end)
end

function M.rename(pubkey, name)
	return with_lock(function()
		if not valid_pubkey(pubkey) then return err("bad public key") end
		name = sanitise_name(name)
		local _, ep, e = load_ep(); if not ep then return e end
		if not find_peer(ep, pubkey) then return err("peer not found") end
		local meta = load_meta()
		meta.peers[pubkey] = (name ~= "") and { name = name } or nil
		if not jsonm.save(cfg.peers_file, meta) then return err("writing the names file failed") end
		return ok({ public_key = pubkey, name = name })
	end)
end

function M.keygen()
	return with_lock(function()
		local doc, ep, e = load_ep(); if not ep then return e end
		local priv, pub = gen_keypair()
		if not priv then return err("sing-box keypair generation failed") end
		ep.private_key = priv
		local applied, why = apply(doc, true); if not applied then return err(why) end
		local meta = load_meta(); meta.server_public_key = pub
		if not jsonm.save(cfg.peers_file, meta) then return err("server key changed but recording the new public key failed") end
		return ok({ server_public_key = pub })
	end)
end

return M
