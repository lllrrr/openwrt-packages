-- AdGuard Home 管理中心 - LuCI 控制器
-- 只负责菜单注册与动作分发；运行环境、版本查新、锁与 HTTP 助手分别在
-- model/adguardhome_lite/{env,versions,proxy,runtime}.lua 中实现。

module("luci.controller.adguardhome_lite", package.seeall)

local runtime = require "luci.model.adguardhome_lite.runtime"

local dashboard_actions = require "luci.model.adguardhome_lite.actions.dashboard"
local core_actions = require "luci.model.adguardhome_lite.actions.core"
local plugin_actions = require "luci.model.adguardhome_lite.actions.plugin"
local service_actions = require "luci.model.adguardhome_lite.actions.service"
local settings_actions = require "luci.model.adguardhome_lite.actions.settings"
local yaml_actions = require "luci.model.adguardhome_lite.actions.yaml_edit"
local rules_actions = require "luci.model.adguardhome_lite.actions.rules"
local logs_actions = require "luci.model.adguardhome_lite.actions.logs"
local legacy_actions = require "luci.model.adguardhome_lite.actions.legacy"
local session_actions = require "luci.model.adguardhome_lite.actions.session"
local backup_actions = require "luci.model.adguardhome_lite.actions.backup"

function index()
    local root = entry(
        { "admin", "services", "adguardhome_lite" },
        template("adguardhome_lite/wrapper"),
        "AGH管理中心",
        60
    )
    root.dependent = true
    root.acl_depends = { "luci-app-adguardhome-lite" }

    -- 右侧独立页面在 iframe 中渲染，彻底隔离 LuCI 主题样式
    entry({ "admin", "services", "adguardhome_lite", "frame" }, template("adguardhome_lite/panel")).leaf = true

    -- 独立管理页面的 JSON 接口（不出现在菜单中）
    -- 每个接口都显式声明 ACL：没有 acl_depends 的子节点在限权用户下缺少
    -- 权限约束，可能绕过菜单直接调用读写配置的接口。
    local function api(path, fn)
        local node = entry({ "admin", "services", "adguardhome_lite", path }, call(fn))
        node.leaf = true
        node.acl_depends = { "luci-app-adguardhome-lite" }
        return node
    end

    api("status", "action_status")
    -- 手机 App 登录后取得会话令牌，避免解析页面 HTML
    api("session", "action_session")
    api("stats_clear", "action_stats_clear")
    api("filters_get", "action_filters_get")
    api("filters_save", "action_filters_save")
    api("querylog_get", "action_querylog_get")
    api("retention_save", "action_retention_save")
    api("core_install", "action_core_install")
    api("core_progress", "action_core_progress")
    api("plugin_update", "action_plugin_update")
    api("plugin_check", "action_plugin_check")
    api("plugin_progress", "action_plugin_progress")
    api("service", "action_service")
    api("password", "action_password")
    api("password_sync", "action_password_sync")
    api("logs_raw", "action_logs")
    api("settings_get", "action_settings_get")
    api("settings_save", "action_settings_save")
    api("yaml_get", "action_yaml_get")
    api("yaml_save", "action_yaml_save")
    api("backup_export", "action_backup_export")
    api("backup_import", "action_backup_import")
    api("legacy_scan", "action_legacy_scan")
    api("legacy_clean", "action_legacy_clean")
    api("selftest", "action_selftest")
end

-- 每个动作独立组装上下文：动作之间互不共享可变状态
function action_status() return dashboard_actions.status(runtime.build_ctx()) end
function action_session() return session_actions.session(runtime.build_ctx()) end
function action_stats_clear() return dashboard_actions.stats_clear(runtime.build_ctx()) end
function action_core_install() return core_actions.core_install(runtime.build_ctx()) end
function action_core_progress() return core_actions.core_progress(runtime.build_ctx()) end
function action_plugin_update() return plugin_actions.plugin_update(runtime.build_ctx()) end
function action_plugin_check() return plugin_actions.plugin_check(runtime.build_ctx()) end
function action_plugin_progress() return plugin_actions.plugin_progress(runtime.build_ctx()) end
function action_service() return service_actions.service(runtime.build_ctx()) end
function action_password() return service_actions.password(runtime.build_ctx()) end
function action_password_sync() return service_actions.password_sync(runtime.build_ctx()) end
function action_selftest() return service_actions.selftest(runtime.build_ctx()) end
function action_settings_get() return settings_actions.settings_get(runtime.build_ctx()) end
function action_settings_save() return settings_actions.settings_save(runtime.build_ctx()) end
function action_yaml_get() return yaml_actions.yaml_get(runtime.build_ctx()) end
function action_yaml_save() return yaml_actions.yaml_save(runtime.build_ctx()) end
function action_backup_export() return backup_actions.backup_export(runtime.build_ctx()) end
function action_backup_import() return backup_actions.backup_import(runtime.build_ctx()) end
function action_filters_get() return rules_actions.filters_get(runtime.build_ctx()) end
function action_filters_save() return rules_actions.filters_save(runtime.build_ctx()) end
function action_querylog_get() return rules_actions.querylog_get(runtime.build_ctx()) end
function action_retention_save() return rules_actions.retention_save(runtime.build_ctx()) end
function action_logs() return logs_actions.logs(runtime.build_ctx()) end
function action_legacy_scan() return legacy_actions.legacy_scan(runtime.build_ctx()) end
function action_legacy_clean() return legacy_actions.legacy_clean(runtime.build_ctx()) end
