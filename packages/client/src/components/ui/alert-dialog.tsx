import {
    AlertDialogAction as ErdenAlertDialogAction,
    AlertDialogCancel as ErdenAlertDialogCancel,
    AlertDialogContent as ErdenAlertDialogContent,
} from '@erden-sh/ui/components/alert-dialog';

import { classicButton } from './button';
import { DIALOG_CONTENT, withClassic } from './classic';

export * from '@erden-sh/ui/components/alert-dialog';

// Socio's old dialog and button classes, for the classic look (classic.tsx).
export const AlertDialogContent = withClassic(ErdenAlertDialogContent, DIALOG_CONTENT, 'AlertDialogContent');
// Erden UI draws these with its own buttonVariants: Socio's old button classes over them.
export const AlertDialogAction = withClassic(ErdenAlertDialogAction, classicButton('default'), 'AlertDialogAction');
export const AlertDialogCancel = withClassic(ErdenAlertDialogCancel, classicButton('outline'), 'AlertDialogCancel');
