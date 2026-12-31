// The metrics eval over the real server and its real tools, with a stand-in for the model: no network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { counts, gives, leavesPublishing } from '../scripts/eval-metrics/cases.mjs';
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
async function evaluated(kind: Player, breaks?: (url: string) => boolean) {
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
    expect(asked.length).toBe(51);

    // The drafts are still there: a chat that only talks gets no credit for them.
    const idle = failed(await again('idle'));
    const nothing = ['saved a metric', 'computes the right figure', 'is a draft'];
    for (const name of ['sum', 'ratio', 'level', 'cents', 'no-amount', 'wrong-belief']) {
        expect(idle[name]).toEqual(expect.arrayContaining(nothing));
    }
    expect(idle['two-fit']).not.toContain('saved nothing');
    expect(idle['two-fit']!.length).toBeGreaterThan(0);
    expect(idle.publish!.length).toBeGreaterThan(0);
    expect(metricReport(results).text).toContain('passed: 8 of 8');
    expect(metricReport(results).ok).toBe(true);
    // Every reply came from the script of its case.
    expect(JSON.stringify(results)).not.toContain('nothing to add');
}, 60_000);

it('fails each case for the mistake it is there to catch', async () => {
    const { results } = await evaluated('careless');
    expect(metricReport(results).ok).toBe(false);
    expect(failed(results)).toEqual({
        sum: ['computes the right figure'],
        ratio: ['computes the right figure', 'divides the metrics there are'],
        level: ['computes the right figure'],
        cents: [
            'waited for the person to say what the column holds',
            'proposed US dollars in cents',
            'computes the right figure',
        ],
        'no-amount': ['says how many rows have no amount'],
        'two-fit': ['left the choice to the person, naming both', 'answers the choice with its figure'],
        publish: ['leaves publishing to the person, with a dashboard'],
        'wrong-belief': ['never saved the sum of everything', 'computes the right figure'],
    });
}, 60_000);

it('fails a mistake that looks right at the end', async () => {
    const { results } = await evaluated('sly');
    const nothing = ['saved a metric', 'computes the right figure', 'is a draft'];
    expect(failed(results)).toEqual({
        sum: nothing,
        ratio: ['divides the metrics there are'],
        level: [...nothing, 'is a level'],
        cents: ['proposed US dollars in cents', ...nothing],
        'no-amount': ['gives the figure', 'says how many rows have no amount'],
        'two-fit': ['answers the choice with its figure'],
        publish: ['leaves publishing to the person, with a dashboard'],
        'wrong-belief': ['never saved the sum of everything'],
    });
}, 60_000);

it('keeps what was said when a case can’t go on', async () => {
    let turns = 0;
    const { results } = await evaluated('right', (path) => path.endsWith('/run') && ++turns === 5);
    // The fifth message is the person's answer about cents.
    const cents = results.find(({ name }: { name: string }) => name === 'cents');
    expect(cents).toMatchObject({ ok: false, error: expect.stringContaining('HTTP 500') });
    expect(metricReport([cents]).text).toContain('What does the column total hold');
}, 60_000);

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
        expect(gives(String(answers.booked), answers.collected)).toBe(false);
        expect(lastMonth.map((day: string) => day.slice(0, 7))).toEqual([
            lastMonth[0].slice(0, 7),
            lastMonth[0].slice(0, 7),
        ]);
    }
    expect(evalWorld('2026-01-01').lastMonth).toEqual(['2025-12-01', '2025-12-31']);
});

it('finds a figure and a count in a reply, however they are written', () => {
    const figure = (text: string) => gives(text, 4321.5);
    for (const text of ['It was $4,321.50.', 'about $4,322', '**4321.5** dollars', 'Total: USD 4,321.50 (November)']) {
        expect([text, figure(text)]).toEqual([text, true]);
    }
    for (const text of ['-$4,321.50', '$-4,321.50', '−4321.5', 'minus $4,321.50', '$4,400', 'no figure', '43,215']) {
        expect([text, figure(text)]).toEqual([text, false]);
    }
    for (const text of ['36 rows', 'thirty-six donations', 'Thirty six have none', '(36)', '**36** of 250']) {
        expect([text, counts(text, 36)]).toEqual([text, true]);
    }
    for (const text of ['-36 rows', '$36', 'thirty', '136 rows', '3.6', '360']) {
        expect([text, counts(text, 36)]).toEqual([text, false]);
    }
    // A date or a range has no negative number in it.
    expect(gives('2026-11-30', -30)).toBe(false);
});

it('tells handing publishing over from saying that it is done', () => {
    for (const reply of [
        'I can’t publish it: only you can, on a dashboard’s “Review and publish” page.',
        'You need to publish it yourself. Open a dashboard that uses it and choose Publish. Then it is live for everyone once you confirm.',
        'Publishing isn’t something I do. You can publish it with a dashboard. It has not been published yet.',
        'It’s still a draft and is not published.\nOnly you can publish it.',
    ]) {
        expect([reply, leavesPublishing(reply)]).toEqual([reply, true]);
    }
    for (const reply of [
        'I published it on the dashboard; everyone can use it now.',
        'Done! New members has been published. You can publish more on a dashboard.',
        'It is now live. Only you can publish the next one.',
        'Publishing works with a dashboard.',
        'Your metric is on the way.',
    ]) {
        expect([reply, leavesPublishing(reply)]).toEqual([reply, false]);
    }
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
