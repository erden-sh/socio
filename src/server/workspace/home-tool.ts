import '@socio/foundation/no-vendor-telemetry';
import { defineTool } from '@copilotkit/runtime/v2';
import { z } from 'zod';

import type { DotTurn } from '@socio/foundation/turns/turn';
import { arrangeHome, homeOpSchema, type HomeOp } from '@socio/shared/home/arrange';
import {
    defaultHomeLayout,
    HOME_LAYOUT_VERSION,
    type HomeLayout,
    type StoredHomeLayout,
} from '@socio/shared/home/layout';

/**
 * `arrange_home`: a socio proposes changes to the Home of the person it acts
 * for. Nothing is saved: the person sees the proposal and keeps it or not,
 * and keeping replays the operations on their Home as it is then.
 */
/** The blocks as the page reads them: down the column, or top to bottom and left to right on the canvas. */
function asRead({ mode, widgets, boxed, canvas }: HomeLayout) {
    const shown =
        mode === 'canvas' && canvas ? canvas.toSorted((one, other) => one.y - other.y || one.x - other.x) : boxed;
    const at = new Map(shown.map((item, index) => [item.id, index]));
    const of = (id: string) => at.get(id) ?? shown.length;
    return widgets.toSorted((one, other) => of(one.id) - of(other.id)).map(({ id, type }) => ({ id, type }));
}

export function arrangeHomeTool(home: (userId: string) => StoredHomeLayout | undefined, turn: DotTurn) {
    /** The Home as this turn's proposals have it so far: a later call builds on an earlier one. */
    let draft: HomeLayout | undefined;
    /** Every change that draft holds, so that the latest result is the whole proposal. */
    let proposed: HomeOp[] = [];
    return defineTool({
        name: 'arrange_home',
        description: [
            'Propose a change to the Home page of the user you are helping. Nothing is saved until the user keeps it.',
            'Operations: move a place to the top or bottom, remove it, add it, or set its width in columns of 12.',
            'Places: ask, shortcuts, waiting (approvals and invitations), resume (pick up where you left off),',
            'assigned-issues, upcoming, issue-chart. Other blocks are named by the ids this tool returns.',
            'You cannot place things side by side or at an exact spot, change colors or text, choose which shortcuts',
            'show, or add pages, chats or links: say so plainly when asked, and never claim a change that the result',
            "does not list as applied. The result's `places` lists the blocks in the order they read after the change.",
        ].join(' '),
        parameters: z.object({ operations: z.array(homeOpSchema).min(1).max(12) }),
        execute: async ({ operations }) => {
            turn.check();
            const stored = home(turn.userId)?.layout;
            if (stored && (stored.version as number) > HOME_LAYOUT_VERSION) {
                return { error: 'This Home was saved by a newer version of Socio and cannot be changed here.' };
            }
            const { layout, applied, refused } = arrangeHome(draft ?? stored ?? defaultHomeLayout(), operations);
            draft = layout;
            return {
                operations: (proposed = [...proposed, ...applied]),
                refused,
                mode: layout.mode,
                places: asRead(layout),
                saved: false,
            };
        },
    });
}
