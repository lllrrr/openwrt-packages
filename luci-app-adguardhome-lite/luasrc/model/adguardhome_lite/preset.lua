-- 预置规则清单：下载源、内存档位与订阅更新日志。
-- 与具体 HTTP 动作无关，rules.lua 只负责把用户操作翻译成 AdGuard Home 接口调用。

local M = {}

-- 规则仓库路径（不含 CDN 前缀），所有下载源最终都指向同一份内容
local REPO_PATH = "Ozero-top/AdguardHome-Rrules"

-- 同一源的多个域名内容完全一致，只是 CDN 入口不同。部分运营商会对特定域名做
-- SNI 级阻断（实测移动线路会 reset cdn.jsdelivr.net，而同一 IP 换成
-- fastly.jsdelivr.net 即可正常下载），因此每个源都保留一组备用域名。
local MIRRORS = {
    jsdelivr = {
        "https://cdn.jsdelivr.net/gh/" .. REPO_PATH .. "@dist/",
        "https://fastly.jsdelivr.net/gh/" .. REPO_PATH .. "@dist/",
        "https://gcore.jsdelivr.net/gh/" .. REPO_PATH .. "@dist/",
        "https://testingcf.jsdelivr.net/gh/" .. REPO_PATH .. "@dist/"
    },
    github = {
        "https://raw.githubusercontent.com/" .. REPO_PATH .. "/dist/"
    }
}

-- GitHub 反代：raw.githubusercontent.com 的 IPv4 在国内多数线路会被 reset。
-- gh-proxy.org 在部分线路会被劫持到路由器自身（返回 OpenWrt 证书），
-- ghfast.top 已停止解析，因此默认首选 ghproxy.net。
local GH_PROXIES = { "ghproxy.net", "gh-proxy.org" }

-- 探测用的小文件与结果缓存：只用 64KB 探测，兼顾延迟与吞吐，结果复用 24 小时
local PROBE_FILE = "512/tracking.txt"
local PROBE_TTL = 86400

local SOURCE_ORDER = { "jsdelivr", "github" }
local SOURCE_DEFAULT = "auto"

-- 参数校验用的源键名；auto 没有固定前缀，运行时由探测结果决定
local SOURCES = {
    auto = "",
    jsdelivr = MIRRORS.jsdelivr[1],
    github = MIRRORS.github[1]
}

local TIERS = {
    ["512"] = { "security", "chinese", "tracking", "ads" },
    ["1024"] = { "security", "chinese", "tracking", "ads", "annoyances" },
    ["2048"] = { "security", "chinese", "tracking", "ads", "annoyances", "intl" }
}
local NAMES = {
    security = "AGH 安全防护",
    chinese = "AGH 中文广告",
    ads = "AGH 全站广告",
    tracking = "AGH 跟踪统计",
    annoyances = "AGH 网页干扰",
    intl = "AGH 外语分区"
}

-- 低于该内存时预置列表会明显挤占可用内存，首次生成只写 security + tracking 两个精简列表
local MEM_LOW_KB = 393216

M.SOURCES = SOURCES
M.MIRRORS = MIRRORS
M.SOURCE_DEFAULT = SOURCE_DEFAULT
M.SOURCE_ORDER = SOURCE_ORDER
M.TIERS = TIERS
M.NAMES = NAMES
M.MEM_LOW_KB = MEM_LOW_KB
M.PROBE_TTL = PROBE_TTL

-- 规则模式：preset=使用预置档位（默认）；custom=已切换到自定义规则，
-- 预置档位与下载源停用，过滤列表由用户自行维护。
function M.mode(cfg)
    local m = tostring(cfg("rules_mode", "preset") or "")
    if m ~= "custom" then
        m = "preset"
    end
    return m
end

function M.source(cfg)
    local s = tostring(cfg("preset_source", SOURCE_DEFAULT) or "")
    if SOURCES[s] == nil then
        s = SOURCE_DEFAULT
    end
    return s
end

-- 识别预置规则地址（含反代前缀与各 CDN 镜像），返回 512/ads.txt 这样的相对路径。
-- 按仓库路径定位而不是逐个比对源前缀，新增镜像或反代时不必同步修改这里。
function M.path(url)
    local i = url:find(REPO_PATH, 1, true)
    if not i then
        return nil
    end
    local p = url:sub(i + #REPO_PATH):match("dist/(.+)$")
    if not p or p == "" or p:find("..", 1, true) then
        return nil
    end
    return p
end

-- 读取面板配置的 GitHub 反代主机名，none / 空值表示不启用
local function proxy_host(cfg)
    local p = tostring(cfg("github_proxy", "ghproxy.net") or "")
    p = p:gsub("^%s+", ""):gsub("%s+$", ""):gsub("^https?://", ""):gsub("/+$", "")
    if p == "" or p == "none" then
        return nil
    end
    return p
end

-- 某个源的候选 base 列表：该源的镜像优先，其它源随后兜底。
-- src 为 auto 时按静态顺序展开全部源，实际顺序由 probe 决定。
function M.bases(cfg, src)
    local list, seen = {}, {}
    local function push(base)
        if base and base ~= "" and not seen[base] then
            seen[base] = true
            list[#list + 1] = base
        end
    end

    local function add_group(key)
        for _, base in ipairs(MIRRORS[key] or {}) do
            push(base)
        end
        if key == "github" then
            local host = proxy_host(cfg)
            if host then
                push("https://" .. host .. "/" .. MIRRORS.github[1])
            end
            for _, h in ipairs(GH_PROXIES) do
                if h ~= host then
                    push("https://" .. h .. "/" .. MIRRORS.github[1])
                end
            end
        end
    end

    local primary = (src ~= "auto") and src or nil
    if primary then
        add_group(primary)
    end
    for _, key in ipairs(SOURCE_ORDER) do
        if key ~= primary then
            add_group(key)
        end
    end
    return list
end

local function cache_path(RUN)
    return RUN .. "_source_probe"
end

-- 读取缓存的探测结果（按耗时排序的可用 base），超期或缺失时返回 nil
function M.cached(fs, RUN)
    local file = cache_path(RUN)
    local mtime = fs.stat(file, "mtime")
    if not mtime or (os.time() - mtime) > PROBE_TTL then
        return nil
    end
    local raw = fs.readfile(file)
    if not raw or raw == "" then
        return nil
    end
    local list = {}
    for line in raw:gmatch("[^\n]+") do
        local base = line:match("^(%S+)$")
        if base then
            list[#list + 1] = base
        end
    end
    if #list == 0 then
        return nil
    end
    return list
end

function M.clear_cache(fs, RUN)
    fs.remove(cache_path(RUN))
end

-- 并发探测一组 base，返回按耗时排序的可用项。
-- extra 是 curl 的附加参数，用来控制地址族。
-- 除了状态码还要看首字节：被运营商劫持的反代会返回路由器登录页（HTML），
-- 状态码同样是 200，只有规则文件才会以域名或 # 开头。
local function run_probe(sys, bases, extra)
    local jobs = {}
    for i, base in ipairs(bases) do
        jobs[#jobs + 1] = string.format(
            "{ f=/tmp/.agh_probe.%d; c=$(curl %s -sS -o $f -r 0-255 -m 8 --connect-timeout 5 " ..
            "-w '%%{http_code} %%{time_total}' %q 2>/dev/null); " ..
            "h=$(head -c 1 $f 2>/dev/null); rm -f $f; echo \"%d $c $h\"; } &",
            i, extra, base .. PROBE_FILE, i)
    end
    local out = sys.exec(table.concat(jobs, "\n") .. "\nwait") or ""

    local scored = {}
    for line in out:gmatch("[^\n]+") do
        local idx, code, sec, head = line:match("^(%d+)%s+(%d+)%s+([%d%.]+)%s*(%S*)")
        -- 支持 Range 的 CDN 返回 206，不支持时退回 200，两者都算可用
        if idx and (code == "200" or code == "206") and head ~= "<" then
            scored[#scored + 1] = { base = bases[tonumber(idx)], sec = tonumber(sec) or 99 }
        end
    end
    table.sort(scored, function(a, b) return a.sec < b.sec end)

    local ordered = {}
    for _, item in ipairs(scored) do
        if item.base then
            ordered[#ordered + 1] = item.base
        end
    end
    return ordered
end

-- 探测各源可用性并按耗时排序，结果缓存 24 小时。
-- 优先只测 IPv4：AdGuard Home 是 Go 程序，双栈握手时 IPv4 往往先连上，
-- 一旦该连接被运营商 RST 它不会回退 IPv6，所以「curl 默认双栈能下」
-- 并不代表 AGH 能下（实测 raw.githubusercontent.com 就是这种情况）。
-- 全部 IPv4 都不通时才退回双栈，兼容纯 IPv6 网络。
-- 全部失败时返回空表，调用方回落到静态顺序，交给 AGH 自己重试。
function M.probe(sys, fs, RUN, cfg)
    local cached = M.cached(fs, RUN)
    if cached then
        return cached
    end

    local bases = M.bases(cfg, "auto")
    if #bases == 0 then
        return {}
    end

    local ordered = run_probe(sys, bases, "-4")
    if #ordered == 0 then
        ordered = run_probe(sys, bases, "")
    end
    if #ordered > 0 then
        fs.writefile(cache_path(RUN), table.concat(ordered, "\n") .. "\n")
    end
    return ordered
end

-- 按优先级排列的完整地址：可用的排在前面，不可用的放最后兜底，
-- 保证任一地址恢复后仍有机会下载成功。
-- 自动选源时完全按探测耗时排；手动指定源时该源的镜像优先，再轮到其它源。
function M.source_urls(sys, fs, RUN, cfg, path)
    local usable = M.probe(sys, fs, RUN, cfg)
    local group = M.bases(cfg, M.source(cfg))
    local ok, urls, seen = {}, {}, {}
    for _, base in ipairs(usable) do
        ok[base] = true
    end
    local function push(base)
        if base and not seen[base] then
            seen[base] = true
            urls[#urls + 1] = base .. path
        end
    end

    if M.source(cfg) ~= "auto" then
        for _, base in ipairs(group) do
            if ok[base] then
                push(base)
            end
        end
    end
    for _, base in ipairs(usable) do
        push(base)
    end
    for _, base in ipairs(group) do
        push(base)
    end
    return urls
end

-- 切换下载源时需要确定的 base 来改写已有列表地址：
-- auto 取探测最快的一个，其余源取该源里第一个可用的镜像。
function M.resolve_base(sys, fs, RUN, cfg, src)
    local usable = M.probe(sys, fs, RUN, cfg)
    if src == "auto" then
        return usable[1] or M.bases(cfg, "auto")[1]
    end
    local group = M.bases(cfg, src)
    local ok = {}
    for _, base in ipairs(usable) do
        ok[base] = true
    end
    for _, base in ipairs(group) do
        if ok[base] then
            return base
        end
    end
    return group[1]
end

-- 面板展示用的当前源地址：只读缓存，不做探测，避免打开页面时卡在测速上
function M.active_base(fs, RUN, cfg)
    local group = M.bases(cfg, M.source(cfg))
    local cached = M.cached(fs, RUN)
    if cached then
        local in_group = {}
        for _, base in ipairs(group) do
            in_group[base] = true
        end
        for _, base in ipairs(cached) do
            if M.source(cfg) == "auto" or in_group[base] then
                return base
            end
        end
    end
    return group[1]
end

-- 更新失败后的自愈地址：先清掉旧探测结果重新测速，优先保留用户选定的源，
-- 该源全部不可用时退到任意可用地址，保证更新能继续。
function M.heal_base(sys, fs, RUN, cfg)
    M.clear_cache(fs, RUN)
    local usable = M.probe(sys, fs, RUN, cfg)
    if #usable == 0 then
        return nil
    end
    if M.source(cfg) ~= "auto" then
        local group = {}
        for _, base in ipairs(M.bases(cfg, M.source(cfg))) do
            group[base] = true
        end
        for _, base in ipairs(usable) do
            if group[base] then
                return base
            end
        end
    end
    return usable[1]
end

-- 设备物理内存与建议档位：阈值与 bootstrap.sh 的 detect_mem_tier 保持一致，
-- 面板用它提示「当前订阅档位与内存不匹配」。
function M.mem_total_kb(fs)
    local raw = fs.readfile("/proc/meminfo") or ""
    return tonumber(raw:match("MemTotal:%s*(%d+)"))
end

function M.mem_tier(kb)
    if not kb then
        return nil
    end
    if kb <= 614400 then
        return "512"
    elseif kb <= 1572864 then
        return "1024"
    end
    return "2048"
end

-- 内存偏小：预置列表会明显挤占可用内存，首次生成只写精简档，面板给出提示
function M.mem_low(kb)
    return kb ~= nil and kb < MEM_LOW_KB
end

-- 订阅更新日志：切换下载源与手动更新共用，只保留最近 100 条
function M.append_log(fs, RUN, line)
    local logfile = RUN .. "_filter.log"
    local hist = fs.readfile(logfile) or ""
    local kept = {}
    for item in (hist .. "\n"):gmatch("([^\n]*)\n") do
        if item ~= "" then
            kept[#kept + 1] = item
        end
    end
    if #kept >= 100 then
        local trimmed = {}
        for i = #kept - 99, #kept do
            trimmed[#trimmed + 1] = kept[i]
        end
        kept = trimmed
    end
    fs.writefile(logfile, table.concat(kept, "\n") .. "\n" .. line)
end

return M
