# Yukika (`luci-app-yukika`)

**简体中文** | [English](./README_EN.md)

[![Version](https://img.shields.io/badge/version-v1.9.10-5e72e4.svg)](https://github.com/sukibayashi/luci-app-yukika/releases)
[![OpenWrt](https://img.shields.io/badge/ImmortalWrt%20%2F%20OpenWrt-24.10%2B-00b5e2.svg)](https://immortalwrt.org/)
[![Sing-Box](https://img.shields.io/badge/sing--box-1.12%2B-6f42c1.svg)](https://sing-box.sagernet.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-28a745.svg)](./LICENSE)

**Yukika** 是一款专为 **ImmortalWrt / OpenWrt 24.10+**（纯 `firewall4 / nftables`）与轻量级 ARM64/x86 软路由（如 NanoPi R2S）打造的**极简、低内存、单进程 `sing-box 1.12` TUN 透明代理 LuCI 插件**。

> 无需 `luci-compat`，零常驻后台轮询，零 `geoip.dat / geosite.dat` 膨胀，开箱即用。

---

## 核心特性

- **单进程 `sing-box 1.12` TUN + 内核级 GeoIP 零拷贝直连**
  - 利用原生二进制 `.srs` 规则集与 `route_exclude_address_set`，直连网段流量在内核层直接走本地宽带（0ms 转发开销，完美兼容低延迟在线游戏与 FullCone NAT）。
- **多协议多节点热切换 & 真连接延迟测速**
  - 支持 `hysteria2://`、`hy2://`、`vless://`（含 EdgeTunnel WS `?ed=2048` 与 Reality）、`trojan://` 单条/批量链接导入、Base64 自动解码与 EdgeTunnel 自适应订阅。
  - 按需启动临时 `sing-box` 并行测试真连接延迟，支持点击表头按延迟升序/降序排列与多选批量删除，测速完毕立即退出，零常驻开销。
- **自定义按域名分流规则（独立节点指定）**
  - 可将指定网站域名或 IP/CIDR 强制路由到任意已导入节点（不限协议）、主代理、宽带直连或拦截。
  - 按需加载：仅主节点与已启用分流规则实际引用的节点会写入配置；下拉框按真连接延迟自动排序并展示 `IP:端口`；订阅刷新自动按备注与地址无缝续接。
- **稳定性与防卡顿深度调优 (`v1.9.10`)**
  - **Bilibili 直播推拉流全域名直连补齐**：新增 `bilivideo.com`、`bilivideo.cn`、`bilivideo.net`、`biliapi.net`、`biliapi.com`、`acgvideo.com`、`b23.tv` 直连规则，确保直播推流（SRT/RTMP/HTTPS）、拉流 CDN 与接口解析 100% 走本地直连 DNS，避免偶发解析偏移。
  - **暴雪战网登录 + Windows Update 全链路直连补齐**：新增暴雪战网核心与风控校验域名（`battle.net`、`blizzard.com`、`blz-contentstack.com`、`blzddist1/2-a.akamaihd.net`、`bnetcmsus-a.akamaihd.net`、`blizzard-api/client-api.arkoselabs.com`）、网易授权辅助域（`126.net`、`127.net`、`163yun.com`、`netstatic.net`）、`windowsupdate.com` 及 `223.252.234.0/24`、`137.221.64.0/24` 直连 CIDR，彻底修复 `geoip-cn` 网段空洞与登录双出口 IP 分裂导致的战网登录失败问题。
  - **2 秒无感秒切节点（修复 procd 停止等待超时）**：将停止清理移入标准 `service_stopped()` 钩子并在热切换期间保留 `dnsmasq` 接管配置免重复重启，彻底消除节点切换 20 秒 RPC 超时与界面无刷新问题，点击「切换启用」即可在 2 秒内完成热切换并即时更新状态。
  - **全协议通用远端 DNS (`8.8.8.8:53`) + EdgeTunnel 自动防呆**：默认远端 DNS 采用 `TCP DNS over Proxy`（`8.8.8.8:53`），避免隧道内套 DoH HTTP/2 长连接假死，同时彻底解决 Cloudflare EdgeTunnel 节点无法反连 `1.1.1.1` 导致的断网问题（若手动配置 `1.1.1.1` 并切至 EdgeTunnel 亦会自动安全回退至 `8.8.8.8`）。
  - **Hysteria2 温和甜点带宽默认 (`15 / 50 Mbps`)**：导入与新建 Hysteria2 节点默认采用温和发包值（并支持填 `0 / 0` 切换纯 BBR），兼顾短视频/流媒体极速起播，同时避免过高 Brutal 速率触发运营商 UDP QoS 限速。
  - **游戏下载满速 + 加速器/反作弊直连兼容**：默认直连名单已内置完整的 Steam / Epic 下载调度与 CDN 域名，以及主流游戏加速器（如雷神 `leigod.com` / `nn.com`）、EA / Respawn（Apex）与 Easy Anti-Cheat（`epicgames.dev` / `easyanticheat.net` / `eac-cdn.com`）直连规则，避免代理与游戏加速器双出口冲突，无需手动暂停代理即可畅玩。
  - 精准 `protocol: dns` + `port: 53`（UDP/TCP）劫持并自动重启 `dnsmasq` 应用 `conf-dir`，彻底斩断 `sing-box ↔ dnsmasq` 回环并保护非 53 端口二进制协议；搭配 `udp_timeout=60s`、`tun_mtu=1500`、`GOMEMLIMIT=64MiB / GOGC=50`，彻底告别 GC 抖动。
  - 支持远端 UDP 策略切换（默认宽带直连 + 拒绝远端 QUIC UDP/443，保障实时语音直连与浏览器瞬切 TCP）及局域网共享 `1070` SOCKS5/HTTP 混合端口。
- **内置中 / 英一键切换**
  - 界面右上角提供 `中文 | EN` 胶囊按钮，无需额外安装 `luci-i18n` 语言包。
- **纯原生现代 LuCI JS View + 自动化规则引擎**
  - 内置独立规则更新脚本 `/usr/bin/yukika-update.sh`（默认每周二 `07:00` 通过 Cron 静默更新，智能选择 jsDelivr CDN / GitHub 原站，跑完即退）。

---

## 环境要求

- 系统：**ImmortalWrt 24.10+** 或 **OpenWrt 24.10+**（`firewall4` / `nftables`）
- 依赖包：`luci-base`、`sing-box`（`>= 1.12.0`）、`kmod-tun`、`curl`、`ca-bundle`、`ucode`、`ucode-mod-uci`

---

## 安装方法

### 方式一：下载 Releases 成品 `.ipk` 安装（推荐）

1. 前往本仓库右侧 [**Releases**](https://github.com/sukibayashi/luci-app-yukika/releases) 页面，下载最新版的 `luci-app-yukika_<version>_all.ipk`。
2. 上传至路由器 `/tmp` 目录，SSH 登录路由器执行：

```sh
opkg update
opkg install sing-box kmod-tun curl ca-bundle ucode ucode-mod-uci
opkg install /tmp/luci-app-yukika_*_all.ipk
```

3. 刷新 LuCI 后台，在顶部菜单 **服务 → Yukika** 即可打开使用。

### 方式二：零 SDK 自行打包 `.ipk`

本仓库自带零依赖打包脚本，无需编译完整 OpenWrt SDK 即可在 Windows / Linux / macOS 上 1 秒生成标准 `.ipk`：

```bash
# 跨平台（Windows / Linux / macOS，需 Python 3）
python3 build-ipk.py

# Linux / WSL
bash build-ipk.sh
```

打包产物将生成在 `dist/luci-app-yukika_<version>_all.ipk`。

---

## 卸载方法

```sh
opkg remove luci-app-yukika
```

停止或卸载时会自动销毁 TUN 网卡、清理 `nftables` / `ip rule` 规则，并移除临时 `dnsmasq` 配置文件，完整还原原生宽带直连，不修改 `/etc/config/dhcp`。

---

## 免责声明与开源协议

- 本项目仅供学习交流与合法网络测试研究使用，请严格遵守当地法律法规。
- 本项目基于 [MIT License](./LICENSE) 开源。
