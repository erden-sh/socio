import { Command, CommandDialog as ErdenCommandDialog } from '@erden-sh/ui/components/command';
import type { ComponentProps } from 'react';

import { useClassicLook } from './classic';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './dialog';

import { cn } from '@/lib/utils';

export * from '@erden-sh/ui/components/command';

/** Under the Socio palette, the old command palette: Socio's own dialog (classic.tsx) around Erden UI's Command. */
export function CommandDialog(props: ComponentProps<typeof ErdenCommandDialog>) {
    const classic = useClassicLook();
    if (!classic) {
        return <ErdenCommandDialog {...props} />;
    }
    const {
        title = 'Command Palette',
        description = 'Search for a command to run...',
        children,
        className,
        showCloseButton = true,
        commandProps,
        trigger,
        ...rest
    } = props;
    return (
        <Dialog {...rest}>
            {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
            <DialogContent className={cn('overflow-hidden p-0', className)} showCloseButton={showCloseButton}>
                <DialogHeader className="sr-only">
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <Command
                    {...commandProps}
                    className="**:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-3 [&_[cmdk-item]_svg]:h-5 [&_[cmdk-item]_svg]:w-5"
                >
                    {children}
                </Command>
            </DialogContent>
        </Dialog>
    );
}
