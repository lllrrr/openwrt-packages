# luci-app-rustdeskd

**luci-app-rustdeskd** is a modern OpenWrt LuCI web interface for managing a self-hosted **RustDesk Server** (`hbbs` ID/Rendezvous server and `hbbr` Relay server).

## Features

- **Overview Dashboard**:
  - Real-time status cards for **HBBS** and **HBBR** with independent one-click Start / Stop controls.
  - **Device Database** summary displaying registered terminal count (`db_v2.sqlite3`).
  - **WAN Firewall** quick toggle (`TCP 21115-21119`, `UDP 21116`) with LAN-only / WAN-open status indicator.
  - Unified three-state health & notification banner (healthy, degraded warning, critical error).
  - Boot autostart toggle and global Start / Stop / Restart controls.
- **Non-Blocking Core Management**:
  - Check installed vs. latest upstream `rustdesk/rustdesk-server` version and router architecture.
  - Background asynchronous download and per-component update (`hbbs` / `hbbr`) with timeout protection so slow networks never freeze the LuCI UI.
  - Automatic build-time pre-packaging for `x86_64` (`amd64`), `aarch64` (`arm64v8`), `arm` (`armv7`), and `i386`, with graceful fallback if offline during compilation.
- **Full Server Configuration**:
  - Dedicated **ID Server (`hbbs`)** and **Relay Server (`hbbr`)** tabs covering ports, keys, relay/rendezvous servers, LAN mask, UDP buffer, bandwidth limits, downgrade thresholds, and `RUST_LOG` levels.
  - Public key viewer with one-click copy and key pair regeneration.
- **Backup & Restore**:
  - Export and restore `/etc/rustdesk` (keys and `db_v2.sqlite3`) and `/etc/config/rustdeskd` as a `.tar.gz` archive, integrated with OpenWrt `sysupgrade` (`keep.d`).
- **Log Viewer**:
  - Filtered syslog viewer for RustDesk services with log-level filtering (`Error`, `Warning`, `Info`, `Debug`, `Trace`), keyword search, and auto-scroll.
- **Multi-Language Support**:
  - Standard OpenWrt LuCI i18n (`po`/`lmo`) synced with system language settings.

## Compilation (OpenWrt SDK)

```bash
# Enter your OpenWrt source directory
cd openwrt

# Clone the repository into the package directory
git clone https://github.com/permails/luci-app-rustdeskd.git package/luci-app-rustdeskd

# Update and install feeds
./scripts/feeds update -a
./scripts/feeds install -a

# Select the package in menuconfig
make menuconfig
# Navigate to: LuCI -> Applications -> luci-app-rustdeskd

# Compile the package
make package/luci-app-rustdeskd/compile V=s
```

## License

Apache-2.0

## Acknowledgements

This project draws inspiration from [luci-app-rustdesk-server](https://github.com/superzjg/luci-app-rustdesk-server) by superzjg.
