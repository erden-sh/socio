/** Erden projects kept in the workspace: their shapes, limits and codes. */
import { z } from 'zod';

import type { SpecProblem } from '../dataset-query/spec.js';

export const ERDEN_PROJECT_LIMITS = {
    /** Projects in the workspace, archived ones included. */
    projects: 100,
    /** Files in one project. */
    files: 50,
    /** Bytes of one file, and of all of a project's together. */
    fileBytes: 256 * 1024,
    bytes: 1024 * 1024,
    /** Saves one person makes a minute, new projects included: reading one's files can take seconds, one save at a time. */
    savesPerMinute: 6,
    /** Checks one person asks for a minute: they share one Erden with whoever publishes a metric. */
    checksPerMinute: 4,
    /** Saves listed at a time. */
    saves: 50,
    /** Files named with a save; the rest are counted. */
    saveFiles: 3,
} as const;

/** What is shown of a project's words. The files have the rest. */
export const ERDEN_WORD_LIMITS = {
    words: 500,
    /** Rules of one word, and what it is a kind of. */
    rules: 20,
    /** Characters of a meaning, a label or a rule, and of a name beside another word. */
    text: 1000,
    name: 100,
} as const;

/** Rules are kept apart from words by their name: Erden reads each its own way. */
export const ERDEN_SHAPES_SUFFIX = '.shapes.ttl';

const rulesLast = (file: string) => (file.endsWith(ERDEN_SHAPES_SUFFIX) ? `1${file}` : `0${file}`);
/** The files' names as they are read: the words before the rules about them. */
export const erdenFilesInOrder = (files: Readonly<Record<string, string>>) =>
    Object.keys(files).sort((a, b) => (rulesLast(a) < rulesLast(b) ? -1 : 1));

const name = z.string().trim().min(1).max(120);
/** One folder of Turtle files: `products.ttl`, `products.shapes.ttl`. */
export const ERDEN_FILE_NAME = /^[a-z0-9][a-z0-9_-]{0,59}(?:\.shapes)?\.ttl$/;
const path = z.string().regex(ERDEN_FILE_NAME);
/** Where the project's own words live. */
const namespace = z
    .string()
    .max(300)
    .regex(/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[A-Za-z0-9._~/-]*[#/]$/);

export const createErdenProjectBody = z.strictObject({
    name,
    namespace,
    files: z.record(path, z.string()).default({}),
});
export const saveErdenProjectBody = z.strictObject({
    /** The revision the change started from. */
    baseRevision: z.number().int().positive(),
    name: name.optional(),
    /** Files to write, or to take out (`null`); the others stay. */
    files: z.record(path, z.string().nullable()).default({}),
});
/** Which save to check; the newest when it doesn't say. */
export const checkErdenProjectBody = z.strictObject({ revision: z.number().int().positive().optional() });
/** A text a person types: with line breaks and tabs, but nothing else that can't be seen. */
const typed = (most: number) =>
    z
        .string()
        .transform((text) => text.replace(/\r\n?/g, '\n').trim())
        .pipe(
            z
                .string()
                .min(1)
                .max(most)
                .regex(/^(?:[\n\t]|[^\p{Cc}\p{Cs}])*$/u),
        );
const named = typed(ERDEN_WORD_LIMITS.name).refine((text) => !/[\n\t]/.test(text));
/** What it said when the person began, whole, or null when there was no such text. */
const was = z.strictObject({ text: z.string(), lang: z.string().max(100).optional() }).nullable();
/**
 * What a word is called, or what it means, or both. Other changes since the
 * revision they read don't matter, unless they are to the same text: it has to
 * be what shows still, in the file it was in then.
 */
export const writeErdenWordBody = z.strictObject({
    /** The revision they read the word in. */
    revision: z.number().int().positive(),
    iri: z.string().min(1).max(2048),
    label: z.strictObject({ was, now: named }).optional(),
    meaning: z.strictObject({ was, now: typed(ERDEN_WORD_LIMITS.text) }).optional(),
});
/** A new word: what it is called and what it means. */
export const addErdenWordBody = z.strictObject({ label: named, meaning: typed(ERDEN_WORD_LIMITS.text) });
export const archiveErdenProjectBody = z.strictObject({ baseRevision: z.number().int().positive() });
export type CreateErdenProjectBody = z.input<typeof createErdenProjectBody>;
export type SaveErdenProjectBody = z.input<typeof saveErdenProjectBody>;
export type AddErdenWordBody = z.output<typeof addErdenWordBody>;
export type WriteErdenWordBody = z.output<typeof writeErdenWordBody>;

export interface ErdenProjectSummary {
    id: string;
    name: string;
    namespace: string;
    /** Counts every change: a save names the one it started from. */
    revision: number;
    createdAt: number;
    updatedAt: number;
    archivedAt: number | null;
    /** The last check that is kept. It is of the save `revision` names there: of no later one, whatever changed. */
    lastCheck?: ErdenLastCheck;
}
export interface ErdenLastCheck {
    revision: number;
    /** When that save was made. */
    savedAt: number;
    checkedAt: number;
    /** `not_checked` is never kept. */
    status: Exclude<ErdenProjectCheck['status'], 'not_checked'>;
    /** How many problems it found. */
    problems: number;
}
export interface ErdenProject extends ErdenProjectSummary {
    /** The revision `files` is from: an earlier one when that was asked for, so a save based on it conflicts. */
    revision: number;
    /** The project's newest revision, which its name and the rest are from. */
    latestRevision: number;
    files: Record<string, string>;
    /** Whether the person asking may change it. */
    canEdit: boolean;
    /** Whether this server can check it: said only to who may ask for a check. */
    canCheck?: boolean;
    /** What the last check found, when it was of the very save that `files` is from. */
    check?: ErdenKeptCheck;
}
export interface ErdenKeptCheck extends ErdenProjectCheck, Pick<ErdenLastCheck, 'savedAt' | 'checkedAt'> {}
export interface ErdenProjectSave {
    revision: number;
    /** Null: someone no longer in the workspace. */
    savedByName: string | null;
    savedAt: number;
    /**
     * Some of the files it was about, the removed ones first, then the added ones: what people look for.
     * Absent from a server before this, which a newer page may ask during an upgrade.
     */
    files?: ErdenSavedFile[];
    moreFiles?: number;
    /** What a save without files did; absent when that isn't known. */
    did?: 'renamed' | 'archived' | 'restored';
}
export interface ErdenSavedFile {
    name: string;
    change: 'removed' | 'added' | 'changed';
}

/** What Erden says of a project as one save left it. */
export interface ErdenProjectCheck {
    revision: number;
    /**
     * - `failed`: something is wrong, and `problems` says what.
     * - `unfinished`: checking it takes more time or memory than a check has. That
     *   says nothing of whether the project is right: never show it as a fault.
     * - `not_checked`: Erden doesn't run on this server.
     */
    status: 'passed' | 'failed' | 'unfinished' | 'not_checked';
    /** With `failed`. `params` names what each is about: a word (`about`, and `name`, its short one), a property, a rule and its own words (`why`), a file and its line. */
    problems: SpecProblem[];
    /** With `passed` or `failed`: what Erden passed over, such as a property nothing declares. Show them with `passed` too. */
    notes: SpecProblem[];
}

/** Text of a project, with the language its file says it is in, if any. */
export interface ErdenText {
    text: string;
    lang?: string;
    /** Only its beginning: the files have the rest. */
    cut?: true;
}
/** Another word, by its label or its short name, and its place in `words` when it is shown. */
export interface ErdenWordRef extends ErdenText {
    word?: number;
}
export interface ErdenWord {
    kind: 'class' | 'property';
    /** Its address. The phone may have a copy from before there was one. */
    iri?: string;
    /** What that ends in. */
    name: string;
    label?: ErdenText;
    meaning?: ErdenText;
    /** Where it is defined: the file the meaning is from or, without one, the label. */
    file: string;
    /** Where else it is defined, with each label and meaning in the same language that isn't the one shown. */
    also: { file: string; labels: ErdenText[]; meanings: ErdenText[] }[];
    kindOf: ErdenWordRef[];
    /** Places in `rules`. `from`: the broader word the rule is about. */
    rules: { rule: number; from?: ErdenWordRef }[];
    moreRules: number;
}
/** A word that was added: its address, and the project with it. */
export interface ErdenWordAdded {
    iri: string;
    project: ErdenProject;
}
/** What a project's files say in words, in the reader's language where they have it. */
export interface ErdenWords {
    /** Classes, then properties, each as the files have them. */
    words: ErdenWord[];
    rules: ErdenText[];
    moreWords: number;
    /** Whether the files say more than words can. */
    rest: boolean;
}
export interface ErdenProjectWords {
    revision: number;
    /** Null: reading them takes too long. */
    words: ErdenWords | null;
}

export const ERDEN_PROJECT_CODES = {
    badRequest: 'erden.bad_request',
    notFound: 'erden.not_found',
    forbidden: 'erden.forbidden',
    conflict: 'erden.conflict',
    archived: 'erden.archived',
    invalid: 'erden.invalid',
    projectLimit: 'erden.project_limit',
    tooLarge: 'erden.too_large',
    busy: 'erden.busy',
    wordsBusy: 'erden.words_busy',
    saveLimit: 'erden.save_limit',
    checkBusy: 'erden.check_busy',
    checkLimit: 'erden.check_limit',
    namespaceTaken: 'erden.namespace_taken',
    wordChanged: 'erden.word_changed',
    wordInFiles: 'erden.word_in_files',
    wordTaken: 'erden.word_taken',
} as const;
export type ErdenProjectCode = (typeof ERDEN_PROJECT_CODES)[keyof typeof ERDEN_PROJECT_CODES];
