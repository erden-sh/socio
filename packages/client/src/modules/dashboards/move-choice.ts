import { metricQueries, queryMetrics } from '@socio/shared/dashboards/metric-refs';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';

/** As it was written, with the versions its metrics are at. */
export type Written = {
    metrics: Record<string, { version: number }>;
    blocks: Record<string, { title?: string; query?: { block?: string } }>;
};

const idOf = ({ path, code }: SpecProblem) => `${path} ${code ?? ''}`;
/**
 * Whether a problem that is there with none of `movable` moved, and with all of them, is sure to be there whatever is
 * chosen: with one of them it is, and so where its place depends on one at most. With two, moving one alone may be
 * what mends it, and where that can't be told, the choice is theirs to try.
 */
function isAlways({ path }: SpecProblem, { blocks }: Written, movable: readonly string[]): boolean {
    const [, where, name = ''] = /^\$\.(blocks|metrics)\.(\w+)/.exec(path) ?? [];
    if (movable.length <= 1 || where === 'metrics') {
        return true;
    }
    if (where !== 'blocks') {
        return false;
    }
    // A block may show another one's query.
    const shared = blocks[name]?.query?.block;
    const read = { [name]: blocks[name], ...(shared === undefined ? {} : { [shared]: blocks[shared] }) };
    const named = metricQueries(read).flatMap(({ query }) => queryMetrics(query));
    return named.length > 0 && movable.filter((metric) => named.includes(metric)).length <= 1;
}

/** The definition with these metrics at those versions. */
export const movedTo = (definition: Written, versions: Record<string, number>): Written => ({
    ...definition,
    metrics: {
        ...definition.metrics,
        ...Object.fromEntries(
            Object.entries(versions).map(([name, version]) => [name, { ...definition.metrics[name], version }]),
        ),
    },
});

/**
 * The problems a dashboard has whichever of `movable` are moved: of those `asIs`, the ones that are still there with
 * all of them moved, where that settles it for every choice between.
 */
export function certainOf(
    written: Written,
    asIs: readonly SpecProblem[],
    allMoved: readonly SpecProblem[],
    movable: readonly string[],
): SpecProblem[] {
    const moved = new Set(allMoved.map(idOf));
    return asIs.filter((problem) => moved.has(idOf(problem)) && isAlways(problem, written, movable));
}
