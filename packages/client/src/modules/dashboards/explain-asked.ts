import { useEffect, useRef, useState } from 'react';

import { DASHBOARD_ROUTE_CODES } from '@socio/shared/dashboards/api';
import type { DashboardExplainRowsBody, MetricExplainBody } from '@socio/shared/dashboards/explain';
import type { ParamValues } from '@socio/shared/dashboards/resolve';

import { api, ApiError } from '../../lib/api';

/** What a figure is on: a dashboard, or the page of one version of a metric. */
export type ExplainedOn = { dashboardId: string } | { metric: string; version: number; draft: boolean };

export const explainAt = (on: ExplainedOn) =>
    'dashboardId' in on
        ? `/dashboards/${encodeURIComponent(on.dashboardId)}/explain`
        : `/dashboards/metrics/${encodeURIComponent(on.metric)}/explain`;

/** What to ask with for a figure's rows or its query: what the figure above them was asked with. */
export interface FigureAsked {
    /** Where the figure was asked for (`explainAt`). */
    path: string;
    body:
        | (Omit<DashboardExplainRowsBody, 'read' | 'params'> & { params: ParamValues })
        | Omit<MetricExplainBody, 'read'>;
    /** The panel is open; while it slides away what it shows stays, and nothing is asked for. */
    open: boolean;
    /** The dashboard's version the figure is of. */
    version: number;
    /** The dashboard, or what this person may see of it, has changed since: the figure is asked for again. */
    onStale: () => void;
    /** The figure is from too long ago by now. */
    onTooLongAgo: (error: unknown) => void;
    /** The server refused it: the page checks that the dashboard may still be read. */
    onRefused: (error: unknown) => void;
}

/** The one row of a block that was asked about isn't in it any more. */
export const isRowGone = (failure: unknown) =>
    failure instanceof ApiError && failure.code === DASHBOARD_ROUTE_CODES.rowNotFound;

/** The page was loaded too long ago for the server to say what its figures were made of. */
export const isTooLongAgo = (failure: unknown) =>
    failure instanceof ApiError && failure.code === DASHBOARD_ROUTE_CODES.drawnTooLongAgo;

/** One read's rows or query. Asked for when they show, and no longer once they don't. */
export function useExplained<Response extends { version: number; answer: { status: string } }>(
    asked: FigureAsked,
    what: 'rows' | 'query',
    at: 0 | 1,
) {
    const [answer, setAnswer] = useState<Response['answer'] | { failure: unknown }>();
    const [tries, setTries] = useState(0);
    const { path, open, version } = asked;
    const body = JSON.stringify({ ...asked.body, read: at });
    const latest = useRef(asked);
    latest.current = asked;
    useEffect(() => {
        if (!open) {
            return;
        }
        setAnswer(undefined);
        const ended = new AbortController();
        api<Response>(`${path}/${what}`, 'POST', JSON.parse(body), ended.signal).then(
            (response) => {
                if (ended.signal.aborted) {
                    return;
                }
                setAnswer(response.answer);
                if (response.version !== version || response.answer.status === 'no_access') {
                    latest.current.onStale();
                }
            },
            (failure: unknown) => {
                if (ended.signal.aborted) {
                    return;
                }
                setAnswer({ failure });
                if (isRowGone(failure)) {
                    latest.current.onStale();
                } else if (isTooLongAgo(failure)) {
                    latest.current.onTooLongAgo(failure);
                } else {
                    latest.current.onRefused(failure);
                }
            },
        );
        return () => ended.abort();
    }, [open, path, body, what, version, tries]);
    return { answer, again: () => setTries((n) => n + 1) };
}
