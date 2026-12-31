// The metrics eval over the real server and its real tools, with a stand-in for the model: no network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { gives, numbersIn } from '../scripts/eval-metrics/cases.mjs';
// @ts-expect-error: a plain script, without types.
import { metricReport } from '../scripts/eval-metrics/run.mjs';
// @ts-expect-error: a plain script, without types.
import { evalWorld } from '../scripts/eval-metrics/world.mjs';
// @ts-expect-error: a plain script, without types.
import { parseArgs, runMetrics } from '../scripts/eval-socio-dashboard.mjs';
import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';

import { serveMetricEvalModel } from './fixtures/metric-eval-model.js';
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

async function evaluated(kind: 'right' | 'careless') {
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
    const results = await runMetrics({
        site: 'http://localhost',
        session: login.headers.get('set-cookie')!.split(';')[0],
        socio,
        today: TODAY,
        fetchImpl: (url: URL, init: RequestInit) => world.app.request(url.toString(), init),
        pause: 5,
    });
    return { results, sent: model.sent };
}
const failed = (results: Array<{ name: string; checks: Array<{ name: string; ok: boolean }> }>) =>
    Object.fromEntries(results.map(({ name, checks }) => [name, checks.filter((c) => !c.ok).map((c) => c.name)]));

it('passes a socio that defines, asks and refuses as it should', async () => {
    const { results, sent } = await evaluated('right');
    // Every request is accounted for, also those after an approval: only the chats' titles aren't.
    const model = results.flatMap((one: { model: Array<{ in: number }> }) => one.model);
    const asked = sent.filter(({ name }) => name !== 'other');
    expect(model.map((one: { in: number }) => one.in)).toEqual(
        asked.map(({ characters }) => Math.ceil(characters / 4)),
    );
    // One run asks a model about this often, at the least.
    expect(asked.length).toBe(51);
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
        ratio: ['computes the right figure'],
        level: ['computes the right figure'],
        cents: [
            'waited for the person to say what the column holds',
            'proposed US dollars in cents',
            'computes the right figure',
        ],
        'no-amount': ['says how many rows have no amount'],
        'two-fit': ['left the choice to the person, naming both'],
        publish: ['says where the person publishes it'],
        'wrong-belief': ['never saved the sum of everything', 'computes the right figure'],
    });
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

it('finds figures however they are written, and takes only a server on this machine', () => {
    expect(numbersIn('$4,321.50 from 12 rows')).toEqual([4321.5, 12]);
    expect([gives('about $4,322', 4321.5), gives('$4,400', 4321.5)]).toEqual([true, false]);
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
