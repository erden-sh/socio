/**
 * Where a project's files say something of an address, as the parser reads
 * them: whatever prefix, base, escape or line ending they have. Files a save
 * let in (`files.ts`) can still take it long, so only `files-main.ts` calls this.
 */
import { DataFactory, Lexer, Parser, type NamedNode, type TokenCallback } from 'n3';

export interface Place {
    file: string;
    line: number;
}

/**
 * Where the files first say something of each address, or else first name it.
 * `began` is told of each file as it is begun.
 */
export function placesIn(
    files: Readonly<Record<string, string>>,
    addresses: ReadonlySet<string>,
    began: (file: string) => void = () => {},
): Map<string, Place> {
    const said = new Map<string, Place>();
    const named = new Map<string, Place>();
    for (const [file, text] of Object.entries(files)) {
        began(file);
        /** The line of the token being read. */
        let line = 0;
        const lines = new WeakMap<object, number>();
        const parser = new Parser({
            format: 'text/turtle',
            factory: {
                ...DataFactory,
                namedNode<Iri extends string>(iri: Iri): NamedNode<Iri> {
                    const node = DataFactory.namedNode(iri);
                    if (line && addresses.has(iri)) {
                        lines.set(node, line);
                        if (!named.has(iri)) {
                            named.set(iri, { file, line });
                        }
                    }
                    return node;
                },
            },
            ...{
                lexer: {
                    tokenize(input: string, read: TokenCallback) {
                        for (const token of new Lexer({ n3: false }).tokenize(input)) {
                            line = token.line;
                            read(null!, token);
                        }
                    },
                },
            },
        });
        try {
            parser.parse(text, (_, quad) => {
                const at = quad && lines.get(quad.subject);
                if (at && !said.has(quad.subject.value)) {
                    said.set(quad.subject.value, { file, line: at });
                }
            });
        } catch {
            // Not Turtle: a save refuses that, so it names nothing here.
        }
    }
    return new Map([...named, ...said]);
}
