'use strict';

import { access, lsdir, mkdir, open, popen, readfile, rename, stat, unlink, writefile } from 'fs';
import { connect } from 'ubus';
import { cursor } from 'uci';

const HEADSCALE_BIN = '/usr/bin/headscale';
const HEADSCALE_SH = '/usr/share/headscale/headscale.sh';
const HEADSCALE_INIT = '/etc/init.d/headscale';
const CONFIG_PATH = '/var/etc/headscale/config.yaml';
const ACL_PATH = '/etc/headscale/acl.hujson';
const LOG_FILE = '/var/log/headscale/headscale.log';
const LOG_DIR = '/var/log/headscale';
const VAULT_FILE = '/etc/headscale/vault.db';

function shellquote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function cmd_exec(args, capture_stderr) {
	const parts = map(args, a => shellquote(a));
	const cmd = join(' ', parts) + (capture_stderr ? ' 2>&1' : ' 2>/dev/null');
	const proc = popen(cmd, 'r');
	if (!proc)
		return { code: 127, stdout: '' };
	const out = proc.read('all') || '';
	const rc = proc.close();
	return { code: rc, stdout: trim(out) };
}

function get_procd_state() {
	const ubus = connect();
	if (ubus) {
		const svc = ubus.call('service', 'list', { name: 'headscale' });
		const instances = svc && svc.headscale && svc.headscale.instances;
		if (type(instances) === 'object') {
			const inst_names = keys(instances);
			for (let i = 0; i < length(inst_names); i++) {
				const inst = instances[inst_names[i]];
				if (inst && inst.running) {
					return {
						running: true,
						pid: inst.pid != null ? ('' + inst.pid) : ''
					};
				}
			}
		}
	}
	return { running: false, pid: '' };
}

function is_headscale_running() {
	return get_procd_state().running;
}

function run_headscale(args, capture_stderr) {
	if (!is_headscale_running())
		return { code: 1, stdout: 'Headscale service is stopped. Please start the service first.' };

	const full = ['timeout', '5', HEADSCALE_BIN];
	if (access(CONFIG_PATH))
		push(full, '-c', CONFIG_PATH);
	for (let i = 0; i < length(args); i++)
		push(full, args[i]);

	return cmd_exec(full, capture_stderr);
}

function parse_json_safe(str, fallback) {
	if (!str || str === 'null')
		return fallback;
	try {
		return json(str);
	} catch (e) {
		return fallback;
	}
}

/* Strip //, /* *\/ comments and trailing commas outside string literals so HuJSON
 * can be validated syntactically even when the headscale daemon is stopped. */
function strip_hujson(src) {
	let out = '';
	let i = 0;
	const n = length(src);
	let in_str = false;
	let escaped = false;

	while (i < n) {
		const ch = substr(src, i, 1);
		const nxt = (i + 1 < n) ? substr(src, i + 1, 1) : '';

		if (in_str) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				in_str = false;
			}
			i++;
			continue;
		}

		if (ch === '"') {
			in_str = true;
			out += ch;
			i++;
			continue;
		}

		if (ch === '/' && nxt === '/') {
			i += 2;
			while (i < n && substr(src, i, 1) !== '\n')
				i++;
			continue;
		}

		if (ch === '/' && nxt === '*') {
			i += 2;
			while (i + 1 < n && !(substr(src, i, 1) === '*' && substr(src, i + 1, 1) === '/'))
				i++;
			i += 2;
			continue;
		}

		out += ch;
		i++;
	}

	// Remove trailing commas before } or ] outside strings
	let clean = '';
	i = 0;
	const m = length(out);
	in_str = false;
	escaped = false;
	while (i < m) {
		const ch = substr(out, i, 1);
		if (in_str) {
			clean += ch;
			if (escaped)
				escaped = false;
			else if (ch === '\\')
				escaped = true;
			else if (ch === '"')
				in_str = false;
			i++;
			continue;
		}
		if (ch === '"') {
			in_str = true;
			clean += ch;
			i++;
			continue;
		}
		if (ch === ',') {
			let j = i + 1;
			while (j < m && match(substr(out, j, 1), /\s/))
				j++;
			const next_ch = (j < m) ? substr(out, j, 1) : '';
			if (next_ch === '}' || next_ch === ']') {
				i++;
				continue;
			}
		}
		clean += ch;
		i++;
	}

	return clean;
}

function extract_cert_domain(cert_path) {
	if (!cert_path || !access(cert_path))
		return '';

	const which_ssl = cmd_exec(['command', '-v', 'openssl'], false);
	if (which_ssl.code !== 0 && !access('/usr/bin/openssl'))
		return '';

	let domain = '';
	const san = cmd_exec(['openssl', 'x509', '-in', cert_path, '-noout', '-ext', 'subjectAltName'], false);
	if (san.code === 0 && san.stdout) {
		const m = match(san.stdout, /DNS:([^,\s]+)/);
		if (m)
			domain = m[1];
	}

	if (!domain) {
		const subj = cmd_exec(['openssl', 'x509', '-in', cert_path, '-noout', '-subject'], false);
		if (subj.code === 0 && subj.stdout) {
			const m = match(subj.stdout, /CN\s*=\s*([^,\/\n]+)/);
			if (m)
				domain = replace(m[1], /\s+/g, '');
		}
	}

	if (!domain || domain === 'localhost' || domain === 'OpenWrt' || domain === '127.0.0.1' || index(domain, '192.168.') === 0)
		return '';

	return domain;
}

function reload_firewall() {
	if (access('/etc/init.d/firewall', 'x')) {
		const r = system(['/etc/init.d/firewall', 'reload']);
		if (r !== 0)
			system(['/etc/init.d/firewall', 'restart']);
	} else if (access('/sbin/fw4', 'x')) {
		system(['/sbin/fw4', 'reload']);
	} else if (access('/sbin/fw3', 'x')) {
		system(['/sbin/fw3', 'reload']);
	}
}

function clean_headscale_fw_rules(uci) {
	uci.delete('firewall', 'headscale');
	uci.delete('firewall', 'headscale_stun');

	const to_delete = [];
	uci.foreach('firewall', 'rule', function(s) {
		if (s.name === 'Allow-Headscale' || s.name === 'Allow-Headscale-STUN')
			push(to_delete, s['.name']);
	});
	for (let i = 0; i < length(to_delete); i++)
		uci.delete('firewall', to_delete[i]);
}

function parse_port_from_addr(addr, fallback) {
	if (!addr)
		return fallback;
	const parts = split('' + addr, ':');
	const p = parts[length(parts) - 1];
	return (p && match(p, /^[0-9]+$/)) ? p : fallback;
}

function get_storage_info(custom_path) {
	const uci = cursor();
	const cfg_mode = uci.get('headscale', 'database', 'storage_mode') || 'auto';
	const cfg_path = uci.get('headscale', 'database', 'sqlite_path') || '/etc/headscale/db.sqlite';
	const check_path = (custom_path && index('' + custom_path, '/') === 0) ? ('' + custom_path) : '';

	if (access(HEADSCALE_SH, 'x')) {
		const args = check_path ? [HEADSCALE_SH, 'probe', check_path] : [HEADSCALE_SH, 'probe'];
		const res = cmd_exec(args, false);
		if (res.code === 0 && res.stdout) {
			const parsed = parse_json_safe(res.stdout, null);
			if (type(parsed) === 'object' && parsed.media) {
				parsed.supported = true;
				return parsed;
			}
		}
	}

	const p_stat = stat(check_path || cfg_path);
	return {
		supported: false,
		media: 'unknown',
		fstype: '',
		device: '',
		bus: '',
		configured_mode: cfg_mode,
		auto_mode: 'direct',
		effective_mode: 'direct',
		active_mode: 'direct',
		persist_path: check_path || cfg_path,
		runtime_path: check_path || cfg_path,
		persist_exists: p_stat != null,
		persist_size: p_stat ? p_stat.size : 0,
		persist_mtime: p_stat ? p_stat.mtime : 0,
		runtime_exists: false,
		runtime_size: 0,
		bak_exists: false,
		wal_active: false,
		dirty: false,
		has_sqlite3: access('/usr/bin/sqlite3', 'x'),
		daemon_running: is_headscale_running()
	};
}

function maybe_sync_ram_db() {
	if (!access(HEADSCALE_INIT, 'x'))
		return;
	const st = get_storage_info(null);
	if (!st || !st.supported)
		return;
	if ((st.active_mode === 'ram' || st.effective_mode === 'ram') && st.runtime_exists)
		system([HEADSCALE_INIT, 'sync_db']);
}

const methods = {
	detect_certs: {
		call: function() {
			let cert = '';
			let key = '';
			let cert_type = 'none';

			if (access('/etc/uhttpd.crt') && access('/etc/uhttpd.key')) {
				cert = '/etc/uhttpd.crt';
				key = '/etc/uhttpd.key';
				cert_type = 'uhttpd';
			} else if (access('/etc/ssl/uhttpd.crt') && access('/etc/ssl/uhttpd.key')) {
				cert = '/etc/ssl/uhttpd.crt';
				key = '/etc/ssl/uhttpd.key';
				cert_type = 'uhttpd';
			} else if (access('/etc/nginx/conf.d/_lan.crt') && access('/etc/nginx/conf.d/_lan.key')) {
				cert = '/etc/nginx/conf.d/_lan.crt';
				key = '/etc/nginx/conf.d/_lan.key';
				cert_type = 'nginx';
			} else if (access('/etc/headscale/tls.crt') && access('/etc/headscale/tls.key')) {
				cert = '/etc/headscale/tls.crt';
				key = '/etc/headscale/tls.key';
				cert_type = 'selfsigned';
			}

			return {
				found: length(cert) > 0,
				type: cert_type,
				cert: cert,
				key: key,
				domain: extract_cert_domain(cert)
			};
		}
	},

	get_status: {
		call: function() {
			const procd_st = get_procd_state();
			const uci = cursor();
			const enabled = (uci.get('headscale', 'server', 'enabled') === '1');

			let version = '';
			if (access(HEADSCALE_BIN, 'x')) {
				let vres = cmd_exec(['apk', 'info', 'headscale'], false);
				if (vres.code === 0 && vres.stdout) {
					const line = split(vres.stdout, '\n')[0] || '';
					version = split(line, ' ')[0] || '';
				}
				if (!version) {
					vres = cmd_exec(['opkg', 'status', 'headscale'], false);
					if (vres.code === 0 && vres.stdout) {
						const m = match(vres.stdout, /Version:\s*([^\s\n]+)/);
						if (m)
							version = m[1];
					}
				}
				if (!version) {
					vres = cmd_exec([HEADSCALE_BIN, 'version'], false);
					if (vres.stdout)
						version = split(vres.stdout, '\n')[0] || '';
				}
			}

			const ubus = connect();
			let lan_ip = uci.get('network', 'lan', 'ipaddr');
			if (type(lan_ip) === 'array')
				lan_ip = lan_ip[0];
			if (!lan_ip && ubus) {
				const lan_st = ubus.call('network.interface.lan', 'status', {});
				if (lan_st && lan_st['ipv4-address'] && length(lan_st['ipv4-address']) > 0)
					lan_ip = lan_st['ipv4-address'][0].address;
			}
			if (!lan_ip)
				lan_ip = '192.168.1.1';
			lan_ip = split('' + lan_ip, '/')[0];

			let wan_ip = '';
			if (ubus) {
				const wan_st = ubus.call('network.interface.wan', 'status', {});
				if (wan_st && wan_st['ipv4-address'] && length(wan_st['ipv4-address']) > 0)
					wan_ip = split('' + wan_st['ipv4-address'][0].address, '/')[0];
			}

			let custom_cert = uci.get('headscale', 'server', 'tls_cert_path') || '/etc/headscale/tls.crt';
			if (!access(custom_cert))
				custom_cert = '/etc/uhttpd.crt';
			if (!access(custom_cert))
				custom_cert = '/etc/ssl/uhttpd.crt';

			return {
				running: procd_st.running,
				enabled: enabled,
				pid: procd_st.pid,
				version: version,
				lan_ip: lan_ip,
				wan_ip: wan_ip,
				cert_domain: extract_cert_domain(custom_cert),
				storage: get_storage_info(null)
			};
		}
	},

	get_storage_status: {
		args: {
			path: ''
		},
		call: function(req) {
			return get_storage_info(req.args.path);
		}
	},

	sync_db: {
		call: function() {
			if (!access(HEADSCALE_INIT, 'x'))
				return { code: 1, message: 'Headscale init script not found', storage: get_storage_info(null) };
			const rc = system([HEADSCALE_INIT, 'sync_db']);
			return {
				code: rc,
				message: rc === 0 ? '' : 'Failed to sync RAM database',
				storage: get_storage_info(null)
			};
		}
	},

	service_action: {
		args: {
			action: ''
		},
		call: function(req) {
			const act = req.args.action;
			const uci = cursor();
			let rc = 0;

			if (act === 'start') {
				uci.set('headscale', 'server', 'enabled', '1');
				uci.commit('headscale');
				system(['/etc/init.d/headscale', 'enable']);
				rc = system(['/etc/init.d/headscale', 'restart']);
			} else if (act === 'stop') {
				uci.set('headscale', 'server', 'enabled', '0');
				uci.commit('headscale');
				system(['/etc/init.d/headscale', 'disable']);
				rc = system(['/etc/init.d/headscale', 'stop']);
			} else if (act === 'restart') {
				uci.set('headscale', 'server', 'enabled', '1');
				uci.commit('headscale');
				rc = system(['/etc/init.d/headscale', 'restart']);
			} else {
				return { code: 1, message: 'Invalid action' };
			}

			return {
				code: rc,
				message: rc === 0 ? '' : 'Service action failed'
			};
		}
	},

	list_nodes: {
		call: function() {
			if (!is_headscale_running())
				return { nodes: [] };
			const res = run_headscale(['nodes', 'list', '-o', 'json'], false);
			if (res.code !== 0 || !res.stdout)
				return { nodes: [] };
			const parsed = parse_json_safe(res.stdout, []);
			return { nodes: type(parsed) === 'array' ? parsed : [] };
		}
	},

	delete_node: {
		args: {
			id: 0
		},
		call: function(req) {
			const nid = req.args.id;
			if (nid == null)
				return { code: 1, message: 'Missing node id' };
			const res = run_headscale(['nodes', 'delete', '-i', '' + nid, '--force'], true);
			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	expire_node: {
		args: {
			id: 0
		},
		call: function(req) {
			const nid = req.args.id;
			if (nid == null)
				return { code: 1, message: 'Missing node id' };
			const res = run_headscale(['nodes', 'expire', '-i', '' + nid], true);
			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	rename_node: {
		args: {
			id: 0,
			name: ''
		},
		call: function(req) {
			const nid = req.args.id;
			const new_name = req.args.name;
			if (nid == null || !new_name)
				return { code: 1, message: 'Missing arguments' };
			const res = run_headscale(['nodes', 'rename', '-i', '' + nid, new_name], true);
			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	approve_routes: {
		args: {
			id: 0,
			routes: ''
		},
		call: function(req) {
			const nid = req.args.id;
			const routes = req.args.routes != null ? ('' + req.args.routes) : '';
			if (nid == null)
				return { code: 1, message: 'Missing node id' };
			const res = run_headscale(['nodes', 'approve-routes', '-i', '' + nid, '-r', routes], true);
			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	list_users: {
		call: function() {
			if (!is_headscale_running())
				return { users: [] };

			let res = run_headscale(['users', 'list', '-o', 'json'], false);
			let parsed = (res.code === 0) ? parse_json_safe(res.stdout, null) : null;
			if (parsed == null) {
				res = run_headscale(['namespaces', 'list', '-o', 'json'], false);
				parsed = (res.code === 0) ? parse_json_safe(res.stdout, null) : null;
			}
			return { users: type(parsed) === 'array' ? parsed : [] };
		}
	},

	create_user: {
		args: {
			name: ''
		},
		call: function(req) {
			const name = req.args.name;
			if (!name)
				return { code: 1, message: 'Missing username' };
			if (!is_headscale_running())
				return { code: 1, message: 'Headscale service is stopped. Please start the service first.' };

			const res = run_headscale(['users', 'create', name], true);
			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	delete_user: {
		args: {
			name: '',
			user: ''
		},
		call: function(req) {
			const name = req.args.name || req.args.user;
			if (!name)
				return { code: 1, message: 'Missing username' };
			if (!is_headscale_running())
				return { code: 1, message: 'Headscale service is stopped. Please start the service first.' };

			let res = run_headscale(['users', 'destroy', '--name', name, '--force'], true);
			if (res.code !== 0)
				res = run_headscale(['users', 'delete', '--name', name, '--force'], true);
			if (res.code !== 0)
				res = run_headscale(['users', 'destroy', name, '--force'], true);

			if (res.code === 0)
				maybe_sync_ram_db();
			return { code: res.code, message: res.stdout };
		}
	},

	list_preauthkeys: {
		args: {
			user_name: '',
			user: '',
			name: ''
		},
		call: function(req) {
			if (!is_headscale_running())
				return { keys: [] };

			const user_name = req.args.user_name || req.args.user || req.args.name || '';
			let res = run_headscale(['preauthkeys', 'list', '-o', 'json'], false);
			let parsed = (res.code === 0) ? parse_json_safe(res.stdout, null) : null;

			if (parsed == null && user_name) {
				res = run_headscale(['preauthkeys', 'list', '-u', user_name, '-o', 'json'], false);
				parsed = (res.code === 0) ? parse_json_safe(res.stdout, null) : null;
			}

			if (type(parsed) !== 'array')
				return { keys: [] };

			if (access(VAULT_FILE) && length(parsed) > 0) {
				const vault_raw = readfile(VAULT_FILE) || '';
				const vault_lines = filter(split(vault_raw, '\n'), l => length(trim(l)) > 0);
				for (let i = 0; i < length(parsed); i++) {
					const item = parsed[i];
					if (!item || !item.key)
						continue;
					const m = match(item.key, /^(.+?)-?\*+$/);
					if (!m || length(m[1]) < 8)
						continue;
					const prefix = m[1];
					for (let j = length(vault_lines) - 1; j >= 0; j--) {
						const clean_fk = trim(vault_lines[j]);
						if (index(clean_fk, prefix) === 0) {
							item.full_key = clean_fk;
							break;
						}
					}
				}
			}

			return { keys: parsed };
		}
	},

	create_preauthkey: {
		args: {
			user_name: '',
			user: '',
			name: '',
			reusable: false,
			ephemeral: false,
			expiration: ''
		},
		call: function(req) {
			if (!is_headscale_running())
				return { code: 1, message: 'Headscale service is stopped. Please start the service first.' };

			const user_name = req.args.user_name || req.args.user || req.args.name || '';
			if (!user_name)
				return { code: 1, message: 'Missing user name' };

			const users_res = run_headscale(['users', 'list', '-o', 'json'], false);
			const users_list = (users_res.code === 0) ? parse_json_safe(users_res.stdout, []) : [];
			let uid = null;

			if (type(users_list) === 'array') {
				for (let i = 0; i < length(users_list); i++) {
					const u = users_list[i];
					if (u && (u.name === user_name || ('' + u.id) === user_name)) {
						uid = '' + u.id;
						break;
					}
				}
			}

			if (!uid)
				return { code: 1, message: 'User not found: ' + user_name };

			const args = ['preauthkeys', 'create', '-u', uid];
			if (req.args.reusable === true || req.args.reusable === '1' || req.args.reusable === 1)
				push(args, '--reusable');
			if (req.args.ephemeral === true || req.args.ephemeral === '1' || req.args.ephemeral === 1)
				push(args, '--ephemeral');
			if (req.args.expiration)
				push(args, '--expiration', '' + req.args.expiration);

			const res = run_headscale(args, true);
			let generated_key = '';
			const m = match(res.stdout, /(hskey-[A-Za-z0-9_-]+)/);
			if (m)
				generated_key = m[1];
			else
				generated_key = res.stdout;

			if (res.code === 0 && generated_key && index(generated_key, 'hskey-') === 0) {
				if (!access('/etc/headscale'))
					mkdir('/etc/headscale', 0o755);
				const fh = open(VAULT_FILE, 'a', 0o600);
				if (fh) {
					fh.write(generated_key + '\n');
					fh.close();
				}
				system(['chmod', '600', VAULT_FILE]);
			}

			if (res.code === 0)
				maybe_sync_ram_db();

			return {
				code: res.code,
				key: generated_key,
				full_key: generated_key,
				output: generated_key,
				message: res.code !== 0 ? res.stdout : ''
			};
		}
	},

	expire_preauthkey: {
		args: {
			user_name: '',
			user: '',
			name: '',
			key: '',
			id: ''
		},
		call: function(req) {
			if (!is_headscale_running())
				return { code: 1, message: 'Headscale service is stopped. Please start the service first.' };

			const user_name = req.args.user_name || req.args.user || req.args.name || '';
			const key_val = req.args.key || '';
			let kid = req.args.id || key_val;

			if (!kid)
				return { code: 1, message: 'Missing key or id argument' };

			if (!match('' + kid, /^[0-9]+$/)) {
				let found_id = '';
				const attempts = [];
				if (user_name)
					push(attempts, ['preauthkeys', 'list', '-u', user_name, '-o', 'json']);
				push(attempts, ['preauthkeys', 'list', '-o', 'json']);

				for (let i = 0; i < length(attempts); i++) {
					const k_res = run_headscale(attempts[i], false);
					const k_list = (k_res.code === 0) ? parse_json_safe(k_res.stdout, []) : [];
					if (type(k_list) === 'array') {
						for (let j = 0; j < length(k_list); j++) {
							const k = k_list[j];
							if (k && k.key === key_val && k.id != null) {
								found_id = '' + k.id;
								break;
							}
						}
					}
					if (found_id)
						break;
				}
				kid = found_id;
			}

			if (kid && match('' + kid, /^[0-9]+$/)) {
				const res = run_headscale(['preauthkeys', 'expire', '-i', '' + kid, '--force'], true);
				if (res.code === 0)
					maybe_sync_ram_db();
				return { code: res.code, message: res.stdout };
			}

			return {
				code: 1,
				message: 'Key numeric ID could not be determined: ' + key_val
			};
		}
	},

	get_acl: {
		call: function() {
			let content = '';
			if (access(ACL_PATH))
				content = readfile(ACL_PATH) || '';
			return { content: content };
		}
	},

	set_acl: {
		args: {
			content: ''
		},
		call: function(req) {
			const content = req.args.content;
			if (!content || !trim(content))
				return { code: 1, message: 'Empty content' };

			// Always validate HuJSON syntax locally (covers stopped-daemon saves too)
			let parsed = null;
			try {
				parsed = json(strip_hujson(content));
			} catch (e) {
				return { code: 1, message: 'Policy syntax validation failed' };
			}
			if (type(parsed) !== 'object')
				return { code: 1, message: 'Policy syntax validation failed' };

			const acl_dir = '/etc/headscale';
			if (!access(acl_dir))
				mkdir(acl_dir, 0o755);

			const tmp_acl = '/tmp/headscale_acl_staging.' + time() + '.' + length(content) + '.hujson';
			if (!writefile(tmp_acl, content + '\n'))
				return { code: 1, message: 'Failed to write staging ACL file' };

			// If daemon is running, also verify via live headscale policy check
			const procd_st = get_procd_state();
			if (procd_st.running && access(HEADSCALE_BIN, 'x')) {
				const check_args = ['timeout', '5', HEADSCALE_BIN];
				if (access(CONFIG_PATH))
					push(check_args, '-c', CONFIG_PATH);
				push(check_args, 'policy', 'check', '-f', tmp_acl);

				const check_res = cmd_exec(check_args, true);
				if (check_res.code !== 0) {
					unlink(tmp_acl);
					const lines = filter(split(check_res.stdout, '\n'), l => match(l, /error|invalid|parsing/i));
					let clean_msg = join(' ', slice(lines, 0, 2));
					if (!clean_msg)
						clean_msg = 'Policy syntax validation failed';
					return { code: 1, message: clean_msg };
				}
			}

			if (!rename(tmp_acl, ACL_PATH)) {
				if (!writefile(ACL_PATH, content + '\n')) {
					unlink(tmp_acl);
					return { code: 1, message: 'Failed to save ACL file' };
				}
				unlink(tmp_acl);
			}

			if (procd_st.running && procd_st.pid)
				system(['kill', '-HUP', procd_st.pid]);

			return { code: 0, message: 'ACL saved successfully' };
		}
	},

	get_log: {
		args: {
			lines: 0
		},
		call: function(req) {
			let lines = req.args.lines;
			if (!lines || lines <= 0)
				lines = 200;

			let log_data = '';
			const st = stat(LOG_FILE);
			if (st && st.size > 0) {
				const r = cmd_exec(['tail', '-n', '' + lines, LOG_FILE], false);
				log_data = r.stdout;
			}

			if (!log_data) {
				const r1 = cmd_exec(['logread'], false);
				if (r1.stdout) {
					const matched = filter(split(r1.stdout, '\n'), l => match(l, /daemon\.\w+ headscale\[/));
					if (length(matched) > 0) {
						const start = length(matched) > lines ? length(matched) - lines : 0;
						log_data = join('\n', slice(matched, start));
					}
				}
			}

			if (log_data) {
				const formatted = map(split(log_data, '\n'), function(line) {
					line = replace(line, /^[A-Za-z0-9: ]+ daemon\.[a-z]+ headscale\[[0-9]+\]: /, '');
					line = replace(line, /^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2}:[0-9]{2})Z/, '$1 $2');
					return line;
				});
				log_data = join('\n', formatted);
			}

			return { log: log_data };
		}
	},

	clean_log: {
		call: function() {
			if (access(LOG_DIR)) {
				const entries = lsdir(LOG_DIR) || [];
				for (let i = 0; i < length(entries); i++) {
					const name = entries[i];
					if (match(name, /\.log$/))
						unlink(LOG_DIR + '/' + name);
				}
				writefile(LOG_FILE, '');
			}
			return { code: 0, message: 'Log cleared successfully' };
		}
	},

	get_firewall_status: {
		call: function() {
			const uci = cursor();
			const listen_addr = uci.get('headscale', 'server', 'listen_addr') || '0.0.0.0:8188';
			const port = parse_port_from_addr(listen_addr, '8188');

			const derp_enabled = (uci.get('headscale', 'derp', 'embedded_enabled') === '1');
			const stun_addr = uci.get('headscale', 'derp', 'stun_listen_addr') || '0.0.0.0:3478';
			const stun_port = parse_port_from_addr(stun_addr, '3478');
			const open_cfg = uci.get('headscale', 'server', 'open_firewall');

			let fw_dest_port = uci.get('firewall', 'headscale', 'dest_port') || '';
			let fw_enabled = uci.get('firewall', 'headscale', 'enabled');
			let fw_rule_found = false;

			if (fw_dest_port) {
				if (fw_enabled == null || fw_enabled === '')
					fw_enabled = '1';
				if (fw_enabled === '1')
					fw_rule_found = true;
			} else {
				uci.foreach('firewall', 'rule', function(s) {
					if (fw_rule_found)
						return;
					if (s.name === 'Allow-Headscale' && s.dest_port) {
						const e = (s.enabled == null || s.enabled === '') ? '1' : s.enabled;
						if (e === '1') {
							fw_dest_port = s.dest_port;
							fw_rule_found = true;
						}
					}
				});
			}

			let stun_rule_found = false;
			let stun_fw_dest_port = uci.get('firewall', 'headscale_stun', 'dest_port') || '';
			let stun_fw_enabled = uci.get('firewall', 'headscale_stun', 'enabled');

			if (stun_fw_dest_port) {
				if (stun_fw_enabled == null || stun_fw_enabled === '')
					stun_fw_enabled = '1';
				if (stun_fw_enabled === '1')
					stun_rule_found = true;
			} else {
				uci.foreach('firewall', 'rule', function(s) {
					if (stun_rule_found)
						return;
					if (s.name === 'Allow-Headscale-STUN' && s.dest_port) {
						const e = (s.enabled == null || s.enabled === '') ? '1' : s.enabled;
						if (e === '1') {
							stun_fw_dest_port = s.dest_port;
							stun_rule_found = true;
						}
					}
				});
			}

			let live_active = false;
			let live_type = 'none';
			const port_re = regexp('dport\\s+' + port + '\\b');
			if (access('/usr/sbin/nft', 'x') || access('/sbin/nft', 'x') || cmd_exec(['command', '-v', 'nft'], false).code === 0) {
				live_type = 'fw4 (nftables)';
				const r1 = cmd_exec(['nft', 'list', 'chain', 'inet', 'fw4', 'input_wan'], false);
				if (r1.stdout && (match(r1.stdout, port_re) || index(r1.stdout, 'Allow-Headscale') !== -1))
					live_active = true;
			} else if (cmd_exec(['command', '-v', 'iptables'], false).code === 0) {
				live_type = 'fw3 (iptables)';
				const ipt_re = regexp('dpt:' + port + '\\b');
				const i1 = cmd_exec(['iptables', '-nL', 'zone_wan_input'], false);
				const i2 = cmd_exec(['iptables', '-nL', 'input_wan_rule'], false);
				if ((i1.stdout && match(i1.stdout, ipt_re)) || (i2.stdout && match(i2.stdout, ipt_re)))
					live_active = true;
			}

			const opened = fw_rule_found || (open_cfg === '1') || live_active;
			let synced = true;
			if (opened && fw_dest_port && fw_dest_port !== port)
				synced = false;

			return {
				opened: opened,
				port: port,
				dest_port: fw_dest_port,
				derp_enabled: derp_enabled,
				stun_port: stun_port,
				stun_opened: stun_rule_found,
				live_active: live_active,
				live_type: live_type,
				synced: synced
			};
		}
	},

	set_firewall: {
		args: {
			enabled: false,
			port: '',
			stun_port: '',
			skip_headscale_commit: false
		},
		call: function(req) {
			const uci = cursor();
			const enable = (req.args.enabled === true || req.args.enabled === '1' || req.args.enabled === 1 || req.args.enabled === 'true');
			const skip_hs = (req.args.skip_headscale_commit === true || req.args.skip_headscale_commit === '1' || req.args.skip_headscale_commit === 1);
			const listen_addr = uci.get('headscale', 'server', 'listen_addr') || '0.0.0.0:8188';
			const port = req.args.port ? ('' + req.args.port) : parse_port_from_addr(listen_addr, '8188');

			const derp_enabled = (uci.get('headscale', 'derp', 'embedded_enabled') === '1');
			const stun_addr = uci.get('headscale', 'derp', 'stun_listen_addr') || '0.0.0.0:3478';
			const stun_port = req.args.stun_port ? ('' + req.args.stun_port) : parse_port_from_addr(stun_addr, '3478');

			let out = '';
			if (enable) {
				clean_headscale_fw_rules(uci);
				uci.set('firewall', 'headscale', 'rule');
				uci.set('firewall', 'headscale', 'name', 'Allow-Headscale');
				uci.set('firewall', 'headscale', 'src', 'wan');
				uci.set('firewall', 'headscale', 'proto', 'tcp');
				uci.set('firewall', 'headscale', 'dest_port', port);
				uci.set('firewall', 'headscale', 'target', 'ACCEPT');
				uci.set('firewall', 'headscale', 'enabled', '1');

				if (derp_enabled) {
					uci.set('firewall', 'headscale_stun', 'rule');
					uci.set('firewall', 'headscale_stun', 'name', 'Allow-Headscale-STUN');
					uci.set('firewall', 'headscale_stun', 'src', 'wan');
					uci.set('firewall', 'headscale_stun', 'proto', 'udp');
					uci.set('firewall', 'headscale_stun', 'dest_port', stun_port);
					uci.set('firewall', 'headscale_stun', 'target', 'ACCEPT');
					uci.set('firewall', 'headscale_stun', 'enabled', '1');
				}

				uci.commit('firewall');
				if (!skip_hs) {
					uci.set('headscale', 'server', 'open_firewall', '1');
					uci.commit('headscale');
				}

				reload_firewall();

				out = derp_enabled
					? `Firewall rules successfully applied: WAN TCP ${port} and UDP ${stun_port} (STUN) are open`
					: `Firewall rule successfully applied: WAN TCP ${port} is open`;
			} else {
				clean_headscale_fw_rules(uci);
				uci.commit('firewall');
				if (!skip_hs) {
					uci.set('headscale', 'server', 'open_firewall', '0');
					uci.commit('headscale');
				}

				reload_firewall();
				out = 'Firewall rules removed: External access is completely blocked';
			}

			return { code: 0, message: out };
		}
	}
};

return { 'luci.headscale': methods };
