local m = Map("pushplus", _("PushPlus 推送设置"),
	_("基于 PushPlus 的路由器状态推送：定时简报、设备上下线、Web / SSH 登录提醒"))

-- 基础设置
local s = m:section(TypedSection, "pushplus", _("基础设置"))
s.anonymous = true
s.addremove = false

s:option(Flag, "enable", _("启用插件"))

local token = s:option(Value, "token", _("PushPlus Token"))
token.password = true
token.rmempty = false
token.description = _("在 pushplus.plus 获取你的个人 Token")

s:option(Value, "topic", _("群组 Topic（可选）"))

local int = s:option(ListValue, "cron_interval", _("定时推送间隔"))
int:value("0", _("关闭定时推送"))
int:value("1", _("1 小时"))
int:value("2", _("2 小时"))
int:value("3", _("3 小时"))
int:value("6", _("6 小时"))
int:value("12", _("12 小时"))

s:option(Flag, "notify_online", _("设备上线推送"))
s:option(Flag, "notify_offline", _("设备下线推送"))
s:option(Flag, "notify_login", _("Web / SSH 登录提醒"))

-- MAC 设备别名备注（可增删的表格段）
local a = m:section(TypedSection, "macalias", _("MAC 设备别名备注"),
	_("为已知设备设置自定义名称；上下线与定时推送时优先使用备注名显示。"))
a.anonymous = true
a.addremove = true
a.template = "cbi/tblsection"

local om = a:option(Value, "mac", _("MAC 地址"))
om.datatype = "macaddr"
om.rmempty = false

a:option(Value, "alias", _("备注名称"))

return m
