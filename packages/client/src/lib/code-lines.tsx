import { memo, useEffect, useMemo, useRef } from 'react';

import { codeLines } from '@socio/shared/text/code-lines';
import type { JsonToken, JsonTokenKind } from '@socio/shared/text/json-tokens';

/** The colors of code, the same in every language and as the code editor's (`code-editor/theme.ts`). */
const INK: Record<JsonTokenKind, string | undefined> = {
    key: 'text-(--status-info)',
    string: 'text-(--status-passed)',
    number: 'text-(--status-warning)',
    word: 'text-(--status-warning)',
    mark: 'text-muted-foreground',
    space: undefined,
    plain: undefined,
};
/** Code to read, its lines numbered. A long line wraps, so nothing scrolls sideways. */
export const CodeLines = memo(function CodeLines({
    text,
    tokens,
    label,
    seek,
}: {
    text: string;
    tokens: (text: string) => JsonToken[];
    /** What is shown, read aloud. */
    label: string;
    /** The line to show and mark; a new object goes there again. */
    seek?: { line: number } | undefined;
}) {
    const code = useRef<HTMLPreElement>(null);
    const lines = useMemo(() => codeLines(text, tokens), [text, tokens]);
    useEffect(() => {
        if (seek) {
            code.current?.querySelectorAll('code')[seek.line - 1]?.scrollIntoView({ block: 'center' });
        }
    }, [seek]);
    return (
        <pre
            ref={code}
            aria-label={label}
            data-slot="code-lines"
            className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 py-3 pr-3 font-mono text-xs leading-5"
        >
            {lines.map((line, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- a line is its number
                <span key={i} className="contents">
                    <span aria-hidden className="min-w-10 pl-3 text-right text-muted-foreground select-none">
                        {i + 1}
                    </span>
                    <code
                        data-sought={i + 1 === seek?.line || undefined}
                        className="min-w-0 bg-transparent p-0 font-mono whitespace-pre-wrap wrap-anywhere data-sought:bg-(--status-warning)/15"
                    >
                        {line.map(({ kind, text: part }, at) =>
                            INK[kind] ? (
                                // oxlint-disable-next-line react/no-array-index-key -- a piece is its place
                                <span key={at} className={INK[kind]}>
                                    {part}
                                </span>
                            ) : (
                                part
                            ),
                        )}
                        {'\n'}
                    </code>
                </span>
            ))}
        </pre>
    );
});
