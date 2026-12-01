import { TableHead as ErdenTableHead } from '@erden-sh/ui/components/table';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/table';

// Socio's old table classes, for the classic look (classic.tsx).
export const TableHead = withClassic(ErdenTableHead, 'classic:text-foreground', 'TableHead');
