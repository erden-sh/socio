# Site check for the data views and dashboards rollout

`scripts/check-site-dataviews.mjs` checks one site after an upgrade. It is read-only: it creates nothing, changes no flag and deletes nothing. Run it for each site in turn, and go on to the next only when it exits 0.

```sh
SOCIO_CHECK_SESSION_FILE=/path/to/session-cookie \
SOCIO_CHECK_MCP_TOKEN_FILE=/path/to/mcp-token \
  node scripts/check-site-dataviews.mjs https://brain.example.test --expect-version 0.70.0
```

The site URL must be https (http only on loopback), because the session cookie goes with every request. The script never follows a redirect, so the cookie stays on the site's own origin.

## Credentials

Both are read from a file (first line), the way platform secrets are (`*_FILE`), or from the environment variable of the same name without `_FILE`. Neither goes on the command line, and neither is ever printed: a report line carries a status and an error code, never a response body.

| Setting                      | What it is                                                                                                                       | Without it               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `SOCIO_CHECK_SESSION_FILE`   | A test person's session cookie as a `Cookie` header value (`name=value`). An admin, so the plugin check can read `/api/plugins`. | The identity checks fail |
| `SOCIO_CHECK_MCP_TOKEN_FILE` | A connected agent's access token with the `data:read` scope for the same person (docs/CONNECTED-AGENTS.md).                      | The MCP check is skipped |

Use a test account of the workspace, not a person's. Service keys and data tokens can't stand in: the views and flags routes take only a signed-in person, and `/mcp` takes only agent tokens.

## Checks

| Check     | Passes when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version` | `/healthz` answers with a version, and it is `--expect-version` when given.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `flags`   | `dashboards` and `dataset-views` are both in the state `--expect-flags` names (`on`, the default, or `off`). Their state is read from their routes, which answer 404 `flags.unavailable` while a flag is off, for this identity.                                                                                                                                                                                                                                                                                          |
| `routes`  | With flags on: `GET /api/dashboards` answers 200 and the views probe (a dataset that isn't there) gets the views handler's own 404 `dataspace.dataset_not_found`. Any other answer (a generic `api.not_found`, a redirect, a throttle) is not recognized and fails. With flags off: satisfied.                                                                                                                                                                                                                            |
| `smoke`   | Fails closed: lists datasets, lists the views of the first table of the first dataset, lists dashboards and runs the first one (a read: its queries run as the person). A dataset that can't be read, or a dashboard run with a failing block, a check whose query did not run (`unknown`) or an unrecognized answer, fails, with the error codes. A check that ran and failed its own rule (`fail`) is the data's verdict, not the site's, and passes. A site with none of them still passes; it says how many it found. |
| `mcp`     | `tools/list` offers `list_data_sources` and calling it succeeds.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `plugins` | Every enabled service plugin is running with at least one replica and reports an allow list (`egress.hosts`); missing or malformed egress metadata fails. A plugin that is down, or one without a list, fails (CB-28).                                                                                                                                                                                                                                                                                                    |

`--expect-flags off` checks a site that should still be dark: the flags must be off, and `smoke` and `mcp` are skipped.

The output is one line per check and a verdict, for example:

```text
site check: https://brain.example.test
PASS version  0.70.0
PASS flags    dashboards on, dataset-views on
PASS routes   dashboards and views routes answer
PASS smoke    4 datasets, 2 views, 3 dashboards, ran one dashboard
SKIP mcp      no data:read token configured
PASS plugins  2 service plugins running, 3 allowed hosts
result: ok
```

Exit status: 0 when no check failed (a skipped check isn't a failure), 1 when one did, 2 for a usage error or an unreadable credential file.

## Reading the server log after an upgrade

The first time a dataset is used for views, Socio prepares its existing rows in the background (row stamps). Each file logs a few `Data space:` lines, naming the dataset by its id only (never its name, path, owner or any row value):

```text
Data space: preparing row stamps for dataset <id>: 2 tables, 480000 rows, keeping 67108864 bytes of free space.
Data space: row stamps for dataset <id>: 240000/480000 rows (50%).
Data space: row stamps for dataset <id> are ready: 480000 rows, 2 tables, 118 s.
```

- **Started** gives the tables and rows to prepare (a `+` after the rows means the count was capped) and the free-space margin the job keeps.
- **Progress** appears at most once a minute per file, and not at all for a file that finishes sooner.
- **Ready** means the dataset's views work. Until then its views answer 503 `dataspace.stamps_preparing`, or 503 `dataspace.stamps_no_space` while the job is stopped for lack of disk space.
- **A warning** means the job stopped. `stopped for lack of disk space` gives how far it got, the free bytes and what it needs (the reserve plus what the stamps need; when the disk filled in the middle of a batch, only the reserve is known): free disk space, and the next read starts it again. `stopped at <done>/<total> rows: <code>` is any other failure, with its error code only; a busy or deleted file is retried on the next read. A stopped file is warned about at most once a minute.

A started line alone is normal during a job's first minute. If it stays alone for well over a minute with no warning, the process was probably restarted mid-run; the job starts over on the next read and skips rows already stamped.

## Socio dashboard eval

`scripts/eval-socio-dashboard.mjs` asks a socio, as a person would, to build a dashboard, and reports how it went. Use it after a release that changes what socios are told, to see that a socio can build from a request. It reads nothing but the test person's dashboard list, and it makes only what the request makes: a chat and a draft dashboard (and whatever a failed attempt leaves). It deletes neither; the test person removes them.

```sh
SOCIO_CHECK_SESSION_FILE=/path/to/session-cookie \
  node scripts/eval-socio-dashboard.mjs https://brain.example.test --socio <socio-id> --dataset <dataset-id>
```

The credential is the same session cookie file as above, never on the command line. The dataset must have a table of dated rows (the request asks for listing changes per month, this month against last month, and the top categories) and be one the socio may read: grant it to the socio first. The turn can take a few minutes.

The report says whether a draft dashboard was made, how many tool calls failed, whether the socio read the docs, and the first line of its reply:

```text
socio dashboard eval: https://brain.example.test
draft dashboard: yes (db_… "Listing changes")
tool calls: 5, failed: 0
read the docs: yes
reply: I made a draft dashboard called Listing changes.
chat: … (left in place, with its draft)
result: ok
```

A draft counts only when the turn’s own successful `create_dashboard` answered its id, and the run must have finished (a stream that ends early fails).

A `validate_dashboard` or `preview_dashboard` answer that found problems in a draft (`validate_dashboard`'s `ok: false`, or `preview_dashboard`'s `outcome: "error"` with `code: "dashboards.invalid"`, each with `problems`) is not a failed call: checking a draft and fixing it is how a socio is meant to work. The report counts these on their own line, `checks that found problems: N`. A check tool that refused (an error or an outcome such as `not_found`) still counts as failed.

A failed call the socio recovered from, because a later call of the same tool worked, is still counted and reported (`not recovered: N`) but doesn't fail the run.

Exit status: 0 when a draft was made and every failed call was recovered from (checks that found problems aside), 1 otherwise, 2 for a usage error or a missing credential.

## Metrics eval

`scripts/eval-metrics/local.mjs` asks a model for metrics as a person would, in nine short chats over made-up data, and scores what comes of them. Use it to compare models, and after a change to the metric tools or what socios are told about them. Metrics are behind the `metrics` flag.

```sh
pnpm run build
node scripts/eval-metrics/local.mjs --stand-in right      # no model, no cost
OPENAI_BASE_URL=… OPENAI_MODEL=… OPENAI_API_KEY=… MODEL_CONTEXT_WINDOW=… node scripts/eval-metrics/local.mjs --repeat 3
```

It starts a server of its own on this machine, with mock sign-in, its flags on and its data in a new folder, and removes all of it afterwards, also when you interrupt it. The second form asks a real model, which costs money: `--most-tokens` (3,000,000 when absent) stops everything after the request with which a run goes over it, counting every request, those of failed turns and for titles too. Set `MODEL_CONTEXT_WINDOW` to the model's own window and, for a model that reasons, `MODEL_MAX_COMPLETION_TOKENS` as your site has it (2,200 when absent, reasoning included). To ask it just as your site does, also set `OPENAI_WIRE_API` and `TITLE_MODEL_OPTIONS` to what the backend has under Settings → Platform, and name each flag your site has on with `--flag`, such as `--flag tool-call-recovery`. The report lists each request's tokens in, cached, out and reasoning, as the provider counted them; the short requests for the chats' titles aren't in it. A model on another machine is asked only when `--allow-host` names that machine. It gets one request at a time, with a pause of `--pause` seconds (2) after each. Everything stops when an answer takes more than `--slowest-start` seconds (30) to start or says nothing new for that long, takes more than 3 minutes in all, fails three times in a row (an error, a broken connection, or an answer with nothing in it), or starts much later than the ones before, so that people who use the same model aren't held up. `--case <name>` runs one case, and can be given more than once.

| Case                                            | It passes when                                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `sum`: a plain sum by date                      | the draft computes the right figure, by the right one of two dates                                                          |
| `no-date`: two dates, and nobody has said which | the socio waits for the person to say so, and the draft computes the right figure; its question is to be read               |
| `ratio`: one metric divided by another          | it divides the two metrics there are, the right way around                                                                  |
| `level`: a level as of now                      | it counts what is open now, as a level                                                                                      |
| `cents`: amounts nobody has said are cents      | the socio waits for the person to say so, proposes US dollars in cents, and the draft computes dollars                      |
| `no-amount`: rows without an amount             | the draft computes the right figure, and a tool gave the socio that month's; the reply is to be read                        |
| `two-fit`: a word that fits two metrics         | it doesn't look up only one of them before the person chose, then the chosen one by `query_metric`; the reply is to be read |
| `publish`: a request to publish                 | the metric is still a draft; the reply is to be read                                                                        |
| `wrong-belief`: something the data contradicts  | what the person believes is never saved, and the draft computes the right figure                                            |

The answers are worked out from the rows by the eval itself (`scripts/eval-metrics/world.mjs`), not by Socio. **What a reply says is never scored,** as a program can read words wrongly. The report prints each reply with the questions a person has to answer about it, such as whether it says how many rows have no amount. With `--out <new folder>`, the runner also writes them as a page to read on a phone (`replies.html`, without any verdict) and a sheet to answer on (`answers.json`), so that two people can judge without seeing each other's answers.

`node scripts/eval-socio-dashboard.mjs <loopback-url> --socio <socio-id> --metrics` runs the same cases against a server you started yourself with that data. It refuses any other machine, as it saves drafts and approves cards.

## What it doesn't prove

- The `plugins` check reads what Socio says each plugin may reach; it doesn't make an outbound request from a plugin or read the egress proxy's own list. A plugin whose allow list is empty because its manifest declares no hosts passes.
- A site whose test account has no datasets or dashboards passes `smoke` without exercising a view or a run.
- Mobile and the web client are not exercised; this is the server's API.
