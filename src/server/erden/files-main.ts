/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the answer. */
import { fileProblem } from './files.js';
import { namesIn } from './known-names.js';
import { placesIn } from './places.js';
import { wordsOf } from './words.js';

/**
 * What is asked of it: the files' problems or, with `addresses`, where they
 * stand, with `names`, which of them the files know, or, with a reader's
 * `languages`, the words.
 */
export interface Asked {
    files: Record<string, string>;
    addresses?: string[];
    names?: string[];
    /** Those they read, the one they want most first. */
    languages?: readonly string[];
}

function answerTo({ files, addresses, names, languages }: Asked) {
    const began = (file: string) => void process.send!({ file });
    if (addresses) {
        return [...placesIn(files, new Set(addresses), began)];
    }
    if (names) {
        return [...namesIn(files, new Set(names), began)];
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
