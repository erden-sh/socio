import {
    ASSET_KINDS,
    type DeactivationImpact,
    type PasswordLink,
    type RosterPerson,
    type SignInLinkVia,
} from '@socio/shared/auth';
import type { DeviceSummary } from '@socio/shared/device-sign-in';
import { compareText } from '@socio/shared/locale';

import { settings, type Words } from '../i18n/words';
import type { PeopleWrite } from '../net/people';
import type { PeopleOutcome } from '../sync/people-admin';

import { type DeviceAction, deviceDetails, type DeviceRow } from './devices';

// A workspace admin's People on the phone (Settings → People, the web's PeopleList.tsx,
// PersonPage.route.tsx, InviteDialog.tsx, DeactivateDialog.tsx and DevicesCard.tsx with an
// account), in the web's words: `settings.people`, `settings.person`, `settings.person-dialogs`,
// `settings.devices`, `settings`, and `errors.auth` and `errors.access` by a refusal's code. What
// the web has no words for (Sign out everywhere's question, which the web asks none; offline; no
// answer; a few notes) is `app.settings`' `people.*`. Names, emails and device labels are data.
// Who may do what follows the web's menus, which follow the server's checks
// (src/server/auth/better-auth.ts): only admins see any of it (`requireAdmin`); the workspace
// owner's account is changed only by the owner (`target(c, true)`, `auth.owner_only`); the owner
// never deactivates themselves, nor does anyone the last active admin (`deactivationRefusal`).
// No React Native, so tests/shell runs it under Node.

const PEOPLE = 'settings.people';
const PERSON = 'settings.person';
const DIALOGS = 'settings.person-dialogs';
const DEVICES = 'settings.devices';

const line = (ns: string, key: string, values?: Words['values']): Words =>
    values === undefined ? { key: `${ns}:${key}` } : { key: `${ns}:${key}`, values };
const people = (key: string, values?: Words['values']) => line(PEOPLE, key, values);
const dialogs = (key: string, values?: Words['values']) => line(DIALOGS, key, values);
const app = (key: string, values?: Words['values']) => settings(`people.${key}`, values);

/** The Settings row (an admin's only) and the pages' fixed words. */
export const PEOPLE_PAGE = {
    section: line('settings', 'groups.workspace.title'),
    row: line('settings', 'sections.people'),
    rowNote: people('section.description'),
    title: people('section.title'),
    list: people('list.label'),
    invite: people('section.invite'),
    loading: people('list.loading'),
    empty: people('list.empty'),
    noMatch: people('list.noMatch'),
    search: people('list.search'),
    loadFailed: people('section.loadFailed'),
    tryAgain: line(PERSON, 'page.tryAgain'),
    notFound: line(PERSON, 'page.notFound'),
    notAdmin: line('errors.access', 'admin_only'),
    actions: app('actions'),
    cancel: line(PERSON, 'cancel'),
    devices: line(DEVICES, 'title'),
    devicesIntro: line(DEVICES, 'intro', { context: 'admin' }),
    devicesEmpty: line(DEVICES, 'empty', { context: 'admin' }),
    devicesFailed: line(DEVICES, 'loadFailed'),
    devicesStale: app('devices-stale'),
    selfNote: app('self-note'),
    myDevices: settings('devices.title'),
} as const;

/** Where a person is (the web's `stateOf`): an invite past its date is `invite-expired`. */
export type PersonState = 'active' | 'invited' | 'invite-expired' | 'deactivated';
export const stateOf = (person: RosterPerson): PersonState =>
    person.status === 'invited' && person.invite?.expired === true ? 'invite-expired' : person.status;

export const stateLabel = (person: RosterPerson): Words => people(`state.${stateOf(person)}`);
export const roleLabel = (role: RosterPerson['role']): Words =>
    people(`roles.${role === 'admin' ? 'admin' : 'member'}`);
export const OWNER_BADGE = people('owner.badge');

/** "Ben Admin" is Ben (the web's `firstName`). */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** Active by name, then invited, then deactivated (the web's `byStatusThenName`). */
const ORDER: Record<RosterPerson['status'], number> = { active: 0, invited: 1, deactivated: 2 };
export const byStatusThenName = (a: RosterPerson, b: RosterPerson) =>
    ORDER[a.status] - ORDER[b.status] || compareText(a.name, b.name);

/** The web's search: the words in the name or the email, any case. */
export function matches(person: RosterPerson, query: string): boolean {
    const words = query.trim().toLowerCase();
    return words === '' || `${person.name} ${person.email}`.toLowerCase().includes(words);
}

export const ACTIVE_NOW_MS = 10 * 60_000;

/** "Now", "25 min ago", "Yesterday", "Oct 2": the web's `lastActive`; "Never" with none. */
export function lastActiveLine(at: string | null, now: number): Words {
    const ms0 = at === null ? Number.NaN : Date.parse(at);
    if (!Number.isFinite(ms0)) {
        return people('lastActive.never');
    }
    const ms = Math.max(0, now - ms0);
    if (ms < ACTIVE_NOW_MS) {
        return people('lastActive.now');
    }
    if (ms < 3_600_000) {
        return people('lastActive.minutes', { count: Math.round(ms / 60_000) });
    }
    if (ms < 86_400_000) {
        return people('lastActive.hours', { count: Math.round(ms / 3_600_000) });
    }
    const days = Math.floor(ms / 86_400_000);
    if (days === 1) {
        return people('lastActive.yesterday');
    }
    if (days < 14) {
        return people('lastActive.days', { count: days });
    }
    if (days < 35) {
        return people('lastActive.weeks', { count: Math.floor(days / 7) });
    }
    return new Date(ms0).getFullYear() === new Date(now).getFullYear()
        ? people('lastActive.date', { at: ms0 })
        : people('lastActive.dateYear', { at: ms0 });
}

/**
 * The workspace owner's protection (the web's `ownerLock`, CB-390): `others`, the owner's account
 * seen by another admin, which only the owner changes; `self`, my own account as the owner, which
 * stays an active admin. `me` is the signed-in app user id.
 */
export type OwnerLock = 'others' | 'self';
export function ownerLock(person: Pick<RosterPerson, 'owner' | 'userId'>, me: string): OwnerLock | undefined {
    if (person.owner !== true) {
        return undefined;
    }
    return person.userId !== '' && person.userId === me ? 'self' : 'others';
}
export const ownerLockLine = (lock: OwnerLock): Words => people(`ownerLock.${lock}`);

/** The actions a person's page offers, in its order. */
export type PersonAction = 'password-link' | 'sign-in-link' | 'sign-out' | 'deactivate' | 'reactivate';

/**
 * What an admin may do to `person`, as the web's row menu and person page offer it: a
 * deactivated person only Reactivate; anyone else a password link (the invite's resend), the
 * sign-in link when it can reach them (`signInLinkVia`), Sign out everywhere and Deactivate. The
 * owner's account to another admin keeps only the sign-in link (the server checks no owner rule
 * there); the owner's own has no Deactivate. My own account signs out on My devices instead
 * (`self`), which wipes this phone's copy as a sign-out does.
 */
export function personActions(person: RosterPerson, me: string): readonly PersonAction[] {
    const lock = ownerLock(person, me);
    const locked = lock === 'others';
    if (person.status === 'deactivated') {
        return locked ? [] : ['reactivate'];
    }
    const self = person.userId !== '' && person.userId === me;
    const actions: PersonAction[] = [];
    if (!locked) {
        actions.push('password-link');
    }
    if (signInVia(person) !== null) {
        actions.push('sign-in-link');
    }
    if (!locked && !self) {
        actions.push('sign-out');
    }
    if (lock === undefined) {
        actions.push('deactivate');
    }
    return actions;
}

/** Whether my own account's page points at My devices (the person page's note). */
export const isSelf = (person: RosterPerson, me: string) => person.userId !== '' && person.userId === me;

/** Whether an admin may sign a person's devices out (the web's DevicesCard `locked`, and never my own here). */
export const devicesEditable = (person: RosterPerson, me: string) =>
    ownerLock(person, me) !== 'others' && !isSelf(person, me) && person.status !== 'deactivated';

/**
 * A person's devices as an admin sees them (the web's DevicesCard with an account): in the
 * server's order, each `active` one with Sign out and Sign out and erase, whether or not a session
 * is live, as the web offers them. A device signed out everywhere, or whose session expired, stays
 * `active` with no session (the server's `endDevicesNow`, src/server/auth/better-auth.ts): it
 * keeps both, so a lost phone signed out first can still be erased. A revoked or erasing one has
 * none. None at all while `editable` is false (the owner's account to another admin, my own).
 */
export function adminDeviceRows(list: readonly DeviceSummary[], editable: boolean, now: number): readonly DeviceRow[] {
    return list.map((device) => ({
        id: device.id,
        label: device.label,
        current: false,
        details: deviceDetails(device, now),
        actions:
            editable && device.state === 'active'
                ? (['sign-out', 'erase'] as const satisfies readonly DeviceAction[])
                : [],
        testID: `device-${device.id}`,
    }));
}

const signInVia = (person: RosterPerson): SignInLinkVia | null =>
    person.status === 'deactivated' ? null : person.signInLinkVia;

/** A person action's button: its words and its name for screen readers. */
export function actionButton(action: PersonAction, person: RosterPerson): { label: Words; destructive: boolean } {
    switch (action) {
        case 'password-link':
            return { label: people('actions.passwordLink'), destructive: false };
        case 'sign-in-link':
            return {
                label: people('signInLink.action', { context: signInVia(person) ?? 'email' }),
                destructive: false,
            };
        case 'sign-out':
            return { label: people('actions.signOutEverywhere'), destructive: true };
        case 'deactivate':
            return { label: dialogs('deactivate.confirm', { first: firstName(person.name) }), destructive: true };
        case 'reactivate':
            return { label: dialogs('reactivate.confirm', { first: firstName(person.name) }), destructive: false };
    }
}

/** A row in the list: name, email, and one line of role · state · last active. */
export interface PersonRow {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly owner: boolean;
    readonly dimmed: boolean;
    readonly details: readonly Words[];
    readonly testID: string;
}

export function personDetails(person: RosterPerson, now: number): readonly Words[] {
    const parts: Words[] = [roleLabel(person.role), stateLabel(person)];
    if (person.status !== 'invited') {
        parts.push(lastActiveLine(person.lastActiveAt, now));
    }
    if (person.status === 'active' && person.sessions > 0) {
        parts.push(people('devices', { count: person.sessions }));
    }
    return parts;
}

export function personRows(list: readonly RosterPerson[], query: string, now: number): readonly PersonRow[] {
    return [...list]
        .sort(byStatusThenName)
        .filter((person) => matches(person, query))
        .map((person) => ({
            id: person.id,
            name: person.name,
            email: person.email,
            owner: person.owner === true,
            dimmed: person.status === 'deactivated',
            details: personDetails(person, now),
            testID: `person-${person.id}`,
        }));
}

/** The expired invites' callout (the web's `list.expired`), or null with none. */
export function expiredLine(list: readonly RosterPerson[]): Words | null {
    const count = list.filter((person) => stateOf(person) === 'invite-expired').length;
    return count === 0 ? null : people('list.expired', { count });
}

// ── Questions ─────────────────────────────────────────────────────────────────────────────────

export interface Question {
    readonly title: Words;
    readonly body: readonly Words[];
    readonly confirm: Words;
    readonly destructive: boolean;
    readonly testID: string;
}

/** Sign out everywhere: the web asks nothing; the phone asks, as My devices does. */
export const signOutQuestion = (person: RosterPerson): Question => ({
    title: app('sign-out-title', { name: person.name }),
    body: [app('sign-out-body', { first: firstName(person.name) })],
    confirm: people('actions.signOutEverywhere'),
    destructive: true,
    testID: 'person-sign-out-sheet',
});

/** Reactivate, in the web's words. */
export const reactivateQuestion = (person: RosterPerson): Question => ({
    title: dialogs('reactivate.title', { name: person.name }),
    body: [dialogs('reactivate.description', { first: firstName(person.name) })],
    confirm: dialogs('reactivate.confirm', { first: firstName(person.name) }),
    destructive: false,
    testID: 'person-reactivate-sheet',
});

/** A device's sign-out or erase, in the web's admin words. */
export const deviceQuestion = (label: string, erase: boolean): Question =>
    erase
        ? {
              title: line(DEVICES, 'erase.title', { device: label }),
              body: [line(DEVICES, 'erase.body', { context: 'admin', device: label })],
              confirm: line(DEVICES, 'erase.action'),
              destructive: true,
              testID: 'person-device-erase-sheet',
          }
        : {
              title: line(DEVICES, 'signOut.title', { device: label }),
              body: [line(DEVICES, 'signOut.body', { context: 'admin', device: label })],
              confirm: line(DEVICES, 'signOut.action'),
              destructive: true,
              testID: 'person-device-sign-out-sheet',
          };

/** The deactivate question's fixed lines: title, what it does, and mine when it is me. */
export function deactivateIntro(person: RosterPerson, self: boolean) {
    const first = firstName(person.name);
    return {
        title: dialogs('deactivate.title', { name: person.name }),
        body: [dialogs('deactivate.description', { first }), ...(self ? [app('deactivate-self')] : [])],
        confirm: dialogs('deactivate.confirm', { first }),
        loading: PEOPLE_PAGE.loading,
        failed: dialogs('deactivate.impactFailed'),
    } as const;
}

/** One line of the preview: what, and what happens to it. */
export interface ImpactLine {
    readonly what: Words;
    readonly outcome: Words;
}

/** The impact preview, as the web's DeactivateDialog shows it; Transfer stays on the web. */
export interface ImpactView {
    /** Why the server would refuse it (the last admin, the owner), in our words; null when it wouldn't. */
    readonly refusal: Words | null;
    readonly keysTitle: Words | null;
    readonly keys: readonly { readonly name: string; readonly note: Words }[];
    readonly ends: readonly ImpactLine[];
    readonly endsTitle: Words;
    readonly owned: readonly ImpactLine[];
    readonly ownedTitle: Words;
    readonly ownedNote: Words | null;
    readonly nothingElse: Words | null;
}

const END_KEYS = [
    ['sessions', 'signedOut'],
    ['connectedAgents', 'disconnected'],
    ['socioGrants', 'revoked'],
    ['appSessions', 'ended'],
    ['pluginAccess', 'ended'],
    ['scheduledTasks', 'paused'],
    ['jobRuns', 'stopped'],
    ['subscriptionConnections', 'disconnected'],
    ['mcpConnections', 'disconnected'],
] as const;

/**
 * The preview's refusal, which carries the server's sentence alone (no code): read back to its code
 * as the web's `blockerOf` reads its blockers, never shown as the server wrote it.
 */
export function impactRefusal(text: string): Words {
    if (/keep at least one admin/i.test(text)) {
        return line('errors.auth', 'keep_one_admin');
    }
    if (/owner stays an active admin/i.test(text)) {
        return line('errors.auth', 'owner_stays_admin');
    }
    return people('actions.deactivateFailed');
}

export function impactView(impact: DeactivationImpact, person: RosterPerson): ImpactView {
    const first = firstName(person.name);
    const ends: ImpactLine[] = [];
    for (const [field, outcome] of END_KEYS) {
        const count = impact[field];
        if (count > 0) {
            ends.push({
                what: dialogs(`deactivate.ends.${field}`, { count }),
                outcome: dialogs(`deactivate.outcomes.${outcome}`),
            });
        }
    }
    if (impact.rooms.handedOver > 0) {
        ends.push({
            what: dialogs('deactivate.ends.roomsHandedOver', { count: impact.rooms.handedOver, first }),
            outcome: dialogs('deactivate.outcomes.handedOver'),
        });
    }
    if (impact.rooms.archived > 0) {
        ends.push({
            what: dialogs('deactivate.ends.roomsArchived', { count: impact.rooms.archived }),
            outcome: dialogs('deactivate.outcomes.archived'),
        });
    }
    const owned = ASSET_KINDS.filter((kind) => (impact.owned[kind] ?? 0) > 0).map((kind) => ({
        what: dialogs('deactivate.theyOwn', {
            what: line(PERSON, `assets.${kind}.count`, { count: impact.owned[kind]! }),
        }),
        outcome: dialogs('deactivate.kept'),
    }));
    const keys = impact.keys.map((key) => ({
        name: `${key.account} / ${key.name}`,
        note: key.lastLiveKey
            ? dialogs('deactivate.lastKey', { account: key.account })
            : dialogs('deactivate.otherKey', { account: key.account }),
    }));
    return {
        refusal: impact.refusal === null ? null : impactRefusal(impact.refusal),
        keysTitle: keys.length === 0 ? null : dialogs('deactivate.keysStop', { count: keys.length }),
        keys,
        ends,
        endsTitle: dialogs('deactivate.alsoEnds'),
        owned,
        ownedTitle: dialogs('deactivate.stays', { first }),
        ownedNote: owned.length === 0 ? null : app('transfer-on-web'),
        nothingElse:
            keys.length === 0 && ends.length === 0 && owned.length === 0 && impact.refusal === null
                ? dialogs('deactivate.nothingElse')
                : null,
    };
}

/** The keys' second line: who made them (the web's `keysMade`). */
export const keysMadeLine = (count: number, person: RosterPerson): Words =>
    dialogs('deactivate.keysMade', { count, first: firstName(person.name) });

// ── Invite ────────────────────────────────────────────────────────────────────────────────────

export const INVITE = {
    title: people('invite.title'),
    description: people('invite.description'),
    name: people('invite.name'),
    email: people('invite.email'),
    role: people('invite.role'),
    submit: people('invite.submit'),
    cancel: people('invite.cancel'),
    done: people('invite.done'),
} as const;

/** The web's name limit (the server's `accountInput`: 1 to 80 characters). */
export const INVITE_NAME_MAX = 80;

/** Whether Invite may go: a name and an email typed (the server checks the rest). */
export const canInvite = (name: string, email: string, busy: boolean) =>
    !busy && name.trim() !== '' && email.trim() !== '';

/** A password link shown after an invite or a resend, and whose it is. */
export interface ShownLink extends PasswordLink {
    readonly email: string;
}

export const LINK = {
    title: people('passwordLink.title'),
    description: people('passwordLink.description'),
    copy: people('passwordLink.copy'),
    copied: people('passwordLink.copied'),
    share: app('share-link'),
    done: people('passwordLink.done'),
} as const;

/** "Password link for ada@example.com (one use, until …)". */
export const linkFor = (link: ShownLink): Words =>
    people('passwordLink.for', {
        email: link.email,
        until: Date.parse(link.expiresAt),
        ...(link.emailed ? { context: 'emailed' } : {}),
    });

// ── Outcomes ──────────────────────────────────────────────────────────────────────────────────

export const NEEDS_CONNECTION = app('needs-connection');
export const NO_ANSWER = app('no-answer');

/** The refusals' words by code: the web's (`errors.auth`, `errors.access`). */
const CODE_WORDS: Readonly<Record<string, Words>> = {
    'access.admin_only': line('errors.access', 'admin_only'),
    'auth.owner_only': line('errors.auth', 'owner_only'),
    'auth.account_not_found': line('errors.auth', 'account_not_found'),
    'auth.person_deactivated': line('errors.auth', 'person_deactivated'),
    'auth.keep_one_admin': line('errors.auth', 'keep_one_admin'),
    'auth.owner_stays_admin': line('errors.auth', 'owner_stays_admin'),
    'auth.sign_in_links_off': line('errors.auth', 'sign_in_links_off'),
    'auth.no_telegram': line('errors.auth', 'no_telegram'),
    'auth.mail_not_sent': line('errors.auth', 'mail_not_sent'),
    'auth.person_link_rate_limited': line('errors.auth', 'person_link_rate_limited'),
    'auth.account_invalid': line('errors.auth', 'account_invalid'),
    'auth.account_not_created': line('errors.auth', 'account_not_created'),
    'auth.device_not_found': line(DEVICES, 'signOutFailed'),
};

/** Each write's own "Could not …", the web's toast when the server's words aren't shown. */
const FAILED: Record<PeopleWrite['kind'], Words> = {
    invite: people('invite.failed'),
    'password-link': people('actions.passwordLinkFailed'),
    'sign-in-link': people('signInLink.failed'),
    'sign-out': people('actions.signOutFailed'),
    deactivate: people('actions.deactivateFailed'),
    reactivate: people('actions.reactivateFailed'),
    'end-device': line(DEVICES, 'signOutFailed'),
};

/** What a write's `done` says, the web's toast; null where the screen shows the answer instead. */
function doneWords(write: PeopleWrite, person: RosterPerson | null, deviceLabel: string | null): Words | null {
    const name = person?.name ?? '';
    switch (write.kind) {
        case 'invite':
            return people('invite.added', { name: write.name.trim() });
        case 'password-link':
            return null;
        case 'sign-in-link':
            return people('signInLink.sent', { context: signInVia(person!) ?? 'email', name });
        case 'sign-out':
            return people('actions.signedOut', { name });
        case 'deactivate':
            return people('actions.deactivated', { name });
        case 'reactivate':
            return people('actions.reactivated', { name });
        case 'end-device':
            return write.erase
                ? line(DEVICES, 'erase.done', { device: deviceLabel ?? '' })
                : line(DEVICES, 'signOut.done', { device: deviceLabel ?? '' });
    }
}

/** A write's outcome in words: the web's toast, or why not; null when it says nothing. */
export function peopleNotice(
    write: PeopleWrite,
    outcome: PeopleOutcome,
    person: RosterPerson | null,
    deviceLabel: string | null = null,
): Words | null {
    switch (outcome.outcome) {
        case 'done':
            return doneWords(write, person, deviceLabel);
        case 'offline':
            return NEEDS_CONNECTION;
        case 'busy':
            return null;
        case 'no-answer':
            return NO_ANSWER;
        case 'refused':
            if (outcome.code !== null && Object.hasOwn(CODE_WORDS, outcome.code)) {
                return CODE_WORDS[outcome.code]!;
            }
            if (outcome.status === 403 && outcome.code === null) {
                return CODE_WORDS['access.admin_only']!;
            }
            return FAILED[write.kind];
    }
}
