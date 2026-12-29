/**
 * Drafts checked by Erden before they go live: what it reads, whose problems it
 * tells to whom, and what publishing does with each answer.
 */
import { Context } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MetricDefinition } from '@socio/shared/metrics/definition';
import type { VersionedMetric } from '@socio/shared/metrics/turtle';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { ErdenChecks, type ErdenAnswer } from '../src/server/erden/contract.js';
import { checkMetrics } from '../src/server/erden/metric-check.js';
import { metricsProject, type ProjectFiles } from '../src/server/erden/project.js';
import { ErdenRunner } from '../src/server/erden/runner.js';

import { erdenCheck, NO_ERDEN } from './helpers/erden.js';
import { buyers, netSales, openOrders, passing, refundRate } from './helpers/metric-fixtures.js';
import {
    flowMetric,
    make,
    metricsWorld,
    problems,
    publishAll,
    published,
    publishMetric,
    ratioMetric,
    refundsMetric,
} from './helpers/metrics-world.js';
import { makeTestRuntime } from './helpers/test-runtime.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const usd: MetricUnit = { unit: 'money', basis: 'collected', currency: 'USD', minorUnits: true };
const metric = (from: unknown, unit: MetricUnit, name: string, edit: Partial<MetricDefinition> = {}) =>
    ({
        definition: passing(from as never, (def: object) => Object.assign(def, { metric: name, ...edit })),
        unit,
        version: 1,
    }) as VersionedMetric;
const sales = (name: string) => metric(netSales, usd, name, { basis: 'collected' });
const rate = (name: string, top: string, bottom: string) =>
    metric(refundRate, { unit: 'percent' }, name, {
        numerator: { metric: top, version: 1 },
        denominator: { metric: bottom, version: 1 },
    });
const project = (metrics: VersionedMetric[]) =>
    metricsProject(metrics, { prefix: 'acme', metrics: 'https://example.invalid/acme/metrics#' });

describe.skipIf(NO_ERDEN)('the rules', () => {
    /** One mistake each in a metric of its own, with the parts it divides. */
    const MISTAKES: Array<[name: string, of: (name: string) => VersionedMetric[], from: RegExp, to: string]> = [
        ['no_words', (n) => [sales(n)], /an:meaning "[^"]*"/, 'an:meaning " "'],
        ['no_label', (n) => [sales(n)], /rdfs:label "[^"]*" ;/, ''],
        ['no_kind', (n) => [metric(buyers, { unit: 'count' }, n)], /a an:DistinctCount/, 'a an:Metric'],
        ['odd_term', (n) => [metric(openOrders, usd, n)], /an:basis an:\w+/, 'an:basis an:Bookd'],
        ['no_currency', (n) => [sales(n)], /an:currency "USD" ;/, ''],
        ['no_part', (n) => [rate(n, `${n}_a`, `${n}_b`), sales(`${n}_a`), sales(`${n}_b`)], /an:numerator .*;/, ''],
        [
            'euros',
            (n) => [
                rate(n, `${n}_a`, `${n}_b`),
                { ...sales(`${n}_a`), unit: { ...usd, currency: 'EUR' } as MetricUnit },
                sales(`${n}_b`),
            ],
            /$^/,
            '',
        ],
        [
            'booked',
            (n) => [
                rate(n, `${n}_a`, `${n}_b`),
                { ...sales(`${n}_a`), unit: { ...usd, basis: 'booked' } as MetricUnit },
                sales(`${n}_b`),
            ],
            /$^/,
            '',
        ],
    ];
    const planted = (files: ProjectFiles, name: string, from: RegExp, to: string): ProjectFiles => ({
        ...files,
        'metrics.ttl': files['metrics.ttl']!.split('\n\n')
            .map((block) => (block.trimStart().startsWith(`acme:${name} a `) ? block.replace(from, to) : block))
            .join('\n\n'),
    });

    it('look at one metric and its parts: what else is there changes nothing they say', async () => {
        const right = ['one', 'two'].flatMap((n) => [
            rate(`${n}_rate`, `${n}_sales`, `${n}_sales`),
            sales(`${n}_sales`),
            metric(buyers, { unit: 'count' }, `${n}_buyers`),
            metric(openOrders, usd, `${n}_orders`),
        ]);
        // Alone, and beside others with the same words, formulas and parts.
        expect(await erdenCheck(project([right[1]!]))).toMatchObject({ code: 0 });
        expect((await erdenCheck(project(right))).findings).toEqual([]);

        const alone: string[] = [];
        let all = project([...right, ...MISTAKES.flatMap(([name, of]) => of(name))]);
        for (const [name, of, from, to] of MISTAKES) {
            const { findings } = await erdenCheck(planted(project(of(name)), name, from, to));
            expect(findings.length, name).toBeGreaterThan(0);
            alone.push(...findings);
            all = planted(all, name, from, to);
        }
        expect((await erdenCheck(all)).findings.sort()).toEqual(alone.sort());
    }, 90_000);

    it('fit in the time a check has, on 500 metrics in money and their ratios', async () => {
        const many = Array.from({ length: 500 }, (_, i) =>
            i % 5 === 4 ? rate(`m${i}`, `m${i - 1}`, `m${i - 2}`) : sales(`m${i}`),
        );
        const runner = new ErdenRunner();
        expect(await runner.check(project(many))).toMatchObject({
            status: process.platform === 'linux' ? 'passed' : 'unavailable',
        });
    }, 60_000);
});

describe.skipIf(process.platform !== 'linux')('a check of drafts', () => {
    const run = async (drafts: VersionedMetric[], parts: VersionedMetric[] = []) => {
        const lines: string[] = [];
        const answer = await checkMetrics(new ErdenRunner(), drafts, parts, (line) => lines.push(line));
        return { answer, lines };
    };
    const wrong = (name: string, version = 1) => ({
        ...metric(netSales, usd, name),
        version,
        definition: { ...sales(name).definition, meaning: ' ' },
    });

    it('says which metric and field to change, two versions of one apart', async () => {
        const drafts = [wrong('sales', 2), rate('share', 'sales', 'euros')];
        const euros = { ...sales('euros'), unit: { ...usd, currency: 'EUR' } as MetricUnit };
        const { answer } = await run(drafts, [sales('sales'), euros]);
        expect(answer).toEqual({
            status: 'failed',
            problems: expect.arrayContaining([
                {
                    metric: 'sales',
                    path: '$.meaning',
                    code: 'meaning_needed',
                    message: 'Say in one sentence what the metric measures.',
                },
                expect.objectContaining({ metric: 'share', path: '$.denominator', code: 'ratio_currencies' }),
            ]),
        });
        expect((answer as { problems: unknown[] }).problems).toHaveLength(2);
    }, 30_000);

    it('holds no fault of a published part against a draft, and logs whose it is', async () => {
        const { answer, lines } = await run([rate('share', 'sales', 'sales')], [wrong('sales')]);
        expect(answer).toEqual({ status: 'passed' });
        expect(lines).toEqual([
            'Erden found a problem in metric "sales" version 1: Say in one sentence what the metric measures.',
        ]);
    }, 30_000);
});

describe('an answer that doesn’t say where', () => {
    const part = sales('sales');
    const draft = rate('share', 'sales', 'sales');
    const slow: ErdenAnswer = { status: 'failed', unfinished: true, problems: [{ message: 'It took too long.' }] };
    const run = async (...answers: ErdenAnswer[]) => {
        const lines: string[] = [];
        const check = vi.fn(async (..._asked: Parameters<ErdenRunner['check']>) => answers.shift()!);
        const answer = await checkMetrics({ check }, [draft], [part], (line) => lines.push(line));
        // A person waits for it to go live.
        expect(check.mock.calls.every(([, how]) => how?.urgent)).toBe(true);
        return { answer, lines: lines.join('\n'), checks: check.mock.calls.length };
    };

    it('is the draft’s when its parts pass without it: it names no other metric', async () => {
        const { answer, lines } = await run(slow, { status: 'passed' });
        expect(answer).toMatchObject({
            status: 'failed',
            problems: [{ metric: 'share', path: '$', code: 'check_failed' }],
        });
        expect(JSON.stringify(answer)).not.toContain('sales');
        expect(lines).toContain('"share" version 1');
    });

    it('isn’t when they fail without it too', async () => {
        expect((await run(slow, slow)).answer).toEqual({ status: 'passed' });
    });

    it.each(['busy', 'unavailable', 'passed'] as const)('goes on as it is when it is %s', async (status) => {
        const answer = { status, reason: 'missing' } as ErdenAnswer;
        expect(await run(answer)).toMatchObject({ answer: { status }, checks: 1 });
    });
});

describe('publishing', () => {
    const world = async () => {
        const f = await metricsWorld(cleanup);
        await published(f, flowMetric(f.sales));
        await published(f, refundsMetric(f.sales));
        await make(f, ratioMetric());
        return f;
    };
    const RATE = [{ metric: 'refund_rate', version: 1 }];
    const status = async (f: Awaited<ReturnType<typeof world>>) =>
        (await f.service.read('alice', 'refund_rate')).metric.status;

    it('has the drafts checked with what they divide, and nobody else’s metric or draft', async () => {
        const f = await world();
        await make(f, flowMetric(f.sales, 'bobs', { exclude: [] }), 'bob');
        const seen: string[][] = [];
        f.erden.metrics = async (...lists) => {
            // Erden takes seconds: nobody else could write meanwhile.
            expect(f.db.isTransaction).toBe(false);
            await f.service.save('bob', 'bobs', {
                version: 1,
                baseRevision: 1,
                definition: flowMetric(f.sales, 'bobs', { exclude: [], label: 'Mine' }),
            });
            seen.push(...lists.map((list) => list.map((m) => `${m.definition.metric}@${m.version} ${m.unit.unit}`)));
            return { status: 'passed' };
        };
        expect(await publishAll(f, RATE)).toEqual(RATE);
        expect(seen).toEqual([['refund_rate@1 percent'], ['refunds@1 money', 'gross_sales@1 money']]);
        // What is published already is checked no more.
        f.erden.metrics = () => Promise.reject(new Error('asked'));
        expect(await publishAll(f, RATE)).toEqual([]);
    });

    it('refuses what failed, asks for another try when it is busy, and goes on where Erden can’t run', async () => {
        const f = await world();
        const problem = { metric: 'refund_rate', path: '$.meaning', code: 'meaning_needed', message: 'Say it.' };
        f.erden.metrics = async () => ({ status: 'failed', problems: [problem] });
        expect(await problems(publishMetric(f, 'refund_rate', 1, 1))).toEqual(['$.meaning meaning_needed']);
        f.erden.metrics = async () => ({ status: 'busy' });
        await expect(publishMetric(f, 'refund_rate', 1, 1)).rejects.toMatchObject({
            status: 409,
            code: 'metrics.check_again',
        });
        expect(await status(f)).toBe('draft');
        f.erden.metrics = async () => ({ status: 'unavailable' });
        await publishMetric(f, 'refund_rate', 1, 1);
        expect(await status(f)).toBe('published');
    });

    it('checks once more when a part was reworded meanwhile, then asks for another try', async () => {
        const f = await world();
        let revision = 2;
        let checks = 0;
        const reword = () =>
            f.service.save('alice', 'refunds', {
                version: 1,
                baseRevision: revision++,
                definition: { ...refundsMetric(f.sales), label: `Refunds ${revision}` },
            });
        const write = vi.fn(async () => undefined);
        f.erden.metrics = async () => {
            checks++;
            await reword();
            return { status: 'passed' };
        };
        await expect(f.service.publishWith('alice', RATE, write)).rejects.toMatchObject({
            code: 'metrics.check_again',
        });
        expect([checks, write.mock.calls.length, await status(f)]).toEqual([2, 0, 'draft']);
        // Reworded only during the first check.
        f.erden.metrics = async () => {
            if (++checks === 3) {
                await reword();
            }
            return { status: 'passed' };
        };
        await f.service.publishWith('alice', RATE, write);
        expect([checks, write.mock.calls.length, await status(f)]).toEqual([4, 1, 'published']);
    });
});

it.each([true, false])('asks the server’s one Erden with the flag on alone: %s', async (on) => {
    const check = vi.spyOn(ErdenRunner.prototype, 'check').mockResolvedValue({ status: 'busy' });
    const close = vi.spyOn(ErdenRunner.prototype, 'close');
    cleanup.push(() => vi.restoreAllMocks());
    const f = await metricsWorld(cleanup, [], { 'erden-projects': on });
    await make(f, flowMetric(f.sales));
    const publishing = f.uses.publishWith('alice', [{ metric: 'gross_sales', version: 1 }], async () => 'done');
    await (on
        ? expect(publishing).rejects.toMatchObject({ code: 'metrics.check_again' })
        : expect(publishing).resolves.toBe('done'));
    expect(check).toHaveBeenCalledTimes(on ? 1 : 0);
    const { edge, dispose } = await makeTestRuntime();
    expect(await Context.get(edge.services, ErdenChecks).metrics([sales('sales')], [])).toEqual({ status: 'busy' });
    await dispose();
    expect(close).toHaveBeenCalled();
});
