/** What a project's files say in words (`words.ts`), and how they are read. */
import { expect, it } from 'vitest';

import { ERDEN_WORD_LIMITS, type ErdenProject, type ErdenProjectWords } from '@socio/shared/erden/api';
import { erdenExample } from '@socio/shared/erden/example';

import { writtenProject } from '../src/server/erden/project.js';
import { ErdenRunner } from '../src/server/erden/runner.js';
import { wordsOf } from '../src/server/erden/words.js';

import { json, makeWorld } from './helpers/dv-e2e.js';

const HEAD = `@prefix : <https://example.com/words#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
`;
const words = (files: Record<string, string>, ...languages: string[]) => wordsOf(withHead(files), languages);
const withHead = (files: Record<string, string>) =>
    Object.fromEntries(Object.entries(files).map(([file, text]) => [file, HEAD + text]));

it('puts the example in words', () => {
    const read = wordsOf(erdenExample('https://example.com/words#'), ['en-US']);
    expect(read.words.map(({ kind, name, label }) => [kind, name, label?.text])).toEqual([
        ['class', 'Customer', 'customer'],
        ['class', 'ActiveCustomer', 'active customer'],
        ['property', 'daysSinceLastOrder', 'days since the last order'],
    ]);
    expect(read.words[1]).toEqual({
        kind: 'class',
        iri: 'https://example.com/words#ActiveCustomer',
        name: 'ActiveCustomer',
        label: { text: 'active customer', lang: 'en' },
        meaning: { text: 'A customer who still buys from us.', lang: 'en' },
        file: 'customers.ttl',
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
    const rule = 'a sh:NodeShape ; sh:targetClass :Pen ; sh:message "Writes."';
    const rest = (more: string) => words({ 'a.ttl': pen, 'a.shapes.ttl': more }).rest;
    expect(rest(`:R ${rule} ; sh:nodeKind sh:IRI .`)).toBe(false);
    expect(rest(`:R ${rule} ; sh:or ( :A :B ) .`)).toBe(true);
    expect(rest(`:R ${rule} . :S a sh:NodeShape ; sh:targetClass :Ink ; sh:message "Flows." .`)).toBe(true);
    expect(rest(`:R ${rule} ; sh:targetNode :pen .`)).toBe(true);
    const part =
        'a sh:NodeShape ; sh:targetClass :Pen ; sh:property [ sh:path :ink ; sh:minCount 1 ; sh:message "Has ink." ]';
    expect(rest(`:R ${part} .`)).toBe(false);
    expect(rest(`:R ${part} ; sh:closed true .`)).toBe(true);
    expect(rest(`:R ${rule} ; sh:severity sh:Warning .`)).toBe(true);
    // About nothing, whatever they say.
    for (const more of [
        'sh:message "Of nothing."',
        'a sh:NodeShape ; sh:class :Pen',
        'a sh:PropertyShape ; sh:path :ink ; sh:minCount 1',
        'a sh:NodeShape ; sh:property [ sh:path :ink ; sh:minCount 1 ]',
    ]) {
        expect([more, rest(`:R ${rule} . :S ${more} .`)]).toEqual([more, true]);
    }
    expect(rest(`:R ${rule} . :S ${rule} ; sh:deactivated true .`)).toBe(true);
    expect(rest(`:R ${rule} . :Pen rdfs:label "quill" .`)).toBe(true);
    expect(rest(`:R ${rule} . :Pen a rdfs:Class .`)).toBe(true);

    const said = (more: string) => words({ 'a.ttl': `${pen} ${more}` }).rest;
    expect(said(':Quill rdfs:subClassOf :Pen .')).toBe(false);
    for (const more of [
        `:Pen rdfs:comment "${'x'.repeat(ERDEN_WORD_LIMITS.text + 1)}" .`,
        `:Pen rdfs:subClassOf ${Array.from({ length: 21 }, (_, i) => `:K${i}`).join(', ')} .`,
        `:${'x'.repeat(ERDEN_WORD_LIMITS.name + 1)} a owl:Class .`,
        `:Pen rdfs:subClassOf :${'x'.repeat(ERDEN_WORD_LIMITS.name + 1)} .`,
        ':Pen a :Tracked .',
        ':Pen a owl:ObjectProperty .',
        ':pen rdfs:label "a pen" .',
        '[] a owl:Class .',
        `:R ${rule} .`,
    ]) {
        expect([more, said(more)]).toEqual([more, true]);
    }
});

it('takes a word that is declared as two kinds for a class, in whichever order', () => {
    for (const kinds of ['owl:Class, owl:ObjectProperty', 'owl:ObjectProperty, owl:Class']) {
        const read = words({
            'a.ttl': `:A a ${kinds} ; rdfs:subClassOf :B ; rdfs:subPropertyOf :p .`,
            'a.shapes.ttl': ':R a sh:NodeShape ; sh:targetClass :A ; sh:message "Of the class." .',
        });
        expect(read).toMatchObject({ rest: true, words: [{ kind: 'class', kindOf: [{ text: 'B' }] }] });
        expect(read.words[0]!.rules).toHaveLength(1);
    }
});

it('gives a word the rules that Erden has it keep, and no others', async () => {
    const base = `:A a owl:Class . :B a owl:Class . :p a owl:ObjectProperty . :q a owl:ObjectProperty .
        :n a owl:DatatypeProperty . :i a :A ; :p :j . :j a owl:NamedIndividual .\n`;
    const asks = 'sh:property [ sh:path :n ; sh:minCount 1 ; sh:message "Has one." ] .\n';
    const itself = 'sh:path :n ; sh:minCount 1 ; sh:message "Has one." .\n';
    const rule = (target: string) => `:R a sh:NodeShape ; ${target} ; ${asks}`;
    const [subClass, subProperty] = [':A rdfs:subClassOf :B .', ':p rdfs:subPropertyOf :q .'];
    const cases: [word: 'A' | 'p', keeps: boolean, words: string, rules: string][] = [
        ['A', true, subClass, rule('sh:targetClass :B')],
        ['A', false, '', rule('sh:targetClass :B') + subClass],
        ['p', true, subProperty, rule('sh:targetSubjectsOf :q')],
        ['p', true, subProperty, rule('sh:targetObjectsOf :q')],
        ['p', false, '', rule('sh:targetSubjectsOf :q') + subProperty],
        ['A', false, ':R sh:targetClass :A .', `:R a sh:NodeShape ; ${asks}`],
        ['A', true, '', `:A a rdfs:Class, sh:NodeShape ; ${asks}`],
        ['A', false, '', `:A a owl:Class, sh:NodeShape ; ${asks}`],
        ['A', true, '', `:A a rdfs:Class, sh:PropertyShape ; ${itself}`],
        ['A', true, subClass, `:B a rdfs:Class, sh:PropertyShape ; ${itself}`],
        ['A', true, subClass, `:B a rdfs:Class, sh:NodeShape ; ${asks}`],
        ['A', false, '', `:A a rdfs:Class ; ${asks}`],
        ['A', false, '', `:A a rdfs:Class ; ${itself}`],
        ['A', true, `${subClass} :B rdfs:subClassOf :C . :C a owl:Class .`, rule('sh:targetClass :C')],
        ['A', false, '', rule('sh:targetClass :A ; sh:deactivated true')],
        ['A', false, '', `:R sh:targetClass :A ; ${asks}`],
        ['A', true, '', `:R a sh:PropertyShape ; sh:targetClass :A ; ${itself}`],
        ['A', true, '', ':R a sh:NodeShape ; sh:targetClass :A ; sh:property :P . :P ' + itself],
        ['A', false, '', ':R a sh:NodeShape ; sh:targetClass :A ; sh:property :P . :P sh:deactivated true ; ' + itself],
    ];
    const runner = new ErdenRunner({});
    try {
        for (const [word, keeps, more, rules] of cases) {
            const files = withHead({ 'a.ttl': base + more, 'a.shapes.ttl': rules });
            const checked = await runner.check(writtenProject(files, 'https://example.com/words#'));
            const read = wordsOf(files, []);
            expect([rules, JSON.stringify(checked).includes('Has one.')]).toEqual([rules, keeps]);
            expect([rules, read.words.find(({ name }) => name === word)!.rules.length > 0]).toEqual([rules, keeps]);
        }
    } finally {
        await runner.close();
    }
    // Erden finishes no check of a rule that is among the words.
    const among = words({ 'a.ttl': base + rule('sh:targetClass :A') });
    expect(among).toMatchObject({ rules: [], rest: true });
}, 120_000);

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
    expect(label('en-GB', '"truck"@en-US', '"lorry"@en-GB')?.text).toBe('lorry');
    const second = words({ 'a.ttl': ':A a owl:Class ; rdfs:label "x"@en, "y"@pt-BR .' }, 'fr-CA', 'pt');
    expect(second.words[0]!.label!.lang).toBe('pt-br');
});

it('shows every definition of a word, and a translation as none', () => {
    const { words: read } = words({
        'customers.ttl': `:Customer a owl:Class ; rdfs:label "customer"@en, "cliente"@es ; rdfs:comment "Bought something."@en .
            :Shop a owl:Class ; rdfs:label "shop"@en, "store"@en .`,
        'shops.ttl': ':Customer a owl:Class ; rdfs:label "customer"@en ; rdfs:comment "Has an account."@en .',
        'uses.ttl': ':Regular rdfs:subClassOf :Customer .',
        'z.ttl': ':Shop rdfs:subClassOf :Place .',
    });
    expect(read.map(({ name, meaning, also }) => [name, meaning?.text, also])).toEqual([
        [
            'Customer',
            'Bought something.',
            [{ file: 'shops.ttl', labels: [], meanings: [{ text: 'Has an account.', lang: 'en' }] }],
        ],
        [
            'Shop',
            undefined,
            [
                { file: 'customers.ttl', labels: [{ text: 'store', lang: 'en' }], meanings: [] },
                { file: 'z.ttl', labels: [], meanings: [] },
            ],
        ],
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
        'a.ttl': `:A rdfs:subClassOf :B . :B rdfs:subClassOf :A, :Outside ; rdfs:label "bee" .
            :P a owl:ObjectProperty . :Self a owl:Class .`,
        'a.shapes.ttl': `:RA a sh:NodeShape ; sh:targetClass :A ; sh:property [ sh:message "Of A." ], [ sh:property [ sh:message "Deep." ] ] .
            :RB a sh:NodeShape ; sh:targetClass :B ; sh:message "Of B.", "Von B."@de .
            :Same a sh:NodeShape ; sh:targetClass :A, :B ; sh:message "Both." .
            :Off a sh:NodeShape ; sh:targetClass :A ; sh:message "Never." ; sh:deactivated true .
            :RP a sh:NodeShape ; sh:targetSubjectsOf :P ; sh:message "Of P." .
            :Self a rdfs:Class, sh:NodeShape ; sh:message "Of itself." .`,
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
            (_, i) => `:R${i} a sh:NodeShape ; sh:targetClass :C0 ; sh:message "${i}" .`,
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
        // What they chose in their settings comes before their browser's.
        await json(w.bob('/preferences', 'PATCH', { locale: 'es-419' }));
        expect(await read('?revision=1', 'en-US')).toEqual([1, ['cliente']]);
        await json(w.bob('/preferences', 'PATCH', { locale: null }));
        // More than may wait, were each read on its own.
        const together = await Promise.all(Array.from({ length: 12 }, () => read('?revision=1', 'pt-BR')));
        expect(together).toEqual(Array(12).fill([1, ['customer']]));
    } finally {
        await w.dispose();
    }
}, 60_000);
