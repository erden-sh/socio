import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { ConfigContext } from 'expo/config';
import { describe, expect, it } from 'vitest';

import appConfig from '../../app.config';
import { appVariant, socioVariant, VARIANTS } from '../../variant';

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

describe('the factory screens stay out of Socio’s builds', () => {
    it('is imported only by the factory entry, which index.ts reaches through src/entry', () => {
        const importers = files(join(root, 'src'))
            .filter((file) => /\.tsx?$/.test(file) && !relative(join(root, 'src'), file).startsWith('factory'))
            .filter((file) => /from '(\.\.?\/)+(factory|net\/factory)(\/|')/.test(readFileSync(file, 'utf8')));
        expect(importers.map((file) => relative(root, file))).toEqual([]);
        expect(readFileSync(join(root, 'src/entry.ts'), 'utf8')).not.toContain("from './factory");
        expect(readFileSync(join(root, 'index.ts'), 'utf8')).toContain("from './src/entry'");
    });

    it('has Metro swap the root by APP_VARIANT, and key its cache by it', () => {
        const metro = readFileSync(join(root, 'metro.config.js'), 'utf8');
        expect(metro).toContain("process.env.APP_VARIANT === 'factory'");
        expect(metro).toContain("'./src/factory/entry'");
        expect(metro).toContain('cacheVersion');
    });
});
