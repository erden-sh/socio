import { CommandDialog as ErdenCommandDialog } from '@erden-sh/ui/components/command';

import { DIALOG_FRAME, withClassic } from './classic';

export * from '@erden-sh/ui/components/command';

// Its className goes to the dialog's content (which clips, as it did): Socio's old dialog classes, for the classic look (classic.tsx).
export const CommandDialog = withClassic(ErdenCommandDialog, DIALOG_FRAME, 'CommandDialog');
