/**
 * Changes what a word is called, or what it means, inside the file that says
 * so. Only the text between its quotation marks is replaced, or one statement
 * added where there was no text; everything else in the file stays, character
 * for character. The new file is then read again, and unless it says exactly
 * what the old one did but for that text, nothing is written.
 *
 * Files a save let in (`files.ts`) can still take the parser long, so only
 * `files-main.ts` calls this.
 */
import { DataFactory, Lexer, Parser, type Literal, type NamedNode, type Quad, type TokenCallback } from 'n3';

import {
    ERDEN_SHAPES_SUFFIX,
    erdenFilesInOrder,
    type ErdenText,
    type WriteErdenWordBody,
} from '@socio/shared/erden/api';

import { chosen, wordFile } from './words.js';

const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const SAYS = { label: `${RDFS}label`, meaning: `${RDFS}comment` } as const;

export type WordsWritten =
    /** The files that change, whole. */
    | { files: Record<string, string> }
    /** What it said isn't there any more. */
    | { refused: 'changed' }
    /** It can't be told for sure what to replace: a person has to, in this file. */
    | { refused: 'unsure'; file: string; line?: number };

/** Where a piece of the text is. */
interface Span {
    start: number;
    end: number;
}
interface Piece extends Span {
    type: string;
    line: number;
}
interface Statement {
    quad: Quad;
    /** The quoted text it ends with, if it has one. */
    quoted?: Piece | undefined;
    /** The piece at which it was complete. */
    at: number;
}
export interface Read {
    statements: Statement[];
    pieces: Piece[];
    prefixes: Map<string, string>;
}

const BETWEEN = /(?:[ \t\r\n]|#[^\r\n]*)*/y;

/** A file as the parser reads it, each statement with its place. It throws for what isn't Turtle. */
export function read(text: string): Read {
    const pieces: Piece[] = [];
    const statements: Statement[] = [];
    const prefixes = new Map<string, string>();
    const places = new WeakMap<object, Piece>();
    let quoted: Piece | undefined;
    let blanks = 0;
    const parser = new Parser({
        format: 'text/turtle',
        factory: {
            ...DataFactory,
            // The same names each time a file is read, so that two readings compare.
            blankNode: (name?: string) => DataFactory.blankNode(name ?? `socio-${blanks++}`),
            literal(value: string | number, kind?: string | NamedNode): Literal {
                const node = DataFactory.literal(value, kind);
                if (quoted) {
                    places.set(node, quoted);
                }
                return node;
            },
        },
        blankNodePrefix: '',
        ...{
            lexer: {
                tokenize(input: string, next: TokenCallback) {
                    let at = input.startsWith('\uFEFF') ? 1 : 0;
                    for (const token of new Lexer({ n3: false }).tokenize(input)) {
                        BETWEEN.lastIndex = at;
                        BETWEEN.exec(input);
                        at = BETWEEN.lastIndex;
                        if (token.type === 'type' || token.type === 'typeIRI') {
                            at += '^^'.length;
                        }
                        // The lexer counts within a line; how long a piece is, it says exactly.
                        const { start, end } = token as unknown as Span;
                        const all = input.slice(at, at + end - start);
                        const piece = { type: token.type, line: token.line, start: at, end: at + all.trimEnd().length };
                        pieces.push(piece);
                        at += all.length;
                        if (token.type === 'literal') {
                            quoted = /^(["'])[^]*\1$/.test(all) ? piece : undefined;
                        }
                        next(null!, token);
                    }
                },
            },
        },
    });
    parser.parse(
        text,
        (error, quad) => {
            if (error) {
                throw error;
            }
            if (quad) {
                statements.push({ quad, quoted: places.get(quad.object), at: pieces.length - 1 });
            }
        },
        (prefix, iri) => prefixes.set(prefix, typeof iri === 'string' ? iri : iri.value),
    );
    return { statements, pieces, prefixes };
}

export const keyOf = ({ subject, predicate, object }: Quad) => JSON.stringify([subject.id, predicate.id, object.id]);

/** Whether `after` says what `before` does, with this one statement in the place of `removed`, or new. */
function onlyThat(before: Read, after: Read, wanted: Quad, removed: boolean) {
    const [old, now] = [before, after].map(({ statements }) => statements.map(({ quad }) => keyOf(quad))) as [
        string[],
        string[],
    ];
    const differs = now.findIndex((key, i) => key !== old[i]);
    return (
        differs >= 0 &&
        now[differs] === keyOf(wanted) &&
        now.length === old.length + (removed ? 0 : 1) &&
        now.slice(differs + 1).every((key, i) => key === old[differs + i + (removed ? 1 : 0)])
    );
}

/** `text` as Turtle has it between these quotation marks. */
export function between(marks: string, text: string, eol: string) {
    const mark = marks[0]!;
    const escaped = text.replaceAll('\\', '\\\\').replaceAll('\t', '\\t');
    if (marks.length === 1) {
        return marks + escaped.replaceAll(mark, `\\${mark}`).replaceAll('\n', '\\n') + marks;
    }
    // Longer texts keep their line breaks and lone quotation marks. A line break typed in
    // a file with Windows' would become two characters, so there it is written out.
    const kept = escaped.replace(new RegExp(`${mark}(?=${mark}|$)`, 'g'), `\\${mark}`);
    return marks + (eol === '\n' ? kept : kept.replaceAll('\n', '\\n')) + marks;
}

/** A text of a word, and the statement that says it. */
interface Said extends ErdenText {
    file: string;
    statement: Statement;
}
/** Every text a word has of one sort, in the order `words.ts` reads them. */
const textsOf = (readings: ReadonlyMap<string, Read>, iri: string, says: string): Said[] =>
    [...readings].flatMap(([file, { statements }]) =>
        statements.flatMap((statement) => {
            const { subject, predicate, object } = statement.quad;
            return subject.id === iri && predicate.value === says && object.termType === 'Literal'
                ? [{ text: object.value, lang: object.language, file, statement }]
                : [];
        }),
    );

/** What the reader of a save has of a text and, for one that isn't there, where it would go and in what language. */
function seenOf(
    readings: ReadonlyMap<string, Read>,
    iri: string,
    part: keyof typeof SAYS,
    languages: readonly string[],
) {
    const beside = chosen(textsOf(readings, iri, SAYS[part === 'label' ? 'meaning' : 'label']), languages);
    const said = [...readings].flatMap(([file, { statements }]) =>
        statements
            .filter(({ quad }) => quad.subject.id === iri)
            .map(({ quad }) => ({ file, says: quad.predicate.value, object: quad.object })),
    );
    return {
        shown: chosen(textsOf(readings, iri, SAYS[part]), languages),
        ...wordFile(said, languages),
        language: beside ? (beside.lang ?? '') : (languages[0]?.split('-')[0] ?? ''),
    };
}
type Seen = ReturnType<typeof seenOf>;

/**
 * Whether a text is still what they read: the same in the same file. When they
 * read that there is none, there still is none, and the word is still in the
 * same file, and its other text, if any, in the same language.
 */
function stillSo(then: Seen, now: Seen, was: { text: string; lang?: string | undefined } | null) {
    if (then.isWord !== now.isWord) {
        return false;
    }
    return was
        ? [then, now].every(({ shown }) => shown?.text === was.text && (shown.lang ?? '') === (was.lang ?? '')) &&
              then.shown?.file === now.shown?.file
        : !then.shown && !now.shown && !!now.home && then.home === now.home && then.language === now.language;
}

/** One text of one word changed: the new file, or why not. */
function writeText(
    files: Readonly<Record<string, string>>,
    readings: ReadonlyMap<string, Read>,
    iri: string,
    says: string,
    now: string,
    { home, language }: Seen,
    languages: readonly string[],
): { file: string; text: string } | Exclude<WordsWritten, { files: unknown }> {
    const texts = textsOf(readings, iri, says);
    const shown = chosen(texts, languages);
    const write = (file: string, before: Read, text: string, wanted: Quad, removed: boolean, line?: number) => {
        let sure = false;
        try {
            sure = onlyThat(before, read(text), wanted, removed);
        } catch {
            // Not Turtle any more.
        }
        return sure ? { file, text } : ({ refused: 'unsure', file, ...(line ? { line } : {}) } as const);
    };

    if (shown) {
        const { file, statement, lang } = shown;
        const reading = readings.get(file)!;
        const { quad, quoted } = statement;
        const line = quoted?.line ?? reading.pieces[statement.at]!.line;
        // Said twice in one language: whoever changes one has to see the other.
        if (!quoted || texts.filter((other) => other.file === file && other.lang === lang).length > 1) {
            return { refused: 'unsure', file, line };
        }
        const text = files[file]!;
        const marks = /^(?:"""|'''|["'])/.exec(text.slice(quoted.start, quoted.end))![0];
        // An empty text begins like one between three.
        const own = quoted.end - quoted.start === 2 ? marks[0]! : marks;
        const { language: tag, datatype } = quad.object as Literal;
        const object = DataFactory.literal(now, tag || datatype);
        return write(
            file,
            reading,
            text.slice(0, quoted.start) + between(own, now, eolOf(text)) + text.slice(quoted.end),
            DataFactory.quad(quad.subject, quad.predicate, object),
            true,
            line,
        );
    }

    // At the end of the statement that is first about the word in its file.
    const file = home!;
    const reading = readings.get(file)!;
    const first = reading.statements.find(({ quad }) => quad.subject.id === iri)!;
    const { pieces, prefixes } = reading;
    const end = pieces.findIndex(({ type }, i) => i >= first.at && type === '.');
    const last = pieces[end - 1]!;
    const text = files[file]!;
    const prefix = [...prefixes].find(([, address]) => address === RDFS)?.[0];
    const name = prefix === undefined ? `<${says}>` : `${prefix}:${says.slice(RDFS.length)}`;
    const eol = eolOf(text);
    const added = `${last.type === ';' ? '' : ' ;'}${eol}    ${name} ${between('"', now, eol)}${language && `@${language}`}`;
    return write(
        file,
        reading,
        text.slice(0, last.end) + added + text.slice(last.end),
        DataFactory.quad(
            first.quad.subject,
            DataFactory.namedNode(says),
            DataFactory.literal(now, language || undefined),
        ),
        false,
        last.line,
    );
}

export const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * The files with this word changed. `languages`: those of whoever changes it,
 * which say what text they see (`words.ts`). A text the word didn't have goes
 * into the file it is shown to be in, in the language of the other text they
 * see, or in their own.
 */
export function writeWord(
    files: Readonly<Record<string, string>>,
    { iri, ...change }: Omit<WriteErdenWordBody, 'revision'>,
    languages: readonly string[],
    began: (file: string) => void = () => {},
    /** The files as they were in the revision they read. */
    seen: Readonly<Record<string, string>> = files,
): WordsWritten {
    const all = { ...files };
    const readAll = (these: Readonly<Record<string, string>>, known?: ReadonlyMap<string, Read>) =>
        new Map(
            erdenFilesInOrder(these)
                .filter((name) => !name.endsWith(ERDEN_SHAPES_SUFFIX))
                .map((file) => {
                    const same = these[file] === files[file] ? known?.get(file) : undefined;
                    began(file);
                    return [file, same ?? read(these[file]!)] as const;
                }),
        );
    const readings = readAll(files);
    const before = seen === files ? new Map(readings) : readAll(seen, readings);
    const asked = (['label', 'meaning'] as const).flatMap((part) => {
        const said = change[part];
        return said && said.was?.text !== said.now ? [{ part, ...said }] : [];
    });
    // All of them before any is written, which the others would see.
    const seenNow = new Map(asked.map(({ part }) => [part, seenOf(readings, iri, part, languages)]));
    if (asked.some(({ part, was }) => !stillSo(seenOf(before, iri, part, languages), seenNow.get(part)!, was))) {
        return { refused: 'changed' };
    }
    const changed: Record<string, string> = {};
    for (const { part, now } of asked) {
        const written = writeText(all, readings, iri, SAYS[part], now, seenNow.get(part)!, languages);
        if ('refused' in written) {
            return written;
        }
        const { file, text } = written;
        all[file] = changed[file] = text;
        readings.set(file, read(text));
    }
    return { files: changed };
}
