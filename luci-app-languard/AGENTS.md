# AGENTS.md

Router for repository rules and hard-won lessons. Keep this file small; put domain details in `docs/traps/` and read the relevant file **before** editing that area.

## What this is

`zora` (`zora-core` / `zorad` + `luci-theme-zora`) is a decoupled, zero-Lua OpenWrt console for access control, 4-way telemetry, passive AppID/QoS, WireGuard management, and SHA-256 verified hot updates (`https://github.com/rheatin/zora`).

- `zorad/` — 11-package pure-Rust workspace (`zorad` binary + 10 crates); config/rules in `/etc/zora/*.json`, long-term history in `history.db`, high-churn logs/blobs in `logs.db` + `timeslice-blobs.db`.
- `luci-theme-zora/` — zero-build vanilla JS + CSS LuCI theme/console.
- Live target: OpenWrt 25.12.6, kernel 6.12.112, `x86_64`, 2 GB RAM, `apk`, `nftables 1.1.6`, `lucky :1443`, `honk` (eBPF TPROXY), `wg-home`, `qosmate`, SSH `:8622`, version `/etc/zora/version` (`4.6.0`).
- Branches: `main` (stable release) · `feat/v4-integration` (v4.x integration line).

## Read before editing (topic guides)

| When touching | Read |
|---|---|
| UI design language, tokens, components, dual-material, typography, copy, motion | [DESIGN.md](DESIGN.md) |
| `luci-theme-zora/`, CSS, popovers/selects, dividers, icons, i18n, `rpcd` ACLs | [docs/traps/ui.md](docs/traps/ui.md) |
| `nftables`, `dnsmasq`, QoS/DSCP, `honk`/proxy shaping, AppID, `zora-ebpf`, `dns_fallback.rs`, `zora-ctnetlink` | [docs/traps/kernel-ebpf.md](docs/traps/kernel-ebpf.md) |
| `zorad/` state/SQLite/timers/device lifecycle, workspace layout, musl/APK packaging, router deploy/restart | [docs/traps/daemon-deploy.md](docs/traps/daemon-deploy.md) |
| Module SDK / External API contract / architecture | [docs/module-sdk.md](docs/module-sdk.md), [docs/openapi-v4.yaml](docs/openapi-v4.yaml), [docs/v4-architecture.md](docs/v4-architecture.md) |

## Non-negotiable constraints

1. **Never interrupt the LAN.** No `fw4 reload`, `dnsmasq restart`, or scheduled service restart. `dnsmasq` blocklist updates use `chmod 644` + `SIGHUP` only.
2. **Never block a trusted proxy.** Reverse-proxied services sit behind `trusted_proxies.json`; validate `X-Forwarded-For` / `X-Real-IP` only from trusted peers.
3. **Reconcile derived artifacts instead of appending.** Recompute QoS sets, honk bypass include, and `zora_block` / `zora_limit` / `zora_tag` from scratch (`nft -c -f -` dry-run then apply over stdin).
4. **Keep every state/kernel mismatch fixable from the UI** rather than requiring SSH.
5. **`--read-only` must remain 100% passive:** no DB creation/mutation, no JSON import, no nftables/dnsmasq writes, no scheduler side effects.
6. **Never regress eBPF coexistence:** TCX attaches with `BPF_F_BEFORE`, returns `TCX_NEXT (-1)` on every path, and never attaches to bridge slaves, `pppoe-*`, `ifb-*`, or PPPoE parent NICs.

## Verification recipes

```sh
# Local workspace + OpenAPI drift + frontend invariants
cd zorad && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings
node test/check_openapi.mjs
node test/pbt_js.mjs

# Live router checks (wait `sleep 5` after `/etc/init.d/zorad restart`)
/usr/sbin/zorad --version && /etc/init.d/zorad status_detail
curl -fsS http://127.0.0.1:9530/api/v1/health
ubus call zora.core selfcheck && ubus call zora.core module_list
ubus call zora.core capabilities && ubus call zora.core storagestatus
ubus call zora.core iplist '{"limit":"0"}' && nft list set inet zora_block blocked_ip4
nft list table inet zora_tag | grep 'ip dscp'
ubus call zora.core trafficlive '{"range":"today"}'
```

## Style

Write terse code with comments that explain why. Do not add new dependencies without asking. Delete dead code instead of keeping it behind a flag.
