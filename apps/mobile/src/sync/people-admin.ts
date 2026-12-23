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

// A workspace admin's People, held in memory only (never cache.db: it is everyone's email
// addresses, and the web reads it fresh each time too): the roster, each opened person's app
// devices, and the admin's writes (src/net/people.ts), online only, never queued or retried, one
// at a time. The rules:
// - **Late answers never show an old state.** Every write moves `epoch` as it goes and again as
//   its answer comes. A read notes the epoch it began at and is dropped if the epoch moved
//   meanwhile, if it answers while a write is out, or if a newer read of the same thing began: a
//   roster read that began before a deactivation (or during it) can't put the person back as
//   active. The write's own answer patches the person at once (deactivated, signed out), then
//   the roster (and that person's devices, when read) are read again after it.
// - **A refusal reads again.** A 403 that says the person is no longer an admin
//   (`access.admin_only`, or a 403 with no code) turns the store to `not-admin`, which hides every
//   control, and pulls the shell so the role there follows; any other refusal, and no answer (it
//   may have landed), reads the roster again. Offline nothing is sent.
// - **Nothing after dispose:** reads in flight are aborted and a late answer changes nothing.
// No React Native: tests/sync runs it under Node against a fake fetch.

export type RosterState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly people: readonly RosterPerson[] }
    | { readonly kind: 'failed'; readonly status: number | null }
    | { readonly kind: 'not-admin' };

export type DevicesState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly devices: readonly DeviceSummary[] }
    | { readonly kind: 'failed' };

/** What a write came to: the server's outcome, or why nothing was sent. */
export type PeopleOutcome =
    | WriteResult
    /** No connection: nothing was sent. */
    | { readonly outcome: 'offline' }
    /** Another write is out: nothing was sent. */
    | { readonly outcome: 'busy' };

export interface PeopleAdminDeps {
    /** The open scope's authedFetch. */
    readonly fetch: AuthedFetch;
    /** Whether a request can go now: false sends nothing; null (not known yet) tries. */
    readonly online: () => Promise<boolean | null>;
    /** Pulls `/api/workspace`, whose user row holds the person's role. */
    readonly refreshShell: () => void;
    readonly onError?: (error: unknown) => void;
}

export interface PeopleAdmin {
    roster(): RosterState;
    devices(accountId: string): DevicesState | null;
    /** The write out: `invite`, or the account id it acts on; null when none. */
    busy(): string | null;
    subscribe(listener: () => void): () => void;
    /** Reads the roster (again); after a `not-admin`, only once the shell says admin again. */
    load(): Promise<void>;
    /** Reads a person's app devices (again). */
    loadDevices(accountId: string): Promise<void>;
    /** What deactivating would end; null once a write moved things meanwhile or the store went. */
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

export function createPeopleAdmin(deps: PeopleAdminDeps): PeopleAdmin {
    const controller = new AbortController();
    const listeners = new Set<() => void>();
    let roster: RosterState = { kind: 'loading' };
    const devices = new Map<string, DevicesState>();
    let busy: string | null = null;
    let epoch = 0;
    let rosterReads = 0;
    const deviceReads = new Map<string, number>();

    const tell = () => {
        for (const listener of [...listeners]) {
            listener();
        }
    };
    const gone = () => controller.signal.aborted;

    /** Runs a read; its value, or null when it should be dropped (stale, aborted, the store gone). */
    async function guarded<T>(run: (signal: AbortSignal) => Promise<Read<T>>, isNewest: () => boolean) {
        const began = epoch;
        try {
            const result = await run(controller.signal);
            // An odd epoch is a write out: what this read saw may be from before it lands.
            return gone() || began !== epoch || epoch % 2 === 1 || !isNewest() ? null : result;
        } catch (error) {
            if (!(error instanceof AbortedError)) {
                deps.onError?.(error);
            }
            return null;
        }
    }

    const load = async () => {
        if (gone()) {
            return;
        }
        const token = ++rosterReads;
        const read = await guarded(
            (signal) => readRoster(deps.fetch, signal),
            () => token === rosterReads,
        );
        if (read === null) {
            return;
        }
        if (read.ok) {
            roster = { kind: 'ready', people: read.value };
        } else if (notAdminNow(read.status, read.code)) {
            roster = { kind: 'not-admin' };
            deps.refreshShell();
        } else if (roster.kind !== 'ready') {
            // A failed read again keeps the list it holds.
            roster = { kind: 'failed', status: read.status };
        }
        tell();
    };

    const loadDevices = async (accountId: string) => {
        if (gone()) {
            return;
        }
        const token = (deviceReads.get(accountId) ?? 0) + 1;
        deviceReads.set(accountId, token);
        if (!devices.has(accountId)) {
            devices.set(accountId, { kind: 'loading' });
            tell();
        }
        const read = await guarded(
            (signal) => readPersonDevices(deps.fetch, accountId, signal),
            () => deviceReads.get(accountId) === token,
        );
        if (read === null) {
            return;
        }
        if (read.ok) {
            devices.set(accountId, { kind: 'ready', devices: read.value });
        } else if (notAdminNow(read.status, read.code)) {
            roster = { kind: 'not-admin' };
            deps.refreshShell();
        } else if (devices.get(accountId)?.kind !== 'ready') {
            devices.set(accountId, { kind: 'failed' });
        }
        tell();
    };

    const write = async (change: PeopleWrite): Promise<PeopleOutcome> => {
        if (busy !== null || gone()) {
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
                epoch++;
                try {
                    result = await sendWrite(deps.fetch, change, controller.signal);
                } catch (error) {
                    if (!(error instanceof AbortedError)) {
                        deps.onError?.(error);
                    }
                    result = { outcome: 'no-answer' };
                }
                epoch++;
            }
        } finally {
            busy = null;
        }
        if (gone()) {
            return result;
        }
        if (result.outcome === 'done' && target !== null && roster.kind === 'ready') {
            roster = {
                kind: 'ready',
                people: roster.people.map((person) => (person.id === target ? patched(person, change) : person)),
            };
        }
        if (result.outcome === 'refused' && notAdminNow(result.status, result.code)) {
            roster = { kind: 'not-admin' };
            deps.refreshShell();
        }
        tell();
        if (result.outcome !== 'offline' && roster.kind !== 'not-admin') {
            void load();
            if (target !== null && devices.has(target)) {
                void loadDevices(target);
            }
        }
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
        load,
        loadDevices,
        async impact(accountId) {
            if (gone()) {
                return null;
            }
            const read = await guarded(
                (signal) => readImpact(deps.fetch, accountId, signal),
                () => true,
            );
            if (read !== null && !read.ok && notAdminNow(read.status, read.code)) {
                roster = { kind: 'not-admin' };
                deps.refreshShell();
                tell();
            }
            return read;
        },
        write,
        dispose() {
            controller.abort();
            listeners.clear();
        },
    };
}
