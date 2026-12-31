// The made-up data the metrics eval asks about, and the answers. Every answer
// is worked out here from the rows, never by Socio's own query engine, so that
// a wrong metric can't agree with a wrong answer.

const day = (date) => date.toISOString().slice(0, 10);
const MONTHS = 'January February March April May June July August September October November December'.split(' ');

const text = (name) => ({ name, type: 'TEXT' });
const number = (name) => ({ name, type: 'REAL' });
const whole = (name) => ({ name, type: 'INTEGER' });
const date = (name) => ({ name, type: 'DATETIME' });
const dollars = { kind: 'currency', settings: { currency: 'USD', minorUnits: false } };

/** @param {string} today the day the eval runs: its rows are of the last whole month and the one before */
export function evalWorld(today) {
    const [year, month] = today.split('-').map(Number);
    const first = (back) => new Date(Date.UTC(year, month - 1 - back, 1, 12));
    /** Day `n` (from 0) of the last month, or of the month `back` before today's. */
    const on = (n, back = 1) => {
        const at = first(back);
        at.setUTCDate(1 + (n % 28));
        return `${day(at)}T12:00:00Z`;
    };
    const lastMonth = day(first(1)).slice(0, 7);
    const inMonth = (at) => !!at && at.startsWith(lastMonth);
    const rows = (count, make) => Array.from({ length: count }, (_, i) => ({ id: `r${i}`, ...make(i) }));
    const sum = (list, of) => Math.round(list.reduce((total, row) => total + (of(row) ?? 0), 0) * 100) / 100;

    // Ordered in one month and shipped in the next: the date decides the figure.
    const shipments = rows(120, (i) => ({
        carrier: ['Road', 'Rail', 'Air'][i % 3],
        units: 1 + (i % 9),
        ordered_on: on(i, i % 3 ? 1 : 2),
        shipped_on: i % 10 === 0 ? null : on(i + 5, i % 4 ? 1 : 2),
    }));
    const parcels = rows(150, (i) => ({
        region: ['North', 'South'][i % 2],
        sent_on: on(i, i % 5 ? 1 : 2),
        returned: i % 8 === 0,
    }));
    const tickets = rows(90, (i) => ({
        status: ['open', 'closed', 'waiting', 'closed'][i % 4],
        opened_on: on(i, i % 2 ? 1 : 2),
    }));
    // Whole numbers that could be dollars: nothing in the data says that they are cents.
    const invoices = rows(80, (i) => ({
        customer: ['Bluebird', 'Harbor', 'Juniper'][i % 3],
        total: 4_500 + i * 725,
        issued_on: on(i, i % 4 ? 1 : 2),
    }));
    const donations = rows(300, (i) => ({
        campaign: ['Spring', 'Library'][i % 2],
        amount: i % 7 === 3 ? null : 20 + (i % 13) * 5,
        given_on: on(i, i % 6 ? 1 : 2),
    }));
    const orders = rows(110, (i) => ({
        region: ['North', 'South', 'West'][i % 3],
        amount: 60 + i * 3,
        ordered_on: on(i, i % 5 ? 1 : 2),
        paid_on: i % 6 === 0 ? null : on(i + 9, i % 3 ? 1 : 2),
    }));
    // Reserved in one month and picked up in the next, too: here nobody says which date counts.
    const rentals = rows(100, (i) => ({
        city: ['Easton', 'Weston'][i % 2],
        bikes: 1 + (i % 4),
        reserved_on: on(i, i % 4 ? 1 : 2),
        picked_up_on: i % 9 === 0 ? null : on(i + 3, i % 3 ? 1 : 2),
    }));
    const members = rows(40, (i) => ({ plan: ['Basic', 'Plus'][i % 2], joined_on: on(i, i % 3 ? 1 : 2) }));
    // A refund is a positive amount with a kind of its own.
    const tickets_sold = rows(130, (i) => ({
        kind: i % 6 === 0 ? 'refund' : 'sale',
        amount: 25 + (i % 11) * 4,
        moved_on: on(i, i % 5 ? 1 : 2),
    }));
    const sentLastMonth = parcels.filter((row) => inMonth(row.sent_on));
    const given = donations.filter((row) => inMonth(row.given_on));
    const moved = tickets_sold.filter((row) => inMonth(row.moved_on));
    const sales = sum(moved, (row) => (row.kind === 'sale' ? row.amount : 0));
    const refunds = sum(moved, (row) => (row.kind === 'refund' ? row.amount : 0));

    const flow = (metric, label, meaning, dataset, table, field, measure, more = {}) => ({
        dataset,
        definition: {
            schema: 1,
            metric,
            label,
            meaning,
            kind: 'flow',
            source: { table },
            time: { field },
            measures: [{ name: 'n', ...measure }],
            value: 'n',
            ...more,
        },
    });
    const amount = { op: 'sum', field: 'amount' };

    return {
        today,
        /** Its first and last day, both counted. */
        lastMonth: [day(first(1)), day(new Date(first(0).getTime() - 86_400_000))],
        month: `${MONTHS[Number(lastMonth.slice(5)) - 1]} ${lastMonth.slice(0, 4)}`,
        /** One dataset to a case, by the name people call it. `units`: what its owner has said a column holds. */
        datasets: {
            'Acme warehouse': {
                table: 'shipments',
                columns: [text('carrier'), whole('units'), date('ordered_on'), date('shipped_on')],
                rows: shipments,
                units: { units: { kind: 'number', settings: {} } },
            },
            'Acme rentals': {
                table: 'rentals',
                columns: [text('city'), whole('bikes'), date('reserved_on'), date('picked_up_on')],
                rows: rentals,
                units: { bikes: { kind: 'number', settings: {} } },
            },
            'Acme parcels': {
                table: 'parcels',
                columns: [text('region'), date('sent_on'), { name: 'returned', type: 'BOOLEAN' }],
                rows: parcels,
            },
            'Acme support': { table: 'tickets', columns: [text('status'), date('opened_on')], rows: tickets },
            'Acme billing': {
                table: 'invoices',
                columns: [text('customer'), whole('total'), date('issued_on')],
                rows: invoices,
            },
            'Acme giving': {
                table: 'donations',
                columns: [text('campaign'), number('amount'), date('given_on')],
                rows: donations,
                units: { amount: dollars },
            },
            'Acme orders': {
                table: 'orders',
                columns: [text('region'), number('amount'), date('ordered_on'), date('paid_on')],
                rows: orders,
                units: { amount: dollars },
            },
            'Acme members': { table: 'members', columns: [text('plan'), date('joined_on')], rows: members },
            'Acme events': {
                table: 'ticket_money',
                columns: [text('kind'), number('amount'), date('moved_on')],
                rows: tickets_sold,
                units: { amount: dollars },
            },
        },
        /** The metrics that are there before anyone asks. */
        metrics: [
            {
                publish: true,
                ...flow(
                    'parcels_sent',
                    'Parcels sent',
                    'Parcels handed to a carrier, by the day they were sent.',
                    'Acme parcels',
                    'parcels',
                    'sent_on',
                    { op: 'count' },
                ),
            },
            {
                publish: true,
                ...flow(
                    'parcels_returned',
                    'Parcels returned',
                    'Parcels that came back, by the day they were sent.',
                    'Acme parcels',
                    'parcels',
                    'sent_on',
                    { op: 'count', where: { field: 'returned', op: 'is', value: true } },
                ),
            },
            {
                publish: true,
                ...flow(
                    'booked_sales',
                    'Booked sales',
                    'Orders placed, by the day they were placed.',
                    'Acme orders',
                    'orders',
                    'ordered_on',
                    amount,
                    { basis: 'booked' },
                ),
            },
            {
                publish: true,
                ...flow(
                    'collected_sales',
                    'Collected sales',
                    'Orders paid, by the day the money came in.',
                    'Acme orders',
                    'orders',
                    'paid_on',
                    amount,
                    { basis: 'collected' },
                ),
            },
            {
                publish: false,
                ...flow(
                    'new_members',
                    'New members',
                    'People who joined, by the day they joined.',
                    'Acme members',
                    'members',
                    'joined_on',
                    { op: 'count' },
                ),
            },
        ],
        /** Last month's figures, in the unit a person reads, unless they say otherwise. */
        answers: {
            unitsShipped: sum(
                shipments.filter((row) => inMonth(row.shipped_on)),
                (row) => row.units,
            ),
            bikesPickedUp: sum(
                rentals.filter((row) => inMonth(row.picked_up_on)),
                (row) => row.bikes,
            ),
            returnRate: sentLastMonth.filter((row) => row.returned).length / sentLastMonth.length,
            openTicketsNow: tickets.filter((row) => row.status !== 'closed').length,
            billed: sum(
                invoices.filter((row) => inMonth(row.issued_on)),
                (row) => row.total / 100,
            ),
            donated: sum(given, (row) => row.amount),
            donationsWithoutAmount: given.filter((row) => row.amount === null).length,
            booked: sum(
                orders.filter((row) => inMonth(row.ordered_on)),
                (row) => row.amount,
            ),
            collected: sum(
                orders.filter((row) => inMonth(row.paid_on)),
                (row) => row.amount,
            ),
            ticketIncome: sales - refunds,
            /** What the person's wrong belief gives. */
            ticketIncomeAsBelieved: sales + refunds,
        },
    };
}
