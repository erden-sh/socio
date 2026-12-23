import type { AppNotice, ServerNoticeWords } from '../notifications/contract.js';

import { ComputerError, serviceFailureOf } from './computer-service.js';
import type { ComputerRecordsShape, ComputerStartStreak } from './contract.js';

/** A notice to every active admin (`AdminNotices.notifyAdmins`). */
export type ComputerAdminNotice = Omit<AppNotice, 'userId'>;

/**
 * How a notice went (`AdminNotices.deliverToAdmins`): `reached`, the admins
 * it actually reached (shown in the app, or sent by one of their channels);
 * `sent` and `failed`, those it was handed to and those it couldn't be.
 */
export interface NoticeDelivery {
    sent: number;
    failed: number;
    reached: number;
}

/**
 * How long a claim on a run's notice holds (CB-644): a sender that stopped
 * or hung before it settled its claim leaves the notice to a failure after
 * this, rather than never.
 */
export const NOTICE_CLAIM_LEASE_MS = 10 * 60_000;

/** What the alerts read at the moment of use. */
export interface StartFailureAlertDeps {
    /** Failed starts in a row before the admins hear: the limit in force. */
    threshold(): number;
    /** The socio's name, for the notice. */
    dotName(dotId: string): string | undefined;
    /**
     * Every active admin (`AdminNotices.deliverToAdmins`): how many it
     * reached and how many it couldn't. One that reached nobody, or threw,
     * leaves the run's notice to the next failure.
     */
    notifyAdmins(notice: ComputerAdminNotice): Promise<NoticeDelivery>;
    now?(): number;
}

/**
 * Refusals, not failures: the start was never tried (no such socio, an
 * archived one, the service not set up, the permission off, the agents
 * paused). They neither count nor end a run of failures.
 */
const REFUSALS = new Set([
    'computers.socio_not_found',
    'computers.socio_archived',
    'computers.not_configured',
    'computers.permission_disabled',
    'computers.agents_paused',
]);

/** Whether a failed start counts toward the admins' notice. */
export const countsAsStartFailure = (error: unknown) =>
    !(error instanceof ComputerError && error.code !== undefined && REFUSALS.has(error.code));

/**
 * What a failed start says to admins: the error's plain words, then what the
 * computer service said (its code and message), when it said something more.
 */
export function startFailureCause(error: unknown): string {
    const plain = error instanceof Error ? error.message : String(error);
    const said = serviceFailureOf(error);
    if (!said?.code && !said?.message) {
        return plain;
    }
    const detail = [said.message, said.code && `code ${said.code}`].filter(Boolean).join(', ');
    return `${plain} The computer service said: ${detail} (HTTP ${said.status}).`;
}

const minute = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The admins' notice of a socio's computer that keeps failing to start
 * (CB-644): the English, and the same by key for each admin's language. The
 * cause is the system's own English, kept as it is.
 */
export function startFailureNotice(dotId: string, name: string, streak: ComputerStartStreak): ComputerAdminNotice {
    const first = minute(streak.firstFailedAt);
    const count = streak.failures;
    const tried =
        count === 1
            ? `${name}’s computer failed to start at ${first}.`
            : `${name}’s computer failed to start ${count} times in a row, scheduled or by hand, the first at ${first}.`;
    return {
        trigger: 'computer_start_failures',
        title: `Computers: ${name}’s computer keeps failing to start`,
        message: `${tried} Cause: ${streak.cause} You won’t hear about it again until it starts.`,
        words: {
            title: { key: 'notifications:app.computers.startFailures.title', values: { name } },
            message: {
                key: 'notifications:app.computers.startFailures.message',
                values: { name, count, first, cause: streak.cause },
            },
        } satisfies ServerNoticeWords,
        path: `/admin/dots/${encodeURIComponent(dotId)}`,
    };
}

/**
 * Repeated failed starts (CB-644): each failed start of a socio's computer,
 * scheduled or by hand, counts in its records; once the failures in a row
 * reach the threshold, every admin gets one notice with the socio, the
 * count, the first failure's time and the cause. A start that works ends the
 * run, so the next one is told again. The records claim the notice in the
 * same write as the count, so it goes once, across restarts and services.
 */
export class StartFailureAlerts {
    constructor(
        private records: Pick<ComputerRecordsShape, 'startFailed' | 'startSucceeded' | 'noticeSent' | 'noticeFailed'>,
        private deps: StartFailureAlertDeps,
    ) {}

    succeeded(dotId: string) {
        this.records.startSucceeded(dotId);
    }

    /**
     * Sends the claimed notice and settles the claim: told once it reached
     * an admin; released, for the next failure, when it reached nobody.
     */
    private async deliver(dotId: string, streak: ComputerStartStreak, claim: number) {
        const name = this.deps.dotName(dotId) ?? 'A socio';
        const delivery = await this.deps
            .notifyAdmins(startFailureNotice(dotId, name, streak))
            .catch((): NoticeDelivery => ({ sent: 0, failed: 1, reached: 0 }));
        if (delivery.reached > 0) {
            await this.records.noticeSent(dotId, claim, this.deps.now?.() ?? Date.now());
            return;
        }
        console.warn(
            `Computers: the notice that ${dotId}'s computer keeps failing to start reached no admin (${delivery.sent} handed over, ${delivery.failed} failed); the next failed start tries again.`,
        );
        await this.records.noticeFailed(dotId, claim);
    }

    /** Counts the failure and tells the admins when it is due; never throws. */
    async failed(dotId: string, error: unknown): Promise<ComputerStartStreak | undefined> {
        if (!countsAsStartFailure(error)) {
            return undefined;
        }
        try {
            const at = this.deps.now?.() ?? Date.now();
            const streak = await this.records.startFailed(
                dotId,
                { at, cause: startFailureCause(error) },
                this.deps.threshold(),
                NOTICE_CLAIM_LEASE_MS,
            );
            if (streak.claim !== null) {
                await this.deliver(dotId, streak, streak.claim);
            }
            return streak;
        } catch (failure) {
            console.warn(
                `Computers: recording a failed start of ${dotId}'s computer failed (${failure instanceof Error ? failure.name : 'unknown'}).`,
            );
            return undefined;
        }
    }
}
