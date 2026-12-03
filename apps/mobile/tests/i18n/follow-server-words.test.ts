import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Store } from '../../src/data';
import type { DbFile, SqlConnection } from '../../src/data/driver';
import { workspaceLayout } from '../../src/data/layout';
import { followServerWords } from '../../src/i18n/follow-server-words';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { createNodeSqliteDriver } from '../helpers/node-sqlite-driver';

// The workspace's words while its scope is open: nothing touches cache.db once
// the scope is closing, and `closed()` (which the scope's dispose waits for,
// before any wipe) holds until a cache.db open in flight has been closed.

const ID = 'ab'.repeat(32);
const KEY = '3c'.repeat(32);
let root: string;
let directory: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'socio-follow-'));
    directory = workspaceLayout(root, ID).directory;
    mkdirSync(directory, { recursive: true });
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
};

/** A store whose key read and opens wait for the test, counting the opens. */
function store(keyRead: Promise<string | null>, openGate: Promise<void> = Promise.resolve()) {
    const node = createNodeSqliteDriver();
    const opens: string[] = [];
    const driver = {
        open: async (file: DbFile): Promise<SqlConnection> => {
            opens.push(file.name);
            await openGate;
            return node.open(file);
        },
        delete: (file: DbFile) => node.delete(file),
        closeAll: async () => {},
        closeFile: async () => {},
        openFiles: () => [],
    };
    const keys = { read: () => keyRead } as unknown as Store['keys'];
    return { store: { root, driver, keys } as Pick<Store, 'root' | 'driver' | 'keys'>, opens, node };
}

function follow(deps: ReturnType<typeof store>, controller: AbortController, fetch?: AuthedFetch) {
    const resets: number[] = [];
    let language = 'es-419';
    const listeners = new Set<() => void>();
    const followed = followServerWords({
        store: deps.store,
        workspaceId: ID,
        fetch: fetch ?? (async () => new Response('{}', { status: 404 })),
        signal: controller.signal,
        locale: {
            get: () => language,
            subscribe: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        words: { setServerWords: () => {}, resetServerWords: () => resets.push(1) },
    });
    const setLanguage = (next: string) => {
        language = next;
        for (const listener of [...listeners]) {
            listener();
        }
    };
    return { followed, resets, setLanguage, listeners };
}

describe('the workspace’s words while its scope is open', () => {
    it('never opens cache.db once the scope closed during the key’s read', async () => {
        const key = deferred<string | null>();
        const deps = store(key.promise);
        const controller = new AbortController();
        const { followed, resets, listeners } = follow(deps, controller);
        controller.abort();
        key.resolve(KEY);
        await followed.closed();
        expect(deps.opens).toEqual([]);
        expect(existsSync(join(directory, 'cache.db'))).toBe(false);
        expect(resets).toEqual([1]);
        expect(listeners.size).toBe(0);
    });

    it('holds closed() until an open in flight is closed again, then touches nothing more', async () => {
        const gate = deferred<void>();
        const deps = store(Promise.resolve(KEY), gate.promise);
        const controller = new AbortController();
        const { followed, setLanguage } = follow(deps, controller);
        // The open has begun.
        await expect.poll(() => deps.opens.length).toBe(1);
        controller.abort();
        let done = false;
        const closing = followed.closed().then(() => {
            done = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(done).toBe(false);
        gate.resolve();
        await closing;
        expect(deps.node.openPaths()).toEqual([]);
        setLanguage('pt-BR');
        await followed.closed();
        expect(deps.opens).toHaveLength(1);
    });

    it('runs again on a change of language, one run at a time', async () => {
        const deps = store(Promise.resolve(KEY));
        const controller = new AbortController();
        const asked: string[] = [];
        const fetch: AuthedFetch = async (path) => {
            asked.push(path);
            return new Response('{}', { status: 404 });
        };
        const { followed, setLanguage } = follow(deps, controller, fetch);
        setLanguage('es-US');
        setLanguage('pt-BR');
        await followed.closed();
        expect(asked).toEqual(['/i18n/manifest.json?locales=es-419', '/i18n/manifest.json?locales=pt-BR']);
        controller.abort();
        expect(deps.node.openPaths()).toEqual([]);
    });
});
