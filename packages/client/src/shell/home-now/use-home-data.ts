import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApprovalsState, ApprovalView } from '@socio/shared/approvals';
import type { IssueList, IssueSummary } from '@socio/shared/issues/issue-types';
import type { RecentPage } from '@socio/shared/pages/page-library';

import { api } from '../../lib/api';

/** The lists a Home block draws from, beyond what the shell already polls. */
export type HomeSource = 'approvals' | 'invites' | 'issues' | 'turns' | 'pages';

/** How often an open Home reads approvals and issues again (they expire and get decided). */
const REFRESH_MS = 30_000;

interface Values {
    approvals: ApprovalView[];
    issues: IssueSummary[];
    turns: Record<string, number>;
    pages: RecentPage[];
}
type Read = keyof Values;
/** The last read of a list: its value (kept when a later read fails) and whether that read failed. */
type Results = { [Key in Read]?: { value?: Values[Key]; failed: boolean } };

const EMPTY: Results = {};

/**
 * The server lists Home's widgets need beyond what the shell already polls,
 * each the person's own view of an existing list, and only those a widget
 * on the page asks for. Invitations come from the Rooms' own hook, which
 * says how its read went (`invites`).
 */
export function useHomeData(
    userId: string,
    needs: ReadonlySet<HomeSource>,
    invites: { loaded: boolean; failed: boolean },
) {
    // Whose lists these are: an account switch starts again, with nothing of the one before.
    const [held, setHeld] = useState<{ userId: string; results: Results }>({ userId, results: {} });
    const results = held.userId === userId ? held.results : EMPTY;
    /** The newest read of each list: an older one that answers late changes nothing. */
    const newest = useRef<Partial<Record<Read, number>>>({});
    const [round, setRound] = useState(0);
    const retry = useCallback(() => setRound((value) => value + 1), []);
    const approvals = needs.has('approvals');
    const issues = needs.has('issues');
    const turns = needs.has('turns');
    const pages = needs.has('pages');

    const load = useCallback(
        async <Key extends Read>(key: Key, read: () => Promise<Values[Key]>, live: () => boolean) => {
            const turn = (newest.current[key] ?? 0) + 1;
            newest.current[key] = turn;
            const put = (next: (before: Results) => Results) => {
                if (live() && newest.current[key] === turn) {
                    setHeld((all) => ({ userId, results: next(all.userId === userId ? all.results : {}) }));
                }
            };
            try {
                const value = await read();
                put((before) => ({ ...before, [key]: { value, failed: false } }));
            } catch {
                put((before) => ({ ...before, [key]: { value: before[key]?.value, failed: true } }));
            }
        },
        [userId],
    );

    // Once a visit: finding these reads through the person's chats and every
    // page revision, too much to repeat on a timer.
    useEffect(() => {
        const controller = new AbortController();
        const live = () => !controller.signal.aborted;
        const get = <T>(path: string) => api<T>(path, 'GET', undefined, controller.signal);
        if (turns) {
            void load('turns', () => get<Values['turns']>('/runs/latest'), live);
        }
        if (pages) {
            void load('pages', () => get<RecentPage[]>('/pages/recent'), live);
        }
        return () => controller.abort();
    }, [turns, pages, round, load]);

    useEffect(() => {
        const controller = new AbortController();
        const live = () => !controller.signal.aborted;
        const get = <T>(path: string) => api<T>(path, 'GET', undefined, controller.signal);
        const poll = () => {
            if (approvals) {
                void load('approvals', async () => (await get<ApprovalsState>('/approvals')).pending, live);
            }
            if (issues) {
                const path = `/issues?assignee=${encodeURIComponent(userId)}`;
                void load('issues', async () => (await get<IssueList>(path)).issues, live);
            }
        };
        poll();
        const timer = setInterval(poll, REFRESH_MS);
        window.addEventListener('focus', poll);
        return () => {
            controller.abort();
            clearInterval(timer);
            window.removeEventListener('focus', poll);
        };
    }, [userId, approvals, issues, round, load]);

    const read = (source: HomeSource): source is Read => source !== 'invites';
    return {
        approvals: results.approvals?.value ?? [],
        issues: results.issues?.value ?? [],
        latestTurns: results.turns?.value ?? {},
        pages: results.pages?.value ?? [],
        /** Every one of these has answered once, so an empty list is empty. */
        settled: (sources: readonly HomeSource[] = []) =>
            sources.every((source) => (read(source) ? !!results[source] : invites.loaded)),
        failed: (sources: readonly HomeSource[] = []) =>
            sources.some((source) => (read(source) ? !!results[source]?.failed : invites.failed)),
        retry,
    };
}
