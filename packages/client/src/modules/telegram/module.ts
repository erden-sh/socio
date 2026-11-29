import { Send } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';
import type { TelegramStatus } from '@socio/shared/types';

import type { ClientModule } from '../types';

/**
 * The sidebar badge's words for Telegram's state. English, like every
 * module's title and badge (module.ts): a module's words have no
 * translation yet.
 */
const telegramStatusText: Record<TelegramStatus, string> = {
    not_configured: 'not configured',
    connecting: 'connecting',
    online: 'online',
    failed: 'not connected',
};

/** Telegram: link your account; shown once the bot is configured. */
export const telegramModule: ClientModule = {
    id: MODULE_IDS.telegram,
    title: 'Telegram',
    description: 'Link your account and talk to your socios from Telegram.',
    icon: Send,
    tone: 'sky',
    order: 80,
    access: ({ workspace }) => workspace.setup.telegram !== 'not_configured',
    opens: { path: '/settings/telegram' },
    sidebar: 'integrations',
    badge: ({ workspace }) => telegramStatusText[workspace.setup.telegram],
};
