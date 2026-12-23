# Zora (`zora-core` + `luci-theme-zora`)

[![GitHub](https://img.shields.io/badge/GitHub-rheatin%2Fzora-2470F5)](https://github.com/rheatin/zora)
[![License](https://img.shields.io/badge/License-Apache--2.0-0EA668)](LICENSE)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-24.10%2B%20%2F%2025.x-6A44FF)](https://openwrt.org/)

OpenWrt 独立控制台主题壳与全功能路由访问控制、四维流量统计、被动 DNS 应用归因、QoSmate DSCP 标色与 WireGuard 端点管理引擎。

它回答三个核心问题：**谁在我的网里**、**谁在敲我的门**、**该放谁进来**，并在零构建依赖的 Bento 玻璃工作台中提供直连 / 代理 × 入站 / 出站四维实时遥测与设备控制。

---

## 核心特性

### 1. Obsidian Glass / Soft-Frost Light Bento 控制台 (`luci-theme-zora`)

纯原生 LuCI `ucode` 模板 + Vanilla JS AMD 模块 + 令牌化 CSS（支持跟随系统 / 浅色 Soft-Frost Light / 深色 Obsidian Glass 零闪烁切换），默认按 6 行 12 栅格编排 **14 个模块化 Bento 卡片**（默认展示 13 个，第 14 个 `qos` 随 QoSmate 能力按需启用，支持拖拽/尺寸/显隐编排与路由器端持久化同步）：

| 卡片 ID | 名称 | 核心能力 |
|---|---|---|
| `clients` | 实时流量与活跃终端 | 统一四维（直连/代理 × 入站/出站）实时速率、终端限速、一键断网与 **Device Inspector 设备抽屉** |
| `orb` | Zora Gateway Health | UniFi 风格网关硬件规格、CPU/内存/Conntrack 脉搏、核心服务状态矩阵、IPv6 / Panic 开关与快捷操作 |
| `live_chart` | 实时吞吐波形 | 对称中心零轴上传/下载双峰波形，基于 2 秒采样的 90 点 tmpfs 环形缓冲（`/tmp/zora-traffic-live.json`），支持四路分层与游标回看 |
| `proxy_map` | 代理出入口地图 | 零 CDN 内联 SVG 世界地理拓扑（Global / APAC 视口切换）、代理/直连出入口流向、集成节点/组配额账本与 WireGuard 客户端 QR 二维码 |
| `device_timeline` | 设备上下线时光轴 | 仅记录状态跳变（上线/离线）的精细客户端轨迹，15 秒高精度采样，支持 `逐秒 / 1m / 5m / 15m / 1h` 粒度聚合与事件筛选 |
| `trend` | 流量趋势 | 今天 / 昨天 / 本周 / 本月 / 自定义时间段 4-Way 堆叠柱状图，支持点击时段下钻终端明细 |
| `wan_pulse` | WAN 延迟与链路质量 | 国内基准 RTT、DNS 解析耗时、代理解析脉搏曲线、窗口抖动峰值与 QoS `1:11` 丢包统计 |
| `apps` | 应用流量排行 | 被动 AppID 识别（DNS 学习 + 载荷指纹 + 预设特征）今日 / 7 天流量排行与 Per-App DSCP 标记联动 |
| `live_flows` | 实时连接流透视镜 | 实时四元组连接流（Direct Conntrack + 代理引擎融合），支持冻结快照、一键拦截域名/IP 或收录进应用特征库 |
| `autodirect` | Final 兜底与直连巡检 | 夜间自动巡检（`zora-autodirect`）捕获落入 Final 兜底组的疑似直连域名，支持试运行与一键加入优先探测 |
| `events` | 安全防线与准入中心 | `inet zora_block` 内核集合同步、陌生新设备准入收件箱、24h 攻击来源 GeoIP 画像（`ip2region`）与拦截审计日志 |
| `dns_radar` | DNS 拦截与学习雷达 | Dnsmasq 域名拦截命中排行、被动 DNS 国内 CDN 映射样本流（`zora-dnslearn`）与 DNSSEC (`AD` bit) 健康检测 |
| `groups_curfew` | 设备分组与一键宵禁 | 按房间/场景编组终端，支持一键定时断网宵禁倒计时与端口管控模板下发 |
| `qos` | QoSmate 队列与直连标记 | 默认隐藏（需检测到 QoSmate 能力）；展示 HFSC + CAKE 5 级队列（`1:11`–`1:15`）实时字节/丢包与活跃流 DSCP 分布 |

顶栏集成 **Command Palette (`K` / 搜索按钮)**、全路由系统菜单弹出层（完整保留原版 LuCI 页面与第三方插件），并保留 `luci-theme-bootstrap` 作为**安全逃生舱**。

### 2. 内核与模块化后端 (`zora-core`)

- **3 张独立 nftables 隔离表**（挂载于 `/usr/share/nftables.d/ruleset-post/` 或独立表，永不修改 fw4 主表）：
  - `inet zora_block`（`90-zora-block.nft`）：MAC/IP/CIDR 与订阅黑名单 O(1) 集合阻断与计数（`user_pre_input` / `user_pre_forward` / `user_ip_input` / `user_ip_forward`）。
  - `inet zora_limit`（`92-zora-limit.nft`）：按设备上下行限速及带滞回的软 Conntrack 上限保护（`limit_fwd` / `limit_in` / `limit_out`）。
  - `inet zora_tag`（`/etc/zora/appqos.nft`，`postrouting -160`）：纯 DSCP 标色器，位于 QoSmate（`dscptag` `-150`）之前；自动将不可信客户端自带 DSCP 清洗为 `cs0` 后再按应用策略标色映射至 HFSC 队列。
- **多引擎代理适配器（`proxy.lua`）**：自动探测并适配 **Honk（原生 eBPF TPROXY + Clash API 双口四元组联合）**、**OpenClash** 与 **sing-box**，在无代理运行时优雅降级为直连 2-Way 统计。
- **被动 DNS CDN 学习（`zora-dnslearn` + `dnslearn.lua`）**：纯 Lua 5.1 零位运算解析 UDP/53 响应帧，提取 QNAME/CNAME/A 记录至 `/tmp/zora-dns-ips.json`，实现国内直连流量精确归因。
- **WireGuard 端点管理（`wg.lua`）**：管理基于 `sing-box` 的 `wg-home` 服务端、Peer 密钥签发、AllowedIPs 编辑及前端客户端配置/QR 二维码生成。
- **多通道实时通知（`notify.lua`）**：支持 **Bark**、Telegram、自定义 Webhook，覆盖自动封禁、新设备接入、服务离/恢复、系统资源/QoS 丢包告警及每日流量日报。

---

## 仓库与安装布局

### 后端 (`zora-core` — 16 个 Lua 5.1 模块 + 守护进程)

- **`/usr/libexec/rpcd/zora.core`**：`rpcd` 主插件（`ubus` 对象 `zora.core`）。
- **`/usr/lib/lua/zora/*.lua`**（完整 16 模块）：
  - `apps.lua`、`app_presets.lua`：应用识别、特征库与预设规则。
  - `devices.lua`、`presence.lua`：终端发现、别名合并、24h 在线状态与跳变历史。
  - `dnslearn.lua`、`domains.lua`：被动 UDP/53 解析与 Dnsmasq 域名拦截列表。
  - `feeds.lua`：外部威胁情报/黑名单订阅拉取与增量对账（不重载防火墙）。
  - `json.lua`、`net.lua`、`system.lua`：原子 JSON 读写、IP/CIDR/MAC 校验、系统健康与 `ip2region` 探测。
  - `modules.lua`：能力探测（Capabilities）与聚合快照（`modules_snapshot`）及专题卡片 RPC 数据组装。
  - `nft.lua`：独立 `nftables` 集合与限速/标色规则生成与核对。
  - `notify.lua`：Bark / Telegram / Webhook 异步通知与冷却去重。
  - `proxy.lua`：Honk / OpenClash / sing-box 多引擎代理适配与节点账本。
  - `traffic.lua`：4-Way 流量采集、90 点 2s 实时环形缓冲、小时/天趋势持久化与限速策略。
  - `wg.lua`：`wg-home` WireGuard 配置校验、Peer 管理与安全回滚。
- **守护与辅助脚本**：
  - `/usr/sbin/zora-watch`：实时 `logread -f` 登录防爆破监听 + 2s (`honkpoll`) / 10s (`qosrefresh`) / 15s (`wanpulsesample` + `presence`) / 55s (`tick`) 调度 + `zora-dnslearn` 监管。
  - `/usr/sbin/zora-dnslearn`：被动 DNS 响应解析守护进程（写入 tmpfs，零闪存磨损）。
  - `/usr/sbin/zora-autodirect`：夜间 Honk Final 兜底直连巡检脚本。
  - `/usr/libexec/zora-realip`：LuCI 反向代理真实客户端 IP 日志透传补丁。
  - `/www/cgi-bin/zora-upload`：需 LuCI 根会话令牌认证的备份/订阅上传端点。
  - `/etc/init.d/zora-watch`、` /usr/share/rpcd/acl.d/zora-core.json`。

### 前端 (`luci-theme-zora`)

```
luci-theme-zora/
├── ucode/template/themes/zora/
│   ├── header.ut                 # 顶栏壳层、防闪烁主题初始化脚本、安全告警条
│   ├── footer.ut                 # 页脚元信息与菜单脚本挂载
│   └── sysauth.ut                # Glass 登录页模板
├── htdocs/luci-static/
│   ├── zora/
│   │   ├── cascade.css           # 令牌驱动样式系统（Soft-Frost Light & Obsidian Glass）
│   │   └── logo.svg              # 品牌 SVG 图标
│   └── resources/
│       ├── menu-zora.js          # 顶栏交互、全路由菜单弹窗、Command Palette (K)
│       ├── view/zora/
│       │   └── overview.js       # Bento 控制台主视图、轮询调度与 Device Inspector 抽屉
│       └── zora/
│           ├── rpc.js            # ubus RPC 封装、Bento 默认布局与远端偏好同步
│           ├── widgets.js        # Bento 通用卡片渲染（WAN Pulse / Flows / AutoDirect / DNS / Events / Curfew / QoS）
│           ├── live_chart.js     # 对称中心轴实时吞吐 SVG 波形
│           ├── proxy_map.js      # 零 CDN 世界拓扑图、代理节点账本与 WG QR 渲染
│           ├── device_timeline.js# 客户端上下线跳变时光轴（逐秒 / 1m / 5m / 15m / 1h）
│           ├── settings.js       # 6 分区一体化设置页（外观/安全/订阅/QoS/WG/系统）
│           └── qrcode.js         # 离线零依赖 SVG 二维码生成器
└── root/usr/share/
    ├── luci/menu.d/luci-theme-zora.json
    └── rpcd/acl.d/luci-theme-zora.json
```

---

## 安装

### 方式一：Shell 安装包（推荐，适用于所有架构）

```sh
tar -xzf zora-*.tar.gz
cd zora-*
sh install.sh
```

可选参数：`sh install.sh --no-start`（仅部署文件，不立即启动服务）。

### 方式二：APK 包（OpenWrt 24.10+ / 25.x）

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

> **安全逃生舱**：若需临时切回原版主题，可在界面 `设置 · 外观与画布` 中一键切换，或在终端执行 `uci set luci.main.mediaurlbase='/luci-static/bootstrap' && uci commit luci`。

---

## 卸载

```sh
sh uninstall.sh
```

卸载脚本会停止 `zora-watch` 与 `zora-dnslearn`，恢复 `dispatcher.uc.zora-orig`，移除 `zora_block` / `zora_limit` / `zora_tag` 内核表，清理 `/etc/zora/` 与前端静态资源，并重载 `fw4` 与 `rpcd`。

---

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
```

---

## 测试

在 OpenWrt 路由器端（或完整 Lua 5.1 + `luci.jsonc` / `nixio` 环境）运行回归测试套件：

```sh
lua test/run_tests.lua
```

---

## 许可

[Apache-2.0](LICENSE)
