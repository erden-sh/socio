// A plugin runtime's error text reaches the admin's answer and the server log
// only after redaction: a refusal or failure that echoes a credential (a
// registry login, a bearer token, a URL with a password) must not carry it out.
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';

import { DataError } from '@socio/foundation/dataspace/data-error';
import type { AppEnv } from '@socio/foundation/http/app-env';

import { pluginRoutes } from '../src/server/plugins/routes.js';
import { PluginError, type PluginService } from '../src/server/plugins/service.js';

const SECRET = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const MESSAGE = `pull refused for https://deploy:hunter2-registry-pass@registry.example.test/acme (Authorization: Bearer ${SECRET})`;

function app(error: Error) {
    const plugins = {
        setEnabled: async () => {
            throw error;
        },
    } as unknown as PluginService;
    const routes = new Hono<AppEnv>();
    routes.use('*', async (c, next) => {
        c.set('user', { id: 'u-admin', name: 'admin', role: 'admin' });
        await next();
    });
    routes.route('/api', pluginRoutes(plugins, {} as never, { audit: () => {} }));
    return routes;
}

afterEach(() => {
    vi.restoreAllMocks();
});

it('redacts credentials in a runtime refusal before the admin sees it', async () => {
    const answer = await app(Object.assign(new Error(MESSAGE), { status: 400 })).request(
        '/api/plugins/acme-notes/enable',
        { method: 'POST' },
    );
    expect(answer.status).toBe(409);
    const text = JSON.stringify(await answer.json());
    expect(text).toContain('pull refused');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('hunter2-registry-pass');
});

it('redacts credentials in an unexpected failure before it is logged', async () => {
    const logged: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        logged.push(args);
    });
    const answer = await app(Object.assign(new Error(MESSAGE), { status: 500 })).request(
        '/api/plugins/acme-notes/enable',
        { method: 'POST' },
    );
    expect(answer.status).toBe(502);
    const log = JSON.stringify(logged);
    expect(log).toContain('pull refused');
    expect(log).not.toContain(SECRET);
    expect(log).not.toContain('hunter2-registry-pass');
});

// docs/I18N.md "Error codes": each refusal answers its code beside the English.
it('answers a refusal with its code and params, and a runtime message with a generic code', async () => {
    const enable = async (error: Error) => {
        const answer = await app(error).request('/api/plugins/acme-notes/enable', { method: 'POST' });
        return { status: answer.status, body: await answer.json() };
    };
    expect(
        await enable(new PluginError('Unknown setting color.', 400, 'plugins.setting_unknown', { key: 'color' })),
    ).toEqual({
        status: 400,
        body: { error: 'Unknown setting color.', code: 'plugins.setting_unknown', params: { key: 'color' } },
    });
    // The data space's own code and params pass through; one without a code reads as a binding refused.
    expect(
        await enable(new DataError('No dataset sales.', 404, 'dataspace.dataset_not_found', { name: 'sales' })),
    ).toEqual({
        status: 404,
        body: { error: 'No dataset sales.', code: 'dataspace.dataset_not_found', params: { name: 'sales' } },
    });
    expect(await enable(new DataError('Refused.', 409))).toEqual({
        status: 409,
        body: { error: 'Refused.', code: 'plugins.binding_refused' },
    });
    expect(await enable(Object.assign(new Error('Image not allowed.'), { status: 403 }))).toEqual({
        status: 409,
        body: { error: 'Image not allowed.', code: 'plugins.runtime_refused' },
    });
    expect(await enable(Object.assign(new Error('Docker is down.'), { status: 503 }))).toEqual({
        status: 503,
        body: { error: 'Docker is down.', code: 'plugins.runtime_unavailable' },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await enable(new Error('boom'))).toEqual({
        status: 502,
        body: {
            error: 'The plugin could not be updated. The server log has the details.',
            code: 'plugins.update_failed',
        },
    });
});
