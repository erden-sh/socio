import { useCallback, useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { CodingSandboxList as SandboxList, CodingSandboxView } from '@socio/shared/coding/coding-sessions';
import { inertText } from '@socio/shared/text/inert-text';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { plainHover } from '../../lib/plain-button';

import { useSessionState } from './CodingSessionCard';

import { cn } from '@/lib/utils';

/**
 * The coding sandboxes in a socio's Computer panel (CB-239):
 * the viewer's own sessions on this socio (an admin sees everyone's), with
 * status, repository, branch, age and the workspace's disk, and Stop,
 * which ends a session the way `coding_stop` does. Nothing the agent
 * wrote is here: that stays on the person's own session card.
 */

const POLL_MS = 10_000;
const focusRing =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#476ba0] dark:focus-visible:outline-[#80a6df]';
const button = cn(
    'shrink-0 rounded-[6px] border border-[#bac2cd] bg-white px-2.5 py-[5px] text-[#273243] disabled:cursor-default dark:border-[#51555b] dark:bg-card dark:text-[#d2e0f6]',
    plainHover,
    focusRing,
);
const hint = 'text-[11px] text-[#596373] dark:text-[#abb6c8]';

/** A failure the server gave no reason for: its words are looked up at render, once they're in. */
const NO_REASON = Symbol('no reason');

/** "3 min ago", "2 hr, 5 min ago", "4 days ago": how long ago, roughly, in the page's language. */
export function useAgeText() {
    const { t } = useTranslation(['coding.computer']);
    return (from: number, now: number) => {
        const minutes = Math.max(0, Math.floor((now - from) / 60_000));
        if (minutes < 1) {
            return t('coding.computer:just-now');
        }
        if (minutes < 24 * 60) {
            // Whole minutes: the duration leaves the seconds out.
            return t('coding.computer:ago', { time: minutes * 60_000 });
        }
        return t('coding.computer:days-ago', { days: -Math.floor(minutes / (24 * 60)) });
    };
}

/** A sandbox's status: its session's state, in words (coding). */
export function useSandboxStatus() {
    const state = useSessionState();
    return (view: CodingSandboxView) => state(view, view.working);
}

/** The list's words: its own and the shared states' (no route inlines them; on demand). */
const LIST_NAMESPACES = ['coding', 'coding.computer'] as const;

const plain = (value: string, max = 200) => inertText(value, { max, lines: false });

export function CodingSandboxList({ dotId, active }: { dotId: string; active: boolean }) {
    const { t } = useTranslation(['coding.computer']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    // Its words load while the list does: nothing shows until they're in.
    const ready = useOnDemand(LIST_NAMESPACES);
    const ageText = useAgeText();
    // A failure in the reader's words: stable, so `load` keeps its identity.
    const message = useErrorText(['coding', 'github']);
    const sandboxStatus = useSandboxStatus();
    const [list, setList] = useState<SandboxList>();
    const [error, setError] = useState<string | typeof NO_REASON>('');
    const [stopping, setStopping] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const controller = useRef<AbortController | null>(null);
    const load = useCallback(async () => {
        try {
            const next = await api<SandboxList>(
                `/gateway/sandboxes?socio=${encodeURIComponent(dotId)}`,
                'GET',
                undefined,
                controller.current?.signal,
            );
            setList(next);
            setNow(Date.now());
            setError('');
        } catch (cause) {
            if (controller.current?.signal.aborted) {
                return;
            }
            setError(cause instanceof Error ? message(cause, cause.message) || NO_REASON : NO_REASON);
        }
    }, [dotId, message]);
    useEffect(() => {
        if (!active) {
            return;
        }
        controller.current = new AbortController();
        void load();
        const timer = setInterval(() => {
            if (!document.hidden) {
                void load();
            }
        }, POLL_MS);
        return () => {
            controller.current?.abort();
            clearInterval(timer);
        };
    }, [active, load]);
    const stop = async (view: CodingSandboxView) => {
        if (stopping) {
            return;
        }
        setStopping(view.id);
        setError('');
        try {
            await api<CodingSandboxView>(
                `/gateway/sandboxes/${encodeURIComponent(view.id)}/stop`,
                'POST',
                {},
                controller.current?.signal,
            );
            await load();
        } catch (cause) {
            setError(message(cause, latestT.current('coding.computer:stop-failed')));
        } finally {
            setStopping(null);
        }
    };
    if (!ready) {
        return null;
    }
    if (!list) {
        return (
            <p className="mt-2 mb-3" role={error ? 'alert' : 'status'}>
                {error === NO_REASON ? t('coding.computer:load-failed') : error || t('coding.computer:loading')}
            </p>
        );
    }
    return (
        <div className="mt-2" data-slot="coding-sandboxes">
            {error && (
                <p
                    className="mt-2 mb-3 rounded-[5px] bg-[#fff0f0] p-2.5 text-[#a32b32] [overflow-wrap:anywhere] dark:bg-[#2a2323] dark:text-[#ff9894]"
                    role="alert"
                >
                    {error === NO_REASON ? t('coding.computer:load-failed') : error}
                </p>
            )}
            {list.sandboxes.length === 0 ? (
                <p className="mt-2 mb-3">{t('coding.computer:empty')}</p>
            ) : (
                <ul className="my-2 list-none p-0" aria-label={t('coding.computer:list')}>
                    {list.sandboxes.map((view) => (
                        <li
                            key={view.id}
                            className="border-b border-b-border py-2"
                            data-slot="coding-sandbox"
                            data-state={view.state}
                        >
                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                <strong className="min-w-0 [overflow-wrap:anywhere]">{plain(view.repository)}</strong>
                                <span className="text-[12px]">{sandboxStatus(view)}</span>
                            </div>
                            <span className={cn('block font-mono [overflow-wrap:anywhere]', hint)}>
                                {t('coding.computer:branch', { branch: plain(view.branch), base: plain(view.base) })}
                            </span>
                            <span className={cn('block', hint)}>
                                {view.mine
                                    ? t('coding.computer:mine')
                                    : t('coding.computer:for', { name: view.personName })}{' '}
                                · {t('coding.computer:started', { ago: ageText(view.createdAt, now) })} ·{' '}
                                {view.diskBytes === null
                                    ? t('coding.computer:disk-unmeasured')
                                    : t('coding.computer:disk', { size: view.diskBytes })}
                                {view.state === 'ended' && !view.sandbox ? ` · ${t('coding.computer:kept')}` : ''}
                            </span>
                            {view.canStop && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        className={button}
                                        disabled={stopping !== null}
                                        aria-label={t('coding.computer:stop-label', {
                                            repository: plain(view.repository),
                                        })}
                                        onClick={() => void stop(view)}
                                    >
                                        {stopping === view.id
                                            ? t('coding.computer:stopping')
                                            : t('coding.computer:stop')}
                                    </button>
                                    {!view.mine && <span className={hint}>{t('coding.computer:others')}</span>}
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <p className={hint}>
                {t('coding.computer:footer')}
                {list.diskMeasuredAt
                    ? ` ${t('coding.computer:measured', { ago: ageText(list.diskMeasuredAt, now) })}`
                    : ''}
            </p>
        </div>
    );
}
