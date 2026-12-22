'use strict';

function round2(n) {
	return Math.round((n + Number.EPSILON) * 100) / 100;
}

function toCents(amount) {
	return Math.round(Number(amount) * 100);
}

module.exports = { round2, toCents };
