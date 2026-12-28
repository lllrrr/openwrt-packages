'use strict';
'require baseclass';

var STORAGE_KEY = 'zora_lang';

// Paired [zh, en] catalog guarantees 100% key symmetry between DICT.zh and DICT.en
var PAIRS = {
	// 14 Card Titles
	'card.clients.title': ['终端', 'Clients'],
	'card.orb.title': ['网关', 'Gateway'],
	'card.live_chart.title': ['实时', 'Real-Time'],
	'card.proxy_map.title': ['拓扑', 'Topology'],
	'card.device_timeline.title': ['动态', 'Activity'],
	'card.trend.title': ['历史', 'History'],
	'card.wan_pulse.title': ['延迟', 'Latency'],
	'card.apps.title': ['应用', 'Apps'],
	'card.live_flows.title': ['连接', 'Flows'],
	'card.autodirect.title': ['直连', 'Direct'],
	'card.events.title': ['安全', 'Security'],
	'card.dns_radar.title': ['域名', 'Domains'],
	'card.groups_curfew.title': ['宵禁', 'Curfew'],
	'card.qos.title': ['队列', 'QoS'],

	// 14 Card Badges
	'card.clients.badge': ['4-Way · 终端管控', '4-Way · Control'],
	'card.orb.badge': ['网关 · 服务状态', 'Host · Services'],
	'card.live_chart.badge': ['对称波形', 'Mirrored'],
	'card.proxy_map.badge': ['拓扑 · 账本 · WG', 'Map · Ledger · WG'],
	'card.device_timeline.badge': ['24h 状态', '24h State'],
	'card.trend.badge': ['4-Way · 趋势', '4-Way · Totals'],
	'card.wan_pulse.badge': ['RTT · 抖动 · 丢包', 'RTT · Jitter · Loss'],
	'card.apps.badge': ['AppID · DSCP', 'AppID · DSCP'],
	'card.live_flows.badge': ['逐流分析', 'Per-Flow'],
	'card.autodirect.badge': ['AutoDirect', 'AutoDirect'],
	'card.events.badge': ['准入 · 拦截 · 审计', 'Sync · Inbox · Audit'],
	'card.dns_radar.badge': ['Dnsmasq · 学习池', 'Dnsmasq · Pool'],
	'card.groups_curfew.badge': ['分组 · 宵禁', 'Groups · Curfew'],
	'card.qos.badge': ['HFSC · CAKE', 'HFSC · CAKE'],

	// 14 Card Descriptions
	'card.clients.desc': ['全局直连与代理分流比例，以及 LAN 终端实时速率、限速与阻断控制', 'Global direct/proxy split and per-client live rates, throttling, and blocking'],
	'card.orb.desc': ['网关硬件规格、CPU/内存/连接数负载、WAN/LAN 服务矩阵及快捷开关', 'Gateway hardware specs, CPU/memory/conntrack load, service status, and quick controls'],
	'card.live_chart.desc': ['上传与下载对称实时吞吐波形，支持四路分层、单位切换与游标回看', 'Mirrored real-time throughput waveform with 4-way split, unit toggle, and cursor scrub'],
	'card.proxy_map.desc': ['路由器 WAN、反代/WireGuard 节点、全球代理流向与节点倍率账本', 'WAN egress, reverse proxy/WireGuard endpoints, global flow map, and node ledger'],
	'card.device_timeline.desc': ['按 15 分钟粒度记录全网终端过去 24 小时的在线、活跃与离线变更', '15-minute resolution log of client online, active, and offline transitions over 24h'],
	'card.trend.desc': ['按日、周、月或自定义区间统计直连与代理堆叠流量趋势', 'Stacked direct and proxy traffic totals across daily, weekly, monthly, or custom ranges'],
	'card.wan_pulse.desc': ['宽带延迟、DNS 耗时、代理解析延迟、抖动峰值与 QoS 1:11 丢包', 'WAN Ping, DNS latency, proxy resolve time, jitter peak, and QoS 1:11 drop counter'],
	'card.apps.desc': ['今日或 7 天应用识别流量排行、占比及 DSCP 标记状态', 'Today and 7-day AppID traffic ranking, share bars, and DSCP marking status'],
	'card.live_flows.desc': ['实时四元组连接列表，支持冻结快照、拦截域名/IP 或添加应用特征', 'Live 4-tuple connection list with snapshot freeze, domain/IP blocking, and AppID tagging'],
	'card.autodirect.desc': ['捕获落入 Final 兜底组的疑似直连域名，支持加入直连优先或忽略', 'Captures likely domestic domains hitting the Final fallback for direct promotion or ignore'],
	'card.events.desc': ['内核集合同步状态、新设备准入收件箱、24h 攻击来源与拦截审计日志', 'Kernel set sync status, unknown device inbox, 24h attack sources, and block audit log'],
	'card.dns_radar.desc': ['拦截域名命中排行、被动 DNS 国内解析样本与 DNSSEC 状态', 'Blocked domain hit ranking, passive domestic DNS samples, and DNSSEC status'],
	'card.groups_curfew.desc': ['按设备分组执行宵禁管控，支持永久断网、定时断网策略与端口模板', 'Enforce per-group curfews with permanent block, scheduled cutoff profiles, and port rules'],
	'card.qos.desc': ['5 级 HFSC/CAKE 队列统计、活跃流 DSCP 分布与直连标记命中明细', '5-tier HFSC/CAKE queue stats, active DSCP distribution, and direct marking hits'],

	// Navigation, Dock & Command Palette
	'nav.dashboard': ['总览', 'Overview'],
	'nav.layout': ['编排', 'Layout'],
	'nav.layout_title': ['编排仪表盘布局', 'Edit dashboard layout'],
	'nav.settings': ['设置', 'Settings'],
	'nav.search': ['搜索', 'Search'],
	'nav.cmd_title': ['命令面板 (Ctrl/Cmd+K)', 'Command Palette (Ctrl/Cmd+K)'],
	'nav.theme_light': ['浅色', 'Light'],
	'nav.theme_dark': ['深色', 'Dark'],
	'nav.theme_auto': ['自动', 'Auto'],
	'nav.theme_cycle': ['切换主题外观 (自动 / 浅色 / 深色)', 'Cycle theme (Auto / Light / Dark)'],
	'nav.lang_toggle': ['切换语言 (中文 / English)', 'Switch language (中文 / English)'],
	'nav.logout': ['退出登录', 'Log Out'],
	'dock.overview': ['总览', 'Overview'],
	'dock.layout': ['编排', 'Layout'],
	'dock.system': ['系统', 'System'],
	'dock.menu': ['菜单', 'Menu'],
	'cmd.placeholder': ['输入页面名称、模块或设置项...', 'Search pages, views, or settings...'],
	'cmd.empty': ['无匹配项', 'No matching results'],
	'cmd.group_views': ['Zora 视图与设置', 'Zora Views & Settings'],
	'cmd.close': ['关闭', 'Close'],
	'cmd.menu_title': ['系统全部菜单', 'System Menu'],
	'cmd.menu_sub': ['按分类浏览或过滤所有 OpenWrt 页面', 'Browse or filter all OpenWrt pages by category'],
	'cmd.menu_filter': ['过滤菜单名称或路径...', 'Filter menu name or path...'],
	'cmd.cat_all': ['全部', 'All'],

	// Time Ranges
	'range.today': ['今天', 'Today'],
	'range.yesterday': ['昨天', 'Yesterday'],
	'range.week': ['本周', 'This Week'],
	'range.month': ['本月', 'This Month'],
	'range.custom': ['自定义', 'Custom'],
	'range.7d': ['7天', '7 Days'],
	'range.start': ['开始时间', 'Start'],
	'range.end': ['结束时间', 'End'],
	'range.apply': ['应用区间', 'Apply'],

	// Common Status & Actions
	'common.online': ['在线', 'Online'],
	'common.offline': ['离线', 'Offline'],
	'common.direct': ['直连', 'Direct'],
	'common.proxy': ['代理', 'Proxy'],
	'common.live': ['实时', 'Live'],
	'common.paused': ['已暂停', 'Paused'],
	'common.all': ['全部', 'All'],
	'common.close': ['关闭', 'Close'],
	'common.delete': ['删除', 'Delete'],
	'common.copy': ['复制', 'Copy'],
	'common.copy_item': ['已复制 {name}', 'Copied {name}'],
	'common.healthy': ['正常', 'Healthy'],
	'common.drift': ['漂移', 'Drift'],
	'common.lockdown': ['隔离', 'Lockdown'],
	'common.refresh': ['刷新', 'Refresh'],
	'common.loading': ['加载中...', 'Loading...'],
	'common.probing': ['探测中', 'Probing'],
	'common.enable': ['启用', 'Enable'],
	'common.disable': ['停用', 'Disable'],
	'common.enabled': ['已启用', 'Enabled'],
	'common.disabled': ['已停用', 'Disabled'],
	'common.limited': ['限速', 'Limited'],
	'common.edit': ['编辑', 'Edit'],
	'common.total': ['总计', 'Total'],

	// Studio & Wallpaper
	'studio.editing_title': ['正在编排 Bento 布局', 'Editing Bento Layout'],
	'studio.editing_sub': ['拖动卡片排序，拖拽右下角或点击尺寸胶囊调整宽高', 'Drag cards to reorder, resize from corner or use size pills'],
	'studio.widget_library': ['模块库 ({count})', 'Widgets ({count})'],
	'studio.reset_layout': ['恢复默认', 'Reset Default'],
	'studio.done_editing': ['完成编排', 'Done'],
	'studio.appearance_title': ['外观与轮询', 'Appearance & Polling'],
	'studio.theme_mode': ['界面模式', 'Theme Mode'],
	'studio.poll_interval': ['实时轮询间隔', 'Real-Time Poll Interval'],
	'studio.slow_poll_interval': ['概览卡片刷新', 'Dashboard Slow Refresh'],
	'studio.dns_poll_interval': ['DNS 雷达刷新', 'DNS Radar Refresh'],
	'studio.history_poll_interval': ['历史流量曲线刷新', 'History Chart Refresh'],
	'studio.site_probe_interval': ['8 站点延迟探测', '8-Site Latency Probe'],
	'studio.evlog_poll_interval': ['事件日志自动刷新', 'Event Log Auto-Refresh'],
	'studio.poll_off': ['关闭', 'Off'],
	'wallpaper.label': ['背景壁纸', 'Wallpaper'],
	'wallpaper.bing': ['必应每日', 'Bing Daily'],
	'wallpaper.solid': ['纯净画布', 'Solid'],
	'wallpaper.custom': ['自定义', 'Custom'],
	'wallpaper.refresh': ['刷新壁纸', 'Refresh'],
	'wallpaper.updated': ['必应壁纸已更新', 'Wallpaper updated'],
	'wallpaper.failed': ['壁纸拉取失败', 'Wallpaper refresh failed'],
	'wallpaper.upload': ['上传本地图片', 'Upload Image'],
	'wallpaper.uploading': ['上传中…', 'Uploading…'],
	'wallpaper.uploaded': ['自定义壁纸已保存', 'Custom wallpaper saved'],
	'wallpaper.upload_failed': ['图片上传失败', 'Upload failed'],
	'wallpaper.url_placeholder': ['或输入图片链接 https://...', 'Or paste image URL https://...'],
	'wallpaper.url_apply': ['应用链接', 'Apply URL'],
	'wallpaper.url_invalid': ['请输入有效的 https:// 或 /luci-static/ 图片链接', 'Enter a valid https:// or /luci-static/ image URL'],
	'wallpaper.url_applied': ['已应用自定义壁纸链接', 'Custom wallpaper URL applied'],
	'wallpaper.clear': ['清除', 'Clear'],
	'wallpaper.cleared': ['已清除自定义壁纸', 'Custom wallpaper cleared'],

	// Update Modal & Progress States
	'update.check': ['检查更新', 'Check Updates'],
	'update.checking': ['正在检查更新...', 'Checking for updates...'],
	'update.available': ['发现新版本', 'Update Available'],
	'update.now': ['立即更新', 'Update Now'],
	'update.uptodate': ['已是最新', 'Up to Date'],
	'update.modal_title': ['Zora 在线更新', 'Zora Software Update'],
	'update.current_ver': ['当前版本', 'Current'],
	'update.latest_ver': ['最新版本', 'Latest'],
	'update.release_notes': ['更新说明', 'Release Notes'],
	'update.confirm_hint': ['更新将保留 /etc/zora 配置并自动重载服务，LAN 连接不会中断。', 'Preserves /etc/zora config and reloads services without interrupting LAN.'],
	'update.downloading': ['正在下载安装包 ({pct}%)...', 'Downloading package ({pct}%)...'],
	'update.verifying': ['正在校验文件哈希...', 'Verifying package checksum...'],
	'update.staging': ['正在解压并准备文件...', 'Staging update files...'],
	'update.installing': ['正在写入系统文件...', 'Installing system files...'],
	'update.restarting': ['正在重载服务...', 'Reloading services...'],
	'update.done': ['更新完成，即将刷新页面', 'Update complete, reloading page'],
	'update.error': ['更新失败：{msg}', 'Update failed: {msg}'],
	'update.state.downloading': ['下载中', 'Downloading'],
	'update.state.verifying': ['校验中', 'Verifying'],
	'update.state.staging': ['准备中', 'Staging'],
	'update.state.installing': ['安装中', 'Installing'],
	'update.state.restarting': ['重载中', 'Restarting'],
	'update.state.done': ['已完成', 'Done'],
	'update.state.error': ['失败', 'Error'],

	// Settings Sections & Event Logs
	'settings.appearance': ['外观', 'Appearance'],
	'settings.appearance_full': ['外观与轮询', 'Appearance & Polling'],
	'settings.guard': ['防护', 'Guard'],
	'settings.guard_full': ['访问控制与防护', 'Access Control & Guard'],
	'settings.feeds': ['订阅', 'Feeds'],
	'settings.feeds_full': ['规则、扩展包与归属地库', 'Rules, Packs & GeoIP DB'],
	'settings.qos': ['流控', 'QoS'],
	'settings.qos_full': ['分流与 QoS 优先', 'Traffic Shaping & QoS'],
	'settings.wg': ['隧道', 'Tunnel'],
	'settings.wg_full': ['隧道与入站 (WireGuard)', 'Tunnels & Ingress (WireGuard)'],
	'settings.notify': ['通知', 'Alerts'],
	'settings.notify_full': ['通知、日报与自动巡检', 'Alerts, Digest & Auto-Direct'],
	'settings.system': ['系统', 'System'],
	'settings.system_full': ['更新、自检、模块与存储', 'Updates, Selfcheck, Modules & Storage'],
	'settings.logs': ['日志', 'Logs'],
	'settings.logs_full': ['事件、登录与调试日志', 'Events, Auth & Debug Logs'],
	'logs.title': ['日志中心', 'Logs'],
	'logs.desc': ['系统事件、登录审计、操作记录与调试日志', 'Events, authentication, audit actions, and debug logs'],
	'logs.debug_on': ['Debug: 开', 'Debug: On'],
	'logs.debug_off': ['Debug: 关', 'Debug: Off'],
	'logs.auto_on': ['自动刷新 {sec}s', 'Auto {sec}s'],
	'logs.auto_off': ['自动刷新', 'Auto'],
	'logs.export': ['导出', 'Export'],
	'logs.clear': ['清空', 'Clear'],
	'logs.search': ['过滤事件、IP、用户、关键字...', 'Filter event, IP, user, keyword...'],
	'logs.empty': ['当前筛选条件下暂无日志', 'No matching log entries'],
	'logs.loading': ['正在加载事件日志...', 'Loading event logs...'],
	'logs.src_all': ['全部', 'All'],
	'logs.src_auth': ['登录', 'Auth'],
	'logs.src_action': ['操作', 'Action'],
	'logs.src_daemon': ['守护', 'Daemon'],
	'logs.src_system': ['系统', 'System'],
	'logs.confirm_clear': ['确认清空全部事件日志？', 'Clear all event logs?'],
	'logs.cleared': ['事件日志已清空', 'Event logs cleared'],
	'logs.exported': ['已导出 {count} 条日志', 'Exported {count} log entries'],
	'logs.tab_events': ['系统事件', 'Event Log'],
	'logs.tab_dns': ['DNS 查询日志', 'DNS Query Log'],
	'logs.tab_flows': ['连接流日志', 'Flow History'],
	'logs.open_dns_log': ['完整日志 →', 'Query Log →'],
	'logs.open_flow_log': ['历史流日志 →', 'Flow Log →'],
	'logs.dns_title': ['DNS 查询日志', 'DNS Query Log'],
	'logs.dns_desc': ['按时间倒序记录局域网全部 DNS 解析与广告拦截决策，支持即时检索与筛选', 'Reverse-chronological log of all LAN DNS queries and block decisions with instant search & filters'],
	'logs.dns_search': ['搜索域名、客户端 IP/名称、应答 IP...', 'Search domain, client IP/name, answer IP...'],
	'logs.dns_stat_total': ['记录数', 'Logged'],
	'logs.dns_stat_blocked': ['已拦截', 'Blocked'],
	'logs.dns_stat_allowed': ['已放行', 'Allowed'],
	'logs.dns_stat_nxdomain': ['NXDOMAIN', 'NXDOMAIN'],
	'logs.dns_stat_error': ['错误', 'Error'],
	'logs.dns_status_all': ['全部', 'All'],
	'logs.dns_status_blocked': ['已拦截', 'Blocked'],
	'logs.dns_status_allowed': ['已放行', 'Allowed'],
	'logs.dns_status_nxdomain': ['NXDOMAIN', 'NXDOMAIN'],
	'logs.dns_status_error': ['错误', 'Error'],
	'logs.dns_qtype_all': ['全部类型', 'All Types'],
	'logs.dns_col_time': ['时间', 'Time'],
	'logs.dns_col_client': ['客户端', 'Client'],
	'logs.dns_col_domain': ['查询域名', 'Domain'],
	'logs.dns_col_type': ['类型', 'Type'],
	'logs.dns_col_status': ['状态', 'Status'],
	'logs.dns_col_answers': ['应答结果', 'Answers'],
	'logs.dns_loading': ['正在加载 DNS 查询日志...', 'Loading DNS query log...'],
	'logs.dns_empty': ['当前筛选条件下暂无 DNS 查询记录', 'No DNS queries matching current filters'],
	'logs.flow_title': ['连接流历史日志', 'Flow History'],
	'logs.flow_desc': ['按结束时间倒序记录已完成的连接四元组、所属应用、代理/直连路由与收发流量', 'Reverse-chronological log of completed flows with app, proxy/direct route, and traffic'],
	'logs.flow_search': ['搜索域名、目标 IP、客户端、应用、策略组或节点...', 'Search domain, dst IP, client, app, outbound, node...'],
	'logs.flow_stat_total': ['记录数', 'Logged'],
	'logs.flow_stat_proxy': ['代理连接', 'Proxy'],
	'logs.flow_stat_direct': ['直连连接', 'Direct'],
	'logs.flow_stat_bytes': ['累计流量', 'Total Traffic'],
	'logs.flow_mode_all': ['全部', 'All'],
	'logs.flow_mode_proxy': ['代理', 'Proxy'],
	'logs.flow_mode_direct': ['直连', 'Direct'],
	'logs.flow_col_time': ['时间 / 时长', 'Time / Dur'],
	'logs.flow_col_client': ['客户端', 'Client'],
	'logs.flow_col_target': ['目标地址', 'Target'],
	'logs.flow_col_app': ['应用', 'App'],
	'logs.flow_col_route': ['路由', 'Route'],
	'logs.flow_col_traffic': ['流量', 'Traffic'],
	'logs.flow_loading': ['正在加载连接流日志...', 'Loading flow history...'],
	'logs.flow_empty': ['当前筛选条件下暂无历史连接记录', 'No flow history matching current filters'],
	'logs.page_showing': ['显示第 {from}–{to} 条，共 {total} 条匹配', 'Showing {from}–{to} of {total}'],
	'logs.page_empty': ['共 0 条匹配', '0 matching entries'],
	'logs.page_prev': ['上一页', 'Prev'],
	'logs.page_next': ['下一页', 'Next'],
	'logs.retention_link': ['调整保留条数 →', 'Retention settings →'],
	'logs.copy_hint': ['点击复制', 'Click to copy'],
	'logs.copied': ['已复制 {val}', 'Copied {val}'],
	'logs.copy_failed': ['复制失败，请手动选择复制', 'Copy failed — please copy manually'],

	// WAN Latency (wan_pulse)
	'wp.leg_cn': ['宽带', 'WAN Ping'],
	'wp.leg_dns': ['DNS 耗时', 'DNS'],
	'wp.leg_proxy': ['代理', 'Proxy'],
	'wp.leg_loss': ['丢包', 'Loss'],
	'wp.dist_cn': ['宽带延迟', 'WAN Ping'],
	'wp.dist_cn_stat': ['最小/均/P95', 'Min/Avg/P95'],
	'wp.dist_dns': ['DNS 均/峰', 'DNS Avg/Max'],
	'wp.dist_proxy': ['代理 均/峰', 'Proxy Avg/Max'],
	'wp.dist_drops': ['12m 丢包增量', '12m ΔDrops'],
	'wp.grade_stable': ['稳定', 'Stable'],
	'wp.grade_jitter': ['波动', 'Jitter'],
	'wp.grade_degraded': ['降级', 'Degraded'],
	'wp.no_ip_changes': ['IP 稳定', 'IP Stable'],
	'wp.ip_rotated': ['上次换 IP {time}', 'IP changed {time}'],
	'wp.avg_guide': ['均值 {val} ms', 'Avg {val} ms'],

	// Device Inspector Tabs & Per-Device App Usage
	'insp.tab_overview': ['概览', 'Overview'],
	'insp.tab_apps': ['应用', 'Apps'],
	'insp.live_dn_tot': ['实时下行 · 累计 ', 'Live Dn · Total '],
	'insp.live_up_tot': ['实时上行 · 累计 ', 'Live Up · Total '],
	'insp.flows_title': ['活跃连接', 'Active Connections'],
	'insp.flows_expand': ['展开', 'Expand'],
	'insp.flows_collapse': ['收起', 'Collapse'],
	'insp.flows_pause': ['暂停', 'Pause'],
	'insp.flows_resume': ['继续', 'Resume'],
	'insp.flows_pause_tip': ['实时刷新中 · 点击暂停', 'Live · Click to pause'],
	'insp.flows_resume_tip': ['已暂停 · 点击继续刷新', 'Paused · Click to resume'],
	'insp.flows_empty': ['当前无活跃连接', 'No active connections'],
	'insp.flows_failed': ['连接信息加载失败', 'Failed to load connections'],
	'insp.flows_copy_tip': ['点击复制 {addr}', 'Click to copy {addr}'],
	'insp.flows_subtotal_tip': ['已列活跃连接速率小计: ↓ {dn} · ↑ {up}', 'Listed connections rate subtotal: ↓ {dn} · ↑ {up}'],
	'da.range_today': ['今天', 'Today'],
	'da.range_yesterday': ['昨天', 'Yesterday'],
	'da.range_week': ['7天', '7d'],
	'da.metric_bytes': ['按流量', 'Traffic'],
	'da.metric_mins': ['按时长', 'Time'],
	'da.now_active': ['正在使用', 'Now Active'],
	'da.hourly_title': ['24 小时分布', '24h Activity'],
	'da.share_title': ['应用占比', 'App Share'],
	'da.other': ['其他', 'Other'],
	'da.active_badge': ['活跃', 'Active'],
	'da.block': ['封禁', 'Block App'],
	'da.blocked': ['已封禁', 'Blocked'],
	'da.global_blocked': ['全局封禁', 'Global Block'],
	'da.unblock': ['解封', 'Unblock'],
	'da.no_ip_block': ['该设备暂无 IP，无法下发应用封禁', 'No IP assigned; cannot block app'],
	'da.empty': ['该时段暂无已识别的应用使用记录', 'No recognized app usage in this period'],
	'da.load_failed': ['应用使用数据加载失败', 'Failed to load app usage'],
	'da.toast_blocked': ['已封禁 {app}', 'Blocked {app}'],
	'da.toast_unblocked': ['已解封 {app}', 'Unblocked {app}'],
	'da.toast_failed': ['操作失败：{msg}', 'Action failed: {msg}'],
	'da.total_time': ['活跃时长', 'Active Time'],
	'da.total_traffic': ['应用流量', 'App Traffic'],
	'da.less_1m': ['<1m', '<1m'],
	'da.sched_always': ['全天', 'Always'],
	'da.sched_timed': ['定时', 'Scheduled'],
	'da.sched_daily': ['每天', 'Daily'],
	'da.sched_weekdays': ['工作日', 'Weekdays'],
	'da.sched_weekends': ['周末', 'Weekends'],
	'da.sched_title': ['定时封禁', 'Schedule'],
	'da.sched_blocking': ['封禁中', 'Blocking'],
	'da.sched_waiting': ['待生效', 'Waiting'],
	'da.sched_save': ['保存', 'Save'],
	'da.sched_cancel': ['取消', 'Cancel'],
	'da.sched_invalid': ['开始与结束时间不能相同，且至少选择一天', 'Start and end must differ; pick at least one day'],
	'da.toast_scheduled': ['已更新 {app} 定时封禁', 'Updated schedule for {app}'],
	'da.day_1': ['一', 'M'], 'da.day_2': ['二', 'T'], 'da.day_3': ['三', 'W'], 'da.day_4': ['四', 'T'],
	'da.day_5': ['五', 'F'], 'da.day_6': ['六', 'S'], 'da.day_7': ['日', 'S'],
	'apps.mode_app': ['按应用', 'By App'],
	'apps.mode_device': ['按设备', 'By Device'],
	'apps.dev_count': ['{n} 台设备', '{n} clients'],

	// Domain Allowlist
	'dom.allow': ['放行', 'Allow'],
	'dom.allow_title': ['永久放行 {domain}（免疫订阅刷新）', 'Permanently allow {domain} (bypasses all blocklist feeds)'],
	'dom.allowlist_title': ['放行白名单', 'Allowlist'],
	'dom.allowlist_hint': ['白名单域名永不被黑名单订阅拦截，刷新订阅不会重新拉黑', 'Allowed domains bypass all blocklist feeds and stay unblocked across refreshes'],
	'dom.allow_placeholder': ['输入放行域名 (如 t.co)', 'Domain to allow (e.g. t.co)'],
	'dom.allow_add': ['放行', 'Allow'],
	'dom.allow_empty': ['暂无放行域名', 'No allowed domains'],
	'dom.toast_allowed': ['已放行域名 {domain}', 'Allowed domain {domain}'],
	'dom.toast_allow_failed': ['放行域名失败: {msg}', 'Allow domain failed: {msg}'],
	'dom.toast_allow_removed': ['已移出放行白名单 {domain}', 'Removed {domain} from allowlist'],
	'dom.toast_allow_del_failed': ['移出放行失败: {msg}', 'Remove from allowlist failed: {msg}'],

	// Icon Picker
	'icon.change': ['更换图标', 'Change icon'],
	'icon.auto': ['自动识别', 'Auto-detect'],
	'icon.saved': ['图标已更新', 'Icon updated'],
	'icon.grp.apple': ['Apple 设备', 'Apple'],
	'icon.grp.homelab': ['服务器与服务', 'Homelab & Services'],
	'icon.grp.media': ['网络与影音', 'Network & Media'],
	'icon.grp.iot': ['全屋智能', 'Smart Home & IoT'],

	// Endpoints Inspector & Topology Zoom
	'ep.tab_devices': ['设备', 'Devices'],
	'ep.tab_endpoints': ['域名与 IP', 'Domains & IPs'],
	'ep.back': ['返回', 'Back'],
	'ep.live': ['活跃', 'Live'],
	'ep.direct': ['直连', 'Direct'],
	'ep.proxy': ['代理', 'Proxy'],
	'ep.mix': ['混合', 'Mix'],
	'ep.hits': ['{n} 次', '{n} hits'],
	'ep.copy': ['复制', 'Copy'],
	'ep.block': ['拦截', 'Block'],
	'ep.allow': ['放行', 'Allow'],
	'ep.empty': ['今日暂无域名命中记录（有新流量后约 10 秒自动采集）', 'No endpoints captured yet today (updates every 10s)'],
	'ep.ref_title': ['规则签名与已学习 IP', 'Signatures & Learned IPs'],
	'ep.ref_sigs': ['规则签名', 'Signatures'],
	'ep.ref_ips': ['已学习 IP', 'Learned IPs'],
	'ep.dev_detail': ['设备详情', 'Device Overview'],
	'ep.total': ['总流量', 'Total'],
	'ep.count': ['命中目标', 'Targets'],
	'ep.ep_count': ['{n} 个目标', '{n} targets'],
	'ep.load_failed': ['端点数据加载失败', 'Failed to load endpoints'],
	'ep.dev_list_empty': ['今日暂无设备使用该应用', 'No devices used this app today'],
	'ep.toast_blocked': ['已拦截域名 {domain}', 'Blocked domain {domain}'],
	'ep.toast_block_failed': ['拦截域名失败: {msg}', 'Block domain failed: {msg}'],
	'pm.zoom_in': ['放大', 'Zoom in'],
	'pm.zoom_out': ['缩小', 'Zoom out'],
	'pm.box_zoom': ['框选局部放大（或按住 Shift 拖框）', 'Box zoom (or Shift+drag)'],
	'pm.reset_view': ['重置视口', 'Reset view']
};

var DICT = { zh: {}, en: {} };
Object.keys(PAIRS).forEach(function(k) {
	DICT.zh[k] = PAIRS[k][0];
	DICT.en[k] = PAIRS[k][1];
});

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
	return s === 'auto' ? 'auto' : (normalizeLang(s) || 'auto');
}

function resolveSystemLang() {
	var raw = '';
	if (typeof document !== 'undefined') {
		if (document.documentElement) raw = String(document.documentElement.getAttribute('data-luci-lang') || '').trim();
		if ((!raw || raw.toLowerCase() === 'auto') && document.body && document.body.className) {
			var m = String(document.body.className).match(/\blang_([a-z0-9_-]+)/i);
			if (m && m[1]) raw = m[1].trim();
		}
	}
	if ((!raw || raw.toLowerCase() === 'auto') && typeof window !== 'undefined' && window.L && window.L.env && window.L.env.lang)
		raw = String(window.L.env.lang).trim();
	if (raw && raw.toLowerCase() !== 'auto') return /^zh/i.test(raw) ? 'zh' : 'en';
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
	return (pref === 'zh' || pref === 'en') ? pref : resolveSystemLang();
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
	try { localStorage.setItem(STORAGE_KEY, pref); } catch (e) {}
	applyDomLang(resolved, pref);
	if (!skipEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:lang-changed', { detail: { lang: resolved, pref: pref } })); } catch (e) {}
	}
	return resolved;
}

function toggleLang() { return setLang(getLang() === 'en' ? 'zh' : 'en'); }
function isEn() { return getLang() === 'en'; }

function t(key, vars) {
	var table = DICT[getLang()] || DICT.zh;
	var str = (table && Object.prototype.hasOwnProperty.call(table, key))
		? table[key]
		: (Object.prototype.hasOwnProperty.call(DICT.zh, key) ? DICT.zh[key] : String(key));
	if (vars && typeof vars === 'object') {
		str = String(str).replace(/\{([a-zA-Z0-9_]+)\}/g, function(full, name) {
			return Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : full;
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

if (typeof window !== 'undefined') window.ZoraI18n = api;

return baseclass.extend(api);
