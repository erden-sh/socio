import type { ReactElement } from 'react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/** Shows an icon button's `name` while the pointer is on it or the keyboard is at it. */
export function Named({ name, children }: { name: string; children: ReactElement }) {
    return (
        <TooltipProvider delayDuration={300}>
            <Tooltip>
                <TooltipTrigger
                    asChild
                    // Not when the focus comes back after a click, as when what the button opened is closed.
                    onFocus={(event) => {
                        if (!event.currentTarget.matches(':focus-visible')) {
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
