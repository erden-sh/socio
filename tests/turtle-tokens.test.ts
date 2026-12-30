// Turtle as the pieces a screen colors: nothing dropped, the kinds of JSON's.
import { expect, it } from 'vitest';

import { erdenExample } from '@socio/shared/erden/example';
import { turtleTokens } from '@socio/shared/text/turtle-tokens';

const kinds = (text: string) =>
    turtleTokens(text)
        .filter(({ kind }) => kind !== 'space')
        .map(({ kind, text: piece }) => `${kind} ${piece}`);

it('tells names, words, strings, numbers and marks apart', () => {
    expect(kinds('@prefix ex: <https://example.com/a#b> . # why "not"\nex:a.b a :C; :n -1.5e3, 12 .')).toEqual([
        'word @prefix',
        'key ex:',
        'key <https://example.com/a#b>',
        'mark .',
        'mark # why "not"',
        'key ex:a.b',
        'word a',
        'key :C',
        'mark ;',
        'key :n',
        'number -1.5e3',
        'mark ,',
        'number 12',
        'mark .',
    ]);
    expect(kinds(String.raw`:a :b "x \" # y"@en-US, 'z'^^xsd:string, true. _:n :été "1"`)).toEqual([
        'key :a',
        'key :b',
        String.raw`string "x \" # y"`,
        'word @en-US',
        'mark ,',
        "string 'z'",
        'mark ^^',
        'key xsd:string',
        'mark ,',
        'word true',
        'mark .',
        'key _:n',
        'key :été',
        'string "1"',
    ]);
    expect(kinds('"""two\n"lines"\n""" .')).toEqual(['string """two\n"lines"\n"""', 'mark .']);
});

it('keeps the text whole, Turtle or not, however long', () => {
    const example = Object.values(erdenExample('https://example.com/words#')).join('');
    for (const text of [
        '',
        example,
        '"never closed\n<nor this é😀 \\',
        '"""never closed "" """"',
        'x'.repeat(65_536),
    ]) {
        expect(
            turtleTokens(text)
                .map((token) => token.text)
                .join(''),
        ).toBe(text);
    }
});
