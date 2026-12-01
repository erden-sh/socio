import {
    SidebarInput as ErdenSidebarInput,
    SidebarRail as ErdenSidebarRail,
    SidebarTrigger as ErdenSidebarTrigger,
} from '@erden-sh/ui/components/sidebar';

import { buttonVariants } from './button';
import { FIELD_TRANSITION, FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/sidebar';

// Socio's old sidebar classes, for the classic look (classic.tsx). The parts
// Sidebar draws itself are in styles/classic.css.
export const SidebarRail = withClassic(ErdenSidebarRail, 'classic:transition-all', 'SidebarRail');
// Erden UI draws these with its own Button and Input.
export const SidebarTrigger = withClassic(
    ErdenSidebarTrigger,
    buttonVariants({ variant: 'ghost', size: 'icon' })
        .split(' ')
        .filter((token) => token.startsWith('classic:'))
        .join(' '),
    'SidebarTrigger',
);
export const SidebarInput = withClassic(
    ErdenSidebarInput,
    `${FIELD_TRANSITION} ${FOCUS_RING} ${INVALID_RING}`,
    'SidebarInput',
);
