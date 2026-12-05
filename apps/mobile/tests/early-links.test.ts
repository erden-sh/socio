import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { EARLY_LINKS_BLOCK, EARLY_LINKS_MARK, withEarlyLinks } from '../plugins/early-links';
import { launchUrlToOpen } from '../src/navigation/linking';

// Android, a cold start from the launcher and then a link within its first second or so: the link
// was lost (Expo's delegate ignores a new intent until the app has loaded, and React Native sends
// the `url` event before root-navigation.tsx listens), so the app stayed on its kept screen.
// MainActivity now puts the link on its own intent, which Linking.getInitialURL reads, and the root
// listens before it reads the launch URL. Maestro's link-while-starting.yaml runs it on a device.

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** Expo SDK 58's MainActivity.kt as prebuild writes it (the parts the plugin reads). */
const MAIN_ACTIVITY = `package com.ingenioventures.socio.dev

import android.os.Build
import android.os.Bundle

import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;

describe('a link that comes while the app starts (Android)', () => {
    it('opens the launch URL unless the listener already took it', () => {
        expect(launchUrlToOpen('socio-dev://diagnostics', [])).toBe('socio-dev://diagnostics');
        expect(launchUrlToOpen('socio-dev://diagnostics', ['socio-dev://diagnostics'])).toBeNull();
        expect(launchUrlToOpen('socio-dev://settings', ['socio-dev://diagnostics'])).toBe('socio-dev://settings');
        expect(launchUrlToOpen(null, [])).toBeNull();
        expect(launchUrlToOpen(undefined, ['socio-dev://diagnostics'])).toBeNull();
        expect(launchUrlToOpen('', [])).toBeNull();
    });

    it('listens before it reads the launch URL, once per process', () => {
        const source = read('src/navigation/root-navigation.tsx');
        const effect = source.slice(source.indexOf('export function RootNavigation'));
        const listen = effect.indexOf("Linking.addEventListener('url'");
        const launch = effect.indexOf('Linking.getInitialURL()');
        expect(listen).toBeGreaterThan(-1);
        expect(launch).toBeGreaterThan(listen);
        expect(effect).toContain('heard.push(url);');
        expect(effect).toContain('openExternalUrl(launchUrlToOpen(url, heard))');
        expect(effect.slice(listen, launch)).toContain('if (!launchUrlTaken) {');
    });

    it('puts a new intent’s link on the activity’s own intent, keeping its extras', () => {
        const out = withEarlyLinks(MAIN_ACTIVITY);
        expect(out).toContain('import android.content.Intent\n');
        expect(out).toContain(`class MainActivity : ReactActivity() {\n${EARLY_LINKS_BLOCK}\n  override fun onCreate`);
        // Only a VIEW intent with a link, set on the current intent (never setIntent: socio-push
        // reads a launch tap's token off the activity's intent's extras).
        expect(EARLY_LINKS_BLOCK).toContain('super.onNewIntent(intent)');
        expect(EARLY_LINKS_BLOCK).toContain('if (intent.action == Intent.ACTION_VIEW && link != null) {');
        expect(EARLY_LINKS_BLOCK).toMatch(/this\.intent\?\.apply \{\s*action = Intent\.ACTION_VIEW\s*data = link\s*\}/);
        expect(EARLY_LINKS_BLOCK).not.toContain('setIntent');
    });

    it('writes the block once, however often prebuild runs, and imports Intent once', () => {
        const once = withEarlyLinks(MAIN_ACTIVITY);
        const twice = withEarlyLinks(once);
        expect(twice).toBe(once);
        expect(twice.split(`  ${EARLY_LINKS_MARK}\n`)).toHaveLength(2);
        const imported = withEarlyLinks(
            MAIN_ACTIVITY.replace(
                'import android.os.Build\n',
                'import android.content.Intent\nimport android.os.Build\n',
            ),
        );
        expect(imported.match(/^import android\.content\.Intent$/gm)).toHaveLength(1);
        expect(() => withEarlyLinks('package x\n\nclass Other : Activity() {\n}\n')).toThrow(/MainActivity/);
    });

    it('runs in every variant’s build', () => {
        expect(read('app.config.ts')).toContain("'./plugins/early-links.ts',");
    });
});
