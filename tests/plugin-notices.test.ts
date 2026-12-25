// A service plugin's notices to one person: `POST /api/plugins/<id>/notify`
// takes the plugin's own identity token and proof, for its own id, only with
// the manifest's `notify` permission; it finds only someone who may use the
// plugin, by an id the plugin was given; it checks the text (one line, no
// email address) and the page (the plugin's own); it rate-limits per plugin
// and per person; and it goes through notifications' `notifyPerson`.
import { afterEach, describe, expect, it } from 'vitest';

import {
    PLUGIN_NOTICES_PER_PERSON_PER_MINUTE,
    PLUGIN_NOTIFY_PERMISSION,
} from '../packages/shared/src/plugins/plugin-notices.js';
import { checkNotice, type PluginPersonNotice } from '../src/server/plugins/notices.js';

import { cleanup, manifest, world } from './helpers/plugin-world.js';

afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) {
        await fn();
    }
});

const API = 'http://company-brain-app:4310/api';

async function noticesWorld() {
    const w = await world({}, [
        { ...manifest('notifier'), name: 'Notifier', permissions: [PLUGIN_NOTIFY_PERMISSION] },
        { ...manifest('seeded'), name: 'Seeded', permissions: [PLUGIN_NOTIFY_PERMISSION, 'person:read'] },
    ]);
    for (const id of ['notifier', 'seeded', 'plain']) {
        await w.platform.plugins.install(id);
        await w.platform.plugins.setAudience(id, 'members');
    }
    const own = (id: string) => ({ authorization: `Bearer ${w.delivered(id)!}`, 'x-cb-plugin-proof': w.proof(id) });
    const send = (id: string, body: unknown, headers: Record<string, string> = own(id)) =>
        w.http.request(`${API}/plugins/${id}/notify`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        });
    const opaque = (id: string, userId: string) => w.platform.plugins.personId(id, userId);
    const rows = () =>
        w.workspace.db
            .prepare(
                "SELECT userId, trigger, causeId, title, message, link FROM notifications WHERE trigger = 'plugin_notice'",
            )
            .all();
    return { ...w, own, send, opaque, rows };
}

describe('checkNotice', () => {
    const base = { person: 'p', tag: 'approval.t-1', title: 'Approval waiting', message: 'host-a: Bash' };
    it.each([
        ['no person', { person: '' }, 'person'],
        ['a tag with a space', { tag: 'a b' }, 'tag'],
        ['a tag over 80', { tag: 'a'.repeat(81) }, 'tag'],
        ['an empty title', { title: '  ' }, 'title'],
        ['a title over 80', { title: 'x'.repeat(81) }, 'title'],
        ['a message over 200', { message: 'x'.repeat(201) }, 'message'],
        ['a line break', { message: 'one\ntwo' }, 'one line'],
        ['an email address in the title', { title: 'From ada@example.com' }, 'email'],
        ['an email address in the message', { message: 'ask bob@example.test' }, 'email'],
        ['another plugin’s page', { path: '/plugins/other' }, 'path'],
        ['a page out of the plugin', { path: '/plugins/notifier/../../settings' }, 'path'],
        ['an encoded way out', { path: '/plugins/notifier/%2e%2e/x' }, 'path'],
        ['an address', { path: 'https://example.com/plugins/notifier' }, 'path'],
        ['a prefix that only looks like it', { path: '/plugins/notifier-evil' }, 'path'],
        ['replaces not a boolean', { replaces: 'yes' }, 'replaces'],
    ])('refuses %s', (_, change, word) => {
        const out = checkNotice('notifier', { ...base, ...change });
        expect('error' in out && out.error).toContain(word);
    });

    it('takes a notice, the plugin’s page by default, below it when asked', () => {
        expect(checkNotice('notifier', base)).toEqual({ ...base, path: '/plugins/notifier', replaces: false });
        expect(
            checkNotice('notifier', { ...base, path: '/plugins/notifier/tasks?id=t-1', replaces: true }),
        ).toMatchObject({
            path: '/plugins/notifier/tasks?id=t-1',
            replaces: true,
        });
    });
});

describe('POST /api/plugins/<id>/notify', () => {
    it('sends a notice through notifications to one person, by the plugin’s id for them', async () => {
        const w = await noticesWorld();
        const response = await w.send('notifier', {
            person: w.opaque('notifier', 'bob'),
            tag: 'approval.t-1',
            title: 'Approval waiting',
            message: 'host-a: Bash',
            path: '/plugins/notifier/approvals',
        });
        expect(response.status).toBe(200);
        // Bob has no device here: recorded, reached nothing.
        expect(await response.json()).toEqual({ sent: false });
        expect(w.rows()).toEqual([
            {
                userId: 'bob',
                trigger: 'plugin_notice',
                causeId: 'plugin:notifier:approval.t-1',
                title: 'Approval waiting',
                message: 'host-a: Bash',
                link: '/plugins/notifier/approvals',
            },
        ]);
    });

    it('takes the plugin’s own identity and proof only, for its own id', async () => {
        const w = await noticesWorld();
        const body = { person: w.opaque('notifier', 'bob'), tag: 't', title: 'Hi' };
        for (const headers of [{}, w.own('seeded'), { ...w.own('notifier'), 'x-cb-plugin-proof': w.proof('seeded') }]) {
            const response = await w.send('notifier', body, headers);
            expect(response.status).toBe(401);
            expect(await response.json()).toMatchObject({ code: 'plugins.identity_refused' });
        }
        expect(w.rows()).toEqual([]);
    });

    it('refuses a plugin without the notify permission, or disabled', async () => {
        const w = await noticesWorld();
        const plain = await w.send('plain', { person: w.opaque('plain', 'bob'), tag: 't', title: 'Hi' });
        expect(plain.status).toBe(403);
        expect(await plain.json()).toMatchObject({ code: 'plugins.notify_not_allowed' });
        // Disabled, its service is refused before the route (401); the route refuses it too.
        await w.platform.plugins.setEnabled('notifier', false);
        const disabled = await w.send('notifier', { person: w.opaque('notifier', 'bob'), tag: 't', title: 'Hi' });
        expect(disabled.status).toBe(401);
        expect(await disabled.json()).toMatchObject({ code: 'plugins.identity_refused' });
        expect(
            await w.platform.plugins.notices.notify('notifier', {
                person: w.opaque('notifier', 'bob'),
                tag: 't',
                title: 'Hi',
            }),
        ).toMatchObject({
            ok: false,
            status: 403,
        });
    });

    it('finds only someone who may use the plugin; its x-cb-person id only with person:read', async () => {
        const w = await noticesWorld();
        const refused = async (id: string, person: string) => {
            const response = await w.send(id, { person, tag: 't', title: 'Hi' });
            expect(response.status).toBe(404);
            expect(await response.json()).toMatchObject({ code: 'plugins.notice_no_person' });
        };
        await refused('notifier', 'nobody');
        // A user id, or another plugin's id for the same person, is not this plugin's id for them.
        await refused('notifier', 'bob');
        await refused('notifier', w.opaque('seeded', 'bob'));
        expect((await w.send('seeded', { person: 'bob', tag: 't', title: 'Hi' })).status).toBe(200);
        // Only admins may use it now: Bob is nobody to it; and someone who can't sign in now is nobody.
        await w.platform.plugins.setAudience('notifier', 'admins');
        await refused('notifier', w.opaque('notifier', 'bob'));
        expect(
            (await w.send('notifier', { person: w.opaque('notifier', 'alice'), tag: 't', title: 'Hi' })).status,
        ).toBe(200);
        await w.platform.plugins.setAudience('notifier', 'members');
        w.platform.plugins.useActiveUsers(() => [{ id: 'alice', name: 'Alice', role: 'admin' }]);
        await refused('notifier', w.opaque('notifier', 'bob'));
        expect(w.rows().map((row) => (row as { userId: string }).userId)).toEqual(['bob', 'alice']);
    });

    it('sends what the plugin may: its own tag space, labels only, hidden text when the workspace says so', async () => {
        const w = await noticesWorld();
        const sent: PluginPersonNotice[] = [];
        let textShown = true;
        w.platform.plugins.notices.useNotifier(
            async (notice) => (sent.push(notice), { reached: true }),
            () => textShown,
        );
        const person = w.opaque('notifier', 'bob');
        expect(
            await (await w.send('notifier', { person, tag: 'approval.t-1', title: 'Approval waiting' })).json(),
        ).toEqual({ sent: true });
        textShown = false;
        await w.send('notifier', { person, tag: 'approval.t-1', title: 'Approved', replaces: true });
        expect(sent).toEqual([
            {
                userId: 'bob',
                source: 'plugin:notifier',
                trigger: 'plugin_notice',
                causeId: 'plugin:notifier:approval.t-1',
                from: 'Notifier',
                title: 'Approval waiting',
                message: '',
                path: '/plugins/notifier',
                tag: 'plugin:notifier:approval.t-1',
                titleOnly: true,
            },
            expect.objectContaining({ title: 'Approved', replaces: true, hideText: true }),
        ]);
        const bad = await w.send('notifier', { person, tag: 't', title: 'For ada@example.com' });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ code: 'plugins.notice_invalid' });
        expect((await w.send('notifier', 'x'.repeat(5000))).status).toBe(400);
        expect(sent).toHaveLength(2);
    });

    it('rate-limits each person’s notices from a plugin, with Retry-After', async () => {
        const w = await noticesWorld();
        w.platform.plugins.notices.useNotifier(
            async () => ({ reached: true }),
            () => true,
        );
        const person = w.opaque('notifier', 'bob');
        for (let i = 0; i < PLUGIN_NOTICES_PER_PERSON_PER_MINUTE; i++) {
            expect((await w.send('notifier', { person, tag: `t${i}`, title: 'Hi' })).status).toBe(200);
        }
        const limited = await w.send('notifier', { person, tag: 'over', title: 'Hi' });
        expect(limited.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
        expect(await limited.json()).toMatchObject({ code: 'plugins.notices_limited' });
        // Refused ones count against nobody: Bob's burst keeps the plugin's minute for others.
        for (let i = 0; i < 60; i++) {
            expect((await w.send('notifier', { person, tag: `again${i}`, title: 'Hi' })).status).toBe(429);
        }
        // Someone else is still reached.
        expect(
            (await w.send('notifier', { person: w.opaque('notifier', 'alice'), tag: 't', title: 'Hi' })).status,
        ).toBe(200);
    });
});
