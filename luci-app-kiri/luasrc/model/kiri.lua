module("luci.model.kiri", package.seeall)

local DOCKER = "/usr/bin/docker"
local KIRI   = "/usr/bin/kiri"
local INIT   = "/etc/init.d/kiri"
local SAFE   = "^[%w_%.%-]+$"

local UPDATE_SCRIPT = "/usr/libexec/kiri/luci-update.js"
local UPDATE_STATUS = "/tmp/kiri-update/status.json"

local function sh(cmd)
	return luci.sys.exec(cmd) or ""
end

local function exec_rc(cmd)
	local out = sh(cmd .. ' 2>&1; echo "__RC__$?"')
	local rc = tonumber(out:match("__RC__(%d+)%s*$")) or 255
	local body = out:gsub("__RC__%d+%s*$", "")
	return rc, body
end

local function do_cmd(cmd)
	local rc, out = exec_rc(cmd)
	return rc == 0, out
end

local function esc(s)
	return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

function containers()
	local list = {}
	local out = sh(DOCKER .. " ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}|{{.Ports}}' 2>&1")
	for line in out:gmatch("[^\r\n]+") do
		local id, name, image, status, ports = line:match("^([^|]+)|([^|]+)|([^|]+)|([^|]+)|(.*)$")
		if id and id ~= "" then
			list[#list + 1] = {
				id      = id,
				name    = name,
				image   = image,
				status  = status,
				ports   = ports or "",
				running = (status:sub(1, 2) == "Up"),
			}
		end
	end
	return list
end

function images()
	local list = {}
	local out = sh(DOCKER .. " images --format '{{.ID}}|{{.Repository}}|{{.Tag}}|{{.Size}}' 2>&1")
	for line in out:gmatch("[^\r\n]+") do
		local id, repo, tag, size = line:match("^([^|]+)|([^|]+)|([^|]+)|(.*)$")
		if id and id ~= "" then
			list[#list + 1] = { id = id, repo = repo, tag = tag, size = size }
		end
	end
	return list
end

function engine_text()
	local _, out = exec_rc("timeout 12 " .. KIRI .. " engine status")
	return out
end

function storage_text()
	local _, out = exec_rc("timeout 12 " .. KIRI .. " storage status")
	return out
end

function doctor_text()
	local _, out = exec_rc("timeout 20 " .. KIRI .. " doctor")
	return out
end

function version()
	local _, out = exec_rc(KIRI .. " --version")
	return (out:match("([%d%.]+)") or out:gsub("%s+$", ""))
end

function daemon_running()
	return luci.sys.call("pgrep -f 'kiri daemon' >/dev/null 2>&1") == 0
end

function logs(name, lines)
	if not name or not name:match(SAFE) then
		return "参数不合法"
	end
	lines = tonumber(lines) or 300
	local _, out = exec_rc("timeout 20 " .. DOCKER .. " logs --tail " .. lines .. " " .. name)
	return out
end

-- ---------- 版本更新 ----------

function update_status()
	local f = io.open(UPDATE_STATUS, "r")
	if not f then
		return { state = "idle" }
	end
	local txt = f:read("*a")
	f:close()
	if not txt or txt == "" then
		return { state = "idle" }
	end
	local ok, obj = pcall(require("luci.jsonc").parse, txt)
	if ok and type(obj) == "table" then
		return obj
	end
	return { state = "idle" }
end

function update_running()
	return luci.sys.call("pgrep -f luci-update.js >/dev/null 2>&1") == 0
end

function update_tools_ok()
	return luci.sys.call("command -v /usr/bin/node >/dev/null 2>&1") == 0
end

function update_start(mode)
	mode = (mode == "apply") and "apply" or "check"
	if not update_tools_ok() then
		return false, "未安装 Node.js，无法在线更新（opkg install node）"
	end
	if update_running() then
		return false, "已有更新任务在运行，请稍候"
	end
	os.remove(UPDATE_STATUS)
	sh("mkdir -p /tmp/kiri-update")
	sh("(/usr/bin/node " .. UPDATE_SCRIPT .. " --" .. mode ..
		" >/tmp/kiri-update/run.log 2>&1 </dev/null &) ; echo ok")
	return true, (mode == "apply") and "已开始更新" or "已开始检查"
end

-- ---------- 容器操作 ----------

function run_container(f)
	local image = f.image or ""
	if image == "" or not image:match("^[%w%._%-%/:@]+$") then
		return false, "镜像名不合法"
	end

	local cmd = DOCKER .. " run -d"

	if f.name and f.name ~= "" then
		if not f.name:match(SAFE) then
			return false, "容器名只能包含字母、数字、下划线、点或减号"
		end
		cmd = cmd .. " --name " .. esc(f.name)
	end

	if f.ports and f.ports ~= "" then
		if not f.ports:match("^[%d%.:,%-%a/]+$") then
			return false, "端口格式不合法，示例：8080:80"
		end
		cmd = cmd .. " -p " .. esc(f.ports)
	end

	if f.restart == "always" or f.restart == "unless-stopped" or f.restart == "no" then
		cmd = cmd .. " --restart " .. f.restart
	end

	cmd = cmd .. " " .. esc(image)

	if f.command and f.command ~= "" then
		if f.command:find("[;&|\`$<>\n]") then
			return false, "启动命令含非法字符"
		end
		cmd = cmd .. " " .. f.command
	end

	return do_cmd(cmd)
end

function perform(form)
	local act = form.action or ""

	if act == "engine-restart" then return do_cmd(INIT .. " restart") end
	if act == "engine-stop"    then return do_cmd(INIT .. " stop") end
	if act == "engine-start"   then return do_cmd(INIT .. " start") end
	if act == "prune-stopped"  then return do_cmd(DOCKER .. " container prune -f") end
	if act == "prune-images"   then return do_cmd(DOCKER .. " image prune -f") end
	if act == "run"            then return run_container(form) end

	local t = form.target
	if not t or not t:match(SAFE) then
		return false, "参数不合法"
	end

	if act == "start"   then return do_cmd(DOCKER .. " start "   .. t) end
	if act == "stop"    then return do_cmd(DOCKER .. " stop "    .. t) end
	if act == "restart" then return do_cmd(DOCKER .. " restart " .. t) end
	if act == "remove"  then return do_cmd(DOCKER .. " rm -f "   .. t) end
	if act == "rmi"     then return do_cmd(DOCKER .. " rmi "     .. t) end

	return false, "未知操作"
end
