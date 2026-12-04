import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// src/i18n/locale-files.ts under Node (vitest.config.mts aliases it here): Node has no
// require.context, so this reads the call's own directory and filter out of that file's source and
// lists the same files, as Metro's keys (`./<locale>/<namespace>.json`).

const source = join(import.meta.dirname, '../../src/i18n/locale-files.ts');

/** The directory and filter of locale-files.ts's require.context call. */
export function localeFilesCall(text = readFileSync(source, 'utf8')): { directory: string; filter: RegExp } {
    const call = /require\.context\(\s*'([^']+)',\s*true,\s*\/(.+)\/([a-z]*),?\s*\)/.exec(text);
    if (call === null) {
        throw new Error('src/i18n/locale-files.ts has no require.context(<directory>, true, /<filter>/) call.');
    }
    return { directory: join(source, '..', call[1]!), filter: new RegExp(call[2]!, call[3]) };
}

/** Every file under `directory` as `./<path>`, with `/` between its parts. */
function keysUnder(directory: string, at = directory): string[] {
    return readdirSync(at).flatMap((name) => {
        const path = join(at, name);
        return statSync(path).isDirectory()
            ? keysUnder(directory, path)
            : [`./${relative(directory, path).split(sep).join('/')}`];
    });
}

/** A require.context over `directory` and `filter`, as Metro builds one. */
export function contextOf(directory: string, filter: RegExp) {
    const keys = keysUnder(directory).filter((key) => filter.test(key));
    const files = (key: string): unknown => {
        if (!keys.includes(key)) {
            throw new Error(`No file ${key} in the context.`);
        }
        return JSON.parse(readFileSync(join(directory, key), 'utf8'));
    };
    return Object.assign(files, { keys: () => [...keys] });
}

const call = localeFilesCall();

export const LOCALE_FILES = contextOf(call.directory, call.filter);
