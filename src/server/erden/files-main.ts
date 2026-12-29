/** The process that reads a project's files (`reader.ts` starts it): each file's name as it begins, then the problems. */
import { fileProblem } from './files.js';

process.once('message', (files: Record<string, string>) => {
    const problems = Object.entries(files).flatMap(([file, text]) => {
        process.send!({ file });
        return fileProblem(file, text) ?? [];
    });
    process.send!({ problems }, () => process.disconnect!());
});
