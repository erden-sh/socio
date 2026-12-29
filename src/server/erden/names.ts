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

/** The longest end of a prefix's address that is put before its names. */
const MAX_TAIL = 200;

/** What an address ends in, after the last `#` or `/`. */
export const lastName = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);

/** Whether a statement ends with this piece: `\.` is a dot of its name. */
const endsStatement = (piece: string) => piece.endsWith('.') && piece.at(-2) !== '\\';

/** An address between its `<` and `>`, as it is meant. */
const addressOf = (piece: string) =>
    piece
        .slice(1, -1)
        .replace(/\\u([\da-f]{4})|\\U([\da-f]{8})/gi, (_, short?: string, long?: string) =>
            String.fromCodePoint(Math.min(Number.parseInt((short ?? long)!, 16), 0x10ffff)),
        );

/** A prefixed name after its prefix, as it is meant, or nothing. */
function localName(piece: string): string {
    const colon = piece.indexOf(':');
    if (colon < 0) {
        return '';
    }
    let end = piece.length;
    while (end > colon + 1 && piece[end - 1] === '.' && piece[end - 2] !== '\\') {
        end--;
    }
    return piece.slice(colon + 1, end).replace(/\\(.)/g, '$1');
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
        /** What each prefix puts before a name, where its address goes on after the last `#` or `/`. */
        const tails = new Map<string, string>();
        const know = (piece: string) => {
            if (piece.startsWith('<')) {
                known.add(lastName(addressOf(piece)));
                return;
            }
            const name = localName(piece);
            known.add(lastName(name));
            const tail = tails.get(piece.slice(0, piece.indexOf(':') + 1));
            if (tail) {
                known.add(lastName(tail + name));
            }
        };
        let before: string | undefined;
        for (const [piece] of turtle.matchAll(PIECES)) {
            if (++pieces % 500 === 0 && performance.now() - since > TURN_MS) {
                await setImmediate();
                since = performance.now();
            }
            if (piece.startsWith('#')) {
                continue;
            }
            if (before?.endsWith(':') && piece.startsWith('<')) {
                tails.set(before, lastName(addressOf(piece)).slice(0, MAX_TAIL));
            }
            if (before !== undefined && !/^[;,()[\]{}.]/.test(piece)) {
                know(before);
            }
            const named = !/^["';,()[\]{}]/.test(piece);
            if (named && !rules) {
                know(piece);
            }
            before = named && !endsStatement(piece) ? piece : undefined;
        }
    }
    return known;
}
