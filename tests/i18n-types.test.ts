import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readEnglish, typesOf, writeIfChanged, writeTypes } from '../scripts/i18n-types.mjs';

// scripts/i18n-types.mjs: the typed keys (packages/i18n/src/resources.gen.ts) are generated before
// tsc runs and never committed, so pull requests that change different strings never conflict in
// one generated file (docs/I18N.md, "Typed keys").
const root = resolve(import.meta.dirname, '..');

const scratch = (files: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), 'socio-i18n-types-'));
    mkdirSync(join(dir, 'locales', 'en-US'), { recursive: true });
    for (const [ns, value] of Object.entries(files)) {
        writeFileSync(join(dir, 'locales', 'en-US', `${ns}.json`), JSON.stringify(value));
    }
    return dir;
};

describe('scripts/i18n-types.mjs', () => {
    it('types en-US as literal strings, namespaces sorted, keys quoted as oxfmt writes them', () => {
        const dir = scratch({
            'settings.language': { saved: 'Language: {{language}}' },
            common: { product: 'Socio', 'save-failed': "Couldn't save.", quote: 'Say "hi"', nested: { a: 'A' } },
        });
        const text = typesOf(readEnglish(join(dir, 'locales')));
        expect(text).toContain(
            [
                'export interface EnglishResources {',
                '    common: {',
                "        product: 'Socio';",
                "        'save-failed': \"Couldn't save.\";",
                '        quote: \'Say "hi"\';',
                '        nested: {',
                "            a: 'A';",
                '        };',
                '    };',
                "    'settings.language': {",
                "        saved: 'Language: {{language}}';",
                '    };',
                '}',
                '',
            ].join('\n'),
        );
    });

    it('writes only when the text changed, and leaves no temporary file', () => {
        const dir = scratch({ common: { product: 'Socio' } });
        const typesFile = join(dir, 'resources.gen.ts');
        const options = { localesDir: join(dir, 'locales'), typesFile };
        expect(writeTypes(options)).toBe(true);
        expect(writeTypes(options)).toBe(false);
        writeFileSync(join(dir, 'locales', 'en-US', 'common.json'), JSON.stringify({ product: 'Socio!' }));
        expect(writeTypes(options)).toBe(true);
        expect(readFileSync(typesFile, 'utf8')).toContain("product: 'Socio!';");
        expect(writeIfChanged(typesFile, 'x')).toBe(true);
        expect(readdirSync(dir).sort()).toEqual(['locales', 'resources.gen.ts']);
    });

    it("types every one of the repository's en-US namespaces, formatted as oxfmt would", () => {
        const english = readEnglish();
        const text = typesOf(english);
        expect(Object.keys(english).length).toBeGreaterThan(0);
        for (const ns of Object.keys(english)) {
            expect(text, ns).toMatch(new RegExp(`^    '?${ns.replaceAll('.', '\\.')}'?: \\{$`, 'm'));
        }
        const dir = mkdtempSync(join(tmpdir(), 'socio-i18n-types-'));
        const file = join(dir, 'resources.gen.ts');
        writeFileSync(file, text);
        const oxfmt = spawnSync(
            process.execPath,
            [join(root, 'node_modules/oxfmt/bin/oxfmt'), '--check', '-c', join(root, '.oxfmtrc.json'), file],
            { cwd: dir, encoding: 'utf8' },
        );
        expect(oxfmt.status, `${oxfmt.stdout}${oxfmt.stderr}`).toBe(0);
    });

    it('is ignored by git, so it is never committed', () => {
        const lines = readFileSync(join(root, '.gitignore'), 'utf8').split('\n');
        expect(lines).toContain('/packages/i18n/src/resources.gen.ts');
    });

    it.skipIf(!existsSync(join(root, '.git')))('makes i18n-build --check fail on a tracked types file', () => {
        // package.json stands in for a resources.gen.ts someone committed again.
        const run = spawnSync(
            process.execPath,
            ['--import', 'tsx', 'scripts/i18n-build.mjs', '--check', '--types', join(root, 'package.json')],
            { cwd: root, encoding: 'utf8' },
        );
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('is generated and must not be committed');
    });
});
