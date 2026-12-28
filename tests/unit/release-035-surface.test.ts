/**
 * Release 0.3.5 ships a commercial LinkedIn draft, and the announcer posts that
 * draft instead of five truncated technical bullets.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const root = path.join(__dirname, '../..');

describe('release 0.3.5 surface', () => {
	it('bumps the product version and points the README at the new notes', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
			version: string;
		};
		const ext = JSON.parse(
			fs.readFileSync(path.join(root, 'extensions/codeforge/package.json'), 'utf8')
		) as { version: string };
		const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
		expect(pkg.version).toBe('0.3.5');
		expect(ext.version).toBe('0.3.5');
		expect(readme).toContain('docs/releases/v0.3.5.md');
		expect(readme).toContain('## Features');
	});

	it('keeps a LinkedIn draft the announcer can post in full', () => {
		const notes = fs.readFileSync(path.join(root, 'docs/releases/v0.3.5.md'), 'utf8');
		const formatter = fs.readFileSync(
			path.join(root, 'tools/linkedin-announcer/PostFormatter.cs'),
			'utf8'
		);
		expect(notes).toContain('## LinkedIn draft (ready to paste)');
		expect(notes).toContain(
			'CodeForge now works like Cursor, Codex, or OpenCode — and it makes a model that is not frontier go further.'
		);
		expect(notes).toContain('Each round carries the last actions and results');
		expect(formatter).toContain('ExtractLinkedInDraft');
		expect(formatter).toContain('LinkedIn draft');
	});

	it('posts the LinkedIn draft instead of the first five technical bullets', () => {
		const notes = fs.readFileSync(path.join(root, 'docs/releases/v0.3.5.md'), 'utf8');
		const result = spawnSync(
			'dotnet',
			['run', '--project', 'tools/linkedin-announcer', '--', 'post'],
			{
				cwd: root,
				encoding: 'utf8',
				env: {
					...process.env,
					DRY_RUN: 'true',
					RELEASE_TAG: 'v0.3.5',
					RELEASE_BODY: notes,
					REPO_URL: 'https://github.com/Kortexio/CodeForge',
					LINKEDIN_PERSON_URN: 'urn:li:person:dry-run',
					LINKEDIN_ACCESS_TOKEN: 'dry-run',
				},
				timeout: 60_000,
			}
		);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			'CodeForge now works like Cursor, Codex, or OpenCode — and it makes a model that is not frontier go further.'
		);
		expect(result.stdout).toContain('Give it a goal.');
		expect(result.stdout).not.toContain("What's new:\n• A vague Agent task cannot finish");
		expect(result.stdout).toContain('(DRY_RUN=true — not published)');
	});
});
