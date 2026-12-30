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
