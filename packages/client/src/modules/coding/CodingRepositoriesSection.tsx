import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    CODING_GIT_LIMIT_BOUNDS,
    validCodingRepository,
    type CodingGitLimits,
    type CodingRepositoriesView,
    type CodingRepositoryCheck,
    type CodingRepositoryInput,
    type CodingRepositoryView,
} from '@socio/shared/coding/coding-repos';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { SettingsCard } from '../settings/AccountSettings';
import { SaveError, SaveStatusNote, useAutosave } from '../settings/autosave';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

/**
 * Settings → Coding → Repositories (CB-239, CB-267), for
 * admins: the repositories coding sessions and extractions may use, each
 * with its base branches, branch prefix, push (after the checklist), who
 * may use it, and extraction; and
 * the Git proxy's limits, in the Coding settings section (the
 * outside-provider models a repository allows are its Models card). The
 * server answers 404 while the coding flags are off; then nothing shows.
 */

/** The base branches field's example: a branch name, the same in every language. */
const BASE_EXAMPLE = 'main';

const list = (text: string) =>
    text
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

/** The Git proxy's limits, in the order the form shows them (their labels: coding.repositories). */
const LIMIT_KEYS = [
    'gitRequestsPerMinute',
    'tokensPerHour',
    'tokensPerSessionHour',
    'extractMaxMb',
    'extractMaxFiles',
    'extractRetentionHours',
] as const satisfies ReadonlyArray<keyof CodingGitLimits>;

/**
 * Throws why `api` couldn't save, in the reader's words (`useErrorText`;
 * `fallback` without a reason), for useAutosave to show.
 */
async function saving<T>(request: Promise<T>, fallback: string, message: ReturnType<typeof useErrorText>) {
    try {
        return await request;
    } catch (failure) {
        throw new Error(message(failure, fallback));
    }
}

/**
 * A repository's settings, saved as they change (CB-308): the text fields
 * when they lose focus, the checkboxes at once. Push goes on only with
 * Turn on push, once the admin confirms the checklist; push changes offer
 * no Undo, which would skip that confirmation.
 */
function RepositoryCard({
    repository,
    checklist,
    onChange,
}: {
    repository: CodingRepositoryView;
    checklist: readonly string[];
    onChange: (view: CodingRepositoriesView) => void;
}) {
    const { t } = useTranslation(['coding.repositories']);
    const message = useErrorText(['coding', 'github']);
    const id = repository.repository.replace(/[^A-Za-z0-9]/g, '-');
    const name = repository.repository;
    const path = `/gateway/repositories/${name}`;
    const auto = useAutosave(
        {
            bases: repository.baseBranches.join(', '),
            prefix: repository.branchPrefix,
            users: (repository.users ?? []).join(', '),
            push: repository.push,
            extraction: repository.extraction,
            standing: repository.standingExtraction,
        },
        async (values) => {
            const users = list(values.users);
            const body: CodingRepositoryInput = {
                baseBranches: list(values.bases),
                branchPrefix: values.prefix.trim(),
                users: users.length ? users : null,
                push: values.push,
                // Only Turn on push, after the checklist, saves push on.
                ...(values.push && !repository.push ? { pushChecklistConfirmed: true } : {}),
                extraction: values.extraction,
                standingExtraction: values.extraction && values.standing,
            };
            onChange(
                await saving(
                    api<CodingRepositoriesView>(path, 'PUT', body),
                    t('coding.repositories:save-failed'),
                    message,
                ),
            );
        },
    );
    /** Push chosen, waiting for the checklist. */
    const [wantPush, setWantPush] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState('');
    const turningPushOn = wantPush && !auto.value.push;
    const commit = () => {
        auto.edit({
            bases: list(auto.value.bases).join(', '),
            prefix: auto.value.prefix.trim(),
            users: list(auto.value.users).join(', '),
        });
        void auto.commit(t('coding.repositories:saved', { name }));
    };
    const remove = async () => {
        setBusy(true);
        auto.setError('');
        try {
            onChange(await api<CodingRepositoriesView>(path, 'DELETE'));
            toast.success(t('coding.repositories:removed', { name }));
        } catch (failure) {
            auto.setError(message(failure, t('coding.repositories:remove-failed')));
            setBusy(false);
        }
    };
    const check = async () => {
        setBusy(true);
        try {
            setNote((await api<CodingRepositoryCheck>(`${path}/check`)).message);
        } catch (failure) {
            setNote(message(failure, t('coding.repositories:check-failed')));
        }
        setBusy(false);
    };
    return (
        <li className="grid gap-3 rounded-lg border p-4" data-slot="coding-repository">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h4 className="font-medium break-all">{name}</h4>
                    <SaveStatusNote status={auto.status} />
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void check()}>
                        {t('coding.repositories:check')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void remove()}>
                        {t('coding.repositories:remove')}
                    </Button>
                </div>
            </div>
            {note && (
                <p className="text-muted-foreground" role="status">
                    {note}
                </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                    <label htmlFor={`${id}-bases`} className="font-medium">
                        {t('coding.repositories:bases')}
                    </label>
                    <Input
                        id={`${id}-bases`}
                        value={auto.value.bases}
                        placeholder={BASE_EXAMPLE}
                        spellCheck={false}
                        onChange={(event) => auto.edit({ bases: event.target.value })}
                        onBlur={commit}
                    />
                </div>
                <div className="grid gap-1.5">
                    <label htmlFor={`${id}-prefix`} className="font-medium">
                        {t('coding.repositories:prefix')}
                    </label>
                    <Input
                        id={`${id}-prefix`}
                        value={auto.value.prefix}
                        spellCheck={false}
                        onChange={(event) => auto.edit({ prefix: event.target.value })}
                        onBlur={commit}
                    />
                </div>
                <div className="grid gap-1.5">
                    <label htmlFor={`${id}-users`} className="font-medium">
                        {t('coding.repositories:users')}
                    </label>
                    <Input
                        id={`${id}-users`}
                        value={auto.value.users}
                        spellCheck={false}
                        onChange={(event) => auto.edit({ users: event.target.value })}
                        onBlur={commit}
                    />
                </div>
            </div>
            <div className="grid gap-2">
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={auto.value.push || wantPush}
                        onCheckedChange={(value) => {
                            if (value === true) {
                                setWantPush(true);
                                return;
                            }
                            setWantPush(false);
                            setConfirmed(false);
                            if (auto.value.push) {
                                void auto.change({ push: false }, t('coding.repositories:push-off', { name }), false);
                            }
                        }}
                    />
                    {t('coding.repositories:push')}
                </label>
                {turningPushOn && (
                    <div className="grid gap-2 rounded-lg bg-muted p-3" data-slot="push-checklist">
                        <p>{t('coding.repositories:checklist')}</p>
                        <ul className="list-disc pl-5">
                            {checklist.map((item) => (
                                <li key={item}>{item}</li>
                            ))}
                        </ul>
                        <label className="flex items-center gap-2">
                            <Checkbox checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} />
                            {t('coding.repositories:confirmed')}
                        </label>
                        <div>
                            <Button
                                type="button"
                                size="sm"
                                disabled={!confirmed || auto.status === 'saving'}
                                onClick={() => {
                                    setWantPush(false);
                                    setConfirmed(false);
                                    void auto.change({ push: true }, t('coding.repositories:push-on', { name }), false);
                                }}
                            >
                                {t('coding.repositories:turn-on-push')}
                            </Button>
                        </div>
                    </div>
                )}
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={auto.value.extraction}
                        onCheckedChange={(value) =>
                            void auto.change(
                                { extraction: value === true },
                                value === true
                                    ? t('coding.repositories:extraction-on', { name })
                                    : t('coding.repositories:extraction-off', { name }),
                            )
                        }
                    />
                    {t('coding.repositories:extraction')}
                </label>
                <label className="flex items-center gap-2">
                    <Checkbox
                        checked={auto.value.extraction && auto.value.standing}
                        disabled={!auto.value.extraction}
                        onCheckedChange={(value) =>
                            void auto.change(
                                { standing: value === true },
                                value === true
                                    ? t('coding.repositories:standing-on', { name })
                                    : t('coding.repositories:standing-off', { name }),
                            )
                        }
                    />
                    {t('coding.repositories:standing')}
                </label>
            </div>
            <SaveError error={auto.error} />
        </li>
    );
}

/** The Git proxy's limits, saved as they change (CB-308). */
function LimitsForm({
    view,
    onChange,
}: {
    view: CodingRepositoriesView;
    onChange: (view: CodingRepositoriesView) => void;
}) {
    const { t } = useTranslation(['coding.repositories']);
    const message = useErrorText(['coding', 'github']);
    const keys = LIMIT_KEYS;
    const auto = useAutosave(
        Object.fromEntries(keys.map((key) => [key, String(view.limits[key])])) as Record<keyof CodingGitLimits, string>,
        async (values) =>
            onChange(
                await saving(
                    api<CodingRepositoriesView>(
                        '/gateway/git-limits',
                        'PUT',
                        Object.fromEntries(keys.map((key) => [key, Number(values[key])])),
                    ),
                    t('coding.repositories:save-failed'),
                    message,
                ),
            ),
    );
    const commit = () =>
        void auto.commit(t('coding.repositories:limits.saved'), (values) => {
            for (const key of keys) {
                const value = Number(values[key].trim() || NaN);
                const { min, max } = CODING_GIT_LIMIT_BOUNDS[key];
                if (!Number.isInteger(value) || value < min || value > max) {
                    return t('coding.repositories:limits.invalid', {
                        label: t(`coding.repositories:limits.${key}`),
                        min,
                        max,
                    });
                }
            }
        });
    return (
        <form
            className="grid gap-3"
            noValidate
            data-slot="coding-git-limits"
            // Enter saves too, like leaving a field.
            onSubmit={(event) => {
                event.preventDefault();
                commit();
            }}
        >
            <div className="flex items-baseline justify-between gap-3">
                <h4 className="font-medium">{t('coding.repositories:limits.title')}</h4>
                <SaveStatusNote status={auto.status} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                {keys.map((key) => (
                    <div key={key} className="grid gap-1.5">
                        <label htmlFor={`coding-limit-${key}`}>{t(`coding.repositories:limits.${key}`)}</label>
                        <Input
                            id={`coding-limit-${key}`}
                            type="number"
                            inputMode="numeric"
                            min={CODING_GIT_LIMIT_BOUNDS[key].min}
                            max={CODING_GIT_LIMIT_BOUNDS[key].max}
                            value={auto.value[key]}
                            onChange={(event) => auto.edit({ [key]: event.target.value })}
                            onBlur={commit}
                        />
                        <span className="text-xs text-muted-foreground">
                            {t('coding.repositories:limits.default', { value: view.limitDefaults[key] })}
                        </span>
                    </div>
                ))}
            </div>
            <SaveError error={auto.error} />
        </form>
    );
}

export function CodingRepositoriesSection() {
    const { t } = useTranslation(['coding.repositories']);
    const message = useErrorText(['coding', 'github']);
    // Its words load on demand (below the fold), while its own request runs.
    const ready = useOnDemand(['coding.repositories']);
    const [view, setView] = useState<CodingRepositoriesView>();
    const [adding, setAdding] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        const controller = new AbortController();
        api<CodingRepositoriesView>('/gateway/repositories', 'GET', undefined, controller.signal)
            // Only a repositories answer: anything else shows nothing.
            .then((next) => {
                if (Array.isArray(next?.repositories)) {
                    setView(next);
                }
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, []);
    if (!view || !ready) {
        return null;
    }
    const add = async () => {
        const name = adding.trim();
        if (!validCodingRepository(name)) {
            setError(t('coding.repositories:invalid-name'));
            return;
        }
        setBusy(true);
        setError('');
        try {
            setView(await api<CodingRepositoriesView>(`/gateway/repositories/${name}`, 'PUT', {}));
            setAdding('');
        } catch (failure) {
            setError(message(failure, t('coding.repositories:add-failed')));
        }
        setBusy(false);
    };
    return (
        <SettingsCard>
            <section className="grid gap-4" data-slot="coding-repositories">
                <div className="grid gap-1">
                    <h3 className="font-medium">{t('coding.repositories:title')}</h3>
                    <p className="text-muted-foreground">{t('coding.repositories:description')}</p>
                </div>
                <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void add();
                    }}
                >
                    <div className="grid min-w-0 flex-1 gap-1.5">
                        <label htmlFor="coding-repository-add" className="font-medium">
                            {t('coding.repositories:add-label')}
                        </label>
                        <Input
                            id="coding-repository-add"
                            autoComplete="off"
                            spellCheck={false}
                            maxLength={141}
                            placeholder={t('coding.repositories:placeholder')}
                            value={adding}
                            onChange={(event) => setAdding(event.target.value)}
                        />
                    </div>
                    {/* An action, not a setting: it adds a repository to the list. */}
                    <Button disabled={busy}>{t('coding.repositories:add')}</Button>
                </form>
                {error && (
                    <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert">
                        {error}
                    </p>
                )}
                {view.repositories.length ? (
                    <ul className="grid gap-3">
                        {view.repositories.map((repository) => (
                            <RepositoryCard
                                // Saved changes come in through the props (useAutosave
                                // follows them).
                                key={repository.repository}
                                repository={repository}
                                checklist={view.checklist}
                                onChange={setView}
                            />
                        ))}
                    </ul>
                ) : (
                    <p className="text-muted-foreground">{t('coding.repositories:empty')}</p>
                )}
                <LimitsForm view={view} onChange={setView} />
            </section>
        </SettingsCard>
    );
}
