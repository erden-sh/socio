import { Checkbox as ErdenCheckbox } from '@erden-sh/ui/components/checkbox';
import type { ComponentProps } from 'react';

import { useClassicLook } from './classic';
import { ClassicCheckbox } from './classic-parts';

export * from '@erden-sh/ui/components/checkbox';

/** Under the Socio palette, Socio's old checkbox (indeterminate looks unchecked, with a check). */
export function Checkbox(props: ComponentProps<typeof ErdenCheckbox>) {
    return useClassicLook() ? <ClassicCheckbox {...props} /> : <ErdenCheckbox {...props} />;
}
