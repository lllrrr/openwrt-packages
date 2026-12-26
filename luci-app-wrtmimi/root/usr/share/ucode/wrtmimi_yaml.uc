'use strict';
/*
 * Minimal YAML mapping reader for mihomo configurations.
 *
 * OpenWrt's ucode carries no YAML parser, and the panel only needs to read
 * a handful of top-level sections out of a profile (mixed-port, tun, dns,
 * external-controller, ...) to render the overview. Subscriptions in the
 * wild are Clash YAML, so guessing from text would misread block scalars,
 * flow mappings and quoted values. This module parses the subset of YAML
 * that mihomo configs actually use into plain ucode objects:
 *
 *   - block mappings and block sequences (indentation based)
 *   - flow mappings { a: 1 } and flow sequences [ a, b ]
 *   - plain, single-quoted and double-quoted scalars
 *   - block scalars (| and >) collapsed to a single string
 *   - comments, blank lines and document markers (--- / ...)
 *
 * Anchors, aliases, tags and multi-document streams are not interpreted;
 * they simply fail the parse, and callers treat that as "unknown config"
 * instead of rendering a wrong summary.
 */

function stripComment(s) {
	let out = '';
	let quote = '';
	let esc = false;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (quote != '') {
			out += c;
			if (esc) esc = false;
			else if (c == '\\' && quote == '"') esc = true;
			else if (c == quote) quote = '';
			continue;
		}
		if (c == '"' || c == "'") {
			quote = c;
			out += c;
			continue;
		}
		if (c == '#' && (i == 0 || substr(s, i - 1, 1) == ' ' || substr(s, i - 1, 1) == '\t'))
			break;
		out += c;
	}
	return out;
}

function indentOf(s) {
	let n = 0;
	while (n < length(s) && substr(s, n, 1) == ' ') n++;
	return n;
}

function unquote(s) {
	s = trim(s);
	if (length(s) < 2) return s;
	let first = substr(s, 0, 1);
	let last = substr(s, length(s) - 1, 1);
	if (first == '"' && last == '"') {
		let body = substr(s, 1, length(s) - 2);
		body = replace(body, /\\"/g, '"');
		body = replace(body, /\\n/g, '\n');
		body = replace(body, /\\t/g, '\t');
		body = replace(body, /\\\\/g, '\\');
		return body;
	}
	if (first == "'" && last == "'")
		return replace(substr(s, 1, length(s) - 2), /''/g, "'");
	return s;
}

function scalar(s) {
	s = trim(stripComment(s));
	if (s == '') return null;
	if (s == '~' || s == 'null' || s == 'Null' || s == 'NULL') return null;
	if (s == 'true' || s == 'True' || s == 'TRUE') return true;
	if (s == 'false' || s == 'False' || s == 'FALSE') return false;
	if (match(s, /^-?[0-9]+$/)) return int(s);
	return unquote(s);
}

/* Split "a, b, c" on top-level commas, respecting nested brackets/quotes. */
function splitFlow(body) {
	let parts = [];
	let cur = '';
	let depth = 0;
	let quote = '';
	for (let i = 0; i < length(body); i++) {
		let c = substr(body, i, 1);
		if (quote != '') {
			cur += c;
			if (c == quote && substr(body, i - 1, 1) != '\\') quote = '';
			continue;
		}
		if (c == '"' || c == "'") { quote = c; cur += c; continue; }
		if (c == '[' || c == '{') depth++;
		if (c == ']' || c == '}') depth--;
		if (c == ',' && depth == 0) { push(parts, trim(cur)); cur = ''; continue; }
		cur += c;
	}
	if (trim(cur) != '') push(parts, trim(cur));
	return parts;
}

/* Find the index of the colon separating key and value in a block line.
 * A mapping colon must be followed by a space or the end of the line; this
 * keeps plain scalars such as "any:53" or "https://host/path" intact. */
function keyColon(s) {
	let quote = '';
	let depth = 0;
	for (let i = 0; i < length(s); i++) {
		let c = substr(s, i, 1);
		if (quote != '') {
			if (c == quote && substr(s, i - 1, 1) != '\\') quote = '';
			continue;
		}
		if (c == '"' || c == "'") { quote = c; continue; }
		if (c == '[' || c == '{') depth++;
		if (c == ']' || c == '}') depth--;
		if (c == ':' && depth == 0 &&
		    (i + 1 >= length(s) || substr(s, i + 1, 1) == ' ' || substr(s, i + 1, 1) == '\t'))
			return i;
	}
	return -1;
}

function parseFlow(s) {
	s = trim(s);
	if (s == '') return null;
	if (substr(s, 0, 1) == '[') {
		let inner = substr(s, 1, length(s) - 2);
		let out = [];
		for (let p in splitFlow(inner)) push(out, parseFlow(p));
		return out;
	}
	if (substr(s, 0, 1) == '{') {
		let inner = substr(s, 1, length(s) - 2);
		let out = {};
		for (let p in splitFlow(inner)) {
			let c = keyColon(p);
			if (c < 0) out[unquote(p)] = null;
			else out[unquote(trim(substr(p, 0, c)))] = parseFlow(substr(p, c + 1));
		}
		return out;
	}
	return scalar(s);
}

/* Skip indentation-aware block scalar bodies; return the text collapsed. */
function readBlockScalar(lines, start, parentIndent) {
	let body = [];
	let i = start;
	while (i < length(lines)) {
		let raw = lines[i];
		if (trim(raw) == '') { push(body, ''); i++; continue; }
		if (indentOf(raw) <= parentIndent) break;
		push(body, trim(raw));
		i++;
	}
	while (length(body) > 0 && body[length(body) - 1] == '') pop(body);
	return { value: join(' ', body), next: i };
}

/*
 * ucode resolves identifiers at compile time and does not hoist function
 * declarations, so the mutually recursive block parsers are bound to
 * variables first and assigned afterwards.
 */
let parseBlock, parseSeq, parseMap;

parseBlock = function(lines, pos, indent) {
	while (pos < length(lines)) {
		let t = trim(stripComment(lines[pos]));
		if (t != '') break;
		pos++;
	}
	if (pos >= length(lines)) return { value: null, next: pos };
	if (substr(trim(stripComment(lines[pos])), 0, 1) == '-')
		return parseSeq(lines, pos, indent);
	return parseMap(lines, pos, indent);
};

parseSeq = function(lines, pos, indent) {
	let out = [];
	let i = pos;
	while (i < length(lines)) {
		let raw = lines[i];
		let t = trim(stripComment(raw));
		if (t == '') { i++; continue; }
		let ind = indentOf(raw);
		if (ind < indent) break;
		if (substr(t, 0, 1) != '-') break;
		let rest = trim(substr(t, 1));
		if (rest == '') {
			let sub = parseBlock(lines, i + 1, ind + 1);
			push(out, sub.value);
			i = sub.next;
			continue;
		}
		/* "- key: value" starts an inline mapping item. */
		let c = keyColon(rest);
		if (c >= 0 && substr(rest, 0, 1) != '{' && substr(rest, 0, 1) != '[') {
			let item = {};
			item[unquote(trim(substr(rest, 0, c)))] = scalar(substr(rest, c + 1));
			i++;
			/* Continuation keys of this item sit indented under the dash. */
			let more = parseMap(lines, i, ind + 2);
			if (type(more.value) == 'object') {
				for (let k, v in more.value) item[k] = v;
			}
			i = more.next;
			push(out, item);
			continue;
		}
		push(out, parseFlow(rest));
		i++;
	}
	return { value: out, next: i };
};

parseMap = function(lines, pos, indent) {
	let out = {};
	let i = pos;
	while (i < length(lines)) {
		let raw = lines[i];
		let t = trim(stripComment(raw));
		if (t == '') { i++; continue; }
		let ind = indentOf(raw);
		if (ind < indent) break;
		if (substr(t, 0, 3) == '---' || substr(t, 0, 3) == '...') { i++; continue; }
		if (substr(t, 0, 1) == '-') break;

		let c = keyColon(t);
		if (c < 0) { i++; continue; }
		let key = unquote(trim(substr(t, 0, c)));
		let rest = trim(substr(t, c + 1));
		i++;

		if (rest == '' || substr(rest, 0, 1) == '#') {
			/* Nested block: either deeper indented or (for sequences) the
			 * same indent with a leading dash. */
			let j = i;
			while (j < length(lines)) {
				let jt0 = trim(stripComment(lines[j]));
				if (jt0 != '') break;
				j++;
			}
			if (j < length(lines)) {
				let jind = indentOf(lines[j]);
				let jt = trim(stripComment(lines[j]));
				if (jind > ind || (jind == ind && substr(jt, 0, 1) == '-')) {
					let sub = parseBlock(lines, j, jind);
					out[key] = sub.value;
					i = sub.next;
					continue;
				}
			}
			out[key] = null;
			continue;
		}

		if (substr(rest, 0, 1) == '|' || substr(rest, 0, 1) == '>') {
			let blk = readBlockScalar(lines, i, ind);
			out[key] = blk.value;
			i = blk.next;
			continue;
		}

		out[key] = parseFlow(rest);
	}
	return { value: out, next: i };
};

function parseYaml(text) {
	if (type(text) != 'string' || trim(text) == '') return null;
	/* Expand tabs so indentation is comparable; mihomo itself rejects tabs. */
	text = replace(text, /\r\n/g, '\n');
	text = replace(text, /\r/g, '\n');
	let lines = split(text, '\n');
	let res = parseMap(lines, 0, 0);
	if (type(res.value) != 'object') return null;
	return res.value;
}

return { parse: parseYaml };
