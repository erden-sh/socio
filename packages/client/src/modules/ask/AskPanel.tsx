import {
    CalendarClock,
    CircleDot,
    Database,
    FileText,
    House,
    MessageCircleQuestion,
    Sparkles,
    X,
    type LucideIcon,
} from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { AskContextKind, AskLookup, AskOpened } from '@socio/shared/ask';
import type { ModelChoice } from '@socio/shared/inference';
import type { AttachmentRef } from '@socio/shared/media-types';
import type { Conversation } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { Mascot } from '../../locals/Mascot';
import { CurrentUser } from '../../shell/current-user';
import { HeaderMenuItem } from '../../shell/header-menu';
import { useRouteParams, useShell } from '../../shell/shell-context';
import { useSideDock } from '../../shell/side-dock';
import { useUiHints } from '../../shell/ui-hints';
import { ChatFrame, ChatIconButton, PanelHeader } from '../chat/chat-chrome';
import { chatDraft, readDraft, writeDraft } from '../chat/chat-drafts';
import { PendingChatActions } from '../chat/ChatHeaderActions';
import { ClientChat } from '../chat/ClientChat';
import { StarterComposer } from '../chat/StarterComposer';
import { usePageFolder } from '../pages/page-events';
import type { SlotProps } from '../types';

import {
    ASK_MIN_WIDTH,
    ASK_WIDTH_STEP,
    askableSocios,
    askContextOf,
    askMaxWidth,
    askShortcut,
    clampAskWidth,
    isAskShortcut,
    OPEN_ASK,
    openAsk,
    readAskWidth,
    takePendingAsk,
    withAskDraft,
    writeAskWidth,
    type AskOpening,
} from './ask-context';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useIsMobile } from '@/hooks/use-mobile';

const KIND_ICON: Record<AskContextKind, LucideIcon> = {
    page: FileText,
    issue: CircleDot,
    dataset: Database,
    schedule: CalendarClock,
    general: Sparkles,
    home: House,
};

/** The kind of item a sentence is about, as its context: none for a screen with no item. */
const kindContext = (kind: AskContextKind) => (kind === 'general' || kind === 'home' ? undefined : kind);

/**
 * "Ask a socio" in the phone header's ⋯ menu: opens the panel of the
 * header's button (AskButton), which stays mounted while hidden there.
 * Its words load on demand (`ask`), like the button's.
 */
export const AskMenuItem = onDemand(['ask'], function AskMenuItem(_props: SlotProps['header.menu']) {
    const { t } = useTranslation(['ask']);
    return (
        <HeaderMenuItem open={() => openAsk()} aria-keyshortcuts="Meta+J Control+J">
            <MessageCircleQuestion />
            {t('ask:title')}
        </HeaderMenuItem>
    );
});

/**
 * The "Ask a socio" header button and its panel (CB-26), on every screen.
 * On wide screens the panel docks beside the view, which narrows to make
 * room (CB-584): nothing is covered, working in the view keeps it open,
 * and its inner edge resizes it (remembered per person). On phones it is
 * a bottom sheet over the view. ⌘J or Ctrl+J toggles it from anywhere,
 * and the palette opens it; it stays open across navigation. Focus goes
 * to its message box on opening and back where it was on closing. Its
 * words load on demand (`ask`, in no route's dictionaries since every
 * page has the button): it shows once they are in.
 */
export const AskButton = onDemand(['ask'], function AskButton(_props: SlotProps['header.actions']) {
    const { t } = useTranslation(['ask']);
    const [open, setOpen] = useState(false);
    // Whether Ask is open now, for a handler that runs after its box has gone.
    const stillOpen = useRef(false);
    useLayoutEffect(() => {
        stillOpen.current = open;
    });
    const mobile = useIsMobile();
    const dock = useSideDock();
    const hints = useUiHints();
    const shortcut = askShortcut(hints);
    const before = useRef<HTMLElement | null>(null);
    const content = useRef<HTMLDivElement>(null);
    // The button, whichever presentation shows it.
    const opener = useRef<HTMLButtonElement>(null);
    // Where the focus goes back on closing: where it was on opening, or the
    // button if that was the button of the other presentation (it remounts).
    const returnTo = () => {
        const back = before.current;
        return back?.isConnected ? back : back ? opener.current : null;
    };
    const docked = useRef<HTMLElement>(null);
    // What the last `openAsk` asked for (a draft, an item), for this opening only.
    const [opening, setOpening] = useState<AskOpening & { seq: number }>();
    const change = (value: boolean) => {
        if (value && !open && document.activeElement instanceof HTMLElement) {
            before.current = document.activeElement;
        }
        if (!value) {
            setOpening(undefined);
        }
        setOpen(value);
    };
    const onWindow = useEffectEvent((next?: boolean) => change(next ?? !open));
    const onOpening = useEffectEvent((detail: AskOpening | undefined) => {
        if (detail?.draft || detail?.context) {
            setOpening((last) => ({ ...detail, seq: (last?.seq ?? 0) + 1 }));
        }
        change(true);
    });
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!isAskShortcut(event)) {
                return;
            }
            event.preventDefault();
            onWindow();
        };
        const onOpen = (event: Event) => {
            takePendingAsk();
            onOpening((event as CustomEvent<AskOpening | undefined>).detail);
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener(OPEN_ASK, onOpen);
        // An opening asked for before the listener was here (its words still loading).
        const waiting = takePendingAsk();
        if (waiting) {
            onOpening(waiting);
        }
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener(OPEN_ASK, onOpen);
        };
    }, []);
    // One panel, whatever holds it: its tree renders into this element, which
    // moves between the dock and the phone's sheet, so crossing the phone
    // width (a resize, a rotation) keeps the draft, the model, the link, the
    // attachments and a first message on its way.
    const [host] = useState(() => {
        const element = document.createElement('div');
        element.className = 'flex min-h-0 flex-1 flex-col';
        element.dataset.slot = 'ask-host';
        return element;
    });
    const hold = (holder: HTMLElement | null) => {
        if (holder && host.parentElement !== holder) {
            holder.append(host);
        }
    };
    const close = () => {
        // Focus goes back where it was before the panel opened.
        const back = returnTo();
        change(false);
        if (back?.isConnected) {
            back.focus();
        }
    };
    // Docked, the panel moves the focus itself, as the sheet does: into it
    // on opening (or on coming from the sheet), back where it was on closing.
    const dockedOpen = open && !mobile;
    useEffect(() => {
        if (dockedOpen) {
            const panel = docked.current;
            (panel?.querySelector<HTMLElement>('textarea:not([disabled])') ?? panel)?.focus();
            return;
        }
        if (open) {
            return;
        }
        const back = returnTo();
        if (back?.isConnected && (!document.activeElement || document.activeElement === document.body)) {
            back.focus();
        }
        before.current = null;
        // Only when the docked panel opens or closes.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [dockedOpen]);
    // Escape closes the docked panel from anywhere, as the sheet's does: in
    // it or in the view beside it. Not one a menu, a dialog or a list over
    // the page takes for itself (they mark it handled, or are still open).
    const onEscape = useEffectEvent((event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented || overlayOpen()) {
            return;
        }
        event.preventDefault();
        close();
    });
    useEffect(() => {
        if (!dockedOpen) {
            return;
        }
        const listener = (event: KeyboardEvent) => onEscape(event);
        document.addEventListener('keydown', listener);
        return () => document.removeEventListener('keydown', listener);
    }, [dockedOpen]);
    const trigger = (
        <Button
            ref={opener}
            variant="ghost"
            size="icon"
            aria-label={t('ask:title')}
            aria-keyshortcuts="Meta+J Control+J"
            aria-expanded={open}
            title={t('ask:button-title', { shortcut })}
            onClick={mobile ? undefined : () => change(!open)}
        >
            <MessageCircleQuestion className="size-4.5" />
        </Button>
    );
    // The panel's one tree, in the same place whichever box holds it.
    const panel =
        open &&
        createPortal(
            <AskPanel
                shortcut={shortcut}
                opening={opening}
                onLeave={mobile ? () => change(false) : () => {}}
                onClose={close}
                sheet={mobile}
            />,
            host,
        );
    if (!mobile) {
        const box = open && (
            <AskDock
                ref={(element) => {
                    docked.current = element;
                    hold(element);
                }}
            />
        );
        return (
            <>
                {trigger}
                {box && (dock ? createPortal(box, dock) : box)}
                {panel}
            </>
        );
    }
    return (
        <>
            <Sheet open={open} onOpenChange={change}>
                <SheetTrigger asChild>{trigger}</SheetTrigger>
                <SheetContent
                    ref={(element) => {
                        content.current = element;
                        hold(element);
                    }}
                    side="bottom"
                    showCloseButton={false}
                    aria-describedby={ASK_CONTEXT_ID}
                    className="h-[85dvh] gap-0 rounded-t-2xl p-0 outline-none motion-reduce:animate-none! motion-reduce:transition-none!"
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        (
                            content.current?.querySelector<HTMLElement>('textarea:not([disabled])') ?? content.current
                        )?.focus();
                    }}
                    onCloseAutoFocus={(event) => {
                        // The sheet goes because the window widened, not because Ask closed:
                        // the dock takes the focus, and the way back waits for the close.
                        if (stillOpen.current) {
                            event.preventDefault();
                            return;
                        }
                        const back = returnTo();
                        before.current = null;
                        if (back?.isConnected) {
                            event.preventDefault();
                            back.focus();
                        }
                    }}
                >
                    <SheetTitle className="sr-only">{t('ask:title')}</SheetTitle>
                </SheetContent>
            </Sheet>
            {null}
            {panel}
        </>
    );
});

/** Whether a menu, a dialog or a list is open over the page: an Escape is theirs. */
function overlayOpen() {
    return !!document.querySelector(
        '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"], [data-radix-popper-content-wrapper]',
    );
}

/** The panel's line about what it is about: the sheet's description. */
const ASK_CONTEXT_ID = 'ask-context';

/**
 * The docked panel's box (CB-584): beside the view at the width the
 * person gave it, with a handle on its inner edge to resize it by
 * pointer or keyboard, from its first width (the narrowest) to half the
 * window. The panel's tree goes in it (`ref`); Escape is the button's.
 */
function AskDock({ ref }: { ref: (element: HTMLElement | null) => void }) {
    const { t } = useTranslation(['ask']);
    const userId = useContext(CurrentUser)?.id;
    const [viewport, setViewport] = useState(() => window.innerWidth);
    useEffect(() => {
        const resized = () => setViewport(window.innerWidth);
        window.addEventListener('resize', resized);
        return () => window.removeEventListener('resize', resized);
    }, []);
    // The width this person gave it; another person's once the account changes under it.
    const [wanted, setWanted] = useState(() => readAskWidth(userId));
    const [reader, setReader] = useState(userId);
    if (reader !== userId) {
        setReader(userId);
        setWanted(readAskWidth(userId));
    }
    const width = clampAskWidth(wanted, viewport);
    const resize = (next: number) => {
        const clamped = clampAskWidth(next, viewport);
        setWanted(clamped);
        writeAskWidth(userId, clamped);
    };
    const drag = useRef<{ x: number; width: number }>(undefined);
    return (
        <aside
            ref={ref}
            data-slot="ask-dock"
            aria-label={t('ask:title')}
            tabIndex={-1}
            style={{ width }}
            className="relative flex h-full min-h-0 shrink-0 flex-col border-l bg-background outline-none"
        >
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t('ask:resize')}
                aria-valuemin={ASK_MIN_WIDTH}
                aria-valuemax={askMaxWidth(viewport)}
                aria-valuenow={width}
                tabIndex={0}
                data-slot="ask-resize"
                className="group/resize absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none outline-none"
                onPointerDown={(event) => {
                    if (event.button !== 0) {
                        return;
                    }
                    event.preventDefault();
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    drag.current = { x: event.clientX, width };
                }}
                onPointerMove={(event) => {
                    const start = drag.current;
                    if (start) {
                        // The handle is on the panel's left edge: leftward widens it.
                        setWanted(clampAskWidth(start.width + start.x - event.clientX, viewport));
                    }
                }}
                onPointerUp={(event) => {
                    const start = drag.current;
                    drag.current = undefined;
                    if (start) {
                        resize(start.width + start.x - event.clientX);
                    }
                }}
                onPointerCancel={() => {
                    drag.current = undefined;
                }}
                onKeyDown={(event) => {
                    const step = event.shiftKey ? ASK_WIDTH_STEP * 4 : ASK_WIDTH_STEP;
                    const next =
                        event.key === 'ArrowLeft'
                            ? width + step
                            : event.key === 'ArrowRight'
                              ? width - step
                              : event.key === 'Home'
                                ? ASK_MIN_WIDTH
                                : event.key === 'End'
                                  ? askMaxWidth(viewport)
                                  : undefined;
                    if (next !== undefined) {
                        event.preventDefault();
                        resize(next);
                    }
                }}
            >
                <span
                    aria-hidden
                    className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors group-hover/resize:bg-ring/50 group-focus-visible/resize:bg-ring group-active/resize:bg-ring motion-reduce:transition-none"
                />
            </div>
        </aside>
    );
}

/**
 * The panel's body, docked or in the phone's sheet: one compact header
 * (the socio to ask, the chat's actions, the panel's close button, and
 * what the conversation is about), then their conversation about the
 * screen's item with that socio, or the composer that starts it.
 */
export function AskPanel({
    shortcut,
    opening,
    onLeave,
    onClose,
    sheet = false,
}: {
    shortcut: string;
    /** What this opening asked for: a draft for the box, an item instead of the screen's. */
    opening?: AskOpening & { seq: number };
    /** A link in the panel was followed (closes the sheet on phones). */
    onLeave: () => void;
    /** Closes the panel, docked or in the sheet. */
    onClose: () => void;
    /** In the phone's sheet (a dialog), rather than docked. */
    sheet?: boolean;
}) {
    const { t } = useTranslation(['ask']);
    const message = useErrorText(['ask']);
    // The latest t and wording, for the lookup, which shouldn't run again when the language changes.
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const shell = useShell();
    const { workspace, state } = shell;
    const params = useRouteParams();
    const userId = useContext(CurrentUser)?.id;
    // An item the opening named stands in for the screen's; the server checks it the same way.
    const screen: ReturnType<typeof askContextOf> = opening?.context ?? askContextOf(params);
    // A folder (CB-426) hides its body: no "Ask about this page" on it, so the panel asks as on
    // a screen with no item of its own. Whether the page is one comes from the page this tab
    // shows (it follows a switch here or in another tab), else from the server's last answer
    // about it on this visit. The server decides what a socio is told either way.
    const shown = usePageFolder(screen.kind === 'page' ? screen.id : undefined);
    const [answered, setAnswered] = useState<{ id: string; folder: boolean }>();
    const [visit, setVisit] = useState(screen.id);
    if (visit !== screen.id) {
        setVisit(screen.id);
        setAnswered(undefined);
    }
    const folder = screen.kind === 'page' && (shown ?? (answered?.id === screen.id ? answered.folder : false));
    const ref: ReturnType<typeof askContextOf> = folder ? { kind: 'general', id: '' } : screen;
    const dots = askableSocios(workspace.dots, ref.spaceId);
    const [picked, setPicked] = useState<string>();
    // A pick that can't answer here gives way to the person's default.
    const wanted = picked ?? opening?.dotId;
    const pick = dots.some((dot) => dot.id === wanted) ? wanted : undefined;
    const path = `/ask/conversation?${new URLSearchParams({
        kind: ref.kind,
        id: ref.id,
        ...(pick ? { dotId: pick } : {}),
    })}`;
    const [attempt, setAttempt] = useState(0);
    const [lookup, setLookup] = useState<{
        path: string;
        data?: AskLookup;
        error?: string;
    }>({ path });
    useEffect(() => {
        let active = true;
        void api<AskLookup>(path)
            .then((data) => {
                if (active) {
                    if (data.context.kind === 'page') {
                        setAnswered({ id: data.context.id, folder: !!data.context.folder });
                    }
                    setLookup({ path, data });
                }
            })
            .catch((error: unknown) => {
                if (active) {
                    setLookup({
                        path,
                        error: latestMessage.current(error, latestT.current('ask:load-failed')),
                    });
                }
            });
        return () => {
            active = false;
        };
    }, [path, attempt]);
    const current = lookup.path === path ? lookup : { path };
    const dotId = pick ?? current.data?.dotId ?? undefined;
    const dot = dots.find((item) => item.id === dotId);
    const scope = `${ref.kind}:${ref.id}:${dot?.id ?? ''}`;
    const [opened, setOpened] = useState<{
        scope: string;
        conversation: Conversation;
    }>();
    // Opening again asks again: for the socio and the conversation it means now (Home
    // may have started a new one), whatever was picked or read here before.
    const [asked, setAsked] = useState(opening?.seq);
    if (asked !== opening?.seq) {
        setAsked(opening?.seq);
        setPicked(undefined);
        setOpened(undefined);
        setLookup({ path: '' });
        setAttempt((value) => value + 1);
    }
    const thread =
        (opened?.scope === scope ? opened.conversation : undefined) ??
        (current.data?.conversation?.dotId === dot?.id ? current.data?.conversation : undefined) ??
        undefined;
    // The first message and its files, for the thread it was asked in only.
    const [pending, setPending] = useState<{
        threadId: string;
        text: string;
        attachments: readonly AttachmentRef[];
    }>();
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const paused = state.settings.paused;
    const context = current.data?.context;
    const kind = kindContext(ref.kind);
    const Icon = KIND_ICON[ref.kind];
    // The box takes the focus once it can be used, if the panel holds it
    // (it opened while the socio was still loading).
    const box = useRef<HTMLTextAreaElement>(null);
    const ready = !!dot && !thread && !current.error;
    useEffect(() => {
        const active = document.activeElement;
        const slot = active?.getAttribute('data-slot');
        if (
            ready &&
            box.current &&
            !box.current.disabled &&
            (active === document.body || slot === 'sheet-content' || slot === 'ask-dock')
        ) {
            box.current.focus();
        }
    }, [ready]);

    // The opening's draft goes in the box once the panel knows which box is
    // shown: the conversation's (its kept draft), or the box that starts one.
    // Filled in, never sent; once per opening.
    const [filled, setFilled] = useState<number>();
    const fillable = !!opening?.draft && filled !== opening.seq && !!dot && !!current.data && !current.error;
    useEffect(() => {
        if (!fillable || !opening?.draft) {
            return;
        }
        setFilled(opening.seq);
        const text = opening.draft;
        if (thread) {
            if (userId && params.threadId !== thread.id) {
                const scope = chatDraft(thread.id);
                writeDraft(userId, scope, withAskDraft(readDraft(userId, scope).text, text));
            }
            return;
        }
        setDraft((box) => withAskDraft(box, text));
        requestAnimationFrame(() => {
            const field = box.current;
            if (field && !field.disabled) {
                field.focus();
                field.setSelectionRange(field.value.length, field.value.length);
            }
        });
    }, [fillable, opening, thread, userId, params.threadId]);

    // The model picked in the header before there is a conversation, for this socio.
    const [chosen, setChosen] = useState<{ dotId: string; model: ModelChoice | null }>();
    const send = async (prompt: string, attachments: readonly AttachmentRef[]) => {
        if (!dot || busy || paused || (!prompt && !attachments.length)) {
            return false;
        }
        setBusy(true);
        setError('');
        try {
            const next = await api<AskOpened>('/ask/conversation', 'POST', {
                kind: ref.kind,
                id: ref.id,
                dotId: dot.id,
            });
            // A model picked before the first message is the conversation's from its start.
            const inference = chosen?.dotId === dot.id ? chosen.model : null;
            const conversation =
                inference && JSON.stringify(inference) !== JSON.stringify(next.conversation.inference ?? null)
                    ? await api<Conversation>(`/conversations/${next.conversation.id}`, 'PATCH', { inference }).then(
                          () => ({ ...next.conversation, inference }),
                      )
                    : next.conversation;
            setOpened({ scope, conversation });
            setPending({ threadId: next.conversation.id, text: prompt, attachments });
            setDraft('');
            void shell.refresh();
            return true;
        } catch (e) {
            setError(message(e, t('ask:ask-failed')));
            return false;
        } finally {
            setBusy(false);
        }
    };
    const choose = (id: string) => {
        setPicked(id);
        setError('');
        // Remembered for the next screen; the panel works without it.
        void api('/ask/socio', 'PUT', { dotId: id }).catch(() => {});
    };

    // The header's parts: the socio picker, the close button, and what the
    // conversation is about (its description, in the sheet).
    const lead = (
        <div className="flex min-w-0 items-center gap-1.5">
            {/* In the sheet, the sheet's own title names it. */}
            {!sheet && <h2 className="sr-only">{t('ask:title')}</h2>}
            {dots.length > 0 ? (
                <>
                    {/* Beside the picker, not in it: its icon rule would shrink the avatar. */}
                    {dot && (
                        <Mascot
                            identity={dot.id}
                            character={dot.character}
                            name={dot.name}
                            small
                            state={paused ? 'paused' : 'idle'}
                            className="size-7 shrink-0"
                        />
                    )}
                    <Select
                        value={dot?.id ?? ''}
                        disabled={busy || (!dot && !current.error && !current.data)}
                        onValueChange={choose}
                    >
                        <SelectTrigger
                            aria-label={t('ask:socio-label')}
                            data-slot="ask-socio"
                            className="h-8 max-w-56 min-w-0 gap-1.5 rounded-lg border-0 bg-transparent pr-1.5 pl-0.5 text-[13px] font-[550] text-foreground shadow-none hover:bg-muted data-[size=default]:h-8 dark:bg-transparent dark:hover:bg-muted max-md:h-10 [&>svg]:size-3.5"
                        >
                            <SelectValue placeholder={t('ask:choose')} />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                            {dots.map((item) => (
                                <SelectItem key={item.id} value={item.id}>
                                    {item.ownerId ? t('ask:yours', { name: item.name }) : item.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </>
            ) : (
                <span className="flex items-center gap-2 px-1.5 text-[13px] font-[550] text-foreground">
                    <MessageCircleQuestion aria-hidden className="size-4 text-muted-foreground" />
                    {t('ask:title')}
                </span>
            )}
        </div>
    );
    const closeButton = (
        <ChatIconButton
            className="size-8 p-0"
            aria-label={t('ask:close')}
            title={t('ask:close-title', { shortcut })}
            onClick={onClose}
        >
            <X size={17} />
        </ChatIconButton>
    );
    const end = (
        <>
            <kbd className="mx-1 rounded border bg-muted px-1.5 font-sans text-[10px] text-muted-foreground max-md:hidden">
                {shortcut}
            </kbd>
            {closeButton}
        </>
    );
    const about = (
        <div
            id={ASK_CONTEXT_ID}
            data-slot="ask-context"
            className="flex min-w-0 items-center gap-1.5 text-[11px]/4 text-muted-foreground"
        >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {current.error ? (
                <span>{t('ask:unavailable', { context: kind })}</span>
            ) : !context ? (
                <Skeleton className="h-3.5 w-40" aria-label={t('ask:loading')} />
            ) : context.title && context.path ? (
                <span className="min-w-0 truncate">
                    <Trans
                        t={t}
                        i18nKey="ask:about"
                        context={kind}
                        values={{ title: context.title }}
                        components={{
                            item: (
                                <Link
                                    to={context.path}
                                    onClick={onLeave}
                                    className="font-medium text-foreground underline-offset-2 hover:underline"
                                />
                            ),
                        }}
                    />
                </span>
            ) : (
                <span className="min-w-0 truncate">
                    {t(ref.kind === 'home' ? 'ask:about-home' : 'ask:nothing-shared')}
                </span>
            )}
        </div>
    );
    const header = { lead, end, detail: about };

    const body = current.error ? (
        <Notice text={current.error} action={t('ask:retry')} onAction={() => setAttempt((value) => value + 1)} />
    ) : !dots.length ? (
        <Notice text={t('ask:no-socio', { context: ref.spaceId ? 'space' : undefined })} />
    ) : workspace.setup.missing.length ? (
        <Notice
            text={t('ask:connect')}
            action={shell.admin ? t('ask:set-up') : undefined}
            onAction={() => shell.openDialog({ type: 'settings' })}
        />
    ) : thread && params.threadId === thread.id ? (
        // One chat per conversation on screen: it is the view's.
        <Notice text={t('ask:open-in-view')} />
    ) : undefined;

    if (!body && thread && dot) {
        return (
            <div className="flex h-full min-h-0 flex-col" data-slot="ask-panel">
                {/* Plain elements in the transcript keep their legacy resets. */}
                <div className="legacy-view flex min-h-0 flex-1 flex-col">
                    <ClientChat
                        key={thread.id}
                        placement="page"
                        header={header}
                        thread={thread}
                        dot={dot}
                        initialPrompt={pending?.threadId === thread.id ? pending.text : undefined}
                        initialAttachments={pending?.threadId === thread.id ? pending.attachments : undefined}
                        onConsumed={() => setPending(undefined)}
                        voiceReady={workspace.setup.voice}
                        calls={workspace.calls.filter((call) => call.threadId === thread.id)}
                        paused={paused || !!dot.archivedAt}
                        onSaved={() => void shell.refresh()}
                        onComputer={() => shell.setPane(true)}
                        onSchedule={() => shell.openDialog({ type: 'schedule', threadId: thread.id })}
                    />
                </div>
            </div>
        );
    }
    return (
        <div className="flex h-full min-h-0 flex-col" data-slot="ask-panel">
            <ChatFrame placement="page">
                <PanelHeader
                    {...header}
                    // The chat's actions, as they will be once it starts (lead review of CB-584).
                    actions={
                        !body && dot ? (
                            <PendingChatActions
                                placement="page"
                                dot={dot}
                                model={chosen?.dotId === dot.id ? chosen.model : null}
                                onModel={(model) => setChosen({ dotId: dot.id, model })}
                                disabled={busy || paused}
                            />
                        ) : undefined
                    }
                />
                <div className="-mx-3 flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]">
                    {body ?? (
                        // What the conversation will be, where its messages will show.
                        <p data-slot="ask-private" className="mt-auto mb-0 text-xs/5 text-muted-foreground">
                            {paused
                                ? t('ask:paused')
                                : context?.title && dot
                                  ? t('ask:private-about', { context: kind, name: dot.name })
                                  : t('ask:private')}
                        </p>
                    )}
                </div>
                {!body && (
                    <StarterComposer
                        id="ask-prompt"
                        boxRef={box}
                        label={dot ? t('ask:ask-named', { name: dot.name }) : t('ask:title')}
                        placeholder={
                            context?.title ? t('ask:placeholder-about', { context: kind }) : t('ask:placeholder')
                        }
                        sendLabel={dot ? t('ask:send-named', { name: dot.name }) : t('ask:send')}
                        value={draft}
                        onChange={setDraft}
                        disabled={paused || busy || !dot}
                        sending={busy}
                        onSend={send}
                        notice={
                            error && (
                                <p role="alert" className="mx-1 mt-1 mb-0 text-xs text-destructive">
                                    {error}
                                </p>
                            )
                        }
                    />
                )}
            </ChatFrame>
        </div>
    );
}

function Notice({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
    return (
        <div
            data-slot="ask-notice"
            className="flex items-center justify-between gap-3 rounded-lg border p-3 text-xs text-muted-foreground"
        >
            <span>{text}</span>
            {action && onAction && (
                <Button variant="outline" size="sm" onClick={onAction}>
                    {action}
                </Button>
            )}
        </div>
    );
}
