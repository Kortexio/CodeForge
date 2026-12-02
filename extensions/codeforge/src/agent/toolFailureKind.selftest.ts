import * as assert from 'assert';
import { appendKindLine, kindLine, parseKindLine } from './toolFailureKind';

assert.equal(kindLine('command_not_found'), 'kind: command_not_found');
assert.equal(
	appendKindLine('exit 1\nnope', 'command_not_found'),
	'exit 1\nnope\nkind: command_not_found'
);
assert.equal(
	appendKindLine('already\nkind: timeout', 'command_not_found'),
	'already\nkind: timeout',
	'does not duplicate kind line'
);
assert.equal(parseKindLine('x\nkind: edit_not_found\n'), 'edit_not_found');
assert.equal(parseKindLine('kind: already_applied'), 'already_applied');
assert.equal(parseKindLine('kind: mcp_failed'), 'mcp_failed');
assert.equal(parseKindLine('no kind here'), undefined);
assert.equal(parseKindLine('kind: not_a_real_kind'), undefined);

console.log('toolFailureKind.selftest: ok');
