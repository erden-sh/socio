import {
    SelectContent as ErdenSelectContent,
    SelectTrigger as ErdenSelectTrigger,
} from '@erden-sh/ui/components/select';

import { FIELD_TRANSITION, FOCUS_RING, INVALID_RING, POPUP_ANIMATION, withClassic } from './classic';

export * from '@erden-sh/ui/components/select';

// Socio's old select classes, for the classic look (classic.tsx).
export const SelectTrigger = withClassic(
    ErdenSelectTrigger,
    `${FIELD_TRANSITION} ${FOCUS_RING} ${INVALID_RING}`,
    'SelectTrigger',
);
export const SelectContent = withClassic(ErdenSelectContent, POPUP_ANIMATION, 'SelectContent');
