import {
    SidebarGroupAction as ErdenSidebarGroupAction,
    SidebarGroupLabel as ErdenSidebarGroupLabel,
    SidebarInput as ErdenSidebarInput,
    SidebarMenuAction as ErdenSidebarMenuAction,
    SidebarMenuButton as ErdenSidebarMenuButton,
    SidebarRail as ErdenSidebarRail,
    SidebarTrigger as ErdenSidebarTrigger,
} from '@erden-sh/ui/components/sidebar';

import { buttonVariants } from './button';
import { FIELD_TRANSITION, FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/sidebar';

// Socio's old sidebar classes, for the classic look (classic.tsx): its
// transitions also ran under reduced motion. The parts Sidebar draws itself
// are in styles/classic.css.
export const SidebarRail = withClassic(
    ErdenSidebarRail,
    'classic:transition-all classic:motion-reduce:transition-all',
    'SidebarRail',
);
export const SidebarGroupLabel = withClassic(
    ErdenSidebarGroupLabel,
    'classic:motion-reduce:transition-[margin,opacity]',
    'SidebarGroupLabel',
);
export const SidebarGroupAction = withClassic(
    ErdenSidebarGroupAction,
    'classic:motion-reduce:transition-transform',
    'SidebarGroupAction',
);
export const SidebarMenuAction = withClassic(
    ErdenSidebarMenuAction,
    'classic:motion-reduce:transition-transform',
    'SidebarMenuAction',
);
export const SidebarMenuButton = withClassic(
    ErdenSidebarMenuButton,
    'classic:motion-reduce:transition-[width,height,padding]',
    'SidebarMenuButton',
);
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
