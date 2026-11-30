import { PlugZap } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import type { ClientModule } from '../types';

/** Connected agents (CB-90): everyone's external agents and their grants, for admins. */
export const connectedAgentsModule: ClientModule = {
    id: MODULE_IDS.connectedAgents,
    title: 'modules:title.connected-agents',
    description: 'modules.details:description.connected-agents',
    icon: PlugZap,
    tone: 'slate',
    order: 73,
    access: 'admin',
    opens: { path: '/admin/agents' },
    sidebar: 'workspace',
};
