import { Settings2 } from 'lucide-react';

import { MODULE_IDS } from '@socio/shared/modules';

import { HomeToolRenderer } from '../../shell/home-now/HomeToolCard';
import type { ClientModule } from '../types';

import { PausedWidget } from './PausedWidget';
import { SETTINGS_HOME } from './sections';

/** Settings & setup: the settings pages under `/settings` (CB-95). */
export const settingsModule: ClientModule = {
    id: MODULE_IDS.settings,
    title: 'modules:title.settings',
    navLabel: 'modules:nav.settings',
    description: 'modules.details:description.settings',
    icon: Settings2,
    tone: 'slate',
    order: 90,
    opens: { path: SETTINGS_HOME },
    sidebar: 'settings',
    slots: { 'home.widgets': [PausedWidget] },
    // The chat's card for a socio's proposed change to Home (socio-196).
    toolRenderers: { cards: ['arrange_home'], Register: HomeToolRenderer },
};
