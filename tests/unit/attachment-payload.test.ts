/**
 * Workspace attachments reach the model as paths (it reads them with tools); pasted text and
 * files outside the workspace stay inline. The bubble shows only the typed text and chips.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- shared vscode mock
jest.mock('vscode', () => require('../support/vscodeFsMock'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
	attachmentFromBlob,
	attachmentsFromUris,
	buildAttachmentPayload,
	composeUserTurn,
} from '../../extensions/codeforge/src/views/attachments';

const SECRET = 'SECRET_BODY_XYZ';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const mock = require('../support/vscodeFsMock') as { __setWorkspace: (root: string) => void };

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('attachment payload', () => {
	let root: string;
	beforeEach(() => {
		root = tempDir('cf-attach-ws-');
		mock.__setWorkspace(root);
		fs.mkdirSync(path.join(root, 'src'), { recursive: true });
		fs.writeFileSync(path.join(root, 'src', 'order.ts'), `export const body = '${SECRET}';\n`);
	});

	it('a workspace file is sent as its path, without the body', async () => {
		const atts = await attachmentsFromUris([vscode.Uri.file(path.join(root, 'src', 'order.ts'))]);
		expect(atts).toHaveLength(1);
		expect(atts[0].onDisk).toBe(true);
		const payload = buildAttachmentPayload(atts);
		expect(payload.textBlock).toContain('### Attached file: src/order.ts');
		expect(payload.textBlock).toContain('Call read on this path');
		expect(payload.textBlock).not.toContain(SECRET);
	});

	it('a workspace folder is sent as its path with a list hint', async () => {
		const atts = await attachmentsFromUris([vscode.Uri.file(path.join(root, 'src'))]);
		const payload = buildAttachmentPayload(atts);
		expect(payload.textBlock).toContain('### Attached folder: src');
		expect(payload.textBlock).toContain('Call list on this path');
	});

	it('a file outside the workspace keeps its body inline', async () => {
		const outside = tempDir('cf-attach-out-');
		fs.writeFileSync(path.join(outside, 'notes.txt'), `${SECRET}\n`);
		const atts = await attachmentsFromUris([vscode.Uri.file(path.join(outside, 'notes.txt'))]);
		expect(atts[0].onDisk).toBeFalsy();
		expect(buildAttachmentPayload(atts).textBlock).toContain(SECRET);
	});

	it('pasted text keeps its body inline', () => {
		const pasted = attachmentFromBlob({ name: 'snippet.txt', mime: 'text/plain', base64: Buffer.from(SECRET).toString('base64') });
		expect(pasted?.onDisk).toBeFalsy();
		expect(buildAttachmentPayload([pasted!]).textBlock).toContain(SECRET);
	});

	it('one chip per attachment; only workspace items carry a path', async () => {
		const disk = await attachmentsFromUris([vscode.Uri.file(path.join(root, 'src', 'order.ts'))]);
		const pasted = attachmentFromBlob({ name: 'snippet.txt', mime: 'text/plain', base64: Buffer.from('x').toString('base64') });
		const { chips } = buildAttachmentPayload([...disk, pasted!]);
		expect(chips).toEqual([
			{ label: 'src/order.ts', path: 'src/order.ts', kind: 'text' },
			{ label: 'snippet.txt', kind: 'text' },
		]);
	});

	it('the bubble is the typed text; the model and the history get the attachment block', async () => {
		const disk = await attachmentsFromUris([vscode.Uri.file(path.join(root, 'src', 'order.ts'))]);
		const pasted = attachmentFromBlob({ name: 'snippet.txt', mime: 'text/plain', base64: Buffer.from(SECRET).toString('base64') });
		const turn = composeUserTurn('Fix the total.', [...disk, pasted!]);
		expect(turn.bubble).toBe('Fix the total.');
		expect(turn.agentTask).toContain('src/order.ts');
		expect(turn.agentTask).toContain(SECRET);
		expect(turn.llmContent).toBe(turn.agentTask);
		expect(turn.chips).toHaveLength(2);
	});
});
