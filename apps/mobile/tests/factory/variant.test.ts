import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

import type { ConfigContext } from 'expo/config';
import { compileModsAsync, type ConfigPlugin, withEntitlementsPlist, withPlugins } from 'expo/config-plugins';
import { describe, expect, it } from 'vitest';

import appConfig from '../../app.config';
import withSocialSignIn from '../../plugins/social-sign-in';
import { appVariant, socioVariant, VARIANTS } from '../../variant';
import {
    parseImports,
    PLATFORM_EXTENSION_ORDER,
    PLATFORMS,
    resolveRelative,
} from '../../vendor/t3code/dependency-graph';

// The Factory app (memos/FACTORY-MOBILE-APP.md) is a variant of this codebase, not a fork.
// It is compiled into its own build alone and takes nothing of Socio's identity.

const root = join(__dirname, '../..');
const config = (variant: string) => withVariant(variant, () => appConfig({ config: {} } as ConfigContext));

function withVariant<T>(variant: string, run: () => T): T {
    const before = process.env.APP_VARIANT;
    process.env.APP_VARIANT = variant;
    try {
        return run();
    } finally {
        if (before === undefined) {
            delete process.env.APP_VARIANT;
        } else {
            process.env.APP_VARIANT = before;
        }
    }
}

const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
    });

describe('the factory variant', () => {
    it('has its own name, id and scheme, apart from every Socio variant', () => {
        const { factory, ...others } = VARIANTS;
        expect(factory).toEqual({ name: 'Factory', id: 'com.ingenioventures.socio.factory', scheme: 'factory' });
        for (const other of Object.values(others)) {
            expect(other.id).not.toBe(factory.id);
            expect(other.scheme).not.toBe(factory.scheme);
        }
        expect(appVariant('factory').variant).toBe('factory');
    });

    it('reads as production to Socio’s own code, the strictest rules', () => {
        expect(socioVariant('factory')).toBe('production');
        expect(socioVariant('preview')).toBe('preview');
    });

    it('claims none of the Socio app’s links, sign-in sheet, push relay or Apple sign-in yet', () => {
        const built = config('factory');
        expect(built.name).toBe('Factory');
        expect(built.ios?.bundleIdentifier).toBe('com.ingenioventures.socio.factory');
        expect(built.android?.package).toBe('com.ingenioventures.socio.factory');
        expect(built.ios?.associatedDomains).toBeUndefined();
        expect(built.android?.intentFilters).toEqual([]);
        expect(built.extra).toMatchObject({ variant: 'factory', appleSignIn: false });
        expect(built.extra).not.toHaveProperty('authCallback');
        expect(built.extra).not.toHaveProperty('relayOrigin');
    });
});

/** The files outside the factory folders that load one, by any syntax (import, import(), require()), as `file: specifier`. */
function factoryImporters(sourceRoot: string): string[] {
    const factoryDirs = [join(sourceRoot, 'factory') + sep, join(sourceRoot, 'net/factory') + sep];
    const found: string[] = [];
    for (const file of files(sourceRoot).filter((name) => /\.tsx?$/.test(name))) {
        if (factoryDirs.some((dir) => file.startsWith(dir))) {
            continue;
        }
        for (const { specifier } of parseImports(readFileSync(file, 'utf8'), file)) {
            // Each platform resolves `./x` to its own file (x.ios.ts, x.android.ts), so each is tried.
            const hit = PLATFORMS.some((platform) => {
                const target = resolveRelative(sourceRoot, file, specifier, PLATFORM_EXTENSION_ORDER[platform]);
                return target !== null && factoryDirs.some((dir) => target.startsWith(dir));
            });
            if (hit) {
                found.push(`${relative(sourceRoot, file)}: ${specifier}`);
            }
        }
    }
    return found.sort();
}

describe('the factory screens stay out of Socio’s builds', () => {
    it('are loaded by nothing outside the factory folders, whatever the syntax', () => {
        const dir = mkdtempSync(join(tmpdir(), 'factory-boundary-'));
        try {
            mkdirSync(join(dir, 'factory'));
            mkdirSync(join(dir, 'screens'));
            writeFileSync(join(dir, 'factory/waiting-screen.ts'), 'export const x = 1;\n');
            writeFileSync(join(dir, 'factory/action.android.ts'), 'export const y = 1;\n');
            const loaders = {
                'screens/a.ts': "import { x } from '../factory/waiting-screen';\nexport const a = x;\n",
                'screens/b.ts': "export const b = () => import('../factory/waiting-screen');\n",
                'screens/c.ts': "export const c = () => require('../factory/waiting-screen');\n",
                'screens/action.android.ts': "export { y } from '../factory/action';\n",
                'screens/d.ts': "import type { x } from '../factory/waiting-screen';\nexport type D = typeof x;\n",
            };
            for (const [name, text] of Object.entries(loaders)) {
                writeFileSync(join(dir, name), text);
            }
            expect(factoryImporters(dir)).toEqual([
                'screens/a.ts: ../factory/waiting-screen',
                'screens/action.android.ts: ../factory/action',
                'screens/b.ts: ../factory/waiting-screen',
                'screens/c.ts: ../factory/waiting-screen',
            ]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('are loaded by nothing in the app’s own source, and index.ts reaches the root through src/entry', () => {
        expect(factoryImporters(join(root, 'src'))).toEqual([]);
        expect(readFileSync(join(root, 'index.ts'), 'utf8')).toContain("from './src/entry'");
    });

    it('has Metro swap the root by APP_VARIANT, and key its cache by it', () => {
        const metro = readFileSync(join(root, 'metro.config.js'), 'utf8');
        expect(metro).toContain("process.env.APP_VARIANT === 'factory'");
        expect(metro).toContain("'./src/factory/entry'");
        expect(metro).toContain('cacheVersion');
    });
});

describe('the factory build’s entitlements', () => {
    const addApple: ConfigPlugin = (config) =>
        withEntitlementsPlist(config, (next) => {
            next.modResults['com.apple.developer.applesignin'] = ['Default'];
            return next;
        });
    const entitlements = async (variant: 'factory' | 'production') => {
        const projectRoot = mkdtempSync(join(tmpdir(), 'factory-entitlements-'));
        try {
            // The social sign-in plugin is listed first, as app.config.ts does, so its strip runs last.
            const config = withPlugins(
                {
                    name: 'x',
                    slug: 'x',
                    ios: { bundleIdentifier: 'com.example.x' },
                    _internal: { projectRoot },
                },
                [[withSocialSignIn, { variant, clientId: null }], addApple],
            );
            const compiled = await compileModsAsync(config, {
                projectRoot,
                platforms: ['ios'],
                introspect: true,
                assertMissingModProviders: false,
            });
            return (compiled._internal?.modResults?.ios?.entitlements ?? {}) as Record<string, unknown>;
        } finally {
            rmSync(projectRoot, { recursive: true, force: true });
        }
    };

    it('carry no Sign in with Apple, which production keeps', async () => {
        expect(await entitlements('factory')).not.toHaveProperty('com.apple.developer.applesignin');
        expect(await entitlements('production')).toHaveProperty('com.apple.developer.applesignin');
    });
});
