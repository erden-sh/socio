import { DialogContent as ErdenDialogContent } from '@erden-sh/ui/components/dialog';
import { XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

import { DIALOG_CONTENT, useClassicLook, withClassic } from './classic';

export * from '@erden-sh/ui/components/dialog';

// Socio's old dialog classes, for the classic look (classic.tsx); its overlay is in styles/classic.css.
const ClassicDialogContent = withClassic(ErdenDialogContent, DIALOG_CONTENT, 'DialogContent');

/** Under the Socio palette, the old dialog, with its old close button (a ring on focus, no outline). */
export function DialogContent({
    children,
    showCloseButton = true,
    ...props
}: ComponentProps<typeof ErdenDialogContent>) {
    if (!useClassicLook()) {
        return (
            <ErdenDialogContent showCloseButton={showCloseButton} {...props}>
                {children}
            </ErdenDialogContent>
        );
    }
    return (
        <ClassicDialogContent showCloseButton={false} {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close
                    data-slot="dialog-close"
                    className="absolute top-4 right-4 rounded-xs opacity-70 pointer-coarse:after:absolute pointer-coarse:after:-inset-3.5 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                >
                    <XIcon />
                    <span className="sr-only">Close</span>
                </DialogPrimitive.Close>
            )}
        </ClassicDialogContent>
    );
}
