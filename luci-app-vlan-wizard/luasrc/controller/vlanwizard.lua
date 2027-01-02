-- LuCI controller for luci-app-vlan-wizard
-- Pure Lua (requires luci-compat on OpenWrt 22.03+)
module("luci.controller.vlanwizard", package.seeall)

local BACKUP_DIR = "/root/vlan-wizard-backups"
local NETWORK_CONF = "/etc/config/network"

local function shellquote(s)
	return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function html_escape(s)
	s = tostring(s or "")
	return s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;")
		:gsub('"', "&quot;"):gsub("'", "&#39;")
end

local function valid_vid(v)
	local n = tonumber(v)
	return n and n == math.floor(n) and n >= 1 and n <= 4094
end

-- UCI 的列表选项经 rpc 取回时可能是 table，也可能只有一个值(字符串)；
-- 统一成数组，避免 ipairs 拿到字符串时什么都不遍历。
local function as_list(v)
	if type(v) == "table" then return v end
	if v == nil or v == "" then return {} end
	return { v }
end

local function get_release()
	local f = io.open("/etc/openwrt_release", "r")
	if not f then return "" end
	local line, rel = f:lines(), ""
	for l in line do
		if l:match("^DISTRIB_RELEASE=") then
			rel = l:gsub("^DISTRIB_RELEASE=", ""):gsub("['\"]", ""):gsub("\r", "")
			break
		end
	end
	f:close()
	return rel
end

local function is_new_style()
	-- OpenWrt 25.12+ prefers CIDR notation (list ipaddr 'x.x.x.x/24')
	local rel = get_release()
	return rel:match("^25%.") ~= nil or tonumber(rel:match("^(%d+)%.") or "0") >= 25
end

local function list_physical_ports()
	local ports = {}
	local p = io.popen("ls -1 /sys/class/net 2>/dev/null")
	if p then
		for name in p:lines() do
			name = trim(name)
			if name ~= "" and not name:match("^lo$")
				and not name:match("^br%-")
				and not name:match("^docker")
				and not name:match("^veth")
				and not name:match("^tun")
				and not name:match("^pppoe")
				and not name:match("^wl")
				and not name:match("%.")
			then
				local devpath = "/sys/class/net/" .. name .. "/device"
				local f = io.open(devpath, "r")
				if f then
					f:close()
					ports[#ports + 1] = name
				end
			end
		end
		p:close()
	end
	table.sort(ports)
	return ports
end

local function get_port_usage(uci)
	local usage = {}
	uci:foreach("network", "interface", function(s)
		local d = s.device or s.ifname
		if d and d ~= "" and d ~= "lo" then
			usage[d] = (usage[d] and (usage[d] .. ", ") or "") .. (s[".name"] or "?")
		end
	end)
	uci:foreach("network", "device", function(s)
		if s.name and s.type == "bridge" then
			for _, p in ipairs(as_list(s.ports)) do
				usage[p] = (usage[p] and (usage[p] .. ", ") or "") .. s.name
			end
		end
	end)
	return usage
end

local function scan_vlans(uci)
	local result = {}
	uci:foreach("network", "device", function(s)
		if s.type == "8021q" and s.name then
			local ifaces = {}
			uci:foreach("network", "interface", function(i)
				if i.device == s.name or i.ifname == s.name then
					ifaces[#ifaces + 1] = i[".name"]
				end
			end)
			-- 如果该 VLAN 设备被某个网桥当作端口，把网桥名也标出来（例如 br-iptv）
			uci:foreach("network", "device", function(b)
				if b.type == "bridge" and b.name then
					for _, p in ipairs(as_list(b.ports)) do
						if p == s.name then
							ifaces[#ifaces + 1] = b.name .. "（网桥）"
						end
					end
				end
			end)
			result[#result + 1] = {
				kind = "8021q",
				dev = s.name,
				port = s.ifname or "?",
				vid = s.vid or "?",
				ifaces = ifaces,
				multicast = s.multicast == "1",
				mac = s.macaddr or ""
			}
		end
	end)
	uci:foreach("network", "bridge-vlan", function(s)
		result[#result + 1] = {
			kind = "bridge-vlan",
			dev = (s.device or "?") .. "." .. (s.vlan or "?"),
			port = s.device or "?",
			vid = s.vlan or "?",
			ifaces = {},
			multicast = false,
			mac = ""
		}
	end)
	return result
end

local function list_backups()
	local list = {}
	local p = io.popen("ls -1t " .. shellquote(BACKUP_DIR) .. "/network-*.bak 2>/dev/null")
	if p then
		for line in p:lines() do
			local base = line:match("([^/]+)$")
			if base and base:match("^network%-%d%d%d%d%d%d%d%d%-%d%d%d%d%d%d%.bak$") then
				list[#list + 1] = base
			end
		end
		p:close()
	end
	return list
end

local function do_backup()
	luci.sys.exec("mkdir -p " .. shellquote(BACKUP_DIR))
	local ts = os.date("%Y%m%d-%H%M%S")
	local target = BACKUP_DIR .. "/network-" .. ts .. ".bak"
	luci.sys.exec("cp -f " .. shellquote(NETWORK_CONF) .. " " .. shellquote(target))
	-- keep last 10 backups
	luci.sys.exec('ls -1t ' .. shellquote(BACKUP_DIR) .. '/network-*.bak 2>/dev/null | tail -n +11 | while read f; do rm -f "$f"; done')
	return target
end

local function ensure_interface(uci, name)
	local sid
	uci:foreach("network", "interface", function(s)
		if s[".name"] == name then sid = name end
	end)
	if sid then return sid end
	-- 直接建一个指定名字的 section（没有 cursor:rename，也不要用 add+rename）
	uci:section("network", "interface", name)
	return name
end

local function valid_mac(s)
	return type(s) == "string"
		and s:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") ~= nil
end

-- 读取物理网口当前 MAC，作为生成「每个 VLAN 不同 MAC」的基准
local function get_port_mac(port)
	local f = io.open("/sys/class/net/" .. tostring(port) .. "/address", "r")
	if not f then return nil end
	local mac = trim(f:read("*l") or "")
	f:close()
	if valid_mac(mac) then return mac:lower() end
	return nil
end

-- 为某个 VLAN 生成独立的本地管理 MAC（单播、本地管理位置 1）：
-- 前 3 字节沿用物理网口（首字节置 0x02、清 0x01），后 3 字节固定 0x56 + VLAN ID 两字节。
-- 同一个物理口上不同 VLAN 得到不同 MAC，重启后也固定不变。
local function gen_vlan_mac(port, vid)
	local n = tonumber(vid) or 1
	local b1, b2, b3 = 0x06, 0x00, 0x00
	local base = get_port_mac(port)
	if base then
		local o1, o2, o3 = base:match("^(%x%x):(%x%x):(%x%x):")
		if o1 then
			-- Lua 5.1 没有位运算：清最低位（组播位），再置 0x02（本地管理位）
			local v = tonumber(o1, 16)
			v = v - (v % 2)
			if v % 4 == 0 then v = v + 2 end
			b1 = v
			b2 = tonumber(o2, 16)
			b3 = tonumber(o3, 16)
		end
	end
	return string.format("%02x:%02x:%02x:56:%02x:%02x",
		b1, b2, b3, (math.floor(n / 256)) % 256, n % 256)
end

local function ensure_8021q_device(uci, devname, port, vid, multicast, macaddr)
	local sid
	uci:foreach("network", "device", function(s)
		if s.name == devname then sid = s[".name"] end
	end)
	if not sid then sid = uci:add("network", "device") end
	uci:set("network", sid, "name", devname)
	uci:set("network", sid, "type", "8021q")
	uci:set("network", sid, "ifname", port)
	uci:set("network", sid, "vid", tostring(vid))
	if multicast then
		uci:set("network", sid, "multicast", "1")
	else
		uci:delete("network", sid, "multicast")
	end
	-- macaddr：不传( nil )保持原样；传 false 删除；传字符串则写入
	if macaddr == false then
		uci:delete("network", sid, "macaddr")
	elseif type(macaddr) == "string" and valid_mac(macaddr) then
		uci:set("network", sid, "macaddr", macaddr:lower())
	end
	return devname
end

local function attach_to_wan_zone(netname)
	local uci = require("luci.model.uci").cursor()
	local found, dirty = false, false
	uci:foreach("firewall", "zone", function(s)
		if s.name == "wan" then
			found = true
			local nets = as_list(s.network)
			local exists = false
			for _, n in ipairs(nets) do
				if n == netname then exists = true end
			end
			if not exists then
				-- 列表选项整表写回（cursor 没有 add_list）
				local newnets = {}
				for _, n in ipairs(nets) do newnets[#newnets + 1] = n end
				newnets[#newnets + 1] = netname
				uci:set_list("firewall", s[".name"], "network", newnets)
				dirty = true
			end
			uci:set("firewall", s[".name"], "forward", "ACCEPT")
			dirty = true
		end
	end)
	if dirty then uci:commit("firewall") end
	return found
end

-- 宽带 + IPTV 单线复用（IPTV 盒子接专用物理口，经网桥二层直通）
local function apply_bridge_preset()
	local uci = require("luci.model.uci").cursor()
	local ports = list_physical_ports()
	local port = trim(luci.http.formvalue("port"))
	local iptv_port = trim(luci.http.formvalue("iptv_port"))
	local wan_vid = trim(luci.http.formvalue("wan_vid"))
	local iptv_vid = trim(luci.http.formvalue("iptv_vid"))
	local wan_mode = trim(luci.http.formvalue("wan_mode"))
	local user = trim(luci.http.formvalue("pppoe_user"))
	local pass = trim(luci.http.formvalue("pppoe_pass"))
	local unique_mac = luci.http.formvalue("unique_mac") == "1"
	if wan_mode == "" then wan_mode = "pppoe" end

	local function is_port(p)
		for _, x in ipairs(ports) do
			if x == p then return true end
		end
		return false
	end
	if not is_port(port) then return "err_port" end
	if not is_port(iptv_port) or iptv_port == port then return "err_iptv_port" end
	if not valid_vid(wan_vid) then return "err_wan_vid" end
	if not valid_vid(iptv_vid) then return "err_iptv_vid" end
	if wan_vid == iptv_vid then return "err_same_vid" end
	if wan_mode ~= "keep" and wan_mode ~= "pppoe" and wan_mode ~= "dhcp" then return "err_preset" end
	if wan_mode == "pppoe" and (user == "" or pass == "") then return "err_pppoe" end
	if not uci:get("network", "wan") then return "err_no_wan" end

	-- 专用口若正被别的接口单独占用（不是 iptv 接口本身），桥接会冲突
	local conflict = nil
	uci:foreach("network", "interface", function(i)
		if i[".name"] ~= "iptv" and (i.device == iptv_port or i.ifname == iptv_port) then
			conflict = i[".name"]
		end
	end)
	if conflict then return "err_iptv_port" end

	-- 检查 br-lan 移出 iptv_port 后是否还有成员口，避免把自己锁在门外
	local lan_sid, lan_ports = nil, {}
	uci:foreach("network", "device", function(s)
		if s.name == "br-lan" then
			lan_sid = s[".name"]
			for _, p in ipairs(as_list(s.ports)) do lan_ports[#lan_ports + 1] = p end
		end
	end)
	if lan_sid then
		local remaining = 0
		for _, p in ipairs(lan_ports) do
			if p ~= iptv_port then remaining = remaining + 1 end
		end
		if remaining == 0 then return "err_only_lan_port" end
	end

	do_backup()

	-- 1) 宽带：WAN 口上的 802.1Q VLAN（每个 VLAN 用独立 MAC，避免同一口多 VLAN 时 PPPoE 反复被踢）
	local wan_dev = port .. "." .. wan_vid
	local wan_mac = unique_mac and gen_vlan_mac(port, wan_vid) or nil
	ensure_8021q_device(uci, wan_dev, port, wan_vid, false, wan_mac)
	uci:delete("network", "wan", "ifname")
	uci:set("network", "wan", "device", wan_dev)
	if wan_mode == "pppoe" then
		uci:set("network", "wan", "proto", "pppoe")
		uci:set("network", "wan", "username", user)
		uci:set("network", "wan", "password", pass)
		-- 不再强制改 ipv6：保留原 wan 的 IPv6 开关，PPPoE 的 IPv6 交给 wan 自己处理
	elseif wan_mode == "dhcp" then
		uci:set("network", "wan", "proto", "dhcp")
	end
	-- IPv6：wan6 只能跟随 wan（@wan 别名），不能直接指向 ethX.1822 这类 VLAN 设备。
	-- v1.3 之前误写成指向 wan_dev，会在同一 VLAN 上多发一路 DHCPv6 请求，
	-- 跟拨号会话自带的 IPv6（wan_6）打架；这里改回 @wan，原配置本身就是 @wan 则不动。
	if uci:get("network", "wan6") then
		uci:delete("network", "wan6", "ifname")
		if uci:get("network", "wan6", "device") ~= "@wan" then
			uci:set("network", "wan6", "device", "@wan")
		end
	end

	-- 2) IPTV：802.1Q VLAN + 桥接到 IPTV 盒子专用口（二层直通，不经路由）
	local iptv_dev = port .. "." .. iptv_vid
	-- multicast 只对 bridge-vlan 有意义，8021q 设备不吃这个选项（旧版写进去也没用，这里清掉）
	local iptv_mac = unique_mac and gen_vlan_mac(port, iptv_vid) or nil
	ensure_8021q_device(uci, iptv_dev, port, iptv_vid, false, iptv_mac)

	local br_sid
	uci:foreach("network", "device", function(s)
		if s.name == "br-iptv" then br_sid = s[".name"] end
	end)
	if not br_sid then br_sid = uci:add("network", "device") end
	uci:delete("network", br_sid, "ifname")
	uci:set("network", br_sid, "name", "br-iptv")
	uci:set("network", br_sid, "type", "bridge")
	-- 列表选项用 set_list 整表写入（cursor 没有 add_list）
	uci:set_list("network", br_sid, "ports", { iptv_dev, iptv_port })

	local iptv_sid = ensure_interface(uci, "iptv")
	uci:delete("network", iptv_sid, "ifname")
	uci:set("network", iptv_sid, "device", "br-iptv")
	uci:set("network", iptv_sid, "proto", "none")
	for _, k in ipairs({"ipaddr", "netmask", "gateway", "defaultroute", "peerdns", "multicast"}) do
		uci:delete("network", iptv_sid, k)
	end

	-- 3) 把 IPTV 专用口从 br-lan 移出，避免与 br-iptv 抢占同一物理口
	if lan_sid and #lan_ports > 0 then
		local keep = {}
		for _, p in ipairs(lan_ports) do
			if p ~= iptv_port then keep[#keep + 1] = p end
		end
		uci:set_list("network", lan_sid, "ports", keep)
	end

	-- 4) 桥接直通不经路由，不需要防火墙区域引用 iptv
	local fw = require("luci.model.uci").cursor()
	local fw_dirty = false
	fw:foreach("firewall", "zone", function(z)
		local changed, keep = false, {}
		for _, n in ipairs(as_list(z.network)) do
			if n == "iptv" then changed = true else keep[#keep + 1] = n end
		end
		if changed then
			fw:set_list("firewall", z[".name"], "network", keep)
			fw_dirty = true
		end
	end)
	if fw_dirty then fw:commit("firewall") end

	uci:commit("network")
	return "ok_saved_bridge"
end

local function apply_preset()
	if trim(luci.http.formvalue("preset")) == "single_line_bridge" then
		return apply_bridge_preset()
	end
	local uci = require("luci.model.uci").cursor()
	local ports = list_physical_ports()
	local port = trim(luci.http.formvalue("port"))
	local preset = trim(luci.http.formvalue("preset"))
	local wan_vid = trim(luci.http.formvalue("wan_vid"))
	local iptv_vid = trim(luci.http.formvalue("iptv_vid"))
	local user = trim(luci.http.formvalue("pppoe_user"))
	local pass = trim(luci.http.formvalue("pppoe_pass"))
	local iptv_proto = trim(luci.http.formvalue("iptv_proto"))
	local iptv_ip = trim(luci.http.formvalue("iptv_ip"))
	local iptv_mask = trim(luci.http.formvalue("iptv_mask"))
	local multicast = luci.http.formvalue("multicast") == "1"
	local unique_mac = luci.http.formvalue("unique_mac") == "1"

	local port_ok = false
	for _, p in ipairs(ports) do
		if p == port then port_ok = true end
	end
	if not port_ok then return "err_port" end
	if preset ~= "single_line" and preset ~= "pppoe_only" and preset ~= "iptv_only" then
		return "err_preset"
	end
	if iptv_proto == "" then iptv_proto = "dhcp" end

	local do_wan = (preset == "single_line" or preset == "pppoe_only")
	local do_iptv = (preset == "single_line" or preset == "iptv_only")

	if do_wan then
		if not valid_vid(wan_vid) then return "err_wan_vid" end
		if user == "" or pass == "" then return "err_pppoe" end
	end
	if do_iptv then
		if not valid_vid(iptv_vid) then return "err_iptv_vid" end
		if do_wan and wan_vid == iptv_vid then return "err_same_vid" end
		if iptv_proto == "static" and (iptv_ip == "" or iptv_mask == "") then
			return "err_static"
		end
	end

	do_backup()

	if do_wan then
		local wan_dev = port .. "." .. wan_vid
		ensure_8021q_device(uci, wan_dev, port, wan_vid, false,
			unique_mac and gen_vlan_mac(port, wan_vid) or nil)
		local wan_sid = ensure_interface(uci, "wan")
		uci:delete("network", wan_sid, "ifname")
		uci:set("network", wan_sid, "device", wan_dev)
		uci:set("network", wan_sid, "proto", "pppoe")
		uci:set("network", wan_sid, "username", user)
		uci:set("network", wan_sid, "password", pass)
		uci:set("network", wan_sid, "ipv6", "auto")
		uci:delete("network", wan_sid, "ipaddr")
		uci:delete("network", wan_sid, "netmask")
	end

	if do_iptv then
		local iptv_dev = port .. "." .. iptv_vid
		ensure_8021q_device(uci, iptv_dev, port, iptv_vid, true,
			unique_mac and gen_vlan_mac(port, iptv_vid) or nil)
		local iptv_sid = ensure_interface(uci, "iptv")
		uci:delete("network", iptv_sid, "ifname")
		uci:set("network", iptv_sid, "device", iptv_dev)
		uci:set("network", iptv_sid, "proto", iptv_proto)
		uci:set("network", iptv_sid, "defaultroute", "0")
		uci:set("network", iptv_sid, "peerdns", "0")
		if multicast then
			uci:set("network", iptv_sid, "multicast", "1")
		else
			uci:delete("network", iptv_sid, "multicast")
		end
		uci:delete("network", iptv_sid, "ipaddr")
		uci:delete("network", iptv_sid, "netmask")
		if iptv_proto == "static" then
			if is_new_style() then
				uci:set("network", iptv_sid, "ipaddr", iptv_ip .. "/" .. iptv_mask)
			else
				uci:set("network", iptv_sid, "ipaddr", iptv_ip)
				uci:set("network", iptv_sid, "netmask", iptv_mask)
			end
		end
		attach_to_wan_zone("iptv")
	end

	uci:commit("network")
	return "ok_saved"
end

local function apply_single()
	local uci = require("luci.model.uci").cursor()
	local ports = list_physical_ports()
	local port = trim(luci.http.formvalue("port"))
	local vid = trim(luci.http.formvalue("vid"))
	local proto = trim(luci.http.formvalue("proto"))
	local ifname = trim(luci.http.formvalue("ifname"))
	local ip = trim(luci.http.formvalue("ip"))
	local mask = trim(luci.http.formvalue("mask"))
	local in_wan = luci.http.formvalue("in_wan") == "1"
	local mac = trim(luci.http.formvalue("mac"))

	local port_ok = false
	for _, p in ipairs(ports) do
		if p == port then port_ok = true end
	end
	if not port_ok then return "err_port" end
	if not valid_vid(vid) then return "err_wan_vid" end
	if proto == "" then proto = "none" end
	if ifname == "" then ifname = "vlan" .. vid end
	if not ifname:match("^[A-Za-z0-9_%-]+$") then return "err_ifname" end
	if proto == "static" and (ip == "" or mask == "") then return "err_static" end
	if mac ~= "" and not valid_mac(mac) then return "err_mac" end
	if mac == "" then mac = gen_vlan_mac(port, vid) end

	do_backup()
	local devname = port .. "." .. vid
	ensure_8021q_device(uci, devname, port, vid, false, mac)
	local sid = ensure_interface(uci, ifname)
	uci:delete("network", sid, "ifname")
	uci:set("network", sid, "device", devname)
	uci:set("network", sid, "proto", proto)
	uci:delete("network", sid, "ipaddr")
	uci:delete("network", sid, "netmask")
	if proto == "static" then
		if is_new_style() then
			uci:set("network", sid, "ipaddr", ip .. "/" .. mask)
		else
			uci:set("network", sid, "ipaddr", ip)
			uci:set("network", sid, "netmask", mask)
		end
	end
	if in_wan then attach_to_wan_zone(ifname) end
	uci:commit("network")
	return "ok_saved"
end

-- 给现有 802.1Q 设备补/改 MAC：缺失的、非法格式的、与其他 VLAN 重复的都重新分配
local function fix_vlan_macs()
	local uci = require("luci.model.uci").cursor()
	local items = {}
	uci:foreach("network", "device", function(s)
		if s.type == "8021q" and s.name then
			local port = s.ifname or s.name:match("^([^%.]+)") or "eth0"
			items[#items + 1] = {
				sid = s[".name"],
				port = port,
				vid = s.vid or s.name:match("(%d+)$") or "1",
				mac = (s.macaddr or ""):lower()
			}
		end
	end)
	if #items == 0 then return "ok_mac" end

	local seen = {}
	for _, it in ipairs(items) do
		local m = it.mac
		local need = (m == "" or not valid_mac(m) or it.mac ~= m)
		if not need then
			if seen[m] then need = true end
		end
		if need then
			local newmac = gen_vlan_mac(it.port, it.vid)
			-- 极小概率与别的设备撞车：撞了就换个序号再试
			local tries = 0
			while seen[newmac] and tries < 20 do
				tries = tries + 1
				newmac = gen_vlan_mac(it.port, tonumber(it.vid) + tries * 4096)
			end
			it.newmac = newmac
		end
		seen[it.newmac or it.mac] = true
	end

	local dirty = false
	for _, it in ipairs(items) do
		if it.newmac then
			uci:set("network", it.sid, "macaddr", it.newmac)
			dirty = true
		end
	end
	if dirty then
		do_backup()
		uci:commit("network")
		return "ok_mac"
	end
	return "ok_mac_same"
end

local function delete_vlan()
	local uci = require("luci.model.uci").cursor()
	local target = trim(luci.http.formvalue("dev"))
	local known = false
	for _, v in ipairs(scan_vlans(uci)) do
		if v.kind == "8021q" and v.dev == target then known = true end
	end
	if not known then return "err_delete" end

	do_backup()

	local del_ifaces = {}
	uci:foreach("network", "interface", function(s)
		if s.device == target or s.ifname == target then
			del_ifaces[#del_ifaces + 1] = s[".name"]
		end
	end)

	local dev_sid
	uci:foreach("network", "device", function(s)
		if s.name == target then dev_sid = s[".name"] end
	end)

	for _, i in ipairs(del_ifaces) do
		uci:delete("network", i)
	end
	if dev_sid then uci:delete("network", dev_sid) end
	uci:commit("network")

	-- clean firewall references
	local fw = require("luci.model.uci").cursor()
	local fw_dirty = false
	fw:foreach("firewall", "zone", function(z)
		local changed, keep = false, {}
		for _, n in ipairs(as_list(z.network)) do
			local hit = false
			for _, i in ipairs(del_ifaces) do
				if n == i then hit = true end
			end
			if hit then changed = true else keep[#keep + 1] = n end
		end
		if changed then
			fw:set_list("firewall", z[".name"], "network", keep)
			fw_dirty = true
		end
	end)
	if fw_dirty then fw:commit("firewall") end

	-- clean dhcp references
	local dh = require("luci.model.uci").cursor()
	for _, i in ipairs(del_ifaces) do
		if dh:get("dhcp", i) then dh:delete("dhcp", i) end
	end
	dh:commit("dhcp")

	return "ok_deleted"
end

local function restore_backup()
	local name = trim(luci.http.formvalue("file"))
	if not name:match("^network%-%d%d%d%d%d%d%d%d%-%d%d%d%d%d%d%.bak$") then
		return "err_restore"
	end
	local src = BACKUP_DIR .. "/" .. name
	local f = io.open(src, "r")
	if not f then return "err_restore" end
	f:close()
	luci.sys.exec("cp -f " .. shellquote(src) .. " " .. shellquote(NETWORK_CONF))
	return "ok_restored"
end

function index()
	-- 主入口用 LuCI 原生 JS 视图：由主题外壳包住，左侧主菜单和页头才会正常显示
	entry({"admin", "network", "vlanwizard"}, view("vlanwizard/main"), _("VLAN 向导"), 15)
	-- 两个内部入口（不显示在菜单里）：JS 视图取页面片段、表单提交
	entry({"admin", "network", "vlanwizard", "fragment"}, call("fragment")).leaf = true
	entry({"admin", "network", "vlanwizard", "action"}, call("action")).leaf = true
end

-- 页面内容片段（纯 HTML），由 JS 视图取回后嵌入主题版面
function fragment()
	local uci = require("luci.model.uci").cursor()
	local code = trim(luci.http.formvalue("code"))

	local data = {}
	data.code = code
	data.esc = html_escape
	data.release = get_release()
	data.new_style = is_new_style()
	data.ports = list_physical_ports()
	data.port_usage = get_port_usage(uci)
	data.vlans = scan_vlans(uci)
	data.backups = list_backups()
	data.has_lan = uci:get("network", "lan") ~= nil

	-- 默认选中：当前 wan 接口所在的物理口；IPTV 专用口优先 eth3，否则第一个非 WAN 口
	local wan_dev = uci:get("network", "wan", "device") or uci:get("network", "wan", "ifname") or ""
	data.default_wan_port = wan_dev:match("^([^%.]+)") or ""
	local has_eth3 = false
	for _, p in ipairs(data.ports) do
		if p == "eth3" then has_eth3 = true end
	end
	if has_eth3 then
		data.default_iptv_port = "eth3"
	else
		for _, p in ipairs(data.ports) do
			if p ~= data.default_wan_port then
				data.default_iptv_port = p
				break
			end
		end
	end

	luci.template.render("vlanwizard/main", data)
end

-- 表单提交入口：处理完一律跳回主页面并带上结果码
function action()
	local act = trim(luci.http.formvalue("action"))
	local result = nil

	if act == "preset" then
		result = apply_preset()
	elseif act == "single" then
		result = apply_single()
	elseif act == "delete" then
		result = delete_vlan()
	elseif act == "fixmac" then
		result = fix_vlan_macs()
	elseif act == "backup" then
		do_backup()
		result = "ok_backup"
	elseif act == "restore" then
		result = restore_backup()
	elseif act == "apply" then
		luci.sys.call("(service network reload) >/dev/null 2>&1 &")
		result = "ok_apply"
	elseif act == "restart" then
		luci.sys.call("(/etc/init.d/network restart) >/dev/null 2>&1 &")
		result = "ok_apply"
	end

	luci.http.redirect(luci.dispatcher.build_url("admin/network/vlanwizard")
		.. "?code=" .. (result or "ok_saved"))
end
