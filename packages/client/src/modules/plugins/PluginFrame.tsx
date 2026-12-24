import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Navigate, useLocation, useNavigate, useNavigationType, useParams } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { readApiErrorBody } from '@socio/shared/api-error';
import { pluginPageAt } from '@socio/shared/plugins/plugin-pages';
import { PLUGIN_QUERY_CODES, pluginQueryPath } from '@socio/shared/plugins/plugin-query';
import {
    PLUGIN_DATASET_BRIDGE_CODES,
    PLUGIN_DATASET_COOLDOWN_MS,
    PLUGIN_QUERY_BRIDGE_CODES,
    PLUGIN_QUERY_MAX_IN_FLIGHT,
    PLUGIN_SANDBOX,
    bridgeOpenMode,
    bridgeOrigin,
    parsePluginToHost,
    pluginAddressFor,
    pluginFramePath,
    pluginRouteFromAddress,
    pluginRouteFromString,
    pluginRouteString,
    samePluginRoute,
    type HostToPluginMessage,
    type PluginLauncherEntry,
    type PluginRoute,
} from '@socio/shared/plugins/plugins';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { bundledPluginPages } from '../../plugins/bundled';
import { useFlag } from '../../shell/flags';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { DatasetPickerDialog } from './DatasetPickerDialog';
import { beginMirror } from './mirror-discovery';
import { OpenLinkDialog } from './OpenLinkDialog';
import { managePath, pluginPath } from './plugin-rows';
import { usePluginFrameAction } from './plugin-title-crumb';
import { PluginOpen } from './PluginOpen';
import { PluginViewPage } from './PluginViewPage';

import { Button } from '@/components/ui/button';
import { useThemeChoice } from '@/shell/theme';

const READY_MS = 8000;

/** A plugin page's query's answer, or its refusal as the bridge carries it. */
type QueryAnswer =
    | { ok: true; result: unknown }
    | { ok: false; status: number; code: string; error: string; params?: Record<string, string | number> };

/**
 * `POST /api/dashboards/plugins/:id/query` on the person's session (CB-452,
 * step 15c): a read, so unlike `api` it tells no other tab anything changed.
 */
async function runPluginQuery(pluginId: string, body: unknown, signal: AbortSignal): Promise<QueryAnswer> {
    try {
        const response = await fetch(`/api${pluginQueryPath(pluginId)}`, {
            method: 'POST',
            signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data: unknown = await response.json();
        if (response.ok) {
            return { ok: true, result: data };
        }
        const refusal = readApiErrorBody(data);
        return {
            ok: false,
            status: response.status,
            code: refusal?.code ?? PLUGIN_QUERY_BRIDGE_CODES.failed,
            error: refusal?.error ?? `Request failed (${response.status}).`,
            ...(refusal?.params ? { params: refusal.params as Record<string, string | number> } : {}),
        };
    } catch {
        return {
            ok: false,
            status: 0,
            code: PLUGIN_QUERY_BRIDGE_CODES.failed,
            error: 'The query didn’t reach the workspace.',
        };
    }
}

/**
 * `/plugins/:id` and everything under it: the plugin's address, all of it
 * the plugin's (CB-446). A bundled plugin is a page of this client. A tab
 * plugin's page opens it in a new tab. A service embed's frame is the apps
 * host, never an arbitrary URL; a launch code is redeemed there, and the
 * plugin's replicas hold no session. Below `/plugins/:id` is the embed's
 * own route when its manifest has `bridge.routes`; for any other plugin
 * the address is `/plugins/:id` alone, and the old `/plugins/:id/open` and
 * `/plugins/:id/manage` move to their new places.
 */
export function PluginFrame() {
    const { pluginId = '', '*': rest = '' } = useParams();
    const { workspace } = useShell();
    const plugin = workspace.plugins?.find((item) => item.id === pluginId);
    const viewsOn = useFlag('dataset-views');
    if (rest && !plugin?.routes) {
        // `manage` before the lookup: a disabled plugin's settings are still an admin's.
        const to = /^manage\/?$/i.test(rest) ? managePath(pluginId) : pluginPath(pluginId);
        return <Navigate to={to} replace />;
    }
    if (!plugin) {
        return <PluginMissing />;
    }
    if (plugin.mode === 'bundled') {
        return <BundledPlugin id={plugin.id} />;
    }
    if (plugin.display !== 'embed') {
        return <PluginOpen key={plugin.id} plugin={plugin} />;
    }
    // A page that shows one of the plugin's dataset views (factory-292): the
    // workspace's own view in place of the frame, with dataset views on.
    const page = viewsOn ? pluginPageAt(plugin.pages, `/${rest}`) : undefined;
    if (page) {
        return (
            <PluginViewPage key={`${plugin.id}${page.path}`} plugin={plugin} page={page} missing={<PluginMissing />} />
        );
    }
    // Keyed on the plugin only: its route moving never remounts the frame.
    return <ServicePlugin key={plugin.id} plugin={plugin} viewsOn={viewsOn} />;
}

/** Not installed, disabled, or not for this person. */
export function PluginMissing() {
    const { t } = useTranslation(['plugins.frame']);
    return (
        <WorkspacePage
            slot="plugin-missing"
            title={t('plugins.frame:missing.title')}
            description={t('plugins.frame:missing.description')}
        />
    );
}

/** A plugin that runs inside Socio: its page from this build. */
function BundledPlugin({ id }: { id: string }) {
    const { t } = useTranslation(['plugins.frame']);
    const Page = bundledPluginPages[id];
    if (!Page) {
        return (
            <WorkspacePage
                slot="plugin-no-page"
                title={t('plugins.frame:no-page.title')}
                description={t('plugins.frame:no-page.description')}
            />
        );
    }
    return (
        <Suspense
            fallback={
                <div className="m-4 min-h-80 flex-1" aria-busy="true" aria-label={t('plugins.frame:opening')}>
                    <div className="h-full animate-pulse rounded-xl bg-muted" />
                </div>
            }
        >
            <Page />
        </Suspense>
    );
}

/** Whether a route is the app's `/` with nothing after it (the frame then opens at `entry.path`). */
const isBareRoot = (route: PluginRoute) => route.path === '/' && !route.query && !route.hash;

/** What a mirror navigation carries, so the location effect knows the app is already there. */
const MIRROR_STATE = { pluginMirror: true } as const;
const isMirror = (state: unknown) =>
    !!state && typeof state === 'object' && (state as { pluginMirror?: unknown }).pluginMirror === true;

function ServicePlugin({ plugin, viewsOn }: { plugin: PluginLauncherEntry; viewsOn: boolean }) {
    const { t } = useTranslation(['plugins.frame']);
    // The latest t, for the launch, which shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const errorText = useErrorText(['plugins']);
    const { resolved, themeId } = useThemeChoice();
    // The appearance to send, read when it is sent: a `ready` always gets the current one.
    const appearance = useRef({ resolved, themeId });
    appearance.current = { resolved, themeId };
    const pluginIdStable = plugin.id;
    const origin = plugin.origin;
    const routes = plugin.routes;
    const query = plugin.query === true;
    // The only paths the workspace frames (`bridge.frame`, CB-543), one per
    // line; empty for a plugin without the list (every path). The proxy
    // refuses the rest; the host never starts the frame on one nor puts
    // one in the address.
    const frameList = plugin.frame?.join('\n') ?? '';
    const frameable = useCallback(
        (route: PluginRoute | undefined) =>
            !!route && pluginFramePath(route.path, frameList ? frameList.split('\n') : undefined),
        [frameList],
    );
    // The app may lead to one of its view pages (factory-292), which the
    // workspace draws itself: the address may name it, though it is never framed.
    const pagePaths = viewsOn ? (plugin.pages?.map((page) => page.path).join('\n') ?? '') : '';
    const mirrorable = useCallback(
        (route: PluginRoute) => frameable(route) || (!!pagePaths && pagePaths.split('\n').includes(route.path)),
        [frameable, pagePaths],
    );
    // This frame's queries in flight, by the plugin's id for each (step 15c):
    // never another frame's, and ended with the frame.
    const queries = useRef(new Map<string, AbortController>());
    const endQueries = useCallback(() => {
        for (const controller of queries.current.values()) {
            controller.abort();
        }
        queries.current.clear();
    }, []);
    useEffect(() => endQueries, [endQueries]);
    const openAllow = plugin.openAllow.join('\n');
    const openAnyHttps = plugin.openAnyHttps === true;
    const frame = useRef<HTMLIFrameElement>(null);
    const location = useLocation();
    const navigationType = useNavigationType();
    const navigate = useNavigate();
    // The app route this page's address names (CB-446), for a plugin with
    // deep links; undefined for one without, or when the bridge would
    // refuse it (`/__cb/…`, `//`, a `..` segment): the frame then opens at
    // `entry.path`.
    const named = routes ? pluginRouteFromAddress(location) : undefined;
    const address = frameable(named) ? named : undefined;
    const addressKey = address ? pluginRouteString(address) : '';
    const addressNow = useRef(address);
    addressNow.current = address;
    // Where the app is as far as the host knows: where the frame was sent,
    // then what it reports. Undefined until known.
    const appRoute = useRef<PluginRoute | undefined>(undefined);
    // The mirror navigation in flight, if any (its address isn't committed yet).
    const pendingMirror = useRef<PluginRoute | undefined>(undefined);
    // Read once, on mount: the frame's src is never bound to anything later.
    const launchNext = useRef(plugin.entryPath || '/');
    const [src, setSrc] = useState<string>();
    const [error, setError] = useState<string>();
    const [ready, setReady] = useState(false);
    const [waiting, setWaiting] = useState(true);
    const [refused, setRefused] = useState(false);
    // A link outside `bridge.open` waiting for the person's yes
    // (`bridge.openAnyHttps`). One at a time: every other `open` meanwhile,
    // a `bridge.open` one included, is dropped.
    const [confirming, setConfirming] = useState<string>();
    const confirmingNow = useRef<string | undefined>(undefined);
    // Leaving for a workspace settings page (`open-settings`): the frame is
    // gone and its messages unheard from that moment, before the navigation
    // starts, so how long the destination takes (its loaders for someone
    // allowed, a redirect for anyone else) can't show through to the plugin.
    const [leaving, setLeaving] = useState(false);
    const leavingNow = useRef(false);
    confirmingNow.current = confirming;
    // A page's `request-dataset` waiting on the person (step 15f): one
    // picker at a time, never with the link confirmation, and none for
    // PLUGIN_DATASET_COOLDOWN_MS after they cancel one. `asker` is the
    // window that asked: the answer goes to it alone, while it is still
    // this frame's.
    const [picking, setPicking] = useState<{ id: string; need?: string; asker: Window }>();
    const pickingNow = useRef<typeof picking>(undefined);
    pickingNow.current = picking;
    const pickCooldownUntil = useRef(0);
    useEffect(() => {
        if (!pluginIdStable) {
            return;
        }
        let cancelled = false;
        setSrc(undefined);
        setReady(false);
        setWaiting(true);
        setRefused(false);
        setError(undefined);
        // The frame opens where the address says, once; later moves of
        // either side never reload it.
        const start = addressNow.current;
        appRoute.current = start && !isBareRoot(start) ? start : undefined;
        api<{ url: string }>(`/plugins/${pluginIdStable}/launch`, 'POST', {
            next: appRoute.current ? pluginRouteString(appRoute.current) : launchNext.current,
        })
            .then((body) => {
                if (!cancelled) {
                    setSrc(body.url);
                }
            })
            .catch((reason) => {
                if (!cancelled) {
                    setError(errorText(reason, latestT.current('plugins.frame:open.failed')));
                }
            });
        return () => {
            cancelled = true;
        };
    }, [pluginIdStable, errorText]);

    useEffect(() => {
        if (!src) {
            return;
        }
        const timer = window.setTimeout(() => setWaiting(false), READY_MS);
        return () => window.clearTimeout(timer);
    }, [src]);

    // The scheme, then the palette, as two messages: `theme` keeps exactly
    // the keys every plugin's parser takes, and a plugin built before
    // `palette` ignores that one. Sent on every `ready` (a reloaded frame
    // starts over, CB-419) and whenever either changes.
    const postAppearance = useCallback(() => {
        const win = frame.current?.contentWindow;
        const target = bridgeOrigin(origin);
        if (!win || !target || !pluginIdStable) {
            return;
        }
        const now = appearance.current;
        const theme: HostToPluginMessage = {
            v: 1,
            source: 'socio-host',
            type: 'theme',
            theme: now.resolved,
            pluginId: pluginIdStable,
        };
        const palette: HostToPluginMessage = {
            v: 1,
            source: 'socio-host',
            type: 'palette',
            themeId: now.themeId,
            pluginId: pluginIdStable,
        };
        win.postMessage(theme, target);
        win.postMessage(palette, target);
    }, [origin, pluginIdStable]);

    useEffect(() => {
        if (!origin) {
            return;
        }
        // The address follows the app: through the router, replacing the
        // entry, with no revalidation, so neither the frame nor any route
        // loads again. A mirror can wait on route discovery (`/__manifest`
        // for a new path); the newest report always wins, so it is compared
        // with the mirror still in flight, not only with the committed
        // address, and a newer navigation supersedes (aborts) that one.
        const mirror = (route: PluginRoute, replace: boolean) => {
            appRoute.current = route;
            const latest = pendingMirror.current ?? addressNow.current;
            if (latest && samePluginRoute(latest, route)) {
                return;
            }
            const to = pluginAddressFor(pluginIdStable, route);
            pendingMirror.current = route;
            // A failed discovery skips this mirror (the address stays, the
            // frame stays mounted); the next report tries again.
            const end = beginMirror(to.split(/[?#]/, 1)[0]!, () => {
                if (pendingMirror.current === route) {
                    pendingMirror.current = undefined;
                }
            });
            void Promise.resolve(
                navigate(to, {
                    replace,
                    state: MIRROR_STATE,
                    preventScrollReset: true,
                    defaultShouldRevalidate: false,
                }),
            ).finally(() => {
                end();
                if (pendingMirror.current === route) {
                    pendingMirror.current = undefined;
                }
            });
        };
        const onMessage = (event: MessageEvent) => {
            if (leavingNow.current) {
                return;
            }
            if (event.origin !== origin) {
                return;
            }
            if (event.source !== frame.current?.contentWindow) {
                return;
            }
            const allow = openAllow ? openAllow.split('\n') : [];
            const data = parsePluginToHost(event.data, allow, openAnyHttps);
            if (!data) {
                return;
            }
            if (data.type === 'ready') {
                postAppearance();
                setReady(true);
                setWaiting(false);
            }
            // While the person is deciding on a link or a dataset, every other `open` is dropped, listed ones too.
            if (data.type === 'open' && !confirmingNow.current && !pickingNow.current) {
                const mode = bridgeOpenMode(new URL(data.url), allow, openAnyHttps);
                if (mode === 'direct') {
                    window.open(data.url, '_blank', 'noopener,noreferrer');
                } else if (mode === 'confirm') {
                    confirmingNow.current = data.url;
                    setConfirming(data.url);
                }
            }
            // Workspace data for the person (`bridge.query`, CB-452): answered
            // only to the window that asked, at the frame's own origin, while
            // it is still this frame's.
            if (data.type === 'query') {
                const asker = event.source as Window;
                const answer = (message: HostToPluginMessage) => {
                    const target = bridgeOrigin(origin);
                    if (target && asker === frame.current?.contentWindow) {
                        asker.postMessage(message, target);
                    }
                };
                const refuse = (
                    status: number,
                    code: string,
                    error: string,
                    params?: Record<string, string | number>,
                ) =>
                    answer({
                        v: 1,
                        source: 'socio-host',
                        type: 'error',
                        id: data.id,
                        status,
                        code,
                        error,
                        ...(params ? { params } : {}),
                    });
                const running = queries.current;
                if (!query) {
                    refuse(403, PLUGIN_QUERY_CODES.notDeclared, 'This plugin doesn’t ask to read workspace data.');
                } else if (running.has(data.id)) {
                    refuse(409, PLUGIN_QUERY_BRIDGE_CODES.duplicateId, 'A query with this id is already running.');
                } else if (running.size >= PLUGIN_QUERY_MAX_IN_FLIGHT) {
                    refuse(429, PLUGIN_QUERY_BRIDGE_CODES.busy, 'Too many queries at once: wait for one to finish.');
                } else {
                    const controller = new AbortController();
                    running.set(data.id, controller);
                    void runPluginQuery(pluginIdStable, data.body, controller.signal).then((outcome) => {
                        if (running.get(data.id) === controller) {
                            running.delete(data.id);
                        }
                        if (controller.signal.aborted) {
                            return;
                        }
                        if (outcome.ok) {
                            answer({ v: 1, source: 'socio-host', type: 'result', id: data.id, result: outcome.result });
                        } else {
                            refuse(outcome.status, outcome.code, outcome.error, outcome.params);
                        }
                    });
                }
            }
            // A dataset for the plugin, picked by the person in the workspace's own picker (step 15f).
            if (data.type === 'request-dataset') {
                const asker = event.source as Window;
                const refuse = (code: string, error: string) => {
                    const target = bridgeOrigin(origin);
                    if (target && asker === frame.current?.contentWindow) {
                        const message: HostToPluginMessage = {
                            v: 1,
                            source: 'socio-host',
                            type: 'dataset-refused',
                            id: data.id,
                            code,
                            error,
                        };
                        asker.postMessage(message, target);
                    }
                };
                if (!query) {
                    refuse(PLUGIN_QUERY_CODES.notDeclared, 'This plugin doesn’t ask to read workspace data.');
                } else if (pickingNow.current || confirmingNow.current) {
                    refuse(PLUGIN_DATASET_BRIDGE_CODES.busy, 'The workspace is already asking the person something.');
                } else if (Date.now() < pickCooldownUntil.current) {
                    refuse(PLUGIN_DATASET_BRIDGE_CODES.cooldown, 'The person just declined: ask again later.');
                } else {
                    const request = { id: data.id, ...(data.need ? { need: data.need } : {}), asker };
                    pickingNow.current = request;
                    setPicking(request);
                }
            }
            if (data.type === 'embed-refused') {
                // The iframe goes; its queries and its picker go with it.
                endQueries();
                pickingNow.current = undefined;
                setPicking(undefined);
                setRefused(true);
                setWaiting(false);
            }
            // One of the workspace's own settings pages, in this tab: only
            // the fixed list (the parser's). Always the same navigation,
            // whoever is looking, so the frame goes away alike and the plugin
            // learns nothing of their access; the settings route itself
            // decides (its page, or its usual redirect for someone who may
            // not open it).
            if (data.type === 'open-settings') {
                leavingNow.current = true;
                endQueries();
                confirmingNow.current = undefined;
                // The iframe leaves the page now, not when the navigation
                // commits: the same for everyone, whatever the destination does.
                flushSync(() => {
                    setConfirming(undefined);
                    setLeaving(true);
                });
                navigate(data.path);
                return;
            }
            // Deep links only for a plugin whose manifest asks (`bridge.routes`).
            // Never a path outside `bridge.frame`: the address only names pages the workspace frames.
            if (routes && data.type === 'route') {
                const route = { path: data.path, query: data.query, hash: data.hash };
                if (mirrorable(route)) {
                    mirror(route, true);
                }
            }
            if (routes && data.type === 'navigate') {
                const route = pluginRouteFromString(data.path);
                if (route && mirrorable(route)) {
                    mirror(route, data.replace);
                }
            }
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [
        origin,
        openAllow,
        openAnyHttps,
        navigate,
        pluginIdStable,
        routes,
        query,
        postAppearance,
        endQueries,
        mirrorable,
    ]);

    // The picker's answer, to the window that asked, at the frame's own origin, while it is still this frame's.
    const answerPick = useCallback(
        (message: HostToPluginMessage) => {
            const asker = pickingNow.current?.asker;
            const target = bridgeOrigin(origin);
            pickingNow.current = undefined;
            setPicking(undefined);
            if (asker && target && asker === frame.current?.contentWindow) {
                asker.postMessage(message, target);
            }
        },
        [origin],
    );

    // The address moved and the app didn't (a workspace link into the open
    // plugin, Back or Forward): tell it where to go. Not for our own mirror,
    // unless Back or Forward returned to it.
    useEffect(() => {
        const win = frame.current?.contentWindow;
        const target = bridgeOrigin(origin);
        const route = addressNow.current;
        const known = appRoute.current;
        if (!win || !target || !ready || !route || !known || samePluginRoute(route, known)) {
            return;
        }
        if (isMirror(location.state) && navigationType !== 'POP') {
            return;
        }
        appRoute.current = route;
        const message: HostToPluginMessage = { v: 1, source: 'socio-host', type: 'go-to', ...route };
        win.postMessage(message, target);
        // `addressKey` is `addressNow`'s value; `location.key` names each history entry.
    }, [origin, addressKey, ready, location.key, location.state, navigationType]);

    // A live change (the person's palette or scheme, the workspace's palette) reaches the open frame.
    useEffect(() => {
        if (src) {
            postAppearance();
        }
    }, [postAppearance, src, resolved, themeId]);

    const openTab = useCallback(() => {
        const at = appRoute.current;
        api<{ url: string }>(`/plugins/${pluginIdStable}/launch`, 'POST', {
            next: at ? pluginRouteString(at) : launchNext.current,
        })
            .then((body) => window.open(body.url, '_blank', 'noopener,noreferrer'))
            .catch((reason) => setError(errorText(reason, latestT.current('plugins.frame:open.failed'))));
    }, [pluginIdStable, errorText]);
    // The header carries the name and Open in a new tab (PluginTitleCrumb),
    // so the frame takes the whole page below it.
    usePluginFrameAction(pluginIdStable, openTab);

    if (leaving) {
        return (
            <main className="flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-slot="plugin-frame">
                <p className="px-4 py-2 text-sm text-muted-foreground" role="status" data-slot="plugin-leaving">
                    {t('plugins.frame:opening-settings')}
                </p>
            </main>
        );
    }
    const fallback = refused || (!ready && !waiting && !error);
    return (
        <main className="flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-slot="plugin-frame">
            {error && (
                <p className="px-4 py-2 text-sm text-destructive" role="alert">
                    {error}
                </p>
            )}
            {fallback && (
                <p className="px-4 py-2 text-sm" data-slot="plugin-fallback">
                    {t('plugins.frame:fallback')}{' '}
                    <Button type="button" variant="outline" size="sm" onClick={openTab}>
                        {t('plugins.frame:open-tab')}
                    </Button>
                </p>
            )}
            {!src && !error && (
                <div className="m-4 min-h-80 flex-1" aria-busy="true" aria-label={t('plugins.frame:opening')}>
                    <div className="h-full animate-pulse rounded-xl bg-muted" />
                </div>
            )}
            {src && !refused && (
                <iframe
                    ref={frame}
                    title={plugin.name}
                    src={src}
                    sandbox={PLUGIN_SANDBOX}
                    className="min-h-0 w-full flex-1 border-0 bg-background"
                    data-slot="plugin-iframe"
                />
            )}
            {confirming && (
                <OpenLinkDialog
                    url={confirming}
                    pluginName={plugin.name}
                    onOpen={() => {
                        window.open(confirming, '_blank', 'noopener,noreferrer');
                        setConfirming(undefined);
                    }}
                    onCancel={() => setConfirming(undefined)}
                />
            )}
            {picking && src && !refused && (
                <DatasetPickerDialog
                    key={picking.id}
                    pluginId={pluginIdStable}
                    pluginName={plugin.name}
                    need={picking.need}
                    onPicked={(dataset) =>
                        answerPick({ v: 1, source: 'socio-host', type: 'dataset', id: picking.id, dataset })
                    }
                    onCancel={() => {
                        pickCooldownUntil.current = Date.now() + PLUGIN_DATASET_COOLDOWN_MS;
                        answerPick({
                            v: 1,
                            source: 'socio-host',
                            type: 'dataset-refused',
                            id: picking.id,
                            code: PLUGIN_DATASET_BRIDGE_CODES.canceled,
                            error: 'The person didn’t share a dataset.',
                        });
                    }}
                />
            )}
        </main>
    );
}
