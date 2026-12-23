import type { DeactivationImpact, RosterPerson } from '@socio/shared/auth';
import type { DeviceSummary } from '@socio/shared/device-sign-in';

import type { AuthedFetch } from '../net/authed-fetch';
import { AbortedError } from '../net/errors';
import {
    type PeopleWrite,
    type Read,
    readImpact,
    readPersonDevices,
    readRoster,
    sendWrite,
    type WriteResult,
} from '../net/people';

import type { SyncScheduler } from './scheduler';
import { WORKSPACE_SNAPSHOT } from './shell';

// A workspace admin's People, held in memory only (never cache.db: it is everyone's email
// addresses, and the web reads it fresh each time too): the roster, each opened person's app
// devices, and the admin's writes (src/net/people.ts), online only, never queued or retried, one
// at a time. The rules:
// - **Late answers never show an old state.** Each account has an epoch, and so has the roster:
//   a write moves its account's and the roster's as it goes and again as its answer comes (an
//   invite only the roster's). A read notes the epoch it began at and is dropped if that epoch
//   moved meanwhile, if it answers while a write on it is out (an odd epoch), or if a newer read
//   of the same thing began: a roster read that began before a deactivation (or during it) can't
//   put the person back as active, and a write on Ada never drops a read of Bob's devices.
// - **A write's known effect shows at once.** Its answer patches the person (deactivated, signed
//   out) and their device list as the server leaves it (src/server/auth/better-auth.ts
//   `endDevicesNow`): a device signed out is `revoked`, an erase or a deactivation
//   `revoked_and_erase` (never taken back), Sign out everywhere leaves active devices active with
//   no session. Then the roster, that person's devices and every devices read the write dropped
//   are read again; a read again that fails keeps the patched list, marked `stale`.
// - **A denial latches.** A 403 that says the person is no longer an admin (`access.admin_only`, or
//   a 403 with no code), to any read or write, turns the store to `not-admin`, drops every read
//   out, and pulls the shell. Nothing loads or applies again until a pull of the shell begun after
//   the denial has answered (`shellAnswers`: by the scheduler's pull count, never the row's identity,
//   which an unchanged answer keeps) and the shell then says admin (`authorize`), so a late success
//   can't bring the controls back, and a role given back is never missed. Any other refusal, and no answer (it may have landed), reads again. Offline
//   nothing is sent.
// - **Nothing after dispose:** reads in flight are aborted and a late answer changes nothing.
// No React Native: tests/sync runs it under Node against a fake fetch.

export type RosterState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly people: readonly RosterPerson[] }
    | { readonly kind: 'failed'; readonly status: number | null }
    | { readonly kind: 'not-admin' };

export type DevicesState =
    | { readonly kind: 'loading' }
    /** `stale`: the last read again failed; the list is what the server last said, with what writes since did. */
    | { readonly kind: 'ready'; readonly devices: readonly DeviceSummary[]; readonly stale: boolean }
    | { readonly kind: 'failed' };

/** What a write came to: the server's outcome, or why nothing was sent. */
export type PeopleOutcome =
    | WriteResult
    /** No connection: nothing was sent. */
    | { readonly outcome: 'offline' }
    /** Another write is out, or the person isn't an admin now: nothing was sent. */
    | { readonly outcome: 'busy' };

export interface PeopleAdminDeps {
    /** The open scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** Whether a request can go now: false sends nothing; null (not known yet) tries. */
    readonly online: () => Promise<boolean | null>;
    /** Pulls `/api/workspace`, whose user row holds the person's role. */
    readonly refreshShell: () => void;
    /** The shell's pulls (the scheduler's, for `/api/workspace`): what lifts a denial. */
    readonly shellAnswers: ShellAnswers;
    readonly onError?: (error: unknown) => void;
}

export interface ShellAnswers {
    /** The number of the last pull begun, 0 before any. */
    begun(): number;
    /** The begin number of the newest shell pull whose answer applied, unchanged or not; 0 before any. */
    answeredFrom(): number;
    /** Calls `listener` after each shell answer applied. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
}

/** The scheduler's pulls of `/api/workspace`, whose user row holds the person's role. */
export function schedulerShellAnswers(scheduler: SyncScheduler): ShellAnswers {
    return {
        begun: () => scheduler.pullsBegun(),
        answeredFrom: () => scheduler.answeredFrom(WORKSPACE_SNAPSHOT.id),
        subscribe: (listener) =>
            scheduler.onAnswered((source) => {
                if (source === WORKSPACE_SNAPSHOT.id) {
                    listener();
                }
            }),
    };
}

export interface PeopleAdmin {
    roster(): RosterState;
    devices(accountId: string): DevicesState | null;
    /** The write out: `invite`, or the account id it acts on; null when none. */
    busy(): string | null;
    subscribe(listener: () => void): () => void;
    /** Whether a denial holds that a shell answer since could lift (`authorize`). */
    liftable(): boolean;
    /**
     * The shell, as it answered last, says the person is an admin. After a denial, it lifts it once
     * a shell pull begun after the denial has answered. True when this lifted a denial (read again).
     */
    authorize(): boolean;
    /** Reads the roster (again); nothing while denied. */
    load(): Promise<void>;
    /** Reads a person's app devices (again); nothing while denied. */
    loadDevices(accountId: string): Promise<void>;
    /** What deactivating would end; null once a write moved things meanwhile, a denial, or the store went. */
    impact(accountId: string): Promise<Read<DeactivationImpact> | null>;
    write(write: PeopleWrite): Promise<PeopleOutcome>;
    dispose(): void;
}

/** A refusal that says the person isn't an admin now (`requireAdmin`'s). */
export const notAdminNow = (status: number | null, code: string | null) =>
    status === 403 && (code === null || code === 'access.admin_only');

/** The account a write acts on, or null for an invite. */
const targetOf = (write: PeopleWrite) => (write.kind === 'invite' ? null : write.id);

/** The person as the write's answer leaves them, before the roster is read again. */
function patched(person: RosterPerson, write: PeopleWrite): RosterPerson {
    switch (write.kind) {
        case 'deactivate':
            return { ...person, status: 'deactivated', deactivated: true, sessions: 0 };
        case 'reactivate':
            return {
                ...person,
                deactivated: false,
                status: person.lastActiveAt === null ? 'invited' : 'active',
            };
        case 'sign-out':
            return { ...person, sessions: 0 };
        default:
            return person;
    }
}

const ended = (device: DeviceSummary, state: 'revoked' | 'revoked_and_erase'): DeviceSummary => ({
    ...device,
    // An erase already asked for is never taken back by a plain sign-out.
    state: device.state === 'revoked_and_erase' ? device.state : state,
    signInMethod: null,
});

/** A device list as the write's answer leaves it (the server's `endDevicesNow`), or null when it changes none. */
export function patchedDevices(list: readonly DeviceSummary[], write: PeopleWrite): readonly DeviceSummary[] | null {
    switch (write.kind) {
        case 'end-device':
            return list.map((device) =>
                device.id !== write.deviceId
                    ? device
                    : write.erase
                      ? ended(device, 'revoked_and_erase')
                      : device.state === 'active'
                        ? ended(device, 'revoked')
                        : device,
            );
        case 'sign-out':
            // Signed out, not revoked: active devices stay active, their sessions gone.
            return list.map((device) => (device.state === 'active' ? { ...device, signInMethod: null } : device));
        case 'deactivate':
            return list.map((device) => ended(device, 'revoked_and_erase'));
        default:
            return null;
    }
}

export function createPeopleAdmin(deps: PeopleAdminDeps): PeopleAdmin {
    const controller = new AbortController();
    const listeners = new Set<() => void>();
    let roster: RosterState = { kind: 'loading' };
    const devices = new Map<string, DevicesState>();
    let busy: string | null = null;
    /** The roster's epoch, and each account's (odd while a write on it is out). */
    let rosterEpoch = 0;
    const epochs = new Map<string, number>();
    /** Every read a denial or a dispose drops: moved on each. */
    let generation = 0;
    let denied = false;
    /** The shell's pull count as the store was denied: only an answer to a later pull lifts it. */
    let deniedAt = 0;
    const answeredSince = () => deps.shellAnswers.answeredFrom() > deniedAt;
    let rosterReads = 0;
    const deviceReads = new Map<string, number>();
    /** Accounts whose devices read a write dropped: read again once it settles. */
    const replay = new Set<string>();

    const tell = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const gone = () => controller.signal.aborted;
    const epochOf = (accountId: string) => epochs.get(accountId) ?? 0;
    const bump = (accountId: string | null) => {
        rosterEpoch++;
        if (accountId !== null) {
            epochs.set(accountId, epochOf(accountId) + 1);
        }
    };

    // A shell answer that could lift a denial re-renders the screens, which ask `authorize`.
    const unanswered = deps.shellAnswers.subscribe(() => {
        if (denied && answeredSince()) {
            tell();
        }
    });

    const deny = () => {
        if (!denied) {
            denied = true;
            deniedAt = deps.shellAnswers.begun();
            generation++;
            deps.refreshShell();
        }
        roster = { kind: 'not-admin' };
        replay.clear();
    };

    /**
     * Runs a read; its value, or null when it should be dropped: the store gone or denied since,
     * its epoch moved or odd (a write on it out), or a newer read of the same thing.
     */
    async function guarded<T>(
        run: (signal: AbortSignal) => Promise<Read<T>>,
        epoch: () => number,
        isNewest: () => boolean,
    ): Promise<{ readonly read: Read<T> | null; readonly dropped: boolean }> {
        const began = epoch();
        const ran = generation;
        let read: Read<T>;
        try {
            read = await run(controller.signal);
        } catch (error) {
            if (!(error instanceof AbortedError)) {
                deps.onError?.(error);
            }
            return { read: null, dropped: false };
        }
        if (gone() || denied || ran !== generation) {
            return { read: null, dropped: false };
        }
        if (!read.ok && notAdminNow(read.status, read.code)) {
            deny();
            tell();
            return { read: null, dropped: false };
        }
        const moved = began !== epoch() || epoch() % 2 === 1;
        return moved || !isNewest() ? { read: null, dropped: moved } : { read, dropped: false };
    }

    const load = async () => {
        if (gone() || denied) {
            return;
        }
        const token = ++rosterReads;
        const { read } = await guarded(
            (signal) => readRoster(deps.fetch, signal),
            () => rosterEpoch,
            () => token === rosterReads,
        );
        if (read === null) {
            return;
        }
        if (read.ok) {
            roster = { kind: 'ready', people: read.value };
        } else if (roster.kind !== 'ready') {
            // A failed read again keeps the list it holds.
            roster = { kind: 'failed', status: read.status };
        }
        tell();
    };

    const loadDevices = async (accountId: string) => {
        if (gone() || denied) {
            return;
        }
        const token = (deviceReads.get(accountId) ?? 0) + 1;
        deviceReads.set(accountId, token);
        const held = devices.get(accountId);
        if (held === undefined || held.kind === 'failed') {
            devices.set(accountId, { kind: 'loading' });
            tell();
        }
        const { read, dropped } = await guarded(
            (signal) => readPersonDevices(deps.fetch, accountId, signal),
            () => epochOf(accountId),
            () => deviceReads.get(accountId) === token,
        );
        if (dropped) {
            replay.add(accountId);
            if (busy === null) {
                // The write that dropped it has settled already: read again now.
                replayDropped();
            }
            return;
        }
        if (read === null) {
            return;
        }
        const now = devices.get(accountId);
        if (read.ok) {
            devices.set(accountId, { kind: 'ready', devices: read.value, stale: false });
        } else if (now?.kind === 'ready') {
            devices.set(accountId, { ...now, stale: true });
        } else {
            devices.set(accountId, { kind: 'failed' });
        }
        tell();
    };

    const replayDropped = () => {
        const accounts = [...replay];
        replay.clear();
        for (const accountId of accounts) {
            void loadDevices(accountId);
        }
    };

    const write = async (change: PeopleWrite): Promise<PeopleOutcome> => {
        if (busy !== null || gone() || denied) {
            return { outcome: 'busy' };
        }
        const target = targetOf(change);
        busy = target ?? 'invite';
        tell();
        let result: PeopleOutcome;
        try {
            const connected = await deps.online();
            if (connected === false) {
                result = { outcome: 'offline' };
            } else {
                bump(target);
                try {
                    result = await sendWrite(deps.fetch, change, controller.signal);
                } catch (error) {
                    if (!(error instanceof AbortedError)) {
                        deps.onError?.(error);
                    }
                    result = { outcome: 'no-answer' };
                }
                bump(target);
            }
        } finally {
            busy = null;
        }
        if (gone()) {
            return result;
        }
        if (result.outcome === 'refused' && notAdminNow(result.status, result.code)) {
            deny();
            tell();
            return result;
        }
        if (result.outcome === 'done' && target !== null) {
            if (roster.kind === 'ready') {
                roster = {
                    kind: 'ready',
                    people: roster.people.map((person) => (person.id === target ? patched(person, change) : person)),
                };
            }
            const held = devices.get(target);
            const patch = held?.kind === 'ready' ? patchedDevices(held.devices, change) : null;
            if (held?.kind === 'ready' && patch !== null) {
                devices.set(target, { ...held, devices: patch });
            }
        }
        tell();
        if (result.outcome !== 'offline' && !denied) {
            void load();
            if (target !== null && devices.has(target)) {
                replay.add(target);
            }
        }
        replayDropped();
        return result;
    };

    return {
        roster: () => roster,
        devices: (accountId) => devices.get(accountId) ?? null,
        busy: () => busy,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        liftable: () => denied && answeredSince(),
        authorize() {
            if (!denied || !answeredSince()) {
                return false;
            }
            denied = false;
            roster = { kind: 'loading' };
            tell();
            return true;
        },
        load,
        loadDevices,
        async impact(accountId) {
            if (gone() || denied) {
                return null;
            }
            const { read } = await guarded(
                (signal) => readImpact(deps.fetch, accountId, signal),
                () => epochOf(accountId),
                () => true,
            );
            return read;
        },
        write,
        dispose() {
            unanswered();
            generation++;
            controller.abort();
            listeners.clear();
        },
    };
}
