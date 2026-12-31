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
	'card.autodirect.title': ['自动直连', 'Auto-Direct'],
	'card.events.title': ['安全', 'Security'],
	'card.dns_radar.title': ['域名', 'Domains'],
	'card.groups_curfew.title': ['宵禁', 'Curfew'],
	'card.qos.title': ['队列', 'QoS'],
	'card.aps.title': ['无线', 'APs'],

	// 14 Card Badges
	'card.clients.badge': ['分流 / 终端管控', 'Split / Control'],
	'card.orb.badge': ['网关 / 服务状态', 'Host / Services'],
	'card.live_chart.badge': ['对称波形', 'Mirrored'],
	'card.proxy_map.badge': ['拓扑 / 账本 / WG', 'Map / Ledger / WG'],
	'card.device_timeline.badge': ['24h 状态', '24h State'],
	'card.trend.badge': ['分流 / 趋势', 'Split / Totals'],
	'card.wan_pulse.badge': ['延迟 / 抖动 / 丢包', 'Latency / Jitter / Loss'],
	'card.apps.badge': ['AppID / DSCP', 'AppID / DSCP'],
	'card.live_flows.badge': ['逐流分析', 'Per-Flow'],
	'card.autodirect.badge': ['自动直连', 'Auto-Direct'],
	'card.events.badge': ['准入 / 拦截 / 审计', 'Sync / Inbox / Audit'],
	'card.dns_radar.badge': ['Dnsmasq / 学习池', 'Dnsmasq / Pool'],
	'card.groups_curfew.badge': ['分组 / 宵禁', 'Groups / Curfew'],
	'card.qos.badge': ['HFSC / CAKE', 'HFSC / CAKE'],
	'card.aps.badge': ['L2 · AP SSH', 'L2 · AP SSH'],

	// 14 Card Descriptions
	'card.clients.desc': ['全局直连与代理分流比例，以及 LAN 终端实时速率、限速与阻断控制', 'Global direct/proxy split and per-client live rates, throttling, and blocking'],
	'card.orb.desc': ['网关硬件规格、CPU/内存/连接数负载、WAN/LAN 服务矩阵及快捷开关', 'Gateway hardware specs, CPU/memory/conntrack load, service status, and quick controls'],
	'orb.live_tag_title': ['网关数据刷新间隔（跟随「概览卡片刷新」设置）', 'Gateway refresh cadence (follows Dashboard Slow Refresh)'],
	'card.live_chart.desc': ['上传与下载对称实时吞吐波形，支持全部/代理/直连切换、单位切换与游标回看', 'Mirrored real-time throughput waveform with All/Proxy/Direct toggle, unit toggle, and cursor scrub'],
	'card.proxy_map.desc': ['路由器 WAN、反代/WireGuard 节点、全球代理流向与节点倍率账本', 'WAN egress, reverse proxy/WireGuard endpoints, global flow map, and node ledger'],
	'card.device_timeline.desc': ['展示全网终端留存的上下线变更记录与近 24 小时状态统计', 'Retained client join/leave transitions and rolling 24h status summary'],
	'card.trend.desc': ['按日、周、月或自定义区间统计直连与代理堆叠流量趋势', 'Stacked direct and proxy traffic totals across daily, weekly, monthly, or custom ranges'],
	'card.wan_pulse.desc': ['宽带延迟、DNS 耗时、代理解析延迟、抖动峰值与 QoS 1:11 丢包', 'WAN Ping, DNS latency, proxy resolve time, jitter peak, and QoS 1:11 drop counter'],
	'card.apps.desc': ['今日或 7 天应用识别流量排行、占比及 DSCP 标记状态', 'Today and 7-day AppID traffic ranking, share bars, and DSCP marking status'],
	'card.live_flows.desc': ['实时四元组连接列表，支持冻结快照、拦截域名/IP 或添加应用特征', 'Live 4-tuple connection list with snapshot freeze, domain/IP blocking, and AppID tagging'],
	'card.autodirect.desc': ['自动检测掉入兜底代理的域名，可直连的切到直连', 'Patrols fallback-proxied domains and routes reachable ones direct'],
	'card.events.desc': ['内核集合同步状态、新设备准入收件箱、24h 攻击来源与拦截审计日志', 'Kernel set sync status, unknown device inbox, 24h attack sources, and block audit log'],
	'card.dns_radar.desc': ['拦截域名命中排行、被动 DNS 国内解析样本与 DNSSEC 状态', 'Blocked domain hit ranking, passive domestic DNS samples, and DNSSEC status'],
	'card.groups_curfew.desc': ['按设备分组执行宵禁管控，支持永久断网、定时断网策略与端口模板', 'Enforce per-group curfews with permanent block, scheduled cutoff profiles, and port rules'],
	'card.qos.desc': ['5 级 HFSC/CAKE 队列统计、活跃流 DSCP 分布与直连标记命中明细', '5-tier HFSC/CAKE queue stats, active DSCP distribution, and direct marking hits'],
	'card.aps.desc': ['无线接入点健康、射频、MLO 与在线终端状态（需启用 zora.ap.ssh 模块）', 'Access point health, radios, MLO, and connected Wi-Fi clients (requires zora.ap.ssh module)'],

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
	'range.all': ['全部', 'All Time'],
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
	'common.sync': ['刷新', 'sync'],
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
	'studio.editing_title': ['正在编排布局', 'Editing Layout'],
	'studio.editing_sub': ['拖动卡片排序，拖拽右下角或点击尺寸胶囊调整宽高', 'Drag cards to reorder, resize from corner or use size pills'],
	'studio.widget_library': ['模块库 ({count})', 'Widgets ({count})'],
	'studio.reset_layout': ['恢复默认', 'Reset Default'],
	'studio.done_editing': ['完成编排', 'Done'],
	'studio.appearance_title': ['外观与轮询', 'Appearance & Polling'],
	'studio.theme_mode': ['界面模式', 'Theme Mode'],
	'studio.poll_interval': ['实时刷新间隔', 'Real-Time Refresh Interval'],
	'studio.poll_hint': ['1 秒仅在有活跃页面订阅时按需采样，后台空闲自动回落 2 秒；v3 模式固定 2 秒', '1s samples on demand only while an active page subscribes, falling back to 2s when idle; v3 mode is fixed at 2s'],
	'studio.poll_1s_requires_v4': ['1 秒采样需 v4 zorad，已降级为 2 秒', '1s sampling requires v4 zorad; using 2s'],
	'studio.slow_poll_interval': ['概览卡片刷新', 'Dashboard Slow Refresh'],
	'studio.dns_poll_interval': ['DNS 雷达刷新', 'DNS Radar Refresh'],
	'studio.history_poll_interval': ['历史流量曲线刷新', 'History Chart Refresh'],
	'studio.site_probe_interval': ['站点延迟探测', 'Site Latency Probe'],
	'studio.evlog_poll_interval': ['事件日志自动刷新', 'Event Log Auto-Refresh'],
	'studio.poll_off': ['关闭', 'Off'],
	'surface.label': ['界面材质', 'Surface Style'],
	'surface.flat': ['简洁', 'Flat'],
	'surface.liquid': ['液态玻璃', 'Liquid Glass'],
	'surface.hint': ['默认简洁适合低开销日常使用；液态玻璃提供半透明磨砂、环境光晕与高光折边（自动遵循系统减弱透明度设置）', 'Flat is crisp and lightweight; Liquid Glass adds translucent blur, ambient mesh depth, and specular rims (respects Reduced Transparency)'],
	'surface.switched_flat': ['已切换为简洁材质', 'Switched to Flat surface'],
	'surface.switched_liquid': ['已切换为液态玻璃材质', 'Switched to Liquid Glass'],
	'unit.label': ['流量单位进制', 'Data Unit System'],
	'unit.si': ['十进制 (1000 · GB)', 'Decimal (1000 · GB)'],
	'unit.iec': ['二进制 (1024 · GiB)', 'Binary (1024 · GiB)'],
	'unit.hint': ['严格区分进制不混淆：十进制 1 GB = 1000 MB（对齐 macOS / 运营商 / VueTorrent），二进制 1 GiB = 1024 MiB（对齐 vnStat / 开源工具）。即时生效并自动同步。', 'Strict, unambiguous units: Decimal 1 GB = 1000 MB (matches macOS / ISPs / VueTorrent); Binary 1 GiB = 1024 MiB (matches vnStat / classic tools). Applies instantly and syncs automatically.'],
	'unit.switched_si': ['已切换为十进制单位（1000 · GB）', 'Switched to Decimal units (1000 · GB)'],
	'unit.switched_iec': ['已切换为二进制单位（1024 · GiB）', 'Switched to Binary units (1024 · GiB)'],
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
	'settings.notify_full': ['通知、日报与自动直连', 'Alerts, Digest & Auto-Direct'],
	'settings.modules': ['模块', 'Modules'],
	'settings.modules_full': ['扩展模块与权限', 'Modules & Permissions'],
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
	'insp.live_dn_tot': ['实时下行 / 累计 ', 'Live Dn / Total '],
	'insp.live_up_tot': ['实时上行 / 累计 ', 'Live Up / Total '],
	'insp.flows_title': ['活跃连接', 'Active Connections'],
	'insp.flows_expand': ['展开', 'Expand'],
	'insp.flows_collapse': ['收起', 'Collapse'],
	'insp.flows_pause': ['暂停', 'Pause'],
	'insp.flows_resume': ['继续', 'Resume'],
	'insp.flows_pause_tip': ['实时刷新中，点击暂停', 'Live, click to pause'],
	'insp.flows_resume_tip': ['已暂停，点击继续刷新', 'Paused, click to resume'],
	'insp.flows_empty': ['当前无活跃连接', 'No active connections'],
	'insp.flows_failed': ['连接信息加载失败', 'Failed to load connections'],
	'insp.flows_copy_tip': ['点击复制 {addr}', 'Click to copy {addr}'],
	'insp.flows_subtotal_tip': ['已列活跃连接速率小计: ↓ {dn}, ↑ {up}', 'Listed connections rate subtotal: ↓ {dn}, ↑ {up}'],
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
	'da.hour_click_hint': ['点击查看该时段全部应用', 'Click to show all apps in this hour'],
	'da.hour_scope_pill': ['时段', 'Hour'],
	'da.hour_readout_sel': ['{span} · {total} · {n} 应用', '{span} · {total} · {n} apps'],
	'da.hour_slice_summary': ['仅显示 {span} · 共 {n} 个应用 · {total}', 'Showing {span} · {n} apps · {total}'],
	'da.hour_view_all': ['查看全部（{range}）', 'All ({range})'],
	'da.hour_empty': ['该小时暂无应用流量记录', 'No app records in this hour'],
	'da.scope_all_today': ['今日全部', 'All Today'],
	'da.scope_all_yesterday': ['昨日全部', 'All Yesterday'],
	'da.scope_all_week': ['近7天全部', 'All 7d'],
	'da.scope_clear': ['关闭时段筛选', 'Clear hour filter'],
	'apps.mode_app': ['按应用', 'By App'],
	'apps.mode_device': ['按设备', 'By Device'],
	'apps.dev_count': ['{n} 台设备', '{n} clients'],
	'apps.daily_only_note': ['仅日汇总', 'Daily only'],
	'apps.daily_only_tip': ['所选范围包含仅日汇总的历史数据，未按小时拆分', 'Selected range includes daily-only history; hour detail is unavailable'],
	'apps.hour_fallback_note': ['仅日汇总（未按小时筛选）', 'Daily only (hour filter ignored)'],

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
	'pm.reset_view': ['重置视口', 'Reset view'],

	// Time-Slice Drawer
	'ts.src_minute_1m': ['1 分钟聚合快照', '1m Aggregated Snapshot'],
	'ts.src_archive_1m': ['1 分钟磁盘归档', '1m Disk Archive'],
	'ts.src_agg_sec': ['{sec} 秒聚合快照', '{sec}s Aggregated Snapshot'],
	'ts.src_archive_sec': ['{sec} 秒磁盘归档', '{sec}s Disk Archive'],
	'ts.step_prev': ['上一帧', 'Previous frame'],
	'ts.step_next': ['下一帧', 'Next frame'],
	'ts.show_more_apps': ['显示其余 {n} 个应用（共 {total}）', 'Show {n} more apps ({total} total)'],
	'ts.show_more_flows': ['展开其余 {n} 条连接（已采样 {kept} / 共 {total}）', 'Show {n} more flows ({kept} sampled / {total} total)'],
	'ts.show_more_dns': ['展开其余 {n} 条 DNS（共 {total}）', 'Show {n} more DNS ({total} total)'],
	'ts.show_less': ['收起', 'Show less'],
	'ts.shown_of': ['{shown} / 共 {total}', '{shown} of {total}'],
	'ts.cap_note': ['单分钟上限 {cap}（共 {total}）', 'Per-min cap {cap} ({total} total)'],
	'ts.retention_until': ['可回溯至 {time}（近 {hours}h）', 'History back to {time} ({hours}h)'],
	'ts.retention_archive': ['可回溯至 {time}（磁盘归档 {days} 天）', 'History back to {time} ({days}d disk archive)'],
	'ts.retention_short': ['历史日志保留至 {time}', 'Logs retained back to {time}'],
	'ts.retention_empty_tip': ['该时刻已超出当前保留范围（最早 {time}），可在「设置 → 系统 → 存储策略」调大时刻透视保留时长', 'Older than current retention (earliest {time}). Adjust depth in Settings → System → Storage Policy'],
	'ts.retention_off_tip': ['1 分钟聚合快照已关闭，仅保留近 5 分钟快照与短期流日志；可在「设置 → 系统 → 存储策略」开启', '1m snapshot ring is disabled (5m RAM + short flow log only). Enable in Settings → System → Storage Policy'],
	'ts.lat_wan': ['WAN 延迟', 'WAN RTT'],
	'ts.lat_dns': ['本地 DNS', 'Local DNS'],
	'ts.lat_proxy': ['代理节点', 'Proxy RTT'],
	'ts.lat_loss': ['丢包', 'Loss'],
	'ts.no_app_flows_capped': ['该应用连接未进入本帧 Top {cap} 采样（全网共 {total} 条流），可在「设置 → 系统 → 存储策略」调大单分钟流采样上限', 'Connection fell outside this frame\'s Top {cap} sample ({total} total flows). Increase Max Flows/Min in Settings → System → Storage Policy.'],
	'ts.no_app_flows_agg': ['本时刻仅保留了应用流量汇总，未记录该应用的单条连接明细', 'Only aggregated app traffic was kept for this slice; no individual flow target was retained.'],
	'ts.open_sampling_cfg': ['调整单分钟流采样与持久化设置', 'Configure flow sampling & retention'],

	// Diagnostics & Connectivity Probe Sites
	'diag.probes_title': ['服务连通探测节点', 'Connectivity Probe Sites'],
	'diag.probes_desc': ['用于延迟卡片与分流诊断的浏览器端 HTTP 探活目标，可开关内置节点或添加自定义网站（最多 16 个）', 'Browser-side HTTP probe targets for the Latency card and Split-Routing drawer. Toggle built-in sites or add custom URLs (up to 16).'],
	'diag.probes_add': ['添加节点', 'Add Site'],
	'diag.probes_reset': ['恢复默认站点', 'Reset Default Sites'],
	'diag.probes_name_ph': ['网站名称，如 OpenAI', 'Site name, e.g. OpenAI'],
	'diag.probes_url_ph': ['探测 URL，如 https://example.com/favicon.ico', 'Probe URL, e.g. https://example.com/favicon.ico'],
	'diag.probes_group_cn': ['国内直连', 'CN Direct'],
	'diag.probes_group_intl': ['海外代理', 'Intl Proxy'],
	'diag.probes_saved': ['探测节点已保存并生效', 'Probe sites saved & applied'],
	'diag.probes_reset_ok': ['已恢复默认探测节点', 'Restored default probe sites'],
	'diag.probes_invalid': ['请输入有效名称与 http(s):// 探测地址', 'Enter a valid name and http(s):// probe URL'],
	'diag.probes_max': ['最多支持 16 个探测节点', 'Maximum 16 probe sites reached'],
	'diag.probes_builtin': ['内置', 'Built-in'],
	'diag.probes_custom': ['自定义', 'Custom'],
	'diag.probes_empty': ['至少保留 1 个启用节点，或开启上方开关', 'Enable at least 1 probe site above'],
	'diag.stun_title': ['STUN / FullCone 探测节点', 'STUN / FullCone Probe Servers'],
	'diag.stun_desc': ['路由器同端口并发探测 NAT 映射类型（FullCone / 对称型），可开关默认节点或添加自定义 STUN 服务器（最多 12 个）', 'Concurrent UDP STUN servers used for FullCone vs Symmetric NAT detection. Toggle defaults or add custom servers (up to 12).'],
	'diag.stun_host_ph': ['STUN 域名或 IP，如 stun.l.google.com', 'STUN host or IP, e.g. stun.l.google.com'],
	'diag.stun_port_ph': ['端口', 'Port'],
	'diag.stun_add': ['添加 STUN', 'Add STUN'],
	'diag.stun_reset': ['恢复默认 6 节点', 'Reset 6 Defaults'],
	'diag.stun_saved': ['STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'],
	'diag.stun_reset_ok': ['已恢复默认 6 个 STUN 节点', 'Restored 6 default STUN servers'],
	'diag.stun_invalid': ['请输入有效 STUN 主机名与端口（1–65535）', 'Enter a valid STUN hostname and port (1–65535)'],
	'diag.stun_max': ['最多支持 12 个 STUN 探测节点', 'Maximum 12 STUN servers reached'],
	'diag.stun_dup': ['该 STUN 主机与端口已存在', 'This STUN host:port already exists'],
	'diag.stun_min_warn': ['至少启用 1 个 STUN 节点（建议 ≥ 2 个以区分 FullCone 与对称型 NAT）', 'Enable at least 1 STUN server (2+ recommended for FullCone vs Symmetric detection)'],

	// Storage Policy (Time-Slice)
	'st.ts_tier_label': ['时刻透视采样档位', 'Time-Slice Profile'],
	'st.ts_tier_low': ['小内存', 'Low RAM'],
	'st.ts_tier_bal': ['均衡', 'Balanced'],
	'st.ts_tier_agg': ['激进', 'Aggressive'],
	'st.ts_tier_custom': ['自定义', 'Custom'],
	'st.ts_2s_min': ['2s 精细热窗口', '2s Fine Window'],
	'st.ts_2s_min_desc': ['纯内存保留最近 5–60 分钟的 2 秒级精细快照（零写盘）', 'Pure-RAM 2s snapshots for the last 5–60 min (zero flash wear)'],
	'st.ts_bucket_sec': ['长期聚合粒度', 'Rollup Granularity'],
	'st.ts_bucket_sec_desc': ['2 秒窗口之外的聚合切片精度：10 秒最细、30 秒平衡、1 分钟最省空间', 'Snapshot granularity beyond the 2s window: 10s finest, 30s balanced, 1m compact'],
	'st.ts_bsec_10': ['10 秒', '10s'],
	'st.ts_bsec_30': ['30 秒', '30s'],
	'st.ts_bsec_60': ['1 分钟', '1m'],
	'st.ts_1m_hours': ['时刻透视保留时长', 'Time-Slice 1m Retention'],
	'st.ts_1m_hours_desc': ['1 分钟聚合快照仅存内存与 tmpfs（不写闪存）；开启磁盘归档后热内存自动锁定为 1h', 'Aggregated snapshots live in RAM/tmpfs only (zero flash wear); capped at 1h RAM when disk archive is on'],
	'st.ts_1m_archived': ['由归档接管 (1h)', 'Archived (1h RAM)'],
	'st.ts_off': ['关闭', 'Off'],
	'st.ts_1m_flows': ['单切片最大流采样', 'Max Flows / Slice'],
	'st.ts_1m_flows_desc': ['每个聚合切片最多保留的活跃流条数（设备与应用上限自动为 64）', 'Max active flows kept per slice (clients & apps cap at 64)'],
	'st.ts_archive_days': ['时刻透视磁盘归档', 'Time-Slice Disk Archive'],
	'st.ts_archive_days_desc': ['按天 gzip 压缩落盘，热内存仅留近 1h 聚合切片；低于 32 MB 剩余空间自动停写', 'Daily gzip archive to disk, keeping 1h hot rollup in RAM; auto-pauses below 32 MB free'],
	'st.ts_archive_off_short': ['关闭 · 零写盘', 'Off · No flash'],
	'st.ts_calc_ram': ['预计总内存 (RAM)', 'Est. Total RAM'],
	'st.ts_calc_disk': ['预计总落盘 (Flash)', 'Est. Total Flash'],
	'st.ts_calc_ram_split': ['进程 {proc} · 常规 {gen} · 1s/2s {m2s} · 聚合 {agg}（满载上限 {peak}）', 'Proc {proc} · Base {gen} · 1s/2s {m2s} · Rollup {agg} (peak {peak})'],
	'st.ts_calc_disk_split': ['常规 {gen} · 归档 {arch}（{day}/天×{days}天 · 满载 {peak}）', 'Base {gen} · Archive {arch} ({day}/d×{days}d · peak {peak})'],
	'st.ts_calc_disk_off': ['常规历史/日志 {gen} · 归档已关', 'History/Logs {gen} · Archive off'],
	'st.ts_calc_of': ['占 {tot} 的 {pct}%', '{pct}% of {tot}'],
	'st.ts_calc_of_avail': ['占可用 {tot} 的 {pct}%', '{pct}% of {tot} free'],

	// External Plugin Dependency Guide
	'dep.external': ['外部插件', 'External Plugin'],
	'dep.status_running': ['已运行', 'Running'],
	'dep.status_stopped': ['未启动', 'Stopped'],
	'dep.status_missing': ['未安装', 'Not installed'],
	'dep.status_readonly': ['只读', 'Read-only'],
	'dep.copy_cmd': ['复制', 'Copy'],
	'dep.copy_install': ['复制安装命令', 'Copy install command'],
	'dep.copied': ['已复制命令', 'Command copied'],
	'dep.goto_feeds': ['前往订阅页下载', 'Open Subscriptions'],
	'dep.guide_toggle': ['安装说明', 'Setup guide'],
	'dep.qosmate.title': ['未检测到 QoSmate（仅 DSCP 打标）', 'QoSmate not detected (tagging only)'],
	'dep.qosmate.desc': ['DSCP 打标（inet zora_tag）仍正常工作，但本机缺少排队消费者。安装 QoSmate 或开启 SQM（CAKE diffserv）后，优先级才会在出口排队时生效。', 'DSCP tagging (inet zora_tag) still works, but no local queue consumes the tags. Install QoSmate or enable SQM (CAKE diffserv) for egress shaping.'],
	'dep.qosmate.stopped': ['QoSmate 已安装但未启动；当前仅执行 DSCP 打标，启动后生效排队整形。', 'QoSmate is installed but stopped; DSCP tagging is active — start it to enable shaping.'],
	'dep.proxy.title': ['未检测到代理内核', 'No proxy engine'],
	'dep.proxy.desc': ['安装 Honk、Mihomo / Nikki、OpenClash 或 sing-box 后启用分流。', 'Install Honk, Mihomo / Nikki, OpenClash, or sing-box for split routing.'],
	'dep.proxy.stopped': ['代理内核（Honk / Mihomo / Nikki / OpenClash / sing-box）已安装但未启动。', 'Proxy engine (Honk / Mihomo / Nikki / OpenClash / sing-box) is installed but stopped.'],
	'dep.autodirect.title': ['自动直连未就绪', 'Auto-Direct not ready'],
	'dep.autodirect.desc': ['支持 Honk 原生 API、Mihomo / OpenClash / Nikki rule-provider 与 sing-box >= 1.10 rule_set 无重启热更新。', 'Supports zero-restart updates via Honk native API, Mihomo / OpenClash / Nikki rule-provider, and sing-box >= 1.10 rule_set.'],
	'dep.autodirect.readonly': ['当前为 {engine} 只读观察模式（支持 Honk 原生 API、Mihomo / OpenClash / Nikki rule-provider 或 sing-box >= 1.10 rule_set 无重启写入）。', '{engine} is in read-only observation mode (supports zero-restart writes via Honk native API, Mihomo / OpenClash / Nikki rule-provider, or sing-box >= 1.10 rule_set).'],
	'dep.autodirect.unmounted_mihomo': ['当前 {engine} 处于只读观察模式：在配置中一次性挂载本地 file rule-provider（{name} → {path}）后，即可无重启写入直连规则。', '{engine} is in read-only observation mode: mount the local file rule-provider ({name} → {path}) once in config to enable zero-restart writes.'],
	'dep.autodirect.unmounted_singbox': ['当前 sing-box 处于只读观察模式：在配置中一次性挂载本地 rule_set（{name} → {path}）后，即可通过 fsnotify 无重启写入直连规则。', 'sing-box is in read-only observation mode: mount the local rule_set ({name} → {path}) once in config to enable fsnotify zero-restart writes.'],
	'dep.autodirect.singbox_old': ['当前 sing-box {version} 低于 1.10，缺少本地 rule_set 内置 fsnotify 自动热重载；升级至 >= 1.10 后即可启用无重启自动直连。', 'sing-box {version} is < 1.10 and lacks built-in fsnotify auto-reload for local rule_set; upgrade to >= 1.10 for zero-restart Auto-Direct.'],
	'dep.autodirect.mode_writable': ['{engine} · 可写', '{engine} · Writable'],
	'dep.autodirect.mode_unmounted': ['{engine} · 待挂载规则集', '{engine} · Mount rule-set'],
	'dep.autodirect.mode_readonly': ['{engine} · 只读', '{engine} · Read-only'],
	'dep.wg.title': ['未检测到隧道服务', 'No tunnel service'],
	'dep.wg.desc': ['支持 WireGuard、Tailscale、ZeroTier 等隧道。', 'Supports WireGuard, Tailscale, ZeroTier, and more.'],
	'dep.wg.stopped': ['隧道服务已安装但未启动。', 'Tunnel service is installed but stopped.'],
	'dep.dns_learn.title': ['未开启 DNS 学习', 'DNS learning unavailable'],
	'dep.dns_learn.desc': ['内置 eBPF / AF_PACKET 被动 DNS 捕获未就绪，重启 zorad 后自动学习直连域名与 CDN IP。', 'Built-in eBPF / AF_PACKET passive DNS capture is inactive; restart zorad to learn direct domains and CDN IPs.'],
	'dep.dns_learn.stopped': ['被动 DNS 监听未运行。', 'Passive DNS listener is stopped.'],
	'dep.appid.title': ['被动 DNS 捕获未就绪', 'Passive DNS capture unavailable'],
	'dep.appid.desc': ['应用识别依赖内置 eBPF / AF_PACKET 被动 DNS 捕获，可重启 zorad 恢复。', 'AppID uses built-in eBPF / AF_PACKET passive DNS capture; restart zorad to recover.'],
	'dep.geoip.title': ['未下载 GeoIP 库', 'GeoIP database missing'],
	'dep.geoip.desc': ['下载 ip2region 后显示归属地与运营商。', 'Download ip2region for regions and ISPs.'],
	'dep.dnsmasq.title': ['Dnsmasq 未运行', 'Dnsmasq stopped'],
	'dep.dnsmasq.desc': ['域名拦截与命中统计依赖 Dnsmasq。', 'AdBlock and DNS hit stats require Dnsmasq.'],
	'dep.dnsmasq.stopped': ['Dnsmasq 已安装但未运行。', 'Dnsmasq is installed but not running.'],

	// Curfew v2 Fine-Grained Controls
	'gc.snoozed_badge': ['临时放行 {min}m', 'Snoozed {min}m'],
	'gc.resume': ['恢复', 'Resume'],
	'gc.resume_tip': ['提前结束临时放行，立即恢复当前宵禁或定时规则', 'End temporary snooze early and restore active curfew/schedule'],
	'gc.cap_badge': ['限速 {down}M', 'Cap {down}M'],
	'gc.apps_badge': ['封 {count} 应用', '{count} Apps'],
	'gc.auto_guest': ['自动纳管新设备', 'Auto-Guest'],
	'gc.pop_timed_sec': ['临时管控', 'Quick Timed Curfew'],
	'gc.pop_1h': ['1 小时', '1h'],
	'gc.pop_until_8': ['至明早 08:00', 'Until 08:00'],
	'gc.pop_snooze_sec': ['临时豁免', 'Temporary Snooze'],
	'gc.pop_snooze_30': ['临时放行 30 分钟', 'Snooze 30m'],
	'gc.pop_resume_now': ['提前恢复宵禁', 'Resume Curfew Now'],
	'gc.pop_sched_sec': ['定时计划模板', 'Schedule Profiles'],
	'gc.toast_timed': ['已对分组执行限时断网 ({count} 台 · {dur})', 'Timed curfew applied ({count} dev · {dur})'],
	'gc.toast_snooze': ['已临时放行分组 {min} 分钟', 'Group snoozed for {min}m'],
	'gc.toast_resumed': ['已恢复分组宵禁管控', 'Group curfew resumed'],
	'gc.preset_sec': ['一键场景预设', 'Scenario Presets'],
	'gc.preset_kids': ['儿童宵禁', 'Kids Curfew'],
	'gc.preset_iot': ['IoT 护路由', 'IoT Guard'],
	'gc.preset_guest': ['访客限制', 'Guest Cap'],
	'gc.preset_isolate': ['完全隔离', 'Full Isolate'],
	'gc.preset_applied': ['已填入「{name}」推荐参数，仍可自由微调', 'Filled "{name}" defaults — all fields remain editable'],
	'gc.boundary_title': ['内核与扁平局域网边界说明', 'Kernel & Flat-LAN Boundary'],
	'gc.boundary_ok': ['100% 生效：设备出外网（断网 / 限速 / 定时宵禁 / 例外目标）以及访问路由器本机管理口（input 方向封 :22/:80/:443/:8622/:9530）。', '100% Enforced: WAN egress (block / rate cap / schedules / allowlist destinations) and router management ports (input :22/:80/:443/:8622/:9530).'],
	'gc.boundary_limit': ['无 VLAN 物理边界：同一网段内经外接交换机或未开「AP 隔离」的同 SSID 无线设备互访走二层直通，不经过路由器三层防火墙（隔离局域网互访需 VLAN 或开启 AP 客户端隔离）；分组定向封应用仅对直连/未走代理的应用流量生效。', 'Flat-LAN Limit: L2 peer traffic over an external switch or same-SSID Wi-Fi without AP Client Isolation bypasses the router L3 firewall (use VLANs or AP isolation to separate peers); per-group app blocking applies only to direct/non-proxied app traffic.'],
	'gc.allow_dests_lbl': ['例外放行目标（逗号分隔 IP / CIDR）', 'Allowed Destinations (comma-separated IP / CIDR)'],
	'gc.allow_dests_ph': ['例如：114.114.114.114, 203.0.113.0/24', 'e.g. 114.114.114.114, 203.0.113.0/24'],
	'gc.allow_dests_hint': ['断外网期间仍允许访问的 IP/网段，如网课/NTP/OTA', 'IPs/CIDRs still reachable while WAN is blocked (e.g. online classes, NTP, OTA)'],
	'gc.soft_limit_sec': ['软宵禁 · 组内限速', 'Soft Curfew · Group Rate Cap'],
	'gc.block_sec': ['外网阻断', 'WAN Block'],
	'gc.block_always': ['始终', 'Always'],
	'gc.block_sched': ['仅定时时段', 'Scheduled Only'],
	'gc.block_level_lbl': ['阻断级别', 'Block Level'],
	'gc.mode_off': ['关闭', 'Off'],
	'gc.limit_always': ['始终限速', 'Always Cap'],
	'gc.limit_sched': ['仅宵禁时段', 'Curfew Only'],
	'gc.down_mbps': ['下行 Mbps', 'Down Mbps'],
	'gc.up_mbps': ['上行 Mbps', 'Up Mbps'],
	'gc.ct_limit': ['连接数软上限', 'Soft Conntrack Cap'],
	'gc.app_block_sec': ['定向宵禁 · 分组封应用', 'Targeted Curfew · App Blocking'],
	'gc.app_always': ['始终封禁', 'Always Block'],
	'gc.app_sched': ['仅宵禁时段', 'Curfew Only'],
	'gc.app_block_ph': ['输入或点选应用名（逗号分隔），如 抖音, Bilibili', 'Type or pick app names (comma-separated), e.g. TikTok, Bilibili'],
	'gc.app_block_note': ['仅对直连/未走代理的应用生效', 'Applies only to direct/non-proxied app traffic'],
	'gc.auto_enroll_sec': ['未知设备自动纳管', 'Auto-Enroll Unknown Devices'],
	'gc.auto_enroll_lbl': ['新连入未知 MAC 自动加入本分组', 'Auto-add newly seen unknown MACs to this group'],
	'gc.auto_enroll_hint': ['仅纳管开启后新连入的未知 MAC，绝不误伤家中已有设备或白名单设备', 'Only enrolls unknown MACs joining after enabling; never touches existing home devices or whitelisted MACs'],
	'gc.auto_enrolled_cnt': ['已自动纳管 {count} 台', '{count} auto-enrolled'],
	'gc.port_custom_sec': ['自定义端口封禁（对所选成员生效）', 'Custom Port Rule (applied to selected members)'],
	'gc.port_input_ph': ['端口或范围，如 8080 或 8000-8080', 'Port or range, e.g. 8080 or 8000-8080'],
	'gc.port_note_ph': ['备注（可选）', 'Note (optional)'],
	'gc.port_add_btn': ['添加', 'Add'],
	'gc.port_dir_fwd': ['仅外网', 'WAN Only'],
	'gc.port_dir_in': ['仅路由器本机', 'Router Local'],
	'gc.port_dir_both': ['全部', 'Both'],
	'gc.port_dir_badge_fwd': ['外网', 'WAN'],
	'gc.port_dir_badge_in': ['路由本机', 'Router'],
	'gc.port_dir_badge_both': ['全部', 'Both'],
	'gc.port_tpl_router_admin': ['路由管理口', 'Router Admin'],
	'gc.port_invalid': ['请输入有效端口（1-65535）或范围（如 8000-8080）', 'Enter a valid port (1-65535) or range (e.g. 8000-8080)'],
	'gc.port_added': ['已为 {count} 台设备添加端口规则', 'Added port rule for {count} device(s)']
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
