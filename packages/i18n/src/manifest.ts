import { LOCALES, PSEUDO_LOCALE, SOURCE_LOCALE, isSupportedLocale, resolutionChain } from './registry.js';

/**
 * The dictionaries a build holds (`dist/i18n/manifest.json`), as
 * `GET /i18n/manifest.json` serves it. Each namespace file is at
 * `/i18n/<locale>/<ns>.<hash>.json` and never changes.
 */
export interface NamespaceEntry {
    /** The file's content hash: its URL and ETag. */
    readonly hash: string;
    /** The en-US source's shape (keys, suffixes, variables): `sourceHash` in keys.ts. */
    readonly sourceHash: string;
}

export interface LocaleEntry {
    /** The share of en-US's strings this locale translates, through its fallback chain: 0 to 1. */
    readonly coverage: number;
    /**
     * How many strings of the essential namespaces (`isEssentialNamespace`)
     * it doesn't translate, through its fallback chain. Absent in a manifest
     * from before the rule, which the gate reads as none.
     */
    readonly missingEssential?: number;
    readonly ns: Readonly<Record<string, NamespaceEntry>>;
}

export interface I18nManifest {
    /** The Socio release the files were built for. */
    readonly release: string;
    readonly locales: Readonly<Record<string, LocaleEntry>>;
}

/**
 * A locale is offered in Settings › Language once it translates this share
 * of en-US, and every string of the essential namespaces.
 */
export const COVERAGE_GATE = 0.95;

/**
 * The namespaces a locale translates in full before it is offered: the
 * shared words (`common`), the shell's (`shell`), notifications and every
 * feature's error messages (`errors.<feature>`, all of them together).
 */
export const isEssentialNamespace = (ns: string) =>
    ns === 'common' || ns === 'shell' || ns === 'notifications' || ns.startsWith('errors.');

/** Whether a locale's entry passes the gate: the share, and nothing essential left untranslated. */
export const passesGate = (entry: LocaleEntry) => entry.coverage >= COVERAGE_GATE && !entry.missingEssential;

/** The path of one namespace file. */
export const namespacePath = (locale: string, ns: string, hash: string) => `/i18n/${locale}/${ns}.${hash}.json`;

/** The manifest's path; `?locales=a,b` narrows it. */
export const MANIFEST_PATH = '/i18n/manifest.json';

const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * A namespace's entry in a locale, or undefined. Looks up own keys only:
 * the locale and namespace often come from a request, and `constructor`
 * or `__proto__` must find nothing, not an object's inherited members.
 */
export function namespaceEntry(
    manifest: I18nManifest | undefined,
    locale: string,
    ns: string,
): NamespaceEntry | undefined {
    if (!manifest || !own(manifest.locales, locale)) {
        return undefined;
    }
    const entry = manifest.locales[locale]!;
    return own(entry.ns, ns) ? entry.ns[ns] : undefined;
}

/** Whether the manifest has `locale`, as an own key. */
export const hasLocale = (manifest: I18nManifest | undefined, locale: string) =>
    !!manifest && own(manifest.locales, locale);

/** The file for a namespace in a locale, or undefined when the build has none (a sparse locale). */
export function namespaceUrl(manifest: I18nManifest, locale: string, ns: string): string | undefined {
    const entry = namespaceEntry(manifest, locale, ns);
    return entry && namespacePath(locale, ns, entry.hash);
}

/**
 * Whether a client should take a server's copy of a namespace over its own
 * bundled one: only when both were built from the same en-US keys and
 * variables, so every key the code asks for is there with the variables it
 * passes. A different hash means another release's strings: keep the
 * bundled copy.
 */
export function acceptsServerNamespace(server: NamespaceEntry | undefined, bundledSourceHash: string): boolean {
    return !!server && server.sourceHash === bundledSourceHash;
}

/**
 * The locales Settings › Language offers: registered, not pseudo, and
 * through the coverage gate in this manifest (`passesGate`). en-US always.
 */
export function offeredLocales(manifest: I18nManifest | undefined): string[] {
    const offered = Object.entries(manifest?.locales ?? {})
        .filter(([locale, entry]) => {
            if (!isSupportedLocale(locale)) {
                return false;
            }
            const info = LOCALES[locale];
            return !('pseudo' in info) && passesGate(entry);
        })
        .map(([locale]) => locale);
    return offered.includes(SOURCE_LOCALE) ? offered : [SOURCE_LOCALE, ...offered];
}

/** Whether there is a language to choose: two offered locales or more (`offeredLocales`). */
export const hasLanguageChoice = (offered: readonly string[]) => offered.length >= 2;

/**
 * Settings › Language shows only when there is a choice. With en-US alone
 * (today's build) it doesn't render; the preference API works regardless.
 */
export const languageSettingVisible = (manifest: I18nManifest | undefined) =>
    hasLanguageChoice(offeredLocales(manifest));

/**
 * The locales a request or a device may resolve to: exactly the offered
 * ones (`offeredLocales`). One set for the server's negotiation, the
 * `socio_locale` cookie, a saved preference and the Language setting's
 * "Match my device", so a partly translated locale is never picked, and
 * the server and the browser always agree. The pseudo-locale is the one
 * exception, and only when named explicitly (`explicitLocales`).
 */
export const eligibleLocales = (manifest: I18nManifest | undefined): string[] => offeredLocales(manifest);

/**
 * What a cookie or a saved preference may name: the eligible locales, and
 * the pseudo-locale when the build has it, for tests and smoke checks. Never
 * negotiated from a browser's languages.
 */
export function explicitLocales(manifest: I18nManifest | undefined): string[] {
    const eligible = eligibleLocales(manifest);
    return hasLocale(manifest, PSEUDO_LOCALE) ? [...eligible, PSEUDO_LOCALE] : eligible;
}

/** The manifest with only `locales` and the locales their keys fall back to kept (es-US brings es-419 and en-US). */
export function narrowManifest(manifest: I18nManifest, locales: readonly string[] | undefined): I18nManifest {
    if (!locales) {
        return manifest;
    }
    const wanted = new Set([SOURCE_LOCALE, ...locales.flatMap(resolutionChain)]);
    return {
        release: manifest.release,
        locales: Object.fromEntries(Object.entries(manifest.locales).filter(([locale]) => wanted.has(locale))),
    };
}
