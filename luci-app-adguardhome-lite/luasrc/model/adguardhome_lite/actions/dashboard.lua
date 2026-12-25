-- AdGuard Home 管理中心 - dashboard 动作
-- 依赖由控制器通过 ctx 注入，保持原有行为不变。

local M = {}

local parental_service = require "luci.model.adguardhome_lite.parental"

-- 家长控制试拨结果的复用时长：家长控制开启期间每 5 分钟最多试拨一次
local PARENTAL_PROBE_TTL = 300

-- 旧版本内核可能读不了已升级的配置 schema；没有更低 schema 的备份时提前提示
local function legacy_config_risk(fs, configpath, channel)
    if channel ~= "legacy" then
        return false, nil
    end
    local function schema_of(path)
        local data = fs.readfile(path) or ""
        return tonumber(data:match("\nschema_version:%s*(%d+)") or data:match("^schema_version:%s*(%d+)"))
    end
    local current = schema_of(configpath)
    if not current then
        return false, nil
    end
    -- 用 fs.dir 扫描备份：shell 里带引号的通配符不会展开，不能靠 ls
    local dir, base = configpath:match("^(.*)/([^/]+)$")
    if not dir then
        return true, current
    end
    local prefix = base .. ".bak-"
    local ok, iter = pcall(fs.dir, dir)
    if ok and iter then
        for entry in iter do
            if entry:sub(1, #prefix) == prefix then
                local v = schema_of(dir .. "/" .. entry)
                if v and v < current then
                    return false, current
                end
            end
        end
    end
    return true, current
end

function M.status(ctx)
    local fs, http, sys, uci = ctx.fs, ctx.http, ctx.sys, ctx.uci
    local RUN, collect_stats, cfg, yaml_list_values = ctx.RUN, ctx.collect_stats, ctx.cfg, ctx.yaml_list_values
    local yaml_section_scalar, is_enabled, core_version, core_update_info = ctx.yaml_section_scalar, ctx.is_enabled, ctx.core_version, ctx.core_update_info
    local plugin_update_info, service_running, openclash_hijack_port, openclash_running = ctx.plugin_update_info, ctx.service_running, ctx.openclash_hijack_port, ctx.openclash_running
    local openclash_upstream_agh, passwall_enabled, passwall_dns_port, read_number = ctx.openclash_upstream_agh, ctx.passwall_enabled, ctx.passwall_dns_port, ctx.read_number
    local openbox_installed, openbox_dns_mode, openbox_dns_port = ctx.openbox_installed, ctx.openbox_dns_mode, ctx.openbox_dns_port
    local openbox_core_running, openbox_owns_dnsmasq_fields, openbox_state = ctx.openbox_core_running, ctx.openbox_owns_dnsmasq_fields, ctx.openbox_state
    local dnsmasq_forward_clash = ctx.dnsmasq_forward_clash
    local update_running, action_running, action_name, state_value, agh_request = ctx.update_running, ctx.action_running, ctx.action_name, ctx.state_value, ctx.agh_request
    local binpath = cfg("binpath", "/usr/bin/AdGuardHome/AdGuardHome")
    local configpath = cfg("config", "/etc/AdGuardHome.yaml")
    local workdir = cfg("workdir", "/etc/AdGuardHome")
    local dns_mode = cfg("dns_mode", "takeover")
    -- 「Clash 串联」已下线，历史配置在界面上按「接管 53 端口」展示
    if dns_mode == "openclash" then
        dns_mode = "takeover"
    end
    local dnsport = 5333
    if dns_mode == "takeover" or dns_mode == "passwall" then
        dnsport = 53
    elseif dns_mode == "clashfirst" then
        dnsport = 5335
    end
    -- 只用于界面显示：区分当前启用的是 PassWall 1.x 还是 2.x
    local passwall_flavor = ""
    if (uci:get("passwall2", "@global[0]", "enabled") or "") == "1" then
        passwall_flavor = "2"
    elseif (uci:get("passwall", "@global[0]", "enabled") or "") == "1" then
        passwall_flavor = "1"
    end
    local webport = tonumber(cfg("webport", "13800")) or 13800
    local password = cfg("adminpass", "admin123")
    local hijack_port = openclash_hijack_port()

    local channel = cfg("channel", "stable")
    local legacy_risk, config_schema = legacy_config_risk(fs, configpath, channel)
    local data = {
        core = fs.access(binpath, "x") and true or false,
        version = core_version(binpath),
        running = service_running(binpath),
        enabled = is_enabled(),
        logs_enabled = cfg("logs_enabled", "1") ~= "0",
        dns_mode = dns_mode,
        dns_port = dnsport,
        web_port = webport,
        config_path = configpath,
        config_exists = fs.access(configpath) and true or false,
        workdir = workdir,
        admin_user = cfg("adminuser", "admin"),
        -- 明文密码不下发给前端；只给出是否设置、是否仍是默认值
        admin_pass_set = password ~= "",
        admin_pass_default = password == "admin123",
        channel = channel,
        config_schema = config_schema,
        legacy_config_risk = legacy_risk,
        core_update = core_update_info(binpath, channel),
        core_channel = cfg("core_channel", ""),
        github_proxy = cfg("github_proxy", "ghproxy.net"),
        mode_applied = cfg("mode_applied", "none"),
        openclash_hijack = hijack_port ~= "",
        openclash_hijack_port = hijack_port,
        openclash_running = openclash_running(),
        openclash_redirect = uci:get("openclash", "config", "enable_redirect_dns") or "",
        openclash_custom_dns = uci:get("openclash", "config", "enable_custom_dns") or "",
        openclash_upstream_agh = openclash_upstream_agh(dnsport),
        clash_dns_port = uci:get("openclash", "config", "dns_port") or "",
        -- DNSMasq 上游是否指向 Clash DNS（开了「DNS 转发」才有，未开启走 WAN/ISP DNS）
        clash_dns_forward = dnsmasq_forward_clash(uci:get("openclash", "config", "dns_port") or "7874"),
        dnsmasq_port = uci:get("dhcp", "@dnsmasq[0]", "port") or "53",
        -- 只有「接管 53」和「PassWall 前置」需要检查收回规则，其它模式跳过 nft 调用
        dns_redirect = (dns_mode == "takeover" or dns_mode == "passwall")
            and (sys.call("nft list chain inet fw4 agh_dns_redirect 2>/dev/null | grep -q 'redirect to :53'") == 0)
            or false,
        -- DNSMasq 内置的 DNS 劫持开关（KuWrt/iStoreOS 25.12）；
        -- 接管模式下重新变成 1 会抢在插件规则之前，需要提示用户重新应用
        dnsmasq_redirect = uci:get("dhcp", "@dnsmasq[0]", "dns_redirect") or "",
        passwall_enabled = passwall_enabled(),
        passwall_dns_port = passwall_dns_port(),
        passwall_flavor = passwall_flavor,
        -- OpenBox 协同状态：接管 53 模式下自动识别其「DNSMasq 转发」并提示冲突/断链
        openbox_installed = openbox_installed(),
        openbox_dns_mode = openbox_dns_mode(),
        openbox_dns_port = tonumber(openbox_dns_port()) or 7853,
        openbox_core_running = openbox_core_running(),
        openbox_owns_dnsmasq = openbox_owns_dnsmasq_fields(),
        openbox_state = openbox_state(),
        upstream_current = yaml_list_values(configpath, "upstream_dns"),
        upstream_source = cfg("upstream_source", "auto"),
        agh_bypassed = cfg("agh_bypassed", "0"),
        update_running = update_running(),
        action_running = action_running(),
        action_name = action_name(),
        action_code = read_number(RUN .. "_action.code"),
        last_apply = state_value("last_apply"),
        last_update = state_value("last_update"),
        last_fallback = state_value("last_fallback"),
        plugin = plugin_update_info()
    }

    -- 统计跟着状态一起返回，前端一次请求即可刷新两块内容
    data.stats = collect_stats()

    -- 家长控制开启时，AdGuard Home 依赖服务端 family.adguard-dns.com 判定；
    -- 连不上会自动关闭，避免所有查询超时导致全屋断网（只关不开，不来回切换）。
    data.parental_enabled = (yaml_section_scalar(configpath, "filtering", "parental_enabled") or "") == "true"
    if data.parental_enabled then
        local reachable = parental_service.reachable(sys, fs, RUN, PARENTAL_PROBE_TTL, 5)
        data.parental_service_ok = reachable
        if not reachable then
            if agh_request("/control/parental/disable", "POST") == "200" then
                data.parental_enabled = false
                data.parental_auto_disabled = true
                parental_service.invalidate(sys, RUN)
                if cfg("logs_enabled", "1") ~= "0" then
                    parental_service.log(sys, "warn", "parental_auto_disabled",
                        "无法连接 AdGuard 家长控制服务（family.adguard-dns.com），已自动关闭家长控制以避免断网。")
                end
            end
        end
    end

    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json(data)
end

function M.stats_clear(ctx)
    local http, sys, STATS_CACHE, require_post = ctx.http, ctx.sys, ctx.STATS_CACHE, ctx.require_post
    local json_error, agh_request = ctx.json_error, ctx.agh_request
    if not require_post() then
        return
    end

    local code = agh_request("/control/stats_reset", "POST")

    if code ~= "200" then
        json_error("清空统计失败，AdGuard Home 可能未运行。", nil, "stats_clear_failed")
        return
    end

    sys.call("rm -f " .. STATS_CACHE)
    http.header("Cache-Control", "no-store")
    http.prepare_content("application/json")
    http.write_json({ ok = true })
end

return M
