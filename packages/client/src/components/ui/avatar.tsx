import {
    AvatarFallback as ErdenAvatarFallback,
    AvatarGroupCount as ErdenAvatarGroupCount,
    AvatarImage as ErdenAvatarImage,
} from '@erden-sh/ui/components/avatar';
import type { ComponentProps } from 'react';

import { useClassicLook, withClassic } from './classic';
import { ClassicAvatarFallback, ClassicAvatarGroupCount } from './classic-parts';

export * from '@erden-sh/ui/components/avatar';

// Socio's old avatar parts, for the classic look (classic.tsx).
export const AvatarImage = withClassic(ErdenAvatarImage, 'object-fill', 'AvatarImage');

export function AvatarFallback(props: ComponentProps<typeof ErdenAvatarFallback>) {
    return useClassicLook() ? <ClassicAvatarFallback {...props} /> : <ErdenAvatarFallback {...props} />;
}

export function AvatarGroupCount(props: ComponentProps<typeof ErdenAvatarGroupCount>) {
    return useClassicLook() ? <ClassicAvatarGroupCount {...props} /> : <ErdenAvatarGroupCount {...props} />;
}
