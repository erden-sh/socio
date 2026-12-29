import { randomUUID } from '@ag-ui/client';
import { ArrowUp, Sparkles } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { HomeOp } from '@socio/shared/home/arrange';
import type { TraceStep } from '@socio/shared/runs/turn-steps';
import type { Conversation } from '@socio/shared/types';

import { useOnDemand } from '../../../i18n/on-demand';
import { api } from '../../../lib/api';
import { Mascot } from '../../../locals/Mascot';
import { useShell } from '../../shell-context';

import { runReader } from './run';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const TurnTrace = lazy(async () => ({ default: (await import('../../../modules/chat/trace/TurnTrace')).TurnTrace }));

async function ask(dotId: string, text: string, progress: (steps: TraceStep[]) => void, archived: () => void) {
    const thread = await api<Conversation>('/conversations', 'POST', { dotId, title: text.slice(0, 80) });
    try {
        const response = await fetch(`/api/copilotkit/agent/${encodeURIComponent(dotId)}/run`, {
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
            throw new Error('run failed');
        }
        const reader = runReader();
        const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        for (let part = await stream.read(); !part.done; part = await stream.read()) {
            reader.push(part.value);
            progress(reader.steps());
        }
        const result = reader.result();
        progress(reader.steps());
        return result;
    } finally {
        // A passing request, kept to be found but out of the way of their chats.
        void api(`/conversations/${encodeURIComponent(thread.id)}`, 'PATCH', { archived: true }).then(
            archived,
            () => {},
        );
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
    const [steps, setSteps] = useState<TraceStep[]>([]);
    const traced = useOnDemand(['chat.trace', 'chat.tools']);
    /** Done takes the box away: an answer still on its way then changes nothing. */
    const here = useRef(true);
    useEffect(() => {
        here.current = true;
        return () => {
            here.current = false;
        };
    }, []);
    const send = async (event: FormEvent) => {
        event.preventDefault();
        const said = text.trim();
        if (!said || busy) {
            return;
        }
        setBusy(true);
        setReply(undefined);
        setSteps([]);
        onDrop();
        try {
            const result = await ask(homeDot.id, said, setSteps, () => void refresh());
            if (!here.current) {
                return;
            }
            const proposed = !!result.operations.length && onPropose(result.operations);
            const none = proposed ? t('shell.home:now.say.proposed') : t('shell.home:now.say.nothing');
            setReply({ answer: result.answer || none, proposed });
            setText('');
        } catch {
            setReply({ answer: t('shell.home:now.say.failed'), proposed: false });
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
                        className="pointer-events-auto flex w-full max-w-xl flex-col rounded-2xl border bg-popover py-2 pr-2 pl-3 text-sm shadow-lg"
                    >
                        {/* What it thinks and does, as in a chat. */}
                        {traced && !!steps.length && (
                            <div data-slot="home-say-trace" className="flex max-h-60 flex-col overflow-y-auto">
                                <Suspense>
                                    <TurnTrace steps={steps} live={busy} />
                                </Suspense>
                            </div>
                        )}
                        <div className="flex items-center gap-3">
                            <Mascot
                                identity={homeDot.id}
                                character={homeDot.character}
                                name={homeDot.name}
                                decorative
                                className="size-7!"
                            />
                            <span role="status" className="min-w-0 flex-1 break-words">
                                {busy ? t('shell.home:now.say.arranging', { socio: homeDot.name }) : reply!.answer}
                            </span>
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
