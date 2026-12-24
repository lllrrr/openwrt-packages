'use strict';
'require uci';
'require rpc';
'require baseclass';

var ONBOARDING_CONFIG = 'upnp_nat_relay';
var ONBOARDING_SECTION = 'onboarding';
var ONBOARDING_OPTION = 'seen';
var ONBOARDING_SETUP_OPTION = 'setup';
var ONBOARDING_REPLAY_OPTION = 'replay';
var BASIC_GUIDE_ID = 'basic';
var SETTINGS_GUIDE_ID = 'page:settings';
var PAGE_GUIDE_IDS = [ SETTINGS_GUIDE_ID ];

var callApplyUci = rpc.declare({ object: 'uci', method: 'apply', params: [ 'timeout', 'rollback' ], reject: true });
var callConfirmUci = rpc.declare({ object: 'uci', method: 'confirm', reject: true });

function parseSeen(value) {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		if (value._loadError)
			return [];
		value = value.seen;
	}
	if (Array.isArray(value))
		return value.map(function(id) { return String(id).trim(); }).filter(Boolean);
	return String(value || '').split(/[\s,]+/).filter(Boolean);
}

function isSeen(seen, id) {
	return parseSeen(seen).indexOf(id) >= 0;
}

function isSetupDone(value) {
	return value === true || value === 1 || value === '1' || value === 'true';
}

function ensureSection() {
	var section = uci.get(ONBOARDING_CONFIG, ONBOARDING_SECTION);
	if (section)
		return ONBOARDING_SECTION;
	var sid = uci.add(ONBOARDING_CONFIG, 'guide', ONBOARDING_SECTION);
	return sid || ONBOARDING_SECTION;
}

function readState() {
	return uci.load(ONBOARDING_CONFIG).then(function() {
		var seen = uci.get(ONBOARDING_CONFIG, ONBOARDING_SECTION, ONBOARDING_OPTION);
		var setupDone = uci.get(ONBOARDING_CONFIG, ONBOARDING_SECTION, ONBOARDING_SETUP_OPTION);
		var replay = uci.get(ONBOARDING_CONFIG, ONBOARDING_SECTION, ONBOARDING_REPLAY_OPTION);
		return {
			seen: parseSeen(seen || ''),
			setupDone: isSetupDone(setupDone),
			replay: String(replay || '').trim() === '1'
		};
	}).catch(function(error) {
		console.error('upnp-nat-relay: onboarding state load failed', error);
		return { seen: [], setupDone: false, replay: false };
	});
}

function isUciNoData(error) {
	var message = error && error.message ? error.message : String(error);
	return error === 5 || /\bubus code 5\b/.test(message) || /No data|未收到数据/.test(message);
}

function applyAndConfirm() {
	/* uci.apply() resolves before its delayed confirm timer; confirm here so a
	 * page reload cannot leave the router to roll the saved guide state back. */
	return callApplyUci(30, true).then(function(code) {
		if (code === 5) return false;
		if (code !== 0) throw new Error(_('Unable to verify the applied configuration. Reload and try again.'));
		return callConfirmUci().then(function(confirmCode) {
			if (confirmCode !== 0) throw new Error(_('Unable to verify the applied configuration. Reload and try again.'));
			return true;
		});
	}, function(error) {
		if (isUciNoData(error)) return false;
		throw error;
	});
}

var pendingSave = null;

function persistState(seen, replay) {
	if (pendingSave)
		return pendingSave;
	var values = parseSeen(seen);
	var replayActive = !!replay;
	var operation = uci.load(ONBOARDING_CONFIG).then(function() {
		var sid = ensureSection();
		if (values.length)
			uci.set(ONBOARDING_CONFIG, sid, ONBOARDING_OPTION, values.join(','));
		else
			uci.unset(ONBOARDING_CONFIG, sid, ONBOARDING_OPTION);
		if (replayActive)
			uci.set(ONBOARDING_CONFIG, sid, ONBOARDING_REPLAY_OPTION, '1');
		else
			uci.unset(ONBOARDING_CONFIG, sid, ONBOARDING_REPLAY_OPTION);
		return uci.save().then(applyAndConfirm);
	});
	pendingSave = operation.then(function(result) {
		pendingSave = null;
		return result;
	}, function(error) {
		pendingSave = null;
		throw error;
	});
	return pendingSave;
}

function markSeen(id, currentlySeen, options) {
	var ids = parseSeen(currentlySeen);
	if (ids.indexOf(id) < 0)
		ids.push(id);
	var opts = options || {};
	if (opts.preserveReplay)
		return persistState(ids, !!opts.replay);
	return persistState(ids, false);
}

function resetSeen(id, currentlySeen) {
	var ids = parseSeen(currentlySeen).filter(function(item) {
		if (item == id)
			return false;
		if (id == BASIC_GUIDE_ID && PAGE_GUIDE_IDS.indexOf(item) >= 0)
			return false;
		return true;
	});
	return persistState(ids, true);
}

function hasDismissedGuide(seen) {
	var ids = parseSeen(seen);
	if (ids.indexOf(BASIC_GUIDE_ID) >= 0)
		return true;
	return PAGE_GUIDE_IDS.some(function(id) { return ids.indexOf(id) >= 0; });
}

function setSetupDone() {
	try {
		var sid = ensureSection();
		uci.set(ONBOARDING_CONFIG, sid, ONBOARDING_SETUP_OPTION, '1');
	} catch (error) {
		console.error('upnp-nat-relay: unable to record setup completion', error);
	}
}

return baseclass.extend({
	BASIC_GUIDE_ID: BASIC_GUIDE_ID,
	SETTINGS_GUIDE_ID: SETTINGS_GUIDE_ID,
	parseSeen: parseSeen,
	isSeen: isSeen,
	readState: readState,
	markSeen: markSeen,
	resetSeen: resetSeen,
	hasDismissedGuide: hasDismissedGuide,
	setSetupDone: setSetupDone
});