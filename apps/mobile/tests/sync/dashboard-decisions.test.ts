import { describe, expect, it } from 'vitest';

import type { DashboardListItem } from '@socio/shared/dashboards/api';

import {
    asking,
    type DashboardAnswer,
    type DashboardRemoval,
    decide,
    type Decision,
    type Known,
    NOTHING_KNOWN,
} from '../../src/sync/dashboard-decisions';

// `decide` against a model with no rule in it: the same answers one at a time,
// in the order they were asked for, each simply replacing or removing what it
// is about. `decide` hears them in any order, and must end where the model
// does. A failure shows the shortest story that still goes wrong.

const IDS = ['a', 'b', 'c'];
const SPACES = ['everyday', 'sales'];
const SEEDS = 50_000;
const STEPS = 60;

/** mulberry32: the same numbers for the same seed, everywhere. */
function numbers(seed: number) {
    let a = seed;
    const next = () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return {
        next,
        chance: (of: number) => next() < of,
        pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!,
    };
}

const row = (id: string, version: number, spaceId: string | null) =>
    ({ id, version, spaceId, title: `${id} ${version}` }) as DashboardListItem;

/** What a person has: each dashboard's row, and the list's rows (null before any, or refused). */
interface Held {
    readonly dashboards: Map<string, DashboardListItem>;
    /** Each as it was last held: a run of one that answers says it is still theirs. */
    readonly seen: Map<string, DashboardListItem>;
    list: DashboardListItem[] | null;
}

/** The model: an answer replaces or removes what it is about. */
function replay(held: Held, answer: DashboardAnswer) {
    const remove = (gone: (item: DashboardListItem) => boolean) => {
        for (const [id, item] of [...held.dashboards]) {
            if (gone(item)) {
                held.dashboards.delete(id);
            }
        }
        held.list = held.list?.filter((item) => !gone(item)) ?? null;
    };
    const put = (item: DashboardListItem) => {
        held.dashboards.set(item.id, item);
        held.list = held.list && [...held.list.filter((other) => other.id !== item.id), item];
    };
    switch (answer.kind) {
        case 'dashboard':
            put(answer.row);
            break;
        case 'answered':
            if (!held.dashboards.has(answer.id)) {
                put(held.seen.get(answer.id)!);
            }
            break;
        case 'stored':
        case 'stored-list':
            break;
        case 'refused':
            remove((item) => item.id === answer.id);
            break;
        case 'list':
            held.dashboards.clear();
            for (const item of answer.rows) {
                held.dashboards.set(item.id, item);
            }
            held.list = [...answer.rows];
            break;
        case 'list-refused':
            if (answer.all) {
                held.dashboards.clear();
            }
            held.list = null;
            break;
        case 'space-lost':
            remove((item) => item.spaceId === answer.spaceId);
            break;
    }
}

/** The rows an answer carries. */
const rowsIn = (answer: DashboardAnswer) =>
    answer.kind === 'dashboard' ? [answer.row] : answer.kind === 'list' ? answer.rows : [];

/** The disk: what `decide` says goes, then what stands is kept. */
function write(disk: Map<string, DashboardListItem>, { remove, stands }: Decision, answer: DashboardAnswer) {
    const goes = (removal: DashboardRemoval, item: DashboardListItem) => {
        switch (removal.kind) {
            case 'dashboard':
                return item.id === removal.id;
            case 'elsewhere':
                return item.id === removal.id && item.spaceId !== removal.spaceId;
            case 'space':
                return item.spaceId === removal.spaceId;
            case 'unlisted':
                return !removal.keep.has(item.id);
            case 'all':
                return true;
        }
    };
    for (const [key, item] of [...disk]) {
        if (remove.some((removal) => goes(removal, item))) {
            disk.delete(key);
        }
    }
    if (stands && answer.kind === 'dashboard') {
        disk.set(`${answer.row.spaceId}/${answer.row.id}`, answer.row);
    }
}

interface Request {
    readonly about: string;
    readonly asked: number;
    /** The server's, once it has answered. */
    answer: DashboardAnswer | null;
}

/** One thing that happens: something asked for or changed, or a waiting request served, then heard. */
type Step =
    | { readonly do: 'read' | 'run' | 'change' | 'delete'; readonly id: string }
    | { readonly do: 'move'; readonly id: string; readonly to: string | null }
    | { readonly do: 'space'; readonly spaceId: string }
    | { readonly do: 'list' | 'flag' | 'restart' | 'open-list' }
    /** Reads its copy, or the list's, from the disk. */
    | { readonly do: 'open'; readonly id: string }
    /** `at` of the waiting ones, 0 to 1. */
    | { readonly do: 'answer'; readonly at: number };

/** One seed's steps; `restarts` for those the model can't follow: the app started again, copies read from disk. */
function steps(seed: number, restarts: boolean): Step[] {
    const { chance, pick, next } = numbers(seed);
    return Array.from({ length: STEPS }, (): Step => {
        if (chance(0.5)) {
            return { do: 'answer', at: next() };
        }
        const id = pick(IDS);
        if (restarts && chance(0.15)) {
            return pick([{ do: 'restart' }, { do: 'open-list' }, { do: 'open', id }, { do: 'open', id }] as const);
        }
        const what = pick(['read', 'read', 'run', 'list', 'change', 'move', 'delete', 'space', 'flag'] as const);
        switch (what) {
            case 'move':
                return { do: what, id, to: pick([null, ...SPACES]) };
            case 'space':
                return { do: what, spaceId: pick(SPACES) };
            case 'list':
            case 'flag':
                return { do: what };
            default:
                return { do: what, id };
        }
    });
}

/**
 * Plays the steps, then lets everything out be answered. `prompt`: the server answers each request as it
 * is asked for, so the model holds.
 */
function play(story: readonly Step[], prompt: boolean) {
    const truth = new Map(IDS.map((id, index) => [id, row(id, 1, [null, ...SPACES][index]!)]));
    const deleted = new Set<string>();
    const member = new Set(SPACES);
    let on = true;
    let known: Known = NOTHING_KNOWN;
    const disk = new Map<string, DashboardListItem>();
    const waiting: Request[] = [];
    const history: { asked: number; answer: DashboardAnswer }[] = [];
    const trace: string[] = [];
    const wrong: string[] = [];

    const mine = (item: DashboardListItem) =>
        on && !deleted.has(item.id) && (item.spaceId === null || member.has(item.spaceId));
    /** The copies on disk from before the app last started: nothing is known of them yet. */
    let unseen = new Set<string>();
    let diskList: readonly DashboardListItem[] | null = null;
    const serve = (about: string): DashboardAnswer => {
        if (about === 'list') {
            return on
                ? { kind: 'list', rows: [...truth.values()].filter(mine), readAt: 1 }
                : { kind: 'list-refused', all: true };
        }
        const [what, id] = about.split(' ') as [string, string];
        const item = truth.get(id)!;
        return !mine(item)
            ? { kind: 'refused', id }
            : what === 'read'
              ? { kind: 'dashboard', row: item }
              : { kind: 'answered', id };
    };
    /** The newest version of each that an answer settled since the app started, whether that answer stood or not. */
    const newest = new Map<string, number>();
    const request = (about: string) => {
        // Only one that shows is run.
        if (about.startsWith('run') && !known.dashboards.has(about.slice(4))) {
            return;
        }
        known = asking(known);
        waiting.push({ about, asked: known.now, answer: prompt ? serve(about) : null });
        trace.push(`${known.now}: asked ${about}`);
    };
    const hear = (answer: DashboardAnswer, asked: number) => {
        const before = known;
        const decision = decide(known, answer, asked);
        known = decision.known;
        history.push({ asked, answer });
        write(disk, decision, answer);
        if (decision.listChanged) {
            diskList = known.list?.rows ?? null;
        }
        trace.push(
            `${known.now}: heard ${JSON.stringify(answer)} of ${asked}${decision.stands ? '' : ', not taken'}${decision.again ? ', again' : ''}`,
        );
        for (const { id, version, spaceId } of rowsIn(answer)) {
            // One that crossed a refusal settles nothing, so its version counts for nothing until it is read
            // again; but a Space lost since does settle it.
            const spaceLost = spaceId !== null && (known.lostSpaces.get(spaceId) ?? 0) > asked;
            if (known.dashboards.has(id) || spaceLost) {
                newest.set(id, Math.max(version, newest.get(id) ?? 0));
            }
        }
        for (const [id, { row: item, heard }] of known.dashboards) {
            if (heard > 0 && item.version < (newest.get(id) ?? 0)) {
                wrong.push(`${id} shows an older version than one heard, at ${known.now}`);
            }
            // A stored list may be ahead of a stored copy a run answered for: that says whose it is, not its version.
            const listed = known.list?.rows?.find((other) => other.id === id)?.version ?? 0;
            if (heard > 0 && known.list?.rows && listed < item.version) {
                wrong.push(`the list hasn't ${id} as it is known, at ${known.now}`);
            }
        }
        const { list } = known;
        if (list?.rows && list.heard > 0 && list.rows.some((item) => !known.dashboards.has(item.id))) {
            wrong.push(`the list has one that isn't theirs, at ${known.now}`);
        }
        if (decision.stands && answer.kind === 'dashboard') {
            unseen.delete(`${answer.row.spaceId}/${answer.row.id}`);
        }
        for (const [key, item] of disk) {
            const held = known.dashboards.get(item.id)?.row;
            const fits = held === undefined ? unseen.has(key) : `${held.spaceId}/${held.id}` === key;
            if (!fits || decision.lost.includes(item.id)) {
                wrong.push(`the disk keeps ${key}, which isn't the person's, at ${known.now}`);
            }
        }
        for (const id of before.dashboards.keys()) {
            if (known.dashboards.has(id) === decision.lost.includes(id)) {
                wrong.push(`${id} is lost without its screen hearing, at ${known.now}`);
            }
        }
        return decision;
    };
    const step = (at: number) => {
        const next = waiting[Math.floor(at * waiting.length)];
        if (next === undefined) {
            return;
        }
        if (next.answer === null && next.about.startsWith('open')) {
            const copy = [...disk.values()].find((item) => next.about.endsWith(` ${item.id}`));
            if (next.about === 'open-list' && diskList !== null) {
                next.answer = { kind: 'stored-list', rows: diskList, readAt: 1 };
            } else if (copy !== undefined) {
                next.answer = { kind: 'stored', row: copy };
            } else {
                waiting.splice(waiting.indexOf(next), 1);
            }
            return;
        }
        if (next.answer === null) {
            next.answer = serve(next.about);
            return;
        }
        waiting.splice(waiting.indexOf(next), 1);
        if (hear(next.answer, next.asked).again) {
            // Never the run again: its answer has no dashboard in it (`Decision.again`).
            request(next.about.replace('run', 'read'));
        }
    };
    const change = (id: string, spaceId: string | null) => {
        truth.set(id, row(id, truth.get(id)!.version + 1, spaceId));
    };
    for (const now of story) {
        switch (now.do) {
            case 'answer':
                step(now.at);
                break;
            case 'restart':
                known = NOTHING_KNOWN;
                newest.clear();
                unseen = new Set(disk.keys());
                waiting.length = 0;
                trace.push('restarted');
                break;
            case 'open-list':
                request('open-list');
                break;
            case 'open':
            case 'read':
            case 'run':
                request(`${now.do} ${now.id}`);
                break;
            case 'list':
                request('list');
                break;
            case 'change':
                change(now.id, truth.get(now.id)!.spaceId);
                break;
            case 'move':
                change(now.id, now.to);
                break;
            case 'delete':
                deleted[deleted.has(now.id) ? 'delete' : 'add'](now.id);
                break;
            case 'space':
                if (member.delete(now.spaceId)) {
                    known = asking(known);
                    hear({ kind: 'space-lost', spaceId: now.spaceId }, known.now);
                } else {
                    member.add(now.spaceId);
                }
                break;
            case 'flag':
                on = !on;
                break;
        }
    }
    const drain = () => {
        for (let i = 0; waiting.length > 0; i += 1) {
            if (i > 1_000) {
                throw new Error('It never settles.');
            }
            step(0);
        }
    };
    drain();
    if (!prompt) {
        request('list');
        drain();
        IDS.forEach((each) => request(`read ${each}`));
        drain();
    }
    const model: Held = { dashboards: new Map(), seen: new Map(), list: null };
    if (prompt) {
        for (const { answer } of history.sort((a, b) => a.asked - b.asked)) {
            replay(model, answer);
            for (const item of model.dashboards.values()) {
                model.seen.set(item.id, item);
            }
        }
    } else {
        replay(model, serve('list'));
    }
    const plain = (dashboards: Iterable<DashboardListItem>) =>
        [...dashboards].map(({ title, spaceId }) => `${title} in ${spaceId}`).sort();
    if (!prompt && [...disk.values()].some((item) => !known.dashboards.has(item.id))) {
        wrong.push('ends with a copy on disk of a dashboard that is not theirs');
    }
    const got = {
        dashboards: plain([...known.dashboards.values()].map((item) => item.row)),
        list: known.list?.rows ? plain(known.list.rows) : null,
    };
    const expected = { dashboards: plain(model.dashboards.values()), list: model.list && plain(model.list) };
    if (JSON.stringify(got) !== JSON.stringify(expected)) {
        wrong.push(`ends with ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
    }
    return { wrong, trace };
}

/** The shortest story that still goes wrong: steps left out one after another while it does. */
function shortest(story: readonly Step[], prompt: boolean): readonly Step[] {
    for (let size = story.length >> 1; size > 0; size = size > 1 ? size >> 1 : 0) {
        for (let at = 0; at < story.length;) {
            const from = at;
            const less = story.filter((_, index) => index < from || index >= from + size);
            if (play(less, prompt).wrong.length > 0) {
                story = less;
            } else {
                at += size;
            }
        }
    }
    return story;
}

describe('answers in any order', () => {
    it.each([
        ['end where the same answers do one at a time, in the order they were asked for', true],
        ['end where the server is, once asked again, however late it answered each', false],
    ])(
        '%s',
        (_name, prompt) => {
            const failures: Step[][] = [];
            for (let seed = 1; seed <= SEEDS; seed += 1) {
                const story = steps(seed, !prompt);
                if (play(story, prompt).wrong.length > 0) {
                    failures.push(story);
                }
            }
            const short = failures.slice(0, 20).map((story) => shortest(story, prompt));
            const simplest = short.sort((a, b) => a.length - b.length)[0];
            expect(simplest && play(simplest, prompt), `${failures.length} of ${SEEDS} orders`).toBeUndefined();
        },
        400_000,
    );
});

// What the orders above met only once in many thousands, or can't see at the end.
describe('answers that cross a loss', () => {
    /** Hears each in turn; the asked ones by the tick given, the rest as asked just then. */
    const after = (...heard: readonly (readonly [DashboardAnswer, asked?: number])[]) =>
        heard.reduce(
            ({ known }, [answer, asked]) => {
                const next = asking(known);
                return decide(next, answer, asked ?? next.now);
            },
            { known: NOTHING_KNOWN } as Decision,
        );
    const read = (version: number, spaceId: string | null) =>
        ({ kind: 'dashboard', row: row('a', version, spaceId) }) as const;
    const stored = (spaceId: string | null) => ({ kind: 'stored', row: row('a', 1, spaceId) }) as const;
    const lostSpace = { kind: 'space-lost', spaceId: 'sales' } as const;
    const list = (...rows: DashboardListItem[]) => ({ kind: 'list', rows, readAt: 1 }) as const;
    const refused = { kind: 'refused', id: 'a' } as const;
    const answered = { kind: 'answered', id: 'a' } as const;

    it('never shows one in a lost Space where an older answer places it', () => {
        // Known there as the Space went, or first heard of after it.
        for (const { known, stands, again } of [
            after([read(2, 'sales')], [lostSpace], [read(1, null), 0]),
            after([lostSpace], [read(2, 'sales'), 0], [read(1, null), 0]),
        ]) {
            expect(known.dashboards.size).toBe(0);
            expect({ stands, again }).toEqual({ stands: false, again: true });
        }
    });

    it('keeps one whose Space came back, over an answer from before', () => {
        const { known, lost } = after([lostSpace], [list(row('a', 1, 'sales'))], [read(1, 'sales'), 0]);
        expect(known.dashboards.has('a')).toBe(true);
        expect(lost).toEqual([]);
    });

    it('takes one that crossed a refusal once it is back, when it is newer than what brought it back', () => {
        const { known, stands, again } = after([refused], [read(1, null)], [read(2, null), 0]);
        expect({ stands, again }).toEqual({ stands: true, again: false });
        expect(known.dashboards.get('a')?.row.version).toBe(2);
        expect(after([refused], [read(1, null)], [read(1, null), 0])).toMatchObject({ stands: false, again: true });
    });

    it('never brings one back from a copy on the phone', () => {
        for (const loss of [lostSpace, refused, list(), { kind: 'list-refused', all: true } as const]) {
            // Whenever its reading began: the disk may still have what is lost.
            for (const asked of [0, undefined]) {
                const { known, stands } = after([loss], [stored('sales'), asked]);
                expect(known.dashboards.size, loss.kind).toBe(0);
                expect(stands, loss.kind).toBe(false);
            }
        }
        expect(after([stored('sales')]).known.dashboards.get('a')).toMatchObject({ heard: 0 });
        // One the list named already may show its copy, and stays as the list said.
        const listed = after([list(row('a', 2, 'sales'))], [stored('sales')]);
        expect(listed.stands).toBe(true);
        expect(listed.known.dashboards.get('a')?.row.version).toBe(2);
    });

    it('takes the stored list without what was lost or changed while it was read, and never over a newer one', () => {
        const kept = { kind: 'stored-list', rows: [row('a', 1, 'sales'), row('b', 1, null)], readAt: 1 } as const;
        const rows = (decision: Decision) => decision.known.list?.rows?.map(({ title }) => title);
        expect(rows(after([lostSpace], [kept, 0]))).toEqual(['b 1']);
        expect(rows(after([refused], [kept, 0]))).toEqual(['b 1']);
        expect(rows(after([read(2, 'sales')], [kept, 0]))).toEqual(['a 2', 'b 1']);
        expect(rows(after([list()], [kept, 0]))).toEqual([]);
        // Whenever its reading began: all that was heard since the start is newer.
        expect(rows(after([read(2, 'sales')], [kept]))).toEqual(['a 2', 'b 1']);
        expect(rows(after([read(2, 'sales')], [{ ...kept, rows: [] }]))).toEqual(['a 2']);
        expect(rows(after([refused], [kept]))).toEqual(['b 1']);
        // A run of a stored copy says whose it is, not that the copy is the newest.
        const ran = after([stored(null)], [answered], [{ ...kept, rows: [row('a', 2, null)] }]);
        expect(rows(ran)).toEqual(['a 2']);
        // It leaves no dashboard out: one read since is still the person's.
        expect(after([{ ...kept, rows: [] }], [read(1, null), 0])).toMatchObject({ stands: true, again: false });
    });

    it('goes by a list that places one in a lost Space, whichever of two lists is heard first', () => {
        // The one asked for last was served first: the dashboard moved to the Space after it.
        const [last, first] = [list(row('a', 1, null)), list(row('a', 2, 'sales'))];
        const one = after([lostSpace], [first, 0], [last, 1]);
        expect(one.known.dashboards.size).toBe(0);
        expect(one.known.list?.rows).toEqual([]);
        expect(one.again).toBe(true);
        const other = after([lostSpace], [last, 1], [first, 0]);
        expect(other.known.dashboards.size).toBe(0);
        expect(other.known.list?.rows).toEqual([]);
        expect(other).toMatchObject({ lost: ['a'], remove: [{ kind: 'dashboard', id: 'a' }], listChanged: true });
        // Heard in the Space again since, as new: neither takes it away.
        const back = after([lostSpace], [read(2, 'sales')], [first, 0]);
        expect(back.known.dashboards.get('a')?.row.spaceId).toBe('sales');
        expect(back.lost).toEqual([]);
    });

    it('keeps one answered for in the list that leaves it out, until that is read again', () => {
        const { known, again } = after([list(row('a', 1, null))], [read(1, null)], [list(), 3]);
        expect(known.list?.rows).toMatchObject([{ id: 'a' }]);
        expect(again).toBe(true);
    });

    it('takes no run asked for before a loss, though the dashboard is back', () => {
        expect(after([lostSpace], [read(1, 'sales')], [answered, 0]).stands).toBe(false);
        expect(after([refused], [read(1, null)], [answered, 0]).stands).toBe(false);
        expect(after([read(1, null)], [answered]).stands).toBe(true);
        // Nor when it isn't back yet: the dashboard is read again.
        expect(after([read(1, null)], [refused], [answered, 0])).toMatchObject({ stands: false, again: true });
    });
});
