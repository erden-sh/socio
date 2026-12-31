import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { salesDashboard } from '../packages/shared/src/dashboards/definition-fixtures.js';
import { checkDashboardDefinition } from '../packages/shared/src/dashboards/definition.js';
import { checkViewDefinition, type ViewDefinition } from '../packages/shared/src/dataset-views/definition.js';
import { BOARD_FIXTURE } from '../packages/shared/src/dataset-views/fixtures/board.js';
import { checkWriteCell } from '../src/server/dataspace/view-writes.js';

// Problems with a code and parameters (docs/I18N.md): the clients word them,
// the English `message` stays for agents. A problem someone adds without a
// code, or a code without words and a note, fails here.

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const words = (ns: string) =>
    (JSON.parse(read(`packages/i18n/locales/en-US/${ns}.json`)) as { problems: object }).problems;
const notes = (ns: string) => JSON.parse(read(`packages/i18n/notes/${ns}.json`)) as Record<string, string>;

it('codes what a dashboard’s rules refuse, with the names the words need', () => {
    const broken = {
        ...salesDashboard,
        blocks: {
            ...salesDashboard.blocks,
            note: { type: 'text', title: 'Note', markdown: 'See {{ tile.nope.value }}.' },
        },
        layout: { rows: [{ blocks: ['ghost', 'note'] }] },
    };
    const checked = checkDashboardDefinition(broken);
    expect(checked.ok).toBe(false);
    const codes = Object.fromEntries(checked.problems.map((p) => [p.code, p.params]));
    expect(codes.no_block).toEqual({ name: 'ghost' });
    expect(codes.binding_unknown ?? codes.binding_tile_figure).toBeDefined();
    for (const problem of checked.problems) {
        expect(problem.code, problem.message).toBeTruthy();
        expect(problem.message).toBeTruthy();
    }
});

it('codes a shape zod refuses, with its limits', () => {
    const checked = checkDashboardDefinition({ ...salesDashboard, title: 7 });
    expect(checked.problems[0]).toMatchObject({
        path: '$.title',
        code: 'invalid_type',
        params: { expected: 'string' },
    });
});

it('codes what a view’s rules refuse', () => {
    const view = JSON.parse(JSON.stringify(BOARD_FIXTURE.definition.view)) as ViewDefinition;
    const checked = checkViewDefinition({
        ...view,
        fields: [{ field: 'title' }, { field: 'title' }],
        options: {},
    });
    expect(checked.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['field_twice', 'board_group_field']));
});

it('codes a refused cell, so a row’s form words it', () => {
    const field = {
        field: 'stage',
        label: 'Stage',
        kind: 'select',
        known: true,
        settings: { options: [{ id: 'o1', label: 'Open' }] },
    } as never;
    const column = { name: 'stage', type: 'TEXT', notNull: false } as never;
    const refs = {} as never;
    expect(checkWriteCell(field, column, 'zzz', refs)).toMatchObject({
        ok: false,
        code: 'cell_option',
        params: { field: 'Stage' },
    });
});

/** The text of each `name(…)` call in `text`, to its closing parenthesis. */
function callsOf(text: string, names: readonly string[]): string[] {
    const calls: string[] = [];
    const opener = new RegExp(`\\b(?:${names.join('|')})\\(`, 'g');
    for (const match of text.matchAll(opener)) {
        let depth = 1;
        let at = match.index + match[0].length;
        const start = at;
        while (at < text.length && depth > 0) {
            const char = text[at]!;
            if (char === "'" || char === '`') {
                // A string: skip to its end.
                at++;
                while (at < text.length && text[at] !== char) {
                    at += text[at] === '\\' ? 2 : 1;
                }
            } else if (char === '(') {
                depth++;
            } else if (char === ')') {
                depth--;
            }
            at++;
        }
        calls.push(text.slice(start, at));
    }
    return calls;
}

/** Every code a rule file can send: the snake_case name in each producer call (`problem`, `coded`, `why`, `twice`, `fits`, `noPast`), and the dynamic `cell_<what>_list`. */
function codesIn(files: readonly string[]): Set<string> {
    const codes = new Set<string>();
    for (const file of files) {
        const text = read(file);
        for (const call of callsOf(text, ['problem', 'coded', 'why', 'twice', 'fits', 'noPast'])) {
            for (const literal of call.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) {
                codes.add(literal[1]!);
            }
        }
        // Codes a table maps to, and the one for the rest.
        for (const [table] of text.matchAll(
            /^(?:export )?const (?:CODES|FIELDS|shapeCode|DRAFT_UNIT_CHANGED)\b[^]*?;$/gm,
        )) {
            for (const literal of table.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) {
                codes.add(literal[1]!);
            }
        }
        for (const rest of text.matchAll(/\?\? '([a-z]+(?:_[a-z]+)+)'/g)) {
            codes.add(rest[1]!);
        }
        for (const list of text.matchAll(/\blistOf\([^,]+,\s*'([a-z]+)'\)/g)) {
            codes.add(`cell_${list[1]}_list`);
        }
    }
    return codes;
}

// Each namespace's producers: the rule files, and the shared zod producer (`zodProblem`), which every screen's schema issues go through.
const ZOD = 'packages/shared/src/dataset-query/spec.ts';
const PRODUCERS: Record<string, string[]> = {
    dashboards: ['definition', 'resolve', 'row-limit', 'metric-refs', 'undated-guards']
        .map((one) => `packages/shared/src/dashboards/${one}.ts`)

        .concat(
            'src/server/dashboards/metric-saves.ts',
            // What can come up after a metric's draft was saved, in the review before it is published.
            'packages/shared/src/metrics/units.ts',
            'src/server/metrics/checks.ts',
            'src/server/metrics/service.ts',
            'src/server/erden/metric-check.ts',
            ZOD,
        ),
    'dataspace.views': [
        'packages/shared/src/dataset-views/definition.ts',
        'src/server/dataspace/view-writes.ts',
        'src/server/dataspace/table-views.ts',
        ZOD,
    ],
    'dataspace.fields': ['packages/shared/src/dataset-views/field-settings.ts', ZOD],
};

// Codes no page can show today, so they have no words. A new one has to be put here with its reason, or worded.
const UNWORDED: Record<string, Record<string, string>> = {
    dashboards: {
        // A draft is held to both when it is created, and no page does that (analytics-69).
        name_taken: 'only a new metric has a new name',
        metric_renamed: 'a draft with another name than its metric is never saved',
        // `checkRatioParts` is given the version the ratio names.
        part_mismatch: 'the store looks a part up by the name and version it is asked for',
    },
};
/**
 * The rules within a metric's definition. Every save refuses what breaks them, so no stored draft does, and there is
 * no page to write one on: until there is (analytics-69), agents read the English message. Should one reach a person
 * anyway, the generic line says the server's sentence.
 */
const DEFINITION = ['packages/shared/src/metrics/definition.ts', 'packages/shared/src/metrics/query.ts'];
const DEFINITION_CODES = [
    'balance_time',
    'dimension_twice',
    'distinct_op',
    'distinct_value',
    'exclude_day',
    'exclude_op',
    'exclude_range',
    'exclude_too_long',
    'exclude_twice',
    'filter_too_deep',
    'filter_too_long',
    'flow_op',
    'measure_field',
    'measure_metric_name',
    'measure_twice',
    'metric_too_large',
    'name_format',
    'name_reserved',
    'name_taken',
    'no_measure',
    'part_needed',
    'ratio_itself',
    'ratio_only',
    'ratio_parts_only',
    'sample_daily',
    'shape_wrong',
    'time_needed',
    'value_not_additive',
    'value_too_large',
    'viewer_slot',
];

it('lists the rules of a metric’s own definition, whose words wait for a page that writes one', () => {
    expect([...codesIn(DEFINITION)].sort()).toEqual(DEFINITION_CODES);
    const have = words('dashboards') as Record<string, string>;
    expect(DEFINITION_CODES.filter((code) => have[code])).toEqual([]);
});

it('finds every producer form, so the check below is complete', () => {
    const dashboards = codesIn(PRODUCERS.dashboards!);
    // `coded('$', …)`, `twice(…, 'code', …)`, `this.problem(…)`, the zod producer's `coded(at, …)`.
    for (const code of [
        'dashboard_too_large',
        'parameter_twice',
        'check_twice',
        'no_parameter',
        'too_deep',
        'too_big',
    ]) {
        expect(dashboards.has(code), code).toBe(true);
    }
    const views = codesIn(PRODUCERS['dataspace.views']!);
    // `why(…)`, the dynamic list codes, the key rules, `coded(…)`.
    for (const code of [
        'cell_option',
        'cell_options_list',
        'cell_people_list',
        'cell_files_list',
        'key_empty',
        'field_twice',
    ]) {
        expect(views.has(code), code).toBe(true);
    }
    const fields = codesIn(PRODUCERS['dataspace.fields']!);
    for (const code of ['field_kind_unknown', 'field_kind_fit', 'minor_units', 'invalid_value']) {
        expect(fields.has(code), code).toBe(true);
    }
    expect(dashboards.size).toBeGreaterThan(40);
    expect(views.size).toBeGreaterThan(40);
});

it('has words and a note for every code the rules send, and sends every code it has words for', () => {
    for (const [ns, files] of Object.entries(PRODUCERS)) {
        const have = words(ns) as Record<string, string>;
        const noted = notes(ns);
        const sent = codesIn(files);
        const unworded = UNWORDED[ns] ?? {};
        expect(
            Object.keys(unworded).filter((code) => !sent.has(code) || have[code]),
            `${ns}: not to be listed as unworded`,
        ).toEqual([]);
        for (const code of sent) {
            if (unworded[code]) {
                continue;
            }
            expect(have[code], `${ns}: no words for "${code}"`).toBeTruthy();
            expect(noted[`problems.${code}`], `${ns}: no note for "${code}"`).toBeTruthy();
        }
        // The generic line is for a problem no one coded; every other key is a code something sends.
        const unsent = Object.keys(have).filter((code) => code !== 'unknown' && !sent.has(code));
        expect(unsent, `${ns}: words for codes nothing sends`).toEqual([]);
        expect(noted['problems.unknown'], `${ns}: no note for the generic line`).toBeTruthy();
    }
});
