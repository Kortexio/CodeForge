import * as fs from 'fs';
import * as path from 'path';

const site = path.resolve(__dirname, '../../site');

function read(name: string): string {
	return fs.readFileSync(path.join(site, name), 'utf8');
}

describe('CodeForge public site', () => {
	it('is a Portuguese landing that states the problem, features, learning, and download', () => {
		const html = read('index.html');
		expect(html).toMatch(/<html lang="pt">/);
		expect(html).toMatch(/O modelo sozinho não termina o trabalho/);
		expect(html).toMatch(/id="problema"/);
		expect(html).toMatch(/A ferramenta parte/);
		expect(html).toMatch(/O fio perde-se/);
		expect(html).toMatch(/Diz “feito” cedo demais/);
		expect(html).toMatch(/id="funcionalidades"/);
		expect(html).toMatch(/href="\.\/aprender\.html"/);
		expect(html).toMatch(/id="download"/);
		expect(html).toMatch(/CodeForge-Setup-0\.3\.5-win32-x64\.exe/);
		expect(html).not.toMatch(/SignPath/);
		expect(html).not.toMatch(/The model is not the product/);
	});

	it('keeps the learning guide in Portuguese and points at the real docs', () => {
		const html = read('aprender.html');
		expect(html).toMatch(/<html lang="pt">/);
		expect(html).toMatch(/Do download ao primeiro check verde/);
		expect(html).toMatch(/docs\/harness-models\.md/);
		expect(html).toMatch(/docs\/architecture\.md/);
		expect(html).not.toMatch(/Coming soon/);
	});
});
