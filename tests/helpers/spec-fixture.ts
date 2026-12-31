/**
 * A data space with a dataset and tables for the query spec compiler's
 * tests (CB-451): rows go in through the engine, specs run through
 * `SpecRunner` and `DataSpace.query`, as `POST /api/data/specs/run` runs
 * them, with field settings from the `fieldSettings` hook.
 *
 * With `engine: 'duckdb'` (CB-452) the same tables are analytical ones in
 * a workspace dataset, their rows staged and committed by the analytics
 * process as an append commits them, and specs run through
 * `DataSpace.specAnalyticsQuery`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'vitest';

import { WORKSPACE_OWNER_ID, type ColumnType } from '@socio/shared/data-types';
import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { SpecResult } from '@socio/shared/dataset-query/result';
import type { EveryGroup, FigureMeasures, FirstGroups, FirstRows } from '@socio/shared/dataset-query/spec';

import { sqliteApprovals } from '../../src/server/approvals/services.js';
import type { StageAnswer } from '../../src/server/dataspace/analytics/ipc.js';
import type { ExactGroup } from '../../src/server/dataspace/query-spec/compile.js';
import {
    SpecRunner,
    type SpecRunOptions,
    type SpecRunRefusal,
    type SpecRunSources,
} from '../../src/server/dataspace/query-spec/run.js';
import { DataSpace } from '../../src/server/dataspace/space.js';

import { dataSpaceStorage } from './data-space-storage.js';
import { WorkspaceStore } from './stores.js';
import { testDatabase } from './test-database.js';

export interface SpecTable {
    name: string;
    /** `analyticalType`: the column's type in the analytical copy, when not the usual match (`DATE` for a text day). */
    columns: Array<{ name: string; type: ColumnType; primaryKey?: boolean; analyticalType?: string }>;
    rows: Array<Record<string, unknown>>;
    settings?: FieldSetting[];
    /** The DATE or TIMESTAMP column its analytical copy is partitioned by, never empty; `PART_COLUMN` when absent. */
    partitionBy?: string;
}

/** A stored cell: lists as JSON text, booleans as 0 or 1. */
const stored = (value: unknown) =>
    Array.isArray(value) ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value;

/** A transactional column's type as an analytical table declares it. */
const ANALYTICAL_TYPES: Partial<Record<string, string>> = { DATETIME: 'TIMESTAMP', NUMERIC: 'DECIMAL(12,2)' };
/** The partition column every analytical copy adds: one partition, so rows keep their order. */
export const PART_COLUMN = 'part_day';

export async function specFixture(
    tables: SpecTable[],
    options: SpecRunOptions = {},
    limits: ConstructorParameters<typeof DataSpace>[1]['limits'] = {},
    { engine = 'sqlite' }: { engine?: 'sqlite' | 'duckdb' } = {},
) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-spec-compile-'));
    const workspace = new WorkspaceStore(testDatabase());
    for (const [id, name, role] of [
        ['u_ana', 'Ana Ruiz', 'admin'],
        ['u_ben', 'Ben Okafor', 'member'],
        ['u_cam', 'Cam Lee', 'member'],
        ['ada', 'Ada', 'member'],
    ] as const) {
        workspace.recordUser({ id, name, role });
    }
    const approvals = sqliteApprovals(workspace.db, { dotName: (id) => workspace.dot(id)?.name });
    const space = new DataSpace(workspace.db, {
        dir,
        ...dataSpaceStorage(dir),
        secret: 'secret-0123456789abcdef-xyz',
        approvals,
        workspace,
        limits,
        ...(engine === 'duckdb' ? { analyticsMode: 'child' as const } : {}),
    });
    const dot = workspace.dots()[0]!;
    const socio = { kind: 'dot' as const, userId: 'u_ana', dotId: dot.id };
    if (engine === 'duckdb') {
        // A workspace dataset (analytical tables live in those), which its admin Ana manages.
        const dataset = space.createDataset(WORKSPACE_OWNER_ID, { name: 'Acme events' });
        const path = space.datasetPath({ id: dataset.id, ownerUserId: WORKSPACE_OWNER_ID });
        for (const table of tables) {
            const columns = table.columns.map((c) => ({
                name: c.name,
                type: c.analyticalType ?? ANALYTICAL_TYPES[c.type] ?? c.type,
                ...(c.name === table.partitionBy ? { notNull: true } : {}),
            }));
            space.engine.createAnalyticalTable(path, {
                table: table.name,
                kind: 'analytical',
                columns: [...columns, { name: PART_COLUMN, type: 'DATE', notNull: true }],
                partitionBy: { column: table.partitionBy ?? PART_COLUMN, grain: 'month' },
            });
            const declared = space.engine.analyticalTable(path, table.name)!;
            const body = join(dir, `${table.name}.ndjson`);
            writeFileSync(
                body,
                table.rows
                    .map((row) => {
                        const cells = Object.fromEntries(
                            columns.map((c) => {
                                const v = row[c.name] ?? null;
                                return [c.name, c.type === 'BOOLEAN' && typeof v === 'number' ? v === 1 : v];
                            }),
                        );
                        return JSON.stringify({ ...cells, [PART_COLUMN]: '2026-01-01' });
                    })
                    .join('\n'),
            );
            const tempDir = join(dir, 'duck-tmp');
            mkdirSync(tempDir, { recursive: true });
            const staged = await space.analytics.run<StageAnswer>(
                {
                    kind: 'stage',
                    datasetPath: path,
                    table: declared,
                    source: { kind: 'body', file: body, format: 'ndjson' },
                    maxRows: 1_000_000,
                    memoryMb: 256,
                    threads: 1,
                    tempMb: 256,
                    tempDir,
                },
                { timeoutMs: 60_000, concurrency: 1 },
            );
            space.engine.commitParts(path, declared, staged.parts, {
                appendId: null,
                writer: 'tests',
                room: () => Number.POSITIVE_INFINITY,
            });
        }
        return finish(space, workspace, dir, dataset, tables, options, socio);
    }
    const dataset = space.createDataset('u_ana', { name: 'Acme events' });
    space.setGrant('u_ana', { dotId: dot.id, datasetId: dataset.id, access: 'write' });
    for (const table of tables) {
        await space.write(socio, dataset.id, {
            op: 'create_table',
            input: { table: table.name, columns: table.columns.map(({ analyticalType: _, ...c }) => c) },
        });
        for (let i = 0; i < table.rows.length; i += 500) {
            await space.write(socio, dataset.id, {
                op: 'insert',
                table: table.name,
                rows: table.rows
                    .slice(i, i + 500)
                    .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, stored(v)]))),
            });
        }
    }
    return finish(space, workspace, dir, dataset, tables, options, socio);
}

function finish(
    space: DataSpace,
    workspace: WorkspaceStore,
    dir: string,
    dataset: { id: string },
    tables: SpecTable[],
    options: SpecRunOptions,
    socio: { kind: 'dot'; userId: string; dotId: string },
) {
    const settings = new Map(tables.map((t) => [t.name, t.settings ?? []]));
    /** The statement about to run as a person copies it (`RanStatement`); the text must give the same answer. */
    let readable: string | undefined;
    const alsoReadable = async <Raw extends { rows: unknown[] }>(
        params: readonly unknown[],
        sql: string,
        ask: (sql: string, params: Array<string | number | null>) => Promise<Raw>,
    ) => {
        const text = readable;
        readable = undefined;
        const raw = await ask(sql, [...params] as Array<string | number | null>);
        if (text !== undefined) {
            expect((await ask(text, [])).rows, text).toEqual(raw.rows);
        }
        return raw;
    };
    const sources: SpecRunSources = {
        detailFor: (userId, id) => space.detailFor(userId, id),
        datasetVersion: (userId, id) => space.datasetVersion(userId, id),
        specPeople: () => space.specPeople(),
        query: (actor, id, sql, params, ...more) =>
            alsoReadable(params, sql, (text, bound) => space.query(actor, id, text, bound, ...more)),
        socioReach: (socio, id) => space.socioReach(socio, id),
        analyticsRowCap: () => space.analyticsRowCap(),
        specAnalyticsQuery: (who, id, sql, params, ...more) =>
            alsoReadable(params, sql, (text, bound) => space.specAnalyticsQuery(who, id, text, bound, ...more)),
        // The field settings hook (build step 4 stores them).
        fieldSettings: (_datasetId, table) => settings.get(table) ?? [],
    };
    const runner = new SpecRunner(sources, { perMinute: 100_000, ...options });
    /** Runs a spec as `userId` (Ana by default); throws on problems, with them. */
    const run = async (
        spec: Record<string, unknown>,
        extra: {
            as?: string;
            timeZone?: string;
            params?: Record<string, never>;
            /** A dashboard row's detail narrowing (`CompileInput.exact`). */
            exact?: ExactGroup[];
            /** The measures that are a metric's figure (`FigureMeasures`). */
            zeroFilled?: readonly string[];
            figure?: FigureMeasures;
            /** Only the first groups (`CompileInput.first`). */
            first?: FirstGroups | EveryGroup | FirstRows;
        } = {},
    ) => {
        const answer = await runner.run(
            extra.as ?? 'u_ana',
            {
                spec: { source: { dataset: dataset.id, table: tables[0]!.name }, ...spec },
                ...(extra.timeZone ? { timeZone: extra.timeZone } : {}),
                ...(extra.params ? { params: extra.params } : {}),
                fresh: true,
            },
            'view',
            'person',
            undefined,
            extra.exact,
            undefined,
            extra.figure ?? { zeroFilled: extra.zeroFilled ?? [] },
            { onStatement: ({ steps }) => (readable = steps.map(({ sql }) => sql).join('\n')) },
            extra.first,
        );
        if ('ok' in answer) {
            throw new Error(`Spec refused: ${JSON.stringify((answer as SpecRunRefusal).problems)}`);
        }
        return answer as SpecResult;
    };
    const refusal = async (spec: Record<string, unknown>) => {
        const answer = await runner.run('u_ana', {
            spec: { source: { dataset: dataset.id, table: tables[0]!.name }, ...spec },
        });
        return 'ok' in answer ? (answer as SpecRunRefusal).problems : undefined;
    };
    const close = () => {
        space.close();
        workspace.close();
        rmSync(dir, { recursive: true, force: true });
    };
    return { space, dataset, runner, run, refusal, close, socio, sources };
}
