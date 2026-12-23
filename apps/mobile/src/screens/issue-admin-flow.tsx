import { useNavigation } from '@react-navigation/native';
import { useState } from 'react';
import { AccessibilityInfo } from 'react-native';

import { useSay } from '../i18n/use-t';
import type { Line } from '../i18n/words';
import { useWorkspaceScope } from '../live';
import { tabAction } from '../navigation/tabs';
import { network } from '../platform/network';
import { deleteFileQuestion, deleteIssueQuestion, type IssueAdminAction, issueAdminNotice } from '../shell/issue-admin';
import {
    decideTriage,
    deleteIssue,
    deleteIssueFile,
    forgetIssue,
    type IssueAdminContext,
    type IssueAdminResult,
    type TriageDecision,
} from '../sync/issue-admin';

import { confirmSheet } from './issue-admin-actions';
import { useRouteSheet } from './route-sheet';
import { useStillMounted } from './still-mounted';

// An issue's admin actions on its screen (sync/issue-admin.ts, online only):
// Apply and Ignore go at once, as on the web; a delete asks first in a native
// sheet. Offline nothing is asked or sent ("Needs a connection"). What came of
// it shows under the action and a screen reader says it. A deleted issue's
// screen goes back where it was opened from (the Board, mostly), or to the
// Board when nothing is under it, then its held copy is read again so the
// server's 404 drops it from the phone. Only while the issue's screen is still
// mounted and in front: an answer that comes after the person left (Back, a
// tab, another page over it) leaves where they are as it is, and the Board's
// row and the held copy go all the same.

/** Where a notice shows: under the proposal, the files or Delete issue. */
export type AdminPlace = 'triage' | 'files' | 'delete';

export interface IssueAdmin {
    /** A request is out: the buttons wait. */
    readonly busy: boolean;
    readonly notice: { readonly place: AdminPlace; readonly line: Line } | null;
    decide(decision: TriageDecision): void;
    askDeleteIssue(): void;
    askDeleteFile(file: { readonly id: string; readonly name: string }): void;
}

type Asking = { readonly kind: 'issue' } | { readonly kind: 'file'; readonly id: string; readonly name: string };

/** Whether a request can go now: NetInfo says connected and the server isn't away. */
async function online(reconnecting: boolean): Promise<boolean | null> {
    if (reconnecting) {
        return false;
    }
    try {
        return (await network.current()).connected;
    } catch {
        return null;
    }
}

const warn = (error: unknown) => console.warn('[issue] an admin action', error);

export function useIssueAdmin(props: { issueKey: string; number: number | null; label: string }): IssueAdmin {
    const { issueKey: key, number, label } = props;
    const navigation = useNavigation();
    const scope = useWorkspaceScope();
    const say = useSay();
    // Read when a button is tapped, which may be long after the render that showed it.
    const reconnecting = () => scope.scheduler.status().reconnecting;
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<IssueAdmin['notice']>(null);
    const [asking, setAsking] = useState<Asking | null>(null);
    // Whether the issue's screen is still mounted, asked when an answer comes.
    const stillMounted = useStillMounted();

    const show = (place: AdminPlace, line: Line | null) => {
        setNotice(line === null ? null : { place, line });
        if (line !== null) {
            AccessibilityInfo.announceForAccessibility(say(line));
        }
    };
    const run = (
        place: AdminPlace,
        action: IssueAdminAction,
        send: (context: IssueAdminContext) => Promise<IssueAdminResult>,
        after?: (result: IssueAdminResult) => void,
    ) => {
        setBusy(true);
        setNotice(null);
        void online(reconnecting())
            .then((connected) =>
                send({
                    fetch: scope.fetch,
                    connected,
                    cache: scope.cache,
                    details: scope.issueDetails,
                    onError: warn,
                }),
            )
            .then((result) => {
                setBusy(false);
                setAsking(null);
                show(place, issueAdminNotice(action, result));
                after?.(result);
            })
            .catch((error: unknown) => {
                setBusy(false);
                warn(error);
            });
    };

    const confirm = () => {
        if (asking === null || number === null) {
            return;
        }
        if (asking.kind === 'file') {
            const fileId = asking.id;
            run('files', { kind: 'delete-file' }, (context) => deleteIssueFile(context, key, fileId));
            return;
        }
        run(
            'delete',
            { kind: 'delete-issue', label },
            (context) => deleteIssue(context, number),
            (result) => {
                if (result.outcome !== 'done') {
                    return;
                }
                if (stillMounted() && navigation.isFocused()) {
                    if (navigation.canGoBack()) {
                        navigation.goBack();
                    } else {
                        navigation.dispatch(tabAction('Board'));
                    }
                }
                forgetIssue({ details: scope.issueDetails, onError: warn }, number);
            },
        );
    };
    const keep = () => {
        if (!busy) {
            setAsking(null);
        }
    };
    useRouteSheet(
        asking === null
            ? null
            : confirmSheet({
                  question: asking.kind === 'issue' ? deleteIssueQuestion(label) : deleteFileQuestion(asking.name),
                  say,
                  busy,
                  onConfirm: confirm,
                  onKeep: keep,
                  testID: asking.kind === 'issue' ? 'issue-delete-sheet' : 'issue-file-delete-sheet',
              }),
        // A swipe down closes it even while the delete is out: its notice still shows.
        () => setAsking(null),
    );

    /** Offline the question isn't asked: "Needs a connection" in its place. */
    const ask = (place: AdminPlace, next: Asking) => {
        setNotice(null);
        void online(reconnecting()).then((connected) => {
            if (connected === false) {
                show(place, issueAdminNotice({ kind: 'delete-file' }, { outcome: 'offline' }));
                return;
            }
            setAsking(next);
        });
    };
    return {
        busy,
        notice,
        decide: (decision) => {
            if (number !== null && !busy) {
                run('triage', { kind: 'triage', decision }, (context) => decideTriage(context, number, decision));
            }
        },
        askDeleteIssue: () => ask('delete', { kind: 'issue' }),
        askDeleteFile: (file) => ask('files', { kind: 'file', id: file.id, name: file.name }),
    };
}
