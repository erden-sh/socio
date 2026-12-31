/**
 * What the metric tools answer, without a transport: connected agents' and
 * socios' call these with their reader, and see no more than the service
 * shows that reader. Answers are data (`untrusted`) and small: long text is
 * cut, and nothing a person's screen needs is in them.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { WhenRead } from '@socio/foundation/turns/define-tool';
import {
    addMetricBlock,
    type MetricBlockWords,
    type MetricChoices,
    type MetricShow,
    type WrittenDashboard,
} from '@socio/shared/dashboards/metric-block';
import { RANGE_PARAM } from '@socio/shared/dashboards/range';
import { AUTO_STEP } from '@socio/shared/dashboards/steps';
import type { EmptyReason, MissingAmounts } from '@socio/shared/dataset-query/result';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { formatCell } from '@socio/shared/dataset-views/format';
import {
    METRIC_UNTRUSTED,
    type ListMetricsInput,
    type QueryMetricInput,
    type ReadMetricInput,
} from '@socio/shared/metrics/agent-tools';
import { METRIC_ROUTE_CODES, type MetricFigure, type MetricSummary } from '@socio/shared/metrics/api';
import { currencyDigits } from '@socio/shared/metrics/column-unit';
import { RANGE_EXAMPLES, rangeWindow } from '@socio/shared/metrics/range-text';
import { recordedWords } from '@socio/shared/metrics/sample-words';
import type { AmountUnit, MetricUnit } from '@socio/shared/metrics/units';
import type { ToolRefusal } from '@socio/shared/runs/tool-outcomes';

import type { DataReader } from '../dataspace/contract.js';

import { MetricError, type Metrics } from './service.js';

/** The most metrics one answer lists. */
export const LISTED = 20;
/** Characters of a meaning, and of a label, in a list. */
export const LISTED_TEXT = 240;
export const LISTED_LABEL = 80;
/** The exclusions a list names of one metric. */
const LISTED_EXCLUSIONS = 5;
/** The most steps one answer has: a year of days. */
export const STEPS = 366;

export const cut = (text: string, most: number) => {
    const letters = [...text];
    return letters.length > most ? `${letters.slice(0, most).join('')}…` : text;
};

/** A unit in words. For money, its currency, and whether its columns hold cents: a sum of them isn't dollars. */
const unitWords = (unit: MetricUnit) =>
    unit.unit !== 'money' ? unit.unit : unit.minorUnits ? `${unit.currency}, stored in minor units` : unit.currency;
/** Which kind of money: its definition's, or for a ratio that is an amount, its part's. */
export const basisOf = ({ unit }: Pick<MetricSummary, 'unit'>) => (unit.unit === 'money' ? { basis: unit.basis } : {});

/** A figure as an agent may repeat it: dollars, never the cents a column holds. Whole: only `shown` is rounded. */
const amount = (value: number | null, unit: MetricUnit) =>
    value !== null && unit.unit === 'money' && unit.minorUnits ? value / 10 ** currencyDigits(unit.currency) : value;
/** The same as a dashboard writes it. */
export const written = (value: number, unit: AmountUnit, timeZone: string) =>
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
export function leavesOut({ leavesOut: labels }: Pick<MetricSummary, 'leavesOut'>) {
    if (!labels?.length) {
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

const REFUSED = [400, 403, 404, 409, 413, 429];

/** An error the agent can act on, in the shape every tool refuses in. */
export const refusal = (error: MetricError | DataError): { outcome: ToolRefusal; code?: string; message: string } => ({
    outcome: error.status === 404 ? 'not_found' : error.status === 409 ? 'conflict' : 'error',
    ...(error.code ? { code: error.code } : {}),
    message: error.message,
});

/** The work's answer, or a refusal the agent can act on; anything else is the tool's own failure. */
export async function answered<const Answer extends object>(
    work: () => Promise<Answer>,
): Promise<WhenRead<Answer, (Answer | ReturnType<typeof refusal>) & { untrusted: string }>> {
    type Given = WhenRead<Answer, (Answer | ReturnType<typeof refusal>) & { untrusted: string }>;
    try {
        return { ...(await work()), untrusted: METRIC_UNTRUSTED } as Given;
    } catch (error) {
        if (!(error instanceof MetricError || error instanceof DataError) || !REFUSED.includes(error.status)) {
            throw error;
        }
        return { ...refusal(error), untrusted: METRIC_UNTRUSTED } as Given;
    }
}

/** The window a range's text names, none for none; or why it can't be read. */
export function askedRange(
    range: string | undefined,
): { range?: QueryWindow } | { refused: { outcome: ToolRefusal; code: string; message: string } } {
    if (range === undefined) {
        return {};
    }
    const window = rangeWindow(range);
    return window
        ? { range: window }
        : {
              refused: {
                  outcome: 'error',
                  code: METRIC_ROUTE_CODES.badRequest,
                  message: `“${cut(range, 40)}” isn’t a range of days. Write one such as ${RANGE_EXAMPLES}, with days that exist and the first day first.`,
              },
          };
}

/** Why there is no value, for an agent to say. None of them is a zero. */
const NO_VALUE: Record<EmptyReason, string> = {
    no_rows: 'There is nothing to count in these days. That may be true, or the data may not cover them.',
    no_amounts: 'There are rows, but what they add up to isn’t known: a part of this has no amount in any of its rows.',
    cut_short: 'There were too many rows to read them all.',
    no_divisor: 'There is nothing to divide by.',
    no_level: 'No row says what the level is.',
    no_dates: 'There are no such dates.',
    not_sampled: 'What this level was wasn’t recorded at the end of these days.',
};
/** What a figure leaves out because nobody entered an amount, or that it wasn't checked. */
const lacking = ({ missing, amountsUnchecked }: Pick<MetricFigure, 'missing' | 'amountsUnchecked'>) => ({
    ...(missing
        ? {
              rowsWithoutAmount: missing,
              rowsNote: 'The figure leaves these rows out, as they have no amount. Say so beside it.',
          }
        : {}),
    ...(amountsUnchecked
        ? {
              amountsNotChecked:
                  'This metric has too many conditions to count the rows without an amount. There may be some.',
          }
        : {}),
});

/** A figure with what says which it is: its unit, its days, and its steps. `chosen`: the agent gave the range. */
export function figure(
    {
        value,
        empty,
        series,
        range,
        timeZone,
        asOf,
        sample,
        ...more
    }: Pick<
        MetricFigure,
        'value' | 'empty' | 'missing' | 'amountsUnchecked' | 'series' | 'range' | 'timeZone' | 'asOf' | 'sample'
    >,
    unit: MetricUnit,
    chosen: boolean,
) {
    if (series && series.length > STEPS) {
        throw new MetricError(
            `This is ${series.length} steps, and an answer has at most ${STEPS}. Ask for longer steps or a shorter range.`,
            400,
            METRIC_ROUTE_CODES.tooManySteps,
        );
    }
    return {
        value: amount(value, unit),
        unit: unit.unit === 'money' ? unit.currency : unit.unit,
        ...(value === null
            ? { noValue: `${empty ? NO_VALUE[empty] : 'Its rows don’t say why.'} It is not zero.` }
            : { shown: written(value, unit, timeZone) }),
        ...lacking(more),
        ...(range && !chosen ? { defaultRange: true } : {}),
        ...range,
        ...(asOf ? { asOf } : {}),
        ...(sample ? recordedWords(sample) : {}),
        timeZone,
        ...(series ? stepsOf(series, unit) : {}),
    };
}

/** Each step by its first day; beside them, those the dates cut, the ones that lack amounts, and why one is empty unless it only has no rows. */
function stepsOf(series: NonNullable<MetricFigure['series']>, unit: MetricUnit) {
    const day = (from: string) => from.slice(0, 10);
    const why = series.flatMap(({ from, empty }) => (empty && empty !== 'no_rows' ? [[day(from), empty]] : []));
    const without = series.flatMap(({ from, missing }) => (missing ? [[day(from), missing]] : []));
    const days = series.flatMap(({ from, cut }) => (cut ? [[day(from), { days: cut.days, of: cut.of }]] : []));
    const recorded = series.flatMap(({ from, sample }) => (sample ? [[day(from), recordedWords(sample)]] : []));
    return {
        steps: series.map((step) => [day(step.from), amount(step.value, unit)]),
        ...(days.length
            ? {
                  partialDays: Object.fromEntries(days) as Record<string, { days: number; of: number }>,
                  partialNote:
                      'These steps count only some of their days, so a lower figure there is no drop. Say so if you give one, and don’t compare it with a whole step.',
              }
            : {}),
        ...(why.length ? { noValueInSteps: Object.fromEntries(why) as Record<string, EmptyReason> } : {}),
        // By step: a level's value is one day's, which isn't always the step's last.
        ...(recorded.length ? { recordedInSteps: Object.fromEntries(recorded) as Record<string, object> } : {}),
        ...(without.length
            ? { rowsWithoutAmountInSteps: Object.fromEntries(without) as Record<string, MissingAmounts[]> }
            : {}),
    };
}

/** The words of a block an agent adds: its own to change, as a title is. The same as the page's in English. */
const BLOCK_WORDS: MetricBlockWords = {
    range: 'Date range',
    time: 'Date',
    share: 'Share',
    overTime: (metric, step) => (step === AUTO_STEP ? `${metric} over time` : `${metric} by ${step}`),
    splitBy: (metric, field) => `${metric} by ${field}`,
};

/**
 * A metric's block for a dashboard as a person who picks it gets it
 * (`addMetricBlock`): on a dashboard with nothing else on it, whose range opens on `opensOn`.
 */
function blockOf(
    choices: MetricChoices,
    { block, splitBy }: Pick<ReadMetricInput, 'block' | 'splitBy'>,
    opensOn: QueryWindow | undefined,
    timeZone: string,
) {
    const { overTime, splits } = choices;
    const fields = splits.map(({ field }) => field);
    // A field may be called "figure", so a split is never told by its name alone.
    const show: MetricShow | undefined =
        block === 'split'
            ? splitBy !== undefined && fields.includes(splitBy)
                ? { split: splitBy }
                : undefined
            : splitBy !== undefined || ((block === 'time' || block === 'compared') && !overTime)
              ? undefined
              : block;
    if (!show) {
        const can = ['"figure"', ...(overTime ? ['"compared"', '"time"'] : [])].join(' or ');
        const split = fields.length ? `, or "split" with splitBy one of: ${fields.join(', ')}` : '';
        return { blockRefused: `“${choices.metric}” can’t be shown that way. Use block ${can}${split}.` };
    }
    const empty: WrittenDashboard = {
        ...{ schema: 1, title: choices.label, sources: {}, layout: { rows: [] }, blocks: {} },
        ...(opensOn
            ? {
                  parameters: [
                      {
                          name: RANGE_PARAM,
                          label: BLOCK_WORDS.range,
                          kind: 'window',
                          default: opensOn,
                          remember: 'url',
                      },
                  ],
              }
            : {}),
    };
    const added = addMetricBlock(empty, choices, show, BLOCK_WORDS, { timeZone });
    if (!added.ok) {
        return {};
    }
    const { metrics, parameters, blocks } = added.definition;
    return {
        dashboardBlock: { metrics, ...(parameters ? { parameters } : {}), blocks },
        blockNote:
            'Put the block in the dashboard’s "blocks" and in a row of its layout, and its version in "metrics". If the dashboard names this metric already, keep its version and read that one. Keep the dashboard’s own "range" parameter if it has one; if you add this one, tell the person the dashboard gets a date range. Put the title and labels in the person’s language.',
    };
}

export function metricReads(service: Pick<Metrics, 'list' | 'open' | 'query' | 'choices' | 'timeZone'>) {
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
        read: (reader: DataReader, { metric: name, version, block, splitBy, opensOn }: ReadMetricInput) =>
            answered(async () => {
                const asked = askedRange(opensOn);
                if ('refused' in asked) {
                    return asked.refused;
                }
                const found = await service.open(reader, name, version);
                if ('outline' in found) {
                    const { ownerUserId: _, ...words } = found.outline;
                    return {
                        ...words,
                        note: 'The person sees this metric on a dashboard but can’t read its data. Say what it means. How it is worked out, and its figures, are for people who can read the data: they can ask its owner, whom the dashboard names.',
                    };
                }
                const { metric, versions } = found;
                const draft = versions.find((v) => v.status === 'draft');
                // One they were told of and don't take now isn't news.
                const newerParts = (metric.newerParts ?? []).filter(({ kept }) => !kept);
                const shown =
                    block === undefined && splitBy === undefined
                        ? {}
                        : blockOf(
                              (await service.choices(reader, name, metric.version)).choices,
                              { block, splitBy },
                              asked.range,
                              service.timeZone(),
                          );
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
                    // Told its owner and admins: a level that isn't recorded any more loses a day each night.
                    ...(metric.recording ? { recording: metric.recording } : {}),
                    // Its owner's alone: what a change of it starts from.
                    ...(metric.revision !== undefined ? { revision: metric.revision } : {}),
                    ...(newerParts.length
                        ? {
                              newerParts: newerParts.map((part) => ({ ...part, label: cut(part.label, LISTED_LABEL) })),
                              newerPartsNote:
                                  'The person owns this ratio, and these parts have a newer definition than the version its newest published version uses. Tell them. Don’t draft a new version of the ratio unless they ask: its figures would change, and only they can publish it.',
                          }
                        : {}),
                    definition: metric.definition,
                    // Every one the reader sees, newest first.
                    published: versions.filter((v) => v !== draft).map((v) => v.version),
                    ...(draft ? { draftVersion: draft.version } : {}),
                    ...shown,
                };
            }),
        query: (reader: DataReader, { metric: name, version, range, by }: QueryMetricInput) =>
            answered(async () => {
                const asked = askedRange(range);
                if ('refused' in asked) {
                    return asked.refused;
                }
                const body = {
                    ...(version ? { version } : {}),
                    ...asked,
                    ...(by ? { bucket: by } : {}),
                };
                const found = await service.query(reader, name, body);
                const { metric } = found;
                return {
                    metric: metric.metric,
                    version: metric.version,
                    ...(metric.status === 'draft' ? { draft: true } : {}),
                    ...(metric.archivedAt !== undefined ? { archived: true } : {}),
                    label: cut(metric.label, LISTED_LABEL),
                    meaning: cut(metric.meaning, LISTED_TEXT),
                    ...basisOf(metric),
                    ...leavesOut(metric),
                    ...(found.partsLeaveOut
                        ? {
                              partsLeaveOut: found.partsLeaveOut.map((part) => ({
                                  metric: part.metric,
                                  version: part.version,
                                  ...leavesOut(part),
                              })),
                          }
                        : {}),
                    ...figure(found, metric.unit, !!asked.range),
                };
            }),
    };
}
export type MetricReads = ReturnType<typeof metricReads>;
