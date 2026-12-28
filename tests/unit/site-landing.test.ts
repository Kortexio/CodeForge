import * as fs from 'fs';
import * as path from 'path';

const site = path.resolve(__dirname, '../../site');

function read(name: string): string {
    return fs.readFileSync(path.join(site, name), 'utf8');
}

function i18nKeys(source: string, lang: 'pt' | 'en'): string[] {
    const start = source.search(new RegExp(`(?:^|\\n)[ \\t]*${lang}: \\{`));
    if (start < 0) {
        return [];
    }
    const from = source.slice(start);
    const block = lang === 'pt' ? from.split(/\n[ \t]*en: \{/)[0] : from.split(/\n\};/)[0];
    return [...block.matchAll(/'([^']+)':/g)].map(match => match[1]);
}

describe('CodeForge public site', () => {
    it('defaults to English and states the problem, features, learning, and download', () => {
        const html = read('index.html');
        expect(html).toMatch(/<html lang="en">/);
        expect(html).toMatch(/The model alone does not finish the job/);
        expect(html).toMatch(/id="problema"/);
        expect(html).toMatch(/The tool breaks/);
        expect(html).toMatch(/The thread is lost/);
        expect(html).toMatch(/It says “done” too early/);
        expect(html).toMatch(/The model invents/);
        expect(html).toMatch(/The harness stops hallucination/);
        expect(html).toMatch(/id="produto"/);
        expect(html).toMatch(/src="\.\/assets\/ide\.png"/);
        expect(html).toMatch(/src="\.\/assets\/agent\.png"/);
        expect(html).toMatch(/src="\.\/assets\/ide-agent\.png"/);
        expect(html).toMatch(/IDE mode/);
        expect(html).toMatch(/Agent mode/);
        expect(fs.existsSync(path.join(site, 'assets', 'ide.png'))).toBe(true);
        expect(fs.existsSync(path.join(site, 'assets', 'agent.png'))).toBe(true);
        expect(fs.existsSync(path.join(site, 'assets', 'ide-agent.png'))).toBe(true);
        expect(html).toMatch(/id="funcionalidades"/);
        expect(html).toMatch(/href="\.\/aprender\.html"/);
        expect(html).toMatch(/id="download"/);
        expect(html).toMatch(/CodeForge-Setup-0\.3\.5-win32-x64\.exe/);
        expect(html).toMatch(/CodeForge-0\.3\.5-linux-amd64\.deb/);
        expect(html).toMatch(/CodeForge-0\.3\.5-darwin-arm64\.dmg/);
        expect(html).toMatch(/CodeForge-0\.3\.5-darwin-x64\.dmg/);
        expect(html).toMatch(/data-lang="en" aria-pressed="true"/);
        expect(html.indexOf('data-lang="en"')).toBeLessThan(html.indexOf('data-lang="pt"'));
        expect(html).toMatch(/href="\.\/code-signing\.html"/);
        expect(html).toMatch(/href="\.\/privacy\.html"/);
        expect(html).toMatch(/Code signing policy/);
        expect(html).toMatch(/Windows installer is unsigned/);
        expect(html).toMatch(/macOS app is unsigned/);
        expect(html).toMatch(/Windows, Linux, and macOS/);
        expect(html).not.toMatch(/The model is not the product/);
        expect(html).not.toMatch(/installers are code-signed/i);
    });

    it('publishes the SignPath code signing policy and the privacy policy without claiming a signed installer', () => {
        const signing = read('code-signing.html');
        const privacy = read('privacy.html');
        const policy = fs.readFileSync(path.resolve(__dirname, '../../docs/CODE_SIGNING.md'), 'utf8');
        const privacyDoc = fs.readFileSync(path.resolve(__dirname, '../../docs/PRIVACY.md'), 'utf8');
        const readme = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8');

        expect(signing).toMatch(/Code signing policy/);
        expect(signing).toMatch(
            /Free code signing provided by SignPath\.io, certificate by SignPath Foundation/
        );
        expect(signing).toMatch(/unsigned/);
        expect(signing).toMatch(/Vitor Castro/);
        expect(signing).not.toMatch(/installers are code-signed/i);
        expect(privacy).toMatch(/Privacy policy/);
        expect(privacy).toMatch(/does not require an account/);
        expect(policy).toMatch(/Code signing policy/);
        expect(policy).toMatch(
            /Free code signing provided by \[SignPath\.io\]\(https:\/\/signpath\.io\/\), certificate by \[SignPath Foundation\]\(https:\/\/signpath\.org\/\)/
        );
        expect(policy).toMatch(/unsigned/);
        expect(privacyDoc).toMatch(/does not require an account/);
        expect(readme).toMatch(/Code signing policy/);
        expect(readme).toMatch(/docs\/CODE_SIGNING\.md/);
        expect(readme).toMatch(/docs\/PRIVACY\.md/);
        expect(readme).toMatch(/unsigned/);
    });

    it('keeps Portuguese as a complete second language on the same pages', () => {
        const home = read('index.html');
        const learn = read('aprender.html');
        const missing = read('404.html');
        const signing = read('code-signing.html');
        const privacy = read('privacy.html');
        const i18n = read('i18n.js');

        for (const html of [home, learn, missing, signing, privacy]) {
            expect(html).toMatch(/<html lang="en">/);
            expect(html).toMatch(/data-lang="en"/);
            expect(html).toMatch(/data-lang="pt"/);
            expect(html.indexOf('data-lang="en"')).toBeLessThan(html.indexOf('data-lang="pt"'));
            expect(html).toMatch(/src="\.\/i18n\.js"/);
        }

        expect(learn).toMatch(/From download to the first green check/);
        expect(learn).toMatch(/docs\/harness-models\.md/);
        expect(learn).toMatch(/docs\/architecture\.md/);
        expect(learn).not.toMatch(/Coming soon/);

        expect(i18n).toMatch(/O modelo sozinho não termina o trabalho/);
        expect(i18n).toMatch(/O problema não é só o modelo/);
        expect(i18n).toMatch(/A ferramenta quebra/);
        expect(i18n).toMatch(/O contexto se perde/);
        expect(i18n).toMatch(/Diz “pronto” cedo demais/);
        expect(i18n).toMatch(/O modelo inventa/);
        expect(i18n).toMatch(/O harness corta a alucinação/);
        expect(i18n).toMatch(/hallucination/);
        expect(i18n).toMatch(/alucinação/);
        expect(i18n).toMatch(/Da instalação até os testes passarem/);
        expect(i18n).not.toMatch(/verificação verde/i);
        expect(i18n).not.toMatch(/falhanço/i);
        expect(i18n).not.toMatch(/teste verde/i);
        expect(i18n).toMatch(/return 'en'/);
        expect(i18n).toMatch(/detectLang/);
        expect(i18n).toMatch(/applyLang/);

        const ptKeys = i18nKeys(i18n, 'pt');
        const enKeys = i18nKeys(i18n, 'en');
        expect(ptKeys.length).toBeGreaterThan(80);
        expect(enKeys).toEqual(ptKeys);

        const used = [
            ...`${home}\n${learn}\n${missing}\n${signing}\n${privacy}`.matchAll(
                /data-i18n(?:-html|-aria|-alt)?="([^"]+)"/g
            ),
        ].map(match => match[1]);
        for (const key of used) {
            expect(ptKeys).toContain(key);
            expect(enKeys).toContain(key);
        }
    });
});
