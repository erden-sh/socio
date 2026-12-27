import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { Platform, View } from 'react-native';

import {
    ANSWERED_ON_PHONE,
    type ApprovalAnswers,
    type AskedForm,
    type AskedQuestion,
    type BrokerConnection,
    decideApproval,
    type SessionApproval,
} from '../net/factory/waiting';
import { Banner, Text } from '../ui';

import { DetailFailure, useApprovalDetail } from './approval-detail';
import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { DecideButtons } from './decide-buttons';
import {
    fieldLabel,
    fieldValue,
    formAnswer,
    formFillable,
    type FormValues,
    typedText,
    withoutValue,
    withValue,
} from './form-view';
import type { InboxStack } from './inbox-screen';
import { useAction } from './inbox-sheets';
import {
    findSessionApproval,
    FORM_AT_TERMINAL,
    questionAnswers,
    SESSION_ASK_GONE,
    sessionAskKind,
    sessionAskWord,
    togglePick,
} from './inbox-view';
import { FactoryButton, FactoryCard, FactoryField } from './phone-ui';
import { fromWords } from './profile-words';
import { RequestDetail, RequestSummary } from './request-summary';
import { requestFromDetail, requestFromText } from './request-view';
import { SheetBody, SheetHead } from './sheet-parts';
import { useWaiting } from './use-waiting';
import { ago, SIGN_IN_NEEDED } from './waiting-view';

// An interactive session's request in the Inbox (board I2 and I3 for a session): the factory-agent
// `ask` hook put it in the broker's queue, and the session waits for the answer (about 90 s, then it
// asks in its terminal and the request leaves the list). A permission is approved or denied with a
// reason; an AskUserQuestion is answered with its choices, or the person's own words; an MCP form is
// filled in and sent (FormBody), or declined; one with a field the phone can't fill in is filled in at
// the terminal, or declined here. Open session pushes the session's live page.

type Props = NativeStackScreenProps<InboxStack, 'InboxSessionAsk'>;
type SheetNavigation = NativeStackNavigationProp<InboxStack & FactoryStack>;

/** How a form's empty choice reads (a list may offer "" as an option): two quotes, as the value it sends. */
export const EMPTY_OPTION = '""';

/** An option's caption: the empty one as two quotes, marked further if a real option already reads so. */
export function optionCaption(option: string, options: readonly string[]): string {
    if (option !== '') {
        return option;
    }
    return options.includes(EMPTY_OPTION) ? `${EMPTY_OPTION} (empty)` : EMPTY_OPTION;
}

/** The reason the app records for a question or form the person declined. */
export const DECLINED_ON_PHONE = 'declined on the phone';

export function SessionAskSheet({ route }: Pick<Props, 'route'>) {
    const connection = useConnection();
    if (connection === null) {
        return (
            <SheetBody testID="inbox-session-ask">
                <Banner tone="info">{SIGN_IN_NEEDED}</Banner>
            </SheetBody>
        );
    }
    return <ConnectedSessionAsk connection={connection} id={route.params.id} approve={route.params.approve === true} />;
}

function ConnectedSessionAsk({
    connection,
    id,
    approve,
}: {
    readonly connection: BrokerConnection;
    readonly id: number;
    readonly approve: boolean;
}) {
    const navigation = useNavigation<SheetNavigation>();
    const { state, refresh } = useWaiting(connection);
    const list = state.kind === 'loading' ? null : state.list;
    const item = findSessionApproval(list, id);
    const { busy, problem, run } = useAction(navigation);
    if (list !== null && item === null) {
        return (
            <SheetBody testID="inbox-session-ask">
                <Text tone="muted" className="text-center">
                    {SESSION_ASK_GONE}
                </Text>
                <FactoryButton label="Close" variant="secondary" onPress={() => navigation.goBack()} />
            </SheetBody>
        );
    }
    if (item === null) {
        return <SheetBody testID="inbox-session-ask">{null}</SheetBody>;
    }
    const decide = (decision: 'allow' | 'deny', reason: string, answers?: ApprovalAnswers) =>
        void run(
            () => decideApproval(connection, item, decision, reason, answers),
            () => void refresh(),
        );
    const now = list?.now ?? Date.now();
    const kind = sessionAskKind(item);
    return (
        <SheetBody testID="inbox-session-ask">
            <SheetHead
                title={item.name}
                subtitle={[sessionAskWord(item), fromWords(item.account, item.label), ago(item.at, now)]
                    .filter((part) => part !== null)
                    .join(' · ')}
            />
            {kind === 'permission' ? (
                <PermissionBody connection={connection} item={item} busy={busy} decide={decide} approve={approve} />
            ) : null}
            {kind === 'question' ? (
                <QuestionBody
                    questions={item.questions ?? []}
                    busy={busy}
                    answer={(answers) => decide('allow', ANSWERED_ON_PHONE, answers)}
                />
            ) : null}
            {kind === 'form' && item.form !== null ? (
                <FormBody
                    form={item.form}
                    busy={busy}
                    send={(content) => decide('allow', ANSWERED_ON_PHONE, content)}
                />
            ) : null}
            {problem === null ? null : <Banner tone="error">{problem}</Banner>}
            {kind === 'permission' ? null : (
                <FactoryButton
                    label="Decline"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => decide('deny', DECLINED_ON_PHONE)}
                    testID="inbox-session-ask-decline"
                />
            )}
            <FactoryButton
                label="Open session"
                variant="ghost"
                icon="messages-square"
                onPress={() => {
                    // The session's page replaces the sheet: Back returns to the Inbox.
                    navigation.goBack();
                    navigation.navigate('LiveSession', { id: item.session });
                }}
            />
        </SheetBody>
    );
}

/** A permission: the whole request with its folder, then Deny and Approve with the reason. */
export function PermissionBody({
    connection,
    item,
    busy,
    decide,
    decideTestID = 'inbox-session-ask-decide',
    approve = false,
}: {
    readonly connection: BrokerConnection;
    readonly item: SessionApproval;
    readonly busy: boolean;
    readonly decide: (decision: 'allow' | 'deny', reason: string) => void;
    /** The decision buttons' test id: one per card where several show at once (Android's Waiting page). */
    readonly decideTestID?: string;
    /** Opened from the card's Approve: at Approve's reason. */
    readonly approve?: boolean;
}) {
    const { detail, retry } = useApprovalDetail(connection, item.id);
    return (
        <>
            {detail.kind === 'ready' ? (
                <FactoryCard className="gap-2 rounded-3xl p-4">
                    <RequestDetail
                        view={requestFromDetail(detail.detail.tool, detail.detail.input)}
                        cwd={detail.detail.cwd}
                        testID="session-ask-request"
                    />
                </FactoryCard>
            ) : (
                <RequestSummary view={requestFromText(item.text)} testID="session-ask-request" />
            )}
            <DetailFailure detail={detail} retry={retry} />
            <DecideButtons
                busy={busy}
                canApprove={detail.kind === 'ready'}
                onDecide={decide}
                start={approve ? 'allow' : null}
                testID={decideTestID}
            />
        </>
    );
}

/**
 * The questions with their choices as buttons, and a line for an answer of the person's own. One
 * question with one answer is answered by its choice's tap (board I2); otherwise each question takes
 * its picks, and Answer sends them once every question has one.
 */
export function QuestionBody({
    questions,
    busy,
    answer,
}: {
    readonly questions: readonly AskedQuestion[];
    readonly busy: boolean;
    readonly answer: (answers: ApprovalAnswers) => void;
}) {
    const [picked, setPicked] = useState<Readonly<Record<string, readonly string[]>>>({});
    const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
    const oneTap = questions.length === 1 && questions[0]?.multi === false;
    const answers = questionAnswers(questions, picked, typed);
    return (
        <>
            {questions.map((question, index) => (
                <View key={question.question} className="gap-2" testID={`session-question-${index}`}>
                    {question.header === '' ? null : <Text variant="meta">{question.header}</Text>}
                    <Text variant="title3" weight="semibold">
                        {question.question}
                    </Text>
                    {question.multi ? <Text variant="footnote">Pick any that apply.</Text> : null}
                    {question.options.map((option, choice) => {
                        const on = (picked[question.question] ?? []).includes(option.label);
                        return (
                            <View key={option.label} className="gap-1">
                                <FactoryButton
                                    label={option.label}
                                    variant={on ? 'primary' : 'secondary'}
                                    icon={question.multi && on ? 'circle-check' : undefined}
                                    // A tap that answers at once picks nothing; otherwise the pick is said.
                                    selected={oneTap ? undefined : on}
                                    disabled={busy}
                                    accessibilityHint={option.description === '' ? undefined : option.description}
                                    onPress={() =>
                                        oneTap
                                            ? answer({ [question.question]: option.label })
                                            : setPicked({
                                                  ...picked,
                                                  [question.question]: togglePick(
                                                      question,
                                                      picked[question.question] ?? [],
                                                      option.label,
                                                  ),
                                              })
                                    }
                                    testID={`session-question-${index}-choice-${choice}`}
                                />
                                {option.description === '' ? null : (
                                    <Text variant="footnote" tone="muted" className="px-4">
                                        {option.description}
                                    </Text>
                                )}
                            </View>
                        );
                    })}
                    <FactoryField
                        label="Your own answer"
                        placeholder="Or write an answer…"
                        value={typed[question.question] ?? ''}
                        onChangeText={(text) => setTyped({ ...typed, [question.question]: text })}
                        editable={!busy}
                        testID={`session-question-${index}-own`}
                    />
                </View>
            ))}
            {oneTap && (typed[questions[0]?.question ?? ''] ?? '').trim() === '' ? null : (
                <FactoryButton
                    label="Answer"
                    busy={busy}
                    disabled={answers === null}
                    onPress={() => (answers === null ? undefined : answer(answers))}
                    testID="session-question-answer"
                />
            )}
        </>
    );
}

/**
 * An MCP form: its message, then each field (text, a number, yes or no, a choice from a list) and
 * Send. Send waits for the required fields; the broker checks the rest and says why it refuses. A
 * form with a field the app can't fill in is filled in at the terminal.
 */
export function FormBody({
    form,
    busy,
    send,
}: {
    readonly form: AskedForm;
    readonly busy: boolean;
    readonly send: (content: ApprovalAnswers) => void;
}) {
    const [values, setValues] = useState<FormValues>({});
    const set = (name: string, value: string | boolean) => setValues(withValue(values, name, value));
    const answer = formAnswer(form.fields, values);
    const fillable = formFillable(form);
    return (
        <>
            {form.message === '' ? null : (
                <Text variant="title3" weight="semibold">
                    {form.message}
                </Text>
            )}
            {fillable ? null : <Text tone="muted">{FORM_AT_TERMINAL}</Text>}
            {fillable
                ? form.fields.map((field) =>
                      field.type === 'boolean' || field.type === 'enum' ? (
                          <View key={field.name} className="gap-2" testID={`session-form-${field.name}`}>
                              <Text variant="meta">{fieldLabel(field)}</Text>
                              <View className="flex-row flex-wrap gap-2">
                                  {(field.type === 'boolean' ? [true, false] : (field.options ?? [])).map(
                                      (option, index) => {
                                          const label =
                                              option === true
                                                  ? 'Yes'
                                                  : option === false
                                                    ? 'No'
                                                    : optionCaption(option, field.options ?? []);
                                          const on = fieldValue(values, field.name) === option;
                                          return (
                                              <FactoryButton
                                                  // A choice is told apart by its place, never its caption.
                                                  key={typeof option === 'boolean' ? label : `option-${index}`}
                                                  label={label}
                                                  variant={on ? 'primary' : 'secondary'}
                                                  selected={on}
                                                  disabled={busy}
                                                  // An optional field's pick, tapped again, is taken back.
                                                  onPress={() =>
                                                      on && !field.required
                                                          ? setValues(withoutValue(values, field.name))
                                                          : set(field.name, option)
                                                  }
                                                  testID={
                                                      typeof option === 'boolean'
                                                          ? `session-form-${field.name}-${label}`
                                                          : `session-form-${field.name}-option-${index}`
                                                  }
                                              />
                                          );
                                      },
                                  )}
                              </View>
                          </View>
                      ) : (
                          <FactoryField
                              key={field.name}
                              label={fieldLabel(field)}
                              value={typedText(values, field.name)}
                              onChangeText={(text) => set(field.name, text)}
                              // A number may be negative: iOS's number pads have no minus, so its keyboard
                              // with digits and punctuation; Android's numeric one has the minus.
                              keyboardType={
                                  field.type === 'integer' || field.type === 'number'
                                      ? Platform.OS === 'ios'
                                          ? 'numbers-and-punctuation'
                                          : 'numeric'
                                      : 'default'
                              }
                              editable={!busy}
                              testID={`session-form-${field.name}`}
                          />
                      ),
                  )
                : null}
            {fillable && answer.kind === 'missing' ? <Text variant="footnote">{answer.line}</Text> : null}
            {fillable ? (
                <FactoryButton
                    label="Send"
                    busy={busy}
                    disabled={busy || answer.kind !== 'ready'}
                    onPress={() => (answer.kind === 'ready' ? send(answer.content) : undefined)}
                    testID="session-form-send"
                />
            ) : null}
        </>
    );
}
