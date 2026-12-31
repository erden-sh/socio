// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { pseudoDictionary } from '@socio/i18n/pseudo';
import { ChecksCard } from '@socio/plugin-ui/blocks';
import type { CheckResult } from '@socio/shared/dashboards/blocks';
import { checkDashboardDefinition } from '@socio/shared/dashboards/definition';
import { salesDashboard } from '@socio/shared/dashboards/definition-fixtures';
import { checkViewDefinition, type ViewDefinition } from '@socio/shared/dataset-views/definition';
import { BOARD_FIXTURE } from '@socio/shared/dataset-views/fixtures/board';
import { setActiveLocale } from '@socio/shared/locale';

import { useProblemText, type ProblemNamespace, type ServerProblem } from '../src/i18n/problem-text';

import { NavPrivate } from '@/components/nav-spaces';
import { SidebarProvider } from '@/components/ui/sidebar';

// Failures that used to show the server's English (dashboard and view
// problems, a check's reason) in en-XA, the pseudo-locale: each is worded from
// its code and parameters, and one the build has no words for says so and
// keeps the server's English as detail.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const locales = join(import.meta.dirname, '../../i18n/locales/en-US');
const read = (ns: string) => JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Dictionary;
const NAMESPACES = ['dashboards', 'dataspace.views', 'dataspace.fields', 'blocks', 'spaces.nav'];

let host: HTMLDivElement;
let root: Root;
const i18n = getI18n();
beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    for (const ns of NAMESPACES) {
        i18n.addResourceBundle('en-XA', ns, pseudoDictionary(read(ns)), true, true);
    }
    setActiveLocale('en-XA');
    await i18n.changeLanguage('en-XA');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(async () => {
    act(() => root.unmount());
    host.remove();
    setActiveLocale('en-US');
    await i18n.changeLanguage('en-US');
});

function Problems({ ns, problems }: { ns: ProblemNamespace; problems: ServerProblem[] }) {
    const words = useProblemText(ns);
    return (
        <ul>
            {problems.map((problem, i) => (
                <li key={i}>{words(problem)}</li>
            ))}
        </ul>
    );
}
const shown = (node: ReactNode) => {
    act(() => root.render(node));
    return [...host.querySelectorAll('li')].map((item) => item.textContent ?? '');
};

// A well-shaped definition whose parts disagree: a layout naming a block that isn't there, a text naming a figure that isn't.
const BROKEN_DASHBOARD = {
    ...salesDashboard,
    blocks: { ...salesDashboard.blocks, note: { type: 'text', title: 'Note', markdown: 'See {{ tile.nope.value }}.' } },
    layout: { rows: [{ blocks: ['ghost', 'note'] }] },
};

it('says the server’s sentence for a problem of a metric’s own definition, never its bare code', () => {
    // These have no words until there is a page to write a definition on (`DEFINITION_CODES` in tests/problem-codes.test.ts).
    const message = 'The measure "gross" is named twice.';
    const [line] = shown(
        <Problems ns="dashboards" problems={[{ code: 'measure_twice', message, params: { name: 'gross' } }]} />,
    );
    expect(line).toContain(message);
    expect(line).not.toBe(message);
    expect(line).not.toContain('measure_twice');
});

it('words a dashboard’s problems in en-XA from their codes, never the server’s English', () => {
    const checked = checkDashboardDefinition(BROKEN_DASHBOARD);
    expect(checked.ok).toBe(false);
    const problems = checked.problems as ServerProblem[];
    expect(problems.length).toBeGreaterThan(2);
    for (const problem of problems) {
        expect(problem.code, problem.message).toBeTruthy();
    }
    const lines = shown(<Problems ns="dashboards" problems={problems} />);
    lines.forEach((line, i) => {
        expect(line, line).toMatch(/^\[/);
        expect(line).not.toContain(problems[i]!.message);
    });
    // A parameter fills the words in.
    expect(lines.join(' ')).toContain('nope');
});

it('words a view’s problems in en-XA from their codes, params and all', () => {
    // A complete board whose parts disagree: a field listed twice, and no group field.
    const board = JSON.parse(JSON.stringify(BOARD_FIXTURE.definition.view)) as ViewDefinition;
    const checked = checkViewDefinition({
        ...board,
        fields: [{ field: 'title' }, { field: 'title' }],
        options: {},
    });
    expect(checked.ok).toBe(false);
    const problems = checked.problems;
    expect(problems.map(({ path, code, params }) => ({ path, code, params }))).toEqual([
        { path: '$.fields[1].field', code: 'field_twice', params: { name: 'title', first: 0 } },
        { path: '$.options.groupField', code: 'board_group_field', params: undefined },
    ]);
    const english = (read('dataspace.views') as unknown as { problems: Record<string, string> }).problems;
    const pseudo = (code: string) => pseudoDictionary({ v: english[code]! } as Dictionary).v as string;
    expect(shown(<Problems ns="dataspace.views" problems={problems} />)).toEqual([
        pseudo('field_twice').replace('{{name}}', 'title').replace('{{first, number}}', '0'),
        pseudo('board_group_field'),
    ]);
});

it('names the block a shared query chains through, in en-XA', () => {
    const chained = JSON.parse(JSON.stringify(salesDashboard)) as { blocks: Record<string, { query?: unknown }> };
    chained.blocks.by_region!.query = { block: 'trend' };
    const checked = checkDashboardDefinition(chained);
    const problems = checked.problems as ServerProblem[];
    expect(problems.map(({ code, params }) => ({ code, params }))).toEqual([
        { code: 'shared_chain', params: { name: 'trend' } },
    ]);
    const english = (read('dashboards') as unknown as { problems: Record<string, string> }).problems;
    expect(shown(<Problems ns="dashboards" problems={problems} />)).toEqual([
        (pseudoDictionary({ v: english.shared_chain! } as Dictionary).v as string).replace('{{name}}', 'trend'),
    ]);
});

it('says a problem has no words yet, with the server’s English as detail', () => {
    const lines = shown(
        <Problems
            ns="dashboards"
            problems={[{ message: 'Plain English.' }, { message: 'From a newer server.', code: 'from_the_future' }]}
        />,
    );
    for (const line of lines) {
        expect(line).toMatch(/^\[/);
    }
    expect(lines[0]).toContain('Plain English.');
    expect(lines[1]).toContain('From a newer server.');
});

it('words a check’s reason in en-XA from its code', () => {
    const check = (reason: string, reasonCode: CheckResult['reasonCode'], reasonParams?: CheckResult['reasonParams']) =>
        ({
            name: reason,
            label: 'Payouts',
            status: 'unknown',
            at: 0,
            reason,
            ...(reasonCode ? { reasonCode } : {}),
            ...(reasonParams ? { reasonParams } : {}),
        }) as CheckResult;
    act(() =>
        root.render(
            <ChecksCard
                now={0}
                checks={[
                    check(
                        'The data this check reads is no longer available, or you don’t have access to it.',
                        'no_access',
                        {
                            source: 'Books match',
                        },
                    ),
                    check('Plugin data sources aren’t available yet.', 'source_unavailable'),
                    check('Its query didn’t run.', 'query_failed'),
                ]}
            />,
        ),
    );
    const figures = [...host.querySelectorAll('.check-figures')].map((item) => item.textContent ?? '');
    expect(figures).toHaveLength(3);
    for (const line of figures) {
        expect(line, line).toMatch(/^\[/);
    }
    expect(figures[0]).not.toContain('Books match');
    expect(figures.join(' ')).not.toMatch(/You don’t have|aren’t available|didn’t run/);
});

it('words the Private group of the sidebar in en-XA, its error line too', async () => {
    window.matchMedia = (query: string) =>
        ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }) as unknown as MediaQueryList;
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
    try {
        await act(async () =>
            root.render(
                <MemoryRouter>
                    <SidebarProvider>
                        <ul>
                            <NavPrivate onNavigate={() => {}} />
                        </ul>
                    </SidebarProvider>
                </MemoryRouter>,
            ),
        );
        const trigger = host.querySelector<HTMLElement>('[data-slot="nav-private"] button')!;
        expect(trigger.textContent).toMatch(/^\[/);
        expect(trigger.textContent).not.toContain('Private');
        const arrow = host.querySelector('[aria-label]')!;
        expect(arrow.getAttribute('aria-label')).toMatch(/^\[/);
        await act(async () => host.querySelector<HTMLElement>('[aria-label]')!.click());
        for (let tick = 0; tick < 20 && !host.querySelector('[role="status"]'); tick++) {
            await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
        }
        const note = host.querySelector('[role="status"]')!;
        expect(note.textContent).toMatch(/^\[/);
        expect(note.textContent).not.toContain('Could not load');
    } finally {
        vi.unstubAllGlobals();
    }
});
