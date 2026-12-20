'use strict';
'require baseclass';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only
// Zero-dependency pure JS QR Code SVG generator for WireGuard configs.
// Supports Byte mode, ECC Level L, Versions 1..20 (up to 858 UTF-8 bytes).
// Based on ISO/IEC 18004 specification.

// GF(256) log/exp tables with primitive polynomial 0x11d
var GF_EXP = new Uint8Array(512);
var GF_LOG = new Uint8Array(256);
(function() {
	var x = 1;
	for (var i = 0; i < 255; i++) {
		GF_EXP[i] = x;
		GF_LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
	for (var j = 255; j < 512; j++)
		GF_EXP[j] = GF_EXP[j - 255];
})();

function gfMul(a, b) {
	if (a === 0 || b === 0) return 0;
	return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
	var poly = [1];
	for (var i = 0; i < degree; i++) {
		var next = new Array(poly.length + 1).fill(0);
		var root = GF_EXP[i];
		for (var j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], root);
		}
		poly = next;
	}
	return poly;
}

function rsComputeEcc(data, ecCount) {
	var gen = rsGeneratorPoly(ecCount);
	var rem = new Uint8Array(ecCount);
	for (var i = 0; i < data.length; i++) {
		var factor = data[i] ^ rem[0];
		for (var j = 0; j < ecCount - 1; j++)
			rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
		rem[ecCount - 1] = gfMul(gen[ecCount], factor);
	}
	return rem;
}

// ECC Level L block table: [ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
// Index 1..20 (ISO/IEC 18004 Table 9)
var EC_TABLE_L = [
	null,
	[7,  1, 19,  0, 0],   // V1  (17 bytes)
	[10, 1, 34,  0, 0],   // V2  (32 bytes)
	[15, 1, 55,  0, 0],   // V3  (53 bytes)
	[20, 1, 80,  0, 0],   // V4  (78 bytes)
	[26, 1, 108, 0, 0],   // V5  (106 bytes)
	[18, 2, 68,  0, 0],   // V6  (134 bytes)
	[20, 2, 78,  0, 0],   // V7  (154 bytes)
	[24, 2, 97,  0, 0],   // V8  (192 bytes)
	[30, 2, 116, 0, 0],   // V9  (230 bytes)
	[18, 2, 68,  2, 69],  // V10 (271 bytes)
	[20, 4, 81,  0, 0],   // V11 (321 bytes)
	[24, 2, 92,  2, 93],  // V12 (367 bytes)
	[26, 4, 107, 0, 0],   // V13 (425 bytes)
	[30, 3, 115, 1, 116], // V14 (458 bytes)
	[22, 5, 87,  1, 88],  // V15 (520 bytes)
	[24, 5, 98,  1, 99],  // V16 (586 bytes)
	[28, 1, 107, 5, 108], // V17 (644 bytes)
	[30, 5, 120, 1, 121], // V18 (718 bytes)
	[28, 3, 113, 4, 114], // V19 (792 bytes)
	[28, 3, 107, 5, 108]  // V20 (858 bytes)
];

// Alignment pattern center coordinates (ISO/IEC 18004 Table E.1)
var ALIGN_POS = [
	null,
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[6, 22, 38],
	[6, 24, 42],
	[6, 26, 46],
	[6, 28, 50],
	[6, 30, 54],
	[6, 32, 58],
	[6, 34, 62],
	[6, 26, 46, 66],
	[6, 26, 48, 70],
	[6, 26, 50, 74],
	[6, 30, 54, 78],
	[6, 30, 56, 82],
	[6, 30, 58, 86],
	[6, 34, 62, 90]
];

function totalDataBytes(ver) {
	var e = EC_TABLE_L[ver];
	return e[1] * e[2] + e[3] * e[4];
}

function chooseVersion(byteLen) {
	for (var v = 1; v <= 20; v++) {
		var countBits = v <= 9 ? 8 : 16;
		var headerBits = 4 + countBits;
		var capBits = totalDataBytes(v) * 8;
		if (headerBits + byteLen * 8 <= capBits)
			return v;
	}
	throw new Error('QR payload too large (max 858 bytes)');
}

function buildCodewords(bytes, ver) {
	var total = totalDataBytes(ver);
	var bits = [];
	function pushBits(val, len) {
		for (var i = len - 1; i >= 0; i--)
			bits.push((val >>> i) & 1);
	}
	// Mode indicator: Byte = 0100
	pushBits(4, 4);
	// Character count indicator
	pushBits(bytes.length, ver <= 9 ? 8 : 16);
	for (var i = 0; i < bytes.length; i++)
		pushBits(bytes[i], 8);
	// Terminator
	var rem = total * 8 - bits.length;
	pushBits(0, Math.min(4, rem));
	while (bits.length % 8 !== 0)
		bits.push(0);

	var data = new Uint8Array(total);
	for (var j = 0; j < bits.length / 8; j++) {
		var b = 0;
		for (var k = 0; k < 8; k++)
			b = (b << 1) | bits[j * 8 + k];
		data[j] = b;
	}
	var padIdx = bits.length / 8;
	var pads = [0xec, 0x11];
	for (var p = 0; padIdx < total; padIdx++, p++)
		data[padIdx] = pads[p & 1];

	// Split into RS blocks & interleave
	var e = EC_TABLE_L[ver];
	var ecLen = e[0], g1c = e[1], g1d = e[2], g2c = e[3], g2d = e[4];
	var blocks = [];
	var eccs = [];
	var offset = 0;
	for (var b1 = 0; b1 < g1c; b1++) {
		var slice1 = data.subarray(offset, offset + g1d);
		offset += g1d;
		blocks.push(slice1);
		eccs.push(rsComputeEcc(slice1, ecLen));
	}
	for (var b2 = 0; b2 < g2c; b2++) {
		var slice2 = data.subarray(offset, offset + g2d);
		offset += g2d;
		blocks.push(slice2);
		eccs.push(rsComputeEcc(slice2, ecLen));
	}

	var out = [];
	var maxDataLen = Math.max(g1d, g2d);
	for (var c = 0; c < maxDataLen; c++) {
		for (var bi = 0; bi < blocks.length; bi++) {
			if (c < blocks[bi].length)
				out.push(blocks[bi][c]);
		}
	}
	for (var ec = 0; ec < ecLen; ec++) {
		for (var ei = 0; ei < eccs.length; ei++)
			out.push(eccs[ei][ec]);
	}
	return out;
}

function makeMatrix(size) {
	var m = new Array(size);
	for (var r = 0; r < size; r++)
		m[r] = new Int8Array(size); // 0=unset, 1=light, 2=dark
	return m;
}

function setFunc(mat, r, c, dark) {
	mat[r][c] = dark ? 2 : 1;
}

function placeFinder(mat, r0, c0) {
	var size = mat.length;
	for (var dr = -1; dr <= 7; dr++) {
		for (var dc = -1; dc <= 7; dc++) {
			var r = r0 + dr, c = c0 + dc;
			if (r < 0 || r >= size || c < 0 || c >= size) continue;
			var inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
			var onOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
			var inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
			setFunc(mat, r, c, inBox && (onOuter || inInner));
		}
	}
}

function placeAlignment(mat, r0, c0) {
	for (var dr = -2; dr <= 2; dr++) {
		for (var dc = -2; dc <= 2; dc++) {
			var dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
			setFunc(mat, r0 + dr, c0 + dc, dark);
		}
	}
}

function bchFormatBits(mask) {
	// ECC L = 01
	var data = (1 << 3) | mask;
	var rem = data << 10;
	var poly = 0x537;
	for (var i = 14; i >= 10; i--) {
		if ((rem >>> i) & 1)
			rem ^= poly << (i - 10);
	}
	return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(ver) {
	var rem = ver << 12;
	var poly = 0x1f25;
	for (var i = 17; i >= 12; i--) {
		if ((rem >>> i) & 1)
			rem ^= poly << (i - 12);
	}
	return (ver << 12) | rem;
}

function reserveFunctionPatterns(mat, ver) {
	var size = mat.length;
	placeFinder(mat, 0, 0);
	placeFinder(mat, 0, size - 7);
	placeFinder(mat, size - 7, 0);

	// Timing patterns
	for (var i = 8; i < size - 8; i++) {
		if (mat[6][i] === 0) setFunc(mat, 6, i, (i % 2) === 0);
		if (mat[i][6] === 0) setFunc(mat, i, 6, (i % 2) === 0);
	}

	// Alignment patterns
	var pos = ALIGN_POS[ver];
	for (var ai = 0; ai < pos.length; ai++) {
		for (var aj = 0; aj < pos.length; aj++) {
			var r = pos[ai], c = pos[aj];
			if ((ai === 0 && aj === 0) ||
			    (ai === 0 && aj === pos.length - 1) ||
			    (ai === pos.length - 1 && aj === 0))
				continue;
			placeAlignment(mat, r, c);
		}
	}

	// Dark module
	setFunc(mat, size - 8, 8, true);

	// Reserve format info cells
	for (var fi = 0; fi < 9; fi++) {
		if (mat[8][fi] === 0) setFunc(mat, 8, fi, false);
		if (mat[fi][8] === 0) setFunc(mat, fi, 8, false);
	}
	for (var fj = 0; fj < 8; fj++) {
		if (mat[8][size - 1 - fj] === 0) setFunc(mat, 8, size - 1 - fj, false);
		if (mat[size - 1 - fj][8] === 0) setFunc(mat, size - 1 - fj, 8, false);
	}

	// Version info for V7+
	if (ver >= 7) {
		var vbits = bchVersionBits(ver);
		for (var vi = 0; vi < 18; vi++) {
			var bit = ((vbits >>> vi) & 1) === 1;
			var vr = Math.floor(vi / 3);
			var vc = size - 11 + (vi % 3);
			setFunc(mat, vr, vc, bit);
			setFunc(mat, vc, vr, bit);
		}
	}
}

function writeFormatInfo(mat, mask) {
	var size = mat.length;
	var bits = bchFormatBits(mask);
	for (var i = 0; i < 15; i++) {
		var bit = ((bits >>> i) & 1) === 1;
		// First copy (around top-left finder, skipping timing line at row/col 6)
		if (i < 6) setFunc(mat, i, 8, bit);
		else if (i < 8) setFunc(mat, i + 1, 8, bit);
		else if (i === 8) setFunc(mat, 8, 7, bit);
		else setFunc(mat, 8, 14 - i, bit);
		// Second copy (top-right and bottom-left)
		if (i < 8) setFunc(mat, 8, size - 1 - i, bit);
		else setFunc(mat, size - 15 + i, 8, bit);
	}
}

function maskBit(mask, r, c) {
	switch (mask) {
		case 0: return (r + c) % 2 === 0;
		case 1: return r % 2 === 0;
		case 2: return c % 3 === 0;
		case 3: return (r + c) % 3 === 0;
		case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
		case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
		case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
		case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
	}
	return false;
}

function penaltyScore(grid) {
	var n = grid.length;
	var score = 0;
	// Rule 1: runs of 5+
	for (var r = 0; r < n; r++) {
		var run = 1;
		for (var c = 1; c < n; c++) {
			if (grid[r][c] === grid[r][c - 1]) {
				run++;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (var c2 = 0; c2 < n; c2++) {
		var run2 = 1;
		for (var r2 = 1; r2 < n; r2++) {
			if (grid[r2][c2] === grid[r2 - 1][c2]) {
				run2++;
				if (run2 === 5) score += 3;
				else if (run2 > 5) score += 1;
			} else run2 = 1;
		}
	}
	// Rule 2: 2x2 blocks
	for (var br = 0; br < n - 1; br++) {
		for (var bc = 0; bc < n - 1; bc++) {
			var v = grid[br][bc];
			if (v === grid[br][bc + 1] && v === grid[br + 1][bc] && v === grid[br + 1][bc + 1])
				score += 3;
		}
	}
	// Rule 4: dark ratio
	var dark = 0;
	for (var dr = 0; dr < n; dr++)
		for (var dc = 0; dc < n; dc++)
			if (grid[dr][dc]) dark++;
	var pct = (dark * 100) / (n * n);
	score += Math.floor(Math.abs(pct - 50) / 5) * 10;
	return score;
}

function encodeMatrix(text) {
	var bytes = new TextEncoder().encode(text);
	var ver = chooseVersion(bytes.length);
	var size = ver * 4 + 17;
	var codewords = buildCodewords(bytes, ver);

	var base = makeMatrix(size);
	reserveFunctionPatterns(base, ver);

	// Data bit stream coordinates
	var dataCoords = [];
	var up = true;
	for (var col = size - 1; col >= 1; col -= 2) {
		if (col === 6) col = 5;
		for (var i = 0; i < size; i++) {
			var r = up ? size - 1 - i : i;
			for (var dc = 0; dc < 2; dc++) {
				var c = col - dc;
				if (base[r][c] === 0)
					dataCoords.push([r, c]);
			}
		}
		up = !up;
	}

	var bestGrid = null;
	var bestScore = Infinity;

	for (var mask = 0; mask < 8; mask++) {
		var mat = makeMatrix(size);
		for (var mr = 0; mr < size; mr++)
			mat[mr].set(base[mr]);

		for (var idx = 0; idx < dataCoords.length; idx++) {
			var cr = dataCoords[idx][0], cc = dataCoords[idx][1];
			var cwIdx = idx >>> 3;
			var bit = cwIdx < codewords.length ? ((codewords[cwIdx] >>> (7 - (idx & 7))) & 1) : 0;
			if (maskBit(mask, cr, cc)) bit ^= 1;
			mat[cr][cc] = bit ? 2 : 1;
		}
		writeFormatInfo(mat, mask);

		var grid = new Array(size);
		for (var gr = 0; gr < size; gr++) {
			grid[gr] = new Uint8Array(size);
			for (var gc = 0; gc < size; gc++)
				grid[gr][gc] = mat[gr][gc] === 2 ? 1 : 0;
		}
		var sc = penaltyScore(grid);
		if (sc < bestScore) {
			bestScore = sc;
			bestGrid = grid;
		}
	}

	return bestGrid;
}

function renderSvgElement(text, quietZone) {
	var qz = quietZone != null ? quietZone : 2;
	var grid = encodeMatrix(text);
	var size = grid.length;
	var total = size + qz * 2;
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 ' + total + ' ' + total);
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', 'WireGuard QR Code');
	svg.setAttribute('shape-rendering', 'crispEdges');

	var bg = document.createElementNS(ns, 'rect');
	bg.setAttribute('width', total);
	bg.setAttribute('height', total);
	bg.setAttribute('fill', '#ffffff');
	svg.appendChild(bg);

	var pathParts = [];
	for (var r = 0; r < size; r++) {
		for (var c = 0; c < size; c++) {
			if (grid[r][c])
				pathParts.push('M' + (c + qz) + ',' + (r + qz) + 'h1v1h-1z');
		}
	}
	var path = document.createElementNS(ns, 'path');
	path.setAttribute('d', pathParts.join(''));
	path.setAttribute('fill', '#000000');
	svg.appendChild(path);
	return svg;
}

return baseclass.extend({
	encodeMatrix: encodeMatrix,
	renderSvgElement: renderSvgElement
});
