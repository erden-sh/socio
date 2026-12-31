/** `/api/erden/projects` behind the `erden-projects` flag: who may call what, and the refusals' shapes. */
import { afterEach, expect, it } from 'vitest';

import { readApiErrorBody } from '@socio/shared/api-error';
import {
    ERDEN_PROJECT_LIMITS,
    type ErdenProject,
    type ErdenProjectCheck,
    type ErdenProjectWords,
} from '@socio/shared/erden/api';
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
        [`${AT}/${id}/words`, 'GET'],
        [`${AT}/${id}/words`, 'POST', { label: 'ink', meaning: 'Flows.' }],
        [
            `${AT}/${id}/words`,
            'PUT',
            { revision: 1, iri: 'https://example.com/words#Product', label: { was: null, now: 'product' } },
        ],
        [`${AT}/${id}/check`, 'POST', {}],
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
    expect(Object.keys(made)).not.toContain('createdBy');
    const at = `${AT}/${made.id}`;
    const change = { baseRevision: 1, name: 'Goods', files: { 'words.ttl': null, 'more.ttl': '' } };
    expect(await json(w.alice(at, 'PUT', change))).toMatchObject({
        name: 'Goods',
        revision: 2,
        files: { 'more.ttl': '' },
    });
    expect((await json<ErdenProject>(w.bob(`${at}?revision=1`))).files).toEqual(NEW.files);
    expect(await json(w.bob(`${at}/saves`))).toEqual({
        // Names, and nobody's id.
        saves: [2, 1].map((revision) => ({
            revision,
            savedByName: 'Alice',
            savedAt: expect.any(Number),
            files:
                revision === 2
                    ? [
                          { name: 'words.ttl', change: 'removed' },
                          { name: 'more.ttl', change: 'added' },
                      ]
                    : Object.keys(NEW.files)
                          .sort()
                          .map((name) => ({ name, change: 'added' })),
            moreFiles: 0,
        })),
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
        '200 ok',
        forbidden,
        forbidden,
        forbidden,
        forbidden,
        forbidden,
    ]);
    expect(await json(w.bob(`${AT}/${id}`))).toMatchObject({ name: 'Products', revision: 1, canEdit: false });
    // Nor is it told whether this server checks: it can't ask.
    expect(await json(w.bob(`${AT}/${id}`))).not.toHaveProperty('canCheck');
    expect(await json(w.alice(`${AT}/${id}`))).toMatchObject({ canCheck: process.platform === 'linux' });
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

it('takes a full project however its JSON is escaped, and stops reading a bigger request', async () => {
    const w = await world();
    const { files: most, fileBytes, bytes } = ERDEN_PROJECT_LIMITS;
    expect(most * fileBytes).toBeGreaterThan(bytes);
    // Every byte takes six: `#` and the rest of a comment, written \u0023 and so on.
    const escaped = (text: string) =>
        [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
    const file = escaped('#'.repeat(fileBytes));
    const files = Array.from({ length: bytes / fileBytes }, (_, n) => `"f${n}.ttl":"${file}"`).join();
    const full = `{"name":"Products","namespace":"https://example.com/words#","files":{${files}}}`;
    const made = await json<ErdenProject>(w.alice(AT, 'POST', full), 201);
    expect(Object.values(made.files).map((text) => text.length)).toEqual(Array(4).fill(fileBytes));

    // A body with no length, that would never end.
    const signIn = await calls(w, {})('/auth/mock/login', 'POST', { userId: 'alice' });
    const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
    const endless = async (path: string, method: string) => {
        let sent = 0;
        const body = new ReadableStream({
            pull(controller) {
                sent += 65_536;
                controller.enqueue(new Uint8Array(65_536).fill(32));
            },
        });
        const response = await w.app.request(`/api${path}`, {
            method,
            headers: { cookie, 'Content-Type': 'application/json' },
            body,
            duplex: 'half',
        } as RequestInit);
        expect(readApiErrorBody(await json(response, 413))).toMatchObject({
            code: 'erden.too_large',
            params: { files: 50, fileKb: 256, kb: 1024 },
        });
        return sent;
    };
    expect(await endless(AT, 'POST')).toBeLessThan(7 * bytes);
    expect(await endless(`${AT}/${made.id}`, 'PUT')).toBeLessThan(7 * bytes);
    // The rest keep the API's own limit.
    const big = JSON.stringify({ baseRevision: 1, more: ' '.repeat(1_000_000) });
    expect(await json(w.alice(`${AT}/${made.id}/archive`, 'POST', big), 413)).toMatchObject({
        code: 'http.too_large',
    });
});

it('says the numbers of a limit where the app’s reader looks for them', async () => {
    const w = await world();
    const { savesPerMinute, projects } = ERDEN_PROJECT_LIMITS;
    const insert = w.workspace.db.prepare(
        `INSERT INTO erden_projects (id, name, namespace, revision, createdBy, createdAt, updatedAt)
         VALUES (?, 'P', 'https://example.com/words#', 1, 'alice', 1, 1)`,
    );
    for (let n = 0; n < projects; n++) {
        insert.run(`p${n}`);
    }
    const refused = async (status: number) => readApiErrorBody(await json(w.alice(AT, 'POST', NEW), status));
    for (let n = 0; n < savesPerMinute; n++) {
        expect(await refused(409)).toMatchObject({ code: 'erden.project_limit', params: { max: projects } });
    }
    expect(await refused(429)).toMatchObject({ code: 'erden.save_limit', params: { max: savesPerMinute } });
});

it.skipIf(process.platform !== 'linux')('checks a project with the server’s Erden', async () => {
    const w = await world();
    const rules = `@prefix : <https://example.com/words#> . @prefix sh: <http://www.w3.org/ns/shacl#> .
        :Priced a sh:NodeShape ; sh:targetClass :Product ;
            sh:property [ sh:path :price ; sh:minCount 1 ; sh:message "A product has a price." ] .`;
    const words = `@prefix : <https://example.com/words#> . @prefix owl: <http://www.w3.org/2002/07/owl#> .
        @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
        :Product a owl:Class . :price a owl:DatatypeProperty ; rdfs:domain :Product ; rdfs:range rdfs:Literal .`;
    const files = { 'words.ttl': `${words} :pen a :Product ; :price 2 .`, 'words.shapes.ttl': rules };
    const { id } = await json<ErdenProject>(w.alice(AT, 'POST', { ...NEW, files }), 201);
    const check = () => json(w.alice(`${AT}/${id}/check`, 'POST', {}));
    expect(await check()).toEqual({ revision: 1, status: 'passed', problems: [], notes: [] });
    await json(
        w.alice(`${AT}/${id}`, 'PUT', { baseRevision: 1, files: { 'words.ttl': `${words} :pen a :Product .` } }),
    );
    expect(await check()).toEqual({
        revision: 2,
        status: 'failed',
        problems: [
            {
                path: '$.files["words.ttl"]',
                code: 'rule_broken',
                message: 'A product has a price.',
                params: {
                    about: 'https://example.com/words#pen',
                    name: 'pen',
                    property: 'https://example.com/words#price',
                    rule: 'https://example.com/words#Priced',
                    why: 'A product has a price.',
                    file: 'words.ttl',
                    line: 3,
                },
            },
        ],
        notes: [],
    });
});

it('changes a word in the language of whoever reads it, and answers the new save', async () => {
    const w = await world();
    const file = `@prefix : <https://example.com/words#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
:Pen a rdfs:Class ; rdfs:label "pen"@en ; rdfs:comment "Writes."@en .
`;
    const { id } = await json<ErdenProject>(w.alice(AT, 'POST', { ...NEW, files: { 'words.ttl': file } }), 201);
    const { words, revision } = await json<ErdenProjectWords>(w.alice(`${AT}/${id}/words`));
    const [{ iri, meaning } = {}] = words!.words;
    const change = { revision, iri, meaning: { was: meaning, now: 'Writes,\r\n"well".' } };
    expect(await json(w.alice(`${AT}/${id}/words`, 'PUT', change))).toMatchObject({
        revision: 2,
        latestRevision: 2,
        files: { 'words.ttl': file.replace('"Writes."', '"Writes,\\n\\"well\\"."') },
    });
    const again = await json<object>(w.alice(`${AT}/${id}/words`, 'PUT', change), 409);
    expect(readApiErrorBody(again)?.code).toBe('erden.word_changed');
    for (const wrong of [
        {},
        { revision, iri, meaning: { was: null, now: ' ' } },
        { revision, iri, meaning: { now: 'x' } },
        { iri, meaning: { was: null, now: 'x' } },
    ]) {
        await json(w.alice(`${AT}/${id}/words`, 'PUT', wrong), 400);
    }
});

it.runIf(process.platform === 'linux')(
    'says which value breaks a rule, and leads to its line when that is sure',
    async () => {
        const w = await world();
        const head = `@prefix : <https://example.com/words#> . @prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix sh: <http://www.w3.org/ns/shacl#> .\n`;
        // A paragraph, with a line break where it still shows.
        const LONG = `First line,\nthen "more" ${'and more '.repeat(100)}.`;
        const property = 'a owl:DatatypeProperty ; rdfs:domain :Product ; rdfs:range rdfs:Literal .';
        const words = `${head}:Product a owl:Class . :Shop a owl:Class .
:price ${property} :note ${property}
:netPrice rdfs:subPropertyOf :price ; ${property}
:soldAt a owl:ObjectProperty ; rdfs:domain :Product ; rdfs:range :Shop . :next a owl:ObjectProperty ; rdfs:domain :Product ; rdfs:range :Product .
:corner a :Shop .
:pen a :Product ;
    :price 120 .
:ink a :Product ;
    :netPrice 130 .
:cup a :Product ;
    :price 1 ;
    :soldAt
        :corner .
:cap a :Product .
:mug a :Product ; :price 2 ;
    :note """${LONG}""" .
:own a :Product ; :price 3 ;
    :next :own .
`;
        const rules = `${head}:Priced a sh:NodeShape ; sh:targetClass :Product ;
    sh:property [ sh:path :price ; sh:maxInclusive 100 ; sh:message "At most 100." ] ;
    sh:property [ sh:path :note ; sh:maxLength 20 ; sh:message "A few words." ] ;
    sh:property [ sh:path :price ; sh:minCount 1 ; sh:message "Has a price." ] ;
    sh:property [ sh:path :soldAt ; sh:in ( :market ) ; sh:message "Sold at the market." ] ;
    sh:property [ sh:path :next ; sh:in ( :pen ) ; sh:message "Next is a pen." ] ;
    sh:property [ sh:path [ sh:inversePath :soldAt ] ; sh:maxCount 0 ; sh:message "Sells nothing." ] .
:Selling a sh:NodeShape ; sh:targetNode :corner ; sh:in ( :market ) ; sh:message "The market only." ;
    sh:property [ sh:path [ sh:inversePath :soldAt ] ; sh:in ( :pen ) ; sh:message "Sells pens." ] .
`;
        const files = { 'words.ttl': words, 'words.shapes.ttl': rules };
        const { id } = await json<ErdenProject>(w.alice(AT, 'POST', { ...NEW, files }), 201);
        const { problems } = await json<ErdenProjectCheck>(w.alice(`${AT}/${id}/check`, 'POST', {}));
        const said = problems
            .filter(({ code }) => code === 'rule_broken')
            .map(({ params = {} }) => [
                params.name,
                params.why,
                params.propertyName,
                params.value,
                params.file,
                params.line,
            ]);
        expect(said.sort()).toEqual([
            // Nothing is there to show.
            ['cap', 'Has a price.', undefined, undefined, 'words.ttl', 16],
            ['corner', 'Sells pens.', undefined, 'cup', 'words.ttl', 7],
            // The rule is about the thing itself: its name is there already.
            ['corner', 'The market only.', undefined, undefined, 'words.ttl', 7],
            ['cup', 'Sold at the market.', 'soldAt', 'corner', 'words.ttl', 15],
            // The file says it of a narrower property: Erden's line isn't there, so it leads to the thing.
            ['ink', 'At most 100.', 'price', '130', 'words.ttl', 10],
            // Its beginning, and the way to all of it.
            ['mug', 'A few words.', 'note', `${LONG.slice(0, 200)}…`, 'words.ttl', 18],
            // A thing may be its own value.
            ['own', 'Next is a pen.', 'next', 'own', 'words.ttl', 21],
            ['pen', 'At most 100.', 'price', '120', 'words.ttl', 9],
        ]);
    },
);
