import type { AccountsList } from '../net/factory/accounts';
import type { ResourceState } from '../net/factory/resource';
import type { WorkList } from '../net/factory/work';
import { Banner } from '../ui';

import { parkedNote } from './accounts-view';
import { FailureBanners } from './failure-banners';

// What sits over a chat's messages (boards X2 and X4): every read it rests on that failed, said once,
// offline with the oldest copy's time; then a parked task's reason and when it resumes. The resume time
// shows only from an accounts read that answered this time: from a stale copy it would be wrong
// (Sol r1 on #251).

export function ChatNotices({
    task,
    chat,
    work,
    accounts,
}: {
    readonly task: string;
    /** The chat's own read, as a resource state (only its failure matters here). */
    readonly chat: ResourceState<unknown>;
    readonly work: ResourceState<WorkList>;
    readonly accounts: ResourceState<AccountsList>;
}) {
    const listed = work.kind === 'loading' ? undefined : work.list?.tasks.find((candidate) => candidate.id === task);
    const parked = listed?.state === 'parked';
    const note = parkedNote(listed, accounts.kind === 'ready' ? accounts.list : null);
    return (
        <>
            <FailureBanners states={parked ? [chat, work, accounts] : [chat, work]} />
            {note === null ? null : (
                <Banner tone="warning" testID="chat-parked">
                    {note}
                </Banner>
            )}
        </>
    );
}
