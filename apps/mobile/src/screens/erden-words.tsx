import type { ComponentRef } from 'react';
import { Pressable, View } from 'react-native';

import type { ErdenText } from '@socio/shared/erden/api';

import { useLanguage, useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { mixed, type Piece, plain, type WordRow, type WordsRow } from '../shell/erden';
import { Text, type TextProps } from '../ui';
import { cx } from '../ui/cx';

// A row of a project's words: a word, or a heading or line between them. Each text is an element of
// its own to a screen reader, in the order it is read: the word (a header, so one can go from word to
// word), what it means, its rules, then what it has to do with other words.

/** Text of a project, read aloud in the language it is in. */
const Said = ({ of: { text, lang }, ...props }: { of: ErdenText } & TextProps) => (
    <Text {...props} accessibilityLanguage={lang}>
        {text}
    </Text>
);

/**
 * A line that may lead to other words: all of it when there is one, else each word in it. With words in
 * another language, each piece is an element of its own, so that a screen reader says it in its language.
 */
function Linked({ pieces, goTo }: { pieces: readonly Piece[]; goTo: (word: number) => void }) {
    const say = useSay();
    const language = useLanguage();
    const links = [...new Set(pieces.flatMap(({ word }) => (word === undefined ? [] : [word])))];
    const [first] = links;
    if (mixed(pieces, language)) {
        return (
            <View className="flex-row flex-wrap">
                {pieces.map(({ text: said, lang, word }, index) => {
                    // The spaces at its ends, which a text of its own would lose.
                    const shown = said.replaceAll(/^ | $/g, '\u00a0');
                    return word === undefined ? (
                        // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                        <Said
                            key={index}
                            of={{ text: shown, lang: lang ?? language }}
                            variant="footnote"
                            tone="muted"
                        />
                    ) : (
                        <Pressable
                            // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                            key={index}
                            accessibilityRole="link"
                            accessibilityLabel={said}
                            accessibilityLanguage={lang ?? language}
                            accessibilityHint={say(erdenPhone('project.go-to'))}
                            onPress={() => goTo(word)}
                            hitSlop={{ top: 13, bottom: 13 }}
                            className="active:bg-accent"
                        >
                            <Text variant="footnote" tone="primary" className="underline">
                                {shown}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>
        );
    }
    const text = (
        <Text variant="footnote" tone="muted" accessibilityLanguage={language}>
            {pieces.map(({ text: said, word }, index) =>
                word === undefined ? (
                    said
                ) : (
                    <Text
                        // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                        key={index}
                        variant="footnote"
                        tone="primary"
                        className="underline"
                        {...(links.length > 1 ? { accessibilityRole: 'link' as const, onPress: () => goTo(word) } : {})}
                    >
                        {said}
                    </Text>
                ),
            )}
        </Text>
    );
    return links.length === 1 && first !== undefined ? (
        <Pressable
            accessibilityRole="link"
            accessibilityLabel={plain(pieces)}
            accessibilityLanguage={language}
            accessibilityHint={say(erdenPhone('project.go-to'))}
            onPress={() => goTo(first)}
            // The line is one of a paragraph: 44 pt to tap without the space around it.
            hitSlop={{ top: 13, bottom: 13 }}
            className="active:bg-accent"
        >
            {text}
        </Pressable>
    ) : (
        text
    );
}

/** A line that leads to a file. */
export function FileLink({ text, open }: { text: string; open: () => void }) {
    const say = useSay();
    return (
        <Pressable
            accessibilityRole="link"
            accessibilityLabel={text}
            accessibilityHint={say(erdenPhone('file.open'))}
            onPress={open}
            hitSlop={{ top: 13, bottom: 13 }}
            className="active:bg-accent"
        >
            <Text variant="footnote" tone="primary" className="underline">
                {text}
            </Text>
        </Pressable>
    );
}

export interface WordsRowProps<R extends WordsRow = WordsRow> {
    readonly row: R;
    /** The word a link just led to. */
    readonly reached: boolean;
    readonly goTo: (word: number) => void;
    /** Opens a file; the first without a name. */
    readonly openFile: (file?: string) => void;
    readonly nameRef: (view: ComponentRef<typeof View> | null) => void;
}

export function WordsRowView({ row, ...props }: WordsRowProps) {
    if (row.kind === 'word') {
        return <Word row={row} {...props} />;
    }
    if (row.kind === 'files') {
        return (
            <View className="px-3 pt-2 pb-3" testID={`erden-${row.key}`}>
                <FileLink text={row.text} open={() => props.openFile()} />
            </View>
        );
    }
    const heading = row.kind === 'heading';
    return (
        <Text
            variant={heading ? 'section' : 'footnote'}
            tone="muted"
            accessibilityRole={heading ? 'header' : undefined}
            className="px-3 pt-2 pb-3"
            testID={`erden-${row.key}`}
        >
            {row.text}
        </Text>
    );
}

/* oxlint-disable react/no-array-index-key -- the words of a save never change */
function Word({ row, reached, goTo, openFile, nameRef }: WordsRowProps<WordRow>) {
    const say = useSay();
    return (
        <View className="pb-3">
            <View
                testID={`erden-${row.key}`}
                className={cx('gap-2 rounded-xl border bg-card p-4', reached ? 'border-primary' : 'border-border')}
            >
                <View
                    ref={nameRef}
                    accessible
                    accessibilityRole="header"
                    accessibilityLabel={row.name.text}
                    accessibilityLanguage={row.name.lang}
                >
                    <Text variant="headline" weight="semibold" tone={row.labeled ? 'default' : 'muted'}>
                        {row.name.text}
                    </Text>
                </View>
                {row.meaning === undefined ? null : <Said of={row.meaning} />}
                {row.rules.length === 0 ? null : (
                    <View className="gap-2">
                        <Text variant="footnote" tone="muted">
                            {say(erden('words.rules'))}
                        </Text>
                        {row.rules.map(({ rule, from }, index) => (
                            <View key={index} className="flex-row gap-2">
                                <Text accessibilityElementsHidden importantForAccessibility="no">
                                    •
                                </Text>
                                <View className="min-w-0 flex-1">
                                    <Said of={rule} />
                                    {from.length === 0 ? null : <Linked pieces={from} goTo={goTo} />}
                                </View>
                            </View>
                        ))}
                    </View>
                )}
                {row.more === null ? null : (
                    <Text variant="footnote" tone="muted">
                        {row.more}
                    </Text>
                )}
                {row.others.map((pieces, index) => (
                    <Linked key={index} pieces={pieces} goTo={goTo} />
                ))}
                {row.also.map(({ file, line, texts }, index) => (
                    <View key={index} className="gap-1 border-l-2 border-border pl-3">
                        <FileLink text={line} open={() => openFile(file)} />
                        {texts.map((text, place) => (
                            <Said key={place} of={text} variant="subheadline" />
                        ))}
                    </View>
                ))}
            </View>
        </View>
    );
}
