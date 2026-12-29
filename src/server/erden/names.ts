/**
 * The names a project's files may declare, to tell a rule about a misspelled
 * class from one about a class that has nothing yet. Erden's own list has only
 * what is an `owl:Class`. In doubt a name is known: a note mustn't send someone
 * after a mistake that isn't there.
 *
 * It runs on the server's thread, so it goes over each file once, whatever the
 * rules, and lets others in every few milliseconds. Erden read them already: they are Turtle.
 */
import { setImmediate } from 'node:timers/promises';

import { ERDEN_SHAPES_SUFFIX } from '@socio/shared/erden/api';

/** Turtle's pieces: strings and comments, addresses, punctuation, and all else, a name or a number with the dot after it. */
const PIECES =
    /"""(?:[^"\\]+|\\[^]|"(?!""))*"""|'''(?:[^'\\]+|\\[^]|'(?!''))*'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|#.*|<[^<>\s]*>|[;,()[\]{}]|(?:\\.|[^\s"'#<>;,()[\]{}\\])+/g;

/** How long it goes on before others have their turn. */
const TURN_MS = 8;

/** What an address ends in, after the last `#` or `/`. */
export const lastName = (iri: string) => /[^#/]*$/.exec(iri)![0];

function nameOf(piece: string): string {
    if (piece.startsWith('<')) {
        return lastName(piece.slice(1, -1));
    }
    const colon = piece.indexOf(':');
    return colon < 0
        ? ''
        : piece
              .slice(colon + 1)
              .replace(/\.+$/, '')
              .replace(/\\(.)/g, '$1');
}

/** Any name in the words, and among the rules one that something is said of: a target always ends its phrase. */
export async function knownNames(files: Readonly<Record<string, string>>): Promise<Set<string>> {
    const known = new Set<string>();
    let since = performance.now();
    let pieces = 0;
    for (const [file, turtle] of Object.entries(files)) {
        if (!file.endsWith('.ttl')) {
            continue;
        }
        const rules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        let before: string | undefined;
        for (const [piece] of turtle.matchAll(PIECES)) {
            if (++pieces % 500 === 0 && performance.now() - since > TURN_MS) {
                await setImmediate();
                since = performance.now();
            }
            if (piece.startsWith('#')) {
                continue;
            }
            if (before !== undefined && !/^[;,()[\]{}.]/.test(piece)) {
                known.add(nameOf(before));
            }
            const named = !/^["';,()[\]{}]/.test(piece);
            if (named && !rules) {
                known.add(nameOf(piece));
            }
            before = named && !piece.endsWith('.') ? piece : undefined;
        }
    }
    return known;
}
