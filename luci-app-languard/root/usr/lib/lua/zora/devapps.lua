-- zora/devapps.lua — Per-device Screen-Time app usage & dual-plane honk block renderer
-- Hot updates go to /tmp/zora-devapps.json (tmpfs); /etc/zora/devapps.json is
-- checkpointed atomically at most once every 900s to prevent flash wear.

local netm = require "zora.net"
local ok_jm, jsonm = pcall(require, "zora.json")
if not ok_jm then jsonm = nil end
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local M, D, S = {}, {}, {
	doc_mem = nil, doc_disk_key = nil, doc_dirty = false, doc_save_ts = 0,
	dests_mem = nil, dests_disk_key = nil, dests_dirty = false, dests_save_ts = 0,
	TMP_FLUSH_INTERVAL = 30,
}
S.fs = (pcall(require, "nixio.fs") and require("nixio.fs")) or nil
local MIN_ACTIVE_BYTES, CKPT_INTERVAL, KEEP_DAYS = 6144, 900, 7
local ACTIVE_NOW_SEC, MAX_HOSTS_LINE = 90, 50
local MAX_DESTS_PER_APP, KEEP_TOP_DESTS, DEST_RECENT_SEC = 24, 20, 300
local MAX_DEST_IPS, MAX_DEST_DEVS, MAX_GLOBAL_DESTS = 6, 80, 60
local DEST_ACTIVE_SEC, MAX_META_LIST = 30, 30

function S.is_daemon()
	return rawget(_G, "ZORA_DAEMON") == true
end

function S.clear_caches()
	S.doc_mem = nil
	S.doc_disk_key = nil
	S.doc_dirty = false
	S.doc_save_ts = 0
	S.dests_mem = nil
	S.dests_disk_key = nil
	S.dests_dirty = false
	S.dests_save_ts = 0
end

function S.file_stat_key(path)
	if not S.fs or type(S.fs.stat) ~= "function" then return nil end
	local st = S.fs.stat(path)
	if not st then return nil end
	return tostring(tonumber(st.mtime) or 0) .. ":" .. tostring(tonumber(st.size) or 0) .. ":" .. tostring(tonumber(st.ino) or 0)
end

function M.setup(deps)
	D = deps or {}
	S.geo_short = (type(D.geo_short) == "function") and D.geo_short or nil
	S.clear_caches()
end

local function jm() return D.jsonm or jsonm or require "zora.json" end
local function now_ts() if D.now_fn then return D.now_fn() end return os.time() end
local trim = util and util.trim or function(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end
local function tmp_path() return D.DEVAPPS_TMP or "/tmp/zora-devapps.json" end
local function dests_path() return D.DESTS_TMP or D.DEVAPPS_DESTS_TMP or "/tmp/zora-app-dests.json" end
local function ckpt_path() return D.DEVAPPS_FILE or "/etc/zora/devapps.json" end
local function appstat_path() return D.APPSTAT_FILE or "/etc/zora/appstats.json" end
local function known_path() return D.KNOWN_FILE or "/etc/zora/known_devices.json" end

function S.is_public_ip(raw)
	if type(raw) ~= "string" then return nil end
	local s = trim(raw):gsub("^%[", ""):gsub("%]$", ""):gsub("%%.*$", "")
	if s == "" then return nil end
	if s:find(":", 1, true) then
		local sl = s:lower()
		local mapped = sl:match("^::ffff:(%d+%.%d+%.%d+%.%d+)$")
		if mapped then return S.is_public_ip(mapped) end
		if sl == "::" or sl == "::1" or not sl:match("^[0-9a-f:]+$") or sl:find(":::", 1, true) then return nil end
		if not sl:find("::", 1, true) then
			local _, colons = sl:gsub(":", "")
			if colons ~= 7 then return nil end
		end
		local first = sl:match("^([0-9a-f]+):")
		if not first or #first > 4 then return nil end
		local h = tonumber(first, 16)
		if not h or h == 0 or (h >= 0xfe80 and h <= 0xfebf) or (h >= 0xfc00 and h <= 0xfdff) or h >= 0xff00 then return nil end
		return s
	end
	local a, b, c, d = s:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return nil end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return nil end
	if a == 10 or a == 127 or a == 0 or a >= 224 or (a == 192 and b == 168)
		or (a == 172 and b >= 16 and b <= 31) or (a == 100 and b >= 64 and b <= 127) or (a == 169 and b == 254) then
		return nil
	end
	return s
end

function S.doc_disk_key_now()
	if not S.fs or type(S.fs.stat) ~= "function" then return nil end
	local tk = S.file_stat_key(tmp_path())
	if tk then return "t:" .. tk end
	local fk = S.file_stat_key(ckpt_path())
	if fk then return "f:" .. fk end
	return "none"
end

function S.dests_disk_key_now()
	if not S.fs or type(S.fs.stat) ~= "function" then return nil end
	local dk = S.file_stat_key(dests_path())
	return dk and ("d:" .. dk) or "none"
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
	local function add_day(v)
		local d = tonumber(v)
		if not d or math.floor(d) ~= d or d < 1 or d > 7 then return false end
		if not seen[d] then seen[d] = true; days[#days + 1] = d end
		return true
	end
	if type(raw) == "string" then
		local s = trim(raw)
		if s == "" then return nil, "invalid schedule days" end
		for tok in (s .. ","):gmatch("([^,]*),") do
			local ts = trim(tok)
			if not ts:match("^%d+$") or not add_day(ts) then return nil, "invalid schedule days" end
		end
	elseif type(raw) == "table" then
		local count = 0
		for k, v in pairs(raw) do
			if type(k) ~= "number" or k < 1 or math.floor(k) ~= k or not add_day(v) then
				return nil, "invalid schedule days"
			end
			count = count + 1
		end
		if count == 0 then return nil, "invalid schedule days" end
	else
		return nil, "invalid schedule days"
	end
	if #days == 0 then return nil, "invalid schedule days" end
	table.sort(days)
	return days
end

function M.normalize_schedule(spec)
	if spec == nil then return nil end
	local start_raw, stop_raw, days_raw, has_days = nil, nil, nil, false
	if type(spec) == "string" then
		local s = trim(spec)
		if s == "" or s:lower() == "always" then return nil end
		local win = s
		if s:find("@", 1, true) then
			local w, d = s:match("^([^@]*)@(.*)$")
			win, days_raw, has_days = trim(w), d, true
		end
		start_raw, stop_raw = win:match("^([^%-]+)%-([^%-]+)$")
		if not start_raw or not stop_raw then return nil, "invalid schedule format (expected HH:MM-HH:MM)" end
	elseif type(spec) == "table" then
		start_raw, stop_raw = spec.start, spec.stop or spec["end"]
		if spec.days ~= nil then days_raw, has_days = spec.days, true end
	else
		return nil, "invalid schedule"
	end
	local start_min, start_fmt = parse_hm(start_raw)
	local stop_min, stop_fmt = parse_hm(stop_raw)
	if not start_min or not stop_min then return nil, "invalid schedule time (expected HH:MM, 00:00-23:59)" end
	if start_min == stop_min then return nil, "schedule start and stop must differ" end
	local days = { 1, 2, 3, 4, 5, 6, 7 }
	if has_days then
		local derr
		days, derr = norm_days_list(days_raw)
		if not days then return nil, derr end
	end
	return { start = start_fmt, stop = stop_fmt, days = days }
end

function M.format_schedule(sched)
	local norm = sched and M.normalize_schedule(sched) or nil
	if not norm then return "" end
	local dstrs = {}
	for i = 1, #norm.days do dstrs[i] = tostring(norm.days[i]) end
	return norm.start .. "-" .. norm.stop .. "@" .. table.concat(dstrs, ",")
end

function M.is_schedule_active(sched, now)
	local norm = sched and M.normalize_schedule(sched) or nil
	if not norm then return true end
	local start_min, stop_min = parse_hm(norm.start), parse_hm(norm.stop)
	if not start_min or not stop_min or start_min == stop_min then return true end
	local t = os.date("*t", tonumber(now) or now_ts())
	local iso_wday = (t.wday == 1) and 7 or (t.wday - 1)
	local prev_wday = (iso_wday == 1) and 7 or (iso_wday - 1)
	local cur_min = t.hour * 60 + t.min
	local dset = {}
	for _, d in ipairs(norm.days) do dset[d] = true end
	if start_min < stop_min then
		return (dset[iso_wday] == true) and cur_min >= start_min and cur_min < stop_min
	end
	return ((dset[iso_wday] == true) and cur_min >= start_min) or ((dset[prev_wday] == true) and cur_min < stop_min)
end

function M.schedule_signature(rules, now)
	local list = (type(rules) == "table" and type(rules.rules) == "table") and rules.rules or rules
	if type(list) ~= "table" then return "" end
	local ts, parts = tonumber(now) or now_ts(), {}
	for _, r in ipairs(list) do
		if type(r) == "table" and r.action == "block" and r.schedule ~= nil then
			local norm = M.normalize_schedule(r.schedule)
			if norm then
				local rid = tostring(r.id or ((r.ip or "") .. "|" .. (r.app or "")))
				parts[#parts + 1] = rid .. ":" .. (M.is_schedule_active(norm, ts) and "1" or "0")
			end
		end
	end
	table.sort(parts)
	return table.concat(parts, ",")
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") or m == "00:00:00:00:00:00" then return nil end
	return m
end

local function load_doc()
	if S.is_daemon() then
		local cur_key = S.doc_disk_key_now()
		if cur_key ~= nil and S.doc_mem and S.doc_disk_key == cur_key then
			return S.doc_mem
		end
		local j = jm()
		local doc = j.load(tmp_path(), function() return nil end)
		if type(doc) ~= "table" or type(doc.days) ~= "table" then doc = j.load(ckpt_path(), function() return nil end) end
		if type(doc) ~= "table" or type(doc.days) ~= "table" then doc = { last_ckpt = 0, days = {}, _min = { key = "", devs = {} } } end
		if type(doc._min) ~= "table" then doc._min = { key = "", devs = {} } end
		if type(doc._min.devs) ~= "table" then doc._min.devs = {} end
		S.doc_mem = doc
		S.doc_disk_key = cur_key
		S.doc_dirty = false
		return doc
	end
	S.doc_mem = nil
	S.doc_disk_key = nil
	S.doc_dirty = false
	local j = jm()
	local doc = j.load(tmp_path(), function() return nil end)
	if type(doc) ~= "table" or type(doc.days) ~= "table" then doc = j.load(ckpt_path(), function() return nil end) end
	if type(doc) ~= "table" or type(doc.days) ~= "table" then doc = { last_ckpt = 0, days = {}, _min = { key = "", devs = {} } } end
	if type(doc._min) ~= "table" then doc._min = { key = "", devs = {} } end
	if type(doc._min.devs) ~= "table" then doc._min.devs = {} end
	return doc
end

local function save_doc(doc, flush_ckpt, now, force_tmp)
	if S.is_daemon() then
		local ts = tonumber(now) or now_ts()
		S.doc_mem = doc
		S.doc_dirty = true
		local need_tmp = force_tmp or flush_ckpt or S.doc_save_ts == 0
			or (ts - S.doc_save_ts) >= S.TMP_FLUSH_INTERVAL or ts < S.doc_save_ts
		if need_tmp then
			local j = jm()
			if flush_ckpt then j.save(ckpt_path(), doc) end
			if j.save(tmp_path(), doc) ~= false then
				S.doc_disk_key = S.doc_disk_key_now()
				S.doc_save_ts = ts
				S.doc_dirty = false
			end
		end
		return
	end
	local j = jm()
	if flush_ckpt then j.save(ckpt_path(), doc) end
	j.save(tmp_path(), doc)
end

function S.load_dests()
	if S.is_daemon() then
		local cur_key = S.dests_disk_key_now()
		if cur_key ~= nil and S.dests_mem and S.dests_disk_key == cur_key then
			return S.dests_mem
		end
		local ddoc = jm().load(dests_path(), function() return nil end)
		if type(ddoc) == "table" then
			S.dests_mem = ddoc
			S.dests_disk_key = cur_key
			S.dests_dirty = false
			return ddoc
		end
		S.dests_mem = nil
		S.dests_disk_key = cur_key
		S.dests_dirty = false
		return nil
	end
	S.dests_mem = nil
	S.dests_disk_key = nil
	S.dests_dirty = false
	return jm().load(dests_path(), function() return nil end)
end

function S.save_dests(ddoc, now, force_tmp)
	if S.is_daemon() then
		local ts = tonumber(now) or now_ts()
		S.dests_mem = ddoc
		S.dests_dirty = true
		local need_tmp = force_tmp or S.dests_save_ts == 0
			or (ts - S.dests_save_ts) >= S.TMP_FLUSH_INTERVAL or ts < S.dests_save_ts
		if need_tmp then
			if jm().save(dests_path(), ddoc) ~= false then
				S.dests_disk_key = S.dests_disk_key_now()
				S.dests_save_ts = ts
				S.dests_dirty = false
			end
		end
		return
	end
	jm().save(dests_path(), ddoc)
end

local function load_names_norm()
	local raw = (D.load_names and D.load_names()) or {}
	local out = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do
			local nm = norm_mac(k)
			if nm and type(v) == "string" and v ~= "" then out[nm] = v end
		end
	end
	return out
end

local function build_ip_mac_lookup()
	local ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip = {}, {}, {}, {}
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
	for _, dv in ipairs((D.collect_devices_lite and D.collect_devices_lite()) or {}) do
		if type(dv) == "table" then
			local ip = (type(dv.ip) == "string" and dv.ip ~= "") and dv.ip or nil
			local nm = norm_mac(dv.mac)
			if nm then dev_by_mac[nm] = dv end
			if ip then dev_by_ip[ip] = dv end
			if ip and nm then ip_to_mac[ip], mac_to_ip[nm] = nm, ip end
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

local function add_4w_fields(tbl, dd, du, pd, pu)
	if dd > 0 then tbl.dd = (tonumber(tbl.dd) or 0) + dd end
	if du > 0 then tbl.du = (tonumber(tbl.du) or 0) + du end
	if pd > 0 then tbl.pd = (tonumber(tbl.pd) or 0) + pd end
	if pu > 0 then tbl.pu = (tonumber(tbl.pu) or 0) + pu end
end

local function entry_is_proxy(e)
	local ob, mode = trim(e.outbound), trim(e.mode):lower()
	local ob_is_proxy = (ob ~= "" and ob:lower() ~= "direct" and ob:lower() ~= "block")
	return (mode == "proxy") or (mode ~= "direct" and ob_is_proxy), ob, ob_is_proxy
end

local function split_pair(cur_a, cur_b, target_sum, orig_sum)
	local sum_ab = cur_a + cur_b
	if sum_ab <= 0 or target_sum <= 0 then return 0, 0 end
	local denom = (orig_sum and orig_sum > 0) and orig_sum or sum_ab
	if sum_ab == denom then
		local ma = math.min(cur_a, math.floor(cur_a * target_sum / sum_ab))
		local mb = target_sum - ma
		if mb > cur_b then mb = cur_b; ma = math.min(cur_a, target_sum - mb) end
		if mb < 0 then mb = 0 end
		return ma, mb
	end
	local ma = math.min(cur_a, math.floor(cur_a * target_sum / denom))
	local mb = math.min(cur_b, math.floor(cur_b * target_sum / denom))
	if ma + mb > target_sum then mb = math.max(0, target_sum - ma) end
	return ma, mb
end

local function merge_dev_bucket(dst, src)
	if type(src) ~= "table" then return end
	if (dst.ip or "") == "" and type(src.ip) == "string" and src.ip ~= "" then dst.ip = src.ip end
	dst.apps = type(dst.apps) == "table" and dst.apps or {}
	for app, row in pairs(src.apps or {}) do
		if type(row) == "table" then
			local ru, rd = tonumber(row.u) or 0, tonumber(row.d) or 0
			local rdd, rdu = tonumber(row.dd) or 0, tonumber(row.du) or 0
			local rpd, rpu = tonumber(row.pd) or 0, tonumber(row.pu) or 0
			local cur = dst.apps[app]
			if type(cur) ~= "table" then
				cur = { b = tonumber(row.b) or 0, m = math.min(1440, tonumber(row.m) or 0), last = tonumber(row.last) or 0 }
				if ru > 0 then cur.u = ru end
				if rd > 0 then cur.d = rd end
				add_4w_fields(cur, rdd, rdu, rpd, rpu)
				dst.apps[app] = cur
			else
				cur.b = (tonumber(cur.b) or 0) + (tonumber(row.b) or 0)
				if ru > 0 then cur.u = (tonumber(cur.u) or 0) + ru end
				if rd > 0 then cur.d = (tonumber(cur.d) or 0) + rd end
				add_4w_fields(cur, rdd, rdu, rpd, rpu)
				cur.m = math.min(1440, (tonumber(cur.m) or 0) + (tonumber(row.m) or 0))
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
					local hu, hd = tonumber(hrow.u) or 0, tonumber(hrow.d) or 0
					local hdd, hdu = tonumber(hrow.dd) or 0, tonumber(hrow.du) or 0
					local hpd, hpu = tonumber(hrow.pd) or 0, tonumber(hrow.pu) or 0
					local cur = dst.hours[hh][app]
					if type(cur) ~= "table" then
						cur = { b = tonumber(hrow.b) or 0, m = math.min(60, tonumber(hrow.m) or 0) }
						if hu > 0 then cur.u = hu end
						if hd > 0 then cur.d = hd end
						add_4w_fields(cur, hdd, hdu, hpd, hpu)
						dst.hours[hh][app] = cur
					else
						cur.b = (tonumber(cur.b) or 0) + (tonumber(hrow.b) or 0)
						if hu > 0 then cur.u = (tonumber(cur.u) or 0) + hu end
						if hd > 0 then cur.d = (tonumber(cur.d) or 0) + hd end
						add_4w_fields(cur, hdd, hdu, hpd, hpu)
						cur.m = math.min(60, (tonumber(cur.m) or 0) + (tonumber(hrow.m) or 0))
					end
				end
			end
		end
	end
end

local function effective_keep_days()
	local j = jm()
	local sdir = D.STATE_DIR or (type(D.DEVAPPS_FILE) == "string" and D.DEVAPPS_FILE:match("^(.+)/[^/]+$")) or "/etc/zora"
	local pol = j and j.load_storage_policy and j.load_storage_policy(sdir) or nil
	return (pol and pol.app_days) or KEEP_DAYS
end

local function prune_days(days_tbl, now)
	local kd = effective_keep_days()
	local cutoff, keys = os.date("%Y-%m-%d", now - (kd - 1) * 86400), {}
	for dk in pairs(days_tbl) do
		if dk < cutoff then days_tbl[dk] = nil else keys[#keys + 1] = dk end
	end
	if #keys > kd then
		table.sort(keys)
		for i = 1, #keys - kd do days_tbl[keys[i]] = nil end
	end
end

local function merge_ips_dedup(base, extra, limit)
	limit = limit or MAX_DEST_IPS
	local seen, out = {}, {}
	local function add_list(list)
		if type(list) ~= "table" then return end
		for i = 1, #list do
			local v = list[i]
			if type(v) == "string" and v ~= "" and not seen[v] then
				seen[v] = true; out[#out + 1] = v
				if #out >= limit then return end
			end
		end
	end
	add_list(base)
	if #out < limit then add_list(extra) end
	return out
end

local function push_mru_ip(list, ip, limit)
	if type(ip) ~= "string" or ip == "" then return type(list) == "table" and list or {} end
	return merge_ips_dedup({ ip }, list, limit)
end

local function norm_dest_entry(raw_host, raw_ip)
	local h, ip = trim(raw_host):lower():gsub("%.+$", ""), trim(raw_ip)
	if h ~= "" and h:match("^%d+%.%d+%.%d+%.%d+$") then
		if ip == "" then ip = h end
		h = ""
	end
	if h ~= "" and h == ip then h = "" end
	local key = (h ~= "") and h or ip
	if key == "" then return nil, "", "" end
	return key, h, ip
end

local function prune_app_dests(epmap, now)
	local items = {}
	for k, rec in pairs(epmap) do
		if type(rec) == "table" then
			items[#items + 1] = { k = k, tot = (tonumber(rec.d) or 0) + (tonumber(rec.p) or 0), t = tonumber(rec.t) or 0 }
		end
	end
	if #items <= MAX_DESTS_PER_APP then return end
	table.sort(items, function(a, b)
		if a.tot ~= b.tot then return a.tot > b.tot end
		if a.t ~= b.t then return a.t > b.t end
		return a.k < b.k
	end)
	local keep, kept_n, recent = {}, 0, {}
	for i = 1, math.min(KEEP_TOP_DESTS, #items) do keep[items[i].k] = true; kept_n = kept_n + 1 end
	for i = KEEP_TOP_DESTS + 1, #items do
		if (now - items[i].t) <= DEST_RECENT_SEC then recent[#recent + 1] = items[i] end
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
		keep[recent[i].k] = true; kept_n = kept_n + 1
	end
	for k in pairs(epmap) do if not keep[k] then epmap[k] = nil end end
end

local function prune_dest_devs(devs)
	local list = {}
	for dip, amap in pairs(devs) do
		local max_t = 0
		if type(amap) == "table" then
			for _, epmap in pairs(amap) do
				if type(epmap) == "table" then
					for _, rec in pairs(epmap) do
						if type(rec) == "table" then max_t = math.max(max_t, tonumber(rec.t) or 0) end
					end
				end
			end
		end
		list[#list + 1] = { ip = dip, t = max_t }
	end
	if #list <= MAX_DEST_DEVS then return end
	table.sort(list, function(a, b) if a.t ~= b.t then return a.t < b.t end return a.ip < b.ip end)
	for i = 1, #list - MAX_DEST_DEVS do devs[list[i].ip] = nil end
end

local function record_dests(now, entries, force_flush)
	local has_any = false
	for _, e in ipairs(entries) do
		if type(e) == "table" and (tonumber(e.bytes) or 0) > 0 and trim(e.app) ~= "" and trim(e.ip) ~= "" and norm_dest_entry(e.host, e.dst_ip) then
			has_any = true; break
		end
	end
	if not has_any then
		if S.is_daemon() and S.dests_dirty and S.dests_mem
			and (force_flush or (now - S.dests_save_ts) >= S.TMP_FLUSH_INTERVAL or now < S.dests_save_ts) then
			S.save_dests(S.dests_mem, now, true)
		end
		return 0
	end

	local day = os.date("%Y-%m-%d", now)
	local ddoc = S.load_dests()
	local day_rollover = (type(ddoc) ~= "table" or ddoc.day ~= day or type(ddoc.devs) ~= "table")
	if day_rollover then
		ddoc = { v = 1, day = day, updated = now, devs = {} }
	end
	local touched_apps, count = {}, 0
	for _, e in ipairs(entries) do
		if type(e) == "table" then
			local bytes, app, ip = tonumber(e.bytes) or 0, trim(e.app), trim(e.ip)
			local ub, db = tonumber(e.up) or 0, tonumber(e.dn) or 0
			if bytes > 0 and app ~= "" and ip ~= "" then
				local key, h, dst_ip = norm_dest_entry(e.host, e.dst_ip)
				if key then
					local amap = ddoc.devs[ip]; if type(amap) ~= "table" then amap = {}; ddoc.devs[ip] = amap end
					local epmap = amap[app]; if type(epmap) ~= "table" then epmap = {}; amap[app] = epmap end
					local rec = epmap[key]
					if type(rec) ~= "table" then rec = { h = h, ips = {}, d = 0, p = 0, n = 0, t = 0 }; epmap[key] = rec end
					if h ~= "" and (type(rec.h) ~= "string" or rec.h == "") then rec.h = h end
					if dst_ip ~= "" then rec.ips = push_mru_ip(rec.ips, dst_ip, MAX_DEST_IPS)
					elseif type(rec.ips) ~= "table" then rec.ips = {} end
					local is_proxy, ob, ob_is_proxy = entry_is_proxy(e)
					if is_proxy then
						rec.p = (tonumber(rec.p) or 0) + bytes
						add_4w_fields(rec, 0, 0, db, ub)
					else
						rec.d = (tonumber(rec.d) or 0) + bytes
						add_4w_fields(rec, db, ub, 0, 0)
					end
					if ub > 0 then rec.u = (tonumber(rec.u) or 0) + ub end
					if db > 0 then rec.dn = (tonumber(rec.dn) or 0) + db end
					rec.n = (tonumber(rec.n) or 0) + 1
					if now > (tonumber(rec.t) or 0) then rec.t = now end
					if ob_is_proxy then rec.g = ob end
					touched_apps[ip .. "\0" .. app] = epmap; count = count + 1
				end
			end
		end
	end
	if count == 0 then return 0 end
	for _, epmap in pairs(touched_apps) do prune_app_dests(epmap, now) end
	prune_dest_devs(ddoc.devs)
	ddoc.v, ddoc.day, ddoc.updated = 1, day, now
	S.save_dests(ddoc, now, force_flush or day_rollover)
	return count
end

local function record_batch_unlocked(now, entries)
	local doc = load_doc()
	local ip_to_mac = build_ip_mac_lookup()
	local day, hh, min_key = os.date("%Y-%m-%d", now), os.date("%H", now), os.date("%Y-%m-%d %H:%M", now)
	local cur_min, prev_min = math.floor(now / 60), tonumber(doc._min.k) or 0
	-- CE-10: monotonic _min.k prevents clock step-back from double-counting minutes
	local step_back = (prev_min > 0 and cur_min < prev_min)
		or (prev_min == 0 and type(doc._min.key) == "string" and doc._min.key ~= "" and min_key < doc._min.key)
	if not step_back then
		if doc._min.key ~= min_key or (prev_min > 0 and cur_min > prev_min) then
			doc._min = { key = min_key, k = cur_min, devs = {} }
		else
			doc._min.key, doc._min.k = min_key, cur_min
		end
	end

	local day_map = doc.days[day]
	if type(day_map) ~= "table" then day_map = {}; doc.days[day] = day_map end
	local recorded = 0
	for _, e in ipairs(entries) do
		if type(e) == "table" then
			local bytes, app, ip = tonumber(e.bytes) or 0, trim(e.app), trim(e.ip)
			local ub, db = tonumber(e.up) or 0, tonumber(e.dn) or 0
			if bytes > 0 and app ~= "" then
				local mac = norm_mac(e.mac) or (ip ~= "" and norm_mac(ip_to_mac[ip])) or nil
				local dev_key = mac or (ip ~= "" and ip) or nil
				if dev_key then
					local drec = day_map[dev_key]
					if type(drec) ~= "table" then drec = { ip = ip, mac = mac or "", apps = {}, hours = {} }; day_map[dev_key] = drec end
					if mac and ip ~= "" and dev_key == mac and type(day_map[ip]) == "table" then
						merge_dev_bucket(drec, day_map[ip]); day_map[ip] = nil
					end
					if ip ~= "" then drec.ip = ip end
					if mac then drec.mac = mac end
					if type(drec.apps) ~= "table" then drec.apps = {} end
					if type(drec.hours) ~= "table" then drec.hours = {} end

					local is_proxy = entry_is_proxy(e)
					local e_dd, e_du = is_proxy and 0 or db, is_proxy and 0 or ub
					local e_pd, e_pu = is_proxy and db or 0, is_proxy and ub or 0

					local arow = drec.apps[app]
					if type(arow) ~= "table" then arow = { b = 0, m = 0, last = 0 }; drec.apps[app] = arow end
					arow.b = (tonumber(arow.b) or 0) + bytes
					if ub > 0 then arow.u = (tonumber(arow.u) or 0) + ub end
					if db > 0 then arow.d = (tonumber(arow.d) or 0) + db end
					add_4w_fields(arow, e_dd, e_du, e_pd, e_pu)
					if now > (tonumber(arow.last) or 0) then arow.last = now end

					local hmap = drec.hours[hh]; if type(hmap) ~= "table" then hmap = {}; drec.hours[hh] = hmap end
					local hrow = hmap[app]; if type(hrow) ~= "table" then hrow = { b = 0, m = 0 }; hmap[app] = hrow end
					hrow.b = (tonumber(hrow.b) or 0) + bytes
					if ub > 0 then hrow.u = (tonumber(hrow.u) or 0) + ub end
					if db > 0 then hrow.d = (tonumber(hrow.d) or 0) + db end
					add_4w_fields(hrow, e_dd, e_du, e_pd, e_pu)

					if not step_back then
						local mdev = doc._min.devs[dev_key]; if type(mdev) ~= "table" then mdev = {}; doc._min.devs[dev_key] = mdev end
						local mapp = mdev[app]; if type(mapp) ~= "table" then mapp = { b = 0, counted = false }; mdev[app] = mapp end
						mapp.b = (tonumber(mapp.b) or 0) + bytes
						if mapp.b >= MIN_ACTIVE_BYTES and mapp.counted ~= true then
							mapp.counted = true
							arow.m = math.min(1440, (tonumber(arow.m) or 0) + 1)
							hrow.m = math.min(60, (tonumber(hrow.m) or 0) + 1)
						end
					end
					recorded = recorded + 1
				end
			end
		end
	end
	if recorded == 0 then return 0 end

	prune_days(doc.days, now)
	local do_ckpt = (now - (tonumber(doc.last_ckpt) or 0)) >= CKPT_INTERVAL
	if do_ckpt then doc.last_ckpt = now end
	save_doc(doc, do_ckpt, now, false)
	record_dests(now, entries, do_ckpt)
	return recorded
end

function M.record_batch(now, entries)
	if type(entries) ~= "table" or #entries == 0 then return 0 end
	local j = jm()
	local lk = j.lock(tmp_path(), 2)
	local ok_run, res = pcall(record_batch_unlocked, tonumber(now) or now_ts(), entries)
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
		local base_n, plen = ip4_to_num(base), tonumber(plen_s)
		if not base_n or not plen or plen < 0 or plen > 32 then return nil end
		local block = 2 ^ (32 - plen)
		local target_bucket = math.floor(base_n / block)
		return function(cand) local n = ip4_to_num(trim(cand)); return n ~= nil and math.floor(n / block) == target_bucket end
	end
	if not ip4_to_num(s) then return nil end
	return function(cand) return trim(cand) == s end
end

local function ips_array_contains(arr, match_fn)
	if type(arr) ~= "table" or not match_fn then return false end
	for i = 1, #arr do if match_fn(arr[i]) then return true end end
	return false
end

-- CE-6a: Retroactive re-bucket with bare-label matching, single-MAC attribution, byte conservation & proportional shift_hours
function M.reclassify_dest(target_app, host, ip)
	local tapp = trim(target_app)
	local raw_pat = trim(host):lower()
	local is_bare_label = (raw_pat ~= "" and not raw_pat:find(".", 1, true) and not raw_pat:find("*", 1, true))
	local nhost = raw_pat:gsub("^%*%.", ""):gsub("^%.+", ""):gsub("%.+$", "")
	local ip_match = make_ip_matcher(ip)
	if tapp == "" or (nhost == "" and not ip_match) then
		return {
			moved = 0, bytes = 0, up_bytes = 0, dn_bytes = 0,
			dd_bytes = 0, du_bytes = 0, pd_bytes = 0, pu_bytes = 0,
			by_src = {}, by_src_up = {}, by_src_dn = {}, by_src_4w = {},
			by_dev = {}, by_dev_up = {}, by_dev_dn = {}, by_dev_4w = {},
		}
	end

	local j, moved_cnt, total_moved_bytes, total_moved_up, total_moved_dn = jm(), 0, 0, 0, 0
	local total_moved_dd, total_moved_du, total_moved_pd, total_moved_pu = 0, 0, 0, 0
	local moved_by_src, moved_by_src_up, moved_by_src_dn, moved_by_src_4w = {}, {}, {}, {}
	local moved_by_dev, moved_by_dev_up, moved_by_dev_dn, moved_by_dev_4w, ddoc_day = {}, {}, {}, {}, ""
	local function host_matches(rec_h)
		if nhost == "" or type(rec_h) ~= "string" or rec_h == "" then return false end
		local h = trim(rec_h):lower():gsub("%.+$", "")
		if h == "" then return false end
		if is_bare_label then return h == nhost or ("." .. h .. "."):find("." .. nhost .. ".", 1, true) ~= nil end
		return h == nhost or h:sub(-(#nhost + 1)) == "." .. nhost
	end

	local lk_d = j.lock(dests_path(), 2)
	local ok_d, err_d = pcall(function()
		local ddoc = S.load_dests()
		if type(ddoc) ~= "table" or type(ddoc.devs) ~= "table" then return end
		ddoc_day = type(ddoc.day) == "string" and ddoc.day or ""
		for dev_ip, amap in pairs(ddoc.devs) do
			if type(amap) == "table" then
				local moves = {}
				for src_app, epmap in pairs(amap) do
					if src_app ~= tapp and type(epmap) == "table" then
						for key, rec in pairs(epmap) do
							if type(rec) == "table" and (host_matches(rec.h) or (ip_match and (ip_match(key) or ip_match(rec.h) or ips_array_contains(rec.ips, ip_match)))) then
								moves[#moves + 1] = { src_app = src_app, key = key, rec = rec }
							end
						end
					end
				end
				if #moves > 0 then
					local dst_ep = amap[tapp]; if type(dst_ep) ~= "table" then dst_ep = {}; amap[tapp] = dst_ep end
					local touched_src = {}
					for i = 1, #moves do
						local mv = moves[i]
						local src_app, key, rec = mv.src_app, mv.key, mv.rec
						local db, pb = tonumber(rec.d) or 0, tonumber(rec.p) or 0
						local ub, dnb = tonumber(rec.u) or 0, tonumber(rec.dn) or 0
						local rdd, rdu = tonumber(rec.dd) or 0, tonumber(rec.du) or 0
						local rpd, rpu = tonumber(rec.pd) or 0, tonumber(rec.pu) or 0
						local mb, cur = db + pb, dst_ep[key]
						if type(cur) ~= "table" then
							local nr = {
								h = type(rec.h) == "string" and rec.h or "",
								ips = merge_ips_dedup(rec.ips, nil, MAX_DEST_IPS), d = db, p = pb,
								n = tonumber(rec.n) or 0, t = tonumber(rec.t) or 0,
								g = (type(rec.g) == "string" and rec.g ~= "") and rec.g or nil,
							}
							if ub > 0 then nr.u = ub end
							if dnb > 0 then nr.dn = dnb end
							add_4w_fields(nr, rdd, rdu, rpd, rpu)
							dst_ep[key] = nr
						else
							cur.d, cur.p = (tonumber(cur.d) or 0) + db, (tonumber(cur.p) or 0) + pb
							if ub > 0 then cur.u = (tonumber(cur.u) or 0) + ub end
							if dnb > 0 then cur.dn = (tonumber(cur.dn) or 0) + dnb end
							add_4w_fields(cur, rdd, rdu, rpd, rpu)
							cur.n = (tonumber(cur.n) or 0) + (tonumber(rec.n) or 0)
							cur.t = math.max(tonumber(cur.t) or 0, tonumber(rec.t) or 0)
							if (type(cur.h) ~= "string" or cur.h == "") and type(rec.h) == "string" and rec.h ~= "" then cur.h = rec.h end
							if (type(cur.g) ~= "string" or cur.g == "") and type(rec.g) == "string" and rec.g ~= "" then cur.g = rec.g end
							cur.ips = merge_ips_dedup(cur.ips, rec.ips, MAX_DEST_IPS)
						end
						amap[src_app][key] = nil; touched_src[src_app] = true
						moved_cnt = moved_cnt + 1; total_moved_bytes = total_moved_bytes + mb
						total_moved_up, total_moved_dn = total_moved_up + ub, total_moved_dn + dnb
						total_moved_dd, total_moved_du = total_moved_dd + rdd, total_moved_du + rdu
						total_moved_pd, total_moved_pu = total_moved_pd + rpd, total_moved_pu + rpu
						moved_by_src[src_app] = (moved_by_src[src_app] or 0) + mb
						moved_by_dev[dev_ip] = moved_by_dev[dev_ip] or {}
						moved_by_dev[dev_ip][src_app] = (moved_by_dev[dev_ip][src_app] or 0) + mb
						if ub > 0 then
							moved_by_src_up[src_app] = (moved_by_src_up[src_app] or 0) + ub
							moved_by_dev_up[dev_ip] = moved_by_dev_up[dev_ip] or {}
							moved_by_dev_up[dev_ip][src_app] = (moved_by_dev_up[dev_ip][src_app] or 0) + ub
						end
						if dnb > 0 then
							moved_by_src_dn[src_app] = (moved_by_src_dn[src_app] or 0) + dnb
							moved_by_dev_dn[dev_ip] = moved_by_dev_dn[dev_ip] or {}
							moved_by_dev_dn[dev_ip][src_app] = (moved_by_dev_dn[dev_ip][src_app] or 0) + dnb
						end
						if rdd > 0 or rdu > 0 or rpd > 0 or rpu > 0 then
							local s4 = moved_by_src_4w[src_app]
							if not s4 then moved_by_src_4w[src_app] = { rdd, rdu, rpd, rpu }
							else s4[1], s4[2], s4[3], s4[4] = s4[1] + rdd, s4[2] + rdu, s4[3] + rpd, s4[4] + rpu end
							local d4m = moved_by_dev_4w[dev_ip]
							if not d4m then d4m = {}; moved_by_dev_4w[dev_ip] = d4m end
							local d4 = d4m[src_app]
							if not d4 then d4m[src_app] = { rdd, rdu, rpd, rpu }
							else d4[1], d4[2], d4[3], d4[4] = d4[1] + rdd, d4[2] + rdu, d4[3] + rpd, d4[4] + rpu end
						end
					end
					for src_app in pairs(touched_src) do
						if type(amap[src_app]) == "table" and next(amap[src_app]) == nil then amap[src_app] = nil end
					end
				end
			end
		end
		if moved_cnt > 0 then
			local ts_now = now_ts()
			ddoc.updated = ts_now
			S.save_dests(ddoc, ts_now, true)
		end
	end)
	if lk_d then j.unlock(lk_d) end
	if not ok_d then
		S.dests_mem = nil; S.dests_disk_key = nil; S.dests_dirty = false
		return {
			moved = 0, bytes = 0, up_bytes = 0, dn_bytes = 0,
			dd_bytes = 0, du_bytes = 0, pd_bytes = 0, pu_bytes = 0,
			by_src = {}, by_src_up = {}, by_src_dn = {}, by_src_4w = {},
			by_dev = {}, by_dev_up = {}, by_dev_dn = {}, by_dev_4w = {},
			error = tostring(err_d),
		}
	end

	if moved_cnt > 0 then
		local ip_to_mac = build_ip_mac_lookup()
		local function pick_primary_drec(day_map, dev_ip, src_map)
			local function score_rec(drec)
				local src_b, max_last = 0, 0
				if type(drec.apps) == "table" then
					for src_app in pairs(src_map) do
						local sr = drec.apps[src_app]
						if type(sr) == "table" then
							src_b = src_b + (tonumber(sr.b) or 0)
							max_last = math.max(max_last, tonumber(sr.last) or 0)
						end
					end
					if max_last == 0 then
						for _, ar in pairs(drec.apps) do
							if type(ar) == "table" then max_last = math.max(max_last, tonumber(ar.last) or 0) end
						end
					end
				end
				return src_b, max_last
			end
			local canon_mac = ip_to_mac[dev_ip]
			if canon_mac and type(day_map[canon_mac]) == "table" and score_rec(day_map[canon_mac]) > 0 then
				return day_map[canon_mac]
			end
			local best_k, best_rec, best_sb, best_lt, best_is_mac = nil, nil, -1, -1, false
			for k, drec in pairs(day_map) do
				if type(drec) == "table" and (k == dev_ip or drec.ip == dev_ip) then
					local sb, lt, is_mac = score_rec(drec)
					is_mac = (norm_mac(k) ~= nil)
					local better = (not best_rec)
						or ((sb > 0) ~= (best_sb > 0) and (sb > 0))
						or ((sb > 0) == (best_sb > 0) and (k == canon_mac) ~= (best_k == canon_mac) and (k == canon_mac))
						or ((sb > 0) == (best_sb > 0) and (k == canon_mac) == (best_k == canon_mac) and (
							(sb ~= best_sb and sb > best_sb)
							or (sb == best_sb and lt ~= best_lt and lt > best_lt)
							or (sb == best_sb and lt == best_lt and is_mac ~= best_is_mac and is_mac)
							or (sb == best_sb and lt == best_lt and is_mac == best_is_mac and tostring(k) < tostring(best_k))))
					if better then best_k, best_rec, best_sb, best_lt, best_is_mac = k, drec, sb, lt, is_mac end
				end
			end
			return best_rec
		end

		local function shift_hours(drec, src_app, actual, actual_u, actual_d, actual_4w)
			if type(drec.hours) ~= "table" or actual <= 0 then return end
			local hlist, sum_hb = {}, 0
			for hh, hmap in pairs(drec.hours) do
				if type(hmap) == "table" and type(hmap[src_app]) == "table" then
					local hb = tonumber(hmap[src_app].b) or 0
					if hb > 0 then
						hlist[#hlist + 1] = {
							hh = hh, hmap = hmap, s = hmap[src_app], hb = hb,
							hu = tonumber(hmap[src_app].u) or 0,
							hd = tonumber(hmap[src_app].d) or 0,
							hdd = tonumber(hmap[src_app].dd) or 0,
							hdu = tonumber(hmap[src_app].du) or 0,
							hpd = tonumber(hmap[src_app].pd) or 0,
							hpu = tonumber(hmap[src_app].pu) or 0,
							move = 0,
						}
						sum_hb = sum_hb + hb
					end
				end
			end
			if sum_hb <= 0 then return end
			table.sort(hlist, function(a, b) return tostring(a.hh) < tostring(b.hh) end)
			local to_move = math.min(actual, sum_hb)
			if to_move >= sum_hb then
				for i = 1, #hlist do hlist[i].move = hlist[i].hb end
			else
				local allocated = 0
				for i = 1, #hlist do
					local m = math.min(hlist[i].hb, math.floor(to_move * hlist[i].hb / sum_hb))
					hlist[i].move = m; allocated = allocated + m
				end
				local rem = to_move - allocated
				for i = #hlist, 1, -1 do
					if rem <= 0 then break end
					local add = math.min(hlist[i].hb - hlist[i].move, rem)
					if add > 0 then hlist[i].move = hlist[i].move + add; rem = rem - add end
				end
			end
			local au, ad = tonumber(actual_u) or 0, tonumber(actual_d) or 0
			local a4 = type(actual_4w) == "table" and actual_4w or nil
			local a_dd, a_du = a4 and (tonumber(a4[1]) or 0) or 0, a4 and (tonumber(a4[2]) or 0) or 0
			local a_pd, a_pu = a4 and (tonumber(a4[3]) or 0) or 0, a4 and (tonumber(a4[4]) or 0) or 0
			for i = 1, #hlist do
				local it = hlist[i]
				if it.move > 0 then
					local rem_b, move_m, move_u, move_d = it.hb - it.move, 0, 0, 0
					local move_dd, move_du, move_pd, move_pu = 0, 0, 0, 0
					if rem_b <= 0 then
						move_m = tonumber(it.s.m) or 0
						move_u, move_d = it.hu, it.hd
						move_dd, move_du, move_pd, move_pu = it.hdd, it.hdu, it.hpd, it.hpu
						it.hmap[src_app] = nil
					else
						if #hlist == 1 and (au > 0 or ad > 0) and au <= it.hu and ad <= it.hd and (au + ad) <= it.move then
							move_u, move_d = au, ad
						else
							if it.hu > 0 then move_u = math.min(it.hu, math.floor(it.hu * it.move / it.hb)) end
							if it.hd > 0 then move_d = math.min(it.hd, math.floor(it.hd * it.move / it.hb)) end
							if it.hu + it.hd == it.hb and (move_u + move_d) < it.move then
								local r1 = it.move - (move_u + move_d)
								local ad_add = math.min(it.hd - move_d, r1)
								move_d, r1 = move_d + ad_add, r1 - ad_add
								if r1 > 0 then move_u = move_u + math.min(it.hu - move_u, r1) end
							end
						end
						if #hlist == 1 and (a_dd + a_du + a_pd + a_pu) > 0
							and a_dd <= it.hdd and a_du <= it.hdu and a_pd <= it.hpd and a_pu <= it.hpu
							and (a_dd + a_du + a_pd + a_pu) <= it.move then
							move_dd, move_du, move_pd, move_pu = a_dd, a_du, a_pd, a_pu
						else
							move_dd, move_pd = split_pair(it.hdd, it.hpd, move_d, it.hd)
							move_du, move_pu = split_pair(it.hdu, it.hpu, move_u, it.hu)
						end
						it.s.b = rem_b
						local rem_u, rem_d = it.hu - move_u, it.hd - move_d
						it.s.u = rem_u > 0 and rem_u or nil
						it.s.d = rem_d > 0 and rem_d or nil
						local rem_dd, rem_du = it.hdd - move_dd, it.hdu - move_du
						local rem_pd, rem_pu = it.hpd - move_pd, it.hpu - move_pu
						it.s.dd = rem_dd > 0 and rem_dd or nil
						it.s.du = rem_du > 0 and rem_du or nil
						it.s.pd = rem_pd > 0 and rem_pd or nil
						it.s.pu = rem_pu > 0 and rem_pu or nil
					end
					local th = it.hmap[tapp]
					if type(th) ~= "table" then th = { b = 0, m = 0 }; it.hmap[tapp] = th end
					th.b = (tonumber(th.b) or 0) + it.move
					if move_u > 0 then th.u = (tonumber(th.u) or 0) + move_u end
					if move_d > 0 then th.d = (tonumber(th.d) or 0) + move_d end
					add_4w_fields(th, move_dd, move_du, move_pd, move_pu)
					if move_m > 0 then th.m = math.min(60, (tonumber(th.m) or 0) + move_m) end
				end
			end
		end

		local lk_t = j.lock(tmp_path(), 2)
		local ok_t = pcall(function()
			local doc = load_doc()
			local day = (ddoc_day ~= "" and type(doc.days[ddoc_day]) == "table") and ddoc_day or os.date("%Y-%m-%d", now_ts())
			local day_map = doc.days and doc.days[day]
			if type(day_map) ~= "table" then return end
			local dev_dirty = false
			for dev_ip, src_map in pairs(moved_by_dev) do
				local drec = pick_primary_drec(day_map, dev_ip, src_map)
				if drec then
					if type(drec.apps) ~= "table" then drec.apps = {} end
					for src_app, mb in pairs(src_map) do
						mb = tonumber(mb) or 0
						local srow = (src_app ~= tapp and mb > 0) and drec.apps[src_app] or nil
						if type(srow) == "table" then
							local cur_b = tonumber(srow.b) or 0
							local actual = math.min(cur_b, mb)
							if actual > 0 then
								local cur_u, cur_d = tonumber(srow.u) or 0, tonumber(srow.d) or 0
								local cur_dd, cur_du = tonumber(srow.dd) or 0, tonumber(srow.du) or 0
								local cur_pd, cur_pu = tonumber(srow.pd) or 0, tonumber(srow.pu) or 0
								local s_last, s_m, next_b = tonumber(srow.last) or 0, 0, cur_b - actual
								local actual_u, actual_d = 0, 0
								local actual_dd, actual_du, actual_pd, actual_pu = 0, 0, 0, 0
								if next_b <= 0 then
									s_m = tonumber(srow.m) or 0
									actual_u, actual_d = cur_u, cur_d
									actual_dd, actual_du, actual_pd, actual_pu = cur_dd, cur_du, cur_pd, cur_pu
									drec.apps[src_app] = nil
								else
									local mu = (moved_by_dev_up[dev_ip] and moved_by_dev_up[dev_ip][src_app]) or 0
									local md = (moved_by_dev_dn[dev_ip] and moved_by_dev_dn[dev_ip][src_app]) or 0
									if mu > 0 or md > 0 then
										actual_u = math.min(cur_u, mu)
										actual_d = math.min(cur_d, md)
									else
										if cur_u > 0 then actual_u = math.min(cur_u, math.floor(cur_u * actual / cur_b)) end
										if cur_d > 0 then actual_d = math.min(cur_d, math.floor(cur_d * actual / cur_b)) end
										if cur_u + cur_d == cur_b and (actual_u + actual_d) < actual then
											local r1 = actual - (actual_u + actual_d)
											local ad_add = math.min(cur_d - actual_d, r1)
											actual_d, r1 = actual_d + ad_add, r1 - ad_add
											if r1 > 0 then actual_u = actual_u + math.min(cur_u - actual_u, r1) end
										end
									end
									local m4 = moved_by_dev_4w[dev_ip] and moved_by_dev_4w[dev_ip][src_app] or nil
									if m4 then
										actual_dd = math.min(cur_dd, m4[1] or 0)
										actual_du = math.min(cur_du, m4[2] or 0)
										actual_pd = math.min(cur_pd, m4[3] or 0)
										actual_pu = math.min(cur_pu, m4[4] or 0)
									else
										actual_dd, actual_pd = split_pair(cur_dd, cur_pd, actual_d, cur_d)
										actual_du, actual_pu = split_pair(cur_du, cur_pu, actual_u, cur_u)
									end
									srow.b = next_b
									local next_u, next_d = cur_u - actual_u, cur_d - actual_d
									srow.u = next_u > 0 and next_u or nil
									srow.d = next_d > 0 and next_d or nil
									local next_dd, next_du = cur_dd - actual_dd, cur_du - actual_du
									local next_pd, next_pu = cur_pd - actual_pd, cur_pu - actual_pu
									srow.dd = next_dd > 0 and next_dd or nil
									srow.du = next_du > 0 and next_du or nil
									srow.pd = next_pd > 0 and next_pd or nil
									srow.pu = next_pu > 0 and next_pu or nil
								end
								local trow = drec.apps[tapp]
								if type(trow) ~= "table" then trow = { b = 0, m = 0, last = 0 }; drec.apps[tapp] = trow end
								trow.b = (tonumber(trow.b) or 0) + actual
								if actual_u > 0 then trow.u = (tonumber(trow.u) or 0) + actual_u end
								if actual_d > 0 then trow.d = (tonumber(trow.d) or 0) + actual_d end
								add_4w_fields(trow, actual_dd, actual_du, actual_pd, actual_pu)
								if s_m > 0 then trow.m = math.min(1440, (tonumber(trow.m) or 0) + s_m) end
								if s_last > (tonumber(trow.last) or 0) then trow.last = s_last end
								shift_hours(drec, src_app, actual, actual_u, actual_d, { actual_dd, actual_du, actual_pd, actual_pu })
								dev_dirty = true
							end
						end
					end
				end
			end
			if dev_dirty then save_doc(doc, false, now_ts(), true) end
		end)
		if not ok_t then S.doc_mem = nil; S.doc_disk_key = nil; S.doc_dirty = false end
		if lk_t then j.unlock(lk_t) end
	end

	return {
		moved = moved_cnt, bytes = total_moved_bytes,
		up_bytes = total_moved_up, dn_bytes = total_moved_dn,
		dd_bytes = total_moved_dd, du_bytes = total_moved_du,
		pd_bytes = total_moved_pd, pu_bytes = total_moved_pu,
		by_src = moved_by_src, by_src_up = moved_by_src_up, by_src_dn = moved_by_src_dn, by_src_4w = moved_by_src_4w,
		by_dev = moved_by_dev, by_dev_up = moved_by_dev_up, by_dev_dn = moved_by_dev_dn, by_dev_4w = moved_by_dev_4w,
		day = ddoc_day,
	}
end

local function cmp_bytes_mins(a, b)
	if a.bytes ~= b.bytes then return a.bytes > b.bytes end
	if a.mins ~= b.mins then return a.mins > b.mins end
	return a.name < b.name
end

local function cmp_bytes_last(key_f)
	return function(a, b)
		if a.bytes ~= b.bytes then return a.bytes > b.bytes end
		if a.last_ts ~= b.last_ts then return a.last_ts > b.last_ts end
		return a[key_f] < b[key_f]
	end
end

local function cmp_rate_bytes_last(key_f)
	return function(a, b)
		local ra = (tonumber(a.up_bps) or 0) + (tonumber(a.dn_bps) or 0)
		local rb = (tonumber(b.up_bps) or 0) + (tonumber(b.dn_bps) or 0)
		if ra ~= rb then return ra > rb end
		if a.bytes ~= b.bytes then return a.bytes > b.bytes end
		if a.last_ts ~= b.last_ts then return a.last_ts > b.last_ts end
		return a[key_f] < b[key_f]
	end
end

function M.view(ip, mac, range, now_override)
	local now = tonumber(now_override) or now_ts()
	if range ~= "yesterday" and range ~= "week" then range = "today" end
	local doc = load_doc()
	local ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip = build_ip_mac_lookup()
	local names = load_names_norm()

	local resolved_mac, resolved_ip = norm_mac(mac) or "", trim(ip)
	if resolved_mac == "" and resolved_ip ~= "" then resolved_mac = ip_to_mac[resolved_ip] or "" end
	if resolved_ip == "" and resolved_mac ~= "" then resolved_ip = mac_to_ip[resolved_mac] or "" end
	if resolved_mac == "" or resolved_ip == "" then
		local best_day = ""
		for dk, dmap in pairs(doc.days or {}) do
			if type(dmap) == "table" and dk >= best_day then
				if resolved_mac ~= "" and type(dmap[resolved_mac]) == "table" then
					local dip = dmap[resolved_mac].ip
					if type(dip) == "string" and dip ~= "" then resolved_ip, best_day = dip, dk end
				elseif resolved_ip ~= "" then
					for k, rec in pairs(dmap) do
						if type(rec) == "table" and rec.ip == resolved_ip then
							local nm = norm_mac(rec.mac) or norm_mac(k)
							if nm then resolved_mac, best_day = nm, dk end
						end
					end
				end
			end
		end
	end

	local dv = (resolved_mac ~= "" and dev_by_mac[resolved_mac]) or (resolved_ip ~= "" and dev_by_ip[resolved_ip]) or nil
	local resolved_name = (resolved_mac ~= "" and names[resolved_mac] and names[resolved_mac] ~= "" and names[resolved_mac])
		or (dv and type(dv.host) == "string" and dv.host ~= "" and dv.host)
		or (dv and type(dv.vendor) == "string" and dv.vendor ~= "" and dv.vendor)
		or (resolved_ip ~= "" and resolved_ip) or (resolved_mac ~= "" and resolved_mac) or ""

	local today, yday = os.date("%Y-%m-%d", now), os.date("%Y-%m-%d", now - 86400)
	local week_cutoff = os.date("%Y-%m-%d", now - (math.min(KEEP_DAYS, effective_keep_days()) - 1) * 86400)
	local target_days = {}
	if range == "yesterday" then target_days[1] = yday
	elseif range == "week" then
		for dk in pairs(doc.days or {}) do if dk >= week_cutoff and dk <= today then target_days[#target_days + 1] = dk end end
		table.sort(target_days)
	else target_days[1] = today end

	local agg_apps, agg_hours = {}, {}
	for h = 0, 23 do agg_hours[string.format("%02d", h)] = {} end
	local function add_dev_record(rec)
		if type(rec) ~= "table" then return end
		for app, row in pairs(rec.apps or {}) do
			if type(row) == "table" then
				local a = agg_apps[app]; if not a then a = { b = 0, u = 0, d = 0, dd = 0, du = 0, pd = 0, pu = 0, m = 0, last = 0 }; agg_apps[app] = a end
				a.b, a.m = a.b + (tonumber(row.b) or 0), a.m + math.min(1440, tonumber(row.m) or 0)
				a.u, a.d = a.u + (tonumber(row.u) or 0), a.d + (tonumber(row.d) or 0)
				a.dd, a.du = a.dd + (tonumber(row.dd) or 0), a.du + (tonumber(row.du) or 0)
				a.pd, a.pu = a.pd + (tonumber(row.pd) or 0), a.pu + (tonumber(row.pu) or 0)
				a.last = math.max(a.last, tonumber(row.last) or 0)
			end
		end
		for hh, hmap in pairs(rec.hours or {}) do
			local dst_h = agg_hours[hh]
			if dst_h and type(hmap) == "table" then
				for app, hrow in pairs(hmap) do
					if type(hrow) == "table" then
						local cur = dst_h[app]; if not cur then cur = { b = 0, u = 0, d = 0, dd = 0, du = 0, pd = 0, pu = 0, m = 0 }; dst_h[app] = cur end
						cur.b, cur.m = cur.b + (tonumber(hrow.b) or 0), cur.m + math.min(60, tonumber(hrow.m) or 0)
						cur.u, cur.d = cur.u + (tonumber(hrow.u) or 0), cur.d + (tonumber(hrow.d) or 0)
						cur.dd, cur.du = cur.dd + (tonumber(hrow.dd) or 0), cur.du + (tonumber(hrow.du) or 0)
						cur.pd, cur.pu = cur.pd + (tonumber(hrow.pd) or 0), cur.pu + (tonumber(hrow.pu) or 0)
					end
				end
			end
		end
	end

	for _, dk in ipairs(target_days) do
		local dmap = doc.days and doc.days[dk]
		if type(dmap) == "table" then
			local used = {}
			if resolved_mac ~= "" and type(dmap[resolved_mac]) == "table" then add_dev_record(dmap[resolved_mac]); used[resolved_mac] = true end
			if resolved_ip ~= "" and not used[resolved_ip] and type(dmap[resolved_ip]) == "table" then add_dev_record(dmap[resolved_ip]) end
		end
	end

	if resolved_ip ~= "" then
		local st = jm().load(appstat_path(), function() return {} end)
		if type(st) == "table" then
			local buckets = {}
			if range == "week" then
				if type(st.day) == "string" and st.day ~= "" then buckets[#buckets + 1] = st end
				for dk, hb in pairs(st.hist or {}) do if dk ~= st.day and type(hb) == "table" then buckets[#buckets + 1] = hb end end
			elseif range == "yesterday" then
				local hb = (type(st.hist) == "table") and st.hist[yday] or (st.day == yday and st or nil)
				if type(hb) == "table" then buckets[#buckets + 1] = hb end
			elseif st.day == today then buckets[#buckets + 1] = st end

			local st_dev_bytes, st_dev_up, st_dev_dn, st_dev_4w = {}, {}, {}, {}
			for _, b in ipairs(buckets) do
				local dm = (type(b.dev) == "table") and b.dev[resolved_ip] or nil
				if type(dm) == "table" then
					for app, bv in pairs(dm) do
						local n = tonumber(bv) or 0
						if n > 0 then st_dev_bytes[app] = (st_dev_bytes[app] or 0) + n end
					end
				end
				local du = (type(b.dev_up) == "table") and b.dev_up[resolved_ip] or nil
				if type(du) == "table" then
					for app, bv in pairs(du) do
						local n = tonumber(bv) or 0
						if n > 0 then st_dev_up[app] = (st_dev_up[app] or 0) + n end
					end
				end
				local dd = (type(b.dev_dn) == "table") and b.dev_dn[resolved_ip] or nil
				if type(dd) == "table" then
					for app, bv in pairs(dd) do
						local n = tonumber(bv) or 0
						if n > 0 then st_dev_dn[app] = (st_dev_dn[app] or 0) + n end
					end
				end
				local d4 = (type(b.dev_4w) == "table") and b.dev_4w[resolved_ip] or nil
				if type(d4) == "table" then
					for app, tv in pairs(d4) do
						if type(tv) == "table" then
							local tdd, tdu = tonumber(tv[1]) or 0, tonumber(tv[2]) or 0
							local tpd, tpu = tonumber(tv[3]) or 0, tonumber(tv[4]) or 0
							if tdd > 0 or tdu > 0 or tpd > 0 or tpu > 0 then
								local cur = st_dev_4w[app]
								if not cur then st_dev_4w[app] = { tdd, tdu, tpd, tpu }
								else cur[1], cur[2], cur[3], cur[4] = cur[1] + tdd, cur[2] + tdu, cur[3] + tpd, cur[4] + tpu end
							end
						end
					end
				end
			end
			for app, sb in pairs(st_dev_bytes) do
				local a = agg_apps[app]; if not a then a = { b = 0, u = 0, d = 0, dd = 0, du = 0, pd = 0, pu = 0, m = 0, last = 0 }; agg_apps[app] = a end
				if sb > a.b then a.b = sb end
				local su, sd = st_dev_up[app] or 0, st_dev_dn[app] or 0
				if su > a.u then a.u = su end
				if sd > a.d then a.d = sd end
				local s4 = st_dev_4w[app]
				if s4 then
					if s4[1] > a.dd then a.dd = s4[1] end
					if s4[2] > a.du then a.du = s4[2] end
					if s4[3] > a.pd then a.pd = s4[3] end
					if s4[4] > a.pu then a.pu = s4[4] end
				end
			end
		end
	end

	local q = (D.load_qos and D.load_qos()) or { rules = {} }
	local dev_rule_by_app, global_block_by_app = {}, {}
	for _, r in ipairs((type(q) == "table" and q.rules) or {}) do
		if type(r) == "table" and type(r.app) == "string" and r.app ~= "" then
			local rip = trim(r.ip)
			if rip == "" then
				if r.action == "block" then global_block_by_app[r.app] = true end
			elseif resolved_ip ~= "" then
				local exact = (rip == resolved_ip)
				if exact or (rip:find("/", 1, true) ~= nil and netm.cidr_match(resolved_ip, rip)) then
					local prev = dev_rule_by_app[r.app]
					if not prev or (exact and not prev._exact) then
						local is_blk = (r.action == "block")
						dev_rule_by_app[r.app] = {
							blocked = is_blk, dscp = (not is_blk) and (r.dscp or "cs1") or nil,
							rule_id = r.id, schedule = is_blk and M.normalize_schedule(r.schedule) or nil, _exact = exact,
						}
					end
				end
			end
		end
	end
	for app, rr in pairs(dev_rule_by_app) do
		if rr.blocked and not agg_apps[app] then agg_apps[app] = { b = 0, u = 0, d = 0, dd = 0, du = 0, pd = 0, pu = 0, m = 0, last = 0 } end
	end

	local n_days = math.max(1, #target_days)
	local max_range_mins, max_hour_mins = 1440 * n_days, 60 * n_days
	local apps_out, total_bytes, total_up, total_dn, total_mins = {}, 0, 0, 0, 0
	local total_dd, total_du, total_pd, total_pu = 0, 0, 0, 0
	for app, a in pairs(agg_apps) do
		local rr, b = dev_rule_by_app[app], tonumber(a.b) or 0
		local ub, db = tonumber(a.u) or 0, tonumber(a.d) or 0
		local qdd, qdu = tonumber(a.dd) or 0, tonumber(a.du) or 0
		local qpd, qpu = tonumber(a.pd) or 0, tonumber(a.pu) or 0
		local m, lt = math.min(max_range_mins, tonumber(a.m) or 0), tonumber(a.last) or 0
		total_bytes, total_up, total_dn, total_mins = total_bytes + b, total_up + ub, total_dn + db, total_mins + m
		total_dd, total_du, total_pd, total_pu = total_dd + qdd, total_du + qdu, total_pd + qpd, total_pu + qpu
		local is_blk = (rr and rr.blocked == true) or false
		local r_sched = is_blk and rr.schedule or nil
		apps_out[#apps_out + 1] = {
			name = app, bytes = b, up_bytes = ub, dn_bytes = db,
			dd_bytes = qdd, du_bytes = qdu, pd_bytes = qpd, pu_bytes = qpu,
			mins = m, last_ts = lt,
			active = (lt > 0 and (now - lt) <= ACTIVE_NOW_SEC),
			blocked = is_blk, global_blocked = (global_block_by_app[app] == true),
			dscp = rr and rr.dscp or nil, rule_id = rr and rr.rule_id or nil,
			schedule = r_sched, schedule_str = is_blk and M.format_schedule(r_sched) or "",
			block_active = is_blk and M.is_schedule_active(r_sched, now) or false,
		}
	end
	total_mins = math.min(max_range_mins, total_mins)
	table.sort(apps_out, cmp_bytes_mins)

	local active_now = {}
	for _, a in ipairs(apps_out) do if a.active then active_now[#active_now + 1] = a.name end end

	local hours_out = {}
	for h = 0, 23 do
		local hh, h_apps, hb, hu, hd, hm = string.format("%02d", h), {}, 0, 0, 0, 0
		local hdd, hdu, hpd, hpu = 0, 0, 0, 0
		for app, hrow in pairs(agg_hours[hh] or {}) do
			local b, m = tonumber(hrow.b) or 0, math.min(max_hour_mins, tonumber(hrow.m) or 0)
			local ub, db = tonumber(hrow.u) or 0, tonumber(hrow.d) or 0
			local qdd, qdu = tonumber(hrow.dd) or 0, tonumber(hrow.du) or 0
			local qpd, qpu = tonumber(hrow.pd) or 0, tonumber(hrow.pu) or 0
			if b > 0 or m > 0 then
				hb, hu, hd, hm = hb + b, hu + ub, hd + db, hm + m
				hdd, hdu, hpd, hpu = hdd + qdd, hdu + qdu, hpd + qpd, hpu + qpu
				h_apps[#h_apps + 1] = {
					name = app, bytes = b, up_bytes = ub, dn_bytes = db,
					dd_bytes = qdd, du_bytes = qdu, pd_bytes = qpd, pu_bytes = qpu,
					mins = m,
				}
			end
		end
		table.sort(h_apps, cmp_bytes_mins)
		hours_out[#hours_out + 1] = {
			hour = hh, total_bytes = hb, total_up_bytes = hu, total_dn_bytes = hd,
			total_dd_bytes = hdd, total_du_bytes = hdu, total_pd_bytes = hpd, total_pu_bytes = hpu,
			total_mins = math.min(max_hour_mins, hm), apps = h_apps,
		}
	end

	local res = {
		success = true, running = true, ip = resolved_ip, mac = resolved_mac, name = resolved_name,
		range = range, total_bytes = total_bytes, total_up_bytes = total_up, total_dn_bytes = total_dn,
		total_dd_bytes = total_dd, total_du_bytes = total_du, total_pd_bytes = total_pd, total_pu_bytes = total_pu,
		total_mins = total_mins, active_now = active_now, apps = apps_out, hours = hours_out,
	}
	if D.ok then return D.ok(res) end
	return res
end

local function find_app_bucket(amap, app_name, app_lc)
	if type(amap) ~= "table" then return nil end
	if type(amap[app_name]) == "table" then return amap[app_name] end
	for k, v in pairs(amap) do
		if type(k) == "string" and k:lower() == app_lc and type(v) == "table" then return v end
	end
	return nil
end

local function copy_capped(list, limit)
	local out = {}
	if type(list) == "table" then
		for i = 1, math.min(limit, #list) do if list[i] ~= nil then out[#out + 1] = list[i] end end
	end
	return out
end

local function resolve_dev_name(ip, mac, names_norm, meta_names, dev_by_mac, dev_by_ip)
	if type(meta_names) == "table" then
		if mac ~= "" and type(meta_names[mac]) == "string" and meta_names[mac] ~= "" then return meta_names[mac] end
		if ip ~= "" and type(meta_names[ip]) == "string" and meta_names[ip] ~= "" then return meta_names[ip] end
	end
	if mac ~= "" and type(names_norm[mac]) == "string" and names_norm[mac] ~= "" then return names_norm[mac] end
	local dv = (mac ~= "" and dev_by_mac[mac]) or (ip ~= "" and dev_by_ip[ip]) or nil
	if type(dv) == "table" then
		if type(dv.name) == "string" and dv.name ~= "" then return dv.name end
		if type(dv.host) == "string" and dv.host ~= "" then return dv.host end
		if type(dv.vendor) == "string" and dv.vendor ~= "" then return dv.vendor end
	end
	return (ip ~= "" and ip) or mac
end

function M.endpoints(app_name, filter_ip, filter_mac, now_override, meta)
	local cname = trim(app_name)
	if cname == "" then
		if D.err then return D.err("missing app") end
		return { success = false, error = "missing app" }
	end
	local now, req_ip, req_mac = tonumber(now_override) or now_ts(), trim(filter_ip), norm_mac(filter_mac) or ""
	meta = (type(meta) == "table") and meta or {}

	local ip_to_mac, mac_to_ip, dev_by_mac, dev_by_ip = build_ip_mac_lookup()
	if type(meta.ips_by_mac) == "table" then
		for m, ip in pairs(meta.ips_by_mac) do
			local nm, nip = norm_mac(m), trim(ip)
			if nm and nip ~= "" then
				if not mac_to_ip[nm] then mac_to_ip[nm] = nip end
				if not ip_to_mac[nip] then ip_to_mac[nip] = nm end
			end
		end
	end

	local names_norm, doc, today = load_names_norm(), load_doc(), os.date("%Y-%m-%d", now)
	local resolved_ip, resolved_mac = req_ip, req_mac
	if resolved_mac == "" and resolved_ip ~= "" then resolved_mac = ip_to_mac[resolved_ip] or "" end
	if resolved_ip == "" and resolved_mac ~= "" then resolved_ip = mac_to_ip[resolved_mac] or "" end
	if resolved_ip == "" and resolved_mac ~= "" then
		local best_day = ""
		for dk, dmap in pairs(doc.days or {}) do
			if type(dmap) == "table" and dk >= best_day and type(dmap[resolved_mac]) == "table" then
				local dip = trim(dmap[resolved_mac].ip)
				if dip ~= "" then resolved_ip, best_day = dip, dk end
			end
		end
	end

	local ddoc = S.load_dests()
	local devs_map = (type(ddoc) == "table" and ddoc.day == today and type(ddoc.devs) == "table") and ddoc.devs or {}
	local app_lc, endpoints_out, devices_out, total_direct, total_proxy, total_up, total_dn = cname:lower(), {}, {}, 0, 0, 0, 0
	local total_dd, total_du, total_pd, total_pu = 0, 0, 0, 0
	local is_dev_mode = (resolved_ip ~= "" or req_mac ~= "")
	local dest_rates, rates_ts = meta.dest_rates, tonumber(meta.dest_rates_ts) or 0
	local dns_ips = (type(meta.dns_ips) == "table") and meta.dns_ips or {}
	local rates_fresh = (type(dest_rates) == "table" and rates_ts > 0 and (now - rates_ts) <= 5 and (rates_ts - now) <= 5)
	local ep_rate, dev_rate, total_up_bps, total_dn_bps = {}, {}, 0, 0

	if rates_fresh then
		local ep_keys, ip_to_key, other_hosts = {}, {}, {}
		local function index_dev_app(dip, amap)
			local epmap = find_app_bucket(amap, cname, app_lc)
			if type(epmap) ~= "table" then return end
			local ek, ik, ik_rank = {}, {}, {}
			for key, rec in pairs(epmap) do
				if type(rec) == "table" then
					ek[key] = key
					local ckey = norm_dest_entry(key, "")
					if ckey and ckey ~= key and not ek[ckey] then ek[ckey] = key end
					local rank_b = (tonumber(rec.d) or 0) + (tonumber(rec.p) or 0)
					local rank_t = tonumber(rec.t) or 0
					local function bind_ip(rip)
						if type(rip) ~= "string" or rip == "" then return end
						local prev = ik_rank[rip]
						if not prev or rank_b > prev[1] or (rank_b == prev[1] and (rank_t > prev[2] or (rank_t == prev[2] and key < prev[3]))) then
							ik[rip] = key
							ik_rank[rip] = { rank_b, rank_t, key }
						end
					end
					if type(rec.ips) == "table" then
						for _, rip in ipairs(rec.ips) do bind_ip(rip) end
					end
					if key:match("^%d+%.%d+%.%d+%.%d+$") then bind_ip(key) end
				end
			end
			if next(ek) ~= nil then
				ep_keys[dip], ip_to_key[dip] = ek, ik
				-- Track hostnames explicitly owned by other apps on this device so shared CDN IPs never leak across apps.
				local oh = {}
				for _, other_ep in pairs(amap) do
					if other_ep ~= epmap and type(other_ep) == "table" then
						for okey in pairs(other_ep) do
							if type(okey) == "string" and okey ~= "" and not okey:match("^%d+%.%d+%.%d+%.%d+$") then
								local ck = norm_dest_entry(okey, "")
								if ck and ck ~= "" then oh[ck] = true end
							end
						end
					end
				end
				if next(oh) ~= nil then other_hosts[dip] = oh end
			end
		end
		if is_dev_mode then
			if resolved_ip ~= "" and type(devs_map[resolved_ip]) == "table" then
				index_dev_app(resolved_ip, devs_map[resolved_ip])
			end
		else
			for dip, amap in pairs(devs_map) do
				if type(amap) == "table" then index_dev_app(dip, amap) end
			end
		end

		if next(ep_keys) ~= nil then
			for _, r in ipairs(dest_rates) do
				if type(r) == "table" then
					local src_ip = type(r.src_ip) == "string" and r.src_ip or ""
					local ek = (src_ip ~= "") and (not is_dev_mode or src_ip == resolved_ip) and ep_keys[src_ip] or nil
					if ek then
						local ubps, dbps = tonumber(r.up_bps) or 0, tonumber(r.dn_bps) or 0
						if ubps < 0 then ubps = 0 end
						if dbps < 0 then dbps = 0 end
						if ubps + dbps > 0 then
							local dst_ip = type(r.dst_ip) == "string" and r.dst_ip or ""
							local dom = type(r.domain) == "string" and r.domain or ""
							if dom == "" and dst_ip ~= "" then
								local de = dns_ips[dst_ip]
								if type(de) == "table" and type(de.h) == "string" then dom = de.h
								elseif type(de) == "string" then dom = de end
							end
							local rate_key, rate_h, rate_ip = norm_dest_entry(dom, dst_ip)
							local matched_key = rate_key and ek[rate_key] or nil
							if not matched_key and rate_ip ~= "" then
								local oh = other_hosts[src_ip]
								if not (rate_h ~= "" and oh and oh[rate_h]) then
									local ik = ip_to_key[src_ip]
									matched_key = ik and ik[rate_ip] or nil
								end
							end
							if matched_key then
								local er = ep_rate[matched_key]
								if not er then er = { up_bps = 0, dn_bps = 0 }; ep_rate[matched_key] = er end
								er.up_bps, er.dn_bps = er.up_bps + ubps, er.dn_bps + dbps
								local drr = dev_rate[src_ip]
								if not drr then drr = { up_bps = 0, dn_bps = 0 }; dev_rate[src_ip] = drr end
								drr.up_bps, drr.dn_bps = drr.up_bps + ubps, drr.dn_bps + dbps
								total_up_bps, total_dn_bps = total_up_bps + ubps, total_dn_bps + dbps
							end
						end
					end
				end
			end
		end
	end

	if is_dev_mode then
		local epmap = (resolved_ip ~= "") and find_app_bucket(devs_map[resolved_ip], cname, app_lc) or nil
		if type(epmap) == "table" then
			for key, rec in pairs(epmap) do
				if type(rec) == "table" then
					local db, pb, lt = tonumber(rec.d) or 0, tonumber(rec.p) or 0, tonumber(rec.t) or 0
					local ub, dnb = tonumber(rec.u) or 0, tonumber(rec.dn) or 0
					local qdd, qdu = tonumber(rec.dd) or 0, tonumber(rec.du) or 0
					local qpd, qpu = tonumber(rec.pd) or 0, tonumber(rec.pu) or 0
					local er = ep_rate[key]
					local eu, ed = er and er.up_bps or 0, er and er.dn_bps or 0
					total_direct, total_proxy = total_direct + db, total_proxy + pb
					total_up, total_dn = total_up + ub, total_dn + dnb
					total_dd, total_du, total_pd, total_pu = total_dd + qdd, total_du + qdu, total_pd + qpd, total_pu + qpu
					endpoints_out[#endpoints_out + 1] = {
						key = key, host = type(rec.h) == "string" and rec.h or "",
						ips = merge_ips_dedup(rec.ips, nil, MAX_DEST_IPS),
						bytes = db + pb, direct_bytes = db, proxy_bytes = pb,
						up_bytes = ub, dn_bytes = dnb,
						dd_bytes = qdd, du_bytes = qdu, pd_bytes = qpd, pu_bytes = qpu,
						up_bps = eu, dn_bps = ed,
						hits = tonumber(rec.n) or 0, last_ts = lt,
						active = ((eu + ed) > 0) or (lt > 0 and (now - lt) <= DEST_ACTIVE_SEC),
						outbound = type(rec.g) == "string" and rec.g or "", dev_count = 1,
					}
				end
			end
		end
		table.sort(endpoints_out, cmp_rate_bytes_last("key"))
	else
		local ep_agg, dev_agg = {}, {}
		for dip, amap in pairs(devs_map) do
			local epmap = find_app_bucket(amap, cname, app_lc)
			if type(epmap) == "table" then
				local dr = dev_agg[dip]
				if not dr then
					dr = {
						ip = dip, mac = ip_to_mac[dip] or "", bytes = 0, direct_bytes = 0, proxy_bytes = 0,
						up_bytes = 0, dn_bytes = 0, dd_bytes = 0, du_bytes = 0, pd_bytes = 0, pu_bytes = 0,
						endpoints_count = 0, last_ts = 0,
					}
					dev_agg[dip] = dr
				end
				for key, rec in pairs(epmap) do
					if type(rec) == "table" then
						local db, pb, lt = tonumber(rec.d) or 0, tonumber(rec.p) or 0, tonumber(rec.t) or 0
						local ub, dnb = tonumber(rec.u) or 0, tonumber(rec.dn) or 0
						local qdd, qdu = tonumber(rec.dd) or 0, tonumber(rec.du) or 0
						local qpd, qpu = tonumber(rec.pd) or 0, tonumber(rec.pu) or 0
						local h, ob = type(rec.h) == "string" and rec.h or "", type(rec.g) == "string" and rec.g or ""
						dr.direct_bytes, dr.proxy_bytes, dr.bytes = dr.direct_bytes + db, dr.proxy_bytes + pb, dr.bytes + db + pb
						dr.up_bytes, dr.dn_bytes = dr.up_bytes + ub, dr.dn_bytes + dnb
						dr.dd_bytes, dr.du_bytes = dr.dd_bytes + qdd, dr.du_bytes + qdu
						dr.pd_bytes, dr.pu_bytes = dr.pd_bytes + qpd, dr.pu_bytes + qpu
						dr.endpoints_count, dr.last_ts = dr.endpoints_count + 1, math.max(dr.last_ts, lt)
						local cur = ep_agg[key]
						if not cur then
							cur = {
								key = key, host = h, ips = {}, d = 0, p = 0, u = 0, dn = 0,
								dd = 0, du = 0, pd = 0, pu = 0, n = 0, t = 0, g = "", dev_count = 0,
							}
							ep_agg[key] = cur
						end
						if cur.host == "" and h ~= "" then cur.host = h end
						cur.d, cur.p, cur.n, cur.dev_count = cur.d + db, cur.p + pb, cur.n + (tonumber(rec.n) or 0), cur.dev_count + 1
						cur.u, cur.dn = cur.u + ub, cur.dn + dnb
						cur.dd, cur.du, cur.pd, cur.pu = cur.dd + qdd, cur.du + qdu, cur.pd + qpd, cur.pu + qpu
						if lt >= cur.t then cur.t = lt; if ob ~= "" then cur.g = ob end
						elseif cur.g == "" and ob ~= "" then cur.g = ob end
						if type(rec.ips) == "table" and #cur.ips < MAX_DEST_IPS then
							cur.ips = merge_ips_dedup(cur.ips, rec.ips, MAX_DEST_IPS)
						end
					end
				end
			end
		end

		local today_map = (type(doc.days) == "table") and doc.days[today] or nil
		if type(today_map) == "table" then
			for dkey, drec in pairs(today_map) do
				if type(drec) == "table" then
					local arow = find_app_bucket(drec.apps, cname, app_lc)
					local ab = type(arow) == "table" and (tonumber(arow.b) or 0) or 0
					if ab > 0 then
						local au, ad = tonumber(arow.u) or 0, tonumber(arow.d) or 0
						local add_b, adu_b = tonumber(arow.dd) or 0, tonumber(arow.du) or 0
						local apd_b, apu_b = tonumber(arow.pd) or 0, tonumber(arow.pu) or 0
						local dip, dmac = trim(drec.ip), norm_mac(drec.mac) or norm_mac(dkey) or ""
						if dip == "" and dmac ~= "" then dip = mac_to_ip[dmac] or "" end
						if dmac == "" and dip ~= "" then dmac = ip_to_mac[dip] or "" end
						local akey = (dip ~= "") and dip or dmac
						if akey ~= "" then
							local dr, alast = dev_agg[akey], tonumber(arow.last) or 0
							if not dr then
								dev_agg[akey] = {
									ip = dip, mac = dmac, bytes = ab, direct_bytes = 0, proxy_bytes = 0,
									up_bytes = au, dn_bytes = ad,
									dd_bytes = add_b, du_bytes = adu_b, pd_bytes = apd_b, pu_bytes = apu_b,
									endpoints_count = 0, last_ts = alast,
								}
							else
								if dr.mac == "" and dmac ~= "" then dr.mac = dmac end
								if ab > dr.bytes then dr.bytes = ab end
								if au > dr.up_bytes then dr.up_bytes = au end
								if ad > dr.dn_bytes then dr.dn_bytes = ad end
								if add_b > dr.dd_bytes then dr.dd_bytes = add_b end
								if adu_b > dr.du_bytes then dr.du_bytes = adu_b end
								if apd_b > dr.pd_bytes then dr.pd_bytes = apd_b end
								if apu_b > dr.pu_bytes then dr.pu_bytes = apu_b end
								if alast > dr.last_ts then dr.last_ts = alast end
							end
						end
					end
				end
			end
		end

		for _, cur in pairs(ep_agg) do
			local er = ep_rate[cur.key]
			local eu, ed = er and er.up_bps or 0, er and er.dn_bps or 0
			total_direct, total_proxy = total_direct + cur.d, total_proxy + cur.p
			total_up, total_dn = total_up + cur.u, total_dn + cur.dn
			total_dd, total_du = total_dd + cur.dd, total_du + cur.du
			total_pd, total_pu = total_pd + cur.pd, total_pu + cur.pu
			endpoints_out[#endpoints_out + 1] = {
				key = cur.key, host = cur.host, ips = cur.ips, bytes = cur.d + cur.p,
				direct_bytes = cur.d, proxy_bytes = cur.p, up_bytes = cur.u, dn_bytes = cur.dn,
				dd_bytes = cur.dd, du_bytes = cur.du, pd_bytes = cur.pd, pu_bytes = cur.pu,
				up_bps = eu, dn_bps = ed,
				hits = cur.n, last_ts = cur.t,
				active = ((eu + ed) > 0) or (cur.t > 0 and (now - cur.t) <= DEST_ACTIVE_SEC), outbound = cur.g, dev_count = cur.dev_count,
			}
		end
		table.sort(endpoints_out, cmp_rate_bytes_last("key"))

		for _, dr in pairs(dev_agg) do
			local dmac = dr.mac ~= "" and dr.mac or (dr.ip ~= "" and ip_to_mac[dr.ip]) or ""
			local drr = (dr.ip ~= "") and dev_rate[dr.ip] or nil
			local du, dd = drr and drr.up_bps or 0, drr and drr.dn_bps or 0
			devices_out[#devices_out + 1] = {
				ip = dr.ip, mac = dmac, name = resolve_dev_name(dr.ip, dmac, names_norm, meta.names, dev_by_mac, dev_by_ip),
				bytes = dr.bytes, direct_bytes = dr.direct_bytes, proxy_bytes = dr.proxy_bytes,
				up_bytes = dr.up_bytes, dn_bytes = dr.dn_bytes,
				dd_bytes = dr.dd_bytes, du_bytes = dr.du_bytes, pd_bytes = dr.pd_bytes, pu_bytes = dr.pu_bytes,
				up_bps = du, dn_bps = dd,
				endpoints_count = dr.endpoints_count, last_ts = dr.last_ts,
				active = ((du + dd) > 0) or (dr.last_ts > 0 and (now - dr.last_ts) <= DEST_ACTIVE_SEC),
			}
		end
		table.sort(devices_out, cmp_rate_bytes_last("ip"))
	end

	-- Apply GeoIP strictly AFTER capping endpoints (<=60) and learned_ips (<=30).
	if #endpoints_out > MAX_GLOBAL_DESTS then endpoints_out = copy_capped(endpoints_out, MAX_GLOBAL_DESTS) end
	local learned_out = copy_capped(meta.learned_ips, MAX_META_LIST)
	local ip_geos = {}
	local geo_fn = (type(D.geo_short) == "function" and D.geo_short) or S.geo_short
	if type(geo_fn) == "function" then
		local seen_geo = {}
		local function add_geo(raw)
			local cip = S.is_public_ip(raw)
			if not cip then return end
			local g = seen_geo[cip]
			if g == nil then
				local v = geo_fn(cip)
				g = (type(v) == "string") and trim(v) or ""
				seen_geo[cip] = g
			end
			if g ~= "" then
				ip_geos[cip] = g
				if raw ~= cip then ip_geos[raw] = g end
			end
		end
		for i = 1, #endpoints_out do
			local ep = endpoints_out[i]
			if type(ep) == "table" then
				add_geo(ep.key)
				if type(ep.ips) == "table" then
					for j = 1, #ep.ips do add_geo(ep.ips[j]) end
				end
			end
		end
		for i = 1, #learned_out do add_geo(learned_out[i]) end
	end

	local res = {
		success = true, app = cname,
		app_class = type(meta.app_class) == "string" and meta.app_class or "",
		app_display = (type(meta.app_display) == "string" and meta.app_display ~= "") and meta.app_display or cname,
		ip = resolved_ip, mac = resolved_mac,
		total_bytes = total_direct + total_proxy, direct_bytes = total_direct, proxy_bytes = total_proxy,
		up_bytes = total_up, dn_bytes = total_dn,
		dd_bytes = total_dd, du_bytes = total_du, pd_bytes = total_pd, pu_bytes = total_pu,
		up_bps = total_up_bps, dn_bps = total_dn_bps,
		endpoints = endpoints_out, devices = devices_out,
		sigs = copy_capped(meta.sigs, MAX_META_LIST), learned_ips = learned_out,
		ip_geos = ip_geos,
	}
	if D.ok then return D.ok(res) end
	return res
end

local function clean_honk_domain(raw)
	if type(raw) ~= "string" then return nil end
	local h = trim(raw):lower():gsub("^%.*", ""):gsub("%.*$", "")
	if h == "" or #h > 253 or not h:find(".", 1, true) or h:find("..", 1, true)
		or h:match("^%d+%.%d+%.%d+%.%d+$") or not h:match("^[%w%-]+%.[%w%.%-]+$") then
		return nil
	end
	return h
end

function M.render_honk_routing(qos_doc, app_ips, apps_doc, is_trusted_fn, trusted_map, now)
	local rules = (type(qos_doc) == "table" and type(qos_doc.rules) == "table") and qos_doc.rules or {}
	local ips_tbl = (type(app_ips) == "table") and app_ips or {}
	local apps_list = (type(apps_doc) == "table" and type(apps_doc.apps) == "table") and apps_doc.apps or {}
	local ts = tonumber(now) or now_ts()

	local app_hosts, app_hosts_lc = {}, {}
	for _, a in ipairs(apps_list) do
		if type(a) == "table" and type(a.name) == "string" and a.name ~= "" then
			local seen_h, list_h = {}, {}
			for _, sg in ipairs(a.sigs or {}) do
				local h = type(sg) == "table" and clean_honk_domain(sg.host) or nil
				if h and not seen_h[h] then seen_h[h] = true; list_h[#list_h + 1] = h end
			end
			table.sort(list_h)
			app_hosts[a.name], app_hosts_lc[a.name:lower()] = list_h, list_h
		end
	end

	local function ip_hits_trusted(norm_ip)
		if not norm_ip or norm_ip == "" then return false end
		if is_trusted_fn and is_trusted_fn(norm_ip) then return true end
		if type(trusted_map) == "table" then
			if trusted_map[norm_ip] == true or trusted_map[norm_ip] == "true" then return true end
			if norm_ip:find("/", 1, true) then
				for tp, v in pairs(trusted_map) do
					if (v == true or v == "true") and netm.cidr_match(tp, norm_ip) then return true end
				end
			end
		end
		return false
	end

	local block_lines, seen_block, want_dip, seen_dip_app = {}, {}, {}, {}
	for _, r in ipairs(rules) do
		if type(r) == "table" and type(r.app) == "string" and r.app ~= "" then
			if r.action == "block" then
				if M.is_schedule_active(r.schedule, ts) then
					local rip_raw, rip, rip_ok = trim(r.ip), "", true
					if rip_raw ~= "" then
						local norm = netm.normalize_ip(rip_raw)
						if not norm or norm:find(":", 1, true) or ip_hits_trusted(norm) then rip_ok = false else rip = norm end
					end
					if rip_ok then
						local hosts = app_hosts[r.app] or app_hosts_lc[r.app:lower()] or {}
						local bkey = rip .. "|" .. r.app
						if #hosts > 0 and not seen_block[bkey] then
							seen_block[bkey] = true
							local prefix = (rip ~= "") and ("sip(" .. rip .. ") && ") or ""
							for i = 1, #hosts, MAX_HOSTS_LINE do
								local chunk = {}
								for j = i, math.min(#hosts, i + MAX_HOSTS_LINE - 1) do chunk[#chunk + 1] = "suffix: " .. hosts[j] end
								block_lines[#block_lines + 1] = "    " .. prefix .. "domain(" .. table.concat(chunk, ", ") .. ") -> block"
							end
						end
					end
				end
			elseif not seen_dip_app[r.app] then
				seen_dip_app[r.app] = true
				for _, ip in ipairs(ips_tbl[r.app] or {}) do
					if type(ip) == "string" and ip ~= "" and not want_dip[ip] and not netm.cidr_match(ip, "198.18.0.0/15") then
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
	local j = jm()
	local lk = j and j.lock and j.lock(tmp_path(), 2) or nil
	local ok_run, res = pcall(function()
		local doc = load_doc()
		if type(doc) == "table" and type(doc.days) == "table" then
			prune_days(doc.days, now_ts())
			save_doc(doc, true, now_ts(), true)
		end
		return true
	end)
	if not ok_run then S.clear_caches() end
	if lk and j and j.unlock then j.unlock(lk) end
	return ok_run and res ~= false
end

function M.shutdown_flush(now)
	local ts = tonumber(now) or now_ts()
	local j = jm()
	local ok_all = true
	if S.doc_mem ~= nil then
		local overdue = (ts - (tonumber(S.doc_mem.last_ckpt) or 0)) >= CKPT_INTERVAL
		if S.doc_dirty or overdue then
			local lk = j and j.lock and j.lock(tmp_path(), 2) or nil
			local ok_r = pcall(function()
				if overdue then
					S.doc_mem.last_ckpt = ts
					j.save(ckpt_path(), S.doc_mem)
				end
				if j.save(tmp_path(), S.doc_mem) ~= false then
					S.doc_disk_key = S.doc_disk_key_now()
					S.doc_save_ts = ts
					S.doc_dirty = false
				else
					ok_all = false
				end
			end)
			if lk and j and j.unlock then j.unlock(lk) end
			if not ok_r then ok_all = false end
		end
	end
	if S.dests_mem ~= nil and S.dests_dirty then
		local lk_d = j and j.lock and j.lock(dests_path(), 2) or nil
		local ok_d = pcall(function()
			if j.save(dests_path(), S.dests_mem) ~= false then
				S.dests_disk_key = S.dests_disk_key_now()
				S.dests_save_ts = ts
				S.dests_dirty = false
			else
				ok_all = false
			end
		end)
		if lk_d and j and j.unlock then j.unlock(lk_d) end
		if not ok_d then ok_all = false end
	end
	return ok_all
end

return M
