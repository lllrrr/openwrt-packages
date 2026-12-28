# AGENTS.md

## Repository Background

`luci-app-oxidns` is the OpenWrt LuCI management application for OxiDNS. It provides the web UI and rpcd backend used to install and manage an `oxidns` runtime on OpenWrt.

The OxiDNS Rust core source lives in a separate repository. This repository bundles a pinned official core release through the `oxidns-core` package, which is a **hard dependency** of the LuCI app in the buildroot build, so selecting `luci-app-oxidns` also selects it. The rule data is not a package any more: the ad and China domain lists are tags inside `geosite.dat`, and the device refreshes them from the newest published release. At runtime the core may still be replaced or upgraded from an uploaded archive or a verified release asset via the `Core` page. Package-managed core installation through `opkg` / `apk` is not the default runtime workflow here.

Two supported build paths must keep working:

1. **OpenWrt buildroot** — a feed containing `Makefile` and `oxidns-core/`; produces `ipk` / `apk` with the official toolchain.
2. **Local quick packaging** — `scripts/build-luci-package.sh` produces architecture-independent `ipk` (ar archive) and `apk` packages; the embedded core archive requires a SHA256 argument and is checked before extraction.

## Main Responsibilities

- LuCI pages: overview, core management, DNS hijack, Ace YAML configuration, logs, settings and DNS prewarming. There is no Geo data page.
- rpcd backend: status, service control, boot enablement, core install/reinstall/upload/remove, config read/write/validate, DNS hijack sections, prewarm and log access. Core uploads are default-deny (`allow_core_upload=1` plus the `luci-app-oxidns-core-upload` ACL group); uploaded binaries are never executed during validation. Geo data is not an rpcd operation: the core `download` executor fetches `releases/latest/download/` pointers on a cron schedule and the `reload_provider` executor refreshes the providers.
- Target mapping contract (`root/usr/share/oxidns/targets.json`) aligned with the buildroot mapping in `oxidns-core/Makefile`.
- Internationalization: Simplified Chinese translations are shipped as `luci-i18n-oxidns-zh-cn`.

## Repository Relationships

- `../oxidns`: OxiDNS Rust core repository. Owns the core program, generic releases and non-OpenWrt artifacts.
- `../luci-app-oxidns`: this repository. Owns the LuCI app, rpcd backend, package releases, geo data integration and OpenWrt-facing runtime integration.

## Boundaries

- `root/usr/share/oxidns/targets.json` is an interface contract for mapping device architectures to OxiDNS release targets; `scripts/check.sh` cross-checks it against `oxidns-core/Makefile`.
- `/usr/libexec/oxidns-postinst-init` is owned by `oxidns-core` in the buildroot (source: `oxidns-core/root/usr/libexec/oxidns-postinst-init`). Never put it back under `root/`: `luci.mk` copies `root/*` into `luci-app-oxidns`, and apk (OpenWrt 25.12+) rejects two packages declaring the same path. Both postinst scripts call the helper; `scripts/build-luci-package.sh` copies it explicitly into the standalone quick package.
- Frontend pages must call system operations through the rpcd backend. Do not perform shell/system actions directly in LuCI JavaScript.
- The configuration page is an Ace YAML editor with a textarea fallback. It may edit any part of the OxiDNS config, but must validate through the rpcd backend before saving.
- DNS hijack changes must only touch firewall sections tagged `oxidns-dns-hijack` and must set `family=any` so IPv6 :53 is covered.
- Geo data is downloaded by the core `download` executor in `config.full.yaml` from rolling `latest` pointers (no hardcoded SHA-256 pin): each `.dat` is staged together with the upstream-published `.sha256sum` from the same release, then `/usr/libexec/oxidns-geo-verify` verifies the pair and atomically installs it into `/usr/share/v2ray`, keeping the previous good file on mismatch or failure. `startup_if_missing` must stay off so a cold boot cannot abort the core.
- GitHub tokens and other secrets must not be echoed to UI, logs, or RPC error messages.
- Support both OpenWrt package systems: `opkg` / `ipk` and `apk`. Package install, upgrade, removal, validation and LuCI Software upload must stay compatible with both.

## Key Paths

- `htdocs/luci-static/resources/view/oxidns/`: LuCI JavaScript pages (including `hijack.js`, `cmeditor.js`).
- `htdocs/luci-static/resources/oxidns-ace/`: vendored BSD-3-Clause Ace prebuilt assets (no build step).
- `root/usr/libexec/rpcd/luci.oxidns`: rpcd shell backend.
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
- `.github/workflows/ci.yml`: pull-request/push checks; `.github/workflows/release.yml`: version-tag packages.

## Common Validation

Use Node.js 22 locally. The scripts derive the package version from the root `Makefile`:

```sh
scripts/check.sh
scripts/integration-check.sh
scripts/release-check.sh 0.2.1 /tmp/luci-app-oxidns-release-check
```

CI runs `scripts/check.sh`, `scripts/integration-check.sh` and `scripts/release-check.sh`, and asserts that version strings in the Makefiles, README examples and workflows agree.

## Commit Notes

- Follow the existing Conventional Commit style for LuCI app changes.
- Changes to package metadata, config writes, service control or log access should be checked against rpcd ACLs, frontend callers and all local validation scripts. Geo data changes belong in the shipped config, not in rpcd.
- The Geo data must keep following the newest published release via the `geo_download` executor and the `geo_data_update` cron job. Do not re-introduce a firmware-pinned geo tag or a LuCI/rpcd download path: both would freeze or duplicate the daily update channel.
