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

return M
