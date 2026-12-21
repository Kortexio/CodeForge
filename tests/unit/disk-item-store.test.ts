import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeDiskRule, writeDiskSkill } from '../../extensions/codeforge/src/skills/diskItemStore';
import { listSkillCatalog, resolveSkillBody } from '../../extensions/codeforge/src/skills/skillCatalog';
import { getSkillsRules, parseFrontmatter, SkillsRulesLoader } from '../../extensions/codeforge/src/skills/skillsRulesLoader';

describe('disk item store', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeforge-disk-item-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('saves a skill edit and keeps a disabled skill out of matching', async () => {
		const file = path.join(dir, 'review-disk.md');
		fs.writeFileSync(
			file,
			['---', 'name: review-disk', 'description: Review the diff.', 'triggers:', '  - review-disk', '---', '', 'Check the changed files.', ''].join('\n'),
			'utf8'
		);

		await writeDiskSkill(file, {
			title: 'review-disk',
			description: 'Review the changed files.',
			triggers: ['review-disk'],
			content: 'Read the diff before answering.',
			enabled: false,
		});

		const parsed = parseFrontmatter(fs.readFileSync(file, 'utf8'));
		expect(parsed.meta.enabled).toBe(false);
		expect(parsed.meta.description).toBe('Review the changed files.');
		expect(parsed.body).toContain('Read the diff before answering.');

		const loader = new SkillsRulesLoader();
		loader.registerSkillsDir(dir);
		await loader.reload();
		const skill = loader.listSkills().find(s => s.filePath === file);
		expect(skill?.enabled).toBe(false);
		expect(loader.matchingSkills('please review-disk now').map(s => s.title)).not.toContain('review-disk');

		await writeDiskSkill(file, {
			title: 'review-disk',
			description: 'Review the changed files.',
			triggers: ['review-disk'],
			content: 'Read the diff before answering.',
			enabled: true,
		});
		await loader.reload();
		expect(loader.matchingSkills('please review-disk now').map(s => s.title)).toContain('review-disk');
	});

	it('keeps a disabled disk skill out of the skill tool', async () => {
		const file = path.join(dir, 'review-disk-off.md');
		fs.writeFileSync(
			file,
			['---', 'name: review-disk-off', 'description: Hidden review skill.', 'triggers:', '  - review-disk-off', 'enabled: false', '---', '', 'This body must stay hidden.', ''].join('\n'),
			'utf8'
		);
		const skills = getSkillsRules();
		skills.registerSkillsDir(dir);
		await skills.reload();
		expect(skills.listSkills().some(s => s.title === 'review-disk-off' && s.enabled === false)).toBe(true);
		expect(listSkillCatalog().some(s => s.title === 'review-disk-off')).toBe(false);
		expect(resolveSkillBody('review-disk-off')).toBeNull();
	});

	it('saves a rule edit and drops a disabled alwaysApply rule from active rules', async () => {
		const file = path.join(dir, 'keep-api.md');
		fs.writeFileSync(
			file,
			['---', 'description: Keep the API.', 'alwaysApply: true', '---', '', 'Keep the public API stable.', ''].join('\n'),
			'utf8'
		);

		await writeDiskRule(file, {
			title: 'keep-api',
			description: 'Keep the public API.',
			alwaysApply: true,
			globs: [],
			content: 'Do not rename exported functions.',
			enabled: false,
		});

		const loader = new SkillsRulesLoader();
		loader.registerRulesDir(dir);
		await loader.reload();
		const rule = loader.listRules().find(r => r.filePath === file);
		expect(rule?.enabled).toBe(false);
		expect(rule?.alwaysApply).toBe(true);
		expect(rule?.content).toContain('Do not rename exported functions.');
		expect(loader.activeRules().map(r => r.filePath)).not.toContain(file);

		await writeDiskRule(file, {
			title: 'keep-api',
			description: 'Keep the public API.',
			alwaysApply: true,
			globs: [],
			content: 'Do not rename exported functions.',
			enabled: true,
		});
		await loader.reload();
		expect(loader.activeRules().some(r => r.filePath === file && r.alwaysApply)).toBe(true);
	});
});
