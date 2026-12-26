<div align="center">

# luci-app-wrtmimi

mihomo 图形面板 · OpenWrt 25+ · 全架构通用

[![OpenWrt](https://img.shields.io/badge/OpenWrt-25%2B%20(apk)-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![Core](https://img.shields.io/badge/Core-MetaCubeX%2Fmihomo-6E44FF?style=flat-square)](https://github.com/MetaCubeX/mihomo)
[![License](https://img.shields.io/badge/License-Apache--2.0-orange?style=flat-square)](Makefile)

</div>

## 安装

**一键安装（OpenWrt 25+）**

```sh
wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
```

jsDelivr 镜像（任选可达的；`cdn.jsdelivr.net` 缓存更新较慢时可换其它）：

```sh
wget -qO- https://fastly.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
wget -qO- https://gcore.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
wget -qO- https://testingcf.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/install.sh | sh
```

直连：

```sh
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtmimi/main/install.sh | sh -s -- --direct
```

**手动安装**

下载 [Releases](https://github.com/OpenSourceVision/luci-app-wrtmimi/releases) 中的 `luci-app-wrtmimi-*.apk` 及 `luci-i18n-wrtmimi-zh-cn-*.apk`，上传至 `/tmp` 后安装：

```sh
apk add --allow-untrusted /tmp/luci-app-wrtmimi-*.apk
apk add --allow-untrusted /tmp/luci-i18n-wrtmimi-zh-cn-*.apk
```

## 依赖

安装后自动检测：已装则跳过，源内有则安装，内核已内建则记 `n/a`；固件升级后于下次启动重新检测。

| 场景 | 依赖包 |
| :--- | :--- |
| TUN | `kmod-tun` `nftables` |
| TProxy | `kmod-nft-tproxy` `kmod-nft-socket` `kmod-nft-queue` |
| 通用 | `kmod-inet-diag` `ca-bundle` |

`kmod-*` 须与固件内核严格一致，请用本机包管理器安装，不要跨设备拷贝。

## 卸载

```sh
wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/uninstall.sh | sh
```

备用镜像：`https://fastly.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/uninstall.sh`、`https://gcore.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtmimi@main/uninstall.sh`。

清掉包、配置、订阅、内核、计划任务、nft 表与缓存，依赖包保留。支持 `-n` 演练、`-y` 跳过确认、`-k` 保留配置、`-b` 备份到 `/root`。

## 目录

| 用途 | 路径 |
| :--- | :--- |
| 内核 | `/usr/libexec/wrtmimi/mihomo` |
| 配置 | `/etc/wrtmimi/profiles/`（YAML） |
| 运行配置 | `/etc/wrtmimi/active.yaml` |
| 插件设置 | `/etc/config/wrtmimi` |
