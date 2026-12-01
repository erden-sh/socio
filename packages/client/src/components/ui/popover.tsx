import { PopoverContent as ErdenPopoverContent } from '@erden-sh/ui/components/popover';

import { POPUP_ANIMATION, withClassic } from './classic';

export * from '@erden-sh/ui/components/popover';

// Socio's old popover animation, for the classic look (classic.tsx).
export const PopoverContent = withClassic(ErdenPopoverContent, POPUP_ANIMATION, 'PopoverContent');
