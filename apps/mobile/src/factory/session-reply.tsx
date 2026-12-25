import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { type FactorySession, replyToSession, uploadSessionImage } from '../net/factory/sessions';
import type { BrokerConnection } from '../net/factory/waiting';
import { ActionMenu } from '../screens/action-menu';
import { Banner } from '../ui';

import { pastePhoto, pickPhoto } from './attach-image';
import {
    ATTACHMENTS_MAX,
    type DraftImage,
    type PrepareResult,
    prepareFailureText,
    thumbnailUri,
    uploadDraft,
    uploadFailureText,
} from './attach-rules';
import { deliveryFailureText, REPLY_OUTCOME_TEXT } from './delivery-words';
import { AttachmentChip, ComposerPlus, FactoryComposer } from './phone-ui';
import { rememberReply, replyLife } from './reply-memory';
import { REPLY_PLACEHOLDER } from './transcript-view';

export const HANDED_OVER = REPLY_OUTCOME_TEXT['handed-over'];

// A reply into an interactive session (board S2's composer): the words, and up to ATTACHMENTS_MAX
// pictures from the + (Photos, the system picker that asks for no library access, or Paste image).
// Send uploads each picture first (`POST /api/session/upload`), then sends the words with their ids
// (`POST /api/session-send`); anything refused keeps the draft whole (attach-rules.ts). The frame's mic
// is left out (factory-346: the app has no voice input).

/** The + menu's choices. */
export const ATTACH_ACTIONS = [
    { name: 'photos', label: 'Photos', icon: 'photo.on.rectangle' },
    { name: 'paste', label: 'Paste image', icon: 'doc.on.clipboard' },
] as const;

type Said = { readonly tone: 'info' | 'error'; readonly text: string };

export function SessionReply({
    connection,
    session,
    done,
    again = null,
    restored,
}: {
    readonly connection: BrokerConnection;
    readonly session: FactorySession;
    readonly done: () => Promise<void>;
    /** A reply that wasn't delivered, to put back in the box (its Send again; `id` counts the taps). */
    readonly again?: { readonly id: number; readonly text: string } | null;
    /** Told once the box took `again`'s words, so its card goes. */
    readonly restored?: (id: number) => void;
}) {
    const [draft, setDraft] = useState('');
    const [images, setImages] = useState<readonly DraftImage[]>([]);
    const [busy, setBusy] = useState(false);
    const [adding, setAdding] = useState(false);
    const [said, setSaid] = useState<Said | null>(null);
    const [made, setMade] = useState(0);
    // Send again replaces the words in the box once per tap, and sends nothing (undelivered-replies.tsx).
    // Not while a send is going: its success clears the box, so the words wait until it's done. A box
    // that mounts with one waiting takes it.
    const [taken, setTaken] = useState<number | null>(null);
    if (again !== null && again.id !== taken && !busy && !adding) {
        setTaken(again.id);
        setDraft(again.text);
        setSaid(null);
    }
    useEffect(() => {
        if (taken !== null) {
            restored?.(taken);
        }
    }, [taken, restored]);

    const add = async (source: 'photos' | 'paste') => {
        setAdding(true);
        setSaid(null);
        const result: PrepareResult = await (source === 'photos' ? pickPhoto() : pastePhoto());
        setAdding(false);
        if (result.kind === 'ready') {
            const key = `image-${made}`;
            setMade(made + 1);
            setImages((list) =>
                list.length >= ATTACHMENTS_MAX ? list : [...list, { key, image: result.image, attachment: null }],
            );
            return;
        }
        const text = prepareFailureText(result);
        if (text !== null) {
            setSaid({ tone: 'error', text });
        }
    };

    const send = async () => {
        // A picture still being prepared would arrive during the send and be cleared unsent (Sol r1 on #497).
        if (busy || adding) {
            return;
        }
        const sent = new Set(images.map((item) => item.key));
        // The reply memory's lifetime as this send starts: a send still out when the connection closes keeps nothing.
        const life = replyLife();
        setBusy(true);
        setSaid(null);
        let ids: string[];
        try {
            ids = await uploadDraft(
                images,
                (image) => uploadSessionImage(connection, session, image),
                (key, attachment) =>
                    setImages((list) => list.map((item) => (item.key === key ? { ...item, attachment } : item))),
            );
        } catch (error) {
            setSaid({ tone: 'error', text: uploadFailureText(error) });
            setBusy(false);
            return;
        }
        // Kept for an hour, so a reply the broker later lists as not delivered shows its words (reply-memory.ts).
        rememberReply(session.id, draft.trim(), ids.length, Date.now(), life);
        const verdict = await replyToSession(connection, session, draft.trim(), ids).then(
            (outcome): Said => ({ tone: 'info', text: REPLY_OUTCOME_TEXT[outcome] }),
            (error: unknown): Said => ({
                tone: 'error',
                text: error instanceof Error ? deliveryFailureText(error.message) : 'That did not go through.',
            }),
        );
        if (verdict.tone === 'info') {
            setDraft('');
            setImages((list) => list.filter((item) => !sent.has(item.key)));
        }
        setSaid(verdict);
        setBusy(false);
        await done();
    };

    const full = images.length >= ATTACHMENTS_MAX;
    const plusOff = busy || adding || full;
    return (
        <View className="gap-2" testID="live-session-reply">
            {said === null ? null : <Banner tone={said.tone}>{said.text}</Banner>}
            {images.length === 0 ? null : (
                <View className="flex-row flex-wrap gap-2" testID="live-session-attachments">
                    {images.map((item, index) => (
                        <AttachmentChip
                            key={item.key}
                            uri={thumbnailUri(item.image)}
                            label={`Picture ${index + 1} of ${images.length}`}
                            removeLabel={`Remove picture ${index + 1}`}
                            disabled={busy}
                            onRemove={() => setImages((list) => list.filter((entry) => entry.key !== item.key))}
                            testID={`live-session-attachment-${index}`}
                        />
                    ))}
                </View>
            )}
            <FactoryComposer
                label="Reply"
                placeholder={REPLY_PLACEHOLDER}
                value={draft}
                onChangeText={setDraft}
                sendLabel="Send reply"
                busy={busy}
                canSend={!adding && (draft.trim() !== '' || images.length > 0)}
                onSend={() => void send()}
                leading={
                    <ActionMenu
                        trigger="press"
                        label="Add a picture"
                        hint={
                            full ? `A reply takes up to ${ATTACHMENTS_MAX} pictures.` : 'From Photos or the clipboard.'
                        }
                        testID="live-session-attach"
                        disabled={plusOff}
                        request={{
                            actions: ATTACH_ACTIONS,
                            onAction: (name) => void add(name === 'paste' ? 'paste' : 'photos'),
                        }}
                    >
                        <ComposerPlus disabled={plusOff} />
                    </ActionMenu>
                }
                testID="live-session-composer"
            />
        </View>
    );
}
