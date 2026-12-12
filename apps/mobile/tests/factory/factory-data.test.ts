import { describe, expect, it } from 'vitest';

import { factoryDataFor, RELEVANT } from '../../src/net/factory/factory-data';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const change = (type: string, task: string | null = null) => ({ type, task });

describe('the factory data client', () => {
    it('is one per connection, so screens share its reads', () => {
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: () => Promise.reject(new Error('unused')),
        };
        expect(factoryDataFor(conn)).toBe(factoryDataFor(conn));
        expect(factoryDataFor(conn)).not.toBe(factoryDataFor({ ...conn }));
    });

    it('routes the broker signals to the reads they change', () => {
        expect(RELEVANT.sessions(change('sessions-changed'))).toBe(true);
        expect(RELEVANT.sessions(change('reconnected'))).toBe(true);
        expect(RELEVANT.sessions(change('task-added', 't-1'))).toBe(false);
        expect(RELEVANT.accounts(change('usage'))).toBe(true);
        expect(RELEVANT.accounts(change('parked', 't-1'))).toBe(true);
        expect(RELEVANT.accounts(change('moved', 't-1'))).toBe(true);
        expect(RELEVANT.accounts(change('turn-started', 't-1'))).toBe(false);
        expect(RELEVANT.work(change('turn-ended', 't-1'))).toBe(true);
        expect(RELEVANT.work(change('sessions-changed'))).toBe(false);
        // Waiting holds needs-you and idle sessions too, so every signal may change it.
        expect(RELEVANT.waiting(change('sessions-changed'))).toBe(true);
    });
});
