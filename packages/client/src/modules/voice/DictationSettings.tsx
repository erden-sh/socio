import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { compareText, languageName } from '@socio/shared/locale';
import type { State } from '@socio/shared/types';
import {
    DICTATION_METHODS,
    availableDictation,
    type DictationAllowed,
    type DictationMethod,
} from '@socio/shared/voice/dictation';
import {
    DICTATION_LANGUAGE_OPTIONS,
    dictationLanguageHint,
    type DictationLanguage,
} from '@socio/shared/voice/dictation-languages';
import {
    DEFAULT_TRANSCRIBE_MODEL,
    OPENAI_TRANSCRIBE_URL,
    TRANSCRIBE_KEY_MAX,
    TRANSCRIBE_KEY_PATTERN,
    TRANSCRIBE_MODEL_MAX,
    TRANSCRIBE_MODEL_PATTERN,
    TRANSCRIBE_URL_MAX,
    isOpenAiTranscribeUrl,
    normalizeTranscribeUrl,
    type TranscriptionKey,
    type TranscriptionStreaming,
    type TranscriptionView,
} from '@socio/shared/voice/transcription';

import { onDemand } from '../../i18n/on-demand';
import { useShell } from '../../shell/shell-context';
import { SettingsCard, nativeSelect } from '../settings/AccountSettings';
import { AutosaveHeader, SaveError, useAutosave } from '../settings/autosave';

import { deviceDictationSupported, serverDictationSupported } from './use-dictation';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Settings → Account → Profile → Dictation (CB-101): how the composer's mic
 * turns speech into text for this person, on every device. Saved at once.
 * Below the fold, its words load on demand (`voice.dictation`).
 */
export const DictationPreference = onDemand(['voice.dictation'], function DictationPreference() {
    const { t } = useTranslation(['voice.dictation']);
    const { workspace, state, mutate } = useShell();
    const [browser, setBrowser] = useState<{
        device: boolean;
        server: boolean;
    }>();
    useEffect(
        () =>
            setBrowser({
                device: deviceDictationSupported(),
                server: serverDictationSupported(),
            }),
        [],
    );
    const allowed = state.settings.dictationMethods ?? 'both';
    const server = !!workspace.setup.transcription;
    const saved = workspace.preferences?.dictation ?? null;
    const [value, setValue] = useState<DictationMethod | null>(saved);
    useEffect(() => setValue(saved), [saved]);
    const here = availableDictation({
        device: !!browser?.device,
        server: !!browser?.server && server,
        allowed,
    });
    const why = (method: DictationMethod) =>
        allowed !== 'both' && allowed !== method
            ? t('voice.dictation:why.admin')
            : method === 'server' && !server
              ? t('voice.dictation:why.no-server')
              : browser && !browser[method]
                ? t('voice.dictation:why.browser')
                : '';
    const save = async (next: DictationMethod | null) => {
        const previous = value;
        setValue(next);
        if (await mutate('/preferences', 'PATCH', { dictation: next })) {
            toast.success(t('voice.dictation:saved'));
        } else {
            setValue(previous);
        }
    };
    return (
        <SettingsCard>
            <fieldset className="grid gap-3" data-slot="dictation-preference">
                <legend className="mb-1 font-medium">{t('voice.dictation:title')}</legend>
                <p className="text-muted-foreground">{t('voice.dictation:description')}</p>
                <label className="flex items-start gap-2">
                    <input
                        type="radio"
                        name="dictation"
                        data-slot="radio"
                        className="mt-1"
                        checked={value === null}
                        onChange={() => void save(null)}
                    />
                    <span>
                        <span className="font-medium">{t('voice.dictation:ask.label')}</span>
                        <span className="block text-muted-foreground">{t('voice.dictation:ask.note')}</span>
                    </span>
                </label>
                {DICTATION_METHODS.map((method) => (
                    <label key={method} className="flex items-start gap-2">
                        <input
                            type="radio"
                            name="dictation"
                            data-slot="radio"
                            className="mt-1"
                            checked={value === method}
                            onChange={() => void save(method)}
                        />
                        <span>
                            <span className="font-medium">{t(`voice.dictation:methods.${method}.label`)}</span>
                            <span className="block text-muted-foreground">
                                {t(`voice.dictation:methods.${method}.note`)}
                                {why(method) && ` ${why(method)}`}
                            </span>
                        </span>
                    </label>
                ))}
                {browser && !here.length && <p className="text-muted-foreground">{t('voice.dictation:unavailable')}</p>}
            </fieldset>
            <DictationLanguageSetting />
        </SettingsCard>
    );
});

/**
 * A dictation language's name in the page's language (Intl), or its
 * English name where Intl has none for the code.
 */
const dictationLanguageName = (code: DictationLanguage) => {
    const name = languageName(code);
    return name === code ? (DICTATION_LANGUAGE_OPTIONS.find((option) => option.code === code)?.name ?? code) : name;
};

/**
 * Settings → Account → Profile → Dictation language (CB-221): the hint
 * the transcription server gets with this person's recordings, live text
 * and self-hosted calls. Auto sends none. Saved at once.
 */
export function DictationLanguageSetting() {
    const { t } = useTranslation(['voice.dictation']);
    const { workspace, mutate } = useShell();
    const saved = dictationLanguageHint(workspace.preferences?.dictationLanguage);
    const [value, setValue] = useState<DictationLanguage | undefined>(saved);
    useEffect(() => setValue(saved), [saved]);
    const save = async (next: DictationLanguage | undefined) => {
        const previous = value;
        setValue(next);
        if (await mutate('/preferences', 'PATCH', { dictationLanguage: next ?? null })) {
            toast.success(
                next
                    ? t('voice.dictation:language.saved', { language: dictationLanguageName(next) })
                    : t('voice.dictation:language.saved', { context: 'auto' }),
            );
        } else {
            setValue(previous);
        }
    };
    const options = DICTATION_LANGUAGE_OPTIONS.map(({ code }) => ({ code, name: dictationLanguageName(code) })).sort(
        (a, b) => compareText(a.name, b.name),
    );
    return (
        <section className="mt-4 grid gap-1.5 border-t pt-4" data-slot="dictation-language">
            <label htmlFor="dictation-language" className="font-medium">
                {t('voice.dictation:language.title')}
            </label>
            <p id="dictation-language-help" className="text-muted-foreground">
                {t('voice.dictation:language.help')}
            </p>
            <select
                id="dictation-language"
                data-slot="native-select"
                aria-describedby="dictation-language-help"
                className={`${nativeSelect} w-full sm:w-64`}
                value={value ?? 'auto'}
                onChange={(event) => {
                    const next = dictationLanguageHint(event.target.value);
                    void save(next);
                }}
            >
                <option value="auto">{t('voice.dictation:language.auto')}</option>
                {options.map(({ code, name }) => (
                    <option key={code} value={code}>
                        {name}
                    </option>
                ))}
            </select>
        </section>
    );
}

/**
 * Settings → Workspace → General → Dictation: which ways the composer
 * offers everyone, over `DICTATION_METHODS` in the environment. Like
 * Transcription and Calls below it, far down the page, its words load on
 * demand (`voice.settings`).
 */
export const DictationAllowedSetting = onDemand(
    ['voice.settings'],
    function DictationAllowedSetting({
        state,
        readOnly,
        mutate,
    }: {
        state: State;
        readOnly: boolean;
        mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
    }) {
        const { t } = useTranslation(['voice.settings']);
        const [value, setValue] = useState<DictationAllowed>(state.settings.dictationMethods ?? 'both');
        return (
            <SettingsCard>
                <section className="grid gap-2" data-slot="dictation-allowed">
                    <label htmlFor="dictation-allowed" className="font-medium">
                        {t('voice.settings:dictation.title')}
                    </label>
                    <p className="text-muted-foreground">{t('voice.settings:dictation.description')}</p>
                    <select
                        id="dictation-allowed"
                        className={`${nativeSelect} w-fit`}
                        disabled={readOnly}
                        value={value}
                        onChange={async (event) => {
                            const next = event.target.value as DictationAllowed;
                            const previous = value;
                            setValue(next);
                            if (await mutate('/settings', 'PATCH', { dictationMethods: next })) {
                                toast.success(t('voice.settings:dictation.saved'));
                            } else {
                                setValue(previous);
                            }
                        }}
                    >
                        <option value="both">{t('voice.settings:dictation.both')}</option>
                        <option value="device">{t('voice.settings:dictation.device')}</option>
                        <option value="server">{t('voice.settings:dictation.server')}</option>
                    </select>
                    {readOnly && <p className="text-muted-foreground">{t('voice.settings:admins-only')}</p>}
                </section>
            </SettingsCard>
        );
    },
);

/**
 * Which key goes to the transcription server, as `voice.settings`'s
 * `transcription.key` context: with the environment's URL, an insecure
 * key's fix is in the environment (CB-204); with a URL saved here, the
 * environment's key may apply at its origin.
 */
const keyContext = (key: TranscriptionKey, view: Partial<TranscriptionView>) =>
    key === 'withheld' && view.keyHost
        ? 'withheld-host'
        : key === 'insecure' && view.source === 'env'
          ? 'insecure-env'
          : key === 'insecure' && view.insecureKey === 'transcribe'
            ? 'insecure-mixed'
            : key;

/**
 * Settings → Workspace → General → Transcription (CB-101): where "On our
 * server" dictation sends recordings, over `VOICE_TRANSCRIBE_URL` and
 * `VOICE_TRANSCRIBE_MODEL`. Any OpenAI-compatible speech-to-text server.
 * An admin may set its key here too (CB-204): write-only, so this shows
 * only whether one is set and which key is sent, never a key.
 *
 * It saves as it changes (CB-308): the URL and model when their field
 * loses focus, and only a real, valid change, since a new URL clears the
 * saved key (the toast says so, and offers no Undo, which couldn't bring
 * the key back). A key saves on Enter or when its field loses focus, and
 * only when one was typed; it isn't shown again, in the field or a toast.
 */
export const TranscriptionSetting = onDemand(
    ['voice.settings'],
    function TranscriptionSetting({
        state,
        available,
        readOnly,
        mutate,
    }: {
        state: State;
        /** `workspace.setup.transcription`. */
        available: boolean;
        readOnly: boolean;
        mutate: (path: string, method: string, body?: unknown) => Promise<boolean>;
    }) {
        const { t } = useTranslation(['voice.settings']);
        const current = state.settings.transcription;
        // `custom`: set here, over the server's default. Undo of a first change
        // goes back to the default rather than saving it here.
        const auto = useAutosave(
            {
                url: current?.url ?? '',
                model: current?.model ?? '',
                custom: current?.source === 'settings',
            },
            ({ url, model, custom }) =>
                mutate('/settings', 'PATCH', {
                    transcription: custom ? { url: normalizeTranscribeUrl(url), model: model.trim() } : null,
                }),
        );
        const busy = auto.status === 'saving';
        /** The new key being typed; undefined when not replacing it. */
        const [secret, setSecret] = useState<string>();
        const keySaved = !!current?.keySaved;
        const typedUrl = (url: string) => normalizeTranscribeUrl(url) ?? url.trim();
        /** The URL field differs from the URL saved, even half typed. */
        const urlEdited = typedUrl(auto.value.url) !== auto.saved().url;
        /** And leaving the field would save it: a usable URL. */
        const urlChanging = urlEdited && !!normalizeTranscribeUrl(auto.value.url);
        const commitServer = () => {
            const saved = auto.saved();
            const url = typedUrl(auto.value.url);
            const model = auto.value.model.trim();
            const unchanged = url === saved.url && model === saved.model;
            auto.edit({ url, model, custom: unchanged ? saved.custom : true });
            // The key goes with a new URL: said, and not undone.
            const clearsKey = (next: { url: string }, previous: { url: string }) =>
                keySaved && next.url !== previous.url;
            void auto.commit(
                (next, previous) =>
                    next.url === previous.url
                        ? t('voice.settings:transcription.saved', { context: 'model' })
                        : t('voice.settings:transcription.saved', {
                              context: clearsKey(next, previous) ? 'url-key-cleared' : 'url',
                          }),
                (value) => {
                    if (!normalizeTranscribeUrl(value.url)) {
                        return t('voice.settings:bad-url');
                    }
                    if (
                        !value.model ||
                        value.model.length > TRANSCRIBE_MODEL_MAX ||
                        !TRANSCRIBE_MODEL_PATTERN.test(value.model)
                    ) {
                        return t('voice.settings:transcription.bad-model', { example: 'whisper-1' });
                    }
                },
                (next, previous) => !clearsKey(next, previous),
            );
        };
        /** Enter or leaving the key field: saves a key that was typed. */
        const saveKey = (field: HTMLInputElement) => {
            const key = field.value.trim();
            if (!key) {
                // Nothing typed: the field goes away, nothing is saved.
                setSecret(undefined);
                return;
            }
            // A key is only for the saved URL.
            if (urlEdited) {
                auto.setError(t('voice.settings:transcription.secret.url-first'));
                return;
            }
            if (key.length > TRANSCRIBE_KEY_MAX || !TRANSCRIBE_KEY_PATTERN.test(key)) {
                auto.setError(t('voice.settings:transcription.secret.bad-key'));
                return;
            }
            // The field empties at once, so a second Enter or blur saves nothing,
            // and goes away: the key isn't shown again.
            field.value = '';
            setSecret(undefined);
            // The URL saved (or being saved): the server refuses the key if
            // another is in force by then.
            const url = auto.saved().url;
            void auto.perform(
                () => mutate('/settings', 'PATCH', { transcriptionKey: { key, url } }),
                t('voice.settings:transcription.secret.saved'),
            );
        };
        return (
            <SettingsCard>
                <form
                    className="grid gap-4"
                    data-slot="transcription"
                    // Enter in the URL or model saves too, like leaving the field.
                    onSubmit={(e) => {
                        e.preventDefault();
                        commitServer();
                    }}
                >
                    <AutosaveHeader
                        title={t('voice.settings:transcription.title')}
                        status={!readOnly ? auto.status : undefined}
                    >
                        <Trans
                            t={t}
                            i18nKey="voice.settings:transcription.description"
                            values={{ path: '/v1/audio/transcriptions' }}
                            components={{ code: <code /> }}
                        />
                    </AutosaveHeader>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <div className="grid gap-1.5">
                            <label htmlFor="transcription-url" className="font-medium">
                                {t('voice.settings:base-url')}
                            </label>
                            <Input
                                id="transcription-url"
                                type="url"
                                inputMode="url"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={TRANSCRIBE_URL_MAX}
                                placeholder={OPENAI_TRANSCRIBE_URL}
                                disabled={readOnly}
                                value={auto.value.url}
                                onChange={(event) => auto.edit({ url: event.target.value })}
                                onBlur={commitServer}
                            />
                        </div>
                        <div className="grid gap-1.5">
                            <label htmlFor="transcription-model" className="font-medium">
                                {t('voice.settings:model')}
                            </label>
                            <Input
                                id="transcription-model"
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={TRANSCRIBE_MODEL_MAX}
                                placeholder={DEFAULT_TRANSCRIBE_MODEL}
                                disabled={readOnly}
                                value={auto.value.model}
                                onChange={(event) => auto.edit({ model: event.target.value })}
                                onBlur={commitServer}
                            />
                        </div>
                    </div>
                    <p className="text-muted-foreground" data-slot="transcription-key">
                        {current?.source === 'settings'
                            ? t('voice.settings:source', { context: 'settings' })
                            : t('voice.settings:source', { variable: 'VOICE_TRANSCRIBE_URL' })}{' '}
                        {current?.key &&
                            t('voice.settings:transcription.key', {
                                context: keyContext(current.key, current),
                                host: current.keyHost ?? '',
                            })}
                        {!available &&
                            current?.key !== 'insecure' &&
                            current?.key !== 'unreadable' &&
                            ` ${t('voice.settings:transcription.unavailable', { context: current?.url ? 'openai' : undefined })}`}
                    </p>
                    <div className="grid gap-1.5" data-slot="transcription-secret">
                        <label htmlFor="transcription-secret" className="font-medium">
                            {t('voice.settings:transcription.secret.title')}
                        </label>
                        <p className="text-muted-foreground">
                            {t('voice.settings:transcription.secret.state', { context: keySaved ? 'set' : undefined })}{' '}
                            {t('voice.settings:transcription.secret.how')}
                            {keySaved && urlChanging && ` ${t('voice.settings:transcription.secret.url-clears')}`}
                        </p>
                        {!readOnly &&
                            (secret !== undefined ? (
                                <div className="grid gap-1.5">
                                    <Input
                                        id="transcription-secret"
                                        type="password"
                                        autoComplete="off"
                                        data-1p-ignore
                                        data-lpignore="true"
                                        data-bwignore
                                        spellCheck={false}
                                        maxLength={TRANSCRIBE_KEY_MAX}
                                        className="w-full sm:w-80"
                                        placeholder={t('voice.settings:transcription.secret.placeholder')}
                                        // Opened by Replace key or Set a key, for typing at once.
                                        autoFocus
                                        value={secret}
                                        onChange={(event) => setSecret(event.target.value)}
                                        onBlur={(event) => saveKey(event.currentTarget)}
                                        onKeyDown={(event) => {
                                            if (event.key === 'Escape') {
                                                event.preventDefault();
                                                // Emptied first: a blur as the field goes saves nothing.
                                                event.currentTarget.value = '';
                                                setSecret(undefined);
                                                return;
                                            }
                                            if (event.key !== 'Enter') {
                                                return;
                                            }
                                            event.preventDefault();
                                            saveKey(event.currentTarget);
                                        }}
                                    />
                                    <p className="text-muted-foreground">
                                        {urlEdited
                                            ? t('voice.settings:transcription.secret.url-first')
                                            : t('voice.settings:transcription.secret.hint')}
                                    </p>
                                </div>
                            ) : (
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => setSecret('')}
                                    >
                                        {keySaved
                                            ? t('voice.settings:transcription.secret.replace')
                                            : t('voice.settings:transcription.secret.set')}
                                    </Button>
                                    {keySaved && (
                                        <Button
                                            type="button"
                                            variant="outline"
                                            disabled={busy}
                                            onClick={() =>
                                                void auto.perform(
                                                    () =>
                                                        mutate('/settings', 'PATCH', {
                                                            transcriptionKey: null,
                                                        }),
                                                    t('voice.settings:transcription.secret.cleared'),
                                                )
                                            }
                                        >
                                            {t('voice.settings:transcription.secret.clear')}
                                        </Button>
                                    )}
                                </div>
                            ))}
                    </div>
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
                                        void auto.change(
                                            { custom: false },
                                            t('voice.settings:transcription.defaulted', {
                                                context: keySaved ? 'key-cleared' : undefined,
                                            }),
                                            !keySaved,
                                        )
                                    }
                                >
                                    {t('voice.settings:use-default')}
                                </Button>
                            </div>
                        )
                    )}
                    {/* Saved at once, apart from the URL and model above. */}
                    <LiveTextSetting
                        current={current}
                        chosen={state.settings.transcriptionStreaming ?? null}
                        readOnly={readOnly}
                        busy={busy}
                        onChange={async (next) => {
                            let saved = false;
                            await auto.perform(async () => {
                                saved = await mutate('/settings', 'PATCH', {
                                    transcriptionStreaming: next,
                                });
                                return saved;
                            }, t('voice.settings:live.saved'));
                            return saved;
                        }}
                    />
                </form>
            </SettingsCard>
        );
    },
);

/** Live text's choices, in order. */
const LIVE_TEXT: readonly TranscriptionStreaming[] = ['auto', 'on', 'off'];

/**
 * Transcription's live text (CB-222), over `VOICE_TRANSCRIBE_STREAMING`:
 * saved at once, like the ways to dictate.
 */
function LiveTextSetting({
    current,
    chosen,
    readOnly,
    busy,
    onChange,
}: {
    current: State['settings']['transcription'];
    /** An admin's choice; null: the server's default. */
    chosen: TranscriptionStreaming | null;
    readOnly: boolean;
    busy: boolean;
    /** null goes back to the server's default. */
    onChange: (next: TranscriptionStreaming | null) => Promise<boolean>;
}) {
    const { t } = useTranslation(['voice.settings']);
    const saved = chosen ?? 'default';
    const [value, setValue] = useState<string>(saved);
    useEffect(() => setValue(saved), [saved]);
    const inForce = current?.streaming ?? 'auto';
    const why =
        inForce === 'off' || current?.realtime !== false || !current?.url
            ? ''
            : ` ${t('voice.settings:live.not-here', { context: isOpenAiTranscribeUrl(current.url) ? 'openai' : undefined })}`;
    return (
        <div className="grid gap-1.5" data-slot="transcription-streaming">
            <label htmlFor="transcription-streaming" className="font-medium">
                {t('voice.settings:live.title')}
            </label>
            <p className="text-muted-foreground">
                <Trans
                    t={t}
                    i18nKey="voice.settings:live.description"
                    values={{ path: '/v1/realtime' }}
                    components={{ code: <code /> }}
                />
                {why}
            </p>
            <select
                id="transcription-streaming"
                className={`${nativeSelect} w-fit`}
                disabled={readOnly || busy}
                value={value}
                onChange={async (event) => {
                    const next = event.target.value;
                    setValue(next);
                    const choice = next === 'default' ? null : (next as TranscriptionStreaming);
                    if (!(await onChange(choice))) {
                        setValue(saved);
                    }
                }}
            >
                <option value="default">
                    {chosen
                        ? t('voice.settings:default-option', { variable: 'VOICE_TRANSCRIBE_STREAMING' })
                        : t('voice.settings:live.default', { context: inForce })}
                </option>
                {LIVE_TEXT.map((option) => (
                    <option key={option} value={option}>
                        {t(`voice.settings:live.options.${option}`)}
                    </option>
                ))}
            </select>
        </div>
    );
}
