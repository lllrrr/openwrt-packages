'require baseclass';
'require view.oxidns.styles as styles';

/*
 * OxiDNS Console - lightweight view shell.
 *
 * The old shell carried a brand bar + global status strip (service/core/boot/
 * WebUI) that polled luci.oxidns.status. That row was removed: status belongs
 * to the Runtime/Overview page, where it is rendered by the view itself with
 * richer information. wrap() injects the data-visualisation stylesheet, scopes
 * the content under .oxidns-ui so the CSS cannot leak into the surrounding
 * theme, and renders the mockup-aligned page heading.
 *
 * Navigation stays two-layer, matching LuCI's native habit:
 *   1. Framework layer - the LuCI theme's top menu + the side menu built from
 *      menu.d (Runtime / Metrics / Diagnostics / Configuration). Owned by the
 *      theme; views cannot and must not replace it.
 *   2. View layer - the in-page tabs built by tabs.js (Overview / Domains /
 *      Plugins / All Metrics, etc.).
 *
 * `active` selects the page heading (title + description) from PAGE_META so
 * every view presents the same .ox-page-head block defined in the approved
 * high-fidelity mockups. It is presentation-only: no RPC, UCI, ACL or logic
 * is touched.
 */

/* Page heading copy, aligned with docs/ui-mockup/ (title + one-line brief).
 * Text is passed through _() so themes/translations can override it. */
var PAGE_META = {
	overview:     [ '总览', '一屏掌握 OxiDNS 的运行健康度：核心与服务状态、关键指标、预热与缓存概况、上游健康与最近异常。' ],
	metrics:      [ '查询概览', '关键指标、查询趋势与流量构成。数据来自查询记录与内核 Prometheus 指标，口径见各卡片脚注。' ],
	logs:         [ '诊断与日志', '上游探测、查询执行路径与实时日志，用于定位解析异常。' ],
	config:       [ '配置管理', 'YAML 配置编辑、DNS 劫持、API 凭据与内核管理。' ],
	core:         [ '内核管理', '安装、在线更新、修复与卸载 OxiDNS 内核，含 SHA256 校验。' ],
	data:         [ '数据管理', 'Geo 数据与运行时数据文件的状态管理。' ],
	settings:     [ '系统设置', '内核仓库、运行路径、代理与 API 凭据等低频系统设置。' ],
	hijack:       [ 'DNS 劫持', '将指定网络的 DNS 查询劫持到 OxiDNS 处理。' ],
	prewarm:      [ '域名预热', '固定域名清单与动态热域名发现（Warm Keeper）两套独立机制。' ]
};

function t(s) {
	return (typeof _ === 'function') ? _(s) : s;
}

function buildPageHead(active) {
	var meta = PAGE_META[active] || PAGE_META.overview;
	return E('div', { 'class': 'ox-page-head' }, [
		E('h1', {}, t(meta[0])),
		E('p', {}, t(meta[1]))
	]);
}

function wrap(active, content) {
	styles.inject();
	var nodes = Array.isArray(content) ? content : [ content ];
	var shell = E('div', { 'class': 'ox-shell' },
		E('main', { 'class': 'ox-shell-main' },
			[ buildPageHead(active) ].concat(nodes)));
	return styles.scope(shell);
}

return baseclass.extend({
	wrap: wrap
});
