-- zora/devapps.lua — Per-device Screen-Time grade app usage & dual-plane honk block renderer
--
-- Pure Lua 5.1 (no bitwise ops, explicit non-empty string checks, forward-declared locals).
-- Hot updates go to /tmp/zora-devapps.json (tmpfs); /etc/zora/devapps.json is
-- checkpointed atomically at most once every 900s to prevent flash wear.

local netm = require "zora.net"

local M = {}
local D = {}

local MIN_ACTIVE_BYTES = 6144 -- 6 KB/min heartbeat filter
local CKPT_INTERVAL    = 900  -- 15 min flash checkpoint
local KEEP_DAYS        = 7    -- rolling 7-day retention
local ACTIVE_NOW_SEC   = 90   -- "Now Active" recency window
local MAX_HOSTS_LINE   = 50   -- keep honk domain(...) lines compact

function M.setup(deps)
	D = deps or {}
end

local function jm()
	return D.jsonm or require "zora.json"
end

local function now_ts()
	if D.now_fn then return D.now_fn() end
	return os.time()
end

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function parse_hm(str)
	if type(str) ~= "string" then return nil end
	local hh, mm = trim(str):match("^(%d%d):(%d%d)$")
	if not hh then return nil end
	local h, m = tonumber(hh), tonumber(mm)
	if not h or not m or h < 0 or h > 23 or m < 0 or m > 59 then return nil end
	return h * 60 + m, string.format("%02d:%02d", h, m)
end

local function norm_days_list(raw)
	local seen, days = {}, {}
	if type(raw) == "string" then
		local s = trim(raw)
		if s == "" then return nil, "invalid schedule days" end
		for tok in (s .. ","):gmatch("([^,]*),") do
			local ts = trim(tok)
			if not ts:match("^%d+$") then return nil, "invalid schedule days" end
			local d = tonumber(ts)
			if not d or d < 1 or d > 7 then return nil, "invalid schedule days" end
			if not seen[d] then
				seen[d] = true
				days[#days + 1] = d
			end
		end
	elseif type(raw) == "table" then
		local count = 0
		for k, v in pairs(raw) do
			if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
				return nil, "invalid schedule days"
			end
			count = count + 1
			local d = tonumber(v)
			if not d or math.floor(d) ~= d or d < 1 or d > 7 then
				return nil, "invalid schedule days"
			end
			if not seen[d] then
				seen[d] = true
				days[#days + 1] = d
			end
		end
		if count == 0 then return nil, "invalid schedule days" end
	else
		return nil, "invalid schedule days"
	end
	if #days == 0 then return nil, "invalid schedule days" end
	table.sort(days)
	return days
end

-- Normalize a schedule specification into { start = "HH:MM", stop = "HH:MM", days = {1..7} }
-- Returns nil (no error) for always-active specs (nil / "" / "always"), or (nil, err) on bad input.
function M.normalize_schedule(spec)
	if spec == nil then return nil end
	local start_raw, stop_raw, days_raw
	local has_days = false

	if type(spec) == "string" then
		local s = trim(spec)
		if s == "" or s:lower() == "always" then return nil end
		local win = s
		if s:find("@", 1, true) then
			local w, d = s:match("^([^@]*)@(.*)$")
			win = trim(w)
			days_raw = d
			has_days = true
		end
		local a, b = win:match("^([^%-]+)%-([^%-]+)$")
		if not a or not b then return nil, "invalid schedule format (expected HH:MM-HH:MM)" end
		start_raw, stop_raw = a, b
	elseif type(spec) == "table" then
		start_raw = spec.start
		stop_raw = spec.stop or spec["end"]
		if spec.days ~= nil then
			days_raw = spec.days
			has_days = true
		end
	else
		return nil, "invalid schedule"
	end

	local start_min, start_fmt = parse_hm(start_raw)
	local stop_min, stop_fmt = parse_hm(stop_raw)
	if not start_min or not stop_min then
		return nil, "invalid schedule time (expected HH:MM, 00:00-23:59)"
	end
	if start_min == stop_min then
		return nil, "schedule start and stop must differ"
	end

	local days
	if has_days then
		local derr
		days, derr = norm_days_list(days_raw)
		if not days then return nil, derr end
	else
		days = { 1, 2, 3, 4, 5, 6, 7 }
	end

	return { start = start_fmt, stop = stop_fmt, days = days }
end

function M.format_schedule(sched)
	if not sched then return "" end
	local norm = M.normalize_schedule(sched)
	if not norm then return "" end
	local dstrs = {}
	for i = 1, #norm.days do
		dstrs[i] = tostring(norm.days[i])
	end
	return norm.start .. "-" .. norm.stop .. "@" .. table.concat(dstrs, ",")
end

function M.is_schedule_active(sched, now)
	if not sched then return true end
	local norm = M.normalize_schedule(sched)
	if not norm then return true end
	local start_min = parse_hm(norm.start)
	local stop_min = parse_hm(norm.stop)
	if not start_min or not stop_min or start_min == stop_min then return true end

	local t = os.date("*t", tonumber(now) or now_ts())
	local iso_wday = (t.wday == 1) and 7 or (t.wday - 1)
	local prev_wday = (iso_wday == 1) and 7 or (iso_wday - 1)
	local cur_min = t.hour * 60 + t.min

	local dset = {}
	for _, d in ipairs(norm.days) do dset[d] = true end

	if start_min < stop_min then
		return (dset[iso_wday] == true) and (cur_min >= start_min) and (cur_min < stop_min)
	end
	return ((dset[iso_wday] == true) and (cur_min >= start_min))
		or ((dset[prev_wday] == true) and (cur_min < stop_min))
end

-- Deterministic sorted "<id>:<1|0>" signature across scheduled block rules for tick() transition detection
function M.schedule_signature(rules, now)
	local list = (type(rules) == "table" and type(rules.rules) == "table") and rules.rules or rules
	if type(list) ~= "table" then return "" end
	local ts = tonumber(now) or now_ts()
	local parts = {}
	for _, r in ipairs(list) do
		if type(r) == "table" and r.action == "block" and r.schedule ~= nil then
			local norm = M.normalize_schedule(r.schedule)
			if norm then
				local rid = tostring(r.id or ((r.ip or "") .. "|" .. (r.app or "")))
				local act = M.is_schedule_active(norm, ts) and "1" or "0"
				parts[#parts + 1] = rid .. ":" .. act
			end
		end
	end
	table.sort(parts)
	return table.concat(parts, ",")
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") then return nil end
	if m == "00:00:00:00:00:00" then return nil end
	return m
end

local function tmp_path()
	return D.DEVAPPS_TMP or "/tmp/zora-devapps.json"
end

local function ckpt_path()
	return D.DEVAPPS_FILE or "/etc/zora/devapps.json"
end

local function appstat_path()
	return D.APPSTAT_FILE or "/etc/zora/appstats.json"
end

local function known_path()
	return D.KNOWN_FILE or "/etc/zora/known_devices.json"
end

local function load_doc()
	local j = jm()
	local doc = j.load(tmp_path(), function() return nil end)
	if type(doc) ~= "table" or type(doc.days) ~= "table" then
		doc = j.load(ckpt_path(), function() return nil end)
	end
	if type(doc) ~= "table" or type(doc.days) ~= "table" then
		doc = { last_ckpt = 0, days = {}, _min = { key = "", devs = {} } }
	end
	if type(doc._min) ~= "table" then
		doc._min = { key = "", devs = {} }
	end
	if type(doc._min.devs) ~= "table" then
		doc._min.devs = {}
	end
	return doc
end

local function load_names_norm()
	local raw = (D.load_names and D.load_names()) or {}
	local out = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do
			local nm = norm_mac(k)
			if nm and type(v) == "string" and v ~= "" then
				out[nm] = v
			end
		end
	end
	return out
end

local function build_ip_mac_lookup()
	local ip_to_mac = {}
	local mac_to_ip = {}
	local dev_by_mac = {}
	local dev_by_ip = {}

	local raw_map = (D.ip_to_mac and D.ip_to_mac()) or {}
	if type(raw_map) == "table" then
		for ip, mac in pairs(raw_map) do
			local nm = norm_mac(mac)
			if type(ip) == "string" and ip ~= "" and nm then
				ip_to_mac[ip] = nm
				if not mac_to_ip[nm] then mac_to_ip[nm] = ip end
			end
		end
	end

	local dev_list = (D.collect_devices_lite and D.collect_devices_lite()) or {}
	for _, dv in ipairs(dev_list) do
		if type(dv) == "table" then
			local ip = (type(dv.ip) == "string" and dv.ip ~= "") and dv.ip or nil
			local nm = norm_mac(dv.mac)
			if nm then dev_by_mac[nm] = dv end
			if ip then dev_by_ip[ip] = dv end
			if ip and nm then
				ip_to_mac[ip] = nm
				mac_to_ip[nm] = ip
			end
		end
	end

	local known = jm().load(known_path(), function() return {} end)
	if type(known) == "table" then
		for mac, entry in pairs(known) do
			local nm = norm_mac(mac)
			if nm and type(entry) == "table" and type(entry.last_ip) == "string" and entry.last_ip ~= "" then
				if not ip_to_mac[entry.last_ip] then ip_to_mac[entry.last_ip] = nm end
				if not mac_to_ip[nm] then mac_to_ip[nm] = entry.last_ip end
			end
		end
	end

	return ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip
end

-- Merge an older IP-keyed bucket into a newly resolved MAC-keyed bucket for the same day
local function merge_dev_bucket(dst, src)
	if type(src) ~= "table" then return end
	if (dst.ip or "") == "" and type(src.ip) == "string" and src.ip ~= "" then
		dst.ip = src.ip
	end
	dst.apps = type(dst.apps) == "table" and dst.apps or {}
	for app, row in pairs(src.apps or {}) do
		if type(row) == "table" then
			local cur = dst.apps[app]
			if type(cur) ~= "table" then
				dst.apps[app] = {
					b = tonumber(row.b) or 0,
					m = tonumber(row.m) or 0,
					last = tonumber(row.last) or 0,
				}
			else
				cur.b = (tonumber(cur.b) or 0) + (tonumber(row.b) or 0)
				cur.m = (tonumber(cur.m) or 0) + (tonumber(row.m) or 0)
				cur.last = math.max(tonumber(cur.last) or 0, tonumber(row.last) or 0)
			end
		end
	end
	dst.hours = type(dst.hours) == "table" and dst.hours or {}
	for hh, hmap in pairs(src.hours or {}) do
		if type(hmap) == "table" then
			dst.hours[hh] = type(dst.hours[hh]) == "table" and dst.hours[hh] or {}
			for app, hrow in pairs(hmap) do
				if type(hrow) == "table" then
					local cur = dst.hours[hh][app]
					if type(cur) ~= "table" then
						dst.hours[hh][app] = {
							b = tonumber(hrow.b) or 0,
							m = tonumber(hrow.m) or 0,
						}
					else
						cur.b = (tonumber(cur.b) or 0) + (tonumber(hrow.b) or 0)
						cur.m = (tonumber(cur.m) or 0) + (tonumber(hrow.m) or 0)
					end
				end
			end
		end
	end
end

local function prune_days(days_tbl, now)
	local cutoff = os.date("%Y-%m-%d", now - (KEEP_DAYS - 1) * 86400)
	local keys = {}
	for dk in pairs(days_tbl) do
		if dk < cutoff then
			days_tbl[dk] = nil
		else
			keys[#keys + 1] = dk
		end
	end
	if #keys > KEEP_DAYS then
		table.sort(keys)
		for i = 1, #keys - KEEP_DAYS do
			days_tbl[keys[i]] = nil
		end
	end
end

local function record_batch_unlocked(now, entries)
	local j = jm()
	local doc = load_doc()
	local ip_to_mac = build_ip_mac_lookup()

	local day = os.date("%Y-%m-%d", now)
	local hh = os.date("%H", now)
	local min_key = os.date("%Y-%m-%d %H:%M", now)

	if doc._min.key ~= min_key then
		doc._min = { key = min_key, devs = {} }
	end

	local day_map = doc.days[day]
	if type(day_map) ~= "table" then
		day_map = {}
		doc.days[day] = day_map
	end

	local recorded = 0
	for _, e in ipairs(entries) do
		if type(e) == "table" then
			local bytes = tonumber(e.bytes) or 0
			local app = trim(e.app)
			local ip = trim(e.ip)
			if bytes > 0 and app ~= "" then
				local mac = norm_mac(e.mac) or (ip ~= "" and norm_mac(ip_to_mac[ip])) or nil
				local dev_key = mac or (ip ~= "" and ip) or nil
				if dev_key then
					local drec = day_map[dev_key]
					if type(drec) ~= "table" then
						drec = { ip = ip, mac = mac or "", apps = {}, hours = {} }
						day_map[dev_key] = drec
					end
					if mac and ip ~= "" and dev_key == mac and type(day_map[ip]) == "table" then
						merge_dev_bucket(drec, day_map[ip])
						day_map[ip] = nil
					end
					if ip ~= "" then drec.ip = ip end
					if mac then drec.mac = mac end
					if type(drec.apps) ~= "table" then drec.apps = {} end
					if type(drec.hours) ~= "table" then drec.hours = {} end

					local arow = drec.apps[app]
					if type(arow) ~= "table" then
						arow = { b = 0, m = 0, last = 0 }
						drec.apps[app] = arow
					end
					arow.b = (tonumber(arow.b) or 0) + bytes
					if now > (tonumber(arow.last) or 0) then
						arow.last = now
					end

					local hmap = drec.hours[hh]
					if type(hmap) ~= "table" then
						hmap = {}
						drec.hours[hh] = hmap
					end
					local hrow = hmap[app]
					if type(hrow) ~= "table" then
						hrow = { b = 0, m = 0 }
						hmap[app] = hrow
					end
					hrow.b = (tonumber(hrow.b) or 0) + bytes

					local mdev = doc._min.devs[dev_key]
					if type(mdev) ~= "table" then
						mdev = {}
						doc._min.devs[dev_key] = mdev
					end
					local mapp = mdev[app]
					if type(mapp) ~= "table" then
						mapp = { b = 0, counted = false }
						mdev[app] = mapp
					end
					mapp.b = (tonumber(mapp.b) or 0) + bytes
					if mapp.b >= MIN_ACTIVE_BYTES and mapp.counted ~= true then
						mapp.counted = true
						arow.m = (tonumber(arow.m) or 0) + 1
						hrow.m = (tonumber(hrow.m) or 0) + 1
					end

					recorded = recorded + 1
				end
			end
		end
	end

	if recorded == 0 then return 0 end

	prune_days(doc.days, now)

	if (now - (tonumber(doc.last_ckpt) or 0)) >= CKPT_INTERVAL then
		doc.last_ckpt = now
		j.save(ckpt_path(), doc)
	end
	j.save(tmp_path(), doc)
	return recorded
end

function M.record_batch(now, entries)
	if type(entries) ~= "table" or #entries == 0 then return 0 end
	now = tonumber(now) or now_ts()
	local j = jm()
	local lk = j.lock(tmp_path(), 2)
	local ok_run, res = pcall(record_batch_unlocked, now, entries)
	if lk then j.unlock(lk) end
	if not ok_run then return 0, res end
	return res
end

function M.view(ip, mac, range, now_override)
	local now = tonumber(now_override) or now_ts()
	if range ~= "yesterday" and range ~= "week" then
		range = "today"
	end

	local req_ip = trim(ip)
	local req_mac = norm_mac(mac) or ""
	local doc = load_doc()
	local ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip = build_ip_mac_lookup()
	local names = load_names_norm()

	-- Resolve missing MAC or IP across live devices, presence, known_devices, and devapps history
	local resolved_mac = req_mac
	local resolved_ip = req_ip

	if resolved_mac == "" and resolved_ip ~= "" then
		resolved_mac = ip_to_mac[resolved_ip] or ""
	end
	if resolved_ip == "" and resolved_mac ~= "" then
		resolved_ip = mac_to_ip[resolved_mac] or ""
	end

	if resolved_mac == "" or resolved_ip == "" then
		local best_day = ""
		for dk, dmap in pairs(doc.days or {}) do
			if type(dmap) == "table" and dk >= best_day then
				if resolved_mac ~= "" and type(dmap[resolved_mac]) == "table" then
					local dip = dmap[resolved_mac].ip
					if type(dip) == "string" and dip ~= "" then
						resolved_ip = dip
						best_day = dk
					end
				elseif resolved_ip ~= "" then
					for k, rec in pairs(dmap) do
						if type(rec) == "table" and rec.ip == resolved_ip then
							local nm = norm_mac(rec.mac) or norm_mac(k)
							if nm then
								resolved_mac = nm
								best_day = dk
							end
						end
					end
				end
			end
		end
	end

	local dv = (resolved_mac ~= "" and dev_by_mac[resolved_mac])
		or (resolved_ip ~= "" and dev_by_ip[resolved_ip]) or nil
	local custom_name = (resolved_mac ~= "" and names[resolved_mac] and names[resolved_mac] ~= "")
		and names[resolved_mac] or nil
	local dv_host = (dv and type(dv.host) == "string" and dv.host ~= "") and dv.host or nil
	local dv_vendor = (dv and type(dv.vendor) == "string" and dv.vendor ~= "") and dv.vendor or nil
	local resolved_name = custom_name or dv_host or dv_vendor
		or (resolved_ip ~= "" and resolved_ip)
		or (resolved_mac ~= "" and resolved_mac)
		or ""

	-- Determine day keys for selected range
	local today = os.date("%Y-%m-%d", now)
	local yday = os.date("%Y-%m-%d", now - 86400)
	local week_cutoff = os.date("%Y-%m-%d", now - (KEEP_DAYS - 1) * 86400)
	local target_days = {}
	if range == "yesterday" then
		target_days[1] = yday
	elseif range == "week" then
		for dk in pairs(doc.days or {}) do
			if dk >= week_cutoff and dk <= today then
				target_days[#target_days + 1] = dk
			end
		end
		table.sort(target_days)
	else
		target_days[1] = today
	end

	local agg_apps = {}
	local agg_hours = {}
	for h = 0, 23 do
		agg_hours[string.format("%02d", h)] = {}
	end

	local function add_dev_record(rec)
		if type(rec) ~= "table" then return end
		for app, row in pairs(rec.apps or {}) do
			if type(row) == "table" then
				local a = agg_apps[app]
				if not a then
					a = { b = 0, m = 0, last = 0 }
					agg_apps[app] = a
				end
				a.b = a.b + (tonumber(row.b) or 0)
				a.m = a.m + (tonumber(row.m) or 0)
				local lt = tonumber(row.last) or 0
				if lt > a.last then a.last = lt end
			end
		end
		for hh, hmap in pairs(rec.hours or {}) do
			local dst_h = agg_hours[hh]
			if dst_h and type(hmap) == "table" then
				for app, hrow in pairs(hmap) do
					if type(hrow) == "table" then
						local cur = dst_h[app]
						if not cur then
							cur = { b = 0, m = 0 }
							dst_h[app] = cur
						end
						cur.b = cur.b + (tonumber(hrow.b) or 0)
						cur.m = cur.m + (tonumber(hrow.m) or 0)
					end
				end
			end
		end
	end

	for _, dk in ipairs(target_days) do
		local dmap = doc.days and doc.days[dk]
		if type(dmap) == "table" then
			local used_keys = {}
			if resolved_mac ~= "" and type(dmap[resolved_mac]) == "table" then
				add_dev_record(dmap[resolved_mac])
				used_keys[resolved_mac] = true
			end
			if resolved_ip ~= "" and not used_keys[resolved_ip] and type(dmap[resolved_ip]) == "table" then
				add_dev_record(dmap[resolved_ip])
				used_keys[resolved_ip] = true
			end
		end
	end

	-- Merge appstats.json dev[ip][app] bytes as a floor so Day-1 installs show immediate totals
	if resolved_ip ~= "" then
		local st = jm().load(appstat_path(), function() return {} end)
		if type(st) == "table" then
			local buckets = {}
			if range == "week" then
				if type(st.day) == "string" and st.day ~= "" then
					buckets[#buckets + 1] = st
				end
				for dk, hb in pairs(st.hist or {}) do
					if dk ~= st.day and type(hb) == "table" then
						buckets[#buckets + 1] = hb
					end
				end
			elseif range == "yesterday" then
				local hb = (type(st.hist) == "table") and st.hist[yday] or nil
				if not hb and st.day == yday then hb = st end
				if type(hb) == "table" then buckets[#buckets + 1] = hb end
			else
				if st.day == today then buckets[#buckets + 1] = st end
			end

			local st_dev_bytes = {}
			for _, b in ipairs(buckets) do
				local dm = (type(b.dev) == "table") and b.dev[resolved_ip] or nil
				if type(dm) == "table" then
					for app, bv in pairs(dm) do
						local n = tonumber(bv) or 0
						if n > 0 then
							st_dev_bytes[app] = (st_dev_bytes[app] or 0) + n
						end
					end
				end
			end

			for app, sb in pairs(st_dev_bytes) do
				local a = agg_apps[app]
				if not a then
					a = { b = 0, m = 0, last = 0 }
					agg_apps[app] = a
				end
				if sb > a.b then a.b = sb end
			end
		end
	end

	-- Join qos.json for per-device and global block / DSCP rules
	local q = (D.load_qos and D.load_qos()) or { rules = {} }
	local dev_rule_by_app = {}
	local global_block_by_app = {}
	for _, r in ipairs((type(q) == "table" and q.rules) or {}) do
		if type(r) == "table" and type(r.app) == "string" and r.app ~= "" then
			local rip = trim(r.ip)
			if rip == "" then
				if r.action == "block" then
					global_block_by_app[r.app] = true
				end
			elseif resolved_ip ~= "" then
				local exact = (rip == resolved_ip)
				local cidr_ok = (not exact) and rip:find("/", 1, true) ~= nil and netm.cidr_match(resolved_ip, rip)
				if exact or cidr_ok then
					local prev = dev_rule_by_app[r.app]
					if not prev or (exact and not prev._exact) then
						local is_blk = (r.action == "block")
						local r_sched = is_blk and M.normalize_schedule(r.schedule) or nil
						dev_rule_by_app[r.app] = {
							blocked = is_blk,
							dscp = (not is_blk) and (r.dscp or "cs1") or nil,
							rule_id = r.id,
							schedule = r_sched,
							_exact = exact,
						}
					end
				end
			end
		end
	end

	-- Surface device-specific blocked apps even if 0 bytes in this range so UI can unblock them
	for app, rr in pairs(dev_rule_by_app) do
		if rr.blocked and not agg_apps[app] then
			agg_apps[app] = { b = 0, m = 0, last = 0 }
		end
	end

	local apps_out = {}
	local total_bytes, total_mins = 0, 0
	for app, a in pairs(agg_apps) do
		local rr = dev_rule_by_app[app]
		local b = tonumber(a.b) or 0
		local m = tonumber(a.m) or 0
		local lt = tonumber(a.last) or 0
		local is_active = (lt > 0 and (now - lt) <= ACTIVE_NOW_SEC)
		total_bytes = total_bytes + b
		total_mins = total_mins + m
		local is_blk = (rr and rr.blocked == true) or false
		local r_sched = is_blk and rr.schedule or nil
		apps_out[#apps_out + 1] = {
			name = app,
			bytes = b,
			mins = m,
			last_ts = lt,
			active = is_active,
			blocked = is_blk,
			global_blocked = (global_block_by_app[app] == true),
			dscp = (rr and rr.dscp) or nil,
			rule_id = (rr and rr.rule_id) or nil,
			schedule = r_sched,
			schedule_str = is_blk and M.format_schedule(r_sched) or "",
			block_active = is_blk and M.is_schedule_active(r_sched, now) or false,
		}
	end
	table.sort(apps_out, function(a, b)
		if a.bytes ~= b.bytes then return a.bytes > b.bytes end
		if a.mins ~= b.mins then return a.mins > b.mins end
		return a.name < b.name
	end)

	local active_now = {}
	for _, a in ipairs(apps_out) do
		if a.active then active_now[#active_now + 1] = a.name end
	end

	local hours_out = {}
	for h = 0, 23 do
		local hh = string.format("%02d", h)
		local hmap = agg_hours[hh] or {}
		local h_apps = {}
		local hb, hm = 0, 0
		for app, hrow in pairs(hmap) do
			local b = tonumber(hrow.b) or 0
			local m = tonumber(hrow.m) or 0
			if b > 0 or m > 0 then
				hb = hb + b
				hm = hm + m
				h_apps[#h_apps + 1] = { name = app, bytes = b, mins = m }
			end
		end
		table.sort(h_apps, function(a, b)
			if a.bytes ~= b.bytes then return a.bytes > b.bytes end
			if a.mins ~= b.mins then return a.mins > b.mins end
			return a.name < b.name
		end)
		hours_out[#hours_out + 1] = {
			hour = hh,
			total_bytes = hb,
			total_mins = hm,
			apps = h_apps,
		}
	end

	local res = {
		success = true,
		running = true,
		ip = resolved_ip,
		mac = resolved_mac,
		name = resolved_name,
		range = range,
		total_bytes = total_bytes,
		total_mins = total_mins,
		active_now = active_now,
		apps = apps_out,
		hours = hours_out,
	}
	if D.ok then return D.ok(res) end
	return res
end

-- Sanitize domain strings for honk `domain(suffix: ...)` routing statements
local function clean_honk_domain(raw)
	if type(raw) ~= "string" then return nil end
	local h = trim(raw):lower():gsub("^%.*", ""):gsub("%.*$", "")
	if h == "" or #h > 253 then return nil end
	if not h:find(".", 1, true) then return nil end
	if h:find("..", 1, true) then return nil end
	if h:match("^%d+%.%d+%.%d+%.%d+$") then return nil end
	if not h:match("^[%w%-]+%.[%w%.%-]+$") then return nil end
	return h
end

-- Reconcile /etc/honk/inc/zora.dae from scratch:
--   1. Dual-plane per-device & global app block rules (`sip(...) && domain(suffix: ...) -> block`)
--   2. Non-block per-app QoS direct bypass (`dip(...) && !dport(53) -> direct(must)`)
-- Guarantees trusted proxies are NEVER blocked.
function M.render_honk_routing(qos_doc, app_ips, apps_doc, is_trusted_fn, trusted_map, now)
	local rules = (type(qos_doc) == "table" and type(qos_doc.rules) == "table") and qos_doc.rules or {}
	local ips_tbl = (type(app_ips) == "table") and app_ips or {}
	local apps_list = (type(apps_doc) == "table" and type(apps_doc.apps) == "table") and apps_doc.apps or {}
	local ts = tonumber(now) or now_ts()

	local app_hosts = {}
	local app_hosts_lc = {}
	for _, a in ipairs(apps_list) do
		if type(a) == "table" and type(a.name) == "string" and a.name ~= "" then
			local seen_h, list_h = {}, {}
			for _, sg in ipairs(a.sigs or {}) do
				if type(sg) == "table" then
					local h = clean_honk_domain(sg.host)
					if h and not seen_h[h] then
						seen_h[h] = true
						list_h[#list_h + 1] = h
					end
				end
			end
			table.sort(list_h)
			app_hosts[a.name] = list_h
			app_hosts_lc[a.name:lower()] = list_h
		end
	end

	local function ip_hits_trusted(norm_ip)
		if not norm_ip or norm_ip == "" then return false end
		if is_trusted_fn and is_trusted_fn(norm_ip) then return true end
		if type(trusted_map) == "table" then
			if trusted_map[norm_ip] == true or trusted_map[norm_ip] == "true" then
				return true
			end
			if norm_ip:find("/", 1, true) then
				for tp, v in pairs(trusted_map) do
					if (v == true or v == "true") and netm.cidr_match(tp, norm_ip) then
						return true
					end
				end
			end
		end
		return false
	end

	local block_lines = {}
	local seen_block = {}
	local want_dip, seen_dip_app = {}, {}

	for _, r in ipairs(rules) do
		if type(r) == "table" and type(r.app) == "string" and r.app ~= "" then
			if r.action == "block" then
				if M.is_schedule_active(r.schedule, ts) then
					local rip_raw = trim(r.ip)
					local rip = ""
					local rip_ok = true
					if rip_raw ~= "" then
						local norm = netm.normalize_ip(rip_raw)
						if not norm or norm:find(":", 1, true) or ip_hits_trusted(norm) then
							rip_ok = false
						else
							rip = norm
						end
					end
					if rip_ok then
						local hosts = app_hosts[r.app] or app_hosts_lc[r.app:lower()] or {}
						if #hosts > 0 then
							local bkey = rip .. "|" .. r.app
							if not seen_block[bkey] then
								seen_block[bkey] = true
								local prefix = (rip ~= "") and ("sip(" .. rip .. ") && ") or ""
								local i = 1
								while i <= #hosts do
									local chunk = {}
									local lim = math.min(#hosts, i + MAX_HOSTS_LINE - 1)
									for j = i, lim do
										chunk[#chunk + 1] = "suffix: " .. hosts[j]
									end
									block_lines[#block_lines + 1] = "    " .. prefix .. "domain(" ..
										table.concat(chunk, ", ") .. ") -> block"
									i = lim + 1
								end
							end
						end
					end
				end
			elseif not seen_dip_app[r.app] then
				seen_dip_app[r.app] = true
				for _, ip in ipairs(ips_tbl[r.app] or {}) do
					if type(ip) == "string" and ip ~= "" and not want_dip[ip]
						and not netm.cidr_match(ip, "198.18.0.0/15") then
						want_dip[ip] = true
					end
				end
			end
		end
	end

	local dip_list = {}
	for ip in pairs(want_dip) do dip_list[#dip_list + 1] = ip end
	table.sort(dip_list)

	if #block_lines == 0 and #dip_list == 0 then
		return "routing {\n    # zora: no per-app QoS addresses learned yet\n}\n", 0, 0
	end

	local out = { "routing {" }
	if #block_lines > 0 then
		out[#out + 1] = "    # zora: per-device / per-app domain block rules"
		for _, l in ipairs(block_lines) do out[#out + 1] = l end
	end
	if #dip_list > 0 then
		out[#out + 1] = "    # zora: 每应用 QoS 需要这些地址直连"
		out[#out + 1] = "    dip(" .. table.concat(dip_list, ", ") .. ") && !dport(53) -> direct(must)"
	end
	out[#out + 1] = "}"
	return table.concat(out, "\n") .. "\n", #dip_list, #block_lines
end

return M
