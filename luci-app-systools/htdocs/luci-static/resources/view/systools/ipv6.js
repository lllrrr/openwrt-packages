'use strict';
'require view';
'require systools.kit as kit';
'require fs';

var SH = '/usr/libexec/systools/ipv6.sh';

var MODE = {
	native:   [ '原生 DHCPv6', 'ok' ],
	'6to4':   [ '6to4 隧道', 'info' ],
	'6in4':   [ '6in4 隧道', 'info' ],
	relay:    [ '中继', 'info' ],
	disabled: [ '已禁用', 'muted' ]
};

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var m = MODE[st.mode] || [ st.mode || '未知', 'muted' ];

		function apply(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.waitAndReload();
			});
		}

		/* 6in4 参数：脚本按位置取，空值也要占位 */
		var peer   = kit.textInput({ placeholder: '隧道服务器 IPv4' });
		var local6 = kit.textInput({ placeholder: '本端 IPv6，要带前缀，如 2001:db8::1/64' });
		var prefix = kit.textInput({ placeholder: '下发给 LAN 的前缀，如 2001:db8:1::/64' });
		var tid    = kit.textInput({ placeholder: 'Tunnel ID' });
		var user   = kit.textInput({ placeholder: '用户名' });
		var pass   = kit.textInput({ password: true, placeholder: '密码 / 密钥' });

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ 'IPv6' ]),

			kit.card({ title: '当前状态' }, [
				kit.kv([
					[ '模式', kit.badge(m[0], m[1]) ],
					[ 'IPv6 连通', kit.badge(st.connected === 'yes' ? '已连通' : '未连通',
					                        st.connected === 'yes' ? 'ok' : 'err') ],
					[ 'WAN IPv6', st.wan_ip || '—' ],
					[ 'ULA 前缀', st.lan_prefix || '—' ]
				])
			]),

			kit.card({
				title: '原生 / 中继',
				desc: '运营商直接下发前缀用「原生」；上级路由已经发 IPv6、本机只透传用「中继」。'
			}, [
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
					kit.btn({
						label: '启用原生 DHCPv6', tone: 'apply', busyText: '下发中…',
						run: function () { return apply([ 'native' ], '原生 IPv6 已启用'); }
					}),
					kit.btn({
						label: '启用中继', tone: 'action', busyText: '下发中…',
						run: function () { return apply([ 'relay' ], 'IPv6 中继已启用'); }
					}),
					kit.btn({
						label: '6to4', tone: 'action', busyText: '下发中…',
						confirm: '6to4 需要公网 IPv4，家宽多在 NAT 后面，大概率用不了。继续？',
						run: function () { return apply([ '6to4' ], '6to4 已启用'); }
					})
				])
			]),

			kit.card({
				title: '6in4 隧道',
				desc: 'HE.net 之类的隧道。服务器地址必填，其余按服务商给的信息填，用不到就留空。'
			}, [
				kit.field('隧道服务器', peer),
				kit.field('本端 IPv6', local6),
				kit.field('路由前缀', prefix),
				kit.field('Tunnel ID', tid),
				kit.field('用户名', user),
				kit.field('密码 / 密钥', pass),
				kit.btn({
					label: '应用 6in4', tone: 'apply', busyText: '下发中…',
					run: function () {
						var p = peer.value.trim();
						if (!p) throw new Error('隧道服务器地址必填');

						var base = [ '6in4', p, local6.value.trim(), prefix.value.trim(),
						             tid.value.trim(), user.value.trim() ];

						/* 隧道密码同样不能明文进命令行：ps 是全局可见的，
						 * 后面接个 /proc 就能捞到。写临时文件传给后端，脚本读完即删。
						 * 写不进去才退回命令行传参。 */
						if (!pass.value) return apply(base.concat([ '' ]), '6in4 已应用');
						return fs.write('/tmp/systools-ipv6-pass', pass.value).then(function () {
							return apply(base.concat([ '@/tmp/systools-ipv6-pass' ]), '6in4 已应用');
						}, function () {
							return apply(base.concat([ pass.value ]), '6in4 已应用');
						});
					}
				})
			]),

			kit.card({
				title: '关闭',
				desc: '关掉后 LAN 不再下发 IPv6，也不接受外部 IPv6 连接。'
			}, [
				kit.btn({
					label: '禁用 IPv6', tone: 'reset',
					confirm: '确定关闭 IPv6？',
					busyText: '处理中…',
					run: function () { return apply([ 'disabled' ], 'IPv6 已关闭'); }
				})
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
