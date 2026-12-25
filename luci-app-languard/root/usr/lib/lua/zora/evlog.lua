-- zora/evlog.lua — Zero-flash-wear structured event & execution logging
--
-- Pure Lua 5.1 (no bitwise ops, explicit non-empty string checks).
-- Writes live JSONL events to tmpfs (/tmp/zora-events.log) with hysteresis
-- trimming and a zero-I/O debug fast path when /tmp/zora-debug.flag is absent.
-- On-demand list() merges recent historical audit/daemon/system logs.

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local ok_jm, jsonm = pcall(require, "zora.json")
if not ok_jm then jsonm = nil end

local M = {}
local D = {}

local DEFAULT_EVLOG_FILE = "/tmp/zora-events.log"
local DEFAULT_DEBUG_FLAG = "/tmp/zora-debug.flag"
local DEFAULT_UPDATE_LOG = "/tmp/zora-update.log"
local DEFAULT_MAX_LINES  = 800
local DEFAULT_TRIM_LINES = 1000
local DEFAULT_TRIM_BYTES = 262144 -- ~256 KB

local VALID_LEVEL = {
	error = "error",
	warn  = "warn",
	info  = "info",
	debug = "debug",
}

local VALID_SOURCE = {
	auth   = "auth",
	action = "action",
	daemon = "daemon",
	system = "system",
}

local MONTHS = {
	Jan = 1, Feb = 2, Mar = 3, Apr = 4, May = 5, Jun = 6,
	Jul = 7, Aug = 8, Sep = 9, Oct = 10, Nov = 11, Dec = 12,
}

local SYSLOG_MATCHERS = {
	{ key = "zora-watch", pat = "zora-watch" },
	{ key = "honk",       pat = "honk" },
	{ key = "dnsmasq",    pat = "dnsmasq" },
	{ key = "dropbear",   pat = "dropbear" },
	{ key = "uhttpd",     pat = "uhttpd" },
	{ key = "oom",        pat = "oom" },
	{ key = "oom",        pat = "out of memory" },
}

function M.setup(deps)
	D = deps or {}
end

local function sdir()
	return D.STATE_DIR or "/etc/zora"
end

local function evlog_file()
	return D.EVLOG_FILE or DEFAULT_EVLOG_FILE
end

local function debug_flag()
	return D.DEBUG_FLAG or DEFAULT_DEBUG_FLAG
end

local function ev_policy()
	if jsonm and jsonm.load_storage_policy then
		return jsonm.load_storage_policy(sdir())
	end
	return nil
end

local function max_lines()
	if D.MAX_LINES ~= nil then return tonumber(D.MAX_LINES) or DEFAULT_MAX_LINES end
	local p = ev_policy()
	return (p and p.evlog_max_lines) or DEFAULT_MAX_LINES
end

local function trim_lines()
	if D.TRIM_LINES ~= nil then return tonumber(D.TRIM_LINES) or DEFAULT_TRIM_LINES end
	return max_lines() + 200
end

local function trim_bytes()
	if D.TRIM_BYTES ~= nil then return tonumber(D.TRIM_BYTES) or DEFAULT_TRIM_BYTES end
	local p = ev_policy()
	return ((p and p.log_max_kb) or 256) * 1024
end

local function now_ts()
	if D.now_fn then return D.now_fn() end
	return os.time()
end

local function get_jsonc()
	return D.jsonc or jsonc
end

local function get_fs()
	return D.fs or fs
end

local function get_nixio()
	return D.nixio or nixio
end

local function trim_str(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function clean_str(s, max_len)
	local v = tostring(s or "")
	v = v:gsub("[\r\n\t]+", " ")
	v = v:gsub("[%z\1-\31]", " ")
	v = trim_str(v)
	if max_len and #v > max_len then
		v = v:sub(1, max_len - 3) .. "..."
	end
	return v
end

local function sanitize_meta(v, depth)
	depth = depth or 0
	if v == nil or depth > 2 then return nil end
	local tv = type(v)
	if tv == "string" then
		return clean_str(v, 200)
	elseif tv == "number" or tv == "boolean" then
		return v
	elseif tv == "table" then
		local out = {}
		local has = false
		for k, val in pairs(v) do
			local tk = type(k)
			if tk == "string" or tk == "number" then
				local sv = sanitize_meta(val, depth + 1)
				if sv ~= nil then
					out[k] = sv
					has = true
				end
			end
		end
		if has then return out end
		return nil
	end
	return nil
end

local function parse_bool(v)
	if type(v) == "boolean" then return v end
	if type(v) == "number" then return v ~= 0 end
	local s = trim_str(v):lower()
	return s == "1" or s == "true" or s == "on" or s == "yes"
end

local function norm_level(v)
	return VALID_LEVEL[tostring(v or ""):lower()] or "info"
end

local function norm_source(v)
	return VALID_SOURCE[tostring(v or ""):lower()] or "action"
end

-- Shared auth message formatter so mirrored methods.logevent entries and
-- historical login.log lines generate identical ts|source|event|msg keys.
function M.format_auth_msg(ip, user, detail)
	local parts = {}
	local u = clean_str(user, 64)
	local a = clean_str(ip, 64)
	local d = clean_str(detail, 240)
	if u ~= "" and a ~= "" then
		parts[#parts + 1] = u .. "@" .. a
	elseif a ~= "" then
		parts[#parts + 1] = a
	elseif u ~= "" then
		parts[#parts + 1] = u
	end
	if d ~= "" then
		parts[#parts + 1] = d
	end
	return table.concat(parts, " ")
end

function M.debug_enabled()
	local p = debug_flag()
	local fmod = get_fs()
	if fmod and fmod.stat then
		return fmod.stat(p, "type") ~= nil
	end
	local fh = io.open(p, "r")
	if fh then fh:close(); return true end
	return false
end

function M.debug_set(on)
	local enabled = parse_bool(on)
	local p = debug_flag()
	if enabled then
		local dir = p:match("^(.+)/[^/]+$")
		local fmod = get_fs()
		if dir and dir ~= "" and fmod and fmod.mkdirr then
			fmod.mkdirr(dir)
		end
		local fh = io.open(p, "w")
		if fh then
			fh:write("1\n")
			fh:close()
		end
	else
		os.remove(p)
	end
	M.append("info", "action", "evlog_debug",
		enabled and "debug logging enabled" or "debug logging disabled",
		{ debug = enabled })
	return { ok = true, success = true, running = true, debug = enabled }
end

local function with_lock(path, fn)
	local lk = nil
	if D.lock then
		lk = D.lock(path, 2)
	end
	local ok_call, res = pcall(fn)
	if lk and D.unlock then
		pcall(D.unlock, lk)
	end
	if not ok_call then return false end
	return res
end

local function trim_ring_unlocked(path, force)
	local fmod = get_fs()
	local size = 0
	if fmod and fmod.stat then
		size = tonumber(fmod.stat(path, "size")) or 0
	else
		local probe = io.open(path, "r")
		if probe then
			size = probe:seek("end") or 0
			probe:close()
		end
	end
	if size == 0 then return true end
	local keep_n = max_lines()
	local t_lines = force and keep_n or trim_lines()
	local cap_bytes = trim_bytes()
	-- 15% hysteresis on append path avoids rewriting on every single line near cap
	local trig_bytes = force and cap_bytes or math.floor(cap_bytes * 1.15)
	if not force and size < trig_bytes and size < (t_lines * 40) then
		return true
	end
	local fh = io.open(path, "r")
	if not fh then return true end
	local lines = {}
	for line in fh:lines() do
		if line ~= "" then
			lines[#lines + 1] = line
		end
	end
	fh:close()
	if (not force and #lines < t_lines and size < trig_bytes)
		or (force and #lines <= keep_n and size <= cap_bytes) then
		return true
	end
	local keep
	if jsonm and jsonm.trim_lines_to_limits then
		keep = jsonm.trim_lines_to_limits(lines, keep_n, cap_bytes)
	else
		local start_i = math.max(1, #lines - keep_n + 1)
		keep = {}
		for i = start_i, #lines do keep[#keep + 1] = lines[i] end
	end
	if #keep == #lines then
		return true
	end
	local nx = get_nixio()
	local pid = (nx and nx.getpid) and nx.getpid() or 0
	local tmp = path .. "." .. tostring(pid) .. ".tmp"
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
	else
		os.remove(tmp)
		return false
	end
end

function M.apply_storage_policy()
	return with_lock(function()
		return trim_ring_unlocked(log_path(), true)
	end)
end

function M.append(level, source, event, msg, meta, ts_override)
	local lv = norm_level(level)
	if lv == "debug" and not M.debug_enabled() then
		return false
	end
	local src = norm_source(source)
	local ev = clean_str(event, 80)
	if ev == "" then ev = "event" end
	local m = clean_str(msg, 512)
	local clean_meta = sanitize_meta(meta, 0)
	local ts = tonumber(ts_override) or now_ts()
	local rec = {
		ts = ts,
		level = lv,
		source = src,
		event = ev,
		msg = m,
	}
	if clean_meta ~= nil then
		rec.meta = clean_meta
	end
	local line = get_jsonc().stringify(rec)
	if type(line) ~= "string" or line == "" then
		return false
	end
	line = line:gsub("[\r\n]+", " ")

	local path = evlog_file()
	return with_lock(path, function()
		local dir = path:match("^(.+)/[^/]+$")
		local fmod = get_fs()
		if dir and dir ~= "" and fmod and fmod.mkdirr then
			fmod.mkdirr(dir)
		end
		local fh = io.open(path, "a")
		if not fh then return false end
		local okw = fh:write(line, "\n")
		local okc = fh:close()
		if not okw or okc == false then return false end
		trim_ring_unlocked(path)
		return true
	end)
end

function M.clear()
	local path = evlog_file()
	with_lock(path, function()
		local fh = io.open(path, "w")
		if fh then fh:close() end
		return true
	end)
	M.append("info", "action", "evlog_clear", "event log cleared")
	return { ok = true, success = true, running = true }
end

local function tail_lines(path, max_n)
	local fh = io.open(path, "r")
	if not fh then return {} end
	local all = {}
	for line in fh:lines() do
		if line ~= "" then
			all[#all + 1] = line
		end
	end
	fh:close()
	local start_i = math.max(1, #all - max_n + 1)
	local out = {}
	for i = start_i, #all do
		out[#out + 1] = all[i]
	end
	return out
end

local function parse_ymd_hms(s)
	local y, mo, d, h, mi, sec = tostring(s or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)%s+(%d%d):(%d%d):(%d%d)")
	if not y then return 0 end
	local t = os.time({
		year = tonumber(y), month = tonumber(mo), day = tonumber(d),
		hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec),
	})
	return tonumber(t) or 0
end

local function parse_syslog_ts(line, cur_year)
	local mon, day, h, mi, sec, yr, rest = line:match(
		"^[A-Z][a-z][a-z]%s+([A-Z][a-z][a-z])%s+(%d+)%s+(%d%d):(%d%d):(%d%d)%s+(%d%d%d%d)%s+(.*)$")
	if mon and MONTHS[mon] then
		local t = os.time({
			year = tonumber(yr), month = MONTHS[mon], day = tonumber(day),
			hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec),
		})
		return tonumber(t) or 0, rest
	end
	mon, day, h, mi, sec, rest = line:match(
		"^([A-Z][a-z][a-z])%s+(%d+)%s+(%d%d):(%d%d):(%d%d)%s+(.*)$")
	if mon and MONTHS[mon] then
		local t = os.time({
			year = cur_year, month = MONTHS[mon], day = tonumber(day),
			hour = tonumber(h), min = tonumber(mi), sec = tonumber(sec),
		})
		return tonumber(t) or 0, rest
	end
	return 0, line
end

local function infer_level_from_text(lower_text, fac_prio)
	local fp = tostring(fac_prio or ""):lower()
	if fp:match("%.err$") or fp:match("%.crit$") or fp:match("%.alert$") or fp:match("%.emerg$") then
		return "error"
	end
	if lower_text:find("err", 1, true)
		or lower_text:find("fail", 1, true)
		or lower_text:find("killed", 1, true)
		or lower_text:find("panic", 1, true)
		or lower_text:find("oom", 1, true)
		or lower_text:find("out of memory", 1, true) then
		return "error"
	end
	if fp:match("%.warn") or lower_text:find("warn", 1, true) then
		return "warn"
	end
	return "info"
end

function M.list(opts)
	opts = opts or {}
	local level_f = tostring(opts.level or "all"):lower()
	if level_f == "" then level_f = "all" end
	local source_f = tostring(opts.source or "all"):lower()
	if source_f == "" then source_f = "all" end
	local q_f = trim_str(opts.q):lower()
	local limit = tonumber(opts.limit) or 250
	if limit <= 0 then limit = 250 end
	if limit > 800 then limit = 800 end

	local jc = get_jsonc()
	local entries = {}
	local seen = {}
	local seq = 0

	local function add_entry(e)
		local ts = tonumber(e.ts) or 0
		local lv = norm_level(e.level)
		local src = norm_source(e.source)
		local ev = clean_str(e.event, 80)
		local msg = clean_str(e.msg, 512)
		local key = tostring(ts) .. "|" .. src .. "|" .. ev .. "|" .. msg
		if seen[key] then return end
		seen[key] = true
		seq = seq + 1
		entries[#entries + 1] = {
			ts = ts,
			level = lv,
			source = src,
			event = ev,
			msg = msg,
			meta = e.meta,
			_seq = seq,
		}
	end

	-- 0. Live tmpfs JSONL ring
	local ring_fh = io.open(evlog_file(), "r")
	if ring_fh then
		for line in ring_fh:lines() do
			if line ~= "" then
				local parsed = jc.parse(line)
				if type(parsed) == "table" then
					add_entry(parsed)
				end
			end
		end
		ring_fh:close()
	end

	-- 1. /etc/zora/login.log (last 120 lines)
	local login_path = D.LOGIN_LOG or (sdir() .. "/login.log")
	for _, line in ipairs(tail_lines(login_path, 120)) do
		local ts, kind, result, ip, user, detail =
			line:match("^(%d+)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|(.*)$")
		if ts then
			local k = clean_str(kind, 32)
			local r = clean_str(result, 32)
			local ev = (k ~= "" and k or "auth") .. "_" .. (r ~= "" and r or "event")
			local lv = (r == "failure") and "warn" or "info"
			add_entry({
				ts = tonumber(ts) or 0,
				level = lv,
				source = "auth",
				event = ev,
				msg = M.format_auth_msg(ip, user, detail),
				meta = sanitize_meta({ ip = ip, user = user, kind = k, result = r }, 0),
			})
		end
	end

	-- 2. /etc/zora/block-audit.log (last 80 lines)
	local audit_path = D.AUDIT_LOG or (sdir() .. "/block-audit.log")
	for _, line in ipairs(tail_lines(audit_path, 80)) do
		local ts_s, kind, mac, ip, note =
			line:match("^([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)\t(.*)$")
		if kind and kind ~= "" then
			local parts = {}
			if ip and ip ~= "" and ip ~= "-" then parts[#parts + 1] = ip end
			if mac and mac ~= "" and mac ~= "-" then parts[#parts + 1] = mac end
			if note and note ~= "" then parts[#parts + 1] = note end
			local meta = {}
			if mac and mac ~= "" and mac ~= "-" then meta.mac = mac end
			if ip and ip ~= "" and ip ~= "-" then meta.ip = ip end
			if note and note ~= "" then meta.note = note end
			add_entry({
				ts = parse_ymd_hms(ts_s),
				level = "info",
				source = "action",
				event = kind,
				msg = table.concat(parts, " "),
				meta = sanitize_meta(meta, 0),
			})
		end
	end

	-- 3. /etc/zora/autodirect.log (last 40 lines)
	local ad_path = D.AUTODIRECT_LOG or (sdir() .. "/autodirect.log")
	for _, line in ipairs(tail_lines(ad_path, 40)) do
		local ts_s, body = line:match("^%[([^%]]+)%]%s*(.*)$")
		if ts_s and body then
			local tag = body:match("^(%u+)") or ""
			local lv = "info"
			if tag == "ERROR" then
				lv = "error"
			elseif tag == "WARN" then
				lv = "warn"
			end
			add_entry({
				ts = parse_ymd_hms(ts_s),
				level = lv,
				source = "daemon",
				event = "autodirect",
				msg = body,
			})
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
			local ts = ts_s and parse_ymd_hms(ts_s) or 0
			local body = rest or line
			if ts == 0 then
				local p_ts = parse_ymd_hms(line)
				if p_ts > 0 then
					ts = p_ts
					body = line:gsub("^%d%d%d%d%-%d%d%-%d%d%s+%d%d:%d%d:%d%d%s*", "")
				else
					ts = mtime
				end
			end
			add_entry({
				ts = ts,
				level = infer_level_from_text(body:lower(), nil),
				source = "system",
				event = "update",
				msg = body,
			})
		end
	end

	-- 5. Recent OpenWrt logread lines matching core services (skipped in unit tests if D.skip_syslog)
	if not D.skip_syslog and type(D.fetch_syslog) == "function" then
		local ok_s, raw = pcall(D.fetch_syslog)
		if ok_s and type(raw) == "string" and raw ~= "" then
			local cur_year = tonumber(os.date("%Y", now_ts())) or 2026
			local matched = {}
			for line in raw:gmatch("[^\n]+") do
				if line ~= "" then
					local low = line:lower()
					local svc = nil
					for _, m in ipairs(SYSLOG_MATCHERS) do
						if low:find(m.pat, 1, true) then
							svc = m.key
							break
						end
					end
					if svc then
						matched[#matched + 1] = { line = line, low = low, svc = svc }
					end
				end
			end
			local s_start = math.max(1, #matched - 79)
			for i = s_start, #matched do
				local item = matched[i]
				local ts, rest = parse_syslog_ts(item.line, cur_year)
				if ts == 0 then ts = now_ts() end
				local fac_prio, body = rest:match("^([a-z0-9_]+%.[a-z0-9_]+)%s+(.*)$")
				if not body then body = rest end
				add_entry({
					ts = ts,
					level = infer_level_from_text(item.low, fac_prio),
					source = "system",
					event = "syslog_" .. item.svc,
					msg = clean_str(body, 300),
				})
			end
		end
	end

	-- Search filter q first so counts/sources accurately reflect active search query
	local searched = {}
	for _, e in ipairs(entries) do
		local ok_q = true
		if q_f ~= "" then
			ok_q = e.event:lower():find(q_f, 1, true) ~= nil
				or e.msg:lower():find(q_f, 1, true) ~= nil
				or e.source:lower():find(q_f, 1, true) ~= nil
				or e.level:lower():find(q_f, 1, true) ~= nil
			if not ok_q and e.meta ~= nil then
				local ms = jc.stringify(e.meta)
				if type(ms) == "string" and ms:lower():find(q_f, 1, true) ~= nil then
					ok_q = true
				end
			end
		end
		if ok_q then
			searched[#searched + 1] = e
		end
	end

	-- Compute counts and sources BEFORE applying level/source filters
	local counts = { all = 0, error = 0, warn = 0, info = 0, debug = 0 }
	local sources = { all = 0, auth = 0, action = 0, daemon = 0, system = 0 }
	local filtered = {}
	for _, e in ipairs(searched) do
		counts.all = counts.all + 1
		counts[e.level] = (counts[e.level] or 0) + 1
		sources.all = sources.all + 1
		sources[e.source] = (sources[e.source] or 0) + 1
		if (level_f == "all" or e.level == level_f)
			and (source_f == "all" or e.source == source_f) then
			filtered[#filtered + 1] = e
		end
	end

	-- Sort descending by ts with stable tie-break (newest appended first)
	table.sort(filtered, function(a, b)
		if a.ts ~= b.ts then return a.ts > b.ts end
		return a._seq > b._seq
	end)

	local sliced = {}
	local n = math.min(#filtered, limit)
	for i = 1, n do
		local e = filtered[i]
		e._seq = nil
		sliced[i] = e
	end

	return {
		ok = true,
		success = true,
		running = true,
		debug = M.debug_enabled(),
		total = #filtered,
		counts = counts,
		sources = sources,
		entries = sliced,
	}
end

return M
