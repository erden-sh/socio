// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRoomInvites } from '../src/modules/rooms/use-room';
import { useHomeData, type HomeSource } from '../src/shell/home-now/use-home-data';

// The reads behind the new Home (socio-196): whose they are, and which answer counts.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/** Every request not yet answered, in the order it was made. */
let asked: { path: string; answer: (body: unknown, status?: number) => Promise<void> }[] = [];
let root: Root;
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    vi.stubGlobal(
        'fetch',
        (input: string) =>
            new Promise<Response>((resolve) => {
                asked.push({
                    path: input,
                    answer: (body, status = 200) =>
                        act(async () => {
                            resolve(new Response(JSON.stringify(body), { status }));
                            await new Promise((done) => setTimeout(done, 0));
                        }),
                });
            }),
    );
    root = createRoot(document.createElement('div'));
});
afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
});

function hook<Props, Value>(use: (props: Props) => Value, props: Props) {
    const seen = { value: undefined as Value, render: (_: Props) => {} };
    function Probe({ input }: { input: Props }) {
        seen.value = use(input);
        return null;
    }
    seen.render = (input) => act(() => root.render(<Probe input={input} />));
    seen.render(props);
    return seen;
}

const needs = new Set<HomeSource>(['issues', 'pages']);
const invites = { loaded: true, failed: false };
const last = (part: string) => asked.filter((one) => one.path.includes(part)).at(-1)!;

it('shows nothing of the account before this one, and reads again for the new one', async () => {
    const data = hook((user: string) => useHomeData(user, needs, invites), 'ada' as string);
    await last('/pages/recent').answer([{ id: 'p', spaceId: 's', title: 'Ada’s plan', at: 1 }]);
    await last('/issues').answer({ issues: [{ number: 1 }] });
    expect(data.value.pages).toHaveLength(1);

    data.render('bob');
    expect([data.value.pages, data.value.issues, data.value.settled(['pages'])]).toEqual([[], [], false]);
    expect(last('/issues').path).toContain('assignee=bob');
    await last('/pages/recent').answer({ error: 'x' }, 500);
    expect([data.value.pages, data.value.failed(['pages'])]).toEqual([[], true]);
});

it('keeps the newest read when an older one answers late', async () => {
    const data = hook((user: string) => useHomeData(user, needs, invites), 'ada');
    const older = last('/issues');
    act(() => void window.dispatchEvent(new Event('focus')));
    await last('/issues').answer({ issues: [{ number: 1, status: 'done' }] });
    await older.answer({ issues: [{ number: 1, status: 'open' }] });
    expect(data.value.issues).toEqual([{ number: 1, status: 'done' }]);

    // Nor does an older one that fails late, after a newer one worked.
    act(() => void window.dispatchEvent(new Event('focus')));
    const slow = last('/issues');
    act(() => void window.dispatchEvent(new Event('focus')));
    await last('/issues').answer({ issues: [{ number: 2 }] });
    await slow.answer({ error: 'x' }, 500);
    expect([data.value.issues, data.value.failed(['issues'])]).toEqual([[{ number: 2 }], false]);
});

it('doesn’t call invitations read after Rooms are turned off and on again', async () => {
    const rooms = hook((on: boolean) => useRoomInvites(on, 'workspace'), true as boolean);
    await last('/rooms/invites').answer([]);
    expect(rooms.value.loaded).toBe(true);
    rooms.render(false);
    rooms.render(true);
    expect([rooms.value.loaded, rooms.value.failed]).toEqual([false, false]);
});
