import { expect, it, vi } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type BlockAnswer,
    type DashboardResponse,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import type { DashboardExplainBody, DashboardExplainResponse } from '@socio/shared/dashboards/explain';

import { createDashboardReader } from '../../src/sync/dashboard-reader';
import { createLiveDashboardSource, type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';

// What the phone asks to say how a figure is worked out, and what the answer does to the dashboard behind it.

const definition = {
    ...{ schema: 1, title: 'Acme', sources: { s: { dataset: 'd1', table: 'orders' } } },
    parameters: [
        {
            kind: 'choice',
            name: 'basis',
            label: 'Basis',
            choices: [
                { value: 'due', label: 'Due' },
                { value: 'paid', label: 'Paid' },
            ],
            default: 'due',
        },
    ],
    layout: { rows: [{ blocks: ['kpis'] }] },
    blocks: {
        kpis: {
            ...{ type: 'tiles', title: 'Figures', tiles: [{ measure: 'open', label: 'Open' }] },
            query: { source: 's', measures: [{ name: 'open', op: 'count' }] },
        },
    },
};
const unit = { unit: 'number' as const };
const signal = () => new AbortController().signal;

async function world(shown: number | null = 412) {
    /** What the server has now. */
    const now = {
        version: 1,
        value: shown,
        access: true,
        refuse: null as DashboardSourceError | null,
        gone: null as DashboardSourceError | null,
        /** What the next run's answer, as the server had it when asked, waits for. */
        hold: null as Promise<void> | null,
        /** Whether names can be asked for. */
        named: true,
        /** What else a figure's answer says. */
        more: {} as object,
    };
    const calls = {
        read: 0,
        run: [] as { fresh?: boolean }[],
        explain: [] as DashboardExplainBody[],
        names: [] as string[][],
    };
    const source = {
        read: async () => {
            calls.read += 1;
            if (now.gone) {
                throw now.gone;
            }
            const dashboard = { id: 'db1', title: 'Acme', spaceId: null, version: now.version, definition };
            return {
                status: 'fresh',
                tag: null,
                response: { schema: 1, dashboard, state: null } as unknown as DashboardResponse,
            };
        },
        run: async (_id: string, body: { fresh?: boolean; params: object }) => {
            calls.run.push(body);
            const result = {
                columns: [
                    { name: 'region', kind: 'text', role: 'group' },
                    { name: 'open', kind: 'number', role: 'measure' },
                ],
                rows: [
                    { values: { region: 'East', open: 12 } },
                    { values: { region: 'West', open: 400 } },
                    { values: { region: null, open: 0 }, other: true },
                ],
                totals: { open: now.value },
            };
            const kpis = now.access ? { status: 'ok', result } : { status: 'no_access', source: 's' };
            const answer = {
                ...{ schema: 1, version: now.version, params: body.params, timeZone: 'UTC', checks: [], at: 1 },
                blocks: { kpis: kpis as unknown as BlockAnswer },
            } as unknown as DashboardRunResponse;
            const { hold } = now;
            now.hold = null;
            await hold;
            return answer;
        },
        explain: async (_id: string, body: DashboardExplainBody) => {
            calls.explain.push(body);
            if (now.refuse) {
                throw now.refuse;
            }
            const answer = now.access
                ? { status: 'ok', value: now.value, reads: [], ...now.more }
                : { status: 'no_access', source: 's' };
            return { schema: 1, version: now.version, metric: { unit }, answer } as unknown as DashboardExplainResponse;
        },
        names: async (ids: string[]) => {
            calls.names.push(ids);
            if (!now.named) {
                throw new DashboardSourceError('offline', 'x');
            }
            return ids.includes('ada') ? { ada: 'Ada' } : {};
        },
        saveState: async () => {},
    } as unknown as DashboardSource;
    const reader = createDashboardReader({ source, copies: null, id: 'db1' });
    await reader.open();
    /** Once what an answer set off is done. */
    const settled = async () => {
        do {
            await new Promise((done) => setTimeout(done, 0));
        } while (reader.state().reading);
    };
    return { now, calls, reader, settled };
}

it('asks with the settings that show, and leaves the dashboard alone while the figure is the same', async () => {
    const { calls, reader, settled } = await world();
    const answer = await reader.explain('kpis', 'open', signal());
    await settled();
    expect(answer).toMatchObject({ status: 'ready', changed: false });
    expect(calls.explain).toEqual([{ block: 'kpis', metric: 'open', params: { basis: 'due' }, at: 1 }]);
    expect([calls.read, calls.run.length]).toEqual([1, 1]);
});

it('reads the figures again, past the server’s cache, when that figure is another by now', async () => {
    const { now, calls, reader, settled } = await world();
    now.value = 415;
    expect(await reader.explain('kpis', 'open', signal())).toMatchObject({ status: 'ready', changed: true });
    await settled();
    expect(calls.run).toMatchObject([{}, { fresh: true, params: { basis: 'due' } }]);
    expect(reader.state().run!.blocks.kpis).toMatchObject({ result: { totals: { open: 415 } } });
});

it('asks about one row, compares it with that row’s own figure, and reads the figures again once it is gone', async () => {
    const { now, calls, reader, settled } = await world();
    const west = { key: '["West"]', column: 'region' };
    now.value = 400;
    expect(await reader.explain('kpis', 'open', signal(), west)).toMatchObject({ status: 'ready', changed: false });
    expect(calls.explain).toMatchObject([{ block: 'kpis', metric: 'open', row: '["West"]' }]);
    now.value = 401;
    expect(await reader.explain('kpis', 'open', signal(), west)).toMatchObject({ status: 'ready', changed: true });
    await settled();
    expect([calls.read, calls.run.length]).toEqual([1, 2]);
    now.refuse = new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.rowNotFound);
    expect(await reader.explain('kpis', 'open', signal(), west)).toMatchObject({ status: 'failed' });
    await settled();
    expect([calls.read, calls.run.length]).toEqual([1, 3]);
    expect(reader.state().refused).toBeNull();
});

it('takes a figure off the screen once its data isn’t the person’s any more', async () => {
    const { now, reader, settled } = await world();
    now.access = false;
    await reader.explain('kpis', 'open', signal());
    await settled();
    expect(reader.state().run!.blocks.kpis).toMatchObject({ status: 'no_access' });
});

it.each([
    ['another figure', { value: 415 }, { result: { totals: { open: 415 } } }],
    ['no access', { access: false }, { status: 'no_access' }],
])('replaces a run that was answered before the change: %s', async (_, change, kpis) => {
    const { now, calls, reader, settled } = await world();
    let release = () => {};
    now.hold = new Promise((done) => (release = done));
    // The person's choice is out, its answer from before the change still on its way.
    reader.choose('basis', 'paid');
    await vi.waitFor(() => expect(calls.run).toHaveLength(2));
    Object.assign(now, change);
    await reader.explain('kpis', 'open', signal());
    release();
    await settled();
    expect(calls.run.slice(1)).toMatchObject([
        { params: { basis: 'paid' } },
        { params: { basis: 'paid' }, fresh: true },
    ]);
    expect(reader.state()).toMatchObject({ running: false, params: { basis: 'paid' }, run: { blocks: { kpis } } });
});

it('loads a version saved since, once', async () => {
    const { now, calls, reader, settled } = await world();
    now.version = 2;
    now.value = 9;
    expect(await reader.explain('kpis', 'open', signal())).toMatchObject({ status: 'ready', changed: false });
    await settled();
    expect(reader.state().run!.version).toBe(2);
    expect([calls.read, calls.run.length]).toEqual([2, 2]);
});

it('loses the dashboard only when reading it says so, not with a figure that is refused', async () => {
    const { now, reader, settled } = await world();
    // A server without metrics, or from before it could say, answers as if nothing were there.
    now.refuse = new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.flagsUnavailable);
    expect(await reader.explain('kpis', 'open', signal())).toMatchObject({ status: 'failed' });
    await settled();
    expect(reader.state()).toMatchObject({ refused: null, run: { version: 1 } });
    now.gone = new DashboardSourceError('refused', 'gone', 404, DASHBOARD_ROUTE_CODES.notFound);
    await reader.explain('kpis', 'open', signal());
    await settled();
    expect(reader.state()).toMatchObject({ refused: { code: DASHBOARD_ROUTE_CODES.notFound }, run: null });
});

it('drops an answer to a sheet that closed', async () => {
    const { now, calls, reader, settled } = await world();
    const closed = new AbortController();
    now.value = 1;
    const answer = reader.explain('kpis', 'open', closed.signal);
    closed.abort();
    expect(await answer).toEqual({ status: 'dropped' });
    await settled();
    expect(calls.run).toHaveLength(1);
});

it('asks for each name once', async () => {
    const { now, calls, reader } = await world();
    // Two at once share what both ask for, and each gets every name of its own.
    const both = Promise.all([reader.names(['ada', 'ada', 'gone']), reader.names(['gone', 'bob', 'ada'])]);
    expect(await both).toEqual([{ ada: 'Ada' }, { ada: 'Ada' }]);
    // One the server knows no name of isn't asked for again.
    await reader.names(['ada', 'gone']);
    expect(calls.names).toEqual([['ada', 'gone'], ['bob']]);
    // One that got no answer is.
    now.named = false;
    await reader.names(['eve']);
    now.named = true;
    await reader.names(['eve']);
    expect(calls.names.slice(2)).toEqual([['eve'], ['eve']]);
});

it('asks the server for a balance’s past figures with their days, and for people by id', async () => {
    const asked: [string, unknown][] = [];
    const fetch = async (path: string, init: { json: unknown }) => {
        asked.push([path, init.json]);
        const body = path.endsWith('lookup')
            ? { schema: 1, users: { ada: { id: 'ada', name: 'Ada', avatar: '', kind: 'person', active: true } } }
            : { schema: 1, version: 1, metric: null, answer: { status: 'no_access', source: 's' } };
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    };
    const source = createLiveDashboardSource({ fetch: fetch as never });
    await source.explain('db 1', { block: 'b', metric: 'open' });
    expect(await source.names(['ada'])).toEqual({ ada: 'Ada' });
    expect(asked).toEqual([
        ['/api/dashboards/db%201/explain?levels=dated', { block: 'b', metric: 'open' }],
        ['/api/people/lookup', { schema: expect.any(Number), ids: ['ada'] }],
    ]);
});

it.each(['explain', 'detail'] as const)(
    'asks an older server, which refuses `at`, once more without it (%s)',
    async (what) => {
        const asked: { at?: number }[] = [];
        let refuse: { status: number; code: string } | null = { status: 400, code: DASHBOARD_ROUTE_CODES.badRequest };
        const fetch = async (_path: string, init: { json: { at?: number } }) => {
            asked.push(init.json);
            const refused = refuse !== null && init.json.at !== undefined;
            const body = refused
                ? { error: 'x', code: refuse!.code }
                : { schema: 1, version: 1, metric: null, answer: { status: 'no_access', source: 's' } };
            const headers = { 'content-type': 'application/json' };
            return new Response(JSON.stringify(body), { status: refused ? refuse!.status : 200, headers });
        };
        const source = createLiveDashboardSource({ fetch: fetch as never });
        const ask = () =>
            what === 'explain'
                ? source.explain('db1', { block: 'b', metric: 'open', at: 5 })
                : source.detail('db1', { block: 'b', row: 'West', at: 5 });
        expect(await ask()).toMatchObject({ version: 1 });
        expect(asked.map(({ at }) => at)).toEqual([5, undefined]);
        // Any other refusal stands: figures of now would pass for those on the screen.
        refuse = { status: 409, code: DASHBOARD_ROUTE_CODES.drawnTooLongAgo };
        await expect(ask()).rejects.toMatchObject({ code: DASHBOARD_ROUTE_CODES.drawnTooLongAgo });
        expect(asked).toHaveLength(3);
    },
);

it('leaves the dashboard as it is for a balance recorded that night, and for figures too old to say', async () => {
    const { now, calls, reader, settled } = await world();
    const recorded = { day: '2026-12-29', takenAt: 1, timeZone: 'UTC' };
    const range = { from: '2026-12-01', to: '2026-12-29', partial: true };
    now.more = { range, reads: [{ recorded, value: 415 }] };
    now.value = 415;
    expect(await reader.explain('kpis', 'open', signal())).toMatchObject({ status: 'ready', changed: true });
    await settled();
    now.refuse = new DashboardSourceError('refused', 'old', 409, DASHBOARD_ROUTE_CODES.drawnTooLongAgo);
    expect(await reader.explain('kpis', 'open', signal())).toMatchObject({ status: 'failed', at: 1 });
    await settled();
    expect([calls.read, calls.run.length]).toEqual([1, 1]);
    // The dates are over: its record changed, and the dashboard would show it.
    Object.assign(now, { refuse: null, more: { ...now.more, range: { ...range, partial: false } } });
    await reader.explain('kpis', 'open', signal());
    await settled();
    expect([calls.read, calls.run.length]).toEqual([1, 2]);
});
