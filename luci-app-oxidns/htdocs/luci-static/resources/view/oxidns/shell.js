'require baseclass';
'require view.oxidns.styles as styles';

/*
 * OxiDNS Console - lightweight view shell.
 *
 * The old shell carried a brand bar + global status strip (service/core/boot/
 * WebUI) that polled luci.oxidns.status. That row was removed: status belongs
 * to the Runtime/Overview page, where it is rendered by the view itself with
 * richer information. Every view keeps its native LuCI page heading; wrap()
 * only injects the data-visualisation stylesheet and scopes the content under
 * .oxidns-ui so the CSS cannot leak into the surrounding theme.
 *
 * wrap(activeKey, content) keeps its signature so existing views do not need
 * to change, but the workspace key is no longer rendered (the LuCI side menu
 * is the single navigation).
 */

function wrap(active, content) {
	styles.inject();
	var nodes = Array.isArray(content) ? content : [ content ];
	var shell = E('div', { 'class': 'ox-shell' },
		E('main', { 'class': 'ox-shell-main' }, nodes));
	return styles.scope(shell);
}

return baseclass.extend({
	wrap: wrap
});
