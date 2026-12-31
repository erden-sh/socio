import { vi } from 'vitest';

import code from '../src/shell/start-check.js?raw';

// The page's own check as the browser runs it: the text of the script, with
// the few things it touches in a test's hands. Fake timers must be on.

export const HEALTHY = (_?: string) => Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve() });
export const HANGS = () => new Promise<never>(() => {});
let undo: Array<() => void> = [];
export function endPages() {
    undo.forEach((work) => work());
    undo = [];
}

/** Loads the page: its check runs. A second load of the same tab shares `storage`. */
export function load({
    health = HEALTHY as (url?: string) => Promise<unknown>,
    storage = new Map<string, string>(),
    words = {} as Record<string, string>,
} = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const reload = vi.fn();
    const page = {} as Required<Pick<Window, '__socioStarted' | '__socioReload'>>;
    const run = new Function(
        'document',
        'window',
        'location',
        'sessionStorage',
        'fetch',
        'addEventListener',
        `${code}`,
    ) as (...given: unknown[]) => void;
    const script = document.createElement('script');
    Object.assign(script.dataset, words);
    const shown = new Proxy(document, {
        get: (target, key) => {
            const value = key === 'currentScript' ? script : Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    const store = {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
    };
    // As fetch does it: an aborted request fails, also while its body still comes.
    const fetched = vi.fn((url: string, { signal }: { cache: string; signal: AbortSignal }) => {
        const aborted = new Promise<never>((_, reject) =>
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
        );
        const answer = health(url).then((given) => {
            const { blob, json, ...rest } = given as Record<'blob' | 'json', (() => Promise<unknown>) | undefined>;
            const body = url === '/healthz' ? (json ?? (() => Promise.resolve({ ok: true }))) : blob;
            return {
                ...rest,
                blob: () => Promise.race([body?.(), aborted]),
                json: () => Promise.race([body?.(), aborted]),
            };
        });
        return Promise.race([answer, aborted]);
    });
    run(
        shown,
        page,
        { reload },
        storage ? store : undefined,
        fetched,
        (type: string, heard: (event: unknown) => void) => listeners.set(type, heard),
    );
    undo.push(() => page.__socioStarted());
    const loseFile = (href: string) =>
        listeners.get('error')!({ target: { tagName: 'LINK', rel: 'modulepreload', href } });
    const lose = () => listeners.get('error')!({ target: { tagName: 'SCRIPT', type: 'module' } });
    return {
        storage,
        reload,
        fetched,
        lose,
        loseFile,
        loseImport: (message: string) => listeners.get('unhandledrejection')!({ reason: new TypeError(message) }),
        hear: (type: string, event: unknown) => listeners.get(type)!(event),
        type: () => listeners.get('input')!({}),
        leave: () => listeners.get('beforeunload')!({}),
        app: page.__socioReload,
        start: () => page.__socioStarted(),
        settle: () => vi.advanceTimersByTimeAsync(0),
    };
}
export const notice = () => document.querySelector('[role="alert"]');
