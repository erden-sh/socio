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

/** For all of a save's files: ordinary ones at the size limit take well under a second. */
const READ_MS = 5_000;
/** For the process to start, on a busy machine. */
const START_MS = 30_000;
const MEMORY_MB = 256;
/** Saves that may wait: one is read at a time. */
const WAITING = 8;

/** Too many saves wait to be read. */
export class ReaderBusy extends Error {}

/** The process's entry: built JS, or the source under tsx. */
function entry() {
    const built = fileURLToPath(new URL('./files-main.js', import.meta.url));
    return existsSync(built) ? built : fileURLToPath(new URL('./files-main.ts', import.meta.url));
}

let last: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Every problem of these files, once it is their turn. */
export async function filesProblems(files: Record<string, string>, readMs = READ_MS): Promise<SpecProblem[]> {
    if (!Object.keys(files).length) {
        return [];
    }
    if (waiting >= WAITING) {
        throw new ReaderBusy();
    }
    waiting++;
    const mine = last.then(() => {
        waiting--;
        return read(files, readMs);
    });
    last = mine.catch(() => undefined);
    return mine;
}

function read(files: Record<string, string>, readMs: number): Promise<SpecProblem[]> {
    return new Promise((resolve, reject) => {
        const path = entry();
        const child = fork(path, [], {
            execArgv: [`--max-old-space-size=${MEMORY_MB}`, ...(path.endsWith('.ts') ? ['--import', 'tsx'] : [])],
            // Never the server's environment: it holds the platform's secrets.
            env: {},
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        let at: string | undefined;
        let timer = setTimeout(() => child.kill('SIGKILL'), START_MS);
        const end = (settle: () => void) => {
            clearTimeout(timer);
            child.kill('SIGKILL');
            settle();
        };
        child.on('message', (message: { file: string } | { problems: SpecProblem[] }) => {
            if ('problems' in message) {
                return end(() => resolve(message.problems));
            }
            if (at === undefined) {
                clearTimeout(timer);
                timer = setTimeout(() => child.kill('SIGKILL'), readMs);
            }
            at = message.file;
        });
        child.once('error', (error) => end(() => reject(error)));
        // After its answer this changes nothing: the promise is settled.
        child.once('exit', () =>
            end(() =>
                at === undefined
                    ? reject(new Error('The process that reads Erden files didn’t start.'))
                    : resolve([
                          coded(
                              specPath(['files', at]),
                              'turtle_too_complex',
                              `${at} takes too long to read: make it simpler, or split it.`,
                              { file: at },
                          ),
                      ]),
            ),
        );
        child.send(files, (error) => error && end(() => reject(error)));
    });
}
