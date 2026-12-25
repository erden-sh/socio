import { useState } from 'react';
import { View } from 'react-native';

import { Text } from '../ui';

import { CommandText, FactoryButton, WideBox } from './phone-ui';
import type { RequestLine, RequestView } from './request-view';

/** How many fields a card previews, each on one line; the sheet shows them all, whole. */
export const CARD_FIELDS = 3;

/**
 * A permission request in words (board I1, I3, S2): its title, the command in monospace that wraps, and
 * its other fields as `key: value` lines. On a card (`preview`) the command takes at most 3 lines and
 * the first fields one line each. In the sheet and the S2 card every field shows whole, and "Show the
 * full request" opens the input exactly as the broker printed it, so nothing is approved unseen.
 */
export function RequestSummary({
    view,
    preview = false,
    testID,
}: {
    readonly view: RequestView;
    readonly preview?: boolean;
    readonly testID?: string;
}) {
    const [whole, setWhole] = useState(false);
    const lines = preview ? view.lines.slice(0, CARD_FIELDS) : view.lines;
    return (
        <View className="gap-2" {...(testID === undefined ? {} : { testID })}>
            <Text variant="body" weight="semibold" {...(testID === undefined ? {} : { testID: `${testID}-title` })}>
                {view.title}
            </Text>
            {view.command === null ? null : (
                <CommandText
                    command={view.command}
                    {...(preview ? { lines: 3 } : {})}
                    {...(testID === undefined ? {} : { testID: `${testID}-command` })}
                />
            )}
            {lines.map((line) => (
                <FieldLine key={line.key} line={line} preview={preview} />
            ))}
            {preview || view.full === null ? null : (
                <>
                    <View className="flex-row">
                        <FactoryButton
                            label={whole ? 'Hide the full request' : 'Show the full request'}
                            variant="ghost"
                            onPress={() => setWhole(!whole)}
                            {...(testID === undefined ? {} : { testID: `${testID}-full` })}
                        />
                    </View>
                    {whole ? (
                        <View className="rounded-xl bg-muted px-3 py-2">
                            <WideBox>
                                <Text mono variant="meta" tone="default" selectable>
                                    {view.full}
                                </Text>
                            </WideBox>
                        </View>
                    ) : null}
                </>
            )}
        </View>
    );
}

function FieldLine({ line, preview }: { readonly line: RequestLine; readonly preview: boolean }) {
    return (
        <Text variant="footnote" tone="muted" selectable {...(preview ? { numberOfLines: 1 } : {})}>
            <Text variant="footnote" weight="semibold" tone="muted">
                {`${line.key}: `}
            </Text>
            {line.value}
        </Text>
    );
}

/** A loaded request with the folder it acts in (board I3, S2): the sheet's, the S2 card's and the chat's. */
export function RequestDetail({
    view,
    cwd,
    testID,
}: {
    readonly view: RequestView;
    readonly cwd: string;
    readonly testID?: string;
}) {
    return (
        <>
            <RequestSummary view={view} {...(testID === undefined ? {} : { testID })} />
            <Text variant="footnote" tone="muted" selectable>
                <Text variant="footnote" weight="semibold" tone="muted">
                    {'Folder: '}
                </Text>
                {cwd}
            </Text>
        </>
    );
}
