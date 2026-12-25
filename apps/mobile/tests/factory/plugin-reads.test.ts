import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers, fixtureRead } from '../../src/factory/dev/fixture-broker';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { loadAccounts } from '../../src/net/factory/accounts';
import { loadChat } from '../../src/net/factory/chat';
import { createPluginSession, PluginLaunchError, sessionCookie } from '../../src/net/factory/plugin-session';
import {
    createPluginConnection,
    flatten,
    PLUGIN_ROUTE_ORIGIN,
    type PluginConnection,
} from '../../src/net/factory/plugin-transport';
import { loadProjects } from '../../src/net/factory/projects';
import { loadSessions, loadSessionText } from '../../src/net/factory/sessions';
import { loadTranscriptImage, loadTranscriptPage } from '../../src/net/factory/transcript';
import { BrokerError, loadApprovalDetail, loadWaiting } from '../../src/net/factory/waiting';
import { loadWork } from '../../src/net/factory/work';
import type { FetchFunction } from '../../src/net/fetch-function';

// The Factory app's reads through the Factory plugin on the workspace (socio-78 PR 6a): the plugin session held
// natively (launch, the code redeemed, its cookie sent by hand, a new launch on a 401), and every read the screens
// make, answered by a fake plugin that joins machines' views as the plugin does (phone.ts) and relays one item's
// reads to the machine that holds it (app-call.ts), each machine a fixture broker.

const NOW = Date.UTC(2026, 11, 11, 9, 41);
const WORKSPACE = 'https://acme.example.test';
const PLUGIN = 'https://factory.apps.example.test';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

type Answers = ReturnType<typeof fixtureAnswers>;
const VIEWS = ['waiting', 'work', 'sessions', 'accounts', 'projects'] as const;

/** The plugin's join (phone.ts `view`): lists of objects joined with `machine`, everything else per machine. */
function joined(view: (typeof VIEWS)[number], machines: Readonly<Record<string, Answers>>) {
    const out: Record<string, unknown[]> = {};
    const byMachine: Record<string, Record<string, unknown>> = {};
    const listed = [];
    for (const host of Object.keys(machines).sort()) {
        listed.push({ machine: host, at: NOW, receivedAt: NOW, ageMs: 1000, stale: false, has: true });
        for (const [field, value] of Object.entries(machines[host]![view] as Record<string, unknown>)) {
            if (Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null)) {
                (out[field] ??= []).push(...value.map((item) => ({ ...(item as object), machine: host })));
            } else if (field !== 'rev' && field !== 'now') {
                (byMachine[host] ??= {})[field] = value;
            }
        }
    }
    return { ...out, machines: listed, byMachine, rev: 12, epoch: 'e-1', now: NOW };
}

/** A workspace and its Factory plugin: the launch, the handoff, the views and the calls, every request kept. */
function fakePlugin(machines: Readonly<Record<string, Answers>> = { beastie: fixtureAnswers(NOW) }) {
    const requests: { url: string; cookie: string | undefined; method: string }[] = [];
    let code = 0;
    let session = 0;
    const live = new Set<string>();
    const pending = new Map<string, Response>();
    const state = { launches: 0, slowCalls: 0, stuck: false, launchStatus: 200, changes: [] as object[] };
    let lastChange: object = { rev: 12, changed: false, epoch: 'e-1' };
    const request: AuthedFetch = async (path, init) => {
        expect(path).toBe('/api/plugins/factory/launch');
        expect(init?.json).toEqual({ next: expect.any(String) });
        state.launches += 1;
        code += 1;
        return state.launchStatus === 200
            ? json({ url: `${PLUGIN}/__cb/auth?code=c${code}` })
            : json({ error: 'no' }, state.launchStatus);
    };
    const fetch: FetchFunction = async (url, init) => {
        const headers = (init.headers ?? {}) as Record<string, string>;
        requests.push({ url, cookie: headers.cookie, method: init.method ?? 'GET' });
        expect(init.credentials).toBe('omit');
        expect(init.redirect).toBe('manual');
        const at = new URL(url);
        expect(at.origin).toBe(PLUGIN);
        if (at.pathname === '/__cb/auth') {
            session += 1;
            live.add(`cb_app=s${session}`);
            return new Response(null, {
                status: 303,
                headers: { location: '/api/status', 'set-cookie': `cb_app=s${session}; Path=/; HttpOnly; Secure` },
            });
        }
        if (headers.cookie === undefined || !live.has(headers.cookie)) {
            return json({ error: 'sign in' }, 401);
        }
        if (at.pathname === '/api/status') {
            return json({ factory: true, api: 1 });
        }
        const view = at.pathname.slice('/api/app/'.length);
        if ((VIEWS as readonly string[]).includes(view)) {
            return json(joined(view as (typeof VIEWS)[number], machines));
        }
        if (at.pathname === '/api/app/changes') {
            lastChange = state.changes.shift() ?? { ...lastChange, changed: false };
            return json(lastChange);
        }
        if (at.pathname === '/api/app/call') {
            const id = at.searchParams.get('id') ?? '';
            const answer = pending.get(id);
            return answer === undefined
                ? json({ error: 'no_call' }, 404)
                : state.stuck
                  ? json({ pending: id }, 202)
                  : answer;
        }
        const machine = at.searchParams.get('machine') ?? '';
        const answers = machines[machine];
        if (answers === undefined) {
            return json({ error: 'No machine you keep by that name has its broker linked.' }, 404);
        }
        const query = new URLSearchParams(at.search);
        query.delete('machine');
        const answer = fixtureRead(answers, new URL(`https://broker.invalid/api/${view}?${query}`));
        if (state.slowCalls > 0) {
            state.slowCalls -= 1;
            const id = `call-${pending.size + 1}`;
            pending.set(id, answer);
            return json({ pending: id }, 202);
        }
        return answer;
    };
    const plugin = createPluginSession({ request, workspaceOrigin: WORKSPACE, fetch, userAgent: 'Factory/0.0 (test)' });
    return {
        plugin,
        requests,
        state,
        live,
        connection: createPluginConnection({
            session: plugin,
            sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
        }),
    };
}

describe('the plugin session, held natively', () => {
    it('launches, redeems the code with the redirect handed back, and sends the cookie to the plugin only', async () => {
        const { plugin, requests, state } = fakePlugin();
        expect(await plugin.open('/api/status')).toEqual({ status: 200, body: { factory: true, api: 1 } });
        expect(plugin.origin()).toBe(PLUGIN);
        expect(state.launches).toBe(1);
        expect(requests.map((r) => [new URL(r.url).pathname, r.cookie])).toEqual([
            ['/__cb/auth', undefined],
            ['/api/status', 'cb_app=s1'],
        ]);
    });

    it('launches once for requests that come together, and again, once, when the plugin says 401', async () => {
        const { plugin, live, state } = fakePlugin();
        const [a, b] = await Promise.all([plugin.fetch('/api/status'), plugin.fetch('/api/status')]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(state.launches).toBe(1);
        // Socio signed the plugin session out: the next request launches again and goes again.
        live.clear();
        expect((await plugin.fetch('/api/status')).status).toBe(200);
        expect(state.launches).toBe(2);
    });

    it('says why it can’t open: the launch’s refusal, or a handoff that sets no session', async () => {
        const { plugin, state } = fakePlugin();
        state.launchStatus = 404;
        await expect(plugin.fetch('/api/app/waiting')).rejects.toMatchObject({ status: 404 });
        await expect(plugin.fetch('/api/app/waiting')).rejects.toBeInstanceOf(PluginLaunchError);
        expect(plugin.origin()).toBeNull();
    });

    it('takes the session cookie and nothing else from the handoff', () => {
        expect(sessionCookie(['cb_app=v1; Path=/; HttpOnly'])).toBe('cb_app=v1');
        expect(sessionCookie(['cb_app=; Max-Age=0', 'cb_app=v2; Path=/'])).toBe('cb_app=v2');
        expect(sessionCookie(['cb_app=v3; Max-Age=0'])).toBeNull();
        expect(sessionCookie(['bad name=v'])).toBeNull();
        expect(sessionCookie([])).toBeNull();
    });
});

describe('every view through the plugin, as the broker’s', () => {
    const answers = fixtureAnswers(NOW);

    it('reads Waiting: tasks’ questions and approvals, session requests, sessions and sign-ins', async () => {
        const { connection } = fakePlugin();
        const list = await loadWaiting(connection);
        const direct = (await import('../../src/net/factory/waiting')).readWaiting(answers.waiting);
        expect(list.items.map((item) => [item.type, item.task])).toEqual(
            direct.items.map((item) => [item.type, item.task]),
        );
        expect(list.sessionApprovals.map((item) => item.id)).toEqual(direct.sessionApprovals.map((item) => item.id));
        expect(list.sessionApprovals.length).toBeGreaterThan(0);
        expect(list.items.some((item) => item.type === 'question')).toBe(true);
        expect(list.items.some((item) => item.type === 'approval')).toBe(true);
        expect(list.sessions.length).toBe(direct.sessions.length);
        expect(list.signins.length).toBe(direct.signins.length);
        expect(connection.machines()).toEqual([{ machine: 'beastie', ageMs: 1000, stale: false }]);
    });

    it('reads Work, Sessions, Accounts and Projects, a machine’s own fields at the top', async () => {
        const { connection } = fakePlugin();
        const work = await loadWork(connection);
        expect(work.tasks.length).toBe(answers.work.tasks.length);
        expect(work.kinds).toEqual(answers.work.kinds);
        expect((await loadSessions(connection)).sessions.length).toBe(answers.sessions.sessions.length);
        const accounts = await loadAccounts(connection);
        expect(accounts.accounts.length).toBe(answers.accounts.accounts.length);
        expect(accounts.thresholds).toEqual((await loadAccounts(connectionOf(answers))).thresholds);
        const projects = await loadProjects(connection);
        expect(projects).toMatchObject({ available: true });
    });

    it('reads empty views when no machine of this person’s has pushed one', async () => {
        const { connection } = fakePlugin({});
        expect((await loadWaiting(connection)).items).toEqual([]);
        expect((await loadWork(connection)).tasks).toEqual([]);
        expect((await loadSessions(connection)).sessions).toEqual([]);
        expect(connection.machines()).toEqual([]);
    });

    it('joins plain lists and keeps the first machine’s other fields', () => {
        const body = { tasks: [], byMachine: { b: { kinds: ['fix', 'docs'], x: 2 }, a: { kinds: ['fix'], x: 1 } } };
        expect(flatten('work', body)).toMatchObject({ kinds: ['fix', 'docs'], x: 1, tasks: [], profiles: [] });
    });
});

describe('one item’s reads, from the machine that holds it', () => {
    it('reads a question’s chat, an approval’s whole request and a session request’s', async () => {
        const { connection, requests } = fakePlugin();
        const list = await loadWaiting(connection);
        const question = list.items.find((item) => item.type === 'question')!;
        const chat = await loadChat(connection, question.task);
        expect(chat.items.length).toBeGreaterThan(0);
        const approval = list.items.find((item) => item.type === 'approval')!;
        const detail = await loadApprovalDetail(connection, Number((approval as { id: number }).id));
        expect(detail.task).toBe(approval.task);
        const request = list.sessionApprovals[0]!;
        const asked = await loadApprovalDetail(connection, request.id);
        expect(asked.session).toBe(request.session);
        // Each went to the machine, by name, with the broker's own query.
        const calls = requests.filter((r) => /\/api\/app\/(chat|approval)/.test(r.url)).map((r) => new URL(r.url));
        expect(calls.every((url) => url.searchParams.get('machine') === 'beastie')).toBe(true);
        expect(calls[0]!.searchParams.get('task')).toBe(question.task);
    });

    it('reads a session, its transcript and one of its pictures', async () => {
        const { connection } = fakePlugin();
        const sessions = await loadSessions(connection);
        expect(await loadSessionText(connection, { id: 's-1' })).toBe(fixtureAnswers(NOW).sessionTexts['s-1']);
        const page = await loadTranscriptPage(connection, 's-1');
        const picture = page.items.find((item) => item.kind === 'image' && 'image' in item && item.image !== null) as
            | { image: string }
            | undefined;
        expect(sessions.sessions.length).toBeGreaterThan(0);
        expect(picture).toBeDefined();
        expect(await loadTranscriptImage(connection, 's-1', picture!.image)).toMatch(/^data:image\/png;base64,/);
    });

    it('waits for a machine that answers late, and says so when it doesn’t answer at all', async () => {
        const { connection, state } = fakePlugin();
        await loadSessions(connection);
        state.slowCalls = 1;
        expect(await loadSessionText(connection, { id: 's-1' })).toBe(fixtureAnswers(NOW).sessionTexts['s-1']);
        state.slowCalls = 1;
        state.stuck = true;
        await expect(loadSessionText(connection, { id: 's-1' })).rejects.toMatchObject({
            status: 504,
            message: 'beastie didn’t answer in time. Try again.',
        });
    });

    it('asks the right machine of two, and refuses an item it can’t place', async () => {
        const other = fixtureAnswers(NOW);
        const { connection, requests } = fakePlugin({ beastie: fixtureAnswers(NOW), rog: other });
        await loadSessions(connection);
        // Both machines list the fixture's sessions: which one holds it is ambiguous.
        await expect(loadSessionText(connection, { id: 's-1' })).rejects.toBeInstanceOf(BrokerError);
        await expect(loadSessionText(connection, { id: 'no-such' })).rejects.toMatchObject({ status: 404 });
        expect(requests.some((r) => r.url.includes('/api/app/session?'))).toBe(false);
    });

    it('refuses actions before anything is sent, until they come through the plugin', async () => {
        const { connection, requests } = fakePlugin();
        const answer = await connection.fetch(`${PLUGIN_ROUTE_ORIGIN}/api/answer`, { method: 'POST', body: '{}' });
        expect(answer.status).toBe(501);
        expect(requests).toEqual([]);
    });
});

describe('changes, through the plugin’s held poll', () => {
    it('reads everything when a machine sent something newer, or the plugin restarted', async () => {
        const { connection, state } = fakePlugin();
        state.changes.push(
            { rev: 12, changed: false, epoch: 'e-1' },
            { rev: 13, changed: true, epoch: 'e-1' },
            { rev: 13, changed: false, epoch: 'e-1' },
            { rev: 1, changed: false, epoch: 'e-2' },
        );
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
        stop();
        expect(heard).toHaveBeenCalledWith({ type: 'reconnected', task: null });
    });
});

/** The fixture's own answers, read directly, to compare with. */
function connectionOf(answers: Answers): PluginConnection {
    return {
        origin: 'https://broker.invalid',
        headers: () => ({}),
        fetch: async (url) => fixtureRead(answers, new URL(url)),
        machines: () => null,
    };
}
