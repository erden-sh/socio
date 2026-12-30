/**
 * The names a project's files may declare, to tell a rule about a misspelled
 * class from one about a class that has nothing yet. Erden's own list has only
 * what is an `owl:Class`. In doubt a name is known: a note mustn't send someone
 * after a mistake that isn't there.
 *
 * Files a save let in (`files.ts`) can still take the parser long, so only
 * `files-main.ts` calls this.
 */
import { Parser, type Term } from 'n3';

import { ERDEN_SHAPES_SUFFIX } from '@socio/shared/erden/api';

import { lastName } from './names.js';

/**
 * Which of the `wanted` names the files know: any name in the words, and among the
 * rules one that something is said of. `began` is told of each file as it is begun.
 */
export function namesIn(
    files: Readonly<Record<string, string>>,
    wanted: ReadonlySet<string>,
    began: (file: string) => void = () => {},
): Set<string> {
    const known = new Set<string>();
    const know = (term: Term) => {
        const name = term.termType === 'NamedNode' ? lastName(term.value) : '';
        if (wanted.has(name)) {
            known.add(name);
        }
    };
    for (const [file, text] of Object.entries(files)) {
        began(file);
        const rules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        for (const { subject, predicate, object } of new Parser({ format: 'text/turtle' }).parse(text)) {
            know(subject);
            if (!rules) {
                know(predicate);
                know(object.termType === 'Literal' ? object.datatype : object);
            }
        }
    }
    return known;
}
