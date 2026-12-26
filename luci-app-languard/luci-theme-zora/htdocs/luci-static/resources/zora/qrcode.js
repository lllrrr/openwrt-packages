// QR Code Generator for JavaScript — ISO/IEC 18004 Byte/UTF-8, Versions 1-40, SVG-only.
// Replaces vendored Kazuhiko Arase qrcode-generator (MIT); lossless matrix & API parity.
/* eslint-disable */
var qrcode = (function() {
	'use strict';

	var EC_BITS = { L: 1, M: 0, Q: 3, H: 2 };
	var EC_IDX  = { L: 0, M: 1, Q: 2, H: 3 };

	// GF(256) tables for Reed-Solomon (primitive polynomial 0x11d)
	var EXP = new Array(256), LOG = new Array(256), RS_POLY = {};
	for (var i = 0; i < 8; i++) EXP[i] = 1 << i;
	for (var i = 8; i < 256; i++) EXP[i] = EXP[i - 4] ^ EXP[i - 5] ^ EXP[i - 6] ^ EXP[i - 8];
	for (var i = 0; i < 255; i++) LOG[EXP[i]] = i;

	function gexp(n) { while (n < 0) n += 255; while (n >= 256) n -= 255; return EXP[n]; }

	function polyMul(a, b) {
		var out = new Array(a.length + b.length - 1), i, j;
		for (i = 0; i < out.length; i++) out[i] = 0;
		for (i = 0; i < a.length; i++) if (a[i]) {
			var la = LOG[a[i]];
			for (j = 0; j < b.length; j++) if (b[j]) out[i + j] ^= gexp(la + LOG[b[j]]);
		}
		return out;
	}

	function polyMod(a, b) {
		var r = a.slice(), bl = b.length, i, j;
		for (i = 0; i <= r.length - bl; i++) if (r[i]) {
			var ratio = LOG[r[i]] - LOG[b[0]];
			for (j = 0; j < bl; j++) if (b[j]) r[i + j] ^= gexp(LOG[b[j]] + ratio);
		}
		return r.slice(r.length - bl + 1);
	}

	function getRsPoly(ecLen) {
		if (!RS_POLY[ecLen]) {
			var p = [1];
			for (var i = 0; i < ecLen; i++) p = polyMul(p, [1, gexp(i)]);
			RS_POLY[ecLen] = p;
		}
		return RS_POLY[ecLen];
	}

	function bchBits(d) { var n = 0; while (d) { n++; d >>>= 1; } return n; }
	function bchEncode(val, shift, poly) {
		var d = val << shift, g = bchBits(poly);
		while (bchBits(d) - g >= 0) d ^= poly << (bchBits(d) - g);
		return (val << shift) | d;
	}

	// ISO/IEC 18004 alignment pattern centers for Versions 1-40
	function alignCoords(v) {
		if (v < 2) return [];
		var cnt = Math.floor(v / 7) + 2, last = v * 4 + 10;
		var step = (v === 32) ? 26 : Math.ceil((last - 6) / (cnt - 1) / 2) * 2;
		var out = [6];
		for (var i = cnt - 2; i >= 0; i--) out.push(last - i * step);
		return out;
	}

	// RS block specs [count, total, data, ...] for Versions 1-40 x (L, M, Q, H)
	var RS_BLOCKS = [
		[1,26,19],[1,26,16],[1,26,13],[1,26,9], [1,44,34],[1,44,28],[1,44,22],[1,44,16],
		[1,70,55],[1,70,44],[2,35,17],[2,35,13], [1,100,80],[2,50,32],[2,50,24],[4,25,9],
		[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12], [2,86,68],[4,43,27],[4,43,19],[4,43,15],
		[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14], [2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],
		[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13], [2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],
		[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13], [2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],
		[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12], [3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],
		[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12,7,37,13], [5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],
		[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15], [5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],
		[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14], [3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],
		[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17], [2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],
		[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16], [6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],
		[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16], [10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],
		[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16], [3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],
		[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16], [5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],
		[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16], [17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],
		[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16], [13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],
		[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16], [6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],
		[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16], [4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],
		[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16], [19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]
	];

	function getRsBlocks(v, ecIdx) {
		var row = RS_BLOCKS[(v - 1) * 4 + ecIdx], out = [];
		for (var i = 0; i < row.length; i += 3) for (var j = 0; j < row[i]; j++) out.push([row[i + 1], row[i + 2]]);
		return out;
	}

	function utf8Bytes(str) {
		var out = [];
		for (var i = 0; i < str.length; i++) {
			var c = str.charCodeAt(i);
			if (c < 0x80) out.push(c);
			else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
			else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
			else {
				c = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(++i) & 0x3ff));
				out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
			}
		}
		return out;
	}

	var MASKS = [
		function(r, c) { return (r + c) % 2 === 0; },
		function(r)    { return r % 2 === 0; },
		function(r, c) { return c % 3 === 0; },
		function(r, c) { return (r + c) % 3 === 0; },
		function(r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
		function(r, c) { return (r * c) % 2 + (r * c) % 3 === 0; },
		function(r, c) { return ((r * c) % 2 + (r * c) % 3) % 2 === 0; },
		function(r, c) { return ((r * c) % 3 + (r + c) % 2) % 2 === 0; }
	];

	function lostPoint(mods, n) {
		var lost = 0, dark = 0, r, c, dr, dc, same, cnt;
		for (r = 0; r < n; r++) for (c = 0; c < n; c++) {
			var d = mods[r][c];
			if (d) dark++;
			same = 0;
			for (dr = -1; dr <= 1; dr++) if (r + dr >= 0 && r + dr < n) {
				for (dc = -1; dc <= 1; dc++) {
					if ((dr || dc) && c + dc >= 0 && c + dc < n && d === mods[r + dr][c + dc]) same++;
				}
			}
			if (same > 5) lost += 3 + same - 5;
		}
		for (r = 0; r < n - 1; r++) for (c = 0; c < n - 1; c++) {
			cnt = (mods[r][c] ? 1 : 0) + (mods[r + 1][c] ? 1 : 0) + (mods[r][c + 1] ? 1 : 0) + (mods[r + 1][c + 1] ? 1 : 0);
			if (cnt === 0 || cnt === 4) lost += 3;
		}
		for (r = 0; r < n; r++) for (c = 0; c < n - 6; c++) {
			if (mods[r][c] && !mods[r][c + 1] && mods[r][c + 2] && mods[r][c + 3] && mods[r][c + 4] && !mods[r][c + 5] && mods[r][c + 6]) lost += 40;
			if (mods[c][r] && !mods[c + 1][r] && mods[c + 2][r] && mods[c + 3][r] && mods[c + 4][r] && !mods[c + 5][r] && mods[c + 6][r]) lost += 40;
		}
		return lost + (Math.abs(100 * dark / n / n - 50) / 5) * 10;
	}

	function createData(v, ecIdx, chunks) {
		var blocks = getRsBlocks(v, ecIdx), totalData = 0, buf = [], bitLen = 0, i, j;
		for (i = 0; i < blocks.length; i++) totalData += blocks[i][1];
		function put(val, len) {
			for (var k = len - 1; k >= 0; k--) {
				var idx = bitLen >> 3;
				if (buf.length <= idx) buf.push(0);
				if ((val >>> k) & 1) buf[idx] |= 0x80 >>> (bitLen & 7);
				bitLen++;
			}
		}
		var lenBits = v < 10 ? 8 : 16;
		for (i = 0; i < chunks.length; i++) {
			put(4, 4); put(chunks[i].length, lenBits);
			for (j = 0; j < chunks[i].length; j++) put(chunks[i][j], 8);
		}
		if (bitLen > totalData * 8) throw new Error('QR code length overflow (' + bitLen + '>' + totalData * 8 + ')');
		if (bitLen + 4 <= totalData * 8) put(0, 4);
		while (bitLen & 7) put(0, 1);
		for (i = 0; bitLen < totalData * 8; i++) put(i & 1 ? 0x11 : 0xec, 8);

		var off = 0, maxDc = 0, maxEc = 0, dc = [], ec = [], out = [];
		for (i = 0; i < blocks.length; i++) {
			var dcCnt = blocks[i][1], ecCnt = blocks[i][0] - dcCnt;
			if (dcCnt > maxDc) maxDc = dcCnt;
			if (ecCnt > maxEc) maxEc = ecCnt;
			var block = buf.slice(off, off + dcCnt), padded = block.concat(new Array(ecCnt));
			off += dcCnt; dc.push(block);
			for (j = dcCnt; j < padded.length; j++) padded[j] = 0;
			ec.push(polyMod(padded, getRsPoly(ecCnt)));
		}
		for (i = 0; i < maxDc; i++) for (j = 0; j < dc.length; j++) if (i < dc[j].length) out.push(dc[j][i]);
		for (i = 0; i < maxEc; i++) for (j = 0; j < ec.length; j++) if (i < ec[j].length) out.push(ec[j][i]);
		return out;
	}

	function qrcode(typeNumber, errorCorrectionLevel) {
		var ver = typeNumber || 0;
		var ecKey = String(errorCorrectionLevel || 'M').toUpperCase();
		if (!(ecKey in EC_BITS)) throw new Error('Invalid errorCorrectionLevel: ' + errorCorrectionLevel);
		var ecBits = EC_BITS[ecKey], ecIdx = EC_IDX[ecKey];
		var chunks = [], mods = null, n = 0, cache = null;

		function placeFinder(row, col) {
			for (var r = -1; r <= 7; r++) if (row + r >= 0 && row + r < n) {
				for (var c = -1; c <= 7; c++) if (col + c >= 0 && col + c < n) {
					mods[row + r][col + c] = (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
						(c >= 0 && c <= 6 && (r === 0 || r === 6)) || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
				}
			}
		}

		function makeImpl(test, mask) {
			n = ver * 4 + 17; mods = new Array(n);
			for (var r = 0; r < n; r++) { mods[r] = new Array(n); for (var c = 0; c < n; c++) mods[r][c] = null; }
			placeFinder(0, 0); placeFinder(n - 7, 0); placeFinder(0, n - 7);
			var pos = alignCoords(ver), i, j, dr, dc;
			for (i = 0; i < pos.length; i++) for (j = 0; j < pos.length; j++) {
				if (mods[pos[i]][pos[j]] !== null) continue;
				for (dr = -2; dr <= 2; dr++) for (dc = -2; dc <= 2; dc++) {
					mods[pos[i] + dr][pos[j] + dc] = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (!dr && !dc);
				}
			}
			for (i = 8; i < n - 8; i++) {
				if (mods[i][6] === null) mods[i][6] = (i % 2 === 0);
				if (mods[6][i] === null) mods[6][i] = (i % 2 === 0);
			}
			var fi = bchEncode((ecBits << 3) | mask, 10, 0x537) ^ 0x5412;
			for (i = 0; i < 15; i++) {
				var bit = !test && (((fi >> i) & 1) === 1);
				mods[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = bit;
				mods[8][i < 8 ? n - i - 1 : i < 9 ? 15 - i : 14 - i] = bit;
			}
			mods[n - 8][8] = !test;
			if (ver >= 7) {
				var vi = bchEncode(ver, 12, 0x1f25);
				for (i = 0; i < 18; i++) {
					var vb = !test && (((vi >> i) & 1) === 1);
					mods[Math.floor(i / 3)][(i % 3) + n - 11] = vb;
					mods[(i % 3) + n - 11][Math.floor(i / 3)] = vb;
				}
			}
			if (!cache) cache = createData(ver, ecIdx, chunks);
			var maskFn = MASKS[mask], inc = -1, row = n - 1, bi = 7, idx = 0;
			for (var col = n - 1; col > 0; col -= 2) {
				if (col === 6) col--;
				for (;;) {
					for (dc = 0; dc < 2; dc++) {
						if (mods[row][col - dc] !== null) continue;
						var d = idx < cache.length && (((cache[idx] >>> bi) & 1) === 1);
						mods[row][col - dc] = maskFn(row, col - dc) ? !d : d;
						if (--bi < 0) { idx++; bi = 7; }
					}
					row += inc;
					if (row < 0 || row >= n) { row -= inc; inc = -inc; break; }
				}
			}
		}

		return {
			addData: function(data) { chunks.push(qrcode.stringToBytes(String(data))); cache = null; },
			make: function() {
				if (ver < 1) {
					for (ver = 1; ver < 40; ver++) {
						var blocks = getRsBlocks(ver, ecIdx), cap = 0, need = 0, lb = ver < 10 ? 8 : 16, i;
						for (i = 0; i < blocks.length; i++) cap += blocks[i][1] * 8;
						for (i = 0; i < chunks.length; i++) need += 4 + lb + chunks[i].length * 8;
						if (need <= cap) break;
					}
				}
				var best = 0, minLoss = 0;
				for (var m = 0; m < 8; m++) {
					makeImpl(true, m);
					var loss = lostPoint(mods, n);
					if (m === 0 || loss < minLoss) { minLoss = loss; best = m; }
				}
				makeImpl(false, best);
			},
			getModuleCount: function() { return n; },
			isDark: function(row, col) {
				if (row < 0 || row >= n || col < 0 || col >= n) throw new Error(row + ',' + col);
				return mods[row][col];
			},
			createSvgTag: function(cellSize, margin) {
				var opts = (cellSize && typeof cellSize === 'object') ? cellSize : {};
				if (cellSize && typeof cellSize === 'object') { margin = opts.margin; cellSize = opts.cellSize; }
				cellSize = cellSize || 2;
				margin = (typeof margin === 'undefined') ? cellSize * 4 : margin;
				var size = n * cellSize + margin * 2, d = '', box = 'h' + cellSize + 'v' + cellSize + 'h-' + cellSize + 'z';
				for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) {
					if (mods[r][c]) d += 'M' + (c * cellSize + margin) + ',' + (r * cellSize + margin) + box;
				}
				return '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"' +
					(!opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : '') +
					' viewBox="0 0 ' + size + ' ' + size + '" preserveAspectRatio="xMinYMin meet">' +
					'<rect width="100%" height="100%" fill="white"/>' +
					'<path d="' + d + '" stroke="transparent" fill="black"/></svg>';
			}
		};
	}

	qrcode.stringToBytesFuncs = { 'default': utf8Bytes, 'UTF-8': utf8Bytes };
	qrcode.stringToBytes = utf8Bytes;
	return qrcode;
})();

if (typeof define === 'function' && define.amd) define([], function() { return qrcode; });
else if (typeof exports === 'object') module.exports = qrcode;
