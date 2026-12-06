'use strict';

// Presentation helpers shared by Switch Manager views.

'require baseclass';

function speedLabel(speed) {
	if (speed == null || speed <= 0)
		return _('Not detected');

	if (speed >= 1000)
		return _('%s Gbit/s').format((speed / 1000).toFixed(speed % 1000 ? 1 : 0));

	return _('%s Mbit/s').format(speed);
}

function duplexLabel(duplex) {
	if (duplex == 'full')
		return _('Full duplex');

	if (duplex == 'half')
		return _('Half duplex');

	return null;
}

function rateLabel(bytes) {
	if (bytes == null)
		return _('Not detected');

	if (bytes >= 1000000)
		return _('%s MB/s').format((bytes / 1000000).toFixed(1));

	if (bytes >= 1000)
		return _('%s KB/s').format((bytes / 1000).toFixed(1));

	return _('%s B/s').format(bytes);
}

function formatBytes(value) {
	var n = typeof value === 'number' ? value : parseInt(value, 10);

	if (value == null || !isFinite(n) || n < 0)
		return null;

	var units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB' ];
	var index = 0;

	while (n >= 1024 && index < units.length - 1) {
		n /= 1024;
		index++;
	}

	return (index === 0 ? String(n) : n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2)) + ' ' + units[index];
}

function formatCount(value) {
	var n = typeof value === 'number' ? value : parseInt(value, 10);

	if (value == null || !isFinite(n) || n < 0)
		return null;

	return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

return baseclass.extend({
	speedLabel: speedLabel,
	duplexLabel: duplexLabel,
	rateLabel: rateLabel,
	formatBytes: formatBytes,
	formatCount: formatCount
});
