import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { describe, it, expect } from 'vitest';

import type { AppEnv } from '@socio/foundation/http/app-env';
import type { Role, User } from '@socio/shared/types';

import { buildDocsCatalog, readDocs } from '../src/server/docs/catalog.js';
import { Docs, type DocsFile } from '../src/server/docs/contract.js';
import { FLAGGED_GUIDES, NAMED_GUIDES } from '../src/server/docs/flagged.js';
import { mountDocsExports } from '../src/server/docs/http.js';
import { helpDocsModule } from '../src/server/docs/module.js';
import { Flags } from '../src/server/flags/contract.js';
import type { WebOptions } from '../src/server/web/contract.js';
import { userServices, type WebServiceSources } from '../src/server/web/services.js';
import { People } from '../src/server/workspace/contract.js';

const page = (audience: DocsFile['audience'], name: string, body: string): DocsFile => ({
    audience,
    name,
    markdown: `---\ntitle: ${audience} guide\ndescription: How to use ${audience}\n---\n\n${body}`,
});
const files = [
    page('user', 'index.md', 'Public shared instruction.\n\n## First chat\n\nTalk to a socio.'),
    page('admin', 'index.md', 'ADMIN_SENTINEL hidden settings'),
    page('operate', 'index.md', 'OPERATOR_SENTINEL hidden storage'),
];
const catalog = () => buildDocsCatalog(files);
describe('server-only documentation catalog', () => {
    it('filters page, tree, metadata, search, Markdown and both LLM exports by fresh role', async () => {
        const docs = await catalog();
        // CB-390: admins read the guides to running Socio too.
        for (const role of [undefined, 'member', 'admin'] as const) {
            const admin = role === 'admin',
                operator = role === 'admin';
            expect(!!docs.screen('/docs/admin', role)).toBe(admin);
            expect(!!docs.screen('/docs/operate', role)).toBe(operator);
            expect(!!docs.markdown('/docs/admin', role)).toBe(admin);
            expect(!!docs.markdown('/docs/operate', role)).toBe(operator);
            const publicResult = JSON.stringify(docs.screen('/docs', role));
            expect(publicResult.includes('/docs/admin')).toBe(admin);
            expect(publicResult.includes('/docs/operate')).toBe(operator);
            for (const full of [false, true]) {
                const exportText = docs.llms(full, role);
                expect(exportText.includes('/docs/admin')).toBe(admin);
                expect(exportText.includes('/docs/operate')).toBe(operator);
                if (!admin) {
                    expect(exportText).not.toContain('ADMIN_SENTINEL');
                }
                if (!operator) {
                    expect(exportText).not.toContain('OPERATOR_SENTINEL');
                }
            }
            expect((await docs.search('OPERATOR_SENTINEL', role)).length > 0).toBe(operator);
            expect((await docs.search('ADMIN_SENTINEL', role)).length > 0).toBe(admin);
            expect(docs.screen('/docs/no-such-page', role)).toBeNull();
        }
        expect(docs.screen('/docs')?.page.toc).toContainEqual({
            title: 'First chat',
            url: '#first-chat',
            depth: 2,
        });
        expect(JSON.stringify(docs.screen('/docs'))).not.toMatch(/markdown|audience|ADMIN_SENTINEL|OPERATOR_SENTINEL/);
    });
    it('re-resolves viewer before lookup per request and revocation loses every restricted surface', async () => {
        const docs = await catalog();
        let role: Role = 'admin',
            calls = 0;
        const request = () =>
            userServices({ docs } as WebServiceSources, async () => {
                calls++;
                return { id: 'test', role } as User;
            });
        expect(await request().docsPage?.('/docs/operate')).not.toBeNull();
        expect(JSON.stringify(await request().docsTree?.())).toContain('/docs/operate');
        role = 'member';
        expect(await request().docsPage?.('/docs/operate')).toBeNull();
        // The not-found page's navigation is the viewer's own (CB-264).
        expect(JSON.stringify(await request().docsTree?.())).not.toMatch(/\/docs\/(?:operate|admin)/);
        expect(await request().docsMarkdown?.('/docs/operate')).toBeNull();
        expect(await request().docsSearch?.('OPERATOR_SENTINEL')).toEqual([]);
        expect(await request().docsLlms?.(true)).not.toContain('OPERATOR_SENTINEL');
        expect(await request().docsPage?.('/docs/unknown')).toBeNull();
        expect(calls).toBe(8);
    });
    it('shows a guide that needs a flag to who has the flag, and to no one else on any surface', async () => {
        const some = [
            ...files,
            page('user', 'numbers.md', 'NUMBERS_SENTINEL told here. [More](/docs/words)'),
            page('user', 'words.md', 'NUMBERS_SENTINEL again'),
            page('admin', 'files.md', 'FILES_SENTINEL for admins'),
        ];
        const guides = {
            '/docs/numbers': 'metrics',
            '/docs/words': 'metrics',
            '/docs/admin/files': 'erden-projects',
        } as const;
        const docs = await buildDocsCatalog(some, guides);
        let [viewer, on]: [User | null, string[]] = [{ id: 'ada', role: 'member' } as User, []];
        const app = new Hono<AppEnv>();
        const services = () =>
            userServices(
                { docs, flags: { enabled: (flag, id) => id === 'ada' && on.includes(flag) } } as WebServiceSources,
                async () => viewer,
            );
        mountDocsExports(app, {
            origin: 'https://socio.example',
            services: () => ({ headers: [], services: services() }),
        } as unknown as WebOptions);
        const asked = async (path: string) => {
            const answer = await app.request(`https://socio.example${path}`);
            return `${answer.status} ${await answer.text()}`;
        };
        /** All a reader gets of a guide: its address, the navigation, and what is exported and found. */
        const surfaces = async (url: string, word: string) => ({
            page: !!(await services().docsPage!(url)),
            menu: JSON.stringify(await services().docsTree!()).includes(`${url}"`),
            besides: JSON.stringify(await services().docsPage!('/docs')).includes(`${url}"`),
            markdown: (await asked(`${url}.md`)).startsWith('200'),
            short: (await asked('/llms.txt')).includes(`${url}.md`),
            full: (await asked('/llms-full.txt')).includes(word),
            found: (await asked(`/docs/search?query=${word}`)).includes(url),
        });
        const all = (is: boolean) =>
            Object.fromEntries(
                ['page', 'menu', 'besides', 'markdown', 'short', 'full', 'found'].map((name) => [name, is]),
            );
        const numbers = () => surfaces('/docs/numbers', 'NUMBERS_SENTINEL');
        const adminFiles = () => surfaces('/docs/admin/files', 'FILES_SENTINEL');
        expect(await numbers()).toEqual(all(false));
        on = ['metrics', 'erden-projects'];
        expect(await numbers()).toEqual(all(true));
        // The role still counts, and each guide goes by its own flag.
        expect(await adminFiles()).toEqual(all(false));
        viewer = { id: 'ada', role: 'admin' } as User;
        expect(await adminFiles()).toEqual(all(true));
        on = ['erden-projects'];
        expect([await numbers(), await adminFiles()]).toEqual([all(false), all(true)]);
        // Someone without it, and no one at all.
        on = ['metrics'];
        viewer = { id: 'bob', role: 'admin' } as User;
        expect(await numbers()).toEqual(all(false));
        viewer = null;
        expect(await numbers()).toEqual(all(false));
        // A caller that says nothing of flags gets none, and a guide left out is as one that isn't there.
        expect(docs.list('admin').map(({ url }) => url)).toEqual(['/docs', '/docs/admin', '/docs/operate']);
        expect(docs.screen('/docs/numbers', 'admin')).toEqual(docs.screen('/docs/no-such-page', 'admin'));
    });
    it('tells a socio of a guide that needs a flag only while the flag is on for the person it acts for', async () => {
        const docs = await buildDocsCatalog([...files, page('user', 'numbers.md', 'NUMBERS_SENTINEL')], {
            '/docs/numbers': 'metrics',
        });
        const services = new Map<unknown, unknown>([
            [Docs, docs],
            [People, { users: () => [] }],
        ]);
        const get = (tag: unknown) => {
            if (!services.has(tag)) {
                throw new Error('not there');
            }
            return services.get(tag);
        };
        const told = async (userId: string) => {
            const turn = { userId, contextWindow: 131_072, check: () => {} };
            const tools = helpDocsModule.dotTools!({ services: { get } } as never, turn as never);
            const said = async (name: string, input: object) =>
                JSON.stringify(await tools.find((tool) => tool.name === name)!.execute!(input as never));
            return [
                (await said('list_docs', {})).includes('/docs/numbers'),
                (await said('read_docs', { path: '/docs/numbers' })).includes('NUMBERS_SENTINEL'),
                (await said('search_docs', { query: 'NUMBERS_SENTINEL' })).includes('/docs/numbers'),
            ];
        };
        // Without flags to ask, none is on.
        expect(await told('ada')).toEqual([false, false, false]);
        services.set(Flags, { enabled: (flag: string, id: string) => flag === 'metrics' && id === 'ada' });
        expect(await told('ada')).toEqual([true, true, true]);
        expect(await told('bob')).toEqual([false, false, false]);
    });
    it('refuses a link to a guide that needs a flag from one that doesn’t need it, and a flag for no guide', async () => {
        const linked = [...files, page('user', 'numbers.md', 'n'), page('user', 'chats.md', '[n](/docs/numbers#top)')];
        await expect(buildDocsCatalog(linked, { '/docs/numbers': 'metrics' })).rejects.toThrow('needs a flag');
        const other = { '/docs/numbers': 'metrics', '/docs/chats': 'erden-projects' } as const;
        await expect(buildDocsCatalog(linked, other)).rejects.toThrow('needs a flag');
        await expect(buildDocsCatalog(files, { '/docs/numbers': 'metrics' })).rejects.toThrow('missing page');
        // By this site's own address too, which nothing here knows: any site's link to that path is refused.
        for (const link of ['https://socio.example/docs/numbers?a=1', 'https://socio.example/docs/numbers.md']) {
            const away = [...files, page('user', 'numbers.md', 'n'), page('user', 'chats.md', `[n](${link})`)];
            await expect(buildDocsCatalog(away, { '/docs/numbers': 'metrics' })).rejects.toThrow('needs a flag');
            await expect(buildDocsCatalog(away)).resolves.toBeDefined();
        }
        // One that the app or its tools name themselves can't be hidden, and each of those is there.
        await expect(buildDocsCatalog(files, { '/docs/admin': 'metrics' })).rejects.toThrow('names itself');
        const real = await buildDocsCatalog(await readDocs(), FLAGGED_GUIDES);
        expect(NAMED_GUIDES.filter((url) => real.markdown(url, 'admin') === null)).toEqual([]);
        // Those behind a flag now are told of only with it.
        const without = real.llms(true, 'admin');
        for (const [url, flag] of Object.entries(FLAGGED_GUIDES)) {
            expect(without).not.toContain(url);
            expect(real.markdown(url, 'member', (one) => one === flag)).not.toBeNull();
        }
    });
    it('rejects executable markup, unsafe URLs, audience overrides, collisions and restricted public links', async () => {
        for (const body of [
            '<script>alert(1)</script>',
            '[attack](javascript:alert)',
            '![beacon](https://example.com/x.png)',
            '[secret](/docs/operate)',
            '[missing](/docs/missing)',
        ]) {
            await expect(buildDocsCatalog([page('user', 'index.md', body), files[2]])).rejects.toThrow();
        }
        await expect(
            buildDocsCatalog([
                {
                    ...files[0],
                    markdown: '---\ntitle: Title\ndescription: D\nrole: operator\n---\ntext',
                },
            ]),
        ).rejects.toThrow();
        await expect(buildDocsCatalog([files[0], files[0]])).rejects.toThrow();
        await expect(
            buildDocsCatalog([page('admin', 'index.md', '[restricted](/docs/operate)'), files[2]]),
        ).rejects.toThrow();
        await expect(
            buildDocsCatalog([page('user', 'index.md', '[restricted](/docs/admin)'), files[1]]),
        ).rejects.toThrow();
        await expect(buildDocsCatalog([page('user', 'operate.md', 'shadow')])).rejects.toThrow();
        await expect(
            buildDocsCatalog([
                {
                    ...files[0],
                    markdown: '---\ntitle: First\ntitle: Again\ndescription: D\n---\ntext',
                },
            ]),
        ).rejects.toThrow();
    });
    it('renders Markdown as sanitized data, keeps code literal and bounds searches', async () => {
        const docs = await buildDocsCatalog([
            page('user', 'index.md', '```js\n<script>neverExecute()</script>\n```\n\n**Useful** [page](/docs).'),
        ]);
        const tree = JSON.stringify(docs.screen('/docs'));
        expect(tree).toContain('neverExecute');
        expect(tree).not.toContain('"tagName":"script"');
        expect(await docs.search('')).toEqual([]);
        await expect(docs.search('x'.repeat(129))).rejects.toThrow('search limit');
    });
    it('reads only bounded confined regular Markdown files, refusing symlinks and hardlinks', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'socio-docs-'));
        try {
            for (const a of ['user', 'admin', 'operate']) {
                await mkdir(join(dir, a));
            }
            await writeFile(join(dir, 'user/index.md'), files[0].markdown);
            expect(await readDocs(dir)).toHaveLength(1);
            await symlink(join(dir, 'user/index.md'), join(dir, 'admin/index.md'));
            await expect(readDocs(dir)).rejects.toThrow();
            await rm(join(dir, 'admin/index.md'));
            await link(join(dir, 'user/index.md'), join(dir, 'admin/index.md'));
            await expect(readDocs(dir)).rejects.toThrow();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    it('raw exports precede static fallback, require identity even on404 and never cache restricted answers', async () => {
        const docs = await catalog();
        let role: Role | undefined,
            calls = 0;
        const app = new Hono<AppEnv>();
        mountDocsExports(app, {
            origin: 'https://socio.example',
            services: () => ({
                headers: [],
                services: userServices({ docs } as WebServiceSources, async () => {
                    calls++;
                    return role ? ({ id: 'test', role } as User) : null;
                }),
            }),
        } as unknown as WebOptions);
        app.get('*', (c) => c.text('static fallback'));
        for (const [path, status] of [
            ['/docs.md', 200],
            ['/docs/operate.md', 404],
            ['/docs/missing.md', 404],
            ['/llms.txt', 200],
            ['/llms-full.txt', 200],
            ['/docs/search?query=OPERATOR_SENTINEL', 200],
        ] as const) {
            const r = await app.request('https://socio.example' + path);
            expect(r.status).toBe(status);
            expect(r.headers.get('cache-control')).toBe('private, no-store');
            expect(r.headers.get('vary')).toContain('Cookie');
            expect(await r.text()).not.toMatch(/OPERATOR_SENTINEL|ADMIN_SENTINEL|static fallback/);
        }
        expect(calls).toBe(6);
        role = 'admin';
        expect(await (await app.request('https://socio.example/docs/operate.md')).text()).toContain(
            'OPERATOR_SENTINEL',
        );
        role = 'member';
        expect((await app.request('https://socio.example/docs/operate.md')).status).toBe(404);
        expect(
            (
                await app.request('https://socio.example/llms-full.txt', {
                    headers: { 'sec-fetch-site': 'same-site' },
                })
            ).status,
        ).toBe(404);
        expect((await app.request('https://foreign.example/docs.md')).status).toBe(403);
        expect((await app.request('https://socio.example/docs.md', { method: 'POST' })).status).toBe(405);
        const head = await app.request('https://socio.example/docs.md', {
            method: 'HEAD',
        });
        expect(head.status).toBe(200);
        expect(await head.text()).toBe('');
    });
});
