/**
 * What `try_metric` and `define_metric` answer, without a transport. An agent
 * can define a metric that looks right and isn't, so both show what a person
 * needs to tell: real figures, their parts, some rows, and what is left out,
 * with the figure as it would be if it weren't. What is saved is a draft only
 * the person sees and only they publish.
 */
import type { SpecColumn } from '@socio/shared/dataset-query/result';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { formatCell } from '@socio/shared/dataset-views/format';
import { METRIC_FORMAT, type DefineMetricInput, type TryMetricInput } from '@socio/shared/metrics/agent-tools';
import { METRIC_ROUTE_CODES, type MetricSummary, type MetricTry } from '@socio/shared/metrics/api';
import { METRICS_SCHEMA, readMetricDefinition, type MetricDefinition } from '@socio/shared/metrics/definition';

import { writerReader, type DataReader, type DataWriter } from '../dataspace/contract.js';

import {
    answered,
    askedRange,
    basisOf,
    cut,
    figure,
    leavesOut,
    LISTED_LABEL,
    LISTED_TEXT,
    refusal,
    written,
} from './agent-read.js';
import { MetricError, type Metrics } from './service.js';

/** The rows an answer shows, their columns, and the characters of a cell. */
const ROWS = 3;
const COLUMNS = 8;
const CELL = 80;
/** The most problems an answer lists. */
const PROBLEMS = 10;

const DRAFT_NOTE =
    'Saved as a draft only the person sees. It isn’t in use: only they can publish it, on the metric’s own page or with a dashboard that uses it. Tell them what it counts, by which date, what it leaves out (for a ratio, what each part does) and this figure, and ask whether that is right. Until they publish it, don’t present it as the workspace’s figure.';
const TRIED_NOTE = 'Nothing is saved: this is a try, not a metric. Say so if you show the figure.';

type Service = Pick<Metrics, 'read' | 'validate' | 'try' | 'create' | 'save'>;
type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/** What a unit's hint is for: a column nobody said the meaning of. */
const UNIT_CODES = new Set(['unit_needed', 'currency_needed']);

export function metricWrites(service: Service) {
    /** A metric, or a version of it, as the reader sees it; nothing when there is none for them. */
    const seen = (reader: DataReader, name: string, version?: number): Promise<MetricSummary | undefined> =>
        service.read(reader, name, version).then(
            ({ metric }) => metric,
            (error: unknown) => {
                if (error instanceof MetricError && error.status === 404) {
                    return undefined;
                }
                throw error;
            },
        );

    /** The definition with what a tool fills in: its schema, and the version of a ratio's parts, the current one. */
    const filled = async (reader: DataReader, input: Json): Promise<Json> => {
        const part = async (side: 'numerator' | 'denominator') => {
            const pin = input[side];
            if (!isJson(pin) || typeof pin.metric !== 'string' || pin.version !== undefined) {
                return {};
            }
            // One that isn't there is refused by the check, at its place.
            const found = await seen(reader, pin.metric);
            return { [side]: { ...pin, version: found?.version ?? 1 } };
        };
        return { schema: METRICS_SCHEMA, ...input, ...(await part('numerator')), ...(await part('denominator')) };
    };

    /** What to do about problems that aren't the definition's to fix. */
    const hints = async (reader: DataReader, problems: readonly SpecProblem[], definition: Json) => {
        const found: string[] = [];
        if (problems.some(({ code }) => UNIT_CODES.has(code ?? ''))) {
            found.push(
                'What a column holds is set on its dataset’s page, by someone who manages the dataset. Ask the person what it is; don’t guess it. Then ask for it with propose_unit.',
            );
        }
        for (const { path, code } of problems) {
            const pin = code === 'no_metric' ? definition[path.slice(2)] : undefined;
            if (isJson(pin) && (await seen(reader, String(pin.metric), Number(pin.version)))) {
                found.push(
                    `“${cut(String(pin.metric), LISTED_LABEL)}” isn’t the metric this ratio was saved with anymore: that one was discarded. Ask the person to save the ratio themselves if this one is meant, or name another.`,
                );
            }
        }
        return found.length ? { hint: found.join(' ') } : {};
    };

    const listed = (problems: readonly SpecProblem[]) => ({
        problems: problems
            .slice(0, PROBLEMS)
            .map(({ path, message }) => ({ path, message: cut(message, LISTED_TEXT) })),
        ...(problems.length > PROBLEMS ? { moreProblems: problems.length - PROBLEMS } : {}),
    });

    /** A definition's problems, each with its place, and where the format is; any other refusal as it is. */
    const refused = async (error: unknown, reader: DataReader, definition: Json) => {
        const problems = error instanceof MetricError ? (error.extra.problems as SpecProblem[] | undefined) : undefined;
        if (!problems) {
            throw error;
        }
        return {
            ...refusal(error as MetricError),
            ...listed(problems),
            ...(await hints(reader, problems, definition)),
            help: 'Call try_metric without a definition for the format.',
        };
    };

    /** A try as an agent shows it: the figure, what it is made of, and what it leaves out. */
    const shown = (tried: MetricTry, definition: Json, chosen: boolean) => {
        const def = readMetricDefinition(definition) as MetricDefinition;
        const { unit, timeZone } = tried;
        const parts = tried.parts.map(({ name, version, value, unit: of }) => {
            const text = value === null ? null : written(value, of, timeZone);
            if (version === undefined) {
                return [name, text];
            }
            // A ratio leaves out what its parts do: each part says so beside its figure.
            const left = tried.partsLeaveOut?.find((part) => part.metric === name && part.version === version);
            return [`${name} v${version}`, { shown: text, ...(left ? leavesOut(left) : {}) }];
        });
        // One measure that is the figure itself says nothing more.
        const made = parts.length > 1 || typeof def.value !== 'string';
        return {
            ...figure(tried, unit, chosen),
            ...(made ? { parts: Object.fromEntries(parts) as Json } : {}),
            ...leavesOut({ leavesOut: def.exclude?.map(({ label }) => label) }),
            ...(tried.withExcluded === undefined
                ? {}
                : {
                      ifNothingWereLeftOut:
                          tried.withExcluded === null ? null : written(tried.withExcluded, unit, timeZone),
                  }),
        };
    };

    return {
        try: (writer: DataWriter, { definition: input, range, by }: TryMetricInput) =>
            answered(async () => {
                if (!input) {
                    return { format: METRIC_FORMAT };
                }
                const asked = askedRange(range);
                if ('refused' in asked) {
                    return asked.refused;
                }
                const reader = writerReader(writer);
                const definition = await filled(reader, input);
                let tried: MetricTry;
                try {
                    tried = await service.try(reader, { definition, ...asked, ...(by ? { bucket: by } : {}) });
                } catch (error) {
                    return refused(error, reader, definition);
                }
                // A figure says nothing of a name that is taken, or of a metric that counts the same.
                const saves = await service.validate(writer, definition).then(
                    ({ ok, problems }) => (ok ? {} : { wontSave: listed(problems).problems }),
                    (error: unknown) => {
                        if (!(error instanceof MetricError)) {
                            throw error;
                        }
                        return error.status === 429
                            ? { notChecked: `Whether it can be saved wasn’t checked. ${error.message}` }
                            : { wontSave: [{ path: '$', message: error.message }] };
                    },
                );
                const answer = shown(tried, definition, !!asked.range);
                return {
                    ...answer,
                    ...(tried.rows ? { rows: rowsOf(tried.rows, definition, tried.timeZone) } : {}),
                    ...saves,
                    saved: TRIED_NOTE,
                };
            }),
        define: (writer: DataWriter, { definition: input, version, baseRevision }: DefineMetricInput) =>
            answered(async () => {
                const reader = writerReader(writer);
                const definition = await filled(reader, input);
                const name = String(definition.metric);
                if ((version === undefined) !== (baseRevision === undefined)) {
                    return {
                        outcome: 'error' as const,
                        code: METRIC_ROUTE_CODES.badRequest,
                        message: 'To change a metric, send both version and baseRevision: read_metric has them.',
                    };
                }
                let saved;
                try {
                    if (version === undefined || baseRevision === undefined) {
                        // Only their owner is told a revision.
                        if ((await seen(reader, name))?.revision !== undefined) {
                            return {
                                outcome: 'conflict' as const,
                                code: METRIC_ROUTE_CODES.conflict,
                                message: `The person already has “${name}”. To change it, send the version and the revision (as baseRevision) from read_metric.`,
                            };
                        }
                        saved = await service.create(writer, { definition });
                    } else {
                        saved = await service.save(writer, name, { version, baseRevision, definition });
                    }
                } catch (error) {
                    return refused(error, reader, definition);
                }
                const { metric } = saved;
                // It is saved whatever comes of its figure, or of putting it in words.
                const counted = await service
                    .try(reader, { definition })
                    .then((tried) => shown(tried, definition, false))
                    .catch((error: unknown) => ({
                        figure: `Not worked out: ${error instanceof MetricError ? error.message : 'the query failed.'} Try it with try_metric before you ask the person about it.`,
                    }));
                return {
                    metric: metric.metric,
                    version: metric.version,
                    revision: metric.revision,
                    status: metric.status,
                    label: cut(metric.label, LISTED_LABEL),
                    meaning: cut(metric.meaning, LISTED_TEXT),
                    ...basisOf(metric),
                    ...(metric.datedBy ? { datedBy: metric.datedBy } : {}),
                    ...leavesOut(metric),
                    ...counted,
                    note: DRAFT_NOTE,
                };
            }),
    };
}
export type MetricWrites = ReturnType<typeof metricWrites>;

/** The fields a definition names, wherever they stand. */
function fieldsOf(node: unknown): string[] {
    if (Array.isArray(node)) {
        return node.flatMap(fieldsOf);
    }
    return isJson(node)
        ? Object.entries(node).flatMap(([key, value]) =>
              key === 'field' && typeof value === 'string'
                  ? [value]
                  : (key === 'coalesce' || key === 'dimensions') && Array.isArray(value)
                    ? value.map(String)
                    : fieldsOf(value),
          )
        : [];
}

/** Some rows, by the columns the definition reads: cells as a person sees them, long text cut. */
function rowsOf({ columns, items }: NonNullable<MetricTry['rows']>, definition: Json, timeZone: string) {
    const used = new Set(fieldsOf(definition));
    const kept = columns.filter(({ name }) => used.has(name)).slice(0, COLUMNS);
    const cell = (value: MetricTry['parts'][number]['value'] | string | boolean, column: SpecColumn) =>
        column.kind === 'currency' && typeof value === 'number'
            ? formatCell(
                  value,
                  {
                      kind: 'currency',
                      fallback: 'number',
                      settings: { currency: column.currency, minorUnits: column.minorUnits },
                  },
                  { timeZone },
              )
            : typeof value === 'string'
              ? cut(value, CELL)
              : value;
    return items
        .slice(0, ROWS)
        .map((row) => Object.fromEntries(kept.map((column) => [column.name, cell(row[column.name] ?? null, column)])));
}
