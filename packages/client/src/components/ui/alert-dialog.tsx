import {
    AlertDialogAction as ErdenAlertDialogAction,
    AlertDialogCancel as ErdenAlertDialogCancel,
    AlertDialogContent as ErdenAlertDialogContent,
} from '@erden-sh/ui/components/alert-dialog';

import { buttonVariants } from './button';
import { DIALOG_CONTENT, withClassic } from './classic';

export * from '@erden-sh/ui/components/alert-dialog';

// Socio's old dialog and button classes, for the classic look (classic.tsx).
export const AlertDialogContent = withClassic(ErdenAlertDialogContent, DIALOG_CONTENT, 'AlertDialogContent');
// Erden UI draws these with its own buttonVariants; the classic tokens come from Socio's.
const classicOf = (variant: 'default' | 'outline') =>
    buttonVariants({ variant })
        .split(' ')
        .filter((token) => token.startsWith('classic:'))
        .join(' ');
export const AlertDialogAction = withClassic(ErdenAlertDialogAction, classicOf('default'), 'AlertDialogAction');
export const AlertDialogCancel = withClassic(ErdenAlertDialogCancel, classicOf('outline'), 'AlertDialogCancel');
