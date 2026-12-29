/** What a refresh keeps of a dashboard's figures, on the web and the phone alike. */
import { expect, it } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { BlockAnswer, DashboardRunResponse } from '@socio/shared/dashboards/api';
import {
    readDashboardDefinition,
    type DashboardBlock,
    type DashboardDefinition,
} from '@socio/shared/dashboards/definition';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import {
    keepAll,
    keepFigures,
    keepOthers,
    keptFigures,
    keptNote,
    keptSince,
    keptTime,
} from '@socio/shared/dashboards/kept';

import { DashboardRuns, refusalOf } from '../src/server/dashboards/runs.js';
import { engineBusy } from '../src/server/dataspace/contract.js';

const ok = Object.values(salesRun.blocks).find((answer) => answer.status === 'ok')!;
const busy: BlockAnswer = { status: 'error', code: 'dataspace.analytics_busy' };
const run = (at: number, blocks: Record<string, BlockAnswer>, more: Partial<DashboardRunResponse> = {}) => ({
    ...salesRun,
    checks: [],
    at,
    blocks,
    ...more,
});

it('keeps a figure with its time through busy and limit answers, until it is read again', () => {
    const first = run(1, { a: ok, b: ok });
    const second = keepFigures(first, run(2, { a: busy, b: ok }));
    expect(second).toMatchObject({ at: 2, blocks: { a: ok, b: ok }, kept: { blocks: { a: 1 }, checks: {} } });
    // Still the time it was read, not that of the refresh before.
    const limited: BlockAnswer = { status: 'error', code: 'dataspace.query_rate_limited' };
    const third = keepFigures(second, run(3, { a: limited, b: busy }));
    expect(third.kept).toEqual({ blocks: { a: 1, b: 2 }, checks: {} });
    expect(keepFigures(third, run(4, { a: ok, b: ok }))).not.toHaveProperty('kept');
});

it('never keeps a figure through any other answer: not of someone who lost access, nor of a query that fails', () => {
    const first = run(1, { a: ok });
    const others: BlockAnswer[] = [
        { status: 'no_access', source: 'orders' },
        { status: 'error', code: 'dashboards.query_failed' },
        { status: 'error', code: 'dataspace.analytics_query_timeout' },
        { status: 'error', code: 'dataspace.analytics_off' },
        { status: 'error', code: 'dataspace.dataset_table_missing' },
    ];
    for (const answer of others) {
        const next = keepFigures(first, run(2, { a: answer }));
        expect(next.blocks.a).toEqual(answer);
        expect(next).not.toHaveProperty('kept');
        // Gone is gone: a busy answer later doesn't bring it back.
        expect(keepFigures(next, run(3, { a: busy })).blocks.a).toEqual(busy);
    }
    // A block that isn't in the newer run isn't kept either.
    expect(keepFigures(first, run(2, {})).blocks).toEqual({});
});

it('keeps nothing of another version, other settings or another time zone', () => {
    const first = run(1, { a: ok }, { params: { x: 'one', y: 'two' } });
    const next = (more: Partial<DashboardRunResponse>) =>
        keepFigures(first, run(2, { a: busy }, { params: { y: 'two', x: 'one' }, ...more })).blocks.a;
    expect(next({})).toEqual(ok);
    expect(next({ version: first.version + 1 })).toEqual(busy);
    expect(next({ params: { x: 'one', y: 'three' } })).toEqual(busy);
    expect(next({ timeZone: 'Asia/Kathmandu' })).toEqual(busy);
    expect(keepFigures(undefined, run(2, { a: busy })).blocks.a).toEqual(busy);
});

it('keeps a check’s result, which says when it ran, where the next couldn’t run now', () => {
    const passed = { name: 'c', label: 'C', status: 'pass' as const, at: 1 };
    const unknown = (reasonCode: 'busy' | 'no_access') => ({
        name: 'c',
        label: 'C',
        status: 'unknown' as const,
        at: 2,
        reasonCode,
    });
    const first = run(1, {}, { checks: [passed] });
    const second = keepFigures(first, run(2, {}, { checks: [unknown('busy')] }));
    expect(second).toMatchObject({ checks: [passed], kept: { blocks: {}, checks: { c: 1 } } });
    expect(keepFigures(second, run(3, {}, { checks: [unknown('busy')] })).kept).toEqual({
        blocks: {},
        checks: { c: 1 },
    });
    expect(keepFigures(second, run(3, {}, { checks: [{ ...passed, at: 3 }] }))).not.toHaveProperty('kept');
    expect(keepAll(first).kept).toEqual({ blocks: {}, checks: { c: 1 } });
    expect(keepFigures(first, run(2, {}, { checks: [unknown('no_access')] })).checks).toEqual([unknown('no_access')]);
});

it('keeps every figure when the whole refresh is refused for now', () => {
    const shown = keepFigures(run(1, { a: ok, b: ok }), run(2, { a: busy, b: ok }));
    expect(keepAll(shown)).toMatchObject({ at: 2, kept: { blocks: { a: 1, b: 2 }, checks: {} } });
    expect(keepAll(run(1, { a: busy })).kept).toEqual({ blocks: {}, checks: {} });
});

it('says a block is older than the run when what it quotes is', () => {
    const shown = { kept: { blocks: { by_month: 5, by_region: 3 }, checks: { match: 4 } } };
    const since = (block: object) => keptSince('t', { title: 'T', ...block } as unknown as DashboardBlock, shown);
    const text = (markdown: string) => ({ type: 'text', markdown });
    const tile = (block: string) => ({
        type: 'tiles',
        tiles: [{ measure: 'net', label: 'Net', spark: { block, measure: 'net' } }],
    });
    expect(keptSince('by_month', text('') as DashboardBlock, shown)).toBe(5);
    expect(since(text('{{ tile.by_month.net }} of {{tile.by_region.net}}'))).toBe(3);
    expect(since(text('{{ tile.by_month.net }}, off by {{ check.match.difference }}'))).toBe(4);
    expect(since(text('{{ tile.other.net }} {{ check.other.left }}'))).toBeUndefined();
    // A tile's small line leaves its figure as new as it is.
    expect(since(tile('by_month'))).toBeUndefined();
    expect(since({ type: 'checks', checks: ['other'], gaps: ['match'] })).toBe(4);
    expect(since({ type: 'status', checks: ['match'] })).toBe(4);
    expect(since({ type: 'status', checks: ['other'] })).toBeUndefined();
    const callout = { type: 'callout', tone: 'warning', lead: 'Off' };
    expect(since({ ...callout, visibleWhen: { check: 'match', is: 'fail' } })).toBe(4);
    expect(since({ ...callout, visibleWhen: { any: [{ measure: 'by_region.net', lt: 1 }] } })).toBe(3);
    expect(since(callout)).toBeUndefined();
    expect(keptSince('by_month', text('') as DashboardBlock, {})).toBeUndefined();
});

it('counts the blocks people see with an older figure, those that quote one included, and when the oldest was read', () => {
    const minute = (at: number) => at * 60_000;
    const figures = (blocks: Record<string, number>, checks: Record<string, number> = {}, more = {}) =>
        keptFigures(def, { ...salesRun, at: minute(9), kept: { blocks, checks }, ...more });
    const def = readDashboardDefinition(salesDashboard)!;
    expect(keptFigures(def, salesRun)).toBeUndefined();
    expect(keptFigures(def, undefined)).toBeUndefined();
    expect(figures({ by_region: minute(5) })).toEqual({ count: 1, since: minute(5), later: false, updated: true });
    // The tiles, and the text that quotes them.
    expect(figures({ kpis: minute(5) })).toMatchObject({ count: 2 });
    expect(figures({ kpis: minute(5), by_region: minute(3) })).toEqual({
        count: 3,
        since: minute(3),
        later: true,
        updated: true,
    });
    // A refresh in the same minute says one time, not the same one twice.
    expect(figures({ by_region: minute(9) - 1 })).toMatchObject({ updated: true });
    expect(figures({ by_region: minute(9) }, {}, { at: minute(9) + 900 })).toEqual({
        count: 1,
        since: minute(9),
        later: true,
        updated: false,
    });
    // Within a minute they read the same.
    expect(figures({ kpis: minute(5), by_region: minute(5) + 900 })).toMatchObject({ later: false });
    // The status, the list and the text show the check. The callout about it counts only while it shows.
    expect(figures({}, { payouts_match: minute(5) })).toMatchObject({ count: 3 });
    const failing = salesRun.checks.map((check) =>
        check.name === 'payouts_match'
            ? { ...check, status: 'fail' as const, left: 10, right: 400, difference: 390 }
            : check,
    );
    expect(figures({}, { payouts_match: minute(5) }, { checks: failing })).toMatchObject({ count: 4 });
    // A block no row places, or that isn't in the definition any more, counts for nothing.
    expect(figures({ gone: minute(5) })).toBeUndefined();
    const unplaced = { ...def, layout: { rows: [{ blocks: ['by_region'] }] } };
    expect(keptFigures(unplaced, { ...salesRun, kept: { blocks: { kpis: 1 }, checks: {} } })).toBeUndefined();
});

it('says how old a tile’s small line is only when it is drawn and the tile’s own figure is new', () => {
    const def = readDashboardDefinition(salesDashboard)!;
    const months = salesRun.blocks.by_month!;
    // The fixture's months with the measure the tiles' small lines read.
    const withLine = (points: number): BlockAnswer =>
        months.status !== 'ok'
            ? months
            : {
                  ...months,
                  result: {
                      ...months.result,
                      rows: months.result.rows.map((row, i) => ({
                          ...row,
                          values: { ...row.values, net: i < points ? 100 + i : null },
                      })),
                  },
              };
    const shown = (by_month: BlockAnswer, kept: Record<string, number>, blocks = {}) => ({
        ...salesRun,
        at: 600_000,
        blocks: { ...salesRun.blocks, by_month, ...blocks },
        kept: { blocks: kept, checks: {} },
    });
    const note = (run: ReturnType<typeof shown>) => keptNote('kpis', def.blocks.kpis!, run);
    // Drawn and older: the line alone. The chart it is from counts at the top, the tiles don't.
    const drawn = shown(withLine(12), { by_month: 5 });
    expect(note(drawn)).toEqual({ at: 5, of: 'line' });
    expect(keptFigures(def, drawn)).toMatchObject({ count: 1 });
    expect(keptNote('summary', def.blocks.summary!, drawn)).toBeUndefined();
    // Not drawn: no measure for it, one point, or no figure over it.
    expect(note(shown(months, { by_month: 5 }))).toBeUndefined();
    expect(note(shown(withLine(1), { by_month: 5 }))).toBeUndefined();
    expect(note(shown(withLine(12), { by_month: 5 }, { kpis: busy }))).toBeUndefined();
    // The tiles' own figures older: that, by their own time.
    expect(note(shown(withLine(12), { by_month: 5, kpis: 7 }))).toEqual({ at: 7, of: 'figures' });
});

it('says every figure is older only when none on the page is the run’s own', () => {
    const def = readDashboardDefinition(salesDashboard)!;
    const whole = keepAll(salesRun);
    // The notes show no figure, and don't count.
    expect(keptFigures(def, whole)).toMatchObject({ updated: false, count: 7 });
    // Nor does a block that shows an error hold it back.
    const failed = keepAll({ ...salesRun, blocks: { ...salesRun.blocks, trend: busy } });
    expect(keptFigures(def, failed)).toMatchObject({ updated: false, count: 6 });
    const { trend: _, ...others } = whole.kept!.blocks;
    expect(
        keptFigures(def, { ...whole, at: whole.at + 60_000, kept: { ...whole.kept!, blocks: others } }),
    ).toMatchObject({ updated: true });
});

it('says a time by the clock, with its date on another day', () => {
    const at = new Date(2026, 11, 26, 23, 58).getTime();
    const said = (now: number) => keptTime(at, now).replace(/\s/g, ' ');
    expect(said(at + 60_000)).toBe('11:58 PM');
    expect(said(at + 180_000)).toBe('Dec 26, 11:58 PM');
});

it('answers "busy" for a check or a metric only when nothing else is wrong, whichever part comes first', async () => {
    const source = (table: string) => ({ dataset: 'ds', table });
    const def = {
        schema: 1,
        title: 'Acme',
        sources: { one: source('one'), two: source('two') },
        layout: { rows: [] },
        blocks: {},
        checks: [
            {
                name: 'c',
                label: 'C',
                compare: {
                    left: { source: 'one', measure: { op: 'sum', field: 'net' } },
                    right: { source: 'two', measure: { op: 'sum', field: 'net' } },
                },
            },
        ],
    } as unknown as DashboardDefinition;
    const limited = () => new DataError('Limit', 429, 'dataspace.query_rate_limited');
    const off = () => new DataError('Off', 503, 'dataspace.analytics_off');
    const none = () => new DataError('No', 403);
    const reason = async (one: () => DataError, two: () => DataError) => {
        const runs = new DashboardRuns({
            specs: {
                run: (_reader, body) =>
                    Promise.reject((body.spec as { source: { table: string } }).source.table === 'one' ? one() : two()),
            },
        });
        const { checks } = await runs.run('u_ana', def, {}, { workspaceTimeZone: 'UTC' }, { fresh: false, at: 0 });
        return checks[0]!.reasonCode;
    };
    for (const wait of [engineBusy, limited]) {
        expect([await reason(wait, none), await reason(none, wait)]).toEqual(['no_access', 'no_access']);
        expect([await reason(wait, off), await reason(off, wait)]).toEqual(['query_failed', 'query_failed']);
    }
    expect(await reason(off, none)).toBe('no_access');
    expect(await reason(engineBusy, engineBusy)).toBe('busy');
    // A metric read in several parts goes by the same rule.
    const answers = [
        { status: 'error', code: 'dataspace.analytics_busy' },
        { status: 'error', code: 'dataspace.analytics_off' },
    ];
    expect(refusalOf(answers as Parameters<typeof refusalOf>[0])).toEqual(answers[1]);
});

it('takes the time off a block and a check read again on their own, and leaves the others', () => {
    const check = (name: string, status: 'pass' | 'fail' | 'unknown', at: number) => ({
        ...{ name, label: name, status, at },
        ...(status === 'unknown' ? { reasonCode: 'busy' as const } : {}),
    });
    const first = run(1, { a: ok, b: ok }, { checks: [check('c', 'pass', 1), check('d', 'pass', 1)] });
    const second = keepAll(first);
    expect(second.kept).toEqual({ blocks: { a: 1, b: 1 }, checks: { c: 1, d: 1 } });
    const now = { ...ok, result: { ...(ok as { result: object }).result } } as BlockAnswer;
    const one = keepOthers(second, { blocks: { a: now }, checks: [check('c', 'fail', 2)], at: 2 });
    expect(one.blocks.a).toBe(now);
    expect(one.checks.map(({ name, status }) => [name, status])).toEqual([
        ['c', 'fail'],
        ['d', 'pass'],
    ]);
    expect(one.kept).toEqual({ blocks: { b: 1 }, checks: { d: 1 } });
    // Busy again: it stays from when it was read.
    const still = keepOthers(one, { blocks: { b: busy }, checks: [check('d', 'unknown', 3)], at: 3 });
    expect([still.blocks.b, still.kept]).toEqual([ok, one.kept]);
    // With the last one read, nothing is from before.
    const both = keepOthers(still, { blocks: { b: now }, checks: [check('d', 'pass', 4)], at: 4 });
    expect(both).not.toHaveProperty('kept');
    // One no longer allowed isn't kept, nor its time.
    const lost: BlockAnswer = { status: 'no_access', source: 'orders' };
    expect(keepOthers(second, { blocks: { a: lost, b: now }, checks: [], at: 5 })).toMatchObject({
        blocks: { a: lost },
        kept: { blocks: {}, checks: { c: 1, d: 1 } },
    });
});

it('says of a figure read again on its own when that was, however it is kept later', () => {
    const minute = 60_000;
    const first = run(0, { by_month: ok, by_region: ok });
    const again = keepOthers(first, { blocks: { by_region: ok }, checks: [], at: 10 * minute });
    expect(again).toMatchObject({ at: 0, again: { by_region: 10 * minute } });
    expect(again).not.toHaveProperty('kept');
    const from = { by_region: 10 * minute };
    const later = { blocks: { by_region: busy }, checks: [], at: 20 * minute };
    const own = keepOthers(again, later);
    expect(own.kept!.blocks).toEqual(from);
    expect(keepFigures(again, run(20 * minute, { by_month: ok, by_region: busy })).kept!.blocks).toEqual(from);
    expect(keepAll(again).kept!.blocks).toEqual({ by_month: 0, ...from });
    // The rest of the page is older than it: the line over the page doesn't say otherwise.
    const def = readDashboardDefinition({
        ...salesDashboard,
        layout: { rows: [{ blocks: ['by_month', 'by_region'] }] },
    })!;
    expect(keptFigures(def, own)).toEqual({ count: 1, since: 0, later: true, updated: false });
    // A run of the whole page starts over.
    expect(keepFigures(again, run(30 * minute, { by_month: ok, by_region: ok }))).not.toHaveProperty('again');
});
