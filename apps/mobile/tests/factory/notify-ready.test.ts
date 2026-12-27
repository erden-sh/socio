import { describe, expect, it } from 'vitest';

import { notifyReady } from '../../src/net/factory/notify-ready';
import type { PluginRequestInit } from '../../src/net/factory/plugin-session';
import { createPluginConnection } from '../../src/net/factory/plugin-transport';

// Telling the Factory plugin this phone can get notices (POST /api/app/notify-ready), each time its push
// subscription registers or registers again: the plugin then sends the needs-you items still open. An older
// plugin (404), a person not let into Factory (403) or any failure says nothing and shows nothing.

function plugin(answer: () => Promise<Response>) {
    const asked: { path: string; init: PluginRequestInit | undefined }[] = [];
    const connection = createPluginConnection({
        session: {
            origin: () => 'https://factory.apps.example.test',
            forget: () => {},
            fetch: (path, init) => {
                asked.push({ path, init });
                return answer();
            },
        },
        signal: new AbortController().signal,
    });
    return { connection, asked };
}

const json = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('telling the plugin this phone can get notices', () => {
    it('posts to the plugin’s notify-ready, with no body', async () => {
        const { connection, asked } = plugin(() => Promise.resolve(json({ items: 2 }, 200)));
        await notifyReady(connection);
        expect(asked).toHaveLength(1);
        expect(asked[0]!.path).toBe('/api/app/notify-ready');
        expect(asked[0]!.init?.method).toBe('POST');
        expect(asked[0]!.init?.body).toBeUndefined();
    });

    it('says nothing, and never rejects, for an older plugin, a person not let in, a 5xx or no answer', async () => {
        for (const answer of [
            () => Promise.resolve(json({ error: 'not found' }, 404)),
            () => Promise.resolve(json({ error: 'not allowed' }, 403)),
            () => Promise.resolve(json({ error: 'broker error' }, 500)),
            () => Promise.reject(new TypeError('Network request failed')),
        ]) {
            const { connection, asked } = plugin(answer);
            await expect(notifyReady(connection)).resolves.toBeUndefined();
            expect(asked.map(({ path }) => path)).toEqual(['/api/app/notify-ready']);
        }
    });
});
