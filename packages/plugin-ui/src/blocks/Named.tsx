import type { ReactElement } from 'react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Whether the person's last act was anything but moving with Tab: what gets the focus then got it from the page, as a
 * button does when the box it opened is closed. After Escape the browser takes that for the keyboard's focus too.
 */
let acted = false;
if (typeof window !== 'undefined') {
    window.addEventListener('keydown', ({ key }) => (acted = key !== 'Tab'), true);
    window.addEventListener('pointerdown', () => (acted = true), true);
    // From the browser's own bar the focus comes in without a key the page is told of.
    window.addEventListener('blur', ({ target }) => {
        if (target === window) {
            acted = false;
        }
    });
}

/** Shows an icon button's `name` while the pointer is on it or the keyboard is at it. */
export function Named({ name, children }: { name: string; children: ReactElement }) {
    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip>
                <TooltipTrigger
                    asChild
                    onFocus={(event) => {
                        if (acted || !event.currentTarget.matches(':focus-visible')) {
                            event.preventDefault();
                        }
                    }}
                >
                    {children}
                </TooltipTrigger>
                {/* The button's own label says it to a screen reader. */}
                <TooltipContent aria-hidden="true">{name}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
}
