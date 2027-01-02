# luci-app-oxidns (NetForgeCN)

[中文](./README.md)

A LuCI management app for OxiDNS on OpenWrt. Once installed, `Services -> OxiDNS` provides a UI for the core binary, configuration, service, logs and prewarming. Geo and domain-rule data are downloaded, verified and reloaded by the core according to the configuration — no separate rule package or Geo page is needed. Built on [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) and licensed under GPL-3.0-or-later.

## Core capabilities

| Capability | Description |
|---|---|
| Bundled core | The buildroot `oxidns-core` package embeds the official binary, WebUI and default config; quick packages omit the core, which can be installed from `Configuration -> Core` |
| Daily Geo update | The shipped config defines `geo_download` + a 03:00 cron job that fetches the newest `NetForgeCN/v2ray-rules-dat` release, verifies the same release's `.sha256sum` and atomically swaps the files in |
| Rules inside Geo data | Ad and China domain lists are the `category-ads-all` / `cn` tags of `geosite.dat`; to unblock a false positive, use `/etc/oxidns/rules/allowlist.txt` |
| DNS prewarming | `Configuration -> Prewarm` fills the cache with A / AAAA / HTTPS queries; dynamic prewarming can be enabled separately |
| Core management | `Configuration -> Core` installs, uploads, checks updates for, repairs or removes the core |
| Built-in WebUI credentials | Username and password live in `/etc/oxidns/api-auth.env` (`0600`) and are injected as `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}`; no plaintext in UCI or YAML |
| DNS hijack | `Configuration -> DNS Hijack` redirects LAN port 53 to the local listener over TCP/UDP and IPv4/IPv6 |
| Logs and probes | Keyword plus `plugin` / `qtype` / `rcode` log filters; `Diagnostics` offers a full core probe and a dig-based upstream probe |

## Pages

The UI has four workspaces, with navigation in the LuCI sidebar:

| Workspace | Tab | Purpose |
|---|---|---|
| `Runtime` | — | Core / service status, WebUI entry, config path, diagnostics shortcuts, `Reload` in-place reload |
| `Metrics` | Overview | Key metrics, query trend, traffic composition and the always-visible "Deep observations" section |
| `Metrics` | Domains | Query statistics, cache entries (browse / filtered delete / clear), query records |
| `Metrics` | Plugins | Scheduled tasks, cache state, matchers, dynamic rules and reload |
| `Metrics` | Raw metrics | All collected metrics, category navigation and search |
| `Diagnostics` | — | Full core probe (serial baseline + pipeline, dial_addr / bootstrap / outbound), dig upstream probe, log filtering |
| `Configuration` | Config File | Ace YAML editor (syntax diagnostics, folding, search & replace), validate and save `config.yaml` |
| `Configuration` | Settings | Repository, bundle, proxy, paths, logging and API credential management |
| `Configuration` | DNS Hijack | LAN port 53 redirect switch, target port source, firewall section status |
| `Configuration` | Prewarm | Enable switch, domain list, target endpoint, interval and manual run |
| `Configuration` | Core | Install, upload, upgrade, repair or remove the core |

### Security boundaries

- **Core uploads are disabled by default**: enable them in `Configuration -> Settings` and grant the logged-in user the `luci-app-oxidns-core-upload` ACL group (root has it by default). The upload must match the firmware trust root for the **device's own architecture** in `/usr/share/oxidns/runtime-pins.json`: an official release `.tar.gz` matches `core.targets.<arch>.sha256` (present for all 5 published targets), or a single binary matches `core.targets.<arch>.binary_sha256` (only where upstream publishes a binary digest, currently x86_64). Upload is refused (fail closed) without a matching pin, so this path can only restore the exact pinned official core, never an arbitrary or self-built binary.
- **Geo verification**: the core stages each `.dat` file together with the same release's `.sha256sum` in `/var/lib/oxidns/geo-staging`; `oxidns-geo-verify` atomically installs it into `/usr/share/v2ray` only when the digest matches, leaving the installed files untouched on failure.
- **ACL groups** (`/usr/share/rpcd/acl.d/luci-app-oxidns.json`): `luci-app-oxidns` covers local reads and writes; `luci-app-oxidns-diagnostics` covers outbound or core-cache-reading reads (`core_update_check`, `upstream_probe`, `core_probe`, `plugin_api_get`); `luci-app-oxidns-core-upload` covers core upload. Root has all groups by default; grant diagnostics read access to restricted accounts that need full probes or plugin cache details.

## Quick start

1. Install the package as described in "Build, install and release".
2. Open `WebUI credentials` under `Configuration -> Settings`, click `Generate credentials` and copy them immediately. These are the **Basic Auth credentials for the built-in OxiDNS WebUI and management API**, unrelated to the LuCI login password. They are stored in `/etc/oxidns/api-auth.env` (`0600`); saving or rotating restarts a running core so the new pair takes effect at once. If the file is missing, has unsafe permissions or contains only half of the pair, `/etc/init.d/oxidns` generates a fresh pair before starting the core; view it via `View credentials`.

   ```yaml
   api:
     http:
       auth:
         type: basic
         username: "${OXIDNS_API_USER}"
         password: "${OXIDNS_API_PASS}"
   ```

   The GitHub token and download proxy (which may embed credentials) entered on the Settings page are stored in `/etc/config/oxidns`, which is kept root-only 0600.

   The management API listens on loopback by default: the template uses `127.0.0.1:9199`; when generating the first default config, the LAN IPv4 address is probed and written as `<LAN_IP>:9199`, falling back to `127.0.0.1:9199` on failure rather than a wildcard bind. Basic Auth sends credentials as Base64, not encryption; use TLS or a VPN before exposing the API remotely.
3. In `Configuration -> Config File`, edit `config.yaml`: `Validate` only checks the editor content, `Save` only writes the file (the running core keeps its current config), `Save & Restart` writes the file, performs a hard restart and waits for the API to become ready (so startup-only settings such as `log.level` take effect), `Save & Reload` writes and calls `/api/reload` for an in-place reload without dropping DNS, and `Reload from device` replaces the editor with the file on the device. Every save creates a backup.
4. Open `Runtime`, start the service and enable it at boot.
5. Open `Configuration -> Prewarm`, confirm the current target matches the listener in `config.yaml`, and optionally click `Run now`.
6. Open `Diagnostics -> Core probe (full)` to probe every upstream from `config.yaml` with the core's `oxidns probe upstream` (applying each `dial_addr`, `bootstrap` and the entered `outbound` profile; DoQ and DoH3 included). `Upstream probe` below uses the `dig` route.

### Full configuration template

The package ships a read-only general-purpose template at `/usr/share/oxidns/config.full.yaml`, which never overwrites an existing `/etc/oxidns/config.yaml`. To start from it on a fresh device:

```sh
cp /usr/share/oxidns/config.full.yaml /etc/oxidns/config.yaml
/etc/init.d/oxidns reload
```

The template contains the complete chain (privacy short-circuit → cache → internal → `geosite:cn` plus China domains, Apple direct-CN and dynamic learning → prewarm pool → abroad fallback → outbound-to-CN re-query → TTL clamp), uses named matcher and black-hole plugins, `consensus` for CN and abroad forwarders, and enables `query_recorder`, `metrics_collector`, four 8192-entry cache instances and a dual-stack `:5335` listener. Check these items before use (see the modification checklist at the top of the file):

| Item | Template default | Notes |
|---|---|---|
| Geo directory | `/usr/share/v2ray` | `geo_download` stages files in `/var/lib/oxidns/geo-staging`; `oxidns-geo-verify` validates and swaps them in |
| Allowlist | `/etc/oxidns/rules/allowlist.txt` | Managed from LuCI; matching domains bypass the ad layer |
| Learned domains | `/var/lib/oxidns/learned-cn.txt` | Plugin-managed; do not edit by hand |
| Privacy / security lists | placeholder `private-*.example.invalid`, `block-*.example.invalid` entries | Replace with your own domains or clear `exps: []`; privacy queries skip logs and audit |
| Internal examples | `domain:lan`, `domain:home.arpa`, `192.0.2.0/24` | Replace with your LAN domains and reserved address plan |
| Upstreams and `dial_addr` | Ali DoH / DNSPod DoH / Ali DoQ; Quad9 DoT + Google DoT; Quad9 DoT privacy chain | Adjust for your region; verify with `Core probe (full)` before switching protocols |
| API listener | `127.0.0.1:9199` | Credentials are generated in LuCI and injected; never write plaintext in YAML |
| Internal forwarder | `udp://127.0.0.1:53` | Change if dnsmasq listens elsewhere and let prewarming follow the listener |

## DNS prewarming

The fixed-list warmer sends A, AAAA and HTTPS (TYPE65) queries for every listed domain to the local OxiDNS listener; the queries pass through that listener's rule chain and enter the cache. Protocol, target IP and port are derived from `listen` in `config.yaml`, and can be overridden in "Advanced: manual target". Defaults: interval 300 s, concurrency 4, query timeout 2 s. The bundled default list is `/usr/share/oxidns/prewarm.default.txt` and is editable in the page. `Run now` works regardless of the enable switch.

**The interval must be shorter than the cache's `lazy_cache_ttl`** (900 s in the template): entries enter the stale window after their TTL, so a pass inside that window triggers a background refresh instead of a cold gap. The page warns in real time based on the detected `lazy_cache_ttl`. Queries use `dig` with an explicit `@IP -p PORT` (provided by the `bind-dig` dependency). A log line `answered N/M` only means `dig` got a reply — it is not a count of cache refills.

Dynamic prewarming (Warm Keeper) is controlled by the independent switch `oxidns.prewarm.warm_keeper`. It discovers high-frequency domains from the query recorder using 30-minute weighted heat across distinct calendar days, warms only domains explicitly classified as foreign by OxiDNS, and checks the promoted pool daily — a domain with no genuine client query for 15 days is dropped. Both warmer processes pick up switch changes within five seconds; health status, the promoted pool and the last cold-domain check appear in the "Dynamic warm keeper status" panel.

```sh
logread -t oxidns-prewarm              # per-pass results
/usr/libexec/oxidns-prewarm --once     # run one pass manually
dig @127.0.0.1 -p 5335 youtube.com A   # confirm the listener responds (use the port from config.yaml)
```

## Geo and rule data

There is no separate rule package or Geo page. Ad and China domain lists live in `geosite.dat`, produced by the self-hosted `NetForgeCN/v2ray-rules-dat`: `category-ads-all` merges anti-AD, AdRules, neoDevHost and netforge-ads, while `cn` comes from dnsmasq-china-list.

| Item | Default |
|---|---|
| GeoIP URL | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geoip.dat` |
| GeoSite URL | `https://github.com/NetForgeCN/v2ray-rules-dat/releases/latest/download/geosite.dat` |
| Directory | `/usr/share/v2ray` |
| Schedule | 03:00 daily (Asia/Shanghai), then reload geo providers |
| Integrity | same-release `.sha256sum` checked by `oxidns-geo-verify`; no firmware pin |

`startup_if_missing` is `false`: a router may boot before its uplink is ready, so a failed startup download must not abort the core. The first copy comes from the firmware's `v2ray-geoip` / `v2ray-geosite` packages; the geo entries in `runtime-pins.json` only record the provenance of that bundled data and are not used for runtime updates. To change URLs or the schedule, edit `geo_download` and `maintenance_cron` in `/etc/oxidns/config.yaml`. To unblock a false positive, use `/etc/oxidns/rules/allowlist.txt`.

## DNS hijack

When enabled, fw4 redirect forwards LAN queries to port 53 (TCP + UDP, IPv4 + IPv6) to the local OxiDNS listener, so LAN clients need no DNS changes.

- State is defined by the `oxidns_hijack*` sections in `/etc/config/firewall`; only sections marked `oxidns-dns-hijack` are modified, and disabling removes only those managed sections before reloading the firewall.
- `family=any` is set explicitly so fw4 does not fall back to IPv4-only and miss IPv6 port 53 queries.
- The target port is read from `udp_server` / `tcp_server` in `config.yaml`; use manual mode for non-standard ports or port mapping.
- Queries then carry real client IPs in logs and statistics instead of appearing as `127.0.0.1`.

## Build, install and release

### OpenWrt buildroot (can be baked into firmware)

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

Hard dependencies: `oxidns-core`, `v2ray-geoip` / `v2ray-geosite`, `bind-dig`, `curl`, `coreutils-stat` (falls back to `ls -ld` on stripped images), `luci-base`, `rpcd`, `jsonfilter`, `uclient-fetch`, `ca-bundle`. Artifacts appear in `bin/packages/<arch>/`. Supported targets: x86_64, aarch64, i386 and ARM hard-float (cortex maps to armv7, others to armv6); soft-float ARM cannot use the published eabihf core. Architectures without a published musl core (such as MIPS or armv5) are recognized at runtime but have neither a release asset nor a `runtime-pins.json` pin: installing or upgrading the core from the `Core` page returns `unsupported_target`, and upload returns `upload_pin_mismatch` (fail closed). Such devices cannot install a core through this app; the firmware must supply a matching `oxidns-core` and pin, or use one of the 5 supported architectures.

### Quick packaging

Requires Node.js 22, `tar`, `gzip` and `sha256sum` (`shasum -a 256` on macOS):

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# App only; install the core later from LuCI
./scripts/build-luci-package.sh 0.5.20 dist

# App with embedded core (pick the asset for your CPU)
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.5.20 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c
```

The script requires a SHA256 for each embedded archive and refuses archives containing absolute paths, `..`, links or device entries. Quick packages do not produce or depend on `oxidns-core`; the core is installed from the `Core` page or supplied by the `oxidns-core` package in a buildroot firmware.

Install (local packages are unsigned, so verify the generated `sha256sums.txt` first):

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk systems (OpenWrt 25.12+), after checksum verification:
apk add --allow-untrusted ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

Released `.apk` files are OpenWrt 25.12 **native ADB packages** (`ADBd` header, produced by `apk mkpkg`) and require apk-tools 3.x; older systems should use `.ipk`. The packages are unsigned, so `sha256sum -c sha256sums.txt` must pass before `--allow-untrusted` install.

### One-click upgrade on OpenWrt

Run `scripts/oxidns-openwrt-upgrade.sh` as root on the router: it detects `apk`/`opkg`, derives the exact package filenames (including `-rN`) from the latest release's `sha256sums.txt`, verifies SHA-256, and upgrades only `luci-app-oxidns` and the zh-cn translation package. Before installing it backs up `/etc/oxidns` and `/etc/config/oxidns` to `/tmp/oxidns-backup-<timestamp>`; `config.yaml`, `api-auth.env`, the core binary and Geo data are untouched.

```sh
wget -qO- https://raw.githubusercontent.com/NetForgeCN/luci-app-oxidns/main/scripts/oxidns-openwrt-upgrade.sh > /tmp/oxidns-openwrt-upgrade.sh
sh /tmp/oxidns-openwrt-upgrade.sh
# Pin a specific release:
VERSION=0.5.20 sh /tmp/oxidns-openwrt-upgrade.sh
```

`REPO`, `API` and `BASE` environment variables override the GitHub endpoints for mirrors. To upgrade the OxiDNS core binary, use the LuCI `Core` page instead.

### Standalone release

`.github/workflows/standalone-release.yml` depends only on this repository: it packages `luci-app-oxidns` and `luci-i18n-oxidns-zh-cn` (`.ipk` + native ADB `.apk`), fetches the core tarballs for all 5 architectures after verifying them against `root/usr/share/oxidns/runtime-pins.json`, and publishes them together with `sha256sums.txt` / `SHA256SUMS.core` (11 assets in total). The core is a prebuilt Rust binary; this repo does not compile Rust.

One-command release (local validation → commit and push `main` → push the `vX.Y.Z` tag to trigger CI → wait for the result):

```sh
./scripts/release-trigger.sh            # next patch version, e.g. 0.5.20 -> 0.5.21
./scripts/release-trigger.sh 0.5.20     # or an explicit version
./scripts/release-trigger.sh --dry-run  # show the plan only
```

You can also run the `Standalone release` workflow manually in Actions: choose the `main` branch and enter a version matching `PKG_VERSION` in the root `Makefile`. The manual `Release` workflow requires a single artifact lineage: `source` (quick packages built from this repo) or `buddy` (byte-identical firmware-built apks from `buddy-latest`, with a strict version match); the two are never mixed in one tag. Published tags are immutable; historical tag mappings are in [CHANGELOG.md](CHANGELOG.md). To rehearse core verification locally:

```sh
sh scripts/fetch-core-assets.sh dist-core
(cd dist-core && sha256sum -c SHA256SUMS.core)
```

## Local validation

Dev tooling is pinned in `package.json` / `package-lock.json` (test and lint
only; the packaged firmware files contain no npm runtime dependencies):

```sh
npm ci                 # install pinned jsdom / eslint
npm test               # unified entry: lint + node:test + architecture/service/integration/package checks
npm run lint           # ShellCheck + ESLint
npm run test:unit      # node:test unit suite only
```

Browser assertions run against a real LuCI client tree pinned by
`.luci-res.lock` in CI; locally set `LUCI_RES` to
`modules/luci-base/htdocs/luci-static/resources` before `npm test` (or
`npm run test:client`). Without it the DOM checks are skipped and all other
checks still run.

## Persistence and upgrades

- The core and WebUI live in `/etc/oxidns/core/`; `/usr/bin/oxidns` and `/usr/share/oxidns/webui` are symlinks to them, restored at boot if missing.
- LuCI views, the rpcd backend and `/etc/init.d/oxidns` are installed under `/usr` and replaced by sysupgrade; configuration, the rule working copy and the core stay in `/etc`.
- Explicit items under `/etc/oxidns` (`config.yaml`, `prewarm.txt`, `rules`, `api-auth.env`, `core`) plus `/etc/config/oxidns` are added to `/etc/sysupgrade.conf` and `/lib/upgrade/keep.d/luci-app-oxidns`. The query recorder lives on tmpfs (`/tmp/oxidns-query.sqlite`), so audit history never fills flash or enters sysupgrade backups and is cleared on reboot or upgrade. After a keep-settings firmware upgrade, reinstall the app once to restore the `/usr` files.
- Upgrade the core with `Core -> Check Update`; Geo data is refreshed by `geo_download` + cron in the config. On service start, the `webui` directory inside the core's working directory is linked to `/usr/share/oxidns/webui` (only when `api.http.webui.root` points at that managed path), so an in-app core upgrade updates the pages actually served.
- Trust-root policy: by default `runtime-pins.json` SHA-256 is the sole trust root (fail-closed when no pin exists). Setting `option allow_unpinned_release '1'` allows updates without a firmware pin, verified against GitHub's `assets[].digest` plus the downloaded SHA-256; uploaded cores still always require a pin for the local architecture. Plaintext WebUI credential access is isolated in the `luci-app-oxidns-credentials` ACL group, while core upload staging and installation are split between `luci-app-oxidns-core-upload-stage` and `luci-app-oxidns-core-upload`.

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

GPL-3.0-or-later, see [LICENSE](LICENSE). [LICENSE](LICENSE) is the verbatim GPL-3.0 text; this project is licensed under GPL-3.0-or-later (GPL-3.0 or any later version). The bundled Ace Editor is BSD-3-Clause, see `htdocs/luci-static/resources/oxidns-ace/LICENSE`. Built on [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) and [svenshi/oxidns](https://github.com/svenshi/oxidns); thanks to the original authors.
