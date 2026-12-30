// The app's tests run in Node, and the app on Hermes, which lacks some of what Node has: a call to it
// passes here and throws on the phone. So every test runs without it (vitest.config.mts, setupFiles).
//
// Gone is what the engine's own library (hermes-android 260318099.0.5, the version React Native 0.88
// ships) doesn't name at all. Two kinds stay:
// - what the app adds back itself: Intl's PluralRules, RelativeTimeFormat, ListFormat and Locale
//   (src/i18n/polyfills.ts; tests/i18n/polyfills.test.ts runs it without them);
// - Array's toSorted, toReversed and toSpliced, which the servers some tests start use (Hono). The
//   socio/hermes lint rule flags those in the app and in shared.
// On an upgrade of React Native, look again.
const GONE: readonly (readonly [object: object, names: readonly string[]])[] = [
    [Intl, ['DisplayNames', 'DurationFormat', 'Segmenter', 'supportedValuesOf']],
    [Intl.DateTimeFormat.prototype, ['formatRange', 'formatRangeToParts']],
    [Array, ['fromAsync']],
    [Map.prototype, ['getOrInsert', 'getOrInsertComputed']],
    [Uint8Array, ['fromBase64', 'fromHex']],
    [Uint8Array.prototype, ['toBase64', 'toHex']],
    [globalThis, ['structuredClone']],
];

for (const [object, names] of GONE) {
    for (const name of names) {
        Reflect.deleteProperty(object, name);
    }
}
