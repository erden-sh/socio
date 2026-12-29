/**
 * Metrics as an ontology file (Turtle): each one's kind, wording, unit
 * and parts as statements, and the rest of its definition as JSON, which
 * only Socio reads. The same metrics always give the same text. Labels
 * and meanings are whatever someone typed: every string is escaped, and
 * a name or namespace that isn't one is refused.
 */
import { SPEC_NAME } from '../dataset-query/spec.js';

import { canonicalJson, type MetricKind, type MoneyBasis } from './definition.js';
import type { ResolvedMetric } from './units.js';

/** Where the metrics and the shared vocabulary live. */
export interface MetricNamespaces {
    /** The short name the file uses for the workspace's metrics, `acme`. */
    prefix: string;
    /** Their namespace, ending in `#` or `/`. */
    metrics: string;
    /** The vocabulary's namespace (`an:`). */
    vocabulary: string;
}

/** A metric to write, with its version where two versions of one metric are written: a ratio may divide them. */
export interface VersionedMetric extends ResolvedMetric {
    version?: number;
}

const CLASSES: Record<MetricKind, string> = {
    flow: 'an:Flow',
    balance: 'an:Balance',
    ratio: 'an:Ratio',
    distinct: 'an:DistinctCount',
};
const BASES: Record<MoneyBasis, string> = {
    run_rate: 'an:RunRate',
    pipeline: 'an:Pipeline',
    booked: 'an:Booked',
    billed: 'an:Billed',
    collected: 'an:Collected',
};

const SHORT: Record<string, string> = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
/**
 * A string literal. Control and invisible characters are written as
 * escapes, so the file shows what it holds; half a surrogate pair, which
 * no file can hold, becomes U+FFFD.
 */
export function turtleString(text: string): string {
    const escaped = text.replace(/\p{Cs}/gu, '\uFFFD').replace(/[\\"\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => {
        const hex = char.codePointAt(0)!.toString(16).toUpperCase();
        return SHORT[char] ?? (hex.length > 4 ? `\\U${hex.padStart(8, '0')}` : `\\u${hex.padStart(4, '0')}`);
    });
    return `"${escaped}"`;
}

function iri(text: string): string {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:[^\p{Cc}\p{Z}\p{Cs}<>"{}|^`\\]*[#/]$/u.test(text)) {
        throw new Error('A namespace is an absolute IRI that ends in # or /.');
    }
    return `<${text}>`;
}

/**
 * The metrics as one Turtle file, in the order of their names. Where one metric
 * is there in two versions, each is named with its version (`refunds-v2`, which
 * no metric's own name can be). A ratio's part that is here only in another
 * version is refused.
 */
export function metricsTurtle(metrics: readonly VersionedMetric[], ns: MetricNamespaces): string {
    if (!/^[a-z][a-z0-9_]*$/.test(ns.prefix) || ns.prefix === 'an' || ns.prefix === 'rdfs') {
        throw new Error('A prefix is lowercase letters, digits and _, and not "an" or "rdfs".');
    }
    const named = (name = '') => {
        if (!SPEC_NAME.test(name)) {
            throw new Error('Not a metric’s name: run checkMetricDefinition first.');
        }
        return `${ns.prefix}:${name}`;
    };
    const versions = new Map<string, Set<number | undefined>>();
    for (const { definition, version } of metrics) {
        versions.set(definition.metric, (versions.get(definition.metric) ?? new Set()).add(version));
    }
    const pinned = (name?: string, version?: number) => {
        const written = versions.get(name ?? '') ?? new Set();
        // Else the ratio would be read as one of the version that is here.
        if (written.size && !written.has(undefined) && !written.has(version)) {
            throw new Error(`Version ${version} of "${name}" isn’t among these metrics.`);
        }
        return named(name) + (version !== undefined && written.size > 1 ? `-v${version}` : '');
    };
    const prefixes: Array<[string, string]> = [
        [ns.prefix, ns.metrics],
        ['an', ns.vocabulary],
        ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
    ];
    const seen = new Set<string>();
    const blocks = [...metrics]
        .sort((a, b) =>
            a.definition.metric === b.definition.metric
                ? (a.version ?? 0) - (b.version ?? 0)
                : a.definition.metric < b.definition.metric
                  ? -1
                  : 1,
        )
        .map(({ definition, unit, version }) => {
            const { metric, label, meaning, kind, basis: _, comparedBecause, ...rest } = definition;
            const subject = pinned(metric, version);
            if (seen.has(subject)) {
                throw new Error(`Two metrics are named "${metric}".`);
            }
            seen.add(subject);
            const lines = [
                `${subject} a ${CLASSES[kind]}`,
                `rdfs:label ${turtleString(label)}`,
                `an:meaning ${turtleString(meaning)}`,
                ...(kind === 'ratio'
                    ? [
                          `an:numerator ${pinned(rest.numerator?.metric, rest.numerator?.version)}`,
                          `an:denominator ${pinned(rest.denominator?.metric, rest.denominator?.version)}`,
                      ]
                    : []),
                ...(comparedBecause === undefined ? [] : [`an:comparedBecause ${turtleString(comparedBecause)}`]),
                ...(unit.unit === 'money' ? [`an:basis ${BASES[unit.basis]}`] : []),
                `an:unit ${turtleString(unit.unit)}`,
                // Whether figures are in cents: the same amount is a hundred times another without it.
                ...(unit.unit === 'money'
                    ? [`an:currency ${turtleString(unit.currency)}`, `an:minorUnits ${unit.minorUnits}`]
                    : []),
                // The rest, and a ratio's pinned versions, which the lines above don't say.
                `an:definition ${turtleString(canonicalJson(rest))}`,
            ];
            return `${lines.join(' ;\n  ')} .\n`;
        });
    return [prefixes.map(([name, at]) => `@prefix ${name}: ${iri(at)} .\n`).join(''), ...blocks].join('\n');
}
