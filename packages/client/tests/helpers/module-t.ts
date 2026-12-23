import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createI18n } from '@socio/i18n';

import type { ModuleT } from '../../src/modules/types';

const locales = join(import.meta.dirname, '../../../i18n/locales/en-US');
const english = (ns: string) =>
    JSON.parse(readFileSync(join(locales, `${ns}.json`), 'utf8')) as Record<string, unknown>;

/**
 * The modules' `t` (`ModuleContext.t`) in `locale`, en-US behind it as in
 * the app, with `words` (namespace → dictionary) for that locale.
 */
export const moduleTIn = (locale: string, words: Record<string, Record<string, unknown>> = {}) =>
    createI18n({
        locale,
        resources: {
            'en-US': {
                modules: english('modules'),
                'modules.details': english('modules.details'),
                'spaces.nav': english('spaces.nav'),
            },
            ...(locale === 'en-US' ? {} : { [locale]: words }),
        },
        namespaces: ['modules', 'modules.details', 'spaces.nav'],
    }).getFixedT(locale) as unknown as ModuleT;

/**
 * The modules' `t` in en-US, for tests that build a module context by
 * hand: titles, descriptions, badges and commands read as they do in the
 * app.
 */
export const moduleT = moduleTIn('en-US');
