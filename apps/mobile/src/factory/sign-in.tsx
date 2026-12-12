import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';

import { createBridge, LISTEN_SCRIPT, PAGE_SCRIPT } from '../net/factory/bridge';
import { guarded } from '../net/factory/guard';
import { CLIENT_NAME } from '../net/factory/waiting';
import type { FetchFunction } from '../net/fetch-function';
import { Banner, Text } from '../ui';

import { ConnectionProvider } from './connection';
import { FactoryButton, FactoryField } from './phone-ui';
import { BROKER_ORIGIN, onBrokerHost, pairingToken, type SessionState, stateAfterProbe } from './session-view';

// Signing in to the factory, in two steps (stopgap for the owner; the target is Socio accounts):
// 1. Cloudflare Access: an in-app web view shows Access's login until the person is through. No
//    service token and no password is kept by the app; the cookies stay in the web view.
// 2. The broker's pairing token (`factory broker pair`), pasted once; the broker answers a cookie
//    that stays in the same web view.
// Access's cookie is HttpOnly, so the app's requests run inside that web view (net/factory/bridge.ts):
// same-origin, with the right cookies and `Origin` added by the browser itself.
// The gate keeps the web view mounted (hidden once signed in) and gives the screens below a connection
// only when the broker has answered the probe.

/** The one web view the gate mounts, set by its ref callback; the bridge injects into it, and nothing reads it during render. */
const page: { view: { injectJavaScript: (script: string) => void; reload: () => void } | null } = { view: null };

const FILL = { flex: 1 } as const;
const HIDDEN = { position: 'absolute', width: 1, height: 1, opacity: 0 } as const;
const HEADERS = { 'x-factory-client': CLIENT_NAME };

export function FactoryGate({ children }: { readonly children: ReactNode }) {
    const insets = useSafeAreaInsets();
    const [state, setState] = useState<SessionState>({ kind: 'checking' });
    // A new key is a new web view: Android cannot reuse one whose renderer has exited, so recovery replaces it.
    const [generation, setGeneration] = useState(0);
    const [bridge] = useState(() =>
        createBridge((script) => {
            page.view?.injectJavaScript(script);
            return page.view !== null;
        }),
    );
    // Every request, the screens' and the pairing's alike, is judged by `guarded`: a signed-in session that
    // ended (the broker's 401, or Access's redirect) sends the person back to the step that fixes it,
    // instead of leaving failing screens or a pairing form that can never work.
    const [connection] = useState(() => ({
        origin: BROKER_ORIGIN,
        headers: () => ({}),
        changes: bridge.subscribe,
        fetch: guarded(bridge.fetch, {
            access: () => {
                setState({ kind: 'access' });
                page.view?.reload();
            },
            pair: () => setState({ kind: 'pair' }),
        }),
    }));
    // Once through, the page listens to the broker's event stream; its signals reach the screens.
    useEffect(() => {
        if (state.kind === 'ready') {
            page.view?.injectJavaScript(LISTEN_SCRIPT);
        }
    }, [state.kind]);
    const probe = async () => {
        const next = await bridge.fetch(`${BROKER_ORIGIN}/api/waiting`, { method: 'GET', headers: HEADERS }).then(
            (response) => stateAfterProbe(response.status),
            (error: unknown): SessionState => ({
                kind: 'failed',
                message: error instanceof Error ? error.message : 'The factory could not be reached.',
            }),
        );
        setState(next);
    };
    const restart = () => {
        bridge.rejectAll('The page stopped.');
        setState({ kind: 'checking' });
        setGeneration((count) => count + 1);
    };
    const onLoadEnd = (url: string) => {
        if (onBrokerHost(url)) {
            void probe();
        } else {
            setState({ kind: 'access' });
        }
    };
    return (
        <View style={{ flex: 1 }}>
            {state.kind === 'ready' ? (
                <ConnectionProvider value={connection}>{children}</ConnectionProvider>
            ) : (
                <View style={{ flex: state.kind === 'access' ? 0 : 1, paddingTop: insets.top }}>
                    {state.kind === 'pair' ? (
                        <Pairing fetch={connection.fetch} done={probe} />
                    ) : state.kind === 'failed' ? (
                        <Failed message={state.message} retry={() => page.view?.reload()} />
                    ) : state.kind === 'checking' ? (
                        <View className="p-4">
                            <Text tone="muted">Connecting to the factory…</Text>
                        </View>
                    ) : (
                        <View className="p-4">
                            <Text variant="row-title">Sign in to the factory</Text>
                        </View>
                    )}
                </View>
            )}
            <WebView
                key={generation}
                ref={(view) => {
                    page.view = view;
                }}
                source={{ uri: `${BROKER_ORIGIN}/` }}
                injectedJavaScriptBeforeContentLoaded={PAGE_SCRIPT}
                onMessage={(event: WebViewMessageEvent) => bridge.receive(event.nativeEvent.data)}
                onLoadStart={() => bridge.rejectAll('The page changed.')}
                // The OS can end the web view's renderer while the app is away: nothing there answers any more,
                // so requests fail now, a new web view replaces it, and the screens wait for the probe before returning.
                onContentProcessDidTerminate={restart}
                onRenderProcessGone={restart}
                onLoadEnd={(event) => onLoadEnd(event.nativeEvent.url)}
                // Cookies persist in the web view's own store: Access's and the broker's.
                sharedCookiesEnabled
                incognito={false}
                // The wrapper View around the native web view has its own style: both hide, or both fill.
                style={state.kind === 'access' ? FILL : HIDDEN}
                containerStyle={state.kind === 'access' ? FILL : HIDDEN}
                testID="factory-sign-in-web"
            />
        </View>
    );
}

function Failed({ message, retry }: { readonly message: string; readonly retry: () => void }) {
    return (
        <View className="gap-3 p-4">
            <Banner tone="error">{message}</Banner>
            <FactoryButton label="Try again" icon="rotate-ccw" onPress={retry} />
        </View>
    );
}

/** The broker's pairing token, pasted once; the cookie it earns stays in the web view. */
function Pairing({ fetch, done }: { readonly fetch: FetchFunction; readonly done: () => Promise<void> }) {
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const token = pairingToken(text);
    const pair = async () => {
        if (token === null) {
            return;
        }
        setBusy(true);
        setProblem(null);
        const failure = await fetch(`${BROKER_ORIGIN}/api/login`, {
            method: 'POST',
            headers: { ...HEADERS, 'content-type': 'application/json' },
            body: JSON.stringify({ token }),
        }).then(
            (response) =>
                response.ok
                    ? null
                    : response.status === 401
                      ? 'That token is not right. Run `factory broker pair` again and paste its link.'
                      : response.status === 429
                        ? 'Too many tries. Wait a minute.'
                        : `The factory answered ${response.status}.`,
            (error: unknown) => (error instanceof Error ? error.message : 'The factory could not be reached.'),
        );
        setBusy(false);
        if (failure === null) {
            await done();
        } else {
            setProblem(failure);
        }
    };
    return (
        <View className="gap-3 p-4" testID="factory-pairing">
            <Text variant="heading">Pair this phone</Text>
            <Text tone="muted">
                On the machine that runs the factory, run `factory broker pair` and paste its link (or just the token)
                here. You only do this once.
            </Text>
            <FactoryField
                label="Pairing link or token"
                value={text}
                onChangeText={setText}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
            />
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            <FactoryButton label="Pair" busy={busy} disabled={token === null} onPress={() => void pair()} />
        </View>
    );
}
