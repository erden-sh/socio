import { settings, type Words } from '../i18n/words';

import { MEASURING } from './settings';

// Keeping a Space offline:
// the words of the Space's header toggle and Settings' "Spaces kept offline"
// rows, keys of `app.settings` (words.ts); a Space's name is data. No React
// Native, so tests/shell runs it under Node.

/** The Space header's toggle: its name for screen readers, said with its state. */
export const KEEP_OFFLINE_TOGGLE = {
    label: settings('kept.toggle'),
    hint: settings('kept.toggle-hint'),
} as const;

/** What shows when the kept Spaces can't change: user.db is a newer build's, or didn't migrate. */
export const KEEP_NEEDS_UPDATE = settings('kept.needs-update');

/** What shows when a change wasn't kept. */
export const KEEP_FAILED = settings('kept.failed');

/** Settings' section of kept Spaces. */
export const KEPT_SPACES_SECTION = {
    title: settings('kept.title'),
    note: settings('kept.note'),
} as const;

/** One Space as Settings lists it. */
export interface KeptSpaceRow {
    readonly id: string;
    readonly name: string;
    /** "12 pages · 340 kB", or "Measuring…". */
    readonly line: Words;
    /** Its name for screen readers: the name, kept offline, and the line. */
    readonly label: Words;
    readonly testID: string;
}

/** What a kept Space holds on disk, as keep-offline.ts measures it. */
export interface KeptSpaceSizeLike {
    readonly pages: number;
    readonly bytes: number;
}

/** A kept Space's line: its pages and size once measured. */
export function keptSpaceLine(size: KeptSpaceSizeLike | undefined): Words {
    return size === undefined ? MEASURING : settings('kept.line', { count: size.pages, size: size.bytes });
}

/**
 * Settings' rows: each kept Space the workspace still lists, in the order
 * kept, by its name. A Space the person lost isn't shown (nothing of it is
 * kept, and it comes back kept if access does).
 */
export function keptSpaceRows(
    kept: readonly string[],
    spaces: readonly { readonly id: string; readonly name: string }[],
    sizes: ReadonlyMap<string, KeptSpaceSizeLike> | null,
): KeptSpaceRow[] {
    const names = new Map(spaces.map((space) => [space.id, space.name]));
    return kept.flatMap((id) => {
        const name = names.get(id);
        if (name === undefined) {
            return [];
        }
        const line = keptSpaceLine(sizes?.get(id));
        return [{ id, name, line, label: settings('kept.label', { name, line }), testID: `settings-kept-space-${id}` }];
    });
}
