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
export const lastName = (iri: string) => iri.slice(Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/')) + 1);

/** Whether a statement ends with this piece: `\.` is a dot of its name. */
const endsStatement = (piece: string) => piece.endsWith('.') && piece.at(-2) !== '\\';

/** An address between its `<` and `>`, as it is meant. */
const addressOf = (piece: string) =>
    piece
        .slice(1, -1)
        .replace(/\\u([\dA-Fa-f]{4})|\\U([\dA-Fa-f]{8})/g, (_, short?: string, long?: string) =>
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

/**
 * Which of the `wanted` names the files know: any name in the words, and among the
 * rules one that something is said of, as a target always ends its phrase.
 */
export async function knownNames(
    files: Readonly<Record<string, string>>,
    wanted: ReadonlySet<string>,
): Promise<Set<string>> {
    const known = new Set<string>();
    let since = performance.now();
    let pieces = 0;
    for (const [file, turtle] of wanted.size ? Object.entries(files) : []) {
        if (!file.endsWith('.ttl')) {
            continue;
        }
        const rules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        /** Where a prefix's address goes on after its last `#` or `/`: the wanted names by what follows that. */
        const byRest = new Map<string, Map<string, string>>();
        const know = (piece: string) => {
            const address = piece.startsWith('<');
            const name = address ? addressOf(piece) : localName(piece);
            const whole = address ? undefined : byRest.get(piece.slice(0, piece.indexOf(':') + 1))?.get(name);
            for (const found of [lastName(name), whole]) {
                if (found !== undefined && wanted.has(found)) {
                    known.add(found);
                }
            }
        };
        /** The prefix a declaration is about, between its `@prefix` and its address. */
        let declared: string | undefined;
        let before: string | undefined;
        for (const [piece] of turtle.matchAll(PIECES)) {
            // A prefix goes over all the wanted names: it asks for the time at each.
            if ((++pieces % 500 === 0 || declared !== undefined) && performance.now() - since > TURN_MS) {
                await setImmediate();
                since = performance.now();
            }
            if (piece.startsWith('#')) {
                continue;
            }
            if (declared !== undefined && piece.startsWith('<')) {
                const tail = lastName(addressOf(piece));
                const longer = tail ? [...wanted].filter((name) => name.startsWith(tail)) : [];
                byRest.set(declared, new Map(longer.map((name) => [name.slice(tail.length), name])));
            }
            declared = before !== undefined && /^@?prefix$/i.test(before) ? piece : undefined;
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
