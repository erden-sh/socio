/**
 * Where a project's files say something of an address, as the parser reads
 * them: whatever prefix, base, escape or line ending they have. Files a save
 * let in (`files.ts`) can still take it long, so only `files-main.ts` calls this.
 */
import { DataFactory, Lexer, Parser, type Literal, type NamedNode, type Quad, type TokenCallback } from 'n3';

import { ERDEN_SHAPES_SUFFIX } from '@socio/shared/erden/api';

import { statedAs, type Stated } from './names.js';

export interface Place {
    file: string;
    line: number;
}

/**
 * Where the files first say something of each address, or else first name it,
 * and where they state each of `stated`: the line of the value. A statement
 * that is there twice, or not in these words, has none: a wrong line would be
 * worse. `began` is told of each file as it is begun.
 */
export function placesIn(
    files: Readonly<Record<string, string>>,
    addresses: ReadonlySet<string>,
    began: (file: string) => void = () => {},
    stated: readonly Stated[] = [],
): Map<string, Place> {
    /** Each as the parser has it, whatever way it is written. */
    const sought = new Map(
        stated.flatMap((one) => {
            const quad = statement(one);
            return quad ? [[keyOf(quad), statedAs(one)] as const] : [];
        }),
    );
    const values = new Map<string, Place | undefined>();
    const said = new Map<string, Place>();
    const named = new Map<string, Place>();
    for (const [file, text] of Object.entries(files)) {
        began(file);
        /** The line of the token being read. */
        let line = 0;
        /** The line where the last literal begins; what kind it is may come after it. */
        let literalLine = 0;
        const lines = new WeakMap<object, number>();
        const parser = new Parser({
            format: 'text/turtle',
            factory: {
                ...DataFactory,
                namedNode<Iri extends string>(iri: Iri): NamedNode<Iri> {
                    const node = DataFactory.namedNode(iri);
                    if (line) {
                        lines.set(node, line);
                        if (addresses.has(iri) && !named.has(iri)) {
                            named.set(iri, { file, line });
                        }
                    }
                    return node;
                },
                literal(value: string | number, kind?: string | NamedNode): Literal {
                    const node = DataFactory.literal(value, kind);
                    lines.set(node, literalLine);
                    return node;
                },
            },
            ...{
                lexer: {
                    tokenize(input: string, read: TokenCallback) {
                        for (const token of new Lexer({ n3: false }).tokenize(input)) {
                            line = token.line;
                            if (token.type === 'literal') {
                                literalLine = line;
                            }
                            read(null!, token);
                        }
                    },
                },
            },
        });
        try {
            parser.parse(text, (_, quad) => {
                const at = quad && addresses.has(quad.subject.value) && lines.get(quad.subject);
                // The rules' own file says nothing of the things they are about.
                const value = quad && !file.endsWith(ERDEN_SHAPES_SUFFIX) ? sought.get(keyOf(quad)) : undefined;
                if (value) {
                    const valueAt = lines.get(quad.object);
                    values.set(value, values.has(value) || !valueAt ? undefined : { file, line: valueAt });
                }
                if (at && !said.has(quad.subject.value)) {
                    said.set(quad.subject.value, { file, line: at });
                }
            });
        } catch {
            // Not Turtle: a save refuses that, so it names nothing here.
        }
    }
    return new Map([
        ...named,
        ...said,
        ...[...values].flatMap(([key, place]) => (place ? [[key, place] as const] : [])),
    ]);
}

const keyOf = ({ subject, predicate, object }: Quad) => `${subject.id} ${predicate.id} ${object.id}`;

/** The statement itself; nothing for a path of several steps, which no file states. */
function statement({ about, path, term }: Stated): Quad | undefined {
    try {
        const [quad, ...more] = new Parser({ format: 'n-triples' }).parse(`<${about}> <${path}> ${term} .`);
        return more.length ? undefined : quad;
    } catch {
        return undefined;
    }
}
