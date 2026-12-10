'use strict';
'require view';
'require systools.kit as kit';

/* rpcd 的 exec 按 PATH 找命令，/usr/libexec/systools 不在 PATH 里，
 * ACL 也是按这个绝对路径授的权，必须写全路径。 */
var SH = '/usr/libexec/systools/selfupdate.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) {
			return kit.parseKV(r.out);
		}).catch(function () {
			/* 脚本缺失或权限没配好时别把整页弄挂，按「未知」展示 */
			return {};
		});
	},

	render: function (st) {
		var state = {
			installed: st.installed || '未知',
			pkgfmt: st.pkgfmt || '—',
			latest: '',
			file: '',
			sha256: '',
			size: '',
			base: '',
			update: ''
		};

		var resultBox = E('div', { 'style': 'margin-top:12px' });

		function line(k, v) {
			return E('div', { 'style': 'margin:2px 0' }, [
				E('span', { 'style': 'opacity:.7' }, [ k + '：' ]),
				E('span', {}, [ v ])
			]);
		}

		function showCheck(r) {
			var kv = kit.parseKV(r);
			state.latest = kv.latest || '';
			state.file = kv.file || '';
			state.sha256 = kv.sha256 || '';
			state.size = kv.size || '';
			state.base = kv.base || '';
			state.update = kv.update || 'no';

			resultBox.innerHTML = '';
			resultBox.appendChild(line('最新版本', state.latest || '—'));
			resultBox.appendChild(line('当前版本', state.installed));
			resultBox.appendChild(line('包格式', state.pkgfmt));
			resultBox.appendChild(line('更新源', state.base || '—'));
			if (state.size) {
				var bytes = parseInt(state.size, 10);
				if (isFinite(bytes) && bytes > 0)
					resultBox.appendChild(line('包大小', Math.round(bytes / 1024) + ' KB'));
			}

			if (state.update === 'yes') {
				resultBox.appendChild(kit.note('发现新版本，点「立即更新」下载安装。装完页面会自动刷新。', 'info'));
				installBtn.setBlocked(false);
			} else {
				resultBox.appendChild(kit.note('已经是最新版本。', 'ok'));
				installBtn.setBlocked(true);
			}
		}

		var checkBtn = kit.btn({
			label: '检查更新',
			tone: 'action',
			busyText: '检查中…',
			run: function () {
				/* 每次检查前先作废上一次的结果，避免拿着旧 sha 去装 */
				state.file = ''; state.sha256 = ''; state.size = '';
				installBtn.setBlocked(true);
				resultBox.innerHTML = '';
				resultBox.appendChild(kit.note('正在连接更新源…', 'muted'));
				return kit.exec(SH, [ 'check' ]);
			},
			done: function (out) { showCheck(out); },
			fail: function (e) {
				resultBox.innerHTML = '';
				resultBox.appendChild(kit.note('检查更新失败：' + ((e && e.message) || e), 'err'));
			}
		});

		var installBtn = kit.btn({
			label: '立即更新',
			tone: 'apply',
			busyText: '下载安装中…',
			confirm: '确认更新到最新版本？安装过程中 LuCI 会短暂不可用。',
			run: function () {
				if (!state.file) return Promise.reject(new Error('还没检查更新'));
				resultBox.innerHTML = '';
				resultBox.appendChild(kit.note('正在下载并校验…', 'muted'));
				return kit.exec(SH, [ 'install', state.file, state.sha256, state.size || '0' ]);
			},
			done: function (out) {
				var kv = kit.parseKV(out);
				resultBox.innerHTML = '';
				resultBox.appendChild(kit.note('更新完成，当前版本 ' + (kv.installed_now || '已安装'), 'ok'));
				kit.reload(1600);
			},
			fail: function (e) {
				/* 校验不通过、下载失败、包格式不对都会走到这里，
				 * 把「正在下载并校验…」换成真正的错误，否则页面看着像还在装 */
				resultBox.innerHTML = '';
				resultBox.appendChild(kit.note('更新失败：' + ((e && e.message) || e), 'err'));
				installBtn.setBlocked(false);
			}
		});
		installBtn.setBlocked(true);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '插件更新' ]),

			kit.card({ title: '当前状态' }, [
				kit.kv([
					[ '插件版本', state.installed ],
					[ '包格式', state.pkgfmt ],
					[ '仓库', E('a', {
						'href': 'https://github.com/luanmuc/luci-app-systools',
						'target': '_blank', 'rel': 'noopener'
					}, [ 'luanmuc/luci-app-systools' ]) ]
				])
			]),

			kit.card({
				title: '在线更新',
				desc: '清单优先走 gh-proxy / ghproxy 的 raw 反代（没有 CDN 长缓存，发版后立刻可见），' +
				      '再退 jsDelivr 三个域名，最后直连 raw。下载后先做 sha256 校验再安装；' +
				      '全都不通只影响本页，不影响其他功能。'
			}, [
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [ checkBtn, installBtn ]),
				resultBox
			]),

			kit.card({
				title: '说明',
				desc: '更新只替换插件自己的文件，/etc/config 里的配置不动；LuCI 缓存会自动清掉，' +
				      '浏览器这边强制刷新一次（Ctrl+F5）即可看到新界面。'
			}, [
				kit.note('刷固件（sysupgrade）会重建 overlay，手动装过的插件会丢，需要重装或在固件里预装。', 'warn')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
