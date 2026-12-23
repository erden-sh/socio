import { describe, expect, it } from 'vitest';

import {
    addProblems,
    changeNotice,
    deleteFileQuestion,
    deleteFolderQuestion,
    failedUploads,
    fileMenu,
    folderMenu,
    folderNameProblem,
    newFolderPath,
    refusalWords,
    uploadLine,
    uploadMenu,
    uploadsNotice,
} from '../../src/shell/media-actions';
import type { MediaUploadsState } from '../../src/sync/media-changes';
import { en } from '../helpers/words';

// Media's changes in words (src/shell/media-actions.ts, socio-140): the web's
// keys where the sense is the same, a refusal by its code, then its status,
// never the server's text, and the uploads' line and failed rows.

const refusal = (status: number, code: string | null = null, params: Record<string, unknown> = {}) => ({
    status,
    code,
    params,
});

describe('the actions', () => {
    it('offer what the web’s Media page offers everyone, in its words', () => {
        expect(uploadMenu().map((action) => en(action.label))).toEqual(['Photos', 'Camera', 'Files']);
        expect(fileMenu().map((action) => [en(action.label), action.destructive])).toEqual([['Delete', true]]);
        expect(folderMenu().map((action) => [en(action.label), action.destructive])).toEqual([['Delete folder', true]]);
    });

    it('take a folder name by the web’s rule', () => {
        expect(folderNameProblem('Q3 reports')).toBeUndefined();
        expect(folderNameProblem('  plans-2026  ')).toBeUndefined();
        expect(en(folderNameProblem('.hidden')!)).toBe(
            'Use letters, digits, spaces, . _ and -, starting with a letter or digit.',
        );
        expect(folderNameProblem('..')).toBeDefined();
        expect(folderNameProblem('a/b')).toBeDefined();
        expect(folderNameProblem('')).toBeDefined();
        expect(newFolderPath('reports/', ' q3 ')).toBe('reports/q3/');
        expect(newFolderPath('', 'q3')).toBe('q3/');
    });
});

describe('the delete questions', () => {
    it('are the web’s, naming the conversations a file was attached in', () => {
        const plain = deleteFileQuestion({ name: 'notes.txt', attachments: [] });
        expect([en(plain.title), en(plain.message), en(plain.action)]).toEqual([
            'Delete notes.txt?',
            'It’s removed from your files.',
            'Delete',
        ]);
        const attached = deleteFileQuestion({
            name: 'notes.txt',
            attachments: [{}, {}] as never,
        });
        expect(en(attached.message)).toBe(
            'It’s removed from your files. It was attached in 2 conversations, which will show it as removed.',
        );
        const folder = deleteFolderQuestion('reports/');
        expect(en(folder.title)).toBe('Delete reports/ and everything in it?');
        expect(en(folder.message)).toMatch(/^Every file in it and its subfolders is removed/);
    });
});

describe('refusals', () => {
    it('are worded by code, then by status, never with the server’s text', () => {
        const fallback = { key: 'media.dialogs:create-failed' };
        expect(en(refusalWords(refusal(409, 'media.folder_exists', { path: 'reports/' }), fallback))).toBe(
            'There is a folder reports/ already.',
        );
        expect(en(refusalWords(refusal(413, 'media.file_too_large', { max: 25 }), fallback))).toBe(
            'Files can be at most 25 MB.',
        );
        expect(en(refusalWords(refusal(413, 'dataspace.space_full_files'), fallback))).toBe(
            'The data space is full. Delete datasets or files in the app.',
        );
        expect(en(refusalWords(refusal(429, 'media.upload_rate', { max: 60 }), fallback))).toBe(
            'Too many uploads: at most 60 a minute. Wait a moment and try again.',
        );
        expect(en(refusalWords(refusal(401), fallback))).toBe('Sign in again to change your files.');
        expect(en(refusalWords(refusal(413), fallback, 25 * 1048576))).toBe('Files can be at most 25 MB.');
        expect(en(refusalWords(refusal(500, 'media.something_new'), fallback))).toBe('Could not create the folder.');
    });

    it('say what a change came to: the web’s toasts, no answer, or nothing for a new folder', () => {
        expect(changeNotice('new-folder', { outcome: 'done', value: { path: 'a/' } })).toBeNull();
        expect(en(changeNotice('delete-file', { outcome: 'done', value: null }, 'notes.txt')!.text)).toBe(
            'Deleted notes.txt.',
        );
        expect(en(changeNotice('delete-folder', { outcome: 'done', value: { deleted: 3 } })!.text)).toBe(
            'Deleted the folder and 3 files.',
        );
        expect(changeNotice('delete-file', { outcome: 'no-answer' })).toMatchObject({ failed: true });
        expect(en(changeNotice('delete-file', { outcome: 'no-answer' })!.text)).toMatch(
            /^No answer from the workspace/,
        );
        expect(en(changeNotice('delete-folder', { outcome: 'refused', ...refusal(500) })!.text)).toBe(
            'Could not delete the folder.',
        );
    });

    it('say what a pick couldn’t queue', () => {
        const problems = addProblems({ queued: 1, tooBig: ['a.mov', 'b.mov'], notCopied: ['c.txt'] }, 25_000_000);
        expect(problems.map((line) => en(line))).toEqual([
            'a.mov, b.mov: files can be at most 25 MB.',
            'c.txt: couldn’t be read on this phone.',
        ]);
        expect(addProblems({ queued: 2, tooBig: [], notCopied: [] }, null)).toEqual([]);
    });
});

describe('the uploads’ line', () => {
    const state = (fields: Partial<MediaUploadsState>): MediaUploadsState => ({
        uploads: [],
        done: 0,
        total: 0,
        notice: null,
        ...fields,
    });

    it('says which file of how many, with no percent', () => {
        expect(uploadLine(state({}))).toBeNull();
        const going = state({
            uploads: [
                { id: 'm2', name: 'b.jpg', folder: '', bytes: 3, state: 'uploading', failure: null },
                { id: 'm3', name: 'c.jpg', folder: '', bytes: 3, state: 'queued', failure: null },
            ],
            done: 1,
            total: 3,
        });
        expect(en(uploadLine(going)!)).toBe('Uploading b.jpg (2 of 3)…');
    });

    it('lists the failed ones with why, Try again only when the copy is still there', () => {
        const rows = failedUploads(
            state({
                uploads: [
                    {
                        id: 'm1',
                        name: 'a.jpg',
                        folder: '',
                        bytes: 3,
                        state: 'failed',
                        failure: { kind: 'refused', ...refusal(413, 'dataspace.user_space_full', { max: 100 }) },
                    },
                    { id: 'm2', name: 'b.jpg', folder: '', bytes: 3, state: 'failed', failure: { kind: 'no-answer' } },
                    { id: 'm3', name: 'c.jpg', folder: '', bytes: 3, state: 'failed', failure: { kind: 'missing' } },
                    { id: 'm4', name: 'd.jpg', folder: '', bytes: 3, state: 'queued', failure: null },
                ],
            }),
        );
        expect(rows.map((row) => [row.id, en(row.title), en(row.reason), row.retry === null])).toEqual([
            [
                'm1',
                'Could not upload a.jpg.',
                "Your data space is full (100 MB). Delete datasets or files in the app's Data page.",
                false,
            ],
            [
                'm2',
                'Could not upload b.jpg.',
                'The connection dropped before b.jpg finished uploading. It may have uploaded: check this folder before you try again.',
                false,
            ],
            ['m3', 'Could not upload c.jpg.', 'c.jpg is no longer on this phone.', true],
        ]);
    });

    it('says what the last run came to', () => {
        expect(en(uploadsNotice({ kind: 'uploaded', count: 1 }))).toBe('Uploaded 1 file.');
        expect(en(uploadsNotice({ kind: 'uploaded', count: 4 }))).toBe('Uploaded 4 files.');
        expect(en(uploadsNotice({ kind: 'canceled', count: 0 }))).toBe('Uploads canceled.');
        expect(en(uploadsNotice({ kind: 'canceled', count: 2 }))).toBe(
            'Uploads canceled. 2 files were uploaded first.',
        );
    });
});
