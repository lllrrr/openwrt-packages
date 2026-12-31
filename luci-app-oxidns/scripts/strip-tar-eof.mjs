#!/usr/bin/env node

import fs from 'node:fs';

const [input, output] = process.argv.slice(2);

if (!input || !output) {
	console.error('usage: strip-tar-eof.mjs <input.tar> <output.tar>');
	process.exit(1);
}

const blockSize = 512;
const data = fs.readFileSync(input);
let end = data.length;

function isZeroBlock(offset) {
	for (let i = offset; i < offset + blockSize; i++) {
		if (data[i] !== 0)
			return false;
	}

	return true;
}

// A standard tar ends with exactly two zero blocks; strip at most those two
// so a member's trailing all-zero data block is never mistaken for padding.
for (let stripped = 0; stripped < 2 && end >= blockSize && isZeroBlock(end - blockSize); stripped++)
	end -= blockSize;

fs.writeFileSync(output, data.subarray(0, end));
