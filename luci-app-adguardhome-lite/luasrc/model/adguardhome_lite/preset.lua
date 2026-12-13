-- 预置规则清单：下载源、内存档位与订阅更新日志。
-- 与具体 HTTP 动作无关，rules.lua 只负责把用户操作翻译成 AdGuard Home 接口调用。

local M = {}

-- 预置规则来自自建规则仓库，按设备内存分三档，每档由若干已去重的分类文件组成
-- 两个下载源目录结构一致，可随时切换，默认 jsDelivr
local SOURCES = {
    jsdelivr = "https://cdn.jsdelivr.net/gh/Ozero-top/AdguardHome-Rrules@dist/",
    github = "https://raw.githubusercontent.com/Ozero-top/AdguardHome-Rrules/dist/"
}
local SOURCE_DEFAULT = "jsdelivr"
-- 首选源失败时的尝试顺序（不含首选源本身）
local SOURCE_ORDER = { "github", "jsdelivr" }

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
M.SOURCE_DEFAULT = SOURCE_DEFAULT
M.SOURCE_ORDER = SOURCE_ORDER
M.TIERS = TIERS
M.NAMES = NAMES
M.MEM_LOW_KB = MEM_LOW_KB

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
    if not SOURCES[s] then
        s = SOURCE_DEFAULT
    end
    return s
end

-- 识别预置规则地址（含反代前缀），返回 allowlist.txt 或 512/ads.txt 这样的相对路径
function M.path(url)
    for _, base in pairs(SOURCES) do
        local i = url:find(base, 1, true)
        if i then
            return url:sub(i + #base)
        end
    end
    return nil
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
