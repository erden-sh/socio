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
export function fixtureAnswers(now: number) {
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
            // A question its task left open when it ended: the broker kept it open (fixed later), so it
            // still lists it. The app shows it as not answered, never as waiting on you.
            {
                type: 'question',
                task: 't-ada-4',
                question: 'q-3',
                goal: 'Sign-in screen',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                text: 'I cannot read the brief. Where is it?',
                more: false,
                at: now - 14 * 60 * MIN,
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
            // An interactive session waiting on the owner, as broker.mjs builds it: no task, its
            // name in `goal`, its state's time as `rev` and `at`.
            {
                type: 'session',
                session: 's-3',
                state: 'needs-you',
                rev: now - 25 * MIN,
                at: now - 25 * MIN,
                goal: 'registry-cleanup',
                account: 'Codex',
                label: 'Alice · Registry',
                chat: false,
                text: 'Delete the 2019 tags too? Nothing has pulled them since March.',
                more: false,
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
            // Near its weekly limit (amber), and one the broker refuses for work (no reading).
            account('Claude spare', 'claude', 12, 84, now + 3 * HOUR, now + 36 * HOUR, 'ok', []),
            account('Codex old', 'codex', null, null, null, null, 'refused', []),
        ],
        thresholds: { five_hour: 90, weekly: 90 },
    };
    // The owner's interactive Claude Code sessions (tmux, Remote Control): not broker tasks, so their
    // own names, never a task's goal.
    const sessions = {
        now,
        sessions: [
            session(
                's-1',
                'factory-app',
                'Ada · Web',
                'Claude main',
                'needs-you',
                now - 6 * MIN,
                'Merge #245 now, or wait for the TestFlight build?',
            ),
            session(
                's-2',
                'gates-arm64',
                'Bob · Gates',
                'Claude team',
                'working',
                now - 2 * MIN,
                'Running the gate on the arm runner.',
            ),
            session(
                's-3',
                'registry-cleanup',
                'Alice · Registry',
                'Codex',
                'needs-you',
                now - 25 * MIN,
                'Delete the 2019 tags too?',
            ),
            session(
                's-4',
                'docs-search',
                'Ada · Docs',
                'Claude main',
                'idle',
                now - 2 * HOUR,
                'The index rebuilds in 40 s now. Want me to open a PR?',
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
                    // Every task in view: its progress shows ("1 of 2 tasks done").
                    {
                        id: 'g-1',
                        title: 'Ship the sign-in screen',
                        state: 'doing',
                        task_ids: ['t-ada-1', 't-ada-4'],
                        hidden_tasks: 0,
                    },
                    { id: 'g-2', title: 'Faster first load', state: 'open', task_ids: [] },
                    // A task finished long ago (not in the work list) and one not shared with this phone.
                    {
                        id: 'g-5',
                        title: 'Write the release notes',
                        state: 'doing',
                        task_ids: ['t-ada-5', 't-ada-0'],
                        hidden_tasks: 1,
                    },
                    { id: 'g-6', title: 'Dark mode first', state: 'dropped', task_ids: [] },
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
            { id: 'p-site', name: 'Site', state: 'active', goals: [] },
        ],
    };
    // Details by identity: one approval, one chat per task, one whole message per session.
    const approvals = {
        41: {
            id: 41,
            task: 't-bob-2',
            tool: 'Bash',
            cwd: '/home/bob/code/gates',
            input: 'git push origin gates/arm64-images',
        },
    };
    const chats: Record<string, unknown> = {
        't-ada-1': chatOf(
            't-ada-1',
            'waiting',
            'Ship the sign-in screen',
            now,
            [
                ['user', 'Ship the sign-in screen to TestFlight.', 30],
                ['tool', 'gh run view 81277 --log-failed', 20],
                [
                    'assistant',
                    "Main's ios-build is red: a signing step fails after the Xcode update. The stack branch builds clean.",
                    5,
                ],
            ],
            [{ id: 'q-1', text: 'Build from the stack, or wait for main?' }],
        ),
        't-bob-2': chatOf(
            't-bob-2',
            'running',
            'Move images to arm64',
            now,
            [
                ['user', 'Move the gate images to arm64.', 50],
                ['tool', 'docker buildx build --platform linux/arm64 .', 25],
                ['assistant', 'The images build on arm64. Pushing the branch needs your approval.', 12],
            ],
            [],
            [{ id: 41, text: 'Push 3 commits to example/plugins#31', more: false, expires_in: 40 * 60 }],
        ),
        't-alice-3': chatOf(
            't-alice-3',
            'waiting',
            'Retire the old registry',
            now,
            [
                ['user', 'Retire the old registry.', 60],
                ['assistant', 'Everything moved to the new registry. Keep the v1 tags on the old one for 30 days?', 18],
            ],
            [{ id: 'q-2', text: 'Keep the v1 tags on the old registry for 30 days?' }],
        ),
        't-ada-5': chatOf('t-ada-5', 'parked', 'Draft the release notes', now, [
            ['user', 'Draft the release notes for this week.', 90],
            ['note', 'Parked: the account reached its 5-hour limit.', 40],
        ]),
        // What a start answers (fixtureWrite): the task New session hands over to.
        't-new-1': chatOf('t-new-1', 'queued', 'Rebuild the docs index', now, [['user', 'Rebuild the docs index', 0]]),
        't-ada-4': chatOf(
            't-ada-4',
            'done',
            'Sign-in screen',
            now,
            [
                ['user', 'Build the sign-in screen.', 900],
                ['assistant', 'I cannot read the brief. Where is it?', 840],
                ['assistant', 'PR #227 is merged into main.', 12],
            ],
            [{ id: 'q-3', text: 'I cannot read the brief. Where is it?' }],
        ),
    };
    const sessionTexts: Record<string, string> = {
        's-1': 'Merge #245 now, or wait for the TestFlight build? The gate passed and Sol approved; CI is still running.',
        's-2': 'Running the gate on the arm runner: 4 of 6 steps done.',
        's-3': 'Delete the 2019 tags too? Nothing has pulled them since March.',
        's-4': 'The index rebuilds in 40 s now. Want me to open a PR?',
    };
    return { waiting, work, accounts, sessions, live, projects, approvals, chats, sessionTexts };
}

type Line = readonly [kind: 'user' | 'assistant' | 'note' | 'tool', text: string, minutesAgo: number];

/** A task's whole chat, its events numbered from 1. */
function chatOf(
    taskId: string,
    state: string,
    goal: string,
    now: number,
    lines: readonly Line[],
    questions: readonly { id: string; text: string }[] = [],
    approvals: readonly { id: number; text: string; more: boolean; expires_in: number }[] = [],
) {
    const items = lines.map(([kind, text, minutesAgo], index) => {
        const at = { id: index + 1, ts: now - minutesAgo * MIN };
        return kind === 'tool' ? { ...at, kind, name: 'Bash', input: text } : { ...at, kind, text };
    });
    return { task: taskId, state, goal, items, approvals, questions, last: items.length, more: false };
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
    pct5h: number | null,
    pct7d: number | null,
    resets5h: number | null,
    resets7d: number | null,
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
        resets_5h: resets5h === null ? null : seconds(resets5h),
        resets_7d: resets7d === null ? null : seconds(resets7d),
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
    return { id, name, label, account: accountName, state, since, text, more: false, reply: state !== 'working' };
}

/** The lists, by route; details are found by the identity the request names. */
const LISTS: Readonly<Record<string, 'waiting' | 'work' | 'accounts' | 'sessions' | 'live' | 'projects'>> = {
    '/api/waiting': 'waiting',
    '/api/work': 'work',
    '/api/accounts': 'accounts',
    '/api/sessions': 'sessions',
    '/api/live': 'live',
    '/api/projects': 'projects',
};

const NOT_FOUND = { error: 'not found' };

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A chat page: the events after the cursor, as the broker pages them. */
function chatPage(chat: unknown, after: number) {
    const page = chat as { items: readonly { id: number }[] };
    return { ...page, items: page.items.filter((item) => item.id > after) };
}

/** What a request reads: a list by its route, a detail by its id (404 for an id the fixtures lack). */
export function fixtureRead(answers: ReturnType<typeof fixtureAnswers>, url: URL): Response {
    const list = LISTS[url.pathname];
    if (list !== undefined) {
        return json(answers[list]);
    }
    const query = url.searchParams;
    switch (url.pathname) {
        case '/api/approval': {
            const found = (answers.approvals as Record<string, unknown>)[query.get('id') ?? ''];
            return found === undefined ? json(NOT_FOUND, 404) : json(found);
        }
        case '/api/chat': {
            const found = answers.chats[query.get('task') ?? ''];
            return found === undefined ? json(NOT_FOUND, 404) : json(chatPage(found, Number(query.get('after') ?? 0)));
        }
        case '/api/session': {
            const found = answers.sessionTexts[query.get('id') ?? ''];
            return found === undefined ? json(NOT_FOUND, 404) : json({ text: found });
        }
        default:
            return json(NOT_FOUND, 404);
    }
}

/** What a write answers: success, changing nothing; a started task gets a new id. */
export function fixtureWrite(url: URL): Response {
    return url.pathname === '/api/start' ? json({ ok: true, task: 't-new-1' }) : json({ ok: true });
}

/** A connection whose every request answers from the fixtures, the way a broker would. */
export function createFixtureBroker(clock: () => number = Date.now): BrokerConnection {
    return {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: async (input, init) => {
            const url = new URL(input);
            return (init?.method ?? 'GET') === 'POST' ? fixtureWrite(url) : fixtureRead(fixtureAnswers(clock()), url);
        },
        // Nothing changes on its own, so there are no signals to send.
        changes: () => () => {},
    };
}
