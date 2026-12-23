/**
 * What other features may know of the dictionaries (`@socio/i18n`'s build,
 * served from this server): the catalog's tag and shape, and plain types.
 * It imports only `effect` and `@socio/*`, and holds no logic.
 *
 * The catalog holds only UI strings: the files built from
 * packages/i18n/locales, never workspace data, so its routes are public
 * (signed-out pages and the native app read them before signing in) and
 * cacheable. Nothing here calls out: every dictionary comes with the build.
 *
 * Not here, on purpose:
 * - `loadI18nCatalog` (`catalog.ts`) and `i18nRoutes` (`routes.ts`): the
 *   composition's (`composition/i18n.ts`, `composition/http/i18n.ts`).
 * - `createServerText` (`server-text.ts`): the composition builds the one
 *   `ServerTextShape` and hands it to the features that write to people.
 */
import { Context } from 'effect';

import type { PluralCategory } from '@socio/i18n/keys';
import type { I18nManifest } from '@socio/i18n/manifest';
import type { LocaleSources } from '@socio/i18n/negotiate';
import type { EnglishResources } from '@socio/i18n/resources.gen';
import type { PageI18n } from '@socio/shared/web/web';

/** One built namespace file, and its precompressed copies. */
export interface I18nFile {
    readonly body: Uint8Array;
    readonly gzip?: Uint8Array;
    readonly brotli?: Uint8Array;
}

export interface I18nCatalogShape {
    /** The whole manifest. */
    manifest(): I18nManifest;
    /** The manifest's body and strong ETag, narrowed to `locales` (and their fallbacks) when given. */
    manifestBody(locales?: readonly string[]): { readonly body: string; readonly etag: string };
    /** `/i18n/<locale>/<ns>.<hash>.json`'s file; undefined for a hash this build doesn't have. */
    file(locale: string, ns: string, hash: string): I18nFile | undefined;
    /**
     * A page's locale and dictionaries: the locale the request resolves to,
     * the namespaces' files for it and the locales it falls back to, the
     * manifest of those locales, and the locales Settings › Language offers:
     * the same eligible set the request was negotiated over.
     */
    page(sources: LocaleSources, namespaces: readonly string[]): PageI18n;
}

export class I18nCatalog extends Context.Service<I18nCatalog, I18nCatalogShape>()('socio/i18n/I18nCatalog') {}

// ── Text the server writes to people ─────────────────────────────────────

/**
 * The namespaces the server writes text from (`ServerTextShape`): its own,
 * and `approvals.requests` and `schedules.cadence`, a request's words and
 * its cadence, which the web's approval cards say too.
 */
export type ServerNamespace = 'notifications' | 'telegram.bot' | 'emails' | 'approvals.requests' | 'schedules.cadence';

/** A dictionary's dotted keys (`room.mention.title`). */
type Leaves<T, Prefix extends string = ''> = {
    [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** A plural form's base key: `files_one` is `files`, called with `{ count }`. */
type PluralBase<K extends string> = K extends `${infer Base}_${PluralCategory}` ? Base : K;

/**
 * A key the server may write, with its namespace (`notifications:test.title`),
 * checked against the en-US source (`resources.gen.ts`).
 */
export type ServerKey = {
    [N in ServerNamespace]: `${N}:${PluralBase<Leaves<EnglishResources[N]>>}`;
}[ServerNamespace];

/**
 * A string's variables, and i18next's `count` (plurals) and `context`
 * (`title`, `title_failed`).
 */
export type TextValues = { readonly count?: number; readonly context?: string } & Readonly<Record<string, unknown>>;

/**
 * How the text is used, which decides how variables are escaped:
 * `plain` for text no one parses as markup (push, Telegram without a parse
 * mode, the in-app notices React shows), `html` for HTML (email). Escaping
 * text that isn't HTML would show a name like `A<b` as `A&lt;b`.
 */
export type TextFormat = 'plain' | 'html';

/** `t` for one person or locale (`ServerTextShape.tFor`). */
export type ServerT = (key: ServerKey, values?: TextValues) => string;

/**
 * Text the server writes to a person (notifications and account email today;
 * Telegram and schedules' words next), in that person's language, never the
 * sender's or the server's.
 *
 * - **Whose language:** `localeFor(userId)` is the person's saved
 *   preference (`user_preferences.locale`), then the workspace's default
 *   when there is one, then en-US, among the locales Settings › Language
 *   offers (and the pseudo-locale en-XA when named).
 * - **Missing words:** a key the locale lacks is its fallback chain's,
 *   ending in en-US, silently; a raw key is never returned.
 * - **Escaping:** on (`html`) unless the call says `plain`.
 * - Dictionaries come from the server's own build (dist/i18n), read once
 *   per locale and cached.
 */
export interface ServerTextShape {
    /** The locale to write to this person in. */
    localeFor(userId: string): string;
    /**
     * The locale for someone who is no Socio person (an unlinked Telegram
     * account): the best offered locale for these IETF tags, most wanted
     * first (Telegram's `language_code`), else en-US. Never en-XA.
     */
    negotiate(tags: readonly (string | null | undefined)[]): string;
    /**
     * The locale for a reply to a request, as the web picks a page's: the
     * person's saved preference when `userId` names one, then the request's
     * `socio_locale` cookie, then its Accept-Language negotiated over the
     * offered locales, then en-US. For email sent before there is an account
     * (or a preference) to go by.
     */
    localeForRequest(sources: Omit<LocaleSources, 'preference'>, userId?: string | null): string;
    /** `key` in `locale`, with `values`; escaped for `format` (default `html`). */
    t(locale: string, key: ServerKey, values?: TextValues, format?: TextFormat): string;
    /** `t` in this person's locale (`localeFor`), for `format` (default `html`). */
    tFor(userId: string, format?: TextFormat): ServerT;
}
