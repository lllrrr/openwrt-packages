-- zora/app_ledger.lua — Unified app/device traffic ledger (schema v2, single source of truth)
-- days[YYYY-MM-DD] = { devs, hours[HH][devKey][app], daily[devKey][app], lasts, low }
-- App totals are always derived from device rows; older days fold hours -> daily.

local jsonm = require "zora.json"
local ok_u, util = pcall(require, "zora.util")
local trim = (ok_u and util and util.trim) or function(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end

local M = {}
local VER = 2
local HOURLY_MAX = 7

local function num(v) local n = tonumber(v) or 0; if n < 0 then n = 0 end; return math.floor(n) end
local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") or m == "00:00:00:00:00:00" then return nil end
	return m
end

local function strict_day(raw)
	if type(raw) ~= "string" then return nil end
	local s = trim(raw)
	local y, mo, d = s:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
	if not y then return nil end
	y, mo, d = tonumber(y), tonumber(mo), tonumber(d)
	if not y or not mo or not d or y < 1970 or mo < 1 or mo > 12 then return nil end
	local leap = (y % 4 == 0 and y % 100 ~= 0) or (y % 400 == 0)
	local dim = ({ 31, leap and 29 or 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 })[mo]
	if not dim or d < 1 or d > dim then return nil end
	return s
end
M.strict_day = strict_day

local function parse_bound(raw)
	if type(raw) ~= "string" then return nil end
	local s = trim(raw)
	if s == "" then return nil end
	local day = strict_day(s)
	if day then return { day = day } end
	local d, hh = s:match("^(%d%d%d%d%-%d%d%-%d%d) (%d%d)$")
	if d and hh then
		local vd = strict_day(d)
		local h = tonumber(hh)
		if vd and h and h >= 0 and h <= 23 then return { day = vd, hour = h } end
	end
	return nil
end

local function shift_day(day, back)
	local y, mo, d = tostring(day or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
	if not y then return day end
	local ts = os.time({ year = tonumber(y), month = tonumber(mo), day = tonumber(d), hour = 12, min = 0, sec = 0 })
	if not ts then return day end
	return os.date("%Y-%m-%d", ts - math.floor(tonumber(back) or 0) * 86400)
end
M.shift_day = shift_day

local function empty_row() return { b = 0, u = 0, d = 0, dd = 0, du = 0, pd = 0, pu = 0, m = 0 } end
local function row_from(v, with_m)
	if type(v) ~= "table" then return nil end
	local r = {
		b = num(v.b), u = num(v.u), d = num(v.d),
		dd = num(v.dd), du = num(v.du), pd = num(v.pd), pu = num(v.pu),
	}
	if with_m ~= false then r.m = num(v.m) end
	return r
end
local function row_add(dst, src)
	for _, k in ipairs({ "b", "u", "d", "dd", "du", "pd", "pu", "m" }) do
		dst[k] = (tonumber(dst[k]) or 0) + (tonumber(src[k]) or 0)
	end
end
local function cap_map_m(map, maxm)
	for _, row in pairs(type(map) == "table" and map or {}) do
		if type(row) == "table" and num(row.m) > maxm then row.m = maxm end
	end
end
local function row_set(dst, src)
	if dst == nil then dst = empty_row() end
	for _, k in ipairs({ "b", "u", "d", "dd", "du", "pd", "pu", "m" }) do
		if (tonumber(src[k]) or 0) > 0 then dst[k] = num(src[k]) end
	end
	return dst
end
local function add_row_map(map, app, row)
	local cur = map[app]
	if type(cur) ~= "table" then map[app] = row_set(nil, row) else row_add(cur, row) end
end

local function ensure_day(doc, dk)
	local day = doc.days[dk]
	if type(day) ~= "table" then
		day = { devs = {}, hours = {}, daily = {}, lasts = {}, low = {} }
		doc.days[dk] = day
	end
	if type(day.devs) ~= "table" then day.devs = {} end
	if type(day.hours) ~= "table" then day.hours = {} end
	if type(day.daily) ~= "table" then day.daily = {} end
	if type(day.lasts) ~= "table" then day.lasts = {} end
	if type(day.low) ~= "table" then day.low = {} end
	return day
end

local function day_is_hourly(day)
	if type(day) ~= "table" or type(day.hours) ~= "table" then return false end
	return next(day.hours) ~= nil
end

local function merge_device_key(day, oldk, newk)
	if oldk == newk or oldk == "" or newk == "" then return end
	local old_dev = day.devs[oldk]
	if type(old_dev) == "table" then
		local dst = day.devs[newk]
		if type(dst) ~= "table" then day.devs[newk] = old_dev else
			if (dst.ip or "") == "" and (old_dev.ip or "") ~= "" then dst.ip = old_dev.ip end
			if (dst.mac or "") == "" and (old_dev.mac or "") ~= "" then dst.mac = old_dev.mac end
		end
		day.devs[oldk] = nil
	end
	if type(day.daily[oldk]) == "table" then
		local dst = day.daily[newk] or {}; day.daily[newk] = dst
		for app, row in pairs(day.daily[oldk]) do add_row_map(dst, app, row) end
		cap_map_m(dst, 1440)
		day.daily[oldk] = nil
	end
	for _, hmap in pairs(day.hours) do
		if type(hmap) == "table" and type(hmap[oldk]) == "table" then
			local dst = hmap[newk] or {}; hmap[newk] = dst
			for app, row in pairs(hmap[oldk]) do add_row_map(dst, app, row) end
			cap_map_m(dst, 60)
			hmap[oldk] = nil
		end
	end
	if type(day.lasts[oldk]) == "table" then
		local dst = day.lasts[newk] or {}; day.lasts[newk] = dst
		for app, ts in pairs(day.lasts[oldk]) do
			if num(ts) > num(dst[app]) then dst[app] = num(ts) end
		end
		day.lasts[oldk] = nil
	end
end

local function device_rows(day)
	local out = {}
	if type(day) ~= "table" then return out end
	if day_is_hourly(day) then
		for _, hmap in pairs(day.hours) do
			if type(hmap) == "table" then
				for dk, apps in pairs(hmap) do
					if type(apps) == "table" then
						local dst = out[dk] or {}; out[dk] = dst
						for app, row in pairs(apps) do
							if type(row) == "table" then add_row_map(dst, app, row) end
						end
					end
				end
			end
		end
	else
		for dk, apps in pairs(day.daily or {}) do
			if type(apps) == "table" then
				local dst = out[dk] or {}; out[dk] = dst
				for app, row in pairs(apps) do
					if type(row) == "table" then add_row_map(dst, app, row) end
				end
			end
		end
	end
	return out
end
M.device_rows = device_rows

local function day_app_rows(day)
	local out = {}
	for _, apps in pairs(device_rows(day)) do
		for app, row in pairs(apps) do add_row_map(out, app, row) end
	end
	return out
end
M.day_app_rows = day_app_rows

local function fold_day_hours(day)
	if not day_is_hourly(day) then return false end
	for _, hmap in pairs(day.hours) do
		if type(hmap) == "table" then
			for dk, apps in pairs(hmap) do
				if type(apps) == "table" then
					local dst = day.daily[dk] or {}; day.daily[dk] = dst
					for app, row in pairs(apps) do add_row_map(dst, app, row) end
					cap_map_m(dst, 1440)
				end
			end
		end
	end
	day.hours = {}
	return true
end

local function norm_4w(v)
	if type(v) ~= "table" then return nil end
	local q = { num(v[1] or v.dd), num(v[2] or v.du), num(v[3] or v.pd), num(v[4] or v.pu) }
	if q[1] + q[2] + q[3] + q[4] <= 0 then return nil end
	return q
end

local function legacy_device_from_key(k)
	if k:find(":", 1, true) then return { mac = norm_mac(k) or k } end
	return { ip = k }
end

local function legacy_appstats_day(bucket)
	local rows = {}
	local dev = type(bucket.dev) == "table" and bucket.dev or {}
	local dup = type(bucket.dev_up) == "table" and bucket.dev_up or {}
	local ddn = type(bucket.dev_dn) == "table" and bucket.dev_dn or {}
	local d4w = type(bucket.dev_4w) == "table" and bucket.dev_4w or {}
	for dk, amap in pairs(dev) do
		if type(amap) == "table" then
			local dst = rows[dk] or {}; rows[dk] = dst
			for app, bv in pairs(amap) do
				local b = num(bv)
				local r = {
					b = b,
					u = num(type(dup[dk]) == "table" and dup[dk][app] or 0),
					d = num(type(ddn[dk]) == "table" and ddn[dk][app] or 0),
				}
				local q = norm_4w(type(d4w[dk]) == "table" and d4w[dk][app] or nil)
				if q then r.dd, r.du, r.pd, r.pu = q[1], q[2], q[3], q[4] end
				if b > 0 or r.u > 0 or r.d > 0 or q then dst[app] = r end
			end
		end
	end
	-- Preserve any positive app-only residuals in explicit `_unassigned`.
	local apps = type(bucket.apps) == "table" and bucket.apps or {}
	local aup = type(bucket.apps_up) == "table" and bucket.apps_up or {}
	local adn = type(bucket.apps_dn) == "table" and bucket.apps_dn or {}
	local a4w = type(bucket.apps_4w) == "table" and bucket.apps_4w or {}
	local agg = {}
	for _, amap in pairs(rows) do
		for app, r in pairs(amap) do add_row_map(agg, app, r) end
	end
	local seen = {}
	for app in pairs(apps) do seen[app] = true end
	for app in pairs(agg) do seen[app] = true end
	for app in pairs(seen) do
		local cur = agg[app] or empty_row()
		local target = {
			b = num(apps[app]), u = num(aup[app]), d = num(adn[app]),
		}
		local q = norm_4w(a4w[app])
		if q then target.dd, target.du, target.pd, target.pu = q[1], q[2], q[3], q[4] end
		local residual = {
			b = math.max(0, target.b - cur.b), u = math.max(0, target.u - cur.u), d = math.max(0, target.d - cur.d),
			dd = math.max(0, (target.dd or 0) - (cur.dd or 0)), du = math.max(0, (target.du or 0) - (cur.du or 0)),
			pd = math.max(0, (target.pd or 0) - (cur.pd or 0)), pu = math.max(0, (target.pu or 0) - (cur.pu or 0)),
		}
		if residual.b + residual.u + residual.d + residual.dd + residual.du + residual.pd + residual.pu > 0 then
			rows._unassigned = rows._unassigned or {}
			add_row_map(rows._unassigned, app, residual)
		end
	end
	return rows, type(bucket.low) == "table" and bucket.low or {}
end

local function legacy_devapps_day(recs)
	local day = { devs = {}, hours = {}, daily = {}, lasts = {}, low = {} }
	local legacy_rows = {}
	local any_hours, any_daily_only = false, false
	for dk, rec in pairs(type(recs) == "table" and recs or {}) do
		if type(rec) == "table" then
			local ip = trim(type(rec.ip) == "string" and rec.ip or "")
			local mac = trim(type(rec.mac) == "string" and rec.mac or "")
			if mac == "" and dk:find(":", 1, true) then mac = dk end
			if ip == "" and not dk:find(":", 1, true) then ip = dk end
			if ip ~= "" or mac ~= "" then day.devs[dk] = { ip = ip, mac = norm_mac(mac) or mac } end
			local apps = type(rec.apps) == "table" and rec.apps or nil
			if apps then
				local lastm = {}
				legacy_rows[dk] = {}
				for app, r in pairs(apps) do
					if type(r) == "table" then
						local ts = num(r.last or 0)
						if ts > 0 then lastm[app] = ts end
						local row = row_from(r, true)
						if row and (row.b + row.u + row.d + row.dd + row.du + row.pd + row.pu + row.m) > 0 then
							legacy_rows[dk][app] = row
						end
					end
				end
				if next(lastm) ~= nil then day.lasts[dk] = lastm end
			end
			local has_h = false
			if type(rec.hours) == "table" then
				for hh, amap in pairs(rec.hours) do
					local hnum = tonumber(trim(tostring(hh)))
					if hnum and hnum >= 0 and hnum <= 23 and type(amap) == "table" and next(amap) ~= nil then
						local hk = string.format("%02d", hnum)
						local hmap = day.hours[hk] or {}; day.hours[hk] = hmap
						local dst = hmap[dk] or {}; hmap[dk] = dst
						for app, rv in pairs(amap) do
							local row = row_from(rv, true)
							if row and row.b + row.u + row.d + row.dd + row.du + row.pd + row.pu + row.m > 0 then
								add_row_map(dst, app, row); has_h = true
							end
						end
					end
				end
			end
			if has_h then any_hours = true
			else
				any_daily_only = true
				if apps then
					for app, rv in pairs(apps) do
						local row = row_from(rv, true)
						if row and row.b + row.u + row.d + row.dd + row.du + row.pd + row.pu + row.m > 0 then
							day.daily[dk] = day.daily[dk] or {}
							add_row_map(day.daily[dk], app, row)
						end
					end
				end
			end
		end
	end
	if any_hours and not any_daily_only then
		local hour_agg = {}
		for _, hmap in pairs(day.hours) do
			for dk, amap in pairs(hmap) do
				local dst = hour_agg[dk] or {}; hour_agg[dk] = dst
				for app, row in pairs(amap) do add_row_map(dst, app, row) end
			end
		end
		local mismatch = false
		for dk, apps in pairs(legacy_rows) do
			for app, lrow in pairs(apps) do
				local hrow = (hour_agg[dk] and hour_agg[dk][app]) or {}
				for _, k in ipairs({ "b", "u", "d", "dd", "du", "pd", "pu", "m" }) do
					local lv = num(lrow[k])
					if lv > 0 and lv ~= num(hrow[k]) then mismatch = true; break end
				end
				if mismatch then break end
			end
			if mismatch then break end
		end
		if mismatch then
			for dk, apps in pairs(hour_agg) do
				day.daily[dk] = day.daily[dk] or {}
				for app, row in pairs(apps) do add_row_map(day.daily[dk], app, row) end
			end
			for dk, apps in pairs(legacy_rows) do
				day.daily[dk] = day.daily[dk] or {}
				for app, row in pairs(apps) do day.daily[dk][app] = row_set(nil, row) end
			end
			day.hours = {}
			any_hours = false
		end
	end
	if any_hours and any_daily_only then
		for _, hmap in pairs(day.hours) do
			for dk, amap in pairs(hmap) do
				day.daily[dk] = day.daily[dk] or {}
				for app, row in pairs(amap) do add_row_map(day.daily[dk], app, row) end
			end
		end
		for dk, apps in pairs(legacy_rows) do
			day.daily[dk] = day.daily[dk] or {}
			for app, row in pairs(apps) do day.daily[dk][app] = row_set(nil, row) end
		end
		day.hours = {}
	end
	return day
end

local function legacy_min_state(v)
	local out = { key = "", k = 0, devs = {} }
	if type(v) ~= "table" then return out end
	out.key = type(v.key) == "string" and v.key or ""
	out.k = num(v.k)
	for dk, amap in pairs(type(v.devs) == "table" and v.devs or {}) do
		if type(amap) == "table" then
			local inner = {}
			for app, r in pairs(amap) do
				if type(r) == "table" then inner[app] = { b = num(r.b), counted = r.counted == true } end
			end
			if next(inner) ~= nil then out.devs[dk] = inner end
		end
	end
	return out
end

local function normalize_legacy_ph(ph)
	local out = {}
	if type(ph) ~= "table" then return out end
	for host, e in pairs(ph) do
		if type(e) == "table" then
			local b = num(e.b)
			local entry = { b = b, n = {}, g = {} }
			if type(e.n) == "table" then
				for k, v in pairs(e.n) do if num(v) > 0 then entry.n[k] = num(v) end end
			elseif type(e.n) == "string" and e.n ~= "" and b > 0 then entry.n[e.n] = b end
			if type(e.g) == "table" then
				for k, v in pairs(e.g) do if num(v) > 0 then entry.g[k] = num(v) end end
			elseif type(e.g) == "string" and e.g ~= "" and b > 0 then entry.g[e.g] = b end
			out[host] = entry
		end
	end
	return out
end

function M.migrate_legacy(appstats, devapps, fallback_day)
	local doc = { v = VER, day = fallback_day or os.date("%Y-%m-%d"), updated = os.time(), days = {}, proxy = {}, node = {}, ph = {}, pdays = {}, _min = { key = "", k = 0, devs = {} } }
	local legacy_lows = {}
	local cur_day = ""
	if type(appstats) == "table" then
		cur_day = type(appstats.day) == "string" and appstats.day or ""
		local function add_bucket(dk, b)
			if not strict_day(dk) or type(b) ~= "table" then return end
			local rows, low = legacy_appstats_day(b)
			if next(rows) ~= nil then
				local devs = {}
				for k in pairs(rows) do devs[k] = legacy_device_from_key(k) end
				doc.days[dk] = { devs = devs, hours = {}, daily = rows, lasts = {}, low = low }
				if next(low) ~= nil then legacy_lows[dk] = low end
			end
		end
		if cur_day ~= "" then
			if cur_day == appstats.day then
				add_bucket(cur_day, appstats)
				if doc.days[cur_day] then doc.day = cur_day end
			end
		end
		for dk, b in pairs(type(appstats.hist) == "table" and appstats.hist or {}) do
			if dk ~= cur_day then add_bucket(dk, b) end
		end
		for k, v in pairs(type(appstats.proxy) == "table" and appstats.proxy or {}) do if num(v) > 0 then doc.proxy[k] = num(v) end end
		for k, v in pairs(type(appstats.node) == "table" and appstats.node or {}) do if num(v) > 0 then doc.node[k] = num(v) end end
		doc.ph = normalize_legacy_ph(appstats.ph)
		for dk, pd in pairs(type(appstats.pdays) == "table" and appstats.pdays or {}) do
			if type(pd) == "table" then
				local g, n = {}, {}
				for k, v in pairs(type(pd.g) == "table" and pd.g or {}) do if num(v) > 0 then g[k] = num(v) end end
				for k, v in pairs(type(pd.n) == "table" and pd.n or {}) do if num(v) > 0 then n[k] = num(v) end end
				doc.pdays[dk] = { g = g, n = n, h = normalize_legacy_ph(pd.h) }
			end
		end
	end
	if type(devapps) == "table" then
		for dk, recs in pairs(type(devapps.days) == "table" and devapps.days or {}) do
			if strict_day(dk) and type(recs) == "table" and next(recs) ~= nil then
				local day = legacy_devapps_day(recs)
				if legacy_lows[dk] then day.low = legacy_lows[dk] end
				if next(day.daily) ~= nil or next(day.hours) ~= nil then doc.days[dk] = day end
			end
		end
		doc._min = legacy_min_state(devapps._min)
	end
	if (doc.day or "") == "" then
		local best = ""
		for dk in pairs(doc.days) do if dk > best then best = dk end end
		doc.day = best ~= "" and best or (fallback_day or os.date("%Y-%m-%d"))
	end
	return doc
end

function M.load(paths, fallback_day)
	paths = paths or {}
	local app_path = paths.app or "/etc/zora/appstats.json"
	local app_tmp = paths.app_tmp or "/tmp/zora-appstats.json"
	local dev_path = paths.dev or "/etc/zora/devapps.json"
	local dev_tmp = paths.dev_tmp or "/tmp/zora-devapps.json"
	for _, p in ipairs({ app_tmp, app_path }) do
		local doc = jsonm.load(p, function() return nil end)
		if type(doc) == "table" and tonumber(doc.v) == VER and type(doc.days) == "table" then
			if type(doc.proxy) ~= "table" then doc.proxy = {} end
			if type(doc.node) ~= "table" then doc.node = {} end
			if type(doc.ph) ~= "table" then doc.ph = {} end
			if type(doc.pdays) ~= "table" then doc.pdays = {} end
			if type(doc._min) ~= "table" then doc._min = { key = "", k = 0, devs = {} } end
			return doc, false
		end
	end
	local legacy_app = jsonm.load(app_tmp, function() return nil end)
	if type(legacy_app) ~= "table" then legacy_app = jsonm.load(app_path, function() return nil end) end
	local legacy_dev = jsonm.load(dev_tmp, function() return nil end)
	if type(legacy_dev) ~= "table" then legacy_dev = jsonm.load(dev_path, function() return nil end) end
	local migrated = (type(legacy_app) == "table") or (type(legacy_dev) == "table")
	return M.migrate_legacy(legacy_app, legacy_dev, fallback_day), migrated
end

local ZERO_OMIT_FIELDS = { "u", "d", "dd", "du", "pd", "pu", "m", "last" }

local function compact_row(row)
	if type(row) ~= "table" then return end
	for _, k in ipairs(ZERO_OMIT_FIELDS) do
		if row[k] ~= nil and num(row[k]) <= 0 then row[k] = nil end
	end
end

local function compact_day(day)
	if type(day) ~= "table" then return end
	for _, dmap in pairs(type(day.daily) == "table" and day.daily or {}) do
		for _, row in pairs(type(dmap) == "table" and dmap or {}) do compact_row(row) end
	end
	for _, hmap in pairs(type(day.hours) == "table" and day.hours or {}) do
		for _, dmap in pairs(type(hmap) == "table" and hmap or {}) do
			for _, row in pairs(type(dmap) == "table" and dmap or {}) do compact_row(row) end
		end
	end
	for app, v in pairs(type(day.low) == "table" and day.low or {}) do
		if num(v) <= 0 then day.low[app] = nil end
	end
	for _, lm in pairs(type(day.lasts) == "table" and day.lasts or {}) do
		for app, v in pairs(type(lm) == "table" and lm or {}) do
			if num(v) <= 0 then lm[app] = nil end
		end
	end
end

local function normalize_and_compact(doc)
	doc.v = VER
	if type(doc.days) ~= "table" then doc.days = {} end
	if type(doc.proxy) ~= "table" then doc.proxy = {} end
	if type(doc.node) ~= "table" then doc.node = {} end
	if type(doc.ph) ~= "table" then doc.ph = {} end
	if type(doc.pdays) ~= "table" then doc.pdays = {} end
	if type(doc._min) ~= "table" then doc._min = { key = "", k = 0, devs = {} } end
	for _, day in pairs(doc.days) do compact_day(day) end
end

function M.save(paths, doc)
	paths = paths or {}
	normalize_and_compact(doc)
	local ok = jsonm.save(paths.app or "/etc/zora/appstats.json", doc) ~= false
	if ok and paths.app_tmp then jsonm.save(paths.app_tmp, doc) end
	if ok then
		for _, p in ipairs({ paths.dev, paths.dev_tmp }) do if p then os.remove(p) end end
	end
	return ok
end

function M.save_tmp(paths, doc)
	paths = paths or {}
	normalize_and_compact(doc)
	local p = paths.app_tmp or paths.app or "/tmp/zora-appstats.json"
	return jsonm.save(p, doc) ~= false
end

local NON_PROXY_OB = { [""] = true, direct = true, d1rect = true, autodirect = true, block = true, reject = true, dns = true, pass = true }
local function is_non_proxy_ob(ob) return NON_PROXY_OB[trim(ob):lower()] == true end

local function add_host_ledger(map, host, delta, leaf, ob)
	local e = map[host]
	if type(e) ~= "table" or type(e.n) ~= "table" or type(e.g) ~= "table" then e = { b = 0, n = {}, g = {} }; map[host] = e end
	e.b = num(e.b) + delta
	if leaf then e.n[leaf] = num(e.n[leaf]) + delta end
	e.g[ob] = num(e.g[ob]) + delta
end

local function trim_top_b(tbl, cap, keep_n)
	local n = 0; for _ in pairs(tbl) do n = n + 1 end
	if n <= cap then return tbl, false end
	local arr, kept = {}, {}
	for k, v in pairs(tbl) do arr[#arr + 1] = { k = k, b = (type(v) == "table" and num(v.b)) or 0 } end
	table.sort(arr, function(a, b) return a.b > b.b end)
	for i = 1, math.min(keep_n, #arr) do kept[arr[i].k] = tbl[arr[i].k] end
	return kept, true
end

local function step_back_minutes(cur, prev, key, prev_key)
	return (prev > 0 and cur < prev) or (prev == 0 and prev_key ~= "" and key < prev_key)
end

-- entries: { { ip=..., mac=..., app=..., up=..., dn=..., bytes=..., is_proxy=bool, outbound=..., node=..., host=... } }
function M.record_events(doc, now, entries, opts)
	opts = opts or {}
	if type(entries) ~= "table" or #entries == 0 then return 0 end
	doc.days = type(doc.days) == "table" and doc.days or {}
	doc._min = type(doc._min) == "table" and doc._min or { key = "", k = 0, devs = {} }
	if type(doc._min.devs) ~= "table" then doc._min.devs = {} end
	local today = os.date("%Y-%m-%d", now)
	local hh = os.date("%H", now)
	local min_key = os.date("%Y-%m-%d %H:%M", now)
	local cur_min = math.floor(now / 60)
	local prev_min = num(doc._min.k)
	local prev_key = type(doc._min.key) == "string" and doc._min.key or ""
	local stepped_back = step_back_minutes(cur_min, prev_min, min_key, prev_key)
	local collapsed = not stepped_back and (prev_key ~= min_key or (prev_min > 0 and cur_min > prev_min))
	if not stepped_back then
		if collapsed then doc._min = { key = min_key, k = cur_min, devs = {} }
		else doc._min.key, doc._min.k = min_key, cur_min end
	end
	doc.v = VER
	doc.day = today
	doc.updated = now
	local existing = doc.days[today]
	local hourly_mode = true
	if type(existing) == "table" then
		local has_h, has_d = false, false
		for _ in pairs(existing.hours or {}) do has_h = true; break end
		for _ in pairs(existing.daily or {}) do has_d = true; break end
		hourly_mode = has_h or not has_d
	end
	local day = ensure_day(doc, today)
	local ip2mac = opts.ip_to_mac or {}
	local active_min = num(opts.active_min_bytes or 6144)
	local recorded = 0
	for _, e in ipairs(entries) do
		local ip = trim(type(e.ip) == "string" and e.ip or (type(e.dev_ip) == "string" and e.dev_ip or ""))
		local up, dn = num(e.up or e.u), num(e.dn or e.d)
		local bytes = num(e.bytes)
		if bytes == 0 then bytes = up + dn end
		local app = trim(type(e.app) == "string" and e.app or "")
		if app == "" then app = "未识别" end
		if ip ~= "" and bytes > 0 then
			local mac = norm_mac(e.mac) or norm_mac(ip2mac[ip])
			local dev_key = mac or ip
			if dev_key ~= ip and type(day.devs[ip]) == "table" then merge_device_key(day, ip, dev_key) end
			local dev = day.devs[dev_key] or {}; day.devs[dev_key] = dev
			dev.ip = ip
			if mac then dev.mac = mac end
			local lasts = day.lasts[dev_key] or {}; day.lasts[dev_key] = lasts
			if now > num(lasts[app]) then lasts[app] = now end
			local is_proxy = e.is_proxy == true or (type(e.mode) == "string" and e.mode:lower() == "proxy")
			local row
			if hourly_mode then
				local hmap = day.hours[hh] or {}; day.hours[hh] = hmap
				local apps = hmap[dev_key] or {}; hmap[dev_key] = apps
				row = apps[app] or empty_row(); apps[app] = row
			else
				local apps = day.daily[dev_key] or {}; day.daily[dev_key] = apps
				row = apps[app] or empty_row(); apps[app] = row
			end
			row.b = num(row.b) + bytes
			row.u = num(row.u) + up
			row.d = num(row.d) + dn
			if e.low == true then day.low[app] = num(day.low[app]) + bytes end
			if is_proxy then
				row.pd = num(row.pd) + dn
				row.pu = num(row.pu) + up
				local ob = trim(type(e.outbound) == "string" and e.outbound or "")
				if ob ~= "" and not is_non_proxy_ob(ob) then
					doc.proxy = type(doc.proxy) == "table" and doc.proxy or {}
					doc.proxy[ob] = num(doc.proxy[ob]) + bytes
					local leaf = trim(type(e.node) == "string" and e.node or (type(e.leaf) == "string" and e.leaf or ""))
					if leaf == "" or is_non_proxy_ob(leaf) then leaf = nil end
					if leaf then
						doc.node = type(doc.node) == "table" and doc.node or {}
						doc.node[leaf] = num(doc.node[leaf]) + bytes
					end
					local host = trim(type(e.host) == "string" and e.host or (type(e.domain) == "string" and e.domain or ""))
					if host ~= "" then
						doc.ph = type(doc.ph) == "table" and doc.ph or {}
						add_host_ledger(doc.ph, host, bytes, leaf, ob)
					end
					doc.pdays = type(doc.pdays) == "table" and doc.pdays or {}
					local pd = doc.pdays[today]
					if type(pd) ~= "table" then pd = { g = {}, n = {}, h = {} }; doc.pdays[today] = pd end
					pd.g = type(pd.g) == "table" and pd.g or {}
					pd.n = type(pd.n) == "table" and pd.n or {}
					pd.h = type(pd.h) == "table" and pd.h or {}
					pd.g[ob] = num(pd.g[ob]) + bytes
					if leaf then pd.n[leaf] = num(pd.n[leaf]) + bytes end
					if host ~= "" then add_host_ledger(pd.h, host, bytes, leaf, ob) end
				end
			else
				row.dd = num(row.dd) + dn
				row.du = num(row.du) + up
			end
			if not stepped_back then
				local mdev = doc._min.devs[dev_key] or {}; doc._min.devs[dev_key] = mdev
				local mrow = mdev[app] or { b = 0, counted = false }; mdev[app] = mrow
				mrow.b = num(mrow.b) + bytes
				if mrow.b >= active_min and mrow.counted ~= true then
					mrow.counted = true
					row.m = num(row.m) + 1
					if hourly_mode and row.m > 60 then row.m = 60 end
					if (not hourly_mode) and row.m > 1440 then row.m = 1440 end
				end
			end
			recorded = recorded + 1
		end
	end
	return recorded
end

function M.apply_retention(doc, today, app_days, ledger_days, hourly_days)
	app_days = math.max(1, tonumber(app_days) or 7)
	ledger_days = math.max(1, tonumber(ledger_days) or 35)
	hourly_days = math.max(1, math.min(HOURLY_MAX, tonumber(hourly_days) or math.min(app_days, HOURLY_MAX)))
	local changed = false
	if type(doc.days) == "table" then
		local cutoff = shift_day(today, hourly_days - 1)
		local keys = {}
		for dk in pairs(doc.days) do keys[#keys + 1] = dk end
		table.sort(keys)
		for _, dk in ipairs(keys) do
			local day = doc.days[dk]
			if type(day) == "table" and dk < cutoff and day_is_hourly(day) then
				if fold_day_hours(day) then changed = true end
			end
		end
		if #keys > app_days then
			for i = 1, #keys - app_days do doc.days[keys[i]] = nil; changed = true end
		end
	end
	if type(doc.ph) == "table" then
		local nt, ch = trim_top_b(doc.ph, 2000, 1500)
		if ch then doc.ph = nt; changed = true end
	end
	if type(doc.pdays) == "table" then
		local cur_pd = doc.pdays[today]
		if type(cur_pd) == "table" and type(cur_pd.h) == "table" then
			local nt, ch = trim_top_b(cur_pd.h, 400, 300)
			if ch then cur_pd.h = nt; changed = true end
		end
		local pkeys = {}
		for dk in pairs(doc.pdays) do pkeys[#pkeys + 1] = dk end
		if #pkeys > ledger_days then
			table.sort(pkeys)
			for i = 1, #pkeys - ledger_days do doc.pdays[pkeys[i]] = nil; changed = true end
		end
	end
	return changed
end

function M.rename_app(doc, old, new)
	if type(doc.days) ~= "table" or old == "" or new == "" or old == new then return false end
	local changed = false
	local function rename_map(map, maxm)
		if type(map) ~= "table" then return end
		for _, apps in pairs(map) do
			if type(apps) == "table" and type(apps[old]) == "table" then
				if type(apps[new]) ~= "table" then apps[new] = apps[old]
				else row_add(apps[new], apps[old]) end
				apps[old] = nil; changed = true
				if maxm and type(apps[new]) == "table" and num(apps[new].m) > maxm then apps[new].m = maxm end
			end
		end
	end
	for _, day in pairs(doc.days) do
		if type(day) == "table" then
			if type(day.daily) == "table" then rename_map(day.daily, 1440) end
			for _, hmap in pairs(type(day.hours) == "table" and day.hours or {}) do
				if type(hmap) == "table" then rename_map(hmap, 60) end
			end
			if type(day.low) == "table" and day.low[old] ~= nil then
				day.low[new] = num(day.low[new]) + num(day.low[old]); day.low[old] = nil; changed = true
			end
			for _, lm in pairs(type(day.lasts) == "table" and day.lasts or {}) do
				if type(lm) == "table" and lm[old] ~= nil then
					if num(lm[old]) > num(lm[new]) then lm[new] = lm[old] end
					lm[old] = nil; changed = true
				end
			end
		end
	end
	return changed
end

function M.delete_app(doc, name)
	if type(doc.days) ~= "table" or name == nil or name == "" then return false end
	local changed = false
	local function del_map(apps)
		if type(apps) == "table" and apps[name] ~= nil then apps[name] = nil; changed = true end
	end
	for _, day in pairs(doc.days) do
		if type(day) == "table" then
			if type(day.low) == "table" and day.low[name] ~= nil then day.low[name] = nil; changed = true end
			for _, apps in pairs(type(day.daily) == "table" and day.daily or {}) do del_map(apps) end
			for _, hmap in pairs(type(day.hours) == "table" and day.hours or {}) do
				for _, apps in pairs(type(hmap) == "table" and hmap or {}) do del_map(apps) end
			end
			for _, lm in pairs(type(day.lasts) == "table" and day.lasts or {}) do
				if type(lm) == "table" and lm[name] ~= nil then lm[name] = nil; changed = true end
			end
		end
	end
	return changed
end

function M.clear_app_data(doc)
	local changed = type(doc.days) == "table" and next(doc.days) ~= nil
	doc.days = {}
	if type(doc._min) == "table" then doc._min.devs = {} end
	return changed
end

function M.day_is_hourly(day) return day_is_hourly(day) end

-- Compatibility view for the existing devapps inspector/reclassify code.
function M.to_compat_days(doc)
	local days, hourly = {}, {}
	for dk, day in pairs(type(doc.days) == "table" and doc.days or {}) do
		if strict_day(dk) and type(day) == "table" then
			local dm = {}
			local is_h = day_is_hourly(day)
			local ids = type(day.devs) == "table" and day.devs or {}
			local keys = {}
			for k in pairs(ids) do keys[k] = true end
			for k in pairs(type(day.daily) == "table" and day.daily or {}) do keys[k] = true end
			for _, hmap in pairs(type(day.hours) == "table" and day.hours or {}) do
				for k in pairs(type(hmap) == "table" and hmap or {}) do keys[k] = true end
			end
			for k in pairs(keys) do
				local id = ids[k] or {}
				local apps_map = {}
				if is_h then
					local lasts = (type(day.lasts) == "table" and day.lasts[k]) or {}
					for _, hmap in pairs(day.hours) do
						local am = type(hmap) == "table" and hmap[k] or nil
						if type(am) == "table" then
							for app, row in pairs(am) do
								add_row_map(apps_map, app, row)
								apps_map[app].last = num(lasts[app])
							end
						end
					end
				else
					local am = (type(day.daily) == "table" and day.daily[k]) or nil
					local lasts = (type(day.lasts) == "table" and day.lasts[k]) or {}
					if type(am) == "table" then
						for app, row in pairs(am) do
							apps_map[app] = row_set(nil, row)
							apps_map[app].last = num(lasts[app])
						end
					end
				end
				local hours_map = {}
				if is_h then
					for hh, hmap in pairs(day.hours) do
						if type(hmap) == "table" and type(hmap[k]) == "table" then
							local hm = {}
							for app, row in pairs(hmap[k]) do hm[app] = row_set(nil, row) end
							hours_map[hh] = hm
						end
					end
				end
				if next(apps_map) ~= nil or next(hours_map) ~= nil then
					dm[k] = { ip = id.ip or "", mac = id.mac or "", apps = apps_map, hours = hours_map }
				end
			end
			days[dk] = dm
			if is_h then hourly[dk] = true end
		end
	end
	return { last_ckpt = num(doc.updated), days = days, _min = doc._min or { key = "", devs = {} }, _hourly_days = hourly }
end

function M.replace_days_from_compat(doc, compat_days, hourly_flags)
	local days = {}
	for dk, dm in pairs(type(compat_days) == "table" and compat_days or {}) do
		if strict_day(dk) and type(dm) == "table" then
			local is_h = type(hourly_flags) == "table" and hourly_flags[dk] == true
			local day = { devs = {}, hours = {}, daily = {}, lasts = {}, low = (type(doc.days[dk]) == "table" and doc.days[dk].low) or {} }
			for k, rec in pairs(dm) do
				if type(rec) == "table" then
					day.devs[k] = { ip = rec.ip or "", mac = rec.mac or "" }
					local lasts = {}
					for app, row in pairs(type(rec.apps) == "table" and rec.apps or {}) do
						if type(row) == "table" then
							local ts = num(row.last)
							if ts > 0 then lasts[app] = ts end
						end
					end
					if next(lasts) ~= nil then day.lasts[k] = lasts end
					if is_h then
						for hh, hmap in pairs(type(rec.hours) == "table" and rec.hours or {}) do
							if type(hmap) == "table" then
								local he = day.hours[hh] or {}; day.hours[hh] = he
								local dst = he[k] or {}; he[k] = dst
								for app, row in pairs(hmap) do
									if type(row) == "table" then dst[app] = row_set(nil, row) end
								end
							end
						end
					else
						local dst = day.daily[k] or {}; day.daily[k] = dst
						for app, row in pairs(type(rec.apps) == "table" and rec.apps or {}) do
							if type(row) == "table" then dst[app] = row_set(nil, row) end
						end
					end
				end
			end
			days[dk] = day
		end
	end
	doc.days = days
end

-- Build the exact `appstats` RPC payload from the unified ledger.
function M.query_appstats(doc, range_raw, start_raw, end_raw, now, ctx)
	ctx = ctx or {}
	now = tonumber(now) or os.time()
	local today = os.date("%Y-%m-%d", now)
	local yday = os.date("%Y-%m-%d", now - 86400)
	local sb, eb = parse_bound(start_raw), parse_bound(end_raw)
	local has_bad = (trim(start_raw or "") ~= "" and not sb) or (trim(end_raw or "") ~= "" and not eb)
	local custom = nil
	if not has_bad then
		if sb and eb then
			if sb.day > eb.day then sb, eb = eb, sb
			elseif sb.day == eb.day and (sb.hour or 0) > (eb.hour or 23) then
				local sh, eh = sb.hour or 0, eb.hour or 23
				sb.hour, eb.hour = eh, sh
			end
			custom = { start_day = sb.day, end_day = eb.day, start_hour = sb.hour or 0, end_hour = eb.hour or 23, requested_hour = (sb.hour ~= nil or eb.hour ~= nil) }
		elseif sb then
			custom = { start_day = sb.day, end_day = sb.day, start_hour = sb.hour or 0, end_hour = 23, requested_hour = (sb.hour ~= nil) }
		elseif eb then
			custom = { start_day = eb.day, end_day = eb.day, start_hour = 0, end_hour = eb.hour or 23, requested_hour = (eb.hour ~= nil) }
		end
	end
	local range = custom and "custom" or ((range_raw == "yesterday" and "yesterday") or ((range_raw == "week" or range_raw == "7d") and "week") or "today")
	local app_days = 7
	if ctx.load_storage_policy then
		local pol = ctx.load_storage_policy()
		app_days = tonumber(pol and pol.app_days) or 7
	elseif jsonm.load_storage_policy and ctx.state_dir then
		app_days = tonumber((jsonm.load_storage_policy(ctx.state_dir) or {}).app_days) or 7
	end
	local hourly_days = math.max(1, math.min(HOURLY_MAX, app_days))
	local hourly_cutoff = shift_day(today, hourly_days - 1)
	local eff
	if range == "yesterday" then eff = { start_day = yday, end_day = yday, start_hour = 0, end_hour = 23, requested_hour = false }
	elseif range == "week" then eff = { start_day = shift_day(today, 6), end_day = today, start_hour = 0, end_hour = 23, requested_hour = false }
	elseif range == "custom" then eff = custom or { start_day = today, end_day = today, start_hour = 0, end_hour = 23, requested_hour = false }
	else eff = { start_day = today, end_day = today, start_hour = 0, end_hour = 23, requested_hour = false } end

	local has_daily_only = false
	for dk, day in pairs(type(doc.days) == "table" and doc.days or {}) do
		if dk >= eff.start_day and dk <= eff.end_day and (not day_is_hourly(day)) and next(device_rows(day)) ~= nil then
			has_daily_only = true; break
		end
	end
	local missing_old = eff.requested_hour and (((eff.start_day < hourly_cutoff) and not doc.days[eff.start_day]) or ((eff.end_day < hourly_cutoff) and not doc.days[eff.end_day]))
	local hourly_available = (not has_daily_only) and not missing_old
	local fallback_daily = eff.requested_hour and not hourly_available
	local apply_hour = eff.requested_hour and hourly_available

	local agg_dev, identity = {}, {}
	local agg_low = {}
	for dk, day in pairs(type(doc.days) == "table" and doc.days or {}) do
		if dk >= eff.start_day and dk <= eff.end_day and type(day) == "table" then
			local sh = (dk == eff.start_day) and eff.start_hour or 0
			local eh = (dk == eff.end_day) and eff.end_hour or 23
			local rows
			if day_is_hourly(day) and apply_hour then
				rows = {}
				for hh, hmap in pairs(day.hours) do
					local hn = tonumber(hh)
					if hn and hn >= sh and hn <= eh and type(hmap) == "table" then
						for devk, amap in pairs(hmap) do
							if type(amap) == "table" then
								local dst = rows[devk] or {}; rows[devk] = dst
								for app, row in pairs(amap) do if type(row) == "table" then add_row_map(dst, app, row) end end
							end
						end
					end
				end
			else
				rows = device_rows(day)
			end
			for devk, amap in pairs(rows) do
				local dst = agg_dev[devk] or {}; agg_dev[devk] = dst
				for app, row in pairs(amap) do add_row_map(dst, app, row) end
				local id = type(day.devs) == "table" and day.devs[devk] or nil
				if type(id) == "table" then
					local slot = identity[devk] or {}; identity[devk] = slot
					if (slot.ip or "") == "" and (id.ip or "") ~= "" then slot.ip = id.ip end
					if (slot.mac or "") == "" and (id.mac or "") ~= "" then slot.mac = id.mac end
				end
			end
			if type(day.low) == "table" then
				for app, v in pairs(day.low) do if num(v) > 0 then agg_low[app] = num(agg_low[app]) + num(v) end end
			end
		end
	end
	local agg_apps = {}
	for _, amap in pairs(agg_dev) do
		for app, row in pairs(amap) do add_row_map(agg_apps, app, row) end
	end

	local dev_names, dev_by_ip, dev_by_mac, ip2mac, mac2ip = {}, {}, {}, {}, {}
	local custom_names = {}
	local function add_dev(d)
		if type(d) ~= "table" then return end
		local ip = trim(type(d.ip) == "string" and d.ip or "")
		local mac = norm_mac(d.mac)
		if mac then dev_by_mac[mac] = d end
		if ip ~= "" then dev_by_ip[ip] = d end
		if ip ~= "" and mac then ip2mac[ip], mac2ip[mac] = mac, ip end
	end
	if ctx.collect_devices_lite then
		for _, d in ipairs(ctx.collect_devices_lite() or {}) do add_dev(d) end
	end
	if ctx.load_names then
		for k, v in pairs(ctx.load_names() or {}) do
			local nm = norm_mac(k)
			if nm and type(v) == "string" and v ~= "" then custom_names[nm] = v end
		end
	end
	if ctx.ip_to_mac then
		for ip, mv in pairs(ctx.ip_to_mac() or {}) do
			local nm = norm_mac(mv)
			if type(ip) == "string" and ip ~= "" and nm then
				ip2mac[ip] = ip2mac[ip] or nm
				if not mac2ip[nm] then mac2ip[nm] = ip end
			end
		end
	end
	if ctx.known_file then
		local known = ctx.load_json_map and ctx.load_json_map(ctx.known_file, function() return {} end) or jsonm.load(ctx.known_file, function() return {} end)
		for mk, e in pairs(type(known) == "table" and known or {}) do
			local nm = norm_mac(mk)
			if nm and type(e) == "table" and type(e.last_ip) == "string" and e.last_ip ~= "" then
				ip2mac[e.last_ip] = ip2mac[e.last_ip] or nm
				if not mac2ip[nm] then mac2ip[nm] = e.last_ip end
			end
		end
	end

	local apps_out = {}
	for name, row in pairs(agg_apps) do
		if row.b + row.u + row.d + row.dd + row.du + row.pd + row.pu > 0 then
			apps_out[#apps_out + 1] = {
				name = name, bytes = row.b, up_bytes = row.u, dn_bytes = row.d,
				dd_bytes = row.dd, du_bytes = row.du, pd_bytes = row.pd, pu_bytes = row.pu,
				low = agg_low[name] or 0,
			}
		end
	end
	table.sort(apps_out, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a.name < b.name end)

	local devs_out, per_app = {}, {}
	for devk, amap in pairs(agg_dev) do
		local id = identity[devk] or {}
		local ip = trim(id.ip or "")
		local key_mac = norm_mac(id.mac)
		if ip == "" and not tostring(devk):find(":", 1, true) then ip = devk end
		if not key_mac and tostring(devk):find(":", 1, true) then key_mac = norm_mac(devk) end
		if ip == "" and key_mac and mac2ip[key_mac] then ip = mac2ip[key_mac] end
		local mac, d
		if key_mac then
			-- Ledger key carries an authoritative MAC: prefer dev_by_mac and never
			-- overwrite it with another device currently holding `ip` after DHCP reuse.
			mac = key_mac
			d = dev_by_mac[mac] or nil
		else
			d = (ip ~= "" and dev_by_ip[ip]) or nil
			mac = (d and norm_mac(d.mac)) or (ip ~= "" and ip2mac[ip]) or nil
			if not d and mac then d = dev_by_mac[mac] end
		end
		local custom = mac and custom_names[mac] or nil
		local host = d and type(d.host) == "string" and d.host ~= "" and d.host or nil
		local vendor = d and type(d.vendor) == "string" and d.vendor ~= "" and d.vendor or nil
		local ing = ((not d) and ctx.match_ingress) and ctx.match_ingress(ip) or nil
		local ing_name = type(ing) == "table" and type(ing.name) == "string" and ing.name ~= "" and ing.name or nil
		local dname = custom or host or vendor or ing_name or mac or nil
		local inner = {}
		local row = {
			ip = ip, bytes = 0, up_bytes = 0, dn_bytes = 0, dd_bytes = 0, du_bytes = 0, pd_bytes = 0, pu_bytes = 0,
			apps = inner, mac = mac, name = dname, vendor = vendor,
			ingress = type(ing) == "table" and (ing.ingress or "") or "", ingress_tag = type(ing) == "table" and (ing.tag or "") or "",
		}
		for app, r in pairs(amap) do
			if r.b + r.u + r.d + r.dd + r.du + r.pd + r.pu > 0 then
				row.bytes = row.bytes + r.b; row.up_bytes = row.up_bytes + r.u; row.dn_bytes = row.dn_bytes + r.d
				row.dd_bytes = row.dd_bytes + r.dd; row.du_bytes = row.du_bytes + r.du
				row.pd_bytes = row.pd_bytes + r.pd; row.pu_bytes = row.pu_bytes + r.pu
				inner[#inner + 1] = { name = app, bytes = r.b, up_bytes = r.u, dn_bytes = r.d, dd_bytes = r.dd, du_bytes = r.du, pd_bytes = r.pd, pu_bytes = r.pu }
				per_app[app] = per_app[app] or {}
				per_app[app][#per_app[app] + 1] = { ip = ip, bytes = r.b, up_bytes = r.u, dn_bytes = r.d, dd_bytes = r.dd, du_bytes = r.du, pd_bytes = r.pd, pu_bytes = r.pu, name = dname, mac = mac, ingress = row.ingress, ingress_tag = row.ingress_tag }
			end
		end
		if #inner > 0 then
			table.sort(inner, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a.name < b.name end)
			devs_out[#devs_out + 1] = row
		end
	end
	table.sort(devs_out, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return tostring(a.ip or "") < tostring(b.ip or "") end)
	for _, list in pairs(per_app) do table.sort(list, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return tostring(a.ip or "") < tostring(b.ip or "") end) end

	local function ranked(m, key)
		local out, tot = {}, 0
		for k, v in pairs(type(m) == "table" and m or {}) do if num(v) > 0 then out[#out + 1] = { [key] = k, bytes = num(v) }; tot = tot + num(v) end end
		table.sort(out, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a[key] < b[key] end)
		return out, tot
	end
	local proxy_list, proxy_total = ranked(doc.proxy, "group")
	local nodes_list = ranked(doc.node, "node")
	local hlist = {}
	for host, e in pairs(type(doc.ph) == "table" and doc.ph or {}) do
		if type(e) == "table" then
			local nl, gl = ranked(e.n, "node"), ranked(e.g, "group")
			hlist[#hlist + 1] = { host = host, bytes = num(e.b), nodes = nl, groups = gl, node = nl[1] and nl[1].node, group = gl[1] and gl[1].group }
		end
	end
	table.sort(hlist, function(a, b) if a.bytes ~= b.bytes then return a.bytes > b.bytes end; return a.host < b.host end)
	while #hlist > 1000 do table.remove(hlist) end

	local avail_set, avail = {}, {}
	for dk in pairs(type(doc.days) == "table" and doc.days or {}) do if strict_day(dk) then avail_set[dk] = true end end
	avail_set[today] = true
	for dk in pairs(avail_set) do avail[#avail + 1] = dk end
	table.sort(avail)

	local function fmt_bound(day, hour, with_hour)
		if with_hour then return day .. " " .. string.format("%02d", hour) end
		return day
	end
	local total_b, total_u, total_d = 0, 0, 0
	for _, r in pairs(agg_apps) do total_b = total_b + num(r.b); total_u = total_u + num(r.u); total_d = total_d + num(r.d) end
	local out = {
		success = true, running = true, day = today, range = range,
		avail_days = avail, apps = apps_out, dev = devs_out, per_app = per_app,
		proxy = proxy_list, proxy_total = proxy_total, nodes = nodes_list, hosts = hlist,
		total_bytes = total_b, total_up_bytes = total_u, total_dn_bytes = total_d,
		hourly_available = hourly_available, granularity = apply_hour and "hour" or "day",
		fallback_daily_only = fallback_daily, hourly_days = hourly_days,
		requested_start = fmt_bound(eff.start_day, eff.start_hour, eff.requested_hour),
		requested_end = fmt_bound(eff.end_day, eff.end_hour, eff.requested_hour),
	}
	if range == "custom" then
		out.start = out.requested_start
		out["end"] = out.requested_end
	end
	-- Remove accidental temp sort call if present (kept Lua parser-friendly).
	for k, v in pairs(out) do if v == nil then out[k] = nil end end
	return out
end

return M
