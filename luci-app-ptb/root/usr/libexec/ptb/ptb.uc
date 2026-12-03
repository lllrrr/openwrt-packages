#!/usr/bin/ucode

'use strict';

import * as ptb from 'ptb.core';

let cmd = ARGV[0] ?? 'status';
let res;

if (cmd == 'recover') {
	res = ptb.op_recover();
} else if (cmd == 'disable_runtime') {
	res = ptb.op_disable(false);
} else if (cmd == 'disable') {
	res = ptb.op_disable(true);
} else if (cmd == 'status') {
	res = ptb.op_status();
} else if (cmd == 'devices') {
	res = ptb.op_get_devices();
} else {
	warn('Usage: ptb.uc <recover|disable_runtime|disable|status|devices>\n');
	exit(1);
}

print(sprintf('%J\n', res));
exit(res && res.ok === false ? 1 : 0);
