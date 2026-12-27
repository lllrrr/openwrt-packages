-- zora/tunnels.lua — Extensible multi-tunnel & ingress provider registry (Lua 5.1)
local M = { providers = {}, order = {} }
local S = { wg = nil, exec = nil, fs = nil, probes = nil, ing_cache = nil, mock_ingress = nil, snap_cache = nil, snap_cache_ts = 0 }
local ok_fs, nixio_fs = pcall(require, "nixio.fs"); if not ok_fs then nixio_fs = nil end
local ok_json, jsonc = pcall(require, "luci.jsonc"); if not ok_json then jsonc = nil end
local ok_net, netm = pcall(require, "zora.net"); if not ok_net then netm = nil end
local ok_u, util = pcall(require, "zora.util"); if not ok_u then util = nil end
local ts_cache = { ts = 0, data = nil }
local SNAP_CACHE_TTL = 5

local trim, exec_cmd, exists, any_exists, read_file, list_dir
local proc_running, uci_get, parse_json, mk, ipv4_to_int, cidr_match, endpoint_is_local
local probe_wireguard, probe_tailscale, probe_zerotier, probe_socks_http, probe_https_proxy

trim = function(s) return type(s) == "string" and (s:match("^%s*(.-)%s*$") or "") or "" end

ipv4_to_int = function(ip)
	if type(ip) ~= "string" then return nil end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	return ((a * 256 + b) * 256 + c) * 256 + d
end

cidr_match = function(ip, cidr)
	if netm and type(netm.cidr_match) == "function" then return netm.cidr_match(ip, cidr) end
	if type(ip) ~= "string" or type(cidr) ~= "string" then return false end
	local net, bits = cidr:match("^([%d%.]+)/(%d+)$")
	if not net then net, bits = cidr, 32 end
	bits = tonumber(bits)
	local a, b = ipv4_to_int(ip), ipv4_to_int(net)
	if not a or not b or not bits then return false end
	if bits <= 0 then return true end
	if bits > 32 then return false end
	local size = 2 ^ (32 - bits)
	return math.floor(a / size) == math.floor(b / size)
end

endpoint_is_local = function(ep)
	if type(ep) ~= "string" or ep == "" then return false end
	local host = ep:match("^%[([^%]]+)%]")
	if not host then
		host = ep:match("^(%d+%.%d+%.%d+%.%d+):%d+$") or ep:match("^(%d+%.%d+%.%d+%.%d+)$") or ep
	end
	local a, b, c, d = host:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if a then
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if a > 255 or b > 255 or c > 255 or d > 255 then return false end
		return a == 10 or a == 127
			or (a == 192 and b == 168)
			or (a == 172 and b >= 16 and b <= 31)
			or (a == 100 and b >= 64 and b <= 127)
			or (a == 169 and b == 254)
	end
	local low = host:lower():gsub("%%.*$", "")
	if low:find(":", 1, true) then
		return low == "::1" or low:match("^fe[89ab]") ~= nil or low:match("^f[cd]") ~= nil
	end
	return false
end

exec_cmd = function(cmd)
	if type(S.exec) == "function" then local o = S.exec(cmd); return type(o) == "string" and o or "" end
	local p = io.popen(cmd .. " 2>/dev/null", "r")
	if not p then return "" end
	local o = p:read("*a") or ""; p:close(); return o
end

exists = function(path)
	if not path or path == "" then return false end
	if S.probes and type(S.probes.exists) == "function" then return S.probes.exists(path) == true end
	if S.fs then
		if type(S.fs.access) == "function" then return S.fs.access(path) and true or false end
		if type(S.fs.stat) == "function" then return S.fs.stat(path) ~= nil end
		return false
	end
	if nixio_fs then return nixio_fs.access(path) and true or false end
	local f = io.open(path, "r"); if f then f:close(); return true end
	return false
end

any_exists = function(paths)
	for i = 1, #paths do if exists(paths[i]) then return true end end
	return false
end

read_file = function(path)
	if not path or path == "" then return nil end
	if S.fs then return type(S.fs.readfile) == "function" and S.fs.readfile(path) or nil end
	if nixio_fs then return nixio_fs.readfile(path) end
	local f = io.open(path, "r"); if not f then return nil end
	local d = f:read("*a"); f:close(); return d
end

list_dir = function(path)
	local out = {}
	local it = (S.fs and type(S.fs.dir) == "function" and S.fs.dir(path)) or (not S.fs and nixio_fs and nixio_fs.dir(path))
	if type(it) == "function" then for n in it do out[#out + 1] = n end
	elseif type(it) == "table" then for i = 1, #it do out[#out + 1] = it[i] end end
	return out
end

proc_running = function(name)
	if S.probes and type(S.probes.proc_running) == "function" then return S.probes.proc_running(name) == true end
	if type(S.exec) ~= "function" and util and type(util.proc_find) == "function" then
		local ok_p, pids = pcall(util.proc_find, function(_, cmd, comm)
			if comm == name then return true end
			if type(cmd) ~= "string" or cmd == "" then return false end
			local a0 = cmd:match("^([^%z%s]+)") or ""
			return (a0:match("([^/]+)$") or a0) == name
		end)
		if ok_p and type(pids) == "table" then return #pids > 0 end
	end
	return exec_cmd("pidof " .. name):match("%d+") ~= nil
end

uci_get = function(key)
	if S.probes and type(S.probes.uci_get) == "function" then return trim(S.probes.uci_get(key) or "") end
	if type(S.exec) ~= "function" and util and type(util.uci_get_path) == "function" then
		local ok_g, v, uerr = pcall(util.uci_get_path, key)
		if ok_g and uerr ~= "no_uci" then return trim(v or "") end
	end
	return trim(exec_cmd("uci -q get " .. key))
end

parse_json = function(raw)
	if type(raw) ~= "string" or raw == "" or not jsonc then return nil end
	local ok, t = pcall(jsonc.parse, raw)
	return (ok and type(t) == "table") and t or nil
end

mk = function(id, kind, label, managed, e)
	e = e or {}
	return {
		id = id, kind = kind, label = label,
		installed = e.installed == true, running = e.running == true, managed = managed == true,
		engine = e.engine or "", interface = e.interface or "", listen = e.listen or "",
		peer_count = tonumber(e.peer_count) or 0, online_peers = tonumber(e.online_peers) or 0,
		ips = type(e.ips) == "table" and e.ips or {}, detail = e.detail or "",
	}
end

probe_wireguard = function()
	local d = S.wg and type(S.wg.get) == "function" and S.wg.get() or nil
	local port = d and d.listen_port and tostring(d.listen_port) or ""
	return mk("wireguard", "vpn", "WireGuard", true, {
		installed = d and d.success == true, running = d and d.service_running == true,
		engine = d and d.engine or "", interface = (d and d.interface and d.interface ~= "") and d.interface or "wg0",
		listen = port ~= "" and ("UDP :" .. port) or "",
		peer_count = (d and type(d.peers) == "table") and #d.peers or 0,
		online_peers = d and d.online_peers or 0, ips = d and d.addresses or {}, detail = d and d.version or "",
	})
end

probe_tailscale = function()
	local inst = any_exists({ "/usr/sbin/tailscaled", "/usr/bin/tailscaled", "/usr/bin/tailscale", "/etc/init.d/tailscale" })
	local run = exists("/sys/class/net/tailscale0") or (inst and proc_running("tailscaled"))
	local ips, peers, online, detail = {}, 0, 0, ""
	if run then
		inst = true
		for line in exec_cmd("ip -o -4 addr show dev tailscale0"):gmatch("[^\r\n]+") do
			local ip = line:match("inet%s+([%d%.]+)"); if ip then ips[#ips + 1] = ip end
		end
		if any_exists({ "/usr/bin/tailscale", "/usr/sbin/tailscale" }) then
			local now, st = os.time(), nil
			if now - ts_cache.ts < 10 and ts_cache.data then st = ts_cache.data
			else st = parse_json(exec_cmd("tailscale status --json")); if st then ts_cache = { ts = now, data = st } end end
			if st then
				for _, p in pairs(type(st.Peer) == "table" and st.Peer or {}) do
					peers = peers + 1; if type(p) == "table" and p.Online == true then online = online + 1 end
				end
				if type(st.Self) == "table" then
					detail = type(st.Self.DNSName) == "string" and st.Self.DNSName:gsub("%.$", "") or ""
					if #ips == 0 and type(st.Self.TailscaleIPs) == "table" then
						for i = 1, #st.Self.TailscaleIPs do
							local v = st.Self.TailscaleIPs[i]
							if type(v) == "string" and v:match("^%d+%.%d+%.%d+%.%d+$") then ips[#ips + 1] = v end
						end
					end
				end
				if detail == "" and type(st.CurrentTailnet) == "table" then detail = st.CurrentTailnet.Name or "" end
			end
		end
	end
	return mk("tailscale", "mesh", "Tailscale", false, {
		installed = inst, running = run, engine = inst and "tailscaled" or "",
		interface = run and "tailscale0" or "", peer_count = peers, online_peers = online, ips = ips, detail = detail,
	})
end

probe_zerotier = function()
	local inst = any_exists({ "/usr/bin/zerotier-one", "/usr/sbin/zerotier-one", "/etc/init.d/zerotier" })
	local ifaces, seen, ips, entries = {}, {}, {}, list_dir("/sys/class/net")
	for i = 1, #entries do if entries[i]:match("^zt") then seen[entries[i]] = true; ifaces[#ifaces + 1] = entries[i] end end
	local run = (#ifaces > 0) or (inst and proc_running("zerotier-one"))
	if run then
		inst = true
		for line in exec_cmd("ip -o -4 addr show"):gmatch("[^\r\n]+") do
			local ifn, ip = line:match("^%d+:%s+(zt[^%s:@]+)%s+inet%s+([%d%.]+)")
			if ifn and ip then
				if not seen[ifn] then seen[ifn] = true; ifaces[#ifaces + 1] = ifn end
				ips[#ips + 1] = ip
			end
		end
	end
	return mk("zerotier", "mesh", "ZeroTier", false, {
		installed = inst, running = run, engine = inst and "zerotier-one" or "",
		interface = table.concat(ifaces, ","), ips = ips,
		detail = #ifaces > 0 and (tostring(#ifaces) .. (#ifaces == 1 and " network" or " networks")) or "",
	})
end

probe_socks_http = function()
	local e = {}
	if any_exists({ "/usr/bin/microsocks", "/usr/sbin/microsocks", "/etc/init.d/microsocks", "/etc/config/microsocks" }) then
		local run, port = proc_running("microsocks"), uci_get("microsocks.@microsocks[0].port")
		if port == "" then port = (read_file("/etc/config/microsocks") or ""):match("option%s+port%s+['\"]?(%d+)") or "" end
		e = { installed = true, running = run, engine = "microsocks",
			listen = port ~= "" and (":" .. port) or (run and ":1080" or ""), detail = run and "SOCKS5" or "" }
	elseif exists("/etc/sing-box/config.json") then
		local raw, port, proto = read_file("/etc/sing-box/config.json") or "", "", ""
		local sb = parse_json(raw)
		if sb and type(sb.inbounds) == "table" then
			for i = 1, #sb.inbounds do
				local ib = sb.inbounds[i]
				if type(ib) == "table" and (ib.type == "socks" or ib.type == "http" or ib.type == "mixed") then
					proto, port = ib.type, ib.listen_port and tostring(ib.listen_port) or ""; break
				end
			end
		else
			for _, t in ipairs({ "mixed", "socks", "http" }) do
				local b = raw:match('"type"%s*:%s*"' .. t .. '"[^}]*')
				if b then proto, port = t, b:match('"listen_port"%s*:%s*(%d+)') or ""; break end
			end
		end
		if proto ~= "" then
			e = { installed = true, running = proc_running("sing-box"), engine = "sing-box",
				listen = port ~= "" and (":" .. port) or "", detail = proto:upper() }
		end
	end
	if not e.installed and exists("/etc/honk/config.dae") then
		local raw = read_file("/etc/honk/config.dae") or ""
		for _, k in ipairs({ "mixed_port", "socks_port", "http_port" }) do
			local port = raw:match(k .. "%s*:%s*(%d+)")
			if port then
				e = { installed = true, running = proc_running("honk-core") or proc_running("honk"),
					engine = "honk", listen = ":" .. port, detail = k:gsub("_port$", ""):upper() }
				break
			end
		end
	end
	return mk("socks_http", "proxy_inbound", "SOCKS5 / HTTP", false, e)
end

probe_https_proxy = function()
	local e = {}
	local lucky_has = any_exists({ "/usr/bin/lucky", "/usr/sbin/lucky", "/etc/init.d/lucky", "/etc/config/lucky" })
	local lucky_run = proc_running("lucky")
	if lucky_has or lucky_run then
		local port = uci_get("lucky.@lucky[0].AdminWebPort")
		e = { installed = true, running = lucky_run, engine = "lucky",
			listen = port ~= "" and (":" .. port) or ":1443", detail = "Reverse Proxy" }
	else
		for _, it in ipairs({
			{ "nginx", { "/usr/sbin/nginx", "/usr/bin/nginx", "/etc/init.d/nginx" } },
			{ "haproxy", { "/usr/sbin/haproxy", "/usr/bin/haproxy", "/etc/init.d/haproxy" } },
		}) do
			if any_exists(it[2]) then
				local run = proc_running(it[1])
				e = { installed = true, running = run, engine = it[1], listen = run and ":443" or "", detail = "Reverse Proxy" }
				break
			end
		end
	end
	return mk("https_proxy", "proxy_inbound", "HTTPS / Reverse Proxy", false, e)
end

function M.invalidate_cache()
	S.snap_cache = nil
	S.snap_cache_ts = 0
	S.ing_cache = nil
end

function M.setup(opts)
	opts = opts or {}
	S = {
		wg = opts.wg, exec = opts.exec, fs = opts.fs, probes = opts.probes,
		ing_cache = nil,
		mock_ingress = opts.ingress_entries or opts.mock_ingress,
		snap_cache = nil, snap_cache_ts = 0,
	}
	ts_cache = { ts = 0, data = nil }
end

function M.ingress_entries(now)
	now = tonumber(now) or os.time()
	if S.mock_ingress ~= nil then
		if type(S.mock_ingress) == "function" then
			local r = S.mock_ingress(now)
			return type(r) == "table" and r or { subnets = {}, peers = {} }
		end
		if type(S.mock_ingress) == "table" then return S.mock_ingress end
	end
	if S.ing_cache and (now - S.ing_cache.ts) < 15 and now >= S.ing_cache.ts then
		return S.ing_cache.data
	end
	local subnets, peers, seen_sub = {}, {}, {}
	local function add_sub(ingress, tag, iface, cidr, self_ip)
		local k = ingress .. "|" .. cidr
		if seen_sub[k] then return end
		seen_sub[k] = true
		subnets[#subnets + 1] = {
			ingress = ingress, tag = tag, iface = iface or "",
			cidr = cidr, self_ip = self_ip or "",
		}
	end
	-- Single fast ip -o -4 addr show scan for active L3 tunnel interfaces
	for line in exec_cmd("ip -o -4 addr show"):gmatch("[^\r\n]+") do
		local dev, ip, mask = line:match("^%d+:%s+([^%s:@]+)[^%s]*%s+inet%s+(%d+%.%d+%.%d+%.%d+)/(%d+)")
		if not dev then
			dev, ip = line:match("^%d+:%s+([^%s:@]+)[^%s]*%s+inet%s+(%d+%.%d+%.%d+%.%d+)")
			mask = "32"
		end
		if dev and ip then
			if dev:match("^wg%d*$") then
				add_sub("wg", "WG", dev, ip .. "/" .. mask, ip)
			elseif dev:match("^tailscale%d*$") then
				add_sub("tailscale", "TS", dev, ip .. "/" .. mask, ip)
				-- tailscale0 typically has a /32 host address; cover CGNAT Tailnet peers
				if tonumber(mask) == 32 then add_sub("tailscale", "TS", dev, "100.64.0.0/10", ip) end
			elseif dev:match("^zt") then
				add_sub("zerotier", "ZT", dev, ip .. "/" .. mask, ip)
			end
		end
	end
	local function find_self_ip(ip, ingress)
		local fallback = ""
		for i = 1, #subnets do
			local sub = subnets[i]
			if type(sub) == "table" and type(sub.self_ip) == "string" and sub.self_ip ~= "" then
				if sub.cidr and cidr_match(ip, sub.cidr) then return sub.self_ip end
				if fallback == "" and sub.ingress == ingress then fallback = sub.self_ip end
			end
		end
		return fallback
	end
	-- Enrich WireGuard peer names & sing-box CIDR fallback
	if S.wg and type(S.wg.get) == "function" then
		local ok_w, wd = pcall(S.wg.get)
		if ok_w and type(wd) == "table" then
			local wg_if = (type(wd.interface) == "string" and wd.interface ~= "") and wd.interface or "wg0"
			if type(wd.addresses) == "table" then
				for i = 1, #wd.addresses do
					local addr = wd.addresses[i]
					if type(addr) == "string" then
						local aip, amask = addr:match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
						if aip and amask then add_sub("wg", "WG", wg_if, aip .. "/" .. amask, aip) end
					end
				end
			end
			if type(wd.peers) == "table" then
				for i = 1, #wd.peers do
					local p = wd.peers[i]
					if type(p) == "table" then
						local pname = (type(p.name) == "string" and trim(p.name)) or ""
						local local_ep = endpoint_is_local(p.endpoint)
						local function mk_peer(pip)
							return {
								ingress = "wg", tag = "WG", name = pname,
								online = (p.online == true), iface = wg_if,
								self_ip = find_self_ip(pip, "wg"),
								is_local_endpoint = local_ep,
							}
						end
						if type(p.tunnel_ip) == "string" and p.tunnel_ip:match("^%d+%.%d+%.%d+%.%d+$") then
							peers[p.tunnel_ip] = mk_peer(p.tunnel_ip)
						end
						if type(p.allowed_ips) == "table" then
							for j = 1, #p.allowed_ips do
								local a = p.allowed_ips[j]
								if type(a) == "string" then
									local aip = a:match("^(%d+%.%d+%.%d+%.%d+)/32$") or a:match("^(%d+%.%d+%.%d+%.%d+)$")
									if aip and not peers[aip] then peers[aip] = mk_peer(aip) end
								end
							end
						end
					end
				end
			end
		end
	end
	-- Enrich Tailscale peers from cached tailscale status --json (never blocks hot path)
	if type(ts_cache.data) == "table" and type(ts_cache.data.Peer) == "table" then
		for _, p in pairs(ts_cache.data.Peer) do
			if type(p) == "table" and type(p.TailscaleIPs) == "table" then
				local pname = ""
				if type(p.HostName) == "string" and trim(p.HostName) ~= "" then pname = trim(p.HostName)
				elseif type(p.DNSName) == "string" and trim(p.DNSName) ~= "" then pname = trim(p.DNSName):gsub("%.$", "") end
				for j = 1, #p.TailscaleIPs do
					local tip = p.TailscaleIPs[j]
					if type(tip) == "string" and tip:match("^%d+%.%d+%.%d+%.%d+$") then
						peers[tip] = {
							ingress = "tailscale", tag = "TS", name = pname,
							online = (p.Online == true), iface = "tailscale0",
							self_ip = find_self_ip(tip, "tailscale"),
							is_local_endpoint = false,
						}
					end
				end
			end
		end
	end
	local data = { subnets = subnets, peers = peers }
	S.ing_cache = { ts = now, data = data }
	return data
end

function M.match_ingress(ip, now)
	if type(ip) ~= "string" or ip == "" then return nil end
	local entries = M.ingress_entries(now)
	if type(entries) ~= "table" then return nil end
	local subs = entries.subnets
	local p = type(entries.peers) == "table" and entries.peers[ip] or nil
	if type(p) == "table" then
		if type(p.self_ip) == "string" and p.self_ip ~= "" then
			if type(p.is_local_endpoint) == "boolean" then return p end
			return {
				ingress = p.ingress or "", tag = p.tag or "", name = p.name or "",
				online = p.online == true, iface = p.iface or "", self_ip = p.self_ip,
				is_local_endpoint = (p.is_local_endpoint == true),
			}
		end
		local self_ip = ""
		if type(subs) == "table" then
			for i = 1, #subs do
				local sub = subs[i]
				if type(sub) == "table" and type(sub.self_ip) == "string" and sub.self_ip ~= "" then
					if sub.cidr and cidr_match(ip, sub.cidr) then self_ip = sub.self_ip; break end
					if self_ip == "" and p.ingress and sub.ingress == p.ingress then self_ip = sub.self_ip end
				end
			end
		end
		if p.self_ip == self_ip and type(p.is_local_endpoint) == "boolean" then return p end
		return {
			ingress = p.ingress or "", tag = p.tag or "", name = p.name or "",
			online = p.online == true, iface = p.iface or "", self_ip = self_ip,
			is_local_endpoint = (p.is_local_endpoint == true),
		}
	end
	if type(subs) == "table" then
		for i = 1, #subs do
			local sub = subs[i]
			if type(sub) == "table" and sub.cidr and ip ~= sub.self_ip and cidr_match(ip, sub.cidr) then
				return {
					ingress = sub.ingress or "", tag = sub.tag or "", name = "",
					online = false, iface = sub.iface or "", self_ip = sub.self_ip or "",
					is_local_endpoint = false,
				}
			end
		end
	end
	return nil
end

function M.register(id, fn)
	if type(id) ~= "string" or id == "" or type(fn) ~= "function" then return false end
	if not M.providers[id] then M.order[#M.order + 1] = id end
	M.providers[id] = fn
	M.invalidate_cache()
	return true
end

function M.snapshot(force)
	local daemon = rawget(_G, "ZORA_DAEMON") == true
	if force == true then M.invalidate_cache() end
	local now = daemon and os.time() or nil
	if daemon and not force and S.snap_cache ~= nil and S.snap_cache_ts
		and now >= S.snap_cache_ts and (now - S.snap_cache_ts) < SNAP_CACHE_TTL then
		return S.snap_cache
	end
	local list, installed, active = {}, 0, 0
	for i = 1, #M.order do
		local id = M.order[i]
		local fn = (S.probes and type(S.probes[id]) == "function") and S.probes[id] or M.providers[id]
		local ok, res = pcall(fn)
		local p = (ok and type(res) == "table") and res or mk(id, "unknown", id, false)
		p.id, p.installed, p.running = p.id or id, p.installed == true, p.running == true
		if p.installed then installed = installed + 1 end
		if p.running then active = active + 1 end
		list[#list + 1] = p
	end
	local snap = { success = true, running = true, providers = list, summary = { installed = installed, active = active } }
	if daemon then
		S.snap_cache = snap
		S.snap_cache_ts = os.time()
	end
	return snap
end

function M.active_ids()
	local snap, ids = M.snapshot(), {}
	for i = 1, #snap.providers do
		local p = snap.providers[i]
		if p.installed or p.running then ids[#ids + 1] = p.id end
	end
	return ids
end

M.register("wireguard", probe_wireguard)
M.register("tailscale", probe_tailscale)
M.register("zerotier", probe_zerotier)
M.register("socks_http", probe_socks_http)
M.register("https_proxy", probe_https_proxy)
return M
