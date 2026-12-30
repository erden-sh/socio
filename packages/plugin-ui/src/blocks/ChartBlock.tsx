import { useMemo, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    chartModel,
    chartNote,
    spokenNote,
    formatFigure,
    formatRatio,
    type ChartInput,
    type NoteText,
} from '@socio/shared/dashboards/blocks';
import type { SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { listFormat } from '@socio/shared/locale';

import { BlockCard, Mark, TruncatedNote, useBlockWords, useValueWords, type BlockStatus } from './Block';
import { explainable, ExplainCell, ExplainHead, type ExplainRow } from './ExplainButton';
import { SeriesSwatch } from './patterns';
import { SeriesChart, type TooltipWords } from './SeriesChart';

export interface ChartBlockProps extends ChartInput {
    title: string;
    description?: string;
    /** What the x axis is, for the table's first column and the summary ("Month"). */
    xLabel: string;
    result?: Pick<SpecResult, 'columns' | 'rows' | 'totals' | 'truncated' | 'today' | 'users'>;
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
    const ready = useBlockWords();
    const valueWords = useValueWords(ready);
    const [view, setView] = useState(props.view ?? 'chart');
    const { result, onExplainRow } = props;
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
    const state: BlockStatus | undefined =
        props.state ?? (model && !model.labels.length ? { status: 'empty' } : undefined);
    const format = (value: number) => formatFigure(value, model?.column);
    const words: TooltipWords = {
        total: t('blocks:chart.total'),
        partial: t('blocks:mark.partial'),
        unverified: t('blocks:mark.unverified'),
        versus: (current, previous) => {
            if (!props.comparison) {
                return null;
            }
            const difference = current - previous;
            // A percent moves in points ("+10 pts"), as on tiles and in tables.
            if (model?.column?.kind === 'percent') {
                const sign = difference > 0 ? '+' : difference < 0 ? '−' : '';
                const change = `${sign}${t('blocks:tile.points', { value: Math.abs(difference) * 100 })}`;
                return t('blocks:chart.versus', { change, label: props.comparison.label });
            }
            return previous === 0
                ? null
                : t('blocks:chart.versus', {
                      change: formatRatio(difference / Math.abs(previous)),
                      label: props.comparison.label,
                  });
        },
    };
    const note = model && result ? chartNote(result, props, model) : null;
    /** The note's words, its parts' first. */
    const said = ({ key, values }: NoteText): string => {
        const word = (value: string | number | NoteText) => (typeof value === 'object' ? said(value) : value);
        const filled = Object.entries(values).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.map(word) : word(value),
        ]);
        return String(t(`blocks:chart.${key}` as never, Object.fromEntries(filled) as never));
    };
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
            footer={result?.truncated ? <TruncatedNote shown={result.rows.length} /> : undefined}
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
                                                  model.titles[i]!,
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
                            seriesColumns={props.series.map((s) => s.column)}
                            comparisonColumn={props.comparison?.column}
                            format={format}
                            {...(onExplainRow && result ? { rows: result.rows, onExplainRow } : {})}
                        />
                    )}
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
    seriesColumns,
    comparisonColumn,
    format,
    rows,
    onExplainRow,
}: {
    title: string;
    xLabel: string;
    model: NonNullable<ReturnType<typeof chartModel>>;
    totals: Record<string, unknown> | null;
    seriesColumns: string[];
    comparisonColumn?: string;
    format: (value: number) => string;
    /** The answer's rows, one for each of the model's columns. */
    rows?: readonly SpecRow[];
    onExplainRow?: ExplainRow;
}) {
    const { t } = useTranslation(['blocks']);
    const several = model.series.length > 1;
    const show = (value: number | null | undefined) => (value === null || value === undefined ? '—' : format(value));
    const rowTotal = (i: number) => {
        const present = model.series.map((s) => s.values[i]).filter((v): v is number => v !== null && v !== undefined);
        return present.length ? present.reduce((sum, v) => sum + v, 0) : null;
    };
    const total = (column: string | undefined) =>
        column && totals && typeof totals[column] === 'number' ? (totals[column] as number) : null;
    const seriesTotals = seriesColumns.map(total);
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
                    {model.titles.map((label, i) => (
                        <tr key={i}>
                            <th scope="row">
                                <span className="row-label">
                                    {label}
                                    {model.partial[i] && <Mark tone="partial">{t('blocks:mark.partial')}</Mark>}
                                    {model.unverified[i] && <Mark tone="warning">{t('blocks:mark.unverified')}</Mark>}
                                </span>
                            </th>
                            {model.series.map((s, si) => (
                                <td key={si} data-numeric>
                                    {show(s.values[i])}
                                </td>
                            ))}
                            {model.comparison && <td data-numeric>{show(model.comparison.values[i])}</td>}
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
                            {seriesTotals.map((value, i) => (
                                <td key={i} data-numeric>
                                    {show(value)}
                                </td>
                            ))}
                            {model.comparison && <td data-numeric>{show(total(comparisonColumn))}</td>}
                            {several && (
                                <td data-numeric>
                                    {seriesTotals.every((value) => value !== null)
                                        ? show(seriesTotals.reduce<number>((sum, v) => sum + v!, 0))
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
