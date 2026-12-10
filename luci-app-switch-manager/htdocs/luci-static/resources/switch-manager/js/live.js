'use strict';

// Shared 2-second poll for the dynamic parts of the overview and port pages.
// Only getLive is called: link state and traffic totals, never bridges, VLANs
// or UCI. Polling stops while the document is hidden - the visibilitychange
// handler refreshes once on return and restarts the interval - and stops once
// the view has left the DOM, so a replaced view cannot leave a timer behind.

'require baseclass';
'require switch-manager.js.api as api';

var INTERVAL = 2000;

return baseclass.extend({
	start: function(root, apply) {
		var stopped = false;
		var timer = null;

		function clear() {
			if (timer != null) {
				window.clearTimeout(timer);
				timer = null;
			}
		}

		function schedule(delay) {
			if (!stopped && !document.hidden && timer == null)
				timer = window.setTimeout(tick, delay);
		}

		function tick() {
			timer = null;

			if (stopped)
				return;

			if (!document.body.contains(root)) {
				stop();
				return;
			}

			if (document.hidden)
				return;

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

		function onVisibility() {
			if (stopped)
				return;

			if (document.hidden) {
				clear();
				return;
			}

			clear();
			tick();
		}

		function stop() {
			stopped = true;
			clear();
			document.removeEventListener('visibilitychange', onVisibility);
		}

		document.addEventListener('visibilitychange', onVisibility);
		schedule(INTERVAL);

		return {
			stop: stop
		};
	}
});
