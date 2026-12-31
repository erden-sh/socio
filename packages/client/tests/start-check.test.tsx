// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CHUNK_RELOAD_KEY } from '../src/shell/chunk-reload';
import code from '../src/shell/start-check.js?raw';

// The page's own check (StartCheck.tsx), as the browser runs it: the text of
// the script, with the few things it touches in this test's hands. How real
// browsers report a lost script is the smoke test's and the PR's matter.

const HEALTHY = (_?: string) => Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve() });
const HANGS = () => new Promise<never>(() => {});
let undo: Array<() => void> = [];
let said: string[] = [];
beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    said = [];
    vi.spyOn(console, 'warn').mockImplementation((line: string) => void said.push(line));
    document.body.innerHTML = '<div id="root"><p>The page</p><input></div>';
});
afterEach(() => {
    undo.forEach((work) => work());
    undo = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.removeAttribute('style');
});

/** Loads the page: its check runs. A second load of the same tab shares `storage`. */
function load({
    health = HEALTHY as (url?: string) => Promise<unknown>,
    storage = new Map<string, string>(),
    words = {} as Record<string, string>,
    api = true,
} = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const reload = vi.fn();
    const navigated = {
        addEventListener: (_: string, heard: (event: unknown) => void) => listeners.set('navigate', heard),
    };
    const page = { navigation: api ? navigated : undefined } as unknown as { __socioStarted: () => void };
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
            const { blob, ...rest } = given as { blob?: () => Promise<unknown> };
            return { ...rest, blob: () => Promise.race([blob?.(), aborted]) };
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
        /** A reload or a navigation as the Navigation API tells it; returns whether it was stopped. */
        navigate: (navigationType: string, userInitiated = false) => {
            const preventDefault = vi.fn();
            listeners.get('navigate')!({ navigationType, userInitiated, cancelable: true, preventDefault });
            return preventDefault.mock.calls.length > 0;
        },
        start: () => page.__socioStarted(),
        settle: () => vi.advanceTimersByTimeAsync(0),
    };
}
const notice = () => document.querySelector('[role="alert"]');

it('does nothing on a page that starts', async () => {
    const page = load();
    page.start();
    page.lose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([page.reload.mock.calls.length, page.fetched.mock.calls.length, notice()]).toEqual([0, 0, null]);
});

it.each([
    'Failed to fetch dynamically imported module: https://acme.example.com/a.js',
    'error loading dynamically imported module: https://acme.example.com/a.js',
    'Importing a module script failed.',
])('reloads once when a script is lost: %s', async (message) => {
    for (const how of ['script', 'import']) {
        const page = load();
        if (how === 'script') {
            page.lose();
        } else {
            page.loseImport(message);
        }
        page.lose();
        await page.settle();
        expect([page.reload.mock.calls.length, notice()]).toEqual([1, null]);
    }
});

it('says so when the reload didn’t help, and shares its mark with the app’s own reload', async () => {
    const first = load();
    first.lose();
    await first.settle();
    expect([...first.storage]).toEqual([[CHUNK_RELOAD_KEY, '1000000']]);
    expect(said).toEqual(['[start-check] a file of the page was lost; reloading once']);
    vi.setSystemTime(1_029_999);
    const second = load({ storage: first.storage });
    second.lose();
    await second.settle();
    expect([second.reload.mock.calls.length, notice()?.textContent]).toEqual([
        0,
        'Socio couldn’t finish loading.Try again',
    ]);
    expect(said.slice(1)).toEqual(['[start-check] the app has not started; the page says so']);
    second.start();
    // Another tab has a mark of its own; half a minute later this one may try again.
    const other = load();
    other.lose();
    vi.setSystemTime(1_030_001);
    const later = load({ storage: first.storage });
    later.lose();
    await later.settle();
    expect([other.reload.mock.calls.length, later.reload.mock.calls.length]).toEqual([1, 1]);
});

it.each<[string, Parameters<typeof load>[0], ((page: ReturnType<typeof load>) => void)?]>([
    ['something was typed', {}, (page) => page.type()],
    ['the server is away', { health: () => Promise.reject(new TypeError('Failed to fetch')) }],
    ['the server refuses', { health: () => Promise.resolve({ ok: false }) }],
    ['the server doesn’t answer in 5 seconds', { health: HANGS }],
    ['the browser keeps no storage', { storage: null as never }],
])('says so and reloads nothing by itself when %s', async (_, options, before) => {
    const page = load(options);
    before?.(page);
    page.lose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([page.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
    document.querySelector('button')!.click();
    await page.settle();
    expect(page.reload).toHaveBeenCalledTimes(1);
});

it('warns that the button clears what was typed, only once something was', async () => {
    const page = load();
    page.type();
    page.lose();
    expect(notice()!.textContent).toBe('Socio couldn’t finish loading.Trying again clears what you typed.Try again');
    page.start();
    const later = load({ words: { typed: 'Se borra lo escrito.' } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(notice()!.textContent).toBe('Socio couldn’t finish loading.Try again');
    later.type();
    expect(notice()!.textContent).toBe('Socio couldn’t finish loading.Se borra lo escrito.Try again');
});

it.each([
    ['dark', false, 'rgb(22, 22, 22)', 'rgb(255, 255, 255)'],
    ['light', true, 'rgb(255, 255, 255)', 'rgb(22, 22, 22)'],
    ['', true, 'rgb(22, 22, 22)', 'rgb(255, 255, 255)'],
])('has colors of its own, in the page’s scheme “%s” or else the system’s', async (scheme, dark, back, front) => {
    document.documentElement.style.colorScheme = scheme;
    vi.stubGlobal('matchMedia', () => ({ matches: dark }));
    load({ storage: null as never }).lose();
    const styles = [notice()!, document.querySelector('button')!].map((node) => (node as HTMLElement).style);
    expect(styles.map(({ backgroundColor, color }) => [backgroundColor, color])).toEqual([
        [back, front],
        [front, back],
    ]);
    document.documentElement.removeAttribute('style');
    vi.unstubAllGlobals();
});

it('waits out a short gap in the network, for 5 seconds', async () => {
    let up = false;
    const page = load({ health: () => (up ? HEALTHY() : Promise.reject(new TypeError('Load failed'))) });
    page.lose();
    await vi.advanceTimersByTimeAsync(2_500);
    expect([page.reload.mock.calls.length, notice()]).toEqual([0, null]);
    up = true;
    await vi.advanceTimersByTimeAsync(500);
    expect([page.reload.mock.calls.length, notice()]).toEqual([1, null]);
});

it('keeps what is typed while it asks the server', async () => {
    let answer = (_: { ok: boolean; blob?: () => Promise<void> }) => {};
    const page = load({ health: () => new Promise((resolve) => (answer = resolve)) });
    page.lose();
    page.type();
    answer({ ok: true });
    await page.settle();
    expect([page.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
});

it('says so after 30 seconds without an answer, and takes it back when the app starts after all', async () => {
    const page = load({ words: { message: 'No terminó de cargar.', button: 'Reintentar' } });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(notice()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(notice()!.textContent).toBe('No terminó de cargar.Reintentar');
    // Before the page's text, which it pushes down instead of covering it.
    const styles = () => [document.body.style.overflow, document.getElementById('root')!.style.transform];
    expect(document.body.firstElementChild).toBe(notice());
    expect(styles()).toEqual(['auto', 'translate(0px)']);
    page.start();
    expect([notice(), ...styles(), page.reload.mock.calls.length]).toEqual([null, '', '', 0]);
});

it('fetches the lost files again before it reloads, and says so when that fails too', async () => {
    const page = load();
    page.loseFile('/assets/a.js');
    page.loseFile('/assets/b.js');
    page.lose();
    await page.settle();
    expect(page.fetched.mock.calls.map(([url]) => url)).toEqual(['/healthz', '/assets/a.js', '/assets/b.js']);
    expect(page.reload).toHaveBeenCalledTimes(1);
    const bad = load({
        health: (url) => (url === '/healthz' ? HEALTHY() : Promise.reject(new TypeError('Load failed'))),
    });
    bad.loseFile('/assets/a.js');
    bad.lose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([bad.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
    // The button fetches them too, and reloads whatever comes of it.
    const asked = bad.fetched.mock.calls.length;
    document.querySelector('button')!.click();
    await bad.settle();
    expect(bad.fetched.mock.calls.slice(asked)).toEqual([
        ['/assets/a.js', { cache: 'reload', signal: expect.any(AbortSignal) }],
    ]);
    expect(bad.reload).toHaveBeenCalledTimes(1);
});

/** A healthy server whose answer for a file is this status, as it is when asked. */
const answering = (status: () => number) => (url?: string) =>
    url === '/healthz'
        ? HEALTHY()
        : Promise.resolve({ ok: status() === 200, status: status(), blob: () => Promise.resolve() });

it.each([404, 503])('waits for a lost file that answers %i, and reloads once it is there', async (status) => {
    let now = status;
    const page = load({ health: answering(() => now) });
    page.loseFile('/assets/a.js');
    page.lose();
    await vi.advanceTimersByTimeAsync(2_500);
    expect([page.reload.mock.calls.length, notice()]).toEqual([0, null]);
    now = 200;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
});

it('says so when a lost file answers 503 for good', async () => {
    const page = load({ health: answering(() => 503) });
    page.loseFile('/assets/a.js');
    page.lose();
    await vi.advanceTimersByTimeAsync(20_000);
    expect([page.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
});

it('reloads an old page whose file is gone, after 5 seconds and only once', async () => {
    const lost = (options: Parameters<typeof load>[0]) => {
        const page = load({ health: answering(() => 404), ...options });
        page.loseFile('/assets/old.js');
        page.lose();
        return page;
    };
    const page = lost({});
    await vi.advanceTimersByTimeAsync(4_999);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([page.reload.mock.calls.length, notice()]).toEqual([1, null]);
    page.start();
    // Gone in the new page too: the sentence, no second reload.
    const second = lost({ storage: page.storage });
    await vi.advanceTimersByTimeAsync(10_000);
    expect([second.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
    second.start();
    const typed = lost({});
    typed.type();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([typed.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
    typed.start();
    // The server went away after it: a reload would find nothing.
    let status = 404;
    const away = lost({ health: answering(() => status) });
    await vi.advanceTimersByTimeAsync(1_500);
    status = 503;
    await vi.advanceTimersByTimeAsync(10_000);
    expect([away.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
});

// Every combination of what a check can find. The rule: a reload only right after a check in which the
// server answered and the file was there or gone, and nothing was typed; else the sentence.
const ANSWERS = {
    answers: HEALTHY,
    there: HEALTHY,
    404: () => Promise.resolve({ ok: false, status: 404 }),
    error: () => Promise.resolve({ ok: false, status: 503 }),
    hangs: HANGS,
};
const EVERY = (['answers', 'error', 'hangs'] as const).flatMap((server) =>
    (['there', '404', 'error', 'hangs'] as const).flatMap((file) =>
        [false, true].map((typed) => ({
            server,
            file,
            typed,
            reloads: Number(server === 'answers' && (file === 'there' || file === '404') && !typed),
        })),
    ),
);
it.each(EVERY)(
    'server $server, file $file, typed $typed: $reloads reloads',
    async ({ server, file, typed, reloads }) => {
        expect(EVERY).toHaveLength(24);
        // From the start, and as a change after checks that found the file gone: those must not matter.
        for (const changesAfter of [0, 2_500, 4_500]) {
            let changed = !changesAfter;
            const page = load({
                health: (url) =>
                    url === '/healthz' ? ANSWERS[changed ? server : 'answers']() : ANSWERS[changed ? file : '404'](),
            });
            page.loseFile('/assets/a.js');
            page.lose();
            if (changesAfter) {
                await vi.advanceTimersByTimeAsync(changesAfter);
            }
            expect(page.reload).not.toHaveBeenCalled();
            changed = true;
            if (typed) {
                page.type();
            }
            // The last check starts within 5 seconds and has 2 for the server and 2 for the files.
            await vi.advanceTimersByTimeAsync(9_000 - changesAfter);
            expect([changesAfter, page.reload.mock.calls.length, !!notice()]).toEqual([
                changesAfter,
                reloads,
                !reloads,
            ]);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(page.reload).toHaveBeenCalledTimes(reloads);
            page.start();
        }
    },
);

it('takes no file as there whose text never ends, or that was lost during the check', async () => {
    const page = load({
        health: (url) => (url === '/healthz' ? HEALTHY() : Promise.resolve({ ok: true, status: 200, blob: HANGS })),
    });
    page.loseFile('/assets/a.js');
    page.lose();
    await vi.advanceTimersByTimeAsync(9_000);
    expect([page.reload.mock.calls.length, !!notice()]).toEqual([0, true]);
    page.start();
    let answer = () => {};
    const later = load({
        health: (url) =>
            url === '/assets/a.js' ? new Promise((resolve) => (answer = () => resolve(HEALTHY()))) : HEALTHY(),
    });
    later.loseFile('/assets/a.js');
    later.lose();
    await later.settle();
    later.loseFile('/assets/b.js');
    answer();
    await later.settle();
    expect(later.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    answer();
    await later.settle();
    expect([later.reload.mock.calls.length, later.fetched.mock.calls.at(-1)![0]]).toEqual([1, '/assets/b.js']);
});

it('counts a page as failed that lost a file and hasn’t started 3 seconds after it loaded', async () => {
    const started = load();
    started.loseFile('/assets/a.js');
    started.hear('load', {});
    started.start();
    const whole = load();
    whole.hear('load', {});
    const dead = load();
    dead.loseFile('/assets/entry.js');
    dead.hear('load', {});
    await vi.advanceTimersByTimeAsync(2_999);
    expect(dead.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect([started, whole, dead].map(({ reload }) => reload.mock.calls.length)).toEqual([0, 0, 1]);
});

it('leaves other failures alone', async () => {
    const page = load();
    page.hear('error', { target: { tagName: 'IMG' } });
    page.hear('error', { target: { tagName: 'SCRIPT', type: '' } });
    page.hear('error', { target: window });
    page.loseImport('Something else');
    page.hear('unhandledrejection', {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect([page.reload.mock.calls.length, notice()]).toEqual([0, null]);
});

// Leaving a page that still loads (socio-269): the browser cancels its files, and a reload would cancel the leaving.
it.each<[string, (page: ReturnType<typeof load>) => void]>([
    ['a script', (page) => page.lose()],
    ['an import', (page) => page.loseImport('Importing a module script failed.')],
    ['a preload, on a page that has loaded', (page) => (page.loseFile('/assets/a.js'), page.hear('load', {}))],
])('lets the person go when %s is lost on the way out', async (_, lose) => {
    const page = load();
    page.leave();
    lose(page);
    await vi.advanceTimersByTimeAsync(9_999);
    // Nothing asked, shown or noted: the next page in this tab still has its reload.
    expect([page.fetched.mock.calls.length, page.reload.mock.calls.length, notice(), page.storage.size]).toEqual([
        0,
        0,
        null,
        0,
    ]);
    // Still here: it was a download, or they stayed. Now the lost file counts.
    await vi.advanceTimersByTimeAsync(4_000);
    expect([page.reload.mock.calls.length, page.storage.size]).toEqual([1, 1]);
});

it.each(['/healthz', '/assets/a.js'])('lets the person go when they leave while it asks for %s', async (asked) => {
    let answer = () => {};
    const page = load({
        health: (url) => (url === asked ? new Promise((resolve) => (answer = () => resolve(HEALTHY()))) : HEALTHY()),
    });
    page.loseFile('/assets/a.js');
    page.lose();
    await page.settle();
    page.leave();
    answer();
    await vi.advanceTimersByTimeAsync(9_999);
    expect([page.reload.mock.calls.length, notice(), page.storage.size]).toEqual([0, null, 0]);
    // Still here: what it heard before doesn't count, it asks again.
    const before = page.fetched.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    answer();
    await page.settle();
    answer();
    await page.settle();
    expect(page.fetched.mock.calls.slice(before).map(([url]) => url)).toEqual(['/healthz', '/assets/a.js']);
    expect(page.reload).toHaveBeenCalledTimes(1);
});

it('stops a reload by code on the way out, and does it once the page stays', async () => {
    const page = load();
    expect([page.navigate('reload'), page.navigate('push', true)]).toEqual([false, false]);
    page.leave();
    // The person's own reload and any other address go through.
    expect([page.navigate('reload', true), page.navigate('push', true), page.navigate('replace')]).toEqual([
        false,
        false,
        false,
    ]);
    expect(page.navigate('reload')).toBe(true);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect([page.reload.mock.calls.length, page.navigate('reload')]).toEqual([1, false]);
});

it('counts a lost file at once on a page that comes back from the browser’s memory', async () => {
    // Lost on the way out: it counts when the page is shown again.
    const page = load();
    page.leave();
    page.lose();
    await vi.advanceTimersByTimeAsync(2_000);
    page.hear('pageshow', { persisted: false });
    await page.settle();
    expect(page.fetched).not.toHaveBeenCalled();
    page.hear('pageshow', { persisted: true });
    await page.settle();
    expect(page.reload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
    // Lost only after it came back.
    const later = load();
    later.leave();
    later.hear('pageshow', { persisted: true });
    later.lose();
    await later.settle();
    expect([later.reload.mock.calls.length, later.navigate('reload')]).toEqual([1, false]);
});

// Never a dead page: a file really lost right after an attempt to leave ends in a reload or the sentence.
it.each([
    ['the server is fine', HEALTHY, 1],
    ['the server is away', () => Promise.reject(new TypeError('Failed to fetch')), 0],
    ['the server hangs', HANGS, 0],
])('deals with a file lost after someone pressed Stop or got a download: %s', async (_, health, reloads) => {
    for (const after of [0, 5_000, 9_999, 10_000]) {
        const page = load({ health });
        page.leave();
        await vi.advanceTimersByTimeAsync(after);
        page.lose();
        // 10 seconds from leaving, 5 for the checks and 4 for the last one's limits.
        await vi.advanceTimersByTimeAsync(19_000);
        expect([after, page.reload.mock.calls.length, !!notice()]).toEqual([after, reloads, !reloads]);
        page.start();
    }
});

it('works without the Navigation API, and counts from the last time the page was being left', async () => {
    const page = load({ api: false });
    page.leave();
    await vi.advanceTimersByTimeAsync(6_000);
    page.lose();
    page.leave();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(page.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.reload).toHaveBeenCalledTimes(1);
});
