/**
 * What the metric tools answer, without a transport: connected agents' and
 * socios' call these with their reader, and see no more than the service
 * shows that reader. Answers are data (`untrusted`) and small: long text is
 * cut, and nothing a person's screen needs is in them.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { formatCell } from '@socio/shared/dataset-views/format';
import { APP_LOCALE } from '@socio/shared/locale';
import {
    METRIC_UNTRUSTED,
    type ListMetricsInput,
    type QueryMetricInput,
    type ReadMetricInput,
} from '@socio/shared/metrics/agent-tools';
import { METRIC_ROUTE_CODES, type MetricSummary } from '@socio/shared/metrics/api';
import type { MetricUnit } from '@socio/shared/metrics/units';

import type { DataReader } from '../dataspace/contract.js';

import { MetricError, type Metrics } from './service.js';

/** The most metrics one answer lists. */
export const LISTED = 20;
/** Characters of a meaning, and of a label, in a list. */
export const LISTED_TEXT = 240;
const LISTED_LABEL = 80;
/** The exclusions a list names of one metric. */
const LISTED_EXCLUSIONS = 5;
/** The most steps one answer has: a year of days. */
export const STEPS = 366;
/** The most problems of a request an answer lists. */
const PROBLEMS = 10;

const cut = (text: string, most: number) => {
    const letters = [...text];
    return letters.length > most ? `${letters.slice(0, most).join('')}…` : text;
};

/** A unit in words. For money, its currency, and whether its columns hold cents: a sum of them isn't dollars. */
const unitWords = (unit: MetricUnit) =>
    unit.unit !== 'money' ? unit.unit : unit.minorUnits ? `${unit.currency}, stored in minor units` : unit.currency;
/** Which kind of money: its definition's, or for a ratio that is an amount, its part's. */
const basisOf = ({ unit }: MetricSummary) => (unit.unit === 'money' ? { basis: unit.basis } : {});

/** A currency's code, and the digits its amounts have after the point. */
const currencyDigits = (currency: string) =>
    new Intl.NumberFormat(APP_LOCALE, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;

/** A figure as an agent may repeat it: dollars, never the cents a column holds. */
function amount(value: number | null, unit: MetricUnit): number | null {
    if (value === null || unit.unit !== 'money') {
        return value === null ? null : Number(value.toFixed(6));
    }
    return Number((unit.minorUnits ? value / 10 ** currencyDigits(unit.currency) : value).toFixed(4));
}
/** The same as a dashboard writes it. */
const written = (value: number, unit: MetricUnit, timeZone: string) =>
    formatCell(
        value,
        {
            fallback: 'number',
            ...(unit.unit === 'money'
                ? { kind: 'currency', settings: { currency: unit.currency, minorUnits: unit.minorUnits } }
                : {
                      kind: unit.unit === 'percent' ? 'percent' : 'number',
                      settings: unit.unit === 'percent' ? { decimals: 1 } : {},
                  }),
        },
        { timeZone },
    );

/** The labels of what a metric leaves out, the first few of them. */
function leavesOut({ leavesOut: labels }: MetricSummary) {
    if (!labels) {
        return {};
    }
    const more = labels.length - LISTED_EXCLUSIONS;
    const first = labels.slice(0, LISTED_EXCLUSIONS).map((label) => cut(label, LISTED_LABEL));
    return { leavesOut: more > 0 ? [...first, `and ${more} more`] : first };
}

/** What tells one metric from another: its words, what it counts by, and what it leaves out. */
function listed(m: MetricSummary) {
    return {
        metric: m.metric,
        version: m.version,
        ...(m.status === 'draft' ? { draft: true } : {}),
        label: cut(m.label, LISTED_LABEL),
        meaning: cut(m.meaning, LISTED_TEXT),
        kind: m.kind,
        ...basisOf(m),
        unit: unitWords(m.unit),
        ...(m.datedBy ? { datedBy: m.datedBy } : {}),
        ...leavesOut(m),
        ...(m.ratioOf ? { ratioOf: m.ratioOf.map(({ metric, version }) => `${metric} v${version}`) } : {}),
    };
}

/** What is wrong with what was asked, by its place. */
function problemsOf(error: MetricError | DataError) {
    const { problems } = (error instanceof MetricError ? error.extra : {}) as { problems?: SpecProblem[] };
    return problems
        ? {
              problems: problems
                  .slice(0, PROBLEMS)
                  .map(({ path, message }) => ({ path, message: cut(message, LISTED_TEXT) })),
          }
        : {};
}

const REFUSED = [400, 403, 404, 409, 413, 429];

/** The work's answer, or a refusal the agent can act on; anything else is the tool's own failure. */
async function answered(work: () => Promise<object>) {
    try {
        return { ...(await work()), untrusted: METRIC_UNTRUSTED };
    } catch (error) {
        if (!(error instanceof MetricError || error instanceof DataError) || !REFUSED.includes(error.status)) {
            throw error;
        }
        return {
            outcome: error.status === 404 ? 'not_found' : error.status === 409 ? 'conflict' : 'error',
            ...(error.code ? { code: error.code } : {}),
            message: error.message,
            ...problemsOf(error),
            untrusted: METRIC_UNTRUSTED,
        };
    }
}

export function metricReads(service: Pick<Metrics, 'list' | 'read' | 'query'>) {
    return {
        list: (reader: DataReader, { words, ...filter }: ListMetricsInput) =>
            answered(async () => {
                const { metrics, next } = await service.list(reader, {
                    ...filter,
                    ...(words ? { q: words } : {}),
                    limit: LISTED,
                });
                if (metrics.length || filter.after !== undefined) {
                    return { metrics: metrics.map(listed), ...(next ? { next } : {}) };
                }
                // So that "there is none" is what the agent found, not a word it searched for.
                const all = await service.list(reader, { limit: LISTED });
                return {
                    metrics: [],
                    note: !all.metrics.length
                        ? 'There is no metric you can read for this person. Tell them you found none.'
                        : all.next
                          ? 'None matches. These are the first of the others: list without words for the rest. If none fits, tell the person there is no metric for this.'
                          : 'None matches. If none of the others fits either, tell the person there is no metric for this.',
                    ...(all.metrics.length
                        ? {
                              others: all.metrics.map(({ metric, label, status }) => ({
                                  metric,
                                  ...(status === 'draft' ? { draft: true } : {}),
                                  label: cut(label, LISTED_LABEL),
                              })),
                          }
                        : {}),
                };
            }),
        read: (reader: DataReader, { metric: name, version }: ReadMetricInput) =>
            answered(async () => {
                const { metric, versions } = await service.read(reader, name, version);
                const draft = versions.find((v) => v.status === 'draft');
                return {
                    metric: metric.metric,
                    version: metric.version,
                    status: metric.status,
                    ...basisOf(metric),
                    unit: unitWords(metric.unit),
                    ...(metric.archivedAt !== undefined ? { archived: true } : {}),
                    ...(metric.unitChanged
                        ? {
                              unitChanged: {
                                  was: unitWords(metric.unit),
                                  now: metric.unitChanged.now && unitWords(metric.unitChanged.now),
                              },
                              note: 'What its columns hold was changed since this version was saved, so its figures can’t be used until its owner publishes a new version.',
                          }
                        : {}),
                    // Its owner's alone: what a change of it starts from.
                    ...(metric.revision !== undefined ? { revision: metric.revision } : {}),
                    definition: metric.definition,
                    // Every one the reader sees, newest first.
                    published: versions.filter((v) => v !== draft).map((v) => v.version),
                    ...(draft ? { draftVersion: draft.version } : {}),
                };
            }),
        query: (reader: DataReader, { metric: name, version, range, by }: QueryMetricInput) =>
            answered(async () => {
                const body = {
                    ...(version ? { version } : {}),
                    ...(range ? { range } : {}),
                    ...(by ? { bucket: by } : {}),
                };
                const { metric, value, series, range: days, timeZone, asOf } = await service.query(reader, name, body);
                if (series && series.length > STEPS) {
                    return {
                        outcome: 'error',
                        code: METRIC_ROUTE_CODES.tooManySteps,
                        message: `This is ${series.length} steps, and an answer has at most ${STEPS}. Ask for longer steps or a shorter range.`,
                    };
                }
                const { unit } = metric;
                return {
                    metric: metric.metric,
                    version: metric.version,
                    ...(metric.status === 'draft' ? { draft: true } : {}),
                    ...(metric.archivedAt !== undefined ? { archived: true } : {}),
                    label: cut(metric.label, LISTED_LABEL),
                    meaning: cut(metric.meaning, LISTED_TEXT),
                    ...basisOf(metric),
                    ...leavesOut(metric),
                    value: amount(value, unit),
                    unit: unit.unit === 'money' ? unit.currency : unit.unit,
                    ...(value === null
                        ? { note: 'No value: there is nothing to count here, or to divide by. That is not zero.' }
                        : { shown: written(value, unit, timeZone) }),
                    ...(days && !range ? { defaultRange: true } : {}),
                    ...days,
                    ...(asOf ? { asOf } : {}),
                    timeZone,
                    ...(series
                        ? { steps: series.map((step) => [step.from.slice(0, 10), amount(step.value, unit)]) }
                        : {}),
                };
            }),
    };
}
export type MetricReads = ReturnType<typeof metricReads>;
