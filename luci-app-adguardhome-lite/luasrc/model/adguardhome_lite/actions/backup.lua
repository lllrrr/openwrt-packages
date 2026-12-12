-- AdGuard Home 管理中心 - 配置导出 / 导入
-- 导出：把 AGH 官方配置、订阅列表、自定义规则、插件侧关键选项打包成一个 JSON 文件。
-- 导入：先校验 YAML 再落盘，然后按顺序恢复订阅与自定义规则，最后按需重启服务。

local M = {}

local config_backup = require "luci.model.adguardhome_lite.backup_file"

local FORMAT = "adguardhome-lite-backup"
local FORMAT_VERSION = 1
local MAX_SIZE = 1048576

local function json_lib()
    local ok, jsonc = pcall(require, "luci.jsonc")
    if not ok then
        return nil
    end
    return jsonc
end

-- 导出时只带需要迁移的项，端口、路径等与设备强绑定的配置不带
local function plugin_options(uci, CONF)
    local keys = {
        "dns_mode", "upstream_source", "upstream_custom",
        "dns_crypto", "dns_crypto_custom",
        "cache_enabled", "cache_size_mb", "cache_ttl_min", "cache_ttl_max", "cache_optimistic",
        "preset_source", "layout", "channel"
    }
    local out = {}
    for _, k in ipairs(keys) do
        local v = uci:get(CONF, "main", k)
        if v ~= nil and v ~= "" then
            out[k] = v
        end
    end
    return out
end

function M.backup_export(ctx)
    local fs, http, uci = ctx.fs, ctx.http, ctx.uci
    local CONF, cfg = ctx.CONF, ctx.cfg
    local jsonc = json_lib()
    if not jsonc then
        ctx.json_error("缺少 luci-lib-jsonc，无法导出配置。", nil, "rules_not_supported")
        return
    end
    -- 导出走 GET（浏览器直接下载），令牌同样校验，避免被第三方页面诱导下载
    if not ctx.check_token() then
        ctx.json_error("登录状态已失效，请刷新页面后重试。", 403, "auth_required")
        return
    end

    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    local yaml_text = fs.readfile(configpath) or ""
    if yaml_text == "" then
        ctx.json_error("尚未生成 AdGuard Home 配置文件，无法导出。", nil, "backup_empty")
        return
    end

    -- 订阅与自定义规则以 AGH 内存中的状态为准，比解析 YAML 更可靠
    local filters, user_rules = {}, {}
    local code, resp = ctx.agh_api("/control/filtering/status", "GET")
    if code == "200" then
        local st = jsonc.parse(resp)
        if type(st) == "table" then
            for _, f in ipairs(st.filters or {}) do
                filters[#filters + 1] = {
                    name = f.name or f.url,
                    url = f.url,
                    enabled = f.enabled ~= false,
                    whitelist = false
                }
            end
            for _, f in ipairs(st.whitelist_filters or {}) do
                filters[#filters + 1] = {
                    name = f.name or f.url,
                    url = f.url,
                    enabled = f.enabled ~= false,
                    whitelist = true
                }
            end
            for _, rule in ipairs(st.user_rules or {}) do
                user_rules[#user_rules + 1] = rule
            end
        end
    end

    local payload = {
        format = FORMAT,
        format_version = FORMAT_VERSION,
        exported_at = os.date("%Y-%m-%d %H:%M:%S"),
        yaml = yaml_text,
        filters = filters,
        user_rules = user_rules,
        options = plugin_options(uci, CONF)
    }

    http.header("Cache-Control", "no-store")
    http.header("Content-Disposition",
        string.format('attachment; filename="adguardhome-lite-%s.json"', os.date("%Y%m%d-%H%M")))
    http.prepare_content("application/json")
    http.write(jsonc.stringify(payload))
end

function M.backup_import(ctx)
    local fs, http, sys, uci = ctx.fs, ctx.http, ctx.sys, ctx.uci
    local CONF, cfg = ctx.CONF, ctx.cfg
    local json_error, require_post = ctx.json_error, ctx.require_post
    if not require_post() then
        return
    end

    if ctx.update_running() or ctx.action_running() then
        json_error("正在应用设置或执行安装/更新，请等待完成后再导入配置。", 409, "update_busy")
        return
    end

    local raw = http.formvalue("payload") or ""
    if raw == "" then
        json_error("未收到配置文件内容。", nil, "backup_empty")
        return
    end
    if #raw > MAX_SIZE then
        json_error("配置文件过大，最大支持 1MB。", nil, "backup_too_large")
        return
    end

    local jsonc = json_lib()
    if not jsonc then
        json_error("缺少 luci-lib-jsonc，无法导入配置。", nil, "rules_not_supported")
        return
    end

    local data = jsonc.parse(raw)
    if type(data) ~= "table" or data.format ~= FORMAT then
        json_error("这不是本插件导出的配置文件。", nil, "backup_invalid")
        return
    end
    if type(data.yaml) ~= "string" or data.yaml == "" then
        json_error("配置文件里缺少 AdGuard Home 配置内容。", nil, "backup_invalid")
        return
    end
    if #data.yaml > MAX_SIZE then
        json_error("配置内容过大，最大支持 1MB。", nil, "backup_too_large")
        return
    end

    local binpath = cfg("binpath", "/usr/bin/AdGuardHome/AdGuardHome")
    if not fs.access(binpath, "x") then
        json_error("尚未安装内核，无法校验配置。", nil, "core_not_installed")
        return
    end

    -- 先用 AGH 自己的 --check-config 验证，不通过绝不覆盖现有配置
    local yaml_text = data.yaml:gsub("\r\n", "\n")
    local tmp = "/tmp/adguardhome_lite_import_check.yaml"
    fs.writefile(tmp, yaml_text)
    local rc = sys.call(string.format(
        "%q --check-config -c %q >/var/run/adguardhome_lite_import_check.log 2>&1", binpath, tmp))
    if rc ~= 0 then
        local err = fs.readfile("/var/run/adguardhome_lite_import_check.log") or "未知错误"
        if #err > 800 then
            err = string.sub(err, -800)
        end
        json_error("配置校验失败，未做任何修改：\n" .. err, 422, "yaml_check_failed")
        return
    end

    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    local old = fs.readfile(configpath) or ""
    config_backup.rotate(fs, configpath, old)
    if not fs.writefile(configpath, yaml_text) then
        json_error("写入配置文件失败。", nil, "yaml_write_failed")
        return
    end
    sys.call(string.format("chmod 600 %q >/dev/null 2>&1", configpath))

    -- 插件侧选项（模式、上游、缓存等）同步写回 UCI，重启后由 apply 脚本生效
    local restored_options = 0
    if type(data.options) == "table" then
        for k, v in pairs(data.options) do
            if type(k) == "string" and (type(v) == "string" or type(v) == "number") then
                uci:set(CONF, "main", k, tostring(v))
                restored_options = restored_options + 1
            end
        end
        uci:commit(CONF)
    end

    -- 订阅与自定义规则需要 AGH 在运行才能写入；不在运行就交给重启后自然生效
    local restored_filters, restored_rules = 0, 0
    local rules_error
    if ctx.service_running(binpath) then
        if type(data.filters) == "table" then
            for _, f in ipairs(data.filters) do
                if type(f) == "table" and type(f.url) == "string" and f.url ~= "" then
                    local body = jsonc.stringify({
                        name = f.name or f.url,
                        url = f.url,
                        whitelist = f.whitelist == true
                    })
                    if ctx.agh_api("/control/filtering/add_url", "POST", body) == "200" then
                        restored_filters = restored_filters + 1
                    end
                end
            end
        end
        if type(data.user_rules) == "table" then
            local rules = {}
            for _, rule in ipairs(data.user_rules) do
                if type(rule) == "string" and rule ~= "" then
                    rules[#rules + 1] = rule
                end
            end
            if #rules > 0 then
                local ok = ctx.agh_api("/control/filtering/set_rules", "POST",
                    jsonc.stringify({ rules = rules })) == "200"
                if ok then
                    restored_rules = #rules
                else
                    rules_error = "自定义规则写入失败，可在过滤规则页手动粘贴。"
                end
            end
        end
    end

    if ctx.is_enabled() then
        if not ctx.start_action("restart") then
            json_error("配置已导入，但重启任务启动失败，请稍后手动重启服务。", 409, "action_busy")
            return
        end
    end

    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json({
        ok = true,
        options = restored_options,
        filters = restored_filters,
        rules = restored_rules,
        warning = rules_error
    })
end

return M
