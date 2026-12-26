-- zora/modules.lua — Capability discovery & 7 boutique console modules
--
-- Pure Lua 5.1 (no bitwise ops, zero flash churn on hot probes,
-- PID-scoped temp files, atomic writes via zora.json).

local sys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"

local M = {}
local D = {}

local PATHS = {
	CAPS_CACHE   = "/tmp/zora-caps-cache.json",
	DNS_IPS      = "/tmp/zora-dns-ips.json",
	WAN_PULSE    = "/tmp/zora-wan-pulse.json",
	WAN_TARGET   = "/tmp/zora-wan-target.json",
	LAN_CACHE    = "/tmp/zora-lan.json",
	AUTODIR_DRY  = "/tmp/zora-autodirect-dry.log",
}

local function sdir()
	return D.STATE_DIR or "/etc/zora"
end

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

local function ok(tbl)
	if D.ok then return D.ok(tbl) end
	tbl = tbl or {}
	tbl.success = true
	tbl.running = true
	return tbl
end

local function err(msg)
	if D.err then return D.err(msg) end
	return { success = false, running = true, error = msg }
end

local function get_proxy()
	if D.proxy then return D.proxy end
	local pm = require "zora.proxy"
	pm.setup({
		shq = shq,
		read_all = read_all,
		trim = trim,
		load_json_map = load_json_map,
		save_json_map = save_json_map,
	})
	D.proxy = pm
	return pm
end

function M.setup(deps)
	D = deps or {}
end

local function is_private_or_special(ip)
	if not ip or ip == "" then return true end
	local a, b = ip:match("^(%d+)%.(%d+)%.")
	a, b = tonumber(a), tonumber(b)
	if not a or not b then return true end
	if a == 10 or a == 127 or a == 0 then return true end
	if a == 192 and b == 168 then return true end
	if a == 172 and b >= 16 and b <= 31 then return true end
	if a == 100 and b >= 64 and b <= 127 then return true end
	if a == 169 and b == 254 then return true end
	if a >= 224 then return true end
	return false
end

local function get_lan_info(now)
	now = now or os.time()
	local c = load_json_map(PATHS.LAN_CACHE, function() return nil end)
	if c and c.ts and (now - (tonumber(c.ts) or 0)) < 60 and c.ip and c.prefix then
		return c.ip, c.prefix
	end
	local ip = trim(sys.exec("uci -q get network.lan.ipaddr 2>/dev/null") or "")
	ip = ip:match("(%d+%.%d+%.%d+%.%d+)")
	if not ip then
		local out = sys.exec("ip -4 addr show dev br-lan 2>/dev/null") or ""
		ip = out:match("inet%s+(%d+%.%d+%.%d+%.%d+)") or "192.168.1.1"
	end
	local p = ip:match("^(%d+%.%d+%.%d+%.)") or "192.168.1."
	save_json_map(PATHS.LAN_CACHE, { ts = now, ip = ip, prefix = p })
	return ip, p
end

local function split_fields(line, sep)
	local out = {}
	for v in (tostring(line or "") .. sep):gmatch("([^" .. sep .. "]*)" .. sep) do
		out[#out + 1] = v
	end
	return out
end

local function geo_country(ip)
	if not D.geo_lookup or not ip or ip == "" then return "" end
	if ip:find(":", 1, true) or is_private_or_special(ip) then return "" end
	local g = D.geo_lookup(ip)
	if not g or g == "" or g:match("^Reserved") then return "" end
	local parts = split_fields(g, "|")
	local iso = trim(parts[5] or "")
	if iso ~= "" and iso ~= "0" then return iso end
	local country = trim(parts[1] or "")
	if country ~= "" and country ~= "0" then return country end
	return ""
end

local function valid_domain_token(t)
	if type(t) ~= "string" then return false end
	if #t < 1 or #t > 128 then return false end
	if t:find("..", 1, true) then return false end
	if t:match("^[A-Za-z0-9]$") then return true end
	if t:match("^[A-Za-z0-9][A-Za-z0-9%.%-]*[A-Za-z0-9]$") then return true end
	return false
end

local function valid_safe_target(t)
	if type(t) ~= "string" then return false end
	if #t < 1 or #t > 128 then return false end
	if t:find("[%s%c\"';{}]") then return false end
	return true
end

local function is_finite_num(v)
	local n = tonumber(v)
	if not n or n ~= n or n >= math.huge or n <= -math.huge then return nil end
	return n
end

-- ---------- 1. Capability Discovery ----------

local function probe_shell_caps(force)
	local now = os.time()
	if not force then
		local c = load_json_map(PATHS.CAPS_CACHE, function() return nil end)
		if c and c.ts then
			local age = now - (tonumber(c.ts) or 0)
			if age >= 0 and age < 30 then
				return c
			end
		end
	end
	local qosmate = (sys.call("nft list table inet dscptag >/dev/null 2>&1") == 0)
	local wg_home = (trim(sys.exec("pidof sing-box 2>/dev/null") or "") ~= "")
		or (fs.access("/etc/wg-home/config.json") ~= nil)
	local lucky = (trim(sys.exec("pidof lucky 2>/dev/null") or "") ~= "")
	local has_tcpdump = (sys.call("command -v tcpdump >/dev/null 2>&1") == 0)
	local tcpdump_running = has_tcpdump and (trim(sys.exec("pidof tcpdump 2>/dev/null") or "") ~= "")
	local res = {
		ts = now,
		qosmate = qosmate,
		wg_home = wg_home,
		lucky = lucky,
		has_tcpdump = has_tcpdump,
		tcpdump_running = tcpdump_running,
	}
	save_json_map(PATHS.CAPS_CACHE, res)
	return res
end

function M.capabilities(force)
	local p = get_proxy().detect(force)
	local sc = probe_shell_caps(force)

	local autodirect = (p.engine == "honk" and fs.access("/usr/sbin/zora-autodirect") ~= nil)
	local autodirect_reason = ""
	if p.engine == "none" then
		autodirect_reason = "未检测到 Honk / OpenClash / sing-box 代理内核"
	elseif p.engine ~= "honk" then
		autodirect_reason = "AutoDirect 自动写入仅支持 Honk 规则源，当前为 " .. tostring(p.label or p.engine) .. "（仅提供兜底观测）"
	elseif not autodirect then
		autodirect_reason = "未安装 /usr/sbin/zora-autodirect"
	end

	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	local has_dnslearn = (fs.access("/usr/sbin/zora-dnslearn") ~= nil)
	local dns_ips_ok = (fs.access(PATHS.DNS_IPS) ~= nil)
	local dns_learn = false
	local dns_learn_reason = ""
	if feat and feat.dns_learn == false then
		dns_learn_reason = "被动 DNS 学习已在功能模块中关闭"
	elseif not sc.has_tcpdump then
		dns_learn_reason = "tcpdump 未安装，被动 DNS 学习未启用"
	elseif not has_dnslearn then
		dns_learn_reason = "zora-dnslearn 未安装，被动 DNS 学习未启用"
	else
		dns_learn = (sc.tcpdump_running or dns_ips_ok) and true or false
		if not dns_learn then
			dns_learn_reason = "被动 DNS 学习进程未运行"
		end
	end

	local domain_log = (trim(sys.exec("uci -q get dhcp.@dnsmasq[0].logqueries 2>/dev/null") or "") == "1")
	local mem_kb = 0
	local mf = io.open("/proc/meminfo", "r")
	if mf then
		local first = mf:read("*l") or ""
		mf:close()
		mem_kb = tonumber(first:match("(%d+)")) or 0
	end
	local mem_mb = math.floor(mem_kb / 1024)

	return {
		proxy_engine = p.engine,
		proxy_label = p.label,
		proxy_active = (p.engine ~= "none"),
		autodirect = autodirect,
		autodirect_reason = autodirect_reason,
		dns_learn = dns_learn,
		dns_learn_reason = dns_learn_reason,
		domain_log = domain_log,
		qosmate = sc.qosmate and true or false,
		wg_home = sc.wg_home and true or false,
		lucky = sc.lucky and true or false,
		features = feat,
		mem_total_mb = mem_mb,
		recommend_full = (feat and feat.profile == "light" and mem_mb >= 512) and true or false,
	}
end

-- ---------- 2. Module #1: Proxy Quota & Node Ledger ----------

local NON_PROXY_OB = {
	[""] = true,
	direct = true,
	d1rect = true,
	autodirect = true,
	block = true,
	reject = true,
	dns = true,
	pass = true,
}

local function is_non_proxy_ob(name)
	return NON_PROXY_OB[tostring(name or ""):lower()] == true
end

local function budget_file()
	return sdir() .. "/proxy_budget.json"
end

local function load_budgets()
	local b = load_json_map(budget_file(), function() return { nodes = {}, groups = {} } end)
	if type(b.nodes) ~= "table" then b.nodes = {} end
	if type(b.groups) ~= "table" then b.groups = {} end
	return b
end

local function top_host_list(hmap, limit)
	local arr = {}
	for host, bytes in pairs(hmap or {}) do
		local b = tonumber(bytes) or 0
		if b > 0 then arr[#arr + 1] = { host = host, bytes = b } end
	end
	table.sort(arr, function(a, b) return a.bytes > b.bytes end)
	local out = {}
	for i = 1, math.min(limit or 5, #arr) do out[i] = arr[i] end
	return out
end

local function top_key(m)
	local best_k, best_v = "", -1
	for k, v in pairs(m or {}) do
		local n = tonumber(v) or 0
		if n > best_v then best_k, best_v = k, n end
	end
	return best_k
end

local function fetch_active_proxy_entities(caps)
	local ag, an = {}, {}
	if not caps or not caps.proxy_active then return ag, an, false, false end
	local pm = get_proxy()
	local info = pm.detect and pm.detect(false) or nil
	if not info or info.engine == "none" then return ag, an, false, false end

	local gnow_leaves = {}
	if pm.fetch_group_now then
		local ok_g, gnow = pcall(pm.fetch_group_now, info)
		if ok_g and type(gnow) == "table" then
			for gname, leaf in pairs(gnow) do
				local gs = tostring(gname or "")
				if gs ~= "" and not is_non_proxy_ob(gs) then
					ag[gs] = true
				end
				local ls = tostring(leaf or "")
				if ls ~= "" and not is_non_proxy_ob(ls) then
					gnow_leaves[ls] = true
				end
			end
		end
	end
	if pm.fetch_nodes_health then
		local ok_n, by_name = pcall(pm.fetch_nodes_health, info)
		if ok_n and type(by_name) == "table" then
			for nname in pairs(by_name) do
				local ns = tostring(nname or "")
				if ns ~= "" and not is_non_proxy_ob(ns) then
					an[ns] = true
				end
			end
		end
	end
	for ls in pairs(gnow_leaves) do
		if not ag[ls] then
			an[ls] = true
		end
	end
	return ag, an, (next(ag) ~= nil), (next(an) ~= nil)
end

local function normalize_ledger_range(range)
	local r = trim(tostring(range or "")):lower()
	if r == "today" or r == "yesterday" or r == "7d" or r == "month" or r == "total" then
		return r
	end
	return "total"
end

local function build_proxyledger(caps, range, show_stale)
	local rng = normalize_ledger_range(range)
	local include_stale = (show_stale == true or show_stale == "1" or show_stale == 1 or show_stale == "true")

	if not caps.proxy_active then
		return ok({
			available = false,
			engine = "none",
			reason = "未检测到 Honk / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗",
			range = rng,
			show_stale = include_stale,
			stale_groups = 0,
			stale_nodes = 0,
			stale_count = 0,
			groups = {},
			nodes = {},
			hosts = {},
			budgets = {},
		})
	end

	local appstat_path = D.APPSTAT_FILE or (sdir() .. "/appstats.json")
	local st = load_json_map(appstat_path, function() return {} end)
	local budgets = load_budgets()
	local active_g, active_n, has_live_g, has_live_n = fetch_active_proxy_entities(caps)

	-- Count stale / non-proxy entries across the lifetime store so user can prune with 1 click
	local all_g_keys, all_n_keys = {}, {}
	for k in pairs(st.proxy or {}) do all_g_keys[k] = true end
	for k in pairs(st.node or {}) do all_n_keys[k] = true end
	for _, pd in pairs(st.pdays or {}) do
		if type(pd) == "table" then
			for k in pairs(pd.g or {}) do all_g_keys[k] = true end
			for k in pairs(pd.n or {}) do all_n_keys[k] = true end
		end
	end
	for k in pairs(budgets.groups or {}) do all_g_keys[k] = true end
	for k in pairs(budgets.nodes or {}) do all_n_keys[k] = true end

	local stale_groups, stale_nodes = 0, 0
	for k in pairs(all_g_keys) do
		if is_non_proxy_ob(k) or (has_live_g and not active_g[k]) then
			stale_groups = stale_groups + 1
		end
	end
	for k in pairs(all_n_keys) do
		if is_non_proxy_ob(k) or (has_live_n and not active_n[k]) then
			stale_nodes = stale_nodes + 1
		end
	end

	-- Select data source for requested range
	local g_map, n_map, ph_map
	if rng == "total" then
		g_map = type(st.proxy) == "table" and st.proxy or {}
		n_map = type(st.node) == "table" and st.node or {}
		ph_map = type(st.ph) == "table" and st.ph or {}
	else
		g_map, n_map, ph_map = {}, {}, {}
		local now = (D.now_fn and D.now_fn()) or os.time()
		local today = os.date("%Y-%m-%d", now)
		local yesterday = os.date("%Y-%m-%d", now - 86400)
		local month_pfx = os.date("%Y-%m-", now)
		local days_7d = {}
		if rng == "7d" then
			for i = 0, 6 do
				days_7d[os.date("%Y-%m-%d", now - i * 86400)] = true
			end
		end
		for d, pd in pairs(st.pdays or {}) do
			if type(d) == "string" and type(pd) == "table" then
				local match = (rng == "today" and d == today)
					or (rng == "yesterday" and d == yesterday)
					or (rng == "7d" and days_7d[d] == true)
					or (rng == "month" and d:sub(1, 8) == month_pfx)
				if match then
					for g, v in pairs(pd.g or {}) do
						g_map[g] = (g_map[g] or 0) + (tonumber(v) or 0)
					end
					for n, v in pairs(pd.n or {}) do
						n_map[n] = (n_map[n] or 0) + (tonumber(v) or 0)
					end
					for host, e0 in pairs(pd.h or {}) do
						if type(e0) == "table" then
							local dst = ph_map[host]
							if not dst then
								dst = { b = 0, g = {}, n = {} }
								ph_map[host] = dst
							end
							local hb = tonumber(e0.b) or 0
							dst.b = dst.b + hb
							if type(e0.g) == "table" then
								for g, gb in pairs(e0.g) do
									dst.g[g] = (dst.g[g] or 0) + (tonumber(gb) or 0)
								end
							elseif type(e0.g) == "string" and e0.g ~= "" then
								dst.g[e0.g] = (dst.g[e0.g] or 0) + hb
							end
							if type(e0.n) == "table" then
								for n, nb in pairs(e0.n) do
									dst.n[n] = (dst.n[n] or 0) + (tonumber(nb) or 0)
								end
							elseif type(e0.n) == "string" and e0.n ~= "" then
								dst.n[e0.n] = (dst.n[e0.n] or 0) + hb
							end
						end
					end
				end
			end
		end
	end

	local group_hosts, node_hosts, hosts_list = {}, {}, {}
	for host, e0 in pairs(ph_map) do
		if type(e0) == "table" then
			local hb = tonumber(e0.b) or 0
			local raw_g = type(e0.g) == "table" and e0.g
				or (type(e0.g) == "string" and e0.g ~= "" and { [e0.g] = hb } or {})
			local raw_n = type(e0.n) == "table" and e0.n
				or (type(e0.n) == "string" and e0.n ~= "" and { [e0.n] = hb } or {})

			local clean_g, clean_n = {}, {}
			local clean_g_sum, has_raw_g = 0, false
			for g, gb in pairs(raw_g) do
				has_raw_g = true
				if not is_non_proxy_ob(g) then
					local v = tonumber(gb) or 0
					if v > 0 then
						clean_g[g] = v
						clean_g_sum = clean_g_sum + v
						group_hosts[g] = group_hosts[g] or {}
						group_hosts[g][host] = (group_hosts[g][host] or 0) + v
					end
				end
			end
			for n, nb in pairs(raw_n) do
				if not is_non_proxy_ob(n) then
					local v = tonumber(nb) or 0
					if v > 0 then
						clean_n[n] = v
						node_hosts[n] = node_hosts[n] or {}
						node_hosts[n][host] = (node_hosts[n][host] or 0) + v
					end
				end
			end
			local eff_hb = has_raw_g and clean_g_sum or hb
			if eff_hb > 0 then
				hosts_list[#hosts_list + 1] = {
					host = host,
					bytes = eff_hb,
					group = top_key(clean_g),
					node = top_key(clean_n),
				}
			end
		end
	end

	table.sort(hosts_list, function(a, b) return a.bytes > b.bytes end)
	local top_hosts = {}
	for i = 1, math.min(30, #hosts_list) do top_hosts[i] = hosts_list[i] end

	local groups = {}
	for name, raw_b in pairs(g_map) do
		if not is_non_proxy_ob(name) then
			local bytes = tonumber(raw_b) or 0
			local is_act = (not has_live_g) or (active_g[name] == true)
			if include_stale or is_act then
				local cfg = budgets.groups[name]
				local mult = (type(cfg) == "table" and tonumber(cfg.mult)) or 1
				local limit_gb = (type(cfg) == "table" and tonumber(cfg.limit_gb)) or 0
				groups[#groups + 1] = {
					name = name,
					bytes = bytes,
					mult = mult,
					effective_bytes = math.floor(bytes * mult),
					limit_gb = limit_gb,
					active = is_act,
					top_hosts = top_host_list(group_hosts[name], 5),
				}
			end
		end
	end
	table.sort(groups, function(a, b)
		if a.effective_bytes ~= b.effective_bytes then return a.effective_bytes > b.effective_bytes end
		return a.name < b.name
	end)

	local nodes = {}
	for name, raw_b in pairs(n_map) do
		if not is_non_proxy_ob(name) then
			local bytes = tonumber(raw_b) or 0
			local is_act = (not has_live_n) or (active_n[name] == true)
			if include_stale or is_act then
				local cfg = budgets.nodes[name]
				local mult = (type(cfg) == "table" and tonumber(cfg.mult)) or 1
				local limit_gb = (type(cfg) == "table" and tonumber(cfg.limit_gb)) or 0
				nodes[#nodes + 1] = {
					name = name,
					bytes = bytes,
					mult = mult,
					effective_bytes = math.floor(bytes * mult),
					limit_gb = limit_gb,
					active = is_act,
					top_hosts = top_host_list(node_hosts[name], 5),
				}
			end
		end
	end
	table.sort(nodes, function(a, b)
		if a.effective_bytes ~= b.effective_bytes then return a.effective_bytes > b.effective_bytes end
		return a.name < b.name
	end)

	return ok({
		available = true,
		engine = caps.proxy_engine,
		engine_label = caps.proxy_label,
		range = rng,
		show_stale = include_stale,
		stale_groups = stale_groups,
		stale_nodes = stale_nodes,
		stale_count = stale_groups + stale_nodes,
		groups = groups,
		nodes = nodes,
		hosts = top_hosts,
		budgets = budgets,
	})
end

function M.proxyledger(range, show_stale)
	return build_proxyledger(M.capabilities(false), range, show_stale)
end

function M.proxyledgerprune(mode)
	mode = trim(tostring(mode or "")):lower()
	if mode ~= "stale" and mode ~= "all" then
		return err("mode must be stale or all")
	end

	local appstat_path = D.APPSTAT_FILE or (sdir() .. "/appstats.json")
	local lk = jsonm.lock(appstat_path, 5)
	if not lk then return err("busy") end

	local st = load_json_map(appstat_path, function() return {} end)
	local removed_groups, removed_nodes, removed_hosts, removed_budgets = 0, 0, 0, 0

	if mode == "all" then
		for _ in pairs(st.proxy or {}) do removed_groups = removed_groups + 1 end
		for _ in pairs(st.node or {}) do removed_nodes = removed_nodes + 1 end
		for _ in pairs(st.ph or {}) do removed_hosts = removed_hosts + 1 end
		st.proxy = {}
		st.node = {}
		st.ph = {}
		st.pdays = {}
		local saved = save_json_map(appstat_path, st)
		jsonm.unlock(lk)
		if not saved then return err("cannot save appstats") end
		return ok({
			ok = true,
			mode = "all",
			removed = removed_groups + removed_nodes,
			removed_groups = removed_groups,
			removed_nodes = removed_nodes,
			removed_hosts = removed_hosts,
		})
	end

	-- mode == "stale": remove non-proxy outbounds and any group/node not active in live engine
	local caps = M.capabilities(false)
	local active_g, active_n, has_live_g, has_live_n = fetch_active_proxy_entities(caps)
	local function stale_g(k)
		return is_non_proxy_ob(k) or (has_live_g and not active_g[k])
	end
	local function stale_n(k)
		return is_non_proxy_ob(k) or (has_live_n and not active_n[k])
	end

	local function prune_ph_map(ph_tbl)
		if type(ph_tbl) ~= "table" then return end
		local rm_h = {}
		for host, e in pairs(ph_tbl) do
			if type(e) == "table" then
				if type(e.g) == "table" then
					local rm = {}
					for g in pairs(e.g) do if stale_g(g) then rm[#rm + 1] = g end end
					for _, g in ipairs(rm) do e.g[g] = nil end
				elseif type(e.g) == "string" and stale_g(e.g) then
					e.g = {}
				end
				if type(e.n) == "table" then
					local rm = {}
					for n in pairs(e.n) do if stale_n(n) then rm[#rm + 1] = n end end
					for _, n in ipairs(rm) do e.n[n] = nil end
				elseif type(e.n) == "string" and stale_n(e.n) then
					e.n = {}
				end
				local g_empty = (type(e.g) ~= "table") or (next(e.g) == nil)
				local n_empty = (type(e.n) ~= "table") or (next(e.n) == nil)
				if g_empty and n_empty then
					rm_h[#rm_h + 1] = host
				end
			end
		end
		for _, host in ipairs(rm_h) do
			ph_tbl[host] = nil
			removed_hosts = removed_hosts + 1
		end
	end

	if type(st.proxy) == "table" then
		local rm = {}
		for g in pairs(st.proxy) do if stale_g(g) then rm[#rm + 1] = g end end
		for _, g in ipairs(rm) do st.proxy[g] = nil; removed_groups = removed_groups + 1 end
	end
	if type(st.node) == "table" then
		local rm = {}
		for n in pairs(st.node) do if stale_n(n) then rm[#rm + 1] = n end end
		for _, n in ipairs(rm) do st.node[n] = nil; removed_nodes = removed_nodes + 1 end
	end
	prune_ph_map(st.ph)

	if type(st.pdays) == "table" then
		for _, pd in pairs(st.pdays) do
			if type(pd) == "table" then
				if type(pd.g) == "table" then
					local rm = {}
					for g in pairs(pd.g) do if stale_g(g) then rm[#rm + 1] = g end end
					for _, g in ipairs(rm) do pd.g[g] = nil end
				end
				if type(pd.n) == "table" then
					local rm = {}
					for n in pairs(pd.n) do if stale_n(n) then rm[#rm + 1] = n end end
					for _, n in ipairs(rm) do pd.n[n] = nil end
				end
				prune_ph_map(pd.h)
			end
		end
	end

	local saved = save_json_map(appstat_path, st)
	jsonm.unlock(lk)
	if not saved then return err("cannot save appstats") end

	-- Also prune stale entries in proxy_budget.json
	local bpath = budget_file()
	local blk = jsonm.lock(bpath, 5)
	if blk then
		local b = load_budgets()
		local bdirty = false
		local rmg, rmn = {}, {}
		for g in pairs(b.groups) do if stale_g(g) then rmg[#rmg + 1] = g end end
		for n in pairs(b.nodes) do if stale_n(n) then rmn[#rmn + 1] = n end end
		for _, g in ipairs(rmg) do b.groups[g] = nil; removed_budgets = removed_budgets + 1; bdirty = true end
		for _, n in ipairs(rmn) do b.nodes[n] = nil; removed_budgets = removed_budgets + 1; bdirty = true end
		if bdirty then save_json_map(bpath, b) end
		jsonm.unlock(blk)
	end

	return ok({
		ok = true,
		mode = "stale",
		removed = removed_groups + removed_nodes,
		removed_groups = removed_groups,
		removed_nodes = removed_nodes,
		removed_hosts = removed_hosts,
		removed_budgets = removed_budgets,
	})
end

function M.proxybudgetset(payload)
	local p = payload
	if type(p) == "string" then
		if p == "" or #p > 4096 then return err("invalid payload") end
		local okp, parsed = pcall(jsonc.parse, p)
		if not okp or type(parsed) ~= "table" then return err("invalid JSON") end
		p = parsed
	end
	if type(p) ~= "table" then return err("invalid payload") end

	local kind = tostring(p.kind or "")
	if kind ~= "node" and kind ~= "group" then
		return err("kind must be node or group")
	end
	local name = trim(p.name or "")
	if name == "" or #name > 128 or name:find("[\r\n%z]") then
		return err("invalid name")
	end
	local mult = p.mult == nil and 1 or is_finite_num(p.mult)
	if not mult or mult < 0.1 or mult > 20 then
		return err("mult must be 0.1..20")
	end
	local limit_gb = p.limit_gb == nil and 0 or is_finite_num(p.limit_gb)
	if not limit_gb or limit_gb < 0 or limit_gb > 100000 then
		return err("limit_gb must be 0..100000")
	end

	local path = budget_file()
	local lk = jsonm.lock(path, 5)
	if not lk then return err("busy") end
	local b = load_budgets()
	local bucket = (kind == "node") and b.nodes or b.groups
	bucket[name] = { mult = mult, limit_gb = limit_gb }
	local saved = save_json_map(path, b)
	jsonm.unlock(lk)
	if not saved then return err("cannot save proxy budget") end
	return ok({ budgets = b, entry = { kind = kind, name = name, mult = mult, limit_gb = limit_gb } })
end

-- ---------- 3. Module #2: AutoDirect & Final Fallback Console ----------

local function read_priority_lines(path)
	local list, set = {}, {}
	local raw = read_all(path) or ""
	for line in raw:gmatch("[^\n]+") do
		local s = trim(line:gsub("\r", ""))
		if s ~= "" and s:sub(1, 1) ~= "#" then
			list[#list + 1] = s
			set[s:lower()] = true
		end
	end
	return list, set
end

local function host_in_priority(host, pri_set)
	local h = tostring(host or ""):lower()
	if h == "" then return false end
	if pri_set[h] then return true end
	local pos = 1
	while true do
		local dot = h:find(".", pos, true)
		if not dot then break end
		local sub = h:sub(dot + 1)
		if pri_set[sub] then return true end
		pos = dot + 1
	end
	return false
end

local function tail_lines(path, n)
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

local function is_final_group_name(g)
	local gl = tostring(g or ""):lower()
	return gl == "final" or gl == "match"
end

local function autodir_dry_path()
	return D.AUTODIR_DRY or PATHS.AUTODIR_DRY
end

function M._is_autodirect_cmdline(cmd)
	if type(cmd) ~= "string" or cmd == "" then return false end
	local argv = {}
	for part in cmd:gmatch("([^%z]+)") do
		argv[#argv + 1] = part
		if #argv >= 3 then break end
	end
	local a1, a2, a3 = argv[1] or "", argv[2] or "", argv[3] or ""
	local function is_bin(s)
		return s == "/usr/sbin/zora-autodirect" or s == "zora-autodirect"
			or s:match("/zora%-autodirect$") ~= nil
	end
	if is_bin(a1) then return true end
	if (a1 == "/bin/sh" or a1 == "sh" or a1 == "/bin/ash" or a1 == "ash"
		or a1 == "/bin/dash" or a1 == "dash" or a1 == "/bin/bash" or a1 == "bash")
		and is_bin(a2) then
		return true
	end
	if (a1 == "/bin/busybox" or a1 == "busybox")
		and (a2 == "sh" or a2 == "ash") and is_bin(a3) then
		return true
	end
	return false
end

local function is_autodirect_running()
	if D.autodirect_running then
		return D.autodirect_running() and true or false
	end
	-- Match executable / shell-script argv only so unrelated commands referencing /tmp/zora-autodirect-dry.log never false-positive
	local lock_pid = trim(read_all("/var/run/zora-autodirect.lock/pid") or "")
	if lock_pid:match("^%d+$") and fs.access("/proc/" .. lock_pid) then
		return true
	end
	local it = fs.dir("/proc")
	if it then
		for entry in it do
			if entry:match("^%d+$") then
				local f = io.open("/proc/" .. entry .. "/cmdline", "r")
				if f then
					local cmd = f:read("*a") or ""
					f:close()
					if M._is_autodirect_cmdline(cmd) then
						return true
					end
				end
			end
		end
		return false
	end
	return trim(sys.exec("pidof zora-autodirect 2>/dev/null") or "") ~= ""
end

local function chmod_644(path)
	-- nixio.fs.chmod parses mode strings as octal; numeric 420 would set 0420
	local okc, r = pcall(fs.chmod, path, "644")
	if not okc or not r then
		os.execute("chmod 644 " .. shq(path) .. " >/dev/null 2>&1")
	end
end

local function clamp_int(v, lo, hi, def)
	local n = is_finite_num(v)
	if not n then return def end
	n = math.floor(n)
	if n < lo then return lo end
	if n > hi then return hi end
	return n
end

local function clamp_num(v, lo, hi, def)
	local n = is_finite_num(v)
	if not n then return def end
	if n < lo then return lo end
	if n > hi then return hi end
	return n
end

local function norm_autodirect_exclude(v)
	local out, seen = {}, {}
	if type(v) ~= "table" then return out end
	for _, item in ipairs(v) do
		if type(item) == "string" then
			local s = trim(item):lower()
			if s ~= "" and #s <= 128
				and s:find(".", 1, true)
				and not s:find("..", 1, true)
				and s:match("^[%w%.%-]+$")
				and s:match("^[%w]") and s:match("[%w]$")
				and not seen[s] then
				seen[s] = true
				out[#out + 1] = s
			end
		end
	end
	return out
end

local function norm_autodirect_cfg(raw)
	if type(raw) ~= "table" then raw = {} end
	return {
		enabled       = (raw.enabled == true),
		run_hour      = clamp_int(raw.run_hour, 0, 23, 2),
		max_new       = clamp_int(raw.max_new, 1, 200, 40),
		retest_max    = clamp_int(raw.retest_max, 0, 100, 10),
		retry_days    = clamp_int(raw.retry_days, 1, 90, 7),
		tls_max       = clamp_num(raw.tls_max, 0.5, 30, 5),
		probe_timeout = clamp_int(raw.probe_timeout, 3, 60, 12),
		exclude       = norm_autodirect_exclude(raw.exclude),
	}
end

local function read_autodirect_cfg(sd)
	local raw = load_json_map(sd .. "/autodirect.json", function() return {} end)
	local cfg = norm_autodirect_cfg(raw)
	return cfg, cfg.enabled, cfg.run_hour
end

local function read_autodirect_dry()
	local dry_path = autodir_dry_path()
	local st = fs.stat(dry_path)
	local mtime = (type(st) == "table" and tonumber(st.mtime)) or 0
	return {
		running = is_autodirect_running(),
		ts = mtime,
		log = tail_lines(dry_path, 20),
	}
end

local function build_autodirectview(caps)
	local sd = sdir()
	local ad_cfg, ad_enabled, ad_hour = read_autodirect_cfg(sd)
	local dry_info = read_autodirect_dry()

	if not caps.proxy_active then
		return ok({
			available = false,
			writable = false,
			engine = "none",
			reason = "未检测到 Honk / OpenClash / sing-box 代理内核，暂无兜底分流数据",
			enabled = ad_enabled,
			run_hour = ad_hour,
			config = ad_cfg,
			dry_run = dry_info,
			candidates = {},
			priorities = {},
			last_run = {},
		})
	end

	local fw = load_json_map(sd .. "/final_seen.json", function() return { seen = {}, pending = {} } end)
	fw.seen = type(fw.seen) == "table" and fw.seen or {}
	fw.pending = type(fw.pending) == "table" and fw.pending or {}

	local ad_st = load_json_map(sd .. "/autodirect_state.json", function() return { members = {}, rejected = {} } end)
	local pri_list, pri_set = read_priority_lines(sd .. "/autodirect-priority.txt")
	local log_tail = tail_lines(sd .. "/autodirect.log", 15)

	local appstat_path = D.APPSTAT_FILE or (sd .. "/appstats.json")
	local st = load_json_map(appstat_path, function() return {} end)

	local cand_map = {}
	for target, e in pairs(fw.pending) do
		if not fw.seen[target] and type(e) == "table" then
			cand_map[target] = {
				domain = target,
				bytes = tonumber(e.b) or 0,
				hits = tonumber(e.n) or 1,
				in_priority = host_in_priority(target, pri_set),
			}
		end
	end

	for host, e0 in pairs(st.ph or {}) do
		if type(e0) == "table" and not fw.seen[host] then
			local final_bytes = 0
			if type(e0.g) == "table" then
				for g, gb in pairs(e0.g) do
					if is_final_group_name(g) then
						final_bytes = final_bytes + (tonumber(gb) or 0)
					end
				end
			elseif type(e0.g) == "string" and is_final_group_name(e0.g) then
				final_bytes = tonumber(e0.b) or 0
			end
			if final_bytes > 0 then
				local cur = cand_map[host]
				if cur then
					if final_bytes > cur.bytes then cur.bytes = final_bytes end
				else
					cand_map[host] = {
						domain = host,
						bytes = final_bytes,
						hits = 1,
						in_priority = host_in_priority(host, pri_set),
					}
				end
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
	local candidates = {}
	for i = 1, math.min(40, #cand_arr) do candidates[i] = cand_arr[i] end

	local m_cnt, r_cnt = 0, 0
	for _ in pairs(ad_st.members or {}) do m_cnt = m_cnt + 1 end
	for _ in pairs(ad_st.rejected or {}) do r_cnt = r_cnt + 1 end

	return ok({
		available = true,
		writable = caps.autodirect and true or false,
		engine = caps.proxy_engine,
		engine_label = caps.proxy_label,
		reason = caps.autodirect_reason or "",
		enabled = ad_enabled,
		run_hour = ad_hour,
		config = ad_cfg,
		dry_run = dry_info,
		candidates = candidates,
		priorities = pri_list,
		last_run = {
			updated = tonumber(ad_st.updated) or 0,
			members_count = m_cnt,
			rejected_count = r_cnt,
			log = log_tail,
		},
	})
end

function M.autodirectview()
	return build_autodirectview(M.capabilities(false))
end

function M.autodirectact(action, target)
	action = tostring(action or "")
	if action ~= "prioritize" and action ~= "unprioritize"
		and action ~= "ignore" and action ~= "dry_run"
		and action ~= "run"
		and action ~= "set_enabled" and action ~= "set_hour"
		and action ~= "set_config" then
		return err("invalid action")
	end

	local sd = sdir()

	if action == "set_config" then
		local p = target
		if type(p) == "string" then
			if p == "" or #p > 8192 then return err("invalid config payload") end
			local okp, parsed = pcall(jsonc.parse, p)
			if not okp or type(parsed) ~= "table" then
				return err("invalid JSON")
			end
			p = parsed
		end
		if type(p) ~= "table" then
			return err("invalid config payload")
		end
		local cpath = sd .. "/autodirect.json"
		local lk = jsonm.lock(cpath, 5)
		if not lk then return err("busy") end
		local raw = load_json_map(cpath, function() return {} end)
		if type(raw) ~= "table" then raw = {} end

		if p.enabled ~= nil then
			if type(p.enabled) == "boolean" then
				raw.enabled = p.enabled
			elseif p.enabled == 1 or p.enabled == "1" or p.enabled == "true" then
				raw.enabled = true
			elseif p.enabled == 0 or p.enabled == "0" or p.enabled == "false" then
				raw.enabled = false
			else
				jsonm.unlock(lk)
				return err("invalid enabled value")
			end
		end
		if p.run_hour ~= nil then
			local v = is_finite_num(p.run_hour)
			if not v then jsonm.unlock(lk); return err("invalid run_hour") end
			raw.run_hour = clamp_int(v, 0, 23, 2)
		end
		if p.max_new ~= nil then
			local v = is_finite_num(p.max_new)
			if not v then jsonm.unlock(lk); return err("invalid max_new") end
			raw.max_new = clamp_int(v, 1, 200, 40)
		end
		if p.retest_max ~= nil then
			local v = is_finite_num(p.retest_max)
			if not v then jsonm.unlock(lk); return err("invalid retest_max") end
			raw.retest_max = clamp_int(v, 0, 100, 10)
		end
		if p.retry_days ~= nil then
			local v = is_finite_num(p.retry_days)
			if not v then jsonm.unlock(lk); return err("invalid retry_days") end
			raw.retry_days = clamp_int(v, 1, 90, 7)
		end
		if p.tls_max ~= nil then
			local v = is_finite_num(p.tls_max)
			if not v then jsonm.unlock(lk); return err("invalid tls_max") end
			raw.tls_max = clamp_num(v, 0.5, 30, 5)
		end
		if p.probe_timeout ~= nil then
			local v = is_finite_num(p.probe_timeout)
			if not v then jsonm.unlock(lk); return err("invalid probe_timeout") end
			raw.probe_timeout = clamp_int(v, 3, 60, 12)
		end
		if p.exclude ~= nil then
			if type(p.exclude) ~= "table" then
				jsonm.unlock(lk)
				return err("invalid exclude list")
			end
			raw.exclude = norm_autodirect_exclude(p.exclude)
		end

		local cfg = norm_autodirect_cfg(raw)
		for k, v in pairs(cfg) do raw[k] = v end

		local saved = save_json_map(cpath, raw)
		if saved then chmod_644(cpath) end
		jsonm.unlock(lk)
		if not saved then return err("cannot save autodirect config") end
		return ok({ config = cfg, enabled = cfg.enabled, run_hour = cfg.run_hour })
	end

	if action == "set_enabled" then
		local v = trim(tostring(target or "")):lower()
		local en
		if v == "1" or v == "true" then
			en = true
		elseif v == "0" or v == "false" then
			en = false
		else
			return err("invalid enabled value")
		end
		local cpath = sd .. "/autodirect.json"
		local lk = jsonm.lock(cpath, 5)
		if not lk then return err("busy") end
		local cfg = load_json_map(cpath, function()
			return { enabled = false, run_hour = 2, max_new = 40, retest_max = 10, retry_days = 7, tls_max = 5, probe_timeout = 12 }
		end)
		if type(cfg) ~= "table" then cfg = {} end
		cfg.enabled = en
		local saved = save_json_map(cpath, cfg)
		if saved then chmod_644(cpath) end
		jsonm.unlock(lk)
		if not saved then return err("cannot save autodirect config") end
		return ok({ ok = true, action = "set_enabled", enabled = en })
	end

	if action == "set_hour" then
		local raw_h = trim(tostring(target or ""))
		if not raw_h:match("^%d+$") then
			return err("invalid run_hour")
		end
		local hr = tonumber(raw_h)
		if not hr or hr < 0 or hr > 23 then
			return err("run_hour must be 0..23")
		end
		local cpath = sd .. "/autodirect.json"
		local lk = jsonm.lock(cpath, 5)
		if not lk then return err("busy") end
		local cfg = load_json_map(cpath, function()
			return { enabled = false, run_hour = 2, max_new = 40, retest_max = 10, retry_days = 7, tls_max = 5, probe_timeout = 12 }
		end)
		if type(cfg) ~= "table" then cfg = {} end
		cfg.run_hour = hr
		local saved = save_json_map(cpath, cfg)
		if saved then chmod_644(cpath) end
		jsonm.unlock(lk)
		if not saved then return err("cannot save autodirect config") end
		return ok({ ok = true, action = "set_hour", run_hour = hr })
	end

	local caps = M.capabilities(false)

	if action == "prioritize" or action == "unprioritize" then
		if not caps.autodirect then
			return err(caps.autodirect_reason ~= "" and caps.autodirect_reason or "AutoDirect 不可用")
		end
		target = trim(target or ""):lower()
		if not valid_domain_token(target) then
			return err("invalid domain target")
		end

		local pri_path = sd .. "/autodirect-priority.txt"
		local lk = jsonm.lock(pri_path, 5)
		if not lk then return err("busy") end

		local raw = read_all(pri_path) or ""
		local lines = {}
		local exists = false
		for line in raw:gmatch("[^\n]+") do
			local clean = line:gsub("\r", "")
			local t = trim(clean)
			if t ~= "" and t:sub(1, 1) ~= "#" and t:lower() == target then
				exists = true
				if action == "prioritize" then
					lines[#lines + 1] = clean
				end
			else
				lines[#lines + 1] = clean
			end
		end
		if action == "prioritize" and not exists then
			lines[#lines + 1] = target
		end

		local out_txt = table.concat(lines, "\n") .. "\n"
		local tmp = pri_path .. "." .. tostring(nixio.getpid()) .. ".tmp"
		local f = io.open(tmp, "w")
		if not f then
			jsonm.unlock(lk)
			return err("cannot write priority file")
		end
		local okw = f:write(out_txt)
		local okc = f:close()
		if not okw or okc == false or not os.rename(tmp, pri_path) then
			os.remove(tmp)
			jsonm.unlock(lk)
			return err("cannot update priority file")
		end
		jsonm.unlock(lk)
		return ok({ action = action, target = target })
	end

	if action == "ignore" then
		target = trim(target or "")
		if not valid_safe_target(target) then
			return err("invalid target")
		end
		local fpath = sd .. "/final_seen.json"
		local lk = jsonm.lock(fpath, 5)
		if not lk then return err("busy") end
		local fw = load_json_map(fpath, function() return { seen = {}, pending = {}, hour = 0 } end)
		fw.seen = type(fw.seen) == "table" and fw.seen or {}
		fw.pending = type(fw.pending) == "table" and fw.pending or {}
		fw.seen[target] = os.time()
		fw.pending[target] = nil
		local saved = save_json_map(fpath, fw)
		jsonm.unlock(lk)
		if not saved then return err("cannot save final_seen") end
		return ok({ action = "ignore", target = target })
	end

	if action == "run" then
		if not caps.autodirect then
			return err(caps.autodirect_reason ~= "" and caps.autodirect_reason or "AutoDirect 不可用")
		end
		if is_autodirect_running() then
			return err("AutoDirect 正在运行中，请稍候")
		end
		os.execute(string.format(
			"nice -n 19 /usr/sbin/zora-autodirect run >> %s 2>&1 &",
			shq(sd .. "/autodirect.log")))
		return ok({ started = true })
	end

	-- dry_run
	if not caps.autodirect then
		return err(caps.autodirect_reason ~= "" and caps.autodirect_reason or "AutoDirect 不可用")
	end
	os.execute(string.format(
		"nice -n 19 /usr/sbin/zora-autodirect dry > %s 2>&1 &",
		shq(autodir_dry_path())))
	return ok({ started = true })
end

-- ---------- 4. Module #3: Live Flows ----------

local function classify_high(apps, proto, dport, dst_ip, host)
	if not D.classify_flow or not apps then return "" end
	local app, conf = D.classify_flow(apps, proto, dport, dst_ip, host)
	if app and conf == "high" and type(app) == "table" and app.name then
		return app.name
	end
	return ""
end

local function build_liveflows(caps, limit, filter_mode, filter_ip)
	limit = math.min(60, math.max(5, tonumber(limit) or 30))
	filter_mode = tostring(filter_mode or "all")
	if filter_mode ~= "all" and filter_mode ~= "proxy"
		and filter_mode ~= "direct" and filter_mode ~= "final" then
		filter_mode = "all"
	end
	filter_ip = trim(filter_ip or "")

	local now = os.time()
	local r_ip, prefix = get_lan_info(now)
	local dns_ips = load_json_map(PATHS.DNS_IPS, function() return {} end)
	local apps = D.load_apps and D.load_apps() or nil
	local devs = D.collect_devices_lite and D.collect_devices_lite() or {}
	local dev_by_ip = {}
	for _, dv in ipairs(devs) do
		if dv.ip then dev_by_ip[dv.ip] = dv end
	end

	local all_flows = {}
	local seen_4t = {}

	if caps.proxy_active then
		local p = get_proxy().detect(false)
		local conns = get_proxy().fetch_connections(p)
		for _, c in ipairs(conns) do
			local sip = c.src_ip or ""
			if sip ~= "" and sip ~= r_ip and sip:sub(1, #prefix) == prefix then
				local dom = c.domain or ""
				if dom == "" and c.dst_ip and c.dst_ip ~= "" and type(dns_ips[c.dst_ip]) == "table" then
					dom = dns_ips[c.dst_ip].h or ""
				end
				if dom == "" and c.dst_ip and c.dst_ip ~= "" and D.ip_alias then
					dom = D.ip_alias(apps, c.dst_ip) or ""
				end
				local app_name = classify_high(apps, c.network, c.dst_port, c.dst_ip, dom)
				local dv = dev_by_ip[sip]
				local k4 = tostring(c.network or "tcp") .. "|" .. sip .. ":" .. tostring(c.src_port or 0)
					.. ">" .. tostring(c.dst_ip or "") .. ":" .. tostring(c.dst_port or 0)
				seen_4t[k4] = true
				local bytes = (c.up or 0) + (c.dn or 0)
				all_flows[#all_flows + 1] = {
					src_ip = sip,
					src_port = c.src_port or 0,
					dst_ip = c.dst_ip or "",
					dst_port = c.dst_port or 0,
					network = c.network or "tcp",
					domain = dom,
					outbound = c.outbound or "",
					node = c.node or "",
					up = c.up or 0,
					dn = c.dn or 0,
					bytes = bytes,
					is_direct = c.is_direct and true or false,
					is_final = c.is_final and true or false,
					kind = c.is_direct and "direct" or "proxy",
					app = app_name,
					dev_name = (dv and (dv.host or dv.vendor)) or "",
				}
			end
		end
	end

	-- Direct flows from /proc/net/nf_conntrack
	local cf = io.open("/proc/net/nf_conntrack", "r")
	if cf then
		for line in cf:lines() do
			local proto = line:match("^ipv4%s+%d+%s+(%S+)")
			if proto == "tcp" or proto == "udp" or proto == "icmp" then
				local os_, od_, rs_
				local idx = 0
				for s in line:gmatch("src=(%d+%.%d+%.%d+%.%d+)") do
					idx = idx + 1
					if idx == 1 then os_ = s
					elseif idx == 2 then rs_ = s; break end
				end
				od_ = line:match("dst=(%d+%.%d+%.%d+%.%d+)")
				if os_ and od_ then
					local lan_ip, rem_ip, is_in
					if os_ ~= r_ip and os_:sub(1, #prefix) == prefix and not is_private_or_special(od_) then
						lan_ip, rem_ip, is_in = os_, od_, false
					elseif rs_ and rs_ ~= r_ip and rs_:sub(1, #prefix) == prefix and not is_private_or_special(os_) then
						lan_ip, rem_ip, is_in = rs_, os_, true
					end
					if lan_ip and rem_ip then
						local b1, b2
						local bi = 0
						for b in line:gmatch("bytes=(%d+)") do
							bi = bi + 1
							if bi == 1 then b1 = tonumber(b) or 0
							elseif bi == 2 then b2 = tonumber(b) or 0; break end
						end
						b1, b2 = b1 or 0, b2 or 0
						if b1 + b2 > 0 then
							local sp1 = tonumber(line:match("sport=(%d+)")) or 0
							local dp1 = tonumber(line:match("dport=(%d+)")) or 0
							local lport = is_in and dp1 or sp1
							local rport = is_in and sp1 or dp1
							local k4 = proto .. "|" .. lan_ip .. ":" .. tostring(lport) .. ">" .. rem_ip .. ":" .. tostring(rport)
							if not seen_4t[k4] then
								seen_4t[k4] = true
								local dom = (type(dns_ips[rem_ip]) == "table" and dns_ips[rem_ip].h) or ""
								if dom == "" and D.ip_alias then
									dom = D.ip_alias(apps, rem_ip) or ""
								end
								local app_name = classify_high(apps, proto, rport, rem_ip, dom)
								local dv = dev_by_ip[lan_ip]
								local up_b = is_in and b2 or b1
								local dn_b = is_in and b1 or b2
								all_flows[#all_flows + 1] = {
									src_ip = lan_ip,
									src_port = lport,
									dst_ip = rem_ip,
									dst_port = rport,
									network = proto,
									domain = dom,
									outbound = "direct",
									node = "",
									up = up_b,
									dn = dn_b,
									bytes = b1 + b2,
									is_direct = true,
									is_final = false,
									kind = "direct",
									app = app_name,
									dev_name = (dv and (dv.host or dv.vendor)) or "",
								}
							end
						end
					end
				end
			end
		end
		cf:close()
	end

	local filtered = {}
	for _, r in ipairs(all_flows) do
		local pass_mode = (filter_mode == "all")
			or (filter_mode == "proxy" and not r.is_direct)
			or (filter_mode == "direct" and r.is_direct)
			or (filter_mode == "final" and r.is_final)
		local pass_ip = (filter_ip == "") or (r.src_ip == filter_ip) or (r.dst_ip == filter_ip)
		if pass_mode and pass_ip then
			filtered[#filtered + 1] = r
		end
	end

	table.sort(filtered, function(a, b) return a.bytes > b.bytes end)
	local rows = {}
	for i = 1, math.min(limit, #filtered) do rows[i] = filtered[i] end

	return ok({
		flows = rows,
		mode = caps.proxy_active and "4way" or "direct_only",
		engine = caps.proxy_engine,
		engine_label = caps.proxy_label,
		total_active = #all_flows,
		matched = #filtered,
	})
end

function M.liveflows(limit, filter_mode, filter_ip)
	return build_liveflows(M.capabilities(false), limit, filter_mode, filter_ip)
end

-- ---------- 5. Module #4: WAN Pulse & QoS Telemetry ----------

local function ubus_iface_status(name)
	local raw = sys.exec("ubus call " .. shq("network.interface." .. name) .. " status 2>/dev/null") or ""
	if raw == "" then return nil end
	local ok_, doc = pcall(jsonc.parse, raw)
	if ok_ and type(doc) == "table" then return doc end
	return nil
end

local function is_valid_nonloopback_ipv4(ip)
	if type(ip) ~= "string" or ip == "" then return false end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not a or not b or not c or not d then return false end
	if a > 255 or b > 255 or c > 255 or d > 255 then return false end
	if a == 127 or a == 0 then return false end
	return true
end

local function parse_honk_upstream_dns(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	local lines = {}
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		lines[#lines + 1] = (line:gsub("#.*$", ""))
	end
	local clean = table.concat(lines, "\n")
	local depth, dns_depth, up_depth = 0, nil, nil
	for seg, br in clean:gmatch("([^{}]*)([{}]?)") do
		if seg == "" and br == "" then break end
		if up_depth ~= nil then
			for ip in seg:gmatch("udp://(%d+%.%d+%.%d+%.%d+):53") do
				if is_valid_nonloopback_ipv4(ip) then return ip end
			end
		end
		if br == "{" then
			depth = depth + 1
			if dns_depth == nil and (seg:match("^%s*dns%s*$") or seg:match("[%s;]dns%s*$")) then
				dns_depth = depth
			elseif dns_depth ~= nil and up_depth == nil
				and (seg:match("^%s*upstream%s*$") or seg:match("[%s;]upstream%s*$")) then
				up_depth = depth
			end
		elseif br == "}" then
			if up_depth ~= nil and depth == up_depth then up_depth = nil end
			if dns_depth ~= nil and depth == dns_depth then dns_depth = nil end
			if depth > 0 then depth = depth - 1 end
		end
	end
	return nil
end

local function parse_resolv_dns(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	for line in raw:gmatch("[^\n]+") do
		local clean = (line:gsub("#.*$", ""))
		local ip = clean:match("^%s*nameserver%s+(%d+%.%d+%.%d+%.%d+)%s*$")
		if ip and is_valid_nonloopback_ipv4(ip) then
			return ip
		end
	end
	return nil
end

function M.discover_upstream_dns(opts)
	opts = type(opts) == "table" and opts or {}
	local honk_cfg = opts.honk_config or D.HONK_CONFIG or "/etc/honk/config.dae"
	local resolv_auto = opts.resolv_auto or D.RESOLV_AUTO or "/tmp/resolv.conf.d/resolv.conf.auto"
	local resolv_conf = opts.resolv_conf or D.RESOLV_CONF or "/etc/resolv.conf"

	local ip = parse_honk_upstream_dns(read_all(honk_cfg))
	if ip then return ip end
	ip = parse_resolv_dns(read_all(resolv_auto))
	if ip then return ip end
	ip = parse_resolv_dns(read_all(resolv_conf))
	if ip then return ip end
	return "223.5.5.5"
end

local function discover_wan_gateway(wan_st)
	if type(wan_st) == "table" then
		local v4 = wan_st["ipv4-address"]
		if type(v4) == "table" and type(v4[1]) == "table" then
			local ptp = tostring(v4[1].ptpaddress or "")
			if is_valid_nonloopback_ipv4(ptp) then return ptp end
		end
		local routes = wan_st.route
		if type(routes) == "table" then
			for _, rt in ipairs(routes) do
				if type(rt) == "table" and tostring(rt.target or "") == "0.0.0.0"
					and (tonumber(rt.mask) or -1) == 0 then
					local nh = tostring(rt.nexthop or "")
					if is_valid_nonloopback_ipv4(nh) then return nh end
				end
			end
		end
	end
	local out = sys.exec("ip -4 route show default 2>/dev/null") or ""
	local gw = out:match("default%s+via%s+(%d+%.%d+%.%d+%.%d+)")
	if gw and is_valid_nonloopback_ipv4(gw) then return gw end
	return nil
end

local function ping_responds(ip)
	if not is_valid_nonloopback_ipv4(ip) then return false end
	local out = sys.exec("ping -c 1 -W 1 " .. shq(ip) .. " 2>/dev/null") or ""
	return out:match("time=([%d%.]+)") ~= nil
end

local function discover_wan_target(isp_dns, wan_st, now)
	now = tonumber(now) or os.time()
	local cache_path = D.WAN_TARGET_FILE or PATHS.WAN_TARGET
	local gw_ip = discover_wan_gateway(wan_st)
	local cached = load_json_map(cache_path, function() return nil end)
	if type(cached) == "table"
		and is_valid_nonloopback_ipv4(cached.ip)
		and type(cached.label) == "string" and cached.label ~= ""
		and (now - (tonumber(cached.ts) or 0)) >= 0
		and (now - (tonumber(cached.ts) or 0)) < 600 then
		-- Re-probe if PPPoE re-dialed to a different BRAS gateway IP
		if cached.label ~= "WAN GW" or not gw_ip or gw_ip == cached.ip then
			return cached.ip, cached.label
		end
	end

	local ip, label = "223.5.5.5", "Public"
	if gw_ip and ping_responds(gw_ip) then
		ip, label = gw_ip, "WAN GW"
	elseif isp_dns and isp_dns ~= "" and isp_dns ~= "223.5.5.5" and ping_responds(isp_dns) then
		ip, label = isp_dns, "ISP DNS"
	end
	save_json_map(cache_path, { ip = ip, label = label, ts = now })
	return ip, label
end

local function probe_local_dns_ms(seed, target_ip)
	local dst = (type(target_ip) == "string" and target_ip ~= "") and target_ip or "127.0.0.1"
	local ok_s, sock = pcall(nixio.socket, "inet", "dgram")
	if not ok_s or not sock then return nil end

	local id = (tonumber(seed) or os.time()) % 65536
	local pkt = string.char(
		math.floor(id / 256) % 256, id % 256,
		1, 0,
		0, 1, 0, 0, 0, 0, 0, 0,
		3) .. "www" .. string.char(5) .. "baidu" .. string.char(3) .. "com"
		.. string.char(0, 0, 1, 0, 1)

	local dns_ms = nil
	local ok_run = pcall(function()
		pcall(function() sock:setsockopt("socket", "rcvtimeo", 1, 0) end)
		local s1, us1 = nixio.gettimeofday()
		local sent = sock:sendto(pkt, dst, 53)
		if not sent then return end

		local ready = true
		if nixio.poll and nixio.poll_flags then
			local n = nixio.poll({ { fd = sock, events = nixio.poll_flags("in") } }, 1000)
			ready = (n and n > 0)
		end
		if not ready then return end

		local resp = sock:recv(512)
		if not resp or #resp < 12 then return end
		local r1, r2 = resp:byte(1, 2)
		if r1 ~= math.floor(id / 256) % 256 or r2 ~= (id % 256) then return end
		local s2, us2 = nixio.gettimeofday()
		local ms = (s2 - s1) * 1000 + (us2 - us1) / 1000
		if ms < 0.1 then ms = 0.1 end
		dns_ms = math.floor(ms * 10 + 0.5) / 10
	end)
	pcall(function() sock:close() end)
	if not ok_run then return nil end
	return dns_ms
end

local function read_q11_drops(wan_dev)
	local txt = sys.exec("tc -s class show dev " .. shq(wan_dev) .. " 2>/dev/null") or ""
	local in_11 = false
	for line in txt:gmatch("[^\n]+") do
		if line:match("^class%s+hfsc%s+1:11%s+") then
			in_11 = true
		elseif line:match("^class%s+") then
			in_11 = false
		elseif in_11 then
			local dr = line:match("dropped%s+(%d+)")
			if dr then return tonumber(dr) or 0 end
		end
	end
	return 0
end

local function compute_pulse_stats(samples)
	local total = #samples
	if total == 0 then return 0, 0 end
	local losses, diffs, prev_ms = 0, {}, nil
	for _, s in ipairs(samples) do
		if s.cn_loss == 1 or not s.cn_ms then
			losses = losses + 1
			prev_ms = nil
		else
			local cur = tonumber(s.cn_ms)
			if cur then
				if prev_ms then
					diffs[#diffs + 1] = math.abs(cur - prev_ms)
				end
				prev_ms = cur
			end
		end
	end
	local loss_pct = math.floor((losses * 1000 / total) + 0.5) / 10
	local jitter_ms = 0
	if #diffs > 0 then
		local sum = 0
		for _, d in ipairs(diffs) do sum = sum + d end
		jitter_ms = math.floor((sum * 10 / #diffs) + 0.5) / 10
	end
	return jitter_ms, loss_pct
end

function M.wanpulse_sample()
	local now = os.time()
	local caps = M.capabilities(false)

	local wan_st = ubus_iface_status("wan") or {}
	local wan6_st = ubus_iface_status("wan6")
	local wan_dev = wan_st.l3_device or wan_st.device
		or trim(sys.exec("uci -q get network.wan.device 2>/dev/null") or "")
	if not wan_dev or wan_dev == "" then wan_dev = "pppoe-wan" end

	local wan_up = (wan_st.up == true)
	local wan_uptime = tonumber(wan_st.uptime) or 0
	local v4list = wan_st["ipv4-address"]
	local wan_ip = (type(v4list) == "table" and type(v4list[1]) == "table" and v4list[1].address) or ""
	local v6list = wan_st["ipv6-address"]
	local wan_ip6 = (type(v6list) == "table" and type(v6list[1]) == "table" and v6list[1].address) or ""
	if wan_ip6 == "" and type(wan6_st) == "table" then
		local v6b = wan6_st["ipv6-address"]
		wan_ip6 = (type(v6b) == "table" and type(v6b[1]) == "table" and v6b[1].address) or ""
		if wan_ip6 == "" then
			local pfx = wan6_st["ipv6-prefix"]
			if type(pfx) == "table" and type(pfx[1]) == "table" and pfx[1].address then
				wan_ip6 = tostring(pfx[1].address) .. "/" .. tostring(pfx[1].mask or 64)
			end
		end
	end

	local isp_dns = M.discover_upstream_dns()
	local wan_target, wan_target_label = discover_wan_target(isp_dns, wan_st, now)
	local ping_out = sys.exec("ping -c 1 -W 2 " .. shq(wan_target) .. " 2>/dev/null") or ""
	local ping_ms = ping_out:match("time=([%d%.]+)")
	local cn_ms = ping_ms and (math.floor((tonumber(ping_ms) or 0) * 10 + 0.5) / 10) or nil
	local cn_loss = cn_ms and 0 or 1

	local dns_ms = probe_local_dns_ms(now, isp_dns)

	local proxy_ms, proxy_target = nil, ""
	if caps.proxy_active then
		local p = get_proxy().detect(false)
		local pms, psrc = get_proxy().probe_proxy_latency(p)
		proxy_ms = pms
		if type(psrc) == "string" and psrc ~= "" then
			proxy_target = psrc
		elseif type(psrc) == "table" and type(psrc.node) == "string" and psrc.node ~= "" then
			proxy_target = psrc.node
		end
	end

	local q11_drops = nil
	if caps.qosmate then
		q11_drops = read_q11_drops(wan_dev)
	end

	local doc = load_json_map(PATHS.WAN_PULSE, function()
		return { samples = {}, ip_changes = {}, wan_ip = "", wan_ip6 = "" }
	end)
	if type(doc.samples) ~= "table" then doc.samples = {} end
	if type(doc.ip_changes) ~= "table" then doc.ip_changes = {} end

	local function record_ip_change(kind, old_ip, new_ip)
		if new_ip == "" or new_ip == old_ip then return end
		if old_ip ~= "" or #doc.ip_changes == 0 then
			doc.ip_changes[#doc.ip_changes + 1] = {
				ts = now,
				kind = kind,
				old_ip = old_ip,
				new_ip = new_ip,
			}
			while #doc.ip_changes > 10 do table.remove(doc.ip_changes, 1) end
		end
	end

	record_ip_change("ipv4", tostring(doc.wan_ip or ""), wan_ip)
	record_ip_change("ipv6", tostring(doc.wan_ip6 or ""), wan_ip6)

	local sample = {
		ts = now,
		cn_ms = cn_ms,
		cn_loss = cn_loss,
		dns_ms = dns_ms,
		proxy_ms = proxy_ms,
		q11_drops = q11_drops,
	}
	doc.samples[#doc.samples + 1] = sample
	while #doc.samples > 48 do table.remove(doc.samples, 1) end

	local jitter_ms, loss_pct = compute_pulse_stats(doc.samples)
	doc.ts = now
	doc.wan_dev = wan_dev
	doc.wan_up = wan_up
	doc.wan_uptime = wan_uptime
	doc.wan_ip = wan_ip
	doc.wan_ip6 = wan_ip6
	doc.wan_target = wan_target
	doc.wan_target_label = wan_target_label
	doc.dns_target = isp_dns .. ":53"
	doc.proxy_target = proxy_target
	doc.jitter_ms = jitter_ms
	doc.loss_pct = loss_pct
	doc.latest = sample

	save_json_map(PATHS.WAN_PULSE, doc)
	return doc
end

local function build_wanpulse(caps)
	local doc = load_json_map(PATHS.WAN_PULSE, function() return nil end)
	if not doc or type(doc.samples) ~= "table" or #doc.samples == 0 then
		doc = M.wanpulse_sample()
	end
	if not doc.wan_target or doc.wan_target == "" then
		doc.wan_target = "223.5.5.5"
		doc.wan_target_label = doc.wan_target_label or "Public"
	end
	if not doc.dns_target or doc.dns_target == "" then
		doc.dns_target = M.discover_upstream_dns() .. ":53"
	end
	if doc.proxy_target == nil then
		doc.proxy_target = ""
	end
	doc.proxy_active = caps.proxy_active and true or false
	doc.proxy_label = caps.proxy_label
	doc.qosmate = caps.qosmate and true or false
	return ok(doc)
end

function M.wanpulse()
	return build_wanpulse(M.capabilities(false))
end

-- ---------- 6. Module #5: Ingress & Edge Security Radar ----------

function M.ingressradar()
	local now = os.time()
	local cutoff = now - 86400
	local sd = sdir()

	local devs = D.collect_devices_lite and D.collect_devices_lite() or {}
	local dev_by_mac = {}
	for _, dv in ipairs(devs) do
		if dv.mac then dev_by_mac[dv.mac:lower()] = dv end
	end

	local known = load_json_map(sd .. "/known_devices.json", function() return {} end)
	local pend_raw = load_json_map(D.PENDING_FILE or (sd .. "/pending.json"), function() return {} end)
	local oui_cache = load_json_map(sd .. "/oui_cache.json", function() return {} end)

	local pending = {}
	for mac, meta in pairs(pend_raw) do
		local ml = tostring(mac):lower()
		if not known[ml] and type(meta) == "table" then
			local dv = dev_by_mac[ml]
			local oui_e = oui_cache[ml:sub(1, 8)]
			local vendor = (dv and dv.vendor) or (type(oui_e) == "table" and oui_e.v) or ""
			pending[#pending + 1] = {
				mac = ml,
				ip = (dv and dv.ip) or meta.ip or "",
				host = (dv and dv.host) or meta.host or "",
				vendor = vendor,
				first = tonumber(meta.first) or 0,
				online = dv and dv.online or false,
			}
		end
	end
	table.sort(pending, function(a, b) return a.first > b.first end)

	local fail_24h = 0
	local cc_counts = {}
	local log_path = D.LOGIN_LOG or (sd .. "/login.log")
	local lf = io.open(log_path, "r")
	if lf then
		for line in lf:lines() do
			local ts_s, _, result, ip = line:match("^(%d+)|([^|]*)|([^|]*)|([^|]*)")
			if ts_s and result == "failure" then
				local ts = tonumber(ts_s) or 0
				if ts >= cutoff then
					fail_24h = fail_24h + 1
					local cc = geo_country(ip)
					if cc ~= "" then
						cc_counts[cc] = (cc_counts[cc] or 0) + 1
					end
				end
			end
		end
		lf:close()
	end

	local cc_arr = {}
	for cc, cnt in pairs(cc_counts) do
		cc_arr[#cc_arr + 1] = { cc = cc, count = cnt }
	end
	table.sort(cc_arr, function(a, b)
		if a.count ~= b.count then return a.count > b.count end
		return a.cc < b.cc
	end)
	local countries = {}
	for i = 1, math.min(8, #cc_arr) do countries[i] = cc_arr[i] end

	local ips = load_json_map(sd .. "/blocked_ips.json", function() return {} end)
	local auto_24h = 0
	local block_arr = {}
	for ip, meta in pairs(ips) do
		if type(meta) == "table" then
			local ts = tonumber(meta.since) or 0
			if meta.source == "auto" and ts >= cutoff then
				auto_24h = auto_24h + 1
			end
			if meta.source ~= "feed" then
				block_arr[#block_arr + 1] = {
					ip = ip,
					note = meta.note or "",
					source = meta.source or "manual",
					ts = ts,
					expires = meta.expires,
				}
			end
		end
	end
	table.sort(block_arr, function(a, b) return a.ts > b.ts end)
	local recent_blocks = {}
	for i = 1, math.min(50, #block_arr) do
		local b = block_arr[i]
		b.cc = geo_country(b.ip)
		recent_blocks[i] = b
	end

	local disp = read_all("/usr/share/ucode/luci/dispatcher.uc") or ""
	local patched = (disp:find("zora-realip", 1, true) ~= nil)
	local has_proxy = next(load_json_map(sd .. "/trusted_proxies.json", function() return {} end)) ~= nil
	local realip_ok = patched or (not has_proxy)

	return ok({
		countries = countries,
		recent_blocks = recent_blocks,
		pending = pending,
		fail_24h = fail_24h,
		auto_24h = auto_24h,
		realip_ok = realip_ok,
	})
end

-- ---------- 6b. Proxy Map (Hub + Ingress + Egress Topology) ----------

local NODE_FLAGS = {
	{ "🇭🇰", "HK" }, { "🇹🇼", "TW" }, { "🇲🇴", "MO" }, { "🇯🇵", "JP" }, { "🇸🇬", "SG" },
	{ "🇰🇷", "KR" }, { "🇺🇸", "US" }, { "🇩🇪", "DE" }, { "🇬🇧", "GB" },
	{ "🇫🇷", "FR" }, { "🇳🇱", "NL" }, { "🇨🇦", "CA" }, { "🇦🇺", "AU" },
	{ "🇮🇳", "IN" }, { "🇷🇺", "RU" }, { "🇹🇷", "TR" }, { "🇧🇷", "BR" },
	{ "🇲🇾", "MY" }, { "🇹🇭", "TH" }, { "🇻🇳", "VN" }, { "🇵🇭", "PH" },
	{ "🇮🇩", "ID" }, { "🇦🇪", "AE" }, { "🇨🇭", "CH" }, { "🇸🇪", "SE" },
	{ "🇫🇮", "FI" }, { "🇳🇴", "NO" }, { "🇮🇹", "IT" }, { "🇪🇸", "ES" },
	{ "🇵🇱", "PL" }, { "🇮🇪", "IE" }, { "🇮🇱", "IL" }, { "🇿🇦", "ZA" },
	{ "🇨🇱", "CL" }, { "🇦🇷", "AR" }, { "🇨🇴", "CO" }, { "🇸🇦", "SA" },
	{ "🇺🇦", "UA" }, { "🇳🇿", "NZ" },
}

local NODE_KW = {
	{ "香港", "HK" }, { "hong kong", "HK" }, { "hongkong", "HK" },
	{ "台湾", "TW" }, { "台灣", "TW" }, { "台北", "TW" }, { "臺北", "TW" }, { "taiwan", "TW" }, { "taipei", "TW" },
	{ "澳门", "MO" }, { "澳門", "MO" }, { "macau", "MO" }, { "macao", "MO" },
	{ "日本", "JP" }, { "东京", "JP" }, { "東京", "JP" }, { "大阪", "JP" }, { "japan", "JP" }, { "tokyo", "JP" }, { "osaka", "JP" },
	{ "新加坡", "SG" }, { "狮城", "SG" }, { "獅城", "SG" }, { "singapore", "SG" },
	{ "韩国", "KR" }, { "韓國", "KR" }, { "首尔", "KR" }, { "首爾", "KR" }, { "korea", "KR" }, { "seoul", "KR" },
	{ "美国", "US" }, { "美國", "US" }, { "洛杉矶", "US" }, { "洛杉磯", "US" }, { "圣何塞", "US" }, { "聖何塞", "US" },
	{ "西雅图", "US" }, { "西雅圖", "US" }, { "硅谷", "US" }, { "纽约", "US" }, { "紐約", "US" },
	{ "united states", "US" }, { "los angeles", "US" }, { "san jose", "US" }, { "seattle", "US" }, { "new york", "US" }, { "silicon valley", "US" },
	{ "德国", "DE" }, { "德國", "DE" }, { "法兰克福", "DE" }, { "法蘭克福", "DE" }, { "germany", "DE" }, { "frankfurt", "DE" },
	{ "英国", "GB" }, { "英國", "GB" }, { "伦敦", "GB" }, { "倫敦", "GB" },
	{ "united kingdom", "GB" }, { "britain", "GB" }, { "london", "GB" }, { "england", "GB" },
	{ "法国", "FR" }, { "法國", "FR" }, { "巴黎", "FR" }, { "france", "FR" }, { "paris", "FR" },
	{ "荷兰", "NL" }, { "荷蘭", "NL" }, { "阿姆斯特丹", "NL" }, { "netherlands", "NL" }, { "amsterdam", "NL" },
	{ "加拿大", "CA" }, { "多伦多", "CA" }, { "温哥华", "CA" }, { "canada", "CA" }, { "toronto", "CA" }, { "vancouver", "CA" },
	{ "澳大利亚", "AU" }, { "澳洲", "AU" }, { "悉尼", "AU" }, { "墨尔本", "AU" }, { "australia", "AU" }, { "sydney", "AU" }, { "melbourne", "AU" },
	{ "印度", "IN" }, { "孟买", "IN" }, { "india", "IN" }, { "mumbai", "IN" },
	{ "俄罗斯", "RU" }, { "俄羅斯", "RU" }, { "莫斯科", "RU" }, { "russia", "RU" }, { "moscow", "RU" },
	{ "土耳其", "TR" }, { "伊斯坦布尔", "TR" }, { "turkey", "TR" }, { "istanbul", "TR" },
	{ "巴西", "BR" }, { "圣保罗", "BR" }, { "brazil", "BR" },
	{ "马来西亚", "MY" }, { "馬來西亞", "MY" }, { "吉隆坡", "MY" }, { "malaysia", "MY" },
	{ "泰国", "TH" }, { "泰國", "TH" }, { "曼谷", "TH" }, { "thailand", "TH" }, { "bangkok", "TH" },
	{ "越南", "VN" }, { "河内", "VN" }, { "胡志明", "VN" }, { "vietnam", "VN" },
	{ "菲律宾", "PH" }, { "菲律賓", "PH" }, { "马尼拉", "PH" }, { "philippines", "PH" }, { "manila", "PH" },
	{ "印度尼西亚", "ID" }, { "印尼", "ID" }, { "雅加达", "ID" }, { "indonesia", "ID" }, { "jakarta", "ID" },
	{ "阿联酋", "AE" }, { "阿聯酋", "AE" }, { "迪拜", "AE" }, { "dubai", "AE" },
	{ "瑞士", "CH" }, { "苏黎世", "CH" }, { "switzerland", "CH" }, { "zurich", "CH" },
	{ "瑞典", "SE" }, { "斯德哥尔摩", "SE" }, { "sweden", "SE" }, { "stockholm", "SE" },
	{ "芬兰", "FI" }, { "赫尔辛基", "FI" }, { "finland", "FI" }, { "helsinki", "FI" },
	{ "挪威", "NO" }, { "奥斯陆", "NO" }, { "norway", "NO" }, { "oslo", "NO" },
	{ "意大利", "IT" }, { "米兰", "IT" }, { "罗马", "IT" }, { "italy", "IT" }, { "milan", "IT" },
	{ "西班牙", "ES" }, { "马德里", "ES" }, { "spain", "ES" }, { "madrid", "ES" },
	{ "波兰", "PL" }, { "华沙", "PL" }, { "poland", "PL" }, { "warsaw", "PL" },
	{ "爱尔兰", "IE" }, { "都柏林", "IE" }, { "ireland", "IE" }, { "dublin", "IE" },
	{ "以色列", "IL" }, { "特拉维夫", "IL" }, { "israel", "IL" },
	{ "南非", "ZA" }, { "约翰内斯堡", "ZA" }, { "south africa", "ZA" }, { "johannesburg", "ZA" },
	{ "智利", "CL" }, { "圣地亚哥", "CL" }, { "chile", "CL" },
	{ "阿根廷", "AR" }, { "argentina", "AR" },
	{ "哥伦比亚", "CO" }, { "波哥大", "CO" }, { "colombia", "CO" },
	{ "沙特", "SA" }, { "吉达", "SA" }, { "saudi", "SA" },
	{ "乌克兰", "UA" }, { "基辅", "UA" }, { "ukraine", "UA" },
	{ "新西兰", "NZ" }, { "奥克兰", "NZ" }, { "new zealand", "NZ" },
}

local NODE_TOKENS = {
	{ "HKG", "HK" }, { "HK", "HK" },
	{ "TPE", "TW" }, { "KHH", "TW" }, { "TWN", "TW" }, { "TW", "TW" },
	{ "MFM", "MO" }, { "MO", "MO" },
	{ "TYO", "JP" }, { "OSA", "JP" }, { "NRT", "JP" }, { "KIX", "JP" }, { "JPN", "JP" }, { "JP", "JP" },
	{ "SIN", "SG" }, { "SGP", "SG" }, { "SG", "SG" },
	{ "ICN", "KR" }, { "SEL", "KR" }, { "KOR", "KR" }, { "KR", "KR" },
	{ "USA", "US" }, { "LAX", "US" }, { "SJC", "US" }, { "SEA", "US" }, { "NYC", "US" }, { "DFW", "US" }, { "ORD", "US" }, { "US", "US" },
	{ "FRA", "DE" }, { "DEU", "DE" }, { "DE", "DE" },
	{ "UK", "GB" }, { "LON", "GB" }, { "LHR", "GB" }, { "GBR", "GB" },
	{ "CDG", "FR" }, { "FR", "FR" },
	{ "AMS", "NL" }, { "NLD", "NL" }, { "NL", "NL" },
	{ "YYZ", "CA" }, { "YVR", "CA" }, { "CA", "CA" },
	{ "SYD", "AU" }, { "MEL", "AU" }, { "AUS", "AU" }, { "AU", "AU" },
	{ "BOM", "IN" }, { "IND", "IN" },
	{ "MOW", "RU" }, { "SVO", "RU" }, { "RUS", "RU" }, { "RU", "RU" },
	{ "IST", "TR" }, { "TUR", "TR" }, { "TR", "TR" },
	{ "GRU", "BR" }, { "BRA", "BR" }, { "BR", "BR" },
	{ "KUL", "MY" }, { "MYS", "MY" }, { "MY", "MY" },
	{ "BKK", "TH" }, { "THA", "TH" }, { "TH", "TH" },
	{ "SGN", "VN" }, { "HAN", "VN" }, { "VNM", "VN" }, { "VN", "VN" },
	{ "MNL", "PH" }, { "PHL", "PH" }, { "PH", "PH" },
	{ "CGK", "ID" }, { "IDN", "ID" },
	{ "DXB", "AE" }, { "UAE", "AE" }, { "AE", "AE" },
	{ "ZRH", "CH" }, { "CH", "CH" },
	{ "ARN", "SE" }, { "HEL", "FI" }, { "OSL", "NO" }, { "MXP", "IT" },
	{ "MAD", "ES" }, { "WAW", "PL" }, { "DUB", "IE" }, { "TLV", "IL" }, { "JNB", "ZA" },
}

local function is_info_pseudo_node(name)
	local s = trim(name or "")
	if s == "" then return false end
	local low = s:lower()
	for _, kw in ipairs({
		"剩余流量", "套餐到期", "距离下次重置", "下次重置", "到期时间",
		"流量重置", "重置日", "重置时间", "官网", "订阅", "最新网址",
		"建议：", "建议:", "请切换", "公告", "客服", "续费", "有效期",
	}) do
		if s:find(kw, 1, true) then return true end
	end
	for _, kw in ipairs({
		"traffic:", "traffic：", "expire:", "expire：", "expired:", "reset:", "reset：",
		"remaining", "bandwidth", "website:", "subscription", "notice:", "support:",
	}) do
		if low:find(kw, 1, true) then return true end
	end
	if low:find("%d+%.?%d*%s*[kmgtp]?b%s*/%s*%d+%.?%d*%s*[kmgtp]?b") then
		return true
	end
	return false
end

local function infer_node_cc(name)
	name = tostring(name or "")
	if name == "" then return "" end
	for _, pair in ipairs(NODE_FLAGS) do
		if name:find(pair[1], 1, true) then return pair[2] end
	end
	local lower = name:lower()
	for _, pair in ipairs(NODE_KW) do
		if lower:find(pair[1], 1, true) then return pair[2] end
	end
	local up = name:upper()
	local padded = " " .. up .. " "
	for _, pair in ipairs(NODE_TOKENS) do
		if padded:find("[^A-Z]" .. pair[1] .. "[^A-Z]") then
			return pair[2]
		end
	end
	-- Guarded GB country tag match: never match byte quantities like "64.75 GB" or "200GB"
	local cleaned = up:gsub("%d[%d%.]*%s*[KMGTPE]?B", " ")
	if cleaned:find("%[%s*GB%s*%]") or cleaned:find("%(%s*GB%s*%)") or cleaned:find("【%s*GB%s*】") then
		return "GB"
	end
	if (" " .. cleaned .. " "):find("[^A-Z0-9]GB[-_|%d%s]") then
		if not up:find("%d[%d%.%s]*GB") or up:find("[^%d%.%s]GB[-_|%d]") or up:find("^GB[-_|%d]") then
			return "GB"
		end
	end
	return ""
end

M.is_info_pseudo_node = is_info_pseudo_node
M.infer_node_cc = infer_node_cc

local function geo_fields(ip)
	if not D.geo_lookup or not ip or ip == "" then return "", "", "", "" end
	if ip:find(":", 1, true) or is_private_or_special(ip) then return "", "", "", "" end
	local g = D.geo_lookup(ip)
	if not g or g == "" or g:match("^Reserved") then return "", "", "", "" end
	local parts = split_fields(g, "|")
	local ctry = trim(parts[1] or "")
	local prov = trim(parts[2] or "")
	local city = trim(parts[3] or "")
	local isp = trim(parts[4] or "")
	local iso = trim(parts[5] or "")
	local cc = ""
	if iso ~= "" and iso ~= "0" then
		cc = iso
	elseif ctry == "中国" then
		cc = "CN"
	elseif ctry ~= "" and ctry ~= "0" then
		cc = ctry
	end
	if prov == "0" then prov = "" end
	if city == "0" then city = "" end
	if isp == "0" then isp = "" end
	return cc, prov, city, isp
end

local function build_proxymap(caps)
	local now = os.time()

	-- 1) Hub (Router WAN)
	local wp = build_wanpulse(caps)
	local wan_ip = tostring(wp.wan_ip or "")
	local hub_cc, hub_prov, hub_city, hub_isp = geo_fields(wan_ip)
	local latest = type(wp.latest) == "table" and wp.latest or {}
	local hub = {
		wan_dev = tostring(wp.wan_dev or ""),
		wan_up = wp.wan_up and true or false,
		wan_ip = wan_ip,
		wan_ip6 = tostring(wp.wan_ip6 or ""),
		cn_ms = latest.cn_ms,
		dns_ms = latest.dns_ms,
		proxy_ms = latest.proxy_ms,
		loss_pct = tonumber(wp.loss_pct) or 0,
		cc = hub_cc,
		province = hub_prov,
		city = hub_city,
		isp = hub_isp,
	}

	-- 2) Ingress (Trusted Proxies, WG-Home, Attack Countries)
	local tp_raw = D.trusted_proxies and D.trusted_proxies() or {}
	local trusted_proxies = {}
	for _, item in ipairs(tp_raw) do
		local ip = type(item) == "table" and item.ip or item
		if type(ip) == "string" and ip ~= "" then
			local cc, _, city, isp = geo_fields(ip)
			trusted_proxies[#trusted_proxies + 1] = {
				ip = ip,
				cc = cc,
				city = city,
				isp = isp,
			}
		end
	end

	local wg_feat_on = (not (caps and caps.features) or caps.features.wg ~= false)
	local wg_raw = (wg_feat_on and D.wg_status) and D.wg_status() or nil
	local wg_ok = (type(wg_raw) == "table" and wg_raw.success == true)
	local wg_peers = {}
	if wg_ok and type(wg_raw.peers) == "table" then
		for _, pr in ipairs(wg_raw.peers) do
			if type(pr) == "table" then
				wg_peers[#wg_peers + 1] = {
					name = tostring(pr.name or ""),
					public_key = tostring(pr.public_key or ""),
					tunnel_ip = tostring(pr.tunnel_ip or ""),
					allowed_ips = type(pr.allowed_ips) == "table" and pr.allowed_ips or {},
				}
			end
		end
	end
	local wg_info = {
		available = (wg_feat_on and caps.wg_home) and true or false,
		running = wg_ok and (wg_raw.service_running and true or false) or false,
		listening = wg_ok and (wg_raw.listening and true or false) or false,
		endpoint_host = wg_ok and tostring(wg_raw.endpoint_host or "") or "",
		listen_port = wg_ok and (tonumber(wg_raw.listen_port) or 0) or 0,
		addresses = (wg_ok and type(wg_raw.addresses) == "table") and wg_raw.addresses or {},
		server_public_key = wg_ok and tostring(wg_raw.server_public_key or "") or "",
		mtu = wg_ok and wg_raw.mtu or nil,
		peer_count = #wg_peers,
		peers = wg_peers,
	}

	local ir = M.ingressradar()
	local attack_countries = type(ir.countries) == "table" and ir.countries or {}

	-- 3) Egress (Ledger + Node Health + Live Connections)
	local pl = build_proxyledger(caps)
	local pl_node_map = {}
	for _, n in ipairs(pl.nodes or {}) do
		if n.name and n.name ~= "" then
			pl_node_map[n.name] = n
		end
	end

	local node_groups = {}
	for _, h in ipairs(pl.hosts or {}) do
		if h.node and h.node ~= "" and h.group and h.group ~= "" then
			node_groups[h.node] = node_groups[h.node] or {}
			node_groups[h.node][h.group] = true
		end
	end

	local proxy_mod = get_proxy()
	local info = caps.proxy_active and proxy_mod.detect(false) or nil
	local health_map, health_nodes = {}, {}
	if info and info.engine ~= "none" and proxy_mod.fetch_nodes_health then
		health_map, health_nodes = proxy_mod.fetch_nodes_health(info)
	end

	local live_node = {}
	local direct_reg_map = {}
	local active_proxy_flows, active_direct_flows = 0, 0

	if info and info.engine ~= "none" then
		local conns = proxy_mod.fetch_connections(info)
		for _, f in ipairs(conns or {}) do
			local fbytes = (tonumber(f.up) or 0) + (tonumber(f.dn) or 0)
			if f.is_direct then
				active_direct_flows = active_direct_flows + 1
				local dcc = geo_country(f.dst_ip)
				if dcc == "" and f.dst_ip and f.dst_ip ~= "" and not is_private_or_special(f.dst_ip) then
					dcc = "UN"
				end
				if dcc ~= "" then
					local dr = direct_reg_map[dcc]
					if not dr then
						dr = { cc = dcc, active_flows = 0, hosts = {} }
						direct_reg_map[dcc] = dr
					end
					dr.active_flows = dr.active_flows + 1
					local hname = (f.domain and f.domain ~= "" and f.domain) or (f.dst_ip or "")
					if hname ~= "" then
						dr.hosts[hname] = (dr.hosts[hname] or 0) + (fbytes > 0 and fbytes or 1)
					end
				end
			else
				active_proxy_flows = active_proxy_flows + 1
				local nname = (f.node and f.node ~= "") and f.node
					or ((f.outbound and f.outbound ~= "") and f.outbound or "")
				if nname ~= "" then
					local lv = live_node[nname]
					if not lv then
						lv = { active_flows = 0, live_bytes = 0, up = 0, dn = 0, hosts = {} }
						live_node[nname] = lv
					end
					lv.active_flows = lv.active_flows + 1
					lv.live_bytes = lv.live_bytes + fbytes
					lv.up = lv.up + (tonumber(f.up) or 0)
					lv.dn = lv.dn + (tonumber(f.dn) or 0)
					if f.domain and f.domain ~= "" then
						lv.hosts[f.domain] = (lv.hosts[f.domain] or 0) + (fbytes > 0 and fbytes or 1)
					end
					if f.outbound and f.outbound ~= "" then
						node_groups[nname] = node_groups[nname] or {}
						node_groups[nname][f.outbound] = true
					end
				end
			end
		end
	end

	local group_now = {}
	if info and info.engine ~= "none" and proxy_mod.fetch_group_now then
		group_now = proxy_mod.fetch_group_now(info) or {}
	end

	local cand_names = {}
	local seen_names = {}
	local function add_cand(name)
		if name and name ~= "" and not seen_names[name] then
			seen_names[name] = true
			cand_names[#cand_names + 1] = name
		end
	end
	for name in pairs(live_node) do add_cand(name) end
	for _, n in ipairs(pl.nodes or {}) do add_cand(n.name) end
	for _, n in ipairs(health_nodes or {}) do add_cand(n.name) end

	local egress_nodes = {}
	local total_proxy_bytes = 0
	for _, name in ipairs(cand_names) do
		local lv = live_node[name]
		local pn = pl_node_map[name]
		local hm = health_map[name]
		local has_health = hm ~= nil and (hm.latency_ms ~= nil or (hm.state ~= nil and hm.state ~= ""))
		local include = (lv ~= nil) or (pn ~= nil) or has_health
			or (hm ~= nil and info ~= nil and info.engine == "honk")
		local tot_b = pn and (tonumber(pn.bytes) or 0) or 0
		local act_f = lv and lv.active_flows or 0
		if include and is_info_pseudo_node(name) and tot_b == 0 and act_f == 0 then
			include = false
		end
		if include then
			local eff_b = pn and (tonumber(pn.effective_bytes) or 0) or 0
			local mult = pn and (tonumber(pn.mult) or 1) or 1
			total_proxy_bytes = total_proxy_bytes + tot_b

			local grps = {}
			if node_groups[name] then
				for gname in pairs(node_groups[name]) do grps[#grps + 1] = gname end
				table.sort(grps)
			end

			local merged_hosts = {}
			if pn and type(pn.top_hosts) == "table" then
				for _, th in ipairs(pn.top_hosts) do
					if th.host and th.host ~= "" then
						merged_hosts[th.host] = (merged_hosts[th.host] or 0) + (tonumber(th.bytes) or 0)
					end
				end
			end
			if lv then
				for dh, db in pairs(lv.hosts) do
					if not merged_hosts[dh] then
						merged_hosts[dh] = db
					end
				end
			end

			egress_nodes[#egress_nodes + 1] = {
				name = name,
				cc = infer_node_cc(name),
				protocol = hm and hm.protocol or nil,
				latency_ms = hm and hm.latency_ms or nil,
				state = hm and hm.state or nil,
				active_flows = lv and lv.active_flows or 0,
				live_bytes = lv and lv.live_bytes or 0,
				total_bytes = tot_b,
				effective_bytes = eff_b,
				mult = mult,
				groups = grps,
				top_hosts = top_host_list(merged_hosts, 5),
			}
		end
	end

	if total_proxy_bytes == 0 and type(pl.groups) == "table" then
		for _, g in ipairs(pl.groups) do
			total_proxy_bytes = total_proxy_bytes + (tonumber(g.bytes) or 0)
		end
	end

	table.sort(egress_nodes, function(a, b)
		if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end
		if a.live_bytes ~= b.live_bytes then return a.live_bytes > b.live_bytes end
		if a.total_bytes ~= b.total_bytes then return a.total_bytes > b.total_bytes end
		return a.name < b.name
	end)

	local reg_map = {}
	local reg_hosts = {}
	for _, n in ipairs(egress_nodes) do
		local rcc = (n.cc ~= "" and n.cc) or "UN"
		local r = reg_map[rcc]
		if not r then
			r = {
				cc = rcc,
				kind = "proxy",
				node_count = 0,
				active_flows = 0,
				total_bytes = 0,
				min_latency_ms = nil,
				nodes = {},
			}
			reg_map[rcc] = r
			reg_hosts[rcc] = {}
		end
		r.node_count = r.node_count + 1
		r.active_flows = r.active_flows + n.active_flows
		r.total_bytes = r.total_bytes + n.total_bytes
		if n.latency_ms and (not r.min_latency_ms or n.latency_ms < r.min_latency_ms) then
			r.min_latency_ms = n.latency_ms
		end
		r.nodes[#r.nodes + 1] = n.name
		for _, th in ipairs(n.top_hosts or {}) do
			if th.host and th.host ~= "" then
				reg_hosts[rcc][th.host] = (reg_hosts[rcc][th.host] or 0) + (tonumber(th.bytes) or 0)
			end
		end
	end

	local egress_regions = {}
	for rcc, r in pairs(reg_map) do
		r.top_hosts = top_host_list(reg_hosts[rcc], 5)
		egress_regions[#egress_regions + 1] = r
	end
	table.sort(egress_regions, function(a, b)
		if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end
		if a.total_bytes ~= b.total_bytes then return a.total_bytes > b.total_bytes end
		return a.cc < b.cc
	end)

	local direct_regions = {}
	for _, dr in pairs(direct_reg_map) do
		local sh = {}
		for _, item in ipairs(top_host_list(dr.hosts, 5)) do
			sh[#sh + 1] = item.host
		end
		direct_regions[#direct_regions + 1] = {
			cc = dr.cc,
			active_flows = dr.active_flows,
			sample_hosts = sh,
		}
	end
	table.sort(direct_regions, function(a, b)
		if a.active_flows ~= b.active_flows then return a.active_flows > b.active_flows end
		return a.cc < b.cc
	end)

	return ok({
		ts = now,
		engine = caps.proxy_engine,
		engine_label = caps.proxy_label,
		hub = hub,
		trusted_proxies = trusted_proxies,
		lucky = caps.lucky and true or false,
		wg = wg_info,
		attack_countries = attack_countries,
		fail_24h = tonumber(ir.fail_24h) or 0,
		auto_24h = tonumber(ir.auto_24h) or 0,
		realip_ok = ir.realip_ok and true or false,
		egress_nodes = egress_nodes,
		egress_regions = egress_regions,
		group_now = group_now,
		direct_egress = {
			active_flows = active_direct_flows,
			cn_ms = hub.cn_ms,
			regions = direct_regions,
		},
		active_proxy_flows = active_proxy_flows,
		active_direct_flows = active_direct_flows,
		total_proxy_bytes = total_proxy_bytes,
	})
end

function M.proxymap()
	return build_proxymap(M.capabilities(false))
end

function M.proxyselect(group_name, node_name)
	if type(group_name) ~= "string" or type(node_name) ~= "string" then
		return err("invalid group or node")
	end
	local gname = trim(group_name)
	local nname = trim(node_name)
	if gname == "" or #gname > 128 or gname:find("[\r\n%z]") then
		return err("invalid group")
	end
	if nname == "" or #nname > 128 or nname:find("[\r\n%z]") then
		return err("invalid node")
	end
	local proxy_mod = get_proxy()
	local info = proxy_mod.detect(false)
	if not info or info.engine == "none" then
		return err("未检测到 Honk / OpenClash / sing-box 代理内核")
	end
	if not proxy_mod.select_node then
		return err("proxy engine does not support node selection")
	end
	local ok_sel, msg = proxy_mod.select_node(info, gname, nname)
	if not ok_sel then
		return err(tostring(msg or "select failed"))
	end
	if proxy_mod.invalidate_meta then
		proxy_mod.invalidate_meta()
	end
	return ok({
		group = gname,
		node = nname,
		engine = info.engine,
		message = msg or "ok",
	})
end

-- ---------- 7. Module #6: DNS Radar & Passive Learning ----------

local function build_dnsradar(caps, range, opts)
	local feat = (caps and caps.features) or (jsonm.load_features and jsonm.load_features(sdir())) or nil
	if feat and feat.dns_radar == false then
		return ok({
			feature_enabled = false,
			domain_log = false,
			range = tostring(range or "24h"),
			hits = {},
			top_domains = {},
			hit_count = 0,
			top_clients = {},
			series = {},
			dns_learn_active = false,
			dns_learn_reason = "DNS 命中雷达已在功能模块中关闭",
			learned_count = 0,
			samples = {},
			dnssec_proxy = false,
		})
	end
	local dh = (D.domain_hits and D.domain_hits(40, range or "24h", opts)) or { enabled = false, count = 0, hits = {}, top_domains = {}, top_clients = {}, series = {} }
	local hits = type(dh.hits) == "table" and dh.hits or {}
	local top_domains = type(dh.top_domains) == "table" and dh.top_domains or {}
	local series = type(dh.series) == "table" and dh.series or {}

	local devs = D.collect_devices_lite and D.collect_devices_lite() or {}
	local dev_by_ip = {}
	for _, dv in ipairs(devs) do
		if dv.ip then dev_by_ip[dv.ip] = dv end
	end

	local cli_arr = {}
	if type(dh.top_clients) == "table" and #dh.top_clients > 0 then
		for _, c in ipairs(dh.top_clients) do
			local dv = c.ip and dev_by_ip[c.ip] or nil
			cli_arr[#cli_arr + 1] = {
				ip = c.ip,
				count = tonumber(c.count) or 0,
				name = (dv and (dv.host or dv.vendor)) or "",
			}
		end
	else
		local cli_map = {}
		for _, h in ipairs(hits) do
			if h.ip and h.ip ~= "" then
				cli_map[h.ip] = (cli_map[h.ip] or 0) + 1
			end
		end
		for ip, cnt in pairs(cli_map) do
			local dv = dev_by_ip[ip]
			cli_arr[#cli_arr + 1] = {
				ip = ip,
				count = cnt,
				name = (dv and (dv.host or dv.vendor)) or "",
			}
		end
		table.sort(cli_arr, function(a, b) return a.count > b.count end)
	end
	local top_clients = {}
	for i = 1, math.min(10, #cli_arr) do top_clients[i] = cli_arr[i] end

	-- Enrich recent hit entries with device display name
	for _, h in ipairs(hits) do
		local dv = h.ip and dev_by_ip[h.ip] or nil
		if dv then h.name = dv.host or dv.vendor or "" end
	end

	local dns_ips = load_json_map(PATHS.DNS_IPS, function() return {} end)
	local learned_count = 0
	local entries = {}
	for ip, e in pairs(dns_ips) do
		learned_count = learned_count + 1
		if type(e) == "table" then
			entries[#entries + 1] = {
				ip = ip,
				host = tostring(e.h or ""),
				ts = tonumber(e.t) or 0,
			}
		end
	end
	table.sort(entries, function(a, b) return a.ts > b.ts end)

	local apps = D.load_apps and D.load_apps() or nil
	local samples = {}
	for i = 1, math.min(15, #entries) do
		local e = entries[i]
		samples[i] = {
			ip = e.ip,
			host = e.host,
			app = classify_high(apps, "tcp", 443, e.ip, e.host),
			ts = e.ts,
		}
	end

	local dnssec_proxy = false
	local dc = read_all("/etc/dnsmasq.conf") or ""
	for line in dc:gmatch("[^\n]+") do
		if line:match("^%s*proxy%-dnssec%s*$") or line:match("^%s*proxy%-dnssec%s*#") then
			dnssec_proxy = true
			break
		end
	end

	return ok({
		feature_enabled = true,
		domain_log = dh.enabled and true or false,
		range = dh.range or tostring(range or "24h"),
		hits = hits,
		top_domains = top_domains,
		hit_count = tonumber(dh.count) or #hits,
		top_clients = top_clients,
		series = series,
		persisted_hours = tonumber(dh.persisted_hours) or 0,
		retention_days = tonumber(dh.retention_days) or 30,
		dns_learn_active = caps.dns_learn and true or false,
		dns_learn_reason = caps.dns_learn_reason or "",
		learned_count = learned_count,
		samples = samples,
		dnssec_proxy = dnssec_proxy,
	})
end

function M.dnsradar(range)
	return build_dnsradar(M.capabilities(false), range)
end

function M.devicetimeline()
	if D.presence_view then return D.presence_view() end
	return err("presence module missing")
end

-- ---------- 8. Batched Single-VM Snapshot ----------

function M.modules_snapshot(wants_csv)
	local caps = M.capabilities(false)
	local out = {}
	local keys = {}

	if type(wants_csv) == "table" then
		for _, k in ipairs(wants_csv) do keys[#keys + 1] = trim(k) end
	elseif type(wants_csv) == "string" and wants_csv ~= "" then
		for k in (wants_csv .. ","):gmatch("([^,]*),") do
			local tk = trim(k)
			if tk ~= "" then keys[#keys + 1] = tk end
		end
	end

	for _, k in ipairs(keys) do
		if k == "proxy_ledger" then
			out[k] = build_proxyledger(caps)
		elseif k == "autodirect" then
			out[k] = build_autodirectview(caps)
		elseif k == "live_flows" or k == "liveflows" then
			out[k] = build_liveflows(caps, 30, "all", "")
		elseif k == "wan_pulse" then
			out[k] = build_wanpulse(caps)
		elseif k == "ingress_radar" then
			out[k] = M.ingressradar()
		elseif k == "dns_radar" then
			out[k] = build_dnsradar(caps, nil, { skip_collect = true })
		elseif k == "proxy_map" or k == "proxymap" then
			out[k] = build_proxymap(caps)
		elseif k == "device_timeline" or k == "devicetimeline" then
			out[k] = M.devicetimeline()
		elseif k == "groups_curfew" then
			local g = D.group_list and D.group_list() or { groups = {} }
			local p = D.port_list and D.port_list() or { rules = {} }
			local ps = D.port_presets and D.port_presets() or { presets = {} }
			out[k] = {
				groups = g.groups or {},
				ports = p.rules or {},
				presets = ps.presets or {},
			}
		end
	end

	return ok({
		capabilities = caps,
		modules = out,
	})
end

function M.featuresget()
	local feat = jsonm.load_features(sdir())
	local mem_kb = 0
	local mf = io.open("/proc/meminfo", "r")
	if mf then
		local first = mf:read("*l") or ""
		mf:close()
		mem_kb = tonumber(first:match("(%d+)")) or 0
	end
	local mem_mb = math.floor(mem_kb / 1024)
	return ok({
		features = feat,
		profile = feat.profile,
		mem_total_mb = mem_mb,
		recommend_full = (feat.profile == "light" and mem_mb >= 512) and true or false,
		presets = {
			light = jsonm.FEATURES_LIGHT,
			full = jsonm.FEATURES_FULL,
		},
	})
end

function M.featuresset(payload)
	local raw = payload
	if type(raw) == "string" then
		if raw == "light" or raw == "full" then
			-- preset shortcut
		else
			if raw == "" or #raw > 2048 then return err("invalid payload") end
			local ok_p, parsed = pcall(jsonc.parse, raw)
			if not ok_p or type(parsed) ~= "table" or #parsed > 0 then
				return err("invalid json payload")
			end
			if type(parsed.profile) == "string" and (parsed.profile == "light" or parsed.profile == "full") then
				raw = parsed.profile
			else
				raw = parsed
			end
		end
	end
	if type(raw) ~= "string" and type(raw) ~= "table" then
		return err("invalid features payload")
	end
	local val, serr, prev = jsonm.save_features(sdir(), raw)
	if not val then return err(serr or "save failed") end
	prev = prev or val
	-- Immediately release or restore dnsmasq rules when adblock toggles
	if prev.adblock ~= val.adblock and D.apply_domains then
		pcall(D.apply_domains)
	end
	-- Stop running passive DNS learner immediately when disabled
	if prev.dns_learn ~= false and val.dns_learn == false and D.stop_dnslearn then
		pcall(D.stop_dnslearn)
	end
	-- Immediately reconcile inet zora_tag when game_qos or appid toggles
	local qos_changed = ((prev.game_qos ~= false) ~= (val.game_qos ~= false))
		or ((prev.appid ~= false) ~= (val.appid ~= false))
	if qos_changed and D.apply_qos then
		pcall(D.apply_qos)
	end
	return ok({ ok = true, features = val, profile = val.profile })
end

-- ---------- 9. Unified Storage & Data Management ----------

local function storage_paths()
	local sd = sdir()
	local td = D.TMP_DIR or "/tmp"
	local appstat_path = D.APPSTAT_FILE or (sd .. "/appstats.json")
	return {
		sd = sd,
		td = td,
		appstat = appstat_path,
		appips = D.APPIPS_FILE or (sd .. "/app_ips.json"),
		traffic_flash = {
			D.HIST_FILE or (sd .. "/traffic_history.json"),
			D.MINS_FILE or (sd .. "/traffic_mins.json"),
		},
		traffic_tmpfs = {
			D.LIVE_FILE or (td .. "/zora-traffic-live.json"),
			D.HIST_TMP or (td .. "/zora-traffic-hist.json"),
			D.MINS_TMP or (td .. "/zora-traffic-mins.json"),
			D.MINCUR_TMP or (td .. "/zora-traffic-mincur.json"),
			td .. "/zora-traffic-honk.json",
			td .. "/zora-traffic-ct.json",
			td .. "/zora-traffic-wan.json",
			td .. "/zora-ct-app.json",
			td .. "/zora-traffic-flush.ts",
		},
		presence_flash = { D.PRESENCE_FILE or (sd .. "/presence.json") },
		presence_tmpfs = { D.PRESENCE_TMP or (td .. "/zora-presence.json") },
		devapps_flash = { D.DEVAPPS_FILE or (sd .. "/devapps.json") },
		devapps_tmpfs = {
			D.DEVAPPS_TMP or (td .. "/zora-devapps.json"),
			D.DESTS_TMP or (td .. "/zora-app-dests.json"),
		},
		loginlog_flash = {
			D.LOGIN_LOG or (sd .. "/login.log"),
			sd .. "/block-audit.log",
		},
		evlog_tmpfs = { D.EVLOG_FILE or (td .. "/zora-events.log") },
		dnshits_flash = { D.DNSHITS_FILE or (sd .. "/dnshits.json") },
		dnshits_tmpfs = {
			td .. "/zora-dnshits-cursor.json",
			td .. "/zora-dnshits-cache.json",
		},
		legacy_flash = {
			sd .. "/fakeip.json",
			sd .. "/ct_seen.json",
			sd .. "/honk_pending.json",
			sd .. "/honk_seen.json",
		},
	}
end

local function stat_file_bytes(path)
	local st = fs.stat(path)
	if type(st) == "table" then
		return tonumber(st.size) or 0, true
	end
	return 0, false
end

local function sum_path_list(paths, seen_set)
	local total = 0
	local files = {}
	for _, p in ipairs(paths or {}) do
		local sz, exists = stat_file_bytes(p)
		if exists then
			total = total + sz
			files[#files + 1] = p
			if seen_set and seen_set[p] == nil then
				seen_set[p] = sz
			end
		end
	end
	return total, files
end

local function merge_file_lists(a, b)
	local out = {}
	for _, p in ipairs(a or {}) do out[#out + 1] = p end
	for _, p in ipairs(b or {}) do out[#out + 1] = p end
	return out
end

local function count_keys(t)
	if type(t) ~= "table" then return 0 end
	local n = 0
	for _ in pairs(t) do n = n + 1 end
	return n
end

function M.storagestatus()
	local sp = storage_paths()
	local pol = jsonm.load_storage_policy(D.STATE_DIR)
	local seen_flash, seen_tmpfs = {}, {}
	local items = {}

	-- 1. traffic
	local tr_f, tr_ff = sum_path_list(sp.traffic_flash, seen_flash)
	local tr_t, tr_tf = sum_path_list(sp.traffic_tmpfs, seen_tmpfs)
	items[#items + 1] = {
		id = "traffic",
		location = "flash+tmpfs",
		flash_bytes = tr_f,
		tmpfs_bytes = tr_t,
		bytes = tr_f + tr_t,
		retention = string.format("3m(1s) · %dd(1m) · %dd(1h) · %dd(1d)",
			pol.traffic_1m_days, pol.traffic_1h_days, pol.traffic_1d_days),
		cleanable = true,
		files = merge_file_lists(tr_ff, tr_tf),
	}

	-- 2. proxyledger (embedded inside appstats.json; do not double-count in flash_total_bytes)
	local st_app = load_json_map(sp.appstat, function() return {} end)
	local pl_counts = {
		groups = count_keys(st_app.proxy),
		nodes = count_keys(st_app.node),
		hosts = count_keys(st_app.ph),
		days = count_keys(st_app.pdays),
	}
	local pl_est = 0
	if pl_counts.groups + pl_counts.nodes + pl_counts.hosts + pl_counts.days > 0 then
		local ok_enc, enc = pcall(jsonc.stringify, {
			proxy = st_app.proxy or {},
			node = st_app.node or {},
			ph = st_app.ph or {},
			pdays = st_app.pdays or {},
		})
		if ok_enc and type(enc) == "string" then pl_est = #enc end
	end
	local _, appstat_exists = stat_file_bytes(sp.appstat)
	items[#items + 1] = {
		id = "proxyledger",
		location = "flash",
		flash_bytes = pl_est,
		tmpfs_bytes = 0,
		bytes = pl_est,
		counts = pl_counts,
		retention = string.format("%dd daily + total", pol.ledger_days),
		cleanable = true,
		files = appstat_exists and { sp.appstat } or {},
	}

	-- 3. appstats
	local as_f, as_ff = sum_path_list({ sp.appstat, sp.appips }, seen_flash)
	items[#items + 1] = {
		id = "appstats",
		location = "flash",
		flash_bytes = as_f,
		tmpfs_bytes = 0,
		bytes = as_f,
		retention = string.format("%dd rolling", pol.app_days),
		cleanable = true,
		files = as_ff,
	}

	-- 4. presence
	local pr_f, pr_ff = sum_path_list(sp.presence_flash, seen_flash)
	local pr_t, pr_tf = sum_path_list(sp.presence_tmpfs, seen_tmpfs)
	items[#items + 1] = {
		id = "presence",
		location = "flash+tmpfs",
		flash_bytes = pr_f,
		tmpfs_bytes = pr_t,
		bytes = pr_f + pr_t,
		retention = string.format("25h slots · 300 events · %dd offline", pol.presence_days),
		cleanable = true,
		files = merge_file_lists(pr_ff, pr_tf),
	}

	-- 5. devapps
	local da_f, da_ff = sum_path_list(sp.devapps_flash, seen_flash)
	local da_t, da_tf = sum_path_list(sp.devapps_tmpfs, seen_tmpfs)
	items[#items + 1] = {
		id = "devapps",
		location = "flash+tmpfs",
		flash_bytes = da_f,
		tmpfs_bytes = da_t,
		bytes = da_f + da_t,
		retention = string.format("%dd rolling", pol.app_days),
		cleanable = true,
		files = merge_file_lists(da_ff, da_tf),
	}

	-- 6. loginlog
	local ll_f, ll_ff = sum_path_list(sp.loginlog_flash, seen_flash)
	items[#items + 1] = {
		id = "loginlog",
		location = "flash",
		flash_bytes = ll_f,
		tmpfs_bytes = 0,
		bytes = ll_f,
		retention = string.format("rolling ≤%dKB", pol.log_max_kb),
		cleanable = true,
		files = ll_ff,
	}

	-- 7. evlog
	local ev_t, ev_tf = sum_path_list(sp.evlog_tmpfs, seen_tmpfs)
	items[#items + 1] = {
		id = "evlog",
		location = "tmpfs",
		flash_bytes = 0,
		tmpfs_bytes = ev_t,
		bytes = ev_t,
		retention = string.format("%d–%d lines / %dKB", pol.evlog_max_lines, pol.evlog_max_lines + 200, pol.log_max_kb),
		cleanable = true,
		files = ev_tf,
	}

	-- 7.5. dnshits
	local dh_f, dh_ff = sum_path_list(sp.dnshits_flash, seen_flash)
	local dh_t, dh_tf = sum_path_list(sp.dnshits_tmpfs, seen_tmpfs)
	items[#items + 1] = {
		id = "dnshits",
		location = "flash+tmpfs",
		flash_bytes = dh_f,
		tmpfs_bytes = dh_t,
		bytes = dh_f + dh_t,
		retention = string.format("%dd hourly + 300 recent", pol.dnshits_days or 30),
		cleanable = true,
		files = merge_file_lists(dh_ff, dh_tf),
	}

	-- 8. legacy (only included when obsolete remnants exist with > 0 bytes)
	local lg_f, lg_ff = sum_path_list(sp.legacy_flash, seen_flash)
	if lg_f > 0 then
		items[#items + 1] = {
			id = "legacy",
			location = "flash",
			flash_bytes = lg_f,
			tmpfs_bytes = 0,
			bytes = lg_f,
			retention = "obsolete",
			cleanable = true,
			files = lg_ff,
		}
	end

	local flash_total, tmpfs_total = 0, 0
	for _, sz in pairs(seen_flash) do flash_total = flash_total + sz end
	for _, sz in pairs(seen_tmpfs) do tmpfs_total = tmpfs_total + sz end

	return ok({
		ok = true,
		flash_total_bytes = flash_total,
		tmpfs_total_bytes = tmpfs_total,
		policy = pol,
		items = items,
	})
end

local function trim_text_log_cap(path, max_lines, max_bytes)
	if not path or path == "" then return true end
	local st = fs.stat(path)
	local sz = st and (tonumber(st.size) or 0) or 0
	if sz <= max_bytes then return true end
	local fh = io.open(path, "r")
	if not fh then return true end
	local lines = {}
	for line in fh:lines() do
		if line ~= "" then lines[#lines + 1] = line end
	end
	fh:close()
	local keep = jsonm.trim_lines_to_limits(lines, max_lines, max_bytes)
	local tmp = path .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local w = io.open(tmp, "w")
	if not w then return false end
	local okw = w:write(table.concat(keep, "\n"), "\n")
	local okc = w:close()
	if okw and okc ~= false then
		if not os.rename(tmp, path) then
			os.remove(tmp)
			return false
		end
		return true
	end
	os.remove(tmp)
	return false
end

function M.storagepolicyset(payload)
	local raw = payload
	if type(raw) == "string" then
		if raw == "" or #raw > 4096 then return err("invalid payload") end
		local ok_p, parsed = pcall(jsonc.parse, raw)
		if not ok_p or type(parsed) ~= "table" then return err("invalid json payload") end
		raw = parsed
	end
	if type(raw) ~= "table" or #raw > 0 then return err("payload must be object") end

	local cur = jsonm.load_storage_policy(D.STATE_DIR)
	local merged = {}
	for k, v in pairs(cur) do merged[k] = v end
	for k, v in pairs(raw) do
		if jsonm.STORAGE_POLICY_DEFAULTS[k] == nil then
			return err("unknown policy field: " .. tostring(k))
		end
		local n = tonumber(v)
		if not n or n ~= n or n == math.huge or n == -math.huge then
			return err("invalid value for " .. tostring(k))
		end
		merged[k] = n
	end

	local pol, serr = jsonm.save_storage_policy(D.STATE_DIR, merged)
	if not pol then return err(serr or "save failed") end

	-- Immediately enforce tighter limits across all governed datasets
	local warnings = {}
	if D.traffic_apply_policy then
		local ok_t, res_t = pcall(D.traffic_apply_policy)
		if not ok_t or res_t == false then warnings[#warnings + 1] = "traffic" end
	end
	local sp = storage_paths()
	local lk = jsonm.lock(sp.appstat, 3)
	if lk then
		local st = load_json_map(sp.appstat, function() return nil end)
		if type(st) == "table" then
			local ch = false
			if type(st.pdays) == "table" then
				local keys = {}
				for d in pairs(st.pdays) do keys[#keys + 1] = d end
				if #keys > pol.ledger_days then
					table.sort(keys)
					for i = 1, #keys - pol.ledger_days do st.pdays[keys[i]] = nil end
					ch = true
				end
			end
			if type(st.hist) == "table" then
				local hkeys = {}
				for d in pairs(st.hist) do hkeys[#hkeys + 1] = d end
				if #hkeys > pol.app_days then
					table.sort(hkeys)
					for i = 1, #hkeys - pol.app_days do st.hist[hkeys[i]] = nil end
					ch = true
				end
			end
			if ch then
				if save_json_map(sp.appstat, st) == false then
					warnings[#warnings + 1] = "appstat"
				end
			end
		end
		jsonm.unlock(lk)
	end
	if D.devapps_apply_policy then
		local ok_da, res_da = pcall(D.devapps_apply_policy)
		if not ok_da or res_da == false then warnings[#warnings + 1] = "devapps" end
	end
	if D.presence_apply_policy then
		local ok_pr, res_pr = pcall(D.presence_apply_policy)
		if not ok_pr or res_pr == false then warnings[#warnings + 1] = "presence" end
	end
	if D.evlog_apply_policy then
		local ok_ev, res_ev = pcall(D.evlog_apply_policy)
		if not ok_ev or res_ev == false then warnings[#warnings + 1] = "evlog" end
	end
	if D.dnshits_apply_policy then
		local ok_dh, res_dh = pcall(D.dnshits_apply_policy)
		if not ok_dh or res_dh == false then warnings[#warnings + 1] = "dnshits" end
	end
	local cap_b = pol.log_max_kb * 1024
	if not trim_text_log_cap(sp.loginlog_flash and sp.loginlog_flash[1], 5000, cap_b) then warnings[#warnings + 1] = "login_log" end
	if not trim_text_log_cap(sp.loginlog_flash and sp.loginlog_flash[2], 1000, cap_b) then warnings[#warnings + 1] = "audit_log" end

	local status = M.storagestatus()
	return ok({ ok = true, policy = pol, storage = status, warnings = #warnings > 0 and warnings or nil })
end

function M.storageclean(target, confirm)
	if tostring(confirm or "") ~= "yes" then
		return err("confirmation required: confirm=yes")
	end
	target = trim(tostring(target or "")):lower()
	local sp = storage_paths()

	local function remove_list(paths)
		local freed = 0
		for _, p in ipairs(paths or {}) do
			local sz, exists = stat_file_bytes(p)
			if exists then
				os.remove(p)
				freed = freed + sz
			end
		end
		return freed
	end

	if target == "traffic" then
		local b1 = (sum_path_list(sp.traffic_flash) or 0) + (sum_path_list(sp.traffic_tmpfs) or 0)
		if D.traffic_reset then
			local r = D.traffic_reset()
			if type(r) == "table" and (r.success == false or r.ok == false) then
				return r
			end
		else
			remove_list(sp.traffic_flash)
			remove_list(sp.traffic_tmpfs)
		end
		local b2 = (sum_path_list(sp.traffic_flash) or 0) + (sum_path_list(sp.traffic_tmpfs) or 0)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, b1 - b2) })

	elseif target == "proxyledger" then
		local b1 = stat_file_bytes(sp.appstat)
		local r = M.proxyledgerprune("all")
		if type(r) == "table" and (r.success == false or r.ok == false) then
			return r
		end
		local b2 = stat_file_bytes(sp.appstat)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, b1 - b2) })

	elseif target == "appstats" then
		local b1 = stat_file_bytes(sp.appstat) + stat_file_bytes(sp.appips)
		local lk = jsonm.lock(sp.appstat, 5)
		if not lk then return err("busy") end
		local st = load_json_map(sp.appstat, function() return {} end)
		-- Preserve proxy ledger fields (proxy, node, ph, pdays); reset app counters only
		st.apps = {}
		st.dev = {}
		st.low = nil
		st.hist = {}
		local saved = save_json_map(sp.appstat, st)
		jsonm.unlock(lk)
		if not saved then return err("cannot save appstats") end
		save_json_map(sp.appips, {})
		if D.invalidate_idx then pcall(D.invalidate_idx) end
		local b2 = stat_file_bytes(sp.appstat) + stat_file_bytes(sp.appips)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, b1 - b2) })

	elseif target == "presence" then
		local freed = remove_list(sp.presence_tmpfs) + remove_list(sp.presence_flash)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = freed })

	elseif target == "devapps" then
		local freed = remove_list(sp.devapps_tmpfs) + remove_list(sp.devapps_flash)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = freed })

	elseif target == "loginlog" then
		local freed = 0
		for _, p in ipairs(sp.loginlog_flash) do
			local sz, exists = stat_file_bytes(p)
			if exists then
				local f = io.open(p, "w")
				if f then f:close() end
				freed = freed + sz
			end
		end
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = freed })

	elseif target == "evlog" then
		local b1 = sum_path_list(sp.evlog_tmpfs) or 0
		if D.evlog_clear then
			local r = D.evlog_clear()
			if type(r) == "table" and (r.success == false or r.ok == false) then
				return r
			end
		else
			for _, p in ipairs(sp.evlog_tmpfs) do
				local _, exists = stat_file_bytes(p)
				if exists then
					local f = io.open(p, "w")
					if f then f:close() end
				end
			end
		end
		local b2 = sum_path_list(sp.evlog_tmpfs) or 0
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, b1 - b2) })

	elseif target == "dnshits" then
		local b1 = (sum_path_list(sp.dnshits_flash) or 0) + (sum_path_list(sp.dnshits_tmpfs) or 0)
		if D.dnshits_clear then
			pcall(D.dnshits_clear)
		else
			remove_list(sp.dnshits_flash)
			remove_list(sp.dnshits_tmpfs)
		end
		local b2 = (sum_path_list(sp.dnshits_flash) or 0) + (sum_path_list(sp.dnshits_tmpfs) or 0)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = math.max(0, b1 - b2) })

	elseif target == "legacy" then
		local freed = remove_list(sp.legacy_flash)
		return ok({ ok = true, target = target, cleaned = true, freed_bytes = freed })
	end

	return err("invalid target: " .. target)
end

return M
