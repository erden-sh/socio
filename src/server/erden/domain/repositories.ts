import type { ErdenKeptCheck, ErdenLastCheck, ErdenProjectSave, ErdenSavedFile } from '@socio/shared/erden/api';

export interface StoredErdenProject {
    id: string;
    name: string;
    namespace: string;
    revision: number;
    createdBy: string;
    createdAt: number;
    updatedAt: number;
    archivedAt: number | null;
    archivedBy: string | null;
}

/** One save: who made a revision, and when. */
export interface StoredErdenSave {
    revision: number;
    savedBy: string;
    savedAt: number;
    /** All it changed, added or removed, by name. */
    files: ErdenSavedFile[];
    /** What a save without files did. Null: it had files, or an older version made it. */
    did: ErdenProjectSave['did'] | null;
}

/** A check as it is kept: when its save was made is the save's to say. */
export type ErdenCheckToKeep = Omit<ErdenKeptCheck, 'savedAt' | 'status'> & Pick<ErdenLastCheck, 'status'>;

/** A change of a project: only what it names. */
export interface ErdenProjectChange {
    name?: string;
    archivedAt?: number | null;
    /** Each file's new text, or null to take it out. */
    files?: Record<string, string | null>;
}

export interface ErdenProjectRepository {
    /** Everything `work` reads and writes, in one unit of work. It awaits nothing but the database. */
    together<T>(work: () => Promise<T>): Promise<T>;
    /** Every project, by when it was made. */
    all(): Promise<StoredErdenProject[]>;
    get(id: string): Promise<StoredErdenProject | undefined>;
    /** Its files, as they were at `revision`. */
    files(id: string, revision: number): Promise<Record<string, string>>;
    /** Its saves, newest first. */
    saves(id: string, limit: number): Promise<StoredErdenSave[]>;
    /** The last check of every project that had one, by project; with `id`, of that one. */
    lastChecks(id?: string): Promise<Map<string, ErdenLastCheck>>;
    /** All the last check found, when it was of `revision`. */
    checkOf(id: string, revision: number): Promise<ErdenKeptCheck | undefined>;
    /**
     * Keeps a check in place of the last one, unless that says more: it was of
     * a later save, or of this one and it finished, which this one didn't.
     */
    keepCheck(id: string, check: ErdenCheckToKeep): Promise<void>;
    insert(
        project: Pick<StoredErdenProject, 'id' | 'name' | 'namespace'> & { files: Record<string, string> },
        by: string,
        at: number,
    ): Promise<void>;
    /** The project one revision on, with the change; false when it isn't at `baseRevision`. */
    change(id: string, baseRevision: number, change: ErdenProjectChange, by: string, at: number): Promise<boolean>;
}
