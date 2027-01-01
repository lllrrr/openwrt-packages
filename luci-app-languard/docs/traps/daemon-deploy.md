# Daemon, Storage, Packaging & Deploy Traps

Read this before editing `zorad/` state/SQLite/timers/device lifecycle, building APKs or musl binaries, or deploying to the router.

## Traps that have already bitten

| Trap | Symptom | Rule |
|---|---|---|
| `zora-core` APK arch mismatch | APK installs on the wrong arch or fails because `/usr/sbin/zorad` is missing | Keep `LUCI_PKGARCH:=$(ARCH_PACKAGES)`; `zora-core` bundles the target-arch static `/usr/sbin/zorad` (build CI downloads/verifies `zorad-<arch>-musl` first) |
| `tar` deploy from the workspace | Static web assets return `403 Forbidden` and LuCI breaks | Run `chmod 644` on web assets and `755` on directories after every deploy because uhttpd runs as non-root |
| Python/Windows editor writes CRLF | `#!/bin/sh\r` init script or JS/ucode breaks; hot update rejects CRLF | Normalize every edited file to LF; verify before deploying |
| `git reset --hard` moves the working tree | The next `scp` deploys stale code to the router | Check `git status` before deploying |
| SQLite opened `immutable=1` while live WAL exists | Stale reads / missing latest commits | Live read-only opens use `mode=ro` whenever `-wal` exists; `immutable=1` only for explicit static snapshots with no WAL |
| Fresh SQLite DB without `auto_vacuum=INCREMENTAL` | DB cannot shrink after pruning | Set `PRAGMA auto_vacuum=INCREMENTAL` before WAL/table creation on fresh DBs |
| Monotonic vs wall clock mixed in timers | NTP step causes bans/rates/backoff to jump or expire incorrectly | Use `std::time::Instant` / monotonic deadlines for timers, rates, cooldowns and backoff; wall clock only for display/DB day keys |
| `zorad restart` races `ubus` & stops L2 modules | Immediate `ubus call` fails (exit 4); `zora.ap.ssh` stays `stopped` | `sleep 5` after `/etc/init.d/zorad restart` before `ubus` checks; verify `module_list` and cycle `zora.ap.ssh` (`disable` → `enable`) if `stopped` |
| Forgotten offline device reappears on next poll | `deviceforget` succeeds but stale DHCP lease brings the device back | Persist forgotten MACs in `/etc/zora/forgotten.json` (skip offline forgotten MACs in device/presence/timeline paths; auto-unforget only when ARP-live/online) instead of restarting `dnsmasq` |

## Storage design, allocator & PVE measured footprint

- `history.db` (**LIVE** in `zora-core`): long-term traffic 1m/1h/1d, app hourly/daily, ledger and presence; `meta.sqlite_only == "1"` gates SQLite-only history (config/rules JSON untouched). Tier-adaptive SQLite `cache_size` (`-512` Tiny, `-2000` Balanced/Archive), batched single-transaction writes on 900s checkpoint + graceful shutdown `wal_checkpoint(TRUNCATE)`; corrupt DBs are quarantined, not silently discarded. Adaptive `StorageTier`: `tiny` (<384 MB RAM or <32 MB free), `balanced` (<1 GB RAM or <256 MB free), `archive` (otherwise). Optional external `history_db_path` is validated, migrated live via `VACUUM INTO`, and exposed through `sqlite_only`, `history_mode`, `storage_tier`, `active_history_db_path`, `configured_history_db_path`, `restart_required`.
- `logs.db` + `timeslice-blobs.db` (**LIVE** via `zora-logs-db`): isolated high-churn rings (`dns_log`, `flow_log`, `evlog`) + gzip-compressed timeslice blobs (`Tiny` places `/tmp/zora-logs.db` on tmpfs) so log churn never bloats the 1-year `history.db`. `--read-only` never creates/mutates either DB or runs JSON import.
- **PVE CT 102 / VM 200 verified measurements & guardrails**: stripped static musl binaries `zorad-x86_64-musl` ~8.2 MiB (`8.17 MiB`), `zorad-aarch64-musl` ~6.4 MiB; VM 200 idle `VmRSS` `~8.1–8.9 MiB`; `history.db` steady `VmRSS` `~3.65 MiB` (`Tiny`, `-512`) / `~4.2–4.4 MiB` (`Balanced`/`Archive`, `-2000`); `logs.db` steady `VmRSS` `~2.1–2.4 MiB` (`<3.8 MiB` at 50k rows); SQLite-only `history.db` steady Flash `1.91 MiB` (`Tiny 3d`) / `3.57 MiB` (`Default 7d`) / `10.08 MiB` (`Balanced 30d`) / `34.82 MiB` (`Half-Year 180d`) / `51.56 MiB` (`Year 365d`, 90d hourly → daily fold). Retain `musl mallocng` (returns 92.3% freed ring RSS vs `mimalloc` 0% returned); run with `ZORAD_NICE=5` via procd + `ZORAD_OOM_SCORE_ADJ=300` self-applied via `/proc/self/oom_score_adj` at startup.

## Backend workspace map (`zorad/`, 11 packages = `zorad` binary + 10 crates)

- `zorad/src/main.rs` — CLI (`serve`, `token create|list|revoke`, `realip-patch`, `doctor`, `backup`, `restore`, `diag-bundle`, `update`, `--version`, `--help`), config flags, startup `ZORAD_OOM_SCORE_ADJ=300`, dual transport startup, signal handling and final WAL/state flush.
- `zora-core` — dispatcher and runtime state (`rpc/`, `rpc_appid.rs`, `rpc_policy.rs`, `rpc_security.rs`, `rpc_system.rs`, `rpc_telemetry.rs`, `rpc_write_{apps_feeds,config,firewall,notify,proxy_wg,qos_domains}.rs`, `write_util.rs`, `scheduler/`, `state.rs`, `history_db.rs`, `logs_bridge.rs`, `nft_batch.rs`, `netlink.rs`, `honk.rs`, `realip.rs`, `dns_fallback.rs`, plus `autodirect_l1.rs`, `ctnetlink_bridge.rs`, `device_id_bridge.rs`, `module_broker.rs`, `ops.rs`).
- `zora-ubus` — pure-Rust ubus wire/blobmsg server/client (`zora.core` primary, `zora.v4` shadow).
- `zora-api` — `axum 0.8` HTTP/WS External Panel API on `127.0.0.1:9530` (OpenAPI 3.1.0, 9 live routes, 167 external RPCs; 10 internal RPCs permanently `403`).
- `zora-ebpf` — `aya 0.16` CO-RE TCX L2/L3 observer, passive DNS ringbuf, PERCPU maps, fallback mode.
- `zora-geoip` — offline `ip2region` `.xdb` GeoIP manager.
- `zora-module` + `zora-module-example` — LIVE L1/L2 module SDK (`zora.autodirect` + hardened L2 UDS broker). See `docs/module-sdk.md`.
- `zora-ctnetlink` — LIVE pure-Rust Netlink Conntrack collector with Software Flow Offloading detection and procfs fallback.
- `zora-logs-db` — LIVE dedicated `logs.db` + `timeslice-blobs.db`.
- `zora-device-id` — LIVE stable device identity (`dev_<32 hex>`), shared AP/Docker `02:42:*` safe single-IP blocking, merge/undo, mode pinning.
