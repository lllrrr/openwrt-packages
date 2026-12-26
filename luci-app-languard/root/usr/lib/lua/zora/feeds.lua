-- zora/feeds.lua — 订阅源
--
-- 一个源可能给三种东西:IP 列表、域名列表、geosite 分类。三者的更新都是
-- "整源替换"而不是增量追加,否则源里删掉的条目会永远留在名单里。

local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"

local M = {}
local D = {}

local MAX_FEED_BYTES = 33554432

function M.setup(deps)
	D = deps or {}
end

local function entry_meta(v)
	if D.entry_meta then return D.entry_meta(v) end
	local tv = type(v)
	if tv == "table" then return v end
	if tv == "string" or tv == "number" then
		return { source = "feed", feed = tostring(v), since = 0, note = "" }
	end
	return {}
end

local function load_jmap(path, shape)
	if D.load_json_map then return D.load_json_map(path, shape) end
	return jsonm.load(path, shape)
end

local function save_jmap(path, val)
	if D.save_json_map then return D.save_json_map(path, val) end
	return jsonm.save(path, val)
end

local function ok(t)
	t = t or {}
	t.success = true
	t.running = true
	return t
end

local function err(m) return { success = false, error = m } end

local function feed_skip(ip)
	local a, b = ip:match("^(%d+)%.(%d+)%.")
	if a then
		a, b = tonumber(a), tonumber(b)
		if a == 0 or a == 10 or a == 127 then return true end
		if a == 172 and b >= 16 and b <= 31 then return true end
		if a == 192 and b == 168 then return true end
		if a == 169 and b == 254 then return true end
		if a == 100 and b >= 64 and b <= 127 then return true end
		if a >= 224 then return true end          -- multicast / reserved
		return false
	end
	if ip == "::1" or ip == "::" or ip:match("^fe80") or ip:match("^f[cd]") or ip:match("^ff") then
		return true
	end
	return false
end

local function validate_feed_url(url)
	if type(url) ~= "string" or url == "" or #url > 2048 then
		return false, "invalid url"
	end
	if url:find("[%s%c]") then
		return false, "url contains whitespace or control characters"
	end
	if url:match("^file://") then
		if url:find("..", 1, true) then return false, "invalid upload path" end
		local path = url:match("^file://(/etc/zora/uploads/[A-Za-z0-9][A-Za-z0-9._-]*)$")
		if not path then
			return false, "local feed must reside in /etc/zora/uploads/"
		end
		return true, "local", path
	end
	if not url:match("^https?://") then
		return false, "url must start with http://, https:// or file:///etc/zora/uploads/"
	end
	local host = url:match("^https?://([^/%?:@#]+)")
	if not host or host == "" then return false, "missing host" end
	host = host:gsub("^[^@]+@", "")
	local v6 = host:match("^%[([^%]]+)%]")
	if v6 then
		host = v6:lower()
	else
		host = host:gsub(":%d+$", ""):lower()
	end
	if host == "" or host == "localhost" or host:match("%.localhost$") then
		return false, "loopback host rejected"
	end
	if host:match("^0x") or host:match("^%d+$") then
		return false, "numeric host form rejected"
	end
	if feed_skip(host) then
		return false, "loopback, private or link-local host rejected"
	end
	return true, "remote", url
end

local function fetch_raw(url, tmp, timeout_s)
	local ok_u, kind, target = validate_feed_url(url)
	if not ok_u then return nil, kind end
	if kind == "local" then
		local sz = fs.stat(target, "size")
		if not sz then return nil, "upload file not found" end
		if sz > MAX_FEED_BYTES then return nil, "feed exceeds 32MB limit" end
		local raw = D.read_all(target)
		if not raw then return nil, "cannot read upload file" end
		return raw
	end
	local rc = sys.call(string.format(
		"curl -fsSL --proto =http,https --proto-redir =http,https --max-filesize %d -m %d -o %s %s",
		MAX_FEED_BYTES, timeout_s or 60, D.shq(tmp), D.shq(target)))
	local sz = fs.stat(tmp, "size")
	if rc ~= 0 then
		fs.unlink(tmp)
		return nil, "download failed (curl " .. tostring(rc) .. ")"
	end
	if not sz or sz > MAX_FEED_BYTES then
		fs.unlink(tmp)
		return nil, "feed exceeds 32MB limit"
	end
	local raw = D.read_all(tmp)
	fs.unlink(tmp)
	if not raw then return nil, "download failed" end
	return raw
end

local function parse_domain_list(raw)
	local out, seen = {}, {}
	for line in raw:gmatch("[^\r\n]+") do
		line = line:gsub("#.*$", ""):gsub("^%s+", ""):gsub("%s+$", ""):lower()
		if line ~= "" and not line:find("^include:") and not line:find("^regexp:") then
			line = line:gsub("^full:", ""):gsub("^domain:", ""):gsub("%s*@!?[%w-]+", "")
			line = line:gsub("^%s+", ""):gsub("%s+$", "")
			if D.is_domain_token(line) and not seen[line] then
				seen[line] = true
				out[#out + 1] = line
			end
		end
	end
	return out
end

local function merge_app_feed(fd, domains)
	if #domains == 0 then return nil, "no domains in list" end
	local d = D.load_apps()
	local sigs = {}
	for _, dom in ipairs(domains) do
		sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dom, dict = "" }
	end
	for _, a in ipairs(d.apps) do
		if a.name == fd.name then
			a.sigs = sigs
			a.class = fd.cls or a.class
			a.feed = tostring(fd.id)
			D.save_apps(d)
			return #sigs
		end
	end
	d.seq = d.seq + 1
	d.apps[#d.apps + 1] = { id = d.seq, name = fd.name, class = fd.cls or "other",
	                        sigs = sigs, feed = tostring(fd.id) }
	D.save_apps(d)
	return #sigs
end

local function geosite_categories(data)
	local out = {}
	local i = 1
	while i <= #data do
		local tag, wire, val, nxt = D.pb_field(data, i)
		if not tag then break end
		i = nxt
		if tag == 1 and wire == 2 then
			local code, domains = nil, {}
			local j = 1
			while j <= #val do
				local t2, w2, v2, n2 = D.pb_field(val, j)
				if not t2 then break end
				j = n2
				if t2 == 1 and w2 == 2 then
					code = v2
				elseif t2 == 2 and w2 == 2 then
					local dtype, dval = 0, nil
					local k = 1
					while k <= #v2 do
						local t3, w3, v3, n3 = D.pb_field(v2, k)
						if not t3 then break end
						k = n3
						if t3 == 1 and w3 == 0 then dtype = v3
						elseif t3 == 2 and w3 == 2 then dval = v3 end
					end
					-- 仅保留含点号的 root domain (2) 与 full domain (3), 跳过 plain 子串 (0)、regex (1) 及无点号裸词
					if dval and (dtype == 2 or dtype == 3) then
						local dv = dval:lower():gsub("^%.+", ""):gsub("%.+$", "")
						if dv:find(".", 1, true) then
							domains[#domains + 1] = dv
						end
					end
				end
			end
			if code and #domains > 0 then out[code] = domains end
		end
	end
	return out
end

local function is_routing_geosite(lc)
	return lc:match("^geolocation") ~= nil
		or lc:match("^category") ~= nil
		or lc:match("^tld") ~= nil
		or lc:match("%-tld$") ~= nil
		or lc == "cn" or lc == "china-list" or lc == "direct" or lc == "proxy" or lc == "private"
		or lc == "gfw" or lc:match("^greatfire") ~= nil
		or lc == "google-registry-tld" or lc == "connectivity-check" or lc == "win-spy"
end

local function append_manual_sigs(dst, src)
	dst.sigs = dst.sigs or {}
	local seen_sig = {}
	for i, s in ipairs(dst.sigs) do
		local k = (s.host or ""):lower() .. "|" .. (s.proto or "") .. "|"
			.. (s.dport or "") .. "|" .. (s.dict or "") .. "|" .. (s.ip or "")
		seen_sig[k] = i
	end
	for _, s in ipairs(src.sigs or {}) do
		if s.manual == true or (s.ip and s.ip ~= "") then
			local k = (s.host or ""):lower() .. "|" .. (s.proto or "") .. "|"
				.. (s.dport or "") .. "|" .. (s.dict or "") .. "|" .. (s.ip or "")
			local pos = seen_sig[k]
			if not pos then
				dst.sigs[#dst.sigs + 1] = s
				seen_sig[k] = #dst.sigs
			elseif s.manual then
				dst.sigs[pos].manual = true
			end
		end
	end
end

local function merge_geosite(fd, cats)
	local d = D.load_apps()
	local fid = tostring(fd.id)
	local by_name = {}
	for _, a in ipairs(d.apps) do
		if a.name then by_name[a.name:lower()] = a end
	end
	local alias_to_app = {}
	local okp, presets_mod = pcall(require, "zora.app_presets")
	if okp and type(presets_mod) == "table" then
		for _, p in ipairs(presets_mod.presets or {}) do
			local target = by_name[p.name:lower()]
			if target then
				alias_to_app[p.name:lower()] = target
				for _, al in ipairs(p.aliases or {}) do
					alias_to_app[al:lower()] = target
				end
			end
		end
	end
	local made, updated, skipped = 0, 0, 0
	local seen_app = {}
	for code, domains in pairs(cats) do
		local lc = code:lower()
		local routing = is_routing_geosite(lc)
		if routing then
			skipped = skipped + 1
		else
			local generic = (code == code:upper() and #domains > 50) or #domains > 300
			local ex = alias_to_app[lc] or by_name[lc]
			if ex then
				-- 不修改 curated 应用或手动应用的签名,仅更新 feed 拥有的条目
				if ex.curated or not ex.feed then
					skipped = skipped + 1
				else
					local excl_set = {}
					if type(ex.excluded) == "table" then
						for _, ek in ipairs(ex.excluded) do
							if type(ek) == "string" then
								local nk = ek:gsub("^%s+", ""):gsub("%s+$", ""):lower()
								if nk ~= "" then excl_set[nk] = true end
							end
						end
					end
					local sigs = {}
					local seen_sig = {}
					for _, dom in ipairs(domains) do
						local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
						if dv:find(".", 1, true) then
							local k = dv .. "|tcp|||"
							if not excl_set[k] and not excl_set[dv] and not seen_sig[k] then
								sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }
								seen_sig[k] = #sigs
							end
						end
					end
					-- 保留用户在 feed 应用上手工添加的分类/IP 签名,避免每日 geosite 刷新覆盖
					for _, s in ipairs(ex.sigs or {}) do
						if s.manual == true or (s.ip and s.ip ~= "") then
							local k = (s.host or ""):lower() .. "|" .. (s.proto or "") .. "|"
								.. (s.dport or "") .. "|" .. (s.dict or "") .. "|" .. (s.ip or "")
							local pos = seen_sig[k]
							if not pos then
								sigs[#sigs + 1] = s
								seen_sig[k] = #sigs
							elseif s.manual then
								sigs[pos].manual = true
							end
						end
					end
					if #sigs > 0 or next(excl_set) ~= nil then
						ex.sigs = sigs
						ex.feed = fid
						ex.generic = generic
						seen_app[ex] = true
						updated = updated + 1
					else
						skipped = skipped + 1
					end
				end
			else
				local sigs = {}
				local seen_sig = {}
				for _, dom in ipairs(domains) do
					local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
					if dv:find(".", 1, true) then
						local k = dv .. "|tcp|||"
						if not seen_sig[k] then
							sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }
							seen_sig[k] = #sigs
						end
					end
				end
				if #sigs > 0 then
					d.seq = d.seq + 1
					local app = { id = d.seq, name = code, class = fd.cls or "other",
					              sigs = sigs, feed = fid, generic = generic }
					d.apps[#d.apps + 1] = app
					by_name[lc] = app
					seen_app[app] = true
					made = made + 1
				else
					skipped = skipped + 1
				end
			end
		end
	end
	-- 移除本次 geosite.dat 中已消失、已列入路由跳过清单、或已归入 curated 预设别名的本订阅自有分类
	local keep = {}
	for _, a in ipairs(d.apps) do
		local lc_name = (a.name or ""):lower()
		local aliased_target = alias_to_app[lc_name]
		local should_prune = tostring(a.feed or "") == fid and not a.curated
			and (not seen_app[a] or is_routing_geosite(lc_name) or (aliased_target ~= nil and aliased_target ~= a))
		if should_prune then
			-- 保留用户在被裁剪 feed 应用上手工添加的签名或 IP 签名
			if aliased_target and aliased_target ~= a then
				append_manual_sigs(aliased_target, a)
			else
				local man_sigs = {}
				for _, s in ipairs(a.sigs or {}) do
					if s.manual == true or (s.ip and s.ip ~= "") then
						man_sigs[#man_sigs + 1] = s
					end
				end
				if #man_sigs > 0 then
					a.sigs = man_sigs
					a.feed = nil
					keep[#keep + 1] = a
				end
			end
		else
			keep[#keep + 1] = a
		end
	end
	d.apps = keep
	D.save_apps(d)
	return made, updated, skipped
end

local function load_feeds()
	local f = load_jmap(D.FEEDS_FILE, function() return { seq = 0, feeds = {} } end)
	f.seq = tonumber(f.seq) or 0
	if type(f.feeds) ~= "table" then f.feeds = {} end
	for _, fd in ipairs(f.feeds) do
		if fd.interval == nil then fd.interval = 86400 end
	end
	return f
end

M.ADGUARD_PRESETS = {
	{
		id = "anti-ad",
		name = "Anti-AD (CN)",
		kind = "domain",
		url = "https://raw.githubusercontent.com/privacy-protection-tools/anti-AD/master/anti-ad-domains.txt",
		interval = 86400,
		desc_zh = "中文高命中广告与追踪过滤，兼顾国内 App 体验",
		desc_en = "Popular China-focused ad & tracker filter list",
	},
	{
		id = "adguard-dns",
		name = "AdGuard DNS Filter",
		kind = "domain",
		url = "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
		interval = 86400,
		desc_zh = "AdGuard 官方 DNS 综合规则（支持 ||domain^ 与 @@ 放行）",
		desc_en = "Official AdGuard DNS filter (||domain^ & @@ allow rules)",
	},
	{
		id = "hagezi-light",
		name = "HaGeZi Multi Light",
		kind = "domain",
		url = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/light.txt",
		interval = 86400,
		desc_zh = "轻量级低误杀规则，适合低内存路由器",
		desc_en = "Lightweight low-false-positive list for small routers",
	},
}

function M.presets()
	return ok({ presets = M.ADGUARD_PRESETS })
end

-- Parse a single line of AdBlock/AdGuard DNS, Hosts, or plain domain syntax.
-- Returns kind ("block"|"allow"|"comment"|"skip"), domain_or_nil.
local function parse_adblock_line(line)
	if type(line) ~= "string" then return "comment", nil end
	local s = line:gsub("^%s+", ""):gsub("%s+$", "")
	if s == "" then return "comment", nil end
	local c1 = s:sub(1, 1)
	if c1 == "!" or c1 == "#" or c1 == "[" or s:sub(1, 2) == "//" then
		return "comment", nil
	end
	-- Handle hosts-file entries with trailing inline comments (including "## ...")
	-- before cosmetic rule detection so valid hosts lines aren't falsely skipped.
	local h_cand = s:gsub("%s+#.*$", ""):gsub("%s+//.*$", "")
	local h_dom_pre = h_cand:match("^[0127:%.]+%s+([%w%.%-]+)$")
	if h_dom_pre then
		h_dom_pre = h_dom_pre:lower():gsub("%.$", "")
		if D.is_domain_token(h_dom_pre) then return "block", h_dom_pre end
		return "skip", nil
	end
	-- Cosmetic / scriptlet / regex rules cannot run in DNS
	if s:find("##", 1, true) or s:find("#@#", 1, true) or s:find("#?#", 1, true)
		or s:find("#$#", 1, true) or c1 == "/" then
		return "skip", nil
	end
	local is_allow = false
	if s:sub(1, 2) == "@@" then
		is_allow = true
		s = s:sub(3)
	end
	-- AdBlock domain rule: ||domain^ or ||domain^$important
	if s:sub(1, 2) == "||" then
		local body = s:sub(3)
		local dollar = body:find("$", 1, true)
		if dollar then
			local mods = body:sub(dollar + 1):lower()
			-- Skip rules carrying client/path/type modifiers that DNS cannot express
			if mods ~= "" and mods ~= "important" and mods ~= "all" and mods ~= "document" then
				return "skip", nil
			end
			body = body:sub(1, dollar - 1)
		end
		body = body:gsub("%^.*$", ""):lower():gsub("^%*?%.?", ""):gsub("%.$", "")
		if body:find("[/*?]", 1) then return "skip", nil end
		if D.is_domain_token(body) then
			return is_allow and "allow" or "block", body
		end
		return "skip", nil
	end
	if is_allow then return "skip", nil end
	-- Plain domain fallback (strip inline comments first)
	s = h_cand
	local dtok = s:lower():gsub("^%*?%.?", ""):gsub("%.$", "")
	if D.is_domain_token(dtok) then return "block", dtok end
	return "skip", nil
end

local function fetch_feed(fd, ips, now)
	local tmp = "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".txt"
	local raw, why = fetch_raw(fd.url, tmp, 60)
	if not raw then return nil, why end
	if raw == "" then return nil, "download failed" end

	local is_dom_kind = ((fd.kind or "ip") == "domain")
	local max_dom = D.MAX_DOMAINS or 20000
	local wanted, dn, dn_allow, overflow_seen = {}, {}, {}, {}
	local n, dn_n, dn_allow_n, skipped, raw_total = 0, 0, 0, 0, 0
	local truncated, dom_truncated = false, false

	for line in raw:gmatch("[^\r\n]+") do
		if is_dom_kind then
			local kind, dom = parse_adblock_line(line)
			if kind == "block" and dom then
				if not dn[dom] and not overflow_seen[dom] then
					raw_total = raw_total + 1
					if dn_n < max_dom then
						dn[dom] = true
						dn_n = dn_n + 1
					else
						overflow_seen[dom] = true
						dom_truncated = true
					end
				end
			elseif kind == "allow" and dom and not dn_allow[dom] then
				if dn_allow_n < 2000 then
					dn_allow[dom] = true
					dn_allow_n = dn_allow_n + 1
				else
					skipped = skipped + 1
					dom_truncated = true
				end
			elseif kind == "skip" then
				skipped = skipped + 1
			end
		else
			line = line:gsub("#.*$", ""):gsub("//.*$", "")
			for tok in line:gmatch("[^%s,;\t]+") do
				local norm = D.normalize_ip(tok)
				if norm and not feed_skip(norm) and not D.is_trusted_proxy(norm) and not wanted[norm] then
					if n >= D.MAX_FEED_IPS then
						truncated = true
						break
					end
					wanted[norm] = true
					n = n + 1
				elseif (fd.kind or "ip") ~= "ip" and not norm then
					local dtok = tok:lower():gsub("^%*?%.?", ""):gsub("%.$", "")
					if D.is_domain_token(dtok) and not dn[dtok] and not overflow_seen[dtok] then
						raw_total = raw_total + 1
						if dn_n < max_dom then
							dn[dtok] = true
							dn_n = dn_n + 1
						else
							overflow_seen[dtok] = true
							dom_truncated = true
						end
					end
				end
			end
			if truncated then break end
		end
	end
	if n == 0 and dn_n == 0 and dn_allow_n == 0 then return nil, "nothing usable in feed" end

	local prev = 0
	for _, meta in pairs(ips) do
		if tostring(meta.feed or "") == tostring(fd.id) then prev = prev + 1 end
	end
	if not is_dom_kind and prev > 100 and n < prev / 2 then
		return nil, string.format("feed shrank from %d to %d, keeping the old list", prev, n)
	end

	if is_dom_kind or dn_n > 0 then
		local doms = D.load_domains()
		local prev_dom = 0
		for _, raw_meta in pairs(doms.names or {}) do
			local meta = entry_meta(raw_meta)
			if tostring(meta.feed or "") == tostring(fd.id) then prev_dom = prev_dom + 1 end
		end
		if prev_dom > 100 and dn_n < prev_dom / 2 then
			return nil, string.format("domain feed shrank from %d to %d, keeping the old list", prev_dom, dn_n)
		end
	end

	local added, removed = {}, {}
	for ip, meta in pairs(ips) do
		if tostring(meta.feed or "") == tostring(fd.id) and not wanted[ip] then
			ips[ip] = nil
			removed[#removed + 1] = ip
		end
	end
	for ip in pairs(wanted) do
		if ips[ip] == nil then
			ips[ip] = { since = now, note = "feed: " .. fd.name,
			            source = "feed", feed = tostring(fd.id) }
			added[#added + 1] = ip
		end
	end

	fd.last = now
	fd.last_count = is_dom_kind and dn_n or #added
	fd.last_total = is_dom_kind and raw_total or n
	fd.last_skipped = is_dom_kind and skipped or 0
	fd.last_allow = is_dom_kind and dn_allow_n or 0
	fd.last_truncated = truncated or dom_truncated
	fd.last_error = nil
	return {
		added = added, removed = removed, total = fd.last_total,
		truncated = truncated or dom_truncated,
		skipped = skipped,
		domains = dn, domain_allow = dn_allow,
	}
end

local function with_dom_lock(fn)
	if D.with_domain_lock then
		local r1, r2 = D.with_domain_lock(fn)
		if type(r1) == "table" and r1.success == false and r1.error == "busy, retry" then
			return nil, r1.error
		end
		return r1, r2
	end
	if D.DOMAIN_FILE then
		local lk = jsonm.lock(D.DOMAIN_FILE, 3)
		if not lk then return nil, "busy, retry" end
		local ok_r, r1, r2 = pcall(fn)
		jsonm.unlock(lk)
		if not ok_r then return nil, tostring(r1) end
		return r1, r2
	end
	return fn()
end

-- Keep allowlisted feed entries shadowed in d.names so allow_del restores blocking immediately.
local function merge_feed_domains(fd, wanted, now, feed_allow)
	local res, lerr = with_dom_lock(function()
		local d = D.load_domains()
		d.names = type(d.names) == "table" and d.names or {}
		d.allow = type(d.allow) == "table" and d.allow or {}
		local id = tostring(fd.id)
		local changed = 0
		local compacted = false
		for name, raw_meta in pairs(d.names) do
			local meta = entry_meta(raw_meta)
			if tostring(meta.feed or "") == id and not (wanted and wanted[name]) then
				d.names[name] = nil
				changed = changed + 1
			end
		end
		local dom_cnt = 0
		for _ in pairs(d.names) do dom_cnt = dom_cnt + 1 end
		local max_dom = D.MAX_DOMAINS or 20000
		local wkeys = {}
		for name in pairs(wanted or {}) do wkeys[#wkeys + 1] = name end
		table.sort(wkeys)
		for _, name in ipairs(wkeys) do
			if d.names[name] == nil then
				if dom_cnt >= max_dom then break end
				-- Compact feed entry: store feed id string instead of a 101-byte object.
				d.names[name] = id
				dom_cnt = dom_cnt + 1
				changed = changed + 1
			elseif type(d.names[name]) == "table" and tostring(d.names[name].feed or "") == id then
				d.names[name] = id
				compacted = true
			end
		end
		-- Sync feed-provided @@||allow^ exceptions tagged with feed id
		for name, meta in pairs(d.allow) do
			if type(meta) == "table" and tostring(meta.feed or "") == id and (not feed_allow or not feed_allow[name]) then
				d.allow[name] = nil
				changed = changed + 1
			end
		end
		local akeys = {}
		for name in pairs(feed_allow or {}) do akeys[#akeys + 1] = name end
		table.sort(akeys)
		for _, name in ipairs(akeys) do
			if d.allow[name] == nil then
				d.allow[name] = { since = now, feed = id, note = "feed: " .. fd.name }
				changed = changed + 1
			end
		end
		if changed > 0 or compacted then D.save_domains(d) end
		return changed
	end)
	if res == nil then return 0, lerr end
	return res
end

local function refresh_due_feeds(now)
	local f = load_feeds()
	local due
	for _, fd in ipairs(f.feeds) do
		local iv = tonumber(fd.interval) or 0
		if fd.enabled ~= false and iv > 0 and
		   (now - (tonumber(fd.last) or 0)) >= iv then
			due = fd
			break
		end
	end
	if not due then return nil end

	if (due.kind or "ip") == "app" or (due.kind or "ip") == "geosite" then
		local r = D.methods.feedrefresh(due.id)
		return { id = due.id, name = due.name, app = true, ok = r and r.success or false }
	end

	local lk = D.lock_acquire(D.IPSTATE_FILE, 10)
	if not lk then
		return { id = due.id, name = due.name, error = "busy" }
	end
	local ips = D.load_ipstate()
	local delta, why = fetch_feed(due, ips, now)
	if not delta then
		due.last_error = why
		due.last = now
		save_jmap(D.FEEDS_FILE, f)
		D.lock_release(lk)
		D.notify_event("feed_fail", "Feed failed: " .. due.name, tostring(why))
		return { id = due.id, name = due.name, error = why }
	end

	local dch, derr = merge_feed_domains(due, delta.domains, now, delta.domain_allow)
	if derr then
		due.last_error = derr
		save_jmap(D.FEEDS_FILE, f)
		D.lock_release(lk)
		return { id = due.id, name = due.name, error = derr }
	end
	save_jmap(D.FEEDS_FILE, f)
	D.save_ipstate(ips)
	D.lock_release(lk)
	D.render_rules(D.load_state())
	D.apply_ip_delta(delta)
	if dch > 0 then D.apply_domains() end
	return { id = due.id, name = due.name, added = #delta.added,
	         removed = #delta.removed, domains = dch, truncated = delta.truncated }
end

function M.feedlist()
	local f = load_feeds()
	local ips = D.load_ipstate and D.load_ipstate() or {}
	local counts = {}
	for _, meta in pairs(ips) do
		local id = tostring(meta.feed or "")
		if id ~= "" then counts[id] = (counts[id] or 0) + 1 end
	end
	local dom_counts = {}
	if D.load_domains then
		local doms = D.load_domains()
		for _, raw_meta in pairs((doms and doms.names) or {}) do
			local meta = entry_meta(raw_meta)
			local id = tostring(meta.feed or "")
			if id ~= "" then dom_counts[id] = (dom_counts[id] or 0) + 1 end
		end
	end
	local app_counts = {}
	if D.load_apps then
		local apps = D.load_apps()
		for _, a in ipairs((apps and apps.apps) or {}) do
			local id = tostring(a.feed or "")
			if id ~= "" then app_counts[id] = (app_counts[id] or 0) + 1 end
		end
	end
	local out = {}
	for _, fd in ipairs(f.feeds) do
		local fid = tostring(fd.id)
		local kind = fd.kind or "ip"
		local imp
		if kind == "domain" then
			imp = dom_counts[fid] or 0
		elseif kind == "geosite" or kind == "app" then
			imp = app_counts[fid] or tonumber(fd.last_count) or 0
		else
			imp = counts[fid] or 0
		end
		out[#out + 1] = { id = fd.id, name = fd.name, url = fd.url,
		                  enabled = fd.enabled ~= false, imported = imp,
		                  last = fd.last, last_count = fd.last_count,
		                  interval = tonumber(fd.interval) or 0,
		                  kind = kind, cls = fd.cls,
		                  last_error = fd.last_error,
		                  skipped = tonumber(fd.last_skipped) or 0,
		                  allow_count = tonumber(fd.last_allow) or 0,
		                  total = fd.last_total, truncated = fd.last_truncated }
	end
	return { success = true, running = true, feeds = out }
end

function M.feedadd(name, url, interval, kind, cls)
	url = tostring(url or "")
	if url == "" then return err("url required") end
	local ok_u, why_u = validate_feed_url(url)
	if not ok_u then return err(why_u) end

	local iv = tonumber(interval)
	if interval ~= nil and interval ~= "" and (not iv or iv < 0) then
		return err("invalid interval")
	end
	if iv == nil then iv = 86400 end

	local f = load_feeds()
	f.seq = (tonumber(f.seq) or 0) + 1
	kind = tostring(kind or "ip")
	if kind ~= "ip" and kind ~= "domain" and kind ~= "app" and kind ~= "geosite" then kind = "ip" end
	f.feeds[#f.feeds + 1] = { id = f.seq, name = (name ~= nil and name ~= "" and name) or url,
	                          url = url, enabled = true, interval = iv,
	                          kind = kind, cls = (cls ~= nil and cls ~= "" and cls) or nil }
	save_jmap(D.FEEDS_FILE, f)
	return ok({ id = f.seq })
end

function M.feeddel(id)
	local f = load_feeds()
	local keep, removed = {}, false
	local gone
	for _, fd in ipairs(f.feeds) do
		if tostring(fd.id) == tostring(id) then removed = true; gone = fd
		else keep[#keep + 1] = fd end
	end
	if not removed then return err("no such feed") end

	local lk = D.lock_acquire(D.IPSTATE_FILE, 10)
	if not lk then return err("busy, retry") end

	-- Acquire domain lock and prune domains BEFORE removing the feed record so a busy
	-- domain lock never leaves orphaned feed rules behind after returning busy.
	local dchanged, derr = with_dom_lock(function()
		local doms = D.load_domains()
		local ch = 0
		for name, raw_meta in pairs(doms.names or {}) do
			local meta = entry_meta(raw_meta)
			if tostring(meta.feed or "") == tostring(id) then
				doms.names[name] = nil
				ch = ch + 1
			end
		end
		for name, meta in pairs(doms.allow or {}) do
			if type(meta) == "table" and tostring(meta.feed or "") == tostring(id) then
				doms.allow[name] = nil
				ch = ch + 1
			end
		end
		if ch > 0 then D.save_domains(doms) end
		return ch
	end)
	if dchanged == nil then
		D.lock_release(lk)
		return err(derr or "busy, retry")
	end

	f.feeds = keep
	if gone and gone.url then
		local path = gone.url:match("^file://(/etc/zora/uploads/[A-Za-z0-9][A-Za-z0-9._-]*)$")
		if path and not path:find("..", 1, true) then
			fs.unlink(path)
		end
	end
	save_jmap(D.FEEDS_FILE, f)

	local ips = D.load_ipstate()
	for ip, meta in pairs(ips) do
		if tostring(meta.feed or "") == tostring(id) then ips[ip] = nil end
	end
	D.save_ipstate(ips)
	D.lock_release(lk)

	if (tonumber(dchanged) or 0) > 0 then
		D.apply_domains()
	end

	local apps = D.load_apps()
	local akeep, ach = {}, false
	for _, a in ipairs(apps.apps or {}) do
		if tostring(a.feed or "") == tostring(id) then
			ach = true
		else
			akeep[#akeep + 1] = a
		end
	end
	if ach then
		apps.apps = akeep
		D.save_apps(apps)
	end

	D.render_rules(D.load_state())
	D.reload_firewall()
	return ok({})
end

function M.feedrefresh(id)
	local f = load_feeds()
	local fd
	for _, x in ipairs(f.feeds) do
		if tostring(x.id) == tostring(id) then fd = x end
	end
	if not fd then return err("no such feed") end

	if (fd.kind or "ip") == "geosite" then
		local tmp = "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".dat"
		local raw, why = fetch_raw(fd.url, tmp, 120)
		if not raw or #raw < 32 then return err(why or "download failed") end
		local cats = geosite_categories(raw)
		local n = 0
		for _ in pairs(cats) do n = n + 1 end
		if n == 0 then return err("no categories in file") end
		local made, updated, skipped = merge_geosite(fd, cats)
		fd.last, fd.last_count, fd.last_error = os.time(), made + updated, nil
		save_jmap(D.FEEDS_FILE, f)
		return ok({ added = made, merged = updated, skipped = skipped, total = made + updated })
	end

	if (fd.kind or "ip") == "app" then
		local tmp = "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".txt"
		local raw, why = fetch_raw(fd.url, tmp, 60)
		if not raw then return err(why or "download failed") end
		local n, mwhy = merge_app_feed(fd, parse_domain_list(raw))
		if not n then return err(mwhy) end
		fd.last, fd.last_count, fd.last_error = os.time(), n, nil
		save_jmap(D.FEEDS_FILE, f)
		return ok({ added = n, merged = n, total = n })
	end

	local lk = D.lock_acquire(D.IPSTATE_FILE, 10)
	if not lk then return err("busy, retry") end
	local ips = D.load_ipstate()
	local delta, why = fetch_feed(fd, ips, os.time())
	if not delta then
		fd.last_error = why
		save_jmap(D.FEEDS_FILE, f)
		D.lock_release(lk)
		return err(why)
	end

	local dch, derr = merge_feed_domains(fd, delta.domains, os.time(), delta.domain_allow)
	if derr then
		fd.last_error = derr
		save_jmap(D.FEEDS_FILE, f)
		D.lock_release(lk)
		return err(derr)
	end
	save_jmap(D.FEEDS_FILE, f)
	D.save_ipstate(ips)
	D.lock_release(lk)
	D.render_rules(D.load_state())
	D.apply_ip_delta(delta)
	if dch > 0 then D.apply_domains() end
	local max_dom = D.MAX_DOMAINS or 20000
	return { success = true, running = true, added = #delta.added,
	         removed = #delta.removed, total = delta.total, domains = dch,
	         skipped = delta.skipped or 0,
	         truncated = delta.truncated,
	         cap = ((fd.kind or "ip") == "domain") and max_dom or D.MAX_FEED_IPS }
end

function M.feedset(id, interval)
	local f = load_feeds()
	local fd
	for _, x in ipairs(f.feeds) do
		if tostring(x.id) == tostring(id) then fd = x end
	end
	if not fd then return err("no such feed") end
	local iv = tonumber(interval)
	if not iv or iv < 0 then return err("invalid interval") end
	fd.interval = iv
	save_jmap(D.FEEDS_FILE, f)
	return ok({ id = fd.id, interval = iv })
end

M.feed_skip = feed_skip
M.parse_adblock_line = parse_adblock_line
M.parse_domain_list = parse_domain_list
M.merge_app_feed = merge_app_feed
M.geosite_categories = geosite_categories
M.is_routing_geosite = is_routing_geosite
M.merge_geosite = merge_geosite
M.load_feeds = load_feeds
M.fetch_feed = fetch_feed
M.merge_feed_domains = merge_feed_domains
M.refresh_due_feeds = refresh_due_feeds

return M
