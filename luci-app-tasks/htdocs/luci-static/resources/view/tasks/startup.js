'use strict';
'require view';
'require form';
'require fs';
'require uci';
'require ui';

var INITD = '/etc/init.d/luci-app-tasks';

/* Load the shared stylesheet once. It only uses theme CSS variables, so it
 * follows the light / dark variant of Bootstrap and Argon by itself. */
function addStylesheet()
{
	if (document.querySelector('link[data-tasks-style]'))
		return;

	document.head.appendChild(E('link', {
		'rel': 'stylesheet',
		'type': 'text/css',
		'href': L.resource('view/tasks.css'),
		'data-tasks-style': '1'
	}));
}

/* Used only if the service directory cannot be listed. */
var FALLBACK_SERVICES = [
	'network', 'firewall', 'dnsmasq', 'odhcpd', 'dropbear', 'uhttpd'
];

/* Turn fs.list() results into a sorted, human usable list of service names. */
function serviceNames(entries)
{
	var names = [];

	for (var i = 0; i < entries.length; i++) {
		var name = (typeof(entries[i]) === 'string') ? entries[i] : entries[i].name;

		if (!name || name.charAt(0) === '.' || name === 'rc.common' ||
				/[~]$/.test(name) || /\.(bak|dpkg-[a-z]+|orig|rej|rpmnew|rpmorig|rpmsave|swp)$/.test(name))
			continue;

		names.push(name);
	}

	return names.sort();
}

return view.extend({
	load: function() {
		return uci.load('tasks');
	},

	render: function() {
		addStylesheet();

		var m = new form.Map('tasks', '');

		this.map = m;

		/* Shown while the feature switch is off, so a disabled switch is
		 * never mistaken for a misconfiguration. */
		var switchWarn = E('div', { 'class': 'alert-message warning tasks-warning' },
			_('Startup entries are disabled, so no entry will run at boot.'));

		function updateSwitchWarn() {
			switchWarn.hidden = uci.get('tasks', 'startup_switch', 'enabled') === '1';
		}

		this.updateSwitchWarn = updateSwitchWarn;

		updateSwitchWarn();

		/* The description belongs directly below the feature switch instead
		 * of above every card. Saving and resetting redraw the map contents,
		 * so markSwitchCard() puts it back there afterwards. */
		var switchHint = E('div', { 'class': 'cbi-map-descr' },
			_('Choose what should start automatically after every boot. Select an existing service or type a command; no script or cron syntax is needed.'));

		/* Reduce the feature switch card to one compact row. Saving and
		 * resetting redraw the map contents, so this runs again afterwards. */
		function markSwitchCard(root) {
			var node = root ? root.querySelector('#cbi-tasks-startup_switch') : null;
			var card = node ? node.closest('.cbi-section') : null;
			var input, title;

			if (!card)
				return;

			card.classList.add('tasks-switch-card');

			input = card.querySelector('input[type="checkbox"]');
			title = card.querySelector('.cbi-value-title');

			if (input && title && !input.hasAttribute('aria-label'))
				input.setAttribute('aria-label', title.textContent.trim());

			if (card.parentNode)
				card.parentNode.insertBefore(switchHint, card.nextSibling);
		}

		this.markSwitchCard = markSwitchCard;

		var s, o;

		/* --- Feature switch --------------------------------------------- */
		/* A section type of its own, not 'startup', so the typed section
		 * below does not list this card as a startup entry. */
		s = m.section(form.NamedSection, 'startup_switch', 'startup_switch', _('Startup Services'),
			_('When disabled, no startup entry runs at boot, but the entries are kept.'));

		o = s.option(form.Flag, 'enabled', _('Enable startup entries'));
		o.rmempty = false;
		o.default = '1';

		/* --- Startup entries -------------------------------------------- */
		s = m.section(form.TypedSection, 'startup', _('Startup entries'));
		s.anonymous = true;
		s.addremove = true;
		s.sectiontitle = function(section_id) {
			return uci.get('tasks', section_id, 'title') || _('Custom startup entry');
		};

		/* The stock Add handler appends an anonymous section to the form model
		 * and then saves the whole form. If that save fails validation — for
		 * example because the entry already on screen still misses its
		 * command — the appended section stays in the model without ever
		 * being rendered. Every further click stacks up another invisible
		 * section, and all of them are rendered together once a later save
		 * succeeds. Remove the appended section again on failure, so that
		 * Add is a no-op while the form is incomplete. */
		s.handleAdd = function(ev, name) {
			var config = this.uciconfig || this.map.config;
			var map = this.map;
			var section_id = map.data.add(config, this.sectiontype, name);

			return map.save(null, true).catch(function(err) {
				map.data.remove(config, section_id);
				throw err;
			});
		};

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;
		o.default = '1';

		o = s.option(form.Value, 'title', _('Description'));
		o.optional = true;

		o = s.option(form.ListValue, 'kind', _('What to start'));
		o.value('service', _('A system service'));
		o.value('command', _('A custom command'));
		o.default = 'command';
		o.rmempty = false;

		var serviceOpt = s.option(form.ListValue, 'service', _('Service'));
		serviceOpt.value('', _('-- Please choose a service --'));
		serviceOpt.rmempty = false;
		serviceOpt.depends('kind', 'service');

		o = s.option(form.TextValue, 'command', _('Command'));
		o.rows = 3;
		o.placeholder = 'sleep 30; /etc/init.d/myservice start';
		o.rmempty = false;
		o.depends('kind', 'command');

		o = s.option(form.Value, 'delay', _('Wait before starting (seconds)'));
		o.datatype = 'range(0,600)';
		o.default = '10';
		o.rmempty = false;

		return L.resolveDefault(fs.list('/etc/init.d'), []).then(function(entries) {
			var names = serviceNames(entries);
			var known = {};

			if (!names.length)
				names = FALLBACK_SERVICES.slice();

			for (var i = 0; i < names.length; i++) {
				known[names[i]] = true;
				serviceOpt.value(names[i], names[i]);
			}

			/* Keep an already configured service selectable even if its
			 * init script has been removed in the meantime. */
			var sections = uci.sections('tasks', 'startup');

			for (i = 0; i < sections.length; i++) {
				var v = sections[i].service;

				if (v && !known[v]) {
					known[v] = true;
					serviceOpt.value(v, v);
				}
			}

			return m.render();
		}).then(function(formNode) {
			markSwitchCard(formNode);

			return E('div', {}, [
				E('div', { 'class': 'tasks-note' }, [
					E('span', { 'class': 'tasks-icon tasks-icon--info' }),
					E('p', {}, _('Entries run as root a few seconds after boot. A service entry calls “/etc/init.d/<service> start”; it does not change whether that service starts on boot on its own.'))
				]),
				switchWarn,
				formNode
			]);
		});
	},

	/* The warning sits outside the form, so refresh it from the just saved
	 * value; Map.save() re-renders the form contents but not this node. */
	handleSave: function(ev) {
		var self = this;

		return this.map.save().then(function() {
			self.markSwitchCard(self.map.root);
			self.updateSwitchWarn();
		});
	},

	handleReset: function(ev) {
		var self = this;

		return this.map.reset().then(function() {
			self.markSwitchCard(self.map.root);
			self.updateSwitchWarn();
		});
	},

	handleSaveApply: function(ev, mode) {
		function applyNow() {
			document.removeEventListener('uci-applied', applyNow);

			function failed() {
				ui.addNotification(null, E('p', {},
					_('Configuration was saved, but the startup script could not be rebuilt. Reboot the device to retry.')), 'danger');
			}

			return fs.exec(INITD, [ 'reload' ]).then(function(res) {
				if (res && res.code === 0)
					ui.addNotification(null, E('p', {},
						_('Startup entries applied. They will run on the next boot.')), 'success');
				else
					failed();
			}).catch(failed);
		}

		document.addEventListener('uci-applied', applyNow);

		return this.handleSave(ev).then(function() {
			ui.changes.apply(mode == '0');
		}, function(err) {
			/* Validation failed, no commit will happen: drop the listener so
			 * it cannot fire for an unrelated apply later on. */
			document.removeEventListener('uci-applied', applyNow);
			throw err;
		});
	}
});
