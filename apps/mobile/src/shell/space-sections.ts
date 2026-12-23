import type { RadarEntry, RadarOpenEntry, SpaceRadar } from '@socio/shared/pages/page-radar';
import type { SpaceMemoryState, SpaceMemoryView } from '@socio/shared/space-memory';

import { type Line, spaces as line, type Words } from '../i18n/words';
import type { BoundedItemState } from '../sync/bounded-kind';
import type { SpaceSection, SpaceSectionName } from '../sync/space-sections';

import { UNTITLED_PAGE_LINE } from './space-library';

// A Space's radar and memory, as tabs of the Space's screen like the web's
// `space-tabs.tsx` (Pages, Memory, Radar, Settings; Settings is
// space-settings.ts). The radar is the web's
// `SpaceRadar.tsx` (CB-282) without its session-only dismissals; the memory is
// `SpaceMemory.tsx` (CB-181): its proposals and entries in use, with who
// proposed and approved each; an editor approves or rejects a proposal
// (space-settings.ts), and its other writes open the web. Its
// lines are keys of `app.spaces` (words.ts); titles, excerpts, entries, names
// and the radar's markers are data. No React Native, so tests/shell runs it
// under Node.

/** The Space screen's tabs, in the web's order. */
export type SpaceTab = 'pages' | 'memory' | 'radar' | 'settings';

/** The section a tab holds: Settings holds the people. */
export const tabSection = (tab: Exclude<SpaceTab, 'pages'>): SpaceSectionName => (tab === 'settings' ? 'people' : tab);

export const SPACE_TABS: readonly { readonly id: SpaceTab; readonly label: Words }[] = [
    { id: 'pages', label: line('tabs.pages') },
    { id: 'memory', label: line('tabs.memory') },
    { id: 'radar', label: line('tabs.radar') },
    { id: 'settings', label: line('tabs.settings') },
];

/** What a screen reader calls the tabs' control. */
export const SPACE_TABS_LABEL = line('tabs.label');

/** The web's path of a Space's section, for the memory's "Open on the web". */
export const spaceSectionPath = (spaceId: string, section: 'memory' | 'radar') =>
    `/spaces/${encodeURIComponent(spaceId)}/${section}`;

/** What a section shows besides its content: still loading, nothing offline, or an older copy. */
export type SectionStatus =
    | { readonly kind: 'loading' }
    | { readonly kind: 'offline'; readonly line: Words }
    | { readonly kind: 'shown'; readonly note: Words | null };

/** The web's line while a section loads. */
export const SECTION_LOADING: Record<SpaceSectionName, Words> = {
    radar: line('section.loading', { context: 'radar' }),
    memory: line('section.loading', { context: 'memory' }),
    people: { key: 'spaces.settings:loading' },
};

/**
 * Where a section stands: its copy (with "Updated …" when the last read
 * failed, so an older copy says its age), "Open it once you're online" with
 * none after a failed read, else loading.
 */
export function sectionStatus(state: BoundedItemState<SpaceSection>): SectionStatus {
    if (state.value !== null) {
        const stale = state.failed ? state.fetchedAt : null;
        return { kind: 'shown', note: stale === null ? null : line('section.updated', { date: stale }) };
    }
    if (state.failed || state.gone) {
        return { kind: 'offline', line: line('section.offline') };
    }
    return { kind: 'loading' };
}

const titleOf = (entry: Pick<RadarEntry, 'title'>): Line => entry.title.trim() || UNTITLED_PAGE_LINE;

/** One page as a radar section lists it. */
export interface RadarRow {
    readonly id: string;
    readonly title: Line;
    /** The excerpt, when the page has one. */
    readonly excerpt: string | null;
    /** "Nov 8, 2026 · 3 revisions kept", the open markers, or the stale age. */
    readonly meta: Words;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

/** One of the radar's three sections, with the web's words when it is empty. */
export interface RadarSection {
    readonly id: 'recent' | 'open' | 'stale';
    readonly title: Words;
    readonly rows: readonly RadarRow[];
    readonly empty: Words;
}

export interface RadarView {
    /** The web's scope line: how many pages, and what stale means. */
    readonly scope: Words;
    readonly sections: readonly RadarSection[];
}

function edited(entry: RadarEntry): Words {
    return entry.revisions > 0
        ? line('radar.edited', { date: entry.updatedAt, context: 'kept', count: entry.revisions })
        : line('radar.edited', { date: entry.updatedAt });
}

function radarRow(entry: RadarEntry, meta: Words, folders: ReadonlySet<string>): RadarRow {
    const title = titleOf(entry);
    // A folder's body is hidden (CB-426): the server sends no excerpt of it, and none shows here either.
    const excerpt = folders.has(entry.id) || entry.excerpt.trim() === '' ? null : entry.excerpt;
    return { id: entry.id, title, excerpt, meta, label: [title, meta] };
}

/** The stale age as the web words it. */
export const staleAge = (ageDays: number): Words =>
    ageDays === 0 ? line('radar.age', { context: 'today' }) : line('radar.age', { count: ageDays });

/** "30 days", inside the radar's lines. */
const days = (count: number): Words => line('radar.days', { count });

/**
 * The radar's sections in the web's order and words. `folders` are the Space's folders the phone
 * holds (CB-426): their rows show no excerpt.
 */
export function radarView(radar: SpaceRadar, folders: ReadonlySet<string> = new Set()): RadarView {
    return {
        scope: line('radar.scope', {
            pages: line('radar.live-pages', { count: radar.total }),
            days: days(radar.staleDays),
        }),
        sections: [
            {
                id: 'recent',
                title: line('radar.recent'),
                rows: radar.recent.map((entry) => radarRow(entry, edited(entry), folders)),
                empty: line('radar.recent-empty'),
            },
            {
                id: 'open',
                title: line('radar.open'),
                // The markers are the server's words for what it found (todo, decision, ...): data.
                rows: radar.open.map((entry: RadarOpenEntry) =>
                    radarRow(
                        entry,
                        line('radar.markers', { markers: entry.markers.join(', '), edited: edited(entry) }),
                        folders,
                    ),
                ),
                empty: line('radar.open-empty'),
            },
            {
                id: 'stale',
                title: line('radar.stale'),
                rows: radar.stale.map((entry) => radarRow(entry, staleAge(entry.ageDays), folders)),
                empty: line('radar.stale-empty', { days: days(radar.staleDays) }),
            },
        ],
    };
}

/** One memory entry or proposal as the tab shows it. */
export interface MemoryRow {
    readonly id: string;
    readonly text: string;
    /** "Changes: “…”" for a proposal that changes an entry, else null. */
    readonly changes: Words | null;
    /** "Version 2" past the first, else null. */
    readonly version: Words | null;
    /** "Proposed by Mingo for Ada in Planning · Nov 8, 2026". */
    readonly proposed: Words;
    /** "Approved by Ada · Nov 9, 2026" for an entry in use, else null. */
    readonly approved: Words | null;
    /** What a screen reader says for it, its parts joined by ", ". */
    readonly label: readonly Line[];
}

export interface MemoryView {
    /** Who reads the memory, and where proposals wait (the web's audience line): sentences joined by a space. */
    readonly audience: readonly Words[];
    /** "Waiting for approval" for an editor, "Your proposals" for a reader; no section with none. */
    readonly proposalsTitle: Words;
    readonly proposals: readonly MemoryRow[];
    readonly entries: readonly MemoryRow[];
}

/** The web's provenance line: who proposed it (a socio for a person), in which chat, when. */
export function provenance(version: SpaceMemoryView): Words {
    const chat = version.chatTitle !== null && version.threadId !== null ? version.chatTitle : null;
    const socio = version.dotName;
    const context = socio === null ? (chat === null ? undefined : 'chat') : chat === null ? 'socio' : 'socio-chat';
    return line('memory.proposed', {
        person: version.proposedByName,
        date: version.createdAt,
        ...(socio === null ? {} : { socio }),
        ...(chat === null ? {} : { chat }),
        ...(context === undefined ? {} : { context }),
    });
}

function memoryRow(version: SpaceMemoryView, entries: readonly SpaceMemoryView[], inUse: boolean): MemoryRow {
    const changed = version.supersedes === null ? null : entries.find((entry) => entry.id === version.supersedes)?.text;
    const changes =
        version.supersedes === null
            ? null
            : changed === undefined || changed === null
              ? line('memory.changes', { context: 'unknown' })
              : line('memory.changes', { text: changed });
    const number = version.version ?? 1;
    const versionLabel = inUse && number > 1 ? line('memory.version', { number }) : null;
    const person: Line = version.decidedByName ?? line('memory.an-editor');
    const approved = inUse
        ? version.decidedAt === null
            ? line('memory.approved', { person, context: 'undated' })
            : line('memory.approved', { person, date: version.decidedAt })
        : null;
    const proposed = provenance(version);
    return {
        id: version.id,
        text: version.text,
        changes,
        version: versionLabel,
        proposed,
        approved,
        label: [changes, version.text, versionLabel, proposed, approved].filter(
            (part): part is Line => part !== null && part !== '',
        ),
    };
}

/** The memory's parts in the web's words; `isPrivate` is the Space's. */
export function memoryView(memory: SpaceMemoryState, isPrivate: boolean): MemoryView {
    const editor = memory.access === 'editor';
    return {
        audience: [
            line(isPrivate ? 'memory.audience.private' : 'memory.audience.workspace'),
            line('memory.audience.socios'),
            line(editor ? 'memory.audience.editor' : 'memory.audience.reader'),
        ],
        proposalsTitle: line(editor ? 'memory.waiting' : 'memory.yours'),
        proposals: memory.proposals.map((proposal) => memoryRow(proposal, memory.entries, false)),
        entries: memory.entries.map((entry) => memoryRow(entry, memory.entries, true)),
    };
}

/** The memory's empty line: the web's, without proposing from here. */
export const MEMORY_EMPTY = line('memory.empty');

/** The section of the entries in use. */
export const MEMORY_IN_USE = line('memory.in-use');

/** What stays on the web: for a reader every write, for an editor all but Approve and Reject. */
export const memoryOnTheWeb = (editor: boolean) =>
    editor ? line('memory.on-the-web', { context: 'editor' }) : line('memory.on-the-web');
export const MEMORY_ON_THE_WEB = memoryOnTheWeb(false);
export const OPEN_ON_THE_WEB = line('memory.open-web');
