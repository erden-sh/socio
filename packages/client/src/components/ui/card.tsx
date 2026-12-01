import {
    Card as ErdenCard,
    CardDescription as ErdenCardDescription,
    CardHeader as ErdenCardHeader,
    CardTitle as ErdenCardTitle,
} from '@erden-sh/ui/components/card';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/card';

// Socio's old card classes, for the classic look (classic.tsx).
export const Card = withClassic(ErdenCard, 'classic:min-w-auto classic:shadow-sm', 'Card');
export const CardHeader = withClassic(
    ErdenCardHeader,
    'classic:has-data-[slot=card-action]:grid-cols-[1fr_auto]',
    'CardHeader',
);
export const CardTitle = withClassic(
    ErdenCardTitle,
    'classic:leading-none classic:tracking-[inherit] classic:[overflow-wrap:inherit]',
    'CardTitle',
);
export const CardDescription = withClassic(ErdenCardDescription, 'classic:[overflow-wrap:inherit]', 'CardDescription');
