/**
 * Dashboards' admission (CB-452): a check of a definition runs a bounded
 * number of specs, a person asks a bounded number of checks a minute, and
 * a parameter change reruns only the blocks whose query changed: the others
 * answer from the spec cache without a query.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';

import { sqliteData } from '@socio/data/open';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { SqliteDashboards } from '../src/server/dashboards/infra/sqlite/dashboards.js';
import { Dashboards } from '../src/server/dashboards/service.js';
import { DataSpecs } from '../src/server/dataspace/contract.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'cb-dashboard-admission-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-admission',
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            featureFlags: { dashboards: true },
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const data = platform.data;
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    const made = data.createDataset('alice', { name: 'Acme sales' });
    data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
    await data.write(socio, made.id, {
        op: 'create_table',
        input: {
            table: 'payments',
            columns: [
                { name: 'id', type: 'TEXT', primaryKey: true },
                { name: 'amount', type: 'REAL' },
                { name: 'kind', type: 'TEXT' },
            ],
        },
    });
    await data.write(socio, made.id, {
        op: 'insert',
        table: 'payments',
        rows: [
            { id: 'p1', amount: 5, kind: 'card' },
            { id: 'p2', amount: 7, kind: 'cash' },
        ],
    });
    const real = Context.get(edge.services, DataSpecs);
    const counts = { validate: 0, run: 0 };
    /** Every spec the service asked to validate, as JSON. */
    const validated: string[] = [];
    const specs = {
        ...real,
        validate: (...args: Parameters<typeof real.validate>) => {
            counts.validate++;
            validated.push(JSON.stringify(args[1].spec));
            return real.validate(...args);
        },
    };
    const service = new Dashboards({
        repo: new SqliteDashboards(sqliteData(workspace.db)),
        spaces: {
            spaces: () => workspace.spaces(),
            readsSpace: () => true,
            editsSpace: () => true,
            socioReads: () => false,
        },
        specs,
        workspaceTimeZone: () => 'UTC',
    });
    return { service, counts, validated, dataset: made.id, data };
}

/** `blocks` tiles, each its own measure, filtered by one choice switch of eight values. */
const wide = (dataset: string, blocks: number, choices: number) => ({
    schema: 1,
    title: 'Wide',
    sources: { payments: { dataset, table: 'payments' } },
    parameters: [
        {
            name: 'kind',
            label: 'Kind',
            kind: 'choice',
            choices: Array.from({ length: choices }, (_, i) => ({ value: `k${i}`, label: `K${i}` })),
            default: 'k0',
        },
    ],
    layout: {
        rows: Array.from({ length: Math.ceil(blocks / 4) }, (_, r) => ({
            blocks: Array.from({ length: 4 }, (_, c) => `b${r * 4 + c}`).filter((n) => Number(n.slice(1)) < blocks),
        })),
    },
    blocks: Object.fromEntries(
        Array.from({ length: blocks }, (_, i) => [
            `b${i}`,
            {
                type: 'tiles',
                title: `Block ${i}`,
                query: {
                    source: 'payments',
                    filter: { field: 'kind', op: 'is', value: { $param: 'kind' } },
                    measures: [{ name: `m${i}`, op: 'sum', field: 'amount' }],
                },
                tiles: [{ measure: `m${i}`, label: 'Total' }],
            },
        ]),
    ),
});

it('caps the specs one check runs, and says so', async () => {
    const f = await fixture();
    const answer = await f.service.validate('alice', wide(f.dataset, 40, 8));
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((p) => p.message).join('\n')).toContain(
        `more than ${DASHBOARD_LIMITS.liveChecks} different queries`,
    );
    expect(f.counts.validate).toBeLessThanOrEqual(DASHBOARD_LIMITS.liveChecks);
    // A definition inside the cap is checked as it was.
    f.counts.validate = 0;
    expect(await f.service.validate('alice', wide(f.dataset, 10, 8))).toEqual({ ok: true, problems: [] });
    expect(f.counts.validate).toBe(80);
});

it('rate-limits the checks a person asks', async () => {
    const f = await fixture();
    const small = wide(f.dataset, 1, 2);
    for (let i = 0; i < DASHBOARD_LIMITS.validationsPerMinute; i++) {
        expect((await f.service.validate('alice', small)).ok).toBe(true);
    }
    await expect(f.service.validate('alice', small)).rejects.toThrow(/Too many dashboard checks/);
    // Another person has their own.
    expect((await f.service.validate('bob', small)).problems.length).toBeGreaterThanOrEqual(0);
});

it('reruns only the blocks a parameter change touches: the others answer from the spec cache', async () => {
    const f = await fixture();
    const def = wide(f.dataset, 6, 2);
    // Half the blocks don't use the switch.
    for (const name of ['b3', 'b4', 'b5']) {
        delete (def.blocks[name]!.query as { filter?: unknown }).filter;
    }
    const { dashboard } = await f.service.create('alice', { definition: def });
    const queries = vi.spyOn(f.data, 'query');
    const first = await f.service.run('alice', dashboard.id, { params: { kind: 'k0' } });
    expect(Object.values(first.blocks).every((b) => b.status === 'ok')).toBe(true);
    expect(queries).toHaveBeenCalledTimes(6);
    queries.mockClear();
    const second = await f.service.run('alice', dashboard.id, { params: { kind: 'k1' } });
    expect(Object.values(second.blocks).every((b) => b.status === 'ok')).toBe(true);
    // Three blocks changed their filter: three queries, not six.
    expect(queries).toHaveBeenCalledTimes(3);
});

it('counts the specs of an unreadable source to the cap, and checks each once', async () => {
    const f = await fixture();
    // Bob can't read Alice's dataset: every check of it is refused, and none may escape the cap.
    const answer = await f.service.validate('bob', wide(f.dataset, 40, 8));
    expect(f.counts.validate).toBeLessThanOrEqual(DASHBOARD_LIMITS.liveChecks);
    expect(answer.problems).toContainEqual(
        expect.objectContaining({ code: 'dashboards.check_limit', params: { max: DASHBOARD_LIMITS.liveChecks } }),
    );
    // A small definition on the same source is checked once per spec, and says the source is unreadable.
    f.counts.validate = 0;
    const small = await f.service.validate('bob', wide(f.dataset, 1, 2));
    expect(f.counts.validate).toBe(2);
    expect(small.problems.map((p) => p.message).join()).toContain('can’t read the source');
});

/** `tables` tables, each grouped by its own segment of `rules` rules and opening to a detail: probes are checks too. */
const segmented = (dataset: string, tables: number, rules: number, choices: number) => ({
    ...wide(dataset, 1, choices),
    layout: { rows: Array.from({ length: tables }, (_, i) => ({ blocks: [`t${i}`] })) },
    blocks: Object.fromEntries(
        Array.from({ length: tables }, (_, i) => [
            `t${i}`,
            {
                type: 'table',
                title: `Table ${i}`,
                query: {
                    source: 'payments',
                    filter: { field: 'kind', op: 'is', value: { $param: 'kind' } },
                    groupBy: [{ segment: `s${i}` }],
                    segments: {
                        name: `s${i}`,
                        rules: Array.from({ length: rules }, (_, r) => ({
                            label: `R${r}`,
                            when: { field: 'amount', op: 'gt', value: r + i * 100 },
                        })),
                        other: 'Rest',
                    },
                    measures: [{ name: 'total', op: 'sum', field: 'amount' }],
                },
                label: { column: `s${i}`, label: 'Size' },
                columns: [{ column: 'total', label: 'Total' }],
                detail: { query: { source: 'payments', groupBy: [{ field: 'id' }] } },
            },
        ]),
    ),
});

it('counts the probes of table details to the cap: segment rules and switches together', async () => {
    const f = await fixture();
    // Five tables of 50 rules: the rules alone are 250 distinct checks.
    const answer = await f.service.validate('alice', segmented(f.dataset, 5, 50, 2));
    expect(answer.ok).toBe(false);
    expect(answer.problems).toContainEqual(
        expect.objectContaining({ code: 'dashboards.check_limit', params: { max: DASHBOARD_LIMITS.liveChecks } }),
    );
    expect(f.counts.validate).toBeLessThanOrEqual(DASHBOARD_LIMITS.liveChecks);
    // Inside the cap, every probe is checked once, however many switch values repeat it.
    f.counts.validate = 0;
    f.validated.length = 0;
    expect(await f.service.validate('alice', segmented(f.dataset, 2, 10, 4))).toEqual({ ok: true, problems: [] });
    // Per table: its query at each of 4 switch values and one probe per rule (the same at every value); the one detail both tables share.
    expect(f.counts.validate).toBe(2 * (4 + 10) + 1);
    expect(new Set(f.validated).size).toBe(f.validated.length);
});
