import { ExternalLink } from 'lucide-react';
import { useState, type MouseEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { openInHost } from '@socio/plugin-ui';
import { REPLY_STATUSES, type ReplyStatus } from '@socio/shared/planner';
import { intentUrl } from '@socio/shared/x-post';

import { plannerCall } from './api';
import { CountRing } from './CountRing';
import type { PlannerState, ReplyItem } from './types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/** An example of the address a source post has; a link, never words to translate. */
const SOURCE_URL_EXAMPLE = 'https://x.com/someone/status/1';

function openInX(url: string, event: MouseEvent<HTMLAnchorElement>) {
    if (openInHost(url)) {
        event.preventDefault();
    }
}

export function Replies({
    replies,
    onChange,
    onError,
}: {
    replies: ReplyItem[];
    onChange: (state: PlannerState) => void;
    onError: (message: string) => void;
}) {
    const { t } = useTranslation(['planner']);
    const [adding, setAdding] = useState(false);
    return (
        <div className="grid gap-3">
            {replies.length === 0 && !adding && (
                <Card>
                    <CardHeader>
                        <CardTitle>{t('planner:replies.empty-title')}</CardTitle>
                        <CardDescription>{t('planner:replies.empty-text')}</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <Button type="button" onClick={() => setAdding(true)}>
                            {t('planner:replies.start')}
                        </Button>
                    </CardContent>
                </Card>
            )}
            {replies.map((reply) => (
                <ReplyCard key={reply.id} reply={reply} onChange={onChange} onError={onError} />
            ))}
            {(adding || replies.length > 0) && <NewReply onChange={onChange} onError={onError} />}
        </div>
    );
}

function ReplyCard({
    reply,
    onChange,
    onError,
}: {
    reply: ReplyItem;
    onChange: (state: PlannerState) => void;
    onError: (message: string) => void;
}) {
    const { t } = useTranslation(['planner']);
    const [draft, setDraft] = useState(reply.draft);
    const [busy, setBusy] = useState(false);
    const url = intentUrl(draft, reply.sourceId);
    const save = async (status: ReplyStatus, text = draft) => {
        setBusy(true);
        try {
            onChange(
                await plannerCall<PlannerState>('PATCH', `/api/replies/${encodeURIComponent(reply.id)}`, {
                    draft: text,
                    status,
                }),
            );
        } catch (reason) {
            onError(reason instanceof Error ? reason.message : t('planner:replies.save-failed'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card>
            <CardHeader>
                <div className="flex items-start gap-3">
                    <div
                        className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold"
                        aria-hidden="true"
                    >
                        {(reply.author || '?').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                        <CardTitle className="text-base">@{reply.author}</CardTitle>
                        <a
                            className="text-sm text-primary underline-offset-4 hover:underline"
                            href={reply.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            {t('planner:replies.source')}
                        </a>
                    </div>
                </div>
                <CardAction>
                    <Badge variant={reply.status === 'todo' ? 'default' : 'outline'}>
                        {t(`planner:reply-status.${reply.status}`)}
                    </Badge>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-3">
                <blockquote className="border-l-2 border-border pl-3 text-sm text-muted-foreground">
                    {reply.excerpt.trim() || t('planner:replies.no-excerpt')}
                </blockquote>
                <div className="grid gap-1">
                    <p className="text-xs font-medium text-muted-foreground">{t('planner:replies.why')}</p>
                    <p className="text-sm">{reply.why.trim() || t('planner:replies.no-why')}</p>
                </div>
                <Textarea
                    value={draft}
                    aria-label={t('planner:replies.draft-label', { author: reply.author })}
                    onChange={(event) => setDraft(event.target.value)}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <CountRing text={draft} />
                    <div className="flex flex-wrap gap-2" role="group" aria-label={t('planner:replies.status')}>
                        {REPLY_STATUSES.map((status) => (
                            <Button
                                key={status}
                                type="button"
                                size="sm"
                                variant={reply.status === status ? 'secondary' : 'outline'}
                                disabled={busy}
                                onClick={() => void save(status)}
                            >
                                {t(`planner:reply-status.${status}`)}
                            </Button>
                        ))}
                        {draft.trim() ? (
                            <Button size="sm" asChild>
                                <a
                                    href={url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(event) => openInX(url, event)}
                                >
                                    <ExternalLink /> {t('planner:open-in-x')}
                                </a>
                            </Button>
                        ) : (
                            <Button size="sm" type="button" disabled>
                                <ExternalLink /> {t('planner:open-in-x')}
                            </Button>
                        )}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function NewReply({
    onChange,
    onError,
}: {
    onChange: (state: PlannerState) => void;
    onError: (message: string) => void;
}) {
    const { t } = useTranslation(['planner']);
    const [sourceUrl, setSourceUrl] = useState('');
    const [sourceId, setSourceId] = useState('');
    const [author, setAuthor] = useState('');
    const [excerpt, setExcerpt] = useState('');
    const [why, setWhy] = useState('');
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const add = async () => {
        setBusy(true);
        try {
            onChange(
                await plannerCall<PlannerState>('POST', '/api/replies', {
                    sourceUrl,
                    sourceId,
                    author,
                    excerpt,
                    why,
                    draft,
                }),
            );
            setSourceUrl('');
            setSourceId('');
            setAuthor('');
            setExcerpt('');
            setWhy('');
            setDraft('');
        } catch (reason) {
            onError(reason instanceof Error ? reason.message : t('planner:new-reply.add-failed'));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card>
            <CardHeader>
                <CardTitle>{t('planner:new-reply.title')}</CardTitle>
                <CardDescription>{t('planner:new-reply.description')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1.5 text-sm font-medium">
                        {t('planner:new-reply.source-url')}
                        <Input
                            type="url"
                            value={sourceUrl}
                            placeholder={SOURCE_URL_EXAMPLE}
                            onChange={(event) => setSourceUrl(event.target.value)}
                        />
                    </label>
                    <label className="grid gap-1.5 text-sm font-medium">
                        {t('planner:new-reply.source-id')}
                        <Input value={sourceId} maxLength={40} onChange={(event) => setSourceId(event.target.value)} />
                    </label>
                    <label className="grid gap-1.5 text-sm font-medium">
                        {t('planner:new-reply.author')}
                        <Input
                            value={author}
                            maxLength={40}
                            placeholder={t('planner:new-reply.author-placeholder')}
                            onChange={(event) => setAuthor(event.target.value)}
                        />
                    </label>
                </div>
                <label className="grid gap-1.5 text-sm font-medium">
                    {t('planner:new-reply.excerpt')}
                    <Textarea
                        value={excerpt}
                        placeholder={t('planner:new-reply.excerpt-placeholder')}
                        onChange={(event) => setExcerpt(event.target.value)}
                    />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                    {t('planner:new-reply.why')}
                    <Textarea value={why} onChange={(event) => setWhy(event.target.value)} />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                    {t('planner:new-reply.draft')}
                    <Textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
                </label>
                <CountRing text={draft} />
                <Button type="button" className="justify-self-start" disabled={busy} onClick={() => void add()}>
                    {t('planner:new-reply.add')}
                </Button>
            </CardContent>
        </Card>
    );
}
