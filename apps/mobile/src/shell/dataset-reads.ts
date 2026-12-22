import { VIEW_READ_CODES, type ViewReadCode, type ViewSummary } from '@socio/shared/dataset-views/contract';

import { datasets, type Words } from '../i18n/words';
import {
    LIVE_LAYOUTS,
    readsLayout,
    type ViewListRead,
    type ViewReadState,
    type ViewUnavailable,
    VIEW_MOVED,
} from '../sync/view-reader';
import { isReadCode, type ViewSourceError } from '../sync/view-source';
import { type StampWait, stampWaitOf } from '../sync/view-stamps';

// A dataset view's reads on the phone (CB-469 step 8), in words: why a view
// didn't open (by the read's kind and the server's `code`, never its text),
// a view the phone doesn't read rows of yet, the stored copy shown offline,
// and the paging footer. No React Native: tests/shell runs it under Node.

/**
 * Every shared read code (`VIEW_READ_CODES`) in plain words. A `Record` over the codes, so a code
 * shared adds fails the app's typecheck until it is worded here (and placed in `READ_CODE_KINDS`).
 * The write routes answer these too (a view gone, a body too large): `refusalCopy` words them so.
 */
export const READ_CODE_COPY: Readonly<Record<ViewReadCode, string>> = {
    [VIEW_READ_CODES.flagsUnavailable]: 'This server doesn’t serve dataset views yet. They open here once it does.',
    [VIEW_READ_CODES.datasetNotFound]: 'This dataset was deleted, or you no longer have access to it.',
    [VIEW_READ_CODES.tableMissing]: 'This table isn’t in its dataset anymore.',
    [VIEW_READ_CODES.viewNotFound]: 'This view was deleted, or you no longer have access to its dataset.',
    [VIEW_READ_CODES.tokenUserOnly]: 'You can’t read this table.',
    [VIEW_READ_CODES.viewAnalytical]: 'Analytical tables open on the web for now.',
    [VIEW_READ_CODES.viewLayoutUnsupported]: 'This server can’t show this kind of view yet. Open it on the web.',
    [VIEW_READ_CODES.viewNoStamps]: 'Couldn’t check this view for changes. Pull to read it again.',
    [VIEW_READ_CODES.viewNoRowid]: 'This table’s rows have nothing that tells them apart, so they can’t be shown here.',
    [VIEW_READ_CODES.cursorInvalid]: 'This view changed while you scrolled. Pull to read it again.',
    [VIEW_READ_CODES.cursorStale]: 'This view changed while you scrolled. Pull to read it again.',
    [VIEW_READ_CODES.specProblems]: 'This view’s totals or groups can’t be counted here. Open it on the web.',
    [VIEW_READ_CODES.viewIndexIncomplete]:
        'This view is sorted by values too long to page through. Sort it by a shorter field to read it here.',
    [VIEW_READ_CODES.viewRowTooLarge]:
        'A row in this view is too large to send to the phone. Hide some of its fields, or open it on the web.',
    [VIEW_READ_CODES.viewKeyTooLong]: 'This table’s rows have keys too long to send to the phone.',
    [VIEW_READ_CODES.viewTooLarge]: 'This view is too large to save. Remove some of its filters or fields.',
    [VIEW_READ_CODES.queryRateLimited]: 'Too many reads at once. Wait a minute, then pull to try again.',
    [VIEW_READ_CODES.queryTimeout]: 'This view took too long to read. Narrow its filter, or pull to try again.',
};

/** Why a read failed, in plain words; null is no answer at all. */
export function readErrorCopy(error: Pick<ViewSourceError, 'kind' | 'code'> | null): string {
    switch (error?.kind) {
        case 'not-served':
            return READ_CODE_COPY[VIEW_READ_CODES.flagsUnavailable];
        case 'gone':
            // A view's or a table's own 404 says which; anything else (the dataset, a copy dropped) the view's.
            return error.code === VIEW_READ_CODES.tableMissing || error.code === VIEW_READ_CODES.datasetNotFound
                ? READ_CODE_COPY[error.code]
                : READ_CODE_COPY[VIEW_READ_CODES.viewNotFound];
        case 'refused':
            return 'You can’t read this table.';
        case 'too-large':
            return isReadCode(error.code) && error.code !== VIEW_READ_CODES.viewTooLarge
                ? READ_CODE_COPY[error.code]
                : 'This view holds more than the phone can be sent.';
        case 'invalid':
            return isReadCode(error.code)
                ? READ_CODE_COPY[error.code]
                : 'This server can’t read this view yet. Open it on the web.';
        case 'cursor-stale':
            return error.code === VIEW_MOVED
                ? 'This view changed while it was being read. Pull to read it again.'
                : 'This view changed while you scrolled. Pull to read it again.';
        case 'analytical':
            return READ_CODE_COPY[VIEW_READ_CODES.viewAnalytical];
        case 'layout':
            return READ_CODE_COPY[VIEW_READ_CODES.viewLayoutUnsupported];
        case 'offline':
        case undefined:
            return 'Couldn’t reach the server. Pull to try again.';
        default: {
            const code = error?.code ?? null;
            return code === VIEW_READ_CODES.queryRateLimited || code === VIEW_READ_CODES.queryTimeout
                ? READ_CODE_COPY[code]
                : 'Couldn’t read this view. Pull to try again.';
        }
    }
}

/** The web's table views' namespace (`dataspace.views`), for the words a view says as the web's does. */
export const DATASPACE_VIEWS = 'dataspace.views';
/** The server's data errors' namespace (`errors.dataspace`), as the web says them by their code. */
export const DATASPACE_ERRORS = 'errors.dataspace';

/**
 * A view whose dataset's stamps are being built, in the web's words: `preparing` with how far along
 * it is (`dataspace.views:preparing`, 0% when the server didn't say, as the web shows it), `no-space`
 * as the web words the code (`errors.dataspace:stamps_no_space`). Never the server's text.
 */
export function stampWaitCopy(wait: StampWait): Words {
    return wait.state === 'no-space'
        ? { key: `${DATASPACE_ERRORS}:stamps_no_space` }
        : { key: `${DATASPACE_VIEWS}:preparing`, values: { percent: wait.percent ?? 0 } };
}

/** The button a view the phone doesn't show offers: the dataset on the web. */
export const OPEN_ON_WEB: Words = datasets('web.open');

/** The web's page of a dataset, where its views open (the web has no path per view). */
export const datasetWebPath = (datasetId: string) => `/data/datasets/${encodeURIComponent(datasetId)}`;

/**
 * A view the phone opens without its rows, with the web's button under it: an analytical table,
 * a layout the phone doesn't draw (one from a later release) or one the server doesn't read. Not an error: the view is there, on the web, which the headline and the
 * button already say, so the line says only why.
 */
export function unavailableCopy(kind: ViewUnavailable, layout: string): { headline: Words; line: Words } {
    const headline = datasets('web.headline');
    if (kind === 'analytical') {
        return { headline, line: datasets('web.analytical') };
    }
    return {
        headline,
        line: datasets(LIVE_LAYOUTS.includes(layout) ? 'web.server' : 'web.other'),
    };
}

/**
 * A view's line in the dataset's list: who sees it, a draft, and "Opens on the web" for a layout
 * the phone doesn't show (`readsLayout`, with the server's `layouts`).
 */
export function viewRowSubtitle(
    view: Pick<ViewSummary, 'layout' | 'visibility' | 'hasDraft'>,
    served: readonly string[] | undefined,
    live = true,
): string {
    return [
        view.visibility === 'personal' ? 'Only you' : 'Shared',
        view.hasDraft ? 'Changed for you' : null,
        live && !readsLayout(view.layout, served) ? 'Opens on the web' : null,
    ]
        .filter(Boolean)
        .join(' · ');
}

const when = (at: number, timeZone?: string) =>
    new Intl.DateTimeFormat('en-US', {
        ...(timeZone === undefined ? {} : { timeZone }),
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    }).format(at);

/** The line over a stored copy the server couldn't refresh: offline, or another failure. */
export function storedLine(
    read: Pick<ViewReadState, 'from' | 'storedAt' | 'error' | 'opening'>,
    timeZone?: string,
): string | null {
    if (read.from !== 'stored' || read.storedAt === null || read.error === null) {
        return null;
    }
    const saved = when(read.storedAt, timeZone);
    // The stamps' own line (`stampWaitCopy`) says why, in a banner of its own; it stays up while the
    // view is read again by itself.
    if (stampWaitOf(read.error) !== null) {
        return `Showing this view as of ${saved}.`;
    }
    if (read.opening) {
        return null;
    }
    return read.error.kind === 'offline'
        ? `Offline. Showing this view as of ${saved}.`
        : `${readErrorCopy(read.error)} Showing this view as of ${saved}.`;
}

/** Whether a later page waits: none, one to read, being read, or refused (try again). */
export type PageMore = 'none' | 'more' | 'loading' | 'failed';

export function pageMore(read: Pick<ViewReadState, 'page' | 'more'>): PageMore {
    if (read.page === null) {
        return 'none';
    }
    if (read.more === 'loading' || read.more === 'failed') {
        return read.more;
    }
    return read.page.next === null ? 'none' : 'more';
}

/**
 * The line under the rows: how many show, and whether more come. With the first page's `total`
 * (the rows the filter matches) it says "100 of 240 rows"; without one, as before.
 */
export function footerLine(rows: number, truncated: boolean, more: PageMore, total?: number): string {
    const plural = (n: number) => (n === 1 ? 'row' : 'rows');
    const shown =
        total !== undefined && total > rows
            ? `${rows.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${plural(total)}`
            : `${rows.toLocaleString('en-US')} ${plural(rows)}`;
    switch (more) {
        case 'more':
            return `${shown}, more below`;
        case 'loading':
            return `${shown}, loading more…`;
        case 'failed':
            return `${shown}. Couldn’t load more.`;
        default:
            return truncated ? `${shown}, more on the next read` : shown;
    }
}

/** The line under a table on the dataset's screen: why its views aren't listed, an offline copy, or none. */
export function tableNote(read: ViewListRead, timeZone?: string): string | null {
    if (read.list !== null) {
        if (read.list.table.analytical) {
            return 'Analytical tables open on the web for now.';
        }
        return read.from === 'stored' && read.storedAt !== null
            ? `Offline. Showing the views as of ${when(read.storedAt, timeZone)}.`
            : null;
    }
    switch (read.error?.kind) {
        case 'not-served':
            return 'Views open here once this server serves them.';
        case 'gone':
        case 'refused':
            return 'You no longer have access to this table.';
        default:
            return 'Couldn’t read this table’s views. Pull to try again.';
    }
}
