import { describe, expect, it } from 'vitest';

import { fixtureWorkspaces } from '../../src/factory/dev/fixture-workspaces';
import { WORKSPACE_TILE, workspaceTile } from '../../src/factory/tab-bar-view';
import {
    appLockLine,
    notificationsRow,
    signedInLine,
    signOutLabel,
    workspaceSheetRows,
} from '../../src/factory/workspaces-view';
import type { AppLockSettings } from '../../src/shell/app-lock';

// The Workspaces sheet's words (board U1; socio-226, socio-221): each workspace with the account signed in there,
// the open one checked, this phone's settings, and Sign out of the open workspace only.

const row = (
    id: string,
    name: string,
    host: string,
    more: Partial<{
        personEmail: string | null;
        personName: string | null;
        position: number;
        unread: number;
        waiting: number;
        endedAt: number;
        logo: string;
        state: 'ready' | 'pending' | 'wiping';
    }> = {},
) => ({
    id,
    origin: `https://${host}`,
    state: more.state ?? ('ready' as const),
    name,
    personName: more.personName ?? null,
    personEmail: more.personEmail === undefined ? 'ada@example.com' : more.personEmail,
    lastUsed: 0,
    endedAt: more.endedAt ?? null,
    leaseLockedAt: null,
    unread: more.unread ?? null,
    waiting: more.waiting ?? null,
    position: more.position ?? null,
    logo: more.logo ?? null,
});

const W1 = '1'.repeat(64);

describe('the Workspaces sheet rows', () => {
    const rows = workspaceSheetRows(
        [
            row('w-2', 'Acme Labs', 'acme.example.com', { position: 1, unread: 4, personEmail: 'ada.l@acme.example' }),
            row(W1, 'Ingenio', 'ingenio.example.com', { position: 0, logo: 'logo-0123456789abcdef.png' }),
            row('w-3', 'Northwind', 'northwind.example.com', { position: 2, waiting: 2 }),
            row('w-4', 'Old', 'old.example.com', { position: 3, endedAt: 1 }),
            row('w-5', 'Adding', 'adding.example.com', { state: 'pending' }),
        ],
        W1,
        '/docs',
    );

    it("keeps the person's order and only the workspaces on the phone, the open one checked", () => {
        expect(rows.map((shown) => [shown.name, shown.open])).toEqual([
            ['Ingenio', true],
            ['Acme Labs', false],
            ['Northwind', false],
            ['Old', false],
        ]);
    });

    it('shows the account signed in to each, with what the person must know about it', () => {
        expect(rows.map((shown) => shown.account)).toEqual([
            'ada@example.com',
            'ada.l@acme.example',
            'ada@example.com · Waiting to send',
            'ada@example.com · Signed out',
        ]);
        expect(rows[1]).toMatchObject({ unreadLabel: '4', host: 'acme.example.com' });
        expect(rows[1]!.label).toContain('4 unread');
    });

    it("finds each logo in its workspace's folder, else none (the letter tile)", () => {
        expect(rows[0]!.logoPath).toBe(`/docs/socio/${W1}/logo-0123456789abcdef.png`);
        expect(rows[1]!.logoPath).toBeNull();
    });

    it('leaves the account out where the phone has no person for it', () => {
        const [shown] = workspaceSheetRows(
            [row('w-1', 'Ingenio', 'i.example.com', { personEmail: null })],
            'w-1',
            '/d',
        );
        expect(shown!.account).toBeNull();
    });
});

describe('the lines under the settings', () => {
    it('says who is signed in to the open workspace and their role', () => {
        expect(signedInLine('Ada L.', 'Member')).toBe('Signed in as Ada L. · Member');
        expect(signedInLine('ada@example.com', null)).toBe('Signed in as ada@example.com');
        expect(signedInLine(null, 'Admin')).toBe('Signed in · Admin');
        expect(signedInLine(null, null)).toBeNull();
        expect(signOutLabel('Ingenio')).toBe('Sign out of Ingenio');
    });

    it("says where notifications stand, and what a tap does: ask while undecided, else the phone's Settings", () => {
        expect(notificationsRow('available', 'granted')).toEqual({ value: 'On', tap: 'settings' });
        expect(notificationsRow('available', 'denied')).toEqual({ value: 'Off', tap: 'settings' });
        expect(notificationsRow('available', 'undetermined')).toEqual({ value: 'Turn on', tap: 'ask' });
        expect(notificationsRow('unknown', null)).toEqual({ value: '', tap: 'settings' });
        expect(notificationsRow('build', 'granted')).toBeNull();
    });

    const lock = (more: Partial<AppLockSettings>): AppLockSettings => ({
        required: [],
        chosen: false,
        method: 'face-id',
        ...more,
    });

    it('words App lock by what the phone has, fixed while a workspace requires it', () => {
        expect(appLockLine(lock({ chosen: true }), 'ios')).toEqual({
            subtitle: 'Face ID when Factory opens',
            on: true,
            disabled: false,
        });
        expect(appLockLine(lock({ method: 'passcode' }), 'android').subtitle).toBe(
            'Your screen lock when Factory opens',
        );
        expect(appLockLine(lock({ required: [{ id: 'w-1', name: 'Ingenio' }] }), 'ios')).toEqual({
            subtitle: 'Face ID when Factory opens. Required by Ingenio.',
            on: true,
            disabled: true,
        });
        expect(appLockLine(lock({ method: 'none', chosen: true }), 'ios')).toEqual({
            subtitle: 'Set up Face ID, Touch ID or a passcode on this iPhone first.',
            on: false,
            disabled: true,
        });
        expect(appLockLine(lock({ method: 'unknown' }), 'ios').disabled).toBe(true);
    });
});

describe("the workspaces' tiles", () => {
    it('tell the workspaces apart, the same in the bar and the sheet (board U1)', () => {
        expect(workspaceTile('Ingenio')).toBe(WORKSPACE_TILE);
        expect(new Set(['Ingenio', 'Acme Labs', 'Northwind'].map((name) => workspaceTile(name).from)).size).toBe(3);
    });
});

describe("the fixture build's workspaces", () => {
    it('has the open one first and checked, as the board draws them', () => {
        const fixture = fixtureWorkspaces();
        expect(fixture.rows.map((shown) => shown.open)).toEqual([true, false, false]);
        expect(fixture.openName).toBe('Ingenio');
    });
});
