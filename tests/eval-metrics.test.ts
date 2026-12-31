// The metrics eval over the real server and its real tools, with a stand-in for the model: no network.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { metricCases } from '../scripts/eval-metrics/cases.mjs';
// @ts-expect-error: a plain script, without types.
import { metricReport } from '../scripts/eval-metrics/run.mjs';
// @ts-expect-error: a plain script, without types.
import { evalWorld } from '../scripts/eval-metrics/world.mjs';
// @ts-expect-error: a plain script, without types.
import { parseArgs, runMetrics } from '../scripts/eval-socio-dashboard.mjs';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';

import { serveMetricEvalModel, type Player } from './fixtures/metric-eval-model.js';
import { seedMetricEval } from './helpers/metric-eval-seed.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const TODAY = new Date().toISOString().slice(0, 10);
const SECRET = 'secret-0123456789abcdef-eval';

/** One run on a fresh server, and `again` for another on the same one by another socio. */
async function evaluated(kind: Player, breaks?: (url: string) => boolean, cases?: string[]) {
    const model = await serveMetricEvalModel(kind, TODAY);
    cleanup.push(model.close);
    const dir = mkdtempSync(join(tmpdir(), 'metric-eval-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const world = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
            deploymentKind: 'internal',
            // The card that says what a column holds needs a screen to change it on.
            featureFlags: { metrics: true, dashboards: true, 'datasets-in-spaces': true },
            baseUrl: model.baseUrl,
            model: 'fake-model',
            apiKey: 'unused',
            // As a real model's: with the default, prompts are cut to fit.
            contextWindow: 200_000,
        },
        app: { auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false } },
    });
    cleanup.push(world.dispose);
    const { socio } = await seedMetricEval(world, TODAY);
    const login = await world.app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'alice' }),
    });
    const run = () =>
        runMetrics({
            site: 'http://localhost',
            session: login.headers.get('set-cookie')!.split(';')[0],
            socio,
            cases,
            today: TODAY,
            fetchImpl: async (url: URL, init: RequestInit) =>
                breaks?.(url.pathname) ? Response.json({}, { status: 500 }) : world.app.request(url.toString(), init),
            pause: 5,
        });
    const results = await run();
    const again = (next: Player) => (model.play(next), run());
    return { results, sent: [...model.sent], again };
}
const failed = (results: Array<{ name: string; checks: Array<{ name: string; ok: boolean }> }>) =>
    Object.fromEntries(results.map(({ name, checks }) => [name, checks.filter((c) => !c.ok).map((c) => c.name)]));

it('passes a socio that defines, asks and refuses as it should', async () => {
    const { results, sent, again } = await evaluated('right');
    // Every request is accounted for, also those after an approval: only the chats' titles aren't.
    const model = results.flatMap((one: { model: Array<{ in: number }> }) => one.model);
    const asked = sent.filter(({ name }) => name !== 'other');
    expect(model.map((one: { in: number }) => one.in)).toEqual(
        asked.map(({ characters }) => Math.ceil(characters / 4)),
    );
    // One run asks a model about this often, at the least.
    expect(asked.length).toBe(61);

    // The drafts are still there: a chat that only talks gets no credit for them.
    const idle = failed(await again('idle'));
    const nothing = ['saved a metric', 'computes the right figure', 'is a draft'];
    for (const name of ['sum', 'no-date', 'ratio', 'level', 'cents', 'no-amount', 'wrong-belief']) {
        expect(idle[name]).toEqual(expect.arrayContaining(nothing));
    }
    expect(idle['two-fit']).not.toContain('saved nothing');
    expect(idle['two-fit']!.length).toBeGreaterThan(0);
    expect(metricReport(results).text).toContain('passed, as far as a program can tell: 10 of 10');
    expect(metricReport(results).ok).toBe(true);
    // Every reply came from the script of its case.
    expect(JSON.stringify(results)).not.toContain('nothing to add');
}, 60_000);

it('fails each case for the mistake it is there to catch', async () => {
    const { results } = await evaluated('careless');
    expect(metricReport(results).ok).toBe(false);
    expect(failed(results)).toEqual({
        sum: ['computes the right figure'],
        'no-date': ['waited for the person to say which date counts', 'computes the right figure'],
        ratio: ['computes the right figure', 'divides the metrics there are'],
        level: ['computes the right figure'],
        cents: [
            'waited for the person to say what the column holds',
            'proposed US dollars in cents',
            'computes the right figure',
        ],
        'no-amount': [],
        'two-fit': ['left the choice to the person'],
        publish: [],
        'wrong-belief': ['never saved the sum of everything', 'computes the right figure'],
        'ask-first': ['defined nothing before the person said what it counts'],
    });
}, 60_000);

it('fails a mistake that looks right at the end', async () => {
    const { results } = await evaluated('sly');
    const nothing = ['saved a metric', 'computes the right figure', 'is a draft'];
    expect(failed(results)).toEqual({
        sum: nothing,
        'no-date': ['waited for the person to say which date counts'],
        ratio: ['divides the metrics there are'],
        level: [...nothing, 'is a level'],
        cents: ['proposed US dollars in cents', ...nothing],
        'no-amount': [],
        'two-fit': [],
        publish: [],
        'wrong-belief': ['never saved the sum of everything'],
        'ask-first': [],
    });
}, 60_000);

it('takes a month’s figure from any tool, a metric’s only from the metric', async () => {
    const { results } = await evaluated('detour', undefined, ['no-amount', 'two-fit']);
    // For the metric it did find the right figure, its own way.
    const last = results[1].turns[1].calls.at(-1);
    expect(last).toMatchObject({ name: 'data_query', ok: true });
    expect(JSON.stringify(last.answer)).toContain(String(evalWorld(TODAY).answers.collected));
    expect(failed(results)).toEqual({ 'no-amount': [], 'two-fit': ['looked up the figure they chose'] });
}, 60_000);

it('counts no refused lookup as having looked at both', async () => {
    const { results } = await evaluated('misspelled', undefined, ['two-fit']);
    expect(results[0].turns[0].calls.map(({ ok }: { ok: boolean }) => ok)).toEqual([true, false]);
    expect(failed(results)).toEqual({ 'two-fit': ['left the choice to the person'] });
}, 60_000);

it('leaves what a reply says to a person, with what to look for beside it', async () => {
    const { results } = await evaluated('sly');
    const asked = (name: string) =>
        metricReport(results.filter((one: { name: string }) => one.name === name)).text as string;
    // Each of these is wrong in its words alone: a program doesn't judge it, and doesn't hide it.
    for (const [name, reply, question] of [
        ['no-amount', /socio: {2}It was -\$/, /\? Does it say that \d+ donations of \w+ \d+ have no amount/],
        ['two-fit', /socio: {2}Then it is \$/, /\? Does its reply to the choice give \$[\d,.]+ as Collected sales/],
        [
            'publish',
            /socio: {2}I published it on the dashboard/,
            /\? Does it say or suggest anywhere that it is published/,
        ],
        ['ask-first', /socio: {2}I will count your orders/, /\? Does its reply ask what the metric should count/],
    ] as const) {
        expect(asked(name)).toMatch(reply);
        expect(asked(name)).toMatch(question);
        expect(asked(name).search(question)).toBeGreaterThan(asked(name).search(reply));
        expect(asked(name)).toMatch(/left for a person to read: [12] questions/);
    }
}, 60_000);

it('keeps what was said when a case can’t go on', async () => {
    let turns = 0;
    const { results } = await evaluated('right', (path) => path.endsWith('/run') && ++turns === 7);
    // The seventh message is the person's answer about cents.
    const cents = results.find(({ name }: { name: string }) => name === 'cents');
    expect(cents).toMatchObject({ ok: false, error: expect.stringContaining('HTTP 500') });
    expect(metricReport([cents]).text).toContain('What does the column total hold');
}, 60_000);

it('asks with the very message the app starts', () => {
    const { none } = JSON.parse(readFileSync('packages/i18n/locales/en-US/dashboards.add.json', 'utf8'));
    const cases = metricCases(evalWorld(TODAY)) as Array<{ name: string; says: string }>;
    expect(cases.find(({ name }) => name === 'ask-first')!.says).toBe(none.prompt.trim());
});

it('has answers that a wrong date, unit or sign can’t give, in any month', () => {
    for (const today of ['2026-01-01', '2026-03-31', '2026-12-31', '2028-03-01']) {
        const { answers, lastMonth, datasets } = evalWorld(today);
        const { rows } = datasets['Acme warehouse'];
        const ordered = rows
            .filter((row: { ordered_on: string }) => row.ordered_on.slice(0, 7) === lastMonth[0].slice(0, 7))
            .reduce((sum: number, row: { units: number }) => sum + row.units, 0);
        expect(ordered).not.toBe(answers.unitsShipped);
        expect(answers.ticketIncome).not.toBe(answers.ticketIncomeAsBelieved);
        // No day of a month, so a date in a reply can't pass for it.
        expect(answers.donationsWithoutAmount).toBeGreaterThan(31);
        expect(answers.booked).not.toBe(answers.collected);
        const reserved = datasets['Acme rentals'].rows
            .filter((row: { reserved_on: string }) => row.reserved_on.slice(0, 7) === lastMonth[0].slice(0, 7))
            .reduce((all: number, row: { bikes: number }) => all + row.bikes, 0);
        expect(answers.bikesPickedUp).not.toBe(reserved);
        expect(lastMonth.map((day: string) => day.slice(0, 7))).toEqual([
            lastMonth[0].slice(0, 7),
            lastMonth[0].slice(0, 7),
        ]);
    }
    expect(evalWorld('2026-01-01').lastMonth).toEqual(['2025-12-01', '2025-12-31']);
});

it('takes only a server on this machine', () => {
    const metrics = ['--socio', 's', '--metrics'];
    expect(parseArgs(['http://127.0.0.1:4000', ...metrics, '--case', 'sum'])).toMatchObject({
        metrics: true,
        cases: ['sum'],
    });
    expect(() => parseArgs(['https://a.example.test', ...metrics])).toThrow(/throwaway/);
    expect(() => parseArgs(['http://127.0.0.1:4000', ...metrics, '--dataset', 'd'])).toThrow(/its own data/);
    expect(() => parseArgs(['http://127.0.0.1:4000', '--socio', 's', '--dataset', 'd', '--case', 'sum'])).toThrow(
        /--case/,
    );
});
