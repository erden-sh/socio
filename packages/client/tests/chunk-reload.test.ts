// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    CHUNK_RELOAD_KEY,
    CHUNK_RELOAD_WINDOW_MS,
    importOrReload,
    installChunkReload,
    reloadNow,
    reloadWhenUp,
} from '../src/shell/chunk-reload';

import { endPages, HANGS, HEALTHY, load, notice } from './start-check-page';

// The app's ways into the one path to a reload, with the page's real script (start-check.js).

const NOW = 1_000_000;
const navigation = new EventTarget();
let uninstall = () => {};
beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('navigation', navigation);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    document.body.innerHTML = '<div id="root"><p>The page</p></div>';
});
afterEach(() => {
    uninstall();
    uninstall = () => {};
    endPages();
    delete window.__socioReload;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

/**
 * A page whose app has started. Its reloads are told as browsers do: during
 * the call, or in Safari (`later`) only after it. They must never be stopped.
 */
function open(options: Parameters<typeof load>[0] = {}, later = false) {
    const page = load(options);
    page.start();
    const told = () => expect(navigate()).toBe(false);
    page.reload.mockImplementation(() => (later ? setTimeout(told) : told()));
    window.__socioReload = page.app;
    uninstall();
    uninstall = installChunkReload(false);
    return page;
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const LOST = 'Failed to fetch dynamically imported module';
/** An import whose file is lost, and what became of it so far. */
function importLost() {
    const seen = { now: 'pending' };
    importOrReload(() => Promise.reject(new TypeError(LOST))).catch((error: Error) => (seen.now = error.message));
    return seen;
}
/** `location.reload()` by React Router, or another navigation, as the browser tells it; whether it was stopped. */
function navigate(navigationType = 'reload', userInitiated = false) {
    const event = Object.assign(new Event('navigate', { cancelable: true }), { navigationType, userInitiated });
    navigation.dispatchEvent(event);
    return event.defaultPrevented;
}
const away = () => Promise.reject(new TypeError('Failed to fetch'));

// The one path, for all three reloads. The rule: a reload only when the page stays, the server answers
// then, and the allowance is there and can be noted. Else a "no": the sentence, or for an import its error.
const KINDS = ['page check', 'import', 'React Router'] as const;
const LEAVING = ['nobody leaves', 'leaving before', 'leaving while it asks'] as const;
const SERVERS = ['fine', 'away', 'hangs', 'draining', 'fine, then away'] as const;
const CASES = KINDS.flatMap((kind) =>
    LEAVING.flatMap((leaving) => SERVERS.map((server) => ({ kind, leaving, server }))),
);
it.each(CASES)('$kind, $leaving, server $server', async ({ kind, leaving, server }) => {
    for (const [later, recent] of [
        [false, false],
        [false, true],
        [true, false],
        [true, true],
    ] as const) {
        for (const storage of ['fine', 'unreadable', 'full'] as const) {
            const label = `told later ${later}, mark ${recent}, storage ${storage}`;
            const items = new Map(recent ? [[CHUNK_RELOAD_KEY, String(Date.now() - 1_000)]] : []);
            const before = items.get(CHUNK_RELOAD_KEY);
            const refuse = () => {
                throw new Error('QuotaExceededError');
            };
            let stayed = leaving === 'nobody leaves';
            const options: Parameters<typeof load>[0] = {
                storage: Object.assign(items, {
                    ...(storage === 'unreadable' ? { get: refuse } : {}),
                    ...(storage === 'full' ? { set: refuse } : {}),
                }),
                // Each answer takes 100 ms.
                health: async () => {
                    const now = server === 'fine, then away' ? (stayed ? 'away' : 'fine') : server;
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    return now === 'hangs'
                        ? HANGS()
                        : now === 'away'
                          ? away()
                          : {
                                ...(await HEALTHY()),
                                json: async () => ({ ok: true, draining: now === 'draining' }),
                            };
                },
            };
            const page = kind === 'page check' ? load(options) : open(options, later);
            if (leaving === 'leaving before') {
                page.leave();
            }
            let lost = { now: '' };
            if (kind === 'page check') {
                page.lose();
            } else if (kind === 'import') {
                lost = importLost();
            } else {
                expect(navigate()).toBe(true);
            }
            if (leaving === 'leaving while it asks') {
                await tick(50);
                page.leave();
            }
            if (!stayed) {
                await tick(9_999);
                // Nothing happened, and nothing was used up for the next page in this tab.
                expect([label, page.reload.mock.calls.length, !!notice()]).toEqual([label, 0, false]);
                expect(page.fetched).toHaveBeenCalledTimes(leaving === 'leaving before' ? 0 : 1);
                expect(Map.prototype.get.call(items, CHUNK_RELOAD_KEY)).toBe(before);
                stayed = true;
            }
            const reloads = Number(server === 'fine' && !recent && storage === 'fine');
            // The longest the app goes on asking is a minute and its last request.
            await tick(70_000 * (reloads ? 0 : 1) + 200);
            expect([label, page.reload.mock.calls.length]).toEqual([label, reloads]);
            if (reloads) {
                expect([!!notice(), lost.now]).toEqual([false, kind === 'import' ? 'pending' : '']);
                // The reload never came, because someone pressed Stop: not left open either.
                await tick(10_000);
            } else {
                expect(Map.prototype.get.call(items, CHUNK_RELOAD_KEY)).toBe(before);
            }
            expect([label, !!notice(), lost.now]).toEqual([label, kind !== 'import', kind === 'import' ? LOST : '']);
            page.app.hide();
            page.start();
        }
    }
});

it('reloads once for several lost files, and once in 30 s in a tab', async () => {
    const page = open();
    const lost = [importLost(), importLost()];
    window.dispatchEvent(new Event('vite:preloadError'));
    expect([navigate(), navigate(), navigate()]).toEqual([true, true, true]);
    await tick();
    expect([page.reload.mock.calls.length, lost.map(({ now }) => now)]).toEqual([1, ['pending', 'pending']]);
    expect(page.storage.get(CHUNK_RELOAD_KEY)).toBe(String(NOW));
    for (const [at, reloads] of [
        [NOW + CHUNK_RELOAD_WINDOW_MS - 1, 0],
        [NOW + CHUNK_RELOAD_WINDOW_MS, 1],
        // A clock that went backwards doesn't block it for good.
        [10, 1],
    ] as const) {
        vi.setSystemTime(at);
        const next = open({ storage: new Map([[CHUNK_RELOAD_KEY, String(NOW)]]) });
        importLost();
        await tick();
        expect([at, next.reload.mock.calls.length]).toEqual([at, reloads]);
    }
});

it('waits out a restart of the server for up to a minute', async () => {
    let up = false;
    const page = open({ health: () => (up ? HEALTHY() : away()) });
    const lost = importLost();
    await tick(55_000);
    up = true;
    expect([page.reload.mock.calls.length, lost.now]).toEqual([0, 'pending']);
    await tick(1_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
});

it('stops only React Router’s reload, and says so until someone goes elsewhere', async () => {
    const page = open({ health: away });
    // The person's own reload, any other address, and the app's own reasons go through.
    expect([navigate('reload', true), navigate('push', true), navigate('replace')]).toEqual([false, false, false]);
    reloadNow();
    expect(page.reload).toHaveBeenCalledTimes(1);
    await tick(1_000);
    navigate();
    await tick(70_000);
    // What they typed long ago is no reason for the warning.
    expect(notice()!.textContent).toBe('Socio couldn’t finish loading.Try again');
    document.querySelector('button')!.click();
    await tick();
    expect(page.reload).toHaveBeenCalledTimes(2);
    navigate('push', true);
    expect(notice()).toBeNull();
    await tick(1_000);
    // In development, Vite and React Router reload for a changed file; not while someone leaves.
    uninstall();
    uninstall = installChunkReload(true);
    expect(navigate()).toBe(false);
    page.leave();
    expect(navigate()).toBe(true);
});

it('loads again for another account once the page stays and the server is up, whatever the mark says', async () => {
    let up = false;
    const page = open({
        health: () => (up ? HEALTHY() : away()),
        storage: new Map([[CHUNK_RELOAD_KEY, String(NOW)]]),
    });
    page.leave();
    reloadWhenUp();
    await tick(300_000);
    expect([page.reload.mock.calls.length, notice()]).toEqual([0, null]);
    up = true;
    await tick(1_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
});

it('works in a browser without the Navigation API, and leaves a working import alone', async () => {
    vi.stubGlobal('navigation', undefined);
    const page = open();
    expect(await importOrReload(async () => 'ok')).toBe('ok');
    expect(page.fetched).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('vite:preloadError'));
    await tick();
    expect(page.reload).toHaveBeenCalledTimes(1);
});
