import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FetchRequestInit } from 'expo/fetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEACTIVATED_MESSAGE } from '@socio/shared/auth';
import {
    INSTALL_HEADER,
    socialCodeResendBodySchema,
    socialCodeVerifyBodySchema,
    socialRedeemBodySchema,
    socialStartBodySchema,
    type WorkspaceManifest,
} from '@socio/shared/device-sign-in';

import type { SignInFlowDeps } from '../src/data';
import {
    resendSocialEmailCode,
    signInWithSocial,
    type SocialCodePending,
    type ObtainToken,
    verifySocialEmailCode,
} from '../src/data/social-sign-in';
import {
    AUTH_SESSION_PATH,
    LOGOUT_PATH,
    SESSION_PATH,
    SOCIAL_CODE_RESEND_PATH,
    SOCIAL_CODE_VERIFY_PATH,
    SOCIAL_REDEEM_PATH,
} from '../src/net/sign-in';
import {
    methodOffLine,
    NEW_CODE_SENT,
    notLinkedLine,
    sendNewCodeLabel,
    SOCIAL_CODE_EXPIRED,
    socialCodeRefusal,
    socialCodeSentLine,
    socialCodeWrongLine,
    tooManyLine,
    unavailableLine,
} from '../src/net/social-copy';
import {
    SOCIAL_CODE_GROUPS,
    SOCIAL_START_PATH,
    socialCanResend,
    socialCodeOf,
    socialCodeToSubmit,
    socialEmailCodeOffered,
    socialResendSeconds,
} from '../src/net/social-sign-in';
import { testIdToken } from '../src/net/social-test-token';
import { cleanCode, codeBoxes, codeBoxesValue, codeBoxMetrics } from '../src/shell/code-boxes';

import { launch, phone, type Phone, sha256 } from './helpers/store';
import { en, says } from './helpers/words';
import {
    answer,
    cookieValue,
    fakeFetch,
    httpDate,
    ORIGIN,
    SESSION,
    sentHeaders,
    sessionSetCookie,
    T0,
} from './net/helpers';

// The emailed code for a Google or Apple sign-in (docs/specs/SOCIAL-SIGN-IN-EMAIL-CODE.md), under
// Node: the redeem's `emailCode` flag only for a server whose manifest has `methods.socialEmailCode`,
// the 202 challenge, the verify through `signInAndCommit` with the redeem's install id, each refusal
// worded and sorted (stay, wait, start over), the resend and its timer, and the 6-digit boxes. The
// challenge and the code are in no log or stored byte.

const USER_AGENT = 'Socio/0.1.0 (Android; Android 16)';
const SERVER_CLIENT_ID = '000000000000-web.apps.googleusercontent.test';
const MASKED = 'a•••@example.test';
const nodeBytes = (length: number) => new Uint8Array(randomBytes(length));

const manifest = (socialEmailCode?: boolean) =>
    ({
        id: 'ws_acme',
        methods: {
            password: true,
            passkey: false,
            sheet: false,
            signInCodes: null,
            addDevice: false,
            social: ['google', 'apple'],
            ...(socialEmailCode === undefined ? {} : { socialEmailCode }),
        },
        policy: { leaseDays: 30, wipeDays: 30 },
    }) as unknown as WorkspaceManifest;

/** An older server's redeem body: strict, without `emailCode`, so the flag is an unknown field. */
const olderRedeemSchema = socialRedeemBodySchema.omit({ emailCode: true }).strict();

interface Challenge {
    installId: string;
    code: string;
    tries: number;
    sends: number;
    dead: boolean;
}

/**
 * A workspace that answers as the server does for an unlinked Google or Apple account whose address
 * isn't the provider's to vouch for: with `emailCode` the redeem answers 202 and a challenge bound to
 * the install id; without it, `not_linked`. `older` refuses the flag as an older server's strict body
 * would. The verify takes the code (5 wrong kill it), the resend makes a new one (3 emails at most).
 */
function workspace(options: { older?: boolean } = {}) {
    const ada = { appUserId: 'u-ada', email: 'ada@example.test', name: 'Ada' };
    const sessions = new Map<string, typeof ada>();
    const challenges = new Map<string, Challenge>();
    const refuse: { verify: string | null; resend: string | null; retryAfter: string | null } = {
        verify: null,
        resend: null,
        retryAfter: null,
    };
    const STATUS: Record<string, number> = {
        code_invalid: 400,
        code_expired: 400,
        too_many: 429,
        method_off: 403,
        not_linked: 404,
        deactivated: 403,
        provider_unavailable: 503,
    };
    let issued = 0;
    let codes = 0;
    const json = (status: number, body: unknown, setCookie: string[] = [], headers: Record<string, string> = {}) =>
        answer(status, {
            date: httpDate(T0),
            headers: { 'content-type': 'application/json', ...headers },
            setCookie,
            body,
        });
    const refusal = (code: string) =>
        json(
            STATUS[code] ?? 400,
            { error: 'Server words, never shown.', code },
            [],
            code === 'too_many' && refuse.retryAfter !== null ? { 'retry-after': refuse.retryAfter } : {},
        );
    const newCode = () => String(123456 + codes++).padStart(6, '0');
    const signIn = () => {
        issued += 1;
        const token = `tok${issued}.c2ln`;
        sessions.set(token, ada);
        return json(200, { deviceId: `dev-${issued}` }, [sessionSetCookie(token)]);
    };
    const fetch = fakeFetch((url: string, init: FetchRequestInit) => {
        const path = new URL(url).pathname;
        const cookie = cookieValue(sentHeaders({ url, init }).cookie, SESSION);
        const signedIn = cookie === undefined ? undefined : sessions.get(cookie);
        const body = init.body === undefined ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
        if (path === SOCIAL_START_PATH) {
            const parsed = socialStartBodySchema.parse(body);
            return json(200, {
                nonce: randomBytes(32).toString('base64url'),
                expiresAt: new Date(T0 + 300_000).toISOString(),
                ...(parsed.provider === 'google' ? { serverClientId: SERVER_CLIENT_ID } : {}),
            });
        }
        if (path === SOCIAL_REDEEM_PATH) {
            const parsed = (options.older ? olderRedeemSchema : socialRedeemBodySchema).safeParse(body);
            if (!parsed.success) {
                return json(400, { error: 'Bad body.', code: 'VALIDATION_ERROR' });
            }
            if (!('emailCode' in parsed.data) || parsed.data.emailCode !== true) {
                return refusal('not_linked');
            }
            const challenge = randomBytes(32).toString('base64url');
            challenges.set(challenge, {
                installId: parsed.data.installId,
                code: newCode(),
                tries: 0,
                sends: 1,
                dead: false,
            });
            return json(202, {
                code: 'email_code_sent',
                challenge,
                provider: parsed.data.provider,
                email: MASKED,
                expiresAt: new Date(T0 + 600_000).toISOString(),
            });
        }
        if (path === SOCIAL_CODE_VERIFY_PATH) {
            const parsed = socialCodeVerifyBodySchema.parse(body);
            if (refuse.verify !== null) {
                return refusal(refuse.verify);
            }
            const entry = challenges.get(parsed.challenge);
            if (!entry || entry.dead || entry.installId !== parsed.installId) {
                return refusal('code_expired');
            }
            if (entry.code !== parsed.code) {
                entry.tries += 1;
                entry.dead = entry.tries >= 5;
                return refusal(entry.dead ? 'code_expired' : 'code_invalid');
            }
            entry.dead = true;
            return signIn();
        }
        if (path === SOCIAL_CODE_RESEND_PATH) {
            const parsed = socialCodeResendBodySchema.parse(body);
            if (refuse.resend !== null) {
                return refusal(refuse.resend);
            }
            const entry = challenges.get(parsed.challenge);
            if (!entry || entry.dead || entry.installId !== parsed.installId) {
                return refusal('code_expired');
            }
            if (entry.sends >= 3) {
                return refusal('too_many');
            }
            entry.sends += 1;
            entry.code = newCode();
            return json(200, { provider: 'google', email: MASKED, expiresAt: new Date(T0 + 900_000).toISOString() });
        }
        if (path === SESSION_PATH) {
            return json(200, {
                provider: 'betterauth',
                branding: { name: 'Acme', logo: '/favicon.svg' },
                user: signedIn === undefined ? null : { id: signedIn.appUserId, name: signedIn.name, role: 'member' },
            });
        }
        if (path === AUTH_SESSION_PATH) {
            return json(200, signedIn === undefined ? null : { session: {}, user: { email: signedIn.email } });
        }
        if (path === LOGOUT_PATH) {
            return json(200, { ok: true }, [sessionSetCookie('', 0)]);
        }
        return json(404, { error: 'Not found.' });
    });
    return { fetch, challenges, refuse };
}

let device: Phone;
let logs: Array<ReturnType<typeof vi.spyOn>>;
beforeEach(() => {
    device = phone(mkdtempSync(join(tmpdir(), 'socio-social-code-')));
    logs = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined),
    );
});
afterEach(() => {
    vi.restoreAllMocks();
    rmSync(device.root, { recursive: true, force: true });
});

/** Every byte the phone holds, and every log line. */
function everything(): string {
    const files = readdirSync(device.root, { recursive: true, encoding: 'utf8' })
        .map((path) => join(device.root, path))
        .filter((path) => statSync(path).isFile())
        .map((path) => readFileSync(path).toString('latin1'));
    return [...files, ...device.keychain.values(), JSON.stringify(logs.map((spy) => spy.mock.calls))].join('\n');
}

const deps = (store: SignInFlowDeps['store'], server: ReturnType<typeof workspace>, now = () => T0) => ({
    store,
    hash: sha256,
    sha256Hex: sha256,
    fetch: server.fetch,
    userAgent: USER_AGENT,
    now,
    randomBytes: nodeBytes,
});

const testAccount =
    (account: string): ObtainToken =>
    async (request) => ({
        kind: 'token',
        idToken: testIdToken({ variant: 'development', provider: request.provider, account, nonce: request.nonce }),
    });

const request = (given: WorkspaceManifest | null) => ({
    origin: ORIGIN,
    provider: 'google' as const,
    logo: null,
    manifest: given,
    platform: 'android' as const,
    label: 'Socio app on Android',
    variant: 'development' as const,
    obtain: testAccount('ada'),
});

const redeemBodies = (server: ReturnType<typeof workspace>) =>
    server.fetch.calls
        .filter((call) => call.url.endsWith(SOCIAL_REDEEM_PATH))
        .map((call) => JSON.parse(String(call.init.body)) as Record<string, unknown>);

const installHeader = (call: { url: string; init: FetchRequestInit } | undefined) =>
    sentHeaders(call)[INSTALL_HEADER.toLowerCase()] ?? sentHeaders(call)[INSTALL_HEADER];

async function codeSent(server: ReturnType<typeof workspace>, now?: () => number) {
    const { store } = await launch(device, { now: () => T0 });
    const outcome = await signInWithSocial(request(manifest(true)), deps(store, server, now));
    if (outcome.kind !== 'email-code') {
        throw new Error(`expected email-code, got ${outcome.kind}`);
    }
    return { store, pending: outcome.pending };
}

describe('the capability gates the flag', () => {
    it('is the manifest’s socialEmailCode, false when missing', () => {
        expect(socialEmailCodeOffered(manifest(true))).toBe(true);
        expect(socialEmailCodeOffered(manifest(false))).toBe(false);
        expect(socialEmailCodeOffered(manifest())).toBe(false);
        expect(socialEmailCodeOffered(null)).toBe(false);
    });

    it.each([
        ['false', manifest(false)],
        ['missing', manifest()],
        ['no manifest', null],
    ] as const)('%s: no flag goes, and an older server answers not_linked as before', async (_, given) => {
        const server = workspace({ older: true });
        const { store } = await launch(device, { now: () => T0 });
        const outcome = await signInWithSocial(request(given), deps(store, server));
        expect(outcome).toMatchObject({
            kind: 'signed',
            outcome: { kind: 'problem', problem: { kind: 'not-linked' } },
        });
        const [body] = redeemBodies(server);
        expect(body).toBeDefined();
        expect(body).not.toHaveProperty('emailCode');
        // The older server's strict body takes it.
        expect(olderRedeemSchema.safeParse(body).success).toBe(true);
    });

    it('with the capability, the redeem carries emailCode: true, which the server’s strict body takes', async () => {
        const server = workspace();
        await codeSent(server);
        const [body] = redeemBodies(server);
        expect(body).toMatchObject({ emailCode: true });
        expect(socialRedeemBodySchema.safeParse(body).success).toBe(true);
        // And an older server's would refuse it: that is why it is gated.
        expect(olderRedeemSchema.safeParse(body).success).toBe(false);
    });
});

describe('the 202 email_code_sent', () => {
    it('is a challenge for the code screen: no cookie, nothing signed in or stored', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        const redeem = server.fetch.calls.find((call) => call.url.endsWith(SOCIAL_REDEEM_PATH));
        expect(pending).toMatchObject({
            origin: ORIGIN,
            provider: 'google',
            email: MASKED,
            installId: installHeader(redeem),
            sends: 1,
            sentAt: T0,
        });
        expect(pending.installId).toBe(redeemBodies(server)[0]?.installId);
        // No session check followed, and nothing was committed.
        expect(server.fetch.calls.some((call) => call.url.endsWith(SESSION_PATH))).toBe(false);
        expect(await store.registry.list()).toEqual([]);
        expect(en(socialCodeSentLine(pending.email))).toBe(
            'We sent a code to the email on your account, a•••@example.test.',
        );
    });
});

describe('the code', { timeout: 20_000 }, () => {
    it('a wrong code stays; the right one signs in with the redeem’s install id and commits', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        const right = server.challenges.get(pending.challenge)!.code;
        const wrong = await verifySocialEmailCode(pending, '000000', deps(store, server));
        expect(wrong).toMatchObject({ kind: 'problem', problem: { kind: 'code-invalid', status: 400 } });
        expect(await store.registry.list()).toEqual([]);
        const outcome = await verifySocialEmailCode(pending, right, deps(store, server));
        expect(outcome).toMatchObject({ kind: 'committed', committed: 'new' });
        const verify = server.fetch.calls.filter((call) => call.url.endsWith(SOCIAL_CODE_VERIFY_PATH)).at(-1);
        expect(JSON.parse(String(verify?.init.body))).toEqual({
            challenge: pending.challenge,
            code: right,
            installId: pending.installId,
        });
        expect(installHeader(verify)).toBe(pending.installId);
        const rows = await store.registry.list();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ origin: ORIGIN, personEmail: 'ada@example.test', state: 'ready' });
    });

    it('the fifth wrong code kills the challenge: code_expired, start over', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        const kinds: string[] = [];
        for (let i = 0; i < 5; i += 1) {
            const outcome = await verifySocialEmailCode(pending, '000000', deps(store, server));
            kinds.push(outcome.kind === 'problem' ? outcome.problem.kind : outcome.kind);
        }
        expect(kinds).toEqual(['code-invalid', 'code-invalid', 'code-invalid', 'code-invalid', 'code-expired']);
        expect(en(socialCodeWrongLine(1))).toBe('That code isn’t right. 4 tries left.');
        expect(en(socialCodeWrongLine(4))).toBe('That code isn’t right. 1 try left.');
    });

    it.each([
        ['code_expired', 'code-expired', SOCIAL_CODE_EXPIRED, true],
        ['method_off', 'social-off', methodOffLine('google'), true],
        ['not_linked', 'not-linked', notLinkedLine('google'), true],
        ['deactivated', 'deactivated', DEACTIVATED_MESSAGE, true],
        ['provider_unavailable', 'provider-unavailable', unavailableLine('google'), false],
    ] as const)('%s is %s, worded and sorted', async (code, kind, line, dead) => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        server.refuse.verify = code;
        const outcome = await verifySocialEmailCode(pending, '123456', deps(store, server));
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind, code } });
        if (outcome.kind === 'problem') {
            expect(socialCodeRefusal('google', outcome.problem)).toEqual({
                line: says(en(line)),
                dead,
                waitSeconds: null,
            });
        }
        expect(await store.registry.list()).toEqual([]);
    });

    it('too_many 429 waits as Retry-After says', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        server.refuse.verify = 'too_many';
        server.refuse.retryAfter = '42';
        const outcome = await verifySocialEmailCode(pending, '123456', deps(store, server));
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'rate-limited', retryAfterSeconds: 42 } });
        if (outcome.kind === 'problem') {
            expect(socialCodeRefusal('google', outcome.problem)).toEqual({
                line: tooManyLine(42),
                dead: false,
                waitSeconds: 42,
            });
        }
        // Without Retry-After: a minute.
        server.refuse.retryAfter = null;
        const plain = await verifySocialEmailCode(pending, '123456', deps(store, server));
        if (plain.kind === 'problem') {
            expect(socialCodeRefusal('google', plain.problem).waitSeconds).toBe(60);
        }
    });

    it('from another install it is as if the challenge didn’t exist', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        const right = server.challenges.get(pending.challenge)!.code;
        const other: SocialCodePending = { ...pending, installId: 'x'.repeat(43) };
        const outcome = await verifySocialEmailCode(other, right, deps(store, server));
        expect(outcome).toMatchObject({ kind: 'problem', problem: { kind: 'code-expired' } });
    });
});

describe('a new code', { timeout: 20_000 }, () => {
    it('updates the challenge; the old code stops working; at most 3 emails', async () => {
        const server = workspace();
        let clock = T0;
        const { store, pending } = await codeSent(server, () => clock);
        const first = server.challenges.get(pending.challenge)!.code;
        clock = T0 + 31_000;
        const resent = await resendSocialEmailCode(
            pending,
            deps(store, server, () => clock),
        );
        expect(resent).toMatchObject({ kind: 'resent', pending: { sends: 2, sentAt: T0 + 31_000, email: MASKED } });
        const call = server.fetch.calls.find((entry) => entry.url.endsWith(SOCIAL_CODE_RESEND_PATH));
        expect(JSON.parse(String(call?.init.body))).toEqual({
            challenge: pending.challenge,
            installId: pending.installId,
        });
        expect(installHeader(call)).toBe(pending.installId);
        expect(sentHeaders(call).cookie).toBeUndefined();
        if (resent.kind !== 'resent') {
            return;
        }
        const old = await verifySocialEmailCode(resent.pending, first, deps(store, server));
        expect(old).toMatchObject({ kind: 'problem', problem: { kind: 'code-invalid' } });
        const third = await resendSocialEmailCode(resent.pending, deps(store, server));
        expect(third).toMatchObject({ kind: 'resent', pending: { sends: 3 } });
        if (third.kind === 'resent') {
            expect(socialCanResend(third.pending.sends)).toBe(false);
            // The server refuses a fourth anyway.
            const fourth = await resendSocialEmailCode(third.pending, deps(store, server));
            expect(fourth).toMatchObject({ kind: 'refused', problem: { kind: 'rate-limited' } });
        }
    });

    it('too_many shows the wait; code_expired is a dead challenge', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        server.refuse.resend = 'too_many';
        server.refuse.retryAfter = '600';
        const waited = await resendSocialEmailCode(pending, deps(store, server));
        expect(waited).toMatchObject({ kind: 'refused', problem: { kind: 'rate-limited', retryAfterSeconds: 600 } });
        if (waited.kind === 'refused') {
            expect(socialCodeRefusal('google', waited.problem)).toEqual({
                line: says('Too many tries. Wait 10 minutes, then try again.'),
                dead: false,
                waitSeconds: 600,
            });
        }
        server.refuse.resend = 'code_expired';
        const dead = await resendSocialEmailCode(pending, deps(store, server));
        expect(dead).toMatchObject({ kind: 'refused', problem: { kind: 'code-expired' } });
        if (dead.kind === 'refused') {
            expect(socialCodeRefusal('google', dead.problem).dead).toBe(true);
        }
    });

    it('"Send a new code" waits 30 s after each email', () => {
        expect(socialResendSeconds(T0, T0)).toBe(30);
        expect(socialResendSeconds(T0, T0 + 5_500)).toBe(25);
        expect(socialResendSeconds(T0, T0 + 30_000)).toBe(0);
        // A clock that went back waits the whole 30 s.
        expect(socialResendSeconds(T0, T0 - 1_000)).toBe(30);
        expect(en(sendNewCodeLabel(25))).toBe('Send a new code in 25 s');
        expect(en(sendNewCodeLabel(0))).toBe('Send a new code');
        expect([1, 2, 3].map(socialCanResend)).toEqual([true, true, false]);
        expect(en(NEW_CODE_SENT)).toContain('new code');
    });
});

describe('the boxes', () => {
    it('send themselves on the 6th digit or a paste, never the same code twice in a row', () => {
        expect(socialCodeToSubmit('12345', '123456')).toBe('123456');
        expect(socialCodeToSubmit('', '123 456')).toBe('123456');
        expect(socialCodeToSubmit('123456', '123456')).toBeNull();
        expect(socialCodeToSubmit('', '12345')).toBeNull();
        expect(socialCodeOf('1234567')).toBeNull();
    });

    it('are one group of 6 digits, with no separator', () => {
        expect(SOCIAL_CODE_GROUPS).toEqual([6]);
        expect(cleanCode('123-456', 'digits')).toBe('123456');
        expect(cleanCode('12 a3', 'digits')).toBe('123');
        const boxes = codeBoxes('123', SOCIAL_CODE_GROUPS, true);
        expect(boxes).toHaveLength(1);
        expect(boxes[0]?.map((box) => box.symbol)).toEqual(['1', '2', '3', '', '', '']);
        expect(boxes[0]?.findIndex((box) => box.active)).toBe(3);
        expect(codeBoxesValue('', SOCIAL_CODE_GROUPS)).toBe('Empty, 6 characters');
        // No separator takes room: six boxes of the widest size fit a phone's row.
        expect(codeBoxMetrics(320, SOCIAL_CODE_GROUPS, 17).width).toBe(44);
        // The sign-in code's 4 – 4 is as before.
        expect(codeBoxes('ABCDE', [4, 4], false).map((group) => group.length)).toEqual([4, 4]);
    });
});

describe('secrets', { timeout: 20_000 }, () => {
    it('the challenge and the code are in no log, problem or stored byte', async () => {
        const server = workspace();
        const { store, pending } = await codeSent(server);
        const right = server.challenges.get(pending.challenge)!.code;
        const problems = [await verifySocialEmailCode(pending, '000000', deps(store, server))];
        await verifySocialEmailCode(pending, right, deps(store, server));
        const seen = `${everything()}\n${JSON.stringify(problems)}`;
        expect(seen).not.toContain(pending.challenge);
        expect(seen).not.toContain(right);
    });
});
