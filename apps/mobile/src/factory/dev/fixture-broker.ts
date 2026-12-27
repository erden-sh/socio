import type { BrokerConnection } from '../../net/factory/waiting';
import { carriesMetadata, fromBase64 } from '../jpeg-metadata';

import { FIXTURE_ICON_PNG } from './fixture-images';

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
            // An account that needs a Claude sign-in (factory-316, broker.ts waiting()): older than the rest,
            // so it sits at the end of Needs you. The page's address is a made-up one of claude.ai's shape.
            {
                type: 'signin',
                id: 'signin:Claude main',
                account: 'Claude main',
                goal: 'Sign in to Claude for this account',
                text: "Open the sign-in page, sign in, and paste the code it shows here. The login stays in the account's sandbox on the machine.",
                url: 'https://claude.ai/oauth/authorize?code=true&state=fixture',
                at: now - 25 * MIN,
                expires_in: 9 * 60,
            },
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
                // The answers the task offered (factory-136): each a button that answers with its text.
                choices: [
                    { label: 'Build from the stack', text: 'Build from the stack.' },
                    { label: 'Wait for main', text: 'Wait for main to go green, then build.' },
                ],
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
                // The broker's text for a task's approval: the tool and its input (factory-332).
                text: 'Bash {"command":"git push origin gates/arm64-images","description":"Push 3 commits to example/plugins#31"}',
                more: false,
                at: now - 12 * MIN,
                // An approval never runs out (broker.ts waiting()): how long it has waited, in seconds, and
                // the notices sent about it.
                waited: 12 * 60,
                notices: 2,
                escalated: false,
            },
            // An interactive session's permission request (the factory-agent `ask` hook), as broker.ts
            // waiting() builds it: no task, the session's id and name, neither questions nor form.
            {
                type: 'approval',
                interactive: true,
                id: 42,
                goal: 'factory-app',
                session: 's-1',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: false,
                text: 'Bash {"command":"git push origin main","description":"Push 2 commits to main"}',
                more: false,
                at: now - 2 * MIN,
                waited: 2 * 60,
                notices: 1,
                escalated: false,
            },
            // An interactive session's AskUserQuestion: its questions with their choices.
            {
                type: 'approval',
                interactive: true,
                id: 43,
                goal: 'registry-cleanup',
                session: 's-3',
                account: 'Codex',
                label: 'Alice · Registry',
                chat: false,
                text: 'AskUserQuestion {"questions":[{"question":"Delete the 2019 tags too?"}]}',
                more: false,
                questions: [
                    {
                        question: 'Delete the 2019 tags too?',
                        header: 'Old tags',
                        multi: false,
                        options: [
                            { label: 'Delete them', description: 'Nothing has pulled them since March.' },
                            { label: 'Keep them', description: 'Leave the 2019 tags where they are.' },
                        ],
                    },
                ],
                at: now - 1 * MIN,
                waited: 60,
                notices: 1,
                escalated: false,
            },
            // An MCP server's form (Elicitation) in an interactive session.
            {
                type: 'approval',
                interactive: true,
                id: 44,
                goal: 'docs-search',
                session: 's-4',
                account: 'Claude main',
                label: 'Ada · Docs',
                chat: false,
                text: 'Elicitation {"server":"docs","message":"Where should the index go?"}',
                more: false,
                form: {
                    message: 'Where should the index go?',
                    fields: [
                        { name: 'folder', type: 'string', title: 'Folder', required: true, options: null },
                        { name: 'rebuild', type: 'boolean', title: 'Rebuild now', required: false, options: null },
                    ],
                    more: false,
                },
                at: now - 3 * MIN,
                waited: 3 * 60,
                notices: 1,
                escalated: false,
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
                choices: [
                    { label: 'Yes', text: 'Yes, keep the v1 tags for 30 days.' },
                    { label: 'No', text: 'No, delete the v1 tags now.' },
                ],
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
                choices: [],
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
            // Two that finished days ago: they fold into "2 finished earlier" under the recent ones (I1).
            {
                type: 'result',
                task: 't-ada-6',
                goal: 'Session list rows',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                state: 'done',
                rev: 2,
                text: 'PR #219 merged into main.',
                more: false,
                at: now - 3 * 24 * 60 * MIN,
            },
            {
                type: 'result',
                task: 't-ada-7',
                goal: 'Approval cards',
                account: 'Claude main',
                label: 'Ada · Web',
                chat: true,
                state: 'failed',
                rev: 1,
                // Long enough to wrap: a finished row shows its words whole (the 6053 feedback).
                text: 'The gate failed on a lint error: an unused import in the Inbox screen and two type errors in its tests.',
                more: false,
                at: now - 2 * 24 * 60 * MIN - 90 * MIN,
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
                ask: REGISTRY_ASK,
            },
            // Claude Code's own prompt open on the computer: the broker lists it at once, with what it asks (socio-231).
            {
                type: 'session',
                session: 's-5',
                state: 'needs-you',
                rev: now - 9 * MIN,
                at: now - 9 * MIN,
                goal: 'release-notes',
                account: 'Claude main',
                label: 'Ada · Docs',
                chat: false,
                text: 'The notes are ready. One question before I upload.',
                more: false,
                ask: RELEASE_ASK,
            },
            // A session that finished its turn and went idle: the broker lists it, the app leaves it out
            // of Needs you (inbox-view.ts sessionsNeedingYou).
            {
                type: 'session',
                session: 's-4',
                state: 'idle',
                rev: now - 2 * HOUR,
                at: now - 2 * HOUR,
                goal: 'docs-search',
                account: 'Claude main',
                label: 'Ada · Docs',
                chat: false,
                text: 'The index rebuilds in 40 s now. Want me to open a PR?',
                more: false,
                // An idle session asks nothing: the broker says null.
                ask: null,
            },
        ],
    };
    const work = {
        now,
        kinds: ['feature', 'fix', 'review'],
        profiles: [{ label: 'Ada', cwds: ['/home/ada/code/web', '/home/ada/code/gates'] }],
        tasks: [
            // A task names the backlog item it works on (`item`): its Inbox cards then name the item's project.
            task('t-ada-1', 'running', 'Ship the sign-in screen', 'Ada · Web', 'Claude main', now - 4 * MIN, {
                pct5h: 62,
                item: 'factory-235',
            }),
            task('t-bob-2', 'running', 'Move images to arm64', 'Bob · Gates', 'Claude team', now - 12 * MIN, {
                pct5h: 81,
                item: 'socio-78',
            }),
            task('t-alice-3', 'waiting', 'Retire the old registry', 'Alice · Registry', 'Codex', now - 18 * MIN, {}),
            task('t-ada-5', 'parked', 'Draft the release notes', 'Ada · Docs', 'Claude team', now - 40 * MIN, {
                parkReason: 'the 5-hour limit',
            }),
            task('t-ada-4', 'done', 'Sign-in screen', 'Ada · Web', 'Claude main', now - 12 * MIN, { open: false }),
            task('t-ada-6', 'done', 'Session list rows', 'Ada · Web', 'Claude main', now - 3 * 24 * 60 * MIN, {
                open: false,
            }),
            task(
                't-ada-7',
                'failed',
                'Approval cards',
                'Ada · Web',
                'Claude main',
                now - 2 * 24 * 60 * MIN - 90 * MIN,
                {
                    open: false,
                },
            ),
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
            // Claude's answer may carry no 5-hour window (Claude main's on 2026-12-25): only the weekly one.
            account('Claude spare', 'claude', null, 84, null, now + 36 * HOUR, 'ok', []),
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
                {
                    harness: 'claude',
                    project: { id: '3f2a9c01b7de', name: 'socio', letter: 'S' },
                    ask: FACTORY_APP_ASK,
                },
            ),
            session(
                's-2',
                'gates-arm64',
                'Bob · Gates',
                'Claude team',
                'working',
                now - 2 * MIN,
                'Running the gate on the arm runner.',
                { harness: 'codex', project: { id: '9b41e07c2a55', name: 'socio-plugins', letter: 'S' } },
            ),
            session(
                's-3',
                'registry-cleanup',
                'Alice · Registry',
                'Codex',
                'needs-you',
                now - 25 * MIN,
                'Delete the 2019 tags too?',
                { harness: 'codex', project: { id: 'c07d5e9a1f32', name: 'erden', letter: 'E' }, ask: REGISTRY_ASK },
            ),
            session(
                's-5',
                'release-notes',
                'Ada · Docs',
                'Claude main',
                'needs-you',
                now - 9 * MIN,
                'The notes are ready. One question before I upload.',
                { harness: 'claude', project: { id: '3f2a9c01b7de', name: 'socio', letter: 'S' }, ask: RELEASE_ASK },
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
            input: '{\n  "command": "git push origin gates/arm64-images",\n  "description": "Push 3 commits to example/plugins#31"\n}',
        },
        // An interactive session's request: no task, the session that asked (broker.ts approvalDetail()).
        42: {
            id: 42,
            task: null,
            session: 's-1',
            name: 'factory-app',
            tool: 'Bash',
            cwd: '/home/ada/code/web',
            input: '{\n  "command": "git push origin main",\n  "description": "Push 2 commits to main"\n}',
        },
        43: {
            id: 43,
            task: null,
            session: 's-3',
            name: 'registry-cleanup',
            tool: 'AskUserQuestion',
            cwd: '/home/alice/code/registry',
            input: '{\n  "questions": [\n    {\n      "question": "Delete the 2019 tags too?"\n    }\n  ]\n}',
        },
        44: {
            id: 44,
            task: null,
            session: 's-4',
            name: 'docs-search',
            tool: 'Elicitation',
            cwd: '/home/ada/code/docs',
            input: '{\n  "server": "docs",\n  "message": "Where should the index go?"\n}',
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
            [
                {
                    id: 'q-1',
                    text: 'Build from the stack, or wait for main?',
                    choices: [
                        { label: 'Build from the stack', text: 'Build from the stack.' },
                        { label: 'Wait for main', text: 'Wait for main to go green, then build.' },
                    ],
                },
            ],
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
            [
                {
                    id: 41,
                    text: 'Bash {"command":"git push origin gates/arm64-images","description":"Push 3 commits to example/plugins#31"}',
                    more: false,
                    waited: 12 * 60,
                    notices: 2,
                    escalated: false,
                },
            ],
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
            [
                {
                    id: 'q-2',
                    text: 'Keep the v1 tags on the old registry for 30 days?',
                    choices: [
                        { label: 'Yes', text: 'Yes, keep the v1 tags for 30 days.' },
                        { label: 'No', text: 'No, delete the v1 tags now.' },
                    ],
                },
            ],
        ),
        't-ada-5': chatOf('t-ada-5', 'parked', 'Draft the release notes', now, [
            ['user', 'Draft the release notes for this week.', 90],
            ['note', 'Parked: the account reached its 5-hour limit.', 40],
        ]),
        // What a start answers (fixtureWrite): the task New session hands over to.
        't-ada-6': chatOf('t-ada-6', 'done', 'Session list rows', now, [
            ['assistant', 'PR #219 merged into main.', 3 * 24 * 60],
        ]),
        't-ada-7': chatOf('t-ada-7', 'failed', 'Approval cards', now, [
            ['assistant', 'The gate failed on a lint error.', 2 * 24 * 60 + 90],
        ]),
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
            [{ id: 'q-3', text: 'I cannot read the brief. Where is it?', choices: [] }],
        ),
    };
    const sessionTexts: Record<string, string> = {
        's-1': 'Merge #245 now, or wait for the TestFlight build? The gate passed and Sol approved; CI is still running.',
        's-2': 'Running the gate on the arm runner: 4 of 6 steps done.',
        's-3': 'Delete the 2019 tags too? Nothing has pulled them since March.',
        's-4': 'The index rebuilds in 40 s now. Want me to open a PR?',
        's-5': 'The notes are ready. One question before I upload.',
    };
    const transcripts: Record<string, unknown> = {
        's-1': transcriptOf(sessions.sessions[0]!, now, [
            ['user', 'Add the new app icon to the build and check it on the home screen.', 40],
            ['assistant', 'I will render the icon first, then wire it into the app config.', 39],
            bash('Render the icon', 'pnpm icon:render --pose rest', 'Rendered assets/icon.png (1024 × 1024)', 38, 3),
            bash('Check it at home screen size', 'pnpm icon:check --size 60', 'OK: readable at 60 px', 37, 2),
            bash('Stage the files', 'git add app.config.ts assets/', '', 37, 0),
            [
                'tool',
                'Read',
                { file_path: '/home/ada/code/web/app.config.ts' },
                [
                    '    14\t  name: "Example",',
                    '    15\t  slug: "example",',
                    '    16\t  icon: "./assets/placeholder.png",',
                    '    17\t  scheme: "example",',
                ].join('\n'),
                36,
                0,
            ],
            [
                'tool',
                'Edit',
                {
                    file_path: '/home/ada/code/web/app.config.ts',
                    old_string: '  slug: "example",\n  icon: "./assets/placeholder.png",\n  scheme: "example",',
                    new_string:
                        '  slug: "example",\n  icon: "./assets/icon.png",\n  ios: { icon: { dark: "./assets/icon-dark.png" } },\n  backgroundColor: "#141415",\n  scheme: "example",',
                },
                'The file /home/ada/code/web/app.config.ts has been updated.',
                35,
                0,
            ],
            [
                'tool',
                'Write',
                {
                    file_path: '/home/ada/code/web/assets/README.md',
                    content: '# Icons\n\nicon.png is rendered by pnpm icon:render.\nDo not edit it by hand.\n',
                },
                'File created successfully at: /home/ada/code/web/assets/README.md',
                35,
                0,
            ],
            ['tool', 'Read', { file_path: '/home/ada/code/web/assets/icon.png' }, '[image]', 34, 0],
            ['image', 'tool', 'icon', 34],
            ['assistant', 'The icon is in, and it reads well at 60 px. Running the gate once more.', 34],
            [
                'tool',
                'Bash',
                { command: 'pnpm gate', description: 'Run the gate' },
                'gate: fail\n  sign-in.test.ts > keeps the draft after a refusal\n    expected "" to be "draft"\n1 failed, 412 passed',
                33,
                4,
                true,
            ],
            [
                'assistant',
                // Claude Code writes Markdown: the app renders it (bold, code, a list, a link).
                'One sign-in test fails on **main** too, so it is not from this change. I opened [#245](https://github.com/example/web/pull/245) with the icon:\n\n- `assets/icon.png` and its dark twin\n- `app.config.ts` points at both',
                30,
            ],
            ['turn-end', 30],
            ['user', 'Is #245 ready?', 8],
            ['assistant', sessionTexts['s-1']!, 6],
        ]),
        's-2': transcriptOf(sessions.sessions[1]!, now, [
            ['user', 'Run the gate on the arm runner.', 5],
            bash('Run the gate', 'gate --runner arm', 'step 4 of 6: tests', 3, 0, false, true),
        ]),
        's-3': transcriptOf(sessions.sessions[2]!, now, [
            ['user', 'Clean up the old registry tags.', 30],
            ['assistant', sessionTexts['s-3']!, 25],
        ]),
        's-4': transcriptOf(
            sessions.sessions.find((each) => each.id === 's-4')!,
            now,
            [
                ['user', 'Why does the docs index take so long to rebuild?', 140],
                ['image', 'user', 'huge', 140],
                ['image', 'user', 'unread', 140],
                bash('Time the rebuild', 'time pnpm docs:index', 'indexed 1,204 pages\nreal 3m12s', 135, 192),
                ['assistant', sessionTexts['s-4']!, 120],
            ],
        ),
        's-5': transcriptOf(
            sessions.sessions.find((each) => each.id === 's-5')!,
            now,
            [
                ['user', 'Write the release notes for build 6073 and upload it.', 15],
                ['assistant', sessionTexts['s-5']!, 9],
            ],
        ),
    };
    // The factory's backlog as the Factory plugin answers it (`GET /api/app/backlog`, socio-plugins#296; backlog.ts):
    // the board's projects and their items (P1, P2, P4), each with only the fields the plugin sends.
    const iso = (ms: number) => new Date(ms).toISOString();
    const item = (
        id: string,
        stream: string,
        title: string,
        state: string,
        category: string,
        age: number,
        extra: Record<string, unknown> = {},
    ) => ({
        id,
        stream,
        title,
        statement: '',
        more: false,
        state,
        category,
        priority: 'P2',
        holder: null,
        links: [] as string[],
        updated_at: iso(now - age * MIN),
        ...extra,
    });
    const backlog = {
        projects: [
            { id: 'socio', name: 'Socio' },
            { id: 'factory', name: 'Factory' },
            { id: 'erden', name: 'Erden' },
        ],
        tasks: [
            item('factory-231', 'factory', 'Rulo icon', 'doing', 'in_progress', 1, {
                priority: 'P1',
                holder: 'factory-app',
                statement:
                    'Render Rulo at rest pose on charcoal, check it at 60 px, and wire it into the app config for iOS and Android.',
                links: ['https://github.com/erden-sh/socio/pull/231'],
                // As plugin 0.26.3 reads it from GitHub (pr-info.ts): board P4's "#231 Rulo icon, Draft, checks running".
                prs: [
                    {
                        url: 'https://github.com/erden-sh/socio/pull/231',
                        number: 231,
                        title: 'Rulo icon',
                        state: 'draft',
                        merged_at: null,
                        checks: 'pending',
                    },
                ],
            }),
            item('factory-235', 'factory', 'Socio sign-in and plugin check', 'inbox', 'not_started', 2),
            item('factory-236', 'factory', 'Native tabs', 'inbox', 'not_started', 3),
            item('factory-227', 'factory', 'Sign-in screen', 'done', 'closed', 4, {
                links: ['https://github.com/erden-sh/socio/pull/227'],
                // Merged; no checks to say (a token without checks:read).
                prs: [
                    {
                        url: 'https://github.com/erden-sh/socio/pull/227',
                        number: 227,
                        title: 'Sign-in screen',
                        state: 'merged',
                        merged_at: iso(now - 12 * MIN),
                        checks: null,
                    },
                ],
            }),
            item('factory-219', 'factory', 'Session list rows', 'done', 'closed', 5),
            item('factory-224', 'factory', 'Approval cards', 'done', 'closed', 6),
            item('socio-78', 'socio', 'Checks passing on every push', 'review', 'in_progress', 1, {
                priority: 'P0',
                holder: 'socio-factory',
            }),
            item('socio-80', 'socio', 'Data views on LAB', 'doing', 'in_progress', 2, { holder: 'socio-data' }),
            item('erden-12', 'erden', 'Keep the v1 tags on the old registry for 30 days?', 'inbox', 'not_started', 1),
        ],
        remaining: 0,
        nextOffset: null,
    };
    return { waiting, work, accounts, sessions, live, projects, backlog, approvals, chats, sessionTexts, transcripts };
}

/** One transcript line: a message, a tool call with its result, or a turn's end, so many minutes ago. */
type TranscriptLine =
    | readonly [kind: 'user' | 'assistant', text: string, minutesAgo: number]
    | readonly [
          kind: 'tool',
          name: string,
          input: Record<string, unknown>,
          output: string,
          minutesAgo: number,
          tookSeconds: number,
          error?: boolean,
          running?: boolean,
      ]
    | readonly [kind: 'turn-end', minutesAgo: number]
    // A picture (socio-plugins#284): the person's, or in the result of the tool call on the line before it.
    | readonly [kind: 'image', from: 'user' | 'tool', picture: keyof typeof FIXTURE_PICTURES, minutesAgo: number];

/**
 * The fixtures' pictures by their ids: one the broker gives, one over its cap (too_large, never given)
 * and one it can't read (another source: `image` null).
 */
const FIXTURE_PICTURES = {
    icon: {
        image: '120.900.0123456789abcdef.0',
        media_type: 'image/png',
        width: 240,
        height: 160,
        bytes: 1625,
        too_large: false,
    },
    huge: {
        image: '480.2000000.0123456789abcdef.0',
        media_type: 'image/png',
        width: 3024,
        height: 4032,
        bytes: 2_400_000,
        too_large: true,
    },
    unread: { image: null, media_type: null, width: null, height: null, bytes: null, too_large: false },
} as const;

function bash(
    description: string,
    command: string,
    output: string,
    minutesAgo: number,
    tookSeconds: number,
    error = false,
    running = false,
): TranscriptLine {
    return ['tool', 'Bash', { command, description }, output, minutesAgo, tookSeconds, error, running];
}

/** A session's whole transcript as one newest page, as `GET /api/session/transcript` answers it. */
function transcriptOf(
    head: { id: string; name: string; state: string; since: number },
    now: number,
    lines: readonly TranscriptLine[],
) {
    // The broker counts an item's time in seconds since the epoch.
    const at = (minutesAgo: number) => Math.floor((now - minutesAgo * MIN) / 1000);
    const items = lines.flatMap((line, index): Record<string, unknown>[] => {
        const id = `r${index + 1}`;
        switch (line[0]) {
            case 'user':
            case 'assistant':
                return [{ id: `${id}:0`, ts: at(line[2]), kind: line[0], text: line[1], more: false }];
            case 'turn-end':
                return [{ id: `${id}:0`, ts: at(line[1]), kind: 'turn-end', ok: true }];
            case 'image': {
                const [, from, picture, minutesAgo] = line;
                // A tool's picture pairs with the call on the line before (its toolu_ id, as the tool line gives it).
                return [
                    {
                        id: `${id}:0`,
                        ts: at(minutesAgo),
                        kind: 'image',
                        from,
                        tool_use_id: from === 'tool' ? `toolu_${index}` : null,
                        ...FIXTURE_PICTURES[picture],
                    },
                ];
            }
            case 'tool': {
                const [, name, input, output, minutesAgo, tookSeconds, error = false, running = false] = line;
                const call = { id: `${id}:0`, ts: at(minutesAgo), kind: 'tool', name, input: JSON.stringify(input) };
                const result = {
                    id: `${id}r:0`,
                    ts: at(minutesAgo) + tookSeconds,
                    kind: 'tool-result',
                    tool_use_id: `toolu_${index + 1}`,
                    text: output,
                    more: false,
                    error,
                };
                return running
                    ? [{ ...call, more: false, tool_use_id: `toolu_${index + 1}` }]
                    : [{ ...call, more: false, tool_use_id: `toolu_${index + 1}` }, result];
            }
        }
    });
    return {
        session: head.id,
        name: head.name,
        state: head.state,
        since: head.since,
        items,
        next: `end:${items.length}`,
        prev: null,
        more: false,
        reset: false,
        now,
    };
}

type Line = readonly [kind: 'user' | 'assistant' | 'note' | 'tool', text: string, minutesAgo: number];

/** A task's whole chat, its events numbered from 1. */
function chatOf(
    taskId: string,
    state: string,
    goal: string,
    now: number,
    lines: readonly Line[],
    questions: readonly {
        id: string;
        text: string;
        choices: readonly { label: string; text: string }[];
    }[] = [],
    approvals: readonly {
        id: number;
        text: string;
        more: boolean;
        waited: number;
        notices: number;
        escalated: boolean;
    }[] = [],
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
    extra: { pct5h?: number; parkReason?: string; open?: boolean; item?: string },
) {
    return {
        id,
        parent: null,
        item: extra.item ?? null,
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

/** One interactive session as the push sends it; `extra` holds its harness and project badge when it has them. */
/** What s-1 and s-3 ask while the ask hook waits (their approvals 42 and 43), as the broker says it (socio-plugins session-ask.ts). */
const FACTORY_APP_ASK = {
    kind: 'permission',
    text: 'Allow Bash: Push 2 commits to main',
    header: 'Bash',
    where: 'phone',
    approval: 42,
    remote: true,
};
const REGISTRY_ASK = {
    kind: 'question',
    text: 'Delete the 2019 tags too?',
    header: 'Old tags',
    where: 'phone',
    approval: 43,
    remote: false,
};
/** s-5's: the ask hook stopped waiting, so Claude Code's own prompt is open on the computer (socio-231). */
const RELEASE_ASK = {
    kind: 'question',
    text: 'Ship build 6073 to TestFlight now, or wait for the signing fix?',
    header: 'Ship',
    where: 'computer',
    approval: null,
    remote: true,
};

function session(
    id: string,
    name: string,
    label: string,
    accountName: string,
    state: string,
    since: number,
    text: string,
    extra: {
        readonly harness?: string;
        readonly project?: { id: string; name: string; letter: string };
        /** What a needs-you session asks and where (socio-231). */
        readonly ask?: Record<string, unknown>;
    } = {},
) {
    return {
        id,
        name,
        label,
        account: accountName,
        state,
        since,
        text,
        more: false,
        reply: state !== 'working',
        ...extra,
    };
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
    if (url.pathname === '/api/backlog') {
        // One item whole (`task=`), as the plugin answers it; else every project and item.
        const task = url.searchParams.get('task');
        if (task === null) {
            return json(answers.backlog);
        }
        const found = answers.backlog.tasks.find((item) => item.id === task);
        return found === undefined
            ? json({ error: 'no_task', message: 'No such task.' }, 404)
            : json({ ...answers.backlog, tasks: [found] });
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
        case '/api/signin': {
            // An open sign-in's page, as the broker's `signinDetail` reads it (socio-plugins#287).
            const items = (answers.waiting as { items: readonly Record<string, unknown>[] }).items;
            const found = items.find((item) => item.type === 'signin' && item.account === query.get('account'));
            return found === undefined
                ? json({ error: 'no sign-in is open for this account' }, 400)
                : json({ account: found.account, url: found.url, expires_in: found.expires_in });
        }
        case '/api/session': {
            const found = answers.sessionTexts[query.get('id') ?? ''];
            // With what it asks, as the broker's sessionDetail says it (socio-231): the push never carries it.
            const listed = (answers.sessions.sessions as readonly { id: string; state: string; ask?: unknown }[]).find(
                (each) => each.id === query.get('id'),
            );
            return found === undefined
                ? json(NOT_FOUND, 404)
                : json({ text: found, state: listed?.state ?? null, ask: listed?.ask ?? null });
        }
        case '/api/session/image': {
            const id = query.get('id') ?? '';
            const found = answers.transcripts[id] as { items: readonly Record<string, unknown>[] } | undefined;
            if (found === undefined) {
                return json({ error: `no session ${id}` }, 400);
            }
            // Only a picture this session's own transcript holds, as the broker's id names its line there.
            const held = found.items.some(
                (item) => item.kind === 'image' && item.image !== null && item.image === query.get('image'),
            );
            const picture = Object.values(FIXTURE_PICTURES).find(
                (each) => each.image !== null && each.image === query.get('image'),
            );
            if (!held || picture === undefined) {
                return json({ error: 'no such image in this session' }, 404);
            }
            if (picture.too_large) {
                return json({ error: 'image too large to show' }, 413);
            }
            const { too_large: _tooLarge, ...shown } = picture;
            return json({ session: id, ...shown, data: FIXTURE_ICON_PNG });
        }
        case '/api/session/transcript': {
            const id = query.get('id') ?? '';
            const found = answers.transcripts[id] as { items: readonly unknown[]; next: string } | undefined;
            if (found === undefined) {
                // The broker's own answer for a session it doesn't show, the same as an unknown one.
                return json({ error: `no session ${id}` }, 400);
            }
            // The whole transcript is the newest page; nothing comes after it, and nothing before.
            return query.get('after') === null && query.get('before') === null
                ? json(found)
                : json({ ...found, items: [], prev: null });
        }
        default:
            return json(NOT_FOUND, 404);
    }
}

/** The broker's bounds for a reply's pictures (factory/broker/src/uploads.ts, socio-plugins#285). */
const UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const UPLOAD_MAX_BYTES = 640 * 1024;
const UPLOAD_QUOTA_FILES = 20;
const UPLOAD_QUOTA_BYTES = 5 * 1024 * 1024;
const ATTACHMENTS_MAX = 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The pictures each session holds: attachment id to its bytes. */
export type FixtureUploads = Map<string, Map<string, number>>;

const bodyOf = (init: { body?: unknown } | undefined): Record<string, unknown> => {
    try {
        const parsed: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

/**
 * What a write answers: success, changing nothing; a started task gets a new id. A reply's pictures
 * are the broker's (socio-plugins#285): `session/upload` keeps each one's size under the session it is
 * for, refused as the broker refuses (a session it doesn't show, the type, 413 too large or the quota),
 * and `session-send` takes only the ids its session holds.
 */
export function fixtureWrite(
    url: URL,
    body: Record<string, unknown> = {},
    uploads: FixtureUploads = new Map(),
    known: (session: string) => boolean = () => true,
): Response {
    switch (url.pathname) {
        case '/api/start':
            return json({ ok: true, task: 't-new-1' });
        case '/api/session/upload': {
            const session = String(body.session ?? '');
            if (!known(session)) {
                return json({ error: `no session ${session}` }, 400);
            }
            const type = String(body.media_type ?? '');
            const data = body.data;
            if (!UPLOAD_TYPES.has(type)) {
                return json({ error: 'media_type must be image/png, image/jpeg, image/gif or image/webp' }, 400);
            }
            if (typeof data !== 'string' || data === '' || data.length % 4 !== 0 || !BASE64.test(data)) {
                return json({ error: 'data must be the picture as base64' }, 400);
            }
            // The app's own rule, held here so the simulator's flow proves it: a picture never leaves the
            // phone with metadata (EXIF and its GPS, XMP, comments; jpeg-metadata.ts). The broker itself
            // doesn't check this. Bytes that start as a JPEG must be a whole one with none; others (the
            // tests' made-up payloads) pass.
            const picture = type === 'image/jpeg' ? fromBase64(data) : null;
            if (picture !== null && picture[0] === 0xff && picture[1] === 0xd8 && carriesMetadata(picture)) {
                return json(
                    { error: 'fixture: the picture still carries metadata (EXIF, GPS, XMP or a comment)' },
                    400,
                );
            }
            const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
            const bytes = (data.length / 4) * 3 - padding;
            if (bytes > UPLOAD_MAX_BYTES) {
                return json({ error: 'image too large to send' }, 413);
            }
            const held = uploads.get(session) ?? new Map<string, number>();
            const total = [...held.values()].reduce((sum, size) => sum + size, 0);
            if (held.size >= UPLOAD_QUOTA_FILES || total + bytes > UPLOAD_QUOTA_BYTES) {
                return json(
                    { error: 'this session has too many attachments; they are removed when the session ends' },
                    413,
                );
            }
            // Unique across every session (the broker's are random), so another session's id never passes.
            const made = [...uploads.values()].reduce((sum, each) => sum + each.size, 0);
            const attachment = (made + 1).toString(16).padStart(32, '0');
            held.set(attachment, bytes);
            uploads.set(session, held);
            return json({ attachment, media_type: type, bytes });
        }
        case '/api/session-send': {
            const session = String(body.session ?? '');
            if (!known(session)) {
                return json({ error: `no session ${session}` }, 400);
            }
            const ids = body.attachments ?? [];
            if (!Array.isArray(ids) || ids.length > ATTACHMENTS_MAX) {
                return json({ error: `attachments is a list of at most ${ATTACHMENTS_MAX} attachment ids` }, 400);
            }
            const held = uploads.get(session);
            const missing = ids.find((id) => held?.has(String(id)) !== true);
            if (missing !== undefined) {
                return json({ error: `no attachment ${String(missing).slice(0, 64)}` }, 404);
            }
            return json({ ok: true, via: 'socket' });
        }
        default:
            return json({ ok: true });
    }
}

/** The session whose replies with words the fixture broker loses (docs-search, at the Sessions list's end). */
export const LOSES_REPLIES = 's-4';
/** How long the broker lists a reply that wasn't delivered. */
const LOST_FOR_MS = 3_600_000;

function withUndelivered(
    list: ReturnType<typeof fixtureAnswers>['sessions'],
    lost: readonly { readonly session: string; readonly at: number }[],
) {
    return {
        ...list,
        sessions: list.sessions.map((entry) => ({
            ...entry,
            undelivered: lost.filter((reply) => reply.session === entry.id).map(({ at }) => ({ at, state: 'expired' })),
        })),
    };
}

/** A connection whose every request answers from the fixtures, the way a broker would. */
export function createFixtureBroker(clock: () => number = Date.now): BrokerConnection {
    const uploads: FixtureUploads = new Map();
    // Words sent to LOSES_REPLIES wait unconfirmed and are listed as expired (socio-plugins#283), so the
    // session page's Not delivered card and its Send again can be seen; the real broker lists one after
    // its 10 minutes. A reply of pictures only goes through, as everywhere else.
    const lost: { readonly session: string; readonly at: number }[] = [];
    return {
        origin: 'https://factory.example',
        headers: () => ({}),
        fetch: async (input, init) => {
            const url = new URL(input);
            const now = clock();
            const answers = fixtureAnswers(now);
            // The broker keeps an hour's: older ones are dropped, not just left out of the list.
            for (let index = lost.length - 1; index >= 0; index -= 1) {
                if (now - lost[index]!.at >= LOST_FOR_MS) {
                    lost.splice(index, 1);
                }
            }
            if ((init?.method ?? 'GET') !== 'POST') {
                return url.pathname === '/api/sessions'
                    ? json(withUndelivered(answers.sessions, lost))
                    : fixtureRead(answers, url);
            }
            const body = bodyOf(init);
            const answer = fixtureWrite(url, body, uploads, (session) => session in answers.sessionTexts);
            const words = typeof body.text === 'string' ? body.text.trim() : '';
            if (url.pathname === '/api/session-send' && answer.ok && body.session === LOSES_REPLIES && words !== '') {
                lost.push({ session: LOSES_REPLIES, at: now });
                return json({ ok: true, via: 'inbox', state: 'queued', receipt: 'unconfirmed' });
            }
            return answer;
        },
        // Nothing changes on its own, so there are no signals to send.
        changes: () => () => {},
    };
}
