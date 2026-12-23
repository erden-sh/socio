import { expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { failedAnswer, parseArgs, report, requestFor, runEval, summarize } from '../scripts/eval-socio-dashboard.mjs';

// The socio dashboard eval, against a stand-in site: no network.

const frames = (events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
const call = (id: string, name: string, content: unknown) => [
    { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: name },
    { type: 'TOOL_CALL_RESULT', toolCallId: id, content: JSON.stringify(content) },
];
const turn = (...calls: unknown[][]) => [
    { type: 'RUN_STARTED' },
    ...calls.flat(),
    { type: 'TEXT_MESSAGE_START', messageId: 'm' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'I made a draft.\nOpen Dashboards.' },
    { type: 'RUN_FINISHED' },
];

function site(events: unknown[], makesDraft: boolean) {
    const seen: Array<{ method: string; path: string; cookie: string | null }> = [];
    let ran = false;
    const fetchImpl = async (url: URL | string, init: RequestInit = {}) => {
        const { pathname } = new URL(String(url));
        const method = init.method ?? 'GET';
        seen.push({ method, path: pathname, cookie: new Headers(init.headers).get('cookie') });
        if (pathname === '/api/dashboards') {
            return Response.json({
                dashboards: [
                    { id: 'db_old', title: 'Old', status: 'draft' },
                    ...(ran && makesDraft ? [{ id: 'db_new', title: 'Listing changes', status: 'draft' }] : []),
                ],
            });
        }
        if (pathname === '/api/conversations') {
            return Response.json({ id: 'chat1' });
        }
        ran = true;
        return new Response(frames(events), { headers: { 'Content-Type': 'text/event-stream' } });
    };
    return { fetchImpl, seen };
}

it('reports a draft made by a turn whose tool calls all worked', async () => {
    const { fetchImpl, seen } = site(
        turn(
            call('1', 'read_docs', { outcome: 'found' }),
            call('2', 'validate_dashboard', { ok: true, problems: [] }),
            call('3', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({
        drafts: [{ id: 'db_new', title: 'Listing changes' }],
        toolCalls: 3,
        failedCalls: 0,
        readDocs: true,
        firstLine: 'I made a draft.',
    });
    expect(report('https://a.example.test', found)).toMatchObject({ ok: true });
    // Read-only apart from the chat and the run: no delete, and the cookie goes with each request.
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
        'GET /api/dashboards',
        'POST /api/conversations',
        'POST /api/copilotkit/agent/soc/run',
        'GET /api/dashboards',
    ]);
    expect(seen.every((s) => s.cookie === 'sid=1')).toBe(true);
});

it('counts failed tool calls and fails a run that made no draft', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'validate_dashboard', { ok: false, problems: [{ path: '$.layout', message: 'Required' }] }),
            call('2', 'create_dashboard', { outcome: 'error', code: 'dashboards.invalid' }),
        ),
        false,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({
        drafts: [],
        failedCalls: 1,
        failedTools: ['create_dashboard'],
        checkFindings: 1,
    });
    const verdict = report('https://a.example.test', found);
    expect(verdict.ok).toBe(false);
    expect(verdict.text).toMatch(/draft dashboard: no/);
});

it('passes a socio that fixes what validate_dashboard found, then creates the draft', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'validate_dashboard', {
                ok: false,
                problems: [{ path: '$.blocks.per_month', message: 'Unrecognized key: "yLabel"' }],
            }),
            call('2', 'validate_dashboard', { ok: true, problems: [] }),
            call('3', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({ failedCalls: 0, checkFindings: 1 });
    const verdict = report('https://a.example.test', found);
    expect(verdict.ok).toBe(true);
    expect(verdict.text).toMatch(/checks that found problems: 1/);
});

it('passes a run whose failed call the socio recovered from with a later call of the same tool', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'data_query', { error: 'Input validation failed for tool data_query' }),
            call('2', 'data_query', { columns: ['n'], rows: [[3]] }),
            call('3', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({ failedCalls: 1, unrecoveredCalls: 0 });
    const verdict = report('https://a.example.test', found);
    expect(verdict.ok).toBe(true);
    expect(verdict.text).toMatch(/failed: 1 \(data_query\), not recovered: 0/);
});

it('counts preview_dashboard finding an invalid definition as a finding, not a failure', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'preview_dashboard', {
                outcome: 'error',
                code: 'dashboards.invalid',
                problems: [{ path: '$.blocks.per_month', message: 'Unrecognized key' }],
            }),
            call('2', 'validate_dashboard', { ok: true, problems: [] }),
            call('3', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({ failedCalls: 0, unrecoveredCalls: 0, checkFindings: 1 });
    expect(report('https://a.example.test', found).ok).toBe(true);
});

it('still fails preview_dashboard refusing for another reason', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'preview_dashboard', { outcome: 'error', code: 'dashboards.forbidden', problems: [] }),
            call('2', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({ failedCalls: 1, unrecoveredCalls: 1, checkFindings: 0 });
    expect(report('https://a.example.test', found).ok).toBe(false);
});

it('still fails a check tool that refused', async () => {
    const { fetchImpl } = site(
        turn(
            call('1', 'validate_dashboard', {
                outcome: 'error',
                code: 'dashboards.not_found',
                error: 'No such source',
            }),
            call('2', 'create_dashboard', { dashboard: { id: 'db_new' } }),
        ),
        true,
    );
    const found = await runEval({
        site: 'https://a.example.test',
        session: 'sid=1',
        socio: 'soc',
        dataset: 'ds1',
        fetchImpl,
    });
    expect(found).toMatchObject({ failedCalls: 1, checkFindings: 0 });
    expect(report('https://a.example.test', found).ok).toBe(false);
});

it('reads answers, events and arguments', () => {
    expect(failedAnswer('{"ok":false}')).toBe(true);
    expect(failedAnswer('{"outcome":"not_found"}')).toBe(true);
    expect(failedAnswer('{"ok":true,"problems":[]}')).toBe(false);
    expect(summarize([{ type: 'RUN_ERROR', message: 'boom' }])).toMatchObject({ error: 'boom', finished: false });
    expect(requestFor('ds1')).toMatch(/dataset ds1.*bar chart.*last month.*top categories/);
    expect(parseArgs(['https://a.example.test/x', '--socio', 's', '--dataset', 'd'])).toEqual({
        socio: 's',
        dataset: 'd',
        site: 'https://a.example.test',
    });
    expect(() => parseArgs(['http://a.example.test', '--socio', 's', '--dataset', 'd'])).toThrow(/https/);
    expect(() => parseArgs(['https://a.example.test', '--socio', 's'])).toThrow(/--dataset/);
});

it('fails a stream that ends before the run finishes, and a draft the turn did not make', async () => {
    const calls = [
        call('1', 'validate_dashboard', { ok: true, problems: [] }),
        call('2', 'create_dashboard', { dashboard: { id: 'db_new' } }),
    ];
    const full = turn(...calls);
    // The stream is cut after create_dashboard, before RUN_FINISHED.
    const cut = full.slice(
        0,
        full.findIndex((e) => (e as { type: string }).type === 'TEXT_MESSAGE_START'),
    );
    const args = { site: 'https://a.example.test', session: 'sid=1', socio: 'soc', dataset: 'ds1' };
    const early = await runEval({ ...args, fetchImpl: site(cut, true).fetchImpl });
    expect(early).toMatchObject({ finished: false, drafts: [{ id: 'db_new' }] });
    const early_ = report('https://a.example.test', early);
    expect(early_.ok).toBe(false);
    expect(early_.text).toMatch(/stream ended early/);

    // A draft appears in the list, but the turn's own create_dashboard answered another id (or failed).
    const other = await runEval({
        ...args,
        fetchImpl: site(turn(call('1', 'create_dashboard', { dashboard: { id: 'db_else' } })), true).fetchImpl,
    });
    expect(other.drafts).toEqual([]);
    expect(report('https://a.example.test', other).ok).toBe(false);
    const failedCreate = await runEval({
        ...args,
        fetchImpl: site(turn(call('1', 'create_dashboard', { outcome: 'error', code: 'dashboards.invalid' })), true)
            .fetchImpl,
    });
    expect(report('https://a.example.test', failedCreate).ok).toBe(false);
});
