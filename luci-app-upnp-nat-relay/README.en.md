# luci-app-upnp-nat-relay

[简体中文](README.md) · **English**

<!-- release-version:start -->
Current version: [v1.3.18-1](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/tag/v1.3.18-1)
<!-- release-version:end -->

Relay UPnP port mappings from a downstream router through its upstream OpenWrt router using a dedicated nftables DNAT chain.

[Releases](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases) · [Setup guide (Chinese)](docs/REFERENCE.md)

## Requirements and installation

The upstream router needs firewall4 / nftables and access to the downstream router's LAN-side UPnP IGD. Internet access also requires a reachable public ingress.

OpenWrt 25.12.x uses APK, 24.10.x uses IPK, and 23.05.x support is experimental. Download the matching package and checksums from [Releases](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases). For APK, use the [signed Yun feed](https://github.com/hello-yunshu/yun-openwrt-packages/blob/main/docs/INSTALL.md) or follow the release instructions. Remove the old `luci-app-upnp-bridge-relay` package before migrating.

<!-- release-download:start -->
- [Release page](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/tag/v1.3.18-1)
- IPK: [luci-app-upnp-nat-relay_1.3.18-r1_all.ipk](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/luci-app-upnp-nat-relay_1.3.18-r1_all.ipk)
- APK: [luci-app-upnp-nat-relay-1.3.18-r1.apk](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/luci-app-upnp-nat-relay-1.3.18-r1.apk)
- Checksums: [sha256sums.txt](https://github.com/hello-yunshu/luci-app-upnp-nat-relay/releases/download/v1.3.18-1/sha256sums.txt)
<!-- release-download:end -->

## Get started

Open **Services → UPnP NAT Relay → Setup Wizard**. Select the interface that can reach the downstream router's LAN and preview the filtered mappings before applying them. The relay manages its own DNAT chain and never modifies proxy configuration; read-only proxy compatibility status and legacy OpenClash rule cleanup are available on the Settings page.

See [network setup and troubleshooting (Chinese)](docs/REFERENCE.md) and [proxy compatibility](docs/PROXY_UPSTREAM_DRIFT.md).

## License

[GPL-3.0](LICENSE).
