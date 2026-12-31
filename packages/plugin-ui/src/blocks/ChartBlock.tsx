import { useMemo, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    change,
    chartCell,
    chartModel,
    chartNote,
    columnOf,
    spokenNote,
    figure,
    formatFigure,
    formatRatio,
    hasPoints,
    type ChartInput,
    sumOf,
} from '@socio/shared/dashboards/blocks';
import {
    type FigureReasons,
    recordedDay,
    recordedNotes,
    sampledOn,
    saysWhy,
    usesDay,
} from '@socio/shared/dashboards/recorded-notes';
import type { RecordedFigures, SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { listFormat } from '@socio/shared/locale';

import { BlockCard, Mark, useBlockWords, useRowsNote, useValueWords, type BlockStatus } from './Block';
import { explainable, ExplainCell, ExplainHead, type ExplainRow } from './ExplainButton';
import { usePartialMark } from './partial-mark';
import { SeriesSwatch } from './patterns';
import { DatedFigure, RecordedLines, useNoteWords } from './Recorded';
import { SeriesChart, type TooltipWords } from './SeriesChart';

export interface ChartBlockProps extends ChartInput {
    title: string;
    description?: string;
    /** What the x axis is, for the table's first column and the summary ("Month"). */
    xLabel: string;
    result?: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'truncated' | 'today'> &
        Partial<Pick<SpecResult, 'limited' | 'totalsRecorded' | 'users' | 'ungrouped' | 'window' | 'windows'>> &
        FigureReasons;
    /** Bars: stacked (the default) or side by side. */
    stacked?: boolean;
    /** Instead of the chart: loading, an error, no access, or nothing to show. */
    state?: BlockStatus;
    /** Start on the table. */
    view?: 'chart' | 'table';
    corner?: ReactNode;
    /** Asks how one of its columns is worked out; without it, nothing reacts to a click. */
    onExplainRow?: ExplainRow;
    id?: string;
}

export const BarChart = (props: ChartBlockProps) => <ChartBlock kind="bar" {...props} />;
export const LineChart = (props: ChartBlockProps) => <ChartBlock kind="line" {...props} />;

/**
 * A bar or line chart block: a legend whose keys carry each
 * series' pattern, the partial period explained above the chart, and a
 * Chart/Table switch bound to the same result, so every figure is also
 * in a table.
 */
function ChartBlock({ kind, ...props }: ChartBlockProps & { kind: 'bar' | 'line' }) {
    const { t, i18n } = useTranslation(['blocks', 'charts']);
    const partialMark = usePartialMark();
    const ready = useBlockWords();
    const valueWords = useValueWords(ready);
    const [view, setView] = useState(props.view ?? 'chart');
    const { result, onExplainRow } = props;
    const said = useNoteWords('chart');
    const saidRecorded = useNoteWords('recorded');
    /** Its table has a row of totals, and the days beside its figures; a chart has neither. */
    const asTable = view === 'table';
    const hasTotal = asTable && props.series.some(({ column }) => figure(result?.totals?.[column]) !== null);
    const rowsNote = useRowsNote(ready, result, hasTotal);
    // The model's bucket labels are in the reader's locale, so it's rebuilt when that changes.
    const model = useMemo(
        () =>
            result
                ? chartModel(result, {
                      x: props.x,
                      bucket: props.bucket,
                      series: props.series,
                      comparison: props.comparison,
                      words: valueWords,
                  })
                : undefined,
        // oxlint-disable-next-line react/exhaustive-deps -- the labels follow the locale.
        [result, props.x, props.bucket, props.series, props.comparison, valueWords, i18n.language],
    );
    if (!ready) {
        return null;
    }
    const totalled = !result?.rows.length || hasTotal;
    const {
        notes: recorded,
        reasons,
        oneDay,
    } = result && model
        ? recordedNotes(result, {
              columns: [...props.series, ...(props.comparison ? [props.comparison] : [])].map((one) => ({
                  ...one,
                  ...(asTable ? { dated: true } : {}),
              })),
              ...(totalled ? { total: t('blocks:chart.total') } : {}),
              rowName: (_, i) => model.titles[i]!,
              ...(props.bucket ? { bucket: props.bucket } : {}),
              ...(columnOf(result, props.x)?.role === 'group' ? { split: props.xLabel } : {}),
          })
        : { notes: [], reasons: [], oneDay: false };
    /**
     * Without a single point it says why instead of drawing an empty chart, where that is known of its own
     * figures. With a total it stays: its table shows that.
     */
    const bare =
        !!result &&
        !!model &&
        !hasPoints(model) &&
        props.series.every(({ column }) => (result.totals?.[column] ?? null) === null) &&
        saysWhy(
            result,
            props.series.map(({ column }) => column),
        );
    const state: BlockStatus | undefined =
        props.state ??
        (model && (!model.labels.length || bare)
            ? { status: 'empty', ...(reasons.length ? { message: reasons.map(saidRecorded).join(' ') } : {}) }
            : undefined);
    const format = (value: number) => formatFigure(value, model?.column);
    const words: TooltipWords = {
        total: t('blocks:chart.total'),
        partial: partialMark(undefined),
        partialDays: partialMark,
        unverified: t('blocks:mark.unverified'),
        versus: (current, previous) => {
            if (!props.comparison) {
                return null;
            }
            const moved = change(current, previous);
            // A percent moves in points ("+10 pts"), as on tiles and in tables.
            const points = model?.column?.kind === 'percent';
            if (!moved || (points ? moved.points : moved.ratio) === null) {
                return null;
            }
            const sign = moved.difference > 0 ? '+' : moved.difference < 0 ? '−' : '';
            return t('blocks:chart.versus', {
                change: points
                    ? `${sign}${t('blocks:tile.points', { value: Math.abs(moved.points!) })}`
                    : formatRatio(moved.ratio!),
                label: props.comparison.label,
            });
        },
    };
    const note = model && result ? chartNote(result, props, model) : null;
    const noteWords = note ? said(note) : '';
    const spoken = spokenNote(noteWords);
    const values = model ? model.series.flatMap((s) => s.values).filter((v): v is number => v !== null) : [];
    const summary = model
        ? [
              values.length
                  ? t('charts:summary', {
                        context: kind,
                        count: model.labels.length,
                        y: listFormat({ type: 'conjunction' }).format(model.series.map((s) => s.label)),
                        x: props.xLabel,
                        min: format(Math.min(...values)),
                        max: format(Math.max(...values)),
                    })
                  : t('charts:empty', { context: kind, y: model.series[0]?.label ?? '', x: props.xLabel }),
              props.comparison ? t('blocks:chart.compared', { label: props.comparison.label }) : '',
          ]
              .filter(Boolean)
              .join(' ')
        : '';
    const switcher = (
        <div className="block-switch" role="group" aria-label={t('blocks:chart.show-as')}>
            {(['chart', 'table'] as const).map((choice) => (
                <button key={choice} type="button" aria-pressed={view === choice} onClick={() => setView(choice)}>
                    {t('blocks:chart.view', { context: choice })}
                </button>
            ))}
        </div>
    );
    return (
        <BlockCard
            id={props.id}
            title={props.title}
            description={props.description}
            actions={switcher}
            corner={props.corner}
            state={state}
            footer={rowsNote}
        >
            {model && (
                <>
                    {view === 'chart' && (
                        <div className="chart-tools">
                            <ul className="chart-legend" aria-label={t('blocks:chart.legend')}>
                                {model.series.map((s, i) => (
                                    <li key={i}>
                                        <SeriesSwatch slot={i} kind={kind} />
                                        {s.label}
                                    </li>
                                ))}
                                {model.comparison && (
                                    <li>
                                        <SeriesSwatch slot="comparison" kind={kind} />
                                        {model.comparison.label}
                                    </li>
                                )}
                                {model.others && (
                                    <li>
                                        <SeriesSwatch slot="rest" kind={kind} />
                                        {valueWords.other}
                                    </li>
                                )}
                            </ul>
                            {note && (
                                <p className="chart-partial-note">
                                    <span aria-hidden="true">{noteWords.slice(0, -spoken.length)}</span>
                                    {spoken}
                                </p>
                            )}
                        </div>
                    )}
                    {view === 'chart' ? (
                        <SeriesChart
                            model={model}
                            kind={kind}
                            label={props.title}
                            summary={summary}
                            stacked={props.stacked}
                            formatValue={format}
                            formatTick={(value, digits) => formatFigure(value, model.column, 'short', digits)}
                            words={words}
                            {...(onExplainRow && result
                                ? {
                                      explain: {
                                          can: (i: number) => explainable(result.rows[i]),
                                          open: (i: number, series: number | undefined, from: SVGSVGElement) =>
                                              onExplainRow(
                                                  result.rows[i]!,
                                                  model.periods[i]!,
                                                  from,
                                                  series === undefined ? undefined : props.series[series]?.column,
                                              ),
                                          words: {
                                              click: t('blocks:explain.click'),
                                              enter: t('blocks:explain.enter'),
                                              button: t('blocks:explain.title'),
                                              keys: t('blocks:explain.keys'),
                                          },
                                      },
                                  }
                                : {})}
                        />
                    ) : (
                        <ChartTable
                            title={props.title}
                            xLabel={props.xLabel}
                            model={model}
                            totals={result?.totals ?? null}
                            recorded={result?.totalsRecorded}
                            today={result?.today}
                            seriesColumns={props.series.map((s) => s.column)}
                            comparisonColumn={props.comparison?.column}
                            dated={!oneDay}
                            format={format}
                            {...(onExplainRow && result ? { rows: result.rows, onExplainRow } : {})}
                        />
                    )}
                    <RecordedLines notes={recorded} />
                </>
            )}
        </BlockCard>
    );
}

/** The chart's figures as a table: one row per column, a total per series. */
function ChartTable({
    title,
    xLabel,
    model,
    totals,
    recorded,
    today,
    seriesColumns,
    comparisonColumn,
    dated,
    format,
    rows,
    onExplainRow,
}: {
    title: string;
    xLabel: string;
    model: NonNullable<ReturnType<typeof chartModel>>;
    totals: SpecResult['totals'];
    /** `SpecResult.totalsRecorded`, and the answer's day. */
    recorded: RecordedFigures | undefined;
    today: string | undefined;
    seriesColumns: string[];
    comparisonColumn?: string;
    /** Beside its figures, the day each was recorded, where that isn't its period's last. */
    dated: boolean;
    format: (value: number) => string;
    /** The answer's rows, one for each of the model's columns. */
    rows?: readonly SpecRow[];
    onExplainRow?: ExplainRow;
}) {
    const { t } = useTranslation(['blocks']);
    const partialMark = usePartialMark();
    const several = model.series.length > 1;
    const show = (value: number | null | undefined) => (value === null || value === undefined ? '—' : format(value));
    const rowTotal = (i: number) => figure(sumOf(model.series.map((s) => chartCell(s, i))));
    const cellOf = (column: string | undefined) => (column && totals ? totals[column] : null);
    const total = (column: string | undefined) => figure(cellOf(column));
    const seriesTotals = seriesColumns.map(total);
    const totalCell = (column: string | undefined) => {
        const day = dated && column ? sampledOn(recorded, column) : undefined;
        return (
            <DatedFigure
                figure={show(total(column))}
                day={day && recordedDay(day, today ?? day, 'short')}
                uses={!!column && usesDay(recorded, column)}
            />
        );
    };
    return (
        <div className="block-scroll" role="group" aria-label={title} tabIndex={0}>
            <table className="block-table">
                <caption className="sr-only">{title}</caption>
                <thead>
                    <tr>
                        <th scope="col">{xLabel}</th>
                        {model.series.map((s, i) => (
                            <th key={i} scope="col" data-numeric>
                                {s.label}
                            </th>
                        ))}
                        {model.comparison && (
                            <th scope="col" data-numeric>
                                {model.comparison.label}
                            </th>
                        )}
                        {several && (
                            <th scope="col" data-numeric>
                                {t('blocks:chart.total')}
                            </th>
                        )}
                        {onExplainRow && <ExplainHead />}
                    </tr>
                </thead>
                <tbody>
                    {model.periods.map((label, i) => (
                        <tr key={i} data-rest={model.others?.[i] || undefined}>
                            <th scope="row">
                                <span className="row-label">
                                    {label}
                                    {model.partial[i] && <Mark tone="partial">{partialMark(model.cuts?.[i])}</Mark>}
                                    {model.unverified[i] && <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>}
                                </span>
                            </th>
                            {model.series.map((s, si) => (
                                <td key={si} data-numeric>
                                    <DatedFigure
                                        figure={show(s.values[i])}
                                        day={dated ? s.days?.[i] : undefined}
                                        uses={s.uses?.[i]}
                                    />
                                </td>
                            ))}
                            {model.comparison && (
                                <td data-numeric>
                                    <DatedFigure
                                        figure={show(model.comparison.values[i])}
                                        day={dated ? model.comparison.days?.[i] : undefined}
                                        uses={model.comparison.uses?.[i]}
                                    />
                                </td>
                            )}
                            {several && <td data-numeric>{show(rowTotal(i))}</td>}
                            {onExplainRow && (
                                <ExplainCell
                                    {...(explainable(rows?.[i])
                                        ? { label, onOpen: (from) => onExplainRow(rows![i]!, label, from) }
                                        : {})}
                                />
                            )}
                        </tr>
                    ))}
                    {seriesTotals.some((value) => value !== null) && (
                        <tr data-total>
                            <th scope="row">{t('blocks:chart.total')}</th>
                            {seriesColumns.map((column, i) => (
                                <td key={i} data-numeric>
                                    {totalCell(column)}
                                </td>
                            ))}
                            {model.comparison && <td data-numeric>{totalCell(comparisonColumn)}</td>}
                            {several && (
                                <td data-numeric>
                                    {seriesTotals.every((value) => value !== null)
                                        ? show(figure(sumOf(seriesColumns.map(cellOf))))
                                        : '—'}
                                </td>
                            )}
                            {onExplainRow && <ExplainCell />}
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}
