import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Linking, View } from 'react-native';

import type { MediaItem } from '@socio/shared/media-types';

import { CAMERA_DENIED, OPEN_SETTINGS, PICK_FAILED, type PickSource } from '../chat/attachment-tray';
import { accessibilityActionsOf, ACTIONS, saidMenu } from '../chat/long-press';
import { useSay } from '../i18n/use-t';
import type { Words } from '../i18n/words';
import { useWorkspaceScope } from '../live';
import type { BarItem } from '../navigation/native-bar';
import { useOwnRoute } from '../navigation/own-route';
import { clearPickerCache, pick } from '../platform/pickers';
import { parentFolder } from '../shell/media';
import {
    addProblems,
    changeNotice,
    deleteFileQuestion,
    deleteFolderQuestion,
    FOLDER_ACTIONS,
    FOLDER_NAME,
    fileMenu,
    failedUploads,
    folderMenu,
    folderNameProblem,
    MEDIA_PICK_MAX,
    NEEDS_CONNECTION,
    NEW_FOLDER,
    newFolderPath,
    UPLOAD_CANCEL,
    UPLOAD_CANCEL_LABEL,
    UPLOAD_DISMISS,
    UPLOAD_LABEL,
    UPLOAD_TRY_AGAIN,
    uploadLine,
    uploadMenu,
    uploadsNotice,
    uploadsStarted,
    type MediaQuestion,
} from '../shell/media-actions';
import type { MediaChanges } from '../sync/media-changes';
import { Button, Text } from '../ui';
import { announce } from '../ui/announce';

import { type MenuRequest, TextPrompt, UndoToast } from './action-menu';

// Media's changes on the phone (socio-140; src/shell/media-actions.ts has the
// words, src/sync/media-changes.ts the rules): the bar's Upload (a menu:
// Photos, Camera, Files) and New folder, the open folder's ⋯ with Delete
// folder (the web's Folder actions), a file's long-press Delete (also its
// accessibility action), the uploads' line with Cancel, the failed ones with
// Try again and Dismiss, and a toast for what came of a change. Online only:
// offline every action says "Changing your files needs a connection". Deletes
// ask first in the system's alert, in the web's words, Cancel the default.

/** The scope's Media changes as the screens read them. */
export function useMediaChanges(): MediaChanges {
    return useWorkspaceScope().mediaChanges;
}

export function useMediaHidden() {
    const changes = useMediaChanges();
    return useSyncExternalStore(changes.subscribe, changes.hidden);
}

/** The changes' `version()`: moves with every change the server took, so a search reads again. */
export function useMediaVersion() {
    const changes = useMediaChanges();
    return useSyncExternalStore(changes.subscribe, changes.version);
}

export interface MediaActions {
    readonly bar: readonly BarItem[];
    /** A file row's long-press menu and accessibility actions. */
    readonly fileMenu: (item: MediaItem) => {
        readonly request: MenuRequest;
        readonly accessibilityActions: readonly { readonly name: string; readonly label: string }[];
        readonly onAccessibilityAction: (name: string) => void;
    };
    /** A failed upload's Try again: online now, or the connection notice. */
    readonly retry: (id: string) => void;
    /** The prompt and the toast, mounted by the screen. */
    readonly element: ReactNode;
}

function ask(question: MediaQuestion, say: (line: Words) => string, onConfirm: () => void) {
    Alert.alert(say(question.title), say(question.message), [
        { text: say(ACTIONS.cancel), style: 'cancel' },
        { text: say(question.action), style: 'destructive', onPress: onConfirm },
    ]);
}

/** The Media screen's actions for `folder`, whose kept listing says the file size limit. */
export function useMediaActions(folder: string, fileMaxBytes: number | null): MediaActions {
    // Answers can land after the person moved on: navigate only for this page (socio-155).
    const page = useOwnRoute();
    const changes = useMediaChanges();
    const say = useSay();
    const { scheduler } = useWorkspaceScope();
    const [naming, setNaming] = useState(false);
    const [toast, setToast] = useState<{ readonly text: Words; readonly at: number } | null>(null);
    const [picking, setPicking] = useState(false);
    const live = useRef(true);
    useEffect(
        () => () => {
            live.current = false;
        },
        [],
    );

    const show = (text: Words) => {
        if (live.current) {
            setToast({ text, at: Date.now() });
        }
    };
    /** Online now (read at the moment of asking, not as last drawn), else the connection notice. */
    const online = () => {
        if (scheduler.status().reconnecting) {
            show(NEEDS_CONNECTION);
            return false;
        }
        return true;
    };

    const upload = (source: PickSource) => {
        if (picking || !online()) {
            return;
        }
        setPicking(true);
        (async () => {
            const picked = await pick(source, MEDIA_PICK_MAX);
            if (picked.kind === 'denied') {
                Alert.alert(say(CAMERA_DENIED), undefined, [
                    { text: say(ACTIONS.cancel), style: 'cancel' },
                    { text: say(OPEN_SETTINGS), onPress: () => void Linking.openSettings() },
                ]);
                return;
            }
            if (picked.kind !== 'picked' || picked.files.length === 0) {
                return;
            }
            // The connection may have gone while the picker showed; its files are cleared below.
            if (!online()) {
                return;
            }
            const added = await changes.upload(folder, picked.files, {
                fileMaxBytes,
                photo: source !== 'files',
            });
            const problems = addProblems(added, fileMaxBytes);
            if (problems.length > 0) {
                Alert.alert(problems.map(say).join('\n\n'));
            }
            if (added.queued > 0) {
                announce(say(uploadsStarted(added.queued)));
            }
        })()
            .catch((error: unknown) => {
                console.warn('[media] the picker failed', error);
                show(PICK_FAILED);
            })
            .finally(() => {
                // Every file the pickers wrote is copied or refused by now.
                clearPickerCache();
                if (live.current) {
                    setPicking(false);
                }
            });
    };

    const createFolder = async (name: string) => {
        const problem = folderNameProblem(name);
        if (problem !== undefined) {
            return problem;
        }
        if (scheduler.status().reconnecting) {
            return NEEDS_CONNECTION;
        }
        const result = await changes.createFolder(newFolderPath(folder, name));
        const notice = changeNotice('new-folder', result);
        if (notice !== null) {
            // The prompt says it and asks again with the name kept.
            return notice.text;
        }
        setNaming(false);
        if (result.outcome === 'done') {
            // The web opens the new folder, here only while this folder still shows.
            page.pushIfShown({ type: 'PUSH', payload: { name: 'Media', params: { folder: result.value.path } } });
        }
        return undefined;
    };

    const deleteFile = (item: MediaItem) => {
        if (!online()) {
            return;
        }
        ask(deleteFileQuestion(item), say, () => {
            // The connection may have gone while the question showed.
            if (!online()) {
                return;
            }
            void changes.deleteFile(item).then((result) => {
                const notice = changeNotice('delete-file', result, item.name);
                if (notice !== null) {
                    show(notice.text);
                }
            });
        });
    };

    const deleteFolder = () => {
        if (folder === '' || !online()) {
            return;
        }
        ask(deleteFolderQuestion(folder), say, () => {
            if (!online()) {
                return;
            }
            void changes.deleteFolder(folder).then((result) => {
                const notice = changeNotice('delete-folder', result);
                // The web opens the folder it was in: this page goes, and only this page, never one
                // opened over it meanwhile; at its stack's root, the folder it was in takes its place.
                const closed =
                    result.outcome === 'done' &&
                    live.current &&
                    page.close({ name: 'Media', params: { folder: parentFolder(folder) } });
                if (notice !== null) {
                    if (closed) {
                        // This screen is leaving: the toast would go with it.
                        announce(say(notice.text));
                    } else {
                        show(notice.text);
                    }
                }
            });
        });
    };

    const uploadActions = saidMenu(uploadMenu(), say);
    const bar: BarItem[] = [
        {
            id: 'media-new-folder',
            label: say(NEW_FOLDER),
            symbol: 'folder.badge.plus',
            icon: 'folder-plus',
            iconOnly: true,
            onPress: () => {
                if (online()) {
                    setNaming(true);
                }
            },
        },
        {
            id: 'media-upload',
            label: say(UPLOAD_LABEL),
            symbol: 'arrow.up.doc',
            icon: 'file-up',
            iconOnly: true,
            disabled: picking,
            onPress: () => {},
            menu: { actions: uploadActions, onAction: (name) => upload(name as PickSource) },
        },
        ...(folder === ''
            ? []
            : [
                  {
                      id: 'media-folder-actions',
                      label: say(FOLDER_ACTIONS),
                      symbol: 'ellipsis',
                      icon: 'ellipsis' as const,
                      iconOnly: true,
                      onPress: () => {},
                      menu: { actions: saidMenu(folderMenu(), say), onAction: () => deleteFolder() },
                  },
              ]),
    ];

    const element = (
        <>
            {naming ? (
                <TextPrompt
                    title={say(NEW_FOLDER)}
                    label={say(FOLDER_NAME)}
                    initial=""
                    maxLength={128}
                    onSave={createFolder}
                    onCancel={() => setNaming(false)}
                    testID="media-new-folder-prompt"
                />
            ) : null}
            {toast === null ? null : <UndoToast key={toast.at} text={say(toast.text)} onHide={() => setToast(null)} />}
            <UploadsNotice />
        </>
    );

    return {
        bar,
        retry: (id) => {
            if (online()) {
                changes.retry(id);
            }
        },
        fileMenu: (item) => {
            const actions = saidMenu(fileMenu(), say);
            const act = (name: string) => {
                if (name === 'delete') {
                    deleteFile(item);
                }
            };
            return {
                request: { title: item.name, actions, onAction: act },
                accessibilityActions: accessibilityActionsOf(actions),
                onAccessibilityAction: act,
            };
        },
        element,
    };
}

/** What the last run of uploads came to, said once as a toast. */
function UploadsNotice() {
    const changes = useMediaChanges();
    const say = useSay();
    const state = useSyncExternalStore(changes.subscribe, changes.uploads);
    if (state.notice === null) {
        return null;
    }
    return <UndoToast text={say(uploadsNotice(state.notice))} onHide={() => changes.clearNotice()} />;
}

/** The uploads' line at the top of Media: the file going, Cancel, and each failed one with Try again and Dismiss. */
export function MediaUploads({
    fileMaxBytes,
    onRetry,
}: {
    fileMaxBytes: number | null;
    /** `useMediaActions`' `retry`, which checks the connection first. */
    onRetry: (id: string) => void;
}) {
    const changes = useMediaChanges();
    const say = useSay();
    const state = useSyncExternalStore(changes.subscribe, changes.uploads);
    const line = uploadLine(state);
    const failed = failedUploads(state, fileMaxBytes);
    if (line === null && failed.length === 0) {
        return null;
    }
    return (
        <View className="gap-3" testID="media-uploads">
            {line === null ? null : (
                <View className="flex-row items-center gap-3 rounded-xl bg-card p-3" testID="media-uploading">
                    <ActivityIndicator accessible={false} />
                    <Text variant="subheadline" className="min-w-0 flex-1">
                        {say(line)}
                    </Text>
                    <Button
                        label={say(UPLOAD_CANCEL)}
                        accessibilityHint={say(UPLOAD_CANCEL_LABEL)}
                        variant="secondary"
                        onPress={() => changes.cancel()}
                        testID="media-upload-cancel"
                    />
                </View>
            )}
            {failed.map((row) => (
                <View key={row.id} className="gap-2 rounded-xl bg-card p-3" testID={`media-upload-failed-${row.id}`}>
                    <Text variant="subheadline" weight="medium">
                        {say(row.title)}
                    </Text>
                    <Text variant="footnote" tone="muted">
                        {say(row.reason)}
                    </Text>
                    <View className="flex-row gap-2">
                        {row.retry === null ? null : (
                            <Button
                                label={say(UPLOAD_TRY_AGAIN)}
                                accessibilityHint={say(row.retry)}
                                variant="secondary"
                                onPress={() => onRetry(row.id)}
                                testID="media-upload-retry"
                            />
                        )}
                        <Button
                            label={say(UPLOAD_DISMISS)}
                            accessibilityHint={say(row.dismiss)}
                            variant="secondary"
                            onPress={() => changes.dismiss(row.id)}
                            testID="media-upload-dismiss"
                        />
                    </View>
                </View>
            ))}
        </View>
    );
}
