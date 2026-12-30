import { type StaticScreenProps, useNavigation } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { type ComponentRef, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';

import { erdenFilesInOrder, type ErdenProject, type ErdenProjectSave } from '@socio/shared/erden/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { NEEDS_CONNECTION } from '../chat/approval-card';
import { useLanguage, useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useBarInset } from '../navigation/bar-inset';
import { useNativeBar } from '../navigation/native-bar';
import { useFirstFrameWithData } from '../platform/cold-start';
import {
    checkLine,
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
import type { Asked } from '../sync/erden-check';
import { Button, SegmentedControl, Text, usePullToRefresh } from '../ui';
import { announce } from '../ui/announce';
import { EmptyState, useWayBack } from '../ui/empty-state';
import { useAnnouncement } from '../ui/use-announcement';

import { UndoToast } from './action-menu';
import { CheckCard, useCheck } from './erden-check';
import { CodeLine, FilePicker } from './erden-file';
import { type Copy, CopyLine, together, useErdenCopy, WithErden } from './erden-parts';
import { WordsRowView } from './erden-words';
import { JumpList, type JumpListRef } from './jump-list';
import { useOpenLink } from './open-link';
import { ListRow, StatusBanners, useRememberScreen } from './shell-parts';

// One Erden project, the `ErdenProject` route at the web's `/erden/:id`: what its files say in words,
// all of it, nothing folded, and the files themselves, one at a time. A tap on another word scrolls to
// it, and a screen reader goes with it. A tap on a save shows both as that save left them. What the phone holds shows at once and offline. To read only:
// whoever may change it has Check and Edit on the web in the bar's menu, beside Copy file.

const MODULE = moduleEntry(MODULE_IDS.erden);

const PARTS = ['words', 'files', 'saves'] as const;
type Part = (typeof PARTS)[number];
const PART_NAMES = { words: 'project.words', files: 'project.files', saves: 'saves.title' } as const;

interface Place {
    readonly file: string;
    readonly line: number;
}

type SaveRow = ErdenProjectSave & {
    readonly kind: 'save';
    readonly key: string;
    readonly first: boolean;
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

/** The words of a project's save, in the reader's language. `of`: what is read, one save or the newest. */
function useWords(id: string, revision: number | undefined, of: number | 'newest') {
    const language = useLanguage();
    const read = useErdenCopy(`${revision}/${language}`, (copies) =>
        revision === undefined ? null : copies.words(id, revision, language),
    );
    // The last words stay up while a newer save's are read, so the page keeps its place, with when they
    // were read themselves. Words of one save are never shown for another someone chose.
    const [kept, setKept] = useState({ of, read, revision });
    const moved = read.value !== kept.read.value || read.fetchedAt !== kept.read.fetchedAt;
    if (kept.of !== of || (read.value !== null && moved)) {
        setKept({ of, read, revision });
    }
    const last = kept.of === of ? kept.read : read;
    return {
        read,
        last,
        shown: read.value ?? last.value,
        /** Whether they are still an older save's than the files'. */
        behind: read.value === null && last.value !== null && kept.revision !== revision,
    };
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
    /** The save someone chose; none: the project as it is, whatever is saved meanwhile. */
    const [save, setSave] = useState<ErdenProjectSave | null>(null);
    const earlier = useErdenCopy(`save/${save?.revision}`, (copies) =>
        save === null ? null : copies.save(id, save.revision),
    );
    const source = save === null ? project : earlier;
    const saves = useErdenCopy(`saves/${project.value !== null}`, (copies) =>
        project.value === null ? null : copies.saves(id),
    );
    // The project, its saves and the save that shows are read apart, and any of them may be the first to
    // know of a newer one. Known once, it stays so.
    const [known, setKnown] = useState(0);
    const newest = Math.max(
        known,
        project.value?.latestRevision ?? 0,
        source.value?.latestRevision ?? 0,
        saves.value?.[0]?.revision ?? 0,
    );
    if (newest > known) {
        setKnown(newest);
    }
    const isEarlier = save !== null && save.revision < newest;
    const words = useWords(id, save?.revision ?? project.value?.revision, save?.revision ?? 'newest');
    const files = erdenFilesInOrder(source.value?.files ?? {});
    const file = files.includes(chosen) ? chosen : files[0];
    // The files stand in for words that take too long to put together, as on the web.
    const reading = part === 'files' || (part === 'words' && words.shown?.words === null) ? file : undefined;
    const text = reading === undefined ? undefined : source.value?.files[reading];
    const openLink = useOpenLink();
    const copyFile = () => {
        Clipboard.setStringAsync(text ?? '').then(
            () => announce(say(erden('file.copied'))),
            () => announce(say(erden('file.copy-failed'))),
        );
    };
    const edits = !isEarlier && project.value !== null && !project.gone && editsOnWeb(project.value);
    const checking = useCheck(id);
    const list = useRef<JumpListRef>(null);
    // The save that shows, which all of a check is about: the question, its answer, what is said of it and
    // the line it leads to. None while the words are still an older save's than the files.
    const revision = part === 'words' && words.behind ? undefined : (save?.revision ?? project.value?.revision);
    /** What an answer finds once it comes: the save that shows by then, none once the page is gone. */
    const now = useRef<{ revision: number | undefined; cardEnd: number }>({ revision: undefined, cardEnd: 0 });
    useEffect(() => {
        const { current } = now;
        current.revision = revision;
        return () => {
            current.revision = undefined;
        };
    }, [revision]);
    const navigation = useNavigation();
    const [toast, setToast] = useState<{ revision: number; text: string; leads: boolean } | null>(null);
    /** The line a problem's link led to. */
    const [sought, setSought] = useState<(Place & { revision: number | undefined }) | null>(null);
    const check = async () => {
        if (revision === undefined) {
            return;
        }
        /** Whether the person still has this save before them, after each wait. */
        const isHere = () => now.current.revision === revision && navigation.isFocused();
        setToast(null);
        const asked = await checking.run(revision, () => {
            if (!isHere()) {
                return false;
            }
            list.current?.toTop();
            announce(say(erden('check.busy')));
            return true;
        });
        if (asked === null || !isHere()) {
            return;
        }
        if (asked === 'offline') {
            setToast({ revision, text: say(NEEDS_CONNECTION), leads: false });
        } else {
            // The page stays where it is: whoever scrolled past the card hears of it there.
            const text = say(checkLine(asked));
            if ((list.current?.scrolledBy() ?? 0) > now.current.cardEnd) {
                setToast({ revision, text, leads: true });
            } else {
                announce(text);
            }
        }
    };
    const menu: Readonly<Record<string, () => void>> = {
        check: () => void check(),
        copy: copyFile,
        edit: () => openLink(editHref(id), { web: true }),
    };
    const actions = [
        // A save without a file has nothing to check.
        ...(project.value?.canCheck && (source.value === null || files.length > 0)
            ? [
                  {
                      name: 'check',
                      label: say(erden('check.check')),
                      icon: 'checkmark.circle',
                      disabled: checking.busy || revision === undefined,
                  },
              ]
            : []),
        ...(text !== undefined ? [{ name: 'copy', label: say(erdenPhone('file.copy')) }] : []),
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
                          onAction: (name) => menu[name]?.(),
                      },
                  },
              ]
            : [],
    });
    const hideToast = useCallback(() => setToast(null), []);
    const back = useWayBack('ErdenProject');
    if (project.value !== null) {
        return (
            <Reading
                // Another save starts at its top, with no word marked.
                key={save?.revision ?? 'newest'}
                project={project.value}
                copy={project}
                save={save}
                source={source}
                saves={saves}
                newest={newest}
                isEarlier={isEarlier}
                openSave={(one) => {
                    const held = project.value?.revision;
                    setSave(one?.revision === newest && newest === held ? null : one);
                    if (one === null || one.revision > (held ?? 0)) {
                        void project.again();
                    }
                    setPart('words');
                    setSought(null);
                    setToast(null);
                }}
                words={words}
                part={part}
                setPart={(next) => {
                    setPart(next);
                    setSought(null);
                }}
                files={files}
                reading={reading}
                openFile={(name) => {
                    setChosen(name ?? files[0] ?? '');
                    setPart('files');
                    setSought(null);
                }}
                list={list}
                asked={checking.of(revision)}
                check={() => void check()}
                checkedAt={(cardEnd) => {
                    now.current.cardEnd = cardEnd;
                }}
                sought={sought?.revision === revision ? sought : null}
                toLine={(place) => {
                    setChosen(place.file);
                    setPart('files');
                    setSought({ ...place, revision });
                }}
                toast={
                    toast === null || toast.revision !== revision ? null : (
                        <UndoToast
                            text={toast.text}
                            {...(toast.leads
                                ? {
                                      action: say(erdenPhone('check.show')),
                                      onAction: () => {
                                          setToast(null);
                                          list.current?.toTop();
                                      },
                                  }
                                : {})}
                            onHide={hideToast}
                        />
                    )
                }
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
            first={row.first}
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
    /** The save that shows, and its files; the project's own without one. */
    save: ErdenProjectSave | null;
    source: Copy<ErdenProject>;
    saves: Copy<readonly ErdenProjectSave[]>;
    /** The newest save the phone knows of, and whether the one that shows came before it. */
    newest: number;
    isEarlier: boolean;
    /** Shows a save; null: the project as it is now, read again. */
    openSave: (save: ErdenProjectSave | null) => void;
    words: ReturnType<typeof useWords>;
    part: Part;
    setPart: (part: Part) => void;
    files: readonly string[];
    /** The file that shows; none: the words do. */
    reading: string | undefined;
    openFile: (file?: string) => void;
    list: RefObject<JumpListRef | null>;
    /** The check of the save that shows, if there was one. */
    asked: Asked | null;
    check: () => void;
    /** Told where the check's card ends on the page. */
    checkedAt: (end: number) => void;
    sought: Place | null;
    toLine: (place: Place) => void;
    toast: ReactNode;
}) {
    const { project, copy, save, source, saves, part, files, reading, openFile, list, asked, sought } = props;
    const { read, last, shown } = props.words;
    const say = useSay();
    // What is said about how fresh it is goes for what shows; until that is there, for the project.
    const showing: Copy<unknown> =
        part === 'saves'
            ? saves
            : part === 'files' || shown === null
              ? source
              : together(
                    source,
                    read.value === null ? { ...last, failed: read.failed || read.gone, gone: false } : read,
                );
    const status = showing.value === null ? copy : showing;
    const refreshControl = usePullToRefresh(async () => {
        // Without a chosen save, the project is the source too.
        await Promise.all([...new Set<Copy<unknown>>([copy, source, read, saves])].map((one) => one.again()));
    });
    const names = useRef(new Map<number, ComponentRef<typeof View>>());
    const [reached, setReached] = useState<number | null>(null);
    const words = shown?.words;
    const lines = lineRows(reading === undefined ? '' : source.value!.files[reading]!);
    const rows = ((): (WordsRow | LineRow | SaveRow)[] => {
        if (part === 'saves') {
            return (saves.value ?? []).map((one, i) => ({
                ...one,
                kind: 'save',
                key: `save-${one.revision}`,
                first: i === 0,
                newest: one.revision === props.newest,
            }));
        }
        return reading !== undefined ? lines : words && files.length > 0 ? wordsRows(say, words) : [];
    })();
    const goTo = async (word: number) => {
        const index = rows.findIndex((row) => row.kind === 'word' && row.word === word);
        setReached(word);
        const arrived = await list.current?.jump(index);
        const name = names.current.get(word);
        if (arrived && name !== undefined) {
            AccessibilityInfo.sendAccessibilityEvent(name, 'focus');
        }
    };
    // A link to a line: its file may only just have opened.
    const line = useRef<ComponentRef<typeof View>>(null);
    const count = lines.length;
    useEffect(() => {
        if (sought !== null && sought.file === reading) {
            void list.current?.jump(Math.min(sought.line, count) - 1).then((arrived) => {
                if (arrived && line.current !== null) {
                    AccessibilityInfo.sendAccessibilityEvent(line.current, 'focus');
                }
            });
        }
    }, [list, sought, reading, count]);
    return (
        <View testID="erden-project-screen" className="flex-1 bg-screen" collapsable={false}>
            <JumpList
                // Another part or file starts at its top.
                key={reading ?? part}
                ref={list}
                data={rows}
                keyExtractor={(row) => row.key}
                extraData={sought ?? reached}
                recycleItems={false}
                estimatedItemSize={reading === undefined ? 160 : 20}
                refreshControl={refreshControl}
                ListHeaderComponent={
                    <View className="gap-4 pb-4">
                        <StatusBanners />
                        <CopyLine copy={status} failed="project.failed" testID="erden-project" />
                        {project.archivedAt === null ? null : (
                            <Text variant="footnote" tone="muted" testID="erden-project-archived">
                                {projectRow(say, project).line}
                            </Text>
                        )}
                        {save === null || !props.isEarlier ? null : (
                            <EarlierSave save={save} back={() => props.openSave(null)} />
                        )}
                        {project.canCheck === false ? (
                            <Text variant="footnote" tone="muted" testID="erden-check-nowhere">
                                {say(erden('check.nowhere'))}
                            </Text>
                        ) : null}
                        {asked === null ? null : (
                            <CheckCard
                                asked={asked}
                                again={props.check}
                                toLine={(file, at) => props.toLine({ file, line: at })}
                                onLayout={({ nativeEvent: { layout } }) => props.checkedAt(layout.y + layout.height)}
                            />
                        )}
                        <SegmentedControl
                            options={PARTS.map((value) => ({ value, label: say(erden(PART_NAMES[value])) }))}
                            selected={part}
                            onSelect={props.setPart}
                            accessibilityLabel={say(erden('project.views'))}
                            testID="erden-parts"
                            stacks
                        />
                        {part === 'saves' ? (
                            <Unread copy={saves} failed="saves.failed" testID="erden-saves" />
                        ) : source.value === null ? (
                            <Unread copy={source} failed="project.failed" testID="erden-save" />
                        ) : files.length === 0 ? (
                            <Text tone="muted" testID="erden-no-files">
                                {say(erden('project.no-files'))}
                            </Text>
                        ) : null}
                        {part === 'words' && files.length > 0 ? (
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
                        <SaveLine row={item} open={() => props.openSave(item)} />
                    ) : item.kind === 'line' ? (
                        <CodeLine
                            row={item}
                            digits={String(lines.length).length}
                            sought={item.number === sought?.line}
                            rowRef={item.number === sought?.line ? line : null}
                        />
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
            {props.toast}
        </View>
    );
}
