import { Send } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';
import type { TelegramStatus } from '@socio/shared/types';

import type { ClientModule } from '../types';

/** The sidebar badge's words for Telegram's state (`modules`, the root's). */
const telegramStatusKey = {
    not_configured: 'modules:badge.telegram.not-configured',
    connecting: 'modules:badge.telegram.connecting',
    online: 'modules:badge.telegram.online',
    failed: 'modules:badge.telegram.failed',
} as const satisfies Record<TelegramStatus, `modules:badge.telegram.${string}`>;

/** Telegram: link your account; shown once the bot is configured. */
export const telegramModule: ClientModule = {
    id: MODULE_IDS.telegram,
    title: 'modules:title.telegram',
    description: 'modules.details:description.telegram',
    icon: Send,
    tone: 'sky',
    order: 80,
    access: ({ workspace }) => workspace.setup.telegram !== 'not_configured',
    opens: { path: '/settings/telegram' },
    sidebar: 'integrations',
    badge: (context) => context.t(telegramStatusKey[context.workspace.setup.telegram]),
};
