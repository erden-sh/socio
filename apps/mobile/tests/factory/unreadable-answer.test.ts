import { describe, expect, it } from 'vitest';

import { createPluginConnection } from '../../src/net/factory/plugin-transport';
import { BrokerError, call, isTemporary } from '../../src/net/factory/waiting';

// Sol r1 on #524: an answer the app could not read is a lasting failure in the app's own words, not a quiet
// Retry, though the transport answers it with a 502; a real 5xx from the plugin stays temporary.

function plugin(answer: Response) {
    return createPluginConnection({
        session: {
            origin: () => 'https://factory.apps.example.test',
            forget: () => {},
            fetch: () => Promise.resolve(answer.clone()),
        },
        signal: new AbortController().signal,
    });
}

const failure = (connection: ReturnType<typeof plugin>) =>
    call(connection, 'GET', '/api/waiting', undefined).then(
        () => null,
        (error: unknown) => error,
    );

describe('an answer the app could not read', () => {
    it('is lasting, with the app’s own words', async () => {
        const error = await failure(plugin(new Response('[]', { headers: { 'content-type': 'application/json' } })));
        expect(error).toBeInstanceOf(BrokerError);
        expect((error as BrokerError).message).toBe('Factory’s answer wasn’t a view.');
        expect(isTemporary(error)).toBe(false);
    });

    it('while a 5xx the plugin passed on stays temporary, without its words', async () => {
        const error = await failure(
            plugin(new Response(JSON.stringify({ error: 'Check server logs and database access.' }), { status: 500 })),
        );
        expect(isTemporary(error)).toBe(true);
        expect((error as BrokerError).message).not.toMatch(/server logs|database/i);
    });
});
