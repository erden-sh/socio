/** Erden projects kept in the workspace: their shapes, limits and codes. */
import { z } from 'zod';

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
    /** Saves listed at a time. */
    saves: 50,
} as const;

/** Rules are kept apart from words by their name: Erden reads each its own way. */
export const ERDEN_SHAPES_SUFFIX = '.shapes.ttl';

const name = z.string().trim().min(1).max(120);
/** One folder of Turtle files: `products.ttl`, `products.shapes.ttl`. */
const path = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}(?:\.shapes)?\.ttl$/);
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
export const archiveErdenProjectBody = z.strictObject({ baseRevision: z.number().int().positive() });
export type CreateErdenProjectBody = z.input<typeof createErdenProjectBody>;
export type SaveErdenProjectBody = z.input<typeof saveErdenProjectBody>;

export interface ErdenProjectSummary {
    id: string;
    name: string;
    namespace: string;
    /** Counts every change: a save names the one it started from. */
    revision: number;
    createdAt: number;
    updatedAt: number;
    archivedAt: number | null;
}
export interface ErdenProject extends ErdenProjectSummary {
    /** The revision `files` is from: an earlier one when that was asked for, so a save based on it conflicts. */
    revision: number;
    /** The project's newest revision, which its name and the rest are from. */
    latestRevision: number;
    files: Record<string, string>;
    /** Whether the person asking may change it. */
    canEdit: boolean;
}
export interface ErdenProjectSave {
    revision: number;
    /** Null: someone no longer in the workspace. */
    savedByName: string | null;
    savedAt: number;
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
    saveLimit: 'erden.save_limit',
    namespaceTaken: 'erden.namespace_taken',
} as const;
export type ErdenProjectCode = (typeof ERDEN_PROJECT_CODES)[keyof typeof ERDEN_PROJECT_CODES];
