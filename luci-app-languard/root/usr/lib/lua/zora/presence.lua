-- zora/presence.lua — 24h per-device online presence timeline & transition history
--
-- Pure Lua 5.1 (no bitwise ops, no goto, explicit non-empty string checks).
-- Hot samples go to /tmp/zora-presence.json (tmpfs); /etc/zora/presence.json
-- is checkpointed at most once every 15 minutes (900s) to avoid flash churn.

local sys = require "luci.sys"
local nixio = require "nixio"
local jsonm = require "zora.json"

local M = {}
local D = {}

local SLOT_SEC           = 900
local NUM_SLOTS          = 96
local OFFLINE_GRACE_SEC  = 90
local OFFLINE_MISS_LIMIT = 2
local MAX_L2_PROBES      = 12
local MIN_SAMPLE_SEC     = 10
local MAX_EVENTS         = 300
local FLUSH_INTERVAL     = 900
local PRUNE_SLOT_AGE     = 900 * 100
local PRUNE_DEV_AGE      = 7 * 86400

local LIVE_NUD = {
	REACHABLE = true,
	DELAY = true,
	PROBE = true,
	PERMANENT = true,
}

local function sdir()
	return D.STATE_DIR or "/etc/zora"
end

local function p_tmp()
	return D.PRESENCE_TMP or "/tmp/zora-presence.json"
end

local function p_file()
	return D.PRESENCE_FILE or (sdir() .. "/presence.json")
end

local function live_file()
	return D.LIVE_FILE or "/tmp/zora-traffic-live.json"
end

local function hist_tmp()
	return D.HIST_TMP or "/tmp/zora-traffic-hist.json"
end

local function hist_file()
	return D.HIST_FILE or (sdir() .. "/traffic_history.json")
end

local function known_file()
	return D.KNOWN_FILE or (sdir() .. "/known_devices.json")
end

local function now_ts()
	if D.now_fn then return D.now_fn() end
	return os.time()
end

local function trim(s)
	if D.trim then return D.trim(s) end
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function load_json_map(path, shape)
	if D.load_json_map then return D.load_json_map(path, shape) end
	return jsonm.load(path, shape)
end

local function save_json_map(path, tbl)
	if D.save_json_map then return D.save_json_map(path, tbl) end
	return jsonm.save(path, tbl)
end

local function ok(tbl)
	if D.ok then return D.ok(tbl) end
	tbl = tbl or {}
	tbl.success = true
	tbl.running = true
	return tbl
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") then return nil end
	if m == "00:00:00:00:00:00" then return nil end
	return m
end

local function is_valid_ipv4(ip)
	if type(ip) ~= "string" or ip == "" then return false end
	local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not a then return false end
	a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
	return a <= 255 and b <= 255 and c <= 255 and d <= 255
end

local function load_names()
	local raw = nil
	if D.load_names then
		raw = D.load_names()
	else
		raw = load_json_map(D.NAME_FILE or (sdir() .. "/names.json"), function() return {} end)
	end
	if type(raw) ~= "table" then return {} end
	local out = {}
	for k, v in pairs(raw) do
		local nm = norm_mac(k)
		if nm and type(v) == "string" and v ~= "" then
			out[nm] = v
		end
	end
	return out
end

-- Fast parallel L2 reachability probe (<= ~2.2s total for up to 12 IPs) so
-- quiet wired hosts and sleeping mobile devices (DTIM wake) never flap offline.
local function default_probe_l2_batch(ips)
	local valid, seen = {}, {}
	for _, ip in ipairs(ips or {}) do
		if is_valid_ipv4(ip) and not seen[ip] then
			seen[ip] = true
			valid[#valid + 1] = ip
			if #valid >= MAX_L2_PROBES then break end
		end
	end
	if #valid == 0 then return {} end

	local out = "/tmp/zora-arp-probe." .. tostring(nixio.getpid())
	local lines = { "rm -f " .. jsonm.shq(out) }
	for _, ip in ipairs(valid) do
		local qip = jsonm.shq(ip)
		local qout = jsonm.shq(out)
		lines[#lines + 1] = string.format(
			"( (arping -q -I br-lan -f -c 2 -w 2 %s >/dev/null 2>&1 || ping -c 1 -W 1 %s >/dev/null 2>&1) && echo %s >> %s ) &",
			qip, qip, qip, qout
		)
	end
	lines[#lines + 1] = "wait"
	os.execute(table.concat(lines, "\n"))

	local alive = {}
	local f = io.open(out, "r")
	if f then
		for line in f:lines() do
			local ip = trim(line)
			if is_valid_ipv4(ip) then alive[ip] = true end
		end
		f:close()
	end
	os.remove(out)
	return alive
end

local function probe_l2_batch(ips)
	if type(ips) ~= "table" or #ips == 0 then return {} end
	local raw
	if D.probe_l2_batch then
		raw = D.probe_l2_batch(ips)
	else
		raw = default_probe_l2_batch(ips)
	end
	local alive = {}
	if type(raw) == "table" then
		for k, v in pairs(raw) do
			if type(k) == "string" and v then
				alive[k] = true
			elseif type(k) == "number" and type(v) == "string" and v ~= "" then
				alive[v] = true
			end
		end
	end
	return alive
end

local function load_hist()
	local h = load_json_map(hist_tmp(), function() return nil end)
	if not h or type(h.hours) ~= "table" then
		h = load_json_map(hist_file(), function() return { hours = {}, days = {} } end)
	end
	if type(h.hours) ~= "table" then h.hours = {} end
	return h
end

local function read_neigh_map()
	local by_mac = {}
	local by_ip = {}
	local raw = ""
	if D.read_neigh then
		local r = D.read_neigh()
		if type(r) == "table" then
			for k, v in pairs(r) do
				local mac = norm_mac(k)
				if mac and type(v) == "table" then
					local nud = tostring(v.nud or ""):upper()
					local ip = tostring(v.ip or "")
					by_mac[mac] = {
						ip = ip,
						nud = nud,
						live = (LIVE_NUD[nud] == true),
						stale = (nud == "STALE"),
					}
					if ip ~= "" and (LIVE_NUD[nud] == true or not by_ip[ip]) then
						by_ip[ip] = mac
					end
				end
			end
			return by_mac, by_ip
		end
		raw = tostring(r or "")
	else
		raw = sys.exec("ip -4 neigh show dev br-lan 2>/dev/null") or ""
	end

	for line in raw:gmatch("[^\n]+") do
		local ip = line:match("^(%d+%.%d+%.%d+%.%d+)%s+")
		local mac_s = line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)")
		local mac = norm_mac(mac_s)
		if ip and mac then
			local nud = (line:match("%s+(%S+)%s*$") or ""):upper()
			local is_live = (LIVE_NUD[nud] == true)
			by_mac[mac] = {
				ip = ip,
				nud = nud,
				live = is_live,
				stale = (nud == "STALE"),
			}
			if is_live or not by_ip[ip] then
				by_ip[ip] = mac
			end
		end
	end
	return by_mac, by_ip
end

local function sort_and_trim_events(doc)
	if type(doc.events) ~= "table" then doc.events = {} end
	table.sort(doc.events, function(a, b)
		local ta = tonumber(a.ts) or 0
		local tb = tonumber(b.ts) or 0
		if ta ~= tb then return ta > tb end
		if (a.kind or "") ~= (b.kind or "") then return (a.kind or "") < (b.kind or "") end
		return (a.mac or "") < (b.mac or "")
	end)
	while #doc.events > MAX_EVENTS do
		table.remove(doc.events)
	end
end

local function push_event(doc, ev)
	if type(doc.events) ~= "table" then doc.events = {} end
	table.insert(doc.events, 1, ev)
	sort_and_trim_events(doc)
end

local function ensure_dev(doc, mac, dv, neigh, known_entry, now, custom_name)
	local d = doc.devs[mac]
	if type(d) ~= "table" then
		local k_first = (type(known_entry) == "table" and tonumber(known_entry.first)) or 0
		d = {
			mac = mac,
			ip = "",
			name = "",
			vendor = "",
			online = false,
			online_since = 0,
			offline_since = 0,
			last_seen = 0,
			miss_count = 0,
			first_seen = k_first > 0 and k_first or now,
			slots = {},
		}
		doc.devs[mac] = d
	end
	if type(d.slots) ~= "table" then d.slots = {} end
	if d.offline_since == nil then d.offline_since = 0 end
	if d.miss_count == nil then d.miss_count = 0 end

	local ip = (dv and dv.ip and dv.ip ~= "" and dv.ip)
		or (neigh and neigh.ip and neigh.ip ~= "" and neigh.ip)
		or d.ip or ""
	local name = (custom_name and custom_name ~= "" and custom_name)
		or (dv and dv.host and dv.host ~= "" and dv.host)
		or (d.name and d.name ~= "" and d.name)
		or ""
	local vendor = (dv and dv.vendor and dv.vendor ~= "" and dv.vendor)
		or (d.vendor and d.vendor ~= "" and d.vendor)
		or ""

	d.mac = mac
	d.ip = ip
	d.name = name
	d.vendor = vendor

	local k_first = (type(known_entry) == "table" and tonumber(known_entry.first)) or 0
	if k_first > 0 and ((tonumber(d.first_seen) or 0) == 0 or k_first < tonumber(d.first_seen)) then
		d.first_seen = k_first
	elseif (tonumber(d.first_seen) or 0) == 0 then
		d.first_seen = now
	end
	return d
end

local function has_near_real_event(events, mac, ts)
	for _, ev in ipairs(events or {}) do
		if type(ev) == "table" and ev.mac == mac and ev.inferred ~= true then
			if math.abs((tonumber(ev.ts) or 0) - ts) < 3600 then
				return true
			end
		end
	end
	return false
end

local function has_dup_inferred(events, mac, ts, kind)
	for _, ev in ipairs(events or {}) do
		if type(ev) == "table" and ev.mac == mac and ev.inferred == true
			and (tonumber(ev.ts) or 0) == ts and ev.kind == kind then
			return true
		end
	end
	return false
end

local function backfill_events_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known)
	if type(hist.hours) ~= "table" then
		doc.hist_events_backfilled = now
		return
	end

	local created_ts = tonumber(doc.created_ts) or now
	local created_hour = math.floor(created_ts / 3600) * 3600
	local start_hour = math.floor((now - 86400) / 3600) * 3600

	local obs_hours = {}
	local seen_hk = {}
	local ht = start_hour
	while ht < created_hour do
		local hkey = os.date("%Y-%m-%d %H", ht)
		if not seen_hk[hkey] then
			seen_hk[hkey] = true
			local hb = hist.hours[hkey]
			if type(hb) == "table" then
				obs_hours[#obs_hours + 1] = {
					ts = ht,
					hkey = hkey,
					dev = (type(hb.dev) == "table") and hb.dev or {},
				}
			end
		end
		ht = ht + 3600
	end

	if #obs_hours >= 2 then
		local active_by_mac = {}
		for idx, h in ipairs(obs_hours) do
			for ip, arr in pairs(h.dev) do
				local mac = dev_by_ip[ip]
				if mac and type(arr) == "table" then
					local bytes = (tonumber(arr[1]) or 0)
						+ (tonumber(arr[2]) or 0)
						+ (tonumber(arr[3]) or 0)
						+ (tonumber(arr[4]) or 0)
					if bytes > 0 then
						if not active_by_mac[mac] then active_by_mac[mac] = {} end
						active_by_mac[mac][idx] = true
					end
				end
			end
		end

		for mac, hmap in pairs(active_by_mac) do
			local active_cnt = 0
			for i = 1, #obs_hours do
				if hmap[i] then active_cnt = active_cnt + 1 end
			end
			-- Skip always-online devices (active in every observed hour) -> zero clutter
			if active_cnt > 0 and active_cnt < #obs_hours then
				local d = ensure_dev(doc, mac, dev_by_mac[mac], nil, known[mac], now)
				local prev = (hmap[1] == true)
				local run_start = obs_hours[1].ts
				for i = 2, #obs_hours do
					local cur = (hmap[i] == true)
					if cur ~= prev then
						local ev_ts = obs_hours[i].ts
						local dur = math.max(0, ev_ts - run_start)
						local kind = cur and "online" or "offline"
						if not has_near_real_event(doc.events, mac, ev_ts)
							and not has_dup_inferred(doc.events, mac, ev_ts, kind) then
							doc.events[#doc.events + 1] = {
								ts = ev_ts,
								kind = kind,
								mac = mac,
								ip = d.ip or "",
								name = d.name or "",
								vendor = d.vendor or "",
								duration_s = dur,
								inferred = true,
							}
						end
						run_start = ev_ts
						prev = cur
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
	local end_slot = math.floor(now / SLOT_SEC) * SLOT_SEC
	local start_slot = end_slot - (NUM_SLOTS - 1) * SLOT_SEC

	if type(hist.hours) == "table" then
		local st = start_slot
		while st < created_slot do
			local hkey = os.date("%Y-%m-%d %H", st)
			local hb = hist.hours[hkey]
			if hb and type(hb.dev) == "table" then
				local sk = tostring(st)
				for ip, arr in pairs(hb.dev) do
					local mac = dev_by_ip[ip]
					if mac and type(arr) == "table" then
						local bytes = (tonumber(arr[1]) or 0)
							+ (tonumber(arr[2]) or 0)
							+ (tonumber(arr[3]) or 0)
							+ (tonumber(arr[4]) or 0)
						if bytes > 0 then
							local d = ensure_dev(doc, mac, dev_by_mac[mac], nil, known[mac], now)
							local val = (bytes >= 4096) and 2 or 1
							local prev = tonumber(d.slots[sk]) or 0
							if val > prev then d.slots[sk] = val end
							local slot_end = math.min(created_ts, st + SLOT_SEC - 1)
							if slot_end > (tonumber(d.last_seen) or 0) then
								d.last_seen = slot_end
							end
							if st < (tonumber(d.first_seen) or now) then
								d.first_seen = st
							end
						end
					end
				end
			end
			st = st + SLOT_SEC
		end
	end
	doc.backfilled_at = now
end

function M.setup(deps)
	D = deps or {}
end

local function sample_unlocked(now)
	local is_cold_init = false
	local doc = load_json_map(p_tmp(), function() return nil end)
	if not doc or type(doc.devs) ~= "table" or not doc.created_ts then
		is_cold_init = true
		doc = load_json_map(p_file(), function() return nil end)
		if not doc or type(doc.devs) ~= "table" or not doc.created_ts then
			doc = {
				created_ts = now,
				last_sample = 0,
				last_flush = 0,
				backfilled_at = 0,
				hist_events_backfilled = 0,
				devs = {},
				events = {},
			}
		end
	end
	if type(doc.events) ~= "table" then doc.events = {} end

	-- 10s minimum interval guard so rapid calls (wanpulsesample + tick + view) never duplicate work
	local last_s = tonumber(doc.last_sample) or 0
	if not is_cold_init and doc.hist_events_backfilled and last_s > 0
		and (now - last_s) >= 0 and (now - last_s) < MIN_SAMPLE_SEC then
		return doc
	end

	local dev_list = (D.collect_devices_lite and D.collect_devices_lite()) or {}
	local names = load_names()
	local known = load_json_map(known_file(), function() return {} end)
	local live = load_json_map(live_file(), function() return nil end)
	local hist = load_hist()
	local neigh_by_mac, neigh_by_ip = read_neigh_map()

	local dev_by_mac = {}
	local dev_by_ip = {}
	for _, dv in ipairs(dev_list) do
		local mac = norm_mac(dv.mac)
		if mac then
			dev_by_mac[mac] = dv
			if dv.ip and dv.ip ~= "" and not dev_by_ip[dv.ip] then
				dev_by_ip[dv.ip] = mac
			end
		end
	end
	for ip, mac in pairs(neigh_by_ip) do
		if not dev_by_ip[ip] then dev_by_ip[ip] = mac end
	end
	local pol_p = jsonm.load_storage_policy and jsonm.load_storage_policy(D.STATE_DIR) or nil
	local prune_dev_age = ((pol_p and pol_p.presence_days) or 7) * 86400
	for mac, d in pairs(doc.devs) do
		local nm = norm_mac(mac)
		if nm and type(d) == "table" and d.ip and d.ip ~= "" and not dev_by_ip[d.ip] then
			dev_by_ip[d.ip] = nm
		end
	end

	if not doc.backfilled_at or tonumber(doc.backfilled_at) == 0 then
		backfill_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known)
	end
	if not doc.hist_events_backfilled or tonumber(doc.hist_events_backfilled) == 0 then
		backfill_events_from_history(doc, now, hist, dev_by_mac, dev_by_ip, known)
	end

	local cur_slot = math.floor(now / SLOT_SEC) * SLOT_SEC
	local cur_hkey = os.date("%Y-%m-%d %H", now)
	local live_fresh = (type(live) == "table" and (now - (tonumber(live.ts) or 0)) <= 120)
	local live_bps = (live_fresh and type(live.bps) == "table") and live.bps or {}
	local live_dt = math.max(1, (live_fresh and tonumber(live.dt)) or 2)
	local cur_hb = (type(hist.hours) == "table"
		and type(hist.hours[cur_hkey]) == "table"
		and type(hist.hours[cur_hkey].dev) == "table")
		and hist.hours[cur_hkey].dev or {}

	local all_macs = {}
	for mac in pairs(dev_by_mac) do all_macs[mac] = true end
	for mac in pairs(neigh_by_mac) do all_macs[mac] = true end
	for mac in pairs(doc.devs) do
		local nm = norm_mac(mac)
		if nm then all_macs[nm] = true end
	end

	local mac_list = {}
	for mac in pairs(all_macs) do mac_list[#mac_list + 1] = mac end
	table.sort(mac_list)

	local slot_cutoff = now - PRUNE_SLOT_AGE
	local cur_sk = tostring(cur_slot)

	-- Pass 1: evaluate passive signals and collect quiet online hosts for parallel L2 probing
	local evals = {}
	local probe_candidates = {}
	local cand_seen = {}

	for _, mac in ipairs(mac_list) do
		local dv = dev_by_mac[mac]
		local neigh = neigh_by_mac[mac]
		local d = ensure_dev(doc, mac, dv, neigh, known[mac], now, names[mac])
		local ip = d.ip or ""

		local b = (ip ~= "" and type(live_bps[ip]) == "table") and live_bps[ip] or nil
		local bps_total = b and ((tonumber(b.du) or 0) + (tonumber(b.dd) or 0)
			+ (tonumber(b.pu) or 0) + (tonumber(b.pd) or 0)) or 0

		local h_arr = (ip ~= "" and type(cur_hb[ip]) == "table") and cur_hb[ip] or nil
		local h_bytes = h_arr and ((tonumber(h_arr[1]) or 0) + (tonumber(h_arr[2]) or 0)
			+ (tonumber(h_arr[3]) or 0) + (tonumber(h_arr[4]) or 0)) or 0

		local h_delta = 0
		if d.last_hb_key == cur_hkey then
			local prev_hb = tonumber(d.last_hb_bytes) or 0
			if h_bytes > prev_hb then h_delta = h_bytes - prev_hb end
		else
			h_delta = h_bytes
		end
		if h_bytes > 0 or d.last_hb_key ~= cur_hkey then
			d.last_hb_key = cur_hkey
			d.last_hb_bytes = h_bytes
		end

		-- Do not treat bare conntrack count (conns > 0) as liveness: idle TCP
		-- sockets (e.g. APNs :5223) linger up to 3600s after a client leaves Wi-Fi.
		local seen_now = (neigh and neigh.live == true)
			or (is_cold_init and neigh and neigh.stale == true)
			or (bps_total > 0)
			or (h_delta > 0)
		local active_traffic = (bps_total * live_dt > 1024)
			or (bps_total > 1024)
			or (h_delta > 1024)

		if not seen_now and d.online == true then
			local elapsed = now - (tonumber(d.last_seen) or 0)
			if elapsed >= OFFLINE_GRACE_SEC and is_valid_ipv4(ip)
				and not cand_seen[ip] and #probe_candidates < MAX_L2_PROBES then
				cand_seen[ip] = true
				probe_candidates[#probe_candidates + 1] = ip
			end
		end

		evals[#evals + 1] = {
			mac = mac,
			dv = dv,
			neigh = neigh,
			d = d,
			ip = ip,
			seen_now = seen_now,
			active_traffic = active_traffic,
		}
	end

	local l2_alive = (#probe_candidates > 0) and probe_l2_batch(probe_candidates) or {}

	-- Pass 2: apply state transitions using passive signals + L2 probe results
	for _, ev in ipairs(evals) do
		local mac = ev.mac
		local neigh = ev.neigh
		local d = ev.d
		local ip = ev.ip

		if ev.seen_now then
			d.miss_count = 0
			if d.online ~= true then
				local off_ts = tonumber(d.offline_since) or 0
				local off_dur = (off_ts > 0 and now > off_ts) and (now - off_ts) or 0
				d.online = true
				d.online_since = now
				d.offline_since = 0
				if not is_cold_init then
					push_event(doc, {
						ts = now,
						kind = "online",
						mac = mac,
						ip = ip,
						name = d.name or "",
						vendor = d.vendor or "",
						duration_s = off_dur,
						inferred = false,
					})
				end
			elseif (tonumber(d.online_since) or 0) == 0 then
				d.online_since = now
				d.offline_since = 0
			else
				d.offline_since = 0
			end
			d.last_seen = now
			local want_val = ev.active_traffic and 2 or 1
			local prev_val = tonumber(d.slots[cur_sk]) or 0
			if want_val > prev_val then d.slots[cur_sk] = want_val end
		else
			if d.online == true then
				local ls = tonumber(d.last_seen) or 0
				local elapsed = now - ls
				if elapsed >= OFFLINE_GRACE_SEC then
					local can_probe = is_valid_ipv4(ip)
					if can_probe and l2_alive[ip] then
						d.last_seen = now
						d.miss_count = 0
						d.online = true
						d.offline_since = 0
						local prev_val = tonumber(d.slots[cur_sk]) or 0
						if prev_val < 1 then d.slots[cur_sk] = 1 end
					elseif (not can_probe) or cand_seen[ip] then
						d.miss_count = (tonumber(d.miss_count) or 0) + 1
						if d.miss_count >= OFFLINE_MISS_LIMIT then
							local ev_ts = (ls > 0) and ls or now
							local os_ts = tonumber(d.online_since) or 0
							local dur = (os_ts > 0 and ev_ts > os_ts) and (ev_ts - os_ts) or 0
							d.online = false
							d.online_since = 0
							d.offline_since = ev_ts
							d.miss_count = 0
							push_event(doc, {
								ts = ev_ts,
								kind = "offline",
								mac = mac,
								ip = ip,
								name = d.name or "",
								vendor = d.vendor or "",
								duration_s = dur,
								inferred = false,
							})
						end
					end
				else
					d.miss_count = 0
				end
			else
				d.miss_count = 0
			end
		end

		local rm_keys = {}
		for k in pairs(d.slots) do
			if (tonumber(k) or 0) < slot_cutoff then
				rm_keys[#rm_keys + 1] = k
			end
		end
		for _, k in ipairs(rm_keys) do d.slots[k] = nil end

		if not dev_by_mac[mac] and not neigh and d.online ~= true
			and next(d.slots) == nil and (now - (tonumber(d.last_seen) or 0)) > prune_dev_age then
			doc.devs[mac] = nil
		end
	end

	doc.last_sample = now
	if (now - (tonumber(doc.last_flush) or 0)) >= FLUSH_INTERVAL then
		doc.last_flush = now
		save_json_map(p_file(), doc)
	end
	save_json_map(p_tmp(), doc)
	return doc
end

function M.sample(now_override)
	local now = tonumber(now_override) or now_ts()
	local lk = jsonm.lock(p_tmp(), 2)
	local ok_run, res = pcall(sample_unlocked, now)
	if lk then jsonm.unlock(lk) end
	if not ok_run then return nil, res end
	return res
end

function M.apply_storage_policy()
	local now = now_ts()
	local pol_p = jsonm.load_storage_policy and jsonm.load_storage_policy(D.STATE_DIR) or nil
	local prune_dev_age = ((pol_p and pol_p.presence_days) or 7) * 86400
	local lk = jsonm.lock(p_tmp(), 2)
	local ok_run, res = pcall(function()
		local doc = load_doc()
		local changed = false
		for mac, d in pairs(doc.devs or {}) do
			if type(d) == "table" and d.online ~= true then
				local age = now - (tonumber(d.last_seen) or 0)
				if age > prune_dev_age then
					doc.devs[mac] = nil
					changed = true
				end
			end
		end
		if changed then
			save_json_map(p_tmp(), doc)
			save_json_map(p_file(), doc)
		end
		return true
	end)
	if lk then jsonm.unlock(lk) end
	return ok_run and res ~= false
end

function M.ip_to_mac()
	local doc = load_json_map(p_tmp(), function() return nil end)
	if not doc or type(doc.devs) ~= "table" then
		doc = load_json_map(p_file(), function() return nil end)
	end
	local out = {}
	local best_ts = {}
	if type(doc) == "table" and type(doc.devs) == "table" then
		for mac, d in pairs(doc.devs) do
			local nm = norm_mac(mac)
			if nm and type(d) == "table" and type(d.ip) == "string" and d.ip ~= "" then
				local ts = math.max(
					tonumber(d.last_seen) or 0,
					tonumber(d.online_since) or 0,
					tonumber(d.first_seen) or 0
				)
				if best_ts[d.ip] == nil or ts > best_ts[d.ip] or (ts == best_ts[d.ip] and nm < out[d.ip]) then
					best_ts[d.ip] = ts
					out[d.ip] = nm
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
	local lk = jsonm.lock(p_tmp(), 2)
	local ok_run, res = pcall(function()
		local doc = load_json_map(p_tmp(), function() return nil end)
		if not doc or type(doc.devs) ~= "table" then
			doc = load_json_map(p_file(), function() return nil end)
		end
		if type(doc) ~= "table" or type(doc.devs) ~= "table" then return false end
		local changed = false
		for k, d in pairs(doc.devs) do
			if norm_mac(k) == nm and type(d) == "table" then
				d.name = name
				changed = true
			end
		end
		for _, ev in ipairs(doc.events or {}) do
			if type(ev) == "table" and norm_mac(ev.mac) == nm then
				ev.name = name
				changed = true
			end
		end
		if changed then
			return save_json_map(p_tmp(), doc)
		end
		return false
	end)
	if lk then jsonm.unlock(lk) end
	if not ok_run then return false end
	return res == true
end

function M.view(now_override)
	local now = tonumber(now_override) or now_ts()
	local doc = load_json_map(p_tmp(), function() return nil end)
	if not doc or type(doc.devs) ~= "table" or not doc.hist_events_backfilled
		or (now - (tonumber(doc.last_sample) or 0)) > 60 then
		doc = M.sample(now)
	end
	if type(doc) ~= "table" then
		doc = { devs = {}, events = {} }
	end

	local names = load_names()
	local dev_list = (D.collect_devices_lite and D.collect_devices_lite()) or {}
	local dev_by_mac = {}
	for _, dv in ipairs(dev_list) do
		local mac = norm_mac(dv.mac)
		if mac then dev_by_mac[mac] = dv end
	end

	local live = load_json_map(live_file(), function() return nil end)
	local live_fresh = (type(live) == "table" and (now - (tonumber(live.ts) or 0)) <= 120)
	local live_bps = (live_fresh and type(live.bps) == "table") and live.bps or {}
	local live_conns = (live_fresh and type(live.conns) == "table") and live.conns or {}

	local hist = load_hist()
	local bytes_by_ip = {}
	local seen_h = {}
	for h = 0, 24 do
		local hkey = os.date("%Y-%m-%d %H", now - h * 3600)
		if not seen_h[hkey] then
			seen_h[hkey] = true
			local hb = hist.hours[hkey]
			if hb and type(hb.dev) == "table" then
				for ip, arr in pairs(hb.dev) do
					if type(arr) == "table" then
						local bsum = (tonumber(arr[1]) or 0)
							+ (tonumber(arr[2]) or 0)
							+ (tonumber(arr[3]) or 0)
							+ (tonumber(arr[4]) or 0)
						bytes_by_ip[ip] = (bytes_by_ip[ip] or 0) + bsum
					end
				end
			end
		end
	end

	local ev_cutoff = now - 86400
	local events_out = {}
	local ev_count_by_mac = {}
	local flapped_devices = 0
	for _, ev in ipairs(doc.events or {}) do
		if type(ev) == "table" and (tonumber(ev.ts) or 0) >= ev_cutoff then
			local emac = norm_mac(ev.mac) or tostring(ev.mac or "")
			local dev_d = doc.devs and doc.devs[emac]
			local dv = dev_by_mac[emac]
			local custom = (emac ~= "" and names[emac] and names[emac] ~= "" and names[emac]) or nil
			local ename = custom
				or (dv and dv.host and dv.host ~= "" and dv.host)
				or (dev_d and dev_d.name and dev_d.name ~= "" and dev_d.name)
				or (ev.name and ev.name ~= "" and ev.name) or ""
			local evendor = (dv and dv.vendor and dv.vendor ~= "" and dv.vendor)
				or (dev_d and dev_d.vendor and dev_d.vendor ~= "" and dev_d.vendor)
				or ev.vendor or ""
			local eip = (ev.ip and ev.ip ~= "" and ev.ip)
				or (dv and dv.ip and dv.ip ~= "" and dv.ip)
				or (dev_d and dev_d.ip or "")
			events_out[#events_out + 1] = {
				ts = tonumber(ev.ts) or 0,
				kind = ev.kind or "online",
				mac = emac,
				ip = eip,
				name = ename,
				vendor = evendor,
				duration_s = tonumber(ev.duration_s) or 0,
				inferred = (ev.inferred == true),
			}
			if emac ~= "" then
				if not ev_count_by_mac[emac] then
					ev_count_by_mac[emac] = 1
					flapped_devices = flapped_devices + 1
				else
					ev_count_by_mac[emac] = ev_count_by_mac[emac] + 1
				end
			end
		end
	end
	table.sort(events_out, function(a, b)
		if a.ts ~= b.ts then return a.ts > b.ts end
		if a.kind ~= b.kind then return a.kind < b.kind end
		return a.mac < b.mac
	end)

	local end_ts = math.floor(now / SLOT_SEC) * SLOT_SEC
	local start_ts = end_ts - (NUM_SLOTS - 1) * SLOT_SEC

	local devices = {}
	local any_slot_seen = {}
	local online_now, active_now = 0, 0
	for mac, d in pairs(doc.devs or {}) do
		local nm = norm_mac(mac)
		if nm and type(d) == "table" then
			local dv = dev_by_mac[nm]
			local ip = (dv and dv.ip and dv.ip ~= "" and dv.ip) or (d.ip or "")
			local custom = (names[nm] and names[nm] ~= "" and names[nm]) or nil
			local name = custom
				or (dv and dv.host and dv.host ~= "" and dv.host)
				or (d.name and d.name ~= "" and d.name) or ""
			local vendor = (dv and dv.vendor and dv.vendor ~= "" and dv.vendor)
				or (d.vendor and d.vendor ~= "" and d.vendor) or ""
			local blocked = (dv and dv.blocked == true) or false

			local slots = {}
			local online_slots, active_slots = 0, 0
			local smap = type(d.slots) == "table" and d.slots or {}
			for i = 0, NUM_SLOTS - 1 do
				local st = start_ts + i * SLOT_SEC
				local v = tonumber(smap[tostring(st)]) or tonumber(smap[st]) or 0
				if v ~= 1 and v ~= 2 then v = 0 end
				slots[i + 1] = v
				if v >= 1 then
					online_slots = online_slots + 1
					any_slot_seen[i + 1] = true
				end
				if v == 2 then active_slots = active_slots + 1 end
			end

			local conns = (ip ~= "" and tonumber(live_conns[ip])) or 0
			local b = (ip ~= "" and type(live_bps[ip]) == "table") and live_bps[ip] or nil
			local dn_bps = b and ((tonumber(b.dd) or 0) + (tonumber(b.pd) or 0)) or 0
			local up_bps = b and ((tonumber(b.du) or 0) + (tonumber(b.pu) or 0)) or 0
			local is_online = (d.online == true)
			local cur_val = slots[NUM_SLOTS] or 0
			local is_active = is_online and ((dn_bps + up_bps > 0) or (conns > 0) or (not live_fresh and cur_val == 2))

			if is_online then online_now = online_now + 1 end
			if is_active then active_now = active_now + 1 end

			devices[#devices + 1] = {
				mac = nm,
				ip = ip,
				name = name,
				vendor = vendor,
				online = is_online,
				active = is_active,
				blocked = blocked,
				always_online = false,
				online_since = tonumber(d.online_since) or 0,
				offline_since = tonumber(d.offline_since) or 0,
				last_seen = tonumber(d.last_seen) or 0,
				first_seen = tonumber(d.first_seen) or 0,
				online_slots = online_slots,
				active_slots = active_slots,
				uptime_24h_pct = math.floor((online_slots * 1000 / NUM_SLOTS) + 0.5) / 10,
				bytes_24h = (ip ~= "" and bytes_by_ip[ip]) or 0,
				conns = conns,
				dn_bps = dn_bps,
				up_bps = up_bps,
				slots = slots,
			}
		end
	end

	local steady_online = 0
	for _, dev in ipairs(devices) do
		local ev_cnt = ev_count_by_mac[dev.mac] or 0
		if dev.online and ev_cnt == 0 then
			local obs_cnt = 0
			local obs_ok = true
			for i = 1, NUM_SLOTS do
				if any_slot_seen[i] then
					obs_cnt = obs_cnt + 1
					if (dev.slots[i] or 0) == 0 then
						obs_ok = false
						break
					end
				end
			end
			local long_up = (dev.online_since > 0 and dev.online_since <= (now - 20 * 3600))
			if (obs_cnt > 0 and obs_ok) or long_up then
				dev.always_online = true
				steady_online = steady_online + 1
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
		ts = now,
		slot_sec = SLOT_SEC,
		slot_count = NUM_SLOTS,
		start_ts = start_ts,
		end_ts = end_ts,
		summary = {
			total_devices = #devices,
			online_now = online_now,
			active_now = active_now,
			offline_now = math.max(0, #devices - online_now),
			steady_online = steady_online,
			flapped_devices = flapped_devices,
			events_24h = #events_out,
		},
		devices = devices,
		events = events_out,
	})
end

return M
