import { useEffect, useRef, useState } from 'react';

import type { QueryWindow } from '@socio/shared/dataset-query/spec';
import {
    METRIC_ROUTE_CODES,
    type MetricChoicesResponse,
    type MetricFigure,
    type MetricListItem,
    type MetricSummary,
} from '@socio/shared/metrics/api';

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

/** What a row asks for: a metric's figure as a block over that version would show it. */
interface Asked {
    metric: string;
    version: number;
    /** The kind of that version; absent for one that isn't the listed one, whose kind may be another. */
    kind?: MetricSummary['kind'];
    range: QueryWindow;
    timeZone?: string;
}

async function read({ metric, version, kind, range, timeZone }: Asked, ended: AbortSignal) {
    const at = `/metrics/${encodeURIComponent(metric)}`;
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), FIGURE_WAIT_MS);
    try {
        const signal = AbortSignal.any([ended, late.signal]);
        const is =
            kind ??
            (await api<MetricChoicesResponse>(`${at}/choices?version=${version}`, 'GET', undefined, signal)).choices
                .kind;
        // A block shows a level as it is now, whatever the dates: so does its row.
        const over = is === 'balance' ? {} : { range };
        return await api<MetricFigure>(
            `${at}/query`,
            'POST',
            { version, ...over, ...(timeZone ? { timeZone } : {}) },
            signal,
        );
    } catch (error) {
        return error instanceof ApiError && error.code === METRIC_ROUTE_CODES.unitChanged ? 'unit-changed' : 'none';
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The figure of a metric in a list, asked for while its row is on the screen: a
 * slow one holds up neither the list nor the others. `version`: the one a block
 * would use. `refused`: none is asked for, as it can't be picked. A figure belongs
 * to what the list says of its metric: a list that says anything else of it, a new
 * name or another save of a draft, asks for its own.
 */
export function useListedFigure(
    reads: FigureReads,
    listed: MetricListItem,
    version: number,
    range: QueryWindow,
    timeZone: string | undefined,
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
    const asked: Asked = {
        ...{ metric: listed.metric, version, range },
        ...(timeZone ? { timeZone } : {}),
        ...(version === listed.version ? { kind: listed.kind } : {}),
    };
    const key = JSON.stringify([asked, listed]);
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
            const figure = await read((JSON.parse(key) as [Asked])[0], ended);
            if (!ended.aborted) {
                reads.known.set(key, figure);
                answered((n) => n + 1);
            }
        });
    }, [reads, onScreen, has, refused, key]);
    const figure: ListedFigure = reads.known.get(key) ?? 'waiting';
    return { row, figure };
}
