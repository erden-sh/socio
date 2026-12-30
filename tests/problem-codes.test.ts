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
        for (const list of text.matchAll(/\blistOf\([^,]+,\s*'([a-z]+)'\)/g)) {
            codes.add(`cell_${list[1]}_list`);
        }
    }
    return codes;
}

// Each namespace's producers: the rule files, and the shared zod producer (`zodProblem`), which every screen's schema issues go through.
const ZOD = 'packages/shared/src/dataset-query/spec.ts';
const PRODUCERS: Record<string, string[]> = {
    dashboards: ['definition', 'resolve', 'row-limit', 'metric-refs']
        .map((one) => `packages/shared/src/dashboards/${one}.ts`)
        .concat('src/server/dashboards/metric-saves.ts', ZOD),
    'dataspace.views': [
        'packages/shared/src/dataset-views/definition.ts',
        'src/server/dataspace/view-writes.ts',
        'src/server/dataspace/table-views.ts',
        ZOD,
    ],
    'dataspace.fields': ['packages/shared/src/dataset-views/field-settings.ts', ZOD],
};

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
        for (const code of sent) {
            expect(have[code], `${ns}: no words for "${code}"`).toBeTruthy();
            expect(noted[`problems.${code}`], `${ns}: no note for "${code}"`).toBeTruthy();
        }
        // The generic line is for a problem no one coded; every other key is a code something sends.
        const unsent = Object.keys(have).filter((code) => code !== 'unknown' && !sent.has(code));
        expect(unsent, `${ns}: words for codes nothing sends`).toEqual([]);
        expect(noted['problems.unknown'], `${ns}: no note for the generic line`).toBeTruthy();
    }
});
