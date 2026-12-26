-- zora/notify.lua — 通知通道与事件分发 (发送失败不抛错，不影响主流程)

local jsonc, fs, nixio, sys = require "luci.jsonc", require "nixio.fs", require "nixio", require "luci.sys"
local jsonm, util = require "zora.json", require "zora.util"

local M, D = {}, {} -- D = { notify_file, state_dir, events, shq }

function M.setup(deps) D = deps or {}; if D.state_dir then jsonm.setup(D.state_dir) end end
local function shq(v) return D.shq and D.shq(v) or util.shq(v) end
local function ok(t) t = util.ok(t); t.running = true; return t end
local err = util.err
local function default()
	return { seq = 0, channels = {}, events = { auto_block = true, new_device = true, expire = false,
		final_fallback = true, dep_down = true, dep_up = true, daily_report = true, sys_alert = true, qos_alert = true,
		autodirect_change = true, autodirect_patrol = false } }
end

local function is_private_v4(a, b)
	return a == 0 or a == 10 or a == 127 or a >= 224 or (a == 172 and b >= 16 and b <= 31)
		or (a == 192 and b == 168) or (a == 169 and b == 254) or (a == 100 and b >= 64 and b <= 127)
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
		local i = s:find("::", pos, true); if not i then break end
		dc = dc + 1; if dc > 1 then return nil end; dc_pos = i; pos = i + 2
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
	local lg, rg, groups = parse_part(s:sub(1, dc_pos - 1)), parse_part(s:sub(dc_pos + 2)), {}
	if not lg or not rg or (#lg + #rg) > 7 then return nil end
	for i = 1, #lg do groups[#groups + 1] = lg[i] end
	for _ = 1, 8 - #lg - #rg do groups[#groups + 1] = 0 end
	for i = 1, #rg do groups[#groups + 1] = rg[i] end
	return groups
end

local function check_private_v6(host)
	local g = parse_ipv6_groups(host); if not g then return false, "invalid IPv6 host" end
	local z1_4 = (g[1] == 0 and g[2] == 0 and g[3] == 0 and g[4] == 0)
	local z1_5 = z1_4 and g[5] == 0; local z1_6 = z1_5 and g[6] == 0
	if z1_6 and g[7] == 0 and (g[8] == 0 or g[8] == 1) then return false, "loopback or unspecified IPv6 rejected" end
	if (g[1] >= 0xfe80 and g[1] <= 0xfebf) or (g[1] >= 0xfc00 and g[1] <= 0xfdff) or g[1] >= 0xff00 then return false, "private, link-local or multicast IPv6 rejected" end
	local is_v4_embed = (z1_5 and g[6] == 0xffff) or z1_6 or (z1_4 and g[5] == 0xffff and g[6] == 0)
		or (g[1] == 0x0064 and g[2] == 0xff9b and g[3] == 0 and g[4] == 0 and g[5] == 0 and g[6] == 0)
	if is_v4_embed and is_private_v4(math.floor(g[7] / 256), g[7] % 256) then return false, "IPv4-mapped private or loopback IPv6 rejected" end
	return true
end

local function valid_notify_url(url)
	if type(url) ~= "string" or url == "" or #url > 1024 then return false, "invalid URL" end
	if url:find("[%s%c]") then return false, "URL contains whitespace or control characters" end
	if not url:match("^https?://") then return false, "only http:// or https:// URLs are allowed" end
	local host = url:match("^https?://([^/%?#]+)")
	if not host or host == "" then return false, "missing host" end
	host = host:gsub("^.*@", "")
	if host:sub(1, 1) == "[" then
		local v6, rest = host:match("^%[([^%]]+)%](.*)$")
		if not v6 or (rest ~= "" and not rest:match("^:%d+$")) then return false, "invalid IPv6 host" end
		if v6:find("%%", 1, true) then return false, "link-local IPv6 zone rejected" end
		return check_private_v6(v6:lower())
	end
	host = host:gsub(":%d+$", ""):lower()
	-- Only apply IPv6 checks to literals containing ':' so domains like fc2.com pass.
	if host:find(":", 1, true) then return check_private_v6(host) end
	local dhost = host:gsub("%.+$", "")
	if dhost == "" or dhost == "localhost" or dhost:match("%.localhost$") then return false, "loopback host rejected" end
	local all_num, labels = true, {}
	for lbl in (dhost .. "."):gmatch("([^%.]*)%.") do
		if lbl == "" then all_num = false; break end
		labels[#labels + 1] = lbl
		if not (lbl:match("^%d+$") or lbl:match("^0x[0-9a-f]+$")) then all_num = false end
	end
	if all_num and #labels > 0 then
		if #labels ~= 4 then return false, "numeric host form rejected" end
		local octs = {}
		for i = 1, 4 do
			local lbl = labels[i]; local n = tonumber(lbl)
			if lbl:match("^0x") or lbl:match("^0%d") or not n or n > 255 then return false, "numeric host form rejected" end
			octs[i] = n
		end
		if is_private_v4(octs[1], octs[2]) then return false, "loopback, private or link-local IP rejected" end
	end
	return true
end

local function mask_url(url, ch_type)
	if type(url) ~= "string" or url == "" then return url end
	local base, rest = url:match("^(https?://[^/%?#]+)(.*)$")
	if not base then return "***" end
	if not rest or rest == "" or rest == "/" then return url end
	if ch_type == "bark" then return base .. "/***" end
	local path, query = rest:match("^([^%?]*)%?(.*)$")
	path = path or rest
	if path ~= "" and path ~= "/" then
		local prefix, last = path:match("^(.*/)([^/]+)$")
		path = (prefix and last and last ~= "") and (prefix .. "***") or "/***"
	end
	return query and (base .. path .. "?***") or (base .. path)
end

M.mask_url, M.valid_url = mask_url, valid_notify_url

function M.load()
	local p = jsonm.load(D.notify_file or "/etc/zora/notify.json", default)
	p.seq = tonumber(p.seq) or 0
	if type(p.channels) ~= "table" then p.channels = {} end
	if type(p.events) ~= "table" then p.events = {} end
	for k, v in pairs(default().events) do if p.events[k] == nil then p.events[k] = v end end
	return p
end
function M.save(n) return jsonm.save(D.notify_file or "/etc/zora/notify.json", n) end

local function http_post(url, body)
	if not valid_notify_url(url) then return false end
	local tmp = "/tmp/zora-notify." .. tostring(nixio.getpid()) .. ".json"
	local f = io.open(tmp, "w"); if not f then return false end
	f:write(body); f:close()
	local rc = sys.call(string.format(
		"curl -s -m 10 --proto =http,https --proto-redir =http,https --max-filesize 1048576 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @%s %s",
		shq(tmp), shq(url)))
	fs.unlink(tmp)
	return rc == 0
end

function M.send(ch, event, title, body)
	if ch.enabled == false then return false end
	if ch.type == "telegram" then
		return http_post("https://api.telegram.org/bot" .. tostring(ch.token or "") .. "/sendMessage",
			jsonc.stringify({ chat_id = ch.chat or "", text = title .. "\n" .. body, disable_web_page_preview = true }))
	elseif ch.type == "bark" then
		return http_post(tostring(ch.url or ""), jsonc.stringify({ title = title, body = body, group = "OpenWrt",
			icon = ch.icon or "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/png/openwrt.png" }))
	elseif ch.type == "webhook" then
		return http_post(tostring(ch.url or ""), jsonc.stringify({ event = event, title = title, body = body, ts = os.time() }))
	end
	return false
end

local function channel_accepts(ch, event)
	local ev = ch.events
	if type(ev) ~= "table" then return true end
	local any, hit = false, false
	for k, v in pairs(ev) do
		any = true
		if type(k) == "number" then
			if tostring(v) == tostring(event) then hit = true end
		elseif k == event and (v == true or v == 1 or v == "1" or v == "true") then
			hit = true
		end
	end
	return (not any) or hit
end

function M.event(event, title, body)
	local n, sent = M.load(), 0
	if n.events[event] == false then return 0 end
	for _, ch in ipairs(n.channels) do
		if channel_accepts(ch, event) and M.send(ch, event, title, body) then sent = sent + 1 end
	end
	return sent
end

function M.get()
	local n, out = M.load(), {}
	for _, c in ipairs(n.channels) do
		local ev_out = nil
		if type(c.events) == "table" then
			ev_out = {}
			for _, v in ipairs(c.events) do ev_out[#ev_out + 1] = v end
			if #ev_out == 0 then ev_out = nil end
		end
		out[#out + 1] = { id = c.id, type = c.type, name = c.name, enabled = c.enabled ~= false,
			url = mask_url(c.url, c.type), token = c.token and "***" or "", chat = c.chat,
			has_token = (c.token ~= nil and c.token ~= ""), events = ev_out or {} }
	end
	return ok({ channels = out, events = n.events, event_names = D.events })
end

function M.add(type_, name, url, token, chat)
	type_ = tostring(type_ or "")
	if type_ ~= "telegram" and type_ ~= "bark" and type_ ~= "webhook" then return err("type must be telegram, bark or webhook") end
	if type_ == "telegram" then
		if tostring(token or "") == "" or tostring(chat or "") == "" then return err("telegram needs a bot token and chat id") end
	else
		url = tostring(url or ""); if url == "" then return err("a URL is required") end
		local ok_u, why_u = valid_notify_url(url); if not ok_u then return err(why_u) end
	end
	local n = M.load(); n.seq = (tonumber(n.seq) or 0) + 1
	n.channels[#n.channels + 1] = { id = n.seq, type = type_, name = (name ~= nil and name ~= "" and name) or type_,
		url = (url ~= nil and url ~= "" and url) or nil, token = (token ~= nil and token ~= "" and token) or nil,
		chat = (chat ~= nil and chat ~= "" and chat) or nil, enabled = true }
	if not M.save(n) then return err("cannot write settings") end
	return ok({ id = n.seq })
end

function M.del(id)
	local n = M.load()
	for i, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then table.remove(n.channels, i); M.save(n); return ok({}) end
	end
	return err("no such channel")
end

function M.toggle(id, enabled)
	local n = M.load()
	for _, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then
			c.enabled = (enabled == true or enabled == "1" or enabled == 1 or enabled == "true"); M.save(n); return ok({})
		end
	end
	return err("no such channel")
end

function M.setevents(events)
	local n = M.load()
	if type(events) == "string" then local t = {}; for v in events:gmatch("[%w_]+") do t[#t + 1] = v end; events = t end
	if type(events) == "table" then
		local set = {}
		if #events > 0 then
			for _, e in ipairs(events) do set[e] = true end
			for _, e in ipairs(D.events or {}) do n.events[e] = set[e] or false end
		else
			local is_map = false
			for k, v in pairs(events) do
				if type(k) == "string" then is_map = true; set[k] = (v == true or v == 1 or v == "1" or v == "true") end
			end
			for _, e in ipairs(D.events or {}) do
				if is_map then if set[e] ~= nil then n.events[e] = set[e] end else n.events[e] = false end
			end
		end
		M.save(n)
	end
	return ok({ events = n.events })
end

function M.setchannel(id, events)
	local n = M.load()
	local target = nil
	for _, c in ipairs(n.channels) do if tostring(c.id) == tostring(id) then target = c; break end end
	if not target then return err("no such channel") end
	if events == nil or events == "" or events == "all" then
		target.events = nil
	else
		local list = {}
		if type(events) == "string" then
			if events:sub(1, 1) == "[" then
				local ok_p, parsed = pcall(jsonc.parse, events)
				if not ok_p or type(parsed) ~= "table" then return err("invalid events filter") end
				events = parsed
			else
				for v in events:gmatch("[%w_]+") do list[#list + 1] = v end
			end
		end
		if type(events) == "table" then
			for k, v in pairs(events) do
				if type(k) == "number" then list[#list + 1] = tostring(v)
				elseif v == true or v == 1 or v == "1" or v == "true" then list[#list + 1] = tostring(k) end
			end
		elseif type(events) ~= "string" then
			return err("invalid events filter")
		end
		local allowed = {}
		for k in pairs(default().events) do allowed[k] = true end
		for _, e in ipairs(D.events or {}) do allowed[e] = true end
		local seen, clean = {}, {}
		for _, e in ipairs(list) do
			if not allowed[e] then return err("unknown event: " .. tostring(e)) end
			if not seen[e] then seen[e] = true; clean[#clean + 1] = e end
		end
		table.sort(clean)
		target.events = (#clean > 0) and clean or nil
	end
	if not M.save(n) then return err("cannot write settings") end
	return ok({ id = target.id, events = target.events or {} })
end

function M.test(id)
	local n = M.load()
	for _, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then
			local sent = M.send(c, "test", "OpenWrt test", "This is a test message from luci-app-zora.")
			return { success = sent, running = true, error = (not sent) and "send failed (check URL/token)" or nil }
		end
	end
	return err("no such channel")
end

return M
