/** What someone changed in a project's files and hasn't saved, and what somebody else saved meanwhile. */
import { ERDEN_SHAPES_SUFFIX } from '@socio/shared/erden/api';

export type Files = Readonly<Record<string, string>>;
/** The files that differ from the save they started from: their text, or `null` for one taken out. */
export type Drafts = Readonly<Record<string, string | null>>;

const at = (files: Files, path: string) => (Object.hasOwn(files, path) ? files[path]! : null);

/** The files as they would be saved. */
export function drafted(files: Files, drafts: Drafts): Record<string, string> {
    const all = Object.entries({ ...files, ...drafts });
    return Object.fromEntries(all.filter((file): file is [string, string] => file[1] !== null));
}

/** With this text for a file; one that is as it was is no draft. */
export function withDraft(files: Files, drafts: Drafts, path: string, text: string | null): Drafts {
    const { [path]: _, ...others } = drafts;
    return at(files, path) === text ? others : { ...others, [path]: text };
}

export const draftKind = (files: Files, path: string, text: string | null) =>
    text === null ? 'removed' : at(files, path) === null ? 'new' : 'changed';

const linesOf = (text: string) => text.split(/\r\n?|\n/);
/**
 * Where a line of a text is after changes to it, both counted from 1. `same`:
 * the line itself is still there; otherwise the number is close to its place.
 */
export function lineNow(before: string, now: string, line: number): { line: number; same: boolean } {
    const [old, current] = [linesOf(before), linesOf(now)];
    const shorter = Math.min(old.length, current.length);
    let start = 0;
    while (start < shorter && old[start] === current[start]) {
        start++;
    }
    let end = 0;
    while (end < shorter - start && old.at(-1 - end) === current.at(-1 - end)) {
        end++;
    }
    if (line <= start) {
        return { line, same: true };
    }
    if (line > old.length - end) {
        return { line: line + current.length - old.length, same: line <= old.length };
    }
    // Between two changes: a line there is only one of is still that line.
    const text = old[line - 1]!;
    const found = current.indexOf(text);
    if (found >= 0 && found === current.lastIndexOf(text) && old.indexOf(text) === old.lastIndexOf(text)) {
        return { line: found + 1, same: true };
    }
    return { line: Math.max(1, Math.min(line, current.length - end)), same: false };
}

/**
 * After somebody else saved: the drafts that still differ, the files they
 * changed that no draft is of, and those that both changed, each its own way.
 */
export function meanwhile(before: Files, now: Files, drafts: Drafts) {
    const theirs = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(
        (path) => at(before, path) !== at(now, path),
    );
    const kept: Drafts = Object.fromEntries(Object.entries(drafts).filter(([path, text]) => at(now, path) !== text));
    return {
        drafts: kept,
        both: theirs.filter((path) => Object.hasOwn(kept, path)).sort(),
        others: theirs.filter((path) => !Object.hasOwn(drafts, path)).sort(),
    };
}

/** What a new file starts with, so that the project's own words and the usual ones can be written short. */
export function startOf(path: string, namespace: string) {
    const usual = path.endsWith(ERDEN_SHAPES_SUFFIX)
        ? [['sh', 'http://www.w3.org/ns/shacl#']]
        : [
              ['owl', 'http://www.w3.org/2002/07/owl#'],
              ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
          ];
    return `${[['', namespace], ...usual].map(([prefix, iri]) => `@prefix ${prefix}: <${iri}> .\n`).join('')}\n`;
}
