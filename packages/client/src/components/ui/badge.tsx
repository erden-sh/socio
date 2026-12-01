import { Badge as ErdenBadge } from '@erden-sh/ui/components/badge';
import type { ComponentProps } from 'react';

import { useClassicLook } from './classic';
import { ClassicBadge } from './classic-parts';

export * from '@erden-sh/ui/components/badge';

/** Under the Socio palette, Socio's old badge (its focus ring over the browser's outline). */
export function Badge(props: ComponentProps<typeof ErdenBadge>) {
    return useClassicLook() ? (
        <ClassicBadge {...(props as ComponentProps<typeof ClassicBadge>)} />
    ) : (
        <ErdenBadge {...props} />
    );
}
