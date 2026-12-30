import type { ComponentRef, Ref } from 'react';
import { useWindowDimensions, View } from 'react-native';

import type { JsonTokenKind } from '@socio/shared/text/json-tokens';

import { useSay } from '../i18n/use-t';
import { erden } from '../i18n/words';
import { fileLine, type LineRow } from '../shell/erden';
import { useColors } from '../theme/scheme';
import type { ColorToken } from '../theme/theme';
import { AppSymbol, Text } from '../ui';
import { cx } from '../ui/cx';

import { ActionMenu } from './action-menu';

// A project's files on the phone, one at a time: which one, and its lines, numbered and colored as on
// the web. A long line wraps, so nothing scrolls sideways.

/** The colors of code, the web's (packages/client/src/lib/code-lines.tsx). */
const INK: Partial<Record<JsonTokenKind, ColorToken>> = {
    key: 'status-info',
    string: 'status-passed',
    number: 'status-warning',
    word: 'status-warning',
};

/** A digit's width at the Footnote's size, in points. */
const DIGIT = 8;

/** `digits`: of the file's last line number, which every number has the room of. */
export function CodeLine({
    row,
    digits,
    sought,
    rowRef,
}: {
    row: LineRow;
    digits: number;
    /** Whether a link led to it. */
    sought: boolean;
    rowRef: Ref<ComponentRef<typeof View>>;
}) {
    const { fontScale } = useWindowDimensions();
    const colors = useColors();
    return (
        <View
            ref={rowRef}
            // One element once a link led to it, for a screen reader to go to.
            {...(sought ? { accessible: true, accessibilityLabel: row.pieces.map(({ text }) => text).join('') } : {})}
            className={cx('flex-row gap-3', sought && 'bg-secondary')}
            testID={`erden-${row.key}`}
        >
            <Text
                variant="footnote"
                mono
                tone={sought ? 'default' : 'muted'}
                accessibilityElementsHidden
                importantForAccessibility="no"
                className="text-right"
                style={{ minWidth: digits * DIGIT * fontScale }}
            >
                {row.number}
            </Text>
            <Text
                variant="footnote"
                mono
                selectable
                {...(row.pieces.length === 0 ? { accessible: false } : {})}
                className="min-w-0 flex-1"
            >
                {row.pieces.map(({ kind, text }, at) => {
                    const ink = INK[kind];
                    return ink === undefined && kind !== 'mark' ? (
                        text
                    ) : (
                        <Text
                            // oxlint-disable-next-line react/no-array-index-key -- a piece is its place
                            key={at}
                            variant="footnote"
                            mono
                            tone="muted"
                            style={ink === undefined ? undefined : { color: colors[ink] }}
                        >
                            {text}
                        </Text>
                    );
                })}
            </Text>
        </View>
    );
}

/** The file that shows and what it is for; a tap lists the others. */
export function FilePicker(props: { files: readonly string[]; file: string; open: (file: string) => void }) {
    const say = useSay();
    const { files, file, open } = props;
    const name = (
        <View className="min-h-11 flex-row items-center gap-2 rounded-xl bg-secondary px-4 py-2">
            <View className="min-w-0 flex-1">
                <Text variant="subheadline" mono>
                    {file}
                </Text>
                <Text variant="footnote" tone="muted">
                    {say(fileLine(file))}
                </Text>
            </View>
            {files.length > 1 ? <AppSymbol name="chevron-down" size={16} color="muted-foreground" /> : null}
        </View>
    );
    if (files.length === 1) {
        return (
            <View accessible testID="erden-file">
                {name}
            </View>
        );
    }
    return (
        <ActionMenu
            request={{
                title: say(erden('project.files')),
                actions: files.map((entry) => ({ name: entry, label: entry, checked: entry === file })),
                onAction: open,
            }}
            trigger="press"
            label={`${file}, ${say(fileLine(file))}`}
            testID="erden-file"
        >
            {name}
        </ActionMenu>
    );
}
