import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MediaItem, MediaListing } from '@socio/shared/media-types';

import { workspaceLayout, type WorkspaceLayout } from '../../src/data';
import type { AuthedFetch, AuthedRequestInit } from '../../src/net/authed-fetch';
import { AbortedError, NetworkError } from '../../src/net/errors';
import type { PickedFile } from '../../src/sync/attachments';
import {
    createMediaChanges,
    type MediaChanges,
    parentOf,
    visibleItems,
    visibleListing,
} from '../../src/sync/media-changes';
import { createMediaListings, mediaListing, type MediaListings, readMediaListing } from '../../src/sync/media-library';
import { heldDiskReads } from '../helpers/held-disk-reads';
import { createNodeFileSystem } from '../helpers/node-fs';

import { syncSetup } from './helpers';

// Media's changes (src/sync/media-changes.ts, socio-140) against a fake
// `/api/media` that keeps files and folders as the server does, on a real
// cache.db for the kept first pages and a real directory for the copies:
// uploads one at a time with the web's query, the copies and the pickers'
// files deleted, refusals and a dropped connection kept with Try again and
// Dismiss, Cancel, a new folder, and deletes that hide at once, come back
// when refused, and never come back with a late answer.

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

const temp = (prefix: string) => {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
};

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const item = (fields: Partial<MediaItem> & Pick<MediaItem, 'id' | 'name'>): MediaItem => ({
    path: `${fields.folder ?? ''}${fields.name}`,
    folder: '',
    size: 3,
    mediaType: 'text/plain',
    kind: 'text',
    createdAt: 1,
    updatedAt: 2,
    createdByDotId: null,
    dotName: null,
    attachments: [],
    ...fields,
});

interface Request {
    readonly method: string;
    readonly path: string;
    readonly init: AuthedRequestInit;
}

/**
 * What the next request to a path answers: a status (with a code), the
 * connection dropped, held until a promise settles, the work done and the
 * answer lost (`lost`), or `partial`: only those files deleted (the rest and
 * every folder marker kept), then `status`, as a folder delete that fails
 * part way (src/server/media/service.ts).
 */
type Answer =
    | { status: number; code?: string; params?: Record<string, unknown>; partial?: readonly string[] }
    | { lost: true }
    | 'offline'
    | Promise<void>;

/**
 * A fake `/api/media`: files by id, and folders as the server derives them,
 * the explicit ones (`markers`, a new folder's) and every folder a file's path
 * runs through. A search (`q`) looks under the folder, its subfolders too.
 */
function fakeMedia() {
    const items: MediaItem[] = [
        item({ id: 'f1', name: 'notes.txt' }),
        item({ id: 'f2', name: 'plan.pdf', kind: 'pdf', mediaType: 'application/pdf' }),
        item({ id: 'f3', name: 'q3.csv', folder: 'reports/' }),
    ];
    const markers = new Set(['reports/', 'reports/old/']);
    const requests: Request[] = [];
    /** One-shot answers, by `METHOD pathname`. */
    const next = new Map<string, Answer[]>();
    let ids = 10;
    const folders = () => {
        const all = new Set(markers);
        for (const one of items) {
            for (let at = one.folder; at !== ''; at = parentOf(at)) {
                all.add(at);
            }
        }
        return [...all].sort();
    };
    const listing = (folder: string, q: string): MediaListing =>
        ({
            folder,
            folders: folders().filter((path) => parentOf(path) === folder),
            tree: folders(),
            items:
                q === ''
                    ? items.filter((one) => one.folder === folder)
                    : items.filter((one) => one.folder.startsWith(folder) && one.name.includes(q)),
            usage: { totalBytes: items.reduce((sum, one) => sum + one.size, 0) },
            limits: { userMaxBytes: 1000, fileMaxBytes: 100 },
        }) as MediaListing;
    const work = (method: string, url: URL, init: AuthedRequestInit): Response => {
        if (url.pathname === '/api/media/uploads') {
            const body = init.upload!.body as Uint8Array;
            const made = item({
                id: `f${(ids += 1)}`,
                name: init.upload!.name,
                folder: url.searchParams.get('folder') ?? '',
                size: body.byteLength,
            });
            items.push(made);
            return json({ item: made }, 201);
        }
        if (url.pathname === '/api/media/folders' && method === 'POST') {
            const path = (init.json as { path: string }).path;
            if (folders().includes(path)) {
                return json({ error: 'exists', code: 'media.folder_exists', params: { path } }, 409);
            }
            markers.add(path);
            return json({ path }, 201);
        }
        if (url.pathname === '/api/media/folders' && method === 'DELETE') {
            const path = url.searchParams.get('path')!;
            const gone = items.filter((one) => one.folder.startsWith(path));
            for (const one of gone) {
                items.splice(items.indexOf(one), 1);
            }
            for (const folder of [...markers]) {
                if (folder.startsWith(path)) {
                    markers.delete(folder);
                }
            }
            return json({ deleted: gone.length });
        }
        const match = /^\/api\/media\/items\/(.+)$/.exec(url.pathname);
        if (match !== null && method === 'DELETE') {
            const at = items.findIndex((one) => one.id === decodeURIComponent(match[1]!));
            if (at < 0) {
                return json({ error: 'File not found.', code: 'media.file_not_found' }, 404);
            }
            items.splice(at, 1);
            return json({ ok: true });
        }
        return json({ error: 'nope' }, 404);
    };
    const fetch: AuthedFetch = async (input, init = {}) => {
        const url = new URL(input, 'https://acme.example.test');
        const method = init.upload ? 'POST' : (init.method ?? 'GET');
        requests.push({ method, path: `${url.pathname}${url.search}`, init });
        const queued = next.get(`${method} ${url.pathname}`)?.shift();
        // A held listing says what the server had as it was asked, whenever it is answered.
        const asked =
            method === 'GET' && url.pathname === '/api/media'
                ? listing(url.searchParams.get('folder') ?? '', url.searchParams.get('q') ?? '')
                : null;
        if (queued instanceof Promise) {
            await new Promise<void>((resolve, reject) => {
                void queued.then(resolve);
                init.signal?.addEventListener('abort', () => reject(new AbortedError(url.href)));
            });
        } else if (queued === 'offline') {
            throw new NetworkError(url.href);
        } else if (queued !== undefined && 'lost' in queued) {
            work(method, url, init);
            throw new NetworkError(url.href);
        } else if (queued !== undefined) {
            for (const id of queued.partial ?? []) {
                items.splice(
                    items.findIndex((one) => one.id === id),
                    1,
                );
            }
            return json({ error: 'no', code: queued.code, params: queued.params }, queued.status);
        }
        return asked !== null ? json(asked) : work(method, url, init);
    };
    const answer = (route: string, ...answers: Answer[]) => {
        next.set(route, [...(next.get(route) ?? []), ...answers]);
    };
    return {
        fetch,
        items,
        markers,
        folders,
        requests,
        answer,
        uploads: () => requests.filter((request) => request.path.startsWith('/api/media/uploads')),
    };
}

interface Setup {
    readonly changes: MediaChanges;
    readonly listings: MediaListings;
    readonly media: ReturnType<typeof fakeMedia>;
    readonly layout: WorkspaceLayout;
    readonly picker: string;
    readonly pick: (name: string, bytes?: number) => PickedFile;
    readonly copies: () => string[];
    readonly removed: string[];
    /** cache.db's item reads, which a test can hold. */
    readonly disk: ReturnType<typeof heldDiskReads>;
}

/** Holds a deferred: `release()` answers it. */
function hold() {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { promise, release };
}

async function setup(options: { processImage?: (file: PickedFile) => Promise<PickedFile> } = {}): Promise<Setup> {
    const sync = await syncSetup();
    cleanups.push(() => sync.close().catch(() => {}));
    const media = fakeMedia();
    const directory = temp('socio-media-');
    const picker = temp('socio-media-picker-');
    const layout: WorkspaceLayout = {
        ...workspaceLayout('/unused', 'ab'.repeat(32)),
        directory,
        attachments: join(directory, 'attachments'),
    };
    const disk = heldDiskReads(sync.db);
    const listings = createMediaListings({ db: disk.db, fetch: media.fetch, signal: sync.scope.signal });
    cleanups.push(() => listings.close());
    const fs = createNodeFileSystem();
    const removed: string[] = [];
    let ids = 0;
    const changes = createMediaChanges({
        fetch: media.fetch,
        listings,
        layout,
        files: {
            mkdir: fs.mkdir,
            remove: async (path) => {
                removed.push(path);
                await fs.remove(path);
            },
            copy: (from, to) => copyFile(from, to),
            body: async (path) => new Uint8Array(await readFile(path)),
        },
        setFileProtection: async () => {},
        newId: () => `m${(ids += 1)}`,
        processImage: options.processImage,
    });
    cleanups.push(() => changes.close());
    return {
        changes,
        listings,
        media,
        layout,
        picker,
        pick: (name, bytes = 3) => {
            const uri = join(picker, name);
            writeFileSync(uri, 'x'.repeat(bytes));
            return { uri, name, mime: 'text/plain', bytes, temporary: true };
        },
        copies: () => (existsSync(layout.attachments) ? readdirSync(layout.attachments) : []),
        removed,
        disk,
    };
}

/** Waits until no upload waits or goes. */
const idle = (changes: MediaChanges) =>
    vi.waitFor(() => expect(changes.uploads().uploads.filter((one) => one.state !== 'failed')).toEqual([]));

describe('uploads', () => {
    it('go one at a time to the folder as the web asks, then the copies and the pickers’ files go', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value).not.toBeNull());
        const reports = mediaListing(s.listings, 'reports/');
        const releaseReports = reports.use();
        await vi.waitFor(() => expect(reports.state.value?.items).toHaveLength(1));

        const gate = hold();
        s.media.answer('POST /api/media/uploads', gate.promise);
        const added = await s.changes.upload('reports/', [s.pick('a.txt'), s.pick('b.txt')], { fileMaxBytes: 100 });
        expect(added).toEqual({ queued: 2, tooBig: [], notCopied: [] });
        // The pickers' own files are gone at once; the copies wait in attachments/.
        expect(readdirSync(s.picker)).toEqual([]);
        expect(s.copies().sort()).toEqual(['media-m1', 'media-m2']);
        await vi.waitFor(() =>
            expect(s.changes.uploads().uploads.map((one) => [one.name, one.state])).toEqual([
                ['a.txt', 'uploading'],
                ['b.txt', 'queued'],
            ]),
        );
        expect(s.changes.uploads()).toMatchObject({ done: 0, total: 2 });
        // Only the first is out.
        await vi.waitFor(() => expect(s.media.uploads()).toHaveLength(1));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(s.media.uploads()).toHaveLength(1);
        gate.release();
        await idle(s.changes);

        expect(s.media.uploads().map((request) => request.path)).toEqual([
            '/api/media/uploads?purpose=file&folder=reports%2F',
            '/api/media/uploads?purpose=file&folder=reports%2F',
        ]);
        expect(s.media.uploads().map((request) => request.init.upload?.name)).toEqual(['a.txt', 'b.txt']);
        expect(s.changes.uploads().notice).toEqual({ kind: 'uploaded', count: 2 });
        await vi.waitFor(() => expect(s.copies()).toEqual([]));
        // The folder is read again: the new files show.
        await vi.waitFor(() =>
            expect(reports.state.value?.items.map((one) => one.name)).toEqual(['q3.csv', 'a.txt', 'b.txt']),
        );
        s.changes.clearNotice();
        expect(s.changes.uploads().notice).toBeNull();
        release();
        releaseReports();
    });

    it('refuses a file over the listing’s limit before copying it, as the web’s too-big does', async () => {
        const s = await setup();
        const added = await s.changes.upload('', [s.pick('big.txt', 200), s.pick('small.txt')], { fileMaxBytes: 100 });
        expect(added).toEqual({ queued: 1, tooBig: ['big.txt'], notCopied: [] });
        await idle(s.changes);
        expect(s.media.uploads().map((request) => request.init.upload?.name)).toEqual(['small.txt']);
        expect(readdirSync(s.picker)).toEqual([]);
    });

    it('runs a photo through the processor', async () => {
        const s = await setup({
            processImage: async () => {
                const uri = join(s.picker, 'photo.jpg');
                writeFileSync(uri, 'jpeg');
                return { uri, name: 'photo.jpg', mime: 'image/jpeg', bytes: 4, temporary: true };
            },
        });
        const added = await s.changes.upload('', [{ ...s.pick('photo.HEIC', 30), mime: 'image/heic' }], {
            fileMaxBytes: 100,
            photo: true,
        });
        expect(added.queued).toBe(1);
        await idle(s.changes);
        expect(s.media.uploads()[0]!.init.upload).toMatchObject({ name: 'photo.jpg', type: 'image/jpeg' });
        expect(readdirSync(s.picker)).toEqual([]);
    });

    it('refuses a photo over the limit as picked before processing or copying it', async () => {
        const processImage = vi.fn(async (file: PickedFile) => file);
        const s = await setup({ processImage });
        const added = await s.changes.upload('', [{ ...s.pick('big.jpg', 300), mime: 'image/jpeg' }], {
            fileMaxBytes: 100,
            photo: true,
        });
        expect(added).toEqual({ queued: 0, tooBig: ['big.jpg'], notCopied: [] });
        expect(processImage).not.toHaveBeenCalled();
        expect(s.copies()).toEqual([]);
        expect(readdirSync(s.picker)).toEqual([]);
    });

    it('refuses a converted photo that came out over the limit before copying it', async () => {
        const s = await setup({
            processImage: async () => {
                const uri = join(s.picker, 'photo.jpg');
                writeFileSync(uri, 'j'.repeat(200));
                return { uri, name: 'photo.jpg', mime: 'image/jpeg', bytes: 200, temporary: true };
            },
        });
        const added = await s.changes.upload('', [{ ...s.pick('photo.HEIC', 50), mime: 'image/heic' }], {
            fileMaxBytes: 100,
            photo: true,
        });
        expect(added).toEqual({ queued: 0, tooBig: ['photo.HEIC'], notCopied: [] });
        expect(s.copies()).toEqual([]);
        // The picked file and the conversion are both gone.
        expect(readdirSync(s.picker)).toEqual([]);
    });

    it('keeps a refused one with its code for Try again or Dismiss, and goes on with the rest', async () => {
        const s = await setup();
        s.media.answer('POST /api/media/uploads', {
            status: 413,
            code: 'dataspace.space_full_files',
        });
        await s.changes.upload('', [s.pick('a.txt'), s.pick('b.txt')], { fileMaxBytes: 100 });
        await idle(s.changes);
        expect(s.changes.uploads().uploads).toEqual([
            expect.objectContaining({
                name: 'a.txt',
                state: 'failed',
                failure: { kind: 'refused', status: 413, code: 'dataspace.space_full_files', params: {} },
            }),
        ]);
        expect(s.changes.uploads().notice).toEqual({ kind: 'uploaded', count: 1 });
        // Its copy waits for Try again.
        expect(s.copies()).toEqual(['media-m1']);

        const failed = s.changes.uploads().uploads[0]!;
        s.changes.retry(failed.id);
        await idle(s.changes);
        expect(s.changes.uploads().uploads).toEqual([]);
        expect(s.media.items.filter((one) => one.name === 'a.txt')).toHaveLength(1);
        await vi.waitFor(() => expect(s.copies()).toEqual([]));
    });

    it('Dismiss drops a failed one with its copy', async () => {
        const s = await setup();
        s.media.answer('POST /api/media/uploads', { status: 429, code: 'media.upload_rate', params: { max: 60 } });
        await s.changes.upload('', [s.pick('a.txt')], { fileMaxBytes: null });
        await idle(s.changes);
        const failed = s.changes.uploads().uploads[0]!;
        expect(failed.failure).toMatchObject({ kind: 'refused', status: 429, code: 'media.upload_rate' });
        s.changes.dismiss(failed.id);
        expect(s.changes.uploads().uploads).toEqual([]);
        await vi.waitFor(() => expect(s.copies()).toEqual([]));
        expect(s.media.items.some((one) => one.name === 'a.txt')).toBe(false);
    });

    it('says a dropped connection mid-upload may have gone through, reads the folder, and uploads again on Try again', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value).not.toBeNull());
        const reads = () => s.media.requests.filter((request) => request.path === '/api/media').length;
        const before = reads();
        s.media.answer('POST /api/media/uploads', 'offline');
        await s.changes.upload('', [s.pick('a.txt')], { fileMaxBytes: 100 });
        await idle(s.changes);
        expect(s.changes.uploads().uploads[0]).toMatchObject({ state: 'failed', failure: { kind: 'no-answer' } });
        expect(s.changes.uploads().notice).toBeNull();
        await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
        s.changes.retry(s.changes.uploads().uploads[0]!.id);
        await idle(s.changes);
        expect(s.changes.uploads()).toMatchObject({ uploads: [], notice: { kind: 'uploaded', count: 1 } });
        release();
    });

    it('a copy the phone lost fails for good, with no Try again', async () => {
        const s = await setup();
        const gate = hold();
        s.media.answer('POST /api/media/uploads', gate.promise);
        await s.changes.upload('', [s.pick('a.txt'), s.pick('b.txt')], { fileMaxBytes: 100 });
        rmSync(join(s.layout.attachments, 'media-m2'));
        gate.release();
        await idle(s.changes);
        const lost = s.changes.uploads().uploads[0]!;
        expect(lost).toMatchObject({ name: 'b.txt', failure: { kind: 'missing' } });
        s.changes.retry(lost.id);
        expect(s.changes.uploads().uploads[0]!.state).toBe('failed');
    });

    it('Cancel stops the one going and drops the ones waiting, with their copies', async () => {
        const s = await setup();
        const gate = hold();
        await s.changes.upload('', [s.pick('a.txt')], { fileMaxBytes: 100 });
        await idle(s.changes);
        s.changes.clearNotice();
        s.media.answer('POST /api/media/uploads', gate.promise);
        await s.changes.upload('', [s.pick('b.txt'), s.pick('c.txt')], { fileMaxBytes: 100 });
        await vi.waitFor(() => expect(s.media.uploads()).toHaveLength(2));
        const signal = s.media.uploads().at(-1)!.init.signal!;
        s.changes.cancel();
        expect(signal.aborted).toBe(true);
        expect(s.changes.uploads()).toMatchObject({ uploads: [], notice: { kind: 'canceled', count: 0 } });
        await vi.waitFor(() => expect(s.copies()).toEqual([]));
        gate.release();
        // Nothing waiting is sent after the cancel.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(s.media.uploads().map((request) => request.init.upload?.name)).toEqual(['a.txt', 'b.txt']);
        expect(s.changes.uploads().uploads).toEqual([]);
    });

    it('stops with the scope, its copies deleted', async () => {
        const s = await setup();
        const gate = hold();
        s.media.answer('POST /api/media/uploads', gate.promise);
        await s.changes.upload('', [s.pick('a.txt'), s.pick('b.txt')], { fileMaxBytes: 100 });
        await vi.waitFor(() => expect(s.media.uploads()).toHaveLength(1));
        await s.changes.close();
        expect(s.media.uploads()[0]!.init.signal!.aborted).toBe(true);
        await vi.waitFor(() => expect(s.copies()).toEqual([]));
        expect((await s.changes.upload('', [s.pick('c.txt')], { fileMaxBytes: 100 })).queued).toBe(0);
    });
});

describe('a new folder', () => {
    it('is the web’s POST, and the folder it was made in is read again', async () => {
        const s = await setup();
        const reports = mediaListing(s.listings, 'reports/');
        const release = reports.use();
        await vi.waitFor(() => expect(reports.state.value).not.toBeNull());
        const result = await s.changes.createFolder('reports/q4/');
        expect(result).toEqual({ outcome: 'done', value: { path: 'reports/q4/' } });
        expect(s.media.requests.find((request) => request.method === 'POST')).toMatchObject({
            path: '/api/media/folders',
            init: { json: { path: 'reports/q4/' } },
        });
        await vi.waitFor(() => expect(reports.state.value?.folders).toEqual(['reports/old/', 'reports/q4/']));
        release();
    });

    it('gives a refusal’s status, code and params, and no answer as no-answer', async () => {
        const s = await setup();
        expect(await s.changes.createFolder('reports/')).toEqual({
            outcome: 'refused',
            status: 409,
            code: 'media.folder_exists',
            params: { path: 'reports/' },
        });
        s.media.answer('POST /api/media/folders', 'offline');
        expect(await s.changes.createFolder('x/')).toEqual({ outcome: 'no-answer' });
    });
});

describe('deletes', () => {
    it('hide a file while its request is out, and keep it hidden once the server took it', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value).not.toBeNull());
        const gate = hold();
        s.media.answer('DELETE /api/media/items/f1', gate.promise);
        const target = s.media.items[0]!;
        const going = s.changes.deleteFile(target);
        expect(s.changes.hidden().ids.has('f1')).toBe(true);
        expect(visibleListing(root.state.value!, s.changes.hidden()).items.map((one) => one.id)).toEqual(['f2']);
        gate.release();
        expect(await going).toEqual({ outcome: 'done', value: null });
        expect(s.changes.hidden().ids.size).toBe(0);
        expect(root.state.value!.items.map((one) => one.id)).toEqual(['f2']);
        release();
    });

    it('a late listing that began before the delete never brings the file back', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value?.items).toHaveLength(2));
        // A refresh goes out and is answered only after the delete settled, with the file still in it.
        const late = hold();
        const after = hold();
        s.media.answer('GET /api/media', late.promise, after.promise);
        const refreshing = root.refresh();
        await vi.waitFor(() => expect(s.media.requests.at(-1)?.path).toBe('/api/media'));
        expect(await s.changes.deleteFile(s.media.items[0]!)).toMatchObject({ outcome: 'done' });
        expect(root.state.value!.items.map((one) => one.id)).toEqual(['f2']);
        late.release();
        // The late answer (with f1) is dropped, while the read the delete asked for waits.
        await vi.waitFor(() =>
            expect(s.media.requests.filter((request) => request.path === '/api/media')).toHaveLength(3),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(root.state.value!.items.map((one) => one.id)).toEqual(['f2']);
        after.release();
        expect(await refreshing).toEqual({ outcome: 'fresh' });
        expect(root.state.value!.items.map((one) => one.id)).toEqual(['f2']);
        const listings = s.media.requests.filter((request) => request.path === '/api/media');
        expect(listings.length).toBeGreaterThanOrEqual(3);

        release();
    });

    it('a search asked before a delete hides its file while it is open; one asked after says what the server has', async () => {
        const s = await setup();
        const before = s.changes.beginRead();
        await s.changes.deleteFile(s.media.items[0]!);
        const after = s.changes.beginRead();
        const stale = [item({ id: 'f1', name: 'notes.txt' }), item({ id: 'f2', name: 'plan.pdf' })];
        expect(visibleItems(stale, s.changes.hiddenSince(before.seq)).map((one) => one.id)).toEqual(['f2']);
        expect(visibleItems(stale, s.changes.hiddenSince(after.seq))).toHaveLength(2);
        // Kept until no read older than the delete is open, then let go.
        after.end();
        expect(s.changes.hiddenSince(before.seq).ids.has('f1')).toBe(true);
        before.end();
        before.end();
        expect(s.changes.hiddenSince(before.seq).ids.size).toBe(0);
    });

    it('a first listing still out when a search found the file and it was deleted never brings it back', async () => {
        const s = await setup();
        // The folder's first read is slow; the read the delete asks for after it fails.
        const slow = hold();
        s.media.answer('GET /api/media', slow.promise);
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(s.media.requests.filter((r) => r.path === '/api/media')).toHaveLength(1));
        expect(root.state.value).toBeNull();
        // A search answers first, and its file is deleted.
        const search = s.changes.beginRead();
        const found = await readMediaListing(s.media.fetch, { folder: '', q: 'notes' });
        expect(found.items.map((one) => one.id)).toEqual(['f1']);
        s.media.answer('GET /api/media', 'offline');
        expect(await s.changes.deleteFile(found.items[0]!)).toMatchObject({ outcome: 'done' });
        expect(visibleItems(found.items, s.changes.hiddenSince(search.seq))).toEqual([]);
        // The first read lands, with f1: dropped, and the read after it fails.
        slow.release();
        await vi.waitFor(() => expect(root.state.refreshing).toBe(false));
        await vi.waitFor(() => expect(root.state.settled).toBe(true));
        expect(root.state.value?.items.some((one) => one.id === 'f1') ?? false).toBe(false);
        // Online again, it says what the server has.
        await root.refresh();
        expect(root.state.value!.items.map((one) => one.id)).toEqual(['f2']);
        search.end();
        release();
    });

    it.each(['file', 'folder'] as const)(
        'a %s delete while the folder’s kept page is still loading from disk never brings it back',
        async (what) => {
            const s = await setup();
            // The root's page is on disk only, with f1 and reports/ in it.
            await s.listings.put('all/', await readMediaListing(s.media.fetch, { folder: '' }));
            await s.listings.flush();
            // Offline: the screen's read, and every read the delete asks for, get no answer.
            s.media.answer('GET /api/media', 'offline', 'offline', 'offline', 'offline');
            const release = s.disk.hold();
            const root = mediaListing(s.listings, '');
            const stop = root.use();
            await vi.waitFor(() => expect(s.disk.waiting()).toBeGreaterThan(0));
            expect(root.state.value).toBeNull();
            const going =
                what === 'file' ? s.changes.deleteFile(s.media.items[0]!) : s.changes.deleteFolder('reports/');
            // The server took it, and the delete reached the kept pages (its other kinds wait on disk behind the hold).
            await vi.waitFor(() => expect(s.media.requests.some((request) => request.method === 'DELETE')).toBe(true));
            await new Promise((resolve) => setTimeout(resolve, 20));
            release();
            expect(await going).toMatchObject({ outcome: 'done' });
            await root.loaded;
            await vi.waitFor(() => expect(root.state.refreshing).toBe(false));
            const shown = root.state.value;
            expect(shown?.items.some((one) => one.id === 'f1') && what === 'file').toBeFalsy();
            expect(shown?.folders.includes('reports/') && what === 'folder').toBeFalsy();
            // Nor on disk, for the next open offline.
            stop();
            await s.listings.flush();
            const kept = await s.listings.stored('all/');
            if (kept) {
                const copy = (await s.listings.preload('all/')).state.value;
                expect(copy?.items.some((one) => one.id === 'f1') && what === 'file').toBeFalsy();
                expect(copy?.folders.includes('reports/') && what === 'folder').toBeFalsy();
            }
        },
    );

    it('rewrites a kept first page the screens don’t hold, so offline it shows without the file', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value?.items).toHaveLength(2));
        release();
        await s.listings.flush();
        await s.changes.deleteFile(s.media.items[0]!);
        await s.listings.flush();
        const kept = await s.listings.preload('all/');
        expect(kept.state.value!.items.map((one) => one.id)).toEqual(['f2']);
    });

    it('show a refused file again, with the refusal; no answer shows it and reads the folder again', async () => {
        const s = await setup();
        s.media.answer('DELETE /api/media/items/f1', { status: 500 }, 'offline');
        const target = s.media.items[0]!;
        expect(await s.changes.deleteFile(target)).toEqual({ outcome: 'refused', status: 500, code: null, params: {} });
        expect(s.changes.hidden().ids.size).toBe(0);
        expect(await s.changes.deleteFile(target)).toEqual({ outcome: 'no-answer' });
        expect(s.changes.hidden().ids.size).toBe(0);
        expect(s.media.items.some((one) => one.id === 'f1')).toBe(true);
    });

    it('take a file already gone (deleted elsewhere) as deleted', async () => {
        const s = await setup();
        const target = s.media.items[0]!;
        s.media.items.shift();
        expect(await s.changes.deleteFile(target)).toEqual({ outcome: 'done', value: null });
    });

    it('a folder: hidden with everything under it, gone from its parent, its own pages dropped', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const release = root.use();
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual(['reports/']));
        const inside = mediaListing(s.listings, 'reports/');
        const releaseInside = inside.use();
        await vi.waitFor(() => expect(inside.state.value?.items).toHaveLength(1));

        const gate = hold();
        s.media.answer('DELETE /api/media/folders', gate.promise);
        const going = s.changes.deleteFolder('reports/');
        const hidden = s.changes.hidden();
        expect(hidden.folders).toEqual(['reports/']);
        expect(visibleListing(root.state.value!, hidden)).toMatchObject({ folders: [], tree: [] });
        expect(visibleItems(inside.state.value!.items, hidden)).toEqual([]);
        gate.release();
        // The fake answers after its hold with its own result.
        expect(await going).toEqual({ outcome: 'done', value: { deleted: 1 } });
        expect(s.media.requests.find((request) => request.method === 'DELETE')?.path).toBe(
            '/api/media/folders?path=reports%2F&recursive=1',
        );
        expect(root.state.value).toMatchObject({ folders: [], tree: [] });
        expect(inside.state.gone).toBe(true);
        release();
        releaseInside();
    });

    it('a folder made again, or uploaded into, never brings back the old files in an answer from before the delete', async () => {
        const s = await setup();
        const old = s.changes.beginRead();
        const stale = await readMediaListing(s.media.fetch, { folder: '', q: 'q3' });
        expect(stale.items.map((one) => one.id)).toEqual(['f3']);
        await s.changes.deleteFolder('reports/');
        expect(await s.changes.createFolder('reports/')).toMatchObject({ outcome: 'done' });
        await s.changes.upload('reports/', [s.pick('q3-new.csv')], { fileMaxBytes: 100 });
        await idle(s.changes);
        // The old answer still hides the deleted file.
        expect(visibleItems(stale.items, s.changes.hiddenSince(old.seq))).toEqual([]);
        // A read begun now shows the folder made again, with what was uploaded.
        const now = s.changes.beginRead();
        const fresh = await readMediaListing(s.media.fetch, { folder: '', q: 'q3' });
        expect(visibleItems(fresh.items, s.changes.hiddenSince(now.seq)).map((one) => one.name)).toEqual([
            'q3-new.csv',
        ]);
        now.end();
        old.end();
        expect(s.changes.hiddenSince(0).folders).toEqual([]);
    });

    it('a folder refused part way comes back, and its folder, the pages under it and its parents are read again', async () => {
        const s = await setup();
        // reports/old/ holds two files; the delete takes q3.csv and one of them, then fails.
        s.media.items.push(
            item({ id: 'o1', name: 'jan.csv', folder: 'reports/old/' }),
            item({ id: 'o2', name: 'feb.csv', folder: 'reports/old/' }),
        );
        const root = mediaListing(s.listings, '');
        const inside = mediaListing(s.listings, 'reports/');
        const old = mediaListing(s.listings, 'reports/old/');
        const releases = [root.use(), inside.use(), old.use()];
        await vi.waitFor(() => expect(inside.state.value?.items.map((one) => one.id)).toEqual(['f3']));
        await vi.waitFor(() => expect(old.state.value?.items.map((one) => one.id)).toEqual(['o1', 'o2']));
        const oldReads = () =>
            s.media.requests.filter((request) => request.path === '/api/media?folder=reports%2Fold%2F').length;
        const readsBefore = oldReads();
        s.media.answer('DELETE /api/media/folders', { status: 500, partial: ['f3', 'o1'] });
        expect(await s.changes.deleteFolder('reports/')).toMatchObject({ outcome: 'refused', status: 500 });
        expect(s.changes.hidden().folders).toEqual([]);
        expect(s.changes.hiddenSince(0).folders).toEqual([]);
        // The pages under it are read again, and say what the server kept.
        await vi.waitFor(() => expect(oldReads()).toBeGreaterThan(readsBefore));
        await vi.waitFor(() => expect(old.state.value?.items.map((one) => one.id)).toEqual(['o2']));
        await vi.waitFor(() => expect(inside.state.value?.items).toEqual([]));
        expect(inside.state.value?.folders).toEqual(['reports/old/']);
        expect(root.state.value?.folders).toEqual(['reports/']);
        releases.forEach((release) => release());
    });

    it('a folder delete whose answer was lost reads the open folder and its parents again', async () => {
        const s = await setup();
        const root = mediaListing(s.listings, '');
        const inside = mediaListing(s.listings, 'reports/');
        const releases = [root.use(), inside.use()];
        await vi.waitFor(() => expect(inside.state.value?.items).toHaveLength(1));
        s.media.answer('DELETE /api/media/folders', { lost: true });
        expect(await s.changes.deleteFolder('reports/')).toEqual({ outcome: 'no-answer' });
        await vi.waitFor(() => expect(inside.state.value?.items).toEqual([]));
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual([]));
        releases.forEach((release) => release());
    });

    it('a folder that was only a file’s path leaves its parents once that file is deleted', async () => {
        const s = await setup();
        s.media.items.push(item({ id: 'deep', name: 'c.txt', folder: 'a/b/' }));
        const root = mediaListing(s.listings, '');
        const a = mediaListing(s.listings, 'a/');
        const releases = [root.use(), a.use()];
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual(['a/', 'reports/']));
        await vi.waitFor(() => expect(a.state.value?.folders).toEqual(['a/b/']));
        expect(await s.changes.deleteFile(s.media.items.at(-1)!)).toMatchObject({ outcome: 'done' });
        await vi.waitFor(() => expect(a.state.value?.folders).toEqual([]));
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual(['reports/']));
        releases.forEach((release) => release());
    });

    it('a subfolder deleted from an implicit folder leaves the folders above it too', async () => {
        const s = await setup();
        s.media.markers.clear();
        // reports/ holds q3.csv; reports/old/ only x.txt.
        s.media.items.push(item({ id: 'x', name: 'x.txt', folder: 'reports/old/' }));
        s.media.items.splice(
            s.media.items.findIndex((one) => one.id === 'f3'),
            1,
        );
        const root = mediaListing(s.listings, '');
        const reports = mediaListing(s.listings, 'reports/');
        const releases = [root.use(), reports.use()];
        await vi.waitFor(() => expect(reports.state.value?.folders).toEqual(['reports/old/']));
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual(['reports/']));
        expect(await s.changes.deleteFolder('reports/old/')).toMatchObject({ outcome: 'done' });
        await vi.waitFor(() => expect(reports.state.value?.folders).toEqual([]));
        await vi.waitFor(() => expect(root.state.value?.folders).toEqual([]));
        releases.forEach((release) => release());
    });

    it('every change the server took moves the version, so an open search reads again', async () => {
        const s = await setup();
        const start = s.changes.version();
        await s.changes.upload('', [s.pick('a.txt')], { fileMaxBytes: 100 });
        await idle(s.changes);
        const uploaded = s.changes.version();
        expect(uploaded).toBeGreaterThan(start);
        await s.changes.deleteFile(s.media.items[0]!);
        const deleted = s.changes.version();
        expect(deleted).toBeGreaterThan(uploaded);
        await s.changes.createFolder('new/');
        expect(s.changes.version()).toBeGreaterThan(deleted);
        // A refusal that changed nothing doesn't.
        const before = s.changes.version();
        await s.changes.createFolder('new/');
        expect(s.changes.version()).toBe(before);
    });
});

describe('the folder rules', () => {
    it('names a folder’s parent as the web does', () => {
        expect(parentOf('a/b/')).toBe('a/');
        expect(parentOf('a/')).toBe('');
    });

    it('leaves a listing as it is when nothing is hidden', () => {
        const listing = { folder: '', folders: ['a/'], tree: ['a/'], items: [] } as unknown as MediaListing;
        expect(visibleListing(listing, { ids: new Set(), folders: [] })).toBe(listing);
    });
});
