// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DatasetExportState } from '@socio/shared/data-types';

import { DatasetExport } from '../src/modules/dataspace/DatasetExport';
import { setOwner } from '../src/shell/owner';

const page = (
    <DatasetExport datasetId="d 1" table="orders">
        Export CSV
    </DatasetExport>
);
let host: HTMLElement;
let root: Root;
let calls: string[];
/** What the server says of the export, one answer after another; the last stays. */
let answers: Array<DatasetExportState['state'] | Response | 'offline'>;
let downloads: string[];

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    [calls, downloads, answers] = [[], [], ['ready']];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        // As the server does (edge.ts): a write without it is refused.
        if (init.method && init.method !== 'GET') {
            expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
        }
        if (init.method === 'DELETE') {
            expect(init.keepalive).toBe(true);
            calls.push(`DELETE ${url}`);
            return Response.json({ ok: true });
        }
        calls.push(`${init.method ?? 'GET'} ${url}${typeof init.body === 'string' ? ` ${init.body}` : ''}`);
        const said = answers.length > 1 ? answers.shift()! : answers[0]!;
        if (said === 'offline') {
            throw new TypeError('Failed to fetch');
        }
        return said instanceof Response ? said : Response.json({ id: 'e1', state: said });
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.getAttribute('href')!);
    });
    vi.spyOn(toast, 'error').mockReturnValue('');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root.render(page));
});
afterEach(() => {
    act(() => setOwner(undefined));
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
const button = () => host.querySelector('button')!;
const press = () => act(async () => button().click());
const later = () => act(() => vi.advanceTimersByTimeAsync(1_000));

it('says that it waits, then that the file is prepared, then downloads it once', async () => {
    answers = ['waiting', 'waiting', 'making', 'ready'];
    await press();
    expect(button().textContent).toContain('Waiting for other exports…');
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Waiting for other exports…');
    expect(button().getAttribute('aria-disabled')).toBe('true');
    // Pressed again, it doesn't ask for another.
    await press();
    await later();
    await later();
    expect(button().textContent).toContain('Preparing the file…');
    expect(downloads).toEqual([]);
    await later();
    expect(downloads).toEqual(['/api/data/exports/e1/file']);
    expect(button().textContent).toContain('Export CSV');
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
        'POST /api/data/datasets/d%201/exports {"format":"csv","table":"orders"}',
    ]);
    expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
});

it('says why it can’t, and can be tried again', async () => {
    answers = [
        Response.json({ error: 'Too many are waiting.', code: 'dataspace.export_busy' }, { status: 503 }),
        'making',
        Response.json({ error: 'No room.', code: 'dataspace.export_no_space' }, { status: 503 }),
    ];
    await press();
    expect(toast.error).toHaveBeenLastCalledWith('Too many are waiting.');
    expect(button().textContent).toContain('Export CSV');
    await press();
    await later();
    expect(toast.error).toHaveBeenLastCalledWith('No room.');
    expect(downloads).toEqual([]);
});

it('goes on after a connection that drops for a moment, and gives up when it stays away', async () => {
    answers = ['making', 'offline', 'offline', 'ready'];
    await press();
    await later();
    await later();
    expect(button().textContent).toContain('Preparing the file…');
    await later();
    expect(downloads).toHaveLength(1);
    answers = ['making', 'offline'];
    await press();
    for (let n = 0; n < 5; n++) {
        await later();
    }
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(button().textContent).toContain('Export CSV');
});

it('goes on while its person looks at something else in Socio, says so when they are back, and is saved', async () => {
    answers = ['making'];
    await press();
    await act(async () => root.render(null));
    await later();
    await act(async () => root.render(page));
    expect(button().textContent).toContain('Preparing the file…');
    // Another dataset's button has nothing to do with it.
    await act(async () =>
        root.render(
            <DatasetExport datasetId="d 2" table="orders">
                Export CSV
            </DatasetExport>,
        ),
    );
    expect(button().textContent).toContain('Export CSV');
    await act(async () => root.render(null));
    answers = ['ready'];
    await later();
    expect(downloads).toEqual(['/api/data/exports/e1/file']);
    expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);

    // A failure is told wherever they are.
    await act(async () => root.render(page));
    answers = ['making', Response.json({ error: 'It failed.', code: 'dataspace.export_failed' }, { status: 503 })];
    await press();
    await act(async () => root.render(null));
    await later();
    expect(toast.error).toHaveBeenLastCalledWith('It failed.');
});

it('ends with the tab, and when somebody else signs in', async () => {
    answers = ['making'];
    await press();
    window.dispatchEvent(new Event('pagehide'));
    expect(calls.at(-1)).toBe('DELETE /api/data/exports/e1');
    calls = [];
    await act(async () => setOwner('bob'));
    expect(calls).toEqual(['DELETE /api/data/exports/e1']);
    expect(button().textContent).toContain('Export CSV');
    await later();
    expect(calls).toHaveLength(1);
    expect(downloads).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
});
