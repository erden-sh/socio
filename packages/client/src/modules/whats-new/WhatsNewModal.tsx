import { Puzzle, Sparkles } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import type { WhatsNewResponse } from '@socio/shared/updates/whats-new';

import { onDemand } from '../../i18n/on-demand';

import { PluginVersion } from './PluginReleaseCard';
import { useWhatsNewModal } from './use-plugin-release-notes';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

/** Asks the header to open What's new (the Help menu's popover). */
export const OPEN_WHATS_NEW = 'socio:open-whats-new';
export function openWhatsNew() {
    window.dispatchEvent(new CustomEvent(OPEN_WHATS_NEW));
}

/** "And 3 more versions in What's new.", when the modal shows only some. */
function More({ count, shown }: { count: number; shown: number }) {
    const { t } = useTranslation(['whats-new']);
    return count > shown ? (
        <p className="text-xs text-muted-foreground">{t('whats-new:modal.more', { count: count - shown })}</p>
    ) : null;
}

/**
 * "What's new" once per person (CB-527): the first time they open the app
 * after the workspace or a plugin they may open moved on, a summary of
 * the workspace's highlights and a section per updated plugin. Closing it
 * any way records what it showed as seen on the server, so it doesn't
 * come back on this device or another; "See everything" opens What's new.
 * Its words load on demand (`whats-new`), once there is something to show.
 */
export function WhatsNewModal() {
    const { whatsNew, dismiss } = useWhatsNewModal();
    return whatsNew ? <WordedModal whatsNew={whatsNew} dismiss={dismiss} /> : null;
}

const WordedModal = onDemand(
    ['whats-new'],
    function WordedModal({ whatsNew, dismiss }: { whatsNew: WhatsNewResponse; dismiss: () => void }) {
        const { t } = useTranslation(['whats-new', 'common']);
        const { workspace, plugins } = whatsNew;
        return (
            <Dialog
                open
                onOpenChange={(open) => {
                    if (!open) {
                        dismiss();
                    }
                }}
            >
                <DialogContent
                    data-slot="whats-new-modal"
                    className="max-h-[min(40rem,calc(100dvh-2rem))] overflow-y-auto sm:max-w-lg"
                >
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Sparkles className="size-4.5 text-primary" aria-hidden />
                            {t('whats-new:title')}
                        </DialogTitle>
                        <DialogDescription>{t('whats-new:modal.description')}</DialogDescription>
                    </DialogHeader>
                    <div className="grid grid-cols-1 gap-4">
                        {workspace && (
                            <section
                                data-slot="whats-new-modal-workspace"
                                aria-label={t('common:product')}
                                className="grid gap-2"
                            >
                                {workspace.releases.map((release) => (
                                    <div key={release.version} className="grid gap-1">
                                        <h3 className="text-sm font-semibold">
                                            {t('whats-new:version', { version: release.version })}
                                        </h3>
                                        {release.summary && (
                                            <p className="text-sm text-muted-foreground">{release.summary}</p>
                                        )}
                                        {release.highlights.length > 0 && (
                                            <ul className="list-disc pl-5 text-sm">
                                                {release.highlights.map((highlight, index) => (
                                                    <li key={index}>{highlight.title}</li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                ))}
                                <More count={workspace.count} shown={workspace.releases.length} />
                            </section>
                        )}
                        {plugins.map((plugin) => (
                            <section
                                key={plugin.id}
                                data-slot="whats-new-modal-plugin"
                                data-plugin={plugin.id}
                                aria-label={plugin.name}
                                className="grid gap-2 border-t pt-3 first:border-t-0 first:pt-0"
                            >
                                <h3 className="flex items-center gap-2 text-sm font-semibold">
                                    <Puzzle className="size-4 text-muted-foreground" aria-hidden />
                                    {plugin.name}
                                    <span className="ml-auto text-xs font-normal text-muted-foreground">
                                        {t('whats-new:version', { version: plugin.to })}
                                    </span>
                                </h3>
                                <ul className="grid grid-cols-1 gap-3">
                                    {plugin.releases.map((release) => (
                                        <PluginVersion key={release.version} release={release} />
                                    ))}
                                </ul>
                                <More count={plugin.count} shown={plugin.releases.length} />
                            </section>
                        ))}
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            data-slot="whats-new-modal-more"
                            onClick={() => {
                                dismiss();
                                // After the dialog's own focus handling, as the Help menu's items do.
                                setTimeout(openWhatsNew, 0);
                            }}
                        >
                            {t('whats-new:modal.see')}
                        </Button>
                        <Button data-slot="whats-new-modal-close" onClick={dismiss}>
                            {t('whats-new:modal.close')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        );
    },
);
