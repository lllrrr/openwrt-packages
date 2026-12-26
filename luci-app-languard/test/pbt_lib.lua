-- test/pbt_lib.lua — Pure Lua 5.1 Property-Based Testing library (zero external deps)
--
-- Features:
--   * Deterministic seeded PRNG (L'Ecuyer combined MLCG, pure IEEE-754 exact arithmetic, no bitwise ops)
--   * Configurable PBT_SEED (default 20261226) and PBT_RUNS (default 80)
--   * Built-in generators & combinators with deterministic shrinking
--   * Compact failure reporting:
--       [FAIL] <name> (seed=<S>, run=<i/N>, shrinks=<k>) counterexample=<pretty>

local M = {}

local DEFAULT_SEED = 20261226
local DEFAULT_RUNS = 80

local function env_int(name, fallback, min_val)
	local raw = os.getenv(name)
	local n = raw and tonumber(raw) or nil
	if not n or n ~= n or n == math.huge or n == -math.huge then
		return fallback
	end
	n = math.floor(n)
	if min_val and n < min_val then n = min_val end
	return n
end

M.seed = env_int("PBT_SEED", DEFAULT_SEED)
M.runs = env_int("PBT_RUNS", DEFAULT_RUNS, 1)
M.pass = 0
M.fail = 0
M.failures = {}

-- ---------- Deterministic PRNG (L'Ecuyer combined MLCG) ----------
-- Max intermediate product: 2147483398 * 40692 = 8.74e13 << 2^53 (exact in Lua 5.1 doubles).
local M1, A1 = 2147483563, 40014
local M2, A2 = 2147483399, 40692

function M.new_rng(seed)
	local s = math.abs(math.floor(tonumber(seed) or M.seed))
	local s1 = (s % (M1 - 1)) + 1
	local s2 = (math.floor(s / 7) % (M2 - 1)) + 1
	local rng = { s1 = s1, s2 = s2 }

	function rng:next_u31()
		self.s1 = (self.s1 * A1) % M1
		self.s2 = (self.s2 * A2) % M2
		local z = self.s1 - self.s2
		if z < 1 then z = z + (M1 - 1) end
		return z -- [1, 2147483562]
	end

	function rng:next_u32()
		local hi = (self:next_u31() - 1) % 65536
		local lo = (self:next_u31() - 1) % 65536
		return hi * 65536 + lo -- [0, 4294967295]
	end

	function rng:float()
		return (self:next_u31() - 1) / (M1 - 1)
	end

	function rng:int(lo, hi)
		lo = math.floor(lo)
		hi = math.floor(hi)
		if hi <= lo then return lo end
		local span = hi - lo + 1
		if span <= 2147483562 then
			return lo + ((self:next_u31() - 1) % span)
		end
		return lo + (self:next_u32() % span)
	end

	function rng:bool()
		return (self:next_u31() % 2) == 1
	end

	function rng:pick(arr)
		local n = #arr
		if n == 0 then return nil end
		return arr[self:int(1, n)]
	end

	return rng
end

-- Derive deterministic per-property seed from base seed and property name
local function derive_seed(base_seed, name)
	local h = math.abs(math.floor(tonumber(base_seed) or DEFAULT_SEED)) % 2147483562
	for i = 1, #name do
		h = (h * 131 + string.byte(name, i)) % 2147483562
	end
	if h == 0 then h = 1 end
	return h
end

-- ---------- Pretty-printer ----------
local function escape_str(s)
	local out = {}
	local lim = #s
	local truncated = false
	if lim > 120 then
		lim = 120
		truncated = true
	end
	for i = 1, lim do
		local b = string.byte(s, i)
		if b == 92 then out[#out + 1] = "\\\\"
		elseif b == 34 then out[#out + 1] = '\\"'
		elseif b == 10 then out[#out + 1] = "\\n"
		elseif b == 13 then out[#out + 1] = "\\r"
		elseif b == 9 then out[#out + 1] = "\\t"
		elseif b >= 32 and b <= 126 then out[#out + 1] = string.char(b)
		else out[#out + 1] = string.format("\\x%02x", b) end
	end
	if truncated then out[#out + 1] = "...(" .. tostring(#s) .. "B)" end
	return '"' .. table.concat(out) .. '"'
end

local function is_array_table(t)
	local n = 0
	for k in pairs(t) do
		if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
			return false, 0
		end
		n = n + 1
	end
	for i = 1, n do
		if t[i] == nil then return false, 0 end
	end
	return true, n
end

function M.pretty(v, depth)
	depth = depth or 0
	local tv = type(v)
	if tv == "nil" then return "nil"
	elseif tv == "boolean" or tv == "number" then return tostring(v)
	elseif tv == "string" then return escape_str(v)
	elseif tv == "table" then
		if depth >= 4 then return "{...}" end
		local is_arr, n = is_array_table(v)
		local parts = {}
		if is_arr then
			local cap = math.min(n, 20)
			for i = 1, cap do
				parts[#parts + 1] = M.pretty(v[i], depth + 1)
			end
			if n > cap then parts[#parts + 1] = "...(" .. tostring(n) .. ")" end
			return "[" .. table.concat(parts, ", ") .. "]"
		else
			local keys = {}
			for k in pairs(v) do keys[#keys + 1] = k end
			table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
			local cap = math.min(#keys, 20)
			for i = 1, cap do
				local k = keys[i]
				local ks = (type(k) == "string" and k:match("^[%a_][%w_]*$")) and k or ("[" .. M.pretty(k, depth + 1) .. "]")
				parts[#parts + 1] = ks .. "=" .. M.pretty(v[k], depth + 1)
			end
			if #keys > cap then parts[#parts + 1] = "...(" .. tostring(#keys) .. ")" end
			return "{" .. table.concat(parts, ", ") .. "}"
		end
	end
	return "<" .. tv .. ">"
end

-- ---------- Generic & specialized shrinkers ----------
local function shrink_int(val, lo, hi)
	if type(val) ~= "number" then return {} end
	local target = 0
	if lo and target < lo then target = lo end
	if hi and target > hi then target = hi end
	if val == target then return {} end
	local cands, seen = {}, {}
	local function add(x)
		if lo and x < lo then return end
		if hi and x > hi then return end
		if x ~= val and not seen[x] then
			seen[x] = true
			cands[#cands + 1] = x
		end
	end
	add(target)
	local diff = val - target
	local step = diff
	while math.abs(step) > 1 do
		if step > 0 then
			step = math.floor(step / 2)
		else
			step = math.ceil(step / 2)
		end
		add(val - step)
	end
	if val > target then add(val - 1) else add(val + 1) end
	return cands
end

local function shrink_string(s, min_len)
	if type(s) ~= "string" then return {} end
	min_len = min_len or 0
	local n = #s
	if n <= min_len then return {} end
	local cands, seen = {}, {}
	local function add(x)
		if #x >= min_len and x ~= s and not seen[x] then
			seen[x] = true
			cands[#cands + 1] = x
		end
	end
	if min_len == 0 then add("") end
	local half = math.floor(n / 2)
	if half >= min_len then
		add(s:sub(1, half))
		add(s:sub(n - half + 1))
	end
	-- Drop one character at a time (bounded for long strings)
	local lim = math.min(n, 24)
	for i = 1, lim do
		add(s:sub(1, i - 1) .. s:sub(i + 1))
	end
	-- Simplify characters toward 'a' or '0'
	for i = 1, math.min(n, 16) do
		local b = string.byte(s, i)
		if b > 97 and b <= 122 then
			add(s:sub(1, i - 1) .. "a" .. s:sub(i + 1))
		elseif b > 48 and b <= 57 then
			add(s:sub(1, i - 1) .. "0" .. s:sub(i + 1))
		end
	end
	return cands
end

local function copy_array_without(arr, drop_lo, drop_hi)
	local out = {}
	for i = 1, #arr do
		if i < drop_lo or i > drop_hi then
			out[#out + 1] = arr[i]
		end
	end
	return out
end

local function copy_table(t)
	local out = {}
	for k, v in pairs(t) do out[k] = v end
	return out
end

local function shrink_value_generic(v)
	local tv = type(v)
	if tv == "number" then
		if math.floor(v) == v then return shrink_int(v) end
		if v == 0 then return {} end
		return { 0, math.floor(v) }
	elseif tv == "boolean" then
		if v then return { false } end
		return {}
	elseif tv == "string" then
		return shrink_string(v, 0)
	elseif tv == "table" then
		local is_arr, n = is_array_table(v)
		local cands = {}
		if is_arr then
			if n == 0 then return {} end
			cands[#cands + 1] = {}
			local half = math.floor(n / 2)
			if half > 0 then
				cands[#cands + 1] = copy_array_without(v, half + 1, n)
				cands[#cands + 1] = copy_array_without(v, 1, half)
			end
			for i = 1, math.min(n, 16) do
				cands[#cands + 1] = copy_array_without(v, i, i)
			end
			for i = 1, math.min(n, 12) do
				local sc = shrink_value_generic(v[i])
				for j = 1, math.min(#sc, 4) do
					local cp = copy_table(v)
					cp[i] = sc[j]
					cands[#cands + 1] = cp
				end
			end
			return cands
		else
			local keys = {}
			for k in pairs(v) do keys[#keys + 1] = k end
			table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
			for _, k in ipairs(keys) do
				local sc = shrink_value_generic(v[k])
				for j = 1, math.min(#sc, 4) do
					local cp = copy_table(v)
					cp[k] = sc[j]
					cands[#cands + 1] = cp
				end
			end
			return cands
		end
	end
	return {}
end

M.shrink_value = shrink_value_generic

-- ---------- Core Combinators & Generators ----------
function M.constant(val)
	return {
		sample = function() return val end,
		shrink = function() return {} end,
	}
end

function M.int(lo, hi)
	return {
		sample = function(rng) return rng:int(lo, hi) end,
		shrink = function(val) return shrink_int(val, lo, hi) end,
	}
end

function M.bool()
	return {
		sample = function(rng) return rng:bool() end,
		shrink = function(val)
			if val == true then return { false } end
			return {}
		end,
	}
end

function M.pick(arr)
	return {
		sample = function(rng) return rng:pick(arr) end,
		shrink = function(val)
			local out = {}
			for i = 1, #arr do
				if arr[i] == val then break end
				out[#out + 1] = arr[i]
				if #out >= 6 then break end
			end
			return out
		end,
	}
end

function M.oneof(gens)
	return {
		sample = function(rng)
			local g = rng:pick(gens)
			return g.sample(rng)
		end,
		shrink = function(val)
			local out = {}
			for _, g in ipairs(gens) do
				if type(g.shrink) == "function" then
					local ok, cands = pcall(g.shrink, val)
					if ok and type(cands) == "table" and #cands > 0 then
						for i = 1, math.min(#cands, 4) do
							out[#out + 1] = cands[i]
						end
					end
				end
			end
			if #out == 0 then
				return shrink_value_generic(val)
			end
			return out
		end,
	}
end

local DEFAULT_CHARSET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-."

function M.string(len_lo, len_hi, charset)
	len_lo = len_lo or 0
	len_hi = len_hi or math.max(len_lo, 16)
	charset = (type(charset) == "string" and #charset > 0) and charset or DEFAULT_CHARSET
	local cn = #charset
	return {
		sample = function(rng)
			local len = rng:int(len_lo, len_hi)
			local out = {}
			for i = 1, len do
				local idx = rng:int(1, cn)
				out[i] = charset:sub(idx, idx)
			end
			return table.concat(out)
		end,
		shrink = function(val) return shrink_string(val, len_lo) end,
	}
end

function M.bytes(len_lo, len_hi)
	len_lo = len_lo or 0
	len_hi = len_hi or math.max(len_lo, 64)
	return {
		sample = function(rng)
			local len = rng:int(len_lo, len_hi)
			local out = {}
			for i = 1, len do
				out[i] = string.char(rng:int(0, 255))
			end
			return table.concat(out)
		end,
		shrink = function(val) return shrink_string(val, len_lo) end,
	}
end

function M.list(gen, lo, hi)
	lo = lo or 0
	hi = hi or math.max(lo, 10)
	return {
		sample = function(rng)
			local n = rng:int(lo, hi)
			local out = {}
			for i = 1, n do
				out[i] = gen.sample(rng)
			end
			return out
		end,
		shrink = function(arr)
			if type(arr) ~= "table" then return {} end
			local n = #arr
			local cands = {}
			if n > lo then
				if lo == 0 then cands[#cands + 1] = {} end
				local half = math.floor(n / 2)
				if half >= lo and half < n then
					cands[#cands + 1] = copy_array_without(arr, half + 1, n)
					cands[#cands + 1] = copy_array_without(arr, 1, n - half)
				end
				for i = 1, math.min(n, 20) do
					cands[#cands + 1] = copy_array_without(arr, i, i)
				end
			end
			local el_shrink = gen.shrink or shrink_value_generic
			for i = 1, math.min(n, 16) do
				local sc = el_shrink(arr[i])
				for j = 1, math.min(#sc, 4) do
					local cp = copy_table(arr)
					cp[i] = sc[j]
					cands[#cands + 1] = cp
				end
			end
			return cands
		end,
	}
end

function M.record(spec)
	local keys = {}
	for k in pairs(spec) do keys[#keys + 1] = k end
	table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
	return {
		sample = function(rng)
			local out = {}
			for _, k in ipairs(keys) do
				out[k] = spec[k].sample(rng)
			end
			return out
		end,
		shrink = function(val)
			if type(val) ~= "table" then return {} end
			local cands = {}
			for _, k in ipairs(keys) do
				local g = spec[k]
				local fn = (g and g.shrink) or shrink_value_generic
				local sc = fn(val[k])
				for j = 1, math.min(#sc, 6) do
					local cp = copy_table(val)
					cp[k] = sc[j]
					cands[#cands + 1] = cp
				end
			end
			return cands
		end,
	}
end

function M.tuple(...)
	local gens = { ... }
	return {
		sample = function(rng)
			local out = {}
			for i = 1, #gens do
				out[i] = gens[i].sample(rng)
			end
			return out
		end,
		shrink = function(val)
			if type(val) ~= "table" then return {} end
			local cands = {}
			for i = 1, #gens do
				local fn = gens[i].shrink or shrink_value_generic
				local sc = fn(val[i])
				for j = 1, math.min(#sc, 6) do
					local cp = copy_table(val)
					cp[i] = sc[j]
					cands[#cands + 1] = cp
				end
			end
			return cands
		end,
	}
end

function M.map(gen, fn, shrink_fn)
	return {
		sample = function(rng) return fn(gen.sample(rng)) end,
		shrink = shrink_fn or function() return {} end,
	}
end

-- ---------- Network & Domain Generators ----------
function M.ipv4()
	local boundaries = { "0.0.0.0", "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "255.255.255.255" }
	return {
		sample = function(rng)
			if rng:int(1, 10) == 1 then
				return rng:pick(boundaries)
			end
			return string.format("%d.%d.%d.%d",
				rng:int(0, 255), rng:int(0, 255), rng:int(0, 255), rng:int(0, 255))
		end,
		shrink = function(ip)
			if type(ip) ~= "string" then return {} end
			local a, b, c, d = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
			if not a then return {} end
			a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
			local out = {}
			if ip ~= "0.0.0.0" then out[#out + 1] = "0.0.0.0" end
			if a > 1 then out[#out + 1] = string.format("1.%d.%d.%d", b, c, d) end
			if b > 0 then out[#out + 1] = string.format("%d.0.%d.%d", a, c, d) end
			if c > 0 then out[#out + 1] = string.format("%d.%d.0.%d", a, b, d) end
			if d > 1 then out[#out + 1] = string.format("%d.%d.%d.1", a, b, c) end
			return out
		end,
	}
end

function M.ipv4_public()
	return {
		sample = function(rng)
			while true do
				local a = rng:int(1, 223)
				local b = rng:int(0, 255)
				local c = rng:int(0, 255)
				local d = rng:int(1, 254)
				local bad = (a == 10 or a == 127)
					or (a == 172 and b >= 16 and b <= 31)
					or (a == 192 and b == 168)
					or (a == 169 and b == 254)
					or (a == 100 and b >= 64 and b <= 127)
					or (a == 198 and (b == 18 or b == 19))
					or (a == 1 and b == 1 and c == 1 and d == 1)
					or (a == 1 and b == 0 and c == 0 and d == 1)
					or (a == 8 and b == 8 and (c == 8 or c == 4) and (d == 8 or d == 4))
					or (a == 9 and b == 9 and c == 9 and d == 9)
					or (a == 223 and (b == 5 or b == 6))
					or (a == 114 and b == 114 and c == 114 and d == 114)
					or (a == 119 and b == 29 and c == 29 and d == 29)
					or (a == 180 and b == 76 and c == 76 and d == 76)
					or (a == 149 and b == 112 and c == 112 and d == 112)
				if not bad then
					return string.format("%d.%d.%d.%d", a, b, c, d)
				end
			end
		end,
		shrink = function(ip)
			if ip == "93.184.216.34" then return {} end
			return { "93.184.216.34" }
		end,
	}
end

function M.ipv4_cidr()
	local ipg = M.ipv4()
	return {
		sample = function(rng)
			return ipg.sample(rng) .. "/" .. tostring(rng:int(0, 32))
		end,
		shrink = function(val)
			if type(val) ~= "string" then return {} end
			local ip, p = val:match("^([^/]+)/(%d+)$")
			if not ip then return {} end
			local pn = tonumber(p) or 0
			local out = {}
			if pn > 0 then out[#out + 1] = ip .. "/0" end
			if pn > 24 then out[#out + 1] = ip .. "/24" end
			if pn < 32 then out[#out + 1] = ip .. "/32" end
			return out
		end,
	}
end

local HEX_CHARS = "0123456789abcdefABCDEF"

local function rand_v6_group(rng)
	local len = rng:int(1, 4)
	local out = {}
	for i = 1, len do
		local idx = rng:int(1, #HEX_CHARS)
		out[i] = HEX_CHARS:sub(idx, idx)
	end
	return table.concat(out)
end

function M.ipv6_valid()
	local fixed = { "::", "::1", "fe80::1", "2001:db8::1", "2001:DB8::1/64", "fc00::/7" }
	return {
		sample = function(rng)
			local kind = rng:int(1, 4)
			if kind == 1 then
				return rng:pick(fixed)
			elseif kind == 2 then
				-- Full 8 groups
				local gs = {}
				for i = 1, 8 do gs[i] = rand_v6_group(rng) end
				return table.concat(gs, ":")
			elseif kind == 3 then
				-- Single "::" compression with 1..6 groups
				local left_n = rng:int(0, 3)
				local right_n = rng:int(0, 3)
				local l, r = {}, {}
				for i = 1, left_n do l[i] = rand_v6_group(rng) end
				for i = 1, right_n do r[i] = rand_v6_group(rng) end
				return table.concat(l, ":") .. "::" .. table.concat(r, ":")
			else
				local gs = {}
				for i = 1, rng:int(1, 4) do gs[i] = rand_v6_group(rng) end
				return table.concat(gs, ":") .. "::/" .. tostring(rng:int(0, 128))
			end
		end,
		shrink = function(val)
			if val == "::1" then return {} end
			return { "::1", "2001:db8::1" }
		end,
	}
end

function M.ipv6_malformed()
	local bad = {
		":::",
		"1:::2",
		":1::2",
		"1::2:",
		"2001:db8::1::2",
		"2001:db8:gggg::1",
		"1:2:3:4:5:6:7:8:9",
		"1:2:3:4:5:6:7",
		"12345::1",
		"2001:db8::1/129",
		"2001:db8::1/-1",
		"fe80::1; drop",
		"fe80::1 { }",
		"2001:db8::1\nfoo",
		"::1 foo",
	}
	return {
		sample = function(rng)
			if rng:int(1, 3) <= 2 then
				return rng:pick(bad)
			end
			local gs = {}
			local n = rng:pick({ 1, 2, 7, 9, 10 })
			for i = 1, n do gs[i] = rand_v6_group(rng) end
			return table.concat(gs, ":")
		end,
		shrink = function(val)
			if val == ":::" then return {} end
			return { ":::" }
		end,
	}
end

function M.mac()
	local seps = { ":", "-", "" }
	return {
		sample = function(rng)
			local sep = rng:pick(seps)
			local parts = {}
			for i = 1, 6 do
				local b = rng:int(0, 255)
				local fmt = rng:bool() and "%02x" or "%02X"
				parts[i] = string.format(fmt, b)
			end
			local s = table.concat(parts, sep)
			if s:lower():gsub("[^0-9a-f]", "") == "000000000000" then
				parts[1] = "aa"
				s = table.concat(parts, sep)
			end
			return s
		end,
		shrink = function(val)
			if val == "aa:bb:cc:dd:ee:ff" then return {} end
			return { "aa:bb:cc:dd:ee:ff" }
		end,
	}
end

local DOM_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"
local DOM_TLDS = { "com", "net", "org", "io", "dev", "app", "cn", "co", "xyz", "cloud" }

function M.domain(min_labels, max_labels)
	min_labels = min_labels or 2
	max_labels = max_labels or 4
	return {
		sample = function(rng)
			local n = rng:int(min_labels, max_labels)
			local labels = {}
			for i = 1, n - 1 do
				local len = rng:int(2, 8)
				local buf = {}
				for j = 1, len do
					local idx = rng:int(1, (j == 1) and 26 or #DOM_CHARS)
					buf[j] = DOM_CHARS:sub(idx, idx)
				end
				labels[i] = table.concat(buf)
			end
			labels[n] = rng:pick(DOM_TLDS)
			return table.concat(labels, ".")
		end,
		shrink = function(d)
			if type(d) ~= "string" then return {} end
			local out = {}
			local dot = d:find(".", 1, true)
			if dot then
				local parent = d:sub(dot + 1)
				if parent:find(".", 1, true) then
					out[#out + 1] = parent
				end
			end
			if d ~= "a.com" then out[#out + 1] = "a.com" end
			return out
		end,
	}
end

function M.url_ssrf()
	local fixed = {
		"http://127.0.0.1/hook",
		"https://127.0.0.1:8080/api",
		"http://127.255.255.254/",
		"http://localhost/admin",
		"http://sub.localhost/secret",
		"http://0.0.0.0/",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/internal",
		"http://172.16.0.1/internal",
		"http://172.31.255.1/internal",
		"http://192.168.1.5/cgi-bin/luci",
		"http://100.64.0.1/cgnat",
		"http://[::1]/",
		"http://[::]/",
		"http://[fe80::1]/",
		"http://[fc00::1]/",
		"http://[fd12:3456::1]/",
		"http://[::ffff:127.0.0.1]/",
		"https://[::ffff:127.0.0.1]:443/hook",
		"http://[::ffff:7f00:1]/",
		"http://[::ffff:192.168.1.1]/",
		"http://[::ffff:10.0.0.1]/",
		"http://[::ffff:169.254.169.254]/",
		"http://2130706433/",
		"http://0x7f000001/",
		"file:///etc/passwd",
		"gopher://1.1.1.1:80/_GET",
		"ftp://example.com/a",
		"http://example.com/a b",
		"http://example.com/a\nb",
	}
	return {
		sample = function(rng)
			local kind = rng:int(1, 5)
			if kind <= 3 then
				return rng:pick(fixed)
			elseif kind == 4 then
				-- Randomized private IPv4 SSRF URL
				local sub = rng:int(1, 4)
				local ip
				if sub == 1 then ip = string.format("10.%d.%d.%d", rng:int(0, 255), rng:int(0, 255), rng:int(1, 254))
				elseif sub == 2 then ip = string.format("172.%d.%d.%d", rng:int(16, 31), rng:int(0, 255), rng:int(1, 254))
				elseif sub == 3 then ip = string.format("192.168.%d.%d", rng:int(0, 255), rng:int(1, 254))
				else ip = string.format("127.%d.%d.%d", rng:int(0, 255), rng:int(0, 255), rng:int(1, 254)) end
				local scheme = rng:bool() and "http://" or "https://"
				return scheme .. ip .. "/hook"
			else
				-- Randomized IPv4-mapped IPv6 SSRF URL
				local ip = rng:pick({ "127.0.0.1", "10.0.0.1", "192.168.1.5", "169.254.169.254", "172.16.0.1" })
				return "http://[::ffff:" .. ip .. "]/hook"
			end
		end,
		shrink = function(u)
			if u == "http://[::ffff:127.0.0.1]/" or u == "http://127.0.0.1/" then return {} end
			if type(u) == "string" and u:find("::ffff:", 1, true) then
				return { "http://[::ffff:127.0.0.1]/" }
			end
			return { "http://127.0.0.1/", "http://192.168.1.1/" }
		end,
	}
end

-- ---------- Execution & Shrinking Engine ----------
local function run_prop(prop, val)
	local ok, res, reason = pcall(prop, val)
	if not ok then
		return false, "exception: " .. tostring(res)
	end
	if res == false then
		return false, reason and tostring(reason) or nil
	end
	if res == nil then
		return false, reason and tostring(reason) or "returned nil"
	end
	return true, nil
end

function M.forall(name, gen, prop, opts)
	opts = opts or {}
	local runs = tonumber(opts.runs) or M.runs
	local max_shrinks = tonumber(opts.max_shrinks) or 100
	local base_seed = tonumber(opts.seed) or M.seed
	local prop_seed = derive_seed(base_seed, name)
	local rng = M.new_rng(prop_seed)

	for i = 1, runs do
		local val = gen.sample(rng)
		local ok, reason = run_prop(prop, val)
		if not ok then
			local cur = val
			local cur_reason = reason
			local shrinks = 0
			local shrink_fn = gen.shrink or shrink_value_generic
			while shrinks < max_shrinks do
				local cands = shrink_fn(cur)
				if type(cands) ~= "table" or #cands == 0 then break end
				local shrunk = false
				for _, cand in ipairs(cands) do
					local cok, creason = run_prop(prop, cand)
					if not cok then
						cur = cand
						cur_reason = creason
						shrinks = shrinks + 1
						shrunk = true
						break
					end
				end
				if not shrunk then break end
			end
			M.fail = M.fail + 1
			local msg = string.format("[FAIL] %s (seed=%d, run=%d/%d, shrinks=%d) counterexample=%s",
				name, base_seed, i, runs, shrinks, M.pretty(cur))
			if cur_reason and cur_reason ~= "" then
				msg = msg .. " reason=" .. tostring(cur_reason)
			end
			M.failures[#M.failures + 1] = msg
			print(msg)
			return false
		end
	end

	M.pass = M.pass + 1
	print(string.format("[PASS] %s (%d runs)", name, runs))
	return true
end

function M.check(name, cond, detail)
	if cond then
		M.pass = M.pass + 1
		print(string.format("[PASS] %s", name))
		return true
	end
	M.fail = M.fail + 1
	local msg = string.format("[FAIL] %s (seed=%d, run=1/1, shrinks=0) counterexample=%s",
		name, M.seed, M.pretty(detail or false))
	M.failures[#M.failures + 1] = msg
	print(msg)
	return false
end

function M.finish(cleanup_fn)
	if type(cleanup_fn) == "function" then
		pcall(cleanup_fn)
	end
	print(string.format("PBT SUMMARY: pass=%d fail=%d seed=%d runs=%d",
		M.pass, M.fail, M.seed, M.runs))
	if M.fail > 0 then
		os.exit(1)
	end
	os.exit(0)
end

return M
