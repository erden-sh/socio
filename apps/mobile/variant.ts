// The app's four builds, chosen by
// APP_VARIANT when app.config.ts is read. Each has its own name, bundle id and
// URL scheme, so all four install side by side. Unset means development; any
// other value throws, so a typo fails the build instead of shipping another
// variant's id.
export const VARIANTS = {
    development: { name: 'Socio Dev', id: 'com.ingenioventures.socio.dev', scheme: 'socio-dev' },
    preview: { name: 'Socio Preview', id: 'com.ingenioventures.socio.preview', scheme: 'socio-preview' },
    production: { name: 'Socio', id: 'com.ingenioventures.socio', scheme: 'socio' },
    // The Factory app (memos/FACTORY-MOBILE-APP.md): a Socio-family app for agent sessions, separate from
    // the company-brain app, on the same Socio server and accounts. Its screens are compiled into this
    // variant alone. Until it has its own link path and sign-in (it signs in with Socio accounts, as the
    // Socio app does), app.config.ts gives it none of Socio's links, sign-in sheet or social sign-in; it
    // does take the push relay (socio-78).
    factory: { name: 'Factory', id: 'com.ingenioventures.socio.factory', scheme: 'factory' },
} as const;

export type VariantName = keyof typeof VARIANTS;

/** The variants of the Socio app itself: the ones with Socio links, sign-in, push and a relay. */
export type SocioVariantName = Exclude<VariantName, 'factory'>;

/**
 * The Socio variant whose rules Socio's own code (sign-in, links, address checks) follows in `variant`'s
 * build. The factory build never reaches that code, and if it did, production's strictest rules apply.
 */
export const socioVariant = (variant: VariantName): SocioVariantName =>
    variant === 'factory' ? 'production' : variant;

export interface Variant {
    variant: VariantName;
    /** What the home screen shows under the icon. */
    name: string;
    /** The iOS bundle identifier and the Android application id. */
    id: string;
    scheme: string;
}

export const isVariantName = (value: string): value is VariantName => Object.hasOwn(VARIANTS, value);

/** The variant APP_VARIANT names. An empty value counts as unset, as a shell's `APP_VARIANT=` does. */
export function appVariant(value: string | undefined): Variant {
    const name = value || 'development';
    if (!isVariantName(name)) {
        throw new Error(`Unknown APP_VARIANT "${value}": use ${Object.keys(VARIANTS).join(', ')}, or leave it unset.`);
    }
    return { variant: name, ...VARIANTS[name] };
}
