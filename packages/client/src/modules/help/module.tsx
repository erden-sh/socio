import { BookOpen, Compass } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import { MODULE_IDS } from '@socio/shared/modules';

import { useOnDemand } from '../../i18n/on-demand';
import { searchWords } from '../derive';
import { openGuides } from '../onboarding/events';
import type { ClientModule, SlotProps } from '../types';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

/** "Getting started & guides" in the account menu (`help`, on demand). */
function GuidesItem({ close }: SlotProps['account.items']) {
    const worded = useOnDemand(['help']);
    const { t } = useTranslation(['help']);
    if (!worded) {
        return null;
    }
    return (
        <DropdownMenuItem
            onSelect={() => {
                close();
                openGuides();
            }}
        >
            <Compass />
            {t('help:guides')}
        </DropdownMenuItem>
    );
}
export const helpModule: ClientModule = {
    id: MODULE_IDS.help,
    title: 'modules:title.help',
    description: 'modules.details:description.help',
    icon: BookOpen,
    tone: 'sky',
    order: 99,
    opens: { path: '/docs' },
    sidebar: 'help',
    launcher: false,
    slots: { 'account.items': [GuidesItem] },
    commands: (context) => [
        {
            id: 'help:guides',
            label: context.t('modules.details:commands.guides'),
            group: 'Help',
            icon: Compass,
            keywords: searchWords(context, 'modules.details:keywords.guides'),
            run: () => openGuides(),
        },
        {
            id: 'help:getting-started',
            label: context.t('modules.details:commands.getting-started'),
            group: 'Help',
            icon: Compass,
            keywords: searchWords(context, 'modules.details:keywords.getting-started'),
            run: () => openGuides('getting-started'),
        },
    ],
};
