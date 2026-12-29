import { useCallback, useEffect, useReducer, useState } from 'react';

import { HOME_ADDABLE } from '@socio/shared/home/arrange';
import {
    defaultHomeLayout,
    HOME_LAYOUT_VERSION,
    type HomeLayout,
    type StoredHomeLayout,
} from '@socio/shared/home/layout';
import { rebaseHome, sameHome, type HomeChange } from '@socio/shared/home/rebase';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import { api } from '../../../lib/api';
import { ownerEpoch } from '../../owner';

import { LayoutStore } from './store';

/** A saved document as this version draws it: its own, or the default. */
export function drawnLayout(stored: HomeLayout | null | undefined): HomeLayout {
    return stored &&
        Array.isArray(stored.widgets) &&
        Array.isArray(stored.boxed) &&
        (stored.version as number) <= HOME_LAYOUT_VERSION
        ? stored
        : defaultHomeLayout();
}

/** Every widget has a boxed place, in order. */
export function placements(layout: HomeLayout): HomeLayout['boxed'] {
    const known = new Set(layout.boxed.map((item) => item.id));
    return [...layout.boxed, ...layout.widgets.filter((w) => !known.has(w.id)).map((w) => ({ id: w.id, span: 6 }))];
}

export function without(layout: HomeLayout, id: string): HomeLayout {
    const others = <T extends { id: string }>(list: T[]) => list.filter((item) => item.id !== id);
    return {
        ...layout,
        widgets: others(layout.widgets),
        boxed: others(layout.boxed),
        canvas: layout.canvas && others(layout.canvas),
    };
}

/**
 * A new widget's id. A place there is one of goes by its name, so two tabs
 * adding it add the same; a thing (a page, a link) gets one of its own.
 */
export function freeId(layout: HomeLayout, type: string) {
    const taken = new Set(layout.widgets.map((widget) => widget.id));
    if ((HOME_ADDABLE as readonly string[]).includes(type) && !taken.has(type)) {
        return type;
    }
    let id: string;
    do {
        id = `${type}-${Math.random().toString(36).slice(2, 8)}`;
    } while (taken.has(id));
    return id;
}

/** What the last change was, to take it back. */
interface Undo {
    label: string;
    change: HomeChange;
    /** The stored document before it: null is the default, which stays live. */
    stored: HomeLayout | null;
}

/**
 * The document being drawn. Every finished gesture saves it and can be
 * undone (`LayoutStore`).
 */
export function useLayoutDoc(stored: StoredHomeLayout | undefined, onSettled: () => void) {
    const [, redraw] = useReducer((n: number) => n + 1, 0);
    const [undo, setUndo] = useState<Undo>();
    const [store] = useState(
        () =>
            new LayoutStore(
                stored,
                {
                    save: (expectedRevision, layout) =>
                        api<StoredHomeLayout>('/home/layout', 'PUT', { expectedRevision, layout }),
                    read: async () => (await api<UserPreferences>('/preferences')).home,
                    settled: onSettled,
                    epoch: ownerEpoch,
                },
                redraw,
            ),
    );
    useEffect(() => store.adopt(stored), [store, stored]);

    const layout = store.layout;
    const doc = drawnLayout(layout);

    /** Saves what changed from `from` (the page as it was) to `next`; null: the default. */
    const commit = (
        next: HomeLayout | null,
        label: string,
        from: HomeLayout | null,
        touched: string[],
        moved: string[] = [],
        seen: HomeLayout | null = store.layout,
    ) => {
        const change = { base: from, next, touched, moved, seen };
        setUndo({ label, change, stored: store.layout });
        store.commit(change);
    };

    const clearUndo = useCallback(() => setUndo(undefined), []);

    return {
        doc,
        saved: !!layout,
        stored: layout,
        state: store.state,
        dropped: store.dropped,
        retry: () => void store.flush(),
        commit,
        undo,
        clearUndo,
        takeBack: () => {
            if (!undo) {
                return;
            }
            const { change, stored: before } = undo;
            const back = { ...change, base: change.next, next: change.base, seen: undefined };
            // Nothing else changed since: go back to exactly what was stored, the default included.
            const untouched = sameHome(store.layout, change.next);
            const next = untouched ? before : rebaseHome(back, store.layout);
            store.commit({ base: store.layout, next, touched: change.touched, moved: change.moved });
            setUndo(undefined);
        },
    };
}
