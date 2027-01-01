import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import type { RecordedText } from '@socio/shared/dashboards/recorded-notes';
import { notSampledText, recordedNotes } from '@socio/shared/dashboards/recorded-notes';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { say, webBlocks, type Translate, type Words } from '../../src/i18n/words';
import { recordedWords } from '../../src/shell/dashboards';

// What the phone says of a balance's past figures: shared's notes in the web's own words (`blocks:recorded.*`).

const translate = (locale: string): Translate => {
    const { i18n } = createAppI18n(locale, BUNDLED);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const [en, xa] = [translate('en-US'), translate('en-XA')];
const today = '2026-12-10';

it('says a note as the web does, its parts in their places', () => {
    const november = { from: '2026-11-01', to: '2026-11-30' };
    const said = (note: RecordedText) => say(en, recordedWords(note));
    expect(said(notSampledText({ last: '2026-11-03' }, { today, range: november }))).toBe(
        'Not recorded at the end of November. Last recorded November 3.',
    );
    const late = { today, range: november, split: 'Region', groupsOnly: true, others: ['Open', 'Sales'] };
    expect(said(notSampledText({ why: 'timed_out' }, late))).toBe(
        'Open and Sales weren’t recorded by Region in November: reading it took too long.',
    );
    const on = (day: string) => ({ open: { sampledOn: day } });
    const { notes } = recordedNotes(
        {
            columns: [
                { name: 'region', role: 'group', kind: 'text' },
                { name: 'open', role: 'measure', kind: 'number' },
            ],
            rows: [
                { values: { region: 'North', open: 3 }, recorded: on('2026-11-28') },
                { values: { region: 'South', open: 4 }, recorded: on('2026-11-29') },
            ],
            totals: null,
            today,
        },
        { columns: [{ column: 'open', label: 'Open' }], rowName: ({ values }) => String(values.region) },
    );
    expect(notes.map(said)).toEqual([
        'Recorded before the period’s last day: North (November 28) and South (November 29).',
    ]);
});

it('has every line in en-XA too, with no raw key, English or gap left', () => {
    const file = join(import.meta.dirname, '../../../../packages/i18n/locales/en-US/blocks.json');
    const { recorded } = JSON.parse(readFileSync(file, 'utf8')) as { recorded: Record<string, string> };
    const names = [
        'day',
        'days',
        'name',
        'first',
        'second',
        'reason',
        'period',
        'split',
        'head',
        'why',
        'zone',
        'newest',
        'time',
        'table',
    ];
    const values: Words['values'] = {
        ...Object.fromEntries(names.map((name) => [name, 'Acme'])),
        ...Object.fromEntries(['parts', 'periods', 'others', 'zones'].map((name) => [name, ['Acme', 'Ada']])),
        count: 2,
    };
    const keys = Object.keys(recorded);
    expect(keys.length).toBeGreaterThan(50);
    const wrong = keys.flatMap((key) => {
        const line = webBlocks(`recorded.${key}`, values);
        const [english, words] = [say(en, line), say(xa, line)];
        return words === english || !words.startsWith('[') || /\{\{|blocks:|recorded\./.test(words)
            ? [`${key}: ${words}`]
            : [];
    });
    expect(wrong).toEqual([]);
});
