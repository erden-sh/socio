import { Download, FolderInput, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { mediaContentUrl, type MediaItem } from '@socio/shared/media-types';

import { onDemand, useOnDemand } from '../../i18n/on-demand';

import { formatTime } from './media-api';
import { typeIcon } from './MediaGrid';
import { AttachedFrom, useSavedBy, useTypeLabel } from './MediaList';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

/** Text previews show this much; the rest is a download away. */
export const TEXT_PREVIEW_BYTES = 256 * 1024;

/**
 * The first 256 KB of a text file at `url`, read-only in a monospace
 * `<pre>`. Chat attachments use it too. Its few words load on demand
 * (media.preview); the text shows as soon as it's read, the words when
 * they're in.
 */
export function TextPreview({ url }: { url: string }) {
    const { t } = useTranslation(['media.preview']);
    const ready = useOnDemand(['media.preview']);
    const [text, setText] = useState<string>();
    const [more, setMore] = useState(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void fetch(url, { signal: controller.signal })
            .then((response) => {
                if (!response.ok) {
                    throw new Error(String(response.status));
                }
                return response.blob();
            })
            .then((blob) => {
                setMore(blob.size > TEXT_PREVIEW_BYTES);
                return blob.slice(0, TEXT_PREVIEW_BYTES).text();
            })
            .then(setText)
            .catch((error: unknown) => {
                if ((error as Error).name !== 'AbortError') {
                    setFailed(true);
                }
            });
        return () => controller.abort();
    }, [url]);
    if (failed) {
        return <p className="text-sm text-muted-foreground">{ready && t('media.preview:failed')}</p>;
    }
    return (
        <pre
            data-slot="media-text-preview"
            className="max-h-[55svh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap"
        >
            {text ?? (ready ? t('media.preview:loading') : null)}
            {text !== undefined && more && ready && (
                <span className="block pt-2 text-muted-foreground">{t('media.preview:first-part')}</span>
            )}
        </pre>
    );
}

/**
 * A file, previewed by kind: an image at full size, text in a `<pre>`,
 * anything else as its details. Download, move or rename, and delete.
 * Its words load on demand (media.preview).
 */
export const MediaPreview = onDemand(
    ['media.preview'],
    function MediaPreview({
        item,
        onClose,
        onMove,
        onDelete,
    }: {
        item: MediaItem;
        onClose: () => void;
        onMove: () => void;
        onDelete: () => void;
    }) {
        const { t } = useTranslation(['media', 'media.preview']);
        const typeLabel = useTypeLabel();
        const savedBy = useSavedBy();
        const Icon = typeIcon(item);
        return (
            <Dialog open onOpenChange={(open) => !open && onClose()}>
                <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-4xl" data-slot="media-preview">
                    <DialogHeader>
                        <DialogTitle className="truncate pr-8">{item.name}</DialogTitle>
                        <DialogDescription className="font-mono text-xs break-all">{item.path}</DialogDescription>
                    </DialogHeader>
                    {item.kind === 'image' ? (
                        <img
                            src={mediaContentUrl(item.id)}
                            alt={item.name}
                            className="max-h-[60svh] w-full rounded-md object-contain"
                        />
                    ) : item.kind === 'text' ? (
                        <TextPreview url={mediaContentUrl(item.id)} />
                    ) : (
                        <div className="flex items-center gap-3 rounded-md bg-muted p-4 text-sm">
                            <Icon className="size-8 text-muted-foreground" aria-hidden />
                            <span>{t('media.preview:none')}</span>
                        </div>
                    )}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                        <dt className="text-muted-foreground">{t('media.preview:type')}</dt>
                        <dd>
                            {typeLabel(item)} <span className="text-muted-foreground">({item.mediaType})</span>
                        </dd>
                        <dt className="text-muted-foreground">{t('media.preview:size')}</dt>
                        <dd>{t('media:size', { size: item.size })}</dd>
                        {item.attachments.length > 0 && (
                            <>
                                <dt className="text-muted-foreground">{t('media.preview:from')}</dt>
                                <dd>
                                    <AttachedFrom item={item} />
                                </dd>
                            </>
                        )}
                        <dt className="text-muted-foreground">{t('media.preview:saved-by')}</dt>
                        <dd>{savedBy(item)}</dd>
                        <dt className="text-muted-foreground">{t('media.preview:updated')}</dt>
                        <dd>{formatTime(item.updatedAt)}</dd>
                    </dl>
                    <DialogFooter className="gap-2 sm:justify-between">
                        <Button variant="ghost" className="text-destructive" onClick={onDelete}>
                            <Trash2 /> {t('media.preview:delete')}
                        </Button>
                        <div className="flex gap-2">
                            <Button variant="outline" onClick={onMove}>
                                <FolderInput /> {t('media.preview:move')}
                            </Button>
                            <Button asChild>
                                <a href={mediaContentUrl(item.id, true)} download={item.name}>
                                    <Download /> {t('media.preview:download')}
                                </a>
                            </Button>
                        </div>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        );
    },
);
