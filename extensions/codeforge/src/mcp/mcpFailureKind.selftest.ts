import * as assert from 'assert';
import { classifyMcpFailureMessage, formatMcpFailureEntry } from './mcpFailureKind';

assert.equal(classifyMcpFailureMessage('connect timeout after 12000ms'), 'timeout');
assert.equal(classifyMcpFailureMessage('HTTP 401 Unauthorized'), '401');
assert.equal(classifyMcpFailureMessage('process exited with code 1'), 'exit');
assert.equal(classifyMcpFailureMessage('something else'), 'other');

const line = formatMcpFailureEntry('Hostinger', 'ETIMEDOUT waiting for tools/list');
assert.ok(line.includes('timeout'), line);
assert.ok(line.includes('Hostinger'), line);

const summary = `Loaded 0 tool(s). Failures: ${line}\nkind: mcp_failed`;
assert.ok(summary.includes('kind: mcp_failed'));
assert.ok(summary.includes('timeout'));

console.log('mcpFailureKind.selftest: ok');
