import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { clearance } from './clearance';
import { bounds, fitCamera, openView, ZOOM, type Item, type Rect } from './geometry';
import { scrollerOf } from './scroller';

/** The camera over the blocks: still on the page, pannable and zoomable on the canvas. */
export function useCamera(
    view: RefObject<HTMLDivElement | null>,
    {
        canvas,
        sized,
        live,
    }: {
        canvas: boolean;
        sized: boolean;
        live: RefObject<{ items: Item[]; canvasRect: (id: string) => Rect }>;
    },
) {
    const reduced = useReducedMotion();
    const camX = useMotionValue(0);
    const camY = useMotionValue(0);
    const zoom = useMotionValue(1);
    const [percent, setPercent] = useState(100);
    useMotionValueEvent(zoom, 'change', (value) => setPercent(Math.round(value * 100)));
    const grid = useRef<HTMLDivElement>(null);
    const paint = useCallback(() => {
        if (grid.current) {
            // Far out, every other dot, or they run together.
            const step = 24 * zoom.get() * (zoom.get() < 0.5 ? 2 : 1);
            grid.current.style.backgroundSize = `${step}px ${step}px`;
            grid.current.style.backgroundPosition = `${camX.get()}px ${camY.get()}px`;
        }
    }, [camX, camY, zoom]);
    useMotionValueEvent(camX, 'change', paint);
    useMotionValueEvent(camY, 'change', paint);
    useMotionValueEvent(zoom, 'change', paint);
    const fly = useCallback(
        (x: number, y: number, z: number) => {
            for (const [value, target] of [
                [camX, x],
                [camY, y],
                [zoom, z],
            ] as const) {
                if (reduced) {
                    value.jump(target);
                } else {
                    animate(value, target, { type: 'spring', stiffness: 130, damping: 24 });
                }
            }
        },
        [camX, camY, zoom, reduced],
    );

    const toWorld = (clientX: number, clientY: number) => {
        const box = view.current!.getBoundingClientRect();
        return { x: (clientX - box.left - camX.get()) / zoom.get(), y: (clientY - box.top - camY.get()) / zoom.get() };
    };

    // Fit everything on the canvas, with room around it.
    const fit = useCallback(() => {
        const now = live.current;
        const all = bounds(now.items.map((item) => now.canvasRect(item.id)));
        const box = view.current!;
        const to = fitCamera(all, box.clientWidth, box.clientHeight, clearance(box));
        fly(to.x, to.y, to.z);
    }, [fly, live, view]);
    /** Brings one rect to the middle of the view, at the zoom it has, or smaller if it needs that. */
    const reveal = useCallback(
        (rect: Rect) => {
            const box = view.current!;
            const clear = clearance(box);
            const open = openView(box.clientWidth, box.clientHeight, clear);
            const z = Math.min(zoom.get(), fitCamera(rect, box.clientWidth, box.clientHeight, clear).z);
            fly(open.x + open.w / 2 - (rect.x + rect.w / 2) * z, open.y + open.h / 2 - (rect.y + rect.h / 2) * z, z);
        },
        [fly, view, zoom],
    );
    const zoomAt = useCallback(
        (factor: number, px: number, py: number) => {
            const z = Math.max(ZOOM.least, Math.min(ZOOM.most, zoom.get() * factor));
            const ratio = z / zoom.get();
            camX.jump(px - (px - camX.get()) * ratio);
            camY.jump(py - (py - camY.get()) * ratio);
            zoom.jump(z);
        },
        [camX, camY, zoom],
    );

    // Into the canvas and out: the same blocks, so they travel to their places.
    const was = useRef(false);
    const leftEdge = useRef<number | undefined>(undefined);
    useLayoutEffect(() => {
        const element = view.current!;
        if (!canvas) {
            leftEdge.current = element.getBoundingClientRect().left;
        }
    });
    useLayoutEffect(() => {
        const element = view.current!;
        if (!sized || was.current === canvas) {
            return undefined;
        }
        was.current = canvas;
        scrollerOf(element).scrollTo({ top: 0 });
        if (!canvas) {
            fly(0, 0, 1);
            return undefined;
        }
        // Wider than the page: start where the blocks were, then pull back.
        if (leftEdge.current !== undefined) {
            camX.jump(leftEdge.current - element.getBoundingClientRect().left);
        }
        paint();
        return undefined;
    }, [canvas, sized, camX, fly, paint, view]);
    useEffect(() => {
        if (!canvas || !sized) {
            return undefined;
        }
        const timer = setTimeout(fit, 220);
        return () => clearTimeout(timer);
    }, [canvas, sized, fit]);

    // The wheel zooms toward the pointer; over a block that scrolls, it scrolls the block.
    useEffect(() => {
        const element = view.current!;
        if (!canvas) {
            return;
        }
        const wheel = (e: WheelEvent) => {
            const list = (e.target as HTMLElement).closest<HTMLElement>('[data-scroll]');
            if (list && list.scrollHeight > list.clientHeight) {
                const end =
                    e.deltaY > 0 ? list.scrollTop + list.clientHeight >= list.scrollHeight - 1 : list.scrollTop <= 0;
                if (end) {
                    e.preventDefault();
                }
                return;
            }
            e.preventDefault();
            const box = element.getBoundingClientRect();
            zoomAt(Math.exp(-e.deltaY * 0.0016), e.clientX - box.left, e.clientY - box.top);
        };
        element.addEventListener('wheel', wheel, { passive: false });
        return () => element.removeEventListener('wheel', wheel);
    }, [canvas, zoomAt, view]);

    /** Ends the pan in hand, if any. */
    const stopPan = useRef<() => void>(undefined);
    useEffect(() => () => stopPan.current?.(), [canvas]);
    const pan = (event: React.PointerEvent) => {
        if (!canvas || event.button !== 0 || (event.target as HTMLElement).closest('[data-block], [data-nodrag]')) {
            return;
        }
        // A drag across the canvas moves it: it selects no text.
        event.preventDefault();
        stopPan.current?.();
        const from = { x: event.clientX - camX.get(), y: event.clientY - camY.get() };
        // Only the pointer that began it moves or ends it.
        const move = (e: PointerEvent) => {
            if (e.pointerId === event.pointerId) {
                camX.jump(e.clientX - from.x);
                camY.jump(e.clientY - from.y);
            }
        };
        const end = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            document.body.style.cursor = '';
            stopPan.current = undefined;
        };
        const up = (e: PointerEvent) => {
            if (e.pointerId === event.pointerId) {
                end();
            }
        };
        stopPan.current = end;
        document.body.style.cursor = 'grabbing';
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    return { reveal, camX, camY, zoom, percent, grid, toWorld, fit, zoomAt, pan };
}
