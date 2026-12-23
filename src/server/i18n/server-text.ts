import type { i18n, Resource } from 'i18next';

import { createI18n } from '@socio/i18n';
import { eligibleLocales, explicitLocales, namespaceEntry, type I18nManifest } from '@socio/i18n/manifest';
import { negotiateLocale, resolveRequestLocale, type LocaleSources } from '@socio/i18n/negotiate';
import { SOURCE_LOCALE, isSupportedLocale, resolutionChain } from '@socio/i18n/registry';

import type {
    I18nCatalogShape,
    ServerKey,
    ServerNamespace,
    ServerTextShape,
    TextFormat,
    TextValues,
} from './contract.js';

/** What the server writes from, and `common` for the nested product name (`$t(common:product)`). */
const NAMESPACES: readonly (ServerNamespace | 'common')[] = [
    'notifications',
    'telegram.bot',
    'emails',
    'approvals.requests',
    'schedules.cadence',
    'common',
];

export interface ServerTextOptions {
    /** The dictionaries: the process's catalog (`processI18nCatalog`), over the build's dist/i18n. */
    readonly catalog: Pick<I18nCatalogShape, 'manifest' | 'file'>;
    /** The person's saved locale (`user_preferences.locale`); null or unset when they never chose one. */
    readonly preference: (userId: string) => string | null | undefined;
    /** The workspace's default locale, for people who never chose one. There is no such setting yet. */
    readonly workspaceLocale?: () => string | null | undefined;
    /** Operational lines only: never a person's text. */
    readonly log?: (line: string) => void;
}

/**
 * Text the server writes to people, in their language (`ServerTextShape`
 * in contract.ts says what it promises). One i18next instance per locale,
 * made on first use with the namespaces' files for the locale and its
 * fallbacks, and kept: the build's files don't change while the process
 * runs.
 */
export function createServerText(options: ServerTextOptions): ServerTextShape {
    const { catalog } = options;
    let manifest: I18nManifest | undefined;
    let named: readonly string[] | undefined;
    const instances = new Map<string, i18n>();
    const reported = new Set<string>();

    const read = () => (manifest ??= catalog.manifest());
    /** The locales a preference may name: the offered ones, and en-XA when the build has it. */
    const choosable = () => (named ??= explicitLocales(read()));
    const usable = (tag: string | null | undefined): tag is string =>
        isSupportedLocale(tag) && choosable().includes(tag);

    function dictionaries(locale: string) {
        const resources: Resource = {};
        for (const tag of resolutionChain(locale)) {
            for (const ns of NAMESPACES) {
                const hash = namespaceEntry(read(), tag, ns)?.hash;
                const file = hash ? catalog.file(tag, ns, hash) : undefined;
                if (file) {
                    (resources[tag] ??= {})[ns] = JSON.parse(Buffer.from(file.body).toString('utf8'));
                }
            }
        }
        return resources;
    }

    function instance(locale: string) {
        let found = instances.get(locale);
        if (!found) {
            found = createI18n({ locale, resources: dictionaries(locale), namespaces: NAMESPACES });
            instances.set(locale, found);
        }
        return found;
    }

    const localeFor = (userId: string) => {
        const preference = options.preference(userId);
        if (usable(preference)) {
            return preference;
        }
        const fallback = options.workspaceLocale?.();
        return usable(fallback) ? fallback : SOURCE_LOCALE;
    };

    const t = (locale: string, key: ServerKey, values: TextValues = {}, format: TextFormat = 'html') => {
        const i18next = instance(usable(locale) ? locale : SOURCE_LOCALE);
        if (!i18next.exists(key, values)) {
            // Only a build without the key in en-US gets here: say so once,
            // and send nothing rather than the key.
            if (!reported.has(key)) {
                reported.add(key);
                options.log?.(`i18n: the server's dictionaries have no ${key}; sent an empty string.`);
            }
            return '';
        }
        const translate = i18next.t as unknown as (key: string, options: object) => string;
        return translate(key, { ...values, interpolation: { escapeValue: format === 'html' } });
    };

    const localeForRequest = (sources: Omit<LocaleSources, 'preference'>, userId?: string | null) =>
        resolveRequestLocale(
            { ...sources, preference: userId ? options.preference(userId) : null },
            eligibleLocales(read()),
            choosable(),
        );

    return {
        localeFor,
        // Never the pseudo-locale: only a preference names it, as on the web.
        negotiate: (tags) =>
            negotiateLocale(
                tags.filter((tag): tag is string => !!tag),
                eligibleLocales(read()),
            ),
        localeForRequest,
        t,
        tFor: (userId, format = 'html') => {
            const locale = localeFor(userId);
            return (key, values) => t(locale, key, values, format);
        },
    };
}
