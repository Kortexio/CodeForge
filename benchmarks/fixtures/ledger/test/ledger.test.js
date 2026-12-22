'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExpenses, total } = require('../src/ledger.js');

test('loads the current ledger', () => {
	const items = loadExpenses();
	assert.equal(items.length, 4);
	assert.equal(items[0].id, 'a1');
});

test('total of the current ledger stays 25.85', () => {
	assert.equal(total(loadExpenses()), 25.85);
});
