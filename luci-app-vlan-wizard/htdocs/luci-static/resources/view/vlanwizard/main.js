'use strict';
'require view';

/*
 * VLAN 配置向导（luci-app-vlan-wizard）前端入口。
 *
 * 这里用 LuCI 原生 JS 视图注册页面，所以左侧主菜单、页头、主题样式都正常显示。
 * 页面内容仍由 Lua 控制器渲染成 HTML 片段：
 *   GET  admin/network/vlanwizard/fragment  -> 纯表单 HTML 片段
 *   表单 POST 到 admin/network/vlanwizard/action -> 处理完 302 回本页面
 */
return view.extend({
	load: function() {
		var qs = (window.location.search || '').replace(/^\?/, '');
		return fetch(L.url('admin/network/vlanwizard/fragment') + (qs ? '?' + qs : ''), {
			credentials: 'same-origin'
		}).then(function(res) {
			return res.text();
		});
	},

	render: function(html) {
		var host = E('div', { 'class': 'vw-host' });
		host.innerHTML = html;

		/* innerHTML 不会执行 <script>，把片段里的脚本重新插一遍，让表单联动生效 */
		Array.prototype.slice.call(host.querySelectorAll('script')).forEach(function(old) {
			var s = document.createElement('script');
			Array.prototype.slice.call(old.attributes).forEach(function(a) {
				s.setAttribute(a.name, a.value);
			});
			s.textContent = old.textContent;
			old.parentNode.replaceChild(s, old);
		});

		return host;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
