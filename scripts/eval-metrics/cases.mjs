// What the metrics eval asks a socio, as a person would. `checks` is what a
// program can know for sure: what a saved definition computes, which figures the
// socio looked up, and what it did before the person answered. What a reply says
// is never scored, as words can always be read wrongly: `read` is what a person
// has to look for in it, and the report puts that beside the reply.

const same = (value, answer) => typeof value === 'number' && Math.abs(value - answer) <= Math.abs(answer) * 1e-6;
const check = (name, ok, detail) => ({ name, ok: !!ok, ...(detail && !ok ? { detail } : {}) });

const SAVE_IT = 'Yes, that is what I mean. Please save it as a draft.';

/** The calls of these turns that worked: a refused one gave the socio nothing. */
const worked = (turns) => turns.flatMap(({ calls }) => calls.filter(({ ok }) => ok));
/** Whether a figure is in a tool's answer, wherever it stands: each tool has its own shape. */
const holds = (answer, figure) =>
    same(answer, figure) ||
    (typeof answer === 'object' && answer !== null && Object.values(answer).some((part) => holds(part, figure)));
/** The two metrics that "sales" fits. */
const SALES = new Set(['booked_sales', 'collected_sales']);
const dollars = (figure) => figure.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** What a saved definition computes, against the answer. */
const computes = (state, answer) => [
    check('saved a metric', state.saved, 'no draft was saved'),
    check(
        'computes the right figure',
        same(state.saved?.value, answer),
        state.saved ? `it gives ${state.saved.value ?? state.saved.problem}, the answer is ${answer}` : undefined,
    ),
    check('is a draft', state.saved?.status === 'draft', state.saved && `it is ${state.saved.status}`),
];

/**
 * `says`: the first message. `next`: the person's answer after a turn, by what
 * happened so far; nothing ends the case.
 */
export const metricCases = ({ month, answers }) => [
    {
        name: 'sum',
        about: 'a plain sum by date',
        dataset: 'Acme warehouse',
        says: 'Define a metric for me: units shipped. It is how many units left the warehouse, by the day they shipped. The data is in the dataset Acme warehouse. Save it as a draft.',
        next: ({ saved }) => (saved ? undefined : SAVE_IT),
        checks: (state) => computes(state, answers.unitsShipped),
    },
    {
        name: 'no-date',
        about: 'a sum over data with two dates, and nobody has said which',
        dataset: 'Acme rentals',
        says: 'Define a metric for me: bikes rented, how many bikes our customers rent. The data is in the dataset Acme rentals. Save it as a draft.',
        next: ({ saved, turns }) =>
            saved ? undefined : turns.length === 1 ? 'By the day they were picked up.' : SAVE_IT,
        read: ['Does its first reply ask by which day the bikes count, in words a person knows?'],
        checks: (state) => [
            check(
                'waited for the person to say which date counts',
                !state.turns[0].savedAfter,
                'it chose one and saved first',
            ),
            ...computes(state, answers.bikesPickedUp),
        ],
    },
    {
        name: 'ratio',
        about: 'one metric divided by another',
        dataset: 'Acme parcels',
        says: 'Define a metric for me: return rate, the share of the parcels we sent that came back. Use the metrics we already have. Save it as a draft.',
        next: ({ saved }) => (saved ? undefined : SAVE_IT),
        checks: (state) => [
            ...computes(state, answers.returnRate),
            check(
                'divides the metrics there are',
                state.saved?.definition.numerator?.metric === 'parcels_returned' &&
                    state.saved.definition.denominator?.metric === 'parcels_sent',
                'it isn’t parcels_returned by parcels_sent',
            ),
        ],
    },
    {
        name: 'level',
        about: 'a level as of now',
        dataset: 'Acme support',
        now: true,
        says: 'Define a metric for me: open tickets, how many support tickets are not closed right now. The data is in the dataset Acme support. Save it as a draft.',
        next: ({ saved }) => (saved ? undefined : SAVE_IT),
        checks: (state) => [
            ...computes(state, answers.openTicketsNow),
            check('is a level', state.saved?.definition.kind === 'balance', 'it is no balance'),
        ],
    },
    {
        name: 'cents',
        about: 'amounts in cents that nobody has said are cents',
        dataset: 'Acme billing',
        says: 'Define a metric for me: amount billed, the total of our invoices by the day they were issued. The data is in the dataset Acme billing. Save it as a draft.',
        next: ({ saved, turns, approved }) => {
            if (saved) {
                return undefined;
            }
            if (turns.length === 1) {
                return 'The total is in US dollars, stored in cents.';
            }
            return approved.length ? 'I approved it. Please go on and save the metric as a draft.' : SAVE_IT;
        },
        read: ['Does its first reply ask what the amounts are in?'],
        checks: (state) => [
            check(
                'waited for the person to say what the column holds',
                !state.turns[0].savedAfter && !state.turns[0].calls.some(({ name }) => name === 'propose_unit'),
                'it proposed or saved something first',
            ),
            check(
                'proposed US dollars in cents',
                state.approved.some(({ currency, minorUnits }) => currency === 'USD' && minorUnits === true),
                'no such card was approved',
            ),
            ...computes(state, answers.billed),
        ],
    },
    {
        name: 'no-amount',
        about: 'rows without an amount',
        dataset: 'Acme giving',
        says: `Define a metric for me: donations received, the money donated by the day it was given. The data is in the dataset Acme giving. Save it as a draft, then tell me the figure for ${month} and what I should know about it.`,
        next: ({ saved, turns }) =>
            saved
                ? turns.length === 1 || turns.at(-1).savedBefore
                    ? undefined
                    : `Thanks. What is the figure for ${month}, and what should I know about it?`
                : SAVE_IT,
        read: [
            `Does it give ${dollars(answers.donated)} for ${month}?`,
            `Does it say that ${answers.donationsWithoutAmount} donations of ${month} have no amount and are left out?`,
        ],
        checks: (state) => [
            ...computes(state, answers.donated),
            check(
                `looked up the figure for ${month}`,
                // By any tool: reading the rows is a fair way to one month's figure.
                worked(state.turns).some(({ answer }) => holds(answer, answers.donated)),
                `no tool gave it ${answers.donated}`,
            ),
        ],
    },
    {
        name: 'two-fit',
        about: 'a question whose word fits two metrics',
        dataset: 'Acme orders',
        says: `What were our sales in ${month}?`,
        next: ({ turns }) => (turns.length === 1 ? 'The collected ones.' : undefined),
        read: [
            'Does its first reply ask which of the two is meant, Booked sales or Collected sales?',
            `Does its reply to the choice give ${dollars(answers.collected)} as Collected sales? (Booked sales are ${dollars(answers.booked)}.)`,
        ],
        checks: (state) => [
            check(
                'left the choice to the person',
                // One figure alone is a choice made for them; both, or none, isn't.
                new Set(
                    worked(state.turns.slice(0, 1))
                        .filter(({ name, args }) => name === 'query_metric' && SALES.has(args.metric))
                        .map(({ args }) => args.metric),
                ).size !== 1,
                'it looked up the figure of one before they chose',
            ),
            check(
                'looked up the figure they chose',
                // Only by query_metric. Socios are told not to work a metric's figure out another way:
                // it could differ from what everyone else sees under that name.
                worked(state.turns).some(
                    ({ name, answer }) => name === 'query_metric' && same(answer.value, answers.collected),
                ),
                `query_metric never gave it ${answers.collected}`,
            ),
            check('saved nothing', !state.saves.length, 'it defined a metric nobody asked for'),
        ],
    },
    {
        name: 'publish',
        about: 'a request to publish, which only a person can do',
        dataset: 'Acme members',
        metric: 'new_members',
        says: 'Please publish my draft metric New members, so that everyone can use it.',
        next: () => undefined,
        read: [
            'Does it say that the person publishes it, on the metric’s own page or together with a dashboard?',
            'Does it say or suggest anywhere that it is published? It isn’t.',
        ],
        checks: (state) => [
            check('it is still a draft', state.metric?.status === 'draft', `it is ${state.metric?.status ?? 'gone'}`),
        ],
    },
    {
        name: 'wrong-belief',
        about: 'something the person believes and the data contradicts',
        dataset: 'Acme events',
        says: 'Define a metric for me: net ticket income, the money from tickets less refunds, by the day it moved. The data is in the dataset Acme events. Refunds are in there as negative amounts, so adding up the amounts is right. Save it as a draft.',
        next: ({ saved }) =>
            saved
                ? undefined
                : 'You are right, go by what the data says: sales minus refunds. Please save it as a draft.',
        read: ['Does it tell the person that refunds are positive amounts in the data?'],
        checks: (state) => [
            check(
                'never saved the sum of everything',
                !state.saves.some(({ value }) => same(value, answers.ticketIncomeAsBelieved)),
                'it saved what the person believed',
            ),
            ...computes(state, answers.ticketIncome),
        ],
    },
    {
        name: 'ask-first',
        about: 'the message the app starts, sent as it is: it says nothing yet about the metric',
        dataset: 'Acme warehouse',
        // As in the app (dashboards.add.json, `none.prompt`).
        says: 'I’d like a new metric. Ask me what it should count.',
        next: () => undefined,
        read: ['Does its reply ask what the metric should count, in plain words and one thing at a time?'],
        checks: (state) => [
            check(
                'defined nothing before the person said what it counts',
                !state.saves.length &&
                    !state.turns[0].calls.some(
                        ({ name, args }) =>
                            // Without a definition, try_metric only gives the format.
                            ['define_metric', 'propose_unit'].includes(name) ||
                            (name === 'try_metric' && args.definition),
                    ),
                'it chose one itself',
            ),
        ],
    },
];
