import { TabsTrigger as ErdenTabsTrigger } from '@erden-sh/ui/components/tabs';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/tabs';

// Socio's old tab classes, for the classic look (classic.tsx).
export const TabsTrigger = withClassic(
    ErdenTabsTrigger,
    'classic:text-foreground/60 classic:dark:text-muted-foreground classic:transition-all classic:motion-reduce:transition-all classic:motion-reduce:after:transition-opacity',
    'TabsTrigger',
);
