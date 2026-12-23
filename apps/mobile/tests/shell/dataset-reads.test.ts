import { describe, expect, it } from 'vitest';

import { VIEW_READ_CODES } from '@socio/shared/dataset-views/contract';
import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import {
    datasetWebPath,
    footerLine,
    OPEN_ON_WEB,
    pageMore,
    READ_CODE_COPY,
    readErrorCopy,
    stampWaitCopy,
    storedLine,
    tableNote,
    unavailableCopy,
    viewRowSubtitle,
} from '../../src/shell/dataset-reads';
import { LIVE_LAYOUTS, readsLayout, VIEW_MOVED } from '../../src/sync/view-reader';
import { READ_CODE_KINDS, ViewSourceError } from '../../src/sync/view-source';
import { NEAR_END, nearEnd } from '../../src/ui/near-end';
import { en, enLabel } from '../helpers/words';

// A dataset view's reads in words (CB-469 step 8): each refusal by its kind and
// code, a view the phone doesn't read rows of yet, the stored copy offline with
// its time, the paging footer, and when a scroll is near the end.

const error = (kind: ViewSourceError['kind'], code: string | null = null) =>
    new ViewSourceError(kind, 'server text', 400, code);

describe('a read in words', () => {
    it('words every kind, the 413s by code, and never the server’s text', () => {
        expect(en(readErrorCopy(error('not-served')))).toBe(
            'This server doesn’t serve dataset views yet. They open here once it does.',
        );
        expect(en(readErrorCopy(error('gone')))).toBe(
            'This view was deleted, or you no longer have access to its dataset.',
        );
        expect(en(readErrorCopy(error('too-large', 'dataspace.view_row_too_large')))).toMatch(/^A row in this view/);
        expect(en(readErrorCopy(error('too-large', 'dataspace.view_index_incomplete')))).toMatch(/shorter field/);
        expect(en(readErrorCopy(error('too-large', 'dataspace.view_key_too_long')))).toMatch(/keys too long/);
        expect(en(readErrorCopy(error('refused')))).toBe('You can’t read this table.');
        expect(en(readErrorCopy(error('cursor-stale', 'cursor_stale')))).toBe(
            'This view changed while you scrolled. Pull to read it again.',
        );
        expect(en(readErrorCopy(error('cursor-stale', VIEW_MOVED)))).toBe(
            'This view changed while it was being read. Pull to read it again.',
        );
        expect(en(readErrorCopy(null))).toBe('Couldn’t reach the server. Pull to try again.');
        for (const kind of [
            'not-served',
            'gone',
            'cursor-stale',
            'analytical',
            'invalid',
            'too-large',
            'no-stamps',
            'refused',
            'offline',
            'failed',
        ] as const) {
            expect(en(readErrorCopy(error(kind)))).not.toContain('server text');
        }
    });

    it('words every shared read code, by its kind as the source places it, never the server’s text', () => {
        for (const code of Object.values(VIEW_READ_CODES)) {
            expect(en(READ_CODE_COPY[code]), code).toMatch(/\.$/);
            const said = en(readErrorCopy(error(READ_CODE_KINDS[code], code)));
            expect(said, code).not.toContain('server text');
        }
        expect(en(readErrorCopy(error('gone', VIEW_READ_CODES.tableMissing)))).toBe(
            'This table isn’t in its dataset anymore.',
        );
        expect(en(readErrorCopy(error('gone', VIEW_READ_CODES.datasetNotFound)))).toBe(
            'This dataset was deleted, or you no longer have access to it.',
        );
        expect(en(readErrorCopy(error('layout', VIEW_READ_CODES.viewLayoutUnsupported)))).toMatch(/Open it on the web/);
        expect(en(readErrorCopy(error('failed', VIEW_READ_CODES.queryTimeout)))).toBe(
            'This view took too long to read. Narrow its filter, or pull to try again.',
        );
        expect(en(readErrorCopy(error('failed', VIEW_READ_CODES.queryRateLimited)))).toMatch(/^Too many reads/);
        expect(en(readErrorCopy(error('invalid', VIEW_READ_CODES.viewNoRowid)))).toMatch(/tells them apart/);
        expect(en(readErrorCopy(error('cursor-stale', VIEW_READ_CODES.cursorInvalid)))).toBe(
            'This view changed while you scrolled. Pull to read it again.',
        );
    });

    it('opens a view the phone doesn’t draw on the web, not as an error, saying only why', () => {
        const words = (copy: ReturnType<typeof unavailableCopy>) => ({
            headline: en(copy.headline),
            line: en(copy.line),
        });
        expect(words(unavailableCopy('analytical', 'table'))).toEqual({
            headline: 'Open this view on the web',
            line: 'Analytical tables open on the web for now.',
        });
        expect(words(unavailableCopy('layout', 'timeline'))).toEqual({
            headline: 'Open this view on the web',
            line: 'The phone doesn’t show this kind of view yet.',
        });
        // A layout the phone draws that the server's `layouts` leaves out.
        for (const layout of ['table', 'list', 'board', 'calendar', 'gallery']) {
            expect(en(unavailableCopy('layout', layout).line), layout).toBe(
                'This server doesn’t send this view to the phone yet.',
            );
        }
        // The headline and the button already say it opens on the web: no line says it again.
        for (const layout of ['table', 'list', 'board', 'calendar', 'gallery', 'timeline']) {
            expect(en(unavailableCopy('layout', layout).line)).not.toMatch(/opens on the web/i);
        }
        expect(en(OPEN_ON_WEB)).toBe('Open on the web');
        expect(datasetWebPath('ds 1')).toBe('/data/datasets/ds%201');
    });

    it('reads the table, list, board, calendar and gallery layouts, and only ones the server’s `layouts` names', () => {
        expect(LIVE_LAYOUTS).toEqual(['table', 'list', 'board', 'calendar', 'gallery']);
        expect(readsLayout('table', undefined)).toBe(true);
        expect(readsLayout('table', ['table', 'board'])).toBe(true);
        expect(readsLayout('table', ['board'])).toBe(false);
        for (const layout of ['list', 'board', 'calendar', 'gallery']) {
            expect(readsLayout(layout, ['table', 'list', 'board', 'calendar', 'gallery']), layout).toBe(true);
            const others = ['table', 'list', 'board', 'calendar', 'gallery'].filter((other) => other !== layout);
            expect(readsLayout(layout, others), layout).toBe(false);
            // A server before `layouts` reads only tables.
            expect(readsLayout(layout, undefined), layout).toBe(false);
        }
        // A layout from a later release, whatever the server serves.
        expect(readsLayout('timeline', ['table', 'timeline'])).toBe(false);
    });

    it('marks a view in the dataset’s list that opens on the web', () => {
        const view = { layout: 'table', visibility: 'dataset', hasDraft: false };
        expect(enLabel(viewRowSubtitle(view, undefined), ' · ')).toBe('Shared');
        expect(enLabel(viewRowSubtitle({ ...view, visibility: 'personal', hasDraft: true }, ['table']), ' · ')).toBe(
            'Only you · Changed for you',
        );
        expect(enLabel(viewRowSubtitle({ ...view, layout: 'timeline' }, ['table', 'timeline']), ' · ')).toBe(
            'Shared · Opens on the web',
        );
        for (const layout of ['board', 'list', 'calendar', 'gallery']) {
            expect(enLabel(viewRowSubtitle({ ...view, layout }, ['table', layout]), ' · ')).toBe('Shared');
            expect(enLabel(viewRowSubtitle({ ...view, layout }, ['table']), ' · ')).toBe('Shared · Opens on the web');
        }
        expect(enLabel(viewRowSubtitle(view, ['board']), ' · ')).toBe('Shared · Opens on the web');
        // The dev preview's fixtures draw every layout.
        expect(enLabel(viewRowSubtitle({ ...view, layout: 'board' }, undefined, false), ' · ')).toBe('Shared');
    });

    it('labels a stored copy with its time only when the server couldn’t refresh it', () => {
        const at = Date.UTC(2026, 11, 2, 15, 4);
        const read = { from: 'stored' as const, storedAt: at, opening: false, error: error('offline') };
        expect(en(storedLine(read, 'UTC'))).toBe('Offline. Showing this view as of Dec 2, 3:04 PM.');
        expect(en(storedLine({ ...read, error: error('failed') }, 'UTC'))).toBe(
            'Couldn’t read this view. Pull to try again. Showing this view as of Dec 2, 3:04 PM.',
        );
        expect(en(storedLine({ ...read, opening: true }, 'UTC'))).toBeNull();
        expect(en(storedLine({ ...read, from: 'live' }, 'UTC'))).toBeNull();
    });

    it('says a dataset being prepared for views, or the server short of disk space, in the web’s words', () => {
        expect(en(stampWaitCopy({ state: 'preparing', percent: 30 }))).toBe(
            'Getting this dataset ready for views (30% done). This only happens once and can take a while for a large dataset.',
        );
        // No progress sent (`stamps_not_ready`, or params missing): 0%, as the web shows it.
        expect(en(stampWaitCopy({ state: 'preparing', percent: null }))).toMatch(/\(0% done\)/);
        expect(en(stampWaitCopy({ state: 'no-space', percent: 30 }))).toBe(
            "This dataset can't be prepared for views: the server is low on disk space.",
        );
        for (const kind of ['preparing', 'no-space'] as const) {
            const line = en(stampWaitCopy({ state: kind, percent: 5 }));
            expect(line).not.toContain('server text');
            expect(line).not.toMatch(/\{\{|:stamps|:preparing/);
        }
    });

    it('keeps a stored copy’s time up while its stamps are prepared, the reason in a banner of its own', () => {
        const at = Date.UTC(2026, 11, 2, 15, 4);
        const preparing = new ViewSourceError('preparing', 'server text', 503, 'dataspace.stamps_preparing', {
            percent: 40,
        });
        const read = { from: 'stored' as const, storedAt: at, opening: false, error: preparing };
        expect(en(storedLine(read, 'UTC'))).toBe('Showing this view as of Dec 2, 3:04 PM.');
        // Read again by itself: still up.
        expect(en(storedLine({ ...read, opening: true }, 'UTC'))).toBe('Showing this view as of Dec 2, 3:04 PM.');
        const noSpace = new ViewSourceError('no-space', 'server text', 503, 'dataspace.stamps_no_space');
        expect(en(storedLine({ ...read, error: noSpace }, 'UTC'))).toBe('Showing this view as of Dec 2, 3:04 PM.');
    });

    it('says the next page in the footer', () => {
        const page = { ...TABLE_FIXTURE.page, next: 'c' };
        expect(pageMore({ page, more: 'idle' })).toBe('more');
        expect(pageMore({ page: { ...page, next: null }, more: 'idle' })).toBe('none');
        expect(pageMore({ page, more: 'failed' })).toBe('failed');
        expect(pageMore({ page: null, more: 'idle' })).toBe('none');
        expect(en(footerLine(1, false, 'none'))).toBe('1 row');
        expect(en(footerLine(1200, false, 'more'))).toBe('1,200 rows, more below');
        expect(en(footerLine(200, false, 'loading'))).toBe('200 rows, loading more…');
        expect(en(footerLine(200, false, 'failed'))).toBe('200 rows. Couldn’t load more.');
        expect(en(footerLine(40, true, 'none'))).toBe('40 rows, more on the next read');
    });

    it('says the first page’s total where the footer counts, and as before without one', () => {
        expect(en(footerLine(100, false, 'more', 240))).toBe('100 of 240 rows, more below');
        expect(en(footerLine(200, false, 'loading', 1_240))).toBe('200 of 1,240 rows, loading more…');
        expect(en(footerLine(200, false, 'failed', 240))).toBe('200 of 240 rows. Couldn’t load more.');
        expect(en(footerLine(40, true, 'none', 90))).toBe('40 of 90 rows, more on the next read');
        // Every row read: the count is the rows.
        expect(en(footerLine(240, false, 'none', 240))).toBe('240 rows');
        expect(en(footerLine(1, false, 'none', 1))).toBe('1 row');
        expect(en(footerLine(1200, false, 'more', undefined))).toBe('1,200 rows, more below');
    });

    it('notes a table on the dataset’s screen', () => {
        const list = TABLE_FIXTURE.list;
        expect(en(tableNote({ list, from: 'live', storedAt: null, error: null }))).toBeNull();
        expect(
            en(
                tableNote({
                    list: { ...list, table: { ...list.table, analytical: true } },
                    from: 'live',
                    storedAt: null,
                    error: null,
                }),
            ),
        ).toBe('Analytical tables open on the web for now.');
        expect(
            en(
                tableNote(
                    { list, from: 'stored', storedAt: Date.UTC(2026, 11, 2, 9, 0), error: error('offline') },
                    'UTC',
                ),
            ),
        ).toBe('Offline. Showing the views as of Dec 2, 9:00 AM.');
        expect(en(tableNote({ list: null, from: 'none', storedAt: null, error: error('not-served') }))).toBe(
            'Views open here once this server serves them.',
        );
    });

    it('reads a scroll as near its end within a screen of it', () => {
        const at = (y: number) => ({
            contentOffset: { y },
            contentSize: { height: 3000 },
            layoutMeasurement: { height: 800 },
        });
        expect(nearEnd(at(3000 - 800 - NEAR_END - 1))).toBe(false);
        expect(nearEnd(at(3000 - 800 - NEAR_END))).toBe(true);
        expect(nearEnd({ ...at(0), contentSize: { height: 0 } })).toBe(false);
    });
});
