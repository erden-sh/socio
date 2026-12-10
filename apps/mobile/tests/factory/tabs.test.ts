import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FACTORY_TABS, hasFactoryTabs } from '../../src/factory/tabs';

describe('the factory tabs', () => {
    it('are a list of unique, named tabs, each with an icon and a test id', () => {
        const names = FACTORY_TABS.map((tab) => tab.name);
        expect(new Set(names).size).toBe(names.length);
        expect(new Set(FACTORY_TABS.map((tab) => tab.testID)).size).toBe(names.length);
        for (const tab of FACTORY_TABS) {
            expect(tab.name).toMatch(/^[A-Z][A-Za-z]+$/);
            expect(tab.title.trim()).not.toBe('');
            expect(tab.sfSymbol.normal).not.toBe('');
            expect(tab.sfSymbol.selected).not.toBe('');
        }
        // iOS's tab bar shows five at most before it folds the rest under More.
        expect(FACTORY_TABS.length).toBeGreaterThan(0);
        expect(FACTORY_TABS.length).toBeLessThanOrEqual(5);
    });

    it('show on iOS only: Android keeps the one-page home', () => {
        expect(hasFactoryTabs('ios')).toBe(true);
        expect(hasFactoryTabs('android')).toBe(false);
    });

    it('are built from the list alone: the navigator names no tab of its own', () => {
        const navigator = readFileSync(join(import.meta.dirname, '../../src/factory/tabs-navigator.tsx'), 'utf8');
        for (const tab of FACTORY_TABS) {
            expect(navigator).not.toContain(`'${tab.name}'`);
        }
        expect(navigator).toContain('FACTORY_TABS.map');
    });
});
