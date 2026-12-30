import { useTranslation } from '@socio/i18n/react';

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export interface Leaving {
    leave: () => void;
    stay: () => void;
}

/** Asks whoever leaves with something unsaved. */
export function LeaveDialog({
    leaving,
    line,
    onStay,
}: {
    leaving: Leaving | undefined;
    /** What would be lost. */
    line: string;
    onStay: () => void;
}) {
    const { t } = useTranslation(['erden']);
    return (
        <AlertDialog
            open={!!leaving}
            onOpenChange={(shown) => {
                if (!shown) {
                    leaving?.stay();
                    onStay();
                }
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('erden:leave.title')}</AlertDialogTitle>
                    <AlertDialogDescription className="wrap-anywhere">{line}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <Button variant="outline" onClick={() => leaving?.leave()}>
                        {t('erden:leave.leave')}
                    </Button>
                    <AlertDialogAction autoFocus>{t('erden:leave.stay')}</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
