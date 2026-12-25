import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AbortedError } from '../../src/net/errors';
import { forgettingCookies, onOrigin, probeWebViewSettings } from '../../src/net/factory/plugin-probe';

// The probe web view's navigation, through react-native-webview's own handler (WebViewShared's
// createOnShouldStartLoadWithRequest, which both platforms' WebView use), with react-native stubbed:
// a navigation off the plugin's origin is refused and never handed to the phone's browser.

const opened: string[] = [];
const reactNative = {
    Linking: {
        canOpenURL: (url: string) => Promise.resolve(url.length > 0),
        openURL: (url: string) => {
            opened.push(url);
            return Promise.resolve();
        },
    },
    StyleSheet: { create: <T>(styles: T) => styles },
    Platform: { OS: 'ios' },
    View: 'View',
    Text: 'Text',
    ActivityIndicator: 'ActivityIndicator',
};

function webViewShared(): {
    createOnShouldStartLoadWithRequest: (
        load: (start: boolean, url: string, lock?: number) => void,
        whitelist: readonly string[],
        decide: (request: { url: string }) => boolean,
    ) => (event: { nativeEvent: { url: string; lockIdentifier?: number } }) => void;
} {
    const require = createRequire(import.meta.url);
    const path = require.resolve('react-native-webview/lib/WebViewShared.js');
    // oxlint-disable-next-line typescript/no-explicit-any -- Node's resolver hook, typed loosely by @types/node
    const loader = Module as any;
    const resolve = loader._resolveFilename;
    const stubPath = '/__stub__/react-native.js';
    loader._resolveFilename = function (request: string, ...rest: unknown[]) {
        return request === 'react-native' ? stubPath : resolve.call(this, request, ...rest);
    };
    require.cache[stubPath] = { id: stubPath, filename: stubPath, loaded: true, exports: reactNative } as never;
    try {
        return require(path);
    } finally {
        loader._resolveFilename = resolve;
    }
}

const ORIGIN = 'https://factory.example.com';

function navigate(url: string, os: 'ios' | 'android') {
    const settings = probeWebViewSettings(ORIGIN, os);
    const decisions: Array<{ start: boolean; url: string }> = [];
    const asked: string[] = [];
    const handler = webViewShared().createOnShouldStartLoadWithRequest(
        (start, at) => decisions.push({ start, url: at }),
        settings.originWhitelist,
        (request) => {
            asked.push(request.url);
            return settings.onShouldStartLoadWithRequest(request);
        },
    );
    handler({ nativeEvent: { url } });
    return { decisions, asked };
}

describe('the plugin check’s web view, navigating', () => {
    it('loads the plugin’s own pages', () => {
        for (const os of ['ios', 'android'] as const) {
            const { decisions, asked } = navigate(`${ORIGIN}/api/status`, os);
            expect(decisions).toEqual([{ start: true, url: `${ORIGIN}/api/status` }]);
            expect(asked).toEqual([`${ORIGIN}/api/status`]);
        }
    });

    it('refuses another origin without opening it in the phone’s browser', async () => {
        opened.length = 0;
        for (const os of ['ios', 'android'] as const) {
            for (const url of [
                'https://login.example.net/authorize',
                'http://factory.example.com/api/status',
                'https://factory.example.com.evil.test/',
                'mailto:someone@example.com',
            ]) {
                const { decisions, asked } = navigate(url, os);
                expect(decisions).toEqual([{ start: false, url }]);
                // Decided by the origin rule, not the whitelist (which would open it outside).
                expect(asked).toEqual([url]);
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(opened).toEqual([]);
    });

    it('keeps nothing on iOS, and on Android never clears the app’s cookie store', () => {
        expect(probeWebViewSettings(ORIGIN, 'ios').incognito).toBe(true);
        // Android's incognito wipes every web view's cookies as it mounts (Cloudflare Access's and the broker's).
        expect(probeWebViewSettings(ORIGIN, 'android').incognito).toBe(false);
    });

    it('stays on the exact origin', () => {
        expect(onOrigin(`${ORIGIN}/__cb/auth?code=x`, ORIGIN)).toBe(true);
        expect(onOrigin('https://factory.example.com:8443/', ORIGIN)).toBe(false);
    });
});

describe('the plugin check’s cookies, on Android', () => {
    const URL_ = `${ORIGIN}/__cb/auth?code=one`;
    const answer = { status: 200, body: { factory: true, api: 1 } };

    function harness(open: () => Promise<{ status: number; body: unknown }>, left: readonly string[] = []) {
        const events: string[] = [];
        const said: unknown[] = [];
        const wrapped = forgettingCookies(
            () => {
                events.push('open');
                return open();
            },
            (origin) => {
                events.push(`forget ${origin}`);
                return Promise.resolve(left);
            },
            (origin, what) => said.push([origin, what]),
        );
        return { wrapped, events, said };
    }

    it('forgets the plugin origin’s cookies before the check and after its answer, before the answer goes on', async () => {
        const { wrapped, events } = harness(() => Promise.resolve(answer));
        expect(await wrapped(URL_, new AbortController().signal)).toBe(answer);
        expect(events).toEqual([`forget ${ORIGIN}`, 'open', `forget ${ORIGIN}`]);
    });

    it('forgets them when the check fails, is replaced or the person goes back, and the ending stays as it was', async () => {
        for (const error of [new Error('The page didn’t load.'), new AbortedError(ORIGIN, undefined)]) {
            const { wrapped, events } = harness(() => Promise.reject(error));
            await expect(wrapped(URL_, new AbortController().signal)).rejects.toBe(error);
            expect(events).toEqual([`forget ${ORIGIN}`, 'open', `forget ${ORIGIN}`]);
        }
    });

    it('says what a forget left or why it failed, and the answer still goes on', async () => {
        const { wrapped, said } = harness(() => Promise.resolve(answer), ['cb_app']);
        expect(await wrapped(URL_, new AbortController().signal)).toBe(answer);
        expect(said).toEqual([
            [ORIGIN, ['cb_app']],
            [ORIGIN, ['cb_app']],
        ]);
        const failing = forgettingCookies(
            () => Promise.resolve(answer),
            () => Promise.reject(new Error('no store')),
            (origin, what) => said.push([origin, what instanceof Error ? what.message : what]),
        );
        said.length = 0;
        expect(await failing(URL_, new AbortController().signal)).toBe(answer);
        expect(said).toEqual([
            [ORIGIN, 'no store'],
            [ORIGIN, 'no store'],
        ]);
    });

    it('is the Factory app’s way to open the plugin on Android', () => {
        const view = readFileSync(join(import.meta.dirname, '../../src/factory/plugin-probe-view.tsx'), 'utf8');
        expect(view).toContain("Platform.OS === 'android'\n        ? forgettingCookies(");
        expect(view).toContain('forgetOriginCookies,');
        const app = readFileSync(join(import.meta.dirname, '../../src/factory/app.tsx'), 'utf8');
        expect(app).toContain('setCommitGuard(pluginGuard(openPluginSession));');
    });
});
