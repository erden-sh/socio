import { type LegendListRef, LegendList } from '@legendapp/list/react-native';
import type { StaticScreenProps } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { type ComponentRef, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { erdenFilesInOrder, type ErdenProject, type ErdenProjectSave } from '@socio/shared/erden/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useLanguage, useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useBarInset } from '../navigation/bar-inset';
import { useNativeBar } from '../navigation/native-bar';
import { useFirstFrameWithData } from '../platform/cold-start';
import {
    editHref,
    editsOnWeb,
    type LineRow,
    lineRows,
    projectRow,
    savedLine,
    type WordsRow,
    wordsRows,
} from '../shell/erden';
import { erdenScreen } from '../shell/last-screen';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { MENU_TAKES_TAP } from '../shell/native-menu';
import { Button, SegmentedControl, Text, usePullToRefresh } from '../ui';
import { announce } from '../ui/announce';
import { EmptyState, useWayBack } from '../ui/empty-state';
import { useAnnouncement } from '../ui/use-announcement';

import { CodeLine, FilePicker } from './erden-file';
import { type Copy, CopyLine, together, useErdenCopy, WithErden } from './erden-parts';
import { WordsRowView } from './erden-words';
import { useOpenLink } from './open-link';
import { ListRow, StatusBanners, useRememberScreen } from './shell-parts';

// One Erden project, the `ErdenProject` route at the web's `/erden/:id`: what its files say in words,
// all of it, nothing folded, and the files themselves, one at a time. A tap on another word scrolls to
// it, and a screen reader goes with it. A tap on a save shows both as that save left them. What the phone holds shows at once and offline. To read only:
// whoever may change it has Edit on the web in the bar's menu, beside Copy file.

const MODULE = moduleEntry(MODULE_IDS.erden);

const PARTS = ['words', 'files', 'saves'] as const;
type Part = (typeof PARTS)[number];
const PART_NAMES = { words: 'project.words', files: 'project.files', saves: 'saves.title' } as const;

type SaveRow = ErdenProjectSave & {
    readonly kind: 'save';
    readonly key: string;
    readonly newest: boolean;
};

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
    /** The earlier save someone reads; none: the newest, whatever is saved meanwhile. */
    const [save, setSave] = useState<ErdenProjectSave | null>(null);
    const earlier = useErdenCopy(`save/${save?.revision}`, (copies) =>
        save === null ? null : copies.save(id, save.revision),
    );
    const source = save === null ? project : earlier;
    const files = erdenFilesInOrder(source.value?.files ?? {});
    const file = files.includes(chosen) ? chosen : files[0];
    const text = file === undefined ? undefined : source.value?.files[file];
    const openLink = useOpenLink();
    const copyFile = () => {
        Clipboard.setStringAsync(text ?? '').then(
            () => announce(say(erden('file.copied'))),
            () => announce(say(erden('file.copy-failed'))),
        );
    };
    const edits = save === null && project.value !== null && !project.gone && editsOnWeb(project.value);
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
                // Another save's words aren't this one's: none of them stay up.
                key={save?.revision ?? 'newest'}
                project={project.value}
                copy={project}
                save={save}
                source={source}
                openSave={(one) => {
                    setSave(one);
                    setPart('words');
                }}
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
            <NoProject copy={project} back={back} />
        </View>
    );
}

/** No copy of the project: it is being read, wasn't, or isn't there. */
function NoProject({ copy, back }: { copy: Copy<ErdenProject>; back: ReturnType<typeof useWayBack> }) {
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

/** A copy that isn't there yet, on a page that has something else to show. */
function Unread({ copy, failed, testID }: { copy: Copy<unknown>; failed: string; testID: string }) {
    const say = useSay();
    if (copy.value !== null) {
        return null;
    }
    return copy.failed || copy.gone ? (
        <CopyLine copy={copy} failed={failed} testID={testID} />
    ) : (
        <Text tone="muted" testID={`${testID}-loading`}>
            {say(erdenPhone('project.loading'))}
        </Text>
    );
}

/** Says that what follows isn't how the project is now, and leads back. */
function EarlierSave({ save, back }: { save: ErdenProjectSave; back: () => void }) {
    const say = useSay();
    const line = `${say(erden('earlier.line'))} ${savedLine(save)}`;
    // Said as the save opens: what it shows looks like the project itself.
    useAnnouncement(line, { onAppear: true, shown: false });
    return (
        <View className="items-start gap-1 rounded-xl bg-secondary px-4 py-3" testID="erden-earlier">
            <Text variant="subheadline">{line}</Text>
            {/* The button's words line up with the text over them. */}
            <View className="-ml-3">
                <Button variant="ghost" label={say(erden('earlier.back'))} onPress={back} testID="erden-earlier-back" />
            </View>
        </View>
    );
}

/** A save: when, and who made it. */
function SaveLine({ row, open }: { row: SaveRow; open: () => void }) {
    const say = useSay();
    const when = savedLine(row);
    const who = row.savedByName ?? say(erden('saves.someone'));
    const newest = row.newest ? say(erden('saves.newest')) : null;
    return (
        <ListRow
            first={row.newest}
            testID={`erden-${row.key}`}
            title={when}
            titleLines={2}
            subtitle={who}
            subtitleLines={2}
            trailing={
                newest === null ? undefined : (
                    <Text variant="footnote" tone="muted">
                        {newest}
                    </Text>
                )
            }
            accessibilityLabel={[when, who, newest].filter((part) => part !== null).join(', ')}
            onPress={open}
        />
    );
}

function Reading(props: {
    project: ErdenProject;
    copy: Copy<ErdenProject>;
    /** The earlier save that shows, and its files; the project's own without one. */
    save: ErdenProjectSave | null;
    source: Copy<ErdenProject>;
    openSave: (save: ErdenProjectSave | null) => void;
    part: Part;
    setPart: (part: Part) => void;
    files: readonly string[];
    file: string | undefined;
    openFile: (file?: string) => void;
}) {
    const { project, copy, save, source, part, files, file, openFile } = props;
    const say = useSay();
    const language = useLanguage();
    const insets = useSafeAreaInsets();
    const barInset = useBarInset();
    const reduceMotion = useReducedMotion();
    const { id } = project;
    const revision = save?.revision ?? project.revision;
    const saves = useErdenCopy('saves', (copies) => copies.saves(id));
    const read = useErdenCopy(`${revision}/${language}`, (copies) => copies.words(id, revision, language));
    // The last words stay up while a newer save's are read, so the page keeps its place, with when they
    // were read themselves.
    const [last, setLast] = useState(read);
    if (read.value !== null && (read.value !== last.value || read.fetchedAt !== last.fetchedAt)) {
        setLast(read);
    }
    const shown = read.value ?? last.value;
    const status =
        shown === null || part !== 'words'
            ? copy
            : together(copy, read.value === null ? { ...last, failed: read.failed || read.gone, gone: false } : read);
    const refreshControl = usePullToRefresh(async () => {
        await Promise.all([copy.again(), read.again(), saves.again()]);
    });
    const list = useRef<LegendListRef>(null);
    const names = useRef(new Map<number, ComponentRef<typeof View>>());
    const [reached, setReached] = useState<number | null>(null);
    const words = shown?.words;
    // The files stand in for words that take too long to put together, as on the web.
    const reading = part === 'files' || (part === 'words' && words === null) ? file : undefined;
    const lines = lineRows(reading === undefined ? '' : source.value!.files[reading]!);
    const rows = ((): (WordsRow | LineRow | SaveRow)[] => {
        if (part === 'saves') {
            return (saves.value ?? []).map((one, i) => ({
                ...one,
                kind: 'save',
                key: `save-${one.revision}`,
                newest: i === 0,
            }));
        }
        return reading !== undefined ? lines : words && file !== undefined ? wordsRows(say, words) : [];
    })();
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
                key={reading ?? part}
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
                        {save === null ? null : <EarlierSave save={save} back={() => props.openSave(null)} />}
                        <SegmentedControl
                            options={PARTS.map((value) => ({ value, label: say(erden(PART_NAMES[value])) }))}
                            selected={part}
                            onSelect={props.setPart}
                            accessibilityLabel={say(erden('project.views'))}
                            testID="erden-parts"
                        />
                        {part === 'saves' ? (
                            <Unread copy={saves} failed="saves.failed" testID="erden-saves" />
                        ) : source.value === null ? (
                            <Unread copy={source} failed="project.failed" testID="erden-save" />
                        ) : file === undefined ? (
                            <Text tone="muted" testID="erden-no-files">
                                {say(erden('project.no-files'))}
                            </Text>
                        ) : null}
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
                    item.kind === 'save' ? (
                        <SaveLine row={item} open={() => props.openSave(item.newest ? null : item)} />
                    ) : item.kind === 'line' ? (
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
