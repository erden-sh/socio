import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import {
    ERDEN_SHAPES_SUFFIX,
    type ErdenProject,
    type ErdenProjectSave,
    type ErdenProjectSummary,
    type ErdenText,
    type ErdenWord,
    type ErdenWordRef,
    type ErdenWords,
} from '@socio/shared/erden/api';
import { calledOf, calledTheSame } from '@socio/shared/erden/called';
import { dateTimeFormat } from '@socio/shared/locale';
import { codeLines } from '@socio/shared/text/code-lines';
import type { JsonToken } from '@socio/shared/text/json-tokens';
import { turtleTokens } from '@socio/shared/text/turtle-tokens';

import { BUNDLED } from '../i18n/bundled';
import { dashboards, erden, type Line, type Words } from '../i18n/words';
import type { Asked } from '../sync/erden-check';
import type { ShellWorkspace } from '../sync/shell';

import { wordsWith } from './dataset-problems';

// Erden projects on the phone, to read, under Node: whether the workspace has them, the list's rows,
// and a project's words as the rows a screen draws. The words, their order and every line are the
// web's (`erden`; which are called the same is shared's), but for the order inside a word: what it
// is called, what it means and its rules first, then what it has to do with other words, so a screen
// reader says what matters before the links.

/** The web's flag, as the server evaluated it for the person (packages/shared/src/flags.ts). */
const ERDEN_FLAG = 'erden-projects';

/** Whether the workspace has Erden projects for the person: More's row, Search's and the screens. */
export const erdenOn = (workspace: Pick<ShellWorkspace, 'flags'> | null | undefined): boolean =>
    workspace?.flags?.on.includes(ERDEN_FLAG) === true;

type Say = (line: Line) => string;

/** The line that always says when something was read, and whether the last read got no answer. */
export const readLine = (readAt: number, offline: boolean): Words =>
    dashboards(offline ? 'list.offline' : 'list.updated', { time: readAt });

/** The web page where a project is changed. */
export const editHref = (id: string) => `/erden/${encodeURIComponent(id)}?edit=1`;

/** Whether the person may change it: on the web, which has the editor. */
export const editsOnWeb = (project: ErdenProject) => project.canEdit && project.archivedAt === null;

const day = dateTimeFormat({ dateStyle: 'medium' });

const moment = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });
/** When a save was made: "Dec 30, 2026, 9:05 AM". */
export const savedLine = ({ savedAt }: ErdenProjectSave) => moment.format(savedAt);
/** Over an earlier save: that what follows is of then. */
export const earlierLine = (save: ErdenProjectSave, say: Say) =>
    plain(filled(say(erden('earlier.line-of')), { time: [{ text: savedLine(save) }] }));

export interface ProjectRow {
    readonly id: string;
    readonly name: string;
    /** "Changed Dec 30, 2026", or when it was archived. */
    readonly line: string;
}

export const projectRow = (say: Say, { id, name, updatedAt, archivedAt }: ErdenProjectSummary): ProjectRow => ({
    id,
    name,
    line: plain(
        filled(say(erden(archivedAt === null ? 'list.changed' : 'list.archived-on')), {
            day: [{ text: day.format(archivedAt ?? updatedAt) }],
        }),
    ),
});

/** A piece of a line. `word`: it leads to the word in that place. */
export interface Piece extends ErdenText {
    readonly word?: number;
}

/**
 * A line of the web's with its places filled in: `A kind of <words/>`. The web puts elements there;
 * here each is pieces of text. A place nobody fills stays empty.
 */
export function filled(line: string, places: Readonly<Record<string, readonly Piece[]>>): Piece[] {
    return line
        .split(/(<\w+\/>)/)
        .flatMap((part) => {
            const place = /^<(\w+)\/>$/.exec(part)?.[1];
            return place === undefined ? [{ text: part }] : (places[place] ?? []);
        })
        .filter(({ text }) => text !== '');
}

/**
 * Whether a line in the app's `language` has a piece that isn't in it: a screen reader takes one language an
 * element. English in general is the app's `en-US`; `en-GB` is another.
 */
export const mixed = (pieces: readonly Piece[], language: string) =>
    pieces.some(({ lang }) => lang !== undefined && !`${language}-`.toLowerCase().startsWith(`${lang}-`.toLowerCase()));

export const plain = (pieces: readonly Piece[]) => pieces.map(({ text }) => text).join('');

export interface WordRow {
    readonly kind: 'word';
    readonly key: string;
    /** Its place among the words, which links name. */
    readonly word: number;
    readonly name: ErdenText;
    /** Whether the files call it something, or only its short name is known. */
    readonly labeled: boolean;
    readonly meaning?: ErdenText;
    readonly rules: readonly { readonly rule: ErdenText; readonly from: readonly Piece[] }[];
    /** What it is a kind of, and which others are called the same. */
    readonly others: readonly (readonly Piece[])[];
    /** Where else it is defined, and as what. */
    readonly also: readonly { readonly file: string; readonly line: string; readonly texts: readonly ErdenText[] }[];
    /** "2 more rules are in the files." */
    readonly more: string | null;
}
/** A line of a file: its number, from 1, and its pieces. */
export interface LineRow {
    readonly kind: 'line';
    readonly key: string;
    readonly number: number;
    readonly pieces: readonly JsonToken[];
}
export type WordsRow =
    | WordRow
    /** `files`: it leads to the project's files. */
    | { readonly kind: 'heading' | 'note' | 'files'; readonly key: string; readonly text: string };

const link = ({ word, ...said }: ErdenWordRef): Piece => (word === undefined ? said : { ...said, word });
const listed = (refs: readonly ErdenWordRef[]) =>
    refs.flatMap((ref, i) => (i ? [{ text: ', ' }, link(ref)] : [link(ref)]));

/** What a project says in words, a row for each: the classes, then the properties under their heading. */
export function wordsRows(say: Say, { words, rules, moreWords, rest }: ErdenWords): WordsRow[] {
    const same = calledTheSame(words);
    const rowOf = (word: ErdenWord, i: number): WordRow => {
        const called = same[i]!.map(({ file, here, words: those, more }) => {
            const several = those.length > 1;
            const names = listed(those.map((other) => ({ text: words[other]!.name, word: other })));
            const key = here ? (several ? 'others-here' : 'another-here') : several ? 'others' : 'another';
            const pieces = filled(say(erden(`words.${key}`)), {
                name: [calledOf(word)],
                file: [{ text: file }],
                words: names,
            });
            return [
                // Another one in another file isn't named in the line: all of it is the link.
                ...(key === 'another' ? pieces.map((piece) => ({ ...piece, word: those[0]! })) : pieces),
                ...(more > 0 ? [{ text: ` ${say(erden('words.others-more', { count: more }))}` }] : []),
            ];
        });
        return {
            kind: 'word',
            key: `word-${i}`,
            word: i,
            name: calledOf(word),
            labeled: word.label !== undefined,
            ...(word.meaning && { meaning: word.meaning }),
            rules: word.rules.map(({ rule, from }) => ({
                rule: rules[rule]!,
                from: from ? filled(say(erden('words.from')), { word: [link(from)] }) : [],
            })),
            others: [
                ...(word.kindOf.length ? [filled(say(erden('words.kind-of')), { words: listed(word.kindOf) })] : []),
                ...called,
            ],
            also: word.also.map(({ file, labels, meanings }) => ({
                file,
                line: plain(filled(say(erden('words.also')), { file: [{ text: file }] })),
                texts: [...labels, ...meanings],
            })),
            more: word.moreRules > 0 ? say(erden('words.more-rules', { count: word.moreRules })) : null,
        };
    };
    const rowsOf = (kind: ErdenWord['kind']) =>
        words.flatMap((word, i) => (word.kind === kind ? [rowOf(word, i)] : []));
    const note = (key: string, text: string): WordsRow => ({ kind: 'note', key, text });
    const properties = rowsOf('property');
    return [
        ...(words.length ? [] : [note('none', say(erden('words.none')))]),
        ...rowsOf('class'),
        ...(properties.length
            ? [{ kind: 'heading' as const, key: 'properties', text: say(erden('words.properties')) }, ...properties]
            : []),
        ...(moreWords > 0 ? [note('more', say(erden('words.more', { count: moreWords })))] : []),
        ...(rest
            ? [{ kind: 'files' as const, key: 'rest', text: say(erden('words.rest')).replaceAll(/<\/?files>/g, '') }]
            : []),
    ];
}

/** A file as the web shows it: the lines numbered, in the same colors. */
export const lineRows = (text: string): LineRow[] =>
    codeLines(text, turtleTokens).map((pieces, i) => ({ kind: 'line', key: `line-${i + 1}`, number: i + 1, pieces }));

/** What a file is for: rules about words, or the words themselves. */
export const fileLine = (file: string): Words =>
    erden(file.endsWith(ERDEN_SHAPES_SUFFIX) ? 'file.rules' : 'file.words');

/** What a check says first: that it runs, what came of it, or why there is no answer. */
export function checkLine({ answer, refused }: Asked): Words {
    if (refused !== undefined) {
        return refused;
    }
    if (answer === undefined) {
        return erden('check.busy');
    }
    return answer.status === 'failed'
        ? erden('check.failed', { count: answer.problems.length })
        : erden(`check.${answer.status}`);
}

/** The web's words for what Erden finds, by code (`erden:problems.<code>`). */
const FOUND = (BUNDLED['en-US']?.erden as { problems?: Readonly<Record<string, unknown>> } | undefined)?.problems;

export interface FoundRow {
    readonly words: Words;
    /** Where it is, if Erden said. */
    readonly place: { readonly file: string; readonly line: number } | null;
}

/** What Erden found, in the web's words. One this build has none for says so, never the server's English. */
export const foundRows = (found: readonly SpecProblem[]): FoundRow[] =>
    found.map(({ code, params }) => {
        const known = code !== undefined && code !== 'unknown' && FOUND !== undefined && Object.hasOwn(FOUND, code);
        const { file, line } = params ?? {};
        return {
            words:
                (known ? wordsWith(`erden:problems.${code}`, FOUND[code], params) : null) ??
                erden('problems.check_failed'),
            place: typeof file === 'string' && typeof line === 'number' ? { file, line } : null,
        };
    });
