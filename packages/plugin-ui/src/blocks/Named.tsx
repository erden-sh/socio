import type { ReactElement } from 'react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Whether the focus came to `button` from elsewhere on the page, as with Tab. It comes back from what the button opened
 * out of that box, or from nowhere once the box is gone, and after Escape the browser takes that for the keyboard's too.
 */
const cameByTab = (button: Element, from: EventTarget | null) => {
    const box = '[role="dialog"]';
    return button.matches(':focus-visible') && from instanceof Element && from.closest(box) === button.closest(box);
};

/** Shows an icon button's `name` while the pointer is on it or the keyboard is at it. */
export function Named({ name, children }: { name: string; children: ReactElement }) {
    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip>
                <TooltipTrigger
                    asChild
                    onFocus={(event) => {
                        if (!cameByTab(event.currentTarget, event.relatedTarget)) {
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
