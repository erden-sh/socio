import { GraduationCap } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import type { ClientModule } from '../types';

import { ProposalsWidget } from './ProposalsWidget';

/** Learning for admins (review), Skills for members (published skills). */
export const learningModule: ClientModule = {
    id: MODULE_IDS.learning,
    title: 'modules:title.learning',
    memberTitle: 'modules:member-title.learning',
    description: 'modules.details:description.learning',
    memberDescription: 'modules.details:member-description.learning',
    icon: GraduationCap,
    tone: 'emerald',
    order: 50,
    opens: { path: '/learning' },
    sidebar: 'workspace',
    slots: { 'home.widgets': [ProposalsWidget] },
};
