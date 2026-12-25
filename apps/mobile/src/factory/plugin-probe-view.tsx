import { useRef, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import WebView from 'react-native-webview';

import { createProbeHost, onOrigin, probeScript } from '../net/factory/plugin-probe';
import { randomId } from '../platform/crypto';

// The plugin check's hidden web view (net/factory/plugin-probe.ts has the protocol). It mounts only while a check
// asks: it loads the launch URL (the plugin origin's sign-in handoff, which sets the plugin's HttpOnly session
// cookie and sends the page on to /api/status), then asks /api/status from inside the page. Incognito, and gone once
// the probe settles, so nothing of the plugin session stays on the phone. It never leaves the plugin's origin.

export const probeHost = createProbeHost(randomId);

const HIDDEN = { position: 'absolute', width: 1, height: 1, opacity: 0 } as const;

export function PluginProbeView() {
    const probe = useSyncExternalStore(probeHost.subscribe, probeHost.current);
    // The probe the script went into, so a second load (the redirect's target after the handoff) asks once.
    const asked = useRef<string | null>(null);
    const view = useRef<{ injectJavaScript: (script: string) => void } | null>(null);
    if (probe === null) {
        return null;
    }
    const { id, url, origin } = probe;
    return (
        <View
            style={HIDDEN}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        >
            <WebView
                key={id}
                ref={(page) => {
                    view.current = page;
                }}
                source={{ uri: url }}
                incognito
                originWhitelist={[origin]}
                onShouldStartLoadWithRequest={(request) => onOrigin(request.url, origin)}
                onLoadEnd={(event) => {
                    if (asked.current === id || !onOrigin(event.nativeEvent.url, origin) || event.nativeEvent.loading) {
                        return;
                    }
                    asked.current = id;
                    view.current?.injectJavaScript(probeScript(id));
                }}
                onMessage={(event) => probeHost.message(id, event.nativeEvent.data)}
                onError={() => probeHost.fail(id, 'The page didn’t load.')}
                onContentProcessDidTerminate={() => probeHost.fail(id, 'The page stopped.')}
                onRenderProcessGone={() => probeHost.fail(id, 'The page stopped.')}
                style={HIDDEN}
                containerStyle={HIDDEN}
                testID="factory-plugin-probe-web"
            />
        </View>
    );
}
