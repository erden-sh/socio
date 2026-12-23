import { ArrowUp, Link2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { AttachmentRef } from '@socio/shared/media-types';
import { availableDictation, chooseDictation, type DictationMethod } from '@socio/shared/voice/dictation';

import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { DictationButton, DictationPanel } from '../voice/DictationControls';
import {
    deviceDictationSupported,
    insertDictation,
    serverDictationSupported,
    useDictation,
} from '../voice/use-dictation';

import { AttachButton, AttachmentTray } from './attachments/AttachmentTray';
import { useAttachments } from './attachments/use-attachments';
import { ChatIconButton, ComposerRow, composerBox, composerText, SendButton } from './chat-chrome';
import { shouldSubmitComposerOnKeyDown, useFitComposer } from './chat-composer';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/**
 * The chat's composer before its conversation exists (a side panel's
 * first message, CB-584): the same box, the same tools (a source link,
 * files, dictation) and the same send button as a running chat's, so
 * nothing changes but the transcript above it once the first message
 * goes. Its text is the caller's (a draft an opening fills in); files are
 * uploaded as pending, and the first turn binds them. `onSend` gets the
 * text, a source link prepended as a running chat does (`From <url>:`),
 * and the files; true clears the files and the link.
 */
export function StarterComposer({
    id,
    boxRef,
    label,
    placeholder,
    sendLabel,
    value,
    onChange,
    disabled,
    sending,
    onSend,
    notice,
    className,
}: {
    id?: string;
    boxRef?: Ref<HTMLTextAreaElement>;
    label: string;
    placeholder: string;
    sendLabel: string;
    value: string;
    onChange: (value: string) => void;
    /** Nothing can be asked now (no socio, paused). */
    disabled: boolean;
    /** The conversation is being opened. */
    sending: boolean;
    onSend: (text: string, attachments: readonly AttachmentRef[]) => Promise<boolean>;
    /** Above the text: an error, say. */
    notice?: ReactNode;
    className?: string;
}) {
    // The tools' words load on demand: until they are in (or if they never
    // come), the box and its send button only, both named by the caller,
    // so no raw key shows. The box stays the same element, focus and all.
    const worded = useOnDemand(['chat.composer', 'voice']);
    const { t } = useTranslation(['chat.composer']);
    const { state, workspace, refresh } = useShell();
    const fit = useFitComposer(value);
    const attachments = useAttachments();
    // Dictation, as a running chat's composer offers it (CB-101): only the
    // ways that work in this browser and that the workspace allows.
    const [browser, setBrowser] = useState({ device: false, server: false });
    useEffect(() => setBrowser({ device: deviceDictationSupported(), server: serverDictationSupported() }), []);
    const methods = availableDictation({
        device: browser.device,
        server: browser.server && !!workspace.setup.transcription,
        allowed: state.settings.dictationMethods,
    });
    const [picked, setPicked] = useState<DictationMethod>();
    const mode = chooseDictation(methods, picked ?? workspace.preferences?.dictation);
    const [choosing, setChoosing] = useState(false);
    const caret = useRef<number>(undefined);
    const latest = useRef(value);
    latest.current = value;
    const dictation = useDictation(
        (text) => {
            const box = fit.current;
            const current = latest.current;
            const next = insertDictation(
                current,
                text,
                box?.selectionStart ?? current.length,
                box?.selectionEnd ?? current.length,
            );
            caret.current = next.caret;
            onChange(next.value);
        },
        { live: !!workspace.setup.transcriptionStreaming },
    );
    useLayoutEffect(() => {
        const box = fit.current;
        if (caret.current === undefined || !box) {
            return;
        }
        box.focus();
        box.setSelectionRange(caret.current, caret.current);
        caret.current = undefined;
    }, [value, fit]);
    const dictate = (method: DictationMethod) => {
        setChoosing(false);
        dictation.start(method);
    };
    const [source, setSource] = useState('');
    const [sourceOpen, setSourceOpen] = useState(false);
    const ready = !!value.trim() || attachments.refs.length > 0;
    const send = async () => {
        if (disabled || sending || attachments.uploading || !ready) {
            return;
        }
        const text = source.trim() ? `From ${source.trim()}:\n\n${value.trim()}` : value.trim();
        if (await onSend(text, attachments.refs)) {
            setSource('');
            setSourceOpen(false);
            attachments.clear();
        }
    };
    return (
        <form
            data-slot="chat-composer"
            data-starter=""
            data-drop-active={attachments.dropActive || undefined}
            className={cn(composerBox, className)}
            {...(disabled || !worded ? {} : attachments.dropProps)}
            onSubmit={(event) => {
                event.preventDefault();
                void send();
            }}
        >
            {notice}
            {worded && <AttachmentTray attachments={attachments} />}
            {worded && (
                <DictationPanel
                    dictation={dictation}
                    choosing={choosing && mode === 'ask'}
                    methods={methods}
                    onCloseChooser={() => setChoosing(false)}
                    onChoose={(method) => {
                        setPicked(method);
                        dictate(method);
                        // Saved for every device; it is only a default if this fails.
                        void api('/preferences', 'PATCH', { dictation: method }).then(
                            () => refresh(),
                            () => {},
                        );
                    }}
                />
            )}
            {worded && sourceOpen && (
                <div
                    data-slot="source-input"
                    className="mt-1 mb-0.5 flex items-center gap-1.5 rounded-[14px] bg-muted py-0.5 pr-1.5 pl-2.5 text-muted-foreground"
                >
                    <Link2 size={15} className="shrink-0" />
                    <Input
                        aria-label={t('chat.composer:source.url')}
                        type="url"
                        value={source}
                        onChange={(event) => setSource(event.target.value)}
                        // oxlint-disable-next-line socio/no-literal-text -- an example address, the same in every language
                        placeholder="https://example.com/page"
                        className="h-auto rounded-none border-0 bg-transparent p-2 leading-[normal] text-foreground shadow-none focus-visible:ring-0 md:text-[10px] dark:bg-transparent"
                    />
                    <ChatIconButton
                        aria-label={t('chat.composer:source.remove')}
                        onClick={() => {
                            setSourceOpen(false);
                            setSource('');
                        }}
                    >
                        <X size={14} />
                    </ChatIconButton>
                </div>
            )}
            <ComposerRow
                tools={
                    worded && (
                        <>
                            <ChatIconButton
                                aria-label={t('chat.composer:source.add')}
                                aria-pressed={sourceOpen}
                                title={t('chat.composer:source.add-hint')}
                                disabled={disabled}
                                onClick={() => setSourceOpen(!sourceOpen)}
                            >
                                <Link2 size={19} />
                            </ChatIconButton>
                            <AttachButton attachments={attachments} disabled={disabled} />
                            {mode && (
                                <DictationButton
                                    dictation={dictation}
                                    disabled={disabled}
                                    onStart={() => (mode === 'ask' ? setChoosing(!choosing) : dictate(mode))}
                                />
                            )}
                        </>
                    )
                }
                text={
                    <Textarea
                        ref={(element) => {
                            fit.current = element;
                            if (typeof boxRef === 'function') {
                                boxRef(element);
                            } else if (boxRef) {
                                boxRef.current = element;
                            }
                        }}
                        id={id}
                        aria-label={label}
                        placeholder={placeholder}
                        rows={1}
                        value={value}
                        maxLength={4000}
                        onChange={(event) => onChange(event.target.value)}
                        onPaste={disabled || !worded ? undefined : attachments.onPaste}
                        onKeyDown={(event) => {
                            if (shouldSubmitComposerOnKeyDown(event)) {
                                event.preventDefault();
                                void send();
                            }
                        }}
                        disabled={disabled}
                        className={composerText}
                    />
                }
                send={
                    <SendButton
                        type="submit"
                        aria-label={sendLabel}
                        title={worded && attachments.uploading ? t('chat.composer:send.waiting-uploads') : undefined}
                        disabled={disabled || sending || attachments.uploading || !ready}
                    >
                        <ArrowUp size={19} />
                    </SendButton>
                }
            />
        </form>
    );
}
