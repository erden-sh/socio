import { DialogContent as ErdenDialogContent } from '@erden-sh/ui/components/dialog';

import { DIALOG_CONTENT, withClassic } from './classic';

export * from '@erden-sh/ui/components/dialog';

// Socio's old dialog classes, for the classic look (classic.tsx); its overlay and close button are in styles/classic.css.
export const DialogContent = withClassic(ErdenDialogContent, DIALOG_CONTENT, 'DialogContent');
