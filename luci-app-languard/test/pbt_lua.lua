#!/usr/bin/env lua
-- test/pbt_lua.lua — Comprehensive Property-Based & Exhaustive Invariant Suite for Zora Core
--
-- Runs identically under:
--   1. Real OpenWrt Lua 5.1.5 (with real luci.jsonc, nixio, nixio.fs)
--   2. GitHub CI lua5.1 with /tmp/ci-lua shims
--
-- Pure Lua 5.1.5 syntax (zero bitwise operators, LF line endings, zero extra deps).
-- Uses an isolated /tmp/zora-pbt-<pid>-<seed> workspace and NEVER touches /etc/zora or kernel.
--
-- Env vars:
--   PBT_SEED=<int>  (default 20261226)
--   PBT_RUNS=<int>  (default 80)

package.path = "./root/usr/lib/lua/?.lua;./test/?.lua;" .. package.path .. ";/usr/lib/lua/?.lua"

local pbt = require "pbt_lib"
local jsonc = require "luci.jsonc"
local lsys = require "luci.sys"
local fs = require "nixio.fs"
local nixio = require "nixio"

local netm = require "zora.net"
local jsonm = require "zora.json"
local evlogm = require "zora.evlog"
local ntfm = require "zora.notify"
local sysm = require "zora.system"
local domm = require "zora.domains"
local feedsm = require "zora.feeds"
local dnslearn = require "zora.dnslearn"
local appsm = require "zora.apps"
local presetsm = require "zora.app_presets"
local trafficm = require "zora.traffic"
local presm = require "zora.presence"
local devappsm = require "zora.devapps"
local proxym = require "zora.proxy"
local utilm = require "zora.util"
local modm = require "zora.modules"

-- ---------- Isolated temp workspace & safe helpers ----------
local TMP = "/tmp/zora-pbt-" .. tostring(nixio.getpid()) .. "-" .. tostring(pbt.seed)
os.execute("rm -rf " .. jsonm.shq(TMP) .. " 2>/dev/null")
fs.mkdirr(TMP)

local function cleanup()
	os.execute("rm -rf " .. jsonm.shq(TMP) .. " 2>/dev/null")
end

local function mksub(name)
	local d = TMP .. "/" .. name
	fs.mkdirr(d)
	return d
end

local function read_all(path)
	local f = io.open(path, "rb")
	if not f then return nil end
	local raw = f:read("*a")
	f:close()
	return raw
end

local function write_all(path, content)
	local dir = path:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then fs.mkdirr(dir) end
	local f = io.open(path, "wb")
	if not f then return false end
	f:write(content)
	return f:close() ~= false
end

local function trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function deep_eq(a, b)
	if type(a) ~= type(b) then return false end
	if type(a) ~= "table" then return a == b end
	for k, v in pairs(a) do
		if not deep_eq(v, b[k]) then return false end
	end
	for k, v in pairs(b) do
		if not deep_eq(v, a[k]) then return false end
	end
	return true
end

local function with_sys_stub(exec_fn, call_fn, body)
	local orig_exec = lsys.exec
	local orig_call = lsys.call
	lsys.exec = exec_fn or function() return "" end
	lsys.call = call_fn or function() return 0 end
	local ok_run, r1, r2 = pcall(body)
	lsys.exec = orig_exec
	lsys.call = orig_call
	if not ok_run then error(r1) end
	return r1, r2
end

local function file_is_0644(path)
	local p = io.popen("ls -ld -- " .. jsonm.shq(path) .. " 2>/dev/null", "r")
	if not p then return false end
	local line = p:read("*l") or ""
	p:close()
	return line:match("^%-rw%-r%-%-r%-%-") ~= nil
end

local CORE_SRC = read_all("./root/usr/libexec/rpcd/zora.core") or ""

print(string.format("Zora PBT Suite (seed=%d, runs=%d, tmp=%s)", pbt.seed, pbt.runs, TMP))

-- =========================================================================
-- SUITE 1: net / json / evlog / notify / system
-- =========================================================================
;(function()
	-- P1.1a: IPv4/IPv6 normalization idempotence & shell/nft injection safety
	local inj_gen = pbt.oneof({
		pbt.pick({
			"1.2.3.4 foo", "1.2.3.4; drop", "1.2.3.4 { }", "1.2.3.4\n5.6.7.8",
			"1.2.3.4\tfoo", "1.2.3.999", "256.0.0.1", "1.2.3.4/33", "1.2.3.4/-1",
			"$(id)", "`reboot`", "1.2.3.4' or '1", '1.2.3.4" ;', "", "   ",
		}),
		pbt.map(pbt.tuple(pbt.ipv4(), pbt.pick({ " ", ";", "{", "}", "\n", "\t", "'", '"', "|" }), pbt.string(1, 6)),
			function(t) return t[1] .. t[2] .. t[3] end),
	})

	pbt.forall("P1.1a net.normalize_ip idempotence & injection safety",
		pbt.oneof({ pbt.ipv4(), pbt.ipv4_cidr(), pbt.ipv6_valid(), pbt.ipv6_malformed(), inj_gen }),
		function(raw)
			local norm = netm.normalize_ip(raw)
			if norm ~= nil then
				if netm.normalize_ip(norm) ~= norm then
					return false, "not idempotent: " .. tostring(norm)
				end
				if norm:find("[%s;{}'\"`$<>|&\\]") then
					return false, "unsafe chars leaked: " .. tostring(norm)
				end
			end
			return true
		end
	)

	pbt.forall("P1.1b net.normalize_ip rejects malformed IPv6 & injections",
		pbt.oneof({ pbt.ipv6_malformed(), inj_gen }),
		function(bad)
			local norm = netm.normalize_ip(bad)
			if norm ~= nil then
				return false, "accepted invalid input as: " .. tostring(norm)
			end
			return true
		end
	)

	pbt.forall("P1.1c net.normalize_mac idempotence & injection safety",
		pbt.oneof({
			pbt.mac(),
			pbt.pick({ "zz:bb:cc:dd:ee:ff", "aa:bb:cc; drop", "aa:bb:cc {}", "1234", "" }),
		}),
		function(raw)
			local norm = netm.normalize_mac(raw)
			if norm ~= nil then
				if netm.normalize_mac(norm) ~= norm then
					return false, "not idempotent"
				end
				if not norm:match("^%x%x:%x%x:%x%x:%x%x:%x%x:%x%x$") then
					return false, "bad canonical format: " .. tostring(norm)
				end
				if norm:find("[%s;{}]") then
					return false, "unsafe chars leaked"
				end
			end
			return true
		end
	)

	-- P1.2: ipv4_to_int / int_to_ipv4 bijection & CIDR prefix monotonicity
	pbt.forall("P1.2a ipv4_to_int / int_to_ipv4 bijection",
		pbt.record({ ip = pbt.ipv4(), n = pbt.int(0, 4294967295) }),
		function(c)
			local i = netm.ipv4_to_int(c.ip)
			if not i or i < 0 or i > 4294967295 then
				return false, "bad int for " .. c.ip
			end
			if netm.int_to_ipv4(i) ~= c.ip then
				return false, "ip->int->ip mismatch"
			end
			local s = netm.int_to_ipv4(c.n)
			if netm.ipv4_to_int(s) ~= c.n then
				return false, "int->ip->int mismatch"
			end
			return true
		end
	)

	pbt.forall("P1.2b cidr_match prefix monotonicity & boundaries",
		pbt.record({
			ip = pbt.ipv4(),
			net = pbt.ipv4(),
			p1 = pbt.int(0, 32),
			p2 = pbt.int(0, 32),
		}),
		function(c)
			if not netm.cidr_match(c.ip, c.ip .. "/32") then
				return false, "self /32 failed"
			end
			if not netm.cidr_match(c.ip, "0.0.0.0/0") then
				return false, "0.0.0.0/0 failed"
			end
			local lo, hi = c.p1, c.p2
			if lo > hi then lo, hi = hi, lo end
			local m_hi = netm.cidr_match(c.ip, c.net .. "/" .. hi)
			local m_lo = netm.cidr_match(c.ip, c.net .. "/" .. lo)
			if m_hi and not m_lo then
				return false, string.format("monotonicity violated: /%d matched but /%d did not", hi, lo)
			end
			return true
		end
	)

	-- P1.3: Atomic JSON save/load roundtrip (no .tmp) & B4 same-second cache coherence
	local jdir = mksub("s1_json")
	jsonm.setup(jdir)

	pbt.forall("P1.3a json atomic save/load roundtrip & zero leftover .tmp",
		pbt.record({
			a = pbt.int(-100000, 100000),
			b = pbt.bool(),
			s = pbt.string(0, 40),
			arr = pbt.list(pbt.int(0, 999), 1, 8),
			nested = pbt.record({ k = pbt.string(1, 12), v = pbt.int(0, 50) }),
		}),
		function(obj)
			local f = jdir .. "/rt.json"
			if not jsonm.save(f, obj) then
				return false, "save returned false"
			end
			local loaded = jsonm.load(f, function() return {} end)
			if not deep_eq(loaded, obj) then
				return false, "roundtrip mismatch"
			end
			local dir_it = fs.dir(jdir)
			if dir_it then
				for name in dir_it do
					if name:match("%.tmp$") then
						return false, "leftover temp file: " .. name
					end
				end
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 40) }
	)

	-- B4: same-second external/cross-process atomic replace with identical byte size & mtime
	pbt.forall("P1.3b same-second storage_policy & features cache coherence (B4)",
		pbt.record({
			d1 = pbt.int(10, 49),
			d2 = pbt.int(50, 89),
			swap = pbt.bool(),
		}),
		function(c)
			local b4dir = jdir .. "/b4_" .. tostring(c.d1) .. "_" .. tostring(c.d2)
			fs.mkdirr(b4dir)
			local ppath = b4dir .. "/storage_policy.json"
			local fpath = b4dir .. "/features.json"

			-- Both payloads have identical byte length (2-digit integers) written in the same second
			local p1 = jsonm.clamp_storage_policy({ traffic_1m_days = c.d1 })
			local p2 = jsonm.clamp_storage_policy({ traffic_1m_days = c.d2 })
			jsonm.save(ppath, p1)
			local r1 = jsonm.load_storage_policy(b4dir)
			if r1.traffic_1m_days ~= c.d1 then
				return false, "initial policy load mismatch"
			end
			jsonm.save(ppath, p2)
			local r2 = jsonm.load_storage_policy(b4dir)
			if r2.traffic_1m_days ~= c.d2 then
				return false, string.format("stale storage_policy cache: got %d expected %d", r2.traffic_1m_days, c.d2)
			end

			-- Same-size features.json swap (adblock/feeds swapped -> exact same byte length!)
			local f1 = { adblock = c.swap, feeds = not c.swap, dns_learn = false, dns_radar = false, appid = false, game_qos = false, presence = true, wg = true }
			local f2 = { adblock = not c.swap, feeds = c.swap, dns_learn = false, dns_radar = false, appid = false, game_qos = false, presence = true, wg = true }
			jsonm.save(fpath, f1)
			local rf1 = jsonm.load_features(b4dir)
			if rf1.adblock ~= c.swap then
				return false, "initial features load mismatch"
			end
			jsonm.save(fpath, f2)
			local rf2 = jsonm.load_features(b4dir)
			if rf2.adblock ~= (not c.swap) or rf2.feeds ~= c.swap then
				return false, "stale features cache after same-second same-size atomic replace"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P1.4: evlog hysteresis trim_lines_to_limits conservation
	pbt.forall("P1.4a evlog trim_lines_to_limits conservation",
		pbt.record({
			lines = pbt.list(pbt.string(1, 80), 1, 50),
			max_lines = pbt.int(1, 30),
			max_bytes = pbt.int(10, 600),
		}),
		function(c)
			local k = jsonm.trim_lines_to_limits(c.lines, c.max_lines, c.max_bytes)
			if type(k) ~= "table" or #k < 1 then
				return false, "empty result for non-empty input"
			end
			if #k > c.max_lines then
				return false, string.format("#k=%d > max_lines=%d", #k, c.max_lines)
			end
			if #k > #c.lines then
				return false, "#k > #lines"
			end
			local total_bytes = 0
			local off = #c.lines - #k
			for i = 1, #k do
				if k[i] ~= c.lines[off + i] then
					return false, "suffix order broken at index " .. tostring(i)
				end
				total_bytes = total_bytes + #k[i] + 1
			end
			if #k > 1 and total_bytes > c.max_bytes then
				return false, string.format("#k=%d > 1 but bytes=%d > max_bytes=%d", #k, total_bytes, c.max_bytes)
			end
			-- Maximality: if dropped at least one line while below max_lines, adding the next older line must exceed max_bytes
			if #k < #c.lines and #k < c.max_lines then
				local next_older = c.lines[off]
				if total_bytes + #next_older + 1 <= c.max_bytes then
					return false, "over-trimmed: older line still fit within max_bytes"
				end
			end
			return true
		end
	)

	-- P1.4b: evlog.append hysteresis keeps file valid JSONL and bounded
	local evdir = mksub("s1_evlog")
	local evfile = evdir .. "/events.log"
	evlogm.setup({
		STATE_DIR = evdir,
		EVLOG_FILE = evfile,
		DEBUG_FLAG = evdir .. "/debug.flag",
		MAX_LINES = 15,
		TRIM_LINES = 20,
		TRIM_BYTES = 2048,
		lock = jsonm.lock,
		unlock = jsonm.unlock,
	})
	for i = 1, 35 do
		evlogm.append("info", "action", "pbt_ev", "payload_" .. string.rep("x", 30) .. "_" .. tostring(i), { seq = i }, 1700000000 + i)
	end
	local ev_raw = read_all(evfile) or ""
	local ev_lines, ev_valid = {}, true
	for line in ev_raw:gmatch("[^\n]+") do
		ev_lines[#ev_lines + 1] = line
		local doc = jsonc.parse(line)
		if type(doc) ~= "table" or not doc.event then ev_valid = false end
	end
	pbt.check("P1.4b evlog.append hysteresis preserves valid JSONL & trims within bounds",
		ev_valid and #ev_lines >= 1 and #ev_lines <= 20 and #ev_raw <= math.floor(2048 * 1.15) + 256,
		{ lines = #ev_lines, bytes = #ev_raw, valid = ev_valid })

	-- P1.5: notify.valid_url SSRF rejection & token masking
	pbt.forall("P1.5a notify.valid_url rejects SSRF URLs (loopback/private/IPv4-mapped IPv6)",
		pbt.url_ssrf(),
		function(u)
			local ok_u = ntfm.valid_url(u)
			if ok_u then
				return false, "SSRF URL accepted: " .. tostring(u)
			end
			return true
		end
	)

	pbt.forall("P1.5b notify.valid_url accepts public URLs & mask_url hides secret tokens",
		pbt.record({
			host = pbt.domain(2, 3),
			secret = pbt.string(8, 20, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"),
			qval = pbt.string(6, 16, "abcdefghijklmnopqrstuvwxyz0123456789"),
			ch_type = pbt.pick({ "bark", "webhook" }),
		}),
		function(c)
			local u = "https://" .. c.host .. "/push/" .. c.secret .. "?token=" .. c.qval
			local ok_u, why = ntfm.valid_url(u)
			if not ok_u then
				return false, "rejected valid public URL: " .. tostring(why)
			end
			local masked = ntfm.mask_url(u, c.ch_type)
			if type(masked) ~= "string" or masked:find(c.secret, 1, true) or masked:find(c.qval, 1, true) then
				return false, "secret leaked in masked URL: " .. tostring(masked)
			end
			return true
		end
	)

	-- P1.6a: system.validate_import_data roundtrip with compact string domain entries (CE-18)
	local sdir = mksub("s1_system")
	local sfiles = {
		blocked = sdir .. "/blocked.json",
		blocked_ips = sdir .. "/blocked_ips.json",
		domains = sdir .. "/domains.json",
		app_qos = sdir .. "/app_qos.json",
		ports = sdir .. "/ports.json",
		notify = sdir .. "/notify.json",
	}
	sysm.setup({
		state_dir = sdir,
		notify_file = sfiles.notify,
		files = sfiles,
		deps = {
			read_all = read_all,
			load_json_map = jsonm.load,
			save_json_map = jsonm.save,
			load_state = function() return {} end,
			lock_acquire = function(p) return jsonm.lock(p, 2) end,
			lock_release = function(lk) jsonm.unlock(lk) end,
			render_rules = function() end,
			reload_firewall = function() end,
			apply_domains = function() end,
			apply_qos = function() end,
			normalize_mac = netm.normalize_mac,
			normalize_ip = netm.normalize_ip,
			is_domain_token = domm.is_token,
		},
	})

	pbt.forall("P1.6a system export/import roundtrip with compact string domain entries (CE-18)",
		pbt.record({
			manual_dom = pbt.domain(2, 3),
			feed_dom = pbt.domain(2, 3),
			feed_id = pbt.pick({ "1", "7", "42" }),
		}),
		function(c)
			if c.manual_dom == c.feed_dom then
				c.feed_dom = "ad." .. c.feed_dom
			end
			jsonm.save(sfiles.blocked, {})
			jsonm.save(sfiles.blocked_ips, {})
			jsonm.save(sfiles.ports, { seq = 0, rules = {} })
			jsonm.save(sfiles.app_qos, { seq = 0, rules = {} })
			jsonm.save(sfiles.notify, { seq = 0, channels = {}, events = {} })
			jsonm.save(sfiles.domains, {
				enabled = true,
				paused_until = 0,
				names = {
					[c.manual_dom] = { since = 1700000000, source = "manual", note = "pbt" },
					[c.feed_dom] = c.feed_id, -- compact feed string entry!
				},
				allow = {},
			})
			local exp = sysm.exportconfig()
			if not exp or not exp.success then
				return false, "exportconfig failed"
			end
			local imp = sysm.importconfig(jsonc.stringify(exp))
			if not imp or imp.success ~= true then
				return false, "importconfig rejected compact feed domain: " .. tostring(imp and imp.error)
			end
			local after = jsonm.load(sfiles.domains, function() return {} end)
			if after.names[c.feed_dom] ~= c.feed_id then
				return false, "compact feed entry corrupted after import"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P1.6b: system.compare_semver total order
	local semver_gen = pbt.map(
		pbt.record({
			pfx = pbt.pick({ "", "v", "V" }),
			maj = pbt.int(0, 20),
			min = pbt.int(0, 20),
			pat = pbt.int(0, 20),
		}),
		function(r) return string.format("%s%d.%d.%d", r.pfx, r.maj, r.min, r.pat) end
	)
	pbt.forall("P1.6b system.compare_semver total order (reflexive/antisymmetric/transitive)",
		pbt.tuple(semver_gen, semver_gen, semver_gen),
		function(t)
			local a, b, c = t[1], t[2], t[3]
			if sysm.compare_semver(a, a) ~= 0 then
				return false, "not reflexive on " .. a
			end
			local ab = sysm.compare_semver(a, b)
			local ba = sysm.compare_semver(b, a)
			if ab ~= -ba then
				return false, "not antisymmetric"
			end
			local bc = sysm.compare_semver(b, c)
			local ac = sysm.compare_semver(a, c)
			if ab <= 0 and bc <= 0 and ac > 0 then
				return false, "transitivity violated"
			end
			if ab >= 0 and bc >= 0 and ac < 0 then
				return false, "reverse transitivity violated"
			end
			local bare = a:gsub("^[vV]", "")
			if sysm.compare_semver("v" .. bare, bare) ~= 0 or sysm.compare_semver("V" .. bare, bare) ~= 0 then
				return false, "v/V prefix broke equality"
			end
			return true
		end
	)
end)()

-- =========================================================================
-- SUITE 2: domains / feeds / dnslearn
-- =========================================================================
;(function()
	local ddir = mksub("s2_domains")
	local dfile = ddir .. "/domains.json"
	local hfile = ddir .. "/domainblock.hosts"
	local sfile = ddir .. "/domainblock.servers"
	local cfile = ddir .. "/dnshits_cache.json"
	local hits_f = ddir .. "/dnshits.json"
	local hits_tmp = ddir .. "/dnshits_tmp.json"
	local cursor_f = ddir .. "/dnshits_cursor.json"
	local feeds_f = ddir .. "/feeds.json"

	-- Simulate dnsmasq --servers-file longest-suffix matching:
	-- returns "blocked" if longest matching server=/dom/ has empty target, else "allowed"
	local function eval_servers_file(raw, query)
		local rules = {}
		for line in (raw or ""):gmatch("[^\n]+") do
			local dom, target = line:match("^server=/([^/]+)/([^%s]*)$")
			if dom then
				rules[dom:lower()] = target or ""
			end
		end
		local cur = query:lower()
		while cur and cur ~= "" do
			if rules[cur] ~= nil then
				return (rules[cur] == "") and "blocked" or "allowed", cur
			end
			local dot = cur:find(".", 1, true)
			if not dot then break end
			cur = cur:sub(dot + 1)
		end
		return "allowed", nil
	end

	local function parse_hosts_set(raw)
		local set = {}
		for line in (raw or ""):gmatch("[^\n]+") do
			local dom = line:match("^0%.0%.0%.0%s+(%S+)") or line:match("^::%s+(%S+)")
			if dom then set[dom:lower()] = true end
		end
		return set
	end

	-- P2.1: Allowlist shadowing & non-interference across write_servers AND write_hosts (CE-12)
	pbt.forall("P2.1 domains allowlist shadowing & parent-skip invariance across servers & hosts (CE-12)",
		pbt.record({
			root = pbt.domain(2, 2),
			sub1 = pbt.string(2, 6, "abcdefghijklmnopqrstuvwxyz"),
			sub2 = pbt.string(2, 6, "abcdefghijklmnopqrstuvwxyz"),
			upstream = pbt.pick({ "127.0.0.1#5399", "" }),
			upper_allow = pbt.bool(),
			block_sub1 = pbt.bool(),
		}),
		function(c)
			if c.sub1 == c.sub2 then c.sub2 = c.sub2 .. "z" end
			local allow_sub = c.sub1 .. "." .. c.root
			local sibling = c.sub2 .. "." .. c.root
			local allow_key = c.upper_allow and allow_sub:upper() or allow_sub

			local names = {
				[c.root] = { source = "manual", since = 1700000000 },
				[sibling] = "1",
			}
			if c.block_sub1 then
				names[allow_sub] = "1"
			end

			with_sys_stub(function() return "" end, function() return 0 end, function()
				domm.setup({
					STATE_DIR = ddir,
					domain_file = dfile,
					hosts = hfile,
					servers_file = sfile,
					live_hosts_dir = "",
					hits_cache = cfile,
					dnshits_file = hits_f,
					dnshits_tmp_file = hits_tmp,
					dnshits_cursor = cursor_f,
					feeds_file = feeds_f,
					upstream = c.upstream,
					serversfile_ok = true,
					load_json_map = jsonm.load,
					save_json_map = jsonm.save,
				})
				jsonm.save(ddir .. "/features.json", { adblock = true, dns_radar = true })
				domm.save({ enabled = true, paused_until = 0, names = names, allow = {} })
				domm.allow_add(allow_key, "pbt")
			end)

			local srv_raw = read_all(sfile) or ""
			local hst_raw = read_all(hfile) or ""
			local hst_set = parse_hosts_set(hst_raw)

			-- 1. Allowlisted domain and its subdomain MUST NOT be blocked in servers
			local st_al = eval_servers_file(srv_raw, allow_sub)
			if st_al == "blocked" then
				return false, "allowlisted domain blocked in servers: " .. allow_sub
			end
			local st_child = eval_servers_file(srv_raw, "cdn." .. allow_sub)
			if st_child == "blocked" then
				return false, "subdomain of allowlisted domain blocked in servers"
			end
			-- 2. Allowlisted domain MUST NOT appear in hosts
			if hst_set[allow_sub] then
				return false, "allowlisted domain leaked into hosts: " .. allow_sub
			end
			-- 3. When upstream == "", parent must be skipped in BOTH servers AND hosts (parent-skip invariance)
			if c.upstream == "" then
				if srv_raw:find("server=/" .. c.root .. "/\n", 1, true) then
					return false, "parent not skipped in servers when upstream is empty"
				end
				if hst_set[c.root] then
					return false, "parent not skipped in hosts when upstream is empty"
				end
			else
				-- 4. When upstream ~= "", sibling must STILL be blocked (non-interference)
				local st_sib = eval_servers_file(srv_raw, sibling)
				if st_sib ~= "blocked" then
					return false, "sibling unexpectedly unblocked when upstream present"
				end
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 40) }
	)

	-- P2.2: render_hosts inode preservation & 0644 permissions (D1/D2/INV-S3)
	pbt.forall("P2.2 render_hosts preserves inode & 0644 permissions (D1/D2/INV-S3)",
		pbt.record({
			doms = pbt.list(pbt.domain(2, 3), 0, 8),
			enabled = pbt.bool(),
		}),
		function(c)
			local idir = mksub("s2_inode")
			local ih = idir .. "/domainblock.hosts"
			local is = idir .. "/domainblock.servers"
			local idf = idir .. "/domains.json"
			write_all(ih, "# seed\n")
			write_all(is, "# seed\n")
			local ino_h1 = fs.stat(ih, "ino")
			local ino_s1 = fs.stat(is, "ino")

			local names = {}
			for _, d in ipairs(c.doms) do names[d] = "1" end
			with_sys_stub(function() return "" end, function() return 0 end, function()
				domm.setup({
					STATE_DIR = idir,
					domain_file = idf,
					hosts = ih,
					servers_file = is,
					live_hosts_dir = "",
					upstream = "127.0.0.1#5399",
					load_json_map = jsonm.load,
					save_json_map = jsonm.save,
				})
				jsonm.save(idir .. "/features.json", { adblock = true })
				domm.save({ enabled = c.enabled, paused_until = 0, names = names, allow = {} })
				domm.render_hosts()
			end)

			local ino_h2 = fs.stat(ih, "ino")
			local ino_s2 = fs.stat(is, "ino")
			if ino_h1 ~= ino_h2 then
				return false, string.format("hosts inode changed: %s -> %s", tostring(ino_h1), tostring(ino_h2))
			end
			if ino_s1 ~= ino_s2 then
				return false, string.format("servers inode changed: %s -> %s", tostring(ino_s1), tostring(ino_s2))
			end
			if not file_is_0644(ih) or not file_is_0644(is) then
				return false, "permissions not 0644"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P2.3: Manual headroom under saturated MAX_DOMAINS
	pbt.forall("P2.3 manual headroom under saturated MAX_DOMAINS cap",
		pbt.domain(2, 3),
		function(manual_dom)
			local mdir = mksub("s2_cap")
			local mdf = mdir .. "/domains.json"
			local feed_names = {}
			for i = 1, 5 do
				feed_names["feed" .. tostring(i) .. ".example.com"] = "1"
			end
			if feed_names[manual_dom] then manual_dom = "man." .. manual_dom end
			local res
			with_sys_stub(function() return "" end, function() return 0 end, function()
				domm.setup({
					STATE_DIR = mdir,
					domain_file = mdf,
					hosts = mdir .. "/h",
					servers_file = mdir .. "/s",
					live_hosts_dir = "",
					hits_cache = mdir .. "/c.json",
					MAX_DOMAINS = 5,
					load_json_map = jsonm.load,
					save_json_map = jsonm.save,
				})
				domm.save({ enabled = true, paused_until = 0, names = feed_names, allow = {} })
				res = domm.add(manual_dom, "manual headroom")
			end)
			if not res or res.success ~= true then
				return false, "domainadd failed under saturated feed cap: " .. tostring(res and res.error)
			end
			local st = domm.load()
			if not st.names[manual_dom] then
				return false, "manual domain missing after add"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P2.4: feeds.lua private IP rejection, IPv4-mapped IPv6 SSRF (CE-19), CIDR trusted-proxy exclusion (CE-3)
	pbt.forall("P2.4a feeds.feed_skip rejects private/special IPv4, IPv6 & IPv4-mapped IPv6 (CE-19)",
		pbt.oneof({
			pbt.pick({
				"0.0.0.0", "10.0.0.1", "10.255.255.254", "127.0.0.1", "172.16.0.1",
				"172.31.255.254", "192.168.0.1", "169.254.169.254", "100.64.0.1",
				"100.127.255.254", "224.0.0.1", "255.255.255.255",
				"::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1",
				"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:192.168.1.5",
				"::ffff:169.254.169.254", "::ffff:7f00:1",
			}),
			pbt.map(pbt.int(0, 255), function(x) return "10." .. x .. ".1.1" end),
		}),
		function(ip)
			if not feedsm.feed_skip(ip) then
				return false, "feed_skip failed to reject: " .. tostring(ip)
			end
			return true
		end
	)

	pbt.forall("P2.4b feeds.feedadd rejects SSRF & IPv4-mapped IPv6 URLs (CE-19)",
		pbt.url_ssrf(),
		function(u)
			local fdir = mksub("s2_feeds_url")
			feedsm.setup({
				FEEDS_FILE = fdir .. "/feeds.json",
				load_json_map = jsonm.load,
				save_json_map = jsonm.save,
			})
			local res = feedsm.feedadd("ssrf_test", u, 86400, "ip")
			if res and res.success == true then
				return false, "feedadd accepted SSRF URL: " .. tostring(u)
			end
			return true
		end
	)

	-- Extract real is_trusted_proxy from zora.core for P2.4c (CE-3)
	local function make_trusted_proxy_fn(proxy_file)
		local p_s = CORE_SRC:find("local _proxy_cache", 1, true)
		local p_e = p_s and CORE_SRC:find("\nextract_forwarded = function(", p_s, true)
		if not p_s or not p_e then return nil end
		local chunk = [[
			local netm = require "zora.net"
			local jsonm = require "zora.json"
			local PROXY_FILE = ...
			local is_trusted_proxy
			local cidr_match = netm.cidr_match
			local normalize_ip = netm.normalize_ip
			local load_json_map = jsonm.load
		]] .. CORE_SRC:sub(p_s, p_e - 1) .. "\nreturn is_trusted_proxy\n"
		local loader = loadstring(chunk, "pbt_trusted_proxy_harness")
		if not loader then return nil end
		return loader(proxy_file)
	end

	pbt.forall("P2.4c feeds IP import never blocks trusted proxy via exact IP or covering CIDR (CE-3)",
		pbt.ipv4_public(),
		function(proxy_ip)
			local fdir = mksub("s2_feeds_tp")
			local pf = fdir .. "/trusted_proxies.json"
			jsonm.save(pf, { [proxy_ip] = true })
			local is_tp = make_trusted_proxy_fn(pf)
			if not is_tp then return false, "could not extract is_trusted_proxy from zora.core" end

			local a, b, c_oct = proxy_ip:match("^(%d+)%.(%d+)%.(%d+)%.")
			local slash24 = a .. "." .. b .. "." .. c_oct .. ".0/24"
			local safe_other = (proxy_ip == "198.51.100.42") and "203.0.113.42" or "198.51.100.42"

			-- Simulate a downloaded feed containing exact proxy IP, /32, covering /24, 0.0.0.0/0, and one valid target
			local feed_body = table.concat({
				proxy_ip,
				proxy_ip .. "/32",
				slash24,
				"0.0.0.0/0",
				safe_other,
			}, "\n") .. "\n"

			local raw_tmp_written = nil
			local ips = {}
			with_sys_stub(
				function() return "" end,
				function(cmd)
					-- Extract -o '/tmp/zora-feed...' target from curl command and write our synthetic feed
					local outp = tostring(cmd):match("%-o%s+'([^']+)'")
					if outp then
						write_all(outp, feed_body)
						raw_tmp_written = outp
						return 0
					end
					return 1
				end,
				function()
					feedsm.setup({
						FEEDS_FILE = fdir .. "/feeds.json",
						MAX_FEED_IPS = 1000,
						MAX_DOMAINS = 1000,
						shq = jsonm.shq,
						read_all = read_all,
						normalize_ip = netm.normalize_ip,
						is_domain_token = domm.is_token,
						is_trusted_proxy = is_tp,
						load_domains = function() return { names = {}, allow = {} } end,
						load_json_map = jsonm.load,
						save_json_map = jsonm.save,
					})
					local fd = { id = 1, name = "tp_feed", url = "https://feeds.example.com/list.txt", kind = "ip" }
					feedsm.fetch_feed(fd, ips, 1700000000)
				end
			)
			if raw_tmp_written then os.remove(raw_tmp_written) end

			for blocked_entry in pairs(ips) do
				if netm.cidr_match(proxy_ip, blocked_entry) then
					return false, "feed imported entry covering trusted proxy: " .. blocked_entry .. " covers " .. proxy_ip
				end
			end
			if not ips[safe_other] then
				return false, "valid non-proxy IP was dropped"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P2.5a: domains.hits bucket conservation (sum(series) == count across 1h/24h/7d/30d/all)
	pbt.forall("P2.5a domains.hits bucket conservation (sum(series) == count) across 1h/24h/7d/30d/all",
		pbt.record({
			offsets = pbt.list(pbt.int(0, 29 * 86400), 1, 40),
			cur_hr_hits = pbt.int(0, 10),
		}),
		function(c)
			local hdir = mksub("s2_hits")
			local now = 1767225600 + 3600 * 12 + 1234 -- 2026-01-01 12:20:34 UTC
			local hours, recent = {}, {}
			local function add_hit(ts, dom, ip)
				local hk = tostring(math.floor(ts / 3600))
				local hb = hours[hk]
				if not hb then hb = { total = 0, d = {}, c = {} }; hours[hk] = hb end
				hb.total = hb.total + 1
				hb.d[dom] = (hb.d[dom] or 0) + 1
				hb.c[ip] = (hb.c[ip] or 0) + 1
				recent[#recent + 1] = {
					ts = ts, domain = dom, ip = ip,
					rule = dom, source = "manual", feed = "", feed_name = "", blocked_by = "manual", mode = "suffix",
				}
			end
			for i, off in ipairs(c.offsets) do
				add_hit(now - off, "ad" .. tostring((i % 5) + 1) .. ".example.com", "192.168.1." .. tostring(10 + (i % 10)))
			end
			for i = 1, c.cur_hr_hits do
				add_hit(now - i * 30, "ad1.example.com", "192.168.1.10")
			end
			table.sort(recent, function(a, b) return a.ts > b.ts end)
			jsonm.save(hdir .. "/features.json", { adblock = true, dns_radar = true })
			jsonm.save(hdir .. "/domains.json", { enabled = true, paused_until = 0, names = { ["example.com"] = "1" }, allow = {} })
			jsonm.save(hdir .. "/dnshits_tmp.json", { updated_at = now, hours = hours, recent = recent, last_flush = now, dirty = false })

			local ok_all, err_msg = true, nil
			with_sys_stub(
				function(cmd)
					if tostring(cmd):find("logqueries", 1, true) then return "1\n" end
					return ""
				end,
				function() return 0 end,
				function()
					domm.setup({
						STATE_DIR = hdir,
						domain_file = hdir .. "/domains.json",
						hosts = hdir .. "/h",
						servers_file = hdir .. "/s",
						live_hosts_dir = "",
						hits_cache = hdir .. "/cache.json",
						dnshits_file = hdir .. "/dnshits.json",
						dnshits_tmp_file = hdir .. "/dnshits_tmp.json",
						dnshits_cursor = hdir .. "/cursor.json",
						feeds_file = hdir .. "/feeds.json",
						serversfile_ok = true,
						upstream = "127.0.0.1#5399",
						now_fn = function() return now end,
						load_json_map = jsonm.load,
						save_json_map = jsonm.save,
					})
					for _, rng in ipairs({ "1h", "24h", "7d", "30d", "all" }) do
						local r = domm.hits(50, rng, { skip_collect = true })
						if not r or not r.success then
							ok_all, err_msg = false, "hits(" .. rng .. ") failed"
							return
						end
						local s = 0
						for _, pt in ipairs(r.series or {}) do
							s = s + (tonumber(pt.count) or 0)
						end
						if s ~= r.count then
							ok_all, err_msg = false, string.format("range=%s sum(series)=%d ~= count=%d", rng, s, r.count)
							return
						end
					end
				end
			)
			return ok_all, err_msg
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P2.5b: domains.collect_hits same-second duplicate-query cursor completeness (CE-9)
	pbt.forall("P2.5b domains.collect_hits same-second duplicate-query cursor completeness (CE-9)",
		pbt.record({
			k1 = pbt.int(1, 4),
			k2 = pbt.int(1, 5),
		}),
		function(c)
			local cdir = mksub("s2_cursor_" .. tostring(c.k1) .. "_" .. tostring(c.k2))
			os.remove(cdir .. "/dnshits_tmp.json")
			os.remove(cdir .. "/dnshits.json")
			os.remove(cdir .. "/cursor.json")
			local now = 1767225600 + 3600
			jsonm.save(cdir .. "/features.json", { adblock = true, dns_radar = true })
			jsonm.save(cdir .. "/domains.json", {
				enabled = true, paused_until = 0,
				names = { ["ads.example.com"] = { source = "manual", since = now } },
				allow = {},
			})
			local dup_line = "Thu Jan  1 12:00:01 2026 daemon.info dnsmasq[1]: query[A] ads.example.com from 192.168.1.20"
			local poll_lines = {}
			local added1, added2 = 0, 0
			with_sys_stub(
				function(cmd)
					if tostring(cmd):find("logqueries", 1, true) then return "1\n" end
					return ""
				end,
				function() return 0 end,
				function()
					domm.setup({
						STATE_DIR = cdir,
						domain_file = cdir .. "/domains.json",
						hosts = cdir .. "/h",
						servers_file = cdir .. "/s",
						live_hosts_dir = "",
						hits_cache = cdir .. "/cache.json",
						dnshits_file = cdir .. "/dnshits.json",
						dnshits_tmp_file = cdir .. "/dnshits_tmp.json",
						dnshits_cursor = cdir .. "/cursor.json",
						feeds_file = cdir .. "/feeds.json",
						serversfile_ok = true,
						upstream = "127.0.0.1#5399",
						now_fn = function() return now end,
						fetch_dns_log_lines = function() return poll_lines end,
						load_json_map = jsonm.load,
						save_json_map = jsonm.save,
					})
					for i = 1, c.k1 do poll_lines[#poll_lines + 1] = dup_line end
					added1 = domm.collect_hits(now)
					for i = 1, c.k2 do poll_lines[#poll_lines + 1] = dup_line end
					added2 = domm.collect_hits(now)
				end
			)
			if added1 ~= c.k1 then
				return false, string.format("poll1 added=%d expected=%d", added1, c.k1)
			end
			if added2 ~= c.k2 then
				return false, string.format("poll2 added=%d expected=%d (same-second duplicate dropped)", added2, c.k2)
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P2.6: dnslearn.parse_dns_packet totality, compression loops & hygiene
	local function be16(n)
		return string.char(math.floor(n / 256) % 256, n % 256)
	end

	local function encode_qname(dom)
		local out = {}
		for lbl in dom:gmatch("[^%.]+") do
			out[#out + 1] = string.char(#lbl) .. lbl
		end
		out[#out + 1] = "\0"
		return table.concat(out)
	end

	local function wrap_udp53(dns_payload, linktype)
		local udp = be16(53) .. be16(53000) .. be16(8 + #dns_payload) .. be16(0)
		local ip = string.char(0x45, 0x00) .. be16(20 + #udp + #dns_payload)
			.. be16(1) .. be16(0) .. string.char(64, 17, 0, 0)
			.. string.char(192, 168, 1, 5) .. string.char(192, 168, 1, 20)
		if linktype == 113 then
			return string.rep("\0", 14) .. string.char(0x08, 0x00) .. ip .. udp .. dns_payload
		end
		return string.rep("\0", 12) .. string.char(0x08, 0x00) .. ip .. udp .. dns_payload
	end

	-- Craft compression pointer loop packets
	local self_loop_dns = be16(0x1111) .. be16(0x8180) .. be16(1) .. be16(1) .. be16(0) .. be16(0)
		.. string.char(0xc0, 0x0c) .. be16(1) .. be16(1)
		.. string.char(0xc0, 0x0c) .. be16(1) .. be16(1) .. string.char(0, 0, 0, 60) .. be16(4) .. string.char(93, 184, 216, 34)
	local mutual_loop_dns = be16(0x2222) .. be16(0x8180) .. be16(1) .. be16(1) .. be16(0) .. be16(0)
		.. string.char(1) .. "a" .. string.char(0xc0, 0x10) -- offset 12 -> points to 16
		.. string.char(1) .. "b" .. string.char(0xc0, 0x0c) -- offset 16 -> points back to 12
		.. be16(1) .. be16(1)
		.. string.char(0xc0, 0x0c) .. be16(1) .. be16(1) .. string.char(0, 0, 0, 60) .. be16(4) .. string.char(93, 184, 216, 34)

	pbt.forall("P2.6a dnslearn.parse_dns_packet totality on random bytes & compression pointer loops",
		pbt.record({
			linktype = pbt.pick({ 1, 113, 0, 99 }),
			pkt = pbt.oneof({
				pbt.bytes(0, 220),
				pbt.pick({
					wrap_udp53(self_loop_dns, 1),
					wrap_udp53(mutual_loop_dns, 1),
					wrap_udp53(self_loop_dns, 113),
					wrap_udp53(mutual_loop_dns, 113),
				}),
			}),
		}),
		function(c)
			local ok_p, names, ips = pcall(dnslearn.parse_dns_packet, c.pkt, c.linktype)
			if not ok_p then
				return false, "threw error: " .. tostring(names)
			end
			if names ~= nil then
				if type(names) ~= "table" or type(ips) ~= "table" or #names == 0 or #ips == 0 then
					return false, "malformed non-nil return"
				end
			end
			return true
		end
	)

	pbt.forall("P2.6b dnslearn filters .lan/.local/.arpa/.localhost & loopback/multicast/0.x IPs",
		pbt.record({
			dom = pbt.oneof({
				pbt.domain(2, 3),
				pbt.pick({ "nas.lan", "printer.local", "1.168.192.in-addr.arpa", "app.localhost" }),
			}),
			ip = pbt.oneof({
				pbt.ipv4_public(),
				pbt.pick({ "0.0.0.0", "127.0.0.1", "127.0.1.1", "224.0.0.1", "239.255.255.250", "255.255.255.255" }),
			}),
			linktype = pbt.pick({ 1, 113 }),
		}),
		function(c)
			local qn = encode_qname(c.dom)
			local a, b, c3, d4 = c.ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
			local hdr = be16(0x4242) .. be16(0x8180) .. be16(1) .. be16(1) .. be16(0) .. be16(0)
			local q = qn .. be16(1) .. be16(1)
			local ans = string.char(0xc0, 0x0c) .. be16(1) .. be16(1) .. string.char(0, 0, 0, 60)
				.. be16(4) .. string.char(tonumber(a), tonumber(b), tonumber(c3), tonumber(d4))
			local pkt = wrap_udp53(hdr .. q .. ans, c.linktype)
			local names, ips = dnslearn.parse_dns_packet(pkt, c.linktype)
			local bad_dom = c.dom:match("%.lan$") or c.dom:match("%.local$") or c.dom:match("%.arpa$") or c.dom:match("%.localhost$")
			local b1 = tonumber(a)
			local bad_ip = (b1 == 0 or b1 == 127 or b1 >= 224)
			if bad_dom or bad_ip then
				if names ~= nil then
					return false, "failed to filter bad dom/ip: " .. c.dom .. " -> " .. c.ip
				end
			else
				if not names or names[1] ~= c.dom or not ips or ips[1] ~= c.ip then
					return false, "failed to extract valid dom/ip"
				end
			end
			return true
		end
	)
end)()

-- =========================================================================
-- SUITE 3: apps / app_presets / zora.core AppID + Game QoS + Trusted Proxy + Static Invariants
-- =========================================================================
;(function()
	-- Extract classify_flow & IDX from zora.core
	local cls_s = CORE_SRC:find("local function port_in(", 1, true)
	local cls_e = CORE_SRC:find("local function lan_prefix(", 1, true)
	local IDX_t, classify_fn
	if cls_s and cls_e and cls_e > cls_s then
		local chunk = [[
			local netm = require "zora.net"
			local jsonm = require "zora.json"
			local nixio = require "nixio"
			local cidr_match = netm.cidr_match
			local APPIPS_FILE = ""
			local STATE_DIR = "/tmp"
			local function read_all() return nil end
			local function load_json_map(_, def) return def() end
			local IDX = {}
		]] .. CORE_SRC:sub(cls_s, cls_e - 1) .. "\nreturn IDX, classify_flow\n"
		local loader, lerr = loadstring(chunk, "pbt_classify_harness")
		if loader then
			IDX_t, classify_fn = loader()
		else
			pbt.check("Suite 3 classify_flow harness compile", false, lerr)
		end
	end

	-- P3.1: Strict 4-layer precedence (manual (suffix/label/substr) > curated > feed > generic) (CE-11)
	pbt.forall("P3.1a 4-layer precedence: manual(suffix/label/substr) > curated > feed > generic (CE-11)",
		pbt.record({
			brand = pbt.string(5, 9, "abcdefghijklmnopqrstuvwxyz"),
			root = pbt.domain(2, 2),
			man_kind = pbt.pick({ "suffix", "label", "substr" }),
			trailing_dot = pbt.bool(),
		}),
		function(c)
			if not IDX_t or not classify_fn then return false, "harness missing" end
			local sub_host = "api." .. c.brand .. "." .. c.root
			local query_host = c.trailing_dot and (sub_host .. ".") or sub_host

			local man_sig
			if c.man_kind == "suffix" then
				man_sig = { proto = "", dport = "", host = c.root, dict = "", manual = true }
			elseif c.man_kind == "label" then
				man_sig = { proto = "", dport = "", host = c.brand, dict = "", manual = true }
			else
				man_sig = { proto = "", dport = "", host = "*." .. c.brand .. "." .. c.root, dict = "", manual = true }
			end

			-- 1) Manual (any kind, even on a generic/feed app!) MUST beat curated, feed, and generic suffixes
			local db1 = {
				apps = {
					{ id = 1, name = "GenericUmbrella", class = "other", feed = "1", generic = true,
					  sigs = { { proto = "tcp", dport = "", host = sub_host, dict = "" } } },
					{ id = 2, name = "FeedApp", class = "other", feed = "1", generic = false,
					  sigs = { { proto = "tcp", dport = "", host = sub_host, dict = "" } } },
					{ id = 3, name = "CuratedApp", class = "video", curated = true, generic = false,
					  sigs = { { proto = "", dport = "", host = sub_host, dict = "" } } },
					{ id = 4, name = "ManualOverride", class = "other", feed = "2", generic = true,
					  sigs = { man_sig } },
				},
			}
			IDX_t.cache, IDX_t.src, IDX_t.memo = nil, nil, nil
			local a1 = classify_fn(db1, "tcp", 443, "93.184.216.34", query_host)
			if not a1 or a1.name ~= "ManualOverride" then
				return false, string.format("manual(%s) lost to %s", c.man_kind, tostring(a1 and a1.name))
			end
			-- Trailing dot normalization equivalence
			local a1_nodot = classify_fn(db1, "tcp", 443, "93.184.216.34", sub_host)
			if not a1_nodot or a1_nodot.name ~= a1.name then
				return false, "trailing-dot normalization mismatch"
			end

			-- 2) Without manual: curated > feed > generic
			local db2 = {
				apps = {
					{ id = 1, name = "GenericUmbrella", class = "other", feed = "1", generic = true,
					  sigs = { { proto = "tcp", dport = "", host = sub_host, dict = "" } } },
					{ id = 2, name = "FeedApp", class = "other", feed = "1", generic = false,
					  sigs = { { proto = "tcp", dport = "", host = sub_host, dict = "" } } },
					{ id = 3, name = "CuratedApp", class = "video", curated = true, generic = false,
					  sigs = { { proto = "", dport = "", host = c.root, dict = "" } } },
				},
			}
			IDX_t.cache, IDX_t.src, IDX_t.memo = nil, nil, nil
			local a2 = classify_fn(db2, "tcp", 443, "93.184.216.34", query_host)
			if not a2 or a2.name ~= "CuratedApp" then
				return false, "curated lost to " .. tostring(a2 and a2.name)
			end

			-- 3) Without manual or curated: feed > generic
			local db3 = {
				apps = {
					{ id = 1, name = "GenericUmbrella", class = "other", feed = "1", generic = true,
					  sigs = { { proto = "tcp", dport = "", host = sub_host, dict = "" } } },
					{ id = 2, name = "FeedApp", class = "other", feed = "1", generic = false,
					  sigs = { { proto = "tcp", dport = "", host = c.root, dict = "" } } },
				},
			}
			IDX_t.cache, IDX_t.src, IDX_t.memo = nil, nil, nil
			local a3 = classify_fn(db3, "tcp", 443, "93.184.216.34", query_host)
			if not a3 or a3.name ~= "FeedApp" then
				return false, "feed lost to " .. tostring(a3 and a3.name)
			end

			-- 4) Within same layer: longest suffix wins
			local db4 = {
				apps = {
					{ id = 1, name = "ShortCurated", class = "other", curated = true,
					  sigs = { { proto = "", dport = "", host = c.root, dict = "" } } },
					{ id = 2, name = "LongCurated", class = "other", curated = true,
					  sigs = { { proto = "", dport = "", host = c.brand .. "." .. c.root, dict = "" } } },
				},
			}
			IDX_t.cache, IDX_t.src, IDX_t.memo = nil, nil, nil
			local a4 = classify_fn(db4, "tcp", 443, "93.184.216.34", query_host)
			if not a4 or a4.name ~= "LongCurated" then
				return false, "longest suffix lost within same layer"
			end

			-- 5) Bare TLD never matches multi-label host
			local tld = c.root:match("%.([^%.]+)$") or "com"
			local db5 = {
				apps = {
					{ id = 1, name = "TldHijack", class = "other", curated = true,
					  sigs = { { proto = "", dport = "", host = tld, dict = "" } } },
				},
			}
			IDX_t.cache, IDX_t.src, IDX_t.memo = nil, nil, nil
			local a5 = classify_fn(db5, "tcp", 443, "93.184.216.34", query_host)
			if a5 ~= nil then
				return false, "bare TLD '" .. tld .. "' hijacked multi-label host: " .. query_host
			end
			return true
		end
	)

	-- P3.2: Exclusion tombstone persistence across seed_presets & sigrestore
	local preset_candidates = {}
	for _, p in ipairs(presetsm.presets or {}) do
		if type(p.hosts) == "table" and #p.hosts >= 2 then
			preset_candidates[#preset_candidates + 1] = p
		end
	end
	pbt.forall("P3.2 exclusion tombstone persists across seed_presets & clears on sigrestore",
		pbt.record({
			pidx = pbt.int(1, math.max(1, #preset_candidates)),
			h_offset = pbt.int(0, 10),
		}),
		function(c)
			local preset = preset_candidates[c.pidx]
			local target_host = preset.hosts[(c.h_offset % #preset.hosts) + 1]:lower()
			local adir = mksub("s3_tomb")
			local apps_db = { seq = 0, apps = {} }
			appsm.setup({
				APPSTAT_FILE = adir .. "/appstats.json",
				APPIPS_FILE = adir .. "/app_ips.json",
				QOS_FILE = adir .. "/app_qos.json",
				PREFS_FILE = adir .. "/ui_prefs.json",
				QOS_LEVELS = { cs1 = "1:15", ef = "1:11" },
				load_apps = function() return apps_db end,
				save_apps = function(d) apps_db = d; return true end,
				load_appips = function() return {} end,
				load_qos = function() return { seq = 0, rules = {} } end,
				load_json_map = jsonm.load,
				save_json_map = jsonm.save,
				normalize_ip = netm.normalize_ip,
				is_private_ip = netm.is_private_ip,
				trim = trim,
				sig_usable = function(sig) return (sig.host and sig.host ~= "") or (sig.ip and sig.ip ~= "") end,
				ok = function(t) t = t or {}; t.success = true; t.running = true; return t end,
				err = function(m) return { success = false, running = true, error = m } end,
			})
			appsm.seed_presets(apps_db, false)
			local function find_app()
				for _, a in ipairs(apps_db.apps) do
					if a.name == preset.name then return a end
				end
			end
			local app = find_app()
			if not app then return false, "preset app missing after seed" end
			local del_idx = nil
			for i, sg in ipairs(app.sigs or {}) do
				if (sg.host or ""):lower() == target_host then del_idx = i; break end
			end
			if not del_idx then return false, "target host missing" end

			local rd = appsm.sigdel(preset.name, del_idx)
			if not rd or not rd.success then return false, "sigdel failed" end

			-- Re-seed presets: excluded host MUST NOT return
			appsm.seed_presets(apps_db, false)
			app = find_app()
			for _, sg in ipairs(app.sigs or {}) do
				if (sg.host or ""):lower() == target_host then
					return false, "excluded sig resurrected by seed_presets: " .. target_host
				end
			end

			-- sigrestore MUST clear tombstone and restore preset host
			local rr = appsm.sigrestore(preset.name)
			if not rr or not rr.success then return false, "sigrestore failed" end
			app = find_app()
			local restored = false
			for _, sg in ipairs(app.sigs or {}) do
				if (sg.host or ""):lower() == target_host then restored = true; break end
			end
			if not restored then
				return false, "sigrestore did not restore host: " .. target_host
			end
			if app.excluded ~= nil and #app.excluded > 0 then
				return false, "sigrestore left non-empty excluded list"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P3.3: is_learnable_app_ip hygiene & generic-IP ambiguity guard
	pbt.forall("P3.3a IDX.is_learnable_app_ip hygiene",
		pbt.record({
			pub = pbt.ipv4_public(),
			bad = pbt.pick({
				"0.0.0.0", "10.0.0.1", "127.0.0.1", "172.16.0.1", "172.31.1.1",
				"192.168.1.5", "169.254.1.1", "100.64.0.1", "100.127.0.1",
				"198.18.0.1", "198.19.255.254", "224.0.0.1", "255.255.255.255",
				"1.1.1.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "223.5.5.5",
				"114.114.114.114", "119.29.29.29", "2001:db8::1", "not-an-ip", "",
			}),
		}),
		function(c)
			if not IDX_t then return false, "harness missing" end
			if not IDX_t.is_learnable_app_ip(c.pub) then
				return false, "rejected valid public IP: " .. c.pub
			end
			if IDX_t.is_learnable_app_ip(c.bad) then
				return false, "accepted non-learnable IP: " .. c.bad
			end
			return true
		end
	)

	pbt.forall("P3.3b IDX.appip_lookup generic-IP ambiguity guard & non-generic priority",
		pbt.ipv4_public(),
		function(ip)
			if not IDX_t then return false, "harness missing" end
			local db_amb = {
				apps = {
					{ id = 1, name = "GenA", class = "other", feed = "1", generic = true, sigs = {} },
					{ id = 2, name = "GenB", class = "other", feed = "1", generic = true, sigs = {} },
				},
			}
			-- Single generic owner -> resolves
			IDX_t.appips = { GenA = { ip } }
			IDX_t.appip_rev, IDX_t.appip_rev_gen, IDX_t.appip_src = nil, nil, nil
			local r1 = IDX_t.appip_lookup(db_amb, ip)
			if not r1 or r1.name ~= "GenA" then
				return false, "single generic owner failed to resolve"
			end
			-- Two generic owners sharing same IP -> ambiguous -> nil!
			IDX_t.appips = { GenA = { ip }, GenB = { ip } }
			IDX_t.appip_rev, IDX_t.appip_rev_gen, IDX_t.appip_src = nil, nil, nil
			local r2 = IDX_t.appip_lookup(db_amb, ip)
			if r2 ~= nil then
				return false, "ambiguous generic IP resolved to: " .. tostring(r2.name)
			end
			-- Non-generic beats generic
			local db_prio = {
				apps = {
					{ id = 1, name = "GenA", class = "other", feed = "1", generic = true, sigs = {} },
					{ id = 2, name = "CuratedB", class = "video", curated = true, generic = false, sigs = {} },
				},
			}
			IDX_t.appips = { GenA = { ip }, CuratedB = { ip } }
			IDX_t.appip_rev, IDX_t.appip_rev_gen, IDX_t.appip_src = nil, nil, nil
			local r3 = IDX_t.appip_lookup(db_prio, ip)
			if not r3 or r3.name ~= "CuratedB" then
				return false, "non-generic did not beat generic"
			end
			return true
		end
	)

	-- P3.4: parse_game_expr / format_game_expr / interval-merge soundness (CE-13) & dry_run purity
	local g_p1 = CORE_SRC:find("IDX.normalize_game_mode = function(", 1, true)
	local g_p2 = g_p1 and CORE_SRC:find("\n-- ---- 流量标记诊断", g_p1, true)
	local g_m1 = CORE_SRC:find("local function load_gameqos()", 1, true)
	local g_m2 = g_m1 and CORE_SRC:find("\nfunction render_qos_rules()", g_m1, true)
	local gdir = mksub("s3_gameqos")
	local gqos_apply_calls = 0
	local genv = nil
	if g_p1 and g_p2 and g_m1 and g_m2 then
		local hsrc = [[
			local D = ...
			local IDX = {}
			local methods = {}
			local STATE_DIR = D.STATE_DIR
			local GAME_DSCP = "ef"
			local TAG_DSCP = { realtime = "ef", video = "cs4", normal = "cs0", background = "af11", bulk = "cs1" }
			local TIER_ORDER = { "realtime", "video", "normal", "background", "bulk" }
			local TIER_FOR_GROUP = {}
			local load_json_map = D.load_json_map
			local save_json_map = D.save_json_map
			local load_apps = function() return { apps = {} } end
			local load_qos = function() return { seq = 0, rules = {} } end
			local load_appips = function() return {} end
			local honk_group_targets = function() return {} end
			local normalize_ip = D.normalize_ip
			local is_trusted_proxy = function() return false end
			local set_name_for = function(a) return "app_" .. tostring(a) end
			local apply_qos = D.apply_qos
			local shq = D.shq
			local sys = D.sys
			local jsonm = D.jsonm
			local nixio = { getpid = function() return 4242 end }
			local ok = D.ok
			local err = D.err
		]] .. CORE_SRC:sub(g_p1, g_p2) .. "\n" .. CORE_SRC:sub(g_m1, g_m2)
			.. "\nreturn { IDX = IDX, methods = methods }\n"
		local gloader, gerr = loadstring(hsrc, "pbt_gameqos_harness")
		if gloader then
			genv = gloader({
				STATE_DIR = gdir,
				load_json_map = jsonm.load,
				save_json_map = jsonm.save,
				normalize_ip = netm.normalize_ip,
				apply_qos = function() gqos_apply_calls = gqos_apply_calls + 1; return true end,
				shq = jsonm.shq,
				jsonm = jsonm,
				sys = { exec = function() return "\n__RC__=0" end },
				ok = function(t) t = t or {}; t.success = true; t.running = true; return t end,
				err = function(m) return { success = false, running = true, error = m } end,
			})
		else
			pbt.check("Suite 3 Game QoS harness compile", false, gerr)
		end
	end

	local function port_bounds(tok)
		local lo, hi = tok:match("^(%d+)%-(%d+)$")
		if lo then return tonumber(lo), tonumber(hi) end
		local n = tonumber(tok)
		return n, n
	end

	pbt.forall("P3.4a parse_game_expr rejects tcp/udp mix & roundtrips format_game_expr",
		pbt.record({
			p1 = pbt.int(1000, 9000),
			p2 = pbt.int(1000, 9000),
			len = pbt.int(64, 1500),
		}),
		function(c)
			if not genv then return false, "gameqos harness missing" end
			local mix = string.format("udp:%d & tcp:%d", c.p1, c.p2)
			local pmix = genv.IDX.parse_game_expr(mix)
			if pmix ~= nil then
				return false, "allowed tcp+udp mix in same AND branch: " .. mix
			end
			local expr = string.format("len<%d & udp:%d | tcp:%d", c.len, c.p1, c.p2)
			local p1, e1 = genv.IDX.parse_game_expr(expr)
			if not p1 then return false, "parse failed: " .. tostring(e1) end
			local f1 = genv.IDX.format_game_expr(p1)
			local p2, e2 = genv.IDX.parse_game_expr(f1)
			if not p2 then return false, "reparse failed: " .. tostring(e2) end
			local f2 = genv.IDX.format_game_expr(p2)
			if f1 ~= f2 then
				return false, string.format("format not idempotent: %s ~= %s", f1, f2)
			end
			return true
		end
	)

	pbt.forall("P3.4b parse_game_expr merges overlapping/adjacent port intervals strictly disjoint & sorted (CE-13)",
		pbt.list(pbt.record({
			lo = pbt.int(3000, 3050),
			span = pbt.int(0, 20),
		}), 2, 8),
		function(ranges)
			if not genv then return false, "gameqos harness missing" end
			local toks = {}
			for _, r in ipairs(ranges) do
				local hi = math.min(65535, r.lo + r.span)
				toks[#toks + 1] = (r.lo == hi) and tostring(r.lo) or (tostring(r.lo) .. "-" .. tostring(hi))
			end
			local expr = table.concat(toks, ", ")
			local parsed, perr = genv.IDX.parse_game_expr(expr)
			if not parsed or #parsed.branches ~= 1 then
				return false, "parse failed: " .. tostring(perr)
			end
			local pos = parsed.branches[1].pos
			local prev_hi = nil
			for _, tok in ipairs(pos) do
				local lo, hi = port_bounds(tok)
				if not lo or not hi or lo > hi then
					return false, "invalid port token: " .. tostring(tok)
				end
				if prev_hi ~= nil and lo <= prev_hi + 1 then
					return false, string.format("overlapping/unmerged intervals in %s: prev_hi=%d, next_lo=%d",
						table.concat(pos, ", "), prev_hi, lo)
				end
				prev_hi = hi
			end
			return true
		end
	)

	pbt.forall("P3.4c gameqosset dry_run purity (no state mutation, no apply_qos)",
		pbt.record({
			ip = pbt.map(pbt.int(10, 200), function(d) return "192.168.1." .. tostring(d) end),
			port = pbt.int(2000, 60000),
		}),
		function(c)
			if not genv then return false, "gameqos harness missing" end
			local cfg_path = gdir .. "/gameqos.json"
			local sentinel = { enabled = false, devices = {}, extra_ports = {}, interval = 15 }
			jsonm.save(cfg_path, sentinel)
			local before_raw = read_all(cfg_path)
			gqos_apply_calls = 0
			local r = genv.methods.gameqosset(true, { { ip = c.ip, mode = "or", extra_ports = tostring(c.port) } }, nil, 5, true)
			local after_raw = read_all(cfg_path)
			if not r or r.success ~= true or r.dry_run ~= true then
				return false, "dry_run failed: " .. tostring(r and r.error)
			end
			if before_raw ~= after_raw then
				return false, "dry_run mutated gameqos.json"
			end
			if gqos_apply_calls ~= 0 then
				return false, "dry_run called apply_qos"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 20) }
	)

	-- P3.5a: is_trusted_proxy CIDR coverage (exact, /32, /24, 0.0.0.0/0) (CE-3)
	local tp_s = CORE_SRC:find("local _proxy_cache", 1, true)
	local tp_e = tp_s and CORE_SRC:find("\nextract_forwarded = function(", tp_s, true)
	local tp_loader = (tp_s and tp_e) and loadstring([[
		local netm = require "zora.net"
		local jsonm = require "zora.json"
		local PROXY_FILE = ...
		local is_trusted_proxy
		local cidr_match = netm.cidr_match
		local normalize_ip = netm.normalize_ip
		local load_json_map = jsonm.load
	]] .. CORE_SRC:sub(tp_s, tp_e - 1) .. "\nreturn is_trusted_proxy\n", "pbt_tp_p35") or nil

	pbt.forall("P3.5a is_trusted_proxy catches exact IP, /32, /24, and 0.0.0.0/0 (CE-3)",
		pbt.ipv4_public(),
		function(ip)
			if not tp_loader then return false, "is_trusted_proxy harness missing" end
			local pf = mksub("s3_tp") .. "/trusted_proxies.json"
			jsonm.save(pf, { [ip] = true })
			local is_tp = tp_loader(pf)
			local a, b, c3 = ip:match("^(%d+)%.(%d+)%.(%d+)%.")
			local s24 = a .. "." .. b .. "." .. c3 .. ".0/24"
			local disjoint = (tonumber(a) == 198) and "203.0.113.1" or "198.51.100.1"
			if not is_tp(ip) then return false, "missed exact IP" end
			if not is_tp(ip .. "/32") then return false, "missed /32" end
			if not is_tp(s24) then return false, "missed covering /24: " .. s24 end
			if not is_tp("0.0.0.0/0") then return false, "missed 0.0.0.0/0" end
			if is_tp(disjoint) then return false, "false positive on disjoint IP: " .. disjoint end
			return true
		end
	)

	-- P3.5b: Backslash rejection in app names/comments (CE-4)
	pbt.forall("P3.5b backslash injection rejected in sigadd, qosadd & importconfig app_qos (CE-4)",
		pbt.map(pbt.tuple(pbt.string(1, 6, "abcdef"), pbt.string(0, 6, "abcdef")),
			function(t) return t[1] .. "\\" .. t[2] end),
		function(bad_app)
			local bdir = mksub("s3_bs")
			local apps_db = { seq = 0, apps = {} }
			appsm.setup({
				APPSTAT_FILE = bdir .. "/st.json",
				APPIPS_FILE = bdir .. "/ips.json",
				QOS_FILE = bdir .. "/qos.json",
				QOS_LEVELS = { cs1 = "1:15", ef = "1:11" },
				load_apps = function() return apps_db end,
				save_apps = function(d) apps_db = d; return true end,
				load_appips = function() return {} end,
				load_qos = function() return { seq = 0, rules = {} } end,
				apply_qos = function() return true end,
				load_json_map = jsonm.load,
				save_json_map = jsonm.save,
				normalize_ip = netm.normalize_ip,
				is_private_ip = netm.is_private_ip,
				trim = trim,
				sig_usable = function() return true end,
				ok = function(t) t = t or {}; t.success = true; return t end,
				err = function(m) return { success = false, error = m } end,
			})
			local r1 = appsm.sigadd(bad_app, "tcp", "443", "app.example.com")
			if r1 and r1.success == true then
				return false, "sigadd accepted backslash app name: " .. bad_app
			end
			local r2 = appsm.qosadd("192.168.1.10", bad_app, "cs1")
			if r2 and r2.success == true then
				return false, "qosadd accepted backslash app name: " .. bad_app
			end
			sysm.setup({
				state_dir = bdir,
				files = { app_qos = bdir .. "/qos.json" },
				deps = {
					read_all = read_all, load_json_map = jsonm.load, save_json_map = jsonm.save,
					load_state = function() return {} end,
					lock_acquire = function(p) return jsonm.lock(p, 2) end,
					lock_release = function(lk) jsonm.unlock(lk) end,
					render_rules = function() end, reload_firewall = function() end,
					normalize_mac = netm.normalize_mac, normalize_ip = netm.normalize_ip,
					is_domain_token = domm.is_token,
				},
			})
			local r3 = sysm.importconfig({ data = { app_qos = { rules = { { ip = "192.168.1.10", app = bad_app, dscp = "cs1" } } } } })
			if r3 and r3.success == true then
				return false, "importconfig accepted backslash app name: " .. bad_app
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P3.6: Static Runtime Invariants (INV-R1)
	local lua_files = {}
	local zdir_it = fs.dir("./root/usr/lib/lua/zora")
	if zdir_it then
		for name in zdir_it do
			if name:match("%.lua$") then
				lua_files[#lua_files + 1] = "./root/usr/lib/lua/zora/" .. name
			end
		end
	end
	table.sort(lua_files)
	lua_files[#lua_files + 1] = "./root/usr/libexec/rpcd/zora.core"
	lua_files[#lua_files + 1] = "./root/usr/libexec/zora-realip"
	lua_files[#lua_files + 1] = "./root/usr/sbin/zora-dnslearn"

	-- Strip comments & string literals from Lua source before scanning for Lua 5.3 bitwise operators
	local function strip_lua_code(src)
		local out = {}
		local i, n = 1, #src
		while i <= n do
			local c = src:sub(i, i)
			if c == "-" and src:sub(i, i + 1) == "--" then
				local eq = src:match("^%[(=*)%[", i + 2)
				if eq then
					local close = "]" .. eq .. "]"
					local _, ce = src:find(close, i + 4 + #eq, true)
					i = ce and (ce + 1) or (n + 1)
				else
					local nl = src:find("\n", i + 2, true)
					out[#out + 1] = "\n"
					i = nl and (nl + 1) or (n + 1)
				end
			elseif c == '"' or c == "'" then
				i = i + 1
				while i <= n do
					local ch = src:sub(i, i)
					if ch == "\\" then i = i + 2
					elseif ch == c then i = i + 1; break
					else i = i + 1 end
				end
				out[#out + 1] = " "
			elseif c == "[" then
				local eq = src:match("^%[(=*)%[", i)
				if eq then
					local close = "]" .. eq .. "]"
					local _, ce = src:find(close, i + 2 + #eq, true)
					out[#out + 1] = " "
					i = ce and (ce + 1) or (n + 1)
				else
					out[#out + 1] = c
					i = i + 1
				end
			else
				out[#out + 1] = c
				i = i + 1
			end
		end
		return table.concat(out)
	end

	local crlf_bad, bit_bad, compile_bad = {}, {}, {}
	for _, f in ipairs(lua_files) do
		local raw = read_all(f)
		if not raw then
			compile_bad[#compile_bad + 1] = f .. ": unreadable"
		else
			if raw:find("\r", 1, true) then
				crlf_bad[#crlf_bad + 1] = f
			end
			local fn, lerr = loadfile(f)
			if not fn then
				compile_bad[#compile_bad + 1] = f .. ": " .. tostring(lerr)
			end
			local code = strip_lua_code(raw)
			if code:find("<<", 1, true) or code:find(">>", 1, true) or code:find("//", 1, true)
				or code:find("[&|]") then
				bit_bad[#bit_bad + 1] = f
			end
		end
	end
	pbt.check("P3.6a INV-R1: 0 CRLF across all root Lua files & zora.core",
		#crlf_bad == 0, crlf_bad)
	pbt.check("P3.6b INV-R1: 0 Lua 5.3 bitwise operators & clean Lua 5.1 compile across all root Lua files",
		#bit_bad == 0 and #compile_bad == 0, { bit = bit_bad, compile = compile_bad })

	-- Count top-level locals in zora.core
	local top_locals = 0
	for line in (CORE_SRC .. "\n"):gmatch("([^\n]*)\n") do
		if line:match("^local%s+function%s+[%a_]") then
			top_locals = top_locals + 1
		else
			local decl = line:match("^local%s+([%a_][^=]*)")
			if decl then
				decl = decl:gsub("%-%-.*$", "")
				for name in decl:gmatch("[%a_][%w_]*") do
					top_locals = top_locals + 1
				end
			end
		end
	end
	pbt.check("P3.6c INV-R1: zora.core top-level locals < 200",
		top_locals < 200 and top_locals > 0, { top_locals = top_locals })

	-- Verify zora.core list == HANDLERS and ACL alignment
	local list_set = {}
	local list_s = CORE_SRC:find("IDX.RPC_SCHEMA = {", 1, true)
	local list_e = list_s and CORE_SRC:find("\n}", list_s, true)
	if list_s and list_e then
		for m in CORE_SRC:sub(list_s, list_e):gmatch("\n\t([%a_][%w_]*)%s*=") do
			list_set[m] = true
		end
	else
		local arg_s = CORE_SRC:find('if arg[1] == "list"', 1, true)
			or CORE_SRC:find('if arg and arg[1] == "list"', 1, true)
		list_s = CORE_SRC:find("local s2 = jsonc.stringify({", arg_s or 1, true)
		list_e = list_s and CORE_SRC:find("\n\t})", list_s, true)
		if list_s and list_e then
			for m in CORE_SRC:sub(list_s, list_e):gmatch("\n\t\t([%a_][%w_]*)%s*=") do
				list_set[m] = true
			end
		end
	end
	local h_s = CORE_SRC:find("local HANDLERS = {", 1, true)
	local h_e = h_s and CORE_SRC:find("\n}", h_s, true)
	local h_set = {}
	if h_s and h_e then
		for m in CORE_SRC:sub(h_s, h_e):gmatch("\n\t([%a_][%w_]*)%s*=") do
			h_set[m] = true
		end
	end
	local acl_raw = read_all("./root/usr/share/rpcd/acl.d/zora-core.json") or ""
	local acl_doc = jsonc.parse(acl_raw) or {}
	local zacl = acl_doc["zora-core"] or {}
	local acl_set = {}
	for _, m in ipairs((zacl.read and zacl.read.ubus and zacl.read.ubus["zora.core"]) or {}) do acl_set[m] = true end
	for _, m in ipairs((zacl.write and zacl.write.ubus and zacl.write.ubus["zora.core"]) or {}) do acl_set[m] = true end

	local DAEMON_ONLY = {
		ensure_dnsmasq = true, exportfile = true, feedrefreshdue = true, geoinfo = true,
		honkpoll = true, logevent = true, ouienrich = true, probe = true, qosrefresh = true,
		tick = true, wanpulsesample = true,
	}
	-- v4 zorad-only RPCs listed in rpcd ACL for LuCI; not implemented in legacy Lua zora.core.
	local V4_ZORAD_ONLY = {
		dnslog = true, ebpfstats = true, flowlog = true, snapshotslice = true,
	}
	local list_only, h_only, acl_missing_from_core, unacl_ui = {}, {}, {}, {}
	for m in pairs(list_set) do
		if not h_set[m] then list_only[#list_only + 1] = m end
		if not acl_set[m] and not DAEMON_ONLY[m] then unacl_ui[#unacl_ui + 1] = m end
	end
	for m in pairs(h_set) do
		if not list_set[m] then h_only[#h_only + 1] = m end
	end
	for m in pairs(acl_set) do
		if (not list_set[m] or not h_set[m]) and not V4_ZORAD_ONLY[m] then
			acl_missing_from_core[#acl_missing_from_core + 1] = m
		end
	end
	pbt.check("P3.6d INV-R1: zora.core list == HANDLERS and matches acl.d/zora-core.json",
		#list_only == 0 and #h_only == 0 and #acl_missing_from_core == 0 and #unacl_ui == 0 and next(list_set) ~= nil,
		{ list_only = list_only, h_only = h_only, acl_missing = acl_missing_from_core, unacl_ui = unacl_ui })
end)()

-- =========================================================================
-- SUITE 4: traffic / presence / devapps / Schedules
-- =========================================================================
;(function()
	-- Extract real sched_active from zora.core (0..6, 0=Sun)
	local zs_s = CORE_SRC:find("local function hm_to_min(", 1, true)
	local zs_e = zs_s and CORE_SRC:find("\nlocal function sched_rule_by_id(", zs_s, true)
	local zora_sched_active = nil
	if zs_s and zs_e then
		local loader = loadstring(CORE_SRC:sub(zs_s, zs_e - 1) .. "\nreturn sched_active\n", "pbt_zora_sched")
		if loader then zora_sched_active = loader() end
	end

	-- Extract real rule_schedule_active from traffic.lua (1..7, 1=Mon..7=Sun)
	local traf_src = read_all("./root/usr/lib/lua/zora/traffic.lua") or ""
	local ts_s = traf_src:find("local function hm_to_min(", 1, true)
	local ts_e = ts_s and traf_src:find("\nlocal function build_limit_nft(", ts_s, true)
	local traf_sched_active = nil
	if ts_s and ts_e then
		local loader = loadstring(traf_src:sub(ts_s, ts_e - 1) .. "\nreturn rule_schedule_active\n", "pbt_traf_sched")
		if loader then traf_sched_active = loader() end
	end

	-- P4.1a: EXHAUSTIVE 7 x 1440 = 10,080-minute weekly overnight schedule algebra across all 3 engines
	local function fmt_hm(m)
		return string.format("%02d:%02d", math.floor(m / 60), m % 60)
	end

	-- Fixed winter Sunday 00:00:00 local time (no DST transitions in January)
	local week_base = os.time({ year = 2026, month = 1, day = 4, hour = 0, min = 0, sec = 0 })

	local exhaustive_cases = {
		{ name = "same-day weekday",      s = 9 * 60,       e = 17 * 60 + 30, iso_days = { 1, 2, 3, 4, 5 } },
		{ name = "overnight weekday",     s = 22 * 60,      e = 7 * 60,       iso_days = { 1, 2, 3, 4, 5 } },
		{ name = "overnight sun-wrap",    s = 23 * 60 + 15, e = 6 * 60 + 45,  iso_days = { 7 } },
		{ name = "overnight sat+sun",     s = 21 * 60,      e = 8 * 60,       iso_days = { 6, 7 } },
		{ name = "midnight-boundary",     s = 0,            e = 1,            iso_days = { 1, 4, 7 } },
		{ name = "almost-full-day wrap",  s = 23 * 60 + 59, e = 23 * 60 + 58, iso_days = { 3 } },
	}

	local sched_ok, sched_err = true, nil
	if not zora_sched_active or not traf_sched_active then
		sched_ok, sched_err = false, "failed to extract schedule engines"
	else
		for _, tc in ipairs(exhaustive_cases) do
			local start_s, stop_s = fmt_hm(tc.s), fmt_hm(tc.e)
			local z_days, iso_set = {}, {}
			for _, d in ipairs(tc.iso_days) do
				iso_set[d] = true
				z_days[#z_days + 1] = (d == 7) and 0 or d
			end
			local z_rule = { start = start_s, stop = stop_s, days = z_days, enabled = true }
			local d_sched = { start = start_s, stop = stop_s, days = tc.iso_days }
			local t_rule = { start = start_s, stop = stop_s, days = tc.iso_days, enabled = true }

			local cnt_z, cnt_d, cnt_t = 0, 0, 0
			local expected = #tc.iso_days * ((tc.e - tc.s) % 1440)
			for m = 0, 10079 do
				local ts = week_base + m * 60
				local az = zora_sched_active(z_rule, ts) == true
				local ad = devappsm.is_schedule_active(d_sched, ts) == true
				local at = traf_sched_active(t_rule, ts) == true
				if az ~= ad or az ~= at then
					sched_ok = false
					sched_err = string.format("%s m=%d disagree: zora=%s devapps=%s traffic=%s",
						tc.name, m, tostring(az), tostring(ad), tostring(at))
					break
				end
				if az then cnt_z = cnt_z + 1 end
				if ad then cnt_d = cnt_d + 1 end
				if at then cnt_t = cnt_t + 1 end

				-- Verify inclusive start on every scheduled day & exclusive stop
				local day_idx = math.floor(m / 1440) -- 0=Sun, 1=Mon..6=Sat
				local iso_d = (day_idx == 0) and 7 or day_idx
				local min_in_day = m % 1440
				if iso_set[iso_d] and min_in_day == tc.s and not az then
					sched_ok = false
					sched_err = tc.name .. " inclusive start failed at m=" .. tostring(m)
					break
				end
				local stop_day_iso = (tc.s < tc.e) and iso_d or ((iso_d == 1) and 7 or (iso_d - 1))
				if iso_set[stop_day_iso] and min_in_day == tc.e then
					-- Only active at stop minute if today ALSO starts a new window covering tc.e (impossible since start==stop disallowed and if s<e today's window ends at e; if s>e today's window starts at s > e)
					if az then
						sched_ok = false
						sched_err = tc.name .. " exclusive stop violated at m=" .. tostring(m)
						break
					end
				end
			end
			if not sched_ok then break end
			if cnt_z ~= expected or cnt_d ~= expected or cnt_t ~= expected then
				sched_ok = false
				sched_err = string.format("%s duration mismatch: z=%d d=%d t=%d expected=%d",
					tc.name, cnt_z, cnt_d, cnt_t, expected)
				break
			end
		end
	end
	pbt.check("P4.1a EXHAUSTIVE 10,080-minute weekly overnight schedule algebra (zora.core / devapps / traffic)",
		sched_ok, sched_err)

	-- P4.1b: traffic.limitset days="0" maps to Sunday (7), NOT empty/every-day (CE-14)
	pbt.forall("P4.1b traffic.limitset maps days='0' -> Sunday (7) (CE-14)",
		pbt.pick({ "0", "0,6", { 0 }, { 0, 1 } }),
		function(days_in)
			local ldir = mksub("s4_limit")
			local lfile = ldir .. "/limits.json"
			local livef = ldir .. "/live.json"
			local res
			with_sys_stub(
				function(cmd)
					if tostring(cmd):find("network.lan.ipaddr", 1, true) then return "192.168.1.1\n" end
					return ""
				end,
				function() return 0 end,
				function()
					trafficm.setup({
						STATE_DIR = ldir,
						LIMIT_FILE = lfile,
						LIVE_FILE = livef,
						LOCK_FILE = ldir .. "/traffic.lock",
						lan_prefix = function() return "192.168.1." end,
						ok = function(t) t = t or {}; t.success = true; return t end,
						err = function(m) return { success = false, error = m } end,
					})
					res = trafficm.limitset("192.168.1.50", "aa:bb:cc:dd:ee:01", 10, 20, 0, days_in, "22:00", "07:00", true, "ce14")
				end
			)
			if not res or not res.success or not res.rule then
				return false, "limitset failed: " .. tostring(res and res.error)
			end
			local has_sun = false
			for _, d in ipairs(res.rule.days or {}) do
				if tonumber(d) == 7 then has_sun = true end
			end
			if not has_sun or #(res.rule.days or {}) == 0 then
				return false, "days='0' was dropped instead of mapped to Sunday (7): " .. pbt.pretty(res.rule.days)
			end
			return true
		end,
		{ runs = 8 }
	)

	-- P4.2a: traffic.series conservation (sum(points) == totals, monotonic ts, #points <= max_points)
	pbt.forall("P4.2a traffic.series sum(points)==totals, monotonic ts, #points<=max_points (3m/1h/24h/7d/30d)",
		pbt.record({
			span = pbt.pick({ "3m", "1h", "24h", "7d", "30d" }),
			max_pts = pbt.int(30, 360),
			seed_val = pbt.int(100, 99999),
		}),
		function(c)
			local tdir = mksub("s4_series")
			local now = 1767225600 + 3600 * 18 + 1800 -- 2026-01-01 18:30:00
			local ring = {}
			for i = 0, 59 do
				ring[#ring + 1] = { ts = now - (59 - i) * 2, dd = c.seed_val + i, du = i * 3, pd = c.seed_val, pu = 10 }
			end
			local mins = { v = 1, last_flush = now, pts = {} }
			local m_end = math.floor(now / 60) * 60
			for i = 0, 119 do
				mins.pts[#mins.pts + 1] = { m_end - (119 - i) * 60, c.seed_val + i, i * 5, c.seed_val, i }
			end
			local hours, days = {}, {}
			for h = 0, 168 do
				local ht = now - h * 3600
				hours[os.date("%Y-%m-%d %H", ht)] = { dd = c.seed_val + h, du = h * 7, pd = c.seed_val, pu = 12 }
			end
			for d = 0, 30 do
				local dt = now - d * 86400
				days[os.date("%Y-%m-%d", dt)] = { dd = c.seed_val * 10 + d, du = d * 100, pd = c.seed_val, pu = 50 }
			end
			jsonm.save(tdir .. "/live.json", { ts = now, ring = ring })
			jsonm.save(tdir .. "/mins.json", mins)
			jsonm.save(tdir .. "/hist.json", { hours = hours, days = days, updated = now })
			os.remove(tdir .. "/mincur.json")

			trafficm.setup({
				STATE_DIR = tdir,
				LIVE_FILE = tdir .. "/live.json",
				MINS_TMP = tdir .. "/mins.json",
				MINS_FILE = tdir .. "/mins_f.json",
				MINCUR_TMP = tdir .. "/mincur.json",
				HIST_TMP = tdir .. "/hist.json",
				HIST_FILE = tdir .. "/hist_f.json",
				now_fn = function() return now end,
			})
			local r = trafficm.series({ span = c.span, max_points = c.max_pts })
			if not r or not r.success then return false, "series failed" end
			local pts = r.points or {}
			if #pts > c.max_pts then
				return false, string.format("#pts=%d > max_points=%d", #pts, c.max_pts)
			end
			local sdd, sdu, spd, spu = 0, 0, 0, 0
			local prev_t = nil
			for _, p in ipairs(pts) do
				if prev_t ~= nil and p.t <= prev_t then
					return false, "timestamps not strictly monotonic"
				end
				prev_t = p.t
				sdd = sdd + (tonumber(p.dd) or 0)
				sdu = sdu + (tonumber(p.du) or 0)
				spd = spd + (tonumber(p.pd) or 0)
				spu = spu + (tonumber(p.pu) or 0)
			end
			if sdd ~= r.totals.dd or sdu ~= r.totals.du or spd ~= r.totals.pd or spu ~= r.totals.pu then
				return false, "sum(points) ~= totals"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P4.2b: traffic.series 3m dt >= 2 step_sec & byte conservation (CE-7)
	pbt.forall("P4.2b traffic.series 3m byte conservation under dt >= 2 sampling (CE-7)",
		pbt.record({
			dt = pbt.pick({ 2, 3, 4 }),
			rate = pbt.int(1000, 50000),
			n = pbt.int(10, 30),
		}),
		function(c)
			local tdir = mksub("s4_ce7")
			local now = 1767225600 + 3600
			local ring = {}
			for i = 0, c.n - 1 do
				ring[#ring + 1] = { ts = now - (c.n - 1 - i) * c.dt, dt = c.dt, dd = c.rate, du = 0, pd = 0, pu = 0 }
			end
			jsonm.save(tdir .. "/live.json", { ts = now, dt = c.dt, ring = ring })
			os.remove(tdir .. "/mins.json")
			os.remove(tdir .. "/mincur.json")
			jsonm.save(tdir .. "/hist.json", { hours = {}, days = {}, updated = now })
			trafficm.setup({
				STATE_DIR = tdir,
				LIVE_FILE = tdir .. "/live.json",
				MINS_TMP = tdir .. "/mins.json",
				MINS_FILE = tdir .. "/mins_f.json",
				MINCUR_TMP = tdir .. "/mincur.json",
				HIST_TMP = tdir .. "/hist.json",
				HIST_FILE = tdir .. "/hist_f.json",
				now_fn = function() return now end,
			})
			local r = trafficm.series({ span = "3m", max_points = 180 })
			local expected_bytes = c.n * c.rate * c.dt
			local sum_dd = 0
			for _, p in ipairs(r.points or {}) do sum_dd = sum_dd + (tonumber(p.dd) or 0) end
			if sum_dd ~= r.totals.dd then
				return false, string.format("3m sum(points)=%d ~= totals.dd=%d", sum_dd, r.totals.dd)
			end
			if r.totals.dd ~= expected_bytes then
				return false, string.format("3m totals.dd=%d ~= expected dt-weighted bytes %d", r.totals.dd, expected_bytes)
			end
			if r.peak_bps ~= c.rate then
				return false, string.format("3m peak_bps=%d ~= actual rate %d (dt=%d)", r.peak_bps, c.rate, c.dt)
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 20) }
	)

	-- P4.2c: traffic.series 24h partial-hour backfill & remainder conservation (CE-8)
	pbt.forall("P4.2c traffic.series 24h partial-hour backfill & remainder conservation (CE-8)",
		pbt.record({
			rem = pbt.int(1, 59),
			base_k = pbt.int(1, 100),
			split_min = pbt.int(10, 50),
		}),
		function(c)
			local tdir = mksub("s4_ce8")
			-- Align now cleanly to an exact hour + 59m so 24h covers 24 whole hours
			local hr_now = math.floor((1767225600 + 3600 * 24) / 3600) * 3600
			local now = hr_now + 59 * 60
			-- Full historical hour 3 hours ago with non-multiple-of-60 bytes
			local full_hr_ts = hr_now - 3 * 3600
			local full_hr_bytes = c.base_k * 60 + c.rem
			-- Partial hour 1 hour ago: minute data starts at split_min, hour total has extra bytes from pre-split minutes
			local part_hr_ts = hr_now - 3600
			local pre_bytes = 600 + c.rem
			local post_per_min = 100
			local post_count = 60 - c.split_min
			local part_hr_total = pre_bytes + post_per_min * post_count

			local hours = {
				[os.date("%Y-%m-%d %H", full_hr_ts)] = { dd = full_hr_bytes, du = 0, pd = 0, pu = 0 },
				[os.date("%Y-%m-%d %H", part_hr_ts)] = { dd = part_hr_total, du = 0, pd = 0, pu = 0 },
			}
			local mpts = {}
			for m = c.split_min, 59 do
				mpts[#mpts + 1] = { part_hr_ts + m * 60, post_per_min, 0, 0, 0 }
			end
			jsonm.save(tdir .. "/live.json", { ts = now, ring = {} })
			jsonm.save(tdir .. "/mins.json", { v = 1, last_flush = now, pts = mpts })
			os.remove(tdir .. "/mincur.json")
			jsonm.save(tdir .. "/hist.json", { hours = hours, days = {}, updated = now })

			trafficm.setup({
				STATE_DIR = tdir,
				LIVE_FILE = tdir .. "/live.json",
				MINS_TMP = tdir .. "/mins.json",
				MINS_FILE = tdir .. "/mins_f.json",
				MINCUR_TMP = tdir .. "/mincur.json",
				HIST_TMP = tdir .. "/hist.json",
				HIST_FILE = tdir .. "/hist_f.json",
				now_fn = function() return now end,
			})
			local r = trafficm.series({ span = "24h", max_points = 360 })
			local expected = full_hr_bytes + part_hr_total
			if r.totals.dd ~= expected then
				return false, string.format("24h backfill lost bytes: got=%d expected=%d (diff=%d)",
					r.totals.dd, expected, expected - r.totals.dd)
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	-- P4.3: devapps screen-time threshold, bounds under merges/clock step-back (CE-10), reclassify_dest (CE-6)
	pbt.forall("P4.3a devapps 6144B screen-time threshold & single count per minute",
		pbt.record({
			below = pbt.int(1, 6143),
			extra = pbt.int(1, 20000),
		}),
		function(c)
			local ddir = mksub("s4_da_thr")
			os.remove(ddir .. "/zora-appstats.json")
			os.remove(ddir .. "/appstats.json")
			os.remove(ddir .. "/devapps.json")
			os.remove(ddir .. "/devapps_tmp.json")
			os.remove(ddir .. "/dests.json")
			local now = 1767225600 + 3600 * 10
			devappsm.setup({
				STATE_DIR = ddir,
				APPSTAT_FILE = ddir .. "/appstats.json",
				DEVAPPS_TMP = ddir .. "/devapps_tmp.json",
				DEVAPPS_FILE = ddir .. "/devapps.json",
				DESTS_TMP = ddir .. "/dests.json",
				KNOWN_FILE = ddir .. "/known.json",
				now_fn = function() return now end,
				ip_to_mac = function() return { ["192.168.1.30"] = "aa:bb:cc:dd:ee:30" } end,
				collect_devices_lite = function() return {} end,
				load_names = function() return {} end,
			})
			devappsm.record_batch(now, { { ip = "192.168.1.30", app = "YouTube", bytes = c.below } })
			local doc1 = jsonm.load(ddir .. "/zora-appstats.json", function() return {} end)
			local day, hh = os.date("%Y-%m-%d", now), os.date("%H", now)
			local function hour_m(doc)
				local d = doc and doc.days and doc.days[day]
				local h = d and d.hours and d.hours[hh]
				local dev = h and h["aa:bb:cc:dd:ee:30"]
				local row = dev and dev["YouTube"]
				return row and (tonumber(row.m) or 0) or 0
			end
			if hour_m(doc1) ~= 0 then return false, "counted minute below 6144B threshold" end

			local need = 6144 - c.below
			devappsm.record_batch(now + 10, { { ip = "192.168.1.30", app = "YouTube", bytes = need } })
			devappsm.record_batch(now + 20, { { ip = "192.168.1.30", app = "YouTube", bytes = c.extra } })
			local doc2 = jsonm.load(ddir .. "/zora-appstats.json", function() return {} end)
			local m2 = hour_m(doc2)
			if m2 ~= 1 then return false, "expected m==1 in same minute, got " .. tostring(m2) end
			return true
		end,
		{ runs = math.min(pbt.runs, 25) }
	)

	pbt.forall("P4.3b devapps m<=1440 & h.m<=60 under bucket merges & clock step-back (CE-10)",
		pbt.record({
			m_ip = pbt.int(35, 60),
			m_mac = pbt.int(35, 60),
			day_ip = pbt.int(800, 1400),
			day_mac = pbt.int(800, 1400),
		}),
		function(c)
			local ddir = mksub("s4_ce10")
			local now = 1767225600 + 3600 * 14 -- 14:00:00
			local day = os.date("%Y-%m-%d", now)
			local hh = os.date("%H", now)
			local mac, ip = "aa:bb:cc:dd:ee:40", "192.168.1.40"

			-- 1) Merge IP-keyed + MAC-keyed hourly buckets whose per-hour minutes exceed 60.
			local hours_fix = {}
			for hi = 0, 23 do
				local hk = string.format("%02d", hi)
				hours_fix[hk] = {
					[ip] = { AppX = { b = 50000, m = c.m_ip } },
					[mac] = { AppX = { b = 50000, m = c.m_mac } },
				}
			end
			local tdir = ddir .. "/zora-appstats.json"
			os.remove(ddir .. "/appstats.json")
			os.remove(ddir .. "/dests.json")
			jsonm.save(tdir, {
				v = 2, day = day, updated = now,
				days = {
					[day] = {
						devs = { [ip] = { ip = ip }, [mac] = { ip = ip, mac = mac } },
						hours = hours_fix,
						daily = {}, lasts = {}, low = {},
					},
				},
				proxy = {}, node = {}, ph = {}, pdays = {},
				_min = { key = "", k = 0, devs = {} },
			})
			devappsm.setup({
				STATE_DIR = ddir,
				APPSTAT_FILE = ddir .. "/appstats.json",
				DEVAPPS_TMP = ddir .. "/devapps_tmp.json",
				DEVAPPS_FILE = ddir .. "/devapps.json",
				DESTS_TMP = ddir .. "/dests.json",
				KNOWN_FILE = ddir .. "/known.json",
				now_fn = function() return now end,
				ip_to_mac = function() return { [ip] = mac } end,
				collect_devices_lite = function() return {} end,
				load_names = function() return {} end,
			})
			devappsm.record_batch(now, { { ip = ip, mac = mac, app = "AppX", bytes = 8000 } })
			local doc = jsonm.load(tdir, function() return {} end)
			local drec = doc.days[day]
			local rec_hours = drec.hours or {}
			local day_m = 0
			for hi = 0, 23 do
				local hk = string.format("%02d", hi)
				local row = rec_hours[hk] and rec_hours[hk][mac] and rec_hours[hk][mac].AppX
				local hm = row and (tonumber(row.m) or 0) or 0
				if hm > 60 then return false, "hour h.m exceeded 60 after merge: " .. tostring(hm) end
				day_m = day_m + hm
			end
			if day_m > 1440 then return false, "day m exceeded 1440 after merge: " .. tostring(day_m) end
			if drec.hours[hh][ip] ~= nil then return false, "IP bucket was not merged into canonical MAC" end
			local _ = c.day_ip + c.day_mac

			-- 2) Clock step-back must not double-count the same minute
			os.remove(tdir)
			os.remove(ddir .. "/appstats.json")
			devappsm.record_batch(now + 60, { { ip = ip, mac = mac, app = "AppY", bytes = 8000 } })
			devappsm.record_batch(now, { { ip = ip, mac = mac, app = "AppY", bytes = 8000 } })
			devappsm.record_batch(now + 60, { { ip = ip, mac = mac, app = "AppY", bytes = 8000 } })
			local doc2 = jsonm.load(tdir, function() return {} end)
			local m_after = 0
			for hk, hmap in pairs((doc2.days[day] or {}).hours or {}) do
				local row = hmap[mac] and hmap[mac].AppY
				if row then m_after = m_after + (tonumber(row.m) or 0) end
			end
			if m_after > 2 then
				return false, "clock step-back double-counted minute: got m=" .. tostring(m_after)
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 20) }
	)

	pbt.forall("P4.3c devapps.reclassify_dest byte conservation, single-MAC attribution & bare-label match (CE-6)",
		pbt.record({
			bytes_move = pbt.int(5000, 50000),
			bytes_keep = pbt.int(5000, 50000),
			brand = pbt.string(5, 8, "abcdefghijklmnopqrstuvwxyz"),
		}),
		function(c)
			local ddir = mksub("s4_ce6")
			local now = 1767225600 + 3600 * 15
			local day = os.date("%Y-%m-%d", now)
			local ip = "192.168.1.60"
			local mac1 = "aa:bb:cc:dd:ee:61"
			local mac2 = "aa:bb:cc:dd:ee:62"
			local full_host = "sns-cdn." .. c.brand .. ".com"
			os.remove(ddir .. "/zora-appstats.json")
			os.remove(ddir .. "/appstats.json")

			-- Legacy devapps fixture (two MACs with same drec.ip, mac1 active) exercises migration too.
			jsonm.save(ddir .. "/devapps_tmp.json", {
				last_ckpt = now,
				_min = { key = "", devs = {} },
				days = {
					[day] = {
						[mac1] = {
							ip = ip, mac = mac1,
							apps = { Other = { b = c.bytes_move + c.bytes_keep, m = 5, last = now } },
							hours = {},
						},
						[mac2] = {
							ip = ip, mac = mac2,
							apps = { Other = { b = c.bytes_move + c.bytes_keep, m = 5, last = now - 3600 } },
							hours = {},
						},
					},
				},
			})
			jsonm.save(ddir .. "/dests.json", {
				v = 1, day = day, updated = now,
				devs = {
					[ip] = {
						Other = {
							[full_host] = { h = full_host, ips = { "93.184.216.34" }, d = c.bytes_move, p = 0, n = 3, t = now },
							["keep.example.net"] = { h = "keep.example.net", ips = { "93.184.216.35" }, d = c.bytes_keep, p = 0, n = 2, t = now },
						},
					},
				},
			})

			devappsm.setup({
				STATE_DIR = ddir,
				APPSTAT_FILE = ddir .. "/appstats.json",
				DEVAPPS_TMP = ddir .. "/devapps_tmp.json",
				DEVAPPS_FILE = ddir .. "/devapps.json",
				DESTS_TMP = ddir .. "/dests.json",
				KNOWN_FILE = ddir .. "/known.json",
				now_fn = function() return now end,
				ip_to_mac = function() return { [ip] = mac1 } end,
				collect_devices_lite = function() return { { ip = ip, mac = mac1 } } end,
				load_names = function() return {} end,
			})

			local before_tot = 2 * (c.bytes_move + c.bytes_keep)
			local res = devappsm.reclassify_dest("BrandApp", c.brand, "")
			if not res or res.moved < 1 then
				return false, "bare-label '" .. c.brand .. "' failed to match '" .. full_host .. "'"
			end

			local doc_after = jsonm.load(ddir .. "/zora-appstats.json", function() return {} end)
			local day_after = doc_after.days and doc_after.days[day]
			if not day_after then return false, "v2 ledger missing day after reclassify" end
			local after_tot = 0
			for _, apps in pairs(day_after.daily or {}) do
				for _, arow in pairs(apps) do after_tot = after_tot + (tonumber(arow.b) or 0) end
			end
			if before_tot ~= after_tot then
				return false, string.format("byte conservation broken: before=%d after=%d", before_tot, after_tot)
			end
			local mac2_moved = day_after.daily[mac2] and day_after.daily[mac2].BrandApp
			if mac2_moved ~= nil then
				return false, "double-attributed reclassified bytes to stale MAC sharing same IP"
			end
			local mac1_moved = day_after.daily[mac1] and day_after.daily[mac1].BrandApp
			if not mac1_moved or mac1_moved.b ~= c.bytes_move then
				return false, "active MAC did not receive exact moved bytes"
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 20) }
	)

	-- P4.4: presence zombie-conntrack & ARP 0x0 rejection, dirty-flag idle checkpoint (CE-16), feat.presence==false read-only (CE-17)
	;(function()
		local pdir = mksub("s4_pres")
		local ptmp = pdir .. "/pres_tmp.json"
		local pfile = pdir .. "/presence.json"
		local livef = pdir .. "/live.json"
		local histf = pdir .. "/hist.json"
		local now = 1767225600 + 3600 * 5

		-- P4.4a: zombie conntrack (conns>0, bps=0, no live neigh) does NOT mark online; ARP 0x0 check in zora.core
		jsonm.save(livef, { ts = now, dt = 2, bps = { ["192.168.1.77"] = { du = 0, dd = 0, pu = 0, pd = 0 } }, conns = { ["192.168.1.77"] = 12 } })
		jsonm.save(histf, { hours = {}, days = {} })
		jsonm.save(pdir .. "/features.json", { presence = true })

		local flash_writes = 0
		presm.setup({
			STATE_DIR = pdir,
			PRESENCE_TMP = ptmp,
			PRESENCE_FILE = pfile,
			LIVE_FILE = livef,
			HIST_TMP = histf,
			HIST_FILE = pdir .. "/hist_f.json",
			KNOWN_FILE = pdir .. "/known.json",
			NAME_FILE = pdir .. "/names.json",
			now_fn = function() return now end,
			collect_devices_lite = function() return { { mac = "aa:bb:cc:dd:ee:77", ip = "192.168.1.77", host = "zombie" } } end,
			read_neigh = function() return {} end,
			probe_l2_batch = function() return {} end,
			load_json_map = jsonm.load,
			save_json_map = function(path, tbl)
				if path == pfile then flash_writes = flash_writes + 1 end
				return jsonm.save(path, tbl)
			end,
		})
		local doc1 = presm.sample(now)
		local zdev = doc1 and doc1.devs and doc1.devs["aa:bb:cc:dd:ee:77"]
		local arp_skips_0x0 = CORE_SRC:find('flags%s*~=%s*"0x0"', 1) ~= nil
			or CORE_SRC:find("0x0", 1, true) ~= nil
		pbt.check("P4.4a presence rejects zombie conntrack (conns>0, bps=0) & ARP 0x0 guard",
			zdev ~= nil and zdev.online == false and arp_skips_0x0,
			{ online = zdev and zdev.online, arp_0x0 = arp_skips_0x0 })

		-- P4.4b: dirty-flag idle checkpoint silence (CE-16)
		local writes_after_init = flash_writes
		now = now + 950 -- > 900s FLUSH_INTERVAL, ZERO device transitions or active traffic!
		presm.sample(now)
		pbt.check("P4.4b presence dirty-flag idle checkpoint silence (CE-16)",
			flash_writes == writes_after_init,
			{ writes_before = writes_after_init, writes_after = flash_writes })

		-- P4.4c: feat.presence == false makes presence.view strictly read-only (CE-17)
		local ro_dir = mksub("s4_pres_ro")
		local ro_tmp = ro_dir .. "/pres_tmp.json"
		local ro_file = ro_dir .. "/presence.json"
		jsonm.save(ro_dir .. "/features.json", { presence = false })
		local ro_writes = 0
		presm.setup({
			STATE_DIR = ro_dir,
			PRESENCE_TMP = ro_tmp,
			PRESENCE_FILE = ro_file,
			LIVE_FILE = ro_dir .. "/live.json",
			HIST_TMP = ro_dir .. "/hist.json",
			HIST_FILE = ro_dir .. "/hist_f.json",
			KNOWN_FILE = ro_dir .. "/known.json",
			NAME_FILE = ro_dir .. "/names.json",
			now_fn = function() return now end,
			collect_devices_lite = function() return { { mac = "aa:bb:cc:dd:ee:88", ip = "192.168.1.88" } } end,
			read_neigh = function() return { ["aa:bb:cc:dd:ee:88"] = { ip = "192.168.1.88", nud = "REACHABLE" } } end,
			probe_l2_batch = function() return {} end,
			load_json_map = jsonm.load,
			save_json_map = function(path, tbl)
				ro_writes = ro_writes + 1
				return jsonm.save(path, tbl)
			end,
		})
		local vres = presm.view(now)
		pbt.check("P4.4c presence.view is read-only when feat.presence == false (CE-17)",
			vres and vres.success == true and ro_writes == 0 and fs.stat(ro_tmp) == nil and fs.stat(ro_file) == nil,
			{ ro_writes = ro_writes, tmp_exists = fs.stat(ro_tmp) ~= nil })
	end)()
end)()

-- =========================================================================
-- SUITE 5: proxy / modules / tagview
-- =========================================================================
;(function()
	-- P5.1: parse_tagview_conntrack across all 5 NAT topologies
	local dscp_s = CORE_SRC:find("local DSCP_NAMES = {", 1, true)
	local dscp_e = CORE_SRC:find("local DSCP_ROLE = {", 1, true)
	local tv_s = CORE_SRC:find("function IDX.parse_tagview_conntrack(", 1, true)
	local tv_e = CORE_SRC:find("function methods.tagview()", 1, true)
	local parse_ct = nil
	if dscp_s and dscp_e and tv_s and tv_e then
		local chunk = [[
			local IDX = {}
			function IDX.ip_alias(apps, ip) return (apps and apps.aliases and apps.aliases[ip]) or "" end
		]] .. CORE_SRC:sub(dscp_s, dscp_e - 1) .. "\n" .. CORE_SRC:sub(tv_s, tv_e - 1) .. "\nreturn IDX.parse_tagview_conntrack\n"
		local loader = loadstring(chunk, "pbt_tagview_harness")
		if loader then parse_ct = loader() end
	end

	local flow_gen = pbt.record({
		topo = pbt.int(1, 5), -- 5 NAT topologies
		lan_oct = pbt.int(2, 250),
		rem = pbt.ipv4_public(),
		sport = pbt.int(1024, 65000),
		dport = pbt.pick({ 53, 80, 443, 3074, 8080, 51820 }),
		b1 = pbt.int(100, 500000),
		b2 = pbt.int(100, 500000),
		dscp = pbt.pick({ 0, 8, 10, 18, 32, 40, 46 }),
		proto = pbt.pick({ "tcp", "udp" }),
	})

	pbt.forall("P5.1 parse_tagview_conntrack invariants across all 5 NAT topologies",
		pbt.list(flow_gen, 5, 45),
		function(flows)
			if not parse_ct then return false, "tagview harness missing" end
			local wan_ip = "203.0.113.1"
			local wan_ips = { [wan_ip] = true }
			local dns_ips = {
				[wan_ip] = { h = "my-router.ddns.example", t = 1767225600 },
			}
			local lines = {}
			local expected_bytes = {}
			for idx, f in ipairs(flows) do
				local lan_ip = "192.168.1." .. tostring(f.lan_oct)
				local pnum = (f.proto == "tcp") and "6" or "17"
				local mark = 128 + f.dscp
				local s1, d1, sp1, dp1, s2, d2, sp2, dp2
				if f.topo == 1 then
					-- 1) LAN outbound SNAT
					s1, d1, sp1, dp1 = lan_ip, f.rem, f.sport, f.dport
					s2, d2, sp2, dp2 = f.rem, wan_ip, f.dport, f.sport
				elseif f.topo == 2 then
					-- 2) LAN inbound / reverse
					s1, d1, sp1, dp1 = f.rem, lan_ip, f.dport, f.sport
					s2, d2, sp2, dp2 = lan_ip, f.rem, f.sport, f.dport
				elseif f.topo == 3 then
					-- 3) WAN DNAT to LAN
					s1, d1, sp1, dp1 = f.rem, wan_ip, f.sport, f.dport
					s2, d2, sp2, dp2 = lan_ip, f.rem, f.dport, f.sport
				elseif f.topo == 4 then
					-- 4) Inbound to router WAN
					s1, d1, sp1, dp1 = f.rem, wan_ip, f.sport, f.dport
					s2, d2, sp2, dp2 = wan_ip, f.rem, f.dport, f.sport
				else
					-- 5) Router-originated outbound
					s1, d1, sp1, dp1 = wan_ip, f.rem, f.sport, f.dport
					s2, d2, sp2, dp2 = f.rem, wan_ip, f.dport, f.sport
				end
				lines[idx] = string.format(
					"ipv4     2 %s      %s 120 src=%s dst=%s sport=%d dport=%d packets=5 bytes=%d src=%s dst=%s sport=%d dport=%d packets=5 bytes=%d [ASSURED] mark=%d zone=0 use=2",
					f.proto, pnum, s1, d1, sp1, dp1, f.b1, s2, d2, sp2, dp2, f.b2, mark)
				if f.dscp > 0 then
					expected_bytes[f.rem .. "|" .. f.b1 .. "|" .. f.b2] = f.b1 + f.b2
				end
			end
			local i = 0
			local iter = function() i = i + 1; return lines[i] end
			local _, total, top_flows = parse_ct(iter, "192.168.1.", dns_ips, { aliases = {} }, wan_ips)
			if total ~= #flows then
				return false, string.format("total=%d ~= #flows=%d", total, #flows)
			end
			if #top_flows > 30 then
				return false, "#top_flows exceeded 30: " .. tostring(#top_flows)
			end
			for k = 1, #top_flows do
				local fl = top_flows[k]
				if wan_ips[fl.dst] then
					return false, "dst leaked WAN IP: " .. tostring(fl.dst)
				end
				if fl.domain == "my-router.ddns.example" then
					return false, "DDNS leaked into flow.domain"
				end
				if fl.dscp <= 0 then
					return false, "zero DSCP leaked into top_flows"
				end
				if k > 1 then
					local prev = top_flows[k - 1]
					if prev.bytes < fl.bytes then
						return false, "top_flows not sorted by bytes desc"
					elseif prev.bytes == fl.bytes and prev.dscp < fl.dscp then
						return false, "top_flows tie-break not sorted by dscp desc"
					end
				end
			end
			-- Verify exact orig+reply byte sum on a single known line
			local single_iter_done = false
			local _, _, sf = parse_ct(function()
				if single_iter_done then return nil end
				single_iter_done = true
				return "ipv4     2 udp      17 120 src=192.168.1.10 dst=93.184.216.34 sport=50000 dport=443 packets=2 bytes=1234 src=93.184.216.34 dst=203.0.113.1 sport=443 dport=50000 packets=3 bytes=5678 [ASSURED] mark=174 zone=0 use=2"
			end, "192.168.1.", dns_ips, { aliases = {} }, wan_ips)
			if not sf[1] or sf[1].bytes ~= 1234 + 5678 then
				return false, "bytes ~= orig + reply"
			end
			return true
		end
	)

	-- P5.2: Honk cyclic group graph termination (<= 8 hops) & 4-tuple join + D1rect -> is_direct
	pbt.forall("P5.2a proxy.fetch_connections terminates on cyclic & deep (>8 hops) honk group graphs",
		pbt.record({
			kind = pbt.pick({ "self_loop", "cycle2", "cycle3", "deep_chain", "valid_chain" }),
			hops = pbt.int(1, 14),
		}),
		function(c)
			local groups = {}
			local nodes = { { id = "leaf1", name = "HK-Edge-01" } }
			if c.kind == "self_loop" then
				groups = { { id = "g1", name = "Loop", selection = { tcp_member_id = "g1" } } }
			elseif c.kind == "cycle2" then
				groups = {
					{ id = "g1", name = "LoopA", selection = { tcp_member_id = "g2" } },
					{ id = "g2", name = "LoopB", selection = { tcp_member_id = "g1" } },
				}
			elseif c.kind == "cycle3" then
				groups = {
					{ id = "g1", name = "LoopA", selection = { tcp_member_id = "g2" } },
					{ id = "g2", name = "LoopB", selection = { tcp_member_id = "g3" } },
					{ id = "g3", name = "LoopC", selection = { tcp_member_id = "g1" } },
				}
			else
				local depth = (c.kind == "deep_chain") and math.max(9, c.hops) or math.min(8, c.hops)
				for i = 1, depth do
					local nxt = (i == depth) and "leaf1" or ("g" .. tostring(i + 1))
					groups[i] = { id = "g" .. tostring(i), name = "G" .. tostring(i), selection = { tcp_member_id = nxt } }
				end
			end

			proxym.setup({
				read_all = function() return "" end,
				fetch_json = function(url)
					if url:find("/api/v1/nodes", 1, true) then return { nodes = nodes }
					elseif url:find("/api/v1/groups", 1, true) then return { groups = groups }
					elseif url:find("/api/v1/connections", 1, true) then
						return { tcp = { { id = "c1", src = "192.168.1.10:50000", dst = "93.184.216.34:443", network = "tcp", domain = "example.com", outbound = groups[1].name, chain = { "g1" }, upload_bytes = 100, download_bytes = 200 } }, udp = {} }
					end
					return nil
				end,
			})
			local info = { engine = "honk", api = "http://127.0.0.1:9527", clash_api = "", secret = "" }
			local conns = proxym.fetch_connections(info)
			if #conns ~= 1 then return false, "expected 1 connection" end
			if c.kind == "valid_chain" then
				if conns[1].node ~= "HK-Edge-01" then
					return false, "failed to resolve acyclic chain <= 8 hops: got '" .. tostring(conns[1].node) .. "'"
				end
			else
				if conns[1].node ~= "" then
					return false, "expected empty node on cycle/deep graph, got: " .. tostring(conns[1].node)
				end
			end
			return true
		end
	)

	pbt.forall("P5.2b proxy.fetch_connections 4-tuple join & D1rect -> is_direct=true",
		pbt.record({
			sport = pbt.int(10000, 60000),
			dport = pbt.pick({ 80, 443, 8443 }),
			d1rect_case = pbt.pick({ "D1rect", "d1rect", "D1RECT", "Direct", "AutoDirect" }),
		}),
		function(c)
			proxym.setup({
				read_all = function() return "" end,
				fetch_json = function(url)
					if url:find("/api/v1/nodes", 1, true) then return { nodes = {} }
					elseif url:find("/api/v1/groups", 1, true) then return { groups = {} }
					elseif url:find("/api/v1/connections", 1, true) then
						return {
							tcp = {
								{ id = "nat1", src = "192.168.1.20:" .. c.sport, dst = "93.184.216.34:" .. c.dport, network = "tcp", domain = "api.github.com", outbound = "", upload_bytes = 50, download_bytes = 150 },
								{ id = "nat2", src = "192.168.1.21:" .. c.sport, dst = "93.184.216.35:443", network = "tcp", domain = "cn.example.com", outbound = c.d1rect_case, upload_bytes = 10, download_bytes = 20 },
							},
							udp = {},
						}
					elseif url:find("/connections", 1, true) then
						return {
							connections = {
								{
									id = "different-clash-id",
									chains = { "JP-Tokyo-01", "ProxyGroup" },
									metadata = { sourceIP = "192.168.1.20", sourcePort = tostring(c.sport), destinationIP = "93.184.216.34", destinationPort = tostring(c.dport), host = "api.github.com" },
								},
							},
						}
					end
					return nil
				end,
			})
			local info = { engine = "honk", api = "http://127.0.0.1:9527", clash_api = "http://127.0.0.1:9090", secret = "" }
			local conns = proxym.fetch_connections(info)
			if #conns ~= 2 then return false, "expected 2 conns" end
			if conns[1].node ~= "JP-Tokyo-01" or conns[1].outbound ~= "ProxyGroup" then
				return false, "4-tuple join failed: node=" .. tostring(conns[1].node) .. " ob=" .. tostring(conns[1].outbound)
			end
			if conns[2].is_direct ~= true then
				return false, c.d1rect_case .. " did not yield is_direct=true"
			end
			return true
		end
	)

	-- P5.2c: ECONNREFUSED errno 111 / transport errors / non-alive HTTP codes never trigger false-positive honk
	pbt.forall("P5.2c proxy.detect returns none on ECONNREFUSED (111) & util.http_request prefixes transport errors",
		pbt.record({
			err_val = pbt.pick({ "111", "connect_err:111", 111, "113", 113, "104", "connect_err:connect_failed", "malformed_http" }),
			bad_http = pbt.pick({ 100, 111, 302, 404, 500, 502, 503 }),
			alive_http = pbt.pick({ 200, 401, 403 }),
			errno_val = pbt.pick({ 111, "111", 113, "ECONNREFUSED" }),
		}),
		function(c)
			local orig_req = utilm.http_request
			local orig_sock = nixio.socket
			local ok_case, err_case = pcall(function()
				-- Layer 1: util.http_request on connect failure never returns a bare numeric errno
				nixio.socket = function()
					return {
						setopt = function() return true end,
						connect = function() return nil, c.errno_val end,
						close = function() return true end,
					}
				end
				local ub, ue = utilm.http_request("GET", "http://127.0.0.1:9527/api/v1/groups", {}, nil, 1)
				if ub ~= nil then
					error("util.http_request returned non-nil body on connect error")
				end
				if type(ue) ~= "string" or not ue:match("^connect_err:") or tonumber(ue) ~= nil then
					error("util.http_request leaked raw errno/non-prefixed err: " .. tostring(ue))
				end
				nixio.socket = orig_sock

				-- Layer 2: proxy.detect with transport failure (nil, "111" / "connect_err:111" / 111) -> engine == "none"
				proxym.setup({
					native_http = true,
					exec = function() return "" end,
					load_json_map = function(_, def) return def() end,
					save_json_map = function() return true end,
				})
				utilm.http_request = function() return nil, c.err_val end
				local info_err = proxym.detect(true)
				if not info_err or info_err.engine ~= "none" then
					error("transport error (" .. tostring(c.err_val) .. ") misclassified as: " .. tostring(info_err and info_err.engine))
				end

				-- Non-alive HTTP codes (1xx/3xx/404/5xx) must NOT be treated as honk
				utilm.http_request = function() return "{}", c.bad_http end
				local info_bad = proxym.detect(true)
				if not info_bad or info_bad.engine ~= "none" then
					error("non-alive HTTP " .. tostring(c.bad_http) .. " misclassified as: " .. tostring(info_bad and info_bad.engine))
				end

				-- Real alive HTTP codes (200/401/403) detect honk
				utilm.http_request = function() return "{}", c.alive_http end
				local info_ok = proxym.detect(true)
				if not info_ok or info_ok.engine ~= "honk" then
					error("alive HTTP " .. tostring(c.alive_http) .. " failed to detect honk: " .. tostring(info_ok and info_ok.engine))
				end
			end)
			utilm.http_request = orig_req
			nixio.socket = orig_sock
			proxym.setup({})
			if not ok_case then return false, tostring(err_case) end
			return true
		end,
		{ runs = math.min(pbt.runs, 30) }
	)

	-- P5.3: Pseudo-node & country code disjointness ("200 GB" != "GB", traffic/expire rows excluded)
	pbt.forall("P5.3a byte-quantity strings ('N GB') never infer 'GB' country code",
		pbt.record({
			whole = pbt.int(1, 9999),
			frac = pbt.int(0, 99),
			tpl = pbt.pick({
				"剩余流量：%d.%02d GB",
				"Traffic: %d GB",
				"Remaining %d.%02dGB",
				"套餐流量 %dGB / 1000GB",
				"Quota %d GB",
			}),
		}),
		function(c)
			local s = string.format(c.tpl, c.whole, c.frac)
			local cc = modm.infer_node_cc(s)
			if cc == "GB" then
				return false, "byte string falsely inferred GB: " .. s
			end
			return true
		end
	)

	pbt.forall("P5.3b info pseudo-nodes & real GB nodes are strictly disjoint",
		pbt.record({
			pseudo = pbt.pick({
				"剩余流量：200 GB",
				"套餐到期：2027-01-01",
				"距离下次重置：12 天",
				"Traffic: 64.75 GB / 200 GB",
				"Expire: 2027-06-01",
				"最新网址: example.com",
				"官网订阅更新",
			}),
			real_gb = pbt.pick({
				"🇬🇧 UK-01",
				"[GB] London 01",
				"(GB) Manchester",
				"GB-01",
				"GB_02",
				"United Kingdom 03",
				"伦敦 01",
				"英国 02",
			}),
		}),
		function(c)
			if not modm.is_info_pseudo_node(c.pseudo) then
				return false, "missed pseudo-node: " .. c.pseudo
			end
			if modm.is_info_pseudo_node(c.real_gb) then
				return false, "false pseudo-node on real GB node: " .. c.real_gb
			end
			if modm.infer_node_cc(c.real_gb) ~= "GB" then
				return false, "failed to infer GB on: " .. c.real_gb
			end
			return true
		end
	)

	-- P5.4: featuresset profile + explicit override preservation (CE-17)
	pbt.forall("P5.4 featuresset preserves explicit overrides alongside profile shortcut (CE-17)",
		pbt.record({
			profile = pbt.pick({ "light", "full" }),
			ov_key = pbt.pick({ "adblock", "feeds", "dns_learn", "dns_radar", "appid", "game_qos" }),
		}),
		function(c)
			local fdir = mksub("s5_feat_" .. c.profile .. "_" .. c.ov_key)
			os.remove(fdir .. "/features.json")
			local base = (c.profile == "light") and jsonm.FEATURES_LIGHT or jsonm.FEATURES_FULL
			local want_ov = not base[c.ov_key]
			local payload = jsonc.stringify({
				profile = c.profile,
				[c.ov_key] = want_ov,
			})
			modm.setup({
				STATE_DIR = fdir,
				apply_domains = function() end,
				stop_dnslearn = function() end,
				apply_qos = function() end,
			})
			local r = modm.featuresset(payload)
			if not r or not r.success or type(r.features) ~= "table" then
				return false, "featuresset failed: " .. tostring(r and r.error)
			end
			if r.features[c.ov_key] ~= want_ov then
				return false, string.format("override dropped: profile=%s %s expected=%s got=%s",
					c.profile, c.ov_key, tostring(want_ov), tostring(r.features[c.ov_key]))
			end
			for _, k in ipairs(jsonm.FEATURE_KEYS) do
				if k ~= c.ov_key and r.features[k] ~= base[k] then
					return false, string.format("non-overridden key %s drifted from %s profile", k, c.profile)
				end
			end
			if r.features.profile ~= "custom" then
				return false, "profile should become 'custom' when overridden, got: " .. tostring(r.features.profile)
			end
			return true
		end,
		{ runs = math.min(pbt.runs, 24) }
	)
end)()

pbt.finish(cleanup)
