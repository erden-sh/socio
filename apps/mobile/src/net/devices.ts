import { deviceListSchema, type DeviceSummary } from '@socio/shared/device-sign-in';

import type { AuthedFetch } from './authed-fetch';
import { AbortedError } from './errors';
import { readJson, readText } from './read-body';

// My devices (the web's Settings → Account, DevicesCard.tsx and "Sign out everywhere"),
// under Node: the person's own devices with the Socio app (`GET /api/auth/devices`), signing
// one out or out and erasing it (`DELETE /api/auth/devices/:id`, `?erase=1`), and signing the
// account out on every device (`POST /api/auth/revoke-sessions`, Better Auth's, which ends the
// devices too). Every request goes through the workspace's authedFetch, so a 401 meets its rules
// (an ended session locks the copy, a revoked device wipes it). None rejects but with an
// AbortedError; the screen words every failure from its own keys, never the server's text.

export const DEVICES_PATH = '/api/auth/devices';
export const REVOKE_SESSIONS_PATH = '/api/auth/revoke-sessions';

/** The device list, or why it couldn't be read. */
export type DevicesRead =
    | { readonly kind: 'devices'; readonly devices: readonly DeviceSummary[] }
    | { readonly kind: 'failed'; readonly status: number | null };

/** A sign-out's outcome: done, or the status that refused it (null: no answer). */
export type DeviceChange = { readonly ok: true } | { readonly ok: false; readonly status: number | null };

const rethrowAbort = (error: unknown) => {
    if (error instanceof AbortedError) {
        throw error;
    }
};

/** Reads an answer's body to its end, so the connection is free; its words aren't used. */
const drain = (response: Response, signal?: AbortSignal) => readText(response, signal).catch(rethrowAbort);

/** `GET /api/auth/devices`: the person's devices, this one marked `current`. */
export async function readDevices(request: AuthedFetch, signal?: AbortSignal): Promise<DevicesRead> {
    let response: Response;
    try {
        response = await request(DEVICES_PATH, { signal });
    } catch (error) {
        rethrowAbort(error);
        return { kind: 'failed', status: null };
    }
    if (!response.ok) {
        await drain(response, signal);
        return { kind: 'failed', status: response.status };
    }
    let body: unknown;
    try {
        body = await readJson(response, signal);
    } catch (error) {
        rethrowAbort(error);
        return { kind: 'failed', status: response.status };
    }
    const parsed = deviceListSchema.safeParse(body);
    return parsed.success
        ? { kind: 'devices', devices: parsed.data.devices }
        : { kind: 'failed', status: response.status };
}

/** The path that signs device `id` out, or out and erases it, as the web's Devices card sends it. */
export const deviceEndPath = (id: string, erase: boolean) =>
    `${DEVICES_PATH}/${encodeURIComponent(id)}${erase ? '?erase=1' : ''}`;

async function change(
    request: AuthedFetch,
    path: string,
    init: { method: 'DELETE' } | { method: 'POST'; json: Record<string, never> },
    signal?: AbortSignal,
): Promise<DeviceChange> {
    let response: Response;
    try {
        response = await request(path, { ...init, signal });
    } catch (error) {
        rethrowAbort(error);
        return { ok: false, status: null };
    }
    await drain(response, signal);
    return response.ok ? { ok: true } : { ok: false, status: response.status };
}

/**
 * Signs another device out (`erase`: and has it delete this workspace's copy the next time it
 * connects). Again is fine: the server changes nothing on a device already ended.
 */
export function endDevice(request: AuthedFetch, id: string, erase: boolean, signal?: AbortSignal) {
    return change(request, deviceEndPath(id, erase), { method: 'DELETE' }, signal);
}

/** Ends every session of the account, this phone's included; the caller then signs this phone out. */
export function revokeAllSessions(request: AuthedFetch, signal?: AbortSignal) {
    return change(request, REVOKE_SESSIONS_PATH, { method: 'POST', json: {} }, signal);
}
