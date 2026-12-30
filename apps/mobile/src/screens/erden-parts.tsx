import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useBoundedState, useCollections, useLiveQuery, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { erdenOn, readLine } from '../shell/erden';
import { shellQuery, shellRows } from '../shell/queries';
import type { BoundedItem, BoundedItemState } from '../sync/bounded-kind';
import type { ErdenProjectCopies } from '../sync/erden-projects';
import { Banner, Screen, Text } from '../ui';
import { EmptyState, useWayBack } from '../ui/empty-state';
import { useAnnouncement } from '../ui/use-announcement';

import { useCatchUp } from './use-catch-up';

// What the Erden screens share: a copy of the store held while a screen shows it, and the line over
// it that says when it was read.

/** Nothing to read yet: what a screen shows meanwhile. */
const NOTHING: BoundedItem<never> = {
    key: '',
    state: {
        value: null,
        fetchedAt: null,
        loaded: false,
        settled: false,
        refreshing: false,
        failed: false,
        gone: false,
    },
    loaded: Promise.resolve(),
    subscribe: () => () => {},
    use: () => () => {},
    refresh: () => Promise.resolve({ outcome: 'closed' }),
};

export interface Copy<T> extends BoundedItemState<T> {
    /** Reads it again; resolves once that read is over. */
    again(): Promise<void>;
}

/**
 * One of the scope's Erden copies, held while the screen shows it: disk's first, then the server's,
 * and again by itself once the server answers after an outage. `pick` names it, or null for none yet;
 * `name` has to change with it.
 */
export function useErdenCopy<T>(name: string, pick: (copies: ErdenProjectCopies) => BoundedItem<T> | null): Copy<T> {
    const { erdenProjects } = useWorkspaceScope();
    const hold = () => ({ erdenProjects, name, item: pick(erdenProjects) ?? NOTHING });
    // A copy the store dropped answers nothing more: reading again starts with the store's new one. Only
    // then: a new one for each drop would ask for what is gone again and again.
    const [last, setHeld] = useState(hold);
    // Another name's copy from this very render on: what a caller keeps of the one before would be taken for it.
    const held = last.erdenProjects === erdenProjects && last.name === name ? last : hold();
    if (held !== last) {
        setHeld(held);
    }
    const item: BoundedItem<T> = held.item;
    useEffect(() => item.use(), [item]);
    const state = useBoundedState(item);
    const again = async () => {
        const next = item.state.gone ? hold() : held;
        if (next.item === item) {
            await item.refresh();
        } else {
            setHeld(next); // which reads it
        }
    };
    useCatchUp({
        behind: () => item.state.failed && !item.state.refreshing,
        outage: () => item.state.fetchedAt ?? 0,
        read: async () => {
            await item.refresh();
            return item.state.failed;
        },
    });
    return { ...state, again };
}

/**
 * Two copies a screen shows as one: read when the older was, and not read while either isn't. `value`
 * says only whether both are there: each has its own.
 */
export function together(one: Copy<unknown>, other: Copy<unknown>): Copy<true> {
    const both = one.value !== null && other.value !== null;
    return {
        value: both ? true : null,
        fetchedAt:
            both && one.fetchedAt !== null && other.fetchedAt !== null
                ? Math.min(one.fetchedAt, other.fetchedAt)
                : null,
        loaded: one.loaded && other.loaded,
        settled: one.settled && other.settled,
        refreshing: one.refreshing || other.refreshing,
        failed: one.failed || other.failed,
        gone: one.gone || other.gone,
        again: async () => {
            await Promise.all([one.again(), other.again()]);
        },
    };
}

/**
 * Its content while the workspace has Erden projects. A link or a kept last screen reaches a screen with
 * the flag off too: then nothing of them shows, what the phone kept included.
 */
export function WithErden({ route, children }: { route: 'Erden' | 'ErdenProject'; children: ReactNode }) {
    const { data } = useLiveQuery({ query: shellQuery(useCollections()) });
    const { workspace } = shellRows(data);
    if (workspace === null) {
        return null;
    }
    return erdenOn(workspace) ? children : <NotHere route={route} />;
}

function NotHere({ route }: { route: 'Erden' | 'ErdenProject' }) {
    const say = useSay();
    const back = useWayBack(route);
    useNativeBar({ title: '' });
    return (
        <View testID="erden-off" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']}>
                <EmptyState headline={say(erdenPhone('off'))} action={back} />
            </Screen>
        </View>
    );
}

/** When a copy was read, or why there is none. `failed` is the line for a read that got no answer. */
export function CopyLine({ copy, failed, testID }: { copy: Copy<unknown>; failed: string; testID: string }) {
    const say = useSay();
    const line = copy.fetchedAt === null ? null : say(readLine(copy.fetchedAt, copy.failed));
    // Said once as it goes offline. The line itself is no live region: a new time is not news.
    useAnnouncement(copy.failed && line !== null ? line : undefined, { onAppear: true, shown: false });
    if (line !== null) {
        return (
            <Text variant="footnote" tone="muted" testID={`${testID}-${copy.failed ? 'offline' : 'updated'}`}>
                {line}
            </Text>
        );
    }
    return copy.failed || copy.gone ? (
        <Banner
            tone="error"
            testID={`${testID}-failed`}
            action={{ label: say(erden('list.again')), onPress: () => void copy.again() }}
        >
            {say(erden(failed))}
        </Banner>
    ) : null;
}
