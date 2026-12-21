import type { Issue, IssuePriority } from '@socio/shared/issues/issue-types';

import type { ListSort } from '../contract.js';

/** The board's order: critical first (lists sort by it, then by update). */
export const PRIORITY_RANKS: Record<IssuePriority, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
};

/**
 * A list's order by `sort` (an agent's `list_issues`, the REST list's
 * `sort`), ties going to the higher number: priority (then the latest
 * update), the latest update, the newest, or the most votes (then priority).
 */
export function issueSortOrder(sort: ListSort, votesOf: (issue: Issue) => number): (a: Issue, b: Issue) => number {
    const order: Record<ListSort, (a: Issue, b: Issue) => number> = {
        priority: (a, b) => PRIORITY_RANKS[a.priority] - PRIORITY_RANKS[b.priority] || b.updatedAt - a.updatedAt,
        updated: (a, b) => b.updatedAt - a.updatedAt,
        newest: (a, b) => b.createdAt - a.createdAt,
        votes: (a, b) => votesOf(b) - votesOf(a) || PRIORITY_RANKS[a.priority] - PRIORITY_RANKS[b.priority],
    };
    return (a, b) => order[sort](a, b) || b.number - a.number;
}
