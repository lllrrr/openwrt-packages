-- zora/proxy.lua — Multi-engine proxy detector & normalized connection adapter
--
-- Supports: honk, openclash, singbox (proxy with Clash API), none.
-- Pure Lua 5.1 (no bitwise ops, PID-scoped /tmp files, zero flash churn).

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"

local M = {}
local D = {}

local CACHE_FILE = "/tmp/zora-proxy-engine.json"
local CACHE_TTL = 15
local HEALTH_CACHE_TTL = 8
local HONK_META_TTL = 8
local _health_cache = nil
local _honk_meta_cache = nil

local CLASH_SKIP_TYPES = {
	Selector = true, URLTest = true, Fallback = true, LoadBalance = true,
	Relay = true, Direct = true, Reject = true, RejectDrop = true,
	Compatible = true, Pass = true, Block = true,
}

local function trim(s)
	if D.trim then return D.trim(s) end
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function shq(v)
	if D.shq then return D.shq(v) end
	return jsonm.shq(v)
end

local function read_all(path)
	if D.read_all then return D.read_all(path) end
	local f = io.open(path, "r")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	return raw
end

local function load_json_map(path, shape)
	if D.load_json_map then return D.load_json_map(path, shape) end
	return jsonm.load(path, shape)
end

local function save_json_map(path, tbl)
	if D.save_json_map then return D.save_json_map(path, tbl) end
	return jsonm.save(path, tbl)
end

function M.setup(deps)
	D = deps or {}
	_health_cache = nil
	_honk_meta_cache = nil
end

function M.invalidate_meta()
	_honk_meta_cache = nil
	_health_cache = nil
end

local function url_encode(str)
	return (tostring(str or ""):gsub("([^%w%-%_%.%~])", function(c)
		return string.format("%%%02X", string.byte(c))
	end))
end
M.url_encode = url_encode

local function http_code(url, secret, timeout)
	local hdr = ""
	if secret and secret ~= "" then
		hdr = "-H " .. shq("Authorization: Bearer " .. secret) .. " "
	end
	local cmd = string.format(
		"curl -s -m %d %s-o /dev/null -w '%%{http_code}' %s 2>/dev/null",
		tonumber(timeout) or 1, hdr, shq(url))
	local out = trim(sys.exec(cmd) or "")
	return out:match("^(%d%d%d)$") or "000"
end

local function fetch_json(url, secret, timeout)
	if D.fetch_json then return D.fetch_json(url, secret, timeout) end
	local tmp = "/tmp/zora-proxy-fetch." .. tostring(nixio.getpid()) .. ".json"
	local hdr = ""
	if secret and secret ~= "" then
		hdr = "-H " .. shq("Authorization: Bearer " .. secret) .. " "
	end
	os.execute(string.format(
		"curl -s -m %d %s%s -o %s 2>/dev/null",
		tonumber(timeout) or 3, hdr, shq(url), shq(tmp)))
	local raw = read_all(tmp) or ""
	os.remove(tmp)
	if raw == "" then return nil end
	local ok_, doc = pcall(jsonc.parse, raw)
	if ok_ and type(doc) == "table" then return doc end
	return nil
end

local function put_json(url, secret, body_tbl, timeout)
	local pid = tostring(nixio.getpid())
	local body_tmp = "/tmp/zora-proxy-req." .. pid .. ".json"
	local out_tmp = "/tmp/zora-proxy-resp." .. pid .. ".txt"
	local code_tmp = "/tmp/zora-proxy-code." .. pid .. ".txt"
	local payload = jsonc.stringify(body_tbl) or "{}"
	local bf = io.open(body_tmp, "w")
	if not bf then return "000", "write temp request failed" end
	bf:write(payload)
	bf:close()

	local hdr = "-H 'Content-Type: application/json' "
	if secret and secret ~= "" then
		hdr = hdr .. "-H " .. shq("Authorization: Bearer " .. secret) .. " "
	end
	os.execute(string.format(
		"curl -s -m %d -X PUT %s--data-binary @%s %s -o %s -w '%%{http_code}' > %s 2>/dev/null",
		tonumber(timeout) or 3, hdr, shq(body_tmp), shq(url), shq(out_tmp), shq(code_tmp)))
	local code = trim(read_all(code_tmp) or ""):match("^(%d%d%d)$") or "000"
	local resp = trim(read_all(out_tmp) or "")
	os.remove(body_tmp)
	os.remove(out_tmp)
	os.remove(code_tmp)
	return code, resp
end

local function port_listening_9090()
	-- Check /proc/net/tcp and /proc/net/tcp6 for TCP_LISTEN (0A) on port 9090 (0x2382).
	for _, path in ipairs({ "/proc/net/tcp", "/proc/net/tcp6" }) do
		local f = io.open(path, "r")
		if f then
			local first = true
			for line in f:lines() do
				if first then
					first = false
				else
					local laddr, st = line:match("^%s*%d+:%s+(%S+)%s+%S+%s+(%S+)")
					if st == "0A" and laddr then
						local hex_ip, hex_port = laddr:match("^([^:]+):(%x+)$")
						if hex_port and hex_port:upper() == "2382" then
							local ipu = hex_ip:upper()
							if ipu == "0100007F" or ipu == "7F000001" or ipu == "00000000"
								or ipu == "0000000000000000FFFF00000100007F"
								or ipu == "00000000000000000000000000000000"
								or ipu == "00000000000000000000000000000001" then
								f:close()
								return true
							end
						end
					end
				end
			end
			f:close()
		end
	end
	return false
end

local function read_honk_secret()
	local s = trim(sys.exec("uci -q get honk.config.secret 2>/dev/null") or "")
	if s ~= "" then return s end
	local dae = read_all("/etc/honk/config.dae") or ""
	if dae ~= "" then
		s = dae:match("native_api%s*{[^}]*secret:%s*'([^']+)'")
			or dae:match('native_api%s*{[^}]*secret:%s*"([^"]+)"')
			or dae:match("secret:%s*'([^']+)'")
			or dae:match('secret:%s*"([^"]+)"')
			or ""
	end
	if s == "" then
		s = trim(read_all("/etc/zora/honk_secret.txt") or "")
	end
	return s
end

local function normalize_ctrl(ctrl)
	ctrl = trim(ctrl or "")
	if ctrl == "" then return "" end
	ctrl = ctrl:gsub("^https?://", ""):gsub("/+$", "")
	if ctrl:sub(1, 1) == ":" then
		ctrl = "127.0.0.1" .. ctrl
	elseif ctrl:sub(1, 8) == "0.0.0.0:" then
		ctrl = "127.0.0.1:" .. ctrl:sub(9)
	elseif ctrl:sub(1, 5) == "[::]:" then
		ctrl = "127.0.0.1:" .. ctrl:sub(6)
	end
	if not ctrl:match("^[%w%.%-:%[%]]+$") then return "" end
	return ctrl
end

local function read_singbox_ctrl()
	for _, path in ipairs({ "/etc/sing-box/config.json", "/var/run/homeproxy/sing-box-c.json" }) do
		local raw = read_all(path)
		if raw and raw ~= "" then
			local ok_, doc = pcall(jsonc.parse, raw)
			if ok_ and type(doc) == "table" and type(doc.experimental) == "table"
				and type(doc.experimental.clash_api) == "table" then
				local ca = doc.experimental.clash_api
				local ctrl = normalize_ctrl(ca.external_controller or "")
				if ctrl ~= "" then
					return ctrl, tostring(ca.secret or "")
				end
			end
		end
	end
	local hp_port = trim(sys.exec("uci -q get homeproxy.infra.clash_api_port 2>/dev/null") or "")
	local pnum = tonumber(hp_port)
	if pnum and pnum >= 1 and pnum <= 65535 then
		local hp_sec = trim(sys.exec("uci -q get homeproxy.infra.clash_api_secret 2>/dev/null") or "")
		return "127.0.0.1:" .. tostring(math.floor(pnum)), hp_sec
	end
	return "127.0.0.1:9090", ""
end

local function split_host_port(addr)
	addr = tostring(addr or "")
	if addr == "" then return "", 0 end
	local ip6, p6 = addr:match("^%[([^%]]+)%]:(%d+)$")
	if ip6 then return ip6, tonumber(p6) or 0 end
	local ip4, p4 = addr:match("^([^:]+):(%d+)$")
	if ip4 then return ip4, tonumber(p4) or 0 end
	return addr, 0
end

local function probe_engine()
	-- 1) Honk
	local hcode = http_code("http://127.0.0.1:9527/api/v1/groups", "", 1)
	if hcode ~= "000" then
		local secret = read_honk_secret()
		local clash_base = port_listening_9090() and "http://127.0.0.1:9090" or ""
		return {
			engine = "honk",
			label = "Honk",
			api = "http://127.0.0.1:9527",
			clash_api = clash_base,
			secret = secret,
			autodirect = (fs.access("/usr/sbin/zora-autodirect") ~= nil),
		}
	end

	-- 2) OpenClash
	local oc_en = trim(sys.exec("uci -q get openclash.config.enable 2>/dev/null") or "")
	local oc_port_s = trim(sys.exec("uci -q get openclash.config.cn_port 2>/dev/null") or "")
	local oc_port_n = tonumber(oc_port_s)
	local oc_port = (oc_port_n and oc_port_n >= 1 and oc_port_n <= 65535)
		and tostring(math.floor(oc_port_n)) or "9090"
	local oc_secret = trim(sys.exec("uci -q get openclash.config.dashboard_password 2>/dev/null") or "")
	local oc_base = "http://127.0.0.1:" .. oc_port
	local oc_proc = (trim(sys.exec("pidof clash 2>/dev/null") or "") ~= "")
		or (trim(sys.exec("pgrep -f openclash 2>/dev/null") or "") ~= "")
	local oc_init = (fs.access("/etc/init.d/openclash") ~= nil)
	local oc_code = http_code(oc_base .. "/proxies", oc_secret, 1)
	if oc_code ~= "000" and (oc_proc or (oc_en == "1" and oc_init)) then
		return {
			engine = "openclash",
			label = "OpenClash",
			api = oc_base,
			clash_api = oc_base,
			secret = oc_secret,
			autodirect = false,
		}
	end

	-- 3) sing-box / HomeProxy (must have sing-box running AND expose Clash API, unlike wg-home)
	local sb_pid = trim(sys.exec("pidof sing-box 2>/dev/null") or "")
	if sb_pid ~= "" then
		local ctrl, sb_secret = read_singbox_ctrl()
		if ctrl ~= "" then
			local sb_base = "http://" .. ctrl
			local c1 = http_code(sb_base .. "/proxies", sb_secret, 1)
			if c1 == "000" then
				c1 = http_code(sb_base .. "/version", sb_secret, 1)
			end
			if c1 ~= "000" then
				return {
					engine = "singbox",
					label = "sing-box",
					api = sb_base,
					clash_api = sb_base,
					secret = sb_secret,
					autodirect = false,
				}
			end
		end
	end

	-- 4) None
	return {
		engine = "none",
		label = "未启用",
		api = "",
		clash_api = "",
		secret = "",
		autodirect = false,
	}
end

function M.detect(force)
	local now = os.time()
	if not force then
		local cached = load_json_map(CACHE_FILE, function() return nil end)
		if cached and cached.ts and type(cached.info) == "table" and cached.info.engine then
			local age = now - (tonumber(cached.ts) or 0)
			if age >= 0 and age < CACHE_TTL then
				return cached.info
			end
		end
	end
	local info = probe_engine()
	save_json_map(CACHE_FILE, { ts = now, info = info })
	return info
end

local function check_is_direct(outbound, node)
	local ob = tostring(outbound or ""):lower()
	local nd = tostring(node or ""):lower()
	if ob == "direct" or ob == "autodirect" or nd == "direct" then return true end
	if ob == "d1rect" and (nd == "" or nd == "direct") then return true end
	return false
end

local function check_is_final(outbound, rule)
	local ob = tostring(outbound or ""):lower()
	if ob:find("final", 1, true) ~= nil then return true end
	local r = tostring(rule or "")
	if r == "Match" or r == "MATCH" or r == "Final" then return true end
	return false
end

local function load_honk_meta(info, force)
	local now = os.time()
	if not force and not D.read_all and _honk_meta_cache
		and (now - (_honk_meta_cache.ts or 0)) >= 0
		and (now - (_honk_meta_cache.ts or 0)) < HONK_META_TTL then
		return _honk_meta_cache
	end

	local node_by_id = {}
	local node_by_name = {}
	local node_id_by_name = {}
	local node_id_by_lower = {}
	local group_by_id = {}
	local group_by_name = {}
	local group_by_lower = {}

	local ndoc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
	if type(ndoc) == "table" and type(ndoc.nodes) == "table" then
		for _, n in ipairs(ndoc.nodes) do
			if type(n) == "table" and n.id and n.name and n.name ~= "" then
				local id = tostring(n.id)
				local name = tostring(n.name)
				node_by_id[id] = name
				node_by_name[name] = name
				node_id_by_name[name] = id
				node_id_by_lower[name:lower()] = id
			end
		end
	end

	local gdoc = fetch_json(info.api .. "/api/v1/groups", info.secret, 2)
	if type(gdoc) == "table" then
		local glist = type(gdoc.groups) == "table" and gdoc.groups or gdoc
		for _, g in ipairs(glist) do
			if type(g) == "table" and g.id and g.name and g.name ~= "" then
				local gid = tostring(g.id)
				local gname = tostring(g.name)
				group_by_id[gid] = g
				group_by_name[gname] = g
				group_by_lower[gname:lower()] = g
			end
		end
	end

	local meta = {
		ts = now,
		node_by_id = node_by_id,
		node_by_name = node_by_name,
		node_id_by_name = node_id_by_name,
		node_id_by_lower = node_id_by_lower,
		group_by_id = group_by_id,
		group_by_name = group_by_name,
		group_by_lower = group_by_lower,
	}
	if not D.read_all then
		_honk_meta_cache = meta
	end
	return meta
end

local function resolve_honk_member(meta, id, net, depth, visited)
	if not id or id == "" or depth > 8 then return "" end
	if visited[id] then return "" end
	visited[id] = true

	local nname = meta.node_by_id[id]
	if nname and nname ~= "" then
		return nname
	end
	local g = meta.group_by_id[id]
	if type(g) == "table" and type(g.selection) == "table" then
		local sel = g.selection
		local next_id = (net == "udp")
			and (sel.udp_member_id or sel.tcp_member_id)
			or (sel.tcp_member_id or sel.udp_member_id)
		if next_id and next_id ~= "" then
			return resolve_honk_member(meta, tostring(next_id), net, depth + 1, visited)
		end
	end
	return ""
end

local function resolve_honk_route(meta, c, net, cm)
	local node = (cm and cm.leaf) or ""
	local grp = (cm and cm.group) or ""
	local outbound = (c.outbound and c.outbound ~= "") and tostring(c.outbound) or grp

	local chain = type(c.chain) == "table" and c.chain or {}
	if outbound == "" and #chain > 0 then
		local g0 = meta.group_by_id[tostring(chain[1] or "")]
		if type(g0) == "table" and g0.name and g0.name ~= "" then
			outbound = tostring(g0.name)
		end
	end

	if node == "" and #chain > 0 then
		for i = #chain, 1, -1 do
			local cid = tostring(chain[i] or "")
			local nn = meta.node_by_id[cid]
			if nn and nn ~= "" then
				node = nn
				break
			end
		end
		if node == "" then
			node = resolve_honk_member(meta, tostring(chain[#chain] or ""), net, 0, {})
		end
	end

	if node == "" and outbound ~= "" then
		local g = meta.group_by_name[outbound] or meta.group_by_lower[outbound:lower()]
		if g and g.id then
			node = resolve_honk_member(meta, tostring(g.id), net, 0, {})
		elseif meta.node_by_name[outbound] then
			node = meta.node_by_name[outbound]
		end
	end

	if node:lower() == "block" then
		node = ""
	end
	return outbound, node
end

local function build_clash_map(clash_api, secret)
	local map = {}
	if not clash_api or clash_api == "" then return map end
	local doc = fetch_json(clash_api .. "/connections", secret, 3)
	if not doc then return map end
	for _, c in ipairs(doc.connections or {}) do
		local ch = c.chains or {}
		local m = c.metadata or {}
		local h = (m.host and m.host ~= "" and m.host)
			or (m.sniffHost and m.sniffHost ~= "" and m.sniffHost) or ""
		if (#ch > 0 or h ~= "") and m.sourceIP and m.destinationIP then
			local k = tostring(m.sourceIP) .. ":" .. tostring(tonumber(m.sourcePort) or 0)
				.. "|" .. tostring(m.destinationIP) .. ":" .. tostring(tonumber(m.destinationPort) or 0)
			map[k] = {
				leaf = tostring(ch[1] or ""),
				group = tostring(ch[#ch] or ""),
				host = h,
				rule = tostring(c.rule or ""),
			}
		end
	end
	return map
end

function M.fetch_connections(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {} end

	local out = {}
	if info.engine == "honk" then
		local doc = fetch_json(info.api .. "/api/v1/connections?limit=500&detail=full", info.secret, 3)
		if not doc then return out end
		local meta = load_honk_meta(info)
		local cmap = (info.clash_api and info.clash_api ~= "") and build_clash_map(info.clash_api, info.secret) or {}

		local function take_honk(c, default_net)
			local src_ip, src_port = split_host_port(c.src)
			local dst_ip, dst_port = split_host_port(c.dst)
			local net = tostring(c.network or default_net):lower()
			local k = src_ip .. ":" .. tostring(src_port) .. "|" .. dst_ip .. ":" .. tostring(dst_port)
			local cm = cmap[k]
			local outbound, node = resolve_honk_route(meta, c, net, cm)
			local domain = (c.domain and c.domain ~= "") and tostring(c.domain) or ((cm and cm.host) or "")
			local rule = (c.rule and tostring(c.rule)) or (cm and cm.rule) or ""
			local is_direct = check_is_direct(outbound, node)
			if is_direct and node:lower() == "direct" then
				node = ""
			end
			out[#out + 1] = {
				id = tostring(c.id or ""),
				src_ip = src_ip,
				src_port = src_port,
				dst_ip = dst_ip,
				dst_port = dst_port,
				network = net,
				domain = domain,
				outbound = outbound,
				node = node,
				up = tonumber(c.upload_bytes or 0) or 0,
				dn = tonumber(c.download_bytes or 0) or 0,
				is_direct = is_direct,
				is_final = check_is_final(outbound, rule),
			}
		end

		for _, c in ipairs(doc.tcp or {}) do take_honk(c, "tcp") end
		for _, c in ipairs(doc.udp or {}) do take_honk(c, "udp") end
		return out
	end

	-- OpenClash / sing-box (standard Clash /connections)
	local doc = fetch_json(info.clash_api .. "/connections", info.secret, 3)
	if not doc then return out end
	for _, c in ipairs(doc.connections or {}) do
		local m = c.metadata or {}
		local ch = c.chains or {}
		local node = tostring(ch[1] or "")
		local outbound = tostring(ch[#ch] or node or "")
		local domain = (m.host and m.host ~= "" and m.host)
			or (m.sniffHost and m.sniffHost ~= "" and m.sniffHost) or ""
		local rule = tostring(c.rule or "")
		out[#out + 1] = {
			id = tostring(c.id or ""),
			src_ip = tostring(m.sourceIP or ""),
			src_port = tonumber(m.sourcePort) or 0,
			dst_ip = tostring(m.destinationIP or ""),
			dst_port = tonumber(m.destinationPort) or 0,
			network = tostring(m.network or "tcp"):lower(),
			domain = tostring(domain),
			outbound = outbound,
			node = node,
			up = tonumber(c.upload or 0) or 0,
			dn = tonumber(c.download or 0) or 0,
			is_direct = check_is_direct(outbound, node),
			is_final = check_is_final(outbound, rule),
		}
	end
	return out
end

function M.probe_proxy_latency(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then
		return nil, "未启用代理内核"
	end

	-- Honk native API exposes real per-node health RTT (moving_avg_ms / avg10_ms / latency_ms);
	-- prefer active group selections so latency reflects real proxy egress rather than localhost API time.
	if info.engine == "honk" and info.api and info.api ~= "" then
		local ndoc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
		local gdoc = fetch_json(info.api .. "/api/v1/groups", info.secret, 2)
		if type(ndoc) == "table" and type(ndoc.nodes) == "table" then
			local node_by_id = {}
			local all_sum, all_cnt, all_first = 0, 0, ""
			for _, n in ipairs(ndoc.nodes) do
				if type(n) == "table" and n.name and n.name ~= "" then
					local name = tostring(n.name)
					local proto = n.protocol and tostring(n.protocol) or ""
					if name ~= "block" and name ~= "direct"
						and proto:lower() ~= "block" and proto:lower() ~= "direct" then
						local lat, st = nil, ""
						if type(n.health) == "table" and type(n.health[1]) == "table" then
							local h1 = n.health[1]
							local raw_ms = tonumber(h1.moving_avg_ms)
								or tonumber(h1.avg10_ms)
								or tonumber(h1.latency_ms)
							if raw_ms and raw_ms > 0 then
								lat = math.floor(raw_ms * 10 + 0.5) / 10
							end
							if h1.state ~= nil then st = tostring(h1.state):lower() end
						end
						local healthy = (lat ~= nil) and (st == "" or (st ~= "unhealthy" and st ~= "dead" and st ~= "down"))
						if n.id and tostring(n.id) ~= "" then
							node_by_id[tostring(n.id)] = { name = name, ms = lat, healthy = healthy }
						end
						if healthy then
							all_sum = all_sum + lat
							all_cnt = all_cnt + 1
							if all_first == "" then all_first = name end
						end
					end
				end
			end

			local group_by_id = {}
			local glist = (type(gdoc) == "table" and (type(gdoc.groups) == "table" and gdoc.groups or gdoc)) or {}
			for _, g in ipairs(glist) do
				if type(g) == "table" and g.id and tostring(g.id) ~= "" then
					group_by_id[tostring(g.id)] = g
				end
			end

			local function resolve_leaf_id(id, depth, visited)
				if not id or id == "" or depth > 8 or visited[id] then return nil end
				visited[id] = true
				if node_by_id[id] then return id end
				local g = group_by_id[id]
				if type(g) == "table" and type(g.selection) == "table" then
					local nxt = g.selection.tcp_member_id or g.selection.udp_member_id
					if nxt and tostring(nxt) ~= "" then
						return resolve_leaf_id(tostring(nxt), depth + 1, visited)
					end
				end
				return nil
			end

			local sel_sum, sel_cnt, sel_first, seen_sel = 0, 0, "", {}
			for _, g in ipairs(glist) do
				if type(g) == "table" and type(g.selection) == "table" then
					local sid = g.selection.tcp_member_id or g.selection.udp_member_id
					if sid and tostring(sid) ~= "" then
						local leaf_id = resolve_leaf_id(tostring(sid), 0, {})
						if leaf_id and not seen_sel[leaf_id] then
							seen_sel[leaf_id] = true
							local rec = node_by_id[leaf_id]
							if rec and rec.healthy and rec.ms then
								sel_sum = sel_sum + rec.ms
								sel_cnt = sel_cnt + 1
								if sel_first == "" then sel_first = rec.name end
							end
						end
					end
				end
			end

			if sel_cnt > 0 then
				local avg = math.floor((sel_sum / sel_cnt) * 10 + 0.5) / 10
				return avg, (sel_cnt == 1) and sel_first or "Honk nodes"
			elseif all_cnt > 0 then
				local avg = math.floor((all_sum / all_cnt) * 10 + 0.5) / 10
				return avg, (all_cnt == 1) and all_first or "Honk nodes"
			end
		end
	end

	local target = (info.clash_api ~= "" and (info.clash_api .. "/proxies"))
		or (info.api .. "/api/v1/groups")
	local tmp = "/tmp/zora-proxy-lat." .. tostring(nixio.getpid()) .. ".json"
	local hdr = ""
	if info.secret and info.secret ~= "" then
		hdr = "-H " .. shq("Authorization: Bearer " .. info.secret) .. " "
	end
	local stat = trim(sys.exec(string.format(
		"curl -s -m 2 %s%s -o %s -w '%%{http_code} %%{time_total}' 2>/dev/null",
		hdr, shq(target), shq(tmp))) or "")
	local raw = read_all(tmp) or ""
	os.remove(tmp)

	local code, tstr = stat:match("^(%d%d%d)%s+([%d%.]+)$")
	if not code or code == "000" then
		return nil, "代理 API 无响应"
	end
	local api_ms = math.floor((tonumber(tstr) or 0) * 10000 + 0.5) / 10
	if api_ms < 0.1 then api_ms = 0.1 end

	local node_sum, node_cnt, active_node = 0, 0, ""
	if raw ~= "" then
		local ok_, doc = pcall(jsonc.parse, raw)
		if ok_ and type(doc) == "table" and type(doc.proxies) == "table" then
			local proxies = doc.proxies
			for _, g in pairs(proxies) do
				if type(g) == "table" and g.now and g.now ~= "" then
					local leaf = proxies[g.now]
					if type(leaf) == "table" and type(leaf.history) == "table" and #leaf.history > 0 then
						local last = leaf.history[#leaf.history]
						local d = type(last) == "table" and tonumber(last.delay) or 0
						if d and d > 0 then
							node_sum = node_sum + d
							node_cnt = node_cnt + 1
							if active_node == "" then active_node = tostring(g.now) end
						end
					end
				end
			end
		end
	end

	local avg_node_ms = node_cnt > 0 and (math.floor((node_sum / node_cnt) * 10 + 0.5) / 10) or nil
	if avg_node_ms then
		local label = (node_cnt == 1 and active_node ~= "") and active_node or "Proxy nodes"
		return avg_node_ms, label
	end
	return api_ms, "Proxy API"
end

function M.fetch_nodes_health(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then
		return {}, {}
	end

	local now = os.time()
	if _health_cache and _health_cache.engine == info.engine
		and (now - (_health_cache.ts or 0)) >= 0
		and (now - (_health_cache.ts or 0)) < HEALTH_CACHE_TTL then
		return _health_cache.by_name, _health_cache.nodes
	end

	local by_name = {}
	local nodes = {}

	local function add_node(name, protocol, latency_ms, state)
		if not name or name == "" then return end
		local existing = by_name[name]
		if existing then
			if (not existing.latency_ms) and latency_ms then existing.latency_ms = latency_ms end
			if (not existing.protocol or existing.protocol == "") and protocol and protocol ~= "" then existing.protocol = protocol end
			if (not existing.state or existing.state == "") and state and state ~= "" then existing.state = state end
			return
		end
		local rec = {
			latency_ms = latency_ms,
			protocol = (protocol and protocol ~= "") and protocol or nil,
			state = (state and state ~= "") and state or nil,
		}
		by_name[name] = rec
		nodes[#nodes + 1] = {
			name = name,
			protocol = rec.protocol,
			latency_ms = rec.latency_ms,
			state = rec.state,
		}
	end

	if info.engine == "honk" and info.api ~= "" then
		local doc = fetch_json(info.api .. "/api/v1/nodes", info.secret, 2)
		if type(doc) == "table" and type(doc.nodes) == "table" then
			for _, n in ipairs(doc.nodes) do
				if type(n) == "table" and n.name and n.name ~= "" then
					local name = tostring(n.name)
					local proto = n.protocol and tostring(n.protocol) or ""
					if name ~= "block" and name ~= "direct" and proto:lower() ~= "block" and proto:lower() ~= "direct" then
						local lat = nil
						local st = nil
						if type(n.health) == "table" and type(n.health[1]) == "table" then
							local h1 = n.health[1]
							local raw_ms = tonumber(h1.moving_avg_ms)
								or tonumber(h1.avg10_ms)
								or tonumber(h1.latency_ms)
							if raw_ms and raw_ms > 0 then
								lat = math.floor(raw_ms * 10 + 0.5) / 10
							end
							if h1.state ~= nil and tostring(h1.state) ~= "" then
								st = tostring(h1.state)
							end
						end
						add_node(name, proto, lat, st)
					end
				end
			end
		end
		if info.clash_api ~= "" and (#nodes == 0 or port_listening_9090()) then
			local cdoc = fetch_json(info.clash_api .. "/proxies", info.secret, 2)
			if type(cdoc) == "table" and type(cdoc.proxies) == "table" then
				local pnames = {}
				for pname in pairs(cdoc.proxies) do pnames[#pnames + 1] = tostring(pname) end
				table.sort(pnames)
				for _, pname in ipairs(pnames) do
					local p = cdoc.proxies[pname]
					if type(p) == "table" and pname ~= "" and pname ~= "block" and pname ~= "DIRECT" and pname ~= "REJECT" then
						local ptype = tostring(p.type or "")
						if not CLASH_SKIP_TYPES[ptype] and not p.all then
							local lat = nil
							if type(p.history) == "table" and #p.history > 0 then
								local last = p.history[#p.history]
								local d = type(last) == "table" and tonumber(last.delay) or nil
								if d and d > 0 then
									lat = math.floor(d * 10 + 0.5) / 10
								end
							end
							add_node(pname, ptype, lat, lat and "healthy" or nil)
						end
					end
				end
			end
		end
	elseif (info.engine == "openclash" or info.engine == "singbox") and info.clash_api ~= "" then
		local cdoc = fetch_json(info.clash_api .. "/proxies", info.secret, 2)
		if type(cdoc) == "table" and type(cdoc.proxies) == "table" then
			local pnames = {}
			for pname in pairs(cdoc.proxies) do pnames[#pnames + 1] = tostring(pname) end
			table.sort(pnames)
			for _, pname in ipairs(pnames) do
				local p = cdoc.proxies[pname]
				if type(p) == "table" and pname ~= "" and pname ~= "DIRECT" and pname ~= "REJECT" and pname ~= "block" then
					local ptype = tostring(p.type or "")
					if not CLASH_SKIP_TYPES[ptype] and not p.all then
						local lat = nil
						if type(p.history) == "table" and #p.history > 0 then
							local last = p.history[#p.history]
							local d = type(last) == "table" and tonumber(last.delay) or nil
							if d and d > 0 then
								lat = math.floor(d * 10 + 0.5) / 10
							end
						end
						add_node(pname, ptype, lat, lat and "healthy" or nil)
					end
				end
			end
		end
	end

	for _, item in ipairs(nodes) do
		local rec = by_name[item.name]
		if rec then
			item.latency_ms = rec.latency_ms
			item.protocol = rec.protocol
			item.state = rec.state
		end
	end

	_health_cache = {
		ts = now,
		engine = info.engine,
		by_name = by_name,
		nodes = nodes,
	}
	return by_name, nodes
end

function M.fetch_group_now(info)
	info = info or M.detect(false)
	if not info or info.engine == "none" then return {} end

	local out = {}
	if info.engine == "honk" and info.api and info.api ~= "" then
		local meta = load_honk_meta(info, false)
		for gname, g in pairs(meta.group_by_name) do
			if type(g) == "table" and type(g.selection) == "table" then
				local sel_id = g.selection.tcp_member_id or g.selection.udp_member_id
				if sel_id and tostring(sel_id) ~= "" then
					local sid = tostring(sel_id)
					local leaf = resolve_honk_member(meta, sid, "tcp", 0, {})
					if leaf ~= "" then
						out[gname] = leaf
					elseif type(meta.group_by_id[sid]) == "table" and meta.group_by_id[sid].name then
						out[gname] = tostring(meta.group_by_id[sid].name)
					end
				end
			end
		end
		return out
	end

	if info.clash_api and info.clash_api ~= "" then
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
					local gn = tostring(gname)
					local first = tostring(p.now)
					local leaf = resolve_clash_now(first, 0, { [gn] = true })
					out[gn] = leaf ~= "" and leaf or first
				end
			end
		end
	end
	return out
end

local function parse_api_error(resp, code)
	if resp and resp ~= "" then
		local ok_, doc = pcall(jsonc.parse, resp)
		if ok_ and type(doc) == "table" then
			local m = doc.error or doc.message
			if type(m) == "table" and m.message then m = m.message end
			if type(m) == "string" and m ~= "" then return m end
		end
		if #resp <= 160 then return resp end
	end
	return "HTTP " .. tostring(code or "000")
end

local function select_via_clash(clash_api, secret, gname, nname)
	local url = clash_api .. "/proxies/" .. url_encode(gname)
	local code, resp = put_json(url, secret, { name = nname }, 3)
	if code == "200" or code == "204" then
		M.invalidate_meta()
		return true, "ok"
	end
	return false, parse_api_error(resp, code)
end

function M.select_node(info, group_name, node_name)
	if type(group_name) ~= "string" or type(node_name) ~= "string" then
		return false, "invalid group or node"
	end
	local gname = trim(group_name)
	local nname = trim(node_name)
	if gname == "" or #gname > 128 or gname:find("[\r\n%z]") then
		return false, "invalid group"
	end
	if nname == "" or #nname > 128 or nname:find("[\r\n%z]") then
		return false, "invalid node"
	end

	info = info or M.detect(false)
	if not info or info.engine == "none" then
		return false, "proxy engine not running"
	end

	if info.engine == "honk" then
		if info.api and info.api ~= "" then
			local meta = load_honk_meta(info, true)
			local grp = meta.group_by_name[gname] or meta.group_by_lower[gname:lower()]
			if not grp or not grp.id then
				if info.clash_api and info.clash_api ~= "" then
					return select_via_clash(info.clash_api, info.secret, gname, nname)
				end
				return false, "group not found: " .. gname
			end
			local gid = tostring(grp.id)
			local member_id = meta.node_id_by_name[nname] or meta.node_id_by_lower[nname:lower()]
			if not member_id then
				local ng = meta.group_by_name[nname] or meta.group_by_lower[nname:lower()]
				if ng and ng.id then
					member_id = tostring(ng.id)
				end
			end
			if not member_id then
				local gdetail = fetch_json(info.api .. "/api/v1/groups/" .. url_encode(gid), info.secret, 2)
				if type(gdetail) == "table" and type(gdetail.members) == "table" then
					local nlow = nname:lower()
					for _, mem in ipairs(gdetail.members) do
						if type(mem) == "table" and mem.id and mem.name then
							local mn = tostring(mem.name)
							if mn == nname or mn:lower() == nlow then
								member_id = tostring(mem.id)
								break
							end
						end
					end
				end
			end
			if not member_id or member_id == "" then
				if info.clash_api and info.clash_api ~= "" then
					return select_via_clash(info.clash_api, info.secret, gname, nname)
				end
				return false, "node not found: " .. nname
			end
			local url = info.api .. "/api/v1/groups/" .. url_encode(gid) .. "/selection"
			local code, resp = put_json(url, info.secret, { member_id = member_id, network = "both" }, 3)
			if code == "200" or code == "204" then
				M.invalidate_meta()
				return true, "ok"
			end
			if code == "000" and info.clash_api and info.clash_api ~= "" then
				return select_via_clash(info.clash_api, info.secret, gname, nname)
			end
			return false, parse_api_error(resp, code)
		elseif info.clash_api and info.clash_api ~= "" then
			return select_via_clash(info.clash_api, info.secret, gname, nname)
		end
		return false, "honk api unavailable"
	end

	if info.clash_api and info.clash_api ~= "" then
		return select_via_clash(info.clash_api, info.secret, gname, nname)
	end
	return false, "clash api unavailable"
end

return M
