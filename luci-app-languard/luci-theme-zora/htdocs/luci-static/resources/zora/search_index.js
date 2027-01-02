'use strict';
'require baseclass';

// Single-source global search manifest for every Settings card and Logs subtab.
// Guarded against drift by test/pbt_js.mjs (every static card across zora/settings/*.js
// must declare a matching DOM id and entry here).

var LOGS_SUBTABS = ['events', 'dns', 'flows'];

var SETTINGS_CARDS = [
	// Appearance
	{
		id: 'set:appearance:main',
		tab: 'appearance',
		anchor: 'zora-appearance-main-card',
		zh: '外观与语言 · 主题 / 材质 / 壁纸 / 单位 / 轮询',
		en: 'Appearance · Theme / Surface / Wallpaper / Units / Polling',
		keywords: 'appearance theme light dark auto surface flat liquid glass wallpaper bing custom byte unit si iec decimal binary poll interval refresh cadence 1s 2s dns history probe evlog 外观 语言 主题 浅色 深色 自动 材质 简洁 液态玻璃 毛玻璃 壁纸 必应 自定义 单位 进制 十进制 二进制 轮询 刷新 间隔 频率'
	},
	{
		id: 'set:appearance:palette',
		tab: 'appearance',
		anchor: 'zora-pal-card',
		zh: '流量语义配色 · 4 通道与多接口配色',
		en: 'Traffic Colors · 4-Channel & Interface Palette',
		keywords: 'traffic color palette semantic 4-way direct proxy up down custom hex wan lan vlan iface 流量 配色 语义色 颜色 通道 自定义 多接口'
	},
	{
		id: 'set:appearance:layout',
		tab: 'appearance',
		anchor: 'zora-appearance-layout-card',
		zh: '布局与回退 · 编排 / 重置 / Bootstrap / 时区',
		en: 'Layout & Fallback · Edit / Reset / Bootstrap / Timezone',
		keywords: 'layout edit bento grid reset default theme fallback bootstrap uci hostname timezone ntp 布局 编排 重置 恢复默认 主题回退 主机名 时区'
	},

	// Guard
	{
		id: 'set:guard:login',
		tab: 'guard',
		anchor: 'zora-guard-login-card',
		zh: '登录防护与可信反代',
		en: 'Login Guard & Trusted Proxies',
		keywords: 'login guard brute force ssh luci auto ban fail threshold trusted proxy x-forwarded-for x-real-ip lucky reverse proxy 登录防护 防爆破 自动封禁 失败次数 可信反代 反向代理 信任代理'
	},
	{
		id: 'set:guard:dns',
		tab: 'guard',
		anchor: 'zora-guard-dns-card',
		zh: 'DNS 广告防护 · 放行白名单与临时暂停',
		en: 'DNS Protection · Allowlist & Snooze',
		keywords: 'dns adblock protection domain block allowlist whitelist snooze pause dnsmasq servers-file 广告防护 广告拦截 域名 屏蔽 放行 白名单 临时暂停'
	},
	{
		id: 'set:guard:access',
		tab: 'guard',
		anchor: 'zora-guard-access-card',
		zh: '终端准入 · 已封禁与待审新设备',
		en: 'Client Access · Blocked & Pending Devices',
		keywords: 'client access device trust pending unknown stranger unblock all lockdown 终端准入 新设备 信任 待审 陌生设备 封禁 全部解封'
	},
	{
		id: 'set:guard:ip',
		tab: 'guard',
		anchor: 'zora-guard-ip-card',
		zh: 'IP 封禁列表 (nftables)',
		en: 'IP Blocklist (nftables)',
		keywords: 'ip blocklist blacklist cidr nftables zora_block kernel ban flush unblock IP封禁 黑名单 网段 内核 清空'
	},
	{
		id: 'set:guard:curfew',
		tab: 'guard',
		anchor: 'zora-guard-curfew-card',
		zh: '宵禁规则 · 策略 × 时段 / 应用封禁 / 限速 / 隔离',
		en: 'Curfew Rules · Policies × Schedules / App Block / Limit / Isolate',
		keywords: 'curfew rules policy schedule time kids iot guest app block app_block lan isolate soft limit rate limit port block reject drop allowlist 宵禁 规则 管控策略 定时时段 应用封禁 内网隔离 限速 端口封禁 儿童 访客'
	},

	// Feeds
	{
		id: 'set:feeds:list',
		tab: 'feeds',
		anchor: 'zora-feeds-list-card',
		zh: '黑名单订阅列表',
		en: 'Blocklist Feeds',
		keywords: 'feeds list blocklist subscription refresh interval ip domain adblock geosite urlpack 订阅列表 黑名单 订阅 定时刷新'
	},
	{
		id: 'set:feeds:adpresets',
		tab: 'feeds',
		anchor: 'zora-feeds-adpresets-card',
		zh: '广告拦截预设',
		en: 'AdBlock Presets',
		keywords: 'adblock presets adguard oisd hagezi dns filter list one-click 广告拦截 预设 一键添加 规则'
	},
	{
		id: 'set:feeds:appidpacks',
		tab: 'feeds',
		anchor: 'zora-feeds-appidpacks-card',
		zh: '应用识别扩展库 (GeoSite / URLPack)',
		en: 'AppID Extension Packs (GeoSite / URLPack)',
		keywords: 'appid extension packs geosite v2fly urlpack download domain pack 应用识别 扩展库 扩展包 域名包 下载'
	},
	{
		id: 'set:feeds:add',
		tab: 'feeds',
		anchor: 'zora-feeds-add-card',
		zh: '添加自定义订阅与本地上传',
		en: 'Add Custom Feed & Local Upload',
		keywords: 'add feed custom url upload local file hosts adblock ip cidr geosite urlpack 添加订阅 自定义 上传 本地文件 导入'
	},
	{
		id: 'set:feeds:geoip',
		tab: 'feeds',
		anchor: 'zora-feeds-geoip-card',
		zh: '离线 IP 归属地库 (GeoIP .xdb IPv4 / IPv6)',
		en: 'GeoIP Database (.xdb IPv4 / IPv6)',
		keywords: 'geoip ipdb ip2region xdb ipv4 ipv6 isp region country download upload 归属地 离线库 运营商 地理位置'
	},

	// QoS
	{
		id: 'set:qos:signatures',
		tab: 'qos',
		anchor: 'zora-sig-mgr-card',
		zh: '应用特征库 (AppID Signatures)',
		en: 'App Signatures (AppID)',
		keywords: 'app signatures appid domain cidr port custom classify seed sync presets 应用特征 特征库 规则 归类 同步'
	},
	{
		id: 'set:qos:appgroups',
		tab: 'qos',
		anchor: 'zora-qos-appgroups-card',
		zh: '应用组 · 预设分类与自定义分组',
		en: 'App Groups · Preset & Custom Groups',
		keywords: 'app groups preset category game video social music shopping work ai cloud dev custom group 应用组 应用分组 分类 自定义 游戏 视频 社交'
	},
	{
		id: 'set:qos:dscp',
		tab: 'qos',
		anchor: 'zora-q-custom-dscp-card',
		zh: '自定义 DSCP 规则与 SQM / CAKE',
		en: 'Custom DSCP Rules & SQM / CAKE',
		keywords: 'qos dscp zora_tag ef cs4 af41 cs0 cs1 sqm cake diffserv qosmate game udp small packet priority 流控 优先级 打标 队列 游戏加速 整形'
	},

	// Tunnel / WireGuard
	{
		id: 'set:wg:providers',
		tab: 'wg',
		anchor: 'zora-wg-providers-card',
		zh: '隧道与入口提供方 (WG / Tailscale / ZeroTier / 代理)',
		en: 'Tunnel & Ingress Providers (WG / Tailscale / ZeroTier / Proxy)',
		keywords: 'tunnel ingress providers wireguard tailscale zerotier socks5 https reverse proxy lucky vpn mesh 隧道 入口 提供方 组网 入站 代理'
	},
	{
		id: 'set:wg:server',
		tab: 'wg',
		anchor: 'zora-wg-server-card',
		zh: 'WireGuard 服务端配置',
		en: 'WireGuard Server',
		keywords: 'wireguard wg server wg-home port cidr mtu public key autostart start stop restart 服务端 监听端口 网段 公钥 自启'
	},
	{
		id: 'set:wg:peers',
		tab: 'wg',
		anchor: 'zora-wg-peers-card',
		zh: 'WireGuard 节点管理与二维码',
		en: 'WireGuard Peers & QR Code',
		keywords: 'wireguard wg peers client add peer qr qrcode config handshake allowed ips 节点管理 新建节点 客户端 二维码 配置文件 握手'
	},

	// Notify
	{
		id: 'set:notify:hub',
		tab: 'notify',
		anchor: 'zora-nt-hub-card',
		zh: '通知中心 · Bark / Telegram / Webhook 与全局事件',
		en: 'Notification Hub · Bark / Telegram / Webhook & Events',
		keywords: 'notify notification hub bark telegram webhook channel route events app_quota autodirect qos_alert stranger ban wan ip 通知中心 渠道 推送 分流 事件 告警 自动直连 配额'
	},
	{
		id: 'set:notify:digest',
		tab: 'notify',
		anchor: 'zora-dg-card',
		zh: '每日流量日报',
		en: 'Daily Digest',
		keywords: 'daily digest report schedule hour top n preview compact detailed anomaly 每日日报 流量日报 定时推送 预览'
	},
	{
		id: 'set:notify:thresholds',
		tab: 'notify',
		anchor: 'zora-ac-card',
		zh: '系统告警阈值 (Conntrack / 内存 / OOM / QoS)',
		en: 'Alert Thresholds (Conntrack / RAM / OOM / QoS)',
		keywords: 'alert thresholds conntrack ct mem memory oom qosmate 1:11 drop cooldown 系统告警 阈值 连接数 内存 丢包 冷却'
	},

	// Modules
	{
		id: 'set:modules:catalog',
		tab: 'modules',
		anchor: 'zora-mod-catalog-card',
		zh: '模块商店与多源软件源',
		en: 'Module Store & Multi-Source Catalog',
		keywords: 'module store catalog sources index.json sha256 ed25519 install upgrade version plugin l2 模块商店 软件源 多源 安装 升级 签名 插件'
	},
	{
		id: 'set:modules:installed',
		tab: 'modules',
		anchor: 'zora-mod-installed-head',
		zh: '已安装模块与自动直连 (L1 / L2)',
		en: 'Installed Modules & Auto-Direct (L1 / L2)',
		keywords: 'installed modules l1 l2 broker permissions unsigned autodirect patrol ap ssh game boost bufferbloat 已安装 模块 权限 自动直连 自动巡检 插件'
	},

	// System
	{
		id: 'set:system:selfcheck',
		tab: 'system',
		anchor: 'zora-sys-selfcheck-card',
		zh: '健康自检 (eBPF / nftables / 一键修复)',
		en: 'Self-Check (eBPF / nftables / Auto-Fix)',
		keywords: 'selfcheck health check ebpf co-re nftables chain set sync fix repair 健康自检 自检 内核同步 修复 规则链'
	},
	{
		id: 'set:system:doctor',
		tab: 'system',
		anchor: 'zora-doctor-card',
		zh: '系统诊断 (Doctor · SQLite WAL / Flow Offloading)',
		en: 'System Doctor (SQLite WAL / Flow Offloading)',
		keywords: 'system doctor diagnostic sqlite wal quick_check logs.db flow offloading ctnetlink ebpf storage tier 系统诊断 诊断 数据库 硬件加速 流卸载'
	},
	{
		id: 'set:system:features',
		tab: 'system',
		anchor: 'zora-sys-features-card',
		zh: '功能模块（即插即用 · 轻量 / 完整模式）',
		en: 'Plug-and-Play Features (Light / Full Mode)',
		keywords: 'features plug and play modules light full profile adblock feeds dns_learn dns_radar appid game_qos presence wg 功能模块 即插即用 轻量模式 完整模式 开关'
	},
	{
		id: 'set:system:diag',
		tab: 'system',
		anchor: 'zora-sys-diag-card',
		zh: '探测节点 (STUN / FullCone / 16 站点连通探测)',
		en: 'Probe Targets (STUN / FullCone / 16-Site Connectivity)',
		keywords: 'probe targets stun fullcone nat1 symmetric connectivity sites latency 16-site 探测节点 测速 连通性 站点'
	},
	{
		id: 'set:system:updates',
		tab: 'system',
		anchor: 'zora-sys-updates-card',
		zh: '版本更新 (SHA-256 热更新)',
		en: 'Hot Updates (SHA-256)',
		keywords: 'updates hot update upgrade version sha256 release github check apply 版本更新 热更新 检查更新 升级'
	},
	{
		id: 'set:system:storage',
		tab: 'system',
		anchor: 'zora-sys-storage-card',
		zh: '数据与存储 · 保留策略与时刻透视磁盘上限',
		en: 'Storage & Data · Retention & Time-Slice Disk Cap',
		keywords: 'storage data retention flash ram tmpfs timeslice 2s 1m archive disk cap mb clean vacuum history.db logs.db 数据 存储 保留时长 时刻透视 磁盘归档 上限 清理 闪存 内存'
	},
	{
		id: 'set:system:backup',
		tab: 'system',
		anchor: 'zora-sys-backup-card',
		zh: '配置备份与恢复 (JSON + SQLite 在线快照)',
		en: 'Backup & Restore (JSON + SQLite Online Snapshot)',
		keywords: 'backup restore export import json sqlite vacuum into snapshot tar.gz .db history.db logs.db 备份 恢复 导出 导入 快照 迁移'
	},
	{
		id: 'set:system:tokens',
		tab: 'system',
		anchor: 'zora-api-tokens-card',
		zh: 'API 令牌 (:9530 独立面板 / PWA)',
		en: 'API Tokens (:9530 Standalone Panel / PWA)',
		keywords: 'api tokens bearer 9530 standalone panel pwa websocket ws token create revoke sha256 API令牌 访问令牌 独立面板'
	},

	// Logs Subtabs
	{
		id: 'logs:events',
		tab: 'logs',
		subtab: 'events',
		anchor: 'zora-logs-events-card',
		zh: '日志 · 系统事件与登录审计',
		en: 'Logs · Event Log & Auth Audit',
		keywords: 'logs event audit auth daemon system debug error warn info export clear 日志 系统事件 审计 登录 调试 错误 告警'
	},
	{
		id: 'logs:dns',
		tab: 'logs',
		subtab: 'dns',
		anchor: 'zora-logs-dns-card',
		zh: '日志 · DNS 查询日志',
		en: 'Logs · DNS Query Log',
		keywords: 'logs dns query log blocked allowed nxdomain a aaaa https cname domain client 日志 DNS查询 解析 拦截 放行 域名'
	},
	{
		id: 'logs:flows',
		tab: 'logs',
		subtab: 'flows',
		anchor: 'zora-logs-flows-card',
		zh: '日志 · 连接流历史日志',
		en: 'Logs · Flow History',
		keywords: 'logs flow history connection tcp udp quic icmp proxy direct outbound node app 日志 连接流 历史连接 流量 代理 直连 节点'
	}
];

return baseclass.extend({
	SETTINGS_CARDS: SETTINGS_CARDS,
	LOGS_SUBTABS: LOGS_SUBTABS,
	getSettingsCards: function() { return SETTINGS_CARDS; }
});
