import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { WorkspaceAppEntry } from '@socio/shared/apps/app-types';
import {
    HOME_SHORTCUT_DEFAULT,
    HOME_SHORTCUT_LIMIT,
    shortcutsConfigSchema,
    type ShortcutRef,
} from '@socio/shared/home/layout';

import type { ModuleEntry } from '../../modules/derive';

import { refersTo, resolveShortcuts, shortcutRef } from './shortcuts';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const control = 'size-11 md:size-8';

/** Which shortcuts, in what order and how many, from everything the person can open. */
export function ShortcutsDialog({
    open,
    onOpenChange,
    config,
    cards,
    apps,
    onChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    config: unknown;
    cards: readonly ModuleEntry[];
    apps: readonly WorkspaceAppEntry[];
    /** Unset items: the default list; unset count: all of the chosen. */
    onChange: (settings: { items?: ShortcutRef[]; count?: number }) => void;
}) {
    const { t } = useTranslation(['shell.home']);
    const [said, setSaid] = useState('');
    const settings = shortcutsConfigSchema.safeParse(config ?? {}).data ?? {};
    // The list being edited: the saved one, or what the default shows now (all of it, whatever a lower count cuts).
    const rows = Math.max(settings.count ?? 0, HOME_SHORTCUT_DEFAULT);
    const items =
        settings.items ??
        resolveShortcuts({ count: rows }, cards, apps).shown.flatMap((entry) => shortcutRef(entry, apps) ?? []);
    const chosen = items.flatMap((ref) => {
        const entry = cards.find((card) => refersTo(ref, card, apps));
        return entry ? [{ ref, entry }] : [];
    });
    // Not theirs to open just now (an app unshared, a plugin off): kept as saved.
    const kept = items.filter((ref) => !chosen.some((item) => item.ref === ref));
    const others = cards.filter(
        (card) => !chosen.some((item) => item.entry.id === card.id) && !!shortcutRef(card, apps),
    );
    const full = chosen.length + kept.length >= HOME_SHORTCUT_LIMIT;
    const write = (refs: ShortcutRef[]) =>
        onChange({
            items: [...refs, ...kept].slice(0, HOME_SHORTCUT_LIMIT),
            ...(settings.count === undefined ? {} : { count: settings.count }),
        });
    const refs = chosen.map((item) => item.ref);
    const swap = (index: number, step: -1 | 1) => {
        const next = [...refs];
        [next[index], next[index + step]] = [next[index + step]!, next[index]!];
        setSaid(
            t('shell.home:now.chooser.moved', {
                name: chosen[index]!.entry.title,
                position: index + step + 1,
                total: refs.length,
            }),
        );
        write(next);
    };
    const count = settings.count ?? (settings.items ? undefined : HOME_SHORTCUT_DEFAULT);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t('shell.home:now.chooser.title')}</DialogTitle>
                    <DialogDescription>{t('shell.home:now.chooser.about')}</DialogDescription>
                </DialogHeader>
                <span role="status" className="sr-only">
                    {said}
                </span>
                <label className="flex items-center justify-between gap-3 text-sm">
                    {t('shell.home:now.chooser.count')}
                    <select
                        data-slot="home-shortcut-count"
                        className="h-11 rounded-md border bg-background px-2 md:h-9"
                        value={count ?? ''}
                        onChange={(event) =>
                            onChange({
                                ...(settings.items ? { items: settings.items } : {}),
                                ...(event.target.value ? { count: Number(event.target.value) } : {}),
                            })
                        }
                    >
                        {!!settings.items && <option value="">{t('shell.home:now.chooser.count-all')}</option>}
                        {Array.from({ length: HOME_SHORTCUT_LIMIT }, (_, index) => index + 1).map((number) => (
                            <option key={number} value={number}>
                                {t('shell.home:now.chooser.count-option', { number })}
                            </option>
                        ))}
                    </select>
                </label>
                <ul data-slot="home-chosen" className="grid gap-1">
                    {chosen.map(({ entry }, index) => (
                        <li key={entry.id} data-module={entry.id} className="flex items-center gap-1">
                            <entry.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <span className="mr-auto min-w-0 truncate px-1 text-sm">{entry.title}</span>
                            <Button
                                variant="outline"
                                size="icon"
                                className={control}
                                aria-label={t('shell.home:now.chooser.earlier', { name: entry.title })}
                                disabled={!index}
                                onClick={() => swap(index, -1)}
                            >
                                <ArrowUp />
                            </Button>
                            <Button
                                variant="outline"
                                size="icon"
                                className={control}
                                aria-label={t('shell.home:now.chooser.later', { name: entry.title })}
                                disabled={index === chosen.length - 1}
                                onClick={() => swap(index, 1)}
                            >
                                <ArrowDown />
                            </Button>
                            <Button
                                variant="outline"
                                size="icon"
                                className={control}
                                aria-label={t('shell.home:now.chooser.remove', { name: entry.title })}
                                onClick={() => write(refs.filter((_, at) => at !== index))}
                            >
                                <X />
                            </Button>
                        </li>
                    ))}
                </ul>
                {!!others.length && (
                    <div className="grid gap-1">
                        <h3 className="text-sm font-medium text-muted-foreground">
                            {full
                                ? t('shell.home:now.chooser.full', { count: HOME_SHORTCUT_LIMIT })
                                : t('shell.home:now.chooser.more')}
                        </h3>
                        <div data-slot="home-others" className="flex flex-wrap gap-2">
                            {others.map((entry) => (
                                <Button
                                    key={entry.id}
                                    variant="outline"
                                    className="h-11 md:h-9"
                                    data-module={entry.id}
                                    disabled={full}
                                    onClick={() => write([...refs, shortcutRef(entry, apps)!])}
                                >
                                    <Plus />
                                    {entry.title}
                                </Button>
                            ))}
                        </div>
                    </div>
                )}
                {!!settings.items && (
                    <Button
                        variant="ghost"
                        className="justify-self-start"
                        onClick={() => onChange(settings.count === undefined ? {} : { count: settings.count })}
                    >
                        {t('shell.home:now.chooser.default')}
                    </Button>
                )}
            </DialogContent>
        </Dialog>
    );
}
