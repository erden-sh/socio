import { Download, Folder } from 'lucide-react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { mediaContentUrl, type MediaItem } from '@socio/shared/media-types';

import { LocalTime } from '../../lib/local-time';

import { ItemMenu, type MediaItemActions } from './ItemMenu';
import { formatTime, useFolderLabel } from './media-api';
import { dropClass, fileDrag, folderDrag, movableFolder } from './media-dnd';
import { typeIcon } from './MediaGrid';

import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';

/**
 * Where a file came from: the conversation it was attached in (a link,
 * with the Dot's name), a deleted one, Telegram, or a chat not sent yet.
 * Nothing for a file that was never attached.
 */
export function AttachedFrom({ item }: { item: MediaItem }) {
    const { t } = useTranslation(['media']);
    const from = item.attachments[0];
    if (!from) {
        return null;
    }
    if (from.source === 'telegram' && !from.threadTitle) {
        return <>{t('media:from.telegram')}</>;
    }
    if (!from.threadId) {
        return <span className="text-muted-foreground">{t('media:from.unsent')}</span>;
    }
    if (!from.threadTitle) {
        return <span className="text-muted-foreground">{t('media:from.deleted')}</span>;
    }
    const telegram = from.source === 'telegram';
    return (
        <Link
            className="underline-offset-4 hover:underline"
            to={`/chats/${encodeURIComponent(from.threadId)}`}
            data-slot="media-from"
            draggable={false}
        >
            {from.dotName
                ? t(telegram ? 'media:from.socio-telegram' : 'media:from.socio', {
                      title: from.threadTitle,
                      socio: from.dotName,
                  })
                : telegram
                  ? t('media:from.telegram-title', { title: from.threadTitle })
                  : from.threadTitle}
        </Link>
    );
}

/**
 * The type as people say it: PNG, Markdown, PDF, or the media type. Plain
 * text and an unknown binary are words (`words`, English by default, as
 * the chat's attachment viewer shows them); the rest are formats' names.
 */
export function typeLabel(
    item: Pick<MediaItem, 'mediaType'>,
    words: { text: string; file: string } = { text: 'Text', file: 'File' },
) {
    const type = item.mediaType.split(';')[0];
    const known: Record<string, string> = {
        'text/markdown': 'Markdown',
        'text/plain': words.text,
        'text/csv': 'CSV',
        'application/json': 'JSON',
        'application/pdf': 'PDF',
        'application/octet-stream': words.file,
    };
    if (known[type]) {
        return known[type];
    }
    if (type.startsWith('image/')) {
        return type.slice(6).replace('svg+xml', 'SVG').toUpperCase();
    }
    if (type.startsWith('text/x-')) {
        return type.slice(7);
    }
    return type;
}

/** `typeLabel` in the page's words (media). */
export function useTypeLabel() {
    const { t } = useTranslation(['media']);
    return (item: Pick<MediaItem, 'mediaType'>) =>
        typeLabel(item, { text: t('media:type.text'), file: t('media:type.file') });
}

/** Who saved a file: the person, or the socio by name. */
export function useSavedBy() {
    const { t } = useTranslation(['media']);
    return (item: MediaItem) => (item.createdByDotId ? (item.dotName ?? t('media:deleted-socio')) : t('media:you'));
}

/**
 * Subfolders, then files, as table rows. With `dnd`, rows drag onto folder
 * rows (CB-255); each has a menu with "Move to…" for keyboard and touch.
 */
export function MediaList({
    folders,
    items,
    dotName,
    onOpenFolder,
    onOpen,
    dnd,
    onMoveItem,
    onMoveFolder,
    onDelete,
}: {
    folders: readonly string[];
    items: readonly MediaItem[];
    dotName: (id: string) => string | undefined;
    onOpenFolder: (folder: string) => void;
    onOpen: (item: MediaItem) => void;
} & MediaItemActions) {
    const { t } = useTranslation(['media']);
    const folderLabel = useFolderLabel(dotName);
    const typeName = useTypeLabel();
    const savedBy = useSavedBy();
    return (
        <Table data-slot="media-list">
            <TableHeader>
                <TableRow>
                    <TableHead>{t('media:list.name')}</TableHead>
                    <TableHead>{t('media:list.type')}</TableHead>
                    <TableHead className="text-right">{t('media:list.size')}</TableHead>
                    <TableHead>{t('media:list.from')}</TableHead>
                    <TableHead>{t('media:list.saved-by')}</TableHead>
                    <TableHead>{t('media:list.updated')}</TableHead>
                    <TableHead className="w-12">
                        <span className="sr-only">{t('media:list.actions')}</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {folders.map((folder) => {
                    const movable = movableFolder(folder);
                    const label = folderLabel(folder);
                    return (
                        <TableRow
                            key={folder}
                            className={cn(
                                dnd?.dragging(folderDrag(folder)) && 'opacity-50',
                                dropClass(dnd?.state(folder)),
                            )}
                            {...(dnd && movable ? dnd.source(folderDrag(folder)) : {})}
                            {...dnd?.target(folder)}
                        >
                            <TableCell colSpan={6}>
                                <button
                                    type="button"
                                    data-slot="media-folder-row"
                                    className="flex items-center gap-2 font-medium"
                                    onClick={() => onOpenFolder(folder)}
                                >
                                    <Folder className="size-4 text-sky-700 dark:text-sky-300" aria-hidden />
                                    {label}
                                </button>
                            </TableCell>
                            <TableCell>
                                {movable && onMoveFolder && (
                                    <ItemMenu label={label} className="size-9" onMove={() => onMoveFolder(folder)} />
                                )}
                            </TableCell>
                        </TableRow>
                    );
                })}
                {items.map((item) => {
                    const Icon = typeIcon(item);
                    return (
                        <TableRow
                            key={item.id}
                            data-item={item.path}
                            className={cn(dnd?.dragging(fileDrag(item)) && 'opacity-50')}
                            {...dnd?.source(fileDrag(item))}
                        >
                            <TableCell className="max-w-72">
                                <button
                                    type="button"
                                    data-slot="media-open"
                                    className="flex max-w-full items-center gap-2 text-left font-medium underline-offset-4 hover:underline"
                                    aria-label={t('media:item.open', { name: item.name })}
                                    onClick={() => onOpen(item)}
                                >
                                    <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                                    <span className="truncate" title={item.path}>
                                        {item.name}
                                    </span>
                                </button>
                            </TableCell>
                            <TableCell>{typeName(item)}</TableCell>
                            <TableCell className="text-right">{t('media:size', { size: item.size })}</TableCell>
                            <TableCell className="max-w-56 truncate">
                                <AttachedFrom item={item} />
                            </TableCell>
                            <TableCell>{savedBy(item)}</TableCell>
                            <TableCell className="whitespace-nowrap">
                                <LocalTime value={item.updatedAt} format={formatTime} />
                            </TableCell>
                            <TableCell>
                                <span className="flex items-center gap-1">
                                    <Button variant="ghost" size="icon" asChild>
                                        <a
                                            href={mediaContentUrl(item.id, true)}
                                            download={item.name}
                                            aria-label={t('media:item.download', { name: item.name })}
                                            // The row is what drags, not the link.
                                            draggable={false}
                                        >
                                            <Download />
                                        </a>
                                    </Button>
                                    {onMoveItem && (
                                        <ItemMenu
                                            label={item.name}
                                            className="size-9"
                                            onMove={() => onMoveItem(item)}
                                            onDelete={onDelete && (() => onDelete(item))}
                                        />
                                    )}
                                </span>
                            </TableCell>
                        </TableRow>
                    );
                })}
            </TableBody>
        </Table>
    );
}
