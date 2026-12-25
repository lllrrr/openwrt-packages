#!/usr/bin/env ucode
// 运行态增量下发：单 peer `wg set` + 路由维护
// 接口未运行或下发失败时返回 false，由调用方回退 `ifup`（重建设备会断开全部客户端）
'use strict';

import * as fs from 'fs';
import { run } from './wgmanager_store.uc';
import {
	as_list, parse_cidr_list, peer_route_cidrs, iface_v4, iface_v6
} from './wgmanager_lib.uc';

const APPLY = '/usr/share/wgmanager/wg-apply.sh';

function tunnel_of(iface) {
	let t = [];
	let a4 = iface_v4(iface);
	let a6 = iface_v6(iface);
	if (length(a4))
		push(t, a4);
	if (length(a6))
		push(t, a6);
	return t;
}

export function iface_running(name) {
	return fs.stat('/sys/class/net/' + name) != null;
}

// 需要新增/回收的路由：allowed_ips 中不在隧道网段内的部分（含 site-to-site 对端子网）
export function route_diff(iface, allowed, old_allowed) {
	let tunnel = tunnel_of(iface);
	let want = peer_route_cidrs(parse_cidr_list(join(',', as_list(allowed))), tunnel);
	let have = peer_route_cidrs(parse_cidr_list(join(',', as_list(old_allowed))), tunnel);
	let add = [], del = [];
	for (let c in want) {
		if (index(have, c) < 0)
			push(add, c);
	}
	for (let c in have) {
		if (index(want, c) < 0)
			push(del, c);
	}
	return { add: add, del: del };
}

/**
 * 单 peer 增量下发
 * opts = { iface, op: 'set'|'remove', pub, allowed, old_allowed, psk, keepalive }
 * 返回 true 表示运行态已生效（无需 ifup）
 */
export function apply_peer(opts) {
	let iface = opts != null ? opts.iface : null;
	if (type(iface) != 'object' || !length(iface.name))
		return false;
	if (!iface_running(iface.name))
		return false;

	let op = opts.op == 'remove' ? 'remove' : 'set';
	let pub = trim('' + (opts.pub != null ? opts.pub : ''));
	if (!length(pub))
		return false;

	let diff = route_diff(iface, op == 'remove' ? [] : opts.allowed, opts.old_allowed);
	let spec = trim(run('mktemp /tmp/wgmanager-XXXXXX'));
	if (!length(spec))
		return false;

	let lines = [ 'dev ' + iface.name, 'op ' + op, 'pub ' + pub ];
	if (length(diff.add))
		push(lines, 'route_add ' + join(' ', diff.add));
	if (length(diff.del))
		push(lines, 'route_del ' + join(' ', diff.del));

	let pskfile = '';
	if (op != 'remove') {
		if (length(join(',', as_list(opts.allowed))))
			push(lines, 'allowed ' + join(',', as_list(opts.allowed)));
		if (opts.psk != null && length(trim('' + opts.psk))) {
			pskfile = trim(run('mktemp /tmp/wgpsk-XXXXXX'));
			if (!length(pskfile)) {
				run('rm -f ' + spec);
				return false;
			}
			fs.writefile(pskfile, trim('' + opts.psk) + '\n');
			run('chmod 600 ' + pskfile);
			push(lines, 'psk ' + pskfile);
		}
		if (opts.keepalive != null && length(trim('' + opts.keepalive)))
			push(lines, 'keepalive ' + trim('' + opts.keepalive));
	}

	fs.writefile(spec, join('\n', lines) + '\n');
	run('chmod 600 ' + spec);
	let out = run(APPLY + ' ' + spec);
	run('rm -f ' + spec);
	if (length(pskfile))
		run('rm -f ' + pskfile);
	return index(out, 'ok') >= 0;
}

export function apply_add(iface, pub, allowed, psk) {
	return apply_peer({
		iface: iface, op: 'set', pub: pub, allowed: allowed,
		old_allowed: [], psk: psk, keepalive: '25'
	});
}

export function apply_update(iface, pub, allowed, old_allowed, psk) {
	return apply_peer({
		iface: iface, op: 'set', pub: pub, allowed: allowed,
		old_allowed: old_allowed, psk: psk, keepalive: '25'
	});
}

export function apply_remove(iface, pub, old_allowed) {
	return apply_peer({
		iface: iface, op: 'remove', pub: pub,
		allowed: [], old_allowed: old_allowed
	});
}
