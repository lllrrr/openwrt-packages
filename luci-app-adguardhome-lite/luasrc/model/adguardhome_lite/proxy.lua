-- AdGuard Home 管理中心：旁路代理（OpenClash / PassWall）探测
-- 只做只读查询，用于在界面上提示端口占用与上游联动。

local fs = require "nixio.fs"
local sys = require "luci.sys"
local uci = require "luci.model.uci".cursor()

local M = {}

-- 检测 Clash 的 53 劫持目标端口（兼容 redirect to :PORT 与 dnat ... :PORT）
function M.openclash_hijack_port()
    local out = sys.exec("nft list chain inet fw4 dstnat 2>/dev/null | grep 'Clash DNS Hijack' | head -n 1")
    if not out or out == "" then
        return ""
    end

    local p = out:match("redirect to :(%d+)") or out:match("dnat.*:(%d+)")
    return p or ""
end

function M.openclash_running()
    return sys.call("pidof clash >/dev/null 2>&1") == 0
end

-- Clash 是否启用了自定义上游 DNS，且其中包含指向 AdGuard Home 的条目
function M.openclash_upstream_agh(port)
    local found = false
    pcall(function()
        uci:foreach("openclash", "dns_servers", function(s)
            local enabled = tostring(s.enabled or "1")
            local sport = tostring(s.port or "")
            if enabled ~= "0" and s.group == "nameserver"
                and s.ip == "127.0.0.1" and sport == tostring(port) then
                found = true
            end
        end)
    end)
    return found
end

-- DNSMasq 的上游是否指向 Clash DNS（即 Clash 的「DNS 转发」是否生效）。
-- 只有写入了 127.0.0.1#<clash 端口> 才算，未开启时查询走 WAN/ISP DNS。
function M.dnsmasq_forward_clash(port)
    port = tostring(port or "")
    if port == "" then
        return false
    end
    local section
    pcall(function()
        section = uci:get_all("dhcp", "@dnsmasq[0]")
    end)
    local list = section and section.server
    if not list then
        return false
    end
    if type(list) == "string" then
        list = { list }
    end
    for _, v in ipairs(list) do
        local s = tostring(v)
        if s == "127.0.0.1#" .. port or s == "::1#" .. port then
            return true
        end
    end
    return false
end

function M.passwall_enabled()
    if (uci:get("passwall2", "@global[0]", "enabled") or "") == "1" then
        return true
    end
    return (uci:get("passwall", "@global[0]", "enabled") or "") == "1"
end

-- 端口由 get_new_port 动态分配：PassWall 1.x 从 11400 起，变量名 ACL_default_dns_port；
-- PassWall 2.x 从 2001 起，默认 ACL 的变量名为 ACL_acl_default_dns_port。
-- 两者都装时以 PassWall2 为准，避免读到 1.x 的残留运行时文件。
function M.passwall_dns_port()
    local files, keys, fallback
    if (uci:get("passwall2", "@global[0]", "enabled") or "") == "1" then
        files = { "/tmp/etc/passwall2/var", "/tmp/etc/passwall2_tmp/var" }
        keys = { "ACL_acl_default_dns_port", "ACL_default_dns_port" }
        fallback = "2001"
    else
        files = { "/tmp/etc/passwall/var", "/tmp/etc/passwall_tmp/var" }
        keys = { "ACL_default_dns_port" }
        fallback = "11400"
    end
    for _, f in ipairs(files) do
        local content = fs.readfile(f)
        if content then
            for _, key in ipairs(keys) do
                local port = content:match(key .. "=[\"']?(%d+)")
                if port then
                    return port
                end
            end
        end
    end
    return fallback
end

-- ===== OpenBox 协同适配 =====
-- OpenBox「DNSMasq 转发」按计划接管 DNSMasq：
--   all     ：改写 server/noresolv/cachesize/max_cache_ttl，上游指向内核端口；
--   domains ：只写 conf-dir/open-box.conf 的按域名转发规则，用户原有上游保持原样。
-- 这里只做只读探测，用于界面提示与下游一致性提示。
local OPENBOX_ROOT = "/opt/open-box"
local OPENBOX_META = OPENBOX_ROOT .. "/etc/config.meta.json"
local OPENBOX_DATA = OPENBOX_ROOT .. "/data"

local function local_port_listening(port)
    port = tostring(port or "")
    if port == "" then
        return false
    end
    return sys.call("netstat -lntu 2>/dev/null | grep -qE '[:.]" .. port .. "[[:space:]]'") == 0
end

function M.openbox_installed()
    return fs.access(OPENBOX_META) ~= nil or fs.access("/etc/init.d/openbox") ~= nil
end

-- 读取 config.meta.json 顶层的 dnsMode（dnsmasq / hijack / none ...）
function M.openbox_dns_mode()
    if fs.access(OPENBOX_META) == nil then
        return ""
    end
    local out = sys.exec("grep -m1 -E '^  \"dnsMode\": *\"[^\"]*\"' " .. OPENBOX_META .. " 2>/dev/null")
    local mode = out and out:match('"dnsMode"%s*:%s*"([^"]*)"') or ""
    if mode == "" then
        out = sys.exec("grep -m1 -oE '\"dnsMode\"[[:space:]]*:[[:space:]]*\"[^\"]*\"' " .. OPENBOX_META .. " 2>/dev/null")
        mode = out and out:match('"dnsMode"%s*:%s*"([^"]*)"') or ""
    end
    return mode
end

function M.openbox_dns_port()
    local content = fs.readfile("/etc/init.d/openbox")
    local port = content and content:match("OPENBOX_DNS_UPSTREAM=['\"]?[^#'\"]*#(%d+)")
    return port or "7853"
end

function M.openbox_core_running()
    return sys.call("pidof sing-box >/dev/null 2>&1 || pidof mihomo >/dev/null 2>&1") == 0
end

-- OpenBox 实际生效的 DNSMasq 接管计划（状态文件 plan= 行；老版本无 plan 行按 all 处理）
function M.openbox_dns_plan()
    local content = fs.readfile(OPENBOX_DATA .. "/dnsmasq-takeover.txt")
    if content then
        local plan = content:match("^plan=([a-z]+)") or content:match("\nplan=([a-z]+)")
        return plan or "all"
    end
    if fs.access(OPENBOX_META) ~= nil then
        local out = sys.exec("grep -m1 -oE '\"dnsForward\"[[:space:]]*:[[:space:]]*\"[^\"]*\"' " .. OPENBOX_META .. " 2>/dev/null")
        return out and out:match('"dnsForward"%s*:%s*"([^"]*)"') or ""
    end
    return ""
end

-- OpenBox 按域名分流写入的 DNSMasq conf-dir 文件
function M.openbox_forward_file()
    local content = fs.readfile(OPENBOX_DATA .. "/dnsmasq-takeover.txt")
    local fwd = content and (content:match("^forward=([^\r\n]+)") or content:match("\nforward=([^\r\n]+)"))
    if fwd and fwd ~= "" then
        return fwd
    end
    local out = sys.exec([[sh -c 'for f in /tmp/etc/dnsmasq.conf.* /tmp/etc/dnsmasq.conf; do [ -f "$f" ] && sed -n "s/^conf-dir=\([^,]*\).*/\1/p" "$f"; done | head -n 1']])
    out = out and out:gsub("%s+$", "") or ""
    if out == "" then
        return nil
    end
    return out .. "/open-box.conf"
end

-- OpenBox 是否正在以「DNSMasq 转发」接管 DNSMasq（不区分 all / domains）
-- 内核没在运行就说明 OpenBox 没有实际接管，必须排除，否则 OpenBox 关闭后
-- 面板仍按「OpenBox 接管」展示链路，无法识别已切换的 Clash。
function M.openbox_dnsmasq_active()
    if not M.openbox_installed() then
        return false
    end
    if not M.openbox_core_running() then
        return false
    end
    local mode = M.openbox_dns_mode()
    if mode ~= "" then
        if mode ~= "dnsmasq" then
            return false
        end
    elseif fs.access(OPENBOX_ROOT .. "/etc/mihomo-dnsmasq") == nil
        and fs.access(OPENBOX_DATA .. "/dnsmasq-takeover.txt") == nil then
        return false
    end
    return M.openbox_dns_plan() ~= "none"
end

-- OpenBox 是否全量接管 DNSMasq 上游字段（仅 plan=all 会改 server/noresolv）
function M.openbox_owns_dnsmasq_fields()
    if not M.openbox_dnsmasq_active() then
        return false
    end
    local plan = M.openbox_dns_plan()
    return plan == "" or plan == "all"
end

-- plan=domains 时 DNSMasq 默认上游是否可用
-- 本机默认上游（普通条目及 /#/、/./ 通配规则）必须在监听，否则会劫走默认解析；
-- noresolv 未开启时走 resolvfile 即正常；noresolv=1 时必须有默认服务器。
local function openbox_default_upstream_ok()
    local has_default = false
    local servers = uci:get("dhcp", "@dnsmasq[0]", "server") or {}
    if type(servers) == "string" then
        servers = { servers }
    end
    for _, s in ipairs(servers) do
        s = tostring(s)
        local addr = s
        if s:sub(1, 3) == "/#/" or s:sub(1, 3) == "/./" then
            addr = s:sub(4)
        elseif s:find("/", 1, true) then
            addr = nil
        end
        if addr then
            local p = addr:match("^127%.0%.0%.1#(%d+)$") or addr:match("^::1#(%d+)$") or addr:match("^localhost#(%d+)$")
            local is_local = p ~= nil or addr == "127.0.0.1" or addr == "::1" or addr == "localhost"
            if is_local then
                if not local_port_listening(p or "53") then
                    return false
                end
            end
            has_default = true
        end
    end
    local noresolv = tostring(uci:get("dhcp", "@dnsmasq[0]", "noresolv") or "")
    if noresolv ~= "1" then
        return true
    end
    return has_default
end

function M.openbox_upstream_ok()
    if not M.openbox_dnsmasq_active() then
        return true
    end
    if not M.openbox_core_running() then
        return true
    end
    local port = M.openbox_dns_port()
    if not local_port_listening(port) then
        return true
    end
    if M.openbox_dns_plan() == "domains" then
        local fwd = M.openbox_forward_file()
        local content = fwd and fs.readfile(fwd) or nil
        if not content or not content:find("127.0.0.1#" .. port, 1, true) then
            return false
        end
        return openbox_default_upstream_ok()
    end
    local noresolv = tostring(uci:get("dhcp", "@dnsmasq[0]", "noresolv") or "")
    if noresolv ~= "1" then
        return false
    end
    local servers = uci:get("dhcp", "@dnsmasq[0]", "server") or ""
    if type(servers) == "table" then
        servers = table.concat(servers, " ")
    end
    return tostring(servers):find("127.0.0.1#" .. port, 1, true) ~= nil
end

-- 综合状态：absent / off / inactive / upstream_broken / ok / conflict / unknown
function M.openbox_state()
    if not M.openbox_installed() then
        return "absent"
    end
    local mode = M.openbox_dns_mode()
    if mode == "dnsmasq" or (mode == "" and M.openbox_dnsmasq_active()) then
        local port = M.openbox_dns_port()
        if not M.openbox_core_running() then
            -- 内核没运行：OpenBox 未实际接管。未启用开机自启就是用户主动关闭，
            -- 报 off 而不是 inactive，避免在切换 Clash 等代理时误报「外网解析失败」。
            if sys.call("/etc/init.d/openbox enabled >/dev/null 2>&1") == 0 then
                return "inactive"
            end
            return "off"
        end
        if not local_port_listening(port) then
            return "inactive"
        end
        if M.openbox_upstream_ok() then
            return "ok"
        end
        return "upstream_broken"
    end
    if mode == "" then
        return "unknown"
    end
    if mode == "none" or mode == "off" or mode == "disabled" then
        return "off"
    end
    return "conflict"
end

return M
