// The dashboard definition contract (CB-452): the schema and its rules,
// parameter slots, parameter values, checks and the figures blocks bind.
// The server, the web client and Socio Mobile read the same fixtures.
import { describe, expect, it } from 'vitest';

import { dashboardDetailBody, dashboardRunBody, dashboardStateBody } from '@socio/shared/dashboards/api';
import { formatLimit, formatMoment, formatShare } from '@socio/shared/dashboards/blocks';
import {
    DASHBOARD_SCHEMA_PATH,
    dashboardDefinitionJsonSchema,
    withoutSchemaRef,
    checkDashboardDefinition,
    notSavedYet,
    utf8Length,
    DASHBOARD_BLOCK_TYPES,
    readDashboardDefinition,
    type DashboardCheck,
    type DashboardDefinition,
    readerForm,
    compareCheck,
    countCheck,
} from '@socio/shared/dashboards/definition';
import {
    futureBlockDashboard,
    salesDashboard,
    salesDetail,
    salesRun,
} from '@socio/shared/dashboards/definition-fixtures';
import {
    allowedDifference,
    bindingsFor,
    blockUnverified,
    conditionHolds,
    evaluateCheck,
    type DashboardFigures,
} from '@socio/shared/dashboards/evaluate';
import {
    decodeWindow,
    encodeWindow,
    paramsFromQuery,
    paramsToQuery,
    rememberedParams,
    resolveParams,
} from '@socio/shared/dashboards/params';
import { blockSpec, checkSpec, defaultParams, resolveBlockQuery, runSpecs } from '@socio/shared/dashboards/resolve';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { setActiveLocale } from '@socio/shared/locale';

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const sales = (): DashboardDefinition => json(salesDashboard) as unknown as DashboardDefinition;
const ctx = { workspaceTimeZone: 'America/New_York' };

// oxlint-disable-next-line typescript/no-explicit-any -- the tests edit the fixture's JSON freely
type Json = any;

/** What a problem is, as the clients read it: path, code, English and the parameters their words place. */
const problem = (path: string, code: string, message: string, params?: Record<string, string | number>) => ({
    path,
    code,
    message,
    ...(params ? { params } : {}),
});

/** The problems of `sales()` after `edit`. */
function problemsAfter(edit: (def: Json) => void) {
    const def = sales() as Json;
    edit(def);
    const checked = checkDashboardDefinition(def);
    return checked.ok ? [] : checked.problems;
}

describe('dashboard definitions', () => {
    it('accept the sales fixture, which is plain JSON and uses every block type', () => {
        expect(json(salesDashboard)).toEqual(salesDashboard);
        const checked = checkDashboardDefinition(salesDashboard);
        expect(checked.problems).toEqual([]);
        expect(checked.ok).toBe(true);
        expect(new Set(Object.values(salesDashboard.blocks).map((b) => b.type))).toEqual(
            new Set(DASHBOARD_BLOCK_TYPES),
        );
    });

    it('refuse unknown keys and block types with their paths', () => {
        expect(problemsAfter((d) => (d.blocks.kpis.color = 'red'))).toEqual([
            expect.objectContaining({ path: '$.blocks.kpis' }),
        ]);
        expect(problemsAfter((d) => (d.blocks.notes.type = 'map')).map((p) => p.path)).toEqual(['$.blocks.notes.type']);
    });

    it('place every block exactly once, with one width per block', () => {
        expect(
            problemsAfter((d) => {
                d.layout.rows[1].blocks.push('kpis', 'nothing');
                d.layout.rows[2].widths = [1];
                d.layout.rows.pop();
            }),
        ).toEqual([
            problem('$.layout.rows[1].blocks[1]', 'block_placed_twice', '"kpis" is already in row 1.', {
                name: 'kpis',
                row: 1,
            }),
            problem('$.layout.rows[1].blocks[2]', 'no_block', 'There is no block "nothing".', { name: 'nothing' }),
            problem('$.layout.rows[2].widths', 'widths_per_block', 'Give one width per block, or none.'),
            problem('$.blocks.notes', 'block_not_in_layout', '"notes" isn\'t in the layout.', { name: 'notes' }),
        ]);
    });

    it('keep to the limits', () => {
        const many = problemsAfter((d) => {
            for (let row = 0; row < 8; row++) {
                const names = [0, 1, 2, 3].map((i) => `n${row}_${i}`);
                names.forEach((n) => (d.blocks[n] = { type: 'notes', title: 'N', markdown: '' }));
                d.layout.rows.push({ blocks: names });
            }
        });
        expect(many).toEqual([problem('$.blocks', 'blocks_max', 'Use at most 40 blocks.', { max: 40 })]);
        expect(
            problemsAfter((d) => (d.blocks.notes.markdown = 'x'.repeat(19_000).repeat(14))).map((p) => p.message),
        ).toEqual(['Keep a dashboard under 256 KB.']);
        expect(problemsAfter((d) => (d.blocks.kpis.tiles[1].highlight = true)).map((p) => p.message)).toEqual([
            'Highlight one tile at most.',
        ]);
    });

    it('name only checks, blocks and sources that exist', () => {
        expect(
            problemsAfter((d) => {
                d.blocks.kpis.unverifiedWhen = ['nope'];
                d.blocks.health.checks = ['payouts_match', 'nope'];
                d.blocks.checks.gaps = ['every_region'];
                d.blocks.gap_note.visibleWhen = {
                    all: [
                        { check: 'nope', is: 'fail' },
                        { measure: 'notes.net', lt: 0 },
                    ],
                };
                d.blocks.summary.markdown = '{{ tile.nope.net }} and {{ other.thing }}';
                d.blocks.by_month.table = 'kpis';
                d.blocks.kpis.query.source = 'ledger';
            }),
        ).toEqual([
            problem('$.blocks.kpis.unverifiedWhen[0]', 'no_check', 'There is no check "nope".', { name: 'nope' }),
            problem('$.blocks.kpis.query.source', 'no_source', 'There is no source "ledger".', { name: 'ledger' }),
            problem('$.blocks.health.checks[1]', 'no_check', 'There is no check "nope".', { name: 'nope' }),
            problem('$.blocks.by_month.table', 'not_table_block', '"kpis" isn\'t a table block.', { name: 'kpis' }),
            problem(
                '$.blocks.checks.gaps[0]',
                'gap_not_info',
                '"every_region" isn\'t an informational check (severity "info").',
                { name: 'every_region' },
            ),
            problem(
                '$.blocks.summary.markdown',
                'binding_unknown',
                '"{{ tile.nope.net }}" names no block or check of this dashboard.',
                { written: '{{ tile.nope.net }}' },
            ),
            problem(
                '$.blocks.summary.markdown',
                'binding_unknown',
                '"{{ other.thing }}" names no block or check of this dashboard.',
                { written: '{{ other.thing }}' },
            ),
            problem('$.blocks.gap_note.visibleWhen.all[0].check', 'no_check', 'There is no check "nope".', {
                name: 'nope',
            }),
            problem(
                '$.blocks.gap_note.visibleWhen.all[1].measure',
                'not_query_block',
                '"notes" isn\'t a block with a query.',
                { name: 'notes' },
            ),
        ]);
    });

    it('bind only figures that exist, in a text, a callout and notes', () => {
        expect(
            problemsAfter((d) => {
                d.blocks.summary.markdown =
                    '{{ tile.kpis }} {{ tile.notes.x }} {{ check.payouts_match.rows }} {{ check.every_region.unmatched }}';
                d.blocks.gap_note.markdown = '{{ tile.nope.net }} {{ check.payouts_match }}';
                d.blocks.notes.markdown = '{{ check.every_region.difference }}';
            }),
        ).toEqual([
            problem(
                '$.blocks.summary.markdown',
                'binding_tile_figure',
                '"{{ tile.kpis }}" names no figure: write {{ tile.kpis.<column> }}.',
                { written: '{{ tile.kpis }}', example: '{{ tile.kpis.<column> }}' },
            ),
            problem(
                '$.blocks.summary.markdown',
                'binding_unknown',
                '"{{ tile.notes.x }}" names no block or check of this dashboard.',
                { written: '{{ tile.notes.x }}' },
            ),
            problem(
                '$.blocks.summary.markdown',
                'binding_check_figure',
                '"{{ check.payouts_match.rows }}" names no figure: write {{ check.payouts_match.<figure> }}, where the figure is "left", "right", "difference", or "tolerance".',
                {
                    written: '{{ check.payouts_match.rows }}',
                    example: '{{ check.payouts_match.<figure> }}',
                    figures: 'left, right, difference, tolerance',
                },
            ),
            problem(
                '$.blocks.gap_note.markdown',
                'binding_unknown',
                '"{{ tile.nope.net }}" names no block or check of this dashboard.',
                { written: '{{ tile.nope.net }}' },
            ),
            problem(
                '$.blocks.gap_note.markdown',
                'binding_check_figure',
                '"{{ check.payouts_match }}" names no figure: write {{ check.payouts_match.<figure> }}, where the figure is "left", "right", "difference", or "tolerance".',
                {
                    written: '{{ check.payouts_match }}',
                    example: '{{ check.payouts_match.<figure> }}',
                    figures: 'left, right, difference, tolerance',
                },
            ),
            problem(
                '$.blocks.notes.markdown',
                'binding_check_figure',
                '"{{ check.every_region.difference }}" names no figure: write {{ check.every_region.<figure> }}, where the figure is "rows" or "unmatched".',
                {
                    written: '{{ check.every_region.difference }}',
                    example: '{{ check.every_region.<figure> }}',
                    figures: 'rows, unmatched',
                },
            ),
        ]);
    });

    it('share a query only with a block that has its own', () => {
        expect(
            problemsAfter((d) => {
                d.blocks.by_region.query = { block: 'trend' };
            }),
        ).toEqual([
            problem(
                '$.blocks.by_region.query.block',
                'shared_chain',
                '"trend" reads another block\'s query; name that block instead.',
                { name: 'trend' },
            ),
        ]);
        expect(problemsAfter((d) => (d.blocks.trend.query = { block: 'notes' }))).toEqual([
            problem('$.blocks.trend.query.block', 'not_query_block', '"notes" isn\'t a block with a query.', {
                name: 'notes',
            }),
        ]);
    });

    it('check parameters and their defaults', () => {
        expect(
            problemsAfter((d) => {
                d.parameters[0].default = 'barter';
                d.parameters[1].default = 'this_month';
                d.parameters.push({
                    name: 'range',
                    label: 'Range',
                    kind: 'date_range',
                    default: ['2026-02-01', '2026-01-01'],
                });
                d.parameters.push({
                    name: 'basis',
                    label: 'Again',
                    kind: 'date_range',
                    default: ['2026-01-01', '2026-02-01'],
                });
            }),
        ).toEqual([
            problem('$.parameters[4].name', 'parameter_twice', 'The parameter "basis" is named twice.', {
                name: 'basis',
            }),
            problem('$.parameters[0].default', 'default_not_choice', '"barter" isn\'t one of the choices.', {
                value: 'barter',
            }),
            problem('$.parameters[1].default', 'default_in_choices', 'The default must be one of the choices.'),
            problem(
                '$.parameters[3].default',
                'date_range_order',
                'A date range runs from the earlier date to the later one.',
            ),
        ]);
    });

    it('check every value a switch can take, and slots only where the schema allows them', () => {
        const at = '$.blocks.by_month.query';
        expect(
            problemsAfter((d) => (d.blocks.by_month.query.time.field.cases = { cash: 'paid_on' })).map((p) => [
                p.path,
                p.message,
            ]),
        ).toEqual([[`${at}.time.field.cases`, 'Give the choice "accrual" a field or measure name.']]);
        expect(
            problemsAfter((d) => (d.blocks.by_month.query.time.field.cases.barter = 'x')).map((p) => p.path),
        ).toEqual([`${at}.time.field.cases.barter`]);
        // A switch on a value, a window or a non-choice parameter.
        expect(
            problemsAfter((d) => {
                d.blocks.by_month.query.measures[0].where.value = {
                    $switch: 'basis',
                    cases: { cash: 'a', accrual: 'b' },
                };
                d.blocks.by_month.query.window = { $param: 'basis' };
                d.blocks.by_month.query.time.field.$switch = 'period';
            }).map((p) => p.message),
        ).toEqual([
            '"period" isn\'t a choice; only a choice switches.',
            '"basis" is a choice; a window takes a window or date range parameter.',
            'A switch picks a field or measure name: use it as a field, of or order.',
        ]);
        expect(
            problemsAfter((d) => (d.blocks.by_region.query.filter.value = { $param: 'period' })).map((p) => p.message),
        ).toEqual(['"period" is a window; use it as the query\'s window, not as a value.']);
        expect(
            problemsAfter((d) => (d.blocks.by_region.query.filter.value = { $param: 'nope' })).map((p) => p.message),
        ).toEqual(['There is no parameter "nope".']);
    });

    it("report the query spec's own problems at their place in the definition, once per switch value", () => {
        expect(
            problemsAfter((d) => {
                d.blocks.by_month.query.measures[0].op = 'median';
                d.blocks.by_month.query.time.field.cases.accrual = { coalesce: ['placed_on'] };
            }).map((p) => p.path),
        ).toEqual(['$.blocks.by_month.query.time.field.cases', '$.blocks.by_month.query.measures[0].op']);
        expect(
            problemsAfter((d) => (d.checks[1].count.where = { field: 'region', op: 'is_nothing' })).map((p) => p.path),
        ).toEqual(['$.checks[1].count.where.op']);
        expect(
            new Set(problemsAfter((d) => (d.blocks.by_region.detail.query.groupBy = 'category')).map((p) => p.path)),
        ).toEqual(new Set(['$.blocks.by_region.detail.query.groupBy']));
    });

    it('cap the switch combinations a query can make', () => {
        const problems = problemsAfter((d) => {
            for (const n of ['a', 'b', 'c']) {
                d.parameters.push({
                    name: n,
                    label: n,
                    kind: 'choice',
                    choices: ['1', '2', '3', '4', '5'].map((value) => ({ value, label: value })),
                    default: '1',
                });
            }
            const cases = Object.fromEntries(['1', '2', '3', '4', '5'].map((v) => [v, 'net']));
            d.blocks.by_region.query.sort = ['a', 'b', 'c'].map((n) => ({ field: { $switch: n, cases } }));
        });
        expect(problems).toEqual([
            problem(
                '$.blocks.by_region.query',
                'too_many_queries',
                'Its parameters make more than 64 queries; use fewer.',
                { max: 64 },
            ),
        ]);
    });
    it('check every value a filter value’s choice parameter offers, not just its default', () => {
        // Three choices of five values in filter values make 125 queries, each checked: too many.
        const problems = problemsAfter((d) => {
            for (const n of ['a', 'b', 'c']) {
                d.parameters.push({
                    name: n,
                    label: n,
                    kind: 'choice',
                    choices: ['1', '2', '3', '4', '5'].map((value) => ({ value, label: value })),
                    default: '1',
                });
            }
            d.blocks.by_region.query.filter = {
                all: ['a', 'b', 'c'].map((n) => ({ field: 'region', op: 'is', value: { $param: n } })),
            };
        });
        expect(problems).toEqual([
            problem(
                '$.blocks.by_region.query',
                'too_many_queries',
                'Its parameters make more than 64 queries; use fewer.',
                { max: 64 },
            ),
        ]);
    });
});

describe('hostile definitions', () => {
    it('take a parameter only in a filter value or a window, never as a field', () => {
        expect(problemsAfter((d) => (d.blocks.by_region.query.measures[1].field = { $param: 'channel' }))).toEqual([
            problem(
                '$.blocks.by_region.query.measures[1].field',
                'parameter_misplaced',
                'A parameter fills a filter value or a window; to pick a field or measure, use a $switch.',
            ),
        ]);
        expect(
            problemsAfter((d) => (d.blocks.by_region.query.groupBy = [{ field: { $param: 'basis' } }])).map(
                (p) => p.path,
            ),
        ).toEqual(['$.blocks.by_region.query.groupBy[0].field']);
        // Inside a segment rule's condition, a value is still a value.
        expect(
            problemsAfter(
                (d) =>
                    (d.blocks.by_region.query.segments = {
                        name: 'kind',
                        rules: [
                            { label: 'Picked', when: { field: 'channel', op: 'is', value: { $param: 'channel' } } },
                        ],
                        other: 'Other',
                    }),
            ),
        ).toEqual([]);
        // Never inside a token a value holds: its shape would change with the viewer's choice.
        const inToken = problemsAfter((d) => {
            d.parameters.push({
                name: 'unit',
                label: 'Unit',
                kind: 'choice',
                choices: [
                    { value: 'month', label: 'Month' },
                    { value: 'fortnight', label: 'Fortnight' },
                ],
                default: 'month',
            });
            d.blocks.by_region.query.filter = {
                field: 'placed_on',
                op: 'after',
                value: { relative: 'past', count: 1, unit: { $param: 'unit' } },
            };
        });
        expect(inToken).toContainEqual(
            problem(
                '$.blocks.by_region.query.filter.value.unit',
                'parameter_misplaced',
                'A parameter fills a filter value or a window; to pick a field or measure, use a $switch.',
            ),
        );
        // Nor inside an item of a list value.
        expect(
            problemsAfter(
                (d) =>
                    (d.blocks.by_region.query.filter = {
                        field: 'placed_on',
                        op: 'is_any_of',
                        value: [{ relative: 'past', count: { $param: 'channel' }, unit: 'month' }],
                    }),
            ).map((p) => p.path),
        ).toContain('$.blocks.by_region.query.filter.value[0].count');
    });

    it('check every window a list’s parameter offers, not just its default', () => {
        // The default (trailing 12 months) passes; a viewer picking "previous_year" would list it twice.
        const twice = problemsAfter((d) => (d.blocks.kpis.query.windows = [{ $param: 'period' }, 'previous_year']));
        expect(twice.map((p) => p.path)).toEqual([expect.stringMatching(/^\$\.blocks\.kpis\.query\.windows/)]);
        expect(problemsAfter((d) => (d.blocks.kpis.query.windows = [{ $param: 'period' }]))).toEqual([]);
        // A window any value can fill could repeat another: it needs choices in a list.
        const open = problemsAfter((d) => {
            d.parameters.push({
                name: 'range',
                label: 'Range',
                kind: 'date_range',
                default: ['2026-01-01', '2026-03-31'],
            });
            d.blocks.kpis.query.windows = [{ $param: 'range' }, 'previous_year'];
        });
        expect(open).toEqual([
            problem(
                '$.blocks.kpis.query.windows',
                'windows_need_choices',
                'In a list of windows, "range" needs choices, so each one can be checked.',
                { name: 'range' },
            ),
        ]);
    });

    it('run by quarters, and are read with them, but not saved with them yet', () => {
        const range = { name: 'range', label: 'Dates', kind: 'window', default: 'this_quarter', remember: 'url' };
        const d = sales() as DashboardDefinition;
        // The same words where they aren't a window: a filter's period, a setting's value.
        const choices = ['previous_quarter', 'this_quarter'].map((value) => ({ value, label: value }));
        d.parameters!.push({ name: 'which', label: 'Which', kind: 'choice', choices, default: 'this_quarter' });
        d.sources.orders!.verified = {
            field: 'placed_on',
            op: 'within',
            value: { period: 'previous_quarter' },
        } as never;
        expect(notSavedYet(d)).toEqual([]);

        d.parameters!.push(
            range as never,
            { ...range, name: 'some', choices: ['ytd', 'previous_quarter'], default: 'ytd' } as never,
        );
        Object.assign((d.blocks.kpis as { query: object }).query, {
            window: 'previous_quarter',
            windows: ['ytd', 'this_quarter'],
        });
        d.checks = [
            { name: 'c', label: 'C', share: { source: 'orders', where: {}, max: 0, window: 'this_quarter' } },
        ] as never;
        expect(notSavedYet(d).map(({ path, params }) => [path, params!.window])).toEqual([
            ['$.parameters[4].default', 'this_quarter'],
            ['$.parameters[5].choices[1]', 'previous_quarter'],
            ['$.blocks.kpis.query.window', 'previous_quarter'],
            ['$.blocks.kpis.query.windows[1]', 'this_quarter'],
            ['$.checks[0].share.window', 'this_quarter'],
        ]);
        // The release after this one saves them: this one, brought back by a rollback, still reads them.
        expect(readDashboardDefinition(d)!.parameters!.map(({ name }) => name)).toContain('range');
        expect(resolveParams(d)).toMatchObject({ range: 'this_quarter' });
        // An editor isn't told of them either.
        const schema = JSON.stringify(dashboardDefinitionJsonSchema());
        expect(schema).toContain('"trailing_12_months"');
        expect(schema).not.toContain('"this_quarter","previous_quarter"');
    });

    it('run a window and its comparison windows as two specs', () => {
        const kpis = blockSpec(sales() as DashboardDefinition, 'kpis', defaultParams(sales()), ctx);
        const specs = kpis?.ok ? runSpecs(kpis.spec) : [];
        expect(specs.map((s) => [s.window, s.windows])).toEqual([
            ['trailing_12_months', undefined],
            [undefined, ['previous_year']],
        ]);
    });

    it('keep a source’s verified filter fixed', () => {
        const message = 'A source’s verified filter is fixed: put a parameter or switch in a block’s filter instead.';
        for (const value of [{ $param: 'channel' }, { $param: 'nope' }, { $param: 'period' }]) {
            expect(
                problemsAfter((d) => (d.sources.orders.verified = { field: 'channel', op: 'is', value })),
            ).toContainEqual({ path: '$.sources.orders.verified.value', code: 'verified_fixed', message });
        }
        expect(
            problemsAfter(
                (d) =>
                    (d.sources.orders.verified = {
                        all: [
                            { field: 'status', op: 'is', value: 'settled' },
                            { field: 'channel', op: 'is_any_of', value: [{ $param: 'channel' }] },
                        ],
                    }),
            ),
        ).toContainEqual({ path: '$.sources.orders.verified.all[1].value[0]', code: 'verified_fixed', message });
    });

    it('reserve the names a plain object already has', () => {
        for (const name of ['__proto__', 'constructor', 'toString']) {
            const problems = problemsAfter((d) =>
                Object.defineProperty(d.parameters, d.parameters.length, {
                    value: { ...d.parameters[0], name },
                    enumerable: true,
                    writable: true,
                    configurable: true,
                }),
            );
            expect(problems.map((p) => p.message)).toContain('This name is reserved: choose another.');
        }
        // So a request can't carry a value the record schema would drop.
        expect(dashboardRunBody.safeParse(JSON.parse('{"params":{"__proto__":"store"}}')).data?.params).toEqual({});
    });

    it('report deep nesting as a problem instead of overflowing the stack', () => {
        let filter: unknown = { field: 'region', op: 'is_empty' };
        for (let i = 0; i < 1_000; i++) {
            filter = { all: [filter] };
        }
        const deep = {
            ...sales(),
            blocks: {
                ...sales().blocks,
                by_region: { ...sales().blocks.by_region, query: { source: 'orders', filter } },
            },
        };
        const checked = checkDashboardDefinition(deep);
        expect(checked.ok).toBe(false);
        expect(checked.problems).toEqual([expect.objectContaining({ message: 'Nest at most 32 levels deep.' })]);
        expect(readDashboardDefinition(deep)).toBeNull();
    });

    it('never take a prototype key for a block, check or case', () => {
        expect(problemsAfter((d) => d.layout.rows[1].blocks.push('constructor')).map((p) => p.message)).toEqual([
            'This name is reserved: choose another.',
        ]);
        const proto = JSON.parse(
            JSON.stringify(salesDashboard)
                .replace('"notes":{"type":"notes"', '"__proto__":{"type":"notes"')
                .replace('"blocks":["notes"]', '"blocks":["__proto__"]'),
        );
        expect(checkDashboardDefinition(proto)).toEqual({
            ok: false,
            problems: [
                {
                    path: '$.blocks.__proto__',
                    code: 'reserved_name',
                    message: '"__proto__" is a reserved name.',
                },
            ],
        });
        expect(readDashboardDefinition(proto)).toBeNull();
        expect(
            problemsAfter(
                (d) =>
                    (d.blocks.by_month.query.time.field.cases = {
                        cash: 'paid_on',
                        accrual: 'placed_on',
                        constructor: 'x',
                    }),
            ).map((p) => p.path),
        ).toEqual(['$.blocks.by_month.query.time.field.cases.constructor']);
        // A parameter named like a prototype member (refused at save) still takes its default, not Object's.
        const def = sales();
        def.parameters!.push({
            name: 'constructor',
            label: 'C',
            kind: 'choice',
            choices: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' },
            ],
            default: 'a',
        });
        const resolved = resolveBlockQuery(
            def,
            { source: 'orders', filter: { field: 'channel', op: 'is', value: { $param: 'constructor' } } },
            {},
            ctx,
        );
        expect(resolved.ok && resolved.spec.filter).toEqual({ field: 'channel', op: 'is', value: 'a' });
    });

    it('count the size limit in UTF-8 bytes', () => {
        const wide = problemsAfter((d) => {
            for (let i = 0; i < 5; i++) {
                d.blocks[`wide${i}`] = { type: 'notes', title: 'Wide', markdown: '界'.repeat(20_000) };
                d.layout.rows.push({ blocks: [`wide${i}`] });
            }
        });
        expect(wide).toEqual([problem('$', 'dashboard_too_large', 'Keep a dashboard under 256 KB.', { kb: 256 })]);
        expect(utf8Length('a界😀')).toBe(1 + 3 + 4);
    });
});

describe('resolving a block', () => {
    const def = sales();

    it("fills each slot with the viewer's values, in the workspace zone by default", () => {
        const values = { ...defaultParams(def), basis: 'accrual', period: 'ytd', channel: 'in_store' };
        const month = blockSpec(def, 'by_month', values, ctx);
        expect(month).toMatchObject({ runs: 'by_month', ok: true });
        const spec = month!.ok ? month!.spec : null;
        expect(spec?.time).toEqual({ field: 'placed_on', bucket: 'month' });
        expect(spec?.window).toBe('ytd');
        expect(spec?.timeZone).toBe('America/New_York');
        expect(spec?.source).toEqual(salesDashboard.sources.orders);
        const region = blockSpec(def, 'by_region', values, ctx);
        expect(region?.ok && region.spec.filter).toEqual({ field: 'channel', op: 'is', value: 'in_store' });
    });

    it('runs a shared query once, under the block that owns it', () => {
        expect(blockSpec(def, 'trend', defaultParams(def), ctx)).toMatchObject({ runs: 'by_month', ok: true });
        expect(blockSpec(def, 'notes', defaultParams(def), ctx)).toBeNull();
        expect(blockSpec(def, 'nothing', defaultParams(def), ctx)).toBeNull();
    });

    it('gives a date range as a window and as a between value, and spreads list parameters', () => {
        const withRange = {
            ...def,
            timeZone: 'Europe/Paris',
            parameters: [
                ...def.parameters!,
                {
                    name: 'range',
                    label: 'Range',
                    kind: 'date_range' as const,
                    default: ['2026-01-01', '2026-03-31'] as [string, string],
                },
            ],
        };
        const resolved = resolveBlockQuery(
            withRange,
            {
                source: 'orders',
                time: { field: 'paid_on' },
                window: { $param: 'range' },
                windows: [{ $param: 'range' }, 'previous_year'],
                filter: {
                    all: [
                        { field: 'paid_on', op: 'between', value: { $param: 'range' } },
                        { field: 'channel', op: 'is_any_of', value: [{ $param: 'channel' }, 'wholesale'] },
                    ],
                },
                measures: [{ name: 'n', op: 'count' }],
            },
            { range: ['2026-02-01', '2026-02-28'] },
            ctx,
        );
        expect(resolved.ok && resolved.spec).toMatchObject({
            window: { between: ['2026-02-01', '2026-02-28'] },
            windows: [{ between: ['2026-02-01', '2026-02-28'] }, 'previous_year'],
            filter: {
                all: [
                    { field: 'paid_on', op: 'between', value: ['2026-02-01', '2026-02-28'] },
                    { field: 'channel', op: 'is_any_of', value: ['online', 'wholesale'] },
                ],
            },
            timeZone: 'Europe/Paris',
        });
    });

    it('makes each side of a check one aggregate', () => {
        const [compare, count] = def.checks! as [DashboardCheck, DashboardCheck];
        const left = checkSpec(def, compare, 'left', defaultParams(def), ctx);
        expect(left.ok && left.spec).toMatchObject({
            source: salesDashboard.sources.orders,
            measures: [{ name: 'value', op: 'sum', field: 'net' }],
            window: 'previous_month',
        });
        const right = checkSpec(def, compare, 'right', defaultParams(def), ctx);
        expect(right.ok && right.spec.source).toEqual(salesDashboard.sources.payouts);
        const rows = checkSpec(def, count, 'count', defaultParams(def), ctx);
        expect(rows.ok && rows.spec.measures).toEqual([
            { name: 'rows', op: 'count' },
            { name: 'unmatched', op: 'count', where: { field: 'region', op: 'is_empty' } },
        ]);
    });

    it('take a switch in a compared measure’s filter, checked for every choice', () => {
        const switched = sales() as Json;
        switched.checks[0].compare.left.measure.where = {
            field: { $switch: 'basis', cases: { cash: 'paid_on', accrual: 'placed_on' } },
            op: 'is_empty',
        };
        const checked = checkDashboardDefinition(switched);
        expect(checked.ok).toBe(true);
        const def = (checked as { definition: DashboardDefinition }).definition;
        for (const [basis, field] of [
            ['cash', 'paid_on'],
            ['accrual', 'placed_on'],
        ]) {
            const left = checkSpec(def, def.checks![0]!, 'left', { ...defaultParams(def), basis: basis! }, ctx);
            expect(left.ok && left.spec.measures).toEqual([
                { name: 'value', op: 'sum', field: 'net', where: { field, op: 'is_empty' } },
            ]);
        }
        // A switch missing a case is reported where it is.
        switched.checks[0].compare.left.measure.where.field.cases = { cash: 'paid_on' };
        expect(problemsAfter((d) => Object.assign(d, switched)).map((p) => p.path)).toEqual([
            '$.checks[0].compare.left.measure.where.field.cases',
        ]);
    });
});

describe('parameter values', () => {
    const def = sales();

    it('start at the defaults, then take each layer a parameter accepts', () => {
        expect(resolveParams(def)).toEqual({ basis: 'cash', period: 'trailing_12_months', channel: 'online' });
        expect(
            resolveParams(
                def,
                { basis: 'accrual', period: 'previous_year', channel: 'barter' },
                { period: 'this_month', basis: 'cash', unknown: 'x' },
                null,
            ),
        ).toEqual({ basis: 'cash', period: 'previous_year', channel: 'online' });
        // A window parameter without choices takes any window; the prototype is never read.
        const open = { parameters: [{ name: 'w', label: 'W', kind: 'window' as const, default: 'ytd' as const }] };
        expect(resolveParams(open, { w: { last_n: { count: 3, unit: 'month' } } })).toEqual({
            w: { last_n: { count: 3, unit: 'month' } },
        });
        expect(resolveParams(open, JSON.parse('{"__proto__": {"w": "previous_year"}}'))).toEqual({ w: 'ytd' });
    });

    it('carry link parameters in the query string and round-trip every window', () => {
        for (const w of [
            'ytd',
            { last_n: { count: 3, unit: 'month' } },
            { between: ['2026-01-01', '2026-03-31'] },
        ] satisfies QueryWindow[]) {
            expect(decodeWindow(encodeWindow(w))).toEqual(w);
        }
        expect(decodeWindow('last_3_fortnight')).toBeUndefined();
        expect(decodeWindow('2026-02-30..2026-03-01')).toBeUndefined();
        const values = { basis: 'accrual', period: 'ytd', channel: 'online' };
        expect(paramsToQuery(def, values)).toEqual({ 'param.period': 'ytd' });
        expect(paramsToQuery(def, defaultParams(def))).toEqual({});
        expect(paramsFromQuery(def, { 'param.period': 'ytd', 'param.basis': 'accrual' })).toEqual({ period: 'ytd' });
        expect(paramsFromQuery(def, { 'param.period': 'this_month' })).toEqual({});
        expect(rememberedParams(def, values)).toEqual({ basis: 'accrual', channel: 'online' });
    });

    it('keep parameters named like the prototype’s keys as their own values', () => {
        const named = {
            parameters: [
                {
                    name: '__proto__',
                    label: 'Channel',
                    kind: 'choice' as const,
                    choices: [
                        { value: 'online', label: 'Online' },
                        { value: 'store', label: 'Store' },
                    ],
                    default: 'online',
                    remember: 'url' as const,
                },
                {
                    name: 'constructor',
                    label: 'Period',
                    kind: 'window' as const,
                    default: 'ytd' as const,
                    remember: 'url' as const,
                },
                { name: 'toString', label: 'Kept', kind: 'window' as const, default: 'ytd' as const },
            ],
        };
        // A link round-trips a `__proto__` parameter.
        const query = paramsToQuery(named, resolveParams(named, JSON.parse('{"__proto__": "store"}')));
        expect(query).toEqual({ 'param.__proto__': 'store' });
        const back = resolveParams(named, paramsFromQuery(named, query));
        expect(Object.hasOwn(back, '__proto__') && back['__proto__']).toBe('store');
        expect(Object.getPrototypeOf(paramsFromQuery(named, query))).toBe(Object.prototype);
        // Missing values are missing, never the prototype's.
        expect(paramsToQuery(named, {})).toEqual({});
        expect(rememberedParams(named, {})).toEqual({});
    });
});

describe('checks', () => {
    const [compare, count, info] = sales().checks!;

    it('pass within the larger of the absolute and relative tolerance', () => {
        expect(allowedDifference({ abs: 100, rel: 0.001 }, 500_000, 499_000)).toBe(500);
        expect(evaluateCheck(compare!, { left: 500_000, right: 499_600 }, 1)).toMatchObject({
            status: 'pass',
            difference: 400,
            tolerance: 500,
        });
        expect(evaluateCheck(compare!, { left: 1_000, right: 850 }, 1)).toMatchObject({
            status: 'fail',
            difference: 150,
        });
        expect(evaluateCheck(compare!, { left: 0.3, right: 0.1 + 0.2 }, 1, {})).toMatchObject({ status: 'pass' });
        // No tolerance means none: a difference of one on a billion fails.
        const exact = { ...compare!, compare: { ...(compare as Json).compare, tolerance: undefined } };
        expect(evaluateCheck(exact, { left: 1_000_000_000, right: 999_999_999 }, 1)).toMatchObject({
            status: 'fail',
            difference: 1,
            tolerance: 0,
        });
        expect(evaluateCheck(exact, { left: 0.3, right: 0.1 + 0.2 }, 1).status).toBe('pass');
    });

    it('are unknown, never passing, when a side is missing', () => {
        expect(evaluateCheck(compare!, { left: 10, right: null }, 1, { reason: 'payouts' })).toEqual({
            name: 'payouts_match',
            label: 'Payouts match orders',
            status: 'unknown',
            left: 10,
            right: null,
            reason: 'payouts',
            at: 1,
        });
        expect(evaluateCheck(count!, {}, 1).status).toBe('unknown');
        expect(evaluateCheck(compare!, { left: Number.NaN, right: 1 }, 1).status).toBe('unknown');
    });

    it('count against zero, nonzero or a ceiling', () => {
        expect(evaluateCheck(count!, { rows: 10, unmatched: 0 }, 1)).toMatchObject({
            status: 'pass',
            rows: 10,
            unmatched: 0,
        });
        expect(evaluateCheck(count!, { rows: 10, unmatched: 2 }, 1).status).toBe('fail');
        expect(evaluateCheck(info!, { rows: 10, unmatched: 1_000 }, 1)).toMatchObject({
            status: 'pass',
            severity: 'info',
        });
        expect(evaluateCheck(info!, { rows: 10, unmatched: 1_001 }, 1).status).toBe('fail');
        expect(
            evaluateCheck({ ...count!, count: { ...(count as Json).count, expect: 'nonzero' } }, { unmatched: 0 }, 1)
                .status,
        ).toBe('fail');
    });
});

describe('figures from a run', () => {
    const def = sales();
    const answers = (checks = salesRun.checks): DashboardFigures => ({
        results: Object.fromEntries(
            Object.entries(salesRun.blocks).map(([name, a]) => [name, a.status === 'ok' ? a.result : undefined]),
        ),
        checks,
    });

    it('mark a block unverified unless its checks pass', () => {
        expect(blockUnverified(def.blocks.kpis!, answers())).toBe(true);
        const passing = salesRun.checks.map((c) => ({ ...c, status: 'pass' as const }));
        expect(blockUnverified(def.blocks.kpis!, answers(passing))).toBe(false);
        expect(blockUnverified(def.blocks.by_month!, answers())).toBe(false);
        expect(blockUnverified(def.blocks.kpis!, answers([]))).toBe(true);
    });

    it('hold right at their limit for a whole number past 2^53, which comes as its digits', () => {
        const kpis = salesRun.blocks.kpis;
        const limit = Number.MAX_SAFE_INTEGER;
        const holds = (net: string, condition: object) => {
            const result = { ...(kpis as Extract<typeof kpis, { status: 'ok' }>).result, totals: { net } };
            return conditionHolds({ measure: 'kpis.net', ...condition }, { ...answers(), results: { kpis: result } });
        };
        expect(holds('9007199254740992', { gt: limit })).toBe(true);
        expect(holds('9007199254740992', { eq: limit + 1 })).toBe(true);
        // As a number it is the limit itself.
        expect(holds('9007199254740993', { eq: limit + 1 })).toBe(false);
        expect(holds('9007199254740993', { lte: limit + 1 })).toBe(false);
        expect(holds('9007199254740993', { gt: limit + 1 })).toBe(true);
        expect(holds('-9007199254740993', { gte: -limit - 1 })).toBe(false);
    });

    it('show callouts and warn tiles by their conditions, never on a missing figure', () => {
        const failing = salesRun.checks.map((c) =>
            c.name === 'payouts_match' ? { ...c, status: 'fail' as const } : c,
        );
        expect(conditionHolds({ check: 'payouts_match', is: 'fail' }, answers())).toBe(false);
        expect(conditionHolds({ check: 'payouts_match', is: 'fail' }, answers(failing))).toBe(true);
        expect(conditionHolds({ measure: 'kpis.net', gt: 0 }, answers())).toBe(true);
        expect(conditionHolds({ measure: 'kpis.net', gt: 0, lt: 1 }, answers())).toBe(false);
        expect(conditionHolds({ measure: 'checks.net', lt: 1 }, answers())).toBe(false);
        expect(conditionHolds({ measure: 'kpis.nothing', lt: 1 }, answers())).toBe(false);
        expect(
            conditionHolds(
                {
                    any: [
                        { measure: 'kpis.nothing', lt: 1 },
                        { check: 'every_region', is: 'pass' },
                    ],
                },
                answers(),
            ),
        ).toBe(true);
    });

    it('bind figures by their kind, leaving out what is missing', () => {
        setActiveLocale('en-US');
        const checks = [
            ...salesRun.checks.slice(1),
            {
                name: 'payouts_match',
                label: 'Payouts match orders',
                status: 'fail' as const,
                left: 1_000,
                right: 850.5,
                difference: 149.5,
                format: { kind: 'currency' as const, currency: 'USD' },
                at: 1,
            },
        ];
        expect(
            bindingsFor(
                '{{ tile.kpis.net }} {{ check.payouts_match.difference }} {{ check.every_region.rows }} {{ tile.kpis.nothing }} {{ check.payouts_match.label }} {{ tile.notes.x }}',
                answers(checks),
            ),
        ).toEqual({
            'tile.kpis.net': '$1,418,240',
            'check.payouts_match.difference': '$149.50',
            'check.every_region.rows': '18,204',
        });
    });
});

describe('reading a stored definition', () => {
    it('keeps a block of an unknown type as unsupported, with its title', () => {
        const read = readDashboardDefinition(json(futureBlockDashboard));
        expect(read?.blocks.map).toEqual({ type: 'unsupported', was: 'map', title: 'Orders on a map' });
        expect(read?.blocks.kpis).toEqual(salesDashboard.blocks.kpis);
        expect(Object.keys(read!.blocks)).toEqual(Object.keys(futureBlockDashboard.blocks));
    });

    it("reads a newer schema, leaving out parameters and checks it can't read", () => {
        const newer = json({
            ...salesDashboard,
            schema: 2,
            surprise: true,
            sources: { ...salesDashboard.sources, lake: { warehouse: 'w1' } },
            layout: { ...salesDashboard.layout, gap: 'wide' },
            parameters: [...salesDashboard.parameters, { name: 'place', kind: 'map_area', default: null }],
            checks: [...salesDashboard.checks, { name: 'later', label: 'Later', trend: {} }],
        });
        const read = readDashboardDefinition(newer);
        expect(read?.layout.rows).toEqual(salesDashboard.layout.rows);
        expect(read?.parameters?.map((p) => p.name)).toEqual(['basis', 'period', 'channel']);
        expect(read?.checks?.map((c) => c.name)).toEqual(['payouts_match', 'every_region', 'no_region_date']);
        expect(readDashboardDefinition({ title: 'No blocks' })).toBeNull();
        expect(readDashboardDefinition('nope')).toBeNull();
    });
});

describe('route bodies', () => {
    it('take parameter values, blocks and open rows, and nothing else', () => {
        expect(
            dashboardRunBody.safeParse({
                params: { period: { between: ['2026-01-01', '2026-01-31'] } },
                blocks: ['kpis'],
            }).success,
        ).toBe(true);
        expect(dashboardRunBody.safeParse({ params: { basis: 'cash; drop' } }).success).toBe(false);
        expect(dashboardRunBody.safeParse({ spec: {} }).success).toBe(false);
        expect(dashboardDetailBody.safeParse({ block: 'by_region', row: '["West"]' }).success).toBe(true);
        expect(
            dashboardStateBody.safeParse({ open: { by_region: ['["West"]'] }, params: { basis: 'cash' } }).success,
        ).toBe(true);
        expect(dashboardStateBody.safeParse({ open: { 'by region': [] } }).success).toBe(false);
    });

    it('fixtures are plain JSON', () => {
        expect(json(salesRun)).toEqual(salesRun);
        expect(json(salesDetail)).toEqual(salesDetail);
    });
});

describe('the definition’s JSON Schema ($schema)', () => {
    const base = () => structuredClone(salesDashboard) as Record<string, unknown>;

    it('accepts the served path or that path on any origin, and never keeps it', () => {
        for (const ref of [DASHBOARD_SCHEMA_PATH, `https://socio.example.com${DASHBOARD_SCHEMA_PATH}`]) {
            const checked = checkDashboardDefinition({ ...base(), $schema: ref });
            expect(checked.ok).toBe(true);
            expect(checked).toEqual(checkDashboardDefinition(base()));
        }
    });

    it('refuses another address and keeps an earlier definition without it valid', () => {
        for (const ref of ['https://evil.example.com/other.json', `${DASHBOARD_SCHEMA_PATH}?x=1`, 7]) {
            expect(checkDashboardDefinition({ ...base(), $schema: ref }).ok).toBe(false);
        }
        expect(checkDashboardDefinition(base()).ok).toBe(true);
    });

    it('takes it off the top level only, and leaves alone what isn’t a definition', () => {
        const kept = { schema: 1, blocks: { $schema: 'a name' } };
        expect(withoutSchemaRef({ $schema: 'x', ...kept })).toEqual(kept);
        expect(withoutSchemaRef(kept)).toBe(kept);
        expect([null, 'x', 7].map(withoutSchemaRef)).toEqual([null, 'x', 7]);
    });

    it('generates a schema from the definition, with the version’s address', () => {
        const json = dashboardDefinitionJsonSchema() as { $id: string; properties: Record<string, unknown> };
        expect(json.$id).toBe(DASHBOARD_SCHEMA_PATH);
        expect(Object.keys(json.properties)).toEqual(
            expect.arrayContaining(['$schema', 'schema', 'blocks', 'sources']),
        );
    });

    it('describes the fields, which editors show on hover', () => {
        const { properties } = dashboardDefinitionJsonSchema() as {
            properties: Record<string, { description?: string }>;
        };
        for (const [name, field] of Object.entries(properties)) {
            expect(field.description, name).toBeTruthy();
        }
        // Further in, a name means what it means there.
        const json = JSON.stringify(dashboardDefinitionJsonSchema());
        expect(json).toContain('Which direction of change is good.');
        expect(json.split('A line under the title.')).toHaveLength(2);
    });
});

it('takes onFail on a check, except blocking on an informational one', () => {
    const withChecks = (extra: Record<string, unknown>) => ({
        ...salesDashboard,
        checks: salesDashboard.checks!.map((check) => ({ ...check, ...extra })),
    });
    expect(checkDashboardDefinition(withChecks({ onFail: 'mark' })).ok).toBe(true);
    expect(checkDashboardDefinition(withChecks({ onFail: 'stop' })).ok).toBe(false);
    const informational = salesDashboard.checks!.findIndex((check) => 'severity' in check);
    const name = salesDashboard.checks![informational]!.name;
    expect(checkDashboardDefinition(withChecks({ onFail: 'block' })).problems).toEqual([
        {
            path: `$.checks[${informational}].onFail`,
            code: 'info_never_blocks',
            message: `"${name}" is informational (severity "info"), so it can't block publishing: remove one of the two.`,
            params: { name },
        },
    ]);
    // A reader's form has every check, without the key; nothing else is copied or changed.
    expect(readerForm(withChecks({ onFail: 'mark' }))).toEqual(salesDashboard);
    expect(readerForm(salesDashboard)).toBe(salesDashboard);
    expect(readerForm(null)).toBeNull();
});

describe('a share check', () => {
    const share = (extra: Record<string, unknown> = {}) => ({
        source: 'orders',
        where: { field: 'region', op: 'is_empty' },
        of: { op: 'count' },
        max: 0.02,
        ...extra,
    });
    const check = (extra: Record<string, unknown> = {}, base: Record<string, unknown> = {}) =>
        ({ name: 'has_region', label: 'Orders have a region', ...base, share: share(extra) }) as DashboardCheck;
    const sum = { of: { op: 'sum', field: 'amount' } };
    const withCheck = (c: unknown) => ({ ...sales(), checks: [...sales().checks!, c] });
    const problemsOf = (extra: Record<string, unknown>) =>
        checkDashboardDefinition(json(withCheck(check(extra)))).problems.map((p) => p.path);

    it('is checked where the author wrote it, each problem once', () => {
        expect(problemsOf({})).toEqual([]);
        expect(problemsOf(sum)).toEqual([]);
        expect(problemsOf({ ...sum, where: { field: 'region', op: 'nope' } })).toEqual(['$.checks[3].share.where.op']);
        expect(problemsOf({ of: { op: 'sum', field: 3 } })).toEqual(['$.checks[3].share.of.field']);
        expect(problemsOf({ of: { op: 'avg', field: 'amount' } })).toEqual(['$.checks[3].share.of.op']);
        expect(problemsOf({ where: undefined })).toEqual(['$.checks[3].share.where']);
        expect(problemsOf({ source: 'nope' })).toEqual(['$.checks[3].share.source']);
        expect(problemsOf({ max: 0.0123456789 })).toEqual([]);
        expect(problemsOf({ max: 0.02000000000000006 })).toEqual(['$.checks[3].share.max']);
        // A percentage written as a whole number, 1 included, would never fail.
        expect(checkDashboardDefinition(withCheck(check({ max: 1 }))).problems[0]).toMatchObject({
            path: '$.checks[3].share.max',
            message: 'Write the limit as a fraction below 1: 0.02 is 2%.',
        });
    });

    it('passes up to its limit, and is unknown with nothing to divide or amounts of both signs', () => {
        const rows = (unmatched: number, all: number, extra = {}) =>
            evaluateCheck(check(extra), { rows: all, unmatched }, 1);
        expect(rows(2, 100)).toMatchObject({ status: 'pass', share: 0.02, max: 0.02, rows: 100, unmatched: 2 });
        expect(rows(3, 100).status).toBe('fail');
        expect(rows(0, 100, { max: 0 }).status).toBe('pass');
        // Rounding is allowed for in proportion to the limit: none at 0.
        const tiny = (part: number, max: number) =>
            evaluateCheck(check({ ...sum, max }), { rows: 9, unmatched: 1, whole: 1, part, lowest: 0, highest: 1 }, 1);
        expect([tiny(1e-16, 0).status, tiny(3e-16, 1e-16).status]).toEqual(['fail', 'fail']);
        expect(tiny(0.1 + 0.2, 0.3).status).toBe('pass');
        expect(rows(0, 0)).toMatchObject({ status: 'unknown', reasonCode: 'nothing_to_check' });
        expect(evaluateCheck(check(), {}, 1, { reasonCode: 'query_failed' })).toMatchObject({
            status: 'unknown',
            reasonCode: 'query_failed',
        });
        const amounts = (whole: number | null, part: number | null, lowest: number | null, highest: number | null) =>
            evaluateCheck(check(sum), { rows: 9, unmatched: 1, whole, part, lowest, highest }, 1);
        expect(amounts(200, 50, 0, 90)).toMatchObject({ status: 'fail', share: 0.25, whole: { value: 200 } });
        expect(amounts(-200, -50, -90, -1)).toMatchObject({ status: 'fail', share: 0.25 });
        expect(amounts(200, null, 1, 90)).toMatchObject({ status: 'pass', share: 0 });
        expect(amounts(200, 0, -50, 90)).toMatchObject({ status: 'unknown', reasonCode: 'mixed_signs' });
        const none = check({ ...sum, max: 0 });
        for (const sign of [1, -1]) {
            // Too small a part for the division to show is still over a limit of none.
            const figures = { whole: sign * 1e308, part: sign * 1e-100, lowest: sign, highest: sign };
            expect(evaluateCheck(none, { rows: 2, unmatched: 1, ...figures }, 1).status).toBe('fail');
        }
        // A sum past the largest number divides to 0: no result, never a pass.
        expect(amounts(Infinity, 1, 1, 1e308)).toMatchObject({ status: 'unknown', reasonCode: 'query_failed' });
        expect(amounts(Infinity, Infinity, 1, 1e308).status).toBe('unknown');
        expect(amounts(0, 0, 0, 0).reasonCode).toBe('nothing_to_check');
        expect(amounts(null, null, null, null).reasonCode).toBe('nothing_to_check');
    });

    it('never shows a share as the limit, nothing or everything when it isn’t', () => {
        setActiveLocale('en-US');
        expect([formatShare(0.1129, 0.02), formatShare(0.02, 0.02), formatShare(0.0204, 0.02)]).toEqual([
            '11.3%',
            '2%',
            '2.04%',
        ]);
        expect([formatShare(0.00001, 0), formatShare(0.99999, 0.02), formatShare(0, 0)]).toEqual([
            '0.001%',
            '99.999%',
            '0%',
        ]);
        // On the right side of a limit that isn't round, however close, and never 0% for something.
        expect([formatShare(0.02049, 0.0204), formatShare(0.01999, 0.019999), formatShare(0.0204, 0.0204)]).toEqual([
            '2.05%',
            '1.999%',
            '2.04%',
        ]);
        const close = [
            [1e-13, 0],
            [Number.MIN_VALUE, 0],
            [1e-13, 0.02],
            [0.020000000000000025, 0.02],
            [0.0199999999999, 0.02],
            [0.9999999999999999, 0.02],
        ] as const;
        expect(close.map(([share, max]) => formatShare(share, max))).toEqual([
            '>0%',
            '>0%',
            '>0%',
            '>2%',
            '<2%',
            '<100%',
        ]);
        expect(formatLimit(1e-13)).toBe('0.00000000001%');
        expect(formatShare(0.1 + 0.2, 0.3)).toBe('30%');
        expect([formatLimit(0.0005), formatLimit(0.07)]).toEqual(['0.05%', '7%']);
        const failing = evaluateCheck(check(), { rows: 124, unmatched: 14 }, 1);
        const text = '{{ check.has_region.share }} {{ check.has_region.max }} {{ check.has_region.unmatched }}';
        const d = sales();
        Object.assign(d.blocks.notes!, { markdown: text });
        expect(checkDashboardDefinition({ ...d, checks: [...d.checks!, check()] }).problems).toEqual([]);
        expect(Object.values(bindingsFor(text, { results: {}, checks: [failing] }))).toEqual(['11.3%', '2%', '14']);
    });

    it('goes to a reader as a whole count check an older client keeps', () => {
        const older = [compareCheck.omit({ onFail: true }), countCheck.omit({ onFail: true })];
        const stored = withCheck(check({ ...sum, window: 'ytd', time: { field: 'paid_on' } }, { onFail: 'block' }));
        const read = readerForm(stored) as { checks: Json[] };
        expect(read.checks.every((c) => older.some((schema) => schema.safeParse(c).success))).toBe(true);
        expect(read.checks[3]).toEqual({
            name: 'has_region',
            label: 'Orders have a region',
            count: {
                source: 'orders',
                where: { field: 'region', op: 'is_empty' },
                window: 'ytd',
                time: { field: 'paid_on' },
                expect: { lte: 0 },
            },
        });
        expect(readerForm(read)).toBe(read);
    });

    it('explains itself in the JSON Schema', () => {
        const kinds = (dashboardDefinitionJsonSchema() as Json).properties.checks.items.anyOf;
        const { share: shape } = kinds.find((k: Json) => k.properties.share).properties;
        expect(shape.required).toEqual(['source', 'where', 'of', 'max']);
        expect(shape.properties.max).toMatchObject({ minimum: 0, exclusiveMaximum: 1 });
        for (const [name, property] of Object.entries<Json>(shape.properties)) {
            expect(property.description, name).toBeTruthy();
        }
        expect(shape.properties.of.anyOf ?? shape.properties.of.oneOf).toContainEqual(
            expect.objectContaining({ required: ['op', 'field'] }),
        );
        const { fresh } = kinds.find((k: Json) => k.properties.fresh).properties;
        for (const [name, property] of Object.entries<Json>({ fresh, ...fresh.properties })) {
            expect(property.description, name).toBeTruthy();
        }
        // The words of a share's fields stay in it.
        const count = kinds.find((k: Json) => k.properties.count).properties.count;
        expect(count.properties.where.description).toBeUndefined();
        expect(shape.description).toContain('share');
    });
});

describe('a fresh check', () => {
    const check = (within: object, extra: object = {}) =>
        ({
            name: 'up_to_date',
            label: 'Orders are up to date',
            fresh: { source: 'orders', field: 'paid_on', within, ...extra },
        }) as DashboardCheck;
    const day = { count: 1, unit: 'day' };
    const run = (within: object, newest: string | number | null, at: string, timeZone = 'America/New_York') =>
        evaluateCheck(check(within), { newest, timeZone }, Date.parse(at));

    it('is checked where the author wrote it', () => {
        const paths = (c: DashboardCheck) =>
            checkDashboardDefinition(json({ ...sales(), checks: [...sales().checks!, c] })).problems.map((p) => p.path);
        expect(paths(check(day))).toEqual([]);
        expect(new Set(paths(check(day, { field: 3 })))).toEqual(new Set(['$.checks[3].fresh.field']));
        expect(new Set(paths(check(day, { field: { coalesce: ['a', 'b'] } })))).toEqual(
            new Set(['$.checks[3].fresh.field']),
        );
        expect(paths(check({ count: 1, unit: 'hour' }))).toEqual(['$.checks[3].fresh.within.unit']);
        expect(paths(check({ count: 0, unit: 'day' }))).toEqual(['$.checks[3].fresh.within.count']);
    });

    it('reads a date by the calendar, in the dashboard’s zone', () => {
        // 03:00 UTC on the 28th is still the 27th in New York.
        const at = '2026-12-28T03:00:00Z';
        expect(run(day, '2026-12-26', at)).toMatchObject({ status: 'pass', newest: '2026-12-26', limit: '2026-12-26' });
        expect(run(day, '2026-12-26', at, 'UTC')).toMatchObject({ status: 'fail', limit: '2026-12-27' });
        expect(run({ count: 1, unit: 'month' }, '2026-02-28', '2026-03-31T12:00:00Z').status).toBe('pass');
        expect(run({ count: 1, unit: 'quarter' }, '2026-09-27', '2026-12-28T12:00:00Z').status).toBe('fail');
        // The result an older client draws as a count.
        expect(run(day, '2026-12-25', at)).toMatchObject({ rows: 1, unmatched: 1 });
        expect(run(day, '2026-12-26', at)).toMatchObject({ rows: 1, unmatched: 0 });
    });

    it('reads a date and time by the clock, across a clock change', () => {
        const at = '2026-12-28T15:00:00Z';
        expect(run(day, Date.parse('2026-12-27T15:00:00Z'), at)).toMatchObject({
            status: 'pass',
            newest: '2026-12-27T10:00:00-05:00',
            limit: '2026-12-27T10:00:00-05:00',
        });
        expect(run(day, Date.parse('2026-12-27T14:59:59Z'), at).status).toBe('fail');
        expect(run(day, -8.64e15, at)).toMatchObject({ status: 'fail', newest: expect.stringMatching(/^0100-01-01T/) });
        // The limit is a whole minute, as people read it: what fails always reads as earlier.
        const late = '2026-12-28T15:00:30.900Z';
        expect(run(day, Date.parse('2026-12-27T15:00:00Z'), late)).toMatchObject({
            status: 'pass',
            limit: '2026-12-27T10:00:00-05:00',
        });
        const missed = run(day, Date.parse('2026-12-27T14:59:59.999Z'), late);
        expect(missed.status).toBe('fail');
        expect([missed.newest!, missed.limit!].map((time) => formatMoment(time).replace(/\u202f/g, ' '))).toEqual([
            'Dec 27, 2026, 9:59 AM',
            'Dec 27, 2026, 10:00 AM',
        ]);
        // 10:00 on March 8, 2026 is 23 hours after 10:00 on the 7th.
        expect(run(day, 0, '2026-03-08T14:00:00Z').limit).toBe('2026-03-07T10:00:00-05:00');
        expect(run(day, 0, at, 'Asia/Kolkata').limit).toBe('2026-12-27T20:30:00+05:30');
    });

    it('is unknown without a date, or for the reason its query gave', () => {
        expect(run(day, null, '2026-12-28T15:00:00Z')).toMatchObject({ status: 'unknown', reasonCode: 'no_dates' });
        expect(evaluateCheck(check(day), { newest: null }, 1, { reasonCode: 'no_access' }).reasonCode).toBe(
            'no_access',
        );
    });

    it('binds its dates, and goes to a reader as a whole count check', () => {
        setActiveLocale('en-US');
        const text = '{{ check.up_to_date.newest }}; {{ check.up_to_date.limit }}';
        const figures = (result: ReturnType<typeof run>) =>
            Object.values(bindingsFor(text, { results: {}, checks: [result] })).map((s) => s.replace(/\u202f/g, ' '));
        const at = '2026-12-28T15:00:00Z';
        expect(figures(run(day, '2026-12-25', at))).toEqual(['Dec 25, 2026', 'Dec 27, 2026']);
        expect(figures(run(day, Date.parse(at), at))).toEqual(['Dec 28, 2026, 10:00 AM', 'Dec 27, 2026, 10:00 AM']);
        const filter = { field: 'region', op: 'is_not_empty' };
        const read = readerForm({ checks: [{ ...check(day, { filter }), onFail: 'block' }] }) as { checks: Json[] };
        expect(read.checks[0]).toEqual({
            name: 'up_to_date',
            label: 'Orders are up to date',
            count: { source: 'orders', filter, where: { field: 'paid_on', op: 'is_not_empty' }, expect: 'zero' },
        });
        expect(countCheck.omit({ onFail: true }).safeParse(read.checks[0]).success).toBe(true);
    });
});
