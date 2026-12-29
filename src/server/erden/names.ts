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

/** Asked at each piece: something to wait for when it has gone on long enough. */
function turns() {
    let since = performance.now();
    return () =>
        performance.now() - since <= TURN_MS
            ? undefined
            : setImmediate().then(() => {
                  since = performance.now();
              });
}

/**
 * Which of the `wanted` names the files know, to tell a rule about a misspelled class
 * from one about a class that has nothing yet. Erden's own list has only what is an
 * `owl:Class`. In doubt a name is known: a note mustn't send someone after a mistake
 * that isn't there.
 *
 * Any name in the words, and among the
 * rules one that something is said of, as a target always ends its phrase.
 */
export async function knownNames(
    files: Readonly<Record<string, string>>,
    wanted: ReadonlySet<string>,
): Promise<Set<string>> {
    const known = new Set<string>();
    const turn = turns();
    const longest = [...wanted].reduce((most, { length }) => Math.max(most, length), 0);
    for (const [file, turtle] of wanted.size ? Object.entries(files) : []) {
        if (!file.endsWith('.ttl')) {
            continue;
        }
        const rules = file.endsWith(ERDEN_SHAPES_SUFFIX);
        /** What each prefix puts before its names: what its address ends in, after the last `#` or `/`. */
        const tails = new Map<string, string>();
        const know = (piece: string) => {
            const address = piece.startsWith('<');
            const name = address ? addressOf(piece) : localName(piece);
            const tail = address ? '' : (tails.get(piece.slice(0, piece.indexOf(':') + 1)) ?? '');
            // One longer than any wanted isn't put together: there may be many, all long.
            for (const found of tail.length + name.length > longest
                ? [lastName(name)]
                : [lastName(name), tail + name]) {
                if (wanted.has(found)) {
                    known.add(found);
                }
            }
        };
        /** The prefix a declaration is about, between its `@prefix` and its address. */
        let declared: string | undefined;
        let before: string | undefined;
        for (const [piece] of turtle.matchAll(PIECES)) {
            const others = turn();
            if (others) {
                await others;
            }
            if (piece.startsWith('#')) {
                continue;
            }
            if (declared !== undefined && piece.startsWith('<')) {
                tails.set(declared, lastName(addressOf(piece)));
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

/** The longest base put together from others, and the longest address with `../` in it: a file can have thousands of either. */
const MAX_JOINED = 2_000;

/** What an address means where `base` holds (RFC 3986), as Erden's parser reads it. */
function against(base: string) {
    const whole = base.replace(/#[^]*$/, '');
    const path = whole.replace(/\?[^]*$/, '');
    const root = /^[^:/?#]+:(?:\/\/[^/?#]*)?/.exec(path)?.[0] ?? '';
    const folder = path.slice(0, Math.max(path.lastIndexOf('/') + 1, root.length));
    return (address: string): string | undefined => {
        if (/^[a-z][a-z\d+.-]*:/i.test(address)) {
            return address;
        }
        const full = address.startsWith('//')
            ? root.slice(0, root.indexOf(':') + 1) + address
            : address === '' || address.startsWith('#')
              ? whole + address
              : (address.startsWith('/') ? root : address.startsWith('?') ? path : folder) + address;
        if (!/(?:^|\/)\.\.?(?:[/?#]|$)/.test(address)) {
            return full;
        }
        return full.length <= MAX_JOINED && URL.canParse(full) ? new URL(full).href : undefined;
    };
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
    const longest = [...addresses].reduce((most, { length }) => Math.max(most, length), 0);
    for (const [file, turtle] of addresses.size ? Object.entries(files) : []) {
        const prefixes = new Map<string, string>();
        let resolved = against('');
        /** Whether a statement begins here; in a declaration, whose address comes next. */
        let begins = true;
        let declares: 'base' | 'prefix' | undefined;
        let prefix: string | undefined;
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
            if (begins && /^@?(?:prefix|base)$/i.test(piece)) {
                declares = /base$/i.test(piece) ? 'base' : 'prefix';
                continue;
            }
            if (declares && !piece.startsWith('<')) {
                prefix = piece;
                continue;
            }
            if (declares) {
                const written = addressOf(piece);
                const declared = resolved(written) ?? '';
                if (declares === 'base') {
                    resolved = against(declared === written || declared.length <= MAX_JOINED ? declared : '');
                } else {
                    prefixes.set(prefix!, declared);
                }
                // The dot after `@prefix` ends nothing else.
                [declares, begins] = [undefined, true];
                continue;
            }
            const colon = piece.indexOf(':');
            const address = piece.startsWith('<')
                ? resolved(addressOf(piece))
                : colon < 0 || /^["']/.test(piece)
                  ? undefined
                  : (prefixes.get(piece.slice(0, colon + 1)) ?? '') + localName(piece);
            if (
                address !== undefined &&
                // A longer one isn't looked at: there may be many, all long.
                address.length <= longest &&
                addresses.has(address) &&
                !(said.has(address) || (!begins && named.has(address)))
            ) {
                for (; counted < index; counted++) {
                    const code = turtle.charCodeAt(counted);
                    // A line ends with a line feed, a carriage return or both.
                    line += code === 13 || (code === 10 && turtle.charCodeAt(counted - 1) !== 13) ? 1 : 0;
                }
                (begins ? said : named).set(address, { file, line });
            }
            begins = endsStatement(piece) && !/^["'<]/.test(piece);
        }
    }
    return new Map([...named, ...said]);
}
