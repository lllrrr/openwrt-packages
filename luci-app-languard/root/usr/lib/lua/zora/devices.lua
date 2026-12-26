-- zora/devices.lua — 单一所有权的设备状态文件读写
-- blocked / names / whitelist / groups / ports / schedule / aliases / panic

local jsonm = require "zora.json"

local M, F, cache = {}, {}, {}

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
	end
	return g
end

function M.load_ports() return load_seq(F.ports, "rules") end
function M.load_sched() return load_seq(F.schedule, "rules") end
function M.load_aliases() return jsonm.load(F.aliases, function() return {} end) end
function M.load_panic() return jsonm.load(F.panic, function() return { on = false } end) end

return M
