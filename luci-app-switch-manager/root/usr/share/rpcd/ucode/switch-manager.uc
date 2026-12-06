'use strict';

// rpcd ucode plugin entry point. The object name is the ubus path exposed to
// the frontend; the method table lives in the modular backend.

import { table } from 'switch-manager.rpc';

return { 'switch-manager': table() };
