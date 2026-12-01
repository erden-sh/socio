import { History } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import type { ClientModule } from '../types';

/** Runs: recent agent turns and their traces; admins see the team's. */
export const runsModule: ClientModule = {
    id: MODULE_IDS.runs,
    title: 'modules:title.runs',
    description: 'modules.details:description.runs',
    memberDescription: 'modules.details:member-description.runs',
    icon: History,
    tone: 'slate',
    order: 70,
    opens: { path: '/runs' },
    sidebar: 'workspace',
};
