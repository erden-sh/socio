/**
 * What someone looks at before they publish a dashboard, and what says that
 * it is still what they looked at (`DashboardReview.review`).
 */
import { createHash } from 'node:crypto';

import type { ReviewedFigure, ReviewedMetric, ReviewedPart } from '@socio/shared/dashboards/api';
import { metricQueries, queryMetrics } from '@socio/shared/dashboards/metric-refs';
import { uniqueProblems } from '@socio/shared/dashboards/resolve';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricProblem } from '@socio/shared/metrics/api';
import { canonicalJson } from '@socio/shared/metrics/definition';

import type { MetricStanding, UsedMetric } from '../metrics/contract.js';

import type { StoredDashboard } from './domain/repositories.js';
import { DRAFT_UNIT_CHANGED } from './metric-saves.js';

const isDraft = ({ published }: MetricStanding) => !published;

/** The drafts that go live with a dashboard over `used`: its own, and those its ratios divide. */
export const goingLive = (used: readonly UsedMetric[]): MetricStanding[] => [
    ...new Map(
        used
            .flatMap(({ standing, parts }) => [standing, ...parts])
            .filter(isDraft)
            .map((standing) => [standing.versionId, standing]),
    ).values(),
];

const hashed = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('base64url');

/** The metrics in the order the dashboard names them, for who may change it. */
export function reviewed(
    used: readonly UsedMetric[],
    figures: ReadonlyArray<ReviewedFigure | 'moved' | undefined>,
): ReviewedMetric[] {
    return used.map(({ standing, metric, parts, reads, readsParts, newer, revision }, i) => {
        const figure = figures[i] === 'moved' ? { failed: true as const } : figures[i];
        const said = (
            { definition, unit }: Pick<UsedMetric['metric'], 'definition' | 'unit'>,
            of: MetricStanding,
            read: boolean,
        ): ReviewedPart => {
            const { label, meaning } = definition;
            return {
                ...{ metric: of.metric, version: of.version, label, meaning, ownerUserId: of.ownerUserId },
                revision: hashed([of.versionId, definition, unit]).slice(0, 16),
                ...(read ? { unit, ...(definition.kind === 'balance' ? { level: true as const } : {}) } : {}),
                ...(isDraft(of) ? { draft: true as const } : {}),
            };
        };
        // One whose data they can't read isn't named: they may never see that metric otherwise.
        const divided = (metric.parts ? [metric.parts.numerator, metric.parts.denominator] : []).flatMap((part, i) =>
            readsParts[i] ? [{ ...said(part, parts[i]!, true), ...(i ? { divides: true as const } : {}) }] : [],
        );
        return {
            ...said(metric, standing, reads),
            ...(divided.length ? { parts: divided } : {}),
            ...(newer ? { newer } : {}),
            ...(revision === undefined ? {} : { saved: revision }),
            ...(figure ? { figure } : {}),
        };
    });
}

/**
 * The dashboard's version and Space, and each metric as it would go live: which
 * version it is, what it says, its unit, whose it is and whether there is a newer
 * one, a ratio's parts too: everything the person was shown of them.
 * Not whether it is a draft: one published meanwhile as it was is the same. Nor
 * who will see it or what the checks found, which change by themselves.
 */
export function fingerprint(
    { id, version, spaceId }: Pick<StoredDashboard, 'id' | 'version' | 'spaceId'>,
    used: readonly UsedMetric[],
): string {
    const metrics = used
        .map(({ standing, metric, parts, newer }) => ({
            metric,
            newer: newer ?? null,
            of: [standing, ...parts].map(({ versionId, ownerUserId }) => [versionId, ownerUserId]),
        }))
        .sort((a, b) => (a.of[0]![0]! < b.of[0]![0]! ? -1 : 1));
    return hashed({ id, version, spaceId, metrics });
}

/**
 * `refused` with the `exact` problems of its metrics in place of what a save says for want of them: that a draft's
 * unit changed, and what a block's query, worked out from the metric, has against the table. That one doesn't say
 * which of its query's metrics it is about: it stays unless each of them has its own, said twice rather than not.
 */
export function withExact(
    refused: readonly SpecProblem[],
    exact: readonly SpecProblem[],
    definition: unknown,
): SpecProblem[] {
    const known = new Set(exact.map(({ path }) => path));
    const queries = metricQueries((definition as { blocks?: unknown } | null)?.blocks);
    const isKnown = ({ code, path }: SpecProblem) => {
        if (code === DRAFT_UNIT_CHANGED) {
            return known.has(path);
        }
        const read = queries.find(({ path: at }) =>
            ['metric', 'metrics'].some((field) => path === `$.${at.join('.')}.${field}`),
        );
        return code === undefined && !!read && queryMetrics(read.query).every((one) => known.has(`$.metrics.${one}`));
    };
    return uniqueProblems([...refused.filter((problem) => !isKnown(problem)), ...exact]);
}

/** What is wrong with a dashboard's metrics, where the dashboard names them, each with its metric's `label`. */
export function onDashboard(problems: readonly MetricProblem[], used: readonly UsedMetric[]): SpecProblem[] {
    // A part's whose data they can't read stays the name in code that they know it by.
    const labels = new Map(
        used.flatMap(({ metric: { definition, parts }, readsParts }) => [
            ...(parts ? [parts.numerator, parts.denominator] : []).flatMap((part, i) =>
                readsParts[i] ? [[part.definition.metric, part.definition.label] as const] : [],
            ),
            [definition.metric, definition.label] as const,
        ]),
    );
    return problems.map(({ metric, ...problem }) => ({
        ...problem,
        path: metric === undefined ? '$.metrics' : `$.metrics.${metric}`,
        ...(metric === undefined ? {} : { params: { ...problem.params, label: labels.get(metric) ?? metric } }),
    }));
}
