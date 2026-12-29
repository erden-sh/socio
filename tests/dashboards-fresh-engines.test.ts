// A dashboard's fresh check gives the same answer over a transactional
// table (SQLite) and an analytical one (DuckDB), for a date and for a date
// and time.
import { expect, it } from 'vitest';

import type { ReadDefinition } from '@socio/shared/dashboards/definition';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';

import { DashboardRuns } from '../src/server/dashboards/runs.js';

import { specFixture } from './helpers/spec-fixture.js';

const NOW = Date.UTC(2026, 11, 28, 15); // 10:00 in New York

it.each(['sqlite', 'duckdb'] as const)(
    'reads the newest date up to today on %s',
    async (engine) => {
        const row = (id: number, set: string, loaded_at: string, paid_on: string) => ({ id, set, loaded_at, paid_on });
        const f = await specFixture(
            [
                {
                    name: 'payments',
                    columns: [
                        { name: 'id', type: 'INTEGER' },
                        { name: 'set', type: 'TEXT' },
                        { name: 'loaded_at', type: 'TEXT' },
                        { name: 'paid_on', type: 'TEXT' },
                    ],
                    rows: [
                        // The dates far ahead count for nothing; text without an offset is UTC.
                        row(1, 'recent', '2026-12-27 15:00:00', '2026-12-27'),
                        row(2, 'recent', '2999-01-01T00:00:00Z', '2999-01-01'),
                        row(3, 'old', '2026-12-27T14:59:00Z', '2026-12-26'),
                        row(4, 'today', '2026-12-28T20:00:00Z', '2026-12-28'),
                        row(5, 'none', '', ''),
                    ],
                    settings: [
                        { column: 'loaded_at', kind: 'datetime' },
                        { column: 'paid_on', kind: 'date' },
                    ],
                },
            ],
            { now: () => NOW, analyticalPerMinute: 100_000 },
            {},
            { engine },
        );
        try {
            const run = async (_who: unknown, body: { spec?: unknown }) => {
                const answer = await f.run(body.spec as never);
                expect(answer.engine).toBe(engine);
                return answer;
            };
            const runs = new DashboardRuns({ specs: { run } });
            const newest = async (field: string) => {
                const checks = ['recent', 'old', 'today', 'none'].map((set) => ({
                    name: set,
                    label: set,
                    fresh: {
                        source: 'payments',
                        field,
                        within: { count: 1, unit: 'day' as const },
                        filter: { field: 'set', op: 'is', value: set },
                    },
                }));
                const def: ReadDefinition = {
                    schema: 1,
                    title: 'Payments',
                    timeZone: 'America/New_York',
                    sources: { payments: { dataset: f.dataset.id, table: 'payments' } },
                    layout: { rows: [] },
                    blocks: {},
                    checks,
                };
                const answer = await runs.run('u_ana', def, {}, { workspaceTimeZone: 'UTC' }, { fresh: true, at: NOW });
                return answer.checks.map((c: DashboardCheckResult) => [c.status, c.newest ?? c.reasonCode]);
            };
            expect(await newest('loaded_at')).toEqual([
                ['pass', '2026-12-27T10:00:00-05:00'],
                ['fail', '2026-12-27T09:59:00-05:00'],
                ['pass', '2026-12-28T15:00:00-05:00'],
                ['unknown', 'no_dates'],
            ]);
            expect(await newest('paid_on')).toEqual([
                ['pass', '2026-12-27'],
                ['fail', '2026-12-26'],
                ['pass', '2026-12-28'],
                ['unknown', 'no_dates'],
            ]);
        } finally {
            f.close();
        }
    },
    120_000,
);
