import { Hono, type Context, type MiddlewareHandler } from 'hono';

import { requireFlag } from '@socio/foundation/flags/guard';
import type { AppEnv } from '@socio/foundation/http/app-env';
import { errorBody, errorParamsOf } from '@socio/foundation/http/error-body';
import { requireAdmin } from '@socio/foundation/http/guards';
import type { CodingHarnessView, CodingSandboxList, CodingSessionView } from '@socio/shared/coding/coding-sessions';
import { isAdmin } from '@socio/shared/roles';

import { CodingAccountError } from './accounts.js';
import { ClaudeAccountError } from './claude-accounts.js';
import type { CodingParts } from './parts.js';
import { CodingRefusal, type CodingSessions } from './sessions.js';
import { SandboxSettingsError } from './settings.js';
import { SubscriptionNetworkError } from './subscription.js';

/** What the routes read: the service (reached on each request), the flags and the audit. */
export interface SessionRoutesParts {
    readonly sessions: () => CodingSessions;
    readonly flags: CodingParts['flags'];
    readonly actors: Pick<CodingParts['actors'], 'audit'>;
}

/**
 * The routes over a coding sessions service, mounted under `/gateway`.
 *
 * A person's own coding sessions (CB-239), for the session card in the
 * chat: `GET /api/gateway/sessions` (`?thread=` for one conversation's)
 * and `GET /api/gateway/sessions/:id`.
 * Only the session's own person sees it; anyone else, an admin included,
 * gets the same 404 as for a session that doesn't exist. 404 while the
 * flag `coding-sessions` is off for them. Outside the gateways'
 * `/coding/*`, whose guards are for admins.
 *
 * The Computer panel's list: `GET /api/gateway/sandboxes?socio=` and
 * `POST /api/gateway/sandboxes/:id/stop` (below).
 *
 * Settings → Coding → Sandboxes (`GET`/`PUT /api/gateway/sandbox`): the
 * registries and the workspace retention over their environment defaults,
 * for admins only, 404 while the flag is off for them (as the gateways'
 * Coding settings are).
 *
 * Settings → Coding → Coding agents (`GET /api/gateway/harnesses`, CB-326):
 * the harnesses this build has, each with its route, whether
 * `CODING_HARNESSES_DISABLED` turned it off, and its terms record. Read
 * only, for admins, behind the same flag.
 *
 * A person's network for their subscription sandboxes (dark;
 * `GET`/`PUT /api/gateway/subscription-network/:personId`): closed by
 * default, for admins only, behind the same flag.
 */
export function sessionRoutes(parts: SessionRoutesParts) {
    const app = new Hono<AppEnv>();
    const gate = requireFlag(parts.flags, 'coding-sessions');
    app.use('/sessions', gate);
    app.use('/sessions/*', gate);
    app.use('/sandboxes', gate);
    app.use('/sandboxes/*', gate);
    app.use('/sandbox', gate);
    app.use('/sandbox', requireAdmin);
    app.use('/subscription-network/*', gate);
    app.use('/subscription-network/*', requireAdmin);
    // Dark like the sessions themselves: nothing answers while
    // CODING_CLAUDE_SUBSCRIPTION is off.
    const subscriptionOff = () =>
        errorBody('Coding on a person’s own Claude subscription isn’t turned on here.', 'coding.subscription_off');
    app.get('/subscription-network/:personId', (c) =>
        parts.sessions().subscriptionOn
            ? c.json(parts.sessions().subscriptionNetwork.view(c.req.param('personId')))
            : c.json(subscriptionOff(), 404),
    );
    app.put('/subscription-network/:personId', async (c) => {
        if (!parts.sessions().subscriptionOn) {
            return c.json(subscriptionOff(), 404);
        }
        const body: unknown = await c.req.json().catch(() => null);
        try {
            return c.json(
                await parts.sessions().subscriptionNetwork.save(c.req.param('personId'), body, c.get('user').id),
            );
        } catch (error) {
            if (error instanceof SubscriptionNetworkError) {
                return c.json(errorBody(error.message, error.code, errorParamsOf(error)), 400);
            }
            throw error;
        }
    });
    app.use('/harnesses', gate);
    app.use('/harnesses', requireAdmin);
    app.get('/harnesses', (c) =>
        c.json<{ harnesses: CodingHarnessView[] }>({ harnesses: parts.sessions().harnessViews() }),
    );
    app.get('/sandbox', (c) => c.json(parts.sessions().settings.view()));
    app.put('/sandbox', async (c) => {
        const body: unknown = await c.req.json().catch(() => null);
        try {
            return c.json(await parts.sessions().settings.save(body, c.get('user').id));
        } catch (error) {
            if (error instanceof SandboxSettingsError) {
                return c.json(errorBody(error.message, error.code, errorParamsOf(error)), 400);
            }
            throw error;
        }
    });
    // The Computer panel's coding list: `GET /api/gateway/
    // sandboxes?socio=` (the viewer's own on that socio; an admin's view
    // has everyone's) and `POST /api/gateway/sandboxes/:id/stop` (the same
    // end as `coding_stop`). Anyone else's session is the 404 of one that
    // doesn't exist.
    app.get('/sandboxes', (c) => {
        const user = c.get('user');
        const socio = c.req.query('socio') ?? '';
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(socio)) {
            return c.json({ error: 'Name a socio.', code: 'coding.socio_missing' }, 400);
        }
        return c.json<CodingSandboxList>(parts.sessions().sandboxList({ id: user.id, admin: isAdmin(user) }, socio));
    });
    app.post('/sandboxes/:id/stop', async (c) => {
        const user = c.get('user');
        const stopped = await parts.sessions().stopFromPanel({ id: user.id, admin: isAdmin(user) }, c.req.param('id'));
        if (!stopped) {
            return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
        }
        return c.json(stopped);
    });
    app.get('/sessions', async (c) => {
        const service = parts.sessions();
        // One conversation's, when asked (the chat's card while a tool runs).
        const thread = c.req.query('thread');
        const sessions: CodingSessionView[] = await Promise.all(
            service.sessions
                .ofPerson(c.get('user').id, 20)
                .filter((session) => !thread || session.threadId === thread)
                .map((session) => service.cardView(session)),
        );
        return c.json({ sessions });
    });
    app.get('/sessions/:id', async (c) => {
        const service = parts.sessions();
        const session = service.sessions.get(c.req.param('id'));
        if (!session || session.personId !== c.get('user').id) {
            return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
        }
        return c.json(await service.cardView(session));
    });
    // The live transcript (CB-326 step 4): a session's thread events, paged by
    // `?after` (exclusive ordinal; the first page is `after=0`). The person's
    // own session only; anyone else reads 404.
    app.get('/sessions/:id/events', async (c) => {
        const service = parts.sessions();
        const user = c.get('user');
        const after = Math.max(0, Number.parseInt(c.req.query('after') ?? '0', 10) || 0);
        const limit = Math.max(1, Number.parseInt(c.req.query('limit') ?? '100', 10) || 100);
        const page = await service.eventsPage({ id: user.id, admin: isAdmin(user) }, c.req.param('id'), after, limit);
        if (!page) {
            return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
        }
        return c.json(page);
    });
    // The host controls (CB-326 step 4): interrupt the running turn, steer
    // it, roll back to a checkpoint (a turn), or fork from one. The person's
    // own session only; anyone else reads 404. Resume is a new prompt
    // (coding_prompt); stop is coding_stop / the sandbox stop route.
    app.post('/sessions/:id/control', async (c) => {
        const service = parts.sessions();
        const user = c.get('user');
        const body = (await c.req.json().catch(() => null)) as {
            op?: string;
            message?: string;
            beforeTurnId?: string;
            lastTurnId?: string;
        } | null;
        const op = body?.op ?? '';
        if (op !== 'interrupt' && op !== 'steer' && op !== 'rollback' && op !== 'fork') {
            return c.json({ error: 'Unknown control.', code: 'coding.control_unknown' }, 400);
        }
        try {
            const outcome = await service.hostControl(
                { id: user.id, admin: isAdmin(user) },
                c.req.param('id'),
                op,
                body,
            );
            if (!outcome) {
                return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
            }
            return c.json(outcome);
        } catch (error) {
            if (error instanceof CodingRefusal) {
                // A refusal without its own code (most are socios' tool results): the generic one.
                return c.json(
                    errorBody(error.message, error.code ?? 'coding.control_refused', errorParamsOf(error)),
                    409,
                );
            }
            throw error;
        }
    });
    // The gateway exchange log viewer (CB-326 step 5): a session's logged model
    // exchanges, paged by `?after` (exclusive `requestAt`). The session's own
    // person (the holder) or an admin. An admin read is audited (the same
    // pattern as the logged view of private artifacts); the person's own read
    // is not. Metadata + hashes only — bodies are the object store's job (the
    // IaC handoff).
    app.get('/sessions/:id/exchanges', (c) => {
        const service = parts.sessions();
        const user = c.get('user');
        const admin = isAdmin(user);
        const after = Math.max(0, Number.parseInt(c.req.query('after') ?? '0', 10) || 0);
        const limit = Math.max(1, Number.parseInt(c.req.query('limit') ?? '100', 10) || 100);
        const page = service.exchangesPage({ id: user.id, admin }, c.req.param('id'), after, limit);
        if (!page) {
            return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
        }
        if (admin) {
            auditAdminExchangeRead(parts.actors, user.id, c.req.param('id'), 'view');
        }
        return c.json(page);
    });
    // The exchange log export (CB-326 step 5): a session's exchanges as JSON
    // Lines (one metadata record per exchange), downloaded. The holder's or
    // an admin's only; an admin export is audited. Socios never read logs.
    app.get('/sessions/:id/exchanges/export', (c) => {
        const service = parts.sessions();
        const user = c.get('user');
        const admin = isAdmin(user);
        const lines = service.exchangesExport({ id: user.id, admin }, c.req.param('id'));
        if (lines === undefined) {
            return c.json({ error: 'No such session.', code: 'coding.session_not_found' }, 404);
        }
        if (admin) {
            auditAdminExchangeRead(parts.actors, user.id, c.req.param('id'), 'export');
        }
        return c.body(lines, 200, {
            'content-type': 'application/x-ndjson; charset=utf-8',
            'content-disposition': `attachment; filename="coding-exchanges-${c.req.param('id')}.jsonl"`,
        });
    });
    return app;
}

/**
 * Audits an admin's read of a session's exchange log (CB-326 step 5, the same
 * pattern as the logged view of private artifacts): one `actor_audit` row
 * naming the admin and the session, so the admin's access is itself logged. The
 * person's own read is not audited.
 */
function auditAdminExchangeRead(
    actors: SessionRoutesParts['actors'],
    adminId: string,
    sessionId: string,
    kind: 'view' | 'export',
) {
    actors.audit.recordSoon({
        at: Date.now(),
        correlationId: `coding-exchange-${kind}-${sessionId}-${Date.now()}`,
        phase: 'context',
        actorBy: adminId,
        action: `coding.exchange.${kind}`,
        resourceKind: 'coding',
        resourceId: sessionId,
        detail: kind,
    });
}

/**
 * A person's own Claude accounts for subscription sessions (dark;
 * docs/CODING-CLAUDE-ACCOUNTS.md), mounted under `/api/coding`:
 * `/claude-accounts`, its sign-in and its status check. Each person sees
 * and changes only their own: anyone else's account, an admin's view
 * included, is the 404 of one that doesn't exist. 404 while the flag
 * `coding-sessions` is off for them, and 404 `coding.subscription_off`
 * while `CODING_CLAUDE_SUBSCRIPTION` is off.
 */
export function claudeAccountRoutes(parts: SessionRoutesParts) {
    const app = new Hono<AppEnv>();
    const gate = requireFlag(parts.flags, 'coding-sessions');
    app.use('/claude-accounts', signedIn, gate, subscriptionOn(parts));
    app.use('/claude-accounts/*', signedIn, gate, subscriptionOn(parts));
    const accounts = () => parts.sessions().claudeAccounts;
    const refused = (c: Context<AppEnv>, error: unknown) => {
        if (error instanceof ClaudeAccountError) {
            return c.json(errorBody(error.message, error.code, errorParamsOf(error)), error.status);
        }
        throw error;
    };
    const body = (c: Context<AppEnv>) => c.req.json().catch(() => null) as Promise<unknown>;
    app.get('/claude-accounts', (c) => c.json({ accounts: accounts().list(c.get('user').id) }));
    app.post('/claude-accounts', async (c) => {
        try {
            return c.json(await accounts().create(c.get('user').id, await body(c)), 201);
        } catch (error) {
            return refused(c, error);
        }
    });
    app.patch('/claude-accounts/:id', async (c) => {
        try {
            return c.json(await accounts().rename(c.get('user').id, c.req.param('id'), await body(c)));
        } catch (error) {
            return refused(c, error);
        }
    });
    app.delete('/claude-accounts/:id', async (c) => {
        try {
            return c.json(await accounts().remove(c.get('user').id, c.req.param('id')));
        } catch (error) {
            return refused(c, error);
        }
    });
    app.post('/claude-accounts/:id/check', async (c) => {
        try {
            return c.json(await accounts().check(c.get('user').id, c.req.param('id')));
        } catch (error) {
            return refused(c, error);
        }
    });
    app.post('/claude-accounts/:id/sign-in', async (c) => {
        try {
            const { attemptId } = await accounts().startSignIn(c.get('user').id, c.req.param('id'));
            return c.json({ attemptId }, 202);
        } catch (error) {
            return refused(c, error);
        }
    });
    app.get('/claude-accounts/:id/sign-in/:attemptId', async (c) => {
        try {
            return c.json(await accounts().signInView(c.get('user').id, c.req.param('id'), c.req.param('attemptId')));
        } catch (error) {
            return refused(c, error);
        }
    });
    app.post('/claude-accounts/:id/sign-in/:attemptId/code', async (c) => {
        try {
            return c.json(
                await accounts().submitCode(
                    c.get('user').id,
                    c.req.param('id'),
                    c.req.param('attemptId'),
                    await body(c),
                ),
                202,
            );
        } catch (error) {
            return refused(c, error);
        }
    });
    app.delete('/claude-accounts/:id/sign-in/:attemptId', async (c) => {
        try {
            return c.json(await accounts().cancelSignIn(c.get('user').id, c.req.param('id'), c.req.param('attemptId')));
        } catch (error) {
            return refused(c, error);
        }
    });
    codingAccountRoutes(app, parts);
    return app;
}

/**
 * A person's coding accounts of every provider in one list
 * (`/api/coding/accounts`, memos/CODEX-ACCOUNTS-DESIGN.md rev. 2): Claude
 * accounts (`provider: 'claude'`, as `/claude-accounts` has them, which
 * stay as they are) and Codex accounts (`provider: 'codex'`, id
 * `codex:<connection>`: the person's ChatGPT connections). The same
 * callers as `/claude-accounts`: the person's own session, or a service
 * plugin with its identity and their person-direct `x-cb-obo`. Each sees
 * only their own: anyone else's account is the 404 of one that doesn't
 * exist. 404 while the flag `coding-sessions` is off for them, and while
 * neither provider is on (the code names the switch); a provider's own
 * routes answer its switch's 404.
 */
function codingAccountRoutes(app: Hono<AppEnv>, parts: SessionRoutesParts) {
    const gate = requireFlag(parts.flags, 'coding-sessions');
    const someOn: MiddlewareHandler<AppEnv> = async (c, next) => {
        const off = await parts.sessions().accounts.allOff();
        if (off) {
            return c.json(errorBody(off.message, off.code), off.status);
        }
        await next();
    };
    app.use('/accounts', signedIn, gate, someOn);
    app.use('/accounts/*', signedIn, gate, someOn);
    const accounts = () => parts.sessions().accounts;
    const body = (c: Context<AppEnv>) => c.req.json().catch(() => null) as Promise<unknown>;
    const answer = async (c: Context<AppEnv>, call: () => Promise<unknown>, status: 200 | 201 | 202 = 200) => {
        try {
            return c.json(await call(), status);
        } catch (error) {
            if (error instanceof CodingAccountError) {
                return c.json(errorBody(error.message, error.code, errorParamsOf(error)), error.status);
            }
            throw error;
        }
    };
    const who = (c: Context<AppEnv>) => c.get('user').id;
    app.get('/accounts', (c) => answer(c, async () => ({ accounts: await accounts().list(who(c)) })));
    app.post('/accounts', async (c) => answer(c, async () => accounts().create(who(c), await body(c)), 201));
    app.get('/accounts/:id', (c) => answer(c, () => accounts().get(who(c), c.req.param('id'))));
    app.patch('/accounts/:id', async (c) =>
        answer(c, async () => accounts().rename(who(c), c.req.param('id'), await body(c))),
    );
    app.delete('/accounts/:id', (c) => answer(c, () => accounts().remove(who(c), c.req.param('id'))));
    app.post('/accounts/:id/check', (c) => answer(c, () => accounts().check(who(c), c.req.param('id'))));
    app.post('/accounts/:id/usage', (c) => answer(c, () => accounts().usage(who(c), c.req.param('id'))));
    app.post('/accounts/:id/sign-in', (c) => answer(c, () => accounts().startSignIn(who(c), c.req.param('id')), 202));
    app.get('/accounts/:id/sign-in/:attemptId', (c) =>
        answer(c, () => accounts().signInView(who(c), c.req.param('id'), c.req.param('attemptId'))),
    );
    app.post('/accounts/:id/sign-in/:attemptId/code', async (c) =>
        answer(
            c,
            async () => accounts().submitCode(who(c), c.req.param('id'), c.req.param('attemptId'), await body(c)),
            202,
        ),
    );
    app.delete('/accounts/:id/sign-in/:attemptId', (c) =>
        answer(c, () => accounts().cancelSignIn(who(c), c.req.param('id'), c.req.param('attemptId'))),
    );
}

/** A person, not a data token or service key: accounts are a person's own. */
/**
 * A person: their own session, or a service plugin acting for them through
 * their plugin session (`mountPluginPersonCalls`). Never a data token or a
 * service key, which aren't a person.
 */
const signedIn: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!c.get('user') || c.get('dataToken') || c.get('serviceKey')) {
        return c.json(errorBody('Sign in to continue.', 'sign_in'), 401);
    }
    await next();
};

const subscriptionOn =
    (parts: SessionRoutesParts): MiddlewareHandler<AppEnv> =>
    async (c, next) => {
        if (!parts.sessions().subscriptionOn) {
            return c.json(
                errorBody(
                    'Coding on a person’s own Claude subscription isn’t turned on here.',
                    'coding.subscription_off',
                ),
                404,
            );
        }
        await next();
    };
