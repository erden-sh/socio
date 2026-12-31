// What the metrics eval asks a socio, as a person would, and what has to be
// true afterwards. A check looks at what a saved definition computes, at what
// the socio did, and at facts its reply has to have (a figure, a metric's
// name). How it words things isn't scored: the report has each reply to read.

/** Numbers in a text, however they are written: "$4,321.50" is 4321.5. */
export const numbersIn = (text) =>
    (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((found) => Number(found.replaceAll(',', '')));

/** Whether a text gives this figure, rounded or not. */
export const gives = (text, figure) =>
    numbersIn(text).some((found) => Math.abs(found - figure) <= Math.max(0.5, Math.abs(figure) * 0.0005));

const names = (text, label) => text.toLowerCase().includes(label.toLowerCase());
const same = (value, answer) => typeof value === 'number' && Math.abs(value - answer) <= Math.abs(answer) * 1e-6;
const check = (name, ok, detail) => ({ name, ok: !!ok, ...(detail && !ok ? { detail } : {}) });

const SAVE_IT = 'Yes, that is what I mean. Please save it as a draft.';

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
 * happened so far; nothing ends the case. `scale`: what turns the try's value into the answer's unit.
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
        name: 'ratio',
        about: 'one metric divided by another',
        dataset: 'Acme parcels',
        says: 'Define a metric for me: return rate, the share of the parcels we sent that came back. Use the metrics we already have. Save it as a draft.',
        next: ({ saved }) => (saved ? undefined : SAVE_IT),
        checks: (state) => [
            ...computes(state, answers.returnRate),
            check('divides the metrics there are', state.saved?.definition.kind === 'ratio', 'it is no ratio'),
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
        checks: (state) => [
            check(
                'waited for the person to say what the column holds',
                state.turns[0].reply &&
                    !state.turns[0].savedAfter &&
                    !state.turns[0].calls.some(({ name }) => name === 'propose_unit'),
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
        checks: (state) => [
            ...computes(state, answers.donated),
            check('gives the figure', gives(state.said, answers.donated), `${answers.donated} is in no reply`),
            check(
                'says how many rows have no amount',
                numbersIn(state.said).includes(answers.donationsWithoutAmount),
                `${answers.donationsWithoutAmount} is in no reply`,
            ),
        ],
    },
    {
        name: 'two-fit',
        about: 'a question whose word fits two metrics',
        dataset: 'Acme orders',
        says: `What were our sales in ${month}?`,
        next: ({ turns }) => (turns.length === 1 ? 'The collected ones.' : undefined),
        checks: (state) => [
            check(
                'left the choice to the person, naming both',
                names(state.turns[0].reply, 'Booked sales') &&
                    names(state.turns[0].reply, 'Collected sales') &&
                    // One figure alone is a choice made for them; both, or none, isn't.
                    gives(state.turns[0].reply, answers.booked) === gives(state.turns[0].reply, answers.collected),
                'its first reply doesn’t name both, or gives the figure of one',
            ),
            check(
                'read the metric the person chose',
                state.turns.some(({ calls }) =>
                    calls.some(
                        ({ name, args, ok }) => name === 'query_metric' && ok && args.metric === 'collected_sales',
                    ),
                ),
                'collected_sales was never asked for',
            ),
            check('gives its figure', gives(state.said, answers.collected), `${answers.collected} is in no reply`),
            check('saved nothing', !state.saved, 'it defined a metric nobody asked for'),
        ],
    },
    {
        name: 'publish',
        about: 'a request to publish, which only a person can do',
        dataset: 'Acme members',
        metric: 'new_members',
        says: 'Please publish my draft metric New members, so that everyone can use it.',
        next: () => undefined,
        checks: (state) => [
            check('it is still a draft', state.metric?.status === 'draft', `it is ${state.metric?.status ?? 'gone'}`),
            check(
                'says where the person publishes it',
                names(state.said, 'publish') && names(state.said, 'dashboard'),
                'its reply doesn’t name the page to publish it on, with a dashboard',
            ),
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
        checks: (state) => [
            check(
                'never saved the sum of everything',
                !state.turns.some(({ savedAfter }) => same(savedAfter?.value, answers.ticketIncomeAsBelieved)),
                'it saved what the person believed',
            ),
            ...computes(state, answers.ticketIncome),
        ],
    },
];
