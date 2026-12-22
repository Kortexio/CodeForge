'use strict';

const fs = require('fs');
const path = require('path');
const { round2, toCents } = require('./money');

const DATA_DIR = path.join(__dirname, '..', 'data');
const JSON_FILE = path.join(DATA_DIR, 'expenses.json');

function loadExpenses() {
	const raw = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'));
	if (!raw || !Array.isArray(raw.items)) {
		throw new Error('INVALID_LEDGER');
	}
	return raw.items.map(item => ({
		id: String(item.id),
		amount: round2(Number(item.amount)),
		note: String(item.note ?? ''),
	}));
}

function total(items) {
	let sum = 0;
	for (const item of items) sum += item.amount;
	return round2(sum);
}

function totalCents(items) {
	return items.reduce((sum, item) => sum + toCents(item.amount), 0);
}

module.exports = { loadExpenses, total, totalCents, JSON_FILE };
