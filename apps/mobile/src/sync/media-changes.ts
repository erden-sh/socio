import type { MediaItem, MediaKind, MediaListing, UploadResult } from '@socio/shared/media-types';

import { joinPath } from '../data';
import type { WorkspaceLayout } from '../data/layout';
import { prepareAttachmentsFolder, type WorkspaceFilesDeps } from '../data/workspace-files';
import { type AuthedFetch, UPLOAD_PATH } from '../net/authed-fetch';
import { AbortedError } from '../net/errors';
import { readJson } from '../net/read-body';

import type { AttachmentFiles, ImageProcessor, PickedFile } from './attachments';
import { httpError } from './errors';
import { mediaItemPath, type MediaListings, mediaListingKey, MEDIA_PATH, parseMediaListingKey } from './media-library';

// Changes to the Media library (socio-140; the web's MediaPage): uploads into
// a folder, a new folder, and deleting a file or a folder, through the
// workspace's authedFetch, as the web's media-api.ts and uploadToFolder ask.
// No React Native: tests/sync runs it under Node.
//
// - **Online only,** like the web and the page editor's pasted pictures: the
//   screen offers them while the workspace answers and says "Needs a
//   connection" otherwise; nothing is queued for later. A write that gets no
//   answer says so, since it may have gone through.
// - **Uploads** go one at a time, in the order picked, as the web's do
//   (`purpose=file`, `folder`, the file's own name). Each picked file is
//   copied into the workspace's `attachments/` first (`media-<id>`), so the
//   pickers' cache can be cleared at once (another picker clears it too), and
//   the copy goes once its upload ends either way. No row names the copy:
//   attachments' open deletes one a kill left behind. expo/fetch reports no
//   upload progress, so the screen says which file of how many, not a percent.
//   Cancel stops the one going and drops the rest; a refusal or a dropped
//   connection keeps the file with Try again and Dismiss. A file over the
//   listing's `fileMaxBytes` is refused before it is processed or copied (the
//   web's `too-big`), and a converted photo is checked again before its copy.
//   Uploads stop with the scope (a workspace switch, sign-out).
// - **Deletes hide at once:** the file or folder leaves every listing the
//   screens show while its request is out, and comes back if it's refused.
// - **One rule for late answers,** every Media read's: a read is marked with
//   the change counter as it starts (`beginRead`), each delete the server took
//   is recorded at the counter it settled at, and an answer hides every delete
//   newer than its read (`hiddenSince`). A record stays while any read older
//   than it is still open (asked, or its answer still shown), and goes only
//   then: never because a folder of that name was made again or a file was
//   uploaded there, since an old answer still holds the deleted files. The kept
//   first pages (`MediaListings`) keep the same rule through the store: a
//   delete rewrites a held copy (`put`) or, with none yet, supersedes the key
//   (`supersede`), so a read begun before it is dropped either way; then the
//   folder and every folder above it are read again, since the server derives
//   folders from file paths and an emptied one leaves its parent. A folder
//   delete drops the folder's own pages; one with no answer, or refused (the
//   server may have deleted part of it), reads the folder, the pages held under
//   it and its parents again. `version()` moves with every change the server
//   took (or may have), so an open search reads again.
// - Every answer is a code (the API's `code` and `params`, the status), never
//   the server's text: src/shell/media-actions.ts words them.

/** A refusal as the API gave it: its status, its `code` and `params` when it sent them. */
export interface MediaRefusal {
    readonly status: number;
    readonly code: string | null;
    readonly params: Readonly<Record<string, unknown>>;
}

/** What a change came to. */
export type MediaChangeResult<T> =
    | { readonly outcome: 'done'; readonly value: T }
    | ({ readonly outcome: 'refused' } & MediaRefusal)
    /** No answer: it may have gone through. */
    | { readonly outcome: 'no-answer' };

/** Why an upload stopped. */
export type MediaUploadFailure =
    | ({ readonly kind: 'refused' } & MediaRefusal)
    /** The connection dropped before an answer: it may have uploaded. */
    | { readonly kind: 'no-answer' }
    /** The phone's copy can't be read any more. */
    | { readonly kind: 'missing' };

export interface MediaUpload {
    /** The local id. */
    readonly id: string;
    /** The file's own name, which the server keeps. */
    readonly name: string;
    /** Where it goes: '' for the root, else ending in `/`. */
    readonly folder: string;
    readonly bytes: number;
    readonly state: 'queued' | 'uploading' | 'failed';
    readonly failure: MediaUploadFailure | null;
}

/** What the last run of uploads came to, once it ended: how many went up, or that it was canceled. */
export type MediaUploadsNotice =
    | { readonly kind: 'uploaded'; readonly count: number }
    | { readonly kind: 'canceled'; readonly count: number };

export interface MediaUploadsState {
    /** Waiting, going and failed uploads, in the order picked. */
    readonly uploads: readonly MediaUpload[];
    /** In the current run: how many are up so far, and how many it has in all (failed ones left out). */
    readonly done: number;
    readonly total: number;
    readonly notice: MediaUploadsNotice | null;
}

/** What the screens hide: files and folders being deleted, and those deleted since a read began. */
export interface MediaHidden {
    readonly ids: ReadonlySet<string>;
    /** Folders (ending in `/`): each, and everything under it. */
    readonly folders: readonly string[];
}

/** What `upload` did with the files it was handed. */
export interface MediaUploadAdd {
    /** How many were queued. */
    readonly queued: number;
    /** The names over the listing's `fileMaxBytes` (as picked, or once converted), refused before any copy. */
    readonly tooBig: readonly string[];
    /** The names the phone couldn't copy. */
    readonly notCopied: readonly string[];
}

/** A read's mark (`beginRead`). */
export interface MediaReadMark {
    readonly seq: number;
    /** The answer is no longer asked for or shown: the deletes only it needed can go. Safe to call twice. */
    end(): void;
}

export interface MediaChangesOptions {
    /** The scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** The scope's kept first pages, written after a change. */
    readonly listings: MediaListings;
    readonly layout: WorkspaceLayout;
    readonly files: Pick<AttachmentFiles, 'copy' | 'body' | 'remove' | 'mkdir'>;
    readonly setFileProtection: WorkspaceFilesDeps['setFileProtection'];
    readonly newId: () => string;
    /** A photo's processor (HEIC to JPEG); files picked as documents go as they are. */
    readonly processImage?: ImageProcessor;
    readonly onError?: (error: unknown) => void;
}

export interface MediaChanges {
    /** The uploads' state, the same object between changes (useSyncExternalStore). */
    uploads(): MediaUploadsState;
    /** What the screens hide now, the same object between changes. */
    hidden(): MediaHidden;
    /** A counter that moves with each settled delete. */
    seq(): number;
    /** Marks a read as it starts: its `seq`, and `end()` once its answer is no longer asked for or shown. */
    beginRead(): MediaReadMark;
    /** What to hide from an answer to a read that began at `seq`: deletes still out, and those settled since. */
    hiddenSince(seq: number): MediaHidden;
    /** Moves with every change the server took or may have taken (an upload, a delete, a new folder): searches read again. */
    version(): number;
    /** Any change to either. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
    /**
     * Copies `files` and queues them for `folder` (`photo`: through the image processor first).
     * Files over `fileMaxBytes` are refused here. The picker's own temporary files are deleted.
     */
    upload(
        folder: string,
        files: readonly PickedFile[],
        options: { readonly fileMaxBytes: number | null; readonly photo?: boolean },
    ): Promise<MediaUploadAdd>;
    /** Stops the upload going and drops the ones waiting. */
    cancel(): void;
    /** Uploads a failed one again. */
    retry(id: string): void;
    /** Drops a failed one, with its copy. */
    dismiss(id: string): void;
    /** The last run's notice has been shown. */
    clearNotice(): void;
    createFolder(path: string): Promise<MediaChangeResult<{ readonly path: string }>>;
    deleteFile(item: Pick<MediaItem, 'id' | 'folder'>): Promise<MediaChangeResult<null>>;
    /** Deletes a folder with everything in it (the web's `recursive=1`). */
    deleteFolder(path: string): Promise<MediaChangeResult<{ readonly deleted: number }>>;
    close(): Promise<void>;
}

const KINDS: readonly (MediaKind | '')[] = ['', 'image', 'text', 'pdf', 'file'];

export const MEDIA_FOLDERS_PATH = `${MEDIA_PATH}/folders`;

/** `a/b/` → `a/`; '' at the root. */
export function parentOf(folder: string): string {
    const trimmed = folder.slice(0, -1);
    const slash = trimmed.lastIndexOf('/');
    return slash < 0 ? '' : trimmed.slice(0, slash + 1);
}

/** Whether `path` (a folder or a file's folder) is `folder` or under it. */
const under = (path: string, folder: string) => path.startsWith(folder);

/** A listing without what `hidden` hides: its files, its subfolders and the tree. */
export function visibleListing(listing: MediaListing, hidden: MediaHidden): MediaListing {
    if (hidden.ids.size === 0 && hidden.folders.length === 0) {
        return listing;
    }
    const gone = (folder: string) => hidden.folders.some((path) => under(folder, path));
    return {
        ...listing,
        folders: listing.folders.filter((folder) => !gone(folder)),
        tree: listing.tree.filter((folder) => !gone(folder)),
        items: listing.items.filter((item) => !hidden.ids.has(item.id) && !gone(item.folder)),
    };
}

/** Items without what `hidden` hides (a search's, a later page's). */
export function visibleItems(items: readonly MediaItem[], hidden: MediaHidden): readonly MediaItem[] {
    if (hidden.ids.size === 0 && hidden.folders.length === 0) {
        return items;
    }
    return items.filter(
        (item) => !hidden.ids.has(item.id) && !hidden.folders.some((folder) => under(item.folder, folder)),
    );
}

async function refusalOf(response: Response): Promise<MediaRefusal> {
    const error = await httpError(response).catch(() => null);
    const payload = error?.payload as { params?: unknown } | undefined;
    const params =
        payload !== null && typeof payload === 'object' && payload.params !== null && typeof payload.params === 'object'
            ? (payload.params as Record<string, unknown>)
            : {};
    return { status: response.status, code: error?.code ?? null, params };
}

const NONE: MediaHidden = { ids: new Set(), folders: [] };
const EMPTY_UPLOADS: MediaUploadsState = { uploads: [], done: 0, total: 0, notice: null };

interface Entry extends MediaUpload {
    /** The copy in `attachments/`, absolute. */
    readonly path: string;
    readonly mime: string;
}

export function createMediaChanges(options: MediaChangesOptions): MediaChanges {
    const { fetch, listings, layout, files, setFileProtection, newId, processImage } = options;
    const onError = options.onError ?? (() => {});
    const listeners = new Set<() => void>();
    const controller = new AbortController();
    let closed = false;

    // ---- what the screens hide ------------------------------------------------
    const pendingIds = new Set<string>();
    const pendingFolders = new Set<string>();
    /** Settled deletes, by the `seq` they settled at, kept while a read older than them is open. */
    const deletedIds = new Map<string, number>();
    const deletedFolders = new Map<string, number>();
    /** Open reads' `seq`s, by mark. */
    const reads = new Map<object, number>();
    let counter = 0;
    let changed = 0;
    let hiddenNow: MediaHidden = NONE;

    /** Drops every record no open read is older than. */
    const prune = () => {
        let oldest = Number.POSITIVE_INFINITY;
        for (const seq of reads.values()) {
            oldest = Math.min(oldest, seq);
        }
        for (const records of [deletedIds, deletedFolders]) {
            for (const [key, at] of records) {
                if (!(oldest < at)) {
                    records.delete(key);
                }
            }
        }
    };

    const hiddenAfter = (seq: number): MediaHidden => {
        const ids = new Set(pendingIds);
        for (const [id, at] of deletedIds) {
            if (at > seq) {
                ids.add(id);
            }
        }
        const folders = [...pendingFolders];
        for (const [path, at] of deletedFolders) {
            if (at > seq) {
                folders.push(path);
            }
        }
        return ids.size === 0 && folders.length === 0 ? NONE : { ids, folders };
    };

    // ---- uploads ------------------------------------------------------------------
    let entries: Entry[] = [];
    let done = 0;
    let total = 0;
    let notice: MediaUploadsNotice | null = null;
    let uploadsNow: MediaUploadsState = EMPTY_UPLOADS;
    let going: { readonly id: string; readonly controller: AbortController } | null = null;

    const emit = () => {
        hiddenNow = hiddenAfter(Number.POSITIVE_INFINITY);
        uploadsNow =
            entries.length === 0 && done === 0 && total === 0 && notice === null
                ? EMPTY_UPLOADS
                : {
                      uploads: entries.map(({ id, name, folder, bytes, state, failure }) => ({
                          id,
                          name,
                          folder,
                          bytes,
                          state,
                          failure,
                      })),
                      done,
                      total,
                      notice,
                  };
        for (const listener of listeners) {
            listener();
        }
    };

    /**
     * Writes `folder`'s kept first pages through `change` where a copy is held,
     * and supersedes the rest, so a read of any of them that began before is dropped.
     */
    async function rewrite(folder: string, change: (listing: MediaListing) => MediaListing) {
        for (const kind of KINDS) {
            const key = mediaListingKey(folder, kind);
            try {
                let item = listings.peek(key);
                if (item === undefined && (await listings.stored(key))) {
                    item = await listings.preload(key);
                }
                const value = item?.state.value;
                if (value !== null && value !== undefined) {
                    await listings.put(key, change(value));
                } else {
                    listings.supersede(key);
                }
            } catch (error) {
                onError(error);
            }
        }
    }

    /** `a/b/` → `a/b/`, `a/`, ''. */
    const chain = (folder: string): string[] => {
        const folders = [folder];
        for (let at = folder; at !== '';) {
            at = parentOf(at);
            folders.push(at);
        }
        return folders;
    };

    /** Reads `folder`'s kept first pages again (what a change moved: its usage, its files), dropping reads begun before. */
    function reread(folder: string) {
        for (const kind of KINDS) {
            const key = mediaListingKey(folder, kind);
            listings.supersede(key);
            listings.refreshKnown(key).catch(onError);
        }
    }

    /** Reads `folder` and every folder above it again: an emptied folder leaves its parents. */
    const rereadChain = (folder: string) => chain(folder).forEach(reread);

    /** Reads the pages held in memory under `path` (its subfolders') again. */
    function rereadUnder(path: string) {
        for (const key of listings.held()) {
            const parts = parseMediaListingKey(key);
            if (parts !== null && parts.folder.startsWith(path) && parts.folder !== path) {
                listings.supersede(key);
                listings.refreshKnown(key).catch(onError);
            }
        }
    }

    /** A change the server took, or may have: searches read again. */
    const moved = () => {
        changed += 1;
    };

    const removeCopy = (entry: Entry) => {
        files.remove(entry.path).catch(onError);
    };

    async function send(entry: Entry, signal: AbortSignal): Promise<'done' | MediaUploadFailure | 'stopped'> {
        const body = await files.body(entry.path).catch(() => null);
        if (body === null) {
            return { kind: 'missing' };
        }
        const query = new URLSearchParams({ purpose: 'file' });
        if (entry.folder !== '') {
            query.set('folder', entry.folder);
        }
        let response: Response;
        try {
            response = await fetch(`${UPLOAD_PATH}?${query}`, {
                upload: { body, name: entry.name, type: entry.mime },
                signal,
            });
        } catch (error) {
            if (signal.aborted || error instanceof AbortedError) {
                return 'stopped';
            }
            onError(error);
            return { kind: 'no-answer' };
        }
        if (response.status === 201) {
            const answer = (await readJson(response, signal).catch(() => null)) as Partial<UploadResult> | null;
            if (typeof answer?.item?.id !== 'string') {
                onError(new Error('The upload answered without its file.'));
            }
            return 'done';
        }
        return { kind: 'refused', ...(await refusalOf(response)) };
    }

    /** Uploads the next waiting one, if none is going. */
    function pump() {
        if (going !== null || closed) {
            return;
        }
        const next = entries.find((entry) => entry.state === 'queued');
        if (next === undefined) {
            if (total > 0) {
                notice = done > 0 ? { kind: 'uploaded', count: done } : notice;
                done = 0;
                total = 0;
                emit();
            }
            return;
        }
        const run = new AbortController();
        const stop = () => run.abort();
        controller.signal.addEventListener('abort', stop);
        going = { id: next.id, controller: run };
        entries = entries.map((entry) => (entry.id === next.id ? { ...entry, state: 'uploading' } : entry));
        emit();
        void send(next, run.signal)
            .then((outcome) => {
                if (outcome === 'stopped' || !entries.some((entry) => entry.id === next.id)) {
                    return;
                }
                if (outcome === 'done') {
                    entries = entries.filter((entry) => entry.id !== next.id);
                    done += 1;
                    removeCopy(next);
                    moved();
                    reread(next.folder);
                    return;
                }
                total -= 1;
                entries = entries.map((entry) =>
                    entry.id === next.id ? { ...entry, state: 'failed', failure: outcome } : entry,
                );
                if (outcome.kind === 'no-answer') {
                    // It may have gone up: the folder shows what the server has.
                    moved();
                    reread(next.folder);
                }
            })
            .catch(onError)
            .finally(() => {
                controller.signal.removeEventListener('abort', stop);
                if (going?.id === next.id) {
                    going = null;
                }
                emit();
                pump();
            });
    }

    async function copy(file: PickedFile, photo: boolean, maxBytes: number | null): Promise<Entry | 'too-big' | null> {
        const temporaries = new Set<string>(file.temporary === true ? [file.uri] : []);
        let keep = false;
        try {
            let source = file;
            if (photo && processImage !== undefined) {
                source = await processImage(file);
                if (source.uri !== file.uri) {
                    temporaries.add(source.uri);
                }
            }
            // A conversion can come out larger: checked before the copy.
            if (maxBytes !== null && source.bytes > maxBytes) {
                return 'too-big';
            }
            await prepareAttachmentsFolder({ fs: files, setFileProtection }, layout);
            const id = newId();
            const path = joinPath(layout.attachments, `media-${id}`);
            await files.copy(source.uri, path);
            return {
                id,
                name: source.name,
                folder: '',
                bytes: source.bytes,
                mime: source.mime,
                state: 'queued',
                failure: null,
                path,
            };
        } catch (error) {
            onError(error);
            keep = true;
            return null;
        } finally {
            for (const uri of temporaries) {
                if (!(keep && uri === file.uri)) {
                    await files.remove(uri).catch(onError);
                }
            }
        }
    }

    async function write<T>(
        path: string,
        init: Parameters<AuthedFetch>[1],
        read: (response: Response) => Promise<T>,
    ): Promise<MediaChangeResult<T>> {
        let response: Response;
        try {
            response = await fetch(path, { ...init, signal: controller.signal });
        } catch (error) {
            if (!(error instanceof AbortedError)) {
                onError(error);
            }
            return { outcome: 'no-answer' };
        }
        if (!response.ok) {
            return { outcome: 'refused', ...(await refusalOf(response)) };
        }
        try {
            return { outcome: 'done', value: await read(response) };
        } catch (error) {
            onError(error);
            return { outcome: 'done', value: await read(new Response('{}')) };
        }
    }

    return {
        uploads: () => uploadsNow,
        hidden: () => hiddenNow,
        seq: () => counter,
        beginRead() {
            const mark = {
                seq: counter,
                end: () => {
                    if (reads.delete(mark)) {
                        prune();
                    }
                },
            };
            reads.set(mark, counter);
            return mark;
        },
        hiddenSince: hiddenAfter,
        version: () => changed,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        async upload(folder, picked, { fileMaxBytes, photo = false }) {
            const tooBig: string[] = [];
            const notCopied: string[] = [];
            const queued: Entry[] = [];
            for (const file of picked) {
                // The web's check (`too-big`) on the file as picked, before it is processed or copied.
                if (fileMaxBytes !== null && file.bytes > fileMaxBytes) {
                    tooBig.push(file.name);
                    if (file.temporary === true) {
                        await files.remove(file.uri).catch(onError);
                    }
                    continue;
                }
                const entry = closed ? null : await copy(file, photo, fileMaxBytes);
                if (entry === null) {
                    notCopied.push(file.name);
                } else if (entry === 'too-big') {
                    tooBig.push(file.name);
                } else {
                    queued.push({ ...entry, folder });
                }
            }
            if (closed) {
                queued.forEach(removeCopy);
                return { queued: 0, tooBig, notCopied };
            }
            if (queued.length > 0) {
                if (total === 0) {
                    notice = null;
                }
                entries = [...entries, ...queued];
                total += queued.length;
                emit();
                pump();
            }
            return { queued: queued.length, tooBig, notCopied };
        },
        cancel() {
            const dropped = entries.filter((entry) => entry.state !== 'failed');
            if (dropped.length === 0) {
                return;
            }
            const count = done;
            entries = entries.filter((entry) => entry.state === 'failed');
            dropped.forEach(removeCopy);
            going?.controller.abort();
            going = null;
            if (count > 0 || dropped.length > 0) {
                // What went up before the cancel stays in the folder.
                reread(dropped[0]!.folder);
            }
            done = 0;
            total = 0;
            notice = { kind: 'canceled', count };
            emit();
        },
        retry(id) {
            const entry = entries.find((one) => one.id === id);
            if (entry?.state !== 'failed' || entry.failure?.kind === 'missing' || closed) {
                return;
            }
            if (total === 0) {
                notice = null;
            }
            entries = entries.map((one) => (one.id === id ? { ...one, state: 'queued', failure: null } : one));
            total += 1;
            emit();
            pump();
        },
        dismiss(id) {
            const entry = entries.find((one) => one.id === id);
            if (entry?.state !== 'failed') {
                return;
            }
            entries = entries.filter((one) => one.id !== id);
            removeCopy(entry);
            emit();
        },
        clearNotice() {
            if (notice !== null) {
                notice = null;
                emit();
            }
        },
        async createFolder(path) {
            const result = await write(MEDIA_FOLDERS_PATH, { method: 'POST', json: { path } }, async (response) => {
                const body = (await readJson(response).catch(() => null)) as { path?: unknown } | null;
                return { path: typeof body?.path === 'string' ? body.path : path };
            });
            if (result.outcome === 'done' || result.outcome === 'no-answer') {
                // A delete's records stay: an answer older than it still holds the deleted files.
                moved();
                emit();
                reread(parentOf(result.outcome === 'done' ? result.value.path : path));
            }
            return result;
        },
        async deleteFile(item) {
            pendingIds.add(item.id);
            emit();
            const result = await write(mediaItemPath(item.id), { method: 'DELETE' }, async () => null);
            // Gone already (another device, the web) is what was asked.
            const gone =
                result.outcome === 'done' || (result.outcome === 'refused' && result.code === 'media.file_not_found');
            if (gone) {
                counter += 1;
                deletedIds.set(item.id, counter);
                await rewrite(item.folder, (listing) => ({
                    ...listing,
                    items: listing.items.filter((one) => one.id !== item.id),
                }));
                prune();
            }
            pendingIds.delete(item.id);
            if (gone || result.outcome === 'no-answer') {
                moved();
                // Its folder may have been only its path: the folders above read again too.
                rereadChain(item.folder);
            }
            emit();
            return gone ? { outcome: 'done', value: null } : result;
        },
        async deleteFolder(path) {
            pendingFolders.add(path);
            emit();
            const result = await write(
                `${MEDIA_FOLDERS_PATH}?${new URLSearchParams({ path, recursive: '1' })}`,
                { method: 'DELETE' },
                async (response) => {
                    const body = (await readJson(response).catch(() => null)) as { deleted?: unknown } | null;
                    return { deleted: typeof body?.deleted === 'number' ? body.deleted : 0 };
                },
            );
            const gone =
                result.outcome === 'done' || (result.outcome === 'refused' && result.code === 'media.folder_not_found');
            const parent = parentOf(path);
            if (gone) {
                counter += 1;
                deletedFolders.set(path, counter);
                await rewrite(parent, (listing) => ({
                    ...listing,
                    folders: listing.folders.filter((folder) => !under(folder, path)),
                    tree: listing.tree.filter((folder) => !under(folder, path)),
                }));
                for (const kind of KINDS) {
                    await listings.dropPrefix(mediaListingKey(path, kind)).catch(onError);
                }
                prune();
            } else {
                // No answer, or refused: the server may have deleted all or part of it.
                rereadChain(path);
                rereadUnder(path);
            }
            pendingFolders.delete(path);
            moved();
            rereadChain(parent);
            emit();
            return gone
                ? { outcome: 'done', value: result.outcome === 'done' ? result.value : { deleted: 0 } }
                : result;
        },
        async close() {
            if (closed) {
                return;
            }
            closed = true;
            controller.abort();
            entries.forEach(removeCopy);
            entries = [];
            listeners.clear();
        },
    };
}
