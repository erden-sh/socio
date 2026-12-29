import { z } from 'zod';

import { HOME_COLUMNS, homeLayoutSchema, type HomeLayout } from './layout.js';

/** The places a socio may add: those that need nothing picked. */
export const HOME_ADDABLE = [
    'ask',
    'shortcuts',
    'waiting',
    'resume',
    'assigned-issues',
    'upcoming',
    'issue-chart',
] as const;

const place = z.string().max(40);
/**
 * What a socio may ask to change on someone's Home: a few named moves on
 * the places it has, never a document of its own making.
 */
export const homeOpSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('move'), place, to: z.enum(['top', 'bottom']) }),
    z.strictObject({ op: z.literal('remove'), place }),
    z.strictObject({ op: z.literal('add'), place: z.enum(HOME_ADDABLE) }),
    z.strictObject({ op: z.literal('width'), place, columns: z.number().int().min(3).max(HOME_COLUMNS) }),
]);
export type HomeOp = z.infer<typeof homeOpSchema>;

/** Why an operation changed nothing. */
export type HomeOpRefusal = 'not-on-home' | 'already-on-home' | 'several' | 'full';
export interface HomeArrangement {
    layout: HomeLayout;
    applied: HomeOp[];
    refused: { op: HomeOp; why: HomeOpRefusal; ids?: string[] }[];
}

/** A canvas column, in px: what a width in columns comes to there. */
const CANVAS_COLUMN = 80;
const CANVAS_GAP = 20;
const CANVAS_HEIGHT = 240;

/**
 * The layout after `ops`, checked as a save would be, and which of them did
 * anything. `place` is a widget's id, or its type where there is one of it.
 * Both placements move: the page's order, and the canvas where one is kept.
 */
export function arrangeHome(layout: HomeLayout, ops: readonly HomeOp[]): HomeArrangement {
    let { widgets, boxed, canvas } = layout;
    const placed = new Set(boxed.map((item) => item.id));
    boxed = [
        ...boxed,
        ...widgets.filter((widget) => !placed.has(widget.id)).map((widget) => ({ id: widget.id, span: 6 })),
    ];
    const applied: HomeOp[] = [];
    const refused: HomeArrangement['refused'] = [];
    for (const op of ops) {
        if (op.op === 'add') {
            const taken = widgets.some((widget) => widget.type === op.place || widget.id === op.place);
            if (taken || widgets.length >= 40) {
                refused.push({ op, why: taken ? 'already-on-home' : 'full' });
                continue;
            }
            widgets = [...widgets, { id: op.place, type: op.place }];
            boxed = [...boxed, { id: op.place, span: 6 }];
            if (canvas?.length) {
                const right = Math.max(...canvas.map((item) => item.x + item.w));
                const top = Math.min(...canvas.map((item) => item.y));
                canvas = [
                    ...canvas,
                    { id: op.place, x: right + CANVAS_GAP, y: top, w: 6 * CANVAS_COLUMN, h: CANVAS_HEIGHT },
                ];
            }
            applied.push(op);
            continue;
        }
        const byIdFirst = widgets.filter((widget) => widget.id === op.place);
        const matches = byIdFirst.length ? byIdFirst : widgets.filter((widget) => widget.type === op.place);
        if (matches.length !== 1) {
            refused.push(
                matches.length
                    ? { op, why: 'several', ids: matches.map((widget) => widget.id) }
                    : { op, why: 'not-on-home' },
            );
            continue;
        }
        const id = matches[0]!.id;
        const item = boxed.find((one) => one.id === id)!;
        const rest = boxed.filter((one) => one.id !== id);
        const others = canvas?.filter((one) => one.id !== id) ?? [];
        if (op.op === 'remove') {
            widgets = widgets.filter((widget) => widget.id !== id);
            canvas = canvas && others;
            boxed = rest;
        } else if (op.op === 'width') {
            boxed = boxed.map((one) => (one.id === id ? { ...one, span: op.columns, x: undefined } : one));
            canvas = canvas && canvas.map((one) => (one.id === id ? { ...one, w: op.columns * CANVAS_COLUMN } : one));
        } else {
            // To an end it takes the whole row, so it is plainly first (or last).
            const moved = { ...item, x: 0, span: HOME_COLUMNS };
            boxed = op.to === 'top' ? [moved, ...rest] : [...rest, moved];
            if (canvas && others.length) {
                canvas = canvas.map((one) =>
                    one.id === id
                        ? {
                              ...one,
                              x: Math.min(...others.map((o) => o.x)),
                              y:
                                  op.to === 'top'
                                      ? Math.min(...others.map((o) => o.y)) - one.h - CANVAS_GAP
                                      : Math.max(...others.map((o) => o.y + o.h)) + CANVAS_GAP,
                          }
                        : one,
                );
            }
        }
        applied.push(op);
    }
    // JSON round trip drops the columns set to undefined, which the schema would keep as keys.
    const next = homeLayoutSchema.parse(JSON.parse(JSON.stringify({ ...layout, widgets, boxed, canvas })));
    return { layout: next, applied, refused };
}
