-- zora/dnslearn.lua — 纯 Lua 5.1 被动 DNS 响应解析 (零位运算)
--
-- 从 Ethernet (linktype 1) 或 Linux SLL (linktype 113) 原始帧解析 UDP/53
-- DNS 响应,提取 QNAME、CNAME 与 IPv4 A 记录,供 zora-dnslearn 写入 tmpfs。

local M = {}

local function u16(s, i)
	local a, b = s:byte(i, i + 1)
	if not a then return nil end
	return a * 256 + b
end

local function is_valid_domain(tok)
	if type(tok) ~= "string" then return false end
	if #tok < 4 or #tok > 253 then return false end
	if not tok:match("^[%w][%w%.%-]*$") then return false end
	if not tok:find(".", 1, true) then return false end
	if tok:match("^[%d%.]+$") then return false end
	local tld = tok:match("%.([%a]+)$")
	if not tld or #tld < 2 or #tld > 24 then return false end
	if tok:match("%.lan$") or tok:match("%.local$") or tok:match("%.arpa$")
		or tok:match("%.localhost$") then return false end
	return true
end

local function read_name(pkt, off, dns_start, depth)
	depth = depth or 0
	if depth > 8 then return nil, off end
	local labels = {}
	local pos = off
	local total = #pkt
	while pos <= total do
		local len = pkt:byte(pos)
		if not len then return nil, pos end
		if len == 0 then
			return table.concat(labels, "."), pos + 1
		end
		if len >= 192 then
			local b2 = pkt:byte(pos + 1)
			if not b2 then return nil, pos end
			local ptr = (len % 64) * 256 + b2
			local target = dns_start + ptr
			if target < dns_start or target > total then return nil, pos + 2 end
			local rest = read_name(pkt, target, dns_start, depth + 1)
			if not rest then return nil, pos + 2 end
			if #labels > 0 then
				if rest ~= "" then
					return table.concat(labels, ".") .. "." .. rest, pos + 2
				end
				return table.concat(labels, "."), pos + 2
			end
			return rest, pos + 2
		elseif len <= 63 then
			if pos + len > total then return nil, pos end
			local lbl = pkt:sub(pos + 1, pos + len)
			labels[#labels + 1] = lbl:lower()
			pos = pos + 1 + len
		else
			return nil, pos
		end
	end
	return nil, pos
end

function M.parse_dns_packet(pkt, linktype)
	if type(pkt) ~= "string" then return nil end
	local n = #pkt
	local ipoff

	if linktype == 1 then
		if n < 14 then return nil end
		local etype = u16(pkt, 13)
		ipoff = 15
		if etype == 0x8100 then
			if n < 18 then return nil end
			etype = u16(pkt, 17)
			ipoff = 19
		end
		if etype ~= 0x0800 then return nil end
	elseif linktype == 113 then
		if n < 16 then return nil end
		local etype = u16(pkt, 15)
		if etype ~= 0x0800 then return nil end
		ipoff = 17
	else
		return nil
	end

	if n < ipoff + 19 then return nil end
	local vihl = pkt:byte(ipoff)
	if not vihl or math.floor(vihl / 16) ~= 4 then return nil end
	local ihl = (vihl % 16) * 4
	if ihl < 20 or n < ipoff + ihl + 7 then return nil end
	if pkt:byte(ipoff + 9) ~= 17 then return nil end -- UDP

	local l4 = ipoff + ihl
	local sport = u16(pkt, l4)
	if sport ~= 53 then return nil end

	local dns = l4 + 8
	if n < dns + 11 then return nil end
	local flags = u16(pkt, dns + 2)
	if not flags then return nil end
	local qr = math.floor(flags / 32768) % 2
	local rcode = flags % 16
	if qr ~= 1 or rcode ~= 0 then return nil end

	local qdcount = u16(pkt, dns + 4)
	local ancount = u16(pkt, dns + 6)
	if not qdcount or qdcount < 1 or not ancount or ancount < 1 then return nil end

	local pos = dns + 12
	local qname
	for q = 1, qdcount do
		local nm, nxt = read_name(pkt, pos, dns, 0)
		if not nm or not nxt then return nil end
		if q == 1 then qname = nm end
		pos = nxt + 4
		if pos > n + 1 then return nil end
	end

	local names_list, seen_name = {}, {}
	local ipv4_list, seen_ip = {}, {}

	local function add_name(nm)
		if is_valid_domain(nm) and not seen_name[nm] then
			seen_name[nm] = true
			names_list[#names_list + 1] = nm
		end
	end

	if qname then add_name(qname) end

	for _ = 1, ancount do
		local _, nxt = read_name(pkt, pos, dns, 0)
		if not nxt or nxt + 9 > n then break end
		local rtype = u16(pkt, nxt)
		local rclass = u16(pkt, nxt + 2)
		local rdlen = u16(pkt, nxt + 8)
		local rdata = nxt + 10
		if not rdlen or rdata + rdlen - 1 > n then break end

		if rclass == 1 and rtype == 1 and rdlen == 4 then
			local b1, b2, b3, b4 = pkt:byte(rdata, rdata + 3)
			if b1 and b1 ~= 0 and b1 ~= 127 and b1 < 224 then
				local ip = b1 .. "." .. b2 .. "." .. b3 .. "." .. b4
				if not seen_ip[ip] then
					seen_ip[ip] = true
					ipv4_list[#ipv4_list + 1] = ip
				end
			end
		elseif rclass == 1 and rtype == 5 and rdlen >= 1 then
			local cname = read_name(pkt, rdata, dns, 0)
			if cname then add_name(cname) end
		end
		pos = rdata + rdlen
	end

	if #names_list == 0 or #ipv4_list == 0 then return nil end
	return names_list, ipv4_list
end

return M
