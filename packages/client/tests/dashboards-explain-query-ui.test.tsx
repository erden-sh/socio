// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ExplainedRead } from '@socio/shared/dashboards/explain';

import { ExplainQuery } from '../src/modules/dashboards/ExplainQuery';

// The statement behind a figure: in its named steps, copied as one that runs.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const STEPS = [
    { step: 'read', sql: 'WITH RECURSIVE q0 AS (\n  SELECT t."region" AS f0\n  FROM "payments" AS t\n),' },
    { step: 'keep', sql: "q1 AS (\n  SELECT *\n  FROM q0\n  WHERE f0 = 'Ada''s'\n)" },
    { step: 'add_up', sql: "a0 AS (\n  SELECT count(*) AS n\n  FROM q1\n  WHERE day >= '2025-11-01'\n)" },
    { step: 'result', sql: 'SELECT n\nFROM a0' },
];
let host: HTMLDivElement;
let root: Root;
let asked: Array<{ path: string; body: unknown }>;
let answer: unknown;
const stale = vi.fn();
const refused = vi.fn();
const copied = vi.fn(async (_text: string) => {});
beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    asked = [];
    stale.mockReset();
    refused.mockReset();
    copied.mockClear();
    answer = { status: 'ok', engine: 'sqlite', steps: STEPS };
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
        asked.push({ path, body: JSON.parse(init.body as string) });
        return answer instanceof Response ? answer : Response.json({ schema: 1, version: 3, answer });
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});
const show = async (read: Partial<ExplainedRead> = {}) => {
    const body = { block: 'total', metric: 'net', row: '["North"]', params: {} };
    act(() =>
        root.render(
            <ExplainQuery
                asked={{
                    path: '/dashboards/db1/explain',
                    open: true,
                    body,
                    version: 3,
                    onStale: stale,
                    onTooLongAgo: () => {},
                    onRefused: refused,
                }}
                read={{ value: 5, ...read } as ExplainedRead}
                at={1}
            />,
        ),
    );
    for (let i = 0; i < 200 && host.querySelector('[aria-busy]'); i++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
};
const steps = () => [...host.querySelectorAll<HTMLButtonElement>('.explain-steps button')];

it('shows the steps by name, the one that keeps rows open, and copies the whole statement', async () => {
    await show();
    expect(asked).toEqual([
        {
            path: '/api/dashboards/db1/explain/query',
            body: { block: 'total', metric: 'net', row: '["North"]', params: {}, read: 1 },
        },
    ]);
    expect(steps().map((one) => [one.textContent, one.getAttribute('aria-expanded')])).toEqual([
        ['Read the columns', 'false'],
        ['Keep only the rows this figure counts', 'true'],
        ['Add up the rows in these dates', 'true'],
        ['Give the result', 'false'],
    ]);
    const texts = [...host.querySelectorAll('pre')];
    const hidden = (pre: Element) => !!pre.closest('[hidden]');
    expect(texts.map((pre) => [pre.textContent, hidden(pre)])).toEqual(
        STEPS.map(({ sql }, i) => [`${sql}\n`, i === 0 || i === 3]),
    );
    // Colored as code is elsewhere, without line numbers, which would start again in each step.
    const colored = [...texts[1]!.querySelectorAll('code > span')].map((one) => [one.textContent, one.className]);
    expect(colored).toContainEqual(["'Ada''s'", 'text-(--status-passed)']);
    expect(colored).toContainEqual(['SELECT', 'text-(--status-info)']);
    expect(host.querySelector('pre [aria-hidden]')).toBeNull();
    act(() => steps()[0]!.click());
    expect(hidden(texts[0]!)).toBe(false);
    expect(host.textContent).toContain('The copy includes the filter values.');
    await act(async () => host.querySelector<HTMLButtonElement>('.explain-copy button')!.click());
    expect(copied.mock.calls).toEqual([[STEPS.map(({ sql }) => sql).join('\n')]]);
    const { violations } = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((one) => one.id)).toEqual([]);
});

it('has the figure asked for again when its data can’t be read any more, and offers to try again otherwise', async () => {
    answer = { status: 'no_access', source: 'payments' };
    await show();
    expect(stale).toHaveBeenCalledOnce();
    // Until then, nothing of the data is named.
    expect(host.textContent).not.toMatch(/payments|SELECT/);
    expect(host.querySelector('pre')).toBeNull();
    act(() => root.render(null));
    answer = { status: 'error', code: 'dashboards.query_failed' };
    await show();
    expect(host.textContent).toContain('Try again');
    expect(stale).toHaveBeenCalledOnce();
});

it('says why a recorded figure, or a missing one, has no query, and asks for none', async () => {
    const RECORDED = 'This figure was recorded, so there’s no query to show.';
    const NO_FIGURE = 'There’s no query to show, since no figure was recorded.';
    const night = { day: '2025-11-28', takenAt: 1, timeZone: 'UTC' };
    await show({ recorded: night });
    expect(host.textContent).toBe(RECORDED);
    await show({ recorded: { notSampled: { why: 'timed_out' } }, value: null });
    expect(host.textContent).toBe(NO_FIGURE);
    // That night was recorded, and this row wasn't in it.
    await show({ recorded: night, value: null });
    expect(host.textContent).toBe(NO_FIGURE);
    expect(asked).toEqual([]);
    // When only the query's own answer says so.
    answer = { status: 'recorded' };
    await show();
    expect([host.textContent, asked.length]).toEqual([RECORDED, 1]);
});

it('has the page check the dashboard when the query is refused with it, and the row looked for when only that is gone', async () => {
    answer = Response.json({ error: 'Not found.' }, { status: 404 });
    await show();
    expect([refused.mock.calls.length, stale.mock.calls.length]).toEqual([1, 0]);
    act(() => root.render(null));
    answer = Response.json({ error: 'Gone.', code: 'dashboards.row_not_found' }, { status: 404 });
    await show();
    expect([refused.mock.calls.length, stale.mock.calls.length]).toEqual([1, 1]);
});
