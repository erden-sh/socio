import type { ReactNode } from 'react';
import {
    Links,
    Meta,
    Outlet,
    Scripts,
    useRouteLoaderData,
    type LoaderFunctionArgs,
    type MetaFunction,
    type ShouldRevalidateFunction,
} from 'react-router';

import { DEFAULT_BRANDING } from '@socio/shared/branding';

import { polledLoadersSkipped } from './hooks/use-tab-refresh';
import { I18nRoot, usePageLocale } from './i18n/I18nRoot';
import { routeI18n } from './i18n/page-i18n';
import { web } from './lib/web-context';
import { StartCheck } from './shell/StartCheck';
import { DEFAULT_DOCUMENT_APPEARANCE, ThemeProvider } from './shell/theme';
import { AppError } from './views/RouteError';
import './globals.css';

/**
 * This page's CSP nonce, in the browser. The server renders it into the
 * links and scripts (React Router passes it there only); the browser hides
 * it from the markup but keeps it on each element, which is what hydration
 * compares. Undefined on the server, where React Router's own applies.
 */
const pageNonce =
    typeof document === 'undefined'
        ? undefined
        : document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce || undefined;

export async function loader({ context }: LoaderFunctionArgs) {
    const [i18n, appearance] = await Promise.all([routeI18n(context, 'root'), web(context).services.appearance()]);
    return { i18n, appearance };
}

/** Like the shell's: after signing in or out, not on every poll or search change. */
export const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
    defaultShouldRevalidate && !polledLoadersSkipped() && currentUrl.search === nextUrl.search;

export const meta: MetaFunction = () => [
    { title: 'Socio' },
    {
        name: 'description',
        content: "Socio: your team's workspace, with AI socios. Chat, pages, a board and approvals in one place.",
    },
    // The built-in favicon. A route that knows the workspace brand (the shell,
    // the docs frame) emits its own icon link and replaces this whole set, so
    // the brand icon ships in the initial HTML; this default is the fallback
    // for routes and error pages that don't. No `type`: see Shell.route.
    { tagName: 'link', rel: 'icon', href: DEFAULT_BRANDING.logo },
];

/**
 * The document around every page, error pages included. The theme script
 * is a file (the CSP allows no inline script without the nonce)
 * that sets the theme class on <html> before the first paint, which
 * `suppressHydrationWarning` lets differ from the server's markup.
 * `lang` and `dir` are the page's locale (the root loader's), and every
 * page renders inside its translations (`I18nRoot`).
 * `#root` stays because the legacy stylesheets are scoped to it.
 */
export function Layout({ children }: { children: ReactNode }) {
    const { lang, dir } = usePageLocale();
    const appearance = useRouteLoaderData<typeof loader>('root')?.appearance ?? DEFAULT_DOCUMENT_APPEARANCE;
    const scheme = appearance.colorMode === 'system' ? undefined : appearance.colorMode;
    const classic = appearance.themeId === 'socio';
    return (
        <html
            lang={lang}
            dir={dir}
            data-theme={appearance.themeId}
            data-color-mode={appearance.colorMode}
            data-scheme={scheme}
            data-appearance-scope={appearance.signedIn ? 'account' : 'browser'}
            className={scheme}
            suppressHydrationWarning
        >
            <I18nRoot>
                <head>
                    <StartCheck nonce={pageNonce} />
                    <script src="/theme-init.js" />
                    <meta charSet="UTF-8" />
                    {/* The favicon comes from <Meta /> (root or the active route), so a
            workspace brand can override the built-in in the initial HTML
            (CB-300). Installable as an app (CB-113); scripts/locals/app-icon.mjs
            renders the favicon and the icons from a Local (Sebas). The
            browser fetches the manifest without cookies unless told to, and
            an auth proxy in front of Socio (Cloudflare Access) then sends it
            to its sign-in page. */}
                    <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
                    <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
                    {/* resizes-content: Android's keyboard shrinks the page as an
            iPhone's does with useVisibleHeight (CB-102). */}
                    <meta
                        name="viewport"
                        content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content"
                    />
                    {/* The browser's bar: Socio's classic colors, or the canvas of another palette. */}
                    <meta
                        name="theme-color"
                        content={classic ? '#f8f7f4' : '#edf5f7'}
                        media={scheme ? (scheme === 'light' ? undefined : 'not all') : '(prefers-color-scheme: light)'}
                        suppressHydrationWarning
                    />
                    <meta
                        name="theme-color"
                        content={classic ? '#141415' : '#10191e'}
                        media={scheme ? (scheme === 'dark' ? undefined : 'not all') : '(prefers-color-scheme: dark)'}
                        suppressHydrationWarning
                    />
                    <Meta />
                    <Links nonce={pageNonce} />
                </head>
                <body>
                    <div id="root">
                        <ThemeProvider appearance={appearance}>{children}</ThemeProvider>
                    </div>
                    <Scripts nonce={pageNonce} />
                </body>
            </I18nRoot>
        </html>
    );
}

export default function Root() {
    return <Outlet />;
}

export { AppError as ErrorBoundary };
