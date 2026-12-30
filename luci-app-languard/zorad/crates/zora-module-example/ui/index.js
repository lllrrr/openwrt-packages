// CSP-safe external UI script for the sandboxed module iframe.
// It talks only through the postMessage bridge with the host page; no inline
// script, no direct host fetch, and no access to host credentials.
(function () {
  'use strict';
  var MODULE_ID = 'zora.example.probe';
  var pending = Object.create(null);
  var seq = 0;

  window.addEventListener('message', function (ev) {
    if (window.parent && window.parent !== window && ev.source !== window.parent) {
      return;
    }
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.type !== 'zora-module-response') {
      return;
    }
    var slot = pending[msg.requestId];
    if (!slot) {
      return;
    }
    delete pending[msg.requestId];
    if (msg.ok) {
      slot.resolve(msg.data);
    } else {
      slot.reject(new Error(msg.error || 'module request failed'));
    }
  });

  function request(action, params) {
    return new Promise(function (resolve, reject) {
      var requestId = ++seq;
      pending[requestId] = { resolve: resolve, reject: reject };
      var target = (window.parent && window.parent !== window) ? window.parent : window;
      target.postMessage({
        type: 'zora-module-request',
        requestId: requestId,
        moduleId: MODULE_ID,
        action: action,
        params: params || {}
      }, '*');
    });
  }

  window.ZoraModuleExampleUI = { request: request };

  document.addEventListener('DOMContentLoaded', function () {
    var button = document.getElementById('probe');
    var out = document.getElementById('out');
    if (!button || !out) {
      return;
    }
    button.addEventListener('click', function () {
      out.textContent = '...';
      request('probe', {}).then(function (data) {
        out.textContent = JSON.stringify(data, null, 2);
      }).catch(function (err) {
        out.textContent = String(err);
      });
    });
  });
})();
