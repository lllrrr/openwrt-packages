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

## 核心特性

- **零构建 Liquid Glass 主题壳** — 原生 ucode + Vanilla JS，支持暗色 / 浅色 / 跟随系统、Flat / Liquid Glass 质感切换、纯色与壁纸、中英实时同步及移动端底部抽屉。
- **纯 Rust + CO-RE eBPF 引擎（`zorad`）** — `6.2 MB` 静态 `musl` 二进制，Linux `6.6+` 零重定位 TCX 与 `honk` 共存，旧内核自动降级。
- **四向实时遥测与时刻透视** — 直连/代理 × 上/下行实时波形、离线世界拓扑、24 小时设备上下线动态，任意时间点一键下钻设备、应用、连接与 DNS。
- **精准规则与零中断防护** — 独立 `nftables` 表（`inet zora_block` / `zora_limit` / `zora_tag`）与 `dnsmasq SIGHUP` 热加载，绝不触发 `fw4 reload`。
- **能力自适应与安全回退** — 无代理、无 `qosmate`、无 `tcpdump` 均可优雅降级；支持 `luci-theme-bootstrap` 一键回退与 `/etc/init.d/zorad rollback` 回滚 v3 Lua。
- **开放外部面板 API** — 内置 `:9530` HTTP/WebSocket API（155 个外部 RPC、Token 权限隔离、`1 Hz` RFC 7396 增量推送）。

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

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/rheatin/Zora/main/get-zora.sh)"
```

<sub>没有 `curl` 可替换为 `wget -qO-`。支持 `--theme-only -y`（仅装主题，零后端依赖）、`--full --mirror https://ghfast.top/ -y`（镜像加速）、`--uninstall -y`（卸载并恢复 Bootstrap）。</sub>

<details>
<summary><strong>其他安装方式、热更新、回滚与卸载</strong></summary>

#### OpenWrt 25.12+ 原生 `.apk`
从 [GitHub Releases](https://github.com/rheatin/Zora/releases/latest) 下载对应架构（`x86_64` / `aarch64_cortex-a53`）包至 `/tmp`：

```sh
apk add --allow-untrusted /tmp/zora-core_*.apk /tmp/luci-theme-zora_*.apk
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
/etc/init.d/rpcd restart
```

#### 全版本通用 `.tar.gz`（OpenWrt `23.05 / 24.10 / 25.12+`）

```sh
sha256sum -c zora-*.tar.gz.sha256
tar -xzf zora-*.tar.gz && cd zora-*
sh install.sh   # 可选参数：--theme-only | --v4 | --v3
uci set luci.main.mediaurlbase='/luci-static/zora' && uci commit luci
```

#### 运维命令

```sh
# SHA-256 热更新
ubus call zora.core updatecheck '{"force":true}'
ubus call zora.core updateapply

# 秒级回滚至 v3 Lua 后端（配置 100% 兼容）
/etc/init.d/zorad rollback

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
| **架构** | `x86_64` / `aarch64` 静态 `musl` 二进制 | 其他架构可用 `install.sh --v3` 或 `--theme-only` |
| **OpenWrt** | 首选 `25.12+`（`apk`），兼容 `23.05 / 24.10`（`opkg`） | 安装脚本自动识别包管理器 |
| **内核 / eBPF** | Linux `6.6+` 启用 `zora_tcx.bpf.o`（0 条 CO-RE 重定位） | `< 6.6` 自动回退 `conntrack` + `dnsmasq` / `tcpdump` |
| **内存自适应** | 域名上限 `15k–150k`、RSS 水位线 `96–160 / 128–256 MiB` | 按 `/proc/meminfo` 自动缩放，可在设置微调 |
| **核心组件** | `nftables`、`dnsmasq`、`rpcd`、`uhttpd-mod-ubus`、`curl`、`ca-bundle` | 仅主题模式只需 `luci-base` |

```sh
# OpenWrt 25.12+ (apk) — 按需可选依赖
apk add jq tcpdump wireguard-tools

# OpenWrt 23.05 / 24.10 (opkg) — 按需可选依赖
opkg install jq tcpdump wireguard-tools
```

</details>

<details>
<summary><strong>功能全景（14 张 Bento 卡片 · 7 个抽屉 · 8 栏设置）</strong></summary>

**仪表盘卡片（默认显示 13 张，`QoS` 检测到 `qosmate` 后可启用）**

| 卡片 | 核心能力 | 依赖 / 降级 |
|---|---|---|
| 终端 `Clients` | 4 向分流、搜索、排序、区间联动、终端透视 | 无代理时仅显示直连 |
| 网关 `Gateway` | CPU/内存/连接/磁盘、GeoIP、STUN NAT、快捷动作 | 缺 `.xdb` 跳过归属地 |
| 实时 `Real-Time` | 镜像 SVG 波形、`3m–All` + 日历、框选缩放、时刻透视 | 无代理时仅直连波形 |
| 拓扑 `Topology` | 离线世界地图、出口/入口/账本视图、节点切换 | 无代理隐藏代理弧线 |
| 动态 `Activity` | 24h 跳变式在线/离线时间轴（`Exact / 5m / 1h`） | 关闭 `presence` 自动停用 |
| 历史 `History` | 4 向堆叠柱图，点击任意时段下钻终端明细 | 无代理退化直连双色 |
| 延迟 `Latency` | 站点 HTTP 探针 + Proxy/WAN/DNS 延迟曲线 + 分流自检 | 无 `honk` 隐藏代理曲线 |
| 应用 `Apps` | 被动 AppID 排行、`今日 / 7天 / 自定义`、按应用/设备 | 仅基于域名/IP，绝不纯端口猜 |
| 连接 `Flows` | 实时四元组流、冻结、行内归类、一键封禁域名/IP | 无代理仅直连 conntrack |
| 自动直连 `Auto-Direct` | 巡检兜底域名、直连测速、加入直连或指定策略组 | 写入需 `honk` + `jq`；其他代理只读 |
| 安全 `Security` | 登录审计、待审新设备、24h 攻击源 GeoIP、规则对账 | 反代真实 IP 需 `zora-realip` |
| 域名 `Domains` | DNSSEC、被动学习样本、拦截排行（`1h–All`）与放行 | 样本需 eBPF / `logqueries` / `tcpdump` |
| 宵禁 `Curfew` | 设备分组、三档隔离范围、永久/定时断网、端口模板 | `inet zora_block` 开箱即用 |
| 队列 `QoS` *(opt-in)* | 5 级 HFSC/CAKE 队列占比、DSCP 标记流与直连规则 | 需 `qosmate`；仅对直连流量生效 |

**7 个右侧抽屉与全局能力**：终端/应用/终端-应用透视器、时刻透视（4 级回溯）、时段终端明细、拓扑节点与代理账本、分流 IP 自检、分组与端口规则、流归类/组件库/WG 二维码/热更新弹窗；全局支持 `⌘K` 命令面板、8 栏设置中心（外观、防护、订阅、流控、隧道、通知、系统、日志）。

</details>

<details>
<summary><strong>架构流水线与 DSCP 队列映射</strong></summary>

```mermaid
flowchart LR
    UI["luci-theme-zora<br/>Zero-Build JS / CSS"] <-->|"ubus / :9530 WS"| D["zorad (Rust)<br/>165 RPCs · Tokio"]
    D <--> STORE["/etc/zora/*.json<br/>1h .jsonl.gz · tmpfs"]
    D <--> PROXY["honk / OpenClash / sing-box"]
    D -->|"SIGHUP"| DNS["dnsmasq (2.93+)"]
    D -->|"nft 增量对账"| K["eBPF TCX → zora_block → zora_limit → zora_tag (-160) → qosmate (-150)"]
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
<summary><strong>实机资源基准（v4.4.0）</strong></summary>

实测环境：`OpenWrt 25.12.7 · Linux 6.12.122 · x86_64 · 2 GB RAM`（满载 `113,086` 拦截域名 / `2,361` 封禁 IP）：

| 指标 | 实测值 |
|---|---|
| 二进制体积 | `6.2 MB`（内嵌 `zora_tcx.bpf.o` `80 KB`） |
| 常驻内存 | `VmRSS ~55.3 MiB` · `VmHWM ~70.7 MiB`（水位线 `158 / 238 MiB`） |
| `modules_snapshot`（9 模块） | `7 ms` |
| `appstats` / `dnsradar` / `snapshotslice` | `11 ms` / `10 ms` / `2 ms` |
| 闪存保护 | 1h `.jsonl.gz` 环状日志 + tmpfs，约削减 95% 写盘 |

</details>

<details>
<summary><strong>常用诊断命令与测试</strong></summary>

```sh
zorad status_detail
ubus call zora.core selfcheck
ubus call zora.core syshealth
nft list table inet zora_block
nft list table inet zora_tag

# 自动化测试
cargo test --workspace
node test/pbt_js.mjs
lua5.1 test/run_tests.lua
```

</details>

---

## 文档与协议

- [`docs/api.md`](docs/api.md) — 165 个 `zora.core` RPC 接口文档（`ubus` + `:9530` 外部面板 API）
- [`docs/v4-architecture.md`](docs/v4-architecture.md) — v4 纯 Rust + CO-RE eBPF 架构与安全模型
- [`demo/README.md`](demo/README.md) — 在线演示与本地静态预览说明
- [`AGENTS.md`](AGENTS.md) — 实机约束、环境踩坑与验证手册
- [`GLOSSARY.md`](GLOSSARY.md) — 领域术语表
- [`LICENSE`](LICENSE) — Apache-2.0
