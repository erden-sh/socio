// Metrics as an Erden project, checked by the real `erden` (@erden-sh/cli).
import { describe, expect, it } from 'vitest';

import { MONEY_BASES, type MetricDefinition } from '@socio/shared/metrics/definition';
import { turtleString, type VersionedMetric } from '@socio/shared/metrics/turtle';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { metricsProject, type ProjectFiles } from '../src/server/erden/project.js';
import { ANALYTICS_VOCABULARY } from '../src/server/erden/vocabulary.js';

import { erdenCheck, NO_ERDEN } from './helpers/erden.js';
import { buyers, netSales, openOrders, passing, refundRate } from './helpers/metric-fixtures.js';

const ns = { prefix: 'acme', metrics: 'https://example.invalid/acme/metrics#' };
const usd = (basis: (typeof MONEY_BASES)[number]): MetricUnit => ({
    unit: 'money',
    basis,
    currency: 'USD',
    minorUnits: true,
});
const flow = (metric: string, basis: (typeof MONEY_BASES)[number], version?: number): VersionedMetric => ({
    definition: passing(netSales, (def) => Object.assign(def, { metric, basis })),
    unit: usd(basis),
    ...(version === undefined ? {} : { version }),
});
const ratio = (edit: Partial<MetricDefinition> = {}): VersionedMetric => ({
    definition: passing(refundRate, (def) => Object.assign(def, edit)),
    unit: { unit: 'percent' },
});

/** One metric of each kind, every kind of money, and a reason to compare two of them. */
const every = (): VersionedMetric[] => [
    ...MONEY_BASES.map((basis) => flow(`sales_${basis}`, basis)),
    { definition: passing(openOrders), unit: usd('booked') },
    { definition: passing(buyers), unit: { unit: 'count' } },
    ratio({
        numerator: { metric: 'sales_collected', version: 1 },
        denominator: { metric: 'sales_collected', version: 1 },
    }),
    ratio({
        metric: 'paid_share',
        numerator: { metric: 'sales_collected', version: 1 },
        denominator: { metric: 'open_orders', version: 1 },
        comparedBecause: 'How much of what was booked is paid.',
    }),
];
const project = () => metricsProject(every(), ns);
const edited = (from: string, to: string, file = 'metrics.ttl'): ProjectFiles => {
    const files = project();
    expect(files[file]).toContain(from);
    return { ...files, [file]: files[file]!.replace(from, to) };
};
/** A file's terms of the vocabulary, outside its strings. */
const terms = (turtle: string) => new Set(turtle.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/\ban:[A-Za-z]\w*/g));

describe.skipIf(NO_ERDEN)('metrics as an Erden project', () => {
    it('passes erden check, with every term declared', async () => {
        const files = project();
        const run = await erdenCheck(files);
        expect(run).toMatchObject({ code: 0, findings: [], undeclared: [] });
        const declared = new Set([...ANALYTICS_VOCABULARY.matchAll(/^(an:\w+) a /gm)].map((match) => match[1]));
        const used = terms(files['metrics.ttl']!);
        expect([...used].filter((term) => !declared.has(term!))).toEqual([]);
        // The file really has them all: each kind, each kind of money, and what is said of a metric.
        const classes = ['an:Metric', 'an:MoneyMetric', 'an:MoneyBasis'];
        expect([...declared].filter((term) => !used.has(term!))).toEqual(classes);
    });

    it.each([
        ['a kind that isn’t one', ' a an:Balance', ' a an:Balanse', /open_orders: This uses a term/],
        ['a ratio misspelled', 'refund_rate a an:Ratio', 'refund_rate a an:Ratioo', /refund_rate: This uses a term/],
        ['no kind', 'buyers a an:DistinctCount', 'buyers a an:Metric', /buyers: A metric is one of these/],
        [
            'two kinds',
            'buyers a an:DistinctCount',
            'buyers a an:DistinctCount, an:Flow',
            /buyers: A metric is one of these/,
        ],
        [
            'a basis that isn’t one',
            'an:basis an:Collected',
            'an:basis an:Colected',
            /sales_collected: .*(kind of money|term)/,
        ],
        ['no basis', '  an:basis an:Pipeline ;\n', '', /sales_pipeline: Say which kind of money/],
        ['a property that isn’t one', 'an:minorUnits true', 'an:minorUnit true', /This uses a term/],
        [
            'money without a currency',
            'an:unit "count"',
            'an:unit "money"',
            /buyers: A metric in money declares its currency/,
        ],
        ['a unit that isn’t one', 'an:unit "count"', 'an:unit "counts"', /buyers: Declare the metric’s unit/],
        ['two kinds of money compared without a reason', /./, '', /paid_share: This rate divides one kind of money/],
    ])('fails erden check for %s', async (what, from, to, finding) => {
        const files =
            typeof from === 'string'
                ? edited(from, to)
                : edited('  an:comparedBecause "How much of what was booked is paid." ;\n', '');
        const run = await erdenCheck(files);
        expect(run.code, what).toBe(1);
        expect(
            run.findings.some((line) => finding.test(line)),
            run.findings.join('\n'),
        ).toBe(true);
    });

    const reason = 'an:comparedBecause "How much of what was booked is paid."';
    it.each([
        ['a blank name', 'rdfs:label "Open orders"', 'rdfs:label " "', /open_orders: Give the metric one name/],
        ['a blank meaning', 'an:meaning "Orders placed', 'an:meaning "" ; rdfs:comment "', /open_orders: Say in one/],
        ['a blank currency', 'an:currency "USD"', 'an:currency ""', /Declare one currency/],
        ['a blank reason', reason, 'an:comparedBecause " "', /paid_share: Say in words why/],
        ['two currencies', 'an:currency "USD"', 'an:currency "EUR"', /paid_share: Both parts .* same currency/],
        ['cents over dollars', 'an:minorUnits true', 'an:minorUnits false', /paid_share: Both parts .* same currency/],
        [
            'a ratio over a metric',
            'an:numerator acme:sales_collected',
            'an:numerator acme:refund_rate',
            /isn’t a ratio/,
        ],
        [
            'a metric over a ratio',
            'an:denominator acme:open_orders',
            'an:denominator acme:refund_rate',
            /isn’t a ratio/,
        ],
    ])('fails erden check for %s, as Socio’s own checker does', async (what, from, to, finding) => {
        // The first metric that matches: open orders, for what every money metric says.
        const text = project()['metrics.ttl']!;
        const at = /currenc|cents/.test(what) ? text.indexOf('acme:open_orders a ') : 0;
        expect(text.slice(at)).toContain(from);
        const run = await erdenCheck({
            ...project(),
            'metrics.ttl': text.slice(0, at) + text.slice(at).replace(from, to),
        });
        expect(run.code).toBe(1);
        expect(run.findings.join('\n')).toMatch(finding);
    });

    it('fails erden check for every space that Socio’s own checker trims', async () => {
        const spaces = [...Array(0x10000).keys()].map((code) => String.fromCharCode(code)).filter((c) => !c.trim());
        const blank = turtleString(spaces.join(''));
        const text = project()
            ['metrics.ttl']!.replace('rdfs:label "Open orders"', `rdfs:label ${blank}`)
            .replace(/an:meaning "Orders placed[^"]*"/, `an:meaning ${blank}`)
            .replace(reason, `an:comparedBecause ${blank}`)
            .replaceAll('an:currency "USD"', `an:currency ${blank}`);
        const { findings } = await erdenCheck({ ...project(), 'metrics.ttl': text });
        expect(findings).toEqual(
            expect.arrayContaining([
                'open_orders: Give the metric one name.',
                'open_orders: Say in one sentence what the metric measures.',
                'open_orders: Declare one currency.',
                'paid_share: Say in words why the two are compared.',
            ]),
        );
    });

    it('reads a term’s address in someone’s words as words', async () => {
        const definition = passing(buyers, (def) => {
            def.meaning = 'https://socio.sh/ontology/analytics#Flowz';
        });
        const run = await erdenCheck(metricsProject([{ definition, unit: { unit: 'count' } }], ns));
        expect(run).toMatchObject({ code: 0, findings: [] });
    });

    it('fails erden check for a term the vocabulary lost', async () => {
        const without = ANALYTICS_VOCABULARY.replace(/^an:minorUnits a [^]*? \.\n/m, '');
        expect(without).not.toContain('an:minorUnits');
        const run = await erdenCheck({ ...project(), 'analytics.ttl': without });
        expect(run.code).toBe(1);
        expect(run.findings.join('\n')).toContain('This uses a term the metrics vocabulary doesn’t have.');
    });

    it('checks a ratio of two versions of one metric, each by its own words', async () => {
        const both = ratio({
            numerator: { metric: 'refunds_paid', version: 2 },
            denominator: { metric: 'refunds_paid', version: 1 },
        });
        const parts = (second: 'collected' | 'booked') => [
            both,
            flow('refunds_paid', second, 2),
            flow('refunds_paid', 'collected', 1),
        ];
        const files = metricsProject(parts('collected'), ns);
        expect(files['metrics.ttl']).toContain('an:numerator acme:refunds_paid-v2 ;');
        expect(files['metrics.ttl']).toContain('an:denominator acme:refunds_paid-v1 ;');
        expect(await erdenCheck(files)).toMatchObject({ code: 0, undeclared: [] });
        const mixed = await erdenCheck(metricsProject(parts('booked'), ns));
        expect(mixed.code).toBe(1);
        expect(mixed.findings.join('\n')).toContain('refund_rate: This rate divides one kind of money');
    });
});

it('refuses a ratio whose part is here only in another version', () => {
    const over = { metric: 'sales', version: 1 };
    const metrics = [
        ratio({ numerator: { metric: 'sales', version: 2 }, denominator: over }),
        flow('sales', 'booked', 1),
    ];
    expect(() => metricsProject(metrics, ns)).toThrow('Version 2 of "sales" isn’t among these metrics.');
});

it('writes the same files for the same metrics, and refuses a namespace that isn’t one', () => {
    expect(metricsProject(every().reverse(), ns)).toEqual(project());
    expect(() => metricsProject(every(), { ...ns, metrics: 'https://example.invalid/a" ' })).toThrow('namespace');
});
