<div align="center">

<img src="luci-theme-zora/htdocs/luci-static/zora/logo.svg" width="64" height="64" alt="Zora Logo" />

<h1>Zora</h1>

<p>现代、轻量的 OpenWrt 控制台与纯 Rust + CO-RE eBPF 访问控制引擎</p>

<p>
  <a href="https://zora-demo.rheatin.workers.dev/"><img src="https://img.shields.io/badge/Live%20Demo-Cloudflare-F38020?style=flat-square" alt="Live Demo" /></a>
  <a href="https://github.com/rheatin/Zora/releases/latest"><img src="https://img.shields.io/github/v/release/rheatin/Zora?style=flat-square&color=2563EB" alt="Latest Release" /></a>
  <a href="https://github.com/rheatin/Zora/actions/workflows/build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rheatin/Zora/build.yml?style=flat-square&label=Build" alt="Build CI" /></a>
  <a href="https://github.com/rheatin/Zora/actions/workflows/v4-build.yml"><img src="https://img.shields.io/github/actions/workflow/status/rheatin/Zora/v4-build.yml?style=flat-square&label=v4%20Rust%2FeBPF" alt="v4 Rust/eBPF CI" /></a>
  <img src="https://img.shields.io/badge/OpenWrt-23.05%20%7C%2024.10%20%7C%2025.12%2B-0D9488?style=flat-square" alt="OpenWrt Versions" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-059669?style=flat-square" alt="Apache-2.0 License" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README_EN.md">English</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://zora-demo.rheatin.workers.dev/">在线演示</a> ·
  <a href="#preview">界面预览</a> ·
  <a href="#install">快速安装</a> ·
  <a href="#details">架构与详情</a> ·
  <a href="docs/api.md">API 文档</a>
</p>

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dashboard-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dashboard-light.webp" />
  <img src="docs/assets/dashboard-dark.webp" alt="Zora Dashboard" width="100%" />
</picture>

</div>

<br />

Zora（`zora-core` / `zorad` + `luci-theme-zora`）面向 OpenWrt 23.05–25.12+，在一块安静、高密度的 Liquid Glass 仪表盘里持续回答三个问题：**谁在网内、流量去往何处、谁被允许接入**。

> 直接体验：[**zora-demo.rheatin.workers.dev**](https://zora-demo.rheatin.workers.dev/)（纯前端脱敏模拟，无需路由器，随 `main` 分支自动更新）

---

## 三个独立解耦的核心组件

Zora 由三个边界清晰、可按需组合的组件构成，互不绑死：

| 组件 | 定位 | 可否独立使用 | 关键特点 |
|---|---|---|---|
| **`luci-theme-zora`**（主题与界面壳） | 零构建 OpenWrt LuCI 主题（ucode + Vanilla JS + CSS） | **可以**（`--theme-only` 单独安装，**零后端依赖**） | Dark / Light / Auto、Flat / Liquid Glass 光学玻璃、移动端底部抽屉；未装后端时自动退化为纯净原生 LuCI 主题 |
| **`zorad`**（核心后端守护进程） | 11 包纯 Rust + CO-RE eBPF 静态 `musl` 二进制 | 可无 UI 独立运行（提供 `ubus` + `:9530` API） | 零 Lua、零 `jq`；独立 `nftables` 表原子对账、双 SQLite WAL（`history.db` + `logs.db`）、177 个 RPC、3 通道非阻塞调度 |
| [**`zora-modules`**](https://github.com/rheatin/zora-modules)（独立签名扩展中心） | L2 热加载插件仓库（独立 GitHub 仓库与 CI 发布） | 按需下载安装，不影响核心升级 | 独立进程 + UDS 隔离、Ed25519 签名校验、多源 `index.json` 目录、同包热下发原生 LuCI 卡片（`luci/*.js`）与配置抽屉 |

> **如何理解模块化（L1 / L2）**：
> - **L1 内置模块**：如 `zora.autodirect`（自动直连），编译在 `zorad` 内，共享零拷贝状态与调度周期。
> - **L2 外部模块**：如 `zora.ap.ssh`（小米/高通 & `iw` AP SSH 监控），作为独立低权限进程运行，通过 UDS（`SO_PEERCRED` 校验）与宿主机通信，默认严格**只接受 Ed25519 签名包**，卸载默认保留用户 `data/`。
> - **宿主零耦合**：`rheatin/Zora` 主仓库与界面**不包含任何第三方插件代码**；插件通过 `manifest.json` 声明 `ui_module`，安装/升级时由 `zorad` 自动校验签名并将 `luci/*.js` 原子热下发到 `/www/luci-static/resources/zora/modules/`，前端按需懒加载。

---

## 核心特性

- **主题完全剥离，可单独安装** — `luci-theme-zora` 已与 `zorad` 后端彻底解耦，**零后端依赖**，只想美化 OpenWrt 原生 LuCI 后台的用户可单独安装主题包（`--theme-only` 或单装 `luci-theme-zora_*.apk`），不影响任何路由器服务。
- **零构建 L1 光学玻璃主题壳** — 原生 ucode + Vanilla JS，支持暗色 / 浅色 / 跟随系统、Flat / Liquid Glass（L1 光学玻璃导航轨）切换、纯色与壁纸、中英实时同步、移动端自适应输入比例与底部抽屉。
- **纯 Rust + CO-RE eBPF 引擎（`zorad`）** — 11 包纯 Rust 工作区编译的静态 `musl` 二进制，零 Lua 运行时、零 `jq`、零 `zora-update`/`zora-autodirect` Shell 脚本；Linux `6.6+` 零重定位 TCX 与 `honk` 共存，旧内核自动降级为纯 Rust `AF_PACKET` cBPF / `ctnetlink`（含软件流卸载检测与 procfs 回退）。
- **四向实时遥测与 3 通道非阻塞调度** — 直连/代理 × 上/下行实时波形、离线世界拓扑、24 小时设备上下线动态，任意时间点一键下钻设备、应用、连接与 DNS；**Lane A/B/C 三通道调度器**（跨 tick 绕开 LuCI `rpc.batch()` 队头阻塞）将慢插件彻底隔离于 `1s` 实时采样之外。
- **精准规则与零中断防护** — 独立 `nftables` 表（`inet zora_block` / `zora_limit` / `zora_tag`）与 `dnsmasq SIGHUP` 热加载，原子批处理 `nft -c -f -` 校验，绝不触发 `fw4 reload`。
- **双仓库完全解耦的签名模块生态** — 核心宿主仓库 **`rheatin/Zora`** 与外部插件仓库 [**`rheatin/zora-modules`**](https://github.com/rheatin/zora-modules) 100% 物理分离（宿主核心与 UI **零硬编码插件代码**）；支持**多源目录（`index.json`）**、版本历史定向安装/回滚（`prev_version`）、卸载默认保留 `data/`，以及**仅限官方签名包的 `luci/*.js` 同包热下发**。
- **开放外部面板 API 与独立 `:9530` 面板壳** — 内置 `:9530` HTTP/WebSocket API（OpenAPI 3.1.0，**11 条实时 `/api/v1/*` 路由** + 可选 `/` 零冗余独立面板壳，含原生文件上传/备份下载、**177 个 RPC**：`72` 读 + `95` 写 = `167` 外部 RPC，`10` 内部方法严禁外部调用；Token 权限隔离、`1 Hz` RFC 7396 增量推送与 `auth_ok`/一次性票据鉴权）；无代理、无 `qosmate`、无 `tcpdump` 均可优雅降级，支持 `luci-theme-bootstrap` 一键回退与 `zorad doctor` 服务诊断。

---

<a id="preview"></a>
## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.webp" alt="Dark Mode" width="100%" />
      <br /><sub>暗色默认 · Dark Liquid Glass</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.webp" alt="Light Mode" width="100%" />
      <br /><sub>浅色毛玻璃 · Light Frost</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/telemetry-dark.webp" alt="Telemetry" width="100%" />
      <br /><sub>四向遥测 · 应用识别 · 实时流 · 域名雷达</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/topology-switcher-dark.webp" alt="Topology" width="100%" />
      <br /><sub>离线世界拓扑 · 节点切换 · 代理账本</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/cmdk-dark.webp" alt="Command Palette" width="100%" />
      <br /><sub>全局命令面板 · ⌘K 快速跳转</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/mobile-dark.webp" alt="Mobile" width="100%" />
      <br /><sub>移动端适配 · 底部抽屉与悬浮 Dock</sub>
    </td>
  </tr>
</table>

---

<a id="install"></a>
## 快速安装

一键引导脚本（自动识别 `apk` / `opkg`、校验 SHA-256）：

#### 完整安装（`zorad` 后端 + `luci-theme-zora` 主题）

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
```

#### 仅安装 OpenWrt 主题（独立包，零后端依赖）

如果你只需要现代化的 OpenWrt LuCI 主题，不需要 `zorad` 遥测与控制后端：

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)" -- --theme-only -y
```

<sub>也可从 Releases 单独下载 `luci-theme-zora_*.apk` 执行 `apk add --allow-untrusted luci-theme-zora_*.apk`。没有 `curl` 可替换为 `wget -qO-`；支持 `--mirror https://ghfast.top/`（镜像加速）、`--uninstall -y`（卸载并恢复 Bootstrap）。</sub>

<details>
<summary><strong>其他安装方式、热更新、诊断与卸载</strong></summary>

#### OpenWrt 25.12+ 原生 `.apk`
`zora-core` 为架构专属包（`LUCI_PKGARCH:=$(ARCH_PACKAGES)`），已内含 `/usr/sbin/zorad`，零 Lua 依赖。从 [GitHub Releases](https://github.com/rheatin/Zora/releases/latest) 下载对应架构（`x86_64` / `aarch64_cortex-a53`）包至 `/tmp`：

```sh
apk add --allow-untrusted /tmp/zora-core_*.apk /tmp/luci-theme-zora_*.apk
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
/etc/init.d/rpcd restart
```

#### 全版本通用 `.tar.gz`（OpenWrt `23.05 / 24.10 / 25.12+`）

```sh
sha256sum -c zora-*.tar.gz.sha256
tar -xzf zora-*.tar.gz && cd zora-*
sh install.sh   # 可选参数：--theme-only | --no-start
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
```

#### 运维命令

```sh
# SHA-256 热更新
ubus call zora.core updatecheck '{"force":true}'
ubus call zora.core updateapply

# 服务状态与诊断
/etc/init.d/zorad status_detail
ubus call zora.core selfcheck

# 回退原版 Bootstrap 主题
uci set luci.main.mediaurlbase='/luci-static/bootstrap' && uci commit luci

# 卸载
apk del luci-theme-zora zora-core   # 或在 tarball 目录执行 sh uninstall.sh
```

</details>

---

<a id="details"></a>
## 架构与详情

<details>
<summary><strong>系统环境与可选依赖（apk / opkg）</strong></summary>

| 维度 | 说明 | 降级行为 |
|---|---|---|
| **架构** | `x86_64` / `aarch64` 静态 `musl` 二进制（零 Lua） | 其他架构可用 `--theme-only` 仅安装主题 |
| **OpenWrt** | 首选 `25.12+`（`apk`），兼容 `23.05 / 24.10`（`opkg`） | 安装脚本自动识别包管理器 |
| **内核 / eBPF** | Linux `6.6+` 启用 `zora_tcx.bpf.o`（0 条 CO-RE 重定位） | `< 6.6` / `--no-ebpf` 自动回退纯 Rust `AF_PACKET` cBPF + `conntrack` / dnsmasq |
| **内存自适应** | 存储分层 `tiny / balanced / archive`、域名上限与 RSS 水位线自适应 | 按 RAM / 可用闪存自动缩放，可在设置微调 |
| **核心组件** | `nftables`、`dnsmasq`、`rpcd`、`uhttpd-mod-ubus`、`curl`、`ca-bundle` | 仅主题模式只需 `luci-base` |

```sh
# OpenWrt 25.12+ (apk) — 按需可选依赖
apk add tcpdump wireguard-tools

# OpenWrt 23.05 / 24.10 (opkg) — 按需可选依赖
opkg install tcpdump wireguard-tools
```

</details>

<details>
<summary><strong>功能全景（15 张 Bento 卡片 · 7 个抽屉 · 9 栏设置）</strong></summary>

**仪表盘卡片（默认显示 13 张；`QoS` 与 `无线 APs` 为按需启用）**

| 卡片 | 核心能力 | 依赖 / 降级 |
|---|---|---|
| 终端 `Clients` | 4 向分流、稳定 `device_id`、解耦连接标识插槽（`setClientMeta`，无线 `6G/5G/2.4G` 与有线 `LAN` 徽章）、安全单 IP 封禁与合并撤销 | 无代理仅显示直连；无模块不显示连接徽章 |
| 网关 `Gateway` | CPU/内存/连接/磁盘、GeoIP、STUN NAT、快捷动作 | 缺 `.xdb` 跳过归属地 |
| 实时 `Real-Time` | 镜像 SVG 波形、`3m–All` + 日历、框选缩放、时刻透视 | 无代理时仅直连波形 |
| 拓扑 `Topology` | 离线世界地图、出口/入口/账本视图、节点切换 | 无代理隐藏代理弧线 |
| 动态 `Activity` | 24h 跳变式在线/离线时间轴（`Exact / 5m / 1h`） | 关闭 `presence` 自动停用 |
| 历史 `History` | 4 向堆叠柱图，支持点击单柱或一键打开 **4 维流量排行抽屉**（`设备 / 应用 / 代理 / 直连` × `今天 / 本周 / 本月 / 全部 / 自定义`） | 无代理退化直连双色 |
| 延迟 `Latency` | 站点 HTTP 探针 + Proxy/WAN/DNS 延迟曲线 + 分流自检 | 无 `honk` 隐藏代理曲线 |
| 应用 `Apps` | 被动 AppID 排行、`今日 / 7天 / 自定义`、按应用/设备 | 仅基于域名/IP，绝不纯端口猜 |
| 连接 `Flows` | 实时四元组流、协议筛选（`TCP / UDP / QUIC / ICMP`）与 `QUIC` 徽章、冻结、行内归类、一键封禁域名/IP | 无代理仅直连 conntrack |
| 自动直连 `Auto-Direct` | 内置 L1 模块（`zora.autodirect`）巡检兜底域名、直连测速、加入直连或指定策略组 | 写入需 `honk` 或兼容规则集；其他代理只读 |
| 安全 `Security` | 登录审计、待审新设备、24h 攻击源 GeoIP、规则对账 | 反代真实 IP 需 `zorad realip-patch` |
| 域名 `Domains` | DNSSEC、被动学习样本、拦截排行（`1h–All`）与放行 | 样本需 eBPF / `logqueries` / `tcpdump` |
| 宵禁 `Curfew` | 设备分组、三档隔离范围、永久/定时断网、端口模板 | `inet zora_block` 开箱即用 |
| 队列 `QoS` *(opt-in)* | 5 级 HFSC/CAKE 队列占比、DSCP 标记流与直连规则 | 需 `qosmate`；仅对直连流量生效 |
| 无线 `APs` *(opt-in)* | UniFi 风格 AP 健康 KPI、射频负载占比条、默认收起的终端明细、`列表 \| 流向` 拓扑，并向「终端」卡片发布无线频段标识 | 需从 `rheatin/zora-modules` 安装 `zora.ap.ssh`（同包签名热下发 `luci/ap_ssh.js`） |

**7 个右侧抽屉与全局能力**：终端/应用/终端-应用透视器（含设备合并/撤销与身份模式锁定）、时刻透视（4 级回溯）、时段终端明细、拓扑节点与代理账本、分流 IP 自检、分组与端口规则、流归类/组件库/WG 二维码/热更新弹窗；全局支持 `⌘K` 命令面板、**9 栏设置中心**（外观 `Appearance`、防护 `Guard`、订阅 `Feeds`、流控 `QoS`、隧道 `Tunnel (WG)`、通知 `Notify`、模块 `Modules`、系统 `System`、日志 `Logs`；标签页按需懒加载，`模块` 采用「已安装模块 / 模块目录」双区管理，严格仅签名默认模式，原生配置面板通过 `ui_module` 动态懒加载）。

</details>

<details>
<summary><strong>架构流水线与 DSCP 队列映射</strong></summary>

```mermaid
flowchart LR
    MOD["rheatin/zora-modules<br/>Ed25519 签名包 (bin + luci/*.js)"] -->|"HTTPS index.json · 一键热下发"| D["zorad (Rust)<br/>177 RPCs · Tokio · Module Broker"]
    MOD -.->|"0644 luci/*.js 动态懒加载"| UI["luci-theme-zora<br/>纯净宿主 · Zero-Build JS / CSS"]
    UI <-->|"ubus RPC（永久） / 可选 :9530 WS 遥测"| D
    D <--> STORE["/etc/zora/*.json<br/>history.db + logs.db + timeslice-blobs.db + tmpfs"]
    D <--> PROXY["honk / OpenClash / sing-box"]
    D -->|"SIGHUP"| DNS["dnsmasq (2.93+)"]
    D -->|"nft 原子批处理"| K["eBPF TCX → zora_block → zora_limit → zora_tag (-160) → qosmate (-150)"]
```

| DSCP | HFSC 队列 | 典型流量 |
|---|---|---|
| `ef` / `cs5` | `1:11` 实时 | 游戏 UDP、VoIP |
| `cs4` / `af41` | `1:12` 高优 | 视频会议、SSH / RDP |
| `cs0` | `1:13` 默认 | 日常网页与清洗后的默认流 |
| `af11` / `cs2` | `1:14` 低优 | 流媒体缓冲、网盘同步 |
| `cs1` | `1:15` 后台 | 下载、备份与镜像同步 |

> **内核限制提示**：`honk` 等 eBPF TPROXY 代理会终结客户端 TCP 并重新发起出站 socket，因此每应用 DSCP 仅作用于直连或绕过代理的流量，不作用于代理 TCP。

</details>

<details>
<summary><strong>实机资源基准（PVE CT 102 / VM 200 实测）</strong></summary>

实测环境：`PVE CT 102 / VM 200`（OpenWrt 静态 `musl` 构建，双 SQLite WAL 全量上线）：

| 指标 | PVE 实测值 |
|---|---|
| 静态 `musl` 二进制体积（stripped） | `zorad-x86_64-musl` `~8.2 MiB`（`8.17 MiB`） · `zorad-aarch64-musl` `~6.4 MiB` |
| VM 200 空载常驻内存（`VmRSS`） | `~8.1–8.9 MiB` |
| `history.db` 稳态内存（`VmRSS`） | `~3.65 MiB`（`Tiny`，`cache_size=-512`） / `~4.2–4.4 MiB`（`Balanced`/`Archive`，`cache_size=-2000`） |
| `logs.db` 稳态内存（`VmRSS`） | `~2.1–2.4 MiB`（50k 行上限 `<3.8 MiB`） |
| SQLite-only `history.db` 稳态闪存占用 | `Tiny (3d)` `1.91 MiB` · `Default (7d)` `3.57 MiB` · `Balanced (30d)` `10.08 MiB` · `Half-Year (180d)` `34.82 MiB` · `Year (365d)` `51.56 MiB`（90d 小时聚合折叠为日聚合） |
| 分配器与 procd 护栏（实测决策） | 保留 `musl mallocng`（环形缓冲释放后归还 **92.3%** RSS，对比 `mimalloc` 归还 **0%**）；分层自适应 `cache_size`（`-512` Tiny / `-2000` Balanced·Archive）；`procd` 设置 `ZORAD_NICE=5`，启动时自写入 `/proc/self/oom_score_adj` 为 `ZORAD_OOM_SCORE_ADJ=300` |
| 闪存保护 | `history.db` 900s 批写 + 独立 `logs.db` 与 `timeslice-blobs.db`（`Tiny` 层将 `/tmp/zora-logs.db` 置于 tmpfs） |

</details>

<details>
<summary><strong>常用诊断命令与测试</strong></summary>

```sh
/etc/init.d/zorad status_detail
ubus call zora.core selfcheck
ubus call zora.core syshealth
nft list table inet zora_block
nft list table inet zora_tag

# 自动化测试（在仓库根目录执行；cargo 需进入 zorad/）
(cd zorad && cargo test --workspace)
node test/check_openapi.mjs
node test/pbt_js.mjs
```

</details>

---

## 文档与协议

- [`docs/api.md`](docs/api.md) — 177 个 `zora.core` RPC 接口文档（`ubus` + `:9530` 外部面板 API，11 条实时 `/api/v1/*` 路由）
- [`docs/openapi-v4.yaml`](docs/openapi-v4.yaml) — External Panel API 规范契约（OpenAPI 3.1.0，含实时模块 Broker 与 CSP 沙箱 UI 路由）
- [`docs/v4-architecture.md`](docs/v4-architecture.md) — v4 纯 Rust + CO-RE eBPF 架构、双库存储与安全模型
- [`docs/module-sdk.md`](docs/module-sdk.md) — L1 / L2 模块 SDK、签名目录（`index.json`）、`luci/*.js` 同包热下发与动态 `ui_module` 懒加载指南
- [`rheatin/zora-modules`](https://github.com/rheatin/zora-modules) — 官方独立 L2 模块中心（含 Ed25519 签名发布与 `zora.ap.ssh` 插件）
- [`demo/README.md`](demo/README.md) — 在线演示与本地静态预览说明
- [`AGENTS.md`](AGENTS.md) — 实机约束、环境踩坑与验证手册
- [`GLOSSARY.md`](GLOSSARY.md) — 领域术语表
- [`LICENSE`](LICENSE) — Apache-2.0
