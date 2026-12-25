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
        expect(app).toContain('setCommitGuard(pluginGuard((url, signal) => probeHost.open(url, signal)));');
        const root = app.slice(app.indexOf('export function FactoryApp'), app.indexOf('function Gate'));
        expect(root).toContain('<PluginOverlay />');
        expect(root).toContain('<PluginProbeView />');
        // The checking and stop screens draw after (over) the workspace's screens.
        expect(root.indexOf('<PluginOverlay />')).toBeGreaterThan(root.indexOf('<Gate'));
    });

    it('shows onboarding with no workspace, the lock for a locked copy, and the Factory otherwise', () => {
        const gate = read('app.tsx').slice(read('app.tsx').indexOf('function Gate'));
        expect(gate).toContain("gate === 'add-workspace'");
        expect(gate).toContain("gate === 'locked'");
        expect(gate).toContain('<FactoryGate>');
    });

    it('keeps the probe’s web view on the plugin’s origin, incognito', () => {
        const view = read('plugin-probe-view.tsx');
        expect(view).toContain('incognito');
        expect(view).toContain('originWhitelist={[origin]}');
        expect(view).toContain('onShouldStartLoadWithRequest={(request) => onOrigin(request.url, origin)}');
    });

    it('has no invite-link way in: this app claims no links, so an invite opens Socio', () => {
        expect(read('add-workspace-screen.tsx')).toContain("view.ways.filter((way) => way.id !== 'invite')");
    });
});
