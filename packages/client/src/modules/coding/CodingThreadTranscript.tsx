import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { CodingThreadEventView, CodingThreadEventsPage } from '@socio/shared/coding/coding-sessions';
import { inertText } from '@socio/shared/text/inert-text';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/**
 * The live transcript of a coding session's thread (CB-326 step 4): the
 * host's `ProviderAdapterV2Event` rows, paged by `ordinal`, shown as a
 * work-log of past-tense lines (T3 Code). While the session runs, the person
 * can interrupt the turn, steer it, roll it back to a turn (checkpoint), or
 * fork from one — controls that map to the host command op the supervisor
 * forwards to the provider adapter. Approvals are Socio's approval cards
 * (CodingRuntimeCard, on main), not here. Color follows the coding module's
 * tone (indigo). Everything the agent wrote is shown as plain text, never
 * Markdown or links.
 */

/** How often a live transcript asks for new events while the session runs. */
const POLL_MS = 2_000;
/** The most events kept in the view (older ones drop off the top). */
const MAX_EVENTS = 500;

const inert = (value: string, max = 2_000) => inertText(value, { max });

/**
 * A one-line past-tense label for an event kind (T3 Code work-log), in the
 * page's language; what the agent wrote, a status or a command stays as it is.
 */
function useEventLabel() {
    const { t } = useTranslation(['coding.session']);
    return (kind: string, payload: string): { label: string; detail: string | null } => {
        switch (kind) {
            case 'provider_session.updated':
                return { label: t('coding.session:event.session'), detail: null };
            case 'provider_thread.updated':
                return { label: t('coding.session:event.thread'), detail: null };
            case 'provider_turn.updated': {
                let detail: string | null = null;
                try {
                    const turn = JSON.parse(payload).providerTurn as { status?: string } | undefined;
                    detail = turn?.status ? t('coding.session:event.turn-status', { status: turn.status }) : null;
                } catch {
                    /* keep null */
                }
                return { label: t('coding.session:event.turn'), detail };
            }
            case 'node.updated':
                return { label: t('coding.session:event.node'), detail: null };
            case 'subagent.updated':
                return { label: t('coding.session:event.subagent'), detail: null };
            case 'message.updated': {
                let detail: string | null = null;
                try {
                    const message = JSON.parse(payload).message as { role?: string; content?: string } | undefined;
                    const text = typeof message?.content === 'string' ? message.content : null;
                    detail = text ? inert(text, 240) : (message?.role ?? null);
                } catch {
                    /* keep null */
                }
                return { label: t('coding.session:event.message'), detail };
            }
            case 'turn_item.updated':
                return { label: t('coding.session:event.item'), detail: null };
            case 'background_work.updated':
                return { label: t('coding.session:event.background'), detail: null };
            case 'command_output.delta':
                return { label: t('coding.session:event.output'), detail: inert(payload, 240) };
            case 'runtime_request.updated': {
                let detail: string | null = null;
                try {
                    const request = JSON.parse(payload).runtimeRequest as
                        | {
                              kind?: string;
                              status?: string;
                              payload?: { command?: string };
                          }
                        | undefined;
                    detail = request?.payload?.command
                        ? inert(request.payload.command, 240)
                        : (request?.status ?? null);
                } catch {
                    /* keep null */
                }
                return { label: t('coding.session:event.approval'), detail };
            }
            case 'plan.updated':
                return { label: t('coding.session:event.plan'), detail: null };
            case 'turn.terminal': {
                let detail: string | null = null;
                try {
                    const terminal = JSON.parse(payload) as { status?: string };
                    detail = terminal.status
                        ? t('coding.session:event.terminal-status', { status: terminal.status })
                        : null;
                } catch {
                    /* keep null */
                }
                return { label: t('coding.session:event.terminal'), detail };
            }
            case 'thread.snapshot':
                return { label: t('coding.session:event.snapshot'), detail: null };
            case 'thread.rolledback':
                return { label: t('coding.session:event.rolled-back'), detail: null };
            case 'thread.forked':
                return { label: t('coding.session:event.forked'), detail: null };
            default:
                return { label: kind, detail: null };
        }
    };
}

/** Whether a session is live enough to keep polling for events. */
function isLive(state: string, runState: string | undefined): boolean {
    if (state === 'starting' || state === 'ready') {
        return true;
    }
    if (state === 'ended') {
        return false;
    }
    return runState === 'running';
}

export function CodingThreadTranscript({
    id,
    state,
    runState,
}: {
    id: string;
    state: string;
    runState: string | undefined;
}) {
    const { t } = useTranslation(['coding.session']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const eventLabel = useEventLabel();
    const message = useErrorText(['coding', 'github']);
    const [events, setEvents] = useState<CodingThreadEventView[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [after, setAfter] = useState(0);
    const [busy, setBusy] = useState<string | null>(null);
    const live = isLive(state, runState);
    const scrollRef = useRef<HTMLDivElement>(null);

    // Poll the events page while the session is live; stop when it ends.
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setInterval> | undefined;
        const load = () =>
            api<CodingThreadEventsPage>(
                `/gateway/sessions/${encodeURIComponent(id)}/events?after=${after}&limit=100`,
                'GET',
                undefined,
                controller.signal,
            ).then(
                (page) => {
                    if (page && Array.isArray(page.events) && page.events.length > 0) {
                        setEvents((prev) => [...prev, ...page.events].slice(-MAX_EVENTS));
                        setAfter(page.next ?? page.events.at(-1)?.ordinal ?? after);
                    }
                    setError(null);
                },
                (failure: unknown) => {
                    if (controller.signal.aborted) {
                        return;
                    }
                    setError(
                        failure instanceof ApiError && failure.status === 404
                            ? null
                            : latestT.current('coding.session:transcript.load-failed'),
                    );
                },
            );
        void load();
        if (live) {
            timer = setInterval(() => void load(), POLL_MS);
        }
        return () => {
            controller.abort();
            clearInterval(timer);
        };
        // `after` is intentionally excluded: the poller keeps its own cursor so
        // a re-render on each page doesn't reset it. eslint-disable react-hooks/exhaustive-deps
    }, [id, live]); // eslint-disable-line react-hooks/exhaustive-deps

    // Keep the newest line in view as events arrive.
    useEffect(() => {
        const node = scrollRef.current;
        if (node) {
            node.scrollTop = node.scrollHeight;
        }
    }, [events]);

    const send = async (op: 'interrupt' | 'steer' | 'rollback' | 'fork', body: Record<string, unknown>) => {
        setBusy(op);
        try {
            await api(`/gateway/sessions/${encodeURIComponent(id)}/control`, 'POST', { op, ...body });
            setError(null);
        } catch (failure) {
            const fallback = latestT.current('coding.session:transcript.control-failed');
            setError(failure instanceof ApiError ? message(failure, fallback) : fallback);
        } finally {
            setBusy(null);
        }
    };

    const running = runState === 'running' && state !== 'ended';
    const lastTurnId = [...events].reverse().find((event) => event.nativeTurnId)?.nativeTurnId ?? null;

    return (
        <div className="grid min-w-0 gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium">{t('coding.session:transcript.title')}</span>
                <Badge variant={running ? 'secondary' : 'outline'} data-tone="indigo">
                    {running
                        ? t('coding.session:transcript.working')
                        : events.length > 0
                          ? t('coding.session:transcript.idle')
                          : t('coding.session:transcript.waiting')}
                </Badge>
            </div>
            <div
                ref={scrollRef}
                className="grid max-h-64 min-w-0 gap-0.5 overflow-y-auto rounded-[0.5rem] bg-muted/40 p-2 font-mono text-xs"
                aria-live="polite"
                aria-label={t('coding.session:transcript.events')}
            >
                {events.length === 0 && !error && (
                    <p className="m-0 text-muted-foreground">{t('coding.session:transcript.empty')}</p>
                )}
                {events.map((event) => {
                    const { label, detail } = eventLabel(event.kind, event.payload);
                    return (
                        <p key={event.id} className="m-0 [overflow-wrap:anywhere]">
                            <span className="text-muted-foreground">{label}</span>
                            {detail && <span className="ml-1">{detail}</span>}
                        </p>
                    );
                })}
            </div>
            {error && (
                <p className="m-0 text-xs text-muted-foreground" role="status">
                    {error}
                </p>
            )}
            {state !== 'ended' && (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {running && (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy !== null}
                            onClick={() => void send('interrupt', {})}
                        >
                            {busy === 'interrupt'
                                ? t('coding.session:transcript.interrupting')
                                : t('coding.session:transcript.interrupt')}
                        </Button>
                    )}
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => {
                            const message = window.prompt(t('coding.session:transcript.steer-prompt'));
                            if (message && message.trim()) {
                                void send('steer', { message });
                            }
                        }}
                    >
                        {busy === 'steer'
                            ? t('coding.session:transcript.steering')
                            : t('coding.session:transcript.steer')}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null || !lastTurnId}
                        title={
                            lastTurnId
                                ? t('coding.session:transcript.rollback-title', { turn: lastTurnId })
                                : t('coding.session:transcript.rollback-none')
                        }
                        onClick={() => {
                            if (lastTurnId && window.confirm(t('coding.session:transcript.rollback-confirm'))) {
                                void send('rollback', { beforeTurnId: lastTurnId });
                            }
                        }}
                    >
                        {busy === 'rollback'
                            ? t('coding.session:transcript.rolling-back')
                            : t('coding.session:transcript.rollback')}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy !== null || !lastTurnId}
                        title={
                            lastTurnId
                                ? t('coding.session:transcript.fork-title', { turn: lastTurnId })
                                : t('coding.session:transcript.fork-none')
                        }
                        onClick={() => {
                            if (lastTurnId && window.confirm(t('coding.session:transcript.fork-confirm'))) {
                                void send('fork', { lastTurnId });
                            }
                        }}
                    >
                        {busy === 'fork' ? t('coding.session:transcript.forking') : t('coding.session:transcript.fork')}
                    </Button>
                </div>
            )}
        </div>
    );
}
