// Names, not ids: the factory gives opaque ids (machine `m-…`, partition `q-…`, profile, account,
// session, task `t-N`, project, goal), and the app is one of the places that holds the id-to-name map
// (memos/factory-backlog/factory-mobile-app.md). Every name the phone shows for one of them comes from
// here: what the broker's answers taught the book (`learn`), else a plain word for its kind. Never the
// id, never "null". Node-only, like the rest of src/net/factory.

export type IdKind = 'machine' | 'partition' | 'profile' | 'account' | 'session' | 'task' | 'project' | 'goal';

/** What shows for an id the book doesn't know (yet): its kind in words. */
export const UNKNOWN_NAME: Readonly<Record<IdKind, string>> = {
    machine: 'a machine',
    partition: 'a partition',
    profile: 'a profile',
    account: 'an account',
    session: 'a session',
    task: 'a task',
    project: 'a project',
    goal: 'a goal',
};

/** The local machine's name: Live's snapshot gives the broker's own machine none. */
export const THIS_MACHINE = 'this machine';

/** Text that is no name: empty, the broker's own placeholder for an unnamed session, or a stray null. */
const NOT_A_NAME = new Set(['', 'null', 'undefined', '(unnamed)']);

// A task's id may carry its machine (task-ids.ts: `t-2@beastie`), as the plugin transport hands it.
const ID_SHAPES = String.raw`t-\d+(?:@[\w.-]+)?|[mq]-[0-9a-z]{4,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}`;

/** Text that is wholly an id (no name, even if the broker sent it as one). */
const WHOLE_ID = new RegExp(`^(?:${ID_SHAPES})$`, 'i');

/**
 * Ids as the factory writes them: task `t-12` (or `t-12@beastie`), machine `m-…`, partition `q-…`, and UUIDs and long hex
 * (session ids, hashes). A view's text that matches leaks an id; the tests scan views' output with it.
 */
export const RAW_ID = new RegExp(String.raw`\b(?:${ID_SHAPES})\b|\bnull\b|\bundefined\b`, 'i');

/** Whether `text` shows an id or "null" (what no screen may show). */
export function showsRawId(text: string): boolean {
    return RAW_ID.test(text);
}

/**
 * The name as it may show, or null when it is no name: empty, a placeholder, or wholly an id. A name
 * that only mentions one ("Fix the null check in t-4") is the person's words and shows as it is.
 */
export function cleanName(name: string | null | undefined): string | null {
    if (typeof name !== 'string') {
        return null;
    }
    const text = name.replace(/\s+/g, ' ').trim();
    return NOT_A_NAME.has(text.toLowerCase()) || WHOLE_ID.test(text) ? null : text;
}

/** The names as they stand: what a screen reads them through. */
export interface Names {
    /** The name known for `id`, or null. */
    readonly known: (kind: IdKind, id: string | null | undefined) => string | null;
    /** What shows for `id`: its name, else its kind in words. Never the id, never "null". */
    readonly displayName: (kind: IdKind, id: string | null | undefined) => string;
}

export interface NameBook extends Names {
    /** Remembers `name` for `id` (a later name replaces it); a name that is no name is ignored. */
    readonly learn: (kind: IdKind, id: string, name: string | null | undefined) => void;
    /** Hears each change to the book (a screen then draws its names again). */
    readonly subscribe: (listener: () => void) => () => void;
    /** Bumps with every change, for `useSyncExternalStore`. */
    readonly version: () => number;
    /** A view of the book for one version, a new object each version (for memoized screens). */
    readonly at: (version: number) => Names;
}

export function createNameBook(): NameBook {
    const names = new Map<string, string>();
    const listeners = new Set<() => void>();
    let version = 0;
    const key = (kind: IdKind, id: string) => `${kind}\u0000${id}`;
    const known = (kind: IdKind, id: string | null | undefined) =>
        typeof id === 'string' ? (names.get(key(kind, id)) ?? null) : null;
    return {
        learn: (kind, id, name) => {
            const clean = cleanName(name);
            if (clean === null || names.get(key(kind, id)) === clean) {
                return;
            }
            names.set(key(kind, id), clean);
            version += 1;
            for (const listener of [...listeners]) {
                listener();
            }
        },
        known,
        displayName: (kind, id) => known(kind, id) ?? UNKNOWN_NAME[kind],
        at: () => ({ known, displayName: (kind, id) => known(kind, id) ?? UNKNOWN_NAME[kind] }),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        version: () => version,
    };
}

const TITLE_MAX = 56;

/** A task's name from its goal: the first line, plain, cut at a word with an ellipsis. */
export function taskName(goal: string, max = TITLE_MAX): string | null {
    const line =
        goal
            .split('\n')
            .map((part) =>
                part
                    .replace(/^[\s#>*\-–—•]+/, '')
                    .replace(/\s+/g, ' ')
                    .trim(),
            )
            .find((part) => part !== '') ?? '';
    // A goal that is itself an id names nothing; checked before the cut, which would hide its shape.
    if (line === '' || WHOLE_ID.test(line) || NOT_A_NAME.has(line.toLowerCase())) {
        return null;
    }
    if (line.length <= max) {
        return line.replace(/[\s.,;:]+$/, '');
    }
    const cut = line.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, '')}…`;
}
