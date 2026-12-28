# Yukika (`luci-app-yukika`)

**简体中文** | [English](./README_EN.md)

[![Version](https://img.shields.io/badge/version-v1.2.0-5e72e4.svg)](https://github.com/sukibayashi/luci-app-yukika/releases)
[![OpenWrt](https://img.shields.io/badge/ImmortalWrt%20%2F%20OpenWrt-24.10%2B-00b5e2.svg)](https://immortalwrt.org/)
[![Sing-Box](https://img.shields.io/badge/sing--box-1.12%2B-6f42c1.svg)](https://sing-box.sagernet.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-28a745.svg)](./LICENSE)

**Yukika** 是一款专为 **ImmortalWrt / OpenWrt 24.10+**（如 NanoPi R2S 等轻量软路由）打造的**轻量化透明代理插件**，基于单个 `sing-box 1.12` 进程运行。

> **核心理念**：省内存、不折腾、开机即稳。没有多余后台进程，停止后干净还原网络。

---

## 为什么选 Yukika？

- **极简省内存**
  - 只跑一个 `sing-box` 进程，日常内存约 **40~60 MB**，1GB 内存小软路由也能轻松长期运行。
  - 直连流量直接走本地宽带，不绕弯、不拖慢网速。
- **轻松管理多节点 & 2 秒热切换**
  - 支持粘贴 `hysteria2://`、`hy2://`、`vless://`（含 EdgeTunnel 与 Reality）、`trojan://` 链接批量导入，也支持订阅自动更新。
  - 内置**一键真连接测速**，点表头就能按延迟排序，支持多选删除；点「切换启用」约 2~4 秒即可无感切换节点。
- **指定网站单独分流**
  - 想让某些网站走特定节点、强制直连或拦截？在「自定义分流规则」里填上域名选好节点就行，未用到的节点不会额外占内存。
- **开箱即用的防卡顿与常见应用兼容**
  - **游戏与加速器友好**：内置 Steam / Epic 满速下载、暴雪战网登录、EA / Apex、反作弊组件与常见游戏加速器的直连规则，不用为了打游戏手动关代理。
  - **日常应用省心**：内置 Bilibili 直播推拉流、Windows Update、PayPal（避免机房 IP 风控，同时保留指纹/人脸所需验证通道）等实用直连优化。
  - **不卡顿、不断流**：默认使用全协议兼容的远端 DNS（`8.8.8.8`）与温和的 Hysteria2 默认带宽，避免常见的假死与限速问题；支持局域网 `1070` 共享代理端口。
- **自带中 / 英界面切换**
  - 页面右上角一键切换 `中文 | EN`，不用另装语言包。
- **规则自动维护**
  - 默认每周二 `07:00` 自动更新一次规则集，跑完即退出，不占常驻内存。

---

## 使用前提

- 固件：**ImmortalWrt 24.10+** 或 **OpenWrt 24.10+**（`firewall4 / nftables`）
- 依赖：`luci-base`、`sing-box`（`>= 1.12.0`）、`kmod-tun`、`curl`、`ca-bundle`、`ucode`、`ucode-mod-uci`

---

## 快速安装

### 方法一：直接下载 `.ipk` 安装（推荐）

1. 在本页面右侧 [**Releases**](https://github.com/sukibayashi/luci-app-yukika/releases) 下载最新的 `luci-app-yukika_<版本>_all.ipk`。
2. 上传到路由器的 `/tmp` 目录，SSH 登录后执行：

```sh
opkg update
opkg install sing-box kmod-tun curl ca-bundle ucode ucode-mod-uci
opkg install /tmp/luci-app-yukika_*_all.ipk
```

3. 刷新路由器后台，在 **服务 → Yukika** 即可开始使用。

### 方法二：自己打包 `.ipk`（无需 SDK）

电脑装有 Python 3 或 Linux/WSL 即可 1 秒打包，产物会生成在 `dist/` 目录：

```bash
# Windows / Linux / macOS
python3 build-ipk.py

# Linux / WSL
bash build-ipk.sh
```

---

## 卸载方法

```sh
opkg remove luci-app-yukika
```

卸载或暂停代理时，会自动清理虚拟网卡、防火墙和临时 DNS 配置，完整恢复本地原生宽带直连，不污染系统原有设置。

---

## 说明与协议

- 本项目仅供学习交流与合法网络测试使用，请遵守当地法律法规。
- 基于 [MIT License](./LICENSE) 开源。
