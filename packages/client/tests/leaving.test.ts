// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { holdReloadWhileLeaving } from '../src/shell/leaving';

// Leaving a page while its files still load (socio-269).

const navigation = new EventTarget();
const reload = vi.fn();
let uninstall = () => {};
beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('navigation', navigation);
    // The browser tells of a reload by code, and the page is being left then.
    reload.mockReset().mockImplementation(() => navigate() || leave());
    uninstall = holdReloadWhileLeaving(reload);
});
afterEach(() => {
    uninstall();
    delete window.__socioTyped;
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

let last: Event;
const leave = () => window.dispatchEvent(new Event('beforeunload'));
/** React Router's reload, or another navigation, as the browser tells it; whether it was stopped. */
function navigate(navigationType = 'reload', more: { userInitiated?: boolean; cancelable?: boolean } = {}) {
    const { userInitiated = false, cancelable = true } = more;
    navigation.dispatchEvent(
        (last = Object.assign(new Event('navigate', { cancelable }), { navigationType, userInitiated })),
    );
    return last.defaultPrevented;
}
it('lets a reload through when nobody is leaving, and 10 seconds after someone began to', () => {
    expect(navigate()).toBe(false);
    leave();
    vi.advanceTimersByTime(10_000);
    expect(navigate()).toBe(false);
});

it('stops every reload by code while someone leaves, and nothing else', () => {
    leave();
    expect([navigate(), navigate(), navigate()]).toEqual([true, true, true]);
    // The person's own, any other address, and what can't be stopped.
    expect([
        navigate('reload', { userInitiated: true }),
        navigate('push', { userInitiated: true }),
        navigate('replace'),
        navigate('traverse'),
        navigate('reload', { cancelable: false }),
    ]).toEqual([false, false, false, false, false]);
    vi.advanceTimersByTime(9_999);
    expect(reload).not.toHaveBeenCalled();
});

it('reloads once if the page is still here: a download, or Stop', () => {
    leave();
    vi.advanceTimersByTime(3_000);
    navigate();
    navigate();
    vi.advanceTimersByTime(6_999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect([reload.mock.calls.length, last.defaultPrevented]).toEqual([1, false]);
    vi.advanceTimersByTime(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
});

it('waits again when someone begins to leave again meanwhile', () => {
    leave();
    navigate();
    vi.advanceTimersByTime(8_000);
    leave();
    vi.advanceTimersByTime(2_000);
    // Tried, and held as well.
    expect(last.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(7_999);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect([reload.mock.calls.length, last.defaultPrevented]).toEqual([2, false]);
});

it.each([
    ['before', true],
    ['in the 10 seconds', false],
])('doesn’t reload over what was typed %s', (_, before) => {
    let typed = before;
    window.__socioTyped = () => typed;
    leave();
    expect(navigate()).toBe(true);
    vi.advanceTimersByTime(5_000);
    typed = true;
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
});

it('takes a page that comes back from the browser’s memory as one that stays', () => {
    const show = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    leave();
    show(false);
    expect(navigate()).toBe(true);
    show(true);
    expect(navigate()).toBe(false);
});

it('changes nothing in a browser without the Navigation API', () => {
    uninstall();
    vi.stubGlobal('navigation', undefined);
    uninstall = holdReloadWhileLeaving(reload);
    leave();
    expect(navigate()).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(reload).not.toHaveBeenCalled();
});
