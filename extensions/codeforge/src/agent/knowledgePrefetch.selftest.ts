import * as assert from 'assert';
import { retrieveQueryForTask } from './retrieveQuery';

assert.equal(retrieveQueryForTask('fix the build', ''), 'fix the build');
assert.equal(
	retrieveQueryForTask('fix the build', 'kind: command_not_found\nexit 1\nnope'),
	'kind: command_not_found\nexit 1\nnope'
);
assert.equal(retrieveQueryForTask('x', 'short'), 'x', 'symptom under 8 chars ignored');
assert.ok(retrieveQueryForTask('t', 'a'.repeat(500)).length <= 400);

console.log('knowledgePrefetch.selftest: ok');
