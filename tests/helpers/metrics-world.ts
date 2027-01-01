// Metrics over a real runtime: Alice's two datasets (one shared with Bob, both
// with declared currencies), her socio, a connected agent, and the metrics the
// tests define over them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from 'effect';
import { expect } from 'vitest';

import { sqliteData } from '@socio/data/open';
import type { MetricPin } from '@socio/shared/metrics/api';
import type { MetricDefinition } from '@socio/shared/metrics/definition';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { DEFAULT_MOCK_USERS } from '../../src/server/auth/config.js';
import { DataSpecs, type DataColumnInput, type DataWriter } from '../../src/server/dataspace/contract.js';
import type { ErdenChecksShape } from '../../src/server/erden/contract.js';
import { liveProblems } from '../../src/server/metrics/checks.js';
import { MetricUses, type MetricDashboardsShape, type PublishPin } from '../../src/server/metrics/contract.js';
import { formulaKey } from '../../src/server/metrics/formula.js';
import { SqliteMetrics } from '../../src/server/metrics/infra/sqlite/metrics.js';
import { SqliteMetricSamples } from '../../src/server/metrics/infra/sqlite/samples.js';
import { Metrics } from '../../src/server/metrics/service.js';

import { makeTestRuntime } from './test-runtime.js';

export const METRIC_COLUMNS: DataColumnInput[] = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'amount_cents', type: 'INTEGER' },
    { name: 'tax_cents', type: 'INTEGER' },
    { name: 'raw', type: 'INTEGER' },
    { name: 'kind', type: 'TEXT' },
    { name: 'region', type: 'TEXT' },
    { name: 'is_test', type: 'BOOLEAN' },
    { name: 'paid_on', type: 'DATETIME' },
    { name: 'made_on', type: 'DATETIME' },
];

export async function metricsWorld(
    cleanup: Array<() => unknown>,
    rows: Array<Record<string, unknown>> = [],
    featureFlags?: Record<string, boolean>,
    /** Narrower limits of the data space, such as the rows read at once. */
    limits: { queryMaxRows?: number } = {},
) {
    const dir = mkdtempSync(join(tmpdir(), 'metrics-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { workspace, platform, edge, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: 'secret-0123456789abcdef-metrics',
            data: { userDataDir: dir, limits },
            ...(featureFlags ? { deploymentKind: 'internal' as const, featureFlags } : {}),
        },
    });
    cleanup.push(dispose);
    for (const user of DEFAULT_MOCK_USERS) {
        workspace.recordUser(user);
    }
    const { data } = platform;
    const dot = workspace.dots()[0]!;
    const asSocio = { kind: 'dot' as const, userId: 'alice', dotId: dot.id };
    /** What Alice says a column holds; `baseVersion` counts how often she said it before. */
    const declare = async (id: string, column: string, setting: Record<string, unknown>, baseVersion = 0) => {
        const saved = await data.saveFieldSetting('alice', id, 'payments', column, {
            schema: 1,
            ...setting,
            baseVersion,
        });
        expect(saved).toMatchObject({ ok: true });
    };
    const dataset = async (name: string, keepGrant: boolean) => {
        const made = data.createDataset('alice', { name });
        const grant = data.setGrant('alice', { dotId: dot.id, datasetId: made.id, access: 'write' });
        await data.write(asSocio, made.id, {
            op: 'create_table',
            input: { table: 'payments', columns: [...METRIC_COLUMNS] },
        });
        if (rows.length) {
            await data.write(asSocio, made.id, { op: 'insert', table: 'payments', rows });
        }
        for (const [column, currency] of [
            ['amount_cents', 'USD'],
            ['tax_cents', 'EUR'],
        ]) {
            await declare(made.id, column!, { kind: 'currency', settings: { currency, minorUnits: true } });
        }
        if (!keepGrant) {
            await data.revokeGrant('alice', grant.id);
        }
        return made.id;
    };
    const sales = await dataset('Acme sales', true);
    const ledger = await dataset('Acme ledger', false);
    /** Whether Alice shares a dataset with the Space Bob is in. */
    const share = (id: string, shared = true) =>
        data.updateDataset('alice', id, { sharedSpaceId: shared ? dot.spaceId! : null });
    await share(sales);
    /** The versions a dashboard Bob can open uses (slice 9's port). */
    const onBobsDashboard: MetricPin[] = [];
    /** What finds the draft dashboards that use a metric, once a test has dashboards. */
    const draftDashboards: {
        of?: MetricDashboardsShape['drafts'];
        forget?: MetricDashboardsShape['forget'];
        keepLabels?: MetricDashboardsShape['keepLabels'];
    } = {};
    const repo = new SqliteMetrics(sqliteData(workspace.db));
    const live = Context.get(edge.services, DataSpecs);
    /** Who has left the workspace, and who is an admin of it. */
    const left = new Set<string>();
    const admins = new Set<string>();
    const audited: unknown[] = [];
    const specs = { ...live, activePeople: () => live.activePeople().filter((id) => !left.has(id)) };
    const samples = new SqliteMetricSamples(sqliteData(workspace.db));
    /** Erden's check, off until a test sets one; `during` is what happens meanwhile, whoever checks. */
    const erden: { metrics?: ErdenChecksShape['metrics']; during?: () => Promise<unknown> } = {};
    /** The versions published dashboards use. */
    const pinned: string[] = [];
    const service = new Metrics({
        repo,
        pinnedVersions: async () => pinned,
        samples,
        specs,
        isAdmin: (userId) => admins.has(userId),
        audit: (entry) => audited.push(entry),
        workspaceTimeZone: () => 'UTC',
        erden: {
            on: () => !!erden.metrics || !!erden.during,
            metrics: async (drafts, parts) => {
                await erden.during?.();
                return erden.metrics ? erden.metrics(drafts, parts) : { status: 'unavailable' };
            },
        },
        draftDashboards: async (...asked) => (await draftDashboards.of?.(...asked)) ?? [],
        forgetOnDashboards: async (metric) => draftDashboards.forget?.(metric),
        keepLabelsOnDashboards: async (lost) => draftDashboards.keepLabels?.(lost),
        onDashboard: async (reader, pin) =>
            reader.userId === 'bob' &&
            onBobsDashboard.some((p) => p.metric === pin.metric && p.version === pin.version),
    });
    const socio: DataWriter = { ...asSocio, threadId: 't1' };
    const agent: DataWriter = { kind: 'user', userId: 'alice', agent: { grantId: 'grant-1' } };
    return {
        service,
        /** The app's own, which dashboards use, over the same tables. */
        uses: Context.get(edge.services, MetricUses),
        specs,
        repo,
        samples,
        sales,
        ledger,
        share,
        declare,
        onBobsDashboard,
        draftDashboards,
        pinned,
        left,
        admins,
        audited,
        erden,
        socio,
        agent,
        dotId: dot.id,
        engine: data.engine,
        data,
        db: workspace.db,
    };
}
export type MetricsWorld = Awaited<ReturnType<typeof metricsWorld>>;

export const flowMetric = (dataset: string, metric = 'gross_sales', extra: Record<string, unknown> = {}) => ({
    schema: 1,
    metric,
    label: 'Gross sales',
    meaning: 'Payments received.',
    kind: 'flow',
    basis: 'collected',
    source: { dataset, table: 'payments' },
    time: { field: 'paid_on' },
    measures: [
        { name: 'charges', op: 'sum', field: 'amount_cents', where: { field: 'kind', op: 'is', value: 'charge' } },
    ],
    value: 'charges',
    exclude: [{ label: 'Test orders', when: { field: 'is_test', op: 'is', value: true } }],
    dimensions: ['region'],
    ...extra,
});
export const refundsMetric = (dataset: string) =>
    flowMetric(dataset, 'refunds', {
        label: 'Refunds',
        measures: [
            { name: 'refunded', op: 'sum', field: 'amount_cents', where: { field: 'kind', op: 'is', value: 'refund' } },
        ],
        value: 'refunded',
    });
export const ratioMetric = (numerator = 1, extra: Record<string, unknown> = {}) => ({
    schema: 1,
    metric: 'refund_rate',
    label: 'Refund rate',
    meaning: 'Refunds as a share of gross sales.',
    kind: 'ratio',
    numerator: { metric: 'refunds', version: numerator },
    denominator: { metric: 'gross_sales', version: 1 },
    ...extra,
});

export const make = async (f: MetricsWorld, definition: unknown, who: string | DataWriter = 'alice') =>
    (await f.service.create(who, { definition })).metric;
/** A draft placed through the store, with the unit its columns give: how a save checks it isn't needed to read it. */
export const stored = async (f: MetricsWorld, definition: Record<string, unknown>, owner = 'alice') => {
    const def = definition as unknown as MetricDefinition;
    const unit: MetricUnit | undefined =
        def.kind === 'ratio' ? { unit: 'percent' } : liveProblems(f.specs, { kind: 'user', userId: owner }, def).unit;
    const save = {
        definition,
        formula: formulaKey(def),
        unit: unit!,
        savedBy: owner,
        savedAt: 1,
        savedVia: null,
    };
    expect(await f.repo.insert({ name: def.metric, ownerUserId: owner, createdFor: null }, save)).toBe('made');
};
/** Its draft published as it was saved, through the store: what publishing checks is the service's. */
export const publishAsIs = async (f: MetricsWorld, metric: string) => {
    const { version, revision, formula, unit } = (await f.repo.get(metric))!.versions[0]!;
    await f.repo.publish([{ metric, version, revision, formula, unit }], 'alice', 2);
};
export const published = async (f: MetricsWorld, definition: Record<string, unknown>) => {
    await stored(f, definition);
    await publishAsIs(f, String(definition.metric));
};
/** The places and codes a refusal lists. */
export const problems = async (work: Promise<unknown>) => {
    const error = (await work.then(
        () => ({}),
        (e: unknown) => e,
    )) as { code?: string; extra?: { problems?: Array<{ path: string; code?: string; metric?: string }> } };
    expect(error.code).toBe('metrics.invalid');
    return error.extra!.problems!.map((p) => `${p.path} ${p.code}`);
};
export const NOT_FOUND = { status: 404, code: 'metrics.not_found', message: 'There is no such metric.', extra: {} };
/** Metrics published together, with nothing else written; answers the drafts among them. */
export const publishAll = (f: MetricsWorld, pins: PublishPin[], who = 'alice') =>
    f.service.publishWith(who, pins, async (drafts) => drafts);
/** The same, while something else happens between its checks and its write. */
export const publishDuring = async (f: MetricsWorld, pins: PublishPin[], during: () => Promise<unknown>) => {
    f.erden.during = during;
    try {
        return await publishAll(f, pins);
    } finally {
        delete f.erden.during;
    }
};
/** The owner's publish of a draft, as the service checks it. */
export const publishMetric = (f: MetricsWorld, name: string, version: number, baseRevision: number) =>
    f.service.publish('alice', name, { version, baseRevision });
