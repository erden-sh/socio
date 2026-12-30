import { type LegendListRef, LegendList } from '@legendapp/list/react-native';
import type { StaticScreenProps } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { type ComponentRef, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { erdenFilesInOrder, type ErdenProject } from '@socio/shared/erden/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useLanguage, useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useBarInset } from '../navigation/bar-inset';
import { useNativeBar } from '../navigation/native-bar';
import { useFirstFrameWithData } from '../platform/cold-start';
import { editHref, editsOnWeb, type LineRow, lineRows, projectRow, type WordsRow, wordsRows } from '../shell/erden';
import { erdenScreen } from '../shell/last-screen';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { MENU_TAKES_TAP } from '../shell/native-menu';
import { SegmentedControl, Text, usePullToRefresh } from '../ui';
import { announce } from '../ui/announce';
import { EmptyState, useWayBack } from '../ui/empty-state';

import { CodeLine, FilePicker } from './erden-file';
import { type Copy, CopyLine, together, useErdenCopy, WithErden } from './erden-parts';
import { WordsRowView } from './erden-words';
import { useOpenLink } from './open-link';
import { StatusBanners, useRememberScreen } from './shell-parts';

// One Erden project, the `ErdenProject` route at the web's `/erden/:id`: what its files say in words,
// all of it, nothing folded, and the files themselves, one at a time. A tap on another word scrolls to
// it, and a screen reader goes with it. What the phone holds shows at once and offline. To read only:
// whoever may change it has Edit on the web in the bar's menu, beside Copy file.

const MODULE = moduleEntry(MODULE_IDS.erden);

const PARTS = ['words', 'files'] as const;
type Part = (typeof PARTS)[number];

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
    /** Which part shows, and the file someone chose. */
    const [part, setPart] = useState<Part>('words');
    const [chosen, setChosen] = useState('');
    const files = project.value === null ? [] : erdenFilesInOrder(project.value.files);
    const file = files.includes(chosen) ? chosen : files[0];
    const text = file === undefined ? undefined : project.value?.files[file];
    const openLink = useOpenLink();
    const copyFile = () => {
        Clipboard.setStringAsync(text ?? '').then(
            () => announce(say(erden('file.copied'))),
            () => announce(say(erden('file.copy-failed'))),
        );
    };
    const edits = project.value !== null && !project.gone && editsOnWeb(project.value);
    const actions = [
        ...(part === 'files' && text !== undefined ? [{ name: 'copy', label: say(erdenPhone('file.copy')) }] : []),
        ...(edits ? [{ name: 'edit', label: say(erdenPhone('project.edit')), icon: 'safari' }] : []),
    ];
    const title = project.value?.name ?? say(moduleTitleLine(MODULE));
    useNativeBar({
        title,
        tone: MODULE.tone,
        right: actions.length
            ? [
                  {
                      id: 'erden-project-menu',
                      label: say(erden('list.more', { name: title })),
                      symbol: 'ellipsis',
                      icon: 'ellipsis',
                      iconOnly: true,
                      onPress: MENU_TAKES_TAP,
                      menu: {
                          actions,
                          onAction: (name) => (name === 'copy' ? copyFile() : openLink(editHref(id), { web: true })),
                      },
                  },
              ]
            : [],
    });
    const back = useWayBack('ErdenProject');
    if (project.value !== null) {
        return (
            <Reading
                project={project.value}
                copy={project}
                part={part}
                setPart={setPart}
                files={files}
                file={file}
                openFile={(name) => {
                    setChosen(name ?? files[0] ?? '');
                    setPart('files');
                }}
            />
        );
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

function Reading(props: {
    project: ErdenProject;
    copy: Copy<ErdenProject>;
    part: Part;
    setPart: (part: Part) => void;
    files: readonly string[];
    file: string | undefined;
    openFile: (file?: string) => void;
}) {
    const { project, copy, part, files, file, openFile } = props;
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
        shown === null || part === 'files'
            ? copy
            : together(copy, read.value === null ? { ...last, failed: read.failed || read.gone, gone: false } : read);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([copy.again(), read.again()]);
    });
    const list = useRef<LegendListRef>(null);
    const names = useRef(new Map<number, ComponentRef<typeof View>>());
    const [reached, setReached] = useState<number | null>(null);
    const words = shown?.words;
    // The files stand in for words that take too long to put together, as on the web.
    const reading = part === 'files' || words === null ? file : undefined;
    const lines = lineRows(reading === undefined ? '' : project.files[reading]!);
    const rows: (WordsRow | LineRow)[] =
        reading !== undefined ? lines : part === 'words' && words && file !== undefined ? wordsRows(say, words) : [];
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
                // Another part or file starts at its top.
                key={reading ?? 'words'}
                ref={list}
                data={rows}
                keyExtractor={(row) => row.key}
                extraData={reached}
                recycleItems={false}
                estimatedItemSize={reading === undefined ? 160 : 20}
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
                        {file === undefined ? (
                            <Text tone="muted" testID="erden-no-files">
                                {say(erden('project.no-files'))}
                            </Text>
                        ) : (
                            <SegmentedControl
                                options={PARTS.map((value) => ({ value, label: say(erden(`project.${value}`)) }))}
                                selected={part}
                                onSelect={props.setPart}
                                accessibilityLabel={say(erden('project.views'))}
                                testID="erden-parts"
                            />
                        )}
                        {part === 'words' && file !== undefined ? (
                            <>
                                {shown === null ? (
                                    <CopyLine copy={read} failed="words.failed" testID="erden-words" />
                                ) : null}
                                {words === null ? (
                                    <Text testID="erden-words-too-long">{say(erden('words.too-long'))}</Text>
                                ) : null}
                                {words === undefined && !read.failed && !read.gone ? (
                                    <Text tone="muted" testID="erden-words-loading">
                                        {say(erdenPhone('project.loading'))}
                                    </Text>
                                ) : null}
                            </>
                        ) : null}
                        {reading === undefined ? null : <FilePicker files={files} file={reading} open={openFile} />}
                    </View>
                }
                ListFooterComponent={
                    reading === undefined ? null : (
                        <Text variant="footnote" tone="muted" selectable className="pt-4" testID="erden-address">
                            {`${say(erden('project.address'))} ${project.namespace}`}
                        </Text>
                    )
                }
                renderItem={({ item }) =>
                    item.kind === 'line' ? (
                        <CodeLine row={item} digits={String(lines.length).length} />
                    ) : (
                        <WordsRowView
                            row={item}
                            reached={item.kind === 'word' && item.word === reached}
                            goTo={(word) => void goTo(word)}
                            openFile={openFile}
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
                    )
                }
                testID="erden-reading"
            />
        </View>
    );
}
