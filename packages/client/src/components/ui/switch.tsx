import { Switch as ErdenSwitch } from '@erden-sh/ui/components/switch';
import type { ComponentProps } from 'react';

import { useClassicLook } from './classic';
import { ClassicSwitch } from './classic-parts';

export * from '@erden-sh/ui/components/switch';

/** Under the Socio palette, Socio's old switch and its thumb. */
export function Switch(props: ComponentProps<typeof ErdenSwitch>) {
    return useClassicLook() ? <ClassicSwitch {...props} /> : <ErdenSwitch {...props} />;
}
