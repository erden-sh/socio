import { useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { useOnDemand } from '../i18n/on-demand';

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/**
 * Confirms a delete the way ChatGPT does: a title that asks ("Delete
 * job?"), a line saying what goes, and a destructive **Delete**. Nothing
 * happens until it is pressed; Escape and Cancel keep everything. Its
 * own words (Cancel, and Delete when the caller names no action) load on
 * demand (`confirm`): the dialog shows once they are in.
 */
export function ConfirmDelete({
    title,
    children,
    field,
    onClose,
    onConfirm,
    slot = 'confirm-delete',
    action,
    disabled = false,
    variant = 'destructive',
}: {
    title: string;
    children: ReactNode;
    /** What the person fills in first (a picker), under the text. */
    field?: ReactNode;
    onClose: () => void;
    onConfirm: () => Promise<void>;
    /** The dialog's `data-slot`, for tests and smoke scenarios. */
    slot?: string;
    /** The button's label, when the action has its own name (Unregister). */
    action?: string;
    /** Something stops it now; the text says what. */
    disabled?: boolean;
    /** `default` for a confirmation that removes nothing (Restore). */
    variant?: 'destructive' | 'default';
}) {
    const worded = useOnDemand(['confirm']);
    const { t } = useTranslation(['confirm']);
    const [busy, setBusy] = useState(false);
    if (!worded) {
        return null;
    }
    return (
        <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <AlertDialogContent data-slot={slot}>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    <AlertDialogDescription>{children}</AlertDialogDescription>
                </AlertDialogHeader>
                {field}
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>{t('confirm:cancel')}</AlertDialogCancel>
                    <Button
                        variant={variant}
                        disabled={busy || disabled}
                        onClick={async () => {
                            setBusy(true);
                            try {
                                await onConfirm();
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        {action ?? t('confirm:delete')}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
