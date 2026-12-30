import { useEffect, useRef, useState } from 'react';

import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import { METRIC_ROUTE_CODES, type MetricFigure, type MetricSummary } from '@socio/shared/metrics/api';

import { api, ApiError } from '../../lib/api';

/** How long a figure in a list may take: after that its row stays without one. */
export const FIGURE_WAIT_MS = 3_000;
/** How many of a list's figures are asked for at once. */
const AT_ONCE = 8;

/** A listed metric's figure: being asked for, known, not to be had now, or in another unit than it was published in. */
export type ListedFigure = MetricFigure | 'waiting' | 'none' | 'unit-changed';

/** What the rows of one list share: how many ask at once, and what was answered. */
export class FigureReads {
    private asking = 0;
    private waiting = new Set<() => void>();
    readonly known = new Map<string, Exclude<ListedFigure, 'waiting'>>();

    /** Runs `work` once there is room for it; the answer takes it out of the line, or ends it. */
    start(work: (ended: AbortSignal) => Promise<void>): () => void {
        const ended = new AbortController();
        const run = () => {
            this.waiting.delete(run);
            this.asking += 1;
            void work(ended.signal).finally(() => {
                this.asking -= 1;
                const [next] = this.waiting;
                next?.();
            });
        };
        if (this.asking < AT_ONCE) {
            run();
        } else {
            this.waiting.add(run);
        }
        return () => {
            this.waiting.delete(run);
            ended.abort();
        };
    }
}

async function read(path: string, body: object, ended: AbortSignal): Promise<Exclude<ListedFigure, 'waiting'>> {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), FIGURE_WAIT_MS);
    try {
        return await api<MetricFigure>(path, 'POST', body, AbortSignal.any([ended, late.signal]));
    } catch (error) {
        return error instanceof ApiError && error.code === METRIC_ROUTE_CODES.unitChanged ? 'unit-changed' : 'none';
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The figure of a metric in a list, asked for while its row is on the screen: a
 * slow one holds up neither the list nor the others. `version`: the one a block
 * would use. `refused`: none is asked for, as it can't be picked.
 */
export function useListedFigure(
    reads: FigureReads,
    { metric, kind }: Pick<MetricSummary, 'metric' | 'kind'>,
    version: number,
    range: QueryWindow,
    refused = false,
) {
    const row = useRef<HTMLLIElement>(null);
    const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === 'undefined');
    useEffect(() => {
        if (!row.current || typeof IntersectionObserver === 'undefined') {
            return;
        }
        const observer = new IntersectionObserver(([entry]) => setOnScreen(!!entry?.isIntersecting));
        observer.observe(row.current);
        return () => observer.disconnect();
    }, []);
    // A block shows a level as it is now, whatever the dates: so does its row.
    const body = JSON.stringify({ version, ...(kind === 'balance' ? {} : { range }) });
    const key = `${metric} ${body}`;
    const [, answered] = useState(0);
    const has = reads.known.has(key);
    useEffect(() => {
        if (!onScreen || has || refused) {
            return;
        }
        return reads.start(async (ended) => {
            if (ended.aborted) {
                return;
            }
            const figure = await read(
                `/metrics/${encodeURIComponent(metric)}/query`,
                JSON.parse(body) as object,
                ended,
            );
            if (!ended.aborted) {
                reads.known.set(key, figure);
                answered((n) => n + 1);
            }
        });
    }, [reads, onScreen, has, refused, key, metric, body]);
    const figure: ListedFigure = reads.known.get(key) ?? 'waiting';
    return { row, figure };
}
