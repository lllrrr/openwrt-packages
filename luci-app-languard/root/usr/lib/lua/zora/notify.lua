-- zora/notify.lua — 通知通道与事件分发
--
-- 一个坏掉的通道绝不能影响封禁本身,所以发送失败只记发送数,不抛错。

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local sys = require "luci.sys"
local jsonm = require "zora.json"

local M = {}

local D = {}          -- { notify_file, state_dir, events, shq }

function M.setup(deps)
	D = deps or {}
	if D.state_dir then jsonm.setup(D.state_dir) end
end

local function shq(v)
	if D.shq then return D.shq(v) end
	return jsonm.shq(v)
end

local function default()
	return { seq = 0, channels = {},
	         events = { auto_block = true, new_device = true, expire = false,
	                    final_fallback = true, dep_down = true, dep_up = true,
	                    daily_report = true, sys_alert = true, qos_alert = true } }
end

local function valid_notify_url(url)
	if type(url) ~= "string" or url == "" or #url > 1024 then
		return false, "invalid URL"
	end
	if url:find("[%s%c]") then
		return false, "URL contains whitespace or control characters"
	end
	if not url:match("^https?://") then
		return false, "only http:// or https:// URLs are allowed"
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
	if host == "::1" or host == "::" or host:match("^fe80:") or host:match("^f[cd]") then
		return false, "loopback or link-local IPv6 rejected"
	end
	local a, b = host:match("^(%d+)%.(%d+)%.")
	if a then
		a, b = tonumber(a), tonumber(b)
		if a == 127 or a == 0 or (a == 169 and b == 254) then
			return false, "loopback or link-local IP rejected"
		end
	end
	return true
end

local function mask_url(url, ch_type)
	if type(url) ~= "string" or url == "" then return url end
	local base, rest = url:match("^(https?://[^/%?#]+)(.*)$")
	if not base then return "***" end
	if not rest or rest == "" or rest == "/" then return url end
	if ch_type == "bark" then
		return base .. "/***"
	end
	local path, query = rest:match("^([^%?]*)%?(.*)$")
	if not path then path = rest end
	if path ~= "" and path ~= "/" then
		local prefix, last = path:match("^(.*/)([^/]+)$")
		if prefix and last and last ~= "" then
			path = prefix .. "***"
		else
			path = "/***"
		end
	end
	if query then
		return base .. path .. "?***"
	end
	return base .. path
end

M.mask_url = mask_url
M.valid_url = valid_notify_url

function M.load()
	local path = D.notify_file or "/etc/zora/notify.json"
	local p = jsonm.load(path, default)
	p.seq = tonumber(p.seq) or 0
	if type(p.channels) ~= "table" then p.channels = {} end
	if type(p.events) ~= "table" then p.events = {} end
	return p
end

function M.save(n)
	local path = D.notify_file or "/etc/zora/notify.json"
	return jsonm.save(path, n)
end

local function http_post(url, body)
	if not valid_notify_url(url) then return false end
	local tmp = "/tmp/zora-notify." .. tostring(nixio.getpid()) .. ".json"
	local f = io.open(tmp, "w")
	if not f then return false end
	f:write(body)
	f:close()
	local rc = sys.call(string.format(
		"curl -s -m 10 --proto =http,https --proto-redir =http,https --max-filesize 1048576 -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary @%s %s",
		shq(tmp), shq(url)))
	fs.unlink(tmp)
	return rc == 0
end

function M.send(ch, event, title, body)
	if ch.enabled == false then return false end
	if ch.type == "telegram" then
		local url = "https://api.telegram.org/bot" .. tostring(ch.token or "") .. "/sendMessage"
		return http_post(url, jsonc.stringify({
			chat_id = ch.chat or "", text = title .. "\n" .. body,
			disable_web_page_preview = true }))
	elseif ch.type == "bark" then
		return http_post(tostring(ch.url or ""), jsonc.stringify({
			title = title, body = body, group = "OpenWrt",
			icon = ch.icon or "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main/png/openwrt.png" }))
	elseif ch.type == "webhook" then
		return http_post(tostring(ch.url or ""), jsonc.stringify({
			event = event, title = title, body = body, ts = os.time() }))
	end
	return false
end

-- 发给每个启用的通道;永不抛错
function M.event(event, title, body)
	local n = M.load()
	if n.events[event] == false then return 0 end
	local sent = 0
	for _, ch in ipairs(n.channels) do
		if M.send(ch, event, title, body) then sent = sent + 1 end
	end
	return sent
end

function M.get()
	local n = M.load()
	local out = {}
	for _, c in ipairs(n.channels) do
		out[#out + 1] = {
			id = c.id, type = c.type, name = c.name, enabled = c.enabled ~= false,
			url = mask_url(c.url, c.type), token = c.token and "***" or "", chat = c.chat,
			has_token = (c.token ~= nil and c.token ~= ""),
		}
	end
	return { success = true, running = true, channels = out,
	         events = n.events, event_names = D.events }
end

local function ok(t)
	t = t or {}
	t.success = true
	t.running = true
	return t
end

local function err(m) return { success = false, error = m } end

function M.add(type_, name, url, token, chat)
	type_ = tostring(type_ or "")
	if type_ ~= "telegram" and type_ ~= "bark" and type_ ~= "webhook" then
		return err("type must be telegram, bark or webhook")
	end
	if type_ == "telegram" and (tostring(token or "") == "" or tostring(chat or "") == "") then
		return err("telegram needs a bot token and chat id")
	end
	if type_ ~= "telegram" then
		url = tostring(url or "")
		if url == "" then return err("a URL is required") end
		local ok_u, why_u = valid_notify_url(url)
		if not ok_u then return err(why_u) end
	end
	local n = M.load()
	n.seq = (tonumber(n.seq) or 0) + 1
	n.channels[#n.channels + 1] = {
		id = n.seq, type = type_, name = (name ~= nil and name ~= "" and name) or type_,
		url = (url ~= nil and url ~= "" and url) or nil,
		token = (token ~= nil and token ~= "" and token) or nil,
		chat = (chat ~= nil and chat ~= "" and chat) or nil, enabled = true,
	}
	if not M.save(n) then return err("cannot write settings") end
	return ok({ id = n.seq })
end

function M.del(id)
	local n = M.load()
	for i, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then
			table.remove(n.channels, i)
			M.save(n)
			return ok({})
		end
	end
	return err("no such channel")
end

function M.toggle(id, enabled)
	local n = M.load()
	for _, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then
			c.enabled = (enabled == true or enabled == "1" or enabled == 1 or enabled == "true")
			M.save(n)
			return ok({})
		end
	end
	return err("no such channel")
end

function M.setevents(events)
	local n = M.load()
	if type(events) == "string" then
		local t = {}
		for v in events:gmatch("[%w_]+") do t[#t + 1] = v end
		events = t
	end
	if type(events) == "table" then
		local set = {}
		if #events > 0 then
			for _, e in ipairs(events) do set[e] = true end
			for _, e in ipairs(D.events or {}) do n.events[e] = set[e] or false end
		else
			local is_map = false
			for k, v in pairs(events) do
				if type(k) == "string" then
					is_map = true
					set[k] = (v == true or v == 1 or v == "1" or v == "true")
				end
			end
			if is_map then
				for _, e in ipairs(D.events or {}) do
					if set[e] ~= nil then n.events[e] = set[e] end
				end
			else
				for _, e in ipairs(D.events or {}) do n.events[e] = false end
			end
		end
		M.save(n)
	end
	return ok({ events = n.events })
end

function M.test(id)
	local n = M.load()
	for _, c in ipairs(n.channels) do
		if tostring(c.id) == tostring(id) then
			local sent = M.send(c, "test", "OpenWrt test",
				"This is a test message from luci-app-zora.")
			local res = { success = sent, running = true }
			if not sent then res.error = "send failed (check URL/token)" end
			return res
		end
	end
	return err("no such channel")
end

return M
