'use client';

import { Toaster as LibraryToaster } from '@erden-sh/ui/components/sonner';
import type { ToasterProps } from 'sonner';

import { useThemeChoice } from '@/shell/theme';

export function Toaster(props: ToasterProps) {
    const { choice } = useThemeChoice();
    return <LibraryToaster theme={choice} {...props} />;
}
