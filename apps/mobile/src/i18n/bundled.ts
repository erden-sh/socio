import type { Dictionary } from '@socio/i18n/keys';
import enUSGettingIn from '@socio/i18n/locales/en-US/app.getting-in.json';
import enUSCommon from '@socio/i18n/locales/en-US/common.json';
import es419GettingIn from '@socio/i18n/locales/es-419/app.getting-in.json';
import es419Common from '@socio/i18n/locales/es-419/common.json';

// The dictionaries every build carries (docs/I18N.md, Build and delivery): the
// app's namespaces in every shipped locale that has a file for them, so the
// screens before a workspace (Add workspace, sign-in, the lock) and an offline
// launch have their words. en-XA isn't here: it is made from en-US
// (`pseudoDictionary`) when the app shows it. A workspace server's own copy
// of a namespace may replace one of these (server-words.ts).
//
// A namespace joins APP_NAMESPACES when the app's first string moves into it;
// tests/i18n/bundled.test.ts fails while a file of an app namespace under
// packages/i18n/locales isn't imported here.

/**
 * The namespaces the app uses. `common` holds the product's name and the words shared with the
 * web (`@socio/shared`'s, such as DEACTIVATED_KEY); `app.getting-in` the screens before a workspace.
 */
export const APP_NAMESPACES = ['common', 'app.getting-in'] as const;

export type AppNamespace = (typeof APP_NAMESPACES)[number];

/** `BUNDLED[locale][ns]`: the shipped files, en-US complete, the others as sparse as their files are. */
export const BUNDLED: Readonly<Record<string, Readonly<Partial<Record<AppNamespace, Dictionary>>>>> = {
    'en-US': { common: enUSCommon, 'app.getting-in': enUSGettingIn },
    'es-419': { common: es419Common, 'app.getting-in': es419GettingIn },
};
