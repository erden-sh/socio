/**
 * What a refresh keeps (analytics-3): a block that couldn't be read just
 * now, because much is being asked for or this person asked too often, keeps
 * the figures it showed, with their time. Any other answer replaces them, so
 * figures never outlive the person's access. The same on the web and Socio
 * Mobile.
 */
import { dateTimeFormat } from '../locale.js';

import { DASHBOARD_RUN_CODES, type DashboardRunResponse } from './api.js';
import { figure, tileFigure } from './blocks.js';
import {
    bindingRefs,
    parseBinding,
    type DashboardBlock,
    type ReadDefinition,
    type UnsupportedBlock,
} from './definition.js';
import { blockShown, type DashboardCheckResult } from './evaluate.js';

/** A run as it is shown. */
export interface ShownRun extends DashboardRunResponse {
    /** The blocks and the checks that show an earlier run's figures, and when those were read. */
    kept?: { readonly blocks: Readonly<Record<string, number>>; readonly checks: Readonly<Record<string, number>> };
    /** The blocks read again on their own since the run, and when (`keepOthers`): what they show is newer than `at`. */
    again?: Readonly<Record<string, number>>;
}

/** When the figures a block shows were read: what a question about one of them names (`drawnAt`). */
export const readAt = (run: ShownRun, name: string) => run.kept?.blocks[name] ?? run.again?.[name] ?? run.at;

/** Whether a failure says only "not now": asked again in a while, it may answer. */
export const isNotNow = (code: string | undefined) =>
    code === DASHBOARD_RUN_CODES.analyticsBusy || code === DASHBOARD_RUN_CODES.rateLimited;

/** Whether a check says only "not now", as `isNotNow` of a block. Any other reason it has no result is its result. */
export const isCheckNotNow = ({ status, reasonCode }: Pick<DashboardCheckResult, 'status' | 'reasonCode'>) =>
    status === 'unknown' && ['busy', 'rate_limited'].includes(reasonCode ?? '');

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
            kept.blocks[name] = readAt(last, name);
            return [name, before];
        }),
    );
    const checks = next.checks.map((check) => {
        const before = last.checks.find((one) => one.name === check.name && one.status !== 'unknown');
        if (!before || !isCheckNotNow(check)) {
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
export function keepOthers(last: ShownRun, read: Pick<DashboardRunResponse, 'blocks' | 'checks' | 'at'>): ShownRun {
    const next = keepFigures(last, { ...last, ...read, kept: undefined } as DashboardRunResponse);
    const checks = new Map(next.checks.map((check) => [check.name, check]));
    const without = (times: Readonly<Record<string, number>> | undefined, names: readonly string[]) =>
        Object.fromEntries(Object.entries(times ?? {}).filter(([name]) => !names.includes(name)));
    const kept = {
        blocks: { ...without(last.kept?.blocks, Object.keys(read.blocks)), ...next.kept?.blocks },
        checks: { ...without(last.kept?.checks, [...checks.keys()]), ...next.kept?.checks },
    };
    const again = {
        ...last.again,
        ...Object.fromEntries(
            Object.keys(read.blocks).flatMap((name) =>
                next.kept && Object.hasOwn(next.kept.blocks, name) ? [] : [[name, read.at]],
            ),
        ),
    };
    const { kept: _, ...shown } = last;
    return {
        ...shown,
        blocks: { ...last.blocks, ...next.blocks },
        checks: last.checks.map((check) => checks.get(check.name) ?? check),
        ...(Object.keys(again).length ? { again } : {}),
        ...(Object.keys({ ...kept.blocks, ...kept.checks }).length ? { kept } : {}),
    };
}

/** The same run after a refresh that was refused whole, for now: every figure is kept. */
export const keepAll = (last: ShownRun): ShownRun => ({
    ...last,
    kept: {
        blocks: Object.fromEntries(
            Object.entries(last.blocks).flatMap(([name, { status }]) =>
                status === 'ok' ? [[name, readAt(last, name)]] : [],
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

/**
 * The other blocks and the checks whose figures a block shows as its own
 * words. Not the block a tile's small line is drawn from: the tile's figure
 * is its own (`keptNote` says how old the line is).
 */
function quoted(block: DashboardBlock | UnsupportedBlock): { blocks: string[]; checks: string[] } {
    switch (block.type) {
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
 * quotes (a text's figures, a list of checks); undefined
 * when all it shows is from the run.
 */
export function keptSince(
    name: string,
    block: DashboardBlock | UnsupportedBlock,
    run: Pick<ShownRun, 'kept'> | null | undefined,
): number | undefined {
    const times = keptTimes(name, block, run?.kept);
    return times.length ? Math.min(...times) : undefined;
}

/** What the note under a block says: since when its figures are, or only the small lines its tiles draw. */
export interface KeptNote {
    at: number;
    of: 'figures' | 'line';
}

/** The note under a block, if it shows anything from before a refresh. */
export function keptNote(
    name: string,
    block: DashboardBlock | UnsupportedBlock,
    run: Pick<ShownRun, 'blocks' | 'kept'> | null | undefined,
): KeptNote | undefined {
    const at = keptSince(name, block, run);
    if (at !== undefined) {
        return { at, of: 'figures' };
    }
    if (!run?.kept || block.type !== 'tiles') {
        return undefined;
    }
    const { blocks, kept } = run;
    const answerOf = (one: string) => {
        const answer = Object.hasOwn(blocks, one) ? blocks[one] : undefined;
        return answer?.status === 'ok' ? answer.result : undefined;
    };
    const own = answerOf(name);
    const lines = block.tiles.flatMap(({ measure, spark }) => {
        const from = spark && Object.hasOwn(kept.blocks, spark.block) ? answerOf(spark.block) : undefined;
        // Drawn only under a figure, and through two points or more.
        const drawn =
            own &&
            from &&
            tileFigure(own, measure) !== null &&
            from.rows.filter((row) => figure(row.values[spark!.measure]) !== null).length > 1;
        return drawn ? [kept.blocks[spark!.block]!] : [];
    });
    return lines.length ? { at: Math.min(...lines), of: 'line' } : undefined;
}

/** When each older figure a block shows was read. */
function keptTimes(name: string, block: DashboardBlock | UnsupportedBlock, kept: ShownRun['kept']): number[] {
    if (!kept) {
        return [];
    }
    const { blocks, checks } = quoted(block);
    const of = (times: Readonly<Record<string, number>>, names: string[]) =>
        names.flatMap((one) => (Object.hasOwn(times, one) ? [times[one]!] : []));
    return [...of(kept.blocks, [name, ...blocks]), ...of(kept.checks, checks)];
}

/** What a dashboard shows from before a refresh, for the line over it. */
export interface KeptFigures {
    /** The blocks people see with an older figure, those that only quote one included. */
    count: number;
    /** When the oldest was read. */
    since: number;
    /** Others on the page were read later, by the minutes people see, or may have been. */
    later: boolean;
    /**
     * Something on the page is from the run itself, at a later minute: only then is it "updated".
     * Not after a refresh that read nothing, nor one in the same minute as the figures before it.
     */
    updated: boolean;
}

/** What `run` shows from before a refresh; undefined when every figure on the page is its own. */
export function keptFigures(
    def: Pick<ReadDefinition, 'blocks' | 'layout'>,
    run: Pick<ShownRun, 'at' | 'blocks' | 'checks' | 'kept'> | null | undefined,
): KeptFigures | undefined {
    if (!run?.kept) {
        return undefined;
    }
    const { kept } = run;
    const results = Object.fromEntries(
        Object.entries(run.blocks).flatMap(([name, answer]) => (answer.status === 'ok' ? [[name, answer.result]] : [])),
    );
    const known = new Set(run.checks.flatMap(({ name, status }) => (status === 'unknown' ? [] : [name])));
    const places = new Set(def.layout.rows.flatMap(({ blocks }) => blocks));
    const times: number[] = [];
    let count = 0;
    let all = true;
    for (const name of places) {
        const block = Object.hasOwn(def.blocks, name) ? def.blocks[name]! : undefined;
        if (!block || block.type === 'unsupported' || !blockShown(block, { results, checks: run.checks })) {
            continue;
        }
        const own = keptTimes(name, block, kept);
        count += own.length ? 1 : 0;
        times.push(...own);
        const shows = quoted(block);
        all &&=
            [name, ...shows.blocks].every((one) => !Object.hasOwn(results, one) || Object.hasOwn(kept.blocks, one)) &&
            shows.checks.every((one) => !known.has(one) || Object.hasOwn(kept.checks, one));
    }
    if (!count) {
        return undefined;
    }
    const minute = (at: number) => Math.floor(at / 60_000);
    // One read again on its own may be newer than the rest of the page.
    const since = Math.min(...times, ...(all ? [] : [run.at]));
    const updated = !all && minute(run.at) > minute(since);
    return { count, since, later: minute(Math.max(...times)) > minute(since) || (!all && !updated), updated };
}

const clock = { hour: 'numeric', minute: '2-digit' } as const;
const clockTime = dateTimeFormat(clock);
const dayTime = dateTimeFormat({ month: 'short', day: 'numeric', ...clock });

/** A time as the lines about older figures say it: the clock's, with the date when it isn't today. */
export function keptTime(at: number, now = Date.now()): string {
    const today = new Date(at).toDateString() === new Date(now).toDateString();
    return (today ? clockTime : dayTime).format(at);
}
