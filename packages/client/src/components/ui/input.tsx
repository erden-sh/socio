import { Input as ErdenInput } from '@erden-sh/ui/components/input';

import { FIELD_TRANSITION, FOCUS_RING, INVALID_RING, withClassic } from './classic';

export * from '@erden-sh/ui/components/input';

// Socio's old field classes, for the classic look (classic.tsx).
export const Input = withClassic(ErdenInput, `${FIELD_TRANSITION} ${FOCUS_RING} ${INVALID_RING}`, 'Input');
