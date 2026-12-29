/**
 * What a refresh keeps (analytics-3): a block that couldn't be read just
 * now, because much is being asked for or this person asked too often, keeps
 * the figures it showed, with their time. Any other answer replaces them, so
 * figures never outlive the person's access. The same on the web and Socio
 * Mobile.
 */
import { DASHBOARD_RUN_CODES, type DashboardRunResponse } from './api.js';
import { bindingRefs, parseBinding, type DashboardBlock, type UnsupportedBlock } from './definition.js';

/** A run as it is shown. */
export interface ShownRun extends DashboardRunResponse {
    /** The blocks and the checks that show an earlier run's figures, and when those were read. */
    kept?: { readonly blocks: Readonly<Record<string, number>>; readonly checks: Readonly<Record<string, number>> };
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
    const kept = { blocks: {} as Record<string, number>, checks: {} as Record<string, number> };
    const blocks = Object.fromEntries(
        Object.entries(next.blocks).map(([name, answer]) => {
            const before = Object.hasOwn(last.blocks, name) ? last.blocks[name] : undefined;
            if (answer.status !== 'error' || !isNotNow(answer.code) || before?.status !== 'ok') {
                return [name, answer];
            }
            kept.blocks[name] = last.kept?.blocks[name] ?? last.at;
            return [name, before];
        }),
    );
    const checks = next.checks.map((check) => {
        const before = last.checks.find((one) => one.name === check.name && one.status !== 'unknown');
        if (!before || check.status !== 'unknown' || !['busy', 'rate_limited'].includes(check.reasonCode ?? '')) {
            return check;
        }
        kept.checks[check.name] = before.at;
        return before;
    });
    const any = Object.keys({ ...kept.blocks, ...kept.checks }).length > 0;
    return { ...next, blocks, checks, ...(any ? { kept } : {}) };
}

/**
 * The same run after only some of its blocks, and the checks that ran with
 * them, were read again: each by `keepFigures`' rule, so one read now is no
 * longer from before, and one that couldn't be stays so. The others are as they were.
 */
export function keepOthers(last: ShownRun, read: Pick<DashboardRunResponse, 'blocks' | 'checks'>): ShownRun {
    const next = keepFigures(last, { ...last, ...read, kept: undefined } as DashboardRunResponse);
    const checks = new Map(next.checks.map((check) => [check.name, check]));
    const without = (times: Readonly<Record<string, number>> | undefined, names: readonly string[]) =>
        Object.fromEntries(Object.entries(times ?? {}).filter(([name]) => !names.includes(name)));
    const kept = {
        blocks: { ...without(last.kept?.blocks, Object.keys(read.blocks)), ...next.kept?.blocks },
        checks: { ...without(last.kept?.checks, [...checks.keys()]), ...next.kept?.checks },
    };
    const { kept: _, ...shown } = last;
    return {
        ...shown,
        blocks: { ...last.blocks, ...next.blocks },
        checks: last.checks.map((check) => checks.get(check.name) ?? check),
        ...(Object.keys({ ...kept.blocks, ...kept.checks }).length ? { kept } : {}),
    };
}

/** The same run after a refresh that was refused whole, for now: every figure is kept. */
export const keepAll = (last: ShownRun): ShownRun => ({
    ...last,
    kept: {
        blocks: Object.fromEntries(
            Object.entries(last.blocks).flatMap(([name, { status }]) =>
                status === 'ok' ? [[name, last.kept?.blocks[name] ?? last.at]] : [],
            ),
        ),
        checks: Object.fromEntries(
            last.checks.flatMap(({ name, status, at }) => (status === 'unknown' ? [] : [[name, at]])),
        ),
    },
});

const sameParams = (a: object, b: object) => {
    const text = (params: object) => JSON.stringify(Object.entries(params).sort(([x], [y]) => (x < y ? -1 : 1)));
    return text(a) === text(b);
};

/** The other blocks and the checks whose figures a block shows. */
function quoted(block: DashboardBlock | UnsupportedBlock): { blocks: string[]; checks: string[] } {
    switch (block.type) {
        case 'tiles':
            return { blocks: block.tiles.flatMap(({ spark }) => (spark ? [spark.block] : [])), checks: [] };
        case 'checks':
            return { blocks: [], checks: [...block.checks, ...(block.gaps ?? [])] };
        case 'status':
            return { blocks: [], checks: [...block.checks] };
        case 'text':
        case 'notes':
        case 'callout': {
            const refs = bindingRefs(block.markdown ?? '').map(parseBinding);
            // A callout that shows because of a figure says something about it.
            const when = block.type === 'callout' ? block.visibleWhen : undefined;
            const conditions = !when ? [] : 'all' in when ? when.all : 'any' in when ? when.any : [when];
            return {
                blocks: [
                    ...refs.flatMap((ref) => (ref?.kind === 'tile' ? [ref.block] : [])),
                    ...conditions.flatMap((one) => ('measure' in one ? [one.measure.split('.')[0]!] : [])),
                ],
                checks: [
                    ...refs.flatMap((ref) => (ref?.kind === 'check' ? [ref.check] : [])),
                    ...conditions.flatMap((one) => ('check' in one ? [one.check] : [])),
                ],
            };
        }
        default:
            return { blocks: [], checks: [] };
    }
}

/**
 * Since when a block shows figures from before a refresh, its own or those it
 * quotes (a tile's small line, a text's figures, a list of checks); undefined
 * when all it shows is from the run.
 */
export function keptSince(
    name: string,
    block: DashboardBlock | UnsupportedBlock,
    run: Pick<ShownRun, 'kept'> | null | undefined,
): number | undefined {
    if (!run?.kept) {
        return undefined;
    }
    const { blocks, checks } = quoted(block);
    const of = (times: Readonly<Record<string, number>>, names: string[]) =>
        names.flatMap((one) => (Object.hasOwn(times, one) ? [times[one]!] : []));
    const times = [...of(run.kept.blocks, [name, ...blocks]), ...of(run.kept.checks, checks)];
    return times.length ? Math.min(...times) : undefined;
}
