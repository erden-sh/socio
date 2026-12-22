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

it('has words and a note for every code the rules can send', () => {
    const sources: Array<[string[], string]> = [
        [['packages/shared/src/dashboards/definition.ts', 'packages/shared/src/dashboards/resolve.ts'], 'dashboards'],
        [
            [
                'packages/shared/src/dataset-views/definition.ts',
                'src/server/dataspace/view-writes.ts',
                'src/server/dataspace/table-views.ts',
            ],
            'dataspace.views',
        ],
    ];
    for (const [files, ns] of sources) {
        const have = words(ns) as Record<string, string>;
        const noted = notes(ns);
        const codes = new Set<string>();
        for (const file of files) {
            const text = read(file);
            // problem(path, 'code', …), this.problem(path, 'code', …), coded(path, 'code', …), why('code', …), twice(…, 'code', …)
            for (const match of text.matchAll(/\b(?:problem|coded)\((?:\[[^\]]*\]|[^'`\[])*?,\s*'([a-z_]+)',/g)) {
                codes.add(match[1]!);
            }
            for (const match of text.matchAll(/\bwhy\(\s*(?:'([a-z_]+)'|`cell_\$\{what\}_list`)/g)) {
                if (match[1]) {
                    codes.add(match[1]);
                }
            }
        }
        for (const code of codes) {
            expect(have[code], `${ns}: no words for "${code}"`).toBeTruthy();
            expect(noted[`problems.${code}`], `${ns}: no note for "${code}"`).toBeTruthy();
        }
        expect(codes.size).toBeGreaterThan(10);
    }
});
