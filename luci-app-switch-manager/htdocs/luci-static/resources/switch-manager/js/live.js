'use strict';

// Shared 2-second poll for the dynamic parts of the overview and port pages.
// Only getLive is called: link state and traffic totals, never bridges, VLANs
// or UCI. Polling pauses while the document is hidden and stops once the view
// has left the DOM, so a replaced view cannot leave a timer behind.

'require baseclass';
'require switch-manager.js.api as api';

var INTERVAL = 2000;

return baseclass.extend({
	start: function(root, apply) {
		var stopped = false;
		var timer = null;

		function schedule(delay) {
			if (!stopped && timer == null)
				timer = window.setTimeout(tick, delay);
		}

		function tick() {
			timer = null;

			if (stopped)
				return;

			if (!document.body.contains(root)) {
				stopped = true;
				return;
			}

			if (document.hidden) {
				schedule(INTERVAL);
				return;
			}

			api.live().then(function(reply) {
				if (stopped)
					return;

				if (reply && reply.status === 'ok' && reply.data)
					apply(reply.data);

				schedule(INTERVAL);
			}).catch(function() {
				schedule(INTERVAL);
			});
		}

		schedule(INTERVAL);

		return {
			stop: function() {
				stopped = true;

				if (timer != null) {
					window.clearTimeout(timer);
					timer = null;
				}
			}
		};
	}
});
