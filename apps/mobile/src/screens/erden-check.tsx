import { useRef, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';

import { useSay } from '../i18n/use-t';
import { erden } from '../i18n/words';
import { useSyncStatus, useWorkspaceScope } from '../live';
import { checkLine, foundRows, type FoundRow } from '../shell/erden';
import { type Asked, askErden } from '../sync/erden-check';
import { Button, Text } from '../ui';

import { FileLink } from './erden-words';
import { online } from './schedule-parts';

// Checking an Erden project, for admins: the check itself and the card with what came of it.

/** Asks Erden about a project's save. What it said is held only while the screen is open. */
export function useCheck(id: string) {
    const scope = useWorkspaceScope();
    const { reconnecting } = useSyncStatus();
    const [asked, setAsked] = useState<Asked | null>(null);
    const running = useRef(false);
    /** Null: nothing was asked, as one runs already or `start` says that nobody waits for it any more. */
    const run = async (revision: number, start: () => boolean): Promise<Asked | 'offline' | null> => {
        if (running.current) {
            return null;
        }
        running.current = true;
        // Neither of the two waits throws: each says what went wrong.
        if ((await online(reconnecting)) === false) {
            running.current = false;
            return 'offline';
        }
        if (!start()) {
            running.current = false;
            return null;
        }
        setAsked({ revision });
        const settled = await askErden(scope.fetch, id, revision);
        running.current = false;
        setAsked(settled);
        return settled;
    };
    return {
        run,
        busy: asked !== null && isRunning(asked),
        /** What is known of one save: nothing of any other. */
        of: (revision: number | undefined) => (asked?.revision === revision ? asked : null),
    };
}

const isRunning = ({ answer, refused }: Asked) => answer === undefined && refused === undefined;

export function CheckCard(props: {
    asked: Asked;
    again: () => void;
    toLine: (file: string, line: number) => void;
    onLayout: (event: LayoutChangeEvent) => void;
}) {
    const say = useSay();
    const { answer, refused } = props.asked;
    return (
        <View
            className="gap-3 rounded-xl border border-border bg-card p-4"
            testID="erden-check"
            onLayout={props.onLayout}
        >
            <Text weight="medium" tone={refused === undefined ? 'default' : 'destructive'}>
                {say(checkLine(props.asked))}
            </Text>
            {refused === undefined ? null : (
                <View className="-ml-3 items-start">
                    <Button
                        variant="ghost"
                        label={say(erden('list.again'))}
                        onPress={props.again}
                        testID="erden-check-again"
                    />
                </View>
            )}
            {foundRows(answer?.problems ?? []).map((row, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- an answer never changes
                <Found key={index} row={row} toLine={props.toLine} />
            ))}
            {answer === undefined || answer.notes.length === 0 ? null : (
                <>
                    <Text accessibilityRole="header" variant="subheadline" weight="medium" tone="muted">
                        {say(erden('check.notes'))}
                    </Text>
                    {foundRows(answer.notes).map((row, index) => (
                        // oxlint-disable-next-line react/no-array-index-key -- an answer never changes
                        <Found key={index} row={row} toLine={props.toLine} />
                    ))}
                </>
            )}
        </View>
    );
}

/** A problem or a note, with a link to its line. */
function Found({ row, toLine }: { row: FoundRow; toLine: (file: string, line: number) => void }) {
    const say = useSay();
    const { place } = row;
    return (
        <View className="gap-1">
            <Text variant="subheadline">{say(row.words)}</Text>
            {place === null ? null : (
                <FileLink
                    // The web's words, with the number kept beside the word before it as a line breaks.
                    text={say(erden('check.place', { ...place })).replace(/ (?=\p{N}+\P{N}*$)/u, '\u00A0')}
                    open={() => toLine(place.file, place.line)}
                />
            )}
        </View>
    );
}
