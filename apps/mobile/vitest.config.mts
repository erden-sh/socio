import { globSync } from 'node:fs';
import { join } from 'node:path';

import { defineConfig } from 'vitest/config';

const TESTS = 'tests/**/*.test.ts';

// @socio/shared from its source, as metro.config.js gives it to the bundle:
// shared's exports point at dist/, which only `pnpm run build:packages` makes,
// so a test importing a runtime value from shared would fail in CI. Vite then
// resolves a relative `.js` import inside that TypeScript source to its `.ts`
// file, the rewrite Metro's rule does (tests/shared-alias.test.ts).
const sharedSrc = join(import.meta.dirname, '../../packages/shared/src');
// @socio/i18n likewise, with its dictionaries (metro.config.js).
const i18nRoot = join(import.meta.dirname, '../../packages/i18n');

// CI splits every test task into four shards (`-- --shard=N/4`), and the app has
// fewer files than shards, so a shard may get none of them: passWithNoTests lets
// it pass. It would also pass a suite with no tests at all, so the config fails
// first when tests/ holds none.
if (globSync(TESTS, { cwd: import.meta.dirname }).length === 0) {
    throw new Error(`apps/mobile has no test files (${TESTS}).`);
}

// The app's tests. One Node project for now, for logic with no React Native
// in it; components get a jsdom project when they come.
// The root's suite leaves apps/ out.
export default defineConfig({
    test: {
        passWithNoTests: true,
        projects: [
            {
                resolve: {
                    alias: [
                        { find: /^@socio\/shared\/(.*)$/, replacement: `${sharedSrc}/$1` },
                        { find: /^@socio\/i18n$/, replacement: `${i18nRoot}/src/index.ts` },
                        { find: /^@socio\/i18n\/locales\/(.*)$/, replacement: `${i18nRoot}/locales/$1` },
                        { find: /^@socio\/i18n\/(.*)$/, replacement: `${i18nRoot}/src/$1` },
                        // The list as the phone runs it: Node would take its web build (jump-list.test.ts).
                        {
                            find: /^@legendapp\/list\/react-native$/,
                            replacement: join(import.meta.dirname, 'node_modules/@legendapp/list/react-native.mjs'),
                        },
                        // Metro's require.context, which Node lacks (src/i18n/locale-files.ts).
                        {
                            find: /^\.\/locale-files$/,
                            replacement: join(import.meta.dirname, 'tests/helpers/locale-files.ts'),
                        },
                    ],
                },
                test: {
                    name: 'node',
                    environment: 'node',
                    // Through Vite, so a test can give it stand-ins for React Native.
                    server: { deps: { inline: ['@legendapp/list'] } },
                    include: [TESTS],
                    // Without what Hermes, which runs the app, doesn't have.
                    setupFiles: ['tests/helpers/hermes.ts'],
                    // The checks that walk the whole app (the dependency graph, no Effect, the
                    // platform bindings, Diagnostics' route) take 3 s or more alone, and run beside
                    // shards.test.ts's four runs of the suite: 5 s timed out on a loaded machine.
                    testTimeout: 20_000,
                },
            },
        ],
    },
});
