'use strict';
'require baseclass';

/*
 * Normalizes the light/dark state of any LuCI theme into a single
 * `data-hd-theme` attribute on <html>, so the System Dashboard stylesheet does not
 * need to know whether Bootstrap or Argon (or a future theme) is active.
 */
var DARK = 'dark', LIGHT = 'light';
var MARKERS = ['data-darkmode', 'data-argon-mode', 'data-theme', 'data-mode', 'data-bs-theme', 'data-color-mode'];
var DARK_CLASSES = ['dark', 'dark-mode', 'night', 'night-mode', 'theme-dark'];
var observer = null, timer = null, media = null;

function luminance(value) {
 var match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value || '');
 if (!match) return null;
 var rgb = match.slice(1, 4).map(Number);
 return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function hasClass(node) {
 if (!node) return false;
 return DARK_CLASSES.some(function(name) { return node.classList.contains(name); });
}

function detect() {
 var root = document.documentElement, body = document.body, i, value;

 for (i = 0; i < MARKERS.length; i++) {
  value = (root.getAttribute(MARKERS[i]) || '').toLowerCase();
  if (value === 'dark' || value === 'true') return true;
  if (value === 'light' || value === 'false') return false;
 }

 if (hasClass(root) || hasClass(body)) return true;

 var style = window.getComputedStyle(root);
 var scheme = (style.colorScheme || '').toLowerCase();
 if (/dark/.test(scheme) && !/light/.test(scheme)) return true;

 var lum = luminance(body ? window.getComputedStyle(body).backgroundColor : '');
 if (lum != null) return lum < 0.32;

 return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function apply() {
 var mode = detect() ? DARK : LIGHT;
 if (document.documentElement.getAttribute('data-hd-theme') !== mode)
  document.documentElement.setAttribute('data-hd-theme', mode);
}

function watch() {
 if (observer || !document.documentElement) return;
 if (typeof MutationObserver === 'function') {
  observer = new MutationObserver(apply);
  observer.observe(document.documentElement, {
   attributes: true,
   attributeFilter: ['class', 'style'].concat(MARKERS)
  });
  if (document.body)
   observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
 }
 if (window.matchMedia) {
  media = window.matchMedia('(prefers-color-scheme: dark)');
  var onChange = function() { apply(); setTimeout(apply, 80); };
  if (media.addEventListener) media.addEventListener('change', onChange);
  else if (media.addListener) media.addListener(onChange);
 }
 timer = setInterval(apply, 2000);
 apply();
}

return baseclass.extend({
 init: watch,
 refresh: apply,
 isDark: detect,
 mode: function() {
  return document.documentElement.getAttribute('data-hd-theme') || (detect() ? DARK : LIGHT);
 }
});
