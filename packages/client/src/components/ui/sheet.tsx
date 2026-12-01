import { SheetContent as ErdenSheetContent } from '@erden-sh/ui/components/sheet';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/sheet';

// Socio's old sheet timing, for the classic look (classic.tsx); its overlay and close button are in styles/classic.css.
export const SheetContent = withClassic(
    ErdenSheetContent,
    'classic:transition classic:ease-in-out classic:data-[state=closed]:duration-300 classic:data-[state=open]:duration-500 classic:[--tw-animation-duration:initial] classic:data-[state=closed]:[--tw-animation-duration:initial] classic:motion-reduce:data-[state=closed]:animate-out classic:motion-reduce:data-[state=open]:animate-in',
    'SheetContent',
);
