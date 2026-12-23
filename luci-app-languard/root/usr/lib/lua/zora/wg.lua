-- zora/wg.lua — wg-home 管理:路由器上那个 sing-box WireGuard 端点
--
-- 内核没有 wireguard 模块,端点是独立的 sing-box 实例(服务名 wg-home,
-- 配置 /etc/wg-home/config.json)。这里没有内核状态可读,配置就是全部真相:
-- 读它、改它、让 sing-box 自己校验、重启服务、失败就回滚。
--
-- sing-box 的 peer 没有名字字段,显示名放在 /etc/zora/wg-peers.json,
-- 顺带记服务端公钥(从私钥推导要做 X25519,纯 Lua 不现实;部署时种下)。
--
-- 路径与部署常量由主程序 setup() 注入,模块自己不认识具体环境。

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"
local netm = require "zora.net"

local M = {}

local cfg = {}          -- { conf, peers_file, init, rcdir, endpoint_host, lan_dns, lan_subnet, server_public_key }

function M.setup(opts)
	cfg = opts or {}
	cfg.peers_file = cfg.peers_file or "/etc/zora/wg-peers.json"
	cfg.init = cfg.init or "/etc/init.d/wg-home"
	cfg.rcdir = cfg.rcdir or "/etc/rc.d"
end

local function ok(t)
	t = t or {}
	t.success = true
	t.running = true
	return t
end

local function err(msg) return { success = false, running = true, error = msg } end

local shq = jsonm.shq

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

-- 配置原文解析:文件缺失/损坏必须和"没有端点"区分开,不能用带默认值的
-- load 把错误吞掉,所以这里直接读原文。
local function load_conf()
	if not cfg.conf then return nil end
	local f = io.open(cfg.conf, "r")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	local okp, doc = pcall(jsonc.parse, raw)
	if not okp or type(doc) ~= "table" then return nil end
	return doc
end

local function find_ep(doc)
	for _, e in ipairs(doc.endpoints or {}) do
		if e.type == "wireguard" then return e end
	end
	return nil
end

local function load_meta()
	local m = jsonm.load(cfg.peers_file, function()
		return { server_public_key = cfg.server_public_key, peers = {} }
	end)
	if type(m.peers) ~= "table" then m.peers = {} end
	if not m.server_public_key or m.server_public_key == "" then
		m.server_public_key = cfg.server_public_key
	end
	return m
end

-- 端口在不在听:sing-box 没有 peer 状态接口,这是唯一能拿到的"活着"证据
local function listening(port)
	if not port then return false end
	local out = sys.exec("netstat -uln 2>/dev/null") or ""
	return out:find(":" .. tostring(port) .. " ", 1, true) ~= nil
end

-- 进程在不在:进程表里带本端点配置路径的才是 wg-home 的 sing-box
-- (路由器上还有别的 sing-box 实例,不能只看进程名)
local function service_running()
	local out = sys.exec("ps w 2>/dev/null") or ""
	return cfg.conf ~= nil and out:find(cfg.conf, 1, true) ~= nil
end

-- 开机自启:rc.d 里有 wg-home 的链接就是开了(enable/disable 的落盘形态)
local function service_enabled()
	local out = sys.exec("ls " .. shq(cfg.rcdir) .. " 2>/dev/null") or ""
	return out:find("wg-home", 1, true) ~= nil
end

local function sb_version()
	local out = sys.exec("sing-box version 2>/dev/null") or ""
	return trim((out:match("^([^\n]*)") or ""))
end

-- 写配置 + 校验 + 重启,任何一步失败都回到旧配置,且无论成败一律清理备份文件(含私钥)。
local function apply(doc, respect_stopped)
	local bak = cfg.conf .. ".bak-" .. tostring(nixio.getpid()) .. "-" .. os.time()
	if sys.call("cp " .. shq(cfg.conf) .. " " .. shq(bak)) ~= 0 then
		os.remove(bak)
		return false, "backup of the current config failed"
	end
	if not jsonm.save(cfg.conf, doc) then
		os.remove(bak)
		return false, "writing the new config failed"
	end
	-- 配置里有服务端私钥,权限必须收紧(rpcd 的 umask 本来就给 600,这里是保险)
	sys.call("chmod 600 " .. shq(cfg.conf))

	local out = sys.exec("sing-box check -c " .. shq(cfg.conf) .. " 2>&1; echo __RC__$?") or ""
	if tonumber(out:match("__RC__(%d+)")) ~= 0 then
		sys.call("cp " .. shq(bak) .. " " .. shq(cfg.conf))
		sys.call("chmod 600 " .. shq(cfg.conf))
		os.remove(bak)
		local why = trim((out:gsub("__RC__%d+", "")))
		return false, "sing-box rejected the new config, rolled back: " .. why:sub(-200)
	end

	if respect_stopped and not service_running() then
		os.remove(bak)
		return true, nil, false
	end

	sys.call(shq(cfg.init) .. " restart >/dev/null 2>&1")
	local ep = find_ep(doc)
	for _ = 1, 6 do
		if ep and listening(ep.listen_port) then
			os.remove(bak)
			return true, nil, true
		end
		sys.call("sleep 1")
	end
	-- 新配置让服务起不来:回到旧配置再重启一次,隧道不能躺在地上
	sys.call("cp " .. shq(bak) .. " " .. shq(cfg.conf))
	sys.call("chmod 600 " .. shq(cfg.conf))
	os.remove(bak)
	sys.call(shq(cfg.init) .. " restart >/dev/null 2>&1")
	return false, "wg-home did not come back after the restart, rolled back"
end

-- 服务端地址所在网段里找第一个空闲主机地址(服务端自己也在已用集合里)
local function alloc_ip(ep)
	local addr = (ep.address or {})[1] or ""
	local ip, plen = addr:match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
	local base = ip and netm.ipv4_to_int(ip)
	plen = tonumber(plen)
	if not base or not plen or plen < 8 or plen > 30 then return nil end
	local size = 2 ^ (32 - plen)
	local net = base - (base % size)
	local used = {}
	used[base] = true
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

local function valid_pubkey(k)
	return type(k) == "string" and #k == 44
		and k:match("^[A-Za-z0-9%+%/%=]+$") ~= nil
end

-- 设备名净化:控制字符变空格,超长截断(add/rename 共用同一口径)
local function sanitise_name(name)
	name = trim((tostring(name or "")):gsub("[%c]", " "))
	if #name > 48 then name = name:sub(1, 48) end
	return name
end

local function valid_cidr4(v)
	local norm = netm.normalize_ip(v)
	if not norm or not norm:match("^%d+%.%d+%.%d+%.%d+/%d+$") then return nil end
	return norm
end

function M.get()
	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end
	local meta = load_meta()
	local peers = {}
	for _, p in ipairs(ep.peers or {}) do
		local first = (p.allowed_ips or {})[1] or ""
		peers[#peers + 1] = {
			name = (meta.peers[p.public_key] or {}).name or "",
			public_key = p.public_key,
			allowed_ips = p.allowed_ips or {},
			tunnel_ip = (first:gsub("/%d+$", "")),
		}
	end
	return ok({
		listen_port = ep.listen_port,
		addresses = ep.address or {},
		mtu = ep.mtu,
		server_public_key = meta.server_public_key,
		endpoint_host = cfg.endpoint_host,
		listening = listening(ep.listen_port),
		service_running = service_running(),
		enabled = service_enabled(),
		version = sb_version(),
		peers = peers,
	})
end

local function add_inner(name)
	name = sanitise_name(name)

	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end

	local out = sys.exec("sing-box generate wg-keypair 2>/dev/null") or ""
	local priv = out:match("PrivateKey:%s*([A-Za-z0-9%+%/%=]+)")
	local pub = out:match("PublicKey:%s*([A-Za-z0-9%+%/%=]+)")
	if not valid_pubkey(priv) or not valid_pubkey(pub) then
		return err("sing-box keypair generation failed")
	end

	local ip, subnet = alloc_ip(ep)
	if not ip then return err("no free address left in the tunnel subnet") end
	if name == "" then name = "device-" .. ip:match("(%d+)$") end

	ep.peers = ep.peers or {}
	ep.peers[#ep.peers + 1] = { public_key = pub, allowed_ips = { ip .. "/32" } }

	local applied, why = apply(doc)
	if not applied then return err(why) end

	local meta = load_meta()
	meta.peers[pub] = { name = name }
	jsonm.save(cfg.peers_file, meta)

	local conf = table.concat({
		"[Interface]",
		"PrivateKey = " .. priv,
		"Address = " .. ip .. "/32",
		"DNS = " .. cfg.lan_dns,
		"",
		"[Peer]",
		"PublicKey = " .. (meta.server_public_key or ""),
		"Endpoint = " .. cfg.endpoint_host .. ":" .. tostring(ep.listen_port or 443),
		"AllowedIPs = " .. cfg.lan_subnet .. ", " .. subnet,
		"PersistentKeepalive = 25",
		"",
	}, "\n")

	return ok({
		name = name,
		public_key = pub,
		private_key = priv,
		address = ip .. "/32",
		config = conf,
	})
end

function M.add(name)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = add_inner(name)
	jsonm.unlock(lk)
	return res
end

local function del_inner(pubkey)
	if not valid_pubkey(pubkey) then return err("bad public key") end
	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end

	local idx
	for i, p in ipairs(ep.peers or {}) do
		if p.public_key == pubkey then idx = i; break end
	end
	if not idx then return err("peer not found") end
	table.remove(ep.peers, idx)

	local applied, why = apply(doc)
	if not applied then return err(why) end

	local meta = load_meta()
	meta.peers[pubkey] = nil
	jsonm.save(cfg.peers_file, meta)

	return ok({ removed = pubkey })
end

function M.del(pubkey)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = del_inner(pubkey)
	jsonm.unlock(lk)
	return res
end

-- 服务状态快照:动作做完之后如实汇报,不拿"我下过命令"冒充"它真起来了"
local function svc_state(port)
	return {
		listening = listening(port),
		service_running = service_running(),
		enabled = service_enabled(),
	}
end

local SVC_ACTIONS = { start = true, stop = true, restart = true, enable = true, disable = true }

local function service_inner(action)
	action = trim(tostring(action or ""))
	if not SVC_ACTIONS[action] then
		return err("unknown service action: " .. action)
	end
	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end

	sys.call(shq(cfg.init) .. " " .. action .. " >/dev/null 2>&1")

	if action == "start" or action == "restart" then
		for _ = 1, 6 do
			if listening(ep.listen_port) then break end
			sys.call("sleep 1")
		end
	elseif action == "stop" then
		for _ = 1, 3 do
			if not listening(ep.listen_port) then break end
			sys.call("sleep 1")
		end
	end

	local st = svc_state(ep.listen_port)
	local res = ok(st)
	res.action = action
	if (action == "start" or action == "restart") and not st.listening then
		res.success = false
		res.error = "wg-home did not start listening on port " .. tostring(ep.listen_port)
	elseif action == "stop" and st.listening then
		res.success = false
		res.error = "wg-home is still listening after stop"
	end
	return res
end

function M.service(action)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = service_inner(action)
	jsonm.unlock(lk)
	return res
end

-- 基础配置:只改传了的字段。listen_port/address 传空串 = 没传;
-- mtu 例外 —— 空串或 0 是"清掉 mtu"这个明确意图。
local function set_inner(o)
	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end

	local changed = false
	if o.listen_port ~= nil and o.listen_port ~= "" then
		local n = tonumber(o.listen_port)
		if not n or n ~= math.floor(n) or n < 1 or n > 65535 then
			return err("listen_port must be an integer between 1 and 65535")
		end
		ep.listen_port = n
		changed = true
	end
	if o.address ~= nil and o.address ~= "" then
		local norm = valid_cidr4(o.address)
		if not norm then
			return err("address must be a single IPv4 CIDR, e.g. 10.66.0.1/24")
		end
		ep.address = { norm }
		changed = true
	end
	if o.mtu ~= nil then
		if o.mtu == "" or tonumber(o.mtu) == 0 then
			ep.mtu = nil
			changed = true
		else
			local n = tonumber(o.mtu)
			if not n or n ~= math.floor(n) or n < 576 or n > 9000 then
				return err("mtu must be an integer between 576 and 9000, or 0 to clear")
			end
			ep.mtu = n
			changed = true
		end
	end
	if not changed then return err("nothing to change: no fields provided") end

	local applied, why = apply(doc, true)
	if not applied then return err(why) end

	local res = ok(svc_state(ep.listen_port))
	res.listen_port = ep.listen_port
	res.addresses = ep.address or {}
	res.mtu = ep.mtu
	return res
end

function M.set(o)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = set_inner(o or {})
	jsonm.unlock(lk)
	return res
end

local function peerips_inner(pubkey, allowed)
	if not valid_pubkey(pubkey) then return err("bad public key") end

	local raw = {}
	if type(allowed) == "table" then
		for _, v in ipairs(allowed) do raw[#raw + 1] = v end
	elseif type(allowed) == "string" then
		for part in (allowed .. ","):gmatch("([^,]*),") do
			part = trim(part)
			if part ~= "" then raw[#raw + 1] = part end
		end
	else
		return err("allowed_ips must be a comma-separated list of IPv4 CIDRs")
	end
	if #raw == 0 then return err("allowed_ips must not be empty") end

	local norm, seen = {}, {}
	for _, v in ipairs(raw) do
		local n = valid_cidr4(v)
		if not n then return err("invalid IPv4 CIDR in allowed_ips: " .. tostring(v)) end
		if not seen[n] then
			seen[n] = true
			norm[#norm + 1] = n
		end
	end

	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end
	local peer
	for _, p in ipairs(ep.peers or {}) do
		if p.public_key == pubkey then peer = p; break end
	end
	if not peer then return err("peer not found") end
	peer.allowed_ips = norm

	local applied, why = apply(doc, true)
	if not applied then return err(why) end
	return ok({ public_key = pubkey, allowed_ips = norm })
end

function M.peerips(pubkey, allowed)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = peerips_inner(pubkey, allowed)
	jsonm.unlock(lk)
	return res
end

-- 改名只动名字文件,不碰端点配置、不重启;空名 = 清除名字
local function rename_inner(pubkey, name)
	if not valid_pubkey(pubkey) then return err("bad public key") end
	name = sanitise_name(name)

	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end
	local found = false
	for _, p in ipairs(ep.peers or {}) do
		if p.public_key == pubkey then found = true; break end
	end
	if not found then return err("peer not found") end

	local meta = load_meta()
	if name == "" then
		meta.peers[pubkey] = nil
	else
		meta.peers[pubkey] = { name = name }
	end
	if not jsonm.save(cfg.peers_file, meta) then
		return err("writing the names file failed")
	end
	return ok({ public_key = pubkey, name = name })
end

function M.rename(pubkey, name)
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = rename_inner(pubkey, name)
	jsonm.unlock(lk)
	return res
end

-- 换服务端密钥:所有已下发的客户端配置同时失效,所以新公钥必须在
-- 配置落盘成功之后才记进名字文件
local function keygen_inner()
	local doc = load_conf()
	if not doc then return err("wg-home config is missing or unreadable") end
	local ep = find_ep(doc)
	if not ep then return err("no wireguard endpoint in the wg-home config") end

	local out = sys.exec("sing-box generate wg-keypair 2>/dev/null") or ""
	local priv = out:match("PrivateKey:%s*([A-Za-z0-9%+%/%=]+)")
	local pub = out:match("PublicKey:%s*([A-Za-z0-9%+%/%=]+)")
	if not valid_pubkey(priv) or not valid_pubkey(pub) then
		return err("sing-box keypair generation failed")
	end

	ep.private_key = priv
	local applied, why = apply(doc, true)
	if not applied then return err(why) end

	local meta = load_meta()
	meta.server_public_key = pub
	if not jsonm.save(cfg.peers_file, meta) then
		return err("server key changed but recording the new public key failed")
	end
	return ok({ server_public_key = pub })
end

function M.keygen()
	local lk = jsonm.lock(cfg.peers_file, 5)
	if not lk then
		return err("another WireGuard change is in progress, try again")
	end
	local res = keygen_inner()
	jsonm.unlock(lk)
	return res
end

return M
