import type { ErdenProjectSummary, ErdenText } from '@socio/shared/erden/api';
import { dateTimeFormat } from '@socio/shared/locale';

import { dashboards, erden, type Line, type Words } from '../i18n/words';
import type { ShellWorkspace } from '../sync/shell';

// Erden projects on the phone, to read, under Node: whether the workspace has them, and the list's
// rows, in the web's words (`erden`).

/** The web's flag, as the server evaluated it for the person (packages/shared/src/flags.ts). */
const ERDEN_FLAG = 'erden-projects';

/** Whether the workspace has Erden projects for the person: More's row, Search's and the screens. */
export const erdenOn = (workspace: Pick<ShellWorkspace, 'flags'> | null | undefined): boolean =>
    workspace?.flags?.on.includes(ERDEN_FLAG) === true;

type Say = (line: Line) => string;

/** The line that always says when something was read, and whether the last read got no answer. */
export const readLine = (readAt: number, offline: boolean): Words =>
    dashboards(offline ? 'list.offline' : 'list.updated', { time: readAt });

const day = dateTimeFormat({ dateStyle: 'medium' });

export interface ProjectRow {
    readonly id: string;
    readonly name: string;
    /** "Changed Dec 30, 2026", or when it was archived. */
    readonly line: string;
}

export const projectRow = (say: Say, { id, name, updatedAt, archivedAt }: ErdenProjectSummary): ProjectRow => ({
    id,
    name,
    line: plain(
        filled(say(erden(archivedAt === null ? 'list.changed' : 'list.archived-on')), {
            day: [{ text: day.format(archivedAt ?? updatedAt) }],
        }),
    ),
});

/** A piece of a line. `word`: it leads to the word in that place. */
export interface Piece extends ErdenText {
    readonly word?: number;
}

/**
 * A line of the web's with its places filled in: `A kind of <words/>`. The web puts elements there;
 * here each is pieces of text. A place nobody fills stays empty.
 */
export function filled(line: string, places: Readonly<Record<string, readonly Piece[]>>): Piece[] {
    return line
        .split(/(<\w+\/>)/)
        .flatMap((part) => {
            const place = /^<(\w+)\/>$/.exec(part)?.[1];
            return place === undefined ? [{ text: part }] : (places[place] ?? []);
        })
        .filter(({ text }) => text !== '');
}

export const plain = (pieces: readonly Piece[]) => pieces.map(({ text }) => text).join('');
