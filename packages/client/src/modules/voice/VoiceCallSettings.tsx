import { Trans, useTranslation } from '@socio/i18n/react';
import type { SetupStatus, State } from '@socio/shared/types';
import {
    TRANSCRIBE_MODEL_MAX,
    TRANSCRIBE_MODEL_PATTERN,
    TRANSCRIBE_URL_MAX,
    normalizeTranscribeUrl,
} from '@socio/shared/voice/transcription';
import {
    DEFAULT_SPEECH_MODEL,
    DEFAULT_SPEECH_VOICE,
    SPEECH_VOICE_MAX,
    SPEECH_VOICE_PATTERN,
    type SpeechKey,
    type VoiceBackend,
    type VoiceCallsView,
} from '@socio/shared/voice/voice-call';

import { onDemand } from '../../i18n/on-demand';
import { SettingsCard, nativeSelect } from '../settings/AccountSettings';
import { AutosaveHeader, SaveError, useAutosave } from '../settings/autosave';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** The backends, in order. */
const BACKENDS: readonly VoiceBackend[] = ['cloud', 'self-hosted'];
/** An example of a speech server's address, not words. */
const SPEECH_URL_EXAMPLE = 'https://voice.example.lan';

/** Which key goes to the speech server, as `voice.settings`'s `calls.key` context. */
const speechKeyContext = (speech: VoiceCallsView['speech']): SpeechKey | 'withheld-host' =>
    speech.key === 'withheld' && speech.keyHost ? 'withheld-host' : speech.key;

/**
 * Settings → General → Calls (CB-265): which backend voice calls use, over
 * `VOICE_BACKEND`, and the speech server self-hosted calls speak with,
 * over `VOICE_SPEECH_*`. It saves as it changes (CB-308): the backend at
 * once, the speech server's fields when they lose focus.
 */
export const VoiceCallsSetting = onDemand(
    ['voice.settings'],
    function VoiceCallsSetting({
        state,
        setup,
        readOnly,
        mutate,
    }: {
        state: State;
        setup: SetupStatus;
        readOnly: boolean;
        mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
    }) {
        const { t } = useTranslation(['voice.settings']);
        const view = state.settings.voiceCalls;
        const chosen = state.settings.voiceBackend ?? null;
        const speech = view?.speech;
        // `custom`: the speech server is set here, over the server's default.
        // Undo of a first change goes back to the default rather than saving it.
        const auto = useAutosave(
            {
                backend: chosen ?? 'default',
                url: speech?.url ?? '',
                model: speech?.model ?? DEFAULT_SPEECH_MODEL,
                voice: speech?.voice ?? DEFAULT_SPEECH_VOICE,
                custom: speech?.source === 'settings',
            },
            ({ backend, url, model, voice, custom }) =>
                mutate('/settings', 'PATCH', {
                    voiceBackend: backend === 'default' ? null : backend,
                    voiceSpeech: custom
                        ? {
                              url: url ? normalizeTranscribeUrl(url) : '',
                              model: model.trim(),
                              voice: voice.trim(),
                          }
                        : null,
                }),
        );
        const busy = auto.status === 'saving';
        const commitSpeech = () => {
            const saved = auto.saved();
            const typed = auto.value.url.trim();
            const url = typed ? (normalizeTranscribeUrl(typed) ?? typed) : '';
            const model = auto.value.model.trim();
            const voice = auto.value.voice.trim();
            const unchanged = url === saved.url && model === saved.model && voice === saved.voice;
            auto.edit({ url, model, voice, custom: unchanged ? saved.custom : true });
            void auto.commit(t('voice.settings:calls.speech-saved'), (value) => {
                if (value.url && !normalizeTranscribeUrl(value.url)) {
                    return t('voice.settings:bad-url');
                }
                if (
                    !value.model ||
                    value.model.length > TRANSCRIBE_MODEL_MAX ||
                    !TRANSCRIBE_MODEL_PATTERN.test(value.model)
                ) {
                    return t('voice.settings:calls.bad-model', { first: DEFAULT_SPEECH_MODEL, second: 'tts-1' });
                }
                if (!value.voice || value.voice.length > SPEECH_VOICE_MAX || !SPEECH_VOICE_PATTERN.test(value.voice)) {
                    return t('voice.settings:calls.bad-voice', {
                        first: DEFAULT_SPEECH_VOICE,
                        second: 'af_heart',
                        third: 'alloy',
                    });
                }
            });
        };
        const inForce = view?.backend ?? 'cloud';
        const status =
            inForce === 'cloud'
                ? t('voice.settings:calls.status', { context: setup.voiceCloud ? 'cloud' : 'cloud-missing' })
                : setup.voice
                  ? t('voice.settings:calls.status', {
                        context: setup.voiceSpeech ? 'self-hosted' : 'self-hosted-device',
                    })
                  : t('voice.settings:calls.status', { context: 'self-hosted-missing' });
        return (
            <SettingsCard>
                <form
                    className="grid gap-4"
                    data-slot="voice-calls"
                    // Enter in a field saves too, like leaving it.
                    onSubmit={(e) => {
                        e.preventDefault();
                        commitSpeech();
                    }}
                >
                    <AutosaveHeader
                        title={t('voice.settings:calls.title')}
                        status={!readOnly ? auto.status : undefined}
                    >
                        <Trans t={t} i18nKey="voice.settings:calls.description" components={{ strong: <strong /> }} />
                    </AutosaveHeader>
                    <div className="grid gap-1.5">
                        <label htmlFor="voice-backend" className="font-medium">
                            {t('voice.settings:calls.backend')}
                        </label>
                        <select
                            id="voice-backend"
                            className={`${nativeSelect} w-fit max-w-full`}
                            disabled={readOnly}
                            value={auto.value.backend}
                            onChange={(event) =>
                                void auto.change({ backend: event.target.value }, t('voice.settings:calls.saved'))
                            }
                        >
                            <option value="default">
                                {chosen
                                    ? t('voice.settings:default-option', { variable: 'VOICE_BACKEND' })
                                    : t('voice.settings:calls.default', { context: inForce })}
                            </option>
                            {BACKENDS.map((option) => (
                                <option key={option} value={option}>
                                    {t(`voice.settings:calls.backends.${option}`)}
                                </option>
                            ))}
                        </select>
                        <p className="text-muted-foreground" data-slot="voice-calls-status">
                            {status}
                        </p>
                    </div>
                    <div className="grid gap-1">
                        <h4 className="font-medium">{t('voice.settings:calls.speech')}</h4>
                        <p className="text-muted-foreground">
                            <Trans
                                t={t}
                                i18nKey="voice.settings:calls.speech-description"
                                values={{ path: '/v1/audio/speech', format: 'response_format: pcm' }}
                                components={{ code: <code /> }}
                            />
                        </p>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-3">
                        <div className="grid gap-1.5">
                            <label htmlFor="speech-url" className="font-medium">
                                {t('voice.settings:base-url')}
                            </label>
                            <Input
                                id="speech-url"
                                type="url"
                                inputMode="url"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={TRANSCRIBE_URL_MAX}
                                placeholder={SPEECH_URL_EXAMPLE}
                                disabled={readOnly}
                                value={auto.value.url}
                                onChange={(event) => auto.edit({ url: event.target.value })}
                                onBlur={commitSpeech}
                            />
                        </div>
                        <div className="grid gap-1.5">
                            <label htmlFor="speech-model" className="font-medium">
                                {t('voice.settings:model')}
                            </label>
                            <Input
                                id="speech-model"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={TRANSCRIBE_MODEL_MAX}
                                placeholder={DEFAULT_SPEECH_MODEL}
                                disabled={readOnly}
                                value={auto.value.model}
                                onChange={(event) => auto.edit({ model: event.target.value })}
                                onBlur={commitSpeech}
                            />
                        </div>
                        <div className="grid gap-1.5">
                            <label htmlFor="speech-voice" className="font-medium">
                                {t('voice.settings:calls.voice')}
                            </label>
                            <Input
                                id="speech-voice"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={SPEECH_VOICE_MAX}
                                placeholder={DEFAULT_SPEECH_VOICE}
                                disabled={readOnly}
                                value={auto.value.voice}
                                onChange={(event) => auto.edit({ voice: event.target.value })}
                                onBlur={commitSpeech}
                            />
                        </div>
                    </div>
                    <p className="text-muted-foreground" data-slot="speech-key">
                        {speech?.source === 'settings'
                            ? t('voice.settings:source', { context: 'settings' })
                            : t('voice.settings:source', { variable: 'VOICE_SPEECH_URL' })}{' '}
                        {speech?.url
                            ? t('voice.settings:calls.key', {
                                  context: speechKeyContext(speech),
                                  host: speech.keyHost ?? '',
                              })
                            : t('voice.settings:calls.no-speech')}
                    </p>
                    <SaveError error={auto.error} />
                    {readOnly ? (
                        <p className="text-muted-foreground">{t('voice.settings:admins-only')}</p>
                    ) : (
                        auto.value.custom && (
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() =>
                                        void auto.change({ custom: false }, t('voice.settings:calls.defaulted'))
                                    }
                                >
                                    {t('voice.settings:use-default')}
                                </Button>
                            </div>
                        )
                    )}
                </form>
            </SettingsCard>
        );
    },
);
