import { afterEach, expect, it, vi } from 'vitest';

import { appsSettingsFromEnv } from '@socio/foundation/apps/settings';
import type { DotTurn } from '@socio/foundation/turns/turn';
import { isGrantableScope } from '@socio/shared/agents/scopes';
import {
    bridgeOpenAllowed,
    bridgeOpenRule,
    parsePluginScope,
    parsePluginToHost,
    pluginScope,
} from '@socio/shared/plugins/plugins';
import type { User } from '@socio/shared/types';

import { pluginProof } from '../src/apps-runtime/keys.js';
import { catalogsFromEnv, parseManifest, pluginOAuthScopes } from '../src/server/plugins/catalog.js';
import { PLUGIN_PERSON_HEADER, PLUGIN_TIME_ZONE_HEADER } from '../src/server/plugins/contract.js';
import { signPluginPerson, verifyPluginPerson } from '../src/server/plugins/person.js';
import { socialStrategyManifest } from '../src/server/plugins/planner/manifest.js';
import { PluginService } from '../src/server/plugins/service.js';

import { AGENDA_ID, agendaTools } from './fixtures/agenda-plugin.js';
import { testDatabase } from './helpers/test-database.js';

// Bundled plugins (they run inside Socio) and the plugin pieces every plugin
// shares: per-plugin scopes, the signed person header and bridge.open. These
// were covered by the removed calendar's tests; the test-only agenda plugin
// stands in for a bundled plugin here.

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const olga: User = { id: 'olga', name: 'Olga', role: 'admin' };
const juli: User = { id: 'juli', name: 'Juli', role: 'member' };
const NY = 'America/New_York';

function bare() {
    const db = testDatabase();
    cleanup.push(() => db.close());
    const plugins = new PluginService(db, {
        catalogs: catalogsFromEnv({ PLUGIN_CATALOGS: `bundled:${AGENDA_ID}` }),
        parentOrigin: 'https://socio.example',
        users: () => [olga, juli],
        workspaceTimeZone: () => NY,
    });
    return { db, plugins };
}

function turn(person: User): DotTurn {
    return {
        dot: {
            id: 'dot-1',
            spaceId: 's',
            spaceIds: ['s'],
            name: 'Rulo',
            instructions: '',
            researchAllowed: true,
            memoryAllowed: true,
            issuesAllowed: true,
            createdAt: 0,
            ownerId: null,
        },
        userId: person.id,
        threadId: 't',
        channel: false,
        purpose: 'chat',
        check: () => {},
        signal: new AbortController().signal,
        toolNames: () => [],
    };
}

const tables = (db: ReturnType<typeof testDatabase>) =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
        (row) => row.name,
    );

const addEvent = (plugins: PluginService, person: User, title: string) =>
    agendaTools
        .find((tool) => tool.name === 'create_event')!
        .run(
            { title, start: '2026-11-03T15:00:00Z' },
            { person, via: '', permissions: [] },
            plugins.context(AGENDA_ID),
        );

it('installs and runs a bundled plugin with no runtime, apps host or Docker', async () => {
    const { db, plugins } = bare();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(plugins.catalogEntries().map((entry) => entry.id)).toEqual([AGENDA_ID]);
    // Offered, not installed: no tables, no launcher entry, no tools.
    expect(tables(db)).not.toContain('agenda_events');
    expect(plugins.launcher(juli)).toEqual([]);
    expect(plugins.dotTools(turn(juli))).toEqual([]);

    await plugins.install(AGENDA_ID);
    expect(tables(db)).toContain('agenda_events');
    expect(plugins.get(AGENDA_ID)).toMatchObject({ mode: 'bundled', audience: 'members' });
    expect(await plugins.status(AGENDA_ID)).toMatchObject({ state: 'running', running: 1 });
    // Members see it; it opens inside Socio, with no origin and no frame.
    expect(plugins.launcher(juli)).toEqual([
        {
            id: AGENDA_ID,
            name: 'Agenda',
            description: expect.any(String),
            display: 'embed',
            mode: 'bundled',
            origin: '',
            entryPath: '/',
            openAllow: [],
            openAnyHttps: false,
            routes: false,
            query: false,
        },
    ]);
    expect(plugins.dotTools(turn(juli)).length).toBeGreaterThan(0);
    expect(plugins.embedOrigin(`/plugins/${AGENDA_ID}`)).toBeUndefined();
    await expect(plugins.launch(AGENDA_ID, juli.id)).rejects.toThrow(/opens inside Socio/);
    await expect(plugins.scale(AGENDA_ID, 2)).rejects.toThrow(/no replicas to scale/);
    // A service call cannot reach it: there is no service.
    expect(plugins.acceptsServiceCall(AGENDA_ID, 'x', 'y')).toBe(false);
    // Disable and enable need no runtime either.
    await plugins.setEnabled(AGENDA_ID, false);
    expect(plugins.launcher(juli)).toEqual([]);
    expect(await plugins.status(AGENDA_ID)).toMatchObject({ state: 'stopped' });
    await plugins.setEnabled(AGENDA_ID, true);
    // A row, then uninstall: the rows stay for a later install.
    await addEvent(plugins, juli, 'Hold');
    await plugins.uninstall(AGENDA_ID);
    expect(plugins.launcher(juli)).toEqual([]);
    expect(tables(db)).toContain('agenda_events');
    await plugins.install(AGENDA_ID);
    expect((db.prepare('SELECT COUNT(*) AS n FROM agenda_events').get() as { n: number }).n).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
});

it.each([
    ['PLUGIN_CATALOGS unset (CB-371: no default offers)', {}],
    ['off', { PLUGIN_CATALOGS: 'off' }],
])('keeps an installed bundled plugin working, and uninstallable, once it is not offered: %s', async (_name, env) => {
    const { db, plugins } = bare();
    await plugins.install(AGENDA_ID);
    await addEvent(plugins, juli, 'Hold');

    // The next boot: same database, no offer of it.
    const catalogs = catalogsFromEnv(env);
    expect(catalogs).toEqual([]);
    const after = new PluginService(db, {
        catalogs,
        parentOrigin: 'https://socio.example',
        users: () => [olga, juli],
        workspaceTimeZone: () => NY,
    });
    expect(after.catalogEntries()).toEqual([]);
    // Nothing was uninstalled or deleted: it runs as before, for its audience.
    expect(after.get(AGENDA_ID)).toMatchObject({ mode: 'bundled', enabled: true, audience: 'members' });
    expect(after.launcher(juli).map((entry) => entry.id)).toEqual([AGENDA_ID]);
    expect(after.dotTools(turn(juli)).length).toBeGreaterThan(0);
    // Connected-agent scopes come from the catalog: none while it isn't offered.
    expect(after.oauthScopes()).toEqual([]);
    // An admin can still manage it: disable, enable, then uninstall.
    await after.setEnabled(AGENDA_ID, false);
    expect(after.launcher(juli)).toEqual([]);
    await after.setEnabled(AGENDA_ID, true);
    await after.uninstall(AGENDA_ID);
    expect(after.list()).toEqual([]);
    // Uninstall keeps its rows, as always; installing again waits for an offer.
    expect((db.prepare('SELECT COUNT(*) AS n FROM agenda_events').get() as { n: number }).n).toBe(1);
    await expect(after.install(AGENDA_ID)).rejects.toThrow(/not in this instance’s catalog/);
});

it('offers per-plugin scopes the consent screen names', () => {
    expect(pluginOAuthScopes(catalogsFromEnv({ PLUGIN_CATALOGS: `bundled:${AGENDA_ID}` }))).toEqual({
        scopes: ['plugins:agenda:read', 'plugins:agenda:write'],
        labels: {
            'plugins:agenda:read': 'Read data in the Agenda extension, if you may use it',
            'plugins:agenda:write': 'Add and change data in the Agenda extension, if you may use it',
        },
    });
    // Nothing offered, no plugin scopes.
    expect(pluginOAuthScopes(catalogsFromEnv({}))).toEqual({ scopes: [], labels: {} });
    expect(pluginOAuthScopes([])).toEqual({ scopes: [], labels: {} });
    expect(pluginScope('agenda', 'agenda:read')).toBe('plugins:agenda:read');
    expect(parsePluginScope('plugins:agenda:write')).toEqual({ id: 'agenda', access: 'write' });
    expect(parsePluginScope('plugins:a--b:write')).toBeUndefined();
    expect(parsePluginScope('plugins:agenda:admin')).toBeUndefined();
    expect(isGrantableScope('plugins:agenda:write')).toBe(true);
    expect(isGrantableScope('issues:read')).toBe(true);
    expect(isGrantableScope('plugins:Agenda:write')).toBe(false);
    expect(isGrantableScope('admin')).toBe(false);
});

it('signs the person for a service plugin that asked for person:read', async () => {
    const proof = pluginProof('runtime-secret-runtime-secret-32', 'crm');
    const signed = signPluginPerson(proof, {
        id: 'juli',
        name: 'Juli',
        role: 'member',
        timeZone: NY,
        plugin: 'crm',
    });
    expect(verifyPluginPerson(proof, 'crm', signed)).toMatchObject({ id: 'juli', name: 'Juli', timeZone: NY });
    // Another plugin, a forged body, a stale signature: refused.
    expect(verifyPluginPerson(proof, 'other', signed)).toBeUndefined();
    const [payload, mac] = signed.split('.');
    const forged = Buffer.from(
        JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), role: 'admin' }),
    ).toString('base64url');
    expect(verifyPluginPerson(proof, 'crm', `${forged}.${mac}`)).toBeUndefined();
    expect(verifyPluginPerson(proof, 'crm', signed, Date.now() + 6 * 60_000)).toBeUndefined();
    expect(verifyPluginPerson('', 'crm', signed)).toBeUndefined();

    // The planner did not ask: it gets the time zone only.
    const db = testDatabase();
    cleanup.push(() => db.close());
    const planner = new PluginService(db, {
        catalogs: [{ kind: 'bundled', id: 'social-strategy' }],
        settings: appsSettingsFromEnv({ APPS_HOST: 'apps.example' }, 'https://socio.example'),
        runtimeToken: 'runtime-secret-runtime-secret-32',
        serviceToken: 'service-token-service-token-service',
        runtime: {
            provisionService: async () => ({
                id: 'social-strategy',
                service: 's',
                image: 'i',
                replicas: 1,
                running: 1,
                state: 'running',
            }),
            scaleService: async () => {
                throw new Error('unused');
            },
            removeService: async () => {},
            serviceStatus: async () => undefined,
        },
        parentOrigin: 'https://socio.example',
        users: () => [olga, juli],
        workspaceTimeZone: () => 'UTC',
        personTimeZone: async (id) => (id === 'olga' ? NY : undefined),
    });
    await planner.install('social-strategy');
    expect(await planner.personHeaders('social-strategy', 'olga')).toEqual({ [PLUGIN_TIME_ZONE_HEADER]: NY });
    expect(await planner.personHeaders('social-strategy', 'juli')).toEqual({ [PLUGIN_TIME_ZONE_HEADER]: 'UTC' });
    // With person:read granted (a manifest that asks for it), signed.
    db.prepare(`UPDATE plugin_installs SET permissions='["social:read","social:write","person:read"]'`).run();
    const fresh = new PluginService(db, {
        catalogs: [{ kind: 'bundled', id: 'social-strategy' }],
        runtimeToken: 'runtime-secret-runtime-secret-32',
        parentOrigin: 'https://socio.example',
        users: () => [olga, juli],
    });
    const headers = await fresh.personHeaders('social-strategy', 'olga');
    expect(
        verifyPluginPerson(
            pluginProof('runtime-secret-runtime-secret-32', 'social-strategy'),
            'social-strategy',
            headers[PLUGIN_PERSON_HEADER],
        ),
    ).toMatchObject({ id: 'olga', role: 'admin', timeZone: 'UTC' });
});

it('opens only the links a plugin’s bridge.open lists', () => {
    const open = (url: string, allow: string[]) =>
        parsePluginToHost({ v: 1, source: 'socio-plugin', type: 'open', url }, allow);
    // No list, nothing opens; the planner's list opens X's composer only.
    expect(open('https://x.com/intent/post?text=hi', [])).toBeUndefined();
    const planner = socialStrategyManifest.bridge!.open!;
    expect(open('https://x.com/intent/post?text=hi', planner)?.type).toBe('open');
    expect(open('https://x.com/home', planner)).toBeUndefined();
    // A trailing slash allows the paths below it, on that host only.
    const docs = ['https://docs.example.com/guides/'];
    expect(open('https://docs.example.com/guides/a?b=1', docs)).toBeDefined();
    expect(open('https://docs.example.com/guides', docs)).toBeUndefined();
    expect(open('https://evil.example/guides/a', docs)).toBeUndefined();
    expect(open('http://docs.example.com/guides/a', docs)).toBeUndefined();
    expect(bridgeOpenAllowed(new URL('https://docs.example.com:8443/guides/a'), docs)).toBe(false);
    // Rules themselves are strict.
    expect(bridgeOpenRule('https://x.com/intent/post')).toEqual({ host: 'x.com', path: '/intent/post' });
    for (const bad of [
        'http://x.com/a',
        'https://x.com:444/a',
        'https://x.com/a?b=1',
        'https://user@x.com/a',
        'https://localhost/a',
        'javascript:alert(1)',
    ]) {
        expect(bridgeOpenRule(bad), bad).toBeUndefined();
    }
    const manifest = {
        ...socialStrategyManifest,
        id: 'third-party',
        service: {
            ...socialStrategyManifest.service!,
            image: `company-brain-plugin-x@sha256:${'ab'.repeat(32)}`,
        },
    };
    expect(parseManifest({ ...manifest, bridge: { open: ['https://ok.example/a'] } }, 'c').bridge).toEqual({
        open: ['https://ok.example/a'],
    });
    expect(() => parseManifest({ ...manifest, bridge: { open: ['http://bad.example/a'] } }, 'c')).toThrow(
        /bridge.open entry/,
    );
    expect(() => parseManifest({ ...manifest, audience: 'guests' }, 'c')).toThrow(/audience/);
    // A catalog file cannot ship a service-less (bundled) plugin.
    const serviceless: Partial<typeof manifest> = { ...manifest };
    delete serviceless.service;
    expect(() => parseManifest(serviceless, 'c')).toThrow(/needs a service/);
});
