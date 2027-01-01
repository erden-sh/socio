import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react';
import type { ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    change,
    columnOf,
    figure,
    formatFigure,
    formatRatio,
    tileCell,
    tileFigure,
    type Better,
} from '@socio/shared/dashboards/blocks';
import { type FigureReasons, tilePartial, tileRecorded, tileSoFar } from '@socio/shared/dashboards/recorded-notes';
import type { ClosedRange } from '@socio/shared/dataset-query/dates';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { BlockState, Mark, useBlockWords, type BlockStatus } from './Block';
import { useNoteWords } from './Recorded';

export interface TileProps {
    label: string;
    /** The query's answer, and the measure column the tile shows. */
    result?: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'window'> &
        Partial<Pick<SpecResult, 'totalsRecorded' | 'windows' | 'today'>> &
        FigureReasons;
    measure: string;
    /** A comparison window's column (`net:previous_year`) and how it reads ("vs previous year"). */
    comparison?: string;
    comparisonLabel?: string;
    /** Show the previous figure after the change ("($1,305,910)"). */
    showPrevious?: boolean;
    /** Which way is good: refunds going down is. */
    better?: Better;
    /** Drawn larger and wider. */
    highlight?: boolean;
    /** A small line of this period, by bucket (the result's rows). */
    spark?: { result: Pick<SpecResult, 'rows'>; measure: string };
    /** A threshold or bound check failed: the pill's word ("Below target") and the line under the value. */
    warning?: { mark: string; line?: string };
    /** The figure holds unverified rows: grayed, with a line saying it's left out of totals. */
    unverified?: boolean | { line: string };
    /** A bound check passed: a "Checked" pill. */
    checked?: boolean;
    /** Why the period is partial ("2 of 31 days"), shown on the sub-line. */
    partialLine?: string;
    /** The days the page says over it: a figure of just those doesn't say them again. */
    above?: ClosedRange;
    /** Says the days of a period that is over, too: nothing else on the page does. */
    days?: boolean;
    /** Which moment the figure is of, when it isn't its dates' ("Now"). */
    asOf?: string;
    /** Instead of the figure: loading, an error, no access, or nothing in the period. */
    state?: BlockStatus;
    /** A small button in its corner (`ExplainButton`). */
    corner?: ReactNode;
}

/**
 * One number tile: the label, the figure large and
 * left-aligned, then one sub-line with an arrow, the change and what it is
 * compared with. The arrow's color says whether the change is good; the
 * change itself stays in text color, and the arrow has a word for screen
 * readers, so the meaning never rests on color.
 */
export function StatTile(props: TileProps) {
    const { t } = useTranslation(['blocks']);
    const said = useNoteWords('recorded');
    if (!useBlockWords()) {
        return null;
    }
    const { result, measure, state } = props;
    const column = result ? columnOf(result, measure) : undefined;
    const value = result ? tileFigure(result, measure) : null;
    const previous = result && props.comparison ? tileFigure(result, props.comparison) : null;
    const against =
        result && props.comparison
            ? change(tileCell(result, measure), tileCell(result, props.comparison), props.better)
            : null;
    const moved = column?.kind === 'percent' && against?.points === null ? null : against;
    const partial = !!result && tilePartial(result, measure);
    const unverified = !!props.unverified;
    const empty = !state && result && value === null;
    const recorded =
        !state && result?.today !== undefined
            ? tileRecorded({ ...result, today: result.today }, measure, props.comparison)
            : {};
    const soFar = !state && result ? tileSoFar(result, measure, props.above, props.days) : undefined;
    const marks: ReactNode[] = [];
    if (!state && partial) {
        marks.push(
            <Mark key="partial" tone="partial">
                {t('blocks:mark.partial')}
            </Mark>,
        );
    }
    if (!state && props.warning) {
        marks.push(
            <Mark key="warning" tone="warning">
                {props.warning.mark}
            </Mark>,
        );
    }
    if (!state && unverified) {
        marks.push(
            <Mark key="unverified" tone="warning">
                {t('blocks:mark.unverified')}
            </Mark>,
        );
    }
    if (!state && props.checked) {
        marks.push(
            <Mark key="checked" tone="passed">
                {t('blocks:mark.checked')}
            </Mark>,
        );
    }
    if (state?.status === 'error') {
        marks.push(
            <Mark key="error" tone="failed">
                {t('blocks:mark.error')}
            </Mark>,
        );
    }
    const Arrow = moved?.direction === 'up' ? ArrowUp : moved?.direction === 'down' ? ArrowDown : ArrowRight;
    return (
        <section
            className="data-block data-tile"
            aria-label={props.label}
            data-highlight={props.highlight || undefined}
            data-unverified={unverified || undefined}
            aria-busy={state?.status === 'loading' || undefined}
        >
            <p className="tile-label">
                <span>{props.label}</span>
                {marks}
            </p>
            {state?.status !== 'loading' && props.corner}
            {state || empty ? (
                <BlockState
                    compact
                    state={
                        state ?? {
                            status: 'empty',
                            message: recorded.none ? said(recorded.none) : t('blocks:tile.empty'),
                        }
                    }
                />
            ) : (
                <>
                    <p className="tile-value">{formatFigure(value, column)}</p>
                    {props.warning?.line ? (
                        <p className="tile-line">{props.warning.line}</p>
                    ) : unverified ? (
                        <p className="tile-line">
                            {typeof props.unverified === 'object'
                                ? props.unverified.line
                                : t('blocks:tile.unverified-line')}
                        </p>
                    ) : (
                        (moved || props.partialLine) && (
                            <p className="tile-line">
                                {props.partialLine && (
                                    <span>
                                        {props.partialLine}
                                        {moved ? ' ·' : ''}
                                    </span>
                                )}
                                {moved && (
                                    <>
                                        <span className="tile-delta" data-tone={moved.tone}>
                                            <Arrow aria-hidden="true" />
                                            <span className="sr-only">
                                                {t('blocks:tile.direction', { context: moved.direction })}
                                            </span>
                                            {column?.kind === 'percent'
                                                ? t('blocks:tile.points', { value: Math.abs(moved.points!) })
                                                : moved.ratio === null
                                                  ? formatFigure(Math.abs(moved.difference), column)
                                                  : formatRatio(Math.abs(moved.ratio)).replace(/^\+/, '')}
                                        </span>
                                        {props.comparisonLabel && <span>{props.comparisonLabel}</span>}
                                        {props.showPrevious && previous !== null && (
                                            <span>({formatFigure(previous, column)})</span>
                                        )}
                                    </>
                                )}
                            </p>
                        )
                    )}
                    {props.asOf && (
                        <p className="tile-line" data-slot="block-dates">
                            {props.asOf}
                        </p>
                    )}
                    {[props.partialLine ? undefined : soFar, recorded.on, recorded.against].map(
                        (note) =>
                            note && (
                                <p key={note.key} className="tile-line" data-slot="tile-recorded">
                                    {said(note)}
                                </p>
                            ),
                    )}
                    {props.spark && (
                        <Sparkline
                            values={props.spark.result.rows.map((row) => figure(row.values[props.spark!.measure]))}
                        />
                    )}
                </>
            )}
        </section>
    );
}

/** A row of tiles; one may be highlighted (wider, larger). */
export function Tiles({ tiles, label }: { tiles: TileProps[]; label: string }) {
    return (
        <div
            className="data-tiles"
            role="group"
            aria-label={label}
            data-highlight={tiles.some((tile) => tile.highlight) || undefined}
        >
            {tiles.map((tile) => (
                <StatTile key={tile.label} {...tile} />
            ))}
        </div>
    );
}

/** This period's line under a tile's figure, with a light wash, ending in a dot. Decorative: the figure says it. */
function Sparkline({ values }: { values: (number | null)[] }) {
    const points = values.flatMap((value, i) => (value === null ? [] : [[i, value] as const]));
    if (points.length < 2) {
        return null;
    }
    const w = 300;
    const h = 36;
    const min = Math.min(...points.map(([, v]) => v));
    const max = Math.max(...points.map(([, v]) => v));
    const x = (i: number) => (i / Math.max(1, values.length - 1)) * (w - 4) + 2;
    const y = (v: number) => h - 3 - ((v - min) / (max - min || 1)) * (h - 6);
    // One line and wash for each run of values: none across a missing bucket.
    const runs: (readonly [number, number])[][] = [[]];
    values.forEach((value, i) => (value === null ? runs.push([]) : runs.at(-1)!.push([i, value])));
    const drawn = runs.filter((run) => run.length > 0);
    const path = (run: (readonly [number, number])[]) =>
        run.map(([i, v], n) => `${n ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const line = drawn.map(path).join('');
    const wash = drawn
        .filter((run) => run.length > 1)
        .map((run) => `${path(run)}L${x(run.at(-1)![0]).toFixed(1)},${h}L${x(run[0]![0]).toFixed(1)},${h}Z`)
        .join('');
    const [lastI, lastV] = points.at(-1)!;
    return (
        <svg className="tile-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
            <path className="spark-wash" d={wash} />
            <path className="spark-line" d={line} vectorEffect="non-scaling-stroke" />
            <circle cx={x(lastI)} cy={y(lastV)} r={2.5} />
        </svg>
    );
}
