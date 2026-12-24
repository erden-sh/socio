// The Plugins list's run state (CB-422): a service the runtime reports is
// shown as it is; one it has no service for yet is still starting; one the
// runtime didn't answer about is a problem, not a service forever starting.
import { Hono } from 'hono';
import { expect, it } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';

import { pluginRoutes } from '../src/server/plugins/routes.js';
import type { PluginService } from '../src/server/plugins/service.js';

const pinned = `example/plugin@sha256:${'ab'.repeat(32)}`;

function routes(status: (id: string) => Promise<unknown>) {
    const row = (id: string, enabled = true) => ({
        id,
        version: '1.0.0',
        enabled,
        display: 'tab',
        config: {},
        permissions: [],
        manifest: { id, name: id, version: '1.0.0', service: { image: pinned, port: 8080 } },
        replicas: 3,
        audience: 'admins',
        mode: 'service',
        revision: 'a'.repeat(64),
    });
    const rows = [row('acme-up'), row('acme-new'), row('acme-lost'), row('acme-off', false)];
    const plugins = {
        list: () => rows,
        get: (id: string) => rows.find((r) => r.id === id),
        catalogEntries: () => [],
        catalogProblems: () => [],
        status,
        origin: () => '',
        egress: () => ({ hosts: [], settings: [] }),
        derivedConfig: () => ({}),
        catalogUpdate: () => undefined,
        updateReview: () => undefined,
        autoUpdatePolicy: () => undefined,
        rollbackPlan: () => undefined,
        autoUpdateStop: () => undefined,
    } as unknown as PluginService;
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
        c.set('user', { id: 'u-admin', name: 'admin', role: 'admin' });
        await next();
    });
    app.route('/api', pluginRoutes(plugins, {} as never, { audit: () => undefined }));
    return app;
}

it('reports running, starting and failed from what the runtime answered', async () => {
    const app = routes(async (id) => {
        if (id === 'acme-up') {
            return { running: 2, replicas: 3, state: 'starting' };
        }
        if (id === 'acme-lost' || id === 'acme-off') {
            throw new Error('runtime unreachable');
        }
        return undefined;
    });
    const list = (await (await app.request('/api/plugins')).json()) as {
        installed: { id: string; running: number; state: string }[];
    };
    expect(list.installed.map(({ id, running, state }) => ({ id, running, state }))).toEqual([
        { id: 'acme-up', running: 2, state: 'starting' },
        { id: 'acme-new', running: 0, state: 'starting' },
        { id: 'acme-lost', running: 0, state: 'failed' },
        // Disabled is stopped, whatever the runtime said.
        { id: 'acme-off', running: 0, state: 'stopped' },
    ]);
});
