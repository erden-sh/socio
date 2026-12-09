import { lineChanges, type LineChange } from '@socio/shared/pages/merge-lines';
import { pageTitle } from '@socio/shared/pages/page-draft';

import { ACTIONS } from '../chat/long-press';
import { type Line, pages, type Words } from '../i18n/words';
import { compareConflict, type PageConflict, type PageMergeChange } from '../sync/page-conflicts';

// What the page's conflict banner and its merge toast say, under Node. The
// web's page notice says "This page changed elsewhere. Your draft is safe.";
// the phone keeps that and offers the four ways out. Who changed it isn't
// named: "someone else". Every line is a key of `app.pages` (`conflict.*`), and Discard the
// shared button's; the lines compared are the page's own text, as it is.

const line = (key: string, values?: Words['values']): Words => pages(`conflict.${key}`, values);

/** The toast after a clean merge. */
export const MERGED_TOAST = line('merged');

export const USE_MINE = line('use-mine');
export const KEEP_THEIRS = line('keep-theirs');
export const SAVE_AS_NEW = line('save-as-new');
export const COMPARE = line('compare');
/** Compare's sheet's title. */
export const COMPARE_TITLE = line('compare-title');

/** Use mine's confirm. */
export const USE_MINE_CONFIRM = {
    title: line('use-mine-confirm.title'),
    message: line('use-mine-confirm.message'),
    action: line('use-mine-confirm.action'),
} as const satisfies Record<string, Words>;

/** Keep theirs' confirm. */
export const KEEP_THEIRS_CONFIRM = {
    title: line('keep-theirs-confirm.title'),
    message: line('keep-theirs-confirm.message'),
    action: ACTIONS.discard,
} as const satisfies Record<string, Words>;

/** Save mine as a new page: the Space picker's title, and the toast once it is queued. */
export const SAVE_AS_NEW_PICK = line('pick-space');
export const SAVED_AS_NEW = line('saved-as-new');
/** An action that didn't work: the alert's title and line. */
export const RESOLVE_FAILED = { title: pages('failed'), message: line('still-safe') } as const;

/** The Spaces Save as a new page offers: the page's own first, then the others by name. */
export function saveAsNewTargets<S extends { readonly id: string; readonly name: string }>(
    spaces: readonly S[],
    spaceId: string,
): S[] {
    return [
        ...spaces.filter((space) => space.id === spaceId),
        ...spaces.filter((space) => space.id !== spaceId).sort((a, b) => a.name.localeCompare(b.name)),
    ];
}

/** The banner over a page with conflicts, or null with none. */
export interface ConflictBanner {
    readonly heading: Words;
    readonly line: Words;
    /** The conflict its actions take: the oldest. */
    readonly conflict: PageConflict;
    /** Whether Compare has a version to compare with (an older build's conflict kept none). */
    readonly canCompare: boolean;
}

/**
 * The banner for a page's conflicts, oldest first. On a folder (CB-426) Compare is off: theirs is
 * the folder's hidden body, which nothing shows.
 */
export function conflictBanner(conflicts: readonly PageConflict[], folder = false): ConflictBanner | null {
    const conflict = conflicts[0];
    if (conflict === undefined) {
        return null;
    }
    const more = conflicts.length - 1;
    return {
        heading: line('heading'),
        line: more === 0 ? line('line') : line('line-versions', { count: conflicts.length }),
        conflict,
        canCompare: conflict.theirs !== null && !folder,
    };
}

/** The words of a line-by-line diff: Compare's, or the merge toast's "See what changed". */
export interface DiffWords {
    /** The line above the rows: what − and + mean. */
    readonly legend: Words;
    /** What a screen reader says before a removed line, and an added one. */
    readonly removed: Words;
    readonly added: Words;
    readonly removedTitle: Words;
    readonly addedTitle: Words;
}

const diffWords = (prefix: string): DiffWords => ({
    legend: line(`${prefix}.legend`),
    removed: line(`${prefix}.removed`),
    added: line(`${prefix}.added`),
    removedTitle: line(`${prefix}.removed-title`),
    addedTitle: line(`${prefix}.added-title`),
});

/** Compare (the conflict banner): theirs, now on the page, against yours. */
export const COMPARE_WORDS: DiffWords = diffWords('compare-words');

/** The merge toast's action, and its sheet's title. */
export const SEE_WHAT_CHANGED = line('see-what-changed');
export const WHAT_CHANGED_TITLE = line('what-changed-title');

/** "See what changed": what the person's save sent, against the merge it now stands on. */
export const MERGE_WORDS: DiffWords = diffWords('merge-words');

/** What a screen reader says for a diff's line: its side, then the line. */
export const diffLineLabel = (side: Words, text: string): Words => line('diff-line', { side, text });

/** One line of a diff: in both, only on the − side, or only on the + side. */
export interface CompareLine {
    readonly key: string;
    readonly kind: 'same' | 'removed' | 'added';
    /** The page's line, as it is, or the fold's "N unchanged lines". */
    readonly text: Line;
    /** What a screen reader says before the line. */
    readonly label: Words | null;
}

/** Lines in both that are shown around each change; the rest fold into "N unchanged lines". */
export const COMPARE_CONTEXT = 2;

/** A diff's rows: the title when it differs, then the body's changes with a little context around them. */
function diffRows(
    title: { readonly removed: string; readonly added: string } | null,
    lines: readonly LineChange[],
    words: DiffWords,
): CompareLine[] {
    const rows: CompareLine[] = [];
    if (title !== null) {
        rows.push({ key: 'title-removed', kind: 'removed', text: title.removed, label: words.removedTitle });
        rows.push({ key: 'title-added', kind: 'added', text: title.added, label: words.addedTitle });
    }
    lines.forEach((change: LineChange, index) => {
        const split = change.text.replace(/\n$/, '').split('\n');
        if (change.kind === 'same') {
            const first = index === 0 ? [] : split.slice(0, COMPARE_CONTEXT);
            const last = index === lines.length - 1 ? [] : split.slice(-COMPARE_CONTEXT);
            const folded = split.length - first.length - last.length;
            if (folded <= 1) {
                // One line folded takes as much room as the line itself.
                split.forEach((text, at) => rows.push({ key: `${index}-${at}`, kind: 'same', text, label: null }));
                return;
            }
            first.forEach((text, at) => rows.push({ key: `${index}-a${at}`, kind: 'same', text, label: null }));
            rows.push({
                key: `${index}-fold`,
                kind: 'same',
                text: line('unchanged', { count: folded }),
                label: null,
            });
            last.forEach((text, at) => rows.push({ key: `${index}-z${at}`, kind: 'same', text, label: null }));
            return;
        }
        const kind = change.kind === 'removed' ? 'removed' : 'added';
        split.forEach((text, at) =>
            rows.push({ key: `${index}-${at}`, kind, text, label: kind === 'removed' ? words.removed : words.added }),
        );
    });
    return rows;
}

/** Compare's rows: theirs (−) against yours (+). */
export function compareLines(conflict: PageConflict): CompareLine[] {
    const { title, lines } = compareConflict(conflict);
    return diffRows(title === null ? null : { removed: title.theirs, added: title.mine }, lines, COMPARE_WORDS);
}

/** "See what changed" after a clean merge: what the save sent (−) against the merge (+), from shared's `lineChanges`. */
export function mergeChangeLines(change: PageMergeChange): CompareLine[] {
    const before = pageTitle(change.before.title);
    const after = pageTitle(change.after.title);
    return diffRows(
        before === after ? null : { removed: before, added: after },
        lineChanges(change.before.content, change.after.content),
        MERGE_WORDS,
    );
}

/**
 * One diff sheet (the owner's choice): Compare and "See what
 * changed" open the same sheet, each with its title, legend and rows.
 */
export interface DiffSheet {
    readonly title: Words;
    readonly legend: Words;
    readonly rows: readonly CompareLine[];
    /** The sheet's testID; its rows are `${testID}-lines`, its button `${testID}-done`. */
    readonly testID: string;
}

/** Compare's sheet: theirs, now on the page, against yours. */
export function compareSheet(conflict: PageConflict): DiffSheet {
    return {
        title: COMPARE_TITLE,
        legend: COMPARE_WORDS.legend,
        rows: compareLines(conflict),
        testID: 'page-conflict-compare-sheet',
    };
}

/** "See what changed"'s sheet: what the save sent against the merge. */
export function whatChangedSheet(change: PageMergeChange): DiffSheet {
    return {
        title: WHAT_CHANGED_TITLE,
        legend: MERGE_WORDS.legend,
        rows: mergeChangeLines(change),
        testID: 'page-what-changed',
    };
}
