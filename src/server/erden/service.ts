/**
 * Erden projects the workspace keeps: Turtle files that say what its words
 * mean. They need no Erden account and reach no registry.
 *
 * - A project is the workspace's, not a person's: who made it leaves, and it
 *   stays. `mayEdit` is the one place that says who changes projects.
 * - Everyone in the workspace reads them.
 * - A save names the revision it started from, and keeps every one before it.
 * - Archiving takes a project out of use, not away.
 */
import { randomUUID } from 'node:crypto';

import { RateLimits } from '@socio/foundation/http/rate-limits';
import { coded, specPath, type SpecProblem } from '@socio/shared/dataset-query/spec';
import {
    type AddErdenWordBody,
    ERDEN_PROJECT_CODES,
    ERDEN_PROJECT_LIMITS,
    type ErdenLastCheck,
    type ErdenProject,
    type ErdenProjectCheck,
    type ErdenProjectCode,
    type ErdenProjectSave,
    type ErdenProjectWords,
    type ErdenWordAdded,
    type ErdenWords,
    type ErdenProjectSummary,
    type WriteErdenWordBody,
} from '@socio/shared/erden/api';

import type { ErdenChecksShape, ErdenProblem } from './contract.js';
import type { ErdenProjectChange, ErdenProjectRepository, StoredErdenProject } from './domain/repositories.js';
import { lastName, statedAs } from './names.js';
import { filesPlaces, filesProblems, filesWithNew, filesWithWord, filesWords, ReaderBusy } from './reader.js';

/** A refused request, answered as `{ error, code, … }` with `status`; the numbers its words name are in `extra.params`. */
export class ErdenProjectError extends Error {
    constructor(
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 413 | 429,
        readonly code: ErdenProjectCode,
        readonly extra: Record<string, unknown> = {},
    ) {
        super(message);
    }
}

export interface ErdenProjectPorts {
    repo: ErdenProjectRepository;
    /** Whether an active person is a workspace admin. */
    isAdmin: (userId: string) => boolean;
    /** People's names by id: those the workspace still knows, deactivated ones included. */
    names: () => ReadonlyMap<string, string>;
    /** Erden's check of a project's files (`ErdenChecks`). */
    check: ErdenChecksShape['project'];
    canCheck: ErdenChecksShape['installed'];
    now?: () => number;
}

/** Addresses that are somebody's already: Socio's own words, and Erden's. A workspace may be on a host under socio.sh. */
const TAKEN = /^https:\/\/(?:(?:www\.)?socio\.sh|(?:[a-z0-9-]+\.)*erden\.sh)[:/]/;

/** How often a changed word is written again because someone saved something else meanwhile. */
const WRITES = 4;

/** Saves whose words are kept in memory, once for each language. */
const WORDS_KEPT = 20;

const summary = (project: StoredErdenProject, lastCheck?: ErdenLastCheck): ErdenProjectSummary => {
    const { createdBy: _, archivedBy: __, ...shown } = project;
    return { ...shown, ...(lastCheck && { lastCheck }) };
};

/** In Erden's words for a path of several steps, or one that is followed backward, and in no address. */
const NO_ADDRESS = /[<>^|*?\s]/;
/** Erden's problem in the shape every other one has: at its file, where Erden says which. */
const problemOf = ({ kind, message, about, path, rule, value, file, line, ...said }: ErdenProblem): SpecProblem => {
    const name = (about ?? rule) && lastName((about ?? rule)!);
    // A broken rule's message is the rule's own.
    const why = said.why ?? (kind === 'rule_broken' ? message : undefined);
    const named = Object.entries({
        about,
        name,
        property: path,
        propertyName: path && value && !NO_ADDRESS.test(path) ? lastName(path) || undefined : undefined,
        value: value?.text,
        rule,
        why,
        file,
        line,
    }).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const]));
    return coded(
        specPath(file ? ['files', file] : ['files']),
        kind ?? 'check_failed',
        message,
        Object.fromEntries(named),
    );
};

/** The same, each where its word stands in the files when Erden doesn't say. */
async function placed(problems: readonly ErdenProblem[], files: Readonly<Record<string, string>>) {
    const wanted = problems.flatMap(({ file, about, rule }) => (file ? [] : [about, rule]));
    /** What the files would say, for a value that breaks a rule. */
    const statedBy = ({ about, path, value }: ErdenProblem) =>
        about && path && value?.term ? { about, path, term: value.term } : undefined;
    const places = await filesPlaces(
        files,
        [...new Set(wanted.filter((address) => address !== undefined))],
        {},
        problems.flatMap((problem) => statedBy(problem) ?? []),
    );
    const placeOf = (problem: ErdenProblem) => {
        const stated = statedBy(problem);
        // The value's own line when that is sure, else where its word stands.
        return (
            (stated && places.get(statedAs(stated))) ??
            places.get(problem.about ?? '') ??
            places.get(problem.rule ?? '')
        );
    };
    return problems.map((problem) => problemOf(problem.file ? problem : { ...problem, ...placeOf(problem) }));
}

/** Socio can't tell for sure what to write: a person has to, in this file. */
const onlyIn = (file: string, line?: number) =>
    new ErdenProjectError(
        `This can only be changed in ${file}. Nothing was saved.`,
        409,
        ERDEN_PROJECT_CODES.wordInFiles,
        { params: { file, ...(line ? { line } : {}) } },
    );

/** Too many saves wait to be read: said as a refusal. */
function readerBusy(error: unknown): never {
    throw error instanceof ReaderBusy
        ? new ErdenProjectError('Other projects are being saved. Try again in a moment.', 429, ERDEN_PROJECT_CODES.busy)
        : error;
}

/** A project, or a change of one, too big to keep. */
export function tooLarge() {
    const { files, fileBytes, bytes } = ERDEN_PROJECT_LIMITS;
    return new ErdenProjectError(
        `A project has up to ${files} files, each up to ${fileBytes / 1024} KB and ${bytes / 1024} KB together.`,
        413,
        ERDEN_PROJECT_CODES.tooLarge,
        { params: { files, fileKb: fileBytes / 1024, kb: bytes / 1024 } },
    );
}

export class ErdenProjects {
    private recentSaves = new RateLimits(ERDEN_PROJECT_LIMITS.savesPerMinute, 60_000);
    private recentChecks = new RateLimits(ERDEN_PROJECT_LIMITS.checksPerMinute, 60_000);
    /** Who has a check waiting or running. */
    private checking = new Set<string>();

    /** The words of the saves read last, which never change, or the reading of them. */
    private words = new Map<string, Promise<ErdenWords | undefined>>();

    constructor(private ports: ErdenProjectPorts) {}

    private now() {
        return (this.ports.now ?? Date.now)();
    }

    /** Who changes projects: the workspace's admins, for now. */
    private mayEdit(userId: string) {
        return this.ports.isAdmin(userId);
    }

    private async found(id: string) {
        const project = await this.ports.repo.get(id);
        if (!project) {
            throw new ErdenProjectError('There is no such project.', 404, ERDEN_PROJECT_CODES.notFound);
        }
        return project;
    }

    /** Refuses anyone who may not change projects. */
    editor(userId: string) {
        if (!this.mayEdit(userId)) {
            throw new ErdenProjectError('Only an admin can change projects.', 403, ERDEN_PROJECT_CODES.forbidden);
        }
    }

    async list(archived = false): Promise<ErdenProjectSummary[]> {
        const all = await this.ports.repo.all();
        const checks = await this.ports.repo.lastChecks();
        return all
            .filter((project) => (project.archivedAt !== null) === archived)
            .map((project) => summary(project, checks.get(project.id)));
    }

    /** A project with its files, now or as an earlier save left them. */
    async read(userId: string, id: string, revision?: number): Promise<ErdenProject> {
        const project = await this.found(id);
        if (revision !== undefined && (revision < 1 || revision > project.revision)) {
            throw new ErdenProjectError('There is no such project.', 404, ERDEN_PROJECT_CODES.notFound);
        }
        const { revision: latestRevision } = project;
        const shown = revision ?? latestRevision;
        const files = await this.ports.repo.files(id, shown);
        const canEdit = this.mayEdit(userId);
        const lastCheck = (await this.ports.repo.lastChecks(id)).get(id);
        const check = lastCheck?.revision === shown ? await this.ports.repo.checkOf(id, shown) : undefined;
        return {
            ...summary(project, lastCheck),
            revision: shown,
            latestRevision,
            files,
            canEdit,
            ...(canEdit ? { canCheck: this.ports.canCheck() } : {}),
            ...(check && { check }),
        };
    }

    /** What a save says in words, in the first of the reader's `languages` that it has. */
    async inWords(
        userId: string,
        id: string,
        languages: readonly string[],
        revision?: number,
    ): Promise<ErdenProjectWords> {
        const { revision: shown, files } = await this.read(userId, id, revision);
        const key = `${id} ${shown} ${languages.join()}`;
        const reading = this.words.get(key) ?? filesWords(files, languages);
        // The one asked for last is the last to go.
        this.words.delete(key);
        this.words.set(key, reading);
        for (const oldest of [...this.words.keys()].slice(0, -WORDS_KEPT)) {
            this.words.delete(oldest);
        }
        const words = await reading.catch((error: unknown) => {
            this.words.delete(key);
            throw error instanceof ReaderBusy
                ? new ErdenProjectError(
                      'Other projects are being read. Try again in a moment.',
                      429,
                      ERDEN_PROJECT_CODES.wordsBusy,
                  )
                : error;
        });
        if (!words) {
            // A busy machine may be why.
            this.words.delete(key);
        }
        return { revision: shown, words: words ?? null };
    }

    /** The latest saves, each with the name of who made it, never their id. */
    async saves(id: string): Promise<ErdenProjectSave[]> {
        await this.found(id);
        const saves = await this.ports.repo.saves(id, ERDEN_PROJECT_LIMITS.saves);
        const names = this.ports.names();
        const named = ERDEN_PROJECT_LIMITS.saveFiles;
        const first = ['removed', 'added', 'changed'];
        return saves.map(({ savedBy, files, did, ...save }) => ({
            ...save,
            ...(did && { did }),
            savedByName: names.get(savedBy) ?? null,
            files: files.sort((a, b) => first.indexOf(a.change) - first.indexOf(b.change)).slice(0, named),
            moreFiles: Math.max(0, files.length - named),
        }));
    }

    async create(
        userId: string,
        { name, namespace, files }: { name: string; namespace: string; files: Record<string, string> },
    ): Promise<ErdenProject> {
        this.editor(userId);
        if (TAKEN.test(namespace)) {
            throw new ErdenProjectError(
                'This address is taken: use one of your own.',
                400,
                ERDEN_PROJECT_CODES.namespaceTaken,
            );
        }
        this.countSave(userId);
        this.sized(files);
        await this.readable(files);
        const id = randomUUID();
        await this.ports.repo.together(async () => {
            // Again: they may have stopped being an admin while the files were read.
            this.editor(userId);
            const max = ERDEN_PROJECT_LIMITS.projects;
            if ((await this.ports.repo.all()).length >= max) {
                throw new ErdenProjectError(
                    `The workspace already has ${max} projects.`,
                    409,
                    ERDEN_PROJECT_CODES.projectLimit,
                    { params: { max } },
                );
            }
            await this.ports.repo.insert({ id, name, namespace, files }, userId, this.now());
        });
        return this.read(userId, id);
    }

    /** New files, changed ones and ones taken out, and a new name: only what the change names. */
    async save(
        userId: string,
        id: string,
        {
            baseRevision,
            ...change
        }: { baseRevision: number; name?: string | undefined; files: Record<string, string | null> },
    ): Promise<ErdenProject> {
        await this.found(id);
        this.editor(userId);
        this.countSave(userId);
        // Read before the unit of work, which waits for nothing but the database.
        this.sized(change.files);
        await this.readable(change.files);
        await this.keep(userId, id, baseRevision, change);
        return this.read(userId, id);
    }

    /**
     * A word called otherwise, or meaning something else, in the file that says
     * so (`write-words.ts`). It is one save, on top of whatever else changed.
     */
    async writeWord(
        userId: string,
        id: string,
        word: WriteErdenWordBody,
        languages: readonly string[],
    ): Promise<ErdenProject> {
        this.editor(userId);
        const { files: seen } = await this.read(userId, id, word.revision);
        const { project } = await this.rewrite(userId, id, async ({ files }) => {
            const written = await filesWithWord(files, word, languages, seen);
            if (!('refused' in written)) {
                return written;
            }
            throw written.refused === 'changed'
                ? new ErdenProjectError(
                      'Someone changed this word in the meantime. Nothing was saved.',
                      409,
                      ERDEN_PROJECT_CODES.wordChanged,
                  )
                : onlyIn(written.file, written.line);
        });
        return project;
    }

    /** A new word, at the end of the project's words or in its first file (`add-word.ts`), and its address. */
    async addWord(
        userId: string,
        id: string,
        word: AddErdenWordBody,
        languages: readonly string[],
    ): Promise<ErdenWordAdded> {
        const { project, iri } = await this.rewrite(userId, id, async ({ files, namespace }) => {
            const added = await filesWithNew(files, { word, namespace }, languages);
            if (!('refused' in added)) {
                return added;
            }
            throw added.refused === 'taken'
                ? new ErdenProjectError('This word is in the project already.', 409, ERDEN_PROJECT_CODES.wordTaken, {
                      params: { iri: added.iri },
                  })
                : onlyIn(added.file);
        });
        return { project, iri };
    }

    /**
     * One save of what `work` makes of the newest files, again when somebody
     * saved meanwhile. Nothing in them is new but what it is sure of, so they
     * aren't read once more.
     */
    private async rewrite<T extends { files: Record<string, string> }>(
        userId: string,
        id: string,
        work: (now: ErdenProject) => Promise<T>,
    ): Promise<T & { project: ErdenProject }> {
        await this.found(id);
        this.editor(userId);
        this.countSave(userId);
        for (let tries = 1; ; tries++) {
            const now = await this.read(userId, id);
            const written = await work(now).catch(readerBusy);
            this.sized(written.files);
            try {
                await this.keep(userId, id, now.revision, { files: written.files });
                return { ...written, project: await this.read(userId, id) };
            } catch (error) {
                const changed = error instanceof ErdenProjectError && error.code === ERDEN_PROJECT_CODES.conflict;
                if (!changed || tries === WRITES) {
                    throw error;
                }
            }
        }
    }

    /** Files and a name as they should be, written over the revision they were worked out from. */
    private async keep(
        userId: string,
        id: string,
        baseRevision: number,
        change: { name?: string | undefined; files: Record<string, string | null> },
    ) {
        await this.changed(userId, id, baseRevision, async (project) => {
            if (project.archivedAt !== null) {
                throw new ErdenProjectError(
                    'This project is archived. Restore it first.',
                    409,
                    ERDEN_PROJECT_CODES.archived,
                );
            }
            const before = await this.ports.repo.files(id, baseRevision);
            this.sized({ ...before, ...change.files });
            const files = Object.fromEntries(
                Object.entries(change.files).filter(([path, text]) => text !== (before[path] ?? null)),
            );
            const { name = project.name } = change;
            return Object.keys(files).length || name !== project.name ? { name, files } : undefined;
        });
    }

    /**
     * What Erden says of a project, as its newest save or an earlier one left it.
     * For who changes projects: a check takes seconds of the one Erden
     * everybody shares, so a person has one at a time, and a few a minute.
     */
    async check(userId: string, id: string, revision?: number): Promise<ErdenProjectCheck> {
        this.editor(userId);
        const { namespace, revision: checked, files } = await this.read(userId, id, revision);
        if (this.checking.has(userId)) {
            throw this.checkBusy();
        }
        const max = ERDEN_PROJECT_LIMITS.checksPerMinute;
        if (!this.recentChecks.take(userId, this.now())) {
            throw new ErdenProjectError(
                `Too many checks: at most ${max} a minute. Wait a minute, then try again.`,
                429,
                ERDEN_PROJECT_CODES.checkLimit,
                { params: { max } },
            );
        }
        this.checking.add(userId);
        try {
            const answer = await this.ports.check(files, namespace);
            if (answer.status === 'busy') {
                throw this.checkBusy();
            }
            const nothing = { revision: checked, problems: [], notes: [] };
            if (answer.status === 'unavailable') {
                return { ...nothing, status: 'not_checked' };
            }
            const unfinished = answer.status === 'failed' && answer.unfinished;
            const found = {
                ...nothing,
                status: unfinished ? ('unfinished' as const) : answer.status,
                ...(!unfinished && {
                    problems: answer.status === 'failed' ? await placed(answer.problems, files) : [],
                    notes: await placed(answer.notes ?? [], files),
                }),
            };
            await this.ports.repo.keepCheck(id, { ...found, checkedAt: this.now() });
            return found;
        } finally {
            this.checking.delete(userId);
        }
    }

    private checkBusy() {
        return new ErdenProjectError(
            'Other checks are running. Try again in a moment.',
            429,
            ERDEN_PROJECT_CODES.checkBusy,
        );
    }

    /** Taken out of use, or brought back; one that already is, stays as it is. */
    async archive(userId: string, id: string, baseRevision: number, archived = true): Promise<ErdenProject> {
        await this.changed(userId, id, baseRevision, async (project) =>
            (project.archivedAt !== null) === archived ? undefined : { archivedAt: archived ? this.now() : null },
        );
        return this.read(userId, id);
    }

    /** A change of the project at the revision the person saw, worked out and written in one unit of work. */
    private async changed(
        userId: string,
        id: string,
        baseRevision: number,
        work: (project: StoredErdenProject) => Promise<ErdenProjectChange | undefined>,
    ) {
        await this.ports.repo.together(async () => {
            const project = await this.found(id);
            this.editor(userId);
            const conflict = () =>
                new ErdenProjectError(
                    'Someone changed this project since you opened it. Read it again, then make your change.',
                    409,
                    ERDEN_PROJECT_CODES.conflict,
                    { revision: project.revision },
                );
            if (project.revision !== baseRevision) {
                throw conflict();
            }
            const change = await work(project);
            if (change && !(await this.ports.repo.change(id, baseRevision, change, userId, this.now()))) {
                throw conflict();
            }
        });
    }

    /** One save of the few a person makes a minute, so that nobody keeps the reader from the others. */
    private countSave(userId: string) {
        if (!this.recentSaves.take(userId, this.now())) {
            const max = ERDEN_PROJECT_LIMITS.savesPerMinute;
            throw new ErdenProjectError(
                `Too many saves: at most ${max} a minute. Wait a minute, then try again.`,
                429,
                ERDEN_PROJECT_CODES.saveLimit,
                { params: { max, seconds: Math.ceil(this.recentSaves.waitMs(userId, this.now()) / 1000) } },
            );
        }
    }

    private sized(files: Record<string, string | null>) {
        const sizes = Object.values(files).flatMap((text) => (text === null ? [] : Buffer.byteLength(text)));
        const { files: most, fileBytes, bytes } = ERDEN_PROJECT_LIMITS;
        if (
            sizes.length > most ||
            sizes.some((size) => size > fileBytes) ||
            sizes.reduce((sum, size) => sum + size, 0) > bytes
        ) {
            throw tooLarge();
        }
    }

    /** Refuses new text a project can't have (`files.ts`), with every problem of it. */
    private async readable(files: Record<string, string | null>) {
        const texts = Object.entries(files).filter((file): file is [string, string] => file[1] !== null);
        const problems = await filesProblems(Object.fromEntries(texts)).catch(readerBusy);
        if (problems.length) {
            throw new ErdenProjectError('This project has problems.', 400, ERDEN_PROJECT_CODES.invalid, { problems });
        }
    }
}
