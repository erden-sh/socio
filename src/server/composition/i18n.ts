/**
 * The dictionaries' construction: one catalog per process, over the
 * build's dist/i18n (`I18N_BUILD_DIR`), or, outside production, the source
 * in packages/i18n/locales built in memory, so development and tests need
 * no build. Read once; nothing is fetched from anywhere.
 */
import { loadI18nCatalog } from '../i18n/catalog.js';
import type { I18nCatalogShape, ServerTextShape } from '../i18n/contract.js';
import { createServerText } from '../i18n/server-text.js';

let catalog: I18nCatalogShape | undefined;

/** The process's catalog, loaded on first use. */
export function processI18nCatalog(env: NodeJS.ProcessEnv = process.env): I18nCatalogShape {
    catalog ??= loadI18nCatalog({
        buildDir: env.I18N_BUILD_DIR?.trim() || 'dist/i18n',
        sourceDir: 'packages/i18n/locales',
        preferSources: env.NODE_ENV !== 'production',
        release: env.npm_package_version ?? 'development',
    });
    return catalog;
}

/**
 * Text the server writes to people (notifications), in each person's
 * language: their saved preference, over the process's catalog. There is
 * no workspace default locale yet, so a person without a preference gets
 * en-US.
 */
export function serverText(
    preference: (userId: string) => string | null | undefined,
    catalog: Pick<I18nCatalogShape, 'manifest' | 'file'> = processI18nCatalog(),
): ServerTextShape {
    return createServerText({ catalog, preference, log: (line) => console.log(line) });
}
