import { describe, expect, it } from 'vitest';

import type { DeactivationImpact, RosterPerson } from '@socio/shared/auth';

import {
    actionButton,
    adminDeviceRows,
    canInvite,
    deactivateIntro,
    deviceQuestion,
    devicesEditable,
    expiredLine,
    impactRefusal,
    impactView,
    lastActiveLine,
    linkFor,
    ownerLock,
    peopleNotice,
    personActions,
    personRows,
    reactivateQuestion,
    signOutQuestion,
} from '../../src/shell/people';
import { en } from '../helpers/words';

// An admin's People rules and words (src/shell/people.ts) in en-US: who may do what, as the web's
// menus and the server's checks; the list's order and search; the questions; the outcomes, by code
// in the web's words, never the server's text.

const NOW = Date.parse('2026-12-23T12:00:00.000Z');

const person = (over: Partial<RosterPerson> = {}): RosterPerson => ({
    id: 'acc-bob',
    userId: 'bob',
    name: 'Bob Builder',
    email: 'bob@example.com',
    emailVerified: true,
    role: 'member',
    adminByRule: false,
    password: true,
    passkeys: 0,
    providers: [],
    signInLinkVia: null,
    deactivated: false,
    owner: false,
    createdAt: '2026-01-02T00:00:00.000Z',
    status: 'active',
    lastActiveAt: '2026-12-23T11:00:00.000Z',
    sessions: 2,
    invite: null,
    reach: null,
    ...over,
});

const ME = 'ada';

describe('who may do what', () => {
    it('an active person: password link, sign out everywhere, deactivate', () => {
        expect(personActions(person(), ME)).toEqual(['password-link', 'sign-out', 'deactivate']);
    });
    it('the sign-in link only when it can reach them', () => {
        expect(personActions(person({ signInLinkVia: 'email' }), ME)).toContain('sign-in-link');
        expect(en(actionButton('sign-in-link', person({ signInLinkVia: 'telegram' })).label)).toBe(
            'Send sign-in link via Telegram',
        );
    });
    it('a deactivated person: only reactivate', () => {
        expect(personActions(person({ status: 'deactivated', deactivated: true, signInLinkVia: 'email' }), ME)).toEqual(
            ['reactivate'],
        );
    });
    it('the owner’s account, to another admin: only the sign-in link, read-only devices', () => {
        const owner = person({ owner: true, userId: 'olga', signInLinkVia: 'email', role: 'admin' });
        expect(ownerLock(owner, ME)).toBe('others');
        expect(personActions(owner, ME)).toEqual(['sign-in-link']);
        expect(personActions({ ...owner, status: 'deactivated' }, ME)).toEqual([]);
        expect(devicesEditable(owner, ME)).toBe(false);
    });
    it('my own account as the owner: no deactivate, sign-out on My devices', () => {
        const me = person({ owner: true, userId: ME, role: 'admin' });
        expect(ownerLock(me, ME)).toBe('self');
        expect(personActions(me, ME)).toEqual(['password-link']);
        expect(devicesEditable(me, ME)).toBe(false);
    });
    it('my own account as an admin who isn’t the owner: deactivate stays, as on the web', () => {
        expect(personActions(person({ userId: ME, role: 'admin' }), ME)).toEqual(['password-link', 'deactivate']);
    });
    it('an invite: its password link is the resend', () => {
        expect(
            personActions(
                person({ status: 'invited', invite: { expiresAt: '2026-12-01T00:00:00Z', expired: true } }),
                ME,
            ),
        ).toEqual(['password-link', 'sign-out', 'deactivate']);
    });
});

describe('the list', () => {
    it('active by name, then invited, then deactivated; searches name and email', () => {
        const list = [
            person({ id: 'c', name: 'Cleo', status: 'deactivated' }),
            person({ id: 'i', name: 'Ivy', status: 'invited', lastActiveAt: null }),
            person({ id: 'b', name: 'Bob' }),
            person({ id: 'a', name: 'Alice', email: 'alice@example.com' }),
        ];
        expect(personRows(list, '', NOW).map((row) => row.id)).toEqual(['a', 'b', 'i', 'c']);
        expect(personRows(list, 'ALICE@', NOW).map((row) => row.id)).toEqual(['a']);
        const rows = personRows(list, '', NOW);
        expect(rows.map((row) => row.details.map(en).join(' · '))).toEqual([
            'Member · Active · 1 h ago · 2 devices',
            'Member · Active · 1 h ago · 2 devices',
            'Member · Invited',
            'Member · Deactivated · 1 h ago',
        ]);
        expect(rows[3]!.dimmed).toBe(true);
    });
    it('says the expired invites', () => {
        expect(expiredLine([person()])).toBeNull();
        expect(en(expiredLine([person({ status: 'invited', invite: { expiresAt: 'x', expired: true } })])!)).toBe(
            '1 invite expired without being used. Make a new password link to send:',
        );
    });
    it('says last active as the web does', () => {
        expect(en(lastActiveLine(null, NOW))).toBe('Never');
        expect(en(lastActiveLine('2026-12-23T11:55:00Z', NOW))).toBe('Now');
        expect(en(lastActiveLine('2026-12-22T11:00:00Z', NOW))).toBe('Yesterday');
    });
});

describe('the questions', () => {
    it('sign out everywhere asks, saying what ends', () => {
        const question = signOutQuestion(person());
        expect(en(question.title)).toBe('Sign Bob Builder out everywhere?');
        expect(en(question.body[0]!)).toBe(
            'Every browser and device signed in as Bob is signed out now, phones with the Socio app included. They can sign in again.',
        );
        expect(en(question.confirm)).toBe('Sign out everywhere');
    });
    it('reactivate and the devices ask in the web’s words', () => {
        expect(en(reactivateQuestion(person()).title)).toBe('Reactivate Bob Builder?');
        expect(en(deviceQuestion('Pixel', true).body[0]!)).toMatch(
            /^Pixel is signed out, and the next time it connects/,
        );
        expect(en(deviceQuestion('Pixel', true).body[0]!)).toMatch(/They can sign in on it again\.$/);
        expect(en(deviceQuestion('Pixel', false).confirm)).toBe('Sign out');
    });
    it('deactivate says what it does, and more when it is me', () => {
        expect(deactivateIntro(person(), false).body.map(en)).toEqual([
            'Bob can’t sign in any more. Their chats, pages and files stay, named after them. You can reactivate them later; what ends below stays ended.',
        ]);
        expect(deactivateIntro(person(), true).body.map(en)[1]).toBe('This is you: this phone is signed out too.');
        expect(en(deactivateIntro(person(), false).confirm)).toBe('Deactivate Bob');
    });
});

const impact = (over: Partial<DeactivationImpact> = {}): DeactivationImpact => ({
    accountId: 'acc-bob',
    name: 'Bob Builder',
    refusal: null,
    deactivated: false,
    sessions: 0,
    keys: [],
    connectedAgents: 0,
    socioGrants: 0,
    appSessions: 0,
    pluginAccess: 0,
    scheduledTasks: 0,
    jobRuns: 0,
    subscriptionConnections: 0,
    mcpConnections: 0,
    rooms: { handedOver: 0, archived: 0 },
    appsOwned: 0,
    owned: {},
    ...over,
});

describe('the impact preview', () => {
    it('nothing else ends', () => {
        expect(en(impactView(impact(), person()).nothingElse!)).toBe('Nothing else they have ends.');
    });
    it('lists what ends and what stays theirs', () => {
        const view = impactView(
            impact({
                sessions: 2,
                scheduledTasks: 1,
                rooms: { handedOver: 1, archived: 0 },
                owned: { apps: 2 },
                keys: [
                    {
                        keyId: 'k',
                        name: 'ci',
                        hint: '',
                        accountId: 'sa',
                        account: 'Robot',
                        lastUsedAt: null,
                        expiresAt: 0,
                        lastLiveKey: true,
                    },
                ],
            }),
            person(),
        );
        expect(view.ends.map((line) => `${en(line.what)}: ${en(line.outcome)}`)).toEqual([
            'Sessions on 2 devices: signed out now',
            '1 scheduled task: paused, kept',
            '1 room where Bob is the last admin: handed to its earliest member',
        ]);
        expect(en(view.keysTitle!)).toBe('1 service key stops working.');
        expect(view.keys).toEqual([{ name: 'Robot / ci', note: expect.anything() }]);
        expect(en(view.keys[0]!.note)).toBe('Robot’s only key: Robot stops');
        expect(view.owned.map((line) => en(line.outcome))).toEqual(['kept, still theirs']);
        expect(en(view.ownedNote!)).toMatch(/on the web\.$/);
        expect(view.nothingElse).toBeNull();
    });
    it('words the refusal by what it means, never the server’s text', () => {
        expect(en(impactRefusal('Keep at least one admin.'))).toBe('Keep at least one admin.');
        expect(
            en(impactRefusal('The workspace owner stays an active admin. Make another admin the owner first.')),
        ).toBe('The workspace owner stays an active admin. Make another admin the owner first.');
        expect(en(impactRefusal('Something <b>else</b>'))).toBe('Could not deactivate the account.');
        expect(impactView(impact({ refusal: 'Keep at least one admin.' }), person()).nothingElse).toBeNull();
    });
});

describe('outcomes', () => {
    const bob = person({ signInLinkVia: 'email' });
    it('says the web’s toasts', () => {
        expect(en(peopleNotice({ kind: 'deactivate', id: 'x' }, { outcome: 'done', body: {} }, bob)!)).toBe(
            'Bob Builder deactivated',
        );
        expect(en(peopleNotice({ kind: 'sign-out', id: 'x' }, { outcome: 'done', body: {} }, bob)!)).toBe(
            'Bob Builder is signed out everywhere',
        );
        expect(en(peopleNotice({ kind: 'sign-in-link', id: 'x' }, { outcome: 'done', body: {} }, bob)!)).toBe(
            'Sign-in link sent to Bob Builder by email',
        );
        expect(
            en(
                peopleNotice(
                    { kind: 'end-device', id: 'x', deviceId: 'd', erase: true },
                    { outcome: 'done', body: {} },
                    bob,
                    'Pixel',
                )!,
            ),
        ).toBe('Pixel signed out; it erases its copy');
        expect(peopleNotice({ kind: 'password-link', id: 'x' }, { outcome: 'done', body: {} }, bob)).toBeNull();
    });
    it('offline, no answer, refusals by code and by status', () => {
        const write = { kind: 'deactivate', id: 'x' } as const;
        expect(en(peopleNotice(write, { outcome: 'offline' }, bob)!)).toBe('Needs a connection');
        expect(en(peopleNotice(write, { outcome: 'no-answer' }, bob)!)).toMatch(/^No answer came/);
        expect(en(peopleNotice(write, { outcome: 'refused', status: 403, code: 'auth.owner_only' }, bob)!)).toMatch(
            /^This is the workspace owner’s account/,
        );
        expect(en(peopleNotice(write, { outcome: 'refused', status: 403, code: null }, bob)!)).toBe(
            'Only an admin can change this.',
        );
        expect(en(peopleNotice(write, { outcome: 'refused', status: 400, code: 'auth.keep_one_admin' }, bob)!)).toBe(
            'Keep at least one admin.',
        );
        expect(en(peopleNotice(write, { outcome: 'refused', status: 400, code: 'something.new' }, bob)!)).toBe(
            'Could not deactivate the account.',
        );
        expect(
            en(
                peopleNotice(
                    { kind: 'sign-in-link', id: 'x' },
                    { outcome: 'refused', status: 429, code: 'auth.person_link_rate_limited' },
                    bob,
                )!,
            ),
        ).toBe('Several links went to this person in the last 15 minutes. Try again later.');
        expect(peopleNotice(write, { outcome: 'busy' }, bob)).toBeNull();
    });
});

describe('invite', () => {
    it('needs a name and an email', () => {
        expect(canInvite(' ', 'a@example.com', false)).toBe(false);
        expect(canInvite('Ada', 'a@example.com', true)).toBe(false);
        expect(canInvite('Ada', 'a@example.com', false)).toBe(true);
    });
    it('says whose link it is', () => {
        expect(
            en(linkFor({ url: 'u', expiresAt: '2026-12-30T00:00:00Z', emailed: false, email: 'ada@example.com' })),
        ).toMatch(/^Password link for ada@example\.com \(one use, until /);
    });
});

describe('a person’s devices, as an admin sees them', () => {
    const device = (over: Record<string, unknown>) =>
        ({
            id: 'p',
            label: 'Pixel',
            platform: 'android',
            variant: 'production',
            state: 'active',
            signInMethod: 'password',
            createdAt: '2026-10-02T12:00:00.000Z',
            lastSeenAt: null,
            current: false,
            ...over,
        }) as never;
    it('an active device has both, with or without a live session (signed out everywhere, expired)', () => {
        expect(adminDeviceRows([device({})], true, NOW)[0]!.actions).toEqual(['sign-out', 'erase']);
        const signedOut = adminDeviceRows([device({ signInMethod: null })], true, NOW)[0]!;
        expect(signedOut.actions).toEqual(['sign-out', 'erase']);
        expect(signedOut.details.map(en)).toContain('Signed out');
    });
    it('a revoked or erasing device has none, and none at all when not editable', () => {
        expect(adminDeviceRows([device({ state: 'revoked', signInMethod: null })], true, NOW)[0]!.actions).toEqual([]);
        expect(
            adminDeviceRows([device({ state: 'revoked_and_erase', signInMethod: null })], true, NOW)[0]!.actions,
        ).toEqual([]);
        expect(adminDeviceRows([device({})], false, NOW)[0]!.actions).toEqual([]);
    });
});
