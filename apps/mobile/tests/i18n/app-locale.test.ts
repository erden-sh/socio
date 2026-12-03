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
