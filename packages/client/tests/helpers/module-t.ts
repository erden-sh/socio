import { createI18n } from '@socio/i18n';

import details from '../../../i18n/locales/en-US/modules.details.json';
import modules from '../../../i18n/locales/en-US/modules.json';
import type { ModuleT } from '../../src/modules/types';

/**
 * The modules' `t` (`ModuleContext.t`) in en-US, for tests that build a
 * module context by hand: titles, descriptions and badges read as they do
 * in the app.
 */
export const moduleT = createI18n({
    locale: 'en-US',
    resources: { 'en-US': { modules, 'modules.details': details } },
    namespaces: ['modules', 'modules.details'],
}).getFixedT('en-US') as unknown as ModuleT;
