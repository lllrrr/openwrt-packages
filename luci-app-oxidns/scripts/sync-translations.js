#!/usr/bin/env node
// Remove the translation entries that the code no longer uses.
//
// The LuCI front end is translated through gettext, and check.sh compares the
// msgids in po/templates/oxidns.pot and po/zh_Hans/oxidns.po against the
// _() calls in the sources. When a page is removed, its strings stay in the
// catalogue and the check reports them as stale.
//
// This script drops the stale entries from both files. It never touches an
// entry that is still in use, and it never adds one: a new string is a
// translation task, not something to invent here.
//
// The file header (the leading "msgid \"\"" block with the gettext metadata)
// is always kept: it is not a translatable string, and a catalogue without it
// is not a valid .po file.
//
// Usage: node sync-translations.js [--dry-run]
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VIEW_DIR = path.join(ROOT, 'htdocs/luci-static/resources/view/oxidns');
const MENU_FILE = path.join(ROOT, 'root/usr/share/luci/menu.d/luci-app-oxidns.json');
const POT_FILE = path.join(ROOT, 'po/templates/oxidns.pot');
const PO_FILE = path.join(ROOT, 'po/zh_Hans/oxidns.po');

// The same sources check.sh reads.
function sourceFiles() {
	const files = [];
	for (const name of fs.readdirSync(VIEW_DIR)) {
		if (name.endsWith('.js'))
			files.push(path.join(VIEW_DIR, name));
	}
	const partsDir = path.join(VIEW_DIR, 'parts');
	for (const name of fs.readdirSync(partsDir)) {
		if (name.endsWith('.js'))
			files.push(path.join(partsDir, name));
	}
	return files;
}

function collectRequired() {
	const required = new Set();
	const re = /_\(\s*(['"])((?:\\.|[^\\])*?)\1\s*\)/g;
	for (const file of sourceFiles()) {
		const source = fs.readFileSync(file, 'utf8');
		let match;
		while ((match = re.exec(source)))
			required.add(Function(`return ${match[1]}${match[2]}${match[1]}`)());
	}
	const menu = JSON.parse(fs.readFileSync(MENU_FILE, 'utf8'));
	for (const entry of Object.values(menu)) {
		if (entry.title)
			required.add(entry.title);
	}
	return required;
}

// Split the catalogue into the header block and the entries, keeping the exact
// text of each so a rebuild does not reformat what stays.
function parsePo(text) {
	const lines = text.split('\n');
	const blocks = [];
	let current = null;

	for (const line of lines) {
		if (line.startsWith('msgid ')) {
			current = { lines: [line], msgid: null };
			blocks.push(current);
			continue;
		}
		if (!current) {
			// Text before the first msgid: a comment block.
			if (!blocks.length) {
				blocks.push({ lines: [line], msgid: null, preamble: true });
				continue;
			}
			current.lines.push(line);
			continue;
		}
		current.lines.push(line);
	}

	// The first block is the header: its msgid is the empty string.
	const header = blocks.length ? blocks.shift() : null;
	for (const block of blocks) {
		const literal = /^msgid "((?:\\.|[^\\])*)"$/.exec(block.lines[0]);
		if (literal) {
			// PO stores a C-style escaped literal while collectRequired() returns
			// decoded JS strings. Decode with the same JSON.parse rule check.sh
			// uses, or any msgid containing \" or \\ would look stale and be dropped.
			try {
				block.msgid = JSON.parse(`"${literal[1]}"`);
			}
			catch (e) {
				// Leave unparseable entries untouched (fail-safe: keep, never drop).
				block.msgid = null;
			}
		}
	}
	return { header, entries: blocks };
}

function stripStale(file, required, dryRun) {
	const text = fs.readFileSync(file, 'utf8');
	const { header, entries } = parsePo(text);
	const kept = entries.filter((entry) => entry.msgid === null || required.has(entry.msgid));
	const dropped = entries.length - kept.length;
	if (!dryRun) {
		const parts = [];
		if (header)
			parts.push(header.lines.join('\n'));
		for (const entry of kept)
			parts.push(entry.lines.join('\n'));
		fs.writeFileSync(file, parts.join('\n'), 'utf8');
	}
	console.log(`${path.basename(file)}: ${dropped} stale entr${dropped === 1 ? 'y' : 'ies'} removed`);
	return dropped;
}

function main() {
	const dryRun = process.argv.includes('--dry-run');
	const required = collectRequired();
	console.log(`required msgids: ${required.size}`);
	let dropped = 0;
	for (const file of [POT_FILE, PO_FILE])
		dropped += stripStale(file, required, dryRun);
	if (!dryRun && dropped === 0)
		console.log('nothing to do');
}

module.exports = { parsePo, collectRequired, stripStale };

if (require.main === module)
	main();
