import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { pluginHealthTest, swarmServiceBody } from '@socio/shared/plugins/plugin-service';

import { LOOPBACK_TLS } from './fixtures/loopback-tls.js';

// The plugin healthcheck runs as `node -e <script>` in the service's
// container. These tests run that exact script against a real listener.
// 3659 is in the app port range (3000 to 3999) and on the Fetch standard's
// blocked-port list: a fetch check failed there every time ("bad port").

const BLOCKED_PORT = 3659;

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
});

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A listener on 127.0.0.1; `port` 0 picks a free one. Rejects with the listen error. */
async function listen(port: number, handler: Handler) {
    const server = createServer(handler);
    server.listen(port, '127.0.0.1');
    await Promise.race([once(server, 'listening'), once(server, 'error').then(([error]) => Promise.reject(error))]);
    servers.push(server);
    return (server.address() as AddressInfo).port;
}

/** Runs the generated command as Docker would (exec form, no shell). */
function runCheck(test: string[], env: Record<string, string> = {}) {
    expect(test.slice(0, 3)).toEqual(['CMD', 'node', '-e']);
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        execFile(
            process.execPath,
            ['-e', test[3]!],
            { env: { PATH: process.env.PATH ?? '', ...env }, timeout: 10_000 },
            (error, stdout, stderr) => {
                const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
                resolve({ code, stdout, stderr });
            },
        );
    });
}

describe('plugin healthcheck command', () => {
    it(`passes against an app on port ${BLOCKED_PORT}, which fetch refuses`, async (context) => {
        let port: number;
        try {
            port = await listen(BLOCKED_PORT, (req, res) => {
                res.writeHead(req.url === '/healthz' ? 200 : 404).end('ok');
            });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
                context.skip(`port ${BLOCKED_PORT} is in use on this host, so the test cannot listen on it`);
            }
            throw error;
        }
        // With PORT unset, the label port in the script; with PORT set, PORT.
        expect(await runCheck(pluginHealthTest(port, '/healthz'))).toEqual({ code: 0, stdout: '', stderr: '' });
        expect(await runCheck(pluginHealthTest(1, '/healthz'), { PORT: String(port) })).toMatchObject({ code: 0 });
        expect((await runCheck(pluginHealthTest(port, '/missing'))).code).toBe(1);
    });

    it('keeps the fetch check rules: a final 2xx is healthy, redirects are followed', async () => {
        const port = await listen(0, (req, res) => {
            const url = new URL(req.url ?? '/', 'http://x');
            const status = Number(url.searchParams.get('status') ?? '200');
            if (url.pathname === '/hop') {
                const left = Number(url.searchParams.get('left'));
                res.writeHead(left > 0 ? 302 : 200, { location: `/hop?left=${left - 1}` }).end();
                return;
            }
            if (url.pathname === '/redirect') {
                res.writeHead(status, { location: '/ok' }).end();
                return;
            }
            if (url.pathname === '/ok') {
                res.writeHead(200).end('ok');
                return;
            }
            if (url.pathname === '/no-content') {
                res.writeHead(204).end();
                return;
            }
            if (url.pathname === '/not-modified') {
                res.writeHead(304).end();
                return;
            }
            if (url.pathname === '/redirect-https') {
                res.writeHead(302, { location: `https://127.0.0.1:${req.socket.localPort}/ok` }).end();
                return;
            }
            if (url.pathname === '/bad-location') {
                res.writeHead(302, { location: 'http://[' }).end();
                return;
            }
            res.writeHead(url.pathname === '/error' ? 500 : 404).end();
        });
        const code = async (path: string) => (await runCheck(pluginHealthTest(port, path))).code;
        expect(await code('/ok')).toBe(0);
        expect(await code('/no-content')).toBe(0);
        expect(await code('/error')).toBe(1);
        expect(await code('/missing')).toBe(1);
        expect(await code('/not-modified')).toBe(1);
        expect(await runCheck(pluginHealthTest(port, '/bad-location'))).toEqual({ code: 1, stdout: '', stderr: '' });
        // fetch tried TLS against this plain listener and failed; node:http
        // refuses https outright. Either way: unhealthy, with no output.
        expect(await runCheck(pluginHealthTest(port, '/redirect-https'))).toEqual({ code: 1, stdout: '', stderr: '' });
        for (const status of [301, 302, 303, 307, 308]) {
            expect(await code(`/redirect?status=${status}`)).toBe(0);
        }
        expect(await code('/redirect?status=300')).toBe(1);
        // fetch follows at most 20 redirects.
        expect(await code('/hop?left=20')).toBe(0);
        expect(await code('/hop?left=21')).toBe(1);
    });

    it('follows a redirect to a trusted https endpoint, and refuses an untrusted one', async () => {
        const tls = createHttpsServer({ key: LOOPBACK_TLS.key, cert: LOOPBACK_TLS.cert }, (req, res) => {
            res.writeHead(req.url === '/ok' ? 200 : 500).end();
        });
        tls.listen(0, '127.0.0.1');
        await once(tls, 'listening');
        servers.push(tls);
        const tlsPort = (tls.address() as AddressInfo).port;
        const port = await listen(0, (req, res) => {
            res.writeHead(302, {
                location: `https://127.0.0.1:${tlsPort}${req.url === '/to-error' ? '/error' : '/ok'}`,
            });
            res.end();
        });
        const dir = mkdtempSync(join(tmpdir(), 'plugin-health-'));
        dirs.push(dir);
        const ca = join(dir, 'ca.pem');
        writeFileSync(ca, LOOPBACK_TLS.cert);
        const trusted = { NODE_EXTRA_CA_CERTS: ca };
        expect(await runCheck(pluginHealthTest(port, '/to-ok'), trusted)).toEqual({ code: 0, stdout: '', stderr: '' });
        expect((await runCheck(pluginHealthTest(port, '/to-error'), trusted)).code).toBe(1);
        // Without the CA, the certificate is not trusted, as with fetch.
        expect(await runCheck(pluginHealthTest(port, '/to-ok'))).toEqual({ code: 1, stdout: '', stderr: '' });
    });

    it('fails, with no output, when nothing listens', async () => {
        // The calling end of an open connection keeps its port and refuses
        // callers. A port just freed may go to another test's server, which answers.
        const caller = connect(await listen(0, (_req, res) => res.end()), '127.0.0.1');
        await once(caller, 'connect');
        const port = caller.localPort!;
        expect(await runCheck(pluginHealthTest(port, '/healthz'))).toEqual({ code: 1, stdout: '', stderr: '' });
    });

    it(`is the command a plugin service on port ${BLOCKED_PORT} gets`, () => {
        const body = swarmServiceBody({
            id: 'tracker',
            image: 'registry.example.com/tracker@sha256:' + 'a'.repeat(64),
            spec: { image: 'registry.example.com/tracker', port: BLOCKED_PORT, healthcheck: { path: '/healthz' } },
            replicas: 1,
            networkId: 'net-1',
            proof: 'proof',
        });
        expect(body.TaskTemplate.ContainerSpec.Healthcheck.Test).toEqual(pluginHealthTest(BLOCKED_PORT, '/healthz'));
        expect(body.TaskTemplate.ContainerSpec.Healthcheck.Test[3]).not.toContain('fetch');
    });
});
