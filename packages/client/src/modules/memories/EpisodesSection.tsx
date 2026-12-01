import { History, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { dateTimeFormat } from '@socio/shared/locale';
import type { Episode, EpisodesState } from '@socio/shared/memory';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { SectionTitle } from '../../shell/Home';

import { ConfirmDelete } from '@/components/confirm-delete';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const dayFormat = dateTimeFormat({ dateStyle: 'medium' });
const day = (value: number) => dayFormat.format(value);

type Confirming = { kind: 'one'; episode: Episode } | { kind: 'all' };

/**
 * The Memories page's episodes (CB-180): what the person's socios kept of
 * their own chats once those were compacted (decisions, results, what a
 * chat was about), recalled in their other chats of their own and never in
 * one with other people in it. The person searches them and deletes one or
 * all; deleting removes them at once.
 */
export function EpisodesSection({
    dotName,
    chat,
}: {
    dotName: (id: string | null) => string;
    chat: (id: string | null) => { id: string; title: string } | undefined;
}) {
    const { t } = useTranslation(['memories.episodes']);
    const message = useErrorText(['memory']);
    const latestT = useRef(t);
    latestT.current = t;
    const latestMessage = useRef(message);
    latestMessage.current = message;
    const [state, setState] = useState<EpisodesState>();
    const [query, setQuery] = useState('');
    const [confirming, setConfirming] = useState<Confirming>();
    const latest = useRef(0);
    const load = useCallback(async (words: string) => {
        const asked = ++latest.current;
        try {
            const next = await api<EpisodesState>(
                `/memories/episodes${words.trim() ? `?q=${encodeURIComponent(words.trim())}` : ''}`,
            );
            // Only the newest search's answer.
            if (asked === latest.current) {
                setState(next);
            }
        } catch (error) {
            if (asked === latest.current) {
                toast.error(latestMessage.current(error, latestT.current('memories.episodes:load-failed')));
            }
        }
    }, []);
    // As the person types, a moment after they stop.
    useEffect(() => {
        const timer = setTimeout(() => void load(query), query ? 250 : 0);
        return () => clearTimeout(timer);
    }, [query, load]);
    useLiveTopic('memories', () => load(query));

    const remove = async (path: string) => {
        try {
            await api(path, 'DELETE');
            await load(query);
        } catch (error) {
            toast.error(message(error, t('memories.episodes:delete-failed')));
        }
    };

    const episodes = state?.episodes ?? [];
    const total = state?.total ?? 0;
    return (
        <section aria-labelledby="memories-episodes" data-slot="memory-episodes" className="mt-8">
            <SectionTitle id="memories-episodes">{t('memories.episodes:title')}</SectionTitle>
            <p className="mb-4 max-w-160 text-xs leading-[1.7] text-muted-foreground">
                {state
                    ? t('memories.episodes:description-retention', { count: state.retentionDays })
                    : t('memories.episodes:description')}
            </p>
            {total > 0 && (
                <div className="mb-4 flex flex-wrap items-center gap-2">
                    <div className="relative min-w-0 flex-1 basis-60">
                        <Search
                            aria-hidden
                            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                        />
                        <Input
                            type="search"
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={t('memories.episodes:search')}
                            aria-label={t('memories.episodes:search')}
                            maxLength={300}
                            className="h-8 pl-8 text-xs md:text-xs"
                        />
                    </div>
                    <small className="text-xs text-muted-foreground">
                        {t('memories.episodes:count', { count: total })}
                    </small>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="text-xs text-muted-foreground"
                        onClick={() => setConfirming({ kind: 'all' })}
                    >
                        {t('memories.episodes:delete-all')}
                    </Button>
                </div>
            )}
            {episodes.length > 0 ? (
                <ul data-slot="episode-list" className="divide-y rounded-xl border text-[13px]">
                    {episodes.map((episode) => {
                        const thread = chat(episode.threadId);
                        return (
                            <li key={episode.id} data-episode={episode.id} className="flex items-start gap-3 px-4 py-3">
                                <History aria-hidden size={16} className="mt-0.5 shrink-0 text-slate-400" />
                                <div className="min-w-0 flex-1">
                                    <p className="leading-[1.6] break-words whitespace-pre-wrap">
                                        {episode.kind === 'summary' && (
                                            <Badge variant="secondary" className="mr-1.5 py-0 align-[1px] leading-5">
                                                {t('memories.episodes:summary')}
                                            </Badge>
                                        )}
                                        {episode.text}
                                    </p>
                                    <small className="text-xs leading-[1.6] text-muted-foreground">
                                        <Trans
                                            t={t}
                                            i18nKey={
                                                thread ? 'memories.episodes:from-chat' : 'memories.episodes:from-a-chat'
                                            }
                                            values={{ title: thread?.title ?? '', socio: dotName(episode.dotId) }}
                                            components={{
                                                chat: thread ? (
                                                    <Link
                                                        className="underline underline-offset-2 hover:text-foreground"
                                                        to={`/chats/${encodeURIComponent(thread.id)}`}
                                                    />
                                                ) : (
                                                    <span />
                                                ),
                                                time: <LocalTime value={episode.occurredAt} format={day} />,
                                            }}
                                        />
                                    </small>
                                </div>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="size-7.25 shrink-0 text-muted-foreground"
                                    aria-label={t('memories.episodes:delete')}
                                    title={t('memories.episodes:delete')}
                                    onClick={() => setConfirming({ kind: 'one', episode })}
                                >
                                    <Trash2 className="size-3.75" />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                state && (
                    <p
                        data-slot="episodes-empty"
                        className="rounded-xl border border-dashed p-4 text-xs text-muted-foreground"
                    >
                        {total ? t('memories.episodes:no-match') : t('memories.episodes:empty')}
                    </p>
                )
            )}
            {confirming?.kind === 'one' && (
                <ConfirmDelete
                    title={t('memories.episodes:delete-one.title')}
                    slot="delete-episode"
                    onClose={() => setConfirming(undefined)}
                    onConfirm={async () => {
                        await remove(`/memories/episodes/${encodeURIComponent(confirming.episode.id)}`);
                        setConfirming(undefined);
                    }}
                >
                    {t('memories.episodes:delete-one.description')}
                </ConfirmDelete>
            )}
            {confirming?.kind === 'all' && (
                <ConfirmDelete
                    title={t('memories.episodes:delete-all-confirm.title')}
                    slot="delete-all-episodes"
                    action={t('memories.episodes:delete-all')}
                    onClose={() => setConfirming(undefined)}
                    onConfirm={async () => {
                        await remove('/memories/episodes');
                        setConfirming(undefined);
                    }}
                >
                    {t('memories.episodes:delete-all-confirm.description', { count: total })}
                </ConfirmDelete>
            )}
        </section>
    );
}
