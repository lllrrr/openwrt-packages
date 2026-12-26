'use strict';
'require baseclass';

var STORAGE_KEY = 'zora_lang';

var DICT = {
	zh: {
		// 14 Card Titles (2-4 chars, concise, factual)
		'card.clients.title': '终端',
		'card.orb.title': '网关',
		'card.live_chart.title': '实时流量',
		'card.proxy_map.title': '出入口',
		'card.device_timeline.title': '上下线',
		'card.trend.title': '历史',
		'card.wan_pulse.title': '延迟',
		'card.apps.title': '应用',
		'card.live_flows.title': '连接',
		'card.autodirect.title': '直连',
		'card.events.title': '安全',
		'card.dns_radar.title': '域名',
		'card.groups_curfew.title': '分组',
		'card.qos.title': '队列',

		// 14 Card Badges
		'card.clients.badge': '4-Way · 终端管控',
		'card.orb.badge': '网关 · 服务状态',
		'card.live_chart.badge': '对称波形',
		'card.proxy_map.badge': '拓扑 · 账本 · WG',
		'card.device_timeline.badge': '24h 状态',
		'card.trend.badge': '4-Way · 趋势',
		'card.wan_pulse.badge': 'RTT · 抖动 · 丢包',
		'card.apps.badge': 'AppID · DSCP',
		'card.live_flows.badge': '逐流分析',
		'card.autodirect.badge': 'AutoDirect',
		'card.events.badge': '准入 · 拦截 · 审计',
		'card.dns_radar.badge': 'Dnsmasq · 学习池',
		'card.groups_curfew.badge': '分组管控',
		'card.qos.badge': 'HFSC · CAKE',

		// 14 Card Descriptions (1-line factual, no buzzwords)
		'card.clients.desc': '全局直连与代理分流比例，以及 LAN 终端实时速率、限速与阻断控制',
		'card.orb.desc': '网关硬件规格、CPU/内存/连接数负载、WAN/LAN 服务矩阵及快捷开关',
		'card.live_chart.desc': '上传与下载对称实时吞吐波形，支持四路分层、单位切换与游标回看',
		'card.proxy_map.desc': '路由器 WAN、反代/WireGuard 节点、全球代理流向与节点倍率账本',
		'card.device_timeline.desc': '按 15 分钟粒度记录全网终端过去 24 小时的在线、活跃与离线变更',
		'card.trend.desc': '按日、周、月或自定义区间统计直连与代理堆叠流量趋势',
		'card.wan_pulse.desc': '宽带延迟、DNS 耗时、代理解析延迟、抖动峰值与 QoS 1:11 丢包',
		'card.apps.desc': '今日或 7 天应用识别流量排行、占比及 DSCP 标记状态',
		'card.live_flows.desc': '实时四元组连接列表，支持冻结快照、拦截域名/IP 或添加应用特征',
		'card.autodirect.desc': '捕获落入 Final 兜底组的疑似直连域名，支持加入直连优先或忽略',
		'card.events.desc': '内核集合同步状态、新设备准入收件箱、24h 攻击来源与拦截审计日志',
		'card.dns_radar.desc': '拦截域名命中排行、被动 DNS 国内解析样本与 DNSSEC 状态',
		'card.groups_curfew.desc': '按分组管控终端，支持永久断网、定时断网策略与端口模板',
		'card.qos.desc': '5 级 HFSC/CAKE 队列统计、活跃流 DSCP 分布与直连标记命中明细',

		// Navigation & Topbar
		'nav.dashboard': '总览',
		'nav.layout': '编排',
		'nav.layout_title': '编排仪表盘布局',
		'nav.menu': '菜单',
		'nav.menu_title': '系统全部菜单 (状态/系统/服务/网络/VPN)',
		'nav.settings': '设置',
		'nav.search': '搜索',
		'nav.cmd_title': '命令面板 (Ctrl/Cmd+K)',
		'nav.theme_light': '浅色',
		'nav.theme_dark': '深色',
		'nav.theme_auto': '自动',
		'nav.theme_cycle': '切换主题外观 (自动 / 浅色 / 深色)',
		'nav.lang_toggle': '切换语言 (中文 / English)',
		'nav.logout': '退出登录',
		'nav.console_title': 'Zora 控制台',

		// Bottom Dock
		'dock.overview': '总览',
		'dock.layout': '编排',
		'dock.appearance': '外观',
		'dock.guard': '防护',
		'dock.feeds': '订阅',
		'dock.qos': '流控',
		'dock.wg': 'WireGuard',
		'dock.system': '系统',
		'dock.menu': '菜单',

		// Command Palette & System Menu Drawer
		'cmd.placeholder': '输入页面名称、模块或设置项...',
		'cmd.empty': '无匹配项',
		'cmd.group_views': 'Zora 视图与设置',
		'cmd.group_routes': '系统页面',
		'cmd.close': '关闭',
		'cmd.menu_title': '系统全部菜单',
		'cmd.menu_sub': '按分类浏览或过滤所有 OpenWrt 页面',
		'cmd.menu_filter': '过滤菜单名称或路径...',
		'cmd.cat_all': '全部',

		// Time Ranges
		'range.today': '今天',
		'range.yesterday': '昨天',
		'range.week': '本周',
		'range.month': '本月',
		'range.custom': '自定义',
		'range.7d': '7天',
		'range.start': '开始时间',
		'range.end': '结束时间',
		'range.apply': '应用区间',

		// Common Status & Actions
		'common.online': '在线',
		'common.offline': '离线',
		'common.active': '活跃',
		'common.idle': '静默',
		'common.direct': '直连',
		'common.proxy': '代理',
		'common.download': '下载',
		'common.upload': '上传',
		'common.live': '实时',
		'common.paused': '已暂停',
		'common.all': '全部',
		'common.save': '保存',
		'common.cancel': '取消',
		'common.close': '关闭',
		'common.reset': '重置',
		'common.delete': '删除',
		'common.copy': '复制',
		'common.copied': '已复制',
		'common.copy_item': '已复制 {name}',
		'common.sync': '同步',
		'common.healthy': '正常',
		'common.drift': '漂移',
		'common.lockdown': '隔离',
		'common.refresh': '刷新',
		'common.loading': '加载中...',
		'common.probing': '探测中',
		'common.unknown': '未知',
		'common.none': '无',
		'common.confirm': '确认',
		'common.enable': '启用',
		'common.disable': '停用',
		'common.enabled': '已启用',
		'common.disabled': '已停用',
		'common.blocked': '已拦截',
		'common.limited': '已限速',
		'common.new': '新设备',
		'common.search': '搜索',
		'common.clear': '清除',
		'common.done': '完成',
		'common.back': '返回',
		'common.edit': '编辑',
		'common.add': '添加',
		'common.remove': '移除',
		'common.apply': '应用',
		'common.submit': '提交',
		'common.run': '执行',
		'common.total': '总计',

		// Studio / Layout Editor & Appearance
		'studio.editing_title': '正在编排 Bento 布局',
		'studio.editing_sub': '拖动卡片排序，拖拽右下角或点击尺寸胶囊调整宽高',
		'studio.widget_library': '模块库 ({count})',
		'studio.reset_layout': '恢复默认',
		'studio.done_editing': '完成编排',
		'studio.appearance_title': '外观与轮询',
		'studio.theme_mode': '界面模式',
		'studio.language': '界面语言',
		'studio.poll_interval': '轮询间隔',
		'studio.sync_prefs': '同步偏好',

		// Wallpaper
		'wallpaper.label': '背景壁纸',
		'wallpaper.bing': '必应每日',
		'wallpaper.solid': '纯净画布',
		'wallpaper.custom': '自定义',
		'wallpaper.refresh': '刷新壁纸',
		'wallpaper.updated': '必应壁纸已更新',
		'wallpaper.failed': '壁纸拉取失败',
		'wallpaper.upload': '上传本地图片',
		'wallpaper.uploading': '上传中…',
		'wallpaper.uploaded': '自定义壁纸已保存',
		'wallpaper.upload_failed': '图片上传失败',
		'wallpaper.url_placeholder': '或输入图片链接 https://...',
		'wallpaper.url_apply': '应用链接',
		'wallpaper.url_invalid': '请输入有效的 https:// 或 /luci-static/ 图片链接',
		'wallpaper.url_applied': '已应用自定义壁纸链接',
		'wallpaper.clear': '清除',
		'wallpaper.cleared': '已清除自定义壁纸',

		// Update Modal & Progress States
		'update.check': '检查更新',
		'update.checking': '正在检查更新...',
		'update.available': '发现新版本',
		'update.now': '立即更新',
		'update.uptodate': '已是最新',
		'update.modal_title': 'Zora 在线更新',
		'update.current_ver': '当前版本',
		'update.latest_ver': '最新版本',
		'update.release_notes': '更新说明',
		'update.confirm_hint': '更新将保留 /etc/zora 配置并自动重载服务，LAN 连接不会中断。',
		'update.downloading': '正在下载安装包 ({pct}%)...',
		'update.verifying': '正在校验文件哈希...',
		'update.staging': '正在解压并准备文件...',
		'update.installing': '正在写入系统文件...',
		'update.restarting': '正在重载服务...',
		'update.done': '更新完成，即将刷新页面',
		'update.error': '更新失败：{msg}',
		'update.state.downloading': '下载中',
		'update.state.verifying': '校验中',
		'update.state.staging': '准备中',
		'update.state.installing': '安装中',
		'update.state.restarting': '重载中',
		'update.state.done': '已完成',
		'update.state.error': '失败',

		// Settings Sections
		'settings.title': 'Zora 设置',
		'settings.sub': '系统外观、访问控制、订阅、QoS 与隧道管理',
		'settings.appearance': '外观',
		'settings.appearance_full': '外观与轮询',
		'settings.guard': '防护',
		'settings.guard_full': '访问控制与防护',
		'settings.feeds': '订阅',
		'settings.feeds_full': '黑名单订阅源',
		'settings.qos': '流控',
		'settings.qos_full': '分流与 QoS 优先',
		'settings.wg': 'WireGuard',
		'settings.wg_full': 'WireGuard 节点',
		'settings.system': '系统',
		'settings.system_full': '通知、自检与备份',
		'settings.logs': '日志',
		'settings.logs_full': '事件、登录与调试日志',

		// Event Logs
		'logs.title': '日志中心',
		'logs.desc': '系统事件、登录审计、操作记录与调试日志',
		'logs.debug_on': 'Debug: 开',
		'logs.debug_off': 'Debug: 关',
		'logs.auto_on': '自动刷新 5s',
		'logs.auto_off': '自动刷新',
		'logs.export': '导出',
		'logs.clear': '清空',
		'logs.search': '过滤事件、IP、用户、关键字...',
		'logs.empty': '当前筛选条件下暂无日志',
		'logs.loading': '正在加载事件日志...',
		'logs.src_all': '全部',
		'logs.src_auth': '登录',
		'logs.src_action': '操作',
		'logs.src_daemon': '守护',
		'logs.src_system': '系统',
		'logs.confirm_clear': '确认清空全部事件日志？',
		'logs.cleared': '事件日志已清空',
		'logs.exported': '已导出 {count} 条日志',

		// WAN Latency (wan_pulse)
		'wp.leg_cn': '宽带',
		'wp.leg_dns': 'DNS 耗时',
		'wp.leg_proxy': '代理',
		'wp.leg_loss': '丢包',
		'wp.dist_cn': '宽带延迟',
		'wp.dist_cn_stat': '最小/均/P95',
		'wp.dist_dns': 'DNS 均/峰',
		'wp.dist_proxy': '代理 均/峰',
		'wp.dist_drops': '12m 丢包增量',
		'wp.grade_stable': '稳定',
		'wp.grade_jitter': '波动',
		'wp.grade_degraded': '降级',
		'wp.no_ip_changes': '暂无 IP 变更',
		'wp.ip_rotated': '{kind} {time}',
		'wp.avg_guide': '均值 {val} ms',

		// Device Inspector Tabs & Per-Device App Usage (Screen-Time)
		'insp.tab_overview': '概览',
		'insp.tab_apps': '应用',
		'da.range_today': '今天',
		'da.range_yesterday': '昨天',
		'da.range_week': '7天',
		'da.metric_bytes': '按流量',
		'da.metric_mins': '按时长',
		'da.now_active': '正在使用',
		'da.hourly_title': '24 小时分布',
		'da.share_title': '应用占比',
		'da.other': '其他',
		'da.active_badge': '活跃',
		'da.block': '封禁',
		'da.blocked': '已封禁',
		'da.global_blocked': '全局封禁',
		'da.unblock': '解封',
		'da.no_ip_block': '该设备暂无 IP，无法下发应用封禁',
		'da.empty': '该时段暂无已识别的应用使用记录',
		'da.load_failed': '应用使用数据加载失败',
		'da.toast_blocked': '已封禁 {app}',
		'da.toast_unblocked': '已解封 {app}',
		'da.toast_failed': '操作失败：{msg}',
		'da.total_time': '活跃时长',
		'da.total_traffic': '应用流量',
		'da.less_1m': '<1m',
		'da.sched_always': '全天',
		'da.sched_timed': '定时',
		'da.sched_daily': '每天',
		'da.sched_weekdays': '工作日',
		'da.sched_weekends': '周末',
		'da.sched_title': '定时封禁',
		'da.sched_blocking': '封禁中',
		'da.sched_waiting': '待生效',
		'da.sched_save': '保存',
		'da.sched_cancel': '取消',
		'da.sched_invalid': '开始与结束时间不能相同，且至少选择一天',
		'da.toast_scheduled': '已更新 {app} 定时封禁',
		'da.day_1': '一',
		'da.day_2': '二',
		'da.day_3': '三',
		'da.day_4': '四',
		'da.day_5': '五',
		'da.day_6': '六',
		'da.day_7': '日',
		'apps.mode_app': '按应用',
		'apps.mode_device': '按设备',
		'apps.no_devices': '暂无设备明细',
		'apps.dev_count': '{n} 台设备',

		// Domain Allowlist
		'dom.allow': '放行',
		'dom.allow_title': '永久放行 {domain}（免疫订阅刷新）',
		'dom.allowlist_title': '放行白名单',
		'dom.allowlist_hint': '白名单域名永不被黑名单订阅拦截，刷新订阅不会重新拉黑',
		'dom.allow_placeholder': '输入放行域名 (如 t.co)',
		'dom.allow_add': '放行',
		'dom.allow_empty': '暂无放行域名',
		'dom.toast_allowed': '已放行域名 {domain}',
		'dom.toast_allow_failed': '放行域名失败: {msg}',
		'dom.toast_allow_removed': '已移出放行白名单 {domain}',
		'dom.toast_allow_del_failed': '移出放行失败: {msg}',

		// Device & App Icon Picker
		'icon.change': '更换图标',
		'icon.auto': '自动识别',
		'icon.saved': '图标已更新',
		'icon.grp.apple': 'Apple 设备',
		'icon.grp.homelab': '服务器与服务',
		'icon.grp.media': '网络与影音',
		'icon.grp.iot': '全屋智能',

		// App & Device×App Endpoints Inspector
		'ep.tab_devices': '设备',
		'ep.tab_endpoints': '域名与 IP',
		'ep.back': '返回',
		'ep.live': '活跃',
		'ep.direct': '直连',
		'ep.proxy': '代理',
		'ep.mix': '混合',
		'ep.hits': '{n} 次',
		'ep.copy': '复制',
		'ep.copied': '已复制',
		'ep.block': '拦截',
		'ep.allow': '放行',
		'ep.empty': '今日暂无域名命中记录（有新流量后约 10 秒自动采集）',
		'ep.ref_title': '规则签名与已学习 IP',
		'ep.ref_sigs': '规则签名',
		'ep.ref_ips': '已学习 IP',
		'ep.dev_detail': '设备详情',
		'ep.total': '总流量',
		'ep.count': '命中目标',
		'ep.ep_count': '{n} 个目标',
		'ep.load_failed': '端点数据加载失败',
		'ep.dev_list_empty': '今日暂无设备使用该应用',
		'ep.toast_blocked': '已拦截域名 {domain}',
		'ep.toast_block_failed': '拦截域名失败: {msg}',

		// Topology Map Zoom & Pan Controls
		'pm.zoom_in': '放大',
		'pm.zoom_out': '缩小',
		'pm.box_zoom': '框选局部放大（或按住 Shift 拖框）',
		'pm.reset_view': '重置视口'
	},

	en: {
		// 14 Card Titles (1-word concise)
		'card.clients.title': 'Clients',
		'card.orb.title': 'Gateway',
		'card.live_chart.title': 'Real-Time',
		'card.proxy_map.title': 'Topology',
		'card.device_timeline.title': 'Activity',
		'card.trend.title': 'History',
		'card.wan_pulse.title': 'Latency',
		'card.apps.title': 'Apps',
		'card.live_flows.title': 'Flows',
		'card.autodirect.title': 'Direct',
		'card.events.title': 'Security',
		'card.dns_radar.title': 'Domains',
		'card.groups_curfew.title': 'Groups',
		'card.qos.title': 'QoS',

		// 14 Card Badges
		'card.clients.badge': '4-Way · Control',
		'card.orb.badge': 'Host · Services',
		'card.live_chart.badge': 'Mirrored',
		'card.proxy_map.badge': 'Map · Ledger · WG',
		'card.device_timeline.badge': '24h State',
		'card.trend.badge': '4-Way · Totals',
		'card.wan_pulse.badge': 'RTT · Jitter · Loss',
		'card.apps.badge': 'AppID · DSCP',
		'card.live_flows.badge': 'Per-Flow',
		'card.autodirect.badge': 'AutoDirect',
		'card.events.badge': 'Sync · Inbox · Audit',
		'card.dns_radar.badge': 'Dnsmasq · Pool',
		'card.groups_curfew.badge': 'Device Groups',
		'card.qos.badge': 'HFSC · CAKE',

		// 14 Card Descriptions (1-line factual, no buzzwords)
		'card.clients.desc': 'Global direct/proxy split and per-client live rates, throttling, and blocking',
		'card.orb.desc': 'Gateway hardware specs, CPU/memory/conntrack load, service status, and quick controls',
		'card.live_chart.desc': 'Mirrored real-time throughput waveform with 4-way split, unit toggle, and cursor scrub',
		'card.proxy_map.desc': 'WAN egress, reverse proxy/WireGuard endpoints, global flow map, and node ledger',
		'card.device_timeline.desc': '15-minute resolution log of client online, active, and offline transitions over 24h',
		'card.trend.desc': 'Stacked direct and proxy traffic totals across daily, weekly, monthly, or custom ranges',
		'card.wan_pulse.desc': 'WAN Ping, DNS latency, proxy resolve time, jitter peak, and QoS 1:11 drop counter',
		'card.apps.desc': 'Today and 7-day AppID traffic ranking, share bars, and DSCP marking status',
		'card.live_flows.desc': 'Live 4-tuple connection list with snapshot freeze, domain/IP blocking, and AppID tagging',
		'card.autodirect.desc': 'Captures likely domestic domains hitting the Final fallback for direct promotion or ignore',
		'card.events.desc': 'Kernel set sync status, unknown device inbox, 24h attack sources, and block audit log',
		'card.dns_radar.desc': 'Blocked domain hit ranking, passive domestic DNS samples, and DNSSEC status',
		'card.groups_curfew.desc': 'Manage device groups with permanent block, scheduled block profiles, and port rules',
		'card.qos.desc': '5-tier HFSC/CAKE queue stats, active DSCP distribution, and direct marking hits',

		// Navigation & Topbar
		'nav.dashboard': 'Overview',
		'nav.layout': 'Layout',
		'nav.layout_title': 'Edit dashboard layout',
		'nav.menu': 'Menu',
		'nav.menu_title': 'All system menus',
		'nav.settings': 'Settings',
		'nav.search': 'Search',
		'nav.cmd_title': 'Command Palette (Ctrl/Cmd+K)',
		'nav.theme_light': 'Light',
		'nav.theme_dark': 'Dark',
		'nav.theme_auto': 'Auto',
		'nav.theme_cycle': 'Cycle theme (Auto / Light / Dark)',
		'nav.lang_toggle': 'Switch language (中文 / English)',
		'nav.logout': 'Log Out',
		'nav.console_title': 'Zora Console',

		// Bottom Dock
		'dock.overview': 'Overview',
		'dock.layout': 'Layout',
		'dock.appearance': 'Appearance',
		'dock.guard': 'Guard',
		'dock.feeds': 'Feeds',
		'dock.qos': 'QoS',
		'dock.wg': 'WireGuard',
		'dock.system': 'System',
		'dock.menu': 'Menu',

		// Command Palette & System Menu Drawer
		'cmd.placeholder': 'Search pages, views, or settings...',
		'cmd.empty': 'No matching results',
		'cmd.group_views': 'Zora Views & Settings',
		'cmd.group_routes': 'System Pages',
		'cmd.close': 'Close',
		'cmd.menu_title': 'System Menu',
		'cmd.menu_sub': 'Browse or filter all OpenWrt pages by category',
		'cmd.menu_filter': 'Filter menu name or path...',
		'cmd.cat_all': 'All',

		// Time Ranges
		'range.today': 'Today',
		'range.yesterday': 'Yesterday',
		'range.week': 'This Week',
		'range.month': 'This Month',
		'range.custom': 'Custom',
		'range.7d': '7 Days',
		'range.start': 'Start',
		'range.end': 'End',
		'range.apply': 'Apply',

		// Common Status & Actions
		'common.online': 'Online',
		'common.offline': 'Offline',
		'common.active': 'Active',
		'common.idle': 'Idle',
		'common.direct': 'Direct',
		'common.proxy': 'Proxy',
		'common.download': 'Download',
		'common.upload': 'Upload',
		'common.live': 'Live',
		'common.paused': 'Paused',
		'common.all': 'All',
		'common.save': 'Save',
		'common.cancel': 'Cancel',
		'common.close': 'Close',
		'common.reset': 'Reset',
		'common.delete': 'Delete',
		'common.copy': 'Copy',
		'common.copied': 'Copied',
		'common.copy_item': 'Copied {name}',
		'common.sync': 'Sync',
		'common.healthy': 'Healthy',
		'common.drift': 'Drift',
		'common.lockdown': 'Lockdown',
		'common.refresh': 'Refresh',
		'common.loading': 'Loading...',
		'common.probing': 'Probing',
		'common.unknown': 'Unknown',
		'common.none': 'None',
		'common.confirm': 'Confirm',
		'common.enable': 'Enable',
		'common.disable': 'Disable',
		'common.enabled': 'Enabled',
		'common.disabled': 'Disabled',
		'common.blocked': 'Blocked',
		'common.limited': 'Limited',
		'common.new': 'New',
		'common.search': 'Search',
		'common.clear': 'Clear',
		'common.done': 'Done',
		'common.back': 'Back',
		'common.edit': 'Edit',
		'common.add': 'Add',
		'common.remove': 'Remove',
		'common.apply': 'Apply',
		'common.submit': 'Submit',
		'common.run': 'Run',
		'common.total': 'Total',

		// Studio / Layout Editor & Appearance
		'studio.editing_title': 'Editing Bento Layout',
		'studio.editing_sub': 'Drag cards to reorder, resize from corner or use size pills',
		'studio.widget_library': 'Widgets ({count})',
		'studio.reset_layout': 'Reset Default',
		'studio.done_editing': 'Done',
		'studio.appearance_title': 'Appearance & Polling',
		'studio.theme_mode': 'Theme Mode',
		'studio.language': 'Language',
		'studio.poll_interval': 'Poll Interval',
		'studio.sync_prefs': 'Sync Preferences',

		// Wallpaper
		'wallpaper.label': 'Wallpaper',
		'wallpaper.bing': 'Bing Daily',
		'wallpaper.solid': 'Solid',
		'wallpaper.custom': 'Custom',
		'wallpaper.refresh': 'Refresh',
		'wallpaper.updated': 'Wallpaper updated',
		'wallpaper.failed': 'Wallpaper refresh failed',
		'wallpaper.upload': 'Upload Image',
		'wallpaper.uploading': 'Uploading…',
		'wallpaper.uploaded': 'Custom wallpaper saved',
		'wallpaper.upload_failed': 'Upload failed',
		'wallpaper.url_placeholder': 'Or paste image URL https://...',
		'wallpaper.url_apply': 'Apply URL',
		'wallpaper.url_invalid': 'Enter a valid https:// or /luci-static/ image URL',
		'wallpaper.url_applied': 'Custom wallpaper URL applied',
		'wallpaper.clear': 'Clear',
		'wallpaper.cleared': 'Custom wallpaper cleared',

		// Update Modal & Progress States
		'update.check': 'Check Updates',
		'update.checking': 'Checking for updates...',
		'update.available': 'Update Available',
		'update.now': 'Update Now',
		'update.uptodate': 'Up to Date',
		'update.modal_title': 'Zora Software Update',
		'update.current_ver': 'Current',
		'update.latest_ver': 'Latest',
		'update.release_notes': 'Release Notes',
		'update.confirm_hint': 'Preserves /etc/zora config and reloads services without interrupting LAN.',
		'update.downloading': 'Downloading package ({pct}%)...',
		'update.verifying': 'Verifying package checksum...',
		'update.staging': 'Staging update files...',
		'update.installing': 'Installing system files...',
		'update.restarting': 'Reloading services...',
		'update.done': 'Update complete, reloading page',
		'update.error': 'Update failed: {msg}',
		'update.state.downloading': 'Downloading',
		'update.state.verifying': 'Verifying',
		'update.state.staging': 'Staging',
		'update.state.installing': 'Installing',
		'update.state.restarting': 'Restarting',
		'update.state.done': 'Done',
		'update.state.error': 'Error',

		// Settings Sections
		'settings.title': 'Zora Settings',
		'settings.sub': 'System preferences, access control, feeds, QoS, and tunnels',
		'settings.appearance': 'Appearance',
		'settings.appearance_full': 'Appearance & Polling',
		'settings.guard': 'Guard',
		'settings.guard_full': 'Access Control & Guard',
		'settings.feeds': 'Feeds',
		'settings.feeds_full': 'Blocklist Feeds',
		'settings.qos': 'QoS',
		'settings.qos_full': 'Traffic Shaping & QoS',
		'settings.wg': 'WireGuard',
		'settings.wg_full': 'WireGuard Endpoints',
		'settings.system': 'System',
		'settings.system_full': 'Selfcheck, Alerts & Backup',
		'settings.logs': 'Logs',
		'settings.logs_full': 'Events, Auth & Debug Logs',

		// Event Logs
		'logs.title': 'Logs',
		'logs.desc': 'Events, authentication, audit actions, and debug logs',
		'logs.debug_on': 'Debug: On',
		'logs.debug_off': 'Debug: Off',
		'logs.auto_on': 'Auto 5s',
		'logs.auto_off': 'Auto',
		'logs.export': 'Export',
		'logs.clear': 'Clear',
		'logs.search': 'Filter event, IP, user, keyword...',
		'logs.empty': 'No matching log entries',
		'logs.loading': 'Loading event logs...',
		'logs.src_all': 'All',
		'logs.src_auth': 'Auth',
		'logs.src_action': 'Action',
		'logs.src_daemon': 'Daemon',
		'logs.src_system': 'System',
		'logs.confirm_clear': 'Clear all event logs?',
		'logs.cleared': 'Event logs cleared',
		'logs.exported': 'Exported {count} log entries',

		// WAN Latency (wan_pulse)
		'wp.leg_cn': 'WAN Ping',
		'wp.leg_dns': 'DNS',
		'wp.leg_proxy': 'Proxy',
		'wp.leg_loss': 'Loss',
		'wp.dist_cn': 'WAN Ping',
		'wp.dist_cn_stat': 'Min/Avg/P95',
		'wp.dist_dns': 'DNS Avg/Max',
		'wp.dist_proxy': 'Proxy Avg/Max',
		'wp.dist_drops': '12m ΔDrops',
		'wp.grade_stable': 'Stable',
		'wp.grade_jitter': 'Jitter',
		'wp.grade_degraded': 'Degraded',
		'wp.no_ip_changes': 'No IP changes',
		'wp.ip_rotated': '{kind} @ {time}',
		'wp.avg_guide': 'Avg {val} ms',

		// Device Inspector Tabs & Per-Device App Usage (Screen-Time)
		'insp.tab_overview': 'Overview',
		'insp.tab_apps': 'Apps',
		'da.range_today': 'Today',
		'da.range_yesterday': 'Yesterday',
		'da.range_week': '7d',
		'da.metric_bytes': 'Traffic',
		'da.metric_mins': 'Time',
		'da.now_active': 'Now Active',
		'da.hourly_title': '24h Activity',
		'da.share_title': 'App Share',
		'da.other': 'Other',
		'da.active_badge': 'Active',
		'da.block': 'Block App',
		'da.blocked': 'Blocked',
		'da.global_blocked': 'Global Block',
		'da.unblock': 'Unblock',
		'da.no_ip_block': 'No IP assigned; cannot block app',
		'da.empty': 'No recognized app usage in this period',
		'da.load_failed': 'Failed to load app usage',
		'da.toast_blocked': 'Blocked {app}',
		'da.toast_unblocked': 'Unblocked {app}',
		'da.toast_failed': 'Action failed: {msg}',
		'da.total_time': 'Active Time',
		'da.total_traffic': 'App Traffic',
		'da.less_1m': '<1m',
		'da.sched_always': 'Always',
		'da.sched_timed': 'Scheduled',
		'da.sched_daily': 'Daily',
		'da.sched_weekdays': 'Weekdays',
		'da.sched_weekends': 'Weekends',
		'da.sched_title': 'Schedule',
		'da.sched_blocking': 'Blocking',
		'da.sched_waiting': 'Waiting',
		'da.sched_save': 'Save',
		'da.sched_cancel': 'Cancel',
		'da.sched_invalid': 'Start and end must differ; pick at least one day',
		'da.toast_scheduled': 'Updated schedule for {app}',
		'da.day_1': 'M',
		'da.day_2': 'T',
		'da.day_3': 'W',
		'da.day_4': 'T',
		'da.day_5': 'F',
		'da.day_6': 'S',
		'da.day_7': 'S',
		'apps.mode_app': 'By App',
		'apps.mode_device': 'By Device',
		'apps.no_devices': 'No device breakdown',
		'apps.dev_count': '{n} clients',

		// Domain Allowlist
		'dom.allow': 'Allow',
		'dom.allow_title': 'Permanently allow {domain} (bypasses all blocklist feeds)',
		'dom.allowlist_title': 'Allowlist',
		'dom.allowlist_hint': 'Allowed domains bypass all blocklist feeds and stay unblocked across refreshes',
		'dom.allow_placeholder': 'Domain to allow (e.g. t.co)',
		'dom.allow_add': 'Allow',
		'dom.allow_empty': 'No allowed domains',
		'dom.toast_allowed': 'Allowed domain {domain}',
		'dom.toast_allow_failed': 'Allow domain failed: {msg}',
		'dom.toast_allow_removed': 'Removed {domain} from allowlist',
		'dom.toast_allow_del_failed': 'Remove from allowlist failed: {msg}',

		// Device & App Icon Picker
		'icon.change': 'Change icon',
		'icon.auto': 'Auto-detect',
		'icon.saved': 'Icon updated',
		'icon.grp.apple': 'Apple',
		'icon.grp.homelab': 'Homelab & Services',
		'icon.grp.media': 'Network & Media',
		'icon.grp.iot': 'Smart Home & IoT',

		// App & Device×App Endpoints Inspector
		'ep.tab_devices': 'Devices',
		'ep.tab_endpoints': 'Domains & IPs',
		'ep.back': 'Back',
		'ep.live': 'Live',
		'ep.direct': 'Direct',
		'ep.proxy': 'Proxy',
		'ep.mix': 'Mix',
		'ep.hits': '{n} hits',
		'ep.copy': 'Copy',
		'ep.copied': 'Copied',
		'ep.block': 'Block',
		'ep.allow': 'Allow',
		'ep.empty': 'No endpoints captured yet today (updates every 10s)',
		'ep.ref_title': 'Signatures & Learned IPs',
		'ep.ref_sigs': 'Signatures',
		'ep.ref_ips': 'Learned IPs',
		'ep.dev_detail': 'Device Overview',
		'ep.total': 'Total',
		'ep.count': 'Targets',
		'ep.ep_count': '{n} targets',
		'ep.load_failed': 'Failed to load endpoints',
		'ep.dev_list_empty': 'No devices used this app today',
		'ep.toast_blocked': 'Blocked domain {domain}',
		'ep.toast_block_failed': 'Block domain failed: {msg}',

		// Topology Map Zoom & Pan Controls
		'pm.zoom_in': 'Zoom in',
		'pm.zoom_out': 'Zoom out',
		'pm.box_zoom': 'Box zoom (or Shift+drag)',
		'pm.reset_view': 'Reset view'
	}
};

function normalizeLang(lang) {
	if (!lang) return null;
	var s = String(lang).trim().toLowerCase();
	if (s === 'en' || s.indexOf('en-') === 0 || s.indexOf('en_') === 0) return 'en';
	if (s === 'zh' || s.indexOf('zh-') === 0 || s.indexOf('zh_') === 0) return 'zh';
	return null;
}

function normalizeLangPref(v) {
	if (!v) return 'auto';
	var s = String(v).trim().toLowerCase();
	if (s === 'auto') return 'auto';
	return normalizeLang(s) || 'auto';
}

function resolveSystemLang() {
	var raw = '';
	if (typeof document !== 'undefined') {
		if (document.documentElement) {
			raw = String(document.documentElement.getAttribute('data-luci-lang') || '').trim();
		}
		if ((!raw || raw.toLowerCase() === 'auto') && document.body && document.body.className) {
			var m = String(document.body.className).match(/\blang_([a-z0-9_-]+)/i);
			if (m && m[1]) raw = m[1].trim();
		}
	}
	if ((!raw || raw.toLowerCase() === 'auto') && typeof window !== 'undefined' && window.L && window.L.env && window.L.env.lang) {
		raw = String(window.L.env.lang).trim();
	}
	if (raw && raw.toLowerCase() !== 'auto') {
		return /^zh/i.test(raw) ? 'zh' : 'en';
	}
	if (typeof navigator !== 'undefined') {
		var nav = String(navigator.language || navigator.userLanguage || '').trim();
		if (nav) return /^zh/i.test(nav) ? 'zh' : 'en';
	}
	return 'zh';
}

function getLangPref() {
	try {
		var saved = localStorage.getItem(STORAGE_KEY);
		if (saved != null && saved !== '') return normalizeLangPref(saved);
	} catch (e) {}

	if (typeof document !== 'undefined' && document.documentElement) {
		var attr = document.documentElement.getAttribute('data-zora-lang-pref');
		if (attr) return normalizeLangPref(attr);
	}

	return 'auto';
}

function getLang() {
	var pref = getLangPref();
	if (pref === 'zh' || pref === 'en') return pref;
	return resolveSystemLang();
}

function applyDomLang(resolved, pref) {
	var r = (resolved === 'en') ? 'en' : 'zh';
	var p = normalizeLangPref(pref != null ? pref : getLangPref());
	if (typeof document !== 'undefined' && document.documentElement) {
		document.documentElement.setAttribute('data-zora-lang-pref', p);
		document.documentElement.setAttribute('data-zora-lang', r);
		document.documentElement.lang = (r === 'en' ? 'en' : 'zh-CN');
	}
}

function setLang(v, skipEvent) {
	var pref = normalizeLangPref(v);
	var resolved = (pref === 'auto') ? resolveSystemLang() : pref;
	try {
		localStorage.setItem(STORAGE_KEY, pref);
	} catch (e) {}
	applyDomLang(resolved, pref);
	if (!skipEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try {
			window.dispatchEvent(new CustomEvent('zora:lang-changed', { detail: { lang: resolved, pref: pref } }));
		} catch (e) {}
	}
	return resolved;
}

function toggleLang() {
	return setLang(getLang() === 'en' ? 'zh' : 'en');
}

function isEn() {
	return getLang() === 'en';
}

function t(key, vars) {
	var lang = getLang();
	var table = DICT[lang] || DICT.zh;
	var str = (table && Object.prototype.hasOwnProperty.call(table, key))
		? table[key]
		: (Object.prototype.hasOwnProperty.call(DICT.zh, key) ? DICT.zh[key] : String(key));
	if (vars && typeof vars === 'object') {
		str = String(str).replace(/\{([a-zA-Z0-9_]+)\}/g, function(full, name) {
			return Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null
				? String(vars[name])
				: full;
		});
	}
	return str;
}

applyDomLang(getLang(), getLangPref());

var api = {
	STORAGE_KEY: STORAGE_KEY,
	DICT: DICT,
	normalizeLangPref: normalizeLangPref,
	resolveSystemLang: resolveSystemLang,
	getLangPref: getLangPref,
	setLangPref: setLang,
	getLang: getLang,
	setLang: setLang,
	toggleLang: toggleLang,
	isEn: isEn,
	t: t
};

if (typeof window !== 'undefined') {
	window.ZoraI18n = api;
}

return baseclass.extend(api);
