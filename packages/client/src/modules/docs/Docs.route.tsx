import type { Root as PageTree } from 'fumadocs-core/page-tree';
import { useSearchContext } from 'fumadocs-ui/contexts/search';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { DocsPage, DocsTitle, DocsDescription, DocsBody } from 'fumadocs-ui/layouts/docs/page';
import { RootProvider } from 'fumadocs-ui/provider/react-router';
import { setNonce } from 'get-nonce';
import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { useEffect, useMemo, type ReactNode } from 'react';
import {
    isRouteErrorResponse,
    useLoaderData,
    useRouteError,
    type LoaderFunctionArgs,
    type MetaFunction,
} from 'react-router';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';

import { useTranslation } from '@socio/i18n/react';
import { DEFAULT_BRANDING } from '@socio/shared/branding';
import type { DocsScreen, DocsTree } from '@socio/shared/docs';
import type { PageI18n } from '@socio/shared/web/web';

import { routeI18n } from '../../i18n/page-i18n';
import { addPageResources } from '../../i18n/page-instance';
import { web } from '../../lib/web-context';
import { reloadNow } from '../../shell/chunk-reload';
import { AppError } from '../../views/RouteError';

import docsCss from './docs.css?url';

export const links = () => [{ rel: 'stylesheet', href: docsCss }];
// The page's title is a <title> its view renders, in its words (`docs`).
export const meta: MetaFunction = () => [
    // Docs is a pathless route outside the shell, so it doesn't inherit the
    // shell's brand icon; emit the built-in here as the SSR fallback (CB-300).
    { tagName: 'link', rel: 'icon', href: DEFAULT_BRANDING.logo },
];
/** What a 404 carries to the error boundary, its words (`docs`) among it. */
export interface DocsNotFoundData {
    tree: DocsTree;
    nonce: string;
    i18n?: PageI18n;
}
const EMPTY_TREE: DocsTree = { name: 'Socio help', children: [] };

export async function loader({ context, params }: LoaderFunctionArgs) {
    const { services } = web(context);
    await services.user();
    const slug = params['*'] ?? '';
    const [i18n, found] = await Promise.all([
        routeI18n(context, 'docs'),
        services.docsPage?.('/docs' + (slug ? '/' + slug : '')),
    ]);
    // Missing and hidden articles get the same 404, carrying only the
    // viewer's own navigation, so the page never says which one it was.
    if (!found) {
        throw Response.json(
            {
                tree: (await services.docsTree?.()) ?? EMPTY_TREE,
                nonce: web(context).nonce,
                i18n,
            } satisfies DocsNotFoundData,
            { status: 404 },
        );
    }
    return { ...found, nonce: web(context).nonce, i18n };
}
/** Always refetch on navigation: a previously privileged browser has no role cache. */
export const shouldRevalidate = () => true;
/**
 * Fumadocs' own words (the table of contents, search, sidebar and copy
 * buttons), keyed by its English with its context, in the page's words.
 */
function useFumadocsWords(): Partial<Record<string, string>> {
    const { t } = useTranslation(['docs']);
    // The same object until the words change: Fumadocs' providers take it as a context value.
    return useMemo(
        () => ({
            'Skip to Content(skip link)': t('docs:ui.skip'),
            'On this page(table of contents)': t('docs:ui.toc'),
            'Table of Contents(inline table of contents)': t('docs:ui.toc-inline'),
            'No Headings(table of contents)': t('docs:ui.no-headings'),
            'Previous Page(pagination)': t('docs:ui.previous-page'),
            'Next Page(pagination)': t('docs:ui.next-page'),
            'Last updated on(page footer)': t('docs:ui.last-updated'),
            'Search(search trigger)': t('docs:ui.search'),
            'Open Search(search trigger)(aria-label)': t('docs:ui.open-search'),
            'Search(search dialog)': t('docs:ui.search-placeholder'),
            'Close Search(search dialog)(aria-label)': t('docs:ui.close-search'),
            'No results found(search dialog)': t('docs:ui.no-results'),
            'Search failed(search dialog)': t('docs:ui.search-failed'),
            'Search failed, showing results for {query}(search dialog)': t('docs:ui.search-corrected'),
            'Open Sidebar(sidebar)(aria-label)': t('docs:ui.open-sidebar'),
            'Close Sidebar(sidebar)(aria-label)': t('docs:ui.close-sidebar'),
            'Close Sidebar(aria-label)': t('docs:ui.close-sidebar-plain'),
            'Collapse Sidebar(sidebar)(aria-label)': t('docs:ui.collapse-sidebar'),
            'Show Sidebar(sidebar)': t('docs:ui.show-sidebar'),
            'Hide Sidebar(sidebar)': t('docs:ui.hide-sidebar'),
            'Toggle Menu(home layout header)(aria-label)': t('docs:ui.toggle-menu'),
            'Copy Anchor Link(heading anchor)(aria-label)': t('docs:ui.copy-anchor'),
            'Copied Anchor Link(heading anchor)(aria-label)': t('docs:ui.copied-anchor'),
            'Copy Text(code block)(aria-label)': t('docs:ui.copy-text'),
            'Copied Text(code block)(aria-label)': t('docs:ui.copied-text'),
            'Copy Link(accordion)(aria-label)': t('docs:ui.copy-link'),
            'Copied Link(accordion)(aria-label)': t('docs:ui.copied-link'),
            'Image Viewer(image zoom)(aria-label)': t('docs:ui.image-viewer'),
            'Close(image zoom)(aria-label)': t('docs:ui.close-image'),
            'Previous Image(image zoom)(aria-label)': t('docs:ui.previous-image'),
            'Next Image(image zoom)(aria-label)': t('docs:ui.next-image'),
        }),
        [t],
    );
}

/**
 * The help center's frame: Fumadocs with the viewer's navigation and
 * search, around an article or the not-found notice.
 */
function DocsChrome({ tree, nonce, children }: { tree: DocsTree; nonce: string; children: ReactNode }) {
    const { t } = useTranslation(['docs']);
    const translations = useFumadocsWords();
    const navigation = useMemo(() => structuredClone(tree) as PageTree, [tree]);
    // A BFCache restore or returning to a background tab must check revoked roles again.
    useEffect(() => {
        setNonce(nonce);
        const restore = (event: PageTransitionEvent) => {
            if (event.persisted) {
                reloadNow();
            }
        };
        window.addEventListener('pageshow', restore);
        const refresh = () => {
            if (document.visibilityState === 'visible') {
                reloadNow();
            }
        };
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.removeEventListener('pageshow', restore);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [nonce]);
    return (
        <div className="socio-docs">
            <RootProvider
                theme={{ enabled: false }}
                search={{ options: { api: '/docs/search' } }}
                i18n={{ translations }}
            >
                <DocsLayout
                    tree={navigation}
                    nav={{ title: t('docs:title'), url: '/docs' }}
                    links={[{ text: t('docs:workspace'), url: '/', external: true }]}
                    themeSwitch={{ enabled: false }}
                >
                    {children}
                </DocsLayout>
            </RootProvider>
        </div>
    );
}

export function DocsView({ page, tree, nonce }: DocsScreen & { nonce: string }) {
    const { t } = useTranslation(['docs']);
    return (
        <DocsChrome tree={tree} nonce={nonce}>
            <title>{t('docs:page-title', { title: page.title })}</title>
            <DocsPage toc={page.toc}>
                <DocsTitle>{page.title}</DocsTitle>
                <DocsDescription>{page.description}</DocsDescription>
                <nav aria-label={t('docs:formats.label')} className="docs-formats">
                    <a href={page.url + '.md'}>{t('docs:formats.markdown')}</a>
                    <a href="/llms.txt">{t('docs:formats.agents')}</a>
                </nav>
                <DocsBody>{toJsxRuntime(page.body, { Fragment, jsx, jsxs })}</DocsBody>
            </DocsPage>
        </DocsChrome>
    );
}

/** Opens the help center's search, as the sidebar's search box does. */
function SearchButton() {
    const { t } = useTranslation(['docs']);
    const { enabled, setOpenSearch } = useSearchContext();
    if (!enabled) {
        return null;
    }
    return (
        <button type="button" onClick={() => setOpenSearch(true)}>
            {t('docs:not-found.search')}
        </button>
    );
}

/**
 * No article at this address for this viewer (CB-264). The same page for
 * one that doesn't exist and one the viewer's role can't open: nothing in
 * it depends on the address.
 */
export function DocsNotFound({ tree, nonce }: DocsNotFoundData) {
    const { t } = useTranslation(['docs']);
    return (
        <DocsChrome tree={tree} nonce={nonce}>
            <title>{t('docs:not-found.page-title')}</title>
            <DocsPage toc={[]} breadcrumb={{ enabled: false }} footer={{ enabled: false }}>
                <DocsTitle>{t('docs:not-found.title')}</DocsTitle>
                <DocsDescription>{t('docs:not-found.description')}</DocsDescription>
                <nav aria-label={t('docs:not-found.label')} className="docs-formats docs-not-found">
                    <a href="/docs">{t('docs:not-found.back')}</a>
                    <SearchButton />
                </nav>
            </DocsPage>
        </DocsChrome>
    );
}

/** A 404 is the not-found page; anything else is the app's error page. */
export function ErrorBoundary() {
    const error = useRouteError();
    const { i18n } = useTranslation();
    if (isRouteErrorResponse(error) && error.status === 404) {
        const found = error.data as Partial<DocsNotFoundData> | null;
        // A thrown 404 has no loader data: its words come with it.
        addPageResources(i18n, found?.i18n);
        return <DocsNotFound tree={found?.tree ?? EMPTY_TREE} nonce={found?.nonce ?? ''} />;
    }
    return <AppError />;
}

export default function DocsRoute() {
    return <DocsView {...useLoaderData<typeof loader>()} />;
}
