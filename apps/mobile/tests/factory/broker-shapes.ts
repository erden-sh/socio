// What the factory broker sends, field for field, copied from the code that builds each answer in
// socio-plugins (factory/broker/src/broker.ts at 8f7a0f6b, 2026-12-24). The app's parsers and the fixture
// broker (src/factory/dev/fixture-broker.ts) are both held to these in broker-shapes.test.ts, so a
// fixture can't keep a field the broker dropped (expires_in, dropped 2026-12-18) or miss one it added
// (interactive session approvals, 2026-12-21) without a test failing. When the broker changes a shape,
// change it here first, with the commit, then the parsers and the fixtures.
//
// Values are made up; only the keys and their types are the broker's. A key the broker writes as
// `undefined` (questions, form) is absent from its JSON, so a variant without it leaves it out.

/** `GET /api/waiting` items, one per kind and variant (broker.ts waiting()). */
export const BROKER_WAITING_ITEMS = {
    // broker.ts:3440
    'task-approval': {
        type: 'approval',
        id: 7,
        task: 't-1',
        goal: 'Fix the build',
        account: 'Work',
        label: 'Main',
        chat: true,
        text: 'Bash {"command":"git push"}',
        more: false,
        at: 1,
        waited: 30,
        notices: 1,
        escalated: false,
    },
    // broker.ts:3435, a plain permission: askedForm and askedQuestions are undefined.
    'session-approval': {
        type: 'approval',
        interactive: true,
        id: 8,
        goal: 'factory-app',
        session: 's-1',
        account: 'Work',
        label: 'Main',
        chat: false,
        text: 'Bash {"command":"git push"}',
        more: false,
        at: 1,
        waited: 30,
        notices: 1,
        escalated: false,
    },
    // broker.ts:3435 with askedQuestions (broker.ts:161).
    'session-approval+questions': {
        type: 'approval',
        interactive: true,
        id: 9,
        goal: 'factory-app',
        session: 's-1',
        account: 'Work',
        label: 'Main',
        chat: false,
        text: 'AskUserQuestion {}',
        more: false,
        questions: [{ question: 'Which?', header: 'Pick', multi: false, options: [{ label: 'A', description: '' }] }],
        at: 1,
        waited: 30,
        notices: 1,
        escalated: false,
    },
    // broker.ts:3435 with askedForm (broker.ts:167).
    'session-approval+form': {
        type: 'approval',
        interactive: true,
        id: 10,
        goal: 'factory-app',
        session: 's-1',
        form: {
            message: 'Where?',
            fields: [{ name: 'folder', type: 'string', title: 'Folder', required: true, options: null }],
            more: false,
        },
        account: 'Work',
        label: 'Main',
        chat: false,
        text: 'Elicitation {}',
        more: false,
        at: 1,
        waited: 30,
        notices: 1,
        escalated: false,
    },
    // broker.ts:3466 (3446 before factory-136 added `choices`, an empty list when the task gave none)
    question: {
        type: 'question',
        task: 't-1',
        question: 'q-1',
        goal: 'Fix the build',
        account: 'Work',
        label: 'Main',
        chat: true,
        text: 'Which branch?',
        more: false,
        choices: [{ label: 'Main', text: 'Build from main.' }],
        at: 1,
    },
    // broker.ts:3448
    result: {
        type: 'result',
        task: 't-1',
        state: 'done',
        rev: 2,
        goal: 'Fix the build',
        account: 'Work',
        label: 'Main',
        chat: true,
        text: 'Merged.',
        more: false,
        at: 1,
    },
    // broker.ts waiting(), with `ask` since socio-231
    session: {
        type: 'session',
        session: 's-1',
        state: 'needs-you',
        rev: 1,
        at: 1,
        goal: 'factory-app',
        account: 'Work',
        label: 'Main',
        chat: false,
        text: 'Merge now?',
        more: false,
        // What it asks and where it can be answered (socio-plugins session-ask.ts, socio-231).
        ask: {
            kind: 'question',
            text: 'Merge now?',
            header: 'Merge',
            where: 'computer',
            approval: null,
            remote: false,
        },
    },
    // broker.ts waiting() (socio-plugins fdd9b1d5, line 3470), an account's sign-in (factory-316).
    signin: {
        type: 'signin',
        id: 'signin:Work',
        account: 'Work',
        goal: 'Sign in to Claude for this account',
        text: 'Open the sign-in page, sign in, and paste the code it shows here.',
        url: 'https://claude.example/login',
        at: 1,
        expires_in: 600,
    },
} as const;

/** The kinds the app doesn't read yet; each shows as "couldn't be read" in the Inbox. None since factory-316. */
export const UNREAD_KINDS: readonly (keyof typeof BROKER_WAITING_ITEMS)[] = [];

/** `GET /api/chat` questions (broker.ts:3862, with factory-136's `choices`). */
export const BROKER_CHAT_QUESTION = {
    id: 'q-1',
    text: 'Which branch?',
    choices: [{ label: 'Main', text: 'Build from main.' }],
};

/** `GET /api/chat` approvals (broker.ts:3840). */
export const BROKER_CHAT_APPROVAL = { id: 7, text: 'Bash {}', more: false, waited: 30, notices: 1, escalated: false };

/** `GET /api/approval` (broker.ts approvalDetail(), 3374): a task's, and an interactive session's. */
export const BROKER_APPROVAL_DETAILS = {
    task: { id: 7, task: 't-1', tool: 'Bash', cwd: '/work/app', input: '{}' },
    session: { id: 8, task: null, session: 's-1', name: 'factory-app', tool: 'Bash', cwd: '/work/app', input: '{}' },
} as const;

/** The variant a waiting item is (the keys of BROKER_WAITING_ITEMS). */
export function waitingVariant(item: Readonly<Record<string, unknown>>): string {
    if (item.type === 'approval') {
        if (item.interactive !== true) {
            return 'task-approval';
        }
        return item.questions !== undefined
            ? 'session-approval+questions'
            : item.form !== undefined
              ? 'session-approval+form'
              : 'session-approval';
    }
    return String(item.type);
}
