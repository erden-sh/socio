import { Minus, Plus, Scan, GripVertical } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { pushAside } from '@socio/shared/home/collide';
import { HOME_STEP, HOME_WIDGET_LIMIT, type HomeLayout } from '@socio/shared/home/layout';

import { Block, SPRING } from './Block';
import { BlockBody, Grow, listHeight, LISTS, NATURAL, PLACES } from './blocks';
import { BlockToolbar, ResizeHandles, type Nudge } from './BlockTools';
import { asideFor, boxedDoc, canvasDoc, round } from './documents';
import { bounds, COLUMNS, GAP, pack, type Item, type Rect } from './geometry';
import { freeId, placements, without } from './model';
import { usePlaceText } from './place-text';
import { useCamera } from './use-camera';
import { useGesture, type NewBlock, type SurfaceNow } from './use-gesture';

import { cn } from '@/lib/utils';

export type { NewBlock };
export interface SurfaceHandle {
    /** A press on something in the gallery: a drag brings it onto Home, a click adds it at the end. */
    bring: (event: React.PointerEvent, block: NewBlock) => void;
    add: (block: NewBlock) => void;
}

/** One press of Taller or Shorter, within what a block may be there. */
const heightStep = (type: string, height: number, way: -1 | 1, canvas: boolean) =>
    Math.max(type === 'link' ? 72 : 136, Math.min(canvas ? 10_000 : 200 * HOME_STEP, height + way * 80));

export function Surface({
    doc,
    visible,
    totals,
    commit,
    stored,
    phone,
    onChooseShortcuts,
    showing,
    editing,
    ref,
}: {
    doc: HomeLayout;
    /** The widgets to draw, of those in the document: their types. */
    visible: ReadonlySet<string>;
    /** How many rows each list type has. */
    totals: Record<string, number>;
    /** Saves what changed from `from` to `next`. */
    commit: (
        next: HomeLayout,
        label: string,
        from: HomeLayout,
        touched: string[],
        moved?: string[],
        seen?: HomeLayout | null,
    ) => void;
    /** The stored layout now; null: the default. */
    stored: HomeLayout | null;
    phone: boolean;
    onChooseShortcuts: (id: string) => void;
    /** A socio's proposal on show: the canvas brings everything into view, so what moved is seen. */
    showing?: unknown;
    /** Blocks can be moved, stretched and removed. Without it they are only used. */
    editing: boolean;
    ref: Ref<SurfaceHandle>;
}) {
    const { t } = useTranslation(['shell.home']);
    const placeText = usePlaceText();
    const reduced = useReducedMotion();
    const canvas = doc.mode === 'canvas' && !phone;
    const view = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 700 });
    const [measured, setMeasured] = useState<Record<string, number>>({});
    const [selected, setSelected] = useState<string>();
    const [pending, setPending] = useState<HomeLayout>();
    const [said, setSaid] = useState('');

    useLayoutEffect(() => {
        const element = view.current!;
        const observer = new ResizeObserver(() =>
            setSize({ width: element.clientWidth, height: element.clientHeight }),
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    /** The document with what is being brought in from the gallery. */
    const shownDoc = pending ?? doc;
    // The boxed width: kept while on the canvas, which is wider.
    const boxedWidth = useRef(0);
    if (!canvas && size.width) {
        boxedWidth.current = size.width;
    }
    const width = boxedWidth.current || Math.min(size.width, 960);

    const byId = new Map(shownDoc.widgets.map((widget) => [widget.id, widget]));
    const placed = placements(shownDoc);
    const heightOf = (id: string, explicit?: number) => {
        const type = byId.get(id)!.type;
        if (NATURAL.has(type)) {
            return measured[id] ?? PLACES[type]!.h;
        }
        if (explicit) {
            return explicit * HOME_STEP;
        }
        if (LISTS.has(type)) {
            return listHeight(Math.max(1, Math.min(PLACES[type]!.rows!, totals[type] ?? 0)));
        }
        return PLACES[type]?.h ?? 200;
    };
    const items: Item[] = placed
        // What is being brought in isn't in the saved document yet, and is drawn all the same.
        .filter((item) => visible.has(byId.get(item.id)!.type) || !doc.widgets.some((w) => w.id === item.id))
        .map((item) => ({ id: item.id, x: item.x, span: item.span, h: heightOf(item.id, item.height) }));
    // Everything a gesture or the camera reads, fresh at each pointer move.
    const live = useRef<SurfaceNow>(undefined as never);

    const places = new Map(shownDoc.canvas?.map((item) => [item.id, item]));
    const resting = pack(items, width, phone);
    const rawRect = (id: string): Rect => {
        const at = places.get(id);
        const home = resting.rects.get(id)!;
        return at ? { x: at.x, y: at.y, w: at.w, h: NATURAL.has(byId.get(id)!.type) ? home.h : at.h } : home;
    };
    /** As it would be stored: what is drawn, pushed and saved are the same numbers. */
    const storedRect = (id: string): Rect => round(id, rawRect(id));
    const boxes = (but?: string) =>
        items
            // What is being brought in pushes; it is never pushed before it is there.
            .filter((item) => item.id !== but && doc.widgets.some((widget) => widget.id === item.id))
            .map((item) => [item.id, canvasRect(item.id)] as const);
    // Stored on top of each other (before, or by another tab): drawn apart, and saved with the next change.
    const separated = canvas
        ? pushAside<Rect>(
              items
                  .filter((item) => doc.widgets.some((widget) => widget.id === item.id))
                  .map((item) => [item.id, storedRect(item.id)] as const),
              'down',
          )
        : undefined;
    // Too large for all of them to fit apart: drawn as stored, and said below.
    const stuck = canvas && !separated;
    const apart = separated ?? new Map<string, Rect>();
    const canvasRect = (id: string): Rect => apart.get(id) ?? storedRect(id);
    const aside = (id: string, from: Rect, to: Rect) => asideFor(boxes(id), id, from, to);
    const materialized = () =>
        canvas ? canvasDoc(shownDoc, items, canvasRect) : boxedDoc(shownDoc, resting.order, phone);
    live.current = {
        items,
        resting,
        canvas,
        width,
        phone,
        shownDoc,
        canvasRect,
        apart: [...apart.keys()],
        aside,
        materialized,
        stored,
    };

    const { camX, camY, zoom, percent, grid, toWorld, fit, reveal, zoomAt, pan } = useCamera(view, {
        canvas,
        sized: size.width > 0,
        live,
    });

    const nameOf = (type: string) => placeText(type).title;
    const add = (block: NewBlock) => {
        // The gallery is still on its way out after Done.
        if (!editing) {
            return;
        }
        const now = live.current;
        const from = now.materialized();
        if (from.widgets.length >= HOME_WIDGET_LIMIT) {
            setSaid(t('shell.home:now.gallery.full'));
            return;
        }
        const id = freeId(from, block.type);
        const next = {
            ...from,
            widgets: [...from.widgets, { id, type: block.type, ...(block.config ? { config: block.config } : {}) }],
            boxed: [...placements(from), { id, span: PLACES[block.type]!.span }],
        };
        const label = t('shell.home:now.did.added', { name: nameOf(block.type) });
        setSaid(label);
        if (now.canvas) {
            const all = bounds(now.items.map((item) => now.canvasRect(item.id)));
            const w = PLACES[block.type]!.span * 80;
            // As it will be stored, so that what comes into view is where it ends up.
            const rect = round(id, { x: all.x + all.w + GAP, y: all.y, w, h: PLACES[block.type]!.h });
            // At the edge of what can be stored it lands on what is there, which makes way.
            const pushed = now.aside(id, rect, rect);
            if (!pushed) {
                setSaid(t('shell.home:now.no-room'));
                return;
            }
            const moved = [...[...pushed].map(([other, to]) => ({ id: other, rect: to })), { id, rect }];
            commit(canvasDoc(next, now.items, now.canvasRect, moved), label, from, [
                ...new Set([id, ...pushed.keys(), ...now.apart]),
            ]);
            // Beside everything else, which may be out of view.
            reveal(rect);
            return;
        }
        commit(next, label, from, [id]);
        setTimeout(
            () =>
                view.current
                    ?.querySelector(`[data-block="${id}"]`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
            250,
        );
    };

    const { gesture, press, active } = useGesture({
        view,
        live,
        toWorld,
        zoom,
        setPending,
        setSaid,
        setSelected,
        editing,
        handlers: {
            add,
            commit,
            label: (what, type) => {
                const name = nameOf(type);
                if (what === 'refused') {
                    return t('shell.home:now.no-room');
                }
                return what === 'added'
                    ? t('shell.home:now.did.added', { name })
                    : what === 'resized'
                      ? t('shell.home:now.did.resized', { name })
                      : t('shell.home:now.did.moved', { name });
            },
        },
    });
    useEffect(() => {
        if (!canvas || !showing) {
            return undefined;
        }
        const timer = setTimeout(fit, 250);
        return () => clearTimeout(timer);
    }, [canvas, showing, fit]);
    useImperativeHandle(ref, () => ({ bring: (event, block) => press(event, undefined, undefined, block), add }));

    // A finger has a block: the page folds into a stack of names, so the whole order is in reach.
    const folded = phone && gesture?.kind === 'drag';
    const boxed = gesture?.items && !canvas ? pack(gesture.items, width, phone) : resting;
    // While arranging, what would cover the block being held steps out of the way.
    useEffect(() => {
        document.body.toggleAttribute('data-home-gesture', !!gesture);
        return () => document.body.removeAttribute('data-home-gesture');
    }, [gesture]);
    const rectOf = (id: string) =>
        gesture?.id === id
            ? gesture.rect
            : canvas
              ? (gesture?.pushed?.get(id) ?? canvasRect(id))
              : boxed.rects.get(id)!;

    /** The block menu's way of doing everything by keyboard. */
    const nudge = (id: string, change: Nudge) => {
        const now = live.current;
        const from = now.materialized();
        const type = now.shownDoc.widgets.find((widget) => widget.id === id)!.type;
        const label = t('shell.home:now.did.changed', { name: placeText(type).title });
        if (now.canvas) {
            const at = now.canvasRect(id);
            const rect = {
                x: at.x + (change.x ?? 0),
                y: at.y + (change.y ?? 0),
                w: change.span ? change.span * 80 : at.w,
                h: change.rows
                    ? listHeight(change.rows)
                    : change.taller
                      ? heightStep(type, at.h, change.taller, true)
                      : at.h,
            };
            const pushed = now.aside(id, at, rect);
            if (!pushed) {
                setSaid(t('shell.home:now.no-room'));
                return;
            }
            const moved = [...[...pushed].map(([other, to]) => ({ id: other, rect: to })), { id, rect }];
            commit(canvasDoc(now.shownDoc, now.items, now.canvasRect, moved), label, from, [
                ...new Set([id, ...pushed.keys(), ...now.apart]),
            ]);
        } else {
            let order = [...now.resting.order];
            const index = order.findIndex((item) => item.id === id);
            const item = { ...order[index]! };
            item.span = change.span ?? item.span;
            item.x = Math.max(0, Math.min(COLUMNS - item.span, (item.x ?? 0) + (change.column ?? 0) * 3));
            item.h = change.rows
                ? listHeight(change.rows)
                : change.taller
                  ? heightStep(type, item.h, change.taller, false)
                  : item.h;
            order.splice(index, 1);
            let to = index + (change.order ?? 0);
            // A step that changes nothing on screen (the next one is in another column) goes one further.
            const place = (at: number) => {
                const next = [...order.slice(0, at), item, ...order.slice(at)];
                const rect = pack(next, now.width, now.phone).rects.get(id)!;
                return `${rect.x},${rect.y}`;
            };
            const here = now.resting.rects.get(id)!;
            while (change.order && to > 0 && to < order.length && place(to) === `${here.x},${here.y}`) {
                to += change.order;
            }
            order.splice(Math.max(0, Math.min(order.length, to)), 0, item);
            order = pack(order, now.width, now.phone).order;
            const resized = change.rows || change.taller ? { id, height: item.h / HOME_STEP } : undefined;
            const reordered = change.order || change.column ? [id] : [];
            commit(boxedDoc(now.shownDoc, order, now.phone, resized), label, from, [id], reordered);
        }
        setSaid(label);
    };
    const remove = (id: string) => {
        const now = live.current;
        const from = now.materialized();
        const label = t('shell.home:now.did.removed', {
            name: nameOf(now.shownDoc.widgets.find((w) => w.id === id)!.type),
        });
        commit(without(from, id), label, from, [id]);
        setSaid(label);
    };
    // The same function for a block at every render, so its content is left alone while others move.
    const nudgeNow = useRef(nudge);
    nudgeNow.current = nudge;
    const growers = useRef(new Map<string, (rows: number) => void>());
    const growFor = (id: string) => {
        const known = growers.current.get(id) ?? ((rows: number) => nudgeNow.current(id, { rows }));
        growers.current.set(id, known);
        return known;
    };

    const slot = gesture?.items && !canvas ? boxed.rects.get(gesture.id) : undefined;
    const extent = bounds([...boxed.rects.values()]);
    const pageHeight = Math.max(extent.y + extent.h, gesture && !canvas ? gesture.rect.y + gesture.rect.h : 0) + 8;

    return (
        <div
            ref={view}
            data-slot="home-surface"
            data-mode={canvas ? 'canvas' : 'boxed'}
            onPointerDown={pan}
            className={cn(
                'relative min-w-0',
                gesture?.fresh && !canvas && 'z-50',
                // The canvas is all of the room it is given, edge to edge.
                canvas && 'min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-muted/30',
            )}
            style={{
                height: canvas ? undefined : pageHeight,
                transition: reduced || gesture ? undefined : 'height 200ms',
            }}
        >
            {canvas && (
                <div
                    ref={grid}
                    aria-hidden
                    className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle,var(--border)_1.2px,transparent_1.2px)]"
                />
            )}
            <span role="status" className="sr-only">
                {said}
            </span>
            {stuck && (
                <p
                    role="alert"
                    className="absolute top-20 left-3 z-20 rounded-lg bg-popover px-3 py-1.5 text-sm shadow-md"
                >
                    {t('shell.home:now.stuck')}
                </p>
            )}
            <motion.div
                style={{ x: camX, y: camY, scale: zoom, transformOrigin: '0 0' }}
                className="absolute top-0 left-0"
            >
                {/* The empty place the held block would take. */}
                {slot && (
                    <motion.div
                        aria-hidden
                        data-slot="home-drop-slot"
                        className="absolute top-0 left-0 rounded-xl border-2 border-dashed border-primary/50 bg-primary/5"
                        initial={false}
                        animate={{ x: slot.x, y: slot.y, width: slot.w, height: slot.h }}
                        transition={reduced ? { duration: 0 } : SPRING}
                    />
                )}
                {gesture?.guides.map((guide) => (
                    <div
                        key={guide.axis}
                        aria-hidden
                        className="absolute z-40 bg-primary/60"
                        style={
                            guide.axis === 'x'
                                ? { left: guide.at, top: -2000, width: 1 / zoom.get(), height: 4000 }
                                : { top: guide.at, left: -2000, height: 1 / zoom.get(), width: 4000 }
                        }
                    />
                ))}
                <AnimatePresence initial={false}>
                    {size.width > 0 &&
                        items.map((item) => {
                            const widget = byId.get(item.id)!;
                            const type = widget.type;
                            const rect = rectOf(item.id);
                            const held = gesture?.id === item.id;
                            const natural = NATURAL.has(type);
                            const name = nameOf(type);
                            const resizing = held && gesture!.kind === 'resize';
                            const index = resting.order.findIndex((o) => o.id === item.id);
                            return (
                                <Block
                                    key={item.id}
                                    data-block={item.id}
                                    data-type={type}
                                    rect={rect}
                                    held={held}
                                    lifted={held && gesture!.kind === 'drag'}
                                    natural={natural && !folded}
                                    quick={!!gesture}
                                    onMeasure={(height) =>
                                        setMeasured((all) =>
                                            all[item.id] === height ? all : { ...all, [item.id]: height },
                                        )
                                    }
                                    onPointerDown={editing ? (event) => press(event, item.id) : undefined}
                                    onDragStartCapture={editing ? (event) => event.preventDefault() : undefined}
                                    editing={editing}
                                    onContextMenu={(event) => {
                                        // Holding a link outside Edit keeps the browser's own menu.
                                        if (
                                            active.current ||
                                            (editing && (event.nativeEvent as PointerEvent).pointerType === 'touch')
                                        ) {
                                            event.preventDefault();
                                        }
                                    }}
                                >
                                    {folded && (
                                        <div
                                            className={cn(
                                                'flex h-full items-center gap-2 rounded-xl border bg-card px-4 text-sm font-medium shadow-xs',
                                                held && 'shadow-2xl ring-2 ring-primary/40',
                                            )}
                                        >
                                            <GripVertical aria-hidden className="size-4 text-muted-foreground" />
                                            <span className="truncate">{name}</span>
                                        </div>
                                    )}
                                    {/* Kept in the page while folded: a touch that began on it keeps working. */}
                                    <div className={folded ? 'hidden' : 'h-full'}>
                                        <Grow.Provider value={editing ? growFor(item.id) : undefined}>
                                            <div
                                                className={cn(
                                                    'h-full rounded-xl ring-primary/40 transition-shadow',
                                                    editing && 'ring-1 group-hover/block:ring-2',
                                                    held && 'shadow-2xl ring-1',
                                                    selected === item.id && 'ring-2',
                                                    natural && type === 'shortcuts' && 'p-0.5',
                                                )}
                                            >
                                                <BlockBody
                                                    id={item.id}
                                                    type={type}
                                                    config={widget.config}
                                                    height={rect.h}
                                                    scroll={canvas}
                                                />
                                            </div>
                                        </Grow.Provider>
                                    </div>
                                    {editing && (
                                        <>
                                            <BlockToolbar
                                                type={type}
                                                name={name}
                                                selected={selected === item.id}
                                                hidden={folded}
                                                canvas={canvas}
                                                phone={phone}
                                                index={index}
                                                count={resting.order.length}
                                                onGrip={(event) => press(event, item.id, undefined, undefined, true)}
                                                onNudge={(change) => nudge(item.id, change)}
                                                onRemove={() => remove(item.id)}
                                                onChoose={
                                                    type === 'shortcuts' ? () => onChooseShortcuts(item.id) : undefined
                                                }
                                            />
                                            {!phone && (
                                                <ResizeHandles
                                                    type={type}
                                                    resizing={
                                                        resizing
                                                            ? {
                                                                  height: canvas
                                                                      ? rect.h
                                                                      : gesture!.items!.find((o) => o.id === item.id)!
                                                                            .h,
                                                                  width: rect.w,
                                                                  span: canvas
                                                                      ? undefined
                                                                      : gesture!.items!.find((o) => o.id === item.id)!
                                                                            .span,
                                                              }
                                                            : undefined
                                                    }
                                                    onStretch={(event, edge) => press(event, item.id, edge)}
                                                />
                                            )}
                                        </>
                                    )}
                                </Block>
                            );
                        })}
                </AnimatePresence>
            </motion.div>
            {canvas && (
                <div
                    data-nodrag
                    data-covers="bottom"
                    // Above the socio's box where the two would meet.
                    className={cn(
                        'absolute left-3 z-20 flex items-center gap-1 rounded-full border bg-popover p-1 text-sm shadow-md',
                        editing ? 'bottom-20 2xl:bottom-3' : 'bottom-3',
                    )}
                >
                    <button
                        data-slot="home-control"
                        type="button"
                        aria-label={t('shell.home:now.canvas.zoom-out')}
                        className="rounded-full p-1.5 hover:bg-accent"
                        onClick={() => zoomAt(0.8, size.width / 2, size.height / 2)}
                    >
                        <Minus className="size-4" />
                    </button>
                    <span className="w-11 text-center text-xs tabular-nums">
                        {t('shell.home:now.canvas.percent', { percent })}
                    </span>
                    <button
                        data-slot="home-control"
                        type="button"
                        aria-label={t('shell.home:now.canvas.zoom-in')}
                        className="rounded-full p-1.5 hover:bg-accent"
                        onClick={() => zoomAt(1.25, size.width / 2, size.height / 2)}
                    >
                        <Plus className="size-4" />
                    </button>
                    <button
                        data-slot="home-control"
                        type="button"
                        className="flex items-center gap-1 rounded-full px-2 py-1 hover:bg-accent"
                        onClick={fit}
                    >
                        <Scan className="size-4" /> {t('shell.home:now.canvas.fit')}
                    </button>
                </div>
            )}
        </div>
    );
}
