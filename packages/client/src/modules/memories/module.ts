import { BookOpen, Plus } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import { searchWords } from '../derive';
import type { ClientModule } from '../types';

/** Memories: preferences the user shares with their Dots. */
export const memoriesModule: ClientModule = {
    id: MODULE_IDS.memories,
    title: 'modules:title.memories',
    description: 'modules.details:description.memories',
    icon: BookOpen,
    tone: 'violet',
    order: 40,
    opens: { path: '/memories' },
    sidebar: 'workspace',
    badge: ({ state }) => state.memories.length,
    commands: (context) => [
        {
            id: 'memories:add',
            label: context.t('modules.details:commands.add-memory'),
            group: 'Actions',
            keywords: searchWords(context, 'modules.details:keywords.add-memory'),
            icon: Plus,
            run: ({ shell }) => shell.openDialog({ type: 'memory' }),
        },
    ],
};
