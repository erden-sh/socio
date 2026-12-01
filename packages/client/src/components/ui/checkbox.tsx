import { Checkbox as ErdenCheckbox } from '@erden-sh/ui/components/checkbox';

import { FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/checkbox';

// Socio's old checkbox classes, for the classic look (classic.tsx).
export const Checkbox = withClassic(
    ErdenCheckbox,
    `classic:border-input classic:shadow-xs classic:transition-shadow classic:ease-(--default-transition-timing-function) classic:motion-reduce:transition-shadow ${FOCUS_RING} ${INVALID_RING} classic:data-[state=checked]:border-primary`,
    'Checkbox',
);
