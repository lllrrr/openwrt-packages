-- 网关切换状态收集模块（controller 与 view 共用）
local M = {}

local TOOLS_SH = "/root/proxy-tools.sh"

function M.trim(s)
	return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

-- 安全执行命令，返回输出（去 CR）
function M.run(cmd)
	local ok, h = pcall(io.popen, cmd .. " 2>&1")
	if not ok or not h then return "" end
	local s = h:read("*a") or ""
	h:close()
	return (s:gsub("\r", ""))
end

-- 本机代理工具清单 {key,name,init,enable,running}
function M.get_tools()
	local tools = {}
	local out = M.run(TOOLS_SH .. " list")
	for line in out:gmatch("[^\n]+") do
		local key, name, init, en, rn = line:match("^([^|]+)|([^|]+)|([^|]+)|([^|]+)|([^|]+)")
		if key then
			tools[#tools + 1] = { key = key, name = name, init = init, enable = en, running = rn }
		end
	end
	return tools
end

function M.collect_status()
	local uci = luci.model.uci.cursor()
	local gateway = uci:get("gateway_switch", "main", "gateway") or "192.168.5.2"
	local ok_count = M.trim(M.run("cat /root/.gateway-auto-state/ok 2>/dev/null")):match("%d+") or "0"
	local fail_count = M.trim(M.run("cat /root/.gateway-auto-state/fail 2>/dev/null")):match("%d+") or "0"
	local mode = M.trim(M.run("cat /root/.gateway-mode 2>/dev/null"))
	if mode == "" then mode = "main" end

	local tools = M.get_tools()
	local active = 0
	for _, t in ipairs(tools) do
		if t.running == "1" then active = active + 1 end
	end

	return {
		mode         = mode,
		auto_enabled = uci:get("gateway_switch", "main", "auto_enabled") == "1",
		gateway      = gateway,
		gw_online    = M.run("ping -c 1 -W 2 " .. gateway .. " >/dev/null 2>&1 && echo 1 || echo 0"):match("%d") == "1",
		tools        = tools,
		active_tools = active,
		dhcp_option  = M.trim(M.run("uci get dhcp.lan.dhcp_option 2>/dev/null")),
		ok_count     = ok_count,
		fail_count   = fail_count,
		fail_limit   = uci:get("gateway_switch", "main", "fail_limit") or "2",
		ok_limit     = uci:get("gateway_switch", "main", "ok_limit") or "2",
		probe_dns    = uci:get("gateway_switch", "main", "probe_dns") == "1",
		lease        = uci:get("dhcp", "lan", "leasetime") or "?",
		cron_ok      = M.run("crontab -l 2>/dev/null | grep -q gateway-auto.sh && echo 1 || echo 0"):match("%d") == "1",
		log          = M.run("tail -20 /root/gateway-switch.log 2>/dev/null")
	}
end

return M
