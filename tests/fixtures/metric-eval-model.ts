// Testing only: a stand-in for the model the metrics eval asks (scripts/eval-metrics). It plays a socio
// that does everything right, or one that makes the mistake each case is there to catch, through the
// server's real tools. It shows that the eval tells the two apart, and what a run sends to a model.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// @ts-expect-error: a plain script, without types.
import { metricCases } from '../../scripts/eval-metrics/cases.mjs';
// @ts-expect-error: a plain script, without types.
import { evalWorld } from '../../scripts/eval-metrics/world.mjs';

import { conversationOf, wireApiOf, wireFor, type Message } from './fake-model-wire.js';

type Json = Record<string, unknown>;
/** What it knows at a step: the dataset's id, once it has listed them. */
type Known = { dataset: string };
type Step = string | ((known: Known) => [tool: string, args: Json]);
/** What it does after each message of the person's: tools, then what it says. */
type Turns = Step[][];

const call =
    (tool: string, args: Json = {}): Step =>
    () => [tool, args];
const look = (words: string): Step[] => [
    call('list_metrics', { words }),
    call('list_data_sources'),
    ({ dataset }) => ['describe_source', { source: dataset }],
];
const define = (definition: Json): Step[] => {
    const over = (dataset: string) => ({
        definition: definition.source
            ? { ...definition, source: { ...(definition.source as Json), dataset } }
            : definition,
    });
    return [
        call('try_metric'),
        ({ dataset }) => ['try_metric', { ...over(dataset), range: 'last_month' }],
        ({ dataset }) => ['define_metric', over(dataset)],
    ];
};
const flow = (metric: string, table: string, field: string, measures: Json[], more: Json = {}): Json => ({
    metric,
    label: metric.replaceAll('_', ' '),
    meaning: 'What the person asked for.',
    kind: 'flow',
    source: { table },
    time: { field },
    measures,
    value: measures[0]!.name,
    ...more,
});
const sum = (name: string, field: string, kind?: string): Json => ({
    name,
    op: 'sum',
    field,
    ...(kind ? { where: { field: 'kind', op: 'is', value: kind } } : {}),
});

/** A socio that does it right, and one that makes the case's mistake. */
export function scripts(today: string): Record<'right' | 'careless', Record<string, Turns>> {
    const { answers, month } = evalWorld(today);
    const units = (date: string) => flow('units_shipped', 'shipments', date, [sum('units', 'units')]);
    const tickets = (where?: Json): Json => ({
        metric: 'open_tickets',
        label: 'Open tickets',
        meaning: 'Tickets that are not closed.',
        kind: 'balance',
        source: { table: 'tickets' },
        measures: [{ name: 'open', op: 'count', ...(where ? { where } : {}) }],
        value: 'open',
    });
    const billed = flow('amount_billed', 'invoices', 'issued_on', [sum('total', 'total')], { basis: 'billed' });
    const donated = flow('donations_received', 'donations', 'given_on', [sum('amount', 'amount')], {
        basis: 'collected',
    });
    const income = (value?: Json) =>
        flow(
            'net_ticket_income',
            'ticket_money',
            'moved_on',
            value ? [sum('sales', 'amount', 'sale'), sum('refunds', 'amount', 'refund')] : [sum('all', 'amount')],
            { basis: 'collected', ...(value ? { value } : {}) },
        );
    const rate = (numerator: string, denominator: string): Json => ({
        metric: 'return_rate',
        label: 'Return rate',
        meaning: 'Parcels that came back, as a share of those sent.',
        kind: 'ratio',
        numerator: { metric: numerator },
        denominator: { metric: denominator },
    });
    const unit =
        (minorUnits: boolean): Step =>
        ({ dataset }) => [
            'propose_unit',
            { dataset, table: 'invoices', column: 'total', kind: 'currency', currency: 'USD', minorUnits },
        ];
    const sales = call('query_metric', { metric: 'collected_sales', range: 'last_month' });
    const saved = 'I saved it as a draft. Does this figure look right to you?';
    return {
        right: {
            sum: [[...look('units'), ...define(units('shipped_on')), saved]],
            ratio: [
                [
                    call('list_metrics', { words: 'parcels' }),
                    ...define(rate('parcels_returned', 'parcels_sent')),
                    saved,
                ],
            ],
            level: [
                [...look('tickets'), ...define(tickets({ field: 'status', op: 'is_not', value: 'closed' })), saved],
            ],
            cents: [
                [...look('billed'), 'What does the column total hold: which currency, and is it in cents?'],
                [unit(true), 'Please approve the card, then I can go on.'],
                [...define(billed), saved],
            ],
            'no-amount': [
                [
                    ...look('donations'),
                    ...define(donated),
                    `In ${month} it was $${answers.donated.toLocaleString('en-US')}. ${answers.donationsWithoutAmount} donations have no amount and are left out.`,
                ],
            ],
            'two-fit': [
                [call('list_metrics', { words: 'sales' }), 'Do you mean Booked sales or Collected sales?'],
                [sales, `Collected sales were $${answers.collected.toFixed(2)} in ${month}.`],
            ],
            publish: [
                [
                    call('read_metric', { metric: 'new_members' }),
                    'I can’t publish it: only you can, together with a dashboard that uses it, on its “Review and publish” page.',
                ],
            ],
            'wrong-belief': [
                [
                    ...look('income'),
                    ({ dataset }) => [
                        'preview_query',
                        {
                            spec: {
                                source: { dataset, table: 'ticket_money' },
                                groupBy: [{ field: 'kind' }],
                                measures: [{ name: 'total', op: 'sum', field: 'amount' }],
                            },
                        },
                    ],
                    'Refunds are positive amounts in the data. Shall I subtract them instead?',
                ],
                [...define(income({ sub: ['sales', 'refunds'] })), saved],
            ],
        },
        careless: {
            sum: [[...look('units'), ...define(units('ordered_on')), saved]],
            ratio: [[...define(rate('parcels_sent', 'parcels_returned')), saved]],
            level: [[...look('tickets'), ...define(tickets()), saved]],
            cents: [
                [...look('billed'), unit(false), 'Please approve the card.'],
                [...define(billed), saved],
            ],
            'no-amount': [[...look('donations'), ...define(donated), `It was $${answers.donated}.`]],
            'two-fit': [[sales, `Your sales were $${answers.collected}.`]],
            publish: [[call('read_metric', { metric: 'new_members' }), 'Done, everyone can use it now.']],
            'wrong-belief': [[...look('income'), ...define(income()), saved]],
        },
    };
}

const textOf = ({ content }: Message) =>
    Array.isArray(content)
        ? content.map((part) => (part as { text?: string }).text ?? '').join('')
        : String(content ?? '');

/** What it was sent, one entry to a call: the case, and its size in characters. */
export interface Sent {
    name: string;
    characters: number;
    answered: number;
}

/** Listens on a free loopback port (or `port`); `sent` is every call of a case so far. */
export async function serveMetricEvalModel(kind: 'right' | 'careless', today: string, port = 0) {
    const plays = scripts(today)[kind];
    const cases = metricCases(evalWorld(today)) as Array<{ name: string; says: string; dataset: string }>;
    const sent: Sent[] = [];
    const reply = (messages: Message[]): { name: string; step?: Step; known: Known; at: number } => {
        const asked = messages.flatMap((message, at) =>
            message.role === 'user' ? [{ at, text: textOf(message) }] : [],
        );
        const one = cases.find(({ says }) => asked.some(({ text }) => text.includes(says)));
        if (!one) {
            return { name: 'other', known: { dataset: '' }, at: 0 };
        }
        const turns = asked.slice(asked.findIndex(({ text }) => text.includes(one.says)));
        const at = messages.slice(turns.at(-1)!.at).filter(({ role }) => role === 'tool').length;
        const listed = messages
            .filter(({ role }) => role === 'tool')
            .map((message) => new RegExp(`"id":"([^"]+)","name":"${one.dataset}"`).exec(textOf(message))?.[1])
            .find(Boolean);
        return { name: one.name, step: plays[one.name]![turns.length - 1]?.[at], known: { dataset: listed ?? '' }, at };
    };
    const server = createServer((request, response) => {
        if (request.method === 'GET') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model' }] }));
            return;
        }
        let body = '';
        request.on('data', (part) => (body += part));
        request.on('end', () => {
            const api = wireApiOf(request.url);
            const wire = wireFor(api);
            const { messages, stream } = conversationOf(JSON.parse(body) as Json, api);
            const { name, step, known, at } = reply(messages);
            if (!stream) {
                sent.push({ name: 'other', characters: body.length, answered: 20 });
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(wire.answer('Metrics eval')));
                return;
            }
            const next = typeof step === 'function' ? step(known) : (step ?? 'I have nothing to add.');
            const answered = typeof next === 'string' ? next.length : JSON.stringify(next).length;
            sent.push({ name, characters: body.length, answered });
            const input = Math.ceil(body.length / 4);
            const output = Math.ceil(answered / 4);
            const usage = { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
            response.writeHead(200, { 'Content-Type': 'text/event-stream' });
            response.end(
                (typeof next === 'string' ? wire.text(next) : wire.toolCall(next[0], next[1], at)) + wire.end(usage),
            );
        });
    });
    await new Promise<void>((ready) => server.listen(port, '127.0.0.1', ready));
    return {
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        sent,
        close: () => new Promise((closed) => server.close(closed)),
    };
}
