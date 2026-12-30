import { type ErdenProjectCheck, ERDEN_PROJECT_CODES } from '@socio/shared/erden/api';

import { BUNDLED } from '../i18n/bundled';
import { erden, type Words } from '../i18n/words';
import type { AuthedFetch } from '../net/authed-fetch';
import { wordsWith } from '../shell/dataset-problems';

// One check of an Erden project as a save left it, for an admin: online only, sent once, never queued,
// repeated or kept, since a person has a few a minute and the answer is of that moment. No React
// Native: tests/sync runs it under Node.

/** A check: of which save, and what came of it. Neither an answer nor a refusal yet: it runs. */
export interface Asked {
    readonly revision: number;
    readonly answer?: ErdenProjectCheck;
    readonly refused?: Words;
}

const STATUSES: readonly unknown[] = ['passed', 'failed', 'unfinished', 'not_checked'];
const FAILED = erden('check.error');
const CODES: readonly unknown[] = Object.values(ERDEN_PROJECT_CODES);
const REFUSALS = BUNDLED['en-US']?.['errors.erden'] as Readonly<Record<string, unknown>> | undefined;

/** Why the server refused, by its `code` in the web's words, never its English. */
function refusal(body: { code?: unknown; params?: unknown }): Words {
    if (!CODES.includes(body.code)) {
        return FAILED;
    }
    const key = String(body.code).replace(/^erden\./, '');
    return wordsWith(`errors.erden:${key}`, REFUSALS?.[key], body.params) ?? FAILED;
}

export async function askErden(fetch: AuthedFetch, id: string, revision: number): Promise<Asked> {
    try {
        const path = `/api/erden/projects/${encodeURIComponent(id)}/check`;
        const response = await fetch(path, { method: 'POST', json: { revision } });
        const body = ((await response.json()) ?? {}) as Partial<ErdenProjectCheck> & { code?: unknown };
        if (!response.ok) {
            return { revision, refused: refusal(body) };
        }
        // An answer about another save, or one this build can't read, is no answer.
        const { status, problems, notes } = body;
        if (
            body.revision !== revision ||
            !STATUSES.includes(status) ||
            !Array.isArray(problems) ||
            !Array.isArray(notes)
        ) {
            return { revision, refused: FAILED };
        }
        return { revision, answer: body as ErdenProjectCheck };
    } catch {
        // It may have run: never sent again by itself.
        return { revision, refused: FAILED };
    }
}
