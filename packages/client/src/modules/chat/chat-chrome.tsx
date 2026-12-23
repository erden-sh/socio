import { LoaderCircle } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';

import { Mascot } from '../../locals/Mascot';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Where a chat shows: the chat view's column (`/chats/…`), or the page's
 * side panel (PageConversation), which is narrower and tighter.
 */
export type ChatPlacement = 'column' | 'page';

/**
 * The chat view's reading column (ChatGPT, T3 Code): the transcript's
 * content and the composer share one centered width of 48rem. The header
 * is not in it: it follows the workspace frame (ChatHeader).
 */
export const chatColumn = 'mx-auto w-full max-w-3xl';

/**
 * A chat's box: the header, the transcript (which scrolls) and the
 * composer, one column. A size container, so the header can change its
 * layout when the chat is narrow (a phone, the page panel, or beside the
 * computer pane). When the keyboard leaves little room (a phone in
 * landscape), its edges go to the composer (CB-155). In a side panel
 * (`page`: Ask a socio, a page's conversation) everything shares one
 * 12 px edge: the header, the transcript and the composer.
 */
export function ChatFrame({
    placement = 'column',
    className,
    ...props
}: ComponentProps<'div'> & { placement?: ChatPlacement }) {
    return (
        <div
            data-placement={placement}
            className={cn(
                '@container/chat flex min-w-0 flex-col keyboard-tight:py-1',
                // A side panel's heading is the chat's own header: the chat
                // takes the panel. The chat view's frame has the page
                // chrome's edges (Issues, CB-91), so its header lines up with
                // theirs.
                placement === 'page'
                    ? 'min-h-0 w-full flex-1 px-3 pb-3'
                    : 'h-full px-4 pt-(--page-top) pb-5.5 md:px-6 max-[700px]:p-4 max-[700px]:pt-2',
                className,
            )}
            {...props}
        />
    );
}

/**
 * The chat's header. In the chat view it is one row across the workspace
 * frame, like the module pages' (Issues): the Dot with its name and
 * status at the start, the actions at the end (CB-120, CB-103), whatever
 * the width; only the messages and the composer keep the reading column.
 * When narrow (a phone, beside the computer pane) the model picker is cut
 * short first, and a long name past 45% of the row. In a side panel
 * (`page`) it is the panel's one compact header (CB-584): a row with the
 * socio's avatar and name (or what the panel puts in their place, such as
 * a socio picker), the actions and the panel's own buttons, and an
 * optional second row for a small detail (what the chat is about). Its
 * status shows there only when it says something (connecting, paused).
 * Hidden while typing in a phone's landscape, where the keyboard leaves
 * room for the composer only (CB-155).
 */
export function ChatHeader({
    placement = 'column',
    identity,
    mascotCharacter,
    mascotName,
    mascotState,
    mascotNode,
    title,
    status,
    actions,
    lead,
    end,
    detail,
}: {
    placement?: ChatPlacement;
    identity: string;
    /** The socio's chosen Local (CB-256). */
    mascotCharacter?: string | null;
    mascotName: string;
    mascotState?: ComponentProps<typeof Mascot>['state'];
    /** When a chat is not tied to one socio, render this instead of a Mascot. */
    mascotNode?: ReactNode;
    title: ReactNode;
    status: ReactNode;
    actions?: ReactNode;
} & PanelHeaderParts) {
    if (placement === 'page') {
        return (
            <PanelHeader
                lead={
                    lead ?? (
                        <div className="flex min-w-0 items-center gap-2">
                            {mascotNode ?? (
                                <Mascot
                                    identity={identity}
                                    character={mascotCharacter}
                                    name={mascotName}
                                    small
                                    state={mascotState}
                                    className="size-7 shrink-0"
                                />
                            )}
                            <strong className="truncate text-[13px] font-[550] text-foreground">{title}</strong>
                            {status && (
                                <span className="truncate text-[11px] text-muted-foreground" data-slot="chat-status">
                                    {status}
                                </span>
                            )}
                        </div>
                    )
                }
                actions={actions}
                end={end}
                detail={detail}
            />
        );
    }
    return (
        <header
            data-slot="chat-header"
            className="flex w-full shrink-0 items-center gap-2 pb-2 keyboard-tight:hidden md:pb-3"
        >
            {mascotNode ?? (
                <Mascot
                    identity={identity}
                    character={mascotCharacter}
                    name={mascotName}
                    small
                    state={mascotState}
                    className="size-9 shrink-0"
                />
            )}
            <div className="flex min-w-0 flex-col gap-0.5 leading-[normal] @max-[47.5rem]/chat:max-w-[45%] @max-[47.5rem]/chat:shrink-0">
                <strong className="truncate text-[14px] font-[550] text-foreground">{title}</strong>
                <span className="truncate text-xs/[normal] text-muted-foreground">{status}</span>
            </div>
            {actions && (
                <div data-slot="chat-header-actions" className="ml-auto flex min-w-0 items-center gap-0.5">
                    {actions}
                </div>
            )}
        </header>
    );
}

/** What a side panel adds to a chat's compact header (PanelHeader). */
export interface PanelHeaderParts {
    /** In place of the socio's avatar and name: a socio picker, say. */
    lead?: ReactNode;
    /** After the chat's actions: the panel's own buttons (close). */
    end?: ReactNode;
    /** A second, small row: what the chat is about. */
    detail?: ReactNode;
}

/**
 * A side panel's one compact header (CB-584): at most two tight rows, at
 * the panel's 12 px edge. The first holds the lead (who answers) at the
 * start, the chat's actions and the panel's buttons at the end; the
 * second, a small muted detail. A panel shows it before its chat exists,
 * too, so nothing moves when the chat starts.
 */
export function PanelHeader({ lead, actions, end, detail }: PanelHeaderParts & { actions?: ReactNode }) {
    return (
        <header
            data-slot="chat-header"
            data-placement="page"
            className="-mx-3 flex shrink-0 flex-col gap-1 border-b px-3 pt-2 pb-2 keyboard-tight:hidden"
        >
            <div className="flex min-h-8 min-w-0 items-center gap-1">
                {/* The socio keeps its name (up to half the row): the actions give way first. */}
                <div className="flex max-w-1/2 min-w-0 shrink-0 items-center">{lead}</div>
                {actions && (
                    <div data-slot="chat-header-actions" className="ml-auto flex min-w-0 shrink items-center gap-0.5">
                        {actions}
                    </div>
                )}
                {end && <div className={cn('flex shrink-0 items-center gap-0.5', !actions && 'ml-auto')}>{end}</div>}
            </div>
            {detail && (
                <div
                    data-slot="chat-header-detail"
                    className="flex min-w-0 items-center gap-1.5 text-[11px]/4 text-muted-foreground"
                >
                    {detail}
                </div>
            )}
        </header>
    );
}

/** The header's icon buttons: 30 px, or 32 px in a side panel. */
export const headerButton = 'in-data-[placement=page]:size-8 in-data-[placement=page]:p-0';

/**
 * A tooltip for an icon-only header button. The span keeps it working on a
 * disabled button, which gets no pointer events of its own.
 */
export function HeaderTip({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className={cn('inline-flex', className)}>{children}</span>
            </TooltipTrigger>
            <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
    );
}

/**
 * An icon-only button of the chat's chrome (header, composer): quiet,
 * light gray, a soft background on hover.
 */
export function ChatIconButton({ className, ...props }: ComponentProps<typeof Button>) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
                "size-auto rounded-[9px] p-1.5 text-muted-foreground/75 [&_svg:not([class*='size-'])]:size-auto hover:text-muted-foreground disabled:pointer-events-auto disabled:cursor-not-allowed dark:text-muted-foreground dark:hover:text-foreground",
                className,
            )}
            {...props}
        />
    );
}

/**
 * The transcript's scroll area and its one column of content, followed by
 * the end sentinel (useStickToBottom). No data-slot here: a message's
 * Markdown keeps the legacy resets (lists, headings), which stop there.
 * `relative`: the absolutely positioned bits in messages (screen-reader
 * labels) belong to it, so they scroll with the transcript; outside it,
 * each sat at the end of the whole conversation and stretched the view
 * around the chat, which then scrolled past the composer (CB-102).
 * Nothing in a message widens the column (CB-107): its children may
 * shrink below their content's width, and text breaks anywhere when a
 * word (a URL, a long name) is wider than the column; code blocks and
 * tables scroll inside their own box (ChatTranscript, ChatMarkdown).
 * It is what gives way when the composer grows above a phone's keyboard,
 * down to nothing (CB-155): the composer is never cut off.
 */
export function ChatScroller({
    placement = 'column',
    scroller,
    content,
    end,
    children,
}: {
    placement?: ChatPlacement;
    scroller: ComponentProps<'div'>['ref'];
    content: ComponentProps<'div'>['ref'];
    end: ComponentProps<'div'>['ref'];
    children: ReactNode;
}) {
    return (
        <div
            ref={scroller}
            // A hook for the browser smoke test (not a data-slot, as above).
            data-chat-transcript=""
            className={cn(
                'relative flex min-h-0 flex-1 flex-col overflow-auto [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]',
                // A side panel's transcript runs to the panel's edges, so its
                // one scrollbar sits at the edge; its content keeps the 12 px edge.
                // What scrolls up fades out before the header (or the page's banner).
                placement === 'page'
                    ? '-mx-3 [mask-image:linear-gradient(to_bottom,transparent,black_0.75rem)] px-3 py-4'
                    : 'py-[29px] max-[700px]:py-6',
                'keyboard-tight:py-0',
            )}
        >
            <div
                ref={content}
                className={cn(
                    chatColumn,
                    'flex min-w-0 shrink-0 flex-col [overflow-wrap:anywhere] *:min-w-0',
                    // A side panel's one rhythm (CB-584): 12 px between a bubble, a
                    // reply, a card and the turn's trace, each message's (hidden)
                    // action row included; replies a little tighter than the
                    // chat view's column.
                    placement === 'page'
                        ? 'gap-3 [&_[data-chat-body=assistant]]:py-0 [&_[data-chat-body]_p]:leading-[1.75]'
                        : 'gap-5.5 max-[700px]:gap-5',
                )}
            >
                {children}
            </div>
            <div ref={end} className="h-px shrink-0" />
        </div>
    );
}

/**
 * The chat waiting for the server, which is restarting for an update
 * (CB-108): where its error would show, quiet, with a spinner. Also a
 * full steering queue (CB-170), with its own icon.
 */
export function ChatNotice({
    children,
    icon,
    announce = true,
}: {
    children: ReactNode;
    /** In place of the spinner, for a note that waits on the person. */
    icon?: ReactNode;
    /**
     * Said by its own status role (the default); false where a live region
     * that is always there says it instead (a room's, CB-219), so it isn't
     * said twice.
     */
    announce?: boolean;
}) {
    return (
        <div
            role={announce ? 'status' : undefined}
            aria-hidden={announce ? undefined : true}
            data-slot="chat-notice"
            className={cn(
                chatColumn,
                'flex shrink-0 items-center gap-2.5 rounded-lg bg-muted/60 p-3 text-[11px]/[1.8] text-muted-foreground',
            )}
        >
            {icon ?? <LoaderCircle size={14} className="shrink-0 animate-spin motion-reduce:animate-none" />}
            <span className="min-w-0">{children}</span>
        </div>
    );
}

/** A problem with the chat (it could not connect, a turn failed). */
export function ChatError({
    children,
    action,
    onAction,
}: {
    children: ReactNode;
    action?: string;
    onAction?: () => void;
}) {
    return (
        <div
            role="alert"
            data-slot="chat-error"
            className={cn(
                chatColumn,
                'flex shrink-0 items-center justify-between gap-2.5 rounded-lg bg-destructive/10 p-3 text-[11px]/[1.8] text-destructive',
            )}
        >
            {children}
            {action && (
                <Button
                    type="button"
                    variant="outline"
                    className="h-auto rounded-[9px] px-[9px] py-[5px] text-[10px]/[1.8] font-normal whitespace-normal text-destructive shadow-none hover:text-destructive"
                    onClick={onAction}
                >
                    {action}
                </Button>
            )}
        </div>
    );
}

/**
 * The composer's text box: borderless inside the composer's box, 16 px on
 * phones (iOS zooms into anything smaller, CB-96) and 14 px above. It
 * grows with its text (useFitComposer) to 40% of the visible height on a
 * phone, half of it on wider screens, then scrolls, fading at the top
 * while lines are hidden above (CB-97). Tighter when the keyboard leaves
 * little room, so a line and the buttons fit (CB-155).
 */
export const composerText =
    'field-sizing-fixed max-h-[calc(var(--app-height,100dvh)*0.4)] min-h-[43px] resize-none overflow-y-auto [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin] data-scrolled:[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem)] md:max-h-[calc(var(--app-height,100dvh)*0.5)] rounded-none border-0 bg-transparent px-1 py-[11px] text-base/[1.65] text-foreground shadow-none placeholder:text-muted-foreground/70 focus-visible:ring-0 focus-visible:outline-none md:text-sm/[1.65] dark:bg-transparent keyboard-tight:max-h-[calc(var(--app-height,100dvh)*0.4)] keyboard-tight:min-h-0 keyboard-tight:py-1';

/**
 * The composer's box around its text and tools. Its focus ring is the
 * box's, on its rounded edge, in light and dark: the text box inside
 * draws none of its own (CB-595). A dashed outline while files are
 * dragged over it.
 */
export const composerBox =
    'shrink-0 rounded-2xl border border-input bg-card px-2 pt-1.5 pb-1.5 text-foreground shadow-[0_3px_14px_rgb(0_0_0/0.024)] transition-[border-color,box-shadow] motion-reduce:transition-none has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-[3px] has-[textarea:focus-visible]:ring-ring/50 data-drop-active:outline-2 data-drop-active:outline-offset-4 data-drop-active:outline-ring data-drop-active:outline-dashed';

/**
 * The round send (or stop) button at the end of a composer. Its 44 px
 * target stays usable beside the tools and the busy turn’s queue action.
 */
export function SendButton({ className, type = 'button', ...props }: ComponentProps<typeof Button>) {
    return (
        <Button
            type={type}
            size="icon"
            className={cn(
                "size-11 min-w-11 shrink-0 rounded-full bg-foreground p-0 text-background hover:bg-foreground/90 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-90 [&_svg:not([class*='size-'])]:size-auto",
                className,
            )}
            {...props}
        />
    );
}

/**
 * Shared by socio and page chats: a full-width text box, then a compact
 * action row. Reading and keyboard order stay text, tools, send; the
 * actions never take space away from the draft. Tools retain 44 px targets
 * without extra gaps between them. A very narrow panel can wrap the send
 * group while keeping its buttons together and aligned to the end.
 */
export function ComposerRow({
    tools,
    text,
    send,
    className,
}: {
    tools: ReactNode;
    text: ReactNode;
    send: ReactNode;
    className?: string;
}) {
    const { t } = useTranslation(['chat.composer']);
    return (
        <div data-slot="composer-row" className={cn('flex min-w-0 flex-col gap-1', className)}>
            <div data-slot="composer-text" className="flex min-w-0 w-full">
                {text}
            </div>
            <div data-slot="composer-toolbar" className="flex min-w-0 flex-wrap items-center gap-1">
                {/* None while their words are still on their way. */}
                {tools && (
                    <div
                        data-slot="composer-tools"
                        role="group"
                        aria-label={t('chat.composer:tools')}
                        className="flex shrink-0 items-center gap-0 [&_button]:size-11 [&_button]:p-0"
                    >
                        {tools}
                    </div>
                )}
                <div data-slot="composer-send" className="ml-auto flex shrink-0 items-center">
                    {send}
                </div>
            </div>
        </div>
    );
}

/** The line under the composer (or in its place, read-only). */
export function ChatNote({ children }: { children: ReactNode }) {
    return (
        <div
            data-slot="chat-note"
            className="mt-0.5 text-center text-[11px]/[normal] text-muted-foreground max-[700px]:leading-[1.7]"
        >
            {children}
        </div>
    );
}
