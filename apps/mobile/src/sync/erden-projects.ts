import type { ErdenProject, ErdenProjectSave, ErdenProjectSummary, ErdenProjectWords } from '@socio/shared/erden/api';

import type { SqlConnection } from '../data';
import type { AuthedFetch } from '../net/authed-fetch';

import { type BoundedItem, type BoundedKindDefinition, createBoundedStore } from './bounded-kind';
import { SnapshotShapeError } from './errors';

// Erden projects, to read: one bounded kind (bounded-kind.ts) that holds, each
// under a key of its own, whatever a screen opened, so it opens again offline:
// - `list` and `list/archived`: the projects, `GET /api/erden/projects`;
// - `p/<id>`: a project as it is now, with its files;
// - `p/<id>/saves`: who saved it and when, the newest first;
// - `p/<id>/save/<revision>`: its files as one save left them. They never
//   change, so a copy is current and isn't read again. What else that answer
//   says (the name, the newest revision, whether it is archived) is of the day
//   it was read: a screen takes it from `p/<id>`;
// - `p/<id>/words/<revision>/<language>`: what a save says in words. The server
//   picks the texts for the reader's language, so each language is a copy.
// A project the server doesn't have (404) takes its saves and words with it.
// The list's 404 is the flag turned off: every copy goes.
// Read only: nothing here saves, checks or waits in the outbox.
// No React Native: tests/sync runs it under Node.

export const ERDEN_PROJECTS_KIND = 'erden-projects';
/** Copies kept on disk at most, of every sort, and about how many characters. */
export const ERDEN_PROJECTS_KEPT = 200;
export const ERDEN_PROJECTS_CHARS = 20_000_000;

type Copy = ErdenProjectSummary[] | ErdenProject | ErdenProjectSave[] | ErdenProjectWords;

const LIST = 'list';
const AT = '/api/erden/projects';
const projectKey = (id: string) => `p/${encodeURIComponent(id)}`;

function pathOf(key: string): string {
    if (key.startsWith(LIST)) {
        return key === LIST ? AT : `${AT}?archived=true`;
    }
    const [, id, part, revision] = key.split('/');
    const project = `${AT}/${id}`;
    switch (part) {
        case 'save':
            return `${project}?revision=${revision}`;
        case 'words':
            return `${project}/words?revision=${revision}`;
        case 'saves':
            return `${project}/saves`;
        default:
            return project;
    }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function rows<T>(path: string, body: Record<string, unknown>, name: string, isOne: (row: unknown) => boolean): T[] {
    const list = body[name];
    if (!Array.isArray(list) || !list.every(isOne)) {
        throw new SnapshotShapeError(path, `no ${name}.`);
    }
    return list as T[];
}

const isProject = (value: unknown) =>
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.revision === 'number';

function parseCopy(path: string, body: unknown): Copy {
    if (!isObject(body)) {
        throw new SnapshotShapeError(path, 'no answer.');
    }
    const [place] = path.split('?');
    if (place === AT) {
        return rows<ErdenProjectSummary>(path, body, 'projects', isProject);
    }
    if (place!.endsWith('/saves')) {
        const isSave = (row: unknown) =>
            isObject(row) && typeof row.revision === 'number' && typeof row.savedAt === 'number';
        return rows<ErdenProjectSave>(path, body, 'saves', isSave);
    }
    if (place!.endsWith('/words')) {
        const { words } = body;
        if (words !== null && !(isObject(words) && Array.isArray(words.words) && Array.isArray(words.rules))) {
            throw new SnapshotShapeError(path, 'no words.');
        }
        return body as unknown as ErdenProjectWords;
    }
    if (!isProject(body) || !isObject(body.files) || !Object.values(body.files).every((x) => typeof x === 'string')) {
        throw new SnapshotShapeError(path, 'no project with its files.');
    }
    return body as unknown as ErdenProject;
}

export const ERDEN_PROJECTS: BoundedKindDefinition<Copy> = {
    name: ERDEN_PROJECTS_KIND,
    format: 1,
    bounds: { items: ERDEN_PROJECTS_KEPT, chars: ERDEN_PROJECTS_CHARS },
    path: pathOf,
    parse: parseCopy,
};

export interface ErdenProjectCopies {
    /** The projects in use, or the archived ones. */
    list(archived?: boolean): BoundedItem<ErdenProjectSummary[]>;
    /** A project as it is now. */
    project(id: string): BoundedItem<ErdenProject>;
    /** Its files as one save left them. */
    save(id: string, revision: number): BoundedItem<ErdenProject>;
    saves(id: string): BoundedItem<ErdenProjectSave[]>;
    /** What a save says in words, for someone who reads the app in `language`. */
    words(id: string, revision: number, language: string): BoundedItem<ErdenProjectWords>;
    /** Resolves once every disk step asked so far has been tried. */
    flush(): Promise<void>;
    close(): Promise<void>;
}

export interface ErdenProjectCopiesOptions {
    readonly db: SqlConnection;
    readonly fetch: AuthedFetch;
    readonly signal?: AbortSignal;
    readonly onError?: (error: unknown) => void;
    readonly now?: () => number;
}

/** Opens the scope's Erden projects on its cache.db. */
export function createErdenProjectCopies(options: ErdenProjectCopiesOptions): ErdenProjectCopies {
    const { onError = () => {} } = options;
    const store = createBoundedStore<Copy>({
        definition: ERDEN_PROJECTS,
        ...options,
        pinned: () => [LIST],
        fresh: (key) => key.split('/')[2] === 'save',
        onGone: (key) => {
            // The key that was asked stays for its screen, which reads it again when the flag is back.
            const [kind, , part] = key.split('/');
            if (kind === LIST) {
                store.dropKeys((other) => other !== key).catch(onError);
            } else if (part === undefined) {
                store.dropPrefix(`${key}/`).catch(onError);
            }
        },
    });
    // Each sort of key has its own sort of copy: `parseCopy` checked it by its path.
    const item = <T extends Copy>(key: string) => store.item(key) as BoundedItem<Copy> as BoundedItem<T>;
    return {
        list: (archived = false) => item(archived ? `${LIST}/archived` : LIST),
        project: (id) => item(projectKey(id)),
        save: (id, revision) => item(`${projectKey(id)}/save/${revision}`),
        saves: (id) => item(`${projectKey(id)}/saves`),
        words: (id, revision, language) => item(`${projectKey(id)}/words/${revision}/${encodeURIComponent(language)}`),
        flush: () => store.flush(),
        close: () => store.close(),
    };
}
