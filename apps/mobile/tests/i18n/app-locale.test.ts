import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { StoredLocales } from '../../src/data/registry';
import { createAppLocale, type LocaleStore } from '../../src/i18n/app-locale';

const LOCALES = {
    eligible: ['en-US', 'es-419', 'es-US', 'pt-BR'],
    explicit: ['en-US', 'es-419', 'es-US', 'pt-BR', 'en-XA'],
};

function memoryStore(initial: StoredLocales = { device: null, shown: null }) {
    let kept = initial;
    const writes: Partial<StoredLocales>[] = [];
    const store: LocaleStore = {
        locales: async () => kept,
        setLocales: async (change) => {
            writes.push(change);
            kept = { ...kept, ...change };
        },
    };
    return { store, writes, kept: () => kept };
}

describe('the app’s language in memory', () => {
    it('resolves from the device at the first launch and keeps it in the registry', async () => {
        const { store, kept } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['es-MX']);
        expect(locale.get()).toBe('es-419');
        expect(kept()).toEqual({ device: 'es-419', shown: 'es-419' });
    });

    it('opens on the language last shown when a preference chose it, until the workspace’s preference is read', async () => {
        const { store } = memoryStore({ device: 'en-US', shown: 'pt-BR' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        expect(locale.get()).toBe('pt-BR');
        locale.setPreference(null);
        expect(locale.get()).toBe('en-US');
    });

    it('follows a device language that changed while the app was closed', async () => {
        const { store, kept } = memoryStore({ device: 'en-US', shown: 'en-US' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['es-US']);
        expect(locale.get()).toBe('es-US');
        expect(kept()).toEqual({ device: 'es-US', shown: 'es-US' });
    });

    it('ignores a kept language it can’t show', async () => {
        const { store } = memoryStore({ device: 'en-US', shown: 'fr-FR' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        expect(locale.get()).toBe('en-US');
    });

    it('moves with the device and the preference, tells its listeners once per change, and keeps each', async () => {
        const { store, kept, writes } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        writes.length = 0;
        const heard: string[] = [];
        locale.subscribe(() => heard.push(locale.get()));
        locale.setPreference(null);
        locale.setDevice(['en-US']);
        expect(heard).toEqual([]);
        locale.setDevice(['es-419']);
        locale.setPreference('pt-BR');
        locale.setDevice(['es-US']);
        expect(heard).toEqual(['es-419', 'pt-BR', 'pt-BR']);
        expect(locale.deviceLocale()).toBe('es-US');
        await Promise.resolve();
        expect(kept()).toEqual({ device: 'es-US', shown: 'pt-BR' });
        locale.setPreference(null);
        expect(locale.get()).toBe('es-US');
    });
});

// The lock and Add workspace have no workspace open, so no preference: the language a
// preference last chose on this device shows there, kept in the registry's settings row
// (migration 12), and a wipe forgets it.
describe('the language with no workspace open', () => {
    it('goes by the open workspace’s preference, then the language a preference last chose, then the device', async () => {
        const { store, kept } = memoryStore({ device: 'en-US', shown: 'pt-BR' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['es-MX']);
        expect(locale.get()).toBe('pt-BR');
        locale.setNoWorkspace();
        expect(locale.get()).toBe('pt-BR');
        locale.setPreference('es-US');
        expect(locale.get()).toBe('es-US');
        locale.setNoWorkspace();
        expect(locale.get()).toBe('es-US');
        locale.setPreference(null);
        expect(locale.get()).toBe('es-419');
        locale.setNoWorkspace();
        expect(locale.get()).toBe('es-419');
        await Promise.resolve();
        expect(kept()).toEqual({ device: 'es-419', shown: 'es-419' });
    });

    it('shows the language the person chose on the lock, in this run and after a relaunch', async () => {
        const { store, kept } = memoryStore();
        const open = createAppLocale(LOCALES);
        await open.load(store, ['en-US']);
        open.setPreference('es-419');
        open.setNoWorkspace();
        expect(open.get()).toBe('es-419');
        await Promise.resolve();
        expect(kept()).toEqual({ device: 'en-US', shown: 'es-419' });

        const relaunched = createAppLocale(LOCALES);
        await relaunched.load(store, ['en-US']);
        relaunched.setNoWorkspace();
        expect(relaunched.get()).toBe('es-419');
        expect(relaunched.deviceLocale()).toBe('en-US');
    });

    it('keeps a chosen en-XA for the lock, which the device never negotiates', async () => {
        const { store } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-XA']);
        expect(locale.get()).toBe('en-US');
        locale.setPreference('en-XA');
        locale.setNoWorkspace();
        expect(locale.get()).toBe('en-XA');

        const relaunched = createAppLocale(LOCALES);
        await relaunched.load(store, ['en-US']);
        relaunched.setNoWorkspace();
        expect(relaunched.get()).toBe('en-XA');
    });

    it.each(['fr-FR', 'de-DE', 'en-XA', 'not a tag', ''])(
        'falls back to the device for a kept %j this build can’t show',
        async (shown) => {
            const { store } = memoryStore({ device: 'en-US', shown });
            // A build whose catalog has no en-XA, and no de-DE over the gate.
            const locale = createAppLocale({ eligible: ['en-US', 'es-419'], explicit: ['en-US', 'es-419'] });
            await locale.load(store, ['es-MX']);
            locale.setNoWorkspace();
            expect(locale.get()).toBe('es-419');
        },
    );

    it('forgets the chosen language on a wipe, without changing the screen still showing it', async () => {
        const { store, kept } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        locale.setPreference('pt-BR');
        const heard: string[] = [];
        locale.subscribe(() => heard.push(locale.get()));
        // Sign-out's wipe runs while its screen still shows the workspace's language.
        locale.forget();
        expect(locale.get()).toBe('pt-BR');
        await Promise.resolve();
        expect(kept()).toEqual({ device: 'en-US', shown: null });
        // A device change meanwhile doesn't keep it again.
        locale.setDevice(['en-US', 'es-419']);
        await Promise.resolve();
        expect(kept().shown).toBeNull();
        locale.setNoWorkspace();
        expect(locale.get()).toBe('en-US');
        expect(heard).toEqual(['en-US']);

        const relaunched = createAppLocale(LOCALES);
        await relaunched.load(store, ['en-US']);
        relaunched.setNoWorkspace();
        expect(relaunched.get()).toBe('en-US');
    });

    it('follows the device at once when a wipe comes on the lock, and keeps the next workspace’s choice', async () => {
        const { store, kept } = memoryStore({ device: 'en-US', shown: 'es-419' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        locale.setNoWorkspace();
        expect(locale.get()).toBe('es-419');
        locale.forget();
        expect(locale.get()).toBe('en-US');
        locale.setPreference('pt-BR');
        locale.setNoWorkspace();
        expect(locale.get()).toBe('pt-BR');
        await Promise.resolve();
        expect(kept()).toEqual({ device: 'en-US', shown: 'pt-BR' });
    });

    it('forgets on a wipe that launch finishes before the language loads', async () => {
        const { store, kept } = memoryStore({ device: 'en-US', shown: 'es-419' });
        const locale = createAppLocale(LOCALES);
        locale.forget();
        await locale.load(store, ['en-US']);
        expect(locale.get()).toBe('en-US');
        expect(kept()).toEqual({ device: 'en-US', shown: null });
        locale.setNoWorkspace();
        expect(locale.get()).toBe('en-US');
    });
});

describe('the language’s wiring', () => {
    const source = (path: string) => readFileSync(join(import.meta.dirname, '../../src', path), 'utf8');

    it('tells no workspace open apart from a workspace that matches the device', () => {
        const text = source('screens/workspace-language.tsx');
        expect(text).toContain('appLocale.setNoWorkspace()');
        expect(text).not.toContain('setPreference(null)');
    });

    it('forgets the chosen language on every wipe', () => {
        expect(source('platform/device-store.ts')).toMatch(/wiped: \(\) => \{[^}]*appLocale\.forget\(\);/);
    });
});

// The chosen language, which Android's per-app language follows (socio-147): a preference's, or
// null when the device's languages decide.
describe('the chosen language', () => {
    it('is the open workspace’s preference, en-XA included, and null for Match my device', async () => {
        const { store } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        expect(locale.chosen()).toBeNull();
        locale.setPreference('en-XA');
        expect(locale.chosen()).toBe('en-XA');
        locale.setPreference('es-419');
        expect(locale.chosen()).toBe('es-419');
        locale.setPreference(null);
        expect(locale.chosen()).toBeNull();
    });

    it('is null for a preference this build can’t show, which the device decides', async () => {
        const { store } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['es-MX']);
        locale.setPreference('fr-FR');
        expect(locale.get()).toBe('es-419');
        expect(locale.chosen()).toBeNull();
    });

    it('is the language a preference last chose while no workspace is open, until a wipe', async () => {
        const { store } = memoryStore({ device: 'en-US', shown: 'pt-BR' });
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        expect(locale.chosen()).toBe('pt-BR');
        locale.setNoWorkspace();
        expect(locale.chosen()).toBe('pt-BR');
        locale.forget();
        expect(locale.chosen()).toBeNull();
    });

    it('tells the listeners when only the choice changes, the language shown the same', async () => {
        const { store } = memoryStore();
        const locale = createAppLocale(LOCALES);
        await locale.load(store, ['en-US']);
        locale.setPreference(null);
        const heard: (string | null)[] = [];
        locale.subscribe(() => heard.push(locale.chosen()));
        locale.setPreference('en-US');
        locale.setPreference('en-US');
        expect(locale.get()).toBe('en-US');
        locale.setPreference(null);
        expect(heard).toEqual(['en-US', null]);
    });
});
