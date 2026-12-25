import { describe, expect, it } from 'vitest';

import {
    isToolText,
    requestFromDetail,
    requestFromText,
    requestView,
    requestWords,
    SHORT_COMMAND,
    shortCommand,
    taskRequest,
    wholeFields,
} from '../../src/factory/request-view';

const PUSH = { command: 'git push origin main', description: 'Push 2 commits to main' };

describe('requestView (factory-330)', () => {
    it('titles Bash by its description and shows the command whole', () => {
        expect(requestView('Bash', PUSH)).toEqual({
            title: 'Push 2 commits to main',
            command: 'git push origin main',
            lines: [],
            full: null,
        });
    });

    it('titles Bash with no description by a short form of its command, which still shows whole', () => {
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
            { key: 'run_in_background', value: 'true' },
        ]);
    });

    it('titles Edit, Write and MultiEdit by the file path, and keeps what they write (Sol r1 on #466)', () => {
        for (const tool of ['Edit', 'Write', 'MultiEdit']) {
            const view = requestView(tool, { file_path: '/repo/app.config.ts', old_string: 'a', new_string: 'b' });
            expect(view.title).toBe(`${tool} /repo/app.config.ts`);
            expect(view.lines).toEqual([
                { key: 'old_string', value: 'a' },
                { key: 'new_string', value: 'b' },
            ]);
        }
        // Two changes to one file never read alike.
        const one = requestView('Write', { file_path: '/repo/a.ts', content: 'export const a = 1;' });
        const two = requestView('Write', { file_path: '/repo/a.ts', content: 'export const a = 2;' });
        expect(one).not.toEqual(two);
        expect(requestView('Write', { content: 'x' }).title).toBe('Write request');
        expect(requestView('NotebookEdit', { notebook_path: '/n.ipynb', new_source: 'x' }).title).toBe(
            'NotebookEdit /n.ipynb',
        );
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

    it('never rewrites a value: spaces, line breaks and long text stay exactly (Sol r1 on #466)', () => {
        const query = `SELECT * FROM t WHERE name = 'a  b'\n  AND x = 1 ${'y'.repeat(400)}`;
        const view = requestView('mcp__db__query', { query, args: { name: 'a  b', note: 'one\ntwo' } });
        expect(view.lines).toEqual([
            { key: 'query', value: query },
            { key: 'args', value: '{"name":"a  b","note":"one\\ntwo"}' },
        ]);
    });
});

describe('requestFromText (the waiting list)', () => {
    it('reads the list text, tool then JSON', () => {
        expect(requestFromText(`Bash ${JSON.stringify(PUSH)}`)).toEqual(requestView('Bash', PUSH));
        expect(requestFromText(`Bash ${JSON.stringify(PUSH, null, 2)}`).title).toBe('Push 2 commits to main');
    });

    it('keeps every field that came whole in JSON cut off at the list limit (Sol r1 on #466)', () => {
        const view = requestFromText(
            'Bash {"command":"git push origin main","description":"Push 2 commits to main","timeo',
        );
        expect(view.title).toBe('Push 2 commits to main');
        expect(view.command).toBe('git push origin main');
        expect(requestFromText('Bash {"command":"git push origin main","descrip').title).toBe('git push origin main');
        expect(requestFromText('Bash {"command":"git pu').title).toBe('Bash request');
        expect(requestFromText('Edit {"file_path":"/repo/a\\"b, c.ts","old_s').title).toBe('Edit /repo/a"b, c.ts');
        const generic = requestFromText(
            'mcp__docs__search {"query":"index, all","filters":{"a":1,"b":2},"limit":5,"cur',
        );
        expect(generic.lines).toEqual([
            { key: 'query', value: 'index, all' },
            { key: 'filters', value: '{"a":1,"b":2}' },
            { key: 'limit', value: '5' },
        ]);
    });

    it('keeps text that is not a tool and JSON as it is', () => {
        expect(requestFromText('Approve the deploy')).toEqual({
            title: 'Approve the deploy',
            command: null,
            lines: [],
            full: null,
        });
    });
});

describe('wholeFields', () => {
    it('closes the object after its last whole top-level field, or gives nothing', () => {
        expect(wholeFields('{"a":"x,y","b":[1,2],"c":{"d":"e"},"f":"g')).toEqual({
            a: 'x,y',
            b: [1, 2],
            c: { d: 'e' },
        });
        expect(wholeFields('{"a":"\\",","b":1,"c')).toEqual({ a: '",', b: 1 });
        expect(wholeFields('{"a":"unfinished')).toEqual({});
    });

    it('keeps a value the cut falls right after, before its comma, but never a number (Sol r2 on #466)', () => {
        expect(wholeFields('{"a":"x","b":"done"')).toEqual({ a: 'x', b: 'done' });
        expect(wholeFields('{"a":"x","b":{"c":[1]}')).toEqual({ a: 'x', b: { c: [1] } });
        expect(wholeFields('{"a":"x","b":[1,2] ')).toEqual({ a: 'x', b: [1, 2] });
        expect(wholeFields('{"a":"x","b":true')).toEqual({ a: 'x', b: true });
        expect(wholeFields('{"a":"x","b":12')).toEqual({ a: 'x' });
        expect(wholeFields('{"a":"x","b":"say \\"')).toEqual({ a: 'x' });
        expect(wholeFields('{"a":"x","b"')).toEqual({ a: 'x' });
        expect(wholeFields('{"command":"git push"')).toEqual({ command: 'git push' });
    });

    it('reads a 600-character list text cut right after the command', () => {
        const command = `echo ${'x'.repeat(577)}`;
        const raw = `Bash ${JSON.stringify({ command, description: 'Long' })}`.slice(0, 600);
        expect(raw.endsWith('"')).toBe(true);
        const view = requestFromText(raw);
        expect(view.command).toBe(command);
        expect(view.title).toBe(shortCommand(command));
    });
});

describe('requestFromDetail (the approval detail)', () => {
    it('reads the broker’s printed input and keeps it whole for "Show the full request"', () => {
        const printed = JSON.stringify(PUSH, null, 2);
        expect(requestFromDetail('Bash', printed)).toEqual(requestView('Bash', PUSH, printed));
    });

    it('shows input that is not a JSON object exactly, under the tool', () => {
        expect(requestFromDetail('Task', 'look  around\nthe repo')).toEqual({
            title: 'Task request',
            command: null,
            lines: [{ key: 'input', value: 'look  around\nthe repo' }],
            full: 'look  around\nthe repo',
        });
        expect(requestFromDetail('Task', '  ').lines).toEqual([]);
    });
});

describe('shortCommand', () => {
    it('keeps a short one-line command as it is', () => {
        expect(shortCommand('  ls -la  ')).toBe('ls -la');
    });
});

describe('taskRequest (a task approval, factory-332)', () => {
    const DETAIL = { tool: 'Bash', input: JSON.stringify(PUSH, null, 2) };

    it('reads the list text before the detail loads, the detail once it has', () => {
        const text = `Bash ${JSON.stringify(PUSH)}`;
        expect(taskRequest(text, null)).toEqual(requestFromText(text));
        expect(taskRequest(text, DETAIL)).toEqual(requestFromDetail('Bash', DETAIL.input));
        expect(taskRequest('', DETAIL).title).toBe('Push 2 commits to main');
    });

    it("keeps the broker's own sentence as the title, never the tool's JSON", () => {
        expect(taskRequest('Push to main', null).title).toBe('Push to main');
        const view = taskRequest('Push to main', DETAIL);
        expect(view.title).toBe('Push to main');
        expect(view.command).toBe('git push origin main');
    });

    it("keeps what a sentence's title would have said as a line: path, URL, description (Sol r1 on #467)", () => {
        const edit = taskRequest('Update the project', {
            tool: 'Edit',
            input: '{"file_path":"/work/app/config.ts","old_string":"false","new_string":"true"}',
        });
        expect(edit.title).toBe('Update the project');
        expect(edit.lines).toEqual([
            { key: 'file_path', value: '/work/app/config.ts' },
            { key: 'old_string', value: 'false' },
            { key: 'new_string', value: 'true' },
        ]);
        const fetch = taskRequest('Read the docs', { tool: 'WebFetch', input: '{"url":"https://example.com/a"}' });
        expect(fetch.lines).toEqual([{ key: 'url', value: 'https://example.com/a' }]);
        const bash = taskRequest('Push to main', DETAIL);
        expect(bash.command).toBe('git push origin main');
        expect(bash.lines).toEqual([{ key: 'description', value: 'Push 2 commits to main' }]);
        const plain = taskRequest('Push it', { tool: 'Bash', input: 'git push' });
        expect(plain).toMatchObject({ title: 'Push it', command: 'git push', lines: [] });
    });

    it('says a whole request in one go for a screen reader', () => {
        expect(requestWords(taskRequest('mcp__docs__search {"query":"alpha","limit":5}', null))).toBe(
            'mcp__docs__search request. query: alpha. limit: 5',
        );
        expect(requestWords(requestView('Bash', PUSH))).toBe('Push 2 commits to main. git push origin main');
    });

    it('takes a Bash input that is not JSON as its command', () => {
        expect(requestFromDetail('Bash', 'git push origin gates/arm64-images')).toEqual({
            title: 'git push origin gates/arm64-images',
            command: 'git push origin gates/arm64-images',
            lines: [],
            full: 'git push origin gates/arm64-images',
        });
    });

    it('tells the broker text from a sentence', () => {
        expect(isToolText('Bash {"command":"ls"}')).toBe(true);
        expect(isToolText('Push 3 commits to example/plugins#31')).toBe(false);
    });
});
