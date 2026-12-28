'use strict';
'require uci';
'require form';
'require network';
'require hysteria as hy';

/* ppp.sh names the device "${proto}-${interface}", which would be hysteria-wan.
 * The proto handler overrides that to hy-<interface>, so this pattern and
 * getIfname below have to agree with it: get it wrong and LuCI treats the device
 * as a missing physical one and will not show the interface as up. */
network.registerPatternVirtual(/^hy-.+$/);

/* Every reason this protocol can report, registered from the one place they are
 * written down.
 *
 * They reach a subscriber by two routes -- netifd's error channel for what the
 * handler refuses at setup, and the status object for what an individual link
 * fails with while running -- and the sentence must be the same either way. Two
 * copies would drift, and the drift would be invisible: each route looks correct
 * on its own.
 *
 * Settings this page does not render can still be set with "uci set", and the
 * proto handler refuses the combinations that cannot work rather than bringing a
 * link up that will never connect. Registering the codes is what turns those
 * refusals into a sentence on the interface status instead of a bare identifier.
 *
 * ReasonCode.String() in the Go client is the other half of the running-failure
 * half of this list. */
Object.keys(hy.REASONS).forEach(function(code) {
	network.registerErrorCode(code, hy.REASONS[code]);
});

/* keepalive is one UCI option holding "<failures> <interval>", which ppp.sh turns
 * into pppd's lcp-echo-failure and lcp-echo-interval. It is presented as two
 * fields, the way every other PPP protocol in LuCI does it. */
function write_keepalive(section_id, value) {
	var f_opt = this.map.lookupOption('_keepalive_failure', section_id),
	    i_opt = this.map.lookupOption('_keepalive_interval', section_id),
	    f = parseInt(f_opt?.[0]?.formvalue(section_id), 10),
	    i = parseInt(i_opt?.[0]?.formvalue(section_id), 10);

	if (isNaN(i))
		i = 1;

	if (isNaN(f))
		f = (i == 1) ? null : 5;

	if (f !== null)
		uci.set('network', section_id, 'keepalive', '%d %d'.format(f, i));
	else
		uci.unset('network', section_id, 'keepalive');
}

/**
 * Reduces one server address to the key by which this page compares servers.
 *
 * The comparison is textual and narrow. It finds the repeat that an operator
 * makes by accident: one address written two times, with and without the port
 * that the client uses by default, or with the host name in a different case.
 * "example.com", "example.com:443" and "EXAMPLE.COM" all give
 * "example.com:443". 443 is the default of the client for an address with no
 * port (parseServerAddrString in the Go client), so two such entries dial the
 * same socket.
 *
 * Names are not resolved, so two names for one address, a name and its
 * address, and two spellings of one IPv6 address (2001:db8::1 and
 * 2001:0db8:0:0:0:0:0:1) are different keys. The router resolves a name for
 * itself and the browser can get a different answer, and two names for one
 * concentrator are an arrangement and not a typing error, because the claim
 * pool gives each link an address that is free. A port hopping range is
 * compared as its text, so "443,8443" and "8443,443" are two servers.
 *
 * The rules of the parse:
 * - An IPv6 literal with a port is in brackets ([2001:db8::1]:443), so that
 *   the colons in it are not read as the port separator.
 * - An address with an opening bracket and no closing bracket is not an
 *   address. Its key is its text in lower case, so a half-typed entry is
 *   never equal to a complete one.
 * - More than one colon without brackets is a bare IPv6 literal, which has no
 *   port: the text after its last colon is a part of the address.
 * - Only the host goes to lower case, because only a host name is
 *   case-insensitive.
 * - A host with colons gets its brackets back. The comparison does not need
 *   them; the key is the text that the refusal shows to the operator, and
 *   "2001:db8::1:443" does not read as an address.
 *
 * @param {*} value One server address as typed or as stored.
 * @param {?string} [hop_port] Uniform port-hop replacement when port hopping is active.
 * @returns {?string} The key, or null for an empty value.
 */
function server_key(value, hop_port) {
	var s = (value == null) ? '' : String(value).trim(),
	    host, port, i;

	if (s == '')
		return null;

	if (s.charAt(0) == '[') {
		i = s.indexOf(']');
		if (i < 0)
			return s.toLowerCase();
		host = s.substring(1, i);
		port = (s.charAt(i + 1) == ':') ? s.substring(i + 2) : '';
	}
	else {
		i = s.lastIndexOf(':');
		if (i < 0 || s.indexOf(':') != i) {
			host = s;
			port = '';
		}
		else {
			host = s.substring(0, i);
			port = s.substring(i + 1);
		}
	}

	host = host.toLowerCase();
	if (typeof hop_port == 'string' && hop_port != '')
		port = hop_port;

	return '%s:%s'.format((host.indexOf(':') < 0) ? host : '[%s]'.format(host),
	                      (port == '') ? '443' : port);
}

function option_value(map, section_id, name) {
	var opt = (map && typeof map.lookupOption == 'function')
		? map.lookupOption(name, section_id)?.[0]
		: null;

	if (opt && typeof opt.formvalue == 'function')
		return opt.formvalue(section_id);

	return uci.get('network', section_id, name);
}

function form_hop_port(map, section_id) {
	var enabled = option_value(map, section_id, 'port_hop_enabled'),
	    range;

	if (enabled != '1')
		return null;

	range = option_value(map, section_id, 'port_hop_range');
	range = (range == null) ? '' : String(range).trim();

	return (range != '') ? range : '*';
}

function uci_hop_port(section_id) {
	var enabled = uci.get('network', section_id, 'port_hop_enabled'),
	    range;

	if (enabled != '1')
		return null;

	range = uci.get('network', section_id, 'port_hop_range');
	range = (range == null) ? '' : String(range).trim();

	return (range != '') ? range : '*';
}

/* Every address this interface would dial, as the form currently stands: the
 * single "server" plus every "extra_server" row.
 *
 * The whole set, because the duplicate an operator actually creates is the main
 * server repeated in the list rather than two identical list rows.
 *
 * Read through lookupOption and formvalue rather than from the value handed to
 * the validator, which is only ever the one field being edited. Null-safe
 * because a validator runs once as its own widget is created, when the other
 * field may not have been rendered yet. */
function form_servers(map, section_id) {
	var s = option_value(map, section_id, 'server'),
	    e = option_value(map, section_id, 'extra_server');

	return [].concat(s || [], e || []);
}

/* The same set as UCI already holds it, which on a section that exists is what
 * somebody configured before this page was opened. */
function uci_servers(section_id) {
	return [].concat(uci.get('network', section_id, 'server') || [],
	                 uci.get('network', section_id, 'extra_server') || []);
}

/**
 * The keys that appear more than once, each named once.
 *
 * The lists are arrays with a linear scan: HYSTERIA_MAX_LINKS bounds them at
 * sixteen entries, and an array has no property name, such as "constructor",
 * that the name of a concentrator can be equal to.
 *
 * @param {Array<*>} list Server addresses.
 * @param {?string} [hop_port] Uniform port-hop replacement when active.
 * @returns {string[]} The repeated keys.
 */
function duplicate_servers(list, hop_port) {
	var seen = [], dup = [], i, k;

	for (i = 0; i < list.length; i++) {
		k = server_key(list[i], hop_port);
		if (k == null)
			continue;
		if (seen.indexOf(k) < 0)
			seen.push(k);
		else if (dup.indexOf(k) < 0)
			dup.push(k);
	}

	return dup;
}

function is_valid_port(s) {
	var n;

	if (!/^[1-9]\d{0,4}$/.test(s))
		return false;

	n = parseInt(s, 10);

	return (n >= 1 && n <= 65535);
}

function is_valid_ipv4(s) {
	var parts, i, n;

	if (typeof s != 'string' || s == '0.0.0.0')
		return false;

	parts = s.split('.');
	if (parts.length != 4)
		return false;

	for (i = 0; i < 4; i++) {
		if (!/^(0|[1-9]\d{0,2})$/.test(parts[i]))
			return false;
		n = parseInt(parts[i], 10);
		if (n < 0 || n > 255)
			return false;
	}

	return true;
}

function is_valid_ipv6(s) {
	var parts, groups, left, right, i;

	if (typeof s != 'string' || s == '' || s.indexOf(':') < 0)
		return false;

	if (/^::0*$/.test(s) || /^0(:0){7}$/.test(s))
		return false;

	if (s.indexOf(':::') > -1)
		return false;

	parts = s.split('::');
	if (parts.length > 2)
		return false;

	if (parts.length == 2) {
		left = (parts[0] == '') ? [] : parts[0].split(':');
		right = (parts[1] == '') ? [] : parts[1].split(':');
		if (left.length + right.length >= 8)
			return false;
		groups = left.concat(right);
	}
	else {
		groups = s.split(':');
		if (groups.length != 8)
			return false;
	}

	for (i = 0; i < groups.length; i++)
		if (!/^[0-9A-Fa-f]{1,4}$/.test(groups[i]))
			return false;

	return true;
}

function is_valid_domain(s) {
	var h, labels, i, allNum = true;

	if (typeof s != 'string' || s.length == 0 || s.length > 253)
		return false;

	h = s.endsWith('.') ? s.slice(0, -1) : s;
	if (h == '')
		return false;

	labels = h.split('.');
	for (i = 0; i < labels.length; i++) {
		if (labels[i].length == 0 || labels[i].length > 63)
			return false;
		if (!/^[A-Za-z0-9-]+$/.test(labels[i]) || labels[i].startsWith('-') || labels[i].endsWith('-'))
			return false;
		if (!/^\d+$/.test(labels[i]))
			allNum = false;
	}

	return !allNum;
}

function validate_dns_server(section_id, value) {
	var spec = (value == null) ? '' : String(value).trim(),
	    allowDomain = false, scheme, authority, slash, path, closeIdx, host, port;

	if (spec == '')
		return true;

	if (/[\s?#@]/.test(spec))
		return hy.REASONS.DNS_SERVER_INVALID;

	if (spec.indexOf('://') > -1) {
		scheme = spec.substring(0, spec.indexOf('://')).toLowerCase();
		authority = spec.substring(spec.indexOf('://') + 3);
		if (scheme == 'udp' || scheme == 'tcp') {
			allowDomain = false;
			if (authority.endsWith('/'))
				authority = authority.slice(0, -1);
			if (authority.indexOf('/') > -1)
				return hy.REASONS.DNS_SERVER_INVALID;
		}
		else if (scheme == 'tls') {
			allowDomain = true;
			if (authority.endsWith('/'))
				authority = authority.slice(0, -1);
			if (authority.indexOf('/') > -1)
				return hy.REASONS.DNS_SERVER_INVALID;
		}
		else if (scheme == 'https') {
			allowDomain = true;
			slash = authority.indexOf('/');
			if (slash > -1) {
				path = authority.substring(slash);
				authority = authority.substring(0, slash);
				if (path == '')
					return hy.REASONS.DNS_SERVER_INVALID;
			}
		}
		else {
			return hy.REASONS.DNS_SERVER_INVALID;
		}
	}
	else {
		authority = spec;
		allowDomain = false;
	}

	if (authority == '')
		return hy.REASONS.DNS_SERVER_INVALID;

	if (authority.startsWith('[')) {
		closeIdx = authority.indexOf(']');
		if (closeIdx < 0)
			return hy.REASONS.DNS_SERVER_INVALID;
		host = authority.substring(1, closeIdx);
		if (!is_valid_ipv6(host))
			return hy.REASONS.DNS_SERVER_INVALID;
		if (closeIdx == authority.length - 1)
			return true;
		if (authority.charAt(closeIdx + 1) != ':' || !is_valid_port(authority.substring(closeIdx + 2)))
			return hy.REASONS.DNS_SERVER_INVALID;
		return true;
	}

	if (authority.indexOf(':') != authority.lastIndexOf(':'))
		return is_valid_ipv6(authority) ? true : hy.REASONS.DNS_SERVER_INVALID;

	if (authority.indexOf(':') > -1) {
		host = authority.substring(0, authority.indexOf(':'));
		port = authority.substring(authority.indexOf(':') + 1);
		if (!is_valid_port(port))
			return hy.REASONS.DNS_SERVER_INVALID;
	}
	else {
		host = authority;
	}

	if (is_valid_ipv4(host))
		return true;

	if (allowDomain && is_valid_domain(host))
		return true;

	return hy.REASONS.DNS_SERVER_INVALID;
}

function validate_port_hop_range(section_id, value) {
	var spec = (value == null) ? '' : String(value).trim(),
	    segs, i, parts, lo, hi, total = 0;

	if (spec == '')
		return (option_value(this.map, section_id, 'port_hop_enabled') == '1')
			? hy.REASONS.PORT_HOP_RANGE_MISSING
			: true;

	if (!/^[0-9,-]+$/.test(spec) || spec.startsWith(',') || spec.endsWith(',') || spec.indexOf(',,') > -1)
		return hy.REASONS.PORT_HOP_RANGE_INVALID;

	segs = spec.split(',');
	for (i = 0; i < segs.length; i++) {
		parts = segs[i].split('-');
		if (parts.length == 1) {
			if (!is_valid_port(parts[0]))
				return hy.REASONS.PORT_HOP_RANGE_INVALID;
			total += 1;
		}
		else if (parts.length == 2) {
			if (!is_valid_port(parts[0]) || !is_valid_port(parts[1]))
				return hy.REASONS.PORT_HOP_RANGE_INVALID;
			lo = parseInt(parts[0], 10);
			hi = parseInt(parts[1], 10);
			if (lo > hi)
				return hy.REASONS.PORT_HOP_RANGE_INVALID;
			total += (hi - lo + 1);
		}
		else {
			return hy.REASONS.PORT_HOP_RANGE_INVALID;
		}
	}

	return (total >= 2) ? true : hy.REASONS.PORT_HOP_RANGE_INVALID;
}

function parse_duration_seconds(raw) {
	var m = /^([1-9]\d{0,5})([smh]?)$/.exec(raw), n, mult = 1;

	if (!m)
		return null;

	n = parseInt(m[1], 10);
	if (m[2] == 'm')
		mult = 60;
	else if (m[2] == 'h')
		mult = 3600;

	return n * mult;
}

function validate_hop_interval(section_id, value) {
	var spec = (value == null) ? '' : String(value).trim(),
	    parts, lo, hi;

	if (spec == '')
		return true;

	parts = spec.split('-');
	if (parts.length == 1) {
		lo = parse_duration_seconds(parts[0]);
		return (lo != null && lo >= 5) ? true : hy.REASONS.HOP_INTERVAL_INVALID;
	}
	if (parts.length == 2) {
		lo = parse_duration_seconds(parts[0]);
		hi = parse_duration_seconds(parts[1]);
		return (lo != null && hi != null && lo >= 5 && lo <= hi)
			? true
			: hy.REASONS.HOP_INTERVAL_INVALID;
	}

	return hy.REASONS.HOP_INTERVAL_INVALID;
}

function validate_bandwidth(section_id, value) {
	var spec = (value == null) ? '' : String(value).trim();

	if (spec == '' || /^(0|auto|bbr)$/i.test(spec))
		return true;

	return /^[1-9]\d{0,9}\s*(b|bps|k|kb|kbps|m|mb|mbps|g|gb|gbps|t|tb|tbps)$/i.test(spec)
		? true
		: hy.REASONS.BANDWIDTH_INVALID;
}

function validate_max_links(section_id, value) {
	var spec = (value == null) ? '' : String(value).trim(), n;

	if (spec == '' || /^(0|auto)$/i.test(spec))
		return true;

	if (!/^[1-9]\d?$/.test(spec))
		return hy.REASONS.MAX_LINKS_INVALID;

	n = parseInt(spec, 10);

	return (n >= 1 && n <= 16) ? true : hy.REASONS.MAX_LINKS_INVALID;
}

/**
 * The validator of the two server fields. It refuses a repeated address with
 * a sentence and changes no field.
 *
 * The sentence names the address that repeats and tells how to configure a
 * repeat on purpose, and each character stays where the operator typed it. A
 * DynamicList can rewrite its rows only under the cursor, and a rewrite
 * cannot tell an accidental repeat from a bundle of two links to one
 * concentrator that an operator set up on purpose.
 *
 * The protocol handler has no part in this check. It dials what UCI says, one
 * link for each entry, repeats included: two sessions to one LNS are a valid
 * Multilink PPP configuration and the claim pool supports them. The form only
 * declines to make such a configuration by accident.
 *
 * A repeat that the configuration already holds is permitted; only a repeat
 * that the form adds is refused. Such a repeat is set from the command line,
 * and a refusal of it stops each later edit of each other field of the
 * interface (the pin, the password, the MTU) until the operator removes an
 * arrangement that the handler supports.
 *
 * The validator is on the two fields because LuCI runs a validator only on
 * the widget that it belongs to: on one field only, it finds the repeat that
 * is typed there and not the one that is typed into the other field.
 *
 * @this {Object} The form option.
 * @param {string} section_id Name of the interface section.
 * @returns {(boolean|string)} True, or the sentence of the refusal.
 */
function validate_unique_servers(section_id) {
	var hop = form_hop_port(this.map, section_id),
	    dup = duplicate_servers(form_servers(this.map, section_id), hop),
	    configured;

	if (!dup.length)
		return true;

	configured = duplicate_servers(uci_servers(section_id), uci_hop_port(section_id));
	dup = dup.filter(function(k) { return configured.indexOf(k) < 0; });

	if (!dup.length)
		return true;

	return _('Already configured on this interface: %s. An address with no port is compared as port 443, and a hostname is compared without regard to case. Two links to one concentrator is a valid configuration, but this page will not create one — set it with "uci add_list" on this interface if that is what you want.').format(dup.join(', '));
}

function revalidate_servers(peers) {
	var names = Array.isArray(peers) ? peers : [ peers ];

	return function(ev, section_id) {
		var opts = [ this ], i;

		if (this.map && typeof this.map.lookupOption == 'function')
			for (i = 0; i < names.length; i++)
				opts.push(this.map.lookupOption(names[i], section_id)?.[0]);

		for (i = 0; i < opts.length; i++)
			if (opts[i] && typeof opts[i].triggerValidation == 'function')
				opts[i].triggerValidation(section_id);
	};
}

/* The values of connectivity_gate that the protocol handler reads as "follow
 * any uplink" and as "no gate", beside the unset option and "0" that this form
 * writes for the two. An interface configured from the command line can hold
 * one of them, and the selector then shows it for what it means. */
var GATE_ANY = [ '1', 'yes', 'on', 'true', 'auto' ];
var GATE_OFF = [ 'no', 'off', 'false', 'disabled' ];

/* The form of an uplink name. A value of another form cannot be an uplink. */
var GATE_NAME = /^[A-Za-z0-9_]+$/;

var PIN_OFF = [ '1', 'yes', 'on', 'true' ];

/**
 * The value of option nohostroute for the form. The protocol handler reads
 * each word of PIN_OFF as "pin off", and the checkbox knows only "1", so each
 * of these words is given to the form as "1"; a save then writes "1".
 *
 * @param {string} section_id Name of the interface section.
 * @returns {?string} "1" for a word of PIN_OFF, else the stored value; null when the option is not set.
 */
function pin_off_value(section_id) {
	var v = uci.get('network', section_id, 'nohostroute');

	if (v == null)
		return null;

	return (PIN_OFF.indexOf(v) > -1) ? '1' : v;
}

var GATE_HELP = _('This interface dials only after the WAN it is carried over has been confirmed to reach the internet. The <code>connectivityd</code> package confirms it; until it reports that WAN working — not behind a captive portal, not merely reachable — this interface waits. <em>any uplink</em> is the default and follows all WANs together, which is what a router with a single WAN wants. On a router with more than one WAN, select the WAN that carries this tunnel, or the tunnel can wait because of the other WAN. <em>off</em> dials without waiting; the interface also dials without waiting when <code>connectivityd</code> is removed, disabled, not running or not able to measure. An interface that is waiting reads a change in about 15 seconds; an interface that is up reads it the next time it connects. Status → Hysteria 2 Links shows what a waiting interface waits for.');

var GATE_NOTES = {
	absent: _('<strong>connectivityd does not answer on this router now</strong>, so the list holds the interfaces of the network configuration only.'),
	denied: _('<strong>This login may not read the uplinks of connectivityd</strong>, so the list holds the interfaces of the network configuration only.'),
	timeout: _('<strong>connectivityd did not answer in time</strong>, so the list holds the interfaces of the network configuration only.'),
	failed: _('<strong>The uplinks of connectivityd could not be read</strong>, so the list holds the interfaces of the network configuration only.')
};

/**
 * Fills the choices of the dial gate selector: any uplink, off, the uplinks
 * that connectivityd measures, the other interfaces of the network
 * configuration, and the value the interface has now when it is none of these.
 *
 * @param {Object} o The form option; its keylist, vallist and description are replaced.
 * @param {string} section_id Name of the interface section.
 * @param {ConnNamesReply} reply The uplink names of connectivityd, or why they are not known.
 */
function gate_choices(o, section_id, reply) {
	var current = uci.get('network', section_id, 'connectivity_gate'),
	    measured = reply.ok ? reply.names.filter(function(n) { return GATE_NAME.test(n); }).sort() : [],
	    configured = [];

	uci.sections('network', 'interface', function(sec) {
		var name = sec['.name'];

		if (typeof name == 'string' && GATE_NAME.test(name) && name != 'loopback' &&
		    name != section_id && sec.proto != 'hysteria' && measured.indexOf(name) < 0)
			configured.push(name);
	});

	o.keylist = [];
	o.vallist = [];

	o.value('', _('any uplink'));
	o.value('0', _('off: dial without waiting'));

	measured.forEach(function(n) {
		if (n != section_id)
			o.value(n, _('%s (uplink that connectivityd measures)').format(n));
	});

	configured.sort().forEach(function(n) {
		o.value(n, reply.ok
			? _('%s (interface that connectivityd does not measure now)').format(n)
			: _('%s (interface)').format(n));
	});

	if (typeof current == 'string' && current != '' && o.keylist.indexOf(current) < 0) {
		if (GATE_ANY.indexOf(current) > -1)
			o.value(current, _('any uplink (written as "%s")').format(current));
		else if (GATE_OFF.indexOf(current) > -1)
			o.value(current, _('off: dial without waiting (written as "%s")').format(current));
		else if (GATE_NAME.test(current))
			o.value(current, _('%s (set now; no uplink or interface of this name is known)').format(current));
		else
			o.value(current, _('%s (set now; not a name an uplink can have, so the gate is off)').format(current));
	}

	if (reply.ok)
		o.description = GATE_HELP;
	else
		o.description = GATE_HELP + ' ' + (GATE_NOTES.hasOwnProperty(reply.fault.kind) ? GATE_NOTES[reply.fault.kind] : GATE_NOTES.failed);
}

return network.registerProtocol('hysteria', {
	/* The Protocol row of the interface status box, and one of exactly two rows
	 * in that box a protocol gets to fill.
	 *
	 * render_status() in luci-mod-network builds the rest of it -- Carrier,
	 * Uptime, RX, TX, the addresses -- straight off the device, from a fixed
	 * list. There is no hook for adding a row of one's own, so the count of
	 * connected servers goes here and the servers that are missing go on the
	 * Error row below. Counting the norm and naming the exception: when every
	 * server is carrying nobody needs their names, and when one is not, its
	 * address is the only thing anybody wants.
	 *
	 * The suffix appears only where there is live data for a real interface.
	 * getI18n is also what fills the protocol dropdown, and those instances are
	 * created with a placeholder name and no runtime state -- so "Hysteria2 PPP
	 * — 2 of 3 servers" cannot end up as something an operator is offered to
	 * choose. */
	getI18n: function() {
		var base = _('Hysteria2 PPP'),
		    st = hy.statusOf(this),
		    t;

		if (!st)
			return base;

		/* Extra servers configured and switched off. Worth saying, because the
		 * interface otherwise looks exactly like one that was only ever given a
		 * single server, and "why is my second concentrator idle" has no answer
		 * anywhere else on the router. */
		if (st.servers_ignored > 0)
			return '%s — %s'.format(base,
				_('single link, %d server not in use').format(st.servers_ignored));

		/* One server is not a bundle, and "1 of 1 servers" is noise beside an
		 * Uptime row that already says the link is up. */
		if (st.links_configured > 1) {
			t = hy.tally(st);

			/* Where some link is up without its bundle membership having been
			 * settled, this row has to say so. The plain count is links_up, which
			 * includes those links -- so an interface the status page is warning
			 * about would otherwise read "3 of 3 servers" here, and of the two
			 * surfaces the reassuring one is the one an operator sees first.
			 *
			 * It stays a count rather than becoming a sentence: this is the
			 * Protocol row, sharing a narrow box with Uptime and RX, and the
			 * explanation belongs on the page the count is inviting them to. */
			if (st.bundle_state == 'formed' && t.unconfirmed > 0)
				return '%s — %s'.format(base,
					_('%d of %d servers confirmed').format(t.carrying, st.links_configured));

			return '%s — %s'.format(base,
				_('%d of %d servers').format(t.up, st.links_configured));
		}

		return base;
	},

	/* The Error row, which is where a server that is not connected gets named.
	 *
	 * netifd's own errors come first and are untouched: AUTH_FAILED and the rest
	 * still arrive and still read exactly as they did. What is added is the half
	 * netifd cannot see, because a member link has no error channel of its own --
	 * netifd has one per interface and the holder owns it.
	 *
	 * A degraded bundle is a genuine fault that is otherwise invisible: the
	 * interface is up, the traffic counters move, and the only symptom is a
	 * fraction of the throughput that was configured. It clears itself the moment
	 * the link comes back.
	 *
	 * The last line is there only while the newest status answer is a failed
	 * one: the server count and the faults above it are then the last good
	 * answer, and the line says so and gives its time. */
	getErrors: function() {
		var rv = this.super('getErrors', []) || [],
		    st = hy.statusOf(this),
		    stale = hy.staleNotice(this);

		if (st)
			rv = rv.concat(hy.problems(st));

		if (stale !== null)
			rv = rv.concat([ stale ]);

		return rv.length ? rv : null;
	},

	/* The live device once netifd reports one, and before that the same name the
	 * proto handler will ask for -- including its truncation to 15 characters,
	 * which is all a Linux network device name holds. Computing the untruncated
	 * name here would stop matching the device the kernel actually created, and
	 * containsDevice below would then report a working interface as down. */
	getIfname: function() {
		return this._ubus('l3_device') || 'hy-%s'.format(this.sid.substring(0, 12));
	},

	/* getPackageName is the current name; getOpkgPackage is kept for older LuCI,
	 * where it is what drives the "install package" prompt. */
	getPackageName: function() {
		return 'hysteria2-ppp';
	},

	getOpkgPackage: function() {
		return 'hysteria2-ppp';
	},

	isFloating: function() {
		return true;
	},

	isVirtual: function() {
		return true;
	},

	getDevices: function() {
		return null;
	},

	containsDevice: function(ifname) {
		return (network.getIfnameOf(ifname) == this.getIfname());
	},

	/* This form is deliberately the short list: what a subscriber needs to get a
	 * link up, and nothing else.
	 *
	 * The protocol handler understands considerably more than appears here --
	 * obfuscation, bandwidth hints, port hopping, camouflage, fast open and the
	 * rest are all declared in hysteria.sh and can be set with "uci set" on the
	 * interface section, or supplied wholesale through the custom configuration
	 * file below. Leaving them off the page keeps the common case legible; it
	 * does not remove them from the product. */
	/**
	 * Adds the options of this protocol to the interface form.
	 *
	 * connectivity_gate (the connectivity dial gate) and nohostroute are plain
	 * UCI options. The scripts that act on them read them from UCI with
	 * config_get, and the protocol handler does not declare them to netifd with
	 * proto_config_add_*: netifd keeps the option list of a protocol from the
	 * one dump that it makes when it starts and drops each option that is not in
	 * that list, so a declared option has no effect until the network restarts,
	 * and that restart takes every interface of the router down. An interface
	 * that waits reads connectivity_gate again in about fifteen seconds; an
	 * interface that is up reads it the next time it connects.
	 *
	 * connectivity_gate is a selector and not a text field, because a value
	 * that is not the name of an uplink turns the gate off with no message, and
	 * the names are known. The load of the option fills the choices from
	 * connectivityd and from the network configuration (gate_choices).
	 *
	 * nohostroute is a form control because the pin is on by default and silent
	 * while it works: an operator who needs it off is in the middle of a fault,
	 * and the form is where that operator can find the setting without an edit
	 * of /etc/config/network by hand.
	 *
	 * @param {Object} s The form section of the interface.
	 */
	renderFormOptions: function(s) {
		var o;

		/* --- the Hysteria 2 connection --- */

		o = s.taboption('general', form.Value, 'server', _('Server address'),
			_('Hysteria 2 server, as <code>host:port</code>. The port defaults to 443 when it is left off. This is the access concentrator the PPP session is carried to. It may not repeat one of the additional servers below; their description says why, and how to configure a deliberate repeat.'));
		o.rmempty = false;
		o.placeholder = 'example.com:443';
		o.validate = validate_unique_servers;
		o.onchange = revalidate_servers('extra_server');

		/* One interface, several access concentrators, bundled by Multilink PPP at
		 * the LNS. Each entry is one more PPP link carrying the same account.
		 *
		 * There is no ordering significance. The server above is simply the one
		 * configured first: the handler pools every address and each link claims
		 * whichever is free, so losing any one of them costs that link's share and
		 * nothing more. */
		o = s.taboption('general', form.DynamicList, 'extra_server', _('Additional servers (Multilink PPP)'),
			_('Further Hysteria 2 servers, one PPP link each, bundled with the server above into a single connection. All links carry the same account and must reach the same LNS, and the LNS has to support Multilink PPP over L2TP. Leave empty for an ordinary single-server link. No address here may repeat another, or the server above: <code>example.com</code>, <code>example.com:443</code> and <code>EXAMPLE.COM</code> all name the same one. A repeat is refused rather than removed, so nothing you typed disappears. Two links to one concentrator is a legitimate bundle and the protocol dials this list exactly as configured — set that up from the command line with <code>uci add_list network.&lt;interface&gt;.extra_server=example.com:443</code>, and this page will leave it in place.'));
		o.placeholder = 'example2.com:443';
		o.validate = validate_unique_servers;
		o.onchange = revalidate_servers('server');

		o = s.taboption('general', form.Flag, 'dns_discovery', _('Use DNS service discovery'),
			_('Resolve all <code>A</code> and <code>AAAA</code> records of configured server domain names at connect and reconnect time, bundling every healthy discovered server up to 16 links.'));
		o.default = o.disabled;

		o = s.taboption('general', form.Value, 'dns_server', _('Service discovery DNS server override'),
			_('Optional DNS server used <strong>only</strong> to resolve Hysteria server domain names during service discovery above; system and tunnel DNS are untouched. Accepts an IP address with optional port (<code>8.8.8.8</code>, <code>127.0.0.1:5335</code>, <code>[2606:4700:4700::1111]:53</code>), <code>udp://IP[:port]</code>, <code>tcp://IP[:port]</code>, <code>tls://host[:port]</code>, or <code>https://host[:port][/path]</code>. Leave empty to use the router\'s system resolver.'));
		o.placeholder = '8.8.8.8 or https://1.1.1.1/dns-query';
		o.depends('dns_discovery', '1');
		o.validate = validate_dns_server;

		o = s.taboption('general', form.Flag, 'port_hop_enabled', _('Enable port hopping'),
			_('Hop across a UDP port range uniformly on every configured and DNS-discovered server, replacing any individual port specified on a server address.'));
		o.default = o.disabled;
		o.onchange = revalidate_servers([ 'server', 'extra_server', 'port_hop_range' ]);

		o = s.taboption('general', form.Value, 'port_hop_range', _('Port hop range'),
			_('UDP port range or comma-separated ports/ranges applied equally to all servers (for example, <code>20000-50000</code> or <code>443,20000-30000</code>). Replaces every server\'s port.'));
		o.placeholder = '20000-50000';
		o.rmempty = false;
		o.depends('port_hop_enabled', '1');
		o.validate = validate_port_hop_range;
		o.onchange = revalidate_servers([ 'server', 'extra_server' ]);

		o = s.taboption('general', form.Value, 'hop_interval', _('Port hop interval'),
			_('How often each link hops to a new UDP port: a single duration of at least <code>5s</code> (for example, <code>30s</code>) or a randomized range (for example, <code>10s-30s</code>). Leave empty for <code>30s</code>.'));
		o.placeholder = '10s-30s';
		o.depends('port_hop_enabled', '1');
		o.validate = validate_hop_interval;

		o = s.taboption('general', form.ListValue, 'transport', _('Transport'),
			_('Underlying wire transport for Hysteria 2 QUIC datagrams. <em>Dual (UDP + Fake-TCP)</em> dials every server over both native UDP and raw-socket Fake-TCP into one Multilink PPP bundle so line-wide UDP cuts and per-address TCP blocks do not interrupt the tunnel.'));
		o.value('udp', _('UDP only'));
		o.value('dual', _('Dual (UDP + Fake-TCP)'));
		o.value('faketcp', _('Fake-TCP only'));
		o.default = 'udp';
		o.cfgvalue = function(section_id) {
			var v = uci.get('network', section_id, 'transport');
			if (v == 'both' || v == 'BOTH' || v == 'DUAL')
				return 'dual';
			if (v == 'tcp' || v == 'fake-tcp' || v == 'FAKETCP')
				return 'faketcp';
			if (v == 'UDP' || !v)
				return 'udp';
			return v;
		};

		o = s.taboption('general', form.Value, 'faketcp_port', _('Fake-TCP port override'),
			_('Optional single TCP port for Fake-TCP links (for example, <code>443</code>). Leave empty to follow each server\'s port or the configured port-hopping range.'));
		o.placeholder = '443';
		o.datatype = 'port';
		o.depends('transport', 'dual');
		o.depends('transport', 'faketcp');

		o = s.taboption('general', form.Value, 'faketcp_sni', _('Fake-TCP TLS SNI'),
			_('Optional domain name presented in a synthetic TLS 1.3 handshake before Fake-TCP data begins (for example, <code>www.bing.com</code>). Leave empty for plain raw Fake-TCP.'));
		o.placeholder = 'www.bing.com';
		o.depends('transport', 'dual');
		o.depends('transport', 'faketcp');

		o = s.taboption('advanced', form.Value, 'faketcp_secret', _('Fake-TCP secret'),
			_('Optional base64 pre-shared key authenticating the Fake-TCP Fake-SNI handshake. <strong>Normally leave this empty</strong>: it is derived automatically from the camouflage secret or Hysteria 2 authentication credential, matching the server.'));
		o.password = true;
		o.depends('transport', 'dual');
		o.depends('transport', 'faketcp');
		o.validate = function(section_id, value) {
			if (value == null || value === '')
				return true;
			if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
				return _('Not base64. Leave this field empty to derive the key automatically.');
			return true;
		};

		/* Shared by every link, and that is not merely a simplification. The
		 * concentrator chooses an LNS by hashing this identity, which is what makes
		 * two independent concentrators pick the same one; two identities can hash
		 * apart, and links that land on different LNS cannot be bundled by either. */
		o = s.taboption('general', form.Value, 'auth', _('Hysteria authentication'),
			_('Password or token expected by the Hysteria 2 server. This is not your broadband account. With additional servers it must be the same on all of them: the server picks an LNS from this identity, and links that reach different LNS cannot be bundled.'));
		o.password = true;

		/* --- the PPP account, which a different machine checks --- */

		/* These are verified by the LNS at the far end of the tunnel, not by the
		 * Hysteria server, and they are a different secret from the one above.
		 * Without them the link comes up and is then dropped by the LNS. */
		s.taboption('general', form.Value, 'username', _('PAP/CHAP username'),
			_('Broadband account name, as issued by the network operator.'));

		o = s.taboption('general', form.Value, 'password', _('PAP/CHAP password'));
		o.password = true;

		/* --- TLS, only the two settings a bring-up usually needs --- */

		o = s.taboption('general', form.Value, 'sni', _('TLS SNI'),
			_('Server name to present during the TLS handshake. Defaults to the server host.'));

		o = s.taboption('general', form.Flag, 'insecure', _('Skip certificate verification'),
			_('Disables TLS verification entirely. Useful while bringing a link up; prefer a proper certificate afterwards.'));
		o.default = o.disabled;

		/* Pinning is what lets a self-signed certificate be trusted, and with
		 * camouflage below it is what removes the need for an ACME certificate on
		 * the concentrator at all. Prefer it over "Skip certificate verification":
		 * camouflage proves the CLIENT to the server, never the server to the
		 * client, so without a pin there is nothing authenticating the far end. */
		o = s.taboption('general', form.Value, 'pin_sha256', _('Certificate fingerprint'),
			_('SHA-256 fingerprint of the server certificate, as <code>xx:xx:...</code>. Lets a self-signed certificate be trusted without a public CA, which is what makes ACME unnecessary on the concentrator. Leave empty to use normal CA verification.'));

		o = s.taboption('general', form.Value, 'bandwidth_down', _('Download bandwidth per link'),
			_('Optional per-link download rate for Hysteria 2 Brutal pacing (for example, <code>10 mbps</code> or <code>25 mbps</code>); across a Multilink PPP bundle, aggregate capacity scales with the number of carrying links. Leave empty (or enter <code>0</code> or <code>bbr</code>) to use BBR congestion control.'));
		o.placeholder = 'bbr';
		o.validate = validate_bandwidth;

		o = s.taboption('general', form.Value, 'bandwidth_up', _('Upload bandwidth per link'),
			_('Optional per-link upload rate for Hysteria 2 Brutal pacing (for example, <code>5 mbps</code>). Leave empty (or enter <code>0</code> or <code>bbr</code>) to use BBR congestion control.'));
		o.placeholder = 'bbr';
		o.validate = validate_bandwidth;

		/* --- advanced: camouflage --- */

		/* Camouflage is a filter in front of QUIC, not a TLS setting. The client
		 * carries an HMAC of a shared secret inside the QUIC connection ID, and a
		 * packet that does not carry a valid one is relayed to a real server
		 * instead -- so a prober never reaches the TLS handshake and never sees a
		 * certificate to attribute. That, not the certificate itself, is why a
		 * self-signed one becomes viable.
		 *
		 * Every link of a bundle uses the same secret, like every other Hysteria
		 * setting here: the links differ only in which concentrator they cross. */
		o = s.taboption('advanced', form.Flag, 'camouflage_enabled', _('Enable camouflage'),
			_('Identify this client to the concentrator before the QUIC handshake begins, so that traffic which cannot do so is relayed to a decoy server and the concentrator never answers a probe. Both settings below are optional overrides: on their own defaults this needs nothing but the credential and server address already configured, and it works unchanged across a multilink bundle.'));
		o.default = o.disabled;

		o = s.taboption('advanced', form.Value, 'camouflage_secret', _('Camouflage secret'),
			_('Shared secret that identifies real clients before the QUIC handshake begins. Traffic without it is relayed to a decoy server, so the concentrator does not answer probes at all. <strong>Normally leave this empty</strong>: the secret is then computed from the Hysteria2 credential above, exactly as the server computes it, and there is one credential to keep in step instead of two. Do not paste the credential here — this field is a separate base64 key, and filling it in overrides the computation. Only do that if the server carries the same key under its own <code>camouflage.secrets</code>.'));
		o.password = true;
		o.depends({ camouflage_enabled: '1' });

		/* The credential belongs in "Hysteria authentication", and pasting it here
		 * instead is the natural misreading of "derived from the credential". It
		 * fails late and invisibly -- the server relays the link away exactly like
		 * a probe -- so catch the shape of the value at the point of entry. */
		o.validate = function (section_id, value) {
			if (value == null || value === '')
				return true;
			if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
				return _('Not base64. To use your Hysteria2 credential, leave this field empty — it is derived automatically. Do not paste the credential here.');
			return true;
		};

		/* A token is minted against one concentrator's address, and a bundle
		 * crosses several. The client resolves the address from the server its own
		 * link dials, which is the only setting that differs between links -- so
		 * this override is single-server only, and the proto handler refuses it
		 * alongside additional servers rather than let all but one link fail. */
		o = s.taboption('advanced', form.Value, 'camouflage_server_ip', _('Camouflage server IP'),
			_('The concentrator\'s own public address, as an IP rather than a name. <strong>Normally leave this empty</strong>: it is taken from the server address this link dials, which is what lets one configuration cover a bundle whose links each cross a different concentrator. Fill it in only for a single-server link whose address resolves to something the concentrator does not know itself as — split-horizon DNS, or a load balancer in front. It cannot be used together with additional servers or DNS service discovery.'));
		o.datatype = 'ipaddr';
		o.depends({ camouflage_enabled: '1' });
		o.validate = function(section_id, value) {
			if (value == null || String(value).trim() == '')
				return true;
			if (option_value(this.map, section_id, 'dns_discovery') == '1')
				return hy.REASONS.CAMOUFLAGE_SERVER_IP_MULTILINK;
			return true;
		};

		/* --- advanced: the PPP link itself --- */

		if (L.hasSystemFeature('ipv6')) {
			o = s.taboption('advanced', form.ListValue, 'ppp_ipv6', _('Obtain IPv6 address'),
				_('Enable IPv6 negotiation on the PPP link. Required if the operator provisions IPv6.'));
			o.ucioption = 'ipv6';
			o.value('auto', _('Automatic'));
			o.value('0', _('Disabled'));
			o.value('1', _('Manual'));
			o.default = 'auto';
		}

		/* luci-mod-network renders this control itself, but only for protocols on
		 * a hardcoded list in has_peerdns() -- ours is not on it, and neither is
		 * l2tp, so this is an upstream wart rather than something we did wrong.
		 * The option works regardless: netifd fills the interface blob from
		 * interface_attr_list before the protocol's own parameters, so peerdns
		 * reaches ppp.sh whatever the protocol is. Without a control here there is
		 * no way to stop the operator's DNS servers being used, and the "Use
		 * custom DNS servers" field is silently overridden. */
		o = s.taboption('advanced', form.Flag, 'peerdns', _('Use DNS servers advertised by peer'),
			_('If unchecked, the DNS servers advertised by the operator are ignored.'));
		o.default = o.enabled;

		o = s.taboption('advanced', form.Value, '_keepalive_failure', _('LCP echo failure threshold'),
			_('Presume the link dead after this many unanswered LCP echoes, use 0 to ignore failures. This is the only thing that notices a link which is up but no longer passing traffic.'));
		o.placeholder = '5';
		o.datatype    = 'uinteger';
		o.write       = write_keepalive;
		o.remove      = write_keepalive;
		o.cfgvalue = function(section_id) {
			var v = uci.get('network', section_id, 'keepalive');
			if (typeof(v) == 'string' && v != '') {
				var m = v.match(/^(\d+)[ ,]\d+$/);
				return m ? m[1] : v;
			}
		};

		o = s.taboption('advanced', form.Value, '_keepalive_interval', _('LCP echo interval'),
			_('Send LCP echo requests at this interval in seconds, only effective together with the failure threshold.'));
		o.placeholder = '1';
		o.datatype    = 'and(uinteger,min(1))';
		o.write       = write_keepalive;
		o.remove      = write_keepalive;
		o.cfgvalue = function(section_id) {
			var v = uci.get('network', section_id, 'keepalive');
			if (typeof(v) == 'string' && v != '') {
				var m = v.match(/^\d+[ ,](\d+)$/);
				return m ? m[1] : v;
			}
		};

		o = s.taboption('advanced', form.Value, 'mtu', _('Override MTU'),
			_('Leave empty for 1390, the largest packet a QUIC datagram can carry once the margin left by path discovery, the framing QUIC reserves on every packet, and the PPP header are accounted for. Raise it only if you know the path allows it. This is the ceiling for one link: with additional servers the interface itself reports 6 bytes less, which is what the multilink header costs.'));
		o.placeholder = '1390';
		o.datatype = 'range(576,1500)';

		o = s.taboption('advanced', form.ListValue, 'connectivity_gate', _('Wait for a working uplink on'), GATE_HELP);
		o.load = function(section_id) {
			var self = this;

			return hy.uplinks().then(function(reply) {
				gate_choices(self, section_id, reply);
				return form.ListValue.prototype.load.call(self, section_id);
			});
		};

		o = s.taboption('advanced', form.Flag, 'nohostroute', _('Do not pin server routes'),
			_('When this box is empty, which is the default, each link installs a host route to the server address it dialled, through the next hop the native WAN would have used, so that the router\'s own packets to the server are never handed to the tunnel carrying them. Tick this box only if something else on the router manages those routes — with no pin, the link drops as soon as the tunnel\'s own default route beats the WAN\'s, and what an operator sees is a link that flaps for no stated reason. A change applies the next time the interface connects: use Restart on the interface to apply it now. Status → Hysteria 2 Links shows the pin of each link.'));
		o.default = o.disabled;
		o.cfgvalue = pin_off_value;

		/* --- advanced: multilink, only meaningful once a second server exists --- */

		o = s.taboption('advanced', form.ListValue, 'multilink', _('Multilink PPP'),
			_('Whether the additional servers above are bundled into one connection. <em>Automatic</em> bundles whenever more than one server is configured. <em>Disabled</em> keeps them in the configuration without using them, which is how one concentrator is tested at a time.'));
		o.value('auto', _('Automatic'));
		o.value('1', _('Always'));
		o.value('0', _('Disabled'));
		o.default = 'auto';

		o = s.taboption('advanced', form.Value, 'max_links', _('Maximum links'),
			_('Maximum number of concurrent links in this bundle (1–16). Leave empty (or enter <code>auto</code>) to size automatically from the router\'s RAM so Dual transport does not exhaust memory on smaller routers.'));
		o.placeholder = 'auto';
		o.depends('multilink', 'auto');
		o.depends('multilink', '1');
		o.validate = validate_max_links;

		/* Both of these have defaults derived from the interface name and the PPP
		 * account, which is what an operator wants unless the LNS has an opinion.
		 * They are here because when the LNS does have one, there is no other way
		 * to satisfy it, and the failure it produces -- two single-link bundles
		 * instead of one bundle of two -- looks exactly like success. */
		o = s.taboption('advanced', form.Value, 'endpoint', _('Endpoint discriminator'),
			_('Identifies this router to the LNS, which uses it together with the PPP username to decide which links belong to one bundle. Every link sends the same value. Leave empty to derive one from the interface and account; set it as <code>local:</code> followed by hex digits if the operator requires a particular value.'));
		o.placeholder = 'local:0011223344556677';
		o.depends('multilink', 'auto');
		o.depends('multilink', '1');

		o = s.taboption('advanced', form.Value, 'bundle', _('Local bundle name'),
			_('Keeps this interface\'s links separate from any other multilink connection on the same router. It is never sent to the LNS. Leave empty to derive one from the interface name.'));
		o.placeholder = 'hysteria-wan';
		o.depends('multilink', 'auto');
		o.depends('multilink', '1');

		o = s.taboption('advanced', form.Value, 'config_file', _('Custom configuration file'),
			_('Use this YAML file verbatim instead of generating one, for anything this page does not cover. It must set <code>ppp.mode: nospawn</code>, otherwise the client spawns its own pppd and the interface will not come up. When set, every setting above except the PPP account is ignored, and it cannot be combined with additional servers or DNS service discovery: the file names one server, and the other links have nowhere to take their address from.'));
		o.datatype = 'file';
		o.validate = function(section_id, value) {
			var tr;
			if (value == null || String(value).trim() == '')
				return true;
			tr = option_value(this.map, section_id, 'transport');
			if (option_value(this.map, section_id, 'dns_discovery') == '1' ||
			    (tr != null && tr !== '' && tr !== 'udp' && tr !== 'UDP'))
				return hy.REASONS.MLPPP_CONFIG_FILE_CONFLICT;
			return true;
		};
	}
});
