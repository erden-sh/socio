/**
 * What a refresh keeps (analytics-3): a block that couldn't be read just
 * now, because much is being asked for or this person asked too often, keeps
 * the figures it showed, with their time. Any other answer replaces them, so
 * figures never outlive the person's access. The same on the web and Socio
 * Mobile.
 */
import { DASHBOARD_RUN_CODES, type DashboardRunResponse } from './api.js';
import { bindingRefs, type DashboardBlock, type UnsupportedBlock } from './definition.js';

/** A run as it is shown. */
export interface ShownRun extends DashboardRunResponse {
    /** The blocks that show an earlier run's figures, and when those were read. */
    kept?: Readonly<Record<string, number>>;
}

/** Whether a failure says only "not now": asked again in a while, it may answer. */
export const isNotNow = (code: string | undefined) =>
    code === DASHBOARD_RUN_CODES.analyticsBusy || code === DASHBOARD_RUN_CODES.rateLimited;

/** The next run as it shows after `last`; nothing is kept of a run of another definition, settings or time zone. */
export function keepFigures(last: ShownRun | null | undefined, next: DashboardRunResponse): ShownRun {
    if (
        !last ||
        last.version !== next.version ||
        last.timeZone !== next.timeZone ||
        !sameParams(last.params, next.params)
    ) {
        return next;
    }
    const kept: Record<string, number> = {};
    const blocks = Object.fromEntries(
        Object.entries(next.blocks).map(([name, answer]) => {
            const before = Object.hasOwn(last.blocks, name) ? last.blocks[name] : undefined;
            if (answer.status !== 'error' || !isNotNow(answer.code) || before?.status !== 'ok') {
                return [name, answer];
            }
            kept[name] = last.kept?.[name] ?? last.at;
            return [name, before];
        }),
    );
    // A check says itself when it ran (`at`).
    const checks = next.checks.map((check) =>
        check.status === 'unknown' && (check.reasonCode === 'busy' || check.reasonCode === 'rate_limited')
            ? (last.checks.find((one) => one.name === check.name && one.status !== 'unknown') ?? check)
            : check,
    );
    return { ...next, blocks, checks, ...(Object.keys(kept).length ? { kept } : {}) };
}

/** The same run after a refresh that was refused whole, for now: every figure is kept. */
export const keepAll = (last: ShownRun): ShownRun => ({
    ...last,
    kept: Object.fromEntries(
        Object.entries(last.blocks).flatMap(([name, { status }]) =>
            status === 'ok' ? [[name, last.kept?.[name] ?? last.at]] : [],
        ),
    ),
});

const sameParams = (a: object, b: object) => {
    const text = (params: object) => JSON.stringify(Object.entries(params).sort(([x], [y]) => (x < y ? -1 : 1)));
    return text(a) === text(b);
};

/**
 * Since when a block shows figures from before a refresh, its own or those of
 * the blocks it quotes (a tile's small line, a text's figures); undefined when
 * all it shows is from the run.
 */
export function keptSince(
    name: string,
    block: DashboardBlock | UnsupportedBlock,
    run: Pick<ShownRun, 'kept'> | null | undefined,
): number | undefined {
    const kept = run?.kept;
    if (!kept) {
        return undefined;
    }
    const quoted =
        block.type === 'tiles'
            ? block.tiles.flatMap((tile) => (tile.spark ? [tile.spark.block] : []))
            : 'markdown' in block && typeof block.markdown === 'string'
              ? bindingRefs(block.markdown).map((ref) => ref.split('.')[0]!)
              : [];
    const times = [name, ...quoted].flatMap((one) => (Object.hasOwn(kept, one) ? [kept[one]!] : []));
    return times.length ? Math.min(...times) : undefined;
}
