import { Badge as ErdenBadge, badgeVariants as erdenBadgeVariants } from '@erden-sh/ui/components/badge';
import { clsx } from 'clsx';

import { INVALID_RING, withClassic, withClassicClassName } from './classic';

export * from '@erden-sh/ui/components/badge';

/** Socio's old badge classes, for the classic look (classic.tsx): a ring on focus, over the browser's outline. */
const classicBadge = (variant?: string | null) =>
    'classic:transition-[color,box-shadow] classic:ease-(--default-transition-timing-function) classic:motion-reduce:transition-[color,box-shadow] classic:focus-visible:[outline:revert-layer] classic:focus-visible:[outline-offset:revert-layer] classic:focus-visible:border-ring classic:focus-visible:ring-[3px] classic:focus-visible:ring-ring/50 ' +
    INVALID_RING +
    (variant === 'destructive'
        ? ' classic:focus-visible:ring-destructive/20 classic:dark:focus-visible:ring-destructive/40'
        : '');

export const Badge = withClassic(ErdenBadge, ({ variant }) => classicBadge(variant), 'Badge');

export const badgeVariants: typeof erdenBadgeVariants = (props) => {
    const { className, class: classProp, ...variants } = props ?? {};
    const own = clsx(className, classProp) || undefined;
    return erdenBadgeVariants({ ...variants, className: withClassicClassName(classicBadge(variants.variant), own) });
};
