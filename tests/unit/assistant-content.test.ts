import { getChatViewHtml } from '../../extensions/codeforge/src/views/chatViewHtml';
import { stripOperationalFooter } from '../../extensions/codeforge/src/views/assistantContent';

const analysis = [
	'Aqui está a análise. Os 3 commits mais recentes:',
	'',
	'---',
	'',
	'## 17d73ef',
	'',
	'- retrieve-first para perfis fracos.',
	'',
	'---',
	'',
	'Panorama: a semana foi de hardening.',
].join('\n');

describe('stripOperationalFooter', () => {
	it('keeps a markdown rule that introduces the rest of the answer', () => {
		expect(stripOperationalFooter(analysis)).toBe(analysis);
	});

	it('drops only a trailing harness note and keeps earlier rules', () => {
		const withOracle = `${analysis}\n\n---\nOracle: build/test is still red (dotnet test).`;
		expect(stripOperationalFooter(withOracle)).toBe(analysis);
		const withNote = `${analysis}\n\n---\nNote: no build/test was verified after the last changes.`;
		expect(stripOperationalFooter(withNote)).toBe(analysis);
		const withActions = `${analysis}\n\n---\nActions:\n- shell git log`;
		expect(stripOperationalFooter(withActions)).toBe(analysis);
	});

	it('does not treat a heading after a rule as a footer while the reply is still growing', () => {
		expect(stripOperationalFooter('Intro\n\n---\n## commit')).toBe('Intro\n\n---\n## commit');
	});
});

describe('chat webview footer strip', () => {
	const html = getChatViewHtml({
		cspSource: 'vscode-resource:',
		cspNonce: 'test',
		markedJs: '',
		hljsJs: '',
		dompurifyJs: '',
		hljsCss: '',
		katexJs: '',
		katexCss: '',
		katexAutoRenderJs: '',
		mermaidJs: '',
	});

	it('uses the harness-footer check instead of deleting every rule', () => {
		expect(html).toContain('function stripOperationalFooter');
		expect(html).toContain('is still red');
		expect(html).not.toContain('---\\n[\\s\\S]*$');
	});
});
