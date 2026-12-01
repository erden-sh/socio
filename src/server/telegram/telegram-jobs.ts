import { cutText } from '@socio/shared/graphemes';
import type { LongRunView } from '@socio/shared/schedule-types';

import type { ServerKey, ServerT, ServerTextShape } from '../i18n/contract.js';
import type { JobsShape, LongRunRow, LongRunsShape } from '../schedules/contract.js';

import type { ChannelShape, LinksShape } from './contract.js';
import { botTFor } from './telegram-text.js';

/**
 * Durable jobs in Telegram (CB-145, CB-122): `/jobs` lists how the
 * person's jobs that run until done are doing, and a job started from a
 * direct message keeps one progress message there, edited as its batches
 * end. Its end is reported there by the socio's own turn
 * (`LongRunReports`), as before; the progress message then says how it
 * ended.
 */

const STATUS: Record<LongRunView['status'], ServerKey> = {
    running: 'telegram.bot:jobs.status_running',
    waiting: 'telegram.bot:jobs.status_waiting',
    done: 'telegram.bot:jobs.status_done',
    failed: 'telegram.bot:jobs.status_failed',
    cancelled: 'telegram.bot:jobs.status_cancelled',
};

/** "Import CRM: running · 40 of 120 done · 2 failed", as the app's job line, in the reader's words. */
export function longRunLine(name: string, run: LongRunView, t: ServerT) {
    const { done, total, failed } = run.items;
    const items = total
        ? t('telegram.bot:jobs.items', { done, total, failed, ...(failed ? { context: 'failed' } : {}) })
        : t('telegram.bot:jobs.items', { context: 'none' });
    return t('telegram.bot:jobs.line', { name, status: t(STATUS[run.status]), items });
}

/** The most jobs `/jobs` lists. */
const JOBS_SHOWN = 10;
const open = (run: LongRunView) => run.status === 'running' || run.status === 'waiting';

/**
 * What `/jobs` answers: the person's jobs that run until done, open ones
 * first, each with where its latest long run stands.
 */
export async function jobsReply(
    services: {
        jobs?: Pick<JobsShape, 'list'>;
        longRuns?: Pick<LongRunsShape, 'latestFor'>;
        appOrigin?: string;
    },
    userId: string,
    t: ServerT,
) {
    const { jobs, longRuns } = services;
    if (!jobs || !longRuns) {
        return t('telegram.bot:jobs.unavailable');
    }
    const owned = (await jobs.list(userId)).filter((job) => job.untilDone);
    const runs = await longRuns.latestFor(owned.map((job) => job.id));
    const listed = owned
        .flatMap((job) => {
            const run = runs.get(job.id);
            return run ? [{ name: job.name, run }] : [];
        })
        .sort((a, b) => Number(open(b.run)) - Number(open(a.run)) || b.run.updatedAt - a.run.updatedAt);
    const where = services.appOrigin
        ? `${services.appOrigin.replace(/\/$/, '')}/schedules?tab=jobs`
        : t('telegram.bot:jobs.where');
    if (!listed.length) {
        return t('telegram.bot:jobs.none', { where });
    }
    return [
        t('telegram.bot:jobs.heading'),
        ...listed.slice(0, JOBS_SHOWN).map(({ name, run }) => {
            const line = `- ${longRunLine(name, run, t)}`;
            // The outcome is the job's own words, as they are.
            return open(run) || !run.outcome ? line : `${line}\n  ${cutText(run.outcome.replace(/\s+/g, ' '), 200)}`;
        }),
        ...(listed.length > JOBS_SHOWN ? [t('telegram.bot:jobs.more', { count: listed.length - JOBS_SHOWN })] : []),
        '',
        t('telegram.bot:jobs.details', { where }),
    ].join('\n');
}

/** Edits of one progress message, at most one per this many ms. */
export const PROGRESS_EDIT_MS = 15_000;

/**
 * Keeps one progress message per long run started from a direct message,
 * while the person's account still reaches it: sent at its first batch's
 * end, edited at later ones (throttled) and at its end. Kept in memory: a
 * restart sends a new one. Best effort; a failure never touches the job.
 */
/** The channel as the progress messages use it: `TelegramChannel`, when configured. */
export type ProgressChannel = Pick<ChannelShape, 'status' | 'reaches' | 'sendDirect'> & {
    editDirect(chatId: string, messageId: number, text: string): Promise<unknown>;
    /** The bot's words, in the job's person's language. */
    readonly text: ServerTextShape;
};

/** What the progress messages read: the channel, the links, the jobs and their long runs. */
export interface JobProgressServices {
    readonly telegram?: ProgressChannel;
    readonly workspace: { readonly telegram: Pick<LinksShape, 'threadInfo'> };
    readonly jobs: Pick<JobsShape, 'job'>;
    readonly longRuns: Pick<LongRunsShape, 'onProgress' | 'onFinished'>;
}

export class TelegramJobProgress {
    private messages = new Map<string, { chatId: string; id: number; at: number }>();
    private unsubscribe: Array<() => void> = [];
    constructor(
        private platform: JobProgressServices,
        private now = () => Date.now(),
    ) {}
    start() {
        this.stop();
        this.unsubscribe.push(
            this.platform.longRuns.onProgress((row, view) => void this.show(row, view, false)),
            this.platform.longRuns.onFinished((row, view) => void this.show(row, view, true)),
        );
    }
    stop() {
        for (const off of this.unsubscribe.splice(0)) {
            off();
        }
        this.messages.clear();
    }
    /** Settles once the message for this state is sent or edited (tests). */
    async show(row: LongRunRow, view: LongRunView, ended: boolean) {
        try {
            await this.update(row, view, ended);
        } catch {
            // Progress is best effort: the job and its report go on.
        } finally {
            if (ended) {
                this.messages.delete(row.id);
            }
        }
    }
    private async update(row: LongRunRow, view: LongRunView, ended: boolean) {
        const channel = this.platform.telegram;
        if (!row.threadId || !channel || channel.status !== 'online') {
            return;
        }
        const shown = this.messages.get(row.id);
        // Its end edits only a message it has: the report turn says the rest.
        if (ended && !shown) {
            return;
        }
        const now = this.now();
        if (!ended && shown && now - shown.at < PROGRESS_EDIT_MS) {
            return;
        }
        const { workspace, jobs } = this.platform;
        const conversation = await workspace.telegram.threadInfo(row.threadId);
        if (conversation?.kind !== 'dm') {
            return;
        }
        if (!(await channel.reaches(conversation, row.userId))) {
            return;
        }
        const t = botTFor(channel.text, { userId: row.userId });
        const name = await jobs
            .job(row.userId, row.jobId)
            .then((job) => t('telegram.bot:jobs.named', { name: job.name }))
            .catch(() => t('telegram.bot:jobs.unnamed'));
        const line = longRunLine(name, view, t);
        const text = t(ended ? 'telegram.bot:jobs.ended' : 'telegram.bot:jobs.progress', { line });
        if (shown) {
            shown.at = now;
            await channel.editDirect(shown.chatId, shown.id, text);
            return;
        }
        const id = await channel.sendDirect(conversation.chatId, text, undefined, {
            silent: true,
        });
        this.messages.set(row.id, { chatId: conversation.chatId, id, at: now });
    }
}
