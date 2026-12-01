import { Skeleton as ErdenSkeleton } from '@erden-sh/ui/components/skeleton';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/skeleton';

// Socio's old skeleton pulsed under reduced motion too, for the classic look (classic.tsx).
export const Skeleton = withClassic(ErdenSkeleton, 'classic:animate-pulse', 'Skeleton');
