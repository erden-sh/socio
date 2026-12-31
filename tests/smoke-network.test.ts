import { EventEmitter } from 'node:events';

import { beforeEach, expect, it } from 'vitest';

import { loggedPath, SmokeNetwork } from '../scripts/lib/smoke-network.mjs';

// What the UI smoke test says about the network (analytics-104).

let now = 0;
let network: SmokeNetwork;
let context: EventEmitter;
beforeEach(() => {
    now = Date.parse('2026-12-31T12:00:00Z');
    network = new SmokeNetwork(() => now);
    context = new EventEmitter();
    network.watch(context as never);
});
const usual = {} as never;
function request(path: string, reason?: string, page: unknown = usual) {
    const made = {
        url: () => `http://127.0.0.1:4310${path}`,
        method: () => 'GET',
        resourceType: () => 'script',
        frame: () => ({ page: () => page }),
        failure: () => (reason ? { errorText: reason } : null),
        headers: () => ({ cookie: 'session=canary-cookie' }),
        postData: () => 'canary-body',
    };
    context.emit('request', made);
    now += 12;
    if (reason) {
        context.emit('requestfailed', made);
    }
    return made;
}

it('says nothing about a run whose requests all came', () => {
    context.emit('requestfinished', request('/assets/entry.client-S5IxcuSd.js'));
    request('/api/events');
    context.emit('console', { text: () => 'something else', page: () => usual });
    expect([network.lines(false), network.trouble, network.restarts]).toEqual([[], [], []]);
});

it('reports what the network lost and the page that started again, also when the run passes', () => {
    request('/assets/entry.client-S5IxcuSd.js?v=canary-query', 'net::ERR_NETWORK_CHANGED');
    // The page's own doing: only after a failure.
    request('/api/state', 'net::ERR_ABORTED');
    context.emit('console', {
        text: () => '[start-check] a file of the page was lost; reloading once',
        page: () => usual,
    });
    expect(network.lines(false)).toEqual([
        "network failures, not the app's: 1",
        '  2026-12-31T12:00:00.000Z GET /assets/entry.client-S5IxcuSd.js (script): net::ERR_NETWORK_CHANGED after 12 ms',
        'pages that did not start by themselves: 1',
        '  2026-12-31T12:00:00.024Z a file of the page was lost; reloading once',
    ]);
});

it('lists every failed and open request after a failure, without anything private', () => {
    request('/api/state?token=canary-query', 'net::ERR_ABORTED');
    request('/set-password/canaryTokenOfMany', 'net::ERR_CONNECTION_REFUSED');
    request('/api/conversations/3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b/events');
    const lines = network.lines(true);
    expect(lines).toEqual([
        'failed requests: 2',
        '  2026-12-31T12:00:00.000Z GET /api/state (script): net::ERR_ABORTED after 12 ms',
        '  2026-12-31T12:00:00.012Z GET /set-password/… (script): net::ERR_CONNECTION_REFUSED after 12 ms',
        'requests still open: 1',
        '  2026-12-31T12:00:00.024Z GET /api/conversations/…/events (script): no answer yet after 12 ms',
    ]);
    expect(lines.join('\n')).not.toMatch(/canary/);
});

it('leaves out a page whose files the step blocks itself, and takes a service worker’s requests', () => {
    const blocked = {} as never;
    network.leave(blocked);
    request('/assets/a.js', 'net::ERR_NETWORK_CHANGED', blocked);
    context.emit('console', {
        text: () => '[start-check] the app has not started; the page says so',
        page: () => blocked,
    });
    expect(network.lines(true)).toEqual(['failed requests: 0', 'requests still open: 0']);
    const worker = {
        ...request('/sw.js'),
        frame: () => {
            throw new Error('Service Worker requests do not have a frame');
        },
    };
    context.emit('request', worker);
    expect(network.lines(true)[1]).toBe('requests still open: 2');
});

it('stops before the browser closes, whether or not the run has failed by then', () => {
    request('/api/state');
    network.stop();
    const [passing, failing] = [network.lines(false), network.lines(true)];
    // Closing the browser cancels requests, cleaning up takes time, and only then the run counts as failed.
    now += 60_000;
    request('/api/events', 'net::ERR_NETWORK_CHANGED');
    context.emit('console', { text: () => '[start-check] too late', page: () => usual });
    network.stop();
    expect([network.lines(false), network.lines(true)]).toEqual([passing, failing]);
    expect(failing[2]).toMatch(/no answer yet after 12 ms$/);
});

it.each([
    ['/api/admin/people/u-012345abcdef/releases', '/api/admin/people/…/releases'],
    ['/settings/people/u-012345abcdef', '/settings/people/…'],
    ['/api/spaces/ada-and-bob/pages/alongnameinlowercase', '/api/spaces/…/pages/…'],
    ['/assets/u-012345abcdef', '/…/…'],
    ['/api/files/Offer%20for%20Acme.pdf', '/api/files/…'],
    ['/', '/'],
])('leaves out every part of a path that is no route word: %s', (path, logged) => {
    expect(loggedPath(`http://127.0.0.1:4310${path}`)).toBe(logged);
});

it('keeps the names of routes and built files', () => {
    const path = (value: string) => loggedPath(`http://127.0.0.1:4310${value}`);
    expect(path('/settings/people')).toBe('/settings/people');
    expect(path('/assets/use-load-more-sentinel-D1F4iQX-.js')).toBe('/assets/use-load-more-sentinel-D1F4iQX-.js');
    expect(loggedPath('data:text/plain,canary')).toBe('(not a request)');
});
