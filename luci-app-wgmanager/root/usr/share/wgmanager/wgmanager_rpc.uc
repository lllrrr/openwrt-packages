#!/usr/bin/env ucode
// luci-app-wgmanager 传输层：JSON 输出、错误返回、参数与版本读取
'use strict';

import * as fs from 'fs';

export function respond(obj) {
	print(sprintf('%J\n', obj));
	exit(0);
}

export function fail(msg) {
	respond({ ok: false, error: msg });
}

// 版本号由打包时写入，前端只在页面标题旁展示
export function pkg_version() {
	try {
		let v = fs.readfile('/usr/share/wgmanager/version');
		return type(v) == 'string' ? trim(v) : '';
	} catch (e) {
		return '';
	}
}

export function read_args() {
	let raw = '';
	try {
		if (fs.stdin && !fs.stdin.isatty())
			raw = fs.stdin.read(65536);
	} catch (e) {}
	if (type(raw) != 'string' || !length(trim(raw)))
		return {};
	let obj;
	try {
		obj = json(raw);
	} catch (e) {
		return {};
	}
	return type(obj) == 'object' ? obj : {};
}
