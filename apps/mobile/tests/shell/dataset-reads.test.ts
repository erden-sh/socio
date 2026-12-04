import { describe, expect, it } from 'vitest';

import { TABLE_FIXTURE } from '@socio/shared/dataset-views/fixtures/index';

import {
    footerLine,
    pageMore,
    readErrorCopy,
    storedLine,
    tableNote,
    unavailableCopy,
} from '../../src/shell/dataset-reads';
import { VIEW_MOVED } from '../../src/sync/view-reader';
import { ViewSourceError } from '../../src/sync/view-source';
import { NEAR_END, nearEnd } from '../../src/ui/near-end';

// A dataset view's reads in words (CB-469 step 8): each refusal by its kind and
// code, a view the phone doesn't read rows of yet, the stored copy offline with
// its time, the paging footer, and when a scroll is near the end.

const error = (kind: ViewSourceError['kind'], code: string | null = null) =>
    new ViewSourceError(kind, 'server text', 400, code);

describe('a read in words', () => {
    it('words every kind, the 413s by code, and never the server’s text', () => {
        expect(readErrorCopy(error('not-served'))).toBe(
            'This server doesn’t serve dataset views yet. They open here once it does.',
        );
        expect(readErrorCopy(error('gone'))).toBe(
            'This view was deleted, or you no longer have access to its dataset.',
        );
        expect(readErrorCopy(error('too-large', 'dataspace.view_row_too_large'))).toMatch(/^A row in this view/);
        expect(readErrorCopy(error('too-large', 'dataspace.view_index_incomplete'))).toMatch(/shorter field/);
        expect(readErrorCopy(error('too-large', 'dataspace.view_key_too_long'))).toMatch(/keys too long/);
        expect(readErrorCopy(error('refused'))).toBe('You can’t read this table.');
        expect(readErrorCopy(error('cursor-stale', 'cursor_stale'))).toBe(
            'This view changed while you scrolled. Pull to read it again.',
        );
        expect(readErrorCopy(error('cursor-stale', VIEW_MOVED))).toBe(
            'This view changed while it was being read. Pull to read it again.',
        );
        expect(readErrorCopy(null)).toBe('Couldn’t reach the server. Pull to try again.');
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
            expect(readErrorCopy(error(kind))).not.toContain('server text');
        }
    });

    it('says what the phone doesn’t open yet', () => {
        expect(unavailableCopy('analytical', 'table')).toEqual({
            headline: 'Not on the phone yet',
            line: 'Analytical tables open on the web for now.',
        });
        expect(unavailableCopy('layout', 'board').line).toBe(
            'A board view opens here once this server reads it. Open it on the web for now.',
        );
    });

    it('labels a stored copy with its time only when the server couldn’t refresh it', () => {
        const at = Date.UTC(2026, 11, 2, 15, 4);
        const read = { from: 'stored' as const, storedAt: at, opening: false, error: error('offline') };
        expect(storedLine(read, 'UTC')).toBe('Offline. Showing this view as of Dec 2, 3:04 PM.');
        expect(storedLine({ ...read, error: error('failed') }, 'UTC')).toBe(
            'Couldn’t read this view. Pull to try again. Showing this view as of Dec 2, 3:04 PM.',
        );
        expect(storedLine({ ...read, opening: true }, 'UTC')).toBeNull();
        expect(storedLine({ ...read, from: 'live' }, 'UTC')).toBeNull();
    });

    it('says the next page in the footer', () => {
        const page = { ...TABLE_FIXTURE.page, next: 'c' };
        expect(pageMore({ page, more: 'idle' })).toBe('more');
        expect(pageMore({ page: { ...page, next: null }, more: 'idle' })).toBe('none');
        expect(pageMore({ page, more: 'failed' })).toBe('failed');
        expect(pageMore({ page: null, more: 'idle' })).toBe('none');
        expect(footerLine(1, false, 'none')).toBe('1 row');
        expect(footerLine(1200, false, 'more')).toBe('1,200 rows, more below');
        expect(footerLine(200, false, 'loading')).toBe('200 rows, loading more…');
        expect(footerLine(200, false, 'failed')).toBe('200 rows. Couldn’t load more.');
        expect(footerLine(40, true, 'none')).toBe('40 rows, more on the next read');
    });

    it('notes a table on the dataset’s screen', () => {
        const list = TABLE_FIXTURE.list;
        expect(tableNote({ list, from: 'live', storedAt: null, error: null })).toBeNull();
        expect(
            tableNote({
                list: { ...list, table: { ...list.table, analytical: true } },
                from: 'live',
                storedAt: null,
                error: null,
            }),
        ).toBe('Analytical tables open on the web for now.');
        expect(
            tableNote({ list, from: 'stored', storedAt: Date.UTC(2026, 11, 2, 9, 0), error: error('offline') }, 'UTC'),
        ).toBe('Offline. Showing the views as of Dec 2, 9:00 AM.');
        expect(tableNote({ list: null, from: 'none', storedAt: null, error: error('not-served') })).toBe(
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
