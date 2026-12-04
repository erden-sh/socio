import { type ViewListRead, type ViewReadState, type ViewUnavailable, VIEW_MOVED } from '../sync/view-reader';
import type { ViewSourceError } from '../sync/view-source';

// A dataset view's reads on the phone (CB-469 step 8), in words: why a view
// didn't open (by the read's kind and the server's `code`, never its text),
// a view the phone doesn't read rows of yet, the stored copy shown offline,
// and the paging footer. No React Native: tests/shell runs it under Node.

/** What the 413s say, by code: the server refused to send what the view holds. */
const TOO_LARGE: Readonly<Record<string, string>> = {
    'dataspace.view_row_too_large':
        'A row in this view is too large to send to the phone. Hide some of its fields, or open it on the web.',
    'dataspace.view_index_incomplete':
        'This view is sorted by values too long to page through. Sort it by a shorter field to read it here.',
    'dataspace.view_key_too_long': 'This table’s rows have keys too long to send to the phone.',
};

/** Why a read failed, in plain words; null is no answer at all. */
export function readErrorCopy(error: Pick<ViewSourceError, 'kind' | 'code'> | null): string {
    switch (error?.kind) {
        case 'not-served':
            return 'This server doesn’t serve dataset views yet. They open here once it does.';
        case 'gone':
            return 'This view was deleted, or you no longer have access to its dataset.';
        case 'refused':
            return 'You can’t read this table.';
        case 'too-large':
            return TOO_LARGE[error.code ?? ''] ?? 'This view holds more than the phone can be sent.';
        case 'invalid':
            return 'This server can’t read this view yet. Open it on the web.';
        case 'cursor-stale':
            return error.code === VIEW_MOVED
                ? 'This view changed while it was being read. Pull to read it again.'
                : 'This view changed while you scrolled. Pull to read it again.';
        case 'analytical':
            return 'Analytical tables open on the web for now.';
        case 'offline':
        case undefined:
            return 'Couldn’t reach the server. Pull to try again.';
        default:
            return 'Couldn’t read this view. Pull to try again.';
    }
}

const LAYOUT_NAMES: Readonly<Record<string, string>> = {
    board: 'board',
    calendar: 'calendar',
    gallery: 'gallery',
    list: 'list',
};

/** A view the phone opens without its rows: an analytical table, or a layout the server reads later. */
export function unavailableCopy(kind: ViewUnavailable, layout: string): { headline: string; line: string } {
    if (kind === 'analytical') {
        return {
            headline: 'Not on the phone yet',
            line: 'Analytical tables open on the web for now.',
        };
    }
    const name = LAYOUT_NAMES[layout] ?? 'this kind of';
    return {
        headline: 'Not on the phone yet',
        line: `A ${name} view opens here once this server reads it. Open it on the web for now.`,
    };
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
    if (read.from !== 'stored' || read.storedAt === null || read.opening || read.error === null) {
        return null;
    }
    const saved = when(read.storedAt, timeZone);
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

/** The line under the rows: how many show, and whether more come. */
export function footerLine(rows: number, truncated: boolean, more: PageMore): string {
    const count = `${rows.toLocaleString('en-US')} ${rows === 1 ? 'row' : 'rows'}`;
    switch (more) {
        case 'more':
            return `${count}, more below`;
        case 'loading':
            return `${count}, loading more…`;
        case 'failed':
            return `${count}. Couldn’t load more.`;
        default:
            return truncated ? `${count}, more on the next read` : count;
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
