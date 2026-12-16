# Claude accounts for coding sessions (dark)

A person can link several Claude subscription accounts and sign each one in from the web, with no terminal. A subscription coding session (`model: subscription:claude[…]`, [deployment/coding/README.md](../deployment/coding/README.md), "Subscription sandboxes") runs on one of them.

Everything here is dark: it answers only while `CODING_CLAUDE_SUBSCRIPTION=on` on the app (and the supervisor and proxy have their own settings on, as for every subscription sandbox). While it is off, every route below answers **404** with the code `coding.subscription_off`.

## What Socio keeps, and what it never sees

- Each account is a row of the person's own: an id, a label, when it was made, and the last status Claude Code reported for it (signed in or out, the account's email and plan, and when that was checked). It also keeps what a scheduler needs: the last rate-limit state Claude Code reported in a session's output, and the last session the account served.
- Each account has its own **profile volume** on the supervisor (`<namespace>-claude-profile-<profileKey>`), and its own capture volume (`<namespace>-claude-capture-<profileKey>`). The `profileKey` is an HMAC of the person's seed and the account's id under `SESSION_SECRET`: never an id, name or email. The first account a person makes has the id `default` and derives exactly the key earlier releases gave that person, so a profile volume made before accounts existed keeps working as that account.
- The sign-in (Claude's OAuth tokens) lives only in that volume. Socio never reads, logs, stores or returns it, and the supervisor removes anything shaped like an Anthropic credential (`sk-ant-…`) from every output before it is buffered or answered. The one-time code the person pastes is passed through to the sign-in process and is never stored or logged.

## The API

All routes are for the signed-in person, about their own accounts only. Nobody else sees them, admins included: another person's account id answers the same 404 as one that doesn't exist. Bodies are JSON.

Who may call them:

- **The person's own session**, as every `/api` route (the web app's cookie, or the mobile app's sign-in).
- **A service plugin acting for the person**, such as the factory's accounts page. It uses the mechanism its data routes already use ([PLUGINS.md](PLUGINS.md), "Calling back into Socio"): `Authorization: Bearer <its identity token>` (the `cbpi_…` file `SOCIO_IDENTITY_FILE` names), `x-cb-plugin-proof` (the proof the ingress injected, `CB_PLUGIN_PROOF`), and `x-cb-obo`, the `obo` of the person's request it is serving (or a person's continuation from `POST /api/plugins/<id>/actor/continuations`, while socio access is on for them). The envelope carries that `obo` whatever `socio-actor-access` says: with the flag off it is person-direct, taken only by person-direct routes such as these ([PLUGINS.md](PLUGINS.md), "Person-direct routes"). Only a person's own plugin session opens it. A socio's grant, a call without `x-cb-obo` (the plugin's background work), and the deprecated shared `PLUGIN_SERVICE_TOKEN` are refused: 401 `plugins.identity_refused` for a bad identity or proof, 403 `plugins.obo_required` without `x-cb-obo`, 403 `plugins.access_revoked` for a grant or a session that ended. Bodies need `content-type: application/json`.
- Never a data token or a service key: they aren't a person (401 `sign_in`). Errors are `{ "error": "<English>", "code": "coding.<reason>", "params"?: {…} }` and follow the repository's error-code rules ([I18N.md](I18N.md)).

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

These routes stay as they are. `/api/coding/accounts` lists the same accounts beside the person's Codex accounts, with the same ids and callers ([CODING.md](CODING.md) "Coding accounts").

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
- **Delete.** Removes the account's row and asks the supervisor to remove its profile and capture volumes (only volumes labeled with that account's profile key, in this deployment's namespace). A sign-in in progress for it is canceled first. From the moment it starts until its row is gone, the account is the removal's alone: a sign-in, a check or a coding session asked for on it meanwhile is refused with 409 `coding.claude_account_deleting`, and an automatic account choice skips it. Refused with 409 `coding.claude_account_in_use` while a live session runs on the account. If the supervisor can't be reached, 503 `coding.claude_account_supervisor_unavailable`, and the account stays.
- **Sign-in.** One attempt per account at a time: starting another cancels the one before. Poll `GET …/sign-in/:attemptId` about every second; the URL is usually there a second or two after the start, since the supervisor keeps a sign-in sandbox ready (a few seconds more when it has none ready). Once the state is `awaiting-code`, show `url`; the person opens it in their own browser, signs in to Claude, and pastes the code Claude shows them, which you send to `…/code`. The state goes to `verifying`, then `signed-in` (with `account`) or `failed` (with `error`). One code per attempt: a wrong or expired code ends it as `failed` (`coding.claude_sign_in_code_rejected`); start a new one to retry. A person's sign-in work for one account runs in order: starting an attempt ends the open ones and records the new one in one transaction, a canceled or replaced attempt whose sandbox was still being made removes it as soon as it exists, and the next attempt's sandbox is made only after that. Deleting the account waits for it too. An attempt that hasn't finished after 10 minutes becomes `expired`. Whatever the outcome, the sign-in sandbox is removed. `url` is read from the supervisor on each poll and never stored, so it is there only while the attempt is `awaiting-code` or `verifying`.
- **Check.** Runs `claude auth status` against the account's profile volume (in a sandbox with no network) and stores what it says. It reads only the local sign-in: an account whose tokens Anthropic revoked can still read `signed-in` until a session fails on it.
- **Codes.** `coding.subscription_off` (404, the feature is off), `flags.unavailable` (404, the `coding-sessions` flag is off for the person), `sign_in` (401, not a signed-in person), `coding.claude_account_not_found` (404), `coding.claude_account_label_invalid` (400, `params.max`), `coding.claude_account_limit` (409, `params.max`), `coding.claude_account_in_use` (409), `coding.claude_account_deleting` (409, its removal is in progress), `coding.claude_account_supervisor_unavailable` (503), `coding.claude_sign_in_not_found` (404), `coding.claude_sign_in_code_invalid` (400, not shaped like Claude's code), `coding.claude_sign_in_not_awaiting_code` (409). A failed attempt's `error.code` is one of `coding.claude_sign_in_code_rejected`, `coding.claude_sign_in_canceled`, `coding.claude_sign_in_unavailable` (its sandbox didn't start) and `coding.claude_sign_in_failed` (anything else). `coding_start` refusals use `coding.claude_account_not_found` and `coding.claude_account_signed_out`.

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

Endpoints on the computer supervisor's sandbox API ([coding-sandbox.mjs](../deployment/computers/coding-sandbox.mjs)), behind its `SUPERVISOR_TOKEN`, refused unless subscription sandboxes are on there:

Stdin: the login is one long-lived exec attached over Docker's socket (`attachExec`), whose stream stays open until the code is written to it, the same way the session host's stdin works. The supervisor runs on Bun, whose sockets can't half-close, so the stream is never ended; Claude Code reads one line, so nothing needs to end it. A FIFO fed by later execs would need a writable path shared between execs and a second exec per code, and would still hold an attached reader; the single attach keeps one process, one stream and nothing on disk. The one cost: a supervisor restart loses the attach, so an attempt in flight then fails, and the supervisor's sweep removes its sandbox.

- `POST /sign-ins` `{ signInId, profileKey }`, then `POST /sign-ins/:id/start` `{ proxyUser, proxyPassword }`: a sign-in sandbox for one profile key: the pinned image, `runsc`, the same hardening as every sandbox (read-only root, no capabilities, `no-new-privileges`, uid 1000, its own internal network whose only other member is the egress proxy), its own config volume as Claude Code's config folder, and the managed settings mounted read-only; no profile, no workspace, no capture volume, no Git token. The supervisor keeps one such sandbox ready, made and started before anyone asks (the warm standby, `CODING_SIGN_IN_STANDBY`, on unless `off`): it holds no profile and only a placeholder proxy credential the proxy refuses, so `POST /sign-ins` claims it and `/start` only launches the login, whose process alone gets the sign-in's credential. A new one is made after each claim, after the self-test passes and at every sweep; with none ready (or the standby off), `POST /sign-ins` makes one itself. The standby counts against `CODING_SANDBOX_MAX` like any sandbox, and none is made while the ceiling is full. The person's profile volume is mounted only by the saver, a container with no network made once the URL is shown, which copies the signed-in config folder into the profile (`cp -a`) before the sign-in counts as `signed-in`; a copy that fails ends it as `failed` (`not-saved`). Socio signs its proxy credential with no registries and an empty `tunnels` list, which the proxy reads as Anthropic's hosts only (`claude.ai`, `console.anthropic.com`, `platform.claude.com`, `api.anthropic.com`); the supervisor refuses any other. It runs the image's unmodified `claude auth login --claudeai` with stdin held open, reads the sign-in URL from its output, and reports `{ signInId, state, url?, error?: { reason, message }, account?: { email?, plan? }, expiresAt }` on `GET /sign-ins/:id`. It reports a URL only on Claude's own hosts (`claude.com`, `claude.ai`, `platform.claude.com`, `console.anthropic.com`), `https`, path `/oauth/authorize`. `POST /sign-ins/:id/code` `{ code }` writes the code to the process once. When the process exits, it runs `claude auth status --json` in the same sandbox, and reports only `loggedIn`, the email and the subscription type. Create, start, cancel, replacement and expiry run under the sign-in's own lock: a cancel while the sandbox is made or the login launched cleans up once the step in flight settles, and every `DELETE` cleans again, so anything that turned up late goes too. It times out after 10 minutes, and removes the sandbox, the saver, the network and the config volume on every outcome, on `DELETE /sign-ins/:id`, and at its own start (and every minute) for anything a previous process left, whatever its settings say then: a restart with subscription sandboxes or all sandboxes off still removes this namespace's leftovers. Only one sign-in per profile key runs at a time; the check and the record happen under the lock every create takes, so concurrent creates can't both pass. Each sign-in counts against `CODING_SANDBOX_MAX`. Until the egress self-test has passed (it runs in the background, at start and after a failure), `POST /sign-ins` and `/start` answer 503 with `code: self_test_not_ready` at once, after waiting up to 5 seconds for a run in flight; no request runs the self-test itself. The supervisor logs one line per phase with elapsed milliseconds (`coding-sandbox: sign-in <id> <phase> +<ms> ms (<total> ms)`: self-test checked, standby claimed or network and container steps, ready, login launched, url shown, code submitted, saved).
- `POST /profiles/:profileKey/status`: `claude auth status --json` in a one-off sandbox with that profile volume and no network (`NetworkMode: none`); `{ loggedIn, email?, plan? }`, `loggedIn` true only for a Claude subscription sign-in (`authMethod: claude.ai`). A profile volume that doesn't exist reads as signed out. Each read checks the volume and takes a place under `CODING_SANDBOX_MAX` (429 when it is full) under the creates' lock, and holds both until its container is gone; concurrent reads of one profile share one container. A read never makes the volume: a missing one is signed out with no container at all, and the profile's removal waits for a read in flight (and refuses one still pending), so Docker never makes an unlabeled volume by that name.
- `DELETE /profiles/:profileKey`: removes that key's profile and capture volumes, only if both carry this namespace's labels and that key, and refuses 409 while any container or sign-in uses them. Deleting an account cancels its sign-in first (`DELETE /sign-ins/:id`), so only a live session blocks it.

## What the profile volume holds: three layers

Claude Code's config folder (`CLAUDE_CONFIG_DIR`, the profile volume at `/var/lib/claude/profile`) mixes three layers:

| Layer       | What                                                                                                                                                                                                                                                                       | Where it belongs             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| The account | the sign-in (`.credentials.json`) and the account identity in `.claude.json` (`oauthAccount`); skills and plugins synced from claude.ai (`skills/.trash`, `plugins/synced`); the organization's settings and policy caches (`remote-settings*.json`, `policy-limits.json`) | the account's profile volume |
| The person  | auto memory (`projects/*/memory`), `CLAUDE.md`, rules, settings, skills                                                                                                                                                                                                    | next: a per-person mount     |
| The session | transcripts (`projects/*/*.jsonl`), `file-history`, plans, uploads, `sessions`, shell snapshots, history                                                                                                                                                                   | next: moves with the session |

**What this release does: the whole folder stays in the account's volume.** Claude Code can't split it cleanly today:

- It reads and writes `.credentials.json` at `$CLAUDE_CONFIG_DIR/.credentials.json`, under a write lock in that folder (`.storage-write`), and refuses a symlinked credentials file. A per-session folder can't point at the account's file.
- Docker can mount a single file from a volume, but Claude Code takes its write lock beside the file, in the folder, and a file replaced by a rename doesn't survive such a mount.
- `.claude.json` mixes the account identity with per-project state (trust, onboarding, usage counters). It follows a symlink when it writes (checked with 2.1.309), but it can't be split in two.

So the account volume is the config folder, as before, and Socio adds nothing else to it. The person and session layers written there by a session stay with the account, which has two effects. Memory written under account A isn't seen under account B. A conversation that moves accounts loses its transcript for `--resume`, which is one more reason the choice above keeps a conversation on its last account.

Next steps, not built here:

- **The person layer**: a factory-owned, per-person knowledge mount. Claude Code's `autoMemoryDirectory` user setting points auto memory at another folder; that is the hook, set in the session's user settings to the person's mount, so memory doesn't depend on the account.
- **The session layer** moves with its session: the transcript, `file-history`, plans and uploads. Transcripts are keyed by the working directory, which is fixed in our sandboxes (`/work/repo`), and `claude --resume <absolute .jsonl path>` opens one directly, so a session can carry its own and resume it under any account. Transcripts and history are plain text and can hold secrets a tool printed: treat the session layer as sensitive (the person's own, never shared across people, removed with the session).
- Never `CLAUDE_CODE_OAUTH_TOKEN` or `claude setup-token` to move a sign-in: Socio must never hold a token.
