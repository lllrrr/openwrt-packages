module("luci.controller.gateway_switch", package.seeall)

local ST = require("luci.gateway_switch_status")
local TOOLS_SH = "/root/proxy-tools.sh"

function index()
	entry({"admin", "services", "gateway_switch"}, template("gateway_switch/status"), _("网关切换"), 51).dependent = false
	entry({"admin", "services", "gateway_switch", "status"}, call("rpc_status")).leaf = true
	entry({"admin", "services", "gateway_switch", "action"}, call("rpc_action")).leaf = true
	entry({"admin", "services", "gateway_switch", "tool"}, call("rpc_tool")).leaf = true
	entry({"admin", "services", "gateway_switch", "settings"}, cbi("gateway_switch"), _("设置"), 10)
end

function rpc_status()
	luci.http.prepare_content("application/json")
	luci.http.write_json(ST.collect_status())
end

-- 单独启停某个主路由工具（key 必须来自探测清单，防注入）
function rpc_tool()
	local key = luci.http.formvalue("key") or ""
	local op = luci.http.formvalue("op") or ""
	local ok, out = false, ""
	local cmdmap = { on = "start", off = "stop" }
	for _, t in ipairs(ST.get_tools()) do
		if t.key == key and cmdmap[op] then
			out = ST.run(TOOLS_SH .. " " .. cmdmap[op] .. " " .. key .. " " .. t.init)
			ok = true
			break
		end
	end
	luci.http.prepare_content("application/json")
	luci.http.write_json({ ok = ok, key = key, op = op, output = out })
end

function rpc_action()
	local act = luci.http.formvalue("action") or ""
	local allowed = {
		on       = "/root/gateway-switch.sh on",
		off      = "/root/gateway-switch.sh off",
		rollback = "/root/gateway-switch.sh rollback",
		auto_on  = "/root/gateway-auto.sh enable",
		auto_off = "/root/gateway-auto.sh disable",
		check    = "/root/gateway-auto.sh check"
	}
	local out = ""
	if allowed[act] then out = ST.run(allowed[act]) end
	luci.http.prepare_content("application/json")
	luci.http.write_json({ ok = (allowed[act] ~= nil), action = act, output = out })
end
