import {
    AvatarFallback as ErdenAvatarFallback,
    AvatarGroupCount as ErdenAvatarGroupCount,
    AvatarImage as ErdenAvatarImage,
} from '@erden-sh/ui/components/avatar';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/avatar';

// Socio's old avatar classes, for the classic look (classic.tsx).
export const AvatarImage = withClassic(ErdenAvatarImage, 'classic:object-fill', 'AvatarImage');
export const AvatarFallback = withClassic(
    ErdenAvatarFallback,
    'classic:rounded-full classic:font-normal',
    'AvatarFallback',
);
export const AvatarGroupCount = withClassic(ErdenAvatarGroupCount, 'classic:font-normal', 'AvatarGroupCount');
