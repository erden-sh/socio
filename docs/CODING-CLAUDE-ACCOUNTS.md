# Claude accounts for coding sessions (dark)

A person can link several Claude subscription accounts and sign each one in from the web, with no terminal. A subscription coding session (`model: subscription:claude[…]`, [deployment/coding/README.md](../deployment/coding/README.md), "Subscription sandboxes") runs on one of them.

Everything here is dark: it answers only while `CODING_CLAUDE_SUBSCRIPTION=on` on the app (and the supervisor and proxy have their own settings on, as for every subscription sandbox). While it is off, every route below answers **404** with the code `coding.subscription_off`.

## What Socio keeps, and what it never sees

- Each account is a row of the person's own: an id, a label, when it was made, and the last status Claude Code reported for it (signed in or out, the account's email and plan, and when that was checked). It also keeps what a scheduler needs: the last rate-limit state Claude Code reported in a session's output, and the last session the account served.
- Each account has its own **profile volume** on the supervisor (`<namespace>-claude-profile-<profileKey>`), and its own capture volume (`<namespace>-claude-capture-<profileKey>`). The `profileKey` is an HMAC of the person's seed and the account's id under `SESSION_SECRET`: never an id, name or email. The first account a person makes has the id `default` and derives exactly the key earlier releases gave that person, so a profile volume made before accounts existed keeps working as that account.
- The sign-in (Claude's OAuth tokens) lives only in that volume. Socio never reads, logs, stores or returns it, and the supervisor removes anything shaped like an Anthropic credential (`sk-ant-…`) from every output before it is buffered or answered. The one-time code the person pastes is passed through to the sign-in process and is never stored or logged.

## The API

All routes are for the signed-in person, about their own accounts only. Nobody else sees them, admins included: another person's account id answers the same 404 as one that doesn't exist. Bodies are JSON. Errors are `{ "error": "<English>", "code": "coding.<reason>", "params"?: {…} }` and follow the repository's error-code rules ([I18N.md](I18N.md)).

### The account object

```ts
interface ClaudeAccount {
    id: string; // `default` for the person's first account, else `ca_<random>`
    label: string; // 1–60 characters, the person's own name for it
    createdAt: string; // ISO 8601
    status: 'signed-in' | 'signed-out' | 'unknown'; // `unknown`: never checked
    email?: string; // the Claude account's email, from `claude auth status`
    plan?: string; // Claude's subscription type, from `claude auth status` (`pro`, `max`, …)
    checkedAt?: string; // when the status was last read, ISO 8601
    /** The last rate-limit state Claude Code reported in a session's output, or null (see below). */
    usage: ClaudeAccountUsage | null;
    /** The last session this account served, for cache affinity, or null. */
    lastSession: { sessionId: string; conversationId: string; at: string } | null;
}

interface ClaudeAccountUsage {
    observedAt: string; // when Socio read it, ISO 8601
    status: string; // Claude Code's `status`: `allowed`, `allowed_warning`, `rejected`
    rateLimitType?: string; // the window that limits now: `five_hour`, `seven_day`, `seven_day_opus`, …
    utilization?: number; // the fraction of that window used (usually 0–1; above 1 past the cap)
    resetsAt?: string; // when that window resets, ISO 8601
    overageStatus?: string; // Claude Code's `overageStatus`, when present
}
```

### Routes

| Method and path                                                | Body        | Answer                                            |
| -------------------------------------------------------------- | ----------- | ------------------------------------------------- |
| `GET /api/coding/claude-accounts`                              |             | 200 `{ accounts: ClaudeAccount[] }`, oldest first |
| `POST /api/coding/claude-accounts`                             | `{ label }` | 201 `ClaudeAccount`                               |
| `PATCH /api/coding/claude-accounts/:id`                        | `{ label }` | 200 `ClaudeAccount`                               |
| `DELETE /api/coding/claude-accounts/:id`                       |             | 200 `{ removed: true }`                           |
| `POST /api/coding/claude-accounts/:id/sign-in`                 |             | 202 `{ attemptId }`                               |
| `GET /api/coding/claude-accounts/:id/sign-in/:attemptId`       |             | 200 `SignInView`                                  |
| `POST /api/coding/claude-accounts/:id/sign-in/:attemptId/code` | `{ code }`  | 202 `{ state: 'verifying' }`                      |
| `DELETE /api/coding/claude-accounts/:id/sign-in/:attemptId`    |             | 200 `{ canceled: true }`                          |
| `POST /api/coding/claude-accounts/:id/check`                   |             | 200 `ClaudeAccount`, with the status just read    |

```ts
interface SignInView {
    attemptId: string;
    state: 'starting' | 'awaiting-code' | 'verifying' | 'signed-in' | 'failed' | 'expired';
    url?: string; // set from `awaiting-code` on: the person opens it in their own browser
    error?: { error: string; code: string }; // set on `failed`
    account?: ClaudeAccount; // set on `signed-in`: the account with its new status
    expiresAt: string; // ISO 8601, 10 minutes after the attempt started
}
```

Notes:

- **Create.** A person has at most 10 accounts. Their first is `default` (see above); a new account is `signed-out` until it signs in. Creating doesn't touch the supervisor.
- **Delete.** Removes the account's row and asks the supervisor to remove its profile and capture volumes (only volumes labeled with that account's profile key, in this deployment's namespace). A sign-in in progress for it is canceled first. Refused with 409 `coding.claude_account_in_use` while a live session runs on the account. If the supervisor can't be reached, 503 `coding.claude_account_supervisor_unavailable`, and the account stays.
- **Sign-in.** One attempt per account at a time: starting another cancels the one before. Poll `GET …/sign-in/:attemptId` about every 2 seconds; the sandbox takes a few seconds to start. Once the state is `awaiting-code`, show `url`; the person opens it in their own browser, signs in to Claude, and pastes the code Claude shows them, which you send to `…/code`. The state goes to `verifying`, then `signed-in` (with `account`) or `failed` (with `error`). One code per attempt: a wrong or expired code ends it as `failed` (`coding.claude_sign_in_code_rejected`); start a new one to retry. An attempt that hasn't finished after 10 minutes becomes `expired`. Whatever the outcome, the sign-in sandbox is removed. `url` is read from the supervisor on each poll and never stored, so it is there only while the attempt is `awaiting-code` or `verifying`.
- **Check.** Runs `claude auth status` against the account's profile volume (in a sandbox with no network) and stores what it says. It reads only the local sign-in: an account whose tokens Anthropic revoked can still read `signed-in` until a session fails on it.
- **Codes.** `coding.subscription_off` (404, the feature is off), `flags.unavailable` (404, the `coding-sessions` flag is off for the person), `sign_in` (401, not a signed-in person), `coding.claude_account_not_found` (404), `coding.claude_account_label_invalid` (400, `params.max`), `coding.claude_account_limit` (409, `params.max`), `coding.claude_account_in_use` (409), `coding.claude_account_supervisor_unavailable` (503), `coding.claude_sign_in_not_found` (404), `coding.claude_sign_in_code_invalid` (400, not shaped like Claude's code), `coding.claude_sign_in_not_awaiting_code` (409). A failed attempt's `error.code` is one of `coding.claude_sign_in_code_rejected`, `coding.claude_sign_in_canceled`, `coding.claude_sign_in_unavailable` (its sandbox didn't start) and `coding.claude_sign_in_failed` (anything else). `coding_start` refusals use `coding.claude_account_not_found` and `coding.claude_account_signed_out`.

## Sessions and accounts

People don't pick an account per session. The factory's lead assigns one; there is no person-facing picker.

- `coding_start` takes an optional `claudeAccount` (an account id of the person's), set by the caller. An unknown id refuses the start ("No Claude account …"), and so does an account whose last status is `signed-out` ("… isn't signed in"). An account never checked (`unknown`) is allowed: its first prompt fails with Claude Code's own message if it isn't signed in.
- Left out, Socio chooses, for now: the account that last served this conversation, if it isn't signed out; otherwise the signed-in account used least recently (an account never used counts as least recent); otherwise one never checked. A person with no accounts yet gets their `default` account made for them, which keeps sessions working for anyone who signed in before accounts existed. With accounts but none usable, the start is refused ("Sign in to a Claude account first").
- The account is fixed when the person approves the session (it is on the approval's payload) and kept on the session. Creating its sandbox records the account's `lastSession` (session, conversation, time).

### Usage, for a scheduler

`usage` is the last rate-limit state Claude Code reported for that account. In `stream-json` output (which every subscription prompt runs with) Claude Code writes `rate_limit_event` lines, whose `rate_limit_info` it reads from Anthropic's `anthropic-ratelimit-unified-*` response headers: the limiting window's `status`, `rateLimitType`, `utilization`, `resetsAt` and `overageStatus`. When a prompt run of a subscription session ends, Socio keeps the last such event of that run on the session's account, with the time it read it. `usage` is null until an account's first prompt has run, and it is only as fresh as the account's last prompt.

Not built, ways to get it fresher:

- Claude Code also reads the same numbers on demand (`/api/oauth/usage` on Anthropic's API, behind its `/usage` command). A supervisor exec running that command in a no-network-but-Anthropic sandbox would give a reading without a prompt; its output shape isn't a stable interface, so it isn't used yet.
- The capture volume holds the raw API bodies (`OTEL_LOG_RAW_API_BODIES`), not the response headers, so it can't give this.

## The supervisor's side

Two endpoints on the computer supervisor's sandbox API ([coding-sandbox.mjs](../deployment/computers/coding-sandbox.mjs)), behind its `SUPERVISOR_TOKEN`, refused unless subscription sandboxes are on there:

Stdin: the login is one long-lived exec attached over Docker's socket (`attachExec`), whose stream stays open until the code is written to it, the same way the session host's stdin works. The supervisor runs on Bun, whose sockets can't half-close, so the stream is never ended; Claude Code reads one line, so nothing needs to end it. A FIFO fed by later execs would need a writable path shared between execs and a second exec per code, and would still hold an attached reader; the single attach keeps one process, one stream and nothing on disk. The one cost: a supervisor restart loses the attach, so an attempt in flight then fails, and the supervisor's sweep removes its sandbox.

- `POST /sign-ins` `{ signInId, profileKey }`, then `POST /sign-ins/:id/start` `{ proxyUser, proxyPassword }`: a sign-in sandbox for one profile key: the pinned image, `runsc`, the same hardening as every sandbox (read-only root, no capabilities, `no-new-privileges`, uid 1000, its own internal network whose only other member is the egress proxy), the profile volume mounted, and the managed settings mounted read-only; no workspace, no capture volume, no Git token. Socio signs its proxy credential with no registries and an empty `tunnels` list, which the proxy reads as Anthropic's hosts only (`claude.ai`, `console.anthropic.com`, `platform.claude.com`, `api.anthropic.com`); the supervisor refuses any other. It runs the image's unmodified `claude auth login --claudeai` with stdin held open, reads the sign-in URL from its output, and reports `{ signInId, state, url?, error?: { reason, message }, account?: { email?, plan? }, expiresAt }` on `GET /sign-ins/:id`. It reports a URL only on Claude's own hosts (`claude.com`, `claude.ai`, `platform.claude.com`, `console.anthropic.com`), `https`, path `/oauth/authorize`. `POST /sign-ins/:id/code` `{ code }` writes the code to the process once. When the process exits, it runs `claude auth status --json` in the same sandbox, and reports only `loggedIn`, the email and the subscription type. It times out after 10 minutes, and removes the sandbox and its network on every outcome, on `DELETE /sign-ins/:id`, and at its own start for anything a previous process left.
- `POST /profiles/:profileKey/status`: `claude auth status --json` in a one-off sandbox with that profile volume and no network (`NetworkMode: none`); `{ loggedIn, email?, plan? }`, `loggedIn` true only for a Claude subscription sign-in (`authMethod: claude.ai`). A profile volume that doesn't exist reads as signed out.
- `DELETE /profiles/:profileKey`: removes that key's profile and capture volumes, only if both carry this namespace's labels and that key, and refuses 409 while any container mounts them.
