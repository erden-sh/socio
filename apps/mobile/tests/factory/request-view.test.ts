import { describe, expect, it } from 'vitest';

import {
    LINE_VALUE,
    requestFromDetail,
    requestFromText,
    requestView,
    SHORT_COMMAND,
    shortCommand,
} from '../../src/factory/request-view';

const PUSH = { command: 'git push origin main', description: 'Push 2 commits to main' };

describe('requestView (factory-330)', () => {
    it('titles Bash by its description and shows the command whole', () => {
        expect(requestView('Bash', PUSH)).toEqual({
            title: 'Push 2 commits to main',
            command: 'git push origin main',
            lines: [],
        });
    });

    it('titles Bash with no description by a short form of its command', () => {
        const long = `pnpm exec vitest run ${'tests/a-very-long-file-name.test.ts '.repeat(4)}`;
        const view = requestView('Bash', { command: long });
        expect(view.title.length).toBeLessThanOrEqual(SHORT_COMMAND);
        expect(view.title.endsWith('…')).toBe(true);
        expect(view.command).toBe(long);
        expect(requestView('Bash', { command: 'cd app\npnpm build' }).title).toBe('cd app …');
        expect(requestView('Bash', { timeout: 5 }).title).toBe('Bash request');
    });

    it('keeps Bash fields other than the command and description as lines', () => {
        expect(requestView('Bash', { ...PUSH, timeout: 120000, run_in_background: true }).lines).toEqual([
            { key: 'timeout', value: '120000' },
            { key: 'run in background', value: 'true' },
        ]);
    });

    it('titles Edit, Write and MultiEdit by the file path, never the content', () => {
        for (const tool of ['Edit', 'Write', 'MultiEdit']) {
            const view = requestView(tool, { file_path: '/repo/app.config.ts', old_string: 'a', new_string: 'b' });
            expect(view).toEqual({ title: `${tool} /repo/app.config.ts`, command: null, lines: [] });
        }
        expect(requestView('Write', { content: 'x' }).title).toBe('Write request');
    });

    it('titles WebFetch by its URL', () => {
        const view = requestView('WebFetch', { url: 'https://example.com/docs', prompt: 'Find the limits' });
        expect(view.title).toBe('Fetch https://example.com/docs');
        expect(view.lines).toEqual([{ key: 'prompt', value: 'Find the limits' }]);
    });

    it('shows any other tool as key: value lines, never JSON braces around them', () => {
        const view = requestView('mcp__docs__search', { query: 'index', limit: 5, filters: { lang: 'en' } });
        expect(view.title).toBe('mcp__docs__search request');
        expect(view.lines).toEqual([
            { key: 'query', value: 'index' },
            { key: 'limit', value: '5' },
            { key: 'filters', value: '{"lang":"en"}' },
        ]);
    });

    it('cuts a long value to one line', () => {
        const [line] = requestView('Grep', { pattern: `a\n${'b'.repeat(400)}` }).lines;
        expect(line!.value.length).toBeLessThanOrEqual(LINE_VALUE);
        expect(line!.value).not.toContain('\n');
    });
});

describe('requestFromText (the waiting list)', () => {
    it('reads the list text, tool then JSON', () => {
        expect(requestFromText(`Bash ${JSON.stringify(PUSH)}`)).toEqual(requestView('Bash', PUSH));
        expect(requestFromText(`Bash ${JSON.stringify(PUSH, null, 2)}`).title).toBe('Push 2 commits to main');
    });

    it('reads the whole fields of JSON cut off at the list limit', () => {
        const raw = `Bash {"command":"git push origin main","description":"Push 2 commits to main","timeout":1`;
        const view = requestFromText(raw.slice(0, raw.length - 3));
        expect(view.title).toBe('Push 2 commits to main');
        expect(view.command).toBe('git push origin main');
        const cut = requestFromText('Bash {"command":"git push origin main","descrip');
        expect(cut.title).toBe('git push origin main');
        expect(requestFromText('Bash {"command":"git pu').title).toBe('Bash request');
        expect(requestFromText('Edit {"file_path":"/repo/a\\"b.ts","old_s').title).toBe('Edit /repo/a"b.ts');
    });

    it('keeps text that is not a tool and JSON as it is', () => {
        expect(requestFromText('Approve the deploy')).toEqual({
            title: 'Approve the deploy',
            command: null,
            lines: [],
        });
    });
});

describe('requestFromDetail (the approval detail)', () => {
    it('reads the broker’s printed input', () => {
        expect(requestFromDetail('Bash', JSON.stringify(PUSH, null, 2))).toEqual(requestView('Bash', PUSH));
    });

    it('shows input that is not a JSON object as one line under the tool', () => {
        expect(requestFromDetail('Task', 'look around\nthe repo')).toEqual({
            title: 'Task request',
            command: null,
            lines: [{ key: 'input', value: 'look around the repo' }],
        });
        expect(requestFromDetail('Task', '  ').lines).toEqual([]);
    });
});

describe('shortCommand', () => {
    it('keeps a short one-line command as it is', () => {
        expect(shortCommand('  ls -la  ')).toBe('ls -la');
    });
});
