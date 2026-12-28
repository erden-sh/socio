import { type BrokerConnection, call } from './waiting';

// Telling the Factory plugin this phone can get notices now (`POST /api/app/notify-ready`, the plugin's
// factory.app action): called each time the phone's push subscription registers or registers again, so the
// needs-you items still open reach it, which the plugin sends once per person and item however often it is told.
// It answers 200 {"items": n} before the notices go out, 403 for a person not let into Factory, and 404 from a
// plugin before the route. Nothing here is ever shown: every failure is silent.

/** Tells the plugin this phone can get notices; never rejects, never says anything. */
export async function notifyReady(connection: BrokerConnection, signal?: AbortSignal): Promise<void> {
    try {
        await call(connection, 'POST', '/api/notify-ready', undefined, signal);
    } catch {
        // An older plugin (404), a person not let in (403), offline or a 5xx: nothing to do, nothing to show.
    }
}
