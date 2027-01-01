/* luci-theme-flux dashboard view */
'use strict';
'require view';

return view.extend({
  render: function () { return E('div', { id: 'flux-view-root' }); },
  handleSaveApply: null,
  handleSave: null,
  handleReset: null
});
