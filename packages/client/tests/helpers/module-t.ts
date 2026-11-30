import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createI18n } from '@socio/i18n';

import type { ModuleT } from '../../src/modules/types';

const locales = join(import.meta.dirname, '../../../i18n/locales/en-US');
const english = (ns: string) =>
    JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Record<string, unknown>;

/**
 * The modules' `t` (`ModuleContext.t`) in en-US, for tests that build a
 * module context by hand: titles, descriptions, badges and commands read
 * as they do in the app.
 */
export const moduleT = createI18n({
    locale: 'en-US',
    resources: { 'en-US': { modules: english('modules'), 'modules.details': english('modules.details') } },
    namespaces: ['modules', 'modules.details'],
}).getFixedT('en-US') as unknown as ModuleT;
