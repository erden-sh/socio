// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
    CellConflict,
    FieldDisplay,
    RowWritten,
    ViewDefinitionResponse,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
    ViewSummary,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import type { User } from '@socio/shared/types';

import {
    CREATE_REPLAY_MS,
    INCOMPLETE,
    cellEditable,
    draftOf,
    editorOf,
    keyMayBeLeftOut,
    readDraft,
    rowsWritable,
    unchanged,
} from '../src/modules/dataspace/views/row-writes';
import { TableView } from '../src/modules/dataspace/views/TableView';
import { viewerTimeZone } from '../src/modules/dataspace/views/ViewTable';
import { forgetSessionMemory } from '../src/shell/auth-channel';
import { CurrentUser } from '../src/shell/current-user';
import { setOwner } from '../src/shell/owner';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// Editing a table view's rows (CB-451, step 9): editors by field kind, the
// keyboard, the optimistic edit and its compare-and-set conflict, refusals in
// words, the new-row form with its create id, the CSV export, and the cases
// where rows stay read-only.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const field = (name: string, patch: Partial<FieldDisplay> = {}): FieldDisplay => ({
    field: name,
    label: name[0]!.toUpperCase() + name.slice(1),
    kind: 'text',
    fallback: 'text',
    editable: true,
    required: false,
    isKey: false,
    settings: {},
    ...patch,
});
const FIELDS: FieldDisplay[] = [
    field('id', { kind: 'id', isKey: true, editable: false }),
    field('title', { required: true }),
    field('stage', {
        kind: 'select',
        settings: {
            options: [
                { id: 'open', label: 'Open', color: 'blue' },
                { id: 'won', label: 'Won', color: 'green' },
            ],
        },
    }),
    field('amount', { kind: 'currency', fallback: 'number', settings: { currency: 'USD', minorUnits: true } }),
    field('done', { kind: 'checkbox', fallback: 'number' }),
    field('owner', { kind: 'person' }),
];
const SHOWN = ['title', 'stage', 'amount', 'done', 'owner'];
const view = (): ViewDefinition => ({
    schema: 1,
    id: 'v1',
    dataset: 'd1',
    table: 'deals',
    name: 'Pipeline',
    layout: 'table',
    query: {},
    fields: SHOWN.map((name) => ({ field: name })),
    options: {},
    visibility: 'dataset',
    version: 3,
});
const VIEWS: ViewSummary[] = [
    { id: 'default', name: 'All rows', layout: 'table', visibility: 'dataset', version: 0, hasDraft: false },
    { id: 'v1', name: 'Pipeline', layout: 'table', visibility: 'dataset', version: 3, hasDraft: false },
];
const row = (n: number, values: Partial<ViewRow['values']> = {}): ViewRow => ({
    key: JSON.stringify(`k${n}`),
    stamp: `g1.${n}`,
    values: { id: `k${n}`, title: `Deal ${n}`, stage: 'open', amount: n * 100, done: 0, owner: 'ada', ...values },
});
const page = (rows: ViewRow[]): ViewRowsPage => ({
    schema: 1,
    viewId: 'v1',
    viewVersion: 3,
    draftUsed: false,
    datasetToken: 'g1.5',
    fields: FIELDS.filter((f) => SHOWN.includes(f.field)),
    compact: ['title'],
    rows,
    users: {
        ada: { name: 'Ada', avatar: null, active: true },
        bob: { name: 'Bob', avatar: null, active: true },
        zed: { name: 'Zed', avatar: null, active: false },
    },
    files: {},
    next: null,
    truncated: false,
    at: 1,
});
const written = (r: ViewRow): RowWritten => ({ schema: 1, row: r, users: {}, files: {} });

let root: Root;
let host: HTMLElement;
let calls: Array<{ method: string; path: string; search: string; body?: Record<string, unknown> }>;
type Reply = { status: number; body: unknown; raw?: string; headers?: Record<string, string> } | 'offline' | 'timeout';
let replies: Record<string, Reply[]>;
/** Per route: answers held back until released. */
let held: Record<string, Promise<void>>;

const ROWS = '/api/data/datasets/d1/tables/deals';
const rowPath = (n: number) => `${ROWS}/rows/${encodeURIComponent(JSON.stringify(`k${n}`))}`;

const settings = (keyType: string) => ({
    schema: 1,
    canEdit: true,
    fields: FIELDS.map((f) => ({ ...f, type: f.isKey ? keyType : 'TEXT', kinds: [f.kind], version: 0 })),
});

function stubRoutes(patch: { list?: Partial<ViewListResponse>; rows?: ViewRow[]; keyType?: string } = {}) {
    calls = [];
    held = {};
    const list: ViewListResponse = {
        schema: 1,
        dataset: { id: 'd1', name: 'Sales', spaceId: 's1', version: 1 },
        table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
        rights: { read: true, write: true, saveShared: true },
        fields: FIELDS,
        views: VIEWS,
        lastUsedViewId: 'v1',
        ...patch.list,
    };
    const definition: ViewDefinitionResponse = { schema: 1, view: view(), skipped: [], fields: FIELDS };
    replies = {
        [`GET ${ROWS}/views`]: [{ status: 200, body: list }],
        [`GET ${ROWS}/views/v1`]: [{ status: 200, body: definition }],
        [`POST ${ROWS}/views/v1/rows`]: [{ status: 200, body: page(patch.rows ?? [row(1), row(2)]) }],
        [`GET ${ROWS}/fields`]: [{ status: 200, body: settings(patch.keyType ?? 'TEXT') }],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        calls.push({
            method,
            path: url.pathname,
            search: url.search,
            ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        await held[`${method} ${url.pathname}`];
        const queue = replies[`${method} ${url.pathname}`];
        const reply = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? { status: 200, body: { ok: true } };
        if (reply === 'offline') {
            throw new TypeError('Failed to fetch');
        }
        if (reply === 'timeout') {
            // As `AbortSignal.timeout` ends a fetch.
            throw new DOMException('The operation timed out.', 'TimeoutError');
        }
        return new Response(reply.raw ?? JSON.stringify(reply.body), {
            status: reply.status,
            headers: reply.headers ?? { 'Content-Type': 'application/json' },
        });
    });
}

beforeEach(() => {
    setOwner(undefined);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const render = (node: React.ReactNode) => act(() => root.render(node));
const type = (element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) =>
    act(() => {
        const proto =
            element instanceof HTMLSelectElement
                ? HTMLSelectElement
                : element instanceof HTMLTextAreaElement
                  ? HTMLTextAreaElement
                  : HTMLInputElement;
        Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(element, value);
        element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    });
const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (text: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find(
        (item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text,
    );
const key = (element: Element, name: string, init: KeyboardEventInit = {}) =>
    act(() => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
    });
const cellAt = (at: string) => host.querySelector<HTMLElement>(`[data-cell="${at}"]`)!;
const editor = () =>
    host.querySelector<HTMLInputElement & HTMLSelectElement>(
        '[data-slot="cell-editor"] input, [data-slot="cell-editor"] select',
    );
const patches = () => calls.filter((c) => c.method === 'PATCH');

async function openView(patch?: Parameters<typeof stubRoutes>[0]) {
    stubRoutes(patch);
    render(<TableView datasetId="d1" table="deals" />);
    await until(
        () =>
            !!host.querySelector('tbody tr[data-key]') ||
            (patch?.rows?.length === 0 && !!host.textContent?.includes('No rows match')),
        'rows',
    );
}
/** Opens the new-row form and waits until it knows its keys' types. */
async function openForm() {
    click(host.querySelector('[data-part="new-row-button"]')!);
    await until(() => !!document.querySelector('[data-slot="new-row"]'), 'the form');
    const form = document.querySelector('[data-slot="new-row"]')!;
    await until(() => button('Add row', form)?.disabled === false, 'the key types');
    return form;
}

// The pure parts -----------------------------------------------------------------

it('edits each kind in the units and zone people read, and sends the value stored', () => {
    const zone = 'America/New_York';
    const [, title, stage, cents, done, owner] = FIELDS as [FieldDisplay, ...FieldDisplay[]];
    expect([title, stage, cents, done, owner].map((f) => editorOf(f!))).toEqual([
        'text',
        'choice',
        'number',
        'checkbox',
        'choice',
    ]);
    expect(editorOf(field('tags', { kind: 'multi_select' }))).toBe('choices');
    expect(editorOf(field('doc', { kind: 'file' }))).toBe('files');
    expect(editorOf(field('raw', { kind: 'json' }))).toBeUndefined();
    expect(editorOf(field('later', { kind: 'rating', fallback: 'number' }))).toBeUndefined();
    // A currency in cents is typed in dollars, as text kept as typed, and sent in cents.
    expect(draftOf(1250, cents!, zone)).toBe('12.5');
    expect(readDraft('12.', cents!, zone)).toEqual({ ok: true, value: 1200 });
    expect(readDraft('12.x', cents!, zone)).toEqual({ ok: false, problem: 'number' });
    expect(readDraft('', cents!, zone)).toEqual({ ok: true, value: null });
    expect(readDraft('', title!, zone)).toEqual({ ok: false, problem: 'required' });
    const percent = field('share', { kind: 'percent', fallback: 'number' });
    expect(draftOf(0.25, percent, zone)).toBe('25');
    expect(readDraft('12.5', percent, zone)).toEqual({ ok: true, value: 0.125 });
    // A datetime cell without an offset is UTC; it is typed in the viewer's zone and sent as UTC.
    const at = field('at', { kind: 'datetime' });
    expect(draftOf('2026-01-31 14:30:00', at, zone)).toBe('2026-01-31T09:30');
    expect(readDraft('2026-01-31T09:30', at, zone)).toEqual({ ok: true, value: '2026-01-31T14:30:00.000Z' });
    // One stored as milliseconds stays milliseconds.
    expect(readDraft('2026-01-31T09:30', at, zone, 0)).toEqual({ ok: true, value: Date.UTC(2026, 0, 31, 14, 30) });
    // A time the clocks skip (02:30 on the spring change) is not a time there: not saved as another.
    expect(readDraft('2026-03-08T02:30', at, zone)).toEqual({ ok: false, problem: 'datetime' });
    expect(readDraft('2026-03-08T03:30', at, zone)).toEqual({ ok: true, value: '2026-03-08T07:30:00.000Z' });
    // A number too large for its stored units is refused, never sent as a clearing null.
    expect(readDraft('1e308', cents!, zone)).toEqual({ ok: false, problem: 'number' });
    const day = field('due', { kind: 'date' });
    expect(draftOf('2026-02-03', day, zone)).toBe('2026-02-03');
    expect(readDraft('2026-02-30', day, zone)).toEqual({ ok: false, problem: 'date' });
    // A date left half typed (the browser says empty, but bad input) is not a cleared one.
    expect(readDraft(INCOMPLETE, day, zone)).toEqual({ ok: false, problem: 'date' });
    expect(readDraft(INCOMPLETE, at, zone)).toEqual({ ok: false, problem: 'datetime' });
    // Lists by their ids, in any order; a box by whether it is checked.
    const tags = field('tags', { kind: 'multi_select' });
    expect(draftOf('["a","b"]', tags, zone)).toEqual(['a', 'b']);
    expect(unchanged(['a', 'b'], ['b', 'a'], tags)).toBe(true);
    expect(unchanged(['a'], ['a', 'b'], tags)).toBe(false);
    expect(unchanged(1, true, done!)).toBe(true);
    expect(unchanged(null, false, done!)).toBe(false);
    expect(unchanged(null, null, title!)).toBe(true);
    expect(unchanged('', null, stage!)).toBe(true);
    expect(unchanged('Deal', 'Deal ', title!)).toBe(false);
});

it('takes edits only where the person may write a keyed, transactional table no plugin writes', () => {
    const base = {
        rights: { read: true as const, write: true, saveShared: false },
        table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
    };
    const title = FIELDS[1]!;
    expect(rowsWritable(base)).toBe(true);
    expect(cellEditable(title, base)).toBe(true);
    expect(cellEditable(FIELDS[0]!, base)).toBe(false);
    expect(cellEditable({ ...title, kind: 'rating' }, base)).toBe(false);
    expect(cellEditable({ ...title, editable: false }, base)).toBe(false);
    for (const read of [
        { ...base, rights: { ...base.rights, write: false } },
        { ...base, rights: { ...base.rights, writtenBy: 'Tracker' } },
        { ...base, table: { ...base.table, hasKey: false } },
        { ...base, table: { ...base.table, analytical: true } },
    ]) {
        expect(rowsWritable(read)).toBe(false);
        expect(cellEditable(title, read)).toBe(false);
    }
    // Only one INTEGER key may be left for the server to number.
    const id = field('id', { kind: 'id', fallback: 'number', isKey: true, editable: false });
    expect(keyMayBeLeftOut(id, [id, title])).toBe(true);
    expect(keyMayBeLeftOut(id, [id, { ...title, isKey: true }])).toBe(false);
    expect(keyMayBeLeftOut(FIELDS[0]!, FIELDS)).toBe(false);
});

// In the view ---------------------------------------------------------------------

it('opens a cell with Enter or F2, saves on Enter, Tab and leaving it, and cancels on Escape', async () => {
    await openView();
    const first = cellAt('0:0');
    expect(first.dataset.editable).toBe('true');
    act(() => first.focus());
    key(first, 'Enter');
    expect(editor()!.getAttribute('aria-label')).toBe('Edit Title');
    expect(document.activeElement).toBe(editor());
    // Escape cancels: nothing is sent, the cell is as it was and has the focus.
    type(editor()!, 'Changed');
    key(editor()!, 'Escape');
    expect(editor()).toBeNull();
    expect(cellAt('0:0').textContent).toBe('Deal 1');
    await settle();
    expect(document.activeElement).toBe(cellAt('0:0'));
    expect(patches()).toEqual([]);

    // Enter saves: shown at once, then the row as stored.
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { title: 'Big deal' })) }];
    key(cellAt('0:0'), 'F2');
    type(editor()!, 'Big deal');
    key(editor()!, 'Enter');
    expect(cellAt('0:0').textContent).toBe('Big deal');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]).toMatchObject({
        path: rowPath(1),
        body: { schema: 1, field: 'title', from: 'Deal 1', to: 'Big deal' },
    });
    await until(() => !cellAt('0:0').hasAttribute('aria-busy'), 'the answer');
    expect(host.querySelector('[data-slot="edit-status"]')!.textContent).toBe('Saved Title.');

    // Tab saves and moves on to the next cell; nothing changed sends nothing.
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    key(editor()!, 'Tab');
    await settle();
    expect(document.activeElement).toBe(cellAt('0:1'));
    expect(patches()).toHaveLength(1);
    // Leaving the cell saves what was typed.
    replies[`PATCH ${rowPath(2)}`] = [{ status: 200, body: written(row(2, { title: 'Deal two' })) }];
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Deal two');
    act(() => cellAt('1:1').focus());
    await until(() => patches().length === 2, 'the edit on leaving');
    // The focus stays where the person put it.
    await settle();
    expect(document.activeElement).toBe(cellAt('1:1'));
    expect(patches()[1]!.body).toMatchObject({ field: 'title', from: 'Deal 2', to: 'Deal two' });
});

it('keeps a number as typed, tells one that isn’t, and sends it in the units stored', async () => {
    await openView();
    act(() => cellAt('0:2').focus());
    key(cellAt('0:2'), 'Enter');
    expect(editor()!.value).toBe('1');
    type(editor()!, '12.');
    expect(editor()!.value).toBe('12.');
    type(editor()!, '12.x');
    key(editor()!, 'Enter');
    // Not sent: told beside the input, which stays open.
    expect(host.querySelector('[data-part="value-problem"]')!.textContent).toBe('Type a number.');
    expect(editor()!.getAttribute('aria-invalid')).toBe('true');
    type(editor()!, '12.05');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { amount: 1205 })) }];
    key(editor()!, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'amount', from: 100, to: 1205 });
    await until(() => cellAt('0:2').textContent === '$12.05', 'the amount');
});

it('checks a box at once, and picks an option from a list', async () => {
    await openView();
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { done: 1 })) }];
    act(() => cellAt('0:3').focus());
    key(cellAt('0:3'), ' ');
    await until(() => patches().length === 1, 'the box');
    expect(patches()[0]!.body).toMatchObject({ field: 'done', from: 0, to: true });
    await until(() => cellAt('0:3').textContent === 'Yes', 'checked');

    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { done: 1, stage: 'won' })) }];
    act(() => cellAt('0:1').focus());
    key(cellAt('0:1'), 'Enter');
    expect([...editor()!.options].map((o) => o.textContent)).toEqual(['No value', 'Open', 'Won']);
    type(editor()!, 'won');
    key(editor()!, 'Enter');
    await until(() => patches().length === 2, 'the option');
    expect(patches()[1]!.body).toMatchObject({ field: 'stage', from: 'open', to: 'won' });

    // A person is picked from the directory (dataset-views-people-files-ui.test.tsx): Escape
    // with its list closed cancels, as in every editor.
    act(() => cellAt('1:4').focus());
    key(cellAt('1:4'), 'Enter');
    expect(editor()!.getAttribute('role')).toBe('combobox');
    key(editor()!, 'Escape');
    expect(editor()).toBeNull();
});

it('shows a cell someone changed meanwhile, and keeps mine over it or keeps theirs', async () => {
    await openView();
    const theirs = row(1, { title: 'Their deal' });
    replies[`PATCH ${rowPath(1)}`] = [
        {
            status: 409,
            body: {
                error: 'Someone changed this cell since you read it. Keep yours or take theirs.',
                code: 'cell_conflict',
                field: 'title',
                current: 'Their deal',
                row: theirs,
                users: {},
                files: {},
            } satisfies CellConflict,
        },
        { status: 200, body: written(row(1, { title: 'My deal' })) },
    ];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'My deal');
    key(editor()!, 'Enter');
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the conflict');
    const dialog = document.querySelector('[data-slot="cell-conflict"]')!;
    expect(dialog.textContent).toContain('Title changed since you read it.');
    expect(dialog.querySelector('[data-part="mine"]')!.textContent).toBe('My deal');
    expect(dialog.querySelector('[data-part="theirs"]')!.textContent).toBe('Their deal');
    // The table shows the cell as it is now while the person chooses.
    expect(cellAt('0:0').textContent).toBe('Their deal');
    click(button('Keep mine', dialog)!);
    await until(() => patches().length === 2, 'keep mine');
    expect(patches()[1]!.body).toMatchObject({ field: 'title', from: 'Their deal', to: 'My deal' });
    await until(() => cellAt('0:0').textContent === 'My deal', 'mine kept');

    // Keep theirs sends nothing more.
    replies[`PATCH ${rowPath(2)}`] = [
        {
            status: 409,
            body: {
                error: 'Changed.',
                code: 'cell_conflict',
                field: 'title',
                current: 'Theirs 2',
                row: row(2, { title: 'Theirs 2' }),
                users: {},
                files: {},
            } satisfies CellConflict,
        },
    ];
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Mine 2');
    key(editor()!, 'Enter');
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the second conflict');
    click(button('Keep theirs')!);
    await until(() => !document.querySelector('[data-slot="cell-conflict"]'), 'closed');
    expect(patches()).toHaveLength(3);
    expect(cellAt('1:0').textContent).toBe('Theirs 2');
});

it('says a refusal in words: a deleted row leaves, a read-only field comes back as it was', async () => {
    await openView();
    replies[`PATCH ${rowPath(2)}`] = [{ status: 404, body: { error: 'This row was deleted.', code: 'row_gone' } }];
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Gone deal');
    key(editor()!, 'Enter');
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 1, 'the row gone');
    expect(vi.mocked(toast.error).mock.calls.at(-1)![0]).toBe('This row was deleted.');

    replies[`PATCH ${rowPath(1)}`] = [
        { status: 403, body: { error: '"Title" can’t be changed in a view.', code: 'read_only' } },
    ];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Nope');
    key(editor()!, 'Enter');
    await until(() => vi.mocked(toast.error).mock.calls.length === 2, 'the refusal');
    expect(cellAt('0:0').textContent).toBe('Deal 1');
    expect(vi.mocked(toast.error).mock.calls.at(-1)![0]).toBe('"Title" can’t be changed in a view.');
});

const BUSY = {
    status: 503,
    body: {
        error: 'This data is in use right now, so that didn’t go through. Try again in a moment.',
        code: 'dataspace.dataset_busy',
    },
};
it.each([
    ['an unsent edit', 'offline' as const, 'Could not save Title: the server could not be reached.'],
    ['an edit of a busy dataset', BUSY, BUSY.body.error],
])('puts %s back, and tries the same edit again, which a landed one answers as written', async (_what, reply, why) => {
    await openView();
    replies[`PATCH ${rowPath(1)}`] = [reply, { status: 200, body: written(row(1, { title: 'Again' })) }];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Again');
    key(editor()!, 'Enter');
    await until(() => vi.mocked(toast.error).mock.calls.length === 1, 'the failure');
    expect(cellAt('0:0').textContent).toBe('Deal 1');
    const [words, options] = vi.mocked(toast.error).mock.calls[0]! as [
        string,
        { action: { label: string; onClick: () => void } },
    ];
    expect(words).toBe(why);
    expect(options.action.label).toBe('Try again');
    act(() => options.action.onClick());
    await until(() => patches().length === 2, 'the retry');
    expect(patches()[1]!.body).toEqual(patches()[0]!.body);
    await until(() => cellAt('0:0').textContent === 'Again', 'saved');
});

it('meets the conflict check when someone changed the cell before a busy dataset’s edit is tried again', async () => {
    await openView();
    replies[`PATCH ${rowPath(1)}`] = [
        BUSY,
        {
            status: 409,
            body: {
                error: 'Someone else changed this cell since you opened it.',
                code: 'cell_conflict',
                field: 'title',
                current: 'Theirs',
                row: row(1, { title: 'Theirs' }),
                users: {},
                files: {},
            } satisfies CellConflict,
        },
    ];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Mine');
    key(editor()!, 'Enter');
    await until(() => vi.mocked(toast.error).mock.calls.length === 1, 'the refusal');
    const [, options] = vi.mocked(toast.error).mock.calls[0]! as [
        string,
        { action: { label: string; onClick: () => void } },
    ];
    act(() => options.action.onClick());
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the conflict');
    // It went with the value they had started from, and nothing is overwritten until they choose.
    expect(patches()[1]!.body).toMatchObject({ from: 'Deal 1', to: 'Mine' });
    const dialog = document.querySelector('[data-slot="cell-conflict"]')!;
    expect(dialog.querySelector('[data-part="mine"]')!.textContent).toBe('Mine');
    expect(dialog.querySelector('[data-part="theirs"]')!.textContent).toBe('Theirs');
    expect(cellAt('0:0').textContent).toBe('Theirs');
    expect(patches()).toHaveLength(2);
});

it('adds a row with its required fields and one create id, sent again unchanged when the answer was lost', async () => {
    await openView();
    const form = await openForm();
    const input = (label: string) =>
        form.querySelector<HTMLInputElement & HTMLSelectElement>(`[aria-label="${label}"]`)!;
    // The key and the editable fields; the required ones say so.
    expect([...form.querySelectorAll('[data-field]')].map((el) => el.getAttribute('data-field'))).toEqual([
        'id',
        'title',
        'stage',
        'amount',
        'done',
        'owner',
    ]);
    click(button('Add row', form)!);
    expect(input('Id (required)').getAttribute('aria-invalid')).toBe('true');
    expect(form.textContent).toContain('This can’t be empty.');
    expect(calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)).toEqual([]);

    type(input('Id (required)'), 'k9');
    type(input('Title (required)'), 'New deal');
    type(input('Amount'), '5');
    replies[`POST ${ROWS}/rows`] = [
        'offline',
        {
            status: 400,
            body: {
                error: 'Not an option.',
                code: 'invalid',
                problems: [
                    {
                        path: '$.values.stage',
                        message: 'Not an option of "Stage".',
                        code: 'cell_option',
                        params: { field: 'Stage' },
                    },
                ],
            },
        },
        { status: 200, body: written(row(9, { title: 'New deal' })) },
    ];
    click(button('Add row', form)!);
    await until(() => !!form.querySelector('[role="alert"]'), 'the failure');
    expect(form.querySelector('[role="alert"]')!.textContent).toContain('the row is never added twice');
    click(button('Try again', form)!);
    await until(() => !!form.querySelector('[data-part="value-problem"]'), 'the problem');
    expect(form.querySelector('[data-field="stage"] [data-part="value-problem"]')!.textContent).toBe(
        'Not an option of “Stage”.',
    );
    click(button('Add row', form)!);
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'the form closed');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body!);
    expect(sent).toHaveLength(3);
    // Fields left empty are left out; the same create id with every try.
    expect(sent[0]).toEqual({
        schema: 1,
        values: { id: 'k9', title: 'New deal', amount: 500 },
        createId: sent[0]!.createId,
    });
    expect(sent[0]!.createId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(new Set(sent.map((b) => b.createId)).size).toBe(1);
    // The answer was a replay (200): the row was already there.
    expect(vi.mocked(toast.success).mock.calls.at(-1)![0]).toBe('This row was already added.');
    // The rows are read again from the top.
    expect(calls.filter((c) => c.path === `${ROWS}/views/v1/rows`).length).toBe(2);

    // The next row is another create id.
    const again = await openForm();
    type(again.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k10');
    type(again.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Next');
    replies[`POST ${ROWS}/rows`] = [{ status: 201, body: written(row(10)) }];
    click(button('Add row', again)!);
    await until(() => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).length === 4, 'next');
    const last = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).at(-1)!.body!;
    expect(last.createId).not.toBe(sent[0]!.createId);
});

it('exports the view as a download, and says how many rows are too many', async () => {
    const saved: Array<{ name: string; type: string }> = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:csv', revokeObjectURL: () => undefined }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
        this: HTMLAnchorElement,
    ) {
        saved.push({ name: this.download, type: this.href });
    });
    await openView();
    replies[`GET ${ROWS}/views/v1/export.csv`] = [
        {
            status: 413,
            body: {
                error: 'This view has 140,000 rows; export at most 100,000.',
                code: 'too_many_rows',
                rows: 140_000,
                limit: 100_000,
                params: { rows: 140_000, limit: 100_000 },
            },
        },
        {
            status: 200,
            body: null,
            raw: '﻿Title\r\nDeal 1\r\n',
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="Pipeline.csv"; filename*=UTF-8''Pipeline.csv`,
            },
        },
    ];
    const exportButton = host.querySelector<HTMLButtonElement>('[data-part="export-button"]')!;
    expect(exportButton.textContent).toContain('Export CSV');
    click(exportButton);
    await until(() => vi.mocked(toast.error).mock.calls.length === 1, 'the refusal');
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toBe(
        'This view has 140,000 rows; an export takes at most 100,000. Narrow the filter, then export again.',
    );
    const asked = calls.find((c) => c.path.endsWith('/export.csv'))!;
    expect(asked.search).toBe(`?schema=1&timeZone=${encodeURIComponent(viewerTimeZone())}`);
    click(exportButton);
    await until(() => saved.length === 1, 'the download');
    expect(saved[0]).toEqual({ name: 'Pipeline.csv', type: 'blob:csv' });
    expect(host.querySelector('[data-slot="edit-status"]')!.textContent).toBe('Export downloaded.');
    clicked.mockRestore();
});

it('keeps rows read-only for readers, plugin-written, keyless and analytical tables, and says why to writers', async () => {
    const cases: Array<[Partial<ViewListResponse>, string | null]> = [
        [{ rights: { read: true, write: false, saveShared: false } }, null],
        [
            { rights: { read: true, write: true, saveShared: true, writtenBy: 'Tracker' } },
            'Rows of this table are written by Tracker: they are read-only here.',
        ],
        [
            { table: { name: 'deals', title: 'deals', hasKey: false, analytical: false } },
            'This table has no primary key, so its rows are read-only in views.',
        ],
        [
            { table: { name: 'deals', title: 'deals', hasKey: true, analytical: true } },
            'This is an analytical table: its rows are added by imports, not edited here.',
        ],
    ];
    for (const [list, note] of cases) {
        await openView({ list });
        const first = cellAt('0:0');
        expect(first.hasAttribute('data-editable')).toBe(false);
        act(() => first.focus());
        key(first, 'Enter');
        key(first, 'F2');
        act(() => first.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
        expect(editor()).toBeNull();
        expect(host.querySelector('[data-part="new-row-button"]')).toBeNull();
        // Anyone who reads the view may export it.
        expect(host.querySelector('[data-part="export-button"]')).not.toBeNull();
        expect(host.querySelector('[data-slot="rows-read-only"]')?.textContent ?? null).toBe(note);
        expect(patches()).toEqual([]);
        act(() => root.unmount());
        root = createRoot(host);
    }
});

it('opens a cell by double click', async () => {
    await openView();
    act(() => cellAt('0:1').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(editor()!.getAttribute('aria-label')).toBe('Edit Stage');
    key(editor()!, 'Escape');
    expect(editor()).toBeNull();
});

it('types a plain INTEGER key as a number, and leaves a lone one for the server to number, even in an empty table', async () => {
    const numbered = (n: number) => ({ ...row(n), key: String(n), values: { ...row(n).values, id: n } });
    // An empty table: its key's type comes from the field settings, not from rows.
    await openView({ rows: [], keyType: 'INTEGER' });
    const form = await openForm();
    expect(form.querySelector('[data-field="id"]')!.textContent).toContain(
        'Leave it empty to number the row automatically.',
    );
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Numbered');
    replies[`POST ${ROWS}/rows`] = [{ status: 201, body: written(numbered(3)) }];
    click(button('Add row', form)!);
    await until(() => calls.some((c) => c.method === 'POST' && c.path === `${ROWS}/rows`), 'the row');
    expect(calls.find((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)!.body!.values).toEqual({
        title: 'Numbered',
    });
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
    const again = await openForm();
    type(again.querySelector<HTMLInputElement>('[aria-label="Id"]')!, '42');
    type(again.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Forty-two');
    click(button('Add row', again)!);
    await until(() => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).length === 2, 'the second');
    expect(calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)[1]!.body!.values).toEqual({
        id: 42,
        title: 'Forty-two',
    });
});

it('sends nothing for a cell opened and left untouched, so a datetime keeps its seconds', async () => {
    const at = field('at', { kind: 'datetime' });
    stubRoutes({ rows: [row(1, { at: '2026-01-31T14:30:45.123Z' })] });
    const shown = { ...page([row(1, { at: '2026-01-31T14:30:45.123Z' })]), fields: [at] };
    replies[`POST ${ROWS}/views/v1/rows`] = [{ status: 200, body: shown }];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    expect(editor()!.type).toBe('datetime-local');
    key(editor()!, 'Enter');
    key(cellAt('0:0'), 'Enter');
    key(editor()!, 'Tab');
    await settle();
    expect(patches()).toEqual([]);
});

it('sends a row’s edits one after another, so an earlier answer never undoes a later edit', async () => {
    await openView();
    let release!: () => void;
    held[`PATCH ${rowPath(1)}`] = new Promise((resolve) => (release = resolve));
    replies[`PATCH ${rowPath(1)}`] = [
        { status: 200, body: written(row(1, { title: 'First' })) },
        { status: 200, body: written(row(1, { title: 'First', stage: 'won' })) },
    ];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'First');
    key(editor()!, 'Enter');
    act(() => cellAt('0:1').focus());
    key(cellAt('0:1'), 'Enter');
    type(editor()!, 'won');
    key(editor()!, 'Enter');
    await settle();
    // The second waits for the first's answer.
    expect(patches()).toHaveLength(1);
    expect([cellAt('0:0').textContent, cellAt('0:1').textContent]).toEqual(['First', 'Won']);
    delete held[`PATCH ${rowPath(1)}`];
    release();
    await until(() => patches().length === 2, 'the second edit');
    expect(patches()[1]!.body).toMatchObject({ field: 'stage', from: 'open', to: 'won' });
    await until(() => !cellAt('0:1').hasAttribute('aria-busy'), 'both answered');
    expect([cellAt('0:0').textContent, cellAt('0:1').textContent]).toEqual(['First', 'Won']);
});

it('keeps the value an editor opened on as the baseline when the rows are read again meanwhile', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Mine');
    // Another tab changes the cell; this page reads its rows again while the editor is open.
    replies[`POST ${ROWS}/views/v1/rows`] = [{ status: 200, body: page([row(1, { title: 'Theirs' }), row(2)]) }];
    render(<TableView datasetId="d1" table="deals" refreshed={2} />);
    await until(() => calls.filter((c) => c.path === `${ROWS}/views/v1/rows`).length === 2, 'the read');
    await settle();
    expect(editor()!.value).toBe('Mine');
    key(editor()!, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    // From what the person saw: the server answers with the conflict, nothing is overwritten unseen.
    expect(patches()[0]!.body).toMatchObject({ field: 'title', from: 'Deal 1', to: 'Mine' });
});

it('shows the value the server stands by when every edit still out is refused', async () => {
    await openView();
    let release!: () => void;
    held[`PATCH ${rowPath(1)}`] = new Promise((resolve) => (release = resolve));
    const refused = { status: 403, body: { error: 'Read-only.', code: 'read_only' } };
    replies[`PATCH ${rowPath(1)}`] = [refused, refused];
    for (const text of ['B', 'C']) {
        act(() => cellAt('0:0').focus());
        key(cellAt('0:0'), 'Enter');
        type(editor()!, text);
        key(editor()!, 'Enter');
    }
    expect(cellAt('0:0').textContent).toBe('C');
    delete held[`PATCH ${rowPath(1)}`];
    release();
    await until(() => patches().length === 2 && !cellAt('0:0').hasAttribute('aria-busy'), 'both refused');
    expect(patches().map((p) => [p.body!.from, p.body!.to])).toEqual([
        ['Deal 1', 'B'],
        ['B', 'C'],
    ]);
    expect(cellAt('0:0').textContent).toBe('Deal 1');
});

it('moves through a multi-select’s choices with the arrow keys before saving', async () => {
    const tags = field('tags', {
        kind: 'multi_select',
        fallback: 'json',
        settings: {
            options: [
                { id: 'a', label: 'Alpha', color: 'blue' },
                { id: 'b', label: 'Beta', color: 'green' },
            ],
        },
    });
    stubRoutes();
    replies[`POST ${ROWS}/views/v1/rows`] = [
        { status: 200, body: { ...page([row(1, { tags: ['a'] })]), fields: [tags] } },
    ];
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { tags: ['a', 'b'] })) }];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    const boxes = [...host.querySelectorAll<HTMLInputElement>('[data-slot="cell-editor"] input[type="checkbox"]')];
    expect(document.activeElement).toBe(boxes[0]);
    key(boxes[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(boxes[1]);
    // Space checks the focused box (as a click does).
    click(document.activeElement!);
    key(document.activeElement!, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'tags', from: ['a'], to: ['a', 'b'] });
});

it('never lets a rows read undo an edit: one still out stays shown, one answered since the read began stays saved', async () => {
    await openView();
    // An edit still out, and a read that comes meanwhile with the old value.
    let release!: () => void;
    held[`PATCH ${rowPath(1)}`] = new Promise((resolve) => (release = resolve));
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { title: 'Mine' })) }];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Mine');
    key(editor()!, 'Enter');
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => calls.filter((c) => c.path === `${ROWS}/views/v1/rows`).length === 2, 'the read');
    await settle();
    expect(cellAt('0:0').textContent).toBe('Mine');
    delete held[`PATCH ${rowPath(1)}`];
    release();
    await until(() => !cellAt('0:0').hasAttribute('aria-busy'), 'the answer');

    // A read that began before an edit's answer, and comes after it, with the old value.
    let reading!: () => void;
    held[`POST ${ROWS}/views/v1/rows`] = new Promise((resolve) => (reading = resolve));
    render(<TableView datasetId="d1" table="deals" refreshed={2} />);
    await until(() => calls.filter((c) => c.path === `${ROWS}/views/v1/rows`).length === 3, 'the slow read');
    replies[`PATCH ${rowPath(2)}`] = [{ status: 200, body: written(row(2, { title: 'Saved' })) }];
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Saved');
    key(editor()!, 'Enter');
    await until(() => patches().length === 2 && !cellAt('1:0').hasAttribute('aria-busy'), 'saved');
    delete held[`POST ${ROWS}/views/v1/rows`];
    reading();
    await settle();
    await settle();
    expect(cellAt('1:0').textContent).toBe('Saved');
});

it('sends a new row’s values unchanged after a try whose answer never came, the form locked meanwhile', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k7');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'First try');
    replies[`POST ${ROWS}/rows`] = ['offline', { status: 200, body: written(row(7, { title: 'First try' })) }];
    click(button('Add row', form)!);
    await until(() => !!button('Try again', form), 'the retry');
    expect(form.querySelector('fieldset')!.disabled).toBe(true);
    click(button('Try again', form)!);
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
});

it('keeps a new row’s try locked when a success answer can’t be read: the row may have been made', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Cut short');
    replies[`POST ${ROWS}/rows`] = [
        { status: 201, body: null, raw: '{"schema":1,"row":' },
        { status: 200, body: written(row(8, { title: 'Cut short' })) },
    ];
    click(button('Add row', form)!);
    await until(() => !!button('Try again', form), 'the retry');
    expect(form.querySelector('fieldset')!.disabled).toBe(true);
    click(button('Try again', form)!);
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body);
    expect(sent[1]).toEqual(sent[0]);
});

it('exports only once the view’s change on screen is saved as the draft', async () => {
    await openView();
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    replies[`PUT ${ROWS}/views/v1/draft`] = [{ status: 500, body: { error: 'Down.' } }];
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/draft')), 'the draft');
    await settle();
    vi.mocked(toast.error).mockClear();
    click(host.querySelector('[data-part="export-button"]')!);
    await until(() => vi.mocked(toast.error).mock.calls.length === 1, 'the refusal');
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toBe(
        'Your latest change to this view isn’t saved yet, so it can’t be exported as you see it. Try again in a moment.',
    );
    expect(calls.some((c) => c.path.endsWith('/export.csv'))).toBe(false);
});

it('never brings back a row found deleted, from a read that began before', async () => {
    await openView();
    let reading!: () => void;
    held[`POST ${ROWS}/views/v1/rows`] = new Promise((resolve) => (reading = resolve));
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => calls.filter((c) => c.path === `${ROWS}/views/v1/rows`).length === 2, 'the slow read');
    replies[`PATCH ${rowPath(2)}`] = [{ status: 404, body: { error: 'This row was deleted.', code: 'row_gone' } }];
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Gone');
    key(editor()!, 'Enter');
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 1, 'the row gone');
    delete held[`POST ${ROWS}/views/v1/rows`];
    reading();
    await settle();
    await settle();
    expect([...host.querySelectorAll('tbody tr[data-key]')].map((tr) => tr.getAttribute('data-key'))).toEqual([
        JSON.stringify('k1'),
    ]);
});

it('drops a try again of an edit made before a sign-out', async () => {
    await openView();
    replies[`PATCH ${rowPath(1)}`] = ['offline', { status: 200, body: written(row(1, { title: 'Again' })) }];
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Again');
    key(editor()!, 'Enter');
    await until(() => vi.mocked(toast.error).mock.calls.length === 1, 'the failure');
    const [, options] = vi.mocked(toast.error).mock.calls[0]! as unknown as [
        string,
        { action: { onClick: () => void } },
    ];
    forgetSessionMemory();
    act(() => options.action.onClick());
    await settle();
    expect(patches()).toHaveLength(1);
});

const csv = {
    status: 200,
    body: null,
    raw: 'Title\r\n',
    headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="Pipeline.csv"',
    },
};

it('exports again once a reset settles a draft that could not be saved', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:csv', revokeObjectURL: () => undefined }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await openView();
    replies[`PUT ${ROWS}/views/v1/draft`] = [{ status: 500, body: { error: 'Down.' } }];
    replies[`GET ${ROWS}/views/v1/export.csv`] = [csv];
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT'), 'the draft');
    await until(() => !!button('Reset', host), 'the draft bar');
    replies[`DELETE ${ROWS}/views/v1/draft`] = [{ status: 200, body: { ok: true } }];
    click(button('Reset', host)!);
    await until(() => calls.some((c) => c.method === 'DELETE'), 'the reset');
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'reset');
    click(host.querySelector('[data-part="export-button"]')!);
    await until(() => calls.some((c) => c.path.endsWith('/export.csv')), 'the export');
    clicked.mockRestore();
});

it('keeps a new row’s try locked through a refusal after a lost answer, until the server settles it', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k6');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Lost');
    replies[`POST ${ROWS}/rows`] = [
        'offline',
        { status: 503, body: { error: 'Busy.', code: 'unavailable' } },
        { status: 200, body: written(row(6, { title: 'Lost' })) },
    ];
    click(button('Add row', form)!);
    await until(() => !!button('Try again', form), 'the retry');
    click(button('Try again', form)!);
    await until(() => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).length === 2, 'refused');
    await settle();
    // Still unsettled: locked, the same values next.
    expect(form.querySelector('fieldset')!.disabled).toBe(true);
    expect(button('Try again', form)).toBeDefined();
    click(button('Try again', form)!);
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body);
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[1]).toEqual(sent[0]);
});

it('keeps an open cell’s draft when its rows are read again in another order', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    type(editor()!, 'Typed');
    replies[`POST ${ROWS}/views/v1/rows`] = [{ status: 200, body: page([row(2), row(1)]) }];
    render(<TableView datasetId="d1" table="deals" refreshed={2} />);
    await until(
        () => host.querySelector('tbody tr[data-key]')!.getAttribute('data-key') === JSON.stringify('k2'),
        'reordered',
    );
    expect(editor()!.value).toBe('Typed');
    expect(editor()!.closest('tr')!.getAttribute('data-key')).toBe(JSON.stringify('k1'));
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { title: 'Typed' })) }];
    key(editor()!, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]).toMatchObject({ path: rowPath(1), body: { field: 'title', from: 'Deal 1', to: 'Typed' } });
});

it('keeps a value that can’t be read, and the focus, when the cell is left, until it is put right or canceled', async () => {
    await openView();
    act(() => cellAt('0:2').focus());
    key(cellAt('0:2'), 'Enter');
    type(editor()!, '-');
    act(() => cellAt('1:0').focus());
    await settle();
    expect(editor()!.value).toBe('-');
    expect(host.querySelector('[data-part="value-problem"]')!.textContent).toBe('Type a number.');
    expect(document.activeElement).toBe(editor());
    key(editor()!, 'Escape');
    expect(editor()).toBeNull();
    expect(patches()).toEqual([]);
});

it('opens no other cell while one holds a value that can’t be read', async () => {
    await openView();
    act(() => cellAt('0:2').focus());
    key(cellAt('0:2'), 'Enter');
    type(editor()!, '-');
    act(() => cellAt('0:1').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await settle();
    expect(host.querySelectorAll('[data-slot="cell-editor"]').length).toBe(1);
    expect(editor()!.value).toBe('-');
    expect(document.activeElement).toBe(editor());
    key(editor()!, 'Escape');
    expect(editor()).toBeNull();
    expect(patches()).toEqual([]);
});

it('takes Escape and Tab in a multi-select with nothing to choose', async () => {
    const tags = field('tags', { kind: 'multi_select', fallback: 'json', settings: { options: [] } });
    stubRoutes();
    replies[`POST ${ROWS}/views/v1/rows`] = [
        { status: 200, body: { ...page([row(1, { tags: [] })]), fields: [tags] } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    const empty = host.querySelector<HTMLElement>('[data-slot="cell-editor"] fieldset span[tabindex]')!;
    expect(document.activeElement).toBe(empty);
    key(empty, 'Escape');
    expect(host.querySelector('[data-slot="cell-editor"]')).toBeNull();
    expect(patches()).toEqual([]);
});

it('keeps a new row’s first try locked through a gateway error: the row may have been made', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Timed out');
    replies[`POST ${ROWS}/rows`] = [
        { status: 504, body: { error: 'Gateway timeout.' } },
        { status: 200, body: written(row(8, { title: 'Timed out' })) },
    ];
    click(button('Add row', form)!);
    await until(() => !!button('Try again', form), 'the retry');
    expect(form.querySelector('fieldset')!.disabled).toBe(true);
    click(button('Try again', form)!);
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body);
    expect(sent[1]).toEqual(sent[0]);
});

it('closes an open cell whose row is gone from the rows read again, and opens others after', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('1:0').focus());
    key(cellAt('1:0'), 'Enter');
    type(editor()!, 'Typed');
    replies[`POST ${ROWS}/views/v1/rows`] = [{ status: 200, body: page([row(1)]) }];
    render(<TableView datasetId="d1" table="deals" refreshed={2} />);
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 1, 'the row gone');
    await settle();
    expect(editor()).toBeNull();
    act(() => cellAt('0:0').focus());
    key(cellAt('0:0'), 'Enter');
    expect(editor()!.value).toBe('Deal 1');
    expect(patches()).toEqual([]);
});

describe('a new row’s create id, once sent, keeps its values until the server answers it for certain', () => {
    const made = { status: 201, body: written(row(8, { title: 'Try' })) };
    const outcomes: Array<[string, Reply, 'settled' | 'locked']> = [
        ['a new row', made, 'settled'],
        ['a replay of the row', { status: 200, body: written(row(8, { title: 'Try' })) }, 'settled'],
        [
            'invalid values',
            {
                status: 400,
                body: {
                    error: 'Not an option.',
                    code: 'invalid',
                    problems: [{ path: '$.values.stage', message: 'Not an option of "Stage".' }],
                },
            },
            'settled',
        ],
        ['a taken key', { status: 409, body: { error: 'That key is taken.', code: 'key_taken' } }, 'settled'],
        ['its row deleted since', { status: 404, body: { error: 'Deleted.', code: 'row_gone' } }, 'settled'],
        ['no answer', 'offline', 'locked'],
        ['a timeout', 'timeout', 'locked'],
        ['a server error', { status: 500, body: { error: 'Down.' } }, 'locked'],
        ['a gateway timeout', { status: 504, body: null, raw: '<html>Gateway Timeout</html>' }, 'locked'],
        ['a success that can’t be read', { status: 201, body: null, raw: '{"schema":1,"row":' }, 'locked'],
        ['a success of another shape', { status: 201, body: { ok: true } }, 'locked'],
        ['a refusal without a settling code', { status: 403, body: { error: 'No.', code: 'forbidden' } }, 'locked'],
    ];
    it.each(outcomes)('after %s: %s', async (_name, first, expected) => {
        await openView();
        const form = await openForm();
        const title = () => form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!;
        type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
        type(title(), 'Try');
        replies[`POST ${ROWS}/rows`] = [first, made];
        click(button('Add row', form)!);
        const posts = () => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body!);
        await until(() => posts().length === 1, 'the try');
        await settle();
        await settle();
        if (expected === 'settled') {
            // The form closed with the row, or stays open to change the values freely.
            const open = document.querySelector('[data-slot="new-row"]');
            if (open) {
                expect(open.querySelector('fieldset')!.disabled).toBe(false);
                expect(button('Add row', open)).toBeTruthy();
                expect(button('Discard', open)).toBeFalsy();
            }
            return;
        }
        // Locked: only the same try again, or discarding it.
        expect(form.querySelector('fieldset')!.disabled).toBe(true);
        expect(button('Add row', form)).toBeFalsy();
        expect(button('Cancel', form)).toBeFalsy();
        expect(form.querySelector('[data-part="new-row-locked"]')).toBeTruthy();
        click(button('Try again', form)!);
        await until(() => posts().length === 2, 'the same try');
        expect(posts()[1]).toEqual(posts()[0]);
    });

    it('starts a new create id once a locked try is discarded, and the values change', async () => {
        await openView();
        const form = await openForm();
        const title = () => form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!;
        type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
        type(title(), 'Try');
        replies[`POST ${ROWS}/rows`] = [{ status: 504, body: null, raw: '' }, made];
        click(button('Add row', form)!);
        await until(() => !!button('Discard', form), 'the lock');
        click(button('Discard', form)!);
        expect(form.querySelector('fieldset')!.disabled).toBe(false);
        expect(title().value).toBe('Try');
        type(title(), 'Corrected');
        click(button('Add row', form)!);
        const posts = () => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body!);
        await until(() => posts().length === 2, 'the new try');
        expect(posts()[1]).toMatchObject({ values: { title: 'Corrected' } });
        expect(posts()[1]!.createId).not.toBe(posts()[0]!.createId);
    });
});

describe('a time the clocks skip, in the viewer’s zone', () => {
    const at = field('at', { kind: 'datetime' });
    const idField = FIELDS[0]!;
    const zoned = () => {
        const real = Intl.DateTimeFormat.prototype.resolvedOptions;
        return vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
            this: Intl.DateTimeFormat,
        ) {
            return { ...real.call(this), timeZone: 'America/New_York' };
        });
    };

    it('keeps a cell’s draft with its problem, and sends nothing', async () => {
        const spy = zoned();
        try {
            stubRoutes();
            replies[`POST ${ROWS}/views/v1/rows`] = [
                { status: 200, body: { ...page([row(1, { at: '2026-03-01 12:00:00' })]), fields: [idField, at] } },
            ];
            render(<TableView datasetId="d1" table="deals" />);
            await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
            act(() => cellAt('0:1').focus());
            key(cellAt('0:1'), 'Enter');
            type(editor()!, '2026-03-08T02:30');
            key(editor()!, 'Enter');
            await settle();
            expect(editor()!.value).toBe('2026-03-08T02:30');
            expect(editor()!.getAttribute('aria-invalid')).toBe('true');
            expect(patches()).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    });

    it('keeps a new row’s value with its problem, and sends nothing', async () => {
        const spy = zoned();
        try {
            stubRoutes({ list: { fields: [...FIELDS, at] } });
            const definition = replies[`GET ${ROWS}/views/v1`]![0] as { body: ViewDefinitionResponse };
            replies[`GET ${ROWS}/views/v1`] = [{ status: 200, body: { ...definition.body, fields: [...FIELDS, at] } }];
            replies[`POST ${ROWS}/views/v1/rows`] = [
                { status: 200, body: { ...page([row(1, { at: null })]), fields: [...FIELDS, at] } },
            ];
            render(<TableView datasetId="d1" table="deals" />);
            await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
            const form = await openForm();
            type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
            type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Spring');
            const input = form.querySelector<HTMLInputElement>('[data-field="at"] input')!;
            type(input, '2026-03-08T02:30');
            click(button('Add row', form)!);
            await settle();
            expect(input.getAttribute('aria-invalid')).toBe('true');
            expect(calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    });
});

it('stops a locked new row’s try again once a day has passed: it could add the row twice', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Late');
    replies[`POST ${ROWS}/rows`] = ['offline', { status: 201, body: written(row(8, { title: 'Late' })) }];
    click(button('Add row', form)!);
    await until(() => !!button('Try again', form), 'the lock');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + CREATE_REPLAY_MS);
    try {
        click(button('Try again', form)!);
        await settle();
        expect(calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)).toHaveLength(1);
        expect(button('Try again', form)!.disabled).toBe(true);
        expect(form.querySelector('[data-part="new-row-failure"]')!.textContent).toContain('too old to send again');
        // Discard starts afresh: a new create id the server has never seen.
        click(button('Discard', form)!);
        click(button('Add row', form)!);
        await until(() => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).length === 2, 'new');
        const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body!);
        expect(sent[1]!.createId).not.toBe(sent[0]!.createId);
    } finally {
        clock.mockRestore();
    }
});

it('keeps a locked new row’s try open through Escape: only Try again or Discard leave it', async () => {
    await openView();
    const form = await openForm();
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k8');
    type(form.querySelector<HTMLInputElement>('[aria-label="Title (required)"]')!, 'Stay');
    replies[`POST ${ROWS}/rows`] = ['offline'];
    click(button('Add row', form)!);
    await until(() => !!button('Discard', form), 'the lock');
    expect(button('Close', form)).toBeFalsy();
    key(form, 'Escape');
    await settle();
    expect(document.querySelector('[data-slot="new-row"]')).toBe(form);
    click(button('Discard', form)!);
    key(form, 'Escape');
    await until(() => !document.querySelector('[data-slot="new-row"]'), 'closed');
});

it('keeps a date left half typed as a problem, never a cleared date', async () => {
    const due = field('due', { kind: 'date' });
    stubRoutes();
    replies[`POST ${ROWS}/views/v1/rows`] = [
        { status: 200, body: { ...page([row(1, { due: '2026-02-03' })]), fields: [FIELDS[0]!, due] } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    act(() => cellAt('0:1').focus());
    key(cellAt('0:1'), 'Enter');
    const input = editor()!;
    expect(input.value).toBe('2026-02-03');
    // As a browser does when a segment is deleted: the value reads empty, the input bad.
    Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } });
    type(input, '');
    key(input, 'Enter');
    await settle();
    expect(editor()).toBe(input);
    expect(host.querySelector('[data-part="value-problem"]')).toBeTruthy();
    act(() => cellAt('0:0').focus());
    await settle();
    expect(editor()).toBe(input);
    expect(patches()).toEqual([]);
    key(input, 'Escape');
    expect(editor()).toBeNull();
    expect(patches()).toEqual([]);
});

it('exports again after the table is reopened on what the server holds, once a draft could not be saved', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:csv', revokeObjectURL: () => undefined }));
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await openView();
    replies[`PUT ${ROWS}/views/v1/draft`] = [{ status: 500, body: { error: 'Down.' } }];
    replies[`GET ${ROWS}/views/v1/export.csv`] = [csv];
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT'), 'the draft');
    await settle();
    // Away, and back: the view as the server holds it, nothing unsaved on screen.
    render(<></>);
    render(<TableView datasetId="d1" table="deals" />);
    await until(
        () => calls.filter((c) => c.method === 'GET' && c.path === `${ROWS}/views/v1`).length === 2,
        'reopened',
    );
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(host.querySelector('[data-part="export-button"]')!);
    await until(() => calls.some((c) => c.path.endsWith('/export.csv')), 'the export');
    clicked.mockRestore();
});

describe('a draft the server never got', () => {
    const ada = { id: 'u-ada' } as User;
    const bob = { id: 'u-bob' } as User;
    // As the shell does: it tells who is signed in before the pages render.
    const asPerson = (person: User) => (
        setOwner(person.id),
        (
            <CurrentUser.Provider value={person}>
                <TableView datasetId="d1" table="deals" />
            </CurrentUser.Provider>
        )
    );
    const DRAFT = `${ROWS}/views/v1/draft`;
    const puts = () => calls.filter((c) => c.method === 'PUT' && c.path === DRAFT);
    const viewPuts = () => calls.filter((c) => c.method === 'PUT' && c.path === `${ROWS}/views/v1`);
    const saved = (definition: unknown, baseVersion = 3) => ({
        status: 200,
        body: { schema: 1, draft: { definition, baseVersion, updatedAt: 1 } },
    });
    const viewReads = () => calls.filter((c) => c.method === 'GET' && c.path === `${ROWS}/views/v1`).length;
    const bar = () => host.querySelector('[data-slot="draft-unsaved"]');
    const down = { status: 500, body: { error: 'Down.' } };

    beforeEach(() => forgetSessionMemory());

    /** Opens the view as `person`. */
    async function openAs(person: User) {
        stubRoutes();
        render(asPerson(person));
        await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    }
    /** Moves the Stage field in the fields editor (which opens if it isn't). */
    async function move(direction: 'up' | 'down') {
        if (!document.querySelector('[data-slot="fields-editor"]')) {
            click(button('Fields', host)!);
            await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
        }
        click(button(`Move Stage ${direction}`)!);
    }
    /** Opens the view as `person` and moves a field, with the draft write refused. */
    async function failedChange(person: User) {
        await openAs(person);
        replies[`PUT ${DRAFT}`.replace('PUT ', 'PUT ')] = [down];
        await move('up');
        await until(() => puts().length === 1, 'the draft');
        await until(() => !!bar(), 'the unsaved bar');
    }
    async function reopen(person: User, expectReads: number) {
        render(<></>);
        render(asPerson(person));
        await until(() => viewReads() === expectReads, 'reopened');
        await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    }

    it('puts a change the save refused back on reopening, without sending it', async () => {
        await failedChange(ada);
        await reopen(ada, 2);
        await until(() => !!bar(), 'restored');
        await settle();
        expect(puts()).toHaveLength(1);
        const first = puts()[0]!.body!;
        replies[`PUT ${DRAFT}`] = [saved(first.definition)];
        click(button('Try again', host)!);
        await until(() => puts().length === 2, 'the retry');
        expect(puts()[1]!.body).toEqual(first);
        await until(() => !bar(), 'the bar gone');
    });

    it('replaces it with the server copy only after an explicit discard', async () => {
        await failedChange(ada);
        await reopen(ada, 2);
        await until(() => !!bar(), 'restored');
        click(button('Discard my change', host)!);
        await until(() => viewReads() === 3, 'the server copy');
        await until(() => !bar(), 'the bar gone');
        await reopen(ada, 4);
        await settle();
        expect(bar()).toBeNull();
        expect(puts()).toHaveLength(1);
    });

    it('never sends or shows it after a sign-out', async () => {
        await failedChange(ada);
        forgetSessionMemory();
        await reopen(ada, 2);
        await settle();
        expect(bar()).toBeNull();
    });

    it('never sends or shows it to another person', async () => {
        await failedChange(ada);
        await reopen(bob, 2);
        await settle();
        expect(bar()).toBeNull();
    });

    it('saves a restored draft over its own base version, even with a delayed autosave ahead of the save', async () => {
        await failedChange(ada);
        replies[`GET ${ROWS}/views/v1`] = [
            { status: 200, body: { schema: 1, view: { ...view(), version: 4 }, skipped: [], fields: FIELDS } },
        ];
        replies[`POST ${ROWS}/views/v1/rows`] = [{ status: 200, body: { ...page([row(1), row(2)]), viewVersion: 4 } }];
        await reopen(ada, 2);
        await until(() => !!bar(), 'restored');
        let release = () => {};
        held[`PUT ${DRAFT}`] = new Promise((resolve) => (release = resolve));
        replies[`PUT ${DRAFT}`] = [saved(view(), 3)];
        await move('down');
        await until(() => puts().length === 2, 'the autosave');
        expect(puts()[1]!.body!.baseVersion).toBe(3);
        click(button('Save for everyone', host)!);
        delete held[`PUT ${DRAFT}`];
        release();
        await until(() => viewPuts().length === 1, 'the save');
        expect(viewPuts()[0]!.body!.baseVersion).toBe(3);
    });

    it('sends nothing for a restored draft until the person saves, whatever the rows do', async () => {
        await failedChange(ada);
        let release = () => {};
        held[`POST ${ROWS}/views/v1/rows`] = new Promise((resolve) => (release = resolve));
        render(<></>);
        render(asPerson(ada));
        await until(() => viewReads() === 2, 'reopened');
        await until(() => !!bar(), 'restored');
        await move('down');
        await until(() => puts().length === 2, 'the newer edit');
        delete held[`POST ${ROWS}/views/v1/rows`];
        release();
        await settle();
        await settle();
        expect(puts()).toHaveLength(2);
    });

    it('does not resend a reset change when the view is reopened during a slow reset', async () => {
        await failedChange(ada);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            let release = () => {};
            held[`DELETE ${DRAFT}`] = new Promise((resolve) => (release = resolve));
            click(button('Reset', host)!);
            await until(() => calls.some((c) => c.method === 'DELETE'), 'the reset');
            render(<></>);
            render(asPerson(ada));
            await until(() => calls.filter((c) => c.path === `${ROWS}/views`).length === 2, 'the list');
            // The reopening gives up waiting for the reset after its limit.
            await settle();
            await act(async () => void vi.advanceTimersByTime(10_000));
            await until(() => viewReads() === 2, 'reopened');
            await until(() => !!bar(), 'restored');
            delete held[`DELETE ${DRAFT}`];
            release();
            await until(() => viewReads() === 3, 'read again after the reset');
            await until(() => !bar(), 'the bar gone');
            await settle();
            expect(puts()).toHaveLength(1);
            expect(viewPuts()).toHaveLength(0);
        } finally {
            vi.useRealTimers();
        }
    });

    describe('after leaving before the answer', () => {
        async function leaveBefore(route: string, act: () => void) {
            await failedChange(ada);
            let release = () => {};
            held[route] = new Promise((resolve) => (release = resolve));
            act();
            await until(() => calls.some((c) => `${c.method} ${c.path}` === route), 'the request');
            render(<></>);
            delete held[route];
            release();
            await settle();
            await settle();
            render(asPerson(ada));
            await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
            await settle();
            expect(puts()).toHaveLength(1);
            expect(bar()).toBeNull();
        }

        it('forgets the change after a reset that worked', async () => {
            await leaveBefore(`DELETE ${DRAFT}`, () => click(button('Reset', host)!));
        });

        it('forgets the change after a save that worked', async () => {
            replies[`PUT ${ROWS}/views/v1`] = [{ status: 200, body: { schema: 1, view: { ...view(), version: 4 } } }];
            await leaveBefore(`PUT ${ROWS}/views/v1`, () => click(button('Save for everyone', host)!));
        });

        it('forgets the change after a save as new view that worked', async () => {
            replies[`POST ${ROWS}/views`] = [
                { status: 201, body: { schema: 1, view: { ...view(), id: 'v9', name: 'Mine', version: 1 } } },
            ];
            await leaveBefore(`POST ${ROWS}/views`, () => {
                click(button('Save as new view', host.querySelector('[data-slot="draft-bar"]')!)!);
                const dialog = document.querySelector('[data-slot="save-as-new"]')!;
                type(dialog.querySelector<HTMLInputElement>('input')!, 'Mine');
                click(button('Save view', dialog)!);
            });
        });
    });

    describe('an account replaced without a sign-out', () => {
        it('never sends a waiting edit of the last person as the new one', async () => {
            await failedChange(ada);
            await reopen(ada, 2);
            await until(() => !!bar(), 'restored');
            await move('down');
            // Replaced before the edit's pause ends.
            render(asPerson(bob));
            await settle();
            await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
            expect(puts()).toHaveLength(1);
            expect(calls.filter((c) => c.method !== 'GET' && c.method !== 'POST')).toHaveLength(1);
        });

        it('never sends a save queued behind a write as the new person', async () => {
            await failedChange(ada);
            await reopen(ada, 2);
            await until(() => !!bar(), 'restored');
            let release = () => {};
            held[`PUT ${DRAFT}`] = new Promise((resolve) => (release = resolve));
            click(button('Try again', host)!);
            await until(() => puts().length === 2, 'the retry');
            click(button('Save for everyone', host)!);
            render(asPerson(bob));
            delete held[`PUT ${DRAFT}`];
            release();
            await settle();
            await settle();
            expect(viewPuts()).toHaveLength(0);
        });
    });

    describe('an account replaced while the table is not shown', () => {
        it('never sends a save queued behind a write as the new person', async () => {
            await failedChange(ada);
            await reopen(ada, 2);
            await until(() => !!bar(), 'restored');
            let release = () => {};
            held[`PUT ${DRAFT}`] = new Promise((resolve) => (release = resolve));
            click(button('Try again', host)!);
            await until(() => puts().length === 2, 'the retry');
            click(button('Save for everyone', host)!);
            render(<></>);
            setOwner(bob.id);
            delete held[`PUT ${DRAFT}`];
            release();
            await settle();
            await settle();
            expect(viewPuts()).toHaveLength(0);
        });

        it('never flushes a waiting edit of the last person when the table goes away', async () => {
            await failedChange(ada);
            await reopen(ada, 2);
            await until(() => !!bar(), 'restored');
            await move('down');
            setOwner(bob.id);
            render(<></>);
            await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
            expect(puts()).toHaveLength(1);
        });
    });

    describe('answers from an ended session', () => {
        it('a save answered after a sign-out and sign-in leaves the new change alone', async () => {
            await failedChange(ada);
            replies[`PUT ${ROWS}/views/v1`] = [{ status: 200, body: { schema: 1, view: { ...view(), version: 4 } } }];
            let release = () => {};
            held[`PUT ${ROWS}/views/v1`] = new Promise((resolve) => (release = resolve));
            click(button('Save for everyone', host)!);
            await until(() => viewPuts().length === 1, 'the save');
            forgetSessionMemory();
            render(<></>);
            render(asPerson(ada));
            await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
            await move('down');
            await until(() => puts().length === 2, 'the new change');
            await until(() => !!bar(), 'its bar');
            delete held[`PUT ${ROWS}/views/v1`];
            release();
            await settle();
            await settle();
            await reopen(ada, 3);
            await until(() => !!bar(), 'the new change is still kept');
        });

        it('an old autosave failing late does not replace the newer kept change', async () => {
            await openAs(ada);
            let release = () => {};
            held[`PUT ${DRAFT}`] = new Promise((resolve) => (release = resolve));
            replies[`PUT ${DRAFT}`] = [down];
            await move('up');
            await until(() => puts().length === 1, 'the old autosave');
            forgetSessionMemory();
            delete held[`PUT ${DRAFT}`];
            render(<></>);
            render(asPerson(ada));
            await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
            await move('down');
            await until(() => puts().length === 2 && !!bar(), 'the newer failure');
            release();
            await settle();
            await settle();
            await reopen(ada, 3);
            await until(() => !!bar(), 'restored');
            replies[`PUT ${DRAFT}`] = [saved(view())];
            click(button('Try again', host)!);
            await until(() => puts().length === 3, 'the retry');
            expect(puts()[2]!.body!.definition).toEqual(puts()[1]!.body!.definition);
        });
    });
});
