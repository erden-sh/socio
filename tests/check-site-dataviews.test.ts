import { expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { flagState, parseArgs, report, runChecks, secretFrom } from '../scripts/check-site-dataviews.mjs';

// The per-site rollout check, against a stand-in site: no network.

type Run = { results: { name: string; status: string; detail: string }[]; ok: boolean };
const run = runChecks as (options: Record<string, unknown>) => Promise<Run>;
const parse = parseArgs as (argv: string[]) => { site: string; expectFlags: string; expectVersion?: string };

type Handler = (method: string, path: string, body: unknown, headers: Headers) => [number, unknown] | undefined;

const site =
    (handler: Handler) =>
    async (url: URL | string, init: RequestInit = {}) => {
        const u = new URL(String(url));
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
        const [status, json] = handler(init.method ?? 'GET', u.pathname, body, new Headers(init.headers)) ?? [
            404,
            { code: 'not_found' },
        ];
        return new Response(JSON.stringify(json), { status });
    };

const on: Handler = (method, path, body, headers) => {
    if (path === '/healthz') {
        return [200, { version: '1.2.3' }];
    }
    if (path === '/mcp') {
        if (headers.get('authorization') !== 'Bearer agt_x') {
            return [401, { code: 'bad_token' }];
        }
        const call = body as { method: string };
        return call.method === 'tools/list'
            ? [200, { result: { tools: [{ name: 'list_data_sources' }] } }]
            : [200, { result: { content: [] } }];
    }
    if (headers.get('cookie') !== 'cb.session_token=s') {
        return [401, { code: 'sign_in' }];
    }
    if (path === '/api/dashboards') {
        return [200, { dashboards: [{ id: 'd1' }] }];
    }
    if (path === '/api/dashboards/d1/run') {
        return method === 'POST' ? [200, {}] : undefined;
    }
    if (path === '/api/data/datasets') {
        return [200, [{ id: 'a', tableCount: 1 }]];
    }
    if (path === '/api/data/datasets/a') {
        return [200, { tables: [{ name: 't' }] }];
    }
    if (path === '/api/data/datasets/a/tables/t/views') {
        return [200, { views: [] }];
    }
    if (path.endsWith('/views')) {
        return [404, { code: 'dataspace.not_found' }];
    }
    if (path === '/api/plugins') {
        return [
            200,
            {
                installed: [
                    {
                        id: 'p',
                        enabled: true,
                        mode: 'service',
                        state: 'running',
                        running: 1,
                        egress: { hosts: ['example.com'] },
                    },
                ],
            },
        ];
    }
    return undefined;
};
const base = { site: 'https://site.example.test', session: 'cb.session_token=s', mcpToken: 'agt_x' };

it('passes every check on a site with both flags on', async () => {
    const out = await run({ ...base, expectVersion: '1.2.3', fetchImpl: site(on) });
    expect(out.results.map((r) => [r.name, r.status])).toEqual([
        ['version', 'pass'],
        ['flags', 'pass'],
        ['routes', 'pass'],
        ['smoke', 'pass'],
        ['mcp', 'pass'],
        ['plugins', 'pass'],
    ]);
    expect(out.ok).toBe(true);
    expect(report('https://site.example.test', out)).toContain('result: ok');
});

it('fails on a wrong version and on flags that are off', async () => {
    const off: Handler = (m, p, b, h) =>
        p.startsWith('/api/dashboards') || p.endsWith('/views') ? [404, { code: 'flags.unavailable' }] : on(m, p, b, h);
    const out = await run({ ...base, expectVersion: '9.9.9', fetchImpl: site(off) });
    expect(out.ok).toBe(false);
    const status = Object.fromEntries(out.results.map((r) => [r.name, r.status]));
    expect(status).toMatchObject({ version: 'fail', flags: 'fail', routes: 'fail' });
    // The same site is right when it is expected dark.
    const dark = await run({ ...base, expectFlags: 'off', fetchImpl: site(off) });
    expect(dark.ok).toBe(true);
});

it('fails a plugin that is not running, skips MCP without a token, and never prints a secret', async () => {
    const down: Handler = (m, p, b, h) =>
        p === '/api/plugins'
            ? [
                  200,
                  {
                      installed: [
                          {
                              id: 'p',
                              enabled: true,
                              mode: 'service',
                              state: 'starting',
                              running: 0,
                              egress: { hosts: [] },
                          },
                      ],
                  },
              ]
            : on(m, p, b, h);
    const out = await run({ ...base, mcpToken: undefined, fetchImpl: site(down) });
    const status = Object.fromEntries(out.results.map((r) => [r.name, r.status]));
    expect(status).toMatchObject({ mcp: 'skip', plugins: 'fail' });
    expect(out.ok).toBe(false);
    expect(report(base.site, out)).not.toMatch(/agt_x|cb\.session_token/);
});

it('fails without a test identity and when the site does not answer', async () => {
    const out = await run({ site: base.site, fetchImpl: site(on) });
    expect(out.ok).toBe(false);
    const dead = await run({
        ...base,
        fetchImpl: async () => {
            throw new TypeError('connect failed');
        },
    });
    expect(dead.ok).toBe(false);
    expect(dead.results[0]?.detail).toContain('no answer');
});

it('classifies a flag from its route and reads secrets from files', () => {
    expect(flagState(404, 'flags.unavailable')).toBe('off');
    expect(flagState(404, 'dataspace.not_found')).toBe('on');
    expect(flagState(401, 'sign_in')).toBe('unknown');
    const env = { X_FILE: '/p', Y: ' v \nsecond' };
    expect(secretFrom(env, 'X', () => 'tok\n')).toBe('tok');
    expect(secretFrom(env, 'Y')).toBe('v');
    expect(secretFrom({}, 'Z')).toBeUndefined();
});

it('takes a clear-text URL only on loopback', () => {
    expect(parse(['https://a.example.test/x', '--expect-version', 'v1.0.0'])).toMatchObject({
        site: 'https://a.example.test',
        expectVersion: '1.0.0',
    });
    expect(parse(['http://127.0.0.1:4310']).site).toBe('http://127.0.0.1:4310');
    expect(() => parse(['http://a.example.test'])).toThrow(/https/);
    expect(() => parse([])).toThrow();
    expect(() => parse(['https://a.example.test', '--expect-flags', 'x'])).toThrow();
});
