import type { WorkspaceAppEntry } from '@socio/shared/apps/app-types';
import { HOME_SHORTCUT_DEFAULT, type ShortcutRef } from '@socio/shared/home/layout';
import { MODULE_IDS } from '@socio/shared/modules';

import type { ModuleEntry } from '../../modules/derive';

import { take } from './assemble';

/** The default Shortcuts, those of them the person may open: a choice, not a measure of use. */
export const DEFAULT_SHORTCUTS: readonly string[] = [
    MODULE_IDS.dashboards,
    MODULE_IDS.issues,
    MODULE_IDS.spaces,
    MODULE_IDS.data,
    MODULE_IDS.schedules,
];

/** What follows them when the default is asked for more than those. */
const FURTHER_SHORTCUTS: readonly string[] = [
    MODULE_IDS.approvals,
    MODULE_IDS.activity,
    MODULE_IDS.media,
    MODULE_IDS.apps,
    MODULE_IDS.memories,
    MODULE_IDS.learning,
    MODULE_IDS.chat,
];

/** A reference that stands for this entry, or undefined where none can be kept (an app with no age). */
export function shortcutRef(
    entry: ModuleEntry,
    apps: readonly Pick<WorkspaceAppEntry, 'id' | 'createdAt'>[],
): ShortcutRef | undefined {
    if (!entry.id.startsWith('app:')) {
        return { id: entry.id };
    }
    const createdAt = apps.find((app) => `app:${app.id}` === entry.id)?.createdAt;
    return createdAt === undefined ? undefined : { id: entry.id, createdAt };
}

/** Whether a saved reference is to this entry. A mini app's matches only the app it was made for. */
export const refersTo = (
    ref: ShortcutRef,
    entry: ModuleEntry,
    apps: readonly Pick<WorkspaceAppEntry, 'id' | 'createdAt'>[],
) =>
    ref.id === entry.id &&
    (!ref.id.startsWith('app:') ||
        ('createdAt' in ref && apps.some((app) => `app:${app.id}` === ref.id && app.createdAt === ref.createdAt)));

/**
 * The launcher entries a Shortcuts widget shows: its saved references (or
 * the default), only as far as `launcherCards` has them for this person
 * now, `count` of them at most; `more` is how many of their own choice the
 * count leaves out.
 */
export function resolveShortcuts(
    { items, count }: { items?: readonly ShortcutRef[]; count?: number },
    cards: readonly ModuleEntry[],
    apps: readonly Pick<WorkspaceAppEntry, 'id' | 'createdAt'>[],
): { shown: ModuleEntry[]; more: number } {
    const rows = count ?? (items ? items.length : HOME_SHORTCUT_DEFAULT);
    const defaults = rows > DEFAULT_SHORTCUTS.length ? [...DEFAULT_SHORTCUTS, ...FURTHER_SHORTCUTS] : DEFAULT_SHORTCUTS;
    const refs = items ?? defaults.map((id): ShortcutRef => ({ id }));
    const entries = refs.flatMap((ref) => cards.find((card) => refersTo(ref, card, apps)) ?? []);
    return take(entries, rows);
}
