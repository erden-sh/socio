/** What a project's files say in words (`words.ts`), and how they are read. */
import { expect, it } from 'vitest';

import { ERDEN_WORD_LIMITS, type ErdenProject, type ErdenProjectWords } from '@socio/shared/erden/api';
import { erdenExample } from '@socio/shared/erden/example';

import { wordsOf } from '../src/server/erden/words.js';

import { json, makeWorld } from './helpers/dv-e2e.js';

const HEAD = `@prefix : <https://example.com/words#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
`;
const words = (files: Record<string, string>, locale = 'en-US') =>
    wordsOf(Object.fromEntries(Object.entries(files).map(([file, text]) => [file, HEAD + text])), locale);

it('puts the example in words', () => {
    const read = wordsOf(erdenExample('https://example.com/words#'), 'en-US');
    expect(read.words.map(({ kind, name, label }) => [kind, name, label?.text])).toEqual([
        ['class', 'Customer', 'customer'],
        ['class', 'ActiveCustomer', 'active customer'],
        ['property', 'daysSinceLastOrder', 'days since the last order'],
    ]);
    expect(read.words[1]).toEqual({
        kind: 'class',
        name: 'ActiveCustomer',
        label: { text: 'active customer', lang: 'en' },
        meaning: { text: 'A customer who still buys from us.', lang: 'en' },
        also: [],
        kindOf: [{ text: 'customer', lang: 'en', word: 0 }],
        rules: [{ rule: 0 }],
        moreRules: 0,
    });
    expect(read.rules).toEqual([{ text: 'An active customer has a last order, at most 90 days ago.' }]);
    // The made-up customer, and what a property is said of.
    expect(read).toMatchObject({ moreWords: 0, rest: true });
});

it('leaves nothing for the files when words say it all', () => {
    expect(words({ 'a.ttl': ':Pen a owl:Class ; rdfs:label "pen" ; rdfs:comment "Writes." .' }).rest).toBe(false);
    expect(words({ 'a.shapes.ttl': ':R a sh:NodeShape ; sh:targetClass :Pen .' })).toMatchObject({
        words: [],
        rest: true,
    });
});

it('says so whenever it leaves something for the files', () => {
    const pen = ':Pen a owl:Class ; rdfs:label "pen" .';
    const rule = 'sh:targetClass :Pen ; sh:message "Writes."';
    const rest = (more: string) => words({ 'a.ttl': pen, 'a.shapes.ttl': more }).rest;
    expect(rest(`:R ${rule} ; sh:nodeKind sh:IRI .`)).toBe(false);
    expect(rest(`:R ${rule} ; sh:or ( :A :B ) .`)).toBe(true);
    expect(rest(`:R ${rule} . :S sh:targetClass :Ink ; sh:message "Flows." .`)).toBe(true);
    expect(rest(`:R ${rule} . :Pen rdfs:comment "${'x'.repeat(ERDEN_WORD_LIMITS.text + 1)}" .`)).toBe(true);
    expect(rest(`:Pen rdfs:subClassOf ${Array.from({ length: 21 }, (_, i) => `:K${i}`).join(', ')} .`)).toBe(true);
});

it('cuts no character in two', () => {
    const text = `${'x'.repeat(ERDEN_WORD_LIMITS.text - 1)}😀`;
    const [word] = words({ 'a.ttl': `:A a owl:Class ; rdfs:comment "${text}" .` }).words;
    expect(word!.meaning!.text).toBe(`${'x'.repeat(ERDEN_WORD_LIMITS.text - 1)}…`);
});

it('takes the reader’s language, then the same elsewhere, English, none, and any', () => {
    const label = (locale: string, ...labels: string[]) =>
        words({ 'a.ttl': `:A a owl:Class ; rdfs:label ${labels.join(', ')} .` }, locale).words[0]!.label;
    const all = ['"x"@fr', '"x"', '"x"@en-GB', '"x"@en', '"x"@es-MX', '"x"@es', '"x"@es-US'];
    expect(all.map((_, i) => label('es-US', ...all.slice(0, all.length - i))?.lang)).toEqual([
        'es-us',
        'es',
        'es-mx',
        'en',
        'en-gb',
        undefined,
        'fr',
    ]);
    expect(label('en-US', '"cliente"@es', '"customer"@en')?.text).toBe('customer');
});

it('shows every definition of a word, and a translation as none', () => {
    const { words: read } = words({
        'customers.ttl': `:Customer a owl:Class ; rdfs:label "customer"@en, "cliente"@es ; rdfs:comment "Bought something."@en .
            :Shop a owl:Class ; rdfs:label "shop"@en, "store"@en .`,
        'shops.ttl': ':Customer a owl:Class ; rdfs:label "customer"@en ; rdfs:comment "Has an account."@en .',
        'uses.ttl': ':Regular rdfs:subClassOf :Customer .',
    });
    expect(read.map(({ name, meaning, also }) => [name, meaning?.text, also])).toEqual([
        [
            'Customer',
            'Bought something.',
            [{ file: 'shops.ttl', labels: [], meanings: [{ text: 'Has an account.', lang: 'en' }] }],
        ],
        ['Shop', undefined, [{ file: 'customers.ttl', labels: [{ text: 'store', lang: 'en' }], meanings: [] }]],
        ['Regular', undefined, []],
    ]);
});

it('shows another meaning in a language the reader didn’t ask for, but no translation', () => {
    const files = {
        'a.ttl': ':A a owl:Class ; rdfs:comment "Bought something."@en, "Compró algo."@es .',
        'b.ttl': ':A rdfs:comment "Has an account."@en .',
        'c.ttl': ':A rdfs:comment "Bought something."@en .',
        'd.ttl': ':A rdfs:comment "A acheté."@fr .',
    };
    const { meaning, also } = words(files, 'es-US').words[0]!;
    expect(meaning!.text).toBe('Compró algo.');
    expect(also.map(({ file, meanings }) => [file, ...meanings.map(({ text }) => text)])).toEqual([
        ['b.ttl', 'Has an account.'],
        ['c.ttl'],
        ['d.ttl'],
    ]);
});

it('gives a word its own rules, then those of what it is a kind of, once each, round in circles too', () => {
    const read = words({
        'a.ttl': ':A rdfs:subClassOf :B . :B rdfs:subClassOf :A, :Outside ; rdfs:label "bee" .',
        'a.shapes.ttl': `:RA sh:targetClass :A ; sh:property [ sh:message "Of A." ], [ sh:property [ sh:message "Deep." ] ] .
            :RB sh:targetClass :B ; sh:message "Of B.", "Von B."@de .
            :Same sh:targetClass :A, :B ; sh:message "Both." .
            :Off sh:targetClass :A ; sh:message "Never." ; sh:deactivated true .
            :P a owl:ObjectProperty . :RP sh:targetSubjectsOf :P ; sh:message "Of P." .
            :Self a owl:Class, sh:NodeShape ; sh:message "Of itself." .`,
    });
    const said = Object.fromEntries(
        read.words.map(({ name, rules }) => [
            name,
            rules.map(({ rule, from }) => `${read.rules[rule]!.text}${from ? ` ${from.text}` : ''}`),
        ]),
    );
    expect(said).toEqual({
        A: ['Of A.', 'Deep.', 'Both.', 'Of B. bee'],
        B: ['Of B.', 'Both.', 'Of A. A', 'Deep. A'],
        P: ['Of P.'],
        Self: ['Of itself.'],
    });
    expect(read.words[1]!.kindOf).toEqual([{ text: 'A', word: 0 }, { text: 'Outside' }]);
});

it('shows so many words, rules and characters, and says how many more there are', () => {
    const { words: most, rules, text } = ERDEN_WORD_LIMITS;
    const read = words({
        'a.ttl': Array.from({ length: most + 3 }, (_, i) => `:C${i} a owl:Class .`).join('\n'),
        'b.ttl': `:C0 rdfs:comment "${'x'.repeat(text + 1)}" .`,
        'c.shapes.ttl': Array.from(
            { length: rules + 2 },
            (_, i) => `:R${i} sh:targetClass :C0 ; sh:message "${i}" .`,
        ).join('\n'),
    });
    expect(read).toMatchObject({ moreWords: 3, words: { length: most } });
    expect(read.words[0]).toMatchObject({ moreRules: 2, rules: { length: rules } });
    expect(read.words[0]!.meaning!.text).toBe(`${'x'.repeat(text)}…`);
});

it('answers a member in their language, for each save, and reads one for all who ask', async () => {
    const w = await makeWorld({ flags: { 'erden-projects': true } });
    try {
        const at = '/erden/projects';
        const files = { 'a.ttl': `${HEAD}:A a owl:Class ; rdfs:label "customer"@en, "cliente"@es .` };
        const body = { name: 'Words', namespace: 'https://example.com/words#', files };
        const { id } = await json<ErdenProject>(w.alice(at, 'POST', body), 201);
        await w.alice(`${at}/${id}`, 'PUT', { baseRevision: 1, files: { 'a.ttl': `${HEAD}:B a owl:Class .` } });
        const read = async (query = '', language = 'en') => {
            const response = w.bob(`${at}/${id}/words${query}`, 'GET', undefined, { 'Accept-Language': language });
            const { revision, words: all } = await json<ErdenProjectWords>(response);
            return [revision, all?.words.map(({ name, label }) => label?.text ?? name)];
        };
        expect(await read()).toEqual([2, ['B']]);
        expect(await read('?revision=1')).toEqual([1, ['customer']]);
        expect(await read('?revision=1', 'es-US,en;q=0.5')).toEqual([1, ['cliente']]);
        // More than may wait, were each read on its own.
        const together = await Promise.all(Array.from({ length: 12 }, () => read('?revision=1', 'pt-BR')));
        expect(together).toEqual(Array(12).fill([1, ['customer']]));
    } finally {
        await w.dispose();
    }
}, 60_000);
