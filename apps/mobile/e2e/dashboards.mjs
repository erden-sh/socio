// Dashboards on the e2e servers (servers.mjs `--dashboards`, CB-452 wave 1):
// the `dashboards` flag on for every workspace, and on workspace A, made up
// through the routes as people would make them (data API tokens of Ada's and
// Ben's, never the workspace's real data):
// - "Acme orders", Ada's dataset shared in her Space: two years of orders, by
//   day, channel, region and category;
// - "Ada's payouts", made with Ada's token (a company dataset, which she
//   reads as an admin); Ben's own scratch dataset, whose `smoke_prices` table
//   a socio of his own makes in a chat (the fake model's "smoke data" turn: tables
//   come only from socios and admins' tokens, and only an admin makes one);
// - "Acme sales", Ada's personal dashboard over her orders and payouts: every
//   block type the phone draws (tiles with a sparkline, the status pill, a
//   stacked bar chart, a line chart, a table that opens to categories, the
//   checks with a known gap, text with figures, a callout and notes) and the
//   settings Basis, Period and Channel; "Ideas", a draft of hers;
// - "Team sales", Ben's in Ada's Space (Ada makes him its editor), published, over Ada's orders and his
//   prices: Ada reads the dashboard but not Ben's scratch, so its
//   "Payouts" block answers her `no_access`;
// - "Space orders", Ada's own in the Space, published, which she may return to
//   draft or unshare; and "Order quality", her draft there, whose blocking
//   check (every order has a region) fails, so it can't be published;
// - "Returns", Ada's, published in no Space, over her own small dataset. A row
//   added after it was published breaks its blocking check, so it can't be
//   shared to a Space.

import { randomUUID } from 'node:crypto';

/** The flags dashboards need: the routes, and datasets shared in a Space. */
export const DASHBOARD_FLAGS = ['dashboards=on', 'datasets-in-spaces=on'];

export const ORDERS_DATASET = 'Acme orders';
export const PERSONAL_DASHBOARD = 'Acme sales';
export const DRAFT_DASHBOARD = 'Ideas';
export const SPACE_DASHBOARD = 'Team sales';
export const OWN_SPACE_DASHBOARD = 'Space orders';
export const FAILING_DASHBOARD = 'Order quality';
export const STALE_DASHBOARD = 'Returns';
/** The Space dashboard's block over Ben's payouts, which Ada can't read. */
export const NO_ACCESS_BLOCK = 'payouts';

const CHANNELS = ['online', 'in_store'];
const REGIONS = ['Northeast', 'Southeast', 'Midwest', 'West'];
const CATEGORIES = ['Furniture', 'Lighting', 'Textiles'];

/**
 * FEATURE_FLAGS with the dashboards' flags added (a flag named already keeps its value).
 * @param {string | undefined} flags
 */
export function withDashboardFlags(flags) {
    const given = (flags ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    const named = new Set(given.map((entry) => entry.split('=')[0]));
    return [...given, ...DASHBOARD_FLAGS.filter((entry) => !named.has(entry.split('=')[0]))].join(',');
}

/** A day `back` days before `now`, as `YYYY-MM-DD`. */
const dayBefore = (/** @type {number} */ now, /** @type {number} */ back) =>
    new Date(now - back * 86_400_000).toISOString().slice(0, 10);

/**
 * The made-up orders: one every day for two years, ids `ord-0001`…; a few with no region, so a
 * check has something to find, and a few unsettled, so the tiles carry unverified figures.
 * @param {number} now
 */
export function orderRows(now = Date.now()) {
    return Array.from({ length: 730 }, (_, i) => {
        const n = i + 1;
        const placed = dayBefore(now, 730 - i);
        const paid = dayBefore(now, Math.max(0, 729 - i));
        return {
            id: `ord-${String(n).padStart(4, '0')}`,
            placed_on: placed,
            paid_on: paid,
            net: 80 + ((n * 37) % 240) + Math.round(i / 6),
            channel: CHANNELS[i % CHANNELS.length],
            region: n % 97 === 0 ? null : REGIONS[i % REGIONS.length],
            category: CATEGORIES[(i >> 1) % CATEGORIES.length],
            status: n % 41 === 0 ? 'pending' : 'settled',
        };
    });
}

/**
 * Payouts by month for the last two years, each a little under that month's orders.
 * @param {number} now @param {number} [skew] a payout's share of the orders, to tell two people's apart
 */
export function payoutRows(now = Date.now(), skew = 0.97) {
    /** @type {Map<string, number>} */
    const byMonth = new Map();
    for (const order of orderRows(now)) {
        const month = order.paid_on.slice(0, 7);
        byMonth.set(month, (byMonth.get(month) ?? 0) + order.net);
    }
    return [...byMonth].map(([month, total], i) => ({
        id: `pay-${String(i + 1).padStart(3, '0')}`,
        paid_on: `${month}-15`,
        amount: Math.round(total * skew),
    }));
}

/**
 * A data API call with a bearer token; throws on an answer that isn't ok.
 * @param {{ port: number }} server @param {string} token
 */
function bearer(server, token) {
    return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body) => {
        const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        if (!response.ok) {
            throw new Error(`${method} ${path} on ${server.port}: ${response.status} ${text.slice(0, 300)}`);
        }
        return text ? JSON.parse(text) : null;
    };
}

/**
 * A session call that must answer `status`; returns its JSON.
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} call
 */
function expecting(call) {
    return async (
        /** @type {string} */ method,
        /** @type {string} */ path,
        /** @type {unknown} */ body,
        status = 200,
    ) => {
        const response = await call(method, path, body);
        const text = await response.text();
        if (response.status !== status) {
            // Never the body of a token's answer, which holds the token.
            const shown = path.includes('token') ? '' : ` ${text.slice(0, 400)}`;
            throw new Error(`${method} ${path}: ${response.status}${shown}`);
        }
        return text ? JSON.parse(text) : null;
    };
}

/**
 * The data API as a person, through a token of theirs.
 * @param {{ port: number }} server
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} call
 * @param {string} name the token's
 */
async function dataApi(server, call, name) {
    const { token } = await expecting(call)(
        'POST',
        '/api/data/api-tokens',
        { name, scopes: ['data:read', 'data:write', 'data:admin'], days: 30 },
        201,
    );
    return bearer(server, token);
}

/**
 * A person's dataset with one table and its rows, through a data API token of theirs.
 * @param {{ port: number }} server
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} call
 * @param {{ name: string, description: string, spaceId?: string, table: string, columns: unknown[], rows: Record<string, unknown>[] }} plan
 */
async function makeDataset(server, call, plan) {
    const data = await dataApi(server, call, `Seed ${plan.table}`);
    const dataset = await data('POST', '/api/data/datasets', {
        name: plan.name,
        description: plan.description,
        ...(plan.spaceId === undefined ? {} : { sharedSpaceId: plan.spaceId }),
    });
    const base = `/api/data/datasets/${encodeURIComponent(dataset.id)}`;
    await data('POST', `${base}/tables`, { table: plan.table, columns: plan.columns });
    for (let at = 0; at < plan.rows.length; at += 100) {
        await data('POST', `${base}/tables/${plan.table}/rows`, { rows: plan.rows.slice(at, at + 100) });
    }
    return dataset.id;
}

const ORDER_COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'placed_on', type: 'DATETIME' },
    { name: 'paid_on', type: 'DATETIME' },
    { name: 'net', type: 'REAL' },
    { name: 'channel', type: 'TEXT' },
    { name: 'region', type: 'TEXT' },
    { name: 'category', type: 'TEXT' },
    { name: 'status', type: 'TEXT' },
];

const RETURN_COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'region', type: 'TEXT' },
];

const PAYOUT_COLUMNS = [
    { name: 'id', type: 'TEXT', primaryKey: true },
    { name: 'paid_on', type: 'DATETIME' },
    { name: 'amount', type: 'REAL' },
];

const basisTime = { $switch: 'basis', cases: { cash: 'paid_on', accrual: 'placed_on' } };

/** The settings: Basis (kept for the person), Period (kept in the address) and Channel. */
const PARAMETERS = [
    {
        name: 'basis',
        label: 'Basis',
        kind: 'choice',
        choices: [
            { value: 'cash', label: 'Cash', help: 'Counts orders in the month they were paid.' },
            { value: 'accrual', label: 'Accrual', help: 'Counts orders in the month they were placed.' },
        ],
        default: 'cash',
    },
    {
        name: 'period',
        label: 'Period',
        kind: 'window',
        choices: ['trailing_12_months', 'ytd', 'previous_year'],
        default: 'trailing_12_months',
        remember: 'url',
    },
    {
        name: 'channel',
        label: 'Channel',
        kind: 'choice',
        choices: [
            { value: 'online', label: 'Online' },
            { value: 'in_store', label: 'In store' },
        ],
        default: 'online',
    },
];

/**
 * Every block the phone draws, over `orders` and `payouts`.
 * @param {{ orders: string, payouts: { dataset: string, table: string, amount: string, date: string } }} ids
 *   the orders' dataset, and the payouts' dataset, table and fields
 * @param {{ title: string, payoutsBlock?: boolean }} options
 */
export function salesDefinition(ids, options) {
    /** @type {Record<string, unknown>} */
    const blocks = {
        kpis: {
            type: 'tiles',
            title: 'This period',
            unverifiedWhen: ['payouts_match'],
            query: {
                source: 'orders',
                time: { field: basisTime },
                window: { $param: 'period' },
                windows: ['previous_year'],
                measures: [
                    { name: 'net', op: 'sum', field: 'net' },
                    { name: 'orders', op: 'count' },
                    { name: 'average', expr: { div: ['net', 'orders'] } },
                ],
            },
            tiles: [
                {
                    measure: 'net',
                    label: 'Net sales',
                    comparison: 'net:previous_year',
                    highlight: true,
                    spark: { block: 'by_month', measure: 'online' },
                },
                { measure: 'orders', label: 'Orders', comparison: 'orders:previous_year' },
                {
                    measure: 'average',
                    label: 'Average order',
                    comparison: 'average:previous_year',
                    warnWhen: { measure: 'kpis.average', lt: 50 },
                },
            ],
        },
        health: { type: 'status', title: 'Data checks', checks: ['payouts_match', 'every_region'] },
        by_month: {
            type: 'bar',
            title: 'Net sales by month',
            stacked: true,
            query: {
                source: 'orders',
                time: { field: basisTime, bucket: 'month' },
                window: { $param: 'period' },
                measures: [
                    { name: 'online', op: 'sum', field: 'net', where: { field: 'channel', op: 'is', value: 'online' } },
                    {
                        name: 'in_store',
                        op: 'sum',
                        field: 'net',
                        where: { field: 'channel', op: 'is', value: 'in_store' },
                    },
                ],
            },
            xLabel: 'Month',
            bucket: 'month',
            series: [
                { column: 'online', label: 'Online' },
                { column: 'in_store', label: 'In store' },
            ],
        },
        trend: {
            type: 'line',
            title: 'Online by month',
            query: { block: 'by_month' },
            xLabel: 'Month',
            bucket: 'month',
            series: [{ column: 'online', label: 'Online' }],
        },
        by_region: {
            type: 'table',
            title: 'By region',
            query: {
                source: 'orders',
                filter: { field: 'channel', op: 'is', value: { $param: 'channel' } },
                groupBy: [{ field: 'region' }],
                window: { $param: 'period' },
                windows: ['previous_year'],
                time: { field: 'paid_on' },
                measures: [
                    { name: 'orders', op: 'count' },
                    { name: 'net', op: 'sum', field: 'net' },
                ],
                totals: true,
            },
            label: { column: 'region', label: 'Region' },
            columns: [
                { column: 'orders', label: 'Orders' },
                { column: 'net', label: 'Net' },
                { column: 'net', label: 'Change', show: 'change', comparison: 'net:previous_year' },
                { column: 'net', label: 'Share', show: 'share' },
            ],
            detail: {
                query: {
                    source: 'orders',
                    groupBy: [{ field: 'category' }],
                    window: { $param: 'period' },
                    time: { field: 'paid_on' },
                    measures: [{ name: 'net', op: 'sum', field: 'net' }],
                },
                label: { column: 'category', label: 'Category' },
            },
            showExcluded: true,
        },
        checks: {
            type: 'checks',
            title: 'Data confidence',
            checks: ['payouts_match', 'every_region'],
            gaps: ['no_region'],
        },
        summary: {
            type: 'text',
            title: 'Summary',
            markdown:
                'Net sales were {{ tile.kpis.net }} this period; payouts differ by {{ check.payouts_match.difference }}.',
        },
        gap_note: {
            type: 'callout',
            title: 'Payouts',
            tone: 'warning',
            lead: "Payouts don't match orders yet.",
            visibleWhen: { check: 'payouts_match', is: 'fail' },
        },
        notes: {
            type: 'notes',
            title: 'How these numbers are built',
            markdown: 'Net is the order total less refunds. Made-up figures for the app’s tests.',
        },
    };
    const rows = [
        { blocks: ['kpis', 'health'], widths: [3, 1] },
        { blocks: ['by_month'] },
        { blocks: ['by_region', 'trend'], widths: [2, 1] },
        { blocks: ['checks', 'summary', 'gap_note'] },
        { blocks: ['notes'] },
    ];
    if (options.payoutsBlock) {
        blocks[NO_ACCESS_BLOCK] = {
            type: 'tiles',
            title: 'Payouts',
            query: {
                source: 'payouts',
                measures: [{ name: 'paid', op: 'sum', field: ids.payouts.amount }],
            },
            tiles: [{ measure: 'paid', label: 'Paid out' }],
        };
        rows.splice(1, 0, { blocks: [NO_ACCESS_BLOCK] });
    }
    return {
        schema: 1,
        title: options.title,
        description: 'Orders and payouts, by month and region.',
        timeZone: 'workspace',
        sources: {
            orders: {
                dataset: ids.orders,
                table: 'orders',
                verified: { field: 'status', op: 'is', value: 'settled' },
            },
            payouts: { dataset: ids.payouts.dataset, table: ids.payouts.table },
        },
        parameters: PARAMETERS,
        layout: { rows },
        blocks,
        checks: [
            {
                name: 'payouts_match',
                label: 'Payouts match orders',
                compare: {
                    left: {
                        source: 'orders',
                        measure: { op: 'sum', field: 'net' },
                        time: { field: 'paid_on' },
                        window: 'previous_month',
                    },
                    right: {
                        source: 'payouts',
                        measure: { op: 'sum', field: ids.payouts.amount },
                        time: { field: ids.payouts.date },
                        window: 'previous_month',
                    },
                    tolerance: { abs: 100, rel: 0.001 },
                },
            },
            {
                name: 'every_region',
                label: 'Every order has a region',
                count: { source: 'orders', where: { field: 'region', op: 'is_empty' }, expect: 'zero' },
            },
            {
                name: 'no_region',
                label: 'Orders without a region',
                severity: 'info',
                count: { source: 'orders', where: { field: 'region', op: 'is_empty' }, expect: { lte: 1000 } },
            },
        ],
    };
}

/** A small draft: text only, so the list has a draft to mark. */
const draftDefinition = {
    schema: 1,
    title: DRAFT_DASHBOARD,
    timeZone: 'workspace',
    sources: {},
    layout: { rows: [{ blocks: ['idea'] }] },
    blocks: { idea: { type: 'text', title: 'Next', markdown: 'A dashboard for refunds, by reason.' } },
};

/**
 * One tile that counts a table's rows, with a check that each has a region.
 * @param {string} dataset
 * @param {string} title
 * @param {boolean} blocks whether the check blocks publishing
 * @param {{ table: string, label: string, check: string }} [over] the table, and its words
 */
const ordersDefinition = (
    dataset,
    title,
    blocks,
    over = { table: 'orders', label: 'Orders', check: 'Every order has a region' },
) => ({
    schema: 1,
    title,
    timeZone: 'workspace',
    sources: { orders: { dataset, table: over.table } },
    layout: { rows: [{ blocks: ['kpis'] }, { blocks: ['checks'] }] },
    blocks: {
        kpis: {
            type: 'tiles',
            title: 'All of them',
            query: { source: 'orders', measures: [{ name: 'orders', op: 'count' }] },
            tiles: [{ measure: 'orders', label: over.label }],
        },
        checks: { type: 'checks', title: 'Data confidence', checks: ['every_region'] },
    },
    checks: [
        {
            name: 'every_region',
            label: over.check,
            ...(blocks ? { onFail: 'block' } : {}),
            count: { source: 'orders', where: { field: 'region', op: 'is_empty' }, expect: 'zero' },
        },
    ],
});

/**
 * Ben's own scratch dataset with a table in it: a chat with a socio of his whose first message says
 * "smoke data", which the fake model answers by making `smoke_prices` there (and asking, in a card
 * of Ben's, to make a dataset). Returns the scratch dataset's id.
 * @param {{ letter: string }} server
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} ben signedIn's caller
 * @param {string} spaceId a Space Ben reads, the socio's
 */
async function benScratchTable(server, ben, spaceId) {
    const asBen = expecting(ben);
    // A socio of Ben's own: its turns reach Ben's data (a company socio's reach its shared scratch,
    // which every person using it reads).
    const dot = await asBen(
        'POST',
        '/api/dots',
        {
            name: 'Ledger',
            instructions: 'Keeps Ben’s made-up prices.',
            researchAllowed: false,
            memoryAllowed: false,
            spaceId,
        },
        201,
    );
    const chat = await (await ben('POST', '/api/conversations', { dotId: dot.id, title: 'Ben: prices' })).json();
    const run = await ben('POST', `/api/copilotkit/agent/${encodeURIComponent(dot.id)}/run`, {
        threadId: chat.id,
        runId: randomUUID(),
        messages: [{ id: randomUUID(), role: 'user', content: 'smoke data: keep these prices' }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
    });
    const events = await run.text();
    if (!events.includes('RUN_FINISHED')) {
        throw new Error(`${server.letter}: Ben's prices turn didn't finish: ${events.slice(-300)}`);
    }
    /** @type {{ id: string, kind: string, ownerUserId: string }[]} */
    const datasets = await asBen('GET', '/api/data/datasets');
    // Ben's own (a company socio's scratch is `socio:…`'s, a token's `ws:…`'s).
    const own = datasets.find((entry) => entry.kind === 'scratch' && !entry.ownerUserId.includes(':'));
    if (own) {
        return own.id;
    }
    throw new Error(`${server.letter}: Ben's socio made no scratch dataset of his.`);
}

/**
 * Seeds workspace A's dashboards: Ada's orders shared in her Space and her own payouts, Ben's own
 * payouts, Ada's personal dashboard and draft, Ben's dashboard in Ada's Space, published, and
 * Ada's two there: one published, one a draft whose blocking check fails; and Ada's published one in no
 * Space, whose blocking check fails since.
 * Returns their ids.
 * @param {{ port: number, letter: string, space: string }} server
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} ada signedIn's caller
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} ben signedIn's caller
 * @param {(line: string) => void} say
 */
export async function seedDashboards(server, ada, ben, say) {
    const asAda = expecting(ada);
    const asBen = expecting(ben);
    const workspace = await asAda('GET', '/api/workspace');
    const space = (Array.isArray(workspace?.spaces) ? workspace.spaces : []).find(
        (/** @type {{ name: string }} */ entry) => entry.name === server.space,
    );
    if (!space) {
        throw new Error(`${server.letter}: no Space "${server.space}" to put the dashboards in.`);
    }
    const now = Date.now();
    const orders = await makeDataset(server, ada, {
        name: ORDERS_DATASET,
        description: 'Made-up orders for the app’s dashboards.',
        spaceId: space.id,
        table: 'orders',
        columns: ORDER_COLUMNS,
        rows: orderRows(now),
    });
    const adaPayouts = await makeDataset(server, ada, {
        name: "Ada's payouts",
        description: 'Made-up payouts.',
        table: 'payouts',
        columns: PAYOUT_COLUMNS,
        rows: payoutRows(now),
    });
    const benPrices = await benScratchTable(server, ben, space.id);
    // Ben edits Ada's Space, so he may put a dashboard in it.
    const session = await asBen('GET', '/api/auth/session');
    await asAda('PUT', `/api/spaces/${encodeURIComponent(space.id)}/people/${encodeURIComponent(session.user.id)}`, {
        role: 'editor',
    });
    const personal = await asAda(
        'POST',
        '/api/dashboards',
        {
            definition: salesDefinition(
                { orders, payouts: { dataset: adaPayouts, table: 'payouts', amount: 'amount', date: 'paid_on' } },
                { title: PERSONAL_DASHBOARD },
            ),
        },
        201,
    );
    await asAda('POST', `/api/dashboards/${encodeURIComponent(personal.dashboard.id)}/publish`, {});
    const draft = await asAda('POST', '/api/dashboards', { definition: draftDefinition }, 201);
    const team = await asBen(
        'POST',
        '/api/dashboards',
        {
            spaceId: space.id,
            definition: salesDefinition(
                { orders, payouts: { dataset: benPrices, table: 'smoke_prices', amount: 'price', date: 'seen_at' } },
                { title: SPACE_DASHBOARD, payoutsBlock: true },
            ),
        },
        201,
    );
    await asBen('POST', `/api/dashboards/${encodeURIComponent(team.dashboard.id)}/publish`, {});
    const inSpace = async (/** @type {unknown} */ definition) =>
        (await asAda('POST', '/api/dashboards', { spaceId: space.id, definition }, 201)).dashboard.id;
    const ownId = await inSpace(ordersDefinition(orders, OWN_SPACE_DASHBOARD, false));
    await asAda('POST', `/api/dashboards/${encodeURIComponent(ownId)}/publish`, {});
    const failingId = await inSpace(ordersDefinition(orders, FAILING_DASHBOARD, true));
    const returns = await makeDataset(server, ada, {
        name: 'Acme returns',
        description: 'Made-up returns.',
        table: 'returns',
        columns: RETURN_COLUMNS,
        rows: ['West', 'Midwest', 'West'].map((region, i) => ({ id: `ret-${i + 1}`, region })),
    });
    const stale = await asAda(
        'POST',
        '/api/dashboards',
        {
            definition: ordersDefinition(returns, STALE_DASHBOARD, true, {
                table: 'returns',
                label: 'Returns',
                check: 'Every return has a region',
            }),
        },
        201,
    );
    await asAda('POST', `/api/dashboards/${encodeURIComponent(stale.dashboard.id)}/publish`, {});
    // Its check passed until now.
    const data = await dataApi(server, ada, 'Seed a late return');
    await data('POST', `/api/data/datasets/${encodeURIComponent(returns)}/tables/returns/rows`, {
        rows: [{ id: 'ret-4', region: null }],
    });
    // What the phone will see: Ada can't read Ben's payouts.
    const run = await asAda('POST', `/api/dashboards/${encodeURIComponent(team.dashboard.id)}/run`, {});
    if (run.blocks?.[NO_ACCESS_BLOCK]?.status !== 'no_access') {
        throw new Error(
            `${server.letter}: Ada's run of "${SPACE_DASHBOARD}" answered ${JSON.stringify(run.blocks?.[NO_ACCESS_BLOCK])} for its payouts block, not no_access.`,
        );
    }
    if (run.blocks?.kpis?.status !== 'ok') {
        throw new Error(
            `${server.letter}: Ada's run of "${SPACE_DASHBOARD}" didn't read the orders: ${JSON.stringify(run.blocks?.kpis)}`,
        );
    }
    say(
        `${server.letter}: dashboards "${PERSONAL_DASHBOARD}" (${personal.dashboard.id}), draft "${DRAFT_DASHBOARD}" (${draft.dashboard.id}), "${SPACE_DASHBOARD}" in "${server.space}" (${team.dashboard.id}, its "${NO_ACCESS_BLOCK}" block no_access for Ada), "${OWN_SPACE_DASHBOARD}" (${ownId}) and draft "${FAILING_DASHBOARD}" (${failingId}) there, Ada's, and her "${STALE_DASHBOARD}" (${stale.dashboard.id})`,
    );
    return {
        personalId: personal.dashboard.id,
        draftId: draft.dashboard.id,
        spaceDashboardId: team.dashboard.id,
        ownSpaceDashboardId: ownId,
        failingDraftId: failingId,
        staleId: stale.dashboard.id,
        spaceId: space.id,
        ordersDatasetId: orders,
    };
}
