-- zora/net.lua — 地址、邻居表、租约的纯解析与 Multi-LAN 拓扑发现
--
-- 拓扑发现仅缓存到 /tmp/zora-lan.json (tmpfs, 60s TTL, v=2),不写入持久状态;
-- 其余解析函数无副作用,支持单/多 VLAN 及非 /24 子网。

local sys = require "luci.sys"
local ok_jc, jsonc = pcall(require, "luci.jsonc")
if not ok_jc then jsonc = nil end
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end
local ok_j, jsonm = pcall(require, "zora.json")
if not ok_j then jsonm = nil end
local ok_uci, uci_mod = pcall(require, "uci")
if not ok_uci then uci_mod = nil end

local M = {}

local LAN_CACHE_TTL = 60
local LAN_SCHEMA_V = 2

local cfg = {
	lease_file = "/tmp/dhcp.leases",
	neigh_cmd = nil,
	lan_prefix_fn = nil,
	lan_topology = nil,
	lan_cache = "/tmp/zora-lan.json",
	exec = nil,
	call = nil,
	uci_get = nil,
	default_wan_dev = nil,
}
local _topo_cache = nil

-- Forward declarations (Lua 5.1 requires local functions declared before use)
local trim, shq, run_exec, run_call, uci_read, netmask_to_plen
local iface_cidrs, detect_wan_dev, discover_lan_networks, discover_lan_topology
local read_cache_file, write_cache_file, parse_neigh_lines, sweep_window

trim = function(s)
	if util and util.trim then return util.trim(s) end
	return (tostring(s or ""):match("^%s*(.-)%s*$"))
end

shq = function(s)
	if util and util.shq then return util.shq(s) end
	return "'" .. tostring(s or ""):gsub("'", "'\\''") .. "'"
end

run_exec = function(cmd)
	if cfg.exec then return cfg.exec(cmd) or "" end
	return sys.exec(cmd) or ""
end

run_call = function(cmd, timeout)
	if cfg.call then return cfg.call(cmd, timeout) end
	return sys.call(cmd, timeout)
end

uci_read = function(path)
	if type(path) ~= "string" or path == "" then return nil end
	if cfg.uci_get then
		local v = cfg.uci_get(path)
		local s = trim(v)
		return (s ~= "") and s or nil
	end
	if cfg.exec then
		local s = trim(cfg.exec("uci -q get " .. shq(path) .. " 2>/dev/null"))
		return (s ~= "") and s or nil
	end
	if util and util.uci_get_path then
		local v = util.uci_get_path(path, run_exec)
		local s = trim(v)
		return (s ~= "") and s or nil
	end
	local s = trim(run_exec("uci -q get " .. shq(path) .. " 2>/dev/null"))
	return (s ~= "") and s or nil
end

netmask_to_plen = function(mask)
	if util and util.netmask_to_plen then
		return util.netmask_to_plen(mask)
	end
	if type(mask) == "number" then
		if mask >= 0 and mask <= 32 and math.floor(mask) == mask then return mask end
		return nil
	end
	if type(mask) ~= "string" then return nil end
	local s = trim(mask)
	if s == "" then return nil end
	if s:match("^%d+$") then
		local n = tonumber(s)
		return (n and n >= 0 and n <= 32) and n or nil
	end
	local val = M.ipv4_to_int(s)
	if not val then return nil end
	local rem = 4294967296 - val
	if rem < 1 then return nil end
	local zeros = 0
	while rem > 1 do
		if rem % 2 ~= 0 then return nil end
		rem = rem / 2
		zeros = zeros + 1
	end
	return 32 - zeros
end

function M.setup(opts)
	if type(opts) ~= "table" then return end
	if opts.reset == true then
		cfg.lease_file = "/tmp/dhcp.leases"
		cfg.neigh_cmd = nil
		cfg.lan_prefix_fn = nil
		cfg.lan_topology = nil
		cfg.lan_cache = "/tmp/zora-lan.json"
		cfg.exec = nil
		cfg.call = nil
		cfg.uci_get = nil
		cfg.default_wan_dev = nil
		_topo_cache = nil
	end
	if opts.lease_file ~= nil then
		cfg.lease_file = (type(opts.lease_file) == "string" and opts.lease_file ~= "") and opts.lease_file or cfg.lease_file
	end
	if opts.neigh_cmd ~= nil then
		cfg.neigh_cmd = (type(opts.neigh_cmd) == "string" and opts.neigh_cmd ~= "") and opts.neigh_cmd or nil
	end
	if opts.lan_prefix ~= nil then
		cfg.lan_prefix_fn = (type(opts.lan_prefix) == "function") and opts.lan_prefix or nil
	end
	local topo_changed = false
	if opts.lan_topology ~= nil then
		cfg.lan_topology = (opts.lan_topology ~= false) and opts.lan_topology or nil
		topo_changed = true
	end
	if opts.lan_cache ~= nil then
		cfg.lan_cache = (type(opts.lan_cache) == "string" and opts.lan_cache ~= "") and opts.lan_cache or false
		topo_changed = true
	end
	if opts.exec ~= nil then
		cfg.exec = (type(opts.exec) == "function") and opts.exec or nil
		topo_changed = true
	end
	if opts.call ~= nil then
		cfg.call = (type(opts.call) == "function") and opts.call or nil
	end
	if opts.uci_get ~= nil then
		cfg.uci_get = (type(opts.uci_get) == "function") and opts.uci_get or nil
		topo_changed = true
	end
	if opts.default_wan_dev ~= nil then
		cfg.default_wan_dev = (type(opts.default_wan_dev) == "string" and opts.default_wan_dev ~= "") and opts.default_wan_dev or nil
		topo_changed = true
	end
	if topo_changed then
		_topo_cache = nil
	end
end

function M.normalize_mac(mac)
	if type(mac) ~= "string" then return nil end
	mac = mac:lower():gsub("[^0-9a-f]", "")
	if #mac ~= 12 then return nil end
	return mac:sub(1, 2) .. ":" .. mac:sub(3, 4) .. ":" .. mac:sub(5, 6) .. ":" ..
	       mac:sub(7, 8) .. ":" .. mac:sub(9, 10) .. ":" .. mac:sub(11, 12)
end

-- 只接受结构合法的 IPv6:至多一个 "::",每段 1-4 位十六进制,组数合法。
-- 必须在这里判死:一条 nft 拒收的地址会让整个 ruleset 重载失败。
local function valid_v6(x)
	if type(x) ~= "string" or x == "" then return false end
	if not x:find(":", 1, true) then return false end
	if x:find(":::", 1, true) then return false end
	if x:match("^:[^:]") or x:match("[^:]:$") then return false end
	local dc, pos = 0, 1
	while true do
		local i = x:find("::", pos, true)
		if not i then break end
		dc = dc + 1
		if dc > 1 then return false end
		pos = i + 2
	end
	local groups = 0
	for g in (x .. ":"):gmatch("([^:]*):") do
		if g ~= "" then
			if #g < 1 or #g > 4 or not g:match("^[0-9a-fA-F]+$") then return false end
			groups = groups + 1
		end
	end
	if dc == 0 then return groups == 8 end
	return groups <= 7
end

-- "1.2.3.4" / "1.2.3.0/24" / IPv6 -> 规范化形式,非法返回 nil
function M.normalize_ip(v)
	if type(v) ~= "string" then return nil end
	v = v:gsub("^%s+", ""):gsub("%s+$", "")
	if v == "" or #v > 43 then return nil end
	local a, b, c, d, plen = v:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)/(%d+)$")
	if a then
		a, b, c, d, plen = tonumber(a), tonumber(b), tonumber(c), tonumber(d), tonumber(plen)
		if not (a and b and c and d and plen) then return nil end
		if a > 255 or b > 255 or c > 255 or d > 255 or plen > 32 then return nil end
		return string.format("%d.%d.%d.%d/%d", a, b, c, d, plen)
	end
	a, b, c, d = v:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if a then
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if not (a and b and c and d) then return nil end
		if a > 255 or b > 255 or c > 255 or d > 255 then return nil end
		return string.format("%d.%d.%d.%d", a, b, c, d)
	end
	local v6, plen6 = v:match("^([0-9a-fA-F:]+)/(%d+)$")
	if v6 then
		plen6 = tonumber(plen6)
		if plen6 and plen6 <= 128 and valid_v6(v6) then
			return v6:lower() .. "/" .. plen6
		end
		return nil
	end
	if valid_v6(v) then return v:lower() end
	return nil
end

-- 本地管理地址(容器、虚拟机和手机的随机 MAC)没有厂商条目
function M.is_local_mac(mac)
	if type(mac) ~= "string" then return false end
	local b = tonumber(mac:sub(1, 2), 16)
	return b ~= nil and (b % 4) >= 2
end

function M.ipv4_to_int(ip)
	if type(ip) ~= "string" then return nil end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	return ((a * 256 + b) * 256 + c) * 256 + d
end

function M.int_to_ipv4(n)
	if type(n) ~= "number" then return nil end
	local a = math.floor(n / 16777216)
	local b = math.floor((n - a * 16777216) / 65536)
	local c = math.floor((n - a * 16777216 - b * 65536) / 256)
	local d = n - a * 16777216 - b * 65536 - c * 256
	return a .. "." .. b .. "." .. c .. "." .. d
end

-- 用除法代替位运算:Lua 5.1 没有位运算符,bit 库在部分固件上缺失
function M.cidr_match(ip, cidr)
	if type(ip) ~= "string" or type(cidr) ~= "string" then return false end
	local net, bits = cidr:match("^([%d%.]+)/(%d+)$")
	if not net then net, bits = cidr, 32 end
	bits = tonumber(bits)
	local a, b = M.ipv4_to_int(ip), M.ipv4_to_int(net)
	if not a or not b or not bits then return false end
	if bits <= 0 then return true end
	if bits > 32 then return false end
	local size = 2 ^ (32 - bits)
	return math.floor(a / size) == math.floor(b / size)
end

function M.is_private_ip(ip)
	return M.cidr_match(ip, "10.0.0.0/8") or M.cidr_match(ip, "172.16.0.0/12")
		or M.cidr_match(ip, "192.168.0.0/16") or M.cidr_match(ip, "127.0.0.0/8")
		or M.cidr_match(ip, "169.254.0.0/16")
end

-- ---------- Multi-LAN / Multi-VLAN / Non-/24 Topology Discovery ----------

function M.is_excluded_lan_dev(dev, wan_dev)
	if type(dev) ~= "string" then return true end
	local d = trim(dev)
	if d == "" then return true end
	if type(wan_dev) == "string" and wan_dev ~= "" and d == wan_dev then
		return true
	end
	local dl = d:lower()
	if dl == "lo" then return true end
	if dl:match("^wan") or dl:match("^pppoe%-") or dl:match("^pptp%-") or dl:match("^l2tp%-")
		or dl:match("^wg") or dl:match("^tailscale") or dl:match("^zt")
		or dl:match("^tun") or dl:match("^tap") or dl:match("^docker") or dl:match("^veth")
		or dl:match("^dae") or dl:match("^honk") or dl:match("^utun") or dl:match("^ifb") then
		return true
	end
	local hex = dl:match("^br%-([0-9a-f]+)$")
	if hex and #hex == 12 then return true end
	return false
end

function M.build_lan_topology(subnets_list, opts)
	opts = (type(opts) == "table") and opts or {}
	local ts = tonumber(opts.ts or opts.now) or os.time()
	local wan_dev = opts.wan_dev
	local skip_exclude = opts.skip_exclude == true
	local devs, dev_set = {}, {}
	local router_ips = {}
	local subnets, seen_sub = {}, {}

	if type(subnets_list) == "table" then
		for i = 1, #subnets_list do
			local it = subnets_list[i]
			if type(it) == "table" then
				local dev = trim(it.dev)
				if dev ~= "" and (skip_exclude or not M.is_excluded_lan_dev(dev, wan_dev)) then
					local raw_ip = trim(it.ip)
					local ip_s, inline_p = raw_ip:match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
					if not ip_s then ip_s = raw_ip end
					local plen = netmask_to_plen(it.plen)
					if plen == nil and inline_p then plen = netmask_to_plen(inline_p) end
					if plen == nil then plen = netmask_to_plen(it.mask) end
					if plen == nil then plen = netmask_to_plen(it.netmask) end
					local ip_int = M.ipv4_to_int(ip_s)
					if ip_int and plen and plen >= 1 and plen <= 32 then
						local size = 2 ^ (32 - plen)
						local base_int = math.floor(ip_int / size) * size
						local base_ip = M.int_to_ipv4(base_int)
						local cidr = base_ip .. "/" .. tostring(plen)
						if not dev_set[dev] then
							dev_set[dev] = true
							devs[#devs + 1] = dev
						end
						router_ips[ip_s] = true
						local key = dev .. "|" .. cidr
						if not seen_sub[key] then
							seen_sub[key] = true
							subnets[#subnets + 1] = {
								dev = dev,
								ip = ip_s,
								plen = plen,
								cidr = cidr,
								net_int = base_int,
								mask_size = size,
							}
						end
					end
				end
			end
		end
	end

	local primary_dev = devs[1]
	local primary_ip = subnets[1] and subnets[1].ip or nil
	local primary_prefix = primary_ip and primary_ip:match("^(%d+%.%d+%.%d+%.)") or nil

	return {
		v = LAN_SCHEMA_V,
		ts = ts,
		devs = devs,
		dev_set = dev_set,
		router_ips = router_ips,
		primary_dev = primary_dev,
		primary_ip = primary_ip,
		primary_prefix = primary_prefix,
		subnets = subnets,
	}
end

iface_cidrs = function(dev)
	if type(dev) ~= "string" or dev == "" then return {} end
	if util and type(util.iface_ipv4_cidrs) == "function" then
		return util.iface_ipv4_cidrs(dev, cfg.exec)
	end
	local out = {}
	local raw = run_exec("ip -o -4 addr show dev " .. shq(dev) .. " 2>/dev/null")
	for line in tostring(raw):gmatch("[^\r\n]+") do
		local ip, plen_s = line:match("inet%s+(%d+%.%d+%.%d+%.%d+)/(%d+)")
		local plen = plen_s and netmask_to_plen(plen_s) or nil
		if ip and plen and M.ipv4_to_int(ip) then
			local size = 2 ^ (32 - plen)
			local base = math.floor(M.ipv4_to_int(ip) / size) * size
			out[#out + 1] = { ip = ip, plen = plen, cidr = M.int_to_ipv4(base) .. "/" .. tostring(plen) }
		end
	end
	return out
end

detect_wan_dev = function()
	if type(cfg.default_wan_dev) == "string" and cfg.default_wan_dev ~= "" then
		return cfg.default_wan_dev
	end
	local w = uci_read("network.wan.device") or uci_read("network.wan.ifname")
	if w then
		local tok = w:match("%S+")
		if tok and tok ~= "" then return tok end
	end
	return nil
end

discover_lan_networks = function()
	local nets, seen = {}, {}
	local function add_net(name)
		local n = trim(name)
		if n ~= "" and not seen[n] then
			seen[n] = true
			nets[#nets + 1] = n
		end
	end

	-- 1. Zero-fork libuci-lua path when running without mock exec/uci_get
	if not cfg.exec and not cfg.uci_get and uci_mod and type(uci_mod.cursor) == "function" then
		local ok_c, cur = pcall(uci_mod.cursor)
		if ok_c and cur then
			pcall(function()
				cur:foreach("firewall", "zone", function(s)
					if type(s) == "table" and s.name == "lan" then
						local net = s.network
						if type(net) == "table" then
							for i = 1, #net do add_net(net[i]) end
						elseif type(net) == "string" then
							for tok in net:gmatch("%S+") do add_net(tok) end
						end
					end
				end)
			end)
		end
	end

	-- 2. CLI fallback (`uci -q show firewall`) when libuci unavailable or exec mocked
	if #nets == 0 then
		local out = run_exec("uci -q show firewall 2>/dev/null")
		if out ~= "" then
			local zones, order = {}, {}
			for line in out:gmatch("[^\r\n]+") do
				local sec, key, val = line:match("^firewall%.([^%.]+)%.([%w_]+)=(.*)$")
				if sec and key then
					if not zones[sec] then
						zones[sec] = {}
						order[#order + 1] = sec
					end
					zones[sec][key] = val
				end
			end
			for i = 1, #order do
				local z = zones[order[i]]
				local zname = trim((z.name or ""):gsub("^'(.*)'$", "%1"))
				if zname == "lan" and type(z.network) == "string" then
					for tok in z.network:gsub("'", " "):gmatch("%S+") do
						add_net(tok)
					end
				end
			end
		end
	end

	-- 3. Injected uci_get hook fallback (scan @zone[0..7])
	if #nets == 0 and cfg.uci_get then
		for idx = 0, 7 do
			local zname = uci_read("firewall.@zone[" .. idx .. "].name")
			if zname == "lan" then
				local znet = uci_read("firewall.@zone[" .. idx .. "].network")
				if znet then
					for tok in znet:gsub("'", " "):gmatch("%S+") do
						add_net(tok)
					end
				end
			end
		end
	end

	-- Ensure "lan" is first if present; fallback to {"lan"}
	if #nets == 0 then
		return { "lan" }
	end
	for i = 2, #nets do
		if nets[i] == "lan" then
			table.remove(nets, i)
			table.insert(nets, 1, "lan")
			break
		end
	end
	return nets
end

discover_lan_topology = function(now)
	local wan_dev = detect_wan_dev()
	local nets = discover_lan_networks()
	local raw_subnets = {}

	for i = 1, #nets do
		local net_name = nets[i]
		local found_for_net = false
		local ubus_excluded = false

		-- Primary: ubus network.interface.<net> status (zero-fork via libubus when unmocked)
		local st = nil
		if not cfg.exec and util and type(util.ubus_call) == "function" then
			local res, uerr = util.ubus_call("network.interface." .. net_name, "status", {})
			if type(res) == "table" then
				st = res
			elseif uerr == "no_ubus" and jsonc then
				local out = run_exec("ubus call " .. shq("network.interface." .. net_name) .. " status 2>/dev/null")
				if out ~= "" then st = jsonc.parse(out) end
			end
		elseif jsonc then
			local out = run_exec("ubus call " .. shq("network.interface." .. net_name) .. " status 2>/dev/null")
			if out ~= "" then st = jsonc.parse(out) end
		end
		if type(st) == "table" then
			local dev = (type(st.l3_device) == "string" and st.l3_device ~= "") and st.l3_device
				or ((type(st.device) == "string" and st.device ~= "") and st.device or nil)
			if dev then
				if M.is_excluded_lan_dev(dev, wan_dev) then
					ubus_excluded = true
				else
					if type(st["ipv4-address"]) == "table" then
						for j = 1, #st["ipv4-address"] do
							local a = st["ipv4-address"][j]
							if type(a) == "table" and type(a.address) == "string" then
								local plen = netmask_to_plen(a.mask)
								if plen and plen >= 1 and plen <= 32 then
									raw_subnets[#raw_subnets + 1] = { dev = dev, ip = a.address, plen = plen }
									found_for_net = true
								end
							end
						end
					end
					if not found_for_net then
						local cidrs = iface_cidrs(dev)
						for j = 1, #cidrs do
							raw_subnets[#raw_subnets + 1] = { dev = dev, ip = cidrs[j].ip, plen = cidrs[j].plen }
							found_for_net = true
						end
					end
				end
			end
		end

		-- Secondary: UCI network.<net> + iface_ipv4_cidrs(dev)
		if not found_for_net and not ubus_excluded then
			local dev_raw = uci_read("network." .. net_name .. ".device")
				or uci_read("network." .. net_name .. ".ifname")
			local dev = dev_raw and dev_raw:match("%S+") or nil
			if (not dev or dev == "") and net_name == "lan" then
				dev = "br-lan"
			end
			if dev and not M.is_excluded_lan_dev(dev, wan_dev) then
				local ipaddr = uci_read("network." .. net_name .. ".ipaddr")
				local nmask = uci_read("network." .. net_name .. ".netmask")
				local mask_plen = nmask and netmask_to_plen(nmask) or nil
				local bare_ips = {}
				if ipaddr then
					for tok in ipaddr:gmatch("%S+") do
						local ip_s, p_s = tok:match("^(%d+%.%d+%.%d+%.%d+)/(%d+)$")
						if ip_s and p_s then
							local plen = netmask_to_plen(p_s)
							if plen and plen >= 1 and plen <= 32 then
								raw_subnets[#raw_subnets + 1] = { dev = dev, ip = ip_s, plen = plen }
								found_for_net = true
							end
						elseif M.ipv4_to_int(tok) then
							if mask_plen and mask_plen >= 1 and mask_plen <= 32 then
								raw_subnets[#raw_subnets + 1] = { dev = dev, ip = tok, plen = mask_plen }
								found_for_net = true
							else
								bare_ips[#bare_ips + 1] = tok
							end
						end
					end
				end
				local cidrs = iface_cidrs(dev)
				for j = 1, #cidrs do
					raw_subnets[#raw_subnets + 1] = { dev = dev, ip = cidrs[j].ip, plen = cidrs[j].plen }
					found_for_net = true
				end
				if not found_for_net and #bare_ips > 0 then
					for j = 1, #bare_ips do
						raw_subnets[#raw_subnets + 1] = { dev = dev, ip = bare_ips[j], plen = 24 }
						found_for_net = true
					end
				end
			end
		end
	end

	-- Final fallback: br-lan via iface_ipv4_cidrs or `ip -4 addr show dev br-lan`
	if #raw_subnets == 0 and not M.is_excluded_lan_dev("br-lan", wan_dev) then
		local cidrs = iface_cidrs("br-lan")
		for j = 1, #cidrs do
			raw_subnets[#raw_subnets + 1] = { dev = "br-lan", ip = cidrs[j].ip, plen = cidrs[j].plen }
		end
		if #raw_subnets == 0 then
			local out = run_exec("ip -4 addr show dev br-lan 2>/dev/null")
			for line in tostring(out):gmatch("[^\r\n]+") do
				local ip, plen_s = line:match("inet%s+(%d+%.%d+%.%d+%.%d+)/(%d+)")
				local plen = plen_s and netmask_to_plen(plen_s) or nil
				if ip and plen and plen >= 1 and plen <= 32 then
					raw_subnets[#raw_subnets + 1] = { dev = "br-lan", ip = ip, plen = plen }
				end
			end
		end
	end

	return M.build_lan_topology(raw_subnets, { ts = now, wan_dev = wan_dev })
end

read_cache_file = function(path)
	if not jsonc or type(path) ~= "string" or path == "" then return nil end
	local f = io.open(path, "r")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	local p = jsonc.parse(raw)
	return (type(p) == "table") and p or nil
end

write_cache_file = function(path, topo)
	if type(path) ~= "string" or path == "" or type(topo) ~= "table" then return end
	if jsonm and type(jsonm.save) == "function" then
		pcall(jsonm.save, path, topo)
		return
	end
	if not jsonc then return end
	pcall(function()
		local raw = jsonc.stringify(topo)
		if not raw then return end
		local tmp = path .. ".tmp"
		local f = io.open(tmp, "w")
		if not f then return end
		local okw = f:write(raw)
		local okc = f:close()
		if okw and okc ~= false then
			os.rename(tmp, path)
		else
			os.remove(tmp)
		end
	end)
end

function M.get_lan_topology(now, force)
	local t = tonumber(now) or os.time()
	if cfg.lan_topology ~= nil then
		if type(cfg.lan_topology) == "function" then
			return cfg.lan_topology(t, force)
		end
		if type(cfg.lan_topology) == "table" then
			if cfg.lan_topology.v == LAN_SCHEMA_V and type(cfg.lan_topology.subnets) == "table"
				and type(cfg.lan_topology.router_ips) == "table" and type(cfg.lan_topology.dev_set) == "table" then
				return cfg.lan_topology
			end
			return M.build_lan_topology(cfg.lan_topology, { ts = t, wan_dev = cfg.default_wan_dev })
		end
	end

	if not force and type(_topo_cache) == "table" and _topo_cache.v == LAN_SCHEMA_V
		and type(_topo_cache.ts) == "number" and t >= _topo_cache.ts and (t - _topo_cache.ts) < LAN_CACHE_TTL
		and type(_topo_cache.subnets) == "table" and #_topo_cache.subnets > 0 then
		return _topo_cache
	end

	if not force and type(cfg.lan_cache) == "string" and cfg.lan_cache ~= "" then
		local c = read_cache_file(cfg.lan_cache)
		if type(c) == "table" and c.v == LAN_SCHEMA_V and type(c.ts) == "number"
			and t >= c.ts and (t - c.ts) < LAN_CACHE_TTL
			and type(c.subnets) == "table" and #c.subnets > 0 then
			local hydrated = M.build_lan_topology(c.subnets, { ts = c.ts, wan_dev = cfg.default_wan_dev })
			if type(c.router_ips) == "table" then
				for ip, v in pairs(c.router_ips) do
					if v == true and M.ipv4_to_int(ip) then
						hydrated.router_ips[ip] = true
					end
				end
			end
			if #hydrated.subnets > 0 then
				_topo_cache = hydrated
				return hydrated
			end
		end
	end

	local topo = discover_lan_topology(t)
	if #topo.subnets > 0 then
		_topo_cache = topo
		if type(cfg.lan_cache) == "string" and cfg.lan_cache ~= "" then
			write_cache_file(cfg.lan_cache, topo)
		end
	end
	return topo
end

function M.is_lan_router_ip(ip, topo)
	if type(ip) ~= "string" or ip == "" then return false end
	topo = topo or M.get_lan_topology()
	return type(topo) == "table" and type(topo.router_ips) == "table" and topo.router_ips[ip] == true
end

function M.is_lan_client_ip(ip, topo)
	local n = M.ipv4_to_int(ip)
	if not n then return false end
	topo = topo or M.get_lan_topology()
	if type(topo) ~= "table" then return false end
	if type(topo.router_ips) == "table" and topo.router_ips[ip] == true then return false end
	local subs = topo.subnets
	if type(subs) ~= "table" then return false end
	for i = 1, #subs do
		local sub = subs[i]
		local sz, ni = sub.mask_size, sub.net_int
		if sz and ni and math.floor(n / sz) * sz == ni then
			return true
		end
	end
	return false
end

function M.dev_for_ip(ip, topo)
	local n = M.ipv4_to_int(ip)
	if not n then return nil end
	topo = topo or M.get_lan_topology()
	if type(topo) ~= "table" or type(topo.subnets) ~= "table" then return nil end
	local best_dev, best_plen = nil, -1
	local subs = topo.subnets
	for i = 1, #subs do
		local sub = subs[i]
		local sz, ni = sub.mask_size, sub.net_int
		local plen = sub.plen or 0
		if sz and ni and math.floor(n / sz) * sz == ni then
			if plen > best_plen then
				best_plen = plen
				best_dev = sub.dev
			end
		end
	end
	return best_dev
end

function M.lan_cidrs(topo)
	topo = topo or M.get_lan_topology()
	local out, seen = {}, {}
	if type(topo) ~= "table" or type(topo.subnets) ~= "table" then return out end
	for i = 1, #topo.subnets do
		local c = topo.subnets[i].cidr
		if type(c) == "string" and c ~= "" and not seen[c] then
			seen[c] = true
			out[#out + 1] = c
		end
	end
	return out
end

-- 返回主 LAN 带尾点前缀 (如 "192.168.1."),兼容旧调用方
function M.lan_prefix(topo)
	topo = topo or M.get_lan_topology()
	if type(topo) == "table" and type(topo.primary_prefix) == "string" and topo.primary_prefix ~= "" then
		return topo.primary_prefix
	end
	if cfg.lan_prefix_fn then
		return cfg.lan_prefix_fn()
	end
	return nil
end

function M.parse_leases()
	local map = {}
	local f = io.open(cfg.lease_file, "r")
	if not f then return map end
	for line in f:lines() do
		local exp, mac, ip, host = line:match("^(%d+)%s+(%S+)%s+(%S+)%s+(%S+)")
		if mac then
			map[mac:lower()] = { ip = ip, host = (host ~= "*" and host or nil), expires = tonumber(exp) }
		end
	end
	f:close()
	return map
end

parse_neigh_lines = function(raw, map, best_rank)
	if type(raw) ~= "string" or raw == "" then return end
	for line in raw:gmatch("[^\r\n]+") do
		local ip, mac = line:match("^(%d+%.%d+%.%d+%.%d+)%s+.-lladdr%s+(%S+)")
		if ip and mac then
			local m = mac:lower()
			local tail = line:match("%s(%u+)%s*$") or ""
			local rank = 2
			if tail == "FAILED" or tail == "INCOMPLETE" then
				rank = 1
			elseif tail == "REACHABLE" or tail == "PERMANENT" then
				rank = 3
			end
			if rank >= (best_rank[m] or 0) then
				map[m] = ip
				best_rank[m] = rank
			end
		end
	end
end

function M.parse_neigh(devs)
	local map, best_rank = {}, {}
	local function read_cmd(cmd)
		if cfg.exec then
			parse_neigh_lines(cfg.exec(cmd) or "", map, best_rank)
			return
		end
		local fh = io.popen(cmd, "r")
		if not fh then return end
		local raw = fh:read("*a") or ""
		fh:close()
		parse_neigh_lines(raw, map, best_rank)
	end

	if type(devs) ~= "table" and cfg.neigh_cmd then
		read_cmd(cfg.neigh_cmd)
		return map
	end

	local list = (type(devs) == "table") and devs or (M.get_lan_topology().devs or {})
	if #list == 0 then list = { "br-lan" } end
	for i = 1, #list do
		local dev = trim(list[i])
		if dev ~= "" then
			read_cmd("ip -4 neigh show dev " .. shq(dev) .. " 2>/dev/null")
		end
	end
	return map
end

function M.parse_static_hosts()
	local map = {}
	if not cfg.exec and uci_mod and type(uci_mod.cursor) == "function" then
		local ok_c, cur = pcall(uci_mod.cursor)
		if ok_c and cur then
			local ok_f = pcall(function()
				cur:foreach("dhcp", "host", function(s)
					if type(s) == "table" and type(s.ip) == "string" and s.ip ~= "" and s.mac ~= nil then
						local hname = (type(s.name) == "string") and s.name or nil
						if type(s.mac) == "table" then
							for i = 1, #s.mac do
								if type(s.mac[i]) == "string" then
									for mac in s.mac[i]:gmatch("%S+") do
										map[mac:lower()] = { ip = s.ip, host = hname }
									end
								end
							end
						elseif type(s.mac) == "string" then
							for mac in s.mac:gmatch("%S+") do
								map[mac:lower()] = { ip = s.ip, host = hname }
							end
						end
					end
				end)
			end)
			if ok_f then return map end
		end
	end
	local out = run_exec("uci -q show dhcp 2>/dev/null")
	local cur = {}
	for line in out:gmatch("[^\n]+") do
		local idx, key, val = line:match("^dhcp%.@host%[(%d+)%]%.(%w+)='(.*)'$")
		if idx then
			cur[idx] = cur[idx] or {}
			cur[idx][key] = val
		end
	end
	for _, h in pairs(cur) do
		if h.mac and h.ip then
			for mac in h.mac:gmatch("%S+") do
				map[mac:lower()] = { ip = h.ip, host = h.name }
			end
		end
	end
	return map
end

sweep_window = function(start_int, end_int, router_ips, swept)
	local base_24 = math.floor(start_int / 256) * 256
	local a = math.floor(base_24 / 16777216)
	local b = math.floor((base_24 - a * 16777216) / 65536)
	local c = math.floor((base_24 - a * 16777216 - b * 65536) / 256)
	local prefix_abc = a .. "." .. b .. "." .. c
	local d_start = start_int - base_24
	local d_end = end_int - base_24
	local parts = {}
	local seg_lo = nil
	for d = d_start, d_end do
		local ip = prefix_abc .. "." .. tostring(d)
		if not router_ips[ip] and not swept[ip] then
			swept[ip] = true
			if not seg_lo then seg_lo = d end
		else
			if seg_lo then
				local seg_hi = d - 1
				parts[#parts + 1] = (seg_lo == seg_hi) and tostring(seg_lo) or ("$(seq " .. seg_lo .. " " .. seg_hi .. ")")
				seg_lo = nil
			end
		end
	end
	if seg_lo then
		parts[#parts + 1] = (seg_lo == d_end) and tostring(seg_lo) or ("$(seq " .. seg_lo .. " " .. d_end .. ")")
	end
	if #parts == 0 then return end
	run_call(string.format(
		"for i in %s; do (ping -c1 -W1 %s.$i >/dev/null 2>&1) & done; wait",
		table.concat(parts, " "), prefix_abc), 25)
end

-- 并行 ping 后重读邻居表:唤醒静默 IoT 设备;大子网 (/22, /16) 仅扫描路由器 IP 所在 /24 窗口防止 fork 炸弹
function M.probe_online(topo)
	local explicit = (type(topo) == "table")
	topo = explicit and topo or M.get_lan_topology()
	local router_ips = (type(topo) == "table" and type(topo.router_ips) == "table") and topo.router_ips or {}
	local subnets = (type(topo) == "table" and type(topo.subnets) == "table") and topo.subnets or {}
	local swept = {}
	local did_sweep = false

	for i = 1, #subnets do
		local sub = subnets[i]
		local sz = sub and sub.mask_size
		local ni = sub and sub.net_int
		local plen = sub and sub.plen
		if sz and ni and plen then
			local s_int, e_int
			if plen >= 24 and sz <= 256 then
				s_int = ni + 1
				e_int = ni + sz - 2
			elseif plen < 24 then
				local ip_n = M.ipv4_to_int(sub.ip) or ni
				local win = math.floor(ip_n / 256) * 256
				s_int = win + 1
				e_int = win + 254
			end
			if s_int and e_int and e_int >= s_int then
				sweep_window(s_int, e_int, router_ips, swept)
				did_sweep = true
			end
		end
	end

	if not did_sweep and #subnets == 0 then
		local base = (cfg.lan_prefix_fn and cfg.lan_prefix_fn()) or M.lan_prefix(topo) or "192.168.1."
		base = base:gsub("%.$", "")
		run_call(string.format(
			"for i in $(seq 2 254); do (ping -c1 -W1 %s.$i >/dev/null 2>&1) & done; wait", base), 25)
	end

	return M.parse_neigh(explicit and topo.devs or nil)
end

return M
