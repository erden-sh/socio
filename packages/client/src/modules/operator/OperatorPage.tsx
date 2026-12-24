import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { InferenceBackendView, OperatorInferenceState } from '@socio/shared/inference';
import { dateTimeFormat } from '@socio/shared/locale';
import type { ForceStopResult, OperatorWork, RunningWork } from '@socio/shared/operator';

import { useRevalidateOn } from '../../hooks/use-tab-refresh';
import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { useLoaderSeed } from '../../lib/page-loader';
import { groupOf } from '../settings/sections';
import { SettingsLayout } from '../settings/SettingsLayout';

import { backendPath, inputOf } from './BackendEditor';
import { CloudConnectionCard } from './CloudConnectionCard';
import { ContinuousCopyCard } from './ContinuousCopyCard';
import { DomainsCard } from './DomainsCard';
import { PageSearchCard } from './PageSearchCard';
import { ReplyReportsCard } from './ReplyReportsCard';
import { UpdatesCard } from './UpdatesCard';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
const dateTime = (value: number) => when.format(value);

/**
 * The Platform page's cards that load their words on demand (no route
 * inlines them): the route's clientLoader preloads them with its data.
 */
export const PLATFORM_ON_DEMAND = [
    'operator.updates',
    'operator.cloud',
    'operator.domains',
    'operator.data',
    'operator.work',
    // The Continuous copy card's line (setup-lines.ts).
    'settings.backups',
] as const;

/**
 * A toast for a failed request: the server's error in the reader's language
 * (`useErrorText`, docs/I18N.md "Error codes"), else `fallback`.
 */
function useFailed() {
    const message = useErrorText(['operator', 'bundle', 'backup']);
    return (e: unknown, fallback: string) => toast.error(message(e, fallback));
}
// Native selects; `data-slot` keeps the legacy element styles off them.
// 16 px below md, so iOS doesn't zoom in on focus (CB-96); full width, so
// a long model name doesn't widen the page on a phone.
const field =
    'h-9 w-full rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30';

/** What a backend's capabilities come to, in a line. */
function useCapabilityLine() {
    const { t } = useTranslation(['operator']);
    return (backend: InferenceBackendView) => {
        const { acceptsImages, maxImages, maxCompletionTokens, contextWindow } = backend.capabilities;
        // The window turns use (socio-136); an older server sends only the stored one.
        const window = backend.contextWindow ?? {
            tokens: contextWindow ?? 32_768,
            source: contextWindow ? ('stored' as const) : ('default' as const),
        };
        return [
            acceptsImages ? t('operator:backends.images', { max: maxImages ?? 4 }) : t('operator:backends.text-only'),
            t('operator:backends.completion', { count: maxCompletionTokens ?? 2200 }),
            window.source === 'environment'
                ? t('operator:backends.context-environment', { tokens: window.tokens })
                : window.source === 'default'
                  ? t('operator:backends.context-default', { tokens: window.tokens })
                  : t('operator:backends.context', { tokens: window.tokens }),
        ].join(' · ');
    };
}

/** The running work a force stop would end, as short phrases (operator.work). */
function useWorkLines() {
    const { t } = useTranslation(['operator.work']);
    return (work: RunningWork) => [
        t('operator.work:running.turns', { count: work.turns }),
        t('operator.work:running.scheduled', { count: work.scheduledTasks }),
        t('operator.work:running.computer', { count: work.computerActions }),
        t('operator.work:running.jobs', { count: work.jobRuns ?? 0 }),
    ];
}

/**
 * `/settings/operator` (operators only; the registry sends everyone else
 * home and the server answers 403): the inference backends Dots run on,
 * which one is the default, and the subscriptions users may connect.
 * Selection is manual: no failover between backends. The Updates card
 * shows newer releases and, with the updater, applies one (CB-259). The Domains card
 * sets up the app's host names (NPM and Cloudflare); the Page search card
 * shows search timings by day. In development
 * (`APP_ENV=development`) it says so and can stop all running work.
 */
export function OperatorPage({
    initial,
}: {
    /** The inference settings from the page's loader. */
    initial?: OperatorInferenceState;
} = {}) {
    const { t } = useTranslation(['operator']);
    // The latest t, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    // The same for the failure toast.
    const failed = useFailed();
    const latestFailed = useRef(failed);
    latestFailed.current = failed;
    const capabilityLine = useCapabilityLine();
    const [state, setState] = useState<OperatorInferenceState | undefined>(initial);
    const seeded = useRef(!!initial);
    // Another tab (or operator) changed a backend or a setting, or this tab
    // came back: the loader runs again, and its state replaces this one.
    useRevalidateOn('setup');
    useLoaderSeed(initial, setState);
    const [work, setWork] = useState<OperatorWork>();
    const [stopping, setStopping] = useState(false);
    const loadWork = useCallback(
        () =>
            api<OperatorWork>('/operator/work')
                .then(setWork)
                .catch((e) => latestFailed.current(e, latestT.current('operator:work-load-failed'))),
        [],
    );
    useEffect(() => void loadWork(), [loadWork]);
    const [busy, setBusy] = useState('');
    const load = useCallback(
        () =>
            api<OperatorInferenceState>('/inference')
                .then(setState)
                .catch((e) => latestFailed.current(e, latestT.current('operator:load-failed'))),
        [],
    );
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
            return;
        }
        void load();
    }, [load]);
    const act = async (key: string, action: () => Promise<unknown>) => {
        setBusy(key);
        try {
            await action();
        } catch (e) {
            latestFailed.current(e, latestT.current('operator:save-failed'));
        } finally {
            setBusy('');
            await load();
        }
    };
    const settings = (body: {
        defaultBackendId?: string | null;
        allowedByoKinds?: string[];
        byoModels?: Record<string, string | null>;
    }) => api('/inference/settings', 'PUT', body);
    return (
        <SettingsLayout group={groupOf('operator')}>
            <div className="flex items-start justify-between gap-4">
                <p className="m-0 text-sm text-muted-foreground">{t('operator:intro')}</p>
                {work?.environment === 'development' && (
                    <Badge variant="outline" data-part="environment-badge" title={t('operator:development.title')}>
                        {t('operator:development.badge')}
                    </Badge>
                )}
            </div>
            <div className="grid gap-6">
                <Card>
                    <CardHeader>
                        <CardTitle>{t('operator:backends.title')}</CardTitle>
                        <CardDescription>{t('operator:backends.description')}</CardDescription>
                        <CardAction>
                            <Button asChild>
                                <Link to={backendPath()}>{t('operator:backends.add')}</Link>
                            </Button>
                        </CardAction>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                        {!state && <Skeleton className="h-24" />}
                        {state && !state.backends.length && (
                            <p className="text-sm text-muted-foreground">{t('operator:backends.empty')}</p>
                        )}
                        {state?.backends.map((backend) => (
                            <div
                                key={backend.id}
                                data-slot="backend-row"
                                data-backend={backend.label}
                                className="grid gap-2 rounded-lg border p-4 text-sm"
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{backend.label}</span>
                                    <Badge variant={backend.status === 'ready' ? 'secondary' : 'destructive'}>
                                        {t(`operator:backends.status.${backend.status}`)}
                                    </Badge>
                                    {backend.isDefault && <Badge>{t('operator:backends.default')}</Badge>}
                                    <label className="ml-auto flex items-center gap-2 text-muted-foreground">
                                        {t('operator:backends.enabled')}
                                        <Switch
                                            aria-label={t('operator:backends.enable', { label: backend.label })}
                                            checked={backend.enabled}
                                            disabled={!!busy}
                                            onCheckedChange={(enabled) =>
                                                act(`enable:${backend.id}`, () =>
                                                    api(`/inference/backends/${backend.id}`, 'PUT', {
                                                        ...inputOf(backend),
                                                        enabled,
                                                    }),
                                                )
                                            }
                                        />
                                    </label>
                                </div>
                                <div className="text-muted-foreground">
                                    <code className="break-all">{backend.config.baseUrl}</code> · {backend.config.model}{' '}
                                    · {capabilityLine(backend)} ·{' '}
                                    {backend.hasApiKey
                                        ? t('operator:backends.key-stored')
                                        : t('operator:backends.no-key')}
                                </div>
                                {!!backend.contextWindow?.environmentTokens && (
                                    // A smaller saved window wins over MODEL_CONTEXT_WINDOW (socio-182);
                                    // an older server leaves the field out, and so the hint.
                                    <p data-slot="backend-window-hint" className="text-amber-700 dark:text-amber-400">
                                        {t('operator:backends.context-saved-wins', {
                                            tokens: backend.contextWindow.tokens,
                                            environment: backend.contextWindow.environmentTokens,
                                        })}
                                    </p>
                                )}
                                {backend.lastTest && (
                                    <p
                                        data-slot="backend-test"
                                        className={
                                            backend.lastTest.ok
                                                ? 'text-emerald-700 dark:text-emerald-400'
                                                : 'text-destructive'
                                        }
                                    >
                                        <Trans
                                            t={t}
                                            i18nKey={
                                                backend.lastTest.ok
                                                    ? 'operator:backends.test-passed'
                                                    : 'operator:backends.test-failed'
                                            }
                                            values={{ detail: backend.lastTest.detail }}
                                            components={{
                                                muted: <span className="text-muted-foreground" />,
                                                when: <LocalTime value={backend.lastTest.at} format={dateTime} />,
                                            }}
                                        />
                                    </p>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        aria-label={t('operator:backends.test-label', { label: backend.label })}
                                        disabled={!!busy}
                                        onClick={() =>
                                            act(`test:${backend.id}`, () =>
                                                api(`/inference/backends/${backend.id}/test`, 'POST'),
                                            )
                                        }
                                    >
                                        {busy === `test:${backend.id}`
                                            ? t('operator:backends.testing')
                                            : t('operator:backends.test')}
                                    </Button>
                                    <Button variant="outline" size="sm" asChild>
                                        <Link
                                            to={backendPath(backend.id)}
                                            aria-label={t('operator:backends.edit-label', { label: backend.label })}
                                        >
                                            {t('operator:backends.edit')}
                                        </Link>
                                    </Button>
                                    {!backend.isDefault && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            aria-label={t('operator:backends.make-default-label', {
                                                label: backend.label,
                                            })}
                                            disabled={!!busy}
                                            onClick={() =>
                                                act(`default:${backend.id}`, () =>
                                                    settings({ defaultBackendId: backend.id }),
                                                )
                                            }
                                        >
                                            {t('operator:backends.make-default')}
                                        </Button>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        aria-label={t('operator:backends.delete-label', { label: backend.label })}
                                        disabled={!!busy}
                                        onClick={() => {
                                            if (
                                                globalThis.confirm(
                                                    t('operator:backends.confirm-delete', {
                                                        label: backend.label,
                                                        context: backend.isDefault ? 'default' : undefined,
                                                    }),
                                                )
                                            ) {
                                                void act(`delete:${backend.id}`, () =>
                                                    api(`/inference/backends/${backend.id}`, 'DELETE'),
                                                );
                                            }
                                        }}
                                    >
                                        {t('operator:backends.delete')}
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </CardContent>
                </Card>
                <Card>
                    <CardHeader>
                        <CardTitle>{t('operator:byo.title')}</CardTitle>
                        <CardDescription>{t('operator:byo.description')}</CardDescription>
                    </CardHeader>
                    <CardContent className="grid gap-3 text-sm">
                        {state && !state.byoKinds.length && (
                            <p className="text-muted-foreground">{t('operator:byo.empty')}</p>
                        )}
                        {state?.byoKinds.map((kind) => (
                            <div
                                key={kind.id}
                                data-slot="byo-kind"
                                data-kind={kind.id}
                                className="grid gap-3 rounded-lg border p-4"
                            >
                                <label className="flex items-center gap-3">
                                    <span className="grid flex-1 gap-0.5">
                                        <span className="font-medium">{kind.label}</span>
                                        <span className="text-muted-foreground">{kind.description}</span>
                                    </span>
                                    <Switch
                                        aria-label={t('operator:byo.allow', { label: kind.label })}
                                        checked={kind.allowed}
                                        disabled={!!busy}
                                        onCheckedChange={(allowed) =>
                                            act(`kind:${kind.id}`, () =>
                                                settings({
                                                    allowedByoKinds: state.byoKinds
                                                        .filter((entry) =>
                                                            entry.id === kind.id ? allowed : entry.allowed,
                                                        )
                                                        .map((entry) => entry.id),
                                                }),
                                            )
                                        }
                                    />
                                </label>
                                {kind.models && (
                                    <label className="grid gap-1">
                                        <span className="font-medium">{t('operator:byo.model')}</span>
                                        <select
                                            data-slot="native-select"
                                            aria-label={t('operator:byo.model-label', { label: kind.label })}
                                            className={`${field} min-w-0`}
                                            value={kind.models.selected}
                                            disabled={!!busy}
                                            onChange={(event) => {
                                                const model = event.target.value;
                                                void act(`model:${kind.id}`, () =>
                                                    settings({ byoModels: { [kind.id]: model } }),
                                                );
                                            }}
                                        >
                                            {kind.models.choices.map((choice) => (
                                                <option key={choice.id} value={choice.id}>
                                                    {t('operator:byo.choice', {
                                                        label: choice.label,
                                                        context:
                                                            choice.id === kind.models!.default ? 'default' : undefined,
                                                    })}
                                                    {choice.description ? ` · ${choice.description}` : ''}
                                                </option>
                                            ))}
                                        </select>
                                        {kind.models.help && (
                                            <span className="text-muted-foreground">{kind.models.help}</span>
                                        )}
                                    </label>
                                )}
                            </div>
                        ))}
                    </CardContent>
                </Card>
            </div>
            <UpdatesCard />
            <CloudConnectionCard />
            <ReplyReportsCard />
            <DomainsCard />
            <PageSearchCard />
            <ContinuousCopyCard />
            {work?.forceStop && (
                <RunningWorkCard
                    work={work}
                    onStop={() => {
                        void loadWork();
                        setStopping(true);
                    }}
                />
            )}
            {stopping && work && (
                <ForceStopDialog
                    work={work.work}
                    onClose={() => setStopping(false)}
                    onStopped={() => {
                        setStopping(false);
                        void loadWork();
                    }}
                />
            )}
        </SettingsLayout>
    );
}

/** The development-only card that stops all running work (operator.work, on demand). */
function RunningWorkCard({ work, onStop }: { work: OperatorWork; onStop: () => void }) {
    const { t } = useTranslation(['operator.work']);
    const ready = useOnDemand(['operator.work']);
    const workLines = useWorkLines();
    if (!ready) {
        return null;
    }
    return (
        <Card className="mt-6" data-slot="running-work">
            <CardHeader>
                <CardTitle>{t('operator.work:title')}</CardTitle>
                <CardDescription>
                    {t('operator.work:description')}
                    {work.draining && ` ${t('operator.work:draining')}`}
                </CardDescription>
                <CardAction>
                    <Button variant="destructive" onClick={onStop}>
                        {t('operator.work:stop-all')}
                    </Button>
                </CardAction>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">{workLines(work.work).join(' · ')}</CardContent>
        </Card>
    );
}

/** Confirms a force stop, with what is running and whether to hold new work. */
function ForceStopDialog({
    work,
    onClose,
    onStopped,
}: {
    work: RunningWork;
    onClose: () => void;
    onStopped: () => void;
}) {
    const { t } = useTranslation(['operator.work']);
    const ready = useOnDemand(['operator.work']);
    const workLines = useWorkLines();
    const failed = useFailed();
    const [hold, setHold] = useState(true);
    const [busy, setBusy] = useState(false);
    /** The result toast's line. */
    const stoppedLine = (result: ForceStopResult) => {
        const parts: string[] = [];
        if (result.turns) {
            parts.push(t('operator.work:stopped.turns', { count: result.turns }));
        }
        if (result.scheduledTasks) {
            parts.push(t('operator.work:stopped.scheduled', { count: result.scheduledTasks }));
        }
        if (result.computerActions) {
            parts.push(t('operator.work:stopped.computer', { count: result.computerActions }));
        }
        if (result.jobRuns) {
            parts.push(t('operator.work:stopped.jobs', { count: result.jobRuns }));
        }
        return parts.length ? t('operator.work:stopped.line', { items: parts }) : t('operator.work:stopped.nothing');
    };
    const stop = async () => {
        setBusy(true);
        try {
            const result = await api<ForceStopResult>('/operator/force-stop', 'POST', { hold });
            toast.success(stoppedLine(result));
            onStopped();
        } catch (e) {
            failed(e, t('operator.work:dialog.failed'));
        } finally {
            setBusy(false);
        }
    };
    if (!ready) {
        return null;
    }
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t('operator.work:dialog.title')}</DialogTitle>
                    <DialogDescription>{t('operator.work:dialog.description')}</DialogDescription>
                </DialogHeader>
                <ul className="grid gap-1 text-sm" data-slot="force-stop-counts">
                    {workLines(work).map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
                <label className="flex items-center gap-2 text-sm">
                    <Switch checked={hold} onCheckedChange={setHold} />
                    {t('operator.work:dialog.hold')}
                </label>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        {t('operator.work:dialog.cancel')}
                    </Button>
                    <Button variant="destructive" disabled={busy} onClick={stop}>
                        {busy ? t('operator.work:dialog.stopping') : t('operator.work:dialog.stop')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
