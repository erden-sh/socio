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
    ViewFile,
    ViewListResponse,
    ViewRow,
    ViewRowsPage,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';

import { readDraft, unchanged } from '../src/modules/dataspace/views/row-writes';
import { RowDetail } from '../src/modules/dataspace/views/RowParts';
import { TableView } from '../src/modules/dataspace/views/TableView';
import { ViewTable } from '../src/modules/dataspace/views/ViewTable';
import { forgetSessionMemory } from '../src/shell/auth-channel';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// People and file fields in a table view (CB-451, step 10): the person picker searching and
// paging the directory, the lookup for ids the view hasn't named, deactivated people, file
// cells shown as chips, uploads with their progress and refusals, the cell write after an
// upload and its conflict, removal, the new-row form, and views that are read-only.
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
    field('title'),
    field('owner', { kind: 'person' }),
    field('team', { kind: 'people' }),
    field('docs', { kind: 'file' }),
];
const SHOWN = ['title', 'owner', 'team', 'docs'];
const PNG: ViewFile = { name: 'Acme logo.png', size: 120, type: 'image/png', thumb: false };
const PDF: ViewFile = { name: 'Brief.pdf', size: 900, type: 'application/pdf', thumb: false };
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
    version: 1,
});
const row = (n: number, values: Partial<ViewRow['values']> = {}): ViewRow => ({
    key: JSON.stringify(`k${n}`),
    stamp: `g1.${n}`,
    values: { id: `k${n}`, title: `Deal ${n}`, owner: 'ada', team: '["ada"]', docs: null, ...values },
});
const USERS = {
    ada: { name: 'Ada', avatar: null, active: true },
    zed: { name: 'Zed', avatar: null, active: false },
};
const page = (rows: ViewRow[], files: Record<string, ViewFile> = {}): ViewRowsPage => ({
    schema: 1,
    viewId: 'v1',
    viewVersion: 1,
    draftUsed: false,
    datasetToken: 'g1.5',
    fields: FIELDS.filter((f) => SHOWN.includes(f.field)),
    compact: ['title'],
    rows,
    users: USERS,
    files,
    next: null,
    truncated: false,
    at: 1,
});
const written = (r: ViewRow, files: Record<string, ViewFile> = {}): RowWritten => ({
    schema: 1,
    row: r,
    users: {},
    files,
});

let root: Root;
let host: HTMLElement;
let calls: Array<{ method: string; path: string; search: string; body?: Record<string, unknown> }>;
type Reply = { status: number; body: unknown } | 'offline';
let replies: Record<string, Reply[]>;
/** Per route: answers held back until released. */
let held: Record<string, Promise<void>>;

const ROWS = '/api/data/datasets/d1/tables/deals';
const FILES = '/api/data/datasets/d1/files';
const rowPath = (n: number) => `${ROWS}/rows/${encodeURIComponent(JSON.stringify(`k${n}`))}`;

/** The directory: people by name, `q` searching them, pages of `limit` from `cursor`. */
let directory: Array<{ id: string; name: string }>;
const people = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `u${i}`, name: `Person ${String(i).padStart(3, '0')}` }));

function stubRoutes(patch: { write?: boolean; rows?: ViewRow[]; files?: Record<string, ViewFile> } = {}) {
    calls = [];
    held = {};
    const list: ViewListResponse = {
        schema: 1,
        dataset: { id: 'd1', name: 'Sales', spaceId: 's1', version: 1 },
        table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
        rights: { read: true, write: patch.write ?? true, saveShared: true },
        fields: FIELDS,
        views: [{ id: 'v1', name: 'Pipeline', layout: 'table', visibility: 'dataset', version: 1, hasDraft: false }],
        lastUsedViewId: 'v1',
    };
    const definition: ViewDefinitionResponse = { schema: 1, view: view(), skipped: [], fields: FIELDS };
    replies = {
        [`GET ${ROWS}/views`]: [{ status: 200, body: list }],
        [`GET ${ROWS}/views/v1`]: [{ status: 200, body: definition }],
        [`POST ${ROWS}/views/v1/rows`]: [{ status: 200, body: page(patch.rows ?? [row(1)], patch.files) }],
        [`GET ${ROWS}/fields`]: [
            {
                status: 200,
                body: {
                    schema: 1,
                    canEdit: true,
                    fields: FIELDS.map((f) => ({ ...f, type: 'TEXT', kinds: [f.kind], version: 0 })),
                },
            },
        ],
        [`POST /api/people/lookup`]: [{ status: 200, body: { schema: 1, users: {} } }],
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
        if (method === 'GET' && url.pathname === '/api/people') {
            const q = (url.searchParams.get('q') ?? '').toLowerCase();
            const from = Number(url.searchParams.get('cursor') ?? 0);
            const limit = Number(url.searchParams.get('limit'));
            const found = directory.filter((p) => p.name.toLowerCase().includes(q));
            const listed = found.slice(from, from + limit).map((p) => ({ ...p, avatar: null }));
            const end = from + listed.length;
            return Response.json({ schema: 1, people: listed, next: end < found.length ? String(end) : null });
        }
        await held[`${method} ${url.pathname}`];
        const queue = replies[`${method} ${url.pathname}`];
        const reply = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? { status: 200, body: { ok: true } };
        if (reply === 'offline') {
            throw new TypeError('Failed to fetch');
        }
        return Response.json(reply.body, { status: reply.status });
    });
}

// Uploads go through XHR, for their progress: a stand-in that answers when released.
type UploadReply = { status: number; body?: unknown } | 'offline';
let uploads: FakeXhr[];
let uploadReplies: UploadReply[];
class FakeXhr {
    method = '';
    url = '';
    headers: Record<string, string> = {};
    body: unknown;
    status = 0;
    responseText = '';
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    aborted = false;
    open(method: string, url: string) {
        this.method = method;
        this.url = url;
    }
    setRequestHeader(name: string, value: string) {
        this.headers[name] = value;
    }
    send(body: unknown) {
        this.body = body;
        uploads.push(this);
    }
    abort() {
        this.aborted = true;
        this.onabort?.();
    }
    progress(loaded: number, total: number) {
        this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
    }
    answer(reply: UploadReply) {
        if (reply === 'offline') {
            this.onerror?.();
            return;
        }
        this.status = reply.status;
        this.responseText = reply.body === undefined ? '' : JSON.stringify(reply.body);
        this.onload?.();
    }
}
/** Answers every upload out, in order, from `uploadReplies`. */
const answerUploads = async () => {
    await act(async () => {
        for (const xhr of uploads.splice(0)) {
            xhr.answer(uploadReplies.shift()!);
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    });
};
const uploaded = (id: string, file: ViewFile) => ({ status: 201, body: { schema: 1, file: { id, ...file } } });

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    forgetSessionMemory();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    directory = [
        { id: 'ada', name: 'Ada' },
        { id: 'bob', name: 'Bob' },
        { id: 'zed', name: 'Zed' },
    ];
    uploads = [];
    uploadReplies = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.mocked(toast.error).mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const render = (node: React.ReactNode) => act(() => root.render(node));
const type = (element: HTMLInputElement, value: string) =>
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (text: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find(
        (item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text,
    );
const key = (element: Element, name: string) =>
    act(() => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });
const cellAt = (at: string) => host.querySelector<HTMLElement>(`[data-cell="${at}"]`)!;
const picker = (within: ParentNode = host) => within.querySelector<HTMLInputElement>('[role="combobox"]')!;
const options = (within: ParentNode = host) =>
    [...within.querySelectorAll('[role="option"]')].map((o) => o.textContent);
const chips = (within: ParentNode = host) =>
    [...within.querySelectorAll('[data-part="person-chip"]')].map((c) => c.textContent);
const patches = () => calls.filter((c) => c.method === 'PATCH');
const choose = (files: File[]) =>
    act(() => {
        const input = host.querySelector<HTMLInputElement>('[data-part="file-picker"]')!;
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
const png = (name = 'logo.png') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });

async function openView(patch?: Parameters<typeof stubRoutes>[0]) {
    stubRoutes(patch);
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
}
/** Opens a cell's editor by keyboard. */
const openCell = (at: string) => {
    act(() => cellAt(at).focus());
    key(cellAt(at), 'Enter');
};

// The pure parts ------------------------------------------------------------------

it('writes a file field as a list of ids, none as empty, and compares lists by their ids', () => {
    const docs = FIELDS[4]!;
    expect(readDraft(['f1', 'f2'], docs, 'UTC')).toEqual({ ok: true, value: ['f1', 'f2'] });
    expect(readDraft([], docs, 'UTC')).toEqual({ ok: true, value: null });
    expect(readDraft([], { ...docs, required: true }, 'UTC')).toEqual({ ok: false, problem: 'required' });
    // One id as text, or JSON text of a list, is the same list.
    expect(unchanged('f1', ['f1'], docs)).toBe(true);
    expect(unchanged('["f1","f2"]', ['f2', 'f1'], docs)).toBe(true);
    expect(unchanged(null, null, docs)).toBe(true);
    expect(unchanged(['f1'], null, docs)).toBe(false);
});

// People ----------------------------------------------------------------------------

it('searches the directory as the person types, a page at a time, and picks a person by keyboard', async () => {
    directory = people(120);
    await openView();
    openCell('0:1');
    const input = picker();
    expect(input.getAttribute('aria-label')).toBe('Edit Owner');
    expect(document.activeElement).toBe(input);
    // The chosen one shows by name; the list opens only once the person types or asks for it.
    expect(chips()).toEqual(['Ada']);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    type(input, 'pers');
    type(input, 'person');
    await until(() => options().length === 50, 'the first page');
    // Searched once typing paused, with what was typed last.
    const searches = calls.filter((c) => c.path === '/api/people');
    expect(searches.map((c) => new URLSearchParams(c.search).get('q'))).toEqual(['person']);
    expect(new URLSearchParams(searches[0]!.search).get('limit')).toBe('50');
    expect(host.querySelector('[aria-live="polite"][id]')!.textContent).toBe('50 people');
    // Down past the last one listed reads the next page.
    for (let i = 0; i < 50; i++) {
        key(input, 'ArrowDown');
    }
    await until(() => options().length === 100, 'the second page');
    expect(new URLSearchParams(calls.filter((c) => c.path === '/api/people').at(-1)!.search).get('cursor')).toBe('50');
    // The mouse reads the rest.
    click(host.querySelector('[data-part="person-more"]')!);
    await until(() => options().length === 120, 'the last page');
    expect(host.querySelector('[data-part="person-more"]')).toBeNull();
    const active = () => host.querySelector('[role="option"][aria-selected="true"]')!;
    expect(input.getAttribute('aria-activedescendant')).toBe(active().id);
    // The option the keys reach is scrolled into sight.
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    key(input, 'ArrowUp');
    expect(seen).toHaveBeenLastCalledWith({ block: 'nearest' });
    expect(seen.mock.contexts.at(-1)).toBe(active());
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    // Enter chooses; Enter again (the list closed) saves.
    type(input, 'person 007');
    await until(() => options().length === 1, 'the search');
    key(input, 'ArrowDown');
    key(input, 'Enter');
    expect(chips()).toEqual(['Person 007']);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { owner: 'u7' })) }];
    key(input, 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'owner', from: 'ada', to: 'u7' });
});

it('never lists, or lets Enter choose, the people of a search since replaced', async () => {
    await openView();
    openCell('0:1');
    type(picker(), 'ada');
    await until(() => options().includes('Ada'), 'the first search');
    // Typed over: until the new search answers, the old one's people are gone.
    type(picker(), 'bob');
    expect(options()).toEqual([]);
    // Enter waits for it: it neither chooses Ada nor saves.
    key(picker(), 'Enter');
    expect(chips()).toEqual(['Ada']);
    expect(picker()).not.toBeNull();
    await until(() => options().includes('Bob'), 'the new search');
    key(picker(), 'Enter');
    expect(chips()).toEqual(['Bob']);
    // Escape (the list closed) cancels the edit.
    key(picker(), 'Escape');
    expect(picker()).toBeNull();
    await settle();
    expect(patches()).toEqual([]);
});

it('cancels from a chip’s remove button with Escape, as from the search', async () => {
    await openView({ rows: [row(1, { team: '["ada"]' })] });
    openCell('0:2');
    const remove = button('Remove Ada', host)!;
    act(() => remove.focus());
    key(remove, 'Escape');
    expect(picker()).toBeNull();
    await settle();
    expect(patches()).toEqual([]);
    expect(document.activeElement).toBe(cellAt('0:2'));
});

it('names an id the view hasn’t through the lookup, and one nobody has as an unknown person', async () => {
    await openView({ rows: [row(1, { owner: 'u-gone', team: '["ada","u-cy","u-gone"]' })] });
    replies['POST /api/people/lookup'] = [
        { status: 200, body: { schema: 1, users: { 'u-cy': { name: 'Cy', avatar: null, active: true } } } },
    ];
    openCell('0:2');
    await until(() => !host.textContent!.includes('Looking up'), 'the lookup');
    expect(chips()).toEqual(['Ada', 'Cy', 'Unknown person']);
    const lookups = calls.filter((c) => c.path === '/api/people/lookup');
    expect(lookups.map((c) => c.body)).toEqual([{ schema: 1, ids: ['u-cy', 'u-gone'] }]);
    key(picker(), 'Escape');
    // Asked once a visit: the cell opened again asks nothing more.
    openCell('0:2');
    await settle();
    expect(calls.filter((c) => c.path === '/api/people/lookup')).toHaveLength(1);
    expect(chips()).toEqual(['Ada', 'Cy', 'Unknown person']);
    key(picker(), 'Escape');
});

it('keeps nothing a lookup answers after a sign-out: the next session asks again', async () => {
    await openView({ rows: [row(1, { owner: 'socio:s1' })] });
    let release!: () => void;
    held['POST /api/people/lookup'] = new Promise((resolve) => (release = resolve));
    replies['POST /api/people/lookup'] = [
        {
            status: 200,
            body: { schema: 1, users: { 'socio:s1': { name: 'Private helper', avatar: null, active: true } } },
        },
        { status: 200, body: { schema: 1, users: {} } },
    ];
    openCell('0:1');
    await until(() => calls.some((c) => c.path === '/api/people/lookup'), 'the lookup');
    key(picker(), 'Escape');
    // Signed out while it is out; its answer comes after.
    forgetSessionMemory();
    release();
    await settle();
    delete held['POST /api/people/lookup'];
    openCell('0:1');
    await until(() => calls.filter((c) => c.path === '/api/people/lookup').length === 2, 'a new lookup');
    await until(() => !host.textContent!.includes('Looking up'), 'its answer');
    expect(chips()).toEqual(['Unknown person']);
    key(picker(), 'Escape');
});

it('shows a deactivated person as such, removable, and never offers them', async () => {
    await openView({ rows: [row(1, { team: '["zed"]' })] });
    openCell('0:2');
    expect(chips()).toEqual(['Zed (deactivated)']);
    expect(host.querySelector('[data-part="person-chip"]')!.getAttribute('data-muted')).toBe('true');
    // The directory lists active people only; even one a page lists, the view knows as deactivated.
    type(picker(), 'd');
    await until(() => options().length > 0, 'the search');
    expect(options()).toEqual(['Ada']);
    // Escape closes the list (the editor stays); Backspace in an empty search removes the last one chosen.
    type(picker(), '');
    key(picker(), 'Escape');
    expect(picker().getAttribute('aria-expanded')).toBe('false');
    key(picker(), 'Backspace');
    expect(chips()).toEqual([]);
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { team: '[]' })) }];
    key(picker(), 'Enter');
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'team', from: '["zed"]', to: [] });
});

it('picks people in the new-row form, and Escape in the list leaves the form open', async () => {
    await openView();
    click(host.querySelector('[data-part="new-row-button"]')!);
    await until(() => button('Add row', document)?.disabled === false, 'the form');
    const form = document.querySelector('[data-slot="new-row"]')!;
    const team = form.querySelector('[data-field="team"]')!;
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k9');
    type(picker(team), 'b');
    await until(() => options(team).includes('Bob'), 'the search');
    click([...team.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Bob')!);
    type(picker(team), 'a');
    await until(() => options(team).includes('Ada'), 'the search');
    // Bob, chosen, isn't offered again.
    expect(options(team)).not.toContain('Bob');
    key(picker(team), 'Escape');
    expect(document.querySelector('[data-slot="new-row"]')).toBe(form);
    expect(picker(team).getAttribute('aria-expanded')).toBe('false');
    expect(chips(team)).toEqual(['Bob']);
    replies[`POST ${ROWS}/rows`] = [{ status: 201, body: written(row(9)) }];
    click(button('Add row', form)!);
    await until(() => calls.some((c) => c.method === 'POST' && c.path === `${ROWS}/rows`), 'the row');
    expect(calls.find((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)!.body).toMatchObject({
        values: { id: 'k9', team: ['bob'] },
    });
});

// Files -----------------------------------------------------------------------------

it('shows files as chips with their name and type, images with a picture, opened through the download route', async () => {
    await openView({
        write: false,
        // The names say nothing of the type: the server's type, from the content, decides.
        rows: [row(1, { docs: '["f1","f2","f3","gone"]' })],
        files: {
            f1: { ...PNG, name: 'report.pdf' },
            f2: { ...PDF, name: 'photo.png' },
            f3: { ...PNG, name: 'thumbed.webp', type: 'image/webp', thumb: true },
        },
    });
    const cell = cellAt('0:3');
    const chipsShown = [...cell.querySelectorAll('[data-part="file-chip"]')];
    expect(chipsShown.map((c) => c.textContent)).toEqual([
        'report.pdfPNG',
        'photo.pngPDF',
        'thumbed.webpWEBP',
        'File not available',
    ]);
    const links = [...cell.querySelectorAll('a')];
    // Links stay out of the Tab order in the table, which moves by cell.
    expect(links.map((a) => [a.getAttribute('href'), a.getAttribute('tabindex'), a.getAttribute('rel')])).toEqual([
        [`${FILES}/f1`, '-1', 'noopener noreferrer'],
        [`${FILES}/f2?download=1`, '-1', 'noopener noreferrer'],
        [`${FILES}/f3`, '-1', 'noopener noreferrer'],
    ]);
    expect([...cell.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
        `${FILES}/f1`,
        `${FILES}/f3?thumb=1`,
    ]);
    expect(cell.querySelector('iframe, object, embed')).toBeNull();
    // Read-only: Enter opens the files' links for the keyboard, without upload or removal.
    expect(cell.dataset.editable).toBeUndefined();
    openCell('0:3');
    const viewer = host.querySelector('[data-slot="file-viewer"]')!;
    expect(viewer.getAttribute('aria-label')).toBe('Files of Docs');
    expect(document.activeElement).toBe(viewer.querySelector('a'));
    expect(viewer.querySelector('a')!.hasAttribute('tabindex')).toBe(false);
    expect(host.querySelector('[data-part="file-add"], [data-part="file-remove"]')).toBeNull();
    key(viewer.querySelector('a')!, 'Escape');
    expect(host.querySelector('[data-slot="file-viewer"]')).toBeNull();
    await settle();
    expect(document.activeElement).toBe(cellAt('0:3'));
});

it('closes a file viewer whose row is gone, and other cells open again', async () => {
    const shown = FIELDS.filter((f) => SHOWN.includes(f.field));
    const table = (rows: ViewRow[]) => (
        <ViewTable
            datasetId="d1"
            label="Deals"
            fields={shown}
            entries={[]}
            rows={rows}
            users={USERS}
            files={{ f1: PNG }}
            editing={{
                canEdit: (f) => f.field === 'title',
                onEdit: () => {},
                pending: new Set(),
                onUploaded: () => {},
            }}
        />
    );
    render(table([row(1, { docs: '["f1"]' }), row(2)]));
    openCell('0:3');
    expect(host.querySelector('[data-slot="file-viewer"]')).not.toBeNull();
    // The row is read again without it.
    render(table([row(2)]));
    await settle();
    expect(host.querySelector('[data-slot="file-viewer"]')).toBeNull();
    openCell('0:0');
    expect(host.querySelector('[data-slot="cell-editor"] input')).not.toBeNull();
});

it('focuses a viewer of only unavailable files, so Escape closes it', async () => {
    await openView({ write: false, rows: [row(1, { docs: '["gone"]' })] });
    openCell('0:3');
    const viewer = host.querySelector<HTMLElement>('[data-slot="file-viewer"]')!;
    expect(document.activeElement).toBe(viewer);
    key(viewer, 'Escape');
    expect(host.querySelector('[data-slot="file-viewer"]')).toBeNull();
    await settle();
    expect(document.activeElement).toBe(cellAt('0:3'));
});

it('moves by Tab among an editable cell’s files before leaving it', async () => {
    await openView({ rows: [row(1, { docs: '["f2"]' })], files: { f2: PDF } });
    openCell('0:3');
    const shift = (element: Element) =>
        act(() =>
            element.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
            ),
        );
    const add = button('Add files', host)!;
    shift(add);
    expect(document.activeElement).toBe(button('Remove Brief.pdf', host));
    shift(document.activeElement!);
    const link = host.querySelector<HTMLAnchorElement>('[data-slot="file-input"] a')!;
    expect(document.activeElement).toBe(link);
    expect(link.getAttribute('href')).toBe(`${FILES}/f2?download=1`);
    // Forward again, then past the first stop: the editor's Shift+Tab, to the cell before.
    key(link, 'Tab');
    expect(document.activeElement).toBe(button('Remove Brief.pdf', host));
    shift(document.activeElement!);
    shift(document.activeElement!);
    expect(host.querySelector('[data-slot="file-input"]')).toBeNull();
    await settle();
    expect(document.activeElement).toBe(cellAt('0:2'));
    expect(patches()).toEqual([]);
});

it('keeps an upload going when rows are added to a group above its cell', async () => {
    const shown = FIELDS.filter((f) => SHOWN.includes(f.field));
    const edits: unknown[] = [];
    const table = (rows: ViewRow[]) => (
        <ViewTable
            datasetId="d1"
            label="Deals"
            fields={shown}
            entries={[]}
            rows={rows}
            groups={[
                { key: 'a', label: 'A', count: 2, next: null, folded: false },
                { key: 'b', label: 'B', count: 1, next: null, folded: false },
            ]}
            users={USERS}
            files={{}}
            editing={{
                canEdit: () => true,
                onEdit: (r, f, to, from) => edits.push([r.key, f.field, from, to]),
                pending: new Set(),
                onUploaded: () => {},
            }}
        />
    );
    const inGroup = (r: ViewRow, group: string) => ({ ...r, group });
    render(table([inGroup(row(1), 'a'), inGroup(row(3), 'b')]));
    openCell('1:3');
    choose([png('slow.png')]);
    const [xhr] = uploads;
    // Read again with a row more in the group above.
    render(table([inGroup(row(1), 'a'), inGroup(row(2), 'a'), inGroup(row(3), 'b')]));
    await settle();
    expect(xhr!.aborted).toBe(false);
    expect(host.querySelector('[data-part="file-upload"]')).not.toBeNull();
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => edits.length === 1, 'the edit');
    expect(edits).toEqual([[row(3).key, 'docs', null, ['f9']]]);
});

it('uploads a file with its progress told, then writes its id as a compare-and-set', async () => {
    await openView({ rows: [row(1, { docs: '["f1"]' })], files: { f1: PDF } });
    openCell('0:3');
    expect(document.activeElement).toBe(button('Add files', host));
    choose([png('Acme logo.png')]);
    const [xhr] = uploads;
    expect(xhr!.url).toBe(`${FILES}?schema=1`);
    expect(xhr!.headers).toEqual({
        'Content-Type': 'application/octet-stream',
        'X-CB-Upload': '1',
        'X-File-Name': encodeURIComponent('Acme logo.png'),
        'X-File-Type': 'image/png',
    });
    act(() => xhr!.progress(40, 100));
    const bar = host.querySelector<HTMLProgressElement>('[data-part="file-upload"] progress')!;
    expect(bar.getAttribute('aria-label')).toBe('Uploading Acme logo.png');
    expect(bar.value).toBe(0.4);
    expect(host.querySelector('[data-part="file-status"]')!.textContent).toBe('Uploading Acme logo.png…');
    expect(host.querySelector('[data-slot="file-input"]')!.getAttribute('aria-busy')).toBe('true');
    // The editor stays open while the upload is out, whatever has the focus.
    act(() => cellAt('0:0').focus());
    expect(host.querySelector('[data-slot="file-input"]')).not.toBeNull();
    replies[`PATCH ${rowPath(1)}`] = [
        { status: 200, body: written(row(1, { docs: '["f1","f9"]' }), { f1: PDF, f9: PNG }) },
    ];
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', from: '["f1"]', to: ['f1', 'f9'] });
    // Shown at once, named from the upload's answer.
    expect([...cellAt('0:3').querySelectorAll('[data-part="file-chip"]')].map((c) => c.textContent)).toEqual([
        'Brief.pdfPDF',
        'Acme logo.pngPNG',
    ]);
    await until(() => !cellAt('0:3').hasAttribute('aria-busy'), 'the answer');
    expect(host.querySelector('[data-slot="edit-status"]')!.textContent).toBe('Saved Docs.');
});

it('keeps an upload going through Tab and Shift+Tab, and Escape stops it', async () => {
    await openView();
    openCell('0:3');
    choose([png('slow.png')]);
    const [xhr] = uploads;
    const add = button('Add files', host)!;
    key(add, 'Tab');
    act(() =>
        add.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
        ),
    );
    expect(host.querySelector('[data-slot="file-input"]')).not.toBeNull();
    expect(xhr!.aborted).toBe(false);
    expect(patches()).toEqual([]);
    // Then it is written as usual.
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { docs: '["f9"]' }), { f9: PNG }) }];
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', to: ['f9'] });
    await until(() => !cellAt('0:3').hasAttribute('aria-busy'), 'the answer');
    // Escape stops one and closes the editor, writing nothing.
    openCell('0:3');
    choose([png('stopped.png')]);
    const [second] = uploads;
    key(button('Add files', host)!, 'Escape');
    expect(second!.aborted).toBe(true);
    expect(host.querySelector('[data-slot="file-input"]')).toBeNull();
    await settle();
    expect(patches()).toHaveLength(1);
});

it('tells each refusal in words, by file, and writes only the files that went in', async () => {
    await openView();
    openCell('0:3');
    choose([png('big.png'), png('page.html'), png('fast.png'), png('proxy.png'), png('away.png'), png('ok.png')]);
    uploadReplies = [
        { status: 413, body: { error: 'Files can be at most 1 MB.', code: 'file_too_large', params: { max: 1 } } },
        {
            status: 415,
            body: { error: 'Datasets take PNG, JPEG, GIF and WebP images and PDFs.', code: 'unsupported_file' },
        },
        {
            status: 429,
            body: {
                error: 'Too many uploads: at most 60 a minute. Wait a moment and try again.',
                code: 'dataspace.upload_rate',
                params: { max: 60 },
            },
        },
        // A proxy's refusal, without words of the server's.
        { status: 413 },
        'offline',
        uploaded('f6', PNG),
    ];
    for (let i = 0; i < 6; i++) {
        await until(() => uploads.length === 1, `upload ${i + 1}`);
        await answerUploads();
    }
    const problems = () => [...host.querySelectorAll('[data-part="file-problem"]')].map((p) => p.textContent);
    await until(() => problems().length === 5, 'the refusals');
    expect(problems()).toEqual([
        'big.png was not added: Files can be at most 1 MB.',
        'page.html was not added: Datasets take PNG, JPEG, GIF and WebP images and PDFs.',
        'fast.png was not added: Too many uploads: at most 60 a minute. Wait a moment and try again.',
        'proxy.png was not added: The file is too large.',
        'away.png was not added: The server could not be reached.',
    ]);
    expect(host.querySelector('[data-part="file-status"]')!.textContent).toContain('big.png was not added');
    // With refusals the editor stays open, so they can be read; the file that went in is
    // written once the person leaves the cell (or presses Escape to drop it).
    expect(patches()).toEqual([]);
    expect([...host.querySelectorAll('[data-slot="file-input"] [data-part="file-chip"]')].length).toBe(1);
    act(() => cellAt('0:0').focus());
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', from: null, to: ['f6'] });
    expect(host.querySelector('[data-slot="file-input"]')).toBeNull();
});

it('saves what went in once an upload the person left is in, and tells its refusals', async () => {
    await openView();
    openCell('0:3');
    choose([png('ok.png'), png('page.html')]);
    // The person clicks another cell while the upload is out: the editor waits for it.
    act(() => cellAt('0:0').focus());
    expect(host.querySelector('[data-slot="file-input"]')).not.toBeNull();
    replies[`PATCH ${rowPath(1)}`] = [{ status: 200, body: written(row(1, { docs: '["f1"]' }), { f1: PNG }) }];
    uploadReplies = [
        uploaded('f1', PNG),
        {
            status: 415,
            body: { error: 'Datasets take PNG, JPEG, GIF and WebP images and PDFs.', code: 'unsupported_file' },
        },
    ];
    await until(() => uploads.length === 1, 'the first upload');
    await answerUploads();
    await until(() => uploads.length === 1, 'the second upload');
    await answerUploads();
    await until(() => patches().length === 1, 'the edit');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', from: null, to: ['f1'] });
    expect(host.querySelector('[data-slot="file-input"]')).toBeNull();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        'page.html was not added: Datasets take PNG, JPEG, GIF and WebP images and PDFs.',
    );
    // The focus stays where the person put it.
    expect(document.activeElement).toBe(cellAt('0:0'));
});

it('takes a dropped file, and answers a write someone beat with the conflict', async () => {
    await openView();
    openCell('0:3');
    const zone = host.querySelector('[data-slot="file-input"]')!;
    act(() => {
        const event = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: { files: [png('dropped.png')], types: ['Files'] } });
        zone.dispatchEvent(event);
    });
    expect(uploads).toHaveLength(1);
    replies[`PATCH ${rowPath(1)}`] = [
        {
            status: 409,
            body: {
                error: 'Someone changed this cell since you read it.',
                code: 'cell_conflict',
                field: 'docs',
                current: '["f2"]',
                row: row(1, { docs: '["f2"]' }),
                users: {},
                files: { f2: PDF },
            } satisfies CellConflict,
        },
    ];
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => !!document.querySelector('[data-slot="cell-conflict"]'), 'the conflict');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', from: null, to: ['f9'] });
    const dialog = document.querySelector('[data-slot="cell-conflict"]')!;
    expect(dialog.querySelector('[data-part="theirs"]')!.textContent).toBe('Brief.pdf');
    // The cell shows what is there now while the person chooses.
    expect(cellAt('0:3').textContent).toBe('Brief.pdfPDF');
});

it('removes a file from a cell at once, and the last one clears it', async () => {
    await openView({ rows: [row(1, { docs: '["f1","f2"]' })], files: { f1: PNG, f2: PDF } });
    openCell('0:3');
    replies[`PATCH ${rowPath(1)}`] = [
        { status: 200, body: written(row(1, { docs: '["f2"]' }), { f2: PDF }) },
        { status: 200, body: written(row(1, { docs: null })) },
    ];
    click(button('Remove Acme logo.png', host)!);
    await until(() => patches().length === 1, 'the removal');
    expect(patches()[0]!.body).toMatchObject({ field: 'docs', from: '["f1","f2"]', to: ['f2'] });
    await until(() => !cellAt('0:3').hasAttribute('aria-busy'), 'the answer');
    openCell('0:3');
    click(button('Remove Brief.pdf', host)!);
    await until(() => patches().length === 2, 'the last removal');
    expect(patches()[1]!.body).toMatchObject({ field: 'docs', from: '["f2"]', to: null });
});

it('uploads in the new-row form and sends the ids with the row, waiting for uploads still out', async () => {
    await openView();
    click(host.querySelector('[data-part="new-row-button"]')!);
    await until(() => button('Add row', document)?.disabled === false, 'the form');
    const form = document.querySelector<HTMLElement>('[data-slot="new-row"]')!;
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k9');
    act(() => {
        const input = form.querySelector<HTMLInputElement>('[data-part="file-picker"]')!;
        Object.defineProperty(input, 'files', { value: [png('a.png')], configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(button('Add row', form)!.disabled).toBe(true);
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => button('Add row', form)!.disabled === false, 'the upload');
    expect([...form.querySelectorAll('[data-part="file-chip"]')].map((c) => c.textContent)).toEqual([
        'Acme logo.pngPNG',
    ]);
    // Nothing is written to a row until the row is made.
    expect(patches()).toEqual([]);
    replies[`POST ${ROWS}/rows`] = [{ status: 201, body: written(row(9)) }];
    click(button('Add row', form)!);
    await until(() => calls.some((c) => c.method === 'POST' && c.path === `${ROWS}/rows`), 'the row');
    expect(calls.find((c) => c.method === 'POST' && c.path === `${ROWS}/rows`)!.body).toMatchObject({
        values: { id: 'k9', docs: ['f9'] },
    });
});

it('takes no file in the new-row form while its try is out or locked for a retry', async () => {
    await openView();
    click(host.querySelector('[data-part="new-row-button"]')!);
    await until(() => button('Add row', document)?.disabled === false, 'the form');
    const form = document.querySelector<HTMLElement>('[data-slot="new-row"]')!;
    type(form.querySelector<HTMLInputElement>('[aria-label="Id (required)"]')!, 'k9');
    const drop = () =>
        act(() => {
            const event = new Event('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'dataTransfer', { value: { files: [png('late.png')], types: ['Files'] } });
            form.querySelector('[data-slot="file-input"]')!.dispatchEvent(event);
        });
    // While the try is out.
    let release!: () => void;
    held[`POST ${ROWS}/rows`] = new Promise((resolve) => (release = resolve));
    replies[`POST ${ROWS}/rows`] = ['offline', { status: 201, body: written(row(9)) }];
    click(button('Add row', form)!);
    drop();
    expect(uploads).toEqual([]);
    release();
    // Locked for its retry: the same values go again, and no file is taken meanwhile.
    await until(() => !!form.querySelector('[data-part="new-row-locked"]'), 'the lock');
    delete held[`POST ${ROWS}/rows`];
    drop();
    expect(uploads).toEqual([]);
    expect(form.querySelector('[data-part="file-chip"], [data-part="file-upload"]')).toBeNull();
    expect(button('Add files', form)!.disabled).toBe(true);
    click(button('Try again', form)!);
    await until(() => calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).length === 2, 'the retry');
    const sent = calls.filter((c) => c.method === 'POST' && c.path === `${ROWS}/rows`).map((c) => c.body!);
    expect(sent[1]).toEqual(sent[0]);
    expect((sent[1]!.values as Record<string, unknown>).docs).toBeUndefined();
});

it('shows and uploads a row’s files in its detail, opened from another layout', async () => {
    const edits: unknown[] = [];
    const open = row(1, { docs: '["f2"]' });
    render(
        <RowDetail
            datasetId="d1"
            row={open}
            title="Deal 1"
            fields={FIELDS.filter((f) => SHOWN.includes(f.field))}
            users={USERS}
            files={{ f2: PDF }}
            editing={{
                canEdit: () => true,
                onEdit: (r, f, to, from) => edits.push([r.key, f.field, from, to]),
                pending: new Set(),
                onUploaded: () => {},
            }}
            onClose={() => {}}
        />,
    );
    const detail = document.querySelector('[data-slot="row-detail"]')!;
    const docs = detail.querySelector('[data-field="docs"]')!;
    expect(docs.querySelector('a')!.getAttribute('href')).toBe(`${FILES}/f2?download=1`);
    click(button('Edit Docs', detail)!);
    act(() => {
        const input = docs.querySelector<HTMLInputElement>('[data-part="file-picker"]')!;
        Object.defineProperty(input, 'files', { value: [png('a.png')], configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    uploadReplies = [uploaded('f9', PNG)];
    await answerUploads();
    await until(() => edits.length === 1, 'the edit');
    expect(edits).toEqual([[open.key, 'docs', '["f2"]', ['f2', 'f9']]]);
});

it('closes only the picker’s list on Escape in a row’s detail, keeping the person chosen', async () => {
    stubRoutes();
    const edits: unknown[] = [];
    let closed = 0;
    const open = row(1);
    render(
        <RowDetail
            datasetId="d1"
            row={open}
            title="Deal 1"
            fields={FIELDS.filter((f) => SHOWN.includes(f.field))}
            users={USERS}
            files={{}}
            editing={{
                canEdit: () => true,
                onEdit: (r, f, to, from) => edits.push([r.key, f.field, from, to]),
                pending: new Set(),
                onUploaded: () => {},
            }}
            onClose={() => closed++}
        />,
    );
    const detail = document.querySelector<HTMLElement>('[data-slot="row-detail"]')!;
    click(button('Edit Owner', detail)!);
    const input = picker(detail);
    type(input, 'bob');
    await until(() => options(detail).includes('Bob'), 'the search');
    key(input, 'Enter');
    expect(chips(detail)).toEqual(['Bob']);
    type(input, 'a');
    await until(() => options(detail).length > 0, 'the list again');
    key(input, 'Escape');
    expect(closed).toBe(0);
    expect(document.querySelector('[data-slot="row-detail"]')).not.toBeNull();
    expect(chips(detail)).toEqual(['Bob']);
    key(input, 'Enter');
    expect(edits).toEqual([[open.key, 'owner', 'ada', 'bob']]);
});

it('offers no upload, removal or picker where rows are read-only', async () => {
    await openView({ write: false, rows: [row(1, { docs: '["f1"]' })], files: { f1: PNG } });
    expect(host.querySelector('[data-part="new-row-button"]')).toBeNull();
    for (const at of ['0:1', '0:2']) {
        openCell(at);
        expect(picker()).toBeNull();
    }
    openCell('0:3');
    expect(host.querySelector('[data-slot="file-viewer"]')).not.toBeNull();
    expect(host.querySelector('[data-part="file-add"], [data-part="file-remove"], input[type="file"]')).toBeNull();
    expect(calls.filter((c) => c.path === '/api/people')).toEqual([]);
});
