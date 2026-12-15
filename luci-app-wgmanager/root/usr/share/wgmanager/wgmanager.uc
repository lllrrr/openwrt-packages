#!/usr/bin/env ucode
// luci-app-wgmanager backend (rpcd call handler)
// Invoked as: ucode wgmanager.uc <method> < args.json
// 分层：rpc（传输） / server / client / backup / check / fw / store / lib，入口只做方法分发
'use strict';

import {
	respond, fail, pkg_version, read_args
} from './wgmanager_rpc.uc';
import {
	rpc_status, rpc_get_config, rpc_save_server, rpc_list_instances, rpc_create_instance,
	rpc_delete_instance
} from './wgmanager_server.uc';
import {
	rpc_add_client, rpc_del_client, rpc_toggle_client, rpc_export_client, rpc_update_client,
	rpc_enforce_expiry, rpc_import_client
} from './wgmanager_client.uc';
import {
	rpc_export_backup, rpc_import_backup
} from './wgmanager_backup.uc';
import {
	check_config, repair_config
} from './wgmanager_check.uc';

const method = length(ARGV) ? ARGV[0] : '';
const args = read_args();

if (method == 'status')
	respond(rpc_status(args));
else if (method == 'get_config')
	respond(rpc_get_config(args));
else if (method == 'list_instances')
	respond(rpc_list_instances());
else if (method == 'create_instance')
	rpc_create_instance(args);
else if (method == 'delete_instance')
	rpc_delete_instance(args);
else if (method == 'save_server')
	rpc_save_server(args);
else if (method == 'add_client')
	rpc_add_client(args);
else if (method == 'del_client')
	rpc_del_client(args);
else if (method == 'toggle_client')
	rpc_toggle_client(args);
else if (method == 'update_client')
	rpc_update_client(args);
else if (method == 'import_client')
	rpc_import_client(args);
else if (method == 'export_client')
	rpc_export_client(args);
else if (method == 'export_backup')
	respond(rpc_export_backup(args));
else if (method == 'import_backup')
	rpc_import_backup(args);
else if (method == 'enforce_expiry')
	rpc_enforce_expiry(args);
else if (method == 'check_config')
	respond(check_config(args));
else if (method == 'repair_config')
	respond(repair_config(args));
else
	fail('未知方法: ' + method);

