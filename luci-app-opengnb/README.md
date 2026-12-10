# luci-app-opengnb

English | [简体中文](README.zh-CN.md)

Modern OpenWrt LuCI web interface for [OpenGNB](https://github.com/opengnb/opengnb) — an open-source, decentralized P2P virtual network with carrier-grade NAT (CGNAT) hole-punching capability.

Built with **pure client-side LuCI JavaScript (`view.*`)** and an **`rpcd` `ucode` backend plugin**, requiring **zero Lua dependencies** and working natively on OpenWrt 23.05, 24.10, and SNAPSHOT.

---

## Features

- **UCI Instance Management (`VPN -> OpenGNB -> Instances`)**
  - Manage multiple `full` (configuration directory + Ed25519 mutual authentication), `lite` (PSK quick-start), and `index` (`-P` public beacon) instances.
  - One-click service control (`Start` / `Restart` / `Stop`).
  - Built-in online modal editor for `node.conf`, `route.conf`, `address.conf`, and on-device Ed25519 keypair generation (`gnb_crypto`).
- **Live Runtime Telemetry (`VPN -> OpenGNB -> Status`)**
  - Auto-refreshes every 5 seconds via `gnb_ctl` shared memory (`gnb.map`) and `ubus` `service list`.
  - Displays per-peer link state (`Local Node`, `Direct P2P`, `Indirect / Probing`), virtual IPv4/IPv6, observed WAN endpoints, ping latency (`ms`), and RX/TX traffic counters.
  - Automatically redacts live symmetric session keys (`crypto_key`, `key512`, `shared_secret_sha512`) from diagnostic output before returning data over `ubus`/HTTP.
- **5-Step Multi-Node Mesh Wizard (`VPN -> OpenGNB -> Mesh Wizard`)**
  - Web adaptation of the OpenGNB interactive TUI configuration wizard:
    0. **Welcome & Topology**: Interactive 3-stage NAT hole-punching visualization.
    1. **Subnet Planning (`route.conf`)**: Plan 2–254 nodes (`1001` Index + `1002..1000+N` Peers, default `10.1.0.x`) with live IP allocation preview and raw `route.conf` override (supporting `net-to-net` LAN routing and `relay` forwarding).
    2. **Index Addressing (`address.conf`)**: Configure primary/backup Index servers (IPv4/IPv6/hostname) or edit raw `address.conf`.
    3. **Node Parameters (`node.conf`)**: Tune base UDP listen port, MTU, `multi-socket`, `unified-forwarding`, `crypto` (`xor`/`arc4`/`none`), `zip` compression, and passcode, with raw master template override.
    4. **Key Management, Generate, Deploy & Export**:
       - **Non-destructive Ed25519 Key Workflow**: Live inspection of `/etc/opengnb/wizard/staging/keys/` with **Create Keys**, **Add Missing Keys** (scale up nodes without breaking existing peer keys), and **Backup & Rebuild Keys** (archives previous keys to timestamped `staging/keys_YYYYMMDD_HHMMSS/` before recreating).
       - **Companion Deployment Guide (`OpenGNB_DEPLOY.md`)**: Automatically generates a localized deployment manual with network summary, node allocation table, firewall/CLI instructions, and in-browser preview/download.
       - **One-click Apply to This Router**: Deploys any generated `node_<id>` directly into `/etc/opengnb/<instance>`, configures UCI `full` mode (with `/tmp/gnb.<instance>.map` in RAM to avoid flash wear), and reloads `procd`.
       - **One-click `.tar.gz` Download**: Exports individual peer bundles (`opengnb-node_1002.tar.gz`) or the full mesh archive (`node_*` + `OpenGNB_DEPLOY.md`) directly from the browser.
- **Internationalization**
  - Ships complete English templates (`po/templates/opengnb.pot`) and Simplified Chinese translations (`po/zh_Hans/opengnb.po`).

---

## Directory Layout

```text
luci-app-opengnb/
├── Makefile
├── htdocs/luci-static/resources/view/opengnb/
│   ├── instances.js          # UCI instances + online config/key modal editor
│   ├── status.js             # Live gnb_ctl peer mesh & NAT traversal status
│   └── wizard.js             # 5-step multi-node mesh generator & exporter
├── po/
│   ├── templates/opengnb.pot # Gettext template
│   └── zh_Hans/opengnb.po    # Simplified Chinese localization
└── root/usr/share/
    ├── luci/menu.d/luci-app-opengnb.json
    └── rpcd/
        ├── acl.d/luci-app-opengnb.json
        └── ucode/opengnb.uc  # rpcd ucode backend (zero shell injection)
```

---

## Building with OpenWrt Buildroot / SDK

Prerequisite: the `opengnb` base package (`net/opengnb`, OpenGNB >= 1.6.9 with `procd` UCI integration).

### Method 1: Clone into `package/`

```bash
cd /path/to/openwrt
./scripts/feeds update -a
./scripts/feeds install -a

git clone https://github.com/opengnb/luci-app-opengnb.git package/luci-app-opengnb

make defconfig
make package/luci-app-opengnb/compile V=s
```

### Method 2: Copy into `feeds/luci/applications/`

```bash
cp -r luci-app-opengnb /path/to/openwrt/feeds/luci/applications/
./scripts/feeds update luci
./scripts/feeds install -a -p luci
make package/luci-app-opengnb/compile V=s
```

### Installing on an OpenWrt Router

```bash
# opkg-based releases (23.05 / 24.10)
opkg install opengnb_*.ipk luci-app-opengnb_*.ipk luci-i18n-opengnb-zh-cn_*.ipk
/etc/init.d/rpcd restart

# apk-based SNAPSHOT
apk add --allow-untrusted opengnb_*.apk luci-app-opengnb_*.apk luci-i18n-opengnb-zh-cn_*.apk
/etc/init.d/rpcd restart
```

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE) (`SPDX-License-Identifier: Apache-2.0`), consistent with upstream OpenWrt LuCI applications.
