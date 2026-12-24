/**
 * Job health for a service plugin (Socio's socio-157): `socio.jobs.report`
 * tells Socio how a scheduled job went, with the plugin's own identity
 * token and proof, so the workspace's admins hear when one keeps failing
 * or stops running, and Prometheus sees it on Socio's `/metrics`.
 *
 * A report never throws for the network or for Socio's answer, and gives
 * up after `JOB_REPORT_TIMEOUT_MS`: it can't break or stall the job it
 * reports on. It throws only for a call that could never
 * be right (a bad job id, code or interval), as a programming error.
 *
 * Self-contained (no imports), so a plugin can vendor this file alone.
 */

/** A job's id: lowercase letters, digits and dashes, at most 40. */
export const JOB_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A failure's machine code, such as `unauthorized`. */
export const JOB_CODE = /^[a-z0-9_.-]{1,40}$/;
/** The longest reason sent; Socio masks credentials, URLs, emails and paths in it, and cuts it to this too. */
export const JOB_REASON_MAX = 200;
/** How long the client stays quiet after Socio said it doesn't take job reports (an older Socio). */
export const JOB_UNSUPPORTED_QUIET_MS = 3_600_000;
/**
 * The longest one call may take, Socio's answer and its body included.
 * Past it the call resolves `{ recorded: false, status: 0 }`: a Socio that
 * hangs never holds up the job.
 */
export const JOB_REPORT_TIMEOUT_MS = 5_000;

/** How a run went: a success, or a failure with its code and an optional reason (shown to admins only). */
export type JobOutcome = { ok: true } | { ok: false; code: string; reason?: string };

/** What a report did: recorded, or why not (`unsupported`: this Socio has no job reports yet). */
export type JobReportResult =
    | { recorded: true }
    | { recorded: false; status: number; unsupported?: true; retryAfterSeconds?: number };

export interface JobsClientOptions {
    /** Socio's `/api` base. */
    apiUrl: string;
    /** The plugin's `authorization` header with its proof, read again on every call. */
    credentials: () => Record<string, string> | undefined;
    fetch: typeof fetch;
    now: () => number;
    /** The plugin's id: job reports are for service plugins. */
    pluginId?: string;
}

function checkJob(job: string) {
    if (typeof job !== 'string' || !JOB_ID.test(job)) {
        throw new Error('A job id is 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit.');
    }
}

function checkEvery(everySeconds: number) {
    if (!Number.isInteger(everySeconds) || everySeconds < 60 || everySeconds > 604_800) {
        throw new Error('everySeconds is how often the job runs: a whole number of seconds, 60 to 604800.');
    }
}

/** `socio.jobs`: `report`, `run` and `retire`. */
export function jobsClient(options: JobsClientOptions) {
    let quietUntil = 0;

    /** What Socio's answer means for the report. */
    const answered = async (answer: Response, now: number, signal: AbortSignal): Promise<JobReportResult> => {
        if (answer.ok) {
            await Promise.resolve()
                .then(() => answer.body?.cancel())
                .catch(() => undefined);
            return { recorded: true };
        }
        const body: unknown = await Promise.resolve()
            .then(() => answer.json())
            .catch(() => undefined);
        // Past the deadline (the body read was cut, or this answer came late),
        // the call already gave up: read nothing into it, and stay ready.
        if (signal.aborted) {
            return { recorded: false, status: 0 };
        }
        const named = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
        const code = typeof named === 'string' ? named : '';
        // An older Socio has no such route: its 404, or its session check's
        // 401 (not one of the plugin identity's own codes). Quiet for an hour.
        if (answer.status === 404 || answer.status === 405 || (answer.status === 401 && !code.startsWith('plugins.'))) {
            quietUntil = now + JOB_UNSUPPORTED_QUIET_MS;
            return { recorded: false, status: answer.status, unsupported: true };
        }
        const retry = Number(answer.headers?.get('retry-after'));
        return {
            recorded: false,
            status: answer.status,
            ...(answer.status === 429 && retry > 0 ? { retryAfterSeconds: retry } : {}),
        };
    };

    /** Sends one call; never throws for the network or Socio's answer. */
    const send = async (method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<JobReportResult> => {
        if (options.pluginId === undefined) {
            throw new Error('Job reports are for service plugins.');
        }
        const now = options.now();
        if (now < quietUntil) {
            return { recorded: false, status: 404, unsupported: true };
        }
        let auth: Record<string, string> | undefined;
        try {
            auth = options.credentials();
        } catch {
            auth = undefined;
        }
        if (!options.apiUrl || !auth) {
            return { recorded: false, status: 0 };
        }
        const url = `${options.apiUrl}/plugins/${encodeURIComponent(options.pluginId)}/jobs${path}`;
        // One deadline for the whole call: the request, Socio's answer and its
        // body. The abort cancels what honors it; the race settles the call even
        // when a fetch ignores it. The timer never keeps the process alive.
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<JobReportResult>((resolve) => {
            timer = setTimeout(() => {
                abort.abort();
                resolve({ recorded: false, status: 0 });
            }, JOB_REPORT_TIMEOUT_MS);
            (timer as { unref?: () => void }).unref?.();
        });
        const call = async (): Promise<JobReportResult> => {
            let answer: Response;
            try {
                answer = await options.fetch(url, {
                    method,
                    headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                    signal: abort.signal,
                });
            } catch {
                return { recorded: false, status: 0 };
            }
            // Whatever the answer looks like (no body, not JSON, JSON null, an
            // array, a body that errors): never a throw.
            if (abort.signal.aborted) {
                return { recorded: false, status: 0 };
            }
            try {
                return await answered(answer, now, abort.signal);
            } catch {
                return { recorded: false, status: typeof answer.status === 'number' ? answer.status : 0 };
            }
        };
        try {
            return await Promise.race([call(), deadline]);
        } finally {
            clearTimeout(timer);
            abort.abort();
        }
    };

    /**
     * Tells Socio how one run of `job` went. `everySeconds` is how often
     * it runs (60 to 604800): with no report for twice that, and at least
     * ten minutes, the job reads as stopped. Three failures in a row, or an
     * hour of them, and it reads as failing. Admins hear of either with
     * Socio's next check, every five minutes.
     */
    const report = (job: string, outcome: JobOutcome, { everySeconds }: { everySeconds: number }) => {
        checkJob(job);
        checkEvery(everySeconds);
        if (outcome.ok === true) {
            return send('POST', `/${job}/report`, { ok: true, everySeconds });
        }
        if (outcome.ok !== false || typeof outcome.code !== 'string' || !JOB_CODE.test(outcome.code)) {
            throw new Error('A failure needs a code of 1 to 40 of a-z 0-9 _ . - (such as "unauthorized").');
        }
        if (outcome.reason !== undefined && typeof outcome.reason !== 'string') {
            throw new Error('A failure’s reason is a string.');
        }
        const reason = outcome.reason?.trim().slice(0, JOB_REASON_MAX);
        return send('POST', `/${job}/report`, {
            ok: false,
            code: outcome.code,
            ...(reason ? { reason } : {}),
            everySeconds,
        });
    };

    /**
     * Runs `work` and reports it: a success when it resolves, a failure
     * (code `error`, the error's name as the reason) when it throws, then
     * rethrows. Resolves to what `work` resolved to once its report was
     * answered or gave up (at most `JOB_REPORT_TIMEOUT_MS` later), so a job
     * run as a one-off process still reports before it exits. A report that
     * gave up may still reach Socio later: after a timeout, reports aren't
     * guaranteed to land in the order they were sent.
     */
    const run = async <T>(job: string, { everySeconds }: { everySeconds: number }, work: () => Promise<T> | T) => {
        checkJob(job);
        checkEvery(everySeconds);
        let value: T;
        try {
            value = await work();
        } catch (error) {
            await report(
                job,
                { ok: false, code: 'error', reason: error instanceof Error ? error.name : 'Error' },
                { everySeconds },
            );
            throw error;
        }
        await report(job, { ok: true }, { everySeconds });
        return value;
    };

    /** The plugin no longer runs `job`: Socio forgets it (and it leaves `/metrics`). */
    const retire = (job: string) => {
        checkJob(job);
        return send('DELETE', `/${job}`);
    };

    return { report, run, retire };
}

export type JobsClient = ReturnType<typeof jobsClient>;
