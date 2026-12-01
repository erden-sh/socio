import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import {
    FINISHED_PHASES,
    releasesThrough,
    UPDATE_STALE_MAX_DAYS,
    type FeedRelease,
    type UpdateFeedKind,
    type UpdatePhase,
    type UpdateStaleness,
    type UpdatesView,
} from '@socio/shared/updates/updates';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { IssueMarkdown } from '../issues/IssueMarkdown';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const dateTime = (value: number) => when.format(value);
/**
 * A toast for a failed request: the server's error in the reader's language
 * (`useErrorText`, docs/I18N.md "Error codes"), else `fallback`.
 */
function useFailed() {
    const message = useErrorText(['updates', 'common']);
    return (e: unknown, fallback: string) => toast.error(message(e, fallback));
}
// 16 px below md, so iOS doesn't zoom in on focus (CB-96).
const field =
    'h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30';

const bad = (phase: UpdatePhase) => phase === 'failed' || phase === 'rolled_back' || phase === 'rollback_failed';

/** The steps a release lists, as a short label. */
function useStepsLabel() {
    const { t } = useTranslation(['operator.updates']);
    return (release: FeedRelease) => {
        if (release.upgrading === null) {
            return t('operator.updates:steps.unavailable');
        }
        return release.upgrading.length
            ? t('operator.updates:steps.count', { count: release.upgrading.length })
            : t('operator.updates:steps.none');
    };
}

/**
 * The Platform page's "Updates" card (operators, CB-259): the running
 * build, the releases the configured feed has beyond it with their notes
 * and Upgrading steps, the feed's settings, and, with the updater sidecar,
 * a guided update: confirm the steps, then the app backs up and the
 * updater changes the image tags, checks health and rolls back on failure.
 * Polls while an update goes on; the app restarts in the middle of one.
 */
export function UpdatesCard() {
    const { t } = useTranslation(['operator.updates']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const ready = useOnDemand(['operator.updates']);
    const message = useErrorText(['updates', 'common']);
    // The latest failure toast, as latestT.
    const failed = useFailed();
    const latestFailed = useRef(failed);
    latestFailed.current = failed;
    const [view, setView] = useState<UpdatesView>();
    // Why the last load failed: put in words at render, once they're in.
    const [loadError, setLoadError] = useState<{ cause: unknown }>();
    const [busy, setBusy] = useState('');
    const [applying, setApplying] = useState<FeedRelease>();
    const load = useCallback(
        () =>
            api<UpdatesView>('/updates')
                .then((next) => {
                    setView(next);
                    setLoadError(undefined);
                })
                .catch((cause: unknown) => setLoadError({ cause })),
        [],
    );
    useEffect(() => void load(), [load]);
    const job = view?.updater.status?.job;
    const active =
        view?.preparing?.phase === 'backing_up' ||
        !!view?.check.running ||
        (!!job && !FINISHED_PHASES.includes(job.phase));
    // While an update goes on (the app goes away and comes back during it).
    useEffect(() => {
        if (!active) {
            return;
        }
        const timer = setInterval(() => void load(), 3000);
        return () => clearInterval(timer);
    }, [active, load]);
    const act = async (key: string, action: () => Promise<unknown>) => {
        setBusy(key);
        try {
            await action();
        } catch (e) {
            latestFailed.current(e, latestT.current('operator.updates:act-failed'));
        } finally {
            setBusy('');
            await load();
        }
    };
    const updaterBusy = active || !!busy;
    if (!ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="updates">
            <CardHeader>
                <CardTitle>{t('operator.updates:title')}</CardTitle>
                <CardDescription>{t('operator.updates:description')}</CardDescription>
                <CardAction>
                    <Button
                        variant="outline"
                        disabled={!view?.settings.feed || !!busy || !!view?.check.running}
                        onClick={() => act('check', () => api<UpdatesView>('/updates/check', 'POST'))}
                    >
                        {busy === 'check' || view?.check.running
                            ? t('operator.updates:checking')
                            : t('operator.updates:check-now')}
                    </Button>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm">
                {!view && !loadError && <Skeleton className="h-24" />}
                {loadError && (
                    <p className="text-destructive" role="status">
                        {active
                            ? t('operator.updates:restarting')
                            : message(loadError.cause, t('operator.updates:load-failed'))}
                    </p>
                )}
                {view && (
                    <>
                        <div className="grid gap-1" data-slot="updates-current">
                            <p className="m-0">
                                <Trans
                                    t={t}
                                    i18nKey="operator.updates:runs"
                                    context={view.current.commit ? 'commit' : undefined}
                                    values={{ version: view.current.version, commit: view.current.commit ?? '' }}
                                    components={{ strong: <strong /> }}
                                />
                            </p>
                            <CheckLine view={view} />
                            <UpdaterLine view={view} />
                        </div>
                        {view.stale && <StaleWarning stale={view.stale} version={view.current.version} />}
                        {view.preparing && (
                            <p
                                data-slot="updates-preparing"
                                className={
                                    view.preparing.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground'
                                }
                                role="status"
                            >
                                {view.preparing.phase === 'backing_up'
                                    ? t('operator.updates:preparing.backing-up', { target: view.preparing.target })
                                    : t('operator.updates:preparing.failed', {
                                          target: view.preparing.target,
                                          error: view.preparing.error ?? '',
                                      })}
                            </p>
                        )}
                        {job && <JobPanel view={view} />}
                        {view.available.length > 0 && (
                            <div className="grid gap-3" data-slot="updates-available">
                                {view.available.map((release) => (
                                    <ReleaseRow
                                        key={release.tag}
                                        release={release}
                                        canApply={view.updater.configured && !!view.updater.reachable}
                                        disabled={updaterBusy}
                                        autoTarget={view.autoTarget === release.tag}
                                        onApply={() => setApplying(release)}
                                    />
                                ))}
                            </div>
                        )}
                        <FeedSettings view={view} onSaved={setView} />
                    </>
                )}
            </CardContent>
            {applying && view && (
                <ApplyDialog
                    view={view}
                    release={applying}
                    onClose={() => setApplying(undefined)}
                    onStarted={() => {
                        setApplying(undefined);
                        void load();
                    }}
                />
            )}
        </Card>
    );
}

/**
 * The staleness warning (CB-323): a newer release is marked security, or
 * the newest came out more than the window after this one. A warning
 * only: nothing updates because of it.
 */
function StaleWarning({ stale, version }: { stale: UpdateStaleness; version: string }) {
    const { t } = useTranslation(['operator.updates']);
    const security = stale.reason === 'security';
    const values = { version, newest: stale.newest, window: stale.staleDays };
    return (
        <div
            role="status"
            data-slot="updates-stale"
            data-reason={stale.reason}
            className="grid gap-1 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"
        >
            <p className="m-0 font-medium">
                {security
                    ? t('operator.updates:stale.security', { tags: stale.security, count: stale.security.length })
                    : t('operator.updates:stale.behind', { count: stale.behindDays ?? 0, newest: stale.newest })}
            </p>
            <p className="m-0">
                {stale.behindDays !== undefined && stale.behindDays > 0
                    ? security
                        ? t('operator.updates:stale.came-out-security', { ...values, count: stale.behindDays })
                        : t('operator.updates:stale.came-out-age', { ...values, count: stale.behindDays })
                    : security
                      ? t('operator.updates:stale.older-security', values)
                      : t('operator.updates:stale.older-age', values)}
            </p>
        </div>
    );
}

function CheckLine({ view }: { view: UpdatesView }) {
    const { t } = useTranslation(['operator.updates']);
    const { check, settings } = view;
    if (!settings.feed) {
        return <p className="m-0 text-muted-foreground">{t('operator.updates:check.no-feed')}</p>;
    }
    return (
        <p
            className={check.ok === false ? 'm-0 text-destructive' : 'm-0 text-muted-foreground'}
            data-slot="updates-check"
        >
            {check.at === undefined
                ? t('operator.updates:check.not-yet')
                : check.ok
                  ? view.available.length
                      ? t('operator.updates:check.newer', { count: view.available.length })
                      : t('operator.updates:check.up-to-date')
                  : t('operator.updates:check.failed', { error: check.error ?? '' })}
            {check.at !== undefined && (
                <>
                    {' '}
                    <Trans
                        t={t}
                        i18nKey="operator.updates:check.checked"
                        components={{ when: <LocalTime value={check.at} format={dateTime} /> }}
                    />
                </>
            )}{' '}
            {settings.checkHours
                ? t('operator.updates:check.every', { count: settings.checkHours })
                : t('operator.updates:check.on-ask')}
        </p>
    );
}

function UpdaterLine({ view }: { view: UpdatesView }) {
    const { t } = useTranslation(['operator.updates']);
    const { updater } = view;
    if (!updater.configured) {
        return (
            <p className="m-0 text-muted-foreground" data-slot="updates-updater">
                {updater.error
                    ? t('operator.updates:updater.none-error', { error: updater.error ?? '' })
                    : t('operator.updates:updater.none')}
            </p>
        );
    }
    if (!updater.reachable) {
        return (
            <p className="m-0 text-destructive" data-slot="updates-updater">
                {t('operator.updates:updater.unreachable', { error: updater.error ?? '' })}
            </p>
        );
    }
    return (
        <p className="m-0 text-muted-foreground" data-slot="updates-updater">
            {t('operator.updates:updater.changes', {
                keys: updater.status?.tagKeys ?? [],
                stack: updater.status?.stack ?? '',
                context: view.backups.offsite ? 'offsite' : undefined,
            })}
        </p>
    );
}

function JobPanel({ view }: { view: UpdatesView }) {
    const { t } = useTranslation(['operator.updates']);
    const job = view.updater.status!.job!;
    const done = FINISHED_PHASES.includes(job.phase);
    return (
        <div className="grid gap-2 rounded-lg border p-3" data-slot="updates-job" data-phase={job.phase} role="status">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">
                    {done
                        ? t('operator.updates:job.last', { from: job.from, target: job.target })
                        : t('operator.updates:job.updating', { from: job.from, target: job.target })}
                </span>
                <Badge variant={bad(job.phase) ? 'destructive' : 'secondary'}>
                    {t(`operator.updates:phase.${job.phase}`)}
                </Badge>
                <span className="text-muted-foreground">
                    <LocalTime value={job.startedAt} format={dateTime} />
                    {job.requestedBy === 'auto' ? ` · ${t('operator.updates:job.automatic')}` : ''}
                </span>
            </div>
            {job.error && <p className="m-0 text-destructive">{job.error}</p>}
            <ol className="m-0 grid gap-0.5 pl-5 text-muted-foreground">
                {job.steps.slice(-6).map((step) => (
                    <li key={`${step.at}-${step.line}`} className="break-words">
                        {step.line}
                    </li>
                ))}
            </ol>
        </div>
    );
}

/** A release's Upgrading steps, as the sanitized Markdown they are written in. */
function StepList({ steps }: { steps: string[] }) {
    return (
        <div data-slot="update-step-list" className="break-words">
            <IssueMarkdown text={steps.map((step) => `- ${step}`).join('\n')} />
        </div>
    );
}

function ReleaseRow({
    release,
    canApply,
    disabled,
    autoTarget,
    onApply,
}: {
    release: FeedRelease;
    canApply: boolean;
    disabled: boolean;
    autoTarget: boolean;
    onApply: () => void;
}) {
    const { t } = useTranslation(['operator.updates']);
    const stepsLabel = useStepsLabel();
    const [open, setOpen] = useState(false);
    const steps = release.upgrading;
    return (
        <div className="grid gap-2 rounded-lg border p-3" data-slot="update-release" data-tag={release.tag}>
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{release.tag}</span>
                {release.date && <span className="text-muted-foreground">{release.date}</span>}
                <Badge variant={steps === null || steps.length ? 'outline' : 'secondary'}>{stepsLabel(release)}</Badge>
                {release.security && <Badge variant="destructive">{t('operator.updates:release.security')}</Badge>}
                {autoTarget && <Badge>{t('operator.updates:release.auto-target')}</Badge>}
                {canApply && (
                    <Button
                        className="ml-auto"
                        size="sm"
                        disabled={disabled}
                        aria-label={t('operator.updates:release.update-to', { tag: release.tag })}
                        onClick={onApply}
                    >
                        {t('operator.updates:release.update-to', { tag: release.tag })}
                    </Button>
                )}
            </div>
            {release.title && release.title !== release.tag && <p className="m-0 break-words">{release.title}</p>}
            {steps && steps.length > 0 && (
                <div data-slot="update-steps">
                    <p className="m-0 font-medium">{t('operator.updates:release.upgrading')}</p>
                    <StepList steps={steps} />
                </div>
            )}
            {release.notesMarkdown ? (
                <div>
                    <Button
                        variant="link"
                        size="sm"
                        className="h-auto px-0"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                    >
                        {open ? t('operator.updates:release.hide-notes') : t('operator.updates:release.read-notes')}
                    </Button>
                    {open && (
                        <div className="mt-2 max-h-96 overflow-y-auto rounded-md bg-muted/40 p-3">
                            <IssueMarkdown text={release.notesMarkdown} />
                        </div>
                    )}
                </div>
            ) : (
                <p className="m-0 text-muted-foreground">{t('operator.updates:release.no-notes')}</p>
            )}
            {release.url && (
                <a
                    href={release.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="w-fit text-primary underline-offset-4 hover:underline"
                >
                    {t('operator.updates:release.on-github')}
                </a>
            )}
        </div>
    );
}

function ApplyDialog({
    view,
    release,
    onClose,
    onStarted,
}: {
    view: UpdatesView;
    release: FeedRelease;
    onClose: () => void;
    onStarted: () => void;
}) {
    const { t } = useTranslation(['operator.updates']);
    const through = releasesThrough(view.available, view.current.version, release.version);
    const needs = through.some((item) => item.upgrading === null || item.upgrading.length > 0);
    const failed = useFailed();
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const start = async () => {
        setBusy(true);
        try {
            await api('/updates/apply', 'POST', {
                tag: release.tag,
                ...(needs ? { confirmUpgrading: confirmed } : {}),
            });
            toast.success(t('operator.updates:apply.started', { tag: release.tag }));
            onStarted();
        } catch (e) {
            failed(e, t('operator.updates:apply.failed'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t('operator.updates:apply.title', { tag: release.tag })}</DialogTitle>
                    <DialogDescription>
                        {t('operator.updates:apply.description', {
                            version: view.current.version,
                            keys: view.updater.status?.tagKeys ?? [],
                            tag: release.tag,
                            context: view.backups.offsite ? 'offsite' : undefined,
                        })}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3 text-sm" data-slot="apply-steps">
                    {through.map((item) => (
                        <div key={item.tag} className="grid gap-1">
                            <p className="m-0 font-medium">
                                {item.upgrading === null
                                    ? t('operator.updates:apply.through.unavailable', { tag: item.tag })
                                    : item.upgrading.length
                                      ? t('operator.updates:apply.through.count', {
                                            tag: item.tag,
                                            count: item.upgrading.length,
                                        })
                                      : t('operator.updates:apply.through.none', { tag: item.tag })}
                            </p>
                            {item.upgrading === null ? (
                                <p className="m-0 text-muted-foreground">{t('operator.updates:apply.notes-missing')}</p>
                            ) : (
                                item.upgrading.length > 0 && <StepList steps={item.upgrading} />
                            )}
                        </div>
                    ))}
                </div>
                {needs && (
                    <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                            checked={confirmed}
                            onCheckedChange={(value) => setConfirmed(value === true)}
                            aria-label={t('operator.updates:apply.confirm-label')}
                            className="mt-0.5"
                        />
                        {t('operator.updates:apply.confirm')}
                    </label>
                )}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        {t('operator.updates:apply.cancel')}
                    </Button>
                    <Button disabled={busy || (needs && !confirmed)} onClick={start}>
                        {busy
                            ? t('operator.updates:apply.starting')
                            : t('operator.updates:apply.start', { tag: release.tag })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function FeedSettings({ view, onSaved }: { view: UpdatesView; onSaved: (view: UpdatesView) => void }) {
    const { t } = useTranslation(['operator.updates']);
    const { settings } = view;
    const [kind, setKind] = useState<UpdateFeedKind | ''>(settings.feed?.kind ?? '');
    const [repository, setRepository] = useState(settings.feed?.repository ?? '');
    const [token, setToken] = useState('');
    const [removeToken, setRemoveToken] = useState(false);
    const [hours, setHours] = useState(String(settings.checkHours));
    const [autoApply, setAutoApply] = useState(settings.autoApply);
    const [staleDays, setStaleDays] = useState(String(settings.staleDays));
    const [saving, setSaving] = useState(false);
    const failed = useFailed();
    const save = async (event: FormEvent) => {
        event.preventDefault();
        setSaving(true);
        try {
            const next = await api<UpdatesView>('/updates/settings', 'PUT', {
                feed: kind ? { kind, repository: repository.trim() } : null,
                checkHours: Number(hours),
                autoApply,
                staleDays: Number(staleDays),
                ...(token.trim() ? { token: token.trim() } : removeToken ? { token: null } : {}),
            });
            setToken('');
            setRemoveToken(false);
            onSaved(next);
            toast.success(t('operator.updates:feed.saved'));
        } catch (e) {
            failed(e, t('operator.updates:feed.save-failed'));
        } finally {
            setSaving(false);
        }
    };
    const reset = async () => {
        setSaving(true);
        try {
            const next = await api<UpdatesView>('/updates/settings', 'PUT', {
                reset: true,
            });
            setKind(next.settings.feed?.kind ?? '');
            setRepository(next.settings.feed?.repository ?? '');
            setHours(String(next.settings.checkHours));
            setAutoApply(next.settings.autoApply);
            setStaleDays(String(next.settings.staleDays));
            onSaved(next);
        } catch (e) {
            failed(e, t('operator.updates:feed.reset-failed'));
        } finally {
            setSaving(false);
        }
    };
    const tokenLine = t(`operator.updates:feed.token-line.${view.token}`);
    return (
        <form className="grid gap-3 rounded-lg border p-3" onSubmit={save} data-slot="updates-settings">
            <p className="m-0 font-medium">{t('operator.updates:feed.title')}</p>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
                <label className="grid gap-1">
                    {t('operator.updates:feed.source')}
                    <select
                        data-slot="native-select"
                        className={field}
                        value={kind}
                        onChange={(e) => setKind(e.target.value as UpdateFeedKind | '')}
                    >
                        <option value="">{t('operator.updates:feed.none')}</option>
                        <option value="github">{t('operator.updates:feed.github')}</option>
                        <option value="ghcr">{t('operator.updates:feed.ghcr')}</option>
                    </select>
                </label>
                <label className="grid gap-1">
                    {kind === 'ghcr' ? t('operator.updates:feed.image') : t('operator.updates:feed.repository')}
                    <Input
                        value={repository}
                        disabled={!kind}
                        required={!!kind}
                        maxLength={300}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(e) => setRepository(e.target.value)}
                        placeholder={t('operator.updates:feed.repository-placeholder')}
                    />
                </label>
            </div>
            <label className="grid gap-1">
                {t('operator.updates:feed.token')}
                <Input
                    type="password"
                    autoComplete="off"
                    value={token}
                    disabled={!kind || removeToken}
                    maxLength={1000}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={
                        view.token === 'settings'
                            ? t('operator.updates:feed.token-saved-placeholder')
                            : t('operator.updates:feed.token-placeholder')
                    }
                />
                <span className="text-muted-foreground">
                    {tokenLine}{' '}
                    {t('operator.updates:feed.token-goes', { host: kind === 'ghcr' ? 'ghcr.io' : 'api.github.com' })}
                </span>
            </label>
            {view.token === 'settings' && (
                <label className="flex items-center gap-2">
                    <Switch checked={removeToken} onCheckedChange={setRemoveToken} />
                    {t('operator.updates:feed.remove-token')}
                </label>
            )}
            <label className="grid gap-1 sm:max-w-xs">
                {t('operator.updates:feed.hours')}
                <Input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={168}
                    required
                    value={hours}
                    onChange={(e) => setHours(e.target.value)}
                />
                <span className="text-muted-foreground">{t('operator.updates:feed.hours-hint')}</span>
            </label>
            <label className="grid gap-1 sm:max-w-xs">
                {t('operator.updates:feed.stale-days')}
                <Input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={UPDATE_STALE_MAX_DAYS}
                    required
                    value={staleDays}
                    onChange={(e) => setStaleDays(e.target.value)}
                />
                <span className="text-muted-foreground">{t('operator.updates:feed.stale-hint')}</span>
            </label>
            <label className="flex items-start gap-2">
                <Switch
                    checked={autoApply}
                    onCheckedChange={setAutoApply}
                    disabled={!view.updater.configured}
                    className="mt-0.5"
                />
                <span className="grid gap-0.5">
                    {t('operator.updates:feed.auto')}
                    <span className="text-muted-foreground">
                        {t('operator.updates:feed.auto-hint')}
                        {!view.updater.configured && ` ${t('operator.updates:feed.needs-updater')}`}
                    </span>
                </span>
            </label>
            <div className="flex flex-wrap justify-end gap-2">
                {settings.source === 'settings' && (
                    <Button type="button" variant="ghost" disabled={saving} onClick={reset}>
                        {t('operator.updates:feed.use-environment')}
                    </Button>
                )}
                <Button type="submit" disabled={saving}>
                    {saving ? t('operator.updates:feed.saving') : t('operator.updates:feed.save')}
                </Button>
            </div>
        </form>
    );
}
