import { animate, motion, useMotionValue, useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';

import type { Rect } from './geometry';

import { cn } from '@/lib/utils';

export const SPRING = { type: 'spring', stiffness: 380, damping: 36, mass: 0.9 } as const;
/** When the page rearranges by itself (a socio, the gallery, undo): slow enough to follow with the eye. */
const SETTLE = { type: 'spring', stiffness: 190, damping: 27, mass: 1 } as const;

/**
 * A block at its rectangle. It springs there, except while the pointer has
 * it (`held`), when it is exactly under the pointer. Size is set as width
 * and height, not scaled, so text never stretches.
 */
export function Block({
    rect,
    held,
    natural,
    lifted,
    quick,
    editing,
    children,
    onMeasure,
    ...rest
}: {
    rect: Rect;
    held: boolean;
    /** Its height is its content's. */
    natural: boolean;
    lifted: boolean;
    /** A hand is on the page: make way briskly. */
    quick: boolean;
    /** It can be picked up: its text isn't selected by a press. */
    editing: boolean;
    children: ReactNode;
    onMeasure?: (height: number) => void;
} & Omit<HTMLAttributes<HTMLDivElement>, 'onDrag' | 'onDragStart' | 'onDragEnd' | 'onAnimationStart'>) {
    const reduced = useReducedMotion();
    const x = useMotionValue(rect.x);
    const y = useMotionValue(rect.y);
    const width = useMotionValue(rect.w);
    const height = useMotionValue(rect.h);
    // For a moment after the hand lets go, too.
    const quickly = useRef(quick);
    useEffect(() => {
        if (quick) {
            quickly.current = true;
            return undefined;
        }
        const timer = setTimeout(() => (quickly.current = false), 120);
        return () => clearTimeout(timer);
    }, [quick]);
    useLayoutEffect(() => {
        if (quick) {
            quickly.current = true;
        }
        const moves = [
            [x, rect.x],
            [y, rect.y],
            [width, rect.w],
            [height, rect.h],
        ] as const;
        const running = moves.map(([value, target]) => {
            if (held || reduced) {
                value.jump(target);
                return undefined;
            }
            return animate(value, target, quickly.current ? SPRING : SETTLE);
        });
        return () => running.forEach((animation) => animation?.stop());
    }, [rect.x, rect.y, rect.w, rect.h, held, quick, reduced, x, y, width, height]);

    const content = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const element = content.current;
        if (!natural || !element || !onMeasure) {
            return;
        }
        const observer = new ResizeObserver(() => onMeasure(element.offsetHeight));
        observer.observe(element);
        return () => observer.disconnect();
    }, [natural, onMeasure]);

    return (
        <motion.div
            {...rest}
            data-lifted={lifted || undefined}
            initial={reduced ? false : { opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: lifted && !reduced ? 1.02 : 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
            transition={SPRING}
            style={{
                position: 'absolute',
                left: 0,
                top: 0,
                x,
                y,
                width,
                height,
                willChange: held ? 'transform' : undefined,
            }}
            // In classes, so that hover and focus can raise a block over its neighbors.
            className={cn(
                'group/block @container rounded-xl',
                editing && 'cursor-grab select-none [-webkit-touch-callout:none]',
                lifted ? 'z-30' : 'z-[1] hover:z-10 focus-within:z-10',
            )}
        >
            <div ref={content} className={natural ? 'min-w-0' : 'h-full min-w-0'}>
                {children}
            </div>
        </motion.div>
    );
}
