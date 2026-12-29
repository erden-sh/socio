import { LayoutGrid } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { shortcutsConfigSchema } from '@socio/shared/home/layout';

import type { ModuleEntry } from '../../modules/derive';
import { AppRow } from '../Home';
import { useShell } from '../shell-context';
import { toneTile } from '../tones';

import { useHome } from './home-context';
import { resolveShortcuts } from './shortcuts';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

const chip =
    'flex min-h-11 min-w-0 items-center gap-2 rounded-lg border bg-card py-1.5 pr-3 pl-2 text-sm text-card-foreground shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-10';

function Chip({ entry }: { entry: ModuleEntry }) {
    const { openTarget } = useShell();
    const body = (
        <>
            <span
                aria-hidden
                className={cn('flex size-6 items-center justify-center rounded-md', toneTile[entry.tone])}
            >
                <entry.icon className="size-3.5" />
            </span>
            <span className="truncate">{entry.title}</span>
        </>
    );
    return 'path' in entry.opens ? (
        <Link
            data-slot="home-shortcut"
            data-module={entry.id}
            to={entry.opens.path}
            reloadDocument={entry.opens.reloadDocument}
            draggable={false}
            className={chip}
        >
            {body}
        </Link>
    ) : (
        <button
            type="button"
            data-slot="home-shortcut"
            data-module={entry.id}
            className={chip}
            onClick={() => openTarget(entry.opens)}
        >
            {body}
        </button>
    );
}

/** A few places to go, and "All": everything the launcher's grid had. */
export function ShortcutsBlock({ config }: { config?: unknown }) {
    const { t } = useTranslation(['shell.home']);
    const { workspace } = useShell();
    const { cards } = useHome();
    const [all, setAll] = useState(false);
    const settings = shortcutsConfigSchema.safeParse(config ?? {}).data ?? {};
    const { shown, more } = resolveShortcuts(settings, cards, workspace.workspaceApps ?? []);
    return (
        <nav aria-label={t('shell.home:now.shortcuts')} className="flex flex-wrap gap-2 [[data-hero]_&]:justify-center">
            {shown.map((entry) => (
                <Chip key={entry.id} entry={entry} />
            ))}
            <button type="button" data-slot="home-all" className={cn(chip, 'pl-3')} onClick={() => setAll(true)}>
                <LayoutGrid aria-hidden className="size-4 text-muted-foreground" />
                {more ? t('shell.home:now.all-more', { count: more }) : t('shell.home:now.all')}
            </button>
            <Dialog open={all} onOpenChange={setAll}>
                <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{t('shell.home:now.all-title')}</DialogTitle>
                    </DialogHeader>
                    {/* A choice closes the list, whether it navigates or opens a dialog. */}
                    <div
                        data-slot="home-all-list"
                        className="grid grid-cols-1 gap-0.5 sm:grid-cols-2"
                        onClick={() => setAll(false)}
                    >
                        {cards.map((entry) => (
                            <AppRow key={entry.id} entry={entry} />
                        ))}
                    </div>
                </DialogContent>
            </Dialog>
        </nav>
    );
}
