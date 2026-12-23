import { Pressable, View } from 'react-native';

import type { DetailFile } from '../shell/issue-detail';
import { AppSymbol, Text } from '../ui';

import { FileDeleteButton } from './issue-admin-actions';

// A file on an issue that isn't a picture, in its Attachments section or a
// comment: a chip with its name that opens its page in Media (CB-558), and,
// for someone who may delete it, its trash button beside it. A long name
// truncates in the chip, which shrinks to leave the button its room on the row
// (`FILE_CHIP_SHRINK`); the button never shrinks.

/** The chip gives way to the trash button: it may shrink below its name's width. */
export const FILE_CHIP_SHRINK = { flexShrink: 1, minWidth: 0 } as const;

export function FileChip(props: {
    file: DetailFile;
    /** A request is out: the trash button waits. */
    busy: boolean;
    onOpen: () => void;
    onDelete: () => void;
}) {
    const { file } = props;
    return (
        <View className="max-w-full flex-row items-center gap-1" testID={`issue-file-row-${file.id}`}>
            <Pressable
                testID={`issue-file-${file.id}`}
                accessibilityRole="button"
                accessibilityLabel={file.accessibilityLabel}
                accessibilityHint={file.pending === null ? 'Opens the file' : undefined}
                disabled={file.pending !== null}
                onPress={props.onOpen}
                className="min-h-11 flex-row items-center gap-2 rounded-2xl border border-border bg-card p-2 active:bg-accent"
                style={FILE_CHIP_SHRINK}
            >
                <AppSymbol name="file" size={16} color="muted-foreground" />
                <View className="shrink" style={FILE_CHIP_SHRINK}>
                    <Text weight="medium" numberOfLines={1} testID={`issue-file-name-${file.id}`}>
                        {file.name}
                    </Text>
                    {file.pending === null ? null : (
                        <Text variant="footnote" tone="muted">
                            {file.pending}
                        </Text>
                    )}
                </View>
            </Pressable>
            {file.canDelete ? (
                <FileDeleteButton id={file.id} name={file.name} disabled={props.busy} onPress={props.onDelete} />
            ) : null}
        </View>
    );
}
