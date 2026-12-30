// Turtle as the pieces a screen colors: nothing dropped, the kinds of JSON's.
import { expect, it } from 'vitest';

import { erdenExample } from '@socio/shared/erden/example';
import { codeLines } from '@socio/shared/text/code-lines';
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

it('gives a line for each line, however it ends, with what spans several on each', () => {
    const lines = (text: string) =>
        codeLines(text, turtleTokens).map((line) => line.map(({ kind, text: piece }) => `${kind} ${piece}`));
    expect(lines(':a :b """one\r\ntwo""" .\n\n# end\n')).toEqual([
        ['key :a', 'space  ', 'key :b', 'space  ', 'string """one'],
        ['string two"""', 'space  ', 'mark .'],
        [],
        ['mark # end'],
    ]);
    const ends = codeLines('a\r\nb\rc\nd', (text) => [{ kind: 'plain', text }]);
    expect(ends.map((line) => line[0]!.text)).toEqual(['a', 'b', 'c', 'd']);
    // A long text shows plain.
    const long = `:a :b "${'x'.repeat(64 * 1024)}"\n.`;
    expect(codeLines(long, turtleTokens).map((line) => line.map(({ kind }) => kind))).toEqual([['plain'], ['plain']]);
});
