import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

import type { ConfigContext } from 'expo/config';
import { compileModsAsync, type ConfigPlugin, withEntitlementsPlist, withPlugins } from 'expo/config-plugins';
import { describe, expect, it } from 'vitest';

import appConfig from '../../app.config';
import { debugNetworkSecurityConfigXml, networkSecurityConfigXml } from '../../plugins/network-security';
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

    it('claims none of the Socio app’s links, sign-in sheet or Apple sign-in yet', () => {
        const built = config('factory');
        expect(built.name).toBe('Factory');
        expect(built.ios?.bundleIdentifier).toBe('com.ingenioventures.socio.factory');
        expect(built.android?.package).toBe('com.ingenioventures.socio.factory');
        expect(built.ios?.associatedDomains).toBeUndefined();
        expect(built.android?.intentFilters).toEqual([]);
        expect(built.extra).toMatchObject({ variant: 'factory', appleSignIn: false });
        expect(built.extra).not.toHaveProperty('authCallback');
        // No relay unless the build is given one.
        expect(built.extra).not.toHaveProperty('relayOrigin');
    });

    it('takes the push relay the build is given, and declares the device token for it', () => {
        const before = process.env.SOCIO_RELAY_ORIGIN;
        process.env.SOCIO_RELAY_ORIGIN = 'https://relay.example.test';
        try {
            const built = config('factory');
            expect(built.extra).toMatchObject({ relayOrigin: 'https://relay.example.test' });
            expect(JSON.stringify(built.ios?.privacyManifests)).toContain('NSPrivacyCollectedDataTypeDeviceID');
            // Production's rules: never plain http.
            process.env.SOCIO_RELAY_ORIGIN = 'http://localhost:8787';
            expect(() => config('factory')).toThrow(/is not https/);
        } finally {
            if (before === undefined) {
                delete process.env.SOCIO_RELAY_ORIGIN;
            } else {
                process.env.SOCIO_RELAY_ORIGIN = before;
            }
        }
    });
});

/**
 * The files of an app folder outside the factory folders that load one, by any syntax (import,
 * import(), require()), as `file: specifier`. It reads src/ and the root's index.ts, the entry Metro starts from.
 */
function factoryImporters(appRoot: string): string[] {
    const factoryDirs = [join(appRoot, 'src/factory') + sep, join(appRoot, 'src/net/factory') + sep];
    const scanned = [...files(join(appRoot, 'src')), join(appRoot, 'index.ts')].filter(
        (name) => /\.tsx?$/.test(name) && existsSync(name),
    );
    const found: string[] = [];
    for (const file of scanned) {
        if (factoryDirs.some((dir) => file.startsWith(dir))) {
            continue;
        }
        for (const { specifier } of parseImports(readFileSync(file, 'utf8'), file)) {
            // Each platform resolves `./x` to its own file (x.ios.ts, x.android.ts), so each is tried.
            const hit = PLATFORMS.some((platform) => {
                const target = resolveRelative(appRoot, file, specifier, PLATFORM_EXTENSION_ORDER[platform]);
                return target !== null && factoryDirs.some((dir) => target.startsWith(dir));
            });
            if (hit) {
                found.push(`${relative(appRoot, file)}: ${specifier}`);
            }
        }
    }
    return found.sort();
}

describe('the factory screens stay out of Socio’s builds', () => {
    it('are loaded by nothing outside the factory folders, whatever the syntax', () => {
        const dir = mkdtempSync(join(tmpdir(), 'factory-boundary-'));
        try {
            mkdirSync(join(dir, 'src/factory'), { recursive: true });
            mkdirSync(join(dir, 'src/screens'));
            writeFileSync(join(dir, 'src/factory/waiting-screen.ts'), 'export const x = 1;\n');
            writeFileSync(join(dir, 'src/factory/action.android.ts'), 'export const y = 1;\n');
            writeFileSync(join(dir, 'src/factory/entry.ts'), 'export const z = 1;\n');
            writeFileSync(join(dir, 'index.ts'), "import './src/entry';\nimport './src/factory/entry';\n");
            writeFileSync(join(dir, 'src/entry.ts'), 'export const e = 1;\n');
            const loaders = {
                'src/screens/a.ts': "import { x } from '../factory/waiting-screen';\nexport const a = x;\n",
                'src/screens/b.ts': "export const b = () => import('../factory/waiting-screen');\n",
                'src/screens/c.ts': "export const c = () => require('../factory/waiting-screen');\n",
                'src/screens/action.android.ts': "export { y } from '../factory/action';\n",
                'src/screens/d.ts': "import type { x } from '../factory/waiting-screen';\nexport type D = typeof x;\n",
            };
            for (const [name, text] of Object.entries(loaders)) {
                writeFileSync(join(dir, name), text);
            }
            expect(factoryImporters(dir)).toEqual([
                'index.ts: ./src/factory/entry',
                'src/screens/a.ts: ../factory/waiting-screen',
                'src/screens/action.android.ts: ../factory/action',
                'src/screens/b.ts: ../factory/waiting-screen',
                'src/screens/c.ts: ../factory/waiting-screen',
            ]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('are loaded by nothing in the app’s own source, and index.ts reaches the root through src/entry', () => {
        expect(factoryImporters(root)).toEqual([]);
        expect(readFileSync(join(root, 'index.ts'), 'utf8')).toContain("from './src/entry'");
    });

    it('has Metro resolve the root to the factory entry only in the factory build, on both platforms', () => {
        const requireFromApp = createRequire(join(root, 'package.json'));
        const configPath = requireFromApp.resolve('./metro.config.js');
        const before = process.env.APP_VARIANT;
        const rootOf = (variant: string, platform: string) => {
            process.env.APP_VARIANT = variant;
            delete requireFromApp.cache[configPath];
            const metro = requireFromApp('./metro.config.js') as {
                cacheVersion: string;
                resolver: { resolveRequest: (context: unknown, name: string, platform: string) => unknown };
            };
            const asked: string[] = [];
            const context = {
                originModulePath: join(root, 'index.ts'),
                resolveRequest: (_inner: unknown, name: string) => {
                    asked.push(name);
                    return { type: 'sourceFile', filePath: name };
                },
            };
            metro.resolver.resolveRequest(context, './src/entry', platform);
            return { asked, cache: metro.cacheVersion };
        };
        try {
            for (const platform of ['ios', 'android']) {
                expect(rootOf('factory', platform).asked).toEqual(['./src/factory/entry']);
                for (const variant of ['production', 'preview', 'development']) {
                    expect(rootOf(variant, platform).asked, variant).toEqual(['./src/entry']);
                }
            }
            expect(rootOf('factory', 'ios').cache).not.toBe(rootOf('production', 'ios').cache);
        } finally {
            if (before === undefined) {
                delete process.env.APP_VARIANT;
            } else {
                process.env.APP_VARIANT = before;
            }
            delete requireFromApp.cache[configPath];
        }
    });
});

describe('the factory build’s Android network trust', () => {
    it('is the system’s alone in release and debug, as production’s is; the test builds keep user CAs', () => {
        const options = (variant: 'factory' | 'production' | 'preview') => ({ variant, vendorDomains: [] });
        for (const xml of [networkSecurityConfigXml, debugNetworkSecurityConfigXml]) {
            expect(xml(options('factory'))).not.toContain('src="user"');
            expect(xml(options('production'))).not.toContain('src="user"');
            expect(xml(options('preview'))).toContain('src="user"');
        }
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
