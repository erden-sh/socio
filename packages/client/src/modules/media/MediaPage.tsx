import {
    ChevronRight,
    FolderPlus,
    KeyRound,
    LayoutGrid,
    List,
    MoreHorizontal,
    Pencil,
    Search,
    Trash2,
    Upload,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { MediaItem, MediaKind, MediaListing } from '@socio/shared/media-types';
import { MODULE_IDS } from '@socio/shared/modules';
import type { Dot } from '@socio/shared/types';

import { useRevalidateOn } from '../../hooks/use-tab-refresh';
import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { dragHasFiles, namedFile, pastedFiles } from '../../lib/files';
import { useLoaderSeed } from '../../lib/page-loader';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { uploadToFolder } from '../chat/attachments/upload';

import { FolderAccess } from './FolderAccess';
import { FolderTree } from './FolderTree';
import {
    createFolder,
    deleteFolder,
    collapseCrumbs,
    deleteItem,
    folderName,
    listMedia,
    moveFolder,
    moveItem,
    parentFolder,
    useFolderLabel,
} from './media-api';
import { dropClass, fileDrag, fileFolder, folderDrag, movableFolder, useMediaDnd, type MediaDrag } from './media-dnd';
import { MediaGrid } from './MediaGrid';
import { MediaList } from './MediaList';
import { MediaPreview } from './MediaPreview';
import { MoveDialog } from './MoveDialog';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const KINDS: Array<{ value: MediaKind | ''; label: 'all' | MediaKind }> = [
    { value: '', label: 'all' },
    { value: 'image', label: 'image' },
    { value: 'text', label: 'text' },
    { value: 'pdf', label: 'pdf' },
    { value: 'file', label: 'file' },
];

/** A listing from the page's loader, with what it was asked for. */
export interface MediaSeed {
    query: { folder: string; q: string; kind: MediaKind | '' };
    listing: MediaListing;
}

/** What a dialog is open for, if any. */
type Dialog =
    | { kind: 'preview'; item: MediaItem }
    | { kind: 'move'; item: MediaItem }
    | { kind: 'move-folder'; path: string }
    | { kind: 'delete'; item: MediaItem }
    | { kind: 'new-folder' }
    | { kind: 'rename-folder' }
    | { kind: 'delete-folder' }
    | { kind: 'access' };

function UsageBar({ used, max }: { used: number; max: number }) {
    const { t } = useTranslation(['media']);
    const share = Math.min(100, Math.round((used / Math.max(max, 1)) * 100));
    return (
        <div className="grid max-w-md gap-1" data-slot="media-usage">
            <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="meter"
                aria-label={t('media:usage.label')}
                aria-valuenow={share}
                aria-valuemin={0}
                aria-valuemax={100}
            >
                <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
            </div>
            <small className="text-xs text-muted-foreground">{t('media:usage.line', { used, max, share })}</small>
        </div>
    );
}

/**
 * `/media`: the user's files and chat attachments, by folder. A view over
 * the data space's files (CB-54): what it lists, the Dots' tools see, and
 * a folder's grants are the data space's. Upload by button, by dropping
 * anywhere on the page, or by pasting. Move by dragging onto a folder, or
 * with "Move to…" (CB-255).
 */
export function MediaPage({
    initial,
}: {
    /** The page's loader data: the listing for the address it opened at. */
    initial?: MediaSeed;
} = {}) {
    const { t } = useTranslation(['media']);
    const message = useErrorText(['media']);
    // The latest t and wording, for callbacks and effects that shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const shell = useShell();
    const dots = shell.workspace.dots;
    const dotName = useCallback((id: string) => dots.find((dot) => dot.id === id)?.name, [dots]);
    const folderLabel = useFolderLabel(dotName);
    const [params, setParams] = useSearchParams();
    const folder = params.get('folder') ?? '';
    const kind = (params.get('kind') ?? '') as MediaKind | '';
    const view = params.get('view') === 'list' ? 'list' : 'grid';
    const q = params.get('q') ?? '';
    const [search, setSearch] = useState(q);
    // The loader's listing, when it is for this folder, search and kind.
    const seed =
        initial && initial.query.folder === folder && initial.query.q === q && initial.query.kind === kind
            ? initial.listing
            : undefined;
    const [listing, setListing] = useState<MediaListing | undefined>(seed);
    const [more, setMore] = useState<{ items: MediaItem[]; cursor?: string } | undefined>(
        seed && { items: [], cursor: seed.nextCursor },
    );
    const [loading, setLoading] = useState(!seed);
    const seeded = useRef(!!seed);
    const [reloads, setReloads] = useState(0);
    // Another tab's upload, move or delete, or this tab coming back: the
    // loader runs again, and its listing replaces this one if it is for
    // the same folder, search and kind.
    useRevalidateOn('media');
    useLoaderSeed(initial, (next) => {
        if (next.query.folder !== folder || next.query.q !== q || next.query.kind !== kind) {
            return;
        }
        setListing(next.listing);
        setMore({ items: [], cursor: next.listing.nextCursor });
    });
    const [dialog, setDialog] = useState<Dialog>();
    const [uploading, setUploading] = useState<{
        name: string;
        done: number;
        total: number;
        progress: number;
    }>();
    const [dragging, setDragging] = useState(false);
    const picker = useRef<HTMLInputElement>(null);

    const setParam = useCallback(
        (changes: Record<string, string>) =>
            setParams(
                (current) => {
                    const next = new URLSearchParams(current);
                    for (const [key, value] of Object.entries(changes)) {
                        if (value) {
                            next.set(key, value);
                        } else {
                            next.delete(key);
                        }
                    }
                    return next;
                },
                { replace: true },
            ),
        [setParams],
    );
    const openFolder = (next: string) => {
        setSearch('');
        setParam({ folder: next, q: '' });
    };
    const reload = () => setReloads((count) => count + 1);

    /**
     * Moves a file or folder to `path` (the server checks it is the user's
     * own and refuses a clash, as for any move), then says so with Undo.
     * No Undo after a rename (a file's upload name doesn't come back) or
     * when a folder joined one of the same name (undoing would take that
     * one's files too). True once moved.
     */
    const move = async (drag: MediaDrag, path: string) => {
        if (path === drag.path) {
            return true;
        }
        const file = drag.kind === 'file';
        const name = file ? drag.name : folderLabel(drag.path);
        const target = file ? fileFolder(path) : parentFolder(path);
        const renamed = file
            ? path.slice(target.length) !== drag.path.slice(drag.folder.length)
            : folderName(path) !== folderName(drag.path);
        const merged = !file && (listing?.tree ?? []).includes(path);
        try {
            if (file) {
                await moveItem(drag.id, path);
            } else {
                await moveFolder(drag.path, path);
            }
        } catch (e) {
            toast.error(latestMessage.current(e, latestT.current('media:move-failed', { name })));
            return false;
        }
        reload();
        const where = folderLabel(target);
        const words = latestT.current;
        if (renamed) {
            toast.success(words('media:moved-to', { path }));
        } else if (merged) {
            toast.success(words('media:moved-merged', { name, folder: where }));
        } else {
            toast.success(words('media:moved', { name, folder: where }), {
                duration: 10_000,
                action: {
                    label: words('media:undo'),
                    onClick: () =>
                        void (file ? moveItem(drag.id, drag.path) : moveFolder(path, drag.path))
                            .then(() => {
                                toast.success(latestT.current('media:moved-back', { name }));
                                reload();
                            })
                            .catch((e: unknown) =>
                                toast.error(
                                    latestMessage.current(e, latestT.current('media:move-back-failed', { name })),
                                ),
                            ),
                },
            });
        }
        return true;
    };
    const dnd = useMediaDnd((drag, _target, path) => void move(drag, path));

    // The search follows typing, a moment after it stops.
    useEffect(() => {
        if (search === q) {
            return;
        }
        const timer = setTimeout(() => setParam({ q: search }), 250);
        return () => clearTimeout(timer);
    }, [search, q, setParam]);

    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
            return;
        }
        const controller = new AbortController();
        setLoading(true);
        listMedia({ folder, q, kind: kind || undefined }, controller.signal)
            .then((next) => {
                // Aborted while its body was read, api() answers an error object
                // rather than throwing: a newer listing is on its way.
                if (controller.signal.aborted) {
                    return;
                }
                setListing(next);
                setMore({ items: [], cursor: next.nextCursor });
            })
            .catch((e: unknown) => {
                if ((e as Error).name !== 'AbortError') {
                    toast.error(latestMessage.current(e, latestT.current('media:load-failed')));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            });
        return () => controller.abort();
    }, [folder, q, kind, reloads]);

    const loadMore = async () => {
        if (!more?.cursor) {
            return;
        }
        try {
            const next = await listMedia({
                folder,
                q,
                kind: kind || undefined,
                cursor: more.cursor,
            });
            setMore({
                items: [...more.items, ...next.items],
                cursor: next.nextCursor,
            });
        } catch (e) {
            toast.error(latestMessage.current(e, latestT.current('media:more-failed')));
        }
    };

    const upload = async (files: File[]) => {
        if (!files.length || uploading) {
            return;
        }
        const max = listing?.limits.fileMaxBytes;
        const named = files.map((file, index) => namedFile(file, index));
        const tooBig = max ? named.filter((file) => file.size > max) : [];
        if (tooBig.length) {
            toast.error(
                latestT.current('media:too-big', {
                    names: tooBig.map((file) => file.name),
                    max: max!,
                }),
            );
        }
        const queue = named.filter((file) => !tooBig.includes(file));
        let done = 0;
        for (const file of queue) {
            setUploading({ name: file.name, done, total: queue.length, progress: 0 });
            try {
                await uploadToFolder(file, folder, {
                    onProgress: (progress) => setUploading((current) => current && { ...current, progress }),
                });
                done += 1;
            } catch (e) {
                toast.error(latestMessage.current(e, latestT.current('media:upload-failed', { name: file.name })));
            }
        }
        setUploading(undefined);
        if (done) {
            toast.success(latestT.current('media:uploaded', { count: done }));
            reload();
        }
    };
    const uploadRef = useRef(upload);
    uploadRef.current = upload;

    // Paste anywhere on the page: files only, text pastes as usual.
    useEffect(() => {
        const onPaste = (event: ClipboardEvent) => {
            const files = pastedFiles(event.clipboardData);
            if (!files.length) {
                return;
            }
            event.preventDefault();
            void uploadRef.current(files);
        };
        document.addEventListener('paste', onPaste);
        return () => document.removeEventListener('paste', onPaste);
    }, []);

    const onDragOver = (event: DragEvent) => {
        if (!dragHasFiles(event.dataTransfer)) {
            return;
        }
        event.preventDefault();
        setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
        }
    };
    const onDrop = (event: DragEvent) => {
        if (!dragHasFiles(event.dataTransfer)) {
            return;
        }
        event.preventDefault();
        setDragging(false);
        void upload([...event.dataTransfer.files]);
    };
    const onPick = (event: ChangeEvent<HTMLInputElement>) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = '';
        void upload(files);
    };

    const items = [...(listing?.items ?? []), ...(more?.items ?? [])];
    const close = () => setDialog(undefined);
    const crumbs = folder
        ? folder
              .slice(0, -1)
              .split('/')
              .map((_, index, parts) => `${parts.slice(0, index + 1).join('/')}/`)
        : [];
    const { hidden: hiddenCrumbs, shown: shownCrumbs } = collapseCrumbs(crumbs);
    // A Dot's own folder keeps its place: renaming it would take the files
    // away from the Dot.
    const renamable = movableFolder(folder);
    const itemActions = {
        dnd,
        onMoveItem: (item: MediaItem) => setDialog({ kind: 'move', item }),
        onMoveFolder: (path: string) => setDialog({ kind: 'move-folder', path }),
        onDelete: (item: MediaItem) => setDialog({ kind: 'delete', item }),
    };

    return (
        <WorkspacePage
            slot="media-page"
            module={MODULE_IDS.media}
            className="relative"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            title={t('media:title')}
            actions={
                <>
                    <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'new-folder' })}>
                        <FolderPlus /> {t('media:new-folder')}
                    </Button>
                    <Button size="sm" onClick={() => picker.current?.click()} disabled={!!uploading}>
                        <Upload /> {t('media:upload')}
                    </Button>
                    <input
                        ref={picker}
                        type="file"
                        multiple
                        hidden
                        aria-label={t('media:upload-label')}
                        onChange={onPick}
                    />
                </>
            }
            description={t('media:description')}
        >
            {listing && (
                <div className="mb-4">
                    <UsageBar used={listing.usage.totalBytes} max={listing.limits.userMaxBytes} />
                </div>
            )}
            {uploading && (
                <p className="mb-3 text-sm text-muted-foreground" role="status" data-slot="media-uploading">
                    {t('media:uploading', {
                        name: uploading.name,
                        at: uploading.done + 1,
                        total: uploading.total,
                        progress: Math.round(uploading.progress * 100),
                    })}
                </p>
            )}
            {dnd.moving && (
                // Over the page, not in it: the folders mustn't shift under the
                // pointer while it drags.
                <p
                    className="pointer-events-none fixed inset-x-4 bottom-4 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
                    role="status"
                    data-slot="media-moving"
                >
                    {t('media:moving', {
                        name: dnd.moving.kind === 'file' ? dnd.moving.name : folderLabel(dnd.moving.path),
                    })}
                </p>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
                <aside className="min-w-0">
                    <FolderTree
                        tree={listing?.tree ?? []}
                        folder={folder}
                        dotName={dotName}
                        onOpen={openFolder}
                        dnd={dnd}
                    />
                </aside>
                <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <nav
                            aria-label={t('media:crumbs')}
                            className="flex min-w-0 basis-full items-center gap-1 text-sm sm:basis-0 sm:flex-1"
                            data-slot="media-crumbs"
                        >
                            <button
                                type="button"
                                data-slot="media-crumb"
                                className={cn('shrink-0 rounded-sm px-1 hover:underline', dropClass(dnd.state('')))}
                                onClick={() => openFolder('')}
                                {...dnd.target('')}
                            >
                                {t('media:folder.root')}
                            </button>
                            {hiddenCrumbs.length > 0 && (
                                <span className="flex shrink-0 items-center gap-1">
                                    <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="size-7"
                                                aria-label={t('media:earlier')}
                                                data-part="media-crumbs-more"
                                            >
                                                <MoreHorizontal />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start">
                                            {hiddenCrumbs.map((path) => (
                                                <DropdownMenuItem
                                                    key={path}
                                                    data-slot="media-crumb"
                                                    onSelect={() => openFolder(path)}
                                                >
                                                    {folderLabel(path)}
                                                </DropdownMenuItem>
                                            ))}
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </span>
                            )}
                            {shownCrumbs.map((path) => (
                                <span
                                    key={path}
                                    className={cn(
                                        'flex min-w-0 items-center gap-1',
                                        path !== folder && 'shrink-0 max-w-40',
                                    )}
                                >
                                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                    <button
                                        type="button"
                                        data-slot="media-crumb"
                                        title={folderLabel(path)}
                                        className={cn(
                                            'min-w-0 truncate rounded-sm px-1 hover:underline',
                                            path === folder && 'font-medium',
                                            dropClass(dnd.state(path)),
                                        )}
                                        onClick={() => openFolder(path)}
                                        {...dnd.target(path)}
                                    >
                                        {folderLabel(path)}
                                    </button>
                                </span>
                            ))}
                            {folder && (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="size-7"
                                            aria-label={t('media:folder-actions')}
                                        >
                                            <MoreHorizontal />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="start">
                                        <DropdownMenuItem onSelect={() => setDialog({ kind: 'access' })}>
                                            <KeyRound /> {t('media:access')}
                                        </DropdownMenuItem>
                                        {renamable && (
                                            <DropdownMenuItem onSelect={() => setDialog({ kind: 'rename-folder' })}>
                                                <Pencil /> {t('media:rename')}
                                            </DropdownMenuItem>
                                        )}
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            variant="destructive"
                                            onSelect={() => setDialog({ kind: 'delete-folder' })}
                                        >
                                            <Trash2 /> {t('media:delete-folder')}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            )}
                        </nav>
                        <div className="relative w-full sm:w-auto">
                            <Search
                                className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
                                aria-hidden
                            />
                            <Input
                                aria-label={t('media:search')}
                                placeholder={folder ? t('media:search-folder') : t('media:search')}
                                className="w-full pl-8 sm:w-56"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div
                            className="flex flex-wrap gap-1"
                            role="group"
                            aria-label={t('media:kind.label')}
                            data-slot="media-kinds"
                        >
                            {KINDS.map((entry) => (
                                <Button
                                    key={entry.value || 'all'}
                                    size="sm"
                                    variant={kind === entry.value ? 'secondary' : 'ghost'}
                                    aria-pressed={kind === entry.value}
                                    onClick={() => setParam({ kind: entry.value })}
                                >
                                    {t(`media:kind.${entry.label}`)}
                                </Button>
                            ))}
                        </div>
                        <div className="flex gap-1" role="group" aria-label={t('media:view.label')}>
                            <Button
                                size="icon"
                                variant={view === 'grid' ? 'secondary' : 'ghost'}
                                aria-label={t('media:view.grid')}
                                aria-pressed={view === 'grid'}
                                onClick={() => setParam({ view: '' })}
                            >
                                <LayoutGrid />
                            </Button>
                            <Button
                                size="icon"
                                variant={view === 'list' ? 'secondary' : 'ghost'}
                                aria-label={t('media:view.list')}
                                aria-pressed={view === 'list'}
                                onClick={() => setParam({ view: 'list' })}
                            >
                                <List />
                            </Button>
                        </div>
                    </div>
                    {!listing && loading ? (
                        <Skeleton className="h-48" />
                    ) : listing && !items.length && !listing.folders.length ? (
                        <p
                            className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
                            data-slot="media-empty"
                        >
                            {q || kind ? t('media:no-match') : t('media:empty')}
                        </p>
                    ) : (
                        listing &&
                        (view === 'grid' ? (
                            <MediaGrid
                                folders={q ? [] : listing.folders}
                                items={items}
                                dotName={dotName}
                                onOpenFolder={openFolder}
                                onOpen={(item) => setDialog({ kind: 'preview', item })}
                                {...itemActions}
                            />
                        ) : (
                            <MediaList
                                folders={q ? [] : listing.folders}
                                items={items}
                                dotName={dotName}
                                onOpenFolder={openFolder}
                                onOpen={(item) => setDialog({ kind: 'preview', item })}
                                {...itemActions}
                            />
                        ))
                    )}
                    {more?.cursor && (
                        <Button variant="outline" className="justify-self-center" onClick={() => void loadMore()}>
                            {t('media:load-more')}
                        </Button>
                    )}
                </section>
            </div>
            {dragging && (
                <div
                    className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/80 text-sm font-medium"
                    data-slot="media-drop"
                >
                    {t('media:drop', { folder: folderLabel(folder) })}
                </div>
            )}

            {dialog?.kind === 'preview' && (
                <MediaPreview
                    item={dialog.item}
                    onClose={close}
                    onMove={() => setDialog({ kind: 'move', item: dialog.item })}
                    onDelete={() => setDialog({ kind: 'delete', item: dialog.item })}
                />
            )}
            {dialog && dialog.kind !== 'preview' && (
                <MediaDialogs
                    dialog={dialog}
                    folder={folder}
                    tree={listing?.tree ?? []}
                    dots={dots}
                    dotName={dotName}
                    onClose={close}
                    move={move}
                    openFolder={openFolder}
                    reload={reload}
                />
            )}
        </WorkspacePage>
    );
}

/**
 * The page's dialogs other than the preview: move, rename, a new folder,
 * a folder's socio access and the delete confirmations. Their words load
 * on demand (media.dialogs); the route's clientLoader starts loading them.
 */
const MediaDialogs = onDemand(
    ['media.dialogs'],
    function MediaDialogs({
        dialog,
        folder,
        tree,
        dots,
        dotName,
        onClose,
        move,
        openFolder,
        reload,
    }: {
        dialog: Exclude<Dialog, { kind: 'preview' }>;
        /** The open folder. */
        folder: string;
        tree: readonly string[];
        dots: readonly Dot[];
        dotName: (id: string) => string | undefined;
        onClose: () => void;
        move: (drag: MediaDrag, path: string) => Promise<boolean>;
        openFolder: (folder: string) => void;
        reload: () => void;
    }) {
        const { t } = useTranslation(['media.dialogs']);
        const message = useErrorText(['media']);
        const movable = tree.filter((path) => path !== 'dots/');
        switch (dialog.kind) {
            case 'move':
                return (
                    <MoveDialog
                        title={t('media.dialogs:move-file', { name: dialog.item.name })}
                        folders={tree}
                        initialFolder={dialog.item.folder}
                        initialName={dialog.item.path.split('/').pop()!}
                        dotName={dotName}
                        onClose={onClose}
                        onSubmit={async (path) => {
                            if (await move(fileDrag(dialog.item), path)) {
                                onClose();
                            }
                        }}
                    />
                );
            case 'move-folder':
                return (
                    <MoveDialog
                        title={t('media.dialogs:move-folder', { name: folderName(dialog.path) })}
                        description={t('media.dialogs:moves-along')}
                        folders={movable}
                        initialFolder={parentFolder(dialog.path)}
                        initialName={folderName(dialog.path)}
                        folder
                        exclude={dialog.path}
                        dotName={dotName}
                        onClose={onClose}
                        onSubmit={async (path) => {
                            if (await move(folderDrag(dialog.path), path)) {
                                onClose();
                            }
                        }}
                    />
                );
            case 'new-folder':
                return (
                    <MoveDialog
                        title={t('media.dialogs:new-folder')}
                        description={t('media.dialogs:new-folder-description')}
                        submitLabel={t('media.dialogs:create')}
                        folders={tree}
                        initialFolder={folder}
                        initialName=""
                        folder
                        dotName={dotName}
                        onClose={onClose}
                        onSubmit={async (path) => {
                            try {
                                await createFolder(path);
                                onClose();
                                openFolder(path);
                                reload();
                            } catch (e) {
                                toast.error(message(e, t('media.dialogs:create-failed')));
                            }
                        }}
                    />
                );
            case 'rename-folder':
                return (
                    <MoveDialog
                        title={t('media.dialogs:rename-folder', { folder })}
                        description={t('media.dialogs:moves-along')}
                        submitLabel={t('media.dialogs:rename')}
                        folders={movable}
                        initialFolder={parentFolder(folder)}
                        initialName={folderName(folder)}
                        folder
                        exclude={folder}
                        dotName={dotName}
                        onClose={onClose}
                        onSubmit={async (path) => {
                            try {
                                await moveFolder(folder, path);
                                onClose();
                                openFolder(path);
                                reload();
                            } catch (e) {
                                toast.error(message(e, t('media.dialogs:rename-failed')));
                            }
                        }}
                    />
                );
            case 'access':
                return <FolderAccess folder={folder} dots={dots} onClose={onClose} />;
            case 'delete': {
                const attached = dialog.item.attachments.length;
                return (
                    <ConfirmDelete
                        slot="media-confirm-delete"
                        title={t('media.dialogs:delete-file.title', { name: dialog.item.name })}
                        action={t('media.dialogs:delete')}
                        onClose={onClose}
                        onConfirm={async () => {
                            try {
                                await deleteItem(dialog.item.id);
                                toast.success(t('media.dialogs:delete-file.deleted', { name: dialog.item.name }));
                                onClose();
                                reload();
                            } catch (e) {
                                toast.error(message(e, t('media.dialogs:delete-file.failed')));
                            }
                        }}
                    >
                        {attached
                            ? t('media.dialogs:delete-file.attached', { count: attached })
                            : t('media.dialogs:delete-file.body')}
                    </ConfirmDelete>
                );
            }
            case 'delete-folder':
                return (
                    <ConfirmDelete
                        slot="media-confirm-delete"
                        title={t('media.dialogs:delete-folder.title', { folder })}
                        action={t('media.dialogs:delete')}
                        onClose={onClose}
                        onConfirm={async () => {
                            try {
                                const { deleted } = await deleteFolder(folder);
                                toast.success(t('media.dialogs:delete-folder.deleted', { count: deleted }));
                                onClose();
                                openFolder(parentFolder(folder));
                                reload();
                            } catch (e) {
                                toast.error(message(e, t('media.dialogs:delete-folder.failed')));
                            }
                        }}
                    >
                        {t('media.dialogs:delete-folder.body')}
                    </ConfirmDelete>
                );
        }
    },
);
