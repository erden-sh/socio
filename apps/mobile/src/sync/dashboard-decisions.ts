import type { DashboardListItem } from '@socio/shared/dashboards/api';

// Which answer about the dashboards may replace or remove what, decided in one
// place (CB-452). Requests cross, so nothing goes by the order their answers
// arrive in:
// 1. Of two lists, the one asked for last stands. Of two answers about one
//    dashboard, the higher version does.
// 2. Two requests that overlapped and disagree on whether a dashboard is the
//    person's settle nothing: what shows stays, and the list or the dashboard
//    is read again.
// 3. What the shell says is lost (a Space) is lost for everything asked before.
// 4. Each answer is judged once, as it is heard: what shows and what memory
//    holds change in that same step. The disk follows in the same order, and a
//    finished write changes nothing.
// `decide` is pure: what is known, the answer and when it was asked, to what is
// known then and what follows. Times are ticks of `known.now`, no clock's.
// tests/sync/dashboard-decisions.test.ts holds it to a model without any rule.

/** What the server last said of one dashboard that is the person's. */
export interface KnownDashboard {
    readonly row: DashboardListItem;
    /** The tick the server last answered for it; 0 for a copy read from disk. */
    readonly heard: number;
}

export type KnownList =
    | {
          readonly asked: number;
          readonly heard: number;
          readonly rows: readonly DashboardListItem[];
          readonly readAt: number;
      }
    /** Refused: there is no list for the person now. */
    | { readonly asked: number; readonly rows: null };

export interface Known {
    /** Moves as something is asked and as an answer is heard. */
    readonly now: number;
    readonly dashboards: ReadonlyMap<string, KnownDashboard>;
    /** The tick each dashboard, each Space and all of them were last lost at. */
    readonly lostDashboards: ReadonlyMap<string, number>;
    readonly lostSpaces: ReadonlyMap<string, number>;
    readonly lostAll: number;
    /** The list asked for last of those answered, as answers since have changed it; null before any. */
    readonly list: KnownList | null;
}

export const NOTHING_KNOWN: Known = {
    now: 0,
    dashboards: new Map(),
    lostDashboards: new Map(),
    lostSpaces: new Map(),
    lostAll: 0,
    list: null,
};

export type DashboardAnswer =
    /**
     * A dashboard, whole: a read's or an action's. One read that is unchanged is the row the phone sent the
     * tag of: the server says it holds, so it counts as whole even if it was lost here meanwhile.
     */
    | { readonly kind: 'dashboard'; readonly row: DashboardListItem }
    /** Anything else the server answered for one: a run, a detail, a count, a save. */
    | { readonly kind: 'answered'; readonly id: string }
    /** A copy of one read from the phone's own disk: it may show, and says nothing about what is known already. */
    | { readonly kind: 'stored'; readonly row: DashboardListItem }
    /** The list as the phone last kept it: it stands only while no list is known. */
    | { readonly kind: 'stored-list'; readonly rows: readonly DashboardListItem[]; readonly readAt: number }
    /** The dashboard isn't the person's to read. */
    | { readonly kind: 'refused'; readonly id: string }
    /** The list; `readAt` is the phone's clock, for the offline note. */
    | { readonly kind: 'list'; readonly rows: readonly DashboardListItem[]; readonly readAt: number }
    /** No list for the person; `all` when dashboards are off, so none is theirs. */
    | { readonly kind: 'list-refused'; readonly all: boolean }
    /** The shell says the person is no longer in a Space: as new as it is heard. */
    | { readonly kind: 'space-lost'; readonly spaceId: string };

/** What goes from the disk, in the order decided. */
export type DashboardRemoval =
    | { readonly kind: 'dashboard'; readonly id: string }
    /** Its copies anywhere but in `spaceId`: it moved. */
    | { readonly kind: 'elsewhere'; readonly id: string; readonly spaceId: string | null }
    | { readonly kind: 'space'; readonly spaceId: string }
    /** Every dashboard but these: the server's list doesn't name the others. */
    | { readonly kind: 'unlisted'; readonly keep: ReadonlySet<string> }
    | { readonly kind: 'all' };

export interface Decision {
    readonly known: Known;
    /** Whether the answer stands, so it shows and is kept. */
    readonly stands: boolean;
    /**
     * Whether it disagrees with one it overlapped, so it is asked for again: the list, or the dashboard
     * itself, whole, whatever this answered. A run says the dashboard is the person's, not what it is.
     */
    readonly again: boolean;
    /** The dashboards lost by it: their screens clear. */
    readonly lost: readonly string[];
    readonly remove: readonly DashboardRemoval[];
    /** Whether the known list changed: it shows and is kept, or goes when refused. */
    readonly listChanged: boolean;
}

/** One tick on, as something is asked: `known.now` is then when it was. */
export const asking = (known: Known): Known => ({ ...known, now: known.now + 1 });

const without = <V>(map: ReadonlyMap<string, V>, ids: Iterable<string>) => {
    const next = new Map(map);
    for (const id of ids) {
        next.delete(id);
    }
    return next;
};

/** The list with one row changed, or gone; the same list when nothing in it did. */
function relist(list: KnownList | null, change: (row: DashboardListItem) => DashboardListItem | null) {
    const rows = list?.rows?.map(change);
    if (list === null || list.rows === null || rows?.every((row, index) => row === list.rows[index]) !== false) {
        return list;
    }
    return { ...list, rows: rows.filter((row) => row !== null) };
}

/** The list with a dashboard's row as an answer about it says, added when it has none: it is the person's. */
function withRow(list: KnownList | null, row: DashboardListItem) {
    return list === null || list.rows === null || list.rows.some((item) => item.id === row.id)
        ? relist(list, (item) => (item.id === row.id ? row : item))
        : { ...list, rows: [...list.rows, row] };
}

export function decide(before: Known, answer: DashboardAnswer, asked: number): Decision {
    const known: Known = { ...before, now: before.now + 1 };
    const { now } = known;
    const nothing: Decision = { known, stands: false, again: false, lost: [], remove: [], listChanged: false };
    const spaceLost = (row: DashboardListItem) =>
        row.spaceId !== null && (known.lostSpaces.get(row.spaceId) ?? 0) > asked;
    /** Whether the dashboard was refused, or left out of a list, while this was out. */
    const crossedLoss = (id: string) => known.lostAll > asked || (known.lostDashboards.get(id) ?? 0) > asked;
    /** Whether a list heard while this was out doesn't name the dashboard, known here before or not. */
    const leftOut = (id: string) =>
        known.list !== null &&
        known.list.rows !== null &&
        known.list.heard > asked &&
        !known.list.rows.some((row) => row.id === id);
    /** Whether the server answered for the dashboard while this was out. */
    const crossedAnswer = (id: string) => (known.dashboards.get(id)?.heard ?? 0) > asked;
    /** The row to go by: a newer version heard while this was out, else this one's. */
    const newest = (row: DashboardListItem) => {
        const other = known.dashboards.get(row.id)?.row;
        return other !== undefined && crossedAnswer(row.id) && other.version > row.version ? other : row;
    };
    const lose = (ids: readonly string[], from: Known): Known => {
        const lostDashboards = new Map(from.lostDashboards);
        for (const id of ids) {
            lostDashboards.set(id, now);
        }
        return {
            ...from,
            dashboards: without(from.dashboards, ids),
            lostDashboards,
            list: relist(from.list, (row) => (ids.includes(row.id) ? null : row)),
        };
    };

    const losing = (id: string): Decision => {
        const next = lose([id], known);
        return {
            ...nothing,
            known: next,
            lost: [id],
            remove: [{ kind: 'dashboard', id }],
            listChanged: next.list !== known.list,
        };
    };

    switch (answer.kind) {
        case 'dashboard': {
            const { row } = answer;
            if (spaceLost(row)) {
                // It is in a Space lost since, wherever an older answer, here or still out, says it is; unless
                // one heard meanwhile is as new, and the Space is the person's again.
                const other = known.dashboards.get(row.id)?.row;
                return crossedAnswer(row.id) && other!.version >= row.version ? nothing : losing(row.id);
            }
            if (crossedLoss(row.id) || leftOut(row.id)) {
                return { ...nothing, again: true };
            }
            const stands = newest(row) === row;
            const heard = { row: newest(row), heard: now };
            const list = withRow(known.list, heard.row);
            return {
                ...nothing,
                known: { ...known, dashboards: new Map(known.dashboards).set(row.id, heard), list },
                stands,
                remove: stands ? [{ kind: 'elsewhere', id: row.id, spaceId: row.spaceId }] : [],
                listChanged: list !== known.list,
            };
        }
        case 'stored': {
            const { row } = answer;
            if (spaceLost(row) || crossedLoss(row.id) || leftOut(row.id)) {
                return nothing;
            }
            if (known.dashboards.has(row.id)) {
                return { ...nothing, stands: true };
            }
            const dashboards = new Map(known.dashboards).set(row.id, { row, heard: 0 });
            return { ...nothing, known: { ...known, dashboards }, stands: true };
        }
        case 'stored-list': {
            if (known.list !== null) {
                return nothing;
            }
            const rows = answer.rows
                .filter((row) => !spaceLost(row) && !crossedLoss(row.id))
                .map((row) => (crossedAnswer(row.id) ? known.dashboards.get(row.id)!.row : row));
            // Heard at 0: it says what was the person's, never what isn't now (`leftOut`).
            const list = { asked: 0, heard: 0, rows, readAt: answer.readAt };
            return { ...nothing, known: { ...known, list }, stands: true, listChanged: true };
        }
        case 'answered': {
            const was = known.dashboards.get(answer.id);
            if (was === undefined || spaceLost(was.row) || crossedLoss(answer.id)) {
                return nothing;
            }
            const dashboards = new Map(known.dashboards).set(answer.id, { ...was, heard: now });
            return { ...nothing, known: { ...known, dashboards }, stands: true };
        }
        case 'refused': {
            const { id } = answer;
            if (crossedAnswer(id)) {
                return { ...nothing, again: true };
            }
            return { ...losing(id), stands: true };
        }
        case 'list': {
            if (known.list !== null && known.list.asked > asked) {
                return nothing;
            }
            const theirs = answer.rows.filter((row) => !spaceLost(row));
            const rows = theirs.filter((row) => !crossedLoss(row.id)).map(newest);
            const named = new Set(rows.map((row) => row.id));
            const others = [...known.dashboards.keys()].filter((id) => !named.has(id));
            const lost = others.filter((id) => !crossedAnswer(id));
            const next = lose(lost, known);
            const dashboards = new Map(next.dashboards);
            for (const row of rows) {
                dashboards.set(row.id, { row, heard: now });
            }
            return {
                known: { ...next, dashboards, list: { asked, heard: now, rows, readAt: answer.readAt } },
                stands: true,
                again: rows.length < theirs.length || lost.length < others.length,
                lost,
                remove: [
                    { kind: 'unlisted', keep: new Set(dashboards.keys()) },
                    ...rows.map(({ id, spaceId }) => ({ kind: 'elsewhere' as const, id, spaceId })),
                ],
                listChanged: true,
            };
        }
        case 'list-refused': {
            if (known.list !== null && known.list.asked > asked) {
                return nothing;
            }
            if (answer.all && [...known.dashboards.keys()].some(crossedAnswer)) {
                return { ...nothing, again: true };
            }
            const list = { asked, rows: null };
            const lost = answer.all ? [...known.dashboards.keys()] : [];
            return {
                known: { ...lose(lost, known), list, ...(answer.all ? { lostAll: now } : {}) },
                stands: true,
                again: false,
                lost,
                remove: answer.all ? [{ kind: 'all' }] : [],
                listChanged: true,
            };
        }
        case 'space-lost': {
            const { spaceId } = answer;
            const lost = [...known.dashboards].filter(([, { row }]) => row.spaceId === spaceId).map(([id]) => id);
            // Each is lost too: an older answer may place one elsewhere.
            const next = lose(lost, known);
            const list = relist(next.list, (row) => (row.spaceId === spaceId ? null : row));
            return {
                ...nothing,
                known: { ...next, lostSpaces: new Map(known.lostSpaces).set(spaceId, now), list },
                stands: true,
                lost,
                remove: [{ kind: 'space', spaceId }],
                listChanged: list !== known.list,
            };
        }
    }
}
