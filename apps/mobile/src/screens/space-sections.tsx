import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useSay } from '../i18n/use-t';
import { useSpaceSection } from '../live';
import { OPENS_PAGE } from '../shell/space-library';
import {
    MEMORY_EMPTY,
    MEMORY_IN_USE,
    memoryOnTheWeb,
    type MemoryRow,
    memoryView,
    OPEN_ON_THE_WEB,
    radarView,
    SECTION_LOADING,
    type SectionStatus,
    sectionStatus,
    SPACE_TABS,
    SPACE_TABS_LABEL,
    spaceSectionPath,
    type SpaceTab,
} from '../shell/space-sections';
import { APPROVE, REJECT } from '../shell/space-settings';
import type { ProposalDecision } from '../sync/space-admin';
import type { SpaceSectionName } from '../sync/space-sections';
import { Button, SegmentedControl, Text } from '../ui';
import { cx } from '../ui/cx';

import { useOpenLink } from './open-link';
import { ListRow, Section } from './shell-parts';
import type { SpaceAdmin } from './space-admin-flow';

// A Space's tabs and its radar and memory (view models in
// src/shell/space-sections.ts). Each tab holds its section while it
// shows (`useSpaceSection`): the phone's last copy first, then the server's.
// The memory's editors approve or reject a proposal (the screen's
// `useSpaceAdmin`, online only); everything else in it is read-only here.
// Their words are keys of `app.spaces` and the web's `spaces.memory`, said
// here with `useSay`. Settings is screens/space-settings.tsx.

/** Pages, Memory, Radar and Settings, the web's space-tabs.tsx: the platform's segmented control. */
export function SpaceTabs({ tab, onTab }: { tab: SpaceTab; onTab: (tab: SpaceTab) => void }) {
    const say = useSay();
    return (
        <SegmentedControl
            options={SPACE_TABS.map((item) => ({
                value: item.id,
                label: say(item.label),
                testID: `space-tab-${item.id}`,
            }))}
            selected={tab}
            onSelect={onTab}
            accessibilityLabel={say(SPACE_TABS_LABEL)}
            testID="space-tabs"
        />
    );
}

/** Loading or "Open it once you're online" while a section has no copy; null once it has one. */
function SectionPlaceholder(props: { section: SpaceSectionName; status: SectionStatus }) {
    const { status, section } = props;
    const say = useSay();
    if (status.kind === 'loading') {
        return (
            <Text tone="muted" variant="footnote" testID={`space-${section}-loading`}>
                {say(SECTION_LOADING[section])}
            </Text>
        );
    }
    return status.kind === 'offline' ? (
        <Text variant="subheadline" tone="muted" testID={`space-${section}-offline`}>
            {say(status.line)}
        </Text>
    ) : null;
}

/** "Updated …" over an older copy, when the last read failed. */
function UpdatedNote({ section, status }: { section: SpaceSectionName; status: SectionStatus }) {
    const say = useSay();
    return status.kind === 'shown' && status.note !== null ? (
        <Text variant="footnote" tone="muted" testID={`space-${section}-updated`}>
            {say(status.note)}
        </Text>
    ) : null;
}

/** The radar: recent changes, open decisions and stale pages, each row opening its page. */
export function RadarTab({
    spaceId,
    onOpen,
    folders,
}: {
    spaceId: string;
    onOpen: (pageId: string) => void;
    /** The Space's folders the phone holds (CB-426): no excerpt of their hidden bodies. */
    folders: ReadonlySet<string>;
}) {
    const state = useSpaceSection(spaceId, 'radar');
    const say = useSay();
    const status = sectionStatus(state);
    const value = state.value;
    if (value?.section !== 'radar') {
        return <SectionPlaceholder section="radar" status={status} />;
    }
    const view = radarView(value.radar, folders);
    return (
        <>
            <UpdatedNote section="radar" status={status} />
            <Text variant="footnote" tone="muted" testID="space-radar-scope">
                {say(view.scope)}
            </Text>
            {view.sections.map((section) =>
                section.rows.length === 0 ? (
                    <View key={section.id} className="gap-2" testID={`space-radar-${section.id}-empty`}>
                        <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                            {say(section.title)}
                        </Text>
                        <Text variant="footnote" tone="muted">
                            {say(section.empty)}
                        </Text>
                    </View>
                ) : (
                    <Section key={section.id} title={say(section.title)} testID={`space-radar-${section.id}`}>
                        {section.rows.map((row, index) => (
                            <ListRow
                                key={row.id}
                                first={index === 0}
                                testID={`space-radar-${section.id}-${row.id}`}
                                leadingSize={0}
                                title={say(row.title)}
                                subtitle={row.excerpt}
                                subtitleLines={2}
                                meta={
                                    // Its own line, as a page's "Edited Nov 3" in Recent: a long excerpt can't push it out.
                                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                                        {say(row.meta)}
                                    </Text>
                                }
                                accessibilityLabel={row.label.map(say).join(', ')}
                                accessibilityHint={say(OPENS_PAGE)}
                                onPress={() => onOpen(row.id)}
                            />
                        ))}
                    </Section>
                ),
            )}
        </>
    );
}

/** An editor's Approve and Reject under a proposal, as the web's: Approve first, Reject quiet. */
export function DecideButtons(props: {
    id: string;
    busy: string | null;
    onDecide: (decision: ProposalDecision) => void;
}) {
    const say = useSay();
    const mine = props.busy === `decide:${props.id}`;
    return (
        <View className="flex-row gap-2 pt-1" testID={`space-memory-decide-${props.id}`}>
            <Button
                label={say(APPROVE)}
                busy={mine}
                disabled={props.busy !== null && !mine}
                onPress={() => props.onDecide('approve')}
                testID={`space-memory-approve-${props.id}`}
            />
            <Button
                variant="ghost"
                label={say(REJECT)}
                disabled={props.busy !== null}
                onPress={() => props.onDecide('reject')}
                testID={`space-memory-reject-${props.id}`}
            />
        </View>
    );
}

function MemoryCard(props: { row: MemoryRow; first: boolean; dashed: boolean; decide?: ReactNode }) {
    const { row, first, dashed } = props;
    const say = useSay();
    return (
        <View
            testID={`space-memory-${row.id}`}
            className={cx(
                'gap-1 p-3',
                !first && (dashed ? 'border-t border-dashed border-border' : 'border-t border-border'),
            )}
        >
            <View accessible accessibilityLabel={row.label.map(say).join(', ')} className="gap-1">
                {row.changes === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {say(row.changes)}
                    </Text>
                )}
                <Text>{row.text}</Text>
                {row.version === null ? null : (
                    <Text variant="footnote" weight="medium" tone="muted">
                        {say(row.version)}
                    </Text>
                )}
                <Text variant="footnote" tone="muted">
                    {say(row.proposed)}
                </Text>
                {row.approved === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {say(row.approved)}
                    </Text>
                )}
            </View>
            {props.decide}
        </View>
    );
}

/** The memory: who reads it, the proposals waiting (an editor's Approve and Reject), the entries in use. */
export function MemoryTab({ spaceId, isPrivate, admin }: { spaceId: string; isPrivate: boolean; admin: SpaceAdmin }) {
    const state = useSpaceSection(spaceId, 'memory');
    const openLink = useOpenLink();
    const say = useSay();
    const status = sectionStatus(state);
    const value = state.value;
    if (value?.section !== 'memory') {
        return <SectionPlaceholder section="memory" status={status} />;
    }
    const view = memoryView(value.memory, isPrivate);
    // The server's word on who approves, as the web's `state.access`.
    const editor = value.memory.access === 'editor';
    return (
        <>
            <UpdatedNote section="memory" status={status} />
            <Text variant="footnote" tone="muted" testID="space-memory-audience">
                {view.audience.map(say).join(' ')}
            </Text>
            {view.proposals.length === 0 ? null : (
                <Section title={say(view.proposalsTitle)} testID="space-memory-proposals">
                    {view.proposals.map((row, index) => (
                        <MemoryCard
                            key={row.id}
                            row={row}
                            first={index === 0}
                            dashed
                            decide={
                                editor ? (
                                    <DecideButtons
                                        id={row.id}
                                        busy={admin.busy}
                                        onDecide={(decision) => admin.decide(row.id, decision)}
                                    />
                                ) : undefined
                            }
                        />
                    ))}
                </Section>
            )}
            {admin.notice?.place === 'memory' ? (
                <Text variant="footnote" tone="muted" testID="space-memory-notice">
                    {say(admin.notice.line)}
                </Text>
            ) : null}
            {view.entries.length === 0 ? (
                <View className="gap-2" testID="space-memory-empty">
                    <Text accessibilityRole="header" variant="footnote" weight="medium" tone="muted">
                        {say(MEMORY_IN_USE)}
                    </Text>
                    <Text variant="footnote" tone="muted">
                        {say(MEMORY_EMPTY)}
                    </Text>
                </View>
            ) : (
                <Section title={say(MEMORY_IN_USE)} testID="space-memory-entries">
                    {view.entries.map((row, index) => (
                        <MemoryCard key={row.id} row={row} first={index === 0} dashed={false} />
                    ))}
                </Section>
            )}
            <View className="items-start gap-2">
                <Text variant="footnote" tone="muted">
                    {say(memoryOnTheWeb(editor))}
                </Text>
                <Button
                    variant="secondary"
                    label={say(OPEN_ON_THE_WEB)}
                    onPress={() => openLink(spaceSectionPath(spaceId, 'memory'))}
                    testID="space-memory-web"
                />
            </View>
        </>
    );
}
