import { CircleCheck, CircleDashed, CircleHelp, CircleX } from 'lucide-react';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    formatFigure,
    formatLimit,
    formatMoment,
    formatShare,
    worstStatus,
    type CheckResult,
    type CheckStatus,
    type FigureColumn,
} from '@socio/shared/dashboards/blocks';

import { BlockCard, useBlockWords, type BlockStatus } from './Block';

const ICONS = { pass: CircleCheck, fail: CircleX, unknown: CircleHelp } as const;

/** How long ago `at` was, in whole minutes, hours or days, for "Checked 12 minutes ago". */
function age(at: number, now: number) {
    const minutes = Math.max(0, Math.round((now - at) / 60_000));
    if (minutes < 1) {
        return { context: 'now', count: 0 };
    }
    if (minutes < 60) {
        return { context: 'minutes', count: minutes };
    }
    const hours = Math.round(minutes / 60);
    return hours < 48 ? { context: 'hours', count: hours } : { context: 'days', count: Math.round(hours / 24) };
}

/**
 * The "Data confidence" card: each check with an icon and a
 * hidden word for its state, its two figures and the difference, or why
 * it couldn't run; then the known gaps. `id` is what a status pill links to.
 */
export function ChecksCard({
    checks,
    gaps,
    format,
    title,
    now = Date.now(),
    state,
    id,
}: {
    /** Each with how its own figures read, the dates it covers in words, and what else to say of it, when it has one. */
    checks: ReadonlyArray<CheckResult & { format?: FigureColumn; dates?: string; note?: string }>;
    /** Known gaps: informational counts, already in words. */
    gaps?: readonly string[];
    /** How the compared figures read (a currency's column), for a check without its own. */
    format?: FigureColumn;
    title?: string;
    now?: number;
    state?: BlockStatus;
    id?: string;
}) {
    const { t } = useTranslation(['blocks']);
    if (!useBlockWords()) {
        return null;
    }
    const at = checks.length ? Math.min(...checks.map((check) => check.at)) : null;
    return (
        <BlockCard
            id={id}
            title={title ?? t('blocks:checks.title')}
            description={at === null ? undefined : t('blocks:checks.checked', age(at, now))}
            state={state ?? (checks.length ? undefined : { status: 'empty', message: t('blocks:checks.none') })}
        >
            <ul className="block-checks">
                {checks.map((check) => {
                    const Icon = ICONS[check.status];
                    const show = (value: number | null | undefined) =>
                        value == null ? '—' : formatFigure(value, check.format ?? format);
                    const compared = check.left !== undefined && check.right !== undefined;
                    return (
                        <li key={check.name} data-status={check.status}>
                            <Icon aria-hidden="true" />
                            <div>
                                <p className="check-name">
                                    <span className="sr-only">
                                        {t('blocks:checks.status', { context: check.status })}
                                    </span>
                                    {check.label}
                                </p>
                                {check.dates && <p className="check-figures">{check.dates}</p>}
                                <p className="check-figures">
                                    {check.status === 'unknown' ? (
                                        reasonText(t as unknown as Parameters<typeof reasonText>[0], check)
                                    ) : compared ? (
                                        <Trans
                                            t={t}
                                            i18nKey="blocks:checks.compare"
                                            context={
                                                check.tolerance === undefined
                                                    ? undefined
                                                    : check.status === 'pass'
                                                      ? 'within'
                                                      : 'over'
                                            }
                                            values={{
                                                left: show(check.left),
                                                right: show(check.right),
                                                difference: show(check.difference),
                                                tolerance: show(check.tolerance),
                                            }}
                                            components={{ b: <b /> }}
                                        />
                                    ) : check.newest !== undefined && check.limit !== undefined ? (
                                        <Trans
                                            t={t}
                                            i18nKey="blocks:checks.fresh"
                                            values={{
                                                newest: formatMoment(check.newest),
                                                limit: formatMoment(check.limit),
                                            }}
                                            components={{ b: <b /> }}
                                        />
                                    ) : check.share !== undefined && check.max !== undefined ? (
                                        <Trans
                                            t={t}
                                            i18nKey={check.whole ? 'blocks:checks.share-sum' : 'blocks:checks.share'}
                                            count={check.rows ?? 0}
                                            values={{
                                                share: formatShare(check.share, check.max),
                                                max: formatLimit(check.max),
                                                whole: check.whole
                                                    ? formatFigure(check.whole.value, check.whole.column)
                                                    : '',
                                            }}
                                            components={{ b: <b /> }}
                                        />
                                    ) : (
                                        <Trans
                                            t={t}
                                            i18nKey="blocks:checks.count"
                                            count={check.rows ?? 0}
                                            values={{ unmatched: check.unmatched ?? 0 }}
                                            components={{ b: <b /> }}
                                        />
                                    )}
                                </p>
                                {check.note && <p className="check-note">{check.note}</p>}
                            </div>
                        </li>
                    );
                })}
            </ul>
            {gaps && gaps.length > 0 && (
                <div className="block-gaps">
                    <h4>{t('blocks:checks.gaps')}</h4>
                    <ul>
                        {gaps.map((gap) => (
                            <li key={gap}>{gap}</li>
                        ))}
                    </ul>
                </div>
            )}
        </BlockCard>
    );
}

/**
 * The status pill: the worst state of a set of checks,
 * with its icon and words ("1 check failing"), linking to the checks card.
 */
export function StatusPill({
    checks,
    href,
    otherDates = false,
}: {
    checks: readonly Pick<CheckResult, 'status'>[];
    href?: string;
    /** One of them covers other dates than the ones shown: passing, they say nothing of these. */
    otherDates?: boolean;
}) {
    const { t } = useTranslation(['blocks']);
    if (!useBlockWords()) {
        return null;
    }
    const status: CheckStatus | null = worstStatus(checks);
    // No checks yet is neither passing nor failing.
    const Icon = status ? ICONS[status] : CircleDashed;
    const count = checks.filter((check) => check.status === status).length;
    const text = !status
        ? t('blocks:checks.none')
        : status === 'pass' && otherDates
          ? t('blocks:pill.own-dates')
          : t('blocks:pill.status', { context: status, count });
    const body = (
        <>
            <Icon aria-hidden="true" />
            {text}
        </>
    );
    return href ? (
        <a className="status-pill" data-status={status ?? 'none'} href={href}>
            {body}
        </a>
    ) : (
        <span className="status-pill" data-status={status ?? 'none'}>
            {body}
        </span>
    );
}

/** Why a check couldn't run, in the reader's words; the server's English only from a server that sends no code. */
function reasonText(t: (key: string, options?: Record<string, unknown>) => string, check: CheckResult): string {
    switch (check.reasonCode) {
        case 'no_access':
            return t('blocks:checks.reason_no_access');
        case 'source_unavailable':
            return t('blocks:checks.reason_source_unavailable');
        case 'rate_limited':
            return t('blocks:checks.reason_rate_limited');
        case 'busy':
            return t('blocks:checks.reason_busy');
        case 'query_failed':
            return t('blocks:checks.reason_query_failed');
        case 'nothing_to_check':
            return t('blocks:checks.reason_nothing_to_check');
        case 'no_dates':
            return t('blocks:checks.reason_no_dates');
        case 'mixed_signs':
            return t('blocks:checks.reason_mixed_signs');
        default:
            return check.reason ?? t('blocks:checks.cant-run');
    }
}
