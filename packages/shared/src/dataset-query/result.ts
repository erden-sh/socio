/**
 * What running a query spec answers (CB-451): typed columns and
 * rows, totals the database computed, and the dates the answer covers.
 * `POST /api/data/specs/run` answers it; blocks and views draw from it.
 */
import { z } from 'zod';

import type { SampleNote } from '../metrics/samples.js';

import type { DateRange } from './dates.js';
import type { FieldKind } from './kinds.js';
import { type DateBucket, filterValue, SPEC_NAME } from './spec.js';

/** One column of a result. */
export interface SpecColumn {
    /** The key in each row's `values`: a field, a grouping, a measure, or `<measure>:<window>`. */
    name: string;
    /** What it holds: a field's kind, `number` for counts and arithmetic. */
    kind: FieldKind;
    /**
     * Where it comes from: a table field (a row of a view), a grouping, the
     * time bucket, a segment, a measure, or `period` (the bucket's place in
     * each window, for windows with a bucket).
     */
    role: 'field' | 'group' | 'time' | 'segment' | 'measure' | 'period';
    /** The field it reads, for fields, groupings and base measures. */
    field?: string;
    /** The measure, for a measure column. */
    measure?: string;
    /** The comparison window's label, for a column of one (`ytd`, `previous_year`, `last_30_day`). */
    window?: string;
    /** The column's window contains today. */
    partial?: boolean;
    /**
     * It is of one day and not of all its window's: a level's, or a ratio's of two levels. Of a comparison, also
     * what has a level on one side alone.
     */
    ofDay?: true;
    /** A currency measure's ISO 4217 code, and whether it is in minor units (cents). */
    currency?: string;
    minorUnits?: boolean;
    /** A balance whose groups add up to its total: a sum or a count, no average. */
    adds?: true;
    /** The choices of a one-of-a-list field, as its settings name them now: the rows hold their ids. */
    options?: readonly { id: string; label: string }[];
}

export type SpecCell = string | number | boolean | null;

/**
 * Why a metric's figure is empty, for a client to say so rather than show a bare dash:
 * - `no_rows`: nothing was counted in these dates. The data may have none, or may have stopped coming.
 * - `no_amounts`: there are rows, and none holds an amount.
 * - `cut_short`: the answer left rows out, and this figure's may be among them.
 * - `no_divisor`: a ratio with nothing to divide by.
 * - `no_dates`: a comparison with no dates to compare with, such as a February 29 a year earlier or a day still to come.
 * - `no_level`: a balance, or a ratio over one, with no row that says what it was.
 * - `not_sampled`: a balance's past, or a ratio over one, that wasn't recorded at the end of these dates.
 *
 * An empty figure without one is empty for a reason the server can't tell.
 */
export const EMPTY_REASONS = [
    'no_rows',
    'no_amounts',
    'cut_short',
    'no_divisor',
    'no_level',
    'no_dates',
    'not_sampled',
] as const;
export type EmptyReason = (typeof EMPTY_REASONS)[number];
/** By column: why each empty metric figure is. */
export type EmptyFigures = Record<string, EmptyReason>;

/** Rows a metric's figure would add up but for their amount, which nobody entered: the figure leaves them out. */
export interface MissingAmounts {
    /** The metric and its measure that lack them: a ratio's are its parts'. */
    metric: string;
    measure: string;
    rows: number;
    /**
     * Only of a block's total: which rows these are. The same text is the same rows of the same state of the data,
     * whatever their number; another says nothing. Without one they can't be listed: a past night's weren't kept.
     */
    question?: string;
    /** Beside it: the table these rows are in, by its name. Whoever has the figure may read that table. */
    table?: string;
    /** Beside it, of a ratio's figure: whether the one it divides lacks them, or the one it divides by. */
    part?: 0 | 1;
}
/** By column: the amounts each metric figure lacks. */
export type MissingFigures = Record<string, MissingAmounts[]>;

/** How many days count of a row's bucket in one window: `days` of its `of`, all of them when nothing cuts it. */
export interface BucketCut {
    /** The comparison window it is of, by label; none for the display window. */
    window?: string;
    days: number;
    of: number;
}

/**
 * By column: of a level's past figure, the day it was recorded when that isn't
 * the last of its dates, or why there is none. One of the last day needs no word.
 */
export type RecordedFigures = Record<string, SampleNote>;

/** One row of a result. */
export interface SpecRow {
    /** A view's row: its key (`rowKey`). */
    key?: string;
    values: Record<string, SpecCell>;
    /** A metric query's: why its empty figures are. */
    empty?: EmptyFigures;
    /** A metric query's: the amounts its figures lack. */
    missing?: MissingFigures;
    /**
     * The row's bucket contains today. For windows with a bucket,
     * the labels of the windows whose bucket in this row does.
     */
    partial?: true | string[];
    /**
     * How many days count of this row's bucket, in each window, when the range (at either end) or today
     * cuts one of them. Beside `partial`, which clients from before it read as "still in progress".
     */
    cut?: BucketCut[];
    /** The row's bucket contains today, and its figures are today's, not of the days so far: levels'. */
    now?: true;
    /** The group holds rows that aren't verified. */
    unverified?: true;
    /** A metric query's: what is to be said of its levels' past figures. */
    recorded?: RecordedFigures;
    /** With a level's past beside an earlier one: the first day of the step this one is compared with. */
    earlierStep?: string;
    /**
     * The other values of its splits, together: those that aren't among the field's
     * choices, or those past the first groups it was asked for (`SpecResult.limited`). The splits' own cells
     * are empty, as they are for the rows without a value: look at this first, or the two are taken for one.
     */
    other?: true;
    /**
     * An `other` row's empty figures that several values have but that can't be added up, such as averages or
     * distinct counts. No `EmptyReason`: a client from before it has no words for a new one.
     */
    cannotAdd?: string[];
    /** A row behind a figure: what it brings to each measure that takes it (`RowBehind.brings`). */
    brings?: Record<string, string | null>;
}

/** A window as the answer covers it: its dates in the spec's zone, and whether it contains today. */
export interface SpecWindow {
    label: string;
    from: string;
    to: string;
    partial: boolean;
}

export interface SpecResult {
    engine: 'sqlite' | 'duckdb';
    /** The step the server chose for a query that says `"bucket": "auto"` (`dashboards/steps.ts`). */
    step?: DateBucket;
    columns: SpecColumn[];
    rows: SpecRow[];
    /**
     * The total row (`totals: true`), computed by the database over the
     * same filters and windows, so it is right even when `rows` is cut
     * short. For a view, `{ count }`; for the rows behind a figure, `{ rows, counted }`. Running values have none.
     */
    totals: Record<string, SpecCell> | null;
    /** Of a list of rows cut short (`FirstRows`): how many there are. */
    listedOf?: number;
    /** A metric query's: why its empty totals are. */
    totalsEmpty?: EmptyFigures;
    /**
     * A metric query's, of its totals that are empty as `no_rows` in a window: the day of the newest row
     * it counts up to the window's end, or null when there is none. Without one, that isn't known.
     */
    newest?: Record<string, string | null>;
    /** A metric query's: the amounts its totals lack. */
    totalsMissing?: MissingFigures;
    /** A metric query's: the metrics whose missing amounts couldn't be counted, so that none are named says nothing. */
    amountsUnchecked?: string[];
    /** A metric query's: `SpecRow.recorded` of its totals. */
    totalsRecorded?: RecordedFigures;
    /** A metric query's: why the groups of a level aren't among the rows, whatever its total is. */
    ungrouped?: RecordedFigures;
    /** The zone whose days a level is recorded by, where it isn't `timeZone`. */
    recordedZone?: string;
    /**
     * The zones the days of its levels' past figures are of, by name: each as it was recorded, the workspace's
     * now too where any is of its days. Only where one isn't: the workspace has changed its zone since.
     */
    recordedIn?: string[];
    /**
     * When its groups' past figures were read, for the days that had more than an hour to go then: a level's
     * whole figure never is, so the groups may not add up to it. `ofPart`: only a ratio uses them.
     */
    recordedEarly?: Array<{ day: string; takenAt: number; timeZone: string; ofPart?: true }>;
    /** Some of its figures are levels' past ones, from their nightly samples: not what they are now. */
    sampled?: true;
    /**
     * With two groupings (the time bucket counts as one), the totals by
     * each one alone: a total column and a total row. Keyed by the
     * grouping's column name.
     */
    subtotals?: Record<string, SpecRow[]>;
    /**
     * Rows left out of totals and derived measures because they aren't
     * verified: how many, and each measure column's sum of them.
     */
    excluded?: { rows: number; value: Record<string, number | null> };
    /** More rows than the caps allowed were left out (totals are still whole). */
    truncated: boolean;
    /** Of the rows behind a figure: the date they are sorted by, and whether all have one value (`BehindAsked`). */
    behind?: { by?: string; same?: true };
    /** Asked for its first groups alone, with more there: how many are shown, and of how many. */
    limited?: { groups: number; of: number };
    /** The spec's zone, and today in it. */
    timeZone: string;
    today: string;
    /** The display window. */
    window?: SpecWindow;
    /** The comparison windows, in order. */
    windows?: SpecWindow[];
    /** The rows read to compute it: wider than the window for running values and comparisons. */
    sourceRange: DateRange;
    /**
     * With a fallback time field (`coalesce`): how many rows in the
     * window took their date from each field, and how many had none.
     */
    coverage?: { fields: Record<string, number>; none: number };
    /** The people that `person` and `people` values name, by id. */
    users?: Record<string, { name: string }>;
    /** When it was computed (ms), and whether this answer came from the cache. */
    at: number;
    cached: boolean;
}

/** The body of `POST /api/data/specs/run`. */
export const specRunBody = z
    .object({
        spec: z.unknown(),
        /** Dashboard parameters' values, substituted before the spec is checked. */
        params: z
            .record(z.string().regex(SPEC_NAME), filterValue)
            .refine((p) => Object.keys(p).length <= 50, 'At most 50 parameters.')
            .optional(),
        /** The viewer's zone, for a spec without one. */
        timeZone: z.string().min(1).max(64).optional(),
        /** Skip the cache. */
        fresh: z.boolean().optional(),
    })
    .strict();
export type SpecRunBody = z.infer<typeof specRunBody>;

/** What a named part of a figure's statement does, in the order they come. */
export type SqlStepName =
    | 'read'
    | 'convert'
    | 'keep'
    | 'group'
    | 'split'
    | 'add_up'
    | 'calendar'
    | 'fill'
    | 'measure'
    | 'result';
