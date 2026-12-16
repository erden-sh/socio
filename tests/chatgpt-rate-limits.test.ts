import { expect, it } from 'vitest';

import { usageUrl } from '../src/server/inference/chatgpt/endpoints.js';
import { usageFromHeaders, usageFromStatus } from '../src/server/inference/chatgpt/rate-limits.js';

// A ChatGPT plan's rate limits as the Codex CLI reads them: the `x-*`
// headers of every Codex backend answer, and the live `wham/usage` read.
// Only numbers and fixed words are kept.

const NOW = Date.UTC(2026, 11, 16, 12);

it('reads the plan’s windows, named limits and credits from the headers', () => {
    const usage = usageFromHeaders(
        new Headers({
            'X-Codex-Primary-Used-Percent': '100',
            'x-codex-primary-window-minutes': '300',
            'x-codex-primary-reset-at': '1900000000',
            'x-codex-secondary-used-percent': '140',
            'x-codex-bengalfox-primary-used-percent': '3',
            'x-codex-bengalfox-primary-window-minutes': 'soon',
            'x-codex-credits-has-credits': 'True',
            'x-codex-credits-unlimited': '0',
            'x-codex-credits-balance': '7.25',
            'x-request-id': 'abc',
        }),
        NOW,
    );
    expect(usage).toEqual({
        observedAt: '2026-12-16T12:00:00.000Z',
        status: 'limited',
        windows: [
            { kind: 'primary', usedFraction: 1, windowMinutes: 300, resetsAt: '2030-03-17T17:46:40.000Z' },
            { kind: 'secondary', usedFraction: 1 },
            { kind: 'codex-bengalfox/primary', usedFraction: 0.03 },
        ],
        credits: { hasCredits: true, unlimited: false, balance: '7.25' },
        source: 'response',
    });
});

it('reads nothing from answers without rate-limit headers, or with values that aren’t numbers', () => {
    expect(usageFromHeaders(new Headers({ 'content-type': 'text/event-stream' }), NOW)).toBeUndefined();
    expect(
        usageFromHeaders(
            new Headers({ 'x-codex-primary-used-percent': 'Fake Person', 'x-codex-primary-reset-at': '-1' }),
            NOW,
        ),
    ).toBeUndefined();
    // At most eight windows, whatever the answer carries.
    const many = new Headers(
        Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`x-limit${n}-primary-used-percent`, '1'])),
    );
    expect(usageFromHeaders(many, NOW)!.windows).toHaveLength(8);
});

it('reads the live answer’s windows and named limits, and drops everything else in it', () => {
    const usage = usageFromStatus(
        {
            plan_type: 'pro',
            email: 'someone@example.test',
            rate_limit: {
                allowed: false,
                limit_reached: false,
                primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_at: 1_900_000_000 },
                secondary_window: null,
            },
            additional_rate_limits: [
                { limit_name: 'codex_other', rate_limit: { primary_window: { used_percent: 50 } } },
                { limit_name: 'Fake Person <x>', rate_limit: { primary_window: { used_percent: 50 } } },
            ],
            credits: { has_credits: false, unlimited: false, balance: 'lots' },
        },
        NOW,
    );
    expect(usage).toEqual({
        observedAt: '2026-12-16T12:00:00.000Z',
        status: 'limited',
        windows: [
            { kind: 'primary', usedFraction: 0.2, windowMinutes: 300, resetsAt: '2030-03-17T17:46:40.000Z' },
            { kind: 'codex_other/primary', usedFraction: 0.5 },
        ],
        credits: { hasCredits: false, unlimited: false },
        source: 'live',
    });
    expect(usageFromStatus({ plan_type: 'plus' }, NOW)).toBeUndefined();
    expect(usageFromStatus('nope', NOW)).toBeUndefined();
});

it('reads usage beside the Codex backend, as the CLI does', () => {
    expect(usageUrl('https://chatgpt.com/backend-api/codex')).toBe('https://chatgpt.com/backend-api/wham/usage');
    expect(usageUrl('http://127.0.0.1:9/backend-api/codex/')).toBe('http://127.0.0.1:9/backend-api/wham/usage');
});
