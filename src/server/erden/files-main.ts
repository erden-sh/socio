/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the answer. */
import { fileProblem } from './files.js';
import { placesIn } from './places.js';
import { wordsOf } from './words.js';

/** What is asked of it: the files' problems or, with `addresses`, where they stand, or, with a reader's `locale`, the words. */
export interface Asked {
    files: Record<string, string>;
    addresses?: string[];
    locale?: string;
}

function answerTo({ files, addresses, locale }: Asked) {
    const began = (file: string) => void process.send!({ file });
    if (addresses) {
        return [...placesIn(files, new Set(addresses), began)];
    }
    if (locale !== undefined) {
        return wordsOf(files, locale, began);
    }
    return Object.entries(files).flatMap(([file, text]) => {
        began(file);
        return fileProblem(file, text) ?? [];
    });
}

process.once('message', (asked: Asked) => {
    process.send!({ answer: answerTo(asked) }, () => process.disconnect!());
});
