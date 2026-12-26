<div align="center">

# luci-app-wrtbox

sing-box 图形面板 · OpenWrt 25+ · 全架构通用

[![OpenWrt](https://img.shields.io/badge/OpenWrt-25%2B%20(apk)-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![Core](https://img.shields.io/badge/Core-reF1nd%2Fsing--box-6E44FF?style=flat-square)](https://github.com/reF1nd/sing-box-releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-orange?style=flat-square)](Makefile)

</div>

## 界面

![概览页](docs/images/overview-20261206.png)

## 安装

**一键安装（OpenWrt 25+）**

CDN（脚本与安装包都走 CDN）：

```sh
wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtbox@main/install.sh | sh
```

直连：

```sh
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtbox/main/install.sh | sh -s -- --direct
```

自动获取最新 Release 的主包与中文语言包并安装；安装包默认用 `https://ghfast.top/` 加速下载，可用 `--cdn <前缀>` 更换。

支持 `-n` 演练、`--tag <tag>` 指定版本、`--no-i18n` 跳过中文包，用 `sh install.sh -h` 查看全部参数。

**手动安装**

下载 [Releases](https://github.com/OpenSourceVision/luci-app-wrtbox/releases) 中的 `luci-app-wrtbox-*.apk`（及 `luci-i18n-wrtbox-zh-cn-*.apk`），上传至 `/tmp` 后安装：

```sh
apk add --allow-untrusted /tmp/luci-app-wrtbox-*.apk
apk add --allow-untrusted /tmp/luci-i18n-wrtbox-zh-cn-*.apk
```

## 依赖

安装后自动检测：已装则跳过，源内有则安装，内核已内建则记 `n/a`；固件升级后于下次启动重新检测。

| 场景 | 依赖包 |
| :--- | :--- |
| TUN | `kmod-tun` `nftables` |
| eBPF | `kmod-veth` `kmod-sched-core` `kmod-sched` |
| TProxy | `kmod-nft-tproxy` `kmod-nft-socket` `kmod-nft-queue` |
| 通用 | `kmod-inet-diag` `ca-bundle` |

```sh
apk update && apk add kmod-tun kmod-inet-diag kmod-veth kmod-sched-core \
  kmod-sched kmod-nft-tproxy kmod-nft-socket kmod-nft-queue nftables
```

`kmod-*` 须与固件内核严格一致，请用本机包管理器安装，不要跨设备拷贝。

## 卸载

**CDN**

```sh
wget -qO- https://cdn.jsdelivr.net/gh/OpenSourceVision/luci-app-wrtbox@main/uninstall.sh | sh
```

**直连**

```sh
wget -qO- https://raw.githubusercontent.com/OpenSourceVision/luci-app-wrtbox/main/uninstall.sh | sh
```

清掉包、配置、订阅、内核、计划任务、nft 表与缓存，依赖包保留。两者均不通时给 raw 地址加 `https://ghfast.top/` 前缀。

| 参数 | 作用 |
| :--- | :--- |
| `-n` | 演练，只打印不执行 |
| `-y` | 跳过确认 |
| `-k` | 保留配置与订阅 |
| `-b` | 执行前备份到 `/root` |

## 模板

两份配置可直接套用，订阅地址为占位符，导入后替换 `providers[0].url` 即可。

| 文件 | 入站 | 说明 |
| :--- | :--- | :--- |
| [openwrt-tun.json](templates/openwrt-tun.json) | `tun` | 兼容优先，需 `/dev/net/tun`、nftables |
| [openwrt-ebpf.json](templates/openwrt-ebpf.json) | `ebpf` | 无设备无路由改动，需内核 BPF/TC 与 cgroup v2 |


## 文档

[运行模式：TUN 与 eBPF](docs/runtime-modes.md) — 区别和特点。

## 目录

| 用途 | 路径 |
| :--- | :--- |
| 内核 | `/usr/libexec/wrtbox/sing-box` |
| 配置 | `/etc/wrtbox/profiles/` |
| 运行配置 | `/etc/wrtbox/active.json` |
| 插件设置 | `/etc/config/wrtbox` |
