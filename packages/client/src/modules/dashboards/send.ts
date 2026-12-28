import { readApiErrorBody } from '@socio/shared/api-error';
import type { DashboardRefusal, DashboardResponse } from '@socio/shared/dashboards/api';

import { ApiError } from '../../lib/api';

/**
 * A write or check the server may refuse with more than words: a
 * definition's problems (`dashboards.invalid`), the checks that must pass
 * first (`dashboards.checks_failing`) or, on a conflict, the dashboard now.
 * `api()` keeps only the code and words, so these read the body.
 */
export async function send<T>(path: string, method: string, body?: unknown) {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    } catch (failure) {
        // Offline or the server down: said as any other failure, and the buttons work again.
        return {
            ok: false as const,
            error: failure as Error,
            problems: undefined,
            checks: undefined,
            current: undefined,
        };
    }
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) {
        return { ok: true as const, data: data as T };
    }
    const refusal = readApiErrorBody(data);
    return {
        ok: false as const,
        error: new ApiError(
            refusal?.error ?? `Request failed (${response.status}).`,
            response.status,
            refusal?.code,
            refusal?.params,
            refusal?.paramsRejected === true,
        ),
        problems: Array.isArray(data.problems) ? (data.problems as DashboardRefusal['problems']) : undefined,
        checks: Array.isArray(data.checks) ? (data.checks as DashboardRefusal['checks']) : undefined,
        current: data.current as DashboardResponse['dashboard'] | undefined,
    };
}
