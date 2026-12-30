/** A word added to a project (`add-word.ts`): where it goes, what it is called there, and nothing else changed. */
import { expect, it } from 'vitest';

import { erdenExample, startOf } from '@socio/shared/erden/example';

import { addWord, nameFor } from '../src/server/erden/add-word.js';
import { writtenProject } from '../src/server/erden/project.js';
import { wordsOf } from '../src/server/erden/words.js';

import { erdenCheck, NO_ERDEN } from './helpers/erden.js';

const NS = 'https://example.com/words#';
const HEAD = startOf('a.ttl', NS);
const add = (files: Record<string, string>, label: string, meaning = 'Means this.', ...languages: string[]) =>
    addWord(files, NS, { label, meaning }, languages);

it('starts a file with the first word, and puts the next ones after it', () => {
    const first = add({}, 'active customer', 'Bought "something"\nlately.', 'es-MX', 'en');
    const text = `${HEAD}:ActiveCustomer a owl:Class ;
    rdfs:label "active customer"@es ;
    rdfs:comment "Bought \\"something\\"\\nlately."@es .
`;
    expect(first).toEqual({ files: { 'words.ttl': text }, iri: `${NS}ActiveCustomer` });
    // Another person's language doesn't matter once the project has one.
    expect(add({ 'words.ttl': text }, 'member', 'Joined.', 'en')).toEqual({
        files: {
            'words.ttl': `${text}
:Member a owl:Class ;
    rdfs:label "member"@es ;
    rdfs:comment "Joined."@es .
`,
        },
        iri: `${NS}Member`,
    });
});

it('leaves what the file says, whatever its end, line ends and prefixes are', () => {
    const own = '@prefix w: <https://example.com/words#> .\r\nw:Pen a <http://www.w3.org/2002/07/owl#Class> . # last';
    expect(add({ 'b.ttl': own, 'a.shapes.ttl': '' }, 'ink')).toEqual({
        files: {
            'b.ttl': `${own}\r\n\r\nw:Ink a <http://www.w3.org/2002/07/owl#Class> ;\r\n    <http://www.w3.org/2000/01/rdf-schema#label> "ink" ;\r\n    <http://www.w3.org/2000/01/rdf-schema#comment> "Means this." .\r\n`,
        },
        iri: `${NS}Ink`,
    });
    // Only the last of a prefix's meanings counts, and a file with no end to its last statement has no place for more.
    const twice = `${HEAD}@prefix : <https://example.com/other#> .\n`;
    expect(add({ 'a.ttl': twice }, 'ink')).toMatchObject({
        files: { 'a.ttl': expect.stringContaining('<https://example.com/words#Ink> a owl:Class ;') },
    });
    expect(add({ 'a.ttl': '', 'b.ttl': HEAD }, 'ink')).toMatchObject({ files: { 'a.ttl': expect.anything() } });
});

it('adds no word twice, and gives another address when one is taken', () => {
    const files = {
        'a.ttl': `${HEAD}:Pen a owl:Class ; rdfs:label "Fountain  pen"@en, "Füller"@de . :Ink a owl:Class . :VipCustomer rdfs:seeAlso :Pen .`,
        'a.shapes.ttl': '@prefix : <https://example.com/words#> . :R :about :Order .',
    };
    for (const [label, iri] of [
        ['fountain PEN', 'Pen'],
        ['Fu\u0308ller', 'Pen'],
        ['ink', 'Ink'],
    ] as const) {
        expect(add(files, label)).toEqual({ refused: 'taken', iri: NS + iri });
    }
    // Its own name isn't what a word with a label is called.
    expect(add(files, 'pen')).toMatchObject({ iri: `${NS}Pen2` });
    expect(add(files, 'VIP customer')).toMatchObject({ iri: `${NS}VIPCustomer` });
    expect(add(files, 'vip customer')).toMatchObject({ iri: `${NS}VipCustomer2` });
    // A rule that waits for its word finds it.
    expect(add(files, 'order')).toMatchObject({ iri: `${NS}Order` });
});

it.each([
    ['a class', ':Pen a owl:Class', true],
    ['a property', ':Pen a owl:DatatypeProperty', true],
    ['a kind of another', ':Pen rdfs:subClassOf :Tool', true],
    ['a kind of something without a name', ':Pen rdfs:subClassOf [ a owl:Restriction ]', true],
    ['a property under another', ':Pen rdfs:subPropertyOf :tool', true],
    ['one thing of a kind', ':Pen a :Tool', false],
    ['something that is only called so', ':Pen rdfs:seeAlso :Tool', false],
    ['something without an address', '[] a owl:Class', false],
    ['one of the web’s own', '<http://www.w3.org/2000/01/rdf-schema#Pen> a owl:Class', false],
])('refuses the same name for what the page shows as a word, and only that: %s', (_, says, isWord) => {
    const files = { 'a.ttl': `${HEAD}${says} ; rdfs:label "pen"@en .\n` };
    const shown = wordsOf(files, ['en']).words.filter(({ label }) => label?.text === 'pen');
    expect(shown).toHaveLength(isWord ? 1 : 0);
    const added = add(files, 'Pen');
    expect(added).toMatchObject(isWord ? { refused: 'taken', iri: `${NS}Pen` } : { files: expect.anything() });
});

it('speaks the language that most words have a name in, whatever else has one', () => {
    const language = (text: string, ...reader: string[]) => {
        const added = add({ 'a.ttl': HEAD + text }, 'new', 'Means this.', ...reader);
        return 'files' in added && /"new"@?([\w-]*)/.exec(added.files['a.ttl']!)![1];
    };
    const [pen, ink] = [':Pen a owl:Class ; rdfs:label "pen"@en .', ':Ink a owl:Class ; rdfs:label "ink"@en .'];
    // Three names of one word are one word.
    expect(language(`${pen} ${ink} :Stift a owl:Class ; rdfs:label "a"@de, "b"@de, "c"@de .`, 'de')).toBe('en');
    // What isn't a word has no say.
    const others =
        ':x a :Pen ; rdfs:label "a"@de, "b"@de . [] a owl:Class ; rdfs:label "c"@de . <> rdfs:label "d"@de .';
    expect(language(`${pen} ${others}`, 'de')).toBe('en');
    // As many in each: the one its reader gets.
    const both = ':Pen a owl:Class ; rdfs:label "pen"@en, "Stift"@de .';
    expect(language(both, 'de-AT', 'en')).toBe('de');
    expect(language(both, 'en')).toBe('en');
    expect(language(both, 'fr')).toBe('en');
    // Most say none: neither does this one. Without any name, it is the reader's.
    expect(language(':Pen a owl:Class ; rdfs:label "pen" .', 'de')).toBe('');
    expect(language(`:Pen a owl:Class . ${others}`, 'de-AT')).toBe('de');
});

it('names a word with letters and digits of any script', () => {
    expect(['Café crème', 'e-mail (2nd)', '顧客', 'año', '3D print', '!?', ' x  y '].map(nameFor)).toEqual([
        'CafeCreme',
        'EMail2nd',
        '顧客',
        'Ano',
        '3DPrint',
        'Word',
        'XY',
    ]);
});

it.skipIf(NO_ERDEN)('writes what Erden finds nothing wrong with, and what shows as words', async () => {
    let files: Record<string, string> = erdenExample(NS);
    for (const label of ['member', '顧客', '3D print', 'año \\ "x"']) {
        const added = add(files, label, `What a ${label} is.`);
        if ('refused' in added) {
            throw new Error(added.refused);
        }
        files = { ...files, ...added.files };
        expect(wordsOf(files, ['en']).words.find(({ iri }) => iri === added.iri)).toMatchObject({
            label: { text: label, lang: 'en' },
            meaning: { text: `What a ${label} is.` },
        });
    }
    expect(await erdenCheck(writtenProject(files, NS))).toMatchObject({ code: 0, findings: [], undeclared: [] });
});
