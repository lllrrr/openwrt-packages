-- zora/devices.lua — 单一所有权的设备状态文件读写
-- blocked / names / whitelist / groups / ports / schedule / aliases / panic

local jsonm = require "zora.json"
local jsonc = require "luci.jsonc"

local M, F, cache = {}, {}, {}

local SCOPE_RANK = { wan_only = 1, infra_only = 2, full_isolate = 3 }
local SCOPE_DEF = {
	wan_only     = { scope = "wan_only",     action = "reject", allow_dhcp = true,  allow_dns = true,  allow_ping = true,  allow_lan_fwd = true,  allow_local_ports = "" },
	infra_only   = { scope = "infra_only",   action = "reject", allow_dhcp = true,  allow_dns = true,  allow_ping = false, allow_lan_fwd = true,  allow_local_ports = "" },
	full_isolate = { scope = "full_isolate", action = "drop",   allow_dhcp = false, allow_dns = false, allow_ping = false, allow_lan_fwd = false, allow_local_ports = "" },
}

local function norm_ports(v)
	local seen, list = {}, {}
	local function add(tok)
		local n = tonumber(tok)
		if n and n >= 1 and n <= 65535 and math.floor(n) == n and not seen[n] then
			seen[n] = true
			list[#list + 1] = n
		end
	end
	if type(v) == "string" then
		for tok in v:gmatch("[^,%s;]+") do add(tok) end
	elseif type(v) == "table" then
		for _, tok in ipairs(v) do add(tok) end
	end
	table.sort(list)
	while #list > 16 do list[#list] = nil end
	local out = {}
	for i = 1, #list do out[i] = tostring(list[i]) end
	return table.concat(out, ",")
end

function M.norm_policy(raw, default_scope)
	local ds = SCOPE_DEF[default_scope] and default_scope or "wan_only"
	local t = raw
	if type(t) == "string" then
		local s = t:match("^%s*(.-)%s*$")
		if SCOPE_DEF[s] then
			t = { scope = s }
		elseif s ~= "" then
			local ok_p, parsed = pcall(jsonc.parse, s)
			t = (ok_p and type(parsed) == "table") and parsed or nil
		else
			t = nil
		end
	end
	if type(t) ~= "table" then t = {} end
	local sc = SCOPE_DEF[t.scope] and t.scope or ds
	local d = SCOPE_DEF[sc]
	local act = (t.action == "drop" or t.action == "reject") and t.action or d.action
	if sc == "full_isolate" then
		return { scope = "full_isolate", action = act, allow_dhcp = false, allow_dns = false, allow_ping = false, allow_lan_fwd = false, allow_local_ports = "" }
	end
	local function bv(k)
		if type(t[k]) == "boolean" then return t[k] end
		if t[k] == 1 or t[k] == "1" or t[k] == "true" then return true end
		if t[k] == 0 or t[k] == "0" or t[k] == "false" then return false end
		return d[k]
	end
	return {
		scope = sc,
		action = act,
		allow_dhcp = (sc == "wan_only") and true or bv("allow_dhcp"),
		allow_dns = bv("allow_dns"),
		allow_ping = (sc == "wan_only") and true or bv("allow_ping"),
		allow_lan_fwd = bv("allow_lan_fwd"),
		allow_local_ports = (sc == "infra_only") and norm_ports(t.allow_local_ports) or "",
	}
end

function M.merge_policy(a, b)
	if not a then return M.norm_policy(b, "wan_only") end
	if not b then return M.norm_policy(a, "wan_only") end
	local pa, pb = M.norm_policy(a, "wan_only"), M.norm_policy(b, "wan_only")
	local ra, rb = SCOPE_RANK[pa.scope] or 1, SCOPE_RANK[pb.scope] or 1
	local sc = (ra >= rb) and pa.scope or pb.scope
	local act = (pa.action == "drop" or pb.action == "drop") and "drop" or "reject"
	if sc == "full_isolate" then
		return M.norm_policy({ scope = "full_isolate", action = act }, "full_isolate")
	end
	local ports = ""
	if sc == "infra_only" then
		if pa.scope == "infra_only" and pb.scope == "infra_only" then
			local sa, inter = {}, {}
			for tok in pa.allow_local_ports:gmatch("[^,]+") do sa[tok] = true end
			for tok in pb.allow_local_ports:gmatch("[^,]+") do if sa[tok] then inter[#inter + 1] = tok end end
			ports = norm_ports(inter)
		elseif pa.scope == "infra_only" then
			ports = pa.allow_local_ports
		else
			ports = pb.allow_local_ports
		end
	end
	return M.norm_policy({
		scope = sc, action = act,
		allow_dhcp = pa.allow_dhcp and pb.allow_dhcp,
		allow_dns = pa.allow_dns and pb.allow_dns,
		allow_ping = pa.allow_ping and pb.allow_ping,
		allow_lan_fwd = pa.allow_lan_fwd and pb.allow_lan_fwd,
		allow_local_ports = ports,
	}, sc)
end

function M.policy_eq(a, b)
	local pa, pb = M.norm_policy(a, "wan_only"), M.norm_policy(b, "wan_only")
	return pa.scope == pb.scope and pa.action == pb.action and pa.allow_dhcp == pb.allow_dhcp
		and pa.allow_dns == pb.allow_dns and pa.allow_ping == pb.allow_ping
		and pa.allow_lan_fwd == pb.allow_lan_fwd and pa.allow_local_ports == pb.allow_local_ports
end

function M.setup(files) F = files or {} end
function M.invalidate(name) cache[name] = nil end

local function load_seq(path, key)
	local d = jsonm.load(path, function() return { seq = 0, [key] = {} } end)
	d.seq = tonumber(d.seq) or 0
	if type(d[key]) ~= "table" then d[key] = {} end
	return d
end

function M.load_state() return jsonm.load(F.state, function() return {} end) end
function M.save_state(state) return jsonm.save(F.state, state) end

function M.update_state(fn)
	local lk = jsonm.lock(F.state)
	if not lk then return nil, "busy" end
	local d = M.load_state()
	local ok_fn, res_fn = pcall(fn, d)
	if not ok_fn then jsonm.unlock(lk); return nil, res_fn end
	if res_fn == false then jsonm.unlock(lk); return false end
	local r = M.save_state(d)
	jsonm.unlock(lk)
	return r
end

function M.load_names() return jsonm.load(F.names, function() return {} end) end
function M.save_names(names) return jsonm.save(F.names, names) end

function M.remember_name(mac, name)
	if name == nil then return true end
	local names = M.load_names()
	if name == "" then
		if names[mac] == nil then return true end
		names[mac] = nil
	else
		names[mac] = name
	end
	return M.save_names(names)
end

function M.load_wl()
	local w = jsonm.load(F.whitelist, function() return { macs = {} } end)
	if type(w.macs) ~= "table" then w.macs = {} end
	return w
end

function M.wl_has(mac)
	if not cache.wl then
		cache.wl = {}
		for _, m in ipairs(M.load_wl().macs) do cache.wl[m] = true end
	end
	return cache.wl[mac] == true
end

function M.load_groups()
	local g = load_seq(F.groups, "groups")
	for _, grp in ipairs(g.groups) do
		if type(grp.macs) ~= "table" then grp.macs = {} end
		if type(grp.schedules) ~= "table" then grp.schedules = {} end
		grp.policy = M.norm_policy(grp.policy, "wan_only")
	end
	return g
end

function M.load_ports() return load_seq(F.ports, "rules") end
function M.load_sched() return load_seq(F.schedule, "rules") end
function M.load_aliases() return jsonm.load(F.aliases, function() return {} end) end
function M.load_panic() return jsonm.load(F.panic, function() return { on = false } end) end

return M
