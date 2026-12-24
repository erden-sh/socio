// A catalog's token saved as a Socio Secret through the whole app (socio-7):
// the secrets service's own refusals reach the admin as they are.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_MOCK_USERS } from '../src/server/auth/config.js';
import { MockAuthProvider } from '../src/server/auth/mock.js';

import { makeTestRuntime } from './helpers/test-runtime.js';

const SECRET = 'plugin-catalog-secrets-test-0123456789';
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

async function world() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-catalog-secrets-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const { app, platform, dispose } = await makeTestRuntime({
        config: {
            sessionSecret: SECRET,
            data: { userDataDir: dir },
            plugins: {
                catalogs: [],
                catalogSources: { origins: ['https://catalog.example.com'], suffixes: [] },
            },
        },
        app: { auth: { provider: new MockAuthProvider(DEFAULT_MOCK_USERS, SECRET), secureCookies: false } },
    });
    cleanup.push(dispose);
    platform.context.log = () => {};
    const login = await app.request('/api/auth/mock/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'alice' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const call = async (method: string, path: string, body?: unknown) => {
        const response = await app.request(`/api${path}`, {
            method,
            headers: { cookie, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    return { platform, call };
}

it('answers the secrets quota as the secrets service does, and adds nothing', async () => {
    const { platform, call } = await world();
    // The workspace holds the most secrets it may: the real create refuses the next one.
    vi.spyOn(platform.workspaceSecrets.repository, 'liveCount').mockReturnValue(500);
    const fetches = vi.spyOn(globalThis, 'fetch');
    const answer = await call('POST', '/plugins/catalogs', {
        url: 'https://catalog.example.com/private.json',
        secretName: 'CATALOG_PRIVATE_TOKEN',
        token: 'fake-catalog-token',
    });
    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({
        error: 'At most 500 secrets.',
        code: 'workspace-secrets.limit',
        params: { max: 500 },
    });
    expect(platform.workspaceSecrets.platformHas('CATALOG_PRIVATE_TOKEN')).toBe(false);
    expect(((await call('GET', '/plugins/catalogs')).body.catalogs as unknown[]).length).toBe(0);
    expect(fetches).not.toHaveBeenCalled();
});
