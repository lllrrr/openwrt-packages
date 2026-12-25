#!/usr/bin/env ucode
// luci-app-wgmanager 单元测试（host 侧运行，不依赖 uci / 设备）
// 用法：<固件源码树>/staging_dir/hostpkg/bin/ucode package/luci-app-wgmanager/tests/test_lib.uc
'use strict';

import * as lib from '../root/usr/share/wgmanager/wgmanager_lib.uc';

let pass = 0, fail = 0;

function eq(actual, expected, name) {
	let a = sprintf('%J', actual), e = sprintf('%J', expected);
	if (a == e) {
		pass++;
		return;
	}
	fail++;
	printf('FAIL  %s\n      期望 %s\n      实际 %s\n', name, e, a);
}

function ok(cond, name) {
	eq(!!cond, true, name);
}

// ---- as_list / first_item / ip_only ----
eq(lib.as_list(null), [], 'as_list(null) 返回空数组');
eq(lib.as_list('x'), [ 'x' ], 'as_list(标量) 包成数组');
eq(lib.as_list([ 'a', 'b' ]), [ 'a', 'b' ], 'as_list(数组) 原样返回');
eq(lib.first_item(null), '', 'first_item(null) 返回空串');
eq(lib.first_item([ 'a', 'b' ]), 'a', 'first_item 取第一个');
eq(lib.ip_only('10.8.0.2/32'), '10.8.0.2', 'ip_only 去掉掩码');

// ---- client_expires ----
eq(lib.client_expires({ expires: '1798732799' }), 1798732799, 'client_expires 正常时间戳');
eq(lib.client_expires({ expires: '' }), 0, 'client_expires 空串为 0');
eq(lib.client_expires({}), 0, 'client_expires 缺字段为 0');
eq(lib.client_expires({ expires: 'abc' }), 0, 'client_expires 非数字为 0');

// ---- valid_cidr4 ----
ok(lib.valid_cidr4('10.8.0.1/24'), 'valid_cidr4 合法');
ok(!lib.valid_cidr4('10.8.0.1/33'), 'valid_cidr4 掩码越界');
ok(!lib.valid_cidr4('10.8.0/24'), 'valid_cidr4 缺段');
ok(!lib.valid_cidr4('300.1.1.1/24'), 'valid_cidr4 段越界');
ok(!lib.valid_cidr4(12345), 'valid_cidr4 非字符串');

// ---- valid_cidr6 ----
ok(lib.valid_cidr6('fd00:8::1/64'), 'valid_cidr6 压缩写法');
ok(lib.valid_cidr6('::1/128'), 'valid_cidr6 回环');
ok(!lib.valid_cidr6('fd00:8::1'), 'valid_cidr6 缺掩码');
ok(!lib.valid_cidr6('fd00::/129'), 'valid_cidr6 掩码越界');
ok(!lib.valid_cidr6('fd00:::1/64'), 'valid_cidr6 多余冒号');

// ---- v6 工具 ----
eq(length(lib.v6_expand('fd00:8::1')), 8, 'v6_expand 补齐 8 段');
eq(lib.v6_host('fd00:8::0002/128'), '2', 'v6_host 去前导零');
eq(lib.v6_host('fd00:8::1:2:3'), '3', 'v6_host 取最后一段');
eq(lib.lower_hex('FD00AB'), 'fd00ab', 'lower_hex 转小写');
eq(lib.subnet6_of('fd00:8::1/64'), 'fd00:8:0:0::/64', 'subnet6_of 取 /64 前缀');
eq(lib.subnet6_of(''), '', 'subnet6_of 空输入');
eq(lib.v6_client_addr('fd00:8::1/64', '2'), 'fd00:8::2', 'v6_client_addr 拼接客户端地址');
eq(lib.v6_client_addr('fd00:8:0:0::1/64', 'a'), 'fd00:8::a', 'v6_client_addr 折叠零段');
eq(lib.v6_client_addr('', '2'), '', 'v6_client_addr 无前缀返回空');

// ---- 名称与校验 ----
ok(lib.valid_iface_name('wg1'), 'valid_iface_name 合法');
ok(lib.valid_iface_name('WG_1'), 'valid_iface_name 大写与下划线');
ok(!lib.valid_iface_name('wg-1'), 'valid_iface_name 含连字符');
ok(!lib.valid_iface_name(''), 'valid_iface_name 空串');
ok(!lib.valid_iface_name('abcdefghijklmnop'), 'valid_iface_name 超 15 字符');
eq(lib.sanitize_name('  phone  '), 'phone', 'sanitize_name 去空白');
eq(length(lib.sanitize_name('0123456789012345678901234567890123456789')), 32, 'sanitize_name 截断 32');
eq(lib.sanitize_name(null), '', 'sanitize_name 非字符串');

ok(lib.valid_allowed_list('0.0.0.0/0'), 'valid_allowed_list 全局');
ok(lib.valid_allowed_list('192.168.5.0/24,10.8.0.0/24'), 'valid_allowed_list 多网段');
ok(lib.valid_allowed_list('0.0.0.0/0,fd00::/64'), 'valid_allowed_list 双栈');
ok(!lib.valid_allowed_list('nope'), 'valid_allowed_list 非法项');
ok(!lib.valid_allowed_list(''), 'valid_allowed_list 空串');

ok(lib.ip_in_subnet('10.8.0.9', '10.8.0.1/24'), 'ip_in_subnet 命中');
ok(!lib.ip_in_subnet('10.9.0.9', '10.8.0.1/24'), 'ip_in_subnet 不命中');
ok(!lib.ip_in_subnet('10.8.0.9', '10.8.0.1/16'), 'ip_in_subnet 前缀过小直接拒绝');
ok(!lib.ip_in_subnet('10.8.0.9', 'bad'), 'ip_in_subnet 非法 CIDR');

// ---- conf 解析 ----
let conf = '[Interface]\nPrivateKey = abcDEf=\nAddress = 10.8.0.9/32, fd00:8::9/128\n\n[Peer]\nAllowedIPs = 0.0.0.0/0\n';
eq(lib.conf_field(conf, 'PrivateKey'), 'abcDEf=', 'conf_field 提取 PrivateKey');
eq(lib.conf_field(conf, 'Address'), '10.8.0.9/32, fd00:8::9/128', 'conf_field 提取 Address');
eq(lib.conf_field(conf, 'Missing'), '', 'conf_field 缺字段返回空');

// ---- 地址分配 ----
let iface = { name: 'wg0', sec: { addresses: [ '10.8.0.1/24', 'fd00:8::1/64' ], listen_port: '51820' } };
let peers = [
	{ sec: { allowed_ips: [ '10.8.0.2/32', 'fd00:8::2/128' ] } },
	{ sec: { allowed_ips: [ '10.8.0.3/32', 'fd00:8::3/128' ] } }
];
eq(lib.next_client_ip(iface, peers), '10.8.0.4', 'next_client_ip 跳过已用地址');
eq(lib.next_client_ip(iface, []), '10.8.0.2', 'next_client_ip 空列表取 .2');
eq(lib.next_client_ip({ sec: { addresses: [ '10.8.0.2/24' ] } }, []), '10.8.0.3', 'next_client_ip 跳过服务器自身地址');
eq(lib.next_client_ip({ sec: { addresses: [] } }, []), '', 'next_client_ip 无隧道地址返回空');
eq(lib.next_client_ip6(iface, peers), 'fd00:8::4', 'next_client_ip6 跳过已用地址');
eq(lib.next_client_ip6({ sec: { addresses: [ '10.8.0.1/24' ] } }, []), '', 'next_client_ip6 无 v6 地址返回空');
ok(lib.v6_same_prefix('fd00:8::5', 'fd00:8::1/64'), 'v6_same_prefix 同前缀');
ok(!lib.v6_same_prefix('fd00:9::5', 'fd00:8::1/64'), 'v6_same_prefix 不同前缀');
ok(!lib.v6_same_prefix('bad', 'fd00:8::1/64'), 'v6_same_prefix 非法输入');
ok(!lib.v6_host_free(iface, peers, '2'), 'v6_host_free 已被客户端占用');
ok(!lib.v6_host_free(iface, peers, '1'), 'v6_host_free 服务器自身地址占用');
ok(lib.v6_host_free(iface, peers, '9'), 'v6_host_free 空闲地址');
ok(!lib.v6_host_free(iface, peers, ''), 'v6_host_free 空地址返回 false');
eq(lib.iface_v4(iface), '10.8.0.1/24', 'iface_v4 取 v4 地址');
eq(lib.iface_v6(iface), 'fd00:8::1/64', 'iface_v6 取 v6 地址');
ok(lib.ip_used(peers, '10.8.0.2'), 'ip_used 命中');
ok(!lib.ip_used(peers, '10.8.0.30'), 'ip_used 未占用');

// ---- site-to-site：客户端侧子网 ----
eq(lib.parse_cidr_list('192.168.10.0/24, fd00:10::/64'), [ '192.168.10.0/24', 'fd00:10::/64' ], 'parse_cidr_list 拆分并去空白');
eq(lib.parse_cidr_list(''), [], 'parse_cidr_list 空串');
eq(lib.parse_cidr_list(null), [], 'parse_cidr_list 非字符串');
ok(lib.valid_subnet_list(''), 'valid_subnet_list 允许空');
ok(lib.valid_subnet_list('192.168.10.0/24'), 'valid_subnet_list 单 v4');
ok(lib.valid_subnet_list('192.168.10.0/24,fd00:10::/64'), 'valid_subnet_list 双栈');
ok(!lib.valid_subnet_list('192.168.10.0/24,'), 'valid_subnet_list 尾逗号');
ok(!lib.valid_subnet_list('192.168.10.0'), 'valid_subnet_list 缺掩码');
eq(lib.cidr4_net('192.168.10.5/24'), '192.168.10.0/24', 'cidr4_net 归零主机位');
eq(lib.cidr4_net('10.8.0.1/8'), '10.0.0.0/8', 'cidr4_net /8');
eq(lib.cidr4_net('1.2.3.4/32'), '1.2.3.4/32', 'cidr4_net /32 原样');
eq(lib.cidr4_net('bad'), '', 'cidr4_net 非法输入');
ok(lib.cidr_overlap('192.168.10.0/24', '192.168.10.128/25'), 'cidr_overlap v4 包含');
ok(lib.cidr_overlap('10.0.0.0/8', '10.9.0.0/16'), 'cidr_overlap v4 大段包含小段');
ok(!lib.cidr_overlap('192.168.10.0/24', '192.168.11.0/24'), 'cidr_overlap v4 不相交');
ok(lib.cidr_overlap('fd00:10::/64', 'fd00:10::1/128'), 'cidr_overlap v6 包含');
ok(!lib.cidr_overlap('fd00:10::/64', 'fd00:11::/64'), 'cidr_overlap v6 不相交');
ok(!lib.cidr_overlap('fd00:10::/63', 'fd00:11::/64'), 'cidr_overlap v6 前缀不同');
ok(lib.cidr_overlap('fd00:10::/61', 'fd00:10:0:7::/128'), 'cidr_overlap v6 非 4 位对齐前缀（内）');
ok(!lib.cidr_overlap('fd00:10::/61', 'fd00:10:0:8::/128'), 'cidr_overlap v6 非 4 位对齐前缀（外）');
ok(!lib.cidr_overlap('192.168.10.0/24', 'fd00:10::/64'), 'cidr_overlap 跨协议不冲突');
ok(!lib.cidr_overlap('bad', '192.168.10.0/24'), 'cidr_overlap 非法输入');
ok(lib.subnets_conflict([ '192.168.10.0/24' ], [ '192.168.10.0/25' ]), 'subnets_conflict 命中');
ok(!lib.subnets_conflict([ '192.168.10.0/24' ], [ '192.168.20.0/24' ]), 'subnets_conflict 不命中');
ok(lib.list_overlap([ '10.0.0.0/8', '10.1.0.0/16' ]), 'list_overlap 检测内部重叠');
ok(!lib.list_overlap([ '10.1.0.0/16', '10.2.0.0/16' ]), 'list_overlap 无重叠');
eq(lib.remote_subnets_of([ '10.8.0.2/32', 'fd00:8::2/128', '192.168.10.0/24' ], '10.8.0.2', 'fd00:8::2'), '192.168.10.0/24', 'remote_subnets_of 剔除自身地址');
eq(lib.remote_subnets_of([ '10.8.0.2/32' ], '10.8.0.2', ''), '', 'remote_subnets_of 仅自身地址');
eq(lib.remote_subnets_of([ '10.8.0.2/32', '10.8.0.0/24' ], '10.8.0.2', ''), '10.8.0.0/24', 'remote_subnets_of 保留同前缀子网');

// ---- hosts_of_allowed（peer 优先）----
let h1 = lib.hosts_of_allowed([ '10.8.0.9/32', '192.168.20.0/24' ], '10.8.0.2', '');
eq(h1.host4, '10.8.0.9', 'hosts_of_allowed 以 peer 地址为准');
eq(h1.host6, '', 'hosts_of_allowed 无 v6 时为空');
let h2 = lib.hosts_of_allowed([ '10.8.0.2/32', 'fd00:8::2/128', '192.168.20.0/24' ], '10.8.0.3', 'fd00:8::3');
eq(h2.host4, '10.8.0.2', 'hosts_of_allowed 双栈 peer 地址');
eq(h2.host6, 'fd00:8::2', 'hosts_of_allowed v6 取完整 /128 地址');
let h3 = lib.hosts_of_allowed([ '192.168.20.0/24' ], '10.8.0.2', 'fd00:8::2');
eq(h3.host4, '10.8.0.2', 'hosts_of_allowed 无 /32 时回退元数据');
eq(h3.host6, 'fd00:8::2', 'hosts_of_allowed 无 /128 时回退元数据');
let h4 = lib.hosts_of_allowed([], null, null);
eq(h4.host4, '', 'hosts_of_allowed 空输入');
eq(lib.remote_subnets_of([ '10.8.0.2/32', 'fd00:8::2/128', '192.168.20.0/24' ], '10.8.0.2', 'fd00:8::2'),
	'192.168.20.0/24', 'remote_subnets_of 排除自身 v6 地址');

// ---- peer_allowed（服务端 peer 的 allowed_ips）----
eq(lib.peer_allowed('10.8.0.2', '', ''), [ '10.8.0.2/32' ], 'peer_allowed 仅 v4 地址');
eq(lib.peer_allowed('', '', ''), [], 'peer_allowed 空输入');
eq(lib.peer_allowed('10.8.0.2', 'fd00:8::2', '192.168.10.0/24,fd00:10::/64'),
	[ '10.8.0.2/32', 'fd00:8::2/128', '192.168.10.0/24', 'fd00:10::/64' ], 'peer_allowed 双栈 + 对端网段');

// ---- 实例网段与端口分配 ----
eq(lib.next_free_subnet([]), '10.8.0.1/24', 'next_free_subnet 空环境取 10.8');
eq(lib.next_free_subnet([], [ '10.8.0.1/24' ]), '10.9.0.1/24', 'next_free_subnet 避让额外网段（LAN）');
eq(lib.next_free_subnet([
	{ sec: { addresses: [ '10.8.0.1/24' ] } },
	{ sec: { addresses: [ '10.9.0.1/24' ] } }
]), '10.10.0.1/24', 'next_free_subnet 跳过已用网段');
eq(lib.next_free_subnet([
	{ sec: { addresses: [ '10.9.0.1/24' ] } }
], [ '10.8.0.1/24', 'fd00:8::1/64' ]), '10.10.0.1/24', 'next_free_subnet 同时避让实例与额外网段');
eq(lib.next_free_port([]), '51820', 'next_free_port 空环境取 51820');
eq(lib.next_free_port([
	{ sec: { listen_port: '51820' } },
	{ sec: { listen_port: '51821' } }
]), '51822', 'next_free_port 递增');

// ---- cidr_contains / peer_route_cidrs（单 peer 增量下发时的路由维护）----
ok(lib.cidr_contains('10.8.0.1/24', '10.8.0.5/32'), 'cidr_contains v4 主机在网段内');
ok(!lib.cidr_contains('10.8.0.1/24', '10.9.0.0/24'), 'cidr_contains v4 跨网段');
ok(lib.cidr_contains('10.8.0.0/16', '10.8.9.0/24'), 'cidr_contains v4 大网段含子网');
ok(!lib.cidr_contains('10.8.0.0/24', '10.8.0.0/16'), 'cidr_contains 前缀更长的网段不包含更短的');
ok(lib.cidr_contains('fd00:8::1/64', 'fd00:8::5/128'), 'cidr_contains v6 主机在网段内');
ok(!lib.cidr_contains('fd00:8::1/64', 'fd00:9::/64'), 'cidr_contains v6 跨网段');
ok(!lib.cidr_contains('10.8.0.1/24', 'fd00:8::/64'), 'cidr_contains 跨协议族');

eq(lib.peer_route_cidrs([ '10.8.0.2/32' ], [ '10.8.0.1/24' ]), [], 'peer_route_cidrs 隧道内地址不需要路由');
eq(lib.peer_route_cidrs([ '10.8.0.2/32', '192.168.10.0/24' ], [ '10.8.0.1/24' ]),
	[ '192.168.10.0/24' ], 'peer_route_cidrs 仅返回对端子网');
eq(lib.peer_route_cidrs([ '10.8.0.2/32', 'fd00:8::2/128', 'fd00:10::/64' ], [ '10.8.0.1/24', 'fd00:8::1/64' ]),
	[ 'fd00:10::/64' ], 'peer_route_cidrs 双栈只返回隧道外网段');
eq(lib.peer_route_cidrs([ '192.168.10.7/24' ], [ '10.8.0.1/24' ]), [ '192.168.10.0/24' ],
	'peer_route_cidrs 路由归一化为网段');
eq(lib.peer_route_cidrs([], [ '10.8.0.1/24' ]), [], 'peer_route_cidrs 空输入');

printf('\n%d 项通过，%d 项失败\n', pass, fail);
exit(fail > 0 ? 1 : 0);
