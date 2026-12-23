import { describe, expect, it } from 'vitest';

import type { ViewRow, ViewRowsRequest } from '@socio/shared/dataset-views/contract';
import {
    BOARD_FIXTURE,
    CALENDAR_FIXTURE,
    FIXTURE_CONTEXT,
    GALLERY_FIXTURE,
    LIST_FIXTURE,
    TABLE_FIXTURE,
    UNKNOWN_FIXTURE,
    VIEW_FIXTURES,
} from '@socio/shared/dataset-views/fixtures/index';
import { sameText } from '@socio/shared/dataset-views/format';

import {
    boardView,
    calendarEntries,
    calendarHolds,
    calendarShows,
    calendarRange,
    calendarTitle,
    columnPicker,
    columnValue,
    conditionText,
    editText,
    fieldEditor,
    firstRequest,
    galleryColumns,
    galleryCover,
    galleryNear,
    galleryRowBounds,
    hourName,
    filterDraft,
    filterNode,
    moveTargets,
    openView,
    operatorChoices,
    paletteTone,
    parseEdit,
    phoneCalendarOpening,
    phoneOrder,
    columnMoreOf,
    foldedToRead,
    recordRowOf,
    recordView,
    rowCard,
    type CalendarEntry,
    stepCalendar,
    tableView,
    timedBox,
    timedLanes,
    weekdayName,
    toggledOption,
    withColumnHidden,
    withFieldHidden,
    withPriority,
    withQuery,
} from '../../src/shell/dataset-view';
import { createFixtureViewSource, FIXTURE_REF } from '../../src/sync/fixture-source';
import { en } from '../helpers/words';

// A dataset view on the phone (CB-469), held to the shared contract fixtures
// (CB-451): every fixture opens in the phone's layout with its note,
// the fixture source answers each as its fixture says and computes the same
// rows itself, and the layouts' models keep full parity (every field, every
// board column, every calendar range), with drafts that keep unknown parts.

const format = { timeZone: FIXTURE_CONTEXT.timeZone };
const fixtureRequest = (request: ViewRowsRequest) => request;

describe('every contract fixture on the phone', () => {
    for (const fixture of VIEW_FIXTURES) {
        it(`${fixture.name}: opens as the phone reads it, with the fixture's page`, async () => {
            const source = createFixtureViewSource();
            const list = await source.list(FIXTURE_REF);
            const definition = await source.definition(FIXTURE_REF, fixture.definition.view.id);
            const page = await source.rows(FIXTURE_REF, fixture.definition.view.id, fixtureRequest(fixture.request));
            expect(page).toEqual(fixture.page);
            const opened = openView(list, definition.view, page, definition.skipped);
            expect(opened.layout).toBe(fixture.expect.phone.layout);
            if (fixture.expect.phone.note !== undefined) {
                expect(opened.notes).toContain(fixture.expect.phone.note);
            }
            expect(opened.compact).toEqual(fixture.expect.compact);
            expect(opened.visible).toEqual(fixture.expect.visible);
            expect(opened.titleField).toBe(fixture.expect.titleField);
            // Every page row's every visible field reaches a card: the lead, or the rest once expanded.
            for (const row of page.rows) {
                const card = rowCard(row, opened, page, format);
                const shown = [card.title, ...card.lead.map((f) => f.text), ...card.more.map((f) => f.text)];
                for (const [field, text] of Object.entries(fixture.expect.formatted[row.key] ?? {})) {
                    if (text === '' || field === 'secret') {
                        continue;
                    }
                    expect(
                        shown.some((s) => sameText(s, text)),
                        `${row.key}.${field}`,
                    ).toBe(true);
                }
            }
        });
    }

    it('reads the first page as each fixture does: a table’s and gallery’s size; a list from its top', () => {
        expect(firstRequest(TABLE_FIXTURE.definition.view, 'table', null)).toEqual(TABLE_FIXTURE.request);
        expect(firstRequest(GALLERY_FIXTURE.definition.view, 'gallery', null)).toEqual(GALLERY_FIXTURE.request);
        // Never `around: 'today'` (the web's opening, LIST_FIXTURE.request): the rows before today stay
        // reachable, since the phone has no "earlier" read of the rows `opensAt` skips.
        expect(LIST_FIXTURE.request).toEqual({ schema: 1, around: 'today' });
        expect(firstRequest(LIST_FIXTURE.definition.view, 'list', null)).toEqual({ schema: 1 });
        expect(firstRequest(BOARD_FIXTURE.definition.view, 'board', null)).toEqual(BOARD_FIXTURE.request);
        // A calendar reads its range with as many entries a page as a read takes (the web's: every
        // entry of the days it shows).
        expect(firstRequest(CALENDAR_FIXTURE.definition.view, 'calendar', CALENDAR_FIXTURE.request.range!)).toEqual({
            ...CALENDAR_FIXTURE.request,
            limit: 500,
        });
    });

    for (const fixture of [TABLE_FIXTURE, LIST_FIXTURE, BOARD_FIXTURE, CALENDAR_FIXTURE, GALLERY_FIXTURE]) {
        it(`${fixture.name}: computes the fixture's rows itself once a draft is in play`, async () => {
            const source = createFixtureViewSource();
            const id = fixture.definition.view.id;
            await source.saveDraft(FIXTURE_REF, id, fixture.definition.view, fixture.definition.view.version);
            const page = await source.rows(FIXTURE_REF, id, fixture.request);
            expect(page.draftUsed).toBe(true);
            expect(page.rows.map((row) => row.key)).toEqual(fixture.page.rows.map((row) => row.key));
            expect(page.compact).toEqual(fixture.page.compact);
            if (fixture.page.totals !== undefined) {
                expect(page.totals).toEqual(fixture.page.totals);
            }
            if (fixture.page.groups !== undefined) {
                expect(page.groups?.map((g) => [g.key, g.count, g.folded])).toEqual(
                    fixture.page.groups.map((g) => [g.key, g.count, g.folded]),
                );
            }
        });
    }
});

describe('a stored view’s skipped parts', () => {
    it('says them under the web’s line, worded by their code, never the server’s English', () => {
        const list = { ...TABLE_FIXTURE.list, rights: { ...TABLE_FIXTURE.list.rights, saveShared: true } };
        const skipped = [
            {
                path: '$.query.sort[0]',
                message: 'SERVER-ENGLISH: no segment',
                code: 'no_segment',
                params: { name: 'Q3' },
            },
            { path: '$.fields[2]', message: 'SERVER-ENGLISH: something new', code: 'brand_new' },
            { path: '$.query', message: 'SERVER-ENGLISH: no code' },
        ];
        const notes = openView(list, TABLE_FIXTURE.definition.view, TABLE_FIXTURE.page, skipped).notes.map((note) =>
            en(note),
        );
        expect(notes).toEqual([
            'Parts of this view no longer fit the table and are skipped:',
            'No segment “Q3” in this view’s query.',
            'Not valid here.',
            'Not valid here.',
        ]);
        expect(notes.join(' ')).not.toContain('SERVER-ENGLISH');
        // Someone who can't save the view for everyone isn't told.
        const reader = { ...list, rights: { ...list.rights, saveShared: false } };
        expect(openView(reader, TABLE_FIXTURE.definition.view, TABLE_FIXTURE.page, skipped).notes).toEqual([]);
    });
});

describe('the table', () => {
    it('leads with the priority fields, keeps the title as its sticky column and totals every matching row', async () => {
        const source = createFixtureViewSource();
        const list = await source.list(FIXTURE_REF);
        const page = TABLE_FIXTURE.page;
        const opened = openView(list, TABLE_FIXTURE.definition.view, page);
        const table = tableView(page, opened, format);
        expect(table.sticky?.field).toBe('title');
        expect(table.columns.map((c) => c.field)).toEqual([
            'room',
            'starts_at',
            'amount',
            'done',
            'owner',
            'tags',
            'photo',
        ]);
        expect(table.rows.map((r) => r.first)).toEqual(['Standup', 'Retro', 'Offsite', 'lunch']);
        expect(table.totals?.cells[2]).toBe('Sum $1,149.50');
        expect(table.totals?.cells[4]).toBe('Filled 3');
        expect(phoneOrder(opened)).toEqual(['title', 'room', 'starts_at', 'amount', 'done', 'owner', 'tags', 'photo']);
    });
});

describe('the board', () => {
    const opened = openView(BOARD_FIXTURE.list, BOARD_FIXTURE.definition.view, BOARD_FIXTURE.page);

    it('lists every column in the view’s order, hidden ones too, and swipes between the visible ones', () => {
        const board = boardView(BOARD_FIXTURE.page, opened, format, undefined);
        expect(board.columns.map((c) => [c.key, c.hidden, c.count])).toEqual([
            ['opt_b', false, 0],
            [null, false, 1],
            ['opt_a', true, 1],
            ['opt_c', false, 1],
        ]);
        expect(board.swipeable.map((c) => c.key)).toEqual(['opt_b', null, 'opt_c']);
        // It opens on the first visible column with cards: Room B leads with none.
        expect(board.focus).toBe(1);
        expect(board.cards).toHaveLength(1);
        expect(boardView(BOARD_FIXTURE.page, opened, format, 'opt_b').cards).toEqual([]);
        expect(columnPicker(board).hidden.map((c) => c.label)).toEqual(['Room A']);
        expect(board.columns.find((c) => c.key === 'opt_a')?.total).toBe('Sum $125.50');
    });

    it('focuses any column, a hidden one with its own rows, and moves a card to every column', async () => {
        const roof = boardView(BOARD_FIXTURE.page, opened, format, 'opt_c');
        expect(roof.cards.map((c) => c.key)).toEqual(['"b5"']);
        expect(roof.cards[0]?.lead.map((f) => f.text)).toEqual(['Cam Lee']);
        const source = createFixtureViewSource();
        const hidden = await source.rows(FIXTURE_REF, 'v_board', { schema: 1, group: 'opt_a' });
        const roomA = boardView(BOARD_FIXTURE.page, opened, format, 'opt_a', {
            key: 'opt_a',
            rows: hidden.rows,
            next: null,
        });
        expect(roomA.swipeable.map((c) => c.key)).toEqual(['opt_b', null, 'opt_c', 'opt_a']);
        expect(roomA.cards.map((c) => c.key)).toEqual(['"b1"']);
        expect(moveTargets(roomA, 'opt_a').map((t) => [t.key, t.checked])).toEqual([
            ['opt_b', false],
            [null, false],
            ['opt_a', true],
            ['opt_c', false],
        ]);
        const room = BOARD_FIXTURE.list.fields.find((f) => f.field === 'room')!;
        expect(columnValue(null, room)).toBeNull();
        expect(columnValue('opt_b', room)).toBe('opt_b');
    });

    it('takes a live board’s columns as the server sent them, folded past the first 20, each with its cursor', () => {
        const live = {
            ...BOARD_FIXTURE.page,
            groups: [
                { key: 'opt_c', label: 'Roof', count: 60, next: 'c.roof.50', folded: false },
                { key: null, label: 'No Room', count: 1, next: null, folded: false },
                // Hidden by the view.
                { key: 'opt_a', label: 'Room A', count: 1, next: 'c.opt_a.0', folded: true },
                // Past `VIEW_READ_LIMITS.boardColumns`: folded, not hidden.
                { key: 'opt_z', label: 'Annex', count: 3, next: 'c.opt_z.0', folded: true },
            ],
        };
        const board = boardView(live, opened, format, undefined);
        expect(board.columns.map((c) => [c.key, c.label, c.count, c.hidden, c.folded, c.next])).toEqual([
            ['opt_c', 'Roof', 60, false, false, 'c.roof.50'],
            [null, 'No Room', 1, false, false, null],
            ['opt_a', 'Room A', 1, true, true, null],
            ['opt_z', 'Annex', 3, false, true, null],
        ]);
        expect(board.swipeable.map((c) => c.key)).toEqual(['opt_c', null, 'opt_z']);
        expect(board.cards.map((c) => c.key)).toEqual(['"b5"']);
        // The focused column's next cards come by its own cursor.
        expect(board.more).toBe('c.roof.50');
        const b5 = BOARD_FIXTURE.page.rows.find((row) => row.key === '"b5"')!;
        const b9 = { ...b5, key: '"b9"' };
        const later = boardView(live, opened, format, 'opt_c', { key: 'opt_c', rows: [b5, b9], next: null });
        expect(later.cards.map((c) => c.key)).toEqual(['"b5"', '"b9"']);
        expect(later.more).toBeNull();
        // A folded column has no cards until its own first read, and no cursor before it.
        const annex = boardView(live, opened, format, 'opt_z');
        expect(annex.cards).toEqual([]);
        expect(annex.more).toBeNull();
        // Rows read for another column are never this one's.
        const other = boardView(live, opened, format, 'opt_z', { key: 'opt_c', rows: [b9], next: 'c.roof.100' });
        expect(other.cards).toEqual([]);
        expect(other.more).toBeNull();
        const read = boardView(live, opened, format, 'opt_z', { key: 'opt_z', rows: [b9], next: 'c.opt_z.50' });
        expect(read.cards.map((c) => c.key)).toEqual(['"b9"']);
        expect(read.more).toBe('c.opt_z.50');
        // Move to lists every column, the card's own checked (the sheet leaves it out).
        expect(
            moveTargets(board, 'opt_c')
                .filter((t) => !t.checked)
                .map((t) => t.label),
        ).toEqual(['No Room', 'Room A', 'Annex']);
    });

    it('says a column read short with no cursor to go on, on the first page and on a column’s own reads', () => {
        const b5 = BOARD_FIXTURE.page.rows.find((row) => row.key === '"b5"')!;
        const page = (truncated: boolean, next: string | null) => ({
            ...BOARD_FIXTURE.page,
            truncated,
            groups: [{ key: 'opt_c', label: 'Roof', count: 60, next, folded: false }],
        });
        // The first page: the server stopped short and sent no cursor for the column, 1 card of 60.
        expect(boardView(page(true, null), opened, format, 'opt_c').incomplete).toBe(true);
        expect(boardView(page(false, null), opened, format, 'opt_c').incomplete).toBe(false);
        expect(boardView(page(true, 'c.roof.50'), opened, format, 'opt_c').incomplete).toBe(false);
        // A column's own read (a folded one's first, or a later one): its last answer's `truncated`.
        const read = (truncated: boolean, next: string | null) =>
            boardView(page(false, 'c.roof.50'), opened, format, 'opt_c', {
                key: 'opt_c',
                rows: [b5],
                next,
                truncated,
            }).incomplete;
        expect(read(true, null)).toBe(true);
        expect(read(false, null)).toBe(false);
        expect(read(true, 'c.roof.100')).toBe(false);
    });

    it('shows a hidden column again as a draft that lists every column', () => {
        const board = boardView(BOARD_FIXTURE.page, opened, format, undefined);
        const next = withColumnHidden(BOARD_FIXTURE.definition.view, board, 'opt_a', false);
        expect(next.options.columns).toEqual([
            { value: 'opt_b' },
            { value: null },
            { value: 'opt_a' },
            { value: 'opt_c' },
        ]);
    });
});

describe('the calendar', () => {
    it('opens on the day on a phone, and reads only the visible range of each mode (at most 92 days)', () => {
        expect(phoneCalendarOpening(CALENDAR_FIXTURE.definition.view)).toBe('day');
        expect(calendarRange('day', '2026-11-25')).toEqual({ from: '2026-11-25', to: '2026-11-25' });
        expect(calendarRange('week', '2026-11-25')).toEqual({ from: '2026-11-22', to: '2026-11-28' });
        expect(calendarRange('month', '2026-11-25')).toEqual({ from: '2026-11-01', to: '2026-12-12' });
        expect(calendarRange('agenda', '2026-11-25')).toEqual({ from: '2026-11-25', to: '2026-12-24' });
        expect(stepCalendar('month', '2026-11-25', 1)).toBe('2026-12-01');
        expect(stepCalendar('week', '2026-11-25', -1)).toBe('2026-11-18');
        expect(calendarTitle('week', '2026-11-25')).toBe('Nov 22 – Nov 28');
        expect(calendarTitle('month', '2026-11-25')).toBe('November 2026');
        expect(calendarTitle('day', '2026-11-25')).toBe('Wednesday, Nov 25');
        // In the app's language: a day is a calendar date, never moved by a zone.
        expect(calendarTitle('month', '2026-11-01', 'es-419')).toBe('noviembre de 2026');
        expect(weekdayName('2026-11-25', 'short')).toBe('Wed');
        expect(hourName(13)).toBe('1 PM');
    });

    it('says whether a page holds the days shown, by the range the server read', () => {
        const week = calendarRange('week', '2026-11-25');
        const read = (from: string, to: string, next: string | null = null, truncated = false) => ({
            range: { from, to, dateField: 'starts_at', timeZone: 'UTC' },
            next,
            truncated,
        });
        expect(calendarHolds(read(week.from, week.to), week)).toBe(true);
        expect(calendarHolds(read('2026-11-01', '2026-12-12'), week)).toBe(true);
        // These very days, read short: they're these days' read, paging on.
        expect(calendarHolds(read(week.from, week.to, 'c_2'), week)).toBe(true);
        // A month read short (over 500 entries) may hold none of a later week's: not these days'.
        expect(calendarHolds(read('2026-11-01', '2026-12-12', 'c_2'), week)).toBe(false);
        expect(calendarHolds(read('2026-11-01', '2026-12-12', null, true), week)).toBe(false);
        // The week before, read last: this week's days aren't in it.
        expect(calendarHolds(read('2026-11-15', '2026-11-21'), week)).toBe(false);
        expect(calendarHolds(read('2026-11-23', '2026-11-29'), week)).toBe(false);
        // No range (a server before it): taken as read.
        expect(calendarHolds({ next: null, truncated: false }, week)).toBe(true);
    });

    it('places entries by the answer’s date and end fields, in the viewer’s zone', async () => {
        const source = createFixtureViewSource();
        const page = await source.rows(FIXTURE_REF, 'v_calendar', {
            schema: 1,
            range: calendarRange('week', '2026-11-23'),
        });
        const opened = openView(CALENDAR_FIXTURE.list, CALENDAR_FIXTURE.definition.view, page);
        const entries = calendarEntries(page, opened, format);
        const standup = entries.find((e) => e.card.key === '"b1"')!;
        expect(standup).toMatchObject({
            startDay: '2026-11-23',
            startMinute: 9 * 60,
            endMinute: 9 * 60 + 30,
            multiDay: false,
        });
        expect(entries.map((e) => e.card.key).sort()).toEqual(['"b1"', '"b2"', '"b5"']);
    });
});

describe('a day’s timed entries side by side (timedLanes)', () => {
    const at = (key: string, startMinute: number, endMinute: number) =>
        ({
            card: { key },
            startDay: '2026-11-03',
            endDay: '2026-11-03',
            startMinute,
            endMinute,
        }) as unknown as CalendarEntry;
    const lanes = (entries: CalendarEntry[], min = 0) => Object.fromEntries(timedLanes(entries, min));

    it('gives two entries at the same time a lane each, so neither covers the other', () => {
        expect(lanes([at('a', 600, 660), at('b', 600, 660)])).toEqual({
            a: { lane: 0, lanes: 2 },
            b: { lane: 1, lanes: 2 },
        });
    });

    it('keeps entries that only touch, or come apart, at the full width', () => {
        expect(lanes([at('a', 600, 660), at('b', 660, 720), at('c', 800, 830)])).toEqual({
            a: { lane: 0, lanes: 1 },
            b: { lane: 0, lanes: 1 },
            c: { lane: 0, lanes: 1 },
        });
    });

    it('shares lanes across a chain of overlaps and reuses a lane once it is free', () => {
        // a 9–11, b 9:30–10, c 10:15–12: b's lane is free again for c, a run of two lanes.
        expect(lanes([at('c', 615, 720), at('a', 540, 660), at('b', 570, 600)])).toEqual({
            a: { lane: 0, lanes: 2 },
            b: { lane: 1, lanes: 2 },
            c: { lane: 1, lanes: 2 },
        });
    });

    it('counts the least drawn height: short entries close together still sit side by side', () => {
        expect(lanes([at('a', 600, 605), at('b', 610, 615)])).toEqual({
            a: { lane: 0, lanes: 1 },
            b: { lane: 0, lanes: 1 },
        });
        expect(lanes([at('a', 600, 605), at('b', 610, 615)], 27.5)).toEqual({
            a: { lane: 0, lanes: 2 },
            b: { lane: 1, lanes: 2 },
        });
    });

    it('draws a late entry by its lifted place, so lanes follow what shows', () => {
        // By their minutes 23:40 and 23:55 never meet; drawn 30 minutes tall on a grid ending at
        // midnight, both are lifted to 23:30, so they sit side by side.
        expect(lanes([at('a', 1435, 1440), at('b', 1420, 1425)], 0)).toEqual({
            a: { lane: 0, lanes: 1 },
            b: { lane: 0, lanes: 1 },
        });
        expect(Object.fromEntries(timedLanes([at('a', 1435, 1440), at('b', 1420, 1425)], 30, 1440))).toEqual({
            a: { lane: 0, lanes: 2 },
            b: { lane: 1, lanes: 2 },
        });
    });
});

describe('where a timed entry is drawn (timedBox)', () => {
    const grid = { firstHour: 22, hours: 2, hourHeight: 48, minHeight: 22 };

    it('places an entry by its minutes from the grid’s first hour', () => {
        expect(timedBox({ startMinute: 22 * 60 + 30, endMinute: 23 * 60 + 30 }, grid)).toEqual({ top: 24, height: 48 });
    });

    it('lifts an entry near midnight so it ends with the grid, whole and tappable', () => {
        // 23:55–24:00: 4 points of minutes, drawn 22 tall, ending at the grid's bottom (96).
        expect(timedBox({ startMinute: 23 * 60 + 55, endMinute: 24 * 60 }, grid)).toEqual({ top: 74, height: 22 });
    });

    it('never draws above the grid or taller than it', () => {
        expect(timedBox({ startMinute: 22 * 60, endMinute: 22 * 60 + 1 }, grid)).toEqual({ top: 0, height: 22 });
        expect(timedBox({ startMinute: 21 * 60, endMinute: 24 * 60 }, grid)).toEqual({ top: 0, height: 96 });
    });
});

describe('what a calendar shows for its days (calendarShows)', () => {
    const november = { from: '2026-11-01', to: '2026-12-12' };
    const readFor = (from: string, to: string, next: string | null = null) => ({
        range: { from, to, dateField: 'day', timeZone: 'UTC' },
        next,
        truncated: false,
    });

    it('shows the days a page was read for, and every day for a page with no range', () => {
        expect(calendarShows(readFor('2026-11-01', '2026-12-12'), november, { opening: false, failed: false })).toBe(
            'days',
        );
        expect(calendarShows({ next: null, truncated: false }, november, { opening: false, failed: true })).toBe(
            'days',
        );
    });

    it('says the days are being read while their read is on its way or about to start', () => {
        const before = readFor('2026-10-01', '2026-10-31');
        expect(calendarShows(before, november, { opening: true, failed: false })).toBe('reading');
        expect(calendarShows(before, november, { opening: false, failed: false })).toBe('reading');
        // An error from before the move, its read under way: still reading.
        expect(calendarShows(before, november, { opening: true, failed: true })).toBe('reading');
    });

    it('after a month read short, a failed read of one of its days shows the failure, not an empty day', () => {
        const month = readFor('2026-11-01', '2026-12-12', 'c_2');
        const day = { from: '2026-11-28', to: '2026-11-28' };
        expect(calendarShows(month, day, { opening: false, failed: true })).toBe('unread');
        expect(calendarShows(month, day, { opening: true, failed: false })).toBe('reading');
        // Read whole, the month holds the day: shown from it even when the day's own read failed.
        expect(calendarShows(readFor('2026-11-01', '2026-12-12'), day, { opening: false, failed: true })).toBe('days');
    });

    it('shows only the failure once the move’s read failed, never the other days’ rows as empty days', () => {
        expect(calendarShows(readFor('2026-10-01', '2026-10-31'), november, { opening: false, failed: true })).toBe(
            'unread',
        );
    });
});

describe('the gallery', () => {
    it('reads covers only for the rows near the screen: one screen above, two below', () => {
        // Rows of unequal heights, as laid out: the first 500 tall, the rest 400, 12 apart.
        const measured = new Map<number, { y: number; height: number }>();
        let y = 0;
        for (let row = 0; row < 60; row += 1) {
            const height = row === 0 ? 500 : 400;
            measured.set(row, { y, height });
            y += height + 12;
        }
        const near = (row: number, scrollY: number) =>
            galleryNear(galleryRowBounds(row, measured, 300, 12), scrollY, 800);
        // Row 40 is 16,580 to 16,980 (512 + 39 × 412): shown at 16,100, near from two screens before
        // it (14,980) to a screen after it (17,780), where a first row's height for all would miss it.
        expect(near(40, 16_100)).toBe(true);
        expect(near(40, 15_000)).toBe(true);
        expect(near(40, 14_900)).toBe(false);
        expect(near(40, 17_700)).toBe(true);
        expect(near(40, 17_800)).toBe(false);
        // From the top: rows down to two screens (1,600) below.
        expect([0, 3, 4].map((row) => near(row, 0))).toEqual([true, true, false]);
    });

    it('places a row not laid out yet after the nearest one that was, the rest estimated', () => {
        const measured = new Map([
            [0, { y: 0, height: 500 }],
            [1, { y: 512, height: 380 }],
        ]);
        expect(galleryRowBounds(1, measured, 300, 12)).toEqual({ y: 512, height: 380 });
        expect(galleryRowBounds(2, measured, 300, 12)).toEqual({ y: 904, height: 300 });
        expect(galleryRowBounds(4, measured, 300, 12)).toEqual({ y: 904 + 2 * 312, height: 300 });
        expect(galleryRowBounds(3, new Map(), 300, 12)).toEqual({ y: 936, height: 300 });
    });

    const page = GALLERY_FIXTURE.page;
    const row = (key: string, photo: unknown): ViewRow => ({
        key,
        stamp: null,
        values: { photo } as ViewRow['values'],
    });

    it('covers a card with the cover field’s first image the page names, as the web does', () => {
        expect(galleryCover(row('a', 'f_1'), 'photo', page.files)).toEqual({
            state: 'image',
            fileId: 'f_1',
            file: page.files.f_1,
        });
        // A document before the image doesn't hide it.
        expect(galleryCover(row('b', ['f_2', 'f_1']), 'photo', page.files)).toMatchObject({
            state: 'image',
            fileId: 'f_1',
        });
        expect(galleryCover(row('c', '["f_2","f_1"]'), 'photo', page.files)).toMatchObject({ fileId: 'f_1' });
    });

    it('shows the placeholder for an empty field, a document, a file gone or a type the phone can’t draw', () => {
        const files = { ...page.files, f_svg: { name: 'plan.svg', size: 10, type: 'image/svg+xml', thumb: false } };
        for (const photo of [null, 'f_2', 'f_gone', 'f_svg', []]) {
            expect(galleryCover(row('a', photo), 'photo', files), JSON.stringify(photo)).toEqual({ state: 'missing' });
        }
        // A view without a cover field: the cards have no cover at all.
        expect(galleryCover(row('a', 'f_1'), undefined, page.files)).toEqual({ state: 'none' });
    });

    it('covers every fixture card, and lays them two to a row on a phone', () => {
        const states = page.rows.map((r) =>
            galleryCover(r, GALLERY_FIXTURE.definition.view.options.cardCover, page.files),
        );
        expect(states.map((c) => c.state)).toEqual(
            page.rows.map((r) => (r.values.photo === 'f_1' ? 'image' : 'missing')),
        );
        expect([galleryColumns(390), galleryColumns(600), galleryColumns(1024)]).toEqual([2, 3, 4]);
    });
});

describe('the record sheet and its editing', () => {
    const page = TABLE_FIXTURE.page;
    const opened = openView(TABLE_FIXTURE.list, TABLE_FIXTURE.definition.view, page);

    it('shows every field, the hidden ones under More fields, each with the contract’s edit shape', () => {
        const record = recordView(page.rows[0]!, opened, TABLE_FIXTURE.list.rights, page, format);
        expect(record.title).toBe('Standup');
        expect(record.fields.map((f) => f.field)).toEqual(phoneOrder(opened));
        expect(record.more.map((f) => f.field)).toEqual([
            'id',
            'ends_at',
            'day',
            'share',
            'guests',
            'team',
            'notes',
            'meta',
        ]);
        const editor = (name: string) => [...record.fields, ...record.more].find((f) => f.field === name)!.editor.kind;
        expect([editor('title'), editor('room'), editor('done'), editor('tags'), editor('owner')]).toEqual([
            'text',
            'select',
            'checkbox',
            'multi',
            'person',
        ]);
        expect([editor('id'), editor('meta')]).toEqual(['readonly', 'readonly']);
        const readOnly = recordView(page.rows[0]!, opened, { write: false }, page, format);
        expect(readOnly.fields.every((f) => f.editor.kind === 'readonly')).toBe(true);
    });

    it('parses typed values by kind', () => {
        expect(parseEdit('1,250', { kind: 'number' })).toEqual({ ok: true, value: 1250 });
        expect(parseEdit('x', { kind: 'number' }).ok).toBe(false);
        expect(parseEdit('2026-02-30', { kind: 'date', time: false }).ok).toBe(false);
        expect(parseEdit('2026-12-01', { kind: 'date', time: false })).toEqual({ ok: true, value: '2026-12-01' });
        expect(parseEdit('2026-12-01 15:00', { kind: 'date', time: true })).toEqual({
            ok: true,
            value: '2026-12-01T15:00:00.000Z',
        });
        expect(editText('2026-11-23T14:00:00Z', { kind: 'date', time: true })).toBe('2026-11-23 14:00');
        expect(toggledOption(['t_x'], 't_y')).toEqual(['t_x', 't_y']);
        expect(toggledOption('["t_x","t_y"]', 't_x')).toEqual(['t_y']);
        expect(
            fieldEditor(
                UNKNOWN_FIXTURE.list.fields.find((f) => f.field === 'rating')!,
                { write: true },
            ),
        ).toEqual({
            kind: 'readonly',
        });
    });

    it('saves a cell as compare-and-set: a stale value is a conflict with the current one', async () => {
        const source = createFixtureViewSource();
        expect(await source.editCell(FIXTURE_REF, '"b1"', { field: 'title', from: 'Old', to: 'New' })).toMatchObject({
            outcome: 'conflict',
            conflict: { code: 'cell_conflict', field: 'title', current: 'Standup', row: { key: '"b1"' } },
        });
        const saved = await source.editCell(FIXTURE_REF, '"b1"', { field: 'title', from: 'Standup', to: 'Daily' });
        expect(saved).toMatchObject({ outcome: 'saved', written: { row: { values: { title: 'Daily' } } } });
        const page = await source.rows(FIXTURE_REF, 'v_table', TABLE_FIXTURE.request);
        expect(page.rows[0]?.values.title).toBe('Daily');
        expect(page.rows[0]?.stamp).not.toBe(TABLE_FIXTURE.page.rows[0]?.stamp);
    });
});

describe('the sheets’ drafts', () => {
    it('edits the filter one level deep, with every operator of the kind, and applies it', async () => {
        const view = TABLE_FIXTURE.definition.view;
        const draft = filterDraft(view.query.filter);
        expect(draft).toEqual({
            mode: 'all',
            conditions: [{ field: 'room', op: 'is_not', value: 'opt_b' }],
            nested: false,
        });
        const fields = new Map(TABLE_FIXTURE.list.fields.map((f) => [f.field, f]));
        expect(en(conditionText(draft.conditions[0]!, fields))).toBe('Room is not Room B');
        const room = fields.get('room')!;
        expect(operatorChoices(room).map((o) => o.op)).toEqual([
            'is',
            'is_not',
            'is_any_of',
            'is_none_of',
            'is_empty',
            'is_not_empty',
        ]);
        const next = withQuery(view, {
            filter: filterNode({ mode: 'all', conditions: [{ field: 'room', op: 'is', value: 'opt_b' }] })!,
        });
        const source = createFixtureViewSource();
        await source.saveDraft(FIXTURE_REF, 'v_table', next, view.version);
        const page = await source.rows(FIXTURE_REF, 'v_table', TABLE_FIXTURE.request);
        expect(page.rows.map((r) => r.key)).toEqual(['"b2"']);
        expect((await source.definition(FIXTURE_REF, 'v_table')).draft?.definition.query.filter).toEqual({
            field: 'room',
            op: 'is',
            value: 'opt_b',
        });
        await source.dropDraft(FIXTURE_REF, 'v_table');
        expect((await source.rows(FIXTURE_REF, 'v_table', TABLE_FIXTURE.request)).rows).toHaveLength(4);
    });

    it('keeps the parts this client can’t read when it changes another part', () => {
        const view = UNKNOWN_FIXTURE.definition.view;
        const opened = openView(UNKNOWN_FIXTURE.list, view, null);
        expect(opened.reading.readOnly.filter).toBe(true);
        const next = withFieldHidden(withQuery(view, { sort: [{ field: 'title', dir: 'desc' }] }), 'mood', true);
        expect(next.query.filter).toEqual(view.query.filter);
        expect(next.query.groupBy).toEqual(view.query.groupBy);
        expect((next.query as Record<string, unknown>).pivot).toEqual({ by: 'room' });
        expect(next.options).toEqual(view.options);
        expect((next as Record<string, unknown>).color).toBe('teal');
        expect(next.fields.find((f) => f.field === 'title')).toEqual({ field: 'title', pin: true });
    });

    it('sets "Show first on small screens" as the next priority, and a hidden field drops its priority', () => {
        const view = LIST_FIXTURE.definition.view;
        const first = withPriority(view, 'room', true);
        expect(first.fields.find((f) => f.field === 'room')?.priority).toBe(3);
        const hidden = withFieldHidden(first, 'title', true);
        expect(hidden.fields.find((f) => f.field === 'title')).toEqual({ field: 'title', hidden: true });
        expect(filterDraft({ any: [{ field: 'a', op: 'is_empty' }, { all: [] }] } as never)).toMatchObject({
            mode: 'any',
            nested: true,
        });
        expect(paletteTone('blue')).toBe('sky');
        expect(paletteTone('glitter')).toBe('slate');
    });
});

describe('the record sheet’s row', () => {
    const card = (key: string, title: string): ViewRow => ({ key, stamp: 'g1.1', values: { title } });

    it('keeps a board column’s later card the view read again no longer holds, as last written', () => {
        const rows = [card('"a"', 'A')];
        const written = card('"z"', 'Z, renamed');
        expect(recordRowOf('"a"', rows, null)).toBe(rows[0]);
        // Card 51, edited: the first page read again holds 50 cards, and the sheet stays on it.
        expect(recordRowOf('"z"', rows, written)).toBe(written);
        // As the pages hold it once they do, and never another row's held copy.
        const again = [...rows, card('"z"', 'Z, theirs')];
        expect(recordRowOf('"z"', again, written)).toBe(again[1]);
        expect(recordRowOf('"b"', rows, written)).toBeUndefined();
        expect(recordRowOf(null, rows, written)).toBeUndefined();
    });
});

describe('a column’s own read state', () => {
    it('is the focused column’s alone: another column’s failure or loading leaves it idle', () => {
        const failedWest = { key: 'West', state: 'failed' } as const;
        expect(columnMoreOf(failedWest, 'West')).toBe('failed');
        // Switched to North, read to its end: no "Couldn’t load more cards." and no dead Try again.
        expect(columnMoreOf(failedWest, 'North')).toBe('idle');
        expect(columnMoreOf({ key: null, state: 'loading' }, null)).toBe('loading');
        expect(columnMoreOf({ key: null, state: 'loading' }, undefined)).toBe('idle');
        expect(columnMoreOf(null, 'North')).toBe('idle');
    });
});

describe('a folded column’s own first read', () => {
    const west = { key: 'West', folded: true };
    it('waits while the view is read, and comes once that read ends, a failed refresh included', () => {
        // A refresh shows the stored page and drops the column's cards while it reads: no read yet.
        expect(foldedToRead(west, null, true)).toBeNull();
        // The refresh fails: only `opening` changes, and the column is read then.
        expect(foldedToRead(west, null, false)).toEqual({ key: 'West' });
        expect(foldedToRead(west, { key: 'West' }, false)).toBeNull();
        expect(foldedToRead(west, { key: 'North' }, false)).toEqual({ key: 'West' });
        expect(foldedToRead({ key: 'North', folded: false }, null, false)).toBeNull();
        expect(foldedToRead({ key: null, folded: true }, null, false)).toEqual({ key: null });
        expect(foldedToRead(undefined, null, false)).toBeNull();
    });
});
