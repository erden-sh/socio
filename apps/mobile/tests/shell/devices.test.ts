import { describe, expect, it } from 'vitest';

import type { DeviceSummary } from '@socio/shared/device-sign-in';

import { actionButton, deviceRows, endedLine, endQuestion, lastSeenLine } from '../../src/shell/devices';
import { en } from '../helpers/words';

// My devices' rows and questions (src/shell/devices.ts) in en-US words: the web's Devices card's
// line and buttons, this phone first and only signing out, and the confirm sheet's words.

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MIN = 60_000;
const DAY = 86_400_000;

const device = (over: Partial<DeviceSummary>): DeviceSummary => ({
    id: 'dev-1',
    label: 'Ada’s Pixel',
    platform: 'android',
    variant: 'production',
    state: 'active',
    signInMethod: 'password',
    createdAt: new Date(Date.UTC(2026, 9, 2, 12)).toISOString(),
    lastSeenAt: new Date(NOW - 25 * MIN).toISOString(),
    current: false,
    ...over,
});

const line = (row: { details: readonly Parameters<typeof en>[0][] }) => row.details.map((part) => en(part)).join(' · ');

describe('the device rows', () => {
    it('put this phone first, marked, with Sign out alone', () => {
        const rows = deviceRows(
            [device({ id: 'other' }), device({ id: 'mine', label: 'Ada’s iPhone', platform: 'ios', current: true })],
            NOW,
        );
        expect(rows.map((row) => [row.id, row.current, row.actions])).toEqual([
            ['mine', true, ['sign-out']],
            ['other', false, ['sign-out', 'erase']],
        ]);
    });

    it('say platform, how it signed in, last seen and since, as the web does', () => {
        const [row] = deviceRows([device({})], NOW);
        expect(line(row!)).toBe('Android · by Password · last seen 25 min ago · since Oct 2');
        const [google] = deviceRows([device({ platform: 'ios', signInMethod: 'provider:google-native' })], NOW);
        expect(line(google!)).toBe('iPhone or iPad · by Google (app) · last seen 25 min ago · since Oct 2');
        const [link] = deviceRows([device({ platform: null, signInMethod: 'link:email', lastSeenAt: null })], NOW);
        expect(line(link!)).toBe('by Emailed sign-in link · since Oct 2');
    });

    it('give a signed-out or erasing device no buttons', () => {
        const rows = deviceRows(
            [
                device({ id: 'a', state: 'revoked', signInMethod: null }),
                device({ id: 'b', state: 'revoked_and_erase', signInMethod: null }),
                // Signed out normally: the row stays `active`, with no live session.
                device({ id: 'c', state: 'active', signInMethod: null }),
            ],
            NOW,
        );
        expect(rows.map((row) => row.actions)).toEqual([[], [], []]);
        expect(line(rows[0]!)).toContain('Signed out');
        expect(line(rows[1]!)).toContain('Signed out; erase requested');
        expect(line(rows[2]!)).toContain('Signed out');
    });

    it('say last seen by the web’s steps', () => {
        expect(en(lastSeenLine(NOW - 2 * MIN, NOW))).toBe('last seen now');
        expect(en(lastSeenLine(NOW - 3 * 3_600_000, NOW))).toBe('last seen 3 h ago');
        expect(en(lastSeenLine(NOW - 1.5 * DAY, NOW))).toBe('last seen yesterday');
        expect(en(lastSeenLine(NOW - 5 * DAY, NOW))).toBe('last seen 5 days ago');
        expect(en(lastSeenLine(NOW - 21 * DAY, NOW))).toBe('last seen 3 weeks ago');
        expect(en(lastSeenLine(Date.UTC(2025, 5, 1, 12), NOW))).toBe('last seen Jun 1, 2025');
    });

    it('name each button for screen readers with the device', () => {
        expect(en(actionButton('sign-out', 'Pixel').label)).toBe('Sign out this device');
        expect(en(actionButton('erase', 'Pixel').a11y)).toBe('Sign out and erase Pixel');
    });
});

describe('the confirm sheet', () => {
    it('asks with the web’s words for another device', () => {
        const out = endQuestion({ kind: 'device', id: 'x', label: 'Pixel', erase: false }, 0);
        expect([en(out.title), en(out.confirm), en(out.cancel)]).toEqual(['Sign out Pixel?', 'Sign out', 'Cancel']);
        expect(en(out.body)).toMatch(/^Pixel is signed out; what it keeps/);
        const erase = endQuestion({ kind: 'device', id: 'x', label: 'Pixel', erase: true }, 0);
        expect([en(erase.title), en(erase.confirm)]).toEqual(['Sign out and erase Pixel?', 'Sign out and erase']);
    });

    it('says what this phone loses, unsent items counted, when it signs itself out', () => {
        const ending = { kind: 'this-device', label: 'iPhone' } as const;
        expect(en(endQuestion(ending, 0).body)).toBe(
            'This phone is signed out and deletes everything it keeps from this workspace.',
        );
        expect(en(endQuestion(ending, 2).body)).toMatch(/including 2 unsent items\.$/);
        expect(en(endQuestion(ending, 1).body)).toMatch(/including 1 unsent item\.$/);
        expect(en(endQuestion(ending, null).body)).toMatch(/including anything not sent yet\.$/);
    });

    it('asks before signing out everywhere', () => {
        const out = endQuestion({ kind: 'everywhere' }, 3);
        expect([en(out.title), en(out.confirm)]).toEqual(['Sign out everywhere?', 'Sign out everywhere']);
        expect(en(out.body)).toMatch(/^Every device and browser .* including 3 unsent items\.$/);
    });

    it('says what was done, as the web’s toast', () => {
        expect(en(endedLine('Pixel', false))).toBe('Pixel signed out');
        expect(en(endedLine('Pixel', true))).toBe('Pixel signed out; it erases its copy');
    });
});
