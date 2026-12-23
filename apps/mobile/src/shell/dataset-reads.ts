import { VIEW_READ_CODES, type ViewReadCode, type ViewSummary } from '@socio/shared/dataset-views/contract';

import { DATASPACE_VIEWS, datasets, dataspaceViews, type Words } from '../i18n/words';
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
 * Every shared read code (`VIEW_READ_CODES`) as a line (`app.datasets:reads.*`). A `Record` over the
 * codes, so a code shared adds fails the app's typecheck until it is worded here (and placed in
 * `READ_CODE_KINDS`). The write routes answer these too (a view gone, a body too large):
 * `refusalCopy` words them so.
 */
export const READ_CODE_COPY: Readonly<Record<ViewReadCode, Words>> = {
    [VIEW_READ_CODES.flagsUnavailable]: datasets('reads.not-served'),
    [VIEW_READ_CODES.datasetNotFound]: datasets('reads.dataset-gone'),
    [VIEW_READ_CODES.tableMissing]: datasets('reads.table-gone'),
    [VIEW_READ_CODES.viewNotFound]: datasets('reads.view-gone'),
    [VIEW_READ_CODES.tokenUserOnly]: datasets('reads.cant-read'),
    [VIEW_READ_CODES.viewAnalytical]: datasets('web.analytical'),
    [VIEW_READ_CODES.viewLayoutUnsupported]: datasets('reads.layout'),
    [VIEW_READ_CODES.viewNoStamps]: datasets('reads.no-stamps'),
    [VIEW_READ_CODES.viewNoRowid]: datasets('reads.no-rowid'),
    [VIEW_READ_CODES.cursorInvalid]: datasets('reads.scrolled'),
    [VIEW_READ_CODES.cursorStale]: datasets('reads.scrolled'),
    [VIEW_READ_CODES.specProblems]: datasets('reads.spec'),
    [VIEW_READ_CODES.viewIndexIncomplete]: datasets('reads.index-incomplete'),
    [VIEW_READ_CODES.viewRowTooLarge]: datasets('reads.row-too-large'),
    [VIEW_READ_CODES.viewKeyTooLong]: datasets('reads.key-too-long'),
    [VIEW_READ_CODES.viewTooLarge]: datasets('reads.too-large-to-save'),
    [VIEW_READ_CODES.queryRateLimited]: datasets('reads.rate-limited'),
    [VIEW_READ_CODES.queryTimeout]: datasets('reads.timeout'),
};

/** Why a read failed, as a line; null is no answer at all. */
export function readErrorCopy(error: Pick<ViewSourceError, 'kind' | 'code'> | null): Words {
    switch (error?.kind) {
        case 'not-served':
            return READ_CODE_COPY[VIEW_READ_CODES.flagsUnavailable];
        case 'gone':
            // A view's or a table's own 404 says which; anything else (the dataset, a copy dropped) the view's.
            return error.code === VIEW_READ_CODES.tableMissing || error.code === VIEW_READ_CODES.datasetNotFound
                ? READ_CODE_COPY[error.code]
                : READ_CODE_COPY[VIEW_READ_CODES.viewNotFound];
        case 'refused':
            return datasets('reads.cant-read');
        case 'too-large':
            return isReadCode(error.code) && error.code !== VIEW_READ_CODES.viewTooLarge
                ? READ_CODE_COPY[error.code]
                : datasets('reads.too-large');
        case 'invalid':
            return isReadCode(error.code) ? READ_CODE_COPY[error.code] : datasets('reads.invalid');
        case 'cursor-stale':
            return error.code === VIEW_MOVED ? datasets('reads.moved') : datasets('reads.scrolled');
        case 'analytical':
            return READ_CODE_COPY[VIEW_READ_CODES.viewAnalytical];
        case 'layout':
            return READ_CODE_COPY[VIEW_READ_CODES.viewLayoutUnsupported];
        case 'offline':
        case undefined:
            return datasets('reads.offline');
        default: {
            const code = error?.code ?? null;
            return code === VIEW_READ_CODES.queryRateLimited || code === VIEW_READ_CODES.queryTimeout
                ? READ_CODE_COPY[code]
                : datasets('reads.failed');
        }
    }
}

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
 * A view's line in the dataset's list, as its parts (the screen says each and joins them with " · "):
 * who sees it, a draft, and "Opens on the web" for a layout the phone doesn't show (`readsLayout`,
 * with the server's `layouts`).
 */
export function viewRowSubtitle(
    view: Pick<ViewSummary, 'layout' | 'visibility' | 'hasDraft'>,
    served: readonly string[] | undefined,
    live = true,
): readonly Words[] {
    return [
        view.visibility === 'personal' ? ONLY_YOU : SHARED,
        ...(view.hasDraft ? [CHANGED_FOR_YOU] : []),
        ...(live && !readsLayout(view.layout, served) ? [datasets('list.on-web')] : []),
    ];
}

/** Who sees a view, on its row: only its owner, or everyone who reads the dataset. */
export const ONLY_YOU: Words = datasets('list.only-you');
export const SHARED: Words = datasets('list.shared');
/** A view with the person's own unsaved changes (a draft), as the web's tab marks it. */
export const CHANGED_FOR_YOU: Words = dataspaceViews('draft-mark');

/** A time a stored copy was read, said in the zone the view's rows are read in. */
const inZone = (timeZone?: string): Pick<Words, 'formats'> =>
    timeZone === undefined ? {} : { formats: { at: { timeZone } } };

/** The line over a stored copy the server couldn't refresh: offline, or another failure. */
export function storedLine(
    read: Pick<ViewReadState, 'from' | 'storedAt' | 'error' | 'opening'>,
    timeZone?: string,
): Words | null {
    if (read.from !== 'stored' || read.storedAt === null || read.error === null) {
        return null;
    }
    const zone = inZone(timeZone);
    // The stamps' own line (`stampWaitCopy`) says why, in a banner of its own; it stays up while the
    // view is read again by itself.
    if (stampWaitOf(read.error) !== null) {
        return { ...datasets('reads.stored', { at: read.storedAt }), ...zone };
    }
    if (read.opening) {
        return null;
    }
    return read.error.kind === 'offline'
        ? { ...datasets('reads.stored-offline', { at: read.storedAt }), ...zone }
        : { ...datasets('reads.stored-failed', { at: read.storedAt, why: readErrorCopy(read.error) }), ...zone };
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
export function footerLine(rows: number, truncated: boolean, more: PageMore, total?: number): Words {
    const shown =
        total !== undefined && total > rows
            ? datasets('footer.of', { shown: rows, count: total })
            : dataspaceViews('shown', { count: rows });
    switch (more) {
        case 'more':
            return datasets('footer.more', { rows: shown });
        case 'loading':
            return datasets('footer.loading', { rows: shown });
        case 'failed':
            return datasets('footer.failed', { rows: shown });
        default:
            return truncated ? datasets('footer.truncated', { rows: shown }) : shown;
    }
}

/** The line under a table on the dataset's screen: why its views aren't listed, an offline copy, or none. */
export function tableNote(read: ViewListRead, timeZone?: string): Words | null {
    if (read.list !== null) {
        if (read.list.table.analytical) {
            return datasets('web.analytical');
        }
        return read.from === 'stored' && read.storedAt !== null
            ? { ...datasets('table-note.offline', { at: read.storedAt }), ...inZone(timeZone) }
            : null;
    }
    switch (read.error?.kind) {
        case 'not-served':
            return datasets('table-note.not-served');
        case 'gone':
        case 'refused':
            return datasets('table-note.no-access');
        default:
            return datasets('table-note.failed');
    }
}
