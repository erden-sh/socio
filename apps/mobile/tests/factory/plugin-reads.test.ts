import { describe, expect, it, vi } from 'vitest';

import { fixtureAnswers, fixtureRead, fixtureWrite, type FixtureUploads } from '../../src/factory/dev/fixture-broker';
import type { AuthedFetch } from '../../src/net/authed-fetch';
import { AbortedError } from '../../src/net/errors';
import { loadAccounts } from '../../src/net/factory/accounts';
import { loadBacklog, loadBacklogItem } from '../../src/net/factory/backlog';
import { loadChat, sendMessage } from '../../src/net/factory/chat';
import { clip } from '../../src/net/factory/plugin-details';
import { createPluginSession } from '../../src/net/factory/plugin-session';
import { createPluginConnection, flatten } from '../../src/net/factory/plugin-transport';
import { loadProjects } from '../../src/net/factory/projects';
import { loadSessions, loadSessionText, replyToSession, uploadSessionImage } from '../../src/net/factory/sessions';
import { brokerTaskId, qualifiedTaskId } from '../../src/net/factory/task-ids';
import { loadTranscriptImage, loadTranscriptPage } from '../../src/net/factory/transcript';
import {
    acknowledgeResult,
    acknowledgeSession,
    answerQuestion,
    BrokerError,
    BrokerUnreachableError,
    decideApproval,
    loadApprovalDetail,
    loadWaiting,
    readWaiting,
    sendSigninCode,
    steadyNow,
} from '../../src/net/factory/waiting';
import { cancelTask, loadWork, startTask } from '../../src/net/factory/work';
import type { FetchFunction } from '../../src/net/fetch-function';

// The Factory app's reads through the Factory plugin on the workspace (socio-78 PRs 6a-2 and 6a-3), over the plugin
// session (plugin-session.test.ts): every view and one item's reads, routed by the owner map, what the push leaves
// out read back, the change poll, and the actions (6b-1), answered by a fake plugin. Each machine is a fixture broker
// whose views go through the broker's push cut (link-app.ts `phoneViews`) and the plugin's join (phone.ts `view`);
// one item's reads and actions are relayed to the machine named (app-call.ts), with its pending answers and the
// calls it lets go.

const NOW = Date.UTC(2026, 11, 11, 9, 41);
const WORKSPACE = 'https://acme.example.test';
const PLUGIN = 'https://factory.apps.example.test';
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Answers = ReturnType<typeof fixtureAnswers>;
const VIEWS = ['waiting', 'work', 'sessions', 'accounts', 'projects'] as const;
type Obj = Record<string, unknown>;
const pick = (from: Obj, fields: readonly string[]) =>
    Object.fromEntries(fields.filter((field) => Object.hasOwn(from, field)).map((field) => [field, from[field]]));

/** A machine whose approvals' whole requests hold what its waiting list shows (questions, a form's schema). */
function machine({ withPromptOnComputer = false } = {}): Answers {
    const answers = fixtureAnswers(NOW);
    // The read-limit and sharing tests count the four sessions the fixture had before socio-231's s-5 (a session whose
    // prompt is open on the computer); only the test of what a session asks lists it.
    if (!withPromptOnComputer) {
        const list = answers.sessions as Obj;
        // Their reads count once per state: a question this phone can answer is read on every view read, so they ask
        // nothing.
        list.sessions = (list.sessions as Obj[])
            .filter((each) => each.id !== 's-5')
            .map((each) => (each.ask === undefined ? each : { ...each, ask: null }));
        const waiting = answers.waiting as Obj;
        waiting.items = (waiting.items as Obj[]).filter((each) => each.session !== 's-5' || each.type !== 'session');
    }
    const approvals = answers.approvals as Record<number, Obj>;
    approvals[43]!.input = JSON.stringify({
        questions: [
            {
                question: 'Delete the 2019 tags too?',
                header: 'Old tags',
                multiSelect: false,
                options: [
                    { label: 'Delete them', description: 'Nothing has pulled them since March.' },
                    { label: 'Keep them', description: 'Leave the 2019 tags where they are.' },
                ],
            },
        ],
    });
    approvals[44]!.input = JSON.stringify({
        server: 'docs',
        message: 'Where should the index go?',
        schema: {
            type: 'object',
            properties: {
                folder: { type: 'string', title: 'Folder' },
                rebuild: { type: 'boolean', title: 'Rebuild now' },
            },
            required: ['folder'],
        },
    });
    return answers;
}

/** The fields each action's body must carry, as the broker's phone API checks them. */
const ACTION_FIELDS: Readonly<Record<string, readonly string[]>> = {
    answer: ['task', 'question', 'text'],
    approve: ['id', 'decision', 'reason'],
    send: ['to', 'text'],
    ack: ['task', 'rev'],
    start: ['profile', 'cwd', 'goal'],
    cancel: ['task'],
    'session-send': ['session', 'text'],
    'session-ack': ['session', 'rev'],
    'signin-code': ['account', 'code'],
    'session/upload': ['session', 'media_type', 'data'],
};

/** A machine with only some of its lists: no sessions listed, or nothing waiting. */
function without(...lists: ('sessions' | 'waiting' | 'work')[]): Answers {
    const answers = machine();
    if (lists.includes('work')) {
        (answers.work as Obj).tasks = [];
        (answers.work as Obj).profiles = [];
    }
    if (lists.includes('sessions')) {
        (answers.sessions as Obj).sessions = [];
    }
    if (lists.includes('waiting')) {
        (answers.waiting as Obj).items = [];
    }
    return answers;
}

/** A machine that lists no session and has nothing waiting. */
function bare(): Answers {
    const answers = machine();
    (answers.sessions as Obj).sessions = [];
    (answers.waiting as Obj).items = [];
    return answers;
}

/** The broker's push of one view (link-app.ts `phoneViews`): labels only. */
function pushed(view: (typeof VIEWS)[number], answers: Answers): Obj {
    const raw = answers[view] as Obj;
    if (view === 'waiting') {
        const items = (raw.items as Obj[]).map((item) => {
            // An open sign-in goes as a flag and its account only: never its page (socio-plugins#287).
            if (item.type === 'signin') {
                return pick(item, ['type', 'id', 'account', 'goal', 'at', 'expires_in']);
            }
            if (item.type === 'approval') {
                const fields = [
                    'type',
                    'interactive',
                    'id',
                    'task',
                    'session',
                    'goal',
                    'account',
                    'label',
                    'chat',
                    'at',
                    'waited',
                    'notices',
                    'escalated',
                ];
                return { ...pick(item, fields), text: String(item.text).split(' ', 1)[0], more: true };
            }
            if (item.type === 'session') {
                const fields = ['type', 'session', 'state', 'rev', 'at', 'goal', 'account', 'label', 'chat'];
                return { ...pick(item, fields), text: '', more: true };
            }
            return item;
        });
        return { ...raw, items };
    }
    if (view === 'sessions') {
        const sessions = (raw.sessions as Obj[]).map((each) => ({
            ...pick(each, ['id', 'name', 'label', 'account', 'state', 'since', 'reply']),
            text: '',
            more: true,
        }));
        return { ...raw, sessions };
    }
    return raw;
}

/** The plugin's join (phone.ts `view`): lists of objects joined with `machine`, everything else per machine. */
function joined(view: (typeof VIEWS)[number], machines: Readonly<Record<string, Answers>>, rev: number, epoch: string) {
    const out: Record<string, unknown[]> = {};
    const byMachine: Record<string, Obj> = {};
    const listed = [];
    for (const host of Object.keys(machines).sort()) {
        listed.push({ machine: host, at: NOW, receivedAt: NOW, ageMs: 1000, stale: false, has: true });
        for (const [field, value] of Object.entries(pushed(view, machines[host]!))) {
            if (Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null)) {
                (out[field] ??= []).push(...value.map((item) => ({ ...(item as object), machine: host })));
            } else {
                (byMachine[host] ??= {})[field] = value;
            }
        }
    }
    for (const reserved of ['machines', 'byMachine', 'rev', 'epoch', 'now']) {
        delete out[reserved];
    }
    return { ...out, machines: listed, byMachine, rev, epoch, now: NOW };
}

interface FakeOptions {
    /** The plugin's backlog pages by offset (`GET /api/app/backlog`), or null for a plugin without the read; 403 refuses it. */
    backlog: Readonly<Record<string, unknown>> | null | 403;
    /** Calls answered 202 before their answer. */
    slowCalls: number;
    /** The plugin lets every pending call go (404 `no_call`) on its next ask. */
    letGo: boolean;
    launchStatus: number;
    /** The handoff sets no cookie. */
    noCookie: boolean;
    /** Answers to the change poll, in order; then the last again, unchanged. */
    changes: Obj[];
    rev: number;
    /** Machines whose approval reads fail. */
    failingDetails: Set<string>;
    /** The views' epoch (the plugin's process). */
    epoch: string;
    /** Held until it settles: every view's answer (made when asked), and every call to a machine. */
    holdViews: Promise<void> | null;
    /** The next answer to which run is current is made as asked, then held until this settles. */
    holdChange: Promise<void> | null;
    /** A write's answer is lost on the way back: its post's, or its result's when asked for. */
    loseAnswer: 'post' | 'poll' | null;
    /** Which run is current can't be told: no answer, or a refusal. */
    changeFails: 'network' | 'status' | null;
    /** Per view: held before its answer is made (`before`), or after (`after`). */
    before: Record<string, Promise<void>>;
    after: Record<string, Promise<void>>;
    /** Held until it settles: every call to a machine for one op (`session`, `approval`). */
    holdOps: Record<string, Promise<void>>;
    /** Per view: answered with a refusal (`status`) or a body that isn't JSON (`json`). */
    brokenViews: Record<string, 'status' | 'json'>;
}

/** A workspace and its Factory plugin: the launch, the handoff, the views and the calls, every request kept. */
function fakePlugin(
    start: Readonly<Record<string, Answers>> = { beastie: machine() },
    timeoutMs?: number,
    detailWaitMs?: number,
) {
    const requests: { url: URL; cookie: string | undefined }[] = [];
    let code = 0;
    let session = 0;
    const live = new Set<string>();
    const pending = new Map<string, Response>();
    const posts: { host: string; op: string; body: Obj }[] = [];
    /** Each machine's broker keeps its own pictures (the fixture broker's uploads), so a reply can name one. */
    const uploads = new Map<string, FixtureUploads>();
    const state: FakeOptions & { launches: number; machines: Readonly<Record<string, Answers>> } = {
        launches: 0,
        slowCalls: 0,
        letGo: false,
        launchStatus: 200,
        noCookie: false,
        changes: [],
        rev: 12,
        failingDetails: new Set(),
        epoch: 'e-1',
        holdViews: null,
        holdChange: null,
        changeFails: null,
        loseAnswer: null,
        before: {},
        after: {},
        holdOps: {},
        brokenViews: {},
        machines: start,
        backlog: null,
    };
    const request: AuthedFetch = async (path, init) => {
        expect(path).toBe('/api/plugins/factory/launch');
        expect(init?.json).toEqual({ next: '/' });
        state.launches += 1;
        code += 1;
        return state.launchStatus === 200
            ? json({ url: `${PLUGIN}/__cb/auth?code=c${code}` })
            : json({ error: 'no' }, state.launchStatus);
    };
    let lastChange: Obj | null = null;
    const fetch: FetchFunction = async (url, init) => {
        const headers = (init.headers ?? {}) as Record<string, string>;
        const at = new URL(url);
        requests.push({ url: at, cookie: headers.cookie });
        expect(init.credentials).toBe('omit');
        expect(init.redirect).toBe('manual');
        expect(at.origin).toBe(PLUGIN);
        if (at.pathname === '/__cb/auth') {
            session += 1;
            live.add(`__Host-cb_app=s${session}`);
            const headers: Record<string, string> = { location: '/' };
            if (!state.noCookie) {
                headers['set-cookie'] = `__Host-cb_app=s${session}; Path=/; HttpOnly; Secure`;
            }
            return new Response(null, { status: 303, headers });
        }
        if (headers.cookie === undefined || !live.has(headers.cookie)) {
            return json({ error: 'Open Factory from Socio' }, 401);
        }
        if (at.pathname === '/api/app/backlog') {
            if (state.backlog === 403) {
                return json({ error: 'backlog_admins_only', message: 'Only admins read the backlog here.' }, 403);
            }
            const page = state.backlog?.[at.searchParams.get('offset') ?? '0'];
            return page === undefined ? json({ error: 'not found' }, 404) : json(page);
        }
        const view = at.pathname.slice('/api/app/'.length);
        if ((VIEWS as readonly string[]).includes(view)) {
            await state.before[view];
            if (state.brokenViews[view] === 'status') {
                return json({ error: 'down' }, 503);
            }
            if (state.brokenViews[view] === 'json') {
                return new Response('{"tasks": [', { status: 200, headers: { 'content-type': 'application/json' } });
            }
            const body = joined(view as (typeof VIEWS)[number], state.machines, state.rev, state.epoch);
            await state.holdViews;
            await state.after[view];
            return json(body);
        }
        if (at.pathname === '/api/app/changes') {
            const hold = state.holdChange;
            state.holdChange = null;
            if (state.changeFails !== null) {
                await hold;
                if (state.changeFails === 'network') {
                    throw new TypeError('Network request failed');
                }
                return json({ error: 'down' }, 500);
            }
            // The queued answers in order, then the last of them again, unchanged; with none ever queued, the plugin
            // as it is, made as asked.
            const queued = state.changes.shift();
            lastChange = queued ?? (lastChange === null ? null : { ...lastChange, changed: false });
            const answer = lastChange ?? { rev: state.rev, changed: false, epoch: state.epoch };
            await hold;
            return json(answer);
        }
        if (at.pathname === '/api/app/call' && state.loseAnswer === 'poll') {
            state.loseAnswer = null;
            throw new TypeError('Network request failed');
        }
        if (at.pathname === '/api/app/call') {
            const id = at.searchParams.get('id') ?? '';
            const answer = pending.get(id);
            if (answer === undefined || state.letGo) {
                return json({ error: 'no_call' }, 404);
            }
            if (state.slowCalls > 0) {
                state.slowCalls -= 1;
                return json({ pending: id }, 202);
            }
            return answer;
        }
        const host = at.searchParams.get('machine') ?? '';
        const answers = state.machines[host];
        if (answers === undefined) {
            return json({ error: 'unknown_machine' }, 404);
        }
        await state.holdOps[view];
        if (init.method === 'POST') {
            // An action, run once by that machine's broker: kept, and answered as the fixture broker answers.
            const body = JSON.parse(String(init.body)) as Obj;
            posts.push({ host, op: view, body });
            // The broker's own checks: each action's fields, as its phone API refuses a body without them.
            const missing = (ACTION_FIELDS[view] ?? []).filter((field) => body[field] === undefined);
            if (missing.length > 0) {
                return json({ error: `missing ${missing.join(', ')}` }, 400);
            }
            if (state.loseAnswer === 'post') {
                state.loseAnswer = null;
                throw new TypeError('Network request failed');
            }
            if (!uploads.has(host)) {
                uploads.set(host, new Map());
            }
            const done = fixtureWrite(new URL(`https://broker.invalid/api/${view}`), body, uploads.get(host));
            if (state.slowCalls > 0) {
                state.slowCalls -= 1;
                const id = `call-${pending.size + 1}`;
                pending.set(id, done);
                return json({ pending: id }, 202);
            }
            return done;
        }
        if ((view === 'approval' || view === 'signin') && state.failingDetails.has(host)) {
            return json({ error: 'The broker answered 500.' }, 502);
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
    const scope = new AbortController();
    const plugin = createPluginSession({
        request,
        workspaceOrigin: WORKSPACE,
        fetch,
        userAgent: 'Factory/0.0 (test)',
        signal: scope.signal,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    // What the transport asks of the session, with the machines it held as it asked.
    const sent: { path: string; machines: readonly string[] | null }[] = [];
    const connection = createPluginConnection({
        session: {
            origin: () => plugin.origin(),
            forget: () => plugin.forget(),
            fetch: (path, init) => {
                sent.push({ path, machines: connection.machines()?.map((each) => each.machine) ?? null });
                return plugin.fetch(path, init);
            },
        },
        signal: scope.signal,
        sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
        ...(detailWaitMs === undefined ? {} : { detailWaitMs }),
    });
    const calls = (op: string) => requests.filter((r) => r.url.pathname === `/api/app/${op}`).map((r) => r.url);
    return { plugin, requests, state, live, scope, connection, calls, posts, sent };
}

describe("the factory's backlog, through the plugin", () => {
    it("reads the plugin's backlog, page by page, with no machine asked", async () => {
        const { connection, state, requests } = fakePlugin();
        state.backlog = {
            '0': {
                projects: [{ id: 'factory', name: 'Factory' }],
                tasks: [{ id: 'factory-1', stream: 'factory', title: 'One' }],
                nextOffset: 1,
            },
            '1': {
                projects: [{ id: 'factory', name: 'Factory' }],
                tasks: [{ id: 'factory-2', stream: 'factory', title: 'Two' }],
                nextOffset: null,
            },
        };
        const answer = await loadBacklog(connection);
        expect(answer.available && answer.items.map((item) => item.id)).toEqual(['factory-1', 'factory-2']);
        const asked = requests.filter((r) => r.url.pathname === '/api/app/backlog').map((r) => r.url.search);
        // Only the read's own query goes on to the plugin: the closed items too, and the page.
        expect(asked).toEqual(['?closed=1', '?closed=1&offset=1']);
    });

    it('is not there when the plugin has no backlog read yet (404), or keeps it to admins (403)', async () => {
        const { connection, state } = fakePlugin();
        await expect(loadBacklog(connection)).resolves.toEqual({ available: false, why: 'missing' });
        state.backlog = 403;
        await expect(loadBacklog(connection)).resolves.toEqual({ available: false, why: 'refused' });
    });

    it('asks the plugin for one item by its id', async () => {
        const { connection, state, requests } = fakePlugin();
        state.backlog = {
            '0': { projects: [], tasks: [{ id: 'factory-1', stream: 'factory', title: 'One', statement: 'Whole.' }] },
        };
        expect((await loadBacklogItem(connection, 'factory-1'))?.statement).toBe('Whole.');
        expect(requests.filter((r) => r.url.pathname === '/api/app/backlog').map((r) => r.url.search)).toEqual([
            '?task=factory-1',
        ]);
    });
});

describe('every view through the plugin, as the broker’s', () => {
    it('reads Waiting with what the push left out read back: requests, questions, forms and replies', async () => {
        const { connection } = fakePlugin();
        const list = await loadWaiting(connection);
        const direct = readWaiting(machine().waiting);
        expect(list.unreadable).toBe(0);
        // Each task id carries its machine.
        expect(list.items.map((item) => [item.type, item.task])).toEqual(
            direct.items.map((item) => [item.type, item.task === null ? null : qualifiedTaskId('beastie', item.task)]),
        );
        // Each session request is the kind it is: a permission, a question with its choices, a form with its fields.
        expect(list.sessionApprovals.map(({ questions, form }) => ({ questions, form }))).toEqual(
            direct.sessionApprovals.map(({ questions, form }) => ({ questions, form })),
        );
        expect(list.sessionApprovals[0]!.text).toBe(
            'Bash {"command":"git push origin main","description":"Push 2 commits to main"}',
        );
        const approval = list.items.find((item) => item.type === 'approval')!;
        expect(approval.text).toMatch(/^Bash \{"command":"git push origin gates\/arm64-images"/);
        // A session waiting on the person shows its last reply again.
        const texts = fixtureAnswers(NOW).sessionTexts as Record<string, string>;
        expect(list.sessions.map((each) => each.text)).toEqual(
            list.sessions.map((each) => clip(texts[each.session] ?? '', 300).text),
        );
        // A sign-in's page isn't pushed: it is read back from its machine.
        const signin = readWaiting(machine().waiting).signins[0]!;
        expect(list.signins.map(({ id, account, url }) => ({ id, account, url }))).toEqual([
            { id: signin.id, account: signin.account, url: signin.url },
        ]);
        expect(connection.machines()).toEqual([{ machine: 'beastie', ageMs: 1000, stale: false }]);
    });

    it('reads its whole request once while an approval waits, and a reply once per session state', async () => {
        const { connection, calls } = fakePlugin();
        await loadWaiting(connection);
        await loadWaiting(connection);
        const ids = calls('approval').map((url) => url.searchParams.get('id'));
        expect([...ids].sort()).toEqual(['41', '42', '43', '44']);
        expect(calls('session').length).toBe(2);
    });

    it('reads a reply again for a new state or once its session has left every view, never keeping old ones', async () => {
        const { connection, state, calls } = fakePlugin();
        await loadSessions(connection);
        const read = calls('session').length;
        await loadSessions(connection);
        expect(calls('session').length).toBe(read);
        state.machines = {};
        await loadSessions(connection);
        await loadWaiting(connection);
        state.machines = { beastie: machine() };
        await loadSessions(connection);
        expect(calls('session').length).toBe(read * 2);
    });

    it('drops a reply that settles after its session left every view (socio-189)', async () => {
        const { connection, state, calls } = fakePlugin();
        const gate = barrier();
        state.holdOps.session = gate.wait;
        const first = loadSessions(connection);
        await vi.waitFor(() => expect(calls('session').length).toBeGreaterThan(0));
        const read = calls('session').length;
        // The sessions leave every view while their replies are still being read.
        delete state.holdOps.session;
        state.machines = { beastie: bare() };
        await loadSessions(connection);
        await loadWaiting(connection);
        gate.open();
        await first;
        // Back in a view in the same state: read again, not kept from before.
        state.machines = { beastie: machine() };
        await loadSessions(connection);
        expect(calls('session').length).toBe(read * 2);
    });

    it('reads a reply again, once for both views, when its session’s state moves on while listed', async () => {
        const { connection, state, calls } = fakePlugin();
        await loadWaiting(connection);
        await loadSessions(connection);
        const read = calls('session').filter((url) => url.searchParams.get('id') === 's-3').length;
        const moved = machine();
        const later = NOW + 60_000;
        (moved.sessions.sessions.find((each) => each.id === 's-3') as Obj).since = later;
        ((moved.waiting as Obj).items as Obj[]).find((item) => item.session === 's-3' && item.type === 'session')!.rev =
            later;
        moved.sessionTexts['s-3'] = 'Tagged and deleted the 2019 images.';
        state.machines = { beastie: moved };
        const waiting = await loadWaiting(connection);
        const sessions = await loadSessions(connection);
        expect(waiting.sessions.find((each) => each.session === 's-3')!.text).toBe(
            'Tagged and deleted the 2019 images.',
        );
        expect(sessions.sessions.find((each) => each.id === 's-3')!.text).toBe('Tagged and deleted the 2019 images.');
        expect(calls('session').filter((url) => url.searchParams.get('id') === 's-3').length).toBe(read + 1);
    });

    it('reads anew a session that left every view and came back while its old read was still out', async () => {
        const { connection, state, calls } = fakePlugin(undefined, undefined, 1_000);
        const gate = barrier();
        state.holdOps.session = gate.wait;
        const leaving = new AbortController();
        const first = loadSessions(connection, leaving.signal);
        await vi.waitFor(() => expect(calls('session').length).toBeGreaterThan(0));
        leaving.abort();
        await expect(first).rejects.toBeInstanceOf(AbortedError);
        const before = calls('session').length;
        // Gone from every view, then back in the same state before the old read settles.
        delete state.holdOps.session;
        state.machines = { beastie: bare() };
        await loadSessions(connection);
        await loadWaiting(connection);
        state.machines = { beastie: machine() };
        // Its new read waits for a free slot (the old reads hold them), then goes: never the old read shared.
        const back = loadSessions(connection);
        gate.open();
        await back;
        expect(calls('session').length).toBe(before * 2);
    });

    it('shows a view without the details a slow machine holds back, and reads again once they are in', async () => {
        const { connection, state, calls } = fakePlugin(undefined, undefined, 20);
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(calls('changes').length).toBeGreaterThan(0));
        const gate = barrier();
        state.holdOps.session = gate.wait;
        const list = await loadSessions(connection);
        expect(list.sessions.map((each) => each.text)).toEqual(list.sessions.map(() => ''));
        const read = calls('session').length;
        expect(heard).not.toHaveBeenCalled();
        gate.open();
        await vi.waitFor(() => expect(heard).toHaveBeenCalledWith({ type: 'reconnected', task: null }));
        stop();
        const again = await loadSessions(connection);
        expect(again.sessions[0]!.text).toBe(clip(fixtureAnswers(NOW).sessionTexts['s-1']!, 300).text);
        expect(calls('session').length).toBe(read);
    });

    it('reads again as each late detail comes in, never waiting for the slowest, and not for one that failed', async () => {
        const { connection, state, calls } = fakePlugin(undefined, undefined, 20);
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(calls('changes').length).toBeGreaterThan(0));
        const requests = barrier();
        const replies = barrier();
        state.holdOps.approval = requests.wait;
        state.holdOps.session = replies.wait;
        const first = await loadWaiting(connection);
        expect(first.unreadable).toBe(2);
        // The requests come in while the replies are still out: read again at once.
        requests.open();
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        expect((await loadWaiting(connection)).unreadable).toBe(0);
        replies.open();
        stop();
        // A late read that fails asks for no reread (no session waiting here, so only the requests are read).
        const approvalsOnly = machine();
        const items = (approvalsOnly.waiting as Obj).items as Obj[];
        (approvalsOnly.waiting as Obj).items = items.filter((item) => item.type !== 'session');
        const failing = fakePlugin({ beastie: approvalsOnly }, undefined, 20);
        const quiet = vi.fn();
        const stopQuiet = failing.connection.changes!(quiet);
        await vi.waitFor(() => expect(failing.calls('changes').length).toBeGreaterThan(0));
        const held = barrier();
        failing.state.holdOps.approval = held.wait;
        failing.state.failingDetails.add('beastie');
        await loadWaiting(failing.connection);
        held.open();
        await vi.waitFor(() => expect(failing.calls('approval').length).toBeGreaterThan(0));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(quiet).not.toHaveBeenCalled();
        stopQuiet();
    });

    it('reads at most four details at once on the connection, whichever views ask', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine(), b: machine() });
        const gate = barrier();
        state.holdOps.session = gate.wait;
        state.holdOps.approval = gate.wait;
        const both = Promise.all([loadWaiting(connection), loadSessions(connection)]);
        await vi.waitFor(() => expect(calls('session').length + calls('approval').length).toBe(4));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(calls('session').length + calls('approval').length).toBe(4);
        gate.open();
        await both;
        expect(calls('session').length + calls('approval').length).toBeGreaterThan(4);
    });

    it('shares a reply between Waiting and Sessions, each stopping only its own wait', async () => {
        const text = clip(fixtureAnswers(NOW).sessionTexts['s-3']!, 300).text;
        for (const leaves of ['waiting', 'sessions'] as const) {
            const { connection, state, calls } = fakePlugin();
            await loadWork(connection);
            const gate = barrier();
            state.holdOps.session = gate.wait;
            const leaving = new AbortController();
            const waiting = loadWaiting(connection, leaves === 'waiting' ? leaving.signal : undefined);
            const sessions = loadSessions(connection, leaves === 'sessions' ? leaving.signal : undefined);
            // Both wait on the one read of each session they share.
            await vi.waitFor(() => expect(calls('session').length).toBe(4));
            await new Promise((resolve) => setTimeout(resolve, 5));
            expect(calls('session').filter((url) => url.searchParams.get('id') === 's-3').length).toBe(1);
            leaving.abort();
            await expect(leaves === 'waiting' ? waiting : sessions).rejects.toBeInstanceOf(AbortedError);
            gate.open();
            if (leaves === 'waiting') {
                expect((await sessions).sessions.find((each) => each.id === 's-3')!.text).toBe(text);
            } else {
                expect((await waiting).sessions.find((each) => each.session === 's-3')!.text).toBe(text);
            }
            expect(calls('session').length).toBe(4);
        }
    });

    it('shares an approval’s request between two reads of Waiting, each stopping only its own wait', async () => {
        const { connection, state, calls } = fakePlugin();
        const gate = barrier();
        state.holdOps.approval = gate.wait;
        const leaving = new AbortController();
        const first = loadWaiting(connection, leaving.signal);
        const second = loadWaiting(connection);
        await vi.waitFor(() => expect(calls('approval').length).toBe(4));
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(calls('approval').length).toBe(4);
        leaving.abort();
        await expect(first).rejects.toBeInstanceOf(AbortedError);
        gate.open();
        const list = await second;
        expect(list.sessionApprovals.find((item) => item.questions !== null)!.questions![0]!.options.length).toBe(2);
        expect(calls('approval').length).toBe(4);
    });

    it('keeps a reply another view is still reading when one view finishes without it', async () => {
        const { connection, state, calls } = fakePlugin();
        await loadWork(connection);
        const gate = barrier();
        state.holdOps.session = gate.wait;
        const sessions = loadSessions(connection);
        await vi.waitFor(() => expect(calls('session').length).toBe(4));
        // Waiting lists only some of them, and finishes first.
        state.machines = { beastie: { ...machine(), waiting: { now: NOW, items: [] } } };
        await loadWaiting(connection);
        gate.open();
        await sessions;
        state.machines = { beastie: machine() };
        await loadSessions(connection);
        expect(calls('session').length).toBe(4);
    });

    it('takes a question’s choices and a form’s fields from the broker’s read when it sends them', async () => {
        const answers = machine();
        const approvals = answers.approvals as Record<number, Obj>;
        const own = [{ question: 'Keep the 2019 tags?', header: 'Broker', multi: false, options: [] }];
        approvals[43]!.questions = own;
        approvals[44]!.form = { message: 'From the broker', fields: [], more: false };
        const { connection } = fakePlugin({ beastie: answers });
        const list = await loadWaiting(connection);
        expect(list.sessionApprovals.map((item) => item.questions?.[0]?.header ?? null)).toContain('Broker');
        expect(list.sessionApprovals.map((item) => item.form?.message ?? null)).toContain('From the broker');
    });

    it('leaves a question whose request can’t be read out, counted, never shown as a permission', async () => {
        const { connection, state } = fakePlugin();
        state.failingDetails.add('beastie');
        const list = await loadWaiting(connection);
        expect(list.sessionApprovals.map((item) => item.text)).toEqual(['Bash']);
        expect(list.unreadable).toBe(2);
        // The next read asks again.
        state.failingDetails.clear();
        expect((await loadWaiting(connection)).unreadable).toBe(0);
    });

    it('reads Work, Sessions, Accounts and Projects, a machine’s own fields at the top', async () => {
        const { connection } = fakePlugin();
        const answers = fixtureAnswers(NOW);
        const work = await loadWork(connection);
        expect(work.tasks.length).toBe(answers.work.tasks.length);
        expect(work.kinds).toEqual(answers.work.kinds);
        const sessions = await loadSessions(connection);
        expect(sessions.sessions.map((each) => each.id)).toEqual(
            answers.sessions.sessions.map((each) => each.id).filter((id) => id !== 's-5'),
        );
        expect(sessions.sessions[0]!.text).toBe(clip(answers.sessionTexts['s-1']!, 300).text);
        const accounts = await loadAccounts(connection);
        expect(accounts.accounts.length).toBe(answers.accounts.accounts.length);
        expect(accounts.thresholds).toEqual({ fiveHour: 90, weekly: 90 });
        expect(await loadProjects(connection)).toMatchObject({ available: true, rev: 12 });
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
    it('reads a question’s chat, a task approval’s whole request and a session request’s', async () => {
        const { connection, calls } = fakePlugin();
        const list = await loadWaiting(connection);
        const question = list.items.find((item) => item.type === 'question')!;
        expect(question.task).toBe('t-ada-1@beastie');
        const chat = await loadChat(connection, question.task);
        expect(chat.items.length).toBeGreaterThan(0);
        expect(chat.task).toBe(question.task);
        // The machine is asked with its broker's own id.
        expect(calls('chat')[0]!.searchParams.get('task')).toBe('t-ada-1');
        const approval = list.items.find((item) => item.type === 'approval')!;
        const detail = await loadApprovalDetail(connection, (approval as { id: number }).id);
        expect(detail).toMatchObject({ id: (approval as { id: number }).id, task: approval.task, tool: 'Bash' });
        const asked = list.sessionApprovals.find((item) => item.questions !== null)!;
        expect(await loadApprovalDetail(connection, asked.id)).toMatchObject({ id: asked.id, session: asked.session });
        expect(
            [...calls('chat'), ...calls('approval')].every((url) => url.searchParams.get('machine') === 'beastie'),
        ).toBe(true);
    });

    it('reads a session, its transcript and one of its pictures', async () => {
        const { connection } = fakePlugin();
        await loadSessions(connection);
        expect(await loadSessionText(connection, { id: 's-1' })).toBe(fixtureAnswers(NOW).sessionTexts['s-1']);
        const page = await loadTranscriptPage(connection, 's-1');
        const picture = page.items.find((item) => item.kind === 'image' && 'image' in item && item.image !== null) as
            | { image: string }
            | undefined;
        expect(picture).toBeDefined();
        expect(await loadTranscriptImage(connection, 's-1', picture!.image)).toMatch(/^data:image\/png;base64,/);
    });

    it('waits for a machine that answers late, and says so when the plugin lets the call go', async () => {
        const { connection, state } = fakePlugin();
        await loadSessions(connection);
        state.slowCalls = 2;
        expect(await loadSessionText(connection, { id: 's-1' })).toBe(fixtureAnswers(NOW).sessionTexts['s-1']);
        state.slowCalls = 1;
        state.letGo = true;
        await expect(loadSessionText(connection, { id: 's-2' })).rejects.toMatchObject({
            status: 504,
            message: 'beastie didn’t answer in time. Try again.',
        });
    });

    it('tells two machines’ approvals apart even when their brokers gave them the same id', async () => {
        const { connection, calls } = fakePlugin({ beastie: machine(), rog: machine() });
        const list = await loadWaiting(connection);
        const ids = list.sessionApprovals.map((item) => item.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBe(6);
        const asked = calls('approval').length;
        for (const item of list.sessionApprovals) {
            await loadApprovalDetail(connection, item.id);
        }
        const opened = calls('approval')
            .slice(asked)
            .map((url) => `${url.searchParams.get('machine')}:${url.searchParams.get('id')}`);
        expect([...opened].sort()).toEqual(['beastie:42', 'beastie:43', 'beastie:44', 'rog:42', 'rog:43', 'rog:44']);
    });

    it('follows an item to the machine whose latest view lists it, and refuses one it can’t place', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine() });
        await loadSessions(connection);
        state.machines = { beastie: machine(), rog: machine() };
        await loadSessions(connection);
        // Both machines list the fixture's sessions now: which one holds it is ambiguous, so nothing is asked.
        await expect(loadSessionText(connection, { id: 's-1' })).rejects.toBeInstanceOf(BrokerError);
        state.machines = { rog: machine() };
        await loadSessions(connection);
        await loadWaiting(connection);
        await loadSessionText(connection, { id: 's-1' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('rog');
        await expect(loadSessionText(connection, { id: 'no-such' })).rejects.toMatchObject({ status: 404 });
        await expect(loadApprovalDetail(connection, 999)).rejects.toMatchObject({ status: 404 });
    });

    it('goes by the views of the plugin’s latest run, the view read last first', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        await loadWaiting(connection);
        await loadSessions(connection);
        // The plugin restarted, and the session is on another machine now: only Sessions is read again.
        state.epoch = 'e-2';
        state.machines = { b: machine() };
        await loadSessions(connection);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
    });

    it('goes by the freshest view, whichever answer came back last', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        const gate = barrier();
        state.holdViews = gate.wait;
        // Waiting is read at revision 12 with the session on a, and its answer is held back.
        const waiting = loadWaiting(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.holdViews = null;
        state.rev = 13;
        state.machines = { b: machine() };
        await loadSessions(connection);
        gate.open();
        await waiting;
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
        // So does an older epoch's answer that comes after a new one's.
        const late = barrier();
        state.holdViews = late.wait;
        const old = loadWaiting(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.holdViews = null;
        state.epoch = 'e-2';
        state.rev = 1;
        state.machines = { c: machine() };
        await loadSessions(connection);
        late.open();
        await old;
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('c');
        expect(connection.machines()).toEqual([{ machine: 'c', ageMs: 1000, stale: false }]);
    });

    it('counts nothing from a plugin run a newer answer replaced, whatever order the asks went in', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        await loadWork(connection);
        // Sessions is asked first and reaches the plugin's new run; Waiting is asked after it, reaches the old run,
        // and answers last.
        const sessionsGate = barrier();
        const waitingGate = barrier();
        state.before.sessions = sessionsGate.wait;
        state.after.waiting = waitingGate.wait;
        const sessions = loadSessions(connection);
        const waiting = loadWaiting(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.epoch = 'e-2';
        state.machines = { b: machine() };
        sessionsGate.open();
        await sessions;
        expect(connection.machines()).toEqual([{ machine: 'b', ageMs: 1000, stale: false }]);
        waitingGate.open();
        await waiting;
        expect(connection.machines()).toEqual([{ machine: 'b', ageMs: 1000, stale: false }]);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
    });

    it('takes an item out once the views that placed it no longer list it, and keeps it while one still does', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine(), b: bare() });
        await loadSessions(connection);
        await loadWaiting(connection);
        // Sessions no longer lists s-3 on a, but Waiting still does: it is still a's.
        state.rev = 13;
        const listsNone = machine();
        (listsNone.sessions as Obj).sessions = [];
        state.machines = { a: listsNone, b: bare() };
        await loadSessions(connection);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('a');
        // Once Waiting doesn't either, nothing holds it: with two machines there is no one to ask.
        state.rev = 14;
        state.machines = { a: bare(), b: bare() };
        const asked = calls('session').length;
        await loadWaiting(connection);
        await expect(loadSessionText(connection, { id: 's-3' })).rejects.toMatchObject({ status: 404 });
        expect(calls('session').length).toBe(asked);
    });

    it('clears every place at once on a new plugin run, and then takes only fresher reads', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine(), b: machine() });
        await loadWaiting(connection);
        // A new run at a lower revision: what the old run placed (s-3 on both) counts for nothing.
        state.epoch = 'e-2';
        state.rev = 1;
        state.machines = { a: machine(), b: bare() };
        const gate = barrier();
        state.holdViews = gate.wait;
        const late = loadWaiting(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.holdViews = null;
        // Sessions, read at a fresher revision, places s-3 on b; Waiting's older read answering after it (s-3 on a)
        // doesn't move it back.
        state.rev = 2;
        state.machines = { a: bare(), b: machine() };
        await loadSessions(connection);
        gate.open();
        await late;
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
    });

    it('asks the plugin which run is current before a late answer of another run counts, with no run seen before', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        // Waiting reaches the old run and answers last; Sessions reaches the new run (the plugin restarted) first.
        const late = barrier();
        state.after.waiting = late.wait;
        const waiting = loadWaiting(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.epoch = 'e-2';
        state.machines = { b: machine() };
        await loadSessions(connection);
        late.open();
        await waiting;
        expect(calls('changes')).toHaveLength(1);
        expect(connection.machines()).toEqual([{ machine: 'b', ageMs: 1000, stale: false }]);
        // The current run's next reads still count.
        state.rev = 13;
        state.machines = { b: machine(), c: without('sessions', 'waiting') };
        await loadSessions(connection);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
        expect(connection.machines()?.map((each) => each.machine)).toEqual(['b', 'c']);
    });

    it('never lets an ask sent before a later answer turn a newer run away, across two restarts', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        await loadSessions(connection);
        // Run e-2's answer asks which run is current, and that ask's answer (e-2) is held back.
        state.epoch = 'e-2';
        state.machines = { b: machine() };
        const held = barrier();
        state.holdChange = held.wait;
        const second = loadSessions(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        // The plugin restarts again: run e-3's answer asks for itself, and counts.
        state.epoch = 'e-3';
        state.machines = { c: machine() };
        await loadSessions(connection);
        held.open();
        await second;
        expect(connection.machines()).toEqual([{ machine: 'c', ageMs: 1000, stale: false }]);
        await loadSessions(connection);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('c');
    });

    it('never lets an old run’s answer write into the new run’s map, however the answers interleave', async () => {
        for (let delay = 0; delay < 12; delay++) {
            const { connection, state } = fakePlugin({ a: machine() });
            state.rev = 101;
            await loadSessions(connection);
            // Work is answered by the old run, and held; the plugin restarts, and Sessions' ask is held too.
            const old = barrier();
            state.after.work = old.wait;
            const work = loadWork(connection);
            await new Promise((resolve) => setTimeout(resolve, 5));
            state.epoch = 'e-2';
            state.rev = 1;
            state.machines = { b: machine() };
            const ask = barrier();
            state.holdChange = ask.wait;
            const sessions = loadSessions(connection);
            await new Promise((resolve) => setTimeout(resolve, 5));
            // Both let go together, the ask some turns after the old answer.
            old.open();
            for (let turn = 0; turn < delay; turn++) {
                await Promise.resolve();
            }
            ask.open();
            await Promise.allSettled([work, sessions]);
            state.rev = 2;
            await loadSessions(connection);
            expect(connection.machines()).toEqual([{ machine: 'b', ageMs: 1000, stale: false }]);
        }
    });

    it('fails a view whose run can’t be confirmed, never showing it out of step with the owner map', async () => {
        for (const fails of ['status', 'network'] as const) {
            const { connection, state, calls } = fakePlugin({ a: machine() });
            await loadSessions(connection);
            state.epoch = 'e-2';
            state.machines = { b: machine() };
            state.changeFails = fails;
            await expect(loadSessions(connection)).rejects.toBeInstanceOf(
                fails === 'status' ? BrokerError : BrokerUnreachableError,
            );
            // The map and the machines stay as the last view that counted left them, and a read follows them.
            expect(connection.machines()).toEqual([{ machine: 'a', ageMs: 1000, stale: false }]);
            await loadSessionText(connection, { id: 's-3' }).catch(() => {});
            expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('a');
            // Once it can be told, the new run's view counts.
            state.changeFails = null;
            await loadSessions(connection);
            expect(connection.machines()).toEqual([{ machine: 'b', ageMs: 1000, stale: false }]);
        }
    });

    it('keeps the placement the other views still hold when one view drops an item', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine(), b: without('sessions') });
        await loadSessions(connection);
        state.rev = 13;
        await loadWaiting(connection);
        // Sessions lists s-3 on a only; Waiting, fresher, on both: ambiguous.
        await expect(loadSessionText(connection, { id: 's-3' })).rejects.toMatchObject({ status: 404 });
        state.rev = 14;
        state.machines = { a: without('waiting'), b: bare() };
        await loadWaiting(connection);
        // Waiting dropped it: Sessions' placement, a alone, is what holds.
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('a');
    });

    it('places an item the same way whichever order the answers come back in', async () => {
        // Sessions at revision 12 lists s-3 on b; Waiting lists it on a at 13 and drops it at 14.
        const owner = async (sessionsLast: boolean) => {
            const { connection, state, calls } = fakePlugin({ a: without('sessions'), b: without('waiting') });
            const held = barrier();
            if (sessionsLast) {
                state.after.sessions = held.wait;
            } else {
                held.open();
            }
            const sessions = loadSessions(connection);
            await new Promise((resolve) => setTimeout(resolve, 5));
            state.rev = 13;
            state.machines = { a: without('sessions'), b: bare() };
            await loadWaiting(connection);
            state.rev = 14;
            state.machines = { a: bare(), b: bare() };
            await loadWaiting(connection);
            held.open();
            await sessions;
            await loadSessionText(connection, { id: 's-3' });
            return calls('session').at(-1)!.searchParams.get('machine');
        };
        expect(await owner(true)).toBe('b');
        expect(await owner(false)).toBe('b');
    });
});

describe('actions, through the plugin to the machine that holds what they act on', () => {
    /** Two machines, everything of the fixture's on a alone, its views read. */
    const twoMachines = async () => {
        const fake = fakePlugin({ a: machine(), b: without('sessions', 'waiting', 'work') });
        const [work, waiting] = [await loadWork(fake.connection), await loadWaiting(fake.connection)];
        await loadSessions(fake.connection);
        return { ...fake, work, waiting };
    };

    it('sends a reply’s picture to its session’s machine, then the reply that names it', async () => {
        const { connection, posts } = await twoMachines();
        const picture = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
        const attachment = await uploadSessionImage(connection, { id: 's-3' }, picture);
        await replyToSession(connection, { id: 's-3' }, 'Here', [attachment]);
        expect(posts).toEqual([
            { host: 'a', op: 'session/upload', body: { session: 's-3', media_type: 'image/png', data: picture.data } },
            { host: 'a', op: 'session-send', body: { session: 's-3', text: 'Here', attachments: [attachment] } },
        ]);
        // A session no machine lists gets nothing sent.
        await expect(uploadSessionImage(connection, { id: 's-nobody' }, picture)).rejects.toMatchObject({
            status: 404,
        });
        expect(posts).toHaveLength(2);
    });

    it('sends each action once, with the broker’s own body, to the machine its task or session is on', async () => {
        const { connection, posts, work, waiting } = await twoMachines();
        const question = waiting.items.find((item) => item.type === 'question')!;
        await answerQuestion(connection, question as { task: string; question: string }, 'Wait for main');
        const result = waiting.items.find((item) => item.type === 'result')!;
        await acknowledgeResult(connection, result as Parameters<typeof acknowledgeResult>[1]);
        await sendMessage(connection, work.tasks[0]!.id, 'Go on');
        await cancelTask(connection, work.tasks[0]!);
        await replyToSession(connection, { id: 's-3' }, 'Yes');
        const session = waiting.sessions[0]!;
        await acknowledgeSession(connection, session);
        expect(posts.map(({ host, op }) => `${host}:${op}`)).toEqual([
            'a:answer',
            'a:ack',
            'a:send',
            'a:cancel',
            'a:session-send',
            'a:session-ack',
        ]);
        // A task's id goes back as its broker's own.
        expect([question.task, result.task, work.tasks[0]!.id].every((id) => id?.endsWith('@a'))).toBe(true);
        expect(posts.map((each) => each.body)).toEqual([
            {
                task: brokerTaskId(question.task!),
                question: (question as { question: string }).question,
                text: 'Wait for main',
            },
            { task: brokerTaskId(result.task!), rev: (result as { rev: number }).rev },
            { to: brokerTaskId(work.tasks[0]!.id), text: 'Go on' },
            { task: brokerTaskId(work.tasks[0]!.id) },
            { session: 's-3', text: 'Yes' },
            { session: session.session, rev: session.rev },
        ]);
    });

    it('stops each machine’s own task when two of them list the same broker id', async () => {
        const { connection, posts } = fakePlugin({ beastie: machine(), rog: machine() });
        const tasks = (await loadWork(connection)).tasks.filter((task) => brokerTaskId(task.id) === 't-ada-1');
        expect(tasks.map((task) => task.id).sort()).toEqual(['t-ada-1@beastie', 't-ada-1@rog']);
        for (const task of tasks) {
            await cancelTask(connection, task);
        }
        expect(posts.map(({ host, op, body }) => [host, op, body]).sort()).toEqual([
            ['beastie', 'cancel', { task: 't-ada-1' }],
            ['rog', 'cancel', { task: 't-ada-1' }],
        ]);
        // A task id that names no machine is sent nowhere.
        await expect(cancelTask(connection, { ...tasks[0]!, id: 't-ada-1' })).rejects.toMatchObject({ status: 404 });
        expect(posts).toHaveLength(2);
    });

    it('stops a task only on a machine the run in force lists, and says why when the list can’t be read', async () => {
        const { connection, state, posts } = fakePlugin({ beastie: machine(), rog: machine() });
        const task = (await loadWork(connection)).tasks.find((each) => each.id === 't-ada-1@rog')!;
        // The plugin restarted without rog: a Stop still on screen for rog's task goes nowhere.
        state.epoch = 'e-2';
        state.machines = { beastie: machine() };
        const stop = connection.changes!(() => {});
        await vi.waitFor(() => expect(connection.machines()).toBeNull());
        stop();
        await expect(cancelTask(connection, task)).rejects.toMatchObject({ status: 404 });
        expect(posts).toEqual([]);
        // With no list, a refused read of it is the answer, and nothing is sent.
        const fresh = fakePlugin({ beastie: machine(), rog: machine() });
        fresh.state.brokenViews.work = 'status';
        await expect(cancelTask(fresh.connection, task)).rejects.toMatchObject({ status: 503 });
        expect(fresh.posts).toEqual([]);
    });

    it('decides an approval on its own machine by its broker’s id, two machines’ same ids apart', async () => {
        const { connection, posts } = fakePlugin({ beastie: machine(), rog: machine() });
        const list = await loadWaiting(connection);
        for (const item of list.sessionApprovals) {
            await decideApproval(connection, item, 'allow', 'Checked the diff');
        }
        expect(posts.map(({ host, body }) => `${host}:${String(body.id)}`).sort()).toEqual([
            'beastie:42',
            'beastie:43',
            'beastie:44',
            'rog:42',
            'rog:43',
            'rog:44',
        ]);
        const asked = list.sessionApprovals.find((item) => item.questions !== null)!;
        await decideApproval(connection, asked, 'allow', 'Answered', {
            [asked.questions![0]!.question]: 'Delete them',
        });
        expect(posts.at(-1)!.body).toEqual({
            id: 43,
            decision: 'allow',
            reason: 'Answered',
            answers: { [asked.questions![0]!.question]: 'Delete them' },
        });
        expect(posts[0]!.body).toMatchObject({ decision: 'allow', reason: 'Checked the diff' });
    });

    it('starts a task on the machine whose work view lists its profile and folder, and opens its chat there', async () => {
        const { connection, posts, calls } = await twoMachines();
        const task = await startTask(connection, { profile: 'Ada', cwd: '/home/ada/code/web', goal: 'Fix the gate' });
        // The new task's id comes back with its machine.
        expect(task).toBe('t-new-1@a');
        expect(posts.at(-1)).toEqual({
            host: 'a',
            op: 'start',
            body: { profile: 'Ada', cwd: '/home/ada/code/web', goal: 'Fix the gate' },
        });
        await startTask(connection, { profile: 'Ada', cwd: '/home/ada/code/gates', goal: 'Gate', kind: 'review' });
        expect(posts.at(-1)!.body).toEqual({
            profile: 'Ada',
            cwd: '/home/ada/code/gates',
            goal: 'Gate',
            kind: 'review',
        });
        await loadChat(connection, task).catch(() => {});
        const asked = calls('chat').at(-1)!.searchParams;
        expect([asked.get('machine'), asked.get('task')]).toEqual(['a', 't-new-1']);
        // A folder no machine lists for that profile goes nowhere.
        await expect(
            startTask(connection, { profile: 'Ada', cwd: '/home/ada/elsewhere', goal: 'Nope' }),
        ).rejects.toMatchObject({ status: 404 });
        expect(posts).toHaveLength(2);
    });

    it('sends a write once, and says to look before trying again when its machine didn’t answer in time', async () => {
        const { connection, state, posts, work } = await twoMachines();
        state.slowCalls = 1;
        state.letGo = true;
        await expect(sendMessage(connection, work.tasks[0]!.id, 'Go on')).rejects.toMatchObject({
            status: 504,
            message: 'a didn’t answer in time. Pull to refresh to see whether it went through.',
        });
        expect(posts).toHaveLength(1);
    });

    it('says to look, never to retry, when a write’s answer is lost at its post or its result', async () => {
        for (const lost of ['post', 'poll'] as const) {
            const { connection, state, posts, work } = await twoMachines();
            if (lost === 'poll') {
                state.slowCalls = 1;
            }
            state.loseAnswer = lost;
            await expect(sendMessage(connection, work.tasks[0]!.id, 'Go on')).rejects.toMatchObject({
                status: 504,
                message: 'a’s answer didn’t arrive. Pull to refresh to see whether it went through.',
            });
            expect(posts).toHaveLength(1);
        }
    });

    it('sends a write only where a view placed what it acts on, even with one machine', async () => {
        const { connection, state, posts } = fakePlugin({ a: machine() });
        await loadWork(connection);
        await expect(sendMessage(connection, 'no-such-task', 'Hi')).rejects.toMatchObject({ status: 404 });
        await expect(
            startTask(connection, { profile: 'Ada', cwd: '/home/ada/elsewhere', goal: 'Nope' }),
        ).rejects.toMatchObject({ status: 404 });
        // The machine that held the task is gone: the one left isn't sent its write.
        state.rev = 13;
        state.machines = { b: without('sessions', 'waiting', 'work') };
        await loadWork(connection);
        await expect(sendMessage(connection, 't-ada-1', 'Hi')).rejects.toMatchObject({ status: 404 });
        expect(posts).toEqual([]);
    });

    it('sends nothing it can’t place', async () => {
        const { connection, posts } = await twoMachines();
        await expect(sendMessage(connection, 'no-such-task', 'Hi')).rejects.toMatchObject({ status: 404 });
        await expect(decideApproval(connection, { id: 999 }, 'deny', 'No')).rejects.toMatchObject({ status: 404 });
        await expect(sendSigninCode(connection, { account: 'Nobody' }, 'abc')).rejects.toMatchObject({ status: 404 });
        expect(posts).toEqual([]);
    });

    it('sends a Claude sign-in’s code to the machine whose list shows it open', async () => {
        const { connection, posts, calls } = fakePlugin({ beastie: without('waiting'), rog: machine() });
        const list = await loadWaiting(connection);
        const signin = list.signins[0]!;
        // Its page came from rog, the one machine that has it open.
        expect(signin.url).toBe(readWaiting(machine().waiting).signins[0]!.url);
        expect(
            calls('signin').map((url) => [url.searchParams.get('machine'), url.searchParams.get('account')]),
        ).toEqual([['rog', signin.account]]);
        await sendSigninCode(connection, signin, '  code-1234 ');
        expect(posts).toEqual([
            { host: 'rog', op: 'signin-code', body: { account: signin.account, code: 'code-1234' } },
        ]);
        // The page is read once while it stays listed.
        await loadWaiting(connection);
        expect(calls('signin')).toHaveLength(1);
    });

    /** A machine whose open sign-in has a page of its own: a new attempt (opened later), or the same one. */
    function renewed(attempt: 'new' | 'same' = 'new'): Answers {
        const answers = machine();
        const item = (answers.waiting as { items: Obj[] }).items.find((each) => each.type === 'signin')!;
        if (attempt === 'new') {
            item.at = Number(item.at) + 60_000;
        }
        item.url = 'https://claude.example/oauth/authorize?state=renewed';
        return answers;
    }

    it('reads a renewed sign-in’s own page, even when the list never showed it gone', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine() });
        const first = (await loadWaiting(connection)).signins[0]!;
        state.machines = { beastie: renewed() };
        const again = (await loadWaiting(connection)).signins[0]!;
        expect(again.url).toBe('https://claude.example/oauth/authorize?state=renewed');
        expect(again.url).not.toBe(first.url);
        expect(calls('signin')).toHaveLength(2);
    });

    it('reads a sign-in’s page again after the plugin restarted', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine() });
        await loadWaiting(connection);
        state.epoch = 'e-2';
        // The same attempt by every field the push carries: only the restart says its page may be another.
        state.machines = { beastie: renewed('same') };
        const stop = connection.changes!(() => {});
        await vi.waitFor(() => expect(connection.machines()).toBeNull());
        stop();
        const again = (await loadWaiting(connection)).signins[0]!;
        expect(again.url).toBe('https://claude.example/oauth/authorize?state=renewed');
        expect(calls('signin')).toHaveLength(2);
    });

    it('counts a sign-in’s time on the steady clock, whatever the wall clock does', async () => {
        const { connection } = fakePlugin({ beastie: machine() });
        const left = (list: Awaited<ReturnType<typeof loadWaiting>>) => list.signins[0]!.expiresAt! - steadyNow();
        const first = left(await loadWaiting(connection));
        const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 60 * 60_000);
        try {
            const back = left(await loadWaiting(connection));
            expect(back).toBeLessThanOrEqual(first + 1000);
            wall.mockReturnValue(Date.now() + 2 * 60 * 60_000);
            const ahead = left(await loadWaiting(connection));
            expect(ahead).toBeGreaterThan(first - 5000);
        } finally {
            wall.mockRestore();
        }
    });

    it('shows a sign-in with nothing to open when its page can’t be read, and asks again next time', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine() });
        state.failingDetails.add('beastie');
        expect((await loadWaiting(connection)).signins.map((each) => each.url)).toEqual([null]);
        state.failingDetails.clear();
        const again = await loadWaiting(connection);
        expect(again.signins[0]!.url).toMatch(/^https:/);
        expect(calls('signin')).toHaveLength(2);
    });
});

describe('task ids, each with its machine', () => {
    /** A machine whose brokers' task ids are the same as the other's, with its own goal on `t-ada-1`'s chat. */
    function twin(goal: string): Answers {
        const answers = machine();
        (answers.chats as Record<string, Obj>)['t-ada-1']!.goal = goal;
        return answers;
    }

    it('reads each machine’s own task when two of them list the same broker id', async () => {
        const { connection, calls } = fakePlugin({ beastie: twin('On beastie'), rog: twin('On rog') });
        const work = await loadWork(connection);
        const ids = work.tasks.map((task) => task.id);
        // Both brokers count t-ada-1; the screens get one id per machine.
        expect(ids.filter((id) => brokerTaskId(id) === 't-ada-1').sort()).toEqual(['t-ada-1@beastie', 't-ada-1@rog']);
        expect(new Set(ids).size).toBe(ids.length);
        for (const host of ['beastie', 'rog']) {
            const chat = await loadChat(connection, qualifiedTaskId(host, 't-ada-1'));
            expect(chat).toMatchObject({ task: `t-ada-1@${host}`, goal: `On ${host}` });
            const asked = calls('chat').at(-1)!.searchParams;
            expect([asked.get('machine'), asked.get('task')]).toEqual([host, 't-ada-1']);
        }
    });

    it('names a task the same way in every view, so the screens can match them up', async () => {
        const { connection } = fakePlugin({ beastie: machine(), rog: machine() });
        const work = new Set((await loadWork(connection)).tasks.map((task) => task.id));
        const waiting = (await loadWaiting(connection)).items.flatMap((item) =>
            item.task === null ? [] : [item.task],
        );
        const parked = (await loadAccounts(connection)).accounts.flatMap((account) =>
            account.parked.map((p) => p.task),
        );
        const projects = await loadProjects(connection);
        const goals = projects.available ? projects.projects.flatMap((p) => p.goals.flatMap((g) => g.taskIds)) : [];
        expect(waiting.length).toBeGreaterThan(0);
        expect(parked.length).toBeGreaterThan(0);
        for (const id of [...waiting, ...parked, ...goals]) {
            expect(id).toMatch(/@(beastie|rog)$/);
        }
        // What the work list lists, every other view names by the same id.
        expect([...waiting, ...parked].every((id) => work.has(id))).toBe(true);
        expect(goals.filter((id) => work.has(id)).length).toBeGreaterThan(0);
    });

    it('refuses a task id that names no machine, or one no view lists, before asking anything', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine(), rog: machine() });
        await loadWork(connection);
        await expect(loadChat(connection, 't-ada-1')).rejects.toMatchObject({ status: 404 });
        await expect(loadChat(connection, 't-ada-1@')).rejects.toMatchObject({ status: 404 });
        await expect(loadChat(connection, 't-ada-1@laptop')).rejects.toMatchObject({ status: 404 });
        state.machines = { beastie: machine() };
        await loadWork(connection);
        await expect(loadChat(connection, 't-ada-1@rog')).rejects.toMatchObject({ status: 404 });
        expect(calls('chat')).toEqual([]);
        await loadChat(connection, 't-ada-1@beastie');
        expect(calls('chat').length).toBe(1);
    });

    it('reads which machines there are before routing a task, at the start and after the plugin restarted', async () => {
        const { connection, state, calls } = fakePlugin({ beastie: machine(), rog: machine() });
        // No view read yet: one is read first, and an id it doesn't list is sent nowhere.
        await expect(loadChat(connection, 't-ada-1@laptop')).rejects.toMatchObject({ status: 404 });
        expect(calls('work')).toHaveLength(1);
        await loadChat(connection, 't-ada-1@rog');
        expect(calls('chat').map((url) => url.searchParams.get('machine'))).toEqual(['rog']);
        // The plugin restarted without rog: the poll hears the new run, which clears what the views said.
        state.epoch = 'e-2';
        state.machines = { beastie: machine() };
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(heard).toHaveBeenCalled());
        stop();
        expect(connection.machines()).toBeNull();
        // A chat still open on rog's task asks nothing of rog: the new run's views don't list it.
        await expect(loadChat(connection, 't-ada-1@rog')).rejects.toMatchObject({ status: 404 });
        expect(calls('chat')).toHaveLength(1);
        await loadChat(connection, 't-ada-1@beastie');
        expect(calls('chat').map((url) => url.searchParams.get('machine'))).toEqual(['rog', 'beastie']);
    });

    it('says why the machines couldn’t be read, rather than that a task is on none of them', async () => {
        for (const [broken, status] of [
            ['status', 503],
            ['json', 502],
        ] as const) {
            const { connection, state, calls } = fakePlugin({ beastie: machine(), rog: machine() });
            state.brokenViews.work = broken;
            await expect(loadChat(connection, 't-ada-1@rog')).rejects.toMatchObject({ status });
            expect(calls('chat')).toEqual([]);
        }
    });

    it('sends a task’s read only to a machine the run in force lists, a restart heard at any moment', async () => {
        for (let ticks = 0; ticks < 60; ticks++) {
            const { connection, state, sent, calls } = fakePlugin({ beastie: machine(), rog: machine() });
            // The first read of the machines is held while the plugin restarts without rog, its poll held too.
            const view = barrier();
            state.after.work = view.wait;
            const chat = loadChat(connection, 't-ada-1@rog').then(
                () => 'read',
                (error: unknown) => (error as { status?: number }).status,
            );
            await vi.waitFor(() => expect(calls('work')).toHaveLength(1));
            state.epoch = 'e-2';
            state.machines = { beastie: machine() };
            const poll = barrier();
            state.holdChange = poll.wait;
            const stop = connection.changes!(() => {});
            await vi.waitFor(() => expect(calls('changes')).toHaveLength(1));
            // The poll's answer `ticks` microtasks after the view's.
            view.open();
            for (let tick = 0; tick < ticks; tick++) {
                await Promise.resolve();
            }
            poll.open();
            const outcome = await chat;
            stop();
            // Whenever the restart was heard, a read that went out went with a list that named its machine.
            for (const each of sent.filter((one) => one.path.startsWith('/api/app/chat'))) {
                expect(each.machines ?? []).toContain(new URLSearchParams(each.path.split('?')[1]).get('machine'));
            }
            expect(['read', 404]).toContain(outcome);
        }
    });

    it('keeps a task id whole through navigation params and links', async () => {
        const { connection, calls } = fakePlugin({ beastie: machine(), rog: machine() });
        const id = (await loadWork(connection)).tasks.find((task) => task.id.endsWith('@rog'))!.id;
        // React Navigation's params are plain values, and a link carries the id encoded in its path.
        const param = (JSON.parse(JSON.stringify({ task: id })) as { task: string }).task;
        const linked = decodeURIComponent(new URL(`socio-factory://chat/${encodeURIComponent(id)}`).pathname.slice(1));
        expect([param, linked]).toEqual([id, id]);
        await loadChat(connection, linked);
        expect(calls('chat').at(-1)!.searchParams.get('machine')).toBe('rog');
        expect(brokerTaskId(id)).not.toContain('@');
    });
});

describe('changes, through the plugin’s held poll', () => {
    it('reads everything when a machine sent something newer, or the plugin restarted', async () => {
        const { connection, state } = fakePlugin();
        await loadWork(connection);
        state.changes.push(
            { rev: 12, changed: false, epoch: 'e-1' },
            { rev: 13, changed: true, epoch: 'e-1' },
            { rev: 13, changed: false, epoch: 'e-1' },
            { rev: 1, changed: false, epoch: 'e-2' },
        );
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(state.changes).toEqual([]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        stop();
        expect(heard).toHaveBeenCalledTimes(2);
        expect(heard).toHaveBeenCalledWith({ type: 'reconnected', task: null });
    });

    it('hears a push that came between the views and the first poll', async () => {
        const { connection, state } = fakePlugin();
        await loadWork(connection);
        state.changes.push({ rev: 13, changed: true, epoch: 'e-1' });
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        stop();
    });

    it('reads again a view that came back older than the poll’s first answer', async () => {
        const { connection, state } = fakePlugin();
        const gate = barrier();
        state.holdViews = gate.wait;
        const work = loadWork(connection);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.holdViews = null;
        state.changes.push({ rev: 13, changed: true, epoch: 'e-1' });
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(heard).not.toHaveBeenCalled();
        gate.open();
        await work;
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        stop();
    });

    it('takes the poll’s run as the current one: the new run’s views count with no ask of their own', async () => {
        const { connection, state, calls } = fakePlugin({ a: machine() });
        await loadSessions(connection);
        state.epoch = 'e-2';
        state.rev = 1;
        state.machines = { b: machine() };
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        stop();
        await loadSessions(connection);
        expect(calls('changes').filter((url) => url.searchParams.get('wait') === '0')).toHaveLength(1);
        await loadSessionText(connection, { id: 's-3' });
        expect(calls('session').at(-1)!.searchParams.get('machine')).toBe('b');
    });

    it('stops polling when the scope closes', async () => {
        const { connection, scope, calls } = fakePlugin();
        connection.changes!(vi.fn());
        await vi.waitFor(() => expect(calls('changes').length).toBeGreaterThan(1));
        scope.abort();
        const polled = calls('changes').length;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(calls('changes').length).toBe(polled);
    });
});

/** A promise to hold a fake's answers on, and the way to let them go. */
function barrier() {
    let open!: () => void;
    const wait = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { wait, open };
}

describe('what a waiting session asks, through the plugin (socio-231)', () => {
    it('reads it back with the session’s detail, since the push carries labels only', async () => {
        const { connection, state } = fakePlugin();
        state.machines = { beastie: machine({ withPromptOnComputer: true }) };
        const answers = fixtureAnswers(NOW);
        const sessions = await loadSessions(connection);
        const asked = sessions.sessions.find((each) => each.id === 's-5')!;
        expect(asked.ask).toEqual({
            kind: 'question',
            text: 'Ship build 6073 to TestFlight now, or wait for the signing fix?',
            header: 'Ship',
            where: 'computer',
            approval: null,
            remote: true,
        });
        expect(asked.machine).toBe('beastie');
        // An idle session asks nothing.
        expect(sessions.sessions.find((each) => each.id === 's-4')!.ask).toBeNull();
        // The waiting list's session item has it too.
        const list = await loadWaiting(connection);
        const item = list.sessions.find((each) => each.session === 's-3')!;
        expect(item.ask?.text).toBe(
            (answers.sessions.sessions as { id: string; ask?: { text: string } }[]).find((each) => each.id === 's-3')!
                .ask!.text,
        );
        // And the waiting list's computer-only session, which the Inbox shows as Answer on the computer.
        expect(list.sessions.find((each) => each.session === 's-5')!.ask).toMatchObject({ where: 'computer' });
    });

    // Sol r2 on #541: read again on a slow machine, the last reply shows meanwhile, and only a change rereads.
    it('shows what it last read while a slow machine reads it again, in both views, and rereads only on a change', async () => {
        const answers = machine({ withPromptOnComputer: true });
        const { connection, state, calls } = fakePlugin({ beastie: answers }, undefined, 20);
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(calls('changes').length).toBeGreaterThan(0));
        const first = barrier();
        state.holdOps.session = first.wait;
        await loadSessions(connection);
        first.open();
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
        // Every read of a detail is slow from now on.
        const slow = barrier();
        state.holdOps.session = slow.wait;
        const text = clip(fixtureAnswers(NOW).sessionTexts['s-3']!, 300).text;
        const sessions = await loadSessions(connection);
        expect(sessions.sessions.find((each) => each.id === 's-3')).toMatchObject({ text, ask: { where: 'phone' } });
        const waiting = await loadWaiting(connection);
        expect(waiting.sessions.find((each) => each.session === 's-3')).toMatchObject({ ask: { where: 'phone' } });
        // The same answer comes in late: no reread.
        slow.open();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(heard).toHaveBeenCalledTimes(1);
        // A changed one, late too, rereads every view, which then shows it.
        const later = barrier();
        state.holdOps.session = later.wait;
        const listed = (answers.sessions.sessions as Obj[]).find((each) => each.id === 's-3')!;
        listed.ask = { ...(listed.ask as Obj), where: 'computer', approval: null };
        await loadSessions(connection);
        later.open();
        await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
        stop();
        expect((await loadSessions(connection)).sessions.find((each) => each.id === 's-3')!.ask).toMatchObject({
            where: 'computer',
        });
    });

    it('reads it again when the hook gives up, though the session’s state and time stay the same', async () => {
        const { connection, state, calls } = fakePlugin();
        const heard = vi.fn();
        const stop = connection.changes!(heard);
        await vi.waitFor(() => expect(calls('changes').length).toBeGreaterThan(0));
        const answers = machine({ withPromptOnComputer: true });
        state.machines = { beastie: answers };
        const before = await loadWaiting(connection);
        expect(before.sessions.find((each) => each.session === 's-3')!.ask).toMatchObject({ where: 'phone' });
        expect((await loadSessions(connection)).sessions.find((each) => each.id === 's-3')!.ask).toMatchObject({
            where: 'phone',
        });
        // The hook's 90 s are up: Claude Code's own dialog holds the question, and the broker says so.
        const listed = (answers.sessions.sessions as Obj[]).find((each) => each.id === 's-3')!;
        listed.ask = { ...(listed.ask as Obj), where: 'computer', approval: null };
        // The next view read shows what it last read, reads it again, and a change reads every view again.
        await loadWaiting(connection);
        await vi.waitFor(() => expect(heard).toHaveBeenCalled());
        stop();
        const after = await loadWaiting(connection);
        expect(after.sessions.find((each) => each.session === 's-3')!.ask).toMatchObject({ where: 'computer' });
        expect((await loadSessions(connection)).sessions.find((each) => each.id === 's-3')!.ask).toMatchObject({
            where: 'computer',
        });
    });
});
