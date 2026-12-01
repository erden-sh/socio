import { TabsTrigger as ErdenTabsTrigger } from '@erden-sh/ui/components/tabs';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/tabs';

// Socio's old tab classes, for the classic look (classic.tsx).
export const TabsTrigger = withClassic(
    ErdenTabsTrigger,
    'text-foreground/60 dark:text-muted-foreground transition-all',
    'TabsTrigger',
);
