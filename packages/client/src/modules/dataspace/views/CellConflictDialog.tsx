import { useTranslation } from '@socio/i18n/react';
import type { CellConflict, FieldDisplay, ViewFile, ViewUser, WriteCell } from '@socio/shared/dataset-views/contract';

import { useCellText } from './ViewTable';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

/** A cell edit someone beat: what the person sent, and what the cell holds now. */
export interface CellClash {
    field: FieldDisplay;
    mine: WriteCell;
    conflict: CellConflict;
}

/**
 * A cell changed by someone else since it was read (`409 cell_conflict`,
 * CB-451): the person's value beside the one stored now, and the choice.
 * Keep mine sends the same edit over the value now stored; Keep theirs
 * (or closing) leaves the cell as it is now, which the table already shows.
 */
export function CellConflictDialog({
    clash,
    users,
    files,
    onKeepMine,
    onKeepTheirs,
    onCloseAutoFocus,
}: {
    clash: CellClash | undefined;
    users: Record<string, ViewUser>;
    files: Record<string, ViewFile>;
    onKeepMine: () => void;
    onKeepTheirs: () => void;
    /** Where the focus goes when the dialog closes (the trigger, by default). */
    onCloseAutoFocus?: (event: Event) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const text = useCellText({ ...users, ...clash?.conflict.users }, { ...files, ...clash?.conflict.files });
    const shown = (value: unknown) => {
        const words = clash ? text(value as WriteCell, clash.field) : '';
        return words === '' ? t('dataspace.views:edit.empty') : words;
    };
    return (
        <Dialog open={!!clash} onOpenChange={(open) => !open && onKeepTheirs()}>
            <DialogContent data-slot="cell-conflict" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{t('dataspace.views:edit.conflict.title')}</DialogTitle>
                    <DialogDescription>
                        {t('dataspace.views:edit.conflict.description', { field: clash?.field.label ?? '' })}
                    </DialogDescription>
                </DialogHeader>
                {clash && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                        <dt className="font-medium">{t('dataspace.views:edit.conflict.mine')}</dt>
                        <dd className="break-words" data-part="mine">
                            {shown(clash.mine)}
                        </dd>
                        <dt className="font-medium">{t('dataspace.views:edit.conflict.theirs')}</dt>
                        <dd className="break-words" data-part="theirs">
                            {shown(clash.conflict.current)}
                        </dd>
                    </dl>
                )}
                <DialogFooter className="flex-wrap gap-2">
                    <Button variant="outline" onClick={onKeepTheirs}>
                        {t('dataspace.views:edit.conflict.keep-theirs')}
                    </Button>
                    <Button onClick={onKeepMine}>{t('dataspace.views:edit.conflict.keep-mine')}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
