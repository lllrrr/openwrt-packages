'require baseclass';

/*
 * Shared mount-aware cleanup lifecycle for OxiDNS views and panels.
 *
 * Each panel calls beginRender() at the start of a render, addCleanup(fn) to
 * register timers/listeners for that render generation, and watchView(root)
 * to detach them when LuCI replaces the view. Cleanup tasks carry the render
 * generation so a late MutationObserver callback from an old view can only
 * clean up its own generation, never the new view's registrations.
 */

return baseclass.extend({
	__init__: function() {
		this.root = null;
		this.observer = null;
		this.tasks = [];
		this.generation = 0;
	},

	isAttached: function(node) {
		return !!(node && document.body && typeof document.body.contains === 'function' && document.body.contains(node));
	},

	beginRender: function() {
		if (this.root && !this.isAttached(this.root))
			this.runCleanup(this.generation);
		return ++this.generation;
	},

	addCleanup: function(fn) {
		if (typeof fn !== 'function')
			return;
		for (var i = 0; i < this.tasks.length; i++) {
			if (this.tasks[i].fn === fn && this.tasks[i].generation === this.generation)
				return;
		}
		this.tasks.push({ 'fn': fn, 'generation': this.generation });
	},

	runCleanup: function(generation) {
		var matched = [];
		var kept = [];
		for (var i = 0; i < this.tasks.length; i++) {
			if (generation == null || this.tasks[i].generation === generation)
				matched.push(this.tasks[i]);
			else
				kept.push(this.tasks[i]);
		}
		this.tasks = kept;

		for (var i = 0; i < matched.length; i++) {
			try { matched[i].fn(); } catch (e) {}
		}
	},

	watchView: function(root) {
		this.root = root || null;
		var observedRoot = this.root;
		var observedGeneration = this.generation;

		if (this.observer) {
			try { this.observer.disconnect(); } catch (e) {}
			this.observer = null;
		}

		var vp = document.getElementById('view');
		if (!vp || typeof MutationObserver !== 'function')
			return;

		var self = this;
		var observer = new MutationObserver(function() {
			if (!self.isAttached(observedRoot)) {
				try { observer.disconnect(); } catch (e) {}
				if (self.observer === observer)
					self.observer = null;
				self.runCleanup(observedGeneration);
			}
		});
		this.observer = observer;
		observer.observe(vp, { childList: true, subtree: false });
	}
});
