# Changelog

All notable changes to `luci-app-oxidns` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Version and tag policy (C9)

- **One version source**: `PKG_VERSION` in the root `Makefile` is the single
  user-visible semver. `CHANGELOG.md`'s newest `## [X.Y.Z]` entry, the release
  tag `vX.Y.Z` and `PKG_VERSION` must agree. `scripts/release-check.sh` enforces
  this before any package is built.
- **`PKG_RELEASE`** is the OpenWrt package revision inside a semver (`-rN`). It
  increments for packaging-only fixes and is never used to name a release tag.
- **One tag namespace from 0.3.0 onward**: `vX.Y.Z` (e.g. `v0.3.0`). The
  `standalone-release` workflow owns tag-triggered releases; manual
  `release.yml` publishes exactly one selected lineage (`source` quick
  packages or `buddy` firmware apks) so the two workflows cannot publish the
  same tag twice and quick/buddy artifacts are never mixed.
- **Historical tags are immutable archives**: old `standalone-v*`,
  `v0.2.0-r16`, `v0.2.0-r19-pre`, `v1.x` / `v2.0.0`, `rules-v*`, `backup/*`
  and `buddy-latest` tags are kept as read-only history and must not be
  rewritten or reused. Use the table below to orient yourself; do not treat
  those numbers as a linear version sequence.

| Tag family | Historical meaning | Current equivalent |
|---|---|---|
| `v0.1.x` | Early svenshi LuCI app | Superseded by `0.3.0` |
| `v0.2.0-r16`, `standalone-v0.2.x` | NetForgeCN evolution line before the audit rebuild | Superseded by `0.3.0` |
| `v1.0.0`, `v1.4.0`, `v2.0.0` | Parallel UI / firmware-kit numbering | Superseded by `0.3.0` |
| `rules-v*` | Geo/rules data snapshots, not app versions | Data channel, not versioned here |
| `backup/*`, `pre-*`, `ui-consolidation-baseline` | Internal checkpoints | Archive only |

## [0.5.20] - 2027-01-02

### Changed
- LuCI probe tables: remove the `Details` button column from both "Core probe (full)" and "Upstream probe"; clicking a row (or pressing Enter/Space) now opens the detail dialog, with focus restored to that row. Replace the wide `Recommendation` column in the core probe table with `answer_ttl` and narrow the shared table min-width to 52rem.
- i18n: route every probe table header and detail-dialog label in both modules through `_()`, adding Chinese translations for all new msgids in both catalogues.

## [0.5.19] - 2027-01-01

### Added
- Router-side one-click updater `scripts/oxidns-openwrt-upgrade.sh`: detects `apk`/`opkg`, derives exact package filenames (including `-rN`) from the release `sha256sums.txt`, verifies SHA-256 before installing `luci-app-oxidns` and the zh-cn translation, backs up `/etc/oxidns` and `/etc/config/oxidns`, applies `.apk-new`, restarts `rpcd`/`oxidns` and clears LuCI caches. Core binary, `config.yaml`, credentials and Geo data are untouched. Documented in both READMEs and covered by static plus end-to-end checksum tests in `scripts/check.sh`.

## [0.5.18] - 2026-12-31

### Fixed
- Buildroot compatibility: move `oxidns-core` archive and binary validation out of `Build/Prepare` into `oxidns-core/check-core-archive.sh`. OpenWrt `package.mk` expands `Build/Prepare` twice through `$(eval $(call ...))`, which stripped `$` from inline `awk` (`$$0`, `$$1`, `$$i`, `$$)`) and broke firmware builds with `awk: syntax error` / `ERROR: core archive contains unsafe paths or links`. Also fix the inverted awk exit-code polarity so valid archives pass while unsafe paths, links, special modes and oversized entries are rejected.

## [0.5.17] - 2026-12-31

### Fixed
- Release workflow: bind-mount `$GITHUB_WORKSPACE/dist-luci` into the pure-source build container so native ADB apks and ipks are written back to the workspace for checksum verification and release assembly.

## [0.5.16] - 2026-12-31

### Fixed
- Package checks: enumerate concatenated gzip tar segments explicitly in `integration-check.sh` and `release-check.sh` when asserting apk members and control-file content, so GNU tar on Linux sees the data segment of gzip-segment `.apk` packages (BSD tar on macOS exposes all segments).

## [0.5.15] - 2026-12-31

### Fixed
- Client checks: make the prewarm health polling assertions robust under slower Linux CI runners by only capturing the 8s/0ms UI timers in the test stub, letting RPC promises settle on the real event loop and allowing 120ms before asserting. Production health poll scheduling is unchanged.

## [0.5.14] - 2026-12-31

### Fixed
- Portability: replace `{64}` interval regexes in POSIX awk checks (`oxidns-geo-verify`, `scripts/check.sh`) with length/charset checks so mawk on Debian/Ubuntu and BusyBox awk verify SHA-256 pins identically; read apk data into a temporary file before searching for the PAX checksum so `gzip` never hits SIGPIPE / `stdout: Broken pipe` under Linux `set -e`.

## [0.5.13] - 2026-12-31

### Fixed
- Frontend: keep the bounded health-polling backoff (10 consecutive failures, exponential tick skipping, immediate stop on `access_denied`) while preserving the existing interval-based scheduling contract used by the LuCI client checks.

## [0.5.12] - 2026-12-31

### Security
- CI supply chain: disable persisted checkout credentials, mount pure source (no `.git`) into the package build container, pin Alpine/BusyBox images by digest and apk packages by exact version, and pass the build job's `github.sha` as `--target` on manually dispatched releases.
- Permissions: split plaintext credential methods into the `luci-app-oxidns-credentials` ACL group and core upload staging (`cgi-io upload` + `/tmp` file write) into `luci-app-oxidns-core-upload-stage`; require the credential file owner to match the running user (root on device); keep `cgi-io` and file writes out of the install-only group.
- Archive validation: reject setuid/setgid/sticky modes and cap unpacked size at 256 MiB in build, fetch and device-side tar checks; enforce an embedded core member whitelist and validate buildroot core tarball members before extraction; check gzip-segment apk `datahash` against actual data bytes.

### Fixed
- `fetch-core-assets.sh`: normalise `OUT_DIR` to a canonical absolute path before checking it against the repo tree, so nonexistent `root/<subdir>` can no longer bypass the guard.
- `oxidns-prewarm`: `seed_file()` never follows or replaces existing paths (including symlinks) and seeds atomically; `fail()` releases the single-flight lock on exit; URL probes validate `http(s)` schemes and pass `--` to curl.
- `init.d` and postinst: WebUI upgrade backups now live under preserved `/etc/oxidns/webui-backup` (with env override for offline tests) and are included in sysupgrade keep lists; `recorder-tmpfs` migration uses the shared dir lock with stale-PID reclamation; the 04:00 rebuild cron honours `prewarm.enabled` and uses `TZ=Asia/Shanghai`.
- `warm-keeper`: manual `--publish/--discover/--build/--expiry` subcommands hold the single-flight lock; `verdict_cache_commit()` atomically moves pending entries instead of truncating in place; the boot health gate has a 240s wall-clock budget (DEGRADED fallback with working local listener) and targeted single-page probe cache clears; cycle interval follows UCI `prewarm.interval`; health TCP URLs are scheme-checked.
- `oxidns-geo-verify`: match `.sha256sum` lines by filename, normalise case/CRLF, pre-remove temp targets, clean consumed staged files, and continue on partial success so verified files reload in the same cron run.
- Config and scripts: `reload_files` includes `$prewarm_fixed`; `config_validate()` has no filesystem write side effect; `cache_delete_filter` validates numeric ids before splitting; `core_probe` validates JSON reports and rejects `-` prefixed outbound names; nested helpers no longer clear caller lock-release traps; `strip-tar-eof.mjs` strips at most two zero blocks; quick-package postrm removes sysupgrade registrations; `release-trigger.sh` no longer rolls back a pushed branch on tag failure and syncs README examples; `release.yml` no longer embeds external release bodies verbatim; ShellCheck covers init.d and postinst-init.
- Frontend: warm keeper health polling has a bounded failure threshold with exponential backoff; upload error codes are localized and raw backend details are only shown for `config_invalid`; credentials panel shows an ACL capability hint; new strings are synchronized to POT and zh_Hans PO.

## [0.5.11] - 2026-12-31

### Fixed
- Runtime verification: `scripts/runtime-check-2512.sh` now extracts the BusyBox-only functions from the current rpcd library layout (`oxidns-lib/20-core.sh` and `oxidns-lib/40-observability.sh`) instead of the old single `usr/libexec/rpcd/luci.oxidns` file, fixing the `FAIL: shipped script lacks the cmp ELF check` failure on OpenWrt 25.12 rootfs runtime checks.
- Checks: add a generic guard validating every function extraction path in `runtime-check-2512.sh` against the shipped library files; remove duplicated assertion blocks in `scripts/check.sh`; document `oxidns-lib/` in `AGENTS.md`.

## [0.5.10] - 2026-12-31

### Fixed
- Prewarm: `warm-keeper` now restores the API credential context before `publish_pool` both in `run_cycle_locked` (after `build_active` cleans it up) and inside `publish_pool` itself, so dynamically promoted domains are actually published to `prewarm_pool` and routed through `cache_warm` each cycle. Add full-chain regression assertions.
- Locking: `oxidns-prewarm-lock` steal/release now commits with one atomic rename of the whole lock directory plus pid verification inside the renamed copy, eliminating the non-atomic pid-deletion window that could let two contenders hold the lock simultaneously.
- Service reload: `init.d` names all three procd instances (`core`, `prewarm`, `warm_keeper`) and sends SIGHUP only to `core`; a dead core is restarted instead of reporting false success, and an in-place reload is confirmed via `/api/health` with credentials passed through a 0600 curl config rather than argv.
- Credentials at rest: `/etc/config/oxidns` is now kept root-only 0600 after every `oxidns` UCI commit and by postinst, protecting the `github_token` and credential-bearing `download_proxy` values.
- Frontend: `modal.hide()` clears the persistent dialog DOM so plaintext credentials no longer linger after dismissal; `readOnlyValue()` no longer mirrors values into `title`; credential generation and rotation refresh `credentials_status` instead of applying the generation response as a status model.

## [0.5.9] - 2026-12-31

### Changed
- Project-wide positive-architecture cleanup: rewrite historical migration, compatibility and audit-id commentary across init.d, postinst, Makefiles, rpcd libraries, warm keeper, prewarm lock, frontend, docs and validation scripts as direct descriptions of the current architecture. Runtime upgrade invariants (UCI section ID, tmpfs query recorder, apk protected init script, dual-stack hijack family) are renamed to positive contracts without changing behaviour: `ensure_prewarm_section_id`, `ensure_recorder_tmpfs`, `copyViaExecCommand`, `create_apk_gzip_segments`.
- Documentation: align README and AGENTS.md version examples with the current release, correct the "Save & Restart" description (hard restart + readiness wait) versus "Save & Reload" (`/api/reload`), and update `runtime-pins.json` to describe only the per-target pin manifest.
- Repository layout: remove obsolete build artifacts from `dist/` so only the current release remains.

### Removed
- Dead compatibility code: the unused `PREWARM_LOCK_MAX_AGE` alias, the `oxidns_running_pid()` wrapper, the format-1 pin manifest fallback, and the negative guard for the long-removed `credentials_migrate` RPC.

## [0.5.8] - 2026-12-31

### Fixed
- Startup: `check_rule_files()` now skips `dynamic_domain_set` backing files (such as `/etc/oxidns/rules/allowlist.txt`). Those providers create their own file and may legitimately be empty, so a missing or empty allowlist no longer produces the misleading "config references rule files that are not installed" error. Static `domain_set.files` / `adguard_rule.files` are still checked, and dynamic files are excluded from the stale-file notice.
- Storage: the `query_recorder` SQLite database now lives on tmpfs (`/tmp/oxidns-query.sqlite`, `retention_days: 2`), so audit history never fills overlay flash or enters sysupgrade backups. `init.d start_service()` and `oxidns-postinst-init` migrate existing configs once and delete legacy `/etc/oxidns/query-recorder.sqlite*` files; sysupgrade keep lists name explicit `/etc/oxidns` items instead of the whole directory. Add offline regression tests covering both fixes.

## [0.5.7] - 2026-12-28

### Changed
- Configuration template: replace `config.full.yaml` with a sanitized, positive-only template. Personal LAN addresses, hostnames, privacy/security domain lists and deployment traces are replaced with RFC 2606/5737 placeholders; comments describe only configuration behaviour and usage, with a pre-deployment modification checklist at the top. The template uses named `match_*` matchers and `block_*_null` executors, Apple direct-CN domains, a dedicated prewarm cache tier, four 8192-entry caches, Quad9 DoT + Google DoT abroad consensus, DNSPod DoH in the CN group and 7-day recorder retention. Update `scripts/check.sh` and both READMEs accordingly.

### Fixed
- Packaging: `oxidns-core` is now the sole buildroot owner of `/usr/libexec/oxidns-postinst-init` (source moved to `oxidns-core/root/usr/libexec/`), resolving apk's duplicate-file-ownership failure on OpenWrt 25.12; the standalone quick package still copies the helper into its payload and regression guards cover single ownership.

## [0.5.6] - 2026-12-27

### Fixed
- Checks: guard every `.github/workflows/*.yml` assertion in `scripts/check.sh` with a single `HAVE_WORKFLOWS` flag so the buddycompile snapshot (which strips `.github/`) passes `Package static checks`; add a snapshot-layout run to `scripts/test.sh`.
- Packaging (r2): `oxidns-core` is now the sole buildroot owner of `/usr/libexec/oxidns-postinst-init`. Previously both `luci-app-oxidns` (via `luci.mk` copying `root/*`) and `oxidns-core` installed the same file, so OpenWrt 25.12's apk failed `make package/install` with `trying to overwrite usr/libexec/oxidns-postinst-init owned by oxidns-core-1.7.1-r1`. Move the shared helper source to `oxidns-core/root/usr/libexec/oxidns-postinst-init`, keep the standalone quick package copying it into its payload, and add regression guards for single ownership.
- Packaging: `oxidns-core/Makefile` now installs the shared `oxidns-postinst-init` helper from `$(CURDIR)/../root/...`. Since v0.5.3 it pointed at `$(CURDIR)/root/...`, which failed OpenWrt buildroot builds with `install: cannot stat` because `$(CURDIR)` is the `oxidns-core/` subdirectory while the helper lives in the parent package root. Add a regression check that resolves the install source and verifies the file exists.

## [0.5.5] - 2026-12-27

### Fixed
- Audit all LuCI help/explanation text and align it with the current implementation:
  - Prewarm dynamic warm keeper: replace the obsolete "Phase 2" description with the actual behaviour (promotion into the dynamic warm pool, TTL refresh, cold-domain retirement, and the exact effect of turning it off).
  - Configuration: the explanation list now describes both "Save & Reload" (fast in-place reload) and "Save & Restart" (full restart), replacing the old "reloading in place when possible" text.
  - Plugins cache panel: no longer points at the removed "Metrics - Domains - Cache entries" page; it now directs users to Statistics for hit rates and entry counts.
  - DNS hijack: the success status no longer hardcodes LAN port 53 and refers to the configured target port.
  - Credentials: the incomplete-file warning now asks to generate new credentials instead of manually saving a username/password.
  - `log_syslog`: the hint now accurately describes writing runtime logs to the system log (`logread`) rather than claiming the LuCI log page stops showing logs.
  - Statistics routing footnote: state that privacy-chain queries are excluded while their Quad9 upstream requests are folded into Abroad.
  - Prewarm `interval=0`: describe the startup-only passes (initial plus up to two catch-up passes) instead of a single run.
  - Polish the Chinese core-install description (remove mixed English phrasing).
  - Add a regression guard in `scripts/check.sh` against stale explanation copy.

## [0.5.4] - 2026-12-26

### Fixed
- Packaging: installation/upgrade now retires any leftover Russian language pack (`oxidns.ru.lmo`, `luci-i18n-oxidns-ru` uci-default and `luci.languages.ru`), so upgraded devices no longer show a Russian option in LuCI. The distribution ships Chinese and English only.
- Guardrails: add a hard zero-Cyrillic / zero-Russian-asset check in `scripts/check.sh` so no future release can reintroduce Russian files.

## [0.5.3] - 2026-12-26

### Added
- Configuration: add a "Save & Reload" button next to "Save & Restart". It applies the saved YAML through the core's in-place `/api/reload` without restarting DNS, so routine edits take effect faster; "Save & Restart" remains the full restart needed for startup-only settings such as `log.level`.

### Fixed
- Template: `config.full.yaml` now points `prewarm_pool.path` at `/var/lib/oxidns/warm-keeper/promoted.txt`, matching the warm keeper's actual state file so dynamically promoted domains enter `cache_warm` on fresh installs.
- Cron: `init.d` and `rpcd prewarm_save` now share one `sync_warm_rebuild_cron()` helper and marker constant under a single directory lock, eliminating the concurrent `/etc/crontabs/root` read-modify-write race.
- Frontend: extract `view.oxidns.lifecycle` as the single mount-aware cleanup implementation, replacing five duplicated copies and eight duplicated `isAttached()` helpers.
- i18n: page headings now use explicit `_()` literals aligned with the menu titles and are covered by the POT/PO catalogs.
- Service control: `service_start` / `service_restart` now wait for the core API to become ready before reporting success, so the statistics page no longer hits `api_unavailable` right after a restart.
- Packaging: uninstall removes its `/etc/sysupgrade.conf` entries, `/lib/upgrade/keep.d/luci-app-oxidns` and the init-script digest while keeping user data in `/etc/oxidns` and `/var/lib/oxidns`.

### Changed
- Packaging: both `luci-app-oxidns` and `oxidns-core` now share one `oxidns-postinst-init` helper for sysupgrade persistence and symlink self-heal instead of duplicating it.
- Backend: consolidate `/proc` PID discovery into one `find_core_pid()` in `00-common.sh`, used by rpcd status, `service_running()` and `init.d`.
- Docs: clarify the UCI Geo comment — no fixed core-version pin, but `.sha256sum` verification before atomic install.

### Removed
- Retire three orphan RPC methods with no frontend or external caller: `metrics_snapshot`, `prewarm_audit`, `recorder_record_detail` (keep `credentials_set` for API compatibility), and delete the unused `ensure_core_links()` helper.

## [0.5.2] - 2026-12-26

### Removed
- Statistics: remove the "routing share over time" trend block entirely. The page now shows four summary blocks and makes only two RPCs per window (`stats_summary` + `recorder_stats('plugins')`) instead of five, eliminating the three sliced summary queries and their core API load.

## [0.5.1] - 2026-12-26

### Fixed
- Statistics: the routing-share trend chart now renders its bars properly. `buildTrendSvg()` used LuCI's `E('svg')` helper, which creates HTML-namespace elements that browsers do not paint as SVG; only the axis labels appeared as inline text. It now builds the SVG tree with `document.createElementNS()` and uses theme variables for strokes and fills.

## [0.5.0] - 2026-12-25

### Changed
- Statistics: replace the former Metrics view entirely with a consolidated five-block statistics page (routing share, upstream success rate, per-cache detail + total, abroad-to-CN & dynamic learning, routing share trend), with no in-page navigation. Menu title is now "Statistics" (统计); the `oxidns/metrics` route is kept for existing bookmarks.
- Statistics: time windows are 30 min / 1 hour / 4 hours (default 1 hour), with three trend slices per window to keep router load low.
- Statistics: privacy-chain queries are excluded from all blocks, while their Quad9 upstream requests are folded into `quad9_dot_abroad` so upstream totals stay complete; `cache_warm` is shown as its own row under the Abroad group without double counting.

## [0.4.3] - 2026-12-25

### Fixed
- Config: "Save & Restart" now performs a real process restart via init (`stop_service_and_wait` + `$INIT start`) and waits until the new core process serves `/api/health` with the configured credentials, instead of an in-place `/api/reload` that left startup-only settings such as `log.level` inactive until a second hard restart. `service_reload` remains the separate in-place reload RPC.

## [0.4.2] - 2026-12-24

### Fixed
- WebUI credentials: unify clipboard copying behind one `copyText()` helper that falls back to `execCommand('copy')` on plain-HTTP router pages (where `navigator.clipboard` is unavailable) and reports the real outcome; fixes "Copy failed; select the values manually." on Generate credentials.

### Changed
- WebUI credentials: `credentials_generate` now accepts `apply=true` to generate, write and activate a fresh pair atomically in one call, returning the plaintext once. The Settings tab uses this one-step issuance flow and a single read-only credential dialog shared by Generate, Rotate and View, removing the misleading preview/save two-step flow and editable password fields. `credentials_generate` without `apply` and `credentials_set` remain available as the preview/custom-pair API.

## [0.4.1] - 2026-12-24

### Fixed
- Prewarm: `warm_keeper_status` now passes through the `lock` / `busy` heartbeat tokens so the status panel reports "Waiting for another prewarm pass to finish" instead of "Completed normally".
- Prewarm: `prewarm_save` no longer wipes `/etc/oxidns/prewarm.txt` when the optional `content` argument is omitted; an explicit empty string still clears the list.
- Prewarm: "Check & remove CN/local domains" uses the long-timeout single-pass `prewarm_prune` RPC instead of auditing and pruning separately (halving the per-domain `dig` work and avoiding default RPC timeouts); `prewarm_busy`, `prewarm_run_failed`, `prewarm_unavailable`, `invalid_prewarm_enabled` and `invalid_warm_keeper` are now mapped to readable UI errors.
- Prewarm lock: a live PID whose lock epoch is older than `PREWARM_LOCK_STALE_AGE` (3600s) is reclaimable, closing the PID-recycling stuck-lock window.
- Metrics: Live refresh re-derives cache tags from the config-derived tags so removed cache instances disappear; `stats_summary` uses one rolling cache file keyed by window instead of creating a file per minute bucket and returns its own computed document even if a concurrent caller replaces the cache file; the cache table column is now labelled "Answer count".
- DNS hijack: the headline status badge reflects `not_listening` / `partial` listener state; reload retry replays only the saved UCI state; `applyHijackState(force=true)` now correctly restores form controls on Cancel and retry; `hijack_firewall_applied` verifies live nft rules carry the current target port, not just the rule mark.

## [0.4.0] - 2026-12-24

### Fixed

- `AGENTS.md` now documents the actual Geo integrity path (rolling `latest`
  pointers with same-release `.sha256sum` verified by `oxidns-geo-verify` before
  atomic install) instead of the stale "no SHA-256 pin" wording.
- `Makefile` postinst no longer exits 0 silently when moving
  `/etc/init.d/oxidns.apk-new` fails: it reports the failure to stderr and
  continues with the `sysupgrade.conf` / `keep.d` / core-relink migrations.
- Removed dead code and unused parameters: the never-called `host.cleanup` hook
  in `buildAnalysis()`, `activeOperation` in `parts/core.js`, the unused `modal`
  require in `parts/records.js`, `stats` in `buildFetchDiagnostics()` and
  `fallback` in `numericField()`.
- Prewarm panel's 3s boot health poll and 8s post-READY coverage refresh now
  stop on `cbi-tab-inactive` (via `tabs.watchActivation`) and when the view
  detaches from the DOM, instead of polling a hidden pane forever. Both
  callbacks and `maybeStartHealthPolling()` check `document.body.contains()`
  before issuing RPCs or replacing panels, and in-place re-renders dispose the
  previous render's timers/observers.
- Manual `release.yml` no longer mixes source-built quick `.ipk`/`.apk`
  packages with firmware-built `buddy-latest` apks in one tag. A required
  `provenance` choice (`source` default, or `buddy`) selects exactly one
  lineage; the `buddy` path verifies `SHA256SUMS.buddy` coverage and requires
  the main apk to match the requested `PKG_VERSION` so a stale rolling
  `buddy-latest` cannot be published under a new version tag.
- `gate_probe()` (`oxidns-prewarm`) and `health_check()` (`oxidns-warm-keeper`)
  now accept only HTTP 2xx. Previously 3xx/4xx counted as "reachable", so a
  captive portal or block page could satisfy the boot health gate and start
  warming with no usable foreign route.
- `hijack_save` now returns `ok:false` with `code:"firewall_reload_failed"`,
  `saved:true`, `reloaded:0` and status fields when `fw4 reload` fails, instead
  of reporting `ok:true`. The UI shows a top-level `role="alert"` banner with
  a "Retry firewall reload" button, replaces the green Enabled badge with a
  "Rules not applied" warning, and `hijack_get` keeps that warning visible
  across refreshes via a best-effort live nftables rule check.
- Metrics view now clears its 30s `Live` timer in `host.cleanup` and also when
  the view node is detached from the DOM, instead of polling after the user
  leaves Metrics (0.2.1 leftover). Added `isAttached()` guards at the
  `refreshRange()`/`onRange()` entry points, disconnects the detach observer on
  cleanup, and pauses/resumes Live polling on `cbi-tab-inactive` /
  `cbi-tab-active` so hidden Metrics sub-tabs do not keep issuing ~10 rpcd
  calls every 30s. Added client-side timer assertions for all three paths.
- `scripts/check.sh` keeps every node-dependent assertion (including
  `fetch-core-assets.sh --manifest`, the upload pin matrix and `node --check`)
  inside the `HAVE_NODE` guard so minimal hosts reach the designed exit code 2
  instead of aborting with exit code 1 on a missing `node`.
- `scripts/check.sh` no longer uses BusyBox-unsupported `grep --exclude` or
  `--include`; both guards now walk files with portable `grep -rl | grep -v`
  and `find -exec grep`.
- Removed stale comments/docs: the legacy UCI password precedence note in
  `00-common.sh`, the claim that `release.yml` owns publication in `ci.yml`
  (tag releases are owned by `standalone-release.yml`), and the duplicated
  refresh-plan comment block in `oxidns-warm-keeper`.
- Removed the duplicate `Cache hit rate` msgid from `oxidns.pot` and
  `zh_Hans/oxidns.po`, which made `msgfmt --check` fail on Linux hosts with
  gettext installed (the single translated entry is kept).
- Added regression assertions locking in `input_value()`'s JSON escape
  decoding on hosts without `jsonfilter`, and README's precise "archive
  `sha256` OR binary `binary_sha256`" upload trust-root wording. Verified on
  BusyBox awk, where `decode_json_escapes` now forces `LC_ALL=C` so `\uXXXX`
  emits raw UTF-8 bytes instead of double-encoded Latin-1 characters.


- Warm keeper core API calls (`api_get`, `api_delete_entry`, `api_flush`) now
  capture `%{http_code}` through a shared `api_curl` transport and return 0
  only on 2xx. Previously `curl -sS` returned 0 on HTTP 401/404/500, so a
  failed `--rebuild` flush still printed "flushed" and warmed into an
  uncleared cache, a failed preflush delete still ran dig against a fresh old
  entry, and a failed recorder page could overwrite `heat.tsv` with an empty
  snapshot. Failures now log the status and leave previous state intact;
  added 401/500 fixture tests for all three paths.
- Prewarm single-flight lock reclaims a lock whose pid is valid but whose
  process is dead immediately, instead of waiting up to 30 minutes on the
  acquire epoch. Only a missing/invalid pid uses a short grace window
  (`PREWARM_LOCK_PID_GRACE`, default 30s) to protect a legacy concurrent
  writer. The complete pid payload is prepared in a claim file before `mkdir`
  and published with one atomic `link`/O_EXCL copy; steal and release remove
  the empty directory with `rmdir` as the commit point, closing the
  mkdir/pid preemption window. Added dead-pid and race regression tests.
- `settings_save` now reports `restart_required` and `restart_required_fields`
  when `config_path`, `working_dir` or `log_syslog` changes. UCI-only writes
  never updated the running procd instance (`-c`/`-d`, stdout/stderr), yet the
  UI only showed "Settings saved." The settings page now warns that a restart
  is required and exposes a one-click "Restart to apply" action backed by the
  existing `service_restart` RPC.
- `prewarm_save` immediately syncs the single tagged 04:00 `--rebuild` line in
  `/etc/crontabs/root` according to `enabled`, `warm_keeper` and
  `rebuild_cron`, instead of waiting for the next init.d start/restart;
  `--rebuild` now also checks the UCI switches before flushing `cache_warm`, so
  a stale cron entry cannot warm a disabled pool.
- Core upload trust root now uses every published architecture's pinned release
  archive (`core.targets.<arch>.sha256`) in addition to the optional
  `binary_sha256` (currently x86_64 only). Previously only `binary_sha256` was
  checked, so uploads always failed with `upload_pin_mismatch` on aarch64,
  i386, armv7 and armv6 even for the exact pinned official archive, while x86_64
  could only restore a byte-identical binary. READMEs and the Core page now
  state the real boundary: uploads can only restore the exact pinned official
  core, and MIPS/armv5 cannot install a core through this app. Added an offline
  upload-pin matrix test covering all five targets and unpinned architectures.
- Startup gate failure now schedules one delayed retry of the skipped first
  prewarm pass (`GATE_RETRY_DELAY`, default 30s) and waits for the warm keeper
  pool before retrying. Previously `interval=0` (run once) set `NEXT_RUN` about
  a year ahead after the gate timed out, leaving the whole boot with zero
  prewarming until the service restarted. Added a fake-clock loop regression
  test for `interval=0` + gate timeout.

### Added

- Standard dev tooling entry points: `package.json` / `package-lock.json` pin
  `jsdom` and `eslint` (dev-only, zero npm runtime dependencies), `.luci-res.lock`
  pins the LuCI client commit shared by CI and local runs, and `scripts/test.sh`
  (`npm test`) is the single validation entry used by both CI and the release
  workflow.
- ShellCheck (`.shellcheckrc` + `scripts/lint-shell.sh`) and ESLint
  (`eslint.config.mjs`, with per-file LuCI `require` globals) gates, plus a
  `node:test` unit suite under `test/` covering runtime pins, version/i18n
  consistency, config invariants and release workflow contracts. All 26 shell
  scripts and LuCI view modules pass; fixed the two dead variables found by
  ESLint and one POSIX `printf` portability issue found by ShellCheck.

## [0.3.14] - 2026-12-23

### Fixed

- Warm keeper health chips now actually render green when passing and red when
  failing. The neutral `.health-chip` base rule (grey text and border) was
  declared after the `.health-chip-ok` / `.health-chip-fail` variants with equal
  specificity, overriding both colours and making every check appear grey. The
  base rule now precedes the variants and the pass/fail rules use a compound
  class selector; added static and computed-style regression assertions.

## [0.3.13] - 2026-12-23

### Changed

- Warm keeper health gate now includes a fourth end-to-end upstream business
  probe alongside local/TCP/UDP. Before each probe, cached entries for the two
  stable foreign probe domains (`time.apple.com`, `mtalk.google.com`) are
  cleared through the core API so the query must traverse
  `seq_main -> cache_* -> forward_abroad` and return an answer within 3s
  (aligned with the configured upstream timeout). This closes the boot gap
  where plain UDP/53 and curl checks passed while DoH/DoT had not yet finished
  its TLS handshake, which could still produce 3s forward timeouts right after
  boot. Probe domains are excluded from heat accounting, and `health.detail` /
  `warm_keeper_status` expose `upstream=0/1` (`health_upstream`).
- Warm keeper status UI shows the fourth `Upstream` health chip; passing chips
  are now explicitly green (`--ox-good`) and failing chips red (`--ox-alert`),
  with a dedicated reason line when only the upstream probe fails.

## [0.3.12] - 2026-12-23

### Fixed

- Warm keeper boot single-flight: when the shared prewarm lock is held by
  phase-1 or a manual pass, `run_cycle` now returns a distinct busy code and
  the main loop retries every 5s (up to 12 attempts) instead of sleeping a
  full `INTERVAL` (5 min) with an empty active pool. The boot fixed-list
  one-shot pass is only consumed by a completed cycle and retries if it
  itself hits the lock, so boot warming is not silently skipped. `health.detail`
  clears `boot=1` once `READY`.
- Warm keeper `build_active`: an `api_setup` failure now writes a
  `build/api_auth` heartbeat and fails the cycle instead of clearing
  `active.txt` and reporting a normal completion; discovery/build failures
  likewise return a failure code so the boot one-shot pass is not consumed.
- Warm keeper status: `promoted` now counts the same validated domain lines
  sampled by `promoted_domains`, removing the "48 promoted / none shown"
  contradiction. The UI renders `lock/busy` as "Waiting for another prewarm
  pass to finish" rather than "Completed normally".

## [0.3.11] - 2026-12-23

### Changed

- Warm keeper boot health: replaced the "probe once, sleep INTERVAL (5 min),
  require two consecutive full passes" startup path with a 5s boot polling loop.
  The keeper now retries local/TCP/UDP until all three pass once, publishes
  `prewarm_pool` before marking `READY`, and immediately starts the first warm
  pass plus a one-shot fixed-list pass. If health drops during a scheduled
  cycle it returns to fast polling instead of sleeping a full interval.
- Phase-1 prewarm: the first fixed-list pass of a daemon now waits for the
  keeper's `READY` state (bounded by `GATE_TIMEOUT`) so `prewarm_pool` is
  installed first and boot entries land in `cache_warm` rather than
  `cache_abroad`. Disabled/timeout paths remain non-blocking.
- UI: the dynamic warm keeper status shows `Checking` with per-probe pass/fail
  chips and boot retry wording; the prewarm page polls `warm_keeper_status`
  every 3s while booting and stops permanently once `READY`, refreshing the
  coverage panel once after readiness.

### Fixed

- Warm keeper: create the state directory before the boot health loop writes
  `health.state`, so a fresh `/var` after boot no longer loses the probe status.

## [0.3.10] - 2026-12-23

### Changed

- Prewarm: the fixed prewarm list is now pruned to foreign-only domains.
  `prewarm_save` filters out CN / local_domains entries using the core's own
  routing verdict, and a new "Check & remove CN/local domains" action audits
  the existing list (one classification dig for unknown names) and removes
  confirmed CN/local entries. `publish_pool()` applies the same filter before
  publishing `prewarm_pool`, and `Run now` syncs the pool first so a manual
  pass lands foreign domains in `cache_warm` even when the warm keeper is
  disabled. `cache_warm` remains a slice of the Abroad tier totals.
- UI: the "Prewarm" cache card now states that it counts `cache_warm` inside
  the Abroad tier; the prewarm page adds a "Prewarm coverage (actual cache
  state)" panel reporting the fixed list + active pool across all cache
  instances (fresh / stale-only / missing, per-instance domain counts).

### Added

- RPC: `prewarm_audit` (read-only classification check), `prewarm_prune`
  (atomic list pruning with backup/rollback), `prewarm_coverage` (live cache
  coverage across all cache instances).

## [0.3.9] - 2026-12-23

### Changed

- UI: unified every card-like surface in the Metrics overview (KPI cards,
  observation cards, status strip, chart panels, region splits, link boxes,
  details box and form sections) onto a single LuCI-native flat surface —
  theme background, 1px theme border, 4px radius, 14px/16px padding, no custom
  drop shadows or coloured edge stripes. Badges and segmented controls follow
  the same theme-bound tokens, including LuCI dark mode.

### Fixed

- YAML editor: vendored `ace/ext/searchbox.js` so `Ctrl+F` / `Ctrl+H` search
  and replace the entire YAML document instead of falling back to the browser's
  native find, which could only match Ace's currently rendered viewport lines.
  Added dark-theme search bar styling, an editor hint, SRI/manifest hashes and
  regression assertions.

## [0.3.8] - 2026-12-23

### Changed

- Repository: consolidated the verified `rebuild/v3` line onto `main` as the
  sole default branch; pre-v3 history is preserved in the `backup/main-pre-v3`
  archive tag and a local git bundle. Release docs and
  `scripts/release-trigger.sh` now target `main`.

### Fixed

- CI: `scripts/busybox-check.sh` now extracts its functions from the C8 split
  rpcd libraries (`oxidns-lib/40-observability.sh`, `oxidns-lib/20-core.sh`)
  and `oxidns-auth`, so the BusyBox compatibility job passes on the
  consolidated `main` branch.
- Release tooling: `scripts/release-trigger.sh` now polls for the tag's
  workflow run instead of failing on an immediate Actions listing race.

## [0.3.7] - 2026-12-23

### Changed

- Configuration editor: replaced the vendored CodeMirror 5 (MIT) assets with
  Ace Editor 1.45.2 prebuilt `src-min-noconflict` assets (BSD-3-Clause), with
  no build step or CDN dependency. The YAML mode runs an in-browser YAML
  parser worker for line/column syntax diagnostics, plus code folding,
  find/replace, indent guides and automatic indentation.
- Kept the `cmeditor.js` wrapper contract, SRI hashing, LuCI dark-mode
  following and textarea fallback; `parts/config.js` is unchanged.
- Diagnostics: flattened the Core probe (full) and Upstream probe panels into
  single-card two-column forms with a shared action bar and scrollable result
  tables, removing the double-card border and empty side column. Pressing
  Enter in any field now runs that block's probe (IME composition ignored).

## [0.3.6] - 2026-12-23

### Changed

- Metrics overview: "Deep observations" is now always visible instead of a
  collapsible `<details>` block; the README page table reflects this.
- Metrics: `stats_summary` now accepts the dashboard's `since_ms`/`until_ms`
  window (5s cache keyed per window, <= 24h validation preserved), so the
  server's region aggregation covers the same range as the recorder panels.
  The overview donut centre, routing bar and all shares now use one exclusive
  region denominator (`abroad + cn + other`).
- Metrics: aligned KPI calibers — "Query total" no longer mixes a cumulative
  count with a sample count, "Cache hit" states Fresh/Stale/Lookup with a
  Cumulative badge, the routing bar no longer subtracts cumulative Prometheus
  blocks from a windowed sample, and the health note states which counters are
  cumulative (in-flight is a live gauge). Synchronised zh_Hans PO/POT.

## [0.3.5] - 2026-12-22

### Changed

- Translations: removed the Russian `README.ru.md` and `po/ru/oxidns.po`
  language pack; the app now ships Chinese and English only. Updated the
  historical CHANGELOG note accordingly.

### Fixed

- Metrics: aligned card badges and footnotes with their actual data sources.
  The "Blocked domains" card is now "Blocked queries" with an explicit
  "not unique domains" note and a neutral badge (it counted queries, had no
  click action, and promised a domain-list filter that does not exist);
  "Avg response" uses "Selected range" instead of "Real-time"; "Clients"
  states the selected-range 100-row cap; "Query total" switches between
  "Cumulative" and "Sample" according to its actual source; "Forwarded
  requests" drops the unrelated "Four instances combined" / `consensus`
  wording; the upstream panel footnote matches its Success rate column;
  "Active clients" rows say "View records" instead of "View path"; the CN
  total footnote includes the Apple CN tag; repeated catalogue cards say
  "View on overview".
- Metrics: health badge evaluation now checks every counter in compound
  `"A / B"` values instead of only the leading number, so a non-zero
  `no_response`, `forward_timeout` or `cronError` correctly shows a warning.
- Tooling: `sync-translations.js` now decodes C-style escaped PO msgids with
  the same `JSON.parse` rule as `check.sh` before comparing them with decoded
  source strings. Previously every msgid containing `\"` or `\\` was
  misclassified as stale and dropped (17 entries in the shipped catalogues).
  Fail-safe on parse errors and added regression assertions to `check.sh`.

## [0.3.4] - 2026-12-22

### Fixed

- Metrics: `stats_summary` now requests `/api/plugins/recorder_main/stats/plugins`
  with a 24h `since_ms`/`until_ms` window. The kernel rejects queries without
  both parameters with HTTP 400, which the rpcd wrapper surfaced as
  `stats_summary: api_unavailable` on the Metrics page. Added a real HTTP-path
  regression test in `scripts/check.sh`.
- Diagnostics: fixed the probe-detail dialog backdrop selector. The backdrop
  is mounted on `document.body` with both `oxidns-ui` and
  `oxidns-cp-modal-backdrop` classes, but the stylesheet used the descendant
  selector `.oxidns-ui .oxidns-cp-modal-backdrop` so `position:fixed`, centering
  and overlay styling never applied; changed to the compound selector
  `.oxidns-ui.oxidns-cp-modal-backdrop`. Affects both Core probe and Upstream
  probe detail dialogs.
- Metrics layout: balanced the expanded Deep observations grid. Replaced the
  uneven nested half-width stack with full-width cache instance cards and health
  KPIs, fixed 3-column ratio panels and a 2-column upstream/diagnostics pair;
  removed the single-column orphan gap at common viewport widths.
- Overview: disable the `Open WebUI` button when the API listener is
  loopback-only (`local_only`), instead of offering an unreachable
  `http://127.0.0.1:<port>` link from the browser's host. LAN and wildcard
  binds still rewrite the host to the current LuCI hostname.

## [0.3.3] - 2026-12-22

### Fixed

- Documentation: align README (中/英) with the v0.3.1 Geo integrity gate.
  Five stale statements still claimed Geo data was "not SHA-256 verified";
  the shipped config has verified `.dat` against the same-release
  `.sha256sum` since v0.3.1 via `oxidns-geo-verify`. No runtime code change.

## [0.3.2] - 2026-12-22

### Changed

- P3-7 credentials redesign: the Basic Auth pair for the built-in OxiDNS
  WebUI / management API now has exactly one source, the root-only
  `/etc/oxidns/api-auth.env`. The legacy UCI `api_pass` fallback is removed
  from `00-common.sh`, `init.d` and the shipped UCI config; rpcd and init no
  longer read or write a plaintext UCI password. The incoherent `credentials_clear`
  RPC (which the boot self-heal immediately undid) is replaced by
  `credentials_rotate`: it generates a fresh pair, writes it atomically and
  restarts the core so the old pair stops working at once. The Settings panel
  is now labelled `WebUI credentials` and explains that LuCI login is managed
  by OpenWrt. This is a deliberate break with old installs: no UCI migration
  path is provided.
- O6 metrics migration, step 2: `stats_summary` now also returns a `counters`
  document with 23 cumulative totals, the blackhole ads/security split and
  per-upstream success/latency. The Overview KPIs, Cache and Health panels,
  blocked counts and the Upstream table consume that document when present
  and keep the local Prometheus parsing as a fallback for older backends.
  Range refreshes now re-fetch the summary too. Server and client口径s are
  locked to the same fixture in `check.sh` and `luci-client-check.mjs`.

## [0.3.1] - 2026-12-22

### Added

- P2-2 Geo data integrity gate: the core `download` executor now stages
  `geoip.dat` / `geosite.dat` together with the `.sha256sum` files published
  by the same `NetForgeCN/v2ray-rules-dat` release into
  `/var/lib/oxidns/geo-staging`. The new `/usr/libexec/oxidns-geo-verify`
  script validates each pair with SHA-256 and atomically installs only
  verified files into `/usr/share/v2ray`; a missing, malformed or mismatching
  checksum leaves the installed copy untouched. `geo_data_update` now runs
  `geo_download -> geo_verify -> reload_geosite -> reload_geoip`. Core 1.7.1
  is unchanged: its `download` plugin has no digest field, so verification
  lives in this package instead of the resolver binary.

## [0.3.0] - 2026-12-22

Rebuild of `luci-app-oxidns` as a single evolution line starting from
`svenshi/luci-app-oxidns` (`42f83ad`), replaying the NetForgeCN stages in
historical order while applying the audit findings at the point where each
subsystem was introduced. Every commit is small, verifiable and paired with
the offline check suites (`scripts/check.sh`, `scripts/service-check.sh`).

### Replayed evolution stages

- **R1 — core persistence & offline migration**: kernel binary and WebUI live
  in `/etc/oxidns/core` (survives sysupgrade), runtime symlinks are restored
  at boot by `init.d` and in `postinst`, `/etc/oxidns` + `/etc/config/oxidns`
  registered in `sysupgrade.conf`, `persist_core` UCI switch for low-flash
  devices, credential fail-closed loader (`oxidns-auth`), enhanced log/core UI.
- **R2 — hardening, config & Geo single channel**: input whitelists, real-argv
  curl, percent-encoded query strings, JSON escaping, upload triple-gate, UCI
  transaction locks, `/api/reload` with three-level fallback, full
  `config.full.yaml`, listen derivation, bootstrap loop detection, Geo data as
  the single rule channel (the deprecated rules-baseline package and
  Cache Lookup diagnostic page are deliberately skipped).
- **R3 — recorder-API observability**: metrics dashboard on the core recorder
  API, structured `/api/logs`, CN/abroad region summaries, readiness gate and
  boot catch-up passes, HTTPS/TYPE65 support.
- **R4 — dynamic prewarm & tiered cache**: warm-keeper heat scoring, promotion
  and expiry, TTL-tiered scheduling, three-state health gate, tiered cache UI,
  console shell, two-layer navigation, packaging updates.

### Fixed (audit must-fix)

- **C1 (P1-2)** — `cache_warm` (1536, lazy 86700) and the `prewarm_pool`
  dynamic domain set + `seq_resolve` routing now ship in the neutral
  `config.full.yaml` template; `cache_abroad` reduced 6144 → 4608 (total still
  16384). warm-keeper publishes the active pool via
  `/api/plugins/prewarm_pool/rules` each cycle, so official-template installs
  no longer warm blindly.
- **C2 (P1-1)** — `init.d` registers exactly one tagged 04:00 cron line calling
  `oxidns-warm-keeper --rebuild`, controlled by the new UCI switch
  `oxidns.prewarm.rebuild_cron` (default on, inherited from `warm_keeper`);
  stopped with the service and never touches other crontab entries.
- **C3 (P1-3)** — shared `/usr/libexec/oxidns-prewarm-lock` directory lock
  serializes all warm paths (phase-1 daemon, `--once`/rpcd manual run,
  warm-keeper cycles, `--rebuild`) with PID liveness and stale-lock stealing;
  rpcd maps contention to `prewarm_busy`.
- **C4 (M4)** — preflush deletes followed by a failed dig now retry up to 3
  times with backoff; unrecoverable entries are recorded as `cold_hole` in
  `metrics.json` and excluded from the warmed count.

### Performance and architecture

- **C5 (P2-1)** — `plan_refresh` rewritten as a single-pass awk hash join
  (was O(N²) fork-per-domain), `build_active` promoted/candidate split in one
  awk pass, `DISCOVER_LIMIT` default bounded to 500.
- **C6 (P2-3)** — classification verdicts cached in the state dir for 24h
  (`WK_VERDICT_TTL`), cutting repeated `is_domestic` / `classify_recent`
  recorder API calls by an order of magnitude; unknown verdicts never cached.
- **C7 (P3-1/O1)** — new `/usr/libexec/oxidns-config-lib` owns the shared YAML
  listener/lazy detection; the five+ private awk copies across rpcd,
  `oxidns-prewarm` and `oxidns-warm-keeper` are now thin wrappers, with a
  dedup guard in `check.sh`.
- **C8 (P3-2/O5)** — rpcd split from a 6,668-line monolith into a 315-line
  loader + five domain libraries under `root/usr/libexec/rpcd/oxidns-lib/`
  (`00-common`, `10-config`, `20-core`, `30-prewarm`, `40-observability`),
  byte-identical function bodies and dispatch, fail-closed on missing lib.
- **C9 (P2-5/O7)** — single semver, this changelog, unified `vX.Y.Z` release
  tag namespace and version-consistency enforcement in `release-check.sh`.

### Post-release fixes (on `rebuild/v3` after `v0.3.0`)

- **CI (audit re-check)** — `integration-check.sh` now exports
  `OXIDNS_RPCD_LIB_DIR` like the other suites; the C8 rpcd library split had
  left it unset, so the first `rpcd list` assertion returned
  `rpcd_lib_missing` and `set -e` aborted the suite after a misleading
  "passed" line, blocking the standalone ADB release path.
- **P3-6** — the prewarm UI now separates "DNS replies (answered)" from
  "cache entries refilled before expiry" and states that `answered` counts
  DNS replies only, not cache refill. Catalogues updated in lockstep.
- **P3-3 + P3-4 (partial O6)** — new rpcd method `stats_summary` aggregates
  the two error-prone口径 on the server with a 5s TTL cache: cache instances
  with `cache_warm` folded into Abroad, and region class-tag shares. The
  browser renders these two口径 from the backend JSON when present and falls
  back to its local functions otherwise (per-口径 migration, no big rewrite).
  Prom parsing for the remaining panels is unchanged. `check.sh` locks the
  aggregation口径 with a four-tier fixture and a guard that a summary read
  never truncates the config file.

### Known follow-ups (not in 0.3.0)

- `prewarm_run` still executes synchronously in rpcd (O4).
- **Partially addressed**: `stats_summary` now owns cache-folding and region
  shares; the remaining browser-side Prometheus parsing (per-metric panels,
  fetch diagnostics) is still deferred to keep this migration incremental.
- Unified single-daemon warmer task model (F1) deferred until the current
  two-generation prewarm stack has soaked with the new lock and rebuild cron.

[0.3.0]: https://github.com/NetForgeCN/luci-app-oxidns/releases/tag/v0.3.0
