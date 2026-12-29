import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { withheldResult } from '@socio/foundation/context/room-context';
import { createI18n } from '@socio/i18n';
import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { lightToolResult } from '@socio/shared/chat/chat-history';
import {
    LABELED_TOOLS,
    sayToolLine,
    TOOL_ICONS,
    TOOL_LABELS_NS,
    toolLabel,
    type Args,
    type ToolLabelText,
    type ToolLine,
    type ToolTranslate,
} from '@socio/shared/runs/tool-labels';
import { TOOL_OUTCOMES, type ToolOutcome } from '@socio/shared/runs/tool-outcomes';
import {
    callResults,
    formatDuration,
    toolOutcome,
    turnSteps,
    turnTrouble,
    type ToolStep,
} from '@socio/shared/runs/turn-steps';

// A turn's trace as the web and the app show it (CB-72): how a
// tool step ended, its label in plain words and the icon it names. The
// words are `chat.tools` keys with their values, which each client says
// in its reader's language (socio-149); here in en-US, as it reads.

const ENGLISH = JSON.parse(
    readFileSync(join(import.meta.dirname, `../packages/i18n/locales/en-US/${TOOL_LABELS_NS}.json`), 'utf8'),
) as Dictionary;

/** A `t` over `chat.tools` in `locale`, unescaped as in React and the app; en-US for what it lacks. */
function translator(locale: string, resources: Record<string, Dictionary> = {}): ToolTranslate {
    const i18n = createI18n({
        locale,
        namespaces: [TOOL_LABELS_NS],
        resources: {
            'en-US': { [TOOL_LABELS_NS]: ENGLISH },
            ...Object.fromEntries(Object.entries(resources).map(([tag, dict]) => [tag, { [TOOL_LABELS_NS]: dict }])),
        },
        escapeValue: false,
    });
    return i18n.t.bind(i18n) as unknown as ToolTranslate;
}

const english = translator('en-US');

/** A label's verb and detail in en-US, as a client shows them. */
const en = ({ verb, detail, ...rest }: ToolLabelText) => ({
    ...rest,
    verb: sayToolLine(english, verb),
    ...(detail === undefined ? {} : { detail: sayToolLine(english, detail) }),
});

const words = Object.keys(TOOL_OUTCOMES) as ToolOutcome[];
const REFUSALS = words.filter((word) => TOOL_OUTCOMES[word] === 'refused');

it('counts a turn’s failed steps and the files its uploads left out, for the folded line', () => {
    const step = (name: string, args: unknown, result?: unknown): ToolStep => ({
        kind: 'tool',
        id: name,
        call: { id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } },
        ...(result === undefined ? {} : { result: typeof result === 'string' ? result : JSON.stringify(result) }),
        span: {},
    });
    const upload = (files: string[], missing: string[], extra: object = {}, spaceId = 's1') =>
        step(
            'space_media_upload',
            { spaceId, files: files.map((path) => ({ path })) },
            {
                uploaded: files.length - missing.length,
                reused: 0,
                failed: missing.length,
                ...(missing.length ? { missing: missing.map((path) => ({ path, error: 'PRIVATE why' })) } : {}),
                ...extra,
            },
        );
    const partly = upload(['a', 'b', 'c'], ['b', 'c']);
    expect(turnTrouble([partly], false)).toEqual({ failed: 0, filesMissing: 2 });
    // While the turn runs, the socio may still upload them.
    expect(turnTrouble([partly], true)).toEqual({ failed: 0, filesMissing: 0 });
    // Stored by a later upload of the turn, or not; the same path in another Space is another file.
    expect(turnTrouble([partly, upload(['b', 'c'], [])], false).filesMissing).toBe(0);
    expect(turnTrouble([partly, upload(['b', 'c'], ['c'])], false).filesMissing).toBe(1);
    expect(turnTrouble([partly, upload(['b', 'c'], [], {}, 's2')], false).filesMissing).toBe(2);
    // A step that stored nothing failed: it counts once, as that, and takes nothing back.
    const none = upload(['b', 'c'], ['b', 'c'], { status: 'failed', message: 'None of the 2 files were uploaded.' });
    expect(turnTrouble([none], false)).toEqual({ failed: 1, filesMissing: 0 });
    expect(turnTrouble([partly, none], false)).toEqual({ failed: 1, filesMissing: 2 });
    // Files that wait on their approval card aren't missing, nor stored yet.
    const waits = upload(['b', 'c'], [], { status: 'pending_approval', uploaded: 0, failed: 2 });
    expect(turnTrouble([waits], false)).toEqual({ failed: 0, filesMissing: 0 });
    expect(turnTrouble([partly, waits], false).filesMissing).toBe(2);
    // Other tools' `missing` is their own.
    expect(turnTrouble([step('data_query', {}, { missing: [{ path: 'a' }] })], false).filesMissing).toBe(0);

    // A stored chat's preview keeps which files, never why; another person in a room is told neither.
    const light = lightToolResult(partly.result!);
    expect(light).not.toContain('PRIVATE');
    expect(turnTrouble([{ ...partly, result: light }], false)).toEqual({ failed: 0, filesMissing: 2 });
    const withheld = (one: ToolStep) => ({ ...one, result: withheldResult('space_media_upload', one.result) });
    expect(turnTrouble([withheld(partly)], false)).toEqual({ failed: 0, filesMissing: 0 });
    expect(turnTrouble([withheld(none)], false)).toEqual({ failed: 1, filesMissing: 0 });
});

it('tells how a tool step ended from its result', () => {
    expect(toolOutcome(undefined, true)).toEqual({ state: 'running' });
    expect(toolOutcome(undefined, false)).toEqual({ state: 'stopped' });
    expect(toolOutcome('{"rows":[]}', false)).toEqual({ state: 'done' });
    // A refusal did nothing, also in a chat opened again, whose long results come as previews.
    for (const outcome of REFUSALS) {
        const refusal = JSON.stringify({ outcome, message: 'Not saved.', problems: [{ path: '$', message: 'x' }] });
        for (const result of [refusal, lightToolResult(refusal)]) {
            expect(toolOutcome(result, false)).toEqual({ state: 'failed', message: 'Not saved.' });
        }
    }
    // An approval that the automatic review denied: nothing ran.
    expect(toolOutcome('{"status":"denied","outcome":"Denied by auto review.","message":"No."}', false)).toEqual({
        state: 'failed',
        message: 'No.',
    });
    for (const outcome of words.filter((word) => TOOL_OUTCOMES[word] === 'done')) {
        expect(toolOutcome(JSON.stringify({ outcome, message: 'Filed.' }), false)).toEqual({ state: 'done' });
    }
    // An approved action's outcome is its text, whatever it says.
    expect(toolOutcome('{"status":"approved","outcome":"constructor"}', false)).toEqual({ state: 'done' });
    // A nonzero exit is not a success.
    expect(toolOutcome(JSON.stringify({ exitCode: 1, stderr: 'File not found' }), false)).toEqual({
        state: 'failed',
        message: 'Exited with code 1.',
    });
    // The runtime's closers for a stop and for a turn that broke off.
    expect(
        toolOutcome(
            JSON.stringify({
                status: 'stopped',
                reason: 'stop_requested',
                message: 'The run was stopped.',
            }),
            false,
        ),
    ).toEqual({ state: 'stopped', message: 'The run was stopped.' });
    expect(
        toolOutcome(
            JSON.stringify({
                status: 'error',
                reason: 'missing_terminal_event',
                message: 'The tool never returned.',
            }),
            false,
        ),
    ).toEqual({ state: 'failed', message: 'The tool never returned.' });
    expect(toolOutcome('{"error":"Unknown tool: x"}', false)).toEqual({
        state: 'failed',
        message: 'Unknown tool: x',
    });
});

it('names tools in plain words, with a fallback for unknown ones', () => {
    expect(en(toolLabel('search_web', { search_queries: ['otters'] }, {}, true))).toMatchObject({
        icon: 'globe',
        verb: 'Searched the web',
        detail: 'for “otters”',
    });
    expect(en(toolLabel('computer_navigate', { url: 'https://example.com/a' }, {}, false))).toMatchObject({
        verb: 'Opening',
        detail: 'example.com',
    });
    expect(en(toolLabel('computer_exec', { command: 'ls -la' }, {}, true))).toMatchObject({
        verb: 'Ran a command',
        detail: 'ls -la',
        code: true,
    });
    expect(en(toolLabel('frobnicate_widgetList', {}, {}, true))).toMatchObject({
        icon: 'wrench',
        verb: 'Used frobnicate widget list',
    });
    expect(formatDuration(20)).toBe('<0.1s');
    expect(formatDuration(450)).toBe('0.5s');
    expect(formatDuration(8_400)).toBe('8.4s');
    expect(formatDuration(31_200)).toBe('31s');
    expect(formatDuration(72_000)).toBe('1m 12s');
});

it('names the data and dashboard tools, with the title they acted on (CB-452)', () => {
    const names = [
        'list_data_sources',
        'describe_source',
        'preview_query',
        'list_dashboards',
        'read_dashboard',
        'validate_dashboard',
        'preview_dashboard',
        'create_dashboard',
        'update_dashboard',
        'list_views',
        'create_view',
        'update_view',
    ];
    for (const name of names) {
        expect(en(toolLabel(name, {}, {}, true)).verb, name).not.toMatch(/^Used /);
    }
    expect(
        en(
            toolLabel(
                'create_dashboard',
                { definition: { title: 'Sales' } },
                { dashboard: { title: 'Sales by month' } },
                true,
            ),
        ),
    ).toMatchObject({ icon: 'chart-column', verb: 'Made a dashboard', detail: '“Sales by month”' });
    expect(en(toolLabel('validate_dashboard', { definition: { title: 'Sales' } }, {}, false))).toMatchObject({
        verb: 'Checking a dashboard',
        detail: '“Sales”',
    });
    expect(
        en(toolLabel('preview_query', { spec: { source: { dataset: 'ds1', table: 'orders' } } }, {}, true)),
    ).toMatchObject({ verb: 'Tried a query', detail: 'on orders' });
    expect(en(toolLabel('update_view', { table: 'orders', definition: {} }, {}, true))).toMatchObject({
        verb: 'Changed a view',
        detail: 'of orders',
    });
});

it('names only icons in its list, so each client can map them all', () => {
    const names = new Set<string>(TOOL_ICONS);
    expect(names.size).toBe(TOOL_ICONS.length);
    for (const name of ['search_web', 'computer_exec', 'data_query', 'read_space_page', 'not_a_tool']) {
        expect(names.has(toolLabel(name, {}, {}, true).icon), name).toBe(true);
    }
});

/** Arguments and results that fill every field a label reads, so each tool's detail key shows up. */
const FULL_ARGS: Args = {
    query: 'export',
    issue: 'CB-7',
    title: 'Sales',
    name: 'Ops',
    dataset: 'ds1',
    folder: 'reports',
    table: 'orders',
    source: 'warehouse',
    spec: { source: { table: 'orders' } },
    definition: { title: 'Sales', name: 'Open orders' },
    path: 'notes/a.md',
    files: ['a.png', 'b.png'],
    from: 'a.md',
    prefix: 'notes/',
    search_queries: ['otters'],
    objective: 'otters',
    words: 'otters',
    url: 'https://example.com/a',
    skill_name: 'charts',
    app: 'crm',
    key: 'Enter',
    command: 'ls',
};
const FULL_RESULT: Args = { title: 'Sales', dashboard: { title: 'Sales by month' } };
/** The calls whose words differ by an argument: a withdrawn vote, a script. */
const VARIANTS: Args[] = [{ withdraw: true }, { command: 'ls\nwc -l' }, { definition: {}, table: 'orders' }];

/** Every key a line names, nested values' too. */
function keysOf(line: ToolLine | undefined, into: Set<string>) {
    if (line === undefined || typeof line === 'string') {
        return;
    }
    into.add(line.key);
    for (const value of Object.values(line.values ?? {})) {
        if (typeof value === 'object') {
            keysOf(value, into);
        }
    }
}

/** Every key the labels name, over each tool's calls with nothing, everything and each variant. */
function everyKey(): Set<string> {
    const keys = new Set<string>();
    for (const name of [...LABELED_TOOLS, 'frobnicate_widgetList', '']) {
        for (const done of [false, true]) {
            for (const [args, result] of [
                [{}, {}],
                [FULL_ARGS, FULL_RESULT],
                [FULL_ARGS, { uploaded: 1, reused: 0, failed: 1 }],
                ...VARIANTS.map((variant) => [variant, {}]),
            ] as const) {
                const label = toolLabel(name, args, result, done);
                keysOf(label.verb, keys);
                keysOf(label.detail, keys);
            }
        }
    }
    return keys;
}

/** en-US's keys, plural forms by their base (`space-media-upload.files`). */
function englishKeys(dictionary: Dictionary, prefix = ''): string[] {
    return Object.entries(dictionary).flatMap(([key, value]) =>
        typeof value === 'string'
            ? [`${prefix}${key.replace(/_(zero|one|two|few|many|other)$/, '')}`]
            : englishKeys(value, `${prefix}${key}.`),
    );
}

it('has en-US words for every key a tool label names, and no words no label names (socio-149)', () => {
    const named = [...everyKey()].map((key) => {
        expect(key.startsWith(`${TOOL_LABELS_NS}:`), key).toBe(true);
        return key.slice(TOOL_LABELS_NS.length + 1);
    });
    const english = new Set(englishKeys(ENGLISH));
    expect(named.filter((key) => !english.has(key))).toEqual([]);
    expect([...english].filter((key) => !named.includes(key))).toEqual([]);
    // Each one says something in en-US, never its key.
    const t = translator('en-US');
    for (const name of LABELED_TOOLS) {
        for (const done of [false, true]) {
            const label = toolLabel(name, FULL_ARGS, FULL_RESULT, done);
            const said = sayToolLine(t, label.verb);
            expect(said, name).not.toContain(TOOL_LABELS_NS);
            expect(said, name).not.toMatch(/\.(running|done)$/);
        }
    }
});

it('reads in en-US as the labels read before they were keys (socio-149)', () => {
    expect(en(toolLabel('vote_improvement', { withdraw: true, issue: 'CB-7' }, {}, false))).toEqual({
        icon: 'thumbs-up',
        verb: 'Withdrawing your vote on',
        detail: 'CB-7',
    });
    expect(en(toolLabel('computer_exec', { command: 'cd /\nls' }, {}, true))).toEqual({
        icon: 'terminal',
        verb: 'Ran a script',
        detail: 'cd /',
        code: true,
    });
    expect(en(toolLabel('space_media_upload', { files: ['a'] }, {}, true)).detail).toBe('1 file');
    expect(en(toolLabel('space_media_upload', { files: ['a', 'b'] }, {}, true)).detail).toBe('2 files');
    expect(en(toolLabel('space_media_upload', {}, {}, true)).detail).toBe('files');
    const partly = { uploaded: 2, reused: 1, failed: 2 };
    expect(en(toolLabel('space_media_upload', { files: ['a'] }, partly, true)).detail).toBe('3 of 5 files');
    expect(en(toolLabel('read_space_page', {}, {}, false))).toMatchObject({ verb: 'Reading', detail: 'a page' });
    expect(en(toolLabel('rename_space', { name: 'Ops' }, {}, true)).detail).toBe('to “Ops”');
    expect(en(toolLabel('data_drop_index', { table: 'orders' }, {}, true)).detail).toBe('from orders');
    expect(en(toolLabel('create_view', { definition: { name: 'Open' } }, {}, true)).detail).toBe('“Open”');
    expect(en(toolLabel('', {}, {}, true)).verb).toBe('Used a tool');
    // A long title is cut, as before.
    expect(en(toolLabel('goal_set', { title: 'x'.repeat(80) }, {}, true)).detail).toBe(`“${'x'.repeat(59)}…”`);
});

it('passes names and titles through as they are written, unescaped (socio-149)', () => {
    const value = 'A<b & *c_d*';
    expect(en(toolLabel('create_space_page', { title: value }, {}, true)).detail).toBe('“A<b & *c_d*”');
    expect(en(toolLabel('search_web', { search_queries: [value] }, {}, true)).detail).toBe('for “A<b & *c_d*”');
    expect(en(toolLabel('data_insert', { table: value }, {}, true)).detail).toBe('to A<b & *c_d*');
    expect(en(toolLabel('files_get', { path: value }, {}, true)).detail).toBe(value);
    expect(en(toolLabel('a<b_&', {}, {}, true)).verb).toBe('Used a<b &');
});

it('says the labels in the reader’s language, en-US where a locale lacks a key (socio-149)', () => {
    const spanish = translator('es-419', {
        'es-419': { 'search-web': { done: 'Buscó en la web', detail: 'por «{{query}}»' } } as Dictionary,
    });
    const label = toolLabel('search_web', { search_queries: ['nutrias'] }, {}, true);
    expect(sayToolLine(spanish, label.verb)).toBe('Buscó en la web');
    expect(sayToolLine(spanish, label.detail!)).toBe('por «nutrias»');
    // es-419 has no words for this one: en-US's, never the key.
    expect(sayToolLine(spanish, toolLabel('list_dashboards', {}, {}, true).verb)).toBe('Listed dashboards');
    // A quoted title in the reader's quotation marks.
    const quoted = toolLabel('create_space_page', { title: 'Plan' }, {}, true).detail!;
    expect(sayToolLine(translator('es-419', { 'es-419': { quoted: '«{{text}}»' } }), quoted)).toBe('«Plan»');

    // en-XA, the pseudo-locale, has every label in its own words, never en-US's or a key.
    const pseudo = translator('en-XA', { 'en-XA': pseudoDictionary(ENGLISH) });
    for (const name of LABELED_TOOLS) {
        const label = toolLabel(name, FULL_ARGS, FULL_RESULT, true);
        const said = sayToolLine(pseudo, label.verb);
        expect(said, name).not.toBe(sayToolLine(english, label.verb));
        expect(said, name).not.toContain(TOOL_LABELS_NS);
    }
    expect(sayToolLine(pseudo, toolLabel('search_web', { search_queries: ['otters'] }, {}, true).detail!)).toContain(
        'otters',
    );
});

it('pairs each result with the nearest call before it with its call id, and a step with its own result', () => {
    const calendar = { id: 'c1', type: 'function' as const, function: { name: 'calendar_read', arguments: '{}' } };
    const messages = [
        { id: 'u1', role: 'user' as const, content: 'One' },
        { id: 'a1', role: 'assistant' as const, content: '', toolCalls: [calendar] },
        { id: 't1', role: 'tool' as const, toolCallId: 'c1', content: 'FIRST' },
        { id: 'u2', role: 'user' as const, content: 'Two' },
        { id: 'a2', role: 'assistant' as const, content: '', toolCalls: [calendar] },
        { id: 't2', role: 'tool' as const, toolCallId: 'c1', content: 'SECOND' },
        { id: 'a3', role: 'assistant' as const, content: '', toolCalls: [calendar] },
    ];
    const answers = callResults(messages);
    expect(answers.get('a1')?.get('c1')).toEqual({ id: 't1', content: 'FIRST' });
    expect(answers.get('a2')?.get('c1')).toEqual({ id: 't2', content: 'SECOND' });
    expect(answers.has('a3')).toBe(false);
    const byCall = new Map([['c1', 'SECOND']]);
    expect(turnSteps(messages.slice(0, 3), { results: byCall })).toMatchObject([
        { kind: 'tool', result: 'FIRST', resultId: 't1' },
    ]);
    // A call still waiting gets no other call's result.
    const waiting = turnSteps(messages.slice(6), { results: new Map(), answers });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).not.toHaveProperty('result', 'SECOND');
});
