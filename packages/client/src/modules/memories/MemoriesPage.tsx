import { BookOpen, Check, MoreHorizontal, Plus, Sparkles, Trash2, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import { PROFILE_FIELDS, type MemoriesState, type MemoryItem } from '@socio/shared/memory';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, apiIfChanged, PollTags, UNCHANGED } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { useLoaderSeed } from '../../lib/page-loader';
import { Mascot } from '../../locals/Mascot';
import { SectionTitle } from '../../shell/Home';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { EpisodesSection } from './EpisodesSection';
import { MemoryEditor, ProfileEditor, useProfileLabel } from './MemoryDialogs';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

/** "Oct 12, 2026", in the reader's words once hydrated. */
const dayFormat = dateTimeFormat({ dateStyle: 'medium' });
const day = (value: number) => dayFormat.format(value);
const EMPTY: MemoriesState = { profile: null, memories: [], proposals: [] };

type Editing =
    | { kind: 'memory'; memory?: MemoryItem }
    | { kind: 'profile' }
    | { kind: 'forget'; memory: MemoryItem }
    | { kind: 'clear-profile' };

const ghost = 'size-7.25 text-muted-foreground';

/**
 * `/memories` (CB-106): what the person's socios know about them. Their
 * profile, the proposals their socios made (used only once approved) and
 * the memories in use, each with where it came from, when it was last
 * confirmed and whether team chats get it. Only theirs: the API serves
 * each person their own.
 */
export function MemoriesPage({ initial }: { initial?: MemoriesState } = {}) {
    const shell = useShell();
    const { t } = useTranslation(['memories']);
    const message = useErrorText(['memory']);
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const profileLabel = useProfileLabel();
    const { workspace, state: shellState } = shell;
    const [state, setState] = useState<MemoriesState | undefined>(initial);
    const [editing, setEditing] = useState<Editing>();
    const seeded = useRef(!!initial);
    const [tags] = useState(() => new PollTags());
    useLoaderSeed(initial, (next) => {
        tags.forget();
        setState(next);
    });
    const load = useCallback(
        () =>
            apiIfChanged<MemoriesState>('/memories', tags.get('/memories'))
                .then((answer) => {
                    if (answer === UNCHANGED) {
                        return;
                    }
                    setState(answer.data);
                    tags.set('/memories', answer.tag);
                })
                .catch((error: unknown) =>
                    toast.error(latestMessage.current(error, latestT.current('memories:load-failed'))),
                ),
        [tags],
    );
    // A socio's proposal arrives from the server: a poll finds it.
    useEffect(() => {
        if (seeded.current) {
            seeded.current = false;
        } else {
            void load();
        }
        const timer = setInterval(() => void load(), 15_000);
        return () => clearInterval(timer);
    }, [load]);
    useLiveTopic('memories', load);
    // A memory added from the palette (the shell's dialog).
    const shellMemories = shellState.memories;
    const firstShell = useRef(shellMemories);
    useEffect(() => {
        if (shellMemories !== firstShell.current) {
            void load();
        }
    }, [shellMemories, load]);

    /** Runs a write, then reloads; resolves to an error to show, if any. */
    const write = async (path: string, method: string, body: unknown = {}) => {
        try {
            await api(path, method, body);
            await load();
            return undefined;
        } catch (error) {
            return message(error, t('memories:save-failed'));
        }
    };
    const act = async (path: string, method: string) => {
        const failed = await write(path, method);
        if (failed) {
            toast.error(failed);
        }
    };
    const dotName = (id: string | null) =>
        workspace.dots.find((dot) => dot.id === id)?.name ?? t('memories:origin.a-socio');
    const chat = (id: string | null) =>
        id ? [...workspace.conversations, ...(workspace.archived ?? [])].find((thread) => thread.id === id) : undefined;
    const { profile, memories, proposals, timeZoneMoved } = state ?? EMPTY;
    const allowed = shellState.settings.memoryAllowed;
    // A detected time zone that followed the browser (CB-176): its note is
    // shown this once, for as long as the page is open.
    const [movedNote, setMovedNote] = useState<string>();
    useEffect(() => {
        if (!timeZoneMoved) {
            return;
        }
        setMovedNote(timeZoneMoved);
        void api('/memories/time-zone-note/seen', 'POST', {
            zone: timeZoneMoved,
        }).catch(() => undefined);
    }, [timeZoneMoved]);

    const origin = (memory: MemoryItem) => {
        // Asked of a socio in a chat (CB-172), it is the person's own too.
        const asked = memory.source === 'person' && !!memory.dotId;
        if (memory.source === 'person' && !asked) {
            return t('memories:origin.you');
        }
        const thread = chat(memory.threadId);
        const socio = dotName(memory.dotId);
        const notes = memory.source === 'notes';
        if (!thread) {
            return asked
                ? t('memories:origin.asked', { socio })
                : notes
                  ? t('memories:origin.proposed-notes', { socio })
                  : t('memories:origin.proposed', { socio });
        }
        return (
            <Trans
                t={t}
                i18nKey={
                    // The three take the same values.
                    (asked
                        ? 'memories:origin.asked-in'
                        : notes
                          ? 'memories:origin.proposed-in-notes'
                          : 'memories:origin.proposed-in') as 'memories:origin.asked-in'
                }
                values={{ socio, title: thread.title }}
                components={{
                    chat: (
                        <Link
                            className="underline underline-offset-2 hover:text-foreground"
                            to={`/chats/${encodeURIComponent(thread.id)}`}
                        />
                    ),
                }}
            />
        );
    };

    return (
        <WorkspacePage
            slot="memories-page"
            module={MODULE_IDS.memories}
            title={t('memories:title')}
            actions={
                <Button size="sm" onClick={() => setEditing({ kind: 'memory' })}>
                    <Plus />
                    {t('memories:add')}
                </Button>
            }
            description={t('memories:description')}
        >
            {!allowed && (
                <p
                    data-slot="memories-off"
                    className="mb-5 rounded-xl border border-dashed p-4 text-xs text-muted-foreground"
                >
                    {t('memories:off')}
                </p>
            )}

            <section aria-labelledby="memories-profile" className="mb-8">
                <SectionTitle id="memories-profile">{t('memories:profile.title')}</SectionTitle>
                <Card data-slot="memory-profile" className="gap-0 rounded-xl p-5.5 shadow-none">
                    <UserRound size={18} className="text-slate-400" />
                    {movedNote && (
                        <p
                            role="status"
                            data-slot="time-zone-moved"
                            className="mt-4 -mb-2 text-xs leading-[1.6] text-muted-foreground"
                        >
                            {t('memories:profile.time-zone-moved', { zone: movedNote })}
                        </p>
                    )}
                    {profile ? (
                        <dl className="mt-4 mb-5 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-[13px] leading-[1.6] max-[700px]:grid-cols-1 max-[700px]:gap-y-0.5">
                            {PROFILE_FIELDS.filter((name) => profile.fields[name]).map((name) => (
                                <div key={name} className="contents">
                                    <dt className="text-xs text-muted-foreground max-[700px]:mt-2">
                                        {profileLabel(name)}
                                    </dt>
                                    <dd className="whitespace-pre-wrap">
                                        {profile.fields[name]}
                                        {name === 'timezone' && profile.timezoneDetected && (
                                            <span
                                                className="text-muted-foreground"
                                                data-slot="profile-timezone-detected"
                                            >
                                                {' '}
                                                {t('memories:profile.detected')}
                                            </span>
                                        )}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    ) : (
                        <p className="mt-4 mb-5 text-[13px] leading-[1.7] text-muted-foreground">
                            {t('memories:profile.empty')}
                        </p>
                    )}
                    <div className="flex flex-wrap items-center gap-0.75">
                        <small className="mr-auto text-xs text-muted-foreground">
                            {profile ? (
                                <Trans
                                    t={t}
                                    i18nKey={
                                        profile.shareable
                                            ? 'memories:profile.updated-shared'
                                            : 'memories:profile.updated'
                                    }
                                    components={{ time: <LocalTime value={profile.updatedAt} format={day} /> }}
                                />
                            ) : (
                                t('memories:profile.not-filled')
                            )}
                        </small>
                        {profile && (
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                className={ghost}
                                aria-label={t('memories:profile.clear')}
                                onClick={() => setEditing({ kind: 'clear-profile' })}
                            >
                                <Trash2 className="size-3.75" />
                            </Button>
                        )}
                        <Button
                            variant="outline"
                            size="sm"
                            className="text-xs"
                            onClick={() => setEditing({ kind: 'profile' })}
                        >
                            {profile ? t('memories:profile.edit') : t('memories:profile.add')}
                        </Button>
                    </div>
                </Card>
            </section>

            {proposals.length > 0 && (
                <section aria-labelledby="memories-proposals" className="mb-8">
                    <SectionTitle id="memories-proposals">{t('memories:proposals.title')}</SectionTitle>
                    <div data-slot="memory-proposals" className="grid grid-cols-2 gap-4 max-[920px]:grid-cols-1">
                        {proposals.map((memory) => (
                            <Card
                                role="article"
                                key={memory.id}
                                data-proposal={memory.id}
                                className="gap-0 rounded-xl border-dashed p-5.5 shadow-none"
                            >
                                <Sparkles size={18} className="text-slate-400" />
                                <p className="mt-4 mb-2 text-[13px] leading-[1.7] whitespace-pre-wrap">{memory.text}</p>
                                <small className="mb-4.5 text-xs leading-[1.6] text-muted-foreground">
                                    {origin(memory)}
                                    {' · '}
                                    <LocalTime value={memory.createdAt} format={day} />
                                </small>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <Button
                                        size="sm"
                                        className="text-xs"
                                        onClick={() =>
                                            void act(`/memories/${encodeURIComponent(memory.id)}/approve`, 'POST')
                                        }
                                    >
                                        <Check className="size-3.5" />
                                        {t('memories:proposals.remember')}
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="text-xs"
                                        onClick={() => setEditing({ kind: 'memory', memory })}
                                    >
                                        {t('memories:proposals.edit')}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="text-xs text-muted-foreground"
                                        onClick={() => void act(`/memories/${encodeURIComponent(memory.id)}`, 'DELETE')}
                                    >
                                        {t('memories:proposals.not-now')}
                                    </Button>
                                </div>
                            </Card>
                        ))}
                    </div>
                </section>
            )}

            {memories.length > 0 && (
                <section aria-labelledby="memories-kept">
                    <SectionTitle id="memories-kept">{t('memories:kept.title')}</SectionTitle>
                    <div data-slot="memory-list" className="grid grid-cols-2 gap-4 max-[920px]:grid-cols-1">
                        {memories.map((memory) => (
                            <Card
                                role="article"
                                key={memory.id}
                                data-memory={memory.id}
                                className="gap-0 rounded-xl p-5.5 shadow-none"
                            >
                                <div className="flex h-4.5 items-center justify-between gap-2">
                                    <BookOpen size={18} className="text-slate-400" />
                                    {memory.shareable && (
                                        <Badge variant="secondary" className="py-0 leading-5">
                                            {t('memories:kept.team')}
                                        </Badge>
                                    )}
                                </div>
                                <p className="mt-4 mb-2 text-[13px] leading-[1.7] whitespace-pre-wrap">{memory.text}</p>
                                <small className="mb-4 text-xs leading-[1.6] text-muted-foreground">
                                    {origin(memory)}
                                </small>
                                <div className="flex items-center gap-0.75">
                                    <small className="mr-auto text-xs text-muted-foreground">
                                        <Trans
                                            t={t}
                                            i18nKey="memories:kept.confirmed"
                                            components={{
                                                time: (
                                                    <LocalTime
                                                        value={memory.confirmedAt ?? memory.updatedAt}
                                                        format={day}
                                                    />
                                                ),
                                            }}
                                        />
                                    </small>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ghost}
                                        aria-label={t('memories:kept.still-true')}
                                        title={t('memories:kept.still-true')}
                                        onClick={() =>
                                            void act(`/memories/${encodeURIComponent(memory.id)}/confirm`, 'POST')
                                        }
                                    >
                                        <Check className="size-4" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ghost}
                                        aria-label={t('memories:kept.edit')}
                                        onClick={() => setEditing({ kind: 'memory', memory })}
                                    >
                                        <MoreHorizontal className="size-4.25" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className={ghost}
                                        aria-label={t('memories:kept.forget')}
                                        onClick={() => setEditing({ kind: 'forget', memory })}
                                    >
                                        <Trash2 className="size-3.75" />
                                    </Button>
                                </div>
                            </Card>
                        ))}
                    </div>
                </section>
            )}
            {state && !memories.length && !proposals.length && (
                <div data-slot="memories-empty" className="mx-auto my-15 max-w-110 text-center max-[700px]:mt-7.5">
                    <Mascot className="size-35 opacity-85" />
                    <h2 className="mb-4.5 text-[22px] font-semibold tracking-tight">{t('memories:empty.title')}</h2>
                    <p className="text-xs leading-[1.9] text-muted-foreground">{t('memories:empty.description')}</p>
                </div>
            )}

            <EpisodesSection dotName={dotName} chat={chat} />

            {editing?.kind === 'memory' && (
                <MemoryEditor
                    memory={editing.memory}
                    onClose={() => setEditing(undefined)}
                    onSave={(body) =>
                        editing.memory
                            ? write(`/memories/${encodeURIComponent(editing.memory.id)}`, 'PUT', body)
                            : write('/memories', 'POST', body)
                    }
                />
            )}
            {editing?.kind === 'profile' && (
                <ProfileEditor
                    profile={profile}
                    onClose={() => setEditing(undefined)}
                    onSave={(body) => write('/memories/profile', 'PUT', body)}
                />
            )}
            {editing?.kind === 'forget' && (
                <ConfirmDelete
                    title={t('memories:forget.title')}
                    slot="forget-memory"
                    action={t('memories:forget.action')}
                    onClose={() => setEditing(undefined)}
                    onConfirm={async () => {
                        await act(`/memories/${encodeURIComponent(editing.memory.id)}`, 'DELETE');
                        setEditing(undefined);
                    }}
                >
                    {t('memories:forget.description')}
                </ConfirmDelete>
            )}
            {editing?.kind === 'clear-profile' && (
                <ConfirmDelete
                    title={t('memories:clear.title')}
                    slot="clear-profile"
                    action={t('memories:clear.action')}
                    onClose={() => setEditing(undefined)}
                    onConfirm={async () => {
                        await act('/memories/profile', 'DELETE');
                        setEditing(undefined);
                    }}
                >
                    {t('memories:clear.description')}
                </ConfirmDelete>
            )}
        </WorkspacePage>
    );
}
