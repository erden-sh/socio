/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the answer. */
import type { AddErdenWordBody, WriteErdenWordBody } from '@socio/shared/erden/api';

import { addWord } from './add-word.js';
import { fileProblem } from './files.js';
import { namesIn } from './known-names.js';
import type { Stated } from './names.js';
import { placesIn } from './places.js';
import { wordsOf } from './words.js';
import { writeWord } from './write-words.js';

/**
 * What is asked of it: the files' problems or, with `addresses`, where they
 * stand, with `names`, which of them the files know, or, with a reader's
 * `languages`, the words. With a `word` too, the files with it changed.
 */
export interface Asked {
    files: Record<string, string>;
    addresses?: string[];
    stated?: Stated[];
    names?: string[];
    /** Those they read, the one they want most first. */
    languages?: readonly string[];
    word?: WriteErdenWordBody;
    /** The files as they were when the `word` was read. */
    seen?: Record<string, string>;
    /** A word to add, and where the project's own words are. */
    added?: { word: AddErdenWordBody; namespace: string };
}

function answerTo({ files, addresses, stated, names, languages, word, seen, added }: Asked) {
    const began = (file: string) => void process.send!({ file });
    if (addresses) {
        return [...placesIn(files, new Set(addresses), began, stated)];
    }
    if (names) {
        return [...namesIn(files, new Set(names), began)];
    }
    if (added) {
        return addWord(files, added.namespace, added.word, languages ?? [], began);
    }
    if (word) {
        return writeWord(files, word, languages ?? [], began, seen);
    }
    if (languages) {
        return wordsOf(files, languages, began);
    }
    return Object.entries(files).flatMap(([file, text]) => {
        began(file);
        return fileProblem(file, text) ?? [];
    });
}

process.once('message', (asked: Asked) => {
    process.send!({ answer: answerTo(asked) }, () => process.disconnect!());
});
