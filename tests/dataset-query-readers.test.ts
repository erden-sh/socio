/**
 * Query specs read for an agent or a socio (CB-452, build step 13a): a
 * socio reaches only its scratch dataset and the datasets granted to it,
 * within the person's own access, analytical tables included; a
 * connected agent reads as its person. Their runs are recorded as the
 * `agent` surface, with only the kind of asker.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { DatasetDetail } from '@socio/shared/data-types';
import type { DataQueryRun } from '@socio/shared/operations/operations-data-sources';

import { readerDetail } from '../src/server/dataspace/query-spec/run.js';
import { validateSpec } from '../src/server/dataspace/query-spec/validate.js';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const TABLE = (): SpecTable => ({
    name: 'payments',
    columns: [
        { name: 'id', type: 'INTEGER' },
        { name: 'amount', type: 'INTEGER' },
    ],
    rows: [
        { id: 1, amount: 120 },
        { id: 2, amount: 75 },
    ],
});

const runs: DataQueryRun[] = [];
let f: Awaited<ReturnType<typeof specFixture>>;
/** A dataset of Ana's that the socio has no grant on. */
let other: string;
beforeAll(async () => {
    f = await specFixture([TABLE()], { onQuery: (run) => void runs.push(run) });
    other = f.space.createDataset('u_ana', { name: 'Acme ledger' }).id;
    const grant = f.space.setGrant('u_ana', { dotId: f.socio.dotId, datasetId: other, access: 'write' });
    await f.space.write(f.socio, other, {
        op: 'create_table',
        input: { table: 'payments', columns: TABLE().columns },
    });
    await f.space.revokeGrant('u_ana', grant.id);
}, 60_000);
afterAll(() => f?.close());

const spec = (dataset: string) => ({
    spec: { source: { dataset, table: 'payments' }, measures: [{ name: 'gross', op: 'sum', field: 'amount' }] },
    fresh: true,
});

it('runs a socio’s spec on a dataset granted to it, and refuses one that isn’t', async () => {
    const socio = { ...f.socio, threadId: 't1' };
    expect(await f.runner.run(socio, spec(f.dataset.id))).toMatchObject({ rows: [{ values: { gross: 195 } }] });
    // Ana reads the other dataset; her socio doesn't.
    expect(await f.runner.run('u_ana', spec(other))).toMatchObject({ rows: [{ values: { gross: null } }] });
    await expect(f.runner.run(socio, spec(other))).rejects.toMatchObject({ status: 404 });
    expect(() => validateSpec(f.sources, socio, spec(other))).toThrow(expect.objectContaining({ status: 404 }));
    expect(validateSpec(f.sources, socio, spec(f.dataset.id))).toMatchObject({ ok: true });
    // A socio acting for another person reaches nothing of Ana's, granted or not.
    await expect(f.runner.run({ ...socio, userId: 'u_ben' }, spec(f.dataset.id))).rejects.toMatchObject({
        status: 404,
    });
    // Without the data space's socio check, a socio reads nothing.
    const { socioReach: _, ...plain } = f.sources;
    expect(() => validateSpec(plain, socio, spec(f.dataset.id))).toThrow(expect.objectContaining({ status: 404 }));
});

it('records a socio’s and a connected agent’s runs as the agent surface, by kind only', async () => {
    runs.length = 0;
    await f.runner.run('u_ana', spec(f.dataset.id), 'dashboard');
    await f.runner.run({ kind: 'user', userId: 'u_ana', agent: true }, spec(f.dataset.id), 'dashboard');
    await f.runner.run(f.socio, spec(f.dataset.id), 'dashboard');
    expect(runs.map((run) => [run.surface, run.asker])).toEqual([
        ['dashboard', 'person'],
        ['agent', 'person'],
        ['agent', 'socio'],
    ]);
    const recorded = JSON.stringify(runs);
    expect(recorded).not.toContain('u_ana');
    expect(recorded).not.toContain(f.socio.dotId);
});

it('gives a socio every table of a dataset it reaches, analytical ones too (CB-652)', () => {
    const detail = {
        dataset: { id: 'd1', name: 'Acme events' },
        tables: [
            { name: 'orders', columns: [] },
            { name: 'events', columns: [], kind: 'analytical' },
        ],
    } as unknown as DatasetDetail;
    const sources = { detailFor: () => detail, socioReach: () => {} };
    const names = (reader: Parameters<typeof readerDetail>[1]) =>
        readerDetail(sources, reader, 'd1').tables.map((t) => t.name);
    expect(names({ kind: 'user', userId: 'u_ana' })).toEqual(['orders', 'events']);
    expect(names({ kind: 'user', userId: 'u_ana', agent: true })).toEqual(['orders', 'events']);
    expect(names(f.socio)).toEqual(['orders', 'events']);
});
