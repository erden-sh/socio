import { z } from 'zod';

import { pushAside } from './collide.js';
import { HOME_COLUMNS, HOME_WIDGET_LIMIT, homeLayoutSchema, type HomeLayout } from './layout.js';
import { sameHome } from './rebase.js';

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
export type HomeOpRefusal = 'not-on-home' | 'already-on-home' | 'several' | 'full' | 'unchanged' | 'no-room';
export interface HomeArrangement {
    layout: HomeLayout;
    applied: HomeOp[];
    /** The ids the applied operations acted on, and those of them they moved. */
    touched: string[];
    moved: string[];
    refused: { op: HomeOp; why: HomeOpRefusal; ids?: string[] }[];
}

/** A canvas column, in px: what a width in columns comes to there. */
const CANVAS_COLUMN = 80;
const CANVAS_GAP = 20;
const CANVAS_HEIGHT = 240;
/** Whether a canvas coordinate is one a document may hold. */
const holds = (value: number) => Math.abs(value) <= 10_000;

const clean = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;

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
    const touched = new Set<string>();
    const moves = new Set<string>();
    const refused: HomeArrangement['refused'] = [];
    for (const op of ops) {
        if (op.op === 'add') {
            const taken = widgets.some((widget) => widget.type === op.place || widget.id === op.place);
            if (taken || widgets.length >= HOME_WIDGET_LIMIT) {
                refused.push({ op, why: taken ? 'already-on-home' : 'full' });
                continue;
            }
            // Beside everything on the canvas; refused rather than put on top of something.
            const beside = canvas?.length
                ? {
                      id: op.place,
                      x: Math.max(...canvas.map((item) => item.x + item.w)) + CANVAS_GAP,
                      y: Math.min(...canvas.map((item) => item.y)),
                      w: 6 * CANVAS_COLUMN,
                      h: CANVAS_HEIGHT,
                  }
                : undefined;
            if (beside && !holds(beside.x)) {
                refused.push({ op, why: 'no-room' });
                continue;
            }
            widgets = [...widgets, { id: op.place, type: op.place }];
            boxed = [...boxed, { id: op.place, span: 6 }];
            canvas = beside ? [...canvas!, beside] : canvas;
            applied.push(op);
            touched.add(op.place);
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
        // A block with no place kept on the canvas is drawn by the page wherever it packs, which
        // isn't known here: before a move there, each gets a place below the rest.
        const moving = op.op === 'move' && layout.mode === 'canvas' && !!canvas?.length;
        const filled: string[] = [];
        // What a refusal goes back to.
        const start = { boxed, canvas };
        if (moving) {
            const has = new Set(canvas!.map((one) => one.id));
            const unplaced = boxed.filter(
                (one) => one.id !== id && !has.has(one.id) && widgets.some((widget) => widget.id === one.id),
            );
            const x = Math.min(...canvas!.map((one) => one.x));
            let y = Math.max(...canvas!.map((one) => one.y + one.h)) + CANVAS_GAP;
            if (unplaced.length && !holds(y + (unplaced.length - 1) * (CANVAS_HEIGHT + CANVAS_GAP))) {
                refused.push({ op, why: 'no-room' });
                continue;
            }
            canvas = [
                ...canvas!,
                ...unplaced.map((one) => {
                    const at = { id: one.id, x, y, w: one.span * CANVAS_COLUMN, h: CANVAS_HEIGHT };
                    y += CANVAS_HEIGHT + CANVAS_GAP;
                    filled.push(one.id);
                    return at;
                }),
            ];
        }
        const item = boxed.find((one) => one.id === id)!;
        const rest = boxed.filter((one) => one.id !== id);
        const others = canvas?.filter((one) => one.id !== id) ?? [];
        const was = { boxed, canvas };
        const pushed: string[] = [];
        if (op.op === 'remove') {
            widgets = widgets.filter((widget) => widget.id !== id);
            canvas = canvas && others;
            boxed = rest;
        } else if (op.op === 'width') {
            boxed = boxed.map((one) => (one.id === id ? { ...one, span: op.columns, x: undefined } : one));
            canvas = canvas && canvas.map((one) => (one.id === id ? { ...one, w: op.columns * CANVAS_COLUMN } : one));
            const wide = canvas?.find((one) => one.id === id);
            if (wide) {
                const beside = canvas!.filter((one) => one.id !== id).map((one) => [one.id, one] as const);
                const aside = pushAside(beside, 'right', wide);
                if (!aside) {
                    ({ boxed, canvas } = start);
                    refused.push({ op, why: 'no-room' });
                    continue;
                }
                canvas = canvas!.map((one) => aside.get(one.id) ?? one);
                // Replayed with the change, so that a later tab doesn't put them back underneath.
                pushed.push(...aside.keys());
            }
        } else {
            // To an end it takes the whole row, so it is plainly first (or last).
            const moved = { ...item, x: 0, span: HOME_COLUMNS };
            boxed = op.to === 'top' ? [moved, ...rest] : [...rest, moved];
            const kept = canvas?.find((one) => one.id === id);
            const mine =
                kept ?? (moving ? { id, x: 0, y: 0, w: item.span * CANVAS_COLUMN, h: CANVAS_HEIGHT } : undefined);
            if (canvas && mine && others.length) {
                const y =
                    op.to === 'top'
                        ? Math.min(...others.map((o) => o.y)) - mine.h - CANVAS_GAP
                        : Math.max(...others.map((o) => o.y + o.h)) + CANVAS_GAP;
                if (!holds(y)) {
                    ({ boxed, canvas } = start);
                    refused.push({ op, why: 'no-room' });
                    continue;
                }
                const at = { ...mine, x: Math.min(...others.map((o) => o.x)), y };
                canvas = kept ? canvas.map((one) => (one.id === id ? at : one)) : [...canvas, at];
            }
        }
        if (op.op !== 'remove' && sameHome(clean(was), clean({ boxed, canvas }))) {
            ({ boxed, canvas } = start);
            refused.push({ op, why: 'unchanged' });
            continue;
        }
        applied.push(op);
        touched.add(id);
        // The places given out go with the change, so that a replay keeps them.
        for (const one of [...filled, ...pushed]) {
            touched.add(one);
        }
        if (op.op === 'move') {
            moves.add(id);
        }
    }
    // Nothing applied: the document as it was, not one with its places filled in.
    if (!applied.length) {
        return { layout, applied, touched: [], moved: [], refused };
    }
    // JSON round trip drops the columns set to undefined, which the schema would keep as keys.
    const next = homeLayoutSchema.parse(clean({ ...layout, widgets, boxed, canvas }));
    return { layout: next, applied, touched: [...touched], moved: [...moves], refused };
}
