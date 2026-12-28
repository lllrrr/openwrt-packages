-- zora/feeds.lua — 订阅源 (IP / 域名 / geosite 整源替换，不增量残留)

local fs, nixio, sys = require "nixio.fs", require "nixio", require "luci.sys"
local jsonm, netm, util = require "zora.json", require "zora.net", require "zora.util"

local M, D = {}, {}
local MAX_FEED_BYTES, FEED_ERR_BACKOFF_SEC = 33554432, 1800
local RESERVED_V4_BASES = { "0.0.0.0", "10.0.0.0", "100.64.0.0", "127.0.0.0", "169.254.0.0", "172.16.0.0", "192.168.0.0", "224.0.0.0", "240.0.0.0" }

function M.setup(deps) D = deps or {} end
local function now_ts() return D.now_fn and D.now_fn() or os.time() end
local function load_jmap(p, s) return D.load_json_map and D.load_json_map(p, s) or jsonm.load(p, s) end
local function save_jmap(p, v) return D.save_json_map and D.save_json_map(p, v) or jsonm.save(p, v) end
local function ok(t) t = util.ok(t); t.running = true; return t end
local err = util.err

local function entry_meta(v)
	if D.entry_meta then return D.entry_meta(v) end
	local tv = type(v)
	if tv == "table" then return v end
	if tv == "string" or tv == "number" then return { source = "feed", feed = tostring(v), since = 0, note = "" } end
	return {}
end

local function is_skip_ipv4_octets(a, b)
	return a == 0 or a == 10 or a == 127 or a >= 224
		or (a == 172 and b >= 16 and b <= 31) or (a == 192 and b == 168)
		or (a == 169 and b == 254) or (a == 100 and b >= 64 and b <= 127)
end

local function parse_ipv6_groups(raw)
	if type(raw) ~= "string" or raw == "" or not raw:find(":", 1, true) then return nil end
	local s = raw:lower():gsub("%%.*$", "")
	if s:find(":::", 1, true) or s:match("^:[^:]") or s:match("[^:]:$") then return nil end
	local pfx, a, b, c, d = s:match("^(.*:)(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if pfx then
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return nil end
		s = pfx .. string.format("%x:%x", a * 256 + b, c * 256 + d)
	end
	local dc, pos, dc_pos = 0, 1, nil
	while true do
		local i = s:find("::", pos, true)
		if not i then break end
		dc = dc + 1; if dc > 1 then return nil end
		dc_pos = i; pos = i + 2
	end
	local function parse_part(part)
		local arr = {}; if part == "" then return arr end
		for g in (part .. ":"):gmatch("([^:]*):") do
			if #g < 1 or #g > 4 or not g:match("^[0-9a-f]+$") then return nil end
			arr[#arr + 1] = tonumber(g, 16)
		end
		return arr
	end
	if dc == 0 then local g = parse_part(s); return (g and #g == 8) and g or nil end
	local lg, rg = parse_part(s:sub(1, dc_pos - 1)), parse_part(s:sub(dc_pos + 2))
	if not lg or not rg or (#lg + #rg) > 7 then return nil end
	local groups = {}
	for i = 1, #lg do groups[#groups + 1] = lg[i] end
	for _ = 1, 8 - #lg - #rg do groups[#groups + 1] = 0 end
	for i = 1, #rg do groups[#groups + 1] = rg[i] end
	return groups
end

local function feed_skip(ip)
	if type(ip) ~= "string" or ip == "" then return false end
	local base, plen_s = ip:match("^([^/]+)/(%d+)$")
	local addr, plen = base or ip, plen_s and tonumber(plen_s) or nil
	local a, b, c, d = addr:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if a then
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if not (a and b and c and d) or a > 255 or b > 255 or c > 255 or d > 255 then return true end
		if is_skip_ipv4_octets(a, b) then return true end
		-- Also reject any IPv4 CIDR broad enough to cover a reserved/private network (e.g. 0.0.0.0/0, 192.0.0.0/8)
		if plen ~= nil then
			if plen == 0 then return true end
			for i = 1, #RESERVED_V4_BASES do
				if netm.cidr_match(RESERVED_V4_BASES[i], ip) then return true end
			end
		end
		return false
	end
	if addr:find(":", 1, true) then
		if plen ~= nil and plen == 0 then return true end
		local g = parse_ipv6_groups(addr)
		if not g then return false end
		local z1_4 = (g[1] == 0 and g[2] == 0 and g[3] == 0 and g[4] == 0)
		local z1_5 = z1_4 and g[5] == 0
		local z1_6 = z1_5 and g[6] == 0
		if z1_6 and g[7] == 0 and (g[8] == 0 or g[8] == 1) then return true end
		if (g[1] >= 0xfe80 and g[1] <= 0xfebf) or (g[1] >= 0xfc00 and g[1] <= 0xfdff) or g[1] >= 0xff00 then return true end
		local is_v4_embed = (z1_5 and g[6] == 0xffff) or z1_6 or (z1_4 and g[5] == 0xffff and g[6] == 0)
			or (g[1] == 0x0064 and g[2] == 0xff9b and g[3] == 0 and g[4] == 0 and g[5] == 0 and g[6] == 0)
		if is_v4_embed and is_skip_ipv4_octets(math.floor(g[7] / 256), g[7] % 256) then return true end
	end
	return false
end

local function validate_feed_url(url)
	if type(url) ~= "string" or url == "" or #url > 2048 then return false, "invalid url" end
	if url:find("[%s%c]") then return false, "url contains whitespace or control characters" end
	if url:match("^file://") then
		if url:find("..", 1, true) then return false, "invalid upload path" end
		local path = url:match("^file://(/etc/zora/uploads/[A-Za-z0-9][A-Za-z0-9._-]*)$")
		if not path then return false, "local feed must reside in /etc/zora/uploads/" end
		return true, "local", path
	end
	if not url:match("^https?://") then return false, "url must start with http://, https:// or file:///etc/zora/uploads/" end
	local host = url:match("^https?://([^/%?#]+)")
	if not host or host == "" then return false, "missing host" end
	host = host:gsub("^.*@", "")
	if host:sub(1, 1) == "[" then
		local v6, rest = host:match("^%[([^%]]+)%](.*)$")
		if not v6 or (rest ~= "" and not rest:match("^:%d+$")) then return false, "invalid ipv6 host" end
		if v6:find("%%", 1, true) then return false, "loopback, private or link-local host rejected" end
		host = v6:lower(); if not parse_ipv6_groups(host) then return false, "invalid ipv6 host" end
	else host = host:gsub(":%d+$", ""):lower() end
	if host == "" or host == "localhost" or host:match("%.localhost$") then return false, "loopback host rejected" end
	if host:match("^0x") or host:match("^%d+$") then return false, "numeric host form rejected" end
	if host:match("^[0-9%.]+$") then
		local a, b, c, d = host:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
		if not a or a:match("^0%d") or b:match("^0%d") or c:match("^0%d") or d:match("^0%d") then return false, "numeric host form rejected" end
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if a > 255 or b > 255 or c > 255 or d > 255 then return false, "numeric host form rejected" end
	end
	if feed_skip(host) then return false, "loopback, private or link-local host rejected" end
	return true, "remote", url
end

local function fetch_raw(url, tmp, timeout_s)
	local ok_u, kind, target = validate_feed_url(url); if not ok_u then return nil, kind end
	if kind == "local" then
		local sz = fs.stat(target, "size")
		if not sz then return nil, "upload file not found" end
		if sz > MAX_FEED_BYTES then return nil, "feed exceeds 32MB limit" end
		local raw = D.read_all(target); if not raw then return nil, "cannot read upload file" end; return raw
	end
	local shq = D.shq or util.shq
	local rc = sys.call(string.format("curl -fsSL --proto =http,https --proto-redir =http,https --max-filesize %d -m %d -o %s %s",
		MAX_FEED_BYTES, timeout_s or 60, shq(tmp), shq(target)))
	local sz = fs.stat(tmp, "size")
	if rc ~= 0 then fs.unlink(tmp); return nil, "download failed (curl " .. tostring(rc) .. ")" end
	if not sz or sz > MAX_FEED_BYTES then fs.unlink(tmp); return nil, "feed exceeds 32MB limit" end
	local raw = D.read_all(tmp); fs.unlink(tmp)
	return raw or nil, (not raw) and "download failed" or nil
end

local function parse_domain_list(raw)
	local out, seen = {}, {}
	for line in raw:gmatch("[^\r\n]+") do
		line = util.trim(line:gsub("#.*$", "")):lower()
		if line ~= "" and not line:find("^include:") and not line:find("^regexp:") then
			line = util.trim(line:gsub("^full:", ""):gsub("^domain:", ""):gsub("%s*@!?[%w-]+", ""))
			if D.is_domain_token(line) and not seen[line] then seen[line] = true; out[#out + 1] = line end
		end
	end
	return out
end

local function merge_app_feed(fd, domains)
	if #domains == 0 then return nil, "no domains in list" end
	local d, sigs = D.load_apps(), {}
	for _, dom in ipairs(domains) do sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dom, dict = "" } end
	for _, a in ipairs(d.apps) do
		if a.name == fd.name then
			a.sigs = sigs; a.class = fd.cls or a.class; a.feed = tostring(fd.id)
			D.save_apps(d); return #sigs
		end
	end
	d.seq = d.seq + 1
	d.apps[#d.apps + 1] = { id = d.seq, name = fd.name, class = fd.cls or "other", sigs = sigs, feed = tostring(fd.id) }
	D.save_apps(d)
	return #sigs
end

local function geosite_categories(data)
	local out, i = {}, 1
	while i <= #data do
		local tag, wire, val, nxt = D.pb_field(data, i)
		if not tag then break end; i = nxt
		if tag == 1 and wire == 2 then
			local code, domains, j = nil, {}, 1
			while j <= #val do
				local t2, w2, v2, n2 = D.pb_field(val, j)
				if not t2 then break end; j = n2
				if t2 == 1 and w2 == 2 then code = v2
				elseif t2 == 2 and w2 == 2 then
					local dtype, dval, k = 0, nil, 1
					while k <= #v2 do
						local t3, w3, v3, n3 = D.pb_field(v2, k)
						if not t3 then break end; k = n3
						if t3 == 1 and w3 == 0 then dtype = v3 elseif t3 == 2 and w3 == 2 then dval = v3 end
					end
					-- 仅保留含点号的 root(2)/full(3) 域名，跳过 plain(0)/regex(1) 及裸词
					if dval and (dtype == 2 or dtype == 3) then
						local dv = dval:lower():gsub("^%.+", ""):gsub("%.+$", "")
						if dv:find(".", 1, true) then domains[#domains + 1] = dv end
					end
				end
			end
			if code and #domains > 0 then out[code] = domains end
		end
	end
	return out
end

local function is_routing_geosite(lc)
	return lc:match("^geolocation") ~= nil or lc:match("^category") ~= nil or lc:match("^tld") ~= nil
		or lc:match("%-tld$") ~= nil or lc:match("^greatfire") ~= nil
		or lc == "cn" or lc == "china-list" or lc == "direct" or lc == "proxy" or lc == "private"
		or lc == "gfw" or lc == "google-registry-tld" or lc == "connectivity-check" or lc == "win-spy"
end

local function sig_key(s)
	return (s.host or ""):lower() .. "|" .. (s.proto or "") .. "|" .. (s.dport or "") .. "|" .. (s.dict or "") .. "|" .. (s.ip or "")
end

local function append_manual_sigs(dst, src)
	dst.sigs = dst.sigs or {}
	local seen_sig = {}
	for i, s in ipairs(dst.sigs) do seen_sig[sig_key(s)] = i end
	for _, s in ipairs(src.sigs or {}) do
		if s.manual == true or (s.ip and s.ip ~= "") then
			local k = sig_key(s)
			local pos = seen_sig[k]
			if not pos then dst.sigs[#dst.sigs + 1] = s; seen_sig[k] = #dst.sigs
			elseif s.manual then dst.sigs[pos].manual = true end
		end
	end
end

local function merge_geosite(fd, cats)
	local d, fid, by_name, alias_to_app = D.load_apps(), tostring(fd.id), {}, {}
	for _, a in ipairs(d.apps) do if a.name then by_name[a.name:lower()] = a end end
	local okp, presets_mod = pcall(require, "zora.app_presets")
	if okp and type(presets_mod) == "table" then
		for _, p in ipairs(presets_mod.presets or {}) do
			local target = by_name[p.name:lower()]
			if target then
				alias_to_app[p.name:lower()] = target
				for _, al in ipairs(p.aliases or {}) do alias_to_app[al:lower()] = target end
			end
		end
	end
	local made, updated, skipped, seen_app = 0, 0, 0, {}
	for code, domains in pairs(cats) do
		local lc = code:lower()
		if is_routing_geosite(lc) then
			skipped = skipped + 1
		else
			local generic = (code == code:upper() and #domains > 50) or #domains > 300
			local ex = alias_to_app[lc] or by_name[lc]
			if ex then
				if ex.curated or not ex.feed then
					skipped = skipped + 1
				else
					local excl_set, sigs, seen_sig = {}, {}, {}
					for _, ek in ipairs(type(ex.excluded) == "table" and ex.excluded or {}) do
						if type(ek) == "string" then local nk = util.trim(ek):lower(); if nk ~= "" then excl_set[nk] = true end end
					end
					for _, dom in ipairs(domains) do
						local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
						local k = dv .. "|tcp|||"
						if dv:find(".", 1, true) and not excl_set[k] and not excl_set[dv] and not seen_sig[k] then
							sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }; seen_sig[k] = #sigs
						end
					end
					-- 保留用户在 feed 应用上手工添加的签名/IP，避免每日刷新覆盖
					for _, s in ipairs(ex.sigs or {}) do
						if s.manual == true or (s.ip and s.ip ~= "") then
							local k = sig_key(s); local pos = seen_sig[k]
							if not pos then sigs[#sigs + 1] = s; seen_sig[k] = #sigs
							elseif s.manual then sigs[pos].manual = true end
						end
					end
					if #sigs > 0 or next(excl_set) ~= nil then
						ex.sigs, ex.feed, ex.generic, seen_app[ex] = sigs, fid, generic, true; updated = updated + 1
					else skipped = skipped + 1 end
				end
			else
				local sigs, seen_sig = {}, {}
				for _, dom in ipairs(domains) do
					local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
					local k = dv .. "|tcp|||"
					if dv:find(".", 1, true) and not seen_sig[k] then
						sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }; seen_sig[k] = #sigs
					end
				end
				if #sigs > 0 then
					d.seq = d.seq + 1
					local app = { id = d.seq, name = code, class = fd.cls or "other", sigs = sigs, feed = fid, generic = generic }
					d.apps[#d.apps + 1] = app; by_name[lc] = app; seen_app[app] = true; made = made + 1
				else skipped = skipped + 1 end
			end
		end
	end
	local keep = {}
	for _, a in ipairs(d.apps) do
		local lc_name = (a.name or ""):lower()
		local aliased_target = alias_to_app[lc_name]
		local should_prune = tostring(a.feed or "") == fid and not a.curated
			and (not seen_app[a] or is_routing_geosite(lc_name) or (aliased_target ~= nil and aliased_target ~= a))
		if should_prune then
			if aliased_target and aliased_target ~= a then
				append_manual_sigs(aliased_target, a)
			else
				local man_sigs = {}
				for _, s in ipairs(a.sigs or {}) do
					if s.manual == true or (s.ip and s.ip ~= "") then man_sigs[#man_sigs + 1] = s end
				end
				if #man_sigs > 0 then a.sigs = man_sigs; a.feed = nil; keep[#keep + 1] = a end
			end
		else
			keep[#keep + 1] = a
		end
	end
	d.apps = keep; D.save_apps(d)
	return made, updated, skipped
end

local URLPACK_VALID_CLASSES = {
	social = true, video = true, shopping = true, music = true,
	work = true, ai = true, cloud = true, game = true, dev = true,
}

local function map_urlpack_class(cat_name)
	local s = util.trim(cat_name or ""):lower()
	if s == "" then return "other" end
	if URLPACK_VALID_CLASSES[s] then return s end
	if s:find("人工智能", 1, true) or s:find("大模型", 1, true) or s:find("aigc", 1, true)
		or s:find("智能助手", 1, true) or s:find("llm", 1, true)
		or s:match("^ai[%s%-%_%/]") or s:match("[%s%-%_%/]ai$") or s:match("[%s%-%_%/]ai[%s%-%_%/]") then
		return "ai"
	end
	if s:find("游戏", 1, true) or s:find("电竞", 1, true) or s:find("game", 1, true) or s:find("gaming", 1, true) or s:find("esport", 1, true) then
		return "game"
	end
	if s:find("视频", 1, true) or s:find("直播", 1, true) or s:find("影视", 1, true) or s:find("影音", 1, true)
		or s:find("动漫", 1, true) or s:find("短剧", 1, true) or s:find("video", 1, true) or s:find("stream", 1, true)
		or s:find("live", 1, true) or s:find("anime", 1, true) or s:find("movie", 1, true) or s:find("media", 1, true) then
		return "video"
	end
	if s:find("音乐", 1, true) or s:find("音频", 1, true) or s:find("播客", 1, true) or s:find("电台", 1, true)
		or s:find("听书", 1, true) or s:find("小说", 1, true) or s:find("阅读", 1, true)
		or s:find("music", 1, true) or s:find("audio", 1, true) or s:find("podcast", 1, true) or s:find("book", 1, true) then
		return "music"
	end
	if s:find("社交", 1, true) or s:find("通讯", 1, true) or s:find("聊天", 1, true) or s:find("社区", 1, true)
		or s:find("论坛", 1, true) or s:find("资讯", 1, true) or s:find("新闻", 1, true) or s:find("博客", 1, true)
		or s:find("social", 1, true) or s:find("chat", 1, true) or s:find("forum", 1, true)
		or s:find("community", 1, true) or s:find("messenger", 1, true) or s:find("news", 1, true) or s == "im" then
		return "social"
	end
	if s:find("购物", 1, true) or s:find("电商", 1, true) or s:find("生活", 1, true) or s:find("外卖", 1, true)
		or s:find("出行", 1, true) or s:find("地图", 1, true) or s:find("旅游", 1, true) or s:find("支付", 1, true)
		or s:find("金融", 1, true) or s:find("银行", 1, true) or s:find("快递", 1, true) or s:find("物流", 1, true)
		or s:find("房产", 1, true) or s:find("汽车", 1, true) or s:find("shop", 1, true) or s:find("commerce", 1, true)
		or s:find("pay", 1, true) or s:find("finance", 1, true) or s:find("bank", 1, true)
		or s:find("travel", 1, true) or s:find("map", 1, true) or s:find("food", 1, true) or s:find("life", 1, true) then
		return "shopping"
	end
	if s:find("办公", 1, true) or s:find("效率", 1, true) or s:find("协作", 1, true) or s:find("会议", 1, true)
		or s:find("文档", 1, true) or s:find("邮箱", 1, true) or s:find("邮件", 1, true) or s:find("企业", 1, true)
		or s:find("教育", 1, true) or s:find("学习", 1, true) or s:find("work", 1, true) or s:find("office", 1, true)
		or s:find("collab", 1, true) or s:find("meeting", 1, true) or s:find("mail", 1, true)
		or s:find("edu", 1, true) or s:find("productivity", 1, true) then
		return "work"
	end
	if s:find("云", 1, true) or s:find("网盘", 1, true) or s:find("下载", 1, true) or s:find("存储", 1, true)
		or s:find("cdn", 1, true) or s:find("nas", 1, true) or s:find("物联网", 1, true) or s:find("智能家居", 1, true)
		or s:find("cloud", 1, true) or s:find("storage", 1, true) or s:find("drive", 1, true)
		or s:find("disk", 1, true) or s:find("download", 1, true) or s:find("iot", 1, true) then
		return "cloud"
	end
	if s:find("开发", 1, true) or s:find("编程", 1, true) or s:find("代码", 1, true) or s:find("工具", 1, true)
		or s:find("系统", 1, true) or s:find("安全", 1, true) or s:find("网络", 1, true) or s:find("科技", 1, true)
		or s:find("技术", 1, true) or s:find("dev", 1, true) or s:find("code", 1, true) or s:find("git", 1, true)
		or s:find("tech", 1, true) or s:find("system", 1, true) or s:find("tool", 1, true) or s:find("security", 1, true) then
		return "dev"
	end
	return "other"
end

local function urlpack_valid_domain(dom)
	if type(dom) ~= "string" or dom == "" or #dom > 253 or not dom:find(".", 1, true) or dom:find("..", 1, true) then return false end
	if type(D.is_domain_token) == "function" then return D.is_domain_token(dom) == true end
	if not dom:match("^[a-z0-9][a-z0-9%.%-]*[a-z0-9]$") then return false end
	if dom:match("^%d+%.%d+%.%d+%.%d+$") then return false end
	local tld = dom:match("%.([^%.]+)$")
	return tld ~= nil and #tld >= 2 and tld:match("^[a-z0-9%-]+$") ~= nil
end

local function parse_urlpack(raw)
	local sec, cats, apps, seen_dom = "", {}, {}, {}
	if type(raw) ~= "string" or raw == "" then return apps end
	for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
		line = util.trim(line:gsub("\r$", ""))
		if line ~= "" and line:sub(1, 1) ~= "#" and line:sub(1, 1) ~= ";" then
			local hdr = line:match("^%[([^%]]+)%]$")
			if hdr then
				sec = util.trim(hdr):lower()
			elseif sec == "cats" then
				local cols = {}
				for part in (line .. "\t"):gmatch("([^\t]*)\t") do cols[#cols + 1] = part end
				local cid, cname = util.trim(cols[1] or ""), util.trim(cols[2] or "")
				if cid ~= "" and cname ~= "" then cats[cid] = map_urlpack_class(cname) end
			elseif sec == "urls" then
				local cols = {}
				for part in (line .. "\t"):gmatch("([^\t]*)\t") do cols[#cols + 1] = part end
				local dom = util.trim(cols[1] or ""):lower():gsub("^%*?%.+", ""):gsub("%.+$", "")
				local app = util.trim(cols[2] or "")
				local cid = util.trim(cols[3] or "")
				if app ~= "" and urlpack_valid_domain(dom) then
					local ent = apps[app]
					if not ent then
						local cls = (cid ~= "" and cats[cid]) or (cid ~= "" and map_urlpack_class(cid)) or "other"
						ent = { name = app, class = cls, domains = {} }
						apps[app] = ent
						seen_dom[app] = {}
					elseif ent.class == "other" and cid ~= "" then
						local c2 = cats[cid] or map_urlpack_class(cid)
						if c2 ~= "other" then ent.class = c2 end
					end
					if not seen_dom[app][dom] then
						seen_dom[app][dom] = true
						ent.domains[#ent.domains + 1] = dom
					end
				end
			end
		end
	end
	return apps
end

local function merge_urlpack(fd, parsed)
	local d, fid, by_name, alias_to_app = D.load_apps(), tostring(fd.id), {}, {}
	for _, a in ipairs(d.apps) do if a.name then by_name[a.name:lower()] = a end end
	local okp, presets_mod = pcall(require, "zora.app_presets")
	if okp and type(presets_mod) == "table" then
		for _, p in ipairs(presets_mod.presets or {}) do
			local target = by_name[p.name:lower()]
			if target then
				alias_to_app[p.name:lower()] = target
				for _, al in ipairs(p.aliases or {}) do alias_to_app[al:lower()] = target end
			end
		end
	end
	local app_names = {}
	for name in pairs(parsed or {}) do app_names[#app_names + 1] = name end
	table.sort(app_names)
	local made, updated, skipped, seen_app = 0, 0, 0, {}
	for _, app_name in ipairs(app_names) do
		local entry = parsed[app_name]
		local domains = (type(entry) == "table" and type(entry.domains) == "table") and entry.domains or {}
		local cls = (type(entry) == "table" and entry.class and entry.class ~= "other") and entry.class or (fd.cls or "other")
		local lc = app_name:lower()
		local generic = (#domains > 300)
		local ex = alias_to_app[lc] or by_name[lc]
		if ex then
			if ex.curated or not ex.feed then
				skipped = skipped + 1
			else
				local excl_set, sigs, seen_sig = {}, {}, {}
				for _, ek in ipairs(type(ex.excluded) == "table" and ex.excluded or {}) do
					if type(ek) == "string" then local nk = util.trim(ek):lower(); if nk ~= "" then excl_set[nk] = true end end
				end
				for _, dom in ipairs(domains) do
					local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
					local k = dv .. "|tcp|||"
					if urlpack_valid_domain(dv) and not excl_set[k] and not excl_set[dv] and not seen_sig[k] then
						sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }; seen_sig[k] = #sigs
					end
				end
				for _, s in ipairs(ex.sigs or {}) do
					if s.manual == true or (s.ip and s.ip ~= "") then
						local k = sig_key(s); local pos = seen_sig[k]
						if not pos then sigs[#sigs + 1] = s; seen_sig[k] = #sigs
						elseif s.manual then sigs[pos].manual = true end
					end
				end
				if #sigs > 0 or next(excl_set) ~= nil then
					ex.sigs, ex.feed, ex.generic, seen_app[ex] = sigs, fid, generic, true
					if cls ~= "other" then ex.class = cls end
					updated = updated + 1
				else skipped = skipped + 1 end
			end
		else
			local sigs, seen_sig = {}, {}
			for _, dom in ipairs(domains) do
				local dv = tostring(dom or ""):lower():gsub("^%.+", ""):gsub("%.+$", "")
				local k = dv .. "|tcp|||"
				if urlpack_valid_domain(dv) and not seen_sig[k] then
					sigs[#sigs + 1] = { proto = "tcp", dport = "", host = dv, dict = "" }; seen_sig[k] = #sigs
				end
			end
			if #sigs > 0 then
				d.seq = d.seq + 1
				local app = { id = d.seq, name = app_name, class = cls, sigs = sigs, feed = fid, generic = generic }
				d.apps[#d.apps + 1] = app; by_name[lc] = app; seen_app[app] = true; made = made + 1
			else skipped = skipped + 1 end
		end
	end
	local keep = {}
	for _, a in ipairs(d.apps) do
		local lc_name = (a.name or ""):lower()
		local aliased_target = alias_to_app[lc_name]
		local should_prune = tostring(a.feed or "") == fid and not a.curated
			and (not seen_app[a] or (aliased_target ~= nil and aliased_target ~= a))
		if should_prune then
			if aliased_target and aliased_target ~= a then
				append_manual_sigs(aliased_target, a)
			else
				local man_sigs = {}
				for _, s in ipairs(a.sigs or {}) do
					if s.manual == true or (s.ip and s.ip ~= "") then man_sigs[#man_sigs + 1] = s end
				end
				if #man_sigs > 0 then a.sigs = man_sigs; a.feed = nil; keep[#keep + 1] = a end
			end
		else
			keep[#keep + 1] = a
		end
	end
	d.apps = keep; D.save_apps(d)
	return made, updated, skipped
end

local function load_feeds()
	local f = load_jmap(D.FEEDS_FILE, function() return { seq = 0, feeds = {} } end)
	f.seq = tonumber(f.seq) or 0
	if type(f.feeds) ~= "table" then f.feeds = {} end
	for _, fd in ipairs(f.feeds) do if fd.interval == nil then fd.interval = 86400 end end
	return f
end

M.ADGUARD_PRESETS = {
	{ id = "anti-ad", group = "adblock", name = "Anti-AD (CN)", kind = "domain", interval = 86400,
		url = "https://raw.githubusercontent.com/privacy-protection-tools/anti-AD/master/anti-ad-domains.txt",
		desc_zh = "中文高命中广告与追踪过滤，兼顾国内 App 体验", desc_en = "Popular China-focused ad & tracker filter list" },
	{ id = "adguard-dns", group = "adblock", name = "AdGuard DNS Filter", kind = "domain", interval = 86400,
		url = "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
		desc_zh = "AdGuard 官方 DNS 综合规则（支持 ||domain^ 与 @@ 放行）", desc_en = "Official AdGuard DNS filter (||domain^ & @@ allow rules)" },
	{ id = "hagezi-light", group = "adblock", name = "HaGeZi Multi Light", kind = "domain", interval = 86400,
		url = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/light.txt",
		desc_zh = "轻量级低误杀规则，适合低内存路由器", desc_en = "Lightweight low-false-positive list for small routers" },
}

M.APPID_PRESETS = {
	{ id = "zora-urlpack-cn", group = "appid", kind = "urlpack", name = "v2fly 中文应用扩展库",
		desc_zh = "829 个中文应用名 + 16,700+ 域名（MIT · 489 KB · 随时可删）",
		desc_en = "829 Chinese app names + 16.7k domains (MIT · 489 KB · deletable)",
		url = "https://raw.githubusercontent.com/appdpi/appdpi/main/rules/appdpi.urlpack", interval = 604800 },
	{ id = "loyalsoldier-geosite", group = "appid", kind = "geosite", name = "Loyalsoldier GeoSite",
		desc_zh = "主流社区 V2Ray geosite.dat 扩展识别库（随时可删）",
		desc_en = "Popular community V2Ray geosite.dat AppID pack (deletable)",
		url = "https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat", interval = 604800 },
	{ id = "v2fly-dlc", group = "appid", kind = "geosite", name = "v2fly 官方 GeoSite (dlc.dat)",
		desc_zh = "v2fly/domain-list-community 官方上游构建（MIT · 随时可删）",
		desc_en = "Official v2fly/domain-list-community upstream build (MIT · deletable)",
		url = "https://github.com/v2fly/domain-list-community/releases/latest/download/dlc.dat", interval = 604800 },
}

function M.presets()
	local combined = {}
	for _, p in ipairs(M.ADGUARD_PRESETS) do combined[#combined + 1] = p end
	for _, p in ipairs(M.APPID_PRESETS) do combined[#combined + 1] = p end
	return ok({ presets = combined })
end
M.feedpresets = M.presets

-- Parse a single line of AdBlock/AdGuard DNS, Hosts, or plain domain syntax.
local function parse_adblock_line(line)
	if type(line) ~= "string" then return "comment", nil end
	local s = util.trim(line)
	if s == "" then return "comment", nil end
	local c1 = s:sub(1, 1)
	if c1 == "!" or c1 == "#" or c1 == "[" or s:sub(1, 2) == "//" then return "comment", nil end
	-- Strip inline hosts comments BEFORE cosmetic detection so "0.0.0.0 a.com ## note" works
	local h_cand = s:gsub("%s+#.*$", ""):gsub("%s+//.*$", "")
	local h_dom_pre = h_cand:match("^[0127:%.]+%s+([%w%.%-]+)$")
	if h_dom_pre then
		h_dom_pre = h_dom_pre:lower():gsub("%.$", "")
		return D.is_domain_token(h_dom_pre) and "block" or "skip", D.is_domain_token(h_dom_pre) and h_dom_pre or nil
	end
	if s:find("##", 1, true) or s:find("#@#", 1, true) or s:find("#?#", 1, true) or s:find("#$#", 1, true) or c1 == "/" then
		return "skip", nil
	end
	local is_allow = false
	if s:sub(1, 2) == "@@" then is_allow = true; s = s:sub(3) end
	if s:sub(1, 2) == "||" then
		local body = s:sub(3)
		local dollar = body:find("$", 1, true)
		if dollar then
			local mods = body:sub(dollar + 1):lower()
			if mods ~= "" and mods ~= "important" and mods ~= "all" and mods ~= "document" then return "skip", nil end
			body = body:sub(1, dollar - 1)
		end
		body = body:gsub("%^.*$", ""):lower():gsub("^%*?%.?", ""):gsub("%.$", "")
		if body:find("[/*?]", 1) then return "skip", nil end
		if D.is_domain_token(body) then return is_allow and "allow" or "block", body end
		return "skip", nil
	end
	if is_allow then return "skip", nil end
	local dtok = h_cand:lower():gsub("^%*?%.?", ""):gsub("%.$", "")
	if D.is_domain_token(dtok) then return "block", dtok end
	return "skip", nil
end

local function is_trusted_entry(norm, tmap)
	if D.is_trusted_proxy and D.is_trusted_proxy(norm) then return true end
	if type(tmap) == "table" then
		if tmap[norm] == true or tmap[norm] == "true" then return true end
		if norm:find("/", 1, true) then
			for tp, v in pairs(tmap) do
				if (v == true or v == "true") and netm.cidr_match(tp, norm) then return true end
			end
		end
	end
	return false
end

local function fetch_feed(fd, ips, now)
	local raw, why = fetch_raw(fd.url, "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".txt", 60)
	if not raw then return nil, why end
	if raw == "" then return nil, "download failed" end

	local is_dom_kind, max_dom = ((fd.kind or "ip") == "domain"), D.MAX_DOMAINS or 20000
	local tmap = (type(D.load_trusted_proxies) == "function" and D.load_trusted_proxies())
		or (type(D.trusted_proxies) == "table" and D.trusted_proxies) or nil
	local wanted, dn, dn_allow, overflow_seen = {}, {}, {}, {}
	local n, dn_n, dn_allow_n, skipped, raw_total = 0, 0, 0, 0, 0
	local truncated, dom_truncated = false, false

	local function push_dom(dom)
		if dn[dom] or overflow_seen[dom] then return end
		raw_total = raw_total + 1
		if dn_n < max_dom then dn[dom] = true; dn_n = dn_n + 1
		else overflow_seen[dom] = true; dom_truncated = true end
	end

	for line in raw:gmatch("[^\r\n]+") do
		if is_dom_kind then
			local kind, dom = parse_adblock_line(line)
			if kind == "block" and dom then push_dom(dom)
			elseif kind == "allow" and dom and not dn_allow[dom] then
				if dn_allow_n < 2000 then dn_allow[dom] = true; dn_allow_n = dn_allow_n + 1
				else skipped = skipped + 1; dom_truncated = true end
			elseif kind == "skip" then skipped = skipped + 1 end
		else
			line = line:gsub("#.*$", ""):gsub("//.*$", "")
			for tok in line:gmatch("[^%s,;\t]+") do
				local norm = D.normalize_ip(tok)
				if norm and not feed_skip(norm) and not is_trusted_entry(norm, tmap) and not wanted[norm] then
					if n >= D.MAX_FEED_IPS then truncated = true; break end
					wanted[norm] = true; n = n + 1
				elseif (fd.kind or "ip") ~= "ip" and not norm then
					local dtok = tok:lower():gsub("^%*?%.?", ""):gsub("%.$", "")
					if D.is_domain_token(dtok) then push_dom(dtok) end
				end
			end
			if truncated then break end
		end
	end
	if n == 0 and dn_n == 0 and dn_allow_n == 0 then return nil, "nothing usable in feed" end

	local fid, prev = tostring(fd.id), 0
	for _, meta in pairs(ips) do if tostring(meta.feed or "") == fid then prev = prev + 1 end end
	if not is_dom_kind and prev > 100 and n < prev / 2 then
		return nil, string.format("feed shrank from %d to %d, keeping the old list", prev, n)
	end
	if is_dom_kind or dn_n > 0 then
		local prev_dom = 0
		local dmeta = D.load_domains_meta and D.load_domains_meta() or nil
		if type(dmeta) == "table" and type(dmeta.feed_counts) == "table" then
			prev_dom = tonumber(dmeta.feed_counts[fid] or dmeta.feed_counts[fd.id]) or 0
		elseif D.load_domains then
			local doms = D.load_domains()
			for _, raw_meta in pairs((doms or {}).names or {}) do
				if tostring(entry_meta(raw_meta).feed or "") == fid then prev_dom = prev_dom + 1 end
			end
		end
		if prev_dom > 100 and dn_n < prev_dom / 2 then
			return nil, string.format("domain feed shrank from %d to %d, keeping the old list", prev_dom, dn_n)
		end
	end

	local added, removed = {}, {}
	for ip, meta in pairs(ips) do
		if tostring(meta.feed or "") == fid and not wanted[ip] then ips[ip] = nil; removed[#removed + 1] = ip end
	end
	for ip in pairs(wanted) do
		if ips[ip] == nil then
			ips[ip] = { since = now, note = "feed: " .. fd.name, source = "feed", feed = fid }
			added[#added + 1] = ip
		end
	end

	fd.last = now; fd.last_count = is_dom_kind and dn_n or #added; fd.last_total = is_dom_kind and raw_total or n
	fd.last_skipped = is_dom_kind and skipped or 0; fd.last_allow = is_dom_kind and dn_allow_n or 0
	fd.last_truncated = truncated or dom_truncated; fd.last_error = nil; fd.last_err_ts = nil
	return { added = added, removed = removed, total = fd.last_total, truncated = truncated or dom_truncated,
		skipped = skipped, domains = dn, domain_allow = dn_allow }
end

local function with_dom_lock(fn)
	if D.with_domain_lock then
		local r1, r2 = D.with_domain_lock(fn)
		if type(r1) == "table" and r1.success == false then return nil, r1.error or "busy, retry" end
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

local function sorted_keys(tbl)
	local ks = {}; for k in pairs(tbl or {}) do ks[#ks + 1] = k end; table.sort(ks); return ks
end

-- Keep allowlisted feed entries shadowed in d.names so allow_del restores blocking immediately.
local function merge_feed_domains(fd, wanted, now, feed_allow)
	local id = tostring(fd.id)
	if next(wanted or {}) == nil and next(feed_allow or {}) == nil and D.load_domains_meta then
		local dmeta = D.load_domains_meta()
		if type(dmeta) == "table" and type(dmeta.feed_counts) == "table"
			and (tonumber(dmeta.feed_counts[id] or dmeta.feed_counts[fd.id]) or 0) == 0
			and (tonumber(dmeta.allow_count) or 0) == 0 then
			return 0, nil, nil
		end
	end
	local res, d_or_err = with_dom_lock(function()
		local d = D.load_domains()
		d.names = type(d.names) == "table" and d.names or {}; d.allow = type(d.allow) == "table" and d.allow or {}
		local changed, compacted, dom_cnt, max_dom = 0, false, 0, D.MAX_DOMAINS or 20000
		for name, raw_meta in pairs(d.names) do
			if tostring(entry_meta(raw_meta).feed or "") == id and not (wanted and wanted[name]) then
				d.names[name] = nil; changed = changed + 1
			else dom_cnt = dom_cnt + 1 end
		end
		for _, name in ipairs(sorted_keys(wanted)) do
			if d.names[name] == nil then
				if dom_cnt >= max_dom then break end
				d.names[name] = id; dom_cnt = dom_cnt + 1; changed = changed + 1
			elseif type(d.names[name]) == "table" and tostring(d.names[name].feed or "") == id then
				d.names[name] = id; compacted = true
			end
		end
		for name, meta in pairs(d.allow) do
			if type(meta) == "table" and tostring(meta.feed or "") == id and (not feed_allow or not feed_allow[name]) then
				d.allow[name] = nil; changed = changed + 1
			end
		end
		for _, name in ipairs(sorted_keys(feed_allow)) do
			if d.allow[name] == nil then d.allow[name] = { since = now, feed = id, note = "feed: " .. fd.name }; changed = changed + 1 end
		end
		if changed > 0 or compacted then D.save_domains(d) end
		if changed > 0 then return changed, d end
		d = nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
		return 0, nil
	end)
	if res == nil then return 0, d_or_err, nil end
	return res, nil, d_or_err
end

local function apply_ip_or_dom_feed(f, fd, now, stamp_last_on_err)
	local lk = D.lock_acquire(D.IPSTATE_FILE, 10)
	if not lk then return nil, "busy, retry" end
	local ips = D.load_ipstate()
	local delta, why = fetch_feed(fd, ips, now)
	if not delta then
		fd.last_error = why; fd.last_err_ts = now; if stamp_last_on_err then fd.last = now end
		save_jmap(D.FEEDS_FILE, f); D.lock_release(lk); return nil, why, true
	end
	local dch, derr, d_doc = merge_feed_domains(fd, delta.domains, now, delta.domain_allow)
	if derr then
		d_doc = nil
		fd.last_error = derr; fd.last_err_ts = now
		save_jmap(D.FEEDS_FILE, f); D.lock_release(lk); return nil, derr, false
	end
	save_jmap(D.FEEDS_FILE, f); D.save_ipstate(ips); D.lock_release(lk)
	D.render_rules(D.load_state()); D.apply_ip_delta(delta)
	if dch > 0 then
		D.apply_domains(d_doc)
		d_doc = nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	else
		d_doc = nil
	end
	return delta, dch
end

local function find_due_feed(f, now)
	for _, fd in ipairs((type(f) == "table" and type(f.feeds) == "table") and f.feeds or {}) do
		local iv, err_ts = tonumber(fd.interval) or 0, tonumber(fd.last_err_ts) or 0
		local in_backoff = (err_ts > 0 and (now - err_ts) >= 0 and (now - err_ts) < FEED_ERR_BACKOFF_SEC)
		if fd.enabled ~= false and iv > 0 and not in_backoff and (now - (tonumber(fd.last) or 0)) >= iv then return fd end
	end
	return nil
end

local function has_due_feeds(now)
	now = tonumber(now) or now_ts()
	return find_due_feed(load_feeds(), now) ~= nil
end

local function refresh_due_feeds(now)
	now = tonumber(now) or now_ts()
	local f = load_feeds()
	local due = find_due_feed(f, now)
	if not due then return nil end
	if (due.kind or "ip") == "app" or (due.kind or "ip") == "geosite" or (due.kind or "ip") == "urlpack" then
		local r = ((D.methods and D.methods.feedrefresh) or M.feedrefresh)(due.id, now)
		return { id = due.id, name = due.name, app = true, ok = r and r.success or false }
	end
	local delta, dch_or_err, fetch_failed = apply_ip_or_dom_feed(f, due, now, true)
	if not delta then
		if fetch_failed and D.notify_event then D.notify_event("feed_fail", "Feed failed: " .. due.name, tostring(dch_or_err)) end
		return { id = due.id, name = due.name, error = dch_or_err == "busy, retry" and "busy" or dch_or_err }
	end
	return { id = due.id, name = due.name, added = #delta.added, removed = #delta.removed, domains = dch_or_err, truncated = delta.truncated }
end

function M.feedlist()
	local f, ips = load_feeds(), D.load_ipstate and D.load_ipstate() or {}
	local counts, dom_counts, app_counts, out = {}, {}, {}, {}
	local function bump(tbl, id) id = tostring(id or ""); if id ~= "" then tbl[id] = (tbl[id] or 0) + 1 end end
	for _, meta in pairs(ips) do bump(counts, meta.feed) end
	local dmeta = D.load_domains_meta and D.load_domains_meta() or nil
	if type(dmeta) == "table" and type(dmeta.feed_counts) == "table" then
		for fid, cnt in pairs(dmeta.feed_counts) do
			local sid = tostring(fid or "")
			if sid ~= "" then dom_counts[sid] = tonumber(cnt) or 0 end
		end
	elseif D.load_domains then
		for _, rm in pairs((D.load_domains() or {}).names or {}) do bump(dom_counts, entry_meta(rm).feed) end
	end
	if D.load_apps_summary then
		local sum = D.load_apps_summary()
		local rows = (type(sum) == "table" and type(sum.apps) == "table") and sum.apps or sum
		for _, a in ipairs(type(rows) == "table" and rows or {}) do bump(app_counts, a.feed) end
	elseif D.load_apps then
		for _, a in ipairs((D.load_apps() or {}).apps or {}) do bump(app_counts, a.feed) end
	end
	for _, fd in ipairs(f.feeds) do
		local fid, kind = tostring(fd.id), fd.kind or "ip"
		local imp = kind == "domain" and (dom_counts[fid] or 0)
			or ((kind == "geosite" or kind == "app" or kind == "urlpack") and (app_counts[fid] or tonumber(fd.last_count) or 0) or (counts[fid] or 0))
		out[#out + 1] = { id = fd.id, name = fd.name, url = fd.url, enabled = fd.enabled ~= false, imported = imp,
			last = fd.last, last_count = fd.last_count, interval = tonumber(fd.interval) or 0, kind = kind, cls = fd.cls,
			last_error = fd.last_error, skipped = tonumber(fd.last_skipped) or 0, allow_count = tonumber(fd.last_allow) or 0,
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
	if interval ~= nil and interval ~= "" and (not iv or iv < 0) then return err("invalid interval") end
	if iv == nil then iv = 86400 end
	local f = load_feeds(); f.seq = (tonumber(f.seq) or 0) + 1
	kind = tostring(kind or "ip")
	if kind ~= "ip" and kind ~= "domain" and kind ~= "app" and kind ~= "geosite" and kind ~= "urlpack" then kind = "ip" end
	f.feeds[#f.feeds + 1] = { id = f.seq, name = (name ~= nil and name ~= "" and name) or url, url = url,
		enabled = true, interval = iv, kind = kind, cls = (cls ~= nil and cls ~= "" and cls) or nil }
	save_jmap(D.FEEDS_FILE, f)
	return ok({ id = f.seq })
end

function M.feeddel(id)
	local f, keep, removed, gone = load_feeds(), {}, false, nil
	local sid = tostring(id)
	for _, fd in ipairs(f.feeds) do
		if tostring(fd.id) == sid then removed = true; gone = fd else keep[#keep + 1] = fd end
	end
	if not removed then return err("no such feed") end
	local lk = D.lock_acquire(D.IPSTATE_FILE, 10)
	if not lk then return err("busy, retry") end
	-- Acquire domain lock and prune domains BEFORE removing the feed record so busy never orphans rules.
	local dchanged, ddoc_or_err = with_dom_lock(function()
		local doms, ch = D.load_domains(), 0
		for name, rm in pairs(doms.names or {}) do
			if tostring(entry_meta(rm).feed or "") == sid then doms.names[name] = nil; ch = ch + 1 end
		end
		for name, meta in pairs(doms.allow or {}) do
			if type(meta) == "table" and tostring(meta.feed or "") == sid then doms.allow[name] = nil; ch = ch + 1 end
		end
		if ch > 0 then D.save_domains(doms) end
		if ch > 0 then return ch, doms end
		doms = nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
		return 0, nil
	end)
	if dchanged == nil then D.lock_release(lk); return err(ddoc_or_err or "busy, retry") end
	f.feeds = keep
	if gone and gone.url then
		local path = gone.url:match("^file://(/etc/zora/uploads/[A-Za-z0-9][A-Za-z0-9._-]*)$")
		if path and not path:find("..", 1, true) then fs.unlink(path) end
	end
	save_jmap(D.FEEDS_FILE, f)
	local ips = D.load_ipstate()
	for ip, meta in pairs(ips) do if tostring(meta.feed or "") == sid then ips[ip] = nil end end
	D.save_ipstate(ips); D.lock_release(lk)
	if (tonumber(dchanged) or 0) > 0 then
		D.apply_domains(ddoc_or_err)
		ddoc_or_err = nil
		if rawget(_G, "ZORA_DAEMON") then collectgarbage("collect") end
	else
		ddoc_or_err = nil
	end
	local apps, akeep, ach = D.load_apps(), {}, false
	for _, a in ipairs(apps.apps or {}) do
		if tostring(a.feed or "") == sid then ach = true else akeep[#akeep + 1] = a end
	end
	if ach then apps.apps = akeep; D.save_apps(apps) end
	D.render_rules(D.load_state()); D.reload_firewall()
	return ok({})
end

function M.feedrefresh(id, now_override)
	local now, f, fd = tonumber(now_override) or now_ts(), load_feeds(), nil
	for _, x in ipairs(f.feeds) do if tostring(x.id) == tostring(id) then fd = x end end
	if not fd then return err("no such feed") end
	local function fail(msg) fd.last_error = msg; fd.last_err_ts = now; save_jmap(D.FEEDS_FILE, f); return err(msg) end

	if (fd.kind or "ip") == "geosite" then
		local raw, why = fetch_raw(fd.url, "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".dat", 120)
		if not raw or #raw < 32 then return fail(why or "download failed") end
		local cats, n = geosite_categories(raw), 0
		for _ in pairs(cats) do n = n + 1 end
		if n == 0 then return fail("no categories in file") end
		local made, updated, skipped = merge_geosite(fd, cats)
		fd.last, fd.last_count, fd.last_error, fd.last_err_ts = now, made + updated, nil, nil
		save_jmap(D.FEEDS_FILE, f)
		return ok({ added = made, merged = updated, skipped = skipped, total = made + updated })
	end

	if (fd.kind or "ip") == "urlpack" then
		local raw, why = fetch_raw(fd.url, "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".urlpack", 90)
		if not raw or #raw < 16 then return fail(why or "download failed") end
		local parsed, n = parse_urlpack(raw), 0
		for _ in pairs(parsed) do n = n + 1 end
		if n == 0 then return fail("no apps in urlpack") end
		local made, updated, skipped = merge_urlpack(fd, parsed)
		fd.last, fd.last_count, fd.last_error, fd.last_err_ts = now, made + updated, nil, nil
		save_jmap(D.FEEDS_FILE, f)
		return ok({ added = made, merged = updated, skipped = skipped, total = made + updated })
	end

	if (fd.kind or "ip") == "app" then
		local raw, why = fetch_raw(fd.url, "/tmp/zora-feed." .. tostring(nixio.getpid()) .. ".txt", 60)
		if not raw or raw == "" then return fail(why or "download failed") end
		local n, mwhy = merge_app_feed(fd, parse_domain_list(raw))
		if not n then return fail(mwhy or "no domains in list") end
		fd.last, fd.last_count, fd.last_error, fd.last_err_ts = now, n, nil, nil
		save_jmap(D.FEEDS_FILE, f)
		return ok({ added = n, merged = n, total = n })
	end

	local delta, dch_or_err = apply_ip_or_dom_feed(f, fd, now, false)
	if not delta then return err(dch_or_err) end
	return ok({ added = #delta.added, removed = #delta.removed, total = delta.total, domains = dch_or_err,
		skipped = delta.skipped or 0, truncated = delta.truncated,
		cap = ((fd.kind or "ip") == "domain") and (D.MAX_DOMAINS or 20000) or D.MAX_FEED_IPS })
end

function M.feedset(id, interval)
	local f, fd = load_feeds(), nil
	for _, x in ipairs(f.feeds) do if tostring(x.id) == tostring(id) then fd = x end end
	if not fd then return err("no such feed") end
	local iv = tonumber(interval)
	if not iv or iv < 0 then return err("invalid interval") end
	fd.interval = iv; save_jmap(D.FEEDS_FILE, f)
	return ok({ id = fd.id, interval = iv })
end

M.feed_skip, M.validate_feed_url, M.parse_adblock_line = feed_skip, validate_feed_url, parse_adblock_line
M.parse_domain_list, M.merge_app_feed, M.geosite_categories = parse_domain_list, merge_app_feed, geosite_categories
M.is_routing_geosite, M.merge_geosite, M.load_feeds = is_routing_geosite, merge_geosite, load_feeds
M.map_urlpack_class, M.parse_urlpack, M.merge_urlpack = map_urlpack_class, parse_urlpack, merge_urlpack
M.fetch_feed, M.merge_feed_domains, M.refresh_due_feeds, M.has_due_feeds = fetch_feed, merge_feed_domains, refresh_due_feeds, has_due_feeds

return M
