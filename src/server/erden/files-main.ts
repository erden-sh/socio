/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the answer. */
import { fileProblem } from './files.js';
import { wordsOf } from './words.js';

/** What is asked of it: the files' problems, or, with a reader's `locale`, their words. */
export interface Asked {
    files: Record<string, string>;
    locale?: string;
}

process.once('message', ({ files, locale }: Asked) => {
    const began = (file: string) => void process.send!({ file });
    const answer =
        locale === undefined
            ? Object.entries(files).flatMap(([file, text]) => {
                  began(file);
                  return fileProblem(file, text) ?? [];
              })
            : wordsOf(files, locale, began);
    process.send!({ answer }, () => process.disconnect!());
});
