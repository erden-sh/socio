import { ArrowDown, ArrowUp, KeyRound, Lock, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import { SECRET_NAME } from '@socio/shared/workspace-secrets';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';

import { useFailed, type CatalogProblemRow, type CatalogStateRow, type CatalogsList } from './plugin-rows';
import { useCatalogSettingProblemText } from './setting-problems';

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

/** A time in this section, in the reader's locale and zone. */
const when = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });

/** The fetch failures this build has words for; any other code shows the server's English. */
const FETCH_CODES = [
    'timeout',
    'unreachable',
    'http_status',
    'too_large',
    'too_many_redirects',
    'redirect_refused',
    'not_json',
    'not_a_catalog',
    'token_missing',
] as const;
const REFUSAL_CODES = ['host_refused', 'sources_unset', 'source_refused'] as const;
/** An add refused by where this instance takes catalogs from: said in plain words, with the docs. */
const CLOSED_ADD_CODES = [
    'plugins.catalog_source_refused',
    'plugins.catalog_sources_unset',
    'plugins.catalog_host_refused',
] as const;

/** The admin help's section on catalogs, which names the server settings. */
export const CATALOGS_DOCS_PATH = '/docs/admin/plugins#catalogs';

function CatalogsDocsLink() {
    const { t } = useTranslation(['plugins.catalog']);
    return (
        <a
            href={CATALOGS_DOCS_PATH}
            className="whitespace-nowrap underline underline-offset-4 hover:text-foreground"
            data-part="plugin-catalogs-docs"
        >
            {t('plugins.catalog:catalogs.docs')}
        </a>
    );
}
const isOneOf = <T extends string>(list: readonly T[], value: string | undefined): value is T =>
    !!value && (list as readonly string[]).includes(value);

/**
 * A Socio Secret's name for a catalog's token, from its host:
 * `CATALOG_EXAMPLE_COM_TOKEN`; `CATALOG_EXAMPLE_COM_2_TOKEN` and on when
 * another catalog's token has it (`taken`). The server still refuses a
 * name any secret has (`plugins.catalog_secret_exists`).
 */
export function catalogSecretName(url: string, taken: ReadonlySet<string> = new Set()) {
    let host = '';
    try {
        host = new URL(url.trim()).hostname;
    } catch {
        host = '';
    }
    const middle = host
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    const stem = (middle ? `CATALOG_${middle}` : 'CATALOG').slice(0, 52).replace(/_+$/, '');
    for (let n = 1; ; n += 1) {
        const name = `${stem}${n > 1 ? `_${n}` : ''}_TOKEN`;
        if (!taken.has(name)) {
            return name;
        }
    }
}

/**
 * The Plugins page's Catalogs tab (socio-7), for admins: every catalog in
 * precedence order (the operator's pinned `PLUGIN_CATALOGS` first, then
 * the admins'), each with its state, entries, last fetch and problems;
 * Refresh; and, when the operator allows it (`adding`), adding a catalog by
 * URL, with its token pasted into Socio Secrets, removing and reordering
 * the admins' own. `onChanged` reloads the page's offers after a change.
 */
export function CatalogsSection({ onChanged }: { onChanged: () => unknown }) {
    const { t } = useTranslation(['plugins.catalog']);
    const failed = useFailed();
    const latestT = useRef(t);
    latestT.current = t;
    const [data, setData] = useState<CatalogsList>();
    const [refreshing, setRefreshing] = useState(false);
    const [removing, setRemoving] = useState<CatalogStateRow>();
    const load = useCallback(
        () =>
            api<CatalogsList>('/plugins/catalogs')
                .then(setData)
                .catch((error) => failed(error, latestT.current('plugins.catalog:catalogs.load-failed'))),
        [failed],
    );
    useEffect(() => void load(), [load]);
    /** A write's answer lists the catalogs: show it, and reload the offers it may have changed. */
    const took = (answer: CatalogsList) => {
        setData((before) => ({ adding: answer.adding ?? before?.adding, catalogs: answer.catalogs }));
        void onChanged();
    };
    const refresh = async () => {
        setRefreshing(true);
        try {
            took(await api<CatalogsList>('/plugins/catalogs/refresh', 'POST'));
            toast.success(t('plugins.catalog:catalogs.refreshed'));
        } catch (error) {
            failed(error, t('plugins.catalog:catalogs.refresh-failed'));
        } finally {
            setRefreshing(false);
        }
    };
    const admins = data?.catalogs.filter((item) => !item.pinned) ?? [];
    const move = async (item: CatalogStateRow, by: -1 | 1) => {
        const ids = admins.map((row) => row.id);
        const at = ids.indexOf(item.id);
        const to = at + by;
        if (at < 0 || to < 0 || to >= ids.length) {
            return;
        }
        [ids[at], ids[to]] = [ids[to]!, ids[at]!];
        try {
            took(await api<CatalogsList>('/plugins/catalogs/order', 'PUT', { ids }));
        } catch (error) {
            failed(error, t('plugins.catalog:catalogs.reorder-failed'));
            void load();
        }
    };
    const remove = async (item: CatalogStateRow) => {
        try {
            took(await api<CatalogsList>(`/plugins/catalogs/${encodeURIComponent(item.id)}`, 'DELETE'));
            toast.success(t('plugins.catalog:catalogs.removed', { label: item.label }));
        } catch (error) {
            failed(error, t('plugins.catalog:catalogs.remove-failed'));
            void load();
        } finally {
            setRemoving(undefined);
        }
    };
    const adding = data?.adding ?? { allowed: true as const };

    return (
        <section className="grid gap-4" data-slot="plugin-catalogs" aria-labelledby="plugin-catalogs-title">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="grid max-w-2xl gap-1">
                    <h2 id="plugin-catalogs-title" className="font-medium">
                        {t('plugins.catalog:catalogs.title')}
                    </h2>
                    <p className="text-sm text-muted-foreground">{t('plugins.catalog:catalogs.intro')}</p>
                </div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!data || refreshing}
                    onClick={() => void refresh()}
                    data-part="plugin-catalogs-refresh"
                >
                    <RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} aria-hidden="true" />
                    {refreshing ? t('plugins.catalog:catalogs.refreshing') : t('plugins.catalog:catalogs.refresh')}
                </Button>
            </div>
            {!data ? (
                <div className="grid gap-2" aria-busy="true" aria-label={t('plugins.catalog:catalogs.loading')}>
                    <Skeleton className="h-20" />
                    <Skeleton className="h-20" />
                </div>
            ) : (
                <ol
                    className="grid divide-y rounded-xl border bg-card text-card-foreground"
                    aria-label={t('plugins.catalog:catalogs.list-label')}
                    data-slot="plugin-catalog-list"
                >
                    {data.catalogs.map((item) => {
                        const index = admins.indexOf(item);
                        return (
                            <CatalogItem
                                key={item.id}
                                item={item}
                                onUp={index > 0 ? () => void move(item, -1) : undefined}
                                onDown={index >= 0 && index < admins.length - 1 ? () => void move(item, 1) : undefined}
                                onRemove={item.pinned ? undefined : () => setRemoving(item)}
                            />
                        );
                    })}
                </ol>
            )}
            {data &&
                (adding.allowed ? (
                    <AddCatalog
                        onAdded={took}
                        taken={new Set(data.catalogs.flatMap((item) => (item.secretName ? [item.secretName] : [])))}
                    />
                ) : (
                    <p
                        className="flex items-center gap-2 text-sm text-muted-foreground"
                        data-slot="plugin-catalogs-closed"
                        data-code={adding.code}
                    >
                        <Lock className="size-4 shrink-0" aria-hidden="true" />
                        <span>
                            {t('plugins.catalog:catalogs.closed')} <CatalogsDocsLink />
                        </span>
                    </p>
                ))}
            {removing && (
                <AlertDialog open onOpenChange={(open) => !open && setRemoving(undefined)}>
                    <AlertDialogContent data-slot="plugin-catalog-remove">
                        <AlertDialogHeader>
                            <AlertDialogTitle>
                                {t('plugins.catalog:catalogs.remove-dialog.title', { label: removing.label })}
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                                {t('plugins.catalog:catalogs.remove-dialog.body')}
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>{t('plugins.catalog:catalogs.remove-dialog.cancel')}</AlertDialogCancel>
                            <AlertDialogAction
                                data-slot="plugin-catalog-remove-confirm"
                                onClick={() => void remove(removing)}
                            >
                                {t('plugins.catalog:catalogs.remove-dialog.confirm')}
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            )}
        </section>
    );
}

/** Each state's chip: the classic badge's variants, with a tone for OK and the last good copy. */
const STATE_CHIP = {
    ok: { variant: 'outline', className: 'border-emerald-600/50 text-emerald-700 dark:text-emerald-400' },
    stale: { variant: 'outline', className: 'border-amber-500 text-amber-700 dark:text-amber-400' },
    failed: { variant: 'destructive', className: '' },
    refused: { variant: 'secondary', className: '' },
    pending: { variant: 'outline', className: '' },
} as const;

/** One catalog's row: label, kind, pinned or not, state chip, entries, last fetch, reason, problems, actions. */
function CatalogItem({
    item,
    onUp,
    onDown,
    onRemove,
}: {
    item: CatalogStateRow;
    onUp?: () => void;
    onDown?: () => void;
    /** None for a pinned catalog: the operator's. */
    onRemove?: () => void;
}) {
    const { t } = useTranslation(['plugins.catalog']);
    const reasonText = useCatalogReason();
    const reason = reasonText(item);
    return (
        <li
            className="grid gap-2 p-4"
            data-slot="plugin-catalog-item"
            data-state={item.state}
            data-pinned={item.pinned ? 'true' : undefined}
        >
            <div className="flex flex-wrap items-center gap-2">
                <span className="w-6 text-sm text-muted-foreground tabular-nums">{item.position}.</span>
                <span className="font-medium break-all" data-part="plugin-catalog-label">
                    {item.kind === 'bundled' ? t('plugins.catalog:source.bundled') : item.label}
                </span>
                {item.kind === 'bundled' ? (
                    <span className="text-xs text-muted-foreground">{item.label}</span>
                ) : (
                    <span className="text-xs text-muted-foreground">
                        {t(`plugins.catalog:catalogs.kind.${item.kind}`)}
                    </span>
                )}
                <Badge
                    variant={STATE_CHIP[item.state]?.variant ?? 'outline'}
                    className={STATE_CHIP[item.state]?.className}
                    data-part="plugin-catalog-state"
                >
                    {t(`plugins.catalog:catalogs.state.${item.state}`)}
                </Badge>
                {item.pinned && (
                    <Badge variant="outline" data-part="plugin-catalog-pinned">
                        <Lock className="size-3" aria-hidden="true" />
                        {t('plugins.catalog:catalogs.pinned')}
                    </Badge>
                )}
                <span className="ms-auto flex items-center gap-1">
                    {!item.pinned && (
                        <>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                disabled={!onUp}
                                onClick={onUp}
                                aria-label={t('plugins.catalog:catalogs.up', { label: item.label })}
                            >
                                <ArrowUp className="size-4" aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                disabled={!onDown}
                                onClick={onDown}
                                aria-label={t('plugins.catalog:catalogs.down', { label: item.label })}
                            >
                                <ArrowDown className="size-4" aria-hidden="true" />
                            </Button>
                        </>
                    )}
                    {onRemove && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={onRemove}
                            aria-label={t('plugins.catalog:catalogs.remove-label', { label: item.label })}
                            data-part="plugin-catalog-remove-button"
                        >
                            <Trash2 className="size-4" aria-hidden="true" />
                            {t('plugins.catalog:catalogs.remove')}
                        </Button>
                    )}
                </span>
            </div>
            <p className="flex flex-wrap gap-x-3 gap-y-1 ps-8 text-xs text-muted-foreground">
                <span data-part="plugin-catalog-entries">
                    {t('plugins.catalog:catalogs.entries', { count: item.entries })}
                </span>
                {item.fetchedAt !== undefined && (
                    <span data-part="plugin-catalog-fetched">
                        {t('plugins.catalog:catalogs.fetched', { when: when.format(item.fetchedAt) })}
                    </span>
                )}
                {item.authenticated && (
                    <span className="inline-flex items-center gap-1">
                        <KeyRound className="size-3" aria-hidden="true" />
                        {item.secretName
                            ? t('plugins.catalog:catalogs.token', { name: item.secretName })
                            : t('plugins.catalog:catalogs.token-operator')}
                    </span>
                )}
            </p>
            {(item.state === 'stale' || reason) && (
                <div className="grid gap-0.5 ps-8 text-sm" data-part="plugin-catalog-reason">
                    {item.state === 'stale' && item.lastGoodAt !== undefined && (
                        <p>{t('plugins.catalog:catalogs.stale-since', { when: when.format(item.lastGoodAt) })}</p>
                    )}
                    {reason?.text && <p>{reason.text}</p>}
                    {reason?.detail && (
                        <p className="text-xs break-words text-muted-foreground">
                            {t('plugins.catalog:catalogs.detail', { reason: reason.detail })}
                        </p>
                    )}
                </div>
            )}
            {item.problems.length > 0 && <CatalogItemProblems problems={item.problems} />}
        </li>
    );
}

/**
 * A catalog's state in the reader's words: the code's sentence, and the
 * server's own English as its detail for a fetch that failed (it says
 * which status, which limit). A code this build doesn't know: the English.
 */
function useCatalogReason() {
    const { t } = useTranslation(['plugins.catalog']);
    return (item: CatalogStateRow): { text?: string; detail?: string } | undefined => {
        if (!item.reason && !item.code) {
            return undefined;
        }
        if (isOneOf(REFUSAL_CODES, item.code)) {
            return { text: t(`plugins.catalog:catalogs.reason.${item.code}`, { host: item.label }) };
        }
        if (isOneOf(FETCH_CODES, item.code)) {
            return { text: t(`plugins.catalog:catalogs.reason.${item.code}`), detail: item.reason };
        }
        return { text: item.reason };
    };
}

/** A catalog's skipped entries and its later copies of plugins an earlier catalog offers, behind a summary. */
function CatalogItemProblems({ problems }: { problems: CatalogProblemRow[] }) {
    const { t } = useTranslation(['plugins.catalog']);
    const settingProblemText = useCatalogSettingProblemText();
    return (
        <details className="ps-8 text-sm" data-part="plugin-catalog-problems">
            <summary className="cursor-pointer text-amber-700 dark:text-amber-400">
                {t('plugins.catalog:catalogs.problems.summary', { count: problems.length })}
            </summary>
            <ul className="mt-1 grid gap-1 text-muted-foreground">
                {problems.map((problem) => {
                    const name =
                        problem.id ??
                        t('plugins.catalog:skipped.entry', { entry: problem.entry, catalog: problem.catalog });
                    // A setting's problem this build has words for, else the server's reason (as Discover).
                    const setting = problem.setting && settingProblemText(problem.setting);
                    return (
                        <li
                            key={`${problem.kind}:${problem.entry}:${problem.id ?? ''}`}
                            data-slot="plugin-catalog-item-problem"
                            data-kind={problem.kind}
                        >
                            {problem.kind === 'approval'
                                ? t('plugins.catalog:approvals.ignored', {
                                      catalog: problem.catalog,
                                      reason: problem.reason,
                                  })
                                : problem.kind === 'duplicate'
                                  ? t('plugins.catalog:catalogs.problems.duplicate', {
                                        name,
                                        offeredFrom: problem.offeredFrom ?? '',
                                    })
                                  : problem.kind === 'needs_socio' && problem.minSocio
                                    ? t('plugins.catalog:skipped.needs-socio', { name, version: problem.minSocio })
                                    : setting
                                      ? t('plugins.catalog:skipped.invalid-setting', {
                                            name,
                                            key: problem.setting!.key,
                                            problem: setting,
                                        })
                                      : t('plugins.catalog:skipped.invalid', { name, reason: problem.reason })}
                        </li>
                    );
                })}
            </ul>
        </details>
    );
}

/**
 * Adds a catalog by URL. With "Needs a token", the token goes in the same
 * request, with the name of a new workspace Socio Secret to hold it: the
 * server saves the secret only for a catalog it will add, refuses a name
 * that is taken, and fetches only after both are saved. The catalog keeps
 * only the name. The token stays in its masked field while the add is
 * refused, so a new name is enough to try again, and is cleared once added.
 */
function AddCatalog({ onAdded, taken }: { onAdded: (answer: CatalogsList) => void; taken: ReadonlySet<string> }) {
    const { t } = useTranslation(['plugins.catalog']);
    const errorText = useErrorText(['plugins', 'workspace-secrets']);
    const [url, setUrl] = useState('');
    const [needsToken, setNeedsToken] = useState(false);
    const [secretName, setSecretName] = useState('');
    /** The secret's name as the admin typed it; until then, one from the URL's host. */
    const [nameTouched, setNameTouched] = useState(false);
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<{ text: string; docs?: boolean; field?: 'name' }>();
    const name = nameTouched ? secretName : catalogSecretName(url, taken);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy) {
            return;
        }
        setBusy(true);
        setProblem(undefined);
        const address = url.trim();
        let host = address;
        try {
            host = new URL(address).host;
        } catch {
            // The server says what is wrong with it.
        }
        try {
            const answer = await api<CatalogsList & { catalog: CatalogStateRow }>('/plugins/catalogs', 'POST', {
                url: address,
                ...(needsToken
                    ? {
                          secretName: name,
                          token,
                          secretDescription: t('plugins.catalog:catalogs.add.secret-description', { host }),
                      }
                    : {}),
            });
            onAdded(answer);
            toast.success(t('plugins.catalog:catalogs.add.added', { label: answer.catalog.label }));
            setUrl('');
            setToken('');
            setNeedsToken(false);
            setNameTouched(false);
            setSecretName('');
        } catch (error) {
            // The instance's own limits on where catalogs come from: plain
            // words and the docs, never the server setting's name.
            const code = error instanceof ApiError ? error.code : undefined;
            if (isOneOf(CLOSED_ADD_CODES, code)) {
                setProblem({
                    text: t(
                        code === 'plugins.catalog_source_refused'
                            ? 'plugins.catalog:catalogs.add.source-refused'
                            : 'plugins.catalog:catalogs.closed',
                    ),
                    docs: true,
                });
            } else {
                setProblem(
                    code === 'plugins.catalog_secret_exists'
                        ? // The API's words offer leaving the token out; this form always sends it.
                          { text: t('plugins.catalog:catalogs.add.secret-taken', { name }), field: 'name' }
                        : { text: errorText(error, t('plugins.catalog:catalogs.add.failed')) },
                );
            }
        } finally {
            setBusy(false);
        }
    };
    const validName = SECRET_NAME.test(name);
    return (
        <form
            className="grid gap-3 rounded-xl border border-dashed p-4"
            aria-labelledby="plugin-catalog-add-title"
            data-slot="plugin-catalog-add"
            autoComplete="off"
            onSubmit={(event) => void submit(event)}
        >
            <h3 id="plugin-catalog-add-title" className="text-sm font-medium">
                {t('plugins.catalog:catalogs.add.title')}
            </h3>
            <label className="grid gap-1 text-sm">
                <span>{t('plugins.catalog:catalogs.add.url')}</span>
                <Input
                    type="url"
                    inputMode="url"
                    required
                    spellCheck={false}
                    placeholder={t('plugins.catalog:catalogs.add.url-placeholder')}
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    data-part="plugin-catalog-add-url"
                />
            </label>
            <label className="flex items-center gap-2 text-sm">
                <Checkbox
                    checked={needsToken}
                    onCheckedChange={(checked) => setNeedsToken(checked === true)}
                    data-part="plugin-catalog-add-needs-token"
                />
                {t('plugins.catalog:catalogs.add.needs-token')}
            </label>
            {needsToken && (
                <div className="grid gap-2 ps-6">
                    <div className="flex flex-wrap gap-2">
                        <label className="grid min-w-48 flex-1 gap-1 text-sm">
                            <span>{t('plugins.catalog:catalogs.add.secret-name')}</span>
                            <Input
                                required
                                maxLength={64}
                                className="font-mono"
                                spellCheck={false}
                                value={name}
                                aria-invalid={(!!name && !validName) || problem?.field === 'name'}
                                onChange={(event) => {
                                    setNameTouched(true);
                                    setSecretName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'));
                                }}
                                data-part="plugin-catalog-add-secret-name"
                            />
                        </label>
                        <label className="grid min-w-48 flex-1 gap-1 text-sm">
                            <span>{t('plugins.catalog:catalogs.add.token')}</span>
                            <Input
                                type="password"
                                autoComplete="new-password"
                                spellCheck={false}
                                required
                                value={token}
                                onChange={(event) => setToken(event.target.value)}
                                data-part="plugin-catalog-add-token"
                            />
                        </label>
                    </div>
                    <p className="text-xs text-muted-foreground">{t('plugins.catalog:catalogs.add.token-hint')}</p>
                </div>
            )}
            {problem && (
                <p role="alert" className="text-sm text-destructive" data-slot="plugin-catalog-add-problem">
                    {problem.text}
                    {problem.docs && (
                        <>
                            {' '}
                            <CatalogsDocsLink />
                        </>
                    )}
                </p>
            )}
            <div>
                <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !url.trim() || (needsToken && (!validName || !token))}
                    data-part="plugin-catalog-add-submit"
                >
                    {busy ? t('plugins.catalog:catalogs.add.adding') : t('plugins.catalog:catalogs.add.submit')}
                </Button>
            </div>
        </form>
    );
}
