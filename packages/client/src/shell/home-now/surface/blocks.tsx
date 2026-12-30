import {
    CalendarClock,
    CircleDot,
    ExternalLink,
    FileText,
    Folder,
    Link2,
    Mail,
    MessageSquare,
    ShieldCheck,
    type LucideIcon,
} from 'lucide-react';
import { createContext, memo, useContext, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { contentText } from '@socio/shared/chat/content-text';
import { HOME_WIDGET_CONFIGS } from '@socio/shared/home/layout';
import { issuePath } from '@socio/shared/issues/issue-board';
import { ISSUE_STATUSES, issueKey } from '@socio/shared/issues/issue-types';
import { MODULE_IDS } from '@socio/shared/modules';
import { isRoom } from '@socio/shared/rooms/room-view';
import { messageAuthor } from '@socio/shared/runs/socio-fields';

import { Mascot } from '../../../locals/Mascot';
import { useApprovalText } from '../../../modules/approvals/request-words';
import { useIssueTerms } from '../../../modules/issues/issue-words';
import { spacePath } from '../../../modules/pages/page-navigation';
import { InvitesDialog } from '../../../modules/rooms/RoomDialogs';
import { useShell } from '../../shell-context';
import type { toneTile } from '../../tones';
import { AskBlock } from '../ask';
import { useHome } from '../home-context';
import { ago, IconTile, when } from '../rows';
import { ShortcutsBlock } from '../shortcuts-block';

import { OLD_CARDS } from './old-cards';
import { usePlaceText } from './place-text';
import { useResource, type Resource } from './use-resource';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** A list block's parts, in px: its height says how many rows show. */
export const HEADER = 40;
export const ROW = 56;
export const FOOT = 32;
export const PAD = 8;
export const listHeight = (rows: number) => HEADER + rows * ROW + FOOT + PAD;
export const rowsFit = (height: number) => Math.max(1, Math.floor((height - HEADER - FOOT - PAD) / ROW));
export const LISTS = new Set(['waiting', 'resume', 'assigned-issues', 'upcoming']);
/** Sized by what they hold. */
export const NATURAL = new Set(['ask', 'shortcuts']);

/** Each kind's size when first placed, in columns and px, and a list's rows. */
export const PLACES: Record<string, { span: number; h: number; rows?: number }> = {
    ask: { span: 12, h: 110 },
    shortcuts: { span: 12, h: 44 },
    waiting: { span: 6, h: listHeight(3), rows: 3 },
    resume: { span: 6, h: listHeight(5), rows: 5 },
    'assigned-issues': { span: 6, h: listHeight(3), rows: 3 },
    upcoming: { span: 6, h: listHeight(3), rows: 3 },
    'issue-chart': { span: 4, h: 240 },
    socios: { span: 12, h: 224 },
    apps: { span: 8, h: 360 },
    glance: { span: 4, h: 240 },
    'recent-chats': { span: 4, h: 288 },
    page: { span: 6, h: 240 },
    chat: { span: 6, h: 240 },
    space: { span: 4, h: 240 },
    link: { span: 4, h: 96 },
};

/** What the blocks read besides the Home's own lists. */
export const BlockData = createContext<{
    issues: readonly { status: string }[];
    /** A list this block draws from didn't load: an empty one isn't known to be empty. */
    failed: (type: string) => boolean;
    /** Takes a block off; not given outside Edit. */
    remove?: (id: string) => void;
}>({ issues: [], failed: () => false });

/** Makes the block it is in tall enough for so many rows. */
export const Grow = createContext<((rows: number) => void) | undefined>(undefined);

interface ListRow {
    key: string;
    kind: string;
    node: ReactNode;
}

const rowClass =
    'flex h-14 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50';

function BlockRow({
    to,
    onClick,
    icon,
    tone = 'slate',
    mark,
    title,
    detail,
    aside,
}: {
    to?: string;
    onClick?: () => void;
    icon?: LucideIcon;
    tone?: keyof typeof toneTile;
    mark?: ReactNode;
    title: string;
    detail: string;
    aside?: string;
}) {
    const body = (
        <>
            {mark ?? <IconTile icon={icon!} tone={tone} />}
            <span className="grid min-w-0 flex-1">
                <span className="truncate text-sm font-medium">{title}</span>
                <span className="truncate text-xs text-muted-foreground">{detail}</span>
            </span>
            {aside && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums @max-[16rem]:hidden">{aside}</span>
            )}
        </>
    );
    return to ? (
        <Link to={to} draggable={false} data-slot="home-now-row" className={rowClass}>
            {body}
        </Link>
    ) : (
        <button type="button" data-slot="home-now-row" onClick={onClick} className={rowClass}>
            {body}
        </button>
    );
}

function useListRows(type: string, openInvites: () => void): { rows: ListRow[]; empty: string } {
    const { t } = useTranslation(['shell.home']);
    const { sections } = useHome();
    const { workspace } = useShell();
    const approvalText = useApprovalText();
    const face = (id: string) => {
        const dot = workspace.dots.find((d) => d.id === id);
        return (
            dot && <Mascot identity={dot.id} character={dot.character} name={dot.name} decorative className="size-8!" />
        );
    };
    if (type === 'waiting') {
        return {
            empty: t('shell.home:now.quiet'),
            rows: [
                ...sections.waiting.approvals.map((approval) => ({
                    key: approval.id,
                    kind: 'approval',
                    node: (
                        <BlockRow
                            to={`/approvals/${encodeURIComponent(approval.id)}`}
                            icon={ShieldCheck}
                            tone="amber"
                            title={approvalText(approval).summary}
                            detail={`${t('shell.home:now.approval-kind')} · ${approval.dotName}`}
                            aside={ago(approval.createdAt)}
                        />
                    ),
                })),
                ...sections.waiting.invites.map((invite) => ({
                    key: invite.roomId,
                    kind: 'invitation',
                    node: (
                        <BlockRow
                            onClick={openInvites}
                            icon={Mail}
                            title={invite.title}
                            detail={t('shell.home:now.invite-kind')}
                        />
                    ),
                })),
            ],
        };
    }
    if (type === 'resume') {
        return {
            empty: t('shell.home:now.resume-empty'),
            rows: sections.resume.map((item) => {
                if (item.kind === 'page') {
                    const space = workspace.spaces.find((one) => one.id === item.page.spaceId);
                    return {
                        key: item.page.id,
                        kind: 'item',
                        node: (
                            <BlockRow
                                to={spacePath(item.page.spaceId, item.page.id)}
                                icon={FileText}
                                title={item.page.title || t('shell.home:now.untitled')}
                                detail={[t('shell.home:now.page'), space?.name].filter(Boolean).join(' · ')}
                                aside={ago(item.at)}
                            />
                        ),
                    };
                }
                const { chat, unread } = item;
                const kind = isRoom(chat) ? t('shell.home:now.room-kind') : t('shell.home:now.chat');
                const who = unread
                    ? t('shell.home:now.unread', { count: unread })
                    : workspace.dots.find((d) => d.id === chat.dotId)?.name;
                return {
                    key: chat.id,
                    kind: 'item',
                    node: (
                        <BlockRow
                            to={`/chats/${encodeURIComponent(chat.id)}`}
                            icon={MessageSquare}
                            mark={face(chat.dotId)}
                            title={chat.title || t('shell.home:now.untitled')}
                            detail={[kind, who].filter(Boolean).join(' · ')}
                            aside={unread ? undefined : ago(item.at)}
                        />
                    ),
                };
            }),
        };
    }
    if (type === 'assigned-issues') {
        return {
            empty: t('shell.home:now.assigned-empty'),
            rows: sections.assigned.map((issue) => ({
                key: String(issue.number),
                kind: 'issue',
                node: (
                    <BlockRow
                        to={issuePath(issue.number)}
                        icon={CircleDot}
                        tone="orange"
                        title={issue.title}
                        detail={`${t('shell.home:now.issue-kind')} · ${issueKey(issue.number)}`}
                        aside={ago(issue.updatedAt)}
                    />
                ),
            })),
        };
    }
    return {
        empty: t('shell.home:now.upcoming-empty'),
        rows: sections.upcoming.map((task) => ({
            key: task.id,
            kind: 'run',
            node: (
                <BlockRow
                    to={`/schedules/${encodeURIComponent(task.id)}`}
                    icon={CalendarClock}
                    tone="mint"
                    title={task.title || task.prompt}
                    detail={workspace.dots.find((d) => d.id === task.dotId)?.name ?? ''}
                    aside={when(task.nextRunAt!)}
                />
            ),
        })),
    };
}

/** What a cut list says it leaves out, each kind by name; approvals are never left unsaid. */
function useMore() {
    const { t } = useTranslation(['shell.home']);
    return (type: string, hidden: readonly ListRow[]): { to?: string; label: string }[] => {
        const count = (kind: string) => hidden.filter((row) => row.kind === kind).length;
        if (type === 'waiting') {
            const approvals = count('approval');
            const invitations = count('invitation');
            return [
                ...(approvals
                    ? [{ to: '/approvals', label: t('shell.home:now.more-approvals', { count: approvals }) }]
                    : []),
                ...(invitations ? [{ label: t('shell.home:now.more-invites', { count: invitations }) }] : []),
            ];
        }
        if (!hidden.length) {
            return [];
        }
        const n = { count: hidden.length };
        return [
            type === 'resume'
                ? { label: t('shell.home:now.more-resume', n) }
                : type === 'upcoming'
                  ? { to: '/schedules', label: t('shell.home:now.more-upcoming', n) }
                  : { to: '/issues', label: t('shell.home:now.more-issues', n) },
        ];
    };
}

function Card({
    title,
    icon: Icon,
    children,
    to,
}: {
    title: string;
    icon?: LucideIcon;
    children: ReactNode;
    to?: string;
}) {
    const { t } = useTranslation(['shell.home']);
    return (
        <section
            aria-label={title}
            className="flex h-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs"
        >
            <h2
                className="flex shrink-0 items-center gap-2 px-4 text-sm font-medium text-muted-foreground"
                style={{ height: HEADER }}
            >
                {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
                <span className="truncate">{title}</span>
                {to && (
                    <Link
                        to={to}
                        aria-label={t('shell.home:now.open-named', { name: title })}
                        className="mr-14 ml-auto rounded p-1 hover:text-foreground"
                    >
                        <ExternalLink className="size-3.5" />
                    </Link>
                )}
            </h2>
            {children}
        </section>
    );
}

function ListBlock({ type, height, scroll }: { type: string; height: number; scroll: boolean }) {
    const { invites, reloadInvites } = useHome();
    const { failed } = useContext(BlockData);
    const { t } = useTranslation(['shell.home']);
    const placeText = usePlaceText();
    const moreOf = useMore();
    const [reviewing, setReviewing] = useState(false);
    // "More" of Pick up has no page to go to: the block grows to hold the rest.
    const grow = useContext(Grow);
    const { rows, empty } = useListRows(type, () => setReviewing(true));
    const fits = rowsFit(height);
    const hidden = rows.slice(fits);
    // As tall as a block gets: the rest is reached by scrolling in it.
    const [opened, setOpened] = useState(false);
    const scrolls = scroll || (opened && !!hidden.length);
    return (
        <Card title={placeText(type).title}>
            {/* On the canvas the block scrolls inside itself; on the page it is cut at a whole row. */}
            <ul
                data-scroll={scrolls || undefined}
                className={cn('min-h-0 px-1.5', scrolls ? 'overflow-y-auto overscroll-contain' : 'overflow-hidden')}
                style={{ height: fits * ROW }}
            >
                {(scrolls ? rows : rows.slice(0, fits)).map((row) => (
                    <li key={row.key}>{row.node}</li>
                ))}
                {!rows.length && (
                    <li className="px-2.5 py-3 text-sm text-muted-foreground">
                        {failed(type) ? t('shell.home:now.widget-failed') : empty}
                    </li>
                )}
            </ul>
            <div
                data-slot="home-more"
                className="mt-auto flex shrink-0 items-center gap-3 px-4 text-xs text-muted-foreground"
                style={{ height: FOOT, marginBottom: PAD }}
            >
                {/* Part of the list didn't load: what shows isn't all there is. */}
                {!!rows.length && failed(type) && <span role="alert">{t('shell.home:now.failed')}</span>}
                {moreOf(type, scrolls && type === 'resume' ? [] : hidden).map((more) =>
                    more.to ? (
                        <Link key={more.label} to={more.to} className="underline-offset-4 hover:underline">
                            {more.label}
                        </Link>
                    ) : (
                        <button
                            key={more.label}
                            type="button"
                            data-slot="home-more-button"
                            className="underline-offset-4 hover:underline"
                            onClick={() => {
                                if (type !== 'resume') {
                                    setReviewing(true);
                                    return;
                                }
                                setOpened(true);
                                grow?.(Math.min(rows.length, 12));
                            }}
                        >
                            {more.label}
                        </button>
                    ),
                )}
            </div>
            {type === 'waiting' && (
                <InvitesDialog
                    open={reviewing}
                    onOpenChange={setReviewing}
                    invites={[...invites]}
                    onChanged={reloadInvites}
                />
            )}
        </Card>
    );
}

/** A block whose thing can't be shown: why, and what can be done about it. */
function Unavailable({ id, title, status, retry }: { id: string; title: string; status: string; retry?: () => void }) {
    const { t } = useTranslation(['shell.home']);
    // Only while Home is being edited.
    const { remove } = useContext(BlockData);
    return (
        <Card title={title}>
            <div data-slot="home-unavailable" data-why={status} className="grid justify-items-start gap-2 px-4 pb-3">
                {status !== 'loading' && (
                    <>
                        <p className="text-sm text-muted-foreground">
                            {status === 'gone' ? t('shell.home:now.gone') : t('shell.home:now.widget-failed')}
                        </p>
                        {status === 'gone' ? (
                            remove && (
                                <Button size="sm" variant="outline" data-nodrag onClick={() => remove(id)}>
                                    {t('shell.home:now.menu.remove')}
                                </Button>
                            )
                        ) : (
                            <Button size="sm" variant="outline" data-nodrag onClick={retry}>
                                {t('shell.home:now.retry')}
                            </Button>
                        )}
                    </>
                )}
            </div>
        </Card>
    );
}

const plain = (markdown: string) =>
    markdown
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#*_>`|[\]]/g, '')
        .replace(/\(\/[^)]*\)/g, '');
const Fade = ({ children }: { children: ReactNode }) => (
    <div className="min-h-0 flex-1 overflow-hidden px-4 pb-2 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]">
        {children}
    </div>
);
function PageBlock({ id, spaceId, pageId }: { id: string; spaceId: string; pageId: string }) {
    const placeText = usePlaceText();
    const { workspace } = useShell();
    const page: Resource<{ title: string; content: string }> = useResource(
        `/spaces/${encodeURIComponent(spaceId)}/pages/${encodeURIComponent(pageId)}`,
        workspace.spaces.some((item) => item.id === spaceId),
    );
    if (page.status !== 'ready') {
        return <Unavailable id={id} title={placeText('page').title} status={page.status} retry={page.retry} />;
    }
    return (
        <Card title={page.value.title || placeText('page').title} icon={FileText} to={spacePath(spaceId, pageId)}>
            <Fade>
                <p className="text-sm leading-relaxed whitespace-pre-line">{plain(page.value.content).slice(0, 900)}</p>
            </Fade>
        </Card>
    );
}

/** The last few things said: people and socios, not a turn's inner steps. */
export function saidIn(messages: readonly { id: string; role: string; content?: unknown }[]) {
    return messages
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .map((message) => {
            const author = messageAuthor(message);
            // In a Room, another person's words are not the reader's own.
            const mine = message.role === 'user' && (!author || !!author.you);
            const who = message.role === 'user' && !mine ? author?.name : undefined;
            return { id: message.id, mine, who, text: plain(contentText(message.content)).trim() };
        })
        .filter((message) => message.text)
        .slice(-6);
}

function ChatBlock({ id, threadId }: { id: string; threadId: string }) {
    const { workspace } = useShell();
    const placeText = usePlaceText();
    const chat = [...workspace.conversations, ...(workspace.archived ?? [])].find((item) => item.id === threadId);
    // Gone from their chats is gone here, whatever was read before.
    const transcript: Resource<{ messages?: { id: string; role: string; content?: unknown }[] }> = useResource(
        `/conversations/${encodeURIComponent(threadId)}/transcript`,
        !!chat,
    );
    if (!chat || transcript.status !== 'ready') {
        return (
            <Unavailable
                id={id}
                title={placeText('chat').title}
                status={transcript.status === 'ready' ? 'gone' : transcript.status}
                retry={transcript.retry}
            />
        );
    }
    return (
        <Card title={chat.title} icon={MessageSquare} to={`/chats/${encodeURIComponent(threadId)}`}>
            <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden px-4 pb-3">
                {saidIn(transcript.value.messages ?? []).map((message) => (
                    <p
                        key={message.id}
                        className={cn(
                            'line-clamp-3 shrink-0 rounded-lg px-3 py-1.5 text-sm',
                            message.mine
                                ? 'ml-8 self-end bg-primary text-primary-foreground'
                                : 'mr-8 self-start bg-muted',
                        )}
                    >
                        {message.who && <span className="block text-xs text-muted-foreground">{message.who}</span>}
                        {message.text}
                    </p>
                ))}
            </div>
        </Card>
    );
}

function SpaceBlock({ id, spaceId }: { id: string; spaceId: string }) {
    const { t } = useTranslation(['shell.home']);
    const { workspace } = useShell();
    const placeText = usePlaceText();
    const space = workspace.spaces.find((item) => item.id === spaceId);
    const tree: Resource<{ id: string; title: string }[]> = useResource(
        `/spaces/${encodeURIComponent(spaceId)}/page-tree`,
        !!space,
    );
    if (!space || tree.status !== 'ready') {
        const status = tree.status === 'ready' ? 'gone' : tree.status;
        return <Unavailable id={id} title={placeText('space').title} status={status} retry={tree.retry} />;
    }
    return (
        <Card title={space.name} icon={Folder} to={spacePath(spaceId)}>
            <Fade>
                <ul className="grid gap-1.5 text-sm">
                    {tree.value.map((page) => (
                        <li key={page.id}>
                            <Link
                                draggable={false}
                                className="flex items-center gap-2 rounded hover:underline"
                                to={spacePath(spaceId, page.id)}
                            >
                                <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate">{page.title || t('shell.home:now.untitled')}</span>
                            </Link>
                        </li>
                    ))}
                    {!tree.value.length && <li className="text-muted-foreground">{t('shell.home:now.no-pages')}</li>}
                </ul>
            </Fade>
        </Card>
    );
}

function LinkBlock({ id, config }: { id: string; config: unknown }) {
    const placeText = usePlaceText();
    // Checked again where it is drawn: only http(s), whatever is stored.
    const link = HOME_WIDGET_CONFIGS.link.safeParse(config).data;
    if (!link) {
        return <Unavailable id={id} title={placeText('link').title} status="gone" />;
    }
    // Nothing is fetched for a link: no preview, no icon.
    return (
        <a
            href={link.url}
            target="_blank"
            rel="noreferrer noopener"
            draggable={false}
            className="flex h-full items-center gap-3 overflow-hidden rounded-xl border bg-card px-4 shadow-xs hover:bg-accent"
        >
            <IconTile icon={Link2} tone="sky" />
            <span className="grid min-w-0">
                <span className="truncate text-sm font-medium">{link.title || new URL(link.url).host}</span>
                <span className="truncate text-xs text-muted-foreground">{link.url}</span>
            </span>
        </a>
    );
}

function IssueChart() {
    const { issues } = useContext(BlockData);
    const placeText = usePlaceText();
    const terms = useIssueTerms();
    const { failed } = useContext(BlockData);
    const { t } = useTranslation(['shell.home']);
    const bars = ISSUE_STATUSES.map((status) => ({
        status,
        n: issues.filter((issue) => issue.status === status).length,
    }));
    const most = Math.max(1, ...bars.map((bar) => bar.n));
    return (
        <Card title={placeText('issue-chart').title} icon={CircleDot} to="/issues">
            {failed('issue-chart') && (
                <p role="alert" className="px-4 pb-1 text-xs text-muted-foreground">
                    {t('shell.home:now.widget-failed')}
                </p>
            )}
            {/* Nothing read at all: no bars of zeros that look like an answer. */}
            <div
                hidden={failed('issue-chart') && !issues.length}
                className="flex min-h-0 flex-1 items-stretch gap-2 px-4 pb-3"
            >
                {bars.map((bar) => (
                    <div key={bar.status} className="flex min-w-0 flex-1 flex-col justify-end gap-1 text-center">
                        <span className="text-xs tabular-nums">{bar.n}</span>
                        <div
                            className="min-h-1 rounded-t-md bg-primary/80 transition-[height]"
                            style={{ height: `${(bar.n / most) * 65}%` }}
                        />
                        <span className="truncate text-[11px] text-muted-foreground">{terms.status(bar.status)}</span>
                    </div>
                ))}
            </div>
        </Card>
    );
}

/**
 * One block's content, at the height it has been given. Kept while blocks
 * only move: a drag re-renders positions, not what is in them.
 */
export const BlockBody = memo(BlockContent);

function BlockContent({
    id,
    type,
    config,
    height,
    scroll = false,
}: {
    id: string;
    type: string;
    config: unknown;
    height: number;
    scroll?: boolean;
}) {
    const { cards } = useHome();
    const placeText = usePlaceText();
    // Its area isn't open to them (now): say so, and offer to take the block off.
    const needs = type === 'assigned-issues' || type === 'issue-chart' ? MODULE_IDS.issues : undefined;
    const area = type === 'page' || type === 'space' ? MODULE_IDS.spaces : needs;
    if (area && !cards.some((card) => card.id === area)) {
        return <Unavailable id={id} title={placeText(type).title} status="gone" />;
    }
    if (LISTS.has(type)) {
        return <ListBlock type={type} height={height} scroll={scroll} />;
    }
    const ref = (config ?? {}) as Record<string, string>;
    if (type === 'page') {
        return <PageBlock id={id} spaceId={ref.spaceId!} pageId={ref.pageId!} />;
    }
    if (type === 'chat') {
        return <ChatBlock id={id} threadId={ref.threadId!} />;
    }
    if (type === 'space') {
        return <SpaceBlock id={id} spaceId={ref.spaceId!} />;
    }
    if (type === 'link') {
        return <LinkBlock id={id} config={config} />;
    }
    if (type === 'issue-chart') {
        return <IssueChart />;
    }
    if (type === 'ask') {
        return <AskBlock />;
    }
    const old = OLD_CARDS[type];
    if (old) {
        return <Card title={placeText(type).title}>{old()}</Card>;
    }
    return type === 'shortcuts' ? <ShortcutsBlock config={config} /> : null;
}
