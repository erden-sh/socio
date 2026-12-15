import { GitBranch } from 'lucide-react';
import { useEffect, useState, type ComponentType } from 'react';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { CodingSessionCard, CodingSessionView } from '@socio/shared/coding/coding-sessions';
import { inertText } from '@socio/shared/text/inert-text';

import { useOnDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';

import { CodingExchangesSection } from './CodingExchangesSection';
import { CodingThreadTranscript } from './CodingThreadTranscript';

import { Badge } from '@/components/ui/badge';

/**
 * Coding sessions in the chat (CB-239): the start card the person
 * decides on (platform facts first, the socio's words last, quoted), and
 * the session card that follows a session while it runs: repository,
 * branch, model, state, tokens used of its budget, the agent's progress
 * and its pull request. Everything the agent or the socio wrote is shown
 * as plain text, never Markdown or links.
 */

const inert = (value: string, max = 2_000) => inertText(value, { max });
const GITHUB_URL = /^https:\/\/github\.com\//;

/** The coding agent older cards ran, before they named one (CB-326): a product's name. */
const DEFAULT_AGENT = 'OpenCode';

/** A session's state in words (coding), shared with the Computer panel's list. */
export function useSessionState() {
    const { t } = useTranslation(['coding']);
    return (view: Pick<CodingSessionView, 'state' | 'endReason'>, working: boolean) => {
        if (view.state === 'ended') {
            return view.endReason
                ? t(`coding:end.${view.endReason}` as 'coding:end.stopped', { defaultValue: t('coding:state.ended') })
                : t('coding:state.ended');
        }
        if (view.state === 'starting') {
            return t('coding:state.starting');
        }
        return working ? t('coding:state.working') : t('coding:state.ready');
    };
}

/**
 * Whether coding.card's words are in: loaded (on demand), and holding
 * words in one of the page's languages, its own or a fallback. A download
 * that failed counts as loaded for i18next, but shows only keys, so it
 * isn't.
 */
function useCardWords(wanted: boolean): boolean {
    // Only a coding card asks for coding.card; any other asks for what every page has.
    const ready = useOnDemand(wanted ? ['coding.card'] : ['common']);
    const { i18n } = useTranslation();
    return (
        wanted &&
        ready &&
        (i18n.languages ?? []).some((lng) => Object.keys(i18n.getResourceBundle(lng, 'coding.card') ?? {}).length > 0)
    );
}

/**
 * Whether an approval card's coding body (CodingStartBody,
 * CodingRuntimeBody) shows: at once for any other card; for a coding one,
 * once its words are in (useCardWords). Until then the body is empty, so
 * the card's Allow waits too: nobody approves a command or a session they
 * can't see.
 */
export function useCodingBodyShown(card: { kind: string } | null | undefined): boolean {
    const coding = card?.kind === 'coding_session' || card?.kind === 'coding_runtime';
    const words = useCardWords(coding);
    return !coding || words;
}

/** `Component`, once coding.card's words are in (useCardWords); nothing until then. */
export function withCardWords<P extends object>(Component: ComponentType<P>) {
    function WithCardWords(props: P) {
        return useCardWords(true) ? <Component {...props} /> : null;
    }
    WithCardWords.displayName = `WithCardWords(${Component.displayName ?? Component.name})`;
    return WithCardWords;
}

/** The approval card's body for `coding_session_read` and `_push`. */
export const CodingStartBody = withCardWords(function CodingStartBody({ card }: { card: CodingSessionCard }) {
    const { t } = useTranslation(['coding.card']);
    const duration =
        card.minutes % 60 === 0
            ? t('coding.card:hours', { count: card.minutes / 60 })
            : t('coding.card:minutes', { count: card.minutes });
    const agent = card.harness?.label ?? DEFAULT_AGENT;
    return (
        <div
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 text-sm"
            data-slot="coding-session-card"
            data-push={card.push ? 'true' : 'false'}
        >
            <p className="m-0">
                <Trans
                    t={t}
                    i18nKey="coding.card:wants"
                    values={{ socio: card.socioName, repository: card.repository, duration }}
                    components={{ strong: <strong />, repo: <strong className="[overflow-wrap:anywhere]" /> }}
                />
            </p>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                {/* The coding agent and its route (CB-326); older cards ran OpenCode. */}
                <dt className="text-muted-foreground">{t('coding.card:agent')}</dt>
                <dd className="m-0" data-slot="coding-session-harness">
                    {t('coding.card:agent-route', {
                        agent,
                        context: card.harness?.route === 'subscription' ? 'subscription' : undefined,
                    })}
                </dd>
                <dt className="text-muted-foreground">{t('coding.card:base')}</dt>
                <dd className="m-0 font-mono [overflow-wrap:anywhere]">{card.base}</dd>
                {card.push && (
                    <>
                        <dt className="text-muted-foreground">{t('coding.card:branch')}</dt>
                        <dd className="m-0 font-mono [overflow-wrap:anywhere]">{card.branchPattern}</dd>
                    </>
                )}
                <dt className="text-muted-foreground">{t('coding.card:model')}</dt>
                <dd className="m-0">
                    {t('coding.card:model-route', {
                        model: card.model.label,
                        host: card.model.host ?? '',
                        context: card.plan
                            ? 'plan'
                            : card.model.outsideProvider
                              ? card.model.host
                                  ? 'outside'
                                  : 'outside-unknown'
                              : undefined,
                    })}
                </dd>
                <dt className="text-muted-foreground">{t('coding.card:budget')}</dt>
                <dd className="m-0">
                    {card.budgetTokens === null
                        ? t('coding.card:budget-not-tracked')
                        : t('coding.card:budget-tokens', { n: card.budgetTokens })}
                </dd>
            </dl>
            {card.plan ? (
                <p className="m-0 font-medium text-amber-700 dark:text-amber-400" data-slot="coding-session-plan">
                    {t('coding.card:plan', { plan: card.plan.label })}
                </p>
            ) : (
                card.model.outsideProvider && (
                    <p
                        className="m-0 font-medium text-amber-700 dark:text-amber-400"
                        data-slot="coding-session-outside"
                    >
                        {t('coding.card:outside', {
                            host: card.model.host ?? '',
                            context: card.model.host ? undefined : 'unknown',
                        })}
                    </p>
                )
            )}
            <div className="grid gap-0.5">
                <span className="text-xs font-medium">{t('coding.card:can')}</span>
                <ul className="m-0 list-disc pl-5">
                    {card.allows.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            </div>
            <p className="m-0 text-muted-foreground">{card.never}</p>
            {card.visibleTo && (
                <p className="m-0 font-medium" data-slot="coding-session-visible">
                    {t('coding.card:visible', { socio: card.socioName, room: inert(card.visibleTo, 200) })}
                </p>
            )}
            <figure className="m-0 grid gap-0.5">
                <figcaption className="text-xs text-muted-foreground">
                    {t('coding.card:says', { socio: card.socioName })}
                </figcaption>
                <blockquote className="m-0 border-l-2 pl-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {inert(card.task, 600)}
                </blockquote>
            </figure>
        </div>
    );
});

/** The session card's words: its own and the shared states' (no route inlines them; on demand). */
const SESSION_NAMESPACES = ['coding', 'coding.session'] as const;

/** How often a live session's card asks again while something runs. */
const POLL_MS = 3_000;

/**
 * The session card: fetched from `/api/gateway/sessions/:id` (the
 * person's own only), and again every few seconds while the session is
 * setting up or its agent works, so OpenCode's progress shows as it goes.
 */
export function CodingSessionPanel({ id }: { id: string }) {
    const { t } = useTranslation(['coding.session']);
    // Its words load while the session does: nothing shows until both are in.
    const ready = useOnDemand(SESSION_NAMESPACES);
    const stateLabel = useSessionState();
    const [view, setView] = useState<CodingSessionView | null>(null);
    // Which failure, put in words at render: it may come before the words do.
    const [error, setError] = useState<'private' | 'load-failed' | null>(null);
    const live = !view || view.state === 'starting' || (view.state === 'ready' && view.run?.state === 'running');
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setInterval> | undefined;
        const load = () =>
            api<CodingSessionView>(
                `/gateway/sessions/${encodeURIComponent(id)}`,
                'GET',
                undefined,
                controller.signal,
            ).then(
                (next) => {
                    setView(next);
                    setError(null);
                },
                (failure: unknown) => {
                    if (controller.signal.aborted) {
                        return;
                    }
                    setError(
                        // Someone else's session (a room's other members) reads as
                        // the neutral line, nothing of it.
                        failure instanceof ApiError && failure.status === 404 ? 'private' : 'load-failed',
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
    }, [id, live]);
    if (!ready) {
        return null;
    }
    if (error && !view) {
        return (
            <p className="m-0 text-sm text-muted-foreground" role="status">
                {t(`coding.session:${error}`)}
            </p>
        );
    }
    if (!view) {
        return (
            <p className="m-0 text-sm text-muted-foreground" role="status">
                {t('coding.session:loading')}
            </p>
        );
    }
    const run = view.run;
    return (
        <section
            className="grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)] gap-2 rounded-[0.75rem] border p-3 text-sm"
            aria-label={t('coding.session:label', { repository: view.repository })}
            data-slot="coding-session"
            data-state={view.state}
        >
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <GitBranch className="size-4 shrink-0" aria-hidden />
                <strong className="min-w-0 [overflow-wrap:anywhere]">{view.repository}</strong>
                <Badge variant={view.state === 'ended' ? 'outline' : 'secondary'}>
                    {stateLabel(view, view.run?.state === 'running')}
                </Badge>
            </header>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-muted-foreground">{t('coding.session:branch')}</dt>
                <dd className="m-0 font-mono [overflow-wrap:anywhere]">
                    {view.branch}{' '}
                    <span className="text-muted-foreground">{t('coding.session:from', { base: view.base })}</span>
                </dd>
                <dt className="text-muted-foreground">{t('coding.session:model')}</dt>
                <dd className="m-0">{inert(view.modelLabel, 80)}</dd>
                {view.harnessLabel && (
                    <>
                        <dt className="text-muted-foreground">{t('coding.session:agent')}</dt>
                        <dd className="m-0">{inert(view.harnessLabel, 80)}</dd>
                    </>
                )}
                <dt className="text-muted-foreground">{t('coding.session:tokens')}</dt>
                <dd className="m-0">
                    {view.tokens
                        ? t('coding.session:tokens-used', { used: view.tokens.used, budget: view.tokens.budget })
                        : t('coding.session:tokens-not-tracked')}
                </dd>
                {/* Only a GitHub pull request is a link. */}
                {view.pullRequest && GITHUB_URL.test(view.pullRequest.url) && (
                    <>
                        <dt className="text-muted-foreground">{t('coding.session:pull-request')}</dt>
                        <dd className="m-0">
                            <a
                                href={view.pullRequest.url}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="underline underline-offset-3"
                            >
                                {t('coding.session:draft', { number: view.pullRequest.number })}
                            </a>
                        </dd>
                    </>
                )}
                {view.denials.length > 0 && (
                    <>
                        <dt className="text-muted-foreground">{t('coding.session:refused')}</dt>
                        <dd className="m-0 [overflow-wrap:anywhere]">
                            {view.denials
                                .slice(0, 3)
                                .map((denial) => `${denial.target} (${denial.count})`)
                                .join(', ')}
                        </dd>
                    </>
                )}
            </dl>
            {run && run.kind === 'prompt' && (
                <div className="grid min-w-0 gap-1">
                    <span className="text-xs font-medium">
                        {run.state === 'running'
                            ? t('coding.session:run.working')
                            : run.state === 'done'
                              ? t('coding.session:run.done')
                              : t('coding.session:run.early')}
                    </span>
                    {run.state === 'running' && run.progress.length > 0 && (
                        <ol
                            className="m-0 grid min-w-0 list-none gap-0.5 p-0 font-mono text-xs text-muted-foreground"
                            aria-live="polite"
                        >
                            {run.progress.slice(-6).map((line, index) => (
                                <li key={`${index}-${line}`} className="[overflow-wrap:anywhere]">
                                    {inert(line, 240)}
                                </li>
                            ))}
                        </ol>
                    )}
                    {run.state !== 'running' && run.summary && (
                        <blockquote className="m-0 max-h-48 overflow-y-auto border-l-2 pl-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                            {inert(run.summary, 4_000)}
                        </blockquote>
                    )}
                    {run.state !== 'running' && run.changedFiles.length > 0 && (
                        <p className="m-0 text-xs text-muted-foreground">
                            {t('coding.session:run.changed', { count: run.changedFiles.length })}
                        </p>
                    )}
                </div>
            )}
            {view.resultsWithheld && (
                <p className="m-0 text-xs text-muted-foreground" data-slot="coding-session-withheld">
                    {t('coding.session:withheld')}
                </p>
            )}
            {/* CB-326 step 4: the live transcript + host controls. The agent's
                words are inert; approvals are Socio's cards, not here.
                When results are withheld, the events page returns empty payloads,
                so only the event kinds and times show. */}
            <CodingThreadTranscript id={view.id} state={view.state} runState={view.run?.state} />
            {/* CB-326 step 5: the gateway exchange log viewer + export.
                Metadata + hashes only; bodies are the object store's job.
                The holder (this person) and admins. */}
            <CodingExchangesSection id={view.id} />
            {error && (
                <p className="m-0 text-xs text-muted-foreground" role="status">
                    {t(`coding.session:${error}`)}
                </p>
            )}
        </section>
    );
}
