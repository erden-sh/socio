// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as files from '../src/lib/files';
import { DatasetExport } from '../src/modules/dataspace/DatasetExport';

let host: HTMLElement;
let root: Root;
let asked: Array<{ url: string; signal: AbortSignal; answer: (response: Response) => void; fail: (e: Error) => void }>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    vi.stubGlobal(
        'fetch',
        (url: string, { signal }: { signal: AbortSignal }) =>
            new Promise<Response>((answer, fail) => asked.push({ url, signal, answer, fail })),
    );
    vi.spyOn(files, 'saveFile').mockReturnValue(undefined);
    vi.spyOn(toast, 'error').mockReturnValue('');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() =>
        root.render(
            <DatasetExport datasetId="d 1" table="orders">
                Export CSV
            </DatasetExport>,
        ),
    );
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
const button = () => host.querySelector('button')!;
const press = () => act(async () => button().click());

it('says that the file is prepared, asks once, and saves it under its name', async () => {
    await press();
    expect(button().textContent).toContain('Preparing the file…');
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Preparing the file…');
    await press();
    expect(asked.map((one) => one.url)).toEqual(['/api/data/datasets/d%201/export.csv?table=orders']);
    const headers = { 'Content-Disposition': 'attachment; filename="acme-orders.csv"' };
    await act(async () => asked[0]!.answer(new Response('a\r\n', { headers })));
    await vi.waitFor(() => expect(files.saveFile).toHaveBeenCalledWith(expect.anything(), 'acme-orders.csv'));
    await vi.waitFor(() => expect(button().textContent).toContain('Export CSV'));
    expect(toast.error).not.toHaveBeenCalled();
});

it('tells why it can’t, saves nothing, and can be tried again', async () => {
    await press();
    const busy = { error: 'Too many are waiting. Try again.', code: 'dataspace.export_busy' };
    await act(async () => asked[0]!.answer(Response.json(busy, { status: 503 })));
    await vi.waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Too many are waiting. Try again.'));
    expect(button().textContent).toContain('Export CSV');
    await press();
    await act(async () => asked[1]!.fail(new TypeError('Failed to fetch')));
    expect(toast.error).toHaveBeenLastCalledWith('Couldn’t export it.');
    expect(files.saveFile).not.toHaveBeenCalled();
});

it('ends the export when the same button comes to stand for another dataset', async () => {
    await press();
    const other = (
        <DatasetExport datasetId="d 2" table="orders">
            Export CSV
        </DatasetExport>
    );
    await act(async () => root.render(other));
    expect(asked[0]!.signal.aborted).toBe(true);
    await act(async () => asked[0]!.fail(new Error('aborted')));
    expect(button().textContent).toContain('Export CSV');
    await press();
    expect(asked[1]!.url).toBe('/api/data/datasets/d%202/export.csv?table=orders');
    expect(button().textContent).toContain('Preparing the file…');
    expect(toast.error).not.toHaveBeenCalled();
});

it('ends the export when its page is left', async () => {
    await press();
    await act(async () => root.render(null));
    expect(asked[0]!.signal.aborted).toBe(true);
    await act(async () => asked[0]!.fail(new Error('aborted')));
    expect(toast.error).not.toHaveBeenCalled();
});
