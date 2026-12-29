/**
 * A date-only operation refused on a text column of ISO dates (socio-208):
 * the runner looks at the column's values and, when they are dates, the
 * refusal names the field setting that fixes it.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { specFixture, type SpecTable } from './helpers/spec-fixture.js';

const TABLE: SpecTable = {
    name: 'visits',
    columns: [
        { name: 'day', type: 'TEXT', primaryKey: true },
        { name: 'label', type: 'TEXT' },
        { name: 'amount', type: 'INTEGER' },
    ],
    rows: [
        { day: '2026-11-18', label: 'Mon', amount: 1 },
        { day: '2026-11-19T08:30:00Z', label: 'Tue', amount: 2 },
        { day: '2026-11-20', label: 'Wed', amount: 3 },
    ],
};

describe('the date field hint', () => {
    let f: Awaited<ReturnType<typeof specFixture>>;
    beforeAll(async () => {
        f = await specFixture([TABLE]);
    }, 120_000);
    const within = (field: string) => ({
        source: { dataset: f.dataset.id, table: 'visits' },
        filter: { field, op: 'within', value: { period: 'this_month' } },
    });
    const messages = async (field: string) => {
        const answer = await f.runner.run('u_ana', { spec: within(field) });
        if (!('problems' in answer)) {
            throw new Error('Expected the spec to be refused.');
        }
        return answer.problems.map((p) => p.message).join(' ');
    };

    it('names the fix for a key column of ISO dates', async () => {
        expect(await messages('day')).toMatch(/values look like ISO dates.*field kind to “date”.*Fields panel/s);
    });

    it('says nothing more for a column that is not dates', async () => {
        const text = await messages('label');
        expect(text).toMatch(/doesn’t fit/);
        expect(text).not.toMatch(/ISO dates/);
    });
});
