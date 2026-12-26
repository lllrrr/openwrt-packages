-- zora/util.lua — Shared zero-dependency Lua 5.1 helpers & zero-fork OpenWrt primitives
--
-- Keeps hot paths off shell forks (uci CLI, curl, netstat, ps, ip) while degrading
-- cleanly when OpenWrt C modules (uci, nixio) are absent or shimmed in CI.

local ok_nixio, nixio = pcall(require, "nixio")
if not ok_nixio then nixio = nil end

local ok_fs, fs = pcall(require, "nixio.fs")
if not ok_fs then fs = nil end

local M = {}

local _uci_mod = nil
local _uci_checked = false

-- ---------- Core string / response / FS helpers ----------

function M.trim(s)
	return (tostring(s or ""):match("^%s*(.-)%s*$"))
end

function M.shq(s)
	return "'" .. tostring(s or ""):gsub("'", "'\\''") .. "'"
end

function M.ok(t)
	t = (type(t) == "table") and t or {}
	t.success = true
	return t
end

function M.err(msg)
	return { success = false, error = tostring(msg or "error") }
end

function M.read_all(path)
	if type(path) ~= "string" or path == "" then return nil end
	local f = io.open(path, "rb")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	return raw
end

function M.chmod_644(path)
	if type(path) ~= "string" or path == "" then return false end
	-- nixio.fs.chmod takes octal string "644" (never decimal 420)
	if fs and type(fs.chmod) == "function" then
		local okm, r = pcall(fs.chmod, path, "644")
		if okm and r then return true end
	end
	return os.execute("chmod 644 " .. M.shq(path) .. " >/dev/null 2>&1") == 0
end

-- ---------- Zero-fork native UCI reader ----------

local function get_uci()
	if not _uci_checked then
		_uci_checked = true
		local ok_u, mod = pcall(require, "uci")
		if ok_u and type(mod) == "table" and type(mod.cursor) == "function" then
			_uci_mod = mod
		end
	end
	return _uci_mod
end

function M.has_uci()
	return get_uci() ~= nil
end

local function format_uci_val(v)
	if v == nil then return nil end
	if type(v) == "table" then
		local parts = {}
		for i = 1, #v do
			parts[#parts + 1] = tostring(v[i])
		end
		return table.concat(parts, " ")
	end
	return tostring(v)
end

-- Read UCI option via libuci-lua (0 forks). Returns (val_or_nil, err).
-- err == "no_uci" only when the uci Lua module is unavailable and no fallback_exec was supplied.
function M.uci_get(pkg, sec, opt, fallback_exec)
	if type(pkg) ~= "string" or pkg == "" or type(sec) ~= "string" or sec == "" then
		return nil
	end
	local uci = get_uci()
	if uci then
		local ok_c, cur = pcall(uci.cursor)
		if ok_c and cur then
			local stype, sidx = sec:match("^@([^%[%]]+)%[(%-?%d+)%]$")
			if stype and sidx then
				local idx = tonumber(sidx)
				local list = {}
				pcall(function()
					cur:foreach(pkg, stype, function(s)
						list[#list + 1] = s
					end)
				end)
				local target
				if idx >= 0 then
					target = list[idx + 1]
				else
					target = list[#list + 1 + idx]
				end
				if not target then return nil end
				if opt and opt ~= "" then
					return format_uci_val(target[opt])
				end
				return target[".name"]
			end
			local ok_g, val
			if opt and opt ~= "" then
				ok_g, val = pcall(function() return cur:get(pkg, sec, opt) end)
			else
				ok_g, val = pcall(function() return cur:get(pkg, sec) end)
			end
			if ok_g then
				return format_uci_val(val)
			end
			return nil
		end
	end
	if type(fallback_exec) == "function" then
		local path = (opt and opt ~= "") and (pkg .. "." .. sec .. "." .. opt) or (pkg .. "." .. sec)
		local raw = fallback_exec("uci -q get " .. M.shq(path) .. " 2>/dev/null")
		local s = M.trim(raw)
		return (s ~= "") and s or nil
	end
	return nil, "no_uci"
end

function M.uci_get_path(path, fallback_exec)
	if type(path) ~= "string" or path == "" then return nil end
	local pkg, sec, opt = path:match("^([^%.]+)%.([^%.]+)%.(.+)$")
	if pkg and sec and opt then
		return M.uci_get(pkg, sec, opt, fallback_exec)
	end
	local p2, s2 = path:match("^([^%.]+)%.([^%.]+)$")
	if p2 and s2 then
		return M.uci_get(p2, s2, nil, fallback_exec)
	end
	return nil
end

-- ---------- Zero-fork localhost HTTP/1.1 client ----------

local function decode_chunked(s)
	local out = {}
	local pos = 1
	local len = #s
	while pos <= len do
		local crlf = s:find("\r\n", pos, true)
		if not crlf then break end
		local size_line = s:sub(pos, crlf - 1)
		local hex = size_line:match("^%s*([0-9a-fA-F]+)")
		if not hex then return nil, "bad_chunk_size" end
		local csz = tonumber(hex, 16)
		if not csz then return nil, "bad_chunk_size" end
		pos = crlf + 2
		if csz == 0 then break end
		if pos + csz - 1 > len then
			out[#out + 1] = s:sub(pos)
			break
		end
		out[#out + 1] = s:sub(pos, pos + csz - 1)
		pos = pos + csz + 2
	end
	return table.concat(out)
end

local function http_request_inner(method, url, headers, body, timeout_sec)
	if type(url) ~= "string" then return nil, "not_local" end
	local rest = url:match("^http://(.+)$")
	if not rest then return nil, "not_local" end
	local authority, path = rest:match("^([^/]+)(/.*)$")
	if not authority then
		authority = rest
		path = "/"
	end
	local host, port_s = authority:match("^([^:]+):(%d+)$")
	if not host then
		host = authority
		port_s = "80"
	end
	host = host:lower()
	if host ~= "127.0.0.1" and host ~= "localhost" then
		return nil, "not_local"
	end
	local port = tonumber(port_s)
	if not port or port < 1 or port > 65535 then
		return nil, "invalid_port"
	end
	if not nixio or type(nixio.socket) ~= "function" then
		return nil, "no_socket"
	end

	local sock, serr = nixio.socket("inet", "stream")
	if not sock then return nil, "connect_err:" .. tostring(serr or "socket_failed") end

	local tmo = tonumber(timeout_sec) or 2
	if tmo <= 0 then tmo = 2 end
	local tsec = math.floor(tmo)
	local tusec = math.floor((tmo - tsec) * 1000000)
	if tsec == 0 and tusec == 0 then tsec = 2 end
	pcall(sock.setopt, sock, "socket", "rcvtimeo", tsec, tusec)
	pcall(sock.setopt, sock, "socket", "sndtimeo", tsec, tusec)

	local ok_c, cerr = sock:connect("127.0.0.1", port)
	if not ok_c then
		pcall(sock.close, sock)
		return nil, "connect_err:" .. tostring(cerr or "connect_failed")
	end

	local verb = tostring(method or "GET"):upper()
	local body_s = (body ~= nil) and tostring(body) or ""
	local has_host, has_conn, has_clen = false, false, false
	local hlines = {}
	if type(headers) == "table" then
		-- Support both { ["Key"] = "Val" } maps and { "Key: Val" } arrays
		for i = 1, #headers do
			local line = tostring(headers[i] or "")
			if line ~= "" then
				local lk = (line:match("^([^:]+):") or ""):lower()
				if lk == "host" then has_host = true
				elseif lk == "connection" then has_conn = true
				elseif lk == "content-length" then has_clen = true end
				hlines[#hlines + 1] = line
			end
		end
		for k, v in pairs(headers) do
			if type(k) == "string" and v ~= nil then
				local lk = k:lower()
				if lk == "host" then has_host = true
				elseif lk == "connection" then has_conn = true
				elseif lk == "content-length" then has_clen = true end
				hlines[#hlines + 1] = k .. ": " .. tostring(v)
			end
		end
	end
	if not has_host then
		hlines[#hlines + 1] = "Host: 127.0.0.1:" .. tostring(port)
	end
	if not has_conn then
		hlines[#hlines + 1] = "Connection: close"
	end
	if #body_s > 0 and not has_clen then
		hlines[#hlines + 1] = "Content-Length: " .. tostring(#body_s)
	end

	local req_str = verb .. " " .. path .. " HTTP/1.1\r\n"
		.. table.concat(hlines, "\r\n") .. "\r\n\r\n" .. body_s

	local pos = 1
	local total = #req_str
	while pos <= total do
		local sent, werr = sock:send(pos == 1 and req_str or req_str:sub(pos))
		if not sent or sent <= 0 then
			pcall(sock.close, sock)
			return nil, "connect_err:" .. tostring(werr or "send_failed")
		end
		pos = pos + sent
	end

	local chunks = {}
	while true do
		local chunk, rerr = sock:recv(8192)
		if not chunk then
			pcall(sock.close, sock)
			return nil, "connect_err:" .. tostring(rerr or "recv_failed")
		end
		if chunk == "" then break end
		chunks[#chunks + 1] = chunk
	end
	pcall(sock.close, sock)

	local raw = table.concat(chunks)
	local sep = raw:find("\r\n\r\n", 1, true)
	local sep_len = 4
	if not sep then
		sep = raw:find("\n\n", 1, true)
		sep_len = 2
	end
	if not sep then return nil, "malformed_http" end

	local hdr_raw = raw:sub(1, sep - 1)
	local resp_body = raw:sub(sep + sep_len)
	local status_code = tonumber(hdr_raw:match("^HTTP/1%.%d+%s+(%d%d%d)"))
	if not status_code or status_code < 100 or status_code > 599 then
		return nil, "invalid_status"
	end

	if hdr_raw:lower():find("transfer%-encoding:%s*chunked") then
		local decoded, derr = decode_chunked(resp_body)
		if not decoded then return nil, derr end
		resp_body = decoded
	end
	return resp_body or "", status_code
end

function M.http_request(method, url, headers, body, timeout_sec)
	local ok_r, res, code = pcall(http_request_inner, method, url, headers, body, timeout_sec)
	if not ok_r then return nil, "connect_err:" .. tostring(res) end
	return res, code
end

-- ---------- Zero-fork /proc & nixio system probes ----------

function M.pid_alive(pid)
	local n = tonumber(pid)
	if not n or n <= 0 or math.floor(n) ~= n then return false end
	if nixio and type(nixio.kill) == "function" then
		local ok_k, r, err_no = pcall(nixio.kill, n, 0)
		if ok_k then
			if r then return true end
			-- EPERM (1) means the process exists under another UID
			if err_no == 1 then return true end
			return false
		end
	end
	if fs and type(fs.stat) == "function" then
		return fs.stat("/proc/" .. tostring(n), "type") == "dir"
	end
	return false
end

local function scan_proc_net(paths, port, require_listen)
	local p = tonumber(port)
	if not p or p < 1 or p > 65535 then return false end
	local needle = string.format(":%04X", math.floor(p))
	for _, path in ipairs(paths) do
		local f = io.open(path, "r")
		if f then
			for line in f:lines() do
				local loc, st = line:match("^%s*%d+:%s+([%x]+:[%x]+)%s+[%x]+:[%x]+%s+([%x]+)")
				if loc and loc:sub(-5):upper() == needle then
					if not require_listen or st:upper() == "0A" then
						f:close()
						return true
					end
				end
			end
			f:close()
		end
	end
	return false
end

function M.tcp_port_listening(port)
	return scan_proc_net({ "/proc/net/tcp", "/proc/net/tcp6" }, port, true)
end

function M.udp_port_listening(port)
	return scan_proc_net({ "/proc/net/udp", "/proc/net/udp6" }, port, false)
end

function M.proc_find(match_fn)
	local res = {}
	if type(match_fn) ~= "function" then return res end
	if not fs or type(fs.dir) ~= "function" then return res end
	local ok_d, iter = pcall(fs.dir, "/proc")
	if not ok_d or not iter then return res end
	for name in iter do
		if name:match("^%d+$") then
			local pid = tonumber(name)
			local cmdline = M.read_all("/proc/" .. name .. "/cmdline") or ""
			local comm = M.trim(M.read_all("/proc/" .. name .. "/comm") or "")
			if match_fn(pid, cmdline, comm) then
				res[#res + 1] = pid
			end
		end
	end
	return res
end

function M.iface_ipv4(iface)
	if type(iface) ~= "string" or iface == "" then return nil end
	if not nixio or type(nixio.getifaddrs) ~= "function" then return nil end
	local ok_g, addrs = pcall(nixio.getifaddrs)
	if not ok_g or type(addrs) ~= "table" then return nil end
	for _, a in ipairs(addrs) do
		if type(a) == "table" and a.name == iface and a.family == "inet"
			and type(a.addr) == "string" and a.addr ~= "" then
			return a.addr
		end
	end
	return nil
end

return M
