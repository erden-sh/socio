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
const write = (
    files: Record<string, string>,
    change: Omit<Change, 'iri'>,
    languages = ['en'],
    /** As they were when the word was read. */
    then?: Record<string, string>,
) => writeWord(files, { iri: PEN, ...change }, languages, undefined, then);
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
    const own =
        '@prefix : <https://example.com/words#> .\r\n:Pen a [ :b 1.5 ], <http://www.w3.org/2000/01/rdf-schema#Class>, 2. .\r\n';
    expect(write({ 'a.ttl': own.replace('2. ', '2 ') }, meaning, ['de'])).toEqual({
        files: {
            'a.ttl':
                '@prefix : <https://example.com/words#> .\r\n:Pen a [ :b 1.5 ], <http://www.w3.org/2000/01/rdf-schema#Class>, 2 ;\r\n    <http://www.w3.org/2000/01/rdf-schema#comment> "Writes."@de .\r\n',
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
        writeErdenWordBody.safeParse({ revision: 1, iri: PEN, meaning: { was: null, now: text } }).data?.meaning?.now;
    expect(now(' One\r\ntwo\rthree ')).toBe('One\ntwo\nthree');
    for (const text of ['', ' \n ', 'x'.repeat(1001), 'a\u0000b', 'a\u0007', '\uD800']) {
        expect(now(text)).toBeUndefined();
    }
    expect(
        writeErdenWordBody.safeParse({ revision: 1, iri: PEN, label: { was: null, now: 'two\nlines' } }).success,
    ).toBe(false);
});

it.each(['label', 'meaning'] as const)('never changes another file’s copy of a %s that has changed', (part) => {
    const says = part === 'label' ? 'rdfs:label' : 'rdfs:comment';
    const copy = `${HEAD}:Pen a owl:Class ; ${says} "Writes."@en .`;
    const change = { [part]: { was: en('Writes.'), now: 'Writes well.' } };
    const then = { 'a.ttl': copy, 'b.ttl': copy };
    // Whatever became of the one they read, the other isn't it, though it is what shows now.
    for (const now of [
        copy.replace('Writes', 'Draws'),
        copy.replace('"@en', '"@de'),
        copy.replace(` ; ${says} "Writes."@en`, ''),
        undefined,
    ]) {
        const files: Record<string, string> = now === undefined ? { 'b.ttl': copy } : { 'a.ttl': now, 'b.ttl': copy };
        expect(write(files, change, ['en'], then)).toEqual({ refused: 'changed' });
        expect(write(files, change, ['de', 'en'], then)).toEqual({ refused: 'changed' });
    }
    // Nor is a copy that came before it since.
    expect(write(then, change, ['en'], { 'b.ttl': copy })).toEqual({ refused: 'changed' });
    // Which file shows is up to the reader's language: here it was the second all along.
    const german = { 'a.ttl': copy.replace('"@en', '"@de'), 'b.ttl': copy };
    const well = copy.replace('Writes', 'Writes well');
    expect(write(german, change, ['en'], german)).toEqual({ files: { 'b.ttl': well } });
    // What else changed in either file is no reason to refuse.
    const more = `${copy}\n:Ink a owl:Class .\n`;
    expect(write({ 'a.ttl': more, 'b.ttl': more }, change, ['en'], then)).toEqual({
        files: { 'a.ttl': more.replace('Writes', 'Writes well') },
    });
});

it('looks for the name and the meaning each in the file it was read in', () => {
    const then = {
        'a.ttl': `${HEAD}:Pen rdfs:label "pen"@en .`,
        'b.ttl': `${HEAD}:Pen rdfs:label "pen"@en ; rdfs:comment "Writes."@en .`,
    };
    const both = { label: { was: en('pen'), now: 'biro' }, meaning: { was: en('Writes.'), now: 'Draws.' } };
    expect(write(then, both, ['en'], { ...then })).toEqual({
        files: { 'a.ttl': then['a.ttl'].replace('pen', 'biro'), 'b.ttl': then['b.ttl'].replace('Writes', 'Draws') },
    });
    // The name they read is gone, the meaning is as it was: nothing is saved of either.
    expect(write({ 'b.ttl': then['b.ttl'] }, both, ['en'], then)).toEqual({ refused: 'changed' });
    expect(write({ 'b.ttl': then['b.ttl'] }, { meaning: both.meaning }, ['en'], then)).toEqual({
        files: { 'b.ttl': then['b.ttl'].replace('Writes', 'Draws') },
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

/** A word without a name or without a meaning: what is written for it, and what its other text is said with. */
const NOTHING = [
    ['name', 'label', 'rdfs:label', 'rdfs:comment'],
    ['meaning', 'meaning', 'rdfs:comment', 'rdfs:label'],
] as const;
it.each(NOTHING)('adds a %s only where, and as, the reader saw that there was none', (_, part, says, beside) => {
    const change = { [part]: { was: null, now: 'New.' } };
    const pen = `${HEAD}:Pen a owl:Class .\n`;
    const added = (text: string, lang = 'en') => text.replace(/ \.\n$/, ` ;\n    ${says} "New."@${lang} .\n`);
    const ink = `${HEAD}:Ink a owl:Class .\n`;
    const both = { 'a.ttl': pen, 'b.ttl': pen };
    const after = (then: Record<string, string>, now: Record<string, string>, languages = ['en']) =>
        write(now, change, languages, then);
    const changed = { refused: 'changed' };

    expect(after(both, both)).toEqual({ files: { 'a.ttl': added(pen) } });
    // Whatever else is new in its file or in another is no obstacle.
    const inkToo = ':Ink a owl:Class .\n';
    expect(after(both, { ...both, 'a.ttl': pen + inkToo, 'c.ttl': ink })).toEqual({
        files: { 'a.ttl': added(pen) + inkToo },
    });

    // The word is gone from its file, or its file is removed, with a copy in another.
    expect(after(both, { ...both, 'a.ttl': ink })).toEqual(changed);
    expect(after(both, { 'b.ttl': pen })).toEqual(changed);
    // Its file is called otherwise.
    expect(after({ 'a.ttl': pen }, { 'z.ttl': pen })).toEqual(changed);
    // A copy came that is before it.
    expect(after({ 'b.ttl': pen }, both)).toEqual(changed);
    // It is gone altogether, isn't a word any more, or wasn't there when they read.
    expect(after({ 'a.ttl': pen }, { 'a.ttl': ink })).toEqual(changed);
    expect(after({ 'a.ttl': pen }, { 'a.ttl': `${HEAD}:Pen ${beside} "x"@en .\n` })).toEqual(changed);
    expect(after({ 'a.ttl': ink }, { 'a.ttl': pen })).toEqual(changed);

    // Somebody else wrote one, in the reader's language or in another.
    for (const lang of ['en', 'fr']) {
        const theirs = added(pen, lang);
        expect(after({ 'a.ttl': pen }, { 'a.ttl': theirs })).toEqual(changed);
        expect(after({ 'a.ttl': pen }, { 'a.ttl': pen, 'b.ttl': theirs })).toEqual(changed);
        // There was one: nobody read that there is none.
        expect(after({ 'a.ttl': theirs }, { 'a.ttl': pen })).toEqual(changed);
    }

    // Its other text says what language this one is in. When that would be another by now, it is refused.
    const german = `${HEAD}:Pen a owl:Class ; ${beside} "x"@de .\n`;
    expect(after({ 'a.ttl': german }, { 'a.ttl': german })).toEqual({ files: { 'a.ttl': added(german, 'de') } });
    expect(after({ 'a.ttl': german }, { 'a.ttl': german.replace('"x"', '"y"') })).toEqual({
        files: { 'a.ttl': added(german.replace('"x"', '"y"'), 'de') },
    });
    expect(after({ 'a.ttl': german }, { 'a.ttl': german.replace('@de', '@fr') })).toEqual(changed);
    expect(after({ 'a.ttl': german }, { 'a.ttl': pen })).toEqual(changed);
    expect(after({ 'a.ttl': pen }, { 'a.ttl': german })).toEqual(changed);
    // When it stays the same, whether the other text came or went doesn't matter: saving goes on.
    const english = german.replace('@de', '@en');
    expect(after({ 'a.ttl': english }, { 'a.ttl': pen })).toEqual({ files: { 'a.ttl': added(pen) } });
    expect(after({ 'a.ttl': pen }, { 'a.ttl': english })).toEqual({ files: { 'a.ttl': added(english) } });
});

it.each(NOTHING)('adds a %s to the file the word is shown to be in', (_, part, says, beside) => {
    const files = {
        'a.ttl': `${HEAD}:Pen rdfs:seeAlso :Ink .\n:Pen a owl:Class .\n`,
        'b.ttl': `${HEAD}:Pen ${beside} "x"@en .\n`,
        'c.ttl': `${HEAD}:Pen ${beside} "x"@de .\n`,
    };
    for (const [language, file] of [
        ['en', 'b.ttl'],
        ['de', 'c.ttl'],
    ] as const) {
        expect(wordsOf(files, [language]).words[0]).toMatchObject({ iri: PEN, file });
        const written = write(files, { [part]: { was: null, now: 'New.' } }, [language]);
        expect(written).toEqual({
            files: { [file]: files[file].replace(/ \.\n$/, ` ;\n    ${says} "New."@${language} .\n`) },
        });
    }
    // Only one says that it is a word.
    const kind = { 'a.ttl': `${HEAD}:Pen rdfs:seeAlso :Ink .\n`, 'b.ttl': `${HEAD}:Pen a owl:Class .\n` };
    expect(wordsOf(kind, ['en']).words[0]).toMatchObject({ file: 'b.ttl' });
    expect(write(kind, { [part]: { was: null, now: 'New.' } })).toMatchObject({
        files: { 'b.ttl': expect.stringContaining(`${says} "New."@en`) },
    });
});

it.each(NOTHING)('changes a %s that is in none of the reader’s languages as the one they saw', (_, part, says) => {
    const german = `${HEAD}:Pen a owl:Class ; ${says} "Alt."@de .\n`;
    const change = { [part]: { was: { text: 'Alt.', lang: 'de' }, now: 'Neu.' } };
    const then = { 'a.ttl': german };
    expect(write(then, change, ['fr'], then)).toEqual({ files: { 'a.ttl': german.replace('Alt', 'Neu') } });
    // One in theirs came: that is what shows now. Or nobody says any more that it is a word.
    const theirs = german.replace('@de', '@de, "Neuf."@fr');
    expect(write({ 'a.ttl': theirs }, change, ['fr'], then)).toEqual({ refused: 'changed' });
    expect(write({ 'a.ttl': german.replace('a owl:Class ; ', '') }, change, ['fr'], then)).toEqual({
        refused: 'changed',
    });
    // Whoever says there was none didn't see it.
    expect(write(then, { [part]: { was: null, now: 'New.' } }, ['fr'], then)).toEqual({ refused: 'changed' });
});

it('writes both of a word that had one, or none, by what was read before either', () => {
    const pen = `${HEAD}:Pen a owl:Class .\n`;
    const none = { label: { was: null, now: 'pen' }, meaning: { was: null, now: 'Writes.' } };
    const then = { 'a.ttl': pen, 'b.ttl': pen };
    expect(write(then, none, ['en'], then)).toEqual({
        files: { 'a.ttl': pen.replace(/ \.\n$/, ' ;\n    rdfs:label "pen"@en ;\n    rdfs:comment "Writes."@en .\n') },
    });
    expect(write({ 'b.ttl': pen }, none, ['en'], then)).toEqual({ refused: 'changed' });
    const named = { 'a.ttl': pen, 'b.ttl': `${HEAD}:Pen rdfs:label "Stift"@de .\n` };
    const one = { label: { was: { text: 'Stift', lang: 'de' }, now: 'Füller' }, meaning: none.meaning };
    expect(write(named, one, ['en'], named)).toEqual({
        files: { 'b.ttl': `${HEAD}:Pen rdfs:label "Füller"@de ;\n    rdfs:comment "Writes."@de .\n` },
    });
});
