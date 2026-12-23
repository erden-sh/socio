// @vitest-environment jsdom
// CB-542: an issue comment's @mentions with the rooms' people picker: typing
// `@` lists the workspace's members, the keys pick, the count is said, the
// picks go with the comment (and an edit's), and a saved mention shows as a
// chip with the member's name. Checked with axe too.
import axe from 'axe-core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { IssueComment, IssueDetail } from '@socio/shared/issues/issue-types';
import type { User } from '@socio/shared/types';

import { IssueComments } from '../src/modules/issues/IssueComments';
import { IssueMarkdown } from '../src/modules/issues/IssueMarkdown';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const alice: User = { id: 'alice', name: 'Alice', role: 'member' };
const PEOPLE = [
    { userId: 'bea', name: 'Bea Cruz' },
    { userId: 'bob', name: 'Bob Reyes' },
    { userId: 'carol', name: 'Carol Lima' },
];

let root: Root;
let host: HTMLElement;
let calls: { method: string; path: string; body?: unknown }[];
let detail: IssueDetail;

function detailWith(comments: Partial<IssueComment>[] = []): IssueDetail {
    return {
        issue: {
            id: 'i9',
            number: 9,
            title: 'Login page is slow',
            body: '',
            status: 'open',
            priority: 'medium',
            kind: 'bug',
            area: null,
            labels: [],
            reporterId: 'alice',
            assigneeId: null,
            resolution: null,
            source: 'web',
            createdAt: 1,
            updatedAt: 1,
            closedAt: null,
        },
        comments: comments.map((comment, index) => ({
            id: `c${index}`,
            issueId: 'i9',
            authorKind: 'user',
            authorId: 'alice',
            body: `Comment ${index}`,
            createdAt: 2,
            editedAt: null,
            ...comment,
        })),
        attachments: [],
        events: [],
        blockedBy: [],
        blocks: [],
        users: { alice: 'Alice', bob: 'Bob Reyes', carol: 'Carol Lima' },
        components: {},
    };
}

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    calls = [];
    detail = detailWith();
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path: url.pathname, body });
        const answer =
            method === 'GET' && url.pathname === '/api/issues/people'
                ? [200, { people: PEOPLE }]
                : method === 'POST' && url.pathname === '/api/issues/9/comments'
                  ? [201, { id: 'new', issueId: 'i9', authorKind: 'user', authorId: 'alice', ...body }]
                  : method === 'PATCH'
                    ? [200, { ...detail.comments[0], ...body }]
                    : [404, { error: 'Not found.' }];
        return new Response(JSON.stringify(answer[1]), {
            status: answer[0] as number,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.innerHTML}`);
}
const key = (target: Element, name: string) =>
    act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });
/** Types into a React-controlled field, the caret at its end. */
const type = (field: HTMLTextAreaElement, value: string) =>
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.setSelectionRange(value.length, value.length);
        field.dispatchEvent(new Event('select', { bubbles: true }));
    });
const render = (refresh = vi.fn(async () => {})) => {
    act(() =>
        root.render(
            <MemoryRouter>
                <IssueComments detail={detail} user={alice} refresh={refresh} deleteAttachment={() => {}} />
            </MemoryRouter>,
        ),
    );
    return refresh;
};
const options = () => [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);

it('lists the members as @ is typed, by keyboard, says how many, and sends the pick by id', async () => {
    render();
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Add a comment"]')!;
    const status = $('[data-slot="people-mentions-status"]')!;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    expect(box.getAttribute('aria-autocomplete')).toBe('list');
    expect(box.getAttribute('aria-haspopup')).toBe('listbox');
    act(() => box.focus());
    type(box, 'Thanks @B');
    await until(() => !!$('[role="listbox"]'), 'the list');
    const list = $('[role="listbox"]')!;
    expect(list.getAttribute('aria-label')).toBe('Members to mention');
    expect(box.getAttribute('aria-controls')).toBe(list.id);
    expect(options()).toEqual(['BCBea Cruz', 'BRBob Reyes']);
    expect(status.textContent).toBe('2 members to mention');
    const ids = [...list.querySelectorAll('[role="option"]')].map((option) => option.id);
    expect(box.getAttribute('aria-activedescendant')).toBe(ids[0]);
    // ↓ moves, wrapping round; ↑ back.
    key(box, 'ArrowDown');
    expect(box.getAttribute('aria-activedescendant')).toBe(ids[1]);
    key(box, 'ArrowDown');
    expect(box.getAttribute('aria-activedescendant')).toBe(ids[0]);
    key(box, 'ArrowUp');
    expect(box.getAttribute('aria-activedescendant')).toBe(ids[1]);
    // Enter picks: the name in the text, the list closed.
    key(box, 'Enter');
    await until(() => box.value === 'Thanks @Bob Reyes ', 'the mention');
    expect($('[role="listbox"]')).toBeNull();
    expect(status.textContent).toBe('');
    // Tab picks too; Escape closes without picking.
    type(box, `${box.value}and @Car`);
    await until(() => options().length === 1, 'Carol');
    key(box, 'Tab');
    await until(() => box.value === 'Thanks @Bob Reyes and @Carol Lima ', 'the second mention');
    type(box, `${box.value}cc @Be`);
    await until(() => !!$('[role="listbox"]'), 'the list again');
    key(box, 'Escape');
    expect($('[role="listbox"]')).toBeNull();
    expect(box.getAttribute('aria-activedescendant')).toBeNull();
    expect(box.value).toBe('Thanks @Bob Reyes and @Carol Lima cc @Be');
    // Posted with the picks still in its text, by id; the typed "@Be" picks nobody.
    act(() => $<HTMLFormElement>('[data-slot="issue-comment-form"]')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'POST'), 'the post');
    expect(calls.find((call) => call.method === 'POST')!.body).toEqual({
        body: 'Thanks @Bob Reyes and @Carol Lima cc @Be',
        mentions: [
            { userId: 'bob', label: 'Bob Reyes' },
            { userId: 'carol', label: 'Carol Lima' },
        ],
    });
});

it('sends no mentions for a pick taken out of the text, and none for typed names', async () => {
    render();
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Add a comment"]')!;
    act(() => box.focus());
    type(box, '@Bo');
    await until(() => !!$('[role="listbox"]'), 'the list');
    key(box, 'Enter');
    await until(() => box.value === '@Bob Reyes ', 'the mention');
    type(box, 'never mind, @Bob');
    act(() => $<HTMLFormElement>('[data-slot="issue-comment-form"]')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'POST'), 'the post');
    expect(calls.find((call) => call.method === 'POST')!.body).toEqual({ body: 'never mind, @Bob' });
});

it('picks members in an edit too, sending only the new picks', async () => {
    detail = detailWith([{ body: 'Ping @Bob Reyes', mentions: [{ userId: 'bob', label: 'Bob Reyes' }] }]);
    render();
    await until(() => !!$('[data-slot="issue-comment"] button'), 'the comment');
    act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!.click());
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    act(() => box.focus());
    type(box, 'Ping @Bob Reyes and @Ca');
    await until(() => !!$('[role="listbox"]'), 'the list');
    key(box, 'Enter');
    await until(() => box.value === 'Ping @Bob Reyes and @Carol Lima ', 'the mention');
    act(() => box.closest('form')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'PATCH'), 'the save');
    expect(calls.find((call) => call.method === 'PATCH')!.body).toEqual({
        body: 'Ping @Bob Reyes and @Carol Lima',
        mentions: [{ userId: 'carol', label: 'Carol Lima' }],
    });
});

it('shows a saved mention as a chip with the member’s name now, and text that only looks like one as text', async () => {
    detail = detailWith([
        {
            body: 'Thanks @Bob Reyes; `@Bob Reyes` in code, mail ops@Bob Reyes, and @Carol Lima typed.',
            mentions: [{ userId: 'bob', label: 'Bob Reyes' }],
        },
    ]);
    detail.users.bob = 'Robert Reyes';
    render();
    await until(() => !!$('[data-slot="issue-mention"]'), 'the chip');
    const chips = [...document.querySelectorAll('[data-slot="issue-mention"]')];
    expect(chips).toHaveLength(1);
    expect(chips[0]!.getAttribute('data-user')).toBe('bob');
    // Its name as the board knows it now: a rename since shows.
    expect(chips[0]!.textContent).toBe('Robert Reyes');
    // Not a link: a member has no page to open.
    expect(chips[0]!.closest('a')).toBeNull();
    expect($('[data-slot="issue-comment"] code')!.textContent).toBe('@Bob Reyes');
    expect($('[data-slot="issue-comment"]')!.textContent).toContain('@Carol Lima typed');
});

it('marks only whole mentions, the longest name first', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text="@Ana Lima and @Ana, but not @Anabel"
                mentions={[
                    { userId: 'ana', label: 'Ana' },
                    { userId: 'ana-lima', label: 'Ana Lima' },
                ]}
                names={{ ana: 'Ana', 'ana-lima': 'Ana Lima' }}
            />,
        ),
    );
    expect(
        [...document.querySelectorAll('[data-slot="issue-mention"]')].map((chip) => chip.getAttribute('data-user')),
    ).toEqual(['ana-lima', 'ana']);
    expect(document.body.textContent).toContain('@Anabel');
});

it('passes axe with the list open and with a chip', async () => {
    detail = detailWith([{ body: 'Ping @Bob Reyes', mentions: [{ userId: 'bob', label: 'Bob Reyes' }] }]);
    render();
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Add a comment"]')!;
    act(() => box.focus());
    type(box, '@B');
    await until(() => !!$('[role="listbox"]'), 'the list');
    const result = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((violation) => violation.id)).toEqual([]);
});

// ── Sol's first review (PR #417) ──────────────────────────────────────────

it('gives two members with one name their own chips, in the order mentioned, and lets a longer name win', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text="@Bob first, @Bob second, and @Bob Reyes"
                mentions={[
                    { userId: 'bob-2', label: 'Bob' },
                    { userId: 'bob', label: 'Bob' },
                ]}
                names={{ bob: 'Bob', 'bob-2': 'Bob' }}
                others={['Bob Reyes']}
            />,
        ),
    );
    expect(
        [...document.querySelectorAll('[data-slot="issue-mention"]')].map((chip) => chip.getAttribute('data-user')),
    ).toEqual(['bob-2', 'bob']);
    expect(document.body.textContent).toContain('@Bob Reyes');
});

it('chips a name with an issue key in it', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text="Ask @Ops CB-12 team"
                issueChips
                mentions={[{ userId: 'ops', label: 'Ops CB-12 team' }]}
                names={{ ops: 'Ops CB-12 team' }}
            />,
        ),
    );
    expect($('[data-slot="issue-mention"]')?.getAttribute('data-user')).toBe('ops');
});

it('stops offering members at the limit, says why, and never sends more than the server takes', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
        userId: `m${i}`,
        name: `Member ${String.fromCharCode(65 + i)}`,
    }));
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path: url.pathname, body });
        const answer = url.pathname === '/api/issues/people' ? { people: many } : { id: 'new', ...body };
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render();
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Add a comment"]')!;
    act(() => box.focus());
    for (const person of many.slice(0, 20)) {
        type(box, `${box.value}@${person.name}`);
        await until(() => options().length === 1, person.name);
        key(box, 'Enter');
        await until(() => box.value.endsWith(`@${person.name} `), `${person.name} picked`);
    }
    type(box, `${box.value}@Member`);
    await until(() => !!$('[data-slot="people-mentions-limit"]'), 'the limit');
    expect($('[role="listbox"]')).toBeNull();
    expect($('[data-slot="people-mentions-limit"]')!.textContent).toBe(
        'You can mention up to 20 members in a comment.',
    );
    expect($('[data-slot="people-mentions-status"]')!.textContent).toBe(
        'You can mention up to 20 members in a comment.',
    );
    act(() => $<HTMLFormElement>('[data-slot="issue-comment-form"]')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'POST'), 'the post');
    expect((calls.find((call) => call.method === 'POST')!.body as { mentions: unknown[] }).mentions).toHaveLength(20);
});

it('chips a name with Markdown in it as its words, and leaves code as written', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text={'Ask @Bob *QA* and *really* soon; `@Bob *QA*` stays code'}
                mentions={[{ userId: 'qa', label: 'Bob *QA*' }]}
                names={{ qa: 'Bob *QA*' }}
            />,
        ),
    );
    const chips = [...document.querySelectorAll('[data-slot="issue-mention"]')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['Bob *QA*']);
    expect($('em')!.textContent).toBe('really');
    expect($('code')!.textContent).toBe('@Bob *QA*');
});

// ── Sol's second review (PR #417) ─────────────────────────────────────────

const chipIds = () =>
    [...document.querySelectorAll('[data-slot="issue-mention"]')].map((chip) => chip.getAttribute('data-user'));

it('lets a longer name with Markdown in it win its @ over a shorter mention', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text="@Bob *QA*, then @Bob"
                mentions={[{ userId: 'bob', label: 'Bob' }]}
                names={{ bob: 'Bob' }}
                others={['Bob *QA*']}
            />,
        ),
    );
    expect(chipIds()).toEqual(['bob']);
    expect(document.body.textContent).toContain('@Bob QA, then');
});

it('chips a name with backticks in it, and leaves code blocks exactly as written', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text={'Ask @Bob `QA` now\n\n    @Bob `QA` and @Ana *Ops*\n'}
                mentions={[
                    { userId: 'qa', label: 'Bob `QA`' },
                    { userId: 'ops', label: 'Ana *Ops*' },
                ]}
                names={{ qa: 'Bob `QA`', ops: 'Ana *Ops*' }}
            />,
        ),
    );
    expect(chipIds()).toEqual(['qa']);
    expect($('pre code')!.textContent).toBe('@Bob `QA` and @Ana *Ops*\n');
});

it('chips every @ of a name one member has, and shares a name’s @s in order', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text="@Bob, thanks @Bob; @Ana, @Ana and @Ana"
                mentions={[
                    { userId: 'bob', label: 'Bob' },
                    { userId: 'ana-1', label: 'Ana' },
                    { userId: 'ana-2', label: 'Ana' },
                ]}
                names={{ bob: 'Robert', 'ana-1': 'Ana', 'ana-2': 'Ana' }}
            />,
        ),
    );
    expect(chipIds()).toEqual(['bob', 'bob', 'ana-1', 'ana-2']);
    expect(document.body.textContent).not.toContain('@Bob');
});

it('counts a stored member picked again once toward the limit', async () => {
    const stored = Array.from({ length: 19 }, (_, i) => ({
        userId: `m${i}`,
        label: `Member ${String.fromCharCode(65 + i)}`,
    }));
    const many = [...stored.map((one) => ({ userId: one.userId, name: one.label })), { userId: 'zed', name: 'Zed' }];
    detail = detailWith([{ body: stored.map((one) => `@${one.label}`).join(' '), mentions: stored }]);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path: url.pathname, body });
        const answer =
            url.pathname === '/api/issues/people'
                ? { people: many }
                : method === 'GET'
                  ? detail
                  : { id: 'c0', ...body };
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render();
    await until(() => !!$('[data-slot="issue-comment"] button'), 'the comment');
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!.click());
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    act(() => box.focus());
    type(box, `${box.value} @Member A`);
    await until(() => options().length === 1, 'Member A again');
    key(box, 'Enter');
    await until(() => box.value.endsWith('@Member A '), 'Member A picked');
    type(box, `${box.value}@Ze`);
    await until(() => options().length === 1, 'Zed offered');
    key(box, 'Enter');
    await until(() => box.value.endsWith('@Zed '), 'Zed picked');
    act(() => box.closest('form')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'PATCH'), 'the save');
    expect(
        (calls.find((call) => call.method === 'PATCH')!.body as { mentions: { userId: string }[] }).mentions.map(
            (m) => m.userId,
        ),
    ).toEqual(['m0', 'zed']);
});

// ── Sol's third review (PR #417) ──────────────────────────────────────────

it('chips a mention beside Markdown escapes and character references', () => {
    for (const text of [
        'Thanks &amp; @Bob!',
        'Thanks \\* @Bob!',
        '@Bob &amp; thanks',
        '@Bob\\!',
        '> quoted\n> and @Bob',
    ]) {
        act(() =>
            root.render(
                <IssueMarkdown
                    key={text}
                    text={text}
                    mentions={[{ userId: 'bob', label: 'Bob' }]}
                    names={{ bob: 'Robert' }}
                />,
            ),
        );
        expect(chipIds(), text).toEqual(['bob']);
        expect(document.body.textContent, text).not.toContain('@Bob');
    }
    expect(document.body.textContent).toContain('and Robert');
});

it('replaces a same-name stored mention with a pick without counting both toward the limit', async () => {
    const stored = [
        { userId: 'bob-a', label: 'Bob' },
        ...Array.from({ length: 19 }, (_, i) => ({ userId: `m${i}`, label: `Member ${String.fromCharCode(65 + i)}` })),
    ];
    const many = [...stored.map((one) => ({ userId: one.userId, name: one.label })), { userId: 'bob-b', name: 'Bob' }];
    detail = detailWith([{ body: stored.map((one) => `@${one.label}`).join(' '), mentions: stored }]);
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path: url.pathname, body });
        const answer =
            url.pathname === '/api/issues/people'
                ? { people: many }
                : method === 'GET'
                  ? detail
                  : { id: 'c0', ...body };
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render();
    await until(() => !!$('[data-slot="issue-comment"] button'), 'the comment');
    await until(() => calls.some((call) => call.path === '/api/issues/people'), 'the members');
    act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!.click());
    const box = $<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]')!;
    act(() => box.focus());
    // Bob A's `@Bob` taken out, and the other Bob picked in its place.
    type(box, `${box.value.replace('@Bob ', '')} @Bo`);
    await until(() => options().length === 2, 'both Bobs');
    key(box, 'ArrowDown');
    key(box, 'Enter');
    await until(() => box.value.endsWith('@Bob '), 'Bob B picked');
    act(() => box.closest('form')!.requestSubmit());
    await until(() => calls.some((call) => call.method === 'PATCH'), 'the save');
    expect(
        (calls.find((call) => call.method === 'PATCH')!.body as { mentions: { userId: string }[] }).mentions,
    ).toEqual([{ userId: 'bob-b', label: 'Bob' }]);
});

it('chips a mention in a quote whose continued line has an escape', () => {
    act(() =>
        root.render(
            <IssueMarkdown
                text={'> quoted\n> \\> @Bob\n>   and \\* @Bob'}
                mentions={[{ userId: 'bob', label: 'Bob' }]}
                names={{ bob: 'Robert' }}
            />,
        ),
    );
    expect(chipIds()).toEqual(['bob', 'bob']);
    expect(document.body.textContent).toContain('> Robert');
});
