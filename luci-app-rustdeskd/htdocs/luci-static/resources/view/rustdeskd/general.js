'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';
'require rpc';
'require poll';
'require session';

/*
 * Constants
 */
const CONSTANTS = {
	HBBS_DEFAULT_PORT: '21116',
	HBBR_DEFAULT_PORT: '21117',
	POLL_INTERVAL: 3
};

/*
 * RPC declarations
 */
const callGetOverview = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'get_overview'
});

const callGetStatus = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'get_status'
});

const callGetPublicKey = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'get_public_key'
});

const callGetVersion = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'get_version'
});

const callRegenerateKey = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'regenerate_key'
});

const callUpdateCore = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'update_core',
	params: ['target']
});

const callGetUpdateStatus = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'get_update_status'
});

const callCreateBackup = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'create_backup'
});

const callRestoreBackup = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'restore_backup',
	params: ['data']
});

const callServiceAction = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'service_action',
	params: ['action']
});

const callToggleFirewall = rpc.declare({
	object: 'luci.rustdeskd',
	method: 'toggle_firewall',
	params: ['enabled']
});

/*
 * Scoped stylesheet following luci-frontend-design-spec.md
 */
const VIEW_CSS = `
/* Page Title & Inline Service Badge */
#cbi-rustdeskd h2.rustdeskd-page-title {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 10px;
	margin: 0 0 6px 0 !important;
	padding: 0 !important;
	border: none !important;
	font-size: 20px;
	font-weight: 700;
	color: var(--text-color-high);
}

.rustdeskd-page-descr {
	margin: 0 0 16px 0 !important;
	font-size: 13px;
	color: var(--text-color-medium);
}

/* Segmented Control Navigation Tabs (Bootstrap 23.05 + 25.12+ Light/Dark) */
#cbi-rustdeskd .cbi-tabmenu,
#maincontent ul.tabs {
	display: flex;
	flex-wrap: wrap;
	gap: 4px;
	padding: 4px;
	margin: 0 0 16px 0 !important;
	border-radius: 8px;
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 60%, var(--background-color-high));
	border: 1px solid var(--border-color-low);
	background-image: none;
	background-size: auto;
	list-style: none;
}

#cbi-rustdeskd .cbi-tabmenu > li,
#maincontent ul.tabs > li {
	height: auto !important;
	max-width: none;
	margin: 0 !important;
	border-radius: 6px;
	border: 1px solid transparent;
	background: transparent;
	background-image: none;
	color: var(--text-color-medium);
	transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

#cbi-rustdeskd .cbi-tabmenu > li > a,
#maincontent ul.tabs > li > a {
	display: block;
	padding: 6px 14px;
	line-height: 1.4;
	font-size: 13.5px;
	font-weight: 500;
	border-radius: 6px;
	background: transparent;
	color: inherit;
	text-decoration: none;
}

#cbi-rustdeskd .cbi-tabmenu > li.cbi-tab-disabled:hover,
#maincontent ul.tabs > li:not(.active):hover {
	background: var(--background-color-high);
	background-image: none;
	color: var(--primary-color-high);
}

#cbi-rustdeskd .cbi-tabmenu > li.cbi-tab:not(.cbi-tab-disabled),
#maincontent ul.tabs > li.active {
	background: var(--background-color-high);
	background-image: none;
	border-color: var(--border-color-low);
	color: var(--primary-color-high);
	font-weight: 600;
	box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

/* Transparent map container so outer boxes define layout */
#cbi-rustdeskd,
#cbi-rustdeskd .cbi-section {
	background: transparent;
	border: none;
	box-shadow: none;
	padding: 0;
	margin: 0;
}

/* Outer Dashboard Panels */
.rustdeskd-outer-box {
	border-radius: 10px;
	border: 1px solid var(--border-color-low);
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 60%, var(--background-color-high));
	padding: 18px 20px;
	margin: 0 0 16px 0;
	box-sizing: border-box;
}

#rustdeskd_status_panel,
.rustdeskd-title-box {
	background: var(--background-color-high);
	border: 1px solid var(--border-color-low);
	padding: 20px 24px;
	box-shadow: 0 1px 4px rgba(15, 23, 42, 0.04);
}

.rustdeskd-title-box .rustdeskd-page-descr {
	margin: 0 !important;
}

/* Header Bar & Toolbar */
.rustdeskd-header-bar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: 10px;
	margin-bottom: 14px;
}

.rustdeskd-header-left {
	display: inline-flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
}

.rustdeskd-header-bar h3 {
	margin: 0 !important;
	padding: 0 !important;
	border: none !important;
	font-size: 14px;
	font-weight: 600;
	color: var(--text-color-high);
}

.rustdeskd-toolbar {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
}

.rustdeskd-toolbar .btn[disabled] {
	opacity: 0.45;
	cursor: not-allowed;
}

/* 4-Column Summary Grid (Fixed 4 columns on desktop >860px) */
.rustdeskd-summary-grid {
	display: grid;
	grid-template-columns: repeat(4, minmax(0, 1fr));
	gap: 12px;
}

.rustdeskd-card {
	min-height: 92px;
	padding: 14px 16px;
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	box-sizing: border-box;
}

.rustdeskd-card-ok {
	border-color: rgba(var(--success-color-high-rgb), 0.32);
	border-color: color-mix(in srgb, var(--success-color-high) 35%, var(--border-color-low));
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--success-color-high) 5%, var(--background-color-high));
}

.rustdeskd-card-info {
	border-color: rgba(59, 130, 246, 0.32);
	border-color: color-mix(in srgb, var(--primary-color-high) 35%, var(--border-color-low));
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--primary-color-high) 4%, var(--background-color-high));
}

.rustdeskd-card-warn {
	border-color: rgba(245, 158, 11, 0.42);
	border-color: color-mix(in srgb, var(--warn-color-high, #f59e0b) 45%, var(--border-color-low));
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--warn-color-high, #f59e0b) 7%, var(--background-color-high));
}

.rustdeskd-card-err {
	border-color: rgba(var(--error-color-high-rgb), 0.32);
	border-color: color-mix(in srgb, var(--error-color-high) 35%, var(--border-color-low));
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--error-color-high) 5.5%, var(--background-color-high));
}

.rustdeskd-card-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	margin-bottom: 8px;
}

.rustdeskd-card-title {
	font-size: 12px;
	font-weight: 600;
	color: var(--text-color-medium);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.rustdeskd-card-body {
	flex: 1 1 auto;
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	gap: 8px;
}

.rustdeskd-card-main {
	font-size: 15px;
	font-weight: 600;
	line-height: 1.35;
	margin: 2px 0;
	color: var(--text-color-high);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.rustdeskd-card-main-service {
	font-weight: 700;
	text-align: left;
}

.rustdeskd-card-sub {
	font-size: 12px;
	line-height: 24px;
	color: var(--text-color-medium);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}

.rustdeskd-card-sub-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	min-height: 24px;
}

.rustdeskd-card-sub-row .rustdeskd-card-sub {
	flex: 1 1 auto;
	min-width: 0;
}

.rustdeskd-card-btn {
	flex-shrink: 0;
	padding: 2px 10px !important;
	font-size: 12px !important;
	line-height: 1.4 !important;
	height: auto !important;
	min-height: 24px !important;
}

.rustdeskd-card-btn[disabled] {
	opacity: 0.45;
	cursor: not-allowed;
}

/* Status Dots & Pills */
.rustdeskd-dot {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	padding: 2px 9px;
	border-radius: 999px;
	font-size: 11.5px;
	font-weight: 600;
	line-height: 1.4;
	white-space: nowrap;
	border: 1px solid transparent;
}

#maincontent h2.rustdeskd-page-title .rustdeskd-dot {
	font-size: 12px;
	padding: 3px 10px;
}

.rustdeskd-dot::before {
	content: '';
	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: currentColor;
	flex-shrink: 0;
}

.rustdeskd-dot-ok {
	color: var(--success-color-low);
	background: rgba(var(--success-color-high-rgb), 0.12);
}

.rustdeskd-dot-warn {
	color: var(--text-color-high);
	background: rgba(245, 158, 11, 0.18);
	background: color-mix(in srgb, var(--warn-color-high, #f59e0b) 22%, transparent);
	border-color: rgba(245, 158, 11, 0.35);
	border-color: color-mix(in srgb, var(--warn-color-high, #f59e0b) 35%, transparent);
}

.rustdeskd-dot-warn::before {
	background: var(--warn-color-high, #f59e0b);
}

.rustdeskd-dot-err {
	color: var(--error-color-low);
	background: rgba(var(--error-color-high-rgb), 0.12);
}

.rustdeskd-dot-muted {
	color: var(--text-color-medium);
	background: var(--background-color-low);
	border-color: var(--border-color-low);
}

:root[data-darkmode="true"] .rustdeskd-dot-ok,
:root[data-darkmode="true"] .rustdeskd-tag-ok {
	color: var(--success-color-high);
}

:root[data-darkmode="true"] .rustdeskd-tag-info {
	color: var(--primary-color-high);
}

:root[data-darkmode="true"] .rustdeskd-dot-warn,
:root[data-darkmode="true"] .rustdeskd-tag-warn {
	color: var(--warn-color-low);
}

:root[data-darkmode="true"] .rustdeskd-dot-err,
:root[data-darkmode="true"] .rustdeskd-tag-err {
	color: var(--error-color-high);
}

/* Status Tags inside Tables */
.rustdeskd-tag {
	display: inline-block;
	padding: 2px 9px;
	border-radius: 999px;
	font-size: 11.5px;
	font-weight: 600;
	line-height: 1.4;
	white-space: nowrap;
}

.rustdeskd-tag-ok {
	color: var(--success-color-low);
	background: rgba(var(--success-color-high-rgb), 0.12);
}

.rustdeskd-tag-info {
	color: var(--primary-color-low);
	background: rgba(59, 130, 246, 0.12);
	background: color-mix(in srgb, var(--primary-color-high) 12%, transparent);
}

.rustdeskd-tag-warn {
	color: var(--text-color-high);
	background: rgba(245, 158, 11, 0.18);
	background: color-mix(in srgb, var(--warn-color-high) 22%, transparent);
}

.rustdeskd-tag-err {
	color: var(--error-color-low);
	background: rgba(var(--error-color-high-rgb), 0.12);
}

.rustdeskd-tag-muted {
	color: var(--text-color-medium);
	background: var(--background-color-low);
}

/* Callout / Notice & Status Banner */
.rustdeskd-banner {
	display: flex;
	align-items: center;
	gap: 10px;
	margin-top: 14px;
	padding: 10px 14px;
	border-radius: 8px;
	border: 1px solid var(--border-color-low);
	background: var(--background-color-low);
	font-size: 12.5px;
	line-height: 1.5;
	color: var(--text-color-high);
}

.rustdeskd-banner::before {
	content: '';
	width: 8px;
	height: 8px;
	border-radius: 50%;
	flex-shrink: 0;
	background: var(--text-color-medium);
}

.rustdeskd-banner-ok {
	border-color: rgba(var(--success-color-high-rgb), 0.30);
	border-color: color-mix(in srgb, var(--success-color-high) 30%, var(--border-color-low));
	background: rgba(var(--success-color-high-rgb), 0.06);
	background: color-mix(in srgb, var(--success-color-high) 6%, var(--background-color-high));
}

.rustdeskd-banner-ok::before {
	background: var(--success-color-high);
}

.rustdeskd-banner-warn {
	border-color: rgba(245, 158, 11, 0.38);
	border-color: color-mix(in srgb, var(--warn-color-high, #f59e0b) 40%, var(--border-color-low));
	background: rgba(245, 158, 11, 0.08);
	background: color-mix(in srgb, var(--warn-color-high, #f59e0b) 8%, var(--background-color-high));
}

.rustdeskd-banner-warn::before {
	background: var(--warn-color-high, #f59e0b);
}

.rustdeskd-banner-err {
	border-color: rgba(var(--error-color-high-rgb), 0.35);
	border-color: color-mix(in srgb, var(--error-color-high) 38%, var(--border-color-low));
	background: rgba(var(--error-color-high-rgb), 0.08);
	background: color-mix(in srgb, var(--error-color-high) 8%, var(--background-color-high));
}

.rustdeskd-banner-err::before {
	background: var(--error-color-high);
}

.rustdeskd-note {
	margin-top: 12px;
	padding: 10px 14px;
	border-radius: 6px;
	border: 1px solid rgba(245, 158, 11, 0.35);
	border-color: color-mix(in srgb, var(--warn-color-high, #f59e0b) 35%, var(--border-color-low));
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--warn-color-high, #f59e0b) 8%, var(--background-color-high));
	font-size: 12.5px;
	line-height: 1.5;
	color: var(--text-color-high);
}

.rustdeskd-note-info {
	border-color: rgba(59, 130, 246, 0.35);
	border-color: color-mix(in srgb, var(--primary-color-high) 35%, var(--border-color-low));
	background: color-mix(in srgb, var(--primary-color-high) 8%, var(--background-color-high));
}

.rustdeskd-note-err {
	border-color: rgba(var(--error-color-high-rgb), 0.38);
	border-color: color-mix(in srgb, var(--error-color-high) 38%, var(--border-color-low));
	background: rgba(var(--error-color-high-rgb), 0.08);
}

/* Detached Tab-Header Table Pattern */
.rustdeskd-panel-group + .rustdeskd-panel-group {
	margin-top: 18px;
}

.rustdeskd-panel-head {
	display: inline-flex;
	min-width: 176px;
	height: 36px;
	box-sizing: border-box;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	margin: 0 0 8px 0 !important;
	padding: 0 14px;
	border: 1px solid var(--border-color-medium);
	border-color: color-mix(in srgb, var(--primary-color-high) 24%, var(--border-color-medium));
	border-radius: 8px;
	background: var(--background-color-high);
	background: color-mix(in srgb, var(--primary-color-high) 7%, var(--background-color-high));
	font-size: 13.5px;
	font-weight: 600;
	color: var(--primary-color-low);
	box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
}

:root[data-darkmode="true"] .rustdeskd-panel-head {
	color: var(--primary-color-high);
}

.rustdeskd-count-pill {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-width: 20px;
	height: 20px;
	padding: 0 6px;
	border-radius: 999px;
	background: var(--background-color-high);
	border: 1px solid var(--border-color-low);
	font-size: 11px;
	font-weight: 600;
	color: var(--text-color-medium);
}

.rustdeskd-panel-body {
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	overflow-x: auto;
	overflow-y: hidden;
	box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
}

.rustdeskd-panel-body .table {
	width: 100%;
	margin: 0 !important;
	border: none !important;
	border-collapse: collapse;
}

.rustdeskd-panel-body .table .tr.table-titles {
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 40%, var(--background-color-high));
}

.rustdeskd-panel-body .table .th {
	font-size: 11.5px;
	font-weight: 600;
	letter-spacing: 0.02em;
	color: var(--text-color-medium);
	white-space: nowrap;
	padding: 10px 14px;
	border-top: none !important;
	border-bottom: 1px solid var(--border-color-low);
}

.rustdeskd-panel-body .table .tr:not(.table-titles) {
	background: transparent;
	transition: background 0.12s ease;
}

.rustdeskd-panel-body .table .tr:not(.table-titles):hover {
	background: color-mix(in srgb, var(--primary-color-high) 3%, transparent);
}

.rustdeskd-panel-body .table .td {
	padding: 11px 14px;
	border-top: none !important;
	border-bottom: 1px solid var(--border-color-low);
	color: var(--text-color-high);
	vertical-align: middle;
	white-space: nowrap;
}

.rustdeskd-panel-body .table .tr:last-child .td {
	border-bottom: none;
}

.rustdeskd-panel-body .table .th.cbi-section-actions,
.rustdeskd-panel-body .table .td.cbi-section-actions {
	width: 1%;
	white-space: nowrap;
	text-align: right;
}

.rustdeskd-actions-wrap {
	display: inline-flex;
	flex-wrap: nowrap;
	gap: 6px;
	justify-content: flex-end;
}

.rustdeskd-actions-wrap .btn[disabled] {
	opacity: 0.45;
	cursor: not-allowed;
}

/* Public Key Box inside Panel Body */
.rustdeskd-key-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: 12px;
	padding: 14px 16px;
}

.rustdeskd-key-code {
	flex: 1 1 280px;
	min-width: 0;
	padding: 8px 12px;
	border-radius: 6px;
	border: 1px solid var(--border-color-low);
	background: var(--background-color-low);
	font-family: var(--font-mono, monospace);
	font-size: 12px;
	color: var(--text-color-high);
	word-break: break-all;
}

.rustdeskd-key-actions {
	display: inline-flex;
	flex-wrap: nowrap;
	gap: 8px;
	flex-shrink: 0;
}

.rustdeskd-panel-footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: 10px;
	padding: 10px 14px;
	border-top: 1px solid var(--border-color-low);
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 40%, var(--background-color-high));
}

.rustdeskd-panel-footer-info {
	flex: 1 1 260px;
	min-width: 0;
	font-size: 12px;
	color: var(--text-color-medium);
}

.rustdeskd-panel-footer-info .rustdeskd-note {
	margin-top: 6px;
}

/* Lightweight Floating Toast (replaces huge OpenWrt native top banners) */
.rustdeskd-toast-wrap {
	position: fixed;
	top: 18px;
	right: 20px;
	z-index: 9999;
	display: flex;
	flex-direction: column;
	gap: 8px;
	max-width: 360px;
	pointer-events: none;
}

.rustdeskd-toast {
	pointer-events: auto;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 10px 14px;
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	color: var(--text-color-high);
	font-size: 13px;
	line-height: 1.45;
	box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
	animation: rustdeskd-toast-in 0.18s ease-out;
}

.rustdeskd-toast-ok {
	border-color: rgba(var(--success-color-high-rgb), 0.4);
}

.rustdeskd-toast-info {
	border-color: color-mix(in srgb, var(--primary-color-high) 40%, var(--border-color-medium));
}

.rustdeskd-toast-warn {
	border-color: color-mix(in srgb, var(--warn-color-high, #f59e0b) 45%, var(--border-color-medium));
}

.rustdeskd-toast-err {
	border-color: rgba(var(--error-color-high-rgb), 0.45);
}

.rustdeskd-toast-close {
	background: transparent;
	border: none;
	color: var(--text-color-medium);
	cursor: pointer;
	font-size: 15px;
	line-height: 1;
	padding: 0 2px;
}

@keyframes rustdeskd-toast-in {
	from { opacity: 0; transform: translateY(-6px); }
	to { opacity: 1; transform: translateY(0); }
}

.rustdeskd-mono {
	font-family: var(--font-mono, monospace);
	font-size: 12px;
}

/* Ensure inactive LuCI tab panes collapse to 0px with no residual box/margin */
#cbi-rustdeskd [data-tab-title]:not([data-tab-active="true"]) {
	height: 0 !important;
	min-height: 0 !important;
	padding: 0 !important;
	margin: 0 !important;
	border: none !important;
	overflow: hidden !important;
}

/* Configuration Form Tabs (hbbs / hbbr / backup) */
#cbi-rustdeskd div[data-tab="general"] > .cbi-value,
#cbi-rustdeskd div[data-tab="backup"] > .cbi-value,
#cbi-rustdeskd div[data-tab="log"] > .cbi-value {
	margin: 0 !important;
	padding: 0 !important;
	border: none !important;
	background: transparent !important;
	display: block;
}

#cbi-rustdeskd div[data-tab="general"] > .cbi-value > label.cbi-value-title,
#cbi-rustdeskd div[data-tab="backup"] > .cbi-value > label.cbi-value-title,
#cbi-rustdeskd div[data-tab="log"] > .cbi-value > label.cbi-value-title {
	display: none;
}

#cbi-rustdeskd div[data-tab="general"] > .cbi-value > .cbi-value-field,
#cbi-rustdeskd div[data-tab="backup"] > .cbi-value > .cbi-value-field,
#cbi-rustdeskd div[data-tab="log"] > .cbi-value > .cbi-value-field {
	float: none !important;
	display: block !important;
	width: 100% !important;
	margin: 0 !important;
	padding: 0 !important;
}

/* Backup & Restore Cards Grid */
.rustdeskd-backup-grid {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 12px;
}

.rustdeskd-backup-card {
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
	overflow: hidden;
}

.rustdeskd-backup-card-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 12px 16px;
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--primary-color-high, #3b82f6) 3%, var(--background-color-high));
	border-bottom: 1px solid var(--border-color-low);
}

.rustdeskd-backup-card-title {
	font-size: 13.5px;
	font-weight: 600;
	color: var(--text-color-high);
}

.rustdeskd-backup-card-body {
	flex: 1 1 auto;
	padding: 14px 16px;
	font-size: 12.5px;
	line-height: 1.55;
	color: var(--text-color-medium);
}

.rustdeskd-backup-card-foot {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 8px;
	padding: 10px 16px;
	border-top: 1px solid var(--border-color-low);
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 40%, var(--background-color-high));
}

#backup_contents_table .td:last-child {
	white-space: normal;
}

/* Grouped Settings Cards & Dual-Track Alignment (luci-frontend-design-spec) */
.rustdeskd-tab-grouped {
	display: flex;
	flex-direction: column;
	gap: 14px;
}

.rustdeskd-form-card {
	background: var(--background-color-high);
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	padding: 0;
	overflow: hidden;
	box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
}

.rustdeskd-form-card-head {
	padding: 12px 18px;
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--primary-color-high, #3b82f6) 3%, var(--background-color-high));
	border-bottom: 1px solid var(--border-color-low);
}

.rustdeskd-form-card-title {
	font-size: 13.5px;
	font-weight: 600;
	color: var(--text-color-high);
	line-height: 1.4;
}

.rustdeskd-form-card-desc {
	font-size: 12px;
	color: var(--text-color-medium);
	margin-top: 2px;
	line-height: 1.45;
}

.rustdeskd-form-card-body {
	padding: 2px 18px;
}

.rustdeskd-form-card-body > .cbi-value {
	display: flex !important;
	align-items: flex-start !important;
	gap: 14px !important;
	padding: 11px 0 !important;
	margin: 0 !important;
	border-bottom: none !important;
	background: transparent;
}

.rustdeskd-form-card-body > .cbi-value:has(~ .cbi-value:not([hidden]):not(.hidden)) {
	border-bottom: 1px solid var(--border-color-low) !important;
}

.rustdeskd-form-card-body > .cbi-value > label.cbi-value-title {
	float: none !important;
	flex: 0 0 180px !important;
	width: 180px !important;
	text-align: left !important;
	padding: 6px 0 0 0 !important;
	margin: 0 !important;
	font-weight: 600 !important;
	font-size: 13px !important;
	color: var(--text-color-high) !important;
}

.rustdeskd-form-card-body > .cbi-value:has(> .cbi-value-field > .cbi-checkbox) > label.cbi-value-title {
	padding-top: 2px !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field {
	float: none !important;
	flex: 1 1 auto !important;
	min-width: 0 !important;
	width: auto !important;
	margin: 0 !important;
	padding: 0 !important;
	text-align: left !important;
	display: grid !important;
	grid-template-columns: 260px minmax(0, 1fr) !important;
	align-items: center !important;
	justify-items: start !important;
	column-gap: 14px !important;
	row-gap: 6px !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > input.cbi-input-text,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > input.cbi-input-password,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > select.cbi-input-select,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > .cbi-dropdown,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist),
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > input.cbi-input-text,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > input.cbi-input-password,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > select.cbi-input-select,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > .cbi-select,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > .cbi-dropdown,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field .control-group:not(.add-item),
.rustdeskd-form-card-body .cbi-dynlist {
	width: 260px !important;
	min-width: 0 !important;
	max-width: 260px !important;
	box-sizing: border-box !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field input.cbi-input-text,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field input.cbi-input-password,
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field select.cbi-input-select {
	border-radius: 6px;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field .control-group:not(.add-item),
.rustdeskd-form-card-body .cbi-dynlist > .add-item {
	display: flex !important;
	align-items: stretch !important;
	gap: 4px !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field .control-group:not(.add-item) > input,
.rustdeskd-form-card-body .cbi-dynlist > .add-item > input.cbi-input-text,
.rustdeskd-form-card-body .cbi-dynlist > .add-item > .cbi-dropdown {
	flex: 1 1 0% !important;
	width: 0 !important;
	min-width: 0 !important;
	max-width: none !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field .control-group:not(.add-item) > button,
.rustdeskd-form-card-body .cbi-dynlist > .add-item > .btn,
.rustdeskd-form-card-body .cbi-dynlist > .add-item > button {
	flex: 0 0 auto !important;
	margin: 0 !important;
	min-height: 34px !important;
}

.rustdeskd-form-card-body .cbi-dynlist > .item {
	width: 100% !important;
	max-width: 260px !important;
	box-sizing: border-box !important;
}

.rustdeskd-form-card-body .cbi-value-description {
	grid-column: 2;
	justify-self: stretch;
	min-width: 0 !important;
	margin: 0 !important;
	padding: 0 !important;
	font-size: 12px !important;
	line-height: 1.5 !important;
	color: var(--text-color-medium) !important;
}

.rustdeskd-form-card-body .cbi-value-description::before,
.rustdeskd-form-card-body .cbi-value-description::after,
.rustdeskd-form-card-body .cbi-value-description > img,
.rustdeskd-form-card-body .cbi-value-description > svg,
.rustdeskd-form-card-body .cbi-tooltip-icon {
	display: none !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field:has(textarea) {
	display: block !important;
}

.rustdeskd-form-card-body > .cbi-value > .cbi-value-field:has(textarea) > div[id],
.rustdeskd-form-card-body > .cbi-value > .cbi-value-field textarea {
	width: 100% !important;
	max-width: 680px !important;
	display: block;
}

#modal_overlay > .modal,
#modal_overlay > .modal.cbi-modal {
	border-radius: 10px;
	padding: 18px 22px 14px 22px;
	overflow: visible;
	box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
}

#modal_overlay > .modal > h4,
#modal_overlay > .modal.cbi-modal > h4 {
	margin: -18px -22px 16px -22px;
	padding: 14px 22px;
	border-radius: 10px 10px 0 0;
	background: var(--background-color-medium);
	border-bottom: 1px solid var(--border-color-low);
}

#modal_overlay > .modal > .button-row,
#modal_overlay > .modal.cbi-modal > .button-row {
	margin: 14px -22px -14px -22px;
	padding: 12px 22px;
	border-radius: 0 0 10px 10px;
	background: var(--background-color-medium);
	border-top: 1px solid var(--border-color-low);
}

#cbi-rustdeskd .cbi-page-actions {
	margin: 14px 0 0 0;
	padding: 12px 16px;
	border-radius: 10px;
	border: 1px solid var(--border-color-low);
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 60%, var(--background-color-high));
}

/* Log Viewer Tab (logread.js spec) */
.rustdeskd-log-panel {
	border-radius: 8px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
	overflow: hidden;
}

.rustdeskd-log-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: 10px;
	padding: 12px 16px;
	border-bottom: 1px solid var(--border-color-low);
	background: var(--background-color-medium);
	background: color-mix(in srgb, var(--background-color-low) 40%, var(--background-color-high));
}

.rustdeskd-log-title {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	font-size: 13.5px;
	font-weight: 600;
	color: var(--text-color-high);
}

.rustdeskd-log-toolbar {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
}

.rustdeskd-log-toolbar select,
.rustdeskd-log-toolbar input[type="search"] {
	height: 30px;
	padding: 4px 8px;
	font-size: 12.5px;
	border-radius: 6px;
	border: 1px solid var(--border-color-medium);
	background: var(--background-color-high);
	color: var(--text-color-high);
	box-sizing: border-box;
}

.rustdeskd-log-toolbar input[type="search"] {
	width: 190px;
}

.rustdeskd-log-body {
	padding: 12px 16px 16px 16px;
}

#rustdesk_syslog {
	width: 100%;
	height: 500px;
	box-sizing: border-box;
	padding: 12px;
	border-radius: 6px;
	border: 1px solid var(--border-color-low);
	background: var(--background-color-low);
	color: var(--text-color-high);
	font-family: var(--font-mono, monospace);
	font-size: 12px;
	line-height: 1.5;
	white-space: pre;
	overflow: auto;
	resize: vertical;
}

/* Tablet Breakpoint */
@media screen and (max-width: 860px) {
	.rustdeskd-summary-grid {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
}

/* Mobile Breakpoint (Phone Landscape & Portrait) */
@media screen and (max-width: 768px), screen and (max-device-width: 600px) {
	#cbi-rustdeskd input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]),
	#cbi-rustdeskd select {
		font-size: 16px !important;
		min-height: 36px;
		box-sizing: border-box;
	}

	#cbi-rustdeskd .btn,
	#cbi-rustdeskd button {
		min-height: 34px;
	}

	#cbi-rustdeskd .cbi-tabmenu > li,
	#maincontent ul.tabs > li {
		flex: 1 1 auto;
		text-align: center;
	}

	.rustdeskd-outer-box {
		padding: 14px 12px;
	}

	.rustdeskd-toolbar {
		width: 100%;
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}

	.rustdeskd-toolbar .btn {
		width: 100%;
		box-sizing: border-box;
	}

	.rustdeskd-panel-footer .btn {
		width: 100%;
	}

	.rustdeskd-panel-head {
		font-size: 13px;
	}

	/* Card-based responsive table */
	.rustdeskd-panel-body .table .tr.table-titles {
		display: none !important;
	}

	.rustdeskd-panel-body .table,
	.rustdeskd-panel-body .table .tr,
	.rustdeskd-panel-body .table .td {
		display: block;
		width: 100%;
		box-sizing: border-box;
	}

	.rustdeskd-panel-body .table .tr:not(.table-titles) {
		display: flex;
		flex-wrap: wrap;
		gap: 8px 12px;
		padding: 12px 14px;
		border-bottom: 1px solid var(--border-color-low);
	}

	.rustdeskd-panel-body .table .tr:not(.table-titles):last-child {
		border-bottom: none;
	}

	.rustdeskd-panel-body .table .td {
		flex: 1 1 calc(50% - 10px);
		padding: 0;
		border: none !important;
		white-space: normal;
		word-break: break-word;
	}

	.rustdeskd-panel-body .table .td[data-title]::before {
		content: attr(data-title);
		display: block;
		font-size: 11px;
		font-weight: 600;
		color: var(--text-color-medium);
		margin-bottom: 3px;
	}

	.rustdeskd-panel-body .table .td.cbi-section-actions {
		flex: 1 1 100%;
		width: 100%;
		text-align: left;
		padding-top: 8px;
		border-top: 1px dashed var(--border-color-low) !important;
	}

	.rustdeskd-actions-wrap {
		width: 100%;
	}

	.rustdeskd-actions-wrap .btn {
		flex: 1 1 auto;
	}

	.rustdeskd-backup-grid {
		grid-template-columns: 1fr;
	}

	.rustdeskd-backup-card-foot .btn {
		width: 100%;
	}

	/* Stack form values cleanly */
	.rustdeskd-form-card-body > .cbi-value,
	#cbi-rustdeskd .cbi-value {
		display: flex !important;
		flex-direction: column !important;
		align-items: stretch !important;
		gap: 6px !important;
	}

	.rustdeskd-form-card-body > .cbi-value > label.cbi-value-title,
	#cbi-rustdeskd .cbi-value > label.cbi-value-title {
		text-align: left !important;
		flex: none !important;
		width: 100% !important;
		float: none !important;
		padding: 0 !important;
	}

	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field,
	#cbi-rustdeskd .cbi-value > .cbi-value-field {
		display: flex !important;
		flex-direction: column !important;
		align-items: stretch !important;
		width: 100% !important;
		margin-left: 0 !important;
	}

	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > input.cbi-input-text,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > input.cbi-input-password,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > select.cbi-input-select,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > .cbi-dropdown,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist),
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > input.cbi-input-text,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > input.cbi-input-password,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > select.cbi-input-select,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > .cbi-select,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field > div[id]:not(.cbi-checkbox):not(.cbi-dynlist) > .cbi-dropdown,
	.rustdeskd-form-card-body > .cbi-value > .cbi-value-field .control-group:not(.add-item),
	.rustdeskd-form-card-body .cbi-dynlist,
	.rustdeskd-form-card-body .cbi-dynlist > .item {
		width: 100% !important;
		max-width: 100% !important;
	}

	.rustdeskd-form-card-body .cbi-value-description {
		grid-column: auto;
		width: 100%;
	}

	#modal_overlay > .modal,
	#modal_overlay > .modal.cbi-modal {
		width: calc(100vw - 20px) !important;
		margin: 10px auto;
		padding: 14px;
	}

	#modal_overlay > .modal > h4,
	#modal_overlay > .modal.cbi-modal > h4 {
		margin: -14px -14px 12px -14px;
		padding: 12px 14px;
	}

	#modal_overlay > .modal > .button-row,
	#modal_overlay > .modal.cbi-modal > .button-row {
		margin: 12px -14px -14px -14px;
		padding: 10px 14px;
	}

	.rustdeskd-log-toolbar {
		width: 100%;
	}

	.rustdeskd-log-toolbar select,
	.rustdeskd-log-toolbar input[type="search"] {
		flex: 1 1 140px;
		width: auto;
	}
}

/* Narrow Phone Breakpoint */
@media screen and (max-width: 520px) {
	.rustdeskd-summary-grid {
		grid-template-columns: 1fr;
	}

	.rustdeskd-card-main {
		font-size: 14px;
	}

	.rustdeskd-panel-body .table .td {
		flex: 1 1 100%;
	}

	.rustdeskd-key-actions {
		width: 100%;
	}

	.rustdeskd-key-actions .btn {
		flex: 1 1 auto;
	}
}
`;

/*
 * Helper functions
 */
const SHELL_METACHARS = /[;&|$`(){}[\]<>'"\\!]/;

function containsShellMetachars(value) {
	if (SHELL_METACHARS.test(value))
		return _('Invalid characters detected');
	return true;
}

function validateKey(section_id, value) {
	if (!value || value.length === 0)
		return true;
	if (/[^A-Za-z0-9+/=]/.test(value))
		return _('Invalid characters.') + ' ' + _('Only alphanumeric and base64 characters (+/=) allowed.');
	return true;
}

function validateURL(section_id, value) {
	if (!value || value.length === 0)
		return true;
	const shellCheck = containsShellMetachars(value);
	if (shellCheck !== true)
		return shellCheck;
	if (/[\s*?]/.test(value))
		return _('Invalid characters detected');
	if (!/^https?:\/\//.test(value))
		return _('URL must start with http:// or https://');
	return true;
}

function validateDowngradeThreshold(section_id, value) {
	if (!value || value.length === 0)
		return true;
	if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value))
		return _('Must be a decimal between 0 and 1 (e.g. 0.66)');
	const num = parseFloat(value);
	if (isNaN(num) || num <= 0 || num > 1)
		return _('Must be greater than 0 and at most 1 (e.g. 0.66)');
	return true;
}

function makeDot(variant, text) {
	return E('span', { 'class': 'rustdeskd-dot rustdeskd-dot-' + variant }, text);
}

function makeTag(variant, text) {
	return E('span', { 'class': 'rustdeskd-tag rustdeskd-tag-' + variant }, text);
}

function setNodeContent(el, child) {
	if (!el) return;
	while (el.firstChild) {
		el.removeChild(el.firstChild);
	}
	if (child !== null && child !== undefined) {
		el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
	}
}

function setCardTone(cardEl, tone) {
	if (!cardEl) return;
	cardEl.className = 'rustdeskd-card' + (tone ? ' rustdeskd-card-' + tone : '');
}

function cleanVersionText(verStr, prefix) {
	if (!verStr) return '';
	return verStr.replace(new RegExp('^' + prefix + '\\s*', 'i'), '').trim();
}

function showToast(message, variant, durationMs) {
	const tone = variant || 'info';
	const ttl = durationMs || (tone === 'err' ? 8000 : 5000);

	// Route plugin notices into the unified health/status banner when Overview tab is active
	const banner = getEl('rustdeskd_health_banner');
	const textEl = getEl('rustdeskd_health_text');
	const overviewPane = banner ? banner.closest('[data-tab="general"]') : null;
	const isOverviewActive = !!(overviewPane && overviewPane.getAttribute('data-tab-active') === 'true');

	if (banner && textEl && isOverviewActive) {
		const bannerTone = (tone === 'err') ? 'err' : ((tone === 'warn') ? 'warn' : 'ok');
		activeBannerNotice = { message: message, tone: bannerTone };
		if (activeBannerTimer) {
			clearTimeout(activeBannerTimer);
		}
		banner.className = 'rustdeskd-banner rustdeskd-banner-' + bannerTone;
		textEl.textContent = message;
		activeBannerTimer = setTimeout(() => {
			activeBannerNotice = null;
			activeBannerTimer = null;
			if (typeof updateAllStatusGlobal === 'function') {
				updateAllStatusGlobal();
			}
		}, ttl);
		return;
	}

	// Fallback to lightweight floating toast when user is on another tab (e.g. Backup & Restore)
	let container = document.getElementById('rustdeskd_toast_wrap');
	if (!container) {
		container = E('div', { 'class': 'rustdeskd-toast-wrap', 'id': 'rustdeskd_toast_wrap' });
		document.body.appendChild(container);
	}
	const toast = E('div', { 'class': 'rustdeskd-toast rustdeskd-toast-' + tone }, [
		E('span', {}, message),
		E('button', {
			'class': 'rustdeskd-toast-close',
			'type': 'button',
			'click': () => { if (toast.parentNode) toast.parentNode.removeChild(toast); }
		}, '\u00d7')
	]);
	container.appendChild(toast);
	setTimeout(() => {
		if (toast.parentNode) toast.parentNode.removeChild(toast);
	}, ttl);
}

/*
 * Global view state
 */
let keyExistsGlobal = false;

let updateAllStatusGlobal = null;
let renderedRootGlobal = null;
let cachedVersionInfoGlobal = null;
let lastStatusGlobal = {};
let lastOverviewGlobal = null;
let versionFetchPending = true;
let latestVersionRetries = 0;
let fetchLogsGlobal = null;
let isUpdatingCore = false;
let updatingTargetGlobal = 'all';
let updateRequestInFlight = false;
let updateStatusTimer = null;
let firewallToggleInFlight = false;
let wanFirewallOpenGlobal = false;
let serviceActionInFlight = false;
let hbbsRunningGlobal = false;
let optEnabledHbbsGlobal = null;
let optEnabledHbbrGlobal = null;
let uciSyncInFlight = false;
let activeBannerNotice = null;
let activeBannerTimer = null;

function hasPendingRustdeskdChanges() {
	const st = uci && uci.state;
	if (!st) return false;
	return !!(
		(st.changes && st.changes.rustdeskd && Object.keys(st.changes.rustdeskd).length > 0) ||
		(st.creates && st.creates.rustdeskd && Object.keys(st.creates.rustdeskd).length > 0) ||
		(st.deletes && st.deletes.rustdeskd && Object.keys(st.deletes.rustdeskd).length > 0) ||
		(st.reorder && st.reorder.rustdeskd)
	);
}

function getEffectiveEnableFlags(status) {
	const sections = uci.sections('rustdeskd', 'rustdeskd');
	const uciHbbs = !!(sections && sections.length > 0 && sections[0].enabled == '1');
	const uciHbbr = !!(sections && sections.length > 0 && sections[0].enabled_relay == '1');
	return {
		hbbsEnabled: (status && typeof status.hbbs_enabled === 'boolean') ? status.hbbs_enabled : uciHbbs,
		hbbrEnabled: (status && typeof status.hbbr_enabled === 'boolean') ? status.hbbr_enabled : uciHbbr,
		uciHbbs: uciHbbs,
		uciHbbr: uciHbbr,
		sid: (sections && sections.length > 0) ? sections[0]['.name'] : null
	};
}

function syncConfigEnableFlags() {
	const sections = uci.sections('rustdeskd', 'rustdeskd');
	if (!sections || sections.length === 0) return;
	const sec = sections[0];
	const sid = sec['.name'];
	if (optEnabledHbbsGlobal) {
		const el = optEnabledHbbsGlobal.getUIElement(sid);
		if (el && typeof el.setValue === 'function') {
			el.setValue(sec.enabled == '1' ? '1' : '0');
		}
	}
	if (optEnabledHbbrGlobal) {
		const el = optEnabledHbbrGlobal.getUIElement(sid);
		if (el && typeof el.setValue === 'function') {
			el.setValue(sec.enabled_relay == '1' ? '1' : '0');
		}
	}
}

function setServiceControlButtonsDisabled(disabled) {
	['start_btn', 'stop_btn', 'restart_btn', 'regenerate_key_btn'].forEach((id) => {
		const el = getEl(id);
		if (el) el.disabled = !!disabled;
	});
}

function handleServiceAction(action, ev) {
	if (serviceActionInFlight) {
		return;
	}
	const btn = ev ? ev.currentTarget : null;
	const origText = btn ? btn.textContent : '';
	serviceActionInFlight = true;
	setServiceControlButtonsDisabled(true);
	if (btn) {
		btn.textContent = _('Processing...');
	}

	L.resolveDefault(callServiceAction(action), {}).then((res) => {
		if (res && res.success) {
			uci.unload('rustdeskd');
			return uci.load('rustdeskd').then(() => {
				syncConfigEnableFlags();
			});
		} else {
			const errMsg = (res && (res.error || res.message)) ? (res.error || res.message) : _('Unknown error');
			showToast(_('Failed: ') + errMsg, 'err');
		}
	}).catch((err) => {
		showToast(_('Error: ') + err.message, 'err');
	}).finally(() => {
		serviceActionInFlight = false;
		if (btn) {
			btn.textContent = origText;
		}
		if (typeof updateAllStatusGlobal === 'function') {
			updateAllStatusGlobal();
		}
	});
}

function getEl(id) {
	return document.getElementById(id) || (renderedRootGlobal ? renderedRootGlobal.querySelector('#' + id) : null);
}

function setUpdateButtonState(updating, statusText, isError, target) {
	const hbbsBtn = getEl('update_hbbs_btn');
	const hbbrBtn = getEl('update_hbbr_btn');
	const statusEl = getEl('download_core_status');
	const activeTarget = target || updatingTargetGlobal || 'all';

	[
		{ el: hbbsBtn, name: 'hbbs' },
		{ el: hbbrBtn, name: 'hbbr' }
	].forEach(({ el, name }) => {
		if (!el) return;
		if (updating) {
			el.disabled = true;
			el.textContent = (activeTarget === 'all' || activeTarget === name) ? _('Downloading...') : _('Version Update');
		} else {
			el.disabled = false;
			el.textContent = _('Version Update');
		}
	});

	if (statusEl) {
		if ((updating || isError) && statusText) {
			statusEl.className = 'rustdeskd-note ' + (isError ? 'rustdeskd-note-err' : 'rustdeskd-note-info');
			statusEl.textContent = statusText;
			statusEl.style.display = 'block';
		} else {
			statusEl.textContent = '';
			statusEl.style.display = 'none';
		}
	}
}

function scheduleUpdateStatusPoll() {
	if (updateStatusTimer) return;
	updateStatusTimer = setTimeout(() => {
		updateStatusTimer = null;
		if (!isUpdatingCore || (!getEl('update_hbbs_btn') && !getEl('update_hbbr_btn'))) {
			isUpdatingCore = false;
			return;
		}
		L.resolveDefault(callGetUpdateStatus(), {}).then((res) => {
			handleUpdateStatusResult(res);
		}).catch(() => {
			if (isUpdatingCore) {
				scheduleUpdateStatusPoll();
			}
		});
	}, 1500);
}

function handleUpdateStatusResult(res) {
	if (!res || !res.state) return;

	if (res.target) {
		updatingTargetGlobal = res.target;
	}

	if (res.state === 'running') {
		isUpdatingCore = true;
		setUpdateButtonState(true, res.last_line || _('Downloading...'), false, updatingTargetGlobal);
		scheduleUpdateStatusPoll();
		return;
	}

	if (!isUpdatingCore) {
		return;
	}

	isUpdatingCore = false;
	if (updateStatusTimer) {
		clearTimeout(updateStatusTimer);
		updateStatusTimer = null;
	}

	if (res.state === 'success') {
		setUpdateButtonState(false, '', false, updatingTargetGlobal);
		showToast(_('Core downloaded and installed successfully!'), 'ok');
		versionFetchPending = true;
		latestVersionRetries = 0;
		if (typeof updateAllStatusGlobal === 'function') {
			updateAllStatusGlobal();
		}
	} else if (res.state === 'error') {
		const errorOutput = res.last_line || res.output || _('Unknown error');
		setUpdateButtonState(false, _('Failed to update core: ') + errorOutput, true, updatingTargetGlobal);
		showToast(_('Failed to update core: ') + errorOutput, 'err');
	}
}

function handleUpdateCore(target) {
	if (isUpdatingCore || updateRequestInFlight) {
		return;
	}
	if (!confirm(_('This will download and install the official RustDesk server core. It may take a minute or two. Continue?'))) {
		return;
	}

	const comp = target || 'all';
	updatingTargetGlobal = comp;
	isUpdatingCore = true;
	updateRequestInFlight = true;
	setUpdateButtonState(true, _('Downloading...'), false, comp);

	L.resolveDefault(callUpdateCore(comp), {}).then((res) => {
		updateRequestInFlight = false;
		if (res && res.success) {
			handleUpdateStatusResult({ state: 'running', target: res.target || comp, last_line: '' });
		} else {
			isUpdatingCore = false;
			const errorOutput = (res && res.output) ? res.output : _('Unknown error');
			setUpdateButtonState(false, _('Failed to update core: ') + errorOutput, true, comp);
			showToast(_('Failed to update core: ') + errorOutput, 'err');
		}
	}).catch((e) => {
		updateRequestInFlight = false;
		isUpdatingCore = false;
		setUpdateButtonState(false, _('Failed to execute update: ') + e.message, true, comp);
		showToast(_('Failed to execute update: ') + e.message, 'err');
	});
}

function handleToggleFirewall(ev) {
	if (firewallToggleInFlight) {
		return;
	}
	const btn = ev.currentTarget;
	const targetEnabled = wanFirewallOpenGlobal ? '0' : '1';
	firewallToggleInFlight = true;
	btn.disabled = true;
	btn.textContent = _('Processing...');

	L.resolveDefault(callToggleFirewall(targetEnabled), {}).then((res) => {
		if (res && res.success) {
			wanFirewallOpenGlobal = !!res.wan_firewall_open;
			showToast(wanFirewallOpenGlobal ? _('WAN Open') : _('LAN Only'), wanFirewallOpenGlobal ? 'warn' : 'ok');
		} else {
			const errMsg = (res && res.error) ? res.error : _('Unknown error');
			showToast(_('Failed: ') + errMsg, 'err');
		}
	}).catch((err) => {
		showToast(_('Error: ') + err.message, 'err');
	}).finally(() => {
		firewallToggleInFlight = false;
		if (typeof updateAllStatusGlobal === 'function') {
			updateAllStatusGlobal();
		}
	});
}

function handleCreateBackup(ev) {
	const btn = (ev && ev.currentTarget) ? ev.currentTarget : document.getElementById('download_backup_btn');
	let originalText = '';
	if (btn) {
		originalText = btn.textContent;
		btn.disabled = true;
		btn.textContent = _('Creating Backup...');
	}
	L.resolveDefault(callCreateBackup(), {}).then((res) => {
		if (res && res.success && res.data) {
			const cleanB64 = res.data.replace(/\s+/g, '');
			const a = document.createElement('a');
			a.href = 'data:application/gzip;base64,' + cleanB64;
			a.download = 'rustdesk_backup.tar.gz';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			showToast(_('Backup downloaded successfully'), 'ok');
		} else {
			showToast(_('Failed to create backup'), 'err');
		}
	}).catch((err) => {
		showToast(_('Error: ') + err.message, 'err');
	}).finally(() => {
		if (btn) {
			btn.disabled = false;
			btn.textContent = originalText;
		}
	});
}

return view.extend({
	load() {
		const navEntry = (window.performance && performance.getEntriesByType)
			? performance.getEntriesByType('navigation')[0]
			: null;
		const isReload = !!(navEntry && navEntry.type === 'reload');
		let fromSamePage = false;
		if (document.referrer) {
			try {
				fromSamePage = (new URL(document.referrer).pathname === window.location.pathname);
			} catch (e) {}
		}

		if (!isReload && !fromSamePage) {
			session.setLocalData('tab', null);
		}

		return Promise.all([
			uci.load('rustdeskd'),
			L.resolveDefault(callGetOverview(), null)
		]);
	},

	render(loadData) {
		const initialOverview = (loadData && loadData[1]) ? loadData[1] : null;
		let m, s, o;

		m = new form.Map('rustdeskd', _('Remote Desktop Server'),
			_('Self-hosted remote desktop server configuration.') + ' ' +
			'<a href="https://github.com/rustdesk/rustdesk" target="_blank" rel="noopener">' + _('Client') + '</a>');

		s = m.section(form.TypedSection, 'rustdeskd');
		s.anonymous = true;
		s.addremove = false;

		s.tab('general', _('Overview'));
		s.tab('hbbs', _('ID Server'));
		s.tab('hbbr', _('Relay Server'));
		s.tab('backup', _('Backup & Restore'));
		s.tab('log', _('Log'));

		/* General Tab (Overview Dashboard Pattern) */
		o = s.taboption('general', form.DummyValue, '_custom_status');
		o.render = function() {
			return E('div', { 'class': 'rustdeskd-overview' }, [
				E('style', {}, VIEW_CSS),

				/* Title Box: standalone header region */
				E('div', { 'class': 'rustdeskd-outer-box rustdeskd-title-box', 'id': 'rustdeskd_title_slot' }),

				/* Outer Box 1: Unified Overview White Panel (SecBox style) */
				E('div', { 'class': 'rustdeskd-outer-box', 'id': 'rustdeskd_status_panel' }, [
					E('div', { 'class': 'rustdeskd-header-bar' }, [
						E('div', { 'class': 'rustdeskd-header-left' }, [
							E('h3', {}, _('Service Status'))
						]),
						E('div', { 'class': 'rustdeskd-toolbar' }, [
							E('button', {
								'class': 'btn cbi-button cbi-button-positive',
								'id': 'start_btn',
								'disabled': true,
								'title': _('Start the service'),
								'click': (ev) => handleServiceAction('start', ev)
							}, _('Start Service')),
							E('button', {
								'class': 'btn cbi-button cbi-button-negative',
								'id': 'stop_btn',
								'style': 'display: none;',
								'click': (ev) => handleServiceAction('stop', ev)
							}, _('Stop Service')),
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'id': 'restart_btn',
								'style': 'display: none;',
								'click': (ev) => handleServiceAction('restart', ev)
							}, _('Restart'))
						])
					]),

					/* 4-Column Summary Cards */
					E('div', { 'class': 'rustdeskd-summary-grid' }, [
						E('div', { 'class': 'rustdeskd-card', 'id': 'card_hbbs' }, [
							E('div', { 'class': 'rustdeskd-card-head' }, [
								E('span', { 'class': 'rustdeskd-card-title', 'id': 'card_hbbs_ver' }, '-'),
								E('span', { 'id': 'card_hbbs_dot' }, makeDot('muted', '-'))
							]),
							E('div', { 'class': 'rustdeskd-card-body' }, [
								E('div', { 'class': 'rustdeskd-card-main rustdeskd-card-main-service', 'id': 'card_hbbs_main' }, _('ID Server')),
								E('div', { 'class': 'rustdeskd-card-sub', 'id': 'card_hbbs_sub' }, '-')
							])
						]),
						E('div', { 'class': 'rustdeskd-card', 'id': 'card_hbbr' }, [
							E('div', { 'class': 'rustdeskd-card-head' }, [
								E('span', { 'class': 'rustdeskd-card-title', 'id': 'card_hbbr_ver' }, '-'),
								E('span', { 'id': 'card_hbbr_dot' }, makeDot('muted', '-'))
							]),
							E('div', { 'class': 'rustdeskd-card-body' }, [
								E('div', { 'class': 'rustdeskd-card-main rustdeskd-card-main-service', 'id': 'card_hbbr_main' }, _('Relay Server')),
								E('div', { 'class': 'rustdeskd-card-sub', 'id': 'card_hbbr_sub' }, '-')
							])
						]),
						E('div', { 'class': 'rustdeskd-card', 'id': 'card_peers' }, [
							E('div', { 'class': 'rustdeskd-card-head' }, [
								E('span', { 'class': 'rustdeskd-card-title' }, _('Device Database')),
								E('span', { 'id': 'card_peers_dot' }, makeDot('muted', '-'))
							]),
							E('div', { 'class': 'rustdeskd-card-body' }, [
								E('div', { 'class': 'rustdeskd-card-main', 'id': 'card_peers_main' }, '-'),
								E('div', { 'class': 'rustdeskd-card-sub', 'id': 'card_peers_sub' }, '-')
							])
						]),
						E('div', { 'class': 'rustdeskd-card', 'id': 'card_firewall' }, [
							E('div', { 'class': 'rustdeskd-card-head' }, [
								E('span', { 'class': 'rustdeskd-card-title' }, _('WAN Firewall')),
								E('span', { 'id': 'card_fw_dot' }, makeDot('muted', '-'))
							]),
							E('div', { 'class': 'rustdeskd-card-body' }, [
								E('div', { 'class': 'rustdeskd-card-main', 'id': 'card_fw_main' }, '-'),
								E('div', { 'class': 'rustdeskd-card-sub-row' }, [
									E('div', { 'class': 'rustdeskd-card-sub', 'id': 'card_fw_sub' }, 'TCP/UDP 21116'),
									E('button', {
										'class': 'btn cbi-button cbi-button-action rustdeskd-card-btn',
										'id': 'card_fw_toggle_btn',
										'click': handleToggleFirewall
									}, _('Allow WAN'))
								])
							])
						])
					]),

					/* Dynamic Health / Status Banner */
					E('div', { 'class': 'rustdeskd-banner', 'id': 'rustdeskd_health_banner' }, [
						E('span', { 'id': 'rustdeskd_health_text' }, _('Collecting data...'))
					])
				]),

				/* Outer Box 2: Detached Tab-Header Tables & Public Key Panel */
				E('div', { 'class': 'rustdeskd-outer-box rustdeskd-tables-box' }, [
					E('div', { 'class': 'rustdeskd-panel-group' }, [
						E('div', { 'class': 'rustdeskd-panel-head' }, [
							E('span', {}, _('Component Update')),
							E('span', { 'class': 'rustdeskd-count-pill' }, '2')
						]),
						E('div', { 'class': 'rustdeskd-panel-body' }, [
							E('table', { 'class': 'table', 'id': 'status_table' }, [
								E('tr', { 'class': 'tr table-titles' }, [
									E('th', { 'class': 'th' }, _('Component')),
									E('th', { 'class': 'th' }, _('Service Status')),
									E('th', { 'class': 'th' }, _('Current Version')),
									E('th', { 'class': 'th' }, _('Latest Version')),
									E('th', { 'class': 'th' }, _('Architecture')),
									E('th', { 'class': 'th cbi-section-actions' }, _('Action'))
								]),
								E('tr', { 'class': 'tr', 'id': 'hbbs_row' }, [
									E('td', { 'class': 'td', 'data-title': _('Component') }, _('ID Server')),
									E('td', { 'class': 'td', 'data-title': _('Service Status'), 'id': 'hbbs_status' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Current Version'), 'id': 'core_hbbs_info' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Latest Version'), 'id': 'core_hbbs_latest' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Architecture'), 'id': 'core_arch_badge' }, '-'),
									E('td', { 'class': 'td cbi-section-actions', 'data-title': _('Action') }, [
										E('div', { 'class': 'rustdeskd-actions-wrap' }, [
											E('button', {
												'class': 'btn cbi-button cbi-button-action',
												'id': 'update_hbbs_btn',
												'click': () => handleUpdateCore('hbbs')
											}, _('Version Update'))
										])
									])
								]),
								E('tr', { 'class': 'tr', 'id': 'hbbr_row' }, [
									E('td', { 'class': 'td', 'data-title': _('Component') }, _('Relay Server')),
									E('td', { 'class': 'td', 'data-title': _('Service Status'), 'id': 'hbbr_status' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Current Version'), 'id': 'core_hbbr_info' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Latest Version'), 'id': 'core_hbbr_latest' }, '-'),
									E('td', { 'class': 'td rustdeskd-mono', 'data-title': _('Architecture'), 'id': 'core_arch_badge_hbbr' }, '-'),
									E('td', { 'class': 'td cbi-section-actions', 'data-title': _('Action') }, [
										E('div', { 'class': 'rustdeskd-actions-wrap' }, [
											E('button', {
												'class': 'btn cbi-button cbi-button-action',
												'id': 'update_hbbr_btn',
												'click': () => handleUpdateCore('hbbr')
											}, _('Version Update'))
										])
									])
								])
							]),
							E('div', { 'class': 'rustdeskd-panel-footer' }, [
								E('div', { 'class': 'rustdeskd-panel-footer-info' }, [
									E('span', {}, _('Download and install the official server core binaries for your router architecture.')),
									E('div', {
										'id': 'download_core_status',
										'class': 'rustdeskd-note rustdeskd-note-info',
										'style': 'display: none;'
									})
								])
							])
						])
					]),

					E('div', { 'class': 'rustdeskd-panel-group' }, [
						E('div', { 'class': 'rustdeskd-panel-head' }, [
							E('span', {}, _('Public Key'))
						]),
						E('div', { 'class': 'rustdeskd-panel-body' }, [
							E('div', { 'class': 'rustdeskd-key-row' }, [
								E('div', { 'class': 'rustdeskd-key-code', 'id': 'public_key' }, '-'),
								E('div', { 'class': 'rustdeskd-key-actions' }, [
									E('button', {
										'class': 'btn cbi-button cbi-button-neutral',
										'click': () => {
											const pkEl = getEl('public_key');
											const pk = pkEl ? pkEl.textContent : '';
											if (keyExistsGlobal && pk && pk !== '-') {
												if (navigator.clipboard && navigator.clipboard.writeText) {
													navigator.clipboard.writeText(pk).then(() => {
														showToast(_('Copied to clipboard'), 'ok', 2000);
													});
												} else {
													const ta = document.createElement('textarea');
													ta.value = pk;
													ta.style.position = 'fixed';
													ta.style.opacity = '0';
													document.body.appendChild(ta);
													ta.select();
													try {
														if (document.execCommand('copy')) {
															showToast(_('Copied to clipboard'), 'ok', 2000);
														}
													} catch (e) {}
													document.body.removeChild(ta);
												}
											}
										}
									}, _('Copy')),
									E('button', {
										'class': 'btn cbi-button cbi-button-negative',
										'id': 'regenerate_key_btn',
										'disabled': true,
										'title': _('Start the service first to regenerate keys'),
										'click': (ev) => {
											if (serviceActionInFlight) {
												return;
											}
											if (!hbbsRunningGlobal) {
												showToast(_('Cannot regenerate: Start the ID Server first.'), 'warn');
												return;
											}
											if (!keyExistsGlobal) {
												showToast(_('Cannot regenerate: No public key exists yet.'), 'warn');
												return;
											}
											if (!confirm(_('This will regenerate the key pair and restart the service.') + ' ' + _('All existing clients will need to be reconfigured.') + ' ' + _('Continue?'))) {
												return;
											}
											const btn = ev.currentTarget;
											serviceActionInFlight = true;
											setServiceControlButtonsDisabled(true);
											btn.textContent = _('Regenerating...');

											L.resolveDefault(callRegenerateKey(), {}).then((res) => {
												if (res && res.success) {
													showToast(_('Service started with new key'), 'ok');
												} else {
													const errMsg = (res && (res.error || res.message)) ? (res.error || res.message) : _('Unknown error');
													showToast(_('Key regeneration failed: ') + errMsg, 'err');
												}
											}).catch((err) => {
												showToast(_('Error: ') + err.message, 'err');
											}).finally(() => {
												serviceActionInFlight = false;
												btn.textContent = _('Regenerate Key');
												if (typeof updateAllStatusGlobal === 'function') {
													updateAllStatusGlobal();
												}
											});
										}
									}, _('Regenerate Key'))
								])
							])
						])
					])
				])
			]);
		};

		/*
			Polling and status updates
		*/
		function applyVersionInfo(verInfo = {}, status = {}) {
			let archText = '-';
			if (verInfo.arch) {
				archText = verInfo.arch;
				if (verInfo.target_arch && verInfo.target_arch !== 'unknown') {
					archText += ' (' + verInfo.target_arch + ')';
				}
			}
			const archBadgeEl = getEl('core_arch_badge');
			if (archBadgeEl) archBadgeEl.textContent = archText;
			const archBadgeHbbrEl = getEl('core_arch_badge_hbbr');
			if (archBadgeHbbrEl) archBadgeHbbrEl.textContent = archText;

			const latestVer = verInfo.latest_version || '-';
			const hbbsLatestEl = getEl('core_hbbs_latest');
			if (hbbsLatestEl) hbbsLatestEl.textContent = latestVer;
			const hbbrLatestEl = getEl('core_hbbr_latest');
			if (hbbrLatestEl) hbbrLatestEl.textContent = latestVer;

			const hbbsInstalled = !!(verInfo.hbbs_exists || status.hbbs_exists);
			const hbbrInstalled = !!(verInfo.hbbr_exists || status.hbbr_exists);
			const hbbsVer = cleanVersionText(verInfo.hbbs_version, 'hbbs');
			const hbbrVer = cleanVersionText(verInfo.hbbr_version, 'hbbr');

			const hbbsInfoEl = getEl('core_hbbs_info');
			if (hbbsInfoEl) {
				setNodeContent(hbbsInfoEl, hbbsInstalled
					? makeTag('ok', hbbsVer || _('Installed'))
					: makeTag('err', _('Not Installed')));
			}

			const hbbrInfoEl = getEl('core_hbbr_info');
			if (hbbrInfoEl) {
				setNodeContent(hbbrInfoEl, hbbrInstalled
					? makeTag('ok', hbbrVer || _('Installed'))
					: makeTag('err', _('Not Installed')));
			}

			// Summary Card 1 & 2 top-left version label (service name stays bold & centered in card-main)
			const cardHbbsVer = getEl('card_hbbs_ver');
			if (cardHbbsVer) {
				cardHbbsVer.textContent = hbbsInstalled ? (hbbsVer ? 'v' + hbbsVer : _('Installed')) : _('Not Installed');
			}
			const cardHbbrVer = getEl('card_hbbr_ver');
			if (cardHbbrVer) {
				cardHbbrVer.textContent = hbbrInstalled ? (hbbrVer ? 'v' + hbbrVer : _('Installed')) : _('Not Installed');
			}

			// Per-row update button styling (primary when missing/update available, neutral when up to date)
			if (!isUpdatingCore) {
				const hbbsBtn = getEl('update_hbbs_btn');
				if (hbbsBtn) {
					const hbbsUpToDate = hbbsInstalled && latestVer !== '-' && hbbsVer === latestVer;
					hbbsBtn.className = 'btn cbi-button ' + (hbbsUpToDate ? 'cbi-button-neutral' : 'cbi-button-action');
				}
				const hbbrBtn = getEl('update_hbbr_btn');
				if (hbbrBtn) {
					const hbbrUpToDate = hbbrInstalled && latestVer !== '-' && hbbrVer === latestVer;
					hbbrBtn.className = 'btn cbi-button ' + (hbbrUpToDate ? 'cbi-button-neutral' : 'cbi-button-action');
				}
			}

			if (lastStatusGlobal && typeof lastStatusGlobal.hbbs_exists !== 'undefined') {
				updateHealthBanner(lastStatusGlobal, verInfo);
			}
		}

		function updateHealthBanner(status, verInfo) {
			const banner = getEl('rustdeskd_health_banner');
			const textEl = getEl('rustdeskd_health_text');
			if (!banner || !textEl) return;

			if (activeBannerNotice) {
				banner.className = 'rustdeskd-banner rustdeskd-banner-' + activeBannerNotice.tone;
				textEl.textContent = activeBannerNotice.message;
				return;
			}

			const flags = getEffectiveEnableFlags(status);
			const hbbsEnabled = flags.hbbsEnabled;
			const hbbrEnabled = flags.hbbrEnabled;
			const hbbsRunning = !!status.hbbs_pid;
			const hbbrRunning = !!status.hbbr_pid;
			const hbbsExists = !!status.hbbs_exists;
			const hbbrExists = !!status.hbbr_exists;
			const wanOpen = !!status.wan_firewall_open;
			const peerCount = typeof status.peer_count === 'number' ? status.peer_count : 0;

			const v = verInfo || cachedVersionInfoGlobal || {};
			const hbbsVer = cleanVersionText(v.hbbs_version, 'hbbs');
			const hbbrVer = cleanVersionText(v.hbbr_version, 'hbbr');
			const latestVer = v.latest_version || '';
			const curVer = hbbsVer || hbbrVer || '-';

			// Red: critical issues
			if (!hbbsExists && !hbbrExists) {
				banner.className = 'rustdeskd-banner rustdeskd-banner-err';
				textEl.textContent = _('Critical: Core binaries are not installed. Download them in Component Update below.');
				return;
			}
			if ((hbbsEnabled && !hbbsRunning) || (hbbrEnabled && !hbbrRunning)) {
				const downList = [];
				if (hbbsEnabled && !hbbsRunning) downList.push(_('ID Server'));
				if (hbbrEnabled && !hbbrRunning) downList.push(_('Relay Server'));
				banner.className = 'rustdeskd-banner rustdeskd-banner-err';
				textEl.textContent = _('Service Error: %s enabled in config but not running. Check configuration or logs.').format(downList.join(', '));
				return;
			}
			if (!hbbsRunning && !hbbrRunning) {
				banner.className = 'rustdeskd-banner rustdeskd-banner-err';
				textEl.textContent = _('Service Stopped: Both ID and Relay servers are stopped. Click "Start Service" above to start.');
				return;
			}

			// Orange: running with degraded or attention-needed conditions
			const warnings = [];
			if (hbbsRunning && !hbbrRunning) {
				warnings.push(_('Relay server is not running'));
			} else if (!hbbsRunning && hbbrRunning) {
				warnings.push(_('ID server is not running'));
			}
			if (!wanOpen) {
				warnings.push(_('WAN firewall is closed (LAN only, TCP 21115-21119 / UDP 21116)'));
			}
			if (!keyExistsGlobal) {
				warnings.push(_('Public key not generated yet'));
			}
			if (latestVer && ((hbbsVer && hbbsVer !== latestVer) || (hbbrVer && hbbrVer !== latestVer))) {
				warnings.push(_('Core update available (%s)').format(latestVer));
			}

			if (warnings.length > 0) {
				banner.className = 'rustdeskd-banner rustdeskd-banner-warn';
				textEl.textContent = _('Degraded: Running (%s, %d devices): %s.').format(
					curVer !== '-' ? 'v' + curVer : _('Installed'),
					peerCount,
					warnings.join('; ')
				);
				return;
			}

			// Green: healthy and running normally
			banner.className = 'rustdeskd-banner rustdeskd-banner-ok';
			textEl.textContent = _('Healthy: Running normally (core %s, %d registered terminals).').format(
				curVer !== '-' ? 'v' + curVer : _('Installed'),
				peerCount
			);
		}

		function refreshVersionInfo() {
			const shouldFetchVersion = versionFetchPending || (cachedVersionInfoGlobal && !cachedVersionInfoGlobal.latest_version && latestVersionRetries < 3);
			if (!shouldFetchVersion) {
				if (cachedVersionInfoGlobal) {
					applyVersionInfo(cachedVersionInfoGlobal, lastStatusGlobal);
				}
				return Promise.resolve();
			}

			return L.resolveDefault(callGetVersion(), {}).then((verInfo = {}) => {
				if (verInfo && verInfo.arch) {
					cachedVersionInfoGlobal = verInfo;
					versionFetchPending = false;
					if (!verInfo.latest_version) {
						latestVersionRetries++;
					}
				}
				applyVersionInfo(verInfo, lastStatusGlobal);
			});
		}

		function updatePageTitleBadge(anyRunning) {
			const h2 = (renderedRootGlobal ? renderedRootGlobal.querySelector('h2') : null) || document.querySelector('#maincontent h2');
			if (!h2) return;
			h2.classList.add('rustdeskd-page-title');
			let badge = document.getElementById('rustdeskd_service_badge');
			if (!badge) {
				badge = E('span', { 'id': 'rustdeskd_service_badge' });
				h2.appendChild(badge);
			}
			setNodeContent(badge, anyRunning
				? makeDot('ok', _('Running'))
				: makeDot('err', _('Stopped')));
		}

		function applyOverviewData(overview) {
			if (!overview) return;
			const status = overview.status || {};
			const keyInfo = overview.key_info || {};
			const verInfo = overview.ver_info || {};
			const updateStatus = overview.update_status || null;

			lastStatusGlobal = status;
			lastOverviewGlobal = {
				status: status,
				key_info: keyInfo,
				ver_info: (verInfo && verInfo.arch) ? verInfo : (cachedVersionInfoGlobal || {}),
				update_status: updateStatus
			};
			if (verInfo && verInfo.arch) {
				cachedVersionInfoGlobal = verInfo;
				versionFetchPending = false;
				if (!verInfo.latest_version) {
					latestVersionRetries++;
				}
			}
			if (updateStatus && !updateRequestInFlight) {
				handleUpdateStatusResult(updateStatus);
			}

			applyVersionInfo(verInfo, status);

			const flags = getEffectiveEnableFlags(status);
			const hbbsEnabled = flags.hbbsEnabled;
			const hbbrEnabled = flags.hbbrEnabled;

			// Sync external UCI changes (e.g. CLI or another tab) without overwriting active local edits
			if (!uciSyncInFlight && !serviceActionInFlight && flags.sid &&
				typeof status.hbbs_enabled === 'boolean' && typeof status.hbbr_enabled === 'boolean' &&
				(flags.uciHbbs !== hbbsEnabled || flags.uciHbbr !== hbbrEnabled) &&
				!hasPendingRustdeskdChanges()) {
				const hbbsEl = optEnabledHbbsGlobal ? optEnabledHbbsGlobal.getUIElement(flags.sid) : null;
				const hbbrEl = optEnabledHbbrGlobal ? optEnabledHbbrGlobal.getUIElement(flags.sid) : null;
				const hbbsUntouched = !hbbsEl || (hbbsEl.isChecked() === flags.uciHbbs);
				const hbbrUntouched = !hbbrEl || (hbbrEl.isChecked() === flags.uciHbbr);
				if (hbbsUntouched && hbbrUntouched) {
					uciSyncInFlight = true;
					uci.unload('rustdeskd');
					L.resolveDefault(uci.load('rustdeskd'), null).then(() => {
						syncConfigEnableFlags();
					}).finally(() => {
						uciSyncInFlight = false;
					});
				}
			}

			const hbbsRunning = !!status.hbbs_pid;
			const hbbrRunning = !!status.hbbr_pid;
			hbbsRunningGlobal = hbbsRunning;
			updatePageTitleBadge(hbbsRunning || hbbrRunning);

			// Summary Card 1: HBBS
			setCardTone(getEl('card_hbbs'), hbbsRunning ? 'ok' : (hbbsEnabled ? 'err' : ''));
			setNodeContent(getEl('card_hbbs_dot'), hbbsRunning
				? makeDot('ok', _('Running'))
				: makeDot(hbbsEnabled ? 'err' : 'muted', _('Stopped')));
			const cardHbbsSub = getEl('card_hbbs_sub');
			if (cardHbbsSub) {
				cardHbbsSub.textContent = hbbsRunning
					? ('PID: ' + status.hbbs_pid)
					: (!status.hbbs_exists ? _('Not Installed') : (hbbsEnabled ? _('Enabled') : _('Disabled')));
			}

			// Summary Card 2: HBBR
			setCardTone(getEl('card_hbbr'), hbbrRunning ? 'ok' : (hbbrEnabled ? 'err' : ''));
			setNodeContent(getEl('card_hbbr_dot'), hbbrRunning
				? makeDot('ok', _('Running'))
				: makeDot(hbbrEnabled ? 'err' : 'muted', _('Stopped')));
			const cardHbbrSub = getEl('card_hbbr_sub');
			if (cardHbbrSub) {
				cardHbbrSub.textContent = hbbrRunning
					? ('PID: ' + status.hbbr_pid)
					: (!status.hbbr_exists ? _('Not Installed') : (hbbrEnabled ? _('Enabled') : _('Disabled')));
			}

			// Table cells: HBBS & HBBR status
			setNodeContent(getEl('hbbs_status'), hbbsRunning
				? makeTag('ok', _('Running') + ' (PID: ' + status.hbbs_pid + ')')
				: makeTag('err', _('Stopped')));

			setNodeContent(getEl('hbbr_status'), hbbrRunning
				? makeTag('ok', _('Running') + ' (PID: ' + status.hbbr_pid + ')')
				: makeTag('err', _('Stopped')));

			// Public Key
			keyExistsGlobal = !!(keyInfo.key_exists && keyInfo.public_key);
			const keyEl = getEl('public_key');
			const regenBtn = getEl('regenerate_key_btn');
			if (keyEl) {
				if (keyExistsGlobal) {
					keyEl.textContent = keyInfo.public_key;
				} else {
					setNodeContent(keyEl, E('em', {}, _('Not generated yet')));
				}
			}
			if (regenBtn && !serviceActionInFlight) {
				const canRegen = hbbsRunning && keyExistsGlobal;
				regenBtn.disabled = !canRegen;
				if (!hbbsRunning) {
					regenBtn.title = _('Start the service first to regenerate keys');
				} else if (!keyExistsGlobal) {
					regenBtn.title = _('Cannot regenerate: No public key exists yet.');
				} else {
					regenBtn.title = _('Regenerate the key pair (will restart service)');
				}
			}

			// Summary Card 3: Device Database (Registered Peers)
			const dbExists = !!status.db_exists;
			const peerCount = typeof status.peer_count === 'number' ? status.peer_count : 0;
			setCardTone(getEl('card_peers'), dbExists ? 'info' : '');
			setNodeContent(getEl('card_peers_dot'), dbExists
				? makeDot('ok', _('Normal'))
				: makeDot('muted', _('Uninitialized')));

			const cardPeersMain = getEl('card_peers_main');
			if (cardPeersMain) {
				cardPeersMain.textContent = dbExists ? _('%d Devices').format(peerCount) : '-';
			}
			const cardPeersSub = getEl('card_peers_sub');
			if (cardPeersSub) {
				cardPeersSub.textContent = dbExists ? _('Initialized') : _('Not generated yet');
			}

			// Summary Card 4: WAN Firewall Status
			wanFirewallOpenGlobal = !!status.wan_firewall_open;
			setCardTone(getEl('card_firewall'), wanFirewallOpenGlobal ? 'warn' : 'ok');
			setNodeContent(getEl('card_fw_dot'), wanFirewallOpenGlobal
				? makeDot('warn', _('WAN Open'))
				: makeDot('ok', _('LAN Only')));

			const cardFwMain = getEl('card_fw_main');
			if (cardFwMain) {
				cardFwMain.textContent = wanFirewallOpenGlobal ? '21115-21119' : _('Internal');
			}

			const cardFwBtn = getEl('card_fw_toggle_btn');
			if (cardFwBtn && !firewallToggleInFlight) {
				cardFwBtn.className = 'btn cbi-button rustdeskd-card-btn ' + (wanFirewallOpenGlobal ? 'cbi-button-negative' : 'cbi-button-action');
				cardFwBtn.textContent = wanFirewallOpenGlobal ? _('Close WAN') : _('Allow WAN');
				cardFwBtn.disabled = false;
			}

			// Backup & Restore summary table
			setNodeContent(getEl('backup_key_status'), keyExistsGlobal
				? makeTag('ok', _('Generated'))
				: makeTag('muted', _('Not generated yet')));
			setNodeContent(getEl('backup_peers_status'), dbExists
				? makeTag('info', _('%d Devices').format(peerCount))
				: makeTag('muted', _('Uninitialized')));
			setNodeContent(getEl('backup_cfg_status'), (hbbsEnabled || hbbrEnabled)
				? makeTag('ok', _('Enabled'))
				: makeTag('muted', _('Disabled')));

			// Dynamic Service Control buttons (avoid showing Start + Stop simultaneously)
			const anyBinaryInstalled = !!(status.hbbs_exists || status.hbbr_exists);
			const anyRunning = hbbsRunning || hbbrRunning;
			const startBtn = getEl('start_btn');
			const stopBtn = getEl('stop_btn');
			const restartBtn = getEl('restart_btn');
			if (startBtn) {
				startBtn.style.display = anyRunning ? 'none' : '';
				if (!serviceActionInFlight) {
					startBtn.disabled = !anyBinaryInstalled;
					startBtn.title = anyBinaryInstalled
						? _('Start the service')
						: _('Install ID Server or Relay Server binary first');
				}
			}
			if (stopBtn) {
				stopBtn.style.display = anyRunning ? '' : 'none';
				if (!serviceActionInFlight) {
					stopBtn.disabled = false;
				}
			}
			if (restartBtn) {
				restartBtn.style.display = anyRunning ? '' : 'none';
				if (!serviceActionInFlight) {
					restartBtn.disabled = false;
				}
			}

			updateHealthBanner(status, verInfo);
		}

		function updateAllStatus() {
			return L.resolveDefault(callGetOverview(), null).then((overview) => {
				if (overview) {
					applyOverviewData(overview);
					return;
				}
				return Promise.all([
					L.resolveDefault(callGetStatus(), {}),
					L.resolveDefault(callGetPublicKey(), {}),
					refreshVersionInfo()
				]).then(([status = {}, keyInfo = {}]) => {
					applyOverviewData({
						status: status,
						key_info: keyInfo,
						ver_info: cachedVersionInfoGlobal || {},
						update_status: null
					});
				});
			});
		}

		updateAllStatusGlobal = updateAllStatus;

		/* HBBS Settings */
		o = s.taboption('hbbs', form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;
		optEnabledHbbsGlobal = o;

		o = s.taboption('hbbs', form.Value, 'server_port', _('Listening Port'));
		o.datatype = 'port';
		o.placeholder = CONSTANTS.HBBS_DEFAULT_PORT;
		o.description = _('Default: 21116');

		o = s.taboption('hbbs', form.Value, 'server_key', _('Access Key'));
		o.description = _('Leave blank to use the auto-generated key');
		o.validate = validateKey;

		o = s.taboption('hbbs', form.Value, 'server_mask', _('LAN Subnet Mask'));
		o.description = _('CIDR format, used to detect LAN connections');
		o.placeholder = '192.168.0.0/16';
		o.datatype = 'cidr4';

		o = s.taboption('hbbs', form.DynamicList, 'server_relay_servers', _('Relay Servers'));
		o.placeholder = 'relay.example.com:21117';
		o.description = _('Hostname or host:port, one per entry');
		o.datatype = 'or(host,hostport)';

		o = s.taboption('hbbs', form.DynamicList, 'server_rendezvous_servers', _('Additional ID Servers'));
		o.placeholder = 'id.example.com:21116';
		o.description = _('Hostname or host:port, one per entry');
		o.datatype = 'or(host,hostport)';

		o = s.taboption('hbbs', form.Flag, 'server_env_always_use_relay', _('Force Relay'));
		o.description = _('Route all remote sessions through relay servers');
		o.default = o.disabled;

		o = s.taboption('hbbs', form.Value, 'server_software_url', _('Client Download URL'));
		o.placeholder = 'https://example.com/client';
		o.description = _('Custom download link shown in clients');
		o.validate = validateURL;

		o = s.taboption('hbbs', form.Value, 'server_rmem', _('UDP Receive Buffer'));
		o.datatype = 'uinteger';
		o.placeholder = '0';
		o.description = _('Bytes (0 = system default)');

		o = s.taboption('hbbs', form.Value, 'server_serial', _('Config Serial'));
		o.datatype = 'uinteger';
		o.placeholder = '0';
		o.description = _('Increment to push updated settings to clients');

		o = s.taboption('hbbs', form.ListValue, 'server_env_rust_log', _('Log Level'));
		o.value('', _('Default'));
		o.value('error', _('Error'));
		o.value('warn', _('Warning'));
		o.value('info', _('Info'));
		o.value('debug', _('Debug'));
		o.value('trace', _('Trace'));
		o.default = '';

		/* HBBR Settings */
		o = s.taboption('hbbr', form.Flag, 'enabled_relay', _('Enable'));
		o.rmempty = false;
		optEnabledHbbrGlobal = o;

		o = s.taboption('hbbr', form.Value, 'relay_port', _('Listening Port'));
		o.datatype = 'port';
		o.placeholder = CONSTANTS.HBBR_DEFAULT_PORT;
		o.description = _('Default: 21117');

		o = s.taboption('hbbr', form.Value, 'relay_key', _('Access Key'));
		o.description = _('Leave blank to use the auto-generated key');
		o.validate = validateKey;

		o = s.taboption('hbbr', form.Value, 'relay_env_single_bandwidth', _('Single Connection Bandwidth'));
		o.datatype = 'uinteger';
		o.description = _('Mb/s per connection (leave blank for server default)');
		o.placeholder = '128';

		o = s.taboption('hbbr', form.Value, 'relay_env_total_bandwidth', _('Total Bandwidth Limit'));
		o.datatype = 'uinteger';
		o.description = _('Mb/s across all connections (leave blank for server default)');
		o.placeholder = '1024';

		o = s.taboption('hbbr', form.Value, 'relay_env_limit_speed', _('Downgrade Speed Limit'));
		o.datatype = 'uinteger';
		o.description = _('Mb/s after connection downgrade (leave blank for server default)');
		o.placeholder = '32';

		o = s.taboption('hbbr', form.ListValue, 'relay_env_rust_log', _('Log Level'));
		o.value('', _('Default'));
		o.value('error', _('Error'));
		o.value('warn', _('Warning'));
		o.value('info', _('Info'));
		o.value('debug', _('Debug'));
		o.value('trace', _('Trace'));
		o.default = '';

		o = s.taboption('hbbr', form.Value, 'relay_env_downgrade_threshold', _('Downgrade Threshold'));
		o.validate = validateDowngradeThreshold;
		o.placeholder = '0.66';
		o.description = _('Ratio of single-connection bandwidth (0 to 1, default 0.66)');

		o = s.taboption('hbbr', form.Value, 'relay_env_downgrade_start_check', _('Downgrade Check Delay'));
		o.datatype = 'uinteger';
		o.placeholder = '1800';
		o.description = _('Seconds before evaluating downgrade (default 1800)');

		/* Backup & Restore Tab */
		o = s.taboption('backup', form.DummyValue, '_backup_panel');
		o.render = function() {
			return E('div', { 'class': 'rustdeskd-outer-box rustdeskd-tables-box' }, [
				E('div', { 'class': 'rustdeskd-panel-group' }, [
					E('div', { 'class': 'rustdeskd-panel-head' }, [
						E('span', {}, _('Backup & Restore')),
						E('span', { 'class': 'rustdeskd-count-pill' }, '2')
					]),
					E('div', { 'class': 'rustdeskd-backup-grid' }, [
						E('div', { 'class': 'rustdeskd-backup-card' }, [
							E('div', { 'class': 'rustdeskd-backup-card-head' }, [
								E('span', { 'class': 'rustdeskd-backup-card-title' }, _('Export Backup')),
								makeTag('info', _('Archive'))
							]),
							E('div', { 'class': 'rustdeskd-backup-card-body' },
								_('Export server keys, registered devices, and configuration into a backup archive.')),
							E('div', { 'class': 'rustdeskd-backup-card-foot' }, [
								E('button', {
									'class': 'btn cbi-button cbi-button-action',
									'id': 'download_backup_btn',
									'click': (ev) => {
										ev.preventDefault();
										handleCreateBackup(ev);
									}
								}, _('Download Backup'))
							])
						]),
						E('div', { 'class': 'rustdeskd-backup-card' }, [
							E('div', { 'class': 'rustdeskd-backup-card-head' }, [
								E('span', { 'class': 'rustdeskd-backup-card-title' }, _('Restore Backup')),
								makeTag('warn', _('Overwrite'))
							]),
							E('div', { 'class': 'rustdeskd-backup-card-body' },
								_('Upload a backup archive to restore server data and automatically restart the service.')),
							E('div', { 'class': 'rustdeskd-backup-card-foot' }, [
								E('button', {
									'class': 'btn cbi-button cbi-button-negative',
									'id': 'restore_backup_btn',
									'click': (ev) => {
										ev.preventDefault();
										const restoreBtn = ev.currentTarget;
										const fileInput = document.createElement('input');
										fileInput.type = 'file';
										fileInput.accept = '.tar.gz,.tgz,application/gzip,application/x-gzip';
										fileInput.style.display = 'none';

										fileInput.onchange = function(e) {
											if (!e.target.files || e.target.files.length === 0) return;
											const file = e.target.files[0];

											if (file.size <= 0) {
												showToast(_('Invalid backup file: file is empty.'), 'err');
												return;
											}
											if (file.size > 12 * 1024 * 1024) {
												showToast(_('Backup file is too large (max 12 MB).'), 'err');
												return;
											}
											if (!/\.(tar\.gz|tgz)$/i.test(file.name)) {
												showToast(_('Invalid file format. Please select a .tar.gz or .tgz backup archive.'), 'err');
												return;
											}

											const hdrReader = new FileReader();
											hdrReader.onerror = function() {
												showToast(_('Failed to read selected file.'), 'err');
											};
											hdrReader.onload = function(hdrEvt) {
												const bytes = new Uint8Array(hdrEvt.target.result || new ArrayBuffer(0));
												if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
													showToast(_('Invalid backup archive: file is not a valid gzip archive.'), 'err');
													return;
												}

												if (!confirm(_('This will overwrite your existing server data and restart the service. Are you sure?'))) {
													return;
												}

												const originalText = restoreBtn.textContent;
												restoreBtn.disabled = true;
												restoreBtn.textContent = _('Restoring...');

												const reader = new FileReader();
												reader.onerror = function() {
													restoreBtn.disabled = false;
													restoreBtn.textContent = originalText;
													showToast(_('Failed to read selected file.'), 'err');
												};
												reader.onload = function(evt) {
													let data = evt.target.result;
													const commaIndex = data.indexOf(',');
													if (commaIndex > -1) {
														data = data.substring(commaIndex + 1);
													}
													L.resolveDefault(callRestoreBackup(data), {}).then(function(res) {
														if (res && (res.success || res.code === 0)) {
															showToast(_('Restore successful. Service restarted.'), 'ok');
															uci.unload('rustdeskd');
															uci.load('rustdeskd').then(function() {
																syncConfigEnableFlags();
																if (typeof updateAllStatusGlobal === 'function') {
																	updateAllStatusGlobal();
																}
															});
														} else {
															showToast(_('Restore failed: ') + (res && (res.error || res.stderr) ? (res.error || res.stderr) : _('Unknown error')), 'err');
														}
													}).catch(function(err) {
														showToast(_('Restore request failed: ') + err.message, 'err');
													}).finally(function() {
														restoreBtn.disabled = false;
														restoreBtn.textContent = originalText;
													});
												};
												reader.readAsDataURL(file);
											};
											hdrReader.readAsArrayBuffer(file.slice(0, 2));
										};
										document.body.appendChild(fileInput);
										fileInput.click();
										document.body.removeChild(fileInput);
									}
								}, _('Select Archive...'))
							])
						])
					])
				]),
				E('div', { 'class': 'rustdeskd-panel-group' }, [
					E('div', { 'class': 'rustdeskd-panel-head' }, [
						E('span', {}, _('Backup Contents')),
						E('span', { 'class': 'rustdeskd-count-pill' }, '3')
					]),
					E('div', { 'class': 'rustdeskd-panel-body' }, [
						E('table', { 'class': 'table', 'id': 'backup_contents_table' }, [
							E('tr', { 'class': 'tr table-titles' }, [
								E('th', { 'class': 'th' }, _('Item')),
								E('th', { 'class': 'th' }, _('Status')),
								E('th', { 'class': 'th' }, _('Description'))
							]),
							E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td', 'data-title': _('Item') }, _('Access Key')),
								E('td', { 'class': 'td', 'data-title': _('Status'), 'id': 'backup_key_status' }, '-'),
								E('td', { 'class': 'td', 'data-title': _('Description') }, _('Encryption key pair for client authentication'))
							]),
							E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td', 'data-title': _('Item') }, _('Device Records')),
								E('td', { 'class': 'td', 'data-title': _('Status'), 'id': 'backup_peers_status' }, '-'),
								E('td', { 'class': 'td', 'data-title': _('Description') }, _('Registered remote terminals and peer list'))
							]),
							E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td', 'data-title': _('Item') }, _('Service Config')),
								E('td', { 'class': 'td', 'data-title': _('Status'), 'id': 'backup_cfg_status' }, '-'),
								E('td', { 'class': 'td', 'data-title': _('Description') }, _('ID server and relay server parameters'))
							])
						])
					])
				])
			]);
		};

		/* Log Tab (logread.js spec) */
		o = s.taboption('log', form.DummyValue, '_syslog');
		o.render = function() {
			let rawLogLines = [];

			const logCountPill = E('span', { 'class': 'rustdeskd-count-pill', 'id': 'log_count_pill' }, '0');

			const levelSelect = E('select', { 'id': 'log_level_filter' }, [
				E('option', { 'value': '' }, _('Default')),
				E('option', { 'value': 'error' }, _('Error')),
				E('option', { 'value': 'warn' }, _('Warning')),
				E('option', { 'value': 'info' }, _('Info')),
				E('option', { 'value': 'debug' }, _('Debug')),
				E('option', { 'value': 'trace' }, _('Trace'))
			]);

			const searchInput = E('input', {
				'type': 'search',
				'id': 'log_search_input',
				'placeholder': _('Search logs...')
			});

			const logTextarea = E('textarea', {
				'id': 'rustdesk_syslog',
				'readonly': 'readonly'
			}, _('Collecting data...'));

			function matchLogLevel(line, level) {
				if (!level) return true;
				const tagEnd = line.indexOf(']: ');
				const header = tagEnd >= 0 ? line.slice(0, tagEnd) : '';
				const body = tagEnd >= 0 ? line.slice(tagEnd + 3) : line;

				if (level === 'error') return /\berror\b/i.test(body) || /\.err\b/i.test(header);
				if (level === 'warn') return /\bwarn(?:ing)?\b/i.test(body) || /\.warn\b/i.test(header);
				if (level === 'info') return /\binfo\b/i.test(body);
				if (level === 'debug') return /\bdebug\b/i.test(body) || /\.debug\b/i.test(header);
				if (level === 'trace') return /\btrace\b/i.test(body);
				return true;
			}

			function renderFilteredLogs(forceStickBottom) {
				const level = levelSelect.value;
				const kw = (searchInput.value || '').trim().toLowerCase();
				const isAtBottom = forceStickBottom || (logTextarea.scrollHeight - logTextarea.clientHeight <= logTextarea.scrollTop + 24);

				const filtered = rawLogLines.filter((line) => {
					if (!matchLogLevel(line, level)) return false;
					if (kw && !line.toLowerCase().includes(kw)) return false;
					return true;
				});

				logCountPill.textContent = String(filtered.length);
				const text = filtered.join('\n') || _('No log entries found.');
				if (text !== logTextarea.value) {
					logTextarea.value = text;
					if (isAtBottom) {
						logTextarea.scrollTop = logTextarea.scrollHeight;
					}
				}
			}

			function isLogTabActive() {
				if (!logTextarea) return false;
				const pane = logTextarea.closest('[data-tab="log"]');
				return !!(pane && pane.getAttribute('data-tab-active') === 'true');
			}

			function fetchLogs(force) {
				if (!force && !isLogTabActive()) {
					return Promise.resolve();
				}
				return fs.exec_direct('/sbin/logread', ['-e', 'rustdesk']).then((res) => {
					let lines = res ? res.trim().split(/\r?\n/).filter((l) => l.length > 0) : [];
					if (lines.length > 500) {
						lines = lines.slice(-500);
					}
					rawLogLines = lines;
					renderFilteredLogs(false);
				}).catch((err) => {
					if (logTextarea) {
						logTextarea.value = _('Failed to load log data: ') + err.message;
					}
				});
			}

			levelSelect.addEventListener('change', () => renderFilteredLogs(false));
			searchInput.addEventListener('input', () => renderFilteredLogs(false));

			fetchLogsGlobal = fetchLogs;
			poll.add(() => fetchLogs(false), CONSTANTS.POLL_INTERVAL);

			return E('div', { 'class': 'rustdeskd-outer-box' }, [
				E('div', { 'class': 'rustdeskd-log-panel' }, [
					E('div', { 'class': 'rustdeskd-log-head' }, [
						E('div', { 'class': 'rustdeskd-log-title' }, [
							E('span', {}, _('Server Log')),
							logCountPill
						]),
						E('div', { 'class': 'rustdeskd-log-toolbar' }, [
							levelSelect,
							searchInput,
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': (ev) => {
									ev.preventDefault();
									fetchLogs(true);
								}
							}, _('Refresh')),
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': (ev) => {
									ev.preventDefault();
									logTextarea.scrollTop = 0;
								}
							}, _('Scroll to top')),
							E('button', {
								'class': 'btn cbi-button cbi-button-action',
								'click': (ev) => {
									ev.preventDefault();
									logTextarea.scrollTop = logTextarea.scrollHeight;
								}
							}, _('Scroll to bottom'))
						])
					]),
					E('div', { 'class': 'rustdeskd-log-body' }, [
						logTextarea
					])
				])
			]);
		};

		function syncPageActionsVisibility(node, tabName) {
			const actions = node.querySelector('.cbi-page-actions');
			if (!actions) return;
			const isConfigTab = (tabName === 'hbbs' || tabName === 'hbbr');
			actions.style.display = isConfigTab ? '' : 'none';
		}

		function enhanceMap(node) {
			if (!node) return node;
			renderedRootGlobal = node;

			/* Move h2 + description inside Overview card so the tab bar sits at the very top while keeping menu.nextElementSibling === group intact for LuCI ui.tabs */
			const h2 = node.querySelector('h2');
			const descr = node.querySelector('.cbi-map-descr');
			const titleSlot = node.querySelector('#rustdeskd_title_slot');

			if (titleSlot) {
				if (h2 && h2.parentNode !== titleSlot) {
					h2.classList.add('rustdeskd-page-title');
					titleSlot.appendChild(h2);
				}
				if (descr && descr.parentNode !== titleSlot) {
					descr.classList.add('rustdeskd-page-descr');
					titleSlot.appendChild(descr);
				}
			}

			const tabGroups = {
				hbbs: [
					{
						title: _('Basic & Network'),
						desc: _('Configure listening port, access key, and LAN subnet matching.'),
						fields: ['enabled', 'server_port', 'server_key', 'server_mask']
					},
					{
						title: _('Relay & Cluster'),
						desc: _('Specify relay servers, fallback ID servers, and relay routing policy.'),
						fields: ['server_relay_servers', 'server_rendezvous_servers', 'server_env_always_use_relay']
					},
					{
						title: _('Client & Runtime'),
						desc: _('Configure client download URL, UDP buffer, config serial, and log level.'),
						fields: ['server_software_url', 'server_rmem', 'server_serial', 'server_env_rust_log']
					}
				],
				hbbr: [
					{
						title: _('Basic Settings'),
						desc: _('Configure relay listening port and access key.'),
						fields: ['enabled_relay', 'relay_port', 'relay_key']
					},
					{
						title: _('Bandwidth & Logging'),
						desc: _('Control per-connection speed, bandwidth caps, and log verbosity.'),
						fields: ['relay_env_single_bandwidth', 'relay_env_total_bandwidth', 'relay_env_limit_speed', 'relay_env_rust_log']
					},
					{
						title: _('Connection Downgrade'),
						desc: _('Set thresholds for automatic bitrate downgrade on congested links.'),
						fields: ['relay_env_downgrade_threshold', 'relay_env_downgrade_start_check']
					}
				]
			};

			Object.keys(tabGroups).forEach((id) => {
				const pane = node.querySelector('div[data-tab="' + id + '"]');
				if (!pane || pane.querySelector('.rustdeskd-tab-grouped')) return;

				const rows = Array.from(pane.children).filter((el) => el.classList && el.classList.contains('cbi-value'));
				if (rows.length === 0) return;

				const rowByField = {};
				const unmatched = [];
				rows.forEach((row) => {
					const name = row.getAttribute('data-name') || '';
					if (name) {
						rowByField[name] = row;
					} else {
						unmatched.push(row);
					}
				});

				const used = new Set();
				const groupedWrap = E('div', { 'class': 'rustdeskd-tab-grouped' });
				const groups = tabGroups[id];

				groups.forEach((g, idx) => {
					const body = E('div', { 'class': 'rustdeskd-form-card-body' });
					g.fields.forEach((fname) => {
						if (rowByField[fname]) {
							body.appendChild(rowByField[fname]);
							used.add(fname);
						}
					});
					if (idx === groups.length - 1) {
						rows.forEach((row) => {
							const name = row.getAttribute('data-name') || '';
							if (name && !used.has(name)) {
								body.appendChild(row);
							}
						});
						unmatched.forEach((row) => body.appendChild(row));
					}
					if (body.childNodes.length > 0) {
						groupedWrap.appendChild(E('div', { 'class': 'rustdeskd-form-card' }, [
							E('div', { 'class': 'rustdeskd-form-card-head' }, [
								E('div', { 'class': 'rustdeskd-form-card-title' }, g.title),
								g.desc ? E('div', { 'class': 'rustdeskd-form-card-desc' }, g.desc) : null
							]),
							body
						]));
					}
				});

				pane.appendChild(E('div', { 'class': 'rustdeskd-outer-box' }, [groupedWrap]));
			});

			if (!node.dataset.rustdeskdTabBound) {
				node.dataset.rustdeskdTabBound = '1';
				node.addEventListener('cbi-tab-active', (ev) => {
					const tabName = ev.detail && ev.detail.tab;
					if (tabName) {
						syncPageActionsVisibility(node, tabName);
						if (tabName === 'log' && typeof fetchLogsGlobal === 'function') {
							setTimeout(() => fetchLogsGlobal(false), 50);
						}
					}
				}, true);
			}

			const activePane = node.querySelector('[data-tab][data-tab-active="true"]');
			syncPageActionsVisibility(node, activePane ? activePane.getAttribute('data-tab') : 'general');

			/* Hydrate overview synchronously from load() / latest data so first paint has zero '-' flicker */
			if (lastOverviewGlobal || initialOverview) {
				applyOverviewData(lastOverviewGlobal || initialOverview);
			}

			return node;
		}

		const origRenderContents = m.renderContents.bind(m);
		m.renderContents = function() {
			return origRenderContents().then(enhanceMap);
		};

		return m.render().then((node) => {
			let skipFirstPoll = !!initialOverview;
			poll.add(() => {
				if (skipFirstPoll) {
					skipFirstPoll = false;
					return Promise.resolve();
				}
				return updateAllStatus();
			}, CONSTANTS.POLL_INTERVAL);
			return node;
		});
	}
});
