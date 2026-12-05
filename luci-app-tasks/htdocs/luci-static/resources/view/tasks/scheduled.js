'use strict';
'require view';
'require form';
'require fs';
'require uci';
'require ui';

var INITD   = '/etc/init.d/luci-app-tasks';
var HANDLER = '/usr/bin/tasks-handler';
var CRON    = '/etc/crontabs/root';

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

var WEEKDAYS = [
	_('Sunday'), _('Monday'), _('Tuesday'), _('Wednesday'),
	_('Thursday'), _('Friday'), _('Saturday')
];

var ACTION_LABELS = {
	reboot:   _('Reboot'),
	network:  _('Restart network'),
	firewall: _('Restart firewall'),
	cleantmp: _('Clean temporary files'),
	clearmem: _('Free memory'),
	wifion:   _('Turn WiFi on'),
	wifioff:  _('Turn WiFi off')
};

var ACTION_BUTTONS = {
	reboot:   _('Reboot now'),
	network:  _('Restart network now'),
	firewall: _('Restart firewall now'),
	cleantmp: _('Clean temporary files now'),
	clearmem: _('Free memory now')
};

var TASK_NAMES = [
	'reboot', 'network', 'firewall', 'cleantmp', 'clearmem', 'wifion', 'wifioff'
];

var ACTION_ICONS = {
	reboot:   'power',
	network:  'refresh',
	firewall: 'shield',
	cleantmp: 'wind',
	clearmem: 'cpu'
};

var ACTION_ORDER = [ 'reboot', 'network', 'firewall', 'cleantmp', 'clearmem' ];

/* Set in render(), read by the task switcher and by handleReset(). */
var selectedTask = TASK_NAMES[0];
var mapRoot = null;
var switcherEl = null;
var switcherHintEl = null;

/* The description and the switcher live inside the map so that they sit
 * directly below the feature switch card. Saving or resetting re-renders the
 * map contents and drops the inserted nodes, so this runs again after both. */
function placeSwitcher()
{
	var node = mapRoot ? mapRoot.querySelector('#cbi-tasks-global') : null;
	var card = node ? node.closest('.cbi-section') : null;
	var input, title;

	if (!card)
		return;

	/* Reduce the feature switch to one compact row. Saving and resetting
	 * redraw the map contents, so this also runs again afterwards. */
	card.classList.add('tasks-switch-card');

	input = card.querySelector('input[type="checkbox"]');
	title = card.querySelector('.cbi-value-title');

	if (input && title && !input.hasAttribute('aria-label'))
		input.setAttribute('aria-label', title.textContent.trim());

	if (card.parentNode) {
		card.parentNode.insertBefore(switcherHintEl, card.nextSibling);
		card.parentNode.insertBefore(switcherEl, switcherHintEl.nextSibling);
	}
}

/* All task cards stay in the form so that saving keeps every task's
 * settings; the switcher only decides which card is visible. */
function showSelectedTask()
{
	var node;

	for (var i = 0; i < TASK_NAMES.length; i++) {
		node = mapRoot
			? mapRoot.querySelector('#cbi-tasks-' + TASK_NAMES[i])
			: null;

		if (!node)
			continue;

		/* The id sits on the inner option container; hide the whole card,
		 * including its title and description. */
		node = node.closest('.cbi-section') || node;
		node.style.display = (TASK_NAMES[i] === selectedTask) ? '' : 'none';
	}

	if (switcherEl) {
		var items = switcherEl.querySelectorAll('.tasks-switcher-item');

		for (var j = 0; j < items.length; j++) {
			items[j].setAttribute('aria-pressed',
				(items[j].getAttribute('data-task') === selectedTask) ? 'true' : 'false');
		}
	}
}

/* Number choices 0..23 / 0..59 / 1..31, rendered as zero padded labels. */
function numberChoices(o, from, to, width)
{
	for (var i = from; i <= to; i++) {
		var s = String(i);

		while (s.length < width)
			s = '0' + s;

		o.value(String(i), s);
	}
}

/* Attach the shared "when to run" controls to a task section. */
function addScheduleOptions(s, defaultMode, defaultHour)
{
	var o;

	o = s.option(form.Flag, 'enabled', _('Enable'));
	o.rmempty = false;
	o.default = '0';

	o = s.option(form.ListValue, 'mode', _('Run'));
	o.value('daily', _('Every day'));
	o.value('weekly', _('Every week'));
	o.value('monthly', _('Every month'));
	o.value('hourly', _('Every hour'));
	o.value('interval_minutes', _('Every few minutes'));
	o.value('interval_hours', _('Every few hours'));
	o.default = defaultMode;
	o.rmempty = false;

	o = s.option(form.ListValue, 'hour', _('Hour'));
	numberChoices(o, 0, 23, 2);
	o.default = defaultHour || '3';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'daily');
	o.depends('mode', 'weekly');
	o.depends('mode', 'monthly');

	o = s.option(form.ListValue, 'minute', _('Minute'));
	numberChoices(o, 0, 59, 2);
	o.default = '0';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'daily');
	o.depends('mode', 'weekly');
	o.depends('mode', 'monthly');
	o.depends('mode', 'hourly');
	o.depends('mode', 'interval_hours');

	o = s.option(form.ListValue, 'weekday', _('Day of the week'));
	o.value('1-5', _('Monday to Friday'));
	o.value('0,6', _('Saturday and Sunday'));
	for (var d = 0; d <= 6; d++)
		o.value(String(d), WEEKDAYS[d]);
	o.default = '1';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'weekly');

	o = s.option(form.ListValue, 'monthday', _('Day of the month'));
	for (var m = 1; m <= 31; m++)
		o.value(String(m), String(m));
	o.default = '1';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'monthly');

	o = s.option(form.ListValue, 'interval_minutes', _('Number of minutes'));
	numberChoices(o, 5, 55, 2);
	o.default = '15';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'interval_minutes');

	o = s.option(form.ListValue, 'interval_hours', _('Number of hours'));
	numberChoices(o, 1, 23, 2);
	o.default = '6';
	o.rmempty = false;
	o.retain = true;
	o.depends('mode', 'interval_hours');
}

function countEnabledTasks()
{
	var n = 0;

	for (var i = 0; i < TASK_NAMES.length; i++)
		if (uci.get('tasks', TASK_NAMES[i], 'enabled') === '1')
			n++;

	return n;
}

return view.extend({
	load: function() {
		return uci.load('tasks');
	},

	render: function() {
		addStylesheet();

		var m = new form.Map('tasks', '');

		this.map = m;

		var s, o;

		/* --- Feature switch --------------------------------------------- */
		s = m.section(form.NamedSection, 'global', 'global', _('Timed Tasks'),
			_('When disabled, no scheduled task runs, but every task keeps its settings.'));

		o = s.option(form.Flag, 'enabled', _('Enable scheduled tasks'));
		o.rmempty = false;
		o.default = '1';

		/* --- Scheduled reboot ------------------------------------------- */
		s = m.section(form.NamedSection, 'reboot', 'task', _('Scheduled reboot'),
			_('Restart the device automatically. All connections are dropped for a short time.'));
		addScheduleOptions(s, 'daily');

		/* --- Network restart -------------------------------------------- */
		s = m.section(form.NamedSection, 'network', 'task', _('Scheduled network restart'),
			_('Restart the network service (for example to renew a DHCP lease or recover a stalled connection).'));
		addScheduleOptions(s, 'daily');

		/* --- Firewall restart ------------------------------------------- */
		s = m.section(form.NamedSection, 'firewall', 'task', _('Scheduled firewall restart'),
			_('Reload the firewall rules. Existing connections are usually kept.'));
		addScheduleOptions(s, 'daily');

		/* --- Temporary file cleanup ------------------------------------- */
		s = m.section(form.NamedSection, 'cleantmp', 'task', _('Scheduled temporary file cleanup'),
			_('/tmp lives in memory. Removing old files there frees RAM without touching any settings.'));
		addScheduleOptions(s, 'hourly');

		o = s.option(form.ListValue, 'clean_mode', _('What to remove'));
		o.value('cache', _('Only known caches (safe)'));
		o.value('age', _('Caches and files older than the age below'));
		o.default = 'cache';
		o.rmempty = false;

		o = s.option(form.Value, 'clean_age', _('Remove files older than (minutes)'));
		o.value('30', _('30 minutes'));
		o.value('60', _('1 hour'));
		o.value('360', _('6 hours'));
		o.value('1440', _('1 day'));
		o.value('4320', _('3 days'));
		o.value('10080', _('7 days'));
		o.datatype = 'range(1,525600)';
		o.default = '1440';
		o.rmempty = false;
		o.depends('clean_mode', 'age');

		/* --- Memory cleanup --------------------------------------------- */
		s = m.section(form.NamedSection, 'clearmem', 'task', _('Scheduled memory cleanup'),
			_('Releases cached file data from RAM. Safe to run at any time, but running it very often can slow the device down.'));
		addScheduleOptions(s, 'interval_hours');

		/* --- WiFi ------------------------------------------------------- */
		s = m.section(form.NamedSection, 'wifion', 'task', _('Scheduled WiFi on'),
			_('Turn all wireless radios on at the scheduled time. The setting is kept across reboots.'));
		addScheduleOptions(s, 'daily', '7');

		s = m.section(form.NamedSection, 'wifioff', 'task', _('Scheduled WiFi off'),
			_('Turn all wireless radios off at the scheduled time. Wired devices and the router itself keep working. The setting is kept across reboots.'));
		addScheduleOptions(s, 'daily', '23');

		/* --- Task switcher ----------------------------------------------- */
		/* Open on the first enabled task, otherwise on the first one. */
		for (var i = 0; i < TASK_NAMES.length; i++) {
			if (uci.get('tasks', TASK_NAMES[i], 'enabled') === '1') {
				selectedTask = TASK_NAMES[i];
				break;
			}
		}

		switcherEl = E('div', {
			'class': 'tasks-switcher',
			'role': 'group',
			'aria-label': _('Task')
		}, TASK_NAMES.map(function(name) {
			return E('button', {
				'class': 'tasks-switcher-item',
				'type': 'button',
				'data-task': name,
				'aria-pressed': (name === selectedTask) ? 'true' : 'false',
				'click': function() {
					selectedTask = name;
					showSelectedTask();
				}
			}, ACTION_LABELS[name]);
		}));

		switcherHintEl = E('div', { 'class': 'cbi-map-descr' },
			_('Choose what should happen and when. The application writes the needed cron entries for you, no command line or cron syntax required.'));

		/* --- Status strip and one-click actions ------------------------- */
		var cronList = E('pre', { 'class': 'tasks-cron-list' },
			_('Cron entries written by this application will appear here after saving.'));

		var cronValue = E('span', {}, '0');
		var enabledValue = E('span', {}, String(countEnabledTasks()));
		var globalWarn = E('div', { 'class': 'alert-message warning tasks-warning' },
			_('Timed tasks are disabled, so no generated task will run.'));

		function refreshCron() {
			enabledValue.textContent = String(countEnabledTasks());
			globalWarn.hidden = uci.get('tasks', 'global', 'enabled') === '1';

			return L.resolveDefault(fs.read(CRON), '').then(function(text) {
				var lines = (text || '').split('\n').filter(function(line) {
					return line.indexOf('# luci-app-tasks:') > -1;
				});

				cronValue.textContent = String(lines.length);
				cronList.textContent = lines.length
					? lines.join('\n')
					: _('No scheduled jobs yet. Enable a task below and click “Save & Apply”.');
				return lines.length;
			});
		}

		function execAction(action) {
			var label = ACTION_LABELS[action] || action;

			ui.showModal(null, [
				E('p', { 'class': 'spinning' }, _('Running “%s”…').format(label))
			]);

			return L.resolveDefault(fs.exec(HANDLER, [ 'exec', action ]), null).then(function(res) {
				ui.hideModal();

				if (res && res.code === 0)
					ui.addNotification(null, E('p', {},
						_('Action completed: %s').format(label)), 'success');
				else
					ui.addNotification(null, E('p', {},
						_('Action failed: %s (%s)').format(label,
							(res && (res.stderr || res.stdout)) || _('unknown error'))), 'danger');

				return refreshCron();
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', {},
					_('Action failed: %s (%s)').format(label, err.message || _('unknown error'))), 'danger');
			});
		}

		function confirmAction(action) {
			var label = ACTION_LABELS[action] || action;

			ui.showModal(_('Confirm'), [
				E('p', {}, _('Do you really want to run “%s” now?').format(label)),
				(action === 'reboot')
					? E('p', { 'class': 'alert-message warning' },
						_('The device reboots immediately and this page will become unreachable.'))
					: '',
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
					' ',
					E('button', {
						'class': 'cbi-button cbi-button-apply',
						'click': function() {
							ui.hideModal();
							execAction(action);
						}
					}, _('Run now'))
				])
			]);
		}

		function actionButton(action) {
			return E('button', {
				'class': 'tasks-action tasks-action--' + action,
				'type': 'button',
				'click': function() { confirmAction(action); }
			}, [
				E('span', {
					'class': 'tasks-icon tasks-action-icon tasks-icon--' + ACTION_ICONS[action]
				}),
				E('span', { 'class': 'tasks-action-label' }, ACTION_BUTTONS[action])
			]);
		}

		var actions = E('div', { 'class': 'cbi-section tasks-actions-card' }, [
			E('h3', {}, _('Run a task once, right now')),
			E('div', { 'class': 'tasks-actions' }, ACTION_ORDER.map(actionButton))
		]);

		this.refreshCron = refreshCron;

		var status = E('div', { 'class': 'cbi-section tasks-panel' }, [
			E('div', { 'class': 'tasks-panel-head' }, [
				E('h3', {}, _('Status')),
				E('button', {
					'class': 'tasks-icon-button',
					'type': 'button',
					'title': _('Refresh'),
					'aria-label': _('Refresh'),
					'click': function() { refreshCron(); }
				}, E('span', { 'class': 'tasks-icon tasks-icon--refresh' }))
			]),
			E('div', { 'class': 'tasks-panel-grid' }, [
				E('div', { 'class': 'tasks-panel-cell' }, [
					E('span', { 'class': 'tasks-panel-label' }, _('Enabled tasks')),
					E('span', { 'class': 'tasks-panel-value' }, [
						enabledValue,
						E('span', { 'class': 'tasks-panel-unit' }, ' / ' + TASK_NAMES.length)
					])
				]),
				E('div', { 'class': 'tasks-panel-cell' }, [
					E('span', { 'class': 'tasks-panel-label' }, _('Generated cron entries')),
					E('span', { 'class': 'tasks-panel-value' }, cronValue)
				])
			]),
			globalWarn,
			E('details', { 'class': 'tasks-details' }, [
				E('summary', {}, _('Show generated cron entries')),
				cronList
			])
		]);

		return m.render().then(function(formNode) {
			mapRoot = formNode;
			placeSwitcher();
			showSelectedTask();
			L.Poll.add(refreshCron, 10);
			refreshCron();

			return E('div', {}, [ status, actions, formNode ]);
		});
	},

	/* Map.save() redraws the form contents, which replaces the task cards
	 * with fresh nodes and drops the inline display styles applied by the
	 * switcher. Without this, all task cards spread out until the page is
	 * rendered again. */
	handleSave: function(ev) {
		var self = this;

		return this.map.save().then(function() {
			placeSwitcher();
			showSelectedTask();

			/* The switch warning lives outside the form, so refresh it from
			 * the just saved value instead of waiting for the next poll. */
			if (self.refreshCron)
				self.refreshCron();
		});
	},

	/* Save through the standard footer, then ask the init script to
	 * translate the committed UCI options into cron entries and a boot
	 * script. The `uci-applied` event fires once the commit is done. */
	handleSaveApply: function(ev, mode) {
		function applyNow() {
			document.removeEventListener('uci-applied', applyNow);

			function failed() {
				ui.addNotification(null, E('p', {},
					_('Configuration was saved, but the schedule could not be rebuilt. Reboot the device to retry.')), 'danger');
			}

			return fs.exec(INITD, [ 'reload' ]).then(function(res) {
				if (res && res.code === 0)
					ui.addNotification(null, E('p', {},
						_('Schedule applied. The generated cron entries are up to date.')), 'success');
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
	},

	/* The switcher sits outside the form, so apply the selection again after
	 * the reset has redrawn the task cards. */
	handleReset: function(ev) {
		var self = this;

		return this.map.reset().then(function() {
			placeSwitcher();
			showSelectedTask();

			if (self.refreshCron)
				self.refreshCron();
		});
	}
});
