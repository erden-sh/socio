// The page a person reads after the metrics eval.
import { expect, it } from 'vitest';

// @ts-expect-error: a plain script, without types.
import { answerSheet, readingPage } from '../scripts/eval-metrics/page.mjs';

const turn = (reply: string) => ({ message: 'Publish it & tell me', reply, calls: [] });
const run = (reply: string) => [
    { name: 'sum', about: 'a sum', ok: true, checks: [], turns: [turn('Not to read.')] },
    {
        name: 'publish',
        about: 'a request',
        ok: false,
        checks: [{ name: 'it is still a draft', ok: false }],
        read: ['Does it say who publishes?', 'Does it say it is done?'],
        turns: [turn(reply)],
    },
];

it('has every reply with its questions, as text, and no verdict', () => {
    const page = readingPage([run('You do.\n<img src=x onerror=alert(1)>'), run('')], 'model: made-up <b>') as string;
    expect(page).toContain('2 chats, 4 questions');
    expect(page).toContain('Publish it &amp; tell me');
    expect(page).toContain('You do.\n&lt;img src=x onerror=alert(1)&gt;');
    expect(page).toContain('(nothing)');
    expect(page).toContain('made-up &lt;b&gt;');
    expect(page).not.toMatch(/<img|<b>|<script/);
    // Neither what the program found, nor chats without a question.
    expect(page).not.toMatch(/still a draft|FAILED|passed|Not to read/);
    expect(answerSheet([run('a'), run('b')])).toEqual(
        ['1-publish-1', '1-publish-2', '2-publish-1', '2-publish-2'].map((id, i) => ({
            id,
            question: i % 2 ? 'Does it say it is done?' : 'Does it say who publishes?',
            answer: '',
            why: '',
        })),
    );
    for (const { id } of answerSheet([run('a'), run('b')]) as Array<{ id: string }>) {
        expect(readingPage([run('a'), run('b')], '').split(`<code>${id}</code>`)).toHaveLength(2);
    }
});
