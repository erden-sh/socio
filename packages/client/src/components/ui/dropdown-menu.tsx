import {
    DropdownMenuContent as ErdenDropdownMenuContent,
    DropdownMenuSubContent as ErdenDropdownMenuSubContent,
} from '@erden-sh/ui/components/dropdown-menu';

import { POPUP_ANIMATION, withClassic } from './classic';

export * from '@erden-sh/ui/components/dropdown-menu';

// Socio's old menu animation, for the classic look (classic.tsx).
export const DropdownMenuContent = withClassic(ErdenDropdownMenuContent, POPUP_ANIMATION, 'DropdownMenuContent');
export const DropdownMenuSubContent = withClassic(
    ErdenDropdownMenuSubContent,
    POPUP_ANIMATION,
    'DropdownMenuSubContent',
);
