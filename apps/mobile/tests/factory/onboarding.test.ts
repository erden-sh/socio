import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { scannedLinkOpener } from '../../src/factory/scanned-link';

describe('the QR scanner’s hand-off', () => {
    it('holds a workspace link for the first screen and says nothing', () => {
        const noticed: string[] = [];
        const held: string[] = [];
        scannedLinkOpener({
            receive: (url) => {
                held.push(url);
                return true;
            },
            notice: (title) => noticed.push(title),
        })('https://link.example/w/ingenio.socio.app');
        expect(held).toEqual(['https://link.example/w/ingenio.socio.app']);
        expect(noticed).toEqual([]);
    });

    it('tells the person when the code is not a workspace link (an Add a device or invite code)', () => {
        const noticed: string[] = [];
        scannedLinkOpener({ receive: () => false, notice: (title) => noticed.push(title) })(
            'https://link.example/d/abc',
        );
        expect(noticed).toEqual(['That code isn’t for Factory']);
    });
});

describe('the Factory app’s root', () => {
    const read = (file: string) => readFileSync(join(import.meta.dirname, '../../src/factory', file), 'utf8');

    it('commits a sign-in only through the plugin check, with its web view mounted over everything', () => {
        const app = read('app.tsx');
        expect(app).toContain('setCommitGuard(pluginGuard(openPluginSession));');
        const root = app.slice(app.indexOf('export function FactoryApp'), app.indexOf('function Gate'));
        expect(root).toContain('<PluginProbeView />');
        // The checking and stop screens are a cover around every screen of the app.
        const cover = root.slice(root.indexOf('<PluginCoverLayer>'), root.indexOf('</PluginCoverLayer>'));
        for (const screens of ['<Navigation', '<Gate', '<LaunchFailed', '<SigningOut']) {
            expect(cover).toContain(screens);
        }
    });

    it('covers the sign-in with Socio’s CoverLayer while the check asks or has stopped it', () => {
        const screens = read('plugin-screens.tsx');
        expect(screens).toContain("import { CoverLayer } from '../screens/cover-layer';");
        expect(screens).toContain('<CoverLayer closed={cover !== null} cover={cover} testID="factory-plugin">');
    });

    it('offers no Google or Apple sign-in in the Factory build, on either platform', () => {
        const social = readFileSync(join(import.meta.dirname, '../../src/platform/social-sign-in.ts'), 'utf8');
        expect(social).toContain('off: IS_FACTORY_BUILD,');
    });

    it('shows onboarding with no workspace, the lock for a locked copy, and the Factory otherwise', () => {
        const gate = read('app.tsx').slice(read('app.tsx').indexOf('function Gate'));
        expect(gate).toContain("gate === 'add-workspace'");
        expect(gate).toContain("gate === 'locked'");
        expect(gate).toContain('<PluginConnectionProvider>');
        expect(gate).not.toContain('<FactoryGate>');
    });

    it('takes the probe web view’s navigation and storage settings from probeWebViewSettings', () => {
        // Their behavior: tests/factory/probe-navigation.test.ts.
        expect(read('plugin-probe-view.tsx')).toContain(
            "{...probeWebViewSettings(origin, Platform.OS === 'ios' ? 'ios' : 'android')}",
        );
    });

    it('has no invite-link way in: this app claims no links, so an invite opens Socio', () => {
        expect(read('add-workspace-screen.tsx')).toContain("view.ways.filter((way) => way.id !== 'invite')");
    });
});
