import { useEffect, useRef, useState } from 'react';

import type { ListMetricsQuery, MetricListItem, MetricListResponse } from '@socio/shared/metrics/api';

import { api } from '../../lib/api';

/** Metrics a page of a list has. */
const PAGE = 20;
/** Typing asks once it pauses. */
const SEARCH_WAIT_MS = 250;

/** A list asked for. Asked for again later, it is another: what comes for one never lands in the next. */
interface Asked {
    key: string;
    words: string;
}

/**
 * The metrics the person sees that have all of `typed`'s words, a page at a
 * time, as `query` asks for them. While another list is on its way, the one
 * before stays (`current` is false).
 */
export function useMetricPages(typed: string, query: Pick<ListMetricsQuery, 'pick' | 'sort' | 'archived'>) {
    const words = typed.trim();
    const key = JSON.stringify([words, query.pick, query.sort, query.archived]);
    const [list, setList] = useState<Asked>({ key, words });
    if (list.key !== key) {
        setList({ key, words });
    }
    const [found, setFound] = useState<{ list: Asked; metrics: MetricListItem[]; next?: string }>();
    const [failure, setFailure] = useState<unknown>();
    const [tries, setTries] = useState(0);
    /** Where the next page starts, in the list it is a place in. */
    const [more, setMore] = useState<{ list: Asked; after: string }>();
    const after = more?.list === list ? more.after : undefined;
    /** Whether anything was found before: the first answer comes without a pause. */
    const started = useRef(false);

    useEffect(() => {
        const ended = new AbortController();
        const [q, pick, sort, archived] = JSON.parse(list.key) as [string, ...(string | null)[]];
        const asked = new URLSearchParams({
            limit: String(PAGE),
            ...(pick ? { pick } : {}),
            ...(sort ? { sort } : {}),
            ...(archived ? { archived } : {}),
            ...(q ? { q } : {}),
            ...(after ? { after } : {}),
        });
        const ask = () => {
            started.current = true;
            api<MetricListResponse>(`/metrics?${asked.toString()}`, 'GET', undefined, ended.signal).then(
                ({ metrics, next }) => {
                    if (ended.signal.aborted) {
                        return;
                    }
                    setFailure(undefined);
                    setFound((before) => ({
                        list,
                        metrics: after && before?.list === list ? [...before.metrics, ...metrics] : metrics,
                        ...(next ? { next } : {}),
                    }));
                },
                (error: unknown) => !ended.signal.aborted && setFailure(error),
            );
        };
        const timer = setTimeout(ask, started.current && !after ? SEARCH_WAIT_MS : 0);
        return () => {
            clearTimeout(timer);
            ended.abort();
        };
    }, [list, after, tries]);

    return {
        words,
        found: found && { metrics: found.metrics, next: found.next, words: found.list.words },
        /** Whether what was found is what is asked for now. */
        current: found?.list === list,
        failure,
        retry: () => setTries((n) => n + 1),
        more: () => found?.next && setMore({ list, after: found.next }),
    };
}
