import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    INTAKE_TOKENS_PATH,
    type CreatedIntakeToken,
    type IntakeTokenList,
    type IntakeTokenView,
} from '@socio/shared/dataspace/intake-tokens';

import { nativeSelect } from '../../components/form-fields';
import { api } from '../../lib/api';

import { Button } from '@/components/ui/button';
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

/** `/api/data/intake-tokens` as `api()` takes it (under `/api` already). */
const PATH = INTAKE_TOKENS_PATH.replace(/^\/api/, '');
const failed = (e: unknown, fallback: string) => toast.error(e instanceof Error ? e.message : fallback);
/** Expiries on offer: none (until revoked), or a number of days. */
const EXPIRIES = [0, 30, 90, 365] as const;

/** A new intake token: name, dataset and table, expiry and its card; then its value, shown once. */
function NewIntakeTokenDialog({
    list,
    onClose,
    onCreated,
}: {
    list: IntakeTokenList;
    onClose: () => void;
    onCreated: () => void;
}) {
    const { t } = useTranslation(['settings.data-api']);
    const [name, setName] = useState('');
    const [datasetId, setDatasetId] = useState(list.targets.find((target) => target.tables.length)?.id ?? '');
    const dataset = list.targets.find((target) => target.id === datasetId);
    const [table, setTable] = useState(dataset?.tables[0] ?? '');
    const [days, setDays] = useState<number>(0);
    const [card, setCard] = useState(false);
    const [template, setTemplate] = useState('');
    const [created, setCreated] = useState<CreatedIntakeToken>();
    const [busy, setBusy] = useState(false);
    const submit = (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        void api<CreatedIntakeToken>(PATH, 'POST', {
            name,
            datasetId,
            table,
            ...(days ? { days } : {}),
            ...(card ? { card: { titleTemplate: template } } : {}),
        })
            .then((made) => {
                setCreated(made);
                onCreated();
            })
            .catch((error) => failed(error, t('settings.data-api:errors.make')))
            .finally(() => setBusy(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent data-slot="new-intake-token">
                <DialogHeader>
                    <DialogTitle>{t('settings.data-api:intake.new.title')}</DialogTitle>
                    <DialogDescription>
                        {created
                            ? t('settings.data-api:new.copyNow')
                            : t('settings.data-api:intake.new.description', { count: list.rowsPerRequest })}
                    </DialogDescription>
                </DialogHeader>
                {created ? (
                    <div className="grid gap-2 text-sm" data-slot="intake-token-value">
                        <span>{t('settings.data-api:new.created', { name: created.intakeToken.name })}</span>
                        <Input
                            aria-label={t('settings.data-api:intake.new.title')}
                            readOnly
                            value={created.token}
                            onFocus={(e) => e.target.select()}
                        />
                        <DialogFooter>
                            <Button
                                variant="outline"
                                onClick={() => {
                                    void navigator.clipboard
                                        ?.writeText(created.token)
                                        .then(() => toast.success(t('settings.data-api:new.copied')));
                                }}
                            >
                                {t('settings.data-api:new.copy')}
                            </Button>
                            <Button onClick={onClose}>{t('settings.data-api:new.done')}</Button>
                        </DialogFooter>
                    </div>
                ) : (
                    <form className="grid gap-3" aria-label={t('settings.data-api:intake.new.title')} onSubmit={submit}>
                        <span className="grid gap-2 sm:grid-cols-[1fr_auto]">
                            <Input
                                aria-label={t('settings.data-api:new.name')}
                                placeholder={t('settings.data-api:intake.new.namePlaceholder')}
                                required
                                maxLength={60}
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                            />
                            <select
                                data-slot="native-select"
                                aria-label={t('settings.data-api:intake.new.expiry')}
                                className={cn(nativeSelect, 'w-40')}
                                value={days}
                                onChange={(e) => setDays(Number(e.target.value))}
                            >
                                {EXPIRIES.map((value) => (
                                    <option key={value} value={value}>
                                        {value
                                            ? t('settings.data-api:new.days', { count: value })
                                            : t('settings.data-api:intake.new.noExpiry')}
                                    </option>
                                ))}
                            </select>
                        </span>
                        <span className="grid gap-2 sm:grid-cols-2">
                            <select
                                data-slot="native-select"
                                aria-label={t('settings.data-api:intake.new.dataset')}
                                className={nativeSelect}
                                required
                                value={datasetId}
                                onChange={(e) => {
                                    setDatasetId(e.target.value);
                                    setTable(
                                        list.targets.find((target) => target.id === e.target.value)?.tables[0] ?? '',
                                    );
                                }}
                            >
                                {list.targets.map((target) => (
                                    <option key={target.id} value={target.id} disabled={!target.tables.length}>
                                        {target.name}
                                    </option>
                                ))}
                            </select>
                            <select
                                data-slot="native-select"
                                aria-label={t('settings.data-api:intake.new.table')}
                                className={nativeSelect}
                                required
                                value={table}
                                onChange={(e) => setTable(e.target.value)}
                            >
                                {(dataset?.tables ?? []).map((entry) => (
                                    <option key={entry} value={entry}>
                                        {entry}
                                    </option>
                                ))}
                            </select>
                        </span>
                        <label className="flex items-center gap-2 text-sm">
                            <Checkbox checked={card} onCheckedChange={(checked) => setCard(checked === true)} />
                            {t('settings.data-api:intake.new.card')}
                        </label>
                        {card && (
                            <label className="grid gap-1 text-sm">
                                <span>{t('settings.data-api:intake.new.template')}</span>
                                <Input
                                    aria-label={t('settings.data-api:intake.new.templateLabel')}
                                    placeholder={t('settings.data-api:intake.new.templatePlaceholder')}
                                    required
                                    minLength={3}
                                    maxLength={200}
                                    value={template}
                                    onChange={(e) => setTemplate(e.target.value)}
                                />
                            </label>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                                {t('settings.data-api:new.cancel')}
                            </Button>
                            <Button
                                type="submit"
                                disabled={busy || !name.trim() || !datasetId || !table || (card && !template.trim())}
                            >
                                {t('settings.data-api:new.submit')}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

/**
 * Settings → Data API, intake tokens: insert-only tokens for an outside
 * form, one company table each, until revoked (or an optional expiry),
 * optionally filing a board card for each new row.
 */
export function IntakeTokensSection() {
    const { t } = useTranslation(['settings.data-api']);
    const [list, setList] = useState<IntakeTokenList>();
    const [making, setMaking] = useState(false);
    const load = useCallback(
        () =>
            api<IntakeTokenList>(PATH)
                .then(setList)
                .catch((error) => failed(error, t('settings.data-api:errors.load'))),
        [t],
    );
    useEffect(() => void load(), [load]);
    const revoke = (token: IntakeTokenView) =>
        void api(`${PATH}/${encodeURIComponent(token.id)}`, 'DELETE')
            .then(() => {
                toast.success(t('settings.data-api:revoke.done', { name: token.name }));
                return load();
            })
            .catch((error) => failed(error, t('settings.data-api:errors.revoke')));
    const now = Date.now();
    const state = (token: IntakeTokenView) =>
        token.revokedAt
            ? t('settings.data-api:token.revoked', {
                  at: new Date(token.revokedAt),
                  context: token.revokedBy === 'system' ? 'system' : undefined,
              })
            : token.expiresAt === null
              ? t('settings.data-api:intake.token.noExpiry')
              : token.expiresAt > now
                ? t('settings.data-api:token.expires', { at: new Date(token.expiresAt) })
                : t('settings.data-api:token.expired', { at: new Date(token.expiresAt) });
    return (
        <div className="grid gap-3" data-slot="intake-tokens">
            <h3 className="text-sm font-medium">{t('settings.data-api:intake.heading')}</h3>
            <p className="text-sm text-muted-foreground">{t('settings.data-api:intake.intro')}</p>
            {list && list.tokens.length ? (
                <Table aria-label={t('settings.data-api:intake.heading')}>
                    <TableHeader>
                        <TableRow>
                            <TableHead>{t('settings.data-api:list.token')}</TableHead>
                            <TableHead>{t('settings.data-api:list.madeBy')}</TableHead>
                            <TableHead>{t('settings.data-api:list.lastUsed')}</TableHead>
                            <TableHead>{t('settings.data-api:list.expiry')}</TableHead>
                            <TableHead>
                                <span className="sr-only">{t('settings.data-api:list.actions')}</span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {list.tokens.map((token) => {
                            const live = !token.revokedAt && (token.expiresAt === null || token.expiresAt > now);
                            return (
                                <TableRow
                                    key={token.id}
                                    data-token={token.name}
                                    className={cn(!live && 'text-muted-foreground')}
                                >
                                    <TableCell className="whitespace-normal">
                                        <span className={cn('block', !live && 'line-through')}>
                                            {token.name}{' '}
                                            <code className="text-xs">
                                                {/* oxlint-disable-next-line socio/no-literal-text -- the token's prefix, an identifier */}
                                                cbdt_in_{token.hint}…
                                            </code>
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {t(
                                                token.card
                                                    ? 'settings.data-api:intake.token.targetCard'
                                                    : 'settings.data-api:intake.token.target',
                                                {
                                                    dataset:
                                                        token.datasetName ??
                                                        t('settings.data-api:intake.token.goneDataset'),
                                                    table: token.table,
                                                    count: token.rowsAdded,
                                                },
                                            )}
                                        </span>
                                    </TableCell>
                                    <TableCell className="whitespace-normal">
                                        {token.createdByName ?? t('settings.data-api:token.unknownMaker')}
                                        <span className="block text-xs text-muted-foreground">
                                            {t('settings.data-api:token.madeAt', { at: new Date(token.createdAt) })}
                                        </span>
                                    </TableCell>
                                    <TableCell className="whitespace-normal">
                                        {token.lastUsedAt
                                            ? t('settings.data-api:token.used', {
                                                  at: new Date(token.lastUsedAt),
                                                  count: token.uses,
                                              })
                                            : t('settings.data-api:token.neverUsed')}
                                    </TableCell>
                                    <TableCell>{state(token)}</TableCell>
                                    <TableCell className="text-right">
                                        {live && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={t('settings.data-api:revoke.label', { name: token.name })}
                                                onClick={() => revoke(token)}
                                            >
                                                {t('settings.data-api:revoke.action')}
                                            </Button>
                                        )}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            ) : (
                list && <span className="text-sm text-muted-foreground">{t('settings.data-api:intake.empty')}</span>
            )}
            <span>
                <Button
                    variant="outline"
                    disabled={!list || !list.targets.some((target) => target.tables.length)}
                    onClick={() => setMaking(true)}
                >
                    {t('settings.data-api:intake.new.open')}
                </Button>
            </span>
            {list && !list.targets.some((target) => target.tables.length) && (
                <span className="text-xs text-muted-foreground">{t('settings.data-api:intake.noTargets')}</span>
            )}
            {making && list && (
                <NewIntakeTokenDialog list={list} onClose={() => setMaking(false)} onCreated={() => void load()} />
            )}
        </div>
    );
}
