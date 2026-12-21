# luci-app-oxidns (NetForgeCN)

[中文](./README.md)

A LuCI management app for OxiDNS on OpenWrt. Once installed, `Services -> OxiDNS` gives you a complete UI for the core binary, configuration, service, logs and DNS prewarming. Geo data is downloaded by the core itself and has no LuCI page.

Built on the [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) framework, with one extra goal: **installed and ready, resilient across upgrades, and popular domains already resolved**. Licensed under GPL-3.0-or-later.

## What this fork adds

| Capability | What you get | Why it matters |
|---|---|---|
| Bundled core | `oxidns-core` packages the official binary, WebUI and default config at build time | DNS works right after flashing; no first-run core download |
| Rules travel with the geo data | The ad and China domain lists are tags inside `geosite.dat` (`category-ads-all` / `cn`) | No separate rule package; the data refreshes every day and is never a stale snapshot |
| Daily geo data update | The core `download` executor fetches the newest release at 03:00 and swaps it in atomically | New domain lists arrive without reflashing the firmware |
| DNS prewarming | `Configuration -> Prewarm` queries A / AAAA records ahead of time and fills the cache | First visit to common domains is served from cache |
| Core upgrades | `Configuration -> Settings` then `Check Update` | Upgrade the core without rebuilding firmware |
| Log filtering | Keyword plus `plugin` / `qtype` / `rcode` filters and a live line count | Find the queries you care about, even in large logs |
| DNS hijack | `Configuration -> DNS Hijack` redirects LAN port 53 to the local OxiDNS listener, IPv4 and IPv6 | LAN clients use OxiDNS without changing their DNS setting, with real client IPs visible |
| CodeMirror editor | Configuration page uses a YAML syntax-highlighting editor with line numbers and an internal scroll viewport | Editing long configs no longer jumps the page |
| Geo data owned by the core | `download` + `cron` in the config handle fetch and reload; there is no Geo LuCI page | One less manual entry point and one less writer of the same files |
| API credential handling | Username and password live in a 0600 file and are injected as `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` | No plaintext in UCI or YAML; legacy UCI passwords are a compatibility fallback only and must be moved to the credential file manually |
| Upgrade self-healing | Core, WebUI, config and rules recover after sysupgrade | Keep settings, reinstall the app once, and the service is back |

## Pages

There are four top-level entries grouped by task, not by historic files: **Runtime** for state, **Metrics** for queries and cache, **Diagnostics** for investigation and **Configuration** for behaviour. RPCs, UCI options and ACLs are unchanged. Old URLs are kept as hidden menu nodes, so they still reach the same panels without appearing in the sidebar.

| Entry | Tab | Purpose |
|---|---|---|
| `Runtime` | — | Core / service status, WebUI entry, config path, diagnostics shortcuts and the `Reload` button using `/api/reload` |
| `Configuration` | Config File | CodeMirror highlighting, validate and save `config.yaml` |
| `Configuration` | DNS Hijack | LAN port 53 redirect switch, target port source, firewall section status |
| `Configuration` | Settings | Repository, bundle, proxy, paths, logging and API credential management |
| `Configuration` | Prewarm | Enable switch, domain list, target endpoint, interval and manual run |
| `Configuration` | Core | Install, upload, upgrade, repair or remove the core |
| `Diagnostics` | — | Full core probe (serial + pipeline, dial_addr / bootstrap / outbound), dig-based upstream probe (answers, TTL, latency), and log filtering |

Tabs are rendered lazily on first activation, so the YAML editor never measures a hidden pane. Pollers stop when you leave a tab and resume when you return.

> Security note: core uploads are disabled by default. Enable "Allow manually uploaded cores" in `Configuration -> Settings` and make sure the logged-in user belongs to the `luci-app-oxidns-core-upload` ACL group (the default root account does). Uploaded binaries are never executed during validation; they are only run as the service core; per-architecture firmware pins live in `/usr/share/oxidns/runtime-pins.json` (`format: 2`, `core.targets.<arch>.sha256` / `binary_sha256`) and an upload without a matching pin is rejected. Geo data is a data channel: it uses GitHub releases/latest pointers and no SHA-256 pin. A failed download leaves the installed files untouched.

**ACL groups** (`/usr/share/rpcd/acl.d/luci-app-oxidns.json`): `luci-app-oxidns` holds local reads plus read-only `config_validate` and all write methods; `luci-app-oxidns-diagnostics` holds the outbound/cache-inspecting reads (`core_update_check`, `upstream_probe`, `core_probe`, `plugin_api_get`), so a read-only account in the base group cannot trigger outbound probes; `luci-app-oxidns-core-upload` covers core upload. The root account has all groups; grant the diagnostics group as well for restricted accounts that need full probes, update checks or plugin cache details.

## Quick start

1. Install the package as described in “Build and install”.
2. Open the `Settings` tab under `Services -> OxiDNS -> Configuration`, click `Generate credentials` in `API credentials`, copy them with the dialog's `Copy credentials` button (closing the dialog without saving warns that the generated pair is discarded) and save. Credentials are written to `/etc/oxidns/api-auth.env` with mode `0600`, never to UCI. Saving or clearing credentials restarts a running OxiDNS core so the new pair takes effect immediately; the status line reports the result (`core_restart`). A legacy plaintext password left in UCI is a compatibility fallback only; there is no migration entry point, so move it to the credential file manually and clear UCI `api_pass`.
3. In the `Config File` tab of `Configuration`, adjust `config.yaml`. `Validate` only checks the editor content, `Save` only writes the file (the running core keeps its current configuration), `Save & Restart` writes and applies it (it first tries the core's `/api/reload` for a no-drop, in-process reload and only falls back to a full restart when the API is unreachable), and `Reload from device` replaces the editor with the file on the device after confirming when you have local edits. If the file changed elsewhere while the page was open, the conflict dialog can either discard local edits with `Reload from device` or refresh the baseline and overwrite the device with `Reload and retry`. Writes use a same-directory temp file + atomic `mv` under a configuration lock (shared with init self-healing); the conflict token is an `mtime-size-sha256` fingerprint, not second-resolution mtime; `Validate` and `Save` share the 256 KiB limit; every save keeps the 10 most recent backups. Reference the credentials with `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}`; use the same placeholder form for the username as for the password:
   ```yaml
   api:
     http:
       auth:
         type: basic
         username: "${OXIDNS_API_USER}"
         password: "${OXIDNS_API_PASS}"
   ```
   If the credential file is missing, has unsafe permissions, or contains only one half of the pair, `/etc/init.d/oxidns` generates a fresh pair before starting the core. Read it back with `Settings -> API credentials -> View credentials`. A complete, safely permissioned pair is never overwritten.
4. Open `Runtime`, start the service and enable it at boot. The diagnostics shortcuts link to the upstream probe and credential manager.
5. Open the `Prewarm` tab under `Configuration`, make sure the target matches the listener in `config.yaml`, then click `Run now`.
6. Open `Diagnostics -> Core probe (full)` to check every forward upstream from `config.yaml` (or a single address you type) with the core's own `oxidns probe upstream`: each row shows the serial baseline and pipeline verdict, upstream resolved IP and source, **answer IPs** (collapsed to `+N` with a `Details` toggle for the full list and TTL), RCODE, answer count, both latencies and the core recommendation. Each upstream's `dial_addr` and `bootstrap` are applied, along with the `outbound` profile you enter; DoQ and DoH3 are covered too. Query timeout is selectable (2/5/10/20 s, default 5 s, the core default). When a pinned `dial_addr` times out, the probe retries once without it and labels the fallback in `Details`, so a stale pin is not reported as a dead upstream. The core's full JSON report (target / query / serial / pipeline / results / errors / recommendation) is passed through verbatim; `Details` lays out every counter, per-query result and the raw report. The existing `Upstream probe` below keeps the `dig` path: UDP/TCP/DoT/DoH return answers, TTL and latency, while DoQ/DoH3 and hostnames the router cannot resolve are re-checked by the core; its `Details` shows the full dig output and parsed fields.

> Basic Auth sends credentials as Base64, not encryption. Keep the management API on loopback; use TLS or a VPN before exposing it remotely.

### Full configuration template (config.full.yaml)

The package ships a general-purpose template at `/usr/share/oxidns/config.full.yaml`. It never overwrites your existing `/etc/oxidns/config.yaml`. To start from it on a fresh device:

```sh
cp /usr/share/oxidns/config.full.yaml /etc/oxidns/config.yaml
/etc/init.d/oxidns reload
```

The template contains the complete chain: privacy short-circuit → cache → internal → `geosite:cn` plus China domain list and dynamic learning → abroad fallback → outbound-to-CN re-query → TTL clamp. CN and abroad forwarders use `consensus`; `has_wanted_ans` only records CNAME-only / NODATA replies without changing them. It also enables `query_recorder`, `metrics_collector`, scheduled snapshot reloads and a dual-stack `:5335` listener.

Check these items before using it:

| Item | Template default | What to change |
|---|---|---|
| Geo data paths | `/usr/share/v2ray/geosite.dat`, `geoip.dat` | Keep in sync with `geo_download` in `config.full.yaml` |
| Allowlist | `/etc/oxidns/rules/allowlist.txt` | Managed from LuCI; a matching domain is let through |
| Learned domains | `/var/lib/oxidns/learned-cn.txt` | Plugin-managed; do not edit by hand |
| Privacy / security lists | empty `privacy_domains`, `manual_block` | Add your own domains; privacy queries skip logs and audit |
| Internal and local answers | `domain:lan`, `domain:home.arpa`, `192.0.2.10` examples | Replace with your LAN domains and reserved address plan |
| Upstreams and `dial_addr` | public DoH / DoT / DoQ | Adjust for your region and network; verify with `Diagnostics -> Core probe (full)` before switching protocols |
| API listener | `127.0.0.1:9199` | Credentials are generated in LuCI and injected; never write plaintext in YAML |
| Internal forwarder | `udp://127.0.0.1:53` | Change if dnsmasq listens elsewhere and let prewarming follow the listener |

The template intentionally omits personal domains, fixed gateways and revision history. DoH3 / pipeline are left as commented enablement steps; only enable them after the probe reports `pipeline supported`.

## DNS prewarming

Prewarming walks the domain list and sends A, AAAA and HTTPS (TYPE65) queries to the local OxiDNS listener. The queries pass through that listener's rule chain, fill the cache, and later client requests hit the cache directly. HTTPS is included because modern browsers query it directly and may skip A/AAAA when the record carries address hints; OxiDNS caches each record type separately. **Protocol, target IP and port are derived automatically from the `listen` value in `config.yaml`** — nothing to fill in by default.

| Item | Default |
|---|---|
| Enabled | yes |
| Protocol | `auto`: UDP first, retry over TCP only if a whole UDP batch got no answer; UDP/TCP can also be pinned |
| Target | derived from the `udp_server` / `tcp_server` `listen` in `config.yaml`: wildcard bind → `127.0.0.1:port`, concrete bind → that IP |
| Interval | 300 seconds (must be below the cache `lazy_cache_ttl`; the template uses 900s = 3 × the interval, tolerating 2 consecutive failed passes) |
| List | 108 bundled domains, editable in the page |
| Concurrency | 4 |
| Query timeout / retries | 2 seconds / 1 |

Three things make prewarming effective:

- `config.yaml` contains a `cache` plugin on the chain used by the target listener;
- the "Current target" shown in the page matches the listener's `listen` value; override only in "Advanced: manual target" if you really must;
- the router has `dig` (provided by `bind-dig`, installed automatically as a package dependency).

**The interval must be shorter than the cache's `lazy_cache_ttl`** (900s in the template): entries enter the stale window after their TTL, and a pass landing inside that window triggers a background refresh so the cache never goes cold. A longer interval (the old 3000s) lets entries expire before the next pass and leaves a cold gap. The page warns in real time based on the detected `lazy_cache_ttl`.

Prewarming always uses `dig` with an explicit `@IP -p PORT`. BusyBox `nslookup` is not used: its custom-port syntax differs across builds (`-port`, `-p`, or unsupported), which could send queries to port 53 and warm nothing.

The main panel shows the derived "Current target" read-only. Only expand "Advanced: manual target" to override: `Protocol` (auto/UDP/TCP), `Server IP` (loopback or a private address of this device; the LAN address is detected from `network.lan.ipaddr`), and `Port` (`0` = follow config.yaml). Leaving an advanced field empty / at 0 restores "follow config": the corresponding UCI option is deleted, so later changes to the `listen` port are picked up automatically. `Run now` ignores the enable switch and always runs one pass. An interval of `0` runs once at service start.

The log line `answered N/M` means only that `dig` got a reply — it is not a count of cache refills. Queries hitting the fresh/stale window may be served from cache without going upstream.

### Dynamic warm keeper (phase 2)

Phase 2 is controlled by its own UCI switch, `oxidns.prewarm.warm_keeper`, independent of the fixed list. Each cycle it discovers high-frequency domains from the query recorder and computes A5 heat `H = 0.5×N0-5min + 0.3×N5-15min + 0.2×N15-30min`. Promotion counts distinct calendar days (`H>=3` on 3 days), warms only domains explicitly classified as foreign by OxiDNS, and skips unclassified candidates. The promoted pool is checked once per day; a domain with no genuine client query for 15 days is dropped. The dynamic pool has no size cap.

Current thresholds: `H>=3`, `PROMOTE_HOT_DAYS=3`, `EXPIRE_COLD_DAYS=15`, `HEAT_WINDOW=1800s`, 20% pre-expiry refresh (`FRAC=80`), 200 records per API page, 30 days of retained state. They can be overridden with the matching `WK_*` environment variables; the UI exposes only the switch and status.

Scheduling uses TTL tiers T1–T5 with priority `P = H × T` and a hybrid lifecycle: **when `TTL < lazy_cache_ttl`, Fresh entries are never deleted and are refreshed only after they turn stale; when `TTL >= lazy_cache_ttl` there is no stale phase, so an entry is deleted before the query only once less than 20% of its lifetime remains**. A paginated API read is trusted only when no page failed; PARTIAL snapshots never drive cold-expiry decisions. Every keeper-issued query is stamped so it cannot be mistaken for client interest. The health gate no longer checks for the dae process: a local DNS probe, a TCP HEAD probe and a UDP DNS probe are required. Local plus either external probe gives DEGRADED; all three give READY (two consecutive cycles are needed). Probe targets can be overridden with `WK_HEALTH_TCP_URLS` (space-separated, any match passes) and `WK_HEALTH_UDP_TARGETS`; an explicitly empty list disables that check (counted as passed). The startup gate of phase 1 accepts `PREWARM_GATE=0` to disable it, `GATE_URL` / `GATE_URLS` (one or more HTTPS probe URLs, any response passes) and an explicitly empty `GATE_URLS=""` for a DNS-only gate. Defaults use `https://cp.cloudflare.com/generate_204` and `1.1.1.1 8.8.8.8`; replace them for privacy/offline or self-hosted setups.

After saving, both warmer processes pick up the new switch within five seconds; no OxiDNS restart is needed. The "Dynamic warm keeper status" panel shows the switch/process state, health sub-checks, the promoted pool and the last cold-domain check. Health meaning: **local probe failed = not ready (DOWN, warming paused); partial pass = degraded (DEGRADED); two consecutive full passes = healthy (READY)**. The badge carries a readable reason and each of `local / TCP / UDP` is shown as pass/fail so the blocking probe is obvious; `passes` is the consecutive full-pass count (0-2).

Verify it:

```sh
logread -t oxidns-prewarm              # per-pass results
/usr/libexec/oxidns-prewarm --once     # run one pass manually
dig @127.0.0.1 -p 5335 youtube.com A   # confirm the listener responds (use the port from config.yaml)
```

## Rule data

There is no separate rule package or rules page. The ad and China domain lists are tags inside `geosite.dat`:

| Tag | Purpose |
|---|---|
| `cn` | China domains used by the `geosite_cn` provider |
| `category-ads-all` | Ad and tracking domains; the self-hosted `NetForgeCN/v2ray-rules-dat` merges anti-AD, AdRules, neoDevHost and netforge-ads into it |

The data follows the newest published release. The shipped config points the core `download` executor at `releases/latest/download/`; a `cron` job runs it at 03:00 daily and then reloads the geo providers, so no LuCI page or rpcd endpoint is involved. To unblock a false positive, use `allowlist.txt` (it runs before the ad layer); AdGuard `@@` exceptions only apply within their own provider and cannot unblock a domain matched by geosite.

## Geo data

Geo data is owned by the core, not by a LuCI page or an rpcd endpoint. The shipped `config.full.yaml` defines a `geo_download` executor pointing at `releases/latest/download/geoip.dat` and `geosite.dat`, plus a `geo_data_update` cron job at 03:00 (Asia/Shanghai) that downloads and then reloads the geo providers.

| Item | Default |
|---|---|
| GeoIP URL | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geoip.dat` |
| GeoSite URL | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geosite.dat` |
| Directory | `/usr/share/v2ray` |
| SHA-256 | not verified; data channel, no firmware pin |

`startup_if_missing` is explicitly `false`: a router may boot before its uplink is ready, and a failed startup download would abort the core. The first copy comes from the firmware's `v2ray-geoip` / `v2ray-geosite` packages. To change URLs or the schedule, edit `geo_download` and `maintenance_cron` in `/etc/oxidns/config.yaml` and save via `Configuration -> Config File`.

## Build and install

### Option 1: OpenWrt buildroot (recommended, can be baked into firmware)

```sh
git clone https://github.com/openwrt/openwrt.git
cd openwrt
./scripts/feeds update -a
./scripts/feeds install -a

git clone https://github.com/NetForgeCN/luci-app-oxidns.git package/luci-app-oxidns
make menuconfig
# LuCI -> Applications -> luci-app-oxidns
make package/luci-app-oxidns/compile V=s
```

Hard dependencies selected with the app: `oxidns-core`, `v2ray-geoip` / `v2ray-geosite` (provide the `/usr/share/v2ray/{geoip,geosite}.dat` files the config reads), `bind-dig` (provides `dig` for prewarming), `coreutils-stat` (provides `stat` for the API credential file mode check; stripped images still fall back to `ls -ld`), plus the LuCI/rpcd base `luci-base`, `rpcd`, `jsonfilter`, `uclient-fetch` and `ca-bundle`. Artifacts appear in `bin/packages/<arch>/`. **Quick packages produced by `scripts/build-luci-package.sh` drop the `oxidns-core` dependency** (that script does not build the core package; keeping it would make opkg/apk refuse the install). Install or upload the core from the `Core` page, or rely on the `oxidns-core` package in a buildroot firmware.

On OpenWrt 25.12 and newer, LuCI requires every JS module factory to return a `baseclass.extend()` / `view.extend()` class constructor; every view and `parts/*` module does that (LuCI's `require` instantiates the class and hands the instance to the caller).

**The 25.12 busybox has no `od` and no `base64` applet, and the image ships no `openssl` binary**, so the app depends on none of them: random credentials fall back through `openssl rand -base64` → `base64` → `od`, and when all three are absent a pure-busybox `dd if=/dev/urandom | tr -dc` loop collects 32 characters; `metrics_query_build` percent-encodes bytes with a `sprintf("%c")` table under `LC_ALL=C` instead of `od`; the ELF header check for uploaded cores compares bytes with `dd | cmp`. `scripts/busybox-check.sh` (run in CI inside `busybox:1.36`) verifies all three paths with `od`/`base64`/`openssl` hidden. Random generation, file writing, validation and password rules live in `/usr/libexec/oxidns-auth`; rpcd only wraps them.

**apk and `IPKG_INSTROOT`**: 25.12 installs with apk, which does not export `IPKG_INSTROOT` — it chroots into the target root and runs the script there. `postinst` / `postrm` therefore add a `[ -d /proc/1 ]` test so the image build does not rewrite `uci` config. `scripts/build-luci-package.sh` emits both `.ipk` (opkg) and `.apk` (apk); use whichever matches the firmware.

**Verified on 25.12.6**: the OpenWrt 25.12.6 x86/64 rootfs and the LuCI `openwrt-25.12` client pass `scripts/runtime-check-2512.sh` (busybox-only credential/ELF paths), `scripts/run-flow-2512.sh` (post-install credentials, config save/backup/conflict and prewarm flow) and `scripts/luci-client-check.mjs` (57/57). A bare rootfs has no `oxidns` core, so `run-flow-2512.sh` installs a test-only `check` stub; a real device always uses the genuine binary.

Supported targets: x86_64, aarch64, i386 and ARM hard-float (cortex maps to armv7, others to armv6). Soft-float ARM cannot use the published hard-float (eabihf) core. Architectures without a published musl core (for example MIPS or armv5) are still detected at runtime (`status.core.target`) but have no release asset: `core_install` / `core_update` reject them early with `unsupported_target`; `targets.json` marks them `"supported_release": false` and `scripts/check.sh` checks consistency with `runtime-pins.json` and `oxidns-core/Makefile` in both directions. They cannot bake in a core through buildroot because `oxidns-core` is a hard dependency; use the quick-packaging path below without an embedded core and upload a suitable core from the `Core` page.

### Option 2: Quick packaging

Requires Node.js 22, `tar`, `gzip` and `sha256sum` (`shasum -a 256` on macOS):

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# App only; install the core later from LuCI. The version defaults to the
# PKG_VERSION in the root Makefile.
./scripts/build-luci-package.sh 0.2.1 dist

# App with embedded core (pick the asset for your CPU)
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.2.1 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c
```

The script requires a SHA256 for each embedded archive and refuses archives
containing absolute paths, `..`, links or device entries. When bumping the
core version, update the hash in `oxidns-core/Makefile` and the checksum above
together.

The rule data is no longer shipped as a package: the ad and China domain
lists are tags inside `geosite.dat`, refreshed daily at 03:00 by the core's
`download` executor.

Install (local packages are unsigned, so verify the generated
`sha256sums.txt` first):

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk systems (OpenWrt 25.12+), after checksum verification:
apk add --allow-untrusted ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

The released `.apk` files are OpenWrt 25.12 **native ADB packages** (`ADBd`
header, produced by `apk mkpkg`), the same format dae ships — indexable by
`apk index`, not the legacy gzip-tar concatenation. This format needs
apk-tools 3.x (25.12+); older systems should use the `.ipk`. The packages are
unsigned (like dae's official ones), so use `--allow-untrusted` — but only
after `sha256sum -c sha256sums.txt` has passed.

### Option 3: Standalone release (self-contained, no firmware build needed)

`release.yml` follows the buddycompile firmware build: it rolls the apks from
a firmware run into `buddy-latest` and mirrors them to `v*` tags. With no
firmware build there is nothing to publish. `.github/workflows/standalone-release.yml`
adds a fully independent path that produces and publishes the whole family
**from this repository's source alone**:

- builds `luci-app-oxidns` and `luci-i18n-oxidns-zh-cn` here (`.ipk` + native ADB `.apk`). The `.apk` is produced with `apk mkpkg` (apk-tools 3.x, same upstream as OpenWrt 25.12) inside an Alpine 3.23 container, matching dae's format; without Docker locally, `build-luci-package.sh` falls back to the legacy gzip-tar apk;
- fetches the upstream core tarballs for all 5 architectures (x86_64 / aarch64 /
  i386 / armv7 / arm) from `svenshi/oxidns` and verifies each SHA-256 against
  `root/usr/share/oxidns/runtime-pins.json` (x86_64 also checks the unpacked
  ELF `binary_sha256`);
- generates a combined `sha256sums.txt` and a core-specific `SHA256SUMS.core`,
  publishing everything as one release.

Trigger it either way:

```sh
# 1) push a standalone-v* tag (version must match PKG_VERSION in the root Makefile)
git tag standalone-v0.2.1 && git push origin standalone-v0.2.1

# 2) or run the "Standalone release" workflow manually with the Makefile version
```

The full `check.sh` / `service-check.sh` / `integration-check.sh` suite runs
before publishing; any failure blocks the release. The core is a prebuilt Rust
binary upstream; this repo does not compile Rust or vendor core source —
"build" means packaging the LuCI app and fetching the pin-verified official
core artifacts. The published tarballs are the same assets the Core page and
`oxidns-core/Makefile` consume, so the release is complete without
buddycompile. To rehearse locally:

```sh
sh scripts/fetch-core-assets.sh dist-core      # fetch and verify core
(cd dist-core && sha256sum -c SHA256SUMS.core)
```

`standalone-v*` and `v*` are separate tag channels: the former is built here,
the latter mirrors firmware apks. Published standalone tags are immutable.

## Persistence and upgrades

- Core and WebUI live in the persistent area `/etc/oxidns/core/`; `/usr/bin/oxidns` and `/usr/share/oxidns/webui` are only symlinks to them.
- The LuCI views, rpcd backend and `/etc/init.d/oxidns` are installed by the package under `/usr` and are replaced by the firmware on sysupgrade; the core, configuration and rule working copy stay in `/etc`.
- `/etc/oxidns` and `/etc/config/oxidns` are added to `/etc/sysupgrade.conf` (created when missing) and recorded in `/lib/upgrade/keep.d/luci-app-oxidns`, so configuration survives a keep-settings upgrade.
- If an upgrade changes `/etc/init.d/oxidns` (compared via `/etc/oxidns/.init-script.sha256`), postinst restarts OxiDNS once so the new script takes effect; the quick package re-checks the embedded core archive for unsafe paths/links on the device before unpacking.
- At boot, missing symlinks and rule files are restored from persistent storage.
- For a firmware upgrade, keep settings, flash, then reinstall the app once to restore the `/usr` views, rpcd backend and init script; the persistent core/config do not need to be downloaded again.
- Upgrade the core with `Core -> Check Update`; geo data is refreshed daily by `download` + `cron` in the config and has no page entry. The two are independent.
- WebUI upgrade path: the core's own updater always unpacks into `webui` inside its working directory (`-d`, `/var/lib/oxidns` by default), while the API serves `/usr/share/oxidns/webui`. On service start the former is linked to the latter (only when `api.http.webui.root` in the config is that managed path), so an in-app core upgrade updates the pages actually being served. Devices that already upgraded and still show the old UI should run `Repair Reinstall` on the `Core` page. Ported from upstream `f37dbbd` (2026-11-23).

## Default paths

| Purpose | Path |
|---|---|
| Core (runtime / persistent) | `/usr/bin/oxidns` → `/etc/oxidns/core/oxidns` |
| WebUI (runtime / persistent) | `/usr/share/oxidns/webui` → `/etc/oxidns/core/webui` |
| Core config | `/etc/oxidns/config.yaml` |
| Full config template (read-only) | `/usr/share/oxidns/config.full.yaml` |
| Working directory | `/var/lib/oxidns` |
| UCI config | `/etc/config/oxidns` |
| Geo data | `/usr/share/v2ray/` |
| Rule working copy | `/etc/oxidns/rules` |
| Prewarm list | `/etc/oxidns/prewarm.txt` |
| Init script | `/etc/init.d/oxidns` |

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Built on [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) and [svenshi/oxidns](https://github.com/svenshi/oxidns); thanks to the original authors.
