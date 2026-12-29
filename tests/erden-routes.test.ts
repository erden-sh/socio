/** `/api/erden/projects` behind the `erden-projects` flag: who may call what, and the refusals' shapes. */
import { afterEach, expect, it } from 'vitest';

import type { ErdenProject } from '@socio/shared/erden/api';
import { SERVICE_SCOPES } from '@socio/shared/service-accounts';

import { json, makeWorld } from './helpers/dv-e2e.js';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const NEW = {
    name: 'Products',
    namespace: 'https://example.com/words#',
    files: { 'words.ttl': '@prefix : <https://example.com/words#> . :Product a :Word .' },
};
async function world(on = true) {
    const w = await makeWorld({ flags: { 'erden-projects': on } });
    cleanup.push(w.dispose);
    return w;
}
type Call = Awaited<ReturnType<typeof world>>['alice'];
const AT = '/erden/projects';
const everyRoute = (id: string) =>
    [
        [AT, 'GET'],
        [AT, 'POST', NEW],
        [`${AT}/${id}`, 'GET'],
        [`${AT}/${id}`, 'PUT', { baseRevision: 1, name: 'Goods' }],
        [`${AT}/${id}/saves`, 'GET'],
        [`${AT}/${id}/archive`, 'POST', { baseRevision: 1 }],
        [`${AT}/${id}/restore`, 'POST', { baseRevision: 1 }],
    ] as const;
const answers = async (call: Call, id = 'none') => {
    const seen: string[] = [];
    for (const [path, method, body] of everyRoute(id)) {
        const response = await call(path, method, body);
        const { code = 'ok' } = (await response.json()) as { code?: string };
        seen.push(`${response.status} ${code}`);
    }
    return seen;
};
const all = (answer: string) => everyRoute('').map(() => answer);
const calls =
    (w: Awaited<ReturnType<typeof world>>, headers: Record<string, string>): Call =>
    async (path, method, body) =>
        w.app.request(`/api${path}`, {
            method,
            headers: { ...headers, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

it('answers as absent on every route while the flag is off, to an admin too', async () => {
    const w = await world(false);
    expect(await answers(w.alice)).toEqual(all('404 flags.unavailable'));
});

it('takes no one but a signed-in person: no visitor, socio or service account', async () => {
    const w = await world();
    expect(await answers(calls(w, {}))).toEqual(all('401 sign_in'));
    const socio = (await w.platform.data.tokens.forCommand('alice', w.dot.id, 60_000, 'person')).token;
    expect(await answers(calls(w, { Authorization: `Bearer ${socio}` }))).toEqual(all('401 sign_in'));
    const { id } = await json<{ id: string }>(
        w.alice('/service-accounts', 'POST', { name: 'Reports', role: 'admin', description: 'Reads the board' }),
        201,
    );
    const { token } = await json<{ token: string }>(
        w.alice(`/service-accounts/${id}/keys`, 'POST', { name: 'All', scopes: [...SERVICE_SCOPES], days: 30 }),
        201,
    );
    expect(await answers(calls(w, { Authorization: `Bearer ${token}` }))).toEqual(all('403 scope'));
    expect(await json(w.alice(AT))).toEqual({ projects: [] });
});

it('takes a project from new to changed, archived and restored', async () => {
    const w = await world();
    const made = await json<ErdenProject>(w.alice(AT, 'POST', NEW), 201);
    expect(made).toMatchObject({ ...NEW, revision: 1, archivedAt: null, canEdit: true });
    // Every id a person sees, and nobody's name but in the saves.
    expect(Object.keys(made)).not.toContain('createdBy');
    const at = `${AT}/${made.id}`;
    const change = { baseRevision: 1, name: 'Goods', files: { 'words.ttl': null, 'more.ttl': '' } };
    expect(await json(w.alice(at, 'PUT', change))).toMatchObject({
        name: 'Goods',
        revision: 2,
        files: { 'more.ttl': '' },
    });
    expect((await json<ErdenProject>(w.bob(`${at}?revision=1`))).files).toEqual(NEW.files);
    expect(await json(w.bob(`${at}/saves`))).toMatchObject({
        saves: [
            { revision: 2, savedBy: 'alice' },
            { revision: 1, savedBy: 'alice' },
        ],
    });
    await json(w.alice(`${at}/archive`, 'POST', { baseRevision: 2 }));
    expect(await json(w.bob(AT))).toEqual({ projects: [] });
    expect(await json(w.bob(`${AT}?archived=true`))).toMatchObject({ projects: [{ id: made.id, name: 'Goods' }] });
    expect(await json(w.alice(`${at}/restore`, 'POST', { baseRevision: 3 }))).toMatchObject({ revision: 4 });
});

it('lets someone who isn’t an admin read, and change nothing', async () => {
    const w = await world();
    const { id } = await json<ErdenProject>(w.alice(AT, 'POST', NEW), 201);
    const forbidden = '403 erden.forbidden';
    expect(await answers(w.bob, id)).toEqual([
        '200 ok',
        forbidden,
        '200 ok',
        forbidden,
        '200 ok',
        forbidden,
        forbidden,
    ]);
    expect(await json(w.bob(`${AT}/${id}`))).toMatchObject({ name: 'Products', revision: 1, canEdit: false });
});

it('refuses with a code, and with every problem of the files', async () => {
    const w = await world();
    const { id } = await json<ErdenProject>(w.alice(AT, 'POST', NEW), 201);
    const code = async (response: Response | Promise<Response>, status: number) =>
        (await json<{ code: string }>(response, status)).code;
    expect(await answers(w.alice, 'none')).toEqual([
        '200 ok',
        '201 ok',
        ...everyRoute('')
            .slice(2)
            .map(() => '404 erden.not_found'),
    ]);
    // A manifest, a lock or a path is no name a file may have.
    for (const file of ['erden.config.json', 'erden.lock', '../up.ttl']) {
        const files = { [file]: '' };
        expect(await code(w.alice(`${AT}/${id}`, 'PUT', { baseRevision: 1, files }), 400)).toBe('erden.bad_request');
    }
    expect(await code(w.alice(`${AT}/${id}`, 'PUT', '{'), 400)).toBe('erden.bad_request');
    expect(await code(w.alice(`${AT}/${id}?revision=0`), 400)).toBe('erden.bad_request');
    expect(await code(w.alice(`${AT}/${id}`, 'PUT', { baseRevision: 7, name: 'x' }), 409)).toBe('erden.conflict');
    const files = {
        'bad.ttl': 'a b',
        'far.ttl': '<a:> <http://www.w3.org/2002/07/owl#imports> <https://example.com/> .',
    };
    expect(await json(w.alice(AT, 'POST', { ...NEW, files }), 400)).toMatchObject({
        code: 'erden.invalid',
        problems: [
            { path: '$.files["bad.ttl"]', code: 'turtle_syntax', params: { line: 1 } },
            { path: '$.files["far.ttl"]', code: 'turtle_outside' },
        ],
    });
});
