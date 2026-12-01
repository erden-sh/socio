import { MessageCircleQuestion } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import { searchWords } from '../derive';
import type { ClientModule } from '../types';

import { openAsk } from './ask-context';
import { AskButton, AskMenuItem } from './AskPanel';

/**
 * "Ask a socio" (CB-26): a panel on every screen, from the header, ⌘J or
 * Ctrl+J, or the palette, bound to the person's own conversation about the
 * screen's page, issue, dataset or schedule. No page of its own.
 */
export const askModule: ClientModule = {
    id: MODULE_IDS.ask,
    title: 'modules:title.ask',
    description: 'modules.details:description.ask',
    icon: MessageCircleQuestion,
    tone: 'mint',
    order: 98,
    opens: { path: '/' },
    launcher: false,
    goTo: false,
    slots: { 'header.actions': [AskButton], 'header.menu': [AskMenuItem] },
    commands: (context) => [
        {
            id: 'ask:open',
            label: context.t('modules.details:commands.ask'),
            group: 'Actions',
            icon: MessageCircleQuestion,
            keywords: searchWords(context, 'modules.details:keywords.ask'),
            run: () => openAsk(),
        },
    ],
};
