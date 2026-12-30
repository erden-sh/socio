import { useTranslation } from '@socio/i18n/react';
import { RecordedZone, useNoteWords } from '@socio/plugin-ui/blocks';
import { formatFigure } from '@socio/shared/dashboards/blocks';
import type { ExplainedFigure, ExplainedRead, ExplainedRecorded } from '@socio/shared/dashboards/explain';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import { daysBetween, notSampledText, recordedDay, type RecordedText } from '@socio/shared/dashboards/recorded-notes';
import { addDays, todayIn } from '@socio/shared/dataset-query/dates';
import { dateTimeFormat } from '@socio/shared/locale';

/** Whether a level's past has a figure. A row may have none on a day that was recorded: nothing was kept for it then. */
export const hasRecorded = ({ recorded, value }: Pick<ExplainedRead, 'recorded' | 'value'>) =>
    !!recorded && 'day' in recorded && value !== null;

/** What the panel says of a recorded level: when it was, or why it wasn't. `split`: what its block's one split is called. */
function useRecordedWords({ range, at, timeZone, recordedZone = timeZone }: ExplainedFigure, split?: string) {
    const { t } = useTranslation(['dashboards', 'blocks']);
    const said = useNoteWords('recorded');
    const today = todayIn(recordedZone, at);
    const reason = ({ key, values }: RecordedText): string => {
        switch (key) {
            case 'with-last':
                return said({ key, values: { ...values, reason: reason(values.reason as RecordedText) } });
            case 'end':
                return t('dashboards:explain.recorded.none-end', { period: values.period as string });
            case 'end-period':
                return t('dashboards:explain.recorded.none-end-period');
            default:
                return said({ key, values });
        }
    };
    return {
        today,
        when: ({ day, takenAt, timeZone: zone }: Extract<ExplainedRecorded, { day: string }>) => ({
            day: recordedDay(day, today),
            // Its day is one of that zone, whatever the workspace's is by now.
            time: dateTimeFormat({ timeStyle: 'short', timeZone: zone }).format(takenAt),
        }),
        why: ({ notSampled }: Extract<ExplainedRecorded, { notSampled: unknown }>, alone: boolean) => {
            const text = notSampledText(notSampled, {
                today,
                ...(split === undefined ? {} : { split }),
                ...(range ? { range: { from: range.from.slice(0, 10), to: range.to.slice(0, 10) } } : {}),
            });
            return alone ? reason(text) : said(text);
        },
    };
}

/** In place of an empty figure: why it wasn't recorded; undefined when that isn't the reason. */
export function useNotRecorded(figure: ExplainedFigure, split?: string): string | undefined {
    const { why } = useRecordedWords(figure, split);
    const missing = figure.reads.find(({ recorded }) => recorded && 'notSampled' in recorded)?.recorded;
    return figure.empty === 'not_sampled' && missing && 'notSampled' in missing ? why(missing, true) : undefined;
}

/** Under a level's past figure: when it was recorded, and the days since that weren't. */
export function RecordedFigure({ figure }: { figure: ExplainedFigure }) {
    const { t } = useTranslation(['dashboards']);
    const { today, when } = useRecordedWords(figure);
    const { reads, range, timeZone, recordedZone, value } = figure;
    const [read] = reads;
    const recorded = reads.length === 1 ? read!.recorded : undefined;
    const end = range?.to.slice(0, 10);
    const gap =
        recorded && 'day' in recorded && value !== null && end !== undefined && recorded.day < end
            ? daysBetween({ from: addDays(recorded.day, 1), to: end }, today)
            : undefined;
    return (
        <>
            {recorded && 'day' in recorded && (
                <div className="explain-recorded">
                    <p>{t('dashboards:explain.recorded.on', { ...when(recorded), version: read!.version })}</p>
                    {gap && <p>{t('dashboards:explain.recorded.gap', gap)}</p>}
                </div>
            )}
            {recordedZone !== undefined && recordedZone !== timeZone && (
                <RecordedZone timeZone={recordedZone} today={today} />
            )}
        </>
    );
}

/** A ratio's part that is a recorded level, in place of its arithmetic, under its name. */
export function RecordedPart({
    figure,
    read,
    split,
}: {
    figure: ExplainedFigure;
    read: ExplainedRead;
    split?: string | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const { when, why } = useRecordedWords(figure, split);
    const { recorded, value, unit, empty } = read;
    return (
        recorded && (
            <p>
                {'day' in recorded
                    ? value === null
                        ? t(`dashboards:explain.empty.${empty ?? 'unknown'}`)
                        : t('dashboards:explain.recorded.part', {
                              ...when(recorded),
                              value: formatFigure(Number(value), unitColumn(unit)),
                          })
                    : why(recorded, false)}
            </p>
        )
    );
}
