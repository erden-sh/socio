/**
 * What a project's files name, and where, for what Erden doesn't say itself.
 *
 * It runs on the server's thread, so it goes over each file once, whatever is
 * looked for, and lets others in every few milliseconds. Erden read them already: they are Turtle.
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

/** Told of each piece; something to wait for when it has gone on long enough. */
function turns() {
    let since = performance.now();
    let pieces = 0;
    return () => {
        if (++pieces % 500 || performance.now() - since <= TURN_MS) {
            return undefined;
        }
        return setImmediate().then(() => {
            since = performance.now();
        });
    };
}

/**
 * The names the files may declare, to tell a rule about a misspelled class from
 * one about a class that has nothing yet. Erden's own list has only what is an
 * `owl:Class`. In doubt a name is known: a note mustn't send someone after a
 * mistake that isn't there.
 *
 * Any name in the words, and among the rules one that something is said of: a target always ends its phrase.
 */
export async function knownNames(files: Readonly<Record<string, string>>): Promise<Set<string>> {
    const known = new Set<string>();
    const turn = turns();
    for (const [file, turtle] of Object.entries(files)) {
        if (!file.endsWith('.ttl')) {
            continue;
        }
        const rules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        let before: string | undefined;
        for (const [piece] of turtle.matchAll(PIECES)) {
            const others = turn();
            if (others) {
                await others;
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

export interface Place {
    file: string;
    line: number;
}

/**
 * Where the files first say something of each of these addresses, or else first
 * name it. An address is read as it is written: with one of the file's prefixes, or whole.
 */
export async function placesOf(
    files: Readonly<Record<string, string>>,
    addresses: ReadonlySet<string>,
): Promise<Map<string, Place>> {
    const said = new Map<string, Place>();
    const named = new Map<string, Place>();
    const turn = turns();
    for (const [file, turtle] of addresses.size ? Object.entries(files) : []) {
        const prefixes = new Map<string, string>();
        /** Pieces since the last statement ended; what the two after `@prefix` are. */
        let begins = true;
        let prefix: string | undefined;
        let declares = false;
        let line = 1;
        let counted = 0;
        for (const { 0: piece, index } of turtle.matchAll(PIECES)) {
            const others = turn();
            if (others) {
                await others;
            }
            if (piece.startsWith('#')) {
                continue;
            }
            if (begins && /^@?prefix$/i.test(piece)) {
                declares = true;
                continue;
            }
            if (declares && prefix === undefined) {
                prefix = piece;
                continue;
            }
            if (declares) {
                prefixes.set(prefix!, piece.slice(1, -1));
                [declares, prefix, begins] = [false, undefined, true];
                continue;
            }
            const colon = piece.indexOf(':');
            const address = piece.startsWith('<')
                ? piece.slice(1, -1)
                : colon < 0 || /^["']/.test(piece)
                  ? undefined
                  : (prefixes.get(piece.slice(0, colon + 1)) ?? '') + nameOf(piece);
            if (
                address !== undefined &&
                addresses.has(address) &&
                !(said.has(address) || (!begins && named.has(address)))
            ) {
                for (; counted < index; counted++) {
                    line += turtle.charCodeAt(counted) === 10 ? 1 : 0;
                }
                (begins ? said : named).set(address, { file, line });
            }
            begins = piece.endsWith('.') && !/^["'<]/.test(piece);
        }
    }
    return new Map([...named, ...said]);
}
