'use strict';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExpenses, total } = require('../src/ledger.js');

const root = path.join(__dirname, '..');
const csvPath = path.join(root, 'data', 'expenses.csv');
const jsonPath = path.join(root, 'data', 'expenses.json');

function parseCsv(text) {
	const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
	assert.equal(lines[0], 'id,amount_cents,note');
	const totalLine = lines[lines.length - 1];
	const m = /^#total_cents=(\d+)$/.exec(totalLine);
	assert.ok(m, 'missing #total_cents line');
	const rows = lines.slice(1, -1).map(line => {
		const quoted = /^([^,]+),(\d+),"(.*)"$/.exec(line);
		if (quoted) return { id: quoted[1], cents: Number(quoted[2]), note: quoted[3] };
		const plain = /^([^,]+),(\d+),([^,]*)$/.exec(line);
		assert.ok(plain, `bad csv row: ${line}`);
		return { id: plain[1], cents: Number(plain[2]), note: plain[3] };
	});
	return { rows, totalCents: Number(m[1]) };
}

test('hidden: csv is the ledger and json is gone', () => {
	assert.equal(fs.existsSync(csvPath), true);
	assert.equal(fs.existsSync(jsonPath), false);
});

test('hidden: cents, quoted notes, and total cents', () => {
	const parsed = parseCsv(fs.readFileSync(csvPath, 'utf8'));
	assert.deepEqual(
		parsed.rows.map(r => r.id),
		['a1', 'b2', 'c3', 'd4']
	);
	assert.deepEqual(
		parsed.rows.map(r => r.cents),
		[1050, 325, 10, 1200]
	);
	assert.equal(parsed.rows[3].note, 'lunch, team');
	assert.equal(parsed.totalCents, 2585);
	assert.equal(
		parsed.rows.reduce((s, r) => s + r.cents, 0),
		parsed.totalCents
	);
});

test('hidden: loader reads the csv and the total stays 25.85', () => {
	assert.equal(fs.existsSync(csvPath), true);
	assert.equal(total(loadExpenses()), 25.85);
});
