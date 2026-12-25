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

	local has_dnslearn = (fs.access("/usr/sbin/zora-dnslearn") ~= nil)
	local dns_ips_ok = (fs.access(PATHS.DNS_IPS) ~= nil)
	local dns_learn = false
	local dns_learn_reason = ""
	if not sc.has_tcpdump then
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
	}
end

-- ---------- 2. Module #1: Proxy Quota & Node Ledger ----------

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

local function build_proxyledger(caps)
	if not caps.proxy_active then
		return ok({
			available = false,
			engine = "none",
			reason = "未检测到 Honk / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗",
			groups = {},
			nodes = {},
			hosts = {},
			budgets = {},
		})
	end

	local appstat_path = D.APPSTAT_FILE or (sdir() .. "/appstats.json")
	local st = load_json_map(appstat_path, function() return {} end)
	local budgets = load_budgets()

	local group_hosts, node_hosts, hosts_list = {}, {}, {}
	for host, e0 in pairs(st.ph or {}) do
		if type(e0) == "table" then
			local hb = tonumber(e0.b) or 0
			local gmap = type(e0.g) == "table" and e0.g
				or (type(e0.g) == "string" and e0.g ~= "" and { [e0.g] = hb } or {})
			local nmap = type(e0.n) == "table" and e0.n
				or (type(e0.n) == "string" and e0.n ~= "" and { [e0.n] = hb } or {})

			for g, gb in pairs(gmap) do
				group_hosts[g] = group_hosts[g] or {}
				group_hosts[g][host] = (group_hosts[g][host] or 0) + (tonumber(gb) or 0)
			end
			for n, nb in pairs(nmap) do
				node_hosts[n] = node_hosts[n] or {}
				node_hosts[n][host] = (node_hosts[n][host] or 0) + (tonumber(nb) or 0)
			end
			if hb > 0 then
				hosts_list[#hosts_list + 1] = {
					host = host,
					bytes = hb,
					group = top_key(gmap),
					node = top_key(nmap),
				}
			end
		end
	end

	table.sort(hosts_list, function(a, b) return a.bytes > b.bytes end)
	local top_hosts = {}
	for i = 1, math.min(30, #hosts_list) do top_hosts[i] = hosts_list[i] end

	local groups = {}
	for name, raw_b in pairs(st.proxy or {}) do
		local bytes = tonumber(raw_b) or 0
		local cfg = budgets.groups[name]
		local mult = (type(cfg) == "table" and tonumber(cfg.mult)) or 1
		local limit_gb = (type(cfg) == "table" and tonumber(cfg.limit_gb)) or 0
		groups[#groups + 1] = {
			name = name,
			bytes = bytes,
			mult = mult,
			effective_bytes = math.floor(bytes * mult),
			limit_gb = limit_gb,
			top_hosts = top_host_list(group_hosts[name], 5),
		}
	end
	table.sort(groups, function(a, b)
		if a.effective_bytes ~= b.effective_bytes then return a.effective_bytes > b.effective_bytes end
		return a.name < b.name
	end)

	local nodes = {}
	for name, raw_b in pairs(st.node or {}) do
		local bytes = tonumber(raw_b) or 0
		local cfg = budgets.nodes[name]
		local mult = (type(cfg) == "table" and tonumber(cfg.mult)) or 1
		local limit_gb = (type(cfg) == "table" and tonumber(cfg.limit_gb)) or 0
		nodes[#nodes + 1] = {
			name = name,
			bytes = bytes,
			mult = mult,
			effective_bytes = math.floor(bytes * mult),
			limit_gb = limit_gb,
			top_hosts = top_host_list(node_hosts[name], 5),
		}
	end
	table.sort(nodes, function(a, b)
		if a.effective_bytes ~= b.effective_bytes then return a.effective_bytes > b.effective_bytes end
		return a.name < b.name
	end)

	return ok({
		available = true,
		engine = caps.proxy_engine,
		engine_label = caps.proxy_label,
		groups = groups,
		nodes = nodes,
		hosts = top_hosts,
		budgets = budgets,
	})
end

function M.proxyledger()
	return build_proxyledger(M.capabilities(false))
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

local function read_autodirect_cfg(sd)
	local cfg = load_json_map(sd .. "/autodirect.json", function() return {} end)
	if type(cfg) ~= "table" then cfg = {} end
	local hr = tonumber(cfg.run_hour)
	if not hr or hr < 0 or hr > 23 then
		hr = 2
	else
		hr = math.floor(hr)
	end
	return cfg, (cfg.enabled == true), hr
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
	local _, ad_enabled, ad_hour = read_autodirect_cfg(sd)
	local dry_info = read_autodirect_dry()

	if not caps.proxy_active then
		return ok({
			available = false,
			writable = false,
			engine = "none",
			reason = "未检测到 Honk / OpenClash / sing-box 代理内核，暂无兜底分流数据",
			enabled = ad_enabled,
			run_hour = ad_hour,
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
		and action ~= "set_enabled" and action ~= "set_hour" then
		return err("invalid action")
	end

	local sd = sdir()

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

local function probe_local_dns_ms(seed)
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
		local sent = sock:sendto(pkt, "127.0.0.1", 53)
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

	local ping_out = sys.exec("ping -c 1 -W 2 223.5.5.5 2>/dev/null") or ""
	local ping_ms = ping_out:match("time=([%d%.]+)")
	local cn_ms = ping_ms and (math.floor((tonumber(ping_ms) or 0) * 10 + 0.5) / 10) or nil
	local cn_loss = cn_ms and 0 or 1

	local dns_ms = probe_local_dns_ms(now)

	local proxy_ms = nil
	if caps.proxy_active then
		local p = get_proxy().detect(false)
		local pms = get_proxy().probe_proxy_latency(p)
		proxy_ms = pms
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
				}
			end
		end
	end
	table.sort(block_arr, function(a, b) return a.ts > b.ts end)
	local recent_blocks = {}
	for i = 1, math.min(15, #block_arr) do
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

	local wg_raw = D.wg_status and D.wg_status() or nil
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
		available = caps.wg_home and true or false,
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

local function build_dnsradar(caps)
	local dh = (D.domain_hits and D.domain_hits(30)) or { enabled = false, count = 0, hits = {} }
	local hits = type(dh.hits) == "table" and dh.hits or {}

	local devs = D.collect_devices_lite and D.collect_devices_lite() or {}
	local dev_by_ip = {}
	for _, dv in ipairs(devs) do
		if dv.ip then dev_by_ip[dv.ip] = dv end
	end

	local cli_map = {}
	for _, h in ipairs(hits) do
		if h.ip and h.ip ~= "" then
			cli_map[h.ip] = (cli_map[h.ip] or 0) + 1
		end
	end
	local cli_arr = {}
	for ip, cnt in pairs(cli_map) do
		local dv = dev_by_ip[ip]
		cli_arr[#cli_arr + 1] = {
			ip = ip,
			count = cnt,
			name = (dv and (dv.host or dv.vendor)) or "",
		}
	end
	table.sort(cli_arr, function(a, b) return a.count > b.count end)
	local top_clients = {}
	for i = 1, math.min(10, #cli_arr) do top_clients[i] = cli_arr[i] end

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
		domain_log = dh.enabled and true or false,
		hits = hits,
		hit_count = tonumber(dh.count) or #hits,
		top_clients = top_clients,
		dns_learn_active = caps.dns_learn and true or false,
		dns_learn_reason = caps.dns_learn_reason or "",
		learned_count = learned_count,
		samples = samples,
		dnssec_proxy = dnssec_proxy,
	})
end

function M.dnsradar()
	return build_dnsradar(M.capabilities(false))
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
			out[k] = build_dnsradar(caps)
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

return M
