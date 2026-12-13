import { expect, it } from 'vitest';

import {
    allDayOnDay,
    BLOCK_MINUTES,
    eventsOnDay,
    groupTimed,
    MIN_BLOCK_MINUTES,
    timedOnDay,
} from '../../packages/plugin-ui/src/calendar-model';
import type { CalendarEvent, CalendarTime } from '../../packages/plugin-ui/src/types';

// The plugin UI's calendar model (week, month and agenda placement), which
// the planner uses. It was covered by the removed calendar plugin's tests;
// these keep it covered, on a UTC clock.

const DAY = 24 * 60 * 60_000;
const at = (day: string, hour: number, minute = 0) => Date.parse(`${day}T00:00:00Z`) + (hour * 60 + minute) * 60_000;
const dayKey = (utc: number) => new Date(utc).toISOString().slice(0, 10);
const time = {
    dayKey,
    clock: (utc: number) => {
        const date = new Date(utc);
        return { hour: date.getUTCHours(), minute: date.getUTCMinutes() };
    },
} as CalendarTime;

it('places events with an end, all-day and multi-day events', () => {
    const events: CalendarEvent[] = [
        // A point in time, as the planner's posts are.
        { id: 'post', title: 'Post', start: at('2026-11-02', 9), color: 'red' },
        { id: 'meeting', title: 'Meeting', start: at('2026-11-02', 9, 30), end: at('2026-11-02', 12), color: 'blue' },
        { id: 'short', title: 'Short', start: at('2026-11-02', 13), end: at('2026-11-02', 13, 5), color: 'blue' },
        { id: 'late', title: 'Late', start: at('2026-11-02', 23), end: at('2026-11-03', 2), color: 'blue' },
        {
            id: 'fair',
            title: 'Fair',
            start: at('2026-11-03', 0),
            end: at('2026-11-03', 0) + 3 * DAY,
            allDay: true,
            color: 'green',
        },
    ];
    const monday = timedOnDay(events, '2026-11-02', time);
    const span = Object.fromEntries(monday.map((item) => [item.id, item.endMin - item.startMin]));
    expect(span).toEqual({
        post: BLOCK_MINUTES,
        meeting: 150,
        short: MIN_BLOCK_MINUTES,
        late: 60, // clipped at midnight
    });
    // The meeting overlaps the post's block; the short event fits after it.
    expect(groupTimed(monday).map((group) => group.map((item) => item.id))).toEqual([
        ['post', 'short', 'late'],
        ['meeting'],
    ]);
    // All-day: its own row, on each day it covers, never on the timed grid.
    expect(timedOnDay(events, '2026-11-04', time)).toEqual([]);
    for (const day of ['2026-11-03', '2026-11-04', '2026-11-05']) {
        expect(allDayOnDay(events, day, time).map((item) => item.id)).toEqual(['fair']);
    }
    expect(allDayOnDay(events, '2026-11-06', time)).toEqual([]);
    // Month and agenda list a spanning event on each day, all-day first.
    expect(eventsOnDay(events, '2026-11-03', time).map((item) => item.id)).toEqual(['fair', 'late']);
});
