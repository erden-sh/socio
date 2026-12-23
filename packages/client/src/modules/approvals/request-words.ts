import { useTranslation } from '@socio/i18n/react';
import { approvalText, type ApprovalWordsT } from '@socio/shared/approval-words';
import type { ApprovalView } from '@socio/shared/approvals';

import { useInlinedOrOnDemand } from '../../i18n/on-demand';

/**
 * A request's summary and details in the reader's language: its words
 * (`approvals.requests`, a schedule's or a goal's request, its cadence in
 * `schedules.cadence`) when the server
 * sends them, else the text as stored, which an older request or a
 * capability without words has. A request's own page inlines the
 * namespace; the Approvals page (over its route's budget with it), a
 * socio's panel and a chat load it on demand, and show the stored text
 * until it is in, which in en-US is the same text.
 */
export function useApprovalText() {
    const { t, i18n } = useTranslation(['approvals.requests', 'schedules.cadence']);
    const worded = useInlinedOrOnDemand(['approvals.requests', 'schedules.cadence']);
    const translate = t as unknown as ApprovalWordsT;
    return (view: Pick<ApprovalView, 'summary' | 'words'> & Partial<Pick<ApprovalView, 'details'>>) =>
        worded
            ? approvalText(view, translate, i18n.language)
            : { summary: view.summary, details: [...(view.details ?? [])] };
}
