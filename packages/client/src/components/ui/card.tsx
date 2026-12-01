import {
    Card as ErdenCard,
    CardDescription as ErdenCardDescription,
    CardHeader as ErdenCardHeader,
    CardTitle as ErdenCardTitle,
} from '@erden-sh/ui/components/card';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/card';

// Socio's old card classes, for the classic look (classic.tsx).
export const Card = withClassic(ErdenCard, 'min-w-auto shadow-sm', 'Card');
export const CardHeader = withClassic(
    ErdenCardHeader,
    'has-data-[slot=card-action]:grid-cols-[1fr_auto]',
    'CardHeader',
);
export const CardTitle = withClassic(
    ErdenCardTitle,
    'leading-none tracking-[inherit] [overflow-wrap:inherit]',
    'CardTitle',
);
export const CardDescription = withClassic(ErdenCardDescription, '[overflow-wrap:inherit]', 'CardDescription');
