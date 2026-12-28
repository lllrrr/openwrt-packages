'use strict';
'require baseclass';
'require rpc';
'require poll';

/* Shared by the protocol class and the status page.
 *
 * It exists for the reason data ever gets factored out: the two would otherwise
 * each carry their own copy of the reason strings and their own idea of what
 * counts as a degraded bundle, and the interface list and the status page would
 * eventually disagree about the same router with no way to tell which was right.
 * The collector on the other side of ubus is one library with two formatters for
 * exactly the same reason. */

/**
 * @typedef {Object} HyPin
 * @property {string} [dst] Address the host route leads to.
 * @property {string} [via] Next hop; absent for an on-link server.
 * @property {string} [dev] Device the route leaves by.
 */

/**
 * @typedef {Object} HyLastError
 * @property {string} [code] Reason code.
 * @property {number} [ago] Seconds since the event.
 * @property {string} [detail] Free text from the client.
 */

/**
 * @typedef {Object} HyLink
 * @property {number} slot Position in the server pool.
 * @property {string} [server] Server address, when known.
 * @property {string} [origin] Domain name this slot was discovered from, when applicable.
 * @property {string} [transport] Transport carrying this slot ("udp" or "faketcp"), when known.
 * @property {string} [role] "holder" or "member", when known.
 * @property {string} state One of the keys of STATES.
 * @property {number} [for] Seconds in this state, when known.
 * @property {number} [rx_bytes] Bytes received, when published.
 * @property {number} [tx_bytes] Bytes sent, when published.
 * @property {number} [hist_step_ms] Step of the rate series, when published.
 * @property {string} [hist] Rate series, when published.
 * @property {number} [path_mru] Frames above this figure are sent as fragments.
 * @property {HyPin} [pin] Route pin, when one is on record.
 * @property {HyLastError} [last_error] Last recent failure.
 */

/**
 * @typedef {Object} HyGate
 * @property {boolean} held True for a hold by the dial gate, false for a wait in the protocol handler.
 * @property {string} [follows] "uplink" or "any"; absent when the record does not say.
 * @property {string} [uplink] Name of the uplink, only with follows "uplink".
 * @property {string} [verdict] Last connectivity state the waiting handler read.
 * @property {number} [for] Seconds the wait or the hold has lasted.
 */

/**
 * @typedef {Object} HyInterface
 * @property {string} interface Name of the interface.
 * @property {string} [state] "up", "waiting", "held", "down" or "unknown".
 * @property {boolean} [up] True when the device exists; absent in the unknown form.
 * @property {string} [device] Device name, when known.
 * @property {boolean} [multilink] True when the interface is a bundle.
 * @property {string} [bundle_state] "off", "down", "formed" or "refused".
 * @property {string} [bundle] Local bundle name, when known.
 * @property {string} [endpoint] Endpoint discriminator, when known.
 * @property {number} [mtu] Interface MTU that setup asked for.
 * @property {number} [link_mru] Link MRU pppd was started with.
 * @property {number} [mtu_slot] Slot whose stored figure is the link MRU.
 * @property {string} [mtu_server] Server address of that slot.
 * @property {number} [device_mtu] MTU the kernel has for the device now.
 * @property {number} [mtu_pending] Interface MTU the next bring-up gives.
 * @property {string} [ipv6] "ok", "mtu_too_small" or "off"; absent when not known.
 * @property {string} [ipv6_cause] "slot", "configured" or "peer".
 * @property {number} [ipv6_need] Link MRU that IPv6 needs.
 * @property {number} [rx_bytes] Device counter, when readable.
 * @property {number} [tx_bytes] Device counter, when readable.
 * @property {number} [rx_packets] Device counter, when readable.
 * @property {number} [tx_packets] Device counter, when readable.
 * @property {number} [links_configured] Number of configured servers.
 * @property {number} [servers_ignored] Servers configured and not in use.
 * @property {boolean} [route_pin] True when setup gave the links a route pin, false when the configuration turns the pin off; absent when not known.
 * @property {HyGate} [gate] Present only while the dial gate has a live record.
 * @property {HyLink[]} [links] Absent in the gate-only and unknown forms.
 */

/**
 * @typedef {Object} HyFault
 * @property {string} kind "absent", "denied", "timeout", "offline", "malformed" or "failed".
 * @property {string} text Sentence for the operator.
 */

/**
 * @typedef {Object} HyAnswer
 * @property {?Object} raw Reply object of the call, null when it failed.
 * @property {?HyFault} fault Null when the call gave a reply object.
 * @property {number} at Time of the answer, milliseconds since the epoch.
 */

/**
 * @typedef {Object} HyStatusReply
 * @property {boolean} ok True when the router answered with a status document.
 * @property {number} at Time of the answer, milliseconds since the epoch.
 * @property {Object<string, HyInterface>} [map] Interfaces by name; only when ok.
 * @property {HyFault} [fault] Only when not ok.
 */

/**
 * @typedef {Object} ConnUplink
 * @property {string} [name] Name of the uplink.
 * @property {?string} [device] Device of the uplink.
 * @property {?string} [state] "unknown", "none", "portal", "limited" or "full".
 * @property {?string} [reason] Reason token.
 * @property {?string} [detail] Free text from the daemon.
 * @property {?string} [portal_host] Host of the captive portal.
 * @property {?number} [age] Seconds in this state.
 * @property {?boolean} [probing] True while a check runs.
 * @property {?Object<string, string>} [families] State by address family, keys "4" and "6".
 */

/**
 * @typedef {Object} ConnDocument
 * @property {number} schema Version of the document format.
 * @property {?string} [global] State of the rollup over every uplink.
 * @property {?string} [global_reason] Reason token of the rollup.
 * @property {Object<string, ConnUplink>} uplinks Uplinks by name.
 */

/**
 * @typedef {Object} ConnReply
 * @property {boolean} ok True when the daemon answered with a document.
 * @property {number} at Time of the answer, milliseconds since the epoch.
 * @property {ConnDocument} [doc] Only when ok.
 * @property {HyFault} [fault] Only when not ok.
 */

/**
 * @typedef {Object} ConnRecheckResult
 * @property {?string} [uplink] Name of the uplink.
 * @property {?boolean} [ok] True when a check started.
 * @property {?string} [reason] "started", "running", "rate_limited", "no_route" or "not_started".
 * @property {?number} [retry_after] Seconds until the next check is accepted.
 */

/**
 * @typedef {Object} ConnRecheckReply
 * @property {boolean} ok True when the daemon answered the request.
 * @property {number} at Time of the answer, milliseconds since the epoch.
 * @property {ConnRecheckResult[]} [results] Only when ok.
 * @property {HyFault} [fault] Only when not ok.
 */

/**
 * @typedef {Object} ConnNamesReply
 * @property {boolean} ok True when the daemon answered with its uplink names.
 * @property {number} at Time of the answer, milliseconds since the epoch.
 * @property {string[]} [names] Only when ok.
 * @property {HyFault} [fault] Only when not ok.
 */

/**
 * @typedef {Object} HyNotice
 * @property {string} cls "info", "warning" or "danger".
 * @property {string} head Headline.
 * @property {string[]} lines Sentences under the headline.
 */

var callStatus = rpc.declare({
	object: 'hysteria',
	method: 'status'
});

/**
 * Asks connectivityd for its status document. This call, the list call and
 * the re-check call are each sent as a request of their own (nobatch): LuCI
 * puts the other calls of one task into one request, and the router answers
 * such a request only when its slowest call has answered.
 *
 * @returns {Promise<*>} The reply object, or the ubus status code of a failed call.
 */
var callConnStatus = rpc.declare({
	object: 'connectivity',
	method: 'status',
	nobatch: true
});

var callConnList = rpc.declare({
	object: 'connectivity',
	method: 'list',
	nobatch: true
});

var callConnRecheck = rpc.declare({
	object: 'connectivity',
	method: 'recheck',
	params: [ 'uplink' ],
	nobatch: true
});

var callAccess = rpc.declare({
	object: 'session',
	method: 'access',
	params: [ 'scope', 'object', 'function' ]
});

/* Why a link is not carrying, in sentences.
 *
 * The same strings the protocol class hands to network.registerErrorCode, from
 * one object rather than two lists: these arrive by two routes -- netifd's error
 * channel for the ones the handler reports, and the status object for the ones a
 * member link fails with -- and a subscriber reading the interface page should
 * not be able to tell which route a sentence took. */
var REASONS = {
	CONFIG_FILE_MISSING: _('Configuration file not found'),
	CONFIG_WRITE_FAILED: _('Unable to write generated configuration'),
	MISSING_SERVER: _('No server address specified'),
	AUTH_FAILED: _('Server rejected the authentication password'),
	NO_ROUTE: _('The server has no LNS group configured for this account'),

	/* The connectivity dial gate, which is not a failure of this interface at all
	 * and has to read as one: something else on the router is measuring the
	 * uplink this link is built on and has not yet found it working, so the
	 * interface is being kept down on purpose. Without a sentence here, an
	 * interface deliberately held back looks exactly like one that cannot
	 * connect.
	 *
	 * The one code the shell emits for this, from both places that emit it -- the
	 * hotplug gate and the protocol handler's own wait. There is no second code
	 * for a captive portal: a portal is one of the several ways an uplink is not
	 * confirmed working, and the interface waits on it exactly as it waits on the
	 * others. */
	CONNECTIVITY_WAIT: _('Waiting: nothing has confirmed yet that the uplink this link is built on can reach the internet. It will dial as soon as that is confirmed. Status → Hysteria 2 Links shows what it waits for. To dial without this check, set "Wait for a working uplink on" to "off" in the Advanced Settings of this interface.'),

	/* Not a failure of the link: the interface carries IPv4. netifd shows this
	 * code only while the interface comes up. While the interface is up, the
	 * IPv6 state is in the status document (ipv6, ipv6_cause, ipv6_need). */
	IPV6_MTU_TOO_SMALL: _('IPv6 is off on this interface: the MTU is below the 1280 that IPv6 needs. IPv4 works. Status → Hysteria 2 Links shows which figure is too small.'),

	LINK_DOWN: _('The connection to the Hysteria 2 server was lost'),
	LINK_DEGRADED: _('The download path of this server failed its health check or collapsed relative to the bundle; the server is temporarily quarantined'),
	LNS_UNREACHABLE: _('The server could not establish an L2TP tunnel to the LNS'),
	LNS_DISCONNECTED: _('The LNS disconnected the session'),
	NO_LNS: _('No LNS in the configured group is available'),
	PATH_NARROWED: _('The path stopped carrying full-size packets; the link will be rebuilt at a smaller MTU'),
	UNKNOWN: _('The session ended without a stated reason'),

	DNS_SERVER_INVALID: _('Invalid service discovery DNS server: use an IP address (with optional port), udp://IP[:port], tcp://IP[:port], tls://host[:port], or https://host[:port][/path]'),
	DNS_RESOLVE_FAILED: _('DNS service discovery could not resolve any usable server addresses'),
	PORT_HOP_RANGE_MISSING: _('Port hopping is enabled but no port range is specified'),
	PORT_HOP_RANGE_INVALID: _('Invalid port hopping range: specify a range or comma-separated ports covering at least two ports between 1 and 65535 (for example, 20000-50000)'),
	HOP_INTERVAL_INVALID: _('Invalid port hop interval: specify at least 5 seconds, or a min-max range such as 10s-30s'),
	BANDWIDTH_INVALID: _('Invalid bandwidth: specify a positive rate with units such as 10 mbps or 500 kbps, or 0 / bbr to use BBR congestion control'),
	TRANSPORT_INVALID: _('Invalid transport mode: use udp, dual, or faketcp'),
	FAKETCP_PORT_INVALID: _('Invalid Fake-TCP port: specify a port between 1 and 65535'),
	MAX_LINKS_INVALID: _('Invalid maximum links: leave empty (or enter auto) for automatic RAM-based sizing, or enter a number from 1 to 16'),

	AUTH_TOPEER_FAILED: _('The far end refused the PPP user name or password. Check the PAP/CHAP username and the PAP/CHAP password of this interface'),
	PEER_AUTH_FAILED: _('The far end did not prove its identity to this router, and pppd is set to require that'),
	CNID_AUTH_FAILED: _('pppd refused the session: the number of the far end is not one that its configuration permits'),
	OPTION_ERROR: _('pppd rejected an option: check the endpoint discriminator and bundle name'),
	FATAL_ERROR: _('pppd stopped on a fatal error; the system log has the cause'),
	NOT_ROOT: _('pppd was not started as root'),
	NO_KERNEL_SUPPORT: _('The kernel of this router has no PPP support'),
	USER_REQUEST: _('The PPP session was stopped on request'),
	LOCK_FAILED: _('pppd could not lock its device'),
	OPEN_FAILED: _('pppd could not open its device'),
	CONNECT_FAILED: _('The connection for the PPP session could not be made'),
	PTYCMD_FAILED: _('The Hysteria 2 client that carries the PPP session could not be started'),
	NEGOTIATION_FAILED: _('The PPP negotiation with the far end failed'),
	IDLE_TIMEOUT: _('The PPP session was closed because it was idle'),
	CONNECT_TIME: _('The PPP session reached its time limit'),
	CALLBACK: _('The far end asked for a callback, which this interface does not do'),
	PEER_DEAD: _('The far end stopped answering LCP echo requests'),
	HANGUP: _('The connection under the PPP session was closed'),
	LOOPBACK: _('The PPP link is looped back to this router'),
	INIT_FAILED: _('The start-up step of the PPP session failed'),
	TRAFFIC_LIMIT: _('The PPP session reached its traffic limit'),
	UNKNOWN_ERROR: _('pppd ended with an exit code that has no name'),

	MLPPP_UNSUPPORTED: _('pppd was built without Multilink PPP; install the ppp-multilink package in place of ppp'),
	MLPPP_CONFIG_FILE_CONFLICT: _('A custom configuration file names one server, so it cannot be combined with additional servers'),
	MLPPP_DATASTREAMS_CONFLICT: _('Data streams cannot be combined with additional servers: reliable streams stall multilink reassembly instead of protecting it'),
	/* Written by the supervisor rather than by netifd: pppd announces the refusal
	 * on its own stdout one line after a successful authentication, so it reaches
	 * nothing that netifd can see. */
	MLPPP_JOIN_REFUSED: _('pppd authenticated and was then refused by the bundle: the installed pppd cannot join a bundle (install the ppp-multilink package in place of ppp), or the servers of the bundle do not end on the same LNS'),

	OBFS_TYPE_INVALID: _('Unknown obfuscation type: use salamander or gecko'),
	OBFS_PASSWORD_MISSING: _('Obfuscation is enabled but no obfuscation password is set'),
	OBFS_WITH_CAMOUFLAGE: _('Obfuscation cannot be combined with camouflage, which needs the QUIC header that obfuscation hides'),
	CAMOUFLAGE_SERVER_IP_MULTILINK: _('A camouflage server IP names one concentrator and cannot be set alongside additional servers; leave it empty so each link takes the address it dials')
};

/* One word per link state, matching the vocabulary the collector emits. Anything
 * outside it is reported as unknown rather than guessed into one of these. */
var STATES = {
	carrying: _('In bundle'),
	connected: _('Connected'),
	dialling: _('Connecting'),
	refused: _('Refused by bundle'),
	retrying: _('Retrying'),
	blocked: _('Stopped'),
	idle: _('Idle')
};

/* "connected" alone, where there is a bundle for the link to be in.
 *
 * The collector emits one state for two situations that a reader has no way to
 * tell apart from the word: a single-server interface, where a working transport
 * is the entire story, and a member of a formed bundle whose join was never
 * confirmed, where it is half of it. Kept out of STATES above rather than folded
 * into it, because the single-server case must keep reading as the plain success
 * it is. */
var CONNECTED_IN_BUNDLE = _('Connected, join unconfirmed');

/* Which of the three colours a state gets. Kept apart from the label because the
 * status page and the compact line want the same judgement in different forms. */
var SEVERITY = {
	carrying: 'ok',
	connected: 'ok',
	dialling: 'busy',
	refused: 'bad',
	retrying: 'bad',
	blocked: 'bad',
	idle: 'idle'
};

/* A byte count, in the units and to the precision LuCI's own "%.2mB" produces.
 *
 * Decimal rather than binary because that is what Network -> Interfaces prints
 * for the same interface -- LuCI's %m divides by 1000 unless a "%1024" prefix
 * says otherwise, and the Interfaces page does not say otherwise. A status page
 * that reported this router's throughput in GiB beside a page reporting it in GB
 * would look like two different numbers.
 *
 * Written out here rather than delegating to "%.2mB" because hysteria-ppp-status
 * has no access to LuCI's formatter and prints the same figures on the command
 * line. This is the shape both of them implement, so the two cannot drift; the
 * one place the page can use the real thing -- the interface totals, where the
 * comparison with the Interfaces page is direct -- does exactly that instead.
 *
 * The step condition is "greater than", not "at least", which is LuCI's and is
 * why 1000 prints as "1000 B" rather than "1.00 KB". Reproduced rather than
 * corrected: matching the page beside it is the point, and a boundary that
 * disagreed by one unit would be the one an operator noticed.
 *
 * Checked against the real cbi.js across the range, and identical to "%.2mB"
 * everywhere except at an exact half-way boundary -- 1005000000 reads 1.01 GB
 * here and 1.00 GB there, because this rounds half up while toFixed follows
 * whichever side the binary representation of 1.005 falls on. Left as it is: the
 * shell cannot do better without floating point, and shell-to-page agreement is
 * the property that matters, since no two figures on this page are ever the same
 * quantity rendered by both routines. */
/* Stops at TB where LuCI's own units run on to PB and EB, so a hypothetical five
 * petabytes reads "5000.00 TB" here and "5.00 PB" there. Deliberate: the shell
 * implementation evaluates div * 1000 as its loop test, and carrying the units up
 * to EB would make that intermediate 10^21 and overflow int64 on the router. A
 * cosmetic disagreement at a magnitude no PPP link reaches beats an arithmetic
 * one that silently prints garbage. */
var BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

function fmtBytes(n) {
	var i = 0, div = 1, whole, frac;

	if (typeof n != 'number' || !isFinite(n) || n < 0)
		return '-';

	n = Math.floor(n);

	/* The unit is chosen by comparing the ORIGINAL value against 1000^(i+1),
	 * rather than by dividing and re-testing the quotient. Those are not the same
	 * test, and the difference is a whole unit. LuCI divides in floating point
	 * and keeps the fraction, so 1000500 steps twice and reads "1.00 MB";
	 * dividing with truncation leaves exactly 1000, which fails a "greater than
	 * 1000" test and stops a unit short at "1000.50 KB". Every value in the
	 * thousand just above a unit boundary lands in that gap. */
	while (i < BYTE_UNITS.length - 1 && n > div * 1000) {
		div *= 1000;
		i++;
	}

	if (i == 0)
		return '%d B'.format(n);

	whole = Math.floor(n / div);
	/* Rounded rather than truncated, because LuCI's toFixed rounds and the
	 * interface totals are printed with LuCI's own formatter. The carry is not
	 * theoretical: a remainder a hair under the divisor rounds to 100 hundredths,
	 * and without it 1999 would print as "1.100 KB". */
	frac = Math.floor(((n % div) * 100 + div / 2) / div);
	if (frac >= 100) {
		frac -= 100;
		whole++;
	}

	return '%d.%02d %s'.format(whole, frac, BYTE_UNITS[i]);
}

/* The longest published rate series this will accept. The client's own window is
 * sixty one-second samples; this allows an order of magnitude more so that a
 * finer step is a client-side decision rather than one this page has to be
 * updated to permit. */
var MAX_HISTORY_SAMPLES = 600;

var cache = {},
    started = false,
    disabled = false,
    failures = 0,
    pollFault = null,
    lastGood = null,
    openCalls = {};

/**
 * @param {*} entry One entry of the interface list of a status reply.
 * @returns {boolean} True for an interface document.
 */
function isInterfaceDocument(entry) {
	return L.isObject(entry) && typeof entry['interface'] == 'string' && entry['interface'] != '';
}

function index(list) {
	var rv = {};
	for (var i = 0; i < (list || []).length; i++)
		if (isInterfaceDocument(list[i]))
			rv[list[i]['interface']] = list[i];
	return rv;
}

/* The longest this module waits for one call. LuCI's own limit for a request is
 * longer, and a page that polls every three seconds must say "no answer" well
 * before that. */
var CALL_LIMIT_MS = 10000;

var NOT_KNOWN = _('not known');

var ABSENT_HYSTERIA = _('The router has no "hysteria" status service. The hysteria2-ppp package is older than this page, or rpcd was not restarted after it was installed.');

var ABSENT_CONNECTIVITY = _('The connectivity daemon (connectivityd) does not answer on this router: it is not installed, not enabled or not running. The uplink states cannot be shown and no re-check can be started.');

/**
 * @param {string} kind
 * @param {string} text
 * @returns {HyFault}
 */
function fault(kind, text) {
	return { kind: kind, text: text };
}

/**
 * Says why a value that a call resolved to is not a reply object.
 *
 * @param {*} raw Value the call resolved to: a reply object, or the ubus status code of a failed call.
 * @param {string} object Name of the ubus object.
 * @param {string} absentText Sentence for an object that does not exist.
 * @returns {?HyFault} Null when raw is a reply object.
 */
function faultOfReply(raw, object, absentText) {
	if (L.isObject(raw))
		return null;

	if (typeof raw != 'number')
		return fault('malformed', _('The "%s" service gave an answer that is not a document.').format(object));

	switch (raw) {
	case 0:
		return fault('malformed', _('The "%s" service answered without a document.').format(object));
	case 3:
	case 4:
		return fault('absent', absentText);
	case 6:
		return fault('denied', _('This login has no permission to call the "%s" service.').format(object));
	case 7:
		return fault('timeout', _('The "%s" service did not answer the router in time.').format(object));
	default:
		return fault('failed', _('The call to the "%s" service failed: %s (ubus code %d).').format(object, rpc.getStatusText(raw), raw));
	}
}

/**
 * Says why a call was rejected or threw.
 *
 * @param {*} err Value the call was rejected with.
 * @param {string} object Name of the ubus object.
 * @param {string} absentText Sentence for an object that does not exist.
 * @returns {HyFault}
 */
function faultOfError(err, object, absentText) {
	var msg = (err != null && err.message != null) ? String(err.message) : String(err),
	    m = msg.match(/failed with error (-?\d+)/),
	    code = m ? parseInt(m[1], 10) : null;

	if (code === -32000)
		return fault('absent', absentText);

	if (code === -32002)
		return fault('denied', _('This login has no permission to call the "%s" service.').format(object));

	if (code === -32003 || /timed out/i.test(msg))
		return fault('timeout', _('The router did not answer the call to the "%s" service in time.').format(object));

	if (/aborted|NetworkError|Failed to fetch/i.test(msg))
		return fault('offline', _('The request to the router did not get through. The network connection to the router can be down.'));

	return fault('failed', _('The call to the "%s" service failed: %s').format(object, msg));
}

/**
 * Makes one call with a time limit. The promise never rejects.
 *
 * A call with a method name is single: while one such call of the object and
 * method has no answer from the transport, a new one is not sent and the
 * promise resolves at once with a "timeout" fault. The time limit of this
 * function ends the wait of the caller and not the request; the single rule
 * keeps at most one request of each method in the queue of the browser or
 * open on the router.
 *
 * @param {function(): Promise<*>} call Starts the call.
 * @param {string} object Name of the ubus object.
 * @param {string} absentText Sentence for an object that does not exist.
 * @param {?string} method Name of the method for a single call; null for a call that is sent each time.
 * @returns {Promise<HyAnswer>}
 */
function ask(call, object, absentText, method) {
	return new Promise(function(resolve) {
		var done = false, timer = null,
		    key = (method != null) ? object + ' ' + method : null;

		function finish(raw, f) {
			if (done)
				return;
			done = true;
			if (timer != null)
				clearTimeout(timer);
			resolve({ raw: raw, fault: f, at: Date.now() });
		}

		function settled() {
			if (key != null)
				delete openCalls[key];
		}

		if (key != null && openCalls.hasOwnProperty(key)) {
			finish(null, fault('timeout', _('The earlier request to the "%s" service has no answer yet, so no new request was sent.').format(object)));
			return;
		}

		timer = setTimeout(function() {
			finish(null, fault('timeout', _('No answer from the "%s" service after %d seconds.').format(object, CALL_LIMIT_MS / 1000)));
		}, CALL_LIMIT_MS);

		if (key != null)
			openCalls[key] = true;

		try {
			Promise.resolve(call()).then(function(raw) {
				var f = faultOfReply(raw, object, absentText);
				settled();
				finish(f ? null : raw, f);
			}, function(err) {
				settled();
				finish(null, faultOfError(err, object, absentText));
			});
		}
		catch (e) {
			settled();
			finish(null, faultOfError(e, object, absentText));
		}
	});
}

/**
 * One status call for every interface.
 *
 * @returns {Promise<HyStatusReply>}
 */
function queryStatus() {
	return ask(function() { return callStatus(); }, 'hysteria', ABSENT_HYSTERIA, 'status').then(function(a) {
		var bad;

		if (a.fault)
			return { ok: false, at: a.at, fault: a.fault };

		if (!Array.isArray(a.raw.interfaces))
			return { ok: false, at: a.at, fault: fault('malformed', _('The "hysteria" status service answered without a list of interfaces.')) };

		bad = a.raw.interfaces.filter(function(entry) { return !isInterfaceDocument(entry); }).length;

		if (bad > 0)
			return { ok: false, at: a.at, fault: fault('malformed', _('The "hysteria" status service gave a list in which %d of %d entries are not interface documents.').format(bad, a.raw.interfaces.length)) };

		return { ok: true, at: a.at, map: index(a.raw.interfaces) };
	});
}

/**
 * @param {*} n
 * @returns {boolean} True for a finite number.
 */
function isFigure(n) {
	return typeof n == 'number' && isFinite(n);
}

/**
 * @param {*} n
 * @returns {string} The number as text, or the words for a value that is not known.
 */
function figure(n) {
	return isFigure(n) ? String(n) : NOT_KNOWN;
}

/**
 * @param {*} s Seconds.
 * @returns {string} A duration as text, or the words for a value that is not known.
 */
function duration(s) {
	if (!isFigure(s) || s < 0)
		return NOT_KNOWN;
	if (s >= 86400)
		return '%dd %dh'.format(s / 86400, (s % 86400) / 3600);
	if (s >= 3600)
		return '%dh %dm'.format(s / 3600, (s % 3600) / 60);
	if (s >= 60)
		return '%dm %ds'.format(s / 60, s % 60);
	return '%ds'.format(s);
}

/**
 * @param {number} at Milliseconds since the epoch.
 * @returns {string} The time of day in the form of the browser.
 */
function clock(at) {
	return new Date(at).toLocaleTimeString();
}

/* The states an interface document can carry. A value outside this list, and a
 * document with no state at all, is reported as unknown. */
var IFACE_STATES = [ 'up', 'waiting', 'held', 'down' ];

/**
 * @param {?HyInterface} st
 * @returns {string} "up", "waiting", "held", "down" or "unknown".
 */
function ifaceState(st) {
	return (L.isObject(st) && IFACE_STATES.indexOf(st.state) > -1) ? st.state : 'unknown';
}

/**
 * @param {?HyGate} gate
 * @returns {string} What the dial gate follows, in words.
 */
function followsText(gate) {
	if (L.isObject(gate) && gate.follows == 'any')
		return _('any uplink');

	if (L.isObject(gate) && gate.follows == 'uplink' && typeof gate.uplink == 'string' && gate.uplink != '')
		return _('uplink %s').format(gate.uplink);

	return _('an uplink that is not known');
}

/* The states connectivityd publishes for an uplink and for the rollup (schema 2). */
var CONN_STATES = {
	unknown: _('No measurement'),
	none: _('No route to probe'),
	portal: _('Captive portal'),
	poisoned: _('DNS poisoned'),
	limited: _('Link works, internet does not'),
	chinamainland: _('China mainland only'),
	filtered: _('Filtered (DNS poisoned)'),
	full: _('Internet confirmed')
};

var CONN_SEVERITY = {
	unknown: 'idle',
	none: 'bad',
	portal: 'busy',
	poisoned: 'busy',
	limited: 'busy',
	chinamainland: 'busy',
	filtered: 'ok',
	full: 'ok'
};

var CONN_ADVICE = {
	none: _('Bring the uplink up or give it a default route.'),
	portal: _('Log in to the portal of this network from a device behind the router.'),
	poisoned: _('Plaintext DNS on this uplink is returning forged answers.'),
	limited: _('The network beyond the uplink does not reach the internet; check it or wait.'),
	filtered: _('Global web endpoints are reachable while plaintext DNS is poisoned; the dial gate allows dialling.'),
	chinamainland: _('Domestic sites in mainland China are reachable, while international probes failed; the dial gate allows dialling.')
};

var CONN_REASONS = {
	ok: _('a probe fetched what it asked for'),
	startup: _('the daemon started and the first check has not finished'),
	interface_up: _('the interface came up and the check has not finished'),
	device_changed: _('the device changed and the check has not finished'),
	route_changed: _('the route changed and the check has not finished'),
	curl_missing: _('the daemon cannot measure: curl is not installed'),
	bind_failed: _('the daemon cannot measure: it could not bind to the uplink'),
	no_probe: _('the daemon cannot measure: no usable probe or no uplink is configured'),
	no_status: _('the daemon cannot measure: a probe gave no status'),
	probe_unsupported: _('the daemon cannot measure: the probe is not supported'),
	probe_broken: _('the daemon cannot measure: the probe could not be run'),
	probe_url_malformed: _('the daemon cannot measure: the probe address is malformed'),
	probe_write_failed: _('the daemon cannot measure: it could not write the probe files'),
	probe_read_failed: _('the daemon cannot measure: it could not read the probe result'),
	probe_no_memory: _('the daemon cannot measure: not enough memory'),
	probe_stalled: _('the daemon cannot measure: the check did not finish in time'),
	interface_down: _('the interface is down'),
	no_device: _('the interface has no device'),
	no_default_route: _('the uplink has no default route'),
	no_uplink: _('no uplink is known'),
	portal_redirect: _('the probe was redirected'),
	portal_auth: _('the network asked for authentication'),
	portal_body: _('the probe got a page that is not the expected one'),
	portal_address: _('the probe was answered from a portal address'),
	portal_oversized: _('the probe got a reply that is too large'),
	portal_redirect_loop: _('the probe was redirected in a loop'),
	dns_poisoned_race: _('conflicting DNS replies arrived for the same query (on-path DNS injection)'),
	dns_poisoned_bogon: _('DNS resolved a public hostname to a private or bogon address'),
	dns_poisoned_hijack: _('NXDOMAIN canary resolved to an address (DNS hijacking)'),
	dns_poisoned_mismatch: _('DNS answer fell outside the expected IP ranges'),
	dns_timeout: _('DNS probe timed out'),
	dns_failed: _('DNS probe returned an error'),
	dns: _('the name of the probe server did not resolve'),
	connect: _('the connection to the probe server failed'),
	timeout: _('the probe timed out'),
	tls: _('a TLS failure'),
	reset: _('the connection was reset'),
	empty_reply: _('the probe server sent an empty reply'),
	http_error: _('the probe server answered with an HTTP error'),
	ping_failed: _('no ICMP echo reply'),
	probe_failed: _('the probe failed on the wire')
};

var RECHECK_REASONS = {
	started: _('a new check has started'),
	running: _('a check is running now'),
	no_route: _('no check started: the uplink is down or has no default route'),
	not_started: _('no check started: no usable probe is configured')
};

/**
 * @param {*} state State word from connectivityd.
 * @returns {string} Label of the state; the word itself for a state that has no label; the words for a value that is not known when the daemon gave no state word.
 */
function connStateText(state) {
	if (typeof state != 'string' || state == '')
		return NOT_KNOWN;

	return CONN_STATES.hasOwnProperty(state) ? CONN_STATES[state] : _('state "%s"').format(state);
}

/**
 * @param {*} state State word from connectivityd.
 * @returns {string} "ok", "busy", "bad" or "idle".
 */
function connSeverity(state) {
	return (typeof state == 'string' && CONN_SEVERITY.hasOwnProperty(state)) ? CONN_SEVERITY[state] : 'idle';
}

/**
 * @param {*} state State word from connectivityd.
 * @returns {?string} What the operator can do, or null when there is nothing to say.
 */
function connAdvice(state) {
	return (typeof state == 'string' && CONN_ADVICE.hasOwnProperty(state)) ? CONN_ADVICE[state] : null;
}

/**
 * @param {*} reason Reason token from connectivityd.
 * @returns {string} The reason in words.
 */
function connReasonText(reason) {
	if (typeof reason != 'string' || reason == '')
		return _('reason not known');

	return CONN_REASONS.hasOwnProperty(reason) ? CONN_REASONS[reason] : _('reason "%s"').format(reason);
}

/**
 * @param {ConnRecheckResult} r One result of a re-check request.
 * @returns {string} One sentence for the operator.
 */
function recheckText(r) {
	var name = (L.isObject(r) && typeof r.uplink == 'string' && r.uplink != '') ? r.uplink : _('an uplink without a name'),
	    reason = L.isObject(r) ? r.reason : null;

	if (reason == 'rate_limited')
		return isFigure(r.retry_after)
			? _('%s: too soon after the last check; try again in %d seconds').format(name, r.retry_after)
			: _('%s: too soon after the last check; the time to wait is not known').format(name);

	if (typeof reason == 'string' && RECHECK_REASONS.hasOwnProperty(reason))
		return '%s: %s'.format(name, RECHECK_REASONS[reason]);

	if (typeof reason == 'string' && reason != '')
		return _('%s: answer "%s"').format(name, reason);

	return _('%s: the daemon gave no reason').format(name);
}

/**
 * The headline and the sentences for an interface that the dial gate keeps down.
 *
 * @param {HyInterface} st An interface whose state is "waiting" or "held".
 * @returns {HyNotice}
 */
function gateNotice(st) {
	var gate = L.isObject(st.gate) ? st.gate : null,
	    what = followsText(gate),
	    time = (gate && isFigure(gate['for'])) ? duration(gate['for']) : null,
	    lines = [];

	if (ifaceState(st) == 'held') {
		lines.push(_('The dial gate took this interface down on purpose, and bringing it up by hand does nothing while the hold is in place.'));
		lines.push(time ? _('Held for %s.').format(time) : _('Held for a time that is not known.'));
		lines.push(_('The gate lets it dial when the uplink is confirmed working. To dial without this check, set "Wait for a working uplink on" to "off" under Network → Interfaces → this interface → Advanced Settings.'));

		return {
			cls: 'warning',
			head: _('Held down by the dial gate — %s is not confirmed working').format(what),
			lines: lines
		};
	}

	lines.push(_('This interface has not dialled yet, on purpose.'));
	lines.push((gate && typeof gate.verdict == 'string' && gate.verdict != '')
		? _('Last verdict read: %s.').format(CONN_STATES.hasOwnProperty(gate.verdict) ? CONN_STATES[gate.verdict] : '"%s"'.format(gate.verdict))
		: _('Last verdict read: not known.'));
	lines.push(time ? _('Waiting for %s.').format(time) : _('Waiting for a time that is not known.'));
	lines.push(_('It dials when the uplink is confirmed working. To dial without this check, set "Wait for a working uplink on" to "off" under Network → Interfaces → this interface → Advanced Settings; the waiting interface reads the setting again in about 15 seconds. Stopping the interface also ends the wait.'));

	return {
		cls: 'warning',
		head: _('Waiting to dial — %s is not confirmed working').format(what),
		lines: lines
	};
}

/**
 * The IPv6 state of an interface, as one sentence.
 *
 * @param {HyInterface} st
 * @returns {{cls: string, text: string}} cls is "ok", "bad", "idle" or "unknown".
 */
function ipv6Notice(st) {
	var server;

	if (st.ipv6 == 'ok')
		return { cls: 'ok', text: _('IPv6: the MTU is large enough.') };

	if (st.ipv6 == 'off')
		return { cls: 'idle', text: _('IPv6: turned off in the configuration of this interface.') };

	if (st.ipv6 != 'mtu_too_small')
		return { cls: 'unknown', text: _('IPv6: state not known.') };

	if (st.ipv6_cause == 'slot') {
		server = (typeof st.mtu_server == 'string' && st.mtu_server != '') ? st.mtu_server : _('a server that is not known');

		return { cls: 'bad', text: _('IPv6: off for this bring-up. The link MRU %s, stored by slot %s (%s), is below the %s that IPv6 needs.').format(figure(st.link_mru), figure(st.mtu_slot), server, figure(st.ipv6_need)) };
	}

	if (st.ipv6_cause == 'configured')
		return { cls: 'bad', text: _('IPv6: off for this bring-up. The configured link MRU %s is below the %s that IPv6 needs.').format(figure(st.link_mru), figure(st.ipv6_need)) };

	if (st.ipv6_cause == 'peer')
		return { cls: 'bad', text: _('IPv6: cannot run. The far end lowered the interface MTU to %s and IPv6 needs 1280.').format(figure(st.device_mtu)) };

	return { cls: 'bad', text: _('IPv6: the MTU is too small, for a cause that is not known.') };
}

/**
 * @typedef {Object} HyPinNotice
 * @property {boolean} pinned True when a pin of the link is on record.
 * @property {boolean} missing True for a connected link that has no pin on record while the pin setting of the interface is on.
 * @property {string} text Short text for a table cell.
 * @property {string} help Sentences that explain the short text.
 */

/**
 * The route pin of one link, as text. A connected link with no pin on record
 * has one of three texts, by the pin setting of its interface: off by
 * configuration, on (the pin is missing, which is a fault), and not known.
 *
 * @param {HyLink} l
 * @param {?HyInterface} st The document of the interface of the link, null when there is none.
 * @returns {HyPinNotice}
 */
function pinNotice(l, st) {
	var pin = L.isObject(l.pin) ? l.pin : null,
	    up = (l.state == 'carrying' || l.state == 'connected'),
	    setting = L.isObject(st) ? st.route_pin : null,
	    dst, dev;

	if (pin) {
		dst = (typeof pin.dst == 'string' && pin.dst != '') ? pin.dst : _('an address that is not known');
		dev = (typeof pin.dev == 'string' && pin.dev != '') ? pin.dev : _('a device that is not known');

		return {
			pinned: true,
			missing: false,
			text: (typeof pin.via == 'string' && pin.via != '')
				? _('%s via %s on %s').format(dst, pin.via, dev)
				: _('%s directly on %s').format(dst, dev),
			help: _('The host route that keeps the packets of this link out of the tunnel it carries.')
		};
	}

	if (!up)
		return {
			pinned: false,
			missing: false,
			text: _('no pin while not connected'),
			help: _('A link that is not connected has no host route to its server.')
		};

	if (setting === false)
		return {
			pinned: false,
			missing: false,
			text: _('pinning is off'),
			help: _('Route pinning is turned off in the configuration of this interface ("Do not pin server routes"), so this link has no host route to its server. This is the configured state and not a fault.')
		};

	if (setting === true)
		return {
			pinned: false,
			missing: true,
			text: _('pin missing'),
			help: _('Route pinning is on for this interface, and this connected link has no host route to its server on record. The client did not install one: the router has no route to the server outside the tunnel, the kernel refused the route, or the server already has a host route that this package did not install. The log of the client names the cause. Without a host route the link can drop when the default route of the tunnel is preferred to the route of the WAN.')
		};

	return {
		pinned: false,
		missing: false,
		text: _('no pin on record'),
		help: _('This link is connected and no host route to its server is on record. The router did not report the pin setting of this interface, so it is not known if pinning is off or if the pin is missing.')
	};
}

/**
 * The sentence for a failed call, with the age of the data on screen.
 *
 * @param {HyFault} f Why the last call failed.
 * @param {?number} lastGood Time of the last good answer, or null when there was none.
 * @returns {string}
 */
function staleText(f, lastGood) {
	return isFigure(lastGood)
		? _('%s The figures below are the last good answer, received at %s, and can be out of date. The page tries again by itself.').format(f.text, clock(lastGood))
		: _('%s No answer has been received yet. The page tries again by itself.').format(f.text);
}

/**
 * Wraps the work of a poll so that it never throws and never rejects.
 *
 * @param {function(): (Promise<void>|void)} work Fetches and draws.
 * @param {function(?string): void} report Gets a sentence when the work failed in the page's own code, and null when it finished.
 * @returns {function(): Promise<void>}
 */
function guarded(work, report) {
	function failed(e) {
		var msg = (e != null && e.message != null) ? String(e.message) : String(e);

		try {
			report(_('This page failed in its own code while it was drawing: %s. What is on screen can be out of date. Reload the page; if this stays, report it.').format(msg));
		}
		catch (e2) {
			console.error(e, e2);
		}
	}

	return function() {
		try {
			return Promise.resolve(work()).then(function() { report(null); }).catch(failed);
		}
		catch (e) {
			failed(e);
			return Promise.resolve();
		}
	};
}

var POLL_FAULT_LIMIT = 3;

/**
 * One tick of the shared poll: asks for the status and fills the cache that
 * statusOf reads.
 *
 * A good answer replaces the cache. A failed answer keeps the cache of the
 * last good answer and records the fault, so that the interface list can say
 * that its figures are old. The poll ends after POLL_FAULT_LIMIT answers in
 * sequence of the fault kinds "absent" and "denied". Only these two count,
 * because they do not go away in a session: the installed hysteria2-ppp can
 * be one that has no such ubus object, and this module is loaded on every
 * page that touches the network configuration. Every other answer sets the
 * count to 0, so a time-out, an outage and a malformed answer never end the
 * poll. When the poll ends, the cache is emptied and the fault stays.
 *
 * @returns {Promise<Object<string, HyInterface>>} The cache. Never rejects.
 */
function refresh() {
	return queryStatus().then(function(reply) {
		if (reply.ok) {
			failures = 0;
			pollFault = null;
			lastGood = reply.at;
			cache = reply.map;
			return cache;
		}

		pollFault = reply.fault;

		if (reply.fault.kind != 'absent' && reply.fault.kind != 'denied') {
			failures = 0;
			return cache;
		}

		if (++failures >= POLL_FAULT_LIMIT && started) {
			poll.remove(refresh);
			started = false;
			disabled = true;
			cache = {};
			lastGood = null;
		}

		return cache;
	});
}

/**
 * The sentence for the interface list while the newest answer of the shared
 * poll is a failed one.
 *
 * @returns {?string} Null when the newest answer was good and when no answer has come yet.
 */
function pollNotice() {
	if (pollFault === null)
		return null;

	if (disabled)
		return _('%s The interface list does not ask again until the page is loaded again.').format(pollFault.text);

	if (isFigure(lastGood))
		return _('%s The server count and the link faults shown for this interface are the last good answer, received at %s, and can be out of date. The page tries again by itself.').format(pollFault.text, clock(lastGood));

	return _('%s No answer has been received yet, so the state of the server links is not known. The page tries again by itself.').format(pollFault.text);
}

function start() {
	if (started || disabled)
		return;
	started = true;
	poll.add(refresh, 5);
}

return baseclass.extend({
	REASONS: REASONS,

	/* The sentence for a reason code, or the code itself when it is one this
	 * version does not know. Showing the bare code beats showing nothing: it is
	 * still greppable, and a package pair that has drifted is not a reason to
	 * withhold the only fact available. */
	reasonText: function(code) {
		if (!code)
			return null;
		return REASONS[code] || _('Unrecognised failure (%s)').format(code);
	},

	/* The label for a link state. "bundled" says whether this interface has a
	 * bundle for the link to be in, which is the one piece of context the state
	 * word does not carry: without a bundle "connected" is the whole truth, with
	 * one it leaves out the only thing the reader is asking. Optional, so a
	 * caller with no interface in hand still gets the plain vocabulary. */
	stateText: function(state, bundled) {
		if (bundled && state == 'connected')
			return CONNECTED_IN_BUNDLE;
		return STATES[state] || _('Unknown');
	},

	/* Amber for the same case, and for the same reason the label changes: green
	 * beside "In bundle" green says the two links are equally well understood,
	 * and one of them is not understood at all. Not red -- nothing is known to
	 * have failed, and an unsettled verdict is not a fault. */
	severity: function(state, bundled) {
		if (bundled && state == 'connected')
			return 'busy';
		return SEVERITY[state] || 'idle';
	},

	/* The live status of one interface, or null when there is none to be had.
	 *
	 * Synchronous on purpose. Its callers are getI18n and getErrors, which LuCI
	 * calls while building the interface status box and cannot await; the poll
	 * started here fills the cache, and LuCI re-runs that box every five seconds
	 * of its own accord, so the line appears one tick after the page and stays
	 * current without this module rendering anything itself.
	 *
	 * Starting the poll from the first live call is what keeps it off routers
	 * that have no Hysteria interface: protocol classes are loaded on every page
	 * that touches the network, and the protocol dropdown instantiates every one
	 * of them with a placeholder name. */
	statusOf: function(proto) {
		if (!proto || !proto.sid || proto.sid == '__dummy__')
			return null;
		start();
		if (typeof proto.isUp == 'function' && !proto.isUp())
			return null;
		return cache[proto.sid] || null;
	},

	/**
	 * The line for the Error row of one interface while the newest answer of
	 * the shared poll is a failed one.
	 *
	 * @param {Object} proto The protocol instance of the interface.
	 * @returns {?string} Null for a placeholder instance, for an interface that is not up, when the newest answer was good and when no answer has come yet.
	 */
	staleNotice: function(proto) {
		if (!proto || !proto.sid || proto.sid == '__dummy__')
			return null;

		if (typeof proto.isUp == 'function' && !proto.isUp())
			return null;

		return pollNotice();
	},

	/**
	 * One fresh status answer for a page that draws it. It does not start the
	 * shared poll and does not touch the cache that statusOf reads: a page that
	 * polls for itself needs no second poll of the same call.
	 *
	 * @returns {Promise<HyStatusReply>} Never rejects; a failed call is a reply with a fault.
	 */
	fetch: function() {
		return queryStatus();
	},

	/**
	 * The state of every uplink as connectivityd measured it.
	 *
	 * @returns {Promise<ConnReply>} Never rejects.
	 */
	connectivity: function() {
		return ask(function() { return callConnStatus(); }, 'connectivity', ABSENT_CONNECTIVITY, 'status').then(function(a) {
			var names, bad;

			if (a.fault)
				return { ok: false, at: a.at, fault: a.fault };

			if (a.raw.schema !== 2)
				return { ok: false, at: a.at, fault: fault('malformed', _('The connectivity daemon answers in a format this page does not know (schema %s).').format(figure(a.raw.schema))) };

			if (!L.isObject(a.raw.uplinks))
				return { ok: false, at: a.at, fault: fault('malformed', _('The connectivity daemon answered without a list of uplinks.')) };

			names = Object.keys(a.raw.uplinks);
			bad = names.filter(function(n) { return !L.isObject(a.raw.uplinks[n]); }).length;

			if (bad > 0)
				return { ok: false, at: a.at, fault: fault('malformed', _('The connectivity daemon gave a list in which %d of %d entries are not uplink documents.').format(bad, names.length)) };

			return { ok: true, at: a.at, doc: a.raw };
		});
	},

	/**
	 * The names of the uplinks connectivityd measures.
	 *
	 * @returns {Promise<ConnNamesReply>} Never rejects.
	 */
	uplinks: function() {
		return ask(function() { return callConnList(); }, 'connectivity', ABSENT_CONNECTIVITY, 'list').then(function(a) {
			if (a.fault)
				return { ok: false, at: a.at, fault: a.fault };

			if (!Array.isArray(a.raw.uplinks))
				return { ok: false, at: a.at, fault: fault('malformed', _('The connectivity daemon answered without a list of uplinks.')) };

			return {
				ok: true,
				at: a.at,
				names: a.raw.uplinks.filter(function(n) { return typeof n == 'string' && n != ''; })
			};
		});
	},

	/**
	 * Asks connectivityd to check now.
	 *
	 * @param {?string} uplink Name of one uplink, or null for every uplink.
	 * @returns {Promise<ConnRecheckReply>} Never rejects.
	 */
	recheck: function(uplink) {
		return ask(function() {
			return callConnRecheck(uplink == null ? undefined : uplink);
		}, 'connectivity', ABSENT_CONNECTIVITY, null).then(function(a) {
			if (a.fault)
				return { ok: false, at: a.at, fault: a.fault };

			if (!Array.isArray(a.raw.results))
				return { ok: false, at: a.at, fault: fault('malformed', _('The connectivity daemon answered the re-check request without a list of results.')) };

			return { ok: true, at: a.at, results: a.raw.results };
		});
	},

	/**
	 * Whether this login may start a re-check.
	 *
	 * @returns {Promise<?boolean>} True or false as the router says, null when the answer is not known. Never rejects.
	 */
	mayRecheck: function() {
		return ask(function() {
			return callAccess('ubus', 'connectivity', 'recheck');
		}, 'session', _('The router has no session service.'), 'access').then(function(a) {
			return (!a.fault && typeof a.raw.access == 'boolean') ? a.raw.access : null;
		});
	},

	NOT_KNOWN: NOT_KNOWN,

	figure: figure,
	duration: duration,
	clock: clock,
	ifaceState: ifaceState,
	followsText: followsText,
	gateNotice: gateNotice,
	ipv6Notice: ipv6Notice,
	pinNotice: pinNotice,
	connStateText: connStateText,
	connSeverity: connSeverity,
	connAdvice: connAdvice,
	connReasonText: connReasonText,
	recheckText: recheckText,
	staleText: staleText,
	guarded: guarded,
	faultOfReply: faultOfReply,
	faultOfError: faultOfError,

	/* A byte count as a human figure, identical to what hysteria-ppp-status
	 * prints for the same number. */
	fmtBytes: fmtBytes,

	/* A rate, from a byte count and the interval it was measured over. */
	fmtRate: function(bytes, seconds) {
		if (typeof bytes != 'number' || !(seconds > 0))
			return '-';
		return '%s/s'.format(fmtBytes(bytes / seconds));
	},

	/* One link's published rate series, as an array of { rx, tx } in bytes per
	 * second, oldest sample first.
	 *
	 * The wire format is the client's own -- comma-separated "rx:tx" byte counts,
	 * one per hist_step_ms -- and this is the only thing that reads it. Deltas
	 * rather than totals on purpose: the client sampled them against the router's
	 * monotonic clock, which is the only clock in this system that is both
	 * trustworthy and near the counters. Differencing successive polls in the
	 * browser was the alternative, and it divides by whatever the gap between two
	 * page timers happened to be.
	 *
	 * Anything malformed yields an empty series rather than a partial one. The
	 * value crosses ubus as a string this collector does not inspect, so it is the
	 * one field on the page that has had no schema applied to it. */
	rates: function(link) {
		var step, parts, rv = [], i, pair, rx, tx;

		if (!L.isObject(link) || typeof link.hist != 'string' || !link.hist.length)
			return [];

		step = link.hist_step_ms;
		if (typeof step != 'number' || !(step > 0))
			return [];

		parts = link.hist.split(',');

		/* The client publishes sixty samples. A far longer series is not a longer
		 * history, it is a file that is not what this thinks it is -- and it would
		 * be turned into a polygon with that many points. The bound is generous
		 * rather than exact so that a future client with a finer step is not
		 * rejected by a page that has not been updated with it. */
		if (parts.length > MAX_HISTORY_SAMPLES)
			return [];

		for (i = 0; i < parts.length; i++) {
			pair = parts[i].split(':');
			if (pair.length != 2)
				return [];
			rx = parseInt(pair[0], 10) * 1000 / step;
			tx = parseInt(pair[1], 10) * 1000 / step;
			/* Checked after the division rather than before it. parseInt of a
			 * three-hundred-digit token is a finite double, and it is the scaling
			 * that tips it to Infinity -- which would reach the graph as a scale of
			 * Infinity and put the literal string "NaN" in an SVG coordinate. */
			if (!isFinite(rx) || !isFinite(tx) || rx < 0 || tx < 0)
				return [];
			rv.push({ rx: rx, tx: tx });
		}

		return rv;
	},

	/* How many links are confirmed in the bundle, how many are up without that
	 * having been settled, and the total of the two.
	 *
	 * Here rather than in the status page because links_up -- which is the only
	 * count the collector publishes -- is the sum, and both surfaces were reading
	 * it as though it were the first. That is the drift this module exists to
	 * stop: the interface list said "3 of 3 servers" while the status page said
	 * one of them was unconfirmed, about the same router, in the same second.
	 *
	 * Derived from the links array rather than from a new collector field, so it
	 * is right against every hysteria2-ppp that has ever shipped this object:
	 * links_up is carrying + connected by construction, so counting the states
	 * back out cannot disagree with it. */
	tally: function(st) {
		var links = (L.isObject(st) && Array.isArray(st.links)) ? st.links : [], i,
		    rv = { carrying: 0, unconfirmed: 0, up: 0 };

		for (i = 0; i < links.length; i++) {
			if (!L.isObject(links[i]))
				continue;

			if (links[i].state == 'carrying')
				rv.carrying++;
			else if (links[i].state == 'connected')
				rv.unconfirmed++;
		}

		rv.up = rv.carrying + rv.unconfirmed;
		return rv;
	},

	/* What is wrong with this interface, as sentences, or an empty list when the
	 * answer is "nothing".
	 *
	 * Capped, and the cap is not cosmetic: this goes into the interface status
	 * box beside Uptime and RX, and a sixteen-server bundle whose LNS has gone
	 * away would otherwise push every other interface on the page off the screen.
	 * The status page is where the full list belongs. */
	problems: function(st, limit) {
		var rv = [], links = Array.isArray(st.links) ? st.links : [], i, l, name, code;

		if (st.ipv6 == 'mtu_too_small')
			rv.push(ipv6Notice(st).text);

		if (st.bundle_state == 'refused')
			rv.push(isFigure(st.links_configured)
				? _('The server did not accept Multilink PPP, so this is a single link; the other %d servers stay idle.').format(Math.max(0, st.links_configured - 1))
				: _('The server did not accept Multilink PPP, so this is a single link.'));

		for (i = 0; i < links.length; i++) {
			l = links[i];
			if (!L.isObject(l) || l.state == 'carrying' || l.state == 'connected')
				continue;

			name = (typeof l.server == 'string' && l.server != '') ? l.server : _('server %s').format(figure(l.slot));
			code = L.isObject(l.last_error) ? l.last_error.code : null;

			if (l.state == 'refused')
				rv.push('%s: %s'.format(name, REASONS.MLPPP_JOIN_REFUSED));
			else if (code)
				rv.push(_('%s is not connected — %s').format(name, this.reasonText(code)));
			else if (st.bundle_state != 'down')
				rv.push(_('%s is not connected').format(name));
		}

		limit = limit || 3;
		if (rv.length > limit)
			rv = rv.slice(0, limit).concat([
				_('%d more link problems; see Status → Hysteria 2 Links.').format(rv.length - limit)
			]);

		return rv;
	}
});
