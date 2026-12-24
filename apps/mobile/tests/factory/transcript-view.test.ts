import { describe, expect, it } from 'vitest';

import {
    diffLines,
    diffText,
    findGroup,
    groupLabel,
    groupLine,
    liveSubtitle,
    type ToolGroup,
    transcriptRows,
    TURN_FAILED,
    workingLine,
} from '../../src/factory/transcript-view';
import type { TranscriptItem } from '../../src/net/factory/transcript';

// What an interactive session's screen makes of its transcript (board S2 and S5): rows, the runs of
// tool calls with their results, their words, the diffs and the details sheet.

const T = 1_800_000_000_000;
let n = 0;
const id = () => `i${(n += 1)}`;
const user = (text: string): TranscriptItem => ({ id: id(), at: T, kind: 'user', text, more: false });
const assistant = (text: string): TranscriptItem => ({ id: id(), at: T, kind: 'assistant', text, more: false });
const tool = (name: string, input: unknown, use: string | null, at = T, more = false): TranscriptItem => ({
    id: id(),
    at,
    kind: 'tool',
    name,
    input: typeof input === 'string' ? input : JSON.stringify(input),
    more,
    toolUseId: use,
});
const result = (use: string, text: string, at = T, error = false, more = false): TranscriptItem => ({
    id: id(),
    at,
    kind: 'tool-result',
    toolUseId: use,
    text,
    more,
    error,
});

const groups = (items: readonly TranscriptItem[]): ToolGroup[] =>
    transcriptRows(items).flatMap((row) => (row.kind === 'tools' ? [row.group] : []));

describe('the rows', () => {
    it('are messages, and each run of calls of one kind is one row, broken by text and by another kind', () => {
        const rows = transcriptRows([
            user('Do it'),
            tool('Bash', { command: 'ls' }, 'a'),
            result('a', 'x'),
            tool('Bash', { command: 'pwd' }, 'b'),
            result('b', '/'),
            tool('Read', { file_path: '/w/app.ts' }, 'c'),
            assistant('Done'),
            tool('Bash', { command: 'git status' }, 'd'),
            { id: id(), at: T, kind: 'turn-end', ok: true },
            { id: id(), at: T, kind: 'turn-end', ok: false },
            { id: id(), at: T, kind: 'note', text: 'Moved to another account' },
        ]);
        expect(
            rows.map((row) => (row.kind === 'tools' ? row.group.title : row.kind === 'message' ? row.text : row.text)),
        ).toEqual([
            'Do it',
            'Ran 2 commands',
            'Read a file',
            'Done',
            'Ran a command',
            TURN_FAILED,
            'Moved to another account',
        ]);
    });

    it('pairs each result with its call by tool_use_id, wherever it comes, and counts what failed or still runs', () => {
        const [group] = groups([
            tool('Bash', { command: 'pnpm test' }, 'a', T),
            tool('Bash', { command: 'pnpm lint' }, 'b', T + 1000),
            tool('Bash', { command: 'pnpm gate' }, 'c', T + 2000),
            result('b', 'lint ok', T + 3000),
            result('a', '1 failed', T + 12_000, true),
        ]);
        expect(group?.calls.map((call) => call.result?.text ?? null)).toEqual(['1 failed', 'lint ok', null]);
        expect(group).toMatchObject({ failed: 1, running: 1, tookMs: null, detail: 'pnpm test' });
        expect(groupLine(group!)).toBe('pnpm test · 1 failed · 1 running');
    });

    it('says how long a finished run took, and leaves out under a second', () => {
        const [slow] = groups([tool('Bash', { command: 'make' }, 'a', T), result('a', 'ok', T + 3000)]);
        expect(groupLine(slow!)).toBe('make · 3 s');
        const [quick] = groups([tool('Bash', { command: 'ls' }, 'a', T), result('a', 'ok', T)]);
        expect(groupLine(quick!)).toBe('ls');
    });

    it('runs other tools together only by name, with an MCP tool named by its own part', () => {
        const found = groups([
            tool('mcp__docs__search', { query: 'icons' }, 'a'),
            tool('mcp__docs__search', { query: 'tabs' }, 'b'),
            tool('mcp__docs__fetch', { url: 'x' }, 'c'),
        ]);
        expect(found.map((group) => group.title)).toEqual(['Used search 2 times', 'Used fetch']);
        expect(found[0]?.icon).toBe('wrench');
    });

    it('words each kind, counting files once', () => {
        const titles = [
            [
                tool('Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }, 'a'),
                tool('Edit', { file_path: '/a.ts', old_string: 'b', new_string: 'c' }, 'b'),
            ],
            [tool('Grep', { pattern: 'TODO' }, 'a')],
            [tool('WebFetch', { url: 'https://example.com' }, 'a'), tool('WebSearch', { query: 'x' }, 'b')],
            [tool('Task', { description: 'Review it' }, 'a')],
            [tool('TodoWrite', { todos: [] }, 'a')],
        ].map((items) => groups(items)[0]?.title);
        expect(titles).toEqual([
            'Edited a file',
            'Searched once',
            'Looked up 2 pages',
            'Ran a subagent',
            'Updated the plan',
        ]);
    });

    it('counts the lines an edit run adds and removes, from the calls themselves', () => {
        const [group] = groups([
            tool('Edit', { file_path: '/w/app.config.ts', old_string: 'a\nb\nc', new_string: 'a\nB\nc\nd' }, 'a'),
            result('a', 'updated'),
            tool('Write', { file_path: '/w/README.md', content: 'one\ntwo\n' }, 'b'),
            result('b', 'File created successfully at: /w/README.md'),
        ]);
        expect(group).toMatchObject({
            title: 'Edited 2 files',
            added: 4,
            removed: 1,
            detail: 'app.config.ts, README.md',
        });
        expect(groupLabel(group!)).toBe('Edited 2 files, 4 lines added, 1 removed, app.config.ts, README.md');
    });

    it('counts only the edits that went through: not a failed one, nor one still running', () => {
        const edit = (use: string) =>
            tool('Edit', { file_path: `/w/${use}.ts`, old_string: 'a', new_string: 'b' }, use);
        const [some] = groups([
            edit('a'),
            result('a', 'updated'),
            edit('b'),
            result('b', 'old_string not found', T, true),
        ]);
        expect(some).toMatchObject({ added: 1, removed: 1, failed: 1 });
        const [none] = groups([edit('c'), result('c', 'old_string not found', T, true), edit('d')]);
        expect(none).toMatchObject({ added: null, removed: null, failed: 1, running: 1 });
    });

    it("has no counts when an input can't say what changed", () => {
        const counted = (name: string, input: unknown, said = 'updated') =>
            groups([tool(name, input, 'a'), result('a', said)])[0];
        expect(
            counted('Edit', { file_path: '/w/a', old_string: 'a', new_string: 'b', replace_all: true }),
        ).toMatchObject({
            added: null,
        });
        expect(
            counted('MultiEdit', {
                file_path: '/w/a',
                edits: [
                    { old_string: 'a', new_string: 'b' },
                    { old_string: 'c', new_string: 'd', replace_all: true },
                ],
            }),
        ).toMatchObject({ added: null });
        expect(
            counted('MultiEdit', { file_path: '/w/a', edits: [{ old_string: 'a', new_string: 'b\nc' }] }),
        ).toMatchObject({ added: 2, removed: 1 });
        // A Write counts only when it created the file: over one that existed it replaced lines it never names.
        expect(
            counted('Write', { file_path: '/w/a', content: 'x\ny' }, 'The file /w/a has been updated.'),
        ).toMatchObject({
            added: null,
        });
        expect(
            counted('Write', { file_path: '/w/a', content: 'x\ny' }, 'File created successfully at: /w/a'),
        ).toMatchObject({
            added: 2,
            removed: 0,
        });
        // A notebook cell inserted is all new; one replaced or deleted had a source the input leaves out.
        expect(counted('NotebookEdit', { notebook_path: '/w/n', new_source: 'x', edit_mode: 'insert' })).toMatchObject({
            added: 1,
            removed: 0,
        });
        expect(counted('NotebookEdit', { notebook_path: '/w/n', new_source: 'x', edit_mode: 'replace' })).toMatchObject(
            {
                added: null,
            },
        );
        expect(counted('NotebookEdit', { notebook_path: '/w/n', new_source: '', edit_mode: 'delete' })).toMatchObject({
            added: null,
        });
    });

    it('says a call with no result is unfinished once its turn ended, and running before that', () => {
        const end = (ok: boolean): TranscriptItem => ({ id: id(), at: T, kind: 'turn-end', ok });
        for (const ok of [true, false]) {
            const [stopped, going] = groups([
                tool('Bash', { command: 'pnpm gate' }, 'a'),
                end(ok),
                tool('Bash', { command: 'ls' }, 'b'),
            ]);
            expect(stopped).toMatchObject({ running: 0, unfinished: 1 });
            expect(groupLine(stopped!)).toBe('pnpm gate · unfinished');
            expect(going).toMatchObject({ running: 1, unfinished: 0 });
            expect(groupLine(going!)).toBe('ls · running');
        }
        const [two] = groups([
            tool('Bash', { command: 'a' }, 'a'),
            tool('Bash', { command: 'b' }, 'b'),
            result('b', 'ok'),
            end(false),
        ]);
        expect(groupLine(two!)).toBe('a · 1 unfinished');
    });

    it('has no counts for an edit whose input the broker cut', () => {
        const [group] = groups([tool('Edit', '{"file_path":"/w/a.ts","old_str', 'a', T, true)]);
        expect(group).toMatchObject({ added: null, removed: null });
    });

    it('finds a run by its key, or none', () => {
        const rows = transcriptRows([tool('Bash', { command: 'ls' }, 'a')]);
        const key = rows[0]?.key ?? '';
        expect(findGroup(rows, key)?.title).toBe('Ran a command');
        expect(findGroup(rows, 'gone')).toBe(null);
    });
});

describe('diffs', () => {
    it('keep the lines both sides share, and mark the rest', () => {
        expect(diffLines('a\nb\nc', 'a\nx\nc\nd')).toEqual([
            { kind: 'same', text: 'a' },
            { kind: 'del', text: 'b' },
            { kind: 'add', text: 'x' },
            { kind: 'same', text: 'c' },
            { kind: 'add', text: 'd' },
        ]);
        expect(diffLines('', 'new')).toEqual([{ kind: 'add', text: 'new' }]);
        expect(diffText(diffLines('a', 'b'))).toBe('- a\n+ b');
    });

    it('past a size, take the old lines out and put the new ones in, without working it out', () => {
        const big = Array.from({ length: 600 }, (_, k) => `line ${k}`).join('\n');
        const diff = diffLines(big, `${big}\nmore`);
        expect(diff.filter((line) => line.kind === 'del')).toHaveLength(600);
        expect(diff.filter((line) => line.kind === 'add')).toHaveLength(601);
    });
});

describe('the bar and the working line', () => {
    it('says the state and the account under the name', () => {
        expect(liveSubtitle('Working', 'Claude main')).toBe('Working · Claude main');
        expect(liveSubtitle('Idle', null)).toBe('Idle');
    });

    it('counts how long it has worked, in seconds, minutes, then hours', () => {
        expect(workingLine(T, T + 12_400)).toBe('Working · 12 s');
        expect(workingLine(T, T + 3 * 60_000)).toBe('Working · 3 min');
        expect(workingLine(T, T + 2 * 3_600_000)).toBe('Working · 2 h');
        expect(workingLine(T + 5000, T)).toBe('Working · 0 s');
        expect(workingLine(null, T)).toBe('Working');
    });
});
