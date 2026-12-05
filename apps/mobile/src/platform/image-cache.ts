import { File } from 'expo-file-system';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { setFileProtection } from '../../modules/socio-device';
import { workspaceLayout } from '../data';
import { useWorkspaceScope } from '../live';
import { createImageCache, datasetImageId, type ImageCache, type ImageKind, pictureStep } from '../sync/image-cache';
import type { WorkspaceScope } from '../sync/scope';

import { storeFiles, storeRoot } from './active-scope';
import { createSizeOf } from './cache-size';
import { fileUri } from './file-system';

// The app's image cache (src/sync/image-cache.ts) for the open workspace: one
// per scope, made when a screen first asks, gone with the scope. Its files are
// the store's file system plus expo-file-system's File for a size and a write.
// `useAttachmentPicture` is what a thumbnail or the viewer asks: the cached
// file as `file://` (shown with expo-image's `cachePolicy: 'memory'`), loading
// it once through the scope's authedFetch when it isn't there yet.

const caches = new WeakMap<WorkspaceScope, ImageCache>();
const sizeOf = createSizeOf();

function cacheOf(scope: WorkspaceScope): ImageCache {
    let cache = caches.get(scope);
    if (cache === undefined) {
        cache = createImageCache({
            fetch: scope.fetch,
            files: {
                list: (path) => storeFiles().list(path),
                remove: async (path) => {
                    const file = new File(fileUri(path));
                    if (file.exists) {
                        file.delete();
                    }
                },
                mkdir: (path) => storeFiles().mkdir(path),
                size: sizeOf,
                write: async (path, bytes) => {
                    const file = new File(fileUri(path));
                    file.create({ overwrite: true });
                    await file.write(bytes);
                },
                move: async (from, to) => {
                    await new File(fileUri(from)).move(new File(fileUri(to)), { overwrite: true });
                },
            },
            layout: workspaceLayout(storeRoot(), scope.workspace.id),
            setFileProtection,
            signal: scope.signal,
            onError: (error) => console.warn('[images]', error),
        });
        caches.set(scope, cache);
    }
    return cache;
}

/** A media embed's picture as a file (the page editor's pictures): from the cache, else loaded once. */
export async function loadEmbedFile(scope: WorkspaceScope, id: string): Promise<string | null> {
    const load = await cacheOf(scope).load(id, 0, 'embed');
    return load.state === 'ready' ? fileUri(load.path) : null;
}

/** What a picture shows: its file, a wait, or nothing to show (gone, or not now). */
export type Picture =
    | { readonly state: 'ready'; readonly uri: string }
    | { readonly state: 'loading' }
    | { readonly state: 'gone' }
    | { readonly state: 'failed' };

/**
 * An attachment's picture (a chat's, or an issue's with `kind` 'issue'): `local` (a copy on the phone, a pending bubble's or
 * the tray's) as it is, else the cached file, loaded once when missing.
 */
export function useAttachmentPicture(id: string, local: string | null = null, kind: ImageKind = 'attachment'): Picture {
    return usePicture(id, local, kind);
}

/** A page's cover: its media embed's picture, through the same cache, loaded once when missing. */
export function useEmbedPicture(id: string): Picture {
    return usePicture(id, null, 'embed');
}

/**
 * A gallery card's cover: a dataset's file, by its dataset's id and its own, read through the
 * dataset-files GET into the same cache. Read only while `load` (the card near the screen, on the
 * workspace's files: the dev preview's fixtures have none); otherwise only a file already held
 * shows, else `failed`.
 */
export function useDatasetPicture(datasetId: string, fileId: string, load = true): Picture {
    return usePicture(datasetImageId(datasetId, fileId), null, 'dataset', 0, load);
}

/** A picture of the person's Media library (CB-558), by its item's id and `updatedAt` (a file can be replaced). */
export function useMediaPicture(id: string, updatedAt: number): Picture {
    return usePicture(id, null, 'media', updatedAt);
}

function usePicture(id: string, local: string | null, kind: ImageKind, version = 0, load = true): Picture {
    const scope = useWorkspaceScope();
    const cache = cacheOf(scope);
    const path = useSyncExternalStore(cache.subscribe, () => (local === null ? cache.path(id, version, kind) : null));
    const [outcome, setOutcome] = useState<{ id: string; state: 'gone' | 'failed' } | null>(null);
    // The picture this stint showed (`pictureStep`): once the cache drops it, it isn't loaded again
    // until the next stint, so pictures past the cache's bound never evict and load one another.
    const shown = useRef<string | null>(null);
    useEffect(() => {
        const key = `${kind}:${id}:${version}`;
        const step = pictureStep({ local: local !== null, path, load, key, shown: shown.current });
        if (step === 'show') {
            shown.current = key;
            return undefined;
        }
        if (step === 'wait') {
            shown.current = null;
            return undefined;
        }
        if (step === 'evicted') {
            setOutcome({ id, state: 'failed' });
            return undefined;
        }
        let live = true;
        cache
            .load(id, version, kind)
            .then((loaded) => {
                if (loaded.state === 'ready') {
                    shown.current = key;
                } else if (live) {
                    setOutcome({ id, state: loaded.state });
                }
            })
            .catch(() => live && setOutcome({ id, state: 'failed' }));
        return () => {
            live = false;
        };
    }, [cache, id, local, path, kind, version, load]);
    if (local !== null) {
        return { state: 'ready', uri: local };
    }
    if (path !== null) {
        return { state: 'ready', uri: fileUri(path) };
    }
    if (!load) {
        return { state: 'failed' };
    }
    return outcome?.id === id ? { state: outcome.state } : { state: 'loading' };
}
