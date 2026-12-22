import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { ViewRowsRequest } from '@socio/shared/dataset-views/contract';
import type { ViewDefinition, ViewLayout } from '@socio/shared/dataset-views/definition';
import { FIXTURE_CONTEXT } from '@socio/shared/dataset-views/fixtures/index';
import { browserTimeZone } from '@socio/shared/time-zone';

import { useWorkspaceScope } from '../live';
import { type CellFormat, todayIn } from '../shell/dataset-view';
import { createFixtureViewSource, dayIn } from '../sync/fixture-source';
import { createViewReader, type ViewReader, type ViewReadState } from '../sync/view-reader';
import { createLiveViewSource, type TableRef, type ViewSource } from '../sync/view-source';

// The dataset screens' one `ViewSource` (CB-469): the workspace's routes, or,
// for the dev preview (`preview`), the shared fixtures, one source for the
// app's run so drafts, edits, uploads and new rows last across the screens
// (the view, its fields, New row) while it runs. The fixtures' zone and day
// come with them. The live source sends the device's zone with every rows and
// index read; its reads of a view go through a `ViewReader` (view-reader.ts),
// which keeps every page read in the scope's stored pages for offline and
// reconcile. The preview stores nothing.

let previewSource: ViewSource | null = null;
const fixtureSource = () => (previewSource ??= createFixtureViewSource());

/** The device's IANA zone (UTC when it can't be read). */
const deviceZone = () => browserTimeZone() ?? 'UTC';

export function useViewSource(preview: boolean): ViewSource {
    const scope = useWorkspaceScope();
    const [live] = useState(() =>
        createLiveViewSource({ fetch: scope.fetch, signal: scope.signal, timeZone: deviceZone() }),
    );
    return preview ? fixtureSource() : live;
}

/** How cells are formatted, and today, for the live workspace or the fixtures. */
export function datasetFormat(preview: boolean): { format: CellFormat; today: string } {
    const format: CellFormat = { timeZone: preview ? FIXTURE_CONTEXT.timeZone : deviceZone() };
    const today = preview
        ? (dayIn(FIXTURE_CONTEXT.now, FIXTURE_CONTEXT.timeZone) ?? '2026-11-21')
        : todayIn(format.timeZone);
    return { format, today };
}

const NOTHING: ViewReadState = {
    viewId: null,
    list: null,
    definition: null,
    page: null,
    from: 'none',
    storedAt: null,
    opening: true,
    more: 'idle',
    unavailable: null,
    error: null,
    reconciled: null,
    column: null,
    columnRead: null,
    stamps: { first: null, more: null, columns: {} },
};

/**
 * One view's reader while the screen shows it: made again for another view, opened at once, closed
 * as it goes. Another first read of the same view (a calendar's range) is the reader's `reload`,
 * so what shows stays up while it reads. The live workspace's pages are stored; the preview's aren't.
 */
export function useViewReader(options: {
    source: ViewSource;
    /** The table; its stored pages are its dataset's, whichever route opened it. */
    ref: TableRef;
    viewId: string | null;
    request: (view: ViewDefinition, layout: ViewLayout) => ViewRowsRequest;
}): { reader: ViewReader | null; state: ViewReadState } {
    const scope = useWorkspaceScope();
    const { source, ref, viewId } = options;
    const { datasetId, table } = ref;
    const [reader, setReader] = useState<ViewReader | null>(null);
    // The request builder reads the screen's latest state (the calendar's mode and day).
    const request = useRef(options.request);
    useEffect(() => {
        request.current = options.request;
    });
    useEffect(() => {
        const made = createViewReader({
            source,
            pages: source.live ? scope.pages.tableViews : null,
            ref: { datasetId, table },
            viewId,
            timeZone: source.live ? deviceZone() : FIXTURE_CONTEXT.timeZone,
            request: (view, layout) => request.current(view, layout),
            onError: (error) => console.warn('[datasets] a stored view', error),
        });
        setReader(made);
        void made.open();
        return () => made.close();
    }, [source, scope, datasetId, table, viewId, request]);
    const state = useSyncExternalStore(
        (listener) => (reader === null ? () => {} : reader.subscribe(listener)),
        () => reader?.state() ?? NOTHING,
    );
    return { reader, state };
}
