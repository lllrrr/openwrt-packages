local m = Map("gateway_switch", translate("网关切换 · 设置"),
	translate("配置旁路由地址与自动切换判定参数。修改保存后立即生效，无需重启。"))

local s = m:section(TypedSection, "general", translate("基本设置"))
s.anonymous = true

local gw = s:option(Value, "gateway", translate("旁路由 IP 地址"),
	translate("自动切换时 DHCP 下发网关/DNS 指向该地址，探测也针对该地址。"))
gw.default = "192.168.5.2"
gw.datatype = "ip4addr"
gw.rmempty = false

local auto = s:option(Flag, "auto_enabled", translate("启用自动守护"),
	translate("旁路由在线 -> 切到旁路由并停用主路由所有代理工具；旁路由掉线 -> 切回主路由并恢复原代理状态。"))
auto.enabled = "1"
auto.disabled = "0"
auto.rmempty = false

local ok = s:option(Value, "ok_limit", translate("在线判定次数"),
	translate("连续探测成功达到该次数才切到旁路由（cron 每分钟一次），用于防抖。"))
ok.default = "2"
ok.datatype = "uinteger"
ok.rmempty = false

local fail = s:option(Value, "fail_limit", translate("掉线判定次数"),
	translate("连续探测失败达到该次数才切回主路由，用于防抖。"))
fail.default = "2"
fail.datatype = "uinteger"
fail.rmempty = false

local dns = s:option(Flag, "probe_dns", translate("DNS 探测"),
	translate("开启后除了 ping，还会通过旁路由解析域名确认其代理服务正常；关闭则仅 ping。"))
dns.enabled = "1"
dns.disabled = "0"
dns.rmempty = false

-- 保存后记录日志（脚本每次调用都会重新读取 UCI，配置即时生效）
local apply = luci.http.formvalue("cbi.apply")
if apply then
	luci.sys.call("echo \"[$(date '+%m-%d %H:%M:%S')] 配置已通过 LuCI 更新\" >> /root/gateway-auto.log 2>/dev/null")
end

return m
