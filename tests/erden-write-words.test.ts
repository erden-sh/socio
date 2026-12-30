/** A word's name and meaning changed inside a project's file (`write-words.ts`): that text and nothing else. */
import { Parser } from 'n3';
import { expect, it } from 'vitest';

import { writeErdenWordBody } from '@socio/shared/erden/api';
import { erdenExample } from '@socio/shared/erden/example';

import { wordsOf } from '../src/server/erden/words.js';
import { writeWord } from '../src/server/erden/write-words.js';

const HEAD = `@prefix : <https://example.com/words#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
`;
const PEN = 'https://example.com/words#Pen';
const en = (text: string) => ({ text, lang: 'en' });
type Change = Parameters<typeof writeWord>[1];
const write = (files: Record<string, string>, change: Omit<Change, 'iri'>, languages = ['en']) =>
    writeWord(files, { iri: PEN, ...change }, languages);
/** One file with this after its prefixes, changed. */
const inFile = (text: string, change: Omit<Change, 'iri'>, languages?: string[]) => {
    const written = write({ 'a.ttl': HEAD + text }, change, languages);
    if ('files' in written) {
        const now = written.files['a.ttl'] ?? HEAD + text;
        expect(now.startsWith(HEAD)).toBe(true);
        return now.slice(HEAD.length);
    }
    return written;
};

it('replaces a meaning and leaves every other character of the file', () => {
    const files = erdenExample('https://example.com/words#');
    const now = 'Someone who bought something in the last 90 days.';
    const written = writeWord(
        files,
        {
            iri: 'https://example.com/words#ActiveCustomer',
            meaning: { was: en('A customer who still buys from us.'), now },
        },
        ['en'],
    );
    expect(written).toEqual({
        files: { 'customers.ttl': files['customers.ttl']!.replace('A customer who still buys from us.', now) },
    });
});

it('keeps comments, spacing and other languages, wherever the text stands', () => {
    const text = `# "Writes." is what Ada said: :Pen rdfs:comment "Writes."@en .
:Ink a owl:Class ; rdfs:comment "Writes."@en .
:Pen   a owl:Class  ;   # a "pen"
\trdfs:label "pen"@en,"Stift"@de ; rdfs:comment
   "Schreibt."@de  ,  "Writes."@en   # so far
 ;; .   :Nib rdfs:comment "Writes."@en.`;
    const at = text.indexOf('"Writes."@en   # so far');
    expect(inFile(text, { meaning: { was: en('Writes.'), now: 'Writes well.' } })).toBe(
        `${text.slice(0, at)}"Writes well."${text.slice(at + '"Writes."'.length)}`,
    );
    expect(inFile(text, { label: { was: { text: 'Stift', lang: 'de' }, now: 'Füller' } }, ['de-AT', 'en'])).toBe(
        text.replace('Stift', 'Füller'),
    );
});

const TYPED = [
    'It says "write", and C:\\new\\"x"',
    'Ends in a quotation mark "',
    '"""',
    "'It''s' '''",
    'Ends in a backslash \\',
    'Two\nlines,\n\nand\ta tab',
    '\\u0041 # <x> @en . ;',
    'Größe 尺寸 🖊️',
];
it.each(['"', "'", '"""', "'''"])('writes whatever a person types between %s', (marks) => {
    for (const eol of ['\n', '\r\n']) {
        const lines = [`:Pen a owl:Class ;`, `  rdfs:comment ${marks}Was \\"this\\".${marks}@en ; # kept`, '.', ''];
        const [before, after] = [(HEAD + lines[0]).replaceAll('\n', eol), lines.slice(2).join(eol)];
        const file = [before, lines[1], after].join(eol);
        for (const now of TYPED) {
            const written = write({ 'a.ttl': file }, { meaning: { was: en('Was "this".'), now } });
            const text = 'files' in written ? written.files['a.ttl']! : JSON.stringify(written);
            const said = new Parser().parse(text).filter(({ object }) => object.termType === 'Literal');
            expect(said.map(({ object }) => object.value)).toEqual([now]);
            expect(text.startsWith(`${before + eol}  rdfs:comment ${marks}`)).toBe(true);
            expect(text.endsWith(`${marks}@en ; # kept${eol}${after}`)).toBe(true);
            expect(eol === '\r\n' && /[^\r]\n/.test(text)).toBe(false);
        }
    }
});

it('finds a text that is written with escapes, over several lines, or is empty', () => {
    const change = (text: string) => ({ meaning: { was: { text }, now: 'New.' } });
    expect(inFile(':Pen rdfs:comment "A \\u201Cpen\\u201D\\n." .', change('A “pen”\n.'))).toBe(
        ':Pen rdfs:comment "New." .',
    );
    expect(inFile(':Pen rdfs:comment """One "1"\ntwo""" . # x', change('One "1"\ntwo'))).toBe(
        ':Pen rdfs:comment """New.""" . # x',
    );
    expect(inFile(':Pen rdfs:comment "" .', change(''))).toBe(':Pen rdfs:comment "New." .');
    expect(inFile(':Pen rdfs:comment """""" .', change(''))).toBe(':Pen rdfs:comment """New.""" .');
    const typed = ':Pen rdfs:comment "Old."^^<http://www.w3.org/2001/XMLSchema#string>, 5 .';
    expect(inFile(typed, change('Old.'))).toMatchObject({ refused: 'unsure' });
    expect(inFile(typed.replace(', 5', ''), change('Old.'))).toBe(typed.replace(', 5', '').replace('Old', 'New'));
});

it('reads a word however the file writes its address', () => {
    for (const word of ['<https://example.com/words#Pen>', '<#Pen>', 'w:Pen', ':Pen']) {
        const head = '@base <https://example.com/words> . PREFIX w: <https://example.com/words#>\n';
        const text = `\uFEFF${HEAD}${head}[] a owl:Class . ${word} rdfs:comment "Old." ; rdfs:seeAlso [ rdfs:comment "Old." ], ( "Old." ) .`;
        const written = write({ 'a.ttl': text }, { meaning: { was: { text: 'Old.' }, now: 'New.' } });
        expect(written).toEqual({ files: { 'a.ttl': text.replace('"Old."', '"New."') } });
    }
});

it('leaves it to a person when it can’t be sure', () => {
    const change = { meaning: { was: en('Writes.'), now: 'Writes well.' } };
    const twice = ':Pen a owl:Class ;\n rdfs:comment "Writes."@en .\n:Pen rdfs:comment ';
    expect(inFile(`${twice}"Writes."@en .`, change)).toEqual({ refused: 'unsure', file: 'a.ttl', line: 5 });
    expect(inFile(`${twice}"Draws."@en .`, change)).toEqual({ refused: 'unsure', file: 'a.ttl', line: 5 });
    expect(inFile(`${twice}"Writes." .`, change)).toBe(`${twice.replace('Writes', 'Writes well')}"Writes." .`);
});

it('changes nothing when somebody else changed the same text, and goes on top of anything else', () => {
    const change = { meaning: { was: en('Writes.'), now: 'Writes well.' } };
    for (const text of [':Pen rdfs:comment "Draws."@en .', ':Pen rdfs:comment "Writes."@de .', ':Ink a owl:Class .']) {
        expect(inFile(text, change)).toEqual({ refused: 'changed' });
        expect(inFile(text, { meaning: { ...change.meaning, was: null } })).toEqual({ refused: 'changed' });
    }
    expect(inFile(':Pen a :Tool ; rdfs:comment "Writes."@en .', change)).toBe(
        ':Pen a :Tool ; rdfs:comment "Writes well."@en .',
    );
    expect(write({ 'a.ttl': `${HEAD}:Pen a owl:Class .` }, {})).toEqual({ files: {} });
});

it('changes the text that is shown, of two files that have the word, and never a rules file', () => {
    const files = {
        'b.ttl': `${HEAD}:Pen rdfs:comment "Writes."@en .`,
        'a.ttl': `${HEAD}:Pen a owl:Class ; rdfs:comment "Writes."@en .`,
        'a.shapes.ttl': `${HEAD}:Pen rdfs:comment "Writes."@en .`,
    };
    const change = { meaning: { was: en('Writes.'), now: 'Writes well.' } };
    expect(wordsOf(files, ['en']).words[0]).toMatchObject({ iri: PEN, file: 'a.ttl' });
    expect(write(files, change)).toEqual({
        files: { 'a.ttl': files['a.ttl'].replace('Writes', 'Writes well') },
    });
    expect(write({ 'a.shapes.ttl': files['a.shapes.ttl'] }, change)).toEqual({ refused: 'changed' });
});

it('adds a text where there was none, in the language of the other one', () => {
    const meaning = { meaning: { was: null, now: 'Writes.' } };
    expect(inFile(':Pen a owl:Class ;\n    rdfs:label "pen"@en . # x', meaning)).toBe(
        ':Pen a owl:Class ;\n    rdfs:label "pen"@en ;\n    rdfs:comment "Writes."@en . # x',
    );
    expect(inFile(':Pen a owl:Class ; rdfs:label "pen" ; # last\n.', meaning)).toBe(
        ':Pen a owl:Class ; rdfs:label "pen" ;\n    rdfs:comment "Writes." # last\n.',
    );
    expect(inFile(':Pen a owl:Class.', meaning, ['de-AT', 'en'])).toBe(
        ':Pen a owl:Class ;\n    rdfs:comment "Writes."@de.',
    );
    const own = '@prefix : <https://example.com/words#> .\r\n:Pen a [ :b 1.5 ], 2. .\r\n';
    expect(write({ 'a.ttl': own.replace('2. ', '2 ') }, meaning, ['de'])).toEqual({
        files: {
            'a.ttl':
                '@prefix : <https://example.com/words#> .\r\n:Pen a [ :b 1.5 ], 2 ;\r\n    <http://www.w3.org/2000/01/rdf-schema#comment> "Writes."@de .\r\n',
        },
    });
    // Both at once, each beside the other.
    expect(
        inFile(':Pen a owl:Class .', { label: { was: null, now: 'pen' }, meaning: { was: null, now: 'Writes.' } }, [
            'de',
        ]),
    ).toBe(':Pen a owl:Class ;\n    rdfs:label "pen"@de ;\n    rdfs:comment "Writes."@de .');
});

it('takes what a person can type, and nothing that can’t be seen', () => {
    const now = (text: string) =>
        writeErdenWordBody.safeParse({ iri: PEN, meaning: { was: null, now: text } }).data?.meaning?.now;
    expect(now(' One\r\ntwo\rthree ')).toBe('One\ntwo\nthree');
    for (const text of ['', ' \n ', 'x'.repeat(1001), 'a\u0000b', 'a\u0007', '\uD800']) {
        expect(now(text)).toBeUndefined();
    }
    expect(writeErdenWordBody.safeParse({ iri: PEN, label: { was: null, now: 'two\nlines' } }).success).toBe(false);
});

it.each(['label', 'meaning'] as const)('never changes another file’s copy of a %s that has changed', (part) => {
    const says = part === 'label' ? 'rdfs:label' : 'rdfs:comment';
    const copy = `${HEAD}:Pen a owl:Class ; ${says} "Writes."@en .`;
    const change = { [part]: { was: en('Writes.'), now: 'Writes well.' } };
    // Whoever changed the one that shows left the other as it was.
    expect(write({ 'a.ttl': copy.replace('Writes', 'Draws'), 'b.ttl': copy }, change)).toEqual({ refused: 'changed' });
    expect(write({ 'a.ttl': copy.replace('"@en', '"@de'), 'b.ttl': copy }, change, ['de'])).toEqual({
        refused: 'changed',
    });
    // Which file shows is up to the reader's language.
    expect(write({ 'a.ttl': copy.replace('"@en', '"@de'), 'b.ttl': copy }, change)).toEqual({
        files: { 'b.ttl': copy.replace('Writes', 'Writes well') },
    });
});

it.each([
    ['label', 'rdfs:label', 'meaning', 'rdfs:comment'],
    ['meaning', 'rdfs:comment', 'label', 'rdfs:label'],
] as const)('gives a new text the language of the %s its reader sees', (_, there, part, says) => {
    const text = `:Pen ${there} "Stift"@de, "pen"@en, "x"@fr .`;
    for (const [languages, tag] of [
        [['en-US'], 'en'],
        [['de-AT', 'en'], 'de'],
        [['ja'], 'en'],
    ] as const) {
        expect(inFile(text, { [part]: { was: null, now: 'New.' } }, [...languages])).toBe(
            `:Pen ${there} "Stift"@de, "pen"@en, "x"@fr ;\n    ${says} "New."@${tag} .`,
        );
    }
});
