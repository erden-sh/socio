import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import type { RoomPerson, RoomRole } from '@socio/shared/rooms/rooms';

import { useSay } from '../i18n/use-t';
import type { Say, Words } from '../i18n/words';
import { useWorkspaceScope } from '../live';
import {
    INVITE_EVERYONE,
    INVITE_LOADING,
    INVITE_NOTE,
    INVITE_PERSON,
    INVITE_RETRY,
    INVITE_ROLE,
    INVITE_ROLES,
    INVITE_SOMEONE,
    invitableRows,
    inviteHint,
    type LeaveQuestion,
    leavePlan,
    leaveQuestion,
    type RoomAdminAction,
    roomAdminNotice,
    roleWords,
} from '../shell/room-admin';
import { whenRoomFree } from '../shell/room-invites';
import type { RoomActionOutcome } from '../sync/room-actions';
import { AppSymbol, Button, GroupedCard, SearchField, SegmentedControl, Text } from '../ui';
import { cx } from '../ui/cx';
import { useAnnouncement } from '../ui/use-announcement';

import { useRoomActions } from './room-invite';
import { type RouteSheetContent, useRouteSheet } from './route-sheet';
import { useStillMounted } from './still-mounted';

// A room's administration on its Members sheet and its menu (view model and
// words src/shell/room-admin.ts, requests the scope's `roomActions`, online
// only): what came of each change shows under its section and a screen reader
// says it (`useAnnouncement`, Android's live region on the line). Invite
// someone opens a native sheet (`useRouteSheet`): the role to give, a search,
// then the people the server says may be invited, read as it opens; a tap
// invites one, as Add a person does on a Space. Leave room asks first in a
// native sheet with the web's words: plainly, picking who takes the admin role
// on (the only admin), or archiving the room (the only person). Once the
// server took a leave, the room goes from the phone (`roomActions.left`) and
// the screens go (room-left.ts): the sheets as soon as they are on top again,
// the room's page by itself from the Chat screen. The invite picker shows a
// failed read over the people it holds with Try again, reads again as the
// connection comes back, drops each person invited at once, and closes once
// the person is no longer the room's admin.

/** Where an admin's notice shows. */
export type RoomAdminPlace = 'people' | 'socios' | 'invite' | 'leave';

export interface RoomAdmin {
    /** Whether a request for the room is going (one at a time). */
    readonly busy: boolean;
    readonly notice: { readonly place: RoomAdminPlace; readonly line: Words } | null;
    /** Sends `send` once, then says what came of it at `place`. */
    run(
        place: RoomAdminPlace,
        action: RoomAdminAction,
        send: () => Promise<RoomActionOutcome<unknown>>,
    ): Promise<RoomActionOutcome<unknown> | null>;
    clear(): void;
}

export function useRoomAdmin(roomId: string): RoomAdmin {
    const { busy } = useRoomActions(roomId);
    const say = useSay();
    const stillMounted = useStillMounted();
    const [notice, setNotice] = useState<RoomAdmin['notice']>(null);
    useAnnouncement(notice === null ? undefined : say(notice.line), { onAppear: true });
    return {
        busy,
        notice,
        clear: () => setNotice(null),
        run: (place, action, send) => {
            setNotice(null);
            return send()
                .then((outcome) => {
                    if (stillMounted()) {
                        const line = roomAdminNotice(action, outcome);
                        setNotice(line === null ? null : { place, line });
                    }
                    return outcome;
                })
                .catch((error: unknown) => {
                    console.warn('[room] an admin’s action', error);
                    return null;
                });
        },
    };
}

/** An admin's notice under its section, a live region for TalkBack. */
export function AdminLine({ admin, place }: { admin: RoomAdmin; place: RoomAdminPlace }) {
    const say = useSay();
    return admin.notice?.place === place ? (
        <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite" testID={`room-admin-notice-${place}`}>
            {say(admin.notice.line)}
        </Text>
    ) : null;
}

/** Leave room: its question in a native sheet, then the request. `open` shows it; `asking` while it shows. */
export function useLeaveRoom(
    roomId: string,
    view: Parameters<typeof leaveQuestion>[0],
    title: string,
    admin: RoomAdmin,
): { readonly open: () => void; readonly asking: boolean } {
    const scope = useWorkspaceScope();
    const say = useSay();
    const [asking, setAsking] = useState<LeaveQuestion | null>(null);
    const [successor, setSuccessor] = useState<string | null>(null);
    const me = scope.workspace.appUserId;
    const close = () => {
        if (!admin.busy) {
            setAsking(null);
        }
    };
    const confirm = () => {
        if (asking === null || admin.busy) {
            return;
        }
        const plan = leavePlan(asking, successor);
        void admin
            .run('leave', { kind: 'leave', title, plan: plan.kind }, () => scope.roomActions.leave(roomId, plan))
            .then((outcome) => {
                if (outcome?.kind === 'done') {
                    setAsking(null);
                }
            });
    };
    useRouteSheet(
        asking === null
            ? null
            : leaveSheet({
                  question: asking,
                  successor: successor ?? asking.successors[0]?.userId ?? null,
                  onSuccessor: setSuccessor,
                  busy: admin.busy,
                  notice: admin.notice?.place === 'leave' ? admin.notice.line : null,
                  onConfirm: confirm,
                  onKeep: close,
                  say,
              }),
        close,
    );
    return {
        asking: asking !== null,
        open: () => {
            admin.clear();
            setSuccessor(null);
            setAsking(leaveQuestion(view, me, title));
        },
    };
}

/** Leave's sheet: the web's question, who takes the admin role on (the only admin), then Leave and Cancel. */
function leaveSheet(props: {
    question: LeaveQuestion;
    successor: string | null;
    onSuccessor: (userId: string) => void;
    busy: boolean;
    notice: Words | null;
    onConfirm: () => void;
    onKeep: () => void;
    say: Say;
}): RouteSheetContent {
    const { question, say } = props;
    return {
        testID: 'room-leave-sheet',
        title: say(question.title),
        body: (
            <View className="gap-4">
                <Text testID="room-leave-message">{say(question.message)}</Text>
                {question.kind === 'handover' ? (
                    <View className="gap-1">
                        <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                            {say(question.pick)}
                        </Text>
                        <View accessibilityRole="radiogroup">
                            <GroupedCard>
                                {question.successors.map((person, index) => (
                                    <ChoiceRow
                                        key={person.userId}
                                        label={person.name}
                                        checked={person.userId === props.successor}
                                        disabled={props.busy}
                                        first={index === 0}
                                        onPress={() => props.onSuccessor(person.userId)}
                                        testID={`room-leave-successor-${person.userId}`}
                                    />
                                ))}
                            </GroupedCard>
                        </View>
                    </View>
                ) : null}
                {props.notice === null ? null : (
                    <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite" testID="room-leave-notice">
                        {say(props.notice)}
                    </Text>
                )}
                <View className="gap-2">
                    <Button
                        variant="destructive"
                        label={say(question.confirm)}
                        busy={props.busy}
                        onPress={props.onConfirm}
                        testID="room-leave-confirm"
                    />
                    <Button
                        variant="ghost"
                        label={say(question.keep)}
                        disabled={props.busy}
                        onPress={props.onKeep}
                        testID="room-leave-keep"
                    />
                </View>
            </View>
        ),
    };
}

/** Invite someone: its sheet, the people read as it opens. `open` shows it. */
/**
 * Invite someone: the people a room admin may invite in a tall native sheet, while `manage` holds (a
 * refusal that took the role away closes it). `open` shows it; `showing` while it shows.
 */
export function useInviteSheet(
    roomId: string,
    admin: RoomAdmin,
    manage: boolean,
): { readonly open: () => void; readonly showing: boolean } {
    const scope = useWorkspaceScope();
    const say = useSay();
    const { blocked } = useRoomActions(roomId);
    const offline = blocked === 'offline' || blocked === 'away';
    const [open, setOpen] = useState(false);
    const [people, setPeople] = useState<readonly RoomPerson[] | null>(null);
    const [problem, setProblem] = useState<Words | null>(null);
    // A read that failed (no answer, refused) offers Try again; offline reads again as the connection comes back.
    const [failed, setFailed] = useState(false);
    const [role, setRole] = useState<RoomRole>('member');
    const [query, setQuery] = useState('');
    // Read as the sheet opens, again after each invite (who is left to invite), on Try again and online again.
    const [reads, setReads] = useState(0);
    const showing = open && manage;
    useEffect(() => {
        if (!showing || offline) {
            return undefined;
        }
        let live = true;
        let waiting: (() => void) | null = null;
        scope.roomActions
            .invitable(roomId)
            .then((outcome) => {
                if (!live) {
                    return;
                }
                if (outcome.kind === 'done') {
                    setPeople(outcome.value);
                    setProblem(null);
                    setFailed(false);
                } else if (outcome.kind === 'busy') {
                    // Another request for the room is going: read once it ends.
                    waiting = whenRoomFree(scope.roomActions, roomId, () => setReads((count) => count + 1));
                } else {
                    // Shown over the people held too, which may be out of date now.
                    setProblem(roomAdminNotice({ kind: 'invitable' }, outcome));
                    setFailed(outcome.kind !== 'blocked');
                }
            })
            .catch(() => {});
        return () => {
            live = false;
            waiting?.();
        };
    }, [scope, roomId, showing, offline, reads]);
    const reset = () => {
        setOpen(false);
        setPeople(null);
        setProblem(null);
        setFailed(false);
        setQuery('');
    };
    // No longer the room's admin (the view read after a refusal says so): the picker goes with the button.
    useEffect(() => {
        if (open && !manage) {
            setOpen(false);
            setPeople(null);
            setProblem(null);
            setFailed(false);
            setQuery('');
        }
    }, [open, manage]);
    const pick = (person: RoomPerson) => {
        if (admin.busy) {
            return;
        }
        void admin
            .run('invite', { kind: 'invite', name: person.name }, () =>
                scope.roomActions.invite(roomId, person.userId, role),
            )
            .then((outcome) => {
                if (outcome?.kind === 'done') {
                    // Invited: off the list at once, then the list read again.
                    setPeople((held) => held?.filter((known) => known.userId !== person.userId) ?? null);
                    setReads((count) => count + 1);
                }
            });
    };
    const shownProblem: Words | null =
        offline && blocked !== null
            ? roomAdminNotice({ kind: 'invitable' }, { kind: 'blocked', reason: blocked })
            : problem;
    useRouteSheet(
        showing
            ? {
                  testID: 'room-invite-sheet',
                  title: say(INVITE_SOMEONE),
                  subtitle: say(INVITE_NOTE),
                  tall: true,
                  body: (
                      <>
                          <SegmentedControl
                              options={INVITE_ROLES.map((value) => ({
                                  value,
                                  label: say(roleWords(value)),
                                  testID: `room-invite-role-${value}`,
                              }))}
                              selected={role}
                              onSelect={setRole}
                              accessibilityLabel={say(INVITE_ROLE)}
                              testID="room-invite-role"
                              stacks
                          />
                          <SearchField
                              label={say(INVITE_PERSON)}
                              value={query}
                              onChangeText={setQuery}
                              testID="room-invite-search"
                          />
                          {admin.notice?.place === 'invite' ? (
                              <Text
                                  variant="footnote"
                                  tone="muted"
                                  accessibilityLiveRegion="polite"
                                  testID="room-invite-notice"
                              >
                                  {say(admin.notice.line)}
                              </Text>
                          ) : null}
                          {shownProblem !== null && people !== null ? (
                              <Text
                                  variant="footnote"
                                  tone="muted"
                                  accessibilityLiveRegion="polite"
                                  testID="room-invite-problem"
                              >
                                  {say(shownProblem)}
                              </Text>
                          ) : null}
                          {failed && !offline ? (
                              <View className="items-start">
                                  <Button
                                      variant="ghost"
                                      label={say(INVITE_RETRY)}
                                      onPress={() => setReads((count) => count + 1)}
                                      disabled={admin.busy}
                                      testID="room-invite-retry"
                                  />
                              </View>
                          ) : null}
                          <InviteList
                              people={people}
                              problem={shownProblem}
                              query={query}
                              role={role}
                              busy={admin.busy || offline}
                              onPick={pick}
                          />
                      </>
                  ),
              }
            : null,
        reset,
    );
    return {
        open: () => {
            admin.clear();
            setRole('member');
            setOpen(true);
        },
        showing,
    };
}

function InviteList(props: {
    people: readonly RoomPerson[] | null;
    problem: Words | null;
    query: string;
    role: RoomRole;
    busy: boolean;
    onPick: (person: RoomPerson) => void;
}) {
    const say = useSay();
    if (props.people === null) {
        return (
            <Text variant="footnote" tone="muted" testID="room-invite-loading">
                {say(props.problem ?? INVITE_LOADING)}
            </Text>
        );
    }
    if (props.people.length === 0) {
        return (
            <Text variant="footnote" tone="muted" testID="room-invite-everyone">
                {say(INVITE_EVERYONE)}
            </Text>
        );
    }
    const rows = invitableRows(props.people, props.query);
    return rows.length === 0 ? null : (
        <View accessibilityRole="list">
            <GroupedCard>
                {rows.map((person, index) => (
                    <Pressable
                        key={person.userId}
                        testID={`room-invite-pick-${person.userId}`}
                        accessibilityRole="button"
                        accessibilityLabel={person.name}
                        accessibilityHint={say(inviteHint(props.role))}
                        accessibilityState={{ disabled: props.busy }}
                        disabled={props.busy}
                        onPress={() => props.onPick(person)}
                        className={cx(
                            'min-h-11 flex-row items-center gap-3 p-3 active:bg-accent',
                            index !== 0 && 'border-t border-border',
                        )}
                    >
                        <AppSymbol name="user-round" size={18} color="muted-foreground" />
                        <Text numberOfLines={1} className="min-w-0 flex-1">
                            {person.name}
                        </Text>
                    </Pressable>
                ))}
            </GroupedCard>
        </View>
    );
}

function ChoiceRow(props: {
    label: string;
    checked: boolean;
    disabled: boolean;
    first: boolean;
    onPress: () => void;
    testID: string;
}) {
    return (
        <Pressable
            testID={props.testID}
            accessibilityRole="radio"
            accessibilityLabel={props.label}
            accessibilityState={{ checked: props.checked, disabled: props.disabled }}
            disabled={props.disabled}
            onPress={props.onPress}
            className={cx(
                'min-h-11 flex-row items-center gap-3 p-3 active:bg-accent',
                !props.first && 'border-t border-border',
            )}
        >
            <Text numberOfLines={1} className="min-w-0 flex-1">
                {props.label}
            </Text>
            <View className="w-5">{props.checked ? <AppSymbol name="check" size={20} color="primary" /> : null}</View>
        </Pressable>
    );
}
