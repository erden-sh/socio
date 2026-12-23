import { Pressable, View } from 'react-native';

import { useSay } from '../i18n/use-t';
import type { Line, Say } from '../i18n/words';
import { DELETE_ISSUE, deleteFileLabel, TRIAGE_APPLY, TRIAGE_IGNORE } from '../shell/issue-admin';
import type { TriageDecision } from '../sync/issue-admin';
import { AppSymbol, Button, Text } from '../ui';

import type { RouteSheetContent } from './route-sheet';

// An admin's buttons on an issue (the web's IssueTriage, DeleteIssue and a
// file's trash button) and a delete's question, drawn from what they are
// given: the screen's `useIssueAdmin` (issue-admin-flow.tsx) holds the
// requests, the sheet and the notice. Shown only to people who may (the view
// model's `canDecide`, `canDelete` and a file's `canDelete`, shared's checks).
// A delete asks first in a native sheet (CB-421: never a Modal): the web's
// question, the destructive answer, then Keep.

/** Apply and Ignore under the proposal, as the web's: Apply first, Ignore quiet. */
export function DecideButtons(props: { busy: boolean; onDecide: (decision: TriageDecision) => void }) {
    const say = useSay();
    return (
        <View className="flex-row gap-2" testID="issue-triage-actions">
            <Button
                label={say(TRIAGE_APPLY)}
                busy={props.busy}
                onPress={() => props.onDecide('apply')}
                testID="issue-triage-apply"
            />
            <Button
                variant="ghost"
                label={say(TRIAGE_IGNORE)}
                disabled={props.busy}
                onPress={() => props.onDecide('ignore')}
                testID="issue-triage-ignore"
            />
        </View>
    );
}

/** Delete issue: last on the page, as the web's is last in its side panel. */
export function DeleteIssueButton(props: { busy: boolean; onPress: () => void }) {
    const say = useSay();
    return (
        <View className="flex-row" testID="issue-delete-row">
            <Button
                variant="destructive"
                icon="trash-2"
                label={say(DELETE_ISSUE)}
                busy={props.busy}
                onPress={props.onPress}
                testID="issue-delete"
            />
        </View>
    );
}

/** A file's trash button beside its tile: "Delete <name>", 44 pt with its hit slop. */
export function FileDeleteButton(props: { id: string; name: string; disabled: boolean; onPress: () => void }) {
    const say = useSay();
    return (
        <Pressable
            testID={`issue-file-delete-${props.id}`}
            accessibilityRole="button"
            accessibilityLabel={say(deleteFileLabel(props.name))}
            accessibilityState={{ disabled: props.disabled }}
            disabled={props.disabled}
            onPress={props.onPress}
            hitSlop={FILE_HIT_SLOP}
            className="size-7 shrink-0 items-center justify-center rounded-full bg-secondary active:bg-accent"
            style={{ flexShrink: 0, opacity: props.disabled ? 0.5 : 1 }}
        >
            <AppSymbol name="trash-2" size={14} color="muted-foreground" />
        </Pressable>
    );
}

/** The button is 28 pt: 8 on each side make a phone's 44 pt target. */
const FILE_HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 } as const;

/** What an action came to, under it (the web's toast); the flow has a screen reader say it too. */
export function AdminNotice({ line, testID }: { line: Line | null; testID: string }) {
    const say = useSay();
    return line === null ? null : (
        <Text variant="footnote" tone="muted" testID={testID}>
            {say(line)}
        </Text>
    );
}

/** A delete's question: its title, why (when the web says it), the destructive answer and Keep. */
export interface DeleteQuestion {
    readonly title: Line;
    readonly message: Line | null;
    readonly confirm: Line;
    readonly keep: Line;
}

/** The question's body in the sheet: the destructive answer first, as the web's group has it. */
export function ConfirmBody(props: {
    question: DeleteQuestion;
    busy: boolean;
    onConfirm: () => void;
    onKeep: () => void;
    testID: string;
}) {
    const say = useSay();
    const { question } = props;
    return (
        <View className="gap-4" testID={`${props.testID}-body`}>
            {question.message === null ? null : <Text testID={`${props.testID}-message`}>{say(question.message)}</Text>}
            <View className="gap-2">
                <Button
                    variant="destructive"
                    label={say(question.confirm)}
                    busy={props.busy}
                    onPress={props.onConfirm}
                    testID={`${props.testID}-confirm`}
                />
                <Button
                    variant="ghost"
                    label={say(question.keep)}
                    disabled={props.busy}
                    onPress={props.onKeep}
                    testID={`${props.testID}-keep`}
                />
            </View>
        </View>
    );
}

/** The question as a native sheet's content (`useRouteSheet`): a short one, at the medium detent. */
export function confirmSheet(props: {
    question: DeleteQuestion;
    say: Say;
    busy: boolean;
    onConfirm: () => void;
    onKeep: () => void;
    testID: string;
}): RouteSheetContent {
    return {
        testID: props.testID,
        title: props.say(props.question.title),
        body: (
            <ConfirmBody
                question={props.question}
                busy={props.busy}
                onConfirm={props.onConfirm}
                onKeep={props.onKeep}
                testID={props.testID}
            />
        ),
    };
}
