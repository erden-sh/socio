import { describe, expect, it } from 'vitest';

import {
    detailsText,
    diffLines,
    diffText,
    findGroup,
    groupLabel,
    groupLine,
    INPUT_CUT,
    liveSubtitle,
    NO_OUTPUT_YET,
    NO_RESULT,
    OUTPUT_CUT,
    shortPaths,
    SHOWN_LINES,
    textBlock,
    toolDetails,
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

describe('the details sheet', () => {
    it('has a card per call: a command with its output, cut to its first lines, and the whole to copy', () => {
        const long = Array.from({ length: SHOWN_LINES + 5 }, (_, k) => `out ${k}`).join('\n');
        const [group] = groups([
            tool('Bash', { command: 'pnpm test', description: 'Run the tests' }, 'a', T),
            result('a', long, T + 3000, true, true),
        ]);
        const details = toolDetails(group!, T + 5 * 60_000);
        expect(details.title).toBe('Ran a command');
        expect(details.subtitle).toBe('3 s · 1 failed · 5 min ago');
        const [section] = details.sections;
        expect(section).toMatchObject({ heading: 'Run the tests', failed: true, badge: null, diff: null });
        expect(section?.input?.text).toBe('$ pnpm test');
        expect(section?.output).toMatchObject({ error: true, hiddenLines: 5, text: long });
        expect(section?.output?.shown.split('\n')).toHaveLength(SHOWN_LINES);
        expect(section?.notes).toEqual([OUTPUT_CUT]);
    });

    it('shows an edit as its diff, with the file and its counts, and the output only when it failed', () => {
        const [group] = groups([
            tool('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 'a'),
            result('a', 'The file /w/a.ts has been updated.'),
            tool('Edit', { file_path: '/w/b.ts', old_string: 'x', new_string: 'y' }, 'b'),
            result('b', 'String to replace not found.', T, true),
        ]);
        const [ok, failed] = toolDetails(group!, T).sections;
        expect(ok).toMatchObject({ heading: 'a.ts', path: true, badge: '+1 −1', output: null, input: null, notes: [] });
        expect(ok?.diff).toHaveLength(2);
        // A failed edit keeps its diff (what was sent) but no counts: it changed nothing.
        expect(failed).toMatchObject({ failed: true, badge: null });
        expect(failed?.diff).toHaveLength(2);
        expect(failed?.output?.text).toBe('String to replace not found.');
    });

    it("shows a read's or a search's input as sent when the broker cut it", () => {
        for (const name of ['Read', 'NotebookRead', 'Grep', 'Glob', 'LS']) {
            const [group] = groups([tool(name, '{"path":"/w/a', 'a', T, true)]);
            const [section] = toolDetails(group!, T).sections;
            expect(section?.input?.text, name).toBe('{"path":"/w/a');
            expect(section?.notes, name).toContain(INPUT_CUT);
        }
        const [read] = groups([tool('Read', { file_path: '/w/a.ts' }, 'a')]);
        expect(toolDetails(read!, T).sections[0]?.input).toBe(null);
        const [search] = groups([tool('Grep', { pattern: 'todo' }, 'a')]);
        expect(toolDetails(search!, T).sections[0]).toMatchObject({ heading: 'todo', input: null });
    });

    it('says a call whose turn ended had no result, not that it has none yet', () => {
        const [group] = groups([
            tool('Bash', { command: 'pnpm gate' }, 'a'),
            { id: 'e', at: T, kind: 'turn-end', ok: false },
        ]);
        const details = toolDetails(group!, T);
        expect(details.sections[0]?.notes).toEqual([NO_RESULT]);
        expect(details.subtitle).toMatch(/^1 unfinished · /);
    });

    it('says what is cut or missing: an input the broker cut shows as sent, and a call still running has no output yet', () => {
        const [group] = groups([tool('Edit', '{"file_path":"/w/a.ts","old_str', 'a', T, true)]);
        const [section] = toolDetails(group!, T).sections;
        expect(section?.diff).toBe(null);
        expect(section?.input?.text).toBe('{"file_path":"/w/a.ts","old_str');
        expect(section?.notes).toContain(INPUT_CUT);
        expect(section?.notes).toContain(NO_OUTPUT_YET);
    });

    it('shows another tool with its input as indented JSON', () => {
        const [group] = groups([tool('mcp__docs__search', { query: 'icons' }, 'a'), result('a', '3 pages')]);
        const [section] = toolDetails(group!, T).sections;
        expect(section?.heading).toBe('search: query: icons');
        expect(section?.input?.text).toBe('{\n  "query": "icons"\n}');
        expect(section?.output?.text).toBe('3 pages');
    });

    it('cuts a block at a line count and says how many lines it left out', () => {
        expect(textBlock('a\nb\nc', false, 2)).toEqual({
            text: 'a\nb\nc',
            shown: 'a\nb',
            hiddenLines: 1,
            error: false,
        });
        expect(textBlock('a\n\n', false, 2).hiddenLines).toBe(0);
    });
});

describe('paths in the sheet', () => {
    it('read from the folder they all share, by whole folders, and a single one as its name', () => {
        expect([
            ...shortPaths([
                '/home/ada/web/app.config.ts',
                '/home/ada/web/assets/icon.png',
                '/home/ada/web/app.config.ts',
            ]),
        ]).toEqual([
            ['/home/ada/web/app.config.ts', 'app.config.ts'],
            ['/home/ada/web/assets/icon.png', 'assets/icon.png'],
        ]);
        expect([...shortPaths(['/w/app-a/x.ts', '/w/app-b/y.ts'])].map(([, short]) => short)).toEqual([
            'app-a/x.ts',
            'app-b/y.ts',
        ]);
        expect(shortPaths(['/w/web/a.ts']).get('/w/web/a.ts')).toBe('a.ts');
        expect(shortPaths([]).size).toBe(0);
    });

    it("shorten an edit run's headings, and leave a command's alone", () => {
        const [edits] = groups([
            tool('Edit', { file_path: '/home/ada/web/app.config.ts', old_string: 'a', new_string: 'b' }, 'a'),
            tool('Write', { file_path: '/home/ada/web/assets/README.md', content: 'x' }, 'b'),
        ]);
        expect(toolDetails(edits!, T).sections.map((section) => section.heading)).toEqual([
            'app.config.ts',
            'assets/README.md',
        ]);
        const [command] = groups([tool('Bash', { command: 'ls /home/ada/web' }, 'c')]);
        expect(toolDetails(command!, T).sections[0]).toMatchObject({ heading: 'ls /home/ada/web', path: false });
    });
});

describe('what Share sends', () => {
    it('is each call: the command line, or the file and its diff', () => {
        const [command] = groups([tool('Bash', { command: 'pnpm gate', description: 'Run the gate' }, 'a')]);
        expect(detailsText(toolDetails(command!, T))).toBe(`Run the gate\n$ pnpm gate\n${NO_OUTPUT_YET}`);
        const [edit] = groups([
            tool('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 'a'),
            tool('Edit', { file_path: '/w/b.ts', old_string: 'c', new_string: 'd' }, 'b'),
        ]);
        expect(detailsText(toolDetails(edit!, T))).toBe(
            ['a.ts', '- a', '+ b', NO_OUTPUT_YET, '', 'b.ts', '- c', '+ d', NO_OUTPUT_YET].join('\n'),
        );
    });

    it('keeps what failed, the whole output and what is cut', () => {
        const [edit] = groups([
            tool('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }, 'a'),
            result('a', 'The file /w/a.ts has been updated.'),
            tool('Edit', { file_path: '/w/b.ts', old_string: 'c', new_string: 'd' }, 'b'),
            result('b', 'String to replace not found.', T, true),
        ]);
        expect(detailsText(toolDetails(edit!, T))).toBe(
            [
                'a.ts +1 −1',
                '- a',
                '+ b',
                '',
                'b.ts',
                'Failed.',
                '- c',
                '+ d',
                'Output',
                'String to replace not found.',
            ].join('\n'),
        );
        const long = Array.from({ length: SHOWN_LINES + 5 }, (_, i) => `line ${i}`).join('\n');
        const [command] = groups([tool('Bash', { command: 'pnpm gate' }, 'c'), result('c', long, T, true, true)]);
        const shared = detailsText(toolDetails(command!, T));
        expect(shared).toBe(['pnpm gate', 'Failed.', '$ pnpm gate', 'Output', long, OUTPUT_CUT].join('\n'));
        const [read] = groups([tool('Read', { file_path: '/w/a.ts' }, 'd'), result('d', 'x = 1')]);
        expect(detailsText(toolDetails(read!, T))).toBe('a.ts\nOutput\nx = 1');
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
