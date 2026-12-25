// What the Factory app's Cloudflare Access sign-in left on a phone (builds 5834 to 5901, removed in socio-78
// 6b-2): Access's and the broker's cookies, the pairing cookie and the page's storage, all in the web views'
// stores (a WebView with `sharedCookiesEnabled`, so on iOS the app's shared cookie storage too). Nothing else of
// it was kept: no secure-storage item, file or registry row. It runs only with the Socio sign-in, which mounts
// no web view at all (tests/factory/upgrade.test.ts holds that for the whole Factory app), so clearing those stores
// on every launch removes only what an older build left, and needs no mark of its own that a later build could
// trip on. No React Native here.

/** Clears every web view store of the app (socio-device's `clearWebViewData`), once per launch, best effort. */
export async function retireAccess(
    clearWebViewData: () => Promise<unknown>,
    warn: (message: string, error: unknown) => void = console.warn,
): Promise<void> {
    try {
        await clearWebViewData();
    } catch (error) {
        // Nothing reads those stores, so a failure costs nothing now; the next launch tries again.
        warn('[factory] the old Access sign-in’s web data could not be cleared', error);
    }
}
