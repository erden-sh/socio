import { useRef, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { ViewSummary } from '@socio/shared/dataset-views/contract';

import { DEFAULT_VIEW } from './view-model';

import { cn } from '@/lib/utils';

/**
 * The views of a table as tabs (CB-451): the default view, the
 * shared ones, then the person's own, each marked when the person has a
 * draft of it, and when a connected agent or a socio made it. Left and Right move between them and open the one landed
 * on; Home and End go to the ends.
 */
export function ViewSwitcher({
    views,
    current,
    label,
    onSelect,
}: {
    views: readonly ViewSummary[];
    current: string;
    /** The tab list's accessible name. */
    label: string;
    onSelect: (viewId: string) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const list = useRef<HTMLDivElement>(null);
    const ordered = [
        ...views.filter((v) => v.id === DEFAULT_VIEW),
        ...views.filter((v) => v.id !== DEFAULT_VIEW && v.visibility !== 'personal'),
        ...views.filter((v) => v.id !== DEFAULT_VIEW && v.visibility === 'personal'),
    ];
    const name = (view: ViewSummary) => (view.id === DEFAULT_VIEW ? t('dataspace.views:default-name') : view.name);
    const keyDown = (event: KeyboardEvent) => {
        const at = ordered.findIndex((v) => v.id === current);
        const to =
            event.key === 'ArrowRight'
                ? (at + 1) % ordered.length
                : event.key === 'ArrowLeft'
                  ? (at - 1 + ordered.length) % ordered.length
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? ordered.length - 1
                      : -1;
        if (to < 0 || !ordered[to]) {
            return;
        }
        event.preventDefault();
        onSelect(ordered[to].id);
        list.current?.querySelector<HTMLElement>(`[data-view-id="${CSS.escape(ordered[to].id)}"]`)?.focus();
    };
    return (
        <div
            ref={list}
            role="tablist"
            aria-label={label}
            className="flex flex-wrap items-center gap-1"
            data-slot="view-switcher"
            onKeyDown={keyDown}
        >
            {ordered.map((view, index) => {
                const selected = view.id === current;
                const firstPersonal = view.visibility === 'personal' && ordered[index - 1]?.visibility !== 'personal';
                return (
                    <span key={view.id} className="flex items-center gap-1">
                        {firstPersonal && (
                            <span className="ml-2 text-xs text-muted-foreground" aria-hidden>
                                {t('dataspace.views:yours')}
                            </span>
                        )}
                        <button
                            type="button"
                            role="tab"
                            data-view-id={view.id}
                            aria-selected={selected}
                            tabIndex={selected ? 0 : -1}
                            className={cn(
                                'rounded-md border px-2.5 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                selected ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
                            )}
                            onClick={() => onSelect(view.id)}
                        >
                            {name(view)}
                            {view.visibility === 'personal' && (
                                <span className="sr-only"> {t('dataspace.views:personal-mark')}</span>
                            )}
                            {view.createdVia && <ViaMark kind={view.createdVia.kind} />}
                            {view.hasDraft && (
                                <span className="ml-1" title={t('dataspace.views:draft-mark')} data-part="draft-mark">
                                    <span aria-hidden>•</span>
                                    <span className="sr-only">{t('dataspace.views:draft-mark')}</span>
                                </span>
                            )}
                        </button>
                    </span>
                );
            })}
        </div>
    );
}

/** On a view tab: a connected agent or a socio made the view (`createdVia`). */
function ViaMark({ kind }: { kind: 'agent' | 'socio' }) {
    const { t } = useTranslation(['dataspace.views']);
    const words = kind === 'agent' ? t('dataspace.views:made-by.agent') : t('dataspace.views:made-by.socio');
    return (
        <span
            className="ml-1 rounded border border-current/40 px-1 text-xs"
            title={words}
            data-part="via-mark"
            data-via={kind}
        >
            <span aria-hidden>
                {kind === 'agent' ? t('dataspace.views:made-by.agent-mark') : t('dataspace.views:made-by.socio-mark')}
            </span>
            <span className="sr-only"> {words}</span>
        </span>
    );
}
