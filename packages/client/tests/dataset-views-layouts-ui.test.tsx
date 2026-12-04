// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type {
    CellConflict,
    FieldDisplay,
    RowWritten,
    ViewDefinitionResponse,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';

import {
    boardColumnKey,
    boardColumnValue,
    calendarDays,
    entryDays,
    shiftAnchor,
    weekdayOf,
    withLayout,
} from '../src/modules/dataspace/views/layouts';
import { TableView } from '../src/modules/dataspace/views/TableView';
import { withPriority } from '../src/modules/dataspace/views/view-model';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// The list, board, calendar and gallery layouts on the web (CB-451, step 10):
// the layout settings, each layout's rows and paging, a board's moves through
// the cell edit with its conflict and rollback, calendar range reads across a
// daylight-saving change, covers through the file route, and read-only views.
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
                { id: 'lost', label: 'Lost', color: 'red' },
            ],
        },
    }),
    field('amount', { kind: 'currency', fallback: 'number', settings: { currency: 'USD', minorUnits: true } }),
    field('starts', { kind: 'datetime' }),
    field('ends', { kind: 'datetime' }),
    field('due', { kind: 'date' }),
    field('photo', { kind: 'file' }),
];
const SHOWN = ['title', 'stage', 'amount', 'starts'];

const view = (patch: Partial<ViewDefinition> = {}): ViewDefinition => ({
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
    ...patch,
});
const row = (n: number, values: Partial<ViewRow['values']> = {}, group?: string | null): ViewRow => ({
    key: JSON.stringify(`k${n}`),
    stamp: `g1.${n}`,
    ...(group !== undefined ? { group } : {}),
    values: { id: `k${n}`, title: `Deal ${n}`, stage: 'open', amount: n * 100, starts: null, ends: null, ...values },
});
const page = (rows: ViewRow[], patch: Partial<ViewRowsPage> = {}): ViewRowsPage => ({
    schema: 1,
    viewId: 'v1',
    viewVersion: 3,
    draftUsed: false,
    datasetToken: 'g1.5',
    fields: FIELDS.filter((f) => SHOWN.includes(f.field)),
    compact: ['title', 'amount'],
    rows,
    users: {},
    files: {},
    next: null,
    truncated: false,
    at: 1,
    ...patch,
});
const written = (r: ViewRow): RowWritten => ({ schema: 1, row: r, users: {}, files: {} });

let root: Root;
let host: HTMLElement;
let calls: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
let replies: Record<string, Array<{ status: number; body: unknown; hold?: Promise<void> }>>;

const BASE = '/api/data/datasets/d1/tables/deals';
const ROWS = `POST ${BASE}/views/v1/rows`;
const rowPath = (n: number) => `${BASE}/rows/${encodeURIComponent(JSON.stringify(`k${n}`))}`;

function stub(def: ViewDefinition, first: ViewRowsPage, list: Partial<ViewListResponse> = {}) {
    calls = [];
    const listed: ViewListResponse = {
        schema: 1,
        dataset: { id: 'd1', name: 'Sales', spaceId: 's1', version: 1 },
        table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
        rights: { read: true, write: true, saveShared: true },
        fields: FIELDS,
        views: [{ id: 'v1', name: 'Pipeline', layout: def.layout, visibility: 'dataset', version: 3, hasDraft: false }],
        lastUsedViewId: 'v1',
        layouts: ['table', 'list', 'board', 'calendar', 'gallery'],
        ...list,
    };
    const definition: ViewDefinitionResponse = { schema: 1, view: def, skipped: [], fields: listed.fields };
    replies = {
        [`GET ${BASE}/views`]: [{ status: 200, body: listed }],
        [`GET ${BASE}/views/v1`]: [{ status: 200, body: definition }],
        [ROWS]: [{ status: 200, body: first }],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        const queue = replies[`${method} ${url.pathname}`];
        const reply = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? { status: 200, body: { ok: true } };
        await reply.hold;
        return new Response(JSON.stringify(reply.body), {
            status: reply.status,
            headers: { 'Content-Type': 'application/json' },
        });
    });
}

const zone = process.env.TZ;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.mocked(toast.error).mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
    process.env.TZ = zone;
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
const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (text: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find(
        (item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text,
    );
const key = (element: Element, name: string) =>
    act(() => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    });
const reads = () => calls.filter((c) => `${c.method} ${c.path}` === ROWS);
const patches = () => calls.filter((c) => c.method === 'PATCH');

async function open(def: ViewDefinition, first: ViewRowsPage, slot: string, list?: Partial<ViewListResponse>) {
    stub(def, first, list);
    act(() => root.render(<TableView datasetId="d1" table="deals" />));
    await until(() => !!host.querySelector(`[data-slot="${slot}"]`) && reads().length > 0, slot);
    await settle();
}

// The pure parts -----------------------------------------------------------------

it('switches a layout into a definition the server takes, and ranks fields shown first', () => {
    const grouped = view({
        query: { groupBy: [{ field: 'stage' }], sort: [{ field: 'title', dir: 'asc' }] },
        totals: { title: 'filled', amount: 'sum', id: 'count' },
    });
    const board = withLayout(grouped, 'board', FIELDS);
    expect(board).toMatchObject({ layout: 'board', options: { groupField: 'stage' }, totals: { amount: 'sum' } });
    expect(board.query).toEqual({ sort: [{ field: 'title', dir: 'asc' }] });
    expect(Object.keys(board.totals!)).toEqual(['amount']);
    const calendar = withLayout(view({ options: { endField: 'starts' } }), 'calendar', FIELDS);
    // The first date field is its date, and an end equal to it goes.
    expect(calendar.options).toEqual({ dateField: 'starts' });
    // A table keeps what other layouts read, so switching back finds it.
    expect(withLayout(board, 'table', FIELDS).options.groupField).toBe('stage');

    const entries = [{ field: 'title' }, { field: 'stage', priority: 1 }, { field: 'amount', priority: 2 }];
    expect(withPriority(entries, 'title', true).map((e) => e.priority)).toEqual([3, 1, 2]);
    expect(withPriority(entries, 'stage', false).map((e) => e.priority)).toEqual([undefined, undefined, 1]);

    const stage = FIELDS[2]!;
    const done = field('done', { kind: 'checkbox' });
    expect([boardColumnKey(stage, 'won'), boardColumnKey(stage, null), boardColumnKey(stage, '')]).toEqual([
        'won',
        null,
        null,
    ]);
    expect([boardColumnKey(done, 1), boardColumnKey(done, null)]).toEqual(['true', 'false']);
    expect([boardColumnValue(done, 'true'), boardColumnValue(stage, null)]).toEqual([true, null]);
});

it('counts a calendar in calendar dates, and places an instant on its day in the viewer’s zone across DST', () => {
    // November 2026 starts on a Sunday: six weeks from it; a Monday week starts the day after.
    const month = calendarDays('2026-11-21', 'month', 7);
    expect([month[0], month.at(-1), month.length]).toEqual(['2026-11-01', '2026-12-12', 42]);
    expect(calendarDays('2026-11-21', 'month', 1)[0]).toBe('2026-10-26');
    // The week of the spring change (March 8, 2026, in New York) is seven whole days.
    expect(calendarDays('2026-03-10', 'week', 7)).toEqual([
        '2026-03-08',
        '2026-03-09',
        '2026-03-10',
        '2026-03-11',
        '2026-03-12',
        '2026-03-13',
        '2026-03-14',
    ]);
    expect([shiftAnchor('2026-01-31', 'month', 1), shiftAnchor('2026-03-10', 'week', -1)]).toEqual([
        '2026-02-01',
        '2026-03-03',
    ]);
    expect(weekdayOf('2026-11-01')).toBe(7);
    const [starts, ends, due] = [FIELDS[4]!, FIELDS[5]!, FIELDS[6]!];
    const ny = 'America/New_York';
    // 00:30 before the fall change (EDT, UTC-4) and 23:30 after it (EST, UTC-5): both November 1.
    expect(entryDays({ starts: '2026-11-01T04:30:00Z' }, starts, undefined, ny)?.start).toBe('2026-11-01');
    expect(entryDays({ starts: Date.parse('2026-11-02T04:30:00Z') }, starts, undefined, ny)?.start).toBe('2026-11-01');
    // The same instants in Tokyo fall on their own days.
    expect(entryDays({ starts: '2026-11-01T04:30:00Z' }, starts, undefined, 'Asia/Tokyo')?.start).toBe('2026-11-01');
    expect(entryDays({ starts: '2026-11-01T16:30:00Z' }, starts, undefined, 'Asia/Tokyo')?.start).toBe('2026-11-02');
    // Several days with an end; an end before its start is a one-day entry; a date is its own day.
    expect(entryDays({ starts: '2026-03-07T15:00:00Z', ends: '2026-03-09T15:00:00Z' }, starts, ends, ny)).toMatchObject(
        { start: '2026-03-07', end: '2026-03-09' },
    );
    expect(entryDays({ starts: '2026-03-07T15:00:00Z', ends: '2026-03-01T15:00:00Z' }, starts, ends, ny)).toMatchObject(
        { start: '2026-03-07', end: '2026-03-07' },
    );
    expect(entryDays({ due: '2026-03-08' }, due, undefined, 'Asia/Tokyo')).toEqual({
        start: '2026-03-08',
        end: '2026-03-08',
    });
    expect(entryDays({ due: null }, due, undefined, ny)).toBeUndefined();
});

// The layout settings ----------------------------------------------------------------

it('saves a layout as the person’s draft, with its options and the priority fields', async () => {
    await open(view(), page([row(1), row(2)]), 'view-table');
    replies[`PUT ${BASE}/views/v1/draft`] = [
        {
            status: 200,
            body: { schema: 1, draft: { definition: view({ layout: 'board' }), baseVersion: 3, updatedAt: 2 } },
        },
    ];
    click(host.querySelector('[data-tool="Layout"]')!);
    const settings = document.querySelector('[data-slot="layout-settings"]')!;
    const radios = [...settings.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => [r.value, r.disabled])).toEqual([
        ['table', false],
        ['list', false],
        ['board', false],
        ['calendar', false],
        ['gallery', false],
    ]);
    click(radios.find((r) => r.value === 'board')!);
    await until(() => calls.some((c) => c.method === 'PUT'), 'the draft');
    const draft = calls.find((c) => c.method === 'PUT')!;
    expect(draft.body!.definition).toMatchObject({ layout: 'board', options: { groupField: 'stage' } });
    expect(document.querySelector('[data-slot="layout-settings"]')!.textContent).toContain('Columns by');
    // The draft saved, the rows are read again for its layout.
    await until(() => reads().length === 2, 'the board read');
});

it('marks fields to show first on small screens', async () => {
    await open(view(), page([row(1)]), 'view-table');
    click(host.querySelector('[data-tool="Fields"]')!);
    const box = document.querySelector<HTMLInputElement>('[aria-label="Show Amount first on small screens"]')!;
    click(box);
    await until(() => calls.some((c) => c.method === 'PUT'), 'the draft');
    const fields = (calls.find((c) => c.method === 'PUT')!.body!.definition as ViewDefinition).fields;
    expect(fields.find((f) => f.field === 'amount')).toEqual({ field: 'amount', priority: 1 });
});

it('offers no board or calendar for a table without a field to draw them from', async () => {
    const plain = [field('id', { kind: 'id', isKey: true }), field('title')];
    await open(view({ fields: [{ field: 'title' }] }), page([row(1)], { fields: [plain[1]!] }), 'view-table', {
        fields: plain,
    });
    click(host.querySelector('[data-tool="Layout"]')!);
    const disabled = [...document.querySelectorAll<HTMLInputElement>('input[name="view-layout"]:disabled')];
    expect(disabled.map((r) => r.value)).toEqual(['board', 'calendar']);
});

// List and gallery -------------------------------------------------------------------

it('lists rows with their title and priority fields, pages by cursor and opens at today', async () => {
    const list = view({ layout: 'list', options: { titleField: 'title' } });
    await open(list, page([row(1), row(2)], { next: 'c.2', opensAt: { group: null, row: '"k1"' } }), 'view-list');
    expect(reads()[0]!.body).toEqual({ schema: 1, around: 'today' });
    const entries = [...host.querySelectorAll('[data-slot="view-list"] li')];
    expect(entries.map((e) => e.querySelector('.font-medium')!.textContent)).toEqual(['Deal 1', 'Deal 2']);
    // The priority fields come first and stay on a phone; the others are for wider screens.
    const shown = [...entries[0]!.querySelectorAll('dl > div')];
    expect(shown.map((d) => [d.querySelector('dd')!.textContent, d.hasAttribute('data-compact')])).toEqual([
        ['$1.00', true],
        ['Open', false],
    ]);
    replies[ROWS] = [{ status: 200, body: page([row(3)], { next: null }) }];
    click(button('Load more')!);
    await until(() => host.querySelectorAll('[data-slot="view-list"] li').length === 3, 'the next page');
    expect(reads()[1]!.body).toEqual({ schema: 1, cursor: 'c.2' });
    // Rows lie above today: they are a button away.
    expect(button('Show earlier rows')).toBeDefined();
});

it('opens a row with every visible field, and edits one in place through the cell edit', async () => {
    const list = view({ layout: 'list' });
    await open(list, page([row(1)]), 'view-list');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { title: 'Renamed' })) }];
    click(host.querySelector('[data-slot="view-list"] button')!);
    await until(() => !!document.querySelector('[data-slot="row-detail"]'), 'the row');
    const detail = document.querySelector('[data-slot="row-detail"]')!;
    expect([...detail.querySelectorAll('dt')].map((d) => d.textContent)).toEqual([
        'Title',
        'Stage',
        'Amount',
        'Starts',
    ]);
    click(button('Edit Title', detail)!);
    const input = detail.querySelector<HTMLInputElement>('[data-slot="cell-editor"] input')!;
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    key(input, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toEqual({ schema: 1, field: 'title', from: 'Deal 1', to: 'Renamed' });
    await until(() => host.querySelector('[data-slot="view-list"] .font-medium')!.textContent === 'Renamed', 'saved');
});

it('reads a list from the top when the person asks for the rows above today', async () => {
    await open(view({ layout: 'list' }), page([row(5)], { opensAt: { group: null, row: '"k5"' } }), 'view-list');
    replies[ROWS] = [{ status: 200, body: page([row(1), row(5)]) }];
    click(host.querySelector('[data-part="from-top"]')!);
    await until(() => host.querySelectorAll('[data-slot="view-list"] li').length === 2, 'from the top');
    expect(reads()[1]!.body).toEqual({ schema: 1 });
    expect(button('Today')).toBeDefined();
});

it('draws a gallery’s cover from the dataset’s file route, and nothing for a file that isn’t an image', async () => {
    const gallery = view({ layout: 'gallery', options: { cardCover: 'photo' } });
    await open(
        gallery,
        page([row(1, { photo: 'f1' }), row(2, { photo: '["f2"]' }), row(3)], {
            files: {
                f1: { name: 'a.png', size: 10, type: 'image/png', thumb: true },
                f2: { name: 'b.pdf', size: 10, type: 'application/pdf', thumb: false },
            },
        }),
        'view-gallery',
    );
    expect(reads()[0]!.body).toEqual({ schema: 1, around: 'today' });
    const covers = [...host.querySelectorAll<HTMLImageElement>('[data-part="cover"]')];
    expect(covers.map((img) => img.getAttribute('src'))).toEqual(['/api/data/datasets/d1/files/f1?thumb=1']);
    expect(host.querySelectorAll('[data-slot="view-gallery"] li')).toHaveLength(3);
});

// Boards -------------------------------------------------------------------------

const boardView = view({ layout: 'board', options: { groupField: 'stage' }, totals: { amount: 'sum' } });
const boardPage = () =>
    page([row(1, {}, 'open'), row(2, {}, 'open'), row(3, { stage: 'won' }, 'won')], {
        groups: [
            { key: 'open', label: 'Open', count: 3, totals: { amount: 600 }, next: 'c.open', folded: false },
            { key: 'won', label: 'Won', count: 1, totals: { amount: 300 }, next: null, folded: false },
            { key: 'lost', label: 'Lost', count: 4, totals: { amount: 50 }, next: 'c.lost.0', folded: true },
            { key: null, label: 'No Stage', count: 0, totals: { amount: null }, next: null, folded: false },
        ],
    });
const column = (key: string | null) => host.querySelector(`[data-column='${JSON.stringify(key)}']`)!;
const cardsIn = (key: string | null) =>
    [...column(key).querySelectorAll('li[data-key]')].map((li) => li.getAttribute('data-key'));

it('draws a board’s columns with their counts and sums, folded ones closed, each paging on its own', async () => {
    await open(boardView, boardPage(), 'view-board');
    expect(reads()[0]!.body).toEqual({ schema: 1 });
    const names = [...host.querySelectorAll('[data-column]')].map(
        (c) => c.querySelector('h3')?.textContent ?? c.getAttribute('aria-label'),
    );
    expect(names).toEqual(['Open, 3 rows', 'Won, 1 row', 'Lost', 'No Stage, 0 rows']);
    expect(column('open').querySelector('[data-part="column-total"]')!.textContent).toBe('Sum of Amount: $6.00');
    expect(column('lost').hasAttribute('data-folded')).toBe(true);
    expect(cardsIn('open')).toEqual(['"k1"', '"k2"']);
    // A column's next page: its group and its cursor.
    replies[ROWS] = [{ status: 200, body: page([row(4, {}, 'open')], { next: null }) }];
    click(button('Load more', column('open'))!);
    await until(() => cardsIn('open').length === 3, 'the column’s next page');
    expect(reads()[1]!.body).toEqual({ schema: 1, cursor: 'c.open', group: 'open' });
    expect(button('Load more', column('open'))).toBeUndefined();
    // A folded column opens and reads its first page by the cursor it came with.
    replies[ROWS] = [{ status: 200, body: page([row(9, { stage: 'lost' }, 'lost')], { next: 'c.lost.1' }) }];
    click(button('Show column Lost, 4 cards')!);
    await until(() => cardsIn('lost').length === 1, 'the folded column');
    expect(reads()[2]!.body).toEqual({ schema: 1, cursor: 'c.lost.0', group: 'lost' });
});

it('moves a card with the keyboard as a cell edit, shown at once with its count and sum, keeping the rows loaded', async () => {
    await open(boardView, boardPage(), 'view-board');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { stage: 'won' })) }];
    click(button('Move Deal 1 to another column')!);
    click(document.querySelector('[data-move-to=\'"won"\']')!);
    expect(cardsIn('won')).toContain('"k1"');
    expect(column('won').querySelector('h3')!.textContent).toBe('Won, 2 rows');
    expect(column('open').querySelector('h3')!.textContent).toBe('Open, 2 rows');
    // The sums move with the card: $3.00 + $1.00 in Won, $6.00 - $1.00 in Open.
    expect(column('won').querySelector('[data-part="column-total"]')!.textContent).toBe('Sum of Amount: $4.00');
    expect(column('open').querySelector('[data-part="column-total"]')!.textContent).toBe('Sum of Amount: $5.00');
    expect(host.querySelector('[data-slot="board-status"]')!.textContent).toBe('Moved Deal 1 to Won.');
    await until(() => patches().length === 1, 'the move');
    expect(patches()[0]!.body).toEqual({ schema: 1, field: 'stage', from: 'open', to: 'won' });
    await settle();
    // Saved: nothing is read again, so no loaded card leaves, and the card keeps the focus.
    expect(reads()).toHaveLength(1);
    expect(cardsIn('won')).toContain('"k1"');
    expect(column('won').querySelector('h3')!.textContent).toBe('Won, 2 rows');
    expect(document.activeElement?.closest('li')?.getAttribute('data-key')).toBe('"k1"');
});

it('puts a beaten move where the server has it and asks; a refused one goes back', async () => {
    await open(boardView, boardPage(), 'view-board');
    replies[`PATCH ${rowPath(1)}`] = [
        {
            status: 409,
            body: {
                error: 'Changed.',
                code: 'cell_conflict',
                field: 'stage',
                current: 'lost',
                row: row(1, { stage: 'lost' }),
                users: {},
                files: {},
            } satisfies CellConflict,
        },
    ];
    click(button('Move Deal 1 to another column')!);
    click(document.querySelector('[data-move-to=\'"won"\']')!);
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the conflict');
    // The card is where the server has it: in a folded column, not in Won.
    expect(cardsIn('won')).toEqual(['"k3"']);
    expect(cardsIn('open')).toEqual(['"k2"']);
    // …and that column opens to show it.
    expect(column('lost').hasAttribute('data-folded')).toBe(false);
    expect(cardsIn('lost')).toContain('"k1"');
    click(button('Keep theirs')!);
    await until(() => !document.querySelector('[data-slot="cell-conflict"]'), 'the dialog closed');
    await until(() => document.activeElement?.closest('li')?.getAttribute('data-key') === '"k1"', 'the focus back');

    replies[`PATCH ${rowPath(2)}`] = [{ status: 403, body: { error: 'Read only.', code: 'read_only' } }];
    click(button('Move Deal 2 to another column')!);
    click(document.querySelector('[data-move-to=\'"won"\']')!);
    expect(cardsIn('won')).toContain('"k2"');
    await until(() => cardsIn('open').includes('"k2"'), 'the rollback');
    expect(cardsIn('won')).toEqual(['"k3"']);
    expect(toast.error).toHaveBeenCalled();
});

it('moves nothing on a read-only board', async () => {
    await open(boardView, boardPage(), 'view-board', {
        rights: { read: true, write: false, saveShared: false },
    });
    expect(host.querySelector('[data-part="move-to"]')).toBeNull();
    expect(host.querySelector('li[draggable="true"]')).toBeNull();
    click(host.querySelector('[data-column=\'"open"\'] [data-part="open"]')!);
    await until(() => !!document.querySelector('[data-slot="row-detail"]'), 'the row');
    expect(document.querySelector('[data-part="edit-field"]')).toBeNull();
});

// Calendars ------------------------------------------------------------------------

it('reads a calendar’s visible days in the viewer’s zone across a daylight-saving change, opening at today', async () => {
    process.env.TZ = 'America/New_York';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-21T15:00:00Z'));
    const calendar = view({
        layout: 'calendar',
        options: { dateField: 'starts', endField: 'ends', calendarMode: 'month' },
    });
    const range = {
        from: '2026-11-01',
        to: '2026-12-12',
        dateField: 'starts',
        endField: 'ends',
        timeZone: 'America/New_York',
    };
    await open(
        calendar,
        page(
            [
                // 00:30 EDT and 23:30 EST: both on November 1, the day the clocks go back.
                row(1, { starts: '2026-11-01T04:30:00Z' }),
                row(2, { starts: Date.parse('2026-11-02T04:30:00Z') }),
                row(3, { starts: '2026-11-20T15:00:00Z', ends: '2026-11-22T15:00:00Z' }),
            ],
            { range },
        ),
        'view-calendar',
    );
    expect(reads()[0]!.body).toEqual({ schema: 1, range: { from: '2026-11-01', to: '2026-12-12' }, limit: 500 });
    const day = (d: string) => host.querySelector<HTMLElement>(`[data-day="${d}"]`)!;
    expect([...day('2026-11-01').querySelectorAll('[data-entry]')].map((e) => e.getAttribute('data-entry'))).toEqual([
        '"k1"',
        '"k2"',
    ]);
    // A multi-day entry is in each of its days.
    for (const d of ['2026-11-20', '2026-11-21', '2026-11-22']) {
        expect(day(d).querySelector('[data-entry=\'"k3"\']')).not.toBeNull();
    }
    expect(day('2026-11-21').getAttribute('aria-current')).toBe('date');
    // The grid: rows of days, one taking the Tab stop, the arrows move it.
    const grid = host.querySelector('[role="grid"]')!;
    expect(grid.querySelectorAll('[role="row"]')).toHaveLength(7);
    expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(42);
    expect(day('2026-11-21').tabIndex).toBe(0);
    act(() => day('2026-11-21').focus());
    key(day('2026-11-21'), 'ArrowDown');
    expect(document.activeElement).toBe(day('2026-11-28'));
    // The next month: its six weeks are read.
    replies[ROWS] = [{ status: 200, body: page([], { range: { ...range, from: '2026-11-29', to: '2027-01-09' } }) }];
    click(button('Next month')!);
    await until(() => reads().length === 2, 'the next month');
    expect(reads()[1]!.body).toMatchObject({ range: { from: '2026-11-29', to: '2027-01-09' } });
    expect(host.querySelector('[data-part="calendar-title"]')!.textContent).toBe('December 2026');
    // The week of the day shown: its seven days.
    replies[ROWS] = [{ status: 200, body: page([], { range }) }];
    click(button('Week')!);
    await until(() => reads().length === 3, 'the week');
    expect(reads()[2]!.body).toMatchObject({ range: { from: '2026-11-29', to: '2026-12-05' } });
});

it('titles entries by a hidden field too, the key when no visible field is text', async () => {
    const list = view({ layout: 'list', fields: [{ field: 'stage' }], options: {} });
    await open(list, page([row(1), row(2)], { fields: [FIELDS[2]!], compact: ['stage'] }), 'view-list');
    expect([...host.querySelectorAll('[data-slot="view-list"] li .font-medium')].map((e) => e.textContent)).toEqual([
        'k1',
        'k2',
    ]);
});

it('opens a folded column a card moves into, and keeps the card’s focus', async () => {
    await open(boardView, boardPage(), 'view-board');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { stage: 'lost' })) }];
    click(button('Move Deal 1 to another column')!);
    click(document.querySelector('[data-move-to=\'"lost"\']')!);
    expect(column('lost').hasAttribute('data-folded')).toBe(false);
    expect(cardsIn('lost')).toContain('"k1"');
    expect(document.activeElement?.closest('li')?.getAttribute('data-key')).toBe('"k1"');
    await until(() => patches().length === 1, 'the move');
    await settle();
    expect(document.activeElement?.closest('li')?.getAttribute('data-key')).toBe('"k1"');
    // The column's own first page brings the rest of its cards, the moved one once.
    replies[ROWS] = [
        { status: 200, body: page([row(1, { stage: 'lost' }, 'lost'), row(9, { stage: 'lost' }, 'lost')]) },
    ];
    click(button('Load more', column('lost'))!);
    await until(() => cardsIn('lost').length === 2, 'the column’s cards');
    expect(reads()[1]!.body).toEqual({ schema: 1, cursor: 'c.lost.0', group: 'lost' });
    expect(cardsIn('lost')).toEqual(['"k1"', '"k9"']);
});

it('changes a column’s sum by a card’s edited amount, before and after it moves', async () => {
    await open(boardView, boardPage(), 'view-board');
    // The server's row after a title edit: someone made its amount $2.00 meanwhile.
    replies[`PATCH ${rowPath(1)}`] = [
        { status: 200, body: written(row(1, { title: 'Renamed', amount: 200 })) },
        { status: 200, body: written(row(1, { title: 'Renamed', amount: 200, stage: 'won' })) },
    ];
    click(host.querySelector('[data-key=\'"k1"\'] [data-part="open"]')!);
    await until(() => !!document.querySelector('[data-slot="row-detail"]'), 'the row');
    const detail = document.querySelector('[data-slot="row-detail"]')!;
    click(button('Edit Title', detail)!);
    const input = detail.querySelector<HTMLInputElement>('[data-slot="cell-editor"] input')!;
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Renamed');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    key(input, 'Enter');
    const total = (key: string) => column(key).querySelector('[data-part="column-total"]')!.textContent;
    await until(() => total('open') === 'Sum of Amount: $7.00', 'the sum with the new amount');
    key(document.activeElement ?? document.body, 'Escape');
    // Moved, the card takes its new amount along and leaves the amount it was read with.
    click(button('Move Renamed to another column')!);
    click(document.querySelector('[data-move-to=\'"won"\']')!);
    expect(total('open')).toBe('Sum of Amount: $5.00');
    expect(total('won')).toBe('Sum of Amount: $5.00');
    await until(() => patches().length === 2, 'the move');
    await settle();
    expect(total('open')).toBe('Sum of Amount: $5.00');
    expect(total('won')).toBe('Sum of Amount: $5.00');
});

it('keeps a column’s sum right when the board is read again while an amount edit is out', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await open(boardView, boardPage(), 'view-board');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { amount: 200 })), hold }];
    click(host.querySelector('[data-key=\'"k1"\'] [data-part="open"]')!);
    await until(() => !!document.querySelector('[data-slot="row-detail"]'), 'the row');
    const detail = document.querySelector('[data-slot="row-detail"]')!;
    click(button('Edit Amount', detail)!);
    const input = detail.querySelector<HTMLInputElement>('[data-slot="cell-editor"] input')!;
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    key(input, 'Enter');
    await until(() => patches().length === 1, 'the edit sent');
    expect(patches()[0]!.body).toEqual({ schema: 1, field: 'amount', from: 100, to: 200 });
    const total = () => column('open').querySelector('[data-part="column-total"]')!.textContent;
    await until(() => total() === 'Sum of Amount: $7.00', 'the sum shown at once');
    // Read again before the edit is answered: the server's sum and row have the amount it had.
    act(() => root.render(<TableView datasetId="d1" table="deals" refreshed={1} />));
    await until(() => reads().length === 2, 'the board again');
    await settle();
    expect(total()).toBe('Sum of Amount: $7.00');
    release();
    await settle();
    expect(total()).toBe('Sum of Amount: $7.00');
});

it('draws a column for a person the board wasn’t read with, when a conflict puts a card there', async () => {
    const owner = field('owner', { kind: 'person' });
    const people = view({ layout: 'board', options: { groupField: 'owner' } });
    const ada = { name: 'Ada', avatar: null, active: true };
    const bob = { name: 'Bob', avatar: null, active: true };
    await open(
        people,
        page([row(1, { owner: 'u1' }, 'u1')], {
            users: { u1: ada },
            groups: [
                { key: 'u1', label: 'Ada', count: 1, next: null, folded: false },
                { key: null, label: 'No Owner', count: 0, next: null, folded: false },
            ],
        }),
        'view-board',
        { fields: [...FIELDS, owner] },
    );
    replies[`PATCH ${rowPath(1)}`] = [
        {
            status: 409,
            body: {
                error: 'Changed.',
                code: 'cell_conflict',
                field: 'owner',
                current: 'u2',
                row: row(1, { owner: 'u2' }),
                users: { u2: bob },
                files: {},
            } satisfies CellConflict,
        },
    ];
    click(button('Move Deal 1 to another column')!);
    click(document.querySelector("[data-move-to='null']")!);
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the conflict');
    click(button('Keep theirs')!);
    await until(() => !document.querySelector('[data-slot="cell-conflict"]'), 'the dialog closed');
    expect(cardsIn('u2')).toEqual(['"k1"']);
    expect(column('u2').querySelector('h3')!.textContent).toBe('Bob, 1 row');
    await until(() => document.activeElement?.closest('li')?.getAttribute('data-key') === '"k1"', 'the focus');
});

it('orders a checkbox board’s columns as true and false only', async () => {
    const done = field('done', { kind: 'checkbox' });
    const checkbox = view({ layout: 'board', options: { groupField: 'done' } });
    await open(
        checkbox,
        page([row(1, { done: 1 }, 'true')], {
            groups: [
                { key: 'true', label: 'Checked', count: 1, next: null, folded: false },
                { key: 'false', label: 'Not checked', count: 0, next: null, folded: false },
            ],
        }),
        'view-board',
        { fields: [...FIELDS, done] },
    );
    replies[`PUT ${BASE}/views/v1/draft`] = [
        { status: 200, body: { schema: 1, draft: { definition: checkbox, baseVersion: 3, updatedAt: 2 } } },
    ];
    click(host.querySelector('[data-tool="Layout"]')!);
    const columns = document.querySelector('[aria-label="Columns: shown and their order"]')!;
    expect([...columns.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Checked', 'Not checked']);
    click(columns.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!);
    await until(() => calls.some((c) => c.method === 'PUT'), 'the draft');
    expect((calls.find((c) => c.method === 'PUT')!.body!.definition as ViewDefinition).options.columns).toEqual([
        { value: true },
        { value: false, hidden: true },
    ]);
});

it('opens the view again when a refresh finds it saved in another layout', async () => {
    const list = view({ layout: 'list' });
    stub(list, page([row(1)]));
    act(() => root.render(<TableView datasetId="d1" table="deals" refreshed={0} />));
    await until(() => !!host.querySelector('[data-slot="view-list"]'), 'the list');
    const calendar = view({ layout: 'calendar', options: { dateField: 'starts' }, version: 4 });
    replies[`GET ${BASE}/views/v1`] = [
        { status: 200, body: { schema: 1, view: calendar, skipped: [], fields: FIELDS } },
    ];
    replies[ROWS] = [
        {
            status: 400,
            body: {
                error: 'A calendar reads a range: send { from, to }.',
                code: 'invalid',
                problems: [{ path: '$.range', message: 'A calendar reads a range: send { from, to }.' }],
            },
        },
        { status: 200, body: page([], { viewVersion: 4 }) },
    ];
    act(() => root.render(<TableView datasetId="d1" table="deals" refreshed={1} />));
    await until(() => !!host.querySelector('[data-slot="view-calendar"]'), 'the calendar');
    expect(reads().at(-1)!.body).toHaveProperty('range');
    expect(toast.error).not.toHaveBeenCalled();
});
