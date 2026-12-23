/**
 * A socio reads analytical tables' rows through query specs and lists
 * their views (no view reads analytical rows yet, for anyone) (CB-652),
 * with exactly the reach it has to the dataset's other tables: a dataset
 * granted to it (or its scratch dataset) that its person may read too.
 * The DuckDB SQL route (`analyticsQuery`) stays closed to socios, its
 * SQLite SQL points to `preview_query`, and the analytical limits that
 * hold for people hold for it.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';

import { SpecRunner } from '../src/server/dataspace/query-spec/run.js';
import { describeSource, readerSources } from '../src/server/dataspace/query-spec/sources.js';
import { validateSpec } from '../src/server/dataspace/query-spec/validate.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const TABLE = (): SpecTable => ({
    name: 'events',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'amount', type: 'INTEGER' },
    ],
    rows: [
        { id: 1, amount: 120 },
        { id: 2, amount: 75 },
    ],
});

let f: Awaited<ReturnType<typeof specFixture>>;
let grantId: string;
beforeAll(async () => {
    f = await specFixture([TABLE()], {}, {}, { engine: 'duckdb' });
    // Ana administers the workspace dataset and grants it to her socio, to read.
    grantId = f.space.setGrant('u_ana', { dotId: f.socio.dotId, datasetId: f.dataset.id, access: 'read' }).id;
}, 60_000);
afterAll(() => f?.close());

const socio = () => ({ ...f.socio, threadId: 't1' });
const spec = () => ({
    spec: {
        source: { dataset: f.dataset.id, table: 'events' },
        measures: [{ name: 'gross', op: 'sum', field: 'amount' }],
    },
    fresh: true,
});

it('shows a granted dataset’s analytical table to its socio, and runs its specs on it', async () => {
    const described = describeSource(f.space, socio(), f.dataset.id);
    expect(described.tables.map((t) => [t.name, t.analytical])).toEqual([['events', true]]);
    expect(readerSources(f.space, socio()).map((s) => s.id)).toContain(f.dataset.id);
    expect(validateSpec(f.sources, socio(), spec())).toMatchObject({ ok: true });
    const answer = await f.runner.run(socio(), spec());
    expect(answer).toMatchObject({ engine: 'duckdb', rows: [{ values: { gross: 195 } }] });
    // A view over it: the socio lists its views as the person does.
    const views = f.space.tableViews.list(socio(), f.dataset.id, 'events', 1);
    expect(views.table).toMatchObject({ name: 'events', analytical: true });
});

it('records the socio’s analytical read as its own', async () => {
    await f.runner.run(socio(), spec());
    const audit = f.space['db']
        .prepare(
            "SELECT actorKind AS kind, dotId AS dot FROM data_audit WHERE action = 'analytics_query' ORDER BY createdAt DESC, rowid DESC LIMIT 1",
        )
        .get() as { kind: string; dot: string | null } | undefined;
    expect(audit).toMatchObject({ kind: 'dot', dot: f.socio.dotId });
});

it('keeps the analytical per-viewer rate for a socio', async () => {
    const runner = new SpecRunner(f.sources, { perMinute: 100_000, analyticalPerMinute: 1 });
    await runner.run(socio(), spec());
    await expect(runner.run(socio(), spec())).rejects.toMatchObject({
        status: 429,
        code: 'dataspace.query_rate_limited',
    });
});

it('keeps the DuckDB SQL route closed to a socio, and points its SQL to preview_query', async () => {
    await expect(f.space.analyticsQuery(socio(), f.dataset.id, 'SELECT count(*) FROM events')).rejects.toMatchObject({
        status: 403,
        code: 'dataspace.analytics_plugins_only',
    });
    await expect(f.space.query(socio(), f.dataset.id, 'SELECT count(*) FROM events')).rejects.toMatchObject({
        status: 400,
        code: 'dataspace.query_analytical_table_spec',
        message: expect.stringContaining('preview_query'),
    });
    // A person's SQL still points to the DuckDB route.
    await expect(
        f.space.query({ kind: 'user', userId: 'u_ana' }, f.dataset.id, 'SELECT count(*) FROM events'),
    ).rejects.toMatchObject({ code: 'dataspace.query_analytical_table' });
});

it('gives a socio acting for a person who can’t read the dataset nothing', async () => {
    // Ben reads no Space the workspace dataset is in, and manages nothing.
    const forBen = { ...socio(), userId: 'u_ben' };
    expect(() => describeSource(f.space, forBen, f.dataset.id)).toThrow(expect.objectContaining({ status: 404 }));
    expect(readerSources(f.space, forBen).map((s) => s.id)).not.toContain(f.dataset.id);
    await expect(f.runner.run(forBen, spec())).rejects.toMatchObject({ status: 404 });
    expect(() => f.space.tableViews.list(forBen, f.dataset.id, 'events', 1)).toThrow(
        expect.objectContaining({ status: 404 }),
    );
    // The data space checks it at the query too, not only the runner.
    await expect(
        f.space.specAnalyticsQuery(forBen, f.dataset.id, 'SELECT count(*) AS n FROM events', []),
    ).rejects.toMatchObject({ status: 404 });
});

it('gives a socio without a grant the same 404 as for any other table', async () => {
    await f.space.revokeGrant('u_ana', grantId);
    expect(() => describeSource(f.space, socio(), f.dataset.id)).toThrow(expect.objectContaining({ status: 404 }));
    expect(readerSources(f.space, socio()).map((s) => s.id)).not.toContain(f.dataset.id);
    expect(() => validateSpec(f.sources, socio(), spec())).toThrow(expect.objectContaining({ status: 404 }));
    await expect(f.runner.run(socio(), spec())).rejects.toMatchObject({ status: 404 });
    expect(() => f.space.tableViews.list(socio(), f.dataset.id, 'events', 1)).toThrow(
        expect.objectContaining({ status: 404 }),
    );
    await expect(
        f.space.specAnalyticsQuery(socio(), f.dataset.id, 'SELECT count(*) AS n FROM events', []),
    ).rejects.toMatchObject({ status: 404 });
    // Its person still reads it.
    expect(await f.runner.run('u_ana', spec())).toMatchObject({ rows: [{ values: { gross: 195 } }] });
});
