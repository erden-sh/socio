import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { isAdmin } from '@socio/shared/roles';
import { SPACE_ROLES, type SpaceRole } from '@socio/shared/space-memory';

import { saidMenu } from '../chat/long-press';
import { useSay } from '../i18n/use-t';
import type { Say } from '../i18n/words';
import { useCollections, useLiveQuery, useSpaceSection, useWorkspaceScope } from '../live';
import { shellQuery, shellRows } from '../shell/queries';
import { SECTION_LOADING, sectionStatus } from '../shell/space-sections';
import {
    ADD_PERSON,
    AUDIENCE_TITLE,
    candidateRows,
    CHANGE_ON_WEB,
    CHOOSE_PERSON,
    menuRole,
    NAME_HINT,
    NAME_LABEL,
    NAME_TITLE,
    PEOPLE_HINT,
    PEOPLE_NONE,
    PEOPLE_TITLE,
    type PersonRow,
    personMenu,
    RENAME,
    ROLE_LABEL,
    roleOf,
    roleWords,
    SPACE_NAME_MAX,
    spaceSettingsPath,
    type SettingsView,
    settingsView,
} from '../shell/space-settings';
import { AppSymbol, Button, GroupedCard, SearchField, SegmentedControl, Text } from '../ui';
import { cx } from '../ui/cx';

import { ActionMenu, TextPrompt } from './action-menu';
import { useOpenLink } from './open-link';
import { type RouteSheetContent, useRouteSheet } from './route-sheet';
import { ListRow, Section } from './shell-parts';
import type { SpaceAdmin } from './space-admin-flow';

// A Space's Settings tab (view model src/shell/space-settings.ts), the web's
// SpaceSettings on a phone: its name (Rename, a `TextPrompt`, for editors),
// who sees it (read-only, with "Change it on the web" for editors) and its
// people with their roles. An editor's row has its role as a menu button (the
// system's menu: Editor, Member, then Remove, which asks first), and Add a
// person opens a native sheet of the workspace's people with the role to give.
// The people are the `people` section (`useSpaceSection`): the phone's last
// copy first, offline too with its age, then the server's. Every change is
// the screen's `useSpaceAdmin` (space-admin-flow.tsx), online only.

/** The tab, holding the Space's people while it shows. */
export function SettingsTab(props: { spaceId: string; name: string; admin: SpaceAdmin }) {
    const state = useSpaceSection(props.spaceId, 'people');
    const { workspace } = useWorkspaceScope();
    const collections = useCollections();
    const { data: shell } = useLiveQuery({ query: shellQuery(collections) });
    const selfAdmin = isAdmin(shellRows(shell).workspace?.user);
    const say = useSay();
    const status = sectionStatus(state);
    const value = state.value;
    if (value?.section !== 'people') {
        return status.kind === 'loading' ? (
            <Text tone="muted" variant="footnote" testID="space-settings-loading">
                {say(SECTION_LOADING.people)}
            </Text>
        ) : status.kind === 'offline' ? (
            <Text variant="subheadline" tone="muted" testID="space-settings-offline">
                {say(status.line)}
            </Text>
        ) : null;
    }
    return (
        <>
            {status.kind === 'shown' && status.note !== null ? (
                <Text variant="footnote" tone="muted" testID="space-settings-updated">
                    {say(status.note)}
                </Text>
            ) : null}
            <SettingsBody
                spaceId={props.spaceId}
                name={props.name}
                view={settingsView(value.people, workspace.appUserId)}
                membersOnly={value.people.membersOnly}
                selfAdmin={selfAdmin}
                admin={props.admin}
            />
        </>
    );
}

/** The tab's sections for a view: what an editor may change, and what everyone reads. */
export function SettingsBody(props: {
    spaceId: string;
    name: string;
    view: SettingsView;
    membersOnly: boolean;
    /** The person looking is a workspace admin: removing themselves keeps them the Space's editor. */
    selfAdmin: boolean;
    admin: SpaceAdmin;
}) {
    const { view, admin } = props;
    const say = useSay();
    const openLink = useOpenLink();
    const [renaming, setRenaming] = useState(false);
    const [adding, setAdding] = useState(false);
    const [role, setRole] = useState<SpaceRole>('member');
    const [query, setQuery] = useState('');
    const notice = (place: 'name' | 'people') =>
        admin.notice?.place === place ? (
            <Text variant="footnote" tone="muted" className="px-3" testID={`space-settings-${place}-notice`}>
                {say(admin.notice.line)}
            </Text>
        ) : null;
    const closeAdd = () => {
        setAdding(false);
        setQuery('');
    };
    useRouteSheet(
        adding && view.canAdd
            ? addPersonSheet({
                  candidates: view.candidates,
                  role,
                  onRole: setRole,
                  query,
                  onQuery: setQuery,
                  onPick: (userId) => {
                      closeAdd();
                      admin.add(userId, role);
                  },
                  say,
              })
            : null,
        closeAdd,
    );
    return (
        <>
            {view.editor ? (
                <View className="gap-2" testID="space-settings-name">
                    <Section title={say(NAME_TITLE)} footer={say(NAME_HINT)}>
                        <ListRow
                            first
                            leadingSize={0}
                            title={props.name}
                            trailing={
                                <Text tone="primary" weight="medium">
                                    {say(RENAME)}
                                </Text>
                            }
                            accessibilityLabel={`${say(NAME_LABEL)}, ${props.name}`}
                            accessibilityHint={say(RENAME)}
                            onPress={() => {
                                if (admin.busy === null) {
                                    setRenaming(true);
                                }
                            }}
                            testID="space-settings-rename"
                        />
                    </Section>
                    {notice('name')}
                </View>
            ) : null}
            <View className="gap-2" testID="space-settings-audience">
                <Text accessibilityRole="header" variant="section" className="px-3">
                    {say(AUDIENCE_TITLE)}
                </Text>
                <Text variant="footnote" tone="muted" className="px-3" testID="space-settings-audience-note">
                    {say(view.audience)}
                </Text>
                {view.editor ? (
                    <View className="items-start px-3">
                        <Button
                            variant="secondary"
                            label={say(CHANGE_ON_WEB)}
                            onPress={() => openLink(spaceSettingsPath(props.spaceId))}
                            testID="space-settings-audience-web"
                        />
                    </View>
                ) : null}
            </View>
            <View className="gap-2" testID="space-settings-people">
                {view.people.length === 0 ? (
                    <View className="gap-2 px-3">
                        <Text accessibilityRole="header" variant="section">
                            {say(PEOPLE_TITLE)}
                        </Text>
                        <Text variant="footnote" tone="muted" testID="space-settings-people-none">
                            {say(PEOPLE_NONE)}
                        </Text>
                    </View>
                ) : (
                    <Section title={say(PEOPLE_TITLE)} footer={say(PEOPLE_HINT)}>
                        {view.people.map((row, index) => (
                            <PersonRowView
                                key={row.userId}
                                row={row}
                                first={index === 0}
                                editor={view.editor}
                                busy={admin.busy !== null}
                                onAction={(name) => {
                                    const next = menuRole(name);
                                    if (next !== null) {
                                        admin.setRole(row, next);
                                    } else if (name === 'remove') {
                                        admin.askRemove(row, props.membersOnly, props.selfAdmin);
                                    }
                                }}
                            />
                        ))}
                    </Section>
                )}
                {view.canAdd ? (
                    <View className="items-start px-3">
                        <Button
                            variant="secondary"
                            icon="plus"
                            label={say(ADD_PERSON)}
                            disabled={admin.busy !== null}
                            onPress={() => setAdding(true)}
                            testID="space-settings-add"
                        />
                    </View>
                ) : null}
                {notice('people')}
            </View>
            {renaming ? (
                <TextPrompt
                    title={say(NAME_TITLE)}
                    label={say(NAME_LABEL)}
                    initial={props.name}
                    maxLength={SPACE_NAME_MAX}
                    onCancel={() => setRenaming(false)}
                    onSave={async (text) => {
                        // The same name is nothing to send: the prompt just closes.
                        const why = text.trim() === props.name ? undefined : await admin.rename(text);
                        if (why === undefined) {
                            setRenaming(false);
                        }
                        return why;
                    }}
                    testID="space-rename"
                />
            ) : null}
        </>
    );
}

/** One person: their name, and their role (an editor's menu button, else words). */
export function PersonRowView(props: {
    row: PersonRow;
    first: boolean;
    editor: boolean;
    busy: boolean;
    onAction: (name: string) => void;
}) {
    const say = useSay();
    const { row } = props;
    const role = say(row.roleLabel);
    const actions = saidMenu(personMenu(row), say);
    // The row is one element to VoiceOver and TalkBack, which never reach the menu button inside it:
    // the menu's items are the row's accessibility actions (the role held left out), as the page rows'.
    const rowActions =
        props.editor && !props.busy
            ? actions.filter((action) => action.checked !== true).map(({ name, label }) => ({ name, label }))
            : undefined;
    return (
        <ListRow
            first={props.first}
            leadingSize={0}
            title={row.name}
            trailing={
                props.editor ? (
                    <ActionMenu
                        trigger="press"
                        label={`${say(roleOf(row.name))}, ${role}`}
                        disabled={props.busy}
                        request={{ actions, onAction: props.onAction }}
                        testID={`space-person-menu-${row.userId}`}
                    >
                        <View className="min-h-11 flex-row items-center gap-1 px-1">
                            <Text tone="muted">{role}</Text>
                            <AppSymbol name="chevron-down" size={16} color="muted-foreground" />
                        </View>
                    </ActionMenu>
                ) : (
                    <Text tone="muted">{role}</Text>
                )
            }
            accessibilityLabel={row.label.map(say).join(', ')}
            {...(rowActions === undefined
                ? {}
                : { accessibilityActions: rowActions, onAccessibilityAction: props.onAction })}
            testID={`space-person-${row.userId}`}
        />
    );
}

/** Add a person's native sheet (CB-421): the role to give, a search, then the people; a tap adds one. */
export function addPersonSheet(props: {
    candidates: readonly { readonly id: string; readonly name: string }[];
    role: SpaceRole;
    onRole: (role: SpaceRole) => void;
    query: string;
    onQuery: (query: string) => void;
    onPick: (userId: string) => void;
    say: Say;
}): RouteSheetContent {
    const { say } = props;
    const rows = candidateRows(props.candidates, props.query);
    return {
        testID: 'space-add-sheet',
        title: say(CHOOSE_PERSON),
        tall: true,
        body: (
            <>
                <SegmentedControl
                    options={SPACE_ROLES.map((value) => ({
                        value,
                        label: say(roleWords(value)),
                        testID: `space-add-role-${value}`,
                    }))}
                    selected={props.role}
                    onSelect={props.onRole}
                    accessibilityLabel={say(ROLE_LABEL)}
                    testID="space-add-role"
                />
                <SearchField
                    label={say(CHOOSE_PERSON)}
                    value={props.query}
                    onChangeText={props.onQuery}
                    testID="space-add-search"
                />
                {rows.length === 0 ? null : (
                    <View accessibilityRole="list">
                        <GroupedCard>
                            {rows.map((candidate, index) => (
                                <CandidateRow
                                    key={candidate.id}
                                    name={candidate.name}
                                    hint={say(roleWords(props.role))}
                                    first={index === 0}
                                    onPress={() => props.onPick(candidate.id)}
                                    testID={`space-add-pick-${candidate.id}`}
                                />
                            ))}
                        </GroupedCard>
                    </View>
                )}
            </>
        ),
    };
}

function CandidateRow(props: { name: string; hint: string; first: boolean; onPress: () => void; testID: string }) {
    return (
        <Pressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={props.name}
            accessibilityHint={props.hint}
            onPress={props.onPress}
            className={cx(
                'min-h-11 flex-row items-center gap-3 p-3 active:bg-accent',
                !props.first && 'border-t border-border',
            )}
        >
            <AppSymbol name="user-round" size={18} color="muted-foreground" />
            <Text numberOfLines={1} className="min-w-0 flex-1">
                {props.name}
            </Text>
        </Pressable>
    );
}
