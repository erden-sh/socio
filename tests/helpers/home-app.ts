import { vi } from 'vitest';

import type { User } from '@socio/shared/types';

import { createApp } from '../../src/server/app.js';
import { MockAuthProvider } from '../../src/server/auth/mock.js';
import type { PlatformConfig } from '../../src/server/composition/config.js';

import { LocalAgentRunner, Runner } from './runners.js';
import { Store, WorkspaceStore } from './stores.js';
import { testAuth } from './test-auth.js';
import { testDatabase } from './test-database.js';
import { startWithTestPlatform } from './test-platform.js';

// The app with three mock people, for Home's routes (socio-196).
const USERS: User[] = [
    { id: 'olga', name: 'Olga', role: 'admin' },
    { id: 'alice', name: 'Alice', role: 'admin' },
    { id: 'bob', name: 'Bob', role: 'member' },
];
const CONFIG: PlatformConfig = {
    baseUrl: '',
    apiKey: '',
    model: '',
    voiceName: 'marin',
    runtimeUrl: '',
    sessionSecret: 'home-routes-session-secret-0123456789',
};
const cleanup: Array<() => unknown> = [];
/** Call after each test. */
export async function closeHomeApps() {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
    vi.restoreAllMocks();
}

export async function homeApp() {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => logs.push(line));
    const db = testDatabase();
    const store = new Store(testDatabase());
    const runs = testDatabase();
    const workspace = new WorkspaceStore(db);
    // The server's graph and runtime: the operator's routes read page
    // search through it (appHandle).
    const { runtime, edge, platform } = await startWithTestPlatform({
        db,
        store,
        workspace,
        config: CONFIG,
        runner: new LocalAgentRunner(runs),
        auth: testAuth(),
    });
    cleanup.push(async () => {
        await platform.stop();
        await runtime.dispose();
        store.close();
        workspace.close();
    });
    const app = createApp({
        store,
        runner: new Runner(store, { mode: 'live', baseUrl: '' }),
        config: { mode: 'live', baseUrl: '' },
        edge,
        auth: {
            provider: new MockAuthProvider(USERS, 'secret-0123456789abcdef-xyz'),
            secureCookies: false,
        },
        runtime,
    });
    const call =
        (headers: Record<string, string>) =>
        (path: string, method = 'GET', body?: unknown) =>
            app.request(`/api${path}`, {
                method,
                headers: {
                    ...headers,
                    ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
    const as = async (userId: string) => {
        const login = await app.request('/api/auth/mock/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId }),
        });
        return call({ cookie: login.headers.get('set-cookie')!.split(';')[0]! });
    };
    for (const user of USERS) {
        workspace.recordUser(user);
    }
    return { app, db, runs, platform, workspace, as, call, logs };
}
export const json = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
