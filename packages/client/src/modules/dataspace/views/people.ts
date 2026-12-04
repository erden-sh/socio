/**
 * People for person fields (CB-451, step 10): the workspace's directory, searched and paged
 * (`GET /api/people`), and names for ids no loaded row names (`POST /api/people/lookup`).
 *
 * The directory lists active people only; a deactivated person is never offered, but an id a
 * cell or a filter holds is still named through the lookup (`active: false`). An id the lookup
 * doesn't return is nobody the workspace knows: it shows as "Unknown person".
 */
import { useEffect, useRef, useState } from 'react';

import {
    PEOPLE_DIRECTORY_LIMITS,
    PEOPLE_DIRECTORY_PATH,
    PEOPLE_LOOKUP_PATH,
    VIEW_WRITE_LIMITS,
    peopleDirectory,
    peopleLookup,
    type DirectoryPerson,
    type ViewUser,
} from '@socio/shared/dataset-views/contract';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import { forgetOnSignOut } from '../../../shell/auth-channel';

/** People one directory page asks for: enough to fill a list, a page more on demand. */
export const PEOPLE_PAGE = 50;
/** How long typing pauses before the directory is searched. */
export const SEARCH_DELAY_MS = 250;

/** Names the lookup gave, and ids it didn't (null): asked once per visit. */
const named = new Map<string, ViewUser | null>();
/** Lookups out: an id asked for again waits for the same answer. */
const asking = new Map<string, Promise<void>>();
/** Ids a lookup couldn't answer (offline, refused): shown as unknown, asked again when next shown. */
const unanswered = new Set<string>();
/**
 * The signed-in session the cache is for: a lookup started in one never writes into the next
 * (another person, who may not see what the first could, such as a private socio's name).
 */
let session = 0;
forgetOnSignOut(() => {
    session++;
    named.clear();
    asking.clear();
    unanswered.clear();
});

/** One page of the directory, or undefined when it can't be read. */
export async function readPeoplePage(
    q: string,
    cursor: string | undefined,
    signal?: AbortSignal,
): Promise<{ people: DirectoryPerson[]; next: string | null } | undefined> {
    const query = new URLSearchParams({ schema: String(DATASET_VIEWS_SCHEMA), limit: String(PEOPLE_PAGE) });
    const search = q.trim().slice(0, PEOPLE_DIRECTORY_LIMITS.query);
    if (search) {
        query.set('q', search);
    }
    if (cursor) {
        query.set('cursor', cursor);
    }
    const response = await fetch(`${PEOPLE_DIRECTORY_PATH}?${query}`, signal ? { signal } : undefined);
    if (!response.ok) {
        return undefined;
    }
    const parsed = peopleDirectory.safeParse(await response.json().catch(() => undefined));
    return parsed.success ? { people: parsed.data.people, next: parsed.data.next ?? null } : undefined;
}

/** Names `ids` through the lookup, in batches the route takes; ids it leaves out are remembered as unknown. */
async function lookUp(ids: readonly string[]) {
    const startedIn = session;
    for (let at = 0; at < ids.length; at += VIEW_WRITE_LIMITS.lookupPeople) {
        const batch = ids.slice(at, at + VIEW_WRITE_LIMITS.lookupPeople);
        if (startedIn !== session) {
            // Signed out meanwhile: the rest is not asked, and nothing is kept.
            return;
        }
        try {
            const response = await fetch(PEOPLE_LOOKUP_PATH, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ schema: DATASET_VIEWS_SCHEMA, ids: batch }),
            });
            const parsed = response.ok ? peopleLookup.safeParse(await response.json()) : undefined;
            if (startedIn !== session) {
                return;
            }
            if (!parsed?.success) {
                // Not answered: asked again the next time they are shown.
                batch.forEach((id) => unanswered.add(id));
                continue;
            }
            for (const id of batch) {
                unanswered.delete(id);
                named.set(id, parsed.data.users[id] ?? null);
            }
        } catch {
            // Offline: the same.
            if (startedIn === session) {
                batch.forEach((id) => unanswered.add(id));
            }
        }
    }
}

/**
 * The names of `ids`: the view's `users` first, then the lookup for the rest. An id it doesn't
 * return maps to null (an unknown person), as does one it couldn't answer (asked again when
 * next shown); one still being asked for is absent.
 */
export function usePeopleNames(
    ids: readonly string[],
    users: Record<string, ViewUser>,
): Record<string, ViewUser | null> {
    const [, setAnswered] = useState(0);
    const wanted = [...new Set(ids)].filter((id) => id && !users[id]);
    const missing = wanted.filter((id) => !named.has(id));
    const key = missing.join('\n');
    useEffect(() => {
        if (!missing.length) {
            return;
        }
        let live = true;
        const fresh = missing.filter((id) => !asking.has(id));
        if (fresh.length) {
            const run: Promise<void> = lookUp(fresh).finally(() =>
                // Only this lookup's own entries: a sign-out may have cleared them for newer ones.
                fresh.forEach((id) => asking.get(id) === run && asking.delete(id)),
            );
            fresh.forEach((id) => asking.set(id, run));
        }
        void Promise.all(missing.map((id) => asking.get(id))).then(() => live && setAnswered((n) => n + 1));
        return () => {
            live = false;
        };
        // `key` is `missing`, as text.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- asked again only when the ids missing change
    }, [key]);
    const names: Record<string, ViewUser | null> = {};
    for (const id of ids) {
        if (users[id]) {
            names[id] = users[id];
        } else if (named.has(id)) {
            names[id] = named.get(id)!;
        } else if (unanswered.has(id)) {
            names[id] = null;
        }
    }
    return names;
}

export interface PeopleSearch {
    people: DirectoryPerson[];
    /** More people match than are listed. */
    more: boolean;
    loading: boolean;
    failed: boolean;
    /** Lists the next page. */
    loadMore: () => void;
}

/**
 * The directory as `query` searches it, while `enabled`: asked once typing pauses, a page at a
 * time. An answer for a search since replaced is dropped.
 */
export function usePeopleSearch(query: string, enabled: boolean): PeopleSearch {
    const [state, setState] = useState<{
        query: string;
        people: DirectoryPerson[];
        next: string | null;
        loading: boolean;
        failed: boolean;
    }>({ query: '', people: [], next: null, loading: false, failed: false });
    const seq = useRef(0);
    const read = (q: string, cursor: string | undefined, before: DirectoryPerson[]) => {
        const mine = ++seq.current;
        const control = new AbortController();
        // A new search lists nothing of the one before: its people are never chosen for this one.
        setState((s) => ({
            ...s,
            query: q,
            people: before,
            next: cursor ? s.next : null,
            loading: true,
            failed: false,
        }));
        readPeoplePage(q, cursor, control.signal)
            .then((page) => {
                if (mine !== seq.current) {
                    return;
                }
                setState(
                    page
                        ? {
                              query: q,
                              people: [...before, ...page.people.filter((p) => !before.some((b) => b.id === p.id))],
                              next: page.next,
                              loading: false,
                              failed: false,
                          }
                        : { query: q, people: before, next: null, loading: false, failed: true },
                );
            })
            .catch(() => {
                if (mine === seq.current) {
                    setState({ query: q, people: before, next: null, loading: false, failed: true });
                }
            });
        return control;
    };
    useEffect(() => {
        if (!enabled) {
            return;
        }
        let control: AbortController | undefined;
        const timer = setTimeout(() => {
            control = read(query, undefined, []);
        }, SEARCH_DELAY_MS);
        const seqs = seq;
        return () => {
            clearTimeout(timer);
            control?.abort();
            // An answer still out for this search is dropped.
            seqs.current++;
        };
        // `read` only sets this hook's state.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- searched again when the query changes
    }, [query, enabled]);
    // Until the search for what is typed now has begun (typing pauses first), nothing is listed.
    const current = state.query === query;
    return {
        people: current ? state.people : [],
        more: current && !!state.next,
        loading: enabled && (state.loading || !current),
        failed: current && state.failed,
        loadMore: () => {
            if (state.next && !state.loading) {
                read(state.query, state.next, state.people);
            }
        },
    };
}
