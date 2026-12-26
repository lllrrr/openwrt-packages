-- zora/apps.lua — 应用识别、流量统计、QoS、抓包采样的对外接口
--
-- 这里只有方法本身;识别索引、conntrack 采集、指纹这些热路径留在主文件,
-- 通过 setup 注入。模块不持有任何状态文件。

local sys = require "luci.sys"
local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"

local M = {}
local D = {}

function M.setup(deps)
	D = deps or {}
end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = m:gsub("^%s+", ""):gsub("%s+$", ""):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") then return nil end
	if m == "00:00:00:00:00:00" then return nil end
	return m
end

local function shq(v)
	if D.shq then return D.shq(v) end
	return jsonm.shq(v)
end

local COMMON_TLDS = {
	com = true, net = true, org = true, cn = true, io = true,
	edu = true, gov = true, co = true, tv = true, me = true,
}

local function norm_proto(p)
	p = tostring(p or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
	if p == "" or p == "tcp" or p == "udp" then return p end
	return nil
end

local function valid_dport(dp)
	dp = tostring(dp or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if dp == "" then return "" end
	local lo, hi = dp:match("^(%d+)%-(%d+)$")
	if lo then
		lo, hi = tonumber(lo), tonumber(hi)
		if lo and hi and lo >= 1 and hi <= 65535 and lo <= hi then
			return lo .. "-" .. hi
		end
		return nil
	end
	local single = dp:match("^(%d+)$")
	if single then
		local n = tonumber(single)
		if n and n >= 1 and n <= 65535 then return tostring(n) end
	end
	return nil
end

local function valid_sig_host(host)
	host = tostring(host or ""):lower():gsub("^%s+", ""):gsub("%s+$", "")
	if host == "" then return "" end
	if host:find("[%s%c]") or #host > 253 then return nil end
	if host:find(".", 1, true) then
		return host
	end
	if #host < 4 or COMMON_TLDS[host] or not host:match("^[%w%-]+$") then
		return nil
	end
	return host
end

local function valid_sig_ip(ip)
	ip = tostring(ip or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if ip == "" then return "" end
	if not D.normalize_ip then return nil, "invalid ip" end
	local norm = D.normalize_ip(ip)
	if not norm or norm:find(":", 1, true) then
		return nil, "invalid ip"
	end
	local base_ip, plen = norm:match("^([^/]+)/(%d+)$")
	if plen then
		plen = tonumber(plen)
		if not plen or plen < 1 or plen > 32 then
			return nil, "invalid ip"
		end
	end
	base_ip = base_ip or norm
	if base_ip:match("^0%.") then
		return nil, "invalid ip"
	end
	if D.is_private_ip and D.is_private_ip(base_ip) then
		return nil, "invalid ip"
	end
	return norm
end

local function dedup_sigs(sigs)
	if D.dedup_sigs then return D.dedup_sigs(sigs) end
	local seen, clean = {}, {}
	for _, sg in ipairs(sigs or {}) do
		local k = (sg.host or "") .. "|" .. (sg.proto or "") .. "|" .. (sg.dport or "") .. "|" .. (sg.dict or "") .. "|" .. (sg.ip or "")
		local prev = seen[k]
		if not prev then
			seen[k] = sg
			clean[#clean + 1] = sg
		elseif sg.manual and not prev.manual then
			prev.manual = true
		end
	end
	return clean
end

local function trim_lc(s)
	return tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""):lower()
end

-- Canonical override key; host-only rules normalize to bare host so preset ("")
-- and geosite ("tcp") signatures match each other across refreshes.
local function sig_excl_key(sg)
	if type(sg) ~= "table" then return "" end
	local host = trim_lc(sg.host)
	local proto = trim_lc(sg.proto)
	local dport = trim_lc(sg.dport)
	local dict = trim_lc(sg.dict)
	local ip = trim_lc(sg.ip)
	if host ~= "" and dport == "" and dict == "" and ip == "" then
		return host
	end
	return host .. "|" .. proto .. "|" .. dport .. "|" .. dict .. "|" .. ip
end

local function excluded_to_set(arr)
	local set = {}
	if type(arr) == "table" then
		for _, v in ipairs(arr) do
			if type(v) == "string" then
				local k = trim_lc(v)
				if k ~= "" and k ~= "||||" then
					set[k] = true
				end
			end
		end
	end
	return set
end

local function set_to_excluded(set)
	local out = {}
	for k in pairs(set) do
		out[#out + 1] = k
	end
	if #out == 0 then return nil end
	table.sort(out)
	return out
end

local function add_excluded(a, key)
	local k = trim_lc(key)
	if k == "" or k == "||||" then return end
	local set = excluded_to_set(a.excluded)
	set[k] = true
	a.excluded = set_to_excluded(set)
end

local function remove_excluded(a, key)
	local k = trim_lc(key)
	if k == "" or type(a.excluded) ~= "table" then return end
	local set = excluded_to_set(a.excluded)
	if set[k] then
		set[k] = nil
		a.excluded = set_to_excluded(set)
	end
end

local function migrate_count_map(tbl, rename_map)
	if type(tbl) ~= "table" then return false end
	local moves, changed = {}, false
	for old, val in pairs(tbl) do
		local new = rename_map[old]
		if new and new ~= old then
			moves[#moves + 1] = { old = old, new = new, val = tonumber(val) or 0 }
			changed = true
		end
	end
	for _, mv in ipairs(moves) do
		tbl[mv.old] = nil
		tbl[mv.new] = (tonumber(tbl[mv.new]) or 0) + mv.val
	end
	return changed
end

function M.seed_presets(d, migrate_files)
	local presets_mod = require "zora.app_presets"
	d.seq = tonumber(d.seq) or 0
	d.apps = type(d.apps) == "table" and d.apps or {}

	local by_lc = {}
	for _, a in ipairs(d.apps) do
		local k = (a.name or ""):lower()
		if k ~= "" then
			by_lc[k] = by_lc[k] or {}
			by_lc[k][#by_lc[k] + 1] = a
		end
	end

	local removed, rename_map = {}, {}
	for _, preset in ipairs(presets_mod.presets or {}) do
		local keys = { preset.name:lower() }
		for _, al in ipairs(preset.aliases or {}) do
			keys[#keys + 1] = al:lower()
		end

		local matches, seen_obj = {}, {}
		local target = nil
		for _, k in ipairs(keys) do
			for _, a in ipairs(by_lc[k] or {}) do
				if not removed[a] and not seen_obj[a] then
					seen_obj[a] = true
					matches[#matches + 1] = a
					if a.name == preset.name then target = a end
				end
			end
		end
		if not target and #matches > 0 then target = matches[1] end

		local host_set = {}
		for _, h in ipairs(preset.hosts or {}) do host_set[h:lower()] = true end

		if target then
			target.sigs = target.sigs or {}
			local excl_set = {}
			for _, m in ipairs(matches) do
				if type(m.excluded) == "table" then
					for ek in pairs(excluded_to_set(m.excluded)) do
						excl_set[ek] = true
					end
				end
			end
			for _, m in ipairs(matches) do
				if m.name and m.name ~= preset.name then
					rename_map[m.name] = preset.name
				end
				if m ~= target then
					removed[m] = true
					for _, sg in ipairs(m.sigs or {}) do
						target.sigs[#target.sigs + 1] = sg
					end
				end
			end
			target.excluded = set_to_excluded(excl_set)
			if next(excl_set) ~= nil then
				local kept_sigs = {}
				for _, sg in ipairs(target.sigs) do
					if sg.manual or not excl_set[sig_excl_key(sg)] then
						kept_sigs[#kept_sigs + 1] = sg
					end
				end
				target.sigs = kept_sigs
			end
			for _, sg in ipairs(target.sigs) do
				local h = sg.host and sg.host:lower() or ""
				if h ~= "" and host_set[h] and (sg.dport or "") == "" and (sg.dict or "") == "" and (sg.ip or "") == "" then
					sg.proto = ""
				end
			end
			for _, h in ipairs(preset.hosts or {}) do
				local cand = { proto = "", dport = "", host = h, dict = "" }
				if not excl_set[sig_excl_key(cand)] then
					target.sigs[#target.sigs + 1] = cand
				end
			end
			if preset.class == "game" and type(preset.ports) == "table" then
				for _, pt in ipairs(preset.ports) do
					local cand = { proto = pt.proto or "", dport = pt.dport or "", host = "", dict = "" }
					if not excl_set[sig_excl_key(cand)] then
						target.sigs[#target.sigs + 1] = cand
					end
				end
			end
			target.sigs = dedup_sigs(target.sigs)
			target.name = preset.name
			target.class = preset.class
			target.curated = true
			target.generic = false
			target.feed = nil
			for _, k in ipairs(keys) do by_lc[k] = nil end
			by_lc[preset.name:lower()] = { target }
		else
			local sigs = {}
			for _, h in ipairs(preset.hosts or {}) do
				sigs[#sigs + 1] = { proto = "", dport = "", host = h, dict = "" }
			end
			if preset.class == "game" and type(preset.ports) == "table" then
				for _, pt in ipairs(preset.ports) do
					sigs[#sigs + 1] = { proto = pt.proto or "", dport = pt.dport or "", host = "", dict = "" }
				end
			end
			d.seq = d.seq + 1
			local app = {
				id = d.seq,
				name = preset.name,
				class = preset.class,
				sigs = dedup_sigs(sigs),
				curated = true,
				generic = false,
			}
			d.apps[#d.apps + 1] = app
			by_lc[preset.name:lower()] = { app }
		end
	end

	-- Drop stale feed-owned greatfire-* censorship probe meta-lists if they carry no manual rules
	for _, a in ipairs(d.apps) do
		if not removed[a] and a.feed ~= nil and a.feed ~= "" and a.feed ~= false and not a.curated
		   and (a.name or ""):lower():match("^greatfire") ~= nil then
			local has_manual = false
			for _, sg in ipairs(a.sigs or {}) do
				if sg.manual == true then
					has_manual = true
					break
				end
			end
			if not has_manual then
				removed[a] = true
			end
		end
	end

	if next(removed) ~= nil then
		local keep = {}
		for _, a in ipairs(d.apps) do
			if not removed[a] then keep[#keep + 1] = a end
		end
		d.apps = keep
	end
	d.preset_ver = presets_mod.version

	if migrate_files and next(rename_map) ~= nil then
		if D.APPSTAT_FILE then
			local st = D.load_json_map(D.APPSTAT_FILE, function() return {} end)
			local st_changed = false
			if migrate_count_map(st.apps, rename_map) then st_changed = true end
			if migrate_count_map(st.low, rename_map) then st_changed = true end
			for _, m in pairs(st.dev or {}) do
				if migrate_count_map(m, rename_map) then st_changed = true end
			end
			for _, h in pairs(st.hist or {}) do
				if migrate_count_map(h.apps, rename_map) then st_changed = true end
				if migrate_count_map(h.low, rename_map) then st_changed = true end
				for _, m in pairs(h.dev or {}) do
					if migrate_count_map(m, rename_map) then st_changed = true end
				end
			end
			if st_changed then D.save_json_map(D.APPSTAT_FILE, st) end
		end

		if D.APPIPS_FILE then
			local ips = D.load_json_map(D.APPIPS_FILE, function() return {} end)
			local moves, ip_changed = {}, false
			for old, list in pairs(ips) do
				local new = rename_map[old]
				if new and new ~= old and type(list) == "table" then
					moves[#moves + 1] = { old = old, new = new, list = list }
					ip_changed = true
				end
			end
			for _, mv in ipairs(moves) do
				ips[mv.old] = nil
				local dst = ips[mv.new] or {}
				local have = {}
				for _, v in ipairs(dst) do have[v] = true end
				for _, v in ipairs(mv.list) do
					if not have[v] and #dst < 512 then
						have[v] = true
						dst[#dst + 1] = v
					end
				end
				ips[mv.new] = dst
			end
			if ip_changed then
				D.save_json_map(D.APPIPS_FILE, ips)
				if D.invalidate_appips then D.invalidate_appips() end
			end
		end

		if D.QOS_FILE and D.load_qos then
			local q = D.load_qos()
			local q_changed = false
			for _, r in ipairs(q.rules or {}) do
				if r.app and rename_map[r.app] then
					r.app = rename_map[r.app]
					q_changed = true
				end
			end
			if q_changed then
				local seen_q, keep_q = {}, {}
				for _, r in ipairs(q.rules or {}) do
					local k = (r.ip or "") .. "|" .. (r.app or "")
					if not seen_q[k] then
						seen_q[k] = true
						keep_q[#keep_q + 1] = r
					end
				end
				q.rules = keep_q
				D.save_json_map(D.QOS_FILE, q)
				if D.apply_qos then pcall(D.apply_qos) end
			end
		end
	end

	return rename_map
end

function M.appseed()
	local presets_mod = require "zora.app_presets"
	local d = D.load_apps()
	local renames = M.seed_presets(d, true)
	D.save_apps(d)
	if next(renames) ~= nil and D.apply_qos then
		pcall(D.apply_qos)
	end
	return D.ok({ seeded = #presets_mod.presets, total = #d.apps, preset_ver = d.preset_ver })
end

function M.prefsget()
	local p = D.load_json_map(D.PREFS_FILE, function() return {} end)
	p.updated_at = tonumber(p.updated_at) or 0
	return D.ok({ prefs = p })
end

local PREF_KEYS = { bento = true, poll_sec = true, sort = true, trend_mode = true, theme_mode = true, lang = true, wallpaper = true, wallpaper_url = true }

function M.prefsset(payload)
	if not payload or type(payload) ~= "string" or payload == "" or #payload > 32768 then
		return D.err("invalid payload")
	end
	local okp, incoming = pcall(jsonc.parse, payload)
	if not okp or type(incoming) ~= "table" or #incoming > 0 then
		return D.err("invalid payload")
	end
	local clean = {}
	for k, v in pairs(incoming) do
		if PREF_KEYS[k] then
			if k == "poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or n < 1 or n > 30 then
					return D.err("invalid poll_sec")
				end
				clean[k] = math.floor(n)
			elseif k == "bento" then
				if type(v) ~= "table" or #v > 32 then
					return D.err("invalid bento")
				end
				clean[k] = v
			elseif k == "lang" then
				if v ~= "auto" and v ~= "zh" and v ~= "en" then
					return D.err("invalid lang")
				end
				clean[k] = v
			elseif k == "wallpaper" then
				if v ~= "bing" and v ~= "solid" and v ~= "custom" then
					return D.err("invalid wallpaper")
				end
				clean[k] = v
			elseif k == "wallpaper_url" then
				if type(v) ~= "string" or #v > 512 then
					return D.err("invalid wallpaper_url")
				end
				if v ~= "" then
					if (not v:match("^https?://") and not v:match("^/luci%-static/"))
						or v:find('[%s%c"\'()\<>]') then
						return D.err("invalid wallpaper_url")
					end
				end
				clean[k] = v
			else
				if type(v) ~= "string" or #v > 32 then
					return D.err("invalid " .. k)
				end
				clean[k] = v
			end
		end
	end
	local prefs = D.load_json_map(D.PREFS_FILE, function() return {} end)
	for k, v in pairs(clean) do prefs[k] = v end
	prefs.updated_at = os.time()
	if not D.save_json_map(D.PREFS_FILE, prefs) then
		return D.err("cannot save prefs")
	end
	return D.ok({ prefs = prefs })
end

function M.applist()
	local d = D.load_apps()
	local st = D.load_json_map(D.APPSTAT_FILE, function() return { day = "", apps = {} } end)
	local out = {}
	for _, a in ipairs(d.apps) do
		local mcnt = 0
		for _, sig in ipairs(a.sigs or {}) do
			if sig.manual then mcnt = mcnt + 1 end
		end
		out[#out + 1] = { id = a.id, name = a.name, class = a.class,
		                  curated = a.curated or false,
		                  custom = (not a.curated and not a.feed and not a.generic) or false,
		                  generic = a.generic or false,
		                  sigs = #(a.sigs or {}),
		                  manual = mcnt,
		                  bytes = (st.apps or {})[a.name] or 0 }
	end
	table.sort(out, function(x, y) return (x.bytes or 0) > (y.bytes or 0) end)
	return { success = true, running = true, apps = out, day = st.day or "" }
end

function M.appstats(range)
	local st = D.load_json_map(D.APPSTAT_FILE, function() return { day = "", apps = {}, dev = {} } end)
	local now = os.time()
	local today = os.date("%Y-%m-%d", now)
	local yday = os.date("%Y-%m-%d", now - 86400)
	local buckets = {}
	if range == "week" then
		if st.day and st.day ~= "" then buckets[#buckets + 1] = st end
		for dk, h in pairs(st.hist or {}) do
			if dk ~= st.day then buckets[#buckets + 1] = h end
		end
	elseif range == "yesterday" then
		local h = (st.hist or {})[yday]
		if not h and st.day == yday then h = st end
		if h then buckets[#buckets + 1] = h end
	else
		if st.day == today then buckets[#buckets + 1] = st end
	end
	local apps, dev, low, prox, nodes, ph = {}, {}, {}, {}, {}, {}
	for k, v in pairs(st.proxy or {}) do prox[k] = (prox[k] or 0) + v end
	for k, v in pairs(st.node or {}) do nodes[k] = (nodes[k] or 0) + v end
	for host, e0 in pairs(st.ph or {}) do
		local e = ph[host]
		if not e then e = { b = 0, n = {}, g = {} }; ph[host] = e end
		e.b = e.b + (e0.b or 0)
		if type(e0.n) == "table" then
			for n, x in pairs(e0.n) do e.n[n] = (e.n[n] or 0) + x end
			for n, x in pairs(e0.g or {}) do e.g[n] = (e.g[n] or 0) + x end
		else
			if e0.n then e.n[e0.n] = (e.n[e0.n] or 0) + (e0.b or 0) end
			if e0.g then e.g[e0.g] = (e.g[e0.g] or 0) + (e0.b or 0) end
		end
	end
	for _, b in ipairs(buckets) do
		for k, v in pairs(b.apps or {}) do apps[k] = (apps[k] or 0) + v end
		for k, v in pairs(b.low or {}) do low[k] = (low[k] or 0) + v end
		for ip, m in pairs(b.dev or {}) do
			dev[ip] = dev[ip] or {}
			for k, v in pairs(m) do dev[ip][k] = (dev[ip][k] or 0) + v end
		end
	end
	local names = {}
	for name, bytes in pairs(apps) do
		names[#names + 1] = { name = name, bytes = bytes, low = low[name] or 0 }
	end
	table.sort(names, function(a, b) return a.bytes > b.bytes end)

	local by_ip = {}
	local dev_list = (D.collect_devices_lite and D.collect_devices_lite())
		or (D.collect_devices and D.collect_devices()) or {}
	for _, d in ipairs(dev_list) do
		if d.ip and d.ip ~= "" then by_ip[d.ip] = d end
	end

	local custom_names = {}
	if D.load_names then
		local raw_n = D.load_names()
		if type(raw_n) == "table" then
			for k, v in pairs(raw_n) do
				local nm = norm_mac(k)
				if nm and type(v) == "string" and v ~= "" then
					custom_names[nm] = v
				end
			end
		end
	end

	local ip_mac_map = {}
	if D.ip_to_mac then
		local raw_m = D.ip_to_mac()
		if type(raw_m) == "table" then
			for ipk, mv in pairs(raw_m) do
				local nm = norm_mac(mv)
				if type(ipk) == "string" and ipk ~= "" and nm then
					ip_mac_map[ipk] = nm
				end
			end
		end
	end
	if D.KNOWN_FILE and D.load_json_map then
		local known = D.load_json_map(D.KNOWN_FILE, function() return {} end)
		if type(known) == "table" then
			for mk, entry in pairs(known) do
				local nm = norm_mac(mk)
				if nm and type(entry) == "table" and type(entry.last_ip) == "string" and entry.last_ip ~= "" then
					if not ip_mac_map[entry.last_ip] then
						ip_mac_map[entry.last_ip] = nm
					end
				end
			end
		end
	end

	local devs, per_app = {}, {}
	for ip, m in pairs(dev) do
		local d = by_ip[ip]
		local d_mac = (d and norm_mac(d.mac)) or ip_mac_map[ip] or nil
		local custom = (d_mac and custom_names[d_mac] and custom_names[d_mac] ~= "" and custom_names[d_mac]) or nil
		local d_host = (d and type(d.host) == "string" and d.host ~= "" and d.host) or nil
		local d_vendor = (d and type(d.vendor) == "string" and d.vendor ~= "" and d.vendor) or nil
		local d_name = custom or d_host or d_vendor or d_mac or nil
		local row = { ip = ip, bytes = 0, apps = {},
		              mac = d_mac,
		              name = d_name,
		              vendor = d_vendor }
		for name, bytes in pairs(m) do
			row.bytes = row.bytes + bytes
			row.apps[#row.apps + 1] = { name = name, bytes = bytes }
			per_app[name] = per_app[name] or {}
			per_app[name][#per_app[name] + 1] = {
				ip = ip, bytes = bytes,
				name = d_name,
				mac = d_mac,
			}
		end
		table.sort(row.apps, function(a, b) return a.bytes > b.bytes end)
		devs[#devs + 1] = row
	end
	table.sort(devs, function(a, b) return a.bytes > b.bytes end)
	for _, list in pairs(per_app) do
		table.sort(list, function(a, b) return a.bytes > b.bytes end)
	end

	local plist, ptotal = {}, 0
	for g, bytes in pairs(prox) do
		plist[#plist + 1] = { group = g, bytes = bytes }
		ptotal = ptotal + bytes
	end
	table.sort(plist, function(a, b) return a.bytes > b.bytes end)

	local nlist = {}
	for k, bytes in pairs(nodes) do nlist[#nlist + 1] = { node = k, bytes = bytes } end
	table.sort(nlist, function(a, b) return a.bytes > b.bytes end)

	local function ranked(m, key)
		local out = {}
		for k, v in pairs(m or {}) do out[#out + 1] = { [key] = k, bytes = v } end
		table.sort(out, function(a, b) return a.bytes > b.bytes end)
		return out
	end
	local hlist = {}
	for host, e in pairs(ph) do
		local nl = ranked(e.n, "node")
		local gl = ranked(e.g, "group")
		hlist[#hlist + 1] = { host = host, bytes = e.b or 0,
		                      nodes = nl, groups = gl,
		                      node = nl[1] and nl[1].node, group = gl[1] and gl[1].group }
	end
	table.sort(hlist, function(a, b) return a.bytes > b.bytes end)
	while #hlist > 1000 do table.remove(hlist) end

	return { success = true, running = true, day = today, range = range or "today",
	         apps = names, dev = devs, per_app = per_app,
	         proxy = plist, proxy_total = ptotal, nodes = nlist, hosts = hlist }
end

-- 破坏性:清空当日流量统计与流量账本,不可恢复
function M.appreset(confirm)
	if not (confirm == "yes" or confirm == true or confirm == 1 or confirm == "1" or confirm == "true") then
		return D.err("refusing to reset counters without confirmation; pass {\"confirm\":\"yes\"}")
	end
	local cur = D.load_json_map(D.APPSTAT_FILE, function() return {} end)
	D.save_json_map(D.APPSTAT_FILE, {
		day = os.date("%Y-%m-%d"), apps = {}, dev = {}, low = {},
		hist = cur.hist, proxy = cur.proxy, node = cur.node, ph = cur.ph })
	if D.CT_SEEN_FILE then D.save_json_map(D.CT_SEEN_FILE, {}) end
	return D.ok({})
end

function M.appimport(text)
	if type(text) ~= "string" or #text < 8 then return D.err("empty input") end
	local d = D.load_apps()
	local by_name = {}
	for _, a in ipairs(d.apps) do by_name[a.name] = a end

	local cls, added, merged = nil, 0, 0
	for line in text:gmatch("[^\r\n]+") do
		local c = line:match("^#class%s+(%a+)")
		if c then
			cls = c
		else
			local id, name, body = line:match("^(%d+)%s+([^:]+):%[(.*)%]")
			if id then
				local sigs = {}
				for part in body:gmatch("[^,]+") do
					local f = {}
					for v in (part .. ";"):gmatch("([^;]*);") do f[#f + 1] = D.trim(v) end
					while #f < 6 do f[#f + 1] = "" end
					local sig = { proto = f[1], dport = f[3], host = f[4], dict = f[6] }
					if D.sig_usable(sig, cls) then sigs[#sigs + 1] = sig end
				end
				if #sigs > 0 then
					local ex = by_name[name]
					if ex then
						ex.sigs = sigs
						ex.class = cls or ex.class
						merged = merged + 1
					else
						d.seq = d.seq + 1
						local app = { id = d.seq, name = name, class = cls or "other", sigs = sigs }
						d.apps[#d.apps + 1] = app
						by_name[name] = app
						added = added + 1
					end
				end
			end
		end
	end
	if added + merged == 0 then return D.err("nothing recognised") end
	D.save_apps(d)
	return D.ok({ added = added, merged = merged, total = #d.apps })
end

function M.siglist(name)
	local d = D.load_apps()
	for _, a in ipairs(d.apps) do
		if a.name == name then
			local out = {}
			for i, sig in ipairs(a.sigs or {}) do
				out[#out + 1] = { idx = i, proto = sig.proto, dport = sig.dport,
				                  host = sig.host, ip = sig.ip or "", dict = sig.dict,
				                  manual = sig.manual and true or nil }
			end
			return D.ok({ name = a.name, class = a.class, sigs = out, excluded = a.excluded or {} })
		end
	end
	return D.err("no such app")
end

function M.sigadd(name, proto, dport, host, ip)
	local cname = tostring(name or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if cname == "" or #cname > 64 or cname:find('[%c";{}]') then
		return D.err("invalid app name")
	end

	local np = norm_proto(proto)
	if not np then return D.err("proto must be tcp, udp or empty") end
	local ndp = valid_dport(dport)
	if not ndp then return D.err("invalid dport (expected 1-65535 or lo-hi)") end

	local raw_h = tostring(host or ""):gsub("^%s+", ""):gsub("%s+$", "")
	local raw_ip = tostring(ip or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if raw_h ~= "" and raw_ip == "" and D.normalize_ip then
		local promoted = D.normalize_ip(raw_h)
		if promoted and not promoted:find(":", 1, true) then
			raw_ip = promoted
			raw_h = ""
		end
	end

	local nh = valid_sig_host(raw_h)
	if not nh then return D.err("invalid host (must contain a dot or brand label >= 4 chars)") end
	local nip, iperr = valid_sig_ip(raw_ip)
	if not nip then return D.err(iperr or "invalid ip") end
	if nip ~= "" and nh == nip then nh = "" end

	local d = D.load_apps()
	local target = nil
	local cname_lc = cname:lower()
	for _, a in ipairs(d.apps) do
		if a.name == cname then
			target = a
			break
		elseif not target and a.name and a.name:lower() == cname_lc then
			target = a
		end
	end

	local sig = { proto = np, dport = ndp, host = nh, ip = nip, dict = "", manual = true }
	local created = false
	if not target then
		if nip == "" and not D.sig_usable(sig, "other") then
			return D.err("that would match everything: give a hostname, IP/CIDR, or a game port")
		end
		d.seq = (tonumber(d.seq) or 0) + 1
		target = {
			id = d.seq,
			name = cname,
			class = "other",
			sigs = { sig },
			curated = false,
			generic = false,
		}
		d.apps[#d.apps + 1] = target
		created = true
	else
		if nip == "" and not D.sig_usable(sig, target.class) then
			return D.err("that would match everything: give a hostname, IP/CIDR, or a game port")
		end
		target.sigs = target.sigs or {}
		local replaced = false
		local keep = {}
		for _, ex in ipairs(target.sigs) do
			local ex_h = (ex.host or ""):lower()
			local ex_ip = ex.ip or ""
			local ex_p = ex.proto or ""
			local ex_dp = ex.dport or ""
			local ex_dict = ex.dict or ""
			local same_exact = (ex_p == np and ex_dp == ndp and ex_h == nh and ex_ip == nip and ex_dict == "")
			local same_ip = (nip ~= "" and ex_ip == nip and ex_p == np and ex_dp == ndp and ex_dict == "")
			local upgrade_host = (nh ~= "" and nip ~= "" and ex_h == nh and ex_ip == "" and ex_dp == ndp and ex_dict == "")
			if same_exact or same_ip or upgrade_host then
				if not replaced then
					keep[#keep + 1] = sig
					replaced = true
				end
			else
				keep[#keep + 1] = ex
			end
		end
		if not replaced then
			keep[#keep + 1] = sig
		end
		target.sigs = keep
		remove_excluded(target, sig_excl_key(sig))
		if nh ~= "" and ndp == "" and nip == "" then
			remove_excluded(target, nh .. "|tcp|||")
			remove_excluded(target, nh .. "||||")
		end
	end

	D.save_apps(d)
	if nip ~= "" and not nip:find("/", 1, true) and D.learn_app_ip then
		D.learn_app_ip(target.name, nip)
	end
	if D.invalidate_idx then D.invalidate_idx() end
	local rc_res = D.reclassify_dest and D.reclassify_dest(target.name, nh, nip) or nil
	return D.ok({ count = #target.sigs, created = created, name = target.name,
	              reclassified = rc_res and rc_res.moved or 0 })
end

function M.sigdel(name, idx)
	local d = D.load_apps()
	for _, a in ipairs(d.apps) do
		if a.name == name then
			idx = tonumber(idx)
			if not idx or not a.sigs or not a.sigs[idx] then return D.err("no such signature") end
			local sg = a.sigs[idx]
			local is_feed = (a.feed ~= nil and a.feed ~= "" and a.feed ~= false)
			if (a.curated or is_feed) and not sg.manual then
				add_excluded(a, sig_excl_key(sg))
			end
			table.remove(a.sigs, idx)
			D.save_apps(d)
			if D.invalidate_idx then D.invalidate_idx() end
			return D.ok({ count = #a.sigs, excluded_count = #(a.excluded or {}) })
		end
	end
	return D.err("no such app")
end

function M.sigrestore(name)
	local cname = tostring(name or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if cname == "" then return D.err("no such app") end
	local d = D.load_apps()
	local target = nil
	local cname_lc = cname:lower()
	for _, a in ipairs(d.apps) do
		if a.name == cname then
			target = a
			break
		elseif not target and a.name and a.name:lower() == cname_lc then
			target = a
		end
	end
	if not target then return D.err("no such app") end
	target.excluded = nil
	if target.curated then
		M.seed_presets(d, false)
	end
	D.save_apps(d)
	if D.invalidate_idx then D.invalidate_idx() end
	return D.ok({ ok = true, name = target.name, count = #(target.sigs or {}), excluded = {} })
end

function M.appdel(id, confirm)
	if tostring(confirm or "") ~= "yes" then
		return D.err("confirmation required: confirm=yes")
	end
	local d = D.load_apps()
	local keep, found, del_name, blocked = {}, false, nil, false
	for _, a in ipairs(d.apps) do
		if tostring(a.id) == tostring(id) then
			found = true
			if a.curated or a.feed or a.generic then
				blocked = true
			else
				del_name = a.name
			end
		else
			keep[#keep + 1] = a
		end
	end
	if not found then return D.err("no such app") end
	if blocked then return D.err("cannot delete built-in app") end
	d.apps = keep
	D.save_apps(d)

	if del_name and del_name ~= "" then
		if D.QOS_FILE and D.load_qos then
			local q = D.load_qos()
			local qkeep, qch = {}, false
			for _, r in ipairs(q.rules or {}) do
				if r.app == del_name then qch = true else qkeep[#qkeep + 1] = r end
			end
			if qch then
				q.rules = qkeep
				D.save_json_map(D.QOS_FILE, q)
				if D.apply_qos then pcall(D.apply_qos) end
			end
		end
		if D.APPIPS_FILE and D.load_appips then
			local ips = D.load_appips()
			if ips[del_name] ~= nil then
				ips[del_name] = nil
				D.save_json_map(D.APPIPS_FILE, ips)
				if D.invalidate_appips then D.invalidate_appips() end
			end
		end
		if D.APPSTAT_FILE then
			local lk = jsonm.lock(D.APPSTAT_FILE, 2)
			local st = D.load_json_map(D.APPSTAT_FILE, function() return nil end)
			if type(st) == "table" then
				local sch = false
				if type(st.apps) == "table" and st.apps[del_name] ~= nil then
					st.apps[del_name] = nil
					sch = true
				end
				if type(st.dev) == "table" then
					for _, dm in pairs(st.dev) do
						if type(dm) == "table" and dm[del_name] ~= nil then
							dm[del_name] = nil
							sch = true
						end
					end
				end
				if type(st.hist) == "table" then
					for _, hb in pairs(st.hist) do
						if type(hb) == "table" and type(hb.apps) == "table" and hb.apps[del_name] ~= nil then
							hb.apps[del_name] = nil
							sch = true
						end
					end
				end
				if sch then D.save_json_map(D.APPSTAT_FILE, st) end
			end
			if lk then jsonm.unlock(lk) end
		end
	end

	return D.ok({})
end

function M.qoslist()
	local d = D.load_qos()
	local ips = D.load_appips()
	local now = (D.now_fn and D.now_fn()) or os.time()
	local out = {}
	for _, r in ipairs(d.rules) do
		local is_blk = (r.action == "block")
		local active_now = (not is_blk) or (not D.is_schedule_active) or D.is_schedule_active(r.schedule, now)
		local sched_str = (is_blk and D.format_schedule and D.format_schedule(r.schedule)) or ""
		out[#out + 1] = {
			id = r.id, ip = r.ip, app = r.app, dscp = r.dscp,
			action = r.action or "dscp",
			schedule = is_blk and r.schedule or nil,
			schedule_str = sched_str,
			active_now = active_now,
			ips = #(ips[r.app] or {}),
		}
	end
	return { success = true, running = true, rules = out, levels = D.QOS_LEVELS }
end

function M.qosadd(ip, app, dscp, schedule)
	if (not ip or ip == "") and (not app or app == "") then
		return D.err("pick a device, an app, or both")
	end
	if ip and ip ~= "" then
		local norm = D.normalize_ip(ip)
		if not norm then return D.err("invalid IP address or CIDR") end
		ip = norm
	end
	if app and app ~= "" then
		if type(app) ~= "string" or #app > 64 or app:find('["\r\n;{}]') then
			return D.err("invalid app name")
		end
	end
	if dscp and dscp ~= "block" and D.QOS_LEVELS[dscp] == nil then
		return D.err("unknown class")
	end
	local is_block = (dscp == "block")
	if is_block and ip and ip ~= "" and D.is_trusted_proxy and D.is_trusted_proxy(ip) then
		return D.err("cannot block trusted proxy")
	end
	local norm_sched = nil
	if is_block and schedule ~= nil and schedule ~= "" then
		if not D.normalize_schedule then
			return D.err("schedule support unavailable")
		end
		local ns, serr = D.normalize_schedule(schedule)
		if serr then return D.err(serr) end
		norm_sched = ns
	end
	local d = D.load_qos()
	for _, r in ipairs(d.rules) do
		if (r.ip or "") == (ip or "") and (r.app or "") == (app or "") then
			if is_block and r.action == "block" then
				r.schedule = norm_sched
				D.save_json_map(D.QOS_FILE, d)
				local okk = D.apply_qos()
				return D.ok({
					id = r.id,
					updated = true,
					applied = okk,
					schedule = norm_sched,
					schedule_str = (D.format_schedule and D.format_schedule(norm_sched)) or "",
				})
			end
			return D.err("that rule already exists")
		end
	end
	d.seq = d.seq + 1
	d.rules[#d.rules + 1] = {
		id = d.seq, ip = ip or "", app = app or "",
		dscp = (not is_block) and (dscp or "cs1") or nil,
		action = is_block and "block" or "dscp",
		schedule = is_block and norm_sched or nil,
	}
	D.save_json_map(D.QOS_FILE, d)
	local okk = D.apply_qos()
	return D.ok({
		id = d.seq,
		applied = okk,
		schedule = is_block and norm_sched or nil,
		schedule_str = (is_block and D.format_schedule and D.format_schedule(norm_sched)) or "",
	})
end

function M.qosdel(id)
	local d = D.load_qos()
	local keep, found = {}, false
	for _, r in ipairs(d.rules) do
		if tostring(r.id) == tostring(id) then found = true else keep[#keep + 1] = r end
	end
	if not found then return D.err("no such rule") end
	d.rules = keep
	D.save_json_map(D.QOS_FILE, d)
	D.apply_qos()
	return D.ok({})
end

function M.sample_start(duration)
	duration = tonumber(duration) or 60
	if not (duration >= 10 and duration <= 300) then duration = 60 end
	duration = math.floor(duration)
	local pcap = D.SAMPLE_PCAP or "/tmp/zora_sample.pcap"
	local pat = pcap:match("([^/]+)$") or "zora_sample"
	sys.call("pkill -f " .. shq("tcpdump.*" .. pat) .. " 2>/dev/null")
	os.remove(pcap)
	sys.call(string.format(
		"sh -c 'timeout %d tcpdump -i br-lan -U -s 96 -c 4000 -w %s " ..
		"\"udp or tcp[tcpflags] & tcp-push != 0\" >/dev/null 2>&1 &'",
		duration, shq(pcap)))
	D.save_json_map(D.SAMPLE_STATE, { started = os.time(), duration = duration })
	return D.ok({ started = os.time(), duration = duration })
end

function M.sample_stop()
	local pcap = D.SAMPLE_PCAP or "/tmp/zora_sample.pcap"
	local pat = pcap:match("([^/]+)$") or "zora_sample"
	sys.call("pkill -f " .. shq("tcpdump.*" .. pat) .. " 2>/dev/null")
	return D.ok({})
end

function M.sample_result()
	local st = D.load_json_map(D.SAMPLE_STATE, function() return {} end)
	local running = D.sample_running()
	local pcap = D.SAMPLE_PCAP or "/tmp/zora_sample.pcap"
	local f = io.open(pcap, "rb")
	if not f then
		return { success = true, running = running, groups = {},
		         started = st.started, duration = st.duration, packets = 0 }
	end
	local data = f:read("*a")
	f:close()
	if not data or #data < 24 then
		return { success = true, running = running, groups = {},
		         started = st.started, duration = st.duration, packets = 0 }
	end

	local pkts = D.parse_pcap(data)
	local groups = {}
	local total = 0
	for _, p in ipairs(pkts) do
		if #p.payload >= 4 then
			total = total + 1
			local hex = {}
			for i = 1, 4 do hex[i] = string.format("%02x", p.payload:byte(i)) end
			local prefix = table.concat(hex, ":")
			local key = p.proto .. "|" .. p.dport .. "|" .. prefix
			local g = groups[key]
			if not g then
				g = { proto = p.proto, dport = p.dport, prefix = prefix,
				      count = 0, dsts = {}, srcs = {} }
				groups[key] = g
			end
			g.count = g.count + 1
			g.dsts[p.dst] = true
			g.srcs[p.src] = true
		end
	end

	local out = {}
	for _, g in pairs(groups) do
		local dsts, srcs = {}, {}
		for ip in pairs(g.dsts) do dsts[#dsts + 1] = ip end
		for ip in pairs(g.srcs) do srcs[#srcs + 1] = ip end
		out[#out + 1] = { proto = g.proto, dport = g.dport, prefix = g.prefix,
		                  count = g.count, dsts = dsts, srcs = srcs }
	end
	table.sort(out, function(a, b) return a.count > b.count end)
	local top = {}
	for i = 1, math.min(#out, 25) do top[i] = out[i] end

	return { success = true, running = running, groups = top, packets = total,
	         started = st.started, duration = st.duration }
end

function M.sample_save(name, proto, dport, prefix, cls)
	if not name or D.trim(name) == "" then return D.err("name required") end
	if not prefix or prefix == "" then return D.err("no fingerprint") end
	local np = norm_proto(proto)
	if not np then return D.err("proto must be tcp, udp or empty") end
	local ndp = valid_dport(dport)
	if not ndp then return D.err("invalid dport") end

	local parts = {}
	local i = 0
	for byte in prefix:gmatch("%x%x") do
		parts[#parts + 1] = i .. ":" .. byte
		i = i + 1
	end
	local dict = table.concat(parts, "|")
	if dict == "" then return D.err("invalid fingerprint") end

	local d = D.load_apps()
	local cname = D.trim(name)
	for _, a in ipairs(d.apps) do
		if a.name == cname then
			a.sigs[#a.sigs + 1] = { proto = np, dport = ndp, host = "", dict = dict }
			D.save_apps(d)
			return D.ok({ name = a.name, dict = dict, appended = true })
		end
	end
	d.seq = d.seq + 1
	d.apps[#d.apps + 1] = { id = d.seq, name = cname, class = cls or "game",
	                        sigs = { { proto = np, dport = ndp, host = "", dict = dict } } }
	D.save_apps(d)
	return D.ok({ name = cname, dict = dict, appended = false })
end

return M
