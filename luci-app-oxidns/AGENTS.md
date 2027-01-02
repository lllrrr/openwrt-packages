# AGENTS.md

## Repository Background

`luci-app-oxidns` is the OpenWrt LuCI management application for OxiDNS. It provides the web UI and rpcd backend used to install and manage an `oxidns` runtime on OpenWrt.

The OxiDNS Rust core source lives in a separate repository. This repository bundles a pinned official core release through the `oxidns-core` package, a **hard dependency** of the LuCI app in the buildroot build. Domain rules are tags inside `geosite.dat` (`cn`, `category-ads-all`, `apple-cn`), refreshed daily by the core's download and verification chain. At runtime the core may also be replaced or upgraded from an uploaded archive or a verified release asset via the `Core` page.

Two supported build paths must keep working:

1. **OpenWrt buildroot** — a feed containing `Makefile` and `oxidns-core/`; produces `ipk` / `apk` with the official toolchain.
2. **Local quick packaging** — `scripts/build-luci-package.sh` produces architecture-independent `ipk` (ar archive) and `apk` packages; the embedded core archive requires a SHA256 argument and is checked before extraction.

## Main Responsibilities

- LuCI pages: overview, core management, DNS hijack, Ace YAML configuration, logs, settings, statistics and DNS prewarming.
- rpcd backend: status, service control, boot enablement, core install/reinstall/upload/remove, config read/write/validate, DNS hijack sections, prewarm, statistics and log access. Core uploads are default-deny (`allow_core_upload=1` plus the `luci-app-oxidns-core-upload` ACL group); uploaded binaries are never executed during validation. Geo data is owned by the core: the `download` executor fetches `releases/latest/download/` pointers on a cron schedule, `oxidns-geo-verify` validates SHA-256 sums, and `reload_provider` refreshes the providers.
- Target mapping contract (`root/usr/share/oxidns/targets.json`) aligned with the buildroot mapping in `oxidns-core/Makefile`.
- Internationalization: Simplified Chinese translations are shipped as `luci-i18n-oxidns-zh-cn`.

## Repository Relationships

- `../oxidns`: OxiDNS Rust core repository. Owns the core program, generic releases and non-OpenWrt artifacts.
- `../luci-app-oxidns`: this repository. Owns the LuCI app, rpcd backend, package releases, geo data integration and OpenWrt-facing runtime integration.

## Boundaries

- `root/usr/share/oxidns/targets.json` is an interface contract for mapping device architectures to OxiDNS release targets; `scripts/check.sh` cross-checks it against `oxidns-core/Makefile`.
- `/usr/libexec/oxidns-postinst-init` is owned by `oxidns-core` in the buildroot (source: `oxidns-core/root/usr/libexec/oxidns-postinst-init`). It must remain outside `root/` because `luci.mk` copies `root/*` into `luci-app-oxidns` and apk rejects two packages declaring the same path. Both postinst scripts call it; `scripts/build-luci-package.sh` copies it explicitly into the standalone quick package.
- Frontend pages must call system operations through the rpcd backend. Do not perform shell/system actions directly in LuCI JavaScript.
- The configuration page is an Ace YAML editor with a textarea fallback. It may edit any part of the OxiDNS config, but must validate through the rpcd backend before saving.
- DNS hijack changes must only touch firewall sections tagged `oxidns-dns-hijack` and must set `family=any` so IPv6 :53 is covered.
- Geo data is downloaded by the core `download` executor in `config.full.yaml` from rolling `latest` pointers (no hardcoded SHA-256 pin): each `.dat` is staged together with the upstream-published `.sha256sum` from the same release, then `/usr/libexec/oxidns-geo-verify` verifies the pair and atomically installs it into `/usr/share/v2ray`, keeping the previous good file on mismatch or failure. `startup_if_missing` must stay off so a cold boot cannot abort the core.
- GitHub tokens and other secrets must not be echoed to UI, logs, or RPC error messages.
- Support both OpenWrt package systems: `opkg` / `ipk` and `apk`. Package install, upgrade, removal, validation and LuCI Software upload must stay compatible with both.

## Key Paths

- `htdocs/luci-static/resources/view/oxidns/`: LuCI JavaScript pages (including `hijack.js`, `cmeditor.js`).
- `htdocs/luci-static/resources/oxidns-ace/`: vendored BSD-3-Clause Ace prebuilt assets (no build step).
- `root/usr/libexec/rpcd/luci.oxidns`: rpcd shell backend loader; the domain implementations live in `root/usr/libexec/rpcd/oxidns-lib/*.sh` and are sourced before dispatch.
- `root/usr/share/luci/menu.d/luci-app-oxidns.json`: LuCI menu entries.
- `root/usr/share/rpcd/acl.d/luci-app-oxidns.json`: rpcd ACL.
- `root/usr/share/oxidns/`: target mapping and default prewarm list.
- `po/zh_Hans/oxidns.po`: Simplified Chinese translation.
- `scripts/build-luci-package.sh`: packaging script.
- `scripts/check.sh`, `scripts/integration-check.sh`, `scripts/release-check.sh`, `scripts/service-check.sh`: local validation entry points.
- `scripts/runtime-check-2512.sh`: runs the shipped credential and core-upload code paths inside an
  unpacked OpenWrt 25.12 rootfs using only that image's busybox applets, proving the od/base64/openssl
  free implementations work on a stock image. Usage: `scripts/runtime-check-2512.sh <unpacked-rootfs>`,
  or with no argument plus `OPENWRT_DIR=<build tree>` to locate the rootfs itself
  (`staging_dir/target-*/root-*`, else `bin/targets/*/*/rootfs.tar.gz`). Exit code 2
  means no rootfs was available, 1 means an assertion failed, 0 means it passed.
- `.github/workflows/ci.yml`: pull-request/push checks; `.github/workflows/standalone-release.yml`: version-tag releases; `.github/workflows/release.yml`: manual single-lineage publication.

## Common Validation

Use Node.js 22 locally. The scripts derive the package version from the root `Makefile`:

```sh
scripts/check.sh
scripts/integration-check.sh
scripts/release-check.sh 0.5.20 /tmp/luci-app-oxidns-release-check
```

CI runs `scripts/check.sh`, `scripts/integration-check.sh` and `scripts/release-check.sh`, and asserts that version strings in the Makefiles, README examples and workflows agree.

## Commit Notes

- Follow the existing Conventional Commit style for LuCI app changes.
- Changes to package metadata, config writes, service control or log access should be checked against rpcd ACLs, frontend callers and all local validation scripts. Geo data changes belong in the shipped config, not in rpcd.
- The Geo data must keep following the newest published release via the `geo_download` executor and the `geo_data_update` cron job. Do not re-introduce a firmware-pinned geo tag or a LuCI/rpcd download path: both would freeze or duplicate the daily update channel.
