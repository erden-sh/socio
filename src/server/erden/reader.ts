/**
 * Reads a project's files in a process of its own (`files-main.ts`), never on
 * the server's thread: a 256 KB file can keep the parser busy for minutes. The
 * process has none of the server's environment and a limit on its memory, and
 * is killed when it is too slow. The file it was at is then refused.
 */
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { coded, specPath, type SpecProblem } from '@socio/shared/dataset-query/spec';
import type { AddErdenWordBody, ErdenWords, WriteErdenWordBody } from '@socio/shared/erden/api';

import type { WordAdded } from './add-word.js';
import type { Asked } from './files-main.js';
import type { Stated } from './names.js';
import type { Place } from './places.js';
import type { WordsWritten } from './write-words.js';

/** For all of the files: ordinary ones at the size limit take well under a second. */
const READ_MS = 5_000;
/** For the process to start, on a busy machine. */
const START_MS = 30_000;
const MEMORY_MB = 256;
/** How many may wait. */
const WAITING = 8;

/** Too many wait to be read. */
export class ReaderBusy extends Error {}

/** The process's entry: built JS, or the source under tsx. */
function entry() {
    const built = fileURLToPath(new URL('./files-main.js', import.meta.url));
    return existsSync(built) ? built : fileURLToPath(new URL('./files-main.ts', import.meta.url));
}

export interface ReadOptions {
    /** For all the files, from when the first is begun. */
    readMs?: number;
    /** How the process ended: with an answer, stopped for its time, or by itself, as it does when out of memory. */
    ended?: (how: 'answered' | 'slow' | 'died') => void;
}

/** One at a time, and few that wait. */
function line() {
    let last: Promise<unknown> = Promise.resolve();
    let taken = 0;
    return async <T>(work: () => Promise<T>): Promise<T> => {
        if (taken > WAITING) {
            throw new ReaderBusy();
        }
        taken++;
        const mine = last.then(work).finally(() => taken--);
        last = mine.catch(() => undefined);
        return mine;
    };
}
// Neither a check, with its notes and lines, nor whoever reads a project's words keeps someone from saving.
const saves = line();
const readings = line();

/** Every problem of these files, once it is their turn. */
export async function filesProblems(files: Record<string, string>, options: ReadOptions = {}): Promise<SpecProblem[]> {
    if (!Object.keys(files).length) {
        return [];
    }
    const read = await saves(() => ask<SpecProblem[]>({ files }, options));
    if ('answer' in read) {
        return read.answer;
    }
    const message = `${read.at} takes too long to read: make it simpler, or split it.`;
    return [coded(specPath(['files', read.at]), 'turtle_too_complex', message, { file: read.at })];
}

/** These files with a word changed (`write-words.ts`), once it is their turn. One too complicated to read is left to a person. */
export async function filesWithWord(
    files: Record<string, string>,
    word: WriteErdenWordBody,
    languages: readonly string[],
    /** The files in the revision the `word` names. */
    seen: Record<string, string>,
    options: ReadOptions = {},
): Promise<WordsWritten> {
    const read = await saves(() => ask<WordsWritten>({ files, word, languages, seen }, options));
    return 'answer' in read ? read.answer : { refused: 'unsure', file: read.at };
}

/** These files with a new word (`add-word.ts`), the same way. */
export async function filesWithNew(
    files: Record<string, string>,
    added: { word: AddErdenWordBody; namespace: string },
    languages: readonly string[],
    options: ReadOptions = {},
): Promise<WordAdded> {
    // A project without a file is read too: its first one is written there.
    const read = await saves(() => ask<WordAdded>({ files, added, languages }, options));
    return 'answer' in read ? read.answer : { refused: 'unsure', file: read.at };
}

/** What these files say in words, once it is their turn; nothing when that takes too long. */
export async function filesWords(
    files: Record<string, string>,
    languages: readonly string[],
    options: ReadOptions = {},
): Promise<ErdenWords | undefined> {
    const read = await readings(() => ask<ErdenWords>({ files, languages }, options));
    return 'answer' in read ? read.answer : undefined;
}

/**
 * Where each of these addresses stands in the files. A line only helps to find
 * what is wrong, so there is none, and no refusal, when this can't be read now.
 */
export async function filesPlaces(
    files: Record<string, string>,
    addresses: readonly string[],
    options: ReadOptions = {},
    stated: Stated[] = [],
): Promise<ReadonlyMap<string, Place>> {
    if (!addresses.length && !stated.length) {
        return new Map();
    }
    const read = await readings(() =>
        ask<[string, Place][]>({ files, addresses: [...addresses], stated }, options),
    ).catch(() => undefined);
    return new Map(read && 'answer' in read ? read.answer : []);
}

/** Which of these names the files know (`known-names.ts`); nothing when this can't be read now. */
export async function filesNames(
    files: Record<string, string>,
    names: readonly string[],
    options: ReadOptions = {},
): Promise<ReadonlySet<string> | undefined> {
    const read = await readings(() => ask<string[]>({ files, names: [...names] }, options)).catch(() => undefined);
    return read && 'answer' in read ? new Set(read.answer) : undefined;
}

/** The process, waiting for its files. `errors`: what becomes of what it prints as it fails. */
export function startReader(errors: 'ignore' | 'pipe' = 'ignore') {
    const path = entry();
    return fork(path, [], {
        execArgv: [`--max-old-space-size=${MEMORY_MB}`, ...(path.endsWith('.ts') ? ['--import', 'tsx'] : [])],
        // Never the server's environment: it holds the platform's secrets.
        env: {},
        stdio: ['ignore', 'ignore', errors, 'ipc'],
    });
}

/** Its answer, or the file it was at when it was stopped. */
function ask<T>(asked: Asked, { readMs = READ_MS, ended }: ReadOptions): Promise<{ answer: T } | { at: string }> {
    return new Promise((resolve, reject) => {
        const child = startReader();
        let at: string | undefined;
        let slow = false;
        const stop = () => {
            slow = true;
            child.kill('SIGKILL');
        };
        let timer = setTimeout(stop, START_MS);
        const end = (settle: () => void) => {
            clearTimeout(timer);
            child.kill('SIGKILL');
            settle();
        };
        child.on('message', (message: { file: string } | { answer: T }) => {
            if ('answer' in message) {
                child.removeAllListeners('exit');
                ended?.('answered');
                return end(() => resolve({ answer: message.answer }));
            }
            if (at === undefined) {
                clearTimeout(timer);
                timer = setTimeout(stop, readMs);
            }
            at = message.file;
        });
        child.once('error', (error) => end(() => reject(error)));
        child.once('exit', () => {
            ended?.(slow ? 'slow' : 'died');
            end(() => {
                if (at === undefined) {
                    return reject(new Error('The process that reads Erden files didn’t start.'));
                }
                resolve({ at });
            });
        });
        child.send(asked, (error) => error && end(() => reject(error)));
    });
}
