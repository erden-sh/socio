import { useEffect, useState } from 'react';

import { useSay } from '../i18n/use-t';
import { erden } from '../i18n/words';
import { useBoundedState, useWorkspaceScope } from '../live';
import { readLine } from '../shell/erden';
import type { BoundedItem, BoundedItemState } from '../sync/bounded-kind';
import type { ErdenProjectCopies } from '../sync/erden-projects';
import { Banner, Text } from '../ui';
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
    // A copy the store dropped answers nothing more: reading again starts with a new one. Only then:
    // a new one for each drop would ask for what is gone again and again.
    const [held, setHeld] = useState(hold);
    if (held.erdenProjects !== erdenProjects || held.name !== name) {
        setHeld(hold());
    }
    const item: BoundedItem<T> = held.item;
    useEffect(() => item.use(), [item]);
    const state = useBoundedState(item);
    const again = async () => {
        if (item.state.gone) {
            setHeld(hold());
        } else {
            await item.refresh();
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
