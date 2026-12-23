# Zora (`zora-core` + `luci-theme-zora`)

[![GitHub](https://img.shields.io/badge/GitHub-rheatin%2Fzora-2470F5)](https://github.com/rheatin/zora)
[![License](https://img.shields.io/badge/License-Apache--2.0-0EA668)](LICENSE)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-24.10%2B%20%2F%2025.x-6A44FF)](https://openwrt.org/)

Zora 是一套面向 OpenWrt 24.10+ 与 25.x 的独立控制台主题壳与路由引擎，当前版本为 `v3.1.0`（`/etc/zora/version`）。它提供访问控制、四维流量统计、被动 DNS 应用识别、QoSmate DSCP 标记、WireGuard 端点管理与 SHA-256 校验热更新，回答三个问题：谁在网内、谁在探测端口、谁被允许接入。

## 核心功能

### 前端控制台 (`luci-theme-zora`)

控制台使用 OpenWrt 原生 LuCI `ucode` 模板、Vanilla JS AMD 模块与令牌化 CSS，无前端构建步骤。外观支持跟随系统、浅色（Light Theme）与深色（Dark Theme）三态无闪烁切换，并通过 `zora/i18n.js` 提供 `zh` 与 `en` 实时语言切换，偏好同步保存在浏览器 `localStorage` 与路由器 `/etc/zora/ui_prefs.json`。

主视图按 12 栅格编排 14 张卡片，默认显示 13 张，`QoS` 卡片仅在检测到 QoSmate 时自动显示。操作员可以在编辑模式中拖拽排序、调整宽高并持久化布局。

| 卡片 ID | 英文标题 | 中文标题 | 说明 |
|---|---|---|---|
| `clients` | Clients | 终端 | 展示直连或代理与入站或出站四维实时速率、终端限速、断网控制与设备详情抽屉 |
| `orb` | Gateway | 网关 | 展示网关硬件规格、CPU 与内存占用、连接数、核心服务状态及 IPv6 与隔离开关 |
| `live_chart` | Real-Time | 实时 | 基于 `/tmp/zora-traffic-live.json` 2 秒采样 90 点环形缓冲绘制对称上传与下载实时曲线 |
| `proxy_map` | Topology | 拓扑 | 绘制内联 SVG 世界地图、代理与直连流向、节点配额账本与 WireGuard 客户端二维码 |
| `device_timeline` | Activity | 动态 | 以 15 秒精度记录终端上线与离线状态跳变，支持逐秒、1m、5m、15m 与 1h 粒度查看 |
| `trend` | History | 历史 | 展示今天、昨天、本周、本月及自定义时段四维堆叠柱状图，点击时段可下钻终端明细 |
| `wan_pulse` | Latency | 延迟 | 统计国内基准 RTT、DNS 解析耗时、代理探测延迟、抖动峰值与 QoS 1:11 丢包 |
| `apps` | Apps | 应用 | 基于被动 DNS 学习、载荷指纹与预设规则统计今日与 7 天应用流量并联动 DSCP 标记 |
| `live_flows` | Flows | 连接 | 合并 Direct Conntrack 与代理引擎的四元组实时流，支持冻结快照、封禁与提取特征 |
| `autodirect` | Direct | 直连 | 收集 `zora-autodirect` 夜间巡检捕获的疑似直连域名，支持试运行与加入优先直连列表 |
| `events` | Security | 安全 | 同步 `inet zora_block` 内核集合，展示新设备准入收件箱、24 小时攻击 GeoIP 与审计日志 |
| `dns_radar` | Domains | 域名 | 展示 Dnsmasq 拦截命中排行、`zora-dnslearn` 国内 CDN 映射样本与 DNSSEC 状态 |
| `groups_curfew` | Groups | 分组 | 按场景或房间编组终端，支持定时断网宵禁倒计时与端口管控模板下发 |
| `qos` | QoS | 队列 | 默认隐藏，检测到 QoSmate 后启用，展示 HFSC 与 CAKE 5 级队列（`1:11` 到 `1:15`）字节与丢包 |

顶栏集成命令面板（按 `K` 或点击搜索按钮打开）、全路由系统菜单弹出层与语言切换器，同时保留 `luci-theme-bootstrap` 作为 Theme Fallback。

### 后端引擎 (`zora-core`)

- 3 张独立 nftables 隔离表不修改 fw4 主表。`inet zora_block`（`90-zora-block.nft`）负责 MAC、IP、CIDR 与订阅黑名单的 O(1) 集合阻断与计数。`inet zora_limit`（`92-zora-limit.nft`）负责按设备上下行限速及带滞回的软 Conntrack 上限保护。`inet zora_tag`（`/etc/zora/appqos.nft`，`postrouting -160`）位于 QoSmate `dscptag`（`-150`）之前，先将不可信客户端自带的 DSCP 清洗为 `cs0`，再按应用策略打标映射至 HFSC 队列。
- 多引擎代理适配（`proxy.lua`）自动探测并适配 Honk（原生 eBPF TPROXY 与 Clash API 双接口四元组联合）、OpenClash 与 sing-box，无代理运行时自动退化为直连二维统计。
- 被动 DNS CDN 学习（`zora-dnslearn` 与 `dnslearn.lua`）使用纯 Lua 5.1 算术解析 UDP/53 响应帧，将 QNAME、CNAME 与 A 记录写入 `/tmp/zora-dns-ips.json` 以归因国内直连流量。
- WireGuard 端点管理（`wg.lua`）管理基于 sing-box 的 `wg-home` 服务端、Peer 密钥签发、AllowedIPs 编辑及客户端配置二维码生成。
- 多通道通知（`notify.lua`）支持 Bark、Telegram 与自定义 Webhook，覆盖自动封禁、新设备接入、服务离线与恢复、系统资源及 QoS 丢包告警和每日流量日报。
- 一键 SHA-256 校验热更新（`version.lua` 与 `/usr/sbin/zora-update`）通过 `ubus` 方法 `updatecheck`、`updateapply` 与 `updatestatus` 检查发布清单，校验压缩包 SHA-256 摘要后执行原地更新。

## 仓库与安装布局

### 后端 (`zora-core`)

- `/usr/libexec/rpcd/zora.core` 为 `rpcd` 主插件，注册 `ubus` 对象 `zora.core`。
- `/etc/zora/version` 为唯一版本号文件，内容为 `3.1.0`。
- `/usr/lib/lua/zora/*.lua` 包含 17 个 Lua 5.1 模块：
  - `apps.lua` 与 `app_presets.lua` 负责应用识别、特征库与预设规则。
  - `devices.lua` 与 `presence.lua` 负责终端发现、别名合并、24 小时在线状态与跳变历史。
  - `dnslearn.lua` 与 `domains.lua` 负责被动 UDP/53 解析与 Dnsmasq 域名拦截列表。
  - `feeds.lua` 负责外部黑名单订阅拉取与增量对账，不重载防火墙。
  - `json.lua`、`net.lua` 与 `system.lua` 负责原子 JSON 读写、IP/CIDR/MAC 校验、系统健康探测与 `ip2region` 查询。
  - `modules.lua` 负责能力探测（`capabilities`）、聚合快照（`modules_snapshot`）及专题卡片数据组装。
  - `nft.lua` 负责独立 `nftables` 集合与限速、标色规则生成及核对。
  - `notify.lua` 负责 Bark、Telegram 与 Webhook 异步通知及冷却去重。
  - `proxy.lua` 负责 Honk、OpenClash 与 sing-box 多引擎代理适配与节点账本。
  - `traffic.lua` 负责四维流量采集、90 点 2 秒实时环形缓冲、小时与天趋势持久化及限速策略。
  - `version.lua` 负责读取 `/etc/zora/version` 并输出热更新版本与校验状态。
  - `wg.lua` 负责 `wg-home` WireGuard 配置校验、Peer 管理与安全回滚。
- 守护与辅助脚本：
  - `/usr/sbin/zora-watch` 负责实时 `logread -f` 登录防爆破监听、2 秒 `honkpoll`、10 秒 `qosrefresh`、15 秒 `wanpulsesample` 与 `presence`、55 秒 `tick` 调度及 `zora-dnslearn` 监管。
  - `/usr/sbin/zora-dnslearn` 为被动 DNS 响应解析守护进程，数据写入 tmpfs，不写闪存。
  - `/usr/sbin/zora-autodirect` 为夜间 Honk Final 兜底直连巡检脚本。
  - `/usr/sbin/zora-update` 为一键 SHA-256 校验热更新执行脚本。
  - `/usr/libexec/zora-realip` 为 LuCI 反向代理真实客户端 IP 日志透传补丁。
  - `/www/cgi-bin/zora-upload` 为需要 LuCI 根会话令牌认证的备份与订阅上传端点。
  - `/etc/init.d/zora-watch` 与 `/usr/share/rpcd/acl.d/zora-core.json`。

### 前端 (`luci-theme-zora`)

```
luci-theme-zora/
├── ucode/template/themes/zora/
│   ├── header.ut                 # 顶栏壳层、防闪烁主题初始化脚本与安全告警条
│   ├── footer.ut                 # 页脚元信息与菜单脚本挂载
│   └── sysauth.ut                # 登录页模板
├── htdocs/luci-static/
│   ├── zora/
│   │   ├── cascade.css           # 令牌驱动扁平样式系统 (Light and Dark Themes)
│   │   └── logo.svg              # 品牌 SVG 图标
│   └── resources/
│       ├── menu-zora.js          # 顶栏交互、全路由菜单弹窗与 Command Palette (K)
│       ├── view/zora/
│       │   └── overview.js       # 14 卡片控制台主视图、轮询调度与 Device Inspector 抽屉
│       └── zora/
│           ├── rpc.js            # ubus RPC 封装、14 卡片默认布局与远端偏好同步
│           ├── i18n.js           # zh/en 实时语言字典与界面切换
│           ├── widgets.js        # 通用卡片渲染 (Latency / Flows / Direct / Domains / Security / Groups / QoS)
│           ├── live_chart.js     # 对称中心轴实时吞吐 SVG 波形
│           ├── proxy_map.js      # 内联 SVG 世界拓扑图、节点账本与 WireGuard 二维码渲染
│           ├── device_timeline.js# 客户端上下线跳变时光轴 (1s / 1m / 5m / 15m / 1h)
│           ├── settings.js       # 6 分区设置页 (外观、安全、订阅、QoS、WG、系统与热更新)
│           └── qrcode.js         # 离线 SVG 二维码生成器
└── root/usr/share/
    ├── luci/menu.d/luci-theme-zora.json
    └── rpcd/acl.d/luci-theme-zora.json
```

## 安装

### 方式一：Shell 安装包

```sh
tar -xzf zora-*.tar.gz
cd zora-*
sh install.sh
```

执行 `sh install.sh --no-start` 可以只部署文件而不立即启动服务。

### 方式二：APK 包（OpenWrt 24.10+ 与 25.x）

从 [Releases](https://github.com/rheatin/zora/releases) 下载对应架构的 `.apk` 包安装 `zora-core` 与 `luci-theme-zora`：

```sh
apk add --allow-untrusted ./zora-core_*.apk ./luci-theme-zora_*.apk
```

### 激活 Zora 主题

安装完成后，将 LuCI 默认主题切换为 Zora：

```sh
uci set luci.main.mediaurlbase='/luci-static/zora'
uci commit luci
/etc/init.d/rpcd restart
```

如需切回原版主题（Theme Fallback），可在界面 `设置 · 外观与画布` 中切换，或在终端执行 `uci set luci.main.mediaurlbase='/luci-static/bootstrap' && uci commit luci`。

## 卸载

```sh
sh uninstall.sh
```

卸载脚本会停止 `zora-watch` 与 `zora-dnslearn`，恢复 `dispatcher.uc.zora-orig`，移除 `zora_block`、`zora_limit` 与 `zora_tag` 内核表，清理 `/etc/zora/` 与前端静态资源，并重载 `fw4` 与 `rpcd`。

## 常用命令行 (`ubus`)

```sh
# 能力探测与控制台聚合快照
ubus call zora.core capabilities
ubus call zora.core modules_snapshot '{"wants":"live_chart,proxy_map,device_timeline,wan_pulse"}'

# 健康检查、自检与实时四维流量
ubus call zora.core selfcheck
ubus call zora.core syshealth
ubus call zora.core trafficlive '{"range":"today"}'

# 代理拓扑地图与设备上下线时光轴
ubus call zora.core proxymap
ubus call zora.core devicetimeline

# 设备与外部 IP 管控
ubus call zora.core list '{"probe":"1"}'
ubus call zora.core iplist '{"limit":"0"}'
ubus call zora.core ipadd '{"ip":"1.2.3.0/24","note":"恶意扫描"}'
ubus call zora.core ipdel '{"ip":"1.2.3.0/24"}'
ubus call zora.core block   '{"mac":"aa:bb:cc:dd:ee:ff","host":"测试终端"}'
ubus call zora.core unblock '{"mac":"aa:bb:cc:dd:ee:ff"}'

# 应用识别与 QoS 刷新
ubus call zora.core appstats '{"range":"today"}'
ubus call zora.core qosrefresh
ubus call zora.core honkpoll

# 一键 SHA-256 校验热更新
ubus call zora.core updatecheck
ubus call zora.core updateapply
ubus call zora.core updatestatus
```

## 测试

在 OpenWrt 路由器端或完整 Lua 5.1（含 `luci.jsonc` 与 `nixio`）环境中运行回归测试：

```sh
lua test/run_tests.lua
```

## 许可

[Apache-2.0](LICENSE)
