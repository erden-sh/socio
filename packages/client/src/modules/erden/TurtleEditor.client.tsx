import { languages, Uri } from 'monaco-editor/editor/editor.api';

import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { CodeText } from '../../lib/code-editor/CodeText.client';

import { lineNow } from './edits';
import type { TurtleEditorProps } from './turtle-editor';

/*
 * The shared editor with Turtle, which Monaco doesn't know. Its pieces are those
 * of `turtle-tokens.ts`, named as the theme names JSON's, so a file looks the
 * same while it is read and while it is edited.
 */
languages.register({ id: 'turtle' });
languages.setLanguageConfiguration('turtle', {
    comments: { lineComment: '#' },
    brackets: [
        ['[', ']'],
        ['(', ')'],
    ],
    autoClosingPairs: [
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string', 'comment'] },
    ],
});
const [KEY, STRING, WORD, MARK] = ['string.key.json', 'string.value.json', 'keyword.json', 'delimiter'];
languages.setMonarchTokensProvider('turtle', {
    unicode: true,
    tokenPostfix: '',
    tokenizer: {
        root: [
            [/\s+/, ''],
            // Colored as a mark, but a comment to Monaco, which closes no quotes in one.
            [/#.*/, `${MARK}.comment`],
            [/"""/, STRING, '@long'],
            [/'''/, STRING, '@longSingle'],
            [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, STRING],
            [/<[^<>\s]*>/, KEY],
            [/@[A-Za-z]+(?:-[A-Za-z0-9]+)*/, WORD],
            [
                /(?:[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]+)*)?:(?:[\p{L}\p{N}_:%-]|\\.|\.(?=[\p{L}\p{N}_:%\\.-]))*/u,
                KEY,
            ],
            [/(?:a|true|false|PREFIX|BASE)(?![\p{L}\p{N}_:-])/u, WORD],
            [/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?![\p{L}\p{N}_:-])/u, 'number'],
            [/\^\^|[.;,()[\]{}]/, MARK],
            [/[\p{L}\p{N}_]+/u, ''],
        ],
        long: [
            [/"""/, STRING, '@pop'],
            [/[^"\\]+|\\.|"/, STRING],
        ],
        longSingle: [
            [/'''/, STRING, '@pop'],
            [/[^'\\]+|\\.|'/, STRING],
        ],
    },
});

/** The whole line a problem is on; the first when it doesn't say, and nothing when that line was changed since. */
function lineRanges(origin: string, text: string, problems: readonly SpecProblem[]) {
    const lines = text.split('\n');
    return problems.map(({ params }) => {
        const { line, same } = lineNow(origin, text, Number(params?.line) || 1);
        if (!same) {
            return undefined;
        }
        const start = lines.slice(0, line - 1).reduce((sum, before) => sum + before.length + 1, 0);
        return { start, end: start + lines[line - 1]!.length };
    });
}

export default function TurtleEditorHere({ file, origin, ...props }: TurtleEditorProps) {
    return (
        <CodeText
            {...props}
            slot="erden-code"
            language="turtle"
            links={false}
            uri={() => Uri.parse(`${location.origin}/erden/${file}`)}
            locate={(text, problems) => lineRanges(origin, text, problems)}
            lineNow={(text, line) => lineNow(origin, text, line).line}
        />
    );
}
