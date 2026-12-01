import type { PanGestureActiveEvent } from 'react-native-gesture-handler';
import { ReduceMotion, type SharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { dragSlot, moveWorkspace } from '../shell/workspaces';
import { systemSpring } from '../ui/motion';

// The drawer's reorder drag on the UI thread (CB-590; src/shell/workspaces.ts):
// in the edit mode, a row's handle lifts it, the row follows the finger frame
// by frame and the others make room with the platform's spring, with no
// JavaScript in between; only the order a release lands on goes back to React
// (`onDrop`), which keeps it in the registry.
//
// The callbacks are worklets made here, in a plain function the React
// Compiler leaves alone, as the drawer's are (navigation/drawer-gesture.ts).
// drawer-panel.tsx names them one by one in `usePanGesture`, since the worklets
// plugin reads that object.

/** What every row of the edit mode shares, each a shared value the UI thread reads. */
export interface ReorderList {
    /** The ids in the order shown now: a drag changes it as the row passes the others. */
    readonly order: SharedValue<string[]>;
    /** The row being dragged, or null. */
    readonly dragging: SharedValue<string | null>;
    /** A slot's height in points: a row and the gap under it. */
    readonly slot: SharedValue<number>;
}

/** One row's place: its top in the list, in points. */
export interface ReorderRow {
    readonly id: string;
    readonly top: SharedValue<number>;
    /** Where its top was as the drag began. */
    readonly startTop: SharedValue<number>;
}

/** Moves `top` to slot `index` with the platform's spring, or at once with Reduce Motion on. */
export function settleRow(top: SharedValue<number>, target: number, os: string, reduceMotion: boolean): void {
    'worklet';
    top.set(
        reduceMotion
            ? target
            : withSpring(target, { ...systemSpring(os, 'spatial'), reduceMotion: ReduceMotion.System }),
    );
}

/** The pan's callbacks for one row's handle, every one a worklet. */
export function reorderPanCallbacks(input: {
    readonly list: ReorderList;
    readonly row: ReorderRow;
    readonly os: string;
    readonly reduceMotion: boolean;
    /** Told on the JavaScript thread as the row lifts (a tap of haptics, the list's scroll held). */
    readonly onLift: () => void;
    /** Told on the JavaScript thread the order a release lands on. */
    readonly onDrop: (ids: string[]) => void;
}) {
    const { list, row, os, reduceMotion, onLift, onDrop } = input;
    return {
        onActivate: () => {
            'worklet';
            list.dragging.set(row.id);
            const start = list.order.get().indexOf(row.id) * list.slot.get();
            row.startTop.set(start);
            row.top.set(start);
            scheduleOnRN(onLift);
        },
        onUpdate: (event: PanGestureActiveEvent) => {
            'worklet';
            const order = list.order.get();
            const slot = list.slot.get();
            const count = order.length;
            const lowest = Math.max(0, count - 1) * slot;
            row.top.set(Math.min(lowest, Math.max(0, row.startTop.get() + event.translationY)));
            const from = order.indexOf(row.id);
            const to = dragSlot(
                Math.round(row.startTop.get() / (slot > 0 ? slot : 1)),
                event.translationY,
                slot,
                count,
            );
            if (from !== -1 && to !== from) {
                list.order.set(moveWorkspace(order, from, to));
            }
        },
        onDeactivate: () => {
            'worklet';
            const order = list.order.get();
            settleRow(row.top, Math.max(0, order.indexOf(row.id)) * list.slot.get(), os, reduceMotion);
            list.dragging.set(null);
            scheduleOnRN(onDrop, order.slice());
        },
    };
}

/**
 * A row's reaction to the order and the slot's height: every row but the one
 * being dragged moves to its slot, with the spring while a drag passes it and
 * at once when the slot's height is first measured.
 */
export function reorderRowReaction(input: {
    readonly list: ReorderList;
    readonly row: ReorderRow;
    readonly os: string;
    readonly reduceMotion: boolean;
}) {
    const { list, row, os, reduceMotion } = input;
    return {
        prepare: () => {
            'worklet';
            return { index: list.order.get().indexOf(row.id), slot: list.slot.get() };
        },
        react: (now: { index: number; slot: number }, was: { index: number; slot: number } | null) => {
            'worklet';
            if (now.index === -1 || list.dragging.get() === row.id) {
                return;
            }
            const target = now.index * now.slot;
            if (was === null || was.slot !== now.slot) {
                row.top.set(target);
            } else if (was.index !== now.index) {
                settleRow(row.top, target, os, reduceMotion);
            }
        },
    };
}
