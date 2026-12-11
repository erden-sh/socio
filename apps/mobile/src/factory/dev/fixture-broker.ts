import type { BrokerConnection } from '../../net/factory/waiting';

// A broker made of fixtures, for seeing the factory screens without one (a simulator, a screenshot for a
// pull request): every read the app makes answers from the data below, every write succeeds and changes
// nothing. Development builds only: app.tsx loads it behind __DEV__ and EXPO_PUBLIC_FACTORY_FIXTURE=1,
// so a release bundle never holds it (tests/factory/fixture-broker.test.ts checks both).
//
// The data follows the design board's scenes (memos/factory-ux/board.html) with generic names. Times
// count back from each request, so "4 min ago" stays true however long the app has been open.

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The fixtures at a moment, in the broker's own JSON. */
export function fixtureAnswers(now: number): Readonly<Record<string, unknown>> {
    const waiting = {
        now,
        items: [
            {
                type: 'question',
                task: 't-ada-1',
                question: 'q-1',
                goal: 'Ship the sign-in screen',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                text: 'Build from the stack, or wait for main? Main is 2 commits behind and CI is red on ios-build.',
                more: false,
                at: now - 4 * MIN,
            },
            {
                type: 'approval',
                id: 41,
                task: 't-bob-2',
                goal: 'Move images to arm64',
                account: 'Claude team',
                label: 'Bob · Gates',
                chat: true,
                text: 'Push 3 commits to example/plugins#31',
                more: false,
                at: now - 12 * MIN,
                // The broker counts what's left of an approval in seconds.
                expires_in: 40 * 60,
            },
            {
                type: 'question',
                task: 't-alice-3',
                question: 'q-2',
                goal: 'Retire the old registry',
                account: 'Codex',
                label: 'Alice · Registry',
                chat: true,
                text: 'Keep the v1 tags on the old registry for 30 days?',
                more: false,
                at: now - 18 * MIN,
            },
            {
                type: 'result',
                task: 't-ada-4',
                goal: 'Sign-in screen',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                state: 'done',
                rev: 3,
                text: 'PR #227 merged into main.',
                more: false,
                at: now - 12 * MIN,
            },
        ],
    };
    const work = {
        now,
        kinds: ['feature', 'fix', 'review'],
        profiles: [{ label: 'Ada', cwds: ['/home/ada/code/web', '/home/ada/code/gates'] }],
        tasks: [
            task('t-ada-1', 'running', 'Ship the sign-in screen', 'Ada · Web', 'Claude main', now - 4 * MIN, {
                pct5h: 62,
            }),
            task('t-bob-2', 'running', 'Move images to arm64', 'Bob · Gates', 'Claude team', now - 12 * MIN, {
                pct5h: 81,
            }),
            task('t-alice-3', 'waiting', 'Retire the old registry', 'Alice · Registry', 'Codex', now - 18 * MIN, {}),
            task('t-ada-5', 'parked', 'Draft the release notes', 'Ada · Docs', 'Claude team', now - 40 * MIN, {
                parkReason: 'the 5-hour limit',
            }),
            task('t-ada-4', 'done', 'Sign-in screen', 'Ada · Web', 'Claude main', now - 12 * MIN, { open: false }),
        ],
    };
    const accounts = {
        now,
        accounts: [
            account('Claude main', 'claude', 62, 35, now + 2 * HOUR, now + 4 * 24 * HOUR, 'ok', []),
            account('Claude team', 'claude', 100, 71, now + 47 * MIN, now + 3 * 24 * HOUR, 'limited', [
                { task: 't-ada-5', reason: 'limit', until: now + 47 * MIN },
            ]),
            account('Codex', 'codex', 18, 9, now + 4 * HOUR, now + 6 * 24 * HOUR, 'ok', []),
        ],
    };
    const sessions = {
        now,
        sessions: [
            session(
                's-1',
                'Ship the sign-in screen',
                'Ada · Web',
                'Claude main',
                'needs-you',
                now - 4 * MIN,
                'Build from the stack, or wait for main?',
            ),
            session(
                's-2',
                'Move images to arm64',
                'Bob · Gates',
                'Claude team',
                'working',
                now - 2 * MIN,
                'Running the gate on the arm runner.',
            ),
            session(
                's-3',
                'Retire the old registry',
                'Alice · Registry',
                'Codex',
                'needs-you',
                now - 18 * MIN,
                'Keep the v1 tags for 30 days?',
            ),
            session(
                's-4',
                'Draft the release notes',
                'Ada · Docs',
                'Claude team',
                'idle',
                now - 40 * MIN,
                'Parked until the 5-hour reset.',
            ),
        ],
    };
    const live = {
        at: now,
        host: { load: [2.1, 2.8, 3.0], cores: 32, memTotal: 64e9, memAvailable: 40e9, gatesRunning: 1, gateQueue: 2 },
        remoteHosts: [
            {
                id: 'm-laptop',
                label: 'Laptop',
                state: 'ok',
                load: [0.4, 0.6, 0.7],
                nproc: 16,
                memTotal: 32e9,
                memAvailable: 20e9,
                runs: [{}],
                at: now,
            },
            { id: 'm-mini', label: 'Mini', state: 'unreachable', lastOkAt: now - 3 * HOUR },
        ],
    };
    const projects = {
        rev: 7,
        now,
        projects: [
            {
                id: 'p-web',
                name: 'Web',
                state: 'active',
                goals: [
                    { id: 'g-1', title: 'Ship the sign-in screen', state: 'doing', task_ids: ['t-ada-1', 't-ada-4'] },
                    { id: 'g-2', title: 'Faster first load', state: 'open', task_ids: [] },
                ],
            },
            {
                id: 'p-gates',
                name: 'Gates',
                state: 'active',
                goals: [{ id: 'g-3', title: 'Move images to arm64', state: 'doing', task_ids: ['t-bob-2'] }],
            },
            {
                id: 'p-registry',
                name: 'Registry',
                state: 'paused',
                goals: [{ id: 'g-4', title: 'Retire the old registry', state: 'open', task_ids: ['t-alice-3'] }],
            },
        ],
    };
    const approval = {
        id: 41,
        task: 't-bob-2',
        tool: 'Bash',
        cwd: '/home/bob/code/gates',
        input: 'git push origin gates/arm64-images',
    };
    const chat = {
        task: 't-ada-1',
        state: 'waiting',
        goal: 'Ship the sign-in screen',
        items: [
            { id: 1, ts: now - 30 * MIN, kind: 'user', text: 'Ship the sign-in screen to TestFlight.' },
            { id: 2, ts: now - 20 * MIN, kind: 'tool', name: 'Bash', input: 'gh run view 81277 --log-failed' },
            {
                id: 3,
                ts: now - 5 * MIN,
                kind: 'assistant',
                text: "Main's ios-build is red: a signing step fails after the Xcode update. The stack branch builds clean.",
            },
        ],
        approvals: [],
        questions: [{ id: 'q-1', text: 'Build from the stack, or wait for main?' }],
        last: 3,
        more: false,
    };
    return { waiting, work, accounts, sessions, live, projects, approval, chat };
}

function task(
    id: string,
    state: string,
    goal: string,
    label: string,
    accountName: string,
    updated: number,
    extra: { pct5h?: number; parkReason?: string; open?: boolean },
) {
    return {
        id,
        parent: null,
        state,
        kind: 'feature',
        goal,
        label,
        account: accountName,
        wait_reason: state === 'waiting' ? 'a question' : null,
        session_state: null,
        park_reason: extra.parkReason ?? null,
        turns: 3,
        pct_5h: extra.pct5h ?? null,
        pct_7d: null,
        updated,
        open: extra.open ?? true,
        chat: true,
    };
}

function account(
    name: string,
    harness: string,
    pct5h: number,
    pct7d: number,
    resets5h: number,
    resets7d: number,
    status: string,
    parked: readonly { task: string; reason: string; until: number }[],
) {
    // /api/accounts alone counts in seconds since the epoch (resets and resumes); the rest in milliseconds.
    const seconds = (ms: number) => Math.round(ms / 1000);
    return {
        account: name,
        harness,
        pct_5h: pct5h,
        pct_7d: pct7d,
        resets_5h: seconds(resets5h),
        resets_7d: seconds(resets7d),
        status,
        paid_risk: false,
        parked: parked.map((entry) => ({ ...entry, until: seconds(entry.until) })),
    };
}

function session(
    id: string,
    name: string,
    label: string,
    accountName: string,
    state: string,
    since: number,
    text: string,
) {
    return { id, name, label, account: accountName, state, since, text, more: false, reply: state === 'needs-you' };
}

/** Which fixture a request reads: the route, never the query, except the chat and session pages. */
const ROUTES: Readonly<Record<string, string>> = {
    '/api/waiting': 'waiting',
    '/api/work': 'work',
    '/api/accounts': 'accounts',
    '/api/sessions': 'sessions',
    '/api/live': 'live',
    '/api/projects': 'projects',
    '/api/approval': 'approval',
    '/api/chat': 'chat',
};

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A connection whose every request answers from the fixtures, a moment later, the way a broker would. */
export function createFixtureBroker(clock: () => number = Date.now): BrokerConnection {
    return {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: async (input, init) => {
            const url = new URL(input);
            if ((init?.method ?? 'GET') === 'POST') {
                return json({ ok: true });
            }
            const answers = fixtureAnswers(clock());
            if (url.pathname === '/api/session') {
                return json({
                    text: 'Build from the stack, or wait for main? Main is 2 commits behind and CI is red.',
                });
            }
            const key = ROUTES[url.pathname];
            return key === undefined ? json({ error: 'not found' }, 404) : json(answers[key]);
        },
        // Nothing changes on its own, so there are no signals to send.
        changes: () => () => {},
    };
}
