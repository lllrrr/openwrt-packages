-- zora/system.lua — 备份与恢复
--
-- 这是唯一知道"哪些文件值得带走"的地方。清单由调用方注入,
-- 模块自己不认识任何具体状态文件。

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local netm = require "zora.net"
local domm = require "zora.domains"
local ntfm = require "zora.notify"

local M = {}

local cfg = {}          -- { files = {...}, state_dir, notify_file, deps = {...} }

local VALID_DSCP = {
	cs5 = true, ef = true, cs4 = true, af41 = true,
	cs0 = true, af11 = true, cs2 = true, cs1 = true,
}

function M.setup(opts)
	cfg = opts or {}
end

local function err(msg) return { success = false, error = msg } end
local function ok(t)
	t = t or {}
	t.success = true
	t.running = true
	return t
end

local function mask_notify_payload(ntf)
	if type(ntf) ~= "table" or type(ntf.channels) ~= "table" then return end
	for _, c in ipairs(ntf.channels) do
		if type(c) == "table" then
			if c.token and c.token ~= "" then c.token = "***" end
			if c.url and c.url ~= "" then c.url = ntfm.mask_url(c.url, c.type) end
		end
	end
end

function M.exportconfig()
	local d = cfg.deps
	local out = { success = true, running = true, version = 1, data = {} }
	for key, path in pairs(cfg.files or {}) do
		local raw = d.read_all(path)
		if raw then
			local p = jsonc.parse(raw)
			if type(p) == "table" then out.data[key] = p end
		end
	end
	mask_notify_payload(out.data.notify)
	return out
end

function M.exportfile()
	return err("exportfile is disabled for security; use exportconfig over authenticated ubus")
end

local function validate_import_data(data, d)
	local norm_mac = d.normalize_mac or netm.normalize_mac
	local norm_ip = d.normalize_ip or netm.normalize_ip
	local is_dom = d.is_domain_token or domm.is_token

	if type(data.blocked) == "table" then
		local clean = {}
		for mac, meta in pairs(data.blocked) do
			local nm = norm_mac(mac)
			if not nm or type(meta) ~= "table" then
				return false, "invalid entry in blocked"
			end
			clean[nm] = meta
		end
		data.blocked = clean
	elseif data.blocked ~= nil then
		return false, "invalid blocked table"
	end

	if type(data.blocked_ips) == "table" then
		local clean = {}
		for ip, meta in pairs(data.blocked_ips) do
			local ni = norm_ip(ip)
			if not ni or type(meta) ~= "table" then
				return false, "invalid entry in blocked_ips"
			end
			clean[ni] = meta
		end
		data.blocked_ips = clean
	elseif data.blocked_ips ~= nil then
		return false, "invalid blocked_ips table"
	end

	if type(data.ports) == "table" then
		if data.ports.rules ~= nil and type(data.ports.rules) ~= "table" then
			return false, "invalid ports rules"
		end
		for _, r in ipairs(data.ports.rules or {}) do
			if type(r) ~= "table" then return false, "invalid port rule" end
			local nm = norm_mac(r.mac)
			if not nm then return false, "invalid MAC in ports" end
			r.mac = nm
			if r.proto ~= "tcp" and r.proto ~= "udp" then
				return false, "invalid proto in ports"
			end
			local pn = tonumber(r.port)
			if not pn or pn ~= math.floor(pn) or pn < 1 or pn > 65535 then
				return false, "invalid port number in ports"
			end
			r.port = pn
		end
	elseif data.ports ~= nil then
		return false, "invalid ports table"
	end

	if type(data.app_qos) == "table" then
		if data.app_qos.rules ~= nil and type(data.app_qos.rules) ~= "table" then
			return false, "invalid app_qos rules"
		end
		for _, r in ipairs(data.app_qos.rules or {}) do
			if type(r) ~= "table" then return false, "invalid app_qos rule" end
			if r.ip ~= nil and r.ip ~= "" then
				local ni = norm_ip(r.ip)
				if not ni then return false, "invalid IP in app_qos" end
				r.ip = ni
			end
			if r.app ~= nil and r.app ~= "" then
				if type(r.app) ~= "string" or #r.app > 64 or r.app:find('["\r\n;{}]') then
					return false, "invalid app name in app_qos"
				end
			end
			if r.action ~= "block" and r.dscp ~= nil and r.dscp ~= "" then
				if not VALID_DSCP[r.dscp] then
					return false, "invalid dscp in app_qos"
				end
			end
		end
	elseif data.app_qos ~= nil then
		return false, "invalid app_qos table"
	end

	if type(data.domains) == "table" then
		if data.domains.names ~= nil and type(data.domains.names) ~= "table" then
			return false, "invalid domains names"
		end
		local clean = {}
		for dom, meta in pairs(data.domains.names or {}) do
			if type(dom) ~= "string" or type(meta) ~= "table" then
				return false, "invalid entry in domains"
			end
			local dl = dom:lower()
			if not is_dom(dl) then
				return false, "invalid domain token in domains"
			end
			clean[dl] = meta
		end
		if data.domains.names ~= nil then data.domains.names = clean end
	elseif data.domains ~= nil then
		return false, "invalid domains table"
	end

	return true
end

function M.importconfig(payload)
	local d = cfg.deps
	local p = payload
	if type(p) == "string" then
		local ok_, parsed = pcall(jsonc.parse, p)
		if not ok_ or type(parsed) ~= "table" then return err("invalid JSON") end
		p = parsed
	end
	if type(p) ~= "table" or type(p.data) ~= "table" then return err("missing data") end

	local vok, vwhy = validate_import_data(p.data, d)
	if not vok then return err(vwhy) end

	-- 导出的令牌与敏感 URL 段是打码的,恢复时用现有的顶替
	local cur = p.data.notify
	if type(cur) == "table" and type(cur.channels) == "table" then
		local live = d.load_json_map(cfg.notify_file, function() return { channels = {} } end)
		local byid = {}
		for _, c in ipairs(live.channels or {}) do byid[tostring(c.id)] = c end
		for _, c in ipairs(cur.channels) do
			if type(c) == "table" then
				local o = byid[tostring(c.id)]
				if c.token == "***" then
					c.token = (o and o.token) or nil
				end
				if type(c.url) == "string" and c.url:find("***", 1, true) then
					c.url = (o and o.url) or nil
				end
			end
		end
	end

	local state_path = (cfg.files or {}).blocked
	local ipstate_path = (cfg.files or {}).blocked_ips
	local lk1, lk2
	if state_path then
		lk1 = d.lock_acquire(state_path, 10)
		if not lk1 then return err("busy: state is locked") end
	end
	if ipstate_path and ipstate_path ~= state_path then
		lk2 = d.lock_acquire(ipstate_path, 10)
		if not lk2 then
			if lk1 then d.lock_release(lk1) end
			return err("busy: ipstate is locked")
		end
	end

	local n = 0
	for key, path in pairs(cfg.files or {}) do
		local v = p.data[key]
		if type(v) == "table" and d.save_json_map(path, v) then n = n + 1 end
	end
	if lk2 then d.lock_release(lk2) end
	if lk1 then d.lock_release(lk1) end

	d.render_rules(d.load_state())
	d.reload_firewall()
	if d.apply_domains then pcall(d.apply_domains) end
	if d.apply_qos then pcall(d.apply_qos) end
	return ok({ imported = n })
end

-- 恢复走上传路径:落在 /etc/zora/uploads 下,这里读取并导入
function M.importfile(name)
	name = tostring(name or "zora-backup.json")
	if not name:match("^[%w%._-]+%.json$") then return err("bad file name") end
	local sdir = cfg.state_dir or "/etc/zora"
	local path = sdir .. "/uploads/" .. name
	local raw = cfg.deps.read_all(path)
	if not raw or raw == "" then return err("upload not found") end
	local r = M.importconfig(raw)
	fs.unlink(path)
	return r
end

return M
