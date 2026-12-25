-- AdGuard Home 管理中心 - rules 动作
-- 依赖由控制器通过 ctx 注入，保持原有行为不变。

local M = {}

local parental_service = require "luci.model.adguardhome_lite.parental"

local preset = require "luci.model.adguardhome_lite.preset"

-- 预置规则清单（下载源、内存档位、订阅更新日志）集中在 preset.lua，
-- 这里只保留动作分发与 AdGuard Home 接口调用。
local PRESET_SOURCES = preset.SOURCES
local PRESET_TIERS = preset.TIERS
local PRESET_NAMES = preset.NAMES
local preset_source = preset.source
local preset_path = preset.path
local preset_source_urls = preset.source_urls
local preset_resolve_base = preset.resolve_base
local preset_active_base = preset.active_base
local preset_heal_base = preset.heal_base
local preset_clear_cache = preset.clear_cache
local rules_mode = preset.mode
local mem_total_kb = preset.mem_total_kb
local mem_tier = preset.mem_tier
local mem_low = preset.mem_low
local append_filter_log = preset.append_log

-- tonumber 的返回类型是 number?，LuaLS 不允许直接参与算术，
-- 统一在这里收窄成 integer，调用点不必再写 or 0
local function to_int(value)
    return math.floor(tonumber(value) or 0)
end

-- AGH 的 last_updated 是 RFC3339（多为 UTC），设备时区与浏览器可能不同，
-- 统一换算成设备本地 epoch，再由设备当前时间算差值，前端不参与时区计算
local function local_offset()
    -- os.date 的返回类型是 string|osdate（传 "*t" 时为 table），先窄化再 match
    local raw = os.date("%z")
    if type(raw) ~= "string" then return 0 end
    local sign, hh, mm = raw:match("^([+-])(%d%d)(%d%d)$")
    if not sign then return 0 end
    local sec = to_int(hh) * 3600 + to_int(mm) * 60
    if sign == "-" then return -sec end
    return sec
end

local function iso_epoch(value, off)
    local s = tostring(value or "")
    if s == "" then return nil end
    -- 去掉纳秒小数，避免 "12.123456789Z" 把时区后缀一起吞掉
    s = (s:gsub("%.%d+", ""))
    local y, mo, d, h, mi, se, rest =
        s:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)[T ](%d%d):(%d%d):(%d%d)(.*)$")
    if not y then return nil end
    -- os.time 的 osdate 字段类型是 string|integer，这里用 to_int 收窄
    local epoch = os.time({
        year = to_int(y), month = to_int(mo), day = to_int(d),
        hour = to_int(h), min = to_int(mi), sec = to_int(se)
    })
    if not epoch then return nil end
    if rest == "Z" then
        return epoch + off
    end
    local sign, th, tm = rest:match("^([+-])(%d%d):(%d%d)$")
    if sign then
        local tz = to_int(th) * 3600 + to_int(tm) * 60
        if sign == "-" then tz = -tz end
        return epoch - tz + off
    end
    -- 无时区后缀：AGH 写的就是设备本地时间，os.time 已按本地解释
    return epoch
end

-- 把已有的预置列表统一改到 base 前缀下（切换下载源与更新失败自愈共用）。
-- 返回迁移成功的数量与失败列表。
local function repoint_presets(agh_api, jsonc, base, st)
    local migrated, failed = 0, {}
    local function repoint(list, whitelist)
        for _, f in ipairs(list or {}) do
            local p = f.url and preset_path(f.url)
            if p and (base .. p) ~= f.url then
                -- set_url 会让 AdGuard Home 立刻重新下载该列表，大文件远超默认 8 秒
                if agh_api("/control/filtering/set_url", "POST", jsonc.stringify({
                    url = f.url,
                    whitelist = whitelist,
                    data = {
                        name = f.name or p,
                        url = base .. p,
                        enabled = f.enabled ~= false,
                        whitelist = whitelist
                    }
                }), 120) == "200" then
                    migrated = migrated + 1
                else
                    failed[#failed + 1] = p
                end
            end
        end
    end
    repoint(st.filters, false)
    repoint(st.whitelist_filters, true)
    return migrated, failed
end

function M.filters_get(ctx)
    local http, cfg, yaml_safe_search_enabled, yaml_section_scalar = ctx.http, ctx.cfg, ctx.yaml_safe_search_enabled, ctx.yaml_section_scalar
    local agh_api = ctx.agh_api
    local mem_kb = mem_total_kb(ctx.fs)
    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")

    local code, resp = agh_api("/control/filtering/status", "GET")
    if code ~= "200" then
        http.write_json({ ok = false, error = "读取过滤规则失败，请确认 AdGuard Home 正在运行。" })
        return
    end

    local okc, jsonc = pcall(require, "luci.jsonc")
    local data = okc and jsonc.parse(resp) or nil
    if not data then
        http.write_json({ ok = false, error = "解析过滤规则失败。" })
        return
    end

    -- AGH 的 /control/status 不返回这三个开关的状态，直接读 YAML 才准确。
    local fconfig = cfg("config", "/etc/AdGuardHome.yaml")
    local safesearch = yaml_safe_search_enabled(fconfig)
    local parental = (yaml_section_scalar(fconfig, "filtering", "parental_enabled") or "") == "true"
    local safebrowsing = (yaml_section_scalar(fconfig, "filtering", "safebrowsing_enabled") or "") == "true"

    -- AdGuard Home 把黑名单和白名单分成两个数组，这里合并返回并标记来源，
    -- 否则白名单订阅在插件里既看不到也删不掉。
    local filters = {}
    for _, f in ipairs(data.filters or {}) do
        if type(f) == "table" then
            f.whitelist = false
            filters[#filters + 1] = f
        end
    end
    for _, f in ipairs(data.whitelist_filters or {}) do
        if type(f) == "table" then
            f.whitelist = true
            filters[#filters + 1] = f
        end
    end

    -- 更新时长按设备时区算好，前端只负责展示，避免浏览器时区/时钟干扰
    local now, off = os.time(), local_offset()
    for _, f in ipairs(filters) do
        local ts = iso_epoch(f.last_updated, off)
        if ts then
            f.updated_ago = now - ts
        end
    end

    http.write_json({
        ok = true,
        -- AGH 返回的字段名是 enabled，不是 filtering_enabled
        filtering_enabled = (data.enabled == true) or (data.filtering_enabled == true),
        filters = filters,
        user_rules = data.user_rules or {},
        -- 订阅自动更新间隔（小时），面板上可改
        interval = tonumber(data.interval) or 24,
        -- 设备内存与建议档位：面板用来提示当前档位是否与内存匹配
        mem_total_mb = mem_kb and math.floor(mem_kb / 1024) or nil,
        mem_tier = mem_tier(mem_kb),
        -- 内存偏小时首次只写入精简档，面板据此提示用户
        mem_low = mem_low(mem_kb),
        preset_source = preset_source(cfg),
        -- 自动选源时实际命中的地址，面板用它显示「当前走哪个源」
        preset_source_active = preset_active_base(ctx.fs, ctx.RUN, cfg),
        rules_mode = rules_mode(cfg),
        safesearch = safesearch,
        parental = parental,
        safebrowsing = safebrowsing
    })
end

function M.filters_save(ctx)
    local fs, http, sys, uci = ctx.fs, ctx.http, ctx.sys, ctx.uci
    local CONF, RUN, cfg, require_post = ctx.CONF, ctx.RUN, ctx.cfg, ctx.require_post
    local json_error, agh_api = ctx.json_error, ctx.agh_api
    if not require_post() then
        return
    end

    local act = http.formvalue("action") or ""
    local okc, jsonc = pcall(require, "luci.jsonc")
    if not okc then
        json_error("缺少 luci-lib-jsonc，无法操作过滤规则。", nil, "rules_not_supported")
        return
    end

    local req_path, body
    if act == "add" then
        local url = (http.formvalue("url") or ""):gsub("^%s+", ""):gsub("%s+$", "")
        local name = (http.formvalue("name") or ""):gsub("^%s+", ""):gsub("%s+$", "")
        local whitelist = http.formvalue("whitelist") == "1"
        if url == "" then
            json_error("请填写订阅地址。", nil, "invalid_rule_source")
            return
        end
        -- AdGuard Home 只接受 http(s) 订阅地址，file:// 会在它那边报错
        if not url:match("^https?://%S+$") then
            json_error("订阅地址需以 http:// 或 https:// 开头。", nil, "invalid_rule_source")
            return
        end
        if name == "" then
            name = url
        end
        req_path = "/control/filtering/add_url"
        body = jsonc.stringify({ name = name, url = url, whitelist = whitelist })
    elseif act == "toggle" then
        local url = http.formvalue("url") or ""
        local name = http.formvalue("name") or url
        local enabled = http.formvalue("enabled") == "1"
        local whitelist = http.formvalue("whitelist") == "1"
        if url == "" then
            json_error("缺少规则地址。", nil, "invalid_rule_source")
            return
        end
        req_path = "/control/filtering/set_url"
        body = jsonc.stringify({
            url = url,
            whitelist = whitelist,
            data = { name = name, url = url, enabled = enabled, whitelist = whitelist }
        })
    elseif act == "remove" then
        local url = http.formvalue("url") or ""
        local whitelist = http.formvalue("whitelist") == "1"
        if url == "" then
            json_error("缺少规则地址。", nil, "invalid_rule_source")
            return
        end
        req_path = "/control/filtering/remove_url"
        body = jsonc.stringify({ url = url, whitelist = whitelist })
    elseif act == "rules" then
        local raw = http.formvalue("rules") or ""
        local rules = {}
        for line in (raw .. "\n"):gmatch("([^\n]*)\n") do
            line = line:gsub("^%s+", ""):gsub("%s+$", "")
            if line ~= "" then
                rules[#rules + 1] = line
            end
        end
        req_path = "/control/filtering/set_rules"
        body = jsonc.stringify({ rules = rules })
    elseif act == "preset_source" then
        -- 切换预置规则下载源：保存选择，并把已有的内置列表改到新源
        local src = http.formvalue("source") or ""
        if rules_mode(cfg) == "custom" then
            json_error("当前为自定义规则模式，请先切回预置档位再切换下载源。", nil, "rule_action_failed")
            return
        end
        if not PRESET_SOURCES[src] then
            json_error("不支持的下载源。", nil, "invalid_rule_source")
            return
        end

        -- 换源时重新探测，让「自动」立刻按当前网络选到可用地址，同时清掉旧缓存
        preset_clear_cache(fs, RUN)
        local base = preset_resolve_base(sys, fs, RUN, cfg, src)
        if not base then
            json_error("没有可用的下载源，请检查网络后重试。", nil, "rule_fetch_failed")
            return
        end
        uci:set(CONF, "main", "preset_source", src)
        uci:commit(CONF)

        local _, sresp = agh_api("/control/filtering/status", "GET")
        local st = jsonc.parse(sresp)
        if not st or type(st) ~= "table" then
            json_error("读取规则列表失败，请确认 AdGuard Home 正在运行。", nil, "rule_fetch_failed")
            return
        end

        local migrated, failed = repoint_presets(agh_api, jsonc, base, st)

        -- 切换源会立即重新下载列表，记入订阅更新日志
        local labels = { auto = "自动选择", jsdelivr = "jsDelivr", github = "GitHub 直连" }
        local label = labels[src] or src
        if src == "auto" then
            label = string.format("%s（%s）", label, base:gsub("^https?://", ""))
        end
        append_filter_log(fs, RUN, string.format("%s 切换下载源为 %s：迁移 %d 个列表%s",
            os.date("%Y-%m-%d %H:%M:%S"), label, migrated,
            #failed > 0 and ("，失败 " .. #failed .. " 个") or ""))

        http.write_json({ ok = true, source = src, migrated = migrated, failed = failed })
        return
    elseif act == "custom_mode" or act == "preset_mode" then
        -- 切换规则模式：custom 会删除全部预置档位列表（自建订阅保留），
        -- preset 只写回标记，不自动补列表，由用户按档位按钮决定订阅哪些。
        local target = act == "custom_mode" and "custom" or "preset"
        local removed, failed = 0, 0

        if target == "custom" then
            local _, sresp = agh_api("/control/filtering/status", "GET")
            local st = jsonc.parse(sresp)
            if not st or type(st) ~= "table" then
                json_error("读取规则列表失败，请确认 AdGuard Home 正在运行。", nil, "rule_fetch_failed")
                return
            end
            local function drop(list, whitelist)
                for _, f in ipairs(list or {}) do
                    if f.url and preset_path(f.url) then
                        if agh_api("/control/filtering/remove_url", "POST", jsonc.stringify({
                            url = f.url,
                            whitelist = whitelist
                        })) == "200" then
                            removed = removed + 1
                        else
                            failed = failed + 1
                        end
                    end
                end
            end
            drop(st.filters, false)
            drop(st.whitelist_filters, true)
            if failed > 0 then
                json_error(string.format("有 %d 个预置列表删除失败，请稍后重试。", failed), nil, "rule_action_failed")
                return
            end
        end

        uci:set(CONF, "main", "rules_mode", target)
        uci:commit(CONF)
        append_filter_log(fs, RUN, string.format("%s %s：移除 %d 个预置列表",
            os.date("%Y-%m-%d %H:%M:%S"),
            target == "custom" and "切换为自定义规则" or "切回预置档位", removed))

        http.header("Cache-Control", "no-store")
        http.prepare_content("application/json")
        http.write_json({ ok = true, rules_mode = target, removed = removed })
        return
    elseif act == "trim" then
        -- 切换预置规则档位：写入目标档位的内置列表，移除其它档位的
        local tier = http.formvalue("tier") or "512"
        if rules_mode(cfg) == "custom" then
            json_error("当前为自定义规则模式，请先切回预置档位。", nil, "rule_action_failed")
            return
        end
        if not PRESET_TIERS[tier] then
            json_error("不支持的档位。", nil, "rule_action_failed")
            return
        end

        local _, sresp = agh_api("/control/filtering/status", "GET")
        local st = jsonc.parse(sresp)
        -- AGH 在没有黑名单订阅时返回 "filters": null，不能当成接口失败
        if not st or type(st) ~= "table" then
            json_error("读取规则列表失败，请确认 AdGuard Home 正在运行。", nil, "rule_fetch_failed")
            return
        end

        local existing, existing_white, preset_existing = {}, {}, {}
        for _, f in ipairs(st.filters or {}) do
            if f.url then
                existing[f.url] = f
                local path = preset_path(f.url)
                if path and not preset_existing[path] then
                    preset_existing[path] = f.url
                end
            end
        end
        for _, f in ipairs(st.whitelist_filters or {}) do
            if f.url then
                existing_white[f.url] = f
            end
        end

        -- 优先用当前选定的下载源，失败后按顺序换其它源；
        -- 候选地址由 preset.source_urls 给出（含同源备用镜像与反代）
        local function add_preset(name, path, whitelist)
            for _, url in ipairs(preset_source_urls(sys, fs, RUN, cfg, path)) do
                if agh_api("/control/filtering/add_url", "POST", jsonc.stringify({
                    name = name,
                    url = url,
                    whitelist = whitelist
                })) == "200" then
                    return true, url
                end
            end
            return false
        end

        local want, changed, failed = {}, 0, {}
        for _, cat in ipairs(PRESET_TIERS[tier]) do
            want[tier .. "/" .. cat .. ".txt"] = PRESET_NAMES[cat]
        end

        -- 先移除其它档位以及已下线分类的内置列表，避免重复或残留；
        -- 不能遍历分类表，否则从分类表里删掉的旧分类（如 social）会残留。
        for url in pairs(existing) do
            local path = preset_path(url)
            -- 同一列表同时存在直连与反代地址时，只保留一个
            local duplicated = path and want[path] and preset_existing[path] ~= url
            if path then
                local tier_of = path:match("^(%d+)/")
                if (tier_of and PRESET_TIERS[tier_of] and not want[path]) or duplicated then
                    if agh_api("/control/filtering/remove_url", "POST", jsonc.stringify({
                        url = url,
                        whitelist = false
                    })) == "200" then
                        changed = changed + 1
                    end
                end
            end
        end

        local kept = 0
        for path, name in pairs(want) do
            local url = preset_existing[path]
            if not url then
                if add_preset(name, path, false) then
                    changed = changed + 1
                else
                    failed[#failed + 1] = path
                end
            else
                local f = existing[url]
                if f and not f.enabled then
                    if agh_api("/control/filtering/set_url", "POST", jsonc.stringify({
                        url = url,
                        whitelist = false,
                        data = { name = name, url = url, enabled = true, whitelist = false }
                    })) == "200" then
                        changed = changed + 1
                    end
                end
                kept = kept + 1
            end
        end

        -- 白名单与档位无关，缺失时补上；AGH 新增订阅默认启用，这里按旧版惯例保持关闭
        local has_allow = false
        for url in pairs(existing_white) do
            if preset_path(url) == "allowlist.txt" then
                has_allow = true
            end
        end
        if not has_allow then
            local added, added_url = add_preset("AGH 白名单", "allowlist.txt", true)
            if added then
                agh_api("/control/filtering/set_url", "POST", jsonc.stringify({
                    url = added_url,
                    whitelist = true,
                    data = { name = "AGH 白名单", url = added_url, enabled = false, whitelist = true }
                }))
                changed = changed + 1
            end
        end

        -- 个别分类下载失败（上游尚未发布该档位文件、临时 404 等）不影响其它列表，
        -- 记入订阅更新日志后照常返回成功，避免整次切换档位失败。
        if #failed > 0 then
            table.sort(failed)
            append_filter_log(fs, RUN, string.format("%s 切换 %s 档：跳过 %d 个不可用列表（%s）",
                os.date("%Y-%m-%d %H:%M:%S"), tier, #failed, table.concat(failed, "、")))
        end

        http.header("Cache-Control", "no-store")
        http.prepare_content("application/json")
        http.write_json({ ok = true, tier = tier, changed = changed, kept = kept, skipped = failed })
        return
    elseif act == "refresh" then
        -- 手动更新：让 AdGuard Home 立即重新下载已启用的订阅列表（黑名单、白名单各刷一次）
        local function do_refresh()
            for _, whitelist in ipairs({ false, true }) do
                -- 刷新会真实下载上游列表，默认 8 秒不够，单独放宽超时
                local code, resp = agh_api("/control/filtering/refresh", "POST",
                    jsonc.stringify({ whitelist = whitelist }), 120)
                if code ~= "200" then
                    return code, resp
                end
            end
            return "200"
        end

        local code, resp = do_refresh()

        -- 更新失败时说明当前地址不可用（运营商 SNI 阻断、CDN 节点故障等），
        -- 重新探测可用源并把预置列表改过去，再重试一次；自建订阅不受影响。
        if code ~= "200" then
            local base = preset_heal_base(sys, fs, RUN, cfg)
            local migrated = 0
            if base then
                local _, sresp = agh_api("/control/filtering/status", "GET")
                local st = jsonc.parse(sresp)
                if st and type(st) == "table" then
                    local m = repoint_presets(agh_api, jsonc, base, st)
                    migrated = m
                end
            end
            if migrated > 0 then
                append_filter_log(fs, RUN, string.format("%s 更新失败，自动切换到 %s 并迁移 %d 个列表",
                    os.date("%Y-%m-%d %H:%M:%S"), base:gsub("^https?://", ""), migrated))
                code, resp = do_refresh()
            end
        end

        if code ~= "200" then
            local detail = tostring(resp or ""):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
            if #detail > 120 then
                detail = detail:sub(1, 120) .. "..."
            end
            if detail == "" then
                if code == nil or code == "" or code == "000" then
                    json_error("更新超时，请稍后重试。", nil, "rule_action_failed")
                else
                    json_error("更新失败（HTTP " .. tostring(code) .. "），请稍后重试。", nil,
                        "rule_action_failed")
                end
            else
                json_error("更新失败：" .. detail, nil, "rule_action_failed")
            end
            return
        end

        -- refresh 接口的 updated 恒为 0，改用已启用的列表数作为提示数量
        local updated
        local scode, sbody = agh_api("/control/filtering/status", "GET")
        if scode == "200" then
            local okp, st = pcall(jsonc.parse, sbody or "")
            if okp and type(st) == "table" then
                local n = 0
                for _, list in ipairs({ st.filters, st.whitelist_filters }) do
                    for _, f in ipairs(list or {}) do
                        if f.enabled == true then
                            n = n + 1
                        end
                    end
                end
                updated = n
            end
        end

        append_filter_log(fs, RUN, string.format("%s 手动更新规则：刷新 %s 个列表",
            os.date("%Y-%m-%d %H:%M:%S"), updated and tostring(updated) or "全部"))

        http.header("Cache-Control", "no-store")
        http.prepare_content("application/json")
        http.write_json({ ok = true, updated = updated })
        return
    elseif act == "interval" then
        -- 调整订阅自动更新间隔（小时），必须连 enabled 一起提交，否则会把总开关关掉
        local interval = tonumber(http.formvalue("interval") or "")
        if not interval or interval < 1 or interval > 168 then
            json_error("更新间隔需在 1 ~ 168 小时之间。", nil, "rule_action_failed")
            return
        end

        local _, sresp = agh_api("/control/filtering/status", "GET")
        local st = jsonc.parse(sresp)
        if not st or type(st) ~= "table" then
            json_error("读取过滤规则失败，请确认 AdGuard Home 正在运行。", nil, "rule_fetch_failed")
            return
        end

        req_path = "/control/filtering/config"
        body = jsonc.stringify({
            enabled = st.enabled == true,
            interval = math.floor(interval)
        })
    elseif act == "feature" then
        local feature = http.formvalue("feature") or ""
        local value = http.formvalue("value") == "1"
        local allowed = { filtering = true, safesearch = true, parental = true, safebrowsing = true }
        if not allowed[feature] then
            json_error("不支持的开关。", nil, "rule_toggle_failed")
            return
        end

        -- 家长控制依赖 AdGuard 服务端在线判定，连不上时开启会直接断网，
        -- 所以开启前强制试拨一次，不通就拒绝（关闭无需探测）。
        if feature == "parental" and value then
            parental_service.invalidate(sys, RUN)
            if not parental_service.reachable(sys, fs, RUN, 0, 5) then
                json_error("无法连接 AdGuard 家长控制服务（family.adguard-dns.com），开启后会导致全屋无法上网。请先启用代理再试。",
                    nil, "parental_service_unreachable")
                return
            end
        end

        if feature == "filtering" then
            -- filtering 没有单独的 enable/disable，走 config 接口
            local _, sresp = agh_api("/control/filtering/status", "GET")
            local st = jsonc.parse(sresp)
            local interval = st and tonumber(st.interval) or 24
            req_path = "/control/filtering/config"
            body = jsonc.stringify({ enabled = value, interval = interval })
        elseif feature == "safesearch" then
            -- 安全搜索：v1.0.0 移除了 /control/safesearch/enable|disable，
            -- 改用 v0.107.53 起就存在的 /control/safesearch/settings（新旧内核都支持）。
            -- 先读完整配置再只改 enabled，保留各搜索引擎的单独设置。
            local gcode, gresp = agh_api("/control/safesearch/status", "GET")
            local sc
            if gcode == "200" then
                local okp, parsed = pcall(jsonc.parse, gresp or "")
                if okp and type(parsed) == "table" then
                    sc = parsed
                end
            end
            if sc then
                sc.enabled = value
                local pcode = agh_api("/control/safesearch/settings", "PUT", jsonc.stringify(sc))
                if pcode == "200" then
                    http.header("Cache-Control", "no-store")
                    http.prepare_content("application/json")
                    http.write_json({ ok = true })
                    return
                end
            end
            -- 更老的内核没有 settings 接口时退回旧写法
            req_path = "/control/safesearch/" .. (value and "enable" or "disable")
        else
            req_path = string.format("/control/%s/%s", feature, value and "enable" or "disable")
        end
    else
        json_error("不支持的操作。", nil, "rule_action_failed")
        return
    end

    local code, resp = agh_api(req_path, "POST", body)
    if code ~= "200" then
        local detail = tostring(resp or ""):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
        if #detail > 120 then
            detail = detail:sub(1, 120) .. "..."
        end
        if detail == "" then
            json_error("操作失败，AdGuard Home 可能未运行。", nil, "rule_action_failed")
        else
            json_error("操作失败：" .. detail, nil, "rule_action_failed")
        end
        return
    end

    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json({ ok = true })
end

local function url_quote(value)
    return (tostring(value or ""):gsub("([^%w%-%._~])", function(c)
        return string.format("%%%02X", string.byte(c))
    end))
end

-- 查询日志：支持筛选、搜索、分页，并补充命中规则和客户端主机名
function M.querylog_get(ctx)
    local fs, http = ctx.fs, ctx.http
    local agh_api = ctx.agh_api

    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")

    if ctx.cfg("logs_enabled", "1") == "0" then
        http.write_json({ ok = false, error = "日志功能已关闭。" })
        return
    end

    local limit = tonumber(http.formvalue("limit") or "50") or 50
    if limit < 1 then
        limit = 50
    elseif limit > 500 then
        limit = 500
    end

    local status = (http.formvalue("status") or ""):lower()
    if status ~= "blocked" and status ~= "allowed" then
        status = ""
    end

    local search = (http.formvalue("search") or ""):gsub("^%s+", ""):gsub("%s+$", "")
    local older = (http.formvalue("older_than") or ""):gsub("%s+", "")

    local path = "/control/querylog?limit=" .. limit
    if status == "blocked" then
        path = path .. "&response_status=blocked"
    elseif status == "allowed" then
        -- AGH 把未过滤的放行查询标记为 processed
        path = path .. "&response_status=processed"
    end
    if search ~= "" then
        path = path .. "&search=" .. url_quote(search)
    end
    if older ~= "" then
        path = path .. "&older_than=" .. url_quote(older)
    end

    local code, resp = agh_api(path, "GET")
    if code ~= "200" then
        http.write_json({ ok = false, error = "读取查询日志失败，请确认 AdGuard Home 正在运行。" })
        return
    end

    local okc, jsonc = pcall(require, "luci.jsonc")
    local data = okc and jsonc.parse(resp) or nil
    if not data or type(data.data) ~= "table" then
        http.write_json({ ok = false, error = "查询日志返回格式异常。" })
        return
    end

    -- 订阅 id -> 名称，让每条记录能看出被哪份规则拦下
    local filter_names = {}
    local fcode, fresp = agh_api("/control/filtering/status", "GET")
    if fcode == "200" then
        local fdata = okc and jsonc.parse(fresp or "") or nil
        for _, f in ipairs((fdata and fdata.filters) or {}) do
            if f.id and f.name then
                filter_names[tostring(f.id)] = f.name
            end
        end
    end

    -- DHCP 租约：把客户端 IP 补成主机名
    local lease_names = {}
    local leases = fs.readfile("/tmp/dhcp.leases") or ""
    for line in leases:gmatch("[^\n]+") do
        local ip, name = line:match("^%d+%s+%S+%s+(%d+%.%d+%.%d+%.%d+)%s+(%S+)")
        if ip and name and name ~= "*" then
            lease_names[ip] = name
        end
    end

    local items = {}
    for _, e in ipairs(data.data) do
        local q = e.question or {}
        local first = q[1] or q
        local client = e.client or ""
        local client_name = ""
        if e.client_info and e.client_info.name and e.client_info.name ~= "" then
            client_name = e.client_info.name
        elseif lease_names[client] then
            client_name = lease_names[client]
        end

        local rule_text, rule_list = "", ""
        if type(e.rules) == "table" and e.rules[1] then
            rule_text = tostring(e.rules[1].text or "")
            local fid = e.rules[1].filter_list_id
            if fid then
                rule_list = filter_names[tostring(fid)] or ""
            end
        end

        local reason = e.reason or ""
        -- 只有 Filtered* 才是拦截；NotFiltered* 和 Rewritten 都是放行。
        local blocked = (reason:find("^Filtered") ~= nil and reason:find("WhiteList") == nil)
            or reason:find("^Blocked") ~= nil

        items[#items + 1] = {
            time = e.time or "",
            client = client,
            client_name = client_name,
            domain = first.name or "",
            qtype = first.type or "",
            status = e.status or (e.result and e.result.status) or "",
            blocked = blocked,
            reason = reason,
            upstream = e.upstream or "",
            rule = rule_text,
            filter_name = rule_list,
            elapsed_ms = e.elapsedMs or ""
        }
    end

    http.write_json({
        ok = true,
        data = items,
        more = #items >= limit,
        cursor = (items[#items] and items[#items].time) or ""
    })
end

function M.retention_save(ctx)
    local fs, http, cfg, yaml_set_section_scalar = ctx.fs, ctx.http, ctx.cfg, ctx.yaml_set_section_scalar
    local start_action, require_post, json_error = ctx.start_action, ctx.require_post, ctx.json_error
    if not require_post() then
        return
    end

    -- 直接改写 YAML，必须等内核/插件/其它动作结束后再执行
    if ctx.busy_reason() then
        json_error("正在执行其他任务，请等待完成后再修改保留周期。", 409, "action_busy")
        return
    end

    local days = tonumber(http.formvalue("days") or "30")
    local query_days = tonumber(http.formvalue("query_days") or "30")
    if not days or days ~= math.floor(days) or days < 1 or days > 3650 then
        json_error("统计保留天数必须是 1-3650 之间的整数。", nil, "invalid_retention")
        return
    end
    if not query_days or query_days ~= math.floor(query_days) or query_days < 1 or query_days > 3650 then
        json_error("查询日志保留天数必须是 1-3650 之间的整数。", nil, "invalid_retention")
        return
    end

    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    if not fs.access(configpath) then
        json_error("尚未生成 AdGuard Home 配置文件。", nil, "config_missing")
        return
    end

    if not yaml_set_section_scalar(configpath, "statistics", "interval", days .. "d")
        or not yaml_set_section_scalar(configpath, "querylog", "interval", query_days .. "d") then
        json_error("写入保留周期失败。", nil, "retention_save_failed")
        return
    end

    start_action("apply")
    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json({ ok = true })
end

return M
