-- zora/evlog.lua — Zero-flash-wear structured event & execution logging
-- Writes live JSONL events to tmpfs (/tmp/zora-events.log) with hysteresis trimming
-- and a zero-I/O debug fast path when /tmp/zora-debug.flag is absent.

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local util = require "zora.util"
local ok_jm, jsonm = pcall(require, "zora.json")
if not ok_jm then jsonm = nil end

local M, D = {}, {}
local DEFAULT_EVLOG_FILE, DEFAULT_DEBUG_FLAG, DEFAULT_UPDATE_LOG = "/tmp/zora-events.log", "/tmp/zora-debug.flag", "/tmp/zora-update.log"
local DEFAULT_MAX_LINES, DEFAULT_TRIM_LINES, DEFAULT_TRIM_BYTES = 800, 1000, 262144
local VALID_LEVEL = { error = "error", warn = "warn", info = "info", debug = "debug" }
local VALID_SOURCE = { auth = "auth", action = "action", daemon = "daemon", system = "system" }
local MONTHS = { Jan = 1, Feb = 2, Mar = 3, Apr = 4, May = 5, Jun = 6, Jul = 7, Aug = 8, Sep = 9, Oct = 10, Nov = 11, Dec = 12 }
local SYSLOG_MATCHERS = {
	{ key = "zora-watch", pat = "zora-watch" }, { key = "honk", pat = "honk" },
	{ key = "dnsmasq", pat = "dnsmasq" }, { key = "dropbear", pat = "dropbear" },
	{ key = "uhttpd", pat = "uhttpd" }, { key = "oom", pat = "oom" }, { key = "oom", pat = "out of memory" },
}

function M.setup(deps) D = deps or {} end

local function sdir() return D.STATE_DIR or "/etc/zora" end
local function evlog_file() return D.EVLOG_FILE or DEFAULT_EVLOG_FILE end
local function debug_flag() return D.DEBUG_FLAG or DEFAULT_DEBUG_FLAG end
local function ev_policy() return (jsonm and jsonm.load_storage_policy) and jsonm.load_storage_policy(sdir()) or nil end
local function max_lines()
	if D.MAX_LINES ~= nil then return tonumber(D.MAX_LINES) or DEFAULT_MAX_LINES end
	local p = ev_policy(); return (p and p.evlog_max_lines) or DEFAULT_MAX_LINES
end
local function trim_lines()
	if D.TRIM_LINES ~= nil then return tonumber(D.TRIM_LINES) or DEFAULT_TRIM_LINES end
	return max_lines() + 200
end
local function trim_bytes()
	if D.TRIM_BYTES ~= nil then return tonumber(D.TRIM_BYTES) or DEFAULT_TRIM_BYTES end
	local p = ev_policy(); return ((p and p.log_max_kb) or 256) * 1024
end
local function now_ts() return D.now_fn and D.now_fn() or os.time() end
local function get_jsonc() return D.jsonc or jsonc end
local function get_fs() return D.fs or fs end
local function get_nixio() return D.nixio or nixio end
local function norm_level(v) return VALID_LEVEL[tostring(v or ""):lower()] or "info" end
local function norm_source(v) return VALID_SOURCE[tostring(v or ""):lower()] or "action" end

local function clean_str(s, max_len)
	local v = util.trim(tostring(s or ""):gsub("[\r\n\t]+", " "):gsub("[%z\1-\31]", " "))
	if max_len and #v > max_len then v = v:sub(1, max_len - 3) .. "..." end
	return v
end

local function sanitize_meta(v, depth)
	depth = depth or 0
	if v == nil or depth > 2 then return nil end
	local tv = type(v)
	if tv == "string" then return clean_str(v, 200)
	elseif tv == "number" or tv == "boolean" then return v
	elseif tv == "table" then
		local out, has = {}, false
		for k, val in pairs(v) do
			if type(k) == "string" or type(k) == "number" then
				local sv = sanitize_meta(val, depth + 1)
				if sv ~= nil then out[k] = sv; has = true end
			end
		end
		return has and out or nil
	end
	return nil
end

local function parse_bool(v)
	if type(v) == "boolean" then return v end
	if type(v) == "number" then return v ~= 0 end
	local s = util.trim(v):lower()
	return s == "1" or s == "true" or s == "on" or s == "yes"
end

-- Shared auth message formatter so mirrored methods.logevent entries and
-- historical login.log lines generate identical ts|source|event|msg keys.
function M.format_auth_msg(ip, user, detail)
	local parts, u, a, d = {}, clean_str(user, 64), clean_str(ip, 64), clean_str(detail, 240)
	if u ~= "" and a ~= "" then parts[#parts + 1] = u .. "@" .. a
	elseif a ~= "" then parts[#parts + 1] = a
	elseif u ~= "" then parts[#parts + 1] = u end
	if d ~= "" then parts[#parts + 1] = d end
	return table.concat(parts, " ")
end

function M.debug_enabled()
	local p, fmod = debug_flag(), get_fs()
	if fmod and fmod.stat then return fmod.stat(p, "type") ~= nil end
	local fh = io.open(p, "r")
	if fh then fh:close(); return true end
	return false
end

function M.debug_set(on)
	local enabled, p = parse_bool(on), debug_flag()
	if enabled then
		local dir, fmod = p:match("^(.+)/[^/]+$"), get_fs()
		if dir and dir ~= "" and fmod and fmod.mkdirr then fmod.mkdirr(dir) end
		local fh = io.open(p, "w")
		if fh then fh:write("1\n"); fh:close() end
	else
		os.remove(p)
	end
	M.append("info", "action", "evlog_debug", enabled and "debug logging enabled" or "debug logging disabled", { debug = enabled })
	return { ok = true, success = true, running = true, debug = enabled }
end

local function with_lock(path, fn)
	local lk = D.lock and D.lock(path, 2) or nil
	local ok_call, res = pcall(fn)
	if lk and D.unlock then pcall(D.unlock, lk) end
	return ok_call and res or false
end

local function trim_ring_unlocked(path, force)
	local fmod, size = get_fs(), 0
	if fmod and fmod.stat then
		size = tonumber(fmod.stat(path, "size")) or 0
	else
		local probe = io.open(path, "r")
		if probe then size = probe:seek("end") or 0; probe:close() end
	end
	if size == 0 then return true end
	local keep_n, cap_bytes = max_lines(), trim_bytes()
	local t_lines = force and keep_n or trim_lines()
	-- 15% hysteresis on append path avoids rewriting on every single line near cap
	local trig_bytes = force and cap_bytes or math.floor(cap_bytes * 1.15)
	if not force and size < trig_bytes and size < (t_lines * 40) then return true end
	local fh = io.open(path, "r")
	if not fh then return true end
	local lines = {}
	for line in fh:lines() do if line ~= "" then lines[#lines + 1] = line end end
	fh:close()
	if (not force and #lines < t_lines and size < trig_bytes)
		or (force and #lines <= keep_n and size <= cap_bytes) then return true end
	local keep
	if jsonm and jsonm.trim_lines_to_limits then
		keep = jsonm.trim_lines_to_limits(lines, keep_n, cap_bytes)
	else
		keep = {}
		for i = math.max(1, #lines - keep_n + 1), #lines do keep[#keep + 1] = lines[i] end
	end
	if #keep == #lines then return true end
	local nx = get_nixio()
	local tmp = path .. "." .. tostring((nx and nx.getpid) and nx.getpid() or 0) .. ".tmp"
	local w = io.open(tmp, "w")
	if not w then return false end
	local okw, okc = w:write(table.concat(keep, "\n"), "\n"), w:close()
	if okw and okc ~= false and os.rename(tmp, path) then return true end
	os.remove(tmp)
	return false
end

function M.apply_storage_policy()
	local path = evlog_file()
	return with_lock(path, function() return trim_ring_unlocked(path, true) end)
end

function M.append(level, source, event, msg, meta, ts_override)
	local lv = norm_level(level)
	if lv == "debug" and not M.debug_enabled() then return false end
	local ev = clean_str(event, 80); if ev == "" then ev = "event" end
	local rec = { ts = tonumber(ts_override) or now_ts(), level = lv, source = norm_source(source),
		event = ev, msg = clean_str(msg, 512), meta = sanitize_meta(meta, 0) }
	local line = get_jsonc().stringify(rec)
	if type(line) ~= "string" or line == "" then return false end
	line = line:gsub("[\r\n]+", " ")
	local path = evlog_file()
	return with_lock(path, function()
		local dir, fmod = path:match("^(.+)/[^/]+$"), get_fs()
		if dir and dir ~= "" and fmod and fmod.mkdirr then fmod.mkdirr(dir) end
		local fh = io.open(path, "a")
		if not fh then return false end
		local okw, okc = fh:write(line, "\n"), fh:close()
		if not okw or okc == false then return false end
		trim_ring_unlocked(path)
		return true
	end)
end

function M.clear()
	local path = evlog_file()
	with_lock(path, function() local fh = io.open(path, "w"); if fh then fh:close() end; return true end)
	M.append("info", "action", "evlog_clear", "event log cleared")
	return { ok = true, success = true, running = true }
end

local function tail_lines(path, max_n)
	local fh = io.open(path, "r")
	if not fh then return {} end
	local all, out = {}, {}
	for line in fh:lines() do if line ~= "" then all[#all + 1] = line end end
	fh:close()
	for i = math.max(1, #all - max_n + 1), #all do out[#out + 1] = all[i] end
	return out
end

local function parse_ymd_hms(s)
	local y, mo, d, h, mi, sec = tostring(s or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)%s+(%d%d):(%d%d):(%d%d)")
	if not y then return 0 end
	return tonumber(os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(d),
		hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec) })) or 0
end

local function parse_syslog_ts(line, cur_year)
	local mon, day, h, mi, sec, yr, rest = line:match(
		"^[A-Z][a-z][a-z]%s+([A-Z][a-z][a-z])%s+(%d+)%s+(%d%d):(%d%d):(%d%d)%s+(%d%d%d%d)%s+(.*)$")
	if mon and MONTHS[mon] then
		return tonumber(os.time({ year = tonumber(yr), month = MONTHS[mon], day = tonumber(day),
			hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec) })) or 0, rest
	end
	mon, day, h, mi, sec, rest = line:match("^([A-Z][a-z][a-z])%s+(%d+)%s+(%d%d):(%d%d):(%d%d)%s+(.*)$")
	if mon and MONTHS[mon] then
		return tonumber(os.time({ year = cur_year, month = MONTHS[mon], day = tonumber(day),
			hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec) })) or 0, rest
	end
	return 0, line
end

local function infer_level_from_text(low, fac_prio)
	local fp = tostring(fac_prio or ""):lower()
	if fp:match("%.err$") or fp:match("%.crit$") or fp:match("%.alert$") or fp:match("%.emerg$")
		or low:find("err", 1, true) or low:find("fail", 1, true) or low:find("killed", 1, true)
		or low:find("panic", 1, true) or low:find("oom", 1, true) or low:find("out of memory", 1, true) then
		return "error"
	end
	if fp:match("%.warn") or low:find("warn", 1, true) then return "warn" end
	return "info"
end

function M.list(opts)
	opts = opts or {}
	local level_f = tostring(opts.level or "all"):lower(); if level_f == "" then level_f = "all" end
	local source_f = tostring(opts.source or "all"):lower(); if source_f == "" then source_f = "all" end
	local q_f = util.trim(opts.q):lower()
	local limit = tonumber(opts.limit) or 250
	if limit <= 0 then limit = 250 elseif limit > 800 then limit = 800 end

	local jc, entries, seen, seq = get_jsonc(), {}, {}, 0
	local function add_entry(e)
		local ts, lv, src = tonumber(e.ts) or 0, norm_level(e.level), norm_source(e.source)
		local ev, msg = clean_str(e.event, 80), clean_str(e.msg, 512)
		local key = tostring(ts) .. "|" .. src .. "|" .. ev .. "|" .. msg
		if seen[key] then return end
		seen[key] = true; seq = seq + 1
		entries[#entries + 1] = { ts = ts, level = lv, source = src, event = ev, msg = msg, meta = e.meta, _seq = seq }
	end

	-- 0. Live tmpfs JSONL ring
	local ring_fh = io.open(evlog_file(), "r")
	if ring_fh then
		for line in ring_fh:lines() do
			if line ~= "" then
				local parsed = jc.parse(line)
				if type(parsed) == "table" then add_entry(parsed) end
			end
		end
		ring_fh:close()
	end

	-- 1. /etc/zora/login.log (last 120 lines)
	for _, line in ipairs(tail_lines(D.LOGIN_LOG or (sdir() .. "/login.log"), 120)) do
		local ts, kind, result, ip, user, detail = line:match("^(%d+)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|(.*)$")
		if ts then
			local k, r = clean_str(kind, 32), clean_str(result, 32)
			add_entry({
				ts = tonumber(ts) or 0, level = (r == "failure") and "warn" or "info", source = "auth",
				event = (k ~= "" and k or "auth") .. "_" .. (r ~= "" and r or "event"),
				msg = M.format_auth_msg(ip, user, detail),
				meta = sanitize_meta({ ip = ip, user = user, kind = k, result = r }, 0),
			})
		end
	end

	-- 2. /etc/zora/block-audit.log (last 80 lines)
	for _, line in ipairs(tail_lines(D.AUDIT_LOG or (sdir() .. "/block-audit.log"), 80)) do
		local ts_s, kind, mac, ip, note = line:match("^([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)\t(.*)$")
		if kind and kind ~= "" then
			local parts, meta = {}, {}
			if ip and ip ~= "" and ip ~= "-" then parts[#parts + 1] = ip; meta.ip = ip end
			if mac and mac ~= "" and mac ~= "-" then parts[#parts + 1] = mac; meta.mac = mac end
			if note and note ~= "" then parts[#parts + 1] = note; meta.note = note end
			add_entry({ ts = parse_ymd_hms(ts_s), level = "info", source = "action", event = kind,
				msg = table.concat(parts, " "), meta = sanitize_meta(meta, 0) })
		end
	end

	-- 3. /etc/zora/autodirect.log (last 40 lines)
	for _, line in ipairs(tail_lines(D.AUTODIRECT_LOG or (sdir() .. "/autodirect.log"), 40)) do
		local ts_s, body = line:match("^%[([^%]]+)%]%s*(.*)$")
		if ts_s and body then
			local tag = body:match("^(%u+)") or ""
			local lv = tag == "ERROR" and "error" or (tag == "WARN" and "warn" or "info")
			add_entry({ ts = parse_ymd_hms(ts_s), level = lv, source = "daemon", event = "autodirect", msg = body })
		end
	end

	-- 4. /tmp/zora-update.log (last 30 lines if present)
	local upd_path = D.UPDATE_LOG or DEFAULT_UPDATE_LOG
	local upd_lines = tail_lines(upd_path, 30)
	if #upd_lines > 0 then
		local fmod = get_fs()
		local mtime = (fmod and fmod.stat and tonumber(fmod.stat(upd_path, "mtime"))) or now_ts()
		for _, line in ipairs(upd_lines) do
			local ts_s, rest = line:match("^%[([^%]]+)%]%s*(.*)$")
			local ts, body = ts_s and parse_ymd_hms(ts_s) or 0, rest or line
			if ts == 0 then
				local p_ts = parse_ymd_hms(line)
				if p_ts > 0 then ts = p_ts; body = line:gsub("^%d%d%d%d%-%d%d%-%d%d%s+%d%d:%d%d:%d%d%s*", "")
				else ts = mtime end
			end
			add_entry({ ts = ts, level = infer_level_from_text(body:lower(), nil), source = "system", event = "update", msg = body })
		end
	end

	-- 5. Recent OpenWrt logread lines matching core services
	if not D.skip_syslog and type(D.fetch_syslog) == "function" then
		local ok_s, raw = pcall(D.fetch_syslog)
		if ok_s and type(raw) == "string" and raw ~= "" then
			local cur_year, matched = tonumber(os.date("%Y", now_ts())) or 2026, {}
			for line in raw:gmatch("[^\n]+") do
				if line ~= "" then
					local low, svc = line:lower(), nil
					for _, m in ipairs(SYSLOG_MATCHERS) do
						if low:find(m.pat, 1, true) then svc = m.key; break end
					end
					if svc then matched[#matched + 1] = { line = line, low = low, svc = svc } end
				end
			end
			for i = math.max(1, #matched - 79), #matched do
				local item = matched[i]
				local ts, rest = parse_syslog_ts(item.line, cur_year)
				if ts == 0 then ts = now_ts() end
				local fac_prio, body = rest:match("^([a-z0-9_]+%.[a-z0-9_]+)%s+(.*)$")
				add_entry({ ts = ts, level = infer_level_from_text(item.low, fac_prio), source = "system",
					event = "syslog_" .. item.svc, msg = clean_str(body or rest, 300) })
			end
		end
	end

	-- Search filter q first so counts/sources accurately reflect active search query
	local counts = { all = 0, error = 0, warn = 0, info = 0, debug = 0 }
	local sources = { all = 0, auth = 0, action = 0, daemon = 0, system = 0 }
	local filtered = {}
	for _, e in ipairs(entries) do
		local ok_q = true
		if q_f ~= "" then
			ok_q = e.event:lower():find(q_f, 1, true) ~= nil or e.msg:lower():find(q_f, 1, true) ~= nil
				or e.source:lower():find(q_f, 1, true) ~= nil or e.level:lower():find(q_f, 1, true) ~= nil
			if not ok_q and e.meta ~= nil then
				local ms = jc.stringify(e.meta)
				ok_q = type(ms) == "string" and ms:lower():find(q_f, 1, true) ~= nil
			end
		end
		if ok_q then
			counts.all = counts.all + 1; counts[e.level] = (counts[e.level] or 0) + 1
			sources.all = sources.all + 1; sources[e.source] = (sources[e.source] or 0) + 1
			if (level_f == "all" or e.level == level_f) and (source_f == "all" or e.source == source_f) then
				filtered[#filtered + 1] = e
			end
		end
	end

	table.sort(filtered, function(a, b) if a.ts ~= b.ts then return a.ts > b.ts end; return a._seq > b._seq end)
	local sliced = {}
	local geo_fn = (type(D.geo_short) == "function") and D.geo_short or nil
	for i = 1, math.min(#filtered, limit) do
		local e = filtered[i]; e._seq = nil
		if geo_fn and type(e.meta) == "table" and type(e.meta.ip) == "string" and e.meta.ip ~= "" then
			local ok_g, g = pcall(geo_fn, e.meta.ip)
			if ok_g and type(g) == "string" and g ~= "" then e.geo = g end
		end
		sliced[i] = e
	end
	return { ok = true, success = true, running = true, debug = M.debug_enabled(),
		total = #filtered, counts = counts, sources = sources, entries = sliced }
end

return M
