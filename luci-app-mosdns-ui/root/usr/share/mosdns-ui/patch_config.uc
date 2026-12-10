#!/usr/bin/ucode
// SPDX-License-Identifier: Apache-2.0
'use strict';

// 幂等为 MosDNS v5 config.yaml 注入：
// 1. api.http: "127.0.0.1:9099"
// 2. # BEGIN MANAGED UPSTREAMS ... # END MANAGED UPSTREAMS 标记（仅包裹 forward_local/forward_native/forward_remote）
// 3. 无侵入 metrics_collector 埋点（100% 保留原有分流、广告白名单、缓存、AAAA 屏蔽与 fallback 行为）
// 4. 若 upstreams.json 不存在，自动从现有三组上游提取并附带通用公共候选上游
//
// 用法：ucode /usr/share/mosdns-ui/patch_config.uc [config.yaml 路径]
// 默认按顺序探测：/mnt/data/mosdns/config.yaml -> /etc/mosdns/config.yaml

import { readfile, writefile, stat, rename } from 'fs';

function resolve_config_path() {
	if (type(ARGV) == 'array' && length(ARGV) > 0 && trim(ARGV[0]) != '')
		return trim(ARGV[0]);
	if (stat('/mnt/data/mosdns/config.yaml'))
		return '/mnt/data/mosdns/config.yaml';
	if (stat('/etc/mosdns/config.yaml'))
		return '/etc/mosdns/config.yaml';
	return '/etc/mosdns/config.yaml';
}

const CONFIG_PATH = resolve_config_path();
const slash_pos   = rindex(CONFIG_PATH, '/');
const MOSDNS_DIR  = (slash_pos > 0) ? substr(CONFIG_PATH, 0, slash_pos) : '/etc/mosdns';
const PRE_UI_BAK  = `${CONFIG_PATH}.pre-ui.bak`;
const UPSTREAMS_JSON = `${MOSDNS_DIR}/upstreams.json`;

function atomic_write(path, content) {
	let tmp = `${path}.tmp.${clock(true)[1]}`;
	let n = writefile(tmp, content);
	if (n == null || n < 0)
		die(`Failed to write temp file: ${tmp}\n`);
	if (!rename(tmp, path))
		die(`Failed to rename ${tmp} -> ${path}\n`);
}

function replace_once_literal(text, find, rep) {
	let pos = index(text, find);
	if (pos < 0)
		return null;
	return substr(text, 0, pos) + rep + substr(text, pos + length(find));
}

let raw = readfile(CONFIG_PATH);
if (type(raw) != 'string' || length(raw) == 0)
	die(`Cannot read ${CONFIG_PATH}\n`);

// 统一 LF
raw = replace(raw, /\r\n/g, '\n');

// 1. 首次运行保存纯净基线备份（仅供 deploy.ps1 -Rollback 使用；.bak 仅由 save_upstreams 在修改时生成）
if (!stat(PRE_UI_BAK)) {
	atomic_write(PRE_UI_BAK, raw);
	print(`[patch] Created pre-UI baseline backup: ${PRE_UI_BAK}\n`);
}

// 从当前 config.yaml 中提取指定 forward 插件的 concurrent 和 upstreams 列表
function parse_forward_group(text, tag) {
	let lines = split(text, '\n');
	let start = -1;
	let end = length(lines);

	for (let i = 0; i < length(lines); i++) {
		if (substr(lines[i], 0, 2) == '  ' && trim(lines[i]) == `- tag: ${tag}`) {
			start = i;
			break;
		}
	}
	if (start < 0)
		return null;

	for (let i = start + 1; i < length(lines); i++) {
		if (match(lines[i], /^  - tag:/) || match(lines[i], /^  # -{10,}/) || match(lines[i], /^  # END MANAGED UPSTREAMS/)) {
			end = i;
			break;
		}
	}

	let concurrent = 2;
	let items = [];
	let cur = null;

	for (let i = start; i < end; i++) {
		let l = lines[i];
		let mc = match(l, /^[[:space:]]+concurrent:[[:space:]]+([0-9]+)/);
		if (mc) {
			concurrent = +mc[1];
			continue;
		}
		let ma = match(l, /^[[:space:]]+-[[:space:]]+addr:[[:space:]]+([^#]+)$/);
		if (ma) {
			if (cur) push(items, cur);
			let v = trim(ma[1]);
			v = replace(v, /^"(.*)"$/, '$1');
			v = replace(v, /^'(.*)'$/, '$1');
			cur = {
				addr: v,
				dial_addr: '',
				idle_timeout: 30,
				enable_pipeline: false,
				socks5: ''
			};
			continue;
		}
		if (!cur) continue;
		let md = match(l, /^[[:space:]]+dial_addr:[[:space:]]+([^#]+)$/);
		if (md) {
			let v = trim(md[1]);
			v = replace(v, /^"(.*)"$/, '$1');
			cur.dial_addr = replace(v, /^'(.*)'$/, '$1');
			continue;
		}
		let mi = match(l, /^[[:space:]]+idle_timeout:[[:space:]]+([0-9]+)/);
		if (mi) { cur.idle_timeout = +mi[1]; continue; }
		let mp = match(l, /^[[:space:]]+enable_pipeline:[[:space:]]+(true|false)/);
		if (mp) { cur.enable_pipeline = (mp[1] == 'true'); continue; }
		let ms = match(l, /^[[:space:]]+socks5:[[:space:]]+([^#]+)$/);
		if (ms) {
			let v = trim(ms[1]);
			v = replace(v, /^"(.*)"$/, '$1');
			cur.socks5 = replace(v, /^'(.*)'$/, '$1');
			continue;
		}
	}
	if (cur) push(items, cur);

	return { start, end, concurrent, items };
}

function guess_name(addr, dial_addr, idx) {
	if (index(addr, 'alidns.com') >= 0) {
		let p = (index(addr, 'quic://') == 0) ? '阿里 DoQ' : '阿里 DoH';
		return dial_addr ? `${p} (${dial_addr})` : p;
	}
	if (index(addr, 'onedns.net') >= 0) return 'OneDNS 纯净 DoH';
	if (index(addr, 'dot.pub') >= 0) return 'DNSPod DoT';
	if (index(addr, 'doh.pub') >= 0) return 'DNSPod DoH';
	if (index(addr, 'doh.360.cn') >= 0) return '360 DoH';
	if (index(addr, '119.29.29.29') >= 0) return 'DNSPod 公共 UDP DNS';
	if (index(addr, '223.5.5.5') >= 0) return '阿里公共 DNS';
	if (index(addr, 'nextdns.io') >= 0) {
		return dial_addr ? `NextDNS DoQ (${dial_addr})` : 'NextDNS DoQ';
	}
	if (index(addr, 'mullvad.net') >= 0) return 'Mullvad DoH';
	if (index(addr, 'decloudus.com') >= 0) return 'DeCloudUs DoH';
	if (index(addr, 'digitale-gesellschaft.ch') >= 0) return 'Swiss DoH';
	if (index(addr, 'cloudflare-dns.com') >= 0) return 'Cloudflare DoH';
	if (index(addr, 'quad9.net') >= 0) return 'Quad9 DoH';
	return `上游 #${idx + 1}`;
}

// 2. 若 upstreams.json 不存在，自动从现有配置提取并追加通用候选上游
if (!stat(UPSTREAMS_JSON)) {
	let fl = parse_forward_group(raw, 'forward_local');
	let fn = parse_forward_group(raw, 'forward_native');
	let fr = parse_forward_group(raw, 'forward_remote');

	if (!fl || !fn || !fr)
		die('Cannot locate forward_local/forward_native/forward_remote in config.yaml\n');

	function build_candidates(tag, parsed, extras) {
		let out = [];
		for (let i = 0; i < length(parsed.items); i++) {
			let it = parsed.items[i];
			push(out, {
				id: `${tag}_${i + 1}`,
				name: guess_name(it.addr, it.dial_addr, i),
				enabled: true,
				addr: it.addr,
				dial_addr: it.dial_addr,
				idle_timeout: (index(it.addr, 'udp://') == 0) ? 0 : (it.idle_timeout || 30),
				enable_pipeline: !!it.enable_pipeline,
				socks5: it.socks5 || '',
				note: '现有配置导入'
			});
		}
		for (let j = 0; j < length(extras); j++) {
			let ex = extras[j];
			let exists = false;
			for (let k = 0; k < length(out); k++) {
				if (out[k].addr == ex.addr && out[k].dial_addr == ex.dial_addr) {
					exists = true;
					break;
				}
			}
			if (!exists) {
				ex.id = `${tag}_cand_${j + 1}`;
				push(out, ex);
			}
		}
		return out;
	}

	let upstreams_doc = {
		version: 1,
		groups: [
			{
				tag: 'forward_local',
				title: '国内加密主上游',
				desc: '国内域名与 fallback 主路使用（并发竞速）',
				concurrent: fl.concurrent || 2,
				candidates: build_candidates('forward_local', fl, [
					{
						name: '阿里 DoH (223.5.5.5)',
						enabled: false,
						addr: 'https://dns.alidns.com/dns-query',
						dial_addr: '223.5.5.5',
						idle_timeout: 30,
						enable_pipeline: false,
						socks5: '',
						note: '候选：阿里 DoH 备用节点'
					},
					{
						name: 'DNSPod DoH (1.12.12.12)',
						enabled: false,
						addr: 'https://doh.pub/dns-query',
						dial_addr: '1.12.12.12',
						idle_timeout: 30,
						enable_pipeline: false,
						socks5: '',
						note: '候选：腾讯 DNSPod DoH 备用节点'
					}
				])
			},
			{
				tag: 'forward_native',
				title: '原生直连组上游',
				desc: '原生直连客户端分组使用，不经过分流与广告过滤',
				concurrent: fn.concurrent || 2,
				candidates: build_candidates('forward_native', fn, [
					{
						name: '阿里 DoQ 备节点 (223.6.6.6)',
						enabled: false,
						addr: 'quic://dns.alidns.com',
						dial_addr: '223.6.6.6',
						idle_timeout: 30,
						enable_pipeline: false,
						socks5: '',
						note: '候选：阿里 DoQ 第二节点'
					},
					{
						name: 'DNSPod 公共 UDP DNS',
						enabled: false,
						addr: 'udp://119.29.29.29',
						dial_addr: '',
						idle_timeout: 0,
						enable_pipeline: false,
						socks5: '',
						note: '候选：公共 UDP DNS 备选'
					}
				])
			},
			{
				tag: 'forward_remote',
				title: '海外直连加密上游',
				desc: '海外域名与 fallback 备路使用；部分运营商网络直连海外 UDP/853 DoQ 可能超时，建议先测速验证',
				concurrent: fr.concurrent || 2,
				candidates: build_candidates('forward_remote', fr, [
					{
						name: 'Cloudflare DoH (1.1.1.1)',
						enabled: false,
						addr: 'https://cloudflare-dns.com/dns-query',
						dial_addr: '1.1.1.1',
						idle_timeout: 30,
						enable_pipeline: false,
						socks5: '',
						note: '候选：部分运营商网络直连可能受限，建议先测速或配合代理'
					},
					{
						name: 'Quad9 DoH (9.9.9.9)',
						enabled: false,
						addr: 'https://dns.quad9.net/dns-query',
						dial_addr: '9.9.9.9',
						idle_timeout: 30,
						enable_pipeline: false,
						socks5: '',
						note: '候选：部分运营商网络直连可能受限，建议先测速或配合代理'
					}
				])
			}
		]
	};

	let json_str = sprintf('%.2J\n', upstreams_doc);
	atomic_write(UPSTREAMS_JSON, json_str);
	print(`[patch] Generated ${UPSTREAMS_JSON}\n`);
}

let updated = raw;
let changed = false;

// 3. 注入 api.http: "127.0.0.1:9099"
function has_api_block(text) {
	let lines = split(text, '\n');
	for (let i = 0; i < length(lines); i++) {
		if (match(lines[i], /^api:[[:space:]]*$/))
			return true;
	}
	return false;
}

if (!has_api_block(updated)) {
	let target = 'log:\n  level: info\n  file: "/tmp/mosdns.log"\n';
	let next = replace_once_literal(updated, target, target + '\napi:\n  http: "127.0.0.1:9099"\n');
	if (next != null) {
		updated = next;
		changed = true;
		print('[patch] Added api.http: 127.0.0.1:9099\n');
	} else {
		next = replace_once_literal(updated, '\nplugins:\n', '\napi:\n  http: "127.0.0.1:9099"\n\nplugins:\n');
		if (next == null)
			die('Failed to locate plugins: block in config.yaml\n');
		updated = next;
		changed = true;
		print('[patch] Added api.http before plugins:\n');
	}
}

// 4. 包裹 # BEGIN MANAGED UPSTREAMS ... # END MANAGED UPSTREAMS
if (index(updated, '# BEGIN MANAGED UPSTREAMS') < 0) {
	let lines = split(updated, '\n');
	let s_idx = -1;
	let e_idx = -1;

	for (let i = 0; i < length(lines); i++) {
		if (match(lines[i], /^  - tag:[[:space:]]+forward_local[[:space:]]*$/)) {
			s_idx = i;
			if (i > 0 && match(lines[i - 1], /^  # 3\.1/))
				s_idx = i - 1;
			break;
		}
	}
	if (s_idx >= 0) {
		for (let i = s_idx + 1; i < length(lines); i++) {
			if (match(lines[i], /^  # -{10,}/)) {
				e_idx = i;
				while (e_idx > s_idx && trim(lines[e_idx - 1]) == '')
					e_idx--;
				break;
			}
		}
	}
	if (s_idx < 0 || e_idx <= s_idx)
		die('Failed to locate upstream section boundaries in config.yaml\n');

	let out_lines = [];
	for (let i = 0; i < length(lines); i++) {
		if (i == s_idx)
			push(out_lines, '  # BEGIN MANAGED UPSTREAMS');
		push(out_lines, lines[i]);
		if (i == e_idx - 1)
			push(out_lines, '  # END MANAGED UPSTREAMS');
	}
	updated = join('\n', out_lines);
	changed = true;
	print('[patch] Wrapped forward_local/forward_native/forward_remote with MANAGED UPSTREAMS markers\n');
}

// 5. 注入无侵入 metrics_collector 埋点
if (index(updated, 'metrics_collector total') < 0) {
	function must_replace(text, find, rep, label) {
		let res = replace_once_literal(text, find, rep);
		if (res == null)
			die(`Failed to match ${label} block\n`);
		return res;
	}

	let t_ql = '  - tag: query_local\n    type: sequence\n    args:\n      - exec: $forward_local';
	let r_ql = '  - tag: query_local\n    type: sequence\n    args:\n      - exec: metrics_collector local\n      - exec: $forward_local';
	updated = must_replace(updated, t_ql, r_ql, 'query_local');

	let t_qr = '  - tag: query_remote\n    type: sequence\n    args:\n      - matches: qtype 28\n        exec: reject 0\n      - exec: $forward_remote\n      - exec: ttl 300-3600\n      - exec: accept';
	let r_qr = t_qr + '\n\n' +
		'  # 4.2b 指标统计辅助子流程（无侵入包装，避免 fallback always_standby 并发重复计数）\n' +
		'  - tag: query_remote_counted\n' +
		'    type: sequence\n' +
		'    args:\n' +
		'      - exec: metrics_collector remote\n' +
		'      - exec: goto query_remote\n\n' +
		'  - tag: accept_hosts\n' +
		'    type: sequence\n' +
		'    args:\n' +
		'      - exec: metrics_collector hosts\n' +
		'      - exec: accept\n\n' +
		'  - tag: reject_ad\n' +
		'    type: sequence\n' +
		'    args:\n' +
		'      - exec: metrics_collector ad_block\n' +
		'      - exec: reject 3\n\n' +
		'  - tag: accept_fallback_local\n' +
		'    type: sequence\n' +
		'    args:\n' +
		'      - exec: metrics_collector fallback_local\n' +
		'      - exec: ttl 300-3600\n' +
		'      - exec: accept';
	updated = must_replace(updated, t_qr, r_qr, 'query_remote');

	let t_ns = '  - tag: native_sequence\n    type: sequence\n    args:\n      - exec: $cache_native';
	let r_ns = '  - tag: native_sequence\n    type: sequence\n    args:\n      - exec: metrics_collector native\n      - exec: $cache_native';
	updated = must_replace(updated, t_ns, r_ns, 'native_sequence');

	let t_ms = '  - tag: main_sequence\n    type: sequence\n    args:\n';
	let r_ms = '  - tag: main_sequence\n    type: sequence\n    args:\n' +
		'      # 5.0 全链路总查询与端到端延迟统计\n' +
		'      - exec: metrics_collector total\n\n';
	updated = must_replace(updated, t_ms, r_ms, 'main_sequence');

	let t_hosts = '      - exec: $local_hosts\n      - matches: has_resp\n        exec: accept';
	let r_hosts = '      - exec: $local_hosts\n      - matches: has_resp\n        exec: goto accept_hosts';
	updated = must_replace(updated, t_hosts, r_hosts, 'local_hosts');

	let t_ad = '      - matches:\n          - qname $ad_domains\n          - "!qname $custom_allow"\n        exec: reject 3';
	let r_ad = '      - matches:\n          - qname $ad_domains\n          - "!qname $custom_allow"\n        exec: goto reject_ad';
	updated = must_replace(updated, t_ad, r_ad, 'ad_domains');

	let t_cr = '      - matches: qname $custom_remote\n        exec: goto query_remote';
	let r_cr = '      - matches: qname $custom_remote\n        exec: goto query_remote_counted';
	updated = must_replace(updated, t_cr, r_cr, 'custom_remote');

	let t_gp = '      - matches: qname $geosite_proxy\n        exec: goto query_remote';
	let r_gp = '      - matches: qname $geosite_proxy\n        exec: goto query_remote_counted';
	updated = must_replace(updated, t_gp, r_gp, 'geosite_proxy');

	let t_fb = '      - exec: $fallback_cn_remote\n      - exec: ttl 300-3600\n      - exec: accept';
	let r_fb = '      - exec: $fallback_cn_remote\n      - matches: resp_ip $geoip_cn\n        exec: goto accept_fallback_local\n      - exec: metrics_collector fallback_remote\n      - exec: ttl 300-3600\n      - exec: accept';
	updated = must_replace(updated, t_fb, r_fb, 'fallback_cn_remote');

	changed = true;
	print('[patch] Injected non-intrusive metrics_collector hooks\n');
}

if (changed) {
	atomic_write(CONFIG_PATH, updated);
	print(`[patch] Updated ${CONFIG_PATH} successfully\n`);
} else {
	print(`[patch] ${CONFIG_PATH} already patched, no changes needed\n`);
}
