# luci-app-oxidns (NetForgeCN)

[中文](./README.md)

A LuCI management app for OxiDNS on OpenWrt. Once installed, `Services -> OxiDNS` gives you a complete UI for the core binary, configuration, service, logs, rule subscriptions and DNS prewarming.

Built on the [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) framework, with one extra goal: **installed and ready, resilient across upgrades, and popular domains already resolved**. Licensed under GPL-3.0-or-later.

## What this fork adds

| Capability | What you get | Why it matters |
|---|---|---|
| Bundled core | `oxidns-core` packages the official binary, WebUI and default config at build time | DNS works right after flashing; no first-run core download |
| Bundled rule baseline | `oxidns-rules-baseline` ships two rule lists (AdGuard hostlist, China domains) | First boot works offline; missing rule files are restored automatically |
| Rule subscriptions | `Data & Updates -> Rules` checks and applies updates with SHA256 verification, staging and rollback | One-click rule updates, validated and staged before replacement |
| DNS prewarming | `Configuration -> Prewarm` queries A / AAAA records ahead of time and fills the cache | First visit to common domains is served from cache |
| Core upgrades | `Data & Updates -> Core` then `Check Update` | Upgrade the core without rebuilding firmware |
| Log filtering | Keyword plus `plugin` / `qtype` / `rcode` filters and a live line count | Find the queries you care about, even in large logs |
| DNS hijack | `Overview -> DNS Hijack` redirects LAN port 53 to the local OxiDNS listener, IPv4 and IPv6 | LAN clients use OxiDNS without changing their DNS setting, with real client IPs visible |
| CodeMirror editor | Configuration page uses a YAML syntax-highlighting editor with line numbers and an internal scroll viewport | Editing long configs no longer jumps the page |
| Geo data management | `Data & Updates -> Geo data` downloads/updates geoip.dat and geosite.dat; URLs are editable and restorable | Refresh geo data without rebuilding firmware; defaults use the self-maintained rule source |
| API credential handling | Username and password live in a 0600 file and are injected as `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}` | No plaintext in UCI or YAML; one-click migration from legacy UCI |
| Upgrade self-healing | Core, WebUI, config and rules recover after sysupgrade | Keep settings, reinstall the app once, and the service is back |

## Pages

There are only four top-level entries; the former nine pages are now in-page tabs. RPCs, UCI options and ACLs are unchanged. Old URLs are kept as hidden menu nodes, so they still reach the same panels without appearing in the sidebar.

| Entry | Tab | Purpose |
|---|---|---|
| `Overview` | Overview | Core / service status, WebUI entry, config path, diagnostics shortcuts |
| `Overview` | DNS Hijack | LAN port 53 redirect switch, target port source, firewall section status |
| `Configuration` | YAML config | CodeMirror highlighting, validate and save `config.yaml` |
| `Configuration` | Settings | Repository, bundle, proxy, paths, logging and API credential management |
| `Configuration` | Prewarm | Enable switch, domain list, target endpoint, interval and manual run |
| `Data & Updates` | Core | Install, upload, upgrade, repair or remove the core |
| `Data & Updates` | Rules | Baseline status, check for updates, apply updates |
| `Data & Updates` | Geo data | geoip.dat / geosite.dat status, download URLs, directory, online update |
| `Logs` | — | Filter and refresh logs, probe every upstream (including DoQ/DoH3) for answers, TTL and latency |

Tabs are rendered lazily on first activation, so the YAML editor never measures a hidden pane. Pollers stop when you leave a tab and resume when you return.

> Security note: core uploads are disabled by default. Enable "Allow manually uploaded cores" in `Configuration -> Settings` and make sure the logged-in user belongs to the `luci-app-oxidns-core-upload` ACL group (the default root account does). Uploaded binaries are never executed during validation; they are only run as the service core. Optional SHA-256 pins in `Data & Updates -> Geo data` abort an update on mismatch and keep the current data.

## Quick start

1. Install the package as described in “Build and install”.
2. Open the `Settings` tab under `Services -> OxiDNS -> Configuration`, click `Generate credentials` in `API credentials`, and copy them immediately. Credentials are written to `/etc/oxidns/api-auth.env` with mode `0600`, never to UCI. Use `Migrate UCI password` to move a legacy UCI password and clear it.
3. In the `YAML config` tab of `Configuration`, adjust `config.yaml`, then click `Save & Restart`. Reference the credentials with `${OXIDNS_API_USER}` / `${OXIDNS_API_PASS}`; use the same placeholder form for the username as for the password:
   ```yaml
   api:
     http:
       auth:
         type: basic
         username: "${OXIDNS_API_USER}"
         password: "${OXIDNS_API_PASS}"
   ```
   If the credential file is missing, has unsafe permissions, or contains only one half of the pair, `/etc/init.d/oxidns` generates a fresh pair before starting the core. Read it back with `Settings -> API credentials -> View credentials`. A complete, safely permissioned pair is never overwritten.
4. Open `Overview`, start the service and enable it at boot. `Diagnostics` links to the upstream probe and credential manager.
5. Open the `Prewarm` tab under `Configuration`, make sure the target matches the listener in `config.yaml`, then click `Run now`.
6. Open `Logs -> Upstream probe` to read every forward upstream from `config.yaml` and query it directly: UDP/TCP/DoT/DoH go through `dig` (answers, TTL, latency) while DoQ/DoH3 are handed to the core's own `oxidns probe upstream` (verdict, answer count, latency). When `dig` fails the core re-checks the endpoint, so a hostname the router cannot resolve is not mistaken for a dead upstream.

> Basic Auth sends credentials as Base64, not encryption. Keep the management API on loopback; use TLS or a VPN before exposing it remotely.

## DNS prewarming

Prewarming walks the domain list and sends A and AAAA queries to the selected OxiDNS listener. The queries pass through that listener's rule chain, fill the cache, and later client requests hit the cache directly.

| Item | Default |
|---|---|
| Enabled | yes |
| Target | `udp://127.0.0.1:5335` (follows `listen` in `config.yaml`) |
| Interval | 3000 seconds (~50 minutes) |
| List | 75 bundled domains, editable in the page |
| Concurrency | 4 |
| Query timeout / retries | 2 seconds / 1 |

Three things make prewarming effective:

- `config.yaml` contains a `cache` plugin on the chain used by the target listener;
- the IP, port and protocol in the page match the listener's `listen` value;
- the router has `dig` (provided by `bind-dig`, installed automatically as a package dependency).

Prewarming always uses `dig` with an explicit `@IP -p PORT`. BusyBox `nslookup` is not used: its custom-port syntax differs across builds (`-port`, `-p`, or unsupported), which could send queries to port 53 and warm nothing.

`Server IP` defaults to `127.0.0.1` (the local listener); the other choice is **this device's actual LAN address**, which the backend detects from `network.lan.ipaddr` (falling back to `ip -4 addr show br-lan`), so it does not assume a `192.168.1.0/24` network. Only loopback and RFC1918 private addresses are accepted. Port and protocol are free-form. `Run now` ignores the enable switch and always runs one pass. An interval of `0` runs once at service start.

Verify it:

```sh
logread -t oxidns-prewarm              # per-pass results
/usr/libexec/oxidns-prewarm --once     # run one pass manually
dig @127.0.0.1 -p 5335 youtube.com A   # confirm the listener responds (use the port from config.yaml)
```

## Rule baseline

The baseline ships only the two lists OxiDNS actually loads. Lists are fetched and validated at build time, so the device never converts formats:

| File | Purpose |
|---|---|
| `cn-domains.txt` | Long-tail China domains, used with geosite |
| `adguard-hostlist.txt` | AdGuard HostlistsRegistry rules |

Domain-based ad blocking comes from `geosite.dat`'s `category-ads-all`. The self-hosted `NetForgeCN/v2ray-rules-dat` already merges anti-AD, AdRules, neoDevHost and netforge-ads into that category, so the standalone `anti-ad-domains.txt` / `adrules-domains.txt` / `neodevhost-domains.txt` lists were removed from the config, baseline and build script to avoid querying several near-identical tries on every lookup. To unblock a false positive, use `allowlist.txt` (it runs before the ad layer); AdGuard `@@` exceptions only apply within their own provider and cannot unblock a domain matched by geosite.

`cn-domains.txt` is converted from dnsmasq-china-list on the build machine; the original conf is not shipped. Updates go through the `Rules` page: staged, validated, then swapped in. If validation does not pass, the previous set is kept.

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

Hard dependencies selected with the app: `oxidns-core`, `oxidns-rules-baseline`, `bind-dig` (provides `dig` for prewarming), `coreutils-stat` (provides `stat` for the API credential file mode check; stripped images still fall back to `ls -ld`), plus the LuCI/rpcd base `luci-base`, `rpcd`, `jsonfilter`, `uclient-fetch` and `ca-bundle`. Artifacts appear in `bin/packages/<arch>/`.

On OpenWrt 25.12 and newer, LuCI requires every JS module factory to return a `baseclass.extend()` / `view.extend()` class constructor; every view and `parts/*` module does that (LuCI's `require` instantiates the class and hands the instance to the caller).

**The 25.12 busybox has no `od` and no `base64` applet, and the image ships no `openssl` binary**, so the app depends on none of them: random credentials fall back through `openssl rand -base64` → `base64` → `od`, and when all three are absent a pure-busybox `dd if=/dev/urandom | tr -dc` loop collects 32 characters. The ELF header check for uploaded cores compares bytes with `dd | cmp` instead of parsing `od` output.

**apk and `IPKG_INSTROOT`**: 25.12 installs with apk, which does not export `IPKG_INSTROOT` — it chroots into the target root and runs the script there. `postinst` / `postrm` therefore add a `[ -d /proc/1 ]` test so the image build does not rewrite `uci` config. `scripts/build-luci-package.sh` emits both `.ipk` (opkg) and `.apk` (apk); use whichever matches the firmware.

Supported targets: x86_64, aarch64, i386 and ARM hard-float (cortex maps to armv7, others to armv6). Soft-float ARM cannot use the published hard-float (eabihf) core. Architectures without a published musl core (for example MIPS) cannot bake in a core through buildroot because `oxidns-core` is a hard dependency; use the quick-packaging path below without an embedded core and upload a suitable core from the `Core` page.

### Option 2: Quick packaging

Requires Node.js 22, `tar`, `gzip` and `sha256sum` (`shasum -a 256` on macOS):

```sh
git clone https://github.com/NetForgeCN/luci-app-oxidns.git
cd luci-app-oxidns

# App only; install the core later from LuCI. The version defaults to the
# PKG_VERSION in the root Makefile.
./scripts/build-luci-package.sh 0.2.0 dist

# App with embedded core and rule baseline (pick the asset for your CPU)
curl -fL -O https://github.com/svenshi/oxidns/releases/download/v1.7.1/oxidns-x86_64-unknown-linux-musl.tar.gz
curl -fL -O https://github.com/NetForgeCN/luci-app-oxidns/releases/download/rules-v2026.11.24.0419/oxidns-rules-baseline-2026.11.24.0419.tar.gz
cat > sha256sums.txt <<'EOF'
6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c  oxidns-x86_64-unknown-linux-musl.tar.gz
1084a9aa8a7986c6159fbeba78433ff64c26567bfe0f782822fc3898023b2a6a  oxidns-rules-baseline-2026.11.24.0419.tar.gz
EOF
sha256sum -c sha256sums.txt
./scripts/build-luci-package.sh 0.2.0 dist-embedded \
	oxidns-x86_64-unknown-linux-musl.tar.gz \
	oxidns-rules-baseline-2026.11.24.0419.tar.gz \
	6c82984e477d70d0c9259a6c7997496e248c78a384b2b7585908bba7f4af854c \
	1084a9aa8a7986c6159fbeba78433ff64c26567bfe0f782822fc3898023b2a6a
```

The script requires a SHA256 for each embedded archive and refuses archives
containing absolute paths, `..`, links or device entries. When bumping the
core or baseline version, update the hashes in `oxidns-core/Makefile` /
`oxidns-rules-baseline/Makefile` and the checksums above together.

Install (local packages are unsigned, so verify the generated
`sha256sums.txt` first):

```sh
sha256sum -c sha256sums.txt
opkg install luci-app-oxidns_*.ipk
opkg install luci-i18n-oxidns-zh-cn_*.ipk
# apk systems, after checksum verification:
apk add ./luci-app-oxidns_*.apk ./luci-i18n-oxidns-zh-cn_*.apk
```

If apk refuses an unsigned local package, use `--allow-untrusted` only after
the `sha256sum -c` verification has succeeded.

## Persistence and upgrades

- Core and WebUI live in the persistent area `/etc/oxidns/core/`; `/usr/bin/oxidns` and `/usr/share/oxidns/webui` are only symlinks to them.
- The LuCI views, rpcd backend and `/etc/init.d/oxidns` are installed by the package under `/usr` and are replaced by the firmware on sysupgrade; the core, configuration and rule working copy stay in `/etc`.
- `/etc/oxidns` and `/etc/config/oxidns` are added to `/etc/sysupgrade.conf`, so configuration survives a keep-settings upgrade.
- At boot, missing symlinks and rule files are restored from persistent storage.
- For a firmware upgrade, keep settings, flash, then reinstall the app once to restore the `/usr` views, rpcd backend and init script; the persistent core/config do not need to be downloaded again.
- Upgrade the core with `Core -> Check Update` and the lists with `Rules`; they are independent.
- WebUI upgrade path: the core's own updater always unpacks into `webui` inside its working directory (`-d`, `/var/lib/oxidns` by default), while the API serves `/usr/share/oxidns/webui`. On service start the former is linked to the latter (only when `api.http.webui.root` in the config is that managed path), so an in-app core upgrade updates the pages actually being served. Devices that already upgraded and still show the old UI should run `Repair Reinstall` on the `Core` page. Ported from upstream `f37dbbd` (2026-11-23).

## Default paths

| Purpose | Path |
|---|---|
| Core (runtime / persistent) | `/usr/bin/oxidns` → `/etc/oxidns/core/oxidns` |
| WebUI (runtime / persistent) | `/usr/share/oxidns/webui` → `/etc/oxidns/core/webui` |
| Core config | `/etc/oxidns/config.yaml` |
| Working directory | `/var/lib/oxidns` |
| UCI config | `/etc/config/oxidns` |
| Rule baseline (read-only) | `/usr/share/oxidns/rules-baseline` |
| Rule working copy | `/etc/oxidns/rules` |
| Prewarm list | `/etc/oxidns/prewarm.txt` |
| Init script | `/etc/init.d/oxidns` |

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Built on [svenshi/luci-app-oxidns](https://github.com/svenshi/luci-app-oxidns) and [svenshi/oxidns](https://github.com/svenshi/oxidns); thanks to the original authors.
