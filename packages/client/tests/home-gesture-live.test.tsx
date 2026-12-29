// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { defaultHomeLayout, type HomeLayout, type StoredHomeLayout } from '@socio/shared/home/layout';

import { useLayoutDoc } from '../src/shell/home-now/surface/model';

// A gesture that ends after the page changed under it (socio-196).
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const without = (layout: HomeLayout, id: string): HomeLayout => ({
    ...layout,
    widgets: layout.widgets.filter((widget) => widget.id !== id),
    boxed: layout.boxed.filter((item) => item.id !== id),
});

it('keeps what changed elsewhere while a block was held', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const saved: HomeLayout[] = [];
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
        const sent = JSON.parse(init!.body as string) as { expectedRevision: number; layout: HomeLayout };
        saved.push(sent.layout);
        return new Response(JSON.stringify({ revision: sent.expectedRevision + 1, layout: sent.layout }));
    });
    let seen!: ReturnType<typeof useLayoutDoc>;
    function Probe({ stored }: { stored: StoredHomeLayout }) {
        seen = useLayoutDoc(stored, () => {});
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const start = defaultHomeLayout();
    await act(async () => root.render(<Probe stored={{ revision: 1, layout: start }} />));
    // The gesture begins here; another tab removes a block before the release.
    const held = seen.stored;
    await act(async () => root.render(<Probe stored={{ revision: 2, layout: without(start, 'resume') }} />));
    const taller = {
        ...start,
        boxed: start.boxed.map((item) => (item.id === 'waiting' ? { ...item, height: 40 } : item)),
    };
    await act(async () => {
        seen.commit(taller, 'Taller', start, ['waiting'], [], held);
        await new Promise((done) => setTimeout(done, 0));
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.widgets.map((widget) => widget.id)).not.toContain('resume');
    expect(saved[0]!.boxed.find((item) => item.id === 'waiting')!.height).toBe(40);
    act(() => root.unmount());
    vi.unstubAllGlobals();
});
