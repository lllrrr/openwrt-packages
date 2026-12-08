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
local PROFILES_FILE = DATA_DIR .. "/devices.json"
local STATE = "/tmp/terminal-manager-state.json"

local function read_config()
	local c = { poll = 5, grace = 45, max_history = 2000, mode = "full" }
	local f = io.open(CONFIG, "r")
	if not f then return c end
	for line in f:lines() do
		local k, v = line:match("^%s*option%s+([%w_]+)%s+'?([%w_%-]+)'?")
		if k == "poll_interval" then c.poll = tonumber(v) or c.poll end
		if k == "offline_grace" then c.grace = tonumber(v) or c.grace end
		if k == "max_history" then c.max_history = tonumber(v) or c.max_history end
		if k == "collection_mode" and (v == "off" or v == "basic" or v == "full") then c.mode = v end
	end
	f:close()
	c.poll = c.mode == "basic" and 20 or 5
	if c.mode == "off" then c.poll = 0 end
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

local function is_ipv4(ip)
        if type(ip) ~= "string" then return false end
        local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
        if not a then return false end
        for _, part in ipairs({ a, b, c, d }) do
                local n = tonumber(part)
                if not n or n < 0 or n > 255 then return false end
        end
        return true
end

local function add_ipv6(d, ip)
        if type(ip) ~= "string" or not ip:find(":", 1, true) then return end
        ip = lower(ip):gsub("%%.*$", "")
        -- Link-local, loopback and multicast addresses are not useful as a
        -- terminal's routable IPv6 address in this page.
        if ip:match("^fe[89ab][0-9a-f]:") or ip == "::1" or ip:match("^ff") then return end
        d.ipv6 = type(d.ipv6) == "table" and d.ipv6 or {}
        for _, existing in ipairs(d.ipv6) do
                if lower(existing) == ip then return end
        end
        d.ipv6[#d.ipv6 + 1] = ip
end

local function set_device_ip(d, ip)
        if type(ip) ~= "string" or ip == "" or ip == "*" then return end
        ip = ip:gsub("%%.*$", "")
        if is_ipv4(ip) then
                d.ipv4 = ip
        else
                add_ipv6(d, ip)
        end
        -- Keep the legacy field for older frontends, but never let IPv6
        -- overwrite an available IPv4 address.
        d.ip = d.ipv4 or (d.ipv6 and d.ipv6[1]) or ""
end

-- Migrate addresses from the previous single-IP cache format.
for _, d in pairs(devices) do
        if type(d) == "table" then
                if type(d.ipv6) ~= "table" then d.ipv6 = {} end
                if d.ip and d.ip ~= "" then set_device_ip(d, d.ip) end
                d.ip = d.ipv4 or (d.ipv6 and d.ipv6[1]) or ""
        end
end

local function ensure(mac)
	mac = lower(mac)
	if not valid_mac(mac) then return nil end
	if not devices[mac] then
		devices[mac] = { mac = mac, hostname = "", ip = "", ipv4 = "", ipv6 = {}, online = false,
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

-- User-managed device identities are stored separately from volatile scan state.
local profiles = read_json(PROFILES_FILE)
if type(profiles) ~= "table" then profiles = {} end

local function clean_text(value, limit)
        value = type(value) == "string" and value or ""
        value = value:gsub("[%z\1-\8\11\12\14-\31]", "")
        if #value > limit then value = value:sub(1, limit) end
        return value
end

local function profile_for_mac(mac)
        for _, profile in ipairs(profiles) do
                for _, linked in ipairs(profile.macs or {}) do
                        if lower(linked) == lower(mac) then return profile end
                end
        end
        return nil
end

-- Basic mode intentionally does not retain old Wi-Fi/rate readings as current data.
if cfg.mode == "basic" then
	for _, d in pairs(devices) do
		d.upload_rate = nil
		d.download_rate = nil
		d.wifi_signal = nil
		d.wifi_frequency = nil
		d.wifi_channel = nil
		d.wifi_band = nil
	end
	write_json(STATE, devices)
end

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
        local function collect_family(cmd)
                run_lines(cmd, function(line)
                        local ip = line:match("^(%S+)")
                        local devmac = line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)")
                        local mac = lower(devmac or "")
                        local state = (line:match("%s+(%u+)%s*$") or ""):upper()
                        local is_router = line:match("%srouter%s") ~= nil or line:match("%srouter$") ~= nil
                        -- Ignore incomplete/failed entries and router advertisements.
                        -- Only br-lan neighbours are LAN clients; WAN gateway entries
                        -- must never become ordinary terminal records.
                        if valid_mac(mac) and ip and state ~= "FAILED" and not is_router then
                                local d = ensure(mac)
                                if d then
                                        set_device_ip(d, ip)
                                        if state == "REACHABLE" or state == "DELAY" or
                                                state == "PROBE" or state == "PERMANENT" or state == "NOARP" then
                                                observed[mac] = true
                                                if d.source ~= "wifi" then d.source = "neighbor" end
                                        end
                                end
                        end
                end)
        end
        collect_family("ip -4 neigh show dev br-lan")
        collect_family("ip -6 neigh show dev br-lan")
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

local function refresh(conn, suppress_events)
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
				d.session_start = t
				if not suppress_events then
					d.last_online = t
					append_event({ mac = mac, ip = d.ip, hostname = d.hostname,
						type = "online", timestamp = t, time_str = os.date("%Y-%m-%d %H:%M:%S", t) })
				end
			end
		elseif d.online then
			-- Neighbour observations can be intermittent. Keep a short grace window.
			if d.last_seen > 0 and t - d.last_seen >= cfg.grace then
				d.online = false
				local duration = d.session_start > 0 and (t - d.session_start) or 0
				if not suppress_events then
					d.last_offline = t
					append_event({ mac = mac, ip = d.ip, hostname = d.hostname,
						type = "offline", timestamp = t, duration = duration,
						time_str = os.date("%Y-%m-%d %H:%M:%S", t) })
				end
				d.session_start = 0
			end
		end
	end
	write_json(STATE, devices)
end

local function sorted_devices()
	local out = {}
	for _, d in pairs(devices) do
		local item = {}
		for k, v in pairs(d) do item[k] = v end
		local profile = profile_for_mac(d.mac)
		if profile then
			item.device_id = profile.id
			item.display_name = profile.name
			item.device_type = profile.type
			item.device_notes = profile.notes
			item.device_room = profile.room
		end
		out[#out + 1] = item
	end
	table.sort(out, function(a,b)
		if a.online ~= b.online then return a.online end
		return (a.hostname ~= "" and a.hostname or a.mac) < (b.hostname ~= "" and b.hostname or b.mac)
	end)
	return out
end

local timer, wifi_timer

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
		profiles = {
			function(req, msg)
				conn:reply(req, { profiles = profiles })
			end, {}
		},
		save_profile = {
			function(req, msg)
				msg = msg or {}
				local name = clean_text(msg.name, 80)
				if name == "" then conn:reply(req, { ok = false, error = "设备名称不能为空" }); return end
				local id = clean_text(msg.id, 80)
				if id == "" then id = tostring(now()) .. "-" .. tostring(math.random(1000, 9999)) end
				local allowed = { phone=true, computer=true, tablet=true, tv=true, game=true, camera=true, monitor=true, aircon=true, plug=true, modem=true, router=true, ap=true, switch=true, other=true }
				local dtype = clean_text(msg.type, 24)
				if not allowed[dtype] then dtype = "other" end
				local item = { id=id, name=name, type=dtype,
					notes=clean_text(msg.notes, 500), room=clean_text(msg.room, 80), macs={},
					ipv4=is_ipv4(clean_text(msg.ipv4, 32)) and clean_text(msg.ipv4, 32) or "",
					updated_at=now() }
				local seen = {}
				for token in (clean_text(msg.macs, 1024) .. ","):gmatch("(.-),") do
					local mac = lower(token:match("^%s*(.-)%s*$") or "")
					if valid_mac(mac) and not seen[mac] then
						seen[mac] = true
						item.macs[#item.macs + 1] = mac
					end
				end
				for i, old in ipairs(profiles) do
					if old.id == id then profiles[i] = item; item = nil; break end
				end
				if item then profiles[#profiles + 1] = item end
				-- A MAC can belong to only one managed identity. The newest save wins.
				for _, profile in ipairs(profiles) do
					if profile.id ~= id then
						local kept = {}
						for _, mac in ipairs(profile.macs or {}) do if not seen[mac] then kept[#kept + 1] = mac end end
						profile.macs = kept
					end
				end
				if not write_json(PROFILES_FILE, profiles) then
					conn:reply(req, { ok = false, error = "设备资料保存失败" }); return
				end
				conn:reply(req, { ok = true, profiles = profiles })
			end, { id=ubus.STRING, name=ubus.STRING, type=ubus.STRING, notes=ubus.STRING,
				room=ubus.STRING, macs=ubus.STRING, ipv4=ubus.STRING }
		},
		delete_profile = {
			function(req, msg)
				local id = clean_text(msg and msg.id, 80)
				local kept = {}
				for _, profile in ipairs(profiles) do if profile.id ~= id then kept[#kept + 1] = profile end end
				profiles = kept
				local ok = write_json(PROFILES_FILE, profiles)
				conn:reply(req, { ok = ok, profiles = profiles })
			end, { id=ubus.STRING }
		},
		summary = {
			function(req, msg)
				local total, online = 0, 0
				for _, d in pairs(devices) do total = total + 1; if d.online then online = online + 1 end end
				conn:reply(req, { total = total, online = online, offline = total - online })
			end, {}
		},
		get_mode = {
			function(req, msg)
				conn:reply(req, { mode = cfg.mode, poll_interval = cfg.poll })
			end, {}
		},
		-- Keep the old method name as a compatibility alias for older frontends.
		mode = {
			function(req, msg)
				conn:reply(req, { mode = cfg.mode, poll_interval = cfg.poll })
			end, {}
		},
		set_mode = {
			function(req, msg)
				local mode = msg and msg.mode
				if mode ~= "off" and mode ~= "basic" and mode ~= "full" then
					conn:reply(req, { ok = false, error = "invalid mode" }); return
				end
				if mode == cfg.mode then
					conn:reply(req, { ok = true, mode = cfg.mode, poll_interval = cfg.poll }); return
				end

				-- The mode value is strictly whitelisted above, so it is safe to pass
				-- to UCI. Accept both Lua 5.1 and newer os.execute return conventions.
				local a, b, c = os.execute("uci set terminal-manager.main.collection_mode='" .. mode .. "' && uci commit terminal-manager")
				local saved = (type(a) == "number" and a == 0) or (a == true and (c == nil or c == 0))
				if not saved then
					conn:reply(req, { ok = false, error = "config write failed" }); return
				end

				cfg.mode = mode
				cfg.poll = mode == "basic" and 20 or (mode == "full" and 5 or 0)

				-- Stop both loops before changing their schedule. The regular device
				-- poll remains responsible for online/history; the Wi-Fi sampler only
				-- runs in full mode.
				if timer then timer:cancel() end
				if wifi_timer then wifi_timer:cancel() end
				wifi_samples = {}

				if mode == "basic" then
					-- Do not display stale Wi-Fi/rate values as if they were collected
					-- in basic mode. Keep the device list and traffic snapshot intact.
					for _, d in pairs(devices) do
						d.upload_rate = nil
						d.download_rate = nil
						d.wifi_signal = nil
						d.wifi_frequency = nil
						d.wifi_channel = nil
						d.wifi_band = nil
					end
					write_json(STATE, devices)
				end

				if mode ~= "off" then
					-- Reconcile current state without creating false online/offline
					-- events for the time during which collection was paused/switched.
					refresh(conn, true)
					timer:set(cfg.poll * 1000)
					if mode == "full" then wifi_timer:set(1000) end
				end

				conn:reply(req, { ok = true, mode = cfg.mode, poll_interval = cfg.poll })
			end, { mode = ubus.STRING }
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

local function tick()
	if cfg.mode == "off" then return end
	refresh(conn)
	-- Basic: 20 seconds. Full: 5 seconds.
	timer:set(cfg.poll * 1000)
end

local function wifi_tick()
	if cfg.mode ~= "full" then return end
	sample_wifi_metrics(conn)
	wifi_timer:set(5000)
end

timer = uloop.timer(tick, 1000)
wifi_timer = uloop.timer(wifi_tick, 1500)
if cfg.mode ~= "off" then
	timer:set(1000)
	if cfg.mode == "full" then wifi_timer:set(1500) end
end
uloop.run()
conn:close()
