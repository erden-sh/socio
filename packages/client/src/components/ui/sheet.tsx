import { SheetContent as ErdenSheetContent } from '@erden-sh/ui/components/sheet';
import { XIcon } from 'lucide-react';
import { Dialog as SheetPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

import { useClassicLook, withClassic } from './classic';

export * from '@erden-sh/ui/components/sheet';

// Socio's old sheet timing, for the classic look (classic.tsx); its overlay is in styles/classic.css.
const ClassicSheetContent = withClassic(
    ErdenSheetContent,
    'transition ease-in-out data-[state=closed]:duration-300 data-[state=open]:duration-500 [--tw-animation-duration:initial] data-[state=closed]:[--tw-animation-duration:initial]',
    'SheetContent',
);

/** Under the Socio palette, the old sheet, with its old close button (a ring on focus, no outline). */
export function SheetContent({ children, showCloseButton = true, ...props }: ComponentProps<typeof ErdenSheetContent>) {
    if (!useClassicLook()) {
        return (
            <ErdenSheetContent showCloseButton={showCloseButton} {...props}>
                {children}
            </ErdenSheetContent>
        );
    }
    return (
        <ClassicSheetContent showCloseButton={false} {...props}>
            {children}
            {showCloseButton && (
                <SheetPrimitive.Close className="absolute top-4 right-4 rounded-xs opacity-70 pointer-coarse:after:absolute pointer-coarse:after:-inset-3.5 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-secondary">
                    <XIcon className="size-4" />
                    <span className="sr-only">Close</span>
                </SheetPrimitive.Close>
            )}
        </ClassicSheetContent>
    );
}
