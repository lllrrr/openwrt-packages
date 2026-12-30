'use strict';

// Configuration backup list for the Backup & Upgrade page. Creating a backup
// is a read-only snapshot of /etc/config/network; restoring one replaces the
// whole file, so it goes through the same server-side rollback timer as a
// normal change and the user has to confirm the dialog first.

'require baseclass';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';
'require switch-manager.js.flow as flow';
'require switch-manager.js.dialog as dialog';

function formatTime(timestamp) {
	if (!timestamp)
		return '';

	try {
		return new Date(timestamp * 1000).toLocaleString();
	}
	catch (e) {
		return '';
	}
}

function labelFor(entry) {
	return entry.automatic ? _('Rollback snapshot') : _('Manual backup');
}

function restoreDialog(entry, onDone) {
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button',
		'click': function() { handle.close(); }
	}, _('Cancel'));
	var restoreButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button'
	}, _('Restore'));
	var handle;

	function submit() {
		restoreButton.disabled = true;
		cancelButton.disabled = true;
		errorNode.style.display = 'none';

		api.restoreBackup(entry.name, 120).then(function(reply) {
			if (reply && reply.status === 'ok' && reply.data && reply.data.ok === true) {
				handle.close();
				onDone();
				return;
			}

			restoreButton.disabled = false;
			cancelButton.disabled = false;
			errorNode.textContent = flow.errorText(reply);
			errorNode.style.display = '';
		}).catch(function() {
			restoreButton.disabled = false;
			cancelButton.disabled = false;
			errorNode.textContent = _('Unable to reach the backend.');
			errorNode.style.display = '';
		});
	}

	restoreButton.addEventListener('click', submit);

	handle = dialog.open({
		title: _('Restore configuration backup?'),
		body: [
			E('p', { 'class': 'sm-muted' }, labelFor(entry) + ' · ' +
				(entry.name || '') + ' · ' + formatTime(entry.timestamp)),
			E('p', { 'class': 'sm-dialog-warning' },
				_('This backup replaces the whole network configuration, including WAN, LAN and other interfaces. If connectivity is lost, the change rolls back automatically unless it is confirmed.')),
			errorNode
		],
		actions: [ cancelButton, restoreButton ]
	});
}

function deleteDialog(entry, onDeleted) {
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button',
		'click': function() { handle.close(); }
	}, _('Cancel'));
	var deleteButton = E('button', {
		'class': 'btn cbi-button cbi-button-negative',
		'type': 'button'
	}, _('Delete', 'switch-manager'));
	var handle;

	function submit() {
		deleteButton.disabled = true;
		cancelButton.disabled = true;
		errorNode.style.display = 'none';

		api.deleteBackup(entry.name).then(function(reply) {
			if (reply && reply.status === 'ok' && reply.data && reply.data.ok === true) {
				handle.close();
				onDeleted(entry);
				return;
			}

			deleteButton.disabled = false;
			cancelButton.disabled = false;
			errorNode.textContent = flow.errorText(reply);
			errorNode.style.display = '';
		}).catch(function() {
			deleteButton.disabled = false;
			cancelButton.disabled = false;
			errorNode.textContent = _('Unable to reach the backend.');
			errorNode.style.display = '';
		});
	}

	deleteButton.addEventListener('click', submit);

	handle = dialog.open({
		title: _('Delete this backup?', 'switch-manager'),
		body: [
			E('p', { 'class': 'sm-muted' }, labelFor(entry) + ' · ' +
				(entry.name || '') + ' · ' + formatTime(entry.timestamp)),
			E('p', { 'class': 'sm-dialog-warning' },
				_('Deleting this backup permanently removes the saved configuration. This cannot be undone.', 'switch-manager')),
			errorNode
		],
		actions: [ cancelButton, deleteButton ]
	});
}

function row(entry, onRestore, onDeleted) {
	var restoreButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button',
		'click': function() {
			restoreDialog(entry, onRestore);
		}
	}, _('Restore'));
	var deleteButton = E('button', {
		'class': 'btn cbi-button cbi-button-negative',
		'type': 'button',
		'click': function() {
			deleteDialog(entry, onDeleted);
		}
	}, _('Delete', 'switch-manager'));

	return E('div', { 'class': 'sm-backup-row' }, [
		E('div', { 'class': 'sm-backup-meta' }, [
			E('strong', {}, labelFor(entry)),
			E('span', { 'class': 'sm-backup-name' }, entry.name || '')
		]),
		E('div', { 'class': 'sm-backup-time sm-muted' }, [
			formatTime(entry.timestamp),
			entry.size != null ? ' · ' + helpers.formatBytes(entry.size) : ''
		]),
		E('div', { 'class': 'sm-backup-actions' }, [ restoreButton, deleteButton ])
	]);
}

function build(data, reload) {
	var entries = data && data.backups ? data.backups : [];
	var statusNode = E('div', { 'class': 'sm-backup-status', 'role': 'status' }, '');
	var listNode = E('div', { 'class': 'sm-backup-list' }, []);
	var createButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button'
	}, _('Create backup'));

	function renderList(list) {
		listNode.textContent = '';

		if (!list.length) {
			listNode.appendChild(E('div', { 'class': 'sm-muted' }, _('No backup yet.')));
			return;
		}

		list.forEach(function(entry) {
			listNode.appendChild(row(entry, reload, function(deleted) {
				var remaining = list.filter(function(item) {
					return item.name !== deleted.name;
				});

				renderList(remaining);
				statusNode.textContent = _('Backup deleted.', 'switch-manager');
			}));
		});
	}

	createButton.addEventListener('click', function() {
		createButton.disabled = true;
		statusNode.textContent = '';

		api.backupConfig().then(function(reply) {
			if (!reply || reply.status !== 'ok' || !reply.data || reply.data.ok !== true) {
				createButton.disabled = false;
				statusNode.textContent = flow.errorText(reply);
				return;
			}

			return api.backups().then(function(list) {
				createButton.disabled = false;
				statusNode.textContent = _('Backup created.');

				if (list && list.status === 'ok' && list.data)
					renderList(list.data.backups || []);
			});
		}).catch(function() {
			createButton.disabled = false;
			statusNode.textContent = _('Unable to reach the backend.');
		});
	});

	renderList(entries);

	return [
		E('h3', { 'class': 'sm-section-title' }, _('Configuration backups')),
		E('div', { 'class': 'sm-card sm-backup-card' }, [
			E('div', { 'class': 'sm-backup-head' }, [
				E('div', {}, [
					E('strong', {}, _('Network configuration snapshots')),
					E('div', { 'class': 'sm-muted' },
						_('Restoring a snapshot replaces the whole network configuration and is protected by the rollback timer.'))
				]),
				createButton
			]),
			statusNode,
			listNode
		])
	];
}

return baseclass.extend({
	build: build
});
