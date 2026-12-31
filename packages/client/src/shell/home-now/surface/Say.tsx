import { randomUUID } from '@ag-ui/client';
import { ArrowUp, MessagesSquare, SquarePen, Sparkles } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { AskLookup, AskOpened } from '@socio/shared/ask';
import { threadRunning } from '@socio/shared/chat/thread-running';
import type { HomeOp } from '@socio/shared/home/arrange';
import type { TraceStep } from '@socio/shared/runs/turn-steps';
import type { Conversation } from '@socio/shared/types';

import { useOnDemand } from '../../../i18n/on-demand';
import { api } from '../../../lib/api';
import { Mascot } from '../../../locals/Mascot';
import { openAsk } from '../../../modules/ask/ask-context';
import { Markdown } from '../../../modules/chat/ChatMarkdown';
import { importOrReload } from '../../chunk-reload';
import { useShell } from '../../shell-context';

import { saidIn } from './blocks';
import { runReader } from './run';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const TurnTrace = lazy(async () => ({
    default: (await importOrReload(() => import('../../../modules/chat/trace/TurnTrace'))).TurnTrace,
}));

/** Home's own conversation with a socio: the "Ask a socio" panel's, for the item "Home". */
const HOME_CHAT = { kind: 'home', id: '' } as const;

/** The conversation so far, if there is one, and what the socio said last in it. */
async function earlier(dotId: string) {
    const { conversation } = await api<AskLookup>(`/ask/conversation?${new URLSearchParams({ ...HOME_CHAT, dotId })}`);
    if (!conversation) {
        return {};
    }
    const transcript = await api<{ messages?: { id: string; role: string; content?: unknown }[] }>(
        `/conversations/${encodeURIComponent(conversation.id)}/transcript`,
    );
    const last = saidIn(transcript.messages ?? []).at(-1);
    return { conversation, said: last && !last.mine ? last.text : undefined };
}

const openThread = async (dotId: string, fresh = false) =>
    (await api<AskOpened>('/ask/conversation', 'POST', { ...HOME_CHAT, dotId, ...(fresh ? { fresh } : {}) }))
        .conversation;

/** Sends one message; the server gives the model the conversation before it. */
async function ask(thread: Conversation, text: string, progress: (steps: TraceStep[]) => void) {
    const response = await fetch(`/api/copilotkit/agent/${encodeURIComponent(thread.dotId)}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
            threadId: thread.id,
            runId: randomUUID(),
            messages: [{ id: randomUUID(), role: 'user', content: text }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
        }),
    });
    if (!response.ok) {
        const payload = (await response.json().catch(() => undefined)) as { code?: string } | undefined;
        throw Object.assign(new Error('run failed'), { payload });
    }
    const reader = runReader();
    try {
        const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        for (let part = await stream.read(); !part.done; part = await stream.read()) {
            reader.push(part.value);
            progress(reader.steps());
        }
        return reader.result();
    } finally {
        // A run that failed, or whose stream broke, is over too.
        reader.finish();
        progress(reader.steps());
    }
}

/**
 * "Just say it": a sentence to the socio, which answers by proposing changes
 * with `arrange_home`. Home shows them at once; Keep saves them.
 */
export function Say({
    floating,
    onPropose,
    onKeep,
    onDrop,
}: {
    /** Over the canvas rather than after the page. */
    floating: boolean;
    /** Shows the changes; false when they leave the page as it is. */
    onPropose: (operations: HomeOp[]) => boolean;
    onKeep: () => void;
    onDrop: () => void;
}) {
    const { t } = useTranslation(['shell.home']);
    const { homeDot, configured, state, refresh } = useShell();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [reply, setReply] = useState<{ answer: string; proposed: boolean }>();
    const [thread, setThread] = useState<Conversation>();
    const [steps, setSteps] = useState<TraceStep[]>([]);
    const traced = useOnDemand(['chat', 'chat.trace', 'chat.tools']);
    /** Done takes the box away: an answer still on its way then changes nothing. */
    const here = useRef(true);
    useEffect(() => {
        here.current = true;
        return () => {
            here.current = false;
        };
    }, []);
    /** Something has been said or started here since: what was read at first is old. */
    const moved = useRef(false);
    // Where they left off, so that a question the socio asked can be answered here.
    useEffect(() => {
        let current = true;
        void earlier(homeDot.id).then(
            ({ conversation, said }) => {
                if (current && !moved.current && conversation) {
                    setThread((now) => now ?? conversation);
                    if (said) {
                        setReply((now) => now ?? { answer: said, proposed: false });
                    }
                }
            },
            // The box works without it.
            () => {},
        );
        return () => {
            current = false;
        };
    }, [homeDot.id]);
    const startFresh = async () => {
        moved.current = true;
        try {
            setThread(await openThread(homeDot.id, true));
            setReply(undefined);
            setSteps([]);
            onDrop();
            void refresh();
        } catch {
            setReply({ answer: t('shell.home:now.say.failed'), proposed: false });
        }
    };
    const send = async (event: FormEvent) => {
        event.preventDefault();
        const said = text.trim();
        if (!said || busy) {
            return;
        }
        moved.current = true;
        setBusy(true);
        setReply(undefined);
        setSteps([]);
        onDrop();
        try {
            const chat = await openThread(homeDot.id);
            setThread(chat);
            const result = await ask(chat, said, setSteps);
            void refresh();
            if (!here.current) {
                return;
            }
            const proposed = !!result.operations.length && onPropose(result.operations);
            const none = proposed ? t('shell.home:now.say.proposed') : t('shell.home:now.say.nothing');
            setReply({ answer: result.answer || none, proposed });
            setText('');
        } catch (error) {
            const busyElsewhere = threadRunning(error);
            setReply({
                answer: t(busyElsewhere ? 'shell.home:now.say.still' : 'shell.home:now.say.failed', {
                    socio: homeDot.name,
                }),
                proposed: false,
            });
        } finally {
            setBusy(false);
        }
    };
    if (!configured || state.settings.paused) {
        return null;
    }
    const close = (action: () => void) => {
        action();
        setReply(undefined);
    };
    return (
        <div
            data-nodrag
            data-slot="home-say"
            data-covers={floating ? 'bottom' : undefined}
            className={cn(
                'pointer-events-none z-30 flex flex-col items-center gap-2 transition-opacity [[data-home-gesture]_&]:opacity-0',
                floating ? 'absolute inset-x-3 bottom-3' : 'sticky bottom-4 mt-2',
            )}
        >
            <AnimatePresence>
                {(busy || reply) && (
                    <motion.div
                        initial={{ opacity: 0, y: 12, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 12 }}
                        className={cn(
                            'pointer-events-auto flex w-full max-w-xl flex-col rounded-2xl border bg-popover py-2 pr-2 pl-3 text-sm shadow-lg',
                            // Over the canvas the box has a most height: its steps and its answer
                            // scroll, each in its place, and Keep and Undo never leave it.
                            floating && 'max-h-[20dvh]',
                        )}
                    >
                        {/* What it thinks and does, as in a chat. */}
                        {traced && !!steps.length && (
                            // While it works the newest step is the one to see: a reversed
                            // column stays at its end however late its content arrives.
                            <div
                                data-slot="home-say-trace"
                                className={cn(
                                    'flex max-h-60 min-h-0 overflow-y-auto [&>*]:shrink-0',
                                    busy ? 'flex-col-reverse' : 'flex-col',
                                )}
                            >
                                <Suspense>
                                    <TurnTrace steps={steps} live={busy} />
                                </Suspense>
                            </div>
                        )}
                        <div className="flex shrink-0 items-center gap-3">
                            <Mascot
                                identity={homeDot.id}
                                character={homeDot.character}
                                name={homeDot.name}
                                decorative
                                className="size-7!"
                            />
                            <div
                                role="status"
                                className={cn(
                                    'min-w-0 flex-1 overflow-y-auto break-words [&_p]:my-1',
                                    floating ? 'max-h-[9dvh]' : 'max-h-40',
                                )}
                            >
                                {busy ? (
                                    t('shell.home:now.say.arranging', { socio: homeDot.name })
                                ) : (
                                    <Markdown>{reply!.answer}</Markdown>
                                )}
                            </div>
                            {reply?.proposed ? (
                                <span className="flex shrink-0 gap-1">
                                    <Button size="sm" data-action="keep" onClick={() => close(onKeep)}>
                                        {t('shell.home:now.say.keep')}
                                    </Button>
                                    <Button size="sm" variant="ghost" data-action="undo" onClick={() => close(onDrop)}>
                                        {t('shell.home:now.say.undo')}
                                    </Button>
                                </span>
                            ) : (
                                !busy && (
                                    <Button size="sm" variant="ghost" onClick={() => setReply(undefined)}>
                                        {t('shell.home:now.say.ok')}
                                    </Button>
                                )
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
            <form
                onSubmit={send}
                className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-full border bg-popover/95 py-1 pr-1 pl-4 shadow-lg backdrop-blur focus-within:ring-2 focus-within:ring-ring/40"
            >
                <Sparkles aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <input
                    data-slot="home-control"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    aria-label={t('shell.home:now.say.label', { socio: homeDot.name })}
                    placeholder={t('shell.home:now.say.placeholder', { socio: homeDot.name })}
                    className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
                {thread && (
                    <>
                        <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="rounded-full"
                            data-action="open-chat"
                            aria-label={t('shell.home:now.say.open')}
                            title={t('shell.home:now.say.open')}
                            onClick={() => openAsk({ context: HOME_CHAT, dotId: homeDot.id })}
                        >
                            <MessagesSquare />
                        </Button>
                        <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="rounded-full"
                            data-action="fresh-chat"
                            disabled={busy}
                            aria-label={t('shell.home:now.say.fresh')}
                            title={t('shell.home:now.say.fresh')}
                            onClick={() => void startFresh()}
                        >
                            <SquarePen />
                        </Button>
                    </>
                )}
                <Button
                    type="submit"
                    size="icon"
                    className="rounded-full"
                    disabled={busy || !text.trim()}
                    aria-label={t('shell.home:now.ask-send')}
                >
                    <ArrowUp />
                </Button>
            </form>
        </div>
    );
}
