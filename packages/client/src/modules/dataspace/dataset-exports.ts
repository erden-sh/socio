import type { DatasetExportState } from '@socio/shared/data-types';

import { api, ApiError } from '../../lib/api';
import { onOwnerChange } from '../../shell/owner';

/**
 * The exports this tab asked for, kept outside any page: one goes on, and is
 * still saved, when its person looks at something else in Socio meanwhile.
 * Closing the tab, signing out or changing person ends it.
 */
type State = DatasetExportState['state'];
const going = new Map<string, State>();
const listeners = new Set<() => void>();
let visit = new AbortController();
onOwnerChange(() => {
    visit.abort();
    visit = new AbortController();
    going.clear();
    changed();
});

/** How often it asks how an export goes. */
const ASK_MS = 1_000;
/** Answers that may fail to come, one after another, before it gives up: a connection that drops for a moment. */
const LOST = 5;
/** How long an answer may take. */
const ANSWER_MS = 10_000;
/** How long the browser may take to begin the download: it may ask its person first. */
const FETCH_MS = 60_000;

const keyOf = (datasetId: string, table?: string) => JSON.stringify([datasetId, table]);
/** How this tab's export of a dataset, or of one of its tables as CSV, goes; undefined when there is none. */
export const exportState = (datasetId: string, table?: string) => going.get(keyOf(datasetId, table));
export function onExports(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}
function changed() {
    for (const listener of listeners) {
        listener();
    }
}
function tell(key: string, state?: State) {
    if (state) {
        going.set(key, state);
    } else {
        going.delete(key);
    }
    changed();
}

const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done);
    });

/** An answer about an export, given up when it takes too long or `signal` aborts. */
async function answer(signal: AbortSignal, path: string, body?: unknown) {
    const late = new AbortController();
    const abort = () => late.abort();
    const timer = setTimeout(abort, ANSWER_MS);
    signal.addEventListener('abort', abort);
    try {
        return await api<DatasetExportState>(path, body ? 'POST' : 'GET', body, late.signal);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
    }
}

/** Exports it: once the server has made the file, the browser downloads it. `failed` hears why it couldn't. */
export async function startExport(datasetId: string, table: string | undefined, failed: (error: unknown) => void) {
    const key = keyOf(datasetId, table);
    if (going.has(key)) {
        return;
    }
    const { signal } = visit;
    let one: DatasetExportState | undefined;
    const cancel = () => {
        if (one) {
            // Not `api`: this one has to outlive its page. The server takes no write without the type.
            void fetch(`/api/data/exports/${one.id}`, {
                method: 'DELETE',
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
            }).catch(() => undefined);
        }
    };
    window.addEventListener('pagehide', cancel);
    tell(key, 'making');
    try {
        one = await answer(
            signal,
            `/data/datasets/${encodeURIComponent(datasetId)}/exports`,
            table === undefined ? { format: 'sqlite' } : { format: 'csv', table },
        );
        let clicked: number | undefined;
        // Until the file is on its way: a download that is refused tells this page nothing, only the server does.
        for (let lost = 0; one.state !== 'taken' && !signal.aborted;) {
            tell(key, one.state === 'waiting' ? 'waiting' : 'making');
            if (one.state === 'ready' && clicked === undefined) {
                clicked = Date.now();
                const link = document.createElement('a');
                link.href = `/api/data/exports/${one.id}/file`;
                link.download = '';
                link.click();
            } else if (clicked !== undefined && Date.now() - clicked >= FETCH_MS) {
                throw new Error('The browser never fetched the file.');
            }
            await pause(ASK_MS, signal);
            if (signal.aborted) {
                break;
            }
            try {
                one = await answer(signal, `/data/exports/${one.id}`);
                lost = 0;
            } catch (error) {
                if (error instanceof ApiError || ++lost === LOST) {
                    throw error;
                }
            }
        }
        if (signal.aborted) {
            cancel();
        }
    } catch (error) {
        if (!signal.aborted) {
            // Nobody waits for it any more.
            if (!(error instanceof ApiError)) {
                cancel();
            }
            failed(error);
        }
    } finally {
        window.removeEventListener('pagehide', cancel);
        // After a change of person it is no longer this one's to say.
        if (!signal.aborted) {
            tell(key);
        }
    }
}
