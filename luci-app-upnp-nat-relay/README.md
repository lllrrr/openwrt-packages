# luci-app-upnp-nat-relay

**简体中文** · [English](README.en.md)

<!-- release-version:start -->
当前版本：[v1.3.18-1](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/tag/v1.3.18-1)
<!-- release-version:end -->

将下游路由器的 UPnP 端口映射中继到上游 OpenWrt，适用于双路由器组网。插件过滤映射后，在独立的 nftables 链中同步 DNAT 规则。

[发布版本](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases) · [组网与排错](docs/REFERENCE.md)

## 适用环境

上游 OpenWrt 需要 firewall4 / nftables，并能访问下游路由器的 LAN 侧 UPnP IGD。若要从互联网访问，上游还需要可达的公网入口。运营商级 NAT（CGNAT）需要另外解决。

| OpenWrt | 包格式 | 支持情况 |
| --- | --- | --- |
| 25.12.x | APK | 推荐 |
| 24.10.x | IPK | 支持 |
| 23.05.x | IPK | 实验性 |

## 安装

从 [Releases](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases) 下载匹配的包并核对 `sha256sums.txt`。IPK 使用 `opkg install ./luci-app-upnp-nat-relay_*.ipk`。APK 优先使用[签名软件源](https://github.com/hello-yunshu/yun-openwrt-packages/blob/main/docs/INSTALL.md)，直接安装 APK 时请按 Release 说明操作。

<!-- release-download:start -->
- [Release 页面](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/tag/v1.3.18-1)
- IPK：[luci-app-upnp-nat-relay_1.3.18-r1_all.ipk](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/luci-app-upnp-nat-relay_1.3.18-r1_all.ipk)
- APK：[luci-app-upnp-nat-relay-1.3.18-r1.apk](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/luci-app-upnp-nat-relay-1.3.18-r1.apk)
- 校验：[sha256sums.txt](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/sha256sums.txt)
<!-- release-download:end -->

从旧包 `luci-app-upnp-bridge-relay` 迁移时，先卸载旧包。新包安装时会迁移旧 UCI 配置。

## 快速开始

1. 打开 LuCI **服务 → UPnP NAT Relay → 设置向导**，配置用于读取下游 UPnP 的接口。
2. 运行环境检查和预演，确认允许的端口和目标。默认过滤低位端口和拒绝列表中的端口。
3. 应用映射，从外网验证实际可达性。下游撤销映射后，插件会移除对应规则。

```sh
upnp-nat-relay --check-env
upnp-nat-relay --dry-run
upnp-nat-relay --status
```

> 启用 OpenClash 等代理软件时，可在设置页的 **Proxy compatibility** 中做只读兼容性检查：页面会显示已安装/运行中的代理、relay DNAT 状态、上游 WAN 信息以及可证明的运行时旁路条件。插件只管理自己的 DNAT，不会修改代理配置或重启代理；旧版本写入的 `lan_ac_traffic` 规则可按提示清理。

## 文档

[组网、配置与排错](docs/REFERENCE.md) · [上游代理兼容性](docs/PROXY_UPSTREAM_DRIFT.md)

## 许可证

[GPL-3.0](LICENSE)。
