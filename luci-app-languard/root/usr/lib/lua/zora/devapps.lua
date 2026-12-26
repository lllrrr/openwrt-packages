-- zora/devapps.lua — Per-device Screen-Time grade app usage & dual-plane honk block renderer
--
-- Pure Lua 5.1 (no bitwise ops, explicit non-empty string checks, forward-declared locals).
-- Hot updates go to /tmp/zora-devapps.json (tmpfs); /etc/zora/devapps.json is
-- checkpointed atomically at most once every 900s to prevent flash wear.

local netm = require "zora.net"
local ok_jm, jsonm = pcall(require, "zora.json")
if not ok_jm then jsonm = nil end

local M = {}
local D = {}

local MIN_ACTIVE_BYTES = 6144 -- 6 KB/min heartbeat filter
local CKPT_INTERVAL    = 900  -- 15 min flash checkpoint
local KEEP_DAYS        = 7    -- rolling 7-day retention
local ACTIVE_NOW_SEC   = 90   -- "Now Active" recency window
local MAX_HOSTS_LINE   = 50   -- keep honk domain(...) lines compact

-- Tmpfs-only concrete destination tracking limits (NEVER checkpointed to flash)
local MAX_DESTS_PER_APP = 24
local KEEP_TOP_DESTS    = 20
local DEST_RECENT_SEC   = 300
local MAX_DEST_IPS      = 6
local MAX_DEST_DEVS     = 80
local MAX_GLOBAL_DESTS  = 60
local DEST_ACTIVE_SEC   = 30
local MAX_META_LIST     = 30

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

local function dests_path()
	return D.DESTS_TMP or D.DEVAPPS_DESTS_TMP or "/tmp/zora-app-dests.json"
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

local function effective_keep_days()
	local jm = D.jsonm or jsonm
	local sdir = D.STATE_DIR or (type(D.DEVAPPS_FILE) == "string" and D.DEVAPPS_FILE:match("^(.+)/[^/]+$")) or "/etc/zora"
	local pol = jm and jm.load_storage_policy and jm.load_storage_policy(sdir) or nil
	return (pol and pol.app_days) or KEEP_DAYS
end

local function prune_days(days_tbl, now)
	local kd = effective_keep_days()
	local cutoff = os.date("%Y-%m-%d", now - (kd - 1) * 86400)
	local keys = {}
	for dk in pairs(days_tbl) do
		if dk < cutoff then
			days_tbl[dk] = nil
		else
			keys[#keys + 1] = dk
		end
	end
	if #keys > kd then
		table.sort(keys)
		for i = 1, #keys - kd do
			days_tbl[keys[i]] = nil
		end
	end
end

local function push_mru_ip(list, ip, limit)
	if type(ip) ~= "string" or ip == "" then return type(list) == "table" and list or {} end
	limit = limit or MAX_DEST_IPS
	local out = { ip }
	if type(list) == "table" then
		for i = 1, #list do
			local v = list[i]
			if type(v) == "string" and v ~= "" and v ~= ip then
				out[#out + 1] = v
				if #out >= limit then break end
			end
		end
	end
	return out
end

local function norm_dest_entry(raw_host, raw_ip)
	local h = trim(raw_host):lower():gsub("%.+$", "")
	local ip = trim(raw_ip)
	if h ~= "" and h:match("^%d+%.%d+%.%d+%.%d+$") then
		if ip == "" then ip = h end
		h = ""
	end
	if h ~= "" and h == ip then
		h = ""
	end
	local key = (h ~= "") and h or ip
	if key == "" then return nil, "", "" end
	return key, h, ip
end

local function prune_app_dests(epmap, now)
	local items = {}
	for k, rec in pairs(epmap) do
		if type(rec) == "table" then
			local tot = (tonumber(rec.d) or 0) + (tonumber(rec.p) or 0)
			local lt = tonumber(rec.t) or 0
			items[#items + 1] = { k = k, tot = tot, t = lt }
		end
	end
	if #items <= MAX_DESTS_PER_APP then return end
	table.sort(items, function(a, b)
		if a.tot ~= b.tot then return a.tot > b.tot end
		if a.t ~= b.t then return a.t > b.t end
		return a.k < b.k
	end)
	local keep = {}
	local kept_n = 0
	for i = 1, math.min(KEEP_TOP_DESTS, #items) do
		keep[items[i].k] = true
		kept_n = kept_n + 1
	end
	local recent = {}
	for i = KEEP_TOP_DESTS + 1, #items do
		if (now - items[i].t) <= DEST_RECENT_SEC then
			recent[#recent + 1] = items[i]
		end
	end
	if #recent > 1 then
		table.sort(recent, function(a, b)
			if a.t ~= b.t then return a.t > b.t end
			if a.tot ~= b.tot then return a.tot > b.tot end
			return a.k < b.k
		end)
	end
	for i = 1, #recent do
		if kept_n >= MAX_DESTS_PER_APP then break end
		keep[recent[i].k] = true
		kept_n = kept_n + 1
	end
	for k in pairs(epmap) do
		if not keep[k] then epmap[k] = nil end
	end
end

local function prune_dest_devs(devs)
	local list = {}
	for dip, amap in pairs(devs) do
		local max_t = 0
		if type(amap) == "table" then
			for _, epmap in pairs(amap) do
				if type(epmap) == "table" then
					for _, rec in pairs(epmap) do
						if type(rec) == "table" then
							local rt = tonumber(rec.t) or 0
							if rt > max_t then max_t = rt end
						end
					end
				end
			end
		end
		list[#list + 1] = { ip = dip, t = max_t }
	end
	if #list <= MAX_DEST_DEVS then return end
	table.sort(list, function(a, b)
		if a.t ~= b.t then return a.t < b.t end
		return a.ip < b.ip
	end)
	for i = 1, #list - MAX_DEST_DEVS do
		devs[list[i].ip] = nil
	end
end

-- Record concrete per-(device, app) destination domains/IPs strictly on tmpfs (zero flash wear).
local function record_dests(now, entries)
	local has_any = false
	for _, e in ipairs(entries) do
		if type(e) == "table" then
			local bytes = tonumber(e.bytes) or 0
			local app = trim(e.app)
			local ip = trim(e.ip)
			if bytes > 0 and app ~= "" and ip ~= "" then
				if norm_dest_entry(e.host, e.dst_ip) then
					has_any = true
					break
				end
			end
		end
	end
	if not has_any then return 0 end

	local j = jm()
	local day = os.date("%Y-%m-%d", now)
	local ddoc = j.load(dests_path(), function() return nil end)
	if type(ddoc) ~= "table" or ddoc.day ~= day or type(ddoc.devs) ~= "table" then
		ddoc = { v = 1, day = day, updated = now, devs = {} }
	end

	local touched_apps = {}
	local count = 0
	for _, e in ipairs(entries) do
		if type(e) == "table" then
			local bytes = tonumber(e.bytes) or 0
			local app = trim(e.app)
			local ip = trim(e.ip)
			if bytes > 0 and app ~= "" and ip ~= "" then
				local key, h, dst_ip = norm_dest_entry(e.host, e.dst_ip)
				if key then
					local amap = ddoc.devs[ip]
					if type(amap) ~= "table" then
						amap = {}
						ddoc.devs[ip] = amap
					end
					local epmap = amap[app]
					if type(epmap) ~= "table" then
						epmap = {}
						amap[app] = epmap
					end
					local rec = epmap[key]
					if type(rec) ~= "table" then
						rec = { h = h, ips = {}, d = 0, p = 0, n = 0, t = 0 }
						epmap[key] = rec
					end
					if h ~= "" and (type(rec.h) ~= "string" or rec.h == "") then
						rec.h = h
					end
					if dst_ip ~= "" then
						rec.ips = push_mru_ip(rec.ips, dst_ip, MAX_DEST_IPS)
					elseif type(rec.ips) ~= "table" then
						rec.ips = {}
					end
					local ob = trim(e.outbound)
					local mode = trim(e.mode):lower()
					local is_proxy
					if mode == "proxy" then
						is_proxy = true
					elseif mode == "direct" then
						is_proxy = false
					else
						is_proxy = (ob ~= "" and ob:lower() ~= "direct" and ob:lower() ~= "block")
					end
					if is_proxy then
						rec.p = (tonumber(rec.p) or 0) + bytes
					else
						rec.d = (tonumber(rec.d) or 0) + bytes
					end
					rec.n = (tonumber(rec.n) or 0) + 1
					if now > (tonumber(rec.t) or 0) then
						rec.t = now
					end
					if ob ~= "" and ob:lower() ~= "direct" and ob:lower() ~= "block" then
						rec.g = ob
					end
					touched_apps[ip .. "\0" .. app] = epmap
					count = count + 1
				end
			end
		end
	end

	if count == 0 then return 0 end

	for _, epmap in pairs(touched_apps) do
		prune_app_dests(epmap, now)
	end
	prune_dest_devs(ddoc.devs)
	ddoc.v = 1
	ddoc.day = day
	ddoc.updated = now
	j.save(dests_path(), ddoc)
	return count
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
	record_dests(now, entries)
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

local function ip4_to_num(s)
	local a, b, c, d = tostring(s or ""):match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	return ((a * 256 + b) * 256 + c) * 256 + d
end

local function make_ip_matcher(raw_ip)
	local s = trim(raw_ip)
	if s == "" then return nil end
	local base, plen_s = s:match("^([^/]+)/(%d+)$")
	if base and plen_s then
		local base_n = ip4_to_num(base)
		local plen = tonumber(plen_s)
		if not base_n or not plen or plen < 0 or plen > 32 then return nil end
		local block = 2 ^ (32 - plen)
		local target_bucket = math.floor(base_n / block)
		return function(cand)
			local n = ip4_to_num(trim(cand))
			return n ~= nil and math.floor(n / block) == target_bucket
		end
	end
	if not ip4_to_num(s) then return nil end
	return function(cand)
		return trim(cand) == s
	end
end

local function ips_array_contains(arr, match_fn)
	if type(arr) ~= "table" or not match_fn then return false end
	for i = 1, #arr do
		if match_fn(arr[i]) then return true end
	end
	return false
end

local function merge_ips_dedup(base, extra, limit)
	limit = limit or MAX_DEST_IPS
	local seen, out = {}, {}
	local function add_list(list)
		if type(list) ~= "table" then return end
		for i = 1, #list do
			local v = list[i]
			if type(v) == "string" and v ~= "" and not seen[v] then
				seen[v] = true
				out[#out + 1] = v
				if #out >= limit then return end
			end
		end
	end
	add_list(base)
	if #out < limit then add_list(extra) end
	return out
end

-- Retroactively re-bucket observed destinations matching (host, ip) into target_app
-- across /tmp/zora-app-dests.json and today's totals in /tmp/zora-devapps.json.
function M.reclassify_dest(target_app, host, ip)
	local tapp = trim(target_app)
	local nhost = trim(host):lower():gsub("^%*%.", ""):gsub("^%.+", ""):gsub("%.+$", "")
	local ip_match = make_ip_matcher(ip)
	if tapp == "" or (nhost == "" and not ip_match) then
		return { moved = 0, bytes = 0, by_src = {}, by_dev = {} }
	end

	local j = jm()
	local moved_cnt = 0
	local total_moved_bytes = 0
	local moved_by_src = {}
	local moved_by_dev = {}
	local ddoc_day = ""

	local function host_matches(rec_h)
		if nhost == "" or type(rec_h) ~= "string" or rec_h == "" then return false end
		local h = trim(rec_h):lower():gsub("%.+$", "")
		if h == "" then return false end
		return h == nhost or h:sub(-(#nhost + 1)) == "." .. nhost
	end

	local lk_d = j.lock(dests_path(), 2)
	local ok_d, err_d = pcall(function()
		local ddoc = j.load(dests_path(), function() return nil end)
		if type(ddoc) ~= "table" or type(ddoc.devs) ~= "table" then return end
		ddoc_day = type(ddoc.day) == "string" and ddoc.day or ""
		for dev_ip, amap in pairs(ddoc.devs) do
			if type(amap) == "table" then
				local moves = {}
				for src_app, epmap in pairs(amap) do
					if src_app ~= tapp and type(epmap) == "table" then
						for key, rec in pairs(epmap) do
							if type(rec) == "table" then
								local matched = host_matches(rec.h)
								if not matched and ip_match then
									matched = ip_match(key) or ip_match(rec.h) or ips_array_contains(rec.ips, ip_match)
								end
								if matched then
									moves[#moves + 1] = { src_app = src_app, key = key, rec = rec }
								end
							end
						end
					end
				end
				if #moves > 0 then
					local dst_ep = amap[tapp]
					if type(dst_ep) ~= "table" then
						dst_ep = {}
						amap[tapp] = dst_ep
					end
					local touched_src = {}
					for i = 1, #moves do
						local mv = moves[i]
						local src_app, key, rec = mv.src_app, mv.key, mv.rec
						local db = tonumber(rec.d) or 0
						local pb = tonumber(rec.p) or 0
						local mb = db + pb
						local cur = dst_ep[key]
						if type(cur) ~= "table" then
							dst_ep[key] = {
								h = type(rec.h) == "string" and rec.h or "",
								ips = merge_ips_dedup(rec.ips, nil, MAX_DEST_IPS),
								d = db,
								p = pb,
								n = tonumber(rec.n) or 0,
								t = tonumber(rec.t) or 0,
								g = (type(rec.g) == "string" and rec.g ~= "") and rec.g or nil,
							}
						else
							cur.d = (tonumber(cur.d) or 0) + db
							cur.p = (tonumber(cur.p) or 0) + pb
							cur.n = (tonumber(cur.n) or 0) + (tonumber(rec.n) or 0)
							cur.t = math.max(tonumber(cur.t) or 0, tonumber(rec.t) or 0)
							if (type(cur.h) ~= "string" or cur.h == "") and type(rec.h) == "string" and rec.h ~= "" then
								cur.h = rec.h
							end
							if (type(cur.g) ~= "string" or cur.g == "") and type(rec.g) == "string" and rec.g ~= "" then
								cur.g = rec.g
							end
							cur.ips = merge_ips_dedup(cur.ips, rec.ips, MAX_DEST_IPS)
						end
						amap[src_app][key] = nil
						touched_src[src_app] = true
						moved_cnt = moved_cnt + 1
						total_moved_bytes = total_moved_bytes + mb
						moved_by_src[src_app] = (moved_by_src[src_app] or 0) + mb
						if not moved_by_dev[dev_ip] then moved_by_dev[dev_ip] = {} end
						moved_by_dev[dev_ip][src_app] = (moved_by_dev[dev_ip][src_app] or 0) + mb
					end
					for src_app in pairs(touched_src) do
						if type(amap[src_app]) == "table" and next(amap[src_app]) == nil then
							amap[src_app] = nil
						end
					end
				end
			end
		end
		if moved_cnt > 0 then
			ddoc.updated = now_ts()
			j.save(dests_path(), ddoc)
		end
	end)
	if lk_d then j.unlock(lk_d) end
	if not ok_d then
		return { moved = 0, bytes = 0, by_src = {}, by_dev = {}, error = tostring(err_d) }
	end

	if moved_cnt > 0 then
		local lk_t = j.lock(tmp_path(), 2)
		pcall(function()
			local doc = load_doc()
			local day = (ddoc_day ~= "" and type(doc.days[ddoc_day]) == "table") and ddoc_day or os.date("%Y-%m-%d", now_ts())
			local day_map = doc.days and doc.days[day]
			if type(day_map) ~= "table" then return end
			local dev_dirty = false
			for dev_ip, src_map in pairs(moved_by_dev) do
				local matched_recs = {}
				if type(day_map[dev_ip]) == "table" then
					matched_recs[day_map[dev_ip]] = true
				end
				for _, drec in pairs(day_map) do
					if type(drec) == "table" and drec.ip == dev_ip then
						matched_recs[drec] = true
					end
				end
				for drec in pairs(matched_recs) do
					if type(drec.apps) ~= "table" then drec.apps = {} end
					for src_app, mb in pairs(src_map) do
						mb = tonumber(mb) or 0
						if src_app ~= tapp and mb > 0 then
							local srow = drec.apps[src_app]
							local s_last, s_m = 0, 0
							if type(srow) == "table" then
								local cur_b = tonumber(srow.b) or 0
								s_last = tonumber(srow.last) or 0
								local next_b = cur_b - mb
								if next_b <= 0 then
									s_m = tonumber(srow.m) or 0
									drec.apps[src_app] = nil
								else
									srow.b = next_b
								end
							end
							local trow = drec.apps[tapp]
							if type(trow) ~= "table" then
								trow = { b = 0, m = 0, last = 0 }
								drec.apps[tapp] = trow
							end
							trow.b = (tonumber(trow.b) or 0) + mb
							if s_m > 0 then trow.m = (tonumber(trow.m) or 0) + s_m end
							if s_last > (tonumber(trow.last) or 0) then trow.last = s_last end
							dev_dirty = true
						end
					end
				end
			end
			if dev_dirty then
				j.save(tmp_path(), doc)
			end
		end)
		if lk_t then j.unlock(lk_t) end
	end

	return {
		moved = moved_cnt,
		bytes = total_moved_bytes,
		by_src = moved_by_src,
		by_dev = moved_by_dev,
	}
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
	local week_span = math.min(KEEP_DAYS, effective_keep_days())
	local week_cutoff = os.date("%Y-%m-%d", now - (week_span - 1) * 86400)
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

local function find_app_bucket(amap, app_name, app_lc)
	if type(amap) ~= "table" then return nil end
	if type(amap[app_name]) == "table" then return amap[app_name] end
	for k, v in pairs(amap) do
		if type(k) == "string" and k:lower() == app_lc and type(v) == "table" then
			return v
		end
	end
	return nil
end

local function copy_capped(list, limit)
	local out = {}
	if type(list) == "table" then
		for i = 1, math.min(limit, #list) do
			if list[i] ~= nil then
				out[#out + 1] = list[i]
			end
		end
	end
	return out
end

local function resolve_dev_name(ip, mac, names_norm, meta_names, dev_by_mac, dev_by_ip)
	if type(meta_names) == "table" then
		if mac ~= "" and type(meta_names[mac]) == "string" and meta_names[mac] ~= "" then
			return meta_names[mac]
		end
		if ip ~= "" and type(meta_names[ip]) == "string" and meta_names[ip] ~= "" then
			return meta_names[ip]
		end
	end
	if mac ~= "" and type(names_norm[mac]) == "string" and names_norm[mac] ~= "" then
		return names_norm[mac]
	end
	local dv = (mac ~= "" and dev_by_mac[mac]) or (ip ~= "" and dev_by_ip[ip]) or nil
	if type(dv) == "table" then
		if type(dv.name) == "string" and dv.name ~= "" then return dv.name end
		if type(dv.host) == "string" and dv.host ~= "" then return dv.host end
		if type(dv.vendor) == "string" and dv.vendor ~= "" then return dv.vendor end
	end
	return (ip ~= "" and ip) or mac
end

-- Query concrete observed endpoints (domains & IPs) for an app, either for one device
-- (Device x App view when filter_ip or filter_mac is provided) or rolled up globally across
-- all devices (Global App view, including per-device breakdown).
function M.endpoints(app_name, filter_ip, filter_mac, now_override, meta)
	local cname = trim(app_name)
	if cname == "" then
		if D.err then return D.err("missing app") end
		return { success = false, error = "missing app" }
	end

	local now = tonumber(now_override) or now_ts()
	meta = (type(meta) == "table") and meta or {}
	local req_ip = trim(filter_ip)
	local req_mac = norm_mac(filter_mac) or ""

	local ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip = build_ip_mac_lookup()
	if type(meta.ips_by_mac) == "table" then
		for m, ip in pairs(meta.ips_by_mac) do
			local nm = norm_mac(m)
			local nip = trim(ip)
			if nm and nip ~= "" then
				if not mac_to_ip[nm] then mac_to_ip[nm] = nip end
				if not ip_to_mac[nip] then ip_to_mac[nip] = nm end
			end
		end
	end

	local names_norm = load_names_norm()
	local doc = load_doc()
	local today = os.date("%Y-%m-%d", now)

	local resolved_ip = req_ip
	local resolved_mac = req_mac
	if resolved_mac == "" and resolved_ip ~= "" then
		resolved_mac = ip_to_mac[resolved_ip] or ""
	end
	if resolved_ip == "" and resolved_mac ~= "" then
		resolved_ip = mac_to_ip[resolved_mac] or ""
	end
	if resolved_ip == "" and resolved_mac ~= "" then
		local best_day = ""
		for dk, dmap in pairs(doc.days or {}) do
			if type(dmap) == "table" and dk >= best_day and type(dmap[resolved_mac]) == "table" then
				local dip = trim(dmap[resolved_mac].ip)
				if dip ~= "" then
					resolved_ip = dip
					best_day = dk
				end
			end
		end
	end

	local ddoc = jm().load(dests_path(), function() return nil end)
	local devs_map = (type(ddoc) == "table" and ddoc.day == today and type(ddoc.devs) == "table") and ddoc.devs or {}
	local app_lc = cname:lower()

	local endpoints_out = {}
	local devices_out = {}
	local total_direct, total_proxy = 0, 0
	local is_device_view = (resolved_ip ~= "" or req_mac ~= "")

	if is_device_view then
		local epmap = (resolved_ip ~= "") and find_app_bucket(devs_map[resolved_ip], cname, app_lc) or nil
		if type(epmap) == "table" then
			for key, rec in pairs(epmap) do
				if type(rec) == "table" then
					local db = tonumber(rec.d) or 0
					local pb = tonumber(rec.p) or 0
					local tot = db + pb
					local lt = tonumber(rec.t) or 0
					total_direct = total_direct + db
					total_proxy = total_proxy + pb
					local ips = {}
					if type(rec.ips) == "table" then
						for i = 1, math.min(MAX_DEST_IPS, #rec.ips) do
							if type(rec.ips[i]) == "string" and rec.ips[i] ~= "" then
								ips[#ips + 1] = rec.ips[i]
							end
						end
					end
					endpoints_out[#endpoints_out + 1] = {
						key = key,
						host = type(rec.h) == "string" and rec.h or "",
						ips = ips,
						bytes = tot,
						direct_bytes = db,
						proxy_bytes = pb,
						hits = tonumber(rec.n) or 0,
						last_ts = lt,
						active = (lt > 0 and (now - lt) <= DEST_ACTIVE_SEC),
						outbound = type(rec.g) == "string" and rec.g or "",
						dev_count = 1,
					}
				end
			end
		end
		table.sort(endpoints_out, function(a, b)
			if a.bytes ~= b.bytes then return a.bytes > b.bytes end
			if a.last_ts ~= b.last_ts then return a.last_ts > b.last_ts end
			return a.key < b.key
		end)
	else
		local ep_agg = {}
		local dev_agg = {}

		for dip, amap in pairs(devs_map) do
			local epmap = find_app_bucket(amap, cname, app_lc)
			if type(epmap) == "table" then
				local dr = dev_agg[dip]
				if not dr then
					dr = { ip = dip, mac = ip_to_mac[dip] or "", bytes = 0, direct_bytes = 0, proxy_bytes = 0, endpoints_count = 0, last_ts = 0 }
					dev_agg[dip] = dr
				end
				for key, rec in pairs(epmap) do
					if type(rec) == "table" then
						local db = tonumber(rec.d) or 0
						local pb = tonumber(rec.p) or 0
						local lt = tonumber(rec.t) or 0
						local hits = tonumber(rec.n) or 0
						local h = type(rec.h) == "string" and rec.h or ""
						local ob = type(rec.g) == "string" and rec.g or ""

						dr.direct_bytes = dr.direct_bytes + db
						dr.proxy_bytes = dr.proxy_bytes + pb
						dr.bytes = dr.bytes + db + pb
						dr.endpoints_count = dr.endpoints_count + 1
						if lt > dr.last_ts then dr.last_ts = lt end

						local cur = ep_agg[key]
						if not cur then
							cur = {
								key = key, host = h, ips = {}, ip_seen = {},
								d = 0, p = 0, n = 0, t = 0, g = "", dev_count = 0,
							}
							ep_agg[key] = cur
						end
						if cur.host == "" and h ~= "" then cur.host = h end
						cur.d = cur.d + db
						cur.p = cur.p + pb
						cur.n = cur.n + hits
						cur.dev_count = cur.dev_count + 1
						if lt >= cur.t then
							cur.t = lt
							if ob ~= "" then cur.g = ob end
						elseif cur.g == "" and ob ~= "" then
							cur.g = ob
						end
						if type(rec.ips) == "table" then
							for i = 1, #rec.ips do
								local rip = rec.ips[i]
								if type(rip) == "string" and rip ~= "" and not cur.ip_seen[rip] and #cur.ips < MAX_DEST_IPS then
									cur.ip_seen[rip] = true
									cur.ips[#cur.ips + 1] = rip
								end
							end
						end
					end
				end
			end
		end

		-- Merge today's /tmp/zora-devapps.json so every device that used the app today appears
		local today_map = (type(doc.days) == "table") and doc.days[today] or nil
		if type(today_map) == "table" then
			for dkey, drec in pairs(today_map) do
				if type(drec) == "table" then
					local arow = find_app_bucket(drec.apps, cname, app_lc)
					local ab = type(arow) == "table" and (tonumber(arow.b) or 0) or 0
					if ab > 0 then
						local dip = trim(drec.ip)
						local dmac = norm_mac(drec.mac) or norm_mac(dkey) or ""
						if dip == "" and dmac ~= "" then dip = mac_to_ip[dmac] or "" end
						if dmac == "" and dip ~= "" then dmac = ip_to_mac[dip] or "" end
						local akey = (dip ~= "") and dip or dmac
						if akey ~= "" then
							local dr = dev_agg[akey]
							local alast = tonumber(arow.last) or 0
							if not dr then
								dev_agg[akey] = {
									ip = dip,
									mac = dmac,
									bytes = ab,
									direct_bytes = 0,
									proxy_bytes = 0,
									endpoints_count = 0,
									last_ts = alast,
								}
							else
								if dr.mac == "" and dmac ~= "" then dr.mac = dmac end
								if ab > dr.bytes then dr.bytes = ab end
								if alast > dr.last_ts then dr.last_ts = alast end
							end
						end
					end
				end
			end
		end

		for _, cur in pairs(ep_agg) do
			total_direct = total_direct + cur.d
			total_proxy = total_proxy + cur.p
			endpoints_out[#endpoints_out + 1] = {
				key = cur.key,
				host = cur.host,
				ips = cur.ips,
				bytes = cur.d + cur.p,
				direct_bytes = cur.d,
				proxy_bytes = cur.p,
				hits = cur.n,
				last_ts = cur.t,
				active = (cur.t > 0 and (now - cur.t) <= DEST_ACTIVE_SEC),
				outbound = cur.g,
				dev_count = cur.dev_count,
			}
		end
		table.sort(endpoints_out, function(a, b)
			if a.bytes ~= b.bytes then return a.bytes > b.bytes end
			if a.last_ts ~= b.last_ts then return a.last_ts > b.last_ts end
			return a.key < b.key
		end)
		if #endpoints_out > MAX_GLOBAL_DESTS then
			local trimmed = {}
			for i = 1, MAX_GLOBAL_DESTS do trimmed[i] = endpoints_out[i] end
			endpoints_out = trimmed
		end

		for _, dr in pairs(dev_agg) do
			local dmac = dr.mac ~= "" and dr.mac or (dr.ip ~= "" and ip_to_mac[dr.ip]) or ""
			devices_out[#devices_out + 1] = {
				ip = dr.ip,
				mac = dmac,
				name = resolve_dev_name(dr.ip, dmac, names_norm, meta.names, dev_by_mac, dev_by_ip),
				bytes = dr.bytes,
				direct_bytes = dr.direct_bytes,
				proxy_bytes = dr.proxy_bytes,
				endpoints_count = dr.endpoints_count,
				last_ts = dr.last_ts,
				active = (dr.last_ts > 0 and (now - dr.last_ts) <= DEST_ACTIVE_SEC),
			}
		end
		table.sort(devices_out, function(a, b)
			if a.bytes ~= b.bytes then return a.bytes > b.bytes end
			if a.last_ts ~= b.last_ts then return a.last_ts > b.last_ts end
			return a.ip < b.ip
		end)
	end

	local res = {
		success = true,
		app = cname,
		app_class = type(meta.app_class) == "string" and meta.app_class or "",
		app_display = (type(meta.app_display) == "string" and meta.app_display ~= "") and meta.app_display or cname,
		ip = resolved_ip,
		mac = resolved_mac,
		total_bytes = total_direct + total_proxy,
		direct_bytes = total_direct,
		proxy_bytes = total_proxy,
		endpoints = endpoints_out,
		devices = devices_out,
		sigs = copy_capped(meta.sigs, MAX_META_LIST),
		learned_ips = copy_capped(meta.learned_ips, MAX_META_LIST),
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

function M.apply_storage_policy()
	local jm = D.jsonm or jsonm
	local tmp_p = D.DEVAPPS_TMP or "/tmp/zora-devapps.json"
	local lk = jm and jm.lock and jm.lock(tmp_p, 2) or nil
	local ok_run, res = pcall(function()
		local doc = load_doc()
		if type(doc) == "table" and type(doc.days) == "table" then
			prune_days(doc.days, now_ts())
			save_doc(doc, true)
		end
		return true
	end)
	if lk and jm and jm.unlock then jm.unlock(lk) end
	return ok_run and res ~= false
end

return M
