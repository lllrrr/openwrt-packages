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
local TRAFFIC_FILE = DATA_DIR .. "/traffic.json"
local TRAFFIC_RETENTION_DAYS = 10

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
-- Persistent traffic accounting. nlbwmon remains the source counter; this
-- layer stores sampled deltas so daily totals survive daemon/router restarts.
local traffic_store = { devices = {} }
local traffic_dirty = false
local traffic_last_save = 0
local function load_traffic_store()
        local saved = read_json(TRAFFIC_FILE)
        if type(saved) == "table" and type(saved.devices) == "table" then
                traffic_store = saved
        end
end
load_traffic_store()
local function local_day(ts) return os.date("%Y-%m-%d", ts or now()) end
local function local_month(ts) return os.date("%Y-%m", ts or now()) end
local function prune_traffic(entry, day)
        local days = {}
        for key in pairs(entry.daily or {}) do days[#days + 1] = key end
        table.sort(days)
        while #days > TRAFFIC_RETENTION_DAYS do
                local old = table.remove(days, 1)
                entry.daily[old] = nil
        end
end
local function save_traffic_store(force)
        local t = now()
        if traffic_dirty and (force or t - traffic_last_save >= 60) then
                if write_json(TRAFFIC_FILE, traffic_store) then
                        traffic_dirty = false
                        traffic_last_save = t
                end
        end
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

local function ipv6_kind(ip)
        ip = lower(ip or ""):gsub("%%.*$", "")
        -- Never show link-local, unspecified, loopback or multicast addresses.
        if ip:match("^fe[89ab][0-9a-f]:") or ip == "::" or ip == "::1" or ip:match("^ff") then
                return nil
        end
        -- Unique-local addresses (fc00::/7) are LAN-only addresses.
        if ip:match("^f[cd][0-9a-f][0-9a-f]:") then
                return "ula"
        end
        return "global"
end

local function ipv6_is_eui64(ip)
        -- Detect the inserted ff:fe marker in the lower 64-bit interface ID.
        -- Example: 9805:f1ff:fee7:f579 -> 9805f1fffee7f579.
        local tail = lower(ip or ""):match("(%x%x%x%x:%x%x%x%x:%x%x%x%x:%x%x%x%x)$")
        if not tail then return false end
        local compact = tail:gsub(":", "")
        return compact:sub(7, 10) == "fffe"
end

local function ipv6_state_rank(state)
        -- Prefer recently confirmed neighbours. STALE is retained only as a
        -- last-resort display candidate because it is cached, not proof of use.
        local ranks = { REACHABLE = 5, DELAY = 4, PROBE = 3, STALE = 1 }
        return ranks[state or ""] or 0
end

local function add_ipv6_candidate(candidates, mac, ip, state)
        if type(ip) ~= "string" or not ip:find(":", 1, true) then return end
        ip = lower(ip):gsub("%%.*$", "")
        local kind = ipv6_kind(ip)
        if not kind then return end
        local bucket = candidates[mac]
        if not bucket then
                bucket = { stable = {}, global = {}, ula = {} }
                candidates[mac] = bucket
        end
        local list = kind == "ula" and bucket.ula or
                (ipv6_is_eui64(ip) and bucket.stable or bucket.global)
        for _, item in ipairs(list) do
                if item.ip == ip then
                        if ipv6_state_rank(state) > ipv6_state_rank(item.state) then item.state = state end
                        return
                end
        end
        list[#list + 1] = { ip = ip, state = state or "" }
end

local function select_ipv6_candidates(d, bucket)
        if type(d) ~= "table" then return end
        local function best(list)
                table.sort(list, function(a, b)
                        local ar, br = ipv6_state_rank(a.state), ipv6_state_rank(b.state)
                        if ar ~= br then return ar > br end
                        return a.ip < b.ip
                end)
                return list[1] and list[1].ip or nil
        end
        d.ipv6 = {}
        -- At most: one MAC-derived stable global address, one other global
        -- (normally privacy) address, and one ULA. Old addresses are not
        -- carried forward from the previous refresh.
        local stable = best(bucket.stable)
        local global = best(bucket.global)
        local ula = best(bucket.ula)
        if stable then d.ipv6[#d.ipv6 + 1] = stable end
        if global then d.ipv6[#d.ipv6 + 1] = global end
        if ula then d.ipv6[#d.ipv6 + 1] = ula end
end

-- Legacy state migration helper. Runtime refresh replaces this cache with
-- the bounded candidate selection above, so this cannot accumulate history.
local function add_ipv6(d, ip)
        if type(ip) ~= "string" or not ipv6_kind(ip) then return end
        ip = lower(ip):gsub("%%.*$", "")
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

-- MACs explicitly removed by the user stay unassigned until manually added again.
local IGNORED_MACS_FILE = DATA_DIR .. "/ignored-macs.json"
local ignored_macs = {}
local ignored_saved = read_json(IGNORED_MACS_FILE)
if type(ignored_saved) == "table" then
        for _, mac in ipairs(ignored_saved) do
                if valid_mac(lower(mac)) then ignored_macs[lower(mac)] = true end
        end
end

local function save_ignored_macs()
        local out = {}
        for mac in pairs(ignored_macs) do out[#out + 1] = mac end
        table.sort(out)
        return write_json(IGNORED_MACS_FILE, out)
end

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

-- Stable identity IDs are generated by the plugin and persisted independently
-- from the volatile scan cache. Existing profile IDs are kept unchanged.
local ID_SEQUENCE_FILE = DATA_DIR .. "/device-id-seq"
local function write_id_sequence(n)
        local tmp = ID_SEQUENCE_FILE .. ".tmp"
        local f = io.open(tmp, "w")
        if not f then
                io.stderr:write("terminal-manager: cannot write device ID sequence\n")
                return false
        end
        f:write(tostring(n), "\n")
        f:close()
        local ok = os.rename(tmp, ID_SEQUENCE_FILE)
        if not ok then os.remove(tmp) end
        return ok
end

local function read_id_sequence()
        local f = io.open(ID_SEQUENCE_FILE, "r")
        local n = f and tonumber(f:read("*a")) or 0
        if f then f:close() end
        n = math.max(0, math.floor(n or 0))
        for _, profile in ipairs(profiles) do
                local value = tonumber(tostring(profile.id or ""):match("^DEV%-(%d+)$")) or 0
                if value > n then n = value end
        end
        -- Create the sequence file on first boot, and repair it if it lags profiles.
        write_id_sequence(n)
        return n
end
local id_sequence = read_id_sequence()

local function next_device_id()
        id_sequence = id_sequence + 1
        if not write_id_sequence(id_sequence) then
                id_sequence = id_sequence - 1
                return nil
        end
        return string.format("DEV-%06d", id_sequence)
end

local function refresh_auto_profile_names()
        local changed = false
        for _, profile in ipairs(profiles) do
                if profile.auto_created == true then
                        for _, mac in ipairs(profile.macs or {}) do
                                local d = devices[lower(mac)]
                                if d and type(d.hostname) == "string" and d.hostname ~= "" and d.hostname ~= "*" then
                                        local name = clean_text(d.hostname, 80)
                                        if name ~= "" and profile.name ~= name then
                                                profile.name = name
                                                profile.updated_at = now()
                                                changed = true
                                        end
                                        if is_ipv4(d.ipv4 or "") and profile.ipv4 ~= d.ipv4 then
                                                profile.ipv4 = d.ipv4
                                                changed = true
                                        end
                                        break
                                end
                        end
                end
        end
        if changed then write_json(PROFILES_FILE, profiles) end
end

local function ensure_profile_identities()
        local changed = false
        for key, d in pairs(devices) do
                if type(d) == "table" then
                        local mac = valid_mac(lower(d.mac or "")) and lower(d.mac) or lower(tostring(key))
                        if valid_mac(mac) and not profile_for_mac(mac) and not ignored_macs[mac] then
                                -- Do not turn anonymous stale router/neighbour entries into user devices.
                                local has_identity_evidence = d.online == true
                                        or (tonumber(d.last_seen) or 0) > 0
                                        or (type(d.hostname) == "string" and d.hostname ~= "" and d.hostname ~= "*")
                                        or (type(d.ipv4) == "string" and d.ipv4 ~= "")
                                        or (type(d.ip) == "string" and is_ipv4(d.ip))
                                if has_identity_evidence then
                                        local suffix = mac:gsub(":", ""):sub(-4):upper()
                                        local name = clean_text(d.hostname, 80)
                                        if name == "" or name == "*" then name = "新设备-" .. suffix end
                                        local id = next_device_id()
                                        if id then
                                                profiles[#profiles + 1] = {
                                                        id = id,
                                                        name = name,
                                                        type = "other",
                                                        notes = "",
                                                        room = "",
                                                        macs = { mac },
                                                        ipv4 = is_ipv4(d.ipv4 or "") and d.ipv4 or "",
                                                        created_at = now(),
                                                        updated_at = now(),
                                                        auto_created = true
                                                }
                                                changed = true
                                        end
                                end
                        end
                end
        end
        if changed and not write_json(PROFILES_FILE, profiles) then
                io.stderr:write("terminal-manager: failed to persist device profiles\n")
        end
end

-- Repair/create the persistent identity sequence as soon as the daemon loads.
write_id_sequence(id_sequence)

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
	-- dnsmasq lease format: expiry MAC IPv4 hostname client-id.
	-- MAC is the only identity key. Empty/"*" hostnames never erase a known name.
	run_lines("cat /tmp/dhcp.leases 2>/dev/null", function(line)
		local expiry, mac, ip, host = line:match("^(%S+)%s+(%S+)%s+(%S+)%s+(%S+)")
		mac = lower(mac or "")
		if valid_mac(mac) then
			local d = ensure(mac)
			if d then
				if ip and is_ipv4(ip) then set_device_ip(d, ip) end
				if host and host ~= "*" and host ~= "-" then
					host = clean_text(host, 80)
					if host ~= "" and host ~= "*" then
						d.hostname = host
						d.hostname_source = "dhcp"
						d.hostname_rank = 3
					end
				end
				d.lease_expiry = tonumber(expiry) or 0
				-- DHCP leases are identity metadata only. A retained lease does not
				-- prove that a terminal is currently connected or online.
				if d.source ~= "wifi" and d.source ~= "neighbor" then d.source = "dhcp" end
			end
		end
	end)
end

local function collect_bridge_macs(observed)
        local learned = {}
        -- Dynamic FDB entries on the main router's direct LAN ports are the
        -- primary online signal for wired devices. Downstream AP clients are
        -- intentionally not collected by this plugin.
        run_lines("bridge fdb show br br-lan 2>/dev/null", function(line)
                local mac, dev = line:match("^(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)%s+dev%s+(%S+)%s+master%s+br%-lan")
                mac = lower(mac or "")
                local direct_lan = dev and dev:match("^lan%d+$") and dev ~= "lan2"
                if valid_mac(mac) and direct_lan and
                        not line:match("%spermanent%s*$") and not line:match("%sself%s*$") then
                        learned[mac] = true
                        observed[mac] = true
                        local d = ensure(mac)
                        if d and d.source ~= "wifi" then d.source = "neighbor" end
                end
        end)
        return learned
end

local function collect_neigh(observed, learned)
        -- Dynamic FDB entries already establish wired online status. IPv4
        -- neighbours enrich the matching MAC with its address; REACHABLE/DELAY
        -- can also refresh the observation, while STALE remains metadata only.
        -- IPv6 neighbours are address metadata and never establish online status.
        run_lines("ip -4 neigh show dev br-lan", function(line)
                local ip = line:match("^(%S+)")
                local devmac = line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)")
                local mac = lower(devmac or "")
                local state = (line:match("%s+(%u+)%s*$") or ""):upper()
                local is_router = line:match("%srouter%s") ~= nil or line:match("%srouter$") ~= nil
                if valid_mac(mac) and ip and is_ipv4(ip) and not is_router then
                        local d = ensure(mac)
                        if d then
                                set_device_ip(d, ip)
                                if learned[mac] and (state == "REACHABLE" or state == "DELAY") then
                                        observed[mac] = true
                                        if d.source ~= "wifi" then d.source = "neighbor" end
                                end
                        end
                end
        end)

        -- Collect IPv6 candidates by MAC, then select a compact representative
        -- set. The kernel neighbour table can retain many STALE privacy addresses;
        -- never append all of them to the device record.
        local ipv6_candidates = {}
        run_lines("ip -6 neigh show", function(line)
                local ip = line:match("^(%S+)")
                local devmac = line:match("lladdr%s+(%x%x:%x%x:%x%x:%x%x:%x%x:%x%x)")
                local mac = lower(devmac or "")
                -- The kernel may mark a neighbour as a router; that flag alone
                -- does not make its address invalid for display.
                local state = (line:match("%s+(%u+)%s*$") or ""):upper()
                local bad_state = state == "FAILED" or state == "INCOMPLETE" or state == "NOARP"
                -- Keep only LAN-side neighbour entries; ignore WAN neighbours.
                local dev = line:match("%sdev%s+(%S+)") or ""
                local lan_side = dev == "br-lan" or dev:match("^lan%d+$") or dev:match("^eth%d+$")
                if valid_mac(mac) and ip and ip:find(":", 1, true) and
                        lan_side and not bad_state then
                        add_ipv6_candidate(ipv6_candidates, mac, ip, state)
                end
        end)
        for mac, bucket in pairs(ipv6_candidates) do
                local d = ensure(mac)
                if d then select_ipv6_candidates(d, bucket) end
        end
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
				if valid_mac(mac) and type(info) == "table" and
                                        info.assoc == true and info.authorized == true then
					local d = ensure(mac)
					if d then
						observed[mac] = true
						-- hostapd provides association state, not a reliable hostname.
						-- Do not overwrite a DHCP hostname with stale Wi-Fi metadata.
						d.source = "wifi"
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

	-- Drop every stale hostapd sample, even if discovery has already changed
	-- the device source from "wifi" to "neighbor" or "bridge". Otherwise a
	-- former Wi-Fi sample can remain forever and make collect_traffic() skip
	-- nlbwmon rate calculation for a wired device.
	for mac, d in pairs(devices) do
		if not current[mac] then
			if d.source == "wifi" then
				d.download_rate = 0
				d.upload_rate = 0
			end
			d.wifi_signal = nil
			d.wifi_frequency = nil
			d.wifi_channel = nil
			d.wifi_band = nil
			wifi_samples[mac] = nil
		end
	end
end


-- nlbwmon counters are cumulative per MAC. Sample their deltas to provide
-- an approximate live rate for wired clients as well as cumulative totals.
-- rx_bytes = download, tx_bytes = upload. Updates may arrive in bursts.
local traffic_samples = {}

local function collect_traffic()
        for _, d in pairs(devices) do
                d.traffic_available = false
                d.download_bytes = nil
                d.upload_bytes = nil
                d.total_bytes = nil
                d.download_rate = nil
                d.upload_rate = nil
        end

        local p = io.popen("/usr/sbin/nlbw -c json 2>/dev/null")
        if not p then return end
        local raw = p:read("*a")
        p:close()
        local report = decode(raw)
        if type(report) ~= "table" or type(report.columns) ~= "table"
                or type(report.data) ~= "table" then return end

        local col = {}
        for i, name in ipairs(report.columns) do col[name] = i end
        local mac_i, rx_i, tx_i = col.mac, col.rx_bytes, col.tx_bytes
        if not mac_i or not rx_i or not tx_i then return end

        local totals = {}
        for _, row in ipairs(report.data) do
                if type(row) == "table" then
                        local mac = lower(row[mac_i] or "")
                        if valid_mac(mac) then
                                local rx = math.max(0, tonumber(row[rx_i]) or 0)
                                local tx = math.max(0, tonumber(row[tx_i]) or 0)
                                local total = totals[mac] or { download = 0, upload = 0 }
                                total.download = total.download + rx
                                total.upload = total.upload + tx
                                totals[mac] = total
                        end
                end
        end

        -- Convert nlbwmon counter changes into durable per-device increments.
        -- A counter decrease is treated as a counter reset: start a new baseline
        -- without adding the post-reset value, avoiding false traffic spikes.
        local day, month = local_day(), local_month()
        for mac, total in pairs(totals) do
                local entry = traffic_store.devices[mac]
                local is_new = entry == nil
                if is_new then
                        -- Seed cumulative totals from the current nlbwmon snapshot;
                        -- do not mislabel pre-install traffic as today's increment.
                        entry = { all = { download = total.download, upload = total.upload }, daily = {}, monthly = {}, last = nil }
                end
                entry.all = entry.all or { download = 0, upload = 0 }
                entry.daily = entry.daily or {}; entry.monthly = entry.monthly or {}
                local previous = entry.last
                local delta_down, delta_up = 0, 0
                if previous and total.download >= (tonumber(previous.download) or 0)
                        and total.upload >= (tonumber(previous.upload) or 0) then
                        delta_down = total.download - (tonumber(previous.download) or 0)
                        delta_up = total.upload - (tonumber(previous.upload) or 0)
                end
                entry.last = { download = total.download, upload = total.upload, time = now() }
                entry.all.download = (tonumber(entry.all.download) or 0) + delta_down
                entry.all.upload = (tonumber(entry.all.upload) or 0) + delta_up
                local daily = entry.daily[day] or { download = 0, upload = 0 }
                daily.download = daily.download + delta_down; daily.upload = daily.upload + delta_up
                entry.daily[day] = daily
                local monthly = entry.monthly[month] or { download = 0, upload = 0 }
                monthly.download = monthly.download + delta_down; monthly.upload = monthly.upload + delta_up
                entry.monthly[month] = monthly
                prune_traffic(entry, day)
                -- Keep 24 monthly buckets; daily detail retention is independent.
                local months = {}; for key in pairs(entry.monthly) do months[#months + 1] = key end
                table.sort(months); while #months > 24 do entry.monthly[table.remove(months, 1)] = nil end
                traffic_store.devices[mac] = entry
                traffic_dirty = true
                local d = devices[mac]
                if d then
                        d.traffic_available = true
                        d.download_bytes = entry.all.download
                        d.upload_bytes = entry.all.upload
                        d.total_bytes = d.download_bytes + d.upload_bytes
                        d.today_download_bytes = daily.download
                        d.today_upload_bytes = daily.upload
                        d.month_download_bytes = monthly.download
                        d.month_upload_bytes = monthly.upload
                        local yesterday = entry.daily[local_day(now() - 86400)] or { download = 0, upload = 0 }
                        d.yesterday_download_bytes = yesterday.download or 0
                        d.yesterday_upload_bytes = yesterday.upload or 0
                end
        end
        -- Include known devices with no current nlbwmon row; their counters remain.
        for mac, d in pairs(devices) do
                local entry = traffic_store.devices[mac]
                if entry then
                        local daily = entry.daily and entry.daily[day] or { download = 0, upload = 0 }
                        local monthly = entry.monthly and entry.monthly[month] or { download = 0, upload = 0 }
                        d.traffic_available = true
                        d.download_bytes = tonumber(entry.all.download) or 0
                        d.upload_bytes = tonumber(entry.all.upload) or 0
                        d.total_bytes = d.download_bytes + d.upload_bytes
                        d.today_download_bytes = daily.download or 0
                        d.today_upload_bytes = daily.upload or 0
                        d.month_download_bytes = monthly.download or 0
                        d.month_upload_bytes = monthly.upload or 0
                        local yesterday = entry.daily[local_day(now() - 86400)] or { download = 0, upload = 0 }
                        d.yesterday_download_bytes = yesterday.download or 0
                        d.yesterday_upload_bytes = yesterday.upload or 0
                end
        end
        save_traffic_store(false)

        -- nlbwmon is the common rate source for every MAC. Do not suppress it
        -- merely because hostapd has a sample for that MAC: stale or overlapping
        -- hostapd associations can otherwise leave a wired device without rates.
        -- The nlbwmon counters are cumulative, so calculate byte deltas per poll.
        local t = now()
        for key, d in pairs(devices) do
                local mac = lower(d.mac or key or "")
                local total = totals[mac] or { download = 0, upload = 0 }
                local previous = traffic_samples[mac]
                local elapsed = previous and (t - previous.time) or 0
                if previous and elapsed > 0
                        and total.download >= previous.download
                        and total.upload >= previous.upload then
                        d.download_rate = math.floor((total.download - previous.download) / elapsed + 0.5)
                        d.upload_rate = math.floor((total.upload - previous.upload) / elapsed + 0.5)
                else
                        -- First sample, same-second refresh, or counter reset.
                        d.download_rate, d.upload_rate = 0, 0
                end
                traffic_samples[mac] = {
                        download = total.download,
                        upload = total.upload,
                        time = t
                }
                -- A valid nlbwmon snapshot exists even for an idle device.
                d.traffic_available = true
                d.download_bytes = d.download_bytes or total.download
                d.upload_bytes = d.upload_bytes or total.upload
                d.total_bytes = d.download_bytes + d.upload_bytes
        end
end

local function refresh(conn, suppress_events)
	local observed = {}
        -- IPv6 is a snapshot of the current LAN neighbour table, not history.
        -- Clear the previous scan before rebuilding it so expired/privacy
        -- addresses cannot accumulate in the volatile state file.
        for _, d in pairs(devices) do
                if type(d) == "table" then
                        d.ipv6 = {}
                        d.ip = d.ipv4 or ""
                end
        end
	collect_leases(observed)
        local learned = collect_bridge_macs(observed)
	collect_neigh(observed, learned)
        for _, d in pairs(devices) do
                if type(d) == "table" then d.ip = d.ipv4 or (d.ipv6 and d.ipv6[1]) or "" end
        end
	collect_wifi(conn, observed)
	collect_traffic()
	refresh_auto_profile_names()
        -- Every discovered MAC receives a persistent identity. A changed random
        -- MAC is never auto-merged; the UI offers a candidate for manual approval.
        ensure_profile_identities()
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
			if d.last_seen > 0 and t - d.last_seen >= math.min(cfg.grace, 15) then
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

-- Per-managed-device shaping. Download is shaped on br-lan egress (dst MAC);
-- upload is redirected from br-lan ingress to IFB and shaped by source MAC.
local limit_runtime = { available = false, message = "尚未初始化" }
local limit_signature = ""
local limit_bridge = "br-lan"
local function apply_device_limits(force)
        local active = {}
        for _, profile in ipairs(profiles) do
                local lim = type(profile.limits) == "table" and profile.limits or {}
                local down = math.max(0, math.min(tonumber(lim.download) or 0, 10000))
                local up = math.max(0, math.min(tonumber(lim.upload) or 0, 10000))
                if lim.enabled == true and (down > 0 or up > 0) then
                        for _, mac in ipairs(profile.macs or {}) do
                                mac = lower(mac)
                                if valid_mac(mac) then active[#active + 1] = { mac=mac, down=down, up=up } end
                        end
                end
        end
        table.sort(active, function(a,b) return a.mac < b.mac end)
        local parts = {}
        for _, v in ipairs(active) do parts[#parts+1] = v.mac .. ":" .. v.down .. ":" .. v.up end
        local signature = table.concat(parts, ";")
        if not force and signature == limit_signature then return end
        if #active == 0 then
                -- Remove only qdiscs installed by this plugin; never disturb SQM/CAKE/QoS.
                os.execute("tc qdisc show dev " .. limit_bridge .. " 2>/dev/null | grep -q 'htb 1:' && tc qdisc del dev " .. limit_bridge .. " root 2>/dev/null")
                local ports = io.popen("ip -o link show master " .. limit_bridge .. " 2>/dev/null | awk -F': ' '{print $2}' | cut -d@ -f1")
                if ports then
                        for port in ports:lines() do
                                if port:match("^[%w_.%-]+$") then
                                        os.execute("tc filter show dev " .. port .. " parent ffff: 2>/dev/null | grep -q 'ifb-tm' && tc qdisc del dev " .. port .. " ingress 2>/dev/null")
                                end
                        end
                        ports:close()
                end
                os.execute("tc qdisc show dev ifb-tm 2>/dev/null | grep -q 'htb 2:' && tc qdisc del dev ifb-tm root 2>/dev/null")
                os.execute("ip link set ifb-tm down 2>/dev/null")
                limit_signature = signature
                limit_runtime = { available = true, message = "当前没有启用中的设备限速规则", active = 0 }
                return
        end
        local bridge = "br-lan"
        local f = io.popen("ip -o link show type bridge 2>/dev/null | sed -n '1{s/^[0-9]*: \\([^:@]*\\).*/\\1/p;}'")
        if f then local found = f:read("*l"); f:close(); if found and found:match("^[%w_.%-]+$") then bridge = found end end
        limit_bridge = bridge
        local check = os.execute("command -v tc >/dev/null 2>&1 && command -v ip >/dev/null 2>&1")
        if not (check == true or check == 0) then
                limit_runtime = { available = false, message = "缺少 tc 或 ip 命令，请安装完整 tc 工具" }; return
        end
        local a = os.execute("ip link show ifb-tm >/dev/null 2>&1 || (modprobe ifb 2>/dev/null; ip link add ifb-tm type ifb)")
        if not (a == true or a == 0) then limit_runtime = { available=false, message="无法创建 IFB 虚拟网卡，请确认内核支持 ifb" }; return end
        os.execute("ip link set ifb-tm up 2>/dev/null")
        local root_check = io.popen("tc qdisc show dev " .. bridge .. " 2>/dev/null")
        local qdiscs = root_check and root_check:read("*a") or ""
        if root_check then root_check:close() end
        if qdiscs:match("qdisc%s+[%w_]+%s+root") and not qdiscs:match("qdisc%s+noqueue%s+0:%s+root") and not qdiscs:match("qdisc%s+htb%s+1:%s+root") then
                limit_runtime = { available=false, message="检测到 " .. bridge .. " 已有流量队列（可能是 SQM/QoS），为避免冲突，本插件没有覆盖它" }; return
        end
        local ports = {}
        local pf = io.popen("ip -o link show master " .. bridge .. " 2>/dev/null | awk -F': ' '{print $2}' | cut -d@ -f1")
        if pf then
                for port in pf:lines() do
                        if port:match("^[%w_.%-]+$") then ports[#ports+1] = port end
                end
                pf:close()
        end
        if #ports == 0 then limit_runtime = { available=false, message="没有找到 br-lan 下的 LAN/Wi-Fi 接口，无法安全启用上传限速" }; return end
        for _, port in ipairs(ports) do
                local q = io.popen("tc qdisc show dev " .. port .. " 2>/dev/null")
                local info = q and q:read("*a") or ""
                if q then q:close() end
                if info:match("qdisc%s+ingress") then
                        local fcheck = io.popen("tc filter show dev " .. port .. " parent ffff: 2>/dev/null | grep -q ifb-tm; echo $? ")
                        local ours = fcheck and fcheck:read("*l") == "0"
                        if fcheck then fcheck:close() end
                        if not ours then limit_runtime = { available=false, message="检测到接口 " .. port .. " 已有 ingress 流量规则，为避免冲突，本插件没有覆盖它" }; return end
                end
        end
        local ok = os.execute("tc qdisc replace dev " .. bridge .. " root handle 1: htb default 999 2>/dev/null && tc class replace dev " .. bridge .. " parent 1: classid 1:1 htb rate 100gbit && tc class replace dev " .. bridge .. " parent 1:1 classid 1:999 htb rate 100gbit && tc qdisc replace dev ifb-tm root handle 2: htb default 999 && tc class replace dev ifb-tm parent 2: classid 2:1 htb rate 100gbit && tc class replace dev ifb-tm parent 2:1 classid 2:999 htb rate 100gbit")
        if not (ok == true or ok == 0) then limit_runtime = { available=false, message="tc 初始化失败；可能缺少 HTB / IFB 模块" }; return end
        for _, port in ipairs(ports) do
                local ingress_ok = os.execute("tc qdisc replace dev " .. port .. " handle ffff: ingress && tc filter replace dev " .. port .. " parent ffff: protocol all prio 10 u32 match u32 0 0 action mirred egress redirect dev ifb-tm")
                if not (ingress_ok == true or ingress_ok == 0) then limit_runtime = { available=false, message="接口 " .. port .. " 上传限速初始化失败，可能缺少 ingress / mirred 模块" }; return end
        end
        local count = 0
        for i, v in ipairs(active) do
                local classid = 100 + i
                local c = string.format("%x", classid)
                local cmd = "true"
                if v.down > 0 then
                        cmd = cmd .. " && tc class replace dev " .. bridge .. " parent 1:1 classid 1:" .. c .. " htb rate " .. v.down .. "mbit ceil " .. v.down .. "mbit && tc filter replace dev " .. bridge .. " parent 1: protocol all prio " .. i .. " flower dst_mac " .. v.mac .. " classid 1:" .. c
                end
                if v.up > 0 then
                        cmd = cmd .. " && tc class replace dev ifb-tm parent 2:1 classid 2:" .. c .. " htb rate " .. v.up .. "mbit ceil " .. v.up .. "mbit && tc filter replace dev ifb-tm parent 2: protocol all prio " .. i .. " flower src_mac " .. v.mac .. " classid 2:" .. c
                end
                local r = os.execute(cmd)
                if r == true or r == 0 then count = count + 1 end
        end
        limit_signature = signature
        limit_runtime = { available = count == #active, message = count == #active and "限速规则已下发" or "部分限速规则下发失败，请检查 tc flower 支持", active = count }
end

local conn = ubus.connect()
if not conn then
	io.stderr:write("terminal-manager: unable to connect to ubus\n")
	os.exit(1)
end
uloop.init()
apply_device_limits(true)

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
				if id == "" then id = next_device_id() end
                if not id or id == "" then conn:reply(req, { ok = false, error = "设备 ID 生成失败，请检查 /etc/terminal-manager 写入权限" }); return end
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
					if old.id == id then item.limits = old.limits; profiles[i] = item; item = nil; break end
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
                                for mac in pairs(seen) do ignored_macs[mac] = nil end
                                save_ignored_macs()
				apply_device_limits(true)
				conn:reply(req, { ok = true, profiles = profiles })
			end, { id=ubus.STRING, name=ubus.STRING, type=ubus.STRING, notes=ubus.STRING,
				room=ubus.STRING, macs=ubus.STRING, ipv4=ubus.STRING }
		},
		merge_profiles = {
			function(req, msg)
				local source_id = clean_text(msg and msg.source_id, 80)
				local target_id = clean_text(msg and msg.target_id, 80)
				if source_id == "" or target_id == "" or source_id == target_id then
					conn:reply(req, { ok = false, error = "无效的设备合并请求" }); return
				end
				local source_index, target_index
				for i, profile in ipairs(profiles) do
					if profile.id == source_id then source_index = i end
					if profile.id == target_id then target_index = i end
				end
				if not source_index or not target_index then
					conn:reply(req, { ok = false, error = "设备资料不存在或已被修改" }); return
				end

				-- Build a separate candidate list; live state is untouched until save succeeds.
				local next_profiles = {}
				local source = profiles[source_index]
				local target = {}
				for k, v in pairs(profiles[target_index]) do target[k] = v end
				target.macs = {}
				local seen = {}
				local function add_mac(mac)
					mac = lower(mac)
					if valid_mac(mac) and not seen[mac] then
						seen[mac] = true
						target.macs[#target.macs + 1] = mac
					end
				end
				for _, mac in ipairs(profiles[target_index].macs or {}) do add_mac(mac) end
				for _, mac in ipairs(source.macs or {}) do add_mac(mac) end
				if (target.notes or "") == "" then target.notes = source.notes or "" end
				if (target.room or "") == "" then target.room = source.room or "" end
				if (target.ipv4 or "") == "" then target.ipv4 = source.ipv4 or "" end
                                local tl = type(target.limits) == "table" and target.limits or {}
                                local sl = type(source.limits) == "table" and source.limits or {}
                                if tl.enabled == true or sl.enabled == true then
                                        local function strict_limit(a, b)
                                                a = tonumber(a) or 0; b = tonumber(b) or 0
                                                if a == 0 then return b end
                                                if b == 0 then return a end
                                                return math.min(a, b)
                                        end
                                        target.limits = { enabled=true, download=strict_limit(tl.download, sl.download), upload=strict_limit(tl.upload, sl.upload) }
                                end
				target.auto_created = (target.auto_created == true and source.auto_created == true) or nil
				target.updated_at = now()

				for i, profile in ipairs(profiles) do
					if i == target_index then
						next_profiles[#next_profiles + 1] = target
					elseif i ~= source_index then
						local copy = {}
						for k, v in pairs(profile) do copy[k] = v end
						local kept = {}
						for _, mac in ipairs(profile.macs or {}) do
							mac = lower(mac)
							if not seen[mac] then kept[#kept + 1] = mac end
						end
						copy.macs = kept
						next_profiles[#next_profiles + 1] = copy
					end
				end
				if not write_json(PROFILES_FILE, next_profiles) then
					conn:reply(req, { ok = false, error = "设备资料保存失败，原有资料未更改" }); return
				end
				profiles = next_profiles
                                apply_device_limits(true)
				for mac in pairs(seen) do ignored_macs[mac] = nil end
				save_ignored_macs()
				conn:reply(req, { ok = true, profiles = profiles, merged_id = target_id, merged_macs = #target.macs })
			end, { source_id = ubus.STRING, target_id = ubus.STRING }
		},
		delete_profile = {
			function(req, msg)
				local id = clean_text(msg and msg.id, 80)
                                local kept, removed = {}, nil
				for _, profile in ipairs(profiles) do
                                        if profile.id == id then removed = profile
                                        else kept[#kept + 1] = profile end
                                end
                                if removed then
                                        for _, mac in ipairs(removed.macs or {}) do
                                                if valid_mac(lower(mac)) then ignored_macs[lower(mac)] = true end
                                        end
                                end
                                local ignored_ok = save_ignored_macs()
                                local profiles_ok = write_json(PROFILES_FILE, kept)
                                if profiles_ok then profiles = kept; apply_device_limits(true) end
				conn:reply(req, { ok = profiles_ok and ignored_ok, profiles = profiles })
			end, { id=ubus.STRING }
		},
                get_limits = {
                        function(req, msg)
                                conn:reply(req, { profiles=profiles, runtime=limit_runtime })
                        end, {}
                },
                set_limits = {
                        function(req, msg)
                                local id = clean_text(msg and msg.id, 80)
                                local down = tonumber(msg and msg.download) or 0
                                local up = tonumber(msg and msg.upload) or 0
                                local enabled = msg and msg.enabled == true
                                if down < 0 or up < 0 or down > 10000 or up > 10000 then
                                        conn:reply(req, { ok=false, error="限速值必须在 0 到 10000 Mbps 之间" }); return
                                end
                                local found
                                local next_profiles = {}
                                for i, profile in ipairs(profiles) do
                                        local copy = {}
                                        for k,v in pairs(profile) do copy[k]=v end
                                        if profile.id == id then
                                                found = true
                                                copy.limits = { enabled=enabled, download=down, upload=up }
                                        end
                                        next_profiles[#next_profiles+1] = copy
                                end
                                if not found then conn:reply(req, {ok=false,error="设备资料不存在"}); return end
                                if not write_json(PROFILES_FILE, next_profiles) then conn:reply(req, {ok=false,error="限速配置保存失败"}); return end
                                profiles = next_profiles
                                apply_device_limits(true)
                                conn:reply(req, {ok=true, profiles=profiles, runtime=limit_runtime})
                        end, { id=ubus.STRING, download=ubus.INT32, upload=ubus.INT32, enabled=ubus.BOOLEAN }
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
	if cfg.mode == "off" then apply_device_limits(false); return end
        apply_device_limits(false)
	refresh(conn)
        save_traffic_store(false)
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
