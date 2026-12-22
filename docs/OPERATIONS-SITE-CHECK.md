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

Exit status: 0 when a draft was made and no tool call failed, 1 otherwise, 2 for a usage error or a missing credential.

## What it doesn't prove

- The `plugins` check reads what Socio says each plugin may reach; it doesn't make an outbound request from a plugin or read the egress proxy's own list. A plugin whose allow list is empty because its manifest declares no hosts passes.
- A site whose test account has no datasets or dashboards passes `smoke` without exercising a view or a run.
- Mobile and the web client are not exercised; this is the server's API.
