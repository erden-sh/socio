// A file catalog written for a newer Socio: one entry this build can't read
// is skipped with a problem, never the whole catalog at boot; `minSocio` says
// which release an entry needs, read before any other field.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import type { User } from '@socio/shared/types';

import { MemoryDocker } from '../../src/apps-runtime/docker.js';
import { SwarmIdentityDelivery } from '../../src/apps-runtime/identity-delivery.js';
import { PluginServices } from '../../src/apps-runtime/services.js';
import {
    catalogsFromEnv,
    loadCatalog,
    parseManifest,
    pluginOAuthScopes,
    readCatalog,
} from '../../src/server/plugins/catalog.js';
import { PluginService } from '../../src/server/plugins/service.js';
import { releaseData } from '../../src/server/updates/releases.js';
import { staticAuth } from '../fixtures/static-auth.js';
import { testDatabase } from '../helpers/test-database.js';
import { makeTestRuntime } from '../helpers/test-runtime.js';

const SECRET = 'runtime-secret-runtime-secret-32';
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const ada: User = { id: 'ada', name: 'Ada', role: 'admin' };

/** A third-party service plugin's manifest, as a catalog file lists it. */
function entry(id: string, patch: Record<string, unknown> = {}) {
    return {
        id,
        name: `Plugin ${id}`,
        version: '1.0.0',
        author: 'Elsewhere',
        description: 'A third-party plugin.',
        display: 'tab',
        permissions: [],
        service: { image: `company-brain-plugin-${id}@sha256:${'cd'.repeat(32)}`, port: 8080 },
        ...patch,
    };
}

function catalogFile(plugins: unknown[]) {
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-compat-'));
    const path = join(dir, 'catalog.json');
    writeFileSync(path, JSON.stringify({ plugins }));
    return path;
}

function service(db: ReturnType<typeof testDatabase>, engine: MemoryDocker, path: string, lines: string[]) {
    const runtime = new PluginServices(engine, {
        allow: ['company-brain-plugin-'],
        maxReplicas: 5,
        secret: SECRET,
        pull: false,
        identity: new SwarmIdentityDelivery(engine),
    });
    return new PluginService(db, {
        catalogs: [{ kind: 'file', path }],
        socioVersion: '0.69.0',
        settings: appsSettingsFromEnv({ APPS_HOST: 'apps.example' }, 'https://brain.example')!,
        runtimeToken: SECRET,
        ingress: { host: '127.0.0.1', port: 4331 },
        runtime: {
            provisionService: (id, spec, identity) => runtime.ensure(id, spec, identity),
            scaleService: (id, replicas) => runtime.scale(id, replicas),
            removeService: (id) => runtime.remove(id),
            serviceStatus: (id) => runtime.status(id),
        },
        parentOrigin: 'https://brain.example',
        users: () => [ada],
        log: (line) => lines.push(line),
    });
}

it('skips one entry with a field this build does not know, and offers the rest (was: boot failed)', () => {
    // v0.68.5 threw "field hostAccess is not allowed" from the PluginService
    // constructor and from the connected agents' scopes (Better Auth's
    // settings), so the app exited at boot. Now only that entry is skipped.
    const path = catalogFile([
        entry('first'),
        entry('newer', { futureField: { issues: 'read' } }),
        entry('last', {
            permissions: ['notes:read'],
            mcp: { tools: [{ name: 'look', description: 'Looks.', scope: 'notes:read' }] },
        }),
    ]);
    const { offers, problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.0' });
    expect([...offers.keys()]).toEqual(['first', 'last']);
    expect(problems).toEqual([
        {
            catalog: path,
            entry: 2,
            id: 'newer',
            kind: 'invalid',
            reason: `Entry 2 (newer): ${path} field futureField is not allowed.`,
        },
    ]);
    // The boot path Better Auth takes reads the same catalog without throwing.
    const env = { PLUGIN_CATALOGS: `file:${path}` };
    expect(pluginOAuthScopes(catalogsFromEnv(env), { socioVersion: '0.69.0' }).scopes).toEqual(['plugins:last:read']);
    // The service starts, offers the others, and logs the problem once.
    const lines: string[] = [];
    const db = testDatabase();
    cleanup.push(() => db.close());
    const plugins = service(db, new MemoryDocker(), path, lines);
    expect(plugins.catalogEntries().map((manifest) => manifest.id)).toEqual(['first', 'last']);
    expect(plugins.catalogProblems()).toEqual(problems.map((problem) => ({ ...problem, catalogId: 'env-1' })));
    expect(lines.filter((line) => line.includes('skipped a catalog entry'))).toEqual([
        `Plugins: skipped a catalog entry. Entry 2 (newer): ${path} field futureField is not allowed. It may need a newer Socio; the plugin should set minSocio.`,
    ]);
});

it('never accepts a banned key, and names no id it cannot read', () => {
    const path = catalogFile([
        entry('ok'),
        entry('bad', { privileged: true }),
        entry('worse', { service: { image: entry('worse').service.image, port: 8080, networkMode: 'host' } }),
        { ...entry('NOT AN ID'), futureField: 1 },
        'not an object',
    ]);
    const { offers, problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.0' });
    expect([...offers.keys()]).toEqual(['ok']);
    expect(problems.map(({ entry: at, id, kind }) => ({ at, id, kind }))).toEqual([
        { at: 2, id: 'bad', kind: 'invalid' },
        { at: 3, id: 'worse', kind: 'invalid' },
        { at: 4, id: undefined, kind: 'invalid' },
        { at: 5, id: undefined, kind: 'invalid' },
    ]);
    expect(problems[1]!.reason).toMatch(/must not set networkMode/);
    // A minimum the build meets doesn't let a banned key through either.
    const met = catalogFile([entry('bad', { minSocio: '0.1.0', privileged: true })]);
    expect(readCatalog([{ kind: 'file', path: met }], { socioVersion: '0.69.0' }).offers.size).toBe(0);
});

it('skips an entry whose minSocio is above this build, before checking its other fields', () => {
    const path = catalogFile([
        entry('later', { minSocio: '0.70.0', fieldOf070: { anything: true } }),
        entry('major', { minSocio: '1.0.0' }),
        entry('today'),
    ]);
    const { offers, problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.3' });
    expect([...offers.keys()]).toEqual(['today']);
    expect(problems).toEqual([
        {
            catalog: path,
            entry: 1,
            id: 'later',
            kind: 'needs_socio',
            minSocio: '0.70.0',
            reason: `Entry 1 (later) of ${path} needs Socio 0.70.0 or later; this build is 0.69.3.`,
        },
        {
            catalog: path,
            entry: 2,
            id: 'major',
            kind: 'needs_socio',
            minSocio: '1.0.0',
            reason: `Entry 2 (major) of ${path} needs Socio 1.0.0 or later; this build is 0.69.3.`,
        },
    ]);
    // A build whose version isn't known offers no entry that sets a minimum.
    const unknown = readCatalog([{ kind: 'file', path }]);
    expect([...unknown.offers.keys()]).toEqual(['today']);
    expect(unknown.problems[0]!.reason).toMatch(/needs Socio 0\.70\.0 or later; this build is of an unknown version/);
});

it('offers an entry whose minSocio is at or below this build, and keeps the field', () => {
    const path = catalogFile([
        entry('same', { minSocio: '0.69.0' }),
        entry('older', { minSocio: '0.9.12' }),
        entry('patch', { minSocio: '0.69.2' }),
    ]);
    const { offers, problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.2' });
    expect(problems).toEqual([]);
    expect([...offers.values()].map((manifest) => [manifest.id, manifest.minSocio])).toEqual([
        ['same', '0.69.0'],
        ['older', '0.9.12'],
        ['patch', '0.69.2'],
    ]);
    // Release order, not text order: 0.10.0 is after 0.9.0.
    const ten = catalogFile([entry('ten', { minSocio: '0.10.0' })]);
    expect(loadCatalog([{ kind: 'file', path: ten }], { socioVersion: '0.9.0' }).size).toBe(0);
    expect(loadCatalog([{ kind: 'file', path: ten }], { socioVersion: '0.10.0' }).size).toBe(1);
    // A minimum that isn't a release skips the entry as invalid.
    for (const minSocio of ['>=0.69.0', '0.69', 'v0.69.0', '0.69.0-rc.1', 69, null]) {
        expect(() => parseManifest(entry('x', { minSocio }), 'catalog.json')).toThrow(
            /minSocio must be a Socio release such as 0\.69\.0/,
        );
        const bad = catalogFile([entry('x', { minSocio })]);
        expect(readCatalog([{ kind: 'file', path: bad }], { socioVersion: '0.69.0' }).problems).toMatchObject([
            { id: 'x', kind: 'invalid' },
        ]);
    }
});

it('still refuses to boot on a catalog file that is not JSON or has no plugins list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-catalog-compat-'));
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{ "plugins": [');
    expect(() => readCatalog([{ kind: 'file', path: broken }])).toThrow(/Could not read the plugin catalog/);
    const missing = join(dir, 'missing.json');
    expect(() => readCatalog([{ kind: 'file', path: missing }])).toThrow(/Could not read the plugin catalog/);
    for (const [name, body] of [
        ['list.json', '[]'],
        ['null.json', 'null'],
        ['object.json', '{ "plugins": {} }'],
    ]) {
        const path = join(dir, name);
        writeFileSync(path, body);
        expect(() => readCatalog([{ kind: 'file', path }])).toThrow(/must be \{ plugins: \[\.\.\.\] \}/);
    }
});

it('still refuses to boot on a file entry for a plugin this build ships, even one it would skip', () => {
    for (const patch of [{}, { futureField: true }, { minSocio: '0.69' }, { minSocio: '9.0.0' }]) {
        const path = catalogFile([entry('ok'), entry('social-strategy', patch)]);
        expect(() => readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.0' })).toThrow(
            /lists social-strategy, which this build already ships/,
        );
    }
});

it('takes only a plugin id string, and only a bundled id of this build as a clash', () => {
    const path = catalogFile([
        entry('constructor', { futureField: true }),
        entry('valid'),
        { ...entry('x'), id: ['social-strategy'] },
        { ...entry('x'), id: ['other'] },
    ]);
    const { offers, problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.0' });
    expect([...offers.keys()]).toEqual(['valid']);
    expect(problems.map(({ entry: at, id, kind }) => ({ at, id, kind }))).toEqual([
        { at: 1, id: 'constructor', kind: 'invalid' },
        { at: 3, id: undefined, kind: 'invalid' },
        { at: 4, id: undefined, kind: 'invalid' },
    ]);
    expect(problems[1]!.reason).toMatch(/plugin id Socio cannot route/);
    // A name on Object.prototype is an ordinary id, offered when it parses.
    const own = catalogFile([entry('constructor')]);
    expect([...loadCatalog([{ kind: 'file', path: own }]).keys()]).toEqual(['constructor']);
});

it('treats a plugin id named like an Object property as a third-party plugin everywhere', async () => {
    const db = testDatabase();
    cleanup.push(() => db.close());
    const engine = new MemoryDocker();
    const path = catalogFile([entry('constructor')]);
    const before = service(db, engine, path, []);
    await before.install('constructor');
    expect(before.get('constructor')?.mode).toBe('service');
    // The catalog moves the same digest to another repository: the install follows it.
    const moved = `company-brain-plugin-moved@sha256:${'cd'.repeat(32)}`;
    writeFileSync(path, JSON.stringify({ plugins: [entry('constructor', { service: { image: moved, port: 8080 } })] }));
    const after = service(db, engine, path, []);
    await after.reconcileAll();
    expect(after.get('constructor')?.manifest.service?.image).toBe(moved);
});

it('keeps every problem reason short, whatever its kind', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'cb-catalog-compat-')), 'd'.repeat(200), 'e'.repeat(200));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'catalog.json');
    writeFileSync(path, JSON.stringify({ plugins: [entry('later', { minSocio: '9.0.0' }), entry('odd', { x: 1 })] }));
    const { problems } = readCatalog([{ kind: 'file', path }], { socioVersion: '0.69.0' });
    expect(problems.map((problem) => problem.kind)).toEqual(['needs_socio', 'invalid']);
    for (const problem of problems) {
        expect(problem.reason.length).toBeLessThanOrEqual(300);
        expect(problem.reason).toMatch(/^Entry /);
    }
});

it('keeps an installed plugin as installed when its catalog entry is skipped', async () => {
    const db = testDatabase();
    cleanup.push(() => db.close());
    const engine = new MemoryDocker();
    const path = catalogFile([entry('kept')]);
    const before = service(db, engine, path, []);
    await before.install('kept');
    expect(before.get('kept')).toMatchObject({ version: '1.0.0', enabled: true });
    expect((await before.status('kept'))?.running).toBe(1);
    // The catalog moves on: the entry now has a field this build doesn't
    // know, and the app restarts.
    writeFileSync(
        path,
        JSON.stringify({ plugins: [entry('kept', { version: '2.0.0', futureField: true }), entry('other')] }),
    );
    const lines: string[] = [];
    const after = service(db, engine, path, lines);
    expect(after.catalogEntries().map((manifest) => manifest.id)).toEqual(['other']);
    expect(after.catalogProblems()).toMatchObject([{ id: 'kept', kind: 'invalid' }]);
    // Still installed, enabled, on the version it was, with no update offered.
    expect(after.get('kept')).toMatchObject({ version: '1.0.0', enabled: true });
    expect(after.get('kept')!.manifest.version).toBe('1.0.0');
    expect(after.catalogUpdate('kept')).toBeUndefined();
    // The plugins tick's check leaves its service running.
    await after.reconcileAll();
    expect((await after.status('kept'))?.running).toBe(1);
    expect(after.get('kept')).toMatchObject({ version: '1.0.0', enabled: true });
    // An update from the catalog is refused, as for a plugin no longer offered.
    await expect(after.updateFromCatalog('kept')).rejects.toThrow(/no longer in this instance’s catalog/);
    // It can still be disabled and enabled.
    await after.setEnabled('kept', false);
    expect(after.get('kept')?.enabled).toBe(false);
    await after.setEnabled('kept', true);
    expect(after.get('kept')?.enabled).toBe(true);
});

it('starts the app with a catalog a newer Socio wrote, and lists the problems on the Plugins page', async () => {
    const version = releaseData().version;
    const [major, minor] = version.split('.').map(Number);
    const next = `${major}.${minor! + 1}.0`;
    const path = catalogFile([
        entry('offered'),
        entry('future', { minSocio: next, fieldOfNext: true }),
        entry('unknown', { hostAccessV2: { issues: 'read' } }),
    ]);
    const auth = staticAuth(ada);
    auth.provider.users = () => [ada];
    const { app, workspace, dispose } = await makeTestRuntime({
        config: {
            apps: appsSettingsFromEnv({ APPS_HOST: 'apps.example' }, 'https://brain.example'),
            plugins: { catalogs: [{ kind: 'file', path }] },
        },
        app: { config: { mode: 'live', baseUrl: '' }, auth },
    });
    cleanup.push(dispose);
    workspace.recordUser(ada);
    const response = await app.request('http://localhost/api/plugins', { headers: { origin: 'http://localhost' } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
        catalog: { id: string }[];
        catalogProblems?: { id?: string; kind: string; minSocio?: string; reason: string; entry: number }[];
    };
    expect(body.catalog.map((row) => row.id)).toEqual(['offered']);
    expect(body.catalogProblems).toEqual([
        {
            catalog: path,
            entry: 2,
            id: 'future',
            kind: 'needs_socio',
            minSocio: next,
            reason: `Entry 2 (future) of ${path} needs Socio ${next} or later; this build is ${version}.`,
        },
        {
            catalog: path,
            entry: 3,
            id: 'unknown',
            kind: 'invalid',
            reason: `Entry 3 (unknown): ${path} field hostAccessV2 is not allowed.`,
        },
    ]);
});
