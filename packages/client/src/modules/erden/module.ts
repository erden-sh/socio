import { BookA } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import type { ClientModule } from '../types';

/**
 * Erden: the projects that say what a workspace's words and numbers mean.
 * Everyone reads them and admins change them. Behind the `erden-projects`
 * flag; the server answers its routes only while the flag is on.
 */
export const erdenModule: ClientModule = {
    id: MODULE_IDS.erden,
    title: 'modules:title.erden',
    description: 'modules.details:description.erden',
    icon: BookA,
    tone: 'emerald',
    order: 46,
    opens: { path: '/erden' },
    sidebar: 'workspace',
    access: ({ workspace }) => !!workspace.flags?.on.includes('erden-projects'),
};
