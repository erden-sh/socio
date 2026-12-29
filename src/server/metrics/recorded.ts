/** Which versions are recorded each night: what the sampler samples, and what a dashboard says has stopped. */
import type { StoredMetric, StoredMetricVersion } from './domain/repositories.js';

export const isPublished = ({ publishedAt }: Pick<StoredMetricVersion, 'publishedAt'>) => publishedAt !== null;

/**
 * The published levels among `all`, by version id: a metric's newest version unless
 * it is archived, those published dashboards use (`pinned`), and the parts of both.
 */
export function recordedLevels<M extends StoredMetric & { versions: StoredMetricVersion[] }>(
    all: readonly M[],
    pinned: ReadonlySet<string>,
) {
    const published = new Map(
        all.flatMap((metric) =>
            metric.versions.flatMap((version) =>
                version.id !== null && isPublished(version) ? [[version.id, { metric, version }] as const] : [],
            ),
        ),
    );
    const wanted = new Map<string, { metric: M; version: StoredMetricVersion }>();
    for (const [id, { metric, version }] of published) {
        const newest = metric.archivedAt === null && metric.versions.find(isPublished) === version;
        for (const one of newest || pinned.has(id) ? [id, version.parts?.numerator, version.parts?.denominator] : []) {
            const found = one ? published.get(one) : undefined;
            if (found && (found.version.definition as { kind?: unknown } | undefined)?.kind === 'balance') {
                wanted.set(one!, found);
            }
        }
    }
    return wanted;
}
