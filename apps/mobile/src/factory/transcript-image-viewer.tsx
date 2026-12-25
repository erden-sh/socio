import { useNavigation, type StaticScreenProps } from '@react-navigation/native';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fittedSize } from '../chat/image-viewer';
import { Text } from '../ui';

import { useConnection } from './connection';
import { FactoryButton } from './phone-ui';
import { imageFailure, keptImage, readImage } from './transcript-images';
import { IMAGE_CANT_SHOW, IMAGE_TOO_LARGE } from './transcript-view';

// A transcript picture whole (board S2's inline image, tapped): fitted to the screen on black, from the
// pictures kept in memory (read again if it was let go). Close goes back.

export type TranscriptImageParams = {
    readonly session: string;
    readonly image: string;
    readonly width: number | null;
    readonly height: number | null;
};

export function TranscriptImageViewer({ route }: StaticScreenProps<TranscriptImageParams>) {
    // Keyed by the picture: new params start the page afresh, never showing the one before.
    return <Viewer key={`${route.params.session}\n${route.params.image}`} {...route.params} />;
}

function Viewer({ session, image, width, height }: TranscriptImageParams) {
    const connection = useConnection();
    const navigation = useNavigation();
    const insets = useSafeAreaInsets();
    const page = useWindowDimensions();
    const [uri, setUri] = useState<string | null>(() => keptImage(session, image));
    const [failure, setFailure] = useState<'too-large' | 'failed' | null>(null);
    useEffect(() => {
        if (uri !== null || connection === null) {
            return;
        }
        let live = true;
        readImage(connection, session, image).then(
            (read) => live && setUri(read),
            (error: unknown) => live && setFailure(imageFailure(error)),
        );
        return () => {
            live = false;
        };
    }, [uri, connection, session, image]);
    const room = { width: page.width, height: page.height - insets.top - insets.bottom };
    const fitted = fittedSize(room, width === null || height === null ? null : { width, height });
    return (
        <View className="flex-1 items-center justify-center bg-black" testID="transcript-image-viewer">
            {failure !== null ? (
                <Text tone="muted">{failure === 'too-large' ? IMAGE_TOO_LARGE : IMAGE_CANT_SHOW}</Text>
            ) : uri !== null ? (
                <Image
                    source={{ uri }}
                    style={fitted}
                    contentFit="contain"
                    cachePolicy="none"
                    accessibilityLabel="The image, full size"
                    onError={() => setFailure('failed')}
                />
            ) : null}
            <View className="absolute right-4" style={{ top: insets.top + 8 }}>
                <FactoryButton
                    label="Close"
                    icon="x"
                    iconOnly
                    variant="secondary"
                    onPress={() => navigation.goBack()}
                    testID="transcript-image-close"
                />
            </View>
        </View>
    );
}
