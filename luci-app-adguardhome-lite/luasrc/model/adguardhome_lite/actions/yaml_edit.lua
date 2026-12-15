-- AdGuard Home 管理中心 - 配置文件（YAML）在线编辑动作
-- 从 settings.lua 拆出：读写 /etc/AdGuardHome.yaml 与普通设置保存互不影响。
-- 依赖由控制器通过 ctx 注入，保持原有行为不变。

local M = {}
local tasks = require "luci.model.adguardhome_lite.tasks"
local config_backup = require "luci.model.adguardhome_lite.backup_file"

function M.yaml_get(ctx)
    local fs, http, util, cfg = ctx.fs, ctx.http, ctx.util, ctx.cfg
    local is_enabled, service_running = ctx.is_enabled, ctx.service_running
    -- 返回整份 YAML（含 users.password 哈希），与 backup_export 一样要求会话令牌
    if not ctx.check_token() then
        http.status(403)
        http.prepare_content("application/json")
        http.write_json({
            ok = false,
            error = "登录状态已失效，请刷新页面后重试。",
            reason = "auth_required"
        })
        return
    end

    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    local yaml = fs.readfile(configpath) or ""

    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json({
        ok = true,
        path = configpath,
        enabled = is_enabled(),
        running = service_running(cfg("binpath", "/usr/bin/AdGuardHome/AdGuardHome")),
        -- 前端保存时回传，用于检测期间是否被其他页面/AGH 面板改过
        hash = util.hash_text(yaml),
        yaml = yaml
    })
end

function M.yaml_save(ctx)
    local fs, http, sys, util = ctx.fs, ctx.http, ctx.sys, ctx.util
    local RUN, cfg, is_enabled, update_running = ctx.RUN, ctx.cfg, ctx.is_enabled, ctx.update_running
    local action_running, start_action, require_post, json_error = ctx.action_running, ctx.start_action, ctx.require_post, ctx.json_error
    if not require_post() then
        return
    end

    if update_running() or action_running() or tasks.plugin_running(fs, RUN) then
        json_error("正在应用设置或执行安装/更新，请等待完成后再保存配置。", 409, "update_busy")
        return
    end

    local yaml = http.formvalue("yaml")
    if not yaml then
        json_error("未收到配置内容。", nil, "yaml_empty")
        return
    end
    if #yaml > 1048576 then
        json_error("配置文件过大，最大支持 1MB。", nil, "yaml_too_large")
        return
    end

    yaml = yaml:gsub("\r\n", "\n")
    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    local binpath = cfg("binpath", "/usr/bin/AdGuardHome/AdGuardHome")

    -- 并发保护：编辑期间配置文件被其他页面或 AGH 面板改动过时，
    -- 直接覆盖会静默丢弃对方的修改，因此要求前端重新加载后再保存。
    local base_hash = http.formvalue("base_hash")
    local old = fs.readfile(configpath) or ""
    if base_hash and base_hash ~= "" and base_hash ~= util.hash_text(old) then
        json_error("配置文件已被其他操作修改，请重新加载后再编辑保存。", 409, "yaml_conflict")
        return
    end

    if not fs.access(binpath, "x") then
        json_error("尚未安装内核，无法校验配置。", nil, "core_not_installed")
        return
    end

    local tmp = "/tmp/adguardhome_lite_yaml_test.yaml"
    fs.writefile(tmp, yaml)
    local rc = sys.call(string.format("%q --check-config -c %q >/var/run/adguardhome_lite_yaml_check.log 2>&1", binpath, tmp))
    if rc ~= 0 then
        local err = fs.readfile("/var/run/adguardhome_lite_yaml_check.log") or "未知错误"
        if #err > 1000 then
            err = string.sub(err, -1000)
        end
        json_error("配置校验失败：\n" .. err, 422, "yaml_check_failed")
        return
    end

    config_backup.rotate(fs, configpath, old)
    if not fs.writefile(configpath, yaml) then
        json_error("写入配置文件失败。", nil, "yaml_write_failed")
        return
    end
    sys.call(string.format("chmod 600 %q >/dev/null 2>&1", configpath))

    if is_enabled() then
        if not start_action("restart") then
            json_error("配置已写入，但重启任务启动失败，请稍后手动重启服务。", 409, "action_busy")
            return
        end
    end

    http.prepare_content("application/json")
    http.write_json({ ok = true })
end

return M
