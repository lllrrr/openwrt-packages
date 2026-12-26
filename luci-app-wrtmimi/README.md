<div align="center">

# luci-app-wrtmimi

**mihomo 图形面板 · 面向 OpenWrt 25+ · 全架构通用**

[![OpenWrt](https://img.shields.io/badge/OpenWrt-25%2B%20(apk)-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![Core](https://img.shields.io/badge/Core-MetaCubeX%2Fmihomo-6E44FF?style=flat-square)](https://github.com/MetaCubeX/mihomo)
[![License](https://img.shields.io/badge/License-Apache--2.0-orange?style=flat-square)](Makefile)

[安装](#安装) · [卸载](#卸载) · [依赖](#依赖) · [目录](#目录)

</div>

---

## 安装

在路由器 Shell 中执行：

```sh
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtmimi/main/install.sh | sh
```

### 手动安装

从 [Releases](https://github.com/OpenSourceVision/luci-app-wrtmimi/releases) 下载 APK 至 `/tmp`：

```sh
apk add --allow-untrusted /tmp/luci-app-wrtmimi-*.apk
apk add --allow-untrusted /tmp/luci-i18n-wrtmimi-zh-cn-*.apk
```

## 卸载

```sh
wget -qO- https://fastly.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@latest/uninstall.sh | sh
```

## 依赖

安装后自动检测：已装跳过，源内安装，内建记 `n/a`；固件升级后于下次启动重新检测。

| 场景 | 依赖包 |
| :--- | :--- |
| TUN | `kmod-tun` `nftables` |
| TProxy | `kmod-nft-tproxy` `kmod-nft-socket` `kmod-nft-queue` |
| 通用 | `kmod-inet-diag` `ca-bundle` |

> `kmod-*` 须与固件内核严格一致，请通过本机包管理器安装。

## 目录

| 用途 | 路径 |
| :--- | :--- |
| 内核 | `/usr/libexec/wrtmimi/mihomo` |
| 配置 | `/etc/wrtmimi/profiles/` |
| 运行配置 | `/etc/wrtmimi/active.yaml` |
| 插件设置 | `/etc/config/wrtmimi` |
