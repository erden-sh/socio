/**
 * What the metric tools answer, without a transport: connected agents' and
 * socios' call these with their reader, and see no more than the service
 * shows that reader. Answers are data (`untrusted`) and small: long text is
 * cut, and nothing a person's screen needs is in them.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import { METRIC_UNTRUSTED, type ListMetricsInput, type ReadMetricInput } from '@socio/shared/metrics/agent-tools';
import type { MetricSummary } from '@socio/shared/metrics/api';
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

const cut = (text: string, most: number) => {
    const letters = [...text];
    return letters.length > most ? `${letters.slice(0, most).join('')}…` : text;
};

/** A unit in words. For money, its currency, and whether its columns hold cents: a sum of them isn't dollars. */
const unitWords = (unit: MetricUnit) =>
    unit.unit !== 'money' ? unit.unit : unit.minorUnits ? `${unit.currency}, stored in minor units` : unit.currency;
/** Which kind of money: its definition's, or for a ratio that is an amount, its part's. */
const basisOf = ({ unit }: MetricSummary) => (unit.unit === 'money' ? { basis: unit.basis } : {});

/** What tells one metric from another: its words, what it counts by, and what it leaves out. */
function listed(m: MetricSummary) {
    const more = (m.leavesOut?.length ?? 0) - LISTED_EXCLUSIONS;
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
        ...(m.leavesOut
            ? {
                  leavesOut: [
                      ...m.leavesOut.slice(0, LISTED_EXCLUSIONS).map((label) => cut(label, LISTED_LABEL)),
                      ...(more > 0 ? [`and ${more} more`] : []),
                  ],
              }
            : {}),
        ...(m.ratioOf ? { ratioOf: m.ratioOf.map(({ metric, version }) => `${metric} v${version}`) } : {}),
    };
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
            untrusted: METRIC_UNTRUSTED,
        };
    }
}

export function metricReads(service: Pick<Metrics, 'list' | 'read'>) {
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
    };
}
export type MetricReads = ReturnType<typeof metricReads>;
