/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the answer. */
import { fileProblem } from './files.js';
import { placesIn } from './places.js';

/** What is asked of it: the files' problems or, with `addresses`, where they stand. */
export interface Asked {
    files: Record<string, string>;
    addresses?: string[];
}

process.once('message', ({ files, addresses }: Asked) => {
    const began = (file: string) => void process.send!({ file });
    const answer = addresses
        ? [...placesIn(files, new Set(addresses), began)]
        : Object.entries(files).flatMap(([file, text]) => {
              began(file);
              return fileProblem(file, text) ?? [];
          });
    process.send!({ answer }, () => process.disconnect!());
});
