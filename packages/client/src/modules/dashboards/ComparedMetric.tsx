import { useTranslation } from '@socio/i18n/react';
import { useNoteWords } from '@socio/plugin-ui/blocks';
import type { BlockAnswer, DashboardMetricInfo } from '@socio/shared/dashboards/api';
import { change, formatDays, formatFigure, tileFigure } from '@socio/shared/dashboards/blocks';
import type { ComparedFigure, VersionComparison } from '@socio/shared/dashboards/newer-version';
import { tileRecorded } from '@socio/shared/dashboards/recorded-notes';

import { useErrorText } from '../../i18n/error-text';

import { useFilterWords, VersionChanges } from './VersionChanges';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';

export type Compared = VersionComparison | { failure: unknown } | undefined;
export const isCompared = (compared: Compared): compared is VersionComparison => !!compared && 'figures' in compared;

/** One metric's two versions: whether to move, both figures, and what they count differently. */
export function ComparedMetric({
    info,
    compared,
    titleOf,
    ticked,
    disabled,
    busy,
    onTick,
    onKeep,
    onRetry,
}: {
    info: DashboardMetricInfo;
    /** Undefined while it is worked out. */
    compared: Compared;
    titleOf: (block: string) => string;
    ticked: boolean;
    /** It can't be moved. */
    disabled: boolean;
    busy: boolean;
    onTick: (ticked: boolean) => void;
    /** Whether they keep the version it has over the `newer` one they see here, or take that back. */
    onKeep: (keep: boolean, newer: number) => void;
    onRetry: () => void;
}) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const errorText = useErrorText(['dashboards']);
    const { version, label } = info;
    const kept = !!info.newer?.kept;
    const newer = isCompared(compared) ? compared.to.version : info.newer!.version;
    return (
        <section aria-label={label} className="grid gap-4 rounded-2xl border bg-card p-5 [overflow-wrap:anywhere]">
            <h2 className="text-base font-semibold">{label}</h2>
            {!compared ? (
                <Skeleton className="h-32" />
            ) : !isCompared(compared) ? (
                <div role="alert" className="grid justify-items-start gap-2">
                    <p className="text-destructive">{errorText(compared.failure, t('dashboards.newer:error'))}</p>
                    <Button variant="outline" className="max-[700px]:min-h-11" onClick={onRetry}>
                        {t('dashboards:page.retry')}
                    </Button>
                </div>
            ) : (
                <>
                    <Figures compared={compared} titleOf={titleOf} />
                    {compared.unsteady && (
                        <div className="grid justify-items-start gap-2">
                            <p>{t('dashboards.newer:unsteady')}</p>
                            <Button variant="outline" className="max-[700px]:min-h-11" onClick={onRetry}>
                                {t('dashboards.newer:again')}
                            </Button>
                        </div>
                    )}
                    <div className="grid gap-2">
                        <h3 className="font-medium">{t('dashboards.newer:changes', { version: newer })}</h3>
                        {compared.changes ? (
                            <VersionChanges changes={compared.changes} />
                        ) : (
                            <p>{t('dashboards.newer:changes-hidden', { version })}</p>
                        )}
                    </div>
                    {compared.ratios.map((ratio) => (
                        <p key={ratio.metric} className="text-muted-foreground">
                            {t('dashboards.newer:ratio', { ratio: ratio.label, version: ratio.uses, label })}
                        </p>
                    ))}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                        <p role="status" className="w-full empty:hidden">
                            {kept && t('dashboards.newer:kept', { version, next: newer + 1 })}
                        </p>
                        {/* oxlint-disable-next-line jsx-a11y/label-has-associated-control -- Checkbox renders its button inside */}
                        <label className="flex min-h-11 items-center gap-2 font-medium">
                            <Checkbox
                                checked={ticked}
                                disabled={disabled}
                                onCheckedChange={(is) => onTick(is === true)}
                                aria-label={t('dashboards.newer:move-of', { version: newer, label })}
                            />
                            {t('dashboards.newer:move', { version: newer })}
                        </label>
                        <Button
                            variant="outline"
                            size="sm"
                            className="max-[700px]:min-h-11"
                            aria-label={
                                kept
                                    ? t('dashboards.newer:undo-of', { label })
                                    : t('dashboards.newer:keep-of', { version, label })
                            }
                            disabled={busy}
                            onClick={() => onKeep(!kept, newer)}
                        >
                            {kept ? t('dashboards.newer:undo') : t('dashboards.newer:keep', { version })}
                        </Button>
                    </div>
                </>
            )}
        </section>
    );
}

const resultOf = (answer: BlockAnswer) => (answer.status === 'ok' ? answer.result : undefined);

function Figures({ compared, titleOf }: { compared: VersionComparison; titleOf: (block: string) => string }) {
    const { t } = useTranslation(['dashboards.newer']);
    const { metric, from, to, figures, more, unsteady } = compared;
    return (
        <div className="grid gap-2">
            <table className="compared">
                <thead>
                    <tr>
                        <th scope="col">
                            <span className="sr-only">{t('dashboards.newer:dates')}</span>
                        </th>
                        <th scope="col">{t('dashboards.newer:version', { version: from.version })}</th>
                        <th scope="col">{t('dashboards.newer:version', { version: to.version })}</th>
                        <th scope="col">{t('dashboards.newer:difference')}</th>
                    </tr>
                </thead>
                <tbody>
                    {figures.map((figure) => (
                        <FigureRow
                            key={figure.blocks.map(({ block, detail }) => `${block} ${detail ?? ''}`).join()}
                            {...{ figure, metric, titleOf }}
                            versions={[from.version, to.version]}
                            unsteady={!!unsteady}
                        />
                    ))}
                </tbody>
            </table>
            {more > 0 && <p className="text-muted-foreground">{t('dashboards.newer:more', { count: more })}</p>}
        </div>
    );
}

function FigureRow({
    figure: { blocks, filter, from, to },
    metric,
    versions,
    unsteady,
    titleOf,
}: {
    figure: ComparedFigure;
    metric: string;
    versions: [number, number];
    unsteady: boolean;
    titleOf: (block: string) => string;
}) {
    const { t } = useTranslation(['dashboards.newer']);
    const note = useNoteWords('recorded');
    const said = useFilterWords();
    const only = filter && said?.(filter);
    const [old, next] = [resultOf(from), resultOf(to)];
    const range = (next ?? old)?.window;
    const columnOf = (result: typeof old) => result?.columns.find(({ name }) => name === metric);
    const [was, is] = [old, next].map((result) => (result ? tileFigure(result, metric) : null)) as [
        number | null,
        number | null,
    ];
    const text = (answer: BlockAnswer, value: number | null) => {
        const result = resultOf(answer);
        if (!result) {
            return t(answer.status === 'no_access' ? 'dashboards.newer:no-access' : 'dashboards.newer:failed');
        }
        return value === null ? '–' : formatFigure(value, columnOf(result));
    };
    /** Why there is none, and of which day a recorded one is: under the figures, which have no room for it. */
    const notes = [old, next].flatMap((result, i) => {
        if (result?.today === undefined) {
            return [];
        }
        const { none, on } = tileRecorded({ ...result, today: result.today }, metric, undefined);
        const said = none ?? on;
        return said ? [{ version: versions[i]!, note: note(said) }] : [];
    });
    const [unitOld, unit] = [columnOf(old), columnOf(next)];
    // Dollars from euros, cents from dollars, or a share from an amount, is no difference.
    const alike =
        unitOld?.kind === unit?.kind &&
        unitOld?.currency === unit?.currency &&
        !!unitOld?.minorUnits === !!unit?.minorUnits;
    const moved = unsteady || !alike ? null : change(is, was);
    const amount = moved && Math.abs(moved.difference);
    const sign = !moved?.difference ? '' : moved.difference > 0 ? '+' : '−';
    return (
        <tr>
            <th scope="row">
                <span>{range ? formatDays(range.from, range.to) : t('dashboards.newer:now')}</span>
                {only !== undefined && (
                    <span className="compared-quiet">{t('dashboards.newer:filter', { filter: only })}</span>
                )}
                <span className="compared-quiet">
                    {t('dashboards.newer:blocks', {
                        names: blocks.map(({ block, detail }) =>
                            detail ? t('dashboards.newer:detail', { title: titleOf(block) }) : titleOf(block),
                        ),
                    })}
                </span>
                {notes.map(({ version, note: words }) => (
                    <span key={version} className="compared-quiet">
                        {t('dashboards.newer:note', { version, note: words })}
                    </span>
                ))}
            </th>
            <td data-label={t('dashboards.newer:version', { version: versions[0] })}>{text(from, was)}</td>
            <td data-label={t('dashboards.newer:version', { version: versions[1] })}>{text(to, is)}</td>
            <td data-label={t('dashboards.newer:difference')}>
                {amount === null
                    ? '–'
                    : amount === 0
                      ? t('dashboards.newer:same')
                      : unit?.kind === 'percent'
                        ? t('dashboards.newer:points', { sign, value: amount * 100 })
                        : `${sign}${formatFigure(amount, unit)}`}
            </td>
        </tr>
    );
}
