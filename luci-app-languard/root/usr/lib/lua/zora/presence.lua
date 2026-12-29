-- zora/presence.lua — 24h per-device online presence timeline & transition history
-- Hot samples go to /tmp/zora-presence.json (tmpfs); /etc/zora/presence.json
-- is checkpointed at most once every 15 minutes (900s) when dirty.

local sys = require "luci.sys"
local nixio = require "nixio"
local ok_fs, fs = pcall(require, "nixio.fs")
if not ok_fs then fs = nil end
local jsonm = require "zora.json"
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local M, D = {}, {}
do
	local ok_n, nm = pcall(require, "zora.net")
	if ok_n and type(nm) == "table" then M._netm = nm end
end
local SLOT_SEC, NUM_SLOTS = 900, 96
local OFFLINE_GRACE_SEC, OFFLINE_MISS_LIMIT, MAX_L2_PROBES = 90, 2, 12
local MIN_SAMPLE_SEC, MAX_EVENTS, FLUSH_INTERVAL = 10, 300, 900
local PRUNE_SLOT_AGE = 900 * 100
local LIVE_NUD = { REACHABLE = true, DELAY = true, PROBE = true, PERMANENT = true }

local shq = util and util.shq or jsonm.shq
local function sdir() return D.STATE_DIR or "/etc/zora" end
local function p_tmp() return D.PRESENCE_TMP or "/tmp/zora-presence.json" end
local function p_file() return D.PRESENCE_FILE or (sdir() .. "/presence.json") end
local function live_file() return D.LIVE_FILE or "/tmp/zora-traffic-live.json" end
local function hist_tmp() return D.HIST_TMP or "/tmp/zora-traffic-hist.json" end
local function hist_file() return D.HIST_FILE or (sdir() .. "/traffic_history.json") end
local function known_file() return D.KNOWN_FILE or (sdir() .. "/known_devices.json") end
local function now_ts() if D.now_fn then return D.now_fn() end return os.time() end
local function trim(s) if D.trim then return D.trim(s) end return util and util.trim(s) or (tostring(s or ""):match("^%s*(.-)%s*$")) end
local function load_json_map(p, s) if D.load_json_map then return D.load_json_map(p, s) end return jsonm.load(p, s) end
local function load_json_cached(p, s)
	if jsonm and jsonm.load_cached then return jsonm.load_cached(p, s) end
	return load_json_map(p, s)
end
local function save_json_map(p, t)
	local ok_s
	if D.save_json_map then ok_s = D.save_json_map(p, t) else ok_s = jsonm.save(p, t) end
	if jsonm and jsonm.invalidate_cache then jsonm.invalidate_cache(p) end
	return ok_s
end
local function ok(t) if D.ok then return D.ok(t) end t = t or {}; t.success = true; t.running = true; return t end

local function first_ne(a, b, c, d)
	if type(a) == "string" and a ~= "" then return a end
	if type(b) == "string" and b ~= "" then return b end
	if type(c) == "string" and c ~= "" then return c end
	if type(d) == "string" and d ~= "" then return d end
	return ""
end

local function sum4(arr)
	return (tonumber(arr[1]) or 0) + (tonumber(arr[2]) or 0) + (tonumber(arr[3]) or 0) + (tonumber(arr[4]) or 0)
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") or m == "00:00:00:00:00:00" then return nil end
	return m
end

local function is_valid_ipv4(ip)
	if type(ip) ~= "string" or ip == "" then return false end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return false end
	return tonumber(a) <= 255 and tonumber(b) <= 255 and tonumber(c) <= 255 and tonumber(d) <= 255
end

local function load_doc(need_created, read_only)
	local loader = read_only and load_json_cached or load_json_map
	local doc = loader(p_tmp(), function() return nil end)
	local valid = doc and type(doc.devs) == "table" and (not need_created or doc.created_ts)
	if valid then return doc, false end
	doc = loader(p_file(), function() return nil end)
	valid = doc and type(doc.devs) == "table" and (not need_created or doc.created_ts)
	return valid and doc or nil, true
end

local function load_names()
	local raw
	if D.load_names then raw = D.load_names() else raw = load_json_cached(D.NAME_FILE or (sdir() .. "/names.json"), function() return {} end) end
	local out = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do
			local nm = norm_mac(k)
			if nm and type(v) == "string" and v ~= "" then out[nm] = v end
		end
	end
	return out
end

local function load_hist()
	local h = load_json_cached(hist_tmp(), function() return nil end)
	if not h or type(h.hours) ~= "table" then
		h = load_json_cached(hist_file(), function() return nil end)
	end
	if not h or type(h.hours) ~= "table" then return { hours = {}, days = {} } end
	return h
end

local function clean_dev(d)
	if type(d) ~= "string" then return nil end
	d = trim(d):match("^([^%s]+)")
	if not d or d == "" or not d:match("^[%w%-%._]+$") then return nil end
	return d
end

local function detect_lan_dev()
	if fs and fs.access and fs.access("/sys/class/net/br-lan") ~= nil then return "br-lan" end
	if util and util.uci_get_path then
		local ok1, v1 = pcall(util.uci_get_path, "network.lan.device")
		local d1 = ok1 and clean_dev(v1) or nil
		if d1 and d1 ~= "lo" then return d1 end
		local ok2, v2 = pcall(util.uci_get_path, "network.lan.ifname")
		local d2 = ok2 and clean_dev(v2) or nil
		if d2 and d2 ~= "lo" then return d2 end
	end
	return "br-lan"
end

local function detect_wan_dev()
	local rf = io.open("/proc/net/route", "r")
	if rf then
		local first = true
		for line in rf:lines() do
			if first then first = false
			else
				local iface, dest, flags = line:match("^(%S+)%s+(%x+)%s+%x+%s+(%x+)")
				if iface and dest == "00000000" and flags and ((tonumber(flags, 16) or 0) % 2) == 1 then
					local d = clean_dev(iface)
					if d and d ~= "lo" then rf:close(); return d end
				end
			end
		end
		rf:close()
	end
	if util and util.uci_get_path then
		local ok1, v1 = pcall(util.uci_get_path, "network.wan.device")
		local d1 = ok1 and clean_dev(v1) or nil
		if d1 and d1 ~= "lo" then return d1 end
		local ok2, v2 = pcall(util.uci_get_path, "network.wan.ifname")
		local d2 = ok2 and clean_dev(v2) or nil
		if d2 and d2 ~= "lo" then return d2 end
	end
	if fs and fs.access and fs.access("/sys/class/net/pppoe-wan") ~= nil then return "pppoe-wan" end
	return "eth1"
end

function M._get_lan_topo(now)
	now = tonumber(now) or now_ts()
	local topo = nil
	if D.lan_topology ~= nil then
		local src = (type(D.lan_topology) == "function") and D.lan_topology(now) or D.lan_topology
		if type(src) == "table" then
			if type(src.subnets) == "table" and type(src.devs) == "table" then
				topo = src
			elseif M._netm and M._netm.build_lan_topology then
				local list = (type(src.subnets) == "table") and src.subnets or src
				topo = M._netm.build_lan_topology(list, { ts = now })
			end
		end
	end
	if not topo and M._netm and M._netm.get_lan_topology then
		local ok_t, t = pcall(M._netm.get_lan_topology, now)
		if ok_t and type(t) == "table" and type(t.devs) == "table" and #t.devs > 0 then
			topo = t
		end
	end
	if not topo then
		local dev = detect_lan_dev()
		topo = {
			v = 2, ts = now, devs = { dev }, dev_set = { [dev] = true },
			router_ips = {}, primary_dev = dev, subnets = {},
		}
	end
	return topo
end

local function default_probe_l2_batch(ips, dev_by_ip)
	local valid, seen = {}, {}
	for _, ip in ipairs(ips or {}) do
		if is_valid_ipv4(ip) and not seen[ip] then
			seen[ip] = true; valid[#valid + 1] = ip
			if #valid >= MAX_L2_PROBES then break end
		end
	end
	if #valid == 0 then return {} end
	local out = "/tmp/zora-arp-probe." .. tostring(nixio.getpid())
	local qout = shq(out)
	local topo = M._get_lan_topo()
	local fallback_dev = clean_dev(type(topo) == "table" and (topo.primary_dev or (type(topo.devs) == "table" and topo.devs[1])) or nil) or "br-lan"
	local lines = { "rm -f " .. qout }
	for _, ip in ipairs(valid) do
		local iface = clean_dev(type(dev_by_ip) == "table" and dev_by_ip[ip] or nil)
			or clean_dev(M._netm and M._netm.dev_for_ip and M._netm.dev_for_ip(ip, topo) or nil)
			or fallback_dev
		local qip, qif = shq(ip), shq(iface)
		if iface == "br-lan" then
			lines[#lines + 1] = string.format(
				"( (arping -q -I br-lan -f -c 2 -w 2 %s >/dev/null 2>&1 || ping -c 1 -W 1 %s >/dev/null 2>&1) && echo %s >> %s ) &",
				qip, qip, qip, qout)
		else
			lines[#lines + 1] = string.format(
				"( (arping -q -I %s -f -c 2 -w 2 %s >/dev/null 2>&1 || ping -c 1 -W 1 %s >/dev/null 2>&1) && echo %s >> %s ) &",
				qif, qip, qip, qip, qout)
		end
	end
	lines[#lines + 1] = "wait"
	os.execute(table.concat(lines, "\n"))
	local alive, f = {}, io.open(out, "r")
	if f then
		for line in f:lines() do local ip = trim(line); if is_valid_ipv4(ip) then alive[ip] = true end end
		f:close()
	end
	os.remove(out)
	return alive
end

local function probe_l2_batch(ips, dev_by_ip)
	if type(ips) ~= "table" or #ips == 0 then return {} end
	local raw
	if D.probe_l2_batch then raw = D.probe_l2_batch(ips, dev_by_ip) else raw = default_probe_l2_batch(ips, dev_by_ip) end
	local alive = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do
			if type(k) == "string" and v then alive[k] = true
			elseif type(k) == "number" and type(v) == "string" and v ~= "" then alive[v] = true end
		end
	end
	return alive
end

local function read_neigh_map()
	local by_mac, by_ip, ip_dev = {}, {}, {}
	local mac_rank, ip_rank = {}, {}
	local function nud_rank(nud, is_live)
		if is_live then return 3 end
		if nud == "STALE" then return 2 end
		return 1
	end
	local function record(mac, ip, nud, dev)
		local is_live = LIVE_NUD[nud] == true
		local rank = nud_rank(nud, is_live)
		local dname = clean_dev(dev)
		if not by_mac[mac] or rank > (mac_rank[mac] or 0) then
			mac_rank[mac] = rank
			by_mac[mac] = { ip = ip, nud = nud, live = is_live, stale = (nud == "STALE"), dev = dname }
		end
		if ip ~= "" and (not by_ip[ip] or rank > (ip_rank[ip] or 0)) then
			ip_rank[ip] = rank
			by_ip[ip] = mac
			if dname then ip_dev[ip] = dname end
		end
	end
	local function parse_lines(raw, dev_hint)
		for line in tostring(raw or ""):gmatch("[^\n]+") do
			local ip = line:match("^(%d+%.%d+%.%d+%.%d+)%s+")
			local mac = norm_mac(line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)"))
			if ip and mac then
				local nud = (line:match("%s+(%S+)%s*$") or ""):upper()
				local dev = dev_hint or line:match("%sdev%s+(%S+)")
				record(mac, ip, nud, dev)
			end
		end
	end
	if D.read_neigh then
		local r = D.read_neigh()
		if type(r) == "table" then
			for k, v in pairs(r) do
				local mac = norm_mac(k)
				if mac and type(v) == "table" then
					local nud, ip = tostring(v.nud or ""):upper(), tostring(v.ip or "")
					record(mac, ip, nud, v.dev)
				end
			end
			return by_mac, by_ip, ip_dev
		end
		parse_lines(r, nil)
		return by_mac, by_ip, ip_dev
	end
	local topo = M._get_lan_topo()
	local devs = (type(topo) == "table" and type(topo.devs) == "table" and #topo.devs > 0) and topo.devs or { detect_lan_dev() }
	local exec_fn = D.exec or sys.exec
	for i = 1, #devs do
		local dev = clean_dev(devs[i])
		if dev and dev ~= "lo" then
			local raw = exec_fn("ip -4 neigh show dev " .. shq(dev) .. " 2>/dev/null") or ""
			parse_lines(raw, dev)
		end
	end
	return by_mac, by_ip, ip_dev
end

local function cmp_events(a, b)
	local ta, tb = tonumber(a.ts) or 0, tonumber(b.ts) or 0
	if ta ~= tb then return ta > tb end
	if (a.kind or "") ~= (b.kind or "") then return (a.kind or "") < (b.kind or "") end
	return (a.mac or "") < (b.mac or "")
end

local function sort_and_trim_events(doc)
	if type(doc.events) ~= "table" then doc.events = {} end
	table.sort(doc.events, cmp_events)
	while #doc.events > MAX_EVENTS do table.remove(doc.events) end
end

local function push_event(doc, ev)
	if type(doc.events) ~= "table" then doc.events = {} end
	table.insert(doc.events, 1, ev)
	sort_and_trim_events(doc)
end

local function ensure_dev(doc, mac, dv, neigh, known_entry, now, custom_name)
	local d, dev_changed = doc.devs[mac], false
	local k_first = (type(known_entry) == "table" and tonumber(known_entry.first)) or 0
	if type(d) ~= "table" then
		d = {
			mac = mac, ip = "", name = "", vendor = "",
			online = false, online_since = 0, offline_since = 0,
			last_seen = 0, miss_count = 0,
			first_seen = k_first > 0 and k_first or now, slots = {},
		}
		doc.devs[mac] = d; dev_changed = true
	end
	if type(d.slots) ~= "table" then d.slots = {} end
	if d.offline_since == nil then d.offline_since = 0 end
	if d.miss_count == nil then d.miss_count = 0 end

	local ip = first_ne(dv and dv.ip, neigh and neigh.ip, d.ip)
	local name = first_ne(custom_name, dv and dv.host, d.name)
	local vendor = first_ne(dv and dv.vendor, d.vendor)
	if d.ip ~= ip or d.name ~= name or d.vendor ~= vendor then dev_changed = true end
	d.mac, d.ip, d.name, d.vendor = mac, ip, name, vendor
	if k_first > 0 and ((tonumber(d.first_seen) or 0) == 0 or k_first < tonumber(d.first_seen)) then
		d.first_seen = k_first
	elseif (tonumber(d.first_seen) or 0) == 0 then
		d.first_seen = now
	end
	return d, dev_changed
end

local function has_conflicting_event(events, mac, ts, kind)
	for _, ev in ipairs(events or {}) do
		if type(ev) == "table" and ev.mac == mac then
			local ets = tonumber(ev.ts) or 0
			if ev.inferred ~= true and math.abs(ets - ts) < 3600 then return true end
			if ev.inferred == true and ets == ts and ev.kind == kind then return true end
		end
	end
	return false
end

local function backfill_events_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known)
	if type(hist.hours) ~= "table" then doc.hist_events_backfilled = now; return end
	local created_hour = math.floor((tonumber(doc.created_ts) or now) / 3600) * 3600
	local ht = math.floor((now - 86400) / 3600) * 3600
	local obs_hours, seen_hk = {}, {}
	while ht < created_hour do
		local hkey = os.date("%Y-%m-%d %H", ht)
		if not seen_hk[hkey] then
			seen_hk[hkey] = true
			local hb = hist.hours[hkey]
			if type(hb) == "table" then
				obs_hours[#obs_hours + 1] = { ts = ht, hkey = hkey, dev = type(hb.dev) == "table" and hb.dev or {} }
			end
		end
		ht = ht + 3600
	end
	if #obs_hours >= 2 then
		local active_by_mac = {}
		for idx, h in ipairs(obs_hours) do
			for ip, arr in pairs(h.dev) do
				local mac = dev_by_ip[ip]
				if mac and type(arr) == "table" and sum4(arr) > 0 then
					active_by_mac[mac] = active_by_mac[mac] or {}
					active_by_mac[mac][idx] = true
				end
			end
		end
		for mac, hmap in pairs(active_by_mac) do
			local active_cnt = 0
			for i = 1, #obs_hours do if hmap[i] then active_cnt = active_cnt + 1 end end
			if active_cnt > 0 and active_cnt < #obs_hours then
				local d = ensure_dev(doc, mac, dev_by_mac[mac], nil, known[mac], now)
				local prev, run_start = (hmap[1] == true), obs_hours[1].ts
				for i = 2, #obs_hours do
					local cur = (hmap[i] == true)
					if cur ~= prev then
						local ev_ts = obs_hours[i].ts
						local kind = cur and "online" or "offline"
						if not has_conflicting_event(doc.events, mac, ev_ts, kind) then
							doc.events[#doc.events + 1] = {
								ts = ev_ts, kind = kind, mac = mac, ip = d.ip or "",
								name = d.name or "", vendor = d.vendor or "",
								duration_s = math.max(0, ev_ts - run_start), inferred = true,
							}
						end
						run_start, prev = ev_ts, cur
					end
				end
				if prev == false and d.online ~= true and (tonumber(d.offline_since) or 0) == 0 then
					d.offline_since = run_start
				end
			end
		end
		sort_and_trim_events(doc)
	end
	doc.hist_events_backfilled = now
end

local function backfill_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known)
	local created_ts = tonumber(doc.created_ts) or now
	local created_slot = math.floor(created_ts / SLOT_SEC) * SLOT_SEC
	local st = math.floor(now / SLOT_SEC) * SLOT_SEC - (NUM_SLOTS - 1) * SLOT_SEC
	if type(hist.hours) == "table" then
		while st < created_slot do
			local hb = hist.hours[os.date("%Y-%m-%d %H", st)]
			if hb and type(hb.dev) == "table" then
				local sk = tostring(st)
				for ip, arr in pairs(hb.dev) do
					local mac = dev_by_ip[ip]
					if mac and type(arr) == "table" then
						local bytes = sum4(arr)
						if bytes > 0 then
							local d = ensure_dev(doc, mac, dev_by_mac[mac], nil, known[mac], now)
							local val = (bytes >= 4096) and 2 or 1
							if val > (tonumber(d.slots[sk]) or 0) then d.slots[sk] = val end
							local slot_end = math.min(created_ts, st + SLOT_SEC - 1)
							if slot_end > (tonumber(d.last_seen) or 0) then d.last_seen = slot_end end
							if st < (tonumber(d.first_seen) or now) then d.first_seen = st end
						end
					end
				end
			end
			st = st + SLOT_SEC
		end
	end
	doc.backfilled_at = now
end

function M.setup(deps) D = deps or {} end

local function with_lock(fn)
	local lk = jsonm.lock(p_tmp(), 2)
	local ok_run, res = pcall(fn)
	if lk then jsonm.unlock(lk) end
	return ok_run, res
end

local function sample_unlocked(now)
	local doc, is_cold_init = load_doc(true)
	if not doc then
		doc = {
			created_ts = now, last_sample = 0, last_flush = 0,
			backfilled_at = 0, hist_events_backfilled = 0, devs = {}, events = {},
		}
	end
	if type(doc.events) ~= "table" then doc.events = {} end

	local last_s = tonumber(doc.last_sample) or 0
	if not is_cold_init and doc.hist_events_backfilled and last_s > 0
		and (now - last_s) >= 0 and (now - last_s) < MIN_SAMPLE_SEC then
		return doc
	end

	local dev_list = (D.collect_devices_lite and D.collect_devices_lite()) or {}
	local names = load_names()
	local known = load_json_cached(known_file(), function() return {} end)
	local live = load_json_cached(live_file(), function() return nil end)
	local hist = load_hist()
	local neigh_by_mac, neigh_by_ip, neigh_dev_by_ip = read_neigh_map()

	local dev_by_mac, dev_by_ip = {}, {}
	for _, dv in ipairs(dev_list) do
		local mac = norm_mac(dv.mac)
		if mac then
			dev_by_mac[mac] = dv
			if dv.ip and dv.ip ~= "" and not dev_by_ip[dv.ip] then dev_by_ip[dv.ip] = mac end
		end
	end
	for ip, mac in pairs(neigh_by_ip) do if not dev_by_ip[ip] then dev_by_ip[ip] = mac end end
	local pol_p = jsonm.load_storage_policy and jsonm.load_storage_policy(D.STATE_DIR) or nil
	local prune_dev_age = ((pol_p and pol_p.presence_days) or 7) * 86400
	for mac, d in pairs(doc.devs) do
		local nm = norm_mac(mac)
		if nm and type(d) == "table" and d.ip and d.ip ~= "" and not dev_by_ip[d.ip] then dev_by_ip[d.ip] = nm end
	end

	local changed = false
	if not doc.backfilled_at or tonumber(doc.backfilled_at) == 0 then
		backfill_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known); changed = true
	end
	if not doc.hist_events_backfilled or tonumber(doc.hist_events_backfilled) == 0 then
		backfill_events_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known); changed = true
	end

	local cur_slot = math.floor(now / SLOT_SEC) * SLOT_SEC
	local cur_hkey = os.date("%Y-%m-%d %H", now)
	local live_fresh = (type(live) == "table" and (now - (tonumber(live.ts) or 0)) <= 120)
	local live_bps = (live_fresh and type(live.bps) == "table") and live.bps or {}
	local live_dt = math.max(1, (live_fresh and tonumber(live.dt)) or 2)
	local cur_hb = (type(hist.hours) == "table" and type(hist.hours[cur_hkey]) == "table"
		and type(hist.hours[cur_hkey].dev) == "table") and hist.hours[cur_hkey].dev or {}

	local all_macs, mac_list = {}, {}
	for mac in pairs(dev_by_mac) do all_macs[mac] = true end
	for mac in pairs(neigh_by_mac) do all_macs[mac] = true end
	for mac in pairs(doc.devs) do local nm = norm_mac(mac); if nm then all_macs[nm] = true end end
	for mac in pairs(all_macs) do mac_list[#mac_list + 1] = mac end
	table.sort(mac_list)

	local slot_cutoff, cur_sk = now - PRUNE_SLOT_AGE, tostring(cur_slot)
	local evals, probe_candidates, cand_seen = {}, {}, {}

	for _, mac in ipairs(mac_list) do
		local dv, neigh = dev_by_mac[mac], neigh_by_mac[mac]
		local d, dev_changed = ensure_dev(doc, mac, dv, neigh, known[mac], now, names[mac])
		if dev_changed then changed = true end
		local ip = d.ip or ""
		local b = (ip ~= "" and type(live_bps[ip]) == "table") and live_bps[ip] or nil
		local bps_total = b and ((tonumber(b.du) or 0) + (tonumber(b.dd) or 0) + (tonumber(b.pu) or 0) + (tonumber(b.pd) or 0)) or 0
		local h_arr = (ip ~= "" and type(cur_hb[ip]) == "table") and cur_hb[ip] or nil
		local h_bytes = h_arr and sum4(h_arr) or 0
		local h_delta = (d.last_hb_key == cur_hkey) and math.max(0, h_bytes - (tonumber(d.last_hb_bytes) or 0)) or h_bytes
		if h_bytes > 0 or d.last_hb_key ~= cur_hkey then d.last_hb_key, d.last_hb_bytes = cur_hkey, h_bytes end

		-- Bare conntrack count is excluded: idle TCP sockets linger up to 3600s after Wi-Fi disconnect.
		local seen_now = (neigh and neigh.live == true) or (is_cold_init and neigh and neigh.stale == true)
			or (bps_total > 0) or (h_delta > 0)
		local active_traffic = (bps_total * live_dt > 1024) or (bps_total > 1024) or (h_delta > 1024)

		if not seen_now and d.online == true and (now - (tonumber(d.last_seen) or 0)) >= OFFLINE_GRACE_SEC
			and is_valid_ipv4(ip) and not cand_seen[ip] and #probe_candidates < MAX_L2_PROBES then
			cand_seen[ip] = true; probe_candidates[#probe_candidates + 1] = ip
			if neigh and neigh.dev and not neigh_dev_by_ip[ip] then neigh_dev_by_ip[ip] = neigh.dev end
		end
		evals[#evals + 1] = { mac = mac, neigh = neigh, d = d, ip = ip, seen_now = seen_now, active_traffic = active_traffic }
	end

	local l2_alive = (#probe_candidates > 0) and probe_l2_batch(probe_candidates, neigh_dev_by_ip) or {}

	for _, ev in ipairs(evals) do
		local mac, neigh, d, ip = ev.mac, ev.neigh, ev.d, ev.ip
		if ev.seen_now then
			d.miss_count = 0
			if d.online ~= true then
				local off_ts = tonumber(d.offline_since) or 0
				local off_dur = (off_ts > 0 and now > off_ts) and (now - off_ts) or 0
				d.online, d.online_since, d.offline_since, changed = true, now, 0, true
				if not is_cold_init then
					push_event(doc, {
						ts = now, kind = "online", mac = mac, ip = ip,
						name = d.name or "", vendor = d.vendor or "", duration_s = off_dur, inferred = false,
					})
				end
			else
				if (tonumber(d.online_since) or 0) == 0 then d.online_since = now end
				d.offline_since = 0
			end
			d.last_seen = now
			local want_val = ev.active_traffic and 2 or 1
			if want_val > (tonumber(d.slots[cur_sk]) or 0) then d.slots[cur_sk] = want_val; changed = true end
		elseif d.online == true then
			local ls = tonumber(d.last_seen) or 0
			if (now - ls) >= OFFLINE_GRACE_SEC then
				local can_probe = is_valid_ipv4(ip)
				if can_probe and l2_alive[ip] then
					d.last_seen, d.miss_count, d.online, d.offline_since = now, 0, true, 0
					if (tonumber(d.slots[cur_sk]) or 0) < 1 then d.slots[cur_sk] = 1; changed = true end
				elseif (not can_probe) or cand_seen[ip] then
					d.miss_count = (tonumber(d.miss_count) or 0) + 1
					if d.miss_count >= OFFLINE_MISS_LIMIT then
						local ev_ts = (ls > 0) and ls or now
						local os_ts = tonumber(d.online_since) or 0
						local dur = (os_ts > 0 and ev_ts > os_ts) and (ev_ts - os_ts) or 0
						d.online, d.online_since, d.offline_since, d.miss_count, changed = false, 0, ev_ts, 0, true
						push_event(doc, {
							ts = ev_ts, kind = "offline", mac = mac, ip = ip,
							name = d.name or "", vendor = d.vendor or "", duration_s = dur, inferred = false,
						})
					end
				end
			else
				d.miss_count = 0
			end
		else
			d.miss_count = 0
		end

		local rm_keys = {}
		for k in pairs(d.slots) do if (tonumber(k) or 0) < slot_cutoff then rm_keys[#rm_keys + 1] = k end end
		if #rm_keys > 0 then
			for _, k in ipairs(rm_keys) do d.slots[k] = nil end
			changed = true
		end
		if not dev_by_mac[mac] and not neigh and d.online ~= true
			and next(d.slots) == nil and (now - (tonumber(d.last_seen) or 0)) > prune_dev_age then
			doc.devs[mac] = nil; changed = true
		end
	end

	-- CE-16c: dirty-gated flash checkpoint
	if changed then doc.dirty = true end
	doc.last_sample = now
	if doc.dirty == true and (now - (tonumber(doc.last_flush) or 0)) >= FLUSH_INTERVAL then
		doc.last_flush = now; doc.dirty = false
		save_json_map(p_file(), doc)
	end
	save_json_map(p_tmp(), doc)
	return doc
end

function M.sample(now_override)
	local now = tonumber(now_override) or now_ts()
	local cached = load_json_cached(p_tmp(), function() return nil end)
	if cached and type(cached.devs) == "table" and cached.created_ts and cached.hist_events_backfilled then
		local last_s = tonumber(cached.last_sample) or 0
		if last_s > 0 and (now - last_s) >= 0 and (now - last_s) < MIN_SAMPLE_SEC then
			return cached
		end
	end
	local ok_run, res = with_lock(function() return sample_unlocked(now) end)
	if not ok_run then return nil, res end
	return res
end

function M.apply_storage_policy()
	local now = now_ts()
	local pol_p = jsonm.load_storage_policy and jsonm.load_storage_policy(D.STATE_DIR) or nil
	local prune_dev_age = ((pol_p and pol_p.presence_days) or 7) * 86400
	local ok_run, res = with_lock(function()
		local doc = load_doc(false)
		if not doc then return true end
		local changed = false
		for mac, d in pairs(doc.devs or {}) do
			if type(d) == "table" and d.online ~= true and (now - (tonumber(d.last_seen) or 0)) > prune_dev_age then
				doc.devs[mac] = nil; changed = true
			end
		end
		if changed then save_json_map(p_tmp(), doc); save_json_map(p_file(), doc) end
		return true
	end)
	return ok_run and res ~= false
end

function M.ip_to_mac()
	local doc = load_doc(false, true)
	local out, best_ts = {}, {}
	if type(doc) == "table" and type(doc.devs) == "table" then
		for mac, d in pairs(doc.devs) do
			local nm = norm_mac(mac)
			if nm and type(d) == "table" and type(d.ip) == "string" and d.ip ~= "" then
				local ts = math.max(tonumber(d.last_seen) or 0, tonumber(d.online_since) or 0, tonumber(d.first_seen) or 0)
				if best_ts[d.ip] == nil or ts > best_ts[d.ip] or (ts == best_ts[d.ip] and nm < out[d.ip]) then
					best_ts[d.ip], out[d.ip] = ts, nm
				end
			end
		end
	end
	return out
end

function M.update_name(mac, name)
	local nm = norm_mac(mac)
	if not nm then return false end
	name = trim(name)
	local ok_run, res = with_lock(function()
		local doc = load_doc(false)
		if not doc then return false end
		local changed = false
		for k, d in pairs(doc.devs) do
			if norm_mac(k) == nm and type(d) == "table" then d.name = name; changed = true end
		end
		for _, ev in ipairs(doc.events or {}) do
			if type(ev) == "table" and norm_mac(ev.mac) == nm then ev.name = name; changed = true end
		end
		if changed then doc.dirty = true; return save_json_map(p_tmp(), doc) end
		return false
	end)
	return ok_run and res == true
end

function M.view(now_override)
	local now = tonumber(now_override) or now_ts()
	local feat = jsonm.load_features and jsonm.load_features(sdir()) or nil
	local pres_enabled = (not feat) or (feat.presence ~= false)
	local doc = load_json_cached(p_tmp(), function() return nil end)
	-- CE-17b: when presence feature is disabled, view() stays strictly read-only
	if not pres_enabled then
		if not doc or type(doc.devs) ~= "table" then doc = load_json_cached(p_file(), function() return nil end) end
	elseif not doc or type(doc.devs) ~= "table" or not doc.hist_events_backfilled
		or (now - (tonumber(doc.last_sample) or 0)) > 60 then
		doc = M.sample(now)
	end
	if type(doc) ~= "table" then doc = { devs = {}, events = {} } end

	local names, dev_by_mac = load_names(), {}
	for _, dv in ipairs((D.collect_devices_lite and D.collect_devices_lite()) or {}) do
		local mac = norm_mac(dv.mac); if mac then dev_by_mac[mac] = dv end
	end

	local live = load_json_cached(live_file(), function() return nil end)
	local live_fresh = (type(live) == "table" and (now - (tonumber(live.ts) or 0)) <= 120)
	local live_bps = (live_fresh and type(live.bps) == "table") and live.bps or {}
	local live_conns = (live_fresh and type(live.conns) == "table") and live.conns or {}

	local hist, bytes_by_ip, seen_h = load_hist(), {}, {}
	for h = 0, 24 do
		local hkey = os.date("%Y-%m-%d %H", now - h * 3600)
		if not seen_h[hkey] then
			seen_h[hkey] = true
			local hb = hist.hours[hkey]
			if hb and type(hb.dev) == "table" then
				for ip, arr in pairs(hb.dev) do
					if type(arr) == "table" then bytes_by_ip[ip] = (bytes_by_ip[ip] or 0) + sum4(arr) end
				end
			end
		end
	end

	local ev_cutoff, events_out, ev_count_by_mac, flapped_devices, events_24h = now - 86400, {}, {}, 0, 0
	for _, ev in ipairs(doc.events or {}) do
		if type(ev) == "table" then
			local ev_ts = tonumber(ev.ts) or 0
			local emac = norm_mac(ev.mac) or tostring(ev.mac or "")
			local dev_d, dv = doc.devs and doc.devs[emac], dev_by_mac[emac]
			events_out[#events_out + 1] = {
				ts = ev_ts, kind = ev.kind or "online", mac = emac,
				ip = first_ne(ev.ip, dv and dv.ip, dev_d and dev_d.ip),
				name = first_ne(emac ~= "" and names[emac] or nil, dv and dv.host, dev_d and dev_d.name, ev.name),
				vendor = first_ne(dv and dv.vendor, dev_d and dev_d.vendor, ev.vendor),
				duration_s = tonumber(ev.duration_s) or 0, inferred = (ev.inferred == true),
			}
			if ev_ts >= ev_cutoff then
				events_24h = events_24h + 1
				if emac ~= "" then
					if not ev_count_by_mac[emac] then ev_count_by_mac[emac] = 1; flapped_devices = flapped_devices + 1
					else ev_count_by_mac[emac] = ev_count_by_mac[emac] + 1 end
				end
			end
		end
	end
	table.sort(events_out, cmp_events)

	local end_ts = math.floor(now / SLOT_SEC) * SLOT_SEC
	local start_ts = end_ts - (NUM_SLOTS - 1) * SLOT_SEC
	local devices, any_slot_seen, online_now, active_now = {}, {}, 0, 0
	for mac, d in pairs(doc.devs or {}) do
		local nm = norm_mac(mac)
		if nm and type(d) == "table" then
			local dv = dev_by_mac[nm]
			local ip = first_ne(dv and dv.ip, d.ip)
			local slots, online_slots, active_slots = {}, 0, 0
			local smap = type(d.slots) == "table" and d.slots or {}
			for i = 0, NUM_SLOTS - 1 do
				local st = start_ts + i * SLOT_SEC
				local v = tonumber(smap[tostring(st)]) or tonumber(smap[st]) or 0
				if v ~= 1 and v ~= 2 then v = 0 end
				slots[i + 1] = v
				if v >= 1 then online_slots = online_slots + 1; any_slot_seen[i + 1] = true end
				if v == 2 then active_slots = active_slots + 1 end
			end
			local conns = (ip ~= "" and tonumber(live_conns[ip])) or 0
			local b = (ip ~= "" and type(live_bps[ip]) == "table") and live_bps[ip] or nil
			local dn_bps = b and ((tonumber(b.dd) or 0) + (tonumber(b.pd) or 0)) or 0
			local up_bps = b and ((tonumber(b.du) or 0) + (tonumber(b.pu) or 0)) or 0
			local is_online = (d.online == true)
			local is_active = is_online and ((dn_bps + up_bps > 0) or (conns > 0) or (not live_fresh and (slots[NUM_SLOTS] or 0) == 2))
			if is_online then online_now = online_now + 1 end
			if is_active then active_now = active_now + 1 end

			devices[#devices + 1] = {
				mac = nm, ip = ip,
				name = first_ne(names[nm], dv and dv.host, d.name),
				vendor = first_ne(dv and dv.vendor, d.vendor),
				online = is_online, active = is_active, blocked = (dv and dv.blocked == true) or false,
				always_online = false, online_since = tonumber(d.online_since) or 0,
				offline_since = tonumber(d.offline_since) or 0, last_seen = tonumber(d.last_seen) or 0,
				first_seen = tonumber(d.first_seen) or 0, online_slots = online_slots, active_slots = active_slots,
				uptime_24h_pct = math.floor((online_slots * 1000 / NUM_SLOTS) + 0.5) / 10,
				bytes_24h = (ip ~= "" and bytes_by_ip[ip]) or 0, conns = conns, dn_bps = dn_bps, up_bps = up_bps, slots = slots,
			}
		end
	end

	local steady_online = 0
	for _, dev in ipairs(devices) do
		if dev.online and (ev_count_by_mac[dev.mac] or 0) == 0 then
			local obs_cnt, obs_ok = 0, true
			for i = 1, NUM_SLOTS do
				if any_slot_seen[i] then
					obs_cnt = obs_cnt + 1
					if (dev.slots[i] or 0) == 0 then obs_ok = false; break end
				end
			end
			if (obs_cnt > 0 and obs_ok) or (dev.online_since > 0 and dev.online_since <= (now - 20 * 3600)) then
				dev.always_online = true; steady_online = steady_online + 1
			end
		end
	end

	table.sort(devices, function(a, b)
		if a.online ~= b.online then return a.online end
		if a.active ~= b.active then return a.active end
		if a.online_slots ~= b.online_slots then return a.online_slots > b.online_slots end
		if a.bytes_24h ~= b.bytes_24h then return a.bytes_24h > b.bytes_24h end
		return a.mac < b.mac
	end)

	return ok({
		ts = now, slot_sec = SLOT_SEC, slot_count = NUM_SLOTS, start_ts = start_ts, end_ts = end_ts,
		summary = {
			total_devices = #devices, online_now = online_now, active_now = active_now,
			offline_now = math.max(0, #devices - online_now), steady_online = steady_online,
			flapped_devices = flapped_devices, events_24h = events_24h, events_total = #events_out,
		},
		devices = devices, events = events_out,
	})
end

return M
