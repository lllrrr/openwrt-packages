-- -*- coding: utf-8 -*-
--
-- luci-app-vnt2-web 控制器
--   /admin/vpn/vnt2                 页面：状态 + 版本选择/上传 + 启停 + 后台入口 + 防火墙
--   /admin/vpn/vnt2/ctrl            启停 / 开机自启 动作
--   /admin/vpn/vnt2/upload          浏览器上传（单个程序文件，或上游整包 zip）
--   /admin/vpn/vnt2/switch          切换 vnt2_web | vnt2_web_mini
--   /admin/vpn/vnt2/token           重新生成网页后台的固定令牌
--   /admin/vpn/vnt2/fw              保存并应用 / 清除防火墙放行规则
--
--   所有动作都用 call(...) 注册、由页面的原生表单 POST 触发；控制器处理完
--   就 http.redirect 回本页并在顶部显示一句结果。这条提交路径在该固件上
--   是通的，不要改成前端 fetch 异步提交。
--
module("luci.controller.vnt2", package.seeall)

local http = require "luci.http"
local disp = require "luci.dispatcher"
local sys  = require "luci.sys"
local fs   = require "nixio.fs"

local PROG_DIR     = "/usr/bin"
local TMP_UP       = "/tmp/vnt2_web.upload"
local INSTALL_LOG  = "/tmp/vnt2.install.log"
local INIT         = "/etc/init.d/vnt2"
local INSTALLER    = "/usr/libexec/vnt2web/install-bin.sh"
local FIREWALL     = "/usr/libexec/vnt2web/firewall.sh"
local TOKEN_FILE   = "/etc/vnt2/token"
local DEFAULT_PROG = "vnt2_web"
-- 上传表单里文件域的字段名（vnt2.htm 中 <input type="file" name="binary" />）
local UPLOAD_FIELD = "binary"

-- 允许管理的程序名白名单（避免拼接路径时被注入）
local PROGS = { "vnt2_web", "vnt2_web_mini" }

-- 防火墙开关项；同名勾选框在页面上出现，用于保存
local FW_BOOLS = { "fw_manage", "fw_vnt_to_lan", "fw_lan_to_vnt", "fw_vnt_to_wan", "fw_wan_to_vnt" }

local function valid_prog(name)
	for _, p in ipairs(PROGS) do
		if name == p then return true end
	end
	return false
end

local function prog_path(name)
	return PROG_DIR .. "/" .. name
end

-- 当前选中的程序：读 UCI，缺失或非法时回落到默认值
local function current_prog()
	local p = (sys.exec("uci -q get vnt2.main.prog 2>/dev/null") or ""):gsub("%s", "")
	if valid_prog(p) then return p end
	return DEFAULT_PROG
end

function index()
	-- 菜单始终显示：这样才能在还没装程序文件时进入页面上传
	-- 上级菜单是「VPN」：固件里已有 VPN 菜单时并入其中，没有则由这一行新建出来
	entry({"admin", "vpn"}, firstchild(), _("VPN"), 60).dependent = false

	entry({"admin", "vpn", "vnt2"}, template("vnt2"), _("VNT2 Client"), 60)
	entry({"admin", "vpn", "vnt2", "ctrl"},   call("action_ctrl"))
	entry({"admin", "vpn", "vnt2", "upload"}, call("action_upload"))
	entry({"admin", "vpn", "vnt2", "switch"}, call("action_switch"))
	entry({"admin", "vpn", "vnt2", "token"},  call("action_token"))
	entry({"admin", "vpn", "vnt2", "fw"},     call("action_fw"))
end

local function back(msg)
	http.redirect(disp.build_url("admin", "vpn", "vnt2") .. "?msg=" .. http.urlencode(msg or ""))
end

-- 记录当前选中的程序，供 init 脚本启动时使用
local function set_prog(name)
	sys.call(string.format("uci -q set vnt2.main.prog='%s' && uci -q commit vnt2", name))
end

-- 把 /tmp 里已收到的文件装到指定程序名。
--   单个程序文件与上游整包 zip 都交给 install-bin.sh：它自己认文件头，
--   zip 只解出需要的那一个成员，其余成员不落盘。
--   退出码与提示语都由脚本给出，这里原样带回页面。
local function install_bin(name)
	if not fs.access(TMP_UP) then
		return false, "没有收到上传的文件"
	end

	local st = fs.stat(TMP_UP)
	if not st or (st.size or 0) < 1024 then
		fs.remove(TMP_UP)
		return false, "文件过小，可能不是有效的程序文件或压缩包"
	end

	local rc = sys.call(string.format("%s '%s' '%s' >%s 2>&1", INSTALLER, TMP_UP, name, INSTALL_LOG))

	-- 脚本自己会删掉上传的临时文件；这里再兜一次，防止它提前退出没清干净
	fs.remove(TMP_UP)

	if rc == 0 then
		return true
	end

	local msg = (fs.readfile(INSTALL_LOG) or ""):gsub("\n", " ")
	msg = msg:gsub("^%s+", ""):gsub("%s+$", "")
	return false, (msg ~= "" and msg) or "安装失败（退出码 " .. tostring(rc) .. "）"
end

function action_ctrl()
	local op = http.formvalue("op")
	local cmd

	if op == "start" then
		cmd = INIT .. " start"
	elseif op == "stop" then
		cmd = INIT .. " stop"
	elseif op == "restart" then
		cmd = INIT .. " restart"
	elseif op == "enable" then
		cmd = INIT .. " enable"
	elseif op == "disable" then
		cmd = INIT .. " disable"
	end

	if cmd then
		sys.call(cmd .. " >/dev/null 2>&1")
	end

	back("操作已执行")
end

-- “切换到…”：目标版本由页面传入（以“当前正在运行的版本”为准算出）。
-- 不要求上传文件，但目标版本的程序文件必须已安装。
function action_switch()
	local target = http.formvalue("target") or ""
	if not valid_prog(target) then
		local cur = current_prog()
		target = DEFAULT_PROG
		for _, p in ipairs(PROGS) do
			if p ~= cur then target = p end
		end
	end

	if not fs.access(prog_path(target)) then
		back("未发现 " .. prog_path(target) .. "，请先上传该版本的程序文件")
		return
	end

	set_prog(target)
	sys.call(INIT .. " restart >/dev/null 2>&1")
	back("已切换到 " .. target .. "，服务已重启")
end

-- 更换网页后台的固定令牌：重新生成 24 位字母数字并重启服务。
--   令牌在进程命令行里以明文传给 vnt2_web，换一个能避免它一直被看到；
--   换完之后旧的后台链接立刻失效，页面会把新链接显示出来。
function action_token()
	-- 取 256 字节随机源再筛出 24 个字母数字：源太短时可能筛不够 24 个
	local newtok = (sys.exec("head -c 256 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c 24") or ""):gsub("%s", "")
	if #newtok < 24 then
		back("生成令牌失败，请重试")
		return
	end

	local fh = io.open(TOKEN_FILE, "w")
	if not fh then
		back("无法写入 " .. TOKEN_FILE)
		return
	end
	fh:write(newtok .. "\n")
	fh:close()

	sys.call("chmod 600 " .. TOKEN_FILE .. " 2>/dev/null")
	sys.call(INIT .. " restart >/dev/null 2>&1")

	back("令牌已更换并重启服务，新链接已显示在页面上（旧链接已失效）")
end

-- 防火墙放行：保存五个开关与设备选择器，再调用 firewall.sh 应用。
--   勾选框不被勾选时浏览器不会提交它，因此这里按“提交了就是 1”处理。
function action_fw()
	if (http.formvalue("act") or "") == "clear" then
		sys.call(FIREWALL .. " clear >/dev/null 2>&1")
		back("防火墙放行规则已清除（VNT2 区域与相关转发已删除）")
		return
	end

	for _, k in ipairs(FW_BOOLS) do
		local v = http.formvalue(k) and "1" or "0"
		local cur = (sys.exec("uci -q get vnt2.main." .. k .. " 2>/dev/null") or ""):gsub("%s", "")
		if cur ~= v then
			sys.call(string.format("uci -q set vnt2.main.%s='%s'", k, v))
		end
	end

	-- 设备选择器：只留字母数字与 + * . _ - 空格，避免把特殊字符写进 UCI
	local dev = http.formvalue("fw_device") or ""
	dev = dev:gsub("[^%w%+%*%.%-_ ]", ""):gsub("^%s+", ""):gsub("%s+$", "")
	if dev ~= "" then
		sys.call(string.format("uci -q set vnt2.main.fw_device='%s'", dev))
	end

	sys.call("uci -q commit vnt2")
	sys.call(FIREWALL .. " apply >/dev/null 2>&1")

	back("防火墙设置已保存并应用")
end

function action_upload()
	local fp
	local got = false
	local werr

	-- 注意：setfilehandler 必须放在函数体最前面，且随后要调用一次 formvalue，
	--       否则上传解析不会被触发
	http.setfilehandler(function(meta, chunk, eof)
		-- 只有文件域的内容才写进临时文件：排在文件域后面的普通字段
		--（例如提交按钮）同样会走这个回调，会把刚收到的文件整段覆盖掉
		if meta and meta.name and meta.name ~= UPLOAD_FIELD then
			return
		end
		if not fp then
			fp = io.open(TMP_UP, "wb")
			if not fp then
				werr = "无法在 /tmp 创建临时文件（存储空间不足？）"
				return
			end
		end
		if chunk then fp:write(chunk) end
		if eof then
			fp:close()
			fp = nil
			got = true
		end
	end)

	-- 第一次 formvalue 会触发整个请求体解析（包含上面的文件）
	local prog = http.formvalue("prog") or ""
	if not valid_prog(prog) then prog = current_prog() end

	-- 上传前预留空间（MB）：只接受 1..5，其它值忽略。与上传同一个表单提交，
	-- 先存下来再调安装脚本，脚本据此做剩余空间预检。
	local reserve = http.formvalue("reserve") or ""
	if reserve == "1" or reserve == "2" or reserve == "3" or reserve == "4" or reserve == "5" then
		sys.call(string.format("uci -q set vnt2.main.reserve_mb='%s' && uci -q commit vnt2", reserve))
	end

	if werr then
		back(werr)
		return
	end

	if not got then
		back("没有收到上传的文件，请重新选择一个程序文件或上游整包 zip")
		return
	end

	local ok, msg = install_bin(prog)
	if ok then
		set_prog(prog)
		sys.call(INIT .. " restart >/dev/null 2>&1")
		back("上传成功，已安装到 " .. prog_path(prog) .. " 并重启服务")
	else
		back(msg)
	end
end
