import { type LegendListRef, LegendList } from '@legendapp/list/react-native';
import type { StaticScreenProps } from '@react-navigation/native';
import { type ComponentRef, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ErdenProject } from '@socio/shared/erden/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useLanguage, useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useBarInset } from '../navigation/bar-inset';
import { useNativeBar } from '../navigation/native-bar';
import { useFirstFrameWithData } from '../platform/cold-start';
import { editHref, editsOnWeb, projectRow, TOO_LONG, wordsRows } from '../shell/erden';
import { erdenScreen } from '../shell/last-screen';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { MENU_TAKES_TAP } from '../shell/native-menu';
import { Text, usePullToRefresh } from '../ui';
import { EmptyState, useWayBack } from '../ui/empty-state';

import { type Copy, CopyLine, together, useErdenCopy, WithErden } from './erden-parts';
import { WordsRowView } from './erden-words';
import { useOpenLink } from './open-link';
import { StatusBanners, useRememberScreen } from './shell-parts';

// One Erden project, the `ErdenProject` route at the web's `/erden/:id`: what its files say in words,
// all of it, nothing folded. A tap on another word scrolls to it, and a screen reader goes with it.
// What the phone holds shows at once and offline. To read only: whoever may change it has
// Edit on the web in the bar's menu.

const MODULE = moduleEntry(MODULE_IDS.erden);

export function ErdenProjectScreen({ route }: StaticScreenProps<{ id: string }>) {
    const { id } = route.params;
    // A link to another project reuses this screen: keyed, so nothing of one is left over the next.
    return useHasWorkspaceScope() ? (
        <WithErden route="ErdenProject">
            <Project key={id} id={id} />
        </WithErden>
    ) : null;
}

function Project({ id }: { id: string }) {
    const say = useSay();
    const project = useErdenCopy('project', (copies) => copies.project(id));
    // Gone, it isn't the last screen any more: the next start opens the list.
    useRememberScreen(project.gone ? 'Erden' : erdenScreen(id));
    // The app can start on it (`restoreErdenProjectAction`): then its first frame is the one timed, not Home's.
    useFirstFrameWithData('ErdenProject', project.value !== null);
    const openLink = useOpenLink();
    const title = project.value?.name ?? say(moduleTitleLine(MODULE));
    const edits = project.value !== null && !project.gone && editsOnWeb(project.value);
    useNativeBar({
        title,
        tone: MODULE.tone,
        right: edits
            ? [
                  {
                      id: 'erden-project-menu',
                      label: say(erden('list.more', { name: title })),
                      symbol: 'ellipsis',
                      icon: 'ellipsis',
                      iconOnly: true,
                      onPress: MENU_TAKES_TAP,
                      menu: {
                          actions: [{ name: 'edit', label: say(erdenPhone('project.edit')), icon: 'safari' }],
                          onAction: () => openLink(editHref(id), { web: true }),
                      },
                  },
              ]
            : [],
    });
    const back = useWayBack('ErdenProject');
    if (project.value !== null) {
        return <Words project={project.value} copy={project} />;
    }
    return (
        <View testID="erden-project-screen" className="flex-1 bg-screen p-4" collapsable={false}>
            <Unread copy={project} back={back} />
        </View>
    );
}

/** No copy of the project: it is being read, wasn't, or isn't there. */
function Unread({ copy, back }: { copy: Copy<ErdenProject>; back: ReturnType<typeof useWayBack> }) {
    const say = useSay();
    const inset = useBarInset();
    return (
        <View className="gap-4" style={{ paddingTop: inset }}>
            {copy.gone ? (
                <EmptyState headline={say(erdenPhone('project.gone'))} action={back} testID="erden-project-gone" />
            ) : copy.failed ? (
                <CopyLine copy={copy} failed="project.failed" testID="erden-project" />
            ) : (
                <Text tone="muted" testID="erden-project-loading">
                    {say(erdenPhone('project.loading'))}
                </Text>
            )}
        </View>
    );
}

function Words({ project, copy }: { project: ErdenProject; copy: Copy<ErdenProject> }) {
    const say = useSay();
    const language = useLanguage();
    const insets = useSafeAreaInsets();
    const barInset = useBarInset();
    const reduceMotion = useReducedMotion();
    const { id, revision } = project;
    const read = useErdenCopy(`${revision}/${language}`, (copies) => copies.words(id, revision, language));
    // The last words stay up while a newer save's are read, so the page keeps its place, with when they
    // were read themselves.
    const [last, setLast] = useState(read);
    if (read.value !== null && (read.value !== last.value || read.fetchedAt !== last.fetchedAt)) {
        setLast(read);
    }
    const shown = read.value ?? last.value;
    const status =
        shown === null
            ? copy
            : together(copy, read.value === null ? { ...last, failed: read.failed || read.gone, gone: false } : read);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([copy.again(), read.again()]);
    });
    const list = useRef<LegendListRef>(null);
    const names = useRef(new Map<number, ComponentRef<typeof View>>());
    const [reached, setReached] = useState<number | null>(null);
    const words = shown?.words;
    const rows = words ? wordsRows(say, words) : [];
    const goTo = async (word: number) => {
        const index = rows.findIndex((row) => row.kind === 'word' && row.word === word);
        setReached(word);
        // UIKit's inset for the tab bar, which the list doesn't see: without it a jump to a word near the
        // end stops short by as much.
        list.current?.reportContentInset({ bottom: Platform.OS === 'ios' ? insets.bottom : 0 });
        // To the top below the bar, the last one too, which the list would otherwise put at its end.
        await list.current
            ?.scrollToIndex({ index, animated: !reduceMotion, viewOffset: barInset + 8, viewPosition: 0 })
            .catch(() => {});
        const name = names.current.get(word);
        if (name !== undefined) {
            AccessibilityInfo.sendAccessibilityEvent(name, 'focus');
        }
    };
    return (
        <View testID="erden-project-screen" className="flex-1 bg-screen" collapsable={false}>
            <LegendList
                ref={list}
                data={rows}
                keyExtractor={(row) => row.key}
                extraData={reached}
                recycleItems={false}
                estimatedItemSize={160}
                contentInsetAdjustmentBehavior="automatic"
                // UIKit's inset for the bar, which the list doesn't see: a jump may go above its content's start.
                contentInsetStartAdjustment={barInset}
                refreshControl={refreshControl}
                contentContainerStyle={{
                    paddingHorizontal: 16,
                    paddingTop: 16,
                    paddingBottom: 16 + (Platform.OS === 'ios' ? 0 : insets.bottom),
                }}
                ListHeaderComponent={
                    <View className="gap-4 pb-4">
                        <StatusBanners />
                        <CopyLine copy={status} failed="project.failed" testID="erden-project" />
                        {project.archivedAt === null ? null : (
                            <Text variant="footnote" tone="muted" testID="erden-project-archived">
                                {projectRow(say, project).line}
                            </Text>
                        )}
                        {shown === null ? <CopyLine copy={read} failed="words.failed" testID="erden-words" /> : null}
                        {words === null ? <Text testID="erden-words-too-long">{say(TOO_LONG)}</Text> : null}
                        {words === undefined && !read.failed && !read.gone ? (
                            <Text tone="muted" testID="erden-words-loading">
                                {say(erdenPhone('project.loading'))}
                            </Text>
                        ) : null}
                    </View>
                }
                renderItem={({ item }) => (
                    <WordsRowView
                        row={item}
                        reached={item.kind === 'word' && item.word === reached}
                        goTo={(word) => void goTo(word)}
                        nameRef={(view) => {
                            if (item.kind !== 'word') {
                                return;
                            }
                            if (view === null) {
                                names.current.delete(item.word);
                            } else {
                                names.current.set(item.word, view);
                            }
                        }}
                    />
                )}
                testID="erden-words"
            />
        </View>
    );
}
