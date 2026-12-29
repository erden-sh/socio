import { LockKeyhole } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { BlockState, type ExplainAsked } from '@socio/plugin-ui/blocks';
import type { DashboardMetricInfo, DashboardMetricsInfo } from '@socio/shared/dashboards/api';
import { figure as figureOf, formatDays, formatFigure, formatMoment } from '@socio/shared/dashboards/blocks';
import type { DashboardExplainResponse, ExplainedFigure } from '@socio/shared/dashboards/explain';
import { unitColumn } from '@socio/shared/dashboards/explain-lines';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import type { SpecCell } from '@socio/shared/dataset-query/result';
import type { MetricUnit } from '@socio/shared/metrics/units';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { usePeopleNames } from '../dataspace/views/people';

import './explain.css';

import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';

export interface ExplainPanelProps {
    dashboardId: string;
    /** What someone asked about; nothing while the panel is closed. */
    asked: ExplainAsked | undefined;
    info: DashboardMetricsInfo;
    /** The version and settings the page's figures are of. */
    version: number | undefined;
    params: ParamValues | undefined;
    /** The figure the page shows, or undefined when it shows none to compare with. */
    shown: (block: string, metric: string) => number | null | undefined;
    /** The block's figure has changed since. */
    onChanged: (block: string) => void;
    /** Someone saved the dashboard since. */
    onNewer: () => void;
    onClose: () => void;
}

/** Two figures of the same rows; sums of fractions may differ in their last digits by the order they were added in. */
const same = (a: number | null | undefined, b: number | null) =>
    a === b || (typeof a === 'number' && b !== null && Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b)));
const numberOf = (value: SpecCell) => (value === null ? null : Number(value));

/**
 * How a dashboard's figure is worked out: beside the page on a wide screen,
 * over it from below on a narrow one. It asks the server only when opened, and
 * no longer once closed.
 */
export function ExplainPanel(props: ExplainPanelProps) {
    const { asked, onClose } = props;
    const narrow = useIsMobile();
    // What it was about stays while it slides away, and the button gets the focus back.
    const last = useRef<ExplainAsked>(undefined);
    last.current = asked ?? last.current;
    return (
        <Sheet open={!!asked} onOpenChange={(open) => !open && onClose()}>
            <SheetContent
                side={narrow ? 'bottom' : 'right'}
                data-slot="explain-panel"
                className={
                    narrow
                        ? 'max-h-[88dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 outline-none'
                        : 'w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md'
                }
                // The panel, not its close button: a screen reader starts at the title.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    last.current?.from.focus();
                }}
            >
                {last.current && <Explained {...props} asked={last.current} open={!!asked} />}
            </SheetContent>
        </Sheet>
    );
}

type Answer = { response: DashboardExplainResponse; changed: boolean } | { failure: unknown };

function Explained({ asked, open, ...props }: ExplainPanelProps & { asked: ExplainAsked; open: boolean }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const [metric, setMetric] = useState(asked.metrics[0]!);
    const [answer, setAnswer] = useState<Answer>();
    const [tries, setTries] = useState(0);
    const page = useRef(props);
    page.current = props;
    const { dashboardId } = props;
    const { block } = asked;
    useEffect(() => {
        if (!open) {
            return;
        }
        // Closing the panel, leaving the page or choosing another figure ends the request.
        const ended = new AbortController();
        const { version, params, shown, onChanged, onNewer } = page.current;
        setAnswer(undefined);
        const body = { block, metric, ...(params ? { params } : {}) };
        api<DashboardExplainResponse>(
            `/dashboards/${encodeURIComponent(dashboardId)}/explain`,
            'POST',
            body,
            ended.signal,
        ).then(
            (response) => {
                if (ended.signal.aborted) {
                    return;
                }
                const before = shown(block, metric);
                // As the page reads its own, so that the two compare.
                const figure = response.answer.status === 'ok' ? figureOf(response.answer.value) : undefined;
                const newer = version !== undefined && response.version !== version;
                const changed = !newer && before !== undefined && figure !== undefined && !same(before, figure);
                setAnswer({ response, changed });
                if (newer) {
                    onNewer();
                } else if (changed) {
                    onChanged(block);
                }
            },
            (failure: unknown) => !ended.signal.aborted && setAnswer({ failure }),
        );
        return () => ended.abort();
    }, [open, dashboardId, block, metric, tries]);

    // The page knows the words already: they are there while the figure is worked out.
    const known = props.info.names[metric];
    const words: Pick<DashboardMetricInfo, 'label' | 'meaning' | 'unit' | 'ownerUserId'> | undefined =
        (answer && 'response' in answer ? answer.response.metric : undefined) ??
        (known && !('gone' in known) ? known : undefined);
    const owner = words?.ownerUserId;
    const ownerName = usePeopleNames(owner ? [owner] : [], {})[owner ?? '']?.name;
    const result = answer && 'response' in answer ? answer.response.answer : undefined;
    const again = () => setTries((n) => n + 1);
    const basis = words?.unit.unit === 'money' ? words.unit.basis : undefined;
    return (
        <div className="explain">
            <SheetHeader className="p-0 pr-10">
                <SheetTitle className="flex flex-wrap items-center gap-2 text-lg">
                    {words?.label ?? metric}
                    {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
                </SheetTitle>
                <SheetDescription className="sr-only">{t('dashboards:explain.how')}</SheetDescription>
            </SheetHeader>
            {asked.metrics.length > 1 && (
                <div className="explain-choice" role="group" aria-label={t('dashboards:explain.metric')}>
                    {asked.metrics.map((name) => {
                        const one = props.info.names[name];
                        return (
                            <button
                                key={name}
                                type="button"
                                aria-pressed={name === metric}
                                onClick={() => setMetric(name)}
                            >
                                {one && !('gone' in one) ? one.label : name}
                            </button>
                        );
                    })}
                </div>
            )}
            {/* Said when it changes: the figure, or why there is none. */}
            <div aria-live="polite" aria-busy={!answer}>
                {!answer ? (
                    <div className="explain-waiting">
                        <span className="sr-only">{t('dashboards:explain.loading')}</span>
                        <i />
                        <i />
                    </div>
                ) : 'failure' in answer ? (
                    <BlockState
                        compact
                        state={{
                            status: 'error',
                            message: errorText(answer.failure, t('dashboards:explain.error')),
                            onRetry: again,
                        }}
                    />
                ) : result?.status === 'error' ? (
                    <BlockState
                        compact
                        state={{
                            status: 'error',
                            message: errorText(new ApiError(result.message ?? '', 200, result.code), ''),
                            onRetry: again,
                        }}
                    />
                ) : result?.status === 'no_access' ? (
                    <div className="explain-no-access">
                        <p>
                            <LockKeyhole aria-hidden="true" />
                            {t('dashboards:explain.no-access', { source: result.source })}
                        </p>
                        {ownerName && <p>{t('dashboards:explain.ask-owner', { name: ownerName })}</p>}
                    </div>
                ) : (
                    result &&
                    words && (
                        <Figure
                            figure={result}
                            unit={words.unit}
                            changed={answer.changed}
                            shownToo={same(props.shown(block, metric), figureOf(result.value))}
                        />
                    )
                )}
            </div>
            {words?.meaning && <p>{words.meaning}</p>}
            {answer && result?.status !== 'no_access' && ownerName && (
                <dl>
                    <Row label={t('dashboards:explain.owner')}>{ownerName}</Row>
                </dl>
            )}
        </div>
    );
}

/** The figure as its block shows it, the days it is of, and what it lacks. */
function Figure({
    figure,
    unit,
    changed,
    shownToo,
}: {
    figure: ExplainedFigure;
    unit: MetricUnit;
    /** It isn't the one the person clicked. */
    changed: boolean;
    /** The page behind shows it by now; its refresh may take a while, or fail. */
    shownToo: boolean;
}) {
    const { t } = useTranslation(['dashboards']);
    const { range, asOf, missing, empty } = figure;
    const value = numberOf(figure.value);
    const text = formatFigure(value, unitColumn(unit));
    const days = range && formatDays(range.from, range.to);
    const lacks = new Map((missing ?? []).map((one) => [`${one.metric} ${one.measure}`, one.rows]));
    const without = [...lacks.values()].reduce((sum, rows) => sum + rows, 0);
    return (
        <>
            {value === null ? (
                <p className="explain-empty">{t(`dashboards:explain.empty.${empty ?? 'unknown'}`)}</p>
            ) : (
                <p className="explain-figure">{text}</p>
            )}
            {days ? (
                <p className="explain-quiet">{range.partial ? t('dashboards:explain.so-far', { days }) : days}</p>
            ) : (
                asOf && <p className="explain-quiet">{t('dashboards:explain.as-of', { day: formatMoment(asOf) })}</p>
            )}
            {changed && (
                <p className="explain-note">
                    {value === null
                        ? t('dashboards:explain.now-empty')
                        : t(shownToo ? 'dashboards:explain.now-shown' : 'dashboards:explain.now', { value: text })}
                </p>
            )}
            {without > 0 && <p className="explain-note">{t('dashboards:explain.missing', { count: without })}</p>}
            {figure.amountsUnchecked && <p className="explain-note">{t('dashboards:explain.unchecked')}</p>}
        </>
    );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}
