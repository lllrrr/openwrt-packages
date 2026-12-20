local nixio = require "nixio"

-- 读取自动填报的本机 LAN 网段（由 /etc/init.d/vnt1 启动时探测并写入 auto_localadd）
-- 兼容处理：该值在 uci 中若为列表类型，经 ucode 桥接读回来是表（数组），
-- 直接拼接会报 "attempt to concatenate ... (a table value)"，这里统一取标量再拼接。
local function to_scalar(v)
	if type(v) == "table" then
		if v[1] ~= nil then
			return tostring(v[1])
		end
		if v.value ~= nil then
			return tostring(v.value)
		end
		if v[".value"] ~= nil then
			return tostring(v[".value"])
		end
		return ""
	end
	if v == nil then
		return ""
	end
	return tostring(v)
end

local auto_now = ""
local auto_now_desc = ""
local uci_rd = require("luci.model.uci").cursor()
uci_rd:foreach("vnt1", "vnt-cli", function(sec)
	local v
	if type(sec) == "table" then
		v = sec.auto_localadd
	else
		v = uci_rd:get("vnt1", sec, "auto_localadd")
	end
	v = to_scalar(v)
	if v ~= "" then
		auto_now = v
	end
end)
if auto_now ~= "" then
	auto_now_desc = "<br>" .. translate("当前自动探测到的本机LAN网段：") .. "<b>" .. auto_now .. "</b>" .. translate("（由插件自动写入配置文件，关闭自动填报后立即清除；该网段与组网内其他设备不能相同）")
else
	auto_now_desc = "<br>" .. translate("当前未探测到本机LAN网段（自动填报可能已关闭，或 lan 接口尚未就绪）")
end

m = Map("vnt1")
m.description = translate('vnt是一个简便高效的异地组网、内网穿透工具。<br>官网：<a href="http://rustvnt.com/">rustvnt.com</a>&nbsp;&nbsp;项目地址：<a href="https://github.com/vnt-dev/vnt">github.com/vnt-dev/vnt</a>&nbsp;&nbsp;安卓端、GUI：<a href="https://github.com/lmq8267/VntApp">VntApp</a>&nbsp;&nbsp;<a href="http://qm.qq.com/cgi-bin/qm/qr?_wv=1027&k=o3Rr9xUWwAAnV9TkU_Nyj3yHNLs9k5F5&authKey=l1FKvqk7%2F256SK%2FHrw0PUhs%2Bar%2BtKYx0pLb7aiwBN9%2BKBCY8sOzWWEqtl4pdXAT7&noverify=0&group_code=1034868233">QQ群</a>')

-- vnt-cli
m:section(SimpleSection).template  = "vnt1/vnt_status"

s = m:section(TypedSection, "vnt-cli", translate("vnt-cli 客户端设置"))
s.anonymous = true

s:tab("general", translate("基本设置"))
s:tab("privacy", translate("高级设置"))
s:tab("infos", translate("连接信息"))
s:tab("watchdog", translate("看门狗设置"))

switch = s:taboption("general",Flag, "enabled", translate("Enable"))
switch.rmempty = false

btncq = s:taboption("general", Button, "btncq", translate("重启"))
btncq.inputtitle = translate("重启")
btncq.description = translate("在没有修改参数的情况下快速重新启动一次")
btncq.inputstyle = "apply"
btncq:depends("enabled", "1")
btncq.write = function()
  os.execute("/etc/init.d/vnt1 restart ")
end

token = s:taboption("general", Value, "token", translate("Token"),
	translate("这是必填项！一个虚拟局域网的标识，连接同一服务器时，使用相同token的客户端设备才会组成一个局域网（这是 -k 参数）"))
token.optional = false
token.password = true
token.placeholder = "test"
token.datatype = "string"
token.maxlength = 63
token.minlength = 1
token.validate = function(self, value, section)
    if value and #value >= 1 and #value <= 63 then
        return value
    else
        return nil, translate("Token为必填项，可填1至63位字符")
    end
end
switch.write = function(self, section, value)
    if value == "1" then
        token.rmempty = false
    else
        token.rmempty = true
    end
    return Flag.write(self, section, value)
end

mode = s:taboption("general",ListValue, "mode", translate("接口模式"),
	translate("动态分配将由服务器随机分配一个未使用的ip地址，重启程序可能导致ip变化，建议手动指定ip并指定设备ID"))
mode:value("dhcp",translate("动态分配"))
mode:value("static",translate("手动指定"))

ipaddr = s:taboption("general",Value, "ipaddr", translate("接口IP地址"),
	translate("每个vnt-cli客户端的接口IP不能相同"))
ipaddr.optional = false
ipaddr.datatype = "ip4addr"
ipaddr.placeholder = "10.26.0.5"
ipaddr:depends("mode", "static")

desvice_id = s:taboption("general",Value, "desvice_id", translate("设备ID"),
	translate("每台设备的唯一标识，注意不要重复，每个vnt-cli客户端的设备ID不能相同"))
desvice_id.placeholder = "5"

localadd = s:taboption("general",DynamicList, "localadd", translate("本地网段"),
	translate("每个vnt-cli客户端的内网lan网段不能相同，例如本机lanIP为192.168.1.1则填 192.168.1.0/24 ") .. auto_now_desc)
localadd.placeholder = "192.168.1.0/24"

auto_lan = s:taboption("general",Flag, "auto_lan", translate("自动填报本机LAN网段"),
	translate("默认开启：每次启动自动读取本机 LAN 网段并作为本地网段上报，各设备局域网地址不同时刷同一固件即可自动组网；若与组网内其他设备的 LAN 网段相同会发生冲突，可关闭本项或修改 LAN 地址"))
auto_lan.default = "1"
auto_lan.rmempty = false
-- 注意：不要覆盖 cfgvalue。
-- LuCI 的 CBI 选项对象只把选项名存在 self.option（没有 self.cfg 字段），
-- 原先写的 self.map:get(section, self.cfg) 实际等于 self.map:get(section, nil)，
-- 会命中 Map.get 的“取整段配置”分支返回整张选项表，
-- 于是 Flag 拿到表后永远不等于 "1"，勾选框永远显示为未勾选（写入却是正常的）。
-- 这里交给 Flag 自身的 cfgvalue 处理即可：
-- uci 有值时用 uci 值，缺省时回落到 default（"1"），配合 rmempty=false 正常写 0/1。

peeradd = s:taboption("general",DynamicList, "peeradd", translate("对端网段"),
	translate("格式为对端的lanIP网段加英文，对端的接口IP，例如对端lanIP为192.168.2.1接口IP10.26.0.3则填192.168.2.0/24,10.26.0.3"))
peeradd.placeholder = "192.168.2.0/24,10.26.0.3"

forward = s:taboption("general",Flag, "forward", translate("启用IP转发"),
	translate("内置的IP代理较为简单，而且一般来说直接使用网卡NAT转发性能会更高,所以默认开启IP转发关闭内置的ip代理"))
forward.rmempty = false

allow_wg = s:taboption("general",Flag, "allow_wg", translate("允许WireGuard接入"),
	translate("由于WireGuard是来自vnts转发的，如果vnts不受信任，这将会有安全隐患，所以默认不允许WireGuard流量访问本机"))
allow_wg.rmempty = false

log = s:taboption("general",Flag, "log", translate("启用日志"),
	translate("运行日志在/tmp/vnt1.log,可在上方客户端日志查看"))
log.rmempty = false

clibin = s:taboption("privacy", Value, "clibin", translate("vnt-cli程序路径"),
	translate("自定义vnt-cli的存放路径，请填写完整的路径及名称"))
clibin.placeholder = "/usr/bin/vnt-cli"

vntshost = s:taboption("privacy", Value, "vntshost", translate("vnts服务器地址"),
	translate("相同的服务器，相同token的设备才会组成一个局域网<br>协议支持使用tcp://和ws://和wss://,默认为udp://"))
vntshost.placeholder = "tcp://域名:端口"

vntdns = s:taboption("privacy",DynamicList, "vntdns", translate("DNS服务器"),
	translate("指定DNS服务器地址,可使用多个dns,不指定时使用系统解析"))
vntdns.placeholder = "8.8.8.8:53"

stunhost = s:taboption("privacy",DynamicList, "stunhost", translate("stun服务器地址"),
	translate("使用stun服务探测客户端NAT类型，不同类型有不同的打洞策略，最多三个，超过将被忽略<br>已内置谷歌 QQ 可不填，一些<a href='https://github.com/heiher/natmap/issues/18#issue-1580804352' target='_blank'>免费stun服务器</a>"))
stunhost.placeholder = "stun.qq.com:3478"

local model = nixio.fs.readfile("/proc/device-tree/model") or ""
local hostname = nixio.fs.readfile("/proc/sys/kernel/hostname") or ""
model = model:gsub("\n", "")
hostname = hostname:gsub("\n", "")
local device_name = (model ~= "" and model) or (hostname ~= "" and hostname) or "OpenWrt"
device_name = device_name:gsub(" ", "_")
desvice_name = s:taboption("privacy", Value, "desvice_name", translate("设备名称"),
    translate("本机设备名称，方便区分不同设备"))
desvice_name.placeholder = device_name
desvice_name.default = device_name

tunname = s:taboption("privacy",Value, "tunname", translate("虚拟网卡名称"),
	translate("自定义虚拟网卡的名称，在多开时虚拟网卡名称不能相同，默认为 vnt-tun"))
tunname.placeholder = "vnt-tun"

relay = s:taboption("privacy",ListValue, "relay", translate("传输模式"),
	translate("自动:根据当前网络环境，自动选择由服务器或客户端转发还是客户端之间直连<br>转发:仅中继转发，会禁止打洞/p2p直连，只使用服务器或客户端转发<br>p2p:仅直连模式，会禁止网络数据从服务器/客户端转发，只会使用服务器转发控制包<br>在网络环境很差时，不使用p2p只使用服务器中继转发效果可能更好（可以配合服务器的tcp协议一起使用）<br>tcp直连需要指定监听port，且防火墙需要放行第一个端口，才有几率tcp-p2p"))
relay:value("自动")
relay:value("转发")
relay:value("P2P")

client_port = s:taboption("privacy", Value, "client_port", translate("本地监听端口"),
	translate("取值0~65535，指定本地监听的端口组，多个端口使用英文逗号分隔,多个端口可以分摊流量，增加并发，tcp会监听端口组的第一个端口，用于tcp直连<br>例1：12345,12346,12347 表示udp监听12345、12346、12347这三个端口，tcp监听12345端口<br>例2：0,0 表示udp监听两个未使用的端口，tcp监听一个未使用的端口"))
client_port.placeholder = "0,0"

mapping = s:taboption("privacy",DynamicList, "mapping", translate("端口映射"),
	translate("端口映射,可以设置多个映射地址，例如 udp:0.0.0.0:80-10.26.0.10:80 和 tcp:0.0.0.0:80-10.26.0.11:81 <br>表示将本地udp 80端口的数据转发到10.26.0.10:80，将本地tcp 80端口的数据转发到10.26.0.11:81，转发的目的地址可以使用域名+端口"))
mapping.placeholder = "tcp:0.0.0.0:80-10.26.0.10:80"

mtu = s:taboption("privacy",Value, "mtu", translate("MTU"),
	translate("设置虚拟网卡的mtu值，大多数情况下（留空）使用默认值效率会更高，也可根据实际情况进行微调，默认值：不加密1450，加密1410"))
mtu.datatype = "range(1,1500)"
mtu.placeholder = "1300"

punch = s:taboption("privacy",ListValue, "punch", translate("打洞模式"),
	translate("选择只使用ipv4打洞或者只使用ipv6打洞，all都会使用,ipv6相对于ipv4速率可能会有所降低，ipv6更容易打通直连"))
punch:value("all",translate("都使用"))
punch:value("ipv4",translate("仅ipv4-tcp/udp"))
punch:value("ipv6",translate("仅ipv6-tcp/udp"))
punch:value("ipv4-tcp",translate("仅ipv4-tcp"))
punch:value("ipv6-tcp",translate("仅ipv6-tcp"))
punch:value("ipv4-udp",translate("仅ipv4-udp"))
punch:value("ipv6-udp",translate("仅ipv6-udp"))

comp = s:taboption("privacy",ListValue, "comp", translate("启用压缩"),
	translate("启用压缩，默认仅支持lz4压缩，开启压缩后，如果数据包长度大于等于128，则会使用压缩，否则还是会按原数据发送<br>也支持zstd压缩，但是需要确认程序编译时是否添加支持zstd否则无法启动！编译参数--features zstd<br>如果宽度速度比较慢，可以考虑使用高级别的压缩"))
comp:value("OFF",translate("关闭"))
comp:value("lz4")
comp:value("zstd")
comp.default = "OFF"

passmode = s:taboption("privacy",ListValue, "passmode", translate("加密模式"),
	translate("默认off不加密，通常情况aes_gcm安全性高、aes_ecb性能更好，在低性能设备上aes_ecb、chacha20、chacha20_poly1305、xor速度最快<br>注意：xor为数据混淆，并不是一种强大的加密算法，易被破解，因此不适合用于真正的加密需求<br>同一局域网内所有设备的加密模式必须一致"))
passmode:value("off",translate("不加密"))
passmode:value("aes_ecb")
passmode:value("sm4_cbc")
passmode:value("aes_cbc")
passmode:value("aes_gcm")
passmode:value("chacha20")
passmode:value("chacha20_poly1305")
passmode:value("xor")
passmode.default = "off"

key = s:taboption("privacy",Value, "key", translate("加密密钥"),
	translate("先开启上方的加密模式再填写密钥才能生效（模式即 --model，密钥即 -w），二者必须同时设置；同一局域网内所有设备的模式与密钥都要完全相同，否则彼此无法通信。服务端无法解密这类数据(包括中继转发数据)。注意 xor 模式不能与“启用数据指纹校验”同时使用，否则客户端无法启动"))
key.placeholder = "wodemima"
key.password = true
key:depends("passmode", "aes_ecb")
key:depends("passmode", "sm4_cbc")
key:depends("passmode", "aes_cbc")
key:depends("passmode", "aes_gcm")
key:depends("passmode", "chacha20")
key:depends("passmode", "chacha20_poly1305")
key:depends("passmode", "xor")

local sys = require("luci.sys")

local_dev = s:taboption("privacy", ListValue, "local_dev", translate("绑定出口网卡"),
    translate("指定作为流量出口的网卡"))
local_dev.optional = false

-- 添加空白值作为默认选项
local_dev:value("", translate("不绑定"))

-- 获取通过 ifconfig 列出的网卡接口
local ifaces = sys.exec("ifconfig | grep -E '^[a-zA-Z0-9]+' | awk -F':' '{print $1}' | awk '{print $1}'")
for iface in string.gmatch(ifaces, "%S+") do
    -- 使用 ip 命令获取网卡的 IP 地址
    local ip_addr = sys.exec("ifconfig " .. iface .. " | grep 'inet ' | awk '{print $2}'")
    ip_addr = ip_addr:gsub("%s+", "")  -- 去除回车和空白字符
    
    -- 如果没有找到 IP 地址，则继续下一个网卡
    if ip_addr ~= "" then
        -- 将网卡名作为值，IP地址作为显示名称
        local_dev:value(iface, iface .. " (" .. ip_addr .. ")")
    end
end

serverw = s:taboption("privacy",Flag, "serverw", translate("启用服务端客户端加密"),
	translate("用服务端通信的数据加密，采用rsa+aes256gcm加密客户端和服务端之间通信的数据，可以避免token泄漏、中间人攻击，<br>上面的加密模式是客户端与客户端之间加密，这是服务器和客户端之间的加密，不是一个性质，无需选择加密模式"))
serverw.rmempty = false

finger = s:taboption("privacy",Flag, "finger", translate("启用数据指纹校验"),
	translate("开启数据指纹校验，可增加安全性，如果服务端开启指纹校验，则客户端也必须开启，开启会损耗一部分性能。<br>注意：默认情况下服务端不会对中转的数据做校验，如果要对中转的数据做校验，则需要客户端、服务端都开启此参数"))
finger.rmempty = false

first_latency = s:taboption("privacy",Flag, "first_latency", translate("启用优化传输"),
	translate("启用后优先使用低延迟通道，默认情况下优先使用p2p通道，某些情况下可能p2p比客户端中继延迟更高，可启用此参数进行优化传输"))
first_latency.rmempty = false

disable_stats = s:taboption("privacy",Flag, "disable_stats", translate("启用流量统计"),
	translate("记录vnt使用的流量统计信息"))
disable_stats.rmempty = false

vnt_forward = s:taboption("privacy",MultiValue, "vnt_forward", translate("访问控制"),
	translate("设置不同网络区域之间的流量允许规则"))
vnt_forward:value("vntfwlan", translate("允许从虚拟网络 VNT 到局域网 lan 的流量"))
vnt_forward:value("vntfwwan", translate("允许从虚拟网络 VNT 到广域网 wan 的流量"))
vnt_forward:value("lanfwvnt", translate("允许从局域网 lan 到虚拟网络 VNT 的流量"))
vnt_forward:value("wanfwvnt", translate("允许从广域网 wan 到虚拟网络 VNT 的流量"))
vnt_forward.default = "vntfwlan vntfwwan lanfwvnt"
vnt_forward.rmempty = true

-- 原插件的“通断检测”（check / checkip / checktime）已合并进下方的看门狗：
-- 选择“ping 检测”方式即等价于原通断检测，并额外支持阈值、冷却、指数退避等设置，
-- 因此不再单独提供“通断检测”界面。
watchdog = s:taboption("watchdog",Flag, "watchdog", translate("看门狗（断线自动重连）"),
	translate("启用后定时检测 vnt-cli 的连接状态，发现掉线时自动重启客户端，可解决 vnts 服务端重启后客户端卡在 Connecting、无法自动重连的问题<br>原版本的“通断检测”已并入本看门狗：选择“ping 检测”方式即可获得原有的 ping 检测能力，并额外支持连续失败次数、重启后冷却、指数退避、外网不可达时跳过等设置"))
watchdog.rmempty = false

wd_method = s:taboption("watchdog",ListValue, "wd_method", translate("检测方式"),
	translate("连接状态：读取 vnt-cli --info 的 Connection status，非 Connected 即视为掉线（推荐，最贴合服务端重启导致的掉线）<br>ping 检测：ping 下方指定的目标，可填多个，只要有一个可达即视为正常（等价于原版“通断检测”，并升级了可调参数）<br>两者兼顾：任一异常即视为掉线"))
wd_method:value("status", translate("连接状态"))
wd_method:value("ping", translate("ping 检测"))
wd_method:value("both", translate("两者兼顾"))
wd_method.default = "status"
wd_method:depends("watchdog", "1")

wd_interval = s:taboption("watchdog",ListValue, "wd_interval", translate("检测间隔 (秒)"))
for _, wdt in ipairs({30, 60, 90, 120, 180, 300, 600}) do
	wd_interval:value(wdt)
end
wd_interval.default = "60"
wd_interval:depends("watchdog", "1")

wd_threshold = s:taboption("watchdog",ListValue, "wd_threshold", translate("连续失败次数"),
	translate("连续检测失败达到该次数才重启客户端，避免网络抖动造成误重启"))
for wdn = 1, 10 do
	wd_threshold:value(wdn)
end
wd_threshold.default = "2"
wd_threshold:depends("watchdog", "1")

wd_cooldown = s:taboption("watchdog",ListValue, "wd_cooldown", translate("重启后冷却 (秒)"),
	translate("重启客户端后等待一段时间再继续检测，给重新连接留出时间"))
for _, wdt in ipairs({15, 30, 60, 120}) do
	wd_cooldown:value(wdt)
end
wd_cooldown.default = "30"
wd_cooldown:depends("watchdog", "1")

wd_backoff = s:taboption("watchdog",Flag, "wd_backoff", translate("指数退避"),
	translate("启用后，连续检测异常时检测间隔按 2 倍递增，达到“退避上限”后封顶；连接恢复正常后立即复位为基础间隔。例如基础间隔 60 秒、上限 960 秒时，间隔依次为 60 → 120 → 240 → 480 → 960 秒"))
wd_backoff.rmempty = false
wd_backoff.default = "1"
wd_backoff:depends("watchdog", "1")

wd_interval_max = s:taboption("watchdog",ListValue, "wd_interval_max", translate("退避上限 (秒)"),
	translate("指数退避时检测间隔的最大值，达到该值后不再增大"))
for _, wdt in ipairs({120, 240, 480, 960, 1800, 3600}) do
	wd_interval_max:value(wdt)
end
wd_interval_max.default = "960"
wd_interval_max:depends("watchdog", "1")
wd_interval_max:depends("wd_backoff", "1")

wd_target = s:taboption("watchdog",DynamicList, "wd_target", translate("ping 检测目标"),
	translate("选择“ping 检测”或“两者兼顾”时生效，留空则自动使用虚拟网关；填写必须确保可 ping 通，否则会反复重启"))
wd_target.datatype = "ip4addr"
wd_target.rmempty = true
wd_target:depends("wd_method", "ping")
wd_target:depends("wd_method", "both")

wd_ping_count = s:taboption("watchdog",ListValue, "wd_ping_count", translate("ping 包数"),
	translate("ping 检测方式下，每轮对每个目标发送的 ICMP 包数量"))
for _, wdc in ipairs({1, 2, 3, 5}) do
	wd_ping_count:value(wdc)
end
wd_ping_count.default = "2"
wd_ping_count:depends("wd_method", "ping")
wd_ping_count:depends("wd_method", "both")

wd_ping_timeout = s:taboption("watchdog",ListValue, "wd_ping_timeout", translate("ping 超时 (秒)"),
	translate("ping 检测方式下，单次 ping 的最长等待时间"))
for _, wdt in ipairs({2, 4, 6, 10}) do
	wd_ping_timeout:value(wdt)
end
wd_ping_timeout.default = "4"
wd_ping_timeout:depends("wd_method", "ping")
wd_ping_timeout:depends("wd_method", "both")

wd_ping_netcheck = s:taboption("watchdog",Flag, "wd_ping_netcheck", translate("外网不可达时跳过重启"),
	translate("开启后，ping 目标全部不可达时会先确认外网是否可达；若外网也不可达（多半是本机断网），则本轮跳过、不重启客户端，避免断网期间反复重启"))
wd_ping_netcheck.rmempty = false
wd_ping_netcheck.default = "1"
wd_ping_netcheck:depends("wd_method", "ping")
wd_ping_netcheck:depends("wd_method", "both")

cmdmode = s:taboption("infos",ListValue, "cmdmode", translate(""))
cmdmode:value("原版")
cmdmode:value("表格式")

local process_status = luci.sys.exec("ps | grep vnt-cli | grep -v grep")

vnt_info = s:taboption("infos", Button, "vnt_info" )
vnt_info.rawhtml = true
vnt_info:depends("cmdmode", "表格式")
vnt_info.template = "vnt1/vnt_info"

btn1 = s:taboption("infos", Button, "btn1")
btn1.inputtitle = translate("本机设备信息")
btn1.description = translate("点击按钮刷新，查看当前设备信息")
btn1.inputstyle = "apply"
btn1:depends("cmdmode", "原版")
btn1.write = function()
if process_status ~= "" then
   luci.sys.call("$(uci -q get vnt1.@vnt-cli[0].clibin) --info >/tmp/vnt1-cli_info")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_info")
end
end

btn1info = s:taboption("infos", DummyValue, "btn1info")
btn1info.rawhtml = true
btn1info:depends("cmdmode", "原版")
btn1info.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_info") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

vnt_all = s:taboption("infos", Button, "vnt_all" )
vnt_all.rawhtml = true
vnt_all:depends("cmdmode", "表格式")
vnt_all.template = "vnt1/vnt_all"

btn2 = s:taboption("infos", Button, "btn2")
btn2.inputtitle = translate("所有设备信息")
btn2.description = translate("点击按钮刷新，查看所有设备详细信息")
btn2.inputstyle = "apply"
btn2:depends("cmdmode", "原版")
btn2.write = function()
if process_status ~= "" then
    luci.sys.call("$(uci -q get vnt1.@vnt-cli[0].clibin) --all >/tmp/vnt1-cli_all")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_all")
end
end

btn2all = s:taboption("infos", DummyValue, "btn2all")
btn2all.rawhtml = true
btn2all:depends("cmdmode", "原版")
btn2all.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_all") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

vnt_list = s:taboption("infos", Button, "vnt_list" )
vnt_list.rawhtml = true
vnt_list:depends("cmdmode", "表格式")
vnt_list.template = "vnt1/vnt_list"

btn3 = s:taboption("infos", Button, "btn3")
btn3.inputtitle = translate("所有设备列表")
btn3.description = translate("点击按钮刷新，查看所有设备列表")
btn3.inputstyle = "apply"
btn3:depends("cmdmode", "原版")
btn3.write = function()
if process_status ~= "" then
    luci.sys.call("$(uci -q get vnt1.@vnt-cli[0].clibin) --list >/tmp/vnt1-cli_list")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_list")
end
end

btn3list = s:taboption("infos", DummyValue, "btn3list")
btn3list.rawhtml = true
btn3list:depends("cmdmode", "原版")
btn3list.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_list") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

vnt_route = s:taboption("infos", Button, "vnt_route" )
vnt_route.rawhtml = true
vnt_route:depends("cmdmode", "表格式")
vnt_route.template = "vnt1/vnt_route"

btn4 = s:taboption("infos", Button, "btn4")
btn4.inputtitle = translate("路由转发信息")
btn4.description = translate("点击按钮刷新，查看本机路由转发路径")
btn4.inputstyle = "apply"
btn4:depends("cmdmode", "原版")
btn4.write = function()
if process_status ~= "" then
    luci.sys.call("$(uci -q get vnt1.@vnt-cli[0].clibin) --route >/tmp/vnt1-cli_route")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_route")
end
end

btn4route = s:taboption("infos", DummyValue, "btn4route")
btn4route.rawhtml = true
btn4route:depends("cmdmode", "原版")
btn4route.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_route") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

btnchart = s:taboption("infos", Button, "btnchart")
btnchart.inputtitle = translate("设备流量统计")
btnchart.description = translate("点击按钮刷新，查看所有设备流量统计")
btnchart.inputstyle = "apply"
btnchart:depends({ cmdmode = "原版", disable_stats = "1" })
btnchart.write = function()
if process_status ~= "" then
    luci.sys.call("$(uci -q get vnt1.@vnt-cli[0].clibin) --chart_a >/tmp/vnt1-cli_chart")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_chart")
end
end

btn4chart = s:taboption("infos", DummyValue, "btn4chart")
btn4chart.rawhtml = true
btn4chart:depends("cmdmode", "原版")
btn4chart.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_chart") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

vnt_cmd = s:taboption("infos", Button, "vnt_cmd" )
vnt_cmd.rawhtml = true
vnt_cmd:depends("cmdmode", "表格式")
vnt_cmd.template = "vnt1/vnt_cmd"

btn5 = s:taboption("infos", Button, "btn5")
btn5.inputtitle = translate("本机启动参数")
btn5.description = translate("点击按钮刷新，查看本机完整启动参数")
btn5.inputstyle = "apply"
btn5:depends("cmdmode", "原版")
btn5.write = function()
if process_status ~= "" then
    luci.sys.call("echo $(cat /proc/$(pidof vnt-cli)/cmdline | awk '{print $1}') >/tmp/vnt1-cli_cmd")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1-cli_cmd")
end
end

btn5cmd = s:taboption("infos", DummyValue, "btn5cmd")
btn5cmd.rawhtml = true
btn5cmd:depends("cmdmode", "原版")
btn5cmd.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1-cli_cmd") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

-- vnts
s = m:section(TypedSection, "vnts", translate("vnts服务器设置"))
s.anonymous = true

s:tab("gen", translate("基本设置"))
s:tab("pri", translate("高级设置"))

switch = s:taboption("gen", Flag, "enabled", translate("Enable"))
switch.rmempty = false

btnscq = s:taboption("gen", Button, "btncqs", translate("重启"))
btnscq.inputtitle = translate("重启")
btnscq.description = translate("在没有修改参数的情况下快速重新启动一次")
btnscq.inputstyle = "apply"
btnscq:depends("enabled", "1")
btnscq.write = function()
  os.execute("/etc/init.d/vnt1 restart ")
end

server_port = s:taboption("gen",Value, "server_port", translate("本地监听端口"))
server_port.datatype = "port"
server_port.optional = false
server_port.placeholder = "29872"


white_Token = s:taboption("gen",DynamicList, "white_Token", translate("Token白名单"),
	translate("填写后将只能指定的token才能连接此服务器，留空则没有限制，所有token都可以连接此服务端"))

subnet = s:taboption("gen",Value, "subnet", translate("指定DHCP网关"),
	translate("分配给vnt-cli客户端的接口IP网段"))
subnet.datatype = "ip4addr"
subnet.placeholder = "10.10.0.1"

servern_netmask = s:taboption("gen",Value, "servern_netmask", translate("指定子网掩码"))
servern_netmask.placeholder = "255.255.255.0"

web = s:taboption("gen",Flag, "web", translate("启用WEB管理"),
	translate("WEB管理界面，图形化显示所有客户端详情"))
web.rmempty = false

web_port = s:taboption("gen",Value, "web_port", translate("WEB端口"))
web_port.datatype = "port"
web_port:depends("web", "1")
web_port.placeholder = "29870"

webuser = s:taboption("gen", Value, "webuser", translate("帐号"),
	translate("WEB管理界面的登录用户名"))
webuser.placeholder = "admin"
webuser:depends("web", "1")
webuser.password = true

webpass = s:taboption("gen", Value, "webpass", translate("密码"),
	translate("WEB管理界面的登录密码"))
webpass.placeholder = "admin"
webpass:depends("web", "1")
webpass.password = true

web_wan = s:taboption("gen",Flag, "web_wan", translate("允许外网访问WEB管理"),
	translate("启用后外网可访问WEB管理界面，开启后账号和密码务必设置复杂一些，定期更换，防止泄露"))
web_wan.rmempty = false
web_wan:depends("web", "1")

logs = s:taboption("gen",Flag, "logs", translate("启用日志"),
	translate("运行日志在/tmp/vnt1s.log，可在上方服务端日志查看"))
logs.rmempty = false

vntsbin = s:taboption("pri",Value, "vntsbin", translate("vnts程序路径"),
	translate("自定义vnts的存放路径，请填写完整的路径及名称"))
vntsbin.placeholder = "/usr/bin/vnts"

sfinger = s:taboption("pri",Flag, "sfinger", translate("启用数据指纹校验"),
	translate("开启后只会转发指纹正确的客户端数据包，增强安全性，这会损失一部分性能,如果服务端开启指纹校验，则客户端也必须开启。<br>注意：默认情况下服务端不会对中转的数据做校验，如果要对中转的数据做校验，则需要客户端、服务端都开启此参数"))
sfinger.rmempty = false

public_key = s:taboption("pri",TextValue, "public_key", translate("public公钥"),
	translate("服务端密钥在程序同目录/key里,可以替换成自定义的密钥对<br>修改服务端密钥后，客户端要重启才能正常链接(修改密钥后无法自动重连)"))
public_key.rows = 3
public_key.wrap = "off"
public_key.cfgvalue = function(self, section)
    return nixio.fs.readfile("/tmp/vnt1s_key/public_key.pem") or ""
end
public_key.write = function(self, section, value)
    nixio.fs.writefile("/tmp/vnt1s_key/public_key.pem", value:gsub("\r\n", "\n"))
end

private_key = s:taboption("pri",TextValue, "private_key", translate("private私钥"),
	translate("服务端密钥在程序同目录/key里,可以替换成自定义的密钥对<br>修改服务端密钥后，客户端要重启才能正常链接(修改密钥后无法自动重连)<br>服务端密钥用于加密客户端和服务端之间传输的数据(使用rsa+aes256gcm加密)<br>可以防止token被中间人窃取，如果客户端显示的密钥指纹和服务端的不一致，<br>则表示可能有中间人攻击"))
private_key.rows = 3
private_key.wrap = "off"
private_key.cfgvalue = function(self, section)
    return nixio.fs.readfile("/tmp/vnt1s_key/private_key.pem") or ""
end
private_key.write = function(self, section, value)
    nixio.fs.writefile("/tmp/vnt1s_key/private_key.pem", value:gsub("\r\n", "\n"))
end

local vnts_status = luci.sys.exec("ps | grep vnts | grep -v grep")
btn6 = s:taboption("pri", Button, "btn6")
btn6.inputtitle = translate("本机启动参数")
btn6.description = translate("点击按钮刷新，查看本机完整启动参数")
btn6.inputstyle = "apply"
btn6:depends("enabled", "1")
btn6.write = function()
if vnts_status ~= "" then
   luci.sys.call("echo $(cat /proc/$(pidof vnts)/cmdline | awk '{print $1}') >/tmp/vnt1s_cmd")
else
    luci.sys.call("echo '错误：程序未运行！请启动程序后重新点击刷新' >/tmp/vnt1s_cmd")
end
end

btn6cmd = s:taboption("pri", DummyValue, "btn6cmd")
btn6cmd.rawhtml = true
btn6cmd:depends("enabled", "1")
btn6cmd.cfgvalue = function(self, section)
    local content = nixio.fs.readfile("/tmp/vnt1s_cmd") or ""
    return string.format("<pre>%s</pre>", luci.util.pcdata(content))
end

return m
