// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { useResource, type Resource } from '../src/shell/home-now/surface/use-resource';

// What a block on Home shows of one page, chat or Space (socio-196).
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const workspace = { user: { id: 'ada' } };
vi.mock('../src/shell/shell-context', () => ({ useShell: () => ({ workspace }) }));

it('drops what was read as soon as any read is refused, whatever is still on its way', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const asked: ((status: number) => Promise<void>)[] = [];
    vi.stubGlobal(
        'fetch',
        () =>
            new Promise<Response>((resolve) =>
                asked.push((status) =>
                    act(async () => {
                        resolve(new Response(JSON.stringify({ title: 'Plan' }), { status }));
                        await new Promise((done) => setTimeout(done, 0));
                    }),
                ),
            ),
    );
    let seen!: Resource<unknown>;
    function Probe() {
        seen = useResource('/pages/one', true);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    await asked[0]!(200);
    expect(seen.status).toBe('ready');

    for (const late of [200, 500]) {
        act(() => void window.dispatchEvent(new Event('focus')));
        const first = asked.at(-1)!;
        act(() => void window.dispatchEvent(new Event('focus')));
        const second = asked.at(-1)!;
        await first(404);
        expect([seen.status, seen.value]).toEqual(['gone', undefined]);
        await second(late);
        expect([seen.status, seen.value]).toEqual(['gone', undefined]);
        // A read asked for afterwards may bring it back.
        act(() => void window.dispatchEvent(new Event('focus')));
        await asked.at(-1)!(200);
        expect(seen.status).toBe('ready');

        // The same when the newer read answered before the refusal arrived.
        act(() => void window.dispatchEvent(new Event('focus')));
        const older = asked.at(-1)!;
        act(() => void window.dispatchEvent(new Event('focus')));
        await asked.at(-1)!(late);
        await older(404);
        expect([seen.status, seen.value]).toEqual(['gone', undefined]);
        act(() => void window.dispatchEvent(new Event('focus')));
        await asked.at(-1)!(200);
        expect(seen.status).toBe('ready');
    }
    act(() => root.unmount());
    vi.unstubAllGlobals();
});
