// Per-site check for the dataset views and dashboards rollout: run it after
// upgrading a site. Read-only: it creates nothing and changes nothing.
//
//   node scripts/check-site-dataviews.mjs <site-url> [--expect-version X.Y.Z] [--expect-flags on|off]
//
// Credentials come from files, never the command line (docs/OPERATIONS-SITE-CHECK.md):
//   SOCIO_CHECK_SESSION_FILE    a test person's session cookie, as a Cookie header value (name=value)
//   SOCIO_CHECK_MCP_TOKEN_FILE  a connected agent's access token with the data:read scope (optional)
// SOCIO_CHECK_SESSION and SOCIO_CHECK_MCP_TOKEN hold the same in the environment.
// Nothing secret is printed: a report line has a status and a code, never a body.
//
// Exit 0 when no check failed (a skipped one is not a failure), 1 when one did,
// 2 for a usage error.
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const TIMEOUT_MS = 20_000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const text = (value) => (typeof value === 'string' ? value : '');
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A secret from `<NAME>_FILE` (first line) or `<NAME>`; undefined when neither is set. */
export function secretFrom(env, name, read = (path) => readFileSync(path, 'utf8')) {
    const file = env[`${name}_FILE`];
    const raw = file ? read(file) : env[name];
    const value = text(raw).split(/\r?\n/, 1)[0].trim();
    return value === '' ? undefined : value;
}

/**
 * What a flag's route says about the flag, from its answer: a 404 with
 * `flags.unavailable` is the flag off, a sign-in refusal says nothing, any
 * other answer means the route is there.
 */
export function flagState(status, code, onCodes = []) {
    if (status === 404 && code === 'flags.unavailable') {
        return 'off';
    }
    // Only a response the feature's own handler gives counts as on: a
    // generic 404 (`api.not_found`, a missing route), a redirect, a
    // throttle or a refusal is unknown, never a pass.
    if (status === 200 || (status === 404 && onCodes.includes(code))) {
        return 'on';
    }
    return 'unknown';
}

/** Runs every check against one site; `fetchImpl` is injectable for tests. Returns `{ results, ok }`. */
export async function runChecks({ site, session, mcpToken, expectVersion, expectFlags = 'on', fetchImpl = fetch }) {
    const results = [];
    const record = (name, status, detail) => results.push({ name, status, detail });
    const base = new URL(site);

    /** One request; never throws, never follows a redirect (the cookie stays on this origin). */
    const call = async (method, path, { body, headers = {}, cookie = false } = {}) => {
        try {
            const response = await fetchImpl(new URL(path, base), {
                method,
                redirect: 'manual',
                signal: AbortSignal.timeout(TIMEOUT_MS),
                headers: {
                    Accept: 'application/json',
                    'User-Agent': 'socio-site-check/1',
                    ...(cookie && session ? { Cookie: session } : {}),
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                    ...headers,
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            const json = await response.json().catch(() => undefined);
            return { status: response.status, json, code: isObject(json) ? text(json.code) : '' };
        } catch (error) {
            return { status: 0, json: undefined, code: error instanceof Error ? error.name : 'error' };
        }
    };
    const why = (r) => (r.status === 0 ? `no answer (${r.code})` : `HTTP ${r.status}${r.code ? ` ${r.code}` : ''}`);

    // 1. The version, from the health check (no sign-in).
    const health = await call('GET', '/healthz');
    const version = isObject(health.json) ? text(health.json.version) : '';
    if (health.status !== 200 || version === '') {
        record('version', 'fail', `the health check gave ${why(health)}`);
    } else if (expectVersion && version !== expectVersion) {
        record('version', 'fail', `running ${version}, expected ${expectVersion}`);
    } else {
        record('version', 'pass', version);
    }

    if (!session) {
        for (const name of ['flags', 'routes', 'smoke']) {
            record(name, 'fail', 'no test identity: set SOCIO_CHECK_SESSION_FILE');
        }
    } else {
        // 2 and 3. The flags and their routes, for the test identity. The routes
        // answer 404 `flags.unavailable` while a flag is off, so a route is
        // the flag's state. The views probe names a dataset that isn't there:
        // with the flag on that is a different 404, with it off the flag's.
        const dashboards = await call('GET', '/api/dashboards', { cookie: true });
        const views = await call('GET', '/api/data/datasets/check-probe/tables/check-probe/views', { cookie: true });
        const states = {
            dashboards: flagState(dashboards.status, dashboards.code),
            'dataset-views': flagState(views.status, views.code, ['dataspace.dataset_not_found']),
        };
        const describe = Object.entries(states)
            .map(([key, state]) => `${key} ${state}`)
            .join(', ');
        if (Object.values(states).includes('unknown')) {
            record(
                'flags',
                'fail',
                `${describe} (dashboards: ${why(dashboards)}; views: ${why(views)}): not a recognized answer`,
            );
        } else if (Object.values(states).some((state) => state !== expectFlags)) {
            record('flags', 'fail', `${describe}, expected ${expectFlags}`);
        } else {
            record('flags', 'pass', describe);
        }
        const dashboardsUp = states.dashboards === 'on';
        const viewsUp = states['dataset-views'] === 'on';
        if (expectFlags === 'off') {
            record('routes', 'pass', 'both answer as absent while their flags are off');
        } else if (dashboardsUp && viewsUp && dashboards.status === 200) {
            record('routes', 'pass', 'dashboards and views routes answer');
        } else {
            record('routes', 'fail', `dashboards ${why(dashboards)}; views ${why(views)}`);
        }

        // 4. A read-only smoke: datasets, views, dashboards, one dashboard's run.
        const problems = [];
        const notes = [];
        const datasets = await call('GET', '/api/data/datasets', { cookie: true });
        const list = Array.isArray(datasets.json) ? datasets.json : [];
        if (datasets.status !== 200 || !Array.isArray(datasets.json)) {
            problems.push(`list datasets ${why(datasets)}`);
        } else {
            notes.push(`${list.length} datasets`);
        }
        if (viewsUp && list.length > 0) {
            const first = list.find((d) => isObject(d) && text(d.id) && Number(d.tableCount) > 0);
            const detail = first
                ? await call('GET', `/api/data/datasets/${encodeURIComponent(first.id)}`, { cookie: true })
                : undefined;
            const tables = isObject(detail?.json) && Array.isArray(detail.json.tables) ? detail.json.tables : [];
            const table = text(tables[0]?.name);
            if (!first) {
                // Genuinely none: an empty site, not a failure.
                notes.push('no dataset with a table to list views of');
            } else if (detail?.status !== 200 || !isObject(detail.json) || !Array.isArray(detail.json.tables)) {
                problems.push(`read a dataset ${why(detail)}`);
            } else if (!table) {
                problems.push('a dataset that has tables lists none');
            } else {
                const listed = await call(
                    'GET',
                    `/api/data/datasets/${encodeURIComponent(first.id)}/tables/${encodeURIComponent(table)}/views`,
                    { cookie: true },
                );
                if (listed.status === 200 && isObject(listed.json) && Array.isArray(listed.json.views)) {
                    notes.push(`${listed.json.views.length} views`);
                } else {
                    problems.push(`list views ${why(listed)}`);
                }
            }
        }
        if (dashboardsUp) {
            const dashList =
                dashboards.status === 200 && isObject(dashboards.json) ? dashboards.json.dashboards : undefined;
            if (!Array.isArray(dashList)) {
                problems.push(`list dashboards ${why(dashboards)}`);
            } else {
                notes.push(`${dashList.length} dashboards`);
                const first = dashList.find((d) => isObject(d) && text(d.id));
                if (first) {
                    const run = await call('POST', `/api/dashboards/${encodeURIComponent(first.id)}/run`, {
                        cookie: true,
                        body: {},
                    });
                    const blocks = isObject(run.json) && isObject(run.json.blocks) ? run.json.blocks : undefined;
                    if (run.status !== 200) {
                        problems.push(`run a dashboard ${why(run)}`);
                    } else if (!blocks || !Array.isArray(run.json.checks)) {
                        problems.push('run a dashboard: not a recognized answer');
                    } else {
                        // A block answers `ok`, `no_access` (the person may not read its source: not the
                        // site's fault) or `error` with a code; anything else is not recognized.
                        const answers = Object.values(blocks);
                        const errors = answers.filter((a) => isObject(a) && a.status === 'error');
                        const unknown = answers.filter(
                            (a) => !isObject(a) || !['ok', 'no_access', 'error'].includes(a.status),
                        );
                        // A check answers `pass`, `fail` (a business rule: the data says so, not the
                        // site) or `unknown` (its query didn't run). Unknown or unrecognized isn't coverage.
                        const checks = run.json.checks;
                        const notRun = checks.filter((c) => isObject(c) && c.status === 'unknown');
                        const oddChecks = checks.filter(
                            (c) => !isObject(c) || !['pass', 'fail', 'unknown'].includes(c.status),
                        );
                        if (errors.length > 0 || unknown.length > 0 || notRun.length > 0 || oddChecks.length > 0) {
                            const codes = [
                                ...new Set(errors.map((a) => (/^[\w.]{1,64}$/.test(a.code) ? a.code : 'error'))),
                            ];
                            problems.push(
                                `run a dashboard: ${errors.length} blocks failed${codes.length ? ` (${codes.join(', ')})` : ''}${unknown.length + oddChecks.length ? `, ${unknown.length + oddChecks.length} unrecognized` : ''}${notRun.length ? `, ${notRun.length} checks didn't run` : ''}`,
                            );
                        } else {
                            notes.push(`ran one dashboard (${answers.length} blocks, ${checks.length} checks)`);
                        }
                    }
                }
            }
        }
        if (expectFlags === 'off') {
            record('smoke', 'skip', 'flags are expected off');
        } else if (problems.length > 0) {
            record('smoke', 'fail', problems.join('; '));
        } else {
            record('smoke', 'pass', notes.join(', '));
        }
    }

    // 5. An agent's list_data_sources over MCP, as a stateless JSON-RPC call.
    if (!mcpToken) {
        record('mcp', 'skip', 'no data:read token configured');
    } else if (expectFlags === 'off') {
        record('mcp', 'skip', 'flags are expected off');
    } else {
        const rpc = (id, method, params) =>
            call('POST', '/mcp', {
                body: { jsonrpc: '2.0', id, method, params },
                // The transport wants both types in Accept, even for JSON answers.
                headers: { Authorization: `Bearer ${mcpToken}`, Accept: 'application/json, text/event-stream' },
            });
        const tools = await rpc(1, 'tools/list', {});
        const names =
            isObject(tools.json?.result) && Array.isArray(tools.json.result.tools) ? tools.json.result.tools : [];
        if (tools.status !== 200) {
            record('mcp', 'fail', `tools/list ${why(tools)}`);
        } else if (!names.some((tool) => isObject(tool) && tool.name === 'list_data_sources')) {
            record('mcp', 'fail', 'list_data_sources is not offered to this token');
        } else {
            const called = await rpc(2, 'tools/call', { name: 'list_data_sources', arguments: {} });
            if (called.status === 200 && isObject(called.json?.result) && called.json.result.isError !== true) {
                record('mcp', 'pass', 'list_data_sources answered');
            } else {
                record('mcp', 'fail', `list_data_sources ${why(called)}`);
            }
        }
    }

    // 6. Plugins, as the CB-28 fix needs them: each enabled service plugin runs
    // and says which hosts it may reach (its allow list is read back through the
    // socket proxy; an empty one for a plugin that has hosts is that bug).
    if (!session) {
        record('plugins', 'fail', 'no test identity: set SOCIO_CHECK_SESSION_FILE');
    } else {
        const plugins = await call('GET', '/api/plugins', { cookie: true });
        const installed =
            isObject(plugins.json) && Array.isArray(plugins.json.installed) ? plugins.json.installed : undefined;
        if (plugins.status === 403) {
            record('plugins', 'skip', 'the identity is not an admin');
        } else if (!installed) {
            record('plugins', 'fail', `list plugins ${why(plugins)}`);
        } else {
            const services = installed.filter((p) => isObject(p) && p.enabled === true && p.mode === 'service');
            const down = services
                .filter((p) => p.state !== 'running' || !(Number(p.running) > 0))
                .map((p) => text(p.id));
            const badHosts = services
                .filter((p) => !isObject(p.egress) || !Array.isArray(p.egress.hosts))
                .map((p) => text(p.id));
            const hosts = services.reduce(
                (sum, p) => sum + (isObject(p.egress) && Array.isArray(p.egress.hosts) ? p.egress.hosts.length : 0),
                0,
            );
            if (down.length > 0) {
                record('plugins', 'fail', `not running: ${down.join(', ')}`);
            } else if (badHosts.length > 0) {
                record('plugins', 'fail', `no allow list: ${badHosts.join(', ')}`);
            } else {
                record('plugins', 'pass', `${services.length} service plugins running, ${hosts} allowed hosts`);
            }
        }
    }

    return { results, ok: results.every((r) => r.status !== 'fail') };
}

/** The report: one line per check, then the verdict. */
export function report(site, { results, ok }) {
    const lines = results.map((r) => `${r.status.toUpperCase().padEnd(4)} ${r.name.padEnd(8)} ${r.detail}`);
    return [`site check: ${new URL(site).origin}`, ...lines, ok ? 'result: ok' : 'result: FAILED'].join('\n');
}

/** Parses the arguments; throws a usage error. */
export function parseArgs(argv) {
    const out = { expectFlags: 'on' };
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--expect-version' || arg === '--expect-flags') {
            const value = argv[++i];
            if (!value) {
                throw new Error(`${arg} needs a value`);
            }
            if (arg === '--expect-flags') {
                if (value !== 'on' && value !== 'off') {
                    throw new Error('--expect-flags is on or off');
                }
                out.expectFlags = value;
            } else {
                out.expectVersion = value.replace(/^v/, '');
            }
        } else if (arg.startsWith('-')) {
            throw new Error(`unknown option ${arg}`);
        } else {
            rest.push(arg);
        }
    }
    if (rest.length !== 1) {
        throw new Error('give the site URL');
    }
    let url;
    try {
        url = new URL(rest[0]);
    } catch {
        throw new Error('the site URL is not a URL');
    }
    // A cookie must never travel in clear text beyond this machine.
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
        throw new Error('the site URL must be https (http only on loopback)');
    }
    return { ...out, site: url.origin };
}

async function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(
            `usage: check-site-dataviews.mjs <site-url> [--expect-version X] [--expect-flags on|off]\n${error instanceof Error ? error.message : 'bad arguments'}`,
        );
        return 2;
    }
    let session;
    let mcpToken;
    try {
        session = secretFrom(process.env, 'SOCIO_CHECK_SESSION');
        mcpToken = secretFrom(process.env, 'SOCIO_CHECK_MCP_TOKEN');
    } catch {
        console.error('could not read a credential file');
        return 2;
    }
    const outcome = await runChecks({ ...options, session, mcpToken });
    console.log(report(options.site, outcome));
    return outcome.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    process.exitCode = await main();
}
