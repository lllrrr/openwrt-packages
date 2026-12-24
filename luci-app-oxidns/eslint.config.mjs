// ESLint flat config for the vendored LuCI browser modules.
// These scripts run directly in LuCI's loader (no bundler, no npm runtime deps)
// and use ES5-ish syntax with LuCI-injected globals. Each file's `'require X as Y'`
// directives are parsed to declare its real module globals, so `no-undef` still
// catches typos instead of being silenced by a blanket global list.
import fs from 'node:fs';
import path from 'node:path';

const VIEW_DIR = 'htdocs/luci-static/resources/view/oxidns';

function walk(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const p = path.join(dir, entry.name);
		return entry.isDirectory() ? walk(p) : p.endsWith('.js') ? [ p ] : [];
	});
}

function luciGlobals(file) {
	const globals = {};
	const src = fs.readFileSync(file, 'utf8');
	for (const m of src.matchAll(/^\s*'require\s+([^']+?)(?:\s+as\s+([A-Za-z_$][\w$]*))?';/gm)) {
		const name = m[2] || m[1].split('.').pop();
		if (/^[A-Za-z_$][\w$]*$/.test(name))
			globals[name] = 'readonly';
	}
	return globals;
}

const base = {
	files: [ `${VIEW_DIR}/**/*.js` ],
	languageOptions: {
		ecmaVersion: 2020,
		sourceType: 'script',
		// LuCI loads each view as a factory function body, so top-level
		// `return baseclass.extend({...})` is valid at runtime.
		parserOptions: { ecmaFeatures: { globalReturn: true } },
		globals: {
			E: 'readonly', _: 'readonly', L: 'readonly', 'L.url': 'readonly',
			baseclass: 'readonly', rpc: 'readonly', ui: 'readonly', DOM: 'readonly',
			ace: 'readonly',
			FS: 'readonly', poll: 'readonly', request: 'readonly',
			window: 'readonly', document: 'readonly', navigator: 'readonly',
			console: 'readonly', Promise: 'readonly', CustomEvent: 'readonly',
			MutationObserver: 'readonly', Event: 'readonly', MouseEvent: 'readonly',
			KeyboardEvent: 'readonly', FormData: 'readonly', Blob: 'readonly',
			URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly',
			setInterval: 'readonly', clearInterval: 'readonly',
			encodeURIComponent: 'readonly', decodeURIComponent: 'readonly',
			parseInt: 'readonly', parseFloat: 'readonly', isNaN: 'readonly',
			Node: 'readonly', Element: 'readonly', HTMLElement: 'readonly'
		}
	},
	rules: {
		'no-undef': 'error',
		'no-dupe-args': 'error',
		'no-dupe-keys': 'error',
		'no-duplicate-case': 'error',
		'no-empty-character-class': 'error',
		'no-ex-assign': 'error',
		'no-func-assign': 'error',
		'no-invalid-regexp': 'error',
		'no-irregular-whitespace': 'error',
		'no-obj-calls': 'error',
		'no-sparse-arrays': 'error',
		'no-unexpected-multiline': 'error',
		'no-unreachable': 'error',
		'use-isnan': 'error',
		'valid-typeof': 'error',
		'no-const-assign': 'error',
		'no-dupe-class-members': 'error',
		// ES5-ish LuCI code reuses `var i` across loops in the same function.
		'no-redeclare': 'off',
		'no-unused-vars': [ 'error', {
			'args': 'none', 'caughtErrors': 'none', 'varsIgnorePattern': '^_'
		} ]
	}
};

export default [ base, ...walk(VIEW_DIR).map((f) => ({
	files: [ f ],
	languageOptions: { globals: luciGlobals(f) }
})) ];
