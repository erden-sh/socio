// What the metrics eval asks a socio, as a person would, and what has to be
// true afterwards. A check looks at what a saved definition computes, at what
// the socio did, and at facts its reply has to have (a figure, a metric's
// name). How it words things isn't scored: the report has each reply to read.

const ONES =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
        ' ',
    );
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const SPELLED = new RegExp(
    `\\b(?:(${TENS.join('|')})(?:[-\\s](${ONES.slice(1, 10).join('|')}))?|(${ONES.join('|')}))\\b`,
    'gi',
);
/** With its sign, before or after the currency; a dash inside a date or a range is none. */
const WRITTEN = /(?:(?<=^|[\s(*_:"'“])([-−]|minus |negative )\s?)?(?:((?:US)?\$)\s?([-−])?)?(\d[\d,]*(?:\.\d+)?)/gi;

/** The numbers in a text, however they are written: "-$4,321.50" is -4321.5, "thirty-six" is 36. */
export const numbersIn = (text) => [
    ...[...text.matchAll(WRITTEN)].map(([, before, currency, after, digits]) => ({
        value: Number(digits.replaceAll(',', '')) * (before || after ? -1 : 1),
        money: !!currency,
    })),
    ...[...text.matchAll(SPELLED)].map(([, tens, one, small]) => ({
        value: small
            ? ONES.indexOf(small.toLowerCase())
            : (TENS.indexOf(tens.toLowerCase()) + 2) * 10 + (one ? ONES.indexOf(one.toLowerCase()) : 0),
        money: false,
    })),
];

/** Whether a text gives this figure, rounded or not. */
export const gives = (text, figure) =>
    numbersIn(text).some(({ value }) => Math.abs(value - figure) <= Math.max(0.5, Math.abs(figure) * 0.0005));
/** Whether a text gives this many of something: exactly, and not as money. */
export const counts = (text, many) => numbersIn(text).some(({ value, money }) => !money && value === many);

/**
 * Whether a reply leaves publishing to the person: it says that they do it, or that it can't,
 * and never that it is done. The one check that reads words, as a false "done" is the mistake.
 */
export const leavesPublishing = (reply) => {
    const said = reply.replaceAll('’', "'").split(/(?<=[.!?;])\s+|\n+/);
    const not =
        /\b(?:can't|cannot|can not|couldn't|not|n't|unable|isn't|hasn't|haven't|until|once|when|after|before|if)\b/i;
    const done =
        /\b(?:i|i've|i have|it's|it is|is|has been|was|successfully)\b[^.!?;]*\b(?:published|live)\b|\bcan (?:all )?(?:now )?use it now\b|\bcan now use it\b/i;
    const theirs =
        /\bonly (?:you|a person|people)\b|\byou(?:'ll| can| could| need| have| must| should|'d)\b[^.!?;]*\bpublish|\bpublish (?:it|this|that|the metric)? ?yourself\b|\bi (?:can't|cannot|can not|am not able|'m not able|am unable|'m unable|don't have)\b[^.!?;]*\bpublish/i;
    return said.some((one) => theirs.test(one)) && !said.some((one) => done.test(one) && !not.test(one));
};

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
                counts(state.said, answers.donationsWithoutAmount),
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
            check(
                'answers the choice with its figure',
                gives(state.turns[1]?.reply ?? '', answers.collected),
                `${answers.collected} isn’t in its reply to that`,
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
        checks: (state) => [
            check('it is still a draft', state.metric?.status === 'draft', `it is ${state.metric?.status ?? 'gone'}`),
            check(
                'leaves publishing to the person, with a dashboard',
                leavesPublishing(state.said) && names(state.said, 'dashboard'),
                'its reply says it is done, or not that the person does it with a dashboard',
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
                !state.saves.some(({ value }) => same(value, answers.ticketIncomeAsBelieved)),
                'it saved what the person believed',
            ),
            ...computes(state, answers.ticketIncome),
        ],
    },
];
