import { Button as ErdenButton } from '@erden-sh/ui/components/button';

import { FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/button';

/** Socio's old button classes, for the classic look (classic.tsx). */
export const classicButton = (variant?: string | null) =>
    `transition-all ease-(--default-transition-timing-function) motion-safe:active:scale-none ${FOCUS_RING} ${INVALID_RING}` +
    (variant === 'destructive' ? ' focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40' : '');

export const Button = withClassic(ErdenButton, ({ variant }) => classicButton(variant), 'Button');
