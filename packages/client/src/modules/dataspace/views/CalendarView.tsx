import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { FieldDisplay, ViewRow } from '@socio/shared/dataset-views/contract';
import { dateTimeFormat } from '@socio/shared/locale';

import {
    addDays,
    calendarDays,
    daysBetween,
    entryDays,
    shiftAnchor,
    startOfWeek,
    type CalendarSpan,
    type EntryDays,
} from './layouts';
import { pendingRow, useEntryTitle, type LayoutRows } from './RowParts';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Entries a month's day shows before "more". */
const MONTH_ENTRIES = 3;

const utcDate = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * A calendar view (CB-451, step 10): a month of six weeks or one week, read
 * for the days it shows (`range`, in the viewer's zone), opening at today. An
 * entry spans its date to its end field's, when the view has one. The days are
 * a grid: the arrow keys move a day or a week, Home and End to the week's
 * ends, Page Up and Page Down a month or a week, and Tab reaches the day's
 * entries, each of which opens its row.
 */
export function CalendarView({
    label,
    dateField,
    endField,
    span,
    anchor,
    today,
    timeZone,
    firstDay,
    onNavigate,
    ...props
}: LayoutRows & {
    label: string;
    dateField: FieldDisplay;
    endField?: FieldDisplay;
    span: CalendarSpan;
    /** A day of the month or week shown. */
    anchor: string;
    today: string;
    timeZone: string;
    /** The week's first day, 1 Monday … 7 Sunday. */
    firstDay: number;
    onNavigate: (anchor: string, span: CalendarSpan) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const title = useEntryTitle(props.users, props.files);
    const days = calendarDays(anchor, span, firstDay);
    const [active, setActive] = useState(anchor);
    const focused = days.includes(active) ? active : days.includes(anchor) ? anchor : days[0]!;
    const grid = useRef<HTMLDivElement>(null);
    const moved = useRef(false);
    useEffect(() => {
        if (moved.current) {
            moved.current = false;
            grid.current?.querySelector<HTMLElement>(`[data-day="${focused}"]`)?.focus();
        }
    });
    const entries = props.rows
        .map((row) => ({ row, days: entryDays(row.values, dateField, endField, timeZone) }))
        .filter((e): e is { row: ViewRow; days: EntryDays } => !!e.days);
    const on = (day: string) =>
        entries
            .filter((e) => e.days.start <= day && day <= e.days.end)
            .sort(
                (a, b) =>
                    Number(b.days.end > b.days.start) - Number(a.days.end > a.days.start) ||
                    (a.days.start < b.days.start ? -1 : a.days.start > b.days.start ? 1 : 0) ||
                    (a.days.at ?? 0) - (b.days.at ?? 0),
            );
    const time = dateTimeFormat({ hour: 'numeric', minute: '2-digit', timeZone });
    const long = dateTimeFormat({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const heading =
        span === 'month'
            ? dateTimeFormat({ month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utcDate(anchor))
            : t('dataspace.views:calendar.week-of', {
                  from: dateTimeFormat({ month: 'short', day: 'numeric', timeZone: 'UTC' }).format(utcDate(days[0]!)),
                  to: dateTimeFormat({ month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
                      utcDate(days[6]!),
                  ),
              });
    const go = (day: string) => {
        moved.current = true;
        setActive(day);
        if (!days.includes(day) || (span === 'month' && day.slice(0, 7) !== anchor.slice(0, 7))) {
            onNavigate(day, span);
        }
    };
    const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!(event.target as HTMLElement).dataset.day) {
            return;
        }
        const week = startOfWeek(focused, firstDay);
        const to: Record<string, string | undefined> = {
            ArrowRight: addDays(focused, 1),
            ArrowLeft: addDays(focused, -1),
            ArrowDown: addDays(focused, 7),
            ArrowUp: addDays(focused, -7),
            Home: week,
            End: addDays(week, 6),
            PageDown: span === 'month' ? shiftAnchor(focused, 'month', 1) : addDays(focused, 7),
            PageUp: span === 'month' ? shiftAnchor(focused, 'month', -1) : addDays(focused, -7),
        };
        const day = to[event.key];
        if (day) {
            event.preventDefault();
            go(day);
        }
    };
    const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
    return (
        <div className="grid gap-2" data-slot="view-calendar">
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => onNavigate(today, span)}>
                    {t('dataspace.views:calendar.today')}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t(`dataspace.views:calendar.previous-${span}`)}
                    onClick={() => onNavigate(shiftAnchor(anchor, span, -1), span)}
                >
                    <ChevronLeft />
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t(`dataspace.views:calendar.next-${span}`)}
                    onClick={() => onNavigate(shiftAnchor(anchor, span, 1), span)}
                >
                    <ChevronRight />
                </Button>
                <h3 className="text-sm font-medium" aria-live="polite" data-part="calendar-title">
                    {heading}
                </h3>
                <span className="ms-auto flex gap-1" role="group" aria-label={t('dataspace.views:calendar.range')}>
                    {(['month', 'week'] as const).map((s) => (
                        <Button
                            key={s}
                            type="button"
                            size="sm"
                            variant={s === span ? 'default' : 'outline'}
                            aria-pressed={s === span}
                            onClick={() => onNavigate(anchor, s)}
                        >
                            {t(`dataspace.views:calendar.${s}`)}
                        </Button>
                    ))}
                </span>
            </div>
            <div className="overflow-x-auto">
                <div
                    ref={grid}
                    role="grid"
                    aria-label={`${label}, ${heading}`}
                    aria-busy={props.busy || undefined}
                    className="grid min-w-[42rem] rounded-md border"
                    onKeyDown={keyDown}
                >
                    <div role="row" className="grid grid-cols-7 border-b text-center text-xs text-muted-foreground">
                        {days.slice(0, 7).map((day) => (
                            <div key={day} role="columnheader" className="py-1">
                                <abbr
                                    title={dateTimeFormat({ weekday: 'long', timeZone: 'UTC' }).format(utcDate(day))}
                                    className="no-underline"
                                >
                                    {dateTimeFormat({ weekday: 'short', timeZone: 'UTC' }).format(utcDate(day))}
                                </abbr>
                            </div>
                        ))}
                    </div>
                    {weeks.map((week) => (
                        <div key={week[0]} role="row" className="grid grid-cols-7 border-b last:border-b-0">
                            {week.map((day) => {
                                const list = on(day);
                                const shown = span === 'month' ? list.slice(0, MONTH_ENTRIES) : list;
                                const outside = span === 'month' && day.slice(0, 7) !== anchor.slice(0, 7);
                                return (
                                    <div
                                        key={day}
                                        role="gridcell"
                                        data-day={day}
                                        tabIndex={day === focused ? 0 : -1}
                                        aria-selected={day === focused}
                                        aria-current={day === today ? 'date' : undefined}
                                        onFocus={(event) => event.target === event.currentTarget && setActive(day)}
                                        className={cn(
                                            'flex min-w-0 flex-col gap-1 border-r p-1 outline-none last:border-r-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                                            span === 'month' ? 'min-h-24' : 'min-h-64',
                                            outside && 'bg-muted/30 text-muted-foreground',
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                'ms-auto inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums',
                                                day === today && 'bg-primary text-primary-foreground',
                                            )}
                                        >
                                            <span aria-hidden>{Number(day.slice(8, 10))}</span>
                                            <span className="sr-only">{long.format(utcDate(day))}</span>
                                        </span>
                                        {shown.map(({ row, days: d }) => {
                                            const multi = d.end > d.start;
                                            const starts = d.start === day;
                                            const entryTitle = title(row, props.fields, props.titleField);
                                            return (
                                                <button
                                                    key={row.key}
                                                    type="button"
                                                    tabIndex={day === focused ? 0 : -1}
                                                    data-slot="calendar-entry"
                                                    data-entry={row.key}
                                                    className={cn(
                                                        'block w-full truncate rounded-sm border-l-4 px-1 py-0.5 text-left text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                                                        multi && !starts && 'rounded-l-none',
                                                        multi && d.end !== day && 'rounded-r-none',
                                                        pendingRow(row, props) && 'italic',
                                                    )}
                                                    style={{
                                                        borderLeftColor: multi ? 'var(--chart-3)' : 'var(--chart-1)',
                                                        ...(multi
                                                            ? {
                                                                  backgroundColor:
                                                                      'color-mix(in oklab, var(--chart-3) 18%, transparent)',
                                                              }
                                                            : {}),
                                                    }}
                                                    onClick={() => props.onOpen(row)}
                                                >
                                                    {d.at !== undefined && starts && (
                                                        <span className="me-1 text-muted-foreground tabular-nums">
                                                            {time.format(d.at)}
                                                        </span>
                                                    )}
                                                    {entryTitle}
                                                    {multi && (
                                                        <span className="sr-only">
                                                            {' '}
                                                            {t('dataspace.views:calendar.spans', {
                                                                day: daysBetween(d.start, day) + 1,
                                                                days: daysBetween(d.start, d.end) + 1,
                                                            })}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                        {list.length > shown.length && (
                                            <button
                                                type="button"
                                                tabIndex={day === focused ? 0 : -1}
                                                data-slot="calendar-more"
                                                className="px-1 text-left text-xs text-muted-foreground hover:text-foreground"
                                                onClick={() => onNavigate(day, 'week')}
                                            >
                                                {t('dataspace.views:calendar.more', {
                                                    count: list.length - shown.length,
                                                })}
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
