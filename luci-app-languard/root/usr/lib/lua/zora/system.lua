-- zora/system.lua — 备份与恢复
--
-- 这是唯一知道"哪些文件值得带走"的地方。清单由调用方注入,
-- 模块自己不认识任何具体状态文件。

local jsonc = require "luci.jsonc"
local fs = require "nixio.fs"
local nixio = require "nixio"
local jsonm = require "zora.json"
local netm = require "zora.net"
local domm = require "zora.domains"
local ntfm = require "zora.notify"

local M = {}

local cfg = {}          -- { files = {...}, state_dir, notify_file, deps = {...} }

local UPDATE_CHECK_CACHE = "/tmp/zora-update-check.json"
local UPDATE_STATUS_FILE = "/tmp/zora-update-status.json"
local UPDATE_LOCK_FILE = "/tmp/zora-update.lock"
local UPDATE_LOG_FILE = "/tmp/zora-update.log"
local UPDATE_BIN = "/usr/sbin/zora-update"
local UPDATE_TTL = 900
local GITHUB_RELEASE_API = "https://api.github.com/repos/rheatin/zora/releases/latest"
local GITHUB_RELEASE_WEB = "https://github.com/rheatin/zora/releases/latest"
local BING_IMG = "/www/luci-static/zora/bing-daily.jpg"
local BING_META = "/etc/zora/bing.json"
local BING_CACHE = "/tmp/zora-bing.json"
local BING_API_URL = "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN"
local BING_TTL = 6 * 3600
local BING_MIN_BYTES = 20000
local CUSTOM_WP_IMG = "/www/luci-static/zora/custom-wallpaper.jpg"
local CUSTOM_WP_TMP = "/tmp/zora-custom-wp.b64"
local CUSTOM_WP_MAX_BYTES = 2 * 1024 * 1024
local CUSTOM_WP_MAX_B64 = 2800000

local VALID_DSCP = {
	cs5 = true, ef = true, cs4 = true, af41 = true,
	cs0 = true, af11 = true, cs2 = true, cs1 = true,
}

function M.setup(opts)
	cfg = opts or {}
end

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function read_file(path)
	if cfg.deps and cfg.deps.read_all then
		return cfg.deps.read_all(path)
	end
	local f = io.open(path, "r")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	return raw
end

local function load_json(path, shape)
	if cfg.deps and cfg.deps.load_json_map then
		return cfg.deps.load_json_map(path, shape)
	end
	return jsonm.load(path, shape)
end

local function save_json(path, tbl)
	if cfg.deps and cfg.deps.save_json_map then
		return cfg.deps.save_json_map(path, tbl)
	end
	return jsonm.save(path, tbl)
end

local function err(msg) return { success = false, running = true, error = msg } end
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

-- ---- version & hot update ----------------------------------------------
local function parse_semver(v)
	if type(v) ~= "string" then return nil end
	local s = trim(v)
	local maj, min, pat = s:match("^[vV]?(%d+)%.(%d+)%.(%d+)$")
	if not maj then
		maj, min, pat = s:match("^[vV]?(%d+)%.(%d+)%.(%d+)")
	end
	if not maj then return nil end
	return tonumber(maj), tonumber(min), tonumber(pat)
end

function M.compare_semver(a, b)
	local a1, a2, a3 = parse_semver(a)
	local b1, b2, b3 = parse_semver(b)
	if not a1 or not b1 then
		local sa = trim(tostring(a or "")):gsub("^[vV]", "")
		local sb = trim(tostring(b or "")):gsub("^[vV]", "")
		if sa < sb then return -1 elseif sa > sb then return 1 else return 0 end
	end
	if a1 ~= b1 then return a1 < b1 and -1 or 1 end
	if a2 ~= b2 then return a2 < b2 and -1 or 1 end
	if a3 ~= b3 then return a3 < b3 and -1 or 1 end
	return 0
end

function M.current_version()
	local vfile = cfg.version_file or "/etc/zora/version"
	local raw = read_file(vfile)
	if type(raw) == "string" then
		local v = trim(raw)
		if v ~= "" then return v end
	end
	local okv, modv = pcall(require, "zora.version")
	if okv and type(modv) == "string" then
		local v = trim(modv)
		if v ~= "" then return v end
	end
	return "3.7.0"
end

local function utf8_trunc(s, maxb)
	if type(s) ~= "string" then return "" end
	if #s <= maxb then return s end
	local n = maxb
	while n > 0 do
		local b = s:byte(n)
		if b < 128 then
			break
		elseif b >= 192 then
			n = n - 1
			break
		end
		n = n - 1
	end
	if n < 0 then n = 0 end
	return s:sub(1, n)
end

local HTML_ENTITIES = {
	["&amp;"] = "&",
	["&lt;"] = "<",
	["&gt;"] = ">",
	["&quot;"] = '"',
	["&#39;"] = "'",
	["&#x27;"] = "'",
	["&apos;"] = "'",
	["&nbsp;"] = " ",
}

local function extract_markdown_body(html)
	if type(html) ~= "string" or html == "" then return "" end
	local _, body_start = html:find('<div[^>]*class="[^"]*markdown%-body[^"]*"[^>]*>')
	if not body_start then return "" end

	-- Walk balanced <div> pairs so nested blocks (e.g. GitHub's markdown-heading) do not truncate early
	local depth = 1
	local pos = body_start + 1
	local body_end = nil
	while pos <= #html do
		local s, e, slash = html:find("<(/?)[dD][iI][vV][%s>/]", pos)
		if not s then break end
		if slash == "/" then
			depth = depth - 1
			if depth == 0 then
				body_end = s - 1
				break
			end
		else
			local close_gt = html:find(">", e, true)
			if not close_gt then break end
			if html:sub(close_gt - 1, close_gt - 1) ~= "/" then
				depth = depth + 1
			end
			e = close_gt
		end
		pos = e + 1
	end

	local block
	if body_end then
		block = html:sub(body_start + 1, body_end)
	else
		block = html:match('<div[^>]*class="[^"]*markdown%-body[^"]*"[^>]*>(.-)</div>')
	end
	if not block or block == "" then return "" end

	block = block:gsub("\r\n", "\n"):gsub("\r", "\n")
	block = block:gsub("<!%-%-.-%-%->", "")
	block = block:gsub("<[bB][rR]%s*/?>", "\n")
	block = block:gsub("</[pP]%s*>", "\n")
	block = block:gsub("</[lL][iI]%s*>", "\n")
	block = block:gsub("</[hH][1-6]%s*>", "\n")
	block = block:gsub("</[dD][iI][vV]%s*>", "\n")
	block = block:gsub("<[hH][1-4][^>]*>[ \t\n]*", "\n### ")
	block = block:gsub("<[cC][oO][dD][eE]>", "`")
	block = block:gsub("<[cC][oO][dD][eE]%s[^>]*>", "`")
	block = block:gsub("</[cC][oO][dD][eE]%s*>", "`")
	block = block:gsub("<[sS][tT][rR][oO][nN][gG]>", "**")
	block = block:gsub("<[sS][tT][rR][oO][nN][gG]%s[^>]*>", "**")
	block = block:gsub("</[sS][tT][rR][oO][nN][gG]%s*>", "**")
	block = block:gsub("<[bB]>", "**")
	block = block:gsub("<[bB]%s[^>]*>", "**")
	block = block:gsub("</[bB]%s*>", "**")
	block = block:gsub("<[lL][iI]>[ \t\n]*", "\n- ")
	block = block:gsub("<[lL][iI]%s[^>]*>[ \t\n]*", "\n- ")
	block = block:gsub("<[^>]+>", "")
	block = block:gsub("&[#%w]+;", function(e)
		return HTML_ENTITIES[e] or HTML_ENTITIES[e:lower()] or e
	end)

	local lines = {}
	local prev_blank = false
	for line in (block .. "\n"):gmatch("([^\n]*)\n") do
		local l = line:gsub("^[ \t]+", ""):gsub("[ \t]+$", "")
		if l == "" then
			if #lines > 0 and not prev_blank then
				lines[#lines + 1] = ""
				prev_blank = true
			end
		else
			if prev_blank and l:sub(1, 2) == "- " and #lines >= 2 and lines[#lines - 1]:sub(1, 2) == "- " then
				lines[#lines] = nil
			end
			lines[#lines + 1] = l
			prev_blank = false
		end
	end
	while #lines > 0 and lines[#lines] == "" do
		lines[#lines] = nil
	end

	return utf8_trunc(table.concat(lines, "\n"), 4000)
end

local function fetch_release_notes(html_url, pid)
	if type(html_url) ~= "string" or html_url == "" or not html_url:match("^https?://") or html_url:find("[%s%c]") then
		return ""
	end
	local ntmp = "/tmp/zora-upd-notes." .. pid .. ".html"
	os.remove(ntmp)
	local ncmd = string.format(
		"curl -fsSL --connect-timeout 5 --max-time 10 -H %s -o %s %s >/dev/null 2>&1",
		jsonm.shq("User-Agent: Mozilla/5.0"),
		jsonm.shq(ntmp),
		jsonm.shq(html_url)
	)
	local rc = os.execute(ncmd)
	local html = (rc == 0 or rc == true) and (read_file(ntmp) or "") or ""
	os.remove(ntmp)
	if html == "" then return "" end
	return extract_markdown_body(html)
end

function M.updatecheck(force)
	local cur = M.current_version()
	local now = os.time()
	local cache_path = cfg.update_check_cache or UPDATE_CHECK_CACHE
	local is_force = (force == true or force == 1 or force == "1" or force == "true")

	if not is_force then
		local cached = load_json(cache_path, function() return nil end)
		if type(cached) == "table" and tonumber(cached.checked_at)
			and (now - tonumber(cached.checked_at)) < UPDATE_TTL
			and cached.status ~= "offline" then
			cached.current = cur
			if cached.status == "no_release" then
				cached.latest = cur
				cached.has_update = false
			else
				local tu = type(cached.tarball_url) == "string" and cached.tarball_url or ""
				local su = type(cached.sha_url) == "string" and cached.sha_url or ""
				cached.has_update = (M.compare_semver(cur, cached.latest) < 0)
					and (tu ~= "") and (su ~= "")
				cached.status = cached.has_update and "update_available" or "up_to_date"
			end
			cached.cached = true
			cached.success = true
			cached.running = true
			return cached
		end
	end

	local pid = tostring(nixio.getpid())
	local tmp = "/tmp/zora-upd-api." .. pid .. ".json"
	local codef = "/tmp/zora-upd-code." .. pid
	local api_url = cfg.release_api_url or GITHUB_RELEASE_API
	local cmd = string.format(
		"curl -fsSL --connect-timeout 6 --max-time 12 -H %s -H %s -o %s -w '%%{http_code}' %s >%s 2>/dev/null",
		jsonm.shq("Accept: application/vnd.github+json"),
		jsonm.shq("User-Agent: zora-router"),
		jsonm.shq(tmp),
		jsonm.shq(api_url),
		jsonm.shq(codef)
	)
	os.execute(cmd)
	local code = trim(read_file(codef) or "")
	local raw = read_file(tmp) or ""
	os.remove(tmp)
	os.remove(codef)

	if code == "404" then
		local res = {
			success = true,
			running = true,
			current = cur,
			latest = cur,
			has_update = false,
			checked_at = now,
			status = "no_release",
			error = "no release published yet",
			cached = false,
		}
		save_json(cache_path, res)
		return res
	end

	if code ~= "200" or raw == "" then
		-- Fallback to web release redirect (not subject to GitHub REST API IP rate limits)
		local redf = "/tmp/zora-upd-red." .. pid
		local web_url = cfg.release_web_url or GITHUB_RELEASE_WEB
		local rcmd = string.format(
			"curl -sS -I --connect-timeout 6 --max-time 12 -o /dev/null -w '%%{http_code} %%{redirect_url}' -H %s %s >%s 2>/dev/null",
			jsonm.shq("User-Agent: zora-router"),
			jsonm.shq(web_url),
			jsonm.shq(redf)
		)
		os.execute(rcmd)
		local rline = trim(read_file(redf) or "")
		os.remove(redf)
		local _, rurl = rline:match("^(%d+)%s*(.*)$")
		rurl = trim(rurl or "")
		local ver = rurl:match("/releases/tag/[vV](%d+%.%d+%.%d+)") or rurl:match("v(%d+%.%d+%.%d+)")
		if ver then
			local tag = "v" .. ver
			local tarball_url = "https://github.com/rheatin/zora/releases/download/" .. tag .. "/zora-" .. ver .. ".tar.gz"
			local sha_url = tarball_url .. ".sha256"
			local has_update = (M.compare_semver(cur, ver) < 0)
			local body = fetch_release_notes(rurl, pid)
			local res = {
				success = true,
				running = true,
				current = cur,
				latest = ver,
				tag_name = tag,
				has_update = has_update,
				published_at = "",
				html_url = rurl,
				body = body,
				tarball_url = tarball_url,
				sha_url = sha_url,
				checked_at = now,
				status = has_update and "update_available" or "up_to_date",
				source = "redirect",
				cached = false,
			}
			save_json(cache_path, res)
			return res
		end
		if rurl:match("/releases/?$") then
			local res = {
				success = true,
				running = true,
				current = cur,
				latest = cur,
				has_update = false,
				checked_at = now,
				status = "no_release",
				error = "no release published yet",
				cached = false,
			}
			save_json(cache_path, res)
			return res
		end

		local reason = (code ~= "" and code ~= "000") and ("HTTP " .. code) or "network unreachable"
		return {
			success = true,
			running = true,
			current = cur,
			latest = cur,
			has_update = false,
			checked_at = now,
			status = "offline",
			error = reason,
			cached = false,
		}
	end

	local okp, doc = pcall(jsonc.parse, raw)
	if not okp or type(doc) ~= "table" or type(doc.tag_name) ~= "string" or trim(doc.tag_name) == "" then
		return {
			success = true,
			running = true,
			current = cur,
			latest = cur,
			has_update = false,
			checked_at = now,
			status = "offline",
			error = "invalid release metadata",
			cached = false,
		}
	end

	local tag = trim(doc.tag_name)
	local latest = tag:gsub("^[vV]", "")
	local published_at = type(doc.published_at) == "string" and doc.published_at or ""
	local html_url = type(doc.html_url) == "string" and doc.html_url or ""
	local body = utf8_trunc(type(doc.body) == "string" and doc.body or "", 4000)

	local want_tar = "zora-" .. latest .. ".tar.gz"
	local want_sha = want_tar .. ".sha256"
	local tarball_url, sha_url = "", ""
	if type(doc.assets) == "table" then
		for _, a in ipairs(doc.assets) do
			if type(a) == "table" and type(a.name) == "string" and type(a.browser_download_url) == "string" then
				if a.name == want_tar then
					tarball_url = a.browser_download_url
				elseif a.name == want_sha then
					sha_url = a.browser_download_url
				end
			end
		end
	end

	local has_update = (M.compare_semver(cur, latest) < 0)
		and (tarball_url ~= "") and (sha_url ~= "")

	local res = {
		success = true,
		running = true,
		current = cur,
		latest = latest,
		tag_name = tag,
		has_update = has_update,
		published_at = published_at,
		html_url = html_url,
		body = body,
		tarball_url = tarball_url,
		sha_url = sha_url,
		checked_at = now,
		status = has_update and "update_available" or "up_to_date",
		cached = false,
	}
	save_json(cache_path, res)
	return res
end

function M.updatestatus()
	local cur = M.current_version()
	local st_path = cfg.update_status_file or UPDATE_STATUS_FILE
	local st = load_json(st_path, function() return nil end)
	if type(st) ~= "table" then
		return {
			success = true,
			running = true,
			state = "idle",
			progress = 0,
			current = cur,
		}
	end
	st.success = true
	st.running = true
	st.current = cur
	return st
end

function M.updateapply(tag)
	local cur = M.current_version()
	local raw_tag = trim(tostring(tag or ""))
	if raw_tag == "" then
		local chk = M.updatecheck(false)
		if type(chk) ~= "table" or not chk.has_update or type(chk.latest) ~= "string" or chk.latest == "" then
			return err((type(chk) == "table" and chk.error and chk.error ~= "") and chk.error or "no update available")
		end
		raw_tag = chk.latest
	end
	if not raw_tag:match("^v?%d+%.%d+%.%d+$") then
		return err("invalid version tag")
	end
	local ver = raw_tag:gsub("^v", "")

	local lock_path = cfg.update_lock_file or UPDATE_LOCK_FILE
	local lraw = read_file(lock_path)
	if type(lraw) == "string" then
		local lpid = tonumber(trim(lraw))
		if lpid and lpid > 0 then
			local alive = fs.access("/proc/" .. tostring(lpid))
				or (os.execute("kill -0 " .. tostring(lpid) .. " >/dev/null 2>&1") == 0)
			if alive then
				return err("update already running")
			end
		end
	end

	local st_path = cfg.update_status_file or UPDATE_STATUS_FILE
	save_json(st_path, {
		state = "starting",
		progress = 5,
		target = ver,
		current = cur,
		ts = os.time(),
		message = "Starting update",
	})

	local bin = cfg.update_bin or UPDATE_BIN
	local log_path = cfg.update_log_file or UPDATE_LOG_FILE
	os.execute(bin .. " " .. jsonm.shq(ver) .. " </dev/null >" .. jsonm.shq(log_path) .. " 2>&1 &")
	return ok({ started = true, target = ver, current = cur })
end

-- ---- Bing daily wallpaper ----------------------------------------------
local function chmod_644(path)
	-- nixio.fs.chmod interprets numeric/string modes as octal (420 would set 0420!)
	local okc, r = pcall(fs.chmod, path, "644")
	if not okc or not r then
		os.execute("chmod 644 " .. jsonm.shq(path) .. " >/dev/null 2>&1")
	end
end

local function bing_file_ready(path)
	local f = io.open(path, "rb")
	if not f then return false end
	local sz = f:seek("end") or 0
	f:close()
	return sz > 0
end

local function bing_paths()
	return cfg.bing_img or BING_IMG,
		cfg.bing_meta or BING_META,
		cfg.bing_cache or BING_CACHE
end

local function custom_wp_paths()
	return cfg.custom_wp_img or CUSTOM_WP_IMG,
		cfg.custom_wp_tmp or CUSTOM_WP_TMP
end

local B64_MAP = {}
do
	local chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	for i = 1, #chars do
		B64_MAP[chars:sub(i, i)] = i - 1
	end
end

local function b64_decode(str)
	if type(str) ~= "string" or str == "" then return nil end
	local clean = str:gsub("[%s\r\n]+", "")
	if clean == "" or clean:find("[^A-Za-z0-9+/=]") then return nil end
	if nixio and nixio.bin and type(nixio.bin.b64decode) == "function" then
		local okd, dec = pcall(nixio.bin.b64decode, clean)
		if okd and type(dec) == "string" then return dec end
	end
	-- Pure Lua 5.1 fallback (no bitwise operators) for host unit tests
	local out = {}
	local n = #clean
	if n % 4 ~= 0 then return nil end
	local i = 1
	while i <= n do
		local c1, c2, c3, c4 = clean:sub(i, i), clean:sub(i + 1, i + 1), clean:sub(i + 2, i + 2), clean:sub(i + 3, i + 3)
		local v1, v2 = B64_MAP[c1], B64_MAP[c2]
		if not v1 or not v2 then return nil end
		local v3 = (c3 == "=") and 0 or B64_MAP[c3]
		local v4 = (c4 == "=") and 0 or B64_MAP[c4]
		if not v3 or not v4 then return nil end
		local trip = v1 * 262144 + v2 * 4096 + v3 * 64 + v4
		local b1 = math.floor(trip / 65536) % 256
		local b2 = math.floor(trip / 256) % 256
		local b3 = trip % 256
		out[#out + 1] = string.char(b1)
		if c3 ~= "=" then out[#out + 1] = string.char(b2) end
		if c4 ~= "=" then out[#out + 1] = string.char(b3) end
		i = i + 4
	end
	return table.concat(out)
end

local function valid_image_magic(raw)
	if type(raw) ~= "string" or #raw < 16 then return false end
	if raw:sub(1, 2) == "\255\216" then return true end                 -- JPEG
	if raw:sub(1, 8) == "\137PNG\r\n\26\n" then return true end       -- PNG
	if raw:sub(1, 4) == "RIFF" and raw:sub(9, 12) == "WEBP" then return true end
	return false
end

function M.wallpaper_get()
	local img_path, meta_path, cache_path = bing_paths()
	local custom_img = custom_wp_paths()
	local meta = load_json(cache_path, function() return nil end)
	if type(meta) ~= "table" then
		meta = load_json(meta_path, function() return {} end)
	end
	if type(meta) ~= "table" then meta = {} end
	local ready = bing_file_ready(img_path)
	local sd = (type(meta.startdate) == "string" and meta.startdate ~= "") and meta.startdate or ""
	local cstat = fs.stat(custom_img)
	local custom_ready = (type(cstat) == "table" and (tonumber(cstat.size) or 0) > 100) or false
	local custom_ts = custom_ready and (tonumber(cstat.mtime) or 1) or 0
	return ok({
		ready = ready,
		url = ready and ("/luci-static/zora/bing-daily.jpg?d=" .. (sd ~= "" and sd or "1")) or "",
		title = type(meta.title) == "string" and meta.title or "",
		copyright = type(meta.copyright) == "string" and meta.copyright or "",
		startdate = sd,
		ts = tonumber(meta.ts) or 0,
		custom_ready = custom_ready,
		custom_url = custom_ready and ("/luci-static/zora/custom-wallpaper.jpg?t=" .. tostring(custom_ts)) or "",
		custom_size = custom_ready and (tonumber(cstat.size) or 0) or 0,
	})
end

function M.wallpaper_upload(action, data, seq)
	local custom_img, custom_tmp = custom_wp_paths()
	local act = trim(action)
	if act == "clear" then
		os.remove(custom_tmp)
		os.remove(custom_img)
		return ok({ custom_ready = false, custom_url = "", custom_size = 0 })
	end
	if act == "start" or act == "chunk" then
		local clean = tostring(data or ""):gsub("[%s\r\n]+", "")
		if clean:find("[^A-Za-z0-9+/=]") then
			os.remove(custom_tmp)
			return err("invalid base64 data")
		end
		if act == "start" then
			if #clean > CUSTOM_WP_MAX_B64 then
				return err("wallpaper too large")
			end
			local f = io.open(custom_tmp, "wb")
			if not f then return err("cannot open temp file") end
			if #clean > 0 then f:write(clean) end
			f:close()
			return ok({ accepted = #clean, total = #clean })
		else
			local st = fs.stat(custom_tmp)
			local cur = (type(st) == "table" and tonumber(st.size)) or -1
			if cur < 0 then return err("upload session missing") end
			if cur + #clean > CUSTOM_WP_MAX_B64 then
				os.remove(custom_tmp)
				return err("wallpaper too large")
			end
			local f = io.open(custom_tmp, "ab")
			if not f then return err("cannot append temp file") end
			if #clean > 0 then f:write(clean) end
			f:close()
			return ok({ accepted = #clean, total = cur + #clean })
		end
	elseif act == "commit" then
		local b64 = read_file(custom_tmp) or ""
		os.remove(custom_tmp)
		if b64 == "" then return err("empty upload") end
		local raw = b64_decode(b64)
		if not raw or #raw <= 100 or #raw > CUSTOM_WP_MAX_BYTES then
			return err("invalid wallpaper size")
		end
		if not valid_image_magic(raw) then
			return err("unsupported image format")
		end
		local img_dir = custom_img:match("^(.+)/[^/]+$")
		if img_dir and img_dir ~= "" and fs.mkdirr then
			pcall(fs.mkdirr, img_dir)
		end
		local tmp_out = custom_img .. ".tmp." .. tostring(nixio.getpid())
		local f = io.open(tmp_out, "wb")
		if not f then return err("cannot write wallpaper") end
		f:write(raw)
		f:close()
		chmod_644(tmp_out)
		if not os.rename(tmp_out, custom_img) then
			os.remove(tmp_out)
			return err("cannot install custom wallpaper")
		end
		chmod_644(custom_img)
		local now = os.time()
		return ok({
			custom_ready = true,
			custom_url = "/luci-static/zora/custom-wallpaper.jpg?t=" .. tostring(now),
			custom_size = #raw,
		})
	end
	return err("invalid upload action")
end

function M.wallpaper_refresh(force)
	local img_path, meta_path, cache_path = bing_paths()
	local is_force = (force == true or force == 1 or force == "1" or force == "true")
	local now = os.time()
	local today = os.date("%Y%m%d", now)

	if not is_force and bing_file_ready(img_path) then
		local meta = load_json(meta_path, function() return nil end)
		if type(meta) == "table" and tonumber(meta.ts)
			and (now - tonumber(meta.ts)) < BING_TTL
			and meta.startdate == today then
			return ok({
				ready = true,
				cached = true,
				url = "/luci-static/zora/bing-daily.jpg?d=" .. today,
				title = type(meta.title) == "string" and meta.title or "",
				copyright = type(meta.copyright) == "string" and meta.copyright or "",
				startdate = today,
				ts = tonumber(meta.ts) or now,
			})
		end
	end

	local pid = tostring(nixio.getpid())
	local api_tmp = "/tmp/zora-bing-api." .. pid .. ".json"
	local api_url = cfg.bing_api_url or BING_API_URL
	os.execute(string.format(
		"curl -fsSL --connect-timeout 6 --max-time 12 -H %s -o %s %s >/dev/null 2>&1",
		jsonm.shq("User-Agent: Mozilla/5.0"),
		jsonm.shq(api_tmp),
		jsonm.shq(api_url)
	))
	local raw = read_file(api_tmp) or ""
	os.remove(api_tmp)
	if raw == "" then
		return err("bing api fetch failed")
	end

	local okp, doc = pcall(jsonc.parse, raw)
	local img = (okp and type(doc) == "table" and type(doc.images) == "table") and doc.images[1] or nil
	if type(img) ~= "table" or type(img.url) ~= "string" or trim(img.url) == "" then
		return err("invalid bing metadata")
	end

	local img_url = trim(img.url)
	if not img_url:match("^https?://") then
		if img_url:sub(1, 1) == "/" then
			img_url = "https://www.bing.com" .. img_url
		else
			img_url = "https://www.bing.com/" .. img_url
		end
	end
	if img_url:find("[%s%c]") then
		return err("invalid bing image url")
	end

	local title = type(img.title) == "string" and trim(img.title) or ""
	local copyright = type(img.copyright) == "string" and trim(img.copyright) or ""
	local startdate = (type(img.startdate) == "string" and img.startdate:match("^[0-9]+$")) and img.startdate or today

	local img_dir = img_path:match("^(.+)/[^/]+$")
	if img_dir and img_dir ~= "" and fs.mkdirr then
		pcall(fs.mkdirr, img_dir)
	end

	local img_tmp = img_path .. ".tmp." .. pid
	os.remove(img_tmp)
	os.execute(string.format(
		"curl -fsSL --connect-timeout 8 --max-time 25 -H %s -o %s %s >/dev/null 2>&1",
		jsonm.shq("User-Agent: Mozilla/5.0"),
		jsonm.shq(img_tmp),
		jsonm.shq(img_url)
	))

	local f = io.open(img_tmp, "rb")
	if not f then
		os.remove(img_tmp)
		return err("bing image download failed")
	end
	local magic = f:read(2)
	local size = f:seek("end") or 0
	f:close()
	if size <= BING_MIN_BYTES or magic ~= "\255\216" then
		os.remove(img_tmp)
		return err("invalid bing image")
	end

	chmod_644(img_tmp)
	if not os.rename(img_tmp, img_path) then
		os.remove(img_tmp)
		return err("cannot install bing image")
	end
	chmod_644(img_path)

	local meta = {
		startdate = startdate,
		title = title,
		copyright = copyright,
		url = "/luci-static/zora/bing-daily.jpg?d=" .. startdate,
		ts = now,
	}
	save_json(meta_path, meta)
	chmod_644(meta_path)
	save_json(cache_path, meta)
	chmod_644(cache_path)

	return ok({
		ready = true,
		cached = false,
		url = meta.url,
		title = meta.title,
		copyright = meta.copyright,
		startdate = meta.startdate,
		ts = meta.ts,
	})
end

return M
