import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { migrateDatabase } from '@socio/data/migrate';
import { AGENT_CLIENTS_TABLE } from '@socio/foundation/agents/oauth';

import type { CimdOptions } from '../src/server/agents/contract.js';
import type { createApp } from '../src/server/app.js';
import { CLIENT_IP_HEADER, type BetterAuthProvider } from '../src/server/auth/better-auth.js';
import { authFromEnv } from '../src/server/composition/auth.js';
import { schemas } from '../src/server/modules/index.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

// Connected agents' sign-in (docs/I18N.md, "Error codes"). The OAuth
// endpoints (`/api/auth/oauth2/authorize`, `/token`, `/revoke`) answer in
// OAuth's own wire format (RFC 6749, RFC 7009), which is a protocol: Socio
// passes the plugin's answer on byte for byte and adds no `code`. The
// consent screen (`/api/agent-consent`) is Socio's own, and hides why an
// approval can't go on: a query this server didn't sign and a signed one for
// a client it doesn't have share one English answer, so they share one code.

const ORIGIN = 'http://localhost:4310';
const MCP = `${ORIGIN}/mcp`;
const PASSWORD = 'correct-horse-battery';
const CLIENT = 'https://client.example/oauth/metadata.json';
const MISSING_CLIENT = 'https://client.example/oauth/missing.json';
const REDIRECT = 'http://127.0.0.1:33418/callback';
const PUBLIC = '93.184.216.34';

const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const authorizeQuery = (overrides: Record<string, string | undefined> = {}) =>
    new URLSearchParams(
        Object.entries({
            response_type: 'code',
            client_id: CLIENT,
            redirect_uri: REDIRECT,
            scope: 'issues:read offline_access',
            state: 'state-123',
            code_challenge: pkce().challenge,
            code_challenge_method: 'S256',
            resource: MCP,
            ...overrides,
        }).filter(([, value]) => value !== undefined) as [string, string][],
    ).toString();

/** What the OAuth answer is made of, to compare byte for byte. */
const wire = async (response: Response) => ({
    status: response.status,
    contentType: response.headers.get('content-type'),
    location: response.headers.get('location'),
    cacheControl: response.headers.get('cache-control'),
    wwwAuthenticate: response.headers.get('www-authenticate'),
    body: await response.text(),
});

describe('connected agents’ sign-in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-oauth-answers-'));
    const path = join(dir, 'brain.sqlite');
    let app: ReturnType<typeof createApp>;
    let provider: BetterAuthProvider;
    let dispose: () => Promise<void>;
    let server: http.Server;
    let cookie = '';

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        migrateDatabase(path, schemas, { backupDirectory: join(dir, 'backups') });
        // The client's metadata document, served locally: the stub DNS names
        // the host and the request comes here, never out.
        server = http.createServer((request, response) => {
            if (`https://${request.headers.host}${request.url}` !== CLIENT) {
                response.writeHead(404).end();
                return;
            }
            response.writeHead(200, { 'content-type': 'application/json' }).end(
                JSON.stringify({
                    client_id: CLIENT,
                    client_name: 'Test agent',
                    redirect_uris: [REDIRECT],
                    token_endpoint_auth_method: 'none',
                }),
            );
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = (server.address() as AddressInfo).port;
        const cimd: CimdOptions = {
            lookup: async (hostname) => {
                if (hostname !== 'client.example') {
                    throw new Error('ENOTFOUND');
                }
                return [{ address: PUBLIC, family: 4 }];
            },
            request: (url, _address, signal) =>
                new Promise<IncomingMessage>((resolve, reject) => {
                    const request = http.request(
                        {
                            host: '127.0.0.1',
                            port,
                            path: `${url.pathname}${url.search}`,
                            headers: { host: url.host },
                            signal,
                        },
                        resolve,
                    );
                    request.on('error', reject);
                    request.end();
                }),
        };
        const auth = authFromEnv(
            {
                AUTH_PROVIDER: 'betterauth',
                APP_ORIGIN: ORIGIN,
                SESSION_SECRET: 'agent-oauth-answers-secret-0123456789',
                AUTH_TRUST_PROXY: 'true',
            },
            '127.0.0.1',
            {
                database: path,
                hasher: {
                    hash: async (password: string) => `test:${password}`,
                    verify: async ({ hash, password }: { hash: string; password: string }) =>
                        hash === `test:${password}`,
                },
                cimd,
            },
        );
        provider = auth.provider as BetterAuthProvider;
        ({ app, dispose } = await makeTestRuntime({
            database: path,
            config: { baseUrl: 'https://model.invalid', data: { userDataDir: dir } },
            app: { config: { mode: 'live', baseUrl: 'https://model.invalid' }, origin: [ORIGIN], auth },
        }));
        await provider.start();
        await provider.createAccount({ email: 'ada@example.test', name: 'Ada', role: 'admin', password: PASSWORD });
        const signIn = await call('POST', '/api/auth/sign-in/email', {
            body: { email: 'ada@example.test', password: PASSWORD },
        });
        expect(signIn.status).toBe(200);
        cookie = signIn.headers
            .getSetCookie()
            .map((line) => line.split(';')[0])
            .join('; ');
    });
    afterAll(async () => {
        provider.close();
        await dispose();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    let ip = 0;
    /** Each call from its own address, so no rate limit answers instead. */
    const nextIp = () => `10.3.${Math.floor(++ip / 250)}.${ip % 250}`;
    const call = (
        method: string,
        target: string,
        options: { body?: unknown; form?: Record<string, string>; signedIn?: boolean } = {},
    ) =>
        app.request(target, {
            method,
            headers: {
                origin: ORIGIN,
                'x-forwarded-for': nextIp(),
                ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
                ...(options.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
                ...(options.signedIn ? { cookie } : {}),
            },
            ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
            ...(options.form ? { body: new URLSearchParams(options.form).toString() } : {}),
        });

    describe('the OAuth endpoints: the plugin’s answers, passed on byte for byte', () => {
        /** The same request, as an agent sends it: through Socio, then straight to the plugin. */
        const both = async (method: 'GET' | 'POST', target: string, form?: Record<string, string>) => {
            const address = nextIp();
            const init = (headers: Record<string, string>): RequestInit => ({
                method,
                headers: {
                    ...headers,
                    ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
                },
                ...(form ? { body: new URLSearchParams(form).toString() } : {}),
            });
            const viaSocio = await wire(await app.request(target, init({ 'x-forwarded-for': address })));
            const plugin = await (
                await provider.auth()
            ).handler(new Request(`${ORIGIN}${target}`, init({ [CLIENT_IP_HEADER]: address })));
            return { viaSocio, plugin: await wire(plugin) };
        };

        const requests: [string, 'GET' | 'POST', string, Record<string, string>?][] = [
            [
                'authorize: an unknown client',
                'GET',
                `/api/auth/oauth2/authorize?${authorizeQuery({ client_id: MISSING_CLIENT })}`,
            ],
            [
                'authorize: a client id that is not a metadata URL',
                'GET',
                `/api/auth/oauth2/authorize?${authorizeQuery({ client_id: 'not-a-url' })}`,
            ],
            [
                'authorize: a redirect URI the document does not list',
                'GET',
                `/api/auth/oauth2/authorize?${authorizeQuery({ redirect_uri: 'https://elsewhere.example/cb' })}`,
            ],
            [
                'authorize: no PKCE',
                'GET',
                `/api/auth/oauth2/authorize?${authorizeQuery({ code_challenge: undefined, code_challenge_method: undefined })}`,
            ],
            ['authorize: no parameters', 'GET', '/api/auth/oauth2/authorize'],
            [
                'token: a code that was never issued',
                'POST',
                '/api/auth/oauth2/token',
                {
                    grant_type: 'authorization_code',
                    code: 'never-issued',
                    redirect_uri: REDIRECT,
                    client_id: CLIENT,
                    code_verifier: pkce().verifier,
                    resource: MCP,
                },
            ],
            [
                'token: an unknown client',
                'POST',
                '/api/auth/oauth2/token',
                { grant_type: 'refresh_token', refresh_token: 'never-issued', client_id: MISSING_CLIENT },
            ],
            [
                'token: a grant type it does not support',
                'POST',
                '/api/auth/oauth2/token',
                { grant_type: 'password', client_id: CLIENT },
            ],
            ['token: nothing', 'POST', '/api/auth/oauth2/token', {}],
            [
                'revoke: a token it never issued',
                'POST',
                '/api/auth/oauth2/revoke',
                { token: 'never-issued', client_id: CLIENT },
            ],
            ['revoke: no token', 'POST', '/api/auth/oauth2/revoke', { client_id: CLIENT }],
        ];

        it.each(requests)('%s', async (_name, method, target, form) => {
            // Once first, so the client is registered (or not) both times alike.
            await both(method, target, form);
            const { viaSocio, plugin } = await both(method, target, form);
            expect(viaSocio).toEqual(plugin);
            expect(viaSocio.status).toBeGreaterThanOrEqual(200);
            if (viaSocio.contentType?.includes('application/json') && viaSocio.status >= 400) {
                // OAuth's shape, never Socio's: no `code` is added to a protocol answer.
                const body = JSON.parse(viaSocio.body) as Record<string, unknown>;
                expect(body).toHaveProperty('error');
                expect(body).not.toHaveProperty('code');
            }
        });

        it('has a refusal among them for each endpoint', async () => {
            const refusals = new Set<string>();
            for (const [, method, target, form] of requests) {
                const { viaSocio } = await both(method, target, form);
                const location = viaSocio.location ? new URL(viaSocio.location, ORIGIN) : undefined;
                if (viaSocio.status >= 400 || location?.searchParams.has('error')) {
                    refusals.add(new URL(target, ORIGIN).pathname);
                }
            }
            expect([...refusals].sort()).toEqual([
                '/api/auth/oauth2/authorize',
                '/api/auth/oauth2/revoke',
                '/api/auth/oauth2/token',
            ]);
        });
    });

    describe('the consent screen: a query it didn’t sign and an unknown client answer alike', () => {
        /** The consent screen's signed query for CLIENT, as authorize sends the person there. */
        const signedQuery = async () => {
            const response = await call('GET', `/api/auth/oauth2/authorize?${authorizeQuery()}`, { signedIn: true });
            const location = new URL(response.headers.get('location') ?? '', ORIGIN);
            expect(location.pathname).toBe('/connect');
            return location.search.slice(1);
        };

        type Seen = { status: number; error: unknown; code: unknown; keys: string[] };
        const seen = async (response: Response): Promise<Seen> => {
            const body = (await response.json()) as Record<string, unknown>;
            return { status: response.status, error: body.error, code: body.code, keys: Object.keys(body).sort() };
        };
        const asked = async (query: string) => [
            await seen(await call('GET', `/api/agent-consent?query=${encodeURIComponent(query)}`, { signedIn: true })),
            await seen(await call('POST', '/api/agent-consent', { body: { query, accept: true }, signedIn: true })),
            await seen(await call('POST', '/api/agent-consent', { body: { query, accept: false }, signedIn: true })),
        ];

        it('answers 400 auth.consent_expired both ways, on the screen and its approval or denial', async () => {
            // A query this server didn't sign: a valid one with its signature changed.
            const valid = new URLSearchParams(await signedQuery());
            const sig = valid.get('sig') ?? '';
            expect(sig).not.toBe('');
            valid.set('sig', `${sig.slice(0, -2)}${sig.endsWith('AA') ? 'BB' : 'AA'}`);
            const unsigned = await asked(valid.toString());

            // A query this server signed, for a client it no longer has.
            const query = await signedQuery();
            const db = new DatabaseSync(path);
            try {
                db.prepare(`DELETE FROM "${AGENT_CLIENTS_TABLE}" WHERE "clientId" = ?`).run(CLIENT);
            } finally {
                db.close();
            }
            const unknown = await asked(query);

            const expected: Seen = {
                status: 400,
                error: 'This approval has expired or is not valid. Connect again from your agent.',
                code: 'auth.consent_expired',
                keys: ['code', 'error'],
            };
            expect(unsigned).toEqual([expected, expected, expected]);
            expect(unknown).toEqual(unsigned);
        });
    });
});
