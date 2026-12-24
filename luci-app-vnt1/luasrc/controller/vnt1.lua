
module("luci.controller.vnt1", package.seeall)

----------------------------------------------------------------------------
-- 版本号读取辅助
--   原写法把版本号缓存在 /tmp/vnt1.tag，再用 shell 的 [ -s ] 判断缓存是否可用。
--   [ -s ] 只看“文件大小不为 0”，而一个只含换行符的空值文件大小为 1 字节，
--   同样满足 -s。于是当第一次读取时二进制还没就绪（刚装好插件、客户端尚未启动
--   或程序还在下载），写进缓存的空值就会被永久当成有效值，页面上的“当前版本”
--   再也刷新不出来。这里改为按“内容是不是版本号”判断；取不到值时清掉缓存，
--   下一轮重新探测，避免落在一个空值上。
--   现在缓存进一步记成“版本|程序路径|程序身份(大小,mtime)”：
--     · 探测顺序是“正在运行的程序(/proc/<pid>/exe) -> 配置里的路径 -> 默认路径”，
--       所以页面显示的是设备上真正在跑的那一份，而不是配置里写的路径；
--     · 缓存只在程序路径与身份都对得上时才复用，程序被换成别的构建、或被
--       /tmp 里的旧副本覆盖后，缓存立即失效并重新探测，不会再长期显示旧版本号。
----------------------------------------------------------------------------

-- 去空白并校验；只接受形如 1.2.16 / v1.2.16 的版本号，空值和“？”等占位符返回 nil
local function clean_ver(v)
	if not v then return nil end
	v = tostring(v):gsub("%s", "")
	if not v:match("^v?%d+%.%d+") then return nil end
	v = v:gsub("[^%w%.%-]", "")
	if v == "" then return nil end
	return v
end

-- 把路径里可能干扰 shell 拼接的字符挡掉；不合法就返回 nil（视为该候选不可用）
local function safe_bin(p)
	p = tostring(p or ""):gsub("%s", "")
	if p == "" or not p:match("^/") then return nil end
	if p:match("['\"`$;&|<>()[%]]") then return nil end
	return p
end

-- 程序身份：大小+mtime。缓存里记的是"哪个文件的哪个版本"，
-- 文件被替换（重装、被旧副本覆盖）后身份必变，缓存随之失效，
-- 页面就不会再被一个对不上号的旧版本值长期占住。
local function bin_ident(path)
	path = safe_bin(path)
	if not path then return nil end
	local nixio = require "nixio"
	local st = nixio.fs.stat(path)
	if type(st) == "table" and st.size then
		return tostring(st.size) .. "," .. tostring(st.mtime or "-")
	end
	-- nixio 取不到时退到 stat(1)，再退到只看大小（busybox 一定有 wc）
	local sys = require "luci.sys"
	local out = sys.exec("stat -c '%s,%Y' '" .. path .. "' 2>/dev/null") or ""
	out = out:gsub("%s", "")
	if out:match("^%d+,%d") then return out end
	out = sys.exec("wc -c < '" .. path .. "' 2>/dev/null") or ""
	out = out:gsub("%s", "")
	if out:match("^%d+$") then return "s" .. out end
	return nil
end

-- 正在运行的那个程序的真实路径：从 /proc/<pid>/exe 解析出来。
-- 页面上显示的必须是设备上真正在跑的那一份，而不是配置里写的路径——
-- 例如配置写 /usr/bin/vnt-cli、实际跑着 /tmp/vnt-cli 里的旧副本时，
-- 只有这个路径能看出来。
local function run_bin(pname)
	pname = tostring(pname or ""):gsub("[^%w%._%-]", "")
	if pname == "" then return nil end
	local sys = require "luci.sys"
	local nixio = require "nixio"
	local pid = (sys.exec("pidof " .. pname .. " 2>/dev/null") or ""):match("%d+")
	if not pid then return nil end
	local out = safe_bin(sys.exec("readlink -f /proc/" .. pid .. "/exe 2>/dev/null"))
	if out and nixio.fs.access(out) then return out end
	return nil
end

-- 读取版本缓存：内容为"版本|程序路径|程序身份"，三项齐全才算有效缓存；
-- 只有版本号的旧格式、以及空值，一律当作无缓存，交给下一轮重新探测。
local function read_ver_cache(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local c = f:read("*all") or ""
	f:close()
	local v, b, i = c:match("^(%S+)|(%S*)|(%S*)")
	if not v or not b or b == "" or not i or i == "" then return nil end
	v = clean_ver(v)
	if not v then return nil end
	return { ver = v, bin = b, ident = i }
end

-- 探测某个二进制的版本号；flags 由调用方指定尝试顺序（客户端用 -h，服务端用 -V）
local function probe_ver(bin, flags)
	local sys = require "luci.sys"
	bin = safe_bin(bin)
	if not bin then return nil end
	-- 二进制不存在或无执行权限时直接放弃，不产生空缓存
	if sys.call("test -x '" .. bin .. "'") ~= 0 then return nil end
	for _, flag in ipairs(flags) do
		local out = sys.exec(bin .. " " .. flag .. " 2>&1") or ""
		-- 1) 帮助/版本输出里的 version 行，如 version:1.2.16
		for line in out:gmatch("[^\r\n]+") do
			local m = line:match("[vV]ersion[:：]%s*(%S+)")
			if m then
				local v = clean_ver(m)
				if v then return v end
			end
		end
		-- 2) 整行就是一个版本号，如 1.2.16
		for line in out:gmatch("[^\r\n]+") do
			local m = line:match("^%s*v?%d+%.%d+[%w%.%-]*%s*$")
			if m then
				local v = clean_ver(m)
				if v then return v end
			end
		end
		-- 3) 兜底：输出里形如 1.2.16 的独立词
		for tok in out:gmatch("%S+") do
			if tok:match("^v?%d+%.%d+[%w%.%-]*$") then
				local v = clean_ver(tok)
				if v then return v end
			end
		end
	end
	return nil
end

-- 取版本号：
--   1) 缓存里记的"程序路径+身份"与现在第一个要探测的程序对得上 -> 直接用缓存；
--   2) 否则按"正在运行的程序 -> 配置里的路径 -> 常见默认路径"顺序重新探测，
--      结果连程序身份一起写回缓存（下一次就不用再执行程序了）；
--   3) 都探测不到就清掉缓存并返回"未知"。
local function get_ver(cache, pname, bin, flags, altbins)
	local sys = require "luci.sys"
	local cands = {}
	local function push(p)
		p = safe_bin(p)
		if not p then return end
		for _, x in ipairs(cands) do if x == p then return end end
		table.insert(cands, p)
	end
	push(run_bin(pname))
	push(bin)
	for _, b in ipairs(altbins or {}) do push(b) end
	local c = read_ver_cache(cache)
	if c and cands[1] and c.bin == cands[1] then
		local id = bin_ident(cands[1])
		if id and id == c.ident then return c.ver end
	end
	for _, b in ipairs(cands) do
		local v = probe_ver(b, flags)
		if v then
			local id = bin_ident(b)
			if id then
				sys.call("printf '%s' '" .. v .. "|" .. b .. "|" .. id .. "' > " .. cache)
			else
				sys.call("rm -f '" .. cache .. "'")
			end
			return v
		end
	end
	sys.call("rm -f '" .. cache .. "'")
	return "未知"
end

-- 读取“已安装包”的版本号（带 release），这与二进制自己报的版本号不是一回事：
--   opkg 系统（24.10 及更早）形如 1.2.16-10
--   apk 系统（25.12 起）形如 1.2.16-r10
-- 依次查三处：
--   1) /usr/lib/opkg/info/<包名>.control —— opkg 安装时保留的控制文件
--   2) /usr/lib/opkg/status             —— opkg 的已安装数据库（包名与版本各占一行）
--   3) /lib/apk/db/installed            —— apk 的已安装数据库（P: 包名 / V: 版本）
-- 都查不到就返回 nil（例如程序是手动拷进去的、或系统用了别的包管理器）。
local function get_pkg_ver(pkg)
	if not pkg then return nil end
	pkg = tostring(pkg):gsub("[^%w%._%-]", "")
	if pkg == "" then return nil end
	local f, c

	f = io.open("/usr/lib/opkg/info/" .. pkg .. ".control", "r")
	if f then
		c = f:read("*all") or ""
		f:close()
		local m = c:match("Version:%s*([^%s\r\n]+)")
		if m and m ~= "" then return m end
	end

	f = io.open("/usr/lib/opkg/status", "r")
	if f then
		c = f:read("*all") or ""
		f:close()
		local cur
		for line in c:gmatch("[^\r\n]+") do
			local n = line:match("^Package:%s*(%S+)")
			if n then cur = n end
			local v = line:match("^Version:%s*(%S+)")
			if v and cur == pkg then return v end
		end
	end

	f = io.open("/lib/apk/db/installed", "r")
	if f then
		c = f:read("*all") or ""
		f:close()
		local cur
		for line in c:gmatch("[^\r\n]+") do
			local n = line:match("^P:(%S+)")
			if n then cur = n end
			local v = line:match("^V:(%S+)")
			if v and cur == pkg then return v end
		end
	end

	return nil
end

function index()
	if not nixio.fs.access("/etc/config/vnt1") then
		return
	end
	
 entry({"admin", "vpn", "vnt1"}, alias("admin", "vpn", "vnt1", "vnt1"),_("VNT"), 44).dependent = true
	entry({"admin", "vpn", "vnt1", "vnt1"}, cbi("vnt1"),_("VNT"), 45).leaf = true
	entry({"admin", "vpn",  "vnt1",  "vnt1_log"}, form("vnt1_log"),_("客户端日志"), 46).leaf = true
	entry({"admin", "vpn", "vnt1", "get_log"}, call("get_log")).leaf = true
	entry({"admin", "vpn", "vnt1", "clear_log"}, call("clear_log")).leaf = true
	entry({"admin", "vpn", "vnt1", "vnt1_log2"}, form("vnt1_log2"),_("服务端日志"), 47).leaf = true
	entry({"admin", "vpn", "vnt1", "get_log2"}, call("get_log2")).leaf = true
	entry({"admin", "vpn", "vnt1", "clear_log2"}, call("clear_log2")).leaf = true
	entry({"admin", "vpn", "vnt1", "status"}, call("act_status")).leaf = true
	entry({"admin", "vpn", "vnt1", "vnt_info"}, call("vnt_info")).leaf = true
        entry({"admin", "vpn", "vnt1", "vnt_all"}, call("vnt_all")).leaf = true
        entry({"admin", "vpn", "vnt1", "vnt_list"}, call("vnt_list")).leaf = true
        entry({"admin", "vpn", "vnt1", "vnt_route"}, call("vnt_route")).leaf = true
        entry({"admin", "vpn", "vnt1", "vnt_cmd"}, call("vnt_cmd")).leaf = true
end


function act_status()
	local e = {}
	local sys  = require "luci.sys"
	local uci  = require "luci.model.uci".cursor()
	local port = tonumber(uci:get_first("vnt1", "vnts", "web_port"))
        e.port = (port or 29870)
	local web = tonumber(uci:get_first("vnt1", "vnts", "web"))
        e.web = (web or 0)
	e.crunning = luci.sys.call("pgrep vnt-cli >/dev/null") == 0
	e.srunning = luci.sys.call("pgrep vnts >/dev/null") == 0
	e.wdrunning = luci.sys.call("pgrep -f vnt1-watchdog >/dev/null") == 0
	-- 本机上报的网段被服务端忽略(与组网内其他节点网段冲突，或被管理员在后台停用)时，
	-- 在页面上给出提示：数据取自 vnt-cli --info 的 "Ignored subnets" 行。
	-- 该行只有打过子网补丁的客户端才会输出；输出形如 192.168.1.0/24 [10.26.0.5]，
	-- 方括号内是占用同一网段的对端虚拟IP(管理员手动停用时没有)。
	-- 页面上每 3 秒轮询一次本接口，这里加 30 秒文件缓存，避免频繁执行命令。
	e.ignored = ""
	if e.crunning then
		local bin = uci:get_first("vnt1", "vnt-cli", "clibin")
		bin = bin and tostring(bin) or ""
		bin = bin:gsub("[^%w%._/%-]", "")
		-- clibin 未配置时回落到默认路径，否则永远读不到冲突状态；
		-- 程序在内存里运行(/tmp/vnt-cli)时优先用实际在跑的那个。
		if bin == "" then
			bin = "/usr/bin/vnt-cli"
		end
		if not nixio.fs.access(bin) and nixio.fs.access("/tmp/vnt-cli") then
			bin = "/tmp/vnt-cli"
		end
		if bin ~= "" and nixio.fs.access(bin) then
			local cache = "/tmp/vnt1_ignored.cache"
			local now = os.time()
			local hit = false
			local cached = nixio.fs.readfile(cache)
			if cached then
				local t, v = cached:match("^(%d+)|(.*)$")
				if t and tonumber(t) and now - tonumber(t) < 30 then
					e.ignored = v or ""
					hit = true
				end
			end
			if not hit then
				local out
				if luci.sys.call("command -v timeout >/dev/null 2>&1") == 0 then
					out = luci.sys.exec("timeout 3 '" .. bin .. "' --info 2>&1")
				else
					out = luci.sys.exec("'" .. bin .. "' --info 2>&1")
				end
				out = out or ""
				-- 去掉终端颜色转义，避免污染匹配结果
				out = out:gsub("\27%[[%d;]*m", "")
				e.ignored = out:match("[Ii]gnored subnets:%s*([^\r\n]*)") or ""
				e.ignored = e.ignored:gsub("^%s+", ""):gsub("%s+$", "")
				-- 兜底：客户端若是不输出该行的较早版本，运行日志里仍会记录同一条信息
				--（需要在插件里打开“日志”开关）。取日志末尾最近一条，不误取更早的记录。
				if e.ignored == "" then
					local logtxt = luci.sys.exec("tail -c 4096 /tmp/vnt1-cli.log 2>/dev/null") or ""
					local last = nil
					for item in logtxt:gmatch("服务端已忽略：%[([^%]]*)%]") do
						last = item
					end
					if last and last ~= "" then
						last = last:gsub('"', ""):gsub("'", "")
						e.ignored = last:gsub("^%s+", ""):gsub("%s+$", "")
					end
				end
				nixio.fs.writefile(cache, now .. "|" .. e.ignored)
			end
		end
	end
	local tagfile = io.open("/tmp/vnt1_time", "r")
        if tagfile then
	local tagcontent = tagfile:read("*all")
	tagfile:close()
	if tagcontent and tagcontent ~= "" then
        os.execute("start_time=$(cat /tmp/vnt1_time) && time=$(($(date +%s)-start_time)) && day=$((time/86400)) && [ $day -eq 0 ] && day='' || day=${day}天 && time=$(date -u -d @${time} +'%H小时%M分%S秒') && echo $day $time > /tmp/command_vnt1 2>&1")
        local command_output_file = io.open("/tmp/command_vnt1", "r")
        if command_output_file then
            e.vntsta = command_output_file:read("*all")
            command_output_file:close()
        end
	end
	end
        local command2 = io.popen('test ! -z "`pidof vnt-cli`" && (top -b -n1 | grep -E "$(pidof vnt-cli)" 2>/dev/null | grep -v grep | awk \'{for (i=1;i<=NF;i++) {if ($i ~ /vnt-cli/) break; else cpu=i}} END {print $cpu}\')')
	e.vntcpu = command2:read("*all")
	command2:close()
        local command3 = io.popen("test ! -z `pidof vnt-cli` && (cat /proc/$(pidof vnt-cli | awk '{print $NF}')/status | grep -w VmRSS | awk '{printf \"%.2f MB\", $2/1024}')")
	e.vntram = command3:read("*all")
	command3:close()
	local stagfile = io.open("/tmp/vnt1s_time", "r")
	if stagfile then
	local stagcontent = stagfile:read("*all")
	stagfile:close()
	if stagcontent and stagcontent ~= "" then
        os.execute("start_time=$(cat /tmp/vnt1s_time) && time=$(($(date +%s)-start_time)) && day=$((time/86400)) && [ $day -eq 0 ] && day='' || day=${day}天 && time=$(date -u -d @${time} +'%H小时%M分%S秒') && echo $day $time > /tmp/command_vnt11s 2>&1")
        local command_output_file2 = io.open("/tmp/command_vnt11s", "r")
        if command_output_file2 then
            e.vntsta2 = command_output_file2:read("*all")
            command_output_file2:close()
	end
	end
	end
        local command5 = io.popen('test ! -z "`pidof vnts`" && (top -b -n1 | grep -E "$(pidof vnts)" 2>/dev/null | grep -v grep | awk \'{for (i=1;i<=NF;i++) {if ($i ~ /vnts/) break; else cpu=i}} END {print $cpu}\')')
	e.vntscpu = command5:read("*all")
	command5:close()
        local command6 = io.popen("test ! -z `pidof vnts` && (cat /proc/$(pidof vnts | awk '{print $NF}')/status | grep -w VmRSS | awk '{printf \"%.2f MB\", $2/1024}')")
	e.vntsram = command6:read("*all")
	command6:close()
	-- 插件自身的版本号(带 release)：opkg 为 1.2.16-10、apk 为 1.2.16-r10。
	-- 插件版本与 vnt-cli / 服务端的版本各自独立，这里给的是“插件包”的版本。
	e.selfver = get_pkg_ver("luci-app-vnt1") or ""
	-- 已安装的 vnt-cli 包版本(带 release)：二进制自己报的版本号里没有 release，
	-- 从包数据库取，页面上与“当前版本”并排显示，便于区分装的是哪一个修订包。
	e.vntpkg = get_pkg_ver("vnt-cli") or ""
	e.vnttag = get_ver("/tmp/vnt1.tag", "vnt-cli", uci:get_first("vnt1", "vnt-cli", "clibin"), {"-h", "--version", "-V"}, {"/usr/bin/vnt-cli"})
	-- 正在运行的那一份程序的实际路径，以及"装的是哪个包、跑的是哪个版本"是否一致。
	-- 装了新包但设备上仍跑着旧程序时（打进去的二进制没按新源码重新编译、或者配置路径
	-- 被 /tmp 里的旧副本覆盖），只看"安装包版本"会误以为程序也升级了，这里直接点出来。
	e.vntrunbin = e.crunning and (run_bin("vnt-cli") or "") or ""
	e.vntverwarn = ""
	if e.crunning and e.vntpkg ~= "" and e.vnttag ~= "" and e.vnttag ~= "未知" then
		local pkgbase = e.vntpkg:match("^([%w%.]+)")
		if pkgbase and pkgbase ~= e.vnttag then
			e.vntverwarn = "运行中的程序版本 " .. e.vnttag .. " 与安装包版本 " .. e.vntpkg
				.. " 不一致（当前运行 " .. (e.vntrunbin ~= "" and e.vntrunbin or "路径未知")
				.. "）：通常是打包用的二进制没有按新源码重新编译，或该路径被旧副本覆盖"
		end
	end
	e.vntstag = get_ver("/tmp/vnt1s.tag", "vnts", uci:get_first("vnt1", "vnts", "vntsbin"), {"-V", "--version", "-h"}, {"/usr/bin/vnts"})

	luci.http.prepare_content("application/json")
	luci.http.write_json(e)
end

function get_log()
    local log = ""
    local files = {"/tmp/vnt1-cli.log"}
    for i, file in ipairs(files) do
        if luci.sys.call("[ -f '" .. file .. "' ]") == 0 then
            log = log .. luci.sys.exec("cat " .. file)
        end
    end
    luci.http.write(log)
end

function clear_log()
	luci.sys.call("rm -rf /tmp/vnt1-cli*.log")
end

function get_log2()
	local log2 = ""
    local files = {"/tmp/vnt1s.log"}
    for i, file in ipairs(files) do
        if luci.sys.call("[ -f '" .. file .. "' ]") == 0 then
            log2 = log2 .. luci.sys.exec("cat " .. file)
        end
    end
    luci.http.write(log2)
end

function clear_log2()
	luci.sys.call("rm -rf /tmp/vnt1s*.log")
end

function vnt_info()
  os.execute("rm -rf /tmp/vnt1-cli_info")
  local info = luci.sys.exec("$(uci -q get vnt1.@vnt-cli[0].clibin) --info 2>&1")
  info = info:gsub("Connection status", "连接状态")
  info = info:gsub("Virtual ip", "虚拟IP")
  info = info:gsub("Virtual gateway", "虚拟网关")
  info = info:gsub("Virtual netmask", "虚拟网络掩码")
  info = info:gsub("NAT type", "NAT类型")
  info = info:gsub("Relay server", "服务器地址")
  info = info:gsub("Public ips", "外网IP")
  info = info:gsub("Local addr", "WAN口IP")
  info = info:gsub("Ignored subnets", "<font color='#FF0000'><em><b><br>冲突子网(服务端已忽略)：</em></b></font>")

  -- 本机设备ID：由启动脚本按本机 LAN 网卡 MAC 自动生成并写入 uci（形如 mac-aabbccddeeff），
  -- 页面不再提供修改入口，改由“本机设备信息”里只读展示，显示在“设备名称”的下一行
  local devid = luci.sys.exec("uci -q get vnt1.@vnt-cli[0].desvice_id 2>/dev/null"):gsub("%s+", "")
  if devid ~= "" then
    info = info:gsub("(Name[^\r\n]*\n)", "%1" .. "设备ID：" .. devid .. "<font color='#999999'>（自动生成）</font>\n", 1)
  end

  luci.http.prepare_content("application/json")
  luci.http.write_json({ info = info, devid = devid })
end

function vnt_all()
  os.execute("rm -rf /tmp/vnt1-cli_all")
  local all = luci.sys.exec("$(uci -q get vnt1.@vnt-cli[0].clibin) --all 2>&1")
  all = all:gsub("Virtual Ip", "虚拟IP")
  all = all:gsub("NAT Type", "NAT类型")
  all = all:gsub("Public Ips", "外网IP")
  all = all:gsub("Local Ip", "WAN口IP")
  local rows = {} 
  for line in all:gmatch("[^\r\n]+") do
    local cols = {} 
    for col in line:gmatch("%S+") do
      table.insert(cols, col)
    end
    table.insert(rows, cols) 
  end

 local html_table = "<table>"
for i, row in ipairs(rows) do
  html_table = html_table .. "<tr>"
  for j, col in ipairs(row) do
 
    local colors = {"#FFA500", "#800000", "#0000FF", "#3CB371", "#00BFFF", "#DAA520", "#48D1CC", "#6600CC", "#2F4F4F"}
    local color = colors[(j % 9) + 1] 
    html_table = html_table .. "<td><font color='" .. color .. "'>" .. col .. "</font></td>"
  end
  html_table = html_table .. "</tr>"
end
html_all = html_table .. "</table>"

  luci.http.prepare_content("application/json")
  luci.http.write_json({ all = html_all })
end

function vnt_route()
 os.execute("rm -rf /tmp/vnt1-cli_route")
  local route = luci.sys.exec("$(uci -q get vnt1.@vnt-cli[0].clibin) --route 2>&1")
  route = route:gsub("Next Hop", "下一跳地址")
  route = route:gsub("Interface", "连接地址")
  local rows = {} 
  for line in route:gmatch("[^\r\n]+") do
    local cols = {} 
    for col in line:gmatch("%S+") do
      table.insert(cols, col)
    end
    table.insert(rows, cols) 
  end

 local html_table = "<table>"
for i, row in ipairs(rows) do
  html_table = html_table .. "<tr>"
  for j, col in ipairs(row) do
 
    local colors = {"#FFA500", "#800000", "#0000FF", "#3CB371", "#00BFFF"}
    local color = colors[(j % 5) + 1] 
    html_table = html_table .. "<td><font color='" .. color .. "'>" .. col .. "</font></td>"
  end
  html_table = html_table .. "</tr>"
end
html_route = html_table .. "</table>"

  luci.http.prepare_content("application/json")
  luci.http.write_json({ route = html_route })
end

function vnt_list()
 os.execute("rm -rf /tmp/vnt1-cli_list")
  local list = luci.sys.exec("$(uci -q get vnt1.@vnt-cli[0].clibin) --list 2>&1")
  list = list:gsub("Virtual Ip", "虚拟IP")
  local rows = {} 
  for line in list:gmatch("[^\r\n]+") do
    local cols = {} 
    for col in line:gmatch("%S+") do
      table.insert(cols, col)
    end
    table.insert(rows, cols) 
  end

 local html_table = "<table>"
for i, row in ipairs(rows) do
  html_table = html_table .. "<tr>"
  for j, col in ipairs(row) do
 
    local colors = {"#FFA500", "#800000", "#0000FF", "#3CB371", "#00BFFF"} 
    local color = colors[(j % 5) + 1] 
    html_table = html_table .. "<td><font color='" .. color .. "'>" .. col .. "</font></td>"
  end
  html_table = html_table .. "</tr>"
end
html_table = html_table .. "</table>"

  luci.http.prepare_content("application/json")
  luci.http.write_json({ list = html_table })
end

function vnt_cmd()
  os.execute("rm -rf /tmp/vnt1*_cmd")
  local html_cmd= luci.sys.exec("echo $(cat /proc/$(pidof vnt-cli)/cmdline | awk '{print $1}') 2>&1")
  html_cmd = html_cmd:gsub("--no", "-不")
  html_cmd = html_cmd:gsub("--dns", "dns服务")
  html_cmd = html_cmd:gsub("--ip", "--地址")
  html_cmd = html_cmd:gsub("--nic", "网卡名")
  html_cmd = html_cmd:gsub("--use", "直连")
  html_cmd = html_cmd:gsub("-channel", "方式")
  luci.http.prepare_content("application/json")
  luci.http.write_json({ cmd = html_cmd })
end
