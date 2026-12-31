import {
    CircleAlert,
    CircleCheck,
    CircleHelp,
    CircleX,
    Clock,
    Info,
    LockKeyhole,
    TriangleAlert,
    type LucideIcon,
} from 'lucide-react';
import { useId, useMemo, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { shownOf, type ValueWords } from '@socio/shared/dashboards/blocks';
import type { SpecResult } from '@socio/shared/dataset-query/result';

import { useInlinedOrOnDemand } from '@/i18n/on-demand';

import './blocks.css';

/** The words every block uses: loaded on demand where a page doesn't inline them. */
export const BLOCK_NAMESPACES = ['blocks', 'charts'] as const;

/** Whether the blocks' words are in; a block renders nothing until they are. */
export const useBlockWords = () => useInlinedOrOnDemand(BLOCK_NAMESPACES);

/** The words for values that have none of their own: none, and yes or no. Empty until the blocks' words are `ready`. */
export function useValueWords(ready: boolean): ValueWords {
    const { t } = useTranslation(['blocks']);
    const none = ready ? t('blocks:value.none') : '';
    const other = ready ? t('blocks:recorded.other-values') : '';
    const checked = ready ? t('blocks:value.checked') : '';
    const unchecked = ready ? t('blocks:value.unchecked') : '';
    const yes = ready ? t('blocks:value.yes') : '';
    const no = ready ? t('blocks:value.no') : '';
    // The same object until a word changes: a chart's labels are kept until then.
    return useMemo(() => ({ none, other, checked, unchecked, yes, no }), [none, other, checked, unchecked, yes, no]);
}

/**
 * A block that has no figures to show: still loading, its query failed,
 * the viewer can't read its source, or the answer is empty.
 */
export type BlockStatus =
    | { status: 'loading' }
    /** `hint`: more about it, for who can change what is asked. */
    | { status: 'error'; message?: string; hint?: string; onRetry?: () => void }
    /** `source`: what they can't read, where the title above doesn't say it. */
    | { status: 'no-access'; source?: string; hint?: string }
    | { status: 'empty'; message?: string };

/** A small pill with an icon and a word: a state is never color alone. */
export type MarkTone = 'partial' | 'warning' | 'failed' | 'passed' | 'unknown';

const MARK_ICONS: Record<MarkTone, LucideIcon> = {
    partial: Clock,
    warning: TriangleAlert,
    failed: CircleX,
    passed: CircleCheck,
    unknown: CircleHelp,
};

export function Mark({ tone, children }: { tone: MarkTone; children: ReactNode }) {
    const Icon = MARK_ICONS[tone];
    return (
        <span className="block-mark" data-tone={tone}>
            <Icon aria-hidden="true" />
            {children}
        </span>
    );
}

/**
 * A block's card: its title, a one-line description, actions on the right
 * (the Chart/Table switch), the body, and an optional footer line. While
 * `state` is set, the body is that state instead of `children`.
 */
export function BlockCard({
    title,
    description,
    actions,
    corner,
    state,
    footer,
    id,
    children,
}: {
    title: string;
    description?: string;
    actions?: ReactNode;
    /** A small button in the corner that stays when there are no figures (`ExplainButton`). */
    corner?: ReactNode;
    state?: BlockStatus;
    footer?: ReactNode;
    id?: string;
    children?: ReactNode;
}) {
    const generated = useId();
    // From the block's id when it has one; never from its title, which needn't be unique or Latin.
    const headingId = `${id ?? generated}-title`;
    return (
        <section
            className="data-block"
            id={id}
            aria-labelledby={headingId}
            aria-busy={state?.status === 'loading' || undefined}
        >
            <header>
                <div>
                    <h3 id={headingId}>{title}</h3>
                    {description && <p className="block-description">{description}</p>}
                </div>
                {(corner || (actions && !state)) && (
                    <div className="block-actions">
                        {/* First, so that while it is hidden the actions stay at the card's edge. */}
                        {state?.status !== 'loading' && corner}
                        {!state && actions}
                    </div>
                )}
            </header>
            <div className="block-body">{state ? <BlockState state={state} /> : children}</div>
            {footer && !state && <footer>{footer}</footer>}
        </section>
    );
}

/** A block's body when it has no figures: one plain sentence, and a way to try again. */
export function BlockState({ state, compact = false }: { state: BlockStatus; compact?: boolean }) {
    const { t } = useTranslation(['blocks']);
    switch (state.status) {
        case 'loading':
            return (
                <div className="block-loading" data-compact={compact || undefined}>
                    <span className="sr-only">{t('blocks:state.loading')}</span>
                    <i />
                    <i />
                    <i />
                </div>
            );
        case 'error':
            return (
                <div className="block-state" data-state="error" role="alert">
                    <p>
                        <CircleAlert aria-hidden="true" />
                        {t('blocks:state.error', { context: compact ? 'figure' : undefined })}
                    </p>
                    <p className="block-state-detail">
                        {state.onRetry && (
                            <button type="button" className="block-link" onClick={state.onRetry}>
                                {t('blocks:state.retry')}
                            </button>
                        )}
                        {state.onRetry && state.message ? ' · ' : ''}
                        {state.message}
                    </p>
                    {state.hint && (
                        <p className="block-state-detail" data-slot="block-error-hint">
                            {state.hint}
                        </p>
                    )}
                </div>
            );
        case 'no-access':
            return (
                <div className="block-state" data-state="no-access">
                    <p>
                        <LockKeyhole aria-hidden="true" />
                        {state.source?.trim()
                            ? t('blocks:state.no-access', { source: state.source })
                            : t('blocks:state.no-access-data')}
                    </p>
                    {state.hint && <p className="block-state-detail">{state.hint}</p>}
                </div>
            );
        case 'empty':
            return (
                <div className="block-state" data-state="empty">
                    <p>
                        <Info aria-hidden="true" />
                        {state.message ?? t('blocks:state.empty')}
                    </p>
                </div>
            );
    }
}

/**
 * What a block's footer says of the rows it doesn't show; undefined when it shows all of them. `total`: with a
 * total in sight, which is of all the groups.
 */
export function useRowsNote(
    ready: boolean,
    result: Pick<SpecResult, 'limited' | 'rows' | 'truncated'> | undefined,
    total: boolean,
) {
    const { t } = useTranslation(['blocks']);
    const shown = result && shownOf(result);
    if (!ready || (!shown && !result?.truncated)) {
        return undefined;
    }
    return (
        <>
            {shown && (
                <p className="block-note" data-slot="block-limited">
                    {total ? t('blocks:state.limited-total', shown) : t('blocks:state.limited', shown)}
                </p>
            )}
            {result!.truncated && <TruncatedNote shown={result!.rows.length} />}
        </>
    );
}

/** A cut-short answer's note: totals still count every row. `of`: how many there are, of a list that says so. */
export function TruncatedNote({ shown, of }: { shown: number; of?: number | undefined }) {
    const { t } = useTranslation(['blocks']);
    return (
        <p className="block-note" data-slot="block-truncated">
            {of === undefined
                ? t('blocks:state.truncated', { count: shown })
                : t('blocks:state.limited', { shown, of })}
        </p>
    );
}
