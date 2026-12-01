import { Switch as ErdenSwitch } from '@erden-sh/ui/components/switch';

import { FOCUS_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/switch';

// Socio's old switch classes, for the classic look (classic.tsx); its thumb is in styles/classic.css.
export const Switch = withClassic(
    ErdenSwitch,
    `classic:shadow-xs classic:transition-all classic:ease-(--default-transition-timing-function) classic:motion-reduce:transition-all ${FOCUS_RING} classic:data-[state=unchecked]:border-transparent classic:data-[state=unchecked]:focus-visible:border-ring classic:data-[state=unchecked]:bg-input classic:dark:data-[state=unchecked]:bg-input/80`,
    'Switch',
);
