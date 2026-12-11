import { describe, expect, it } from 'vitest';

import { inWords, NO_ACCOUNTS, parkedLine, percent, statusLine, windowLine } from '../../src/factory/accounts-view';
import { loadAccounts, readAccounts } from '../../src/net/factory/accounts';
import type { BrokerConnection } from '../../src/net/factory/waiting';

const account = {
    account: 'Work',
    harness: 'claude',
    pct_5h: 42.4,
    resets_5h: 1_000_000 + 1200,
    pct_7d: null,
    resets_7d: null,
    status: 'five_hour_limit',
    paid_risk: true,
    read_at: 5,
    parked: [{ task: 't-4', reason: 'five_hour_limit', until: 1_000_000 + 1200 }],
};
const body = { accounts: [account], thresholds: { warn: 80 }, now: 1_000_000_000 };

describe('the accounts', () => {
    it('reads usage, resets and what is parked, and refuses a malformed list', () => {
        const read = readAccounts(body);
        expect(read.accounts[0]).toMatchObject({ account: 'Work', pct5h: 42.4, pct7d: null, paidRisk: true });
        expect(read.accounts[0]?.parked).toEqual([{ task: 't-4', reason: 'five_hour_limit', until: 1_001_200 }]);
        expect(() => readAccounts({ accounts: 'x', now: 1 })).toThrow(TypeError);
        expect(() => readAccounts({ accounts: [{ ...account, parked: null }], now: 1 })).toThrow(TypeError);
        expect(() => readAccounts({ accounts: [], now: 'x' })).toThrow(TypeError);
    });

    it('reads the park thresholds, and takes missing or odd ones as unknown, never failing the list', () => {
        expect(readAccounts({ ...body, thresholds: { five_hour: 90, weekly: 85 } }).thresholds).toEqual({
            fiveHour: 90,
            weekly: 85,
        });
        expect(readAccounts(body).thresholds).toEqual({ fiveHour: null, weekly: null });
        expect(readAccounts({ accounts: [], now: 1 }).thresholds).toEqual({ fiveHour: null, weekly: null });
        expect(readAccounts({ accounts: [], now: 1, thresholds: { five_hour: '90', weekly: 140 } }).thresholds).toEqual(
            { fiveHour: null, weekly: null },
        );
        expect(readAccounts({ accounts: [], now: 1, thresholds: [90] }).thresholds).toEqual({
            fiveHour: null,
            weekly: null,
        });
    });

    it('loads from /api/accounts', async () => {
        const urls: string[] = [];
        const conn: BrokerConnection = {
            origin: 'https://factory.example',
            headers: () => ({}),
            fetch: (url) => {
                urls.push(url);
                return Promise.resolve(new Response(JSON.stringify(body)));
            },
        };
        await expect(loadAccounts(conn)).resolves.toMatchObject({ now: 1_000_000_000 });
        expect(urls).toEqual(['https://factory.example/api/accounts']);
    });

    it('says usage, resets and parking in plain words', () => {
        const now = 1_000_000 * 1000;
        expect(percent(42.4)).toBe('42%');
        expect(percent(null)).toBe('unknown');
        expect(inWords(1_000_000 + 1200, now)).toBe('in 20 min');
        expect(inWords(1_000_000 + 3 * 3600, now)).toBe('in 3 h');
        expect(inWords(1_000_000 - 5, now)).toBe('soon');
        expect(windowLine('5-hour', 42.4, 1_000_000 + 1200, now)).toBe('5-hour: 42% · resets in 20 min');
        expect(windowLine('Weekly', null, null, now)).toBe('Weekly: unknown');
        expect(statusLine(readAccounts(body).accounts[0]!)).toBe('five hour limit · could cost extra');
        expect(parkedLine('Fix the build', 'five_hour_limit', 1_000_000 + 1200, now)).toBe(
            'Fix the build parked: five hour limit, resumes in 20 min',
        );
        expect(parkedLine('a task', 'manual', null, now)).toBe('a task parked: manual');
        expect(NO_ACCOUNTS).toMatch(/No accounts/);
    });
});
