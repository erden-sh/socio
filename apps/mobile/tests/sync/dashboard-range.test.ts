import { describe, expect, it } from 'vitest';

import {
    DASHBOARD_ROUTE_CODES,
    type DashboardResponse,
    type DashboardRunBody,
    type DashboardRunResponse,
} from '@socio/shared/dashboards/api';
import { salesDashboard, salesDetail, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { ParamValue } from '@socio/shared/dashboards/resolve';

import { answerState, rangeFailedOf, rangeView } from '../../src/shell/dashboards';
import { createDashboardReader, RUN_REUSE_MS } from '../../src/sync/dashboard-reader';
import { type DashboardSource, DashboardSourceError } from '../../src/sync/dashboard-source';

// A dashboard's date range in the reader: the figures before it stay under
// their own range while another loads, it goes back when that one can't be
// loaded and says which, and everything goes once access is lost. The runs'
// answers are held and let go by the test, in the order it says.

const days = (count: number) => ({ last_n: { count, unit: 'day' } }) as unknown as ParamValue & object;
const definition = {
    ...salesDashboard,
    parameters: [
        ...salesDashboard.parameters,
        { name: 'range', label: 'Date range', kind: 'window', default: days(30), remember: 'url' },
    ],
};
const dashboard = {
    schema: 1,
    dashboard: { id: 'db1', title: 'Acme sales', spaceId: null, status: 'published', version: 3, definition },
    state: null,
} as unknown as DashboardResponse;

function setUp() {
    const asked: { params: Record<string, unknown>; signal: AbortSignal | undefined; settle: Settle }[] = [];
    interface Settle {
        answer: (more?: object) => Promise<void>;
        fail: (error: DashboardSourceError) => Promise<void>;
    }
    const saved: unknown[] = [];
    let current = dashboard;
    const tag = () => `v${current.dashboard.version}`;
    /** Someone saves the dashboard with other settings. */
    const save = (parameters: readonly unknown[]) => {
        current = {
            ...current,
            dashboard: {
                ...current.dashboard,
                version: current.dashboard.version + 1,
                definition: { ...definition, parameters },
            },
        } as unknown as DashboardResponse;
    };
    const source = {
        read: async (_id: string, known: string | null) =>
            known === tag() ? { status: 'unchanged' } : { status: 'fresh', response: current, tag: tag() },
        run: (_id: string, body: DashboardRunBody, signal?: AbortSignal) =>
            new Promise<DashboardRunResponse>((resolve, reject) => {
                const params = body.params ?? {};
                const settled = async (settle: () => void) => {
                    settle();
                    // What the answer sets off, without a clock.
                    for (let i = 0; i < 20; i += 1) {
                        await Promise.resolve();
                    }
                };
                const at = 5_000 + asked.length;
                asked.push({
                    params,
                    signal,
                    settle: {
                        answer: (more: object = {}) =>
                            settled(() =>
                                resolve({
                                    ...salesRun,
                                    version: current.dashboard.version,
                                    params,
                                    at,
                                    ...more,
                                } as DashboardRunResponse),
                            ),
                        fail: (error) => settled(() => reject(error)),
                    },
                });
            }),
        detail: async () => salesDetail,
        saveState: async (_id: string, body: unknown) => void saved.push(body),
    } as unknown as DashboardSource;
    let time = 1_000;
    const reader = createDashboardReader({
        source,
        copies: null,
        id: 'db1',
        now: () => time,
        setTimer: () => 0,
        clearTimer: () => {},
    });
    /** Long enough for a catch-up to run again, not to reuse the last run. */
    const later = () => {
        time += RUN_REUSE_MS + 1;
    };
    const view = () => rangeView(reader.state(), Date.UTC(2026, 11, 29, 17))!;
    const checked = () =>
        view()
            .groups.flat()
            .filter((one) => one.checked)
            .map((one) => one.key);
    const flush = async () => {
        for (let i = 0; i < 20; i += 1) {
            await Promise.resolve();
        }
    };
    return { reader, asked, saved, view, checked, flush, later, save };
}
async function opened() {
    const made = setUp();
    void made.reader.open();
    await made.flush();
    await made.asked[0]!.settle.answer();
    return made;
}
const failure = (status: number) => new DashboardSourceError('failed', 'No.', status);

describe('choosing a date range', () => {
    it('keeps the figures under their own range until the new ones are there', async () => {
        const { reader, asked, view, checked } = await opened();
        expect(asked[0]!.params.range).toEqual(days(30));
        expect(view()).toMatchObject({ value: { key: 'dashboards:range.last-day' }, still: null });
        reader.choose('range', days(90));
        expect(asked[1]!.params.range).toEqual(days(90));
        expect(reader.state().run!.at).toBe(5_000);
        expect(reader.state().params.range).toEqual(days(30));
        expect(checked()).toEqual(['last_90_day']);
        expect(view().still).toEqual({
            key: 'dashboards:range.still',
            values: { dates: { key: 'dashboards:dates.last-day', values: { count: 30 } } },
        });
        await asked[1]!.settle.answer();
        expect(reader.state()).toMatchObject({ params: { range: days(90) }, rangeFailed: null });
        expect(view().still).toBeNull();
        reader.close();
    });

    it('stays where a chart alone has too many days for it, and says so on that chart', async () => {
        const { reader, asked, checked } = await opened();
        reader.choose('range', days(900));
        const by_month = { status: 'error', code: 'dataspace.spec_too_many_buckets', step: 'day' };
        await asked[1]!.settle.answer({ blocks: { ...salesRun.blocks, by_month } });
        const { run, rangeFailed, params } = reader.state();
        expect([checked(), params.range, rangeFailed]).toEqual([['last_900_day'], days(900), null]);
        expect(answerState(run!.blocks.by_month, true, 'bar')).toEqual({
            kind: 'error',
            line: { key: 'dashboards:range.too-many-day' },
        });
        expect(answerState(run!.blocks.by_region, true, 'table')).toBeNull();
        // One from an older server keeps the words it had.
        const older = answerState({ ...by_month, step: undefined } as never, true, 'bar');
        expect(older).toEqual({ kind: 'error', line: { key: 'app.dashboards:run.too-many-buckets' } });
        reader.close();
    });

    it('goes back when it can’t be loaded, says which, and tries that one again', async () => {
        const { reader, asked, checked } = await opened();
        reader.choose('range', days(90));
        await asked[1]!.settle.fail(failure(429));
        expect(checked()).toEqual(['last_30_day']);
        expect(reader.state().run!.at).toBe(5_000);
        const failed = rangeFailedOf(reader.state())!;
        expect(failed).toMatchObject({ wanted: days(90), busy: true });
        reader.choose('range', failed.wanted as ParamValue);
        // While it is asked for again, nothing says it failed.
        expect(rangeFailedOf(reader.state())).toBeNull();
        await asked[2]!.settle.fail(failure(500));
        const again = rangeFailedOf(reader.state())!;
        expect(again).toMatchObject({ wanted: days(90), busy: false });
        expect(again.n).not.toBe(failed.n);
        reader.choose('range', again.wanted as ParamValue);
        await asked[3]!.settle.answer();
        expect(checked()).toEqual(['last_90_day']);
        expect(rangeFailedOf(reader.state())).toBeNull();
        reader.close();
    });

    it('goes back without a connection too, and tries that range again', async () => {
        const { reader, asked, checked } = await opened();
        reader.choose('range', days(90));
        await asked[1]!.settle.fail(new DashboardSourceError('offline', 'No answer.'));
        expect(checked()).toEqual(['last_30_day']);
        expect(reader.state().run!.at).toBe(5_000);
        const failed = rangeFailedOf(reader.state())!;
        expect(failed).toMatchObject({ wanted: days(90), busy: false });
        reader.choose('range', failed.wanted as ParamValue);
        await asked[2]!.settle.answer();
        expect(checked()).toEqual(['last_90_day']);
        expect(reader.state()).toMatchObject({ error: null, rangeFailed: null });
        reader.close();
    });

    it('takes only the last of quick choices, whichever answers first', async () => {
        const { reader, asked, checked } = await opened();
        reader.choose('range', days(90));
        reader.choose('range', days(7));
        expect(asked[1]!.signal!.aborted).toBe(true);
        await asked[2]!.settle.answer();
        await asked[1]!.settle.fail(failure(500));
        expect(checked()).toEqual(['last_7_day']);
        expect(reader.state()).toMatchObject({ run: { at: 5_002 }, rangeFailed: null });
        reader.close();
    });

    it('says nothing of the range when another setting fails', async () => {
        const { reader, asked } = await opened();
        reader.choose('basis', 'accrual');
        await asked[1]!.settle.fail(failure(500));
        expect(reader.state()).toMatchObject({ rangeFailed: null, error: { status: 500 } });
        reader.close();
    });

    it('says nothing failed once the range is there, though a catch-up is still out', async () => {
        const { reader, asked, flush, later } = await opened();
        reader.choose('range', days(90));
        await asked[1]!.settle.fail(new DashboardSourceError('offline', 'No answer.'));
        // The connection is back: what shows is read again, and the range stays to be tried.
        later();
        void reader.catchUp();
        await flush();
        expect(asked[2]!.params.range).toEqual(days(30));
        reader.choose('range', days(90));
        await asked[3]!.settle.answer();
        expect(reader.state()).toMatchObject({ params: { range: days(90) }, rangeFailed: null });
        await asked[2]!.settle.answer();
        expect(reader.state()).toMatchObject({ params: { range: days(90) }, rangeFailed: null });
        reader.close();
    });

    it('still offers the range after a catch-up read what shows', async () => {
        const { reader, asked, flush, later } = await opened();
        reader.choose('range', days(90));
        await asked[1]!.settle.fail(new DashboardSourceError('offline', 'No answer.'));
        later();
        void reader.catchUp();
        await flush();
        await asked[2]!.settle.answer();
        expect(reader.state()).toMatchObject({ params: { range: days(30) }, error: null });
        expect(rangeFailedOf(reader.state())).toMatchObject({ wanted: days(90) });
        reader.close();
    });

    it('lets go of a range that failed once the dashboard is saved without it, or with another kind', async () => {
        const others = [
            salesDashboard.parameters,
            [
                ...salesDashboard.parameters,
                { name: 'range', label: 'Dates', kind: 'date_range', default: ['2026-01-01', '2026-01-31'] },
            ],
            [
                ...salesDashboard.parameters,
                {
                    name: 'range',
                    label: 'Kind',
                    kind: 'choice',
                    default: 'a',
                    choices: [
                        { value: 'a', label: 'A' },
                        { value: 'b', label: 'B' },
                    ],
                },
            ],
        ];
        for (const parameters of others) {
            for (const ends of ['answered', 'failed'] as const) {
                const { reader, asked, flush, later, save } = await opened();
                reader.choose('range', days(90));
                await asked[1]!.settle.fail(new DashboardSourceError('offline', 'No answer.'));
                save(parameters);
                later();
                void reader.catchUp();
                await flush();
                await (ends === 'answered' ? asked[2]!.settle.answer() : asked[2]!.settle.fail(failure(500)));
                expect(reader.state()).toMatchObject({ running: false, rangeFailed: null });
                expect(reader.state().run === null).toBe(ends === 'failed');
                expect(rangeView(reader.state(), 0)).toBeNull();
                reader.close();
            }
        }
    });

    it('draws the range while a value from before a save is still asked for', async () => {
        const { reader } = await opened();
        const stale = { ...reader.state(), asked: { range: ['2026-01-01', '2026-01-31'] as [string, string] } };
        expect(rangeView(stale, 0)).toMatchObject({ value: { key: 'dashboards:range.last-day' }, still: null });
        reader.close();
    });

    it('speaks of the setting chosen last, not of a range that failed before it', async () => {
        const { reader, asked } = await opened();
        reader.choose('range', days(90));
        await asked[1]!.settle.fail(failure(429));
        reader.choose('basis', 'accrual');
        await asked[2]!.settle.fail(failure(500));
        expect(reader.state()).toMatchObject({ rangeFailed: null, error: { status: 500 } });
        reader.close();
    });

    it('shows nothing any more once the dashboard may not be read', async () => {
        for (const code of [
            DASHBOARD_ROUTE_CODES.notFound,
            DASHBOARD_ROUTE_CODES.forbidden,
            DASHBOARD_ROUTE_CODES.flagsUnavailable,
        ]) {
            const { reader, asked } = await opened();
            reader.choose('range', days(90));
            await asked[1]!.settle.fail(new DashboardSourceError('refused', 'No.', 404, code));
            expect(reader.state()).toMatchObject({ run: null, dashboard: null, rangeFailed: null, refused: { code } });
            reader.close();
        }
    });
});
