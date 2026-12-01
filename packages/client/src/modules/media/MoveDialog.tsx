import { useState, type FormEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { onDemand } from '../../i18n/on-demand';

import { dotFolderId, fieldClass, useFolderLabel } from './media-api';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

// The data space's path segment rule (FILE_SEGMENT), checked again there.
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;

/**
 * Where a file or folder goes: a folder from the tree and a name. Moving a
 * file, renaming it, renaming or moving a folder, and naming a new folder
 * are all this dialog; `onSubmit` gets the full new path (a folder's ends
 * in `/`). Its words load on demand (media.dialogs).
 */
export const MoveDialog = onDemand(
    ['media.dialogs'],
    function MoveDialog({
        title,
        description,
        submitLabel,
        folders,
        initialFolder,
        initialName,
        folder: isFolder = false,
        exclude,
        dotName,
        onClose,
        onSubmit,
    }: {
        title: string;
        description?: string;
        /** The button's label; Move by default. */
        submitLabel?: string;
        folders: readonly string[];
        initialFolder: string;
        initialName: string;
        /** The target is a folder (its path ends in `/`). */
        folder?: boolean;
        /** A folder being moved: it and its subfolders can't be the target. */
        exclude?: string;
        dotName: (id: string) => string | undefined;
        onClose: () => void;
        onSubmit: (path: string) => Promise<void>;
    }) {
        const { t } = useTranslation(['media.dialogs']);
        const folderLabel = useFolderLabel(dotName);
        const [parent, setParent] = useState(initialFolder);
        const [name, setName] = useState(initialName);
        const [busy, setBusy] = useState(false);
        const choices = ['', ...folders.filter((path) => !exclude || !path.startsWith(exclude))];
        if (!choices.includes(parent)) {
            choices.push(parent);
        }
        const valid = SEGMENT.test(name.trim()) && !/^\.+$/.test(name.trim());
        const submit = async (event: FormEvent) => {
            event.preventDefault();
            if (!valid) {
                return;
            }
            setBusy(true);
            try {
                await onSubmit(`${parent}${name.trim()}${isFolder ? '/' : ''}`);
            } finally {
                setBusy(false);
            }
        };
        return (
            <Dialog open onOpenChange={(open) => !open && onClose()}>
                <DialogContent data-slot="media-move-dialog">
                    <form className="grid gap-4" onSubmit={submit}>
                        <DialogHeader>
                            <DialogTitle>{title}</DialogTitle>
                            {description && <DialogDescription>{description}</DialogDescription>}
                        </DialogHeader>
                        <label className="grid gap-1 text-sm">
                            <span className="font-medium">{t('media.dialogs:folder')}</span>
                            <select
                                data-slot="media-move-folder"
                                aria-label={t('media.dialogs:folder')}
                                className={fieldClass}
                                value={parent}
                                onChange={(event) => setParent(event.target.value)}
                            >
                                {choices.map((path) => (
                                    <option key={path || '/'} value={path}>
                                        {!path
                                            ? t('media.dialogs:top-level')
                                            : dotFolderId(path)
                                              ? t('media.dialogs:socio-folder', { path, socio: folderLabel(path) })
                                              : path}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="grid gap-1 text-sm">
                            <span className="font-medium">{t('media.dialogs:name')}</span>
                            <Input
                                aria-label={t('media.dialogs:name')}
                                value={name}
                                maxLength={128}
                                autoFocus
                                onChange={(event) => setName(event.target.value)}
                            />
                            {name.trim() && !valid && (
                                <small className="text-xs text-destructive">{t('media.dialogs:invalid-name')}</small>
                            )}
                        </label>
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={onClose}>
                                {t('media.dialogs:cancel')}
                            </Button>
                            <Button type="submit" disabled={busy || !valid}>
                                {submitLabel ?? t('media.dialogs:move')}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        );
    },
);
