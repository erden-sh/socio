/** What a refresh keeps of a dashboard's figures, on the web and the phone alike. */
import { expect, it } from 'vitest';

import type { BlockAnswer, DashboardRunResponse } from '@socio/shared/dashboards/api';
import type { DashboardBlock } from '@socio/shared/dashboards/definition';
import { salesRun } from '@socio/shared/dashboards/definition-fixtures';
import { keepAll, keepFigures, keptSince } from '@socio/shared/dashboards/kept';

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
    expect(second).toMatchObject({ at: 2, blocks: { a: ok, b: ok }, kept: { a: 1 } });
    // Still the time it was read, not that of the refresh before.
    const limited: BlockAnswer = { status: 'error', code: 'dataspace.query_rate_limited' };
    const third = keepFigures(second, run(3, { a: limited, b: busy }));
    expect(third.kept).toEqual({ a: 1, b: 2 });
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
    expect(keepFigures(first, run(2, {}, { checks: [unknown('busy')] })).checks).toEqual([passed]);
    expect(keepFigures(first, run(2, {}, { checks: [unknown('no_access')] })).checks).toEqual([unknown('no_access')]);
});

it('keeps every figure when the whole refresh is refused for now', () => {
    const shown = keepFigures(run(1, { a: ok, b: ok }), run(2, { a: busy, b: ok }));
    expect(keepAll(shown)).toMatchObject({ at: 2, kept: { a: 1, b: 2 } });
    expect(keepAll(run(1, { a: busy })).kept).toEqual({});
});

it('says a block is older than the run when it quotes a block that is', () => {
    const shown = { kept: { by_month: 5, by_region: 3 } };
    const text = (markdown: string) => ({ type: 'text', title: 'T', markdown }) as DashboardBlock;
    const tile = (block: string) =>
        ({
            type: 'tiles',
            title: 'T',
            tiles: [{ measure: 'net', label: 'Net', spark: { block, measure: 'net' } }],
        }) as unknown as DashboardBlock;
    expect(keptSince('by_month', text(''), shown)).toBe(5);
    expect(keptSince('t', text('{{ by_month.net }} of {{by_region.net}}'), shown)).toBe(3);
    expect(keptSince('t', text('{{ other.net }}'), shown)).toBeUndefined();
    expect(keptSince('t', tile('by_month'), shown)).toBe(5);
    expect(keptSince('t', tile('other'), shown)).toBeUndefined();
    expect(keptSince('by_month', text(''), {})).toBeUndefined();
});
