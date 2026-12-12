import { useNavigation } from '@react-navigation/native';
import { type ReactNode, useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import type { ModelChoice, ModelOptions } from '@socio/shared/inference';
import type { LocalId } from '@socio/shared/mascot';
import type { Dot } from '@socio/shared/types';

import {
    chatMenu,
    PAGE_TITLE_MAX,
    SAVE_PAGE_COPY,
    SAVE_PAGE_LABEL,
    SAVE_PAGE_TITLE,
    scheduleTaskHref,
    socioLineLabel,
} from '../chat/chat-header';
import { saidMenu } from '../chat/long-press';
import {
    keptModelOptions,
    MODEL_OPTIONS_KEY,
    MODEL_OPTIONS_PATH,
    modelPickerView,
    parseModelOptions,
} from '../chat/model-picker';
import { canEditSocio, SOCIO_MENU_HINT, socioMenu, socioSettingsHref } from '../chat/socio-menu';
import { useSay } from '../i18n/use-t';
import type { Line, Words } from '../i18n/words';
import { useSyncStatus, useViewState, useWorkspaceScope } from '../live';
import { newChatAction, pageAction, socioAction } from '../navigation/tabs';
import { isLocalChat } from '../sync/local-ids';
import { readAnswer } from '../sync/outbox-answers';
import { saveChatAsPage, savedPageTitle } from '../sync/save-chat-page';
import { AppSymbol, LocalAvatar, Text } from '../ui';

import { ActionMenu, type MenuRequest, TextPrompt, UndoToast } from './action-menu';
import { useOpenLink } from './open-link';
import { online } from './schedule-parts';

// A private chat's bar (the web's ChatHeader, modules/chat/Chat.tsx; the PWA
// comparison's 2.1; CB-420, ChatGPT's iOS bar), over src/chat/chat-header.ts
// and model-picker.ts. One system bar, the transcript scrolling under it:
// - `ChatTitle`: the bar's title, the socio's mascot and name, and under the
//   name the model the chat runs on with a chevron (ChatGPT's "ChatGPT 5 ⌄").
//   The title opens the socio's menu (`useSocioMenu`, src/chat/socio-menu.ts; a
//   TestFlight ask, 2026-12-05): New chat with the socio, its page, Model (the
//   `ChatModel` sheet, not while a reply runs, as on the web; none on a new chat
//   not created yet) and its settings on the web for its owner or an admin. The
//   model's name is cut at its end, as the web's `truncate`; the sheet and the
//   label keep it whole. While the socio is paused the line says so first.
// - `useChatMenu`: the bar's "…" (`open`), with Save as page (a title prompt,
//   then `POST …/page` online only, then the page opens; not while a reply runs,
//   as on the web) and Schedule a task, which opens the chat on the web (8.9:
//   the app makes no tasks): the web's two socio bar buttons, in its menu.
// - `useModelOptions`: the person's model choices, read once per chat screen and
//   kept in the scope's view state so the picker reads offline too.

/** The socio's mascot in the chat's bar, in points. */
const SOCIO_SIZE = 30;

export function ChatTitle(props: {
    chatId: string;
    socio: string | null;
    character: LocalId;
    status: Words;
    paused: boolean;
    value: ModelChoice | null | undefined;
    dotDefault: ModelChoice | null | undefined;
    models: ModelOptions | null;
    /** The socio's menu (`useSocioMenu`), or none: the title only shows the socio then. */
    menu: MenuRequest | null;
}) {
    const { width } = useWindowDimensions();
    const say = useSay();
    const picker = modelPickerView({ value: props.value, dotDefault: props.dotDefault, models: props.models });
    const line = props.paused ? `${say(props.status)} · ${say(picker.label)}` : say(picker.label);
    const label = `${say(socioLineLabel(props.socio, props.status))}. ${say(picker.accessibilityLabel)}`;
    const menu = props.menu !== null && props.menu.actions.length > 0 ? props.menu : null;
    // Back and the bar's buttons take the rest; iOS centers the title between them.
    const fits = { maxWidth: width - 150 };
    const body = (
        <View className="flex-row items-center gap-2 rounded-full px-1">
            <View testID="chat-socio">
                <LocalAvatar character={props.character} size={SOCIO_SIZE} />
            </View>
            <View className="min-w-0 shrink">
                <Text weight="semibold" numberOfLines={1}>
                    {props.socio ?? ''}
                </Text>
                <View className="flex-row items-center gap-0.5">
                    <Text
                        variant="footnote"
                        tone="muted"
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        className="shrink"
                        testID="chat-socio-status"
                    >
                        {line}
                    </Text>
                    {menu === null ? null : <AppSymbol name="chevron-down" size={12} color="muted-foreground" />}
                </View>
            </View>
        </View>
    );
    if (menu === null) {
        return (
            <View testID="chat-socio-menu" accessible accessibilityLabel={label} style={fits}>
                {body}
            </View>
        );
    }
    // The socio's menu is the system's (CB-421): a UIMenu pull-down from the title on iOS, Material's popup on
    // Android. The menu view is the button screen readers reach; the title inside only draws.
    return (
        <ActionMenu
            request={menu}
            trigger="press"
            label={label}
            hint={say(SOCIO_MENU_HINT)}
            testID="chat-socio-menu"
            style={fits}
        >
            {body}
        </ActionMenu>
    );
}

/**
 * The socio's menu in the chat's bar (src/chat/socio-menu.ts): New chat with the socio, its page, the Model
 * sheet and, for its owner or an admin, its settings on the web. Null when it has nothing to offer.
 */
export function useSocioMenu(input: {
    chatId: string;
    dot: Pick<Dot, 'id' | 'name' | 'ownerId' | 'archivedAt'> | undefined;
    running: boolean;
    admin: boolean;
    userId: string | null;
}): MenuRequest | null {
    const navigation = useNavigation();
    const say = useSay();
    const openLink = useOpenLink();
    const { dot, chatId } = input;
    const actions = saidMenu(
        socioMenu({
            socio:
                dot === undefined
                    ? null
                    : {
                          name: dot.name,
                          archived: dot.archivedAt !== undefined && dot.archivedAt !== null,
                          editable: canEditSocio({ admin: input.admin, ownerId: dot.ownerId, userId: input.userId }),
                      },
            local: isLocalChat(chatId),
            running: input.running,
        }),
        say,
    );
    if (actions.length === 0) {
        return null;
    }
    return {
        actions,
        onAction: (name) => {
            if (name === 'model') {
                navigation.navigate('ChatModel', { id: chatId });
            } else if (dot === undefined) {
                return;
            } else if (name === 'new-chat') {
                navigation.dispatch(newChatAction(dot.id));
            } else if (name === 'open-socio') {
                navigation.dispatch(socioAction(dot.id));
            } else if (name === 'socio-settings') {
                openLink(socioSettingsHref(dot.id));
            }
        },
    };
}

/** The person's model choices: the kept ones at once, then the server's once it answers. */
export function useModelOptions(): ModelOptions | null {
    const scope = useWorkspaceScope();
    const viewState = useViewState();
    const [options, setOptions] = useState(() => keptModelOptions(viewState.get(MODEL_OPTIONS_KEY)));
    useEffect(() => {
        let live = true;
        scope
            .fetch(MODEL_OPTIONS_PATH)
            .then((response) => readAnswer(response))
            .then((answer) => {
                const read = answer.status === 200 ? parseModelOptions(answer.body) : null;
                if (live && read !== null) {
                    setOptions(read);
                    viewState.set(MODEL_OPTIONS_KEY, JSON.stringify(read));
                }
            })
            .catch(() => {
                // Offline or away: the kept choices stay.
            });
        return () => {
            live = false;
        };
    }, [scope, viewState]);
    return options;
}

/**
 * The bar's "…" (`menu`, the native menu its button opens; null on a new chat not created yet): Save as page and
 * Schedule a task; `overlay` (the title prompt and the outcome's toast) goes at
 * the end of the screen, so the toast sits at its bottom.
 */
export function useChatMenu(
    id: string,
    title: Line,
    running: boolean,
): { menu: MenuRequest | null; overlay: ReactNode; savePage: () => void; schedule: () => void } {
    const navigation = useNavigation();
    const say = useSay();
    const scope = useWorkspaceScope();
    const { reconnecting } = useSyncStatus();
    const openLink = useOpenLink();
    const [saving, setSaving] = useState(false);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<Words | null>(null);
    const actions = saidMenu(chatMenu(isLocalChat(id), running), say);
    const savePage = () => setSaving(true);
    const schedule = () => openLink(scheduleTaskHref(id));
    // Gives back why the title can't be saved: the prompt says it and asks again (TextPrompt).
    const save = (text: string): Promise<Words | undefined> | Words => {
        if (savedPageTitle(text) === null) {
            return SAVE_PAGE_COPY.invalid;
        }
        setBusy(true);
        return online(reconnecting)
            .then((connected) => saveChatAsPage({ fetch: scope.fetch, connected }, { threadId: id, title: text }))
            .then(
                (result) => {
                    if (result.outcome === 'done') {
                        setSaving(false);
                        navigation.dispatch(pageAction(result.spaceId, result.pageId));
                        return undefined;
                    }
                    if (result.outcome === 'invalid') {
                        return SAVE_PAGE_COPY.invalid;
                    }
                    setSaving(false);
                    // The toast says it, to screen readers too.
                    setNotice(SAVE_PAGE_COPY[result.outcome]);
                    return undefined;
                },
                (cause: unknown) => {
                    console.warn('[chat] not saved as a page', cause);
                    return SAVE_PAGE_COPY.failed;
                },
            )
            .finally(() => setBusy(false));
    };
    // The bar's ⋯ is a native menu (CB-421): a UIMenu from the bar button on iOS, Material's popup on Android.
    const menu: MenuRequest | null =
        actions.length === 0
            ? null
            : {
                  actions,
                  onAction: (name) => {
                      if (name === 'save-page') {
                          savePage();
                      } else if (name === 'schedule') {
                          schedule();
                      }
                  },
              };
    const overlay = (
        <>
            {saving ? (
                <TextPrompt
                    title={say(SAVE_PAGE_TITLE)}
                    label={say(SAVE_PAGE_LABEL)}
                    initial={say(title)}
                    maxLength={PAGE_TITLE_MAX}
                    canSave={(text) => !busy && !running && text.trim() !== ''}
                    onCancel={() => setSaving(false)}
                    onSave={save}
                    testID="chat-save-page"
                />
            ) : null}
            {notice === null ? null : <UndoToast key={notice.key} text={say(notice)} onHide={() => setNotice(null)} />}
        </>
    );
    return { menu, overlay, savePage, schedule };
}
