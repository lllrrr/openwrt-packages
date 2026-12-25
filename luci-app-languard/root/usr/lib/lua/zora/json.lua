-- zora/json.lua — 状态文件的唯一读写入口
--
-- 所有 /etc/zora/*.json 都经由这里落盘:
--   * 原子写(PID 临时文件 + rename + 返回值校验),读不到半截文档
--   * 文件锁(nixio flock),持有者崩溃由内核自动释放,无 TOCTOU 竞争
--
-- 模块自己不持有路径:主程序调用 setup(STATE_DIR) 注入。

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"

local M = {}
local state_dir = "/etc/zora"
local active_locks = {}

function M.setup(dir)
	state_dir = dir or state_dir
end

-- shell 单引号转义
function M.shq(v)
	return "'" .. tostring(v or ""):gsub("'", "'\\''") .. "'"
end

function M.load(file, shape)
	local f = io.open(file, "r")
	if not f then return shape() end
	local raw = f:read("*a")
	f:close()
	local p = jsonc.parse(raw)
	if type(p) ~= "table" then return shape() end
	return p
end

function M.save(file, v)
	local dir = file:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) else fs.mkdirr(state_dir) end
	local o = jsonc.stringify(v)
	if o == "[]" then o = "{}" end
	local tmp = file .. "." .. tostring(nixio.getpid()) .. ".tmp"
	local f = io.open(tmp, "w")
	if not f then return false end
	local okw = f:write(o)
	local okc = f:close()
	if not okw or okc == false then
		os.remove(tmp)
		return false
	end
	if not os.rename(tmp, file) then
		os.remove(tmp)
		return false
	end
	return true
end

-- 文件锁:nixio flock 非阻塞重试,进程崩溃自动释放;返回句柄或 false
function M.lock(file, timeout)
	local dir = file:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) else fs.mkdirr(state_dir) end
	local fd = nixio.open(file .. ".lock", "w+")
	if not fd then return false end
	local deadline = os.time() + (tonumber(timeout) or 5)
	while true do
		if fd:lock("tlock") then
			active_locks[file] = fd
			return fd
		end
		if os.time() >= deadline then
			fd:close()
			return false
		end
		nixio.nanosleep(0, 50000000)
	end
end

function M.unlock(lk)
	if not lk then return end
	if type(lk) == "string" then
		local fd = active_locks[lk]
		active_locks[lk] = nil
		if fd then
			pcall(function() fd:lock("ulock"); fd:close() end)
		end
		return
	end
	for k, v in pairs(active_locks) do
		if v == lk then active_locks[k] = nil; break end
	end
	pcall(function() lk:lock("ulock"); lk:close() end)
end

M.STORAGE_POLICY_DEFAULTS = {
	traffic_1m_days = 7,
	traffic_1h_days = 30,
	traffic_1d_days = 90,
	ledger_days     = 35,
	app_days        = 7,
	presence_days   = 7,
	log_max_kb      = 256,
	evlog_max_lines = 800,
}

local POLICY_BOUNDS = {
	traffic_1m_days = { 1, 90 },
	traffic_1h_days = { 7, 365 },
	traffic_1d_days = { 30, 730 },
	ledger_days     = { 7, 365 },
	app_days        = { 3, 365 },
	presence_days   = { 1, 365 },
	log_max_kb      = { 64, 16384 },
	evlog_max_lines = { 200, 20000 },
}

M.STORAGE_POLICY_BOUNDS = POLICY_BOUNDS

local _policy_cache = {}

-- Trim line list from oldest end until BOTH line count <= max_lines AND byte total <= max_bytes.
-- Always keeps at least the newest line so a single large entry never empties the log.
function M.trim_lines_to_limits(lines, max_lines, max_bytes)
	if type(lines) ~= "table" or #lines == 0 then return {} end
	local n = #lines
	local start_i = (max_lines and max_lines > 0 and n > max_lines) and (n - max_lines + 1) or 1
	local bytes = 0
	local first_kept = n
	for i = n, start_i, -1 do
		local add = #lines[i] + 1
		if max_bytes and max_bytes > 0 and bytes > 0 and (bytes + add) > max_bytes then
			break
		end
		bytes = bytes + add
		first_kept = i
	end
	local keep = {}
	for i = first_kept, n do
		keep[#keep + 1] = lines[i]
	end
	return keep
end

function M.clamp_storage_policy(raw)
	local src = type(raw) == "table" and raw or {}
	local out = {}
	for k, def in pairs(M.STORAGE_POLICY_DEFAULTS) do
		local b = POLICY_BOUNDS[k]
		local v = tonumber(src[k])
		if not v or v ~= v or v == math.huge or v == -math.huge then v = def end
		v = math.floor(v + 0.5)
		if v < b[1] then v = b[1] end
		if v > b[2] then v = b[2] end
		out[k] = v
	end
	return out
end

function M.load_storage_policy(state_dir)
	local dir = (type(state_dir) == "string" and state_dir ~= "") and state_dir or "/etc/zora"
	local path = dir .. "/storage_policy.json"
	local st = fs.stat(path)
	local mtime = st and (tonumber(st.mtime) or 0) or 0
	local size = st and (tonumber(st.size) or 0) or -1
	local c = _policy_cache[path]
	if c and c.mtime == mtime and c.size == size then
		return c.val
	end
	local raw = nil
	if st then
		raw = M.load(path, function() return {} end)
	end
	local val = M.clamp_storage_policy(raw)
	_policy_cache[path] = { mtime = mtime, size = size, val = val }
	return val
end

function M.save_storage_policy(state_dir, raw)
	local dir = (type(state_dir) == "string" and state_dir ~= "") and state_dir or "/etc/zora"
	local path = dir .. "/storage_policy.json"
	local val = M.clamp_storage_policy(raw)
	local lk = M.lock(path, 3)
	local ok_save, err_msg = M.save(path, val)
	if lk then M.unlock(lk) end
	if not ok_save then return nil, err_msg end
	local st = fs.stat(path)
	_policy_cache[path] = {
		mtime = st and (tonumber(st.mtime) or 0) or os.time(),
		size = st and (tonumber(st.size) or 0) or -1,
		val = val,
	}
	return val
end

return M
