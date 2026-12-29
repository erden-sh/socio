import { useEffect, useRef, useState, type RefObject } from 'react';

import { HOME_STEP, HOME_WIDGET_LIMIT, type HomeLayout, type HomeWidgetType } from '@socio/shared/home/layout';

import { LISTS, listHeight, NATURAL, PLACES, ROW, rowsFit } from './blocks';
import { boxedDoc, canvasDoc } from './documents';
import {
    COLUMNS,
    columnWidth,
    GAP,
    pack,
    placeDragged,
    snap,
    type Guide,
    type Item,
    type Packed,
    type Rect,
} from './geometry';
import { freeId, placements } from './model';
import { scrollerOf } from './scroller';

export interface NewBlock {
    type: HomeWidgetType;
    config?: Record<string, unknown>;
}
export type Edge = 'e' | 's' | 'se' | 'w' | 'sw';
export interface Gesture {
    kind: 'drag' | 'resize';
    id: string;
    /** Where the pointer has it now. */
    rect: Rect;
    /** Boxed: the order the others make way for. */
    items?: Item[];
    guides: Guide[];
    /** It came from the gallery and isn't on Home yet. */
    fresh?: boolean;
    /** Canvas: where the blocks under it have moved aside to. */
    pushed?: Map<string, Rect>;
}

/** Everything a running gesture reads, fresh at each pointer move. */
export interface SurfaceNow {
    items: Item[];
    resting: Packed;
    canvas: boolean;
    width: number;
    phone: boolean;
    shownDoc: HomeLayout;
    canvasRect: (id: string) => Rect;
    /** The blocks drawn elsewhere than stored, because they lay on another. */
    apart: readonly string[];
    /** The blocks that move aside for one going from `from` to `to`. */
    /** Undefined: there is no room for that. */
    aside: (id: string, from: Rect, to: Rect) => Map<string, Rect> | undefined;
    /** The document with every place spelled out as it is drawn: what a change starts from. */
    materialized: () => HomeLayout;
    /** The stored layout now; null: the default. */
    stored: HomeLayout | null;
}

const HOLD_MS = 380;
const DWELL_MS = 90;
export const FOLDED = 60;
/** The tallest a boxed block can be stored. */
const TALLEST = 200 * HOME_STEP;
/** The least a block can be, in px. */
const minHeight = (type: string) => (LISTS.has(type) ? listHeight(1) : type === 'link' ? 72 : 136);

/** By the gallery's rectangle: what is under the pointer is the block being held. */
function overGalleryAt(x: number, y: number) {
    const box = document.querySelector('[data-gallery]')?.getBoundingClientRect();
    return !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

export function useGesture({
    view,
    live,
    toWorld,
    zoom,
    setPending,
    setSaid,
    setSelected,
    editing,
    handlers,
}: {
    view: RefObject<HTMLDivElement | null>;
    live: RefObject<SurfaceNow>;
    toWorld: (clientX: number, clientY: number) => { x: number; y: number };
    zoom: { get: () => number };
    setPending: (layout: HomeLayout | undefined) => void;
    setSaid: (words: string) => void;
    setSelected: (id: string | undefined) => void;
    /** Off: a press moves nothing. */
    editing: boolean;
    handlers: {
        add: (block: NewBlock) => void;
        commit: (
            next: HomeLayout,
            label: string,
            from: HomeLayout,
            touched: string[],
            moved?: string[],
            /** The stored layout `next` was built on, when that may no longer be the current one. */
            seen?: HomeLayout | null,
        ) => void;
        label: (what: 'added' | 'resized' | 'moved' | 'refused', type: string) => string;
    };
}) {
    const [gesture, setGesture] = useState<Gesture>();
    const active = useRef(false);
    const run = useRef<() => void>(undefined);
    // Done, or another reason to stop editing, puts down what is in hand.
    useEffect(() => {
        if (!editing) {
            run.current?.();
            setSelected(undefined);
        }
    }, [editing, setSelected]);
    /** Stops swallowing the click that follows a release, if that is still on. */
    const unswallow = useRef<() => void>(undefined);
    useEffect(
        () => () => {
            run.current?.();
            unswallow.current?.();
        },
        [],
    );

    /**
     * One gesture, from the press to the release: a drag or a stretch, of a
     * block on Home or of one coming from the gallery. A mouse starts after a
     * few pixels; a finger after holding still, so the page still scrolls.
     */
    const press = (
        event: React.PointerEvent,
        id: string | undefined,
        edge?: Edge,
        incoming?: NewBlock,
        /** By the block's grip, which sits where content is never dragged from. */
        grip?: boolean,
    ) => {
        if (!editing || event.button !== 0 || active.current) {
            return;
        }
        const target = event.target as HTMLElement;
        if (!edge && !incoming && !grip && target.closest('textarea, input, select, [data-nodrag]')) {
            return;
        }
        run.current?.();
        const touch = event.pointerType === 'touch';
        // A touch keeps talking to the element it began on, even once that is
        // gone from the page: the scroll is stopped there.
        const keep = (e: Event) => {
            if (active.current) {
                e.preventDefault();
            }
        };
        if (touch) {
            target.addEventListener('touchmove', keep, { passive: false });
        }
        const origin = { x: event.clientX, y: event.clientY };
        let last = origin;
        let session: ReturnType<typeof begin>;
        let frame = 0;
        /** Cleaned up: a frame or timer already running schedules nothing more. */
        let over = false;
        /** The pointer has gone somewhere since the block was picked up: until then nothing changes places. */
        let travelled = false;
        /** Where it was picked up: what a finger drifted while holding is no movement. */
        let picked = origin;

        function begin() {
            const now = live.current;
            let base = now.shownDoc;
            const from = now.materialized();
            // Kept until the release: what changes meanwhile is merged, not overwritten.
            const seen = now.stored;
            // What is in hand is measured on this layout: the other mode can't finish it.
            const canvas = now.canvas;
            let blockId = id!;
            let start: Rect;
            let others = now.resting.order;
            // Removed elsewhere while it was held, or no room for one more.
            if (incoming ? base.widgets.length >= HOME_WIDGET_LIMIT : !now.resting.rects.has(blockId)) {
                return undefined;
            }
            if (incoming) {
                blockId = freeId(base, incoming.type);
                const span = PLACES[incoming.type]!.span;
                base = {
                    ...base,
                    widgets: [
                        ...base.widgets,
                        { id: blockId, type: incoming.type, ...(incoming.config ? { config: incoming.config } : {}) },
                    ],
                    boxed: [...placements(base), { id: blockId, span }],
                };
                setPending(base);
                const h = PLACES[incoming.type]!.h;
                const w = span * columnWidth(now.width) + (span - 1) * GAP;
                const world = toWorld(origin.x, origin.y);
                start = { x: world.x - w / 2, y: world.y - 20, w: now.phone ? now.width : w, h };
            } else {
                start = now.canvas ? now.canvasRect(blockId) : now.resting.rects.get(blockId)!;
            }
            const type = base.widgets.find((widget) => widget.id === blockId)!.type;
            const item: Item = {
                ...(others.find((o) => o.id === blockId) ?? {
                    id: blockId,
                    span: PLACES[type]!.span,
                    h: PLACES[type]!.h,
                }),
            };
            // On a phone's page the stack folds, so that the whole order is in reach.
            if (now.phone && !now.canvas && !edge && !incoming) {
                const under = toWorld(origin.x, origin.y);
                others = others.map((o) => ({ ...o, h: FOLDED }));
                item.h = FOLDED;
                start = { ...start, y: under.y - FOLDED / 2, h: FOLDED };
            }
            active.current = true;
            document.body.style.userSelect = 'none';
            document.body.style.cursor = edge
                ? `${edge === 'e' || edge === 'w' ? 'ew' : edge === 's' ? 'ns' : edge === 'sw' ? 'nesw' : 'nwse'}-resize`
                : 'grabbing';
            const world = toWorld(origin.x, origin.y);
            return {
                base,
                from,
                seen,
                canvas,
                id: blockId,
                type,
                item,
                start,
                grab: { x: world.x - start.x, y: world.y - start.y },
                world,
                others: others.filter((o) => o.id !== blockId),
                /** Everything, as it stood when picked up. */
                all: others,
                /** A phone's folded stack is elsewhere than the finger: how far, once it moves. */
                folded: item.h === FOLDED,
                shift: undefined as number | undefined,
                index: undefined as number | undefined,
                wanted: { key: '', since: 0 },
                dwell: 0,
                gesture: undefined as Gesture | undefined,
                snapped: { span: item.span, x: item.x ?? 0, h: start.h },
            };
        }

        const update = () => {
            const s = session!;
            const now = live.current;
            // Another tab's removals reach a gesture in hand: its own block ends it.
            if (now.canvas !== s.canvas || (!incoming && !now.resting.rects.has(s.id))) {
                cancel();
                return;
            }
            s.others = s.others.filter((o) => now.resting.rects.has(o.id));
            const world = toWorld(last.x, last.y);
            if (!edge) {
                const free = { ...s.start, x: world.x - s.grab.x, y: world.y - s.grab.y };
                const overGallery = incoming && overGalleryAt(last.x, last.y);
                if (overGallery) {
                    // Still being chosen: Home doesn't move for it until it is over Home.
                    s.gesture = { kind: 'drag', id: s.id, rect: free, guides: [], fresh: true };
                } else if (now.canvas) {
                    const rest = now.items.filter((o) => o.id !== s.id).map((o) => now.canvasRect(o.id));
                    const at = snap(free, rest, 9 / zoom.get());
                    s.gesture = {
                        kind: 'drag',
                        id: s.id,
                        rect: { ...free, x: at.x, y: at.y },
                        guides: at.guides,
                        fresh: !!incoming,
                        pushed: now.aside(s.id, s.start, { ...free, x: at.x, y: at.y }),
                    };
                } else if (!travelled && !incoming) {
                    // Folding moved the others under a still finger; that is no choice of place.
                    s.gesture = { kind: 'drag', id: s.id, rect: free, items: s.all, guides: [] };
                } else {
                    if (s.folded && s.shift === undefined) {
                        // Measured from the first movement, once the folded page has settled: the
                        // block starts from its own place in the stack.
                        // As of the pickup, so that all of the movement since counts.
                        const lifted = toWorld(picked.x, picked.y).y - s.grab.y;
                        s.shift = lifted - pack(s.all, now.width, now.phone).rects.get(s.id)!.y;
                    }
                    const inStack = { ...free, y: free.y - (s.shift ?? 0) };
                    const spot = placeDragged(s.others, s.item, inStack, now.width, now.phone, s.index);
                    const key = spot.items.map((o) => `${o.id}:${o.x}`).join();
                    if (key !== s.wanted.key) {
                        s.wanted = { key, since: performance.now() };
                        clearTimeout(s.dwell);
                        s.dwell = window.setTimeout(update, DWELL_MS + 5);
                    }
                    // Until the hand has stayed on a new place a moment, the others stay put.
                    const settled = !s.gesture?.items || performance.now() - s.wanted.since >= DWELL_MS;
                    if (settled) {
                        s.index = spot.index;
                    }
                    const items = settled ? spot.items : s.gesture!.items;
                    s.gesture = { kind: 'drag', id: s.id, rect: free, items, guides: [], fresh: !!incoming };
                }
            } else {
                const dx = world.x - s.world.x;
                const dy = world.y - s.world.y;
                const column = columnWidth(now.width);
                const col = s.item.x ?? 0;
                const east = edge === 'e' || edge === 'se';
                const west = edge === 'w' || edge === 'sw';
                const south = edge === 's' || edge === 'se' || edge === 'sw';
                // Never narrower or lower than it is just because it is already past the limit.
                const widest = now.canvas
                    ? Math.max(2000, s.start.w)
                    : east
                      ? now.width - s.start.x
                      : s.start.x + s.start.w;
                const least = now.canvas ? 220 : 3 * column + 2 * GAP;
                // A stretch changes only the sides it has hold of.
                const w = east || west ? Math.max(least, Math.min(widest, s.start.w + (east ? dx : -dx))) : s.start.w;
                const most = now.canvas ? 10_000 : TALLEST;
                const h =
                    south && !NATURAL.has(s.type)
                        ? Math.max(minHeight(s.type), Math.min(Math.max(most, s.start.h), s.start.h + dy))
                        : s.start.h;
                const rect = { x: west ? s.start.x + s.start.w - w : s.start.x, y: s.start.y, w, h };
                const span = Math.max(3, Math.min(COLUMNS, Math.round((w + GAP) / (column + GAP))));
                const rows = Math.min(20, rowsFit(h + ROW / 2));
                const tall = !south
                    ? s.item.h
                    : LISTS.has(s.type)
                      ? listHeight(rows)
                      : Math.round(h / HOME_STEP) * HOME_STEP;
                // Only a side handle changes the columns: a narrow block stretched down stays narrow.
                s.snapped =
                    east || west
                        ? {
                              span: west ? Math.min(span, col + s.item.span) : Math.min(span, COLUMNS - col),
                              x: west ? Math.max(0, col + s.item.span - span) : col,
                              h: tall,
                          }
                        : { span: s.item.span, x: col, h: tall };
                const item = { id: s.id, x: s.snapped.x, span: s.snapped.span, h: tall };
                // What was above stays above; the rest makes room below.
                const above = s.others.filter((o) => now.resting.rects.get(o.id)!.y < s.start.y);
                const below = s.others.filter((o) => now.resting.rects.get(o.id)!.y >= s.start.y);
                s.gesture = {
                    kind: 'resize',
                    id: s.id,
                    rect,
                    items: [...above, item, ...below],
                    guides: [],
                    pushed: now.canvas ? now.aside(s.id, s.start, rect) : undefined,
                };
            }
            setGesture(s.gesture);
        };

        // Near the top or bottom of the window the page scrolls on.
        const scroll = () => {
            if (session && !live.current.canvas) {
                const speed =
                    last.y < 90
                        ? -(90 - last.y) / 5
                        : last.y > window.innerHeight - 90
                          ? (last.y - window.innerHeight + 90) / 5
                          : 0;
                const scroller = scrollerOf(view.current!);
                const before = scroller.scrollTop;
                if (speed && !edge) {
                    scroller.scrollBy(0, speed);
                    if (scroller.scrollTop !== before) {
                        update();
                    }
                }
            }
            if (!over) {
                frame = requestAnimationFrame(scroll);
            }
        };

        const start = () => {
            if (hold) {
                picked = last;
                travelled = false;
            }
            session = begin();
            clearTimeout(hold);
            if (!session) {
                cancel();
                return;
            }
            if (touch) {
                navigator.vibrate?.(8);
                setSelected(session.id);
            }
            update();
            if (!over) {
                frame = requestAnimationFrame(scroll);
            }
        };
        const hold = touch && !edge && !incoming ? window.setTimeout(start, HOLD_MS) : 0;

        const move = (e: PointerEvent) => {
            if (e.pointerId !== event.pointerId) {
                return;
            }
            last = { x: e.clientX, y: e.clientY };
            const far = Math.hypot(last.x - origin.x, last.y - origin.y);
            travelled ||= Math.hypot(last.x - picked.x, last.y - picked.y) > 4;
            if (session) {
                update();
            } else if (hold) {
                if (far > 10) {
                    cleanup();
                }
            } else if (far > 4) {
                start();
            }
        };
        const cleanup = () => {
            over = true;
            clearTimeout(hold);
            clearTimeout(session?.dwell);
            target.removeEventListener('touchmove', keep);
            cancelAnimationFrame(frame);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', lost);
            window.removeEventListener('keydown', escape);
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
            run.current = undefined;
            // After the click that follows the release.
            setTimeout(() => {
                active.current = false;
            });
        };
        const cancel = () => {
            cleanup();
            setGesture(undefined);
            setPending(undefined);
        };
        // Only the pointer that began it releases or loses it.
        const lost = (e: PointerEvent) => {
            if (e.pointerId === event.pointerId) {
                cancel();
            }
        };
        const escape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                cancel();
            }
        };
        const up = (e: PointerEvent) => {
            if (e.pointerId !== event.pointerId) {
                return;
            }
            const s = session;
            cleanup();
            if (!s?.gesture) {
                if (incoming) {
                    handlers.add(incoming);
                }
                return;
            }
            // The release must not open whatever was under the pointer.
            const swallow = (e: Event) => {
                e.preventDefault();
                e.stopPropagation();
            };
            unswallow.current?.();
            window.addEventListener('click', swallow, { capture: true, once: true });
            const stop = () => {
                clearTimeout(expiry);
                window.removeEventListener('click', swallow, { capture: true });
            };
            const expiry = window.setTimeout(stop, 50);
            unswallow.current = stop;
            const g = s.gesture;
            setGesture(undefined);
            setPending(undefined);
            // The mode changed since the last move: nothing to put down.
            if (live.current.canvas !== s.canvas) {
                return;
            }
            // Held and let go without moving: nothing was asked for.
            const over = overGalleryAt(last.x, last.y);
            if ((!travelled && !incoming) || (incoming && over)) {
                return;
            }
            const label = handlers.label(incoming ? 'added' : edge ? 'resized' : 'moved', s.type);
            const now = live.current;
            if (now.canvas) {
                const rect = { ...g.rect };
                if (edge?.startsWith('s') && LISTS.has(s.type)) {
                    rect.h = listHeight(Math.min(20, rowsFit(rect.h + ROW / 2)));
                }
                const pushed = now.aside(s.id, s.start, rect);
                // Nowhere for what is there to go: it stays as it was.
                if (!pushed) {
                    setSaid(handlers.label('refused', s.type));
                    return;
                }
                handlers.commit(
                    canvasDoc(s.base, now.items, now.canvasRect, [
                        ...[...pushed].map(([id, at]) => ({ id, rect: at })),
                        { id: s.id, rect },
                    ]),
                    label,
                    s.from,
                    [...new Set([s.id, ...pushed.keys(), ...now.apart])],
                    // A place on the canvas says nothing about the order on the page.
                    [],
                    s.seen,
                );
            } else {
                const order = pack(g.items!, now.width, now.phone).order;
                const tall = edge && !NATURAL.has(s.type) && edge !== 'e' && edge !== 'w';
                handlers.commit(
                    boxedDoc(
                        s.base,
                        order,
                        now.phone,
                        tall ? { id: s.id, height: s.snapped.h / HOME_STEP } : undefined,
                    ),
                    label,
                    s.from,
                    [s.id],
                    // A stretch is no move: it never undoes one made elsewhere.
                    edge ? [] : [s.id],
                    s.seen,
                );
                if (now.phone) {
                    // The page unfolds again: stay with what was just put down.
                    setTimeout(
                        () =>
                            view.current
                                ?.querySelector(`[data-block="${s.id}"]`)
                                ?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
                        260,
                    );
                }
            }
            setSaid(label);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', lost);
        window.addEventListener('keydown', escape);
        run.current = cancel;
        if (edge) {
            event.preventDefault();
            event.stopPropagation();
            start();
        }
    };

    // Once a finger has a block, the page no longer scrolls under it. The
    // listener is there from the start, or the browser takes the gesture.
    useEffect(() => {
        const stop = (e: TouchEvent) => {
            if (active.current) {
                e.preventDefault();
            }
        };
        const element = view.current!;
        element.addEventListener('touchmove', stop, { passive: false });
        document.addEventListener('touchmove', stop, { passive: false });
        return () => {
            element.removeEventListener('touchmove', stop);
            document.removeEventListener('touchmove', stop);
        };
    }, [view]);

    useEffect(() => {
        const away = (e: PointerEvent) => {
            if (!(e.target as HTMLElement).closest('[data-block], [role="menu"]')) {
                setSelected(undefined);
            }
        };
        window.addEventListener('pointerdown', away);
        return () => window.removeEventListener('pointerdown', away);
    }, [setSelected]);

    return { gesture, press, active };
}
