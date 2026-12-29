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
local _policy_cache = {}
local _features_cache = {}
local _json_cache = {}
local _json_cache_n = 0
local _json_cache_seq = 0
local JSON_CACHE_MAX = 64
local JSON_CACHE_MAX_BYTES = 512 * 1024
M.CACHE_MAX_BYTES = JSON_CACHE_MAX_BYTES

-- Include inode alongside mtime and size so same-second, same-size atomic rename()
-- replacements always miss the cache immediately.
local function stat_key(st)
	if not st then return nil end
	return tostring(tonumber(st.mtime) or 0) .. ":" .. tostring(tonumber(st.size) or 0) .. ":" .. tostring(tonumber(st.ino) or 0)
end

local function default_val(default)
	if type(default) == "function" then return default() end
	if default ~= nil then return default end
	return {}
end

function M.invalidate_cache(path)
	if path == nil then
		_json_cache = {}
		_json_cache_n = 0
		_policy_cache = {}
		_features_cache = {}
		return
	end
	if _json_cache[path] ~= nil then
		_json_cache[path] = nil
		_json_cache_n = _json_cache_n - 1
		if _json_cache_n < 0 then _json_cache_n = 0 end
	end
	_policy_cache[path] = nil
	_features_cache[path] = nil
end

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

-- Read-only cached JSON loader keyed by (mtime, size, ino) with bounded 64-entry LRU.
-- Files larger than JSON_CACHE_MAX_BYTES (512 KB) bypass the cache to avoid pinning
-- multi-megabyte tables (e.g. domains.json) in daemon RAM.
-- Callers that mutate the returned table MUST use M.load() instead.
function M.load_cached(path, default)
	if type(path) ~= "string" or path == "" then return default_val(default) end
	local st = fs.stat(path)
	if not st then
		if _json_cache[path] ~= nil then
			_json_cache[path] = nil
			_json_cache_n = _json_cache_n - 1
			if _json_cache_n < 0 then _json_cache_n = 0 end
		end
		return default_val(default)
	end
	local sz = tonumber(st.size) or 0
	if sz > JSON_CACHE_MAX_BYTES then
		if _json_cache[path] ~= nil then
			_json_cache[path] = nil
			_json_cache_n = _json_cache_n - 1
			if _json_cache_n < 0 then _json_cache_n = 0 end
		end
		local f = io.open(path, "r")
		if not f then return default_val(default) end
		local raw = f:read("*a")
		f:close()
		local p = jsonc.parse(raw)
		if type(p) ~= "table" then return default_val(default) end
		return p
	end
	local key = stat_key(st)
	local entry = _json_cache[path]
	if entry and entry.key == key then
		_json_cache_seq = _json_cache_seq + 1
		entry.seq = _json_cache_seq
		return entry.val
	end
	local f = io.open(path, "r")
	if not f then return default_val(default) end
	local raw = f:read("*a")
	f:close()
	local p = jsonc.parse(raw)
	if type(p) ~= "table" then return default_val(default) end
	if type(raw) == "string" and #raw > JSON_CACHE_MAX_BYTES then
		if _json_cache[path] ~= nil then
			_json_cache[path] = nil
			_json_cache_n = _json_cache_n - 1
			if _json_cache_n < 0 then _json_cache_n = 0 end
		end
		return p
	end
	if not entry then
		if _json_cache_n >= JSON_CACHE_MAX then
			local oldest_k, oldest_seq = nil, math.huge
			for k, v in pairs(_json_cache) do
				if v.seq < oldest_seq then
					oldest_k, oldest_seq = k, v.seq
				end
			end
			if oldest_k ~= nil then
				_json_cache[oldest_k] = nil
				_json_cache_n = _json_cache_n - 1
			end
		end
		_json_cache_n = _json_cache_n + 1
	end
	_json_cache_seq = _json_cache_seq + 1
	_json_cache[path] = { key = key, val = p, seq = _json_cache_seq }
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
	M.invalidate_cache(file)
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
	traffic_1m_days        = 7,
	traffic_1h_days        = 30,
	traffic_1d_days        = 90,
	ledger_days            = 35,
	app_days               = 7,
	presence_days          = 7,
	dnshits_days           = 30,
	wan_pulse_days         = 7,
	log_max_kb             = 256,
	evlog_max_lines        = 800,
	dns_log_max_rows       = 2000,
	flow_log_max_rows      = 2000,
	timeslice_2s_minutes   = 5,
	timeslice_bucket_sec   = 60,
	timeslice_1m_hours     = 24,
	timeslice_1m_max_flows = 50,
	timeslice_archive_days = 0,
}

local POLICY_BOUNDS = {
	traffic_1m_days        = { 1, 90 },
	traffic_1h_days        = { 7, 365 },
	traffic_1d_days        = { 30, 730 },
	ledger_days            = { 7, 365 },
	app_days               = { 3, 365 },
	presence_days          = { 1, 365 },
	dnshits_days           = { 1, 365 },
	wan_pulse_days         = { 1, 90 },
	log_max_kb             = { 64, 16384 },
	evlog_max_lines        = { 200, 20000 },
	dns_log_max_rows       = { 500, 20000 },
	flow_log_max_rows      = { 500, 20000 },
	timeslice_2s_minutes   = { 5, 60 },
	timeslice_bucket_sec   = { 10, 60 },
	timeslice_1m_hours     = { 0, 48 },
	timeslice_1m_max_flows = { 10, 500 },
	timeslice_archive_days = { 0, 365 },
}

M.STORAGE_POLICY_BOUNDS = POLICY_BOUNDS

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
	local bs = out.timeslice_bucket_sec
	if bs <= 20 then
		out.timeslice_bucket_sec = 10
	elseif bs <= 45 then
		out.timeslice_bucket_sec = 30
	else
		out.timeslice_bucket_sec = 60
	end
	return out
end

function M.load_storage_policy(state_dir)
	local dir = (type(state_dir) == "string" and state_dir ~= "") and state_dir or "/etc/zora"
	local path = dir .. "/storage_policy.json"
	local st = fs.stat(path)
	local key = stat_key(st) or "missing"
	local c = _policy_cache[path]
	if c and c.key == key then
		return c.val
	end
	local raw = nil
	if st then
		raw = M.load(path, function() return {} end)
	end
	local val = M.clamp_storage_policy(raw)
	_policy_cache[path] = { key = key, val = val }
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
	local key = stat_key(st)
	_policy_cache[path] = key and { key = key, val = val } or nil
	return val
end

-- Plug-and-play modular feature toggles (/etc/zora/features.json).
-- Fresh installs default to Light mode (low RAM/CPU overhead); existing installs
-- with apps/feeds/domainblock state default to Full mode so upgrades stay compatible.
M.FEATURES_LIGHT = {
	adblock    = false,
	feeds      = false,
	dns_learn  = false,
	dns_radar  = false,
	appid      = false,
	game_qos   = false,
	presence   = true,
	wg         = true,
}

M.FEATURES_FULL = {
	adblock    = true,
	feeds      = true,
	dns_learn  = true,
	dns_radar  = true,
	appid      = true,
	game_qos   = true,
	presence   = true,
	wg         = true,
}

M.FEATURE_KEYS = { "adblock", "feeds", "dns_learn", "dns_radar", "appid", "game_qos", "presence", "wg" }

local function is_existing_install(dir)
	-- Do NOT check blocked.json / blocked_ips.json / names.json: install.sh and postinst
	-- create those three as {} on every fresh install.
	local markers = { "/domains.json", "/apps.json", "/feeds.json", "/gameqos.json", "/domainblock.json" }
	for _, m in ipairs(markers) do
		if fs.stat(dir .. m) then return true end
	end
	return false
end

function M.normalize_features(raw, base)
	local src = type(raw) == "table" and raw or {}
	local def = type(base) == "table" and base or M.FEATURES_LIGHT
	local out = {}
	for _, k in ipairs(M.FEATURE_KEYS) do
		if type(src[k]) == "boolean" then
			out[k] = src[k]
		else
			out[k] = def[k] == true
		end
	end
	if type(src.profile) == "string" and (src.profile == "light" or src.profile == "full" or src.profile == "custom") then
		out.profile = src.profile
	else
		local all_light, all_full = true, true
		for _, k in ipairs(M.FEATURE_KEYS) do
			if out[k] ~= M.FEATURES_LIGHT[k] then all_light = false end
			if out[k] ~= M.FEATURES_FULL[k] then all_full = false end
		end
		out.profile = all_full and "full" or (all_light and "light" or "custom")
	end
	return out
end

function M.load_features(state_dir)
	local dir = (type(state_dir) == "string" and state_dir ~= "") and state_dir or "/etc/zora"
	local path = dir .. "/features.json"
	local st = fs.stat(path)
	local key = stat_key(st)
	local c = _features_cache[path]
	if st and c and c.key == key then
		return c.val
	end
	local val
	local default_base = is_existing_install(dir) and M.FEATURES_FULL or M.FEATURES_LIGHT
	if st then
		local raw = M.load(path, function() return {} end)
		val = M.normalize_features(raw, default_base)
		_features_cache[path] = { key = key, val = val }
	else
		val = M.normalize_features(default_base, default_base)
		val.implicit = true
		val.recommended_full = (default_base == M.FEATURES_LIGHT)
		_features_cache[path] = nil
	end
	return val
end

function M.save_features(state_dir, raw)
	local dir = (type(state_dir) == "string" and state_dir ~= "") and state_dir or "/etc/zora"
	local path = dir .. "/features.json"
	local src = raw
	if type(raw) == "string" then
		if raw == "light" then src = M.FEATURES_LIGHT
		elseif raw == "full" then src = M.FEATURES_FULL
		else return nil, "invalid features" end
	end
	local lk = M.lock(path, 3)
	if not lk then return nil, "busy, retry" end
	local base = M.load_features(dir)
	local val = M.normalize_features(src, base)
	val.updated_at = os.time()
	local ok_save, err_msg = M.save(path, val)
	M.unlock(lk)
	if not ok_save then return nil, err_msg end
	local st = fs.stat(path)
	local key = stat_key(st)
	_features_cache[path] = key and { key = key, val = val } or nil
	return val, nil, base
end

return M
