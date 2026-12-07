// The root component index.ts registers: Socio's app. The factory build gets src/factory/entry.ts in
// its place (metro.config.js, by APP_VARIANT), so nothing under src/factory is in Socio's bundles.
export { App as Root } from './app';
