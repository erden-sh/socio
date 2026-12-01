import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';

import { Trans, useTranslation } from '@socio/i18n/react';
import { MIN_GOLDEN, type LearningLabel } from '@socio/shared/classify';
import {
    PROPOSAL_PAGE,
    PROPOSAL_PAGE_MAX,
    type LearningDropReason,
    type LearningContainerDetail as ContainerDetail,
    type LearningContainerSummary as ContainerSummary,
    type LearningProposalPage,
    type LearningProposalView,
    type PublishedSkills,
    type LearningRunView,
    type LearningSeamView,
    type LearningSocioSettings,
    type LearningTriageView,
} from '@socio/shared/learning';
import { intentName } from '@socio/shared/operations/operations-themes';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api, apiIfChanged, PollTags, UNCHANGED } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { useIsAdmin } from '../../shell/current-user';
import { useFlag } from '../../shell/flags';

import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/** What the Learning page's loader brings: the first screen's data. */
export type LearningSeed =
    | { admin: false; skills: PublishedSkills }
    | {
          admin: true;
          containers: ContainerSummary[];
          open: ContainerDetail | null;
      };

interface Proposal {
    id: string;
    name: string;
    description: string;
    skillMd: string;
    rationale: string;
    evidenceThreadIds: string[];
    status: 'pending' | 'published' | 'rejected';
    createdAt: number;
}
interface ProposalDetail {
    proposal: Proposal;
    evidence: Array<{
        threadId: string;
        title: string;
        ownerId: string | null;
        /** Its triage on the classification seam (CB-200), when it had one. */
        triage?: {
            label: LearningLabel | null;
            source: 'admin' | 'model' | null;
            score: number | null;
            intent: string | null;
        } | null;
        messages: Array<{ role: string; content: string }>;
    }>;
    current: { revision: number; description: string; skillMd: string } | null;
}

/** Proposals the user loaded past the first page, and the next page's cursor. */
interface OlderProposals {
    items: LearningProposalView[];
    cursor?: string;
}

const proposalsPage = (id: string, cursor: string, limit = PROPOSAL_PAGE) =>
    api<LearningProposalPage>(
        `/learning/containers/${id}/proposals?bodies=false&limit=${limit}&cursor=${encodeURIComponent(cursor)}`,
    );

/** True when `a` is `b` or comes after it in the list (newest first). */
const atOrAfter = (a: LearningProposalView, b: LearningProposalView) =>
    a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.id <= b.id);

/**
 * The pages after a fresh first page, read again down to the oldest
 * proposal the user had loaded (or the end), so a poll keeps them fresh
 * without dropping any: new proposals push older ones down, not out.
 * `shown` is what the list showed before, first page included; each read
 * asks for as many as were shown after where the last one ended.
 */
export async function refreshOlder(
    first: LearningProposalView[],
    cursor: string | undefined,
    shown: LearningProposalView[],
    page: (cursor: string, limit: number) => Promise<LearningProposalPage>,
): Promise<OlderProposals> {
    const oldest = shown.at(-1);
    const items: LearningProposalView[] = [];
    while (cursor && oldest) {
        const last = items.at(-1) ?? first.at(-1);
        if (last && atOrAfter(last, oldest)) {
            break;
        }
        const index = last ? shown.findIndex((p) => p.id === last.id) : -1;
        const want = index >= 0 ? shown.length - index - 1 : PROPOSAL_PAGE;
        const next = await page(cursor, Math.min(PROPOSAL_PAGE_MAX, want));
        items.push(...next.items);
        cursor = next.nextCursor;
    }
    return { items, cursor };
}

/**
 * A run's status line, in the page's words: "Last run: succeeded
 * (manual), 2 proposals, 1 dropped (…), 3 conversations left out by
 * triage, 12,000 tokens, $0.0100."
 */
export function useRunLine() {
    const { t } = useTranslation(['learning']);
    return (run: LearningRunView) => {
        const parts: string[] = [t('learning:run.proposals', { count: run.proposals })];
        if (run.dropped) {
            const reasons = Object.entries(run.dropReasons ?? {}).map(([reason, n]) =>
                t(`learning:run.drop.${reason as LearningDropReason}` as 'learning:run.drop.malformed', {
                    n: n ?? 0,
                    defaultValue: `${n ?? 0} ${reason}`,
                }),
            );
            parts.push(
                reasons.length
                    ? t('learning:run.dropped-why', { n: run.dropped, reasons })
                    : t('learning:run.dropped', { n: run.dropped }),
            );
        }
        if (run.skipped) {
            parts.push(t('learning:run.skipped', { count: run.skipped }));
        }
        // Runs from before CB-200, and models that don't say, have none.
        const reported = (value: number | null | undefined) => (typeof value === 'number' ? value : undefined);
        const input = reported(run.inputTokens);
        const output = reported(run.outputTokens);
        if (input !== undefined || output !== undefined) {
            parts.push(t('learning:run.tokens', { count: (input ?? 0) + (output ?? 0) }));
        }
        const cost = reported(run.costUsd);
        if (cost !== undefined) {
            parts.push(t('learning:run.cost', { cost }));
        }
        return t('learning:run.line', {
            status: t(`learning:run.status.${run.status}` as 'learning:run.status.succeeded', {
                defaultValue: run.status,
            }),
            trigger: t(`learning:run.trigger.${run.trigger}` as 'learning:run.trigger.manual', {
                defaultValue: run.trigger,
            }),
            parts,
        });
    };
}

/** A label's name: "Shows a repeatable procedure", "One-off". */
function useLabelName() {
    const { t } = useTranslation(['learning']);
    return (label: LearningLabel) =>
        label === 'repeatable' ? t('learning:label.repeatable') : t('learning:label.one-off');
}

/** A conversation's triage in a few words: "82% repeatable · intent Write". */
export function useTriageLine() {
    const { t } = useTranslation(['learning']);
    const labelName = useLabelName();
    return (triage: {
        label: LearningLabel | null;
        source: 'admin' | 'model' | null;
        score: number | null;
        intent: string | null;
    }) => {
        const parts: string[] = [];
        if (triage.label) {
            parts.push(
                triage.source === 'admin'
                    ? t('learning:triage.label-admin', { label: labelName(triage.label) })
                    : labelName(triage.label),
            );
        }
        if (triage.score !== null) {
            parts.push(t('learning:triage.score', { score: triage.score }));
        }
        if (triage.intent) {
            // An intent's name is the workspace's own (Operations › Themes): data.
            parts.push(t('learning:triage.intent', { intent: intentName(triage.intent) }));
        }
        return parts.join(' · ');
    };
}

/** Line diff (LCS) between the published SKILL.md and a proposal. */
export function lineDiff(before: string, after: string) {
    const a = before ? before.split('\n') : [];
    const b = after.split('\n');
    const table = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
        }
    }
    const out: Array<{ kind: ' ' | '+' | '-'; text: string }> = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            out.push({ kind: ' ', text: a[i] });
            i++;
            j++;
        } else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) {
            out.push({ kind: '+', text: b[j++] });
        } else {
            out.push({ kind: '-', text: a[i++] });
        }
    }
    return out;
}

/** The view's type, in the scale the rest of the app's pages use. */
const HEADING = 'mb-1 text-[21px] font-[550] tracking-[-0.04em]';
const SECTION = 'mt-5.5 mb-2 text-[13px] font-[550] tracking-[-0.04em]';
const MUTED = 'text-xs leading-relaxed text-muted-foreground';
const LIST = 'flex flex-col gap-2.5';
const ITEM = 'rounded-[10px] border px-3 py-2.5';
const ITEM_TEXT = 'my-1 text-xs leading-relaxed';

function FieldLabel(props: ComponentProps<'label'>) {
    return <label className="mt-4 mb-1 block text-[11px] font-medium text-muted-foreground" {...props} />;
}

/** Scope creation and edits reuse each socio's Learning assignment. */
export function ScopeSettings({ onSaved }: { onSaved: () => void | Promise<void> }) {
    const { t } = useTranslation(['learning', 'learning.review']);
    const message = useErrorText(['learning']);
    // The form's words load on demand (`learning.review`), with the scopes.
    const worded = useOnDemand(['learning.review']);
    const [dots, setDots] = useState<LearningSocioSettings[]>();
    const [draft, setDraft] = useState<LearningSocioSettings>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    const load = async () => {
        setError('');
        try {
            const next = await api<LearningSocioSettings[]>('/learning/settings');
            setDots(next);
            setDraft(next[0]);
        } catch (cause) {
            setError(message(cause, t('learning.review:scopes.load-failed')));
        }
    };
    return (
        <section className="col-span-full min-w-0">
            <Button variant="outline" aria-expanded={!!dots} onClick={() => (dots ? setDots(undefined) : void load())}>
                {t('learning:scopes')}
            </Button>
            {error && <ErrorNote>{error}</ErrorNote>}
            {dots && worded && (
                <form
                    className="mt-3 max-w-xl rounded-lg border p-4"
                    onSubmit={async (event) => {
                        event.preventDefault();
                        if (!draft || busy) {
                            return;
                        }
                        setBusy(true);
                        setError('');
                        setSaved(false);
                        try {
                            const next = await api<LearningSocioSettings>(
                                `/learning/settings/${encodeURIComponent(draft.id)}`,
                                'PATCH',
                                {
                                    learningContainerId: draft.learningContainerId?.trim() || null,
                                    skillDeliveryEnabled: draft.skillDeliveryEnabled,
                                },
                            );
                            setDraft(next);
                            setDots(dots.map((dot) => (dot.id === next.id ? next : dot)));
                            setSaved(true);
                            await onSaved();
                        } catch (cause) {
                            setError(message(cause, t('learning.review:scopes.save-failed')));
                        } finally {
                            setBusy(false);
                        }
                    }}
                >
                    <h2 className={HEADING}>{t('learning.review:scopes.title')}</h2>
                    <p className={MUTED}>{t('learning.review:scopes.description')}</p>
                    {draft ? (
                        <fieldset disabled={busy}>
                            <FieldLabel htmlFor="learning-scope-socio">{t('learning.review:scopes.socio')}</FieldLabel>
                            <select
                                id="learning-scope-socio"
                                className="w-full rounded-md border bg-background p-2 text-sm"
                                value={draft.id}
                                onChange={(event) => {
                                    setDraft(dots.find((dot) => dot.id === event.target.value));
                                    setSaved(false);
                                }}
                            >
                                {dots.map((dot) => (
                                    <option key={dot.id} value={dot.id}>
                                        {dot.name}
                                    </option>
                                ))}
                            </select>
                            <FieldLabel htmlFor="learning-scope-id">{t('learning.review:scopes.id')}</FieldLabel>
                            <Input
                                id="learning-scope-id"
                                maxLength={64}
                                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                                placeholder={t('learning.review:scopes.id-placeholder')}
                                value={draft.learningContainerId ?? ''}
                                onChange={(event) => {
                                    const id = event.target.value;
                                    setDraft({
                                        ...draft,
                                        learningContainerId: id,
                                        skillDeliveryEnabled: !!id.trim() && draft.skillDeliveryEnabled,
                                    });
                                    setSaved(false);
                                }}
                            />
                            <p className={MUTED}>{t('learning.review:scopes.id-help')}</p>
                            <label className="my-3 flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    checked={draft.skillDeliveryEnabled}
                                    disabled={!draft.learningContainerId?.trim()}
                                    onChange={(event) => {
                                        setDraft({
                                            ...draft,
                                            skillDeliveryEnabled: event.target.checked,
                                        });
                                        setSaved(false);
                                    }}
                                />
                                {t('learning.review:scopes.use')}
                            </label>
                            <Button type="submit" disabled={busy}>
                                {busy ? t('learning.review:scopes.saving') : t('learning.review:scopes.save')}
                            </Button>
                            {saved && (
                                <p role="status" className={MUTED}>
                                    {t('learning.review:scopes.saved')}
                                </p>
                            )}
                        </fieldset>
                    ) : (
                        <p className={MUTED}>{t('learning.review:scopes.no-socio')}</p>
                    )}
                </form>
            )}
        </section>
    );
}

function PublishedSkillList({ initial }: { initial?: PublishedSkills }) {
    const { t } = useTranslation(['learning']);
    const [containers, setContainers] = useState<PublishedSkills | undefined>(initial);
    const seeded = useRef(!!initial);
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
            return;
        }
        void api<PublishedSkills>('/learning/skills').then(setContainers);
    }, []);
    const all = containers?.flatMap((c) => c.skills.map((skill) => ({ ...skill, containerId: c.containerId })));
    return (
        <section data-slot="learning-skills">
            <h2 className={HEADING}>{t('learning:skills.title')}</h2>
            <p className={MUTED}>{t('learning:skills.description')}</p>
            {all?.length ? (
                <ul className={cn(LIST, 'mt-3')}>
                    {all.map((skill) => (
                        <li key={`${skill.containerId}/${skill.name}`} data-slot="learning-skill" className={ITEM}>
                            <strong>{skill.name}</strong> <small className="text-xs">{skill.containerId}</small>
                            <p className={ITEM_TEXT}>{skill.description}</p>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className={MUTED}>{containers ? t('learning:skills.empty') : t('learning:loading')}</p>
            )}
        </section>
    );
}

function ProposalReview({ id, onDone }: { id: string; onDone: () => void }) {
    const { t } = useTranslation(['learning', 'learning.review']);
    const message = useErrorText(['learning']);
    // Its words load on demand (`learning.review`), with the proposal.
    const worded = useOnDemand(['learning.review']);
    const triageLine = useTriageLine();
    const [detail, setDetail] = useState<ProposalDetail>();
    const [draft, setDraft] = useState({
        name: '',
        description: '',
        skillMd: '',
    });
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        void api<ProposalDetail>(`/learning/proposals/${id}`).then((d) => {
            setDetail(d);
            setDraft({
                name: d.proposal.name,
                description: d.proposal.description,
                skillMd: d.proposal.skillMd,
            });
        });
    }, [id]);
    if (!detail || !worded) {
        return <p className={cn(MUTED, 'mt-2.5')}>{t('learning:loading')}</p>;
    }
    const pending = detail.proposal.status === 'pending';
    const act = async (path: string, method: string, body: unknown = {}) => {
        setBusy(true);
        setError('');
        try {
            if (pending && path !== '/reject') {
                await api(`/learning/proposals/${id}`, 'PATCH', draft);
            }
            if (path) {
                await api(`/learning/proposals/${id}${path}`, method, body);
            }
            onDone();
        } catch (e) {
            setError(message(e, t('learning.review:review.save-failed')));
        } finally {
            setBusy(false);
        }
    };
    return (
        <section
            aria-label={t('learning.review:review.label')}
            data-slot="learning-review"
            className="mt-2.5 flex flex-col gap-1.5"
        >
            <FieldLabel htmlFor="skill-name">{t('learning.review:review.name')}</FieldLabel>
            <Input
                id="skill-name"
                value={draft.name}
                disabled={!pending}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <FieldLabel htmlFor="skill-description">{t('learning.review:review.description')}</FieldLabel>
            <Input
                id="skill-description"
                value={draft.description}
                disabled={!pending}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
            <FieldLabel htmlFor="skill-body">{t('learning.review:review.body')}</FieldLabel>
            {/* 16px below md, so iOS doesn't zoom in on focus (CB-96). */}
            <Textarea
                id="skill-body"
                rows={10}
                value={draft.skillMd}
                disabled={!pending}
                className="resize-y font-mono text-base leading-relaxed field-sizing-fixed md:text-xs"
                onChange={(e) => setDraft({ ...draft, skillMd: e.target.value })}
            />
            <Disclosure
                defaultOpen
                title={
                    detail.current
                        ? t('learning.review:review.changes', { revision: detail.current.revision })
                        : t('learning.review:review.new')
                }
            >
                <pre
                    data-slot="learning-diff"
                    className="rounded-lg bg-muted/50 p-2 font-mono text-[11px] whitespace-pre-wrap"
                >
                    {lineDiff(detail.current?.skillMd ?? '', draft.skillMd).map((line, index) => (
                        <span
                            key={index}
                            data-diff={line.kind === '+' ? 'add' : line.kind === '-' ? 'del' : 'same'}
                            className={cn(
                                line.kind === '+' && 'text-emerald-700 dark:text-emerald-400',
                                line.kind === '-' && 'text-destructive line-through',
                            )}
                        >
                            {line.kind} {line.text}
                            {'\n'}
                        </span>
                    ))}
                </pre>
            </Disclosure>
            <Disclosure title={t('learning.review:review.evidence', { count: detail.evidence.length })}>
                {detail.evidence.map((thread) => (
                    <article
                        key={thread.threadId}
                        data-slot="learning-evidence"
                        className="my-2 border-l-2 pl-2.5 text-xs"
                    >
                        <strong>{thread.title}</strong>{' '}
                        <small className="text-[11px]">
                            {thread.ownerId ?? t('learning.review:review.unknown-owner')}
                        </small>
                        {thread.triage && (
                            <p data-slot="learning-evidence-triage" className="my-1 text-[11px] text-muted-foreground">
                                {t('learning.review:review.triage', { line: triageLine(thread.triage) })}
                            </p>
                        )}
                        {thread.messages.map((message, index) => (
                            <p key={index} className="my-1.5 leading-relaxed">
                                <em>{message.role}:</em> {message.content}
                            </p>
                        ))}
                    </article>
                ))}
            </Disclosure>
            {detail.proposal.rationale && (
                <p className={cn(MUTED, 'mt-2')}>
                    {t('learning.review:review.why', { rationale: detail.proposal.rationale })}
                </p>
            )}
            {error && <ErrorNote>{error}</ErrorNote>}
            {pending ? (
                <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => void act('/publish', 'POST')}>
                        {t('learning.review:review.approve')}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('', 'PATCH')}>
                        {t('learning.review:review.save')}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void act('/reject', 'POST')}>
                        {t('learning.review:review.reject')}
                    </Button>
                </div>
            ) : (
                <p className={cn(MUTED, 'mt-2')}>
                    {detail.proposal.status === 'published'
                        ? t('learning.review:review.published')
                        : t('learning.review:review.rejected')}
                </p>
            )}
        </section>
    );
}

/** A section of the review that folds, like the <details> it replaced. */
function Disclosure({ title, defaultOpen, children }: { title: string; defaultOpen?: boolean; children: ReactNode }) {
    return (
        <Collapsible defaultOpen={defaultOpen} className="mt-1">
            <CollapsibleTrigger className="group/trigger flex w-full items-start gap-1 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <ChevronRight
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-90"
                />
                {title}
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1.5">{children}</CollapsibleContent>
        </Collapsible>
    );
}

/** An error from the server, said where it happened. */
function ErrorNote({ children }: { children: ReactNode }) {
    return (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[11px] leading-relaxed text-destructive">
            {children}
        </p>
    );
}

function ContainerPanel({ id, initial }: { id: string; initial?: ContainerDetail }) {
    const { t } = useTranslation(['learning']);
    const message = useErrorText(['learning']);
    // The latest wording, for the poll, which shouldn't restart when the language changes.
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const runLine = useRunLine();
    const [detail, setDetail] = useState<ContainerDetail | undefined>(initial);
    // Analyze now has never worked: shown only while `learning-analyze-now` is on.
    const analyzeNow = useFlag('learning-analyze-now');
    // Pages past the first that "Load more" read; each poll reads them again.
    const [older, setOlder] = useState<OlderProposals>();
    const first = detail?.proposals ?? [];
    const firstIds = new Set(first.map((proposal) => proposal.id));
    const proposals = [...first, ...(older?.items.filter((proposal) => !firstIds.has(proposal.id)) ?? [])];
    // What a poll reads again: the list as shown, once it is past one page.
    const shown = useRef<LearningProposalView[]>([]);
    shown.current = older?.items.length ? proposals : [];
    // Bumped by "Load more", so a poll that started before it doesn't undo it.
    const loads = useRef(0);
    const polling = useRef(false);
    const seeded = useRef(!!initial);
    const [selected, setSelected] = useState<string>();
    const [error, setError] = useState('');
    const [loadingMore, setLoadingMore] = useState(false);
    // A read asked for while one is on its way runs once that one ends.
    const again = useRef(false);
    // The container's tag: a poll with no change is a 304 (api.ts), which
    // keeps `held`, the first page shown; pages past it are read again.
    const [tags] = useState(() => new PollTags());
    const held = useRef(initial);
    const load = useCallback(async (): Promise<void> => {
        if (polling.current) {
            again.current = true;
            return;
        }
        polling.current = true;
        const started = loads.current;
        try {
            // The list shows no proposal bodies; a proposal's review reads them.
            const path = `/learning/containers/${id}?bodies=false`;
            const answer = await apiIfChanged<ContainerDetail>(
                path,
                held.current?.id === id ? tags.get(path) : undefined,
            );
            const next = answer === UNCHANGED ? held.current! : answer.data;
            const refreshed = shown.current.length
                ? await refreshOlder(next.proposals, next.proposalsCursor, shown.current, (cursor, limit) =>
                      proposalsPage(id, cursor, limit),
                  )
                : undefined;
            if (answer !== UNCHANGED) {
                held.current = next;
                setDetail(next);
                tags.set(path, answer.tag);
            }
            if (loads.current === started) {
                setOlder(refreshed);
            }
        } catch (e) {
            setError(latestMessage.current(e, String(e)));
        } finally {
            polling.current = false;
        }
        if (again.current) {
            again.current = false;
            return load();
        }
    }, [id, tags]);
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
        } else {
            void load();
        }
        const timer = setInterval(() => void load(), 3000);
        return () => clearInterval(timer);
    }, [load]);
    useLiveTopic(`learning:${id}`, load);
    const cursor = older ? older.cursor : detail?.proposalsCursor;
    const loadMore = async () => {
        if (!cursor || loadingMore) {
            return;
        }
        setLoadingMore(true);
        loads.current++;
        try {
            const page = await proposalsPage(id, cursor);
            setOlder((current) => ({
                items: [...(current?.items ?? []), ...page.items],
                cursor: page.nextCursor,
            }));
        } catch (e) {
            setError(message(e, t('learning:more-failed')));
        } finally {
            setLoadingMore(false);
        }
    };
    if (!detail) {
        return <p className={MUTED}>{t('learning:loading')}</p>;
    }
    const act = async (path: string, method = 'POST', body: unknown = {}) => {
        setError('');
        try {
            await api(`/learning/containers/${id}${path}`, method, body);
            void load();
        } catch (e) {
            setError(message(e, t('learning:update-failed')));
        }
    };
    const lastRun = detail.runs[0];
    return (
        <section aria-label={t('learning:container.label', { id })} data-slot="learning-container" className="min-w-0">
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1 basis-64">
                    <h2 className={HEADING}>{id}</h2>
                    <p className={MUTED}>
                        {t('learning:container.new', { count: detail.newEvidence })}
                        {lastRun && ` ${runLine(lastRun)}`}
                        {lastRun?.error ? ` ${lastRun.error}` : ''}
                    </p>
                </div>
                {detail.running ? (
                    <Button variant="outline" onClick={() => void act('/cancel')}>
                        {t('learning:container.cancel')}
                    </Button>
                ) : (
                    analyzeNow && (
                        <Button
                            disabled={!detail.configured || !detail.newEvidence}
                            aria-describedby={`learning-readiness-${id}`}
                            onClick={() => void act('/analyze')}
                        >
                            {t('learning:container.analyze')}
                        </Button>
                    )
                )}
            </header>
            <p id={`learning-readiness-${id}`} className={cn(MUTED, 'mt-2')}>
                {!detail.configured
                    ? t('learning:readiness.unconfigured')
                    : !detail.newEvidence
                      ? t('learning:readiness.no-evidence')
                      : analyzeNow
                        ? t('learning:readiness.daily-now')
                        : t('learning:readiness.daily')}
            </p>
            {error && (
                <div className="mt-3">
                    <ErrorNote>{error}</ErrorNote>
                </div>
            )}
            <h3 className={SECTION}>{t('learning:proposals.title')}</h3>
            {proposals.length ? (
                <ul data-slot="learning-proposals" className={LIST}>
                    {proposals.map((proposal) => (
                        <li key={proposal.id} data-slot="learning-proposal" className={ITEM}>
                            <Button
                                variant="link"
                                aria-expanded={selected === proposal.id}
                                className="h-auto p-0 text-sm text-foreground"
                                onClick={() => setSelected(selected === proposal.id ? undefined : proposal.id)}
                            >
                                <strong>{proposal.name}</strong>
                            </Button>{' '}
                            <small className="text-xs">
                                {t('learning:proposals.meta', {
                                    status: t(
                                        `learning:proposals.status.${proposal.status}` as 'learning:proposals.status.pending',
                                        {
                                            defaultValue: proposal.status,
                                        },
                                    ),
                                    n: proposal.evidenceThreadIds.length,
                                })}
                            </small>
                            <p className={ITEM_TEXT}>{proposal.description}</p>
                            {selected === proposal.id && (
                                <ProposalReview
                                    id={proposal.id}
                                    onDone={() => {
                                        setSelected(undefined);
                                        void load();
                                    }}
                                />
                            )}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className={MUTED}>
                    {analyzeNow ? t('learning:proposals.empty-now') : t('learning:proposals.empty')}
                </p>
            )}
            {cursor && (
                <Button
                    variant="outline"
                    size="sm"
                    className="mt-2.5"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                >
                    {t('learning:proposals.more')}
                </Button>
            )}
            {detail.triage && <TriagePanel triage={detail.triage} onLabelled={() => void load()} />}
            <h3 className={SECTION}>{t('learning:published.title')}</h3>
            {detail.published.length ? (
                <ul data-slot="learning-published" className={LIST}>
                    {detail.published.map((skill) => (
                        <li key={skill.name} data-slot="learning-skill" className={ITEM}>
                            <strong>{skill.name}</strong>{' '}
                            <small className="text-xs">
                                {t('learning:published.revision', { revision: skill.revision })}
                            </small>
                            <p className={ITEM_TEXT}>{skill.description}</p>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void act(`/skills/${skill.name}/revoke`)}
                            >
                                {t('learning:published.revoke')}
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className={MUTED}>{t('learning:published.empty')}</p>
            )}
            {detail.revision > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                    {t('learning:deliver.title')}
                    <Select
                        value={detail.pinned ? String(detail.pinned) : LATEST}
                        onValueChange={(value) =>
                            void act('/pin', 'PUT', {
                                revision: value === LATEST ? null : Number(value),
                            })
                        }
                    >
                        <SelectTrigger aria-label={t('learning:deliver.label')} size="sm">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={LATEST}>
                                {t('learning:deliver.latest', { revision: detail.revision })}
                            </SelectItem>
                            {Array.from({ length: detail.revision }, (_, i) => i + 1)
                                .reverse()
                                .map((revision) => (
                                    <SelectItem key={revision} value={String(revision)}>
                                        {t('learning:deliver.pinned', { revision })}
                                    </SelectItem>
                                ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
        </section>
    );
}

/**
 * Learning on the classification seam (CB-200): whether triage is on, what
 * it cost today, and this container's conversations with their triage,
 * which an admin can label (the golden set an evaluation needs).
 */
function TriagePanel({ triage, onLabelled }: { triage: LearningSeamView; onLabelled: () => void }) {
    const { t } = useTranslation(['learning']);
    const message = useErrorText(['learning']);
    const triageLine = useTriageLine();
    const labelName = useLabelName();
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState('');
    const label = async (thread: LearningTriageView, value: LearningLabel) => {
        setBusy(thread.threadId);
        setError('');
        try {
            await api(`/learning/threads/${encodeURIComponent(thread.threadId)}/triage`, 'PUT', { label: value });
            onLabelled();
        } catch (e) {
            setError(message(e, t('learning:triage.label-failed')));
        } finally {
            setBusy(undefined);
        }
    };
    const shown = triage.enabled
        ? triage.threads
        : triage.threads.filter((thread) => thread.label || thread.score !== null);
    return (
        <section aria-label={t('learning:triage.title')} data-slot="learning-triage">
            <h3 className={SECTION}>{t('learning:triage.title')}</h3>
            <p className={MUTED} data-slot="learning-triage-status">
                {triage.enabled
                    ? [
                          triage.available
                              ? t('learning:triage.on', { model: triage.version ?? '' })
                              : t('learning:triage.on-no-model'),
                          triage.passed
                              ? t('learning:triage.passed')
                              : t('learning:triage.suggestions', { golden: triage.golden, min: MIN_GOLDEN }),
                          t('learning:triage.recurrence', { count: triage.intentRecurrence }),
                      ].join(' ')
                    : t('learning:triage.off')}{' '}
                {t('learning:triage.usage', {
                    calls: triage.callsToday,
                    perDay: triage.perDay,
                    tokens: triage.tokensToday,
                    cost:
                        triage.costToday === null
                            ? t('learning:triage.no-cost')
                            : t('learning:triage.cost', { cost: triage.costToday }),
                })}{' '}
                <Trans
                    t={t}
                    i18nKey="learning:triage.settings"
                    components={{
                        link: <a href="/operations/settings" className="underline underline-offset-2" />,
                    }}
                />
            </p>
            {error && <ErrorNote>{error}</ErrorNote>}
            {shown.length > 0 && (
                <ul data-slot="learning-triage-list" className={cn(LIST, 'mt-2')}>
                    {shown.map((thread) => (
                        <li key={thread.threadId} data-slot="learning-triage-item" className={ITEM}>
                            <strong className="text-sm break-words">
                                {thread.title || t('learning:triage.untitled')}
                            </strong>{' '}
                            <small className="text-xs text-muted-foreground">
                                {thread.pending ? t('learning:triage.new') : t('learning:triage.analyzed')}
                            </small>
                            <p className={ITEM_TEXT}>
                                {triageLine({
                                    label: thread.label?.value ?? null,
                                    source: thread.label?.source ?? null,
                                    score: thread.score,
                                    intent: thread.intent,
                                }) || t('learning:triage.not-triaged')}
                            </p>
                            <div
                                role="group"
                                aria-label={
                                    thread.title
                                        ? t('learning:triage.label-group', { title: thread.title })
                                        : t('learning:triage.label-group-untitled')
                                }
                                className="flex flex-wrap gap-2"
                            >
                                {(['repeatable', 'one-off'] as const).map((value) => {
                                    const pressed = thread.label?.source === 'admin' && thread.label.value === value;
                                    return (
                                        <Button
                                            key={value}
                                            size="sm"
                                            variant={pressed ? 'default' : 'outline'}
                                            aria-pressed={pressed}
                                            disabled={busy === thread.threadId}
                                            onClick={() => void label(thread, value)}
                                        >
                                            {labelName(value)}
                                        </Button>
                                    );
                                })}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

/** The delivered-revision choice for "no pin" (Select has no empty value). */
const LATEST = 'latest';

/** Learning: admins review proposals; everyone sees published skills. */
export function LearningView({ initial }: { initial?: LearningSeed } = {}) {
    const { t } = useTranslation(['learning']);
    const admin = useIsAdmin();
    const seed = initial?.admin === admin ? initial : undefined;
    const [containers, setContainers] = useState<ContainerSummary[] | undefined>(
        seed?.admin ? seed.containers : undefined,
    );
    const [selected, setSelected] = useState<string | undefined>(
        seed?.admin ? (seed.open?.id ?? seed.containers[0]?.id) : undefined,
    );
    const seeded = useRef(!!seed?.admin);
    useEffect(() => {
        if (!admin) {
            return;
        }
        // The list's tag: a poll with no change is a 304 (api.ts).
        const tags = new PollTags();
        const load = () =>
            void apiIfChanged<ContainerSummary[]>('/learning/containers', tags.get('/learning/containers')).then(
                (answer) => {
                    if (answer === UNCHANGED) {
                        return;
                    }
                    const list = answer.data;
                    tags.set('/learning/containers', answer.tag);
                    setContainers(list);
                    setSelected((current) => current ?? list[0]?.id);
                },
            );
        if (seeded.current) {
            seeded.current = false;
        } else {
            load();
        }
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
    }, [admin]);
    if (!admin) {
        return <PublishedSkillList initial={seed?.admin ? undefined : seed?.skills} />;
    }
    return (
        <div data-slot="learning-view" className="grid items-start gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
            <ScopeSettings
                onSaved={() => {
                    return api<ContainerSummary[]>('/learning/containers').then((list) => {
                        setContainers(list);
                        setSelected((current) =>
                            list.some((container) => container.id === current) ? current : list[0]?.id,
                        );
                    });
                }}
            />
            <nav aria-label={t('learning:containers.label')} className="flex min-w-0 flex-col gap-1">
                {containers?.map((container) => (
                    <Button
                        key={container.id}
                        variant="ghost"
                        data-active={selected === container.id}
                        aria-current={selected === container.id ? 'true' : undefined}
                        className="h-auto min-w-0 flex-col items-start gap-0.5 rounded-[7px] px-3.5 py-3 text-left text-[13px] font-normal text-muted-foreground data-[active=true]:bg-accent data-[active=true]:text-foreground"
                        onClick={() => setSelected(container.id)}
                    >
                        <span className="w-full truncate">{container.id}</span>
                        <small className="text-[11px] whitespace-normal text-muted-foreground">
                            {container.running
                                ? t('learning:containers.summary-analyzing', {
                                      pending: container.pendingProposals,
                                      published: container.published,
                                  })
                                : t('learning:containers.summary', {
                                      pending: container.pendingProposals,
                                      published: container.published,
                                  })}
                        </small>
                    </Button>
                ))}
                {containers && !containers.length && <p className={MUTED}>{t('learning:containers.empty')}</p>}
            </nav>
            {selected && (
                <ContainerPanel
                    key={selected}
                    id={selected}
                    initial={seed?.admin && seed.open?.id === selected ? seed.open : undefined}
                />
            )}
        </div>
    );
}
