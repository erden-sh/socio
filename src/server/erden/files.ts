/**
 * What a project's file may say. It is read with the parser Erden itself uses,
 * whatever way a term is written, and refused when it isn't Turtle or names
 * something Erden would fetch, follow or run: another ontology or shapes
 * graph, a query or a script. Erden runs as the server's own user
 * (`runner.ts`), so this holds until it has a user or container of its own.
 *
 * The parser takes minutes, or gigabytes, over some small files. Only
 * `files-main.ts` calls this, in a process that can be stopped (`reader.ts`).
 */
import { Parser } from 'n3';

import { coded, specPath, type SpecProblem } from '@socio/shared/dataset-query/spec';

const SHACL = 'http://www.w3.org/ns/shacl#';
const IMPORTS = 'http://www.w3.org/2002/07/owl#imports';
/** SHACL's terms for a query, a script or another graph. */
const RUNS = /^(?:ask|construct|entailment|js.*|JS.*|select|shapesGraph|sparql|SPARQL.*|update)$/;
const outside = (iri: string) => iri === IMPORTS || (iri.startsWith(SHACL) && RUNS.test(iri.slice(SHACL.length)));

/** What keeps a file out, or nothing. */
export function fileProblem(file: string, text: string): SpecProblem | undefined {
    const at = specPath(['files', file]);
    try {
        for (const { subject, predicate, object } of new Parser({ format: 'text/turtle' }).parse(text)) {
            // As a subject or a value too: a file could say that a term of its own means the same.
            const found = [predicate, subject, object].find((t) => t.termType === 'NamedNode' && outside(t.value));
            if (found) {
                const term = found.value.slice(0, 200);
                return coded(
                    at,
                    'turtle_outside',
                    `Take out ${term}: a project’s file can’t import, query or run anything.`,
                    { file, term },
                );
            }
        }
        return undefined;
    } catch (error) {
        const line = (error as { context?: { line?: number } }).context?.line;
        return line
            ? coded(at, 'turtle_syntax', `Line ${line} of ${file} isn’t Turtle that can be read.`, { file, line })
            : coded(at, 'turtle_unreadable', `${file} isn’t Turtle that can be read.`, { file });
    }
}
