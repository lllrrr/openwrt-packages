'use strict';
'require view';
'require poll';
'require rpc';
'require fs';
'require uci';
'require validation';

/*
 * Lusion — dashboard view (admin/lusion/overview)
 * Read-only: board info, interfaces, traffic (via /proc/net/dev), CPU
 * (/proc/stat), memory (/proc/meminfo), temperature (/sys/class/thermal),
 * conntrack, DHCP leases and the optional PON optical module.
 */

var callBoard = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });
var callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
var callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
var callDevices = rpc.declare({ object: 'network.device', method: 'status', expect: { '': {} } });
var callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
var callHostHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
var callWired = rpc.declare({ object: 'luci.vantage', method: 'wired', expect: { '': {} } });
var callStaticIpGet = rpc.declare({ object: 'luci.lusion', method: 'static_ip_get', params: [ 'mac' ], expect: { '': {} } });
var callStaticIpSave = rpc.declare({ object: 'luci.lusion', method: 'static_ip_save', params: [ 'mac', 'action', 'ip', 'name' ], expect: { '': {} } });
var callClientLimitSettings = rpc.declare({ object: 'luci.lusion', method: 'client_limits_get', expect: { '': {} } });
var callSetClientLimit = rpc.declare({ object: 'luci.lusion', method: 'client_limits_set', params: [ 'mac', 'upload_bytes_per_sec', 'download_bytes_per_sec', 'connections' ], expect: { '': {} } });
var callStockClientLimitSettings = rpc.declare({ object: 'luci.client-limits', method: 'settings', expect: { '': {} } });
var callStockSetClientLimit = rpc.declare({ object: 'luci.client-limits', method: 'set', params: [ 'mac', 'upload_bytes_per_sec', 'download_bytes_per_sec', 'connections' ], expect: { '': {} } });
var callHomeLayoutSave = rpc.declare({ object: 'luci.lusion', method: 'home_layout_save', params: [ 'order', 'widths' ], expect: { '': {} } });
var callOverviewSnapshot = rpc.declare({ object: 'luci.lusion-overview', method: 'snapshot', expect: { '': {} } });

var CARD_KEY = 'lusion-cards-collapsed';
var HOME_ORDER = [ 'path', 'traffic', 'resources', 'clients', 'waninfo', 'pon', 'wifi', 'ports' ];
var HOME_WIDTHS = { path: 12, traffic: 8, resources: 4, clients: 8, waninfo: 4, pon: 8, wifi: 4, ports: 12 };
var HOME_WIDTH_VALUES = [ 12, 8, 4 ];
var MAX_SAMPLES = 300;      /* 300 × 3 s = 15 minutes */
var POLL_SECONDS = 3;

/* ---------- English UI localization ---------- */
/* The dashboard is rendered from hard-coded zh-CN templates, unlike the LuCI
 * menu which uses the firmware translation catalog. When LuCI is switched to
 * a non-Chinese language, translate the rendered dashboard text and tooltips
 * in place so the whole page follows the selected interface language. */
var UI_EN = !/^zh/i.test(String(document.documentElement.getAttribute('lang') || 'zh'));

var UI_EN_MAP = {
	'自定义布局': 'Customize layout',
	'编辑布局': 'Edit layout',
	'拖动卡片调整顺序': 'Drag cards to reorder',
	'顶部概览与 KPI 固定 · 拖动排序 · 点击「整行 / 宽 / 窄」切换宽度': 'Hero and KPIs are fixed · drag to reorder · click Full / Wide / Narrow to resize',
	'拖动排序 · 松手自动保存': 'Drag to reorder · changes save on drop',
	'整行': 'Full',
	'宽': 'Wide',
	'窄': 'Narrow',
	'卡片宽度': 'Card width',
	'占满整行': 'Full row',
	'宽 2/3': 'Two-thirds width',
	'窄 1/3': 'One-third width',
	'重置默认': 'Reset default',
	'完成': 'Done',
	'固定': 'Pinned',
	'拖动排序': 'Drag to reorder',
	'确定恢复首页默认布局吗？': 'Restore the default home layout?',
	'布局已保存': 'Layout saved',
	'保存失败：': 'Save failed: ',
	'网络路径': 'Network path',
	'网关 → 本机 → 下游设备': 'Gateway → This router → Downstream devices',
	'实时流量': 'Real-time traffic',
	'时间范围': 'Time range',
	'15分钟': '15 min',
	'今日': 'Today',
	'7天': '7 days',
	'路由器状态': 'Router status',
	'客户端': 'Clients',
	'上网信息': 'Internet info',
	'拨号时长': 'Dial-up uptime',
	'物理接口': 'Physical ports',
	'收起或展开': 'Collapse or expand',
	'展开': 'Expand',
	'收起': 'Collapse',
	'网络正常': 'Network up',
	'网络未连接': 'Network disconnected',
	'运行时间': 'Uptime',
	'设备运行时间': 'Device uptime',
	'运行': 'Uptime',
	'运行 --': 'Uptime --',
	'WAN 实际接收速率': 'WAN actual RX rate',
	'上联接口实际接收速率': 'Uplink actual RX rate',
	'下载速率': 'Download rate',
	'上传速率': 'Upload rate',
	'WAN 实际发送速率': 'WAN actual TX rate',
	'上联接口实际发送速率': 'Uplink actual TX rate',
	'连接数': 'Connections',
	'在线终端': 'Online clients',
	'台': 'clients',
	'内存': 'Memory',
	'存储': 'Storage',
	'(空间不足)': '(low space)',
	'温度': 'Temp',
	'此设备未提供温度': 'Temperature unavailable',
	'卸载': 'Offload',
	'条': '',
	'CPU 总占用': 'Total CPU usage',
	'NPU 硬件卸载流 · flowtable hw': 'NPU offload details',
	'查看 NPU 卸载详情': 'View NPU offload details',
	'开': 'On',
	'关': 'Off',
	'未开启': 'Disabled',
	'NPU 硬件加速': 'NPU hardware acceleration',
	'NSS 硬件加速': 'NSS hardware acceleration',
	'NSS 加速连接': 'NSS offloaded connections',
	'实时指标': 'Live metrics',
	'硬件转发已生效': 'Hardware forwarding active',
	'当前未启用': 'Not enabled',
	'硬件卸载流': 'Hardware-offloaded flows',
	'软件转发流': 'Software-forwarded flows',
	'切换显示 Flow 数量': 'Switch to Flow count',
	'切换显示硬件卸载数量': 'Switch to hardware offload count',
	'流表连接总数': 'Total flowtable connections',
	'NPU 频率': 'NPU frequency',
	'当前 PPU 频率': 'Current PPU clock',
	'NPU 时钟频率': 'NPU clock',
	'CPU 占用率': 'CPU usage',
	'实时更新': 'Live',
	'每 3 秒刷新；卸载数为流表硬件卸载条数，FLOW 为流表连接总数。': 'Refreshes every 3 s; Offload is the flowtable hardware-offloaded count, FLOW is the total flowtable connections.',
	'网络设置': 'Network settings',
	'静态 IP 绑定': 'Static IP binding',
	'客户端限速': 'Client rate limit',
	'未绑定': 'Not bound',
	'绑定': 'Bind',
	'解绑': 'Unbind',
	'设置': 'Set',
	'读取中…': 'Loading…',
	'暂不可用': 'Unavailable',
	'不限': 'Unlimited',
	'绑定静态 IP': 'Bind static IP',
	'当前 IP 地址': 'Current IP address',
	'当前分配方式': 'Current assignment',
	'DHCP 动态': 'DHCP dynamic',
	'静态绑定': 'Static binding',
	'静态 IP 地址': 'Static IP address',
	'仅支持 IPv4，需在 LAN 网段内，且不能与网关或其他设备冲突。': 'IPv4 only. The address must be inside the LAN subnet and must not conflict with the gateway or another device.',
	'保存后会写入路由器 DHCP 静态租约，在设备下次续租或重连时生效，不会修改备注名。': 'Saving writes a DHCP static lease on the router. It takes effect on the device’s next lease renewal or reconnect and does not change its alias.',
	'保存绑定': 'Save binding',
	'设置客户端限速': 'Set client rate limit',
	'下载速度': 'Download speed',
	'上传速度': 'Upload speed',
	'0 = 不限速': '0 = unlimited',
	'最大 1250000 KB/s': 'Up to 1250000 KB/s',
	'按线速计费': 'Metered at line rate',
	'限速直接下发到 ZTE NPU；共用同一转发 MAC 的下级设备会共享这份限速额度。': 'Limits are programmed directly into the ZTE NPU; downstream devices sharing the same forwarding MAC share the quota.',
	'保存限速': 'Save limit',
	'请输入有效的 IPv4 地址': 'Enter a valid IPv4 address',
	'请输入 0～1250000 KB/s 的数值': 'Enter a value from 0 to 1250000 KB/s',
	'非零限速最小约 5.6 KB/s': 'The smallest non-zero limit is about 5.6 KB/s',
	'静态 IP 已保存，设备下次续租或重连后生效': 'Static IP saved; it takes effect on the next lease renewal or reconnect',
	'静态 IP 未变化': 'Static IP unchanged',
	'已取消静态 IP 绑定，设备将恢复动态获取': 'Static IP binding removed; the device will use DHCP again',
	'客户端限速已保存': 'Client rate limit saved',
	'已取消客户端限速': 'Client rate limit removed',
	'限速设置已保存，但尚未下发到 NPU，请稍后重试。': 'Rate limit saved but not yet applied to the NPU; try again later.',
	'正在处理…': 'Working…',
	'读取失败': 'Read failed',
	'电脑': 'Computer',
	'手机': 'Phone',
	'电视 / 投影': 'TV / Projector',
	'摄像头': 'Camera',
	'智能音箱': 'Smart speaker',
	'打印机': 'Printer',
	'游戏主机': 'Game console',
	'NAS 存储': 'NAS',
	'智能设备': 'Smart device',
	'路由器 / AP': 'Router / AP',
	'隐藏网络': 'Hidden network',
	'未配置 SSID': 'SSID not configured',
	'已开启': 'Enabled',
	'已禁用': 'Disabled',
	'部分开启': 'Partially enabled',
	'下载 (': 'Download (',
	'上传 (': 'Upload (',
	'未知设备': 'Unknown device',
	'未知': 'Unknown',
	'无': 'None',
	'有线': 'Wired',
	'有线 · 未获取到端口信息': 'Wired · no port info',
	'未检测到在线连接': 'No active connection detected',
	'在线': 'Online',
	'离线': 'Offline',
	'当前在线': 'Online now',
	'当前离线': 'Currently offline',
	'输入设备备注名': 'Enter device alias',
	'设备备注名': 'Device alias',
	'清空': 'Clear',
	'恢复默认名称': 'Restore default name',
	'原主机名': 'Original hostname',
	'修改备注名': 'Edit alias',
	'复制 MAC': 'Copy MAC',
	'复制 IP': 'Copy IP',
	'取消': 'Cancel',
	'保存中…': 'Saving…',
	'保存备注': 'Save alias',
	'关闭': 'Close',
	'该设备没有 MAC 地址': 'This device has no MAC address',
	'设备信息': 'Device info',
	'无线信息': 'Wireless info',
	'信号': 'Signal',
	'连接时长': 'Connected time',
	'协商下行': 'Negotiated RX',
	'协商上行': 'Negotiated TX',
	'有线（自定义）': 'Wired (custom)',
	'Wi-Fi（自定义）': 'Wi-Fi (custom)',
	'正在读取客户端速率…': 'Reading client rates…',
	'IP 地址': 'IP address',
	'MAC 地址': 'MAC address',
	'连接方式': 'Connection',
	'实时速率': 'Real-time rate',
	'在线记录': 'Online history',
	'上线时间': 'Connected since',
	'下线时间': 'Disconnected since',
	'累计流量': 'Total traffic',
	'累计下载': 'Total download',
	'累计上传': 'Total upload',
	'备注名只保存在 Lusion 主题的客户端列表与详情中，不会修改路由器的 DHCP 主机名。': 'Aliases are stored only in the Lusion client list and details; the router DHCP hostname is not changed.',
	'已复制': 'Copied',
	'暂无客户端': 'No clients',
	'设备': 'Device',
	'速率': 'Rate',
	'测速中': 'Testing',
	'超时': 'Timeout',
	'检测中': 'Detecting',
	'重新检测 NAT 类型': 'Re-detect NAT type',
	'正在检测 NAT 类型': 'Detecting NAT type',
	'无可用 WAN 连接': 'No WAN connection available',
	'全锥形 NAT': 'Full Cone NAT',
	'受限锥形 NAT': 'Restricted Cone NAT',
	'端口受限 NAT': 'Port Restricted NAT',
	'对称型 NAT': 'Symmetric NAT',
	'锥形 NAT': 'Cone NAT',
	'检测失败': 'Detection failed',
	'WAN 网关': 'WAN gateway',
	'网关延迟': 'Gateway latency',
	'NAT 类型': 'NAT type',
	'已连接': 'Connected',
	'未连接': 'Disconnected',
	'激光已关闭': 'Laser off',
	'已注册': 'registered',
	'未注册': 'unregistered',
	'PON 光模块': 'PON module',
	'PON 光模块发射激光已关闭': 'PON module laser is off',
	'接入模式': 'Access mode',
	'收光功率': 'RX power',
	'发光功率': 'TX power',
	'光衰': 'Optical loss',
	'模块温度': 'Module temp',
	'模块电压': 'Module voltage',
	'未检测到 WiFi 驱动': 'No Wi-Fi driver detected',
	'信道': 'Channel',
	'全双工': 'Full duplex',
	'半双工': 'Half duplex',
	'已连接设备': 'Connected device',
	'接口规格': 'Interface spec',
	'连接速率': 'Link speed',
	'设备名称': 'Device name',
	'设备厂商': 'Vendor',
	'设备 ID': 'Device ID',
	'序列号': 'Serial number',
	'USB 端口状态每 3 秒刷新': 'USB port status refreshes every 3 s',
	'PON 光口': 'PON port',
	'协商速率': 'Negotiated speed',
	'逻辑接口': 'Logical interface',
	'上行链路': 'Uplink',
	'实时下载': 'Real-time download',
	'实时上传': 'Real-time upload',
	'实时速率每 3 秒刷新': 'Rates refresh every 3 s',
	'速率采样中…': 'Sampling rates…',
	'未发现网络端口': 'No network ports found',
	'接口信息': 'port info',
	'有线端口': 'Wired ports',
	'二层桥接': 'L2 bridge',
	'接口': 'Interface',
	'未发现可展示的网络接口': 'No interfaces to display',
	'互联网': 'Internet',
	'网关': 'Gateway',
	'上游网关': 'Upstream gateway',
	'其他线路': 'Other uplinks',
	'默认路由': 'Default route',
	'本机': 'This router',
	'无线已禁用': 'Wi-Fi disabled',
	'无客户端': 'No clients',
	'在线客户端（ARP / Wi-Fi 关联） / 客户端总数': 'Online clients (ARP / Wi-Fi) / total clients',
	'点击复制': 'Click to copy'
};

var UI_EN_RULES = [
	[/^运行 (\d+) 天 (\d+) 小时$/, 'Uptime $1d $2h'],
	[/^WAN 实际接收速率( · .+)?$/, 'WAN actual RX rate$1'],
	[/^WAN 实际发送速率( · .+)?$/, 'WAN actual TX rate$1'],
	[/^上联接口实际接收速率( · .+)?$/, 'Uplink actual RX rate$1'],
	[/^上联接口实际发送速率( · .+)?$/, 'Uplink actual TX rate$1'],
	[/\n未知设备$/, '\nUnknown device'],
	[/\n隐藏网络$/, '\nHidden network'],
	[/^运行 (\d+) 小时 (\d+) 分$/, 'Uptime $1h $2m'],
	[/^运行 (\d+) 分钟$/, 'Uptime $1 min'],
	[/^(\d+) 天 (\d+) 小时 (\d+) 分$/, '$1d $2h $3m'],
	[/^(\d+) 天 (\d+) 小时$/, '$1d $2h'],
	[/^(\d+) 小时 (\d+) 分$/, '$1h $2m'],
	[/^(\d+) 分钟$/, '$1 min'],
	[/^1 核 · (.+)$/, '1C · $1'],
	[/^(\d+) 核 · (.+)$/, '$1C · $2'],
	[/^核心 (.+) 占用 (.+)$/, 'Core $1 usage $2'],
	[/^无线信息( · .+)?$/, 'Wireless info$1'],
	[/^Wi-Fi · (.+)（自定义）$/, 'Wi-Fi · $1 (custom)'],
	[/（自定义）/g, ' (custom)'],
	[/^备注名最多 (\d+) 个字符$/, 'Alias can be up to $1 characters'],
	[/^检测到 (\d+) 个设备$/, '$1 devices detected'],
	[/^(\d+) 个端口 · (\d+) 台设备$/, '$1 ports · $2 devices'],
	[/^(\d+) \/ (\d+) 在线$/, '$1 / $2 online'],
	[/^(\d+) 台$/, '$1 clients'],
	[/^累计接收 (.+) · 累计发送 (.+)$/, 'Total RX $1 · Total TX $2'],
	[/^保存后列表与详情会优先显示备注名「(.*)」；留空保存将恢复原主机名。$/, 'The list and details will prefer the alias “$1”; save an empty value to restore the original hostname.'],
	[/^备注名留空，保存后将恢复显示原主机名「(.*)」。$/, 'Alias is empty; the original hostname “$1” will be shown again after saving.'],
	[/^保存失败：(.*)$/, function (m, msg) { return 'Save failed: ' + localizeUiPlain(msg); }],
	[/^实际限速 MAC：(.+)（同一转发 MAC 下的下级设备共同受限）$/, 'Actual rate-limit MAC: $1 (downstream devices sharing this forwarding MAC share the quota)'],
	[/^IP 不在 LAN 网段内（(.+)）$/, 'IP is outside the LAN subnet ($1)'],
	[/^IP (.+) 已被静态租约「(.+)」占用$/, 'IP $1 is already reserved for “$2”'],
	[/^IP (.+) 正被设备「(.+)」使用（MAC (.+)），请更换其他地址$/, 'IP $1 is currently used by “$2” (MAC $3); choose another address'],
	[/^IP (.+) 已被其他在线设备占用（MAC (.+)）$/, 'IP $1 is in use by another online device (MAC $2)'],
	[/^不能与路由器 LAN 地址冲突$/, 'Conflicts with the router LAN address'],
	[/^NPU 客户端限速接口不可用$/, 'NPU client rate limiting is unavailable'],
	[/（原 ([^）]*)）/, ' (was $1)'],
	[/（([^）]*)）/, ' ($1)'],
	[/^查看设备详情：(.*)$/, 'View device details: $1'],
	[/^下载 (.+) · 上传 (.+)$/, 'Download $1 · Upload $2'],
	[/^前往 (.+) 无线设置$/, 'Go to $1 wireless settings'],
	[/^上行链路：(.*)$/, 'Uplink: $1'],
	[/^上行链路 · (.*)$/, 'Uplink · $1'],
	[/^互联网 · (.+)$/, 'Internet · $1'],
	[/^有线 · 未获取到端口信息$/, 'Wired · no port info'],
	[/^有线 · (.*)$/, 'Wired · $1'],
	[/^已禁用 · 信道 (.+)$/, 'Disabled · Channel $1'],
	[/^信道 (.+)$/, 'Channel $1'],
	[/^(.+) · 已注册$/, '$1 · registered'],
	[/^(.+) · 未注册$/, '$1 · unregistered'],
	[/^(.*?)( · 全双工)$/, '$1 · Full duplex'],
	[/^(.*?)( · 半双工)$/, '$1 · Half duplex'],
	[/^(.+) 上行( · .+)?$/, '$1 uplink$2'],
	[/^网关 (.+)$/, 'Gateway $1'],
	[/^(.+) 上行链路 接口信息$/, '$1 uplink port info'],
	[/^(.+) 接口信息$/, '$1 port info'],
	[/ · 原主机名 (.+)$/, ' · Original hostname $1'],
	[/^原主机名 (.+)$/, 'Original hostname $1'],
	[/ · 无 MAC · 在线$/, ' · no MAC · online'],
	[/ · 无 MAC · 离线$/, ' · no MAC · offline'],
	[/ · 在线$/, ' · online'],
	[/ · 离线$/, ' · offline'],
	[/ · 无 MAC$/, ' · no MAC'],
	[/· (\d+) 台(?=\n|$)/g, '· $1 clients'],
	[/^下载 \((.+)\)$/, 'Download ($1)'],
	[/^上传 \((.+)\)$/, 'Upload ($1)']
];

function localizeUiPlain(raw) {
	var out = String(raw == null ? '' : raw);
	if (!UI_EN || !/[\u4e00-\u9fff]/.test(out))
		return out;
	if (Object.prototype.hasOwnProperty.call(UI_EN_MAP, out))
		return UI_EN_MAP[out];
	for (var pass = 0; pass < 3; pass++) {
		var before = out;
		for (var i = 0; i < UI_EN_RULES.length; i++) {
			var r = UI_EN_RULES[i];
			r[0].lastIndex = 0;
			if (r[0].test(out))
				out = out.replace(r[0], r[1]);
		}
		if (out === before || !/[\u4e00-\u9fff]/.test(out))
			break;
	}
	if (Object.prototype.hasOwnProperty.call(UI_EN_MAP, out))
		return UI_EN_MAP[out];
	return out;
}

function localizeUiString(raw, isAttr) {
	var out = String(raw == null ? '' : raw);
	if (!UI_EN || !/[\u4e00-\u9fff]/.test(out))
		return out;
	if (isAttr)
		return localizeUiPlain(out);
	var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(out);
	var body = m[2];
	var loc = localizeUiPlain(body);
	return loc === body ? out : m[1] + loc + m[3];
}

var UI_EN_ROOTS = '#ls-dash, #ls-port-tip, #ls-client-detail, #ls-net-edit';
var UI_EN_TREE_SELECTOR = '#ls-dash, #ls-dash *, #ls-port-tip, #ls-port-tip *, #ls-client-detail, #ls-client-detail *, #ls-net-edit, #ls-net-edit *';
var UI_EN_SKIP = '.ls-crow-name, .ls-cd-title, .ls-wifi-ssid, .ls-path-router .ls-path-title, .ls-path-child .ls-path-title';
var overviewI18nObserver = null;

function uiEnInScope(el) {
	return !!(el && el.closest && el.closest(UI_EN_ROOTS));
}

function uiEnTranslateText(node) {
	if (!node || node.nodeType !== 3 || !node.parentElement || !uiEnInScope(node.parentElement))
		return;
	if (node.parentElement.closest(UI_EN_SKIP))
		return;
	var s = node.nodeValue;
	if (!s || !/[\u4e00-\u9fff]/.test(s))
		return;
	var out = localizeUiString(s, false);
	if (out !== s) node.nodeValue = out;
}

function uiEnTranslateAttrs(el) {
	if (!el || el.nodeType !== 1 || !uiEnInScope(el))
		return;
	for (var i = 0; i < UI_EN_ATTRS.length; i++) {
		var a = UI_EN_ATTRS[i];
		var v = el.getAttribute(a);
		if (!v || !/[\u4e00-\u9fff]/.test(v))
			continue;
		var nv = localizeUiString(v, true);
		if (nv !== v) el.setAttribute(a, nv);
	}
}

var UI_EN_ATTRS = [ 'title', 'aria-label', 'placeholder' ];

function uiEnTranslateTree(root) {
	if (!root) return;
	if (root.nodeType === 3) {
		uiEnTranslateText(root);
		return;
	}
	if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11)
		return;
	if (root.nodeType === 1) {
		if (uiEnInScope(root)) {
			uiEnTranslateAttrs(root);
			var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
			var n;
			while ((n = walker.nextNode()))
				uiEnTranslateText(n);
		}
	}
	if (root.querySelectorAll) {
		var list = root.querySelectorAll(UI_EN_TREE_SELECTOR);
		for (var i = 0; i < list.length; i++) {
			uiEnTranslateAttrs(list[i]);
			var kids = list[i].childNodes;
			for (var j = 0; j < kids.length; j++)
				uiEnTranslateText(kids[j]);
		}
	}
}

function startOverviewI18n() {
	if (!UI_EN || overviewI18nObserver || !document.body)
		return;
	overviewI18nObserver = new MutationObserver(function (muts) {
		for (var i = 0; i < muts.length; i++) {
			var m = muts[i];
			if (m.type === 'childList') {
				for (var j = 0; j < m.addedNodes.length; j++)
					uiEnTranslateTree(m.addedNodes[j]);
			} else if (m.type === 'characterData') {
				uiEnTranslateText(m.target);
			} else if (m.type === 'attributes') {
				uiEnTranslateAttrs(m.target);
			}
		}
	});
	overviewI18nObserver.observe(document.body, {
		subtree: true,
		childList: true,
		characterData: true,
		attributes: true,
		attributeFilter: UI_EN_ATTRS
	});
	uiEnTranslateTree(document.body);
}

var ICON = {
	down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v14M6 12l6 6 6-6"/></svg>',
	up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V6M6 12l6-6 6 6"/></svg>',
	link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>',
	device: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
	wan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg>',
	lan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="9" width="18" height="9" rx="2"/><path d="M7 18v3M17 18v3M8 13.5h.01M12 13.5h.01M16 13.5h.01"/></svg>',
	clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>',
	term: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="M7 9l3 3-3 3"/><path d="M12.5 15h4"/></svg>',
	traffic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V5M4 19h16M7 15l3.5-4 3 2.5L18 8"/></svg>',
	router: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.5h.01M10 16.5h.01M13 16.5h.01"/><path d="M8 10l2-2M16 10l-2-2M12 11V7"/></svg>',
	clients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
	globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg>',
	pon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="6.5" width="14" height="12" rx="1.6"/><path d="M9.8 6.5V4.8h4.4v1.7"/><path d="M9.8 18.5v1.2h4.4v-1.2"/><circle cx="12" cy="12.5" r="3.4"/><circle cx="12" cy="12.5" r="1.15" fill="currentColor" stroke="none"/></svg>',
	ports: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 10v4M11 10v4M15 10v4"/></svg>',
	port: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 7.4c0-.9.7-1.6 1.6-1.6h12.4c.9 0 1.6.7 1.6 1.6v6.8c0 .9-.7 1.6-1.6 1.6h-2.1l-1.2 2.1H9.1l-1.2-2.1H5.8c-.9 0-1.6-.7-1.6-1.6V7.4z"/><path d="M8 8.2v3.4M10.5 8.2v3.4M13 8.2v3.4M15.5 8.2v3.4M17.8 8.2v3.4" stroke-width="1.45"/></svg>',
	usb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19.2V5.6"/><path d="M9.7 7.7 12 4.8l2.3 2.9"/><path d="M12 15.2 7.4 12.3V9.9"/><circle cx="7.4" cy="9" r="1.35" fill="currentColor" stroke="none"/><path d="M12 13.3l4.7-2.5V9.3"/><rect x="15.5" y="7.5" width="2.7" height="2.7" rx=".5" fill="currentColor" stroke="none"/><circle cx="12" cy="19.3" r="1.9"/></svg>',
	pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2.2-6 4.2 12 2.2-6H21"/></svg>',
	dns: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h7M11 16.5h7"/></svg>',
	nat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 12h10M14 9l3 3-3 3"/></svg>',
	ethernet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v5M11 5v5M15 5v5M19 5v5M6 13h12v6H6z"/></svg>',
	wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h2.5l2-5.5 2.5 11 2.5-8 2 5 2-2.5H22"/></svg>',
	refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>',
	wifi: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 9.5a13 13 0 0 1 17 0"/><path d="M6.5 12.8a8.7 8.7 0 0 1 11 0"/><path d="M9.5 16a4.2 4.2 0 0 1 5 0"/><circle cx="12" cy="19" r=".9" fill="currentColor" stroke="none"/></svg>',
	chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
	edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>',
	grip: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
	lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
	close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
	copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
	mac: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h.01M11 9h.01M15 9h.01M19 9h.01M7 15h10"/></svg>',
	camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="19" height="12" rx="2.5"/><path d="M8 7l1.5-2.5h5L16 7"/><circle cx="12" cy="13" r="3.4"/></svg>',
	speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="7" width="14" height="14" rx="3"/><circle cx="12" cy="13" r="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
	tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 20h8M12 17v3"/></svg>',
	logo: '<svg viewBox="0 0 48 48"><defs><linearGradient id="lsg-hero" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--ls-accent-strong-1)"/><stop offset="1" style="stop-color:var(--ls-accent-strong-2)"/></linearGradient></defs><rect width="48" height="48" rx="14" fill="url(#lsg-hero)"/><path d="M24 11 L37 33.5 H11 Z" fill="none" stroke="#fff" stroke-width="3.2" stroke-linejoin="round"/><path d="M24 11 V33.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".55"/></svg>'
};

/* ---------- formatting ---------- */

function esc(s) {
	return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
		return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
	});
}

var rateTierMemo = {};

function rateTierOf(bits) {
	if (bits >= 1e9) return 2;
	if (bits >= 1e6) return 1;
	return 0;
}

function fmtRateAtTier(bits, tier) {
	if (tier === 2)
		return { v: (bits / 1e9).toFixed(2), u: 'Gbps' };
	if (tier === 1) {
		var mb = (bits / 1e6).toFixed(1);
		if (mb.slice(-2) === '.0') mb = mb.slice(0, -2);
		return { v: mb, u: 'Mbps' };
	}
	var kb = Math.max(0, bits) / 1e3;
	if (kb <= 0)
		return { v: '0', u: 'Kbps' };
	if (kb < 10) {
		var kv = kb.toFixed(1);
		if (kv.slice(-2) === '.0') kv = kv.slice(0, -2);
		return { v: kv, u: 'Kbps' };
	}
	return { v: Math.min(999, Math.round(kb)).toFixed(0), u: 'Kbps' };
}

/* `key` enables per-slot hysteresis: upgrade immediately, downgrade only
 * after two consecutive samples below 0.9x of the current tier threshold.
 * An extreme drop (< 0.1x threshold) downgrades immediately to avoid
 * displaying values such as "0.00 Gbps". */
function fmtRate(bps, key) {
	if (bps == null || isNaN(bps))
		return { v: '--', u: '' };
	var bits = Math.max(0, Number(bps)) * 8;
	if (!key)
		return fmtRateAtTier(bits, rateTierOf(bits));
	var memo = rateTierMemo[key];
	if (!memo) {
		memo = rateTierMemo[key] = { tier: rateTierOf(bits), down: 0 };
		return fmtRateAtTier(bits, memo.tier);
	}
	var tier = memo.tier;
	if (tier === 2 && bits < 9e8) {
		if (bits < 1e8) { tier = rateTierOf(bits); memo.down = 0; }
		else if (++memo.down >= 2) { tier = 1; memo.down = 0; }
	} else if (tier === 1 && bits < 9e5) {
		if (bits < 1e5) { tier = rateTierOf(bits); memo.down = 0; }
		else if (++memo.down >= 2) { tier = 0; memo.down = 0; }
	} else {
		memo.down = 0;
		if (bits >= 1e9) tier = 2;
		else if (bits >= 1e6 && tier < 1) tier = 1;
	}
	memo.tier = tier;
	return fmtRateAtTier(bits, tier);
}

var clientRateTierMemo = {};

function clientRateTierOf(bytes) {
	if (bytes >= 1e9) return 3;
	if (bytes >= 1e6) return 2;
	if (bytes >= 1e3) return 1;
	return 0;
}

function trimRateDecimal(v) {
	var s = v.toFixed(1);
	if (s.slice(-2) === '.0') s = s.slice(0, -2);
	return s;
}

function fmtClientRateAtTier(bytes, tier) {
	if (tier === 3)
		return { v: (bytes / 1e9).toFixed(2), u: 'GB/s' };
	if (tier === 2) {
		var mb = bytes / 1e6;
		if (mb < 100)
			return { v: trimRateDecimal(mb), u: 'MB/s' };
		return { v: Math.min(999, Math.round(mb)).toFixed(0), u: 'MB/s' };
	}
	if (tier === 1) {
		var kb = bytes / 1e3;
		if (kb < 100)
			return { v: trimRateDecimal(kb), u: 'KB/s' };
		return { v: Math.min(999, Math.round(kb)).toFixed(0), u: 'KB/s' };
	}
	return { v: String(Math.max(1, Math.round(bytes))), u: 'B/s' };
}

/* Client adaptive byte-rate units: B/s < KB/s < MB/s < GB/s.
 * Shared by the client list and client detail page. Upgrade immediately;
 * downgrade after two consecutive samples below 0.9x of the current tier
 * threshold; extreme drops (<0.1x) downgrade at once. */
function fmtClientRateAdaptive(bytes, key) {
	if (bytes == null || isNaN(bytes))
		return { v: '--', u: '' };
	bytes = Math.max(0, Number(bytes));
	var memo = key ? clientRateTierMemo[key] : null;
	if (bytes === 0) {
		if (memo) {
			memo.tier = 0;
			memo.down = 0;
		}
		return { v: '0', u: 'KB/s' };
	}
	if (!key)
		return fmtClientRateAtTier(bytes, clientRateTierOf(bytes));
	if (!memo) {
		memo = clientRateTierMemo[key] = { tier: clientRateTierOf(bytes), down: 0 };
		return fmtClientRateAtTier(bytes, memo.tier);
	}
	var tier = memo.tier;
	var upTier = clientRateTierOf(bytes);
	if (upTier > tier) {
		tier = upTier;
		memo.down = 0;
	} else if (tier === 3 && bytes < 9e8) {
		if (bytes < 1e8) {
			tier = upTier;
			memo.down = 0;
		} else if (++memo.down >= 2) {
			tier = 2;
			memo.down = 0;
		}
	} else if (tier === 2 && bytes < 9e5) {
		if (bytes < 1e5) {
			tier = upTier;
			memo.down = 0;
		} else if (++memo.down >= 2) {
			tier = 1;
			memo.down = 0;
		}
	} else if (tier === 1 && bytes < 900) {
		if (bytes < 100) {
			tier = upTier;
			memo.down = 0;
		} else if (++memo.down >= 2) {
			tier = 0;
			memo.down = 0;
		}
	} else {
		memo.down = 0;
	}
	memo.tier = tier;
	return fmtClientRateAtTier(bytes, tier);
}

function fmtBytes(n) {
	if (n == null || isNaN(n)) return '--';
	var u = [ 'B', 'KB', 'MB', 'GB', 'TB' ], i = 0;
	n = Number(n);
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
}

function fmtUptime(sec) {
	if (sec == null || isNaN(sec)) return '--';
	sec = Math.floor(sec);
	var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	if (d > 0) return d + ' 天 ' + h + ' 小时';
	if (h > 0) return h + ' 小时 ' + m + ' 分';
	return Math.max(1, m) + ' 分钟';
}

/* WAN dial-up uptime: show minutes too when days are present. */
function fmtDialUptime(sec) {
	if (sec == null || isNaN(sec) || sec < 0) return '--';
	sec = Math.floor(sec);
	var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
	if (d > 0) return d + ' 天 ' + h + ' 小时 ' + m + ' 分';
	if (h > 0) return h + ' 小时 ' + m + ' 分';
	return Math.max(1, m) + ' 分钟';
}

function fmtTime(ts) {
	var d = new Date(ts);
	var p = function (n) { return (n < 10 ? '0' : '') + n; };
	return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function fmtClock(ts) {
	var d = new Date(ts);
	var p = function (n) { return (n < 10 ? '0' : '') + n; };
	return p(d.getHours()) + ':' + p(d.getMinutes());
}

function fmtDay(ts) {
	var d = new Date(ts);
	var p = function (n) { return (n < 10 ? '0' : '') + n; };
	return p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function fmtDateTime(sec) {
	var n = Number(sec) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	var p = function (v) { return (v < 10 ? '0' : '') + v; };
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

var HISTORY_KEY = 'lusion-traffic-history';

function loadHistory() {
	try {
		var v = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
		if (!Array.isArray(v)) return [];
		var cutoff = Date.now() - 7 * 86400000;
		return v.filter(function (p) {
			return p && typeof p.t === 'number' && p.t >= cutoff && isFinite(p.rx) && isFinite(p.tx);
		});
	} catch (e) { return []; }
}

function saveHistory() {
	try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history)); } catch (e) {}
}

function recordHistory(now, rx, tx) {
	if (rx == null || tx == null) return;
	var h = state.history;
	var bucket = Math.floor(now / 60000);
	var last = h[h.length - 1];
	var pt = { t: Math.floor(now / 1000) * 1000, rx: Math.round(rx), tx: Math.round(tx) };
	if (last && Math.floor(last.t / 60000) === bucket) {
		h[h.length - 1] = pt;
		return;
	}
	h.push(pt);
	var cutoff = now - 7 * 86400000;
	while (h.length && h[0].t < cutoff) h.shift();
	if (h.length > 10080) h.splice(0, h.length - 10080);
	saveHistory();
}

/* ---------- parsers ---------- */

function parseProcNetDev(text) {
	var out = {};
	if (!text) return out;
	text.split('\n').slice(2).forEach(function (line) {
		var m = line.match(/^\s*([^:]+):\s*(.*)$/);
		if (!m) return;
		var f = m[2].trim().split(/\s+/).map(Number);
		out[m[1].trim()] = { rx: f[0] || 0, tx: f[8] || 0 };
	});
	return out;
}

function parseFlowtableSummary(text) {
	if (!text) return null;
	var hw = text.match(/(?:^|\s)hw=(\d+)/);
	if (!hw) return null;
	var conn = text.match(/(?:^|\s)connections=(\d+)/);
	var sw = text.match(/(?:^|\s)sw=(\d+)/);
	var hwVal = parseInt(hw[1], 10);
	var connVal = conn ? parseInt(conn[1], 10) : null;
	var swVal = sw ? parseInt(sw[1], 10) : (connVal != null ? Math.max(0, connVal - hwVal) : null);
	return {
		connections: connVal,
		hw: hwVal,
		sw: swVal
	};
}

function parseEcmCount(text) {
	if (text == null) return null;
	var m = String(text).trim().match(/^(\d+)/);
	if (!m) return null;
	var n = parseInt(m[1], 10);
	return (!isNaN(n) && n >= 0) ? n : null;
}

function parseNpuFreq(res) {
	if (!res || res.code !== 0) return null;
	var m = String(res.stdout == null ? '' : res.stdout).trim().match(/^(\d+)/);
	if (!m) return null;
	var mhz = parseInt(m[1], 10);
	return mhz > 0 && mhz < 5000 ? mhz : null;
}

function parseMeminfo(text) {
	if (!text) return null;
	var v = {};
	text.split('\n').forEach(function (l) {
		var m = l.match(/^(\w+):\s+(\d+)/);
		if (m) v[m[1]] = Number(m[2]) * 1024;
	});
	if (!v.MemTotal) return null;
	var cache = (v.Buffers || 0) + (v.Cached || 0) + (v.SReclaimable || 0);
	var free = v.MemFree || 0;
	var avail = v.MemAvailable != null ? v.MemAvailable : Math.min(v.MemTotal, free + cache);
	var used = Math.max(0, v.MemTotal - avail);
	return { total: v.MemTotal, used: used, avail: avail, cache: cache, free: free };
}

function parseCpu(text) {
	if (!text) return null;
	var m = text.match(/^cpu\s+(.+)$/m);
	if (!m) return null;
	function parseFields(str) {
		var f = str.trim().split(/\s+/).map(Number);
		return {
			idle: (f[3] || 0) + (f[4] || 0),
			total: f.reduce(function (a, b) { return a + (b || 0); }, 0)
		};
	}
	var agg = parseFields(m[1]);
	if (!agg.total) return null;
	var perCore = [];
	text.split('\n').forEach(function (line) {
		var cm = line.match(/^cpu(\d+)\s+(.+)$/);
		if (!cm) return;
		var c = parseFields(cm[2]);
		if (c.total)
			perCore.push({ id: cm[1], idle: c.idle, total: c.total });
	});
	return { idle: agg.idle, total: agg.total, cores: perCore.length || null, perCore: perCore };
}

/* x86 machines keep the compact aggregate bar; ARM and other embedded SoCs
 * show one row per core. Board metadata is authoritative, with /proc/cpuinfo
 * checks as a fallback for builds that leave board.system generic. */
function isX86Arch(board, cpuinfo) {
	var b = board || {};
	var hint = [b.system, b.architecture, b.model, b.board_name].filter(Boolean).join(' ');
	if (/x86|amd64/i.test(hint)) return true;
	var txt = String(cpuinfo || '');
	if (/^vendor_id\s*:\s*(?:GenuineIntel|AuthenticAMD|HygonGenuine|CentaurHauls)/im.test(txt)) return true;
	if (/^flags\s*:.*\b(?:lm|pae)\b/im.test(txt) && !/^CPU (?:architecture|implementer|part)\s*:/im.test(txt)) return true;
	return false;
}

function parseFreq(khz) {
	var n = parseInt(String(khz == null ? '' : khz).trim(), 10);
	return (!n || isNaN(n)) ? null : n / 1000;
}

function parseNssLoad(txt) {
	if (txt == null) return null;
	var lines = String(txt).split(/\r?\n/);
	for (var i = 0; i < lines.length; i++) {
		if (lines[i].indexOf('%') < 0) continue;
		var cols = lines[i].match(/[0-9]+(?:\.[0-9]+)?\s*%/g);
		if (!cols || !cols.length) continue;
		/* cpu_load_ubi prints "Min Avg Max" rows; QWRT /sbin/usage takes
		   awk '{print $2}' = Avg, so prefer the second column. */
		var raw = cols.length > 1 ? cols[1] : cols[0];
		var n = parseFloat(raw);
		if (!isNaN(n) && n >= 0 && n <= 100) return n;
	}
	return null;
}

function fmtFreq(mhz) {
	if (mhz == null || isNaN(mhz)) return '--';
	return mhz >= 1000 ? (mhz / 1000).toFixed(2) + ' GHz' : Math.round(mhz) + ' MHz';
}

var ARM_CPU_PARTS = {
	'0xd02': 'Cortex-A7', '0xd03': 'Cortex-A53', '0xd04': 'Cortex-A35', '0xd05': 'Cortex-A55',
	'0xd06': 'Cortex-A65', '0xd07': 'Cortex-A57', '0xd08': 'Cortex-A72', '0xd09': 'Cortex-A73',
	'0xd0a': 'Cortex-A75', '0xd0b': 'Cortex-A76', '0xd0c': 'Neoverse N1', '0xd0d': 'Cortex-A77',
	'0xd40': 'Neoverse V1', '0xd41': 'Cortex-A78', '0xd42': 'Cortex-A78C', '0xd44': 'Cortex-X1',
	'0xd46': 'Cortex-A510', '0xd47': 'Cortex-A710', '0xd48': 'Cortex-X2', '0xd49': 'Neoverse N2',
	'0xd4d': 'Cortex-A715', '0xd4e': 'Cortex-X3', '0xd4f': 'Neoverse V2'
};

function parseSocModel(res) {
	var text = res && typeof res === 'object' ? res.stdout : res;
	if (!text) return null;
	var tokens = String(text).split(/\0|\s+/).filter(Boolean);
	var i, tok, name;
	for (i = 0; i < tokens.length; i++) {
		tok = tokens[i].toLowerCase();
		name = tok.indexOf(',') >= 0 ? tok.split(',')[1] : tok;
		if (/^(zx\d|mt\d|mtk\d|ipq\d|bcm\d|rk\d|hi\d|msm\d|sdm\d|qca\d|en\d)/.test(name))
			return name.toUpperCase();
	}
	return null;
}

function parseCpuModel(text) {
	if (!text) return null;
	var m = text.match(/^model name\s*:\s*(.+)$/im);
	if (m && m[1].trim()) return m[1].trim();
	var part = text.match(/^CPU part\s*:\s*(0x[0-9a-f]+)/im);
	if (part && ARM_CPU_PARTS[part[1].toLowerCase()]) return ARM_CPU_PARTS[part[1].toLowerCase()];
	m = text.match(/^(?:Processor|Hardware|cpu model)\s*:\s*(.+)$/im);
	if (m && m[1].trim()) return m[1].trim();
	return null;
}

/* Compact CPU architecture label for the CPU row. Board metadata is
 * preferred; /proc/cpuinfo supplies ARM architecture digits and part names. */
function cpuArchInfo(board, cpuinfo) {
	var b = board || {};
	var arch = String(b.architecture || '').trim();
	var raw = String(b.system || '').trim();
	var hint = [ arch, raw, b.model, b.board_name ].filter(Boolean).join(' ');
	var label = '';
	var m = hint.match(/\b(?:ARMv\d+[a-z]?|AArch64|aarch64|ARM64|arm64|x86_64|amd64)\b/i);
	if (m) {
		var tok = m[0];
		if (/^(?:aarch64|arm64)$/i.test(tok)) label = 'ARMv8';
		else if (/^(?:x86_64|amd64)$/i.test(tok)) label = 'x86_64';
		else label = tok.replace(/^armv/i, 'ARMv');
	}
	if (!label) {
		var ca = String(cpuinfo || '').match(/^CPU architecture\s*:\s*(\d+)/im);
		if (ca) label = 'ARMv' + ca[1];
	}
	if (!label) {
		var txt = String(cpuinfo || '');
		if (/^vendor_id\s*:/im.test(txt)) label = 'x86_64';
		else if (/^CPU implementer\s*:/im.test(txt)) label = 'ARM';
	}
	if (!label) return { label: '', title: '' };
	var part = String(cpuinfo || '').match(/^CPU part\s*:\s*(0x[0-9a-f]+)/im);
	var partName = part && ARM_CPU_PARTS[part[1].toLowerCase()] ? ARM_CPU_PARTS[part[1].toLowerCase()] : '';
	var detail = raw || arch || label;
	return {
		label: label,
		title: 'CPU 架构 · ' + detail + (partName ? ' / ' + partName : '')
	};
}

function cpuFreqLabel(d) {
	if (d && d.cpuFreq != null && !isNaN(d.cpuFreq))
		return d.cpuFreq >= 1000 ? (d.cpuFreq / 1000).toFixed(1) + ' GHz' : Math.round(d.cpuFreq) + ' MHz';
	return '--';
}

function parseTempRes(res) {
	if (!res || res.code !== 0 || !res.stdout) return null;
	var t = parseInt(String(res.stdout).trim().split(/\s+/)[0], 10);
	return (!t || isNaN(t)) ? null : t / 1000;
}

function readText(path) {
	return fs.read(path).catch(function () { return null; });
}

function readCpuFreq() {
	if (staticData.cpuFreqPath)
		return readText(staticData.cpuFreqPath);
	var paths = [
		'/sys/devices/system/cpu/cpufreq/policy0/scaling_cur_freq',
		'/sys/devices/system/cpu/cpufreq/policy0/cpuinfo_cur_freq'
	];
	function tryPath(i) {
		if (i >= paths.length) return Promise.resolve(null);
		return readText(paths[i]).then(function (v) {
			if (v != null && String(v).trim() !== '') {
				staticData.cpuFreqPath = paths[i];
				return v;
			}
			return tryPath(i + 1);
		});
	}
	return tryPath(0);
}

function readNssLoad() {
	var now = Date.now();
	if (staticData.nssUnsupported && now < (staticData.nssRetryAt || 0))
		return Promise.resolve(null);
	return readText('/sys/kernel/debug/qca-nss-drv/stats/cpu_load_ubi').then(function (txt) {
		if (txt == null || String(txt).trim() === '') {
			/* File missing or ACL not active yet. Do not hide it for the
			   whole page session: retry soon so a fresh login / rpcd reload
			   brings the pill back without reloading the page. */
			staticData.nssUnsupported = true;
			staticData.nssRetryAt = Date.now() + 30000;
			return null;
		}
		staticData.nssUnsupported = false;
		staticData.nssRetryAt = 0;
		return txt;
	});
}

function readEcmCount() {
	var now = Date.now();
	if (staticData.ecmUnsupported && now < (staticData.ecmRetryAt || 0))
		return Promise.resolve(null);
	return readText('/sys/kernel/debug/ecm/ecm_db/connection_count').then(function (txt) {
		if (txt == null || String(txt).trim() === '') {
			/* Non-QCA/ECM devices skip the rpcd read for a while, then retry
			   so a fresh login or module load can bring the tile back. */
			staticData.ecmUnsupported = true;
			staticData.ecmRetryAt = Date.now() + 30000;
			return null;
		}
		staticData.ecmUnsupported = false;
		staticData.ecmRetryAt = 0;
		return txt;
	});
}

function readTemps() {
	var paths = [];
	for (var i = 0; i < 5; i++)
		paths.push('/sys/class/thermal/thermal_zone' + i + '/temp');
	return Promise.all(paths.map(readText)).then(function (vals) {
		for (var j = 0; j < vals.length; j++) {
			if (vals[j] == null) continue;
			var t = parseInt(String(vals[j]).trim(), 10);
			if (!isNaN(t) && t > -40000 && t < 150000)
				return t / 1000;
		}
		return null;
	});
}

function parsePon(res) {
	if (!res || res.code !== 0 || !res.stdout) return null;
	var s = String(res.stdout).trim();
	var start = s.indexOf('{'), end = s.lastIndexOf('}');
	if (start < 0 || end <= start) return null;
	try {
		var obj = JSON.parse(s.slice(start, end + 1));
		if (!obj || obj.present !== true) return null;
		return obj;
	} catch (e) { return null; }
}

function parseWifiRes(res) {
	if (!res || res.code !== 0 || !res.stdout) return [];
	var s = String(res.stdout).trim();
	var start = s.indexOf('{'), end = s.lastIndexOf('}');
	if (start < 0 || end <= start) return [];
	try {
		var raw = JSON.parse(s.slice(start, end + 1));
		if (raw && raw.status && typeof raw.status === 'object')
			return parseWifi(raw.status, raw.config);
		return parseWifi(raw);
	} catch (e) { return []; }
}

function wifiBandLabel(radio) {
	var band = String((radio && radio.config && radio.config.band) || '').toLowerCase();
	if (band === '2g') return '2.4G';
	if (band === '5g') return '5G';
	if (band === '6g') return '6G';
	var ch = parseInt(radio && radio.config && radio.config.channel, 10);
	if (!isNaN(ch)) return ch <= 14 ? '2.4G' : (ch >= 177 ? '6G' : '5G');
	return 'WiFi';
}

function wifiCfgOff(v) {
	return v === true || v === 1 || v === '1' || v === 'true';
}

function parseWifi(status, cfgWrap) {
	if (!status || typeof status !== 'object') return [];
	var cfgVals = (cfgWrap && cfgWrap.values && typeof cfgWrap.values === 'object') ? cfgWrap.values : {};
	var cfgByRadio = {};
	Object.keys(cfgVals).forEach(function (name) {
		var v = cfgVals[name];
		if (!v || typeof v !== 'object' || v['.type'] !== 'wifi-iface' || !v.device) return;
		if (!cfgByRadio[v.device]) cfgByRadio[v.device] = [];
		cfgByRadio[v.device].push(v);
	});
	var out = [];
	Object.keys(status).forEach(function (key) {
		var r = status[key];
		if (!r || typeof r !== 'object' || !r.config) return;
		var ifaces = Array.isArray(r.interfaces) ? r.interfaces : [];
		var cfgIfaces = cfgByRadio[key] || [];
		var radioCfg = r.config || {};
		var radioOff = wifiCfgOff(radioCfg.disabled);
		var ssids = [], nodes = [], ifnames = [];
		var stations = 0;
		var activeCount = 0;
		ifaces.forEach(function (it) {
			if (!it) return;
			if (it.ifname && ifnames.indexOf(it.ifname) < 0) ifnames.push(it.ifname);
			var cfg = it.config || {};
			var ssid = cfg.ssid != null ? String(cfg.ssid) : '';
			if (ssid && ssids.indexOf(ssid) < 0) ssids.push(ssid);
			var stList = Array.isArray(it.stations) ? it.stations :
				(Array.isArray(it.assoclist) ? it.assoclist :
				(it.assoclist && typeof it.assoclist === 'object' ? Object.keys(it.assoclist) : []));
			var active = !wifiCfgOff(cfg.disabled) && r.up === true && !radioOff;
			if (active) {
				activeCount++;
				stations += stList.length;
				if (cfg.mode !== 'sta' && cfg.mode !== 'mesh') {
					var node = { ssid: ssid || '隐藏网络', ifname: it.ifname || '', stations: stList.length };
					if (!nodes.some(function (x) { return x.ssid === node.ssid && x.ifname === node.ifname; }))
						nodes.push(node);
				}
			}
		});
		// Disabled interfaces are omitted from `network.wireless status` on some
		// builds; pull their SSIDs from the UCI config for an accurate list.
		cfgIfaces.forEach(function (v) {
			var ssid = v.ssid != null ? String(v.ssid) : '';
			if (ssid && ssids.indexOf(ssid) < 0) ssids.push(ssid);
		});
		var up = !radioOff && r.up === true && activeCount > 0;
		out.push({
			id: key,
			ifnames: ifnames,
			band: wifiBandLabel(r),
			up: up,
			ssid: ssids.length ? ssids.join(' / ') : '未配置 SSID',
			channel: r.config.channel != null && String(r.config.channel) !== '' ? String(r.config.channel) : '--',
			htmode: r.config.htmode ? String(r.config.htmode) : '',
			stations: stations,
			nodes: nodes
		});
	});
	out.sort(function (a, b) {
		var order = { '2.4G': 0, '5G': 1, '6G': 2 };
		var ao = order[a.band] != null ? order[a.band] : 9;
		var bo = order[b.band] != null ? order[b.band] : 9;
		return (ao - bo) || a.id.localeCompare(b.id);
	});
	return out;
}

function wifiStatusInfo(list) {
	list = list || [];
	if (!list.length) return null;
	var up = list.filter(function (w) { return w.up; }).length;
	if (up === list.length) return { cls: 'ok', label: '已开启' };
	if (up === 0) return { cls: 'err', label: '已禁用' };
	return { cls: 'warn', label: '部分开启' };
}

function parseUsb(res) {
	if (!res || res.code !== 0 || !res.stdout) return [];
	var s = String(res.stdout).trim();
	var start = s.indexOf('{'), end = s.lastIndexOf('}');
	if (start < 0 || end <= start) return [];
	try {
		var obj = JSON.parse(s.slice(start, end + 1));
		var arr = obj && Array.isArray(obj.ports) ? obj.ports : [];
		return arr.filter(function (p) {
			return p && p.id;
		}).map(function (p) {
			return {
				id: String(p.id),
				name: p.name ? String(p.name) : String(p.id),
				connected: p.connected === true,
				maxSpeed: Number(p.maxSpeed) || 0,
				devices: Array.isArray(p.devices) ? p.devices.filter(Boolean) : []
			};
		});
	} catch (e) { return []; }
}

function usbSpeedText(v) {
	var n = Number(v);
	if (!isFinite(n) || n <= 0) return '—';
	if (n >= 1000) {
		var g = n / 1000;
		return (g % 1 === 0 ? g.toFixed(0) : g.toFixed(1)) + ' Gbps';
	}
	return (n % 1 === 0 ? n.toFixed(0) : n.toFixed(1)) + ' Mbps';
}

function usbSpecText(maxSpeed) {
	var n = Number(maxSpeed) || 0;
	if (n >= 10000) return 'USB 3.1 Gen 2';
	if (n >= 5000) return 'USB 3.0';
	if (n >= 480) return 'USB 2.0';
	if (n > 0) return 'USB 1.1';
	return 'USB';
}

function usbPortFor(dev, d) {
	if (!/^usb/i.test(dev)) return null;
	var arr = (d && d.usbPorts) || [];
	var want = String(dev).toLowerCase();
	for (var i = 0; i < arr.length; i++) {
		if (String(arr[i].id).toLowerCase() === want)
			return arr[i];
	}
	return null;
}

function usbPrimaryDevice(p) {
	var devs = (p && p.devices) || [];
	for (var i = 0; i < devs.length; i++) {
		if (String(devs[i].class) !== '09')
			return devs[i];
	}
	return devs[0] || null;
}

/* ---------- chart ---------- */

function niceMax(v) {
	if (!(v > 0)) return 1024;
	var exp = Math.pow(10, Math.floor(Math.log10(v)));
	var n = v / exp;
	var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
	return step * exp;
}

function smoothPath(pts) {
	if (!pts.length) return '';
	var d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
	for (var i = 1; i < pts.length - 1; i++) {
		var mx = (pts[i][0] + pts[i + 1][0]) / 2;
		var my = (pts[i][1] + pts[i + 1][1]) / 2;
		d += ' Q' + pts[i][0].toFixed(1) + ' ' + pts[i][1].toFixed(1) + ' ' + mx.toFixed(1) + ' ' + my.toFixed(1);
	}
	var last = pts[pts.length - 1];
	d += ' L' + last[0].toFixed(1) + ' ' + last[1].toFixed(1);
	return d;
}

function rateUnitScale(bits) {
	if (bits >= 1e9) return 1e9;
	if (bits >= 1e6) return 1e6;
	if (bits >= 1e3) return 1e3;
	return 1;
}

function rateUnitName(scale) {
	return scale === 1e9 ? 'Gbps' : scale === 1e6 ? 'Mbps' : scale === 1e3 ? 'Kbps' : 'bps';
}

function niceNumLabel(v) {
	if (v >= 100) return v.toFixed(0);
	if (v >= 10) return (Math.round(v * 10) / 10).toString();
	return (Math.round(v * 100) / 100).toString();
}

function downsample(list, maxN) {
	if (list.length <= maxN) return list;
	var out = [], step = list.length / maxN;
	for (var i = 0; i < maxN; i++) {
		var a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step)), b2 = Math.min(list.length, b);
		var rx = 0, tx = 0, c = 0, t = list[a].t;
		for (var j = a; j < b2; j++) {
			rx += list[j].rx; tx += list[j].tx; c++;
			t = list[j].t;
		}
		out.push({ t: t, rx: c ? rx / c : 0, tx: c ? tx / c : 0 });
	}
	return out;
}

function trafficSamples(range) {
	var now = Date.now();
	var live = state.samples || [];
	var firstLive = live.length ? live[0].t : Infinity;
	var hist = (state.history || []).filter(function (p) { return p && p.t < firstLive - 1000; });
	var all = hist.concat(live.map(function (p) { return { t: p.t, rx: p.rx || 0, tx: p.tx || 0 }; }));
	if (range === 'today') {
		var d0 = new Date(now); d0.setHours(0, 0, 0, 0);
		all = all.filter(function (p) { return p.t >= d0.getTime(); });
		return downsample(all, 180);
	}
	if (range === '7d') {
		var cutoff = now - 7 * 86400000;
		all = all.filter(function (p) { return p.t >= cutoff; });
		return downsample(all, 180);
	}
	all = all.filter(function (p) { return p.t >= now - 15 * 60000; });
	return downsample(all, 300);
}

function renderChart(samples, range) {
	samples = samples || [];
	range = range || state.range || '15m';
	var W = 680, H = 190, PAD = 8;
	var peak = 0;
	samples.forEach(function (s) { peak = Math.max(peak, s.rx, s.tx); });
	var maxBits = niceMax(Math.max(peak * 8 * 1.15, 8192));
	var scale = rateUnitScale(maxBits);
	var unit = rateUnitName(scale);
	var max = maxBits / 8;
	var n = samples.length;

	function pts(key) {
		var out = [];
		for (var i = 0; i < n; i++) {
			var x = n <= 1 ? W / 2 : i * W / (n - 1);
			var y = H - PAD - (Math.min(samples[i][key], max) / max) * (H - PAD * 2);
			out.push([ x, y ]);
		}
		return out;
	}

	var rx = pts('rx'), tx = pts('tx');
	var rxLine = smoothPath(rx), txLine = smoothPath(tx);
	var rxArea = rx.length ? (rxLine + ' L' + rx[rx.length - 1][0].toFixed(1) + ' ' + H + ' L' + rx[0][0].toFixed(1) + ' ' + H + ' Z') : '';
	var txArea = tx.length ? (txLine + ' L' + tx[tx.length - 1][0].toFixed(1) + ' ' + H + ' L' + tx[0][0].toFixed(1) + ' ' + H + ' Z') : '';

	var grid = '';
	for (var g = 0; g <= 4; g++) {
		var gy = PAD + (H - PAD * 2) * g / 4;
		grid += '<line class="ls-grid-line" x1="0" y1="' + gy.toFixed(1) + '" x2="' + W + '" y2="' + gy.toFixed(1) + '"' + (g === 4 ? ' stroke-opacity="0"' : '') + '/>';
	}

	var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
		'<defs>' +
		'<linearGradient id="ls-area-rx" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fb923c" stop-opacity=".34"/><stop offset="1" stop-color="#fb923c" stop-opacity="0"/></linearGradient>' +
		'<linearGradient id="ls-area-tx" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2dd4bf" stop-opacity=".28"/><stop offset="1" stop-color="#2dd4bf" stop-opacity="0"/></linearGradient>' +
		'</defs>' + grid +
		(rxArea ? '<path d="' + rxArea + '" fill="url(#ls-area-rx)"/>' : '') +
		(txArea ? '<path d="' + txArea + '" fill="url(#ls-area-tx)"/>' : '') +
		(rxLine ? '<path d="' + rxLine + '" fill="none" stroke="#fb923c" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' : '') +
		(txLine ? '<path d="' + txLine + '" fill="none" stroke="#2dd4bf" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' : '') +
		'</svg>';

	var yLabels = '';
	for (var yi = 4; yi >= 0; yi--)
		yLabels += '<span>' + niceNumLabel(maxBits * yi / 4 / scale) + '</span>';

	var labelsX = '';
	if (n > 0) {
		var tickFmt = range === '7d' ? fmtDay : fmtClock;
		var span = n > 1 ? samples[n - 1].t - samples[0].t : 0;
		if (range === '15m' && span < 10 * 60000) tickFmt = fmtTime;
		var xs = [];
		for (var ti = 0; ti < 5; ti++) {
			var idx = n <= 1 ? 0 : Math.round((n - 1) * ti / 4);
			xs.push('<span>' + (n <= 1 && ti > 0 ? '' : tickFmt(samples[idx].t)) + '</span>');
		}
		labelsX = xs.join('');
	} else {
		labelsX = '<span>--:--</span><span>--:--</span><span>--:--</span><span>--:--</span><span>--:--</span>';
	}

	return '<div class="ls-traffic-wrap">' +
		'<div class="ls-legend"><span><i class="lg-down"></i>下载 (' + esc(unit) + ')</span><span><i class="lg-up"></i>上传 (' + esc(unit) + ')</span></div>' +
		'<div class="ls-chart">' +
		'<div class="ls-axis-y">' + yLabels + '</div>' +
		'<div class="ls-chart-plot">' + svg + '<div class="ls-axis-x">' + labelsX + '</div></div>' +
		'</div></div>';
}

/* ---------- state ---------- */

var hostIconCache = {};
var ouiLoader = null;

var staticData = { board: null, cpuinfo: null, soc: null };

var REFRESH_KEY = 'lusion-refresh-settings-v1';
var DEFAULT_REFRESH_SETTINGS = { auto: true, interval: 'smart', perf: false };
var REFRESH_INTERVALS = [ '3', '5', '10', 'smart' ];

function normalizeRefreshSettings(raw) {
	raw = raw && typeof raw === 'object' ? raw : {};
	var interval = String(raw.interval == null ? DEFAULT_REFRESH_SETTINGS.interval : raw.interval);
	if (REFRESH_INTERVALS.indexOf(interval) < 0) interval = DEFAULT_REFRESH_SETTINGS.interval;
	return {
		auto: raw.auto !== false,
		interval: interval,
		perf: raw.perf === true
	};
}

function loadRefreshSettings() {
	try {
		return normalizeRefreshSettings(JSON.parse(localStorage.getItem(REFRESH_KEY) || 'null'));
	} catch (e) {
		return normalizeRefreshSettings(null);
	}
}

function saveRefreshSettings(settings) {
	try { localStorage.setItem(REFRESH_KEY, JSON.stringify(normalizeRefreshSettings(settings))); } catch (e) {}
}

var state = {
	prevCpu: null,
	prevNet: null,
	prevPorts: null,
	d: null,
	portTipDev: null,
	portTipPinned: null,
	samples: [],
	pon: null,
	history: loadHistory(),
	range: '15m',
	latency: null,
	latencyBusy: false,
	nat: null,
	natBusy: false,
	natTimer: null,
	npuFlowView: false,
	clientPorts: {},
	wiredHosts: [],
	clientTraffic: {},
	deviceNames: {},
	deviceMeta: {},
	clientsVisible: null,
	clientsQuery: '',
	clientsOnlineOnly: false,
	clientsSort: 'default',
	refreshSettings: loadRefreshSettings(),
	refreshMenuOpen: false,
	refreshBusy: false,
	refreshBusyTimer: null,
	refreshNextAt: 0,
	refreshHighCpuStreak: 0,
	refreshIntervalMs: 3000,
	visibleCards: {},
	snapshotOffUntil: 0,
	lastChartAt: 0,
	detail: null,
	homeOrder: HOME_ORDER.slice(),
	homeWidthsRaw: {},
	homeWidths: null,
	homeDefaultWidths: null,
	layoutEditing: false,
	layoutSaving: false,
	collapsed: (function () {
		try {
			var v = JSON.parse(localStorage.getItem(CARD_KEY) || '[]');
			return Array.isArray(v) ? v : [];
		} catch (e) { return []; }
	})()
};

/* ---------- data collection ---------- */

/* Slow-moving probes are cached briefly on the client so the 3 s poll only
 * hits the router for metrics that actually need live sampling. This cuts
 * background rpcd/ubus calls sharply and keeps the UI responsive on routers
 * with a weak CPU. */
var slowCache = {};

function cachedCall(key, ttl, loader) {
	var now = Date.now();
	var hit = slowCache[key];
	if (hit && now - hit.t < ttl)
		return Promise.resolve(hit.v);
	return Promise.resolve().then(loader).then(function (v) {
		slowCache[key] = { t: Date.now(), v: v };
		return v;
	}).catch(function () {
		return hit ? hit.v : null;
	});
}

function pickMain(ifaces) {
	ifaces = ifaces || [];
	var wan = ifaces.filter(function (i) { return i.interface === 'wan' || i.interface === 'wan6'; })[0];
	if (wan && wan.up) return { main: wan, isWan: true };
	var def = ifaces.filter(function (i) { return i.defaultroute && i.up && i.interface !== 'loopback'; })[0];
	if (def) return { main: def, isWan: true };
	var lan = ifaces.filter(function (i) { return i.interface === 'lan'; })[0];
	if (lan) return { main: lan, isWan: false };
	var any = ifaces.filter(function (i) { return i.up && i.interface !== 'loopback'; })[0];
	return { main: any || null, isWan: false };
}

function firstAddr(iface, key) {
	if (!iface || !Array.isArray(iface[key]) || !iface[key].length) return '';
	var list = iface[key];
	if (/^ipv6-/.test(key)) {
		/* prefer global unicast; never show link-local fe80:: as "the" IPv6 address */
		for (var i = 0; i < list.length; i++) {
			var a = String(list[i].address || '');
			if (!/^fe80:/i.test(a))
				return a;
		}
		return '';
	}
	return list[0].address || '';
}

/* rx/tx byte counters of a netdev, taken from ubus network.device status
 * (same source Carbon uses) with /proc/net/dev as a fallback. */
function devCounter(devices, net, dev) {
	/* /proc/net/dev is read every poll and stays live even while the heavier
	   network.device.status RPC is cached for several seconds. */
	if (net && dev && net[dev])
		return net[dev];
	var d = (devices && dev && devices[dev]) || null;
	if (d && d.statistics && d.statistics.rx_bytes != null)
		return { rx: Number(d.statistics.rx_bytes) || 0, tx: Number(d.statistics.tx_bytes) || 0 };
	return null;
}

function boardInfo() {
	if (staticData.board)
		return Promise.resolve(staticData.board);
	return callBoard().then(function (v) {
		if (v) staticData.board = v;
		return v || {};
	}).catch(function () { return null; });
}

function readStaticText(path, key) {
	if (staticData[key] != null)
		return Promise.resolve(staticData[key]);
	return readText(path).then(function (v) {
		if (v != null) staticData[key] = v;
		return v;
	});
}

function readStaticExec(path, key) {
	if (staticData[key] != null)
		return Promise.resolve(staticData[key]);
	return fs.exec(path).catch(function () { return null; }).then(function (v) {
		if (v != null) staticData[key] = v;
		return v;
	});
}

function overviewSnapshot() {
	if (state.snapshotOffUntil && Date.now() < state.snapshotOffUntil)
		return Promise.resolve(null);
	return callOverviewSnapshot().then(function (s) {
		if (!s || s.ok !== true || !Array.isArray(s.ifaces) || !s.devices)
			throw new Error('invalid snapshot');
		state.snapshotOffUntil = 0;
		return s;
	}).catch(function () {
		/* Older rpcd session without the new ucode object/ACL: fall back to
		   the individual calls for a minute instead of retrying every poll. */
		state.snapshotOffUntil = Date.now() + 60000;
		return null;
	});
}

function loadTempValue() {
	return cachedCall('temp', 30000, function () {
		return readTemps().then(function (t) {
			if (t != null) return t;
			return fs.exec('/usr/libexec/lusion-temp').catch(function () { return null; }).then(parseTempRes);
		});
	});
}

function collect(fast) {
	state.lastCollectAt = Date.now();
	/* Do not run the per-client traffic helper while the clients card is off-screen.
	   Keep the live cadence bounded while it is visible (or IO is unavailable).
	   The client list and its live rates refresh every 3 s while visible; keep a
	   longer cache only while the card is hidden so off-screen polling stays cheap. */
	var skipTraffic = !!(fast || state.clientsVisible === false);
	var clientsTtl = state.clientsVisible === false ? 12000 : 2500;
	return overviewSnapshot().then(function (snap) {
		var s = snap || {};
		var tempP = snap && s.temp != null ? Promise.resolve(s.temp) : loadTempValue();
		return Promise.all([
			boardInfo(),
			cachedCall('info', 9000, function () { return callInfo().catch(function () { return null; }); }),
			snap ? s.ifaces : cachedCall('ifaces', 12000, function () { return callIfaces().catch(function () { return null; }); }),
			snap ? s.devices : cachedCall('devices', 15000, function () { return callDevices().catch(function () { return null; }); }),
			cachedCall('leases', 12000, function () { return callLeases(); }),
			snap ? s.stat : readText('/proc/stat'),
			snap ? s.meminfo : readText('/proc/meminfo'),
			snap ? s.netdev : readText('/proc/net/dev'),
			snap ? s.ct_count : readText('/proc/sys/net/netfilter/nf_conntrack_count'),
			snap ? s.ct_max : readText('/proc/sys/net/netfilter/nf_conntrack_max'),
			tempP,
			cachedCall('pon', 27000, function () { return fs.exec('/usr/libexec/lusion-pon').catch(function () { return null; }); }),
			/* Avoid the vendor luci.client-traffic snapshot RPC: large flowtable snapshots
			   can crash rpcd on some targets (e.g. ZWRT/ZX279133), dropping LuCI sessions.
			   Per-client rates come from the bundled helper below instead. */
			Promise.resolve(null),
			fast ? Promise.resolve(null) : cachedCall('wired', 24000, function () { return callWired().catch(function () { return null; }); }),
			fast ? Promise.resolve(null) : cachedCall('usb', 33000, function () { return fs.exec('/usr/libexec/lusion-usb').catch(function () { return null; }); }),
			cachedCall('wifi', 30000, function () { return fs.exec('/usr/libexec/lusion-wifi').catch(function () { return null; }); }),
			snap ? s.cpufreq : cachedCall('cpufreq', 6000, readCpuFreq),
			fast ? Promise.resolve(null) : cachedCall('wifiTemp', 39000, function () { return fs.exec('/usr/libexec/lusion-wifi-temp').catch(function () { return null; }); }),
			cachedCall('npu', 18000, function () { return fs.exec('/usr/libexec/lusion-npu').catch(function () { return null; }); }),
			readStaticText('/proc/cpuinfo', 'cpuinfo'),
			readStaticExec('/usr/libexec/lusion-soc', 'soc'),
			cachedCall('hostHints', 60000, function () { return callHostHints().catch(function () { return null; }); }),
			cachedCall('history', 36000, function () { return readText('/tmp/luci-client-history.json'); }),
			cachedCall('arp', 12000, function () { return fs.exec('/usr/libexec/luci-arp').catch(function () { return null; }); }),
			cachedCall('clients', clientsTtl, function () { return fs.exec('/usr/libexec/lusion-clients').catch(function () { return null; }); }),
			skipTraffic ? Promise.resolve(null) : cachedCall('traffic', 2500, function () { return fs.exec('/usr/libexec/lusion-client-traffic').catch(function () { return null; }); }),
			snap ? s.flowtable : cachedCall('flowtable', 6000, function () { return readText('/proc/net/nf_flowtable_summary'); }),
			snap ? s.nss : cachedCall('nss', 6000, readNssLoad),
			snap ? s.ecm : cachedCall('ecm', 6000, readEcmCount),
			snap ? s.route : cachedCall('route', 12000, function () { return readText('/proc/net/route'); }),
			cachedCall('mwan3', 60000, function () { return fs.exec('/usr/libexec/lusion-mwan3-exit').catch(function () { return null; }); })
		]);
	}).then(function (r) {
		var now = Date.now();
		var d = {
			board: r[0] || {},
			info: r[1] || {},
			ifaces: Array.isArray(r[2]) ? r[2] : ((r[2] && r[2].interface) || []),
			devices: r[3] || {},
			leases: ((r[4] && r[4].dhcp_leases) || []).filter(Boolean),
			mem: parseMeminfo(r[6]),
			net: parseProcNetDev(r[7]),
			conn: r[8] != null ? parseInt(r[8], 10) : null,
			connMax: r[9] != null ? parseInt(r[9], 10) : null,
			temp: r[10],
			pon: parsePon(r[11]),
			usbPorts: parseUsb(r[14]),
			wifi: parseWifiRes(r[15]),
			cpuFreq: parseFreq(r[16]),
			wifiTemp: parseTempRes(r[17]),
			npuFreq: parseNpuFreq(r[18]),
			cpuModel: parseCpuModel(r[19]),
			socModel: parseSocModel(r[20]),
			flowtable: parseFlowtableSummary(r[26]),
			nssLoad: parseNssLoad(r[27]),
			ecmCount: parseEcmCount(r[28]),
			defaultDev: r[29] != null ? parseDefaultDevs(r[29]) : null,
			mwan3Ifaces: parseMwan3Ifaces(r[30]),
			pendingClient: skipTraffic,
			now: now
		};

		if (r[12] && r[12].clients && typeof r[12].clients === 'object') {
			state.clientTraffic = r[12].clients;
		}
		d.clientTraffic = Object.assign({}, state.clientTraffic || {});
		var ports = {}, wiredHosts = [];
		if (r[13] && Array.isArray(r[13].hosts)) {
			r[13].hosts.forEach(function (h) {
				if (!h || !h.mac || !h.port) return;
				ports[String(h.mac).toUpperCase()] = h.port;
				wiredHosts.push(h);
			});
			state.clientPorts = ports;
			state.wiredHosts = wiredHosts;
		}
		d.clientPorts = state.clientPorts || {};
		d.leases6 = ((r[4] && r[4].dhcp6_leases) || []).filter(Boolean);
		d.hostHints = (r[21] && r[21].hosts) ? r[21].hosts : (r[21] || {});
		d.clientHistory = parseJsonText(r[22]) || {};
		d.arpClients = parseArpClients(r[23]);
		d.arpAvailable = !!(r[23] && r[23].code === 0);
		d.netMap = parseClientNetMap(r[24]);
		d.ipTraffic = parseClientTrafficFallback(r[25]);
		if (d.netMap && d.netMap.stations && Array.isArray(d.wifi)) {
			var wifiCounts = {};
			Object.keys(d.netMap.stations).forEach(function (mac) {
				var ifname = d.netMap.stations[mac];
				wifiCounts[ifname] = (wifiCounts[ifname] || 0) + 1;
			});
			d.wifi.forEach(function (w) {
				if (!w || !Array.isArray(w.ifnames)) return;
				var n = 0;
				w.ifnames.forEach(function (ifname) { n += wifiCounts[ifname] || 0; });
				if (n > (Number(w.stations) || 0)) w.stations = n;
				if (Array.isArray(w.nodes)) {
					w.nodes.forEach(function (node) {
						if (!node) return;
						if (node.ifname && wifiCounts[node.ifname] != null) node.stations = wifiCounts[node.ifname];
						else if (!node.ifname) node.stations = n || node.stations;
					});
				}
			});
		}
		d.wiredHosts = state.wiredHosts || [];
		d.clients = buildClientList(d);

		var cpu = parseCpu(r[5]);
		var prevCpu = state.prevCpu;
		d.cpuX86 = isX86Arch(r[0], r[19]);
		if (cpu && prevCpu) {
			var dt = cpu.total - prevCpu.total;
			var di = cpu.idle - prevCpu.idle;
			d.cpu = dt > 0 ? Math.max(0, Math.min(100, (1 - di / dt) * 100)) : null;
		} else {
			d.cpu = null;
		}
		if (cpu) {
			var prevCoreMap = {};
			((prevCpu && prevCpu.perCore) || []).forEach(function (c) { prevCoreMap[c.id] = c; });
			d.cpuCoresUsage = (cpu.perCore || []).map(function (c) {
				var p = prevCoreMap[c.id];
				var pct = null;
				if (p) {
					var cdt = c.total - p.total;
					var cdi = c.idle - p.idle;
					if (cdt > 0) pct = Math.max(0, Math.min(100, (1 - cdi / cdt) * 100));
				}
				return { id: c.id, pct: pct };
			});
			state.prevCpu = cpu;
		} else {
			d.cpuCoresUsage = null;
		}
		d.cpuCores = cpu && cpu.cores ? cpu.cores : null;

		var pick = pickMain(d.ifaces);
		d.main = pick.main;
		d.isWan = pick.isWan;
		d.up = !!(d.main && d.main.up);
		/* IPv6 on PPPoE/dhcp WAN usually lives in the companion wan6 interface (same l3_device),
		   not in the IPv4 'wan' interface picked above */
		if (d.main) {
			var mainDev = d.main.l3_device || d.main.device || '';
			var hasV6 = firstAddr(d.main, 'ipv6-address') !== '' || (Array.isArray(d.main['ipv6-prefix']) && d.main['ipv6-prefix'].length);
			if (!hasV6) {
				d.wan6 = d.ifaces.filter(function (i) {
					if (i === d.main) return false;
					if (i.interface === 'wan6') return true;
					var dev = i.l3_device || i.device || '';
					return !!dev && dev === mainDev && (firstAddr(i, 'ipv6-address') !== '' || (Array.isArray(i['ipv6-prefix']) && i['ipv6-prefix'].length));
				})[0] || null;
			}
		}

		var dev = (d.main && (d.main.l3_device || d.main.device)) || '';
		var cnt = devCounter(d.devices, d.net, dev);
		if (!cnt && d.main && d.main.device && d.main.device !== dev) {
			dev = d.main.device;
			cnt = devCounter(d.devices, d.net, dev);
		}
		d.dev = dev;

		if (cnt) {
			if (state.prevNet && state.prevNet.dev === dev) {
				var dtSec = (now - state.prevNet.t) / 1000;
				if (dtSec > 0) {
					d.rx = Math.max(0, (cnt.rx - state.prevNet.rx) / dtSec);
					d.tx = Math.max(0, (cnt.tx - state.prevNet.tx) / dtSec);
				}
			}
			state.prevNet = { dev: dev, rx: cnt.rx, tx: cnt.tx, t: now };
		}
		if (d.rx == null) { d.rx = null; d.tx = null; }

		/* per physical port rx/tx byte-rate sample for the port hover card */
		var prevPorts = state.prevPorts || {};
		var nextPorts = {};
		d.portRates = {};
		var allDevs = {};
		Object.keys(d.devices || {}).forEach(function (n) { allDevs[n] = 1; });
		Object.keys(d.net || {}).forEach(function (n) { allDevs[n] = 1; });
		Object.keys(allDevs).forEach(function (name) {
			var c = devCounter(d.devices, d.net, name);
			if (!c) return;
			var pp = prevPorts[name];
			if (pp) {
				var pdt = (now - pp.t) / 1000;
				if (pdt > 0)
					d.portRates[name] = {
						rx: Math.max(0, (c.rx - pp.rx) / pdt),
						tx: Math.max(0, (c.tx - pp.tx) / pdt)
					};
			}
			nextPorts[name] = { rx: c.rx, tx: c.tx, t: now };
		});
		state.prevPorts = nextPorts;
		state.d = d;
		/* Check the router-side NAT cache right away; a hit returns in a few
		 * milliseconds without waiting for the gateway latency probe. */
		queueNatProbe(d);

		state.pon = d.pon;

		if (d.rx != null || state.samples.length)
			state.samples.push({ t: now, rx: d.rx || 0, tx: d.tx || 0 });
		if (state.samples.length > MAX_SAMPLES)
			state.samples.splice(0, state.samples.length - MAX_SAMPLES);
		if (d.rx != null)
			recordHistory(now, d.rx, d.tx);
		maybeRefreshLatency(d);

		return d;
	});
}

/* ---------- rendering helpers ---------- */

function cardToggle(name) {
	var collapsed = state.collapsed.indexOf(name) >= 0;
	return '<button type="button" class="ls-card-toggle" data-card-toggle="' + name + '" aria-label="收起或展开" title="' + (collapsed ? '展开' : '收起') + '">' + (collapsed ? '+' : '−') + '</button>';
}

function cardOpen(name) {
	return state.collapsed.indexOf(name) < 0 ? '' : ' collapsed';
}

function normalizeHomeOrder(raw) {
	var items = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(',') : []);
	var out = [], seen = {};
	items.forEach(function (item) {
		var id = String(item == null ? '' : item).trim();
		if (HOME_ORDER.indexOf(id) >= 0 && !seen[id]) {
			seen[id] = true;
			out.push(id);
		}
	});
	HOME_ORDER.forEach(function (id) {
		if (!seen[id])
			out.push(id);
	});
	return out;
}

function defaultHomeWidths(hasPon, hasWifi) {
	var w = {};
	HOME_ORDER.forEach(function (id) { w[id] = HOME_WIDTHS[id]; });
	if (hasPon && !hasWifi)
		w.pon = 12;
	else if (!hasPon && hasWifi)
		w.wifi = 12;
	return w;
}

function parseHomeWidths(raw) {
	var out = {};
	if (typeof raw !== 'string')
		return out;
	raw.split(',').forEach(function (item) {
		var parts = String(item || '').split(':');
		if (parts.length !== 2)
			return;
		var id = parts[0].trim();
		var n = parseInt(parts[1].trim(), 10);
		if (HOME_ORDER.indexOf(id) >= 0 && HOME_WIDTH_VALUES.indexOf(n) >= 0)
			out[id] = n;
	});
	return out;
}

function normalizeHomeWidths(raw, defaults) {
	var base = defaults || HOME_WIDTHS;
	var out = {};
	HOME_ORDER.forEach(function (id) {
		var d = Number(base[id]);
		out[id] = HOME_WIDTH_VALUES.indexOf(d) >= 0 ? d : HOME_WIDTHS[id];
	});
	if (raw && typeof raw === 'object') {
		HOME_ORDER.forEach(function (id) {
			var n = Number(raw[id]);
			if (HOME_WIDTH_VALUES.indexOf(n) >= 0)
				out[id] = n;
		});
	}
	return out;
}

function homeWidthsToParam(widths) {
	var w = normalizeHomeWidths(widths);
	return HOME_ORDER.map(function (id) { return id + ':' + w[id]; }).join(',');
}

function homeWidthClass(w) {
	return 'ls-col-' + (HOME_WIDTH_VALUES.indexOf(Number(w)) >= 0 ? Number(w) : 8);
}

function homeWidthValue(id) {
	var w = state.homeWidths && Number(state.homeWidths[id]);
	return HOME_WIDTH_VALUES.indexOf(w) >= 0 ? w : (HOME_WIDTHS[id] || 8);
}

function homeWidthControl(id) {
	var cur = homeWidthValue(id);
	var opts = [
		[ 12, '整行', '占满整行' ],
		[ 8, '宽', '宽 2/3' ],
		[ 4, '窄', '窄 1/3' ]
	];
	return '<div class="ls-width-ctl" role="group" aria-label="卡片宽度" title="卡片宽度" data-width-card="' + id + '">' +
		opts.map(function (o) {
			var active = cur === o[0];
			return '<button type="button" class="ls-width-btn' + (active ? ' active' : '') + '" data-width-set="' + o[0] + '" aria-pressed="' + (active ? 'true' : 'false') + '" title="' + o[2] + '">' + o[1] + '</button>';
		}).join('') +
	'</div>';
}

function dragHandle() {
	return '<button type="button" class="ls-drag-handle" aria-label="拖动排序" title="拖动排序">' + ICON.grip + '</button>';
}

function fixedBadge() {
	return '<span class="ls-lock-badge" aria-hidden="true">' + ICON.lock + '<span>固定</span></span>';
}

function layoutBarHtml() {
	if (state.layoutEditing) {
		return '<div class="ls-layout-bar is-editing" id="ls-layout-bar">' +
			'<span class="ls-layout-chip">编辑布局</span>' +
			'<span class="ls-layout-title">拖动卡片调整顺序</span>' +
			'<span class="ls-layout-hint">顶部概览与 KPI 固定 · 拖动排序 · 点击「整行 / 宽 / 窄」切换宽度</span>' +
			'<span class="ls-layout-actions">' +
				'<button type="button" class="ls-layout-btn ghost" data-layout-action="reset">重置默认</button>' +
				'<button type="button" class="ls-layout-btn primary" data-layout-action="done">完成</button>' +
			'</span>' +
			'<span class="ls-layout-hint-mobile">拖动排序 · 松手自动保存</span>' +
		'</div>';
	}
	return '<div class="ls-layout-bar" id="ls-layout-bar"></div>';
}

function heroHtml(d, accessHost) {
	var board = d.board || {};
	var title = board.hostname || 'OpenWrt';
	var dist = (board.release && board.release.distribution) || 'OpenWrt';
	var fw = [ board.release && board.release.distribution, board.release && board.release.version ].filter(Boolean).join(' ') || 'OpenWrt';
	var model = board.model || '';
	var kernel = board.kernel ? String(board.kernel).trim() : '';
	var kernelHtml = kernel
		? '<span class="ls-hero-kernel"><span class="ls-hero-sep" aria-hidden="true">·</span><span class="ls-hero-kico" aria-hidden="true">' + ICON.term + '</span><span class="ls-hero-kv">Linux ' + esc(kernel) + '</span></span>'
		: '';
	var statusPill = d.up
		? '<span class="ls-pill ok"><i class="ls-dot"></i>网络正常</span>'
		: '<span class="ls-pill err"><i class="ls-dot"></i>网络未连接</span>';

	return '<section class="ls-hero">' +
		'<div class="ls-hero-main">' +
		'<span class="ls-hero-logo">' + ICON.logo + '</span>' +
		'<div style="min-width:0">' +
		'<h1 title="' + esc(title + (model ? ' · ' + model : '')) + '">' + esc(title) + '</h1>' +
		'<div class="ls-hero-sub">' +
			'<span class="ls-hero-fw">' + esc(fw + (model ? ' · ' + model : '') + ' · LuCI') + '</span>' +
			'<span class="ls-hero-dist">' + esc(dist) + '</span>' +
			kernelHtml +
		'</div>' +
		'</div></div>' +
		'<div class="ls-hero-meta">' +
		statusPill +
		'<div class="ls-hero-item ls-hero-access" title="访问地址：' + esc(accessHost || '--') + '"><span class="ls-ico">' + ICON.link + '</span><div><div class="ls-hero-k">访问地址</div><div class="ls-hero-v">' + esc(accessHost || '--') + '</div></div></div>' +
		'<div class="ls-hero-item ls-hero-uptime" title="设备运行时间"><span class="ls-ico">' + ICON.clock + '</span><div><div class="ls-hero-k"><span class="ls-hero-k-desktop">运行</span><span class="ls-hero-k-mobile">设备运行时间</span></div><div class="ls-hero-v">' + esc(fmtUptime(d.info && d.info.uptime)) + '</div></div></div>' +
		'</div>' + fixedBadge() + '</section>';
}

function kpiHtml(d) {
	var rx = fmtRate(d.rx, 'kpi-rx'), tx = fmtRate(d.tx, 'kpi-tx');
	return '<section class="ls-kpis">' +
		'<div class="ls-kpi"><div class="ls-kpi-head"><span class="ls-ico down">' + ICON.down + '</span>下载速率</div>' +
		'<div class="ls-kpi-val down" id="ls-kpi-rx">' + rx.v + ' <small>' + rx.u + '</small></div>' +
		'<span class="ls-kpi-wm down" aria-hidden="true">' + ICON.down + '</span></div>' +
		'<div class="ls-kpi"><div class="ls-kpi-head"><span class="ls-ico up">' + ICON.up + '</span>上传速率</div>' +
		'<div class="ls-kpi-val up" id="ls-kpi-tx">' + tx.v + ' <small>' + tx.u + '</small></div>' +
		'<span class="ls-kpi-wm up" aria-hidden="true">' + ICON.up + '</span></div>' +
		'<div class="ls-kpi"><div class="ls-kpi-head"><span class="ls-ico">' + ICON.link + '</span>连接数</div>' +
		'<div class="ls-kpi-val" id="ls-kpi-conn">' + (d.conn != null ? d.conn : '--') + ' <small>/ ' + (d.connMax != null ? d.connMax : '--') + '</small></div>' +
		'<span class="ls-kpi-wm link" aria-hidden="true">' + ICON.link + '</span></div>' +
		'<div class="ls-kpi ls-kpi-online" role="button" tabindex="0" data-kpi-online aria-label="查看在线客户端" title="查看在线客户端">' +
		'<span class="ls-kpi-link-tip" aria-hidden="true">点击查看在线客户端</span>' +
		'<div class="ls-kpi-head"><span class="ls-ico">' + ICON.device + '</span>在线终端</div>' +
		'<div class="ls-kpi-val" id="ls-kpi-leases">' + clientOnlineTotalHtml(d) + '</div>' +
		'<span class="ls-kpi-wm online" aria-hidden="true">' + ICON.device + '</span></div>' +
		'</section>';
}

function fmtPair(usedBytes, totalBytes) {
	if (usedBytes == null || totalBytes == null) return '--';
	var u = fmtBytes(usedBytes), t = fmtBytes(totalBytes);
	var um = /^([0-9.]+)\s*(\S+)$/.exec(u), tm = /^([0-9.]+)\s*(\S+)$/.exec(t);
	if (um && tm && um[2] === tm[2]) return um[1] + ' / ' + tm[1] + ' ' + tm[2];
	return u + ' / ' + t;
}

function cpuCoreRowsHtml(cores) {
	var multi = cores.length >= 2;
	return '<div class="ls-hw-cores' + (multi ? ' is-multi' : '') + '">' + cores.map(function (c) {
		var pct = c.pct != null ? Math.max(0, Math.min(100, Number(c.pct))) : null;
		var tone = pct == null ? '' : (pct >= 80 ? ' tone-danger' : (pct >= 60 ? ' tone-warn' : ''));
		var fillCls = 'ls-hw-core-fill' + tone + (pct == null ? ' is-empty' : (pct <= 0 ? ' is-zero' : ''));
		var pctTxt = pct == null ? '--' : pct.toFixed(0) + '%';
		return '<div class="ls-hw-core" title="核心 ' + esc(c.id) + ' 占用 ' + esc(pctTxt) + '">' +
			'<span class="ls-hw-core-k">C' + esc(c.id) + '</span>' +
			'<div class="ls-hw-core-track"><div class="' + fillCls + '" style="width:' + (pct == null ? 0 : pct).toFixed(1) + '%"></div></div>' +
			'<strong class="ls-hw-core-v">' + esc(pctTxt) + '</strong></div>';
	}).join('') + '</div>';
}

function npuInlineHtml(d) {
	if (d.cpuX86) return '';
	var hasFlow = !!(d.flowtable && d.flowtable.hw != null);
	var hasNss = d.ecmCount != null;
	/* Keep the 3-column grid to one row: NSS + flowtable already fill all
	   three tiles, so drop the frequency tile instead of wrapping a 4th. */
	var showFreq = !(hasNss && hasFlow) && (hasFlow || d.npuFreq != null);
	if (!hasFlow && !hasNss && !showFreq) return '';
	var m = npuMetrics(d);
	var hwTxt = m.hw == null ? '--' : String(m.hw);
	var flowTxt = m.flow == null ? '--' : String(m.flow);
	var freqTxt = d.npuFreq == null ? '--' : String(d.npuFreq);
	var flowView = !!state.npuFlowView;
	var tiles = '';
	if (hasNss) {
		var nssCount = Math.max(0, Number(d.ecmCount) || 0);
		tiles += '<div class="ls-hw-npu-tile">' +
			'<span class="ls-hw-npu-k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>NSS 硬件加速</span>' +
			'<span class="ls-hw-npu-v' + (nssCount > 0 ? ' is-on' : '') + '">' + esc(String(nssCount)) + '<small>条</small></span>' +
			'<span class="ls-hw-npu-s">NSS 加速连接</span>' +
		'</div>';
	}
	if (hasFlow) {
		tiles += '<div class="ls-hw-npu-tile">' +
			'<span class="ls-hw-npu-k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2z"/></svg>NPU 硬件加速</span>' +
			'<span class="ls-hw-npu-v' + (m.on ? ' is-on' : '') + '">' + (m.on ? '开' : '关') + '</span>' +
			'<span class="ls-hw-npu-s">' + (m.on ? '硬件转发已生效' : '当前未启用') + '</span>' +
		'</div>' +
		'<div class="ls-hw-npu-tile is-switch' + (flowView ? ' is-flow' : '') + '" role="button" tabindex="0" data-npu-toggle aria-pressed="' + (flowView ? 'true' : 'false') + '" title="' + (flowView ? '切换显示硬件卸载数量' : '切换显示 Flow 数量') + '" aria-label="' + (flowView ? '切换显示硬件卸载数量' : '切换显示 Flow 数量') + '">' +
			'<span class="ls-hw-npu-toggle" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.4 5.2h9.2M9.2 2.8l2.4 2.4-2.4 2.4M13.6 10.8H4.4M6.8 8.4l-2.4 2.4 2.4 2.4"/></svg></span>' +
			(flowView
				? '<span class="ls-hw-npu-k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M8 10h8M8 14h5"/></svg>FLOW</span>' +
				  '<span class="ls-hw-npu-v">' + esc(flowTxt) + (m.flow == null ? '' : '<small>条</small>') + '</span>' +
				  '<span class="ls-hw-npu-s">软件转发流</span>'
				: '<span class="ls-hw-npu-k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7.5 11 12 15.5 16.5 11"/><path d="M4 19h16"/></svg>卸载</span>' +
				  '<span class="ls-hw-npu-v">' + esc(hwTxt) + (m.hw == null ? '' : '<small>条</small>') + '</span>' +
				  '<span class="ls-hw-npu-s">硬件卸载流</span>') +
		'</div>';
	}
	if (showFreq) {
		tiles += '<div class="ls-hw-npu-tile">' +
			'<span class="ls-hw-npu-k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="M12 13.5l3.6-3.6"/><circle cx="12" cy="14" r="1.4"/></svg>NPU 频率</span>' +
			'<span class="ls-hw-npu-v">' + esc(freqTxt) + (d.npuFreq == null ? '' : '<small>MHz</small>') + '</span>' +
			'<span class="ls-hw-npu-s">' + (hasFlow ? '当前 PPU 频率' : 'NPU 时钟频率') + '</span>' +
		'</div>';
	}
	var tileCount = (hasNss ? 1 : 0) + (hasFlow ? 2 : 0) + (showFreq ? 1 : 0);
	return '<div class="ls-hw-npu-grid' + (tileCount <= 1 ? ' is-single' : '') + '">' + tiles + '</div>';
}

function resourcesBody(d) {
	var cs = npuCpuStats(d);
	var cpuTone = cs.pct == null ? '' : (cs.pct >= 80 ? 'danger' : (cs.pct >= 60 ? 'warn' : ''));
	var segTone = cpuTone ? ' tone-' + cpuTone : '';
	var segs = '';
	for (var i = 0; i < 6; i++)
		segs += '<span class="ls-hw-cpu-seg' + segTone + (i < cs.onSegs ? ' is-on' : '') + '"></span>';
	var nssHtml = '';
	if (d.nssLoad != null && !isNaN(d.nssLoad)) {
		var nssPct = Math.max(0, Math.min(100, Number(d.nssLoad)));
		nssHtml = '<span class="ls-hw-nss-pill' + (nssPct > 0 ? ' is-on' : '') + '" title="NSS 协处理器负载 · QWRT cpu_load_ubi">' +
			'<i></i>NSS <strong>' + nssPct.toFixed(0) + '%</strong></span>';
	}
	var cpuBadge = cpuTone === 'danger' ? '<span class="ls-hw-badge is-danger">过高</span>'
		: (cpuTone === 'warn' ? '<span class="ls-hw-badge is-warn">偏高</span>' : '');
	var cpuBlock = '<div class="ls-hw-cpu-card' + (cpuTone ? ' is-' + cpuTone : '') + '">' +
		'<div class="ls-hw-cpu-card-top">' +
			'<span class="ls-hw-cpu-card-title"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>CPU 占用率' + cpuBadge + '</span>' +
			'<strong class="ls-hw-cpu-card-v">' + esc(cs.pctTxt) + '</strong>' +
			nssHtml +
		'</div>' +
		'<div class="ls-hw-cpu-segs">' + segs + '</div>' +
		'<div class="ls-hw-cpu-foot">' +
			'<span class="ls-hw-cpu-foot-l"><b>' + esc(cs.name) + '</b> · ' + esc(cs.spec) + '</span>' +
			(cs.coreTxt ? '<span class="ls-hw-cpu-foot-r">' + esc(cs.coreTxt) + '</span>' : '') +
		'</div>' +
	'</div>';

	var mem = d.mem;
	var memPct = mem && mem.total ? mem.used / mem.total * 100 : null;
	var memBarW = memPct == null ? 0 : Math.min(100, Math.max(2, memPct));
	var memTone = memPct == null ? 'down' : (memPct >= 85 ? 'danger' : (memPct >= 70 ? 'warn' : 'down'));
	var memText = mem ? fmtPair(mem.used, mem.total) : '--';
	var memBadge = memTone === 'danger' ? '<span class="ls-hw-badge is-danger">过高</span>'
		: (memTone === 'warn' ? '<span class="ls-hw-badge is-warn">偏高</span>' : '');
	var memAvail = mem && mem.total ? Math.max(0, mem.total - mem.used) : null;

	var root = d.info && d.info.root ? d.info.root : null;
	var stPct = null, stText = '--', stUsed = null, stTotal = null, stAvail = null;
	if (root && root.total) {
		stTotal = Number(root.total) * 1024;
		stAvail = Number(root.avail != null ? root.avail : root.free) * 1024;
		stUsed = Math.max(0, stTotal - stAvail);
		stPct = stTotal ? stUsed / stTotal * 100 : null;
		stText = fmtPair(stUsed, stTotal);
	}
	var stBarW = stPct == null ? 0 : Math.min(100, Math.max(2, stPct));
	var stLow = stAvail != null && stAvail < 2 * 1048576;
	var stTone = stLow ? 'danger' : (stPct != null && stPct >= 80 ? 'warn' : 'down');

	var temp = d.temp != null ? d.temp : null;
	var wifiTemp = d.wifiTemp != null ? d.wifiTemp : null;
	var hasWifiTemp = wifiTemp != null || (d.wifi && d.wifi.length);
	var tempAlerts = [];
	function tempGauge(label, val, warnAt, dangerAt) {
		if (val == null) return '';
		var lvl = val >= dangerAt ? 'danger' : (warnAt != null && val >= warnAt ? 'warn' : 'ok');
		var badge = lvl === 'danger' ? '<span class="ls-hw-badge is-danger">过热</span>'
			: (lvl === 'warn' ? '<span class="ls-hw-badge is-warn">偏高</span>' : '');
		if (lvl !== 'ok') tempAlerts.push({ tone: lvl, label: label, val: val });
		var pct = Math.max(8, Math.min(100, ((val - 20) / 70) * 100));
		return '<div class="ls-hw-temp-gauge tone-' + lvl + '">' +
			'<div class="ls-hw-temp-head"><span class="ls-hw-temp-k">' + label + badge + '</span><strong class="ls-hw-temp-v">' + val.toFixed(1) + '°C</strong></div>' +
			'<div class="ls-hw-temp-track"><div class="ls-hw-temp-fill" style="clip-path:inset(0 ' + (100 - pct).toFixed(1) + '% 0 0 round 999px)"></div></div>' +
			'</div>';
	}
	// CPU 温度达到 85°C 才提醒，低于 85°C 一律按正常处理；Wi-Fi 温度沿用原阈值。
	var tempGauges = tempGauge('CPU', temp, null, 85) + (hasWifiTemp ? tempGauge('Wi-Fi', wifiTemp, 62, 75) : '');
	if (!tempGauges) tempGauges = '<span class="ls-hw-temp-empty">此设备未提供温度</span>';
	var tempCls = 'ls-hw-temp-grid' + ((temp != null && hasWifiTemp) ? '' : ' is-single');

	var alerts = [];
	if (cpuTone === 'danger')
		alerts.push({ tone: 'danger', text: 'CPU 过高：建议开启性能模式或检查占用进程' });
	else if (cpuTone === 'warn')
		alerts.push({ tone: 'warn', text: 'CPU 偏高：建议关注高负载任务' });
	if (memTone === 'danger')
		alerts.push({ tone: 'danger', text: '内存过高' + (memAvail != null ? '：可用约 ' + fmtBytes(memAvail) : '') + '，建议检查占用进程' });
	else if (memTone === 'warn')
		alerts.push({ tone: 'warn', text: '内存偏高' + (memAvail != null ? '：可用约 ' + fmtBytes(memAvail) : '') + '，接近预警区间' });
	tempAlerts.forEach(function (a) {
		if (a.tone === 'danger')
			alerts.push({ tone: 'danger', text: '温度过热（' + a.label + ' ' + a.val.toFixed(1) + '°C）：建议检查散热与高负载任务' });
		else
			alerts.push({ tone: 'warn', text: '温度偏高（' + a.label + ' ' + a.val.toFixed(1) + '°C）：已接近预警阈值' });
	});
	var alertsHtml = alerts.length ? '<div class="ls-hw-alerts">' + alerts.map(function (a) {
		return '<div class="ls-hw-alert is-' + a.tone + '"><i></i><span>' + esc(a.text) + '</span></div>';
	}).join('') + '</div>' : '';

	return '<div class="ls-hw">' +
		cpuBlock +
		npuInlineHtml(d) +
		'<div class="ls-hw-metrics">' +
			'<div class="ls-hw-row ls-hw-metric' + (memTone === 'danger' ? ' is-danger' : (memTone === 'warn' ? ' is-warn' : '')) + '">' +
				'<span class="ls-hw-label">内存' + memBadge + '</span>' +
				'<strong class="ls-hw-pct">' + (memPct != null ? memPct.toFixed(0) + '%' : '--') + '</strong>' +
				'<div class="ls-hw-track"><div class="ls-hw-fill tone-' + memTone + '" style="width:' + memBarW.toFixed(1) + '%"></div></div>' +
				'<span class="ls-hw-right" title="' + esc(memText) + '">' + esc(memText) + '</span>' +
			'</div>' +
			'<div class="ls-hw-row ls-hw-metric">' +
				'<span class="ls-hw-label">存储</span>' +
				'<strong class="ls-hw-pct">' + (stPct != null ? stPct.toFixed(0) + '%' : '--') + '</strong>' +
				'<div class="ls-hw-track"><div class="ls-hw-fill tone-' + stTone + '" style="width:' + stBarW.toFixed(1) + '%"></div></div>' +
				'<span class="ls-hw-right' + (stLow ? ' is-warn' : '') + '" title="' + esc(stText) + '">' + esc(stText) + (stLow ? ' (空间不足)' : '') + '</span>' +
			'</div>' +
			'<div class="ls-hw-row ls-hw-temp-row">' +
				'<span class="ls-hw-label">温度</span>' +
				'<div class="' + tempCls + '">' + tempGauges + '</div>' +
			'</div>' +
		'</div>' +
		alertsHtml +
	'</div>';
}

/* ---------- NPU hardware acceleration modal ---------- */

function npuMetrics(d) {
	var ft = d && d.flowtable;
	var hw = ft && ft.hw != null ? Math.max(0, Number(ft.hw) || 0) : null;
	var flow = null;
	if (ft && ft.sw != null)
		flow = Math.max(0, Number(ft.sw) || 0);
	else if (ft && ft.connections != null && hw != null)
		flow = Math.max(0, Number(ft.connections) - hw);
	return { on: hw != null && hw > 0, hw: hw, flow: flow };
}

function npuCpuStats(d) {
	var cpuPct = d && d.cpu != null ? Math.max(0, Math.min(100, Number(d.cpu))) : null;
	var onSegs = cpuPct == null ? 0 : Math.max(cpuPct > 0 ? 1 : 0, Math.round(cpuPct / 100 * 6));
	var coreTxt = (d && Array.isArray(d.cpuCoresUsage) ? d.cpuCoresUsage : []).map(function (c) {
		var pct = c && c.pct != null ? Math.max(0, Math.min(100, Number(c.pct))) : null;
		return 'C' + (c && c.id != null ? c.id : '?') + ' ' + (pct != null ? pct.toFixed(0) + '%' : '--');
	}).join(' · ');
	return {
		pct: cpuPct,
		pctTxt: cpuPct != null ? cpuPct.toFixed(0) + '%' : '--',
		onSegs: onSegs,
		name: (d && (d.socModel || d.cpuModel)) || '--',
		spec: (d && d.cpuCores != null ? d.cpuCores : '--') + ' 核 · ' + cpuFreqLabel(d),
		coreTxt: coreTxt
	};
}

/* ---------- online host device icons (firmware OUI database + type hints) ---------- */

var HOST_SVG = {
	computer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="4" width="14" height="11" rx="1.5"/><path d="M8.5 15v4m-4 0h8M2 12h13"/><rect x="18" y="3" width="4.5" height="17" rx="1"/><path d="M19.7 6h1.1m-1.1 3h1.1m-.55 7.5h.01"/></svg>',
	phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="1.5" width="12" height="21" rx="2.5"/><path d="M10 4h4m-3 15.5h2"/></svg>',
	tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>',
	camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="19" height="12" rx="2.5"/><path d="M8 7l1.5-2.5h5L16 7"/><circle cx="12" cy="13" r="3.4"/></svg>',
	speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><circle cx="12" cy="14" r="3.4"/><circle cx="12" cy="7" r="1.1"/></svg>',
	printer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8V3.5h10V8"/><rect x="3.5" y="8" width="17" height="8" rx="2"/><rect x="7" y="13" width="10" height="7.5" rx="1"/></svg>',
	console: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="19" height="10" rx="4"/><path d="M7 10v4M5 12h4"/><circle cx="16" cy="11" r=".9" fill="currentColor" stroke="none"/><circle cx="18" cy="13" r=".9" fill="currentColor" stroke="none"/></svg>',
	nas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16"/><circle cx="7.5" cy="6" r=".8" fill="currentColor" stroke="none"/><circle cx="7.5" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="7.5" cy="18" r=".8" fill="currentColor" stroke="none"/></svg>',
	iot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="3"/><circle cx="12" cy="12" r="2.5"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
	router: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="12.5" width="18" height="6.5" rx="2"/><path d="M7 12.5V8M17 12.5V8M4.5 7.5l2-2M19.5 7.5l-2-2"/><circle cx="7.5" cy="15.8" r=".8" fill="currentColor" stroke="none"/><circle cx="10.5" cy="15.8" r=".8" fill="currentColor" stroke="none"/></svg>'
};

var HOST_SVG_TITLE = {
	computer: '电脑', phone: '手机', tv: '电视 / 投影', camera: '摄像头',
	speaker: '智能音箱', printer: '打印机', console: '游戏主机',
	nas: 'NAS 存储', iot: '智能设备', router: '路由器 / AP'
};

function loadOui() {
	if (ouiLoader)
		return ouiLoader;
	var p = new Promise(function (resolve) {
		if (window.luciOUI)
			return resolve(window.luciOUI);
		var sc = document.createElement('script');
		sc.src = L.resource('oui/oui.js') + '?v=11';
		sc.onload = function () { resolve(window.luciOUI || null); };
		sc.onerror = function () { resolve(null); };
		document.head.appendChild(sc);
	});
	ouiLoader = p.then(function (oui) {
		if (!oui)
			return null;
		return uci.load('oui').catch(function () {}).then(function () {
			try {
				if (oui.setDevices)
					oui.setDevices(uci.sections('oui', 'device'));
			} catch (e) {}
			return oui;
		});
	});
	return ouiLoader;
}

function loadOui() {
	if (ouiLoader)
		return ouiLoader;
	var p = new Promise(function (resolve) {
		if (window.luciOUI)
			return resolve(window.luciOUI);
		var sc = document.createElement('script');
		sc.src = L.resource('oui/oui.js') + '?v=11';
		sc.onload = function () { resolve(window.luciOUI || null); };
		sc.onerror = function () { resolve(null); };
		document.head.appendChild(sc);
	});
	ouiLoader = p.then(function (oui) {
		if (!oui)
			return null;
		return uci.load('oui').catch(function () {}).then(function () {
			try {
				if (oui.setDevices)
					oui.setDevices(uci.sections('oui', 'device'));
			} catch (e) {}
			return oui;
		});
	});
	return ouiLoader;
}

function hostKindFromName(name) {
	var h = String(name || '').toLowerCase();
	if (!h) return '';
	if (/(camera|ipcam|doorbell|webcam|esp32[-_]?cam|摄像)/.test(h)) return 'camera';
	if (/(soundbox|speaker|homepod|alexa|echo[-_]|soundbar|音箱)/.test(h)) return 'speaker';
	if (/(\btv\b|television|bravia|webos|mitv|projector|投影|机顶盒|电视)/.test(h) || /(^|[-_])(tv|tcl)([-_0-9]|$)/.test(h)) return 'tv';
	if (/(printer|epson|brother|\bprint)/.test(h)) return 'printer';
	if (/(playstation|\bps[45]\b|xbox|nintendo|controller)/.test(h)) return 'console';
	if (/(fnos|synology|qnap|truenas|openmediavault|\bnas\b)/.test(h)) return 'nas';
	if (/(iphone|ipad|ipod|android|oppo|vivo|oneplus|realme|meizu|pixel|galaxy|honor|huawei|redmi|find[-_]?x|mobile|phone)/.test(h)) return 'phone';
	if (/(macbook|imac|thinkpad|desktop|laptop|notebook|workstation|windows|win[-_]|pc[-_])/.test(h)) return 'computer';
	if (/(mesh|router|repeater|access[-_]?point|openwrt)/.test(h)) return 'router';
	if (/(esp_|esp32|esp8266|tuya|smart|sensor|plug|bulb|light|switch|waterpur|purifier|vacuum|robot|mijia|miot|gateway)/.test(h)) return 'iot';
	return '';
}

function isLocalMac(mac) {
	var n = String(mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
	if (n.length < 12) return false;
	return (parseInt(n.slice(0, 2), 16) & 2) !== 0;
}

function localIcon(kind) {
	var k = HOST_SVG[kind] ? kind : 'computer';
	return {
		html: '<span class="ls-host-svg">' + HOST_SVG[k] + '</span>',
		title: HOST_SVG_TITLE[k] || ''
	};
}

function remoteIcon(res) {
	return {
		html: '<img class="ls-host-img" src="' + esc(res.src) + '" alt="" draggable="false">',
		title: res.title || res.slug || ''
	};
}

function pickHostIcon(res, mac, hostname) {
	var custom = metaIcon(mac);
	if (custom) return custom;
	var kind = hostKindFromName(hostname);
	var slug = res && res.slug;
	var brand = !!(res && res.src && slug && [ 'computer', 'phone', 'fnos', 'router' ].indexOf(slug) < 0);

	/* clearly identifiable device categories win over generic/brand icons */
	if ([ 'camera', 'speaker', 'tv', 'printer', 'console', 'nas' ].indexOf(kind) >= 0)
		return localIcon(kind);
	if (brand)
		return remoteIcon(res);
	if (kind)
		return localIcon(kind);
	if (slug === 'fnos')
		return { html: '<img class="ls-host-img" src="' + esc(res.src) + '" alt="" draggable="false">', title: 'fnOS' };
	if (isLocalMac(mac) || slug === 'phone')
		return localIcon('phone');
	return localIcon('computer');
}

function avatarIconMarkup(ic) {
	return ic ? ic.html : '';
}

function applyHostIcon(el, ic) {
	el.classList.add('has-oui');
	el.innerHTML = ic.html;
	el.title = ic.title || '';
	var img = el.querySelector('img');
	if (img) {
		img.addEventListener('error', function () {
			var mac = (el.getAttribute('data-mac') || '').toUpperCase();
			delete hostIconCache[mac];
			applyHostIcon(el, localIcon('computer'));
		});
	}
}

function resolveClientIcons(scope) {
	var nodes = (scope || document).querySelectorAll('.ls-avatar[data-mac]:not([data-icon-done])');
	if (!nodes.length)
		return;
	loadOui().then(function (oui) {
		nodes.forEach(function (el) {
			if (el.getAttribute('data-icon-done'))
				return;
			el.setAttribute('data-icon-done', '1');
			var mac = el.getAttribute('data-mac') || '';
			var name = el.getAttribute('data-hostname') || '';
			var key = mac.toUpperCase();
			var done = function (res) {
				var ic = pickHostIcon(res, mac, name);
				hostIconCache[key] = ic;
				document.querySelectorAll('.ls-avatar[data-mac="' + mac.replace(/"/g, '') + '"]').forEach(function (n) {
					applyHostIcon(n, ic);
				});
			};
			if (oui && oui.resolve) {
				oui.resolve(mac, {}).then(done, function () { done(null); });
			} else {
				done(null);
			}
		});
	});
}

function trafficForMac(mac, d) {
	var c = (d && d.clientTraffic) || {};
	var k = String(mac || '').toUpperCase();
	return c[k] || c[k.toLowerCase()] || null;
}

function normalizeMac(mac) {
	var m = String(mac || '').toUpperCase();
	return /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(m) && m !== '00:00:00:00:00:00' && !(parseInt(m.slice(0, 2), 16) & 1) ? m : null;
}

function normalizeRateAddress(ip) {
	ip = String(ip || '').replace(/\/\d+$/, '');
	var v4 = validation.parseIPv4(ip);
	if (v4) return v4.join('.');
	var v6 = validation.parseIPv6(ip);
	return v6 ? v6.map(function (word) { return word.toString(16); }).join(':') : null;
}

function parseJsonText(txt) {
	if (!txt) return null;
	try { return JSON.parse(String(txt)); } catch (e) { return null; }
}

function parseArpClients(res) {
	var out = [];
	if (!res || res.code !== 0 || !res.stdout) return out;
	String(res.stdout).trim().split(/\n/).forEach(function (line) {
		var f = line.trim().split(/\s+/);
		if (f.length !== 6 || !/^br[-0-9A-Za-z_]*$/i.test(f[5]) || !(parseInt(f[2], 16) & 2)) return;
		if (!validation.parseIPv4(f[0])) return;
		var mac = normalizeMac(f[3]);
		if (!mac) return;
		out.push({ ipaddr: f[0], macaddr: mac, interface: f[5] });
	});
	return out;
}

function parseClientNetMap(res) {
	var out = { ports: {}, stations: {}, station_info: {}, online: null, neigh: {}, hasNeigh: false, presence: {} };
	if (!res || res.code !== 0 || !res.stdout) return out;
	var txt = String(res.stdout).trim();
	var a = txt.indexOf('{'), b = txt.lastIndexOf('}');
	if (a < 0 || b <= a) return out;
	try {
		var obj = JSON.parse(txt.slice(a, b + 1));
		if (obj && obj.ports && typeof obj.ports === 'object') out.ports = obj.ports;
		if (obj && obj.stations && typeof obj.stations === 'object') out.stations = obj.stations;
		if (obj && obj.station_info && typeof obj.station_info === 'object') out.station_info = obj.station_info;
		if (obj && Array.isArray(obj.online)) out.online = obj.online.map(function (m) { return String(m || '').toUpperCase(); });
		if (obj && obj.neigh && typeof obj.neigh === 'object') out.neigh = obj.neigh;
		if (obj && obj.has_neigh != null) out.hasNeigh = !!Number(obj.has_neigh);
		if (obj && obj.presence && typeof obj.presence === 'object') out.presence = obj.presence;
	} catch (e) {}
	return out;
}

function parseClientTrafficFallback(res) {
	var out = {};
	if (!res || res.code !== 0 || !res.stdout) return out;
	var txt = String(res.stdout).trim();
	var a = txt.indexOf('{'), b = txt.lastIndexOf('}');
	if (a < 0 || b <= a) return out;
	try {
		var obj = JSON.parse(txt.slice(a, b + 1));
		if (!obj || !obj.ips || typeof obj.ips !== 'object') return out;
		Object.keys(obj.ips).forEach(function (ip) {
			var t = obj.ips[ip];
			if (!t || typeof t !== 'object') return;
			var key = normalizeRateAddress(ip);
			if (!key) return;
			out[key] = {
				download_bytes_per_sec: Number(t.download_bytes_per_sec) || 0,
				upload_bytes_per_sec: Number(t.upload_bytes_per_sec) || 0,
				total_download: Number(t.total_download) || 0,
				total_upload: Number(t.total_upload) || 0
			};
		});
	} catch (e) {}
	return out;
}

function fallbackTrafficForClient(c, ipTraffic) {
	if (!c || !ipTraffic) return null;
	var keys = [];
	(c.activeAddresses || []).concat(c.ipaddrs || []).forEach(function (ip) {
		var key = normalizeRateAddress(ip);
		if (key && keys.indexOf(key) < 0) keys.push(key);
	});
	var sum = null;
	keys.forEach(function (key) {
		var t = ipTraffic[key];
		if (!t) return;
		if (!sum) sum = { download_bytes_per_sec: 0, upload_bytes_per_sec: 0, total_download: 0, total_upload: 0 };
		sum.download_bytes_per_sec += t.download_bytes_per_sec || 0;
		sum.upload_bytes_per_sec += t.upload_bytes_per_sec || 0;
		sum.total_download += t.total_download || 0;
		sum.total_upload += t.total_upload || 0;
	});
	return sum;
}

function stripHostDomain(name) {
	return String(name || '').replace(/\.lan$/i, '');
}

/* Merge DHCPv4/DHCPv6 leases, ARP entries, Wi-Fi stations and client history
 * the same way as the stock Online Hosts table (40_dhcp.js). */
function buildClientList(d) {
	var dhcp = Array.isArray(d.leases) ? d.leases : [];
	var dhcp6 = Array.isArray(d.leases6) ? d.leases6 : [];
	var arp = Array.isArray(d.arpClients) ? d.arpClients : [];
	var stations = (d.netMap && d.netMap.stations) || {};
	var history = d.clientHistory || {};
	var hints = d.hostHints || {};
	// Prefer the current ARP address over a stale DHCP lease for the same MAC
	// (e.g. a client switched from DHCP to a manually configured static IP).
	var leases = arp.concat(
		dhcp,
		Object.keys(stations).map(function (mac) { return { macaddr: mac, _station: true }; }),
		(Array.isArray(history.dhcp_leases) ? history.dhcp_leases : []).map(function (l) { return Object.assign({}, l, { _historical: true }); })
	);
	var leases6 = dhcp6.concat(
		(Array.isArray(history.dhcp6_leases) ? history.dhcp6_leases : []).map(function (l) { return Object.assign({}, l, { _historical: true }); })
	);
	var clients = new Map();
	var owners = new Map();

	function addressesOf(lease) {
		return [lease.ipaddr].concat(L.toArray(lease.ipaddrs), [lease.ip6addr], L.toArray(lease.ip6addrs)).filter(Boolean);
	}
	function addOwner(ip, mac) {
		var address = normalizeRateAddress(ip);
		if (!address || !mac) return;
		if (!owners.has(address)) owners.set(address, new Set());
		owners.get(address).add(mac);
	}

	Object.keys(hints).forEach(function (mac) {
		var h = hints[mac] || {};
		[].concat(L.toArray(h.ipaddrs), L.toArray(h.ip6addrs), L.toArray(h.ipv4), L.toArray(h.ipv6)).forEach(function (ip) {
			addOwner(ip, normalizeMac(mac));
		});
	});
	leases.concat(leases6).forEach(function (lease) {
		var mac = normalizeMac(lease.macaddr);
		addressesOf(lease).forEach(function (ip) { addOwner(ip, mac); });
	});

	[[4, leases], [6, leases6]].forEach(function (pair) {
		var family = pair[0], list = pair[1];
		list.forEach(function (lease) {
			var mac = normalizeMac(lease.macaddr);
			if (!mac) {
				var matches = new Set();
				addressesOf(lease).forEach(function (ip) {
					(owners.get(normalizeRateAddress(ip)) || new Set()).forEach(function (owner) { matches.add(owner); });
				});
				if (matches.size === 1) mac = matches.values().next().value;
			}
			var rawAddrs = addressesOf(lease);
			var addrs = rawAddrs.map(normalizeRateAddress).filter(Boolean);
			var unknown = lease.duid ? [family, String(lease.duid).toLowerCase(), String(lease.iaid || '').toLowerCase(), lease.interface || '']
				: (addrs.length ? [family].concat(addrs) : null);
			var key = mac || (unknown ? 'u:' + JSON.stringify(unknown) : null);
			if (!key) return;
			if (!clients.has(key)) {
				clients.set(key, {
					key: key, macaddr: mac, hostname: lease.hostname || '',
					ipaddrs: [], ip6addrs: [], activeAddresses: [], interfaces: [],
					leases: [], leases6: []
				});
			}
			var client = clients.get(key);
			if (!client.hostname && lease.hostname) client.hostname = lease.hostname;
			if (lease.interface && client.interfaces.indexOf(lease.interface) < 0) client.interfaces.push(lease.interface);
			var ips = family === 4 ? client.ipaddrs : client.ip6addrs;
			rawAddrs.forEach(function (raw) {
				var address = normalizeRateAddress(raw);
				if (!address) return;
				if (!lease._historical && client.activeAddresses.indexOf(address) < 0) client.activeAddresses.push(address);
				var exists = ips.some(function (v) { return normalizeRateAddress(v) === address; });
				if (!exists) ips.push(raw);
			});
			var records = family === 4 ? client.leases : client.leases6;
			if (!lease._historical && !lease._station) {
				var duplicate = records.some(function (r) {
					return family === 4 ? r.ipaddr === lease.ipaddr
						: String(r.duid || '').toLowerCase() === String(lease.duid || '').toLowerCase() && r.iaid === lease.iaid;
				});
				if (!duplicate) records.push(Object.assign({}, lease, { macaddr: mac }));
			}
		});
	});

	var onlineMacs = new Set(arp.map(function (c) { return c.macaddr; }));
	var arpAvailable = d.arpAvailable === true;
	var netMap = d.netMap || {};
	var helperOnline = Array.isArray(netMap.online) ? new Set(netMap.online) : null;
	var freshMacs = new Set();
	if (netMap.neigh && typeof netMap.neigh === 'object') {
		Object.keys(netMap.neigh).forEach(function (mac) {
			if (/^(REACHABLE|DELAY|PROBE)$/i.test(String(netMap.neigh[mac] || ''))) freshMacs.add(mac);
		});
	}
	var presence = netMap.presence || {};
	var list = Array.from(clients.values());
	list.forEach(function (c) {
		var hint = c.macaddr ? hints[c.macaddr] : null;
		c.hintName = hint && hint.name ? stripHostDomain(hint.name) : '';
		c.hostname = c.hostname || c.hintName || c.macaddr || '未知设备';
		if (c.macaddr) {
			if (helperOnline) c.online = helperOnline.has(c.macaddr);
			else if (netMap.stations && netMap.stations[c.macaddr]) c.online = true;
			else if (netMap.hasNeigh) c.online = freshMacs.has(c.macaddr);
			else c.online = arpAvailable ? onlineMacs.has(c.macaddr) : c.activeAddresses.length > 0;
		} else {
			c.online = c.activeAddresses.length > 0;
		}
		c.traffic = c.macaddr ? trafficForMac(c.macaddr, d) : null;
		if (!c.traffic) {
			var fallback = fallbackTrafficForClient(c, d.ipTraffic);
			if (fallback) {
				c.traffic = fallback;
				if (c.macaddr) d.clientTraffic[c.macaddr] = fallback;
			}
		}
		c.presence = c.macaddr && presence[c.macaddr] ? presence[c.macaddr] : null;
		c.onlineAt = c.presence ? (Number(c.presence.online_at) || 0) : 0;
		c.offlineAt = c.presence ? (Number(c.presence.offline_at) || 0) : 0;
		c.total = c.traffic ? (Number(c.traffic.total_upload) || 0) + (Number(c.traffic.total_download) || 0) : 0;
	});
	list.sort(function (a, b) {
		// Keep online clients at the top and push offline devices to the bottom.
		if (a.online !== b.online) return a.online ? -1 : 1;
		if (b.total !== a.total) return b.total - a.total;
		return String(a.hostname).localeCompare(String(b.hostname));
	});
	return list;
}

function pickClientIp(client) {
	var active = client.activeAddresses || [];
	var ips = client.ipaddrs || [];
	var ip4 = active.concat(ips).find(function (ip) { return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(ip || '')); });
	if (ip4) return ip4;
	var ip6 = active.concat(client.ip6addrs || []).find(function (ip) { return String(ip || '').indexOf(':') >= 0; });
	return ip6 ? String(ip6).replace(/\/\d+$/, '') : '';
}

function clientConnInfo(mac, d, online) {
	var key = String(mac || '').toUpperCase();
	var stations = (d && d.netMap && d.netMap.stations) || {};
	var ports = (d && d.netMap && d.netMap.ports) || {};
	var legacy = (d && d.clientPorts) || {};
	var ifname = stations[key] || ports[key] || legacy[key] || '';
	var meta = deviceMetaFor(key);
	var customAccess = meta && meta.access && meta.access !== 'auto' ? meta.access : '';
	if (customAccess) {
		if (customAccess === 'wired') return { txt: '有线', sub: '', icon: ICON.ethernet, title: '有线（自定义）' };
		if (customAccess === 'wifi') return { txt: 'Wi-Fi', sub: '', icon: ICON.wifi, title: 'Wi-Fi（自定义）' };
		return { txt: 'Wi-Fi', sub: String(customAccess).toUpperCase(), icon: ICON.wifi, title: 'Wi-Fi · ' + String(customAccess).toUpperCase() + '（自定义）' };
	}
	if (/^wlan0$/i.test(ifname)) return { txt: 'Wi-Fi', sub: '2.4G', icon: ICON.wifi, title: 'Wi-Fi · 2.4G（' + ifname + '）' };
	if (/^wlan1$/i.test(ifname)) return { txt: 'Wi-Fi', sub: '5G', icon: ICON.wifi, title: 'Wi-Fi · 5G（' + ifname + '）' };
	if (/^(wlan|ra\d|rax\d|wl|phy\d+-ap)/i.test(ifname)) return { txt: 'Wi-Fi', sub: String(ifname).toUpperCase(), icon: ICON.wifi, title: 'Wi-Fi · ' + String(ifname).toUpperCase() };
	if (ifname) {
		var m = String(ifname).match(/^lan(\d+)$/i);
		var label = m ? 'LAN' + m[1] : String(ifname).toUpperCase();
		return { txt: '有线', sub: label, icon: ICON.ethernet, title: '有线 · ' + label };
	}
	if (online) return { txt: '有线', sub: '', icon: ICON.ethernet, title: '有线 · 未获取到端口信息' };
	return { txt: '—', sub: '', icon: ICON.ethernet, title: '未检测到在线连接' };
}

/* ---------- client network settings helpers ---------- */

function rpcErrorMessage(err) {
	var msg = err && err.message ? String(err.message) : '';
	if (msg.indexOf('Error:') === 0) msg = msg.slice(6).trim();
	return msg || '读取失败';
}

function validIpv4Text(raw) {
	var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(raw || '').trim());
	if (!m) return false;
	for (var i = 1; i <= 4; i++) {
		if (Number(m[i]) > 255) return false;
		if (m[i].length > 1 && m[i].charAt(0) === '0') return false;
	}
	return true;
}

function limitRateText(bytes) {
	var n = Number(bytes) || 0;
	if (n <= 0) return '不限';
	return String(Math.round(n / 1000 * 10) / 10);
}

function rateInputValue(bytes) {
	var n = Number(bytes) || 0;
	if (!n) return '0';
	return String(Math.round(n / 1000 * 10) / 10);
}

function limitPolicyActive(policy) {
	return !!(policy && ((Number(policy.upload_bytes_per_sec) || 0) > 0 || (Number(policy.download_bytes_per_sec) || 0) > 0));
}

function limitShortText(policy) {
	var down = policy ? Number(policy.download_bytes_per_sec) || 0 : 0;
	var up = policy ? Number(policy.upload_bytes_per_sec) || 0 : 0;
	return '↓ ' + limitRateText(down) + ' · ↑ ' + limitRateText(up);
}

function limitValueHtml(policy) {
	var down = policy ? Number(policy.download_bytes_per_sec) || 0 : 0;
	var up = policy ? Number(policy.upload_bytes_per_sec) || 0 : 0;
	var html = '<span class="down">↓ ' + esc(limitRateText(down)) + '</span><small>·</small><span class="up">↑ ' + esc(limitRateText(up)) + '</span>';
	if (down > 0 || up > 0) html += '<small class="unit">KB/s</small>';
	return html;
}

/* ZTE NPU limits are keyed by the forwarding MAC seen in ARP. When a client's
 * active address is forwarded by exactly one different MAC, target that MAC. */
function limitMacForClient(c, d) {
	var own = normalizeMac(c && c.macaddr) || String((c && c.macaddr) || '').toUpperCase();
	if (!own) return '';
	var arp = {};
	((d && d.arpClients) || []).forEach(function (a) {
		var ip = normalizeRateAddress(a && a.ipaddr);
		var mac = normalizeMac(a && a.macaddr);
		if (ip && mac) arp[ip] = mac;
	});
	var addrs = [];
	[].concat((c && c.activeAddresses) || [], [ pickClientIp(c) ]).forEach(function (ip) {
		var norm = normalizeRateAddress(ip);
		if (norm && addrs.indexOf(norm) < 0) addrs.push(norm);
	});
	var fwd = {};
	addrs.forEach(function (ip) {
		if (arp[ip] && arp[ip] !== own) fwd[arp[ip]] = 1;
	});
	var keys = Object.keys(fwd);
	return keys.length === 1 ? keys[0] : own;
}

function detailNetworkHtml(dt, d) {
	var net = dt.net || {};
	var c = dt.client;
	if (!dt.mac || !c) return '';
	var ipVal, ipBtn;
	if (net.ipError) {
		ipVal = '<span class="ls-net-val is-muted">暂不可用</span>';
		ipBtn = '<button type="button" class="ls-net-btn" disabled title="' + esc(net.ipError) + '">绑定</button>';
	} else if (!net.ipLoaded) {
		ipVal = '<span class="ls-net-val is-muted">读取中…</span>';
		ipBtn = '<button type="button" class="ls-net-btn" disabled>绑定</button>';
	} else if (net.ipBinding && net.ipBinding.bound) {
		ipVal = '<span class="ls-net-val mono" title="' + esc(net.ipBinding.ip || '--') + '">' + esc(net.ipBinding.ip || '--') + '</span>';
		ipBtn = '<button type="button" class="ls-net-btn" data-cd-action="ip-unbind"' + (net.ipBusy ? ' disabled' : '') + '>' + (net.ipBusy ? '正在处理…' : '解绑') + '</button>';
	} else {
		ipVal = '<span class="ls-net-val is-muted">未绑定</span>';
		ipBtn = '<button type="button" class="ls-net-btn" data-cd-action="ip-bind">绑定</button>';
	}

	var limMac = limitMacForClient(c, d);
	var policy = limMac && net.limits ? net.limits[limMac] : null;
	var limVal, limBtn, limTitle = '', limCls = 'ls-net-val';
	if (net.limitsError) {
		limCls += ' is-muted';
		limVal = '暂不可用';
		limBtn = '<button type="button" class="ls-net-btn" disabled title="' + esc(net.limitsError) + '">设置</button>';
	} else if (!net.limitsLoaded) {
		limCls += ' is-muted';
		limVal = '读取中…';
		limBtn = '<button type="button" class="ls-net-btn" disabled>设置</button>';
	} else {
		limVal = limitValueHtml(policy);
		limTitle = limitShortText(policy) + (limitPolicyActive(policy) ? ' KB/s' : '');
		limBtn = '<button type="button" class="ls-net-btn" data-cd-action="limit-set">设置</button>';
	}

	return '<div class="ls-cd-sec-label">网络设置</div>' +
		'<div class="ls-cd-grid">' +
			'<div class="ls-cd-tile ls-net-tile">' +
				'<span class="k"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>静态 IP 绑定</span>' +
				'<div class="ls-net-line">' + ipVal + ipBtn + '</div>' +
			'</div>' +
			'<div class="ls-cd-tile ls-net-tile">' +
				'<span class="k">' + ICON.pulse + '客户端限速</span>' +
				'<div class="ls-net-line"><span class="' + limCls + '"' + (limTitle ? ' title="' + esc(limTitle) + '"' : '') + '>' + limVal + '</span>' + limBtn + '</div>' +
			'</div>' +
		'</div>';
}

function setDetailNotice(dt, msg) {
	if (!dt) return;
	dt.error = '';
	dt.notice = msg || '';
	if (detailNoticeTimer) clearTimeout(detailNoticeTimer);
	if (!msg) return;
	detailNoticeTimer = setTimeout(function () {
		if (state.detail === dt && dt.notice === msg) {
			dt.notice = '';
			renderClientDetail(true);
		}
	}, 3600);
}

function refreshDetailNetworkDom(dt) {
	if (state.detail !== dt) return;
	if (dt.editing || dt.busy) return;
	renderClientDetail(true);
}

function loadStaticIpForDetail(dt) {
	if (!dt || !dt.mac) return;
	dt.net.ipLoading = true;
	callStaticIpGet(dt.mac).then(function (res) {
		if (state.detail !== dt) return;
		if (!res || res.ok === false)
			throw new Error((res && res.error) || '读取失败');
		dt.net.ipBinding = res.binding || { bound: false, source: 'none', ip: '', name: '' };
		dt.net.lanIp = res.lan_ip || '';
		dt.net.ipLoaded = true;
		dt.net.ipError = '';
	}).catch(function (err) {
		if (state.detail !== dt) return;
		dt.net.ipError = rpcErrorMessage(err);
		dt.net.ipLoaded = true;
	}).then(function () {
		if (state.detail !== dt) return;
		dt.net.ipLoading = false;
		refreshDetailNetworkDom(dt);
	});
}

function fetchClientLimitSettings() {
	return callClientLimitSettings().catch(function () {
		return { use_stock: true };
	}).then(function (res) {
		if (res && res.use_stock)
			return callStockClientLimitSettings();
		return res;
	});
}

function loadLimitsForDetail(dt) {
	if (!dt || !dt.mac) return;
	dt.net.limitsLoading = true;
	fetchClientLimitSettings().then(function (res) {
		if (state.detail !== dt) return;
		if (res && res.ok === false)
			throw new Error(res.error || '读取失败');
		var limits = res && res.limits && typeof res.limits === 'object' && !Array.isArray(res.limits) ? res.limits : {};
		dt.net.limits = limits;
		dt.net.limitsLoaded = true;
		dt.net.limitsError = '';
	}).catch(function (err) {
		if (state.detail !== dt) return;
		dt.net.limitsError = rpcErrorMessage(err);
		dt.net.limitsLoaded = true;
	}).then(function () {
		if (state.detail !== dt) return;
		dt.net.limitsLoading = false;
		refreshDetailNetworkDom(dt);
	});
}

function loadDetailNetwork(dt) {
	loadStaticIpForDetail(dt);
	loadLimitsForDetail(dt);
}

function ensureNetEditOverlay() {
	var overlay = document.getElementById('ls-net-edit');
	if (overlay) return overlay;
	overlay = document.createElement('div');
	overlay.id = 'ls-net-edit';
	overlay.className = 'ls-cd-overlay ls-net-edit-overlay';
	overlay.hidden = true;
	overlay.innerHTML = '<div class="ls-cd-panel ls-net-edit-panel" role="dialog" aria-modal="true"></div>';
	document.body.appendChild(overlay);
	overlay.addEventListener('click', function (ev) {
		if (!state.detail || !state.detail.sub) return;
		if (ev.target === overlay) { closeNetSub(); return; }
		var btn = ev.target.closest ? ev.target.closest('[data-net-action]') : null;
		if (!btn) return;
		var act = btn.getAttribute('data-net-action');
		if (act === 'close' || act === 'cancel') closeNetSub();
		else if (act === 'save') saveNetEdit();
	});
	overlay.addEventListener('input', function (ev) {
		var dt = state.detail, sub = dt && dt.sub;
		if (!sub || !ev.target) return;
		var id = ev.target.id;
		if (sub.type === 'ip' && id === 'ls-net-ip') {
			sub.draft.ip = ev.target.value;
			sub.error = '';
			clearNetEditError(overlay);
		} else if (sub.type === 'limit' && (id === 'ls-net-down' || id === 'ls-net-up')) {
			if (id === 'ls-net-down') sub.draft.download = ev.target.value;
			else sub.draft.upload = ev.target.value;
			sub.error = '';
			clearNetEditError(overlay);
		}
	});
	overlay.addEventListener('keydown', function (ev) {
		if (ev.key !== 'Enter' || !state.detail || !state.detail.sub) return;
		if (ev.isComposing) return;
		ev.preventDefault();
		saveNetEdit();
	});
	return overlay;
}

function clearNetEditError(overlay) {
	var err = overlay && overlay.querySelector('#ls-net-edit-error');
	if (err) err.remove();
}

function netEditInnerHtml(dt) {
	var sub = dt.sub;
	if (!sub) return '';
	var c = dt.client;
	var name = clientDisplayName(c);
	var mac = dt.mac;
	var busy = !!sub.busy;
	var errHtml = sub.error
		? '<div class="ls-cd-msg is-error" id="ls-net-edit-error" role="alert">' + ICON.close + '<span>' + esc(sub.error) + '</span></div>'
		: '';
	var head;
	if (sub.type === 'ip') {
		var binding = dt.net.ipBinding || {};
		var curIp = pickClientIp(c) || binding.ip || '--';
		var assign = binding.bound ? '静态绑定' : 'DHCP 动态';
		head = '<div class="ls-cd-grab" aria-hidden="true"></div>' +
			'<div class="ls-cd-head">' +
				'<span class="ls-cd-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg></span>' +
				'<div class="ls-cd-head-text">' +
					'<div class="ls-cd-title-row"><h3 class="ls-cd-title">绑定静态 IP</h3></div>' +
					'<div class="ls-cd-sub">' + esc(name) + ' · <b>' + esc(mac) + '</b></div>' +
				'</div>' +
				'<button type="button" class="ls-cd-close" data-net-action="close" aria-label="关闭">' + ICON.close + '</button>' +
			'</div>' +
			'<div class="ls-cd-grid ls-net-info">' +
				'<div class="ls-cd-tile"><span class="k">当前 IP 地址</span><span class="v mono">' + esc(curIp) + '</span></div>' +
				'<div class="ls-cd-tile"><span class="k">当前分配方式</span><span class="v">' + esc(assign) + '</span></div>' +
			'</div>' +
			'<div class="ls-net-field-label">静态 IP 地址</div>' +
			'<div class="ls-net-field">' +
				'<span class="ls-net-field-ico ip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg></span>' +
				'<input type="text" class="mono" id="ls-net-ip" maxlength="15" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="192.168.123.100" aria-label="静态 IP 地址" value="' + esc(sub.draft.ip || '') + '"' + (busy ? ' disabled' : '') + '>' +
			'</div>' +
			'<div class="ls-net-hint">仅支持 IPv4，需在 LAN 网段内，且不能与网关或其他设备冲突。</div>' +
			errHtml +
			'<div class="ls-cd-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>保存后会写入路由器 DHCP 静态租约，在设备下次续租或重连时生效，不会修改备注名。</span></div>' +
			'<div class="ls-net-edit-foot">' +
				'<button type="button" class="ls-cd-btn" data-net-action="cancel"' + (busy ? ' disabled' : '') + '>取消</button>' +
				'<button type="button" class="ls-cd-btn is-primary" data-net-action="save"' + (busy ? ' disabled' : '') + '>' + (busy ? '保存中…' : '保存绑定') + '</button>' +
			'</div>';
		return head;
	}

	var limMac = sub.limitMac || mac;
	var actual = limMac && limMac !== mac
		? '<div class="ls-net-hint">实际限速 MAC：<b>' + esc(limMac) + '</b>（同一转发 MAC 下的下级设备共同受限）</div>'
		: '';
	head = '<div class="ls-cd-grab" aria-hidden="true"></div>' +
		'<div class="ls-cd-head">' +
			'<span class="ls-cd-icon is-limit"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2.2-6 4.2 12 2.2-6H21"/></svg></span>' +
			'<div class="ls-cd-head-text">' +
				'<div class="ls-cd-title-row"><h3 class="ls-cd-title">设置客户端限速</h3></div>' +
				'<div class="ls-cd-sub">' + esc(name) + ' · <b>' + esc(mac) + '</b></div>' +
			'</div>' +
			'<button type="button" class="ls-cd-close" data-net-action="close" aria-label="关闭">' + ICON.close + '</button>' +
		'</div>' +
		'<div class="ls-net-field-label">下载速度</div>' +
		'<div class="ls-net-field is-amber">' +
			'<span class="ls-net-field-ico down">' + ICON.down + '</span>' +
			'<input type="text" id="ls-net-down" maxlength="10" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="下载速度" value="' + esc(sub.draft.download || '') + '"' + (busy ? ' disabled' : '') + '>' +
			'<span class="ls-net-field-unit">KB/s</span>' +
		'</div>' +
		'<div class="ls-net-field-label">上传速度</div>' +
		'<div class="ls-net-field is-cyan">' +
			'<span class="ls-net-field-ico up">' + ICON.up + '</span>' +
			'<input type="text" id="ls-net-up" maxlength="10" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="上传速度" value="' + esc(sub.draft.upload || '') + '"' + (busy ? ' disabled' : '') + '>' +
			'<span class="ls-net-field-unit">KB/s</span>' +
		'</div>' +
		'<div class="ls-net-chips"><span class="ls-net-chip accent">0 = 不限速</span><span class="ls-net-chip">最大 1250000 KB/s</span><span class="ls-net-chip">按线速计费</span></div>' +
		actual +
		errHtml +
		'<div class="ls-cd-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg><span>限速直接下发到 ZTE NPU；共用同一转发 MAC 的下级设备会共享这份限速额度。</span></div>' +
		'<div class="ls-net-edit-foot">' +
			'<button type="button" class="ls-cd-btn" data-net-action="cancel"' + (busy ? ' disabled' : '') + '>取消</button>' +
			'<button type="button" class="ls-cd-btn is-primary" data-net-action="save"' + (busy ? ' disabled' : '') + '>' + (busy ? '保存中…' : '保存限速') + '</button>' +
		'</div>';
	return head;
}

function renderNetEdit(force) {
	var overlay = document.getElementById('ls-net-edit');
	if (!overlay || overlay.hidden || !state.detail || !state.detail.sub) return;
	if (state.detail.sub.busy && !force) return;
	var panel = overlay.querySelector('.ls-cd-panel');
	if (panel) panel.innerHTML = netEditInnerHtml(state.detail);
}

function focusNetEdit() {
	setTimeout(function () {
		var dt = state.detail;
		if (!dt || !dt.sub) return;
		var id = dt.sub.type === 'ip' ? 'ls-net-ip' : 'ls-net-down';
		var inp = document.getElementById(id);
		if (inp) {
			inp.focus();
			try {
				var n = inp.value.length;
				inp.setSelectionRange(n, n);
			} catch (e) {}
		}
	}, 30);
}

function hideNetEditOverlay() {
	var overlay = document.getElementById('ls-net-edit');
	if (state.detail) state.detail.sub = null;
	if (overlay) {
		overlay.classList.remove('is-open');
		setTimeout(function () {
			if ((!state.detail || !state.detail.sub) && overlay) overlay.hidden = true;
		}, 230);
	}
}

function closeNetSub() {
	var dt = state.detail;
	if (!dt || !dt.sub || dt.sub.busy) return;
	hideNetEditOverlay();
	renderClientDetail(true);
}

function openNetSub(type) {
	var dt = state.detail;
	if (!dt || !dt.mac) return;
	if (type === 'ip') {
		if (dt.net.ipError || !dt.net.ipLoaded) return;
		var binding = dt.net.ipBinding || {};
		dt.sub = {
			type: 'ip',
			draft: { ip: binding.bound ? binding.ip : (pickClientIp(dt.client) || '') },
			error: '',
			busy: false
		};
	} else if (type === 'limit') {
		if (dt.net.limitsError || !dt.net.limitsLoaded) return;
		var limMac = limitMacForClient(dt.client, state.d || {});
		var policy = (dt.net.limits || {})[limMac] || {};
		dt.sub = {
			type: 'limit',
			limitMac: limMac,
			draft: {
				download: rateInputValue(Number(policy.download_bytes_per_sec) || 0),
				upload: rateInputValue(Number(policy.upload_bytes_per_sec) || 0)
			},
			error: '',
			busy: false
		};
	} else {
		return;
	}
	var overlay = ensureNetEditOverlay();
	overlay.hidden = false;
	renderNetEdit(true);
	void overlay.offsetWidth;
	overlay.classList.add('is-open');
	focusNetEdit();
}

function unbindStaticIp() {
	var dt = state.detail;
	if (!dt || dt.net.ipBusy) return;
	dt.net.ipBusy = true;
	dt.error = '';
	dt.notice = '';
	renderClientDetail(true);
	callStaticIpSave(dt.mac, 'delete', '', '').then(function (res) {
		if (state.detail !== dt) return;
		if (!res || res.ok === false)
			throw new Error((res && res.error) || '保存失败');
		dt.net.ipBinding = res.binding || { bound: false, source: 'none', ip: '', name: '' };
		dt.net.ipLoaded = true;
		dt.net.ipError = '';
		setDetailNotice(dt, res.message || '已取消静态 IP 绑定，设备将恢复动态获取');
	}).catch(function (err) {
		if (state.detail !== dt) return;
		dt.error = '保存失败：' + rpcErrorMessage(err);
	}).then(function () {
		if (state.detail !== dt) return;
		dt.net.ipBusy = false;
		renderClientDetail(true);
	});
}

function saveStaticIpEdit() {
	var dt = state.detail, sub = dt && dt.sub;
	if (!dt || !sub || sub.type !== 'ip' || sub.busy) return;
	var ip = String(sub.draft.ip || '').trim();
	if (!validIpv4Text(ip)) {
		sub.error = '请输入有效的 IPv4 地址';
		renderNetEdit(true);
		focusNetEdit();
		return;
	}
	sub.draft.ip = ip;
	sub.busy = true;
	sub.error = '';
	renderNetEdit(true);
	callStaticIpSave(dt.mac, 'save', ip, '').then(function (res) {
		if (state.detail !== dt) return;
		if (!res || res.ok === false)
			throw new Error((res && res.error) || '保存失败');
		dt.net.ipBinding = res.binding || { bound: true, source: 'dhcp', ip: ip };
		dt.net.ipLoaded = true;
		dt.net.ipError = '';
		sub.busy = false;
		hideNetEditOverlay();
		var msg = res.message === '静态 IP 未变化'
			? '静态 IP 未变化'
			: '静态 IP 已保存，设备下次续租或重连后生效';
		setDetailNotice(dt, msg);
		renderClientDetail(true);
	}).catch(function (err) {
		if (state.detail !== dt || !dt.sub) return;
		dt.sub.busy = false;
		dt.sub.error = rpcErrorMessage(err);
		renderNetEdit(true);
	});
}

function saveLimitEdit() {
	var dt = state.detail, sub = dt && dt.sub;
	if (!dt || !sub || sub.type !== 'limit' || sub.busy) return;
	var downS = String(sub.draft.download == null ? '' : sub.draft.download).trim();
	var upS = String(sub.draft.upload == null ? '' : sub.draft.upload).trim();
	var down = Number(downS), up = Number(upS);
	if (downS === '' || upS === '' || !isFinite(down) || !isFinite(up) ||
	    down < 0 || up < 0 || down > 1250000 || up > 1250000) {
		sub.error = '请输入 0～1250000 KB/s 的数值';
		renderNetEdit(true);
		focusNetEdit();
		return;
	}
	var downBytes = Math.round(down * 1000);
	var upBytes = Math.round(up * 1000);
	if ((downBytes > 0 && downBytes < 5506) || (upBytes > 0 && upBytes < 5506)) {
		sub.error = '非零限速最小约 5.6 KB/s';
		renderNetEdit(true);
		focusNetEdit();
		return;
	}
	sub.busy = true;
	sub.error = '';
	renderNetEdit(true);
	var mac = sub.limitMac || limitMacForClient(dt.client, state.d || {});
	var prev = (dt.net.limits || {})[mac] || {};
	var connections = Number(prev.connections) || 0;
	callSetClientLimit(mac, upBytes, downBytes, connections).catch(function () {
		return { use_stock: true };
	}).then(function (res) {
		if (res && res.use_stock)
			return callStockSetClientLimit(mac, upBytes, downBytes, connections);
		return res;
	}).then(function (res) {
		if (state.detail !== dt) return;
		if (!res || res.ok !== true)
			throw new Error((res && res.error) || '保存失败');
		var policy = res.policy || { mac: mac, upload_bytes_per_sec: upBytes, download_bytes_per_sec: downBytes, connections: connections };
		var activeRate = (Number(policy.upload_bytes_per_sec) || 0) > 0 || (Number(policy.download_bytes_per_sec) || 0) > 0;
		var anyLimit = activeRate || (Number(policy.connections) || 0) > 0;
		dt.net.limits = dt.net.limits || {};
		if (anyLimit) dt.net.limits[mac] = policy;
		else delete dt.net.limits[mac];
		dt.net.limitsLoaded = true;
		dt.net.limitsError = '';
		sub.busy = false;
		hideNetEditOverlay();
		var msg = activeRate
			? (policy.applied === false ? '限速设置已保存，但尚未下发到 NPU，请稍后重试。' : '客户端限速已保存')
			: '已取消客户端限速';
		setDetailNotice(dt, msg);
		renderClientDetail(true);
	}).catch(function (err) {
		if (state.detail !== dt || !dt.sub) return;
		dt.sub.busy = false;
		dt.sub.error = rpcErrorMessage(err);
		renderNetEdit(true);
	});
}

function saveNetEdit() {
	var dt = state.detail;
	if (!dt || !dt.sub || dt.sub.busy) return;
	if (dt.sub.type === 'ip') saveStaticIpEdit();
	else if (dt.sub.type === 'limit') saveLimitEdit();
}

/* ---------- client detail modal / mobile sheet ---------- */

var DEVICE_NAME_MAX = 24;
var detailNoticeTimer = null;

function encodeNameToken(name) {
	var bin = '';
	try {
		var bytes = new TextEncoder().encode(String(name));
		for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	} catch (e) {
		bin = unescape(encodeURIComponent(String(name)));
	}
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeNameToken(tok) {
	try {
		var b64 = String(tok || '').replace(/-/g, '+').replace(/_/g, '/');
		while (b64.length % 4) b64 += '=';
		var bin = atob(b64);
		if (window.TextDecoder) {
			var bytes = new Uint8Array(bin.length);
			for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			return new TextDecoder('utf-8').decode(bytes);
		}
		return decodeURIComponent(escape(bin));
	} catch (e) { return ''; }
}

function parseDeviceNames(stdout) {
	var out = {};
	String(stdout || '').split(/\n/).forEach(function (line) {
		var f = line.replace(/\r$/, '').trim().split(/\s+/);
		if (f.length !== 2) return;
		var mac = f[0].toUpperCase();
		if (!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) return;
		var name = decodeNameToken(f[1]);
		if (name) out[mac] = name;
	});
	return out;
}

function parseDeviceMeta(stdout) {
	try {
		var raw = JSON.parse(String(stdout || '{}'));
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
		var names = {}, meta = {};
		Object.keys(raw).forEach(function (mac) {
			var k = String(mac || '').toUpperCase();
			if (!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(k)) return;
			var item = raw[mac] || {};
			if (item.name) names[k] = String(item.name);
			meta[k] = { icon: String(item.icon || 'auto'), access: String(item.access || 'auto') };
		});
		return { names: names, meta: meta };
	} catch (e) { return null; }
}

function loadDeviceNames() {
	return fs.exec('/usr/libexec/lusion-device-meta', [ 'get' ]).catch(function () { return null; }).then(function (res) {
		if (res && res.code === 0) {
			var parsed = parseDeviceMeta(res.stdout);
			if (parsed) {
				state.deviceNames = parsed.names;
				state.deviceMeta = parsed.meta;
				return state.deviceNames;
			}
		}
		return fs.exec('/usr/libexec/lusion-device-names').catch(function () { return null; }).then(function (old) {
			state.deviceNames = (old && old.code === 0) ? parseDeviceNames(old.stdout) : {};
			state.deviceMeta = {};
			return state.deviceNames;
		});
	});
}

function deviceAlias(mac) {
	var k = String(mac || '').toUpperCase();
	return (state.deviceNames && state.deviceNames[k]) || '';
}

function deviceMetaFor(mac) {
	var k = String(mac || '').toUpperCase();
	return (state.deviceMeta && state.deviceMeta[k]) || null;
}

var META_ICON_KIND = {
	phone: 'phone', tablet: 'phone', laptop: 'computer', desktop: 'computer',
	tv: 'tv', nas: 'nas', camera: 'camera', speaker: 'speaker',
	printer: 'printer', game: 'console', router: 'router', iot: 'iot'
};

function metaIcon(mac) {
	var meta = deviceMetaFor(mac);
	if (!meta || !meta.icon || meta.icon === 'auto') return null;
	var kind = META_ICON_KIND[meta.icon];
	return kind ? localIcon(kind) : null;
}

function clientDisplayName(c) {
	var alias = c && c.macaddr ? deviceAlias(c.macaddr) : '';
	return alias || (c && c.hostname) || '未知设备';
}

function deviceNameLength(s) {
	try { return Array.from(String(s || '')).length; } catch (e) { return String(s || '').length; }
}

function trimDeviceName(s) {
	return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '').replace(/\s+/g, ' ');
}

function clientDetailEditNote(draft) {
	var c = state.detail && state.detail.client;
	var trimmed = trimDeviceName(draft);
	if (trimmed)
		return '保存后列表与详情会优先显示备注名「' + trimmed + '」；留空保存将恢复原主机名。';
	return '备注名留空，保存后将恢复显示原主机名「' + ((c && c.hostname) || '未知设备') + '」。';
}

function clientDetailIcon(c) {
	var mac = String((c && c.macaddr) || '').toUpperCase();
	var custom = metaIcon(mac);
	if (custom) return custom.html;
	var kind = hostKindFromName(((c && c.hostname) || '') + ' ' + deviceAlias(mac));
	if (kind === 'camera') return ICON.camera;
	if (kind === 'speaker') return ICON.speaker;
	if (kind === 'tv') return ICON.tv;
	return ICON.device;
}

function copyText(text) {
	if (navigator.clipboard && window.isSecureContext)
		return navigator.clipboard.writeText(text);
	return new Promise(function (resolve, reject) {
		var ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.top = '-1000px';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		try {
			var ok = document.execCommand('copy');
			document.body.removeChild(ta);
			if (ok) resolve(); else reject(new Error('copy failed'));
		} catch (e) {
			document.body.removeChild(ta);
			reject(e);
		}
	});
}

function clientDetailInnerHtml() {
	var dt = state.detail;
	if (!dt || !dt.client) return '';
	var c = dt.client;
	var d = state.d || {};
	var online = !!c.online;
	var alias = c.macaddr ? deviceAlias(c.macaddr) : '';
	var name = clientDisplayName(c);
	var ip = pickClientIp(c);
	var mac = String(c.macaddr || '').toUpperCase();
	var conn = clientConnInfo(mac, d, online);
	var connTxt = conn.sub ? conn.txt + ' · ' + conn.sub : conn.txt;
	var sinfo = (d.netMap && d.netMap.station_info && (d.netMap.station_info[mac] || d.netMap.station_info[mac.toLowerCase()])) || null;
	var wifiSection = '';
	if (sinfo) {
		var sigTxt = sinfo.signal != null ? (sinfo.signal + ' dBm' + (sinfo.snr != null ? ' · SNR ' + sinfo.snr + ' dB' : '')) : '--';
		var rxTxt = sinfo.rx_rate != null ? (sinfo.rx_rate + ' Mbps') : '--';
		var txTxt = sinfo.tx_rate != null ? (sinfo.tx_rate + ' Mbps') : '--';
		var connTimeTxt = sinfo.connected_time != null && Number(sinfo.connected_time) > 0 ? fmtUptime(Number(sinfo.connected_time)) : '--';
		wifiSection = '<div class="ls-cd-sec-label">无线信息' + (sinfo.wifi_gen ? ' · ' + esc(sinfo.wifi_gen) : '') + '</div>' +
			'<div class="ls-cd-grid">' +
				'<div class="ls-cd-tile"><span class="k">' + ICON.wifi + '信号</span><span class="v">' + esc(sigTxt) + '</span></div>' +
				'<div class="ls-cd-tile"><span class="k">' + ICON.clock + '连接时长</span><span class="v mono' + (connTimeTxt === '--' ? ' is-muted' : '') + '">' + esc(connTimeTxt) + '</span></div>' +
				'<div class="ls-cd-tile"><span class="k">' + ICON.down + '协商下行</span><span class="v">' + esc(rxTxt) + '</span></div>' +
				'<div class="ls-cd-tile"><span class="k">' + ICON.up + '协商上行</span><span class="v">' + esc(txTxt) + '</span></div>' +
			'</div>';
	}
	if (!online && conn.txt === '—') connTxt = '离线';
	var tr = c.traffic || trafficForMac(mac, d);
	var down = tr ? Number(tr.download_bytes_per_sec) || 0 : 0;
	var up = tr ? Number(tr.upload_bytes_per_sec) || 0 : 0;
	var rdown = fmtClientRateAdaptive(down, 'detail-down'), rup = fmtClientRateAdaptive(up, 'detail-up');
	var totalDown = tr ? fmtBytes(Number(tr.total_download) || 0) : '--';
	var totalUp = tr ? fmtBytes(Number(tr.total_upload) || 0) : '--';
	var onlineAt = Number(c.onlineAt || 0);
	var offlineAt = Number(c.offlineAt || 0);
	var onlineTxt = onlineAt ? fmtDateTime(onlineAt) : '—';
	var offlineTxt = online ? '当前在线' : (offlineAt ? fmtDateTime(offlineAt) : '—');
	var editing = !!dt.editing;
	var draft = String(dt.draft || '');
	var infoIco = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';

	var head;
	if (editing) {
		head = '<div class="ls-cd-head-text">' +
			'<div class="ls-cd-edit">' +
				'<div class="ls-cd-input-wrap">' +
					'<input type="text" class="ls-cd-input" id="ls-cd-input" maxlength="' + DEVICE_NAME_MAX + '" autocomplete="off" spellcheck="false" placeholder="输入设备备注名" aria-label="设备备注名" value="' + esc(draft) + '"' + (dt.busy ? ' disabled' : '') + '>' +
					'<button type="button" class="ls-cd-clear' + (draft ? '' : ' is-hidden') + '" data-cd-action="clear" aria-label="清空">×</button>' +
				'</div>' +
				'<div class="ls-cd-edit-help">' +
					'<span>' + (mac ? '<button type="button" class="ls-cd-link" data-cd-action="restore">恢复默认名称</button> · ' : '') + '原主机名 ' + esc(c.hostname || '无') + '</span>' +
					'<span class="ls-cd-count" id="ls-cd-count">' + deviceNameLength(draft) + ' / ' + DEVICE_NAME_MAX + '</span>' +
				'</div>' +
			'</div>' +
		'</div>';
	} else {
		head = '<div class="ls-cd-head-text">' +
			'<div class="ls-cd-title-row">' +
				'<h3 class="ls-cd-title" id="ls-cd-title">' + esc(name) + '</h3>' +
				(mac ? '<button type="button" class="ls-cd-pen" data-cd-action="edit" title="修改备注名" aria-label="修改备注名">' + ICON.edit + '</button>' : '') +
				'<span class="ls-cd-status' + (online ? '' : ' is-off') + '"><i></i>' + (online ? '在线' : '离线') + '</span>' +
			'</div>' +
			'<div class="ls-cd-sub">原主机名 <b>' + esc(c.hostname || '未知') + '</b></div>' +
		'</div>';
	}

	var noteTxt = editing
		? clientDetailEditNote(draft)
		: '备注名只保存在 Lusion 主题的客户端列表与详情中，不会修改路由器的 DHCP 主机名。';

	var networkHtml = (!editing && mac) ? detailNetworkHtml(dt, d) : '';
	var msg = '';
	if (dt.error)
		msg = '<div class="ls-cd-msg is-error" role="alert">' + ICON.close + '<span>' + esc(dt.error) + '</span></div>';
	else if (dt.notice)
		msg = '<div class="ls-cd-msg is-ok" role="status">✓<span>' + esc(dt.notice) + '</span></div>';

	var copyVal = editing ? mac : (ip || mac);
	var copyLabel = editing ? '复制 MAC' : (ip ? '复制 IP' : '复制 MAC');
	var footLeft = copyVal
		? '<button type="button" class="ls-cd-copy" data-cd-action="copy" data-cd-copy="' + esc(copyVal) + '">' + ICON.copy + '<span>' + copyLabel + '</span></button>'
		: '';
	var footRight = editing
		? '<button type="button" class="ls-cd-btn" data-cd-action="cancel"' + (dt.busy ? ' disabled' : '') + '>取消</button>' +
		  '<button type="button" class="ls-cd-btn is-primary" data-cd-action="save"' + (dt.busy ? ' disabled' : '') + '>' + (dt.busy ? '保存中…' : '保存备注') + '</button>'
		: '<button type="button" class="ls-cd-btn" data-cd-action="close">关闭</button>' +
		  '<button type="button" class="ls-cd-btn is-primary" data-cd-action="edit"' + (mac ? '' : ' disabled title="该设备没有 MAC 地址"') + '>' + ICON.edit + '修改备注名</button>';

	return '<div class="ls-cd-grab" aria-hidden="true"></div>' +
		'<div class="ls-cd-head">' +
			'<span class="ls-cd-icon">' + clientDetailIcon(c) + '</span>' +
			head +
			'<button type="button" class="ls-cd-close" data-cd-action="close" aria-label="关闭">' + ICON.close + '</button>' +
		'</div>' +
		'<div class="ls-cd-sec-label">设备信息</div>' +
		'<div class="ls-cd-grid">' +
			'<div class="ls-cd-tile"><span class="k">' + ICON.globe + 'IP 地址</span><span class="v mono">' + esc(ip || '--') + '</span></div>' +
			'<div class="ls-cd-tile"><span class="k">' + ICON.mac + 'MAC 地址</span><span class="v mono">' + esc(mac || '--') + '</span></div>' +
			'<div class="ls-cd-tile"><span class="k">' + conn.icon + '连接方式</span><span class="v">' + esc(connTxt) + '</span></div>' +
			'<div class="ls-cd-tile"><span class="k">' + ICON.pulse + '实时速率</span><span class="v"><span class="down">↓ ' + rdown.v + ' ' + rdown.u + '</span> <small>·</small> <span class="up">↑ ' + rup.v + ' ' + rup.u + '</span></span></div>' +
		'</div>' +
		wifiSection +
		'<div class="ls-cd-sec-label">在线记录</div>' +
		'<div class="ls-cd-grid">' +
			'<div class="ls-cd-tile"><span class="k">' + ICON.clock + '上线时间</span><span class="v mono' + (onlineAt ? '' : ' is-muted') + '">' + esc(onlineTxt) + '</span></div>' +
			'<div class="ls-cd-tile"><span class="k">' + ICON.clock + '下线时间</span><span class="v mono' + (online ? ' is-live' : (offlineAt ? '' : ' is-muted')) + '">' + esc(offlineTxt) + '</span></div>' +
		'</div>' +
		'<div class="ls-cd-sec-label">累计流量</div>' +
		'<div class="ls-cd-stats">' +
			'<div class="ls-cd-stat"><span class="arrow down">' + ICON.down + '</span><span class="txt"><span>累计下载</span><strong>' + esc(totalDown) + '</strong></span></div>' +
			'<div class="ls-cd-stat"><span class="arrow up">' + ICON.up + '</span><span class="txt"><span>累计上传</span><strong>' + esc(totalUp) + '</strong></span></div>' +
		'</div>' +
		networkHtml +
		msg +
		'<div class="ls-cd-note">' + infoIco + '<span id="ls-cd-note-text">' + esc(noteTxt) + '</span></div>' +
		'<div class="ls-cd-foot">' +
			'<div class="ls-cd-foot-left">' + footLeft + '</div>' +
			'<div class="ls-cd-foot-right">' + footRight + '</div>' +
		'</div>';
}

function renderClientDetail(force) {
	var overlay = document.getElementById('ls-client-detail');
	if (!overlay || overlay.hidden || !state.detail) return;
	if (state.detail.editing && !force) return;
	var panel = overlay.querySelector('.ls-cd-panel');
	if (panel) panel.innerHTML = clientDetailInnerHtml();
}

function focusDetailInput() {
	setTimeout(function () {
		var inp = document.getElementById('ls-cd-input');
		if (!inp || !state.detail || !state.detail.editing) return;
		inp.focus();
		try {
			var n = inp.value.length;
			inp.setSelectionRange(n, n);
		} catch (e) {}
	}, 30);
}

function refreshClientsListDom() {
	var root = state.root;
	if (!root || !state.d) return;
	var el = root.querySelector('#ls-clients-body');
	if (!el) return;
	var st = el.scrollTop;
	if (setHtmlCached(el, clientsBody(state.d))) {
		resolveClientIcons(el);
		if (st) el.scrollTop = st;
	}
}

function setDetailDraft(value) {
	if (!state.detail) return;
	state.detail.draft = value;
	state.detail.error = '';
	var overlay = document.getElementById('ls-client-detail');
	var inp = document.getElementById('ls-cd-input');
	if (inp) {
		inp.value = value;
		inp.focus();
		try { inp.setSelectionRange(value.length, value.length); } catch (e) {}
	}
	if (overlay) {
		var cnt = overlay.querySelector('#ls-cd-count');
		if (cnt) cnt.textContent = deviceNameLength(value) + ' / ' + DEVICE_NAME_MAX;
		var clr = overlay.querySelector('.ls-cd-clear');
		if (clr) clr.classList.toggle('is-hidden', !value);
		var note = overlay.querySelector('#ls-cd-note-text');
		if (note && state.detail.editing) note.textContent = clientDetailEditNote(value);
	}
}

function startDetailEdit() {
	if (!state.detail || !state.detail.mac) return;
	state.detail.editing = true;
	state.detail.draft = deviceAlias(state.detail.mac);
	state.detail.error = '';
	state.detail.notice = '';
	renderClientDetail(true);
	focusDetailInput();
}

function cancelDetailEdit() {
	if (!state.detail || state.detail.busy) return;
	state.detail.editing = false;
	state.detail.draft = '';
	state.detail.error = '';
	state.detail.notice = '';
	renderClientDetail(true);
}

function saveClientDetailAlias() {
	var dt = state.detail;
	if (!dt || dt.busy || !dt.mac) return;
	var inp = document.getElementById('ls-cd-input');
	var val = trimDeviceName(inp ? inp.value : dt.draft);
	if (deviceNameLength(val) > DEVICE_NAME_MAX) {
		dt.error = '备注名最多 ' + DEVICE_NAME_MAX + ' 个字符';
		renderClientDetail(true);
		focusDetailInput();
		return;
	}
	dt.draft = val;
	dt.busy = true;
	dt.error = '';
	dt.notice = '';
	if (inp) inp.disabled = true;
	var saveBtn = document.querySelector('#ls-client-detail [data-cd-action="save"]');
	if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
	var cancelBtn = document.querySelector('#ls-client-detail [data-cd-action="cancel"]');
	if (cancelBtn) cancelBtn.disabled = true;
	var args = val ? [ 'set', dt.mac, encodeNameToken(val) ] : [ 'del', dt.mac ];
	fs.exec('/usr/libexec/lusion-device-names', args).then(function (res) {
		if (!res || res.code !== 0)
			throw new Error((res && res.stderr ? String(res.stderr).trim() : '') || '写入失败');
		if (val) state.deviceNames[dt.mac] = val;
		else delete state.deviceNames[dt.mac];
		dt.busy = false;
		dt.editing = false;
		dt.draft = '';
		dt.error = '';
		dt.notice = val ? '备注名已保存' : '已恢复默认主机名';
		refreshClientsListDom();
		renderClientDetail(true);
		var cur = dt;
		setTimeout(function () {
			if (state.detail === cur && !cur.editing && cur.notice) {
				cur.notice = '';
				renderClientDetail(true);
			}
		}, 2200);
	}).catch(function (err) {
		dt.busy = false;
		var msg = err && err.message ? err.message : '';
		if (msg.indexOf('Error:') === 0) msg = msg.slice(6).trim();
		dt.error = '保存失败：' + (msg || '请稍后重试');
		renderClientDetail(true);
		focusDetailInput();
	});
}

function closeClientDetail() {
	var overlay = document.getElementById('ls-client-detail');
	var editOverlay = document.getElementById('ls-net-edit');
	if (editOverlay) {
		editOverlay.classList.remove('is-open');
		editOverlay.hidden = true;
	}
	if (detailNoticeTimer) { clearTimeout(detailNoticeTimer); detailNoticeTimer = null; }
	document.body.classList.remove('ls-cd-open');
	if (overlay) overlay.classList.remove('is-open');
	state.detail = null;
	setTimeout(function () {
		if (!state.detail && overlay) overlay.hidden = true;
	}, 230);
}

function openClientDetail(key) {
	var d = state.d;
	var list = (d && Array.isArray(d.clients)) ? d.clients : [];
	var c = list.filter(function (x) { return x.key === key; })[0];
	if (!c) return;
	var overlay = ensureClientDetailOverlay();
	delete clientRateTierMemo['detail-down'];
	delete clientRateTierMemo['detail-up'];
	state.detail = {
		key: c.key,
		mac: String(c.macaddr || '').toUpperCase(),
		client: c,
		editing: false,
		draft: '',
		busy: false,
		error: '',
		notice: '',
		sub: null,
		net: {
			ipLoaded: false, ipLoading: false, ipBinding: null, lanIp: '', ipError: '', ipBusy: false,
			limitsLoaded: false, limitsLoading: false, limits: {}, limitsError: ''
		}
	};
	overlay.hidden = false;
	renderClientDetail(true);
	void overlay.offsetWidth;
	overlay.classList.add('is-open');
	document.body.classList.add('ls-cd-open');
	loadDetailNetwork(state.detail);
}

function syncClientDetail(d) {
	if (!state.detail) return;
	var list = (d && Array.isArray(d.clients)) ? d.clients : [];
	var found = list.filter(function (x) { return x.key === state.detail.key; })[0];
	if (found) {
		state.detail.client = found;
		state.detail.mac = String(found.macaddr || '').toUpperCase();
	}
	if (!state.detail.editing && !state.detail.busy && !(state.detail.net && state.detail.net.ipBusy))
		renderClientDetail();
}

function ensureClientDetailOverlay() {
	var overlay = document.getElementById('ls-client-detail');
	if (overlay) return overlay;
	overlay = document.createElement('div');
	overlay.id = 'ls-client-detail';
	overlay.className = 'ls-cd-overlay';
	overlay.hidden = true;
	overlay.innerHTML = '<div class="ls-cd-panel" role="dialog" aria-modal="true" aria-labelledby="ls-cd-title"></div>';
	document.body.appendChild(overlay);

	overlay.addEventListener('click', function (ev) {
		if (!state.detail) return;
		if (ev.target === overlay) { closeClientDetail(); return; }
		var btn = ev.target.closest ? ev.target.closest('[data-cd-action]') : null;
		if (!btn) return;
		var act = btn.getAttribute('data-cd-action');
		if (act === 'close') closeClientDetail();
		else if (act === 'edit') startDetailEdit();
		else if (act === 'cancel') cancelDetailEdit();
		else if (act === 'clear' || act === 'restore') setDetailDraft('');
		else if (act === 'save') saveClientDetailAlias();
		else if (act === 'ip-bind') openNetSub('ip');
		else if (act === 'ip-unbind') unbindStaticIp();
		else if (act === 'limit-set') openNetSub('limit');
		else if (act === 'copy') {
			var text = btn.getAttribute('data-cd-copy') || '';
			if (!text) return;
			copyText(text).then(function () {
				var lbl = btn.querySelector('span');
				if (!lbl) return;
				var old = lbl.textContent;
				lbl.textContent = '已复制';
				setTimeout(function () { lbl.textContent = old; }, 1200);
			}).catch(function () {});
		}
	});

	overlay.addEventListener('input', function (ev) {
		if (!ev.target || ev.target.id !== 'ls-cd-input' || !state.detail) return;
		var v = ev.target.value;
		state.detail.draft = v;
		state.detail.error = '';
		var cnt = overlay.querySelector('#ls-cd-count');
		if (cnt) cnt.textContent = deviceNameLength(v) + ' / ' + DEVICE_NAME_MAX;
		var clr = overlay.querySelector('.ls-cd-clear');
		if (clr) clr.classList.toggle('is-hidden', !v);
		var note = overlay.querySelector('#ls-cd-note-text');
		if (note) note.textContent = clientDetailEditNote(v);
	});

	overlay.addEventListener('keydown', function (ev) {
		if (!state.detail) return;
		if (ev.key === 'Enter' && ev.target && ev.target.id === 'ls-cd-input') {
			if (ev.isComposing) return;
			ev.preventDefault();
			saveClientDetailAlias();
		}
	});

	document.addEventListener('keydown', function (ev) {
		if (ev.key !== 'Escape' || !state.detail) return;
		if (state.detail.sub) {
			if (!state.detail.sub.busy) {
				ev.preventDefault();
				closeNetSub();
			}
		} else if (state.detail.editing && !state.detail.busy) {
			ev.preventDefault();
			cancelDetailEdit();
		} else if (!state.detail.busy) {
			ev.preventDefault();
			closeClientDetail();
		}
	});
	return overlay;
}

function clientOnlineCount(d) {
	var n = 0;
	var list = (d && Array.isArray(d.clients)) ? d.clients : [];
	list.forEach(function (c) { if (c.online) n++; });
	return n;
}

function clientStatText(d) {
	var list = (d && Array.isArray(d.clients)) ? d.clients : [];
	return clientOnlineCount(d) + ' / ' + list.length + ' 在线';
}

function clientOnlineTotalHtml(d) {
	var list = (d && Array.isArray(d.clients)) ? d.clients : [];
	return clientOnlineCount(d) + ' <small>/ ' + list.length + ' 台</small>';
}

function clientRowMeta(c, d) {
	var ip = pickClientIp(c);
	var mac = c.macaddr || '';
	var name = clientDisplayName(c);
	var alias = mac ? deviceAlias(mac) : '';
	var letter = String(name).replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '').charAt(0) || '?';
	var ic = hostIconCache[String(mac).toUpperCase()];
	var conn = clientConnInfo(mac, d, c.online);
	var connTxt = conn.sub ? conn.txt + ' · ' + conn.sub : conn.txt;
	var connTitle = conn.title;
	if (!c.online && conn.txt === '—') {
		connTxt = '离线';
		connTitle = '当前离线';
	}
	var title = name + (alias && c.hostname && alias !== c.hostname ? '（原 ' + c.hostname + '）' : '') + ' · ' + (mac || '无 MAC') + ' · ' + (c.online ? '在线' : '离线');
	return { ip: ip, mac: mac, name: name, alias: alias, letter: letter, ic: ic, conn: conn, connTxt: connTxt, connTitle: connTitle, title: title };
}

function clientRowRateInfo(c, d, meta) {
	var tr = c.traffic || trafficForMac(meta.mac, d);
	var down = tr ? Number(tr.download_bytes_per_sec) || 0 : 0;
	var up = tr ? Number(tr.upload_bytes_per_sec) || 0 : 0;
	var rateKey = 'list-' + String(meta.mac || c.key || meta.ip || meta.name);
	var rdown = d.pendingClient ? { v: '--', u: '' } : fmtClientRateAdaptive(down, rateKey + '-down');
	var rup = d.pendingClient ? { v: '--', u: '' } : fmtClientRateAdaptive(up, rateKey + '-up');
	var active = !d.pendingClient && (down + up) > 0;
	var rateTitle = d.pendingClient ? '正在读取客户端速率…' : ('下载 ' + rdown.v + ' ' + rdown.u + ' · 上传 ' + rup.v + ' ' + rup.u);
	return { rdown: rdown, rup: rup, active: active, rateTitle: rateTitle };
}

function clientTrafficOf(c, d) {
	if (!c) return null;
	return c.traffic || trafficForMac(c.macaddr, d);
}

function clientSortValue(c, d) {
	var tr = clientTrafficOf(c, d);
	return tr ? (Number(tr.download_bytes_per_sec) || 0) + (Number(tr.upload_bytes_per_sec) || 0) : 0;
}

function clientSearchHaystack(c, d, m) {
	var alias = m.mac ? deviceAlias(m.mac) : '';
	return [ m.name, c.hostname || '', alias, m.ip, m.mac, m.connTxt, m.connTitle ].join(' ').toLowerCase();
}

/* Return the visible client rows after the toolbar's search / online filter and sort.
 * Everything here is local to the browser: the backend poll payload is unchanged. */
function visibleClientRows(d) {
	var rows = (d && Array.isArray(d.clients)) ? d.clients : [];
	var q = String(state.clientsQuery || '').trim().toLowerCase();
	var parts = q ? q.split(/\s+/) : [];
	var onlineOnly = !!state.clientsOnlineOnly;
	var out = rows.filter(function (c) {
		if (onlineOnly && !c.online) return false;
		if (!parts.length) return true;
		var meta = clientRowMeta(c, d);
		var hay = clientSearchHaystack(c, d, meta);
		for (var i = 0; i < parts.length; i++) {
			if (hay.indexOf(parts[i]) < 0) return false;
		}
		return true;
	});
	if (state.clientsSort === 'rate') {
		out.sort(function (a, b) {
			if (a.online !== b.online) return a.online ? -1 : 1;
			var va = clientSortValue(a, d);
			var vb = clientSortValue(b, d);
			if (vb !== va) return vb - va;
			return String(clientDisplayName(a)).localeCompare(String(clientDisplayName(b)));
		});
	}
	return out;
}

function clientsFilterKey() {
	return [ String(state.clientsQuery || ''), state.clientsOnlineOnly ? '1' : '0', state.clientsSort || 'default' ].join('\u0003');
}

function clientsToolbarHtml(d) {
	var online = clientOnlineCount(d);
	var all = (d && Array.isArray(d.clients)) ? d.clients.length : 0;
	var q = String(state.clientsQuery || '');
	var sort = state.clientsSort || 'default';
	var opts = [
		[ 'default', '默认排序' ],
		[ 'rate', '实时速率（高→低）' ]
	].map(function (it) {
		return '<option value="' + it[0] + '"' + (sort === it[0] ? ' selected' : '') + '>' + it[1] + '</option>';
	}).join('');
	return '<div class="ls-clients-toolbar" id="ls-clients-toolbar">' +
		'<div class="ls-clients-search">' +
			'<span class="ls-clients-search-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></span>' +
			'<input type="search" id="ls-clients-search" value="' + esc(q) + '" placeholder="搜索名称 / IP / MAC" autocomplete="off" spellcheck="false" aria-label="搜索客户端">' +
			'<button type="button" class="ls-clients-search-clear" data-clients-clear aria-label="清空搜索"' + (q ? '' : ' hidden') + '>×</button>' +
		'</div>' +
		'<div class="ls-clients-filters" role="group" aria-label="客户端筛选">' +
			'<button type="button" class="ls-clients-chip' + (state.clientsOnlineOnly ? ' active' : '') + '" data-clients-filter="online">仅看在线 <b>' + online + '</b></button>' +
			'<button type="button" class="ls-clients-chip' + (!state.clientsOnlineOnly ? ' active' : '') + '" data-clients-filter="all">全部 <b>' + all + '</b></button>' +
		'</div>' +
		'<label class="ls-clients-sort-wrap" title="排序方式">' +
			'<span class="ls-clients-sort-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg></span>' +
			'<select class="ls-clients-sort" data-clients-sort aria-label="排序方式">' + opts + '</select>' +
		'</label>' +
	'</div>';
}

function syncClientsToolbar(root, d) {
	if (!root || !d) return;
	var bar = root.querySelector('#ls-clients-toolbar');
	if (!bar) return;
	var inp = bar.querySelector('#ls-clients-search');
	if (inp && document.activeElement !== inp && inp.value !== state.clientsQuery)
		inp.value = state.clientsQuery;
	var clr = bar.querySelector('[data-clients-clear]');
	if (clr) clr.hidden = !state.clientsQuery;
	var online = clientOnlineCount(d);
	var all = Array.isArray(d.clients) ? d.clients.length : 0;
	var btns = bar.querySelectorAll('[data-clients-filter]');
	for (var i = 0; i < btns.length; i++) {
		var b = btns[i];
		var isOnline = b.getAttribute('data-clients-filter') === 'online';
		b.classList.toggle('active', isOnline === !!state.clientsOnlineOnly);
		var cnt = b.querySelector('b');
		if (cnt) {
			var txt = String(isOnline ? online : all);
			if (cnt.textContent !== txt) cnt.textContent = txt;
		}
	}
	var sel = bar.querySelector('[data-clients-sort]');
	if (sel && sel.value !== state.clientsSort)
		sel.value = state.clientsSort;
}

function clientsStructureKey(d) {
	var fkey = clientsFilterKey();
	var rows = visibleClientRows(d);
	if (!rows.length) {
		var all = (d && Array.isArray(d.clients)) ? d.clients.length : 0;
		return 'empty\u0003' + fkey + '\u0003' + all + '\u0003' + clientOnlineCount(d);
	}
	return fkey + '\u0002' + rows.map(function (c, idx) {
		var m = clientRowMeta(c, d);
		var ic = m.ic ? (m.ic.title || m.ic.label || m.ic.name || '1') : '';
		return [ idx, c.key, c.online ? 1 : 0, m.ip, m.mac, m.name, m.alias, m.connTxt, m.connTitle, m.conn.icon, m.title, ic, c.hostname || '' ].join('\u0001');
	}).join('\u0002');
}

function clientsBody(d) {
	var allRows = (d && Array.isArray(d.clients)) ? d.clients : [];
	if (!allRows.length)
		return '<div class="ls-empty">暂无客户端</div>';

	var rows = visibleClientRows(d);
	if (!rows.length) {
		return '<div class="ls-empty ls-clients-empty">没有匹配的客户端<span>试试清空搜索或切换为「全部」</span></div>';
	}

	var head = '<div class="ls-ct-head"><span>设备</span><span>IP 地址</span><span>连接方式</span><span>实时速率</span></div>';
	var body = rows.map(function (c, idx) {
		var m = clientRowMeta(c, d);
		var r = clientRowRateInfo(c, d, m);
		return '<div class="ls-crow ls-crow-click' + (c.online ? '' : ' offline') + '" title="' + esc(m.title) + '" role="button" tabindex="0" data-client-key="' + esc(c.key) + '" aria-label="查看设备详情：' + esc(m.name) + '">' +
			'<div class="ls-crow-dev">' +
			'<span class="ls-avatar a' + (idx % 5 + 1) + (m.ic ? ' has-oui' : '') + '" data-mac="' + esc(m.mac) + '" data-hostname="' + esc(c.hostname || '') + '"' + (m.ic ? ' data-icon-done="1" title="' + esc(m.ic.title || '') + '"' : '') + '>' +
			(m.ic ? avatarIconMarkup(m.ic) : '<span class="ls-avatar-letter">' + esc(m.letter) + '</span>') + '</span>' +
			'<span class="ls-crow-name">' + esc(m.name) + '</span></div>' +
			'<span class="ls-crow-ip mono" title="' + esc(m.ip) + '">' + esc(m.ip || '--') + '</span>' +
			'<span class="ls-crow-conn" title="' + esc(m.connTitle) + '"><span class="ls-crow-conn-ico">' + m.conn.icon + '</span>' + esc(m.connTxt) + '</span>' +
			'<span class="ls-crow-rate ls-rate-stack' + (r.active ? ' active' : ' is-idle') + '" title="' + esc(r.rateTitle) + '">' +
			'<span class="ls-rate-pill down"><span class="ls-rate-arrow">↓</span><span class="ls-rate-label">下载</span><span class="ls-rate-value">' + r.rdown.v + '<small>' + r.rdown.u + '</small></span></span>' +
			'<span class="ls-rate-pill up"><span class="ls-rate-arrow">↑</span><span class="ls-rate-label">上传</span><span class="ls-rate-value">' + r.rup.v + '<small>' + r.rup.u + '</small></span></span></span>' +
			'</div>';
	}).join('');
	return '<div class="ls-ctable">' + head + body + '</div>';
}

function applyClientsRates(el, d) {
	var rows = (d && Array.isArray(d.clients)) ? d.clients : [];
	var byKey = {};
	rows.forEach(function (c) { byKey[String(c.key)] = c; });
	var nodes = el.querySelectorAll('.ls-crow[data-client-key]');
	for (var i = 0; i < nodes.length; i++) {
		var row = nodes[i];
		var c = byKey[String(row.getAttribute('data-client-key'))];
		if (!c) continue;
		var m = clientRowMeta(c, d);
		var r = clientRowRateInfo(c, d, m);
		var rateEl = row.querySelector('.ls-crow-rate');
		if (rateEl) {
			rateEl.classList.toggle('active', r.active);
			rateEl.classList.toggle('is-idle', !r.active);
			if (rateEl.getAttribute('title') !== r.rateTitle)
				rateEl.setAttribute('title', r.rateTitle);
		}
		var dv = row.querySelector('.ls-rate-pill.down .ls-rate-value');
		var dh = r.rdown.v + '<small>' + r.rdown.u + '</small>';
		if (dv && dv._lsHtml !== dh) {
			dv.innerHTML = dh;
			dv._lsHtml = dh;
		}
		var uv = row.querySelector('.ls-rate-pill.up .ls-rate-value');
		var uh = r.rup.v + '<small>' + r.rup.u + '</small>';
		if (uv && uv._lsHtml !== uh) {
			uv.innerHTML = uh;
			uv._lsHtml = uh;
		}
	}
}

function updateClientsBody(el, d) {
	if (!el) return false;
	var sig = clientsStructureKey(d);
	if (el._lsStructKey === sig) {
		applyClientsRates(el, d);
		return false;
	}
	var cst = el.scrollTop;
	var html = clientsBody(d);
	el.innerHTML = html;
	el._lsHtml = html;
	el._lsStructKey = sig;
	resolveClientIcons(el);
	if (cst) el.scrollTop = cst;
	return true;
}

function kvRow(k, v, mono, copy) {
	return '<div class="ls-kv"><span class="k">' + esc(k) + '</span><span class="v' + (mono ? ' mono' : '') + (copy ? ' ls-copy' : '') + '"' + (copy ? ' data-copy="' + esc(v) + '" title="点击复制"' : '') + '>' + esc(v || '--') + '</span></div>';
}

function wanGateway(d) {
	var m = (d && d.main) || {};
	if (Array.isArray(m.route)) {
		var def = m.route.filter(function (r) { return r.target === '0.0.0.0' && r.mask === 0; })[0];
		if (def && def.nexthop) return def.nexthop;
	}
	return (m['ipv4-address'] && m['ipv4-address'][0] && m['ipv4-address'][0].gateway) || '';
}

function latencyHtml() {
	var l = state.latency;
	if (!l || !l.gw)
		return '<span class="ls-pill" id="ls-latency-val">测速中</span>';
	if (l.ms == null)
		return '<span class="ls-pill err" id="ls-latency-val">超时</span>';
	var cls = l.ms < 50 ? 'ok' : l.ms < 150 ? 'warn' : 'err';
	var txt = l.ms < 10 ? l.ms.toFixed(1) : l.ms.toFixed(0);
	return '<span class="ls-pill ' + cls + '" id="ls-latency-val">' + txt + ' ms</span>';
}

function refreshLatencyDom() {
	var el = document.getElementById('ls-latency-val');
	if (el) el.outerHTML = latencyHtml();
}

function maybeRefreshLatency(d) {
	var gw = wanGateway(d);
	if (!gw) { queueNatProbe(d); return; }
	var now = Date.now();
	if (state.latency && state.latency.gw === gw && now - state.latency.t < 12000) { queueNatProbe(d); return; }
	if (state.latencyBusy) return;
	state.latencyBusy = true;
	fs.exec('/usr/libexec/lusion-latency', [ gw ]).then(function (res) {
		var txt = res && res.stdout ? String(res.stdout).trim() : '';
		var ms = parseFloat(txt);
		state.latency = { gw: gw, ms: isNaN(ms) ? null : ms, t: Date.now() };
	}).catch(function () {
		state.latency = { gw: gw, ms: null, t: Date.now() };
	}).then(function () {
		state.latencyBusy = false;
		refreshLatencyDom();
		/* Run NAT probe after the gateway ping finishes, so the two exec calls
		 * never compete with each other during page load. */
		queueNatProbe(state.d || d);
	});
}

var NAT_TYPES = {
	fullcone: { label: '全锥形 NAT', hint: 'Full Cone NAT', cls: 'ok' },
	restricted: { label: '受限锥形 NAT', hint: 'Restricted Cone NAT', cls: 'warn' },
	port_restricted: { label: '端口受限 NAT', hint: 'Port Restricted Cone NAT', cls: 'warn' },
	symmetric: { label: '对称型 NAT', hint: 'Symmetric NAT', cls: 'warn' },
	cone: { label: '锥形 NAT', hint: 'Cone NAT', cls: 'info' },
	unknown: { label: '检测失败', hint: 'NAT detection failed', cls: 'err' }
};

function natKey(d) {
	if (!d || !d.isWan || !d.main || !d.up) return '';
	var m = d.main;
	var ip = firstAddr(m, 'ipv4-address');
	if (!ip) return '';
	var gw = wanGateway(d) || ifaceGateway(m);
	if (!gw) return '';
	var dev = m.l3_device || m.device || '';
	return ip + '|' + gw + '|' + dev;
}

function natUptime(d) {
	var u = d && d.main ? parseInt(d.main.uptime, 10) : NaN;
	return isNaN(u) || u < 0 ? null : u;
}

function natSessionStart(up) {
	return up == null ? null : Date.now() / 1000 - up;
}

/* The router-side cache also checks the WAN uptime progression; this in-page
 * check catches a redial while the dashboard stays open. */
function natValid(d, n) {
	if (!n) return false;
	var key = natKey(d);
	if (!key || n.key !== key) return false;
	var up = natUptime(d);
	if (up != null && n.uptime != null) {
		if (up + 2 < n.uptime) return false;
		if (n.started != null && Date.now() / 1000 - up > n.started + 8) return false;
	}
	return true;
}

function setNatState(d, type) {
	var up = natUptime(d);
	state.nat = {
		key: natKey(d),
		uptime: up,
		started: natSessionStart(up),
		type: NAT_TYPES[type] ? type : 'unknown',
		t: Date.now()
	};
}

function natHtml(d) {
	d = d || state.d;
	var key = d ? natKey(d) : '';
	var pill;
	if (!key) {
		pill = '<span class="ls-pill off" id="ls-nat-val">--</span>';
	} else if (state.natBusy || !natValid(d, state.nat)) {
		pill = '<span class="ls-pill" id="ls-nat-val">检测中</span>';
	} else {
		var info = NAT_TYPES[state.nat.type] || NAT_TYPES.unknown;
		pill = '<span class="ls-pill ' + info.cls + '" id="ls-nat-val" title="' + esc(info.hint) + '">' + esc(info.label) + '</span>';
	}
	var tip = !key ? '无可用 WAN 连接' : (state.natBusy ? '正在检测 NAT 类型' : '重新检测 NAT 类型');
	var disabled = !key || state.natBusy;
	return '<span class="ls-nat-box" id="ls-nat-box">' +
		'<button type="button" class="ls-nat-refresh' + (state.natBusy ? ' spinning' : '') + '" id="ls-nat-refresh" data-nat-refresh title="' + esc(tip) + '" aria-label="' + esc(tip) + '"' + (disabled ? ' disabled' : '') + '>' + ICON.refresh + '</button>' + pill + '</span>';
}

function refreshNatDom() {
	var el = document.getElementById('ls-nat-box');
	if (el) el.outerHTML = natHtml(state.d);
}

function queueNatProbe(d) {
	var key = natKey(d);
	if (!key) return;
	if (natValid(d, state.nat)) return;
	if (state.natBusy || state.natTimer) return;
	state.natTimer = setTimeout(function () {
		state.natTimer = null;
		if (state.d) maybeRefreshNat(state.d);
	}, 200);
}

function runNatProbe(force) {
	var d = state.d;
	var key = natKey(d);
	if (!key || state.natBusy) return;
	var up = natUptime(d);
	var started = natSessionStart(up);
	var args = [force ? 'force' : 'check', key, up == null ? '' : String(up)];
	state.natBusy = true;
	if (force) state.nat = null;
	refreshNatDom();
	fs.exec('/usr/libexec/lusion-nat', args).then(function (res) {
		var txt = res && res.stdout ? String(res.stdout).trim().split(/\s+/)[0] : '';
		var cur = state.d;
		var curStarted = cur ? natSessionStart(natUptime(cur)) : null;
		var reset = started != null && curStarted != null && curStarted > started + 8;
		if (!cur || (natKey(cur) === key && !reset))
			setNatState(cur || d, NAT_TYPES[txt] ? txt : 'unknown');
	}).catch(function () {
		if (!state.d || natKey(state.d) === key)
			setNatState(state.d, 'unknown');
	}).then(function () {
		state.natBusy = false;
		refreshNatDom();
	});
}

function maybeRefreshNat(d) {
	var key = natKey(d);
	if (!key) return;
	if (natValid(d, state.nat)) return;
	if (state.natBusy) return;
	if (state.nat) state.nat = null;
	runNatProbe(false);
}

function forceRefreshNat() {
	if (state.natBusy) return;
	var d = state.d;
	if (!d || !natKey(d)) return;
	runNatProbe(true);
}

function infoRow(ico, k, vHtml, mono, copyVal) {
	return '<div class="ls-info-row">' +
		'<span class="ls-info-ico">' + ico + '</span>' +
		'<span class="k">' + esc(k) + '</span>' +
		'<span class="v' + (mono ? ' mono' : '') + (copyVal ? ' ls-copy' : '') + '"' + (copyVal ? ' data-copy="' + esc(copyVal) + '" title="点击复制"' : '') + '>' + vHtml + '</span>' +
		'</div>';
}

function wanInfoBody(d) {
	var m = d.main || {};
	var gw = wanGateway(d);
	var dnsList = Array.isArray(m['dns-server']) ? m['dns-server'].filter(Boolean) : [];
	var dns1 = dnsList[0] || '';
	var dns2 = dnsList[1] || '';
	var v6src = d.wan6 || {};
	var v6 = firstAddr(m, 'ipv6-address') || firstAddr(v6src, 'ipv6-address');
	var ip4 = firstAddr(m, 'ipv4-address');
	var escV = function (v) { return esc(v || '--'); };

	return '<div class="ls-info-list">' +
		infoRow(ICON.globe, 'WAN IPv4', escV(ip4), true, ip4) +
		infoRow(ICON.link, 'WAN 网关', escV(gw), true, gw) +
		infoRow(ICON.clock, '拨号时长', escV(fmtDialUptime(m.uptime)), false, '') +
		infoRow(ICON.pulse, '网关延迟', latencyHtml(), false, '') +
		infoRow(ICON.nat, 'NAT 类型', natHtml(d), false, '') +
		infoRow(ICON.dns, 'DNS 1', escV(dns1), true, dns1) +
		infoRow(ICON.dns, 'DNS 2', escV(dns2), true, dns2) +
		infoRow(ICON.wan, 'IPv6', escV(v6), true, v6) +
		'</div>';
}

function ponCell(k, v, cls, barCls, widthPct, badge, tip) {
	var w = Math.max(8, Math.min(100, widthPct || 100));
	var tone = (cls === 'err' || cls === 'warn') ? ' is-' + cls : '';
	var badgeHtml = badge ? '<span class="ls-pon-badge ' + (cls || '') + '">' + esc(badge) + '</span>' : '';
	return '<div class="ls-pon-cell' + tone + '"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' +
		'<div class="k">' + esc(k) + badgeHtml + '</div>' +
		'<div class="v ' + (cls || '') + '">' + esc(v) + '</div>' +
		'<i class="ls-pon-bar ' + barCls + '" style="width:' + w.toFixed(0) + '%"></i></div>';
}

function ponLaserOff(p) {
	if (!p) return false;
	if (p.laser === false || p.laser === 0 || p.laser === '0' ||
		typeof p.laser === 'string' && /^(off|disabled)$/i.test(p.laser))
		return true;
	if (p.laser_off === true || p.tx_disable === true || p.tx_disabled === true ||
		p.tx_enabled === false || p.tx_enabled === 0 || p.tx_enabled === '0' ||
		p.tx_laser === 0 || p.tx_laser === '0' || p.tx_laser === false)
		return true;
	return typeof p.state === 'string' && /激光已关闭|laser\s*(off|disabled)|tx\s*(off|disabled)/i.test(p.state);
}

function ponBody(p, twoRow) {
	if (!p) return '';
	var rx = p.rx != null ? Number(p.rx) : null;
	var tx = p.tx != null ? Number(p.tx) : null;
	var loss = (rx != null && tx != null) ? tx - rx : null;
	var rxCls = rx == null ? '' : (rx > -25 ? 'ok' : rx > -28 ? 'warn' : 'err');
	var rxBadge = rx == null ? '' : (rxCls === 'err' ? '偏弱' : (rxCls === 'warn' ? '预警' : ''));
	var rxBar = rxCls === 'err' ? 'red' : (rxCls === 'warn' ? 'amber' : 'green');
	var fmtN = function (v, unit, d) { return v == null || isNaN(v) ? '--' : Number(v).toFixed(d) + ' ' + unit; };
	var laserOff = ponLaserOff(p);
	var stateTxt = String(p.state || '已连接');
	var okState = /^(o5|up|online|已注册|已连接)$/i.test(stateTxt);
	var stateLabel = stateTxt;
	if (laserOff) stateLabel = '激光已关闭';
	else if (/^o[1-5]$/i.test(stateLabel)) stateLabel += okState ? ' · 已注册' : ' · 未注册';
	var stateCls = laserOff ? 'off' : (okState ? 'ok' : 'warn');

	var rxW = rx == null ? 30 : rx >= -20 ? 100 : rx >= -23 ? 86 : rx >= -26 ? 70 : rx >= -28 ? 54 : 38;
	var txW = tx == null ? 30 : Math.max(30, Math.min(100, tx / 5 * 100));
	var lossW = loss == null ? 30 : Math.max(30, Math.min(100, loss / 30 * 100));
	var tempW = p.temp == null ? 30 : Math.max(28, Math.min(100, Number(p.temp) / 70 * 100));
	var voltW = p.voltage == null ? 30 : Math.max(28, Math.min(100, Number(p.voltage) / 5 * 100));

	return '<div class="ls-card-head">' +
		'<div class="ls-card-title"><span class="ls-ico">' + ICON.pon + '</span>PON 光模块</div>' +
		'<div class="ls-card-tools"><span class="ls-pill ' + stateCls + '"' + (laserOff ? ' title="PON 光模块发射激光已关闭"' : '') + '><i class="ls-dot"></i>' + esc(stateLabel) + '</span>' + dragHandle() + homeWidthControl('pon') + cardToggle('pon') + '</div>' +
		'</div>' +
		'<div class="ls-card-body">' +
		'<div class="ls-pon-row' + (twoRow ? ' ls-pon-two' : '') + '">' +
		ponCell('接入模式', p.mode || '--', 'mode', 'blue', 100) +
		ponCell('收光功率', fmtN(rx, 'dBm', 1), rxCls, rxBar, rxW, rxBadge, '收光功率阈值：> -25 dBm 正常，≤ -25 dBm 预警，≤ -28 dBm 偏弱') +
		ponCell('发光功率', fmtN(tx, 'dBm', 1), '', 'green', txW) +
		ponCell('光衰', fmtN(loss, 'dB', 1), '', 'green', lossW) +
		ponCell('模块温度', fmtN(p.temp, '°C', 0), '', 'green', tempW) +
		ponCell('模块电压', fmtN(p.voltage, 'V', 1), '', 'blue', voltW) +
		'</div>' +
		'</div>';
}

function wifiLinkHref(radio) {
	var base = window.location.pathname.split('/admin/')[0] || '';
	return base + '/admin/network/wireless#cbi-wireless-' + encodeURIComponent(radio);
}

function wifiListBody(list) {
	list = list || [];
	if (!list.length) return '<div class="ls-empty">未检测到 WiFi 驱动</div>';
	return '<div class="ls-wifi-list">' + list.map(function (w) {
		var bandCls = w.band === '2.4G' ? 'g24' : (w.band === '5G' ? 'g5' : 'g6');
		var meta = (w.up === false ? '已禁用 · ' : '') + '信道 ' + esc(w.channel) + (w.htmode ? ' · ' + esc(w.htmode) : '');
		return '<a class="ls-wifi-row' + (w.up === false ? ' is-off' : '') + '" href="' + esc(wifiLinkHref(w.id)) + '" title="前往 ' + esc(w.band) + ' 无线设置">' +
			'<span class="ls-wifi-band ' + bandCls + '">' + esc(w.band) + '</span>' +
			'<span class="ls-wifi-main"><span class="ls-wifi-ssid">' + esc(w.ssid) + '</span><span class="ls-wifi-meta">' + meta + '</span></span>' +
			'<span class="ls-wifi-count">' + (w.stations || 0) + ' 台</span>' +
			'<span class="ls-wifi-arrow">' + ICON.chevron + '</span></a>';
	}).join('') + '</div>';
}

function wifiBody(list) {
	var info = wifiStatusInfo(list);
	if (!info) return '';
	return '<div class="ls-card-head">' +
		'<div class="ls-card-title"><span class="ls-ico">' + ICON.wifi + '</span>WiFi</div>' +
		'<div class="ls-card-tools"><span class="ls-pill ' + info.cls + '" id="ls-wifi-pill"><i class="ls-dot"></i>' + esc(info.label) + '</span>' + dragHandle() + homeWidthControl('wifi') + cardToggle('wifi') + '</div>' +
		'</div>' +
		'<div class="ls-card-body" id="ls-wifi-body">' + wifiListBody(list) + '</div>';
}

function isPonPort(n) {
	return /^(pon|gpon|epon|xgs)/i.test(String(n || ''));
}

function isAuxPonPort(n) {
	return /(oam|omci|ploam)/i.test(String(n || ''));
}

function pickPonPort(names) {
	var pons = (names || []).filter(function (n) { return isPonPort(n) && !isAuxPonPort(n); });
	pons.sort(function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); });
	if (pons.length <= 1) return pons[0] || '';
	/* Realtek exposes auxiliary PON nodes (pon-oam0 / pon-omci); keep only
	   the real data port, preferring the canonical pon0 name. */
	var pick = pons.filter(function (n) { return /^pon0$/i.test(n); })[0];
	if (!pick) pick = pons.filter(function (n) { return /^pon$/i.test(n); })[0];
	if (!pick) pick = pons.filter(function (n) { return /^(pon|gpon|epon|xgs)\d*$/i.test(n); })[0];
	return pick || pons[0];
}

function portLabel(n) {
	if (/^pon$/i.test(n)) return 'PON';
	var m = String(n).match(/^lan(\d+)$/i);
	if (m) return 'LAN' + m[1];
	if (/^usb/i.test(n)) return String(n).toUpperCase().replace(/^USB[_-]?/, 'USB ');
	return String(n).toUpperCase();
}

function portIcon(n) {
	if (/^pon/i.test(n)) return ICON.pon;
	if (/^usb/i.test(n)) return ICON.usb;
	return ICON.port;
}

function portIsUp(n, d) {
	if (/^pon/i.test(n)) return true;
	if (/^usb/i.test(n)) {
		var u = usbPortFor(n, d);
		return !!(u && u.connected);
	}
	var di = d && d.devices && d.devices[n];
	return !!(di && di.up && di.carrier !== false);
}

function parseLinkSpeed(s) {
	var m = String(s == null ? '' : s).match(/^(\d+)([FH])?/i);
	if (!m) return null;
	var n = Number(m[1]);
	var speed = n >= 10000 ? (n / 1000) + ' Gbps' : n + ' Mbps';
	var duplex = m[2] === 'F' ? '全双工' : m[2] === 'H' ? '半双工' : '';
	return { speed: speed, duplex: duplex };
}

function ifacesForPort(dev, d) {
	var out = [], seen = {};
	function add(i) {
		if (!i || !i.interface || seen[i.interface] || i.interface === 'loopback') return;
		seen[i.interface] = 1;
		out.push(i);
	}
	(d.ifaces || []).forEach(function (i) {
		if (!i || i.interface === 'loopback') return;
		var idev = i.device || '', l3 = i.l3_device || '';
		var hit = idev === dev || l3 === dev || (idev && idev.split('.')[0] === dev);
		if (!hit) {
			var br = d.devices && d.devices[idev];
			if (br && Array.isArray(br['bridge-members']) && br['bridge-members'].indexOf(dev) >= 0)
				hit = true;
		}
		if (hit) add(i);
	});
	/* WAN / WAN6 companions: IPv4 lives on wan, global IPv6 on wan6 */
	if (out.some(function (i) { return i.interface === 'wan' || i.interface === 'wan6'; })) {
		(d.ifaces || []).forEach(function (i) {
			if (i && (i.interface === 'wan' || i.interface === 'wan6')) add(i);
		});
	}
	return out;
}

function portIps(ifs) {
	var ips = [], seen = {};
	ifs.forEach(function (i) {
		(Array.isArray(i['ipv4-address']) ? i['ipv4-address'] : []).forEach(function (a) {
			if (a && a.address && !seen[a.address]) { seen[a.address] = 1; ips.push(a.address); }
		});
		(Array.isArray(i['ipv6-address']) ? i['ipv6-address'] : []).forEach(function (a) {
			var v = a && a.address ? String(a.address) : '';
			if (v && !/^fe80:/i.test(v) && v !== '::' && !seen[v]) { seen[v] = 1; ips.push(v); }
		});
	});
	return ips;
}

function usbTooltipHtml(dev, d) {
	var u = usbPortFor(dev, d) || { id: dev, name: portLabel(dev), connected: false, maxSpeed: 0, devices: [] };
	var up = !!u.connected;
	var label = u.name || portLabel(dev);
	var spec = usbSpecText(u.maxSpeed);
	var pd = usbPrimaryDevice(u);
	var speed = (up && pd && pd.speed) ? usbSpeedText(pd.speed) : '—';
	var nameTxt = (pd && pd.product) ? pd.product : (up ? '已连接设备' : '—');
	var mfrTxt = (pd && pd.manufacturer) ? pd.manufacturer : '';
	var vidpid = (pd && pd.vid && pd.pid) ? (String(pd.vid).toUpperCase() + ':' + String(pd.pid).toUpperCase()) : '';
	var serial = (pd && pd.serial) ? pd.serial : '';
	var devCount = (u.devices || []).length;

	return '<div class="ls-port-tip-head">' +
			'<div class="ls-port-tip-title"><span class="ls-ico">' + ICON.usb + '</span>' +
			'<div><strong>' + esc(label) + '</strong><span class="dev">' + esc(u.id || dev) + '</span></div></div>' +
			'<span class="ls-pill ' + (up ? 'ok' : 'err') + '"><i class="ls-dot"></i>' + (up ? '已连接' : '未连接') + '</span>' +
		'</div>' +
		'<div class="ls-port-tip-grid">' +
			'<span class="k">接口规格</span><span class="v">' + esc(spec) + '</span>' +
			'<span class="k">连接速率</span><span class="v">' + esc(speed) + '</span>' +
			'<span class="k">设备名称</span><span class="v">' + esc(nameTxt) + '</span>' +
			(mfrTxt ? '<span class="k">设备厂商</span><span class="v">' + esc(mfrTxt) + '</span>' : '') +
			(vidpid ? '<span class="k">设备 ID</span><span class="v mono">' + esc(vidpid) + '</span>' : '') +
			(serial ? '<span class="k">序列号</span><span class="v mono">' + esc(serial) + '</span>' : '') +
		'</div>' +
		'<div class="ls-port-tip-foot"><span>USB 端口状态每 3 秒刷新</span><span>' + (devCount ? '检测到 ' + devCount + ' 个设备' : '') + '</span></div>';
}

function portTooltipHtml(dev, d) {
	if (/^usb/i.test(dev))
		return usbTooltipHtml(dev, d);
	var di = (d.devices && d.devices[dev]) || {};
	var isPon = /^pon/i.test(dev);
	var up = portIsUp(dev, d);
	var label = portLabel(dev);
	var ponLaserOffFlag = isPon && ponLaserOff(d.pon);
	var stateTxt = ponLaserOffFlag ? '激光已关闭' : ((isPon && d.pon && d.pon.state) ? d.pon.state : (up ? '已连接' : '未连接'));
	var link = parseLinkSpeed(di.speed);
	var speedTxt = link ? (link.speed + (link.duplex ? ' · ' + link.duplex : '')) : (isPon ? ((d.pon && d.pon.mode) || 'PON 光口') : '—');

	if (di.duplex && !link) {
		var dx = /full/i.test(di.duplex) ? '全双工' : /half/i.test(di.duplex) ? '半双工' : String(di.duplex);
		speedTxt += ' · ' + dx;
	}

	var ifs = ifacesForPort(dev, d);
	var ifTxt = ifs.length ? ifs.map(function (i) { return i.interface + (i.proto ? ' (' + i.proto + ')' : ''); }).join(' / ') : '—';
	var uplinkIfs = portUplinkMap(d)[dev] || [];
	var ips = portIps(ifs);
	var ipTxt = ips.length ? ips.map(esc).join('<br>') : '—';
	var rates = (d.portRates && d.portRates[dev]) || null;
	var rx = fmtRate(rates ? rates.rx : null, 'port-tip:' + dev + ':rx');
	var tx = fmtRate(rates ? rates.tx : null, 'port-tip:' + dev + ':tx');
	var st = di.statistics || {};
	var totalTxt = (st.rx_bytes != null || st.tx_bytes != null)
		? '累计接收 ' + fmtBytes(Number(st.rx_bytes) || 0) + ' · 累计发送 ' + fmtBytes(Number(st.tx_bytes) || 0)
		: '';

	return '<div class="ls-port-tip-head">' +
			'<div class="ls-port-tip-title"><span class="ls-ico">' + portIcon(dev) + '</span>' +
			'<div><strong>' + esc(label) + '</strong><span class="dev">' + esc(dev) + '</span></div></div>' +
			'<span class="ls-pill ' + (up ? 'ok' : 'err') + '"><i class="ls-dot"></i>' + esc(stateTxt) + '</span>' +
		'</div>' +
		'<div class="ls-port-tip-grid">' +
			'<span class="k">协商速率</span><span class="v">' + esc(speedTxt) + '</span>' +
			'<span class="k">逻辑接口</span><span class="v">' + esc(ifTxt) + '</span>' +
			(uplinkIfs.length ? '<span class="k">上行链路</span><span class="v">' + esc(uplinkIfs.join(' / ')) + '</span>' : '') +
			'<span class="k">IP 地址</span><span class="v mono">' + ipTxt + '</span>' +
			'<span class="k">MAC 地址</span><span class="v mono">' + esc(di.macaddr || '—') + '</span>' +
			(di.mtu ? '<span class="k">MTU</span><span class="v">' + esc(di.mtu) + '</span>' : '') +
		'</div>' +
		'<div class="ls-port-tip-rates">' +
			'<div class="ls-port-tip-rate down"><span class="k">' + ICON.down + '实时下载</span><strong>' + rx.v + ' <small>' + rx.u + '</small></strong></div>' +
			'<div class="ls-port-tip-rate up"><span class="k">' + ICON.up + '实时上传</span><strong>' + tx.v + ' <small>' + tx.u + '</small></strong></div>' +
		'</div>' +
		'<div class="ls-port-tip-foot"><span>' + (rates ? '实时速率每 3 秒刷新' : '速率采样中…') + '</span><span>' + esc(totalTxt) + '</span></div>';
}

function ensurePortTip() {
	var tip = document.getElementById('ls-port-tip');
	if (!tip) {
		tip = document.createElement('div');
		tip.id = 'ls-port-tip';
		tip.className = 'ls-port-tip';
		tip.setAttribute('role', 'tooltip');
		tip.hidden = true;
		document.body.appendChild(tip);
	}
	return tip;
}

function positionPortTip(anchor) {
	var tip = document.getElementById('ls-port-tip');
	if (!tip || tip.hidden || !anchor) return;
	var r = anchor.getBoundingClientRect();
	var tw = tip.offsetWidth, th = tip.offsetHeight;
	var vw = window.innerWidth, vh = window.innerHeight;
	var left = Math.round(Math.max(12, Math.min(vw - tw - 12, r.left + r.width / 2 - tw / 2)));
	var top = Math.round(r.top - th - 10);
	if (top < 8) {
		var below = Math.round(r.bottom + 10);
		top = (below + th <= vh - 8) ? below : Math.round(Math.max(8, vh - th - 8));
	}
	tip.style.left = left + 'px';
	tip.style.top = top + 'px';
}

function showPortTip(dev, anchor) {
	if (!state.d) return;
	var tip = ensurePortTip();
	state.portTipDev = dev;
	tip.innerHTML = portTooltipHtml(dev, state.d);
	tip.hidden = false;
	positionPortTip(anchor);
}

function hidePortTip() {
	state.portTipDev = null;
	state.portTipPinned = null;
	var tip = document.getElementById('ls-port-tip');
	if (tip) tip.hidden = true;
}

function refreshPortTip() {
	if (!state.portTipDev) return;
	var tip = document.getElementById('ls-port-tip');
	var anchor = document.querySelector('#ls-ports-body .ls-port[data-port="' + state.portTipDev + '"]');
	if (!tip || tip.hidden || !anchor) {
		if (!anchor) hidePortTip();
		return;
	}
	tip.innerHTML = portTooltipHtml(state.portTipDev, state.d);
	positionPortTip(anchor);
}

function shortLinkSpeed(speed) {
	var m = String(speed || '').match(/^([0-9.]+)\s*(Gbps|Mbps)/);
	if (!m) return '';
	var n = Number(m[1]);
	if (m[2] === 'Gbps') return m[1] + 'G';
	if (n >= 1000) return (n / 1000) + 'G';
	return n + 'M';
}

function portSubLabel(dev, d, up) {
	if (/^usb/i.test(dev))
		return up ? '已连接' : '未连接';
	if (/^pon/i.test(dev)) {
		var mode = d.pon && d.pon.mode ? String(d.pon.mode) : '';
		if (/xgs|10g/i.test(mode)) return '10G';
		if (/gpon/i.test(mode)) return '2.5G';
		if (/epon/i.test(mode)) return '1G';
		return mode || 'PON';
	}
	if (!up) return '未连接';
	var di = d.devices && d.devices[dev];
	var link = parseLinkSpeed(di && di.speed);
	var sh = link ? shortLinkSpeed(link.speed) : '';
	return sh || '已连接';
}

function portFillPct(dev, d, up) {
	if (/^pon/i.test(dev)) return 100;
	if (/^usb/i.test(dev)) {
		if (!up) return 0;
		var u = usbPortFor(dev, d);
		var pd = usbPrimaryDevice(u);
		var spd = Number(pd && pd.speed) || 0;
		var max = Number(u && u.maxSpeed) || 10000;
		if (!spd) return 58;
		return Math.max(15, Math.min(100, spd / max * 82));
	}
	if (!up) return 0;
	var di = d.devices && d.devices[dev];
	var link = parseLinkSpeed(di && di.speed);
	if (!link) return 58;
	var m = String(link.speed).match(/^([0-9.]+)\s*(Gbps|Mbps)/);
	if (!m) return 58;
	var mbps = Number(m[1]) * (m[2] === 'Gbps' ? 1000 : 1);
	return Math.max(15, Math.min(100, mbps / 2500 * 82));
}

/* ---------- uplink detection ---------- */

/* Map physical port names to the logical interfaces carrying the default route.
   Mirrors Vantage's port card behaviour: PPPoE is resolved to its parent
   physical device, VLANs to their base device, and bridge members are narrowed
   to the active carrier port (using the gateway MAC's bridge port when possible). */
function portUplinkMap(d) {
	var map = {};
	if (!d) return map;
	var devs = d.devices || {};
	var ifs = d.ifaces || [];
	var byName = {};
	ifs.forEach(function (i) { if (i && i.interface) byName[i.interface] = i; });

	function addPort(port, iface) {
		port = String(port || '');
		if (!port) return;
		var name = iface && iface.interface ? String(iface.interface) : '';
		if (!map[port]) map[port] = [];
		if (name && map[port].indexOf(name) < 0) map[port].push(name);
	}

	function gatewayMac(ip) {
		if (!ip) return '';
		var wanted = String(ip);
		var found = '';
		var lists = [].concat(d.arpClients || [], d.leases || [], d.clients || []);
		for (var i = 0; i < lists.length && !found; i++) {
			var x = lists[i];
			if (!x || !x.macaddr) continue;
			var ips = [];
			if (x.ipaddr) ips.push(String(x.ipaddr));
			[].concat(x.ipaddrs || [], x.ipv4 || []).forEach(function (v) {
				if (v) ips.push(String(v));
			});
			if (ips.indexOf(wanted) >= 0) found = normMac(x.macaddr);
		}
		return found;
	}

	function bridgePorts(brDev, iface) {
		var members = (brDev && Array.isArray(brDev['bridge-members']) ? brDev['bridge-members'] : []).filter(function (m) {
			var md = devs[m];
			if (md && (md.devtype === 'wlan' || md.type === 'wlan' || md.wireless === true)) return false;
			return !/^(wlan|phy)/i.test(m);
		});
		if (!members.length) return [];
		/* Prefer the bridge port learned for the default gateway MAC. */
		var gw = ifaceGateway(iface);
		if (gw) {
			var mac = gatewayMac(gw);
			if (mac) {
				var port = '';
				var netPorts = (d.netMap && d.netMap.ports) || {};
				var legacyPorts = d.clientPorts || {};
				Object.keys(netPorts).forEach(function (k) {
					if (!port && normMac(k) === mac) port = String(netPorts[k] || '');
				});
				Object.keys(legacyPorts).forEach(function (k) {
					if (!port && normMac(k) === mac) port = String(legacyPorts[k] || '');
				});
				port = port.split('.')[0];
				if (port && members.indexOf(port) >= 0) return [port];
			}
		}
		var active = members.filter(function (m) {
			var md = devs[m];
			return !!(md && md.carrier === true && md.up !== false && md.disabled !== true);
		});
		if (!active.length) {
			active = members.filter(function (m) {
				var md = devs[m];
				return !!(md && md.up === true && md.carrier !== false && md.disabled !== true);
			});
		}
		if (active.length === 1) return active;
		if (members.length === 1) return members;
		/* With several live members and no gateway hint, do not guess. */
		return [];
	}

	function markDev(name, iface, seen) {
		if (!name) return;
		name = String(name).replace(/^\/?sys\/devices\//, '');
		var base = name.replace(/\.\d{1,4}$/, '');
		seen = seen || {};
		if (seen[base]) return;
		seen[base] = 1;
		var di = devs[name] || devs[base];
		if (di && (di.type === 'bridge' || di.devtype === 'bridge') && Array.isArray(di['bridge-members'])) {
			bridgePorts(di, iface).forEach(function (p) { addPort(p, iface); });
			return;
		}
		var baseDi = devs[base];
		if (baseDi && (baseDi.type === 'bridge' || baseDi.devtype === 'bridge') && Array.isArray(baseDi['bridge-members'])) {
			bridgePorts(baseDi, iface).forEach(function (p) { addPort(p, iface); });
			return;
		}
		if (di && di.conduit && di.conduit !== name && di.conduit !== base) {
			markDev(di.conduit, iface, seen);
			return;
		}
		addPort(base, iface);
	}

	function markIface(i) {
		if (!i) return;
		var proto = String(i.proto || '').toLowerCase();
		var l3 = String(i.l3_device || '');
		/* PPPoE's l3_device is pppoe-wan; its device is the real physical port. */
		if (/ppp/i.test(proto) || /^ppp/i.test(l3)) {
			if (i.device) markDev(i.device, i);
			return;
		}
		var cands = [];
		if (i.device) cands.push(i.device);
		if (i.l3_device && i.l3_device !== i.device) cands.push(i.l3_device);
		if (i.ifname) cands.push(i.ifname);
		cands.forEach(function (n) { markDev(n, i); });
	}

	pathUplinks(d).forEach(function (u) {
		if (!u || !u.iface) return;
		var i = byName[u.iface] || (d.main && d.main.interface === u.iface ? d.main : null);
		if (!i || i.up === false) return;
		/* LAN-only gateways: only call it an uplink when the LAN really has a gateway. */
		if (!d.isWan && !(i.defaultroute || ifaceGateway(i))) return;
		markIface(i);
	});
	return map;
}

function portList(d) {
	var skip = /^(lo|ifb\d*|teql\d*|gre\d*|gretap\d*|sit\d*|ip6tnl\d*|tun\d*|tap\d*|wg\d*|docker\d*|veth.*|br-.*|bond.*|ppp\d*|pppoe.*|rmnet.*)$/i;
	var all = {};
	Object.keys(d.devices || {}).forEach(function (n) { all[n] = 1; });
	Object.keys(d.net || {}).forEach(function (n) { all[n] = 1; });
	var names = Object.keys(all).filter(function (n) {
		return !skip.test(n) && n.indexOf('.') < 0;
	});
	var phys = names.filter(function (n) { return /^(eth|lan|wan|en|sw|port|usb|pon|gpon|epon|xgs|sfp|ge|xe|mii|ra\d|mt\d|hnat)/i.test(n); });
	if (phys.length) names = phys;
	var ponPort = pickPonPort(names);
	names = names.filter(function (n) {
		if (!isPonPort(n)) return true;
		return ponPort ? n === ponPort : !isAuxPonPort(n);
	});
	names.sort(function (a, b) {
		var ap = /^pon|^gpon|^epon|^xgs/i.test(a) ? 0 : 1, bp = /^pon|^gpon|^epon|^xgs/i.test(b) ? 0 : 1;
		if (ap !== bp) return ap - bp;
		return a.localeCompare(b, undefined, { numeric: true });
	});
	names = names.slice(0, 10);

	var have = {};
	names.forEach(function (n) { have[String(n).toLowerCase()] = 1; });
	var usbPorts = (d.usbPorts || []).filter(function (u) {
		return u && u.id && !have[String(u.id).toLowerCase()];
	});

	if (!names.length && !usbPorts.length)
		return '<div class="ls-empty">未发现网络端口</div>';

	var uplinks = portUplinkMap(d);
	var tiles = names.map(function (n) {
		var up = portIsUp(n, d);
		var label = portLabel(n);
		var sub = portSubLabel(n, d, up);
		var pct = portFillPct(n, d, up);
		var ico = portIcon(n);
		var ul = uplinks[n] || [];
		return '<div class="ls-port' + (up ? ' up' : '') + (ul.length ? ' uplink' : '') + '" data-port="' + esc(n) + '" tabindex="0" role="button" aria-label="' + esc(label) + (ul.length ? ' 上行链路' : '') + ' 接口信息">' +
			'<span class="ls-port-ico">' + ico + '</span>' +
			'<span class="ls-port-name">' + esc(label) + '</span>' +
			(ul.length ? '<span class="ls-port-uplink" title="上行链路：' + esc(ul.join(' / ')) + '">上行链路</span>' : '') +
			'<span class="ls-port-state">' + esc(sub) + '</span>' +
			'<span class="ls-port-bar"><i style="width:' + pct.toFixed(0) + '%"></i></span></div>';
	});

	usbPorts.forEach(function (u) {
		var id = u.id;
		var up = !!u.connected;
		var label = u.name || portLabel(id);
		var sub = up ? '已连接' : '未连接';
		var pct = portFillPct(id, d, up);
		tiles.push('<div class="ls-port' + (up ? ' up' : '') + '" data-port="' + esc(id) + '" tabindex="0" role="button" aria-label="' + esc(label) + ' 接口信息">' +
			'<span class="ls-port-ico">' + ICON.usb + '</span>' +
			'<span class="ls-port-name">' + esc(label) + '</span>' +
			'<span class="ls-port-state">' + esc(sub) + '</span>' +
			'<span class="ls-port-bar"><i style="width:' + pct.toFixed(0) + '%"></i></span></div>');
	});

	return '<div class="ls-ports">' + tiles.join('') + '</div>';
}

function setHtmlCached(el, html) {
	if (!el || el._lsHtml === html)
		return false;
	el.innerHTML = html;
	el._lsHtml = html;
	return true;
}

function seedHtmlCache(root, id, html) {
	var el = root.querySelector('#' + id);
	if (el) el._lsHtml = html;
}

/* ---------- network path ---------- */

function normMac(m) {
	return String(m || '').toUpperCase();
}

function ifaceGateway(i) {
	if (!i) return '';
	if (Array.isArray(i.route)) {
		var def = i.route.filter(function (r) { return r && r.target === '0.0.0.0' && r.mask === 0; })[0];
		if (def && def.nexthop) return def.nexthop;
	}
	return (i['ipv4-address'] && i['ipv4-address'][0] && i['ipv4-address'][0].gateway) || '';
}

function ifaceDefaultRoute(i) {
	if (!i) return false;
	if (i.defaultroute) return true;
	if (Array.isArray(i.route)) {
		for (var k = 0; k < i.route.length; k++) {
			var r = i.route[k];
			if (r && r.target === '0.0.0.0' && Number(r.mask) === 0 && r.nexthop) return true;
		}
	}
	return !!ifaceGateway(i);
}

/* Resolve the real default-route exit(s), preferring mwan3 when it is enabled
   and active; otherwise read the kernel main routing table, then fall back to
   the interface metadata. */
function parseDefaultDevs(txt) {
	if (txt == null) return null;
	var lines = String(txt).split(/\r?\n/), best = null, out = [];
	for (var i = 1; i < lines.length; i++) {
		var f = lines[i].trim().split(/\s+/);
		if (f.length < 8 || f[1] !== '00000000' || f[7] !== '00000000') continue;
		if (!(parseInt(f[3], 16) & 1)) continue;
		var metric = parseInt(f[6], 10);
		if (isNaN(metric)) metric = 0;
		if (best === null || metric < best) { best = metric; out = [f[0]]; }
		else if (metric === best && out.indexOf(f[0]) < 0) out.push(f[0]);
	}
	return out.join('|');
}

function parseMwan3Ifaces(res) {
	if (!res || res.code !== 0) return null;
	return String(res.stdout || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
}

function pathDefault(d, dev, iface, ifaceInfo) {
	if (d && d.mwan3Ifaces != null) return d.mwan3Ifaces.indexOf(iface) >= 0;
	if (d && d.defaultDev != null) return d.defaultDev.split('|').indexOf(dev) >= 0;
	return ifaceDefaultRoute(ifaceInfo);
}

function lanIface(d) {
	var list = (d && d.ifaces) || [];
	var lan = list.filter(function (i) { return i && i.interface === 'lan'; })[0];
	if (lan) return lan;
	if (d && !d.isWan && d.main) return d.main;
	return null;
}

function lanIpOf(d) {
	return firstAddr(lanIface(d), 'ipv4-address');
}

/* internet lines: the main one first, then other default-route / wanN lines */
function pathUplinks(d) {
	var out = [];
	if (!d || !d.main) return out;
	var m = d.main;
	out.push({
		main: true,
		iface: m.interface || '',
		proto: m.proto || '',
		dev: m.l3_device || m.device || '',
		ip: firstAddr(m, 'ipv4-address'),
		gw: ifaceGateway(m),
		defaultRoute: pathDefault(d, m.l3_device || m.device || '', m.interface || '', m),
		rx: d.rx,
		tx: d.tx
	});
	if (!d.isWan) return out;
	(d.ifaces || []).forEach(function (i) {
		if (!i || i === m || !i.up) return;
		if (i.interface === 'lan' || i.interface === 'loopback' || /^wan6/i.test(i.interface || '')) return;
		if (!(i.defaultroute || /^wan\d+$/i.test(i.interface || ''))) return;
		var proto = String(i.proto || '').toLowerCase();
		if (proto === 'dhcpv6') return;
		if (out.some(function (o) { return o.iface === i.interface; })) return;
		var dev = i.l3_device || i.device || '';
		if (out.some(function (o) { return o.dev && o.dev === dev; })) return;
		var ip = firstAddr(i, 'ipv4-address');
		if (!ip) return;
		var pr = (d.portRates && d.portRates[dev]) || null;
		out.push({
			main: false,
			iface: i.interface || '',
			proto: i.proto || '',
			dev: dev,
			ip: ip,
			gw: ifaceGateway(i),
			defaultRoute: pathDefault(d, dev, i.interface || '', i),
			rx: pr ? pr.rx : null,
			tx: pr ? pr.tx : null
		});
	});
	return out.slice(0, 3);
}

/* physical ports carrying an uplink line */
function pathUplinkPorts(d, up) {
	var out = [];
	if (!d || !up) return out;
	var map = portUplinkMap(d);
	Object.keys(map).forEach(function (port) {
		var names = map[port] || [];
		if (up.iface && names.indexOf(up.iface) >= 0) { out.push(port); return; }
		if (up.dev && port === String(up.dev).replace(/\.\d{1,4}$/, '')) out.push(port);
	});
	if (!out.length && up.dev && !/^(br-|ppp|pppoe|wg|tun|tap|lo)/i.test(up.dev)) out.push(up.dev);
	return out;
}

/* LAN/IPTV networks that are up (not internet lines) */
function pathNetworks(d) {
	var out = [], seen = {};
	if (!d) return out;
	(d.ifaces || []).forEach(function (i) {
		if (!i || !i.up || !i.interface || i.interface === 'loopback') return;
		if (i === d.main && d.isWan) return;
		if (/^wan/i.test(i.interface)) return;
		var proto = String(i.proto || '').toLowerCase();
		if (proto === 'pppoe' || proto === 'dhcpv6') return;
		if (i.defaultroute && i.interface !== 'lan') return;
		var dev = i.l3_device || i.device || '';
		var ipa = Array.isArray(i['ipv4-address']) && i['ipv4-address'][0] ? i['ipv4-address'][0] : null;
		var ip = ipa && ipa.address ? String(ipa.address) : '';
		if (!ip && !/^(static|none|dhcp)$/.test(proto)) return;
		var key = i.interface || dev;
		if (!key || seen[key]) return;
		seen[key] = 1;
		var label = /iptv/i.test(key) ? 'IPTV' : (key === 'lan' ? 'LAN' : String(key).toUpperCase());
		var members = [];
		var dv = dev && d.devices ? d.devices[dev] : null;
		if (dv && Array.isArray(dv['bridge-members'])) members = dv['bridge-members'].slice();
		out.push({
			iface: String(key), label: label, proto: proto, dev: dev, ip: ip,
			mask: ipa && ipa.mask != null ? String(ipa.mask) : '', members: members
		});
	});
	return out.slice(0, 4);
}

/* wired ports on the LAN bridge, counting currently online clients.
 * Sources: luci.vantage wired hosts, lusion-clients bridge FDB map,
 * ARP/DHCP merged client list, and DHCP leases as a last-resort fallback. */
function pathWiredInfo(d) {
	d = d || {};
	var wiredPort = {};
	function notePort(mac, port) {
		mac = normMac(mac);
		port = port ? String(port) : '';
		if (mac && port && !/^wlan/i.test(port) && !wiredPort[mac]) wiredPort[mac] = port;
	}
	(d.wiredHosts || []).forEach(function (h) {
		if (h) notePort(h.mac || h.macaddr, h.port);
	});
	var netPorts = (d.netMap && d.netMap.ports) || {};
	Object.keys(netPorts).forEach(function (mac) { notePort(mac, netPorts[mac]); });
	var oldPorts = d.clientPorts || {};
	Object.keys(oldPorts).forEach(function (mac) { notePort(mac, oldPorts[mac]); });

	var stations = {};
	Object.keys((d.netMap && d.netMap.stations) || {}).forEach(function (mac) {
		stations[normMac(mac)] = 1;
	});
	function isWifi(mac) {
		return !!(stations[mac] || /^wlan/i.test(netPorts[mac] || ''));
	}

	var hosts = {}, order = [];
	function addHost(mac, h) {
		mac = normMac(mac);
		if (!mac || isWifi(mac)) return;
		if (!hosts[mac]) {
			hosts[mac] = { name: '', ip: '', mac: mac, online: false };
			order.push(mac);
		}
		var x = hosts[mac];
		if (h.online) x.online = true;
		if (!x.name && h.name) x.name = h.name;
		if (!x.ip && h.ip) x.ip = h.ip;
	}

	/* Prefer the merged, ARP-aware client list so static-IP hosts are counted.
	 * If it is unavailable, fall back to DHCP leases + raw ARP entries. */
	var haveClients = Array.isArray(d.clients) && d.clients.length > 0;
	if (haveClients) {
		d.clients.forEach(function (c) {
			if (!c || !c.macaddr || !c.online) return;
			addHost(c.macaddr, {
				name: c.hostname || c.hintName || '',
				ip: pickClientIp(c),
				online: true
			});
		});
	} else {
		(d.leases || []).forEach(function (l) {
			if (!l) return;
			addHost(l.macaddr || l.mac, {
				name: l.hostname || '',
				ip: l.ipaddr || l.ip || '',
				online: true
			});
		});
		(d.arpClients || []).forEach(function (a) {
			if (!a) return;
			addHost(a.macaddr, { name: '', ip: a.ipaddr || '', online: true });
		});
	}
	(d.wiredHosts || []).forEach(function (h) {
		if (!h) return;
		addHost(h.mac || h.macaddr, {
			name: h.name || h.hostname || '',
			ip: h.ip || h.ipaddr || '',
			online: true
		});
	});

	var groups = {};
	function pushTo(port, h) {
		var g = groups[port] || (groups[port] = { leases: [], extra: [] });
		if (g.leases.some(function (x) { return x.mac === h.mac; })) return;
		g.leases.push({ name: h.name || '未知设备', ip: h.ip || '', mac: h.mac });
	}

	var lanMembers = {}, hasMembers = false;
	pathNetworks(d).forEach(function (n) {
		if (n.label === 'LAN' || n.dev === 'br-lan') {
			n.members.forEach(function (m) { lanMembers[m] = 1; hasMembers = true; });
		}
	});
	function activeLanPorts() {
		var list = Object.keys(lanMembers).filter(function (port) {
			return /^(lan|eth|usb)/i.test(port) && portIsUp(port, d);
		});
		if (!list.length) {
			Object.keys(d.devices || {}).forEach(function (port) {
				if (/^lan\d+$/i.test(port) && portIsUp(port, d) && list.indexOf(port) < 0)
					list.push(port);
			});
		}
		return list;
	}

	var unassigned = [];
	order.forEach(function (mac) {
		var h = hosts[mac];
		if (!h.online) return;
		var port = wiredPort[mac] || '';
		if (port && !/^(ppp|pppoe|pon|wg|tun|tap|br-|eth\.)/i.test(port))
			pushTo(port, h);
		else if (!port)
			unassigned.push(h);
	});
	/* Some builds (e.g. Airoha PonWrt) expose no per-port FDB map. When the LAN
	 * bridge has a single active physical port, attribute its online hosts there. */
	if (unassigned.length) {
		var cands = activeLanPorts();
		if (cands.length === 1) {
			unassigned.forEach(function (h) { pushTo(cands[0], h); });
			unassigned = [];
		}
	}

	var out = [];
	Object.keys(groups).forEach(function (port) {
		if (hasMembers && !lanMembers[port] && !/^lan\d+$/i.test(port)) return;
		if (/^(ppp|pppoe|pon|wg|tun|tap|br-|eth\.)/i.test(port)) return;
		var g = groups[port];
		var list = g.leases.slice();
		list.sort(function (a, b) { return a.mac.localeCompare(b.mac); });
		if (!list.length) return;
		out.push({ port: port, leases: g.leases, list: list, total: list.length });
	});
	out.sort(function (a, b) { return a.port.localeCompare(b.port, undefined, { numeric: true }); });
	if (out.length > 8) out = out.slice(0, 8);
	if (!out.length && hasMembers) {
		Object.keys(lanMembers).sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true }); }).forEach(function (port) {
			if (out.length >= 8 || !/^(lan|eth|usb)/i.test(port) || !portIsUp(port, d)) return;
			out.push({ port: port, leases: [], list: [], total: 0 });
		});
	}
	if (unassigned.length) {
		unassigned.sort(function (a, b) { return a.mac.localeCompare(b.mac); });
		out.unmapped = unassigned;
	}
	return out;
}

function pathPortRate(d, p) {
	var pr = d && d.portRates && p ? d.portRates[p.port] : null;
	if (pr && pr.rx != null) return pr;
	var rx = 0, tx = 0, have = false;
	((p && p.leases) || []).forEach(function (l) {
		var t = trafficForMac(l.mac, d);
		if (t) {
			have = true;
			rx += Number(t.download_bytes_per_sec) || 0;
			tx += Number(t.upload_bytes_per_sec) || 0;
		}
	});
	return have ? { rx: rx, tx: tx } : null;
}

function pathWiredRates(d, ports) {
	var rx = 0, tx = 0, have = false;
	(ports || []).forEach(function (p) {
		var r = pathPortRate(d, p);
		if (r && r.rx != null) { have = true; rx += r.rx || 0; tx += r.tx || 0; }
	});
	return have ? { rx: rx, tx: tx } : null;
}

function pathRatesMap(d) {
	var vals = {};
	function put(rxKey, txKey, r) {
		var rx = fmtRate(r ? r.rx : null, 'path:' + rxKey), tx = fmtRate(r ? r.tx : null, 'path:' + txKey);
		vals[rxKey] = '↓ ' + rx.v + (rx.u ? ' ' + rx.u : '');
		vals[txKey] = '↑ ' + tx.v + (tx.u ? ' ' + tx.u : '');
	}
	var ups = pathUplinks(d);
	put('link-rx', 'link-tx', { rx: d.rx, tx: d.tx });
	ups.slice(1).forEach(function (u, i) { put('extra-rx-' + i, 'extra-tx-' + i, { rx: u.rx, tx: u.tx }); });
	pathNetworks(d).forEach(function (n, i) { put('net-rx-' + i, 'net-tx-' + i, (d.portRates && d.portRates[n.dev]) || null); });
	var ports = pathWiredInfo(d);
	ports.forEach(function (p) { put('port-rx-' + p.port, 'port-tx-' + p.port, pathPortRate(d, p)); });
	put('wired-rx', 'wired-tx', pathWiredRates(d, ports));
	vals['uptime'] = '运行 ' + fmtUptime(d.info && d.info.uptime);
	return vals;
}

function pathNodeHtml(o) {
	var tags = (o.tags || []).slice();
	if (o.tag) tags.unshift(o.tag);
	var kick = (o.kicker || tags.length)
		? '<span class="ls-path-tags">' +
			(o.kicker ? '<span class="ls-path-kicker">' + esc(o.kicker) + '</span>' : '') +
			tags.map(function (t) { return '<span class="ls-path-tag">' + esc(t) + '</span>'; }).join('') +
		'</span>'
		: '';
	return '<div class="ls-path-node' + (o.cls ? ' ' + o.cls : '') + '">' +
		(o.icon ? '<span class="ls-path-ico">' + o.icon + '</span>' : '') +
		'<div class="ls-path-info">' +
			kick +
			'<strong class="ls-path-title">' + esc(o.title) + '</strong>' +
			(o.sub ? '<span class="ls-path-sub" title="' + esc(o.sub) + '">' + esc(o.sub) + '</span>' : '') +
			(o.meta ? '<span class="ls-path-meta">' + o.meta + '</span>' : '') +
		'</div></div>';
}

function pathWiredBranchHtml(ports, d, uplinkMap) {
	var totalHosts = (ports.unmapped && ports.unmapped.length) || 0;
	ports.forEach(function (p) { totalHosts += p.total || 0; });
	var head = pathNodeHtml({
		cls: 'ls-path-branch-head', icon: ICON.ports, kicker: '有线',
		title: '有线端口', sub: ports.length + ' 个端口 · ' + totalHosts + ' 台设备',
		meta: '<span class="ls-path-rates small"><span class="ls-path-rate down" data-pv="wired-rx">↓ --</span><span class="ls-path-rate up" data-pv="wired-tx">↑ --</span></span>'
	});
	var kids = ports.map(function (p) {
		var di = d.devices && d.devices[p.port];
		var link = di ? parseLinkSpeed(di.speed) : null;
		var speed = link ? shortLinkSpeed(link.speed) : '';
		var ul = (uplinkMap && (uplinkMap[p.port] || uplinkMap[String(p.port).toLowerCase()])) || [];
		var subParts = [speed, (p.total || 0) + ' 台'];
		var tip = portLabel(p.port) + ' · ' + p.total + ' 台' +
			(p.list.length ? '\n' + p.list.slice(0, 12).map(function (h) { return h.name + (h.ip ? ' · ' + h.ip : ''); }).join('\n') : '');
		var dots = p.list.slice(0, 8).map(function (h) {
			return '<span class="ls-path-dot" title="' + esc(h.name + (h.ip ? ' · ' + h.ip : '')) + '"></span>';
		}).join('');
		return '<div class="ls-path-child ls-path-port" title="' + esc(tip) + '">' +
			'<span class="ls-path-ico sm">' + portIcon(p.port) + '</span>' +
			'<div class="ls-path-info">' +
				'<div class="ls-path-row"><strong class="ls-path-title">' + esc(portLabel(p.port)) + '</strong>' +
				(ul.length ? '<span class="ls-path-tag uplink" title="上行链路：' + esc(ul.join(' / ')) + '">上行链路</span>' : '') +
				'<span class="ls-path-sub">' + esc(subParts.filter(Boolean).join(' · ')) + '</span></div>' +
				'<div class="ls-path-rates small"><span class="ls-path-rate down" data-pv="port-rx-' + esc(p.port) + '">↓ --</span><span class="ls-path-rate up" data-pv="port-tx-' + esc(p.port) + '">↑ --</span></div>' +
				(dots ? '<span class="ls-path-dots">' + dots + '</span>' : '') +
			'</div></div>';
	}).join('');
	return '<div class="ls-path-branch">' + head + '<div class="ls-path-children">' + kids + '</div></div>';
}

function pathHtml(d) {
	var ups = pathUplinks(d);
	var m = ups[0] || {};
	var gw = ifaceGateway(d.main) || '';
	var lanIp = lanIpOf(d);
	var board = d.board || {};
	var title = board.hostname || board.model || 'OpenWrt';
	var proto = m.proto ? String(m.proto).toUpperCase() : (m.iface ? String(m.iface).toUpperCase() : 'WAN');
	var gwTitle, gwKicker, gwSub;
	var dns0 = d.main && Array.isArray(d.main['dns-server']) && d.main['dns-server'][0] ? String(d.main['dns-server'][0]) : '';
	if (d.isWan) {
		gwKicker = '互联网 · ' + proto;
		gwTitle = m.ip || gw || '--';
		gwSub = '网关 ' + (gw || '--') + (dns0 ? ' · DNS ' + dns0 : '');
	} else {
		gwKicker = '上游网关';
		gwTitle = gw || '--';
		gwSub = (m.iface || 'LAN') + ' 上行' + (m.ip ? ' · ' + m.ip : '');
	}
	var extraHtml = '';
	if (ups.length > 1) {
		extraHtml = '<div class="ls-path-extra">' + ups.slice(1).map(function (u, i) {
			return '<div class="ls-path-node ls-path-extra-line">' +
				'<span class="ls-path-ico">' + ICON.globe + '</span>' +
				'<div class="ls-path-info">' +
					'<div class="ls-path-tags"><span class="ls-path-kicker">其他线路 · ' + esc(String(u.iface || 'WAN').toUpperCase()) + '</span>' +
					(u.defaultRoute ? '<span class="ls-path-tag">默认路由</span>' : '') + '</div>' +
					'<strong class="ls-path-title">' + esc(u.ip || '--') + '</strong>' +
					'<div class="ls-path-rates"><span class="ls-path-rate down" data-pv="extra-rx-' + i + '">↓ --</span><span class="ls-path-rate up" data-pv="extra-tx-' + i + '">↑ --</span></div>' +
				'</div></div>';
		}).join('') + '</div>';
	}
	var gwCol = '<div class="ls-path-gws">' +
		pathNodeHtml({ cls: 'ls-path-gw', icon: ICON.globe, kicker: gwKicker, tag: m.defaultRoute ? '默认路由' : '', title: gwTitle, sub: gwSub }) +
		extraHtml + '</div>';
	var uplinkPorts = pathUplinkPorts(d, m);
	var linkPortLabels = uplinkPorts.map(portLabel);
	var linkDev = linkPortLabels.length ? linkPortLabels.join(' / ') : (m.dev || m.iface || '--');
	var ldev = (d.main && d.main.device) || m.dev;
	var ls = d.devices && d.devices[ldev] ? parseLinkSpeed(d.devices[ldev].speed) : null;
	var linkMeta = [linkDev, proto, ls ? shortLinkSpeed(ls.speed) : ''].filter(Boolean).join(' · ');
	var linkBadge = linkPortLabels.length
		? '<span class="ls-path-tag uplink" title="上行链路：' + esc(linkDev) + '（' + esc(m.dev || m.iface || '') + '）">上行链路</span>'
		: '';
	var linkHtml = '<div class="ls-path-link">' +
		'<div class="ls-path-rates"><span class="ls-path-rate down" data-pv="link-rx">↓ --</span><span class="ls-path-rate up" data-pv="link-tx">↑ --</span></div>' +
		'<div class="ls-path-wire"><i></i></div>' +
		'<div class="ls-path-link-meta" title="' + esc((linkPortLabels.length ? '上行链路 · ' : '') + linkMeta) + '">' + linkBadge + '<span class="ls-path-link-text">' + esc(linkMeta) + '</span></div>' +
		'</div>';
	var routerNode = pathNodeHtml({
		cls: 'ls-path-router', icon: ICON.router, kicker: '本机', title: title,
		sub: (lanIp || window.location.hostname || '--'),
		meta: '<span data-pv="uptime">运行 --</span>'
	});
	var branches = '';
	var hasWifi = !!(d.wifi && d.wifi.length);
	var ports = pathWiredInfo(d);
	var uplinksByPort = portUplinkMap(d);
	if (hasWifi) {
		d.wifi.forEach(function (w) {
			var nodes = (Array.isArray(w.nodes) && w.nodes.length) ? w.nodes : [{ ssid: w.ssid || '隐藏网络', stations: w.stations || 0 }];
			var head = pathNodeHtml({
				cls: 'ls-path-branch-head', icon: ICON.wifi, kicker: w.band || 'WiFi',
				title: w.up === false ? '无线已禁用' : ('信道 ' + (w.channel || '--') + (w.htmode ? ' · ' + w.htmode : '')),
				sub: w.band || 'WiFi'
			});
			var kids = nodes.map(function (n) {
				return '<div class="ls-path-child">' +
					'<div class="ls-path-info"><strong class="ls-path-title">' + esc(n.ssid || '隐藏网络') + '</strong>' +
					'<span class="ls-path-sub">' + (Number(n.stations) > 0 ? esc(String(n.stations)) + ' 台' : '无客户端') + '</span></div>' +
					'<span class="ls-path-kind">' + ICON.wifi + '</span></div>';
			}).join('');
			branches += '<div class="ls-path-branch">' + head + '<div class="ls-path-children">' + kids + '</div></div>';
		});
		if (ports.length) branches += pathWiredBranchHtml(ports, d, uplinksByPort);
	} else {
		var nets = pathNetworks(d);
		var lanTotal = (ports.unmapped && ports.unmapped.length) || 0;
		ports.forEach(function (p) { lanTotal += p.total || 0; });
		nets.forEach(function (n, i) {
			var sub = (n.dev || '--') + (n.ip ? ' · ' + n.ip + (n.mask ? '/' + n.mask : '') : '');
			var titleTxt = n.label;
			var meta = '';
			if (n.label === 'LAN') {
				titleTxt += ' · ' + lanTotal + ' 台';
				meta = '<span class="ls-path-rates small"><span class="ls-path-rate down" data-pv="net-rx-' + i + '">↓ --</span><span class="ls-path-rate up" data-pv="net-tx-' + i + '">↑ --</span></span>';
			}
			branches += '<div class="ls-path-branch ls-path-solo">' + pathNodeHtml({
				cls: 'ls-path-branch-head', icon: n.label === 'IPTV' ? ICON.ports : ICON.lan,
				kicker: n.label === 'IPTV' ? '二层桥接' : (n.proto || '接口').toUpperCase(), title: titleTxt, sub: sub, meta: meta
			}) + '</div>';
		});
		if (ports.length) branches += pathWiredBranchHtml(ports, d, uplinksByPort);
	}
	if (!branches) branches = '<div class="ls-path-empty">未发现可展示的网络接口</div>';
	return '<div class="ls-path">' + gwCol + linkHtml + routerNode + '<div class="ls-path-branches">' + branches + '</div></div>';
}

function pathKey(d) {
	var parts = [];
	var ups = pathUplinks(d);
	var board = d.board || {};
	parts.push(d.isWan ? 'w' : 'l', board.hostname || '', board.model || '', lanIpOf(d), wanGateway(d),
		'def:' + (d.defaultDev == null ? '-' : d.defaultDev),
		'mw:' + (d.mwan3Ifaces == null ? '-' : d.mwan3Ifaces.join('|')));
	ups.forEach(function (u) { parts.push('u:' + [u.iface, u.proto, u.ip, u.gw, u.dev].join('|')); });
	parts.push('dns:' + ((d.main && Array.isArray(d.main['dns-server']) && d.main['dns-server'][0]) || ''));
	if (d.wifi && d.wifi.length) {
		d.wifi.forEach(function (w) {
			var nodes = (Array.isArray(w.nodes) && w.nodes.length) ? w.nodes : [{ ssid: w.ssid, stations: w.stations }];
			parts.push('r:' + [w.id, w.band, w.channel, w.htmode, w.up ? 1 : 0, w.ssid].join('|'));
			nodes.forEach(function (n) { parts.push('s:' + n.ssid + '|' + n.stations + '|' + (n.ifname || '')); });
		});
	} else {
		pathNetworks(d).forEach(function (n) {
			parts.push('n:' + [n.iface, n.label, n.proto, n.dev, n.ip, n.mask, (n.members || []).join(',')].join('|'));
		});
	}
	var ports = pathWiredInfo(d);
	ports.forEach(function (p) {
		var di = d.devices && d.devices[p.port];
		parts.push('p:' + [p.port, portIsUp(p.port, d) ? 1 : 0, (di && di.speed) || '',
			p.list.map(function (h) { return h.mac + ':' + h.name + ':' + h.ip; }).join(',')].join('|'));
	});
	if (ports.unmapped && ports.unmapped.length) {
		parts.push('wu:' + ports.unmapped.map(function (h) { return h.mac + ':' + h.name + ':' + h.ip; }).join(','));
	}
	if (ports.length || (ports.unmapped && ports.unmapped.length)) parts.push('wired');
	var upmap = portUplinkMap(d);
	parts.push('upl:' + Object.keys(upmap).sort().map(function (k) { return k + '=' + upmap[k].join(','); }).join(';'));
	return parts.join('\n');
}

function paintPathValues(root, d) {
	if (!root) return;
	var vals = pathRatesMap(d);
	root.querySelectorAll('[data-pv]').forEach(function (el) {
		var k = el.getAttribute('data-pv');
		if (!(k in vals)) return;
		if (el._lsVal !== vals[k]) {
			el.textContent = vals[k];
			el._lsVal = vals[k];
		}
	});
}

function updatePath(root, d) {
	var el = root && root.querySelector ? root.querySelector('#ls-path-body') : root;
	if (!el) return;
	var key = pathKey(d);
	if (el._pathKey !== key) {
		el.innerHTML = pathHtml(d);
		el._pathKey = key;
	}
	paintPathValues(el, d);
}

/* ---------- refresh strategy + top-right refresh menu ---------- */

function effectiveRefreshMs() {
	var interval = state.refreshSettings && state.refreshSettings.interval;
	var base = interval === '5' ? 5000 : (interval === '10' ? 10000 : 3000);
	if (state.refreshSettings && state.refreshSettings.perf && state.refreshHighCpuStreak >= 2)
		return 10000;
	return base;
}

function setupRefreshControl(root, refreshFn) {
	var oldMenu = document.getElementById('ls-refresh-menu');
	if (oldMenu) oldMenu.remove();
	var oldScrim = document.getElementById('ls-refresh-scrim');
	if (oldScrim) oldScrim.remove();

	state.refreshMenuOpen = false;

	var scrim = document.createElement('div');
	scrim.id = 'ls-refresh-scrim';
	scrim.className = 'ls-refresh-scrim';
	scrim.hidden = true;
	var menu = document.createElement('div');
	menu.id = 'ls-refresh-menu';
	menu.className = 'ls-refresh-menu';
	menu.hidden = true;
	menu.setAttribute('role', 'dialog');
	menu.setAttribute('aria-label', '刷新设置');
	document.body.appendChild(scrim);
	document.body.appendChild(menu);

	function currentIndicator() {
		return document.querySelector('#indicators [data-indicator="poll-status"]');
	}

	function updateIndicator() {
		var ind = currentIndicator();
		if (!ind) return;
		var s = state.refreshSettings;
		var mode = 'auto';
		if (!s.auto) mode = 'paused';
		else if (state.refreshMenuOpen) mode = 'open';
		else if (state.refreshBusy) mode = 'busy';
		ind.setAttribute('data-ls-refresh', mode);
		ind.setAttribute('data-ls-perf', (s.perf && state.refreshHighCpuStreak >= 2) ? '1' : '0');
		var label = !s.auto ? '刷新已暂停，点击打开刷新设置'
			: ('刷新设置 · 每 ' + Math.round(effectiveRefreshMs() / 1000) + ' 秒');
		ind.title = label;
		ind.setAttribute('aria-label', label);
	}

	function renderMenu() {
		if (!state.refreshMenuOpen) return;
		var s = state.refreshSettings;
		var eff = effectiveRefreshMs();
		var perfActive = s.perf && state.refreshHighCpuStreak >= 2;
		var cpu = state.d && state.d.cpu != null ? Math.round(state.d.cpu) : null;
		var status;
		if (!s.auto)
			status = '已暂停自动刷新 · 当前数据保持不变';
		else if (perfActive)
			status = '性能模式已生效' + (cpu != null ? '：CPU ' + cpu + '%' : '') + ' → 每 10 秒刷新';
		else if (s.perf)
			status = '性能模式已开启：CPU 持续高于 75% 时自动降到 10 秒';
		else
			status = '当前每 ' + Math.round(eff / 1000) + ' 秒刷新';

		var segs = [ [ '3', '3 秒' ], [ '5', '5 秒' ], [ '10', '10 秒' ], [ 'smart', '智能' ] ].map(function (it) {
			var active = s.interval === it[0];
			return '<button type="button" class="ls-rm-seg-btn' + (active ? ' active' : '') + '" data-rm-interval="' + it[0] + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + it[1] + (active && it[0] === 'smart' ? ' ✓' : '') + '</button>';
		}).join('');

		menu.innerHTML =
			'<div class="ls-rm-head"><b>刷新设置</b><span class="ls-rm-chip ' + (s.auto ? 'is-auto' : 'is-paused') + '">' + (s.auto ? '自动刷新中' : '已暂停') + '</span></div>' +
			'<div class="ls-rm-row">' +
				'<div><b>自动刷新</b><small>关闭后暂停前端轮询，页面数据保持不变</small></div>' +
				'<button type="button" class="ls-rm-toggle' + (s.auto ? ' is-on' : '') + '" role="switch" aria-checked="' + (s.auto ? 'true' : 'false') + '" data-rm-auto aria-label="自动刷新"><i></i></button>' +
			'</div>' +
			'<div class="ls-rm-divider"></div>' +
			'<div class="ls-rm-label">刷新间隔</div>' +
			'<div class="ls-rm-seg">' + segs + '</div>' +
			'<div class="ls-rm-row ls-rm-perf-row">' +
				'<div><b>性能模式</b><small>CPU 持续高于 75% 时自动降到 10 秒</small></div>' +
				'<button type="button" class="ls-rm-toggle' + (s.perf ? ' is-on' : '') + '" role="switch" aria-checked="' + (s.perf ? 'true' : 'false') + '" data-rm-perf aria-label="性能模式"><i></i></button>' +
			'</div>' +
			'<div class="ls-rm-status' + (perfActive ? ' is-perf' : '') + '">' + esc(status) + '</div>' +
			'<div class="ls-rm-foot"><span><b>保存后立即生效</b></span><span>点击外部或 Esc 关闭</span></div>';
	}

	function positionMenu(ind) {
		ind = ind || currentIndicator();
		var mobile = window.innerWidth <= 600;
		menu.classList.toggle('is-mobile', mobile);
		scrim.hidden = !mobile;
		if (mobile) {
			menu.style.top = '';
			menu.style.left = '';
			menu.style.right = '';
			menu.style.bottom = '';
			return;
		}
		var r = ind ? ind.getBoundingClientRect() : { right: window.innerWidth - 16, bottom: 70 };
		menu.style.top = Math.max(10, Math.round(r.bottom + 10)) + 'px';
		menu.style.right = Math.max(10, Math.round(window.innerWidth - r.right)) + 'px';
		menu.style.left = 'auto';
		menu.style.bottom = 'auto';
	}

	function openMenu(ind) {
		state.refreshMenuOpen = true;
		positionMenu(ind);
		renderMenu();
		menu.hidden = false;
		scrim.hidden = window.innerWidth > 600;
		requestAnimationFrame(function () { menu.classList.add('is-open'); });
		updateIndicator();
	}

	function closeMenu() {
		if (!state.refreshMenuOpen) return;
		state.refreshMenuOpen = false;
		menu.classList.remove('is-open');
		menu.hidden = true;
		scrim.hidden = true;
		updateIndicator();
	}

	function toggleMenu(ind) {
		if (state.refreshMenuOpen) closeMenu();
		else openMenu(ind);
	}

	function applySettingsChange(immediate) {
		saveRefreshSettings(state.refreshSettings);
		state.refreshNextAt = Date.now() + effectiveRefreshMs();
		renderMenu();
		updateIndicator();
		if (immediate && state.refreshSettings.auto && root.isConnected)
			refreshFn();
	}

	menu.addEventListener('click', function (ev) {
		ev.stopPropagation();
		var t = ev.target;
		var autoBtn = t.closest ? t.closest('[data-rm-auto]') : null;
		if (autoBtn) {
			ev.preventDefault();
			state.refreshSettings.auto = !state.refreshSettings.auto;
			applySettingsChange(state.refreshSettings.auto);
			return;
		}
		var perfBtn = t.closest ? t.closest('[data-rm-perf]') : null;
		if (perfBtn) {
			ev.preventDefault();
			state.refreshSettings.perf = !state.refreshSettings.perf;
			applySettingsChange(false);
			return;
		}
		var seg = t.closest ? t.closest('[data-rm-interval]') : null;
		if (seg) {
			ev.preventDefault();
			var val = seg.getAttribute('data-rm-interval');
			if (REFRESH_INTERVALS.indexOf(val) >= 0) {
				state.refreshSettings.interval = val;
				applySettingsChange(false);
			}
		}
	});
	scrim.addEventListener('click', function () { closeMenu(); });

	document.addEventListener('click', function (ev) {
		if (state.refreshControl !== api || !root.isConnected || !state.refreshMenuOpen) return;
		var t = ev.target;
		var path = ev.composedPath ? ev.composedPath() : [];
		if (menu.contains(t) || path.indexOf(menu) >= 0) return;
		var ind = t && t.closest ? t.closest('#indicators [data-indicator="poll-status"]') : null;
		if (ind) return;
		closeMenu();
	});
	document.addEventListener('click', function (ev) {
		if (state.refreshControl !== api || !root.isConnected) return;
		var t = ev.target;
		var ind = t && t.closest ? t.closest('#indicators [data-indicator="poll-status"]') : null;
		if (!ind) return;
		ev.preventDefault();
		ev.stopPropagation();
		ev.stopImmediatePropagation();
		toggleMenu(ind);
	}, true);
	document.addEventListener('keydown', function (ev) {
		if (state.refreshControl !== api || !root.isConnected) return;
		if (ev.key === 'Escape' && state.refreshMenuOpen) {
			ev.preventDefault();
			closeMenu();
		}
	}, true);
	window.addEventListener('resize', function () {
		if (state.refreshControl !== api || !root.isConnected || !state.refreshMenuOpen) return;
		positionMenu();
	});

	var api = {
		updateIndicator: updateIndicator,
		renderMenu: renderMenu,
		close: closeMenu,
		statusChanged: function () {
			if (state.refreshMenuOpen) renderMenu();
			updateIndicator();
		}
	};
	state.refreshControl = api;
	setTimeout(updateIndicator, 120);
	setTimeout(updateIndicator, 900);
	return api;
}

/* ---------- view ---------- */

return view.extend({
	load: function () {
		return Promise.all([
			uci.load('lusion').catch(function () {}),
			collect(true),
			loadDeviceNames()
		]).then(function (r) {
			var raw = null, rawWidths = null;
			try {
				raw = uci.get('lusion', 'main', 'home_order');
				rawWidths = uci.get('lusion', 'main', 'home_widths');
			} catch (e) {}
			state.homeOrder = normalizeHomeOrder(raw);
			state.homeWidthsRaw = parseHomeWidths(rawWidths);
			return r[1];
		});
	},

	render: function (d) {
		var accessHost = window.location.hostname || '192.168.1.1';
		var root = document.createElement('div');
		root.className = 'ls-dash';
		root.id = 'ls-dash';
		state.root = root;
		state.visibleCards = {};
		state.clientsVisible = null;
		state.lastChartAt = 0;

		var protoTxt = d.main && d.main.proto ? String(d.main.proto).toUpperCase() : '--';
		var wifi = d.wifi || [];
		var hasWifi = wifi.length > 0;
		var hasPon = !!d.pon;
		state.homeDefaultWidths = defaultHomeWidths(hasPon, hasWifi);
		state.homeWidths = normalizeHomeWidths(state.homeWidthsRaw, state.homeDefaultWidths);
		var homeWidths = state.homeWidths;
		var heroMarkup = heroHtml(d, accessHost);
		var trafficHtml = renderChart(trafficSamples(state.range), state.range);
		var resourcesHtml = resourcesBody(d);
		var clientsHtml = clientsBody(d);
		var clientsToolbar = clientsToolbarHtml(d);
		var wanHtml = wanInfoBody(d);
		var ponHtml = hasPon ? ponBody(d.pon, homeWidths.pon !== 12) : '';
		var wifiListHtml = hasWifi ? wifiListBody(wifi) : '';
		var portsHtml = portList(d);
		var pathHtmlStr = pathHtml(d);
		var cards = {
			path: '<section class="ls-card ' + homeWidthClass(homeWidths.path) + cardOpen('path') + '" data-card="path">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.pulse + '</span>网络路径</div>' +
					'<div class="ls-card-tools"><span class="ls-path-hint">网关 → 本机 → 下游设备</span>' + dragHandle() + homeWidthControl('path') + cardToggle('path') + '</div>' +
				'</div>' +
				'<div class="ls-card-body" id="ls-path-body">' + pathHtmlStr + '</div>' +
			'</section>',
			traffic: '<section class="ls-card ' + homeWidthClass(homeWidths.traffic) + cardOpen('traffic') + '" data-card="traffic">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.traffic + '</span>实时流量</div>' +
					'<div class="ls-card-tools">' +
						'<div class="ls-seg" role="tablist" aria-label="时间范围">' +
							'<button type="button" class="ls-seg-btn' + (state.range === '15m' ? ' active' : '') + '" data-range="15m">15分钟</button>' +
							'<button type="button" class="ls-seg-btn' + (state.range === 'today' ? ' active' : '') + '" data-range="today">今日</button>' +
							'<button type="button" class="ls-seg-btn' + (state.range === '7d' ? ' active' : '') + '" data-range="7d">7天</button>' +
						'</div>' + dragHandle() + homeWidthControl('traffic') + cardToggle('traffic') + '</div>' +
				'</div>' +
				'<div class="ls-card-body" id="ls-traffic-body">' + trafficHtml + '</div>' +
			'</section>',
			resources: '<section class="ls-card ' + homeWidthClass(homeWidths.resources) + cardOpen('resources') + '" data-card="resources">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.router + '</span>路由器状态</div>' +
					'<div class="ls-card-tools">' + dragHandle() + homeWidthControl('resources') + cardToggle('resources') + '</div>' +
				'</div>' +
				'<div class="ls-card-body" id="ls-resources-body">' + resourcesHtml + '</div>' +
			'</section>',
			clients: '<section class="ls-card ' + homeWidthClass(homeWidths.clients) + cardOpen('clients') + '" data-card="clients">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.clients + '</span>客户端</div>' +
					'<div class="ls-card-tools"><span class="ls-client-stat" title="在线客户端（ARP / Wi-Fi 关联） / 客户端总数"><span class="ls-client-stat-ico">' + ICON.refresh + '</span><span id="ls-client-count">' + esc(clientStatText(d)) + '</span></span>' + dragHandle() + homeWidthControl('clients') + cardToggle('clients') + '</div>' +
				'</div>' +
				clientsToolbar +
				'<div class="ls-card-body" id="ls-clients-body">' + clientsHtml + '</div>' +
			'</section>',
			waninfo: '<section class="ls-card ' + homeWidthClass(homeWidths.waninfo) + cardOpen('waninfo') + '" data-card="waninfo">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.globe + '</span>上网信息</div>' +
					'<div class="ls-card-tools"><span class="ls-pill ' + (d.up ? 'ok' : 'err') + '" id="ls-wan-proto"><i class="ls-dot"></i>' + esc(protoTxt) + '</span>' + dragHandle() + homeWidthControl('waninfo') + cardToggle('waninfo') + '</div>' +
				'</div>' +
				'<div class="ls-card-body" id="ls-wan-body">' + wanHtml + '</div>' +
			'</section>',
			pon: '<section class="ls-card ' + homeWidthClass(homeWidths.pon) + (hasPon ? '' : ' ls-hidden') + cardOpen('pon') + '" data-card="pon" id="ls-pon-card">' + ponHtml + '</section>',
			wifi: '<section class="ls-card ' + homeWidthClass(homeWidths.wifi) + (hasWifi ? '' : ' ls-hidden') + cardOpen('wifi') + '" data-card="wifi" id="ls-wifi-card">' + (hasWifi ? wifiBody(wifi) : '') + '</section>',
			ports: '<section class="ls-card ' + homeWidthClass(homeWidths.ports) + cardOpen('ports') + '" data-card="ports">' +
				'<div class="ls-card-head">' +
					'<div class="ls-card-title"><span class="ls-ico">' + ICON.ports + '</span>物理接口</div>' +
					'<div class="ls-card-tools">' + dragHandle() + homeWidthControl('ports') + cardToggle('ports') + '</div>' +
				'</div>' +
				'<div class="ls-card-body" id="ls-ports-body">' + portsHtml + '</div>' +
			'</section>'
		};
		var gridHtml = normalizeHomeOrder(state.homeOrder).map(function (id) {
			return cards[id] || '';
		}).join('');
		root.innerHTML =
			layoutBarHtml() +
			heroMarkup +
			'<div class="ls-kpis-wrap">' + kpiHtml(d) + fixedBadge() + '</div>' +
			'<div class="ls-grid ls-home-grid" id="ls-home-grid">' + gridHtml + '</div>' +
			'<div class="ls-layout-toast" id="ls-layout-toast" role="status" aria-live="polite"></div>';

		var heroEl = root.querySelector('.ls-hero');
		if (heroEl) heroEl._lsHtml = heroMarkup;
		seedHtmlCache(root, 'ls-traffic-body', trafficHtml);
		seedHtmlCache(root, 'ls-resources-body', resourcesHtml);
		seedHtmlCache(root, 'ls-clients-body', clientsHtml);
		var clientsSeedEl = root.querySelector('#ls-clients-body');
		if (clientsSeedEl) clientsSeedEl._lsStructKey = clientsStructureKey(d);
		seedHtmlCache(root, 'ls-wan-body', wanHtml);
		seedHtmlCache(root, 'ls-ports-body', portsHtml);
		var pathEl = root.querySelector('#ls-path-body');
		if (pathEl) {
			pathEl._pathKey = pathKey(d);
			paintPathValues(pathEl, d);
		}
		if (hasPon) seedHtmlCache(root, 'ls-pon-card', ponHtml);
		if (hasWifi) seedHtmlCache(root, 'ls-wifi-body', wifiListHtml);
		syncClientsRowFill();

		/* ---------- home layout editing ---------- */
		var layoutToastTimer = null;
		var layoutDrag = null;

		function layoutGrid() {
			return root.querySelector('#ls-home-grid');
		}

		function cardOrderFromDom() {
			var grid = layoutGrid();
			var ids = [];
			if (grid) {
				for (var i = 0; i < grid.children.length; i++) {
					var el = grid.children[i];
					if (el.classList && el.classList.contains('ls-card')) {
						var id = el.getAttribute('data-card');
						if (id) ids.push(id);
					}
				}
			}
			return normalizeHomeOrder(ids);
		}

		function syncClientsRowFill() {
			var grid = layoutGrid();
			if (!grid) return;
			var row = 0, used = 12;
			var clientsRow = null, wanRow = null;
			for (var i = 0; i < grid.children.length; i++) {
				var el = grid.children[i];
				if (!el.classList || !el.classList.contains('ls-card') || el.classList.contains('ls-hidden'))
					continue;
				var span = 12;
				for (var c = 0; c < el.classList.length; c++) {
					var m = /^ls-col-(\d+)$/.exec(el.classList[c]);
					if (m) {
						span = parseInt(m[1], 10);
						break;
					}
				}
				if (used + span > 12) {
					row++;
					used = 0;
				}
				var id = el.getAttribute('data-card');
				if (id === 'clients')
					clientsRow = row;
				else if (id === 'waninfo' && !el.classList.contains('collapsed'))
					wanRow = row;
				used += span;
			}
			grid.classList.toggle('ls-clients-row-waninfo', clientsRow !== null && clientsRow === wanRow);
		}

		function applyHomeOrderToDom(order) {
			var grid = layoutGrid();
			if (!grid) return;
			var byId = {};
			for (var i = 0; i < grid.children.length; i++) {
				var el = grid.children[i];
				var id = el.getAttribute && el.getAttribute('data-card');
				if (id) byId[id] = el;
			}
			var frag = document.createDocumentFragment();
			normalizeHomeOrder(order).forEach(function (id) {
				if (byId[id]) {
					frag.appendChild(byId[id]);
					delete byId[id];
				}
			});
			Object.keys(byId).forEach(function (id) {
				frag.appendChild(byId[id]);
			});
			grid.appendChild(frag);
			syncClientsRowFill();
		}

		function syncWidthControls(card, id) {
			var ctl = card && card.querySelector ? card.querySelector('.ls-width-ctl[data-width-card="' + id + '"]') : null;
			if (!ctl) return;
			var cur = homeWidthValue(id);
			var btns = ctl.querySelectorAll('[data-width-set]');
			for (var i = 0; i < btns.length; i++) {
				var active = Number(btns[i].getAttribute('data-width-set')) === cur;
				btns[i].classList.toggle('active', active);
				btns[i].setAttribute('aria-pressed', active ? 'true' : 'false');
			}
		}

		function applyHomeWidthsToDom(widths) {
			var grid = layoutGrid();
			if (!grid) return;
			state.homeWidths = normalizeHomeWidths(widths, state.homeDefaultWidths);
			var w = state.homeWidths;
			var cards = grid.querySelectorAll('.ls-card[data-card]');
			for (var i = 0; i < cards.length; i++) {
				var card = cards[i];
				var id = card.getAttribute('data-card');
				if (HOME_ORDER.indexOf(id) < 0) continue;
				card.classList.remove('ls-col-4', 'ls-col-8', 'ls-col-12');
				card.classList.add(homeWidthClass(w[id]));
				syncWidthControls(card, id);
			}
			var ponCard = grid.querySelector('#ls-pon-card');
			if (ponCard && state.d && state.d.pon) {
				var html = ponBody(state.d.pon, w.pon !== 12);
				if (ponCard._lsHtml !== html) {
					ponCard.innerHTML = html;
					ponCard._lsHtml = html;
				}
			}
			syncClientsRowFill();
		}

		function applyHomeLayoutToDom(order, widths) {
			applyHomeOrderToDom(order);
			applyHomeWidthsToDom(widths);
		}

		function showLayoutToast(msg, isError) {
			var el = root.querySelector('#ls-layout-toast');
			if (!el) return;
			el.textContent = msg;
			el.classList.toggle('is-error', !!isError);
			el.classList.add('is-show');
			if (layoutToastTimer) clearTimeout(layoutToastTimer);
			layoutToastTimer = setTimeout(function () {
				el.classList.remove('is-show');
			}, isError ? 3200 : 2000);
		}

		function cancelLayoutDrag() {
			if (layoutDrag)
				onLayoutDragEnd({ type: 'pointercancel' });
		}

		function syncTopbarLayoutButton() {
			var btn = document.getElementById('ls-topbar-layout-btn');
			if (!btn) return;
			var on = !!state.layoutEditing;
			btn.classList.toggle('is-active', on);
			btn.setAttribute('aria-pressed', on ? 'true' : 'false');
		}

		function initTopbarLayoutEntry() {
			var topbar = document.querySelector('.ls-topbar');
			var right = topbar && topbar.querySelector('.ls-topbar-right');
			if (!right) return;
			topbar.classList.add('ls-home-topbar');
			var menu = right.querySelector('#ls-menu-btn');
			if (menu) menu.classList.add('ls-menu-replaced');
			var prev = right.querySelector('#ls-topbar-layout-btn');
			if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
			var label = UI_EN ? 'Customize layout' : '自定义布局';
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.id = 'ls-topbar-layout-btn';
			btn.className = 'ls-layout-entry ls-topbar-layout-btn';
			btn.setAttribute('aria-pressed', state.layoutEditing ? 'true' : 'false');
			btn.setAttribute('aria-label', label);
			btn.setAttribute('title', label);
			btn.innerHTML = ICON.grip;
			if (menu && menu.parentNode === right)
				right.insertBefore(btn, menu.nextSibling);
			else
				right.insertBefore(btn, right.querySelector('#indicators') || null);
			btn.addEventListener('click', function (ev) {
				ev.preventDefault();
				ev.stopPropagation();
				setLayoutEditing(!state.layoutEditing);
			});
			syncTopbarLayoutButton();
		}

		function setLayoutEditing(on) {
			on = !!on;
			if (state.layoutEditing === on) return;
			if (!on) cancelLayoutDrag();
			state.layoutEditing = on;
			root.classList.toggle('layout-editing', on);
			var bar = root.querySelector('#ls-layout-bar');
			if (bar) {
				var tmp = document.createElement('div');
				tmp.innerHTML = layoutBarHtml();
				if (tmp.firstElementChild)
					bar.replaceWith(tmp.firstElementChild);
			}
			syncTopbarLayoutButton();
			if (!on && root.isConnected)
				refresh();
		}

		function saveHomeLayout(nextOrder, prevOrder, nextWidths, prevWidths) {
			var clean = normalizeHomeOrder(nextOrder);
			var prev = normalizeHomeOrder(prevOrder || state.homeOrder);
			var nextW = normalizeHomeWidths(nextWidths || state.homeWidths, state.homeDefaultWidths);
			var prevW = normalizeHomeWidths(prevWidths || state.homeWidths, state.homeDefaultWidths);
			if (state.layoutSaving) return Promise.resolve();
			state.layoutSaving = true;
			return callHomeLayoutSave(clean.join(','), homeWidthsToParam(nextW)).then(function (res) {
				if (!res || res.ok === false)
					throw new Error((res && res.error) || '保存失败');
				state.homeOrder = normalizeHomeOrder(res.order || clean);
				var savedW = res.widths ? normalizeHomeWidths(res.widths, state.homeDefaultWidths) : nextW;
				state.homeWidths = savedW;
				applyHomeLayoutToDom(state.homeOrder, savedW);
				showLayoutToast(UI_EN ? 'Layout saved' : '布局已保存');
			}).catch(function (err) {
				state.homeOrder = prev;
				state.homeWidths = prevW;
				applyHomeLayoutToDom(prev, prevW);
				showLayoutToast((UI_EN ? 'Save failed: ' : '保存失败：') + rpcErrorMessage(err), true);
			}).then(function () {
				state.layoutSaving = false;
			});
		}

		function setHomeCardWidth(id, width) {
			width = Number(width);
			if (state.layoutSaving || HOME_ORDER.indexOf(id) < 0 || HOME_WIDTH_VALUES.indexOf(width) < 0)
				return;
			var prevW = normalizeHomeWidths(state.homeWidths, state.homeDefaultWidths);
			if (prevW[id] === width)
				return;
			var nextW = normalizeHomeWidths(prevW, state.homeDefaultWidths);
			nextW[id] = width;
			applyHomeWidthsToDom(nextW);
			saveHomeLayout(state.homeOrder, state.homeOrder, nextW, prevW);
		}

		function resetHomeLayout() {
			if (state.layoutSaving) return;
			var msg = UI_EN ? 'Restore the default home layout?' : '确定恢复首页默认布局吗？';
			if (!window.confirm(msg)) return;
			var prevOrder = cardOrderFromDom();
			var prevW = normalizeHomeWidths(state.homeWidths, state.homeDefaultWidths);
			var nextW = normalizeHomeWidths(state.homeDefaultWidths, state.homeDefaultWidths);
			applyHomeLayoutToDom(HOME_ORDER, nextW);
			saveHomeLayout(HOME_ORDER, prevOrder, nextW, prevW);
		}

		function findLayoutDropTarget(grid, card, x, y) {
			var cr = card.getBoundingClientRect();
			if (x >= cr.left && x <= cr.right && y >= cr.top && y <= cr.bottom)
				return null;
			var el = document.elementFromPoint(x, y);
			var target = null;
			if (el) {
				if (card.contains(el))
					return null;
				if (el.closest) {
					var c = el.closest('.ls-card');
					if (c && c.parentElement === grid && c !== card && !c.classList.contains('ls-hidden'))
						target = c;
				}
			}
			if (!target) {
				var best = null, bestDist = Infinity;
				for (var i = 0; i < grid.children.length; i++) {
					var item = grid.children[i];
					if (item === card || !item.classList || !item.classList.contains('ls-card') || item.classList.contains('ls-hidden'))
						continue;
					var r = item.getBoundingClientRect();
					if (!r.width || !r.height) continue;
					var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
					var dist = (x - cx) * (x - cx) + (y - cy) * (y - cy);
					if (dist < bestDist) {
						bestDist = dist;
						best = item;
					}
				}
				if (!best) return null;
				target = best;
			}
			var rect = target.getBoundingClientRect();
			if (!rect.width || !rect.height) return null;
			var cx2 = rect.left + rect.width / 2, cy2 = rect.top + rect.height / 2;
			var dx = (x - cx2) / Math.max(1, rect.width);
			var dy = (y - cy2) / Math.max(1, rect.height);
			var after = Math.abs(dx) > Math.abs(dy) ? dx > 0 : dy > 0;
			return { target: target, after: after };
		}

		function onLayoutDragMove(ev) {
			var dg = layoutDrag;
			if (!dg || ev.pointerId !== dg.pointerId) return;
			if (ev.cancelable) ev.preventDefault();
			dg.lastX = ev.clientX;
			dg.lastY = ev.clientY;
			dg.ghost.style.transform = 'translate3d(' + (ev.clientX - dg.startX) + 'px,' + (ev.clientY - dg.startY) + 'px,0)';
			var info = findLayoutDropTarget(dg.grid, dg.card, ev.clientX, ev.clientY);
			if (!info) return;
			var target = info.target;
			if (info.after) {
				if (target.nextElementSibling !== dg.card) {
					if (target.nextElementSibling)
						dg.grid.insertBefore(dg.card, target.nextElementSibling);
					else
						dg.grid.appendChild(dg.card);
				}
			} else if (target.previousElementSibling !== dg.card) {
				dg.grid.insertBefore(dg.card, target);
			}
			syncClientsRowFill();
		}

		function onLayoutDragEnd(ev) {
			var dg = layoutDrag;
			if (!dg) return;
			if (ev && ev.pointerId != null && dg.pointerId != null && ev.pointerId !== dg.pointerId) return;
			layoutDrag = null;
			if (dg.raf) cancelAnimationFrame(dg.raf);
			window.removeEventListener('pointermove', onLayoutDragMove, true);
			window.removeEventListener('pointerup', onLayoutDragEnd, true);
			window.removeEventListener('pointercancel', onLayoutDragEnd, true);
			try { dg.handle.releasePointerCapture(dg.pointerId); } catch (e) {}
			if (dg.ghost && dg.ghost.parentNode)
				dg.ghost.parentNode.removeChild(dg.ghost);
			dg.card.classList.remove('ls-dragging');
			root.classList.remove('layout-dragging');
			if (!root.isConnected) return;
			if (ev && ev.type === 'pointercancel') {
				applyHomeOrderToDom(dg.snapshot);
				return;
			}
			var next = cardOrderFromDom();
			if (next.join(',') !== dg.snapshot.join(','))
				saveHomeLayout(next, dg.snapshot);
		}

		function startLayoutDrag(ev, handle) {
			if (!state.layoutEditing || state.layoutSaving || layoutDrag)
				return;
			if (ev.pointerType === 'mouse' && ev.button !== 0)
				return;
			var card = handle.closest ? handle.closest('.ls-card') : null;
			var grid = layoutGrid();
			if (!card || !grid || card.parentElement !== grid || card.classList.contains('ls-hidden'))
				return;
			ev.preventDefault();
			var rect = card.getBoundingClientRect();
			var ghost = card.cloneNode(true);
			ghost.removeAttribute('id');
			var ids = ghost.querySelectorAll('[id]');
			for (var i = 0; i < ids.length; i++)
				ids[i].removeAttribute('id');
			ghost.classList.remove('ls-dragging');
			ghost.classList.add('ls-drag-ghost');
			ghost.style.width = rect.width + 'px';
			ghost.style.left = rect.left + 'px';
			ghost.style.top = rect.top + 'px';
			document.body.appendChild(ghost);
			var startedOrder = cardOrderFromDom();
			card.classList.add('ls-dragging');
			root.classList.add('layout-dragging');
			try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
			layoutDrag = {
				card: card,
				ghost: ghost,
				grid: grid,
				handle: handle,
				pointerId: ev.pointerId,
				startX: ev.clientX,
				startY: ev.clientY,
				lastX: ev.clientX,
				lastY: ev.clientY,
				snapshot: startedOrder,
				raf: 0
			};
			var drag = layoutDrag;
			function tick() {
				if (layoutDrag !== drag) return;
				var y = drag.lastY, d = 0;
				if (y < 70)
					d = -Math.min(18, Math.max(6, (70 - y) / 3));
				else if (y > window.innerHeight - 70)
					d = Math.min(18, Math.max(6, (y - (window.innerHeight - 70)) / 3));
				if (d) window.scrollBy(0, d);
				drag.raf = requestAnimationFrame(tick);
			}
			drag.raf = requestAnimationFrame(tick);
			window.addEventListener('pointermove', onLayoutDragMove, true);
			window.addEventListener('pointerup', onLayoutDragEnd, true);
			window.addEventListener('pointercancel', onLayoutDragEnd, true);
		}

		root.addEventListener('click', function (ev) {
			var wb = ev.target && ev.target.closest ? ev.target.closest('[data-width-set]') : null;
			if (!wb || !state.layoutEditing) return;
			ev.preventDefault();
			ev.stopPropagation();
			var ctl = wb.closest('[data-width-card]');
			var id = ctl && ctl.getAttribute('data-width-card');
			if (id)
				setHomeCardWidth(id, parseInt(wb.getAttribute('data-width-set'), 10));
		});

		root.addEventListener('click', function (ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-layout-action]') : null;
			if (!btn) return;
			ev.preventDefault();
			ev.stopPropagation();
			var act = btn.getAttribute('data-layout-action');
			if (act === 'edit') setLayoutEditing(true);
			else if (act === 'done') setLayoutEditing(false);
			else if (act === 'reset') resetHomeLayout();
		});

		root.addEventListener('pointerdown', function (ev) {
			if (!state.layoutEditing) return;
			var h = ev.target && ev.target.closest ? ev.target.closest('.ls-drag-handle') : null;
			if (!h) return;
			startLayoutDrag(ev, h);
		});

		document.addEventListener('keydown', function (ev) {
			if (ev.key !== 'Escape' || !root.isConnected) return;
			if (layoutDrag) {
				onLayoutDragEnd({ type: 'pointercancel' });
				return;
			}
			if (state.layoutEditing)
				setLayoutEditing(false);
		});

		/* physical port hover / focus / tap info card */
		function portFromEvent(ev) {
			return (ev.target && ev.target.closest) ? ev.target.closest('.ls-port') : null;
		}
		root.addEventListener('mouseover', function (ev) {
			var p = portFromEvent(ev);
			if (!p) return;
			var dev = p.getAttribute('data-port');
			if (state.portTipPinned && state.portTipPinned !== dev) return;
			showPortTip(dev, p);
		});
		root.addEventListener('mouseout', function (ev) {
			var p = portFromEvent(ev);
			if (!p) return;
			if (ev.relatedTarget && p.contains(ev.relatedTarget)) return;
			if (state.portTipPinned) return;
			if (state.portTipDev === p.getAttribute('data-port')) hidePortTip();
		});
		root.addEventListener('focusin', function (ev) {
			var p = portFromEvent(ev);
			if (!p) return;
			var dev = p.getAttribute('data-port');
			if (state.portTipPinned && state.portTipPinned !== dev) return;
			showPortTip(dev, p);
		});
		root.addEventListener('focusout', function (ev) {
			var p = portFromEvent(ev);
			if (!p || state.portTipPinned) return;
			if (state.portTipDev === p.getAttribute('data-port')) hidePortTip();
		});
		root.addEventListener('click', function (ev) {
			var p = portFromEvent(ev);
			if (!p) return;
			var dev = p.getAttribute('data-port');
			if (state.portTipPinned === dev) {
				hidePortTip();
			} else {
				state.portTipPinned = dev;
				showPortTip(dev, p);
			}
		});
		document.addEventListener('click', function (ev) {
			if (!state.portTipPinned) return;
			if (ev.target && ev.target.closest && ev.target.closest('.ls-port')) return;
			hidePortTip();
		});
		window.addEventListener('resize', function () {
			if (state.portTipDev) {
				var a = document.querySelector('#ls-ports-body .ls-port[data-port="' + state.portTipDev + '"]');
				if (a) positionPortTip(a); else hidePortTip();
			}
		});
		window.addEventListener('scroll', function () {
			if (state.portTipDev) {
				var a = document.querySelector('#ls-ports-body .ls-port[data-port="' + state.portTipDev + '"]');
				if (a) positionPortTip(a); else hidePortTip();
			}
		}, true);

		function toggleNpuView() {
			state.npuFlowView = !state.npuFlowView;
			var body = root.querySelector('#ls-resources-body');
			if (body)
				setHtmlCached(body, resourcesBody(state.d || d));
		}

		function refreshClientsView() {
			var el = root.querySelector('#ls-clients-body');
			if (el && state.d) {
				var cst = el.scrollTop;
				updateClientsBody(el, state.d);
				if (cst) el.scrollTop = cst;
			}
			syncClientsToolbar(root, state.d || d);
		}

		function goClientsOnline() {
			state.clientsOnlineOnly = true;
			var card = root.querySelector('.ls-card[data-card="clients"]');
			if (card) {
				if (card.classList.contains('collapsed')) {
					card.classList.remove('collapsed');
					var tg = card.querySelector('[data-card-toggle]');
					if (tg) { tg.textContent = '−'; tg.setAttribute('title', '收起'); }
					state.collapsed = state.collapsed.filter(function (n) { return n !== 'clients'; });
					delete slowCache.traffic;
					try { localStorage.setItem(CARD_KEY, JSON.stringify(state.collapsed)); } catch (e) {}
					syncClientsRowFill();
				}
			}
			refreshClientsView();
			if (card) {
				if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
				try { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { card.scrollIntoView(); }
				setTimeout(function () {
					if (card.isConnected) {
						try { card.focus({ preventScroll: true }); } catch (e) {}
					}
				}, 320);
			}
		}

		/* collapse buttons + traffic range tabs */
		root.addEventListener('click', function (ev) {
			var kpiOnline = ev.target.closest ? ev.target.closest('[data-kpi-online]') : null;
			if (kpiOnline) {
				ev.preventDefault();
				goClientsOnline();
				return;
			}
			var cFilter = ev.target.closest ? ev.target.closest('[data-clients-filter]') : null;
			if (cFilter) {
				ev.preventDefault();
				state.clientsOnlineOnly = cFilter.getAttribute('data-clients-filter') === 'online';
				refreshClientsView();
				return;
			}
			var cClear = ev.target.closest ? ev.target.closest('[data-clients-clear]') : null;
			if (cClear) {
				ev.preventDefault();
				state.clientsQuery = '';
				var inp = root.querySelector('#ls-clients-search');
				if (inp) {
					inp.value = '';
					try { inp.focus(); } catch (e) {}
				}
				refreshClientsView();
				return;
			}
			var natBtn = ev.target.closest ? ev.target.closest('[data-nat-refresh]') : null;
			if (natBtn) {
				if (!natBtn.disabled) forceRefreshNat();
				return;
			}
			var npuTile = ev.target.closest ? ev.target.closest('[data-npu-toggle]') : null;
			if (npuTile) {
				toggleNpuView();
				return;
			}
			var crow = ev.target.closest ? ev.target.closest('.ls-crow[data-client-key]') : null;
			if (crow && !ev.target.closest('.ls-copy')) {
				openClientDetail(crow.getAttribute('data-client-key'));
				return;
			}
			var rbtn = ev.target.closest ? ev.target.closest('[data-range]') : null;
			if (rbtn) {
				var rg = rbtn.getAttribute('data-range');
				if (rg !== state.range) {
					state.range = rg;
					root.querySelectorAll('.ls-seg-btn').forEach(function (b) {
						b.classList.toggle('active', b.getAttribute('data-range') === rg);
					});
					var tb = root.querySelector('#ls-traffic-body');
					if (tb) {
						var th = renderChart(trafficSamples(state.range), state.range);
						tb.innerHTML = th;
						tb._lsHtml = th;
						state.lastChartAt = Date.now();
					}
				}
				return;
			}
			var btn = ev.target.closest ? ev.target.closest('[data-card-toggle]') : null;
			if (btn) {
				var name = btn.getAttribute('data-card-toggle');
				var card = btn.closest('.ls-card');
				var isClosed = card.classList.toggle('collapsed');
				btn.textContent = isClosed ? '+' : '−';
				btn.setAttribute('title', isClosed ? '展开' : '收起');
				state.collapsed = state.collapsed.filter(function (n) { return n !== name; });
				if (isClosed) state.collapsed.push(name);
				if (name === 'clients') {
					if (isClosed) state.clientsVisible = false;
					else delete slowCache.traffic;
				}
				syncClientsRowFill();
				if (!isClosed && state.d) update(state.d, true);
				try { localStorage.setItem(CARD_KEY, JSON.stringify(state.collapsed)); } catch (e) {}
				return;
			}
			var cp = ev.target.closest ? ev.target.closest('.ls-copy') : null;
			if (cp && cp.getAttribute('data-copy') && navigator.clipboard) {
				navigator.clipboard.writeText(cp.getAttribute('data-copy')).then(function () {
					var old = cp.textContent;
					cp.textContent = '已复制';
					setTimeout(function () { cp.textContent = old; }, 900);
				}).catch(function () {});
			}
		});

		root.addEventListener('input', function (ev) {
			if (!ev.target || ev.target.id !== 'ls-clients-search') return;
			state.clientsQuery = ev.target.value || '';
			refreshClientsView();
		});
		root.addEventListener('change', function (ev) {
			if (!ev.target || !ev.target.matches || !ev.target.matches('[data-clients-sort]')) return;
			state.clientsSort = ev.target.value || 'default';
			refreshClientsView();
		});

		root.addEventListener('keydown', function (ev) {
			if (ev.key !== 'Enter' && ev.key !== ' ') return;
			var kpiOnline = ev.target && ev.target.closest ? ev.target.closest('[data-kpi-online]') : null;
			if (kpiOnline && ev.target === kpiOnline) {
				ev.preventDefault();
				goClientsOnline();
				return;
			}
			var npuTile = ev.target && ev.target.closest ? ev.target.closest('[data-npu-toggle]') : null;
			if (npuTile && ev.target === npuTile) {
				ev.preventDefault();
				toggleNpuView();
				return;
			}
			var crow = ev.target && ev.target.closest ? ev.target.closest('.ls-crow[data-client-key]') : null;
			if (!crow || ev.target !== crow) return;
			ev.preventDefault();
			openClientDetail(crow.getAttribute('data-client-key'));
		});

		/* live updates */
		function cardCanRender(name) {
			if (state.collapsed.indexOf(name) >= 0) return false;
			if (state.visibleCards && state.visibleCards[name] === false) return false;
			return true;
		}
		function update(next, force) {
			var $ = function (id) { return root.querySelector('#' + id); };
			state.d = next;
			var prevEff = effectiveRefreshMs();
			var cpuNow = next && next.cpu != null && !isNaN(Number(next.cpu)) ? Number(next.cpu) : null;
			state.refreshHighCpuStreak = (cpuNow != null && cpuNow >= 75) ? Math.min(99, state.refreshHighCpuStreak + 1) : 0;
			var nextEff = effectiveRefreshMs();
			if (nextEff !== prevEff) {
				state.refreshNextAt = Date.now() + nextEff;
				state.refreshIntervalMs = nextEff;
			}
			if (state.refreshControl) state.refreshControl.statusChanged();
			var rx = fmtRate(next.rx, 'kpi-rx'), tx = fmtRate(next.tx, 'kpi-tx');
			var el, html;

			if ((el = $('ls-kpi-rx'))) setHtmlCached(el, rx.v + ' <small>' + rx.u + '</small>');
			if ((el = $('ls-kpi-tx'))) setHtmlCached(el, tx.v + ' <small>' + tx.u + '</small>');
			if ((el = $('ls-kpi-conn'))) setHtmlCached(el, (next.conn != null ? next.conn : '--') + ' <small>/ ' + (next.connMax != null ? next.connMax : '--') + '</small>');
			if ((el = $('ls-kpi-leases'))) setHtmlCached(el, clientOnlineTotalHtml(next));
			if ((el = $('ls-client-count'))) {
				var statTxt = clientStatText(next);
				if (el.textContent !== statTxt) el.textContent = statTxt;
			}
			syncClientsToolbar(root, next);
			if ((el = $('ls-traffic-body')) && cardCanRender('traffic')) {
				var now = Date.now();
				if (force || !state.lastChartAt || now - state.lastChartAt >= 5000) {
					setHtmlCached(el, renderChart(trafficSamples(state.range), state.range));
					state.lastChartAt = now;
				}
			}
			if ((el = $('ls-resources-body')) && cardCanRender('resources'))
				setHtmlCached(el, resourcesBody(next));
			if ((el = $('ls-clients-body')) && cardCanRender('clients'))
				updateClientsBody(el, next);
			if ((el = $('ls-wan-body')) && cardCanRender('waninfo'))
				setHtmlCached(el, wanInfoBody(next));
			if ((el = $('ls-wan-proto'))) {
				var pcls = 'ls-pill ' + (next.up ? 'ok' : 'err');
				if (el.className !== pcls) el.className = pcls;
				setHtmlCached(el, '<i class="ls-dot"></i>' + esc(next.main && next.main.proto ? String(next.main.proto).toUpperCase() : '--'));
			}
			syncClientDetail(next);
			if (cardCanRender('path')) updatePath(root, next);
			if ((el = $('ls-ports-body')) && cardCanRender('ports')) {
				setHtmlCached(el, portList(next));
				/* Port tile HTML only changes on link state; rates update every poll. */
				refreshPortTip();
			}

			var ponCard = $('ls-pon-card');
			if (ponCard && !state.layoutEditing) {
				if (next.pon) {
					ponCard.classList.remove('ls-hidden');
					if (cardCanRender('pon')) setHtmlCached(ponCard, ponBody(next.pon, homeWidthValue('pon') !== 12));
				} else {
					ponCard.classList.add('ls-hidden');
					ponCard.innerHTML = '';
					ponCard._lsHtml = '';
				}
			}
			var wifiBodyEl = $('ls-wifi-body');
			if (wifiBodyEl && next.wifi && cardCanRender('wifi')) setHtmlCached(wifiBodyEl, wifiListBody(next.wifi));
			var wifiPill = $('ls-wifi-pill');
			if (wifiPill && next.wifi) {
				var winfo = wifiStatusInfo(next.wifi);
				if (winfo) {
					var wcls = 'ls-pill ' + winfo.cls;
					if (wifiPill.className !== wcls) wifiPill.className = wcls;
					setHtmlCached(wifiPill, '<i class="ls-dot"></i>' + esc(winfo.label));
				}
			}
		}
		var refreshing = false, refreshQueued = false;
		function refresh() {
			if (refreshing) {
				refreshQueued = true;
				return Promise.resolve();
			}
			refreshing = true;
			var busyStart = Date.now();
			state.refreshBusy = true;
			if (state.refreshControl) state.refreshControl.updateIndicator();
			return collect().then(function (next) {
				update(next);
				if (next.board && next.board.hostname) {
					var hero = root.querySelector('.ls-hero');
					if (hero) {
						var hh = heroHtml(next, accessHost);
						if (hero._lsHtml !== hh) {
							var tmp = document.createElement('div');
							tmp.innerHTML = hh;
							if (tmp.firstElementChild) {
								tmp.firstElementChild._lsHtml = hh;
								hero.replaceWith(tmp.firstElementChild);
							}
						}
					}
				}
			}).catch(function () {}).then(function () {
				var done = function () {
					refreshing = false;
					state.refreshBusy = false;
					if (state.refreshControl) state.refreshControl.updateIndicator();
					if (refreshQueued && root.isConnected) {
						refreshQueued = false;
						return refresh();
					}
				};
				var left = Math.max(0, 420 - (Date.now() - busyStart));
				if (left) {
					return new Promise(function (resolve) {
						setTimeout(function () { resolve(done()); }, left);
					});
				}
				return done();
			});
		}
		setupRefreshControl(root, refresh);
		/* Client traffic snapshots are the heaviest helper. Start hidden when an
		   observer is available, skip them off-screen, and refresh immediately
		   once the client card comes back into view. */
		if (window.IntersectionObserver) {
			var clientBody = root.querySelector('#ls-clients-body');
			if (clientBody) {
				state.clientsVisible = false;
				new IntersectionObserver(function (entries) {
					var vis = !!(entries[0] && entries[0].isIntersecting);
					var prev = state.clientsVisible;
					state.clientsVisible = vis;
					if (vis) {
						delete slowCache.traffic;
						if (prev !== true)
							refresh();
					}
				}, { rootMargin: '120px' }).observe(clientBody);
			}
			/* Skip rebuilding collapsed/off-screen card bodies; when a card
			   scrolls back into view repaint it from the latest snapshot
			   without issuing an extra router poll. */
			var visibleTimer = null;
			var cardObserver = new IntersectionObserver(function (entries) {
				var reveal = false;
				entries.forEach(function (entry) {
					var id = entry.target && entry.target.getAttribute ? entry.target.getAttribute('data-card') : '';
					if (!id) return;
					var was = state.visibleCards[id];
					var nowVis = !!entry.isIntersecting;
					state.visibleCards[id] = nowVis;
					if (was === false && nowVis === true) reveal = true;
				});
				if (reveal && state.d) {
					clearTimeout(visibleTimer);
					visibleTimer = setTimeout(function () {
						if (root.isConnected && state.d) update(state.d, true);
					}, 50);
				}
			}, { rootMargin: '160px' });
			var cardNodes = root.querySelectorAll('.ls-card[data-card]');
			for (var ci = 0; ci < cardNodes.length; ci++) cardObserver.observe(cardNodes[ci]);
		}
		function pollTick() {
			if (!root.isConnected) return Promise.resolve();
			if (state.refreshControl) state.refreshControl.updateIndicator();
			/* Do not burn router CPU while the dashboard tab is in the background. */
			if (document.hidden) return Promise.resolve();
			if (!state.refreshSettings.auto) return Promise.resolve();
			var now = Date.now();
			if (!state.refreshNextAt)
				state.refreshNextAt = (state.lastCollectAt || now) + effectiveRefreshMs();
			if (now < state.refreshNextAt) return Promise.resolve();
			var ms = effectiveRefreshMs();
			state.refreshIntervalMs = ms;
			state.refreshNextAt = now + ms;
			return refresh();
		}
		poll.add(pollTick, 1);
		document.addEventListener('visibilitychange', function () {
			if (document.hidden || !root.isConnected || !state.refreshSettings.auto) return;
			state.refreshNextAt = Date.now() + effectiveRefreshMs();
			refresh();
		});
		/* The first collect only renders the fast path; fill slow cards right
		   after the first frame so it never blocks first paint. */
		requestAnimationFrame(function () {
			setTimeout(function () {
				if (root.isConnected)
					refresh();
			}, 0);
		});

		resolveClientIcons(root);
		startOverviewI18n();
		initTopbarLayoutEntry();
		return E('div', {}, [ root ]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
