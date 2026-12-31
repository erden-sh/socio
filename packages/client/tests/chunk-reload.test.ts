// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    CHUNK_RELOAD_KEY,
    CHUNK_RELOAD_WINDOW_MS,
    importOrReload,
    installChunkReload,
    reloadOnce,
} from '../src/shell/chunk-reload';

let server: 'up' | 'away' | 'hangs' = 'up';
let asked = 0;
let uninstall = () => {};
const go = vi.fn();
const navigation = new EventTarget();
beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    server = 'up';
    asked = 0;
    go.mockReset();
    vi.stubGlobal('navigation', navigation);
    vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) => {
        asked += 1;
        if (server === 'hangs') {
            return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        }
        return server === 'up'
            ? Promise.resolve(Response.json({ ok: true }))
            : Promise.reject(new TypeError('Failed to fetch'));
    });
    // Node's own clock runs AbortSignal.timeout; here it follows the test's.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(new DOMException('Timed out', 'TimeoutError')), ms);
        return stop.signal;
    });
});
afterEach(() => {
    uninstall();
    uninstall = () => {};
    stay();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete window.__socioWhenStaying;
    delete window.__socioLeaving;
});

const mark = () => sessionStorage.getItem(CHUNK_RELOAD_KEY);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const failed = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
/** What became of an import so far. */
function watch(promise: Promise<unknown>) {
    const seen = { now: 'pending' as unknown };
    promise.then(
        (value) => (seen.now = value),
        (error: Error) => (seen.now = error.message),
    );
    return seen;
}
// The page is being left, as start-check.js says it (its own test has the 10 seconds).
let waiting: Array<() => void> = [];
function leave() {
    window.__socioLeaving = () => 1;
    window.__socioWhenStaying = (work) => void (window.__socioLeaving!() ? waiting.push(work) : work());
}
function stay() {
    window.__socioLeaving = () => 0;
    waiting.splice(0).forEach((work) => work());
}

it('reloads once per 30 s per tab', async () => {
    expect(await reloadOnce(go)).toBe(true);
    expect([mark(), go.mock.calls.length]).toEqual(['1000000', 1]);
    vi.setSystemTime(1_000_000 + CHUNK_RELOAD_WINDOW_MS - 1);
    expect(await reloadOnce(go)).toBe(false);
    vi.setSystemTime(1_000_000 + CHUNK_RELOAD_WINDOW_MS);
    expect(await reloadOnce(go)).toBe(true);
    // A clock that went backwards doesn't block it for good.
    vi.setSystemTime(10);
    expect(await reloadOnce(go)).toBe(true);
    expect(go).toHaveBeenCalledTimes(3);
});

it.each(['getItem', 'setItem'] as const)('never reloads without storage to keep the guard in: %s', async (method) => {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('QuotaExceededError');
    });
    expect(await reloadOnce(go)).toBe(false);
    // On a page that was being left too: the import ends with its error, not in nothing.
    leave();
    const editor = watch(importOrReload(failed, go));
    await tick();
    expect(editor.now).toBe('pending');
    stay();
    await tick();
    expect([editor.now, go.mock.calls.length]).toEqual(['Failed to fetch dynamically imported module', 0]);
});

it('waits for the reload on failed imports, and throws a later failure', async () => {
    const first = [watch(importOrReload(failed, go)), watch(importOrReload(async () => undefined, go))];
    await tick();
    expect([first.map(({ now }) => now), go.mock.calls.length]).toEqual([['pending', 'pending'], 1]);
    const later = [watch(importOrReload(failed, go)), watch(importOrReload(async () => undefined, go))];
    await tick();
    expect(later.map(({ now }) => now)).toEqual([
        'Failed to fetch dynamically imported module',
        'A file of the app was lost',
    ]);
    expect(await importOrReload(async () => 'ok', go)).toBe('ok');
    expect(go).toHaveBeenCalledTimes(1);
});

const preloadError = () => {
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};
it('reloads once on vite:preloadError and lets a later one throw', async () => {
    uninstall = installChunkReload(go);
    expect([preloadError(), preloadError()]).toEqual([true, true]);
    await tick();
    expect([preloadError(), go.mock.calls.length]).toEqual([false, 1]);
    uninstall();
    sessionStorage.clear();
    expect(preloadError()).toBe(false);
});

// Leaving a page that still loads (socio-269).
it.each([
    ['nothing before', false],
    ['a reload a moment ago', true],
])('counts no lost file while the page is being left, after %s', async (_, recent) => {
    if (recent) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, '999000');
    }
    uninstall = installChunkReload(go);
    leave();
    const before = mark();
    const imports = [watch(importOrReload(failed, go)), watch(importOrReload(failed, go))];
    expect(preloadError()).toBe(true);
    await tick(9_000);
    // No error screen on the way out, and the next page in this tab still has its reload.
    expect([imports.map(({ now }) => now), asked, go.mock.calls.length, mark()]).toEqual([
        ['pending', 'pending'],
        0,
        0,
        before,
    ]);
    stay();
    await tick();
    const error = 'Failed to fetch dynamically imported module';
    expect([imports.map(({ now }) => now), go.mock.calls.length]).toEqual(
        recent ? [[error, error], 0] : [['pending', 'pending'], 1],
    );
});

it('doesn’t use up the reload when the person leaves while it waits for the server', async () => {
    server = 'away';
    watch(importOrReload(failed, go));
    await tick(500);
    leave();
    server = 'up';
    await tick(60_000);
    expect([go.mock.calls.length, mark()]).toEqual([0, null]);
    // The page stays: it asks again before it reloads.
    server = 'away';
    stay();
    await tick(60_000);
    expect([go.mock.calls.length, mark()]).toEqual([0, null]);
    server = 'up';
    await tick(60_000);
    expect([go.mock.calls.length, mark() !== null]).toEqual([1, true]);
});

/** React Router's `location.reload()`, as the browser tells it; returns whether it was stopped. */
function navigate(navigationType: string, userInitiated = false) {
    const event = Object.assign(new Event('navigate', { cancelable: true }), { navigationType, userInitiated });
    navigation.dispatchEvent(event);
    return event.defaultPrevented;
}
it.each(['away', 'hangs'] as const)(
    'stops React Router’s reloads on the way out, for one with the server up: %s',
    async (state) => {
        uninstall = installChunkReload(go);
        expect(navigate('reload')).toBe(false);
        leave();
        // The person's own reload and any other address go through.
        expect([navigate('reload', true), navigate('push', true), navigate('replace')]).toEqual([false, false, false]);
        expect([navigate('reload'), navigate('reload'), navigate('reload')]).toEqual([true, true, true]);
        await tick(9_000);
        expect([go.mock.calls.length, asked]).toEqual([0, 0]);
        server = state;
        stay();
        await tick(20_000);
        expect(go).not.toHaveBeenCalled();
        server = 'up';
        await tick(60_000);
        expect([go.mock.calls.length, navigate('reload')]).toEqual([1, false]);
    },
);

it('works in a browser without the Navigation API', async () => {
    vi.stubGlobal('navigation', undefined);
    uninstall = installChunkReload(go);
    preloadError();
    await tick();
    expect(go).toHaveBeenCalledTimes(1);
});
