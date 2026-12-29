import { afterEach, expect, it } from 'vitest';

import { defaultHomeLayout } from '@socio/shared/home/layout';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import { closeHomeApps, homeApp, json } from './helpers/home-app.js';

// Where a Home layout is kept (socio-196): PUT /api/home/layout.
afterEach(closeHomeApps);

it('saves a Home layout through one checked write, over the revision it was made from', async () => {
    const { as } = await homeApp();
    const alice = await as('alice');
    const bob = await as('bob');
    const layout = {
        ...defaultHomeLayout(),
        canvas: [{ id: 'ask', x: 4, y: 2, w: 300, h: 100 }],
    };
    const save = (who: typeof alice, expectedRevision: number, body: unknown = layout) =>
        who('/home/layout', 'PUT', { expectedRevision, layout: body });
    const home = async (who: typeof alice) => (await json<UserPreferences>(who('/preferences'))).home;

    // Looking at it saves nothing.
    expect(await home(alice)).toBeUndefined();

    expect((await save(alice, 0)).status).toBe(200);
    expect(await home(alice)).toEqual({ revision: 1, layout });
    // Someone else's is their own.
    expect(await home(bob)).toBeUndefined();

    // A second tab that still has the old one can't overwrite it.
    const stale = await save(alice, 0);
    expect(stale.status).toBe(409);
    expect((await json<{ code: string }>(stale)).code).toBe('workspace.home_layout_conflict');

    // The canvas placements come back after a save that only moved the columns.
    const moved = { ...layout, boxed: layout.boxed.toReversed() };
    expect((await save(alice, 1, moved)).status).toBe(200);
    expect((await home(alice))?.layout?.canvas).toEqual(layout.canvas);

    for (const bad of [
        { ...layout, version: 2 },
        { ...layout, extra: true },
        { ...layout, widgets: [...layout.widgets, { id: 'ask', type: 'ask' }] },
        { ...layout, boxed: [{ id: 'nobody', span: 6 }] },
        { ...layout, widgets: [{ id: 'ask', type: 'ask', config: { title: 'Secret' } }], boxed: [], canvas: null },
        {
            ...layout,
            widgets: [{ id: 'go', type: 'shortcuts', config: { items: [{ id: 'app:board' }] } }],
            boxed: [],
            canvas: null,
        },
    ]) {
        expect((await save(alice, 2, bad)).status).toBe(400);
    }
    // The preferences route is no second way in.
    expect((await alice('/preferences', 'PATCH', { home: { revision: 9, layout } })).status).toBe(400);
    expect((await home(alice))?.revision).toBe(2);
});

it('checks a widget’s settings and one ask box, goes back to the default, and never writes over a newer version', async () => {
    const { as, workspace } = await homeApp();
    const alice = await as('alice');
    const save = (expectedRevision: number, layout: unknown) =>
        alice('/home/layout', 'PUT', { expectedRevision, layout });
    const home = async () => (await json<UserPreferences>(alice('/preferences'))).home;
    const base = defaultHomeLayout();
    const withConfig = (type: string, config: Record<string, unknown>) => ({
        ...base,
        widgets: base.widgets.map((widget) => (widget.type === type ? { ...widget, config } : widget)),
    });

    for (const [type, config] of [
        // A list's rows are its height on the page, not a setting.
        ['waiting', { count: 3 }],
        ['shortcuts', { count: 13 }],
        ['shortcuts', { count: 2.5 }],
    ] as const) {
        expect((await save(0, withConfig(type, config))).status).toBe(400);
    }
    const linked = (url: string) => ({
        ...base,
        widgets: [...base.widgets, { id: 'link-a', type: 'link', config: { url, title: '' } }],
    });
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/hosts', 'ftp://example.com']) {
        expect((await save(0, linked(url))).status).toBe(400);
    }
    // A widget can't run past the last column.
    const wide = { ...base, boxed: [{ id: 'ask', x: 11, span: 12 }] };
    expect((await save(0, wide)).status).toBe(400);
    const twice = { ...base, widgets: [...base.widgets, { id: 'ask-2', type: 'ask' }] };
    expect((await save(0, twice)).status).toBe(400);
    expect((await save(0, withConfig('shortcuts', { count: 12 }))).status).toBe(200);

    // Reset: no document, and the count of saves goes on, so an older tab can't write over it.
    expect((await save(1, null)).status).toBe(200);
    expect(await home()).toEqual({ revision: 2, layout: null });
    expect((await save(0, base)).status).toBe(409);
    expect((await save(1, base)).status).toBe(409);

    workspace.setPreferences('alice', { home: { revision: 3, layout: { ...base, version: 2 as never } } });
    for (const layout of [base, null]) {
        const refused = await save(3, layout);
        expect(refused.status).toBe(409);
        expect((await json<{ code: string }>(refused)).code).toBe('workspace.home_layout_newer');
    }
    expect((await home())?.layout?.version).toBe(2);
});
