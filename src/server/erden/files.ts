/**
 * What a project's file may say. It is read with the parser Erden itself uses,
 * whatever way a term is written, and refused when it isn't Turtle or names
 * something Erden would fetch, follow or run: another ontology or shapes
 * graph, a query or a script. Erden runs as the server's own user
 * (`runner.ts`), so this holds until it has a user or container of its own.
 */
import { Parser } from 'n3';

import type { ErdenFileProblem } from '@socio/shared/erden/api';

const SHACL = 'http://www.w3.org/ns/shacl#';
const IMPORTS = 'http://www.w3.org/2002/07/owl#imports';
/** SHACL's terms for a query, a script or another graph. */
const RUNS = /^(?:ask|construct|entailment|js.*|JS.*|select|shapesGraph|sparql|SPARQL.*|update)$/;
const outside = (iri: string) => iri === IMPORTS || (iri.startsWith(SHACL) && RUNS.test(iri.slice(SHACL.length)));

/** What keeps a file out, or nothing. */
export function fileProblem(file: string, text: string): ErdenFileProblem | undefined {
    try {
        for (const { subject, predicate, object } of new Parser({ format: 'text/turtle' }).parse(text)) {
            // As a subject or a value too: a file could say that a term of its own means the same.
            const term = [predicate, subject, object].find((t) => t.termType === 'NamedNode' && outside(t.value));
            if (term) {
                return {
                    file,
                    code: 'outside',
                    message: `Projects can’t use ${term.value}: a file can’t import, query or run anything.`,
                };
            }
        }
        return undefined;
    } catch (error) {
        const line = (error as { context?: { line?: number } }).context?.line;
        return { file, ...(line ? { line } : {}), code: 'syntax', message: 'This isn’t Turtle that can be read.' };
    }
}
