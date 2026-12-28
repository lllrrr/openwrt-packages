-- zora/geoip.lua — Zero-dependency Lua 5.1 GeoIP v2/v3 .xdb reader & optional DB manager
-- Supports both IPv4 (14B LE segment) and IPv6 (38B BE segment) seek-based binary search
-- without loading multi-megabyte .xdb files into RAM.

local ok_fs, fs = pcall(require, "nixio.fs")
if not ok_fs then fs = nil end
local ok_nx, nixio = pcall(require, "nixio")
if not ok_nx then nixio = nil end
local ok_jc, jsonc = pcall(require, "luci.jsonc")
if not ok_jc then jsonc = nil end
local ok_jm, jsonm = pcall(require, "zora.json")
if not ok_jm then jsonm = nil end
local ok_u, util = pcall(require, "zora.util")
if not ok_u then util = nil end

local M = {}

local HEADER_LEN = 256
local VEC_ENTRY_SIZE = 8
local SEG_SIZE_V4 = 14
local SEG_SIZE_V6 = 38
local CACHE_MAX = 4096
local OVERLAY_HEADROOM_KB = 5120

local DEFAULT_V4_CANDIDATES = {
	"/etc/zora/ipdb/ip2region_v4.xdb",
	"/etc/zora/ipdb/custom_v4.xdb",
	"/etc/config/lucky.daji/ipdb/ip2region_v4.xdb",
	"/usr/share/ip2region/ip2region_v4.xdb",
	"/etc/ip2region/ip2region_v4.xdb",
}

local DEFAULT_V6_CANDIDATES = {
	"/etc/zora/ipdb/ip2region_v6.xdb",
	"/etc/zora/ipdb/custom_v6.xdb",
	"/etc/config/lucky.daji/ipdb/ip2region_v6.xdb",
	"/usr/share/ip2region/ip2region_v6.xdb",
	"/etc/ip2region/ip2region_v6.xdb",
}

M.V4_CANDIDATES = DEFAULT_V4_CANDIDATES
M.V6_CANDIDATES = DEFAULT_V6_CANDIDATES

M.PRESETS = {
	{
		id = "ip2region_v4",
		family = "v4",
		name_zh = "IP2Region IPv4 (官方)",
		name_en = "IP2Region IPv4 (Official)",
		desc_zh = "国内省市与运营商精准，~10.6 MB · Apache-2.0",
		desc_en = "Accurate CN/global IPv4 regions & ISP, ~10.6 MB · Apache-2.0",
		size_mb = 11,
		filename = "ip2region_v4.xdb",
		url = "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb",
	},
	{
		id = "ip2region_v6",
		family = "v6",
		name_zh = "IP2Region IPv6 (官方)",
		name_en = "IP2Region IPv6 (Official)",
		desc_zh = "IPv6 全球归属地与运营商，~35.6 MB · Apache-2.0",
		desc_en = "Global IPv6 regions & ISP, ~35.6 MB · Apache-2.0",
		size_mb = 36,
		filename = "ip2region_v6.xdb",
		url = "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v6.xdb",
	},
}

local COUNTRY_CC_MAP = {
	["中国"] = "CN", ["China"] = "CN",
	["香港"] = "HK", ["澳门"] = "MO", ["台湾"] = "TW",
	["美国"] = "US", ["日本"] = "JP", ["新加坡"] = "SG",
	["韩国"] = "KR", ["英国"] = "GB", ["德国"] = "DE",
	["法国"] = "FR", ["加拿大"] = "CA", ["澳大利亚"] = "AU",
	["俄罗斯"] = "RU", ["荷兰"] = "NL", ["印度"] = "IN",
}

local CFG = {
	CFG_FILE = "/etc/zora/geoip.json",
	MANAGED_DIR = "/etc/zora/ipdb",
	DL_STATUS_FILE = "/tmp/zora-geoip-dl.json",
	V4_CANDIDATES = DEFAULT_V4_CANDIDATES,
	V6_CANDIDATES = DEFAULT_V6_CANDIDATES,
	now_fn = nil,
	overlay_free_fn = nil,
	spawn_fn = nil,
}

local ST = {
	v4 = {},
	v6 = {},
	cache = {},
	cache_n = 0,
	cfg_doc = nil,
	cfg_key = nil,
	cfg_ts = 0,
}

-- ---------- Internal helpers ----------

local function now_ts()
	return (type(CFG.now_fn) == "function") and CFG.now_fn() or os.time()
end

local function trim(s)
	if util and util.trim then return util.trim(s) end
	return (tostring(s or ""):match("^%s*(.-)%s*$"))
end

local function shq(s)
	if util and util.shq then return util.shq(s) end
	return "'" .. tostring(s or ""):gsub("'", "'\\''") .. "'"
end

local function ok_resp(t)
	t = (type(t) == "table") and t or {}
	t.success = true
	return t
end

local function err_resp(msg)
	return { success = false, error = tostring(msg or "error") }
end

local function file_stat(path)
	if type(path) ~= "string" or path == "" then return nil end
	if fs and type(fs.stat) == "function" then
		return fs.stat(path)
	end
	local fh = io.open(path, "rb")
	if not fh then return nil end
	local sz = fh:seek("end") or 0
	fh:close()
	return { size = sz, mtime = 0, ino = 0, type = "reg" }
end

local function mkdirr(dir)
	if type(dir) ~= "string" or dir == "" then return false end
	if fs and type(fs.mkdirr) == "function" then
		return fs.mkdirr(dir)
	end
	return os.execute("mkdir -p " .. shq(dir) .. " >/dev/null 2>&1") == 0
end

local function chmod_644(path)
	if util and util.chmod_644 then return util.chmod_644(path) end
	if fs and type(fs.chmod) == "function" then
		local okm, r = pcall(fs.chmod, path, "644")
		if okm and r then return true end
	end
	return os.execute("chmod 644 " .. shq(path) .. " >/dev/null 2>&1") == 0
end

local function load_json(path, fallback)
	if jsonm and type(jsonm.load) == "function" then
		return jsonm.load(path, fallback)
	end
	local fh = io.open(path, "r")
	if not fh then return fallback() end
	local raw = fh:read("*a")
	fh:close()
	if jsonc and type(jsonc.parse) == "function" then
		local p = jsonc.parse(raw)
		if type(p) == "table" then return p end
	end
	return fallback()
end

local function save_json(path, tbl)
	if jsonm and type(jsonm.save) == "function" then
		return jsonm.save(path, tbl)
	end
	if not (jsonc and type(jsonc.stringify) == "function") then return false end
	local dir = path:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then mkdirr(dir) end
	local o = jsonc.stringify(tbl)
	if o == "[]" then o = "{}" end
	local pid = (nixio and nixio.getpid) and nixio.getpid() or 0
	local tmp = path .. "." .. tostring(pid) .. ".tmp"
	local fh = io.open(tmp, "w")
	if not fh then return false end
	local okw, okc = fh:write(o), fh:close()
	if not okw or okc == false then os.remove(tmp); return false end
	if not os.rename(tmp, path) then os.remove(tmp); return false end
	return true
end

local function le_u16(s, i)
	local a, b = s:byte(i, i + 1)
	if not b then return nil end
	return a + b * 256
end

local function le_u32(s, i)
	local a, b, c, d = s:byte(i, i + 3)
	if not d then return nil end
	return a + b * 256 + c * 65536 + d * 16777216
end

local function stat_sig(st)
	if not st then return "missing" end
	return tostring(st.ino or 0) .. ":" .. tostring(st.mtime or 0) .. ":" .. tostring(st.size or 0)
end

-- ---------- IP parsing & private/reserved filtering ----------

local function is_private_v4(a, b)
	return a == 0 or a == 10 or a == 127 or a >= 224
		or (a == 169 and b == 254)
		or (a == 172 and b >= 16 and b <= 31)
		or (a == 192 and b == 168)
		or (a == 100 and b >= 64 and b <= 127)
end

local function parse_ipv4(ip)
	if type(ip) ~= "string" then return nil end
	local o1, o2, o3, o4 = ip:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
	if not o1 then return nil end
	local n1, n2, n3, n4 = tonumber(o1), tonumber(o2), tonumber(o3), tonumber(o4)
	if not (n1 and n2 and n3 and n4) or n1 > 255 or n2 > 255 or n3 > 255 or n4 > 255 then return nil end
	return n1, n2, n3, n4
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
		local i = s:find("::", pos, true)
		if not i then break end
		dc = dc + 1
		if dc > 1 then return nil end
		dc_pos = i
		pos = i + 2
	end
	local function parse_part(part)
		local arr = {}
		if part == "" then return arr end
		for g in (part .. ":"):gmatch("([^:]*):") do
			if #g < 1 or #g > 4 or not g:match("^[0-9a-f]+$") then return nil end
			arr[#arr + 1] = tonumber(g, 16)
		end
		return arr
	end
	if dc == 0 then
		local g = parse_part(s)
		return (g and #g == 8) and g or nil
	end
	local lg, rg = parse_part(s:sub(1, dc_pos - 1)), parse_part(s:sub(dc_pos + 2))
	if not lg or not rg or (#lg + #rg) > 7 then return nil end
	local groups = {}
	for i = 1, #lg do groups[#groups + 1] = lg[i] end
	for _ = 1, 8 - #lg - #rg do groups[#groups + 1] = 0 end
	for i = 1, #rg do groups[#groups + 1] = rg[i] end
	return groups
end

local function is_private_v6_groups(g)
	local z1_4 = (g[1] == 0 and g[2] == 0 and g[3] == 0 and g[4] == 0)
	local z1_5 = z1_4 and g[5] == 0
	local z1_6 = z1_5 and g[6] == 0
	if z1_6 and g[7] == 0 and (g[8] == 0 or g[8] == 1) then return true end
	if (g[1] >= 0xfe80 and g[1] <= 0xfebf)
		or (g[1] >= 0xfc00 and g[1] <= 0xfdff)
		or g[1] >= 0xff00 then
		return true
	end
	local is_v4_embed = (z1_5 and g[6] == 0xffff) or z1_6
		or (z1_4 and g[5] == 0xffff and g[6] == 0)
		or (g[1] == 0x0064 and g[2] == 0xff9b and g[3] == 0 and g[4] == 0 and g[5] == 0 and g[6] == 0)
	if is_v4_embed and is_private_v4(math.floor(g[7] / 256), g[7] % 256) then return true end
	return false
end

local function groups_to_bytes16(g)
	return string.char(
		math.floor(g[1] / 256), g[1] % 256, math.floor(g[2] / 256), g[2] % 256,
		math.floor(g[3] / 256), g[3] % 256, math.floor(g[4] / 256), g[4] % 256,
		math.floor(g[5] / 256), g[5] % 256, math.floor(g[6] / 256), g[6] % 256,
		math.floor(g[7] / 256), g[7] % 256, math.floor(g[8] / 256), g[8] % 256
	)
end

-- ---------- .xdb v2/v3 header validator ----------

function M.inspect_xdb(path)
	if type(path) ~= "string" or path == "" then return nil, "empty path" end
	local st = file_stat(path)
	local fh, open_err = io.open(path, "rb")
	if not fh then return nil, open_err or "cannot open file" end
	local hdr = fh:read(HEADER_LEN)
	local sz = (st and tonumber(st.size)) or fh:seek("end") or 0
	fh:close()
	if not hdr or #hdr < HEADER_LEN or sz <= HEADER_LEN then
		return nil, "file too small for xdb header"
	end
	local ver = le_u16(hdr, 1)
	if ver ~= 2 and ver ~= 3 then
		return nil, "unsupported xdb version: " .. tostring(ver)
	end
	local ip_ver = (ver == 3) and le_u16(hdr, 17) or 4
	if ip_ver ~= 4 and ip_ver ~= 6 then
		return nil, "unsupported xdb ip_version: " .. tostring(ip_ver)
	end
	local created_at = le_u32(hdr, 5) or 0
	return {
		ok = true,
		version = ver,
		ip_version = ip_ver,
		family = (ip_ver == 6) and "v6" or "v4",
		created_at = created_at,
		size = sz,
	}
end

-- ---------- Config & lazy handle management ----------

local function load_cfg()
	local now = now_ts()
	if ST.cfg_doc and ST.cfg_ts == now then return ST.cfg_doc end
	ST.cfg_ts = now
	local st = file_stat(CFG.CFG_FILE)
	local key = stat_sig(st)
	if ST.cfg_doc and ST.cfg_key == key then return ST.cfg_doc end
	local doc = load_json(CFG.CFG_FILE, function() return { v4_path = "", v6_path = "" } end)
	local clean = {
		v4_path = (type(doc.v4_path) == "string") and trim(doc.v4_path) or "",
		v6_path = (type(doc.v6_path) == "string") and trim(doc.v6_path) or "",
	}
	ST.cfg_doc, ST.cfg_key = clean, key
	return clean
end

local function close_slot(fam)
	local slot = ST[fam]
	if slot and slot.fh then
		pcall(function() slot.fh:close() end)
	end
	ST[fam] = {}
end

function M.close_all()
	close_slot("v4")
	close_slot("v6")
	ST.cache = {}
	ST.cache_n = 0
	ST.cfg_doc = nil
	ST.cfg_key = nil
	ST.cfg_ts = 0
end

function M.setup(opts)
	opts = opts or {}
	CFG.CFG_FILE = opts.CFG_FILE or opts.cfg_file or "/etc/zora/geoip.json"
	CFG.MANAGED_DIR = (opts.MANAGED_DIR or opts.managed_dir or "/etc/zora/ipdb"):gsub("/+$", "")
	CFG.DL_STATUS_FILE = opts.DL_STATUS_FILE or opts.dl_status_file or "/tmp/zora-geoip-dl.json"
	CFG.V4_CANDIDATES = opts.V4_CANDIDATES or opts.v4_candidates or DEFAULT_V4_CANDIDATES
	CFG.V6_CANDIDATES = opts.V6_CANDIDATES or opts.v6_candidates or DEFAULT_V6_CANDIDATES
	CFG.now_fn = opts.now_fn
	CFG.overlay_free_fn = opts.overlay_free_fn
	CFG.spawn_fn = opts.spawn_fn
	M.V4_CANDIDATES = CFG.V4_CANDIDATES
	M.V6_CANDIDATES = CFG.V6_CANDIDATES
	M.close_all()
end

local function resolve_path(fam)
	local cfg_doc = load_cfg()
	local explicit = (fam == "v6") and cfg_doc.v6_path or cfg_doc.v4_path
	if explicit ~= "" then
		local info = M.inspect_xdb(explicit)
		if info and info.ok and info.family == fam then
			return explicit, info, file_stat(explicit), explicit, 0
		end
		return nil, nil, nil, explicit, 0
	end
	local cands = (fam == "v6") and CFG.V6_CANDIDATES or CFG.V4_CANDIDATES
	for idx, p in ipairs(cands or {}) do
		local st = file_stat(p)
		if st and (tonumber(st.size) or 0) > HEADER_LEN then
			local info = M.inspect_xdb(p)
			if info and info.ok and info.family == fam then
				return p, info, st, "", idx
			end
		end
	end
	return nil, nil, nil, "", 0
end

local function has_higher_candidate(fam, cur_idx)
	if not cur_idx or cur_idx <= 1 then return false end
	local cands = (fam == "v6") and CFG.V6_CANDIDATES or CFG.V4_CANDIDATES
	for i = 1, cur_idx - 1 do
		local st = file_stat(cands[i])
		if st and (tonumber(st.size) or 0) > HEADER_LEN then return true end
	end
	return false
end

local function open_family(fam)
	local slot = ST[fam]
	local now = now_ts()
	if slot.fh and slot.path then
		if slot.stat_ts == now then return slot.fh end
		slot.stat_ts = now
		local cfg_doc = load_cfg()
		local explicit = (fam == "v6") and cfg_doc.v6_path or cfg_doc.v4_path
		local st = file_stat(slot.path)
		if st and explicit == slot.explicit
			and not (explicit == "" and has_higher_candidate(fam, slot.cand_idx))
			and st.ino == slot.ino and st.mtime == slot.mtime and st.size == slot.size then
			return slot.fh
		end
		close_slot(fam)
		ST.cache, ST.cache_n = {}, 0
		slot = ST[fam]
	elseif slot.miss_ts == now then
		return nil
	end

	local path, info, st, explicit, cand_idx = resolve_path(fam)
	if not path then
		slot.miss_ts = now
		return nil
	end
	local fh = io.open(path, "rb")
	if not fh then
		slot.miss_ts = now
		return nil
	end
	ST[fam] = {
		fh = fh,
		path = path,
		ino = st and st.ino or nil,
		mtime = st and st.mtime or nil,
		size = (st and tonumber(st.size)) or info.size,
		stat_ts = now,
		version = info.version,
		explicit = explicit,
		cand_idx = cand_idx,
		miss_ts = 0,
	}
	return fh
end

local function cache_put(ip, val)
	if ST.cache_n >= CACHE_MAX then
		ST.cache = {}
		ST.cache_n = 0
	end
	ST.cache[ip] = val
	ST.cache_n = ST.cache_n + 1
end

-- ---------- Pure-Lua 5.1 seek binary search ----------

local function lookup_v4(fh, ip, n1, n2, n3, n4)
	if not fh:seek("set", HEADER_LEN + (n1 * 256 + n2) * VEC_ENTRY_SIZE) then return nil end
	local vbuf = fh:read(VEC_ENTRY_SIZE)
	if not vbuf or #vbuf < VEC_ENTRY_SIZE then return nil end
	local s_ptr, e_ptr = le_u32(vbuf, 1), le_u32(vbuf, 5)
	if not s_ptr or not e_ptr or s_ptr == 0 or e_ptr == 0 or e_ptr < s_ptr then
		cache_put(ip, false)
		return nil
	end
	local ip_u32 = n1 * 16777216 + n2 * 65536 + n3 * 256 + n4
	local low, high = 0, math.floor((e_ptr - s_ptr) / SEG_SIZE_V4)
	while low <= high do
		local mid = math.floor((low + high) / 2)
		if not fh:seek("set", s_ptr + mid * SEG_SIZE_V4) then break end
		local seg = fh:read(SEG_SIZE_V4)
		if not seg or #seg ~= SEG_SIZE_V4 then break end
		local s_ip, e_ip = le_u32(seg, 1), le_u32(seg, 5)
		if not s_ip or not e_ip then break end
		if ip_u32 < s_ip then
			high = mid - 1
		elseif ip_u32 > e_ip then
			low = mid + 1
		else
			local d_len, d_ptr = le_u16(seg, 9), le_u32(seg, 11)
			if not d_len or d_len == 0 or d_len > 4096 or not d_ptr or not fh:seek("set", d_ptr) then return nil end
			local r = fh:read(d_len)
			if not r or #r ~= d_len then return nil end
			cache_put(ip, r)
			return r
		end
	end
	cache_put(ip, false)
	return nil
end

local function lookup_v6(fh, ip, g)
	local ipb = groups_to_bytes16(g)
	local b1, b2 = ipb:byte(1, 2)
	if not fh:seek("set", HEADER_LEN + (b1 * 256 + b2) * VEC_ENTRY_SIZE) then return nil end
	local vbuf = fh:read(VEC_ENTRY_SIZE)
	if not vbuf or #vbuf < VEC_ENTRY_SIZE then return nil end
	local s_ptr, e_ptr = le_u32(vbuf, 1), le_u32(vbuf, 5)
	if not s_ptr or not e_ptr or s_ptr == 0 or e_ptr == 0 or e_ptr < s_ptr then
		cache_put(ip, false)
		return nil
	end
	local low, high = 0, math.floor((e_ptr - s_ptr) / SEG_SIZE_V6)
	while low <= high do
		local mid = math.floor((low + high) / 2)
		if not fh:seek("set", s_ptr + mid * SEG_SIZE_V6) then break end
		local seg = fh:read(SEG_SIZE_V6)
		if not seg or #seg ~= SEG_SIZE_V6 then break end
		local s_ip, e_ip = seg:sub(1, 16), seg:sub(17, 32)
		if ipb < s_ip then
			high = mid - 1
		elseif ipb > e_ip then
			low = mid + 1
		else
			local d_len, d_ptr = le_u16(seg, 33), le_u32(seg, 35)
			if not d_len or d_len == 0 or d_len > 4096 or not d_ptr or not fh:seek("set", d_ptr) then return nil end
			local r = fh:read(d_len)
			if not r or #r ~= d_len then return nil end
			cache_put(ip, r)
			return r
		end
	end
	cache_put(ip, false)
	return nil
end

function M.lookup(ip)
	if type(ip) ~= "string" or ip == "" then return nil end
	ip = trim(ip)
	if ip == "" then return nil end
	-- Check cache after verifying handle freshness for the IP family
	if ip:find(":", 1, true) then
		local g = parse_ipv6_groups(ip)
		if not g or is_private_v6_groups(g) then return nil end
		local fh = open_family("v6")
		if not fh then return nil end
		local cached = ST.cache[ip]
		if cached ~= nil then return cached or nil end
		return lookup_v6(fh, ip, g)
	end
	local n1, n2, n3, n4 = parse_ipv4(ip)
	if not n1 or is_private_v4(n1, n2) then return nil end
	local fh = open_family("v4")
	if not fh then return nil end
	local cached = ST.cache[ip]
	if cached ~= nil then return cached or nil end
	return lookup_v4(fh, ip, n1, n2, n3, n4)
end

-- ---------- Formatting helpers ----------

local function clean_geo_token(v)
	local s = trim(v)
	if s == "" or s == "0" or s == "内网IP" or s == "未知" then return "" end
	local low = s:lower()
	if low == "reserved" or low == "private" or low == "unknown" then return "" end
	return s
end

function M.parse_fields(raw)
	if type(raw) ~= "string" or raw == "" then return nil end
	local p = {}
	for part in (raw .. "|"):gmatch("([^|]*)|") do
		p[#p + 1] = part
	end
	local country, province, city, isp, cc = "", "", "", "", ""
	local p5 = trim(p[5] or "")
	if #p >= 5 and p5:match("^[A-Za-z][A-Za-z]$") then
		-- ip2region v3: Country|Province|City|ISP|ISO
		country = clean_geo_token(p[1])
		province = clean_geo_token(p[2])
		city = clean_geo_token(p[3])
		isp = clean_geo_token(p[4])
		cc = p5:upper()
	elseif #p >= 5 then
		-- ip2region v2: Country|Region|Province|City|ISP
		country = clean_geo_token(p[1])
		province = clean_geo_token(p[3])
		city = clean_geo_token(p[4])
		isp = clean_geo_token(p[5])
	else
		-- 4-field or shorter: Country|Province|City|ISP
		country = clean_geo_token(p[1])
		province = clean_geo_token(p[2])
		city = clean_geo_token(p[3])
		isp = clean_geo_token(p[4])
	end
	if cc == "" and country ~= "" then
		cc = COUNTRY_CC_MAP[country] or ""
	end
	if country == "" and province == "" and city == "" and isp == "" and cc == "" then
		return nil
	end
	return { cc = cc, country = country, province = province, city = city, isp = isp, raw = raw }
end

function M.fields(ip)
	local raw = M.lookup(ip)
	if not raw then return nil end
	return M.parse_fields(raw)
end

local function norm_dedup(s)
	return (s:gsub("特别行政区$", ""):gsub("省$", ""):gsub("市$", "")):lower()
end

function M.short(ip)
	local f = M.fields(ip)
	if not f then return "" end
	local parts, seen = {}, {}
	local function push(s)
		if type(s) ~= "string" or s == "" then return end
		local k = norm_dedup(s)
		if k == "" or seen[k] then return end
		seen[k] = true
		parts[#parts + 1] = s
	end
	if f.country == "中国" or f.country == "China" then
		if f.province ~= "" then push((f.province:gsub("特别行政区$", ""):gsub("省$", ""):gsub("市$", ""))) end
		if f.city ~= "" then push((f.city:gsub("市$", ""))) end
		if #parts == 0 then push(f.country) end
	else
		push(f.country)
		if #parts == 0 then
			push(f.province)
			push(f.city)
		end
	end
	push(f.isp)
	return table.concat(parts, " · ")
end

-- ---------- Management & DB operations ----------

local function classify_source(path, configured)
	if type(path) ~= "string" or path == "" then return "none" end
	local mpref = CFG.MANAGED_DIR .. "/"
	if path:sub(1, #mpref) == mpref then return "managed" end
	if configured ~= "" and path == configured then return "custom" end
	if path:find("lucky", 1, true) then return "lucky" end
	return "system"
end

local function get_overlay_free_kb()
	if type(CFG.overlay_free_fn) == "function" then
		return tonumber(CFG.overlay_free_fn()) or 0
	end
	local target = file_stat("/overlay") and "/overlay" or CFG.MANAGED_DIR
	if not file_stat(target) then target = "/etc" end
	if not file_stat(target) then target = "/" end
	local f = io.popen("df -k " .. shq(target) .. " 2>/dev/null")
	if not f then return 0 end
	local out = f:read("*a") or ""
	f:close()
	local avail_kb = 0
	for line in out:gmatch("[^\r\n]+") do
		local _, _, avail = line:match("(%d+)%s+(%d+)%s+(%d+)%s+%d+%%")
		if avail then avail_kb = tonumber(avail) or avail_kb end
	end
	return avail_kb
end

local function read_dl_status()
	local st = file_stat(CFG.DL_STATUS_FILE)
	if not st then return nil end
	local dl = load_json(CFG.DL_STATUS_FILE, function() return nil end)
	if type(dl) ~= "table" or not dl.state then return nil end
	if dl.state == "downloading" then
		local ts = tonumber(dl.ts) or 0
		if ts > 0 and (now_ts() - ts) > 600 then
			dl.state = "error"
			dl.error = "download timed out"
			save_json(CFG.DL_STATUS_FILE, dl)
		end
	end
	return dl
end

local function validate_custom_path(p, expected_family)
	if type(p) ~= "string" then return false, "invalid path" end
	p = trim(p)
	if p == "" then return true, "" end
	if #p > 512 or p:sub(1, 1) ~= "/" then return false, "path must be an absolute path" end
	if p:find("..", 1, true) then return false, "path must not contain .." end
	if p:find("[%s%c]") or p:find("[;&|$`<>\\'\"*?{}%[%]%(%)]") then
		return false, "path contains disallowed characters"
	end
	local info, ierr = M.inspect_xdb(p)
	if not info or not info.ok then return false, ierr or "invalid xdb file" end
	if info.family ~= expected_family then
		return false, "expected " .. expected_family .. " xdb, got " .. tostring(info.family)
	end
	return true, p
end

local function validate_remote_url(url)
	if type(url) ~= "string" or url == "" or #url > 2048 then return false, "invalid url" end
	if url:find("[%s%c]") then return false, "url contains whitespace or control characters" end
	if not url:match("^https?://") then return false, "url must start with http:// or https://" end
	local host = url:match("^https?://([^/%?#]+)")
	if not host or host == "" then return false, "missing host" end
	host = host:gsub("^.*@", "")
	if host:sub(1, 1) == "[" then
		local v6, rest = host:match("^%[([^%]]+)%](.*)$")
		if not v6 or (rest ~= "" and not rest:match("^:%d+$")) then return false, "invalid ipv6 host" end
		if v6:find("%%", 1, true) then return false, "loopback, private or link-local host rejected" end
		local g = parse_ipv6_groups(v6:lower())
		if not g then return false, "invalid ipv6 host" end
		if is_private_v6_groups(g) then return false, "loopback, private or link-local host rejected" end
		return true, url
	end
	host = host:gsub(":%d+$", ""):lower()
	if host == "" or host == "localhost" or host:match("%.localhost$") then
		return false, "loopback host rejected"
	end
	if host:match("^0x") or host:match("^%d+$") then
		return false, "numeric host form rejected"
	end
	if host:match("^[0-9%.]+$") then
		local a, b, c, d = host:match("^(%d+)%.(%d+)%.(%d+)%.(%d+)$")
		if not a or a:match("^0%d") or b:match("^0%d") or c:match("^0%d") or d:match("^0%d") then
			return false, "numeric host form rejected"
		end
		a, b, c, d = tonumber(a), tonumber(b), tonumber(c), tonumber(d)
		if a > 255 or b > 255 or c > 255 or d > 255 then return false, "numeric host form rejected" end
		if is_private_v4(a, b) then return false, "loopback, private or link-local host rejected" end
	end
	return true, url
end

local function install_file_atomic(src, dst)
	local dir = dst:match("^(.+)/[^/]+$")
	if dir and dir ~= "" then mkdirr(dir) end
	local tmp_dst = dst .. ".tmp"
	os.remove(tmp_dst)
	if not os.rename(src, tmp_dst) then
		-- Cross-device move (e.g. tmpfs /tmp -> overlayfs /etc/zora/ipdb): stream in 64 KB chunks
		local rf = io.open(src, "rb")
		if not rf then return false, "cannot read downloaded file" end
		local wf = io.open(tmp_dst, "wb")
		if not wf then rf:close(); return false, "cannot create target file" end
		while true do
			local chunk = rf:read(65536)
			if not chunk then break end
			if not wf:write(chunk) then
				rf:close(); wf:close(); os.remove(tmp_dst)
				return false, "write failed (disk full?)"
			end
		end
		rf:close()
		if wf:close() == false then os.remove(tmp_dst); return false, "close failed" end
		os.remove(src)
	end
	chmod_644(tmp_dst)
	if not os.rename(tmp_dst, dst) then
		os.remove(tmp_dst)
		return false, "atomic rename failed"
	end
	chmod_644(dst)
	return true
end

function M._fail_download(dl_id, family, reason)
	save_json(CFG.DL_STATUS_FILE, {
		state = "error",
		id = tostring(dl_id or ""),
		family = tostring(family or ""),
		ts = now_ts(),
		error = tostring(reason or "download failed"),
	})
	return false, reason
end

function M._finalize_download(tmp_path, expected_family, preset_filename, dl_id)
	expected_family = trim(expected_family or "")
	preset_filename = trim(preset_filename or "")
	local info, ierr = M.inspect_xdb(tmp_path)
	if not info or not info.ok then
		os.remove(tmp_path)
		return M._fail_download(dl_id, expected_family, ierr or "invalid xdb file")
	end
	if expected_family ~= "" and info.family ~= expected_family then
		os.remove(tmp_path)
		return M._fail_download(dl_id, expected_family, "expected " .. expected_family .. " xdb, got " .. tostring(info.family))
	end
	local fname = preset_filename
	if fname == "" then
		fname = (info.family == "v6") and "custom_v6.xdb" or "custom_v4.xdb"
	end
	local target = CFG.MANAGED_DIR .. "/" .. fname
	local exist_st = file_stat(target)
	local exist_kb = exist_st and math.floor((tonumber(exist_st.size) or 0) / 1024) or 0
	local need_kb = math.ceil((tonumber(info.size) or 0) / 1024) + OVERLAY_HEADROOM_KB
	local free_kb = get_overlay_free_kb()
	if free_kb + exist_kb < need_kb then
		os.remove(tmp_path)
		return M._fail_download(dl_id, info.family,
			string.format("insufficient space on /overlay (%d KB free, need >= %d KB)", free_kb, need_kb))
	end
	local oki, iwhy = install_file_atomic(tmp_path, target)
	if not oki then
		os.remove(tmp_path)
		return M._fail_download(dl_id, info.family, iwhy or "install failed")
	end
	M.close_all()
	save_json(CFG.DL_STATUS_FILE, {
		state = "done",
		id = tostring(dl_id or ""),
		family = info.family,
		path = target,
		size = info.size,
		version = info.version,
		ts = now_ts(),
		error = "",
	})
	return true, target
end

function M.status()
	local cfg_doc = load_cfg()
	local function fam_info(fam)
		local explicit = (fam == "v6") and cfg_doc.v6_path or cfg_doc.v4_path
		local p, info, st = resolve_path(fam)
		if p and info then
			return {
				active = true,
				path = p,
				source = classify_source(p, explicit),
				size = info.size,
				mtime = st and tonumber(st.mtime) or 0,
				version = info.version,
				ip_version = info.ip_version,
				created_at = info.created_at,
			}
		end
		return { active = false, path = "", source = "none", size = 0, mtime = 0, version = 0 }
	end

	local v4, v6 = fam_info("v4"), fam_info("v6")

	local local_found, seen = {}, {}
	local function probe_path(p)
		if type(p) ~= "string" or p == "" or seen[p] then return end
		seen[p] = true
		local st = file_stat(p)
		if not st or (tonumber(st.size) or 0) <= HEADER_LEN then return end
		local info = M.inspect_xdb(p)
		if not info or not info.ok then return end
		local_found[#local_found + 1] = {
			path = p,
			family = info.family,
			source = classify_source(p, ""),
			size = info.size,
			mtime = tonumber(st.mtime) or 0,
			version = info.version,
			active = (p == v4.path or p == v6.path),
		}
	end
	if cfg_doc.v4_path ~= "" then probe_path(cfg_doc.v4_path) end
	if cfg_doc.v6_path ~= "" then probe_path(cfg_doc.v6_path) end
	for _, p in ipairs(CFG.V4_CANDIDATES or {}) do probe_path(p) end
	for _, p in ipairs(CFG.V6_CANDIDATES or {}) do probe_path(p) end

	local presets = {}
	for _, pr in ipairs(M.PRESETS) do
		local tpath = CFG.MANAGED_DIR .. "/" .. pr.filename
		local info = M.inspect_xdb(tpath)
		local installed = (info ~= nil and info.ok and info.family == pr.family)
		local active = installed and ((pr.family == "v4" and v4.path == tpath) or (pr.family == "v6" and v6.path == tpath))
		presets[#presets + 1] = {
			id = pr.id,
			family = pr.family,
			name_zh = pr.name_zh,
			name_en = pr.name_en,
			desc_zh = pr.desc_zh,
			desc_en = pr.desc_en,
			size_mb = pr.size_mb,
			filename = pr.filename,
			url = pr.url,
			installed = installed,
			active = active,
			path = tpath,
			size = installed and info.size or 0,
		}
	end

	return ok_resp({
		v4 = v4,
		v6 = v6,
		local_found = local_found,
		presets = presets,
		overlay_free_kb = get_overlay_free_kb(),
		download = read_dl_status(),
		config = { v4_path = cfg_doc.v4_path, v6_path = cfg_doc.v6_path },
	})
end

function M.set(cfg_tbl)
	if type(cfg_tbl) ~= "table" then return err_resp("config table required") end
	local cur = load_cfg()
	local new_v4, new_v6 = cur.v4_path, cur.v6_path
	if cfg_tbl.v4_path ~= nil then
		local ok4, res4 = validate_custom_path(cfg_tbl.v4_path, "v4")
		if not ok4 then return err_resp("v4_path: " .. tostring(res4)) end
		new_v4 = res4
	end
	if cfg_tbl.v6_path ~= nil then
		local ok6, res6 = validate_custom_path(cfg_tbl.v6_path, "v6")
		if not ok6 then return err_resp("v6_path: " .. tostring(res6)) end
		new_v6 = res6
	end
	local saved = { v4_path = new_v4, v6_path = new_v6 }
	if not save_json(CFG.CFG_FILE, saved) then
		return err_resp("failed to save geoip config")
	end
	M.close_all()
	return ok_resp({ config = saved })
end

function M.download(preset_id, custom_url)
	preset_id = trim(preset_id or "")
	custom_url = trim(custom_url or "")

	local dl = read_dl_status()
	if dl and dl.state == "downloading" then
		return err_resp("another GeoIP download is already in progress")
	end

	local url, expected_family, preset_filename, need_kb, dl_id = "", "", "", OVERLAY_HEADROOM_KB, ""
	if preset_id ~= "" then
		local pr = nil
		for _, item in ipairs(M.PRESETS) do
			if item.id == preset_id then pr = item; break end
		end
		if not pr then return err_resp("unknown preset: " .. preset_id) end
		url = pr.url
		expected_family = pr.family
		preset_filename = pr.filename
		need_kb = (tonumber(pr.size_mb) or 12) * 1024 + OVERLAY_HEADROOM_KB
		dl_id = pr.id
	elseif custom_url ~= "" then
		local oku, uerr = validate_remote_url(custom_url)
		if not oku then return err_resp(uerr) end
		url = custom_url
		dl_id = "custom"
	else
		return err_resp("preset_id or custom_url required")
	end

	local exist_kb = 0
	if preset_filename ~= "" then
		local est = file_stat(CFG.MANAGED_DIR .. "/" .. preset_filename)
		if est then exist_kb = math.floor((tonumber(est.size) or 0) / 1024) end
	end
	local free_kb = get_overlay_free_kb()
	if free_kb + exist_kb < need_kb then
		return err_resp(string.format("insufficient space on /overlay (%d KB free, need >= %d KB)", free_kb, need_kb))
	end

	mkdirr(CFG.MANAGED_DIR)
	local now = now_ts()
	save_json(CFG.DL_STATUS_FILE, {
		state = "downloading",
		id = dl_id,
		url = url,
		family = expected_family,
		ts = now,
		error = "",
	})

	local pid = (nixio and nixio.getpid) and nixio.getpid() or 0
	local tmp = "/tmp/zora-geoip-dl-" .. tostring(pid) .. "-" .. tostring(now) .. ".xdb"
	local finalize_code = string.format(
		'package.path="/usr/lib/lua/?.lua;"..package.path; local g=require("zora.geoip"); g.setup({CFG_FILE=%q,MANAGED_DIR=%q,DL_STATUS_FILE=%q}); g._finalize_download(%q,%q,%q,%q)',
		CFG.CFG_FILE, CFG.MANAGED_DIR, CFG.DL_STATUS_FILE, tmp, expected_family, preset_filename, dl_id
	)
	local fail_code = string.format(
		'package.path="/usr/lib/lua/?.lua;"..package.path; local g=require("zora.geoip"); g.setup({CFG_FILE=%q,MANAGED_DIR=%q,DL_STATUS_FILE=%q}); g._fail_download(%q,%q,%q)',
		CFG.CFG_FILE, CFG.MANAGED_DIR, CFG.DL_STATUS_FILE, dl_id, expected_family, "download failed"
	)
	local cmd = "(if curl -fsSL --proto =http,https --proto-redir =http,https --connect-timeout 15 --max-time 300 -o "
		.. shq(tmp) .. " " .. shq(url)
		.. "; then lua -e " .. shq(finalize_code) .. " </dev/null"
		.. "; else rm -f " .. shq(tmp) .. "; lua -e " .. shq(fail_code) .. " </dev/null; fi) >/dev/null 2>&1 &"

	if type(CFG.spawn_fn) == "function" then
		CFG.spawn_fn(cmd, { tmp = tmp, url = url, family = expected_family, filename = preset_filename, id = dl_id })
	else
		os.execute(cmd)
	end

	return ok_resp({ started = true, id = dl_id, family = expected_family, url = url })
end

function M.delete(target)
	target = trim(target or "")
	if target == "" then return err_resp("target required") end

	local targets = {}
	if target == "ip2region_v4" then
		targets[1] = CFG.MANAGED_DIR .. "/ip2region_v4.xdb"
	elseif target == "ip2region_v6" then
		targets[1] = CFG.MANAGED_DIR .. "/ip2region_v6.xdb"
	elseif target == "custom_v4" then
		targets[1] = CFG.MANAGED_DIR .. "/custom_v4.xdb"
	elseif target == "custom_v6" then
		targets[1] = CFG.MANAGED_DIR .. "/custom_v6.xdb"
	elseif target == "v4" then
		targets[1] = CFG.MANAGED_DIR .. "/ip2region_v4.xdb"
		targets[2] = CFG.MANAGED_DIR .. "/custom_v4.xdb"
	elseif target == "v6" then
		targets[1] = CFG.MANAGED_DIR .. "/ip2region_v6.xdb"
		targets[2] = CFG.MANAGED_DIR .. "/custom_v6.xdb"
	else
		-- Allow bare managed filename or full path strictly inside MANAGED_DIR
		if target:find("..", 1, true) then
			return err_resp("refused: path traversal not allowed")
		end
		local fname = nil
		local mpref = CFG.MANAGED_DIR .. "/"
		if target:sub(1, #mpref) == mpref then
			fname = target:sub(#mpref + 1)
		elseif not target:find("/", 1, true) then
			fname = target
		else
			return err_resp("refused: only files inside " .. CFG.MANAGED_DIR .. " can be deleted")
		end
		if not fname or fname:find("/", 1, true) or not fname:match("^[A-Za-z0-9][A-Za-z0-9._-]*%.xdb$") then
			return err_resp("refused: invalid managed xdb filename")
		end
		targets[1] = CFG.MANAGED_DIR .. "/" .. fname
	end

	local deleted, deleted_set = {}, {}
	for _, p in ipairs(targets) do
		if file_stat(p) then
			local ok_rm = os.remove(p)
			if not ok_rm and fs and fs.unlink then ok_rm = fs.unlink(p) end
			if ok_rm then
				deleted[#deleted + 1] = p
				deleted_set[p] = true
			end
		end
	end
	if #deleted == 0 then
		return err_resp("file not found")
	end

	-- Clear config pointers if they referenced a deleted managed file
	local cur = load_cfg()
	local cfg_changed = false
	if deleted_set[cur.v4_path] then cur.v4_path = ""; cfg_changed = true end
	if deleted_set[cur.v6_path] then cur.v6_path = ""; cfg_changed = true end
	if cfg_changed then save_json(CFG.CFG_FILE, cur) end

	M.close_all()
	return ok_resp({ deleted = deleted })
end

return M
