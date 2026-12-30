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
