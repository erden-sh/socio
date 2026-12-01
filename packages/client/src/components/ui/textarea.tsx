import { Textarea as ErdenTextarea } from '@erden-sh/ui/components/textarea';

import { FIELD_TRANSITION, FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/textarea';

// Socio's old field classes, for the classic look (classic.tsx).
export const Textarea = withClassic(ErdenTextarea, `${FIELD_TRANSITION} ${FOCUS_RING} ${INVALID_RING}`, 'Textarea');
