#!/usr/bin/lua
-- Lightweight terminal monitor. Sources: DHCP leases, hostapd associations,
-- and the kernel neighbour table. A lease alone never means "online".
local ubus = require "ubus"
local uloop = require "uloop"
local json = require "luci.jsonc"
local nixio = require "nixio"
local fs = require "nixio.fs"

local CONFIG = "/etc/config/terminal-manager"
local DATA_DIR = "/etc/terminal-manager"
fs.mkdirr(DATA_DIR)
local HISTORY = DATA_DIR .. "/history.jsonl"
local STATE = "/tmp/terminal-manager-state.json"

local function read_config()
	local c = { poll = 10, grace = 45, max_history = 2000 }
	local f = io.open(CONFIG, "r")
	if not f then return c end
	for line in f:lines() do
		local k, v = line:match("^%s*option%s+([%w_]+)%s+'?([%w_%-]+)'?")
		if k == "poll_interval" then c.poll = tonumber(v) or c.poll end
		if k == "offline_grace" then c.grace = tonumber(v) or c.grace end
		if k == "max_history" then c.max_history = tonumber(v) or c.max_history end
	end
	f:close()
	c.poll = math.max(5, math.min(c.poll, 60))
	c.grace = math.max(15, math.min(c.grace, 300))
	c.max_history = math.max(200, math.min(c.max_history, 10000))
	return c
end
local cfg = read_config()

local function now() return os.time() end
local function lower(s) return (s or ""):lower() end
local function valid_mac(s)
	return type(s) == "string" and s:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") ~= nil
end
local function decode(s)
	if not s then return nil end
	local ok, v = pcall(json.parse, s)
	if ok and type(v) == "table" then return v end
	return nil
end
local function read_json(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*a"); f:close()
	return decode(s)
end
local function write_json(path, value)
	local tmp = path .. ".tmp"
	local f = io.open(tmp, "w")
	if not f then return false end
	f:write(json.stringify(value)); f:close()
	return os.rename(tmp, path)
end
local function run_lines(cmd, cb)
	local p = io.popen(cmd .. " 2>/dev/null")
	if not p then return end
	for line in p:lines() do cb(line) end
	p:close()
end

local devices, history = {}, {}
local saved = read_json(STATE)
if type(saved) == "table" then devices = saved end

local function ensure(mac)
	mac = lower(mac)
	if not valid_mac(mac) then return nil end
	if not devices[mac] then
		devices[mac] = { mac = mac, hostname = "", ip = "", online = false,
			first_seen = now(), last_seen = 0, last_online = 0, last_offline = 0,
			session_start = 0, source = "" }
	end
	return devices[mac]
end

local function load_history()
	local f = io.open(HISTORY, "r")
	if not f then return end
	for line in f:lines() do
		local e = decode(line)
		if e and e.mac then history[#history + 1] = e end
	end
	f:close()
	while #history > cfg.max_history do table.remove(history, 1) end
end
load_history()

local function append_event(e)
	history[#history + 1] = e
	local f = io.open(HISTORY, "a")
	if f then f:write(json.stringify(e), "\n"); f:close() end
	if #history > cfg.max_history then
		while #history > cfg.max_history do table.remove(history, 1) end
		local tmp = HISTORY .. ".tmp"
		local out = io.open(tmp, "w")
		if out then
			for _, item in ipairs(history) do out:write(json.stringify(item), "\n") end
			out:close(); os.rename(tmp, HISTORY)
		end
	end
end

local function collect_leases(found)
	run_lines("cat /tmp/dhcp.leases", function(line)
		local expiry, mac, ip, host = line:match("^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)")
		if valid_mac(lower(mac or "")) then
			local d = ensure(mac)
			if d then
				if ip and ip ~= "*" then d.ip = ip end
				if host and host ~= "*" then d.hostname = host end
				d.lease_expiry = tonumber(expiry) or 0
				d.source = "dhcp"
			end
		end
	end)
end

local function collect_neigh(found, observed)
	run_lines("ip neigh show", function(line)
		local ip = line:match("^(%S+)")
		local devmac = line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)")
		local mac = lower(devmac or "")
		if valid_mac(mac) then
			local d = ensure(mac)
			if d then
				d.ip = ip or d.ip
				local st = (line:match("%s+(%u+)%s*$") or ""):upper()
				if st == "REACHABLE" or st == "DELAY" or st == "PROBE" or st == "PERMANENT" or st == "NOARP" then
					observed[mac] = true
					d.source = "neighbor"
				end
			end
		end
	end)
end

local function hostapd_objects()
	local names = {}
	run_lines("ubus list 'hostapd.*'", function(line)
		if line:match("^hostapd%.") then names[#names + 1] = line end
	end)
	return names
end

local function collect_wifi(conn, observed)
	for _, obj in ipairs(hostapd_objects()) do
		local ok, result = pcall(function() return conn:call(obj, "get_clients", {}) end)
		if ok and type(result) == "table" then
			local clients = result.clients or result
			for mac, info in pairs(clients) do
				mac = lower(mac)
				if valid_mac(mac) then
					local d = ensure(mac)
					if d then
						observed[mac] = true
						d.source = "wifi"
						if type(info) == "table" and info.hostname then d.hostname = info.hostname end
					end
				end
			end
		end
	end
end

-- Sample hostapd byte counters independently from the slower device/history poll.
-- hostapd bytes.rx is client -> AP (upload); bytes.tx is AP -> client (download).
local wifi_samples = {}

local function frequency_band(freq)
	freq = tonumber(freq)
	if not freq then return nil end
	if freq >= 2400 and freq < 2500 then return "2.4 GHz" end
	if freq >= 4900 and freq < 5925 then return "5 GHz" end
	if freq >= 5925 and freq <= 7125 then return "6 GHz" end
	return "未知"
end

local function sample_wifi_metrics(conn)
	local current = {}
	local t = os.time()

	for _, obj in ipairs(hostapd_objects()) do
		local freq, channel
		local status_ok, status = pcall(function()
			return conn:call(obj, "status", {})
		end)
		if not status_ok or type(status) ~= "table" then
			status_ok, status = pcall(function()
				return conn:call(obj, "get_status", {})
			end)
		end
		if status_ok and type(status) == "table" then
			freq = tonumber(status.freq or status.frequency)
			channel = tonumber(status.channel)
		end

		local ok, result = pcall(function() return conn:call(obj, "get_clients", {}) end)
		if ok and type(result) == "table" then
			local clients = result.clients or result
			for raw_mac, info in pairs(clients) do
				local mac = lower(raw_mac)
				if valid_mac(mac) and type(info) == "table" then
					local bytes = info.bytes or {}
					local rx = tonumber(bytes.rx)
					local tx = tonumber(bytes.tx)
					if rx and tx then
						local item = current[mac]
						if not item then
							item = { rx = 0, tx = 0, signal = nil, freq = freq, channel = channel }
							current[mac] = item
						end
						item.rx = item.rx + math.max(0, rx)
						item.tx = item.tx + math.max(0, tx)
						local signal = tonumber(info.signal)
						if signal and (not item.signal or signal > item.signal) then
							item.signal = signal
							item.freq = freq
							item.channel = channel
						end
					end
				end
			end
		end
	end

	for mac, item in pairs(current) do
		local d = ensure(mac)
		if d then
			local previous = wifi_samples[mac]
			local elapsed = previous and (t - previous.time) or 0
			if previous and elapsed > 0 and item.rx >= previous.rx and item.tx >= previous.tx then
				d.upload_rate = math.floor((item.rx - previous.rx) / elapsed + 0.5)
				d.download_rate = math.floor((item.tx - previous.tx) / elapsed + 0.5)
			else
				-- First sample or a reset/reassociation: establish a fresh baseline.
				d.upload_rate = 0
				d.download_rate = 0
			end
			d.wifi_signal = item.signal
			d.wifi_frequency = item.freq
			d.wifi_channel = item.channel
			d.wifi_band = frequency_band(item.freq)
			wifi_samples[mac] = { rx = item.rx, tx = item.tx, time = t }
		end
	end

	-- A client absent from the current AP client lists is no longer associated.
	for mac, d in pairs(devices) do
		if d.source == "wifi" and not current[mac] then
			d.download_rate = 0
			d.upload_rate = 0
			d.wifi_signal = nil
			d.wifi_frequency = nil
			d.wifi_channel = nil
			d.wifi_band = nil
			wifi_samples[mac] = nil
		end
	end
end


-- Read nlbwmon's active accounting database and aggregate protocol rows by MAC.
-- nlbwmon's rx_bytes are downloaded bytes; tx_bytes are uploaded bytes.
local function collect_traffic()
	-- Never expose stale values when nlbwmon is unavailable or its output is invalid.
	for _, d in pairs(devices) do
		d.traffic_available = false
		d.download_bytes = nil
		d.upload_bytes = nil
		d.total_bytes = nil
	end

	local p = io.popen("/usr/sbin/nlbw -c json 2>/dev/null")
	if not p then return end
	local raw = p:read("*a")
	p:close()

	local report = decode(raw)
	if type(report) ~= "table" or type(report.columns) ~= "table"
		or type(report.data) ~= "table" then
		return
	end

	local col = {}
	for i, name in ipairs(report.columns) do col[name] = i end
	local mac_i = col.mac
	local rx_i = col.rx_bytes
	local tx_i = col.tx_bytes
	if not mac_i or not rx_i or not tx_i then return end

	-- A valid response means zero is meaningful for devices absent from this period.
	for _, d in pairs(devices) do
		d.traffic_available = true
		d.download_bytes = 0
		d.upload_bytes = 0
		d.total_bytes = 0
	end

	for _, row in ipairs(report.data) do
		if type(row) == "table" then
			local mac = lower(row[mac_i] or "")
			if valid_mac(mac) then
				local d = devices[mac]
				if d then
					local download = math.max(0, tonumber(row[rx_i]) or 0)
					local upload = math.max(0, tonumber(row[tx_i]) or 0)
					d.download_bytes = d.download_bytes + download
					d.upload_bytes = d.upload_bytes + upload
					d.total_bytes = d.download_bytes + d.upload_bytes
				end
			end
		end
	end
end

local function refresh(conn)
	local observed = {}
	collect_leases(observed)
	collect_neigh(observed, observed)
	collect_wifi(conn, observed)
	collect_traffic()
	local t = now()
	for mac, d in pairs(devices) do
		local online_now = observed[mac] == true
		if online_now then
			d.last_seen = t
			if not d.online then
				d.online = true
				d.last_online = t
				d.session_start = t
				append_event({ mac = mac, ip = d.ip, hostname = d.hostname,
					type = "online", timestamp = t, time_str = os.date("%Y-%m-%d %H:%M:%S", t) })
			end
		elseif d.online then
			-- Neighbour observations can be intermittent. Keep a short grace window.
			if d.last_seen > 0 and t - d.last_seen >= cfg.grace then
				d.online = false
				d.last_offline = t
				local duration = d.session_start > 0 and (t - d.session_start) or 0
				append_event({ mac = mac, ip = d.ip, hostname = d.hostname,
					type = "offline", timestamp = t, duration = duration,
					time_str = os.date("%Y-%m-%d %H:%M:%S", t) })
				d.session_start = 0
			end
		end
	end
	write_json(STATE, devices)
end

local function sorted_devices()
	local out = {}
	for _, d in pairs(devices) do
		out[#out + 1] = d
	end
	table.sort(out, function(a,b)
		if a.online ~= b.online then return a.online end
		return (a.hostname ~= "" and a.hostname or a.mac) < (b.hostname ~= "" and b.hostname or b.mac)
	end)
	return out
end

local conn = ubus.connect()
if not conn then
	io.stderr:write("terminal-manager: unable to connect to ubus\n")
	os.exit(1)
end
uloop.init()

conn:add({
	["luci.terminal-manager"] = {
		devices = {
			function(req, msg)
				conn:reply(req, { devices = sorted_devices() })
			end, {}
		},
		summary = {
			function(req, msg)
				local total, online = 0, 0
				for _, d in pairs(devices) do total = total + 1; if d.online then online = online + 1 end end
				conn:reply(req, { total = total, online = online, offline = total - online })
			end, {}
		},
		history = {
			function(req, msg)
				local mac = lower(msg and msg.mac or "")
				local limit = tonumber(msg and msg.limit) or 100
				limit = math.max(1, math.min(limit, 500))
				local out = {}
				for i = #history, 1, -1 do
					local e = history[i]
					if mac == "" or e.mac == mac then
						out[#out + 1] = e
						if #out >= limit then break end
					end
				end
				conn:reply(req, { events = out })
			end, { mac = ubus.STRING, limit = ubus.INT32 }
		}
	}
})

local timer
local function tick()
	refresh(conn)
	timer:set(cfg.poll * 1000)
end

local wifi_timer
local function wifi_tick()
	sample_wifi_metrics(conn)
	wifi_timer:set(3000)
end

timer = uloop.timer(tick, 1000)
wifi_timer = uloop.timer(wifi_tick, 1500)
timer:set(1000)
wifi_timer:set(1500)
uloop.run()
conn:close()
