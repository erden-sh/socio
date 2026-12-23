import { useNavigation, useRoute } from '@react-navigation/native';
import { useState } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';

import type { SpaceRole } from '@socio/shared/space-memory';

import { ACTIONS } from '../chat/long-press';
import { useSay } from '../i18n/use-t';
import type { Line, Words } from '../i18n/words';
import { useWorkspaceScope } from '../live';
import { tabAction } from '../navigation/tabs';
import { network } from '../platform/network';
import { type PersonRow, removeQuestion, type SpaceAdminAction, spaceAdminNotice } from '../shell/space-settings';
import { WORKSPACE_SNAPSHOT } from '../sync/shell';
import {
    decideProposal,
    type ProposalDecision,
    removeFromSpace,
    renameSpace,
    type SpaceAdminContext,
    type SpaceAdminResult,
    setSpaceRole,
} from '../sync/space-admin';

import { useStillMounted } from './still-mounted';

// A Space editor's actions on its screen (sync/space-admin.ts, online only):
// Approve and Reject a memory proposal go at once, as the web's buttons do;
// a rename comes from the Settings tab's prompt; a role goes from a person's
// menu at once; Remove asks first in a system alert whose Cancel is the
// default. Offline nothing is asked or sent ("Needs a connection"). What came
// of it shows under its section and a screen reader says it. A removal that
// leaves the person no view of the Space (themselves, from a private one)
// goes back where the Space was opened from, or to the Spaces, only while the
// Space's screen is still mounted and the top page of its own stack: an answer
// that comes after they left (Back, a page pushed over it) leaves them where
// they are. The shell's pull then drops the Space either way (the lost-Space
// path).

/** Where a notice shows: under the memory's proposals, the name, or the people. */
export type SpaceAdminPlace = 'memory' | 'name' | 'people';

export interface SpaceAdmin {
    /** What is out: `decide:<proposal>`, `rename`, `person:<userId>`, or null. */
    readonly busy: string | null;
    readonly notice: { readonly place: SpaceAdminPlace; readonly line: Line } | null;
    decide(proposalId: string, decision: ProposalDecision): void;
    /** The prompt's Save: resolves to why not (the prompt says it), or nothing once renamed. */
    rename(name: string): Promise<Line | undefined>;
    setRole(row: PersonRow, role: SpaceRole): void;
    add(userId: string, role: SpaceRole): void;
    /** Asks, then removes; `selfAdmin`: the person looking is a workspace admin (they keep the Space). */
    askRemove(row: PersonRow, membersOnly: boolean, selfAdmin: boolean): void;
}

/** Whether a request can go now: NetInfo says connected and the server isn't away. */
async function online(reconnecting: boolean): Promise<boolean | null> {
    if (reconnecting) {
        return false;
    }
    try {
        return (await network.current()).connected;
    } catch {
        return null;
    }
}

const warn = (error: unknown) => console.warn('[space] an editor’s action', error);

export function useSpaceAdmin(spaceId: string): SpaceAdmin {
    const navigation = useNavigation();
    const route = useRoute();
    const scope = useWorkspaceScope();
    const say = useSay();
    // Read when a button is tapped, which may be long after the render that showed it.
    const reconnecting = () => scope.scheduler.status().reconnecting;
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<SpaceAdmin['notice']>(null);
    const stillMounted = useStillMounted();

    const show = (place: SpaceAdminPlace, line: Words | null) => {
        if (!stillMounted()) {
            return;
        }
        setNotice(line === null ? null : { place, line });
        if (line !== null) {
            AccessibilityInfo.announceForAccessibility(say(line));
        }
    };
    const context = (connected: boolean | null): SpaceAdminContext => ({
        fetch: scope.fetch,
        connected,
        sections: scope.pages.sections,
        refreshShell: () => scope.scheduler.poke([WORKSPACE_SNAPSHOT.id]),
        generation: (id) => scope.pages.spaceGeneration(id),
        onError: warn,
    });
    /** Leaves a Space the person no longer reads: only from its own page, still on top of its stack. */
    const leave = (page: string) => {
        const stack = stillMounted() ? navigation.getState() : undefined;
        if (stack === undefined || stack.routes[stack.index]?.key !== page) {
            return;
        }
        if (stack.index > 0) {
            navigation.goBack();
        } else {
            navigation.dispatch(tabAction('Spaces'));
        }
    };
    const run = (
        key: string,
        place: SpaceAdminPlace,
        action: SpaceAdminAction,
        send: (context: SpaceAdminContext) => Promise<SpaceAdminResult>,
    ): Promise<SpaceAdminResult | null> => {
        if (busy !== null) {
            return Promise.resolve(null);
        }
        // The Space's page as the request goes: a late `left` navigates only from it.
        const page = route.key;
        setBusy(key);
        setNotice(null);
        return online(reconnecting())
            .then((connected) => send(context(connected)))
            .then((result) => {
                if (stillMounted()) {
                    setBusy(null);
                }
                // A refused rename is said by its prompt, not under the name.
                if (action.kind !== 'rename' || result.outcome === 'done') {
                    show(place, spaceAdminNotice(action, result));
                }
                if (result.outcome === 'left') {
                    leave(page);
                }
                return result;
            })
            .catch((error: unknown) => {
                if (stillMounted()) {
                    setBusy(null);
                }
                warn(error);
                return null;
            });
    };

    return {
        busy,
        notice,
        decide: (proposalId, decision) => {
            void run(`decide:${proposalId}`, 'memory', { kind: 'decide', decision }, (c) =>
                decideProposal(c, spaceId, proposalId, decision),
            );
        },
        rename: async (name) => {
            const result = await run('rename', 'name', { kind: 'rename' }, (c) => renameSpace(c, spaceId, name));
            if (result === null || result.outcome === 'done') {
                return undefined;
            }
            return spaceAdminNotice({ kind: 'rename' }, result) ?? undefined;
        },
        setRole: (row, role) => {
            if (row.role === role) {
                return;
            }
            void run(`person:${row.userId}`, 'people', { kind: 'role' }, (c) =>
                setSpaceRole(c, spaceId, row.userId, role),
            );
        },
        add: (userId, role) => {
            void run(`person:${userId}`, 'people', { kind: 'role' }, (c) => setSpaceRole(c, spaceId, userId, role));
        },
        askRemove: (row, membersOnly, selfAdmin) => {
            if (busy !== null) {
                return;
            }
            setNotice(null);
            void online(reconnecting()).then((connected) => {
                if (connected === false) {
                    show('people', spaceAdminNotice({ kind: 'remove' }, { outcome: 'offline' }));
                    return;
                }
                if (!stillMounted()) {
                    return;
                }
                const question = removeQuestion(row, membersOnly, selfAdmin);
                Alert.alert(
                    say(question.title),
                    say(question.message),
                    [
                        { text: say(ACTIONS.cancel), style: 'cancel' },
                        {
                            text: say(question.confirm),
                            style: 'destructive',
                            onPress: () => {
                                void run(`person:${row.userId}`, 'people', { kind: 'remove' }, (c) =>
                                    removeFromSpace(c, spaceId, row.userId),
                                );
                            },
                        },
                    ],
                    { cancelable: true },
                );
            });
        },
    };
}
