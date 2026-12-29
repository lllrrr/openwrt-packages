-- zora/apps.lua — 应用识别、流量统计、QoS 对外接口
-- 热路径（识别索引、conntrack 采集、指纹）留在主文件并通过 setup 注入。

local jsonc = require "luci.jsonc"
local jsonm = require "zora.json"
local util = require "zora.util"

local M, D = {}, {}
local COMMON_TLDS = { com = true, net = true, org = true, cn = true, io = true, edu = true, gov = true, co = true, tv = true, me = true }
local PREF_KEYS = { bento = true, poll_sec = true, slow_poll_sec = true, dns_poll_sec = true, history_poll_sec = true, site_probe_sec = true, evlog_poll_sec = true, sort = true, trend_mode = true, theme_mode = true, surface = true, lang = true, wallpaper = true, wallpaper_url = true, site_probes = true, stun_servers = true }

function M.setup(deps) D = deps or {} end

local function trim_lc(s) return util.trim(s):lower() end

local function norm_mac(m)
	if type(m) ~= "string" then return nil end
	m = util.trim(m):lower():gsub("%-", ":")
	if not m:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") or m == "00:00:00:00:00:00" then return nil end
	return m
end

local function norm_proto(p)
	p = trim_lc(p)
	return (p == "" or p == "tcp" or p == "udp") and p or nil
end

local function valid_dport(dp)
	dp = util.trim(dp)
	if dp == "" then return "" end
	local lo, hi = dp:match("^(%d+)%-(%d+)$")
	if lo then
		lo, hi = tonumber(lo), tonumber(hi)
		return (lo and hi and lo >= 1 and hi <= 65535 and lo <= hi) and (lo .. "-" .. hi) or nil
	end
	local n = dp:match("^(%d+)$") and tonumber(dp)
	return (n and n >= 1 and n <= 65535) and tostring(n) or nil
end

local function valid_sig_host(host)
	host = trim_lc(host)
	if host == "" then return "" end
	host = host:gsub("%.+$", "")
	if host == "" or host:find("[%s%c]") or #host > 253 then return nil end
	if host:find(".", 1, true) then return host end
	if #host < 4 or COMMON_TLDS[host] or not host:match("^[%w%-]+$") then return nil end
	return host
end

local function valid_sig_ip(ip)
	ip = util.trim(ip)
	if ip == "" then return "" end
	if not D.normalize_ip then return nil, "invalid ip" end
	local norm = D.normalize_ip(ip)
	if not norm or norm:find(":", 1, true) then return nil, "invalid ip" end
	local base_ip, plen = norm:match("^([^/]+)/(%d+)$")
	if plen then
		plen = tonumber(plen)
		if not plen or plen < 1 or plen > 32 then return nil, "invalid ip" end
	end
	base_ip = base_ip or norm
	if base_ip:match("^0%.") or (D.is_private_ip and D.is_private_ip(base_ip)) then return nil, "invalid ip" end
	return norm
end

local function dedup_sigs(sigs)
	if D.dedup_sigs then return D.dedup_sigs(sigs) end
	local seen, clean = {}, {}
	for _, sg in ipairs(sigs or {}) do
		local k = (sg.host or "") .. "|" .. (sg.proto or "") .. "|" .. (sg.dport or "") .. "|" .. (sg.dict or "") .. "|" .. (sg.ip or "")
		local prev = seen[k]
		if not prev then seen[k] = sg; clean[#clean + 1] = sg
		elseif sg.manual and not prev.manual then prev.manual = true end
	end
	return clean
end

-- Canonical override key; host-only rules normalize to bare host across preset/geosite refreshes.
local function sig_excl_key(sg)
	if type(sg) ~= "table" then return "" end
	local host, proto, dport, dict, ip = trim_lc(sg.host):gsub("%.+$", ""), trim_lc(sg.proto), trim_lc(sg.dport), trim_lc(sg.dict), trim_lc(sg.ip)
	if host ~= "" and dport == "" and dict == "" and ip == "" then return host end
	return host .. "|" .. proto .. "|" .. dport .. "|" .. dict .. "|" .. ip
end

local function excluded_to_set(arr)
	local set = {}
	for _, v in ipairs(type(arr) == "table" and arr or {}) do
		if type(v) == "string" then
			local k = trim_lc(v)
			if k ~= "" and k ~= "||||" then set[k] = true end
		end
	end
	return set
end

local function set_to_excluded(set)
	local out = {}
	for k in pairs(set) do out[#out + 1] = k end
	if #out == 0 then return nil end
	table.sort(out)
	return out
end

local function add_excluded(a, key)
	local k = trim_lc(key)
	if k == "" or k == "||||" then return end
	local set = excluded_to_set(a.excluded); set[k] = true; a.excluded = set_to_excluded(set)
end

local function remove_excluded(a, key)
	local k = trim_lc(key)
	if k == "" or type(a.excluded) ~= "table" then return end
	local set = excluded_to_set(a.excluded)
	if set[k] then set[k] = nil; a.excluded = set_to_excluded(set) end
end

local function migrate_count_map(tbl, rename_map)
	if type(tbl) ~= "table" then return false end
	local moves, changed = {}, false
	for old, val in pairs(tbl) do
		local new = rename_map[old]
		if new and new ~= old then moves[#moves + 1] = { old = old, new = new, val = tonumber(val) or 0 }; changed = true end
	end
	for _, mv in ipairs(moves) do tbl[mv.old] = nil; tbl[mv.new] = (tonumber(tbl[mv.new]) or 0) + mv.val end
	return changed
end

local function migrate_4w_map(tbl, rename_map)
	if type(tbl) ~= "table" then return false end
	local moves, changed = {}, false
	for old, val in pairs(tbl) do
		local new = rename_map[old]
		if new and new ~= old and type(val) == "table" then
			moves[#moves + 1] = {
				old = old, new = new,
				dd = tonumber(val[1]) or 0, du = tonumber(val[2]) or 0,
				pd = tonumber(val[3]) or 0, pu = tonumber(val[4]) or 0,
			}
			changed = true
		end
	end
	for _, mv in ipairs(moves) do
		tbl[mv.old] = nil
		local cur = type(tbl[mv.new]) == "table" and tbl[mv.new] or { 0, 0, 0, 0 }
		tbl[mv.new] = {
			(tonumber(cur[1]) or 0) + mv.dd,
			(tonumber(cur[2]) or 0) + mv.du,
			(tonumber(cur[3]) or 0) + mv.pd,
			(tonumber(cur[4]) or 0) + mv.pu,
		}
	end
	return changed
end

local function add_4w_tuple(dst, key, t)
	if type(t) ~= "table" then return end
	local dd, du, pd, pu = tonumber(t[1]) or 0, tonumber(t[2]) or 0, tonumber(t[3]) or 0, tonumber(t[4]) or 0
	if dd == 0 and du == 0 and pd == 0 and pu == 0 then return end
	local cur = dst[key]
	if not cur then dst[key] = { dd, du, pd, pu }
	else cur[1], cur[2], cur[3], cur[4] = cur[1] + dd, cur[2] + du, cur[3] + pd, cur[4] + pu end
end

function M.seed_presets(d, migrate_files)
	local presets_mod = require "zora.app_presets"
	d.seq = tonumber(d.seq) or 0
	d.apps = type(d.apps) == "table" and d.apps or {}

	local by_lc = {}
	for _, a in ipairs(d.apps) do
		local k = (a.name or ""):lower()
		if k ~= "" then by_lc[k] = by_lc[k] or {}; by_lc[k][#by_lc[k] + 1] = a end
	end

	local removed, rename_map = {}, {}
	for _, preset in ipairs(presets_mod.presets or {}) do
		local keys = { preset.name:lower() }
		for _, al in ipairs(preset.aliases or {}) do keys[#keys + 1] = al:lower() end
		local matches, seen_obj, target = {}, {}, nil
		for _, k in ipairs(keys) do
			for _, a in ipairs(by_lc[k] or {}) do
				if not removed[a] and not seen_obj[a] then
					seen_obj[a] = true; matches[#matches + 1] = a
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
				for ek in pairs(excluded_to_set(m.excluded)) do excl_set[ek] = true end
				if m.name and m.name ~= preset.name then rename_map[m.name] = preset.name end
				if m ~= target then
					removed[m] = true
					for _, sg in ipairs(m.sigs or {}) do target.sigs[#target.sigs + 1] = sg end
				end
			end
			target.excluded = set_to_excluded(excl_set)
			if next(excl_set) ~= nil then
				local kept_sigs = {}
				for _, sg in ipairs(target.sigs) do
					if sg.manual or not excl_set[sig_excl_key(sg)] then kept_sigs[#kept_sigs + 1] = sg end
				end
				target.sigs = kept_sigs
			end
			for _, sg in ipairs(target.sigs) do
				local h = sg.host and sg.host:lower() or ""
				if h ~= "" and host_set[h] and (sg.dport or "") == "" and (sg.dict or "") == "" and (sg.ip or "") == "" then sg.proto = "" end
			end
			for _, h in ipairs(preset.hosts or {}) do
				local cand = { proto = "", dport = "", host = h, dict = "" }
				if not excl_set[sig_excl_key(cand)] then target.sigs[#target.sigs + 1] = cand end
			end
			if preset.class == "game" and type(preset.ports) == "table" then
				for _, pt in ipairs(preset.ports) do
					local cand = { proto = pt.proto or "", dport = pt.dport or "", host = "", dict = "" }
					if not excl_set[sig_excl_key(cand)] then target.sigs[#target.sigs + 1] = cand end
				end
			end
			target.sigs = dedup_sigs(target.sigs); target.name = preset.name; target.class = preset.class
			target.curated = true; target.generic = false; target.feed = nil
			for _, k in ipairs(keys) do by_lc[k] = nil end
			by_lc[preset.name:lower()] = { target }
		else
			local sigs = {}
			for _, h in ipairs(preset.hosts or {}) do sigs[#sigs + 1] = { proto = "", dport = "", host = h, dict = "" } end
			if preset.class == "game" and type(preset.ports) == "table" then
				for _, pt in ipairs(preset.ports) do sigs[#sigs + 1] = { proto = pt.proto or "", dport = pt.dport or "", host = "", dict = "" } end
			end
			d.seq = d.seq + 1
			local app = { id = d.seq, name = preset.name, class = preset.class, sigs = dedup_sigs(sigs), curated = true, generic = false }
			d.apps[#d.apps + 1] = app; by_lc[preset.name:lower()] = { app }
		end
	end

	-- Drop stale feed-owned greatfire-* meta-lists carrying no manual rules
	for _, a in ipairs(d.apps) do
		if not removed[a] and a.feed ~= nil and a.feed ~= "" and a.feed ~= false and not a.curated
		   and (a.name or ""):lower():match("^greatfire") ~= nil then
			local has_manual = false
			for _, sg in ipairs(a.sigs or {}) do if sg.manual == true then has_manual = true; break end end
			if not has_manual then removed[a] = true end
		end
	end

	if next(removed) ~= nil then
		local keep = {}
		for _, a in ipairs(d.apps) do if not removed[a] then keep[#keep + 1] = a end end
		d.apps = keep
	end
	d.preset_ver = presets_mod.version

	if migrate_files and next(rename_map) ~= nil then
		if D.APPSTAT_FILE then
			local st, ch = D.load_json_map(D.APPSTAT_FILE, function() return {} end), false
			local function mig_bucket(b)
				if type(b) ~= "table" then return end
				if migrate_count_map(b.apps, rename_map) then ch = true end
				if migrate_count_map(b.apps_up, rename_map) then ch = true end
				if migrate_count_map(b.apps_dn, rename_map) then ch = true end
				if migrate_4w_map(b.apps_4w, rename_map) then ch = true end
				if migrate_count_map(b.low, rename_map) then ch = true end
				for _, m in pairs(type(b.dev) == "table" and b.dev or {}) do if migrate_count_map(m, rename_map) then ch = true end end
				for _, m in pairs(type(b.dev_up) == "table" and b.dev_up or {}) do if migrate_count_map(m, rename_map) then ch = true end end
				for _, m in pairs(type(b.dev_dn) == "table" and b.dev_dn or {}) do if migrate_count_map(m, rename_map) then ch = true end end
				for _, m in pairs(type(b.dev_4w) == "table" and b.dev_4w or {}) do if migrate_4w_map(m, rename_map) then ch = true end end
			end
			mig_bucket(st)
			for _, h in pairs(st.hist or {}) do mig_bucket(h) end
			if ch then D.save_json_map(D.APPSTAT_FILE, st) end
		end
		if D.APPIPS_FILE then
			local ips, moves, ip_ch = D.load_json_map(D.APPIPS_FILE, function() return {} end), {}, false
			for old, list in pairs(ips) do
				local new = rename_map[old]
				if new and new ~= old and type(list) == "table" then moves[#moves + 1] = { old = old, new = new, list = list }; ip_ch = true end
			end
			for _, mv in ipairs(moves) do
				ips[mv.old] = nil
				local dst, have = ips[mv.new] or {}, {}
				for _, v in ipairs(dst) do have[v] = true end
				for _, v in ipairs(mv.list) do if not have[v] and #dst < 512 then have[v] = true; dst[#dst + 1] = v end end
				ips[mv.new] = dst
			end
			if ip_ch then D.save_json_map(D.APPIPS_FILE, ips); if D.invalidate_appips then D.invalidate_appips() end end
		end
		if D.QOS_FILE and D.load_qos then
			local q, q_ch = D.load_qos(), false
			for _, r in ipairs(q.rules or {}) do if r.app and rename_map[r.app] then r.app = rename_map[r.app]; q_ch = true end end
			if q_ch then
				local seen_q, keep_q = {}, {}
				for _, r in ipairs(q.rules or {}) do
					local k = (r.ip or "") .. "|" .. (r.app or "")
					if not seen_q[k] then seen_q[k] = true; keep_q[#keep_q + 1] = r end
				end
				q.rules = keep_q; D.save_json_map(D.QOS_FILE, q)
				if D.apply_qos then pcall(D.apply_qos) end
			end
		end
	end
	return rename_map
end

function M.appseed()
	local presets_mod, d = require "zora.app_presets", D.load_apps()
	local renames = M.seed_presets(d, true)
	D.save_apps(d)
	if next(renames) ~= nil and D.apply_qos then pcall(D.apply_qos) end
	return D.ok({ seeded = #presets_mod.presets, total = #d.apps, preset_ver = d.preset_ver })
end

function M.prefsget()
	local p = D.load_json_map(D.PREFS_FILE, function() return {} end)
	p.updated_at = tonumber(p.updated_at) or 0
	return D.ok({ prefs = p })
end

function M.prefsset(payload)
	if not payload or type(payload) ~= "string" or payload == "" or #payload > 32768 then return D.err("invalid payload") end
	local okp, incoming = pcall(jsonc.parse, payload)
	if not okp or type(incoming) ~= "table" or #incoming > 0 then return D.err("invalid payload") end
	local clean = {}
	for k, v in pairs(incoming) do
		if PREF_KEYS[k] then
			if k == "poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or n < 1 or n > 30 then return D.err("invalid poll_sec") end
				clean[k] = math.floor(n)
			elseif k == "slow_poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or (n ~= 10 and n ~= 15 and n ~= 30) then return D.err("invalid slow_poll_sec") end
				clean[k] = n
			elseif k == "dns_poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or (n ~= 0 and n ~= 3 and n ~= 5 and n ~= 10) then return D.err("invalid dns_poll_sec") end
				clean[k] = n
			elseif k == "history_poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or (n ~= 15 and n ~= 30 and n ~= 60) then return D.err("invalid history_poll_sec") end
				clean[k] = n
			elseif k == "site_probe_sec" then
				local n = tonumber(v)
				if not n or n ~= n or (n ~= 0 and n ~= 30 and n ~= 60 and n ~= 120) then return D.err("invalid site_probe_sec") end
				clean[k] = n
			elseif k == "evlog_poll_sec" then
				local n = tonumber(v)
				if not n or n ~= n or (n ~= 3 and n ~= 5 and n ~= 10) then return D.err("invalid evlog_poll_sec") end
				clean[k] = n
			elseif k == "bento" then
				if type(v) ~= "table" or #v > 32 then return D.err("invalid bento") end
				clean[k] = v
			elseif k == "surface" then
				if v ~= "flat" and v ~= "liquid" then return D.err("invalid surface") end
				clean[k] = v
			elseif k == "lang" then
				if v ~= "auto" and v ~= "zh" and v ~= "en" then return D.err("invalid lang") end
				clean[k] = v
			elseif k == "wallpaper" then
				if v ~= "bing" and v ~= "solid" and v ~= "custom" then return D.err("invalid wallpaper") end
				clean[k] = v
			elseif k == "wallpaper_url" then
				if type(v) ~= "string" or #v > 512 then return D.err("invalid wallpaper_url") end
				if v ~= "" and ((not v:match("^https?://") and not v:match("^/luci%-static/")) or v:find('[%s%c"\'()\<>]')) then
					return D.err("invalid wallpaper_url")
				end
				clean[k] = v
			elseif k == "site_probes" then
				if type(v) ~= "table" then return D.err("invalid site_probes") end
				local cnt = 0
				for tk in pairs(v) do
					if type(tk) ~= "number" or tk < 1 or tk ~= math.floor(tk) then return D.err("invalid site_probes") end
					cnt = cnt + 1
				end
				if cnt ~= #v or #v > 16 then return D.err("invalid site_probes") end
				local norm, seen = {}, {}
				for i = 1, #v do
					local it = v[i]
					if type(it) ~= "table" or type(it.id) ~= "string" or type(it.name) ~= "string" or type(it.url) ~= "string" then
						return D.err("invalid site_probes")
					end
					local id = util.trim(it.id)
					if #id < 1 or #id > 32 or not id:match("^[A-Za-z0-9_%-]+$") then return D.err("invalid site_probes") end
					local name = util.trim(it.name)
					local _, nch = name:gsub("[^\128-\191]", "")
					if nch < 1 or nch > 32 or name:find('[<>"\'\r\n]') then return D.err("invalid site_probes") end
					if it.group ~= "cn" and it.group ~= "intl" then return D.err("invalid site_probes") end
					local url = util.trim(it.url)
					local _, uch = url:gsub("[^\128-\191]", "")
					if uch < 10 or uch > 256 or #url > 256 or not url:match("^https?://") or url:find('[%s%c<>"\'\\]') then
						return D.err("invalid site_probes")
					end
					local en = it.enabled
					if en == nil then en = true elseif type(en) ~= "boolean" then return D.err("invalid site_probes") end
					if not seen[id] then
						seen[id] = true
						norm[#norm + 1] = { id = id, name = name, group = it.group, url = url, enabled = en }
					end
				end
				clean[k] = norm
			elseif k == "stun_servers" then
				if type(v) ~= "table" then return D.err("invalid stun_servers") end
				local cnt = 0
				for tk in pairs(v) do
					if type(tk) ~= "number" or tk < 1 or tk ~= math.floor(tk) then return D.err("invalid stun_servers") end
					cnt = cnt + 1
				end
				if cnt ~= #v then return D.err("invalid stun_servers") end
				if #v > 12 then return D.err("too many stun_servers (max 12)") end
				local norm, seen = {}, {}
				for i = 1, #v do
					local it = v[i]
					if type(it) ~= "table" or type(it.host) ~= "string" or type(it.region) ~= "string" then
						return D.err("invalid stun_servers")
					end
					local host = util.trim(it.host)
					if #host < 1 or #host > 128
						or not host:match("^[A-Za-z0-9%.%-]+$")
						or not host:find("[A-Za-z0-9]")
						or host:sub(1, 1) == "." or host:sub(-1) == "."
						or host:sub(1, 1) == "-" or host:sub(-1) == "-"
						or host:find("..", 1, true)
					then
						return D.err("invalid stun_servers")
					end
					local port
					if it.port == nil then
						port = 3478
					elseif type(it.port) == "number" then
						if it.port ~= it.port or it.port ~= math.floor(it.port) or it.port < 1 or it.port > 65535 then
							return D.err("invalid stun_servers")
						end
						port = it.port
					elseif type(it.port) == "string" then
						local ps = util.trim(it.port)
						if not ps:match("^%d+$") then return D.err("invalid stun_servers") end
						port = tonumber(ps)
						if not port or port < 1 or port > 65535 then return D.err("invalid stun_servers") end
					else
						return D.err("invalid stun_servers")
					end
					local region = util.trim(it.region):upper()
					if region ~= "CN" and region ~= "INTL" then return D.err("invalid stun_servers") end
					local en = it.enabled
					if en == nil then en = true elseif type(en) ~= "boolean" then return D.err("invalid stun_servers") end
					local dk = host:lower() .. ":" .. tostring(port)
					if not seen[dk] then
						seen[dk] = true
						norm[#norm + 1] = { host = host, port = port, region = region, enabled = en }
					end
				end
				clean[k] = norm
			else
				if type(v) ~= "string" or #v > 32 then return D.err("invalid " .. k) end
				clean[k] = v
			end
		end
	end
	local prefs = D.load_json_map(D.PREFS_FILE, function() return {} end)
	for k, v in pairs(clean) do prefs[k] = v end
	if clean.site_probes == nil and incoming.site_probes == nil and payload:find('"site_probes"%s*:%s*null') then
		prefs.site_probes = nil
	end
	if clean.stun_servers == nil and incoming.stun_servers == nil and payload:find('"stun_servers"%s*:%s*null') then
		prefs.stun_servers = nil
	end
	prefs.updated_at = os.time()
	if not D.save_json_map(D.PREFS_FILE, prefs) then return D.err("cannot save prefs") end
	return D.ok({ prefs = prefs })
end

function M.applist()
	local def_st = function() return { day = "", apps = {} } end
	local st = (jsonm and jsonm.load_cached and D.APPSTAT_FILE)
		and jsonm.load_cached(D.APPSTAT_FILE, def_st)
		or D.load_json_map(D.APPSTAT_FILE, def_st)
	local st_apps = (type(st) == "table" and type(st.apps) == "table") and st.apps or {}
	local st_up = (type(st) == "table" and type(st.apps_up) == "table") and st.apps_up or {}
	local st_dn = (type(st) == "table" and type(st.apps_dn) == "table") and st.apps_dn or {}
	local st_4w = (type(st) == "table" and type(st.apps_4w) == "table") and st.apps_4w or {}
	local out = {}
	if D.load_apps_summary then
		local rows = D.load_apps_summary()
		if type(rows) == "table" and type(rows.apps) == "table" then rows = rows.apps end
		for _, a in ipairs(type(rows) == "table" and rows or {}) do
			local q = type(st_4w[a.name]) == "table" and st_4w[a.name] or nil
			out[#out + 1] = {
				id = a.id, name = a.name, class = a.class, curated = a.curated or false,
				custom = a.custom or false, generic = a.generic or false,
				sigs = a.sigs or 0, manual = a.manual or 0,
				bytes = st_apps[a.name] or 0,
				up_bytes = tonumber(st_up[a.name]) or 0,
				dn_bytes = tonumber(st_dn[a.name]) or 0,
				dd_bytes = q and (tonumber(q[1]) or 0) or 0,
				du_bytes = q and (tonumber(q[2]) or 0) or 0,
				pd_bytes = q and (tonumber(q[3]) or 0) or 0,
				pu_bytes = q and (tonumber(q[4]) or 0) or 0,
			}
		end
	else
		local d = D.load_apps()
		for _, a in ipairs(d.apps) do
			local mcnt = 0
			for _, sig in ipairs(a.sigs or {}) do if sig.manual then mcnt = mcnt + 1 end end
			local q = type(st_4w[a.name]) == "table" and st_4w[a.name] or nil
			out[#out + 1] = { id = a.id, name = a.name, class = a.class, curated = a.curated or false,
				custom = (not a.curated and not a.feed and not a.generic) or false, generic = a.generic or false,
				sigs = #(a.sigs or {}), manual = mcnt, bytes = st_apps[a.name] or 0,
				up_bytes = tonumber(st_up[a.name]) or 0, dn_bytes = tonumber(st_dn[a.name]) or 0,
				dd_bytes = q and (tonumber(q[1]) or 0) or 0, du_bytes = q and (tonumber(q[2]) or 0) or 0,
				pd_bytes = q and (tonumber(q[3]) or 0) or 0, pu_bytes = q and (tonumber(q[4]) or 0) or 0 }
		end
	end
	table.sort(out, function(x, y) return (x.bytes or 0) > (y.bytes or 0) end)
	return { success = true, running = true, apps = out, day = (type(st) == "table" and st.day) or "" }
end

function M.appstats(range)
	local st = D.load_json_map(D.APPSTAT_FILE, function() return { day = "", apps = {}, dev = {} } end)
	local now = os.time()
	local today, yday, buckets = os.date("%Y-%m-%d", now), os.date("%Y-%m-%d", now - 86400), {}
	if range == "week" then
		if st.day and st.day ~= "" then buckets[#buckets + 1] = st end
		for dk, h in pairs(st.hist or {}) do if dk ~= st.day then buckets[#buckets + 1] = h end end
	elseif range == "yesterday" then
		local h = (st.hist or {})[yday] or (st.day == yday and st or nil)
		if h then buckets[#buckets + 1] = h end
	else
		if st.day == today then buckets[#buckets + 1] = st end
	end
	local apps, apps_up, apps_dn, apps_4w, dev, dev_up, dev_dn, dev_4w, low, prox, nodes, ph = {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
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
		for k, v in pairs(b.apps or {}) do apps[k] = (apps[k] or 0) + (tonumber(v) or 0) end
		for k, v in pairs(type(b.apps_up) == "table" and b.apps_up or {}) do apps_up[k] = (apps_up[k] or 0) + (tonumber(v) or 0) end
		for k, v in pairs(type(b.apps_dn) == "table" and b.apps_dn or {}) do apps_dn[k] = (apps_dn[k] or 0) + (tonumber(v) or 0) end
		for k, v in pairs(type(b.apps_4w) == "table" and b.apps_4w or {}) do add_4w_tuple(apps_4w, k, v) end
		for k, v in pairs(b.low or {}) do low[k] = (low[k] or 0) + (tonumber(v) or 0) end
		for ip, m in pairs(b.dev or {}) do
			if type(m) == "table" then
				dev[ip] = dev[ip] or {}
				for k, v in pairs(m) do dev[ip][k] = (dev[ip][k] or 0) + (tonumber(v) or 0) end
			end
		end
		for ip, m in pairs(type(b.dev_up) == "table" and b.dev_up or {}) do
			if type(m) == "table" then
				dev_up[ip] = dev_up[ip] or {}
				for k, v in pairs(m) do dev_up[ip][k] = (dev_up[ip][k] or 0) + (tonumber(v) or 0) end
			end
		end
		for ip, m in pairs(type(b.dev_dn) == "table" and b.dev_dn or {}) do
			if type(m) == "table" then
				dev_dn[ip] = dev_dn[ip] or {}
				for k, v in pairs(m) do dev_dn[ip][k] = (dev_dn[ip][k] or 0) + (tonumber(v) or 0) end
			end
		end
		for ip, m in pairs(type(b.dev_4w) == "table" and b.dev_4w or {}) do
			if type(m) == "table" then
				dev_4w[ip] = dev_4w[ip] or {}
				for k, v in pairs(m) do add_4w_tuple(dev_4w[ip], k, v) end
			end
		end
	end
	local function by_bytes(a, b) return a.bytes > b.bytes end
	local names = {}
	for name, bytes in pairs(apps) do
		local q = apps_4w[name]
		names[#names + 1] = {
			name = name, bytes = bytes, up_bytes = apps_up[name] or 0, dn_bytes = apps_dn[name] or 0,
			dd_bytes = q and q[1] or 0, du_bytes = q and q[2] or 0, pd_bytes = q and q[3] or 0, pu_bytes = q and q[4] or 0,
			low = low[name] or 0,
		}
	end
	table.sort(names, by_bytes)

	local by_ip, custom_names, ip_mac_map = {}, {}, {}
	for _, d in ipairs((D.collect_devices_lite and D.collect_devices_lite()) or (D.collect_devices and D.collect_devices()) or {}) do
		if d.ip and d.ip ~= "" then by_ip[d.ip] = d end
	end
	if D.load_names then
		local raw_n = D.load_names()
		if type(raw_n) == "table" then
			for k, v in pairs(raw_n) do
				local nm = norm_mac(k)
				if nm and type(v) == "string" and v ~= "" then custom_names[nm] = v end
			end
		end
	end
	if D.ip_to_mac then
		local raw_m = D.ip_to_mac()
		if type(raw_m) == "table" then
			for ipk, mv in pairs(raw_m) do
				local nm = norm_mac(mv)
				if type(ipk) == "string" and ipk ~= "" and nm then ip_mac_map[ipk] = nm end
			end
		end
	end
	if D.KNOWN_FILE and D.load_json_map then
		local known = D.load_json_map(D.KNOWN_FILE, function() return {} end)
		if type(known) == "table" then
			for mk, entry in pairs(known) do
				local nm = norm_mac(mk)
				if nm and type(entry) == "table" and type(entry.last_ip) == "string" and entry.last_ip ~= "" and not ip_mac_map[entry.last_ip] then
					ip_mac_map[entry.last_ip] = nm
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
		local ing = ((not d_mac or not d) and D.match_ingress) and D.match_ingress(ip) or nil
		local ing_name = (ing and type(ing.name) == "string" and ing.name ~= "" and ing.name) or nil
		local d_name = custom or d_host or d_vendor or ing_name or d_mac or nil
		local ing_kind, ing_tag = (ing and ing.ingress) or "", (ing and ing.tag) or ""
		local du, dd, d4 = dev_up[ip], dev_dn[ip], dev_4w[ip]
		local row = {
			ip = ip, bytes = 0, up_bytes = 0, dn_bytes = 0,
			dd_bytes = 0, du_bytes = 0, pd_bytes = 0, pu_bytes = 0,
			apps = {}, mac = d_mac, name = d_name, vendor = d_vendor,
			ingress = ing_kind, ingress_tag = ing_tag,
		}
		for name, bytes in pairs(m) do
			local ub = (du and du[name]) or 0
			local db = (dd and dd[name]) or 0
			local q = d4 and d4[name]
			local qdd, qdu, qpd, qpu = q and q[1] or 0, q and q[2] or 0, q and q[3] or 0, q and q[4] or 0
			row.bytes = row.bytes + bytes
			row.up_bytes = row.up_bytes + ub
			row.dn_bytes = row.dn_bytes + db
			row.dd_bytes = row.dd_bytes + qdd
			row.du_bytes = row.du_bytes + qdu
			row.pd_bytes = row.pd_bytes + qpd
			row.pu_bytes = row.pu_bytes + qpu
			row.apps[#row.apps + 1] = {
				name = name, bytes = bytes, up_bytes = ub, dn_bytes = db,
				dd_bytes = qdd, du_bytes = qdu, pd_bytes = qpd, pu_bytes = qpu,
			}
			per_app[name] = per_app[name] or {}
			per_app[name][#per_app[name] + 1] = {
				ip = ip, bytes = bytes, up_bytes = ub, dn_bytes = db,
				dd_bytes = qdd, du_bytes = qdu, pd_bytes = qpd, pu_bytes = qpu,
				name = d_name, mac = d_mac, ingress = ing_kind, ingress_tag = ing_tag,
			}
		end
		table.sort(row.apps, by_bytes); devs[#devs + 1] = row
	end
	table.sort(devs, by_bytes)
	for _, list in pairs(per_app) do table.sort(list, by_bytes) end

	local function ranked(m, key)
		local out, tot = {}, 0
		for k, v in pairs(m or {}) do out[#out + 1] = { [key] = k, bytes = v }; tot = tot + v end
		table.sort(out, by_bytes); return out, tot
	end
	local plist, ptotal = ranked(prox, "group")
	local nlist = ranked(nodes, "node")
	local hlist = {}
	for host, e in pairs(ph) do
		local nl, gl = ranked(e.n, "node"), ranked(e.g, "group")
		hlist[#hlist + 1] = { host = host, bytes = e.b or 0, nodes = nl, groups = gl, node = nl[1] and nl[1].node, group = gl[1] and gl[1].group }
	end
	table.sort(hlist, by_bytes)
	while #hlist > 1000 do table.remove(hlist) end
	return { success = true, running = true, day = today, range = range or "today",
		apps = names, dev = devs, per_app = per_app, proxy = plist, proxy_total = ptotal, nodes = nlist, hosts = hlist }
end

function M.siglist(name)
	local d = D.load_apps()
	for _, a in ipairs(d.apps) do
		if a.name == name then
			local out = {}
			for i, sig in ipairs(a.sigs or {}) do
				out[#out + 1] = { idx = i, proto = sig.proto, dport = sig.dport, host = sig.host, ip = sig.ip or "", dict = sig.dict, manual = sig.manual and true or nil }
			end
			return D.ok({ name = a.name, class = a.class, sigs = out, excluded = a.excluded or {} })
		end
	end
	return D.err("no such app")
end

local function find_app_ci(apps, cname)
	local target, lc = nil, cname:lower()
	for _, a in ipairs(apps) do
		if a.name == cname then return a
		elseif not target and a.name and a.name:lower() == lc then target = a end
	end
	return target
end

function M.sigadd(name, proto, dport, host, ip)
	local cname = util.trim(name)
	if cname == "" or #cname > 64 or cname:find('[%c\\";{}]') then return D.err("invalid app name") end
	local np = norm_proto(proto); if not np then return D.err("proto must be tcp, udp or empty") end
	local ndp = valid_dport(dport); if not ndp then return D.err("invalid dport (expected 1-65535 or lo-hi)") end

	local raw_h, raw_ip = util.trim(host), util.trim(ip)
	if raw_h ~= "" and raw_ip == "" and D.normalize_ip then
		local promoted = D.normalize_ip(raw_h)
		if promoted and not promoted:find(":", 1, true) then raw_ip = promoted; raw_h = "" end
	end
	local nh = valid_sig_host(raw_h)
	if not nh then return D.err("invalid host (must contain a dot or brand label >= 4 chars)") end
	local nip, iperr = valid_sig_ip(raw_ip)
	if not nip then return D.err(iperr or "invalid ip") end
	if nip ~= "" and nh == nip then nh = "" end

	local d = D.load_apps()
	local target = find_app_ci(d.apps, cname)
	local sig, created = { proto = np, dport = ndp, host = nh, ip = nip, dict = "", manual = true }, false
	if not target then
		if nip == "" and not D.sig_usable(sig, "other") then return D.err("that would match everything: give a hostname, IP/CIDR, or a game port") end
		d.seq = (tonumber(d.seq) or 0) + 1
		target = { id = d.seq, name = cname, class = "other", sigs = { sig }, curated = false, generic = false }
		d.apps[#d.apps + 1] = target; created = true
	else
		if nip == "" and not D.sig_usable(sig, target.class) then return D.err("that would match everything: give a hostname, IP/CIDR, or a game port") end
		target.sigs = target.sigs or {}
		local replaced, keep = false, {}
		for _, ex in ipairs(target.sigs) do
			local ex_h, ex_ip, ex_p, ex_dp, ex_dict = (ex.host or ""):lower():gsub("%.+$", ""), ex.ip or "", ex.proto or "", ex.dport or "", ex.dict or ""
			local same = (ex_dict == "" and ex_dp == ndp) and (
				(ex_p == np and ex_h == nh and ex_ip == nip)
				or (nip ~= "" and ex_ip == nip and ex_p == np)
				or (nh ~= "" and nip ~= "" and ex_h == nh and ex_ip == ""))
			if same then
				if not replaced then keep[#keep + 1] = sig; replaced = true end
			else keep[#keep + 1] = ex end
		end
		if not replaced then keep[#keep + 1] = sig end
		target.sigs = keep
		remove_excluded(target, sig_excl_key(sig))
		if nh ~= "" and ndp == "" and nip == "" then
			remove_excluded(target, nh .. "|tcp|||"); remove_excluded(target, nh .. "||||")
		end
	end

	D.save_apps(d)
	if nip ~= "" and not nip:find("/", 1, true) and D.learn_app_ip then D.learn_app_ip(target.name, nip) end
	if D.invalidate_idx then D.invalidate_idx() end
	local rc_res = D.reclassify_dest and D.reclassify_dest(target.name, nh, nip) or nil
	return D.ok({ count = #target.sigs, created = created, name = target.name, reclassified = rc_res and rc_res.moved or 0 })
end

function M.sigdel(name, idx)
	local d = D.load_apps()
	for _, a in ipairs(d.apps) do
		if a.name == name then
			idx = tonumber(idx)
			if not idx or not a.sigs or not a.sigs[idx] then return D.err("no such signature") end
			local sg = a.sigs[idx]
			if (a.curated or (a.feed ~= nil and a.feed ~= "" and a.feed ~= false)) and not sg.manual then
				add_excluded(a, sig_excl_key(sg))
			end
			table.remove(a.sigs, idx); D.save_apps(d)
			if D.invalidate_idx then D.invalidate_idx() end
			return D.ok({ count = #a.sigs, excluded_count = #(a.excluded or {}) })
		end
	end
	return D.err("no such app")
end

function M.sigrestore(name)
	local cname = util.trim(name)
	if cname == "" then return D.err("no such app") end
	local d = D.load_apps()
	local target = find_app_ci(d.apps, cname)
	if not target then return D.err("no such app") end
	target.excluded = nil
	if target.curated then M.seed_presets(d, false) end
	D.save_apps(d)
	if D.invalidate_idx then D.invalidate_idx() end
	return D.ok({ ok = true, name = target.name, count = #(target.sigs or {}), excluded = {} })
end

function M.appdel(id, confirm)
	if tostring(confirm or "") ~= "yes" then return D.err("confirmation required: confirm=yes") end
	local d, keep, found, del_name, blocked = D.load_apps(), {}, false, nil, false
	for _, a in ipairs(d.apps) do
		if tostring(a.id) == tostring(id) then
			found = true
			if a.curated or a.feed or a.generic then blocked = true else del_name = a.name end
		else keep[#keep + 1] = a end
	end
	if not found then return D.err("no such app") end
	if blocked then return D.err("cannot delete built-in app") end
	d.apps = keep; D.save_apps(d)

	if del_name and del_name ~= "" then
		if D.QOS_FILE and D.load_qos then
			local q, qkeep, qch = D.load_qos(), {}, false
			for _, r in ipairs(q.rules or {}) do if r.app == del_name then qch = true else qkeep[#qkeep + 1] = r end end
			if qch then q.rules = qkeep; D.save_json_map(D.QOS_FILE, q); if D.apply_qos then pcall(D.apply_qos) end end
		end
		if D.APPIPS_FILE and D.load_appips then
			local ips = D.load_appips()
			if ips[del_name] ~= nil then
				ips[del_name] = nil; D.save_json_map(D.APPIPS_FILE, ips)
				if D.invalidate_appips then D.invalidate_appips() end
			end
		end
		if D.APPSTAT_FILE then
			local lk = jsonm.lock(D.APPSTAT_FILE, 2)
			local st = D.load_json_map(D.APPSTAT_FILE, function() return nil end)
			if type(st) == "table" then
				local sch = false
				local function clear_bucket(b)
					if type(b) ~= "table" then return end
					for _, k in ipairs({ "apps", "apps_up", "apps_dn", "apps_4w", "low" }) do
						local tbl = b[k]
						if type(tbl) == "table" and tbl[del_name] ~= nil then tbl[del_name] = nil; sch = true end
					end
					for _, dk in ipairs({ "dev", "dev_up", "dev_dn", "dev_4w" }) do
						local dmap = b[dk]
						if type(dmap) == "table" then
							for _, dm in pairs(dmap) do
								if type(dm) == "table" and dm[del_name] ~= nil then dm[del_name] = nil; sch = true end
							end
						end
					end
				end
				clear_bucket(st)
				for _, hb in pairs(type(st.hist) == "table" and st.hist or {}) do clear_bucket(hb) end
				if sch then D.save_json_map(D.APPSTAT_FILE, st) end
			end
			if lk then jsonm.unlock(lk) end
		end
	end
	return D.ok({})
end

function M.qoslist()
	local d, ips, now, out = D.load_qos(), D.load_appips(), (D.now_fn and D.now_fn()) or os.time(), {}
	for _, r in ipairs(d.rules) do
		local is_blk = (r.action == "block")
		out[#out + 1] = {
			id = r.id, ip = r.ip, app = r.app, dscp = r.dscp, action = r.action or "dscp",
			schedule = is_blk and r.schedule or nil,
			schedule_str = (is_blk and D.format_schedule and D.format_schedule(r.schedule)) or "",
			active_now = (not is_blk) or (not D.is_schedule_active) or D.is_schedule_active(r.schedule, now),
			ips = #(ips[r.app] or {}),
		}
	end
	return { success = true, running = true, rules = out, levels = D.QOS_LEVELS }
end

function M.qosadd(ip, app, dscp, schedule)
	if (not ip or ip == "") and (not app or app == "") then return D.err("pick a device, an app, or both") end
	if ip and ip ~= "" then
		local norm = D.normalize_ip(ip)
		if not norm then return D.err("invalid IP address or CIDR") end
		ip = norm
	end
	if app and app ~= "" and (type(app) ~= "string" or #app > 64 or app:find('[%c\\"\r\n;{}]')) then return D.err("invalid app name") end
	if dscp and dscp ~= "block" and D.QOS_LEVELS[dscp] == nil then return D.err("unknown class") end
	local is_block = (dscp == "block")
	if is_block and ip and ip ~= "" and D.is_trusted_proxy and D.is_trusted_proxy(ip) then return D.err("cannot block trusted proxy") end
	local norm_sched = nil
	if is_block and schedule ~= nil and schedule ~= "" then
		if not D.normalize_schedule then return D.err("schedule support unavailable") end
		local ns, serr = D.normalize_schedule(schedule)
		if serr then return D.err(serr) end
		norm_sched = ns
	end
	local d = D.load_qos()
	for _, r in ipairs(d.rules) do
		if (r.ip or "") == (ip or "") and (r.app or "") == (app or "") then
			if is_block and r.action == "block" then
				r.schedule = norm_sched; D.save_json_map(D.QOS_FILE, d)
				return D.ok({ id = r.id, updated = true, applied = D.apply_qos(), schedule = norm_sched,
					schedule_str = (D.format_schedule and D.format_schedule(norm_sched)) or "" })
			end
			return D.err("that rule already exists")
		end
	end
	d.seq = d.seq + 1
	d.rules[#d.rules + 1] = { id = d.seq, ip = ip or "", app = app or "",
		dscp = (not is_block) and (dscp or "cs1") or nil, action = is_block and "block" or "dscp",
		schedule = is_block and norm_sched or nil }
	D.save_json_map(D.QOS_FILE, d)
	return D.ok({ id = d.seq, applied = D.apply_qos(), schedule = is_block and norm_sched or nil,
		schedule_str = (is_block and D.format_schedule and D.format_schedule(norm_sched)) or "" })
end

function M.qosdel(id)
	local d, keep, found = D.load_qos(), {}, false
	for _, r in ipairs(d.rules) do
		if tostring(r.id) == tostring(id) then found = true else keep[#keep + 1] = r end
	end
	if not found then return D.err("no such rule") end
	d.rules = keep; D.save_json_map(D.QOS_FILE, d); D.apply_qos()
	return D.ok({})
end

return M
