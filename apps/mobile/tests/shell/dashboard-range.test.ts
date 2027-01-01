import { createElement as h, type ReactElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { readDashboardDefinition, type ReadDefinition } from '@socio/shared/dashboards/definition';
import { salesDashboard, salesRun } from '@socio/shared/dashboards/definition-fixtures';
import type { ShownRun } from '@socio/shared/dashboards/kept';
import { resolveParams } from '@socio/shared/dashboards/params';
import { NAMED_WINDOWS, type QueryWindow } from '@socio/shared/dataset-query/spec';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, type Line, type Translate } from '../../src/i18n/words';
import { RangeButton, RangeSheet } from '../../src/screens/dashboard-range';
import { dashboardBlocks, rangeShown, rangeView, runLine, staleNotice } from '../../src/shell/dashboards';

// What a dashboard with a date range says on the phone, in the web's words:
// the range on its button, the dates of blocks and checks that cover others,
// and the line after a range couldn't be loaded; and its sheet, rendered.

const { i18n } = createAppI18n('en-US', BUNDLED);
const t: Translate = (key, options) => i18n.t(key, options as never) as unknown as string;
const en = (line: Line) => (typeof line === 'string' ? line : say(t, line)).replaceAll(/\s/g, ' ');

const host = vi.hoisted(() => (name: string) => (props: Record<string, unknown>) => ({ name, props }));
vi.mock('react-native', () => {
    const made = (name: string) => (props: Record<string, unknown>) => h(host(name)(props).name, props);
    return {
        View: made('View'),
        Pressable: made('Pressable'),
        Platform: { OS: 'ios' },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    };
});
vi.mock('../../src/ui', () => {
    const made = (name: string) => (props: Record<string, unknown>) => h(host(name)(props).name, props);
    return { AppSymbol: made('AppSymbol'), Button: made('Button'), Text: made('Text') };
});
vi.mock('../../src/screens/dataset-date-field', () => ({
    DateField: (props: Record<string, unknown>): ReactNode => h('DateField', props),
}));
vi.mock('../../src/i18n/use-t', () => ({ useSay: () => en }));

const NOW = Date.UTC(2026, 11, 29, 17);
const days = (count: number): QueryWindow => ({ last_n: { count, unit: 'day' } });
const follow = <T extends { query: object }>(block: T) => ({
    ...block,
    query: { ...block.query, window: { $param: 'range' } },
});
const { by_month, by_region, kpis } = salesDashboard.blocks;
const read = (parameters: readonly object[]) =>
    readDashboardDefinition({
        ...salesDashboard,
        parameters: [...salesDashboard.parameters, ...parameters],
        blocks: {
            ...salesDashboard.blocks,
            by_month: { ...follow(by_month), unverifiedWhen: ['every_region'] },
            by_region: follow(by_region),
            kpis: { ...kpis, query: { ...kpis.query, window: 'this_month' } },
        },
    }) as ReadDefinition;
const definition = read([{ name: 'range', label: 'Date range', kind: 'window', default: days(30), remember: 'url' }]);
const run = {
    ...salesRun,
    params: { ...salesRun.params, range: days(30) },
    checks: salesRun.checks.map((check) => ({ ...check, status: 'pass' })),
} as unknown as ShownRun;
const views = (def: ReadDefinition, shown = run) =>
    dashboardBlocks({ definition: def, run: shown, failed: null, open: {}, details: {}, now: NOW });
const range = (more: object = {}) =>
    rangeView({ definition, run, params: run.params, asked: null, ...more } as never, NOW);

/** What the tiles say under their figures, over the last 30 days, on a page that says `params`' or `asked`'s days. */
const underTiles = (own: boolean, more: object = {}) => {
    const kpisBlock = { ...kpis, query: { ...kpis.query, window: own ? days(30) : { $param: 'range' } } };
    const def = { ...definition, blocks: { ...definition.blocks, kpis: kpisBlock } } as unknown as ReadDefinition;
    const answer = salesRun.blocks.kpis as { result: object };
    const window = { label: 'last_30_day', from: '2026-11-30', to: '2026-12-29', partial: true };
    const result = { ...answer.result, window, windows: [], today: '2026-12-29' };
    const shown = { ...run, blocks: { ...run.blocks, kpis: { ...answer, result } } } as unknown as ShownRun;
    const state = { definition: def, run: shown, params: run.params, asked: null, ...more } as never;
    const input = { definition: def, run: shown, failed: null, open: {}, details: {}, now: NOW };
    const view = dashboardBlocks({ ...input, rangeDays: rangeShown(state, NOW) }).find(({ name }) => name === 'kpis');
    return (view as unknown as { tiles: Array<{ partial: boolean; recorded: Line[] }> }).tiles[0]!;
};

it('says the days under a figure only where the page doesn’t say just those over it', () => {
    const said = (...of: Parameters<typeof underTiles>) => underTiles(...of).recorded.map(en);
    expect(said(false)).toEqual([]);
    expect(said(true)).toEqual(['November 30 – December 29.']);
    // Another range was asked for: the page says that one already.
    expect(said(false, { asked: { range: days(90) } })).toEqual(['November 30 – December 29.']);
    expect(underTiles(false).partial).toBe(false);
});

describe('its lines', () => {
    it('name the range and its days, by today in the dashboard’s time zone', () => {
        const view = range()!;
        expect([en(view.value), view.days!.replaceAll(/\s/g, ' ')]).toEqual(['Last 30 days', 'Nov 30 – Dec 29, 2026']);
        const own = range({ params: { range: { between: ['2026-03-10', '2026-04-12'] } } })!;
        expect([en(own.value), own.days]).toEqual(['Mar 10 – Apr 12, 2026', null]);
        expect(en(range({ asked: { range: days(90) } })!.still!)).toBe(
            'Loading. The figures are still for the last 30 days.',
        );
        // One without a date range has none.
        expect(rangeView({ definition: read([]), run, params: {}, asked: null }, NOW)).toBeNull();
    });

    it('say of a level that it is as of now, or of which day once it is kept longer, with a range or without one', () => {
        const level = JSON.parse(JSON.stringify(definition)) as { blocks: Record<string, { query: object }> };
        const { window: _, ...query } = level.blocks.by_region!.query as { window?: unknown };
        level.blocks.by_region!.query = query;
        const fresh = { ...run, at: NOW };
        const kept = { ...run, at: NOW - 24 * 3_600_000 };
        const last = { ...fresh, params: { ...run.params, range: 'previous_month' as const } };
        const said = (more: object) => {
            const line = dashboardBlocks({
                definition: level as never,
                run: fresh,
                failed: null,
                open: {},
                details: {},
                now: NOW,
                ...more,
            }).find(({ name }) => name === 'by_region')!.dates;
            return line && en(line);
        };
        expect(said({})).toBe('Its own dates: last year');
        // Whether the server says so of the block or only of its metrics.
        const notes = { dateless: ['by_region'] };
        expect(said({ notes })).toBe('Now');
        expect(said({ metrics: { names: {}, blocks: { by_region: ['stock'] } } })).toBe('Now');
        expect(said({ notes, run: last })).toBe('Now, not for the dates above');
        expect(said({ notes, run: kept })).toBe('As of Dec 28, 2026');
        const { parameters: _range, ...without } = level as object as { parameters: unknown };
        expect(said({ notes, definition: without })).toBe('Now');
        expect(said({ definition: without })).toBeNull();
    });

    it('go by when the figures were read that a text quotes, not by the text’s own run', () => {
        const earlier = NOW - 24 * 3_600_000;
        const stock = { ...kpis, query: { ...kpis.query, window: undefined } };
        const text = (markdown: string) => ({ type: 'text', title: 'Summary', markdown });
        const more = {
            one: text('{{ tile.kpis.net }}'),
            both: text('{{ tile.kpis.net }} and {{ tile.other.net }}'),
            note: { ...text('{{ tile.kpis.net }}'), type: 'notes' },
            warning: { type: 'callout', title: 'Look', tone: 'warning', lead: 'Look', markdown: '{{ tile.kpis.net }}' },
        };
        const def = {
            ...definition,
            layout: { rows: Object.keys(more).map((name) => ({ blocks: [name] })) },
            blocks: { ...definition.blocks, kpis: stock, other: stock, ...more },
        } as unknown as ReadDefinition;
        const said = (times: Partial<ShownRun>) => {
            const blocks = { ...run.blocks, other: run.blocks.kpis! };
            const shown = { ...run, at: NOW, blocks, ...times } as ShownRun;
            const input = { definition: def, run: shown, failed: null, open: {}, details: {}, now: NOW };
            const views = dashboardBlocks({ ...input, notes: { dateless: ['kpis', 'other'] } });
            return Object.fromEntries(views.map(({ name, dates }) => [name, dates && en(dates)]));
        };
        const all = (line: string, both = line) => ({ one: line, both, note: line, warning: line });
        const old = 'As of Dec 28, 2026';
        const mixed = 'Figures with their own dates';
        expect(said({})).toEqual(all('Now'));
        // A refresh that couldn't read them kept yesterday's.
        expect(said({ kept: { blocks: { kpis: earlier, other: earlier }, checks: {} } })).toEqual(all(old));
        expect(said({ kept: { blocks: { kpis: earlier }, checks: {} } })).toEqual(all(old, mixed));
        // Yesterday's run, of which one block was read again.
        expect(said({ at: earlier, again: { kpis: NOW } })).toEqual(all('Now', mixed));
    });

    it('say inside a level’s tile that it is as of now, or once under several', () => {
        const tiled = (count: number, run: ShownRun) => {
            const block = { ...kpis, tiles: kpis.tiles.slice(0, count), query: { ...kpis.query, window: undefined } };
            const def = { ...definition, blocks: { ...definition.blocks, kpis: block } } as unknown as ReadDefinition;
            const input = { definition: def, run, failed: null, open: {}, details: {}, now: NOW };
            const all = dashboardBlocks({ ...input, notes: { dateless: ['kpis'] } });
            const view = all.find(({ name }) => name === 'kpis') as Extract<(typeof all)[number], { kind: 'tiles' }>;
            return [view.dates && en(view.dates), ...view.tiles.map(({ asOf }) => asOf && en(asOf))];
        };
        const fresh = { ...run, at: NOW };
        expect(tiled(1, fresh)).toEqual([null, 'Now']);
        expect(tiled(2, fresh)).toEqual(['Now', undefined, undefined]);
        expect(tiled(1, { ...run, at: NOW - 24 * 3_600_000 })).toEqual([null, 'As of Dec 28, 2026']);
    });

    it('propose a shorter range where a block that follows it took too long, and name the dates of one that doesn’t', () => {
        const said = (code: string, def = definition) => {
            const refused = Object.fromEntries(
                Object.keys(run.blocks).map((name) => [name, { status: 'error' as const, code, message: 'WHERE …' }]),
            );
            const all = views(def, { ...run, blocks: refused } as unknown as ShownRun);
            return Object.fromEntries(
                all.map((view) => [
                    view.name,
                    ['state' in view && view.state && 'line' in view.state && en(view.state.line), view.dates],
                ]),
            );
        };
        for (const code of ['dataspace.query_timeout', 'dataspace.analytics_query_timeout']) {
            const { by_region, kpis: own } = said(code);
            expect(by_region).toEqual([
                'This block took too long to read. Choose a shorter date range, or pull to try again.',
                null,
            ]);
            expect(own![0]).toBe('This block took too long to read. Pull to try again.');
            expect(en(own![1] as Line)).toBe('Its own dates: this month');
        }
        expect(said('dataspace.analytics_off').by_region![0]).toBe(
            'The data this block reads is turned off right now.',
        );
        // Without a date range there is none to shorten, and no dates to tell apart.
        expect(said('dataspace.query_timeout', read([])).by_region).toEqual([
            'This block took too long to read. Pull to try again.',
            null,
        ]);
    });

    it('say the dates of blocks, quoted figures and checks that cover others', () => {
        const said = Object.fromEntries(views(definition).map((view) => [view.name, view.dates && en(view.dates)]));
        expect(said).toMatchObject({
            kpis: 'Its own dates: this month',
            by_month: 'Checked for all dates',
            by_region: null,
            summary: 'Its own dates: this month',
        });
        const checks = views(definition).find((view) => view.kind === 'checks')!;
        expect(checks.checks.map((check) => check.dates && en(check.dates))).toContain('Covers all dates');
        const status = views(definition).find((view) => view.kind === 'status')!;
        expect(en(status.pill)).toBe('All checks pass for their own dates');
        // Of one over data the person can't read, its dates aren't known: no line.
        const unread = {
            ...run,
            checks: run.checks.map((one) => ({ ...one, status: 'unknown', reasonCode: 'no_access' })),
        };
        const list = views(definition, unread as unknown as ShownRun).find((view) => view.kind === 'checks')!;
        expect(list.checks.length).toBeGreaterThan(0);
        expect(list.checks.map((check) => check.dates)).toEqual(list.checks.map(() => null));
    });

    it('say nothing of dates on a dashboard without a date range', () => {
        const plain = views(read([]));
        expect(plain.map((view) => view.dates)).toEqual(plain.map(() => null));
        expect(en(plain.find((view) => view.kind === 'status')!.pill)).toBe('All checks pass');
        expect(plain.flatMap((view) => (view.kind === 'checks' ? view.checks : [])).every((one) => !one.dates)).toBe(
            true,
        );
    });

    it('say which range couldn’t be loaded and which one shows, once per try to a screen reader', () => {
        const state = {
            ...{ run, definition, running: false, reading: false, pulls: 0, now: NOW },
            error: { kind: 'failed' as const, code: null, status: 429 },
            rangeFailed: { wanted: days(90), busy: true, n: 2 },
        };
        expect(en(runLine(state)!).replace(/from .*/, 'from T')).toBe(
            'Couldn’t load the last 90 days: too much was asked for at once. The figures are for the last 30 days, from T',
        );
        const first = staleNotice(null, state)!;
        expect(staleNotice(first, state)).toBe(first);
        expect(staleNotice(first, { ...state, running: true })).toBe(first);
        const second = staleNotice(first, { ...state, rangeFailed: { ...state.rangeFailed, n: 3 } });
        expect(second).not.toBe(first);
        expect(en(second!.line)).toBe(en(first.line));
    });
});

describe('its sheet', () => {
    const drawn = (node: ReactElement) => {
        let made!: ReactTestRenderer;
        act(() => {
            made = create(node);
        });
        const byId = (id: string) =>
            made.root.findAll((one) => one.props.testID === id && typeof one.type === 'string');
        return { made, byId, props: (id: string) => byId(id)[0]!.props as Record<string, never> };
    };

    it('applies a common range at once, and two dates only with Apply, never backwards', () => {
        const chosen: QueryWindow[] = [];
        const { made, byId, props } = drawn(
            h(RangeSheet, { range: range()!, choose: (window: QueryWindow) => void chosen.push(window) }),
        );
        expect(props('dashboard-range-last_30_day').accessibilityState).toEqual({ checked: true });
        act(() => (props('dashboard-range-previous_month').onPress as () => void)());
        expect(chosen).toEqual(['previous_month']);
        const pick = (which: string, day: string) => act(() => (props(which).onChange as (to: string) => void)(day));
        expect([props('dashboard-range-from').value, props('dashboard-range-to').value]).toEqual([
            '2026-11-30',
            '2026-12-29',
        ]);
        // Said as dates are, under names, with nothing to clear.
        expect(props('dashboard-range-from')).toMatchObject({ label: 'From', text: 'Nov 30, 2026', required: true });
        pick('dashboard-range-from', '2026-12-31');
        expect(props('dashboard-range-apply').disabled).toBe(true);
        expect(byId('dashboard-range-backwards')).toHaveLength(1);
        pick('dashboard-range-from', '2026-12-01');
        expect(byId('dashboard-range-backwards')).toHaveLength(0);
        expect(chosen).toHaveLength(1);
        act(() => (props('dashboard-range-apply').onPress as () => void)());
        expect(chosen[1]).toEqual({ between: ['2026-12-01', '2026-12-29'] });
        act(() => made.unmount());
    });

    it('offers only the ranges the server says it runs, and names the one its figures are for', () => {
        const offered = (more: object) => range(more)!.groups.map((group) => group.map(({ key }) => key));
        const before = [
            ['last_7_day', 'last_30_day', 'last_90_day', 'this_month', 'ytd', 'trailing_12_months'],
            ['previous_month', 'previous_year'],
        ];
        expect(offered({})).toEqual(before);
        expect(offered({ run: null })).toEqual(before);
        expect(offered({ run: { ...run, windows: NAMED_WINDOWS } })).toEqual([
            ['last_7_day', 'last_30_day', 'last_90_day', 'this_month', 'this_quarter', 'ytd', 'trailing_12_months'],
            ['previous_month', 'previous_quarter', 'previous_year'],
        ]);
        // Asked for a quarter it doesn't know, it answers for the default.
        const view = range({ asked: { range: 'previous_quarter' } })!;
        expect(en(view.value)).toBe('Last quarter');
        expect(en(view.still!)).toBe('Loading. The figures are still for the last 30 days.');
        const after = range({ params: resolveParams(definition, run.params), asked: null })!;
        expect([en(after.value), after.still]).toEqual(['Last 30 days', null]);
    });

    it('tells a screen reader the range and its days on the button', () => {
        const { made, props } = drawn(h(RangeButton, { range: range()!, onPress: () => {} }));
        expect(String(props('dashboard-range').accessibilityLabel).replaceAll(/\s/g, ' ')).toBe(
            'Date range: Last 30 days, Nov 30 – Dec 29, 2026',
        );
        act(() => made.unmount());
    });
});
