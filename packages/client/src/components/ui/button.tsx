import { Button as ErdenButton, buttonVariants as erdenButtonVariants } from '@erden-sh/ui/components/button';
import { clsx } from 'clsx';

import { FOCUS_RING, INVALID_RING, withClassic, withClassicClassName } from './classic';

export * from '@erden-sh/ui/components/button';

/** Socio's old button classes, for the classic look (classic.tsx). */
const classicButton = (variant?: string | null) =>
    `classic:transition-all classic:ease-(--default-transition-timing-function) classic:motion-reduce:transition-all classic:motion-safe:active:scale-none ${FOCUS_RING} ${INVALID_RING}` +
    (variant === 'destructive'
        ? ' classic:focus-visible:ring-destructive/20 classic:dark:focus-visible:ring-destructive/40'
        : '');

export const Button = withClassic(ErdenButton, ({ variant }) => classicButton(variant), 'Button');

export const buttonVariants: typeof erdenButtonVariants = (props) => {
    const { className, class: classProp, ...variants } = props ?? {};
    const own = clsx(className, classProp) || undefined;
    return erdenButtonVariants({ ...variants, className: withClassicClassName(classicButton(variants.variant), own) });
};
