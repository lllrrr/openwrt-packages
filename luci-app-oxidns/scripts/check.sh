#!/bin/sh

set -eu

# Assertions below use paths relative to the package root, so anchor on this
# file rather than on the caller's cwd (buddycompile runs it from the repo
# root, and the vendored snapshot also gets checked from elsewhere).
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

# buddycompile vendors this package via pin-sources.py, which strips .github/
# by design. Workflow assertions are mandatory in a full checkout and skipped
# in those snapshots; a single flag keeps every such block consistent.
HAVE_WORKFLOWS=0
if [ -d .github/workflows ]; then
	HAVE_WORKFLOWS=1
fi

# Shared config-lib lives at /usr/libexec on a device; offline suites point
# the scripts at the repo copy ( test wiring).
OXIDNS_CONFIG_LIB="$PWD/root/usr/libexec/oxidns-config-lib"
export OXIDNS_CONFIG_LIB

# RPCD was split into a loader plus five domain libraries (C8); static
# assertions run against a byte-identical concatenated view so every existing
# guard keeps checking the whole logical script. Runtime entry stays the loader.
RPCD_MAIN='root/usr/libexec/rpcd/luci.oxidns'
RPCD_LIB_DIR="$PWD/root/usr/libexec/rpcd/oxidns-lib"
export OXIDNS_RPCD_LIB_DIR="$RPCD_LIB_DIR"
RPCD_SRC="$(mktemp "${TMPDIR:-/tmp}/oxidns-rpcd-src.XXXXXX")"
trap 'rm -f "$RPCD_SRC"' EXIT
cat "$RPCD_MAIN" "$RPCD_LIB_DIR"/*.sh > "$RPCD_SRC"

# node carries the JS syntax, JSON, PO and pin assertions. A missing tool must
# never look like a pass, but it must not stop the shell/grep guards either --
# the snapshot builds are validated on hosts that only have a minimal sh.
if command -v node >/dev/null 2>&1; then
	HAVE_NODE=1
else
	HAVE_NODE=0
	echo "SKIP: node not found, JS/JSON/PO assertions will not run" >&2
fi

if [ "$HAVE_NODE" = 1 ]; then
node -e "const fs=require('fs'),d='htdocs/luci-static/resources/view/oxidns'; for (const f of fs.readdirSync(d).filter(x=>x.endsWith('.js')).map(x=>d+'/'+x).concat(fs.readdirSync(d+'/parts').filter(x=>x.endsWith('.js')).map(x=>d+'/parts/'+x))) new Function(fs.readFileSync(f,'utf8'));"
node -e "for (const f of ['root/usr/share/luci/menu.d/luci-app-oxidns.json','root/usr/share/rpcd/acl.d/luci-app-oxidns.json','root/usr/share/oxidns/targets.json','root/usr/share/oxidns/runtime-pins.json']) JSON.parse(require('fs').readFileSync(f,'utf8'));"
node <<'NODE'
const fs = require('fs');

const required = new Set();
for (const file of [
	'htdocs/luci-static/resources/view/oxidns/overview.js',
	'htdocs/luci-static/resources/view/oxidns/config.js',
	'htdocs/luci-static/resources/view/oxidns/data.js',
	'htdocs/luci-static/resources/view/oxidns/logs.js',
	'htdocs/luci-static/resources/view/oxidns/metrics.js',
	'htdocs/luci-static/resources/view/oxidns/shell.js',
	'htdocs/luci-static/resources/view/oxidns/modal.js',
	'htdocs/luci-static/resources/view/oxidns/parts/overview.js',
	'htdocs/luci-static/resources/view/oxidns/parts/core.js',
	'htdocs/luci-static/resources/view/oxidns/parts/config.js',
	'htdocs/luci-static/resources/view/oxidns/parts/settings.js',
	'htdocs/luci-static/resources/view/oxidns/parts/prewarm.js',
	'htdocs/luci-static/resources/view/oxidns/parts/hijack.js',
	'htdocs/luci-static/resources/view/oxidns/parts/plugins.js',
	'htdocs/luci-static/resources/view/oxidns/parts/records.js',
]) {
	const source = fs.readFileSync(file, 'utf8');
	const re = /_\(\s*(['"])((?:\\.|[^\\])*?)\1\s*\)/g;
	let match;
	while ((match = re.exec(source)))
		required.add(Function(`return ${match[1]}${match[2]}${match[1]}`)());
}

const menu = JSON.parse(fs.readFileSync('root/usr/share/luci/menu.d/luci-app-oxidns.json', 'utf8'));
// LuCI looks menu titles up in the same catalogue. A gap silently falls back
// to English in a Chinese UI, so titles are part of the hard requirement.
for (const entry of Object.values(menu)) {
	if (entry.title)
		required.add(entry.title);
}
/* Page headings must use explicit _() literals so the catalog covers them
 * and the heading agrees with the side menu. */
const shellSrc = fs.readFileSync('htdocs/luci-static/resources/view/oxidns/shell.js', 'utf8');
for (const line of shellSrc.split('\n')) {
	if (/^\t\w+: \[ /.test(line) && !line.includes("_('"))
		throw new Error(`shell.js: PAGE_META entry must use _() literals: ${line}`);
}
const menuPaths = Object.keys(menu).filter(k => k !== 'admin/services/oxidns');
const viewPaths = menuPaths.filter(k => menu[k].hidden !== true);
if (viewPaths.length !== 4)
	throw new Error(`expected 4 visible consolidated views, found ${viewPaths.length}: ${viewPaths.join(', ')}`);
const hiddenRoutes = [
	'core', 'data', 'settings', 'hijack', 'prewarm'
].map(name => `admin/services/oxidns/${name}`);
for (const path of hiddenRoutes) {
	const entry = menu[path];
	if (!entry || entry.hidden !== true || !entry.action || entry.action.type !== 'view')
		throw new Error(`missing hidden view route: ${path}`);
}

const panelDir = 'htdocs/luci-static/resources/view/oxidns/parts';
const topLevelRoute = /L\.url\(['"]admin\/services\/oxidns\/(core|settings|rules|hijack|prewarm)['"]\)/;
for (const name of fs.readdirSync(panelDir).filter(f => f.endsWith('.js'))) {
	const source = fs.readFileSync(`${panelDir}/${name}`, 'utf8');
	const match = source.match(topLevelRoute);
	if (match)
		throw new Error(`${name}: link to removed top-level route ${match[1]}; use the consolidated view + hash`);
}

function poIds(file) {
	const ids = new Set();
	const content = fs.readFileSync(file, 'utf8');
	const re = /^msgid "((?:\\.|[^"\\])*)"$/mg;
	let match;
	while ((match = re.exec(content))) {
		const id = JSON.parse(`"${match[1]}"`);
		if (id)
			ids.add(id);
	}
	return ids;
}

const pot = poIds('po/templates/oxidns.pot');
const zh = poIds('po/zh_Hans/oxidns.po');
const failures = [];

// LuCI's _() normalises the lookup key with trimws() = String(s).trim()
// .replace(/[ \t\n]+/g, ' '). A msgid carrying leading/trailing whitespace (or
// repeated internal whitespace) is therefore hashed in its trimmed form while
// lmo stores the raw form, so the lookup misses and the UI falls back to
// English. Keep every msgid in its already-normalised form; put spacing in the
// JS concatenation instead (e.g. _('Abroad') + ' ' + pct(...)).
const normId = s => s.trim().replace(/[ \t\n]+/g, ' ');
for (const id of [...required].sort()) {
	if (id !== normId(id))
		failures.push(`msgid is not trimws-normalised (i18n lookup would miss): ${JSON.stringify(id)}`);
}
for (const id of [...pot].sort()) {
	if (id !== normId(id))
		failures.push(`POT msgid is not trimws-normalised: ${JSON.stringify(id)}`);
}
for (const [label, ids] of [['POT', pot], ['zh_Hans PO', zh]]) {
	for (const id of [...required].sort()) {
		if (!ids.has(id))
			failures.push(`${label} missing msgid: ${id}`);
	}
}
for (const id of [...pot].sort()) {
	if (!required.has(id))
		failures.push(`POT stale msgid: ${id}`);
}

// sync-translations.js compares decoded source strings against PO msgids. It
// must decode C-style escaped PO literals (same JSON.parse rule as poIds),
// otherwise entries containing \" or \\ are misclassified as stale and dropped.
const syncTranslations = require('./scripts/sync-translations.js');
const samplePo = String.raw`msgid ""
"Content-Type: text/plain; charset=UTF-8\n"

msgid "Add \"foo\" to \\bar"
msgstr "添加 \"foo\" 到 \\bar"
`;
const sampleParsed = syncTranslations.parsePo(samplePo);
const sampleId = sampleParsed.entries.length === 1 && sampleParsed.entries[0].msgid;
if (sampleId !== 'Add "foo" to \\bar')
	failures.push(`sync-translations.js did not decode escaped PO msgid: ${JSON.stringify(sampleId)}`);
if (failures.length) {
	console.error(failures.join('\n'));
	process.exit(1);
}
NODE
# sync-translations.js --dry-run must not report live escaped msgids as stale.
node scripts/sync-translations.js --dry-run | grep -q 'oxidns.pot: 0 stale entries removed' || {
	echo 'sync-translations.js reports stale entries in oxidns.pot' >&2
	exit 1
}
for script in scripts/po2lmo.mjs scripts/strip-tar-eof.mjs scripts/write-apk-data-tar.mjs scripts/write-ar-archive.mjs; do
	node --check "$script"
done
node scripts/po2lmo.mjs po/zh_Hans/oxidns.po "${TMPDIR:-/tmp}/oxidns.zh-cn.lmo"
test -s "${TMPDIR:-/tmp}/oxidns.zh-cn.lmo"
rm -f "${TMPDIR:-/tmp}/oxidns.zh-cn.lmo"
fi
if command -v msgfmt >/dev/null 2>&1; then
	msgfmt --check po/zh_Hans/oxidns.po -o /dev/null
fi
for _rpcd_f in root/usr/libexec/rpcd/luci.oxidns root/usr/libexec/rpcd/oxidns-lib/*.sh; do sh -n "$_rpcd_f"; done
unset _rpcd_f
sh -n root/etc/init.d/oxidns
# [Ace] the YAML config panel must use the cmeditor wrapper and the vendored
# prebuilt assets must ship with intact sha384 SRI hashes. The panel lives under
# parts/ so the consolidated Configuration tab can embed it.
grep -q 'view.oxidns.cmeditor' htdocs/luci-static/resources/view/oxidns/parts/config.js
grep -q 'cmeditor.defer' htdocs/luci-static/resources/view/oxidns/parts/config.js
test -s htdocs/luci-static/resources/view/oxidns/cmeditor.js
ACE_DIR=htdocs/luci-static/resources/oxidns-ace
for _ace_f in ace.js mode-yaml.js worker-yaml.js theme-clouds.js theme-clouds_midnight.js ext-searchbox.js oxidns-ace.css LICENSE manifest.json; do
	test -s "$ACE_DIR/$_ace_f" || { echo "missing vendored Ace asset: $_ace_f" >&2; exit 1; }
done
unset _ace_f
python3 - <<'PY' || { echo "Ace asset version / SRI hash drift" >&2; exit 1; }
import base64, hashlib, json, re
d = 'htdocs/luci-static/resources/oxidns-ace'
m = json.load(open(d + '/manifest.json'))
src = open('htdocs/luci-static/resources/view/oxidns/cmeditor.js').read()
ver = re.search(r"ASSET_VERSION\s*=\s*'([^']+)'", src).group(1)
assert m['version'] == ver, (m['version'], ver)
embedded = dict(re.findall(r"'([^']+\.js|[^']+\.css)':\s*'sha384-([^']+)'", src))
# worker-yaml.js is loaded as a Worker (no SRI attribute support), so it is
# hashed in manifest.json only; the other assets carry integrity attributes.
assert set(embedded) == set(m['files']) - { 'worker-yaml.js' }, (set(embedded), set(m['files']))
for name, value in m['files'].items():
	hash_b64 = value.split('-', 1)[1]
	if name in embedded:
		assert embedded[name] == hash_b64, name
	actual = base64.b64encode(hashlib.sha384(open(d + '/' + name, 'rb').read()).digest()).decode()
	assert actual == hash_b64, name
PY
grep -q "'ext-searchbox.js'" htdocs/luci-static/resources/view/oxidns/cmeditor.js
grep -q "'ace/ext/searchbox'" htdocs/luci-static/resources/view/oxidns/cmeditor.js
grep -q 'new searchExt.SearchBox(editor' htdocs/luci-static/resources/view/oxidns/cmeditor.js

# [WebUI credentials] The root-only file is the ONLY source. UCI holds no
# password at all. Both callers of `oxidns check/start` must export the
# credentials: init.d for procd, rpcd for config validate/save and core install.
if grep -rq 'api_pass' root/etc root/usr/libexec htdocs/luci-static/resources/view/oxidns/parts/settings.js; then
	echo "UCI api_pass must stay absent (single root-only credential source)" >&2
	exit 1
fi
test -s root/usr/libexec/oxidns-auth
sh -n root/usr/libexec/oxidns-auth
grep -q 'load_api_credentials' root/etc/init.d/oxidns
grep -q 'load_api_credentials' "$RPCD_SRC"
# procd_set_param REPLACES the whole env table on each call, so the two
# credentials must arrive in a single call. Two calls shipped once and made the
# core start with OXIDNS_API_PASS only (empty OXIDNS_API_USER), which broke the
# API for the LuCI page.
test "$(grep -c 'procd_set_param env' root/etc/init.d/oxidns)" = 1
grep -q 'procd_set_param env "\$@"' root/etc/init.d/oxidns
grep -q 'OXIDNS_API_USER=\$API_USER' root/etc/init.d/oxidns
grep -q 'OXIDNS_API_PASS=\$API_PASS' root/etc/init.d/oxidns
grep -q 'export OXIDNS_API_USER' "$RPCD_SRC"
grep -q 'export OXIDNS_API_PASS' "$RPCD_SRC"
# Every rpcd method that calls the core API must resolve credentials through
# the shared helper. load_api_credentials() only fills API_USER/API_PASS, so a
# method reading OXIDNS_API_* right after it sends an empty Basic Auth header;
# the metrics proxy then returned api_auth on an authenticated core and every
# panel silently rendered as zero.
grep -q '^resolve_api_credentials()' "$RPCD_SRC"
test "$(grep -c '^[[:space:]]*resolve_api_credentials$' "$RPCD_SRC")" -ge 2
awk '/^metrics_core_get\(\)/{f=1} f&&/resolve_api_credentials/{ok=1} f&&/^}/{exit ok?0:1}' "$RPCD_SRC"
awk '/^metrics_core_get\(\)/{f=1} f&&/load_api_credentials/{bad=1} f&&/^}/{exit bad?1:0}' "$RPCD_SRC"
# [Diagnostics] With log_syslog=0 the core writes only to log.file; logread
# stays empty even though every query is logged. Keep the file fallback.
grep -q '^core_log_file_path()' "$RPCD_SRC"
grep -q '^read_core_log_file()' "$RPCD_SRC"
grep -q 'read_core_log_file "\$LIMIT" "\$TMP_FILE"' "$RPCD_SRC"
grep -q 'emit_log_lines_json "\$LOG_SOURCE"' "$RPCD_SRC"
# [Diagnostics] v1.7.x keeps per-query INFO in an in-memory ring exposed at
# /api/logs, which is the only reliable source when syslog/log.file are empty.
grep -q '^emit_logs_core()' "$RPCD_SRC"
grep -q 'metrics_core_get "/api/logs"' "$RPCD_SRC"
grep -q '"logs_core"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q 'callLogsCore' htdocs/luci-static/resources/view/oxidns/logs.js
grep -q 'parseCoreLogBody' htdocs/luci-static/resources/view/oxidns/logs.js
# [Process cards] PID discovery is pure /proc: comm is the executable name,
# so one walk of /proc/[0-9]*/comm is exact and needs no pidof/pgrep applet.
SHARED_COMMON='root/usr/libexec/rpcd/oxidns-lib/00-common.sh'
grep -q '^find_core_pid()' "$SHARED_COMMON"
grep -q '/proc/\[0-9\]\*' "$SHARED_COMMON"
grep -q 'FCP_DIR/comm' "$SHARED_COMMON"
grep -q 'PROC_PID="\$(find_core_pid)"' root/usr/libexec/rpcd/oxidns-lib/10-config.sh
# service_running() and init.d must reuse the same /proc path, not a pgrep fallback.
grep -q '\[ -n "\$(find_core_pid)" \]' "$SHARED_COMMON"
grep -q 'find_core_pid' root/etc/init.d/oxidns
if grep -qE 'pidof oxidns|pgrep -x oxidns' "$RPCD_SRC" "$SHARED_COMMON" root/etc/init.d/oxidns; then
	echo "error: process discovery must not use pidof/pgrep, only /proc" >&2
	exit 1
fi
# [Zero Russian assets] The app ships Chinese and English only. Fail the build
# if Cyrillic text or a Russian translation file ever reappears in a release.
python3 - <<'PY'
import os, re
rx = re.compile(r'[\u0400-\u04FF]')
bad = []
for root, dirs, files in os.walk('.'):
	dirs[:] = [d for d in dirs if d not in ('.git', 'node_modules', 'dist')]
	for f in files:
		p = os.path.join(root, f)
		try:
			s = open(p, encoding='utf-8').read()
		except Exception:
			continue
		if rx.search(s) or re.search(r'(?i)(README\.ru\.md|/po/ru/|ru_RU|i18n-oxidns-ru)', p):
			bad.append(p)
assert not bad, 'Russian/Cyrillic assets found: ' + ', '.join(bad)
print('zero Russian assets: ok')
PY
# [Explanation copy] Help text must match the current implementation, not
# removed flows (old Metrics tabs, in-place Save & Restart, fixed port 53).
if grep -qE 'Phase 2: discovers|LAN port 53|Metrics - Domains - Cache entries|reloading the core in place when possible|save a new username and password|Abroad includes all Quad9 traffic|go to Metrics for cache operations|0 = run once at service start' \
	htdocs/luci-static/resources/view/oxidns/*.js \
	htdocs/luci-static/resources/view/oxidns/parts/*.js \
	po/templates/oxidns.pot po/zh_Hans/oxidns.po; then
	echo "stale explanation copy found in frontend or catalogs" >&2
	exit 1
fi
# [Statistics view] four summary blocks, three time windows, no in-page nav.
STATS='htdocs/luci-static/resources/view/oxidns/metrics.js'
for S_TOKEN in "key: '30m', label: _('30 min')" "key: '1h',  label: _('1 hour')" \
	"key: '4h',  label: _('4 hours')" "01 Routing share (exclusive)" \
	"02 Upstream stats (success rate)" "03 Cache statistics by instance" \
	"04 Abroad-to-CN & dynamic learning" \
	"tag: 'log_cn_apple_req'" "'quad9_dot_1': 'quad9_dot_abroad'" \
	"callSummary(range.since, range.until)" \
	"callStats('plugins', range.since, range.until)" \
	"shell.wrap('metrics', host)"; do
	grep -qF "$S_TOKEN" "$STATS" || { echo "statistics view missing: $S_TOKEN" >&2; exit 1; }
done
if grep -qE "key: '(10m|15m|24h)'|setView\(|ox-viewsel|buildTrend|stats_summary_slice" "$STATS"; then
	echo "statistics view still carries old metrics navigation or trend slices" >&2
	exit 1
fi
grep -q 'addRuleDialog' htdocs/luci-static/resources/view/oxidns/parts/plugins.js
grep -q 'function downloadCsv' htdocs/luci-static/resources/view/oxidns/parts/records.js
grep -q '.oxidns-ui .route-badge{' htdocs/luci-static/resources/view/oxidns/styles.js
if grep -q 'ox-split-title' htdocs/luci-static/resources/view/oxidns/styles.js; then
	echo 'ox-split-title style must stay removed' >&2
	exit 1
fi
grep -q 'core_probe' "$RPCD_SRC"
# [Cache filter delete] browser sends only whitelisted fields; rpcd builds the
# filter body and rejects empty selections before reaching the core.
grep -q 'cache_delete_filter' "$RPCD_SRC"
grep -q 'missing_filter' "$RPCD_SRC"
grep -q 'answer_ip' "$RPCD_SRC"
grep -q 'metric-card-repeat' htdocs/luci-static/resources/view/oxidns/styles.js
# Boot self-heal: missing/unsafe/incomplete credential files must be
# regenerated before procd builds the env, otherwise a fresh firmware with an
# unresolvable ${OXIDNS_API_USER}/${OXIDNS_API_PASS} leaves the API/WebUI dead.
grep -q 'ensure_api_credentials()' root/usr/libexec/oxidns-auth
grep -q 'auth_random_secret()' root/usr/libexec/oxidns-auth
grep -q 'auth_random_user()' root/usr/libexec/oxidns-auth
grep -q 'auth_write_file()' root/usr/libexec/oxidns-auth
grep -q 'ensure_api_credentials' root/etc/init.d/oxidns
grep -q '^emit_credentials_rotate()' "$RPCD_SRC"
grep -q 'method: .credentials_rotate.' htdocs/luci-static/resources/view/oxidns/parts/settings.js
if grep -q 'uci_get api_pass' "$RPCD_SRC"; then
	echo "rpcd must not read api_pass from UCI" >&2
	exit 1
fi
grep -q 'api-credentials' htdocs/luci-static/resources/view/oxidns/parts/settings.js
# [Credential UI] 生成弹窗里的密码框按 LuCI 自带控件渲染：cbi-input-password
# 星号 + .control-group 里的显隐按钮。查看弹窗则是纯文本只读值 + 复制按钮，
# 不能出现伪装成可编辑的 readonly input。
SETTINGS=htdocs/luci-static/resources/view/oxidns/parts/settings.js
grep -q 'function passwordField(input)' "$SETTINGS"
grep -q 'cbi-input-password' "$SETTINGS"
grep -q 'cbi-button cbi-button-neutral' "$SETTINGS"
grep -q 'function showCredentialsDialog(' "$SETTINGS"
grep -q 'callCredentialsGenerate(true)' "$SETTINGS"
grep -q 'function readOnlyValue(' "$SETTINGS"
grep -q 'oxidns-readonly-value' "$SETTINGS"
grep -q 'copyValueButton(' "$SETTINGS"
# settings_save is UCI-only; the UI must surface restart_required and offer a
# one-click service restart instead of claiming the running instance changed.
grep -q 'restart_required' "$SETTINGS"
grep -q "method: 'service_restart'" "$SETTINGS"
grep -q 'oxidns-settings-restart' "$SETTINGS"
grep -q 'restart_required_fields' root/usr/libexec/rpcd/oxidns-lib/10-config.sh
# 上面这些只能证明函数名和类名还在：输入框可能仍是 type=text，显示按钮可能落在
# .control-group 外面，保存后 proxy 可能被改回明文。用真实 LuCI 客户端渲染面板、
# 打开两个凭据弹窗并真的点按钮，断言运行时 DOM。退出码 2 表示缺 jsdom/LUCI_RES，
# 不能被当成通过。
if [ -n "${LUCI_RES:-}" ] && command -v node >/dev/null 2>&1; then
	rc=0
	node scripts/luci-client-check.mjs || rc=$?
	case "$rc" in
		0) echo "ok   node scripts/luci-client-check.mjs" ;;
		2) echo "SKIP luci-client-check: jsdom or LUCI_RES missing" >&2 ;;
		*) echo "FAIL node scripts/luci-client-check.mjs" >&2; exit 1 ;;
	esac
else
	echo "skip luci-client-check (export LUCI_RES=... to run it against a real LuCI tree)"
fi
# The former shell status strip / brand bar and its Refresh button were
# removed, together with the shell-refresh-check harness that tested them.
# Optional real-browser guard: no OxiDNS layer becomes a sticky navbar that
# covers the LuCI dropdown, and the query-stats range selector renders.
if [ -n "${LUCI_TREE:-}" ] && node -e "require('puppeteer')" >/dev/null 2>&1; then
	rc=0
	node scripts/visual-render-check.js . || rc=$?
	case "$rc" in
		0) echo "ok   node scripts/visual-render-check.js" ;;
		2) echo "SKIP visual-render-check: browser/prereq missing" >&2 ;;
		*) echo "FAIL node scripts/visual-render-check.js" >&2; exit 1 ;;
	esac
else
	echo "skip visual-render-check (needs puppeteer + LUCI_TREE)"
fi
# Probe-detail dialogs are appended to document.body, outside the view root.
# The backdrop carries .oxidns-ui and .oxidns-cp-modal-backdrop on the SAME
# node: its own rule must be a compound selector (descendant selector never
# matches and leaves the dialog inline at the bottom of the page instead of a
# centered fixed overlay), and .oxidns-ui scopes the descendant modal rules.
grep -q "'class': 'oxidns-ui oxidns-cp-modal-backdrop'" \
	htdocs/luci-static/resources/view/oxidns/logs.js || \
	{ echo "probe detail backdrop lost its .oxidns-ui scope" >&2; exit 1; }
grep -qF '.oxidns-ui.oxidns-cp-modal-backdrop{position:fixed;inset:0;' \
	htdocs/luci-static/resources/view/oxidns/styles.js || \
	{ echo "probe detail backdrop lost its fixed overlay rule" >&2; exit 1; }
grep -qF '.oxidns-ui.oxidns-cp-modal-backdrop{padding:0}' \
	htdocs/luci-static/resources/view/oxidns/styles.js || \
	{ echo "probe detail backdrop lost its mobile padding rule" >&2; exit 1; }
if grep -qF '.oxidns-ui .oxidns-cp-modal-backdrop{' \
	htdocs/luci-static/resources/view/oxidns/styles.js; then
	echo "probe detail backdrop rule must be compound (.oxidns-ui.oxidns-cp-modal-backdrop), not descendant" >&2
	exit 1
fi
# [Open WebUI] A loopback-only listener is unreachable from the browser hosting
# LuCI; the button must stay disabled with the SSH-tunnel hint instead of
# offering a clickable http://127.0.0.1:<port> link that always fails.
grep -qF '!status.webui.local_only && browserWebuiUrl(status)' \
	htdocs/luci-static/resources/view/oxidns/parts/overview.js || \
	{ echo "Open WebUI button must refuse loopback-only URLs" >&2; exit 1; }
grep -qF 'WebUI listens on loopback only' \
	htdocs/luci-static/resources/view/oxidns/parts/overview.js || \
	{ echo "Open WebUI hint for loopback-only listener is missing" >&2; exit 1; }
grep -q '"credentials_status"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q '"credentials_set"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
# Credentials are managed exclusively through the root-only file and the
# credentials_status / credentials_set / credentials_rotate RPCs.
# BusyBox grep has no --exclude; list files first and filter the path instead.
# [Upstream probe] keep parser, RPC, ACL and both UI entry points wired.
grep -q 'config_upstreams' "$RPCD_SRC"
grep -q ',"ttl":' "$RPCD_SRC"
grep -q '"upstream_probe"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q 'upstream-probe' htdocs/luci-static/resources/view/oxidns/logs.js
grep -q "id.*oxidns-log-limit" htdocs/luci-static/resources/view/oxidns/logs.js
grep -q 'upstream-probe' htdocs/luci-static/resources/view/oxidns/parts/overview.js
# [Full core probe] keep the RPC, ACL and the Logs panel wired together.
grep -q '"core_probe"' "$RPCD_SRC"
grep -q '"core_probe"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q 'core-probe' htdocs/luci-static/resources/view/oxidns/logs.js
# [Dialogs] every panel must go through the shared modal helper. Native confirm
# and raw ui.showModal/hideModal calls bypass focus trapping and focus restore.
# Check each file separately: `grep -q pattern *.js` only proves that ONE of
# them matched, which is not enough for a package-wide invariant.
MODAL=htdocs/luci-static/resources/view/oxidns/modal.js
PANELS=htdocs/luci-static/resources/view/oxidns/parts
LOGS=htdocs/luci-static/resources/view/oxidns/logs.js
test -s "$MODAL"
for panel in "$PANELS"/*.js; do
	if grep -Eq '\bmodal\.' "$panel"; then
		grep -q 'require view\.oxidns\.modal as modal' "$panel" || {
			echo "$panel: must require the shared modal helper" >&2
			exit 1
		}
	fi
done
if grep -qE 'window\.confirm|ui\.showModal|ui\.hideModal|focusModal' "$PANELS"/*.js "$LOGS"; then
	echo "panels must use view.oxidns.modal instead of raw or native dialogs" >&2
	exit 1
fi
# LuCI keeps a persistent #modal_overlay and binds its own Escape handler:
# without consuming the key, closing a dialog also clicks a stale .right button.
# Promise-based dialogs must settle on every exit path, and the full-screen
# probe detail must not leave body overflow locked after closing.
grep -q 'stopPropagation' "$MODAL"
grep -q 'onDismiss' "$MODAL"
grep -q 'isOpen' "$MODAL"
grep -q 'contains(document.activeElement)' "$MODAL"
grep -q 'contains(document.activeElement)' "$LOGS"
grep -q 'typeof modal.prevOverflow ===' "$LOGS"
grep -q 'openProbeDetail' "$LOGS"
# [Upstream probe parser] Every entry under `upstreams:` may open with any of
# its keys. Real configs name their upstreams ("- tag: alidns_doh" then
# "addr:"), so a parser that only looks for "- addr:" silently drops the whole
# CN/abroad groups and the probe ends up listing just the untagged leftovers --
# which is exactly how forward_internal (the LAN resolver) became the only row.
UP_FN="$(awk '/^config_upstreams\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC")"
PA_FN="$(awk '/^parse_upstream_addr\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC")"
UP_CFG="$(mktemp)"
cat > "$UP_CFG" <<'EOF'
log:
  level: warn
plugins:
  - tag: forward_cn
    type: forward
    args:
      concurrent: 2
      upstreams:
        - tag: "alidns_doh"
          addr: "https://dns.alidns.com/dns-query"
          bootstrap: "223.5.5.5:53"
          dial_addr: "223.5.5.5"
        - tag: "dnspod_udp"
          addr: "udp://119.29.29.29:53"
        - addr: "tcp://223.6.6.6:53"
          bootstrap: "223.5.5.5:53"
        - { tag: "flow_style", addr: "udp://1.2.3.4:53" }
  - tag: forward_internal
    type: forward
    args:
      upstreams:
        - addr: "udp://192.168.1.1:53"
  - tag: cn_domains
    type: domain_set
    args:
      files:
        - /etc/oxidns/rules/cn-domains.txt
EOF
UP_OUT="$(CONFIG_PATH="$UP_CFG" /bin/sh -c "$UP_FN
config_upstreams")"
rm -f "$UP_CFG"
# Unit separator: a tab would collapse empty fields when `read` uses IFS.
TAB="$(printf '\037')"
[ "$(printf '%s\n' "$UP_OUT" | wc -l | tr -d ' ')" = "5" ] || {
	printf 'config_upstreams must find all five upstreams, got:\n%s\n' "$UP_OUT" >&2
	exit 1
}
printf '%s\n' "$UP_OUT" |
	grep -qx "forward_cn/alidns_doh${TAB}https://dns.alidns.com/dns-query${TAB}223.5.5.5:53${TAB}223.5.5.5" || {
	echo "a tag-first upstream lost its name, address, bootstrap or dial_addr" >&2
	printf '%s\n' "$UP_OUT" >&2
	exit 1
}
printf '%s\n' "$UP_OUT" |
	grep -qx "forward_cn${TAB}tcp://223.6.6.6:53${TAB}223.5.5.5:53${TAB}" || {
	echo "an addr-first upstream must use the plugin tag" >&2
	printf '%s\n' "$UP_OUT" >&2
	exit 1
}
printf '%s\n' "$UP_OUT" |
	grep -qx "forward_cn/flow_style${TAB}udp://1.2.3.4:53${TAB}${TAB}" || {
	echo "flow-style upstream entries must be parsed too" >&2
	printf '%s\n' "$UP_OUT" >&2
	exit 1
}
printf '%s\n' "$UP_OUT" |
	grep -qx "forward_internal${TAB}udp://192.168.1.1:53${TAB}${TAB}" || {
	echo "an untagged upstream must keep the plugin tag" >&2
	printf '%s\n' "$UP_OUT" >&2
	exit 1
}
if printf '%s\n' "$UP_OUT" | grep -q 'cn-domains.txt'; then
	echo "a rule file must never be reported as an upstream" >&2
	exit 1
fi
# DoQ/DoH3 must be recognised as their own scheme, so the probe can hand them
# to the core instead of a parse failure or, worse, probing the encrypted
# endpoint over plain UDP.
[ "$(/bin/sh -c "$PA_FN
parse_upstream_addr quic://dns.alidns.com:853" | cut -f1)" = "quic" ] || {
	echo "parse_upstream_addr must recognise quic://" >&2
	exit 1
}
# Encrypted upstreams must really be probed: DoH through `dig +https=<path>`,
# DoQ/DoH3 through the core's own `oxidns probe upstream`.
# with the core also re-checking a dig failure that is more likely a client
# limitation than a dead upstream. The real functions are driven against stubbed
# dig/oxidns/jsonfilter, so a wrong flag or a dropped fallback fails here instead
# of on a router.
if [ "$HAVE_NODE" = 1 ]; then
	PR_TMP="$(mktemp -d)"
	trap 'rm -rf "$PR_TMP"; rm -f "$RPCD_SRC"' EXIT
	mkdir -p "$PR_TMP/bin"
	STUB_LOG="$PR_TMP/calls"
	DIG_STUB_OUT="$PR_TMP/dig-ok.txt"
	CORE_STUB_OK="$PR_TMP/core-ok.json"
	CORE_STUB_DOWN="$PR_TMP/core-down.json"
	export STUB_LOG DIG_STUB_OUT CORE_STUB_OK CORE_STUB_DOWN

	# jsonfilter stand-in: same -i/-e contract, evaluated for real, so a wrong
	# expression cannot pass as a hit.
	cat >"$PR_TMP/bin/jsonfilter" <<'EOF'
#!/bin/sh
file=''
expr=''
while [ $# -gt 0 ]; do
	case "$1" in
		-i) file="$2"; shift 2 ;;
		-e) expr="$2"; shift 2 ;;
		*) shift ;;
	esac
done
exec node -e '
const fs = require("fs");
const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
let cur = doc;
for (const step of process.argv[2].replace(/^@/, "").split(".").filter(Boolean)) {
	const parts = step.match(/^([^\[\]]*)((?:\[\d+\])*)$/);
	if (!parts) { cur = undefined; break; }
	if (parts[1]) cur = cur == null ? undefined : cur[parts[1]];
	for (const i of (parts[2].match(/\d+/g) || [])) cur = cur == null ? undefined : cur[Number(i)];
}
process.stdout.write((cur === undefined || cur == null ? "null" : String(cur)) + "\n");
' "$file" "$expr"
EOF
	cat >"$PR_TMP/bin/dig" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$STUB_LOG.dig"
case "${DIG_STUB:-ok}" in
	ok) cat "$DIG_STUB_OUT" ;;
	noaddr) echo "dig: couldn't get address for 'dns.google': not found" >&2; exit 9 ;;
	timeout)
		echo ';; connection timed out; no servers could be reached' >&2
		exit 9
		;;
	nohttps) echo "dig: unrecognized option: +https=/dns-query" >&2; exit 1 ;;
esac
EOF
	cat >"$PR_TMP/bin/oxidns" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$STUB_LOG.core"
case "${CORE_STUB:-reachable}" in
	reachable) cat "$CORE_STUB_OK" ;;
	unreachable) cat "$CORE_STUB_DOWN" ;;
	fallback)
		# First call uses the pinned IP and times out; the retry without
		# dial_addr reaches the same host through bootstrap/system resolution.
		if [ "$(wc -l <"$STUB_LOG.core" 2>/dev/null | awk '{ print $1 + 0 }')" -le 1 ]; then
			cat "$CORE_STUB_DOWN"
		else
			cat "$CORE_STUB_OK"
		fi
		;;
	oldcore) echo "error: unrecognized subcommand 'probe'" >&2; exit 2 ;;
	panic)
		echo "thread 'main' panicked at src/infra/network/upstream/probe.rs:1110:27:" >&2
		echo 'attempt to divide by zero' >&2
		exit 101
		;;
esac
EOF
	chmod +x "$PR_TMP/bin/jsonfilter" "$PR_TMP/bin/dig" "$PR_TMP/bin/oxidns"

	cat >"$DIG_STUB_OUT" <<'EOF'
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 43820
;; ANSWER SECTION:
baidu.com.		211	IN	A	124.237.177.164
baidu.com.		211	IN	A	110.242.74.102

;; Query time: 7 msec
;; SERVER: 223.5.5.5#443(dns.alidns.com) (HTTPS)
EOF
	cat >"$CORE_STUB_OK" <<'EOF'
{
  "target": {
    "address": "quic://dns.alidns.com:853",
    "protocol": "doq",
    "server_name": "dns.alidns.com",
    "port": 853,
    "resolved_ip": "223.5.5.5",
    "resolution_source": "bootstrap",
    "uses_bootstrap": true,
    "resolution_error": null
  },
  "query": { "qname": "baidu.com.", "qtype": "A" },
  "timeout_ms": 2000,
  "serial": {
    "verdict": "reachable",
    "total_queries": 1,
    "success_count": 1,
    "failure_count": 0,
    "average_latency_ms": 14,
    "results": [
      {
        "index": 0, "query_name": "baidu.com.", "query_id": 16384, "ok": true,
        "latency_ms": 14, "response_id": 16384, "rcode": "NoError",
        "answer_count": 4, "authoritative": false, "truncated": false,
        "recursion_available": true, "error_kind": null, "error": null
      }
    ],
    "errors": []
  },
  "pipeline": { "verdict": "supported", "applicable": true }
}
EOF
	cat >"$CORE_STUB_DOWN" <<'EOF'
{
  "target": {
    "address": "quic://dns.alidns.com:853",
    "protocol": "doq",
    "server_name": "dns.alidns.com",
    "port": 853,
    "resolved_ip": "223.5.5.5",
    "resolution_source": "bootstrap",
    "uses_bootstrap": true,
    "resolution_error": null
  },
  "query": { "qname": "baidu.com.", "qtype": "A" },
  "timeout_ms": 2000,
  "serial": {
    "verdict": "unreachable",
    "total_queries": 1,
    "success_count": 0,
    "failure_count": 1,
    "average_latency_ms": 2001,
    "results": [
      {
        "index": 0, "query_name": "baidu.com.", "query_id": 16384, "ok": false,
        "latency_ms": null, "response_id": null, "rcode": null,
        "answer_count": null, "authoritative": false, "truncated": false,
        "recursion_available": false, "error_kind": "query",
        "error": "DNS query timeout after 2s"
      }
    ],
    "errors": []
  },
  "pipeline": { "verdict": "unsupported", "applicable": false }
}
EOF

	HARNESS="$PR_TMP/harness"
	{
		echo '#!/bin/sh'
		echo 'set -eu'
		echo 'TMP_ROOT="$1"; OXIDNS_BIN="$2"; PERSIST_BIN="$TMP_ROOT/absent-core"; shift 2'
		for fn in json_escape_stream json_string json_bool parse_upstream_addr \
			normalize_bootstrap_addr valid_dial_addr core_probe_bin \
			probe_json_field core_probe_upstream dig_probe \
			probe_upstream_one; do
			awk -v name="$fn" '
				index($0, name "() {") == 1 { f = 1 }
				f { print }
				f && /^\}$/ { exit }
			' "$RPCD_SRC"
		done
		echo 'probe_upstream_one "$1" "$2" "$3" "$4" "$5" "$6"'
		echo 'echo'
	} >"$HARNESS"

	run_probe() {
		rm -f "$STUB_LOG.dig" "$STUB_LOG.core" "$PR_TMP/out" "$PR_TMP/err"
		PATH="$PR_TMP/bin:$PATH" DIG_STUB="$1" CORE_STUB="$2" sh "$HARNESS" \
			"$PR_TMP" "${6:-$PR_TMP/bin/oxidns}" "$3" "$4" "$5" baidu.com A "${7:-}" \
			>"$PR_TMP/out" 2>"$PR_TMP/err" || {
			echo "probe_upstream_one crashed for $4:" >&2
			cat "$PR_TMP/err" >&2
			exit 1
		}
	}
	expect_out() {
		grep -qF "$1" "$PR_TMP/out" || {
			printf 'upstream probe: %s\n' "$2" >&2
			cat "$PR_TMP/out" >&2
			exit 1
		}
	}
	expect_call() {
		grep -qF -- "$2" "$STUB_LOG.$1" 2>/dev/null || {
			printf 'upstream probe: %s (%s never saw %s)\n' "$3" "$1" "$2" >&2
			cat "$STUB_LOG.$1" 2>/dev/null >&2 || true
			exit 1
		}
	}
	expect_no_call() {
		[ ! -f "$STUB_LOG.$1" ] || {
			printf 'upstream probe: %s\n' "$2" >&2
			cat "$STUB_LOG.$1" >&2
			exit 1
		}
	}

	# DoH: the answer must come from dig's DoH mode, no core involvement.
	run_probe ok reachable forward_cn/alidns_doh 'https://dns.alidns.com/dns-query' '223.5.5.5:53'
	expect_out '"status":"ok"' 'a DoH upstream must be probed, not called unsupported'
	expect_out '"answer":"124.237.177.164"' 'a DoH answer must come from dig'
	expect_out '"ttl":"211"' 'a DoH TTL must come from dig'
	expect_out '"via":"dig"' 'the probe path must be reported'
	expect_out '"raw":' 'the full dig output must be kept for Details'
	expect_call dig '+https=/dns-query' 'DoH must be probed with the endpoint path'
	expect_no_call core 'dig can speak DoH, the core must not be spawned'

	# A self-hosted endpoint keeps its own path and port.
	run_probe ok reachable forward_abroad/selfhosted 'https://dns.example.net:8443/resolve?ct=application/dns-message' ''
	expect_call dig '+https=/resolve' 'a custom DoH path must be used, not /dns-query'
	expect_call dig '-p 8443' 'a custom DoH port must be used'

	# DoQ: nothing but the core can speak QUIC.
	run_probe ok reachable forward_cn/alidns_doq 'quic://dns.alidns.com:853' '223.5.5.5'
	expect_out '"status":"ok"' 'a DoQ upstream must be probed by the core'
	expect_out '"latency_ms":"14"' 'the core probe latency must reach the table'
	expect_out 'core probe: 4 answer(s) via 223.5.5.5' 'the core verdict must explain the empty answer'
	expect_call core 'probe upstream quic://dns.alidns.com:853' 'DoQ must be handed to the core probe'
	expect_call core '--bootstrap 223.5.5.5:53' 'a bare bootstrap address must gain :53'
	expect_no_call dig 'DoQ must never be probed over UDP'
	# dial_addr from config.yaml pins the connection IP while the hostname
	# stays in the URL for TLS SNI; the wrapper must pass it to the core.
	run_probe ok reachable forward_cn/alidns_doq 'quic://dns.alidns.com:853' '' \
		"$PR_TMP/bin/oxidns" '223.5.5.5'
	expect_call core '--dial-addr 223.5.5.5' 'the config dial_addr must reach the core'
	expect_out '"dial_addr":"223.5.5.5"' 'the report must show the pinned IP'

	run_probe ok unreachable forward_cn/alidns_doq 'quic://dns.alidns.com:853' ''
	expect_out '"status":"error"' 'an unreachable DoQ upstream must be reported as failed'
	expect_out 'DNS query timeout after 2s' 'the core error must be shown, not a generic message'

	# A core too old for `probe`, and a core that dies on an unresolvable host
	# (1.7.1 divides by zero) must both stay explainable.
	run_probe ok oldcore forward_cn/alidns_doq 'quic://dns.alidns.com:853' ''
	expect_out '"status":"unsupported"' 'a core without `probe` must be reported as unsupported'
	expect_out 'OxiDNS 1.7.1 or newer is required' 'the unsupported reason must name the requirement'
	run_probe ok panic forward_abroad/x 'quic://no-such-host.invalid:853' ''
	expect_out 'crashed while resolving the upstream host' 'a core panic must not be reported as a dead upstream'

	# dig and DoT/DoH disagree: the core arbitrates instead of a false negative.
	run_probe noaddr reachable forward_abroad/google_dot 'tls://dns.google:853' '223.5.5.5:53'
	expect_out '"status":"ok"' 'a system-resolver failure must be re-checked by the core'
	expect_out 'dig said:' 'the disagreement must be visible'
	# A literal address that times out is a real failure: re-probing it with
	# the core would only cost another timeout and report the same thing.
	run_probe timeout reachable forward_abroad/literal 'tls://1.1.1.1:853' ''
	expect_out '"status":"error"' 'a literal-IP timeout must stay a failure'
	expect_out 'connection timed out' 'the dig message must be shown, not a generic one'
	expect_no_call core 'a literal-IP timeout must not be re-probed'
	# …and a dig without DoH support falls back to the core too.
	run_probe nohttps reachable forward_cn/alidns_doh 'https://dns.alidns.com/dns-query' ''
	expect_out '"status":"ok"' 'a dig without +https must fall back to the core'
	expect_call core 'probe upstream https://dns.alidns.com/dns-query' 'the fallback must probe the real endpoint'

	# Plain transports keep their dig path (answers, TTL, no core spawn), and a
	# missing core only degrades what dig cannot speak.
	run_probe ok reachable forward_internal 'udp://192.168.1.1:53' ''
	expect_out '"answer":"124.237.177.164"' 'a UDP upstream keeps dig answers'
	expect_no_call core 'a UDP upstream must not spawn the core'
	run_probe ok reachable forward_cn/alidns_doq 'quic://dns.alidns.com:853' '' "$PR_TMP/absent-core"
	expect_out 'the core is not installed' 'a missing core must be named as the reason'
	run_probe ok reachable forward_internal 'socks5://127.0.0.1:1080' ''
	expect_out 'proxy settings, not DNS endpoints' 'a socks5 entry is not a DNS endpoint'

	# The full core probe must report BOTH stages and honour the config's
	# dial_addr / bootstrap / outbound instead of re-resolving the hostname.
	FULL_HARNESS="$PR_TMP/full-harness"
	{
		echo '#!/bin/sh'
		echo 'set -eu'
		echo 'TMP_ROOT="$1"; OXIDNS_BIN="$2"; CONFIG_PATH="$3"; PERSIST_BIN="$TMP_ROOT/absent-core"; shift 3'
		for fn in json_escape_stream json_string json_bool normalize_bootstrap_addr \
			valid_dial_addr core_probe_bin probe_json_field parse_upstream_addr \
			dig_probe core_probe_full_attempt core_probe_full_one; do
			awk -v name="$fn" '
				index($0, name "() {") == 1 { f = 1 }
				f { print }
				f && /^\}$/ { exit }
			' "$RPCD_SRC"
		done
		echo 'core_probe_full_one "$1" "$2" "$3" "$4" "$5" baidu.com A "${6:-5s}"'
	} >"$FULL_HARNESS"
	rm -f "$STUB_LOG.core" "$PR_TMP/full-out" "$PR_TMP/full-err"
	PATH="$PR_TMP/bin:$PATH" DIG_STUB=ok CORE_STUB=reachable sh "$FULL_HARNESS" \
		"$PR_TMP" "$PR_TMP/bin/oxidns" "$PR_TMP/cfg.yaml" \
		'quic://dns.alidns.com:853' 'forward_cn/alidns_doq' '223.5.5.5' \
		'223.5.5.5:53' 'direct' >"$PR_TMP/full-out" 2>"$PR_TMP/full-err" || {
		echo "core_probe_full_one crashed:" >&2
		cat "$PR_TMP/full-err" >&2
		exit 1
	}
	for expect in '"status":"ok"' '"serial_verdict":"reachable"' \
		'"pipeline_verdict":"supported"' '"pipeline_applicable":true' \
		'"resolved_ip":"223.5.5.5"' '"rcode":"NoError"' \
		'"answer_ips":[]' '"report":' '"recommendation":'; do
		grep -qF "$expect" "$PR_TMP/full-out" || {
			printf 'full core probe: missing %s\n' "$expect" >&2
			cat "$PR_TMP/full-out" >&2
			exit 1
		}
	done
	for expect in '--dial-addr 223.5.5.5' '--outbound direct' \
		'--timeout 5s' '--pipeline-concurrency 4'; do
		grep -qF -- "$expect" "$STUB_LOG.core" || {
			printf 'full core probe: core never saw %s\n' "$expect" >&2
			cat "$STUB_LOG.core" >&2
			exit 1
		}
	done
	# A stale dial_addr must not be reported as a dead upstream when the same
	# host answers without the pin. The retry has to be explicit in the report.
	rm -f "$STUB_LOG.core" "$PR_TMP/full-out" "$PR_TMP/full-err"
	PATH="$PR_TMP/bin:$PATH" DIG_STUB=ok CORE_STUB=fallback sh "$FULL_HARNESS" \
		"$PR_TMP" "$PR_TMP/bin/oxidns" "$PR_TMP/cfg.yaml" \
		'https://doh.pub/dns-query' 'forward_cn/dnspod_doh' '119.29.29.29' \
		'223.5.5.5:53' '' '10s' >"$PR_TMP/full-out" 2>"$PR_TMP/full-err" || {
		echo "core_probe_full_one fallback crashed:" >&2
		cat "$PR_TMP/full-err" >&2
		exit 1
	}
	for expect in '"status":"ok"' '"fallback_dial":"119.29.29.29"' \
		'"answer_ips":["124.237.177.164","110.242.74.102"]'; do
		grep -qF "$expect" "$PR_TMP/full-out" || {
			printf 'fallback probe: missing %s\n' "$expect" >&2
			cat "$PR_TMP/full-out" >&2
			exit 1
		}
	done
	[ "$(wc -l <"$STUB_LOG.core" | awk '{ print $1 + 0 }')" = 2 ] || {
		echo 'fallback probe: expected exactly two core calls' >&2
		cat "$STUB_LOG.core" >&2
		exit 1
	}
	grep -qF -- '--dial-addr 119.29.29.29' "$STUB_LOG.core" || {
		echo 'fallback probe: first call lost the pinned IP' >&2
		exit 1
	}
	grep -qF -- '--timeout 10s' "$STUB_LOG.core" || {
		echo 'fallback probe: the chosen timeout was ignored' >&2
		exit 1
	}
	case "$(sed -n '2p' "$STUB_LOG.core")" in
		*--dial-addr*) echo 'fallback probe: retry still pinned the stale IP' >&2; exit 1 ;;
	esac
	echo "ok   upstream probe behaviour (r34)"
fi

# In-process reload: the core API path must exist, must read its listen
# address from config.yaml, must send Basic Auth via a 0600 curl config (never
# argv), must poll /api/reload/status and must be offered as a separate RPC.
RL_FN="$(awk '/^core_api_reload\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC")"
for RL_STEP in '-X POST' 'api/reload/status' '-K "$AR_AUTH"' \
	'chmod 600 "$AR_AUTH"' 'last_started_ms' 'last_completed_ms' \
	'AR_BEFORE_COMPLETED' 'AR_SUCCESS" != "$AR_COMPLETED' 'last_error' \
	'AR_HTTP" != "202' 'AR_HTTP" != "200'; do
	printf '%s\n' "$RL_FN" | grep -qF -- "$RL_STEP" || {
		echo "core_api_reload lost step: $RL_STEP" >&2
		exit 1
	}
done
for RL_GUARD in 'service_reload' '"service_reload":{}'; do
	grep -qF "$RL_GUARD" "$RPCD_SRC" || {
		echo "service_reload RPC registration was lost" >&2
		exit 1
	}
done
CS_FN="$(awk '/^emit_config_save_locked\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC")"
for CS_STEP in 'run_init_action "$INIT" restart' 'wait_for_core_api_ready' \
	'"core_api_not_ready"' '"restarted"'; do
	printf '%s\n' "$CS_FN" | grep -qF -- "$CS_STEP" || {
		echo "config_save hard restart lost step: $CS_STEP" >&2
		exit 1
	}
done
# Two explicit apply modes: restart=1 hard-restarts via init (log.level is
# startup-only), restart=2 / reload=true uses the fast in-place core reload.
CS_HARD="$(printf '%s\n' "$CS_FN" | awk '/^if \[ "\$RESTART" = "1" \]; then/{f=1;next} /^elif \[ "\$RESTART" = "2" \]; then/{f=0} f{print}')"
if printf '%s\n' "$CS_HARD" | grep -qF 'core_api_reload'; then
	echo "config_save hard-restart branch must not use in-process reload" >&2
	exit 1
fi
printf '%s\n' "$CS_FN" | grep -qF 'elif [ "$RESTART" = "2" ]; then' || {
	echo "config_save is missing the in-place reload branch" >&2
	exit 1
}
printf '%s\n' "$CS_FN" | grep -qF 'core_api_reload' || {
	echo "config_save reload branch must call core_api_reload" >&2
	exit 1
}
# Independent service_restart must wait for the core API before reporting ok.
SRV_FN="$(awk '/^run_service\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC")"
printf '%s\n' "$SRV_FN" | grep -qF 'wait_for_core_api_ready' || {
	echo "run_service must wait for core API readiness after start/restart" >&2
	exit 1
}
WCR_FN="$(awk '/^wait_for_core_api_ready\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC")"
for WCR_STEP in 'api/health' 'chmod 600 "$WAIT_API_AUTH"' '2??)' \
	'WAIT_API_TRY" -lt 20'; do
	printf '%s\n' "$WCR_FN" | grep -qF -- "$WCR_STEP" || {
		echo "wait_for_core_api_ready lost step: $WCR_STEP" >&2
		exit 1
	}
done
echo "ok   in-process reload via core API; config_save hard-restarts and waits for readiness"
if grep -q 'credentials_set.*api_pass' "$RPCD_SRC"; then
	echo "credentials_set must never write the password back into UCI" >&2
	exit 1
fi
# Random credential generation must survive a minimal firmware without
# openssl, coreutils base64 or coreutils od. OpenWrt 25.12's busybox builds
# NONE of those three (no od applet, no base64 applet) and no openssl package
# is installed, so the only branch that actually runs on a stock image is the
# dd + tr loop. The first three steps are optional shortcuts for hosts that
# happen to have them; the last one is mandatory.
# The implementation lives in the shared oxidns-auth library (rpcd wraps it);
# exercise the real auth_random_secret and require rpcd to stay a thin wrapper.
CRED_FN="$(awk '/^auth_random_secret\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/usr/libexec/oxidns-auth)"
for CRED_STEP in 'command -v openssl' 'command -v base64' 'command -v od' 'dd if=/dev/urandom'; do
	printf '%s\n' "$CRED_FN" | grep -qF "$CRED_STEP" || {
		echo "credentials_random_secret lost fallback step: $CRED_STEP" >&2
		exit 1
	}
done
# String presence is not enough: an `if/elif/else` chain keeps all three
# strings yet returns empty when the first tool exists but fails. Exercise the
# real function in two hostile PATHs and require a non-empty secret each time.
CRED_TMP="$(mktemp -d)"
# Case 1: openssl is present but `rand -base64` fails -> must fall through.
mkdir -p "$CRED_TMP/broken"
printf '%s\n' '#!/bin/sh' 'exit 1' > "$CRED_TMP/broken/openssl"
chmod 755 "$CRED_TMP/broken/openssl"
CRED_OUT="$(PATH="$CRED_TMP/broken:$PATH" /bin/sh -c "$CRED_FN
auth_random_secret")" || CRED_OUT=''
[ "${#CRED_OUT}" -ge 8 ] || {
	echo "auth_random_secret returned empty when openssl rand fails" >&2
	rm -rf "$CRED_TMP"
	exit 1
}
# Case 2: stock OpenWrt 25.12 -- busybox has NO od applet, NO base64 applet and
# the image ships no openssl binary. Only dd, tr and cut remain, so this is the
# configuration that actually runs on a real 25.12 device.
#
# dd is stubbed with a fixed byte stream instead of /dev/urandom: the point of
# this check is that the busybox-only branch is reachable and yields a full
# 32-character secret, and some CI/sandbox environments block /dev/urandom
# reads. The real /dev/urandom path is covered by the device build.
mkdir -p "$CRED_TMP/minimal"
printf '%s\n' '#!/bin/sh' \
	'printf "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ"' \
	> "$CRED_TMP/minimal/dd"
chmod 755 "$CRED_TMP/minimal/dd"
for CRED_TOOL in tr cut; do
	CRED_ABS="$(command -v "$CRED_TOOL" 2>/dev/null || true)"
	[ -n "$CRED_ABS" ] && ln -s "$CRED_ABS" "$CRED_TMP/minimal/$CRED_TOOL"
done
CRED_OUT="$(PATH="$CRED_TMP/minimal" /bin/sh -c "$CRED_FN
auth_random_secret")" || CRED_OUT=''
[ "${#CRED_OUT}" -eq 32 ] || {
	echo "auth_random_secret returned '${CRED_OUT}' (len ${#CRED_OUT}) with only dd/tr/cut (stock 25.12 busybox)" >&2
	rm -rf "$CRED_TMP"
	exit 1
}
rm -rf "$CRED_TMP"
# [credential boot self-heal] Exercise the real boot path with the real shared
# library: no file, partial file and unsafe mode must all end in a complete
# 0600 pair; a complete safe pair must be left byte-for-byte untouched.
AUTH_ENSURE_FN="$(awk '/^ensure_api_credentials\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/usr/libexec/oxidns-auth)"
for ENSURE_STEP in 'load_api_credentials' 'auth_random_user' 'auth_random_secret' \
	'auth_valid_user' 'auth_valid_pass' 'auth_write_file'; do
	printf '%s\n' "$AUTH_ENSURE_FN" | grep -qF "$ENSURE_STEP" || {
		echo "ensure_api_credentials lost step: $ENSURE_STEP" >&2
		exit 1
	}
done
ENSURE_TMP="$(mktemp -d)"
cat > "$ENSURE_TMP/harness.sh" <<'EOF'
#!/bin/sh
set -eu
. "$AUTH_LIB"
case "$1" in
	write) ensure_api_credentials ;;
	read) load_api_credentials ;;
esac
printf 'user=%s\npass=%s\npresent=%s\nsafe=%s\n' \
	"$API_USER" "$API_PASS" "$AUTH_FILE_PRESENT" "$AUTH_FILE_SAFE"
EOF
chmod 755 "$ENSURE_TMP/harness.sh"
ENSURE_LIB="$PWD/root/usr/libexec/oxidns-auth"
ENSURE_FILE="$ENSURE_TMP/api-auth.env"
export AUTH_LIB="$ENSURE_LIB" OXIDNS_AUTH_FILE="$ENSURE_FILE"
ensured="$("$ENSURE_TMP/harness.sh" write)"
printf '%s\n' "$ensured" | grep -q '^user=op_[A-Za-z0-9]\{8\}$' || {
	echo "ensure_api_credentials produced bad username: $ensured" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
printf '%s\n' "$ensured" | grep -q '^pass=[A-Za-z0-9]\{32\}$' || {
	echo "ensure_api_credentials produced bad password length: $ensured" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
printf '%s\n' "$ensured" | grep -q '^safe=1$' || {
	echo "ensure_api_credentials did not create a safe credential file" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
perms="$(ls -l "$ENSURE_FILE" | cut -c1-10)"
[ "$perms" = '-rw-------' ] || {
	echo "ensure_api_credentials wrote mode $perms (want -rw-------)" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
first_content="$(cat "$ENSURE_FILE")"
again="$("$ENSURE_TMP/harness.sh" write)"
[ "$(cat "$ENSURE_FILE")" = "$first_content" ] || {
	echo "ensure_api_credentials rewrote a valid credential pair" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
printf 'OXIDNS_API_USER=%s\n' "$(printf '%s\n' "$first_content" | sed -n "s/^OXIDNS_API_USER='//p" | tr -d "'")" > "$ENSURE_FILE"
chmod 600 "$ENSURE_FILE"
partial="$("$ENSURE_TMP/harness.sh" write)"
printf '%s\n' "$partial" | grep -q '^pass=[A-Za-z0-9]\{32\}$' || {
	echo "ensure_api_credentials did not repair a partial pair" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
chmod 644 "$ENSURE_FILE"
loose="$("$ENSURE_TMP/harness.sh" write)"
printf '%s\n' "$loose" | grep -q '^safe=1$' || {
	echo "ensure_api_credentials did not repair unsafe file mode" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
[ "$(ls -l "$ENSURE_FILE" | cut -c1-10)" = '-rw-------' ] || {
	echo "ensure_api_credentials left an unsafe file mode" >&2
	rm -rf "$ENSURE_TMP"
	exit 1
}
rm -rf "$ENSURE_TMP"
# Single credential source: resolve_api_credentials must use the
# root-only file and NEVER a stale value from UCI. The stubbed uci_get returns
# a plaintext password on every call, so any fallback would show up here.
CRED_SRC_TMP="$(mktemp -d)"
cat > "$CRED_SRC_TMP/harness.sh" <<'EOF'
#!/bin/sh
. "$AUTH_LIB"
. "$COMMON_LIB"
uci_get() { printf 'stale-uci-password\n'; }
resolve_api_credentials
printf 'user=%s\npass=%s\n' "$OXIDNS_API_USER" "$OXIDNS_API_PASS"
EOF
chmod 755 "$CRED_SRC_TMP/harness.sh"
CRED_SRC_FILE="$CRED_SRC_TMP/api-auth.env"
printf "OXIDNS_API_USER='op_fileuser'\nOXIDNS_API_PASS='filepassword123'\n" > "$CRED_SRC_FILE"
chmod 600 "$CRED_SRC_FILE"
CRED_RESOLVED="$(AUTH_LIB="$PWD/root/usr/libexec/oxidns-auth" \
	COMMON_LIB="$PWD/root/usr/libexec/rpcd/oxidns-lib/00-common.sh" \
	OXIDNS_AUTH_FILE="$CRED_SRC_FILE" sh "$CRED_SRC_TMP/harness.sh")"
printf '%s\n' "$CRED_RESOLVED" | grep -q '^user=op_fileuser$' || {
	echo "resolve_api_credentials ignored the credential file: $CRED_RESOLVED" >&2
	rm -rf "$CRED_SRC_TMP"; exit 1
}
printf '%s\n' "$CRED_RESOLVED" | grep -q '^pass=filepassword123$' || {
	echo "resolve_api_credentials ignored the credential password: $CRED_RESOLVED" >&2
	rm -rf "$CRED_SRC_TMP"; exit 1
}
rm -f "$CRED_SRC_FILE"
CRED_RESOLVED="$(AUTH_LIB="$PWD/root/usr/libexec/oxidns-auth" \
	COMMON_LIB="$PWD/root/usr/libexec/rpcd/oxidns-lib/00-common.sh" \
	OXIDNS_AUTH_FILE="$CRED_SRC_FILE" sh "$CRED_SRC_TMP/harness.sh")"
printf '%s\n' "$CRED_RESOLVED" | grep -q '^pass=$' || {
	echo "resolve_api_credentials fell back to the stale UCI password: $CRED_RESOLVED" >&2
	rm -rf "$CRED_SRC_TMP"; exit 1
}
rm -rf "$CRED_SRC_TMP"
# The boot helper's random generator must use the same busybox-only fallback
# as the UI generator: stock 25.12 has no openssl/base64/od applet.
AUTH_SECRET_FN="$(awk '/^auth_random_secret\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/usr/libexec/oxidns-auth)"
BOOT_SECRET_TMP="$(mktemp -d)"
mkdir -p "$BOOT_SECRET_TMP/bin"
printf '%s\n' '#!/bin/sh' \
	'printf "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ"' \
	> "$BOOT_SECRET_TMP/bin/dd"
chmod 755 "$BOOT_SECRET_TMP/bin/dd"
for BOOT_TOOL in tr cut; do
	BOOT_ABS="$(command -v "$BOOT_TOOL" 2>/dev/null || true)"
	[ -n "$BOOT_ABS" ] && ln -s "$BOOT_ABS" "$BOOT_SECRET_TMP/bin/$BOOT_TOOL"
done
BOOT_SECRET_OUT="$(PATH="$BOOT_SECRET_TMP/bin" /bin/sh -c "$AUTH_SECRET_FN
auth_random_secret")" || BOOT_SECRET_OUT=''
[ "${#BOOT_SECRET_OUT}" -eq 32 ] || {
	echo "auth_random_secret returned '${BOOT_SECRET_OUT}' (len ${#BOOT_SECRET_OUT}) with only dd/tr/cut" >&2
	rm -rf "$BOOT_SECRET_TMP"
	exit 1
}
rm -rf "$BOOT_SECRET_TMP"
unset AUTH_LIB OXIDNS_AUTH_FILE
# [credential file mode] Stock OpenWrt busybox has no stat applet at all, so a
# stat-only mode check returns empty -> file_safe:false -> generate/reveal fail.
# The package depends on coreutils-stat so a real stat is present on a normal
# build; auth_file_mode ALSO keeps an `ls -ld` fallback for stripped images and
# must still fail closed on loose modes.
grep -q '+coreutils-stat' Makefile || {
	echo "LUCI_DEPENDS must include +coreutils-stat for the credential mode check" >&2
	exit 1
}
# The shipped config reads /usr/share/v2ray/{geoip,geosite}.dat through
# file-backed providers; a missing file aborts the whole resolver. A standalone
# install must therefore pull both data packages, not just the firmware kit.
for dep in v2ray-geoip v2ray-geosite; do
	grep -q "+$dep" Makefile || {
		echo "LUCI_DEPENDS must include +$dep for the shipped geo providers" >&2
		exit 1
	}
done
AUTH_MODE_FN="$(awk '/^auth_file_mode\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/usr/libexec/oxidns-auth)"
MODE_TMP="$(mktemp -d)"
mkdir -p "$MODE_TMP/bin"
# A stat that exists but fails forces the ls -ld fallback (same branch as a
# missing stat applet), while letting ls/grep come from the normal PATH.
printf '%s\n' '#!/bin/sh' 'exit 1' > "$MODE_TMP/bin/stat"
chmod 755 "$MODE_TMP/bin/stat"
printf 'credential\n' > "$MODE_TMP/auth.env"
chmod 600 "$MODE_TMP/auth.env"
MODE_OUT="$(PATH="$MODE_TMP/bin:$PATH" /bin/sh -c "$AUTH_MODE_FN
auth_file_mode \"$MODE_TMP/auth.env\"")" || MODE_OUT=''
[ "$MODE_OUT" = '600' ] || {
	echo "auth_file_mode returned '$MODE_OUT' (expected 600) with no stat applet" >&2
	rm -rf "$MODE_TMP"
	exit 1
}
chmod 644 "$MODE_TMP/auth.env"
MODE_OUT="$(PATH="$MODE_TMP/bin:$PATH" /bin/sh -c "$AUTH_MODE_FN
auth_file_mode \"$MODE_TMP/auth.env\"")" || MODE_OUT=''
[ -z "$MODE_OUT" ] || {
	echo "auth_file_mode accepted a world-readable file without stat" >&2
	rm -rf "$MODE_TMP"
	exit 1
}
rm -rf "$MODE_TMP"
# BSD/macOS ls appends '@' for xattrs and SELinux-enabled GNU ls appends '.';
# both are harmless. An ACL '+' must still fail closed. Feed the fallback a
# fake ls so this is testable on any host, including macOS.
MARK_TMP="$(mktemp -d)"
mkdir -p "$MARK_TMP/bin"
printf '%s\n' '#!/bin/sh' 'exit 1' > "$MARK_TMP/bin/stat"
cat > "$MARK_TMP/bin/ls" <<'EOF'
#!/bin/sh
printf '%s 1 root root 0 Jan 1 00:00 credential\n' "$FAKE_LS_MODE"
EOF
chmod 755 "$MARK_TMP/bin/stat" "$MARK_TMP/bin/ls"
printf 'credential\n' > "$MARK_TMP/auth.env"
for MARK_MODE in '-rw-------@' '-rw-------.' '-r--------@' '-rw-------+'; do
	MODE_OUT="$(PATH="$MARK_TMP/bin:$PATH" FAKE_LS_MODE="$MARK_MODE" /bin/sh -c "$AUTH_MODE_FN
auth_file_mode \"$MARK_TMP/auth.env\"")" || MODE_OUT=''
	case "$MARK_MODE" in
		-r--------@) MARK_WANT='400' ;;
		-rw-------+) MARK_WANT='' ;;
		*) MARK_WANT='600' ;;
	esac
	[ "$MODE_OUT" = "$MARK_WANT" ] || {
		echo "auth_file_mode returned '$MODE_OUT' for '$MARK_MODE' (expected '$MARK_WANT')" >&2
		rm -rf "$MARK_TMP"
		exit 1
	}
done
rm -rf "$MARK_TMP"
# [var symlink] OpenWrt mounts /var -> /tmp, so readlink -f rewrites the
# canonical /var/lib/oxidns into /tmp/lib/oxidns. resolved_path must fold that
# back or settings/config saves fail with invalid_working_dir / invalid_config_path.
RESOLVED_FN="$(awk '/^resolved_path\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC")"
PARENT_FN="$(awk '/^path_has_parent_ref\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC")"
printf '%s\n' "$RESOLVED_FN" | grep -qF '/tmp/lib/oxidns' || {
	echo "resolved_path lost the /var -> /tmp symlink fold" >&2
	exit 1
}
FOLD_TMP="$(mktemp -d)"
mkdir -p "$FOLD_TMP/bin"
# A readlink stub that reports the physical /tmp path; real grep etc. stay on
# the normal PATH. resolved_path must fold /tmp/lib/oxidns back to /var.
printf '%s\n' '#!/bin/sh' '[ "$1" = "-f" ] || exit 1' \
	'case "$2" in' \
	'  /var/lib/oxidns) printf "/tmp/lib/oxidns\\n" ;;' \
	'  /var/lib/oxidns/*) printf "/tmp/lib/oxidns/%s\\n" "${2#/var/lib/oxidns/}" ;;' \
	'  *) printf "%s\\n" "$2" ;;' \
	'esac' > "$FOLD_TMP/bin/readlink"
chmod 755 "$FOLD_TMP/bin/readlink"
FOLD_OUT="$(PATH="$FOLD_TMP/bin:$PATH" /bin/sh -c "$PARENT_FN
$RESOLVED_FN
resolved_path /var/lib/oxidns/config.yaml")" || FOLD_OUT=''
[ "$FOLD_OUT" = '/var/lib/oxidns/config.yaml' ] || {
	echo "resolved_path returned '$FOLD_OUT' for /var/lib/oxidns/config.yaml" >&2
	rm -rf "$FOLD_TMP"
	exit 1
}
rm -rf "$FOLD_TMP"
# [prewarm] Keep the LuCI panel, ACL endpoint, helper script and default list
# wired together. The panel is now the fourth tab of the Configuration view.
grep -q 'parts.prewarm' htdocs/luci-static/resources/view/oxidns/config.js
test -s htdocs/luci-static/resources/view/oxidns/parts/prewarm.js
grep -q '"prewarm_read"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q '"prewarm_save"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q '"prewarm_run"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q 'config prewarm' root/etc/config/oxidns
# Section IDs must be unique. `config prewarm 'main'` collides with the
# `settings 'main'` section, so `uci get oxidns.prewarm.*` returns empty.
grep -q "^config prewarm 'prewarm'" root/etc/config/oxidns
if grep -q "^config prewarm 'main'" root/etc/config/oxidns; then
	echo "prewarm section ID must not be 'main' (collides with settings main)" >&2
	exit 1
fi
# Service start is the single path allowed to enforce the prewarm UCI section
# ID in /etc/config/oxidns; rpcd read paths stay read-only.
grep -q 'ensure_prewarm_section_id' root/etc/init.d/oxidns
if ! awk '/^start_service\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	root/etc/init.d/oxidns | grep -q 'ensure_prewarm_section_id'; then
	echo "start_service() must call ensure_prewarm_section_id" >&2
	exit 1
fi
# The core's built-in updater unpacks into $WORKING_DIR/webui while the API
# serves /usr/share/oxidns/webui; start_service links the two so in-app
# upgrades are served immediately.
grep -q 'prepare_webui_upgrade_path' root/etc/init.d/oxidns
if ! awk '/^start_service\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	root/etc/init.d/oxidns | grep -q 'prepare_webui_upgrade_path'; then
	echo "start_service() must call prepare_webui_upgrade_path" >&2
	exit 1
fi
grep -q 'UPGRADE_WEBUI_PATH' "$RPCD_SRC"
# rpcd's prewarm reader must use the dedicated 'prewarm' section ID.
if ! awk '/^load_prewarm_settings\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -q 'oxidns\.prewarm\.'; then
	echo "load_prewarm_settings() must read the oxidns.prewarm.* section" >&2
	exit 1
fi
test -s root/usr/share/oxidns/prewarm.default.txt
# The shipped general-purpose config must stay installable and generic.
# A device's real config (LAN addresses, privacy/ad domain lists, blacklist)
# must never be committed: config.full.yaml is the only tracked YAML.
test -s root/usr/share/oxidns/config.full.yaml
if find . -path ./.git -prune -o -name '*v12*.yaml' -print | grep -q .; then
	echo "a device-specific v12 config must not be committed" >&2
	exit 1
fi
grep -q 'response_selection: consensus' root/usr/share/oxidns/config.full.yaml
grep -q 'type: learn_domain' root/usr/share/oxidns/config.full.yaml
grep -q 'type: has_wanted_ans' root/usr/share/oxidns/config.full.yaml
grep -q '\$match_learned_cn' root/usr/share/oxidns/config.full.yaml || {
	echo "the generic config must route learned domains to the CN upstream" >&2
	exit 1
}
# Three-tier cache + warm pool: four isolated instances at 8192 entries each,
# classification before lookup, and one cache instance per request.
for t in cache_cn cache_abroad cache_other cache_warm seq_cache_cn seq_cache_abroad seq_cache_other seq_cache_warm; do
	grep -q "tag: $t" root/usr/share/oxidns/config.full.yaml || {
		echo "config.full.yaml missing cache tier tag: $t" >&2; exit 1; }
done
python3 - <<'PY' || { echo "cache tiers must be 4 x 8192 (32768 total)" >&2; exit 1; }
import re
s=open('root/usr/share/oxidns/config.full.yaml',encoding='utf-8').read()
sizes={}
for m in re.finditer(r'-\s+tag:\s+(cache_\w+)\s*\n\s+type:\s+cache\s*\n\s+args:\s*\n\s+size:\s+(\d+)', s):
    sizes[m.group(1)]=int(m.group(2))
assert sizes.get('cache_cn')==8192 and sizes.get('cache_abroad')==8192 and sizes.get('cache_warm')==8192 and sizes.get('cache_other')==8192, sizes
assert sum(sizes.values())==32768, sizes
PY
grep -q 'tag: seq_cache_cn' root/usr/share/oxidns/config.full.yaml || {
	echo "classification-before-cache sequence missing" >&2; exit 1; }
# ---- Warm pool (4th cache instance) ----------------------------------------
# The template carries the prewarm_pool
# dynamic set, the routing branch and the isolated instance; the keeper
# publishes membership each cycle through the plugin rules API.
grep -q 'tag: prewarm_pool' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml missing prewarm_pool provider" >&2; exit 1; }
grep -q 'path: "/var/lib/oxidns/warm-keeper/promoted.txt"' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml prewarm_pool.path must match the warm keeper's promoted.txt" >&2; exit 1; }
grep -q '\$match_prewarm_promoted' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml must route prewarm_pool members to seq_cache_warm" >&2; exit 1; }
grep -q 'lazy_cache_ttl: 86700' root/usr/share/oxidns/config.full.yaml || {
	echo "cache_warm must keep the ~24h lazy bound" >&2; exit 1; }
WKF=root/usr/libexec/oxidns-warm-keeper
for pat in \
	'WK_CACHE_TAGS:-cache_cn cache_abroad cache_other cache_warm' \
	'REBUILD_TAG=' \
	'detect_lazy_ttls()' \
	'entry_lazy = (ctag != "" && (ctag in lmap) && lmap[ctag] > 0) ? lmap[ctag] : flazy' \
	'api_flush()' \
	'rebuild_warm_pool()' \
	'--rebuild)' \
	'publish_pool()' \
	'WK_DIG_LOG'; do
	grep -qF -- "$pat" "$WKF" || { echo "warm pool: keeper missing: $pat" >&2; exit 1; }
done
METJ=htdocs/luci-static/resources/view/oxidns/metrics.js
for pat in \
	"if (role === 'warm') return _('Abroad / prewarm')" \
	"tiers[i].role === 'warm'" \
	"abLookup ? abCachePct * num(t.lookup) / abLookup : 0"; do
	grep -qF -- "$pat" "$METJ" || { echo "warm pool: statistics view missing: $pat" >&2; exit 1; }
done
# Per-tag lazy must distinguish cache_warm (86700) from the other instances.
python3 - <<'PY' || { echo "warm pool: per-tag lazy parser broken" >&2; exit 1; }
import subprocess, tempfile, os
src = open('root/usr/libexec/oxidns-warm-keeper', encoding='utf-8').read()
d = tempfile.mkdtemp()
cfg = os.path.join(d, 'c.yaml')
open(cfg, 'w').write("api:\n  http:\n    listen: '127.0.0.1:9199'\nplugins:\n"
  "  - tag: cache_cn\n    type: cache\n    args:\n      lazy_cache_ttl: 900\n"
  "  - tag: cache_warm\n    type: cache\n    args:\n      lazy_cache_ttl: 86700\n")
lines = src.splitlines()
cut = next(i for i,l in enumerate(lines) if l.startswith('case "${1:-}" in'))
fn = os.path.join(d, 'fn.sh')
open(fn, 'w').write('\n'.join(lines[:cut]) + '\n')
env = dict(os.environ, OXIDNS_CONFIG=cfg, WK_STATE_DIR=os.path.join(d,'state'))
r = subprocess.run(['sh','-c','. "$1"; detect_lazy_ttls','sh',fn],
                   capture_output=True, text=True, env=env, timeout=15)
out = r.stdout
assert 'cache_cn\t900' in out, out
assert 'cache_warm\t86700' in out, out
PY
# ---- Daily rebuild cron registration (single shared implementation) ---------
# --rebuild must have ONE scheduler helper shared by init.d and rpcd, with a
# single marker constant and a shared directory lock on /etc/crontabs/root.
INITD=root/etc/init.d/oxidns
COMMON=root/usr/libexec/rpcd/oxidns-lib/00-common.sh
for pat in \
	'OXIDNS_REBUILD_CRON_MARKER=' \
	'sync_warm_rebuild_cron()' \
	'acquire_dir_lock "$swrc_lock"' \
	'release_dir_lock "$swrc_lock"' \
	'0 4 * * * TZ=Asia/Shanghai %s --rebuild'; do
	grep -qF -- "$pat" "$COMMON" || { echo "rebuild cron: common helper missing: $pat" >&2; exit 1; }
done
grep -q "option rebuild_cron '1'" root/etc/config/oxidns || {
	echo "rebuild cron: UCI default switch missing" >&2; exit 1; }
# init.d loads the shared helper once and calls it on start and stop.
grep -q '00-common.sh' "$INITD" || { echo "rebuild cron: init.d must source common helper" >&2; exit 1; }
grep -q 'stop_service()' "$INITD" || { echo "rebuild cron: stop_service hook missing" >&2; exit 1; }
grep -q 'sync_warm_rebuild_cron 0' "$INITD" || { echo "rebuild cron: stop sync missing" >&2; exit 1; }
grep -q 'sync_warm_rebuild_cron "$cron_enabled"' "$INITD" || \
	{ echo "rebuild cron: start sync call missing" >&2; exit 1; }
# prewarm_save must refresh the tagged line through the same helper, and
# --rebuild must double-check the UCI switches before flushing cache_warm.
grep -q 'sync_warm_rebuild_cron "$PREWARM_CRON_ENABLED"' root/usr/libexec/rpcd/oxidns-lib/30-prewarm.sh || \
	{ echo "rebuild cron: prewarm_save sync missing" >&2; exit 1; }
if grep -q 'PREWARM_REBUILD_CRON_MARKER\|sync_prewarm_rebuild_cron\|sync_rebuild_cron\|remove_rebuild_cron' \
	"$INITD" root/usr/libexec/rpcd/oxidns-lib/30-prewarm.sh; then
	echo "rebuild cron: duplicate crontab implementation must be removed" >&2
	exit 1
fi
grep -q 'rebuild_switch_allowed' root/usr/libexec/oxidns-warm-keeper || \
	{ echo "rebuild cron: --rebuild UCI gate missing" >&2; exit 1; }
# ---- Single-flight lock across all prewarm paths  ----------
LOCKLIB=root/usr/libexec/oxidns-prewarm-lock
for pat in 'prewarm_lock_acquire()' 'prewarm_lock_release()' 'prewarm_lock_steal()' \
	'prewarm_lock_take()' 'PREWARM_LOCK_DIR'; do
	grep -q -- "$pat" "$LOCKLIB" || { echo "prewarm lock lib missing: $pat" >&2; exit 1; }
done
# Steal and release commit with one atomic directory rename; deleting the pid
# before the commit point would let contending reclaimers double-hold the lock.
if grep -qF 'rm -f "$PREWARM_LOCK_DIR/pid"' "$LOCKLIB"; then
	echo "prewarm lock steal/release must not delete pid before the atomic commit" >&2
	exit 1
fi
awk '/^prewarm_lock_steal\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$LOCKLIB" | grep -q 'prewarm_lock_take' || \
	{ echo "prewarm_lock_steal must use the atomic take helper" >&2; exit 1; }
awk '/^prewarm_lock_release\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$LOCKLIB" | grep -q 'prewarm_lock_take' || \
	{ echo "prewarm_lock_release must use the atomic take helper" >&2; exit 1; }

# The pid payload must be prepared in a claim file before mkdir and published
# with one atomic link/O_EXCL copy, closing the mkdir -> pid preemption window.
awk '/^prewarm_lock_acquire\(\)/{f=1} f{print} f&&/^}/{exit}' "$LOCKLIB" | \
	awk 'index($0,"claim=") && !seen_claim { seen_claim=1 } index($0,"mkdir \"$PREWARM_LOCK_DIR\"") { seen_mkdir=1 } END { exit !(seen_claim && seen_mkdir) }' || \
	{ echo "prewarm lock must prepare the claim before mkdir" >&2; exit 1; }
awk '/^prewarm_lock_acquire\(\)/{f=1} f{print} f&&/^}/{exit}' "$LOCKLIB" | \
	grep -q 'ln "\$claim" "\$PREWARM_LOCK_DIR/pid"' || \
	{ echo "prewarm lock must publish pid atomically from the claim" >&2; exit 1; }
grep -q 'PREWARM_LOCK_LIB' root/usr/libexec/oxidns-prewarm || { echo "phase-1 must source the lock lib" >&2; exit 1; }
grep -q 'prewarm_lock_acquire "warm-keeper-cycle"' root/usr/libexec/oxidns-warm-keeper || { echo "keeper cycle must hold the lock" >&2; exit 1; }
grep -q 'prewarm_lock_acquire "warm-keeper-rebuild"' root/usr/libexec/oxidns-warm-keeper || { echo "rebuild must hold the lock" >&2; exit 1; }
grep -q 'prewarm_lock_busy' root/usr/libexec/oxidns-prewarm || { echo "--once must report busy" >&2; exit 1; }
grep -q 'prewarm_busy' "$RPCD_SRC" || { echo "rpcd must map busy to an error" >&2; exit 1; }
grep -q 'prewarm_busy:' htdocs/luci-static/resources/view/oxidns/parts/prewarm.js || \
	{ echo "prewarm UI must map prewarm_busy to a readable message" >&2; exit 1; }
grep -q 'callLongRpc(PREWARM_PRUNE_RPC' htdocs/luci-static/resources/view/oxidns/parts/prewarm.js || \
	{ echo "check & prune must use the long-timeout RPC" >&2; exit 1; }
grep -q 'SS_RESPONSE=' "$RPCD_LIB_DIR/40-observability.sh" || \
	{ echo "stats_summary must return its own window document, not re-read the rolling cache" >&2; exit 1; }
# Offline functional test: acquire -> second acquire busy -> release -> re-acquire.
LOCKT="$(mktemp -d 2>/dev/null)"
LOCKT="${LOCKT:-/tmp/oxidns-lock-test.$$}"
if LOCK_DIR_TEST="$LOCKT/lock" sh -c '
	. root/usr/libexec/oxidns-prewarm-lock
	PREWARM_LOCK_DIR="$LOCK_DIR_TEST"
	prewarm_lock_acquire "a" || exit 1
	[ "$(prewarm_lock_read_field 1)" = "$$" ] || exit 1
	[ -z "$(ls -A "${PREWARM_LOCK_DIR%/*}" | grep '\.claim\.' || true)" ] || exit 1
	prewarm_lock_acquire "b" && exit 1
	prewarm_lock_release
	prewarm_lock_acquire "c" || exit 1
	prewarm_lock_release
' 2>/dev/null; then
	: # pass
else
	echo "prewarm lock: acquire/busy/release cycle broken" >&2; exit 1
fi
# A recycled live PID must not block warming forever once the lock epoch is
# far older than PREWARM_LOCK_STALE_AGE.
if LOCK_DIR_TEST="$LOCKT/stale" sh -c '
	. root/usr/libexec/oxidns-prewarm-lock
	PREWARM_LOCK_DIR="$LOCK_DIR_TEST"
	(sleep 30) & live=$!
	mkdir -p "$PREWARM_LOCK_DIR"
	printf "%s\nwarm-keeper-cycle\n%s\n" "$live" "$(date +%s)" > "$PREWARM_LOCK_DIR/pid"
	PREWARM_LOCK_STALE_AGE=3600 prewarm_lock_acquire "rescuer" && exit 1
	PREWARM_LOCK_STALE_AGE=0 prewarm_lock_acquire "rescuer" || exit 1
	[ "$(prewarm_lock_read_field 1)" = "$$" ] || exit 1
	prewarm_lock_release
	kill "$live" 2>/dev/null || true
	wait "$live" 2>/dev/null || true
' 2>/dev/null; then
	: # pass
else
	echo "prewarm lock: stale live pid reclamation broken" >&2; exit 1
fi
# Dead-pid reclamation: a valid pid that fails kill -0 is stolen immediately.
if LOCK_DIR_TEST="$LOCKT/dead" sh -c '
	. root/usr/libexec/oxidns-prewarm-lock
	PREWARM_LOCK_DIR="$LOCK_DIR_TEST"
	(sleep 30) & dp=$!
	kill "$dp" 2>/dev/null || true
	wait "$dp" 2>/dev/null || true
	mkdir -p "$PREWARM_LOCK_DIR"
	printf "%s\ndead\n%s\n" "$dp" "$(date +%s)" > "$PREWARM_LOCK_DIR/pid"
	if prewarm_lock_pid_is_alive "$dp"; then exit 1; fi
	prewarm_lock_acquire "rescuer" || exit 1
	[ "$(prewarm_lock_read_field 1)" = "$$" ] || exit 1
	prewarm_lock_release
' 2>/dev/null; then
	: # pass
else
	echo "prewarm lock: dead pid must be reclaimed immediately" >&2; exit 1
fi
# Live pid still blocks; missing/invalid pid uses only a short grace window;
# a bare mkdir/pid race is reclaimed rather than blocking warming.
if LOCK_DIR_TEST="$LOCKT/race" sh -c '
	. root/usr/libexec/oxidns-prewarm-lock
	PREWARM_LOCK_DIR="$LOCK_DIR_TEST"
	mkdir -p "$PREWARM_LOCK_DIR"
	printf "%s\nlive\n%s\n" "$$" "$(date +%s)" > "$PREWARM_LOCK_DIR/pid"
	prewarm_lock_acquire "other" && exit 1
	# Missing pid + fresh epoch: short grace protects a concurrent writer.
	printf "\nempty\n%s\n" "$(date +%s)" > "$PREWARM_LOCK_DIR/pid"
	prewarm_lock_acquire "other" && exit 1
	# Missing pid + stale epoch: reclaim.
	printf "\nempty\n%s\n" "$(( $(date +%s) - 120 ))" > "$PREWARM_LOCK_DIR/pid"
	prewarm_lock_acquire "rescuer" || exit 1
	prewarm_lock_release
	# No pid file at all (crash between mkdir and pid write): reclaim.
	mkdir -p "$PREWARM_LOCK_DIR"
	prewarm_lock_acquire "rescuer" || exit 1
	prewarm_lock_release
' 2>/dev/null; then
	: # pass
else
	echo "prewarm lock: live/missing-pid grace or mkdir race broken" >&2; exit 1
fi
rm -rf "$LOCKT"
# ---- Shared YAML derivation library  -------------------------
CFGLIB=root/usr/libexec/oxidns-config-lib
for pat in 'config_detect_listener_port()' 'config_detect_listener_server()' \
	'config_detect_lazy_cache_ttl()' 'config_detect_lazy_ttls()'; do
	grep -q -- "$pat" "$CFGLIB" || { echo "config lib missing: $pat" >&2; exit 1; }
done
for f in root/usr/libexec/oxidns-prewarm root/usr/libexec/oxidns-warm-keeper \
	"$RPCD_SRC"; do
	grep -q 'OXIDNS_CONFIG_LIB' "$f" || { echo "config lib not sourced: $f" >&2; exit 1; }
done
# Dedup guard: the private awk YAML state machines must not come back. The
# scalar() helper may exist ONLY in the shared library from now on.
priv="$(grep -l 'function scalar(line, key' root/usr/libexec/oxidns-prewarm \
	root/usr/libexec/oxidns-warm-keeper "$RPCD_SRC" 2>/dev/null || true)"
[ -z "$priv" ] || { echo "private YAML parser copies remain: $priv" >&2; exit 1; }
if grep -qE 'missav|jable|my-home|corp\.example|修订记录|2026-1[12]-|v12 ·|相对 .* 版' root/usr/share/oxidns/config.full.yaml; then
	echo "config.full.yaml must not contain personal or revision-history content" >&2
	exit 1
fi
# The self-maintained geo source is the one vendor-specific URL the generic
# template is allowed to carry; anything else NetForgeCN-specific stays out.
if grep 'NetForgeCN' root/usr/share/oxidns/config.full.yaml |
	grep -vq 'NetForgeCN/v2ray-rules-dat'; then
	echo "config.full.yaml may only name NetForgeCN as the geo data source" >&2
	exit 1
fi
test -x root/usr/libexec/oxidns-prewarm
sh -n root/usr/libexec/oxidns-prewarm
# BusyBox xargs has no -P; the prewarmer uses shell background jobs so warm
# passes cannot silently skip every domain.
if grep -q 'xargs .*-P' root/usr/libexec/oxidns-prewarm; then
	echo "prewarmer must not use xargs -P (unavailable in BusyBox)" >&2
	exit 1
fi
grep -q 'wait' root/usr/libexec/oxidns-prewarm
# Prewarming issues queries with `dig` only. BusyBox nslookup's custom-port
# flag differs across builds (-port/-p/unsupported) and once sent queries to
# port 53, so it must not come back. bind-dig must be a hard package dependency
# for a standalone install to have the required binary.
grep -q 'dig +time=' root/usr/libexec/oxidns-prewarm
# HTTPS (TYPE65) must be warmed alongside A/AAAA: modern browsers query it
# directly and may skip address records, so omitting it leaves the hot record cold.
if ! grep -q 'print "HTTPS " \$0' root/usr/libexec/oxidns-prewarm; then
	echo "prewarmer must issue HTTPS (TYPE65) queries alongside A/AAAA" >&2
	exit 1
fi
if grep -q 'nslookup' root/usr/libexec/oxidns-prewarm; then
	echo "prewarmer must use dig (bind-dig), not nslookup" >&2
	exit 1
fi
grep -q '+bind-dig' Makefile
if grep -q 'nslookup' "$RPCD_SRC"; then
	echo "rpcd prewarm_run must not accept nslookup as a query tool" >&2
	exit 1
fi
grep -q 'require_commands mktemp awk sort wc find logger dig' "$RPCD_SRC"
# [prewarm auto-target guards] protocol/server/port must follow config.yaml by
# default, protocol=auto retries over TCP only after a fully failed UDP batch,
# and the log says "answered" (a dig reply is not necessarily a cache refill).
grep -q 'PROTOCOL=auto' root/usr/libexec/oxidns-prewarm
grep -q 'ACTIVE_PROTOCOL=tcp' root/usr/libexec/oxidns-prewarm
grep -q 'detect_listener_server' root/usr/libexec/oxidns-prewarm
grep -q 'detect_listener_server' "$RPCD_SRC"
grep -q 'detect_lazy_cache_ttl' "$RPCD_SRC"
grep -q 'answered \$OK_COUNT/\$JOB_COUNT' root/usr/libexec/oxidns-prewarm
if grep -q 'refreshed \$OK_COUNT' root/usr/libexec/oxidns-prewarm; then
	echo "prewarm must not claim 'refreshed' — a dig reply may be a cache hit" >&2
	exit 1
fi
# The default period must stay below the bundled cache lazy_cache_ttl (900s),
# otherwise entries expire before the next pass and leave a cold gap.
# 300 = 900/3: tolerates 2 failed passes, stale age bounded to 15 minutes.
grep -q "option interval '300'" root/etc/config/oxidns
grep -q 'INTERVAL=300' root/usr/libexec/oxidns-prewarm
grep -q 'PREWARM_INTERVAL=300' "$RPCD_SRC"
# An empty/0 protocol/server/port means "follow config": the backend deletes
# the option so later config.yaml changes are picked up automatically.
grep -q 'uci -q delete oxidns.prewarm.port' "$RPCD_SRC"
grep -q 'CLEAR_PORT=1' "$RPCD_SRC"
# --- Warm Keeper (phase 2) structural guards ---
WK=root/usr/libexec/oxidns-warm-keeper
test -x "$WK" || { echo "warm keeper script missing/not executable" >&2; exit 1; }
sh -n "$WK" || { echo "warm keeper syntax error" >&2; exit 1; }
grep -q 'WARM_KEEPER_BIN' root/etc/init.d/oxidns
grep -q 'oxidns-warm-keeper' scripts/build-luci-package.sh
# Phase 2 has an independent UCI switch: init.d must gate the keeper instance
# on WARM_KEEPER_ENABLED (not PREWARM_ENABLED), and rpcd must read/write it.
grep -q 'WARM_KEEPER_ENABLED' root/etc/init.d/oxidns
grep -q 'config_get WARM_KEEPER_ENABLED prewarm warm_keeper' root/etc/init.d/oxidns
grep -qF 'if [ -x "$PREWARM_BIN" ]; then' root/etc/init.d/oxidns || \
	{ echo "phase 1 must stay registered with procd; enable is self-gated" >&2; exit 1; }
grep -qF 'if [ -x "$WARM_KEEPER_BIN" ]; then' root/etc/init.d/oxidns || \
	{ echo "phase 2 must stay registered with procd; switch is self-gated" >&2; exit 1; }
grep -qF 'load_keeper_settings' "$WK" || \
	{ echo "warm keeper must read its UCI switch every loop" >&2; exit 1; }
grep -q 'uci -q set "oxidns.prewarm.warm_keeper=' "$RPCD_SRC"
grep -q '"warm_keeper":"boolean"' "$RPCD_SRC"
grep -q 'option warm_keeper' root/etc/config/oxidns
grep -q 'oxidns-prewarm-warm-keeper' htdocs/luci-static/resources/view/oxidns/parts/prewarm.js
# Read-only status interface: rpcd method + ACL + frontend consumer.
grep -q 'emit_warm_keeper_status()' "$RPCD_SRC"
grep -q '"warm_keeper_status":{}' "$RPCD_SRC"
grep -q '"warm_keeper_status"' root/usr/share/rpcd/acl.d/luci-app-oxidns.json
grep -q 'callWarmKeeperStatus' htdocs/luci-static/resources/view/oxidns/parts/prewarm.js
# Save and Run now must refresh the panel in place (no full page reload) so
# scroll position and the Console shell survive; the success notice is passed
# into the freshly rendered panel via flash_notice.
PW_JS='htdocs/luci-static/resources/view/oxidns/parts/prewarm.js'
grep -q 'function reloadView(message)' "$PW_JS" || \
	{ echo "prewarm: reloadView helper missing" >&2; exit 1; }
[ "$(grep -c 'reloadView(' "$PW_JS")" -ge 3 ] || \
	{ echo "prewarm: save and Run now must both trigger reloadView" >&2; exit 1; }
grep -qF 'viewHandle.load()' "$PW_JS" || \
	{ echo "prewarm: reloadView must re-read the backend in place" >&2; exit 1; }
grep -qF 'window.location.reload()' "$PW_JS" && \
	{ echo "prewarm: full page reload must be gone" >&2; exit 1; }
grep -qF "'flash_notice': message" "$PW_JS" || \
	{ echo "prewarm: success notice must reach the fresh render" >&2; exit 1; }
grep -q 'settings.flash_notice' "$PW_JS" || \
	{ echo "prewarm: render() must display the flash notice" >&2; exit 1; }
# pool domains must be excluded from heat; domestic verdict tags present.
grep -q 'd in skip' "$WK"
grep -q 'log_cn_geo_req' "$WK"
# Foreign-only policy: blocked tags must be recognised and outrank an abroad
# tag, and discovery must filter its candidate pool (not just build_active).
grep -q 'log_blocked' "$WK" || \
	{ echo "warm keeper: ads/blocked verdict tag missing" >&2; exit 1; }
grep -qF 'detail_verdict "$cr_detail"' "$WK" || \
	{ echo "warm keeper: discover must classify candidates by recorder verdict" >&2; exit 1; }
grep -qF 'classify_recent "$hname"' "$WK" || \
	{ echo "warm keeper: discovery candidate pool must be foreign-filtered" >&2; exit 1; }
# Warm-keeper invariants: every query is stamped, distinct-day promotion
# persists across gaps, classification is fail-closed, and promoted domains are
# not re-classified every cycle so cold expiry remains effective.
grep -q 'keeper_dig()' "$WK" || { echo "warm keeper: keeper_dig missing" >&2; exit 1; }
grep -q 'stamp_self_query()' "$WK" || { echo "warm keeper: self-query stamp missing" >&2; exit 1; }
grep -q 'HEAT_DAYS_FILE' "$WK" || { echo "warm keeper: distinct-day history missing" >&2; exit 1; }
grep -qF 'keeper_dig A "$name" || return 2' "$WK" || { echo "warm keeper: classification must fail closed" >&2; exit 1; }
# Promoted domains must never re-enter classification (verdict was recorded at
# promotion); the single-pass split replaces the old per-candidate grep.
grep -qF '!($0 in p) { print }' "$WK" || \
	{ echo "warm keeper: promoted domains must not be re-classified" >&2; exit 1; }
grep -qF 'partial recorder snapshot; retry next cycle' "$WK" || { echo "warm keeper: expiry day marker must wait for a complete fetch" >&2; exit 1; }
# an empty dynamic pool must still emit a heartbeat so the status panel
# shows a real last-run time instead of "Never" (which looks like a dead keeper).
grep -qF '0 entries scheduled; pool empty or all fresh' "$WK" || \
	{ echo "warm keeper: empty pool must emit a metrics heartbeat" >&2; exit 1; }
# API bind address must be detected from config.yaml rather than hardcoded.
grep -q 'detect_api_addr()' "$WK" || \
	{ echo "warm keeper: detect_api_addr missing" >&2; exit 1; }
grep -qF 'API_ADDR="$(detect_api_addr 2>/dev/null || true)"' "$WK" || \
	{ echo "warm keeper: API address must be detected from config.yaml" >&2; exit 1; }
if grep -qF 'API_ADDR="${WK_API_ADDR:-127.0.0.1:9199}"' "$WK"; then
	echo "warm keeper: hardcoded loopback API address must be removed" >&2; exit 1
fi
# every cycle outcome writes a heartbeat carrying stage/reason, so a
# keeper waiting in discovery is observable.
grep -q 'write_cycle_heartbeat()' "$WK" || \
	{ echo "warm keeper: write_cycle_heartbeat missing" >&2; exit 1; }
for hb_stage in '"health" "gate_down"' '"discover" "${FAIL_REASON:-discover_failed}"' '"build" "${FAIL_REASON:-build_failed}"'; do
	grep -qF "write_cycle_heartbeat $hb_stage" "$WK" || \
		{ echo "warm keeper: heartbeat missing for $hb_stage" >&2; exit 1; }
done
grep -qF 'FAIL_REASON="recorder_partial"' "$WK" || \
	{ echo "warm keeper: partial snapshot reason must be recorded" >&2; exit 1; }
# Offline functional test: A5 exclusion + minute buckets + heat threshold.
# Build a fixture relative to NOW so the 0-5/5-15/15-30 min windows are stable.
WK_T="$(mktemp -d)"
NOW_S="$(date +%s)"
python3 - "$NOW_S" > "$WK_T/fixture.json" 2>/dev/null <<'PY'
import json,sys
now_ms=int(sys.argv[1])*1000; recs=[]
def add(name,age_s):
	recs.append({"id":len(recs)+1,"created_at_ms":now_ms-age_s*1000,"questions_json":[{"name":name+".","qtype":"HTTPS"}]})
for i in range(12): add("github.com",60+i)   # in pool -> excluded
for i in range(10): add("chatgpt.com",60+i)  # pool-external near -> heat 5.0
for i in range(4): add("cloudflare.com",600+i)  # mid -> heat 1.2, below 3
print(json.dumps({"ok":True,"next_cursor":"","records":recs}))
PY
printf 'github.com\ngoogle.com\n' > "$WK_T/pool.txt"
# The foreign-only discovery filter needs a recorder detail verdict. An abroad
# verdict keeps all A5/threshold candidates so the original assertions hold.
printf '%s\n' '{"id":1,"steps":[{"tag":"log_abroad_req"}]}' > "$WK_T/detail-abroad.json"
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_RECORDS="$WK_T/fixture.json" WK_FIXED_POOL="$WK_T/pool.txt" \
	WK_FIXTURE_DETAIL="$WK_T/detail-abroad.json" \
	sh "$WK" --discover >/dev/null 2>&1 || { echo "warm keeper discover failed" >&2; exit 1; }
grep -q '^chatgpt.com	10	0	0' "$WK_T/state/heat.tsv" || \
	{ echo "warm keeper A5/bucket test: expected chatgpt.com near=10" >&2; cat "$WK_T/state/heat.tsv" >&2; exit 1; }
grep -q 'github.com' "$WK_T/state/heat.tsv" && \
	{ echo "warm keeper A5 test: pool domain github.com must be excluded" >&2; exit 1; }
grep -q 'cloudflare.com' "$WK_T/state/heat.tsv" && \
	{ echo "warm keeper heat threshold test: cloudflare.com below 3 must be dropped" >&2; exit 1; }

# --- foreign-only candidate filter (domestic + ads/blocked + unknown) -------
# --verdict prints: warm (explicit abroad), skip (domestic/blocked/internal),
# unknown (fail closed). Text output avoids shell `set -e` on non-zero codes.
wk_verdict() { printf '%s' "$1" | sh "$WK" --verdict 2>/dev/null; }
[ "$(wk_verdict '{"steps":[{"tag":"log_abroad_req"}]}')" = warm ] || \
	{ echo "verdict: explicit abroad must be warmable" >&2; exit 1; }
[ "$(wk_verdict '{"steps":[{"tag":"log_cache_abroad"}]}')" = warm ] || \
	{ echo "verdict: abroad cache hit must be warmable" >&2; exit 1; }
[ "$(wk_verdict '{"steps":[{"tag":"log_cache_abroad_req"}]}')" = warm ] || \
	{ echo "verdict: abroad cache request must be warmable" >&2; exit 1; }
for wv_tag in log_cn_geo_req log_cn_learned_req log_cn_apple_req log_cache_cn \
              log_cache_cn_all log_cache_cn_learned log_outbound2cn \
              log_blocked log_security log_no_wanted log_internal log_local log_cache_internal; do
	[ "$(wk_verdict "{\"steps\":[{\"tag\":\"$wv_tag\"}]}")" = skip ] || \
		{ echo "verdict: $wv_tag must NOT be warmable" >&2; exit 1; }
done
[ "$(wk_verdict '{"steps":[{"tag":"log_blocked"},{"tag":"log_abroad_req"}]}')" = skip ] || \
	{ echo "verdict: a block tag must outrank an abroad tag" >&2; exit 1; }
[ "$(wk_verdict '{"steps":[]}')" = unknown ] || \
	{ echo "verdict: untagged record must be unknown/fail-closed" >&2; exit 1; }
# Fixed-list routing: a CN-classified name in prewarm.txt must NOT be published
# to prewarm_pool (seq_resolve checks cn_all first, so it belongs to cache_cn);
# explicit-abroad and unknown names are kept (unknown falls back to cache_abroad).
printf 'github.com\nnpmjs.com\nappleid.apple.com\n' > "$WK_T/fixed-pool.txt"
printf 'github.com\t1\nnpmjs.com\t2\nappleid.apple.com\t0\n' > "$WK_T/verdicts.tsv"
: > "$WK_T/active.txt"
WK_STATE_DIR="$WK_T/state" WK_FIXED_POOL="$WK_T/fixed-pool.txt" \
	WK_FIXTURE_VERDICTS="$WK_T/verdicts.tsv" WK_POOL_OUT="$WK_T/published.txt" \
	CURL_AUTH_FILE=/dev/null sh "$WK" --publish >/dev/null 2>&1 || \
	{ echo "warm keeper --publish failed" >&2; exit 1; }
printf 'github.com\nnpmjs.com\n' | diff -u - "$WK_T/published.txt" >/dev/null || \
	{ echo "publish_pool: expected foreign+unknown only, got:" >&2; cat "$WK_T/published.txt" >&2; exit 1; }
# Normal cycles call api_cleanup in build_active before publish_pool; both the
# cycle and publish_pool itself must restore the API auth context so promoted
# domains actually reach prewarm_pool (and cache_warm routing).
awk '/^publish_pool\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$WK" | grep -q 'api_setup' || \
	{ echo "publish_pool must restore api_setup when CURL_AUTH_FILE is empty" >&2; exit 1; }
python3 - "$WK" <<'PY' || { echo "run_cycle_locked must call api_setup before publish_pool" >&2; exit 1; }
import re, sys
src = open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'^run_cycle_locked\(\) \{.*?^\}', src, re.M | re.S)
assert m and 'api_setup' in m.group(0).split('publish_pool ||')[0]
PY

# --- rpcd-side prewarm verdict + RPC registration ---------------------------
# Mirrors every CN/local tag seq_resolve emits so the fixed list is pruned to
# foreign-only domains before warming.
sh -c '
set -eu
LIB="$1"
DEFAULT_CONFIG_PATH=/etc/oxidns/config.yaml
DEFAULT_WORKING_DIR=/var/lib/oxidns
DEFAULT_SERVICE_NAME=oxidns
DEFAULT_CORE_REPOSITORY=svenshi/oxidns
DEFAULT_CORE_BUNDLE=full
TMP_ROOT="${TMPDIR:-/tmp}"
CORE_PROGRESS_DIR="$TMP_ROOT/luci-oxidns"
for f in 00-common 10-config 20-core 30-prewarm 40-observability; do
	. "$LIB/$f.sh"
done
pw_verdict() {
	if prewarm_verdict_from_detail "$1"; then printf "0\n"
	else printf "%s\n" "$?"; fi
}
for t in log_abroad_req log_cache_abroad log_cache_abroad_req; do
	[ "$(pw_verdict "{\"steps\":[{\"tag\":\"$t\"}]}")" = 1 ] || exit 1
done
for t in log_cn_geo_req log_cn_learned_req log_cn_apple_req log_cache_cn \
         log_cache_cn_all log_cache_cn_learned log_outbound2cn \
         log_local log_cache_internal log_internal log_blocked log_security log_no_wanted; do
	[ "$(pw_verdict "{\"steps\":[{\"tag\":\"$t\"}]}")" = 0 ] || exit 1
done
[ "$(pw_verdict "{\"steps\":[]}")" = 2 ] || exit 1
' sh "$RPCD_LIB_DIR" || { echo "rpcd prewarm verdict mismatch" >&2; exit 1; }
for m in prewarm_prune prewarm_coverage; do
	grep -q "\"$m\":{}" "$RPCD_MAIN" || { echo "rpcd list missing $m" >&2; exit 1; }
	grep -q "^[[:space:]]*$m)" "$RPCD_MAIN" || { echo "rpcd dispatch missing $m" >&2; exit 1; }
done
# Retired orphan RPCs must not remain in list, dispatch or ACL.
if grep -qE 'prewarm_audit|metrics_snapshot|recorder_record_detail' \
	"$RPCD_MAIN" root/usr/share/rpcd/acl.d/luci-app-oxidns.json; then
	echo "retired orphan RPC still registered" >&2
	exit 1
fi
# A domestic verdict in discover must empty the foreign candidate pool, even
# though the same fixture produced heat in the abroad case above. The verdict
# cache must be cleared first: in production a flipped verdict is respected
# after WK_VERDICT_TTL; this test exercises the flipped-verdict path itself.
printf '%s\n' '{"id":1,"steps":[{"tag":"log_cn_geo_req"}]}' > "$WK_T/detail-cn.json"
rm -f "$WK_T/state/verdict.cache" "$WK_T/state/verdict.pending"
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_RECORDS="$WK_T/fixture.json" WK_FIXED_POOL="$WK_T/pool.txt" \
	WK_FIXTURE_DETAIL="$WK_T/detail-cn.json" \
	sh "$WK" --discover >/dev/null 2>&1 || { echo "warm keeper discover (cn) failed" >&2; exit 1; }
[ ! -s "$WK_T/state/heat.tsv" ] || \
	{ echo "foreign filter: domestic verdict must drop all candidates" >&2; cat "$WK_T/state/heat.tsv" >&2; exit 1; }
# Restore the abroad heat for the promotion test below.
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_RECORDS="$WK_T/fixture.json" WK_FIXED_POOL="$WK_T/pool.txt" \
	WK_FIXTURE_DETAIL="$WK_T/detail-abroad.json" \
	sh "$WK" --discover >/dev/null 2>&1 || { echo "warm keeper discover (restore) failed" >&2; exit 1; }
# Promotion after N distinct hot days.
printf 'chatgpt.com	10	0	0	7	2026-12-17\n' > "$WK_T/state/heat.tsv"
printf 'chatgpt.com	7	2026-12-17	%s\n' "$(date +%Y-%m-%d)" > "$WK_T/state/heat-days.tsv"
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_RECORDS="$WK_T/fixture.json" WK_FIXED_POOL="$WK_T/pool.txt" \
	sh "$WK" --build >/dev/null 2>&1 || { echo "warm keeper build failed" >&2; exit 1; }
grep -q '^chatgpt.com$' "$WK_T/state/promoted.txt" || \
	{ echo "warm keeper promotion test: chatgpt.com should be promoted" >&2; exit 1; }

# --- M4 tiering + pre-expiry refresh + expiry (phase-2 completion) ---
grep -q 'load_cache_state()' "$WK" || { echo "warm keeper: load_cache_state missing" >&2; exit 1; }
grep -q 'plan_refresh()' "$WK" || { echo "warm keeper: plan_refresh missing" >&2; exit 1; }
grep -q 'observe_expiry()' "$WK" || { echo "warm keeper: observe_expiry missing" >&2; exit 1; }
grep -q 'api_delete_entry()' "$WK" || { echo "warm keeper: api_delete_entry missing" >&2; exit 1; }
# Cold-hole guard: retries with a configurable try count, hole marker, metric.
grep -q 'PREFLUSH_DIG_TRIES' "$WK" || \
	{ echo "warm keeper: preflush retry try-count missing" >&2; exit 1; }
grep -qF 'cold hole' "$WK" || \
	{ echo "warm keeper: preflush must log cold holes" >&2; exit 1; }
grep -qF '"cold_hole":%s' "$WK" || \
	{ echo "warm keeper: metrics.json must carry cold_hole" >&2; exit 1; }
grep -qF 'hole.$w.$qidx' "$WK" || \
	{ echo "warm keeper: preflush hole marker missing" >&2; exit 1; }
# preflush DELETE needs the same auth context as the cache snapshot; a cleanup
# inside load_cache_state() made every real preflush fail silently.
grep -qF '[ -n "$CURL_AUTH_FILE" ] && return 0' "$WK" || \
	{ echo "warm keeper: api_setup must reuse the auth file within a cycle" >&2; exit 1; }
if awk '/^load_cache_state\(\)/{f=1} f{print} f&&/^}/{exit}' "$WK" | grep -q 'api_cleanup'; then
	echo "warm keeper: load_cache_state must not drop auth before preflush" >&2; exit 1
fi
grep -qF 'preflush_planned' "$WK" || \
	{ echo "warm keeper: planned/executed preflush metrics must be separated" >&2; exit 1; }
# Partial pagination must never be treated as a complete snapshot.
for wkn_fn in discover observe_expiry load_cache_state; do
	awk -v fn="$wkn_fn" '$0 ~ "^" fn "\\(\\)" {f=1} f{print} f&&/^}/{exit}' "$WK" | \
		grep -q 'complete=0' || \
		{ echo "warm keeper: $wkn_fn must mark partial pagination" >&2; exit 1; }
done
# Health gate is path-based, not process-based.
grep -qF 'health_local' "$RPCD_SRC" || \
	{ echo "warm keeper status: health_local missing" >&2; exit 1; }
# Boot health loop: READY on the FIRST full pass (no two-round latch), reached
# by polling every HEALTH_POLL_INTERVAL after a restart instead of sleeping
# INTERVAL (5 min) on the first race with core boot.
grep -qF 'passes=$((prev_passes + 1))' "$WK" || \
	{ echo "warm keeper: consecutive full-pass counter missing" >&2; exit 1; }
grep -qF '"$passes" -ge 1' "$WK" || \
	{ echo "warm keeper: READY must need only one full pass" >&2; exit 1; }
if grep -qF '"$passes" -ge 2' "$WK"; then
	echo "warm keeper: two-round health latch must be removed" >&2; exit 1
fi
if grep -qF 'prev != "READY"' "$WK"; then
	echo "warm keeper: prev==READY latch must be removed" >&2; exit 1
fi
grep -qF 'HEALTH_POLL_INTERVAL="${WK_HEALTH_POLL:-5}"' "$WK" || \
	{ echo "warm keeper: boot health poll interval missing" >&2; exit 1; }
grep -qF 'BOOTSTRAPPING=1' "$WK" || \
	{ echo "warm keeper: boot probing state missing" >&2; exit 1; }
grep -qF 'BOOTSTRAP_RETRY=1' "$WK" || \
	{ echo "warm keeper: health-drop fast retry missing" >&2; exit 1; }
awk '/BOOTSTRAPPING=1$/{f=1} f{print} f&&/^done$/{exit}' "$WK" | \
	grep -qF 'publish_pool' || \
	{ echo "warm keeper: boot must publish the pool before READY warming" >&2; exit 1; }
grep -qF 'wait_for_warm_pool' root/usr/libexec/oxidns-prewarm || \
	{ echo "phase 1: must wait for keeper health before the first pass" >&2; exit 1; }
grep -qF 'health_passes' "$RPCD_SRC" || \
	{ echo "warm keeper status: health_passes missing" >&2; exit 1; }
grep -qF 'health_booting' "$RPCD_SRC" || \
	{ echo "warm keeper status: health_booting missing" >&2; exit 1; }
grep -qF 'pollHealthUntilReady' "$PW_JS" || \
	{ echo "prewarm: frontend health polling missing" >&2; exit 1; }
grep -qF 'stopHealthPolling' "$PW_JS" || \
	{ echo "prewarm: frontend polling stop missing" >&2; exit 1; }
# Frontend: health reason + explicit per-probe pass/fail chips.
PW_JS=htdocs/luci-static/resources/view/oxidns/parts/prewarm.js
grep -qF 'function warmHealthReason' "$PW_JS" || \
	{ echo "prewarm: health reason helper missing" >&2; exit 1; }
grep -qF 'function healthChip' "$PW_JS" || \
	{ echo "prewarm: per-probe health chip missing" >&2; exit 1; }
grep -qF "healthChip('Upstream', upstreamOk)" "$PW_JS" || \
	{ echo "prewarm: upstream health chip missing" >&2; exit 1; }
grep -qF '.oxidns-ui .health-chip.health-chip-ok{' htdocs/luci-static/resources/view/oxidns/styles.js || \
	{ echo "prewarm: health pass chip must use higher-specificity green rule" >&2; exit 1; }
grep -qF '.oxidns-ui .health-chip.health-chip-fail{' htdocs/luci-static/resources/view/oxidns/styles.js || \
	{ echo "prewarm: health fail chip must use higher-specificity red rule" >&2; exit 1; }
python3 - <<'PY' || { echo "prewarm: neutral health-chip base rule must precede green/red variants" >&2; exit 1; }
s = open('htdocs/luci-static/resources/view/oxidns/styles.js').read()
base = s.index('.oxidns-ui .health-chip{')
ok = s.index('.oxidns-ui .health-chip.health-chip-ok{')
fail = s.index('.oxidns-ui .health-chip.health-chip-fail{')
assert base < ok and base < fail
assert 'var(--ox-good)' in s[ok:ok+160] and 'var(--ox-alert)' in s[fail:fail+160]
PY
if grep -qF 'localOk ? '\''local'\'' : '\''-'\''' "$PW_JS"; then
	echo "prewarm: health checks must show pass/fail chips, not dash placeholders" >&2; exit 1
fi
if grep -q 'dae_ok' "$WK"; then
	echo "warm keeper: DAE process health gate must be removed" >&2; exit 1
fi
# Behaviour test: health state must reach READY on the FIRST full pass, reset
# on a partial pass, report DOWN when the local resolver fails, and mark
# CHECKING while boot polling is still in progress.
WK_HS=$(mktemp -d "${TMPDIR:-/tmp}/wk-health.XXXXXX") || exit 1
wk_health() {
	WK_STATE_DIR="$WK_HS" BOOTSTRAPPING="${2:-0}" WK_HEALTH_RESULT="$1" \
		sh "$WK" --health >/dev/null 2>&1 || true
	printf '%s/%s' "$(cat "$WK_HS/health.state" 2>/dev/null)" \
		"$(sed -n 's/.*passes=\([0-9]*\).*/\1/p' "$WK_HS/health.detail" 2>/dev/null)"
}
[ "$(wk_health '0 0 0' 1)" = 'CHECKING/0' ] || \
	{ echo "warm keeper health: boot local failure must be CHECKING/0" >&2; exit 1; }
[ "$(wk_health '0 0 0')" = 'DOWN/0' ] || \
	{ echo "warm keeper health: local failure must be DOWN/0, got $(wk_health '0 0 0')" >&2; exit 1; }
[ "$(wk_health '1 1 0')" = 'DEGRADED/0' ] || \
	{ echo "warm keeper health: partial pass must be DEGRADED/0" >&2; exit 1; }
[ "$(wk_health '1 1 1')" = 'READY/1' ] || \
	{ echo "warm keeper health: first full pass must be READY/1" >&2; exit 1; }
[ "$(wk_health '1 0 1' 1)" = 'CHECKING/0' ] || \
	{ echo "warm keeper health: any failed probe must reset the counter" >&2; exit 1; }
[ "$(wk_health '1 1 1')" = 'READY/1' ] || \
	{ echo "warm keeper health: recovery after a failed probe must be READY/1" >&2; exit 1; }
# End-to-end upstream business probe: two stable foreign domains, cache clear
# before each dig, 3s timeout aligned with forward_abroad, and heat exclusion.
for pat in 'time.apple.com mtalk.google.com' 'HEALTH_PROBE_TIMEOUT:-3' \
	'api_clear_probe_cache()' 'health_probe_upstream()' \
	'[ "$upstream_ok" = 1 ] && all_ok=1' 'upstream=$upstream_ok' \
	'printf '\''%s\n'\'' $HEALTH_PROBE_QNAMES'; do
	grep -Fq -- "$pat" "$WK" || \
		{ echo "warm keeper: end-to-end upstream probe missing: $pat" >&2; exit 1; }
done
[ "$(wk_health '1 1 1 0' 1)" = 'CHECKING/0' ] || \
	{ echo "warm keeper health: upstream probe failure must hold boot warming" >&2; exit 1; }
[ "$(wk_health '1 1 1 1')" = 'READY/1' ] || \
	{ echo "warm keeper health: four full probes must be READY/1" >&2; exit 1; }
grep -q 'upstream=1 passes=1' "$WK_HS/health.detail" || \
	{ echo "warm keeper health: health.detail must expose upstream=1" >&2; exit 1; }
WK_PR=$(mktemp "${TMPDIR:-/tmp}/wk-probe.XXXXXX") || exit 1
WK_STATE_DIR="$WK_HS" BOOTSTRAPPING=0 WK_DIG_LOG="$WK_HS/dig.log" \
	WK_HEALTH_TCP_URLS="" WK_HEALTH_UDP_TARGETS="" \
	WK_HEALTH_PROBE_LOG="$WK_PR" WK_HEALTH_PROBE_RC=0 \
	sh "$WK" --health >/dev/null 2>&1 || \
	{ echo "warm keeper health: business probe hook should pass" >&2; exit 1; }
[ "$(grep -c '^clear	' "$WK_PR")" = 2 ] && [ "$(grep -c '^dig	' "$WK_PR")" = 2 ] || \
	{ echo "warm keeper health: both probe domains must clear cache then dig" >&2; exit 1; }
WK_PR2=$(mktemp "${TMPDIR:-/tmp}/wk-probe-fail.XXXXXX") || exit 1
WK_STATE_DIR="$WK_HS" BOOTSTRAPPING=0 WK_DIG_LOG="$WK_HS/dig.log" \
	WK_HEALTH_TCP_URLS="" WK_HEALTH_UDP_TARGETS="" \
	WK_HEALTH_PROBE_LOG="$WK_PR2" WK_HEALTH_PROBE_RC=1 \
	sh "$WK" --health >/dev/null 2>&1 && \
	{ echo "warm keeper health: business probe failure must not be READY" >&2; exit 1; }
[ "$(cat "$WK_HS/health.state" 2>/dev/null)" = 'DEGRADED' ] || \
	{ echo "warm keeper health: upstream probe failure must report DEGRADED" >&2; exit 1; }
grep -q 'upstream=0 passes=0' "$WK_HS/health.detail" || \
	{ echo "warm keeper health: health.detail must expose upstream=0" >&2; exit 1; }
rm -f "$WK_PR" "$WK_PR2"
rm -rf "$WK_HS"
if grep -q 'gate_dae_running' root/usr/libexec/oxidns-prewarm; then
	echo "phase 1: DAE process readiness gate must be removed" >&2; exit 1
fi
# Correctness bug guards: trailing dot for qname_exact, pool fallback to default.
grep -qF 'fqdn="$name."' "$WK" || { echo "warm keeper: is_domestic must append trailing dot" >&2; exit 1; }
grep -qF 'FIXED_POOL_DEFAULT' "$WK" || { echo "warm keeper: fixed-pool fallback missing" >&2; exit 1; }
# Threshold changes: promote 3 days, expire 15 days, no discover cap, preflush 80%.
grep -qF 'PROMOTE_HOT_DAYS:-3' "$WK" || { echo "warm keeper: promote days should be 3" >&2; exit 1; }
grep -qF 'EXPIRE_COLD_DAYS:-15' "$WK" || { echo "warm keeper: expire days should be 15" >&2; exit 1; }
grep -qF 'WK_DISCOVER_LIMIT:-500' "$WK" || { echo "warm keeper: discover cap should default to 500 (bounded pools)" >&2; exit 1; }
# Verdict cache : classification verdicts persist in state.
for pat in 'verdict_cache_get()' 'verdict_cache_commit()' 'VERDICT_CACHE_TTL' \
	'is_domestic_uncached()' 'classify_recent_uncached()'; do
	grep -q -- "$pat" "$WK" || { echo "warm keeper: verdict cache missing: $pat" >&2; exit 1; }
done
grep -q 'verdict_cache_commit' "$WK" || { echo "warm keeper: verdicts must be committed" >&2; exit 1; }
grep -qF 'qt != "A"' "$WK" || { echo "warm keeper: qtype filter missing (A/AAAA/HTTPS only)" >&2; exit 1; }

# plan test: cache with fresh-far / stale / fresh-near-expiry + a cold domain.
python3 - > "$WK_T/cache.json" 2>/dev/null <<'PY'
import json
e=[
 {"id":"A1","domain":"freshfar.test","record_type":"A","ttl":600,"remaining_ttl":590,"fresh":True,"stale":False},
 {"id":"S1","domain":"stale.test","record_type":"A","ttl":300,"remaining_ttl":120,"fresh":False,"stale":True},
 {"id":"P1","domain":"preflush.test","record_type":"A","ttl":1925,"remaining_ttl":300,"fresh":True,"stale":False},
 {"id":"F1","domain":"freshshort.test","record_type":"A","ttl":300,"remaining_ttl":10,"fresh":True,"stale":False},
]
print(json.dumps({"ok":True,"entries":e,"next_cursor":"","total_entries":len(e)}))
PY
printf 'freshfar.test\nstale.test\npreflush.test\ncold.test\nfreshshort.test\n' > "$WK_T/state/active.txt"
: > "$WK_T/state/heat.tsv"
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_CACHE="$WK_T/cache.json" WK_CACHE_TAGS=cache_main \
	sh "$WK" --plan > "$WK_T/plan.tsv" 2>/dev/null || \
	{ echo "warm keeper --plan failed" >&2; exit 1; }
# fresh-far A must be skipped entirely; stale.test A must be dig; preflush.test A
# must be preflush with id P1 in the fixture; cold.test must get 3 digs.
awk -F'\t' '$2=="A" && $3=="preflush.test" && $4=="preflush" && $5=="P1"{f=1} END{exit f?0:1}' "$WK_T/plan.tsv" || \
	{ echo "warm keeper M4: expected preflush.test A -> preflush P1" >&2; cat "$WK_T/plan.tsv" >&2; exit 1; }
# Three-tier: the preflush id must carry the owning cache tag so the delete
# targets the right instance.
WK_STATE_DIR="$WK_T/state" WK_FIXTURE_CACHE="$WK_T/cache.json" \
	sh "$WK" --plan > "$WK_T/plan3.tsv" 2>/dev/null || \
	{ echo "warm keeper --plan (three-tier) failed" >&2; exit 1; }
awk -F'\t' '$2=="A" && $3=="preflush.test" && $4=="preflush" && $5=="cache_cn:P1"{f=1} END{exit f?0:1}' "$WK_T/plan3.tsv" || \
	{ echo "warm keeper M4: three-tier preflush id must be cache_cn:P1" >&2; cat "$WK_T/plan3.tsv" >&2; exit 1; }
awk -F'\t' '$2=="A" && $3=="stale.test" && $4=="dig"{f=1} END{exit f?0:1}' "$WK_T/plan.tsv" || \
	{ echo "warm keeper M4: expected stale.test A -> dig" >&2; cat "$WK_T/plan.tsv" >&2; exit 1; }
if awk -F'\t' '$2=="A" && ($3=="freshfar.test" || $3=="freshshort.test"){f=1} END{exit f?0:1}' "$WK_T/plan.tsv"; then
	echo "warm keeper M4: fresh entries inside the stale window must not be deleted/refreshed" >&2; cat "$WK_T/plan.tsv" >&2; exit 1; fi
colds="$(awk -F'\t' '$3=="cold.test"{n++} END{print n+0}' "$WK_T/plan.tsv")"
[ "$colds" = 3 ] || { echo "warm keeper M4: cold.test should get 3 digs, got $colds" >&2; exit 1; }

# Cold-expiry test: one genuinely-used, one self-warmed, one already at 14 days.
WK_E="$(mktemp -d)"; : > "$WK_E/.expiry-check"
NOW_E="$(date +%s)"; NOW_MS=$((NOW_E*1000))
python3 - "$NOW_MS" > "$WK_E/records.json" 2>/dev/null <<'PY'
import json,sys
now=int(sys.argv[1])
def r(n,a): return {"id":1,"created_at_ms":now-a*1000,"questions_json":[{"name":n+".","qtype":"A"}]}
print(json.dumps({"ok":True,"next_cursor":"","records":[r("used.test",3600),r("warmed.test",120),r("cold14.test",100000)]}))
PY
printf 'used.test\nwarmed.test\ncold14.test\n' > "$WK_E/promoted.txt"
printf 'warmed.test\t%d\n' $((NOW_E-120)) > "$WK_E/warm-stamp.tsv"
printf 'cold14.test\t0\t14\t2026-12-16\nused.test\t0\t0\t2026-12-16\nwarmed.test\t0\t5\t2026-12-16\n' > "$WK_E/observations.tsv"
WK_STATE_DIR="$WK_E" WK_FIXTURE_RECORDS="$WK_E/records.json" \
	sh "$WK" --expiry >/dev/null 2>&1 || { echo "warm keeper --expiry failed" >&2; exit 1; }
grep -q '^used.test$' "$WK_E/promoted.txt" || { echo "warm keeper expiry: used domain must stay" >&2; exit 1; }
grep -q '^warmed.test$' "$WK_E/promoted.txt" || { echo "warm keeper expiry: self-warmed domain must stay" >&2; exit 1; }
grep -q 'cold14.test' "$WK_E/promoted.txt" && { echo "warm keeper expiry: cold14 must be dropped" >&2; exit 1; }
rm -rf "$WK_E"

# Self-pollution regression: a keeper classification dig must be stamped, so a
# recovered 24h recorder query at that exact time must NOT count as client
# interest. Without the stamp the same fixture keeps the domain forever.
WK_I="$(mktemp -d)"; mkdir -p "$WK_I/state" "$WK_I/bin"
printf '#!/bin/sh\nexit 0\n' > "$WK_I/bin/dig"; chmod +x "$WK_I/bin/dig"
NOW_I="$(date +%s)"
python3 - "$NOW_I" > "$WK_I/list.json" 2>/dev/null <<'PY'
import json,sys
ms=int(sys.argv[1])*1000
print(json.dumps({"ok":True,"next_cursor":"","records":[{"id":77,"created_at_ms":ms,"questions_json":[{"name":"new.test.","qtype":"A"}]}]}))
PY
printf '%s\n' '{"id":77,"steps":[{"tag":"log_abroad_req"}]}' > "$WK_I/detail.json"
: > "$WK_I/state/promoted.txt"
printf 'new.test\t10\t0\t0\t1\t%s\n' "$(date +%Y-%m-%d)" > "$WK_I/state/heat.tsv"
printf 'new.test\t1\t%s\t%s\n' "$(date +%Y-%m-%d)" "$(date +%Y-%m-%d)" > "$WK_I/state/heat-days.tsv"
WK_STATE_DIR="$WK_I/state" WK_FIXTURE_RECORDS="$WK_I/list.json" \
WK_FIXTURE_DETAIL="$WK_I/detail.json" PATH="$WK_I/bin:$PATH" \
	sh "$WK" --build >/dev/null 2>&1 || { echo "warm keeper self-stamp build failed" >&2; exit 1; }
STAMP_I="$(awk -F'\t' '$1=="new.test"{print $2; exit}' "$WK_I/state/warm-stamp.tsv")"
[ -n "$STAMP_I" ] || { echo "warm keeper: classification dig was not stamped" >&2; exit 1; }
python3 - "$STAMP_I" > "$WK_I/expiry.json" 2>/dev/null <<'PY'
import json,sys
print(json.dumps({"ok":True,"next_cursor":"","records":[{"id":1,"created_at_ms":int(sys.argv[1])*1000,"questions_json":[{"name":"new.test.","qtype":"A"}]}]}))
PY
printf 'new.test\n' > "$WK_I/state/promoted.txt"
printf 'new.test\t0\t14\t2026-12-16\n' > "$WK_I/state/observations.tsv"
: > "$WK_I/state/.expiry-check"
WK_STATE_DIR="$WK_I/state" WK_FIXTURE_RECORDS="$WK_I/expiry.json" \
	sh "$WK" --expiry >/dev/null 2>&1 || { echo "warm keeper stamped expiry failed" >&2; exit 1; }
grep -q 'new.test' "$WK_I/state/promoted.txt" && \
	{ echo "warm keeper: stamped self-query must not keep a cold domain alive" >&2; exit 1; }
# Same fixture without the stamp is the old broken behaviour: domain stays.
: > "$WK_I/state/warm-stamp.tsv"
printf 'new.test\n' > "$WK_I/state/promoted.txt"
printf 'new.test\t0\t14\t2026-12-16\n' > "$WK_I/state/observations.tsv"
: > "$WK_I/state/.expiry-check"
WK_STATE_DIR="$WK_I/state" WK_FIXTURE_RECORDS="$WK_I/expiry.json" \
	sh "$WK" --expiry >/dev/null 2>&1 || { echo "warm keeper unstamped expiry failed" >&2; exit 1; }
grep -q '^new.test$' "$WK_I/state/promoted.txt" || \
	{ echo "warm keeper control case: unstamped query should reset cold days" >&2; exit 1; }
rm -rf "$WK_I"

# ---- Core API HTTP status checks (blocker: 401/404/500 must fail) -----------
grep -qF '%{http_code}' "$WK" || \
	{ echo "warm keeper: api_curl must capture %{http_code}" >&2; exit 1; }
[ "$(grep -c 'api_curl "' "$WK")" -ge 3 ] || \
	{ echo "warm keeper: api_get/delete/flush must all use api_curl" >&2; exit 1; }
API_T="$(mktemp -d)"
mkdir -p "$API_T/bin" "$API_T/state"
cat > "$API_T/bin/curl" <<'EOF'
#!/bin/sh
out=""; method="GET"; url=""
while [ "$#" -gt 0 ]; do
	case "$1" in
		-o) out="$2"; shift 2 ;;
		-w) shift 2 ;;
		-X) method="$2"; shift 2 ;;
		*) url="$1"; shift ;;
	esac
done
case "$url" in
	*/flush) body="${MOCK_BODY:-{}}"; code="${MOCK_FLUSH_STATUS:-200}" ;;
	*/entries/*) body="${MOCK_BODY:-{}}"; code="${MOCK_DELETE_STATUS:-200}" ;;
	*/records\?*|*/records/[0-9]*) body="${MOCK_RECORDS_BODY:-$MOCK_BODY}"; code="${MOCK_GET_STATUS:-200}" ;;
	*/entries\?*) body="${MOCK_ENTRIES_BODY:-$MOCK_BODY}"; code="${MOCK_GET_STATUS:-200}" ;;
	*) body="${MOCK_BODY:-{}}"; code="${MOCK_GET_STATUS:-200}" ;;
esac
[ -z "$out" ] || printf '%s' "$body" > "$out" 2>/dev/null
printf '%s' "$code"
printf '%s %s %s\n' "$method" "$code" "$url" >> "$MOCK_CURL_LOG"
EOF
cat > "$API_T/bin/logger" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$MOCK_LOG_FILE"
EOF
printf '#!/bin/sh\nexit 0\n' > "$API_T/bin/dig"
cat > "$API_T/bin/uci" <<'EOF'
#!/bin/sh
[ "${1:-}" = "-q" ] && shift
case "${2:-}" in
	oxidns.prewarm.enabled) printf '%s\n' "${MOCK_UCI_ENABLED:-1}" ;;
	oxidns.prewarm.warm_keeper) printf '%s\n' "${MOCK_UCI_WARM_KEEPER:-1}" ;;
	*) exit 1 ;;
esac
EOF
chmod +x "$API_T/bin/curl" "$API_T/bin/logger" "$API_T/bin/dig" "$API_T/bin/uci"
printf 'load_api_credentials() { AUTH_FILE_SAFE=1; API_USER=t; API_PASS=t; }\n' > "$API_T/auth-lib"
: > "$API_T/log"; : > "$API_T/curl.log"
api_wk() {
	WK_STATE_DIR="$API_T/state" WK_API_ADDR="http://127.0.0.1:9199" \
		OXIDNS_AUTH_LIB="$API_T/auth-lib" PATH="$API_T/bin:$PATH" \
		MOCK_LOG_FILE="$API_T/log" MOCK_CURL_LOG="$API_T/curl.log" "$@"
}
# api_flush: HTTP 401/500 must abort --rebuild without printing "flushed".
for code in 401 500; do
	: > "$API_T/log"; : > "$API_T/curl.log"
	if api_wk env MOCK_FLUSH_STATUS="$code" sh "$WK" --rebuild >/dev/null 2>&1; then
		echo "warm keeper API: HTTP $code flush must fail" >&2; exit 1
	fi
	grep -q "HTTP $code" "$API_T/log" || \
		{ echo "warm keeper API: HTTP $code flush not logged" >&2; exit 1; }
	if grep -q 'flushed cache_warm' "$API_T/log"; then
		echo "warm keeper API: HTTP $code flush must not be reported as flushed" >&2; exit 1
	fi
	grep -q '/api/plugins/cache_warm/flush' "$API_T/curl.log" || \
		{ echo "warm keeper API: flush request missing" >&2; exit 1; }
done
: > "$API_T/log"
api_wk env MOCK_FLUSH_STATUS=200 sh "$WK" --rebuild >/dev/null 2>&1 || \
	{ echo "warm keeper API: HTTP 200 flush must succeed" >&2; exit 1; }
grep -q 'flushed cache_warm' "$API_T/log" || \
	{ echo "warm keeper API: HTTP 200 flush must be reported" >&2; exit 1; }
# api_get: HTTP 401/500 must fail discover and keep the previous heat.tsv.
NOW_API="$(date +%s)"
printf 'keep.test\t10\t0\t0\t1\t%s\n' "$NOW_API" > "$API_T/state/heat.tsv"
for code in 401 500; do
	: > "$API_T/log"
	if api_wk env MOCK_GET_STATUS="$code" MOCK_RECORDS_BODY='{"error":"unauthorized"}' \
		sh "$WK" --discover >/dev/null 2>&1; then
		echo "warm keeper API: HTTP $code discover must fail" >&2; exit 1
	fi
	grep -q "HTTP $code" "$API_T/log" || \
		{ echo "warm keeper API: HTTP $code discover not logged" >&2; exit 1; }
	grep -q '^keep.test' "$API_T/state/heat.tsv" || \
		{ echo "warm keeper API: HTTP $code discover must preserve heat.tsv" >&2; exit 1; }
done
NOW_MS=$((NOW_API * 1000))
api_wk env MOCK_GET_STATUS=200 \
	MOCK_RECORDS_BODY="{\"ok\":true,\"next_cursor\":\"\",\"records\":[{\"id\":1,\"created_at_ms\":$NOW_MS,\"questions_json\":[{\"name\":\"new.test.\",\"qtype\":\"A\"}]}]}" \
	sh "$WK" --discover >/dev/null 2>&1 || \
	{ echo "warm keeper API: HTTP 200 discover must succeed" >&2; exit 1; }
# 2xx lets discover run normally (the foreign-only verdict filter may still
# drop unknown names, but the stale snapshot must be replaced, not preserved).
if grep -q '^keep.test' "$API_T/state/heat.tsv"; then
	echo "warm keeper API: HTTP 200 discover did not rebuild heat.tsv" >&2; exit 1
fi
# api_delete_entry: HTTP 500 must abort preflush (so dig cannot refresh a
# still-fresh old cache entry); HTTP 200 must complete it.
printf 'preflush.test\n' > "$API_T/state/active.txt"
printf 'preflush.test\t10\t3\t0\t3\t%s\n' "$NOW_API" > "$API_T/state/heat.tsv"
ENTRIES_BODY='{"ok":true,"entries":[{"id":"P1","domain":"preflush.test","record_type":"A","ttl":1925,"remaining_ttl":300,"fresh":true,"stale":false}],"next_cursor":""}'
: > "$API_T/log"; : > "$API_T/curl.log"
api_wk env MOCK_GET_STATUS=200 MOCK_DELETE_STATUS=500 MOCK_ENTRIES_BODY="$ENTRIES_BODY" \
	sh "$WK" --once >/dev/null 2>&1 || true
grep -q 'HTTP 500' "$API_T/log" || \
	{ echo "warm keeper API: HTTP 500 delete not logged" >&2; exit 1; }
grep -q 'DELETE 500 .*/entries/' "$API_T/curl.log" || \
	{ echo "warm keeper API: DELETE request missing" >&2; exit 1; }
grep -q 'preflush planned=1 done=0' "$API_T/log" || \
	{ echo "warm keeper API: preflush must be skipped on HTTP 500 delete" >&2; exit 1; }
: > "$API_T/log"; : > "$API_T/curl.log"
api_wk env MOCK_GET_STATUS=200 MOCK_DELETE_STATUS=200 MOCK_ENTRIES_BODY="$ENTRIES_BODY" \
	sh "$WK" --once >/dev/null 2>&1 || true
grep -q 'preflush planned=1 done=1' "$API_T/log" || \
	{ echo "warm keeper API: preflush must complete on HTTP 200 delete" >&2; exit 1; }
# Fixture status hook: 401/500 short-circuits even the WK_*_LOG no-op paths.
: > "$API_T/flushes"; : > "$API_T/log"
if WK_API_FIXTURE_STATUS=500 WK_FLUSH_LOG="$API_T/flushes" WK_STATE_DIR="$API_T/state" \
	sh "$WK" --rebuild >/dev/null 2>&1; then
	echo "warm keeper API: fixture status 500 must fail" >&2; exit 1
fi
[ ! -s "$API_T/flushes" ] || \
	{ echo "warm keeper API: fixture status 500 must not mark flush done" >&2; exit 1; }
# --rebuild (including a stale cron entry) must check the UCI switches before
# flushing cache_warm; disabled -> no flush request, skipped cleanly.
for gate in 'MOCK_UCI_ENABLED=0 MOCK_UCI_WARM_KEEPER=1' 'MOCK_UCI_ENABLED=1 MOCK_UCI_WARM_KEEPER=0'; do
	: > "$API_T/log"; : > "$API_T/curl.log"
	api_wk env $gate sh "$WK" --rebuild >/dev/null 2>&1 || \
		{ echo "warm keeper rebuild: disabled gate must skip cleanly: $gate" >&2; exit 1; }
	if grep -q '/api/plugins/cache_warm/flush' "$API_T/curl.log"; then
		echo "warm keeper rebuild: disabled gate still flushed cache_warm: $gate" >&2; exit 1
	fi
	grep -q 'warm pool disabled in UCI' "$API_T/log" || \
		{ echo "warm keeper rebuild: disabled gate not logged: $gate" >&2; exit 1; }
done
: > "$API_T/log"; : > "$API_T/curl.log"
api_wk env MOCK_UCI_ENABLED=1 MOCK_UCI_WARM_KEEPER=1 MOCK_FLUSH_STATUS=200 \
	sh "$WK" --rebuild >/dev/null 2>&1 || \
	{ echo "warm keeper rebuild: enabled gate must allow flush" >&2; exit 1; }
grep -q '/api/plugins/cache_warm/flush' "$API_T/curl.log" || \
	{ echo "warm keeper rebuild: enabled gate did not flush" >&2; exit 1; }
rm -rf "$API_T"

# warm_keeper_status: read-only rpcd snapshot must render valid JSON from the
# on-disk state, and must degrade to a zero/DOWN snapshot on a fresh install.
WK_S=$(mktemp -d "${TMPDIR:-/tmp}/wk-status.XXXXXX") || exit 1
printf 'READY\n' > "$WK_S/health.state"
printf 'local=1 tcp=1 udp=1 upstream=1 passes=2 boot=0\n' > "$WK_S/health.detail"
printf '2026-12-17\t2\t1\tCOMPLETE\n' > "$WK_S/expiry.state"
printf 'github.com\nchatgpt.com\n' > "$WK_S/promoted.txt"
printf 'github.com\n' > "$WK_S/active.txt"
printf 'chatgpt.com\t10\t3\t1\t4\t2026-12-17\n' > "$WK_S/heat.tsv"
printf '{"ok":42,"total":45,"health":"READY","active":1,"preflush":3,"preflush_planned":5,"stage":"warm","reason":"","ts":1797487200}\n' > "$WK_S/metrics.json"
WK_S_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_S" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_S_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["enabled"]==1 and d["health"]=="READY" and d["health_local"]==1 and d["health_tcp"]==1 and d["health_udp"]==1 and d["health_upstream"]==1 and d["health_passes"]==2 and d["health_booting"]==0 and d["last_expiry_date"]=="2026-12-17" and d["last_expiry_dropped"]==2 and d["last_expiry_state"]=="COMPLETE" and d["last_preflush"]==3 and d["last_preflush_planned"]==5 and d["active"]==1 and d["promoted"]==2 and d["last_warm_ok"]==42 and d["last_stage"]=="warm" and d["last_reason"]=="" and d["promoted_domains"][0]=="github.com" and d["top_heat"][0]["name"]=="chatgpt.com"' || \
	{ echo "warm keeper status: unexpected snapshot: $WK_S_JSON" >&2; exit 1; }
# promoted count must use the same validation as promoted_domains so a
# malformed promoted.txt can never report "48 promoted / none shown".
printf 'github.com\nchatgpt.com\nbad host\n# comment\n\n' > "$WK_S/promoted.txt"
WK_PROMO_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_S" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_PROMO_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["promoted"]==2 and len(d["promoted_domains"])==2 and d["promoted"]==len(d["promoted_domains"]), d' || \
	{ echo "warm keeper status: promoted count/sample diverged: $WK_PROMO_JSON" >&2; exit 1; }
printf 'github.com\nchatgpt.com\n' > "$WK_S/promoted.txt"
# A stuck keeper must expose stage/reason so the UI can say where it stopped.
printf '{"ok":0,"total":0,"health":"READY","active":0,"stage":"discover","reason":"recorder_partial","ts":1797487300}\n' > "$WK_S/metrics.json"
WK_STUCK_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_S" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_STUCK_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["last_stage"]=="discover" and d["last_reason"]=="recorder_partial" and d["last_run"]==1797487300' || \
	{ echo "warm keeper status: stuck stage not exposed: $WK_STUCK_JSON" >&2; exit 1; }
# A single-flight busy heartbeat must survive the status whitelist so the UI
# shows "Waiting for another prewarm pass to finish", not "Completed normally".
printf '{"ok":0,"total":0,"health":"READY","active":1,"stage":"lock","reason":"busy","ts":1797487400}\n' > "$WK_S/metrics.json"
WK_BUSY_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_S" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_BUSY_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["last_stage"]=="lock" and d["last_reason"]=="busy" and d["last_run"]==1797487400' || \
	{ echo "warm keeper status: lock/busy heartbeat was filtered out: $WK_BUSY_JSON" >&2; exit 1; }
WK_EMPTY=$(mktemp -d "${TMPDIR:-/tmp}/wk-status-empty.XXXXXX") || exit 1
WK_E_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_EMPTY" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_E_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["health"]=="DOWN" and d["health_booting"]==0 and d["active"]==0 and d["promoted_domains"]==[]' || \
	{ echo "warm keeper status: fresh install should be DOWN/zero: $WK_E_JSON" >&2; exit 1; }
printf 'CHECKING\n' > "$WK_EMPTY/health.state"
printf 'local=1 tcp=1 udp=0 upstream=0 passes=0 boot=1\n' > "$WK_EMPTY/health.detail"
WK_C_JSON="$(printf '{}\n' | OXIDNS_WK_STATE_DIR="$WK_EMPTY" \
	sh root/usr/libexec/rpcd/luci.oxidns call warm_keeper_status 2>/dev/null)"
printf '%s' "$WK_C_JSON" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["health"]=="CHECKING" and d["health_local"]==1 and d["health_tcp"]==1 and d["health_udp"]==0 and d["health_upstream"]==0 and d["health_booting"]==1' || \
	{ echo "warm keeper status: boot probing should be CHECKING/booting: $WK_C_JSON" >&2; exit 1; }
# Boot single-flight busy must retry shortly, not sleep INTERVAL; the boot
# fixed-list one-shot pass must only be consumed by a completed cycle, and
# health.detail boot=1 must be cleared once READY.
WK_KEEPER_SRC='root/usr/libexec/oxidns-warm-keeper'
grep -Fq 'write_cycle_heartbeat "lock" "busy"' "$WK_KEEPER_SRC" || \
	{ echo "warm keeper: busy heartbeat missing" >&2; exit 1; }
awk '/^run_cycle\(\) \{/{f=1} f{print} f&&/^}/{exit}' "$WK_KEEPER_SRC" | \
	grep -Fq 'return 2' || \
	{ echo "warm keeper: busy must return a distinct code" >&2; exit 1; }
grep -Fq 'elif [ "$cr" = "2" ]; then' "$WK_KEEPER_SRC" || \
	{ echo "warm keeper: busy retry branch missing" >&2; exit 1; }
grep -Fq 'if [ "$cr" = "0" ] && [ "$FIRST_PASS_DONE" = "0" ]' "$WK_KEEPER_SRC" || \
	{ echo "warm keeper: boot one-shot pass must require a completed cycle" >&2; exit 1; }
grep -Fq 's/boot=1/boot=0/' "$WK_KEEPER_SRC" || \
	{ echo "warm keeper: boot flag must clear on READY" >&2; exit 1; }
rm -rf "$WK_S" "$WK_EMPTY"

rm -rf "$WK_T"
echo "ok   warm keeper phase-2 offline tests"
# [startup gate delayed retry] With interval=0 there is no periodic tick, so a
# a gate timeout with interval=0 must retry promptly instead of postponing the
# next run. Drive the real main loop with a
# fake clock and assert that exactly one retry lands GATE_RETRY_DELAY seconds
# later, then stops.
PW_LOOP_T="$(mktemp -d "${TMPDIR:-/tmp}/prewarm-gate-loop.XXXXXX")" || exit 1
echo 1000 > "$PW_LOOP_T/now"
echo 0 > "$PW_LOOP_T/ticks"
cat > "$PW_LOOP_T/stubs.sh" <<EOF
date() { cat "$PW_LOOP_T/now"; }
sleep() {
	n="\$(cat "$PW_LOOP_T/ticks")"; n=\$((n+1)); echo "\$n" > "$PW_LOOP_T/ticks"
	[ "\$n" -le 12 ] || exit 77
	c="\$(cat "$PW_LOOP_T/now")"; echo \$((c + \${1:-5})) > "$PW_LOOP_T/now"
}
log() { printf "%s\n" "\$*" >> "$PW_LOOP_T/log"; }
load_settings() { ENABLED=1; INTERVAL=0; }
wait_for_network() { return "\$FAKE_GATE_RC"; }
wait_for_warm_pool() { return 2; }
run_pass() { printf "%s\n" "\$(cat "$PW_LOOP_T/now")" >> "$PW_LOOP_T/runs"; return 0; }
GATE_RETRY_DELAY=30
FAKE_GATE_RC=1
EOF
sed -n '/^LAST_INTERVAL=""/,$p' root/usr/libexec/oxidns-prewarm > "$PW_LOOP_T/loop.sh"
PW_LOOP_RC=0
( set +e -u; . "$PW_LOOP_T/stubs.sh"; . "$PW_LOOP_T/loop.sh" ) || PW_LOOP_RC=$?
if [ "$PW_LOOP_RC" -ne 77 ] || [ "$(cat "$PW_LOOP_T/runs" 2>/dev/null || true)" != "1030" ]; then
	echo "prewarm gate delayed retry failed (rc=$PW_LOOP_RC, runs=$(cat "$PW_LOOP_T/runs" 2>/dev/null || true))" >&2
	rm -rf "$PW_LOOP_T"
	exit 1
fi
rm -rf "$PW_LOOP_T"
echo "ok   startup gate delayed retry (interval=0)"
# [captive portal guard] HTTP probes must accept 2xx only. 3xx/4xx can be
# answered by a captive portal or block page with no working foreign route,
# so both gate_probe() (oxidns-prewarm) and health_check() (warm keeper) must
# reject them instead of marking the boot health gate READY.
CP_T="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-http-probe.XXXXXX")" || exit 1
cat > "$CP_T/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$FAKE_HTTP_CODE"
EOF
chmod 755 "$CP_T/curl"
awk '/^gate_probe\(\) \{/{f=1} f{print} f&&/^}/{exit}' root/usr/libexec/oxidns-prewarm > "$CP_T/gate.sh"
awk '/^health_check\(\) \{/{f=1} f{print} f&&/^}/{exit}' "$WK" > "$CP_T/health.sh"
check_http_probe() {  # $1 = fake code, $2 = expected gate rc, $3 = expected READY (0/1)
	FAKE_HTTP_CODE="$1" PATH="$CP_T:$PATH" GATE_PROBE_URLS="https://probe.test/generate_204" \
		sh -eu -c '
			. "$1"
			gate_probe
		' sh "$CP_T/gate.sh" && gate_rc=0 || gate_rc=$?
	[ "$gate_rc" = "$2" ] || {
		echo "gate_probe HTTP $1: expected rc=$2, got $gate_rc" >&2
		rm -rf "$CP_T"
		exit 1
	}
	wk_ready=1
	FAKE_HTTP_CODE="$1" PATH="$CP_T:$PATH" \
	HEALTH_TCP_URLS="https://probe.test/generate_204" HEALTH_UDP_TARGETS="" \
	LISTENER_PORT=5335 WK_STATE_DIR="$CP_T/state" BOOTSTRAPPING=0 \
	HEALTH_PROBE_NAME=oxidns-health.invalid \
	WK_DIG_LOG="$CP_T/dig.log" HEALTH_DETAIL_FILE="$CP_T/detail" HEALTH_FILE="$CP_T/health" \
		sh -eu -c '
			keeper_dig() { return 0; }
			health_probe_upstream() { return 0; }
			write_state() { :; }
			log() { :; }
			. "$1"
			health_check
		' sh "$CP_T/health.sh" || wk_ready=0
	[ "$wk_ready" = "$3" ] || {
		echo "health_check HTTP $1: expected READY=$3, got $wk_ready" >&2
		rm -rf "$CP_T"
		exit 1
	}
}
check_http_probe 204 0 1
check_http_probe 200 0 1
check_http_probe 302 1 0
check_http_probe 403 1 0
check_http_probe 404 1 0
check_http_probe 500 1 0
check_http_probe 000 1 0
rm -rf "$CP_T"
echo "ok   HTTP probes reject captive-portal 3xx/4xx"
# [hijack reload failure] A fw4 reload failure must NOT be reported as ok:true
# with a reassuring "Enabled" state: UCI is saved (saved:true) but the live
# firewall is not enforcing the rules, so RPC returns ok:false with an explicit
# firewall_reload_failed code and status fields for the prominent UI alert.
# hijack_get also detects live rules missing via nft so the warning persists
# across page refreshes.
HJ_T="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-hijack-reload.XXXXXX")" || exit 1
: > "$HJ_T/config.yaml"
cat > "$HJ_T/stubs.sh" <<'EOF'
FAKE_RELOAD_RC="${FAKE_RELOAD_RC:-1}"
FAKE_NFT_RC="${FAKE_NFT_RC:-1}"
HIJACK_MARK="oxidns-dns-hijack"
FIREWALL_INIT="/etc/init.d/firewall"
HIJACK_SECT_BOTH="oxidns_hijack_both"
HIJACK_SECT_UDP="oxidns_hijack_udp"
HIJACK_SECT_TCP="oxidns_hijack_tcp"
HIJACK_PORT_MODE="auto"
HIJACK_PORT=""
CONFIG_PATH="$FAKE_CFG"
json_string() { printf '"%s"' "$1"; }
json_error() { printf '{"ok":false,"code":"%s","message":"%s"}\n' "$1" "$2"; }
load_settings() { :; }
input_bool() { case "$2" in *'"enabled":true'*|*'"enabled":1'*) printf '1' ;; *) printf '0' ;; esac; }
input_value() { printf ''; }
resolve_dns_ports() { DNS_UDP_PORT=5353; DNS_TCP_PORT=5353; }
uci_transaction() { return 0; }
hijack_firewall_reload() { return "$FAKE_RELOAD_RC"; }
uci() {
	[ "${1:-}" = "-q" ] && shift
	[ "${1:-}" = "get" ] || return 1
	case "$2" in
		firewall.oxidns_hijack_both) return 0 ;;
		firewall.oxidns_hijack_both.name) printf '%s\n' "$HIJACK_MARK" ;;
		firewall.oxidns_hijack_both.family) printf 'any\n' ;;
		*) return 1 ;;
	esac
}
dns_port_listening_udp() { return 0; }
dns_port_listening_tcp() { return 0; }
hijack_port_of_listen() { printf '%s' "$1"; }
nft() {
	case "$FAKE_NFT_RC" in
		0) printf 'table inet fw4 { chain dstnat { comment "oxidns-dns-hijack" dnat to :5353 } }\n' ;;
		2) printf 'table inet fw4 { chain dstnat { } }\n' ;;
		3) printf 'table inet fw4 { chain dstnat { comment "oxidns-dns-hijack" dnat to :5354 } }\n' ;;
		*) return 1 ;;
	esac
}
EOF
for hj_fn in hijack_managed_sections hijack_family_covers_ipv6 hijack_firewall_applied \
	emit_hijack_status emit_hijack_save emit_hijack_get; do
	awk -v fn="$hj_fn" '$0 ~ "^" fn "\\(\\) \\{" { f=1 } f { print } f && /^}/ { exit }' \
		"$RPCD_LIB_DIR/30-prewarm.sh" >> "$HJ_T/funcs.sh"
done
hj_call() {  # $1 = reload rc, $2 = nft rc, $3 = method
	printf '%s' '{"enabled":true,"port_mode":"auto","port":0}' | \
		FAKE_CFG="$HJ_T/config.yaml" FAKE_RELOAD_RC="$1" FAKE_NFT_RC="$2" \
		sh -eu -c '. "$1"; . "$2"; "$3"' sh "$HJ_T/stubs.sh" "$HJ_T/funcs.sh" "$3"
}
HJ_FAIL="$(hj_call 1 2 emit_hijack_save)" && { echo "hijack_save: reload failure must not return ok:true" >&2; rm -rf "$HJ_T"; exit 1; }
for pat in '"ok":false' '"code":"firewall_reload_failed"' '"saved":true' '"reloaded":0' \
	'"warn":"firewall_reload_failed"' '"enabled":1'; do
	printf '%s\n' "$HJ_FAIL" | grep -Fq -- "$pat" || {
		echo "hijack_save reload failure missing: $pat" >&2
		rm -rf "$HJ_T"
		exit 1
	}
done
HJ_OK="$(hj_call 0 0 emit_hijack_save)" || { echo "hijack_save: reload success failed" >&2; rm -rf "$HJ_T"; exit 1; }
printf '%s\n' "$HJ_OK" | grep -Fq '"ok":true' || { echo "hijack_save: expected ok:true" >&2; rm -rf "$HJ_T"; exit 1; }
printf '%s\n' "$HJ_OK" | grep -Fq '"warn":null' || { echo "hijack_save: expected warn:null" >&2; rm -rf "$HJ_T"; exit 1; }
HJ_GET_PENDING="$(hj_call 0 2 emit_hijack_get)" || { echo "hijack_get: failed" >&2; rm -rf "$HJ_T"; exit 1; }
printf '%s\n' "$HJ_GET_PENDING" | grep -Fq '"warn":"firewall_reload_failed"' || {
	echo "hijack_get must warn when live nft rules miss the hijack mark" >&2
	rm -rf "$HJ_T"
	exit 1
}
HJ_GET_APPLIED="$(hj_call 0 0 emit_hijack_get)" || { echo "hijack_get: failed" >&2; rm -rf "$HJ_T"; exit 1; }
printf '%s\n' "$HJ_GET_APPLIED" | grep -Fq '"warn":null' || {
	echo "hijack_get must not warn when live nft rules include the hijack mark and target port" >&2
	rm -rf "$HJ_T"
	exit 1
}
HJ_GET_STALE="$(hj_call 0 3 emit_hijack_get)" || { echo "hijack_get: stale port check failed" >&2; rm -rf "$HJ_T"; exit 1; }
printf '%s\n' "$HJ_GET_STALE" | grep -Fq '"warn":"firewall_reload_failed"' || {
	echo "hijack_get must warn when live nft rules carry the mark but an old target port" >&2
	rm -rf "$HJ_T"
	exit 1
}
rm -rf "$HJ_T"
echo "ok   hijack reload failure is explicit and persistent"
# [regression guards] Three defects that only showed up on a real device.
# 1) version_sort() compared in the wrong direction, so `version_sort | tail -n 1`
# picked the OLDEST rules tag whenever `sort -V` was unavailable (busybox).
if ! awk '/^version_sort\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -Fq 'version_less(key, lines[j])'; then
	echo "version_sort() must sort ascending: callers take tail -n 1" >&2
	exit 1
fi
# 2) load_prewarm_settings()/emit_prewarm_save() only accepted the literals
# 127.0.0.1 and 192.168.1.1, so on any other LAN subnet the "LAN address"
# choice pointed at nothing. The address must be detected, not assumed.
if grep -hE '192\.168\.1\.1' \
	"$RPCD_SRC" \
	root/usr/libexec/oxidns-prewarm \
	htdocs/luci-static/resources/view/oxidns/parts/prewarm.js \
	| grep -vE '^[[:space:]]*(#|//|\*)' | grep -q .; then
	echo "prewarm must not hardcode a LAN address; detect it (lan_ipv4_address)" >&2
	exit 1
fi
# 3) stat is a hard dependency (coreutils-stat), but a stripped image must not
# turn every mtime into a bogus value: config_save's conflict detection and
# every cache-age check depend on it.
if ! awk '/^stat_mtime\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -q 'date -r'; then
	echo "stat_mtime() must keep a non-stat fallback" >&2
	exit 1
fi
# [OpenWrt 25.12 guards] The app was originally written against LuCI main.
# 25.12 ships a busybox that builds neither the `od` nor the `base64` applet,
# has no `openssl` binary by default, and this package pulls in no coreutils
# helper for them. Anything that must work on a stock image therefore has to be
# expressible with dd/tr/cut/cmp only.
#
# 4) validate_uploaded_binary() parsed `od -An -tx1` output. With od missing,
# MAGIC was always empty, so every uploaded core was rejected as "not ELF".
if awk '/^validate_uploaded_binary\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -qE '(^|[^A-Za-z0-9_-])od[[:space:]]'; then
	echo "validate_uploaded_binary() must not rely on od; use dd + cmp" >&2
	exit 1
fi
if ! awk '/^validate_uploaded_binary\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -q 'cmp -s'; then
	echo "validate_uploaded_binary() must compare the ELF magic with cmp" >&2
	exit 1
fi
# 5) auth_random_secret() only knew openssl -> base64 -> od, all absent
# on 25.12, so every "Generate credentials" click failed with random_failed.
if ! awk '/^auth_random_secret\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	root/usr/libexec/oxidns-auth | grep -q 'dd if=/dev/urandom'; then
	echo "auth_random_secret() needs a dd/tr fallback (no openssl/base64/od on 25.12)" >&2
	exit 1
fi
# rpcd must delegate to oxidns-auth instead of carrying a second copy (A-20).
CRED_WRAP="$(awk '/^credentials_random_secret\(\) \{/{f=1} f{print} f&&/^}/{exit}' "$RPCD_SRC")"
if ! printf '%s\n' "$CRED_WRAP" | grep -q 'auth_random_secret' || \
	printf '%s\n' "$CRED_WRAP" | grep -q 'openssl'; then
	echo "credentials_random_secret() must delegate to auth_random_secret (no duplicated implementation)" >&2
	exit 1
fi
# 6) core upload preflight must not demand od either.
if grep -q 'require_commands .*\bod\b' "$RPCD_SRC"; then
	echo "core upload must not require od" >&2
	exit 1
fi
# 7) apk (25.12+) does not export IPKG_INSTROOT. Keep the second guard that
# keeps the image builder from running the uci/firewall fixups. Both the
# postinst and the postrm need it, hence the count check.
APK_GUARD_COUNT="$(grep -cF '[ -d /proc/1 ] || exit 0' Makefile || true)"
if [ "${APK_GUARD_COUNT:-0}" -lt 2 ]; then
	echo "postinst and postrm both need the apk guard ([ -d /proc/1 ] || exit 0); found ${APK_GUARD_COUNT:-0}" >&2
	exit 1
fi
sh -n scripts/build-luci-package.sh
sh -n scripts/integration-check.sh
sh -n scripts/service-check.sh
sh -n scripts/release-check.sh
# [standalone release] The independent build-and-release path must stay
# self-contained: it fetches the core from the pinned upstream artifacts and
# verifies them against runtime-pins.json, with no SDK/toolchain or other repo.
sh -n scripts/fetch-core-assets.sh
grep -q 'runtime-pins.json' scripts/fetch-core-assets.sh
if [ "$HAVE_WORKFLOWS" = 1 ]; then
	grep -q 'fetch-core-assets.sh' .github/workflows/standalone-release.yml
	grep -qF "'v*.*.*'" .github/workflows/standalone-release.yml
	grep -q 'sha256sum -c SHA256SUMS.core' .github/workflows/standalone-release.yml
fi
# The offline manifest decoder uses node, so keep it inside HAVE_NODE to let
# minimal hosts reach the intentional exit-2 at the end of this script.
if [ "$HAVE_NODE" = 1 ]; then
	WK_CORE_MANIFEST="$(sh scripts/fetch-core-assets.sh --manifest)"
	[ "$(printf '%s\n' "$WK_CORE_MANIFEST" | grep -c .)" -ge 5 ] || {
		echo "fetch-core-assets --manifest must decode >=5 core targets" >&2
		exit 1
	}
	printf '%s\n' "$WK_CORE_MANIFEST" | awk -F '\t' '
		length($3) != 64 || $3 ~ /[^0-9a-f]/ { bad = 1 }
		END { exit bad ? 0 : 1 }
	' && { echo "fetch-core-assets manifest has an invalid archive hash" >&2; exit 1; }
fi
# [cache lookup removed] Keep the page and its RPC surface gone. A stale menu
# entry or ACL method would leave a dead view in LuCI, so fail if any of them
# ever comes back.
if grep -rqi 'cache.js\|Cache Lookup\|cache_suggest\|cache_detail\|probe_upstreams\|zone_info\|trace_route' \
	htdocs root 2>/dev/null; then
	echo "Cache Lookup page artifacts are still present" >&2
	exit 1
fi

# jsonfilter rejects "@.[*]" (dot before the bracket): it exits non-zero and
# prints nothing, which is indistinguishable from an empty result and once
# surfaced as a bogus "no release" error. Only the "@[*].field" form is valid.
if grep -v '^[[:space:]]*#' "$RPCD_SRC" | grep -q '@\.\['; then
	echo "invalid jsonfilter expression in luci.oxidns: use @[*].field, not @.[*].field" >&2
	exit 1
fi

# Package/xxx/install gets $(1) = $(PKG_BUILD_DIR)/ipkg-<arch>/<pkg>, i.e. a
# directory *inside* the build directory. Copying "$(PKG_BUILD_DIR)/." into it
# makes cp fail with "cannot copy a directory ... into itself", so install from
# a subdirectory instead (this repo uses $(PKG_BUILD_DIR)/src).
# BusyBox grep has no --include; walk Makefiles with find instead.
self_copy="$(find . -type f -name Makefile -exec grep -nF '$(PKG_BUILD_DIR)/.' {} + 2>/dev/null \
	| grep -v ': *#' || true)"
if [ -n "$self_copy" ]; then
	echo 'Makefile copies $(PKG_BUILD_DIR)/. into the package dir: use a subdirectory such as $(PKG_BUILD_DIR)/src' >&2
	echo "$self_copy" >&2
	exit 1
fi

# v12 config and r13 package removed the hand-maintained force_cn /
# force_abroad split lists, their baseline files, and every seeding path.
# Guard against accidental reintroduction (scripts/ itself is excluded
# because this assertion necessarily mentions the names).
if grep -rqi 'force-cn\|force-abroad\|force_cn\|force_abroad' \
	root htdocs 2>/dev/null; then
	echo "force split lists must stay removed (r13)" >&2
	exit 1
fi

# The rule subscriptions are part of the geo data now, so the separate
# baseline package is gone. Nothing may bring it back: the package directory,
# the seeding paths, the rpcd methods, the LuCI page and the menu entry.
# A baseline that reappears would ship a second copy of the rule data and
# the config would have to read it again.
# The Makefile may still mention the package in a comment that explains why it
# is gone, so only a real dependency line counts.
if grep -rq 'oxidns-rules-baseline\|rules_baseline\|RULES_BASELINE' \
	root htdocs 2>/dev/null; then
	echo "the rules baseline must stay removed (r35)" >&2
	exit 1
fi
if grep -Eq '^[[:space:]]*\+?[^#]*oxidns-rules-baseline' Makefile 2>/dev/null; then
	echo "the rules baseline must not be a dependency any more (r35)" >&2
	exit 1
fi
test ! -e oxidns-rules-baseline || {
	echo "the rules baseline package directory must stay removed (r35)" >&2
	exit 1
}
test ! -e scripts/build-rules-baseline.sh || {
	echo "the rules baseline builder must stay removed (r35)" >&2
	exit 1
}
# The config must not reference a rule file any more: a file-backed provider
# aborts the whole resolver when its file is missing.
if grep -q '/etc/oxidns/rules/cn-domains.txt\|/etc/oxidns/rules/adguard-hostlist.txt' \
	root/usr/share/oxidns/config.full.yaml; then
	echo "the config must not read rule files any more (r35)" >&2
	exit 1
fi
# The CN set and the ad blocking come from the geo data.
grep -q 'geosite_cn' root/usr/share/oxidns/config.full.yaml || {
	echo "the config must use the geosite CN tag (r35)" >&2
	exit 1
}
grep -q 'geosite_ads' root/usr/share/oxidns/config.full.yaml || {
	echo "the config must use the geosite ads tag (r35)" >&2
	exit 1
}
# The LuCI page, the menu entry and the rpcd methods are gone with it.
test ! -e htdocs/luci-static/resources/view/oxidns/parts/rules.js || {
	echo "the rules page must stay removed (r35)" >&2
	exit 1
}
test ! -e htdocs/luci-static/resources/view/oxidns/rules.js || {
	echo "the rules page shim must stay removed (r35)" >&2
	exit 1
}
if grep -q 'oxidns/rules' root/usr/share/luci/menu.d/luci-app-oxidns.json; then
	echo "the rules menu entry must stay removed (r35)" >&2
	exit 1
fi
for method in rules_status rules_check rules_update rules_restore; do
	if grep -q "\"$method\"" root/usr/share/rpcd/acl.d/luci-app-oxidns.json; then
		echo "the $method ACL method must stay removed (r35)" >&2
		exit 1
	fi
done
# The retired baseline also had a scheduled workflow that rebuilt it from the
# two old upstream lists every morning. It referenced the deleted builder and
# package Makefile, so it would fail on every run. The rule data now lives in
# geosite.dat and is published by the geo repository instead.
test ! -e .github/workflows/rules-release.yml || {
	echo "the retired rules-baseline workflow must stay removed (r35)" >&2
	exit 1
}
if grep -rq 'build-rules-baseline\|oxidns-rules-baseline\|rules-v' .github 2>/dev/null; then
	echo "no workflow may rebuild the retired rules baseline (r35)" >&2
	exit 1
fi
# Docs are read by operators and by the next agent; they must not point at the
# removed Rules page or the retired baseline package. Keep this scoped to the
# user-facing files so source comments can still explain the removal.
if grep -nE 'oxidns-rules-baseline|Assets[[:space:]]*->[[:space:]]*Rules|`Rules`|[Rr]ule subscriptions?|规则订阅' \
	README.md README.en.md AGENTS.md 2>/dev/null; then
	echo "documentation must not reference the retired rules baseline or Rules page (r35)" >&2
	exit 1
fi

# [geo via core] Geo data is now downloaded by the core's `download` executor
# and refreshed by a cron job. The LuCI page, rpcd endpoints and shell timer
# must stay gone: leaving any of them behind gives two conflicting writers.
test ! -e root/usr/libexec/oxidns-geo-timer || {
	echo "the retired geo timer must stay removed" >&2
	exit 1
}
test ! -e scripts/test-geo-timer.sh || {
	echo "the retired geo timer test must stay removed" >&2
	exit 1
}
test ! -e scripts/test-geo-latest.sh || {
	echo "the retired geo rpcd test must stay removed" >&2
	exit 1
}
if grep -q 'oxidns-geo-timer' root/etc/init.d/oxidns scripts/build-luci-package.sh; then
	echo "no init/package hook may start the retired geo timer" >&2
	exit 1
fi
if grep -q 'oxidns/geo' root/usr/share/luci/menu.d/luci-app-oxidns.json; then
	echo "the Geo Data menu entry must stay removed" >&2
	exit 1
fi
for method in geo_get geo_save geo_reset geo_download geo_progress; do
	if grep -q "\"$method\"" root/usr/share/rpcd/acl.d/luci-app-oxidns.json ||
	   grep -q "$method)" "$RPCD_SRC"; then
		echo "the $method rpcd method must stay removed" >&2
		exit 1
	fi
done

# The shipped config owns the geo update: latest pointers, no startup fetch
# (a cold boot may have no uplink), staged SHA-256 verification before install,
# and a cron job that reloads the providers afterwards.
CONFIG=root/usr/share/oxidns/config.full.yaml
grep -q 'type: download' "$CONFIG" || {
	echo "the shipped config must use the core download executor" >&2
	exit 1
}
for url in releases/latest/download/geoip.dat releases/latest/download/geoip.dat.sha256sum \
           releases/latest/download/geosite.dat releases/latest/download/geosite.dat.sha256sum; do
	grep -q "$url" "$CONFIG" || {
		echo "the download executor must follow $url" >&2
		exit 1
	}
done
geo_stage_count="$(grep -c 'dir: "/var/lib/oxidns/geo-staging"' "$CONFIG" || true)"
[ "$geo_stage_count" -ge 4 ] || {
	echo "Geo data and both SHA-256 files must be staged before verification" >&2
	exit 1
}
grep -q 'startup_if_missing: false' "$CONFIG" || {
	echo "startup download must stay off so a cold boot cannot abort the core" >&2
	exit 1
}
# the integrity gate must exist, be executable and run between the
# staging download and the provider reloads.
GEO_VERIFY_BIN=root/usr/libexec/oxidns-geo-verify
[ -f "$GEO_VERIFY_BIN" ] && [ -x "$GEO_VERIFY_BIN" ] || {
	echo "the Geo integrity gate $GEO_VERIFY_BIN must be executable" >&2
	exit 1
}
grep -q 'command: "/usr/libexec/oxidns-geo-verify"' "$CONFIG" || {
	echo "the shipped config must wire the Geo integrity gate" >&2
	exit 1
}
grep -q 'schedule: "0 3 \* \* \*"' "$CONFIG" || {
	echo "the geo cron job must run daily at 03:00 local time" >&2
	exit 1
}
geo_job="$(awk '/name: geo_data_update/{f=1} f{print} f&&/reload_geoip/{exit}' "$CONFIG")"
case "$geo_job" in
	*'$geo_download'*'$geo_verify'*'$reload_geosite'*'$reload_geoip'*) ;;
	*)
		echo "the geo cron job must stage, verify, then reload geo providers" >&2
		exit 1
		;;
esac

# Offline behavioural test: a good pair installs atomically, a mismatching
# pair is rejected and leaves the previously installed file untouched.
GEO_TEST_T="$(mktemp -d)"
mkdir -p "$GEO_TEST_T/stage" "$GEO_TEST_T/live"
printf 'verified-geoip' > "$GEO_TEST_T/stage/geoip.dat"
printf 'corrupt-geosite' > "$GEO_TEST_T/stage/geosite.dat"
printf '%s  geoip.dat\n' "$(sha256sum "$GEO_TEST_T/stage/geoip.dat" | awk '{ print $1 }')" > \
	"$GEO_TEST_T/stage/geoip.dat.sha256sum"
printf '%s  geosite.dat\n' "$(sha256sum "$GEO_TEST_T/stage/geosite.dat" | awk '{ print $1 }')" > \
	"$GEO_TEST_T/stage/geosite.dat.sha256sum"
printf 'previous-good' > "$GEO_TEST_T/live/geoip.dat"
printf 'previous-geosite' > "$GEO_TEST_T/live/geosite.dat"
printf 'deadbeef' > "$GEO_TEST_T/stage/geosite.dat"   # invalidate the staged payload
if OXIDNS_GEO_STAGING_DIR="$GEO_TEST_T/stage" OXIDNS_GEO_LIVE_DIR="$GEO_TEST_T/live" \
	sh "$GEO_VERIFY_BIN" >/dev/null 2>&1; then
	echo "the Geo integrity gate must reject a checksum mismatch" >&2
	exit 1
fi
[ "$(cat "$GEO_TEST_T/live/geoip.dat")" = "verified-geoip" ] || {
	echo "the Geo integrity gate must install verified data" >&2
	exit 1
}
[ "$(cat "$GEO_TEST_T/live/geosite.dat")" = "previous-geosite" ] || {
	echo "the Geo integrity gate must keep the old file on mismatch" >&2
	exit 1
}
if find "$GEO_TEST_T/live" -name '*.tmp.*' | grep -q .; then
	echo "the Geo integrity gate left temporary files behind" >&2
	exit 1
fi
printf '%s  geosite.dat\n' "$(sha256sum "$GEO_TEST_T/stage/geosite.dat" | awk '{ print $1 }')" > \
	"$GEO_TEST_T/stage/geosite.dat.sha256sum"
OXIDNS_GEO_STAGING_DIR="$GEO_TEST_T/stage" OXIDNS_GEO_LIVE_DIR="$GEO_TEST_T/live" \
	sh "$GEO_VERIFY_BIN" >/dev/null 2>&1 || {
	echo "the Geo integrity gate must install a corrected pair" >&2
	exit 1
}
[ "$(cat "$GEO_TEST_T/live/geosite.dat")" = "deadbeef" ] || {
	echo "the Geo integrity gate did not install the corrected geosite data" >&2
	exit 1
}
echo "ok   Geo data SHA-256 integrity gate"
# AGENTS.md must describe the same upstream-published .sha256sum integrity gate
# as config.full.yaml + oxidns-geo-verify, not a stale "no SHA-256 pin" claim.
if grep -qF 'no SHA-256 pin' AGENTS.md; then
	echo "AGENTS.md must not claim Geo data has no SHA-256 verification" >&2
	exit 1
fi
grep -qF 'oxidns-geo-verify' AGENTS.md || {
	echo "AGENTS.md must document the oxidns-geo-verify integrity gate" >&2
	exit 1
}

# [packaging] apk protects /etc/init.d/* as .apk-new on upgrade; postinst takes
# over the new script and must continue remaining steps if the move fails.
grep -q '/etc/init.d/oxidns.apk-new' Makefile || {
	echo "postinst must take over the protected init script" >&2
	exit 1
}
if grep -nF 'mv -f /etc/init.d/oxidns.apk-new' Makefile | grep -q 'exit 0'; then
	echo "postinst apk-new move failure must not skip remaining installation steps with exit 0" >&2
	exit 1
fi

# DNS hijack and the Ace editor must stay wired: consolidated
# tabs + ACL methods + rpcd emitters + frontend panels. A missing piece leaves
# a dead tab or a page whose buttons all fail. DNS hijack belongs under
# Configuration now; Runtime stays read-only status.
grep -q 'parts.hijack' htdocs/luci-static/resources/view/oxidns/config.js
if grep -q 'parts.hijack' htdocs/luci-static/resources/view/oxidns/overview.js; then
	echo "DNS hijack must not be nested under Runtime" >&2
	exit 1
fi
if grep -q 'parts.geo' htdocs/luci-static/resources/view/oxidns/data.js; then
	echo "the Assets page must not load the retired geo panel" >&2
	exit 1
fi
# Every render() of a consolidated view installs a hashchange listener. Without
# removing the previous one, re-rendering leaks listeners bound to dead panes.
grep -q "removeEventListener('hashchange'" htdocs/luci-static/resources/view/oxidns/tabs.js
test -s htdocs/luci-static/resources/view/oxidns/parts/hijack.js
for method in hijack_get hijack_save; do
	grep -q "\"$method\"" root/usr/share/rpcd/acl.d/luci-app-oxidns.json
	grep -q "$method)" "$RPCD_SRC"
done
for view in hijack core; do
	test -s "htdocs/luci-static/resources/view/oxidns/parts/$view.js"
done

# Version consistency: Makefile, CHANGELOG's newest entry and the release tag
# namespace must agree.
ROOT_VERSION="$(sed -n 's/^PKG_VERSION:=//p' Makefile | head -n 1)"
ROOT_RELEASE="$(sed -n 's/^PKG_RELEASE:=//p' Makefile | head -n 1)"
[ -n "$ROOT_VERSION" ] && [ -n "$ROOT_RELEASE" ] || {
	echo "cannot read PKG_VERSION/PKG_RELEASE from Makefile" >&2
	exit 1
}
printf '%s' "$ROOT_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || {
	echo "PKG_VERSION must be a single semver (X.Y.Z)" >&2; exit 1;
}
CHANGELOG_VERSION="$(sed -n 's/^## \[\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)\].*/\1/p' CHANGELOG.md | head -n 1)"
[ "$CHANGELOG_VERSION" = "$ROOT_VERSION" ] || {
	echo "CHANGELOG.md newest version ($CHANGELOG_VERSION) != PKG_VERSION ($ROOT_VERSION)" >&2
	exit 1
}
# All workflow assertions below read THIS repo's .github/workflows/*.yml.
# The buddycompile snapshot strips .github/ deliberately (pin-sources.py
# ALWAYS_SKIP), so skip loudly there instead of failing on absent files.
if [ "$HAVE_WORKFLOWS" = 1 ]; then
	grep -qF 'tag="v$VERSION"' .github/workflows/standalone-release.yml || {
		echo "release workflow must tag vX.Y.Z (single namespace)" >&2; exit 1;
	}
	if grep -qE "^[[:space:]]+tags:" .github/workflows/release.yml; then
		echo "release.yml must not trigger on tag pushes (collides with standalone-release.yml)" >&2
		exit 1
	fi
	# Manual release must publish ONE lineage per tag, never a mix of source-built
	# quick packages and buddycompile firmware-built apks, and must reject a stale
	# rolling buddy-latest that does not match the requested version.
	RELEASE_WF=".github/workflows/release.yml"
	if grep -Eq 'cp apks/\*\.apk|cp "\$\{quick_files\[@\]\}"' "$RELEASE_WF"; then
		echo "release.yml must not merge quick and buddy lineages in one dist" >&2
		exit 1
	fi
	for pat in "type: choice" "default: 'source'" \
		"steps.version.outputs.provenance == 'source'" \
		"steps.version.outputs.provenance == 'buddy'" \
		'expected="luci-app-oxidns-${pkg_version}-"' \
		'[ "$apk_count" != "$sum_count" ]'; do
		grep -Fq -- "$pat" "$RELEASE_WF" || {
			echo "release.yml missing single-lineage guard: $pat" >&2
			exit 1
		}
	done
	if command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' 2>/dev/null; then
		for wf in .github/workflows/*.yml; do
			python3 -c 'import sys, yaml; yaml.safe_load(open(sys.argv[1], encoding="utf-8"))' "$wf" || {
				echo "invalid workflow YAML: $wf" >&2
				exit 1
			}
		done
	fi

	# [workflow hardening] every action must be pinned to a full 40-hex SHA with a
	# trailing '# vX' comment, every job must declare a timeout, and the default
	# GITHUB_TOKEN must be read-only (write scopes are granted per publish job).
	for workflow in .github/workflows/*.yml; do
		if grep -E '^[[:space:]]+uses: ' "$workflow" | grep -vE '@[0-9a-f]{40} # v[0-9]+(\.[0-9]+)*$'; then
			echo "$workflow has an unpinned action (need a full SHA + '# vX' comment)" >&2
			exit 1
		fi
		jobs_count="$(awk '/^jobs:$/{f=1;next} f && /^  [a-z][a-z0-9-]*:$/{c++} END{print c+0}' "$workflow")"
		timeouts_count="$(grep -Ec '^    timeout-minutes:' "$workflow")"
		[ "$jobs_count" -eq "$timeouts_count" ] || {
			echo "$workflow: $jobs_count jobs but $timeouts_count timeout-minutes" >&2
			exit 1
		}
		grep -q '^permissions:$' "$workflow" || {
			echo "$workflow missing top-level permissions" >&2
			exit 1
		}
	done
else
	echo "skip .github workflow assertions (workflows are not vendored here)"
fi
root_version_re="$(printf '%s' "$ROOT_VERSION" | sed 's/\./\\./g')"
for readme in README.md README.en.md; do
	grep -Eq "build-luci-package\.sh[[:space:]]+${root_version_re}([[:space:]]|$)" "$readme" || {
		echo "$readme quick-packaging example must use PKG_VERSION=$ROOT_VERSION" >&2
		exit 1
	}
	grep -q 'sha256sum -c' "$readme" || {
		echo "$readme must show checksum-verified downloads" >&2
		exit 1
	}
done

# [licenses] core carries the upstream license, rules use a valid SPDX
# expression, and the vendored Ace BSD-3-Clause license ships in metadata.
grep -q '^PKG_LICENSE_FILES:=LICENSE' oxidns-core/Makefile || {
	echo "oxidns-core/Makefile must declare PKG_LICENSE_FILES for upstream LICENSE" >&2
	exit 1
}
grep -q 'oxidns-ace/LICENSE' Makefile || {
	echo "root Makefile must declare the vendored Ace BSD-3-Clause license" >&2
	exit 1
}
grep -q 'BSD-3-Clause' Makefile || {
	echo "root Makefile must declare BSD-3-Clause for vendored Ace" >&2
	exit 1
}

# [targets] Buildroot mapping and runtime targets.json must not drift; the
# Makefile's TARGET MAP comment is the cross-check source.
if [ "$HAVE_NODE" = 1 ]; then
node <<'NODE'
const fs = require('fs');
const mk = fs.readFileSync('oxidns-core/Makefile', 'utf8');
const data = JSON.parse(fs.readFileSync('root/usr/share/oxidns/targets.json', 'utf8'));
const known = new Set(data.targets.map((t) => t.rust_target));
const rows = [...mk.matchAll(/^#\s+(x86_64|aarch64|i386|arm \([^)]*\))\s+->\s+(\S+)/gm)];
if (rows.length !== 5)
	throw new Error(`oxidns-core TARGET MAP has ${rows.length} rows, expected 5`);
for (const [, arch, target] of rows) {
	if (!known.has(target))
		throw new Error(`Makefile mapping ${arch} -> ${target} missing from targets.json`);
}
if (!mk.includes('CONFIG_SOFTFLOAT'))
	throw new Error('soft-float ARM must be excluded from the hard-float core build');

// A-21: targets.json separates "runtime detectable" from "published release".
// Entries without supported_release are published and must match the pins
// manifest one-to-one; runtime-only entries must be explicitly marked false.
const pins = JSON.parse(fs.readFileSync('root/usr/share/oxidns/runtime-pins.json', 'utf8'));
const pinned = new Set(Object.values(pins.core.targets).map((t) => t.rust_target));
for (const t of data.targets) {
	const published = t.supported_release !== false;
	if (published && !pinned.has(t.rust_target))
		throw new Error(`targets.json marks ${t.rust_target} publishable but runtime-pins.json has no pin`);
	if (!published && pinned.has(t.rust_target))
		throw new Error(`targets.json marks ${t.rust_target} unsupported but it is pinned/buildable`);
}
for (const rt of pinned) {
	if (!data.targets.some((t) => t.rust_target === rt && t.supported_release !== false))
		throw new Error(`runtime-pins.json target ${rt} is missing from targets.json as a published target`);
}

// package.mk calls Download/default whenever PKG_SOURCE_URL is non-empty,
// but FILE comes from PKG_SOURCE which is only set for a recognised ARCH.
// An unconditional URL breaks feed index generation (ARCH is undefined then).
const guard = mk.match(/ifneq \(\$\(OXIDNS_PKG_HASH\),skip\)([\s\S]*?)^endif/m);
if (!guard || !/PKG_SOURCE_URL:=/.test(guard[1]))
	throw new Error('PKG_SOURCE_URL must be inside the OXIDNS_PKG_HASH guard');
if (/^PKG_SOURCE_URL:=/m.test(mk.replace(guard[0], '')))
	throw new Error('PKG_SOURCE_URL must not be declared outside the OXIDNS_PKG_HASH guard');
NODE
fi

# [poll] LuCI poll.start() runs step() immediately on add(). A refresh callback
# that unregisters itself while detach-checking kills the loop before the view
# is ever inserted; registration must also wait for the post-mount setTimeout.
# Tabbed panels must additionally stop polling when their tab becomes inactive.
if [ "$HAVE_NODE" = 1 ]; then
node <<'NODE'
const fs = require('fs');
const base = 'htdocs/luci-static/resources/view/oxidns';

function noSelfDestruct(src, name) {
	if (/if \(!isAttached\(viewRoot\)\) \{\s*\n\s*unregisterPoll\(\);/.test(src))
		throw new Error(`${name}: refresh must not unregisterPoll() while detached`);
}

function blocksAfter(src, headerRe) {
	const blocks = [];
	const re = new RegExp(headerRe.source, 'g');
	let match;
	while ((match = re.exec(src))) {
		const rest = src.slice(match.index);
		const endRel = rest.search(/\n\s*\}/);
		if (endRel >= 0)
			blocks.push({ start: match.index, end: match.index + endRel + 1 });
	}
	return blocks;
}

function withinAny(idx, blocks) {
	return blocks.some(b => idx > b.start && idx < b.end);
}

function addIndex(src, name) {
	const idx = src.search(/^\s*poll\.add\(/m);
	if (idx < 0)
		throw new Error(`${name}: poll.add() not found`);
	return idx;
}

/* Standalone views register poll directly inside the post-mount setTimeout. */
function assertPostMountPoll(src, name, guard) {
	noSelfDestruct(src, name);
	if (!src.includes(guard))
		throw new Error(`${name}: missing ${guard}`);
	if (!withinAny(addIndex(src, name), blocksAfter(src, /window\.setTimeout\(function\(\)\s*\{/)))
		throw new Error(`${name}: poll.add() must be inside the post-mount setTimeout`);
}

/* Tabbed panels register in startPolling(), which the post-mount setTimeout
 * calls and the cbi-tab-active handler calls again after a tab switch. */
function assertTabbedPoll(src, name) {
	noSelfDestruct(src, name);
	if (!src.includes('tabs.isActive(viewRoot)'))
		throw new Error(`${name}: missing tabs.isActive(viewRoot)`);
	if (!withinAny(addIndex(src, name), blocksAfter(src, /function startPolling\(\)\s*\{/)))
		throw new Error(`${name}: poll.add() must live inside startPolling()`);

	const mount = blocksAfter(src, /window\.setTimeout\(function\(\)\s*\{/)
		.find(b => src.slice(b.start, b.end).includes('startPolling()'));
	if (!mount)
		throw new Error(`${name}: startPolling() must run from the post-mount setTimeout`);

	if (!/watchActivation\(/.test(src) || !/stopPolling\(/.test(src))
		throw new Error(`${name}: tabbed panels must stop polling on cbi-tab-inactive`);
}

assertPostMountPoll(fs.readFileSync(`${base}/logs.js`, 'utf8'), 'logs.js',
	'isAttached(viewRoot)');

for (const name of ['parts/hijack', 'parts/overview'])
	assertTabbedPoll(fs.readFileSync(`${base}/${name}.js`, 'utf8'), `${name}.js`);

for (const name of ['parts/core']) {
	const src = fs.readFileSync(`${base}/${name}.js`, 'utf8');
	if (!/watchActivation\(/.test(src))
		throw new Error(`${name}.js: progress polling must pause on cbi-tab-inactive`);
}

const tabs = fs.readFileSync(`${base}/tabs.js`, 'utf8');
if (!/cbi-tab-inactive/.test(tabs) || !/watchActivation/.test(tabs))
	throw new Error('tabs.js must dispatch cbi-tab-inactive and expose watchActivation()');

/* Shared lifecycle helper: no panel may duplicate the cleanup framework. */
const lifecycle = fs.readFileSync(`${base}/lifecycle.js`, 'utf8');
if (!/return\s+baseclass\.extend\(\{/.test(lifecycle))
	throw new Error('lifecycle.js must return baseclass.extend()');
for (const name of ['logs', 'parts/config', 'parts/core', 'parts/hijack', 'parts/overview']) {
	const src = fs.readFileSync(`${base}/${name}.js`, 'utf8');
	if (!src.includes("'require view.oxidns.lifecycle as lifecycle';"))
		throw new Error(`${name}.js: missing shared lifecycle module`);
	if (/var (cleanupTasks|viewObserver)\s*=/.test(src))
		throw new Error(`${name}.js: duplicated cleanup framework`);
}

/* Every JS module under view/ is loaded through LuCI.require(), whose loader
 * rejects any factory not returning a Class subclass constructor with
 * "<name> factory yields invalid constructor" (seen on OpenWrt 25.12 LuCI).
 * Guard all view modules, including the tabs helper, against plain object
 * literals. */
for (const file of fs.readdirSync(base).filter(f => f.endsWith('.js'))) {
	const src = fs.readFileSync(`${base}/${file}`, 'utf8');
	if (/^return\s*\{/m.test(src))
		throw new Error(`${file}: LuCI factory must return view.extend()/baseclass.extend(), not a plain object`);
}
if (!/return\s+baseclass\.extend\(\{/.test(tabs))
	throw new Error('tabs.js must return baseclass.extend() so Class.isSubclass() accepts it');
for (const file of fs.readdirSync(`${base}/parts`).filter(f => f.endsWith('.js'))) {
	const src = fs.readFileSync(`${base}/parts/${file}`, 'utf8');
	if (/^return\s*\{/m.test(src))
		throw new Error(`parts/${file}: LuCI factory must return baseclass.extend(), not a plain object`);
}

let rejected = false;
try {
	assertPostMountPoll(
		'function render() { isAttached(viewRoot); poll.add(fn, 5); return map; }',
		'negative fixture', 'isAttached(viewRoot)');
}
catch (e) {
	rejected = true;
}
if (!rejected)
	throw new Error('poll validator accepted add() outside post-mount setTimeout');
NODE
fi


# [cross-agent contracts] Guards for fixes owned by other agents. Patterns
# are deliberately tolerant of quoting/formatting changes.
settings_save_emissions="$(grep -c '"settings_save":{' "$RPCD_SRC" || true)"
if [ "${settings_save_emissions:-0}" -gt 1 ]; then
	echo "rpcd list emits settings_save more than once" >&2
	exit 1
fi
if ! awk '/^valid_upload_path\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -Eq '(\.\.|path_has_parent_ref)'; then
	echo "valid_upload_path must reject parent directory references" >&2
	exit 1
fi
if ! grep -q 'mktemp' root/usr/libexec/oxidns-prewarm; then
	echo "prewarmer must use mktemp for its temporary files" >&2
	exit 1
fi
grep -q 'run_with_core_lock' "$RPCD_SRC" || {
	echo "core write paths must hold the shared lock" >&2
	exit 1
}
grep -q 'rollback' "$RPCD_SRC" || {
	echo "write paths need a rollback path on failure" >&2
	exit 1
}

# [runtime trust root] pin manifest must be well-formed and self-consistent
# with the build-time hashes; rpcd must fail closed when no pin is present.
if [ "$HAVE_NODE" = 1 ]; then
node <<'NODE'
const fs = require('fs');
const pins = JSON.parse(fs.readFileSync('root/usr/share/oxidns/runtime-pins.json', 'utf8'));
const sha = /^[0-9a-f]{64}$/;
if (pins.format !== 2)
  throw new Error('runtime-pins.json must use format 2 (per-target core pins)');
for (const key of ['geoip', 'geosite']) {
  if (!pins[key] || !/^v?[0-9][0-9A-Za-z.\-_]*$/.test(String(pins[key].tag)))
    throw new Error(`${key}.tag missing or invalid`);
  if (!sha.test(pins[key].sha256))
    throw new Error(`${key}.sha256 must be 64 lowercase hex`);
}
// Domain rules are a data channel and must never be pinned to the firmware:
// they live in geosite.dat, which follows the newest published release. A
// pinned rules tag would freeze the data until the whole firmware is rebuilt.
if (pins.rules)
  throw new Error('runtime-pins.json must not pin rules; the channel follows the newest published release');
const core = pins.core;
if (!core || !/^v?[0-9][0-9A-Za-z.\-_]*$/.test(String(core.tag)))
  throw new Error('core.tag missing or invalid');
if (!core.targets || typeof core.targets !== 'object')
  throw new Error('core.targets must map each architecture to its pin');
const expected = ['x86_64', 'aarch64', 'i386', 'armv7', 'armv6'];
const keys = Object.keys(core.targets).sort();
if (JSON.stringify(keys) !== JSON.stringify(expected.slice().sort()))
  throw new Error(`core.targets keys must be exactly ${expected.join(',')}; got ${keys.join(',')}`);
// Makefile is the build-time source of truth: each released target maps to
// its release archive hash. Check both directions so a target added to one
// side cannot silently lack a pin or carry a stale hash.
const coreMk = fs.readFileSync('oxidns-core/Makefile', 'utf8');
const mkPairs = {};
for (const m of coreMk.matchAll(/OXIDNS_RUST_TARGET:=([a-z0-9_-]+)\n\s*OXIDNS_PKG_HASH:=([0-9a-f]{64})/g))
  mkPairs[m[1]] = m[2];
if (Object.keys(mkPairs).length !== expected.length)
  throw new Error(`expected ${expected.length} buildable targets in oxidns-core/Makefile; found ${Object.keys(mkPairs).length}`);
const seen = new Set();
for (const key of expected) {
  const entry = core.targets[key];
  if (!entry || typeof entry !== 'object')
    throw new Error(`core.targets.${key} missing`);
  if (typeof entry.rust_target !== 'string' || !entry.rust_target)
    throw new Error(`core.targets.${key}.rust_target missing`);
  if (seen.has(entry.rust_target))
    throw new Error(`core.targets.${key}.rust_target duplicated: ${entry.rust_target}`);
  seen.add(entry.rust_target);
  if (!sha.test(entry.sha256))
    throw new Error(`core.targets.${key}.sha256 must be 64 lowercase hex`);
  if (mkPairs[entry.rust_target] !== entry.sha256)
    throw new Error(`core.targets.${key}.sha256 does not match oxidns-core/Makefile hash for ${entry.rust_target}`);
  if (entry.binary_sha256 !== undefined && !sha.test(entry.binary_sha256))
    throw new Error(`core.targets.${key}.binary_sha256 must be 64 lowercase hex`);
}
for (const rustTarget of Object.keys(mkPairs)) {
  if (!seen.has(rustTarget))
    throw new Error(`oxidns-core/Makefile target ${rustTarget} has no entry in runtime-pins.json`);
}
if (!sha.test(core.targets.x86_64.binary_sha256 || ''))
  throw new Error('core.targets.x86_64.binary_sha256 must be 64 lowercase hex');
if ('sha256' in core || 'binary_sha256' in core)
  throw new Error('core.sha256/binary_sha256 moved under core.targets in format 2');
NODE
fi
# [core upload trust root] All five published targets have an archive pin;
# binary_sha256 is optional (currently x86_64 only). The upload path must
# therefore accept an exact pinned archive on every published target while
# failing closed for raw binaries without a binary pin and for unpinned
# architectures. README must not promise unreachable MIPS/armv5 uploads.
if grep -q '上传适配内核\|upload a suitable core' README.md README.en.md; then
	echo "README must not promise core uploads on architectures without a pin" >&2
	exit 1
fi
# The upload trust root is EITHER the archive sha256 OR the binary_sha256;
# README must not claim both digests are required at once.
if grep -q 'sha256 与 binary_sha256\|sha256 and binary_sha256' README.md README.en.md; then
	echo "README must describe the archive/binary pin as alternatives, not both" >&2
	exit 1
fi
# no-jsonfilter fallback: input_value() must decode JSON string escapes.
IV_T="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-input-value.XXXXXX")" || exit 1
awk '/^decode_json_escapes\(\)/{f=1} f{print} f&&/^}/{exit}' "$RPCD_LIB_DIR/10-config.sh" > "$IV_T/lib.sh"
awk '/^input_value\(\)/{f=1} f{print} f&&/^}/{exit}' "$RPCD_LIB_DIR/10-config.sh" >> "$IV_T/lib.sh"
IV_GOT="$(PATH="/usr/bin:/bin" sh -c '. "$1"; input_value content "$2"' \
	sh "$IV_T/lib.sh" '{"content":"line1\nline2\t\"q\"\\slash \u4e2d\u6587"}' 2>/dev/null)" || IV_GOT=''
IV_WANT="$(printf 'line1\nline2\t"q"\\slash 中文')"
rm -rf "$IV_T"
[ "$IV_GOT" = "$IV_WANT" ] || {
	echo "input_value: no-jsonfilter fallback must decode JSON escapes" >&2
	exit 1
}
if [ "$HAVE_NODE" = 1 ]; then
PIN_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oxidns-upload-pin.XXXXXX")" || exit 1
PIN_TEST_RC=0
FAKE_BIN_PATH="$PIN_TEST_DIR/bin" FAKE_ARCH_PATH="$PIN_TEST_DIR/archive" \
PIN_TEST_DIR="$PIN_TEST_DIR" sh -eu -c '
RUNTIME_PINS_FILE=root/usr/share/oxidns/runtime-pins.json
export RUNTIME_PINS_FILE
set +u
. root/usr/libexec/rpcd/oxidns-lib/00-common.sh
. root/usr/libexec/rpcd/oxidns-lib/20-core.sh
set -u
syslog_service_event() { :; }
runtime_pin_get() {
	node -e "
		const fs=require(\"fs\");
		const p=JSON.parse(fs.readFileSync(process.env.RUNTIME_PINS_FILE,\"utf8\"));
		let v=p;
		for (const k of process.argv[1].replace(/^@\\./,\"\").split(\".\")) v = v && v[k];
		if (v===undefined || v===null || typeof v===\"object\") process.exit(1);
		process.stdout.write(String(v));
	" "$1"
}
sha256_file() {
	if [ "$1" = "$FAKE_BIN_PATH" ]; then printf "%s\n" "$FAKE_BIN_SHA"
	else printf "%s\n" "$FAKE_ARCH_SHA"; fi
}
valid_upload_path() { [ -f "$1" ]; }
detect_rust_target() { printf "%s\n" "$FAKE_TARGET"; }
: > "$FAKE_BIN_PATH"; : > "$FAKE_ARCH_PATH"
expect() {
	label="$1"; want="$2"; shift 2
	if validate_uploaded_core_pin "$@"; then got=0; else got=1; fi
	if [ "$got" != "$want" ]; then
		echo "upload pin regression failed: $label (want=$want got=$got)" >&2
		exit 1
	fi
}
X86_BIN="$(node -e "console.log(require(\"./$RUNTIME_PINS_FILE\").core.targets.x86_64.binary_sha256)")"
ARM_ARCH="$(node -e "console.log(require(\"./$RUNTIME_PINS_FILE\").core.targets.aarch64.sha256)")"
OTHER="$(node -e "console.log(String.fromCharCode(97).repeat(64))")"
FAKE_TARGET=x86_64-unknown-linux-musl FAKE_BIN_SHA="$X86_BIN" FAKE_ARCH_SHA="$OTHER" \
	expect "x86_64 binary pin" 0 "$FAKE_BIN_PATH" "$FAKE_ARCH_PATH" archive
FAKE_TARGET=aarch64-unknown-linux-musl FAKE_BIN_SHA="$OTHER" FAKE_ARCH_SHA="$ARM_ARCH" \
	expect "aarch64 pinned archive" 0 "$FAKE_BIN_PATH" "$FAKE_ARCH_PATH" archive
FAKE_TARGET=aarch64-unknown-linux-musl FAKE_BIN_SHA="$OTHER" FAKE_ARCH_SHA="$ARM_ARCH" \
	expect "aarch64 raw binary without binary pin" 1 "$FAKE_BIN_PATH" "" binary
FAKE_TARGET=aarch64-unknown-linux-musl FAKE_BIN_SHA="$OTHER" FAKE_ARCH_SHA="$OTHER" \
	expect "aarch64 mismatched archive" 1 "$FAKE_BIN_PATH" "$FAKE_ARCH_PATH" archive
FAKE_TARGET=mips-unknown-linux-musl FAKE_BIN_SHA="$OTHER" FAKE_ARCH_SHA="$ARM_ARCH" \
	expect "unpinned architecture" 1 "$FAKE_BIN_PATH" "$FAKE_ARCH_PATH" archive
echo "core upload pin matrix: ok"
' || PIN_TEST_RC=1
rm -rf "$PIN_TEST_DIR"
[ "$PIN_TEST_RC" -eq 0 ] || exit 1
fi
# [geo follows releases/latest] Geo data is a data channel, not an executable.
# The shipped config uses GitHub's /releases/latest/download/ pointers: GitHub
# redirects them to the newest published release at fetch time. There is no
# release-API lookup, no dated tag and no SHA-256 pin. The core executor
# replaces the target only after a successful fetch, so a failed download
# leaves the previous file in place.
if grep -Eq 'releases/download/20[0-9]{10}/' "$CONFIG"; then
	echo "geo downloads must not be pinned to a dated release tag" >&2
	exit 1
fi
# Geo integrity is provided solely by geo_download + oxidns-geo-verify.
for dead in geo_resolve_latest geo_apply_latest GEO_LATEST_IP_SHA256 \
	GEO_LATEST_SITE_SHA256 GEOIP_SHA256 GEOSITE_SHA256 \
	GEO_MIN_BYTES 'has no valid SHA-256 digest' 'custom GeoIP URL requires'; do
	if grep -q "$dead" "$RPCD_SRC" "$CONFIG"; then
		echo "unsupported geo machinery must stay absent: $dead" >&2
		exit 1
	fi
done
if ! grep -q 'release_pin_required' "$RPCD_SRC"; then
	echo "runtime updates must fail closed when no pin is available" >&2
	exit 1
fi
# A-21: unsupported architectures must fail before requesting a non-existent asset.
grep -q 'rust_target_is_published' "$RPCD_SRC" || {
	echo "release install/update must reject unpublished architectures early" >&2
	exit 1
}
# A-13: credential temp files need signal/exit cleanup; warm-keeper keeps its
# auth file in the private state dir when possible.
grep -qF "trap 'api_cleanup' EXIT" root/usr/libexec/oxidns-warm-keeper || {
	echo "warm-keeper must clean up its credential temp file on exit" >&2
	exit 1
}
grep -q 'CORE_API_CLEANUP_FILES' "$RPCD_SRC" || {
	echo "core_api_reload must trap-clean its credential temp files" >&2
	exit 1
}
grep -q 'MCH_AUTH' "$RPCD_SRC" || {
	echo "metrics_core_http must trap-clean its credential temp file" >&2
	exit 1
}
# A-19: sysupgrade persistence works even without a pre-existing conf, and an
# upgrade that changes the init script restarts the service once.
# A-20 (apk): oxidns-core is the sole buildroot owner of the shared helper.
# luci.mk copies root/* into luci-app-oxidns, so keeping the helper in root/
# would make both packages declare the same file and fail apk's file-conflict
# check during make package/install. Both postinsts call the helper; only
# oxidns-core installs it.
PI_HELPER='oxidns-core/root/usr/libexec/oxidns-postinst-init'
[ -f "$PI_HELPER" ] || {
	echo "shared postinst helper must live under oxidns-core/root/: $PI_HELPER" >&2
	exit 1
}
[ ! -e root/usr/libexec/oxidns-postinst-init ] || {
	echo "root/usr/libexec/oxidns-postinst-init must not exist: luci.mk would ship it in luci-app-oxidns and collide with oxidns-core under apk" >&2
	exit 1
}
grep -q '/lib/upgrade/keep.d/luci-app-oxidns' "$PI_HELPER" || {
	echo "shared postinst helper must register sysupgrade keep.d entries" >&2
	exit 1
}
if [ "$(grep -hcF '[ -x /usr/libexec/oxidns-postinst-init ] && /usr/libexec/oxidns-postinst-init' Makefile oxidns-core/Makefile | awk '{s+=$1} END {print s}')" -ne 2 ]; then
	echo "both postinst scripts must call oxidns-postinst-init" >&2
	exit 1
fi
if [ "$(grep -cF '$(1)/usr/libexec/oxidns-postinst-init' Makefile oxidns-core/Makefile | awk -F: '{s+=$2} END {print s}')" -ne 1 ]; then
	echo "only oxidns-core may install oxidns-postinst-init" >&2
	exit 1
fi
# oxidns-core/Makefile runs with CURDIR=oxidns-core; resolve the install source
# relative to it so buildroot cannot fail with "install: cannot stat".
PI_INSTALL_LINE="$(grep -F '$(INSTALL_BIN)' oxidns-core/Makefile | grep -F '$(1)/usr/libexec/oxidns-postinst-init' | head -1)"
PI_INSTALL_SRC="$(printf '%s' "$PI_INSTALL_LINE" | sed -n 's/^.*\$(INSTALL_BIN)[[:space:]]*\([^[:space:]]*\)[[:space:]].*/\1/p')"
PI_INSTALL_PATH="$(printf '%s' "$PI_INSTALL_SRC" | sed 's|\$(CURDIR)|oxidns-core|')"
[ -n "$PI_INSTALL_SRC" ] && [ -f "$PI_INSTALL_PATH" ] || {
	echo "oxidns-core/Makefile postinst-init install source does not exist: $PI_INSTALL_SRC" >&2
	exit 1
}
grep -qF "$PI_HELPER" scripts/build-luci-package.sh || {
	echo "standalone quick package must copy the shared postinst helper from oxidns-core/root/" >&2
	exit 1
}
for STEP in '/usr/lib/lua/luci/i18n/oxidns.ru.lmo' \
	'/etc/uci-defaults/luci-i18n-oxidns-ru' \
	'uci -q delete luci.languages.ru'; do
	grep -qF "$STEP" "$PI_HELPER" || {
		echo "postinst must remove non-shipped language packs: $STEP" >&2
		exit 1
	}
done
grep -q '/lib/upgrade/keep.d/luci-app-oxidns' Makefile || {
	echo "postrm must retire the sysupgrade keep.d registration" >&2
	exit 1
}
grep -q '/etc/oxidns/.init-script.sha256' Makefile || {
	echo "postinst/postrm must manage the init script digest" >&2
	exit 1
}
if ! awk '/^default_api_listen\(\) \{/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" | grep -q '127.0.0.1'; then
	echo "API listen fallback must be loopback, not 0.0.0.0" >&2
	exit 1
fi

# [OpenWrt 25.12.6] busybox awk interprets backslashes in gsub() replacement
# strings differently from gawk/mawk. The flow-check JSON encoder escapes one
# character at a time; going back to gsub silently produces invalid JSON and
# four bogus config_save failures that look like a broken backend.
if grep -qE 'gsub\(/' scripts/flow-check-2512.sh; then
	echo "flow-check file_json must not rely on gsub() replacement escapes" >&2
	exit 1
fi
if ! grep -q 'sprintf("%c", 92)' scripts/flow-check-2512.sh; then
	echo "flow-check file_json must build escapes explicitly (25.12 busybox awk)" >&2
	exit 1
fi
if ! grep -q 'oxidns check stub' scripts/run-flow-2512.sh; then
	echo "run-flow must provide a check stub when the rootfs has no OxiDNS core" >&2
	exit 1
fi
# A malformed request body must be reported as invalid_json, not as an empty
# config. jsonfilter returns nothing for broken input, so this distinction has
# to be made explicitly and translated in both catalogs.
grep -q 'json_body_valid' "$RPCD_SRC" || {
	echo "config_save/validate must distinguish malformed JSON from missing content" >&2
	exit 1
}
grep -q 'invalid_json' htdocs/luci-static/resources/view/oxidns/parts/config.js || {
	echo "config panel must translate the invalid_json backend error" >&2
	exit 1
}
grep -q 'The request could not be parsed' po/templates/oxidns.pot || {
	echo "invalid_json message missing from the translation template" >&2
	exit 1
}
grep -q '请求数据无法解析' po/zh_Hans/oxidns.po || {
	echo "invalid_json message missing from the Chinese catalog" >&2
	exit 1
}

# The config file panel must have one action per button: no duplicate
# "restart after saving" checkbox, a confirmed reload when the editor is
# dirty, and a refreshed baseline when the file was saved but applying failed.
CFG_PANEL='htdocs/luci-static/resources/view/oxidns/parts/config.js'
if grep -q 'oxidns-config-restart' "$CFG_PANEL"; then
	echo "config panel still has the duplicate restart checkbox" >&2
	exit 1
fi
for CFG_STEP in 'requestReloadFromDevice' 'result.saved' 'markSaved(result)' \
	'showConflict(mode)' 'saveYaml(false)' 'saveYaml(true)' \
	"saveYaml('reload')" "'Save & Reload'" "'Save & Restart'" \
	"params: [ 'content', 'base_mtime', 'restart', 'reload' ]"; do
	grep -qF "$CFG_STEP" "$CFG_PANEL" || {
		echo "config panel lost step: $CFG_STEP" >&2
		exit 1
	}
done
grep -q 'json_saved_error' "$RPCD_SRC" || {
	echo "config_save must report saved:true when only the apply step failed" >&2
	exit 1
}

# [Live listener status] The DNS hijack page must show real /proc/net listener
# state, not just the saved firewall rule. Fail-closed and both protocols.
RPCD="$RPCD_SRC"
for LISTEN_STEP in 'dns_port_listening_udp()' 'dns_port_listening_tcp()' \
	'OXIDNS_PROC_NET_DIR' '"listening"'; do
	grep -qF "$LISTEN_STEP" "$RPCD" || {
		echo "rpcd lost live-listener step: $LISTEN_STEP" >&2
		exit 1
	}
done
grep -qF 'oxidns-hijack-listener' htdocs/luci-static/resources/view/oxidns/parts/hijack.js || {
	echo "hijack page lost the DNS listener status row" >&2
	exit 1
}
# [Bootstrap-loop warning] validate/save must emit advisory warnings without
# blocking, and the config panel must render them.
for BW_STEP in 'config_bootstrap_warnings()' 'emit_bootstrap_warnings_json()' \
	'"warnings":' 'setWarnings(localizeCoreWarnings(result.warnings))'; do
	if [ "$BW_STEP" = 'setWarnings(localizeCoreWarnings(result.warnings))' ]; then
		grep -qF "$BW_STEP" "$CFG_PANEL" || {
			echo "config panel must render advisory warnings" >&2
			exit 1
		}
	else
		grep -qF "$BW_STEP" "$RPCD" || {
			echo "rpcd lost bootstrap-warning step: $BW_STEP" >&2
			exit 1
		}
	fi
done

# [Audit r45] Structural guards for the six audit findings. These assert the
# shape of the fixes, not runtime behaviour (which needs a live device).
# A2/A3: warnings must be JSON-escaped and must not use a pipe-into-while.
BW_FN="$(sed -n '/^emit_bootstrap_warnings_json()/,/^}/p' "$RPCD")"
printf '%s\n' "$BW_FN" | grep -qF 'json_string "Encrypted upstream host' || {
	echo "bootstrap warnings must JSON-encode the host via json_string" >&2
	exit 1
}
printf '%s\n' "$BW_FN" | grep -qF 'done < "$BW_HOSTS"' || {
	echo "bootstrap warnings must read hosts from a temp file, not a pipe (ash subshell)" >&2
	exit 1
}
if printf '%s\n' "$BW_FN" | grep -qF 'config_bootstrap_warnings "$BW_WARN_FILE" | while'; then
	echo "bootstrap warnings still pipe into a subshell while loop" >&2
	exit 1
fi
# update check must honour the same runtime-pin policy as install.
UC_FN="$(sed -n '/^emit_core_update_check()/,/^}/p' "$RPCD")"
for UC_STEP in 'runtime_pin_policy core' 'disabled_by_pin_policy' \
	'CHECK_RELEASE="$(version_tag "$RUNTIME_PIN_TAG")"' \
	'"update_check":"disabled_by_pin_policy"'; do
	printf '%s\n' "$UC_FN" | grep -qF "$UC_STEP" || {
		echo "update check lost pin-policy step: $UC_STEP" >&2
		exit 1
	}
done
grep -qF "result.update_check === 'disabled_by_pin_policy'" \
	htdocs/luci-static/resources/view/oxidns/parts/core.js || {
	echo "core.js must handle the pin-disabled update check result" >&2
	exit 1
}
# release rollback must restart a previously running service.
RL_FN="$(sed -n '/^install_core_from_release()/,/^}/p' "$RPCD")"
printf '%s\n' "$RL_FN" | grep -qF 'restore_service_after_rollback()' || {
	echo "release install lost the rollback service-restart helper" >&2
	exit 1
}
RL_RESTORES="$(printf '%s\n' "$RL_FN" | grep -c 'restore_core_files || true' || true)"
RL_RESTARTS="$(printf '%s\n' "$RL_FN" | grep -c 'restore_service_after_rollback' || true)"
# one definition + at least two call sites (install/config-check failures)
[ "$RL_RESTARTS" -ge 2 ] || {
	echo "release rollback helper is not called after restore points" >&2
	exit 1
}
# runtime path validators must be independent from deletion allowlists.
for PV_FN in valid_oxidns_data_file valid_oxidns_data_dir; do
	grep -qE "^${PV_FN}\(\)" "$RPCD" || {
		echo "rpcd lost runtime path validator: $PV_FN" >&2
		exit 1
	}
done
CF_FN="$(sed -n '/^valid_config_path_setting()/,/^}/p' "$RPCD")"
WD_FN="$(sed -n '/^valid_working_dir_setting()/,/^}/p' "$RPCD")"
printf '%s\n' "$CF_FN" | grep -qF 'valid_oxidns_data_file' || {
	echo "config path validator must use the independent data-file check" >&2
	exit 1
}
printf '%s\n' "$WD_FN" | grep -qF 'valid_oxidns_data_dir' || {
	echo "working dir validator must use the independent data-dir check" >&2
	exit 1
}
# a single listen parser - api_listen_addr delegates to config_api_listen.
AL_FN="$(sed -n '/^api_listen_addr()/,/^}/p' "$RPCD")"
printf '%s\n' "$AL_FN" | grep -qF 'config_api_listen' || {
	echo "api_listen_addr must reuse config_api_listen (no second parser)" >&2
	exit 1
}
if printf '%s\n' "$AL_FN" | grep -qE "awk '"; then
	echo "api_listen_addr still has its own awk parser" >&2
	exit 1
fi

# [Statistics view] exclusive routing tags include Apple direct; privacy-chain
# Quad9 upstreams fold into the abroad upstream; cache_warm is not double-counted.
METRICS='htdocs/luci-static/resources/view/oxidns/metrics.js'
for STAT_STEP in \
	"tag: 'log_cn_apple_req'" \
	"'quad9_dot_1': 'quad9_dot_abroad'" \
	"'quad9_dot_2': 'quad9_dot_abroad'" \
	"function foldUpstreams(list)" \
	"function svgDonut(slices, centerValue, centerSub)" \
	"abLookup ? abCachePct * num(t.lookup) / abLookup : 0"; do
	grep -qF "$STAT_STEP" "$METRICS" || {
		echo "statistics view lost aggregation step: $STAT_STEP" >&2
		exit 1
	}
done
# Donut stroke classes and layout must exist in the shared stylesheet, scoped
# under the design-system root so the skin cannot leak into the LuCI theme.
STYLES='htdocs/luci-static/resources/view/oxidns/styles.js'
for DONUT_CSS in '.oxidns-ui .metric-donut{' '.oxidns-ui .donut-track{' \
	'.oxidns-ui .donut-seg-3{stroke:var(--ox-warm)}' \
	'.oxidns-ui .donut-center-value{' '.oxidns-ui .region-splits{' \
	'.oxidns-ui .region-footnotes{'; do
	grep -qF "$DONUT_CSS" "$STYLES" || {
		echo "styles.js lost donut CSS: $DONUT_CSS" >&2
		exit 1
	}
done
# Deep observations: fixed 3-column L1/L2/L3 donuts and a balanced 2-column
# pair of table blocks, while cache/health card grids use the full width.
for DEEP_CSS in '.oxidns-ui .ox-ratio-panels{margin-top:12px;grid-template-columns:repeat(3,minmax(0,1fr))}' \
	'.oxidns-ui .ox-deep-grid{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}'; do
	grep -qF "$DEEP_CSS" "$STYLES" || {
		echo "styles.js lost deep-observations layout: $DEEP_CSS" >&2
		exit 1
	}
done
if grep -qF '.oxidns-ui .ox-details>summary' "$STYLES"; then
	echo "styles.js still has a collapsible details wrapper" >&2
	exit 1
fi
# Design tokens and the scope function must be present. Tokens now bind to
# the active LuCI theme (var(--background-color-*)/var(--text-color-*)) instead
# of a fixed dark palette, so OxiDNS pages follow the router theme.
for TOKEN_CSS in '--ox-canvas:var(--background-color-high' \
	'--ox-oxy:' '--ox-warm:' '--ox-mono:' \
	'function scope(node)' 'var STYLES_CSS = ['; do
	grep -qF -- "$TOKEN_CSS" "$STYLES" || {
		echo "styles.js lost design-system token: $TOKEN_CSS" >&2
		exit 1
	}
done
# The shell banner must never overlap the sticky navbar dropdown.
if grep -qF 'margin:-6px -8px 0' "$STYLES" || \
   grep -qF 'background:var(--ox-canvas);border:1px solid var(--ox-line)' "$STYLES"; then
	echo "styles.js regressed to the dark skin / overlapping shell banner" >&2
	exit 1
fi

# Runtime plugin control + server-driven domains views (v1.8.1-perf).
RPCD="$RPCD_SRC"
ACL='root/usr/share/rpcd/acl.d/luci-app-oxidns.json'
for TOKEN in '"plugin_api_get"' '"plugin_api_mutate"' 'emit_plugin_api()' \
	'metrics_core_req()'; do
	grep -qF "$TOKEN" "$RPCD" || { echo "rpcd lost runtime plugin API: $TOKEN" >&2; exit 1; }
done
for METHOD in plugin_api_get plugin_api_mutate; do
	grep -qF "\"$METHOD\"" "$ACL" || { echo "ACL missing $METHOD" >&2; exit 1; }
done
python3 -m json.tool "$ACL" >/dev/null || { echo "ACL JSON invalid" >&2; exit 1; }

PLUGINS_JS='htdocs/luci-static/resources/view/oxidns/parts/plugins.js'
[ -f "$PLUGINS_JS" ] || { echo "missing plugins runtime panel" >&2; exit 1; }
for TOKEN in 'plugin_api_get' 'plugin_api_mutate' 'cron_run' 'rules_clear'; do
	grep -qF "$TOKEN" "$PLUGINS_JS" || { echo "plugins.js missing $TOKEN" >&2; exit 1; }
done
if grep -qF "confirmMutate(_('Flush all cache entries?')" "$PLUGINS_JS"; then
	echo "plugins.js still duplicates the cache-clear action" >&2
	exit 1
fi
if [ "$HAVE_NODE" = 1 ]; then
	for JS in "$METRICS" "$PLUGINS_JS" "$STYLES"; do
		node --check "$JS" || { echo "JS syntax error: $JS" >&2; exit 1; }
	done
fi

# ---- OxiDNS Console: unified application shell contract ----
# The four independent pages are now workspaces inside one product shell.
# Every top-level view must wrap its content in shell.wrap() with the correct
# workspace key, and the shell must expose all four workspaces.
SHELL='htdocs/luci-static/resources/view/oxidns/shell.js'
test -s "$SHELL" || { echo "missing unified shell module" >&2; exit 1; }
for TOK in 'function wrap(active, content)' 'view.oxidns.styles as styles'; do
	grep -qF "$TOK" "$SHELL" || { echo "shell.js missing contract: $TOK" >&2; exit 1; }
done
# The brand bar + global status strip and their status RPC/refresh were
# removed. The shell must stay a plain in-flow container: no duplicate nav,
# no sticky banner that can cover the LuCI navbar dropdown.
for TOK in 'callStatus' 'buildBrand' 'buildStatusStrip' 'refreshStatus' \
	'ox-shell-top' 'ox-shell-footer' 'WORKSPACES'; do
	if grep -qF "$TOK" "$SHELL"; then
		echo "shell.js still contains removed shell chrome: $TOK" >&2
		exit 1
	fi
done
# Each top-level view must be wired into the shell under its own workspace key.
for PAIR in 'overview.js:overview' 'config.js:config' 'logs.js:logs' 'metrics.js:metrics'; do
	FILE="${PAIR%%:*}"; KEY="${PAIR##*:}"
	VIEW="htdocs/luci-static/resources/view/oxidns/$FILE"
	grep -qF "view.oxidns.shell as shell" "$VIEW" || { echo "$FILE not wired to shell" >&2; exit 1; }
	grep -qF "shell.wrap('$KEY'" "$VIEW" || { echo "$FILE missing shell.wrap('$KEY')" >&2; exit 1; }
done
# Shell stays a plain in-flow container pinned to position:static/z-index:auto
# so no OxiDNS layer can become a second sticky navbar over the LuCI menu.
grep -qF '.oxidns-ui .ox-shell{margin:0;position:static !important;z-index:auto !important}' "$STYLES" || {
	echo "styles.js lost the non-sticky shell rule" >&2
	exit 1
}
for DEAD in 'ox-shell-top' 'ox-shell-status' 'ox-shell-footer' 'ox-shell-brand'; do
	if grep -qF "$DEAD" "$STYLES"; then
		echo "styles.js still styles removed shell chrome: $DEAD" >&2
		exit 1
	fi
done
if [ "$HAVE_NODE" = 1 ]; then
	node --check "$SHELL" || { echo "JS syntax error: $SHELL" >&2; exit 1; }
fi

# [high] metrics_query_build must percent-encode each byte. The previous
# implementation fed a character to printf "%02X", which awk coerced to 0 and
# silently produced "%00" for every non-whitelisted byte. Extract the REAL
# function from rpcd and execute it so this guard can never drift from the
# shipped code. Covers space, &, +, /, %, quotes, UTF-8 and opaque cursors.
MQ_FN_TMP="$(mktemp "${TMPDIR:-/tmp}/oxidns-mq-fn.XXXXXX")"
awk '/^metrics_query_build\(\)/{f=1} f{print} f&&/^}/{exit}' \
	"$RPCD_SRC" > "$MQ_FN_TMP"
[ -s "$MQ_FN_TMP" ] || { echo "cannot extract metrics_query_build" >&2; exit 1; }
. "$MQ_FN_TMP"
rm -f "$MQ_FN_TMP"
assert_query() {
	[ "$(metrics_query_build "$1" "$2")" = "$3" ] || {
		echo "metrics_query_build encoding regression: $1=$2 expected '$3', got '$(metrics_query_build "$1" "$2")'" >&2
		exit 1
	}
}
assert_query q 'No Error'            'q=No%20Error'
assert_query q 'a b&c'               'q=a%20b%26c'
assert_query q 'a+b/c%'              'q=a%2Bb%2Fc%25'
assert_query q '"quoted"'            'q=%22quoted%22'
assert_query q '中文'                'q=%E4%B8%AD%E6%96%87'
assert_query cursor '1760000000000:1' 'cursor=1760000000000:1'
assert_query q 'a.b_c-d~e'           'q=a.b_c-d~e'
unset -f assert_query
# ids cap must be explicit, not a silent break past 500.
grep -q 'too_many_ids' "$RPCD_SRC" || {
	echo "cache_delete_filter must reject >500 ids explicitly" >&2; exit 1;
}
# opaque rules cursor must be rejected explicitly, never silently blanked.
grep -q 'invalid_cursor' "$RPCD_SRC" || {
	echo "rules_get must reject invalid cursors explicitly" >&2; exit 1;
}

# [low] listener port is unified on 5335 everywhere: tracked config template,
# prewarm fallback and README examples must not drift back to old 5333.
if grep -q ':5333' root/usr/share/oxidns/config.full.yaml README.md README.en.md; then
	echo "listener port must be 5335 (config template + README)" >&2; exit 1;
fi
grep -q '5335' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml must listen on 5335" >&2; exit 1;
}
grep -q "|| '5335'" htdocs/luci-static/resources/view/oxidns/parts/prewarm.js || {
	echo "prewarm port fallback must be 5335" >&2; exit 1;
}
# Console navigation uses four workspaces; no stale "Insights"/"Assets" hints.
if grep -qE 'Insights|洞察' README.md README.en.md \
	htdocs/luci-static/resources/view/oxidns/parts/plugins.js; then
	echo "stale Insights/Assets navigation hint found" >&2; exit 1;
fi

# [full-review 2026-12] regression guards for the repository-wide audit.
# pending reloads are replayed even when the in-flight response was
# superseded. The final .then must not early-return before clearing busy.
grep -q 'var current = token === state.loadSeq;' htdocs/luci-static/resources/view/oxidns/parts/records.js
# settings_read must never echo the download proxy (it may embed user:pass).
awk '/^emit_settings_read\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC" |
	grep -qF 'json_field_string download_proxy ""'
if awk '/^emit_settings_read\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC" |
	grep -qF 'json_field_string download_proxy "$DOWNLOAD_PROXY"'; then
	echo "settings_read must not echo download_proxy" >&2; exit 1
fi
# quick packages inherit dependencies and postinst from the Makefile.
grep -q 'LUCI_DEPENDS' scripts/build-luci-package.sh
grep -qF 'Depends: $PKG_DEPENDS_IPK' scripts/build-luci-package.sh
grep -q 'define Package\\/luci-app-oxidns\\/postinst' scripts/build-luci-package.sh
# credential passwords reject quotes, backslash and whitespace.
grep -qF '_~!@#$%^&*+=:,./?;{}|<>@-' root/usr/libexec/oxidns-auth
# rpcd must delegate password validation to oxidns-auth instead of keeping a
# second copy of the character-set rule (A-20).
grep -qF 'auth_valid_pass' "$RPCD_SRC"
if grep -qF '_~!@#$%^&*+=:,./?;{}|<>@-' "$RPCD_SRC"; then
	echo "rpcd must not duplicate auth_valid_pass character rules" >&2
	exit 1
fi
# Credential rotation, unified API base URL, repo slug, log path, hijack guard.
grep -q 'credentials_rotate' "$RPCD_SRC"
grep -q 'input_bool apply "\$INPUT"' "$RPCD_SRC" || \
	{ echo "credentials_generate must support atomic apply=true issuance" >&2; exit 1; }
grep -qF "params: ['apply']" htdocs/luci-static/resources/view/oxidns/parts/settings.js || \
	{ echo "settings UI must request atomic credential issuance" >&2; exit 1; }
grep -qF 'function copyViaExecCommand()' htdocs/luci-static/resources/view/oxidns/parts/settings.js || \
	{ echo "credential copy must fall back to execCommand on HTTP pages" >&2; exit 1; }
# Plaintext credentials must not survive dialog dismissal or be mirrored into
# a title attribute; generate/rotate refresh status from credentials_status.
awk '/^function hide\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	htdocs/luci-static/resources/view/oxidns/modal.js | grep -q 'textContent' || \
	{ echo "modal.hide() must clear the hidden dialog content" >&2; exit 1; }
awk '/^function readOnlyValue\(value\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	htdocs/luci-static/resources/view/oxidns/parts/settings.js | grep -q "'title'" && \
	{ echo "readOnlyValue must not put values into title" >&2; exit 1; }
awk '/^function generateCredentials\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	htdocs/luci-static/resources/view/oxidns/parts/settings.js | grep -q 'callCredentialsStatus' || \
	{ echo "generateCredentials must refresh credentials_status" >&2; exit 1; }
# Frontend hardening: localized upload errors, restricted raw detail
# display and credentials ACL capability hint.
for code in core_upload_disabled upload_pin_mismatch uploaded_core_invalid invalid_upload_path uploaded_archive_unsafe; do
	grep -q "$code:" htdocs/luci-static/resources/view/oxidns/parts/core.js || \
		{ echo "core panel missing localized error: $code" >&2; exit 1; }
done
grep -q "result.code === 'config_invalid'" htdocs/luci-static/resources/view/oxidns/parts/core.js || \
	{ echo "renderCoreError must not echo raw backend details" >&2; exit 1; }
grep -q 'oxidns-cred-permission' htdocs/luci-static/resources/view/oxidns/parts/settings.js || \
	{ echo "credentials panel needs the ACL capability hint" >&2; exit 1; }

grep -q '^core_api_base_url()' "$RPCD_SRC"
grep -q '^valid_repo_slug()' "$RPCD_SRC"
grep -q '/tmp/oxidns\*.log' "$RPCD_SRC"
awk '/^hijack_managed_sections\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$RPCD_SRC" |
	grep -q 'HIJACK_MARK'
# Reload targets only the core procd instance and restarts on a dead core.
INIT_D=root/etc/init.d/oxidns
for inst in core prewarm warm_keeper; do
	grep -q "procd_open_instance $inst" "$INIT_D" || \
		{ echo "init.d must name the $inst procd instance" >&2; exit 1; }
done
grep -q 'procd_send_signal oxidns core' "$INIT_D" || \
	{ echo "reload must signal only the core instance" >&2; exit 1; }
if grep -q 'procd_send_signal oxidns; then' "$INIT_D"; then
	echo "reload must not broadcast SIGHUP to all instances" >&2; exit 1
fi
awk '/^reload_service\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$INIT_D" |
	grep -q '\[ -z "\$old_pid" \]' || \
	{ echo "reload must restart when the core is not running" >&2; exit 1; }
# core_api_listen must parse api.http.listen without taking api.webui.root.
LISTEN_TMP="$(mktemp "${TMPDIR:-/tmp}/ox-listen.XXXXXX")"
awk '/^core_api_listen\(\) \{/{f=1} f{print} f&&/^\}/{exit}' "$INIT_D" > "$LISTEN_TMP"
. "$LISTEN_TMP"
cat > "$LISTEN_TMP.yaml" <<'EOF'
api:
  http:
    listen: "192.168.1.1:9999"
    webui:
      root: "/usr/share/oxidns/webui"
EOF
[ "$(CONFIG_PATH="$LISTEN_TMP.yaml" core_api_listen)" = "192.168.1.1:9999" ] || \
	{ echo "core_api_listen parsed the wrong listen value" >&2; exit 1; }
rm -f "$LISTEN_TMP" "$LISTEN_TMP.yaml"

# Keeper input sanitising, no pidof in init, no fingerprint, no dead branch.
grep -q 'sanitize_wk_int' root/usr/libexec/oxidns-warm-keeper
grep -q 'wk_valid_hostport' root/usr/libexec/oxidns-warm-keeper
if grep -q 'pidof oxidns' root/etc/init.d/oxidns; then
	echo "reload_service must not depend on the optional pidof applet" >&2; exit 1
fi
if grep -q '"fingerprint"' "$RPCD_SRC"; then
	echo "credentials_status must not expose a credential fingerprint" >&2; exit 1
fi
if grep -q 'RESTART" = "true"' "$RPCD_SRC"; then
	echo "config_save dead restart branch reappeared" >&2; exit 1
fi
# Behaviour: repository slug validator and upstream default ports.
VG_FN_TMP="$(mktemp "${TMPDIR:-/tmp}/oxidns-audit-fn.XXXXXX")"
awk '/^valid_repo_slug\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC" > "$VG_FN_TMP"
[ -s "$VG_FN_TMP" ] || { echo "cannot extract valid_repo_slug" >&2; exit 1; }
. "$VG_FN_TMP"
valid_repo_slug 'svenshi/oxidns' || { echo "valid_repo_slug rejected a valid slug" >&2; exit 1; }
for bad_repo in 'x' 'a/b/c' 'a/../b' '..' 'a//b' '.a/b' 'a/.b' 'a/b' 'a/b c' 'a/b;rm'; do
	if [ "$bad_repo" = 'a/b' ]; then continue; fi
	valid_repo_slug "$bad_repo" && { echo "valid_repo_slug accepted invalid slug: $bad_repo" >&2; exit 1; }
done
awk '/^parse_upstream_addr\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	"$RPCD_SRC" > "$VG_FN_TMP"
[ -s "$VG_FN_TMP" ] || { echo "cannot extract parse_upstream_addr" >&2; exit 1; }
. "$VG_FN_TMP"
check_port() {
	got="$(parse_upstream_addr "$1" | awk -F '\t' '{ print $3 }')"
	[ "$got" = "$2" ] || { echo "parse_upstream_addr $1 default port=$got want $2" >&2; exit 1; }
}
check_port 'http://dns.example' 80
check_port 'https://dns.example' 443
check_port 'tls://dns.example' 853
check_port 'quic://dns.example' 853
check_port 'h3://dns.example' 443
unset -f check_port
rm -f "$VG_FN_TMP"

# --- Native ADB apk packaging -------------------------------------------------
# The standalone release publishes OpenWrt 25.12 native (ADB / apk-tools 3.x)
# apks, same format as dae, built via `apk mkpkg` inside an Alpine 3.23
# container. Guard the native apk builder alongside the local gzip-segment builder.
sh -n scripts/build-apk-mkpkg.sh
[ -x scripts/build-apk-mkpkg.sh ] || {
	echo "build-apk-mkpkg.sh must be executable" >&2; exit 1;
}
grep -q 'apk mkpkg' scripts/build-apk-mkpkg.sh || {
	echo "build-apk-mkpkg.sh must call apk mkpkg" >&2; exit 1;
}
grep -qF '[ "$arch" = "all" ] && arch="noarch"' scripts/build-apk-mkpkg.sh || {
	echo "build-apk-mkpkg.sh must map all-arch packages to noarch" >&2; exit 1;
}
grep -q 'create_apk_gzip_segments' scripts/build-luci-package.sh || {
	echo "gzip-segment apk builder must remain for no-SDK local builds" >&2; exit 1;
}
grep -q 'APK_TOOL' scripts/build-luci-package.sh || {
	echo "build-luci-package.sh must honour APK_TOOL for native apk builds" >&2; exit 1;
}
if [ "$HAVE_WORKFLOWS" = 1 ]; then
	grep -q 'alpine:3.23' .github/workflows/standalone-release.yml || {
		echo "standalone release must build apks with apk-tools 3.x (alpine:3.23)" >&2; exit 1;
	}
	grep -q '"ADBd"' .github/workflows/standalone-release.yml || {
		echo "standalone release must assert ADBd apk header" >&2; exit 1;
	}
fi

# The 6.7k-line backend is now a thin loader + five
# pure-function domain libraries. Guard the contract: no function may be
# defined twice, no domain lib may carry top-level executable statements,
# and a missing library must fail closed instead of running half the RPCs.
for _dlib in "$RPCD_LIB_DIR"/*.sh; do
	[ -s "$_dlib" ] || { echo "rpcd domain lib missing/empty: $_dlib" >&2; exit 1; }
	grep -qE '^case |^emit_[a-z_]+$|^exit [0-9]' "$_dlib" && {
		echo "rpcd domain lib must contain only function definitions: $_dlib" >&2; exit 1; }
done
grep -q 'rpcd_lib_missing' "$RPCD_MAIN" || {
	echo "rpcd loader must fail closed on a missing domain lib" >&2; exit 1; }
_dup="$(grep -hE '^[A-Za-z_][A-Za-z_0-9]*\(\) \{' "$RPCD_MAIN" "$RPCD_LIB_DIR"/*.sh |
	sed 's/() {//' | sort | uniq -d)"
[ -z "$_dup" ] || { echo "duplicate rpcd function definitions: $_dup" >&2; exit 1; }
unset _dlib _dup

# ---- stats_summary server-side口径 aggregation (P3-3 + P3-4) ---------------
# The two error-prone口径 (cache_warm->Abroad fold, region class split) now
# live in rpcd. Lock them with the same four-tier fixture the browser test
# uses so server and client cannot silently diverge. Also guard that a summary
# call never truncates the live config (a `: > $SS_CFG` regression was found
# during development and would wipe /etc/oxidns/config.yaml on a real box).
SS_T="$(mktemp -d)"
python3 - "$SS_T" "$RPCD_LIB_DIR" <<'PY' || { echo "stats_summary: aggregation口径 regression" >&2; rm -rf "$SS_T"; exit 1; }
import sys, os, json, subprocess, re
t, lib = sys.argv[1:]
prom = os.path.join(t, 'prom.txt'); cfg = os.path.join(t, 'cfg.yaml'); stats = os.path.join(t, 'stats.json')
open(prom, 'w').write('\n'.join([
 '# HELP cache_lookup_total x',
 'cache_lookup_total{plugin_tag="cache_cn"} 1000',
 'cache_hit_total{plugin_tag="cache_cn",kind="fresh"} 800',
 'cache_hit_total{plugin_tag="cache_cn",kind="stale"} 100',
 'cache_lookup_total{plugin_tag="cache_abroad"} 600',
 'cache_hit_total{plugin_tag="cache_abroad",kind="fresh"} 300',
 'cache_lookup_total{plugin_tag="cache_warm"} 400',
 'cache_hit_total{plugin_tag="cache_warm",kind="fresh"} 380',
 'cache_hit_total{plugin_tag="cache_warm",kind="stale"} 10',
 'cache_entry_count{plugin_tag="cache_warm"} 1024',
 'cache_lookup_total{plugin_tag="cache_other"} 200',
 # counters aggregated server-side.
 'server_request_total 900',
 'query_total 850',
 'cache_expired_total 12',
 'cache_insert_total 34',
 'cache_entry_count 56',
 'cache_lazy_refresh_total{result="started"} 7',
 'cache_lazy_refresh_total{result="success"} 6',
 'hosts_hit_total 21',
 'hosts_miss_total 3',
 'reverse_lookup_cache_entries 4',
 'query_error_total 2',
 'server_failed_total 1',
 'forward_query_total 300',
 'forward_error_total 5',
 'forward_timeout_total 2',
 'forward_incomplete_alias_selected_total 4',
 'reload_provider_reload_error_total 1',
 'cron_executor_error_total 0',
 'query_inflight 3',
 'blackhole_block_total{plugin_tag="seq_security_blocked"} 7',
 'blackhole_block_total{plugin_tag="seq_blocked"} 5',
 'forward_upstream_query_total{upstream="223.5.5.5"} 200',
 'forward_upstream_success_total{upstream="223.5.5.5"} 190',
 'forward_upstream_error_total{upstream="223.5.5.5"} 4',
 'forward_upstream_latency_count{upstream="223.5.5.5"} 190',
 'forward_upstream_latency_sum_ms{upstream="223.5.5.5"} 3800',
]) + '\n')
cfg_text = ('plugins:\n'
 '  - tag: cache_cn\n    type: cache\n    args:\n      size: 8192\n'
 '  - tag: cache_abroad\n    type: cache\n    args:\n      size: 4096\n'
 '  - tag: cache_warm\n    type: cache\n    args:\n      size: 2048\n'
 '  - tag: cache_other\n    type: cache\n    args:\n      size: 2048\n')
open(cfg, 'w').write(cfg_text)
open(stats, 'w').write(json.dumps({'ok': True, 'query_total': 4321, 'stats': [
 {'tag': 'log_cn_geo_req', 'query_total': 1500, 'executed': 1500},
 {'tag': 'log_cache_cn', 'query_total': 1000, 'executed': 1000},
 {'tag': 'log_cache_abroad', 'query_total': 300, 'executed': 300},
 {'tag': 'log_abroad_req', 'query_total': 300, 'executed': 300},
 {'tag': 'log_blocked', 'query_total': 50, 'executed': 50},
 {'tag': 'log_security', 'query_total': 7, 'executed': 7}]}))
fns = os.path.join(t, 'fns.sh')
src = open(os.path.join(lib, '40-observability.sh'), encoding='utf-8').read()
def extract(name):
    lines = src.splitlines(True); out = []; on = False
    for ln in lines:
        if ln.startswith(name + '() {'): on = True
        if on: out.append(ln)
        if on and ln.rstrip('\n') == '}': break
    return ''.join(out)
open(fns, 'w').write(extract('stats_summary_tiers_json') + extract('stats_summary_region_json') + extract('stats_summary_counters_json'))
def call(fn, *args):
    return subprocess.check_output(['sh', '-c', '. "$1"; "$2" "$3" "$4"', 'sh', fns, fn, *args], text=True, timeout=20)
tiers = json.loads(call('stats_summary_tiers_json', prom, cfg))
ab = next(x for x in tiers if x['role'] == 'abroad')
warm = next(x for x in tiers if x['role'] == 'warm')
assert ab['lookup'] == 1000 and ab['fresh'] == 680, tiers          # 600+400, 300+380
assert abs(ab['hitRate'] - 69.0) < 1e-6, tiers
assert ab.get('members') == ['cache_abroad', 'cache_warm'], tiers
assert abs(warm['hitRate'] - 97.5) < 1e-6, tiers                  # 390/400
region = json.loads(call('stats_summary_region_json', stats))
# One denominator: abroad 600 + cn 2500 + other 57 = 3157 (not the 4321
# sampler query_total, which can differ from the summed exclusive buckets).
assert region['total'] == 3157 and region['cn']['total'] == 2500, region
assert region['abroad']['cache'] == 300 and region['abroad']['req'] == 300, region
assert abs(region['abroad']['share'] + region['cn']['share'] + region['other']['share'] - 100) < 1e-3, region
counters = json.loads(call('stats_summary_counters_json', prom, stats))
tt = counters['totals']
assert tt['queryTotal'] == 850 and tt['serverRequests'] == 900, tt
assert tt['lookup'] >= 2200 and tt['hitFresh'] >= 1480, tt
assert tt['lazyStarted'] == 7 and tt['lazySuccess'] == 6, tt
assert tt['forwardQuery'] == 300 and tt['inflight'] == 3, tt
assert counters['blocked'] == {'ads': 50, 'sec': 7, 'total': 57, 'recorded': 57, 'prom': 12}, counters['blocked']
assert counters['upstreams'] == [{'name': '223.5.5.5', 'query': 200, 'success': 190,
                                  'error': 4, 'latencyCount': 190, 'latencySumMs': 3800.0}], counters['upstreams']
# emit_stats_summary must be read-only on the config path.
os.makedirs(os.path.join(t, 'cache'), exist_ok=True)
env = dict(os.environ, TMP_ROOT=os.path.join(t, 'cache'), CONFIG_PATH=cfg,
           OXIDNS_FIXTURE_METRICS=prom, OXIDNS_FIXTURE_STATS=stats,
           OXIDNS_FIXTURE_CONFIG=cfg, OXIDNS_NO_SUMMARY_CACHE='1')
out = subprocess.check_output(['sh', '-c', '. "$1"; emit_stats_summary', 'sh',
                               os.path.join(lib, '40-observability.sh')], text=True, env=env, timeout=20)
assert open(cfg).read() == cfg_text, 'emit_stats_summary truncated the config file'
full = json.loads(out)
assert full['ok'] and len(full['tiers']) == 4 and full['region']['total'] == 3157, full
assert full['counters']['blocked']['total'] == 57 and full['counters']['upstreams'][0]['query'] == 200, full['counters']
# Regression: the real /stats/plugins core endpoint requires since_ms/until_ms
# (within 24h) and answers HTTP 400 -> api_unavailable when they are missing.
# Exercise emit_stats_summary's live HTTP path through a curl shim that records
# the requested URLs and rejects any /stats/plugins call without a query window.
mock_bin = os.path.join(t, 'bin')
os.makedirs(mock_bin, exist_ok=True)
mock_curl = os.path.join(mock_bin, 'curl')
urls = os.path.join(t, 'urls.txt')
open(mock_curl, 'w').write('''#!/bin/sh
out=''; url=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    http://*|https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
printf '%s\\n' "$url" >> "$MOCK_URLS"
case "$url" in
  */api/metrics) cp "$MOCK_PROM" "$out" ;;
  */stats/plugins\\?*) cp "$MOCK_STATS" "$out" ;;
  *) printf 'error' > "$out"; printf '400'; exit 0 ;;
esac
printf '200'
''')
os.chmod(mock_curl, 0o755)
auth = os.path.join(t, 'api-auth.env')
open(auth, 'w').write("OXIDNS_API_USER='admin'\nOXIDNS_API_PASS='testpass'\n")
os.chmod(auth, 0o600)
rpcd_dir = os.path.dirname(lib)
exec_dir = os.path.abspath(os.path.join(rpcd_dir, '..', '..'))
live_env = dict(os.environ, TMP_ROOT=os.path.join(t, 'cache'), CONFIG_PATH=cfg,
                OXIDNS_RPCD_LIB_DIR=lib, OXIDNS_AUTH_LIB=os.path.join(exec_dir, 'oxidns-auth'),
                OXIDNS_CONFIG_LIB=os.path.join(exec_dir, 'oxidns-config-lib'),
                OXIDNS_AUTH_FILE=auth, OXIDNS_NO_SUMMARY_CACHE='1',
                PATH=mock_bin + ':' + os.environ['PATH'],
                MOCK_URLS=urls, MOCK_PROM=prom, MOCK_STATS=stats)
for k in ('OXIDNS_FIXTURE_METRICS', 'OXIDNS_FIXTURE_STATS', 'OXIDNS_FIXTURE_CONFIG'):
    live_env.pop(k, None)
loader = ['sh', os.path.join(rpcd_dir, 'luci.oxidns'), 'call', 'stats_summary']
live = json.loads(subprocess.check_output(loader, input='{}', text=True, env=live_env, timeout=20))
assert live['ok'] and live['region']['total'] == 3157, live
req = [u.strip() for u in open(urls).read().splitlines() if u.strip()]
assert len(req) == 2 and req[0].endswith('/api/metrics'), req
base, qs = req[1].split('?', 1)
assert base.endswith('/api/plugins/recorder_main/stats/plugins'), req
q = dict(pair.split('=', 1) for pair in qs.split('&'))
since, until = int(q['since_ms']), int(q['until_ms'])
assert since < until and 0 < until - since <= 86400000, q
assert until - since > 86300000, q
# The dashboard passes its selected window; /stats/plugins must receive that
# exact window so region shares match the other range-scoped panels.
win_since, win_until = 1760000000000, 1760003600000
wlive = json.loads(subprocess.check_output(
    loader, input=json.dumps({'since_ms': win_since, 'until_ms': win_until}),
    text=True, env=live_env, timeout=20))
assert wlive['ok'] and wlive['region']['total'] == 3157, wlive
req = [u.strip() for u in open(urls).read().splitlines() if u.strip()]
assert len(req) == 4 and req[2].endswith('/api/metrics'), req
base, qs = req[3].split('?', 1)
assert base.endswith('/api/plugins/recorder_main/stats/plugins'), req
q = dict(pair.split('=', 1) for pair in qs.split('&'))
assert (int(q['since_ms']), int(q['until_ms'])) == (win_since, win_until), q
# Invalid windows fail closed before any HTTP call.
for bad in ({'since_ms': win_since}, {'since_ms': win_until, 'until_ms': win_since},
            {'since_ms': win_since, 'until_ms': win_since + 86400001}):
    p = subprocess.run(loader, input=json.dumps(bad), text=True, env=live_env,
                       capture_output=True, timeout=20)
    assert p.returncode != 0 and json.loads(p.stdout).get('code') == 'invalid_range', (bad, p.stdout)
assert len([u for u in open(urls).read().splitlines() if u.strip()]) == 4
# One rolling cache file, invalidated by a window change (no /tmp leak).
roll_dir = os.path.join(t, 'rollcache')
os.makedirs(roll_dir, exist_ok=True)
roll_env = dict(live_env, TMPDIR=roll_dir, OXIDNS_NO_SUMMARY_CACHE='0',
                OXIDNS_FIXTURE_METRICS=prom, OXIDNS_FIXTURE_STATS=stats,
                OXIDNS_FIXTURE_CONFIG=cfg)
w1 = (1797480000000, 1797483600000)
w2 = (1797400000000, 1797403600000)
json.loads(subprocess.check_output(loader, input=json.dumps({'since_ms': w1[0], 'until_ms': w1[1]}),
                                   text=True, env=roll_env, timeout=20))
files = os.listdir(roll_dir)
assert files == ['oxidns-stats-summary.json'], files
first = json.loads(open(os.path.join(roll_dir, files[0])).read())
assert first['window'] == f'{w1[0]//60000}:{w1[1]//60000}', first
json.loads(subprocess.check_output(loader, input=json.dumps({'since_ms': w2[0], 'until_ms': w2[1]}),
                                   text=True, env=roll_env, timeout=20))
assert os.listdir(roll_dir) == ['oxidns-stats-summary.json'], os.listdir(roll_dir)
second = json.loads(open(os.path.join(roll_dir, 'oxidns-stats-summary.json')).read())
assert second['window'] != first['window'], (first, second)
print('stats_summary aggregation: ok')

# prewarm_save: an absent `content` key must preserve the existing domain
# list, while an explicit empty string clears it.
def _extract(fn, src):
    m = re.search(r'^' + re.escape(fn) + r'\(\) \{.*?^\}', src, re.M | re.S)
    assert m, 'missing function ' + fn
    return m.group(0)
pw_dir = os.path.join(t, 'pw-preserve')
os.makedirs(pw_dir, exist_ok=True)
pw_file = os.path.join(pw_dir, 'prewarm.txt')
open(pw_file, 'w').write('example.com\ngithub.com\n')
pw_script = '\n'.join(
    [open(os.path.join(lib, '00-common.sh')).read()] +
    [_extract(fn, open(os.path.join(lib, '10-config.sh')).read())
     for fn in ('decode_json_escapes', 'input_value', 'input_has_key')] +
    ['config_detect_listener_port(){ return 1; }',
     'config_detect_listener_server(){ return 1; }',
     'config_detect_lazy_cache_ttl(){ return 1; }'] +
    [_extract(fn, open(os.path.join(lib, '30-prewarm.sh')).read())
     for fn in ('load_prewarm_settings', 'prewarm_input_number', 'prewarm_input_content',
                'prewarm_content_path', 'prewarm_save_apply', 'emit_prewarm_save')] +
    ['load_settings(){ :; }', 'uci_transaction(){ return 0; }', 'is_private_ipv4(){ return 0; }',
     'prewarm_scan_list(){ printf "0 0 0 0\\n"; }', 'emit_prewarm_save'])
pw_sh = os.path.join(t, 'pw-save.sh')
open(pw_sh, 'w').write(pw_script)
pw_bin = os.path.join(t, 'pw-bin')
os.makedirs(pw_bin, exist_ok=True)
open(os.path.join(pw_bin, 'uci'), 'w').write('#!/bin/sh\nexit 0\n')
os.chmod(os.path.join(pw_bin, 'uci'), 0o755)
pw_env = dict(os.environ, PATH=pw_bin + ':' + os.environ['PATH'], TMP_ROOT=t,
              PREWARM_DIR=pw_dir, PREWARM_DEFAULT_FILE=os.path.join(t, 'none.txt'))
r1 = json.loads(subprocess.check_output(['sh', pw_sh], input='{}',
                                        text=True, env=pw_env, timeout=20))
assert r1['ok'] and open(pw_file).read() == 'example.com\ngithub.com\n', open(pw_file).read()
r2 = json.loads(subprocess.check_output(['sh', pw_sh], input='{"content":""}',
                                        text=True, env=pw_env, timeout=20))
assert r2['ok'] and open(pw_file).read() == '', open(pw_file).read()
print('prewarm_save content preservation: ok')

# credentials_generate: preview by default, atomic write+restart on apply=true.
cg_dir = os.path.join(t, 'cred-issue')
os.makedirs(cg_dir, exist_ok=True)
cg_file = os.path.join(cg_dir, 'api-auth.env')
cg_sh = os.path.join(t, 'cred-gen.sh')
cg_src = '\n'.join(
    [open(os.path.join(exec_dir, 'libexec', 'oxidns-auth')).read(),
     open(os.path.join(lib, '00-common.sh')).read()] +
    [_extract(fn, open(os.path.join(lib, '10-config.sh')).read())
     for fn in ('decode_json_escapes', 'input_value', 'input_has_key', 'input_bool')] +
    [_extract(fn, open(os.path.join(lib, '40-observability.sh')).read())
     for fn in ('credentials_random_secret', 'credentials_random_user',
                'credentials_write_file', 'emit_credentials_generate')] +
    ['CRED_RESTART_STATUS=not_running',
     'credentials_restart_core(){ return 0; }',
     'emit_credentials_generate'])
open(cg_sh, 'w').write(cg_src)
cg_env = dict(os.environ, TMP_ROOT=t, OXIDNS_AUTH_FILE=cg_file)
preview = json.loads(subprocess.check_output(['sh', cg_sh], input='{}',
                                             text=True, env=cg_env, timeout=20))
assert preview['ok'] and preview['username'] and preview['password'] and not os.path.exists(cg_file), preview
issued = json.loads(subprocess.check_output(['sh', cg_sh], input='{"apply":true}',
                                            text=True, env=cg_env, timeout=20))
assert issued['ok'] and issued['username'] and issued['password'] and os.path.exists(cg_file), issued
assert issued['password'] in open(cg_file).read(), open(cg_file).read()
print('credentials_generate apply=true: ok')

# config_save(restart=true): must hard-restart via init and wait for the new
# core process to serve the API. Startup-only settings such as log.level are
# not applied by the core's in-place /api/reload.
cs_dir = os.path.join(t, 'config-save-restart')
os.makedirs(cs_dir, exist_ok=True)
cs_cfg = os.path.join(cs_dir, 'config.yaml')
cs_init = os.path.join(cs_dir, 'init')
cs_action_log = os.path.join(cs_dir, 'init-action.log')
cs_ready_log = os.path.join(cs_dir, 'ready.log')
open(cs_init, 'w').write('#!/bin/sh\nexit 0\n')
os.chmod(cs_init, 0o755)
cs_sh = os.path.join(t, 'config-save-restart.sh')
cs_src = '\n'.join(
    [open(os.path.join(lib, '00-common.sh')).read()] +
    [_extract(fn, open(os.path.join(lib, '10-config.sh')).read())
     for fn in ('decode_json_escapes', 'input_value', 'input_has_key', 'input_bool',
                'json_body_valid', 'config_fingerprint', 'stat_mtime',
                'emit_config_save_locked')] +
    ['read_error_detail_file(){ cat "$1" 2>/dev/null; }',
     'load_settings(){ CONFIG_PATH="' + cs_cfg + '"; WORKING_DIR="' + cs_dir + '"; '
     'MAX_JSON_FILE_BYTES=262144; OXIDNS_BIN="' + cs_init + '"; }',
     'init_script(){ printf "%s\\n" "' + cs_init + '"; }',
     'validate_config_file(){ printf "configuration is valid\\n"; }',
     'emit_bootstrap_warnings_json(){ printf "[]"; }',
     'run_init_action(){ printf "%s\\n" "$2" >> "' + cs_action_log + '"; }',
     'wait_for_core_api_ready(){ printf "ready\\n" >> "' + cs_ready_log + '"; }',
     'emit_config_save_locked'])
open(cs_sh, 'w').write(cs_src)
cs_env = dict(os.environ, TMP_ROOT=t)
cs_req = json.dumps({'content': 'log:\n  level: debug\n', 'restart': True})
cs_res = json.loads(subprocess.check_output(['sh', cs_sh], input=cs_req,
                                            text=True, env=cs_env, timeout=20))
assert cs_res['ok'] and cs_res['restart'] == 'restarted', cs_res
assert open(cs_cfg).read() == 'log:\n  level: debug', open(cs_cfg).read()
assert open(cs_action_log).read().strip() == 'restart', open(cs_action_log).read()
assert open(cs_ready_log).read().strip() == 'ready', open(cs_ready_log).read()
print('config_save hard restart + readiness wait: ok')

# config_save(reload=true): fast in-place /api/reload, no init restart.
cs_reload_log = os.path.join(cs_dir, 'reload.log')
cs_reload_sh = os.path.join(t, 'config-save-reload.sh')
cs_reload_src = cs_src.replace(
    'wait_for_core_api_ready(){ printf "ready\\n" >> "' + cs_ready_log + '"; }',
    'wait_for_core_api_ready(){ printf "ready\\n" >> "' + cs_ready_log + '"; }\n'
    'core_api_reload(){ printf "reload\\n" >> "' + cs_reload_log + '"; '
    'AR_STATUS=ok; AR_DETAIL="ok"; return 0; }')
open(cs_reload_sh, 'w').write(cs_reload_src)
action_before = open(cs_action_log).read()
cs_req_r = json.dumps({'content': 'log:\n  level: info\n', 'reload': True})
cs_res_r = json.loads(subprocess.check_output(['sh', cs_reload_sh], input=cs_req_r,
                                              text=True, env=cs_env, timeout=20))
assert cs_res_r['ok'] and cs_res_r['restart'] == 'reloaded', cs_res_r
assert open(cs_reload_log).read().strip() == 'reload', open(cs_reload_log).read()
assert open(cs_action_log).read() == action_before, 'reload must not hard-restart'
print('config_save in-place reload: ok')
PY
SS_RC=$?
rm -rf "$SS_T"
[ "$SS_RC" -eq 0 ] || exit 1
unset SS_RC

# Shared warm-rebuild cron helper: one tagged line, idempotent, lock released.
CRON_T="$(mktemp -d "${TMPDIR:-/tmp}/ox-cron.XXXXXX")"
python3 - "$CRON_T" <<'PY'
import os, subprocess, sys
t = sys.argv[1]
src = open('root/usr/libexec/rpcd/oxidns-lib/00-common.sh').read()
sh = os.path.join(t, 'cron.sh')
open(sh, 'w').write(
    '#!/bin/sh\nset -eu\n'
    'TMPDIR=' + t + '\nTMP_ROOT=' + t + '\n'
    'DEFAULT_CONFIG_PATH=/etc/oxidns/config.yaml\n'
    'DEFAULT_WORKING_DIR=/var/lib/oxidns\n'
    'DEFAULT_SERVICE_NAME=oxidns\n'
    'DEFAULT_CORE_REPOSITORY=svenshi/oxidns\n'
    'DEFAULT_CORE_BUNDLE=full\n'
    'CORE_PROGRESS_DIR=' + t + '/luci-oxidns\n' +
    src + '\nsync_warm_rebuild_cron "$@"\n')
keeper = os.path.join(t, 'keeper')
open(keeper, 'w').write('#!/bin/sh\nexit 0\n')
os.chmod(keeper, 0o755)
cron_file = os.path.join(t, 'crontab')
open(cron_file, 'w').write('0 3 * * * unrelated-job\n')
lock_dir = os.path.join(t, 'rebuild-cron.lock')
env = dict(os.environ, TMPDIR=t,
           OXIDNS_REBUILD_CRON_FILE=cron_file,
           OXIDNS_REBUILD_CRON_LOCK_DIR=lock_dir)
marker = '# luci-app-oxidns warm-rebuild'
def call(flag):
    r = subprocess.run(['sh', sh, flag, keeper, cron_file],
                       text=True, capture_output=True, env=env, timeout=20)
    assert r.returncode == 0, (flag, r.returncode, r.stderr)
    return open(cron_file).read().splitlines()
for _ in range(2):
    lines = call('1')
    assert lines.count('0 4 * * * TZ=Asia/Shanghai %s --rebuild %s' % (keeper, marker)) == 1, lines
    assert '0 3 * * * unrelated-job' in lines, lines
    assert not os.path.exists(lock_dir), 'cron lock was not released'
lines = call('0')
assert all(marker not in x for x in lines), lines
assert '0 3 * * * unrelated-job' in lines, lines
assert not os.path.exists(lock_dir), 'cron lock was not released'
print('shared warm-rebuild cron helper: ok')
PY
CRON_RC=$?
rm -rf "$CRON_T"
[ "$CRON_RC" -eq 0 ] || exit 1
unset CRON_RC

# Query recorder invariant: audit history lives on tmpfs so sysupgrade backups
# and flash never carry query history.
grep -q 'path: "/tmp/oxidns-query.sqlite"' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml must place query_recorder on tmpfs" >&2; exit 1; }
grep -q 'retention_days: 2' root/usr/share/oxidns/config.full.yaml || {
	echo "config.full.yaml must bound tmpfs recorder retention" >&2; exit 1; }
for f in root/etc/init.d/oxidns "$PI_HELPER"; do
	grep -qF 'path: "/etc/oxidns/query-recorder.sqlite"' "$f" || {
		echo "$f must converge /etc/oxidns query_recorder path to tmpfs" >&2; exit 1; }
	awk '/^ensure_recorder_tmpfs\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/etc/init.d/oxidns | grep -q 'acquire_dir_lock' || \
	{ echo "ensure_recorder_tmpfs must use the shared dir lock with stale-PID reclamation" >&2; exit 1; }
grep -qF '/etc/oxidns/query-recorder.sqlite-wal' "$f" || {
		echo "$f must remove /etc query_recorder SQLite sidecars" >&2; exit 1; }
done
grep -qF '/etc/oxidns/config.yaml' "$PI_HELPER" || {
	echo "postinst-init must keep explicit /etc/oxidns items" >&2; exit 1; }
if grep -qE '^[[:space:]]*(for entry in /etc/oxidns |printf .* /etc/oxidns /etc/config/oxidns)' "$PI_HELPER"; then
	echo "postinst-init must keep explicit /etc/oxidns paths only" >&2; exit 1
fi
grep -qF '/etc/oxidns/config.yaml' Makefile || {
	echo "postrm must retire the explicit sysupgrade.conf items" >&2; exit 1; }

# Offline functional test for check_rule_files and recorder tmpfs convergence.
# Dynamic domain sets (allowlist.txt) self-create their file and may be empty;
# only static domain_set/adguard_rule files are required inputs.
RULE_T="$(mktemp -d "${TMPDIR:-/tmp}/ox-rules.XXXXXX")"
python3 - "$RULE_T" <<'PY'
import os, subprocess, sys
t = sys.argv[1]
root = os.path.abspath('.')
rules = os.path.join(t, 'rules')
os.makedirs(rules, exist_ok=True)
sh = os.path.join(t, 'drive.sh')
open(sh, 'w').write(
    '#!/bin/sh\nset -eu\n'
    'RULES_DIR=' + rules + '\n'
    'CONFIG_PATH=' + t + '/config.yaml\n'
    'TMPDIR=' + t + '\n'
    'logger() { :; }\n'
    'acquire_dir_lock() { mkdir "$1" 2>/dev/null; }\n'
    'release_dir_lock() { rmdir "$1" 2>/dev/null || true; }\n'
    '. ' + root + '/root/etc/init.d/oxidns\n'
    'case "$1" in\n'
    '  rules) check_rule_files ;;\n'
    '  recorder) ensure_recorder_tmpfs ;;\n'
    'esac\n')
os.chmod(sh, 0o755)

def drive(mode):
    return subprocess.run(['sh', sh, mode], text=True, capture_output=True,
                          env=dict(os.environ, TMPDIR=t), timeout=20)

cfg = os.path.join(t, 'config.yaml')
def write_cfg(recorder_path):
    open(cfg, 'w').write(
        'plugins:\n'
        '  - tag: allowlist\n    type: dynamic_domain_set\n'
        '    args:\n      path: "' + rules + '/allowlist.txt"\n'
        '  - tag: static_set\n    type: domain_set\n'
        '    args:\n      files:\n        - "' + rules + '/static.txt"\n'
        '  - tag: recorder_main\n    type: query_recorder\n'
        '    args:\n      path: "' + recorder_path + '"\n')

# A: dynamic allowlist missing, static file present -> no warning at all.
write_cfg('/tmp/oxidns-query.sqlite')
open(os.path.join(rules, 'static.txt'), 'w').write('example.com\n')
r = drive('rules')
assert r.returncode == 0 and not r.stdout.strip() and not r.stderr.strip(), (r.stdout, r.stderr)

# B: empty dynamic allowlist -> neither missing nor stale-file notice.
open(os.path.join(rules, 'allowlist.txt'), 'w').close()
r = drive('rules')
assert r.returncode == 0 and not r.stdout.strip() and not r.stderr.strip(), (r.stdout, r.stderr)

# C: static file missing -> still reported explicitly.
os.remove(os.path.join(rules, 'static.txt'))
r = drive('rules')
assert r.returncode == 0 and 'static.txt' in r.stderr and 'not installed' in r.stderr, (r.stdout, r.stderr)
assert 'allowlist.txt' not in r.stderr, r.stderr

# D: /etc recorder path converges to tmpfs.
write_cfg('/etc/oxidns/query-recorder.sqlite')
r = drive('recorder')
assert r.returncode == 0, (r.stdout, r.stderr)
assert 'path: "/tmp/oxidns-query.sqlite"' in open(cfg).read()
print('check_rule_files + recorder tmpfs invariant: ok')
PY
RULE_RC=$?
rm -rf "$RULE_T"
[ "$RULE_RC" -eq 0 ] || exit 1
unset RULE_RC

# /etc/config/oxidns carries github_token and download_proxy; every oxidns UCI
# commit and postinst must keep the file root-only 0600.
awk '/^uci_transaction\(\) \{/{f=1} f{print} f&&/^\}/{exit}' \
	root/usr/libexec/rpcd/oxidns-lib/00-common.sh | grep -q 'chmod 600' || \
	{ echo "uci_transaction must chmod 600 the oxidns UCI file after commit" >&2; exit 1; }
grep -qF 'chmod 600 /etc/config/oxidns' oxidns-core/root/usr/libexec/oxidns-postinst-init || \
	{ echo "postinst-init must enforce 0600 on /etc/config/oxidns" >&2; exit 1; }

# Every function runtime-check-2512.sh extracts from a rootfs must live in the
# file it actually reads; a library split must never leave $FNS empty again.
python3 - <<'PY' || { echo "runtime-check-2512.sh function extraction paths are stale" >&2; exit 1; }
import re
src = open('scripts/runtime-check-2512.sh', encoding='utf-8').read()
paths = {}
for var, path in re.findall(r'^\s*(\w+)="(\$ROOT/\S+|\$LIB_DIR/\S+)"', src, re.M):
    paths[var] = path.replace('$ROOT/', 'root/').replace(
        '$LIB_DIR/', 'root/usr/libexec/rpcd/oxidns-lib/')
found = 0
for line in src.splitlines():
    if not line.startswith('awk ') or '"$' not in line:
        continue
    fn = re.search(r'/\^(\w+)\\\(', line)
    var = re.search(r'"\$(\w+)"', line)
    assert fn and var, line
    path = paths.get(var.group(1))
    assert path, (fn.group(1), var.group(1))
    text = open(path, encoding='utf-8').read()
    assert re.search(r'^' + re.escape(fn.group(1)) + r'\(\) \{', text, re.M), (fn.group(1), path)
    found += 1
assert found >= 6, found
PY

# Keep .luci-res.lock and package.json's LuCI client commit in lockstep.
python3 - <<'PY' || { echo ".luci-res.lock does not match package.json luciClientCommit" >&2; exit 1; }
import json, re
lock = next((l.strip() for l in open('.luci-res.lock', encoding='utf-8')
             if l.strip() and not l.strip().startswith('#')), '')
pkg = json.load(open('package.json', encoding='utf-8'))
assert re.fullmatch(r'[0-9a-f]{40}', lock), lock
assert lock == pkg['oxidns']['luciClientCommit'], (lock, pkg['oxidns']['luciClientCommit'])
PY

# Keep .luci-res.lock and package.json's LuCI client commit in lockstep.
python3 - <<'PY' || { echo ".luci-res.lock does not match package.json luciClientCommit" >&2; exit 1; }
import json, re
lock = next((l.strip() for l in open('.luci-res.lock', encoding='utf-8')
             if l.strip() and not l.strip().startswith('#')), '')
pkg = json.load(open('package.json', encoding='utf-8'))
assert re.fullmatch(r'[0-9a-f]{40}', lock), lock
assert lock == pkg['oxidns']['luciClientCommit'], (lock, pkg['oxidns']['luciClientCommit'])
PY

# OpenWrt package.mk expands Build/Prepare twice via $(eval $(call ...)),
# so inline make-escaped dollars ($$0, $$1, $$i, $$)) lose their '$' before
# awk parses the program ("awk: syntax error", "unsafe paths or links").
# Keep all archive/binary checks in the standalone shell script instead.
python3 - <<'PY' || { echo "Build/Prepare must avoid \$\$ escaping and call check-core-archive.sh" >&2; exit 1; }
import re
mk = open('oxidns-core/Makefile', encoding='utf-8').read()
m = re.search(r'^define Build/Prepare\n(.*?)^endef$', mk, re.M | re.S)
assert m, 'missing Build/Prepare'
body = m.group(1)
assert '$$' not in body, 'Build/Prepare contains make-escaped dollars'
assert 'check-core-archive.sh" check-archive' in body
assert 'check-core-archive.sh" check-binary' in body
assert 'tar -C $(PKG_BUILD_DIR) -xzf $(DL_DIR)/$(PKG_SOURCE)' in body
PY
sh -n oxidns-core/check-core-archive.sh || { echo "check-core-archive.sh syntax error" >&2; exit 1; }

python3 - <<'PY' || { echo "check-core-archive.sh archive guard regression" >&2; exit 1; }
import io, os, subprocess, tarfile, tempfile

guard = 'oxidns-core/check-core-archive.sh'
base = [
    ('oxidns', b'ELF', 0o755, None),
    ('config.yaml', b'{}', 0o644, None),
    ('LICENSE', b'GPL-3.0', 0o644, None),
    ('webui/', b'', 0o755, 'dir'),
    ('webui/index.html', b'ok', 0o644, None),
]

def make_archive(path, entries):
    with tarfile.open(path, 'w:gz') as tf:
        for name, data, mode, kind in entries:
            info = tarfile.TarInfo(name)
            info.mode = mode
            if kind == 'dir':
                info.type = tarfile.DIRTYPE
                tf.addfile(info)
            elif kind == 'link':
                info.type = tarfile.SYMTYPE
                info.linkname = data.decode()
                tf.addfile(info)
            else:
                info.size = len(data)
                tf.addfile(info, io.BytesIO(data))

cases = [
    ('good', base, 0),
    ('absolute', base + [('/etc/evil', b'x', 0o644, None)], 1),
    ('traversal', base + [('../evil', b'x', 0o644, None)], 1),
    ('backslash', base + [('a\\b', b'x', 0o644, None)], 1),
    ('symlink', base + [('evil', b'/etc/passwd', 0o777, 'link')], 1),
    ('setuid', base + [('suid', b'x', 0o4755, None)], 1),
    ('missing', [('oxidns', b'ELF', 0o755, None)], 1),
]
with tempfile.TemporaryDirectory(prefix='oxidns-archive-check.') as tmp:
    for name, entries, expect_fail in cases:
        path = os.path.join(tmp, name + '.tar.gz')
        make_archive(path, entries)
        res = subprocess.run(['sh', guard, 'check-archive', path],
                             capture_output=True, text=True)
        assert (res.returncode != 0) == (expect_fail == 1), (name, res.returncode, res.stderr)
PY

# The router-side one-click LuCI app updater must derive package names from
# sha256sums.txt (including -rN) and verify SHA-256 before installing.
UPGRADE_SH='scripts/oxidns-openwrt-upgrade.sh'
[ -f "$UPGRADE_SH" ] && sh -n "$UPGRADE_SH" || \
	{ echo "oxidns-openwrt-upgrade.sh missing or invalid" >&2; exit 1; }
python3 - <<'PY' || { echo "oxidns-openwrt-upgrade.sh contract regression" >&2; exit 1; }
src = open('scripts/oxidns-openwrt-upgrade.sh', encoding='utf-8').read()
for token in ('NetForgeCN/luci-app-oxidns', 'sha256sums.txt', 'sha256sum -c',
              '/etc/oxidns', '/etc/config/oxidns', '/etc/init.d/oxidns.apk-new',
              'apk add --allow-untrusted', 'opkg install', '/etc/init.d/rpcd',
              '/etc/init.d/oxidns', 'luci-i18n-oxidns-zh-cn'):
    assert token in src, token
assert '-r1' not in src, 'package revision must come from sha256sums.txt, not be hardcoded'
PY

python3 - <<'PY' || { echo "oxidns-openwrt-upgrade.sh end-to-end release check failed" >&2; exit 1; }
import hashlib, http.server, os, subprocess, tempfile, threading

script = os.path.join(os.getcwd(), 'scripts/oxidns-openwrt-upgrade.sh')
with tempfile.TemporaryDirectory(prefix='oxidns-upgrade-test.') as tmp:
    fakebin = os.path.join(tmp, 'bin')
    os.makedirs(fakebin)
    id_path = os.path.join(fakebin, 'id')
    with open(id_path, 'w') as f:
        f.write('#!/bin/sh\necho 0\n')
    apk_path = os.path.join(fakebin, 'apk')
    with open(apk_path, 'w') as f:
        f.write('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_APK_LOG"\n'
                'if [ "$1" = "info" ]; then echo none; fi\n')
    os.chmod(id_path, 0o755)
    os.chmod(apk_path, 0o755)

    main_name = 'luci-app-oxidns_0.5.18-r1_all.apk'
    i18n_name = 'luci-i18n-oxidns-zh-cn_0.5.18-r1_all.apk'
    main_body = b'fake-main-package'
    i18n_body = b'fake-i18n-package'
    assets = {}

    def manifest():
        return ('\n'.join('%s  %s' % (hashlib.sha256(body).hexdigest(), name)
                          for name, body in [(main_name, main_body), (i18n_name, i18n_body)]) + '\n').encode()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == '/latest.json':
                body = b'{"tag_name": "v0.5.18"}'
            elif self.path.startswith('/download/v0.5.18/'):
                body = assets.get(self.path.rsplit('/', 1)[-1])
            else:
                body = None
            if body is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        base = 'http://127.0.0.1:%d' % server.server_port
        env = dict(os.environ)
        env['PATH'] = fakebin + os.pathsep + env.get('PATH', '')
        env['API'] = base + '/latest.json'
        env['BASE'] = base + '/download'
        env['VERSION'] = ''
        log = os.path.join(tmp, 'apk.log')
        env['FAKE_APK_LOG'] = log
        assets.clear()
        assets['sha256sums.txt'] = manifest()
        assets[main_name] = main_body
        assets[i18n_name] = i18n_body

        r = subprocess.run(['sh', script], env=env, capture_output=True, text=True)
        assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
        installs = [line for line in open(log) if line.startswith('add --allow-untrusted ')]
        assert len(installs) == 1 and main_name in installs[0] and i18n_name in installs[0], installs

        # A tampered asset must fail SHA-256 before any install command runs.
        open(log, 'w').close()
        assets[main_name] = b'tampered-package'
        r = subprocess.run(['sh', script], env=env, capture_output=True, text=True)
        assert r.returncode != 0 and 'checksum verification failed' in r.stderr, (r.returncode, r.stdout, r.stderr)
        assert not [line for line in open(log) if line.startswith('add --allow-untrusted ')]
    finally:
        server.shutdown()
        server.server_close()
PY

# The shell guards above run unconditionally. If node was absent, report that
# with a distinct exit code (2 = tooling missing, 1 = assertion failed) so a
# skipped assertion can never be read as a pass.
if [ "$HAVE_NODE" = 0 ]; then
	echo "check.sh: node is required for the JS/JSON/PO/pin assertions; install nodejs and re-run" >&2
	exit 2
fi
