// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import {
    CHUNK_RELOAD_KEY,
    CHUNK_RELOAD_WINDOW_MS,
    importOrReload,
    installChunkReload,
    reloadOnce,
    reloadWhenUp,
} from '../src/shell/chunk-reload';

afterEach(() => {
    sessionStorage.clear();
    delete window.__socioWhenStaying;
});

const memory = () => {
    const items = new Map<string, string>();
    return {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
    };
};
// Settles within a few ticks, or reports that it is still pending.
const settled = (promise: Promise<unknown>) =>
    Promise.race([
        promise.then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
        ),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 20)),
    ]);
const failed = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));

it('reloads once per 30 s per tab', () => {
    const storage = memory();
    const go = vi.fn();
    expect(reloadOnce(go, storage, 1000)).toBe(true);
    expect(storage.getItem(CHUNK_RELOAD_KEY)).toBe('1000');
    expect(reloadOnce(go, storage, 1000 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(go).toHaveBeenCalledTimes(1);
    expect(reloadOnce(go, storage, 1000 + CHUNK_RELOAD_WINDOW_MS)).toBe(true);
    expect(go).toHaveBeenCalledTimes(2);
    // A clock that went backwards doesn't block it for good.
    expect(reloadOnce(go, storage, 10)).toBe(true);
});

it('never reloads without storage to keep the guard in', () => {
    const go = vi.fn();
    const blocked = {
        getItem: () => {
            throw new Error('SecurityError');
        },
        setItem: () => {},
    };
    expect(reloadOnce(go, blocked)).toBe(false);
    expect(go).not.toHaveBeenCalled();
});

it('waits for the reload on a failed import, and throws the second failure', async () => {
    const go = vi.fn();
    expect(await settled(importOrReload(failed, go))).toBe('pending');
    expect(go).toHaveBeenCalledTimes(1);
    const second = await settled(importOrReload(failed, go));
    expect(second).toMatchObject({ error: expect.any(TypeError) });
    expect(go).toHaveBeenCalledTimes(1);
    // A working import is untouched, and so is an `undefined` from a
    // reload Vite's handler started: it waits.
    expect(await settled(importOrReload(async () => 'ok', go))).toEqual({
        value: 'ok',
    });
    expect(await settled(importOrReload(async () => undefined, go))).toBe('pending');
});

it('reloads once on vite:preloadError and lets a second one throw', () => {
    const go = vi.fn();
    const uninstall = installChunkReload(go);
    const fire = () => {
        const event = new Event('vite:preloadError', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    };
    expect(fire()).toBe(true);
    expect(fire()).toBe(false);
    expect(go).toHaveBeenCalledTimes(1);
    uninstall();
    sessionStorage.clear();
    expect(fire()).toBe(false);
    expect(go).toHaveBeenCalledTimes(1);
});

// The page is being left (start-check.js says so, and when it turned out to stay).
function leave() {
    const waiting: Array<() => void> = [];
    window.__socioWhenStaying = (work) => void waiting.push(work);
    return () => {
        window.__socioWhenStaying = (work) => work();
        waiting.splice(0).forEach((work) => work());
    };
}

it('counts no lost import while the page is being left, and reloads once if it stays', async () => {
    const go = vi.fn();
    const stay = leave();
    // No error screen on the way out either.
    expect(await settled(importOrReload(failed, go))).toBe('pending');
    expect(await settled(importOrReload(failed, go))).toBe('pending');
    // The next page in this tab still has its reload.
    expect([go.mock.calls.length, sessionStorage.getItem(CHUNK_RELOAD_KEY)]).toEqual([0, null]);
    stay();
    expect([go.mock.calls.length, Number(sessionStorage.getItem(CHUNK_RELOAD_KEY)) > 0]).toEqual([1, true]);
});

it('doesn’t reload a page that is left while it waits for the server', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ok: true }));
    const waiting = vi.fn();
    window.__socioWhenStaying = waiting;
    reloadWhenUp();
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
});
