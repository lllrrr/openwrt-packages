#!/usr/bin/env ucode
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Charles Chan <hollidgelongsun157@gmail.com>

'use strict';

import {
	access, chmod, dirname, lsdir, lstat, mkdir,
	popen, readfile, rename, rmdir, stat, unlink, writefile
} from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';

const WIZARD_ROOT = '/etc/opengnb/wizard';
const GNB_CRYPTO_BIN = '/usr/sbin/gnb_crypto';
const GNB_CTL_BIN = '/usr/sbin/gnb_ctl';
const INIT_SCRIPT = '/etc/init.d/opengnb';

function shell_quote(s) {
	if (s == null || s == '')
		return "''";
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function is_valid_section_id(s) {
	return (type(s) == 'string' && match(s, /^[A-Za-z0-9_]{1,32}$/) != null);
}

function is_valid_wizard_nodeid(s) {
	if (type(s) != 'string' || match(s, /^1[0-2][0-9]{2}$/) == null)
		return false;
	const n = +s;
	return (n >= 1001 && n <= 1254);
}

function is_safe_opengnb_dir(path) {
	if (type(path) != 'string' || !length(path))
		return false;
	if (match(path, /^\/etc\/opengnb\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/) == null)
		return false;
	const parts = split(path, '/');
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '..' || parts[i] == '.')
			return false;
	}
	let cur = '/etc/opengnb';
	const lst_root = lstat(cur);
	if (lst_root && lst_root.type == 'lnk')
		return false;
	for (let i = 3; i < length(parts); i++) {
		cur += '/' + parts[i];
		const lst = lstat(cur);
		if (lst && lst.type == 'lnk')
			return false;
	}
	return true;
}

function is_safe_map_path(path) {
	if (type(path) != 'string' || !length(path))
		return false;
	if (match(path, /^\/(tmp|var|run|etc\/opengnb)\/[A-Za-z0-9._\/-]+$/) == null)
		return false;
	const parts = split(path, '/');
	for (let i = 0; i < length(parts); i++) {
		if (parts[i] == '..')
			return false;
	}
	return true;
}

function mkdir_p(path, dir_mode, leaf_mode) {
	const parts = split(path, '/');
	let cur = '';
	for (let i = 0; i < length(parts); i++) {
		if (!length(parts[i]))
			continue;
		cur += '/' + parts[i];
		const st = stat(cur);
		if (!st) {
			if (!mkdir(cur, dir_mode ?? 0755))
				return false;
		}
		else if (st.type != 'directory') {
			return false;
		}
	}
	if (leaf_mode != null)
		chmod(path, leaf_mode);
	return true;
}

function rm_tree_wizard(path) {
	if (type(path) != 'string' || index(path, WIZARD_ROOT + '/') != 0)
		return false;
	const lst = lstat(path);
	if (!lst)
		return true;
	if (lst.type != 'directory')
		return unlink(path);

	const entries = lsdir(path) || [];
	for (let i = 0; i < length(entries); i++) {
		const name = entries[i];
		if (name == '.' || name == '..')
			continue;
		rm_tree_wizard(path + '/' + name);
	}
	return rmdir(path);
}

function copy_file(src, dst, mode) {
	const content = readfile(src);
	if (content == null)
		return false;
	if (!mkdir_p(dirname(dst), 0755))
		return false;
	if (writefile(dst, content) == null)
		return false;
	if (mode != null)
		chmod(dst, mode);
	return true;
}

function find_conf_value(conf_text, key) {
	if (type(conf_text) != 'string' || !length(conf_text))
		return '';
	const lines = split(conf_text, '\n');
	const prefix = key + ' ';
	const prefix_tab = key + '\t';
	for (let i = 0; i < length(lines); i++) {
		const l = trim(lines[i]);
		if (!length(l) || index(l, '#') == 0)
			continue;
		if (index(l, prefix) == 0 || index(l, prefix_tab) == 0) {
			const val = trim(substr(l, length(key)));
			if (length(val))
				return split(val, /[ \t#]/)[0];
		}
	}
	return '';
}

function extract_listen_port(listen_val) {
	if (type(listen_val) != 'string' || !length(listen_val))
		return 9001;
	const m = match(trim(listen_val), /([0-9]{1,5})$/);
	if (!m)
		return 9001;
	const p = +m[1];
	return (p >= 1 && p <= 65535) ? p : 9001;
}

function resolve_map_file(sec) {
	const name = sec['.name'];
	const mode = sec.mode || 'full';

	if (sec.ctl_block && is_safe_map_path(sec.ctl_block))
		return sec.ctl_block;

	if (mode == 'full') {
		const conf_dir = sec.conf_dir || ('/etc/opengnb/' + name);
		const default_map = conf_dir + '/gnb.map';
		if (access(default_map))
			return default_map;

		const tmp_map = '/tmp/gnb.' + name + '.map';
		if (access(tmp_map))
			return tmp_map;

		const node_conf = readfile(conf_dir + '/node.conf');
		if (node_conf) {
			const lines = split(node_conf, '\n');
			for (let i = 0; i < length(lines); i++) {
				const m = match(trim(lines[i]), /^ctl-block[ \t]+([^ \t#]+)$/);
				if (m && is_safe_map_path(m[1]) && access(m[1]))
					return m[1];
			}
		}
		return default_map;
	}

	const port = extract_listen_port(sec.listen);
	return '/tmp/gnb.' + port + '.map';
}

function parse_gnb_ctl_status(raw) {
	const parsed = {
		conf_dir: null,
		node_num: 0,
		wan4_port: 0,
		wan6_port: 0,
		local_nodeid: null,
		nodes: [],
		raw_sanitized: ''
	};

	if (type(raw) != 'string' || !length(raw))
		return parsed;

	const clean_lines = [];
	const all_lines = split(raw, '\n');
	for (let i = 0; i < length(all_lines); i++) {
		const line = all_lines[i];
		if (match(line, /^(shared_secret_sha512|crypto_key|key512)[ \t]/))
			continue;
		push(clean_lines, line);
	}
	parsed.raw_sanitized = join('\n', clean_lines);

	const blocks = split(parsed.raw_sanitized, '====================');
	if (length(blocks) > 0) {
		const hdr = blocks[0];
		let m;
		if ((m = match(hdr, /conf->conf_dir\[([^]]*)\]/)) != null)
			parsed.conf_dir = m[1];
		if ((m = match(hdr, /node_num\[([0-9]+)\]/)) != null)
			parsed.node_num = +m[1];
		if ((m = match(hdr, /wan4_port\[([0-9]+)\]/)) != null)
			parsed.wan4_port = +m[1];
		if ((m = match(hdr, /wan6_port\[([0-9]+)\]/)) != null)
			parsed.wan6_port = +m[1];
	}

	for (let b = 1; b < length(blocks); b++) {
		const lines = split(blocks[b], '\n');
		const node = {
			nodeid: null,
			tun_ipv4: '',
			tun_ipv6: '',
			wan_ipv4: '',
			wan_ipv6: '',
			in_bytes: 0,
			in_human: '0 B',
			out_bytes: 0,
			out_human: '0 B',
			ipv4_status: 'InDirect',
			ipv6_status: 'InDirect',
			conn_state: 'indirect',
			latency4_usec: 0,
			latency6_usec: 0,
			ping_ts: '',
			detect_count: 0,
			public_key: ''
		};

		for (let i = 0; i < length(lines); i++) {
			const l = trim(lines[i]);
			if (!length(l))
				continue;
			let m;
			if ((m = match(l, /^node[ \t]+([0-9]+)$/)) != null)
				node.nodeid = m[1];
			else if ((m = match(l, /^tun_ipv4[ \t]+(.+)$/)) != null)
				node.tun_ipv4 = trim(m[1]);
			else if ((m = match(l, /^tun_ipv6[ \t]+(.+)$/)) != null)
				node.tun_ipv6 = trim(m[1]);
			else if ((m = match(l, /^wan_ipv4[ \t]+(.+)$/)) != null)
				node.wan_ipv4 = trim(m[1]);
			else if ((m = match(l, /^wan_ipv6[ \t]+(.+)$/)) != null)
				node.wan_ipv6 = trim(m[1]);
			else if ((m = match(l, /^in[ \t]+([0-9]+)[ \t]+\(([^)]+)\)$/)) != null) {
				node.in_bytes = +m[1];
				node.in_human = m[2];
			}
			else if ((m = match(l, /^out[ \t]+([0-9]+)[ \t]+\(([^)]+)\)$/)) != null) {
				node.out_bytes = +m[1];
				node.out_human = m[2];
			}
			else if ((m = match(l, /^public_key[ \t]+([0-9a-fA-F]+)$/)) != null)
				node.public_key = m[1];
			else if ((m = match(l, /^ipv4[ \t]+(.+)$/)) != null)
				node.ipv4_status = trim(m[1]);
			else if ((m = match(l, /^ipv6[ \t]+(.+)$/)) != null)
				node.ipv6_status = trim(m[1]);
			else if ((m = match(l, /^addr4_ping_latency_usec[: \t]+([0-9]+)$/)) != null)
				node.latency4_usec = +m[1];
			else if ((m = match(l, /^addr6_ping_latency_usec[: \t]+([0-9]+)$/)) != null)
				node.latency6_usec = +m[1];
			else if ((m = match(l, /^ping_ts_sec:[0-9]+\(([^)]+)\)$/)) != null)
				node.ping_ts = m[1];
			else if ((m = match(l, /^detect_count[ \t]+([0-9]+)$/)) != null)
				node.detect_count = +m[1];
		}

		if (node.nodeid != null) {
			if (node.ipv4_status == 'Local node' || node.ipv6_status == 'Local node') {
				node.conn_state = 'local';
				parsed.local_nodeid = node.nodeid;
			}
			else if (index(node.ipv4_status, 'Direct') == 0 || index(node.ipv6_status, 'Direct') == 0) {
				node.conn_state = 'direct';
			}
			else {
				node.conn_state = 'indirect';
			}
			push(parsed.nodes, node);
		}
	}

	return parsed;
}

function validate_subnet_prefix(s) {
	if (type(s) != 'string')
		return false;
	const m = match(trim(s), /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);
	if (!m)
		return false;
	for (let i = 1; i <= 3; i++) {
		const v = +m[i];
		if (v < 0 || v > 255)
			return false;
	}
	return true;
}

function validate_netmask(s) {
	if (type(s) != 'string')
		return false;
	const valid = [
		'255.0.0.0', '255.128.0.0', '255.192.0.0', '255.224.0.0',
		'255.240.0.0', '255.248.0.0', '255.252.0.0', '255.254.0.0',
		'255.255.0.0', '255.255.128.0', '255.255.192.0', '255.255.224.0',
		'255.255.240.0', '255.255.248.0', '255.255.252.0', '255.255.254.0',
		'255.255.255.0', '255.255.255.128', '255.255.255.192', '255.255.255.224',
		'255.255.255.240', '255.255.255.248', '255.255.255.252'
	];
	return (index(valid, trim(s)) >= 0);
}

function normalize_index_entry(val) {
	if (type(val) != 'string')
		return null;
	const s = trim(val);
	if (!length(s))
		return '';

	const m = match(s, /^([^|/ \t\r\n]+)[|/]([0-9]{1,5})$/);
	if (!m)
		return null;
	const host = replace(replace(m[1], /^\[/, ''), /\]$/, '');
	const port = +m[2];
	if (!length(host) || port < 1 || port > 65535)
		return null;
	if (match(host, /^[A-Za-z0-9.:-]+$/) == null)
		return null;
	return host + '|' + port;
}

function sanitize_multiline_conf(text) {
	if (type(text) != 'string')
		return '';
	return join('\n', split(replace(text, /\r/g, ''), '\n'));
}

function generate_one_keypair(nodeid, staging_keys) {
	const priv = staging_keys + '/' + nodeid + '.private';
	const pub = staging_keys + '/' + nodeid + '.public';
	const rc = system([GNB_CRYPTO_BIN, '-c', '-p', priv, '-k', pub]);
	if (rc != 0)
		return false;
	const priv_raw = readfile(priv) || '';
	const pub_raw = readfile(pub) || '';
	if (!length(priv_raw) || !length(pub_raw))
		return false;
	chmod(priv, 0600);
	chmod(pub, 0600);
	return true;
}

// Scan <WIZARD_ROOT>/staging/keys and compare against planned node count (1001..1000+n_count)
function scan_wizard_keys(n_count) {
	const planned = (n_count >= 2 && n_count <= 254) ? n_count : 3;
	const staging_dir = WIZARD_ROOT + '/staging';
	const staging_keys = staging_dir + '/keys';

	if (access(WIZARD_ROOT)) {
		mkdir_p(staging_keys, 0700, 0700);
		chmod(staging_dir, 0700);
		chmod(staging_keys, 0700);
	}

	const key_entries = sort(lsdir(staging_keys) || []);
	let has_any_file = false;
	for (let i = 0; i < length(key_entries); i++) {
		if (key_entries[i] != '.' && key_entries[i] != '..') {
			has_any_file = true;
			break;
		}
	}

	// Migrate legacy per-node security keys into staging/keys if staging/keys is empty
	if (!has_any_file && access(WIZARD_ROOT)) {
		const root_entries = sort(lsdir(WIZARD_ROOT) || []);
		for (let i = 0; i < length(root_entries); i++) {
			const m = match(root_entries[i], /^node_([0-9]+)$/);
			if (!m)
				continue;
			const nid = m[1];
			const ex_priv = WIZARD_ROOT + '/node_' + nid + '/security/' + nid + '.private';
			const ex_pub = WIZARD_ROOT + '/node_' + nid + '/security/' + nid + '.public';
			if (access(ex_priv) && access(ex_pub)) {
				mkdir_p(staging_keys, 0700, 0700);
				copy_file(ex_priv, staging_keys + '/' + nid + '.private', 0600);
				copy_file(ex_pub, staging_keys + '/' + nid + '.public', 0600);
				has_any_file = true;
			}
		}
	}

	const final_entries = sort(lsdir(staging_keys) || []);
	const key_ids = [];
	const key_set = {};
	for (let i = 0; i < length(final_entries); i++) {
		const name = final_entries[i];
		if (name == '.' || name == '..')
			continue;
		has_any_file = true;
		const m = match(name, /^([0-9]+)\.private$/);
		if (!m)
			continue;
		const nid = m[1];
		const pub_path = staging_keys + '/' + nid + '.public';
		const priv_path = staging_keys + '/' + nid + '.private';
		if (access(pub_path) && length(readfile(priv_path) || '') > 0 && length(readfile(pub_path) || '') > 0) {
			push(key_ids, nid);
			key_set[nid] = true;
		}
	}

	let matched = 0;
	for (let i = 1; i <= planned; i++) {
		const nid = '' + (1000 + i);
		if (key_set[nid])
			matched++;
	}

	let missing = planned - matched;
	if (missing < 0)
		missing = 0;

	let last_backup = '';
	const stg_entries = sort(lsdir(staging_dir) || []);
	for (let i = 0; i < length(stg_entries); i++) {
		if (match(stg_entries[i], /^keys_[0-9]{8}_[0-9]{6}/))
			last_backup = staging_dir + '/' + stg_entries[i];
	}

	return {
		keys_dir: staging_keys,
		total: length(key_ids),
		matched,
		missing,
		has_any_file,
		key_ids,
		last_backup
	};
}

function lc_tag(lang) {
	if (type(lang) != 'string')
		return 'en';
	const s = lc(trim(lang));
	if (index(s, 'zh') == 0 || index(s, 'cn') == 0)
		return 'zh';
	if (index(s, 'ja') == 0)
		return 'ja';
	return 'en';
}

function build_deploy_doc(cfg, lang) {
	const t = localtime();
	const gen_time = sprintf('%04d-%02d-%02d %02d:%02d:%02d',
		t.year, t.mon, t.mday, t.hour, t.min, t.sec);
	const n_count = cfg.node_num;
	const max_id = 1000 + n_count;
	const idx_list = [];
	if (length(cfg.idx1))
		push(idx_list, cfg.idx1);
	if (length(cfg.idx2))
		push(idx_list, cfg.idx2);
	if (length(cfg.idx3))
		push(idx_list, cfg.idx3);
	const idx_summary = length(idx_list) ? join(', ', idx_list) : '(none)';
	const lc = lc_tag(lang);

	const lines = [];
	if (lc == 'zh') {
		push(lines,
			'# OpenGNB 网络部署指南',
			'',
			'> 生成时间：` ' + gen_time + ' `  ',
			'> 配置目录：`' + WIZARD_ROOT + '`',
			'',
			'## 1. 本次网络规划总览',
			'',
			'| 项目 | 参数值 |',
			'| :--- | :--- |',
			'| 规划节点数 | ' + n_count + '（`node_1001` ~ `node_' + max_id + '`） |',
			'| 虚拟私网网段 | `' + cfg.subnet + '.x` / `' + cfg.netmask + '` |',
			'| Index 寻址地址 | `' + idx_summary + '` |',
			'| 起始监听端口 | UDP `' + cfg.listen_base + '`（依次递增） |',
			'| 节点运行参数 | MTU=`' + cfg.mtu + '`, multi-socket=`' + cfg.multi_socket + '`, unified-forwarding=`' + cfg.unified_fwd + '`, crypto=`' + cfg.crypto + '`, zip=`' + cfg.zip + '` |',
			'',
			'## 2. 节点分配清单',
			'',
			'| NodeID | 虚拟私网 IP | UDP 监听端口 | 角色 | 配置包目录 |',
			'| :--- | :--- | :--- | :--- | :--- |'
		);
		for (let i = 1; i <= n_count; i++) {
			const nid = 1000 + i;
			const port = cfg.listen_base + i - 1;
			const role = (i == 1) ? 'Index 节点' : 'Peer 节点';
			push(lines, sprintf('| `%d` | `%s.%d` | `%d` | %s | `node_%d/` |',
				nid, cfg.subnet, i, port, role, nid));
		}
		push(lines,
			'',
			'## 3. 快速部署步骤',
			'',
			'### 步骤 1：分发各节点独立配置包',
			'将对应的 `node_<ID>/` 目录（或从 LuCI 向导下载的 `opengnb-node_<ID>.tar.gz`）上传至各台目标设备。切勿将某节点的 `security/*.private` 分发给其他节点，并保持权限 `600`：',
			'',
			'```bash',
			'# OpenWrt 节点（配合 procd UCI 服务，以节点 1002 为例）',
			'tar -xzf opengnb-node_1002.tar.gz -C /etc/opengnb/',
			'mv /etc/opengnb/node_1002 /etc/opengnb/main',
			'/etc/init.d/opengnb restart',
			'',
			'# 通用 Linux 服务器节点（以 Index 节点 1001 为例）',
			'ssh root@<HOST_IP> "mkdir -p /opt/gnb/bin /opt/gnb/conf"',
			'scp -r "' + WIZARD_ROOT + '/node_1001" root@<HOST_IP>:/opt/gnb/conf/',
			'```',
			'',
			'### 步骤 2：防火墙与端口放行',
			'- **Index 节点（`1001`）**：需在公网服务器防火墙 / 安全组放行入站 **UDP `' + cfg.listen_base + '`**；',
			'- **Peer 节点（`1002` ~ `' + max_id + '`）**：需允许 UDP 出站访问 Index 节点；如节点本身有公网 IP，也可放行对应 UDP 端口。',
			'- 若生成时未填写 Index 地址，请先编辑各 Peer 节点的 `address.conf` 填入真实公网 `IP|端口`。',
			'',
			'### 步骤 3：启动节点（通用 Linux）',
			'首次验证建议前台加 `-V` 观察日志，确认正常后改用 `-d` 后台守护运行（OpenWrt 节点可直接在 LuCI **实例管理** 中一键启动）：',
			'',
			'```bash',
			'# 前台调试启动（以节点 1001 为例）',
			'sudo /opt/gnb/bin/gnb -c /opt/gnb/conf/node_1001 -V',
			'',
			'# 后台守护进程启动',
			'sudo /opt/gnb/bin/gnb -c /opt/gnb/conf/node_1001 -d',
			'```',
			'',
			'### 步骤 4：检查状态与连通性验证',
			'```bash',
			'# 查看共享内存控制块中的节点连接状态（出现 Direct Point to Point 表示 P2P 直连成功）',
			'gnb_ctl -b /tmp/gnb.1002.map -s',
			'',
			'# 仅列出已直连的在线对端',
			'gnb_ctl -b /tmp/gnb.1002.map -s -o',
			'',
			'# 在节点 1002 上测试连通节点 1001',
			'ping -c 4 ' + cfg.subnet + '.1',
			'```',
			'',
			'## 4. 密钥安全与后续扩容',
			'- 全网母版与公私钥保存在 `' + WIZARD_ROOT + '/staging/keys/`（含历史备份 `keys_*`），**请妥善离线备份，切勿提交到公开 Git 仓库**。',
			'- 后续增加节点时，请保留 `staging/keys/` 目录，在向导 Step 4 中点击 **[补齐密钥]** 仅生成新增节点密钥，避免重新分发已有节点的公私钥。',
			''
		);
	}
	else if (lc == 'ja') {
		push(lines,
			'# OpenGNB ネットワーク配備ガイド',
			'',
			'> 生成日時: `' + gen_time + '`  ',
			'> 設定ディレクトリ: `' + WIZARD_ROOT + '`',
			'',
			'## 1. ネットワーク構成概要',
			'',
			'| 項目 | 設定値 |',
			'| :--- | :--- |',
			'| ノード数 | ' + n_count + ' (`node_1001` ~ `node_' + max_id + '`) |',
			'| 仮想サブネット | `' + cfg.subnet + '.x` / `' + cfg.netmask + '` |',
			'| Index アドレス | `' + idx_summary + '` |',
			'| 開始待受ポート | UDP `' + cfg.listen_base + '` (連番割当) |',
			'| ノード設定 | MTU=`' + cfg.mtu + '`, multi-socket=`' + cfg.multi_socket + '`, unified-forwarding=`' + cfg.unified_fwd + '`, crypto=`' + cfg.crypto + '`, zip=`' + cfg.zip + '` |',
			'',
			'## 2. ノード割当一覧',
			'',
			'| NodeID | 仮想 IP | UDP ポート | 役割 | 設定ディレクトリ |',
			'| :--- | :--- | :--- | :--- | :--- |'
		);
		for (let i = 1; i <= n_count; i++) {
			const nid = 1000 + i;
			const port = cfg.listen_base + i - 1;
			const role = (i == 1) ? 'Index ノード' : 'Peer ノード';
			push(lines, sprintf('| `%d` | `%s.%d` | `%d` | %s | `node_%d/` |',
				nid, cfg.subnet, i, port, role, nid));
		}
		push(lines,
			'',
			'## 3. 配備手順',
			'',
			'### 手順 1: 各ノード用設定パッケージの配布',
			'対応する `node_<ID>/` フォルダを対象ホストへ配置します（`security/*.private` は他ノードへ配布せず、権限 `600` を維持してください）：',
			'',
			'```bash',
			'ssh root@<HOST_IP> "mkdir -p /opt/gnb/bin /opt/gnb/conf"',
			'scp -r "' + WIZARD_ROOT + '/node_1001" root@<HOST_IP>:/opt/gnb/conf/',
			'```',
			'',
			'### 手順 2: ファイアウォール設定',
			'- **Index ノード (`1001`)**: 公開サーバーのファイアウォールで **UDP `' + cfg.listen_base + '`** の受信を許可してください。',
			'- **Peer ノード (`1002` ~ `' + max_id + '`)**: Index ノードへの UDP 送信を許可してください。',
			'',
			'### 手順 3: ノード起動と接続確認',
			'```bash',
			'sudo /opt/gnb/bin/gnb -c /opt/gnb/conf/node_1001 -d',
			'gnb_ctl -b /tmp/gnb.1002.map -s',
			'ping -c 4 ' + cfg.subnet + '.1',
			'```',
			'',
			'## 4. 鍵管理とノード増設',
			'- マスター鍵は `' + WIZARD_ROOT + '/staging/keys/` に保存されています。**公開リポジトリへ絶対にコミットしないでください。**',
			'- ノード増設時は `staging/keys/` を保持したまま Step 4 の **[鍵を補完]** を使用してください。',
			''
		);
	}
	else {
		push(lines,
			'# OpenGNB Deployment Guide',
			'',
			'> Generated at: `' + gen_time + '`  ',
			'> Config Dir: `' + WIZARD_ROOT + '`',
			'',
			'## 1. Network Summary',
			'',
			'| Item | Value |',
			'| :--- | :--- |',
			'| Total Nodes | ' + n_count + ' (`node_1001` ~ `node_' + max_id + '`) |',
			'| Virtual Subnet | `' + cfg.subnet + '.x` / `' + cfg.netmask + '` |',
			'| Index Addresses | `' + idx_summary + '` |',
			'| Base Listen Port | UDP `' + cfg.listen_base + '` (incremented per node) |',
			'| Node Parameters | MTU=`' + cfg.mtu + '`, multi-socket=`' + cfg.multi_socket + '`, unified-forwarding=`' + cfg.unified_fwd + '`, crypto=`' + cfg.crypto + '`, zip=`' + cfg.zip + '` |',
			'',
			'## 2. Node Allocation Table',
			'',
			'| NodeID | Virtual IP | UDP Port | Role | Package Dir |',
			'| :--- | :--- | :--- | :--- | :--- |'
		);
		for (let i = 1; i <= n_count; i++) {
			const nid = 1000 + i;
			const port = cfg.listen_base + i - 1;
			const role = (i == 1) ? 'Index Node' : 'Peer Node';
			push(lines, sprintf('| `%d` | `%s.%d` | `%d` | %s | `node_%d/` |',
				nid, cfg.subnet, i, port, role, nid));
		}
		push(lines,
			'',
			'## 3. Quick Deployment Steps',
			'',
			'### Step 1: Distribute Per-Node Packages',
			'Copy each `node_<ID>/` directory (or `opengnb-node_<ID>.tar.gz` downloaded from LuCI) to the target host. Never share `security/*.private` across nodes; keep permissions `600`:',
			'',
			'```bash',
			'# OpenWrt router node (example: node 1002)',
			'tar -xzf opengnb-node_1002.tar.gz -C /etc/opengnb/',
			'mv /etc/opengnb/node_1002 /etc/opengnb/main',
			'/etc/init.d/opengnb restart',
			'',
			'# Standard Linux host (example: Index node 1001)',
			'ssh root@<HOST_IP> "mkdir -p /opt/gnb/bin /opt/gnb/conf"',
			'scp -r "' + WIZARD_ROOT + '/node_1001" root@<HOST_IP>:/opt/gnb/conf/',
			'```',
			'',
			'### Step 2: Firewall & UDP Ports',
			'- **Index Node (`1001`)**: Allow inbound **UDP `' + cfg.listen_base + '`** in your public server firewall / security group.',
			'- **Peer Nodes (`1002` ~ `' + max_id + '`)**: Allow outbound UDP to the Index node. If Index addresses were left empty during generation, edit `address.conf` on each peer node first.',
			'',
			'### Step 3: Start Nodes (Standard Linux)',
			'Start in foreground with `-V` first to verify logs, then switch to `-d` for daemon mode (on OpenWrt routers, start directly from LuCI **Instances**):',
			'',
			'```bash',
			'sudo /opt/gnb/bin/gnb -c /opt/gnb/conf/node_1001 -V',
			'sudo /opt/gnb/bin/gnb -c /opt/gnb/conf/node_1001 -d',
			'```',
			'',
			'### Step 4: Verify Status & Connectivity',
			'```bash',
			'gnb_ctl -b /tmp/gnb.1002.map -s',
			'gnb_ctl -b /tmp/gnb.1002.map -s -o',
			'ping -c 4 ' + cfg.subnet + '.1',
			'```',
			'',
			'## 4. Key Security & Scaling Up',
			'- Master keys and backups are stored in `' + WIZARD_ROOT + '/staging/`. **Keep private keys offline and never commit them to public Git repositories.**',
			'- To add more nodes later, keep `staging/keys/` intact and click **[Add Missing Keys]** in Step 4 so existing node keys remain unchanged.',
			''
		);
	}

	return join('\n', lines);
}

function collect_wizard_nodes() {
	const nodes = [];
	const entries = sort(lsdir(WIZARD_ROOT) || []);
	const route_map = {};

	const route_raw = readfile(WIZARD_ROOT + '/staging/route.conf') || '';
	const rlines = split(route_raw, '\n');
	for (let i = 0; i < length(rlines); i++) {
		const rl = trim(rlines[i]);
		if (!length(rl) || index(rl, '#') == 0)
			continue;
		const parts = split(rl, '|');
		if (length(parts) >= 3 && !route_map[parts[0]])
			route_map[parts[0]] = { ip: parts[1], netmask: parts[2] };
	}

	for (let i = 0; i < length(entries); i++) {
		const m = match(entries[i], /^node_([0-9]+)$/);
		if (!m)
			continue;
		const nid = m[1];
		const ndir = WIZARD_ROOT + '/node_' + nid;
		const st = stat(ndir);
		if (!st || st.type != 'directory')
			continue;

		const nconf = readfile(ndir + '/node.conf') || '';
		const listen_port = find_conf_value(nconf, 'listen');

		const pub = trim(readfile(ndir + '/security/' + nid + '.public') || '');
		const has_priv = access(ndir + '/security/' + nid + '.private') ? true : false;
		const has_addr = access(ndir + '/address.conf') ? true : false;
		const rinfo = route_map[nid] || {};

		push(nodes, {
			nodeid: nid,
			role: (!has_addr && nid == '1001') ? 'index' : 'peer',
			virtual_ip: rinfo.ip || '',
			netmask: rinfo.netmask || '',
			listen_port: listen_port,
			public_key: pub,
			has_private_key: has_priv
		});
	}

	return nodes;
}

const methods = {
	get_status: {
		call: function() {
			const uci = cursor();
			const ubus = connect();
			let svc_instances = {};

			if (ubus) {
				const svc = ubus.call('service', 'list', { name: 'opengnb' });
				if (svc && svc.opengnb && svc.opengnb.instances)
					svc_instances = svc.opengnb.instances;
				ubus.disconnect();
			}

			const has_gnb = access('/usr/sbin/gnb') ? true : false;
			const has_ctl = access(GNB_CTL_BIN) ? true : false;
			const instances = [];

			uci.foreach('opengnb', 'instance', function(sec) {
				const name = sec['.name'];
				const enabled = (sec.enabled == '1' || sec.enabled == 'true');
				const mode = sec.mode || 'full';
				const conf_dir = (mode == 'full') ? (sec.conf_dir || ('/etc/opengnb/' + name)) : null;
				const proc = svc_instances[name] || null;
				const running = (proc && proc.running) ? true : false;
				const pid = (proc && proc.pid) ? proc.pid : null;
				const map_file = resolve_map_file(sec);
				const map_exists = is_safe_map_path(map_file) && access(map_file) ? true : false;

				let ifname = sec.ifname || '';
				if (!length(ifname) && conf_dir) {
					const nc = readfile(conf_dir + '/node.conf') || '';
					ifname = find_conf_value(nc, 'ifname');
				}
				const if_up = (length(ifname) && match(ifname, /^[A-Za-z0-9_.-]+$/) &&
					access('/sys/class/net/' + ifname)) ? true : false;

				let ctl_status = null;
				let ctl_error = null;
				if (has_ctl && map_exists) {
					const cmd = GNB_CTL_BIN + ' -b ' + shell_quote(map_file) + ' -s 2>&1';
					const p = popen(cmd, 'r');
					if (p) {
						const out = p.read('all') || '';
						p.close();
						if (index(out, 'open ctl block error') >= 0)
							ctl_error = trim(out);
						else
							ctl_status = parse_gnb_ctl_status(out);
					}
				}

				push(instances, {
					name,
					enabled,
					mode,
					conf_dir,
					nodeid: sec.nodeid || (ctl_status ? ctl_status.local_nodeid : null),
					ifname,
					if_up,
					listen: sec.listen || '',
					running,
					pid,
					map_file,
					map_exists,
					ctl: ctl_status,
					ctl_error
				});
			});

			uci.unload();
			return {
				installed: has_gnb,
				has_ctl,
				instances
			};
		}
	},

	get_instance_files: {
		args: { instance: '' },
		call: function(req) {
			const inst = req?.args?.instance;
			if (!is_valid_section_id(inst))
				return { error: 'Invalid instance name' };

			const uci = cursor();
			const sec = uci.get_all('opengnb', inst);
			uci.unload();

			const conf_dir = sec?.conf_dir || ('/etc/opengnb/' + inst);
			if (!is_safe_opengnb_dir(conf_dir))
				return { error: 'Configuration directory must reside under /etc/opengnb/' };

			const node_conf = readfile(conf_dir + '/node.conf') || '';
			const route_conf = readfile(conf_dir + '/route.conf') || '';
			const address_conf = readfile(conf_dir + '/address.conf') || '';

			let nodeid = find_conf_value(node_conf, 'nodeid');

			let public_key = '';
			let has_private_key = false;
			if (length(nodeid)) {
				public_key = trim(readfile(conf_dir + '/security/' + nodeid + '.public') || '');
				has_private_key = access(conf_dir + '/security/' + nodeid + '.private') ? true : false;
			}
			else {
				const sec_files = lsdir(conf_dir + '/security') || [];
				for (let i = 0; i < length(sec_files); i++) {
					const pm = match(sec_files[i], /^([0-9]+)\.public$/);
					if (pm) {
						nodeid = pm[1];
						public_key = trim(readfile(conf_dir + '/security/' + sec_files[i]) || '');
						has_private_key = access(conf_dir + '/security/' + nodeid + '.private') ? true : false;
						break;
					}
				}
			}

			const peers = [];
			const ed_files = sort(lsdir(conf_dir + '/ed25519') || []);
			for (let i = 0; i < length(ed_files); i++) {
				const em = match(ed_files[i], /^([0-9]+)\.public$/);
				if (em) {
					push(peers, {
						nodeid: em[1],
						public_key: trim(readfile(conf_dir + '/ed25519/' + ed_files[i]) || '')
					});
				}
			}

			return {
				instance: inst,
				conf_dir,
				nodeid,
				public_key,
				has_private_key,
				peers,
				node_conf,
				route_conf,
				address_conf
			};
		}
	},

	save_instance_files: {
		args: {
			instance: '',
			node_conf: '',
			route_conf: '',
			address_conf: '',
			generate_key: false,
			nodeid: ''
		},
		call: function(req) {
			const inst = req?.args?.instance;
			if (!is_valid_section_id(inst))
				return { error: 'Invalid instance name' };

			const uci = cursor();
			const sec = uci.get_all('opengnb', inst);
			uci.unload();

			const conf_dir = sec?.conf_dir || ('/etc/opengnb/' + inst);
			if (!is_safe_opengnb_dir(conf_dir))
				return { error: 'Configuration directory must reside under /etc/opengnb/' };

			if (!mkdir_p(conf_dir, 0755, 0755) ||
			    !mkdir_p(conf_dir + '/security', 0755, 0700) ||
			    !mkdir_p(conf_dir + '/ed25519', 0755, 0700))
				return { error: 'Failed to create configuration directories' };

			const node_conf = sanitize_multiline_conf(req?.args?.node_conf || '');
			const route_conf = sanitize_multiline_conf(req?.args?.route_conf || '');
			const address_conf = sanitize_multiline_conf(req?.args?.address_conf || '');

			if (length(node_conf) && writefile(conf_dir + '/node.conf', node_conf) == null)
				return { error: 'Failed to write node.conf' };
			if (writefile(conf_dir + '/route.conf', route_conf) == null)
				return { error: 'Failed to write route.conf' };
			if (writefile(conf_dir + '/address.conf', address_conf) == null)
				return { error: 'Failed to write address.conf' };

			let nid = '' + (req?.args?.nodeid || '');
			if (!length(nid))
				nid = find_conf_value(node_conf, 'nodeid');

			let public_key = '';
			if (req?.args?.generate_key) {
				if (match(nid, /^[0-9]{1,10}$/) == null)
					return { error: 'Valid numeric nodeid is required to generate Ed25519 keys' };
				if (!access(GNB_CRYPTO_BIN))
					return { error: 'gnb_crypto binary not found at ' + GNB_CRYPTO_BIN };

				const priv = conf_dir + '/security/' + nid + '.private';
				const pub = conf_dir + '/security/' + nid + '.public';
				const rc = system([GNB_CRYPTO_BIN, '-c', '-p', priv, '-k', pub]);
				if (rc != 0 || !access(priv) || !access(pub))
					return { error: 'gnb_crypto key generation failed (rc=' + rc + ')' };
				chmod(priv, 0600);
				chmod(pub, 0600);
				public_key = trim(readfile(pub) || '');
			}
			else if (match(nid, /^[0-9]{1,10}$/)) {
				public_key = trim(readfile(conf_dir + '/security/' + nid + '.public') || '');
			}

			return {
				ok: true,
				conf_dir,
				nodeid: nid,
				public_key
			};
		}
	},

	service_action: {
		args: { action: '' },
		call: function(req) {
			const act = req?.args?.action;
			if (index(['start', 'stop', 'restart', 'reload'], act) < 0)
				return { error: 'Unsupported service action' };
			if (!access(INIT_SCRIPT))
				return { error: 'Init script not found: ' + INIT_SCRIPT };

			const rc = system([INIT_SCRIPT, act]);
			return { ok: (rc == 0), code: rc };
		}
	},

	wizard_state: {
		call: function() {
			const uci = cursor();
			const uci_instances = [];
			uci.foreach('opengnb', 'instance', function(sec) {
				push(uci_instances, {
					name: sec['.name'],
					mode: sec.mode || 'full',
					enabled: (sec.enabled == '1' || sec.enabled == 'true'),
					conf_dir: sec.conf_dir || ('/etc/opengnb/' + sec['.name'])
				});
			});
			uci.unload();

			let meta = null;
			const meta_raw = readfile(WIZARD_ROOT + '/staging/wizard_meta.json');
			if (meta_raw) {
				try {
					meta = json(meta_raw);
				}
				catch (e) {
					meta = null;
				}
			}

			const kscan = scan_wizard_keys(meta?.node_num ?? 3);
			const nodes = collect_wizard_nodes();

			return {
				wizard_root: WIZARD_ROOT,
				has_crypto_bin: access(GNB_CRYPTO_BIN) ? true : false,
				keys: kscan,
				has_existing_keys: (kscan.total > 0),
				existing_key_count: kscan.total,
				staging_route_conf: readfile(WIZARD_ROOT + '/staging/route.conf') || '',
				staging_address_conf: readfile(WIZARD_ROOT + '/staging/address.conf') || '',
				staging_node_conf: readfile(WIZARD_ROOT + '/staging/node.conf') || '',
				deploy_doc: readfile(WIZARD_ROOT + '/OpenGNB_DEPLOY.md') || '',
				meta,
				nodes,
				uci_instances
			};
		}
	},

	wizard_keys: {
		args: {
			action: 'create',
			node_num: 3
		},
		call: function(req) {
			const act = '' + (req?.args?.action || 'create');
			const n_count = +(req?.args?.node_num ?? 3);

			if (index(['create', 'rebuild', 'fill'], act) < 0)
				return { error: 'Unsupported key action' };
			if (n_count < 2 || n_count > 254)
				return { error: 'Node count must be an integer between 2 and 254' };
			if (!access(GNB_CRYPTO_BIN))
				return { error: 'gnb_crypto binary not found at ' + GNB_CRYPTO_BIN };

			const staging_dir = WIZARD_ROOT + '/staging';
			const staging_keys = staging_dir + '/keys';
			if (!mkdir_p(staging_keys, 0700, 0700))
				return { error: 'Failed to prepare wizard staging keys directory' };
			chmod(staging_dir, 0700);
			chmod(staging_keys, 0700);

			const before = scan_wizard_keys(n_count);

			if (act == 'fill') {
				let created = 0;
				for (let i = 1; i <= n_count; i++) {
					const nid = '' + (1000 + i);
					const priv = staging_keys + '/' + nid + '.private';
					const pub = staging_keys + '/' + nid + '.public';
					if (!access(priv) || !access(pub) ||
					    !length(readfile(priv) || '') || !length(readfile(pub) || '')) {
						if (!generate_one_keypair(nid, staging_keys))
							return { error: 'Failed to generate Ed25519 keypair for node ' + nid };
						created++;
					}
				}
				return {
					ok: true,
					action: 'fill',
					created_count: created,
					backup_dir: null,
					keys: scan_wizard_keys(n_count)
				};
			}

			// 'create' or 'rebuild': never overwrite existing keys; timestamp-backup first
			let backup_dir = null;
			if (before.has_any_file) {
				const t = localtime();
				const ts = sprintf('%04d%02d%02d_%02d%02d%02d',
					t.year, t.mon, t.mday, t.hour, t.min, t.sec);
				let bak = staging_dir + '/keys_' + ts;
				if (access(bak)) {
					let sfx = 1;
					while (access(bak + '_' + sfx))
						sfx++;
					bak = bak + '_' + sfx;
				}
				if (!rename(staging_keys, bak))
					return { error: 'Failed to backup existing keys to ' + bak };
				chmod(bak, 0700);
				backup_dir = bak;

				if (!mkdir_p(staging_keys, 0700, 0700))
					return { error: 'Failed to recreate staging/keys directory' };
				chmod(staging_keys, 0700);
			}

			for (let i = 1; i <= n_count; i++) {
				const nid = '' + (1000 + i);
				if (!generate_one_keypair(nid, staging_keys))
					return { error: 'Failed to generate Ed25519 keypair for node ' + nid };
			}

			return {
				ok: true,
				action: backup_dir ? 'rebuild' : 'create',
				created_count: n_count,
				backup_dir,
				keys: scan_wizard_keys(n_count)
			};
		}
	},

	wizard_generate: {
		args: {
			node_num: 3,
			subnet: '10.1.0',
			netmask: '255.255.255.0',
			idx1: '',
			idx2: '',
			idx3: '',
			passcode: '0x1001',
			listen_base: 9001,
			mtu: 1400,
			multi_socket: 'on',
			unified_fwd: 'auto',
			crypto: 'xor',
			zip: 'off',
			custom_route_conf: '',
			custom_address_conf: '',
			custom_node_conf: '',
			lang: 'zh_CN'
		},
		call: function(req) {
			const a = req?.args || {};
			const n_count = +(a.node_num ?? 3);
			const subnet = trim('' + (a.subnet ?? '10.1.0'));
			const netmask = trim('' + (a.netmask ?? '255.255.255.0'));
			const listen_base = +(a.listen_base ?? 9001);
			const mtu = +(a.mtu ?? 1400);
			const passcode = trim('' + (a.passcode ?? '0x1001'));
			const multi_sock = '' + (a.multi_socket ?? 'on');
			const unified_fwd = '' + (a.unified_fwd ?? 'auto');
			const crypto = '' + (a.crypto ?? 'xor');
			const zip = '' + (a.zip ?? 'off');
			const lang = '' + (a.lang ?? 'zh_CN');

			if (n_count < 2 || n_count > 254)
				return { error: 'Node count must be an integer between 2 and 254' };
			if (!validate_subnet_prefix(subnet))
				return { error: 'Subnet prefix must be 3 valid octets (e.g. 10.1.0)' };
			if (!validate_netmask(netmask))
				return { error: 'Invalid IPv4 subnet mask (e.g. 255.255.255.0)' };
			if (listen_base < 1024 || listen_base > 65535 || (listen_base + n_count - 1) > 65535)
				return { error: 'Listen port range must stay within 1024..65535 for all nodes' };
			if (mtu < 576 || mtu > 1500)
				return { error: 'MTU must be between 576 and 1500' };
			if (match(passcode, /^[A-Za-z0-9x_-]{1,32}$/) == null)
				return { error: 'Passcode must contain 1..32 alphanumeric or hex characters (e.g. 0x1001)' };
			if (index(['on', 'off'], multi_sock) < 0)
				return { error: 'Invalid multi-socket option' };
			if (index(['auto', 'off', 'force'], unified_fwd) < 0)
				return { error: 'Invalid unified-forwarding option' };
			if (index(['xor', 'arc4', 'none'], crypto) < 0)
				return { error: 'Invalid crypto option' };
			if (index(['off', 'auto', 'force'], zip) < 0)
				return { error: 'Invalid zip option' };

			const idx_inputs = [a.idx1 || '', a.idx2 || '', a.idx3 || ''];
			const idx_norm = [];
			for (let i = 0; i < 3; i++) {
				const norm = normalize_index_entry(idx_inputs[i]);
				if (norm == null)
					return { error: 'Invalid Index ' + (i + 1) + ' format; expected host|port or host/port' };
				if (length(norm))
					push(idx_norm, norm);
			}

			const staging_dir = WIZARD_ROOT + '/staging';
			const staging_keys = staging_dir + '/keys';
			if (!mkdir_p(staging_keys, 0700, 0700))
				return { error: 'Failed to create wizard staging directory' };
			chmod(staging_dir, 0700);
			chmod(staging_keys, 0700);

			// 1. Verify keys in staging/keys/ (decoupled non-destructive key workflow)
			const kscan = scan_wizard_keys(n_count);
			if (kscan.missing > 0) {
				if (kscan.total == 0) {
					return {
						error: sprintf('No keys found (0/%d): please create keys first before generating configurations.', n_count),
						code: 'NO_KEYS',
						keys: kscan
					};
				}
				return {
					error: sprintf('Insufficient keys (%d/%d matched, missing %d): please add missing keys or rebuild keys first.',
						kscan.matched, n_count, kscan.missing),
					code: 'LESS_KEYS',
					keys: kscan
				};
			}

			// Remove stale node directories beyond 1000 + n_count
			const existing_dirs = lsdir(WIZARD_ROOT) || [];
			for (let i = 0; i < length(existing_dirs); i++) {
				const m = match(existing_dirs[i], /^node_([0-9]+)$/);
				if (m) {
					const id_num = +m[1];
					if (id_num < 1001 || id_num > (1000 + n_count))
						rm_tree_wizard(WIZARD_ROOT + '/' + existing_dirs[i]);
				}
			}

			// 2. Build route.conf (honoring custom raw editor override if supplied)
			let route_content = trim(sanitize_multiline_conf(a.custom_route_conf || ''));
			const custom_route_active = (length(route_content) > 0);
			if (custom_route_active) {
				route_content += '\n';
			}
			else {
				const route_lines = [];
				for (let i = 1; i <= n_count; i++) {
					const nodeid = 1000 + i;
					push(route_lines, nodeid + '|' + subnet + '.' + i + '|' + netmask);
				}
				route_content = join('\n', route_lines) + '\n';
			}
			writefile(staging_dir + '/route.conf', route_content);

			// 3. Build address.conf (honoring custom raw editor override if supplied)
			let addr_content = trim(sanitize_multiline_conf(a.custom_address_conf || ''));
			const custom_address_active = (length(addr_content) > 0);
			if (custom_address_active) {
				addr_content += '\n';
			}
			else {
				const addr_lines = [
					'# OpenGNB address.conf',
					'# Format: <attrib>|<nodeid>|<host>|<port>'
				];
				for (let i = 0; i < length(idx_norm); i++)
					push(addr_lines, 'i|1001|' + idx_norm[i]);
				addr_content = join('\n', addr_lines) + '\n';
			}
			writefile(staging_dir + '/address.conf', addr_content);

			// 4. Build staging master node.conf & extract optional extra custom directives
			const custom_node_raw = trim(sanitize_multiline_conf(a.custom_node_conf || ''));
			const custom_node_active = (length(custom_node_raw) > 0);
			let extra_node_lines = [];
			if (custom_node_active) {
				writefile(staging_dir + '/node.conf', custom_node_raw + '\n');
				const clines = split(custom_node_raw, '\n');
				const managed_keys = [
					'nodeid', 'listen', 'passcode', 'ctl-block', 'pid-file',
					'ifname', 'mtu', 'multi-socket', 'unified-forwarding',
					'crypto', 'zip'
				];
				for (let i = 0; i < length(clines); i++) {
					const tl = trim(clines[i]);
					if (!length(tl) || index(tl, '#') == 0)
						continue;
					const km = match(tl, /^([A-Za-z0-9_-]+)[ \t]/);
					if (!km || index(managed_keys, km[1]) < 0)
						push(extra_node_lines, tl);
				}
			}
			else {
				const master_tpl = join('\n', [
					'# OpenGNB Master node.conf Template',
					'passcode ' + passcode,
					'mtu ' + mtu,
					'multi-socket ' + multi_sock,
					'unified-forwarding ' + unified_fwd,
					'crypto ' + crypto,
					'zip ' + zip,
					''
				]);
				writefile(staging_dir + '/node.conf', master_tpl);
			}

			// 5. Pre-stage shared public key pool staging/ed25519
			const staging_ed_dir = staging_dir + '/ed25519';
			rm_tree_wizard(staging_ed_dir);
			if (!mkdir_p(staging_ed_dir, 0700, 0700))
				return { error: 'Failed to create staging/ed25519 directory' };
			for (let i = 1; i <= n_count; i++) {
				const nid = '' + (1000 + i);
				copy_file(staging_keys + '/' + nid + '.public', staging_ed_dir + '/' + nid + '.public', 0600);
			}

			// 6. Assemble per-node directories node_1001 .. node_<1000+N>
			for (let i = 1; i <= n_count; i++) {
				const nodeid = '' + (1000 + i);
				const node_dir = WIZARD_ROOT + '/node_' + nodeid;
				const sec_dir = node_dir + '/security';
				const ed_dir = node_dir + '/ed25519';

				rm_tree_wizard(ed_dir);
				if (!mkdir_p(sec_dir, 0755, 0700) || !mkdir_p(ed_dir, 0755, 0700))
					return { error: 'Failed to create directories for node ' + nodeid };

				copy_file(staging_keys + '/' + nodeid + '.private', sec_dir + '/' + nodeid + '.private', 0600);
				copy_file(staging_keys + '/' + nodeid + '.public', sec_dir + '/' + nodeid + '.public', 0600);

				for (let j = 1; j <= n_count; j++) {
					if (i == j)
						continue;
					const peer_id = '' + (1000 + j);
					copy_file(staging_ed_dir + '/' + peer_id + '.public', ed_dir + '/' + peer_id + '.public', 0600);
				}

				writefile(node_dir + '/route.conf', route_content);

				const listen_port = listen_base + i - 1;
				let nlines;
				if (i == 1) {
					nlines = [
						'# OpenGNB Node Configuration for Index Node (' + nodeid + ')',
						'nodeid ' + nodeid,
						'listen ' + listen_port,
						'passcode ' + passcode,
						'ctl-block /tmp/gnb.' + nodeid + '.map',
						'pid-file /tmp/gnb.' + nodeid + '.pid',
						'ifname gnb' + nodeid,
						'mtu ' + mtu,
						'crypto ' + crypto,
						'zip ' + zip
					];
					unlink(node_dir + '/address.conf');
				}
				else {
					nlines = [
						'# OpenGNB Node Configuration for Peer Node (' + nodeid + ')',
						'nodeid ' + nodeid,
						'listen ' + listen_port,
						'passcode ' + passcode,
						'ctl-block /tmp/gnb.' + nodeid + '.map',
						'pid-file /tmp/gnb.' + nodeid + '.pid',
						'ifname gnb' + nodeid,
						'mtu ' + mtu,
						'multi-socket ' + multi_sock,
						'unified-forwarding ' + unified_fwd,
						'crypto ' + crypto,
						'zip ' + zip
					];
					writefile(node_dir + '/address.conf', addr_content);
				}

				for (let e = 0; e < length(extra_node_lines); e++)
					push(nlines, extra_node_lines[e]);
				push(nlines, '');

				writefile(node_dir + '/node.conf', join('\n', nlines));
			}

			// 7. Generate companion OpenGNB_DEPLOY.md
			const meta = {
				node_num: n_count,
				subnet,
				netmask,
				idx1: a.idx1 || '',
				idx2: a.idx2 || '',
				idx3: a.idx3 || '',
				passcode,
				listen_base,
				mtu,
				multi_socket: multi_sock,
				unified_fwd: unified_fwd,
				crypto,
				zip,
				custom_route_active,
				custom_address_active,
				custom_node_active,
				generated_at: time()
			};
			const deploy_doc = build_deploy_doc(meta, lang);
			writefile(WIZARD_ROOT + '/OpenGNB_DEPLOY.md', deploy_doc);
			chmod(WIZARD_ROOT + '/OpenGNB_DEPLOY.md', 0644);
			writefile(staging_dir + '/wizard_meta.json', sprintf('%J\n', meta));

			return {
				ok: true,
				wizard_root: WIZARD_ROOT,
				meta,
				keys: scan_wizard_keys(n_count),
				staging_route_conf: route_content,
				staging_address_conf: addr_content,
				staging_node_conf: readfile(staging_dir + '/node.conf') || '',
				deploy_doc,
				nodes: collect_wizard_nodes()
			};
		}
	},

	wizard_apply: {
		args: {
			nodeid: '',
			instance: 'main',
			enable: true
		},
		call: function(req) {
			const nid = '' + (req?.args?.nodeid || '');
			const inst = '' + (req?.args?.instance || 'main');
			const enable = (req?.args?.enable === false || req?.args?.enable === 0 || req?.args?.enable === '0') ? false : true;

			if (!is_valid_wizard_nodeid(nid))
				return { error: 'Invalid wizard node ID' };
			if (!is_valid_section_id(inst))
				return { error: 'Invalid target UCI instance name (use alphanumeric/underscore)' };

			const src_dir = WIZARD_ROOT + '/node_' + nid;
			if (!access(src_dir + '/node.conf'))
				return { error: 'Generated node directory not found: ' + src_dir };

			const dst_dir = '/etc/opengnb/' + inst;
			if (!is_safe_opengnb_dir(dst_dir) || dst_dir == WIZARD_ROOT)
				return { error: 'Invalid destination directory: ' + dst_dir };

			if (!mkdir_p(dst_dir + '/security', 0755, 0700) || !mkdir_p(dst_dir + '/ed25519', 0755, 0700))
				return { error: 'Failed to prepare destination directory ' + dst_dir };

			const old_sec = lsdir(dst_dir + '/security') || [];
			for (let i = 0; i < length(old_sec); i++) {
				if (old_sec[i] != '.' && old_sec[i] != '..')
					unlink(dst_dir + '/security/' + old_sec[i]);
			}
			const old_ed = lsdir(dst_dir + '/ed25519') || [];
			for (let i = 0; i < length(old_ed); i++) {
				if (old_ed[i] != '.' && old_ed[i] != '..')
					unlink(dst_dir + '/ed25519/' + old_ed[i]);
			}

			copy_file(src_dir + '/node.conf', dst_dir + '/node.conf', 0644);
			copy_file(src_dir + '/route.conf', dst_dir + '/route.conf', 0644);
			if (access(src_dir + '/address.conf'))
				copy_file(src_dir + '/address.conf', dst_dir + '/address.conf', 0644);
			else
				unlink(dst_dir + '/address.conf');

			copy_file(src_dir + '/security/' + nid + '.private', dst_dir + '/security/' + nid + '.private', 0600);
			copy_file(src_dir + '/security/' + nid + '.public', dst_dir + '/security/' + nid + '.public', 0600);

			const peers = lsdir(src_dir + '/ed25519') || [];
			for (let i = 0; i < length(peers); i++) {
				if (match(peers[i], /^[0-9]+\.public$/))
					copy_file(src_dir + '/ed25519/' + peers[i], dst_dir + '/ed25519/' + peers[i], 0600);
			}

			const uci = cursor();
			if (!uci.get('opengnb', inst))
				uci.set('opengnb', inst, 'instance');

			uci.set('opengnb', inst, 'mode', 'full');
			uci.set('opengnb', inst, 'conf_dir', dst_dir);
			uci.set('opengnb', inst, 'ctl_block', '/tmp/gnb.' + inst + '.map');
			if (!uci.get('opengnb', inst, 'ifname'))
				uci.set('opengnb', inst, 'ifname', 'gnb_' + inst);
			uci.set('opengnb', inst, 'enabled', enable ? '1' : '0');
			uci.commit('opengnb');
			uci.unload();

			let service_reloaded = false;
			if (access(INIT_SCRIPT)) {
				const rc = system([INIT_SCRIPT, 'reload']);
				service_reloaded = (rc == 0);
			}

			return {
				ok: true,
				nodeid: nid,
				instance: inst,
				conf_dir: dst_dir,
				enabled: enable,
				service_reloaded
			};
		}
	},

	wizard_export: {
		args: { target: '' },
		call: function(req) {
			const target = '' + (req?.args?.target || '');

			if (target == 'deploy_doc') {
				const doc = readfile(WIZARD_ROOT + '/OpenGNB_DEPLOY.md') || '';
				if (!length(doc))
					return { error: 'OpenGNB_DEPLOY.md has not been generated yet' };
				return {
					ok: true,
					filename: 'OpenGNB_DEPLOY.md',
					mime: 'text/markdown',
					size: length(doc),
					base64: b64enc(doc)
				};
			}

			let tar_item = '';
			let filename = '';

			if (target == 'all') {
				const entries = sort(lsdir(WIZARD_ROOT) || []);
				const items = [];
				for (let i = 0; i < length(entries); i++) {
					if (match(entries[i], /^node_[0-9]+$/) || entries[i] == 'OpenGNB_DEPLOY.md')
						push(items, shell_quote(entries[i]));
				}
				if (!length(items))
					return { error: 'No generated wizard configurations found' };
				tar_item = join(' ', items);
				filename = 'opengnb-mesh-configs.tar.gz';
			}
			else if (is_valid_wizard_nodeid(target)) {
				const dir_name = 'node_' + target;
				if (!access(WIZARD_ROOT + '/' + dir_name + '/node.conf'))
					return { error: 'Node configuration not found: ' + dir_name };
				tar_item = shell_quote(dir_name);
				filename = 'opengnb-' + dir_name + '.tar.gz';
			}
			else {
				return { error: 'Invalid export target' };
			}

			const cmd = 'tar -cz -C ' + shell_quote(WIZARD_ROOT) + ' ' + tar_item + ' 2>/dev/null';
			const p = popen(cmd, 'r');
			if (!p)
				return { error: 'Failed to launch tar archive stream' };

			const raw = p.read('all') || '';
			const rc = p.close();
			if (rc != 0 || !length(raw))
				return { error: 'Failed to build tar.gz archive' };

			return {
				ok: true,
				filename,
				mime: 'application/gzip',
				size: length(raw),
				base64: b64enc(raw)
			};
		}
	}
};

return { 'luci.opengnb': methods };
