import { TableHead as ErdenTableHead, TableRow as ErdenTableRow } from '@erden-sh/ui/components/table';

import { withClassic } from './classic';

export * from '@erden-sh/ui/components/table';

// Socio's old table classes, for the classic look (classic.tsx).
export const TableRow = withClassic(ErdenTableRow, 'classic:motion-reduce:transition-colors', 'TableRow');
export const TableHead = withClassic(ErdenTableHead, 'classic:text-foreground', 'TableHead');
