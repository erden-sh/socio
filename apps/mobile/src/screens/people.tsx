import { type StaticScreenProps, useNavigation } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, Share, View } from 'react-native';

import type { DeactivationImpact, RosterPerson } from '@socio/shared/auth';
import type { Role } from '@socio/shared/types';

import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';
import { useHasWorkspaceScope, useWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { inviteLink, type PeopleWrite, parsePasswordLink, type Read } from '../net/people';
import { actionButton as deviceButton, type DeviceRow } from '../shell/devices';
import {
    actionButton,
    adminDeviceRows,
    canInvite,
    deactivateIntro,
    deviceQuestion,
    devicesEditable,
    expiredLine,
    impactView,
    INVITE,
    INVITE_NAME_MAX,
    isSelf,
    keysMadeLine,
    lastActiveLine,
    LINK,
    linkFor,
    OWNER_BADGE,
    ownerLock,
    ownerLockLine,
    PEOPLE_PAGE,
    type PersonAction,
    personActions,
    type PersonRow,
    personRows,
    peopleNotice,
    type Question,
    reactivateQuestion,
    roleLabel,
    type ShownLink,
    signOutQuestion,
    stateLabel,
} from '../shell/people';
import type { PeopleAdmin } from '../sync/people-admin';
import {
    Banner,
    Button,
    Field,
    RowSeparator,
    Screen,
    SearchField,
    SegmentedControl,
    separatorInset,
    Text,
} from '../ui';
import { announce } from '../ui/announce';

import { usePeopleAdmin, useRosterRead } from './people-admin';
import { useRouteSheet } from './route-sheet';
import { PageIntro, Section } from './shell-parts';
import { useStillMounted } from './still-mounted';

// Settings → People, a workspace admin's (the web's Settings → People, PeopleList.tsx and
// PersonPage.route.tsx): the list (active by name, then invited, then deactivated, the web's
// search, the expired invites' line) with Invite people, and a person's page with what the web's
// row menu and page offer (src/shell/people.ts `personActions`): a password link (an expired
// invite's resend), the sign-in link, Sign out everywhere, Deactivate with the web's impact
// preview, Reactivate, and their app devices signed out or erased. Every write is the store's
// (src/sync/people-admin.ts): online only, one at a time, a late roster answer never showing an
// old state. What the web asks first asks first here, in a route sheet (Cancel, the swipe
// cancels); Sign out everywhere asks too, as My devices does. What came of it shows under the
// actions and a screen reader is told (`announce`). Only an admin sees any of it; a refusal that
// says they aren't one now hides every control and says so.

/** A person's page, pushed in the tab the list is in. */
const personAction = (id: string) => ({ type: 'NAVIGATE', payload: { name: 'Person', params: { id } } }) as const;

/** The People list. */
export function PeopleScreen() {
    return useHasWorkspaceScope() ? <People /> : null;
}

function People() {
    const say = useSay();
    const navigation = useNavigation();
    const store = usePeopleAdmin();
    useNativeBar({ title: say(PEOPLE_PAGE.title) });
    const admin = useRosterRead(store);
    const [query, setQuery] = useState('');
    const [inviting, setInviting] = useState(false);
    const roster = store.roster();
    const allowed = admin && roster.kind !== 'not-admin';
    useInviteSheet(store, inviting && allowed, () => setInviting(false));
    const rows = roster.kind === 'ready' ? personRows(roster.people, query, Date.now()) : [];
    const expired = roster.kind === 'ready' ? expiredLine(roster.people) : null;
    return (
        <Screen testID="people-screen" edges={['right', 'bottom', 'left']} grouped>
            <PageIntro subtitle={say(PEOPLE_PAGE.rowNote)} subtitleLines={0} testID="people-intro" />
            {!allowed ? (
                <View className="px-4 pb-2">
                    <Banner tone="warning" testID="people-not-admin">
                        {say(PEOPLE_PAGE.notAdmin)}
                    </Banner>
                </View>
            ) : (
                <>
                    <View className="gap-3 px-4 pb-2">
                        <Button
                            label={say(PEOPLE_PAGE.invite)}
                            onPress={() => setInviting(true)}
                            disabled={store.busy() !== null}
                            testID="people-invite"
                        />
                        <SearchField
                            label={say(PEOPLE_PAGE.search)}
                            value={query}
                            onChangeText={setQuery}
                            testID="people-search"
                        />
                        {expired === null ? null : (
                            <Banner tone="warning" testID="people-expired">
                                {say(expired)}
                            </Banner>
                        )}
                    </View>
                    <Section title={say(PEOPLE_PAGE.list)} testID="people-list">
                        {roster.kind === 'loading' ? (
                            <View className="p-3">
                                <Text variant="footnote" tone="muted" testID="people-loading">
                                    {say(PEOPLE_PAGE.loading)}
                                </Text>
                            </View>
                        ) : roster.kind === 'failed' ? (
                            <View className="gap-2 p-3">
                                <Text variant="footnote" tone="muted" testID="people-load-failed">
                                    {say(PEOPLE_PAGE.loadFailed)}
                                </Text>
                                <Button
                                    variant="secondary"
                                    label={say(PEOPLE_PAGE.tryAgain)}
                                    onPress={() => void store.load()}
                                    testID="people-try-again"
                                />
                            </View>
                        ) : rows.length === 0 ? (
                            <View className="p-3">
                                <Text variant="footnote" tone="muted" testID="people-empty">
                                    {say(
                                        roster.kind === 'ready' && roster.people.length > 0
                                            ? PEOPLE_PAGE.noMatch
                                            : PEOPLE_PAGE.empty,
                                    )}
                                </Text>
                            </View>
                        ) : (
                            rows.map((row, index) => (
                                <PersonRowView
                                    key={row.id}
                                    row={row}
                                    first={index === 0}
                                    onPress={() => navigation.dispatch(personAction(row.id))}
                                />
                            ))
                        )}
                    </Section>
                </>
            )}
        </Screen>
    );
}

function PersonRowView({ row, first, onPress }: { row: PersonRow; first: boolean; onPress: () => void }) {
    const say = useSay();
    const details = row.details.map((part) => say(part)).join(' · ');
    const name = row.owner ? `${row.name} · ${say(OWNER_BADGE)}` : row.name;
    return (
        <Pressable
            testID={row.testID}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${row.email}, ${details}`}
            onPress={onPress}
            className="gap-0.5 p-3 active:bg-accent"
            style={{ minHeight: 56, opacity: row.dimmed ? 0.6 : 1 }}
        >
            {first ? null : <RowSeparator inset={separatorInset(0)} />}
            <Text testID={`${row.testID}-name`}>{name}</Text>
            {row.email === '' ? null : (
                <Text variant="footnote" tone="muted" testID={`${row.testID}-email`}>
                    {row.email}
                </Text>
            )}
            <Text variant="footnote" tone="muted" testID={`${row.testID}-details`}>
                {details}
            </Text>
        </Pressable>
    );
}

// ── Invite ────────────────────────────────────────────────────────────────────────────────────

const ROLE_CHOICES: readonly Role[] = ['member', 'admin'];

/** Invite people in a route sheet: name, email, role; the answer's password link shows in its place. */
function useInviteSheet(store: PeopleAdmin, open: boolean, close: () => void) {
    const say = useSay();
    const stillMounted = useStillMounted();
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<Role>('member');
    const [notice, setNotice] = useState<Words | null>(null);
    const [link, setLink] = useState<ShownLink | null>(null);
    const busy = store.busy() === 'invite';
    const reset = () => {
        setName('');
        setEmail('');
        setRole('member');
        setNotice(null);
        setLink(null);
        close();
    };
    const submit = async () => {
        if (!canInvite(name, email, busy)) {
            return;
        }
        setNotice(null);
        const write: PeopleWrite = { kind: 'invite', name, email, role };
        const outcome = await store.write(write);
        if (!stillMounted()) {
            return;
        }
        const words = peopleNotice(write, outcome, null);
        if (outcome.outcome === 'done') {
            const made = inviteLink(outcome.body);
            if (made !== null) {
                setLink({ ...made, email: email.trim() });
            }
            setName('');
            setEmail('');
        }
        setNotice(words);
        if (words !== null) {
            announce(say(words));
        }
    };
    useRouteSheet(
        open
            ? {
                  testID: 'people-invite-sheet',
                  title: say(INVITE.title),
                  tall: true,
                  body: (
                      <View className="gap-3">
                          <Text>{say(INVITE.description)}</Text>
                          {notice === null ? null : (
                              <Text
                                  tone={link === null && notice !== null ? 'destructive' : 'default'}
                                  testID="people-invite-notice"
                              >
                                  {say(notice)}
                              </Text>
                          )}
                          {link === null ? null : <LinkPanel link={link} />}
                          <Field
                              label={say(INVITE.name)}
                              value={name}
                              onChangeText={setName}
                              maxLength={INVITE_NAME_MAX}
                              editable={!busy}
                              autoComplete="off"
                              testID="people-invite-name"
                          />
                          <Field
                              label={say(INVITE.email)}
                              value={email}
                              onChangeText={setEmail}
                              editable={!busy}
                              keyboardType="email-address"
                              autoCapitalize="none"
                              autoCorrect={false}
                              autoComplete="off"
                              testID="people-invite-email"
                          />
                          <SegmentedControl
                              accessibilityLabel={say(INVITE.role)}
                              options={ROLE_CHOICES.map((value) => ({
                                  value,
                                  label: say(roleLabel(value)),
                                  testID: `people-invite-role-${value}`,
                              }))}
                              selected={role}
                              onSelect={setRole}
                              testID="people-invite-role"
                              stacks
                          />
                          <Button
                              label={say(INVITE.submit)}
                              onPress={() => void submit()}
                              disabled={!canInvite(name, email, busy)}
                              busy={busy}
                              testID="people-invite-submit"
                          />
                          <Button
                              variant="secondary"
                              label={say(link === null ? INVITE.cancel : INVITE.done)}
                              onPress={reset}
                              testID="people-invite-close"
                          />
                      </View>
                  ),
              }
            : null,
        reset,
    );
}

/** A password link to send privately: the web's panel, with Copy, and the phone's Share. */
function LinkPanel({ link }: { link: ShownLink }) {
    const say = useSay();
    return (
        <View className="gap-2 rounded-md border border-dashed border-border p-3" testID="password-link">
            <Text variant="footnote">{say(linkFor(link))}</Text>
            <Text selectable variant="footnote" tone="muted" testID="password-link-url">
                {link.url}
            </Text>
            <View className="flex-row flex-wrap gap-2">
                <Button
                    variant="secondary"
                    label={say(LINK.copy)}
                    onPress={() => {
                        Clipboard.setStringAsync(link.url)
                            .then(() => announce(say(LINK.copied)))
                            .catch(() => {});
                    }}
                    testID="password-link-copy"
                />
                <Button
                    variant="secondary"
                    label={say(LINK.share)}
                    onPress={() => {
                        Share.share({ message: link.url }).catch(() => {});
                    }}
                    testID="password-link-share"
                />
            </View>
        </View>
    );
}

// ── A person ──────────────────────────────────────────────────────────────────────────────────

/** A person's page, by account id. */
export function PersonScreen({ route }: StaticScreenProps<{ id: string }>) {
    return useHasWorkspaceScope() ? <Person id={route.params.id} /> : null;
}

/** What the sheet holds. */
type Asking =
    | { readonly kind: 'question'; readonly question: Question; readonly write: PeopleWrite; readonly device?: string }
    | { readonly kind: 'deactivate' }
    | { readonly kind: 'link'; readonly link: ShownLink };

function Person({ id }: { id: string }) {
    const say = useSay();
    const navigation = useNavigation();
    const scope = useWorkspaceScope();
    const store = usePeopleAdmin();
    const admin = useRosterRead(store);
    const stillMounted = useStillMounted();
    const me = scope.workspace.appUserId;
    const devices = useSyncExternalStore(store.subscribe, () => store.devices(id));
    const roster = store.roster();
    const person = roster.kind === 'ready' ? (roster.people.find((entry) => entry.id === id) ?? null) : null;
    useNativeBar({ title: person?.name ?? say(PEOPLE_PAGE.title) });
    const [asking, setAsking] = useState<Asking | null>(null);
    const [notice, setNotice] = useState<Words | null>(null);
    const allowed = admin && roster.kind !== 'not-admin';
    const busy = store.busy() !== null;

    const denied = roster.kind === 'not-admin';
    useEffect(() => {
        if (admin && !denied) {
            void store.loadDevices(id);
        }
    }, [store, id, admin, denied]);

    const run = async (write: PeopleWrite, device?: string) => {
        setAsking(null);
        setNotice(null);
        const outcome = await store.write(write);
        if (!stillMounted()) {
            return;
        }
        if (write.kind === 'password-link' && outcome.outcome === 'done') {
            const made = parsePasswordLink(outcome.body);
            if (made !== null && person !== null) {
                setAsking({ kind: 'link', link: { ...made, email: person.email } });
                return;
            }
        }
        const words = peopleNotice(write, outcome, person, device ?? null);
        setNotice(words);
        if (words !== null) {
            announce(say(words));
        }
    };

    const tap = (action: PersonAction, who: RosterPerson) => {
        switch (action) {
            case 'password-link':
                void run({ kind: 'password-link', id: who.id });
                return;
            case 'sign-in-link':
                void run({ kind: 'sign-in-link', id: who.id });
                return;
            case 'sign-out':
                setAsking({
                    kind: 'question',
                    question: signOutQuestion(who),
                    write: { kind: 'sign-out', id: who.id },
                });
                return;
            case 'reactivate':
                setAsking({
                    kind: 'question',
                    question: reactivateQuestion(who),
                    write: { kind: 'reactivate', id: who.id },
                });
                return;
            case 'deactivate':
                setAsking({ kind: 'deactivate' });
                return;
        }
    };

    useRouteSheet(
        asking === null || person === null || !allowed
            ? null
            : asking.kind === 'question'
              ? {
                    testID: asking.question.testID,
                    title: say(asking.question.title),
                    body: (
                        <QuestionBody
                            body={asking.question.body.map((part) => say(part))}
                            confirm={say(asking.question.confirm)}
                            destructive={asking.question.destructive}
                            cancel={say(PEOPLE_PAGE.cancel)}
                            onConfirm={() => void run(asking.write, asking.device)}
                            onCancel={() => setAsking(null)}
                            testID={asking.question.testID}
                        />
                    ),
                }
              : asking.kind === 'deactivate'
                ? {
                      testID: 'person-deactivate-sheet',
                      title: say(deactivateIntro(person, isSelf(person, me)).title),
                      tall: true,
                      body: (
                          <DeactivateBody
                              store={store}
                              person={person}
                              self={isSelf(person, me)}
                              onConfirm={() => void run({ kind: 'deactivate', id: person.id })}
                              onCancel={() => setAsking(null)}
                          />
                      ),
                  }
                : {
                      testID: 'person-link-sheet',
                      title: say(LINK.title),
                      body: (
                          <View className="gap-3">
                              <Text>{say(LINK.description)}</Text>
                              <LinkPanel link={asking.link} />
                              <Button
                                  label={say(LINK.done)}
                                  onPress={() => setAsking(null)}
                                  testID="person-link-done"
                              />
                          </View>
                      ),
                  },
        () => setAsking(null),
    );

    if (!allowed) {
        return (
            <Screen testID="person-screen" edges={['right', 'bottom', 'left']} grouped>
                <View className="px-4 py-2">
                    <Banner tone="warning" testID="person-not-admin">
                        {say(PEOPLE_PAGE.notAdmin)}
                    </Banner>
                </View>
            </Screen>
        );
    }
    if (person === null) {
        return (
            <Screen testID="person-screen" edges={['right', 'bottom', 'left']} grouped>
                <View className="gap-2 px-4 py-2">
                    <Text tone="muted" testID="person-missing">
                        {say(
                            roster.kind === 'loading'
                                ? PEOPLE_PAGE.loading
                                : roster.kind === 'failed'
                                  ? PEOPLE_PAGE.loadFailed
                                  : PEOPLE_PAGE.notFound,
                        )}
                    </Text>
                    {roster.kind === 'failed' ? (
                        <Button
                            variant="secondary"
                            label={say(PEOPLE_PAGE.tryAgain)}
                            onPress={() => void store.load()}
                            testID="person-try-again"
                        />
                    ) : null}
                </View>
            </Screen>
        );
    }
    const lock = ownerLock(person, me);
    const actions = personActions(person, me);
    const self = isSelf(person, me);
    const editable = devicesEditable(person, me);
    const rows = devices?.kind === 'ready' ? adminDeviceRows(devices.devices, editable, Date.now()) : [];
    const facts = [
        say(roleLabel(person.role)),
        say(stateLabel(person)),
        say(lastActiveLine(person.lastActiveAt, Date.now())),
    ].join(' · ');
    return (
        <Screen testID="person-screen" edges={['right', 'bottom', 'left']} grouped>
            <View
                className="gap-0.5 px-4 pb-2"
                accessible
                accessibilityLabel={[person.name, person.owner === true ? say(OWNER_BADGE) : null, person.email, facts]
                    .filter(Boolean)
                    .join(', ')}
                testID="person-header"
            >
                <Text variant="title" testID="person-name">
                    {person.owner === true ? `${person.name} · ${say(OWNER_BADGE)}` : person.name}
                </Text>
                {person.email === '' ? null : (
                    <Text tone="muted" testID="person-email">
                        {person.email}
                    </Text>
                )}
                <Text variant="footnote" tone="muted" testID="person-facts">
                    {facts}
                </Text>
            </View>
            {notice === null ? null : (
                <View className="px-4 pb-2">
                    <Banner tone="info" testID="person-notice">
                        {say(notice)}
                    </Banner>
                </View>
            )}
            <Section
                title={say(PEOPLE_PAGE.actions)}
                testID="person-actions"
                footer={lock === undefined ? (self ? say(PEOPLE_PAGE.selfNote) : null) : say(ownerLockLine(lock))}
            >
                <View className="gap-2 p-3">
                    {actions.map((action) => {
                        const button = actionButton(action, person);
                        return (
                            <Button
                                key={action}
                                variant={button.destructive ? 'destructive' : 'secondary'}
                                label={say(button.label)}
                                onPress={() => tap(action, person)}
                                disabled={busy}
                                busy={busy && store.busy() === person.id}
                                testID={`person-${action}`}
                            />
                        );
                    })}
                    {self ? (
                        <Button
                            variant="secondary"
                            label={say(PEOPLE_PAGE.myDevices)}
                            onPress={() => navigation.navigate('Devices' as never)}
                            testID="person-my-devices"
                        />
                    ) : null}
                </View>
            </Section>
            <Section title={say(PEOPLE_PAGE.devices)} testID="person-devices" footer={say(PEOPLE_PAGE.devicesIntro)}>
                {devices?.kind === 'ready' && devices.stale ? (
                    <View className="gap-2 p-3">
                        <Text variant="footnote" tone="destructive" testID="person-devices-stale">
                            {say(PEOPLE_PAGE.devicesStale)}
                        </Text>
                        <Button
                            variant="secondary"
                            label={say(PEOPLE_PAGE.tryAgain)}
                            onPress={() => void store.loadDevices(id)}
                            testID="person-devices-refresh"
                        />
                    </View>
                ) : null}
                {devices === null || devices.kind === 'loading' ? (
                    <View className="gap-2 p-3">
                        <Text variant="footnote" tone="muted" testID="person-devices-loading">
                            {say(PEOPLE_PAGE.loading)}
                        </Text>
                        <Button
                            variant="secondary"
                            label={say(PEOPLE_PAGE.tryAgain)}
                            onPress={() => void store.loadDevices(id)}
                            testID="person-devices-loading-try-again"
                        />
                    </View>
                ) : devices.kind === 'failed' ? (
                    <View className="gap-2 p-3">
                        <Text variant="footnote" tone="muted" testID="person-devices-failed">
                            {say(PEOPLE_PAGE.devicesFailed)}
                        </Text>
                        <Button
                            variant="secondary"
                            label={say(PEOPLE_PAGE.tryAgain)}
                            onPress={() => void store.loadDevices(id)}
                            testID="person-devices-try-again"
                        />
                    </View>
                ) : rows.length === 0 ? (
                    <View className="p-3">
                        <Text variant="footnote" tone="muted" testID="person-devices-empty">
                            {say(PEOPLE_PAGE.devicesEmpty)}
                        </Text>
                    </View>
                ) : (
                    rows.map((row, index) => (
                        <PersonDeviceRow
                            key={row.id}
                            row={row}
                            first={index === 0}
                            disabled={busy}
                            onAction={(erase) =>
                                setAsking({
                                    kind: 'question',
                                    question: deviceQuestion(row.label, erase),
                                    write: { kind: 'end-device', id: person.id, deviceId: row.id, erase },
                                    device: row.label,
                                })
                            }
                        />
                    ))
                )}
            </Section>
        </Screen>
    );
}

function PersonDeviceRow({
    row,
    first,
    disabled,
    onAction,
}: {
    row: DeviceRow;
    first: boolean;
    disabled: boolean;
    onAction: (erase: boolean) => void;
}) {
    const say = useSay();
    const details = row.details.map((part) => say(part)).join(' · ');
    // The admin's rules (`adminDeviceRows`): every active device has both, as the web's card.
    const shown = row.actions;
    return (
        <View className="gap-2 p-3" testID={row.testID}>
            {first ? null : <RowSeparator inset={separatorInset(0)} />}
            <View accessible accessibilityLabel={`${row.label}, ${details}`} className="gap-0.5">
                <Text testID={`${row.testID}-name`}>{row.label}</Text>
                <Text variant="footnote" tone="muted" testID={`${row.testID}-details`}>
                    {details}
                </Text>
            </View>
            {shown.length === 0 ? null : (
                <View className="flex-row flex-wrap gap-2">
                    {shown.map((action) => {
                        const button = deviceButton(action, row.label);
                        return (
                            <Button
                                key={action}
                                variant="secondary"
                                label={say(button.label)}
                                accessibilityHint={say(button.a11y)}
                                onPress={() => onAction(action === 'erase')}
                                disabled={disabled}
                                testID={`${row.testID}-${action}`}
                            />
                        );
                    })}
                </View>
            )}
        </View>
    );
}

/** A question's body: what happens, then its action and Cancel. */
function QuestionBody(props: {
    body: readonly string[];
    confirm: string;
    destructive: boolean;
    cancel: string;
    onConfirm: () => void;
    onCancel: () => void;
    testID: string;
}) {
    return (
        <View className="gap-3">
            {props.body.map((text, index) => (
                <Text key={index} testID={`${props.testID}-body-${index}`}>
                    {text}
                </Text>
            ))}
            <Button
                variant={props.destructive ? 'destructive' : 'primary'}
                label={props.confirm}
                onPress={props.onConfirm}
                testID={`${props.testID}-confirm`}
            />
            <Button
                variant="secondary"
                label={props.cancel}
                onPress={props.onCancel}
                testID={`${props.testID}-cancel`}
            />
        </View>
    );
}

type ImpactState =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly impact: DeactivationImpact }
    | { readonly kind: 'failed' };

const impactState = (read: Read<DeactivationImpact> | null): ImpactState | null =>
    read === null ? null : read.ok ? { kind: 'ready', impact: read.value } : { kind: 'failed' };

/** Deactivate's question: the web's words and impact preview; its button waits for the preview. */
function DeactivateBody({
    store,
    person,
    self,
    onConfirm,
    onCancel,
}: {
    store: PeopleAdmin;
    person: RosterPerson;
    self: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const say = useSay();
    const intro = deactivateIntro(person, self);
    const [state, setState] = useState<ImpactState>({ kind: 'loading' });
    const [reads, setReads] = useState(0);
    useEffect(() => {
        let live = true;
        void store.impact(person.id).then((read) => {
            const next = impactState(read);
            if (live && next !== null) {
                setState(next);
            }
        });
        return () => {
            live = false;
        };
    }, [store, person.id, reads]);
    const view = state.kind === 'ready' ? impactView(state.impact, person) : null;
    return (
        <View className="gap-3">
            {intro.body.map((part, index) => (
                <Text key={index} testID={`person-deactivate-body-${index}`}>
                    {say(part)}
                </Text>
            ))}
            {state.kind === 'loading' ? (
                <Text tone="muted" testID="person-deactivate-loading">
                    {say(intro.loading)}
                </Text>
            ) : state.kind === 'failed' ? (
                <View className="gap-2">
                    <Text tone="destructive" testID="person-deactivate-failed">
                        {say(intro.failed)}
                    </Text>
                    <Button
                        variant="secondary"
                        label={say(PEOPLE_PAGE.tryAgain)}
                        onPress={() => {
                            setState({ kind: 'loading' });
                            setReads((count) => count + 1);
                        }}
                        testID="person-deactivate-try-again"
                    />
                </View>
            ) : view === null ? null : (
                <View className="gap-3" testID="person-deactivate-impact">
                    {view.refusal === null ? null : (
                        <Banner tone="warning" testID="person-deactivate-refusal">
                            {say(view.refusal)}
                        </Banner>
                    )}
                    {view.keysTitle === null ? null : (
                        <View className="gap-1" testID="person-deactivate-keys">
                            <Text tone="destructive" weight="medium">
                                {`${say(view.keysTitle)} ${say(keysMadeLine(view.keys.length, person))}`}
                            </Text>
                            {view.keys.map((key) => (
                                <Text key={key.name} variant="footnote" tone="destructive">
                                    {`${key.name}: ${say(key.note)}`}
                                </Text>
                            ))}
                        </View>
                    )}
                    <ImpactList title={say(view.endsTitle)} lines={view.ends} testID="person-deactivate-ends" />
                    <ImpactList title={say(view.ownedTitle)} lines={view.owned} testID="person-deactivate-owned" />
                    {view.ownedNote === null ? null : (
                        <Text variant="footnote" tone="muted">
                            {say(view.ownedNote)}
                        </Text>
                    )}
                    {view.nothingElse === null ? null : (
                        <Text tone="muted" testID="person-deactivate-nothing">
                            {say(view.nothingElse)}
                        </Text>
                    )}
                </View>
            )}
            <Button
                variant="destructive"
                label={say(intro.confirm)}
                onPress={onConfirm}
                disabled={state.kind !== 'ready' || state.impact.refusal !== null}
                testID="person-deactivate-sheet-confirm"
            />
            <Button
                variant="secondary"
                label={say(PEOPLE_PAGE.cancel)}
                onPress={onCancel}
                testID="person-deactivate-sheet-cancel"
            />
        </View>
    );
}

function ImpactList({
    title,
    lines,
    testID,
}: {
    title: string;
    lines: readonly { readonly what: Words; readonly outcome: Words }[];
    testID: string;
}) {
    const say = useSay();
    if (lines.length === 0) {
        return null;
    }
    return (
        <View className="gap-1" testID={testID}>
            <Text accessibilityRole="header" weight="medium">
                {title}
            </Text>
            {lines.map((entry, index) => (
                <Text key={index} variant="footnote">
                    {`${say(entry.what)}: ${say(entry.outcome)}`}
                </Text>
            ))}
        </View>
    );
}
