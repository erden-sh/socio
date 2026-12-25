import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Text } from '../ui';

import type { FactoryStack } from './chat-screen';
import { useConnection } from './connection';
import { TapImage } from './phone-ui';
import { imageFailure, keptImage, readImage } from './transcript-images';
import { IMAGE_CANT_SHOW, IMAGE_TOO_LARGE, thumbSize, type TranscriptRow } from './transcript-view';

// A picture in a session's transcript (board S2's inline image): a thumbnail at the picture's own
// aspect, read from the broker only once its row is drawn (the list draws the rows near the screen),
// kept in memory; a tap shows it whole. A picture the broker won't give, or can't read, is a plain line.

type ImageRow = Extract<TranscriptRow, { kind: 'image' }>;
type Shown =
    | { readonly kind: 'loading' }
    | { readonly kind: 'ready'; readonly uri: string }
    | { readonly kind: 'too-large' | 'failed' };

export function TranscriptImageRow({ row, session }: { readonly row: ImageRow; readonly session: string }) {
    const connection = useConnection();
    const navigation = useNavigation<NativeStackNavigationProp<FactoryStack>>();
    const { width: window } = useWindowDimensions();
    const size = thumbSize(row.width, row.height, Math.round(window * 0.7));
    const [shown, setShown] = useState<Shown>(() => {
        if (row.tooLarge) {
            return { kind: 'too-large' };
        }
        if (row.image === null) {
            return { kind: 'failed' };
        }
        const uri = keptImage(session, row.image);
        return uri === null ? { kind: 'loading' } : { kind: 'ready', uri };
    });
    const image = row.image;
    useEffect(() => {
        if (shown.kind !== 'loading' || image === null || connection === null) {
            return;
        }
        let live = true;
        readImage(connection, session, image).then(
            (uri) => live && setShown({ kind: 'ready', uri }),
            (error: unknown) => live && setShown({ kind: imageFailure(error) }),
        );
        return () => {
            live = false;
        };
    }, [shown.kind, image, connection, session]);
    const mine = row.who === 'user';
    if (shown.kind === 'too-large' || shown.kind === 'failed') {
        return (
            <Text
                variant="meta"
                tone="muted"
                className={mine ? 'self-end' : 'self-start'}
                testID={`transcript-image:${row.key}`}
            >
                {shown.kind === 'too-large' ? IMAGE_TOO_LARGE : IMAGE_CANT_SHOW}
            </Text>
        );
    }
    return (
        <TapImage
            onPress={
                shown.kind !== 'ready' || image === null
                    ? null
                    : () =>
                          navigation.navigate('TranscriptImage', {
                              session,
                              image,
                              width: row.width,
                              height: row.height,
                          })
            }
            label={mine ? 'Your image' : 'Image from a tool'}
            hint="Shows the image full size"
            size={size}
            end={mine}
            testID={`transcript-image:${row.key}`}
        >
            {shown.kind === 'ready' ? (
                <Image
                    source={{ uri: shown.uri }}
                    style={size}
                    contentFit="cover"
                    cachePolicy="none"
                    // Bytes that aren't a picture after all: said, not a blank box to tap.
                    onError={() => setShown({ kind: 'failed' })}
                />
            ) : (
                <View style={size} />
            )}
        </TapImage>
    );
}
