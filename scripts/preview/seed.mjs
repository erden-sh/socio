// Demo content for a new preview, made through the API as its owner, so a
// reviewer doesn't land on empty screens: two Spaces with a few pages, and
// a room with the workspace's company socio. Nothing here calls a model.

// The preview runs the branch's code, so its answers are untrusted: every
// call has a time limit, follows no redirect (the password and cookie go to
// the preview's port and nowhere else), and reads at most 4 MB.
const LIMITS = { redirect: 'error' };
const timeout = () => AbortSignal.timeout(30_000);
const MAX_BODY = 4 * 1024 * 1024;

/** The JSON body of an answer, or {} when it isn't JSON or is over MAX_BODY. */
export async function readJson(reply, max = MAX_BODY) {
    if (!reply.body) {
        return {};
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of reply.body) {
        size += chunk.length;
        if (size > max) {
            await reply.body.cancel().catch(() => {});
            return {};
        }
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        return {};
    }
}

/** Signs in with Better Auth and returns a JSON caller for /api. */
export async function signIn(base, origin, { email, password }) {
    const response = await fetch(`${base}/api/auth/sign-in/email`, {
        ...LIMITS,
        signal: timeout(),
        method: 'POST',
        // Better Auth checks the Origin a browser would send: one of APP_ORIGIN's.
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ email, password }),
    });
    if (!response.ok) {
        throw new Error(`The preview's owner could not sign in (${response.status}).`);
    }
    const cookie = response.headers
        .getSetCookie()
        .find((header) => /^(__Host-|__Secure-)?(cb_session|cb\.session_token)=/.test(header))
        ?.split(';')[0];
    if (!cookie) {
        throw new Error('Sign-in answered without a session cookie.');
    }
    return async (path, method = 'GET', body) => {
        const reply = await fetch(`${base}/api${path}`, {
            ...LIMITS,
            signal: timeout(),
            method,
            headers: {
                cookie,
                Origin: origin,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const data = await readJson(reply);
        if (!reply.ok) {
            const why = typeof data.error === 'string' ? data.error.slice(0, 200) : '';
            throw new Error(`${method} ${path}: ${reply.status} ${why}`.trim());
        }
        return data;
    };
}

const SPACES = [
    {
        name: 'Product',
        description: 'Plans, specs and decisions for what we ship.',
        pages: [
            {
                title: 'Roadmap',
                content:
                    '# Roadmap\n\n## Now\n\n- Faster sign-in on phones\n- Rooms for small teams\n\n## Next\n\n- Offline pages\n- Better search across Spaces\n',
                children: [
                    {
                        title: 'Rooms for small teams',
                        content:
                            '# Rooms for small teams\n\nA room is a shared chat with a company socio. This spec covers invites, limits and pinned notes.\n\n## Open questions\n\n- Who can add a socio to a room?\n- How long do invites last?\n',
                    },
                ],
            },
            {
                title: 'Decision log',
                content:
                    '# Decision log\n\n| Date | Decision | Why |\n| --- | --- | --- |\n| Week 1 | Ship rooms behind a setting | Admins choose when |\n| Week 2 | Keep pages in Markdown | Easy to diff and export |\n',
            },
        ],
    },
    {
        name: 'Field notes',
        description: 'Customer calls and what we heard.',
        pages: [
            {
                title: 'Call with a design studio',
                content:
                    '# Call with a design studio\n\n- Team of 6, mostly on phones\n- Wants one place for client feedback\n- Asked about sharing a page with a client\n\n**Follow-up:** send the rooms preview.\n',
            },
            {
                title: 'Interview checklist',
                content:
                    '# Interview checklist\n\n- [ ] Ask how they track decisions today\n- [ ] Ask what they would stop using\n- [ ] Note the words they use for "space" and "room"\n',
            },
        ],
    },
];

const ROOM = 'Launch planning';

/**
 * Seeds the workspace. Returns what it made (counts and the room), and
 * skips the room, saying so, when Rooms are off or there is no company
 * socio to lead it.
 */
export async function seed(call, log = () => {}) {
    const made = { spaces: 0, pages: 0, room: undefined };
    for (const space of SPACES) {
        const created = await call('/spaces', 'POST', { name: space.name, description: space.description });
        made.spaces++;
        const spaceId = created.id ?? created.space?.id;
        // Ids come from the preview (the branch's code): only ever used inside its own URL path.
        if (!spaceId) {
            throw new Error(`Creating the Space "${space.name}" answered without an id.`);
        }
        const addPages = async (pages, parentId) => {
            for (const page of pages) {
                const added = await call(`/spaces/${encodeURIComponent(spaceId)}/pages`, 'POST', {
                    title: page.title,
                    content: page.content,
                    parentId,
                });
                made.pages++;
                if (page.children) {
                    await addPages(page.children, added.id ?? added.page?.id ?? null);
                }
            }
        };
        await addPages(space.pages, null);
    }
    const workspace = await call('/workspace');
    const socio = (workspace.dots ?? []).find((dot) => !dot.ownerId && !dot.archivedAt);
    if (!socio) {
        log('No company socio to lead a room: skipped the room.');
        return made;
    }
    try {
        const room = await call('/rooms', 'POST', { dotId: socio.id, title: ROOM });
        made.room = room.title ?? ROOM;
    } catch (error) {
        log(`Skipped the room: ${error instanceof Error ? error.message : String(error)}`);
    }
    return made;
}
