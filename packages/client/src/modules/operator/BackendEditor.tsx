import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import {
    DEFAULT_WIRE_API,
    type BackendInput,
    type EnvironmentContextWindow,
    type InferenceBackendView,
    type WireApi,
} from '@socio/shared/inference';
import { formatNumber } from '@socio/shared/locale';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { groupOf } from '../settings/sections';
import { SettingsLayout } from '../settings/SettingsLayout';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

/** Where the Platform page is, and where the editor goes back to. */
export const PLATFORM_PATH = '/settings/operator';
/** The editor's page for a backend, or for a new one. */
export const backendPath = (id?: string) => `${PLATFORM_PATH}/backends/${id ? encodeURIComponent(id) : 'new'}`;

/** What a model's context is taken to be when its backend doesn't say. */
const DEFAULT_CONTEXT_WINDOW = 32_768;
/** The fields' examples: an address, a model id and options, the same in every language. */
const BASE_URL_EXAMPLE = 'http://localhost:8000/v1';
const MODEL_EXAMPLE = 'qwen38-flash';
const OPTIONS_EXAMPLE = '{"chat_template_kwargs":{"enable_thinking":false}}';

/** A backend's saved settings, as the form edits them. */
export const inputOf = (backend: InferenceBackendView): BackendInput => ({
    label: backend.label,
    baseUrl: backend.config.baseUrl,
    model: backend.config.model,
    acceptsImages: backend.capabilities.acceptsImages,
    maxImages: backend.capabilities.maxImages ?? null,
    maxCompletionTokens: backend.capabilities.maxCompletionTokens ?? null,
    contextWindow: backend.capabilities.contextWindow ?? null,
    titleModelOptions: backend.config.titleModelOptions ?? null,
    // The explicit choice only: a backend without one keeps following the
    // deployment's default (OPENAI_WIRE_API).
    wireApi: backend.config.wireApi ?? null,
});

/** A native select's look, as the Updates card's. 16 px below md, so iOS doesn't zoom in on focus (CB-96). */
const SELECT =
    'h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-base shadow-xs md:text-sm dark:bg-input/30';

const optionalNumber = (value: string) => (value.trim() ? Number(value.trim()) : null);

/**
 * Adds or edits an OpenAI-compatible backend, on a page of its own
 * (`/settings/operator/backends/:id`, or `new`): a dialog's fixed height
 * left the lower fields under an iPhone's keyboard. The key field is
 * write-only. Saving or canceling goes back to the Platform page.
 */
export function BackendEditor({
    backend,
    environmentWindow,
}: {
    /** The backend to edit; none adds one. */
    backend?: InferenceBackendView;
    /** The server's MODEL_CONTEXT_WINDOW and the backend it describes (socio-136). */
    environmentWindow?: EnvironmentContextWindow;
}) {
    const { t } = useTranslation(['operator.backend']);
    const message = useErrorText(['inference']);
    const navigate = useNavigate();
    const initial = backend && inputOf(backend);
    const [label, setLabel] = useState(initial?.label ?? '');
    const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
    const [model, setModel] = useState(initial?.model ?? '');
    const [apiKey, setApiKey] = useState('');
    const [removeKey, setRemoveKey] = useState(false);
    const [images, setImages] = useState(!!initial?.acceptsImages);
    const [maxImages, setMaxImages] = useState(initial?.maxImages ? String(initial.maxImages) : '');
    const [maxTokens, setMaxTokens] = useState(initial?.maxCompletionTokens ? String(initial.maxCompletionTokens) : '');
    const [contextWindow, setContextWindow] = useState(initial?.contextWindow ? String(initial.contextWindow) : '');
    // What a blank window comes to (socio-136): the server's MODEL_CONTEXT_WINDOW
    // when this backend is the model it describes, else the default.
    const fromEnvironment =
        !!environmentWindow && environmentWindow.baseUrl === baseUrl.trim() && environmentWindow.model === model.trim();
    const blankWindow = {
        tokens: fromEnvironment ? environmentWindow.tokens : DEFAULT_CONTEXT_WINDOW,
        fromEnvironment,
    };
    const [titleOptions, setTitleOptions] = useState(
        initial?.titleModelOptions ? JSON.stringify(initial.titleModelOptions) : '',
    );
    // What turns use now: the backend's own choice, else the deployment's default.
    const shownWireApi = backend?.wireApi ?? DEFAULT_WIRE_API;
    const [wireApi, setWireApi] = useState<WireApi>(shownWireApi);
    const [saving, setSaving] = useState(false);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        let options: Record<string, unknown> | null = null;
        if (titleOptions.trim()) {
            try {
                options = JSON.parse(titleOptions);
                if (!options || typeof options !== 'object' || Array.isArray(options)) {
                    throw new Error();
                }
            } catch {
                toast.error(t('operator.backend:json-error'));
                return;
            }
        }
        const body: BackendInput = {
            label: label.trim(),
            baseUrl: baseUrl.trim(),
            model: model.trim(),
            acceptsImages: images,
            maxImages: images ? optionalNumber(maxImages) : null,
            maxCompletionTokens: optionalNumber(maxTokens),
            contextWindow: optionalNumber(contextWindow),
            titleModelOptions: options,
            // A new backend keeps what the form shows; an existing one without a
            // choice of its own stays without one unless the operator changed it.
            wireApi: !backend || backend.config.wireApi || wireApi !== shownWireApi ? wireApi : null,
            ...(removeKey ? { apiKey: null } : apiKey.trim() ? { apiKey } : {}),
        };
        setSaving(true);
        try {
            if (backend) {
                await api(`/inference/backends/${backend.id}`, 'PUT', {
                    ...body,
                    enabled: backend.enabled,
                });
            } else {
                await api('/inference/backends', 'POST', body);
            }
            toast.success(backend ? t('operator.backend:saved') : t('operator.backend:added'));
            void navigate(PLATFORM_PATH);
        } catch (e) {
            toast.error(message(e, t('operator.backend:save-failed')));
        } finally {
            setSaving(false);
        }
    };
    const field = 'grid gap-1.5 text-sm';
    const hint = 'text-xs text-muted-foreground';
    return (
        <SettingsLayout group={groupOf('operator')}>
            <Card className="max-w-xl">
                <CardHeader>
                    <CardTitle>
                        {backend
                            ? t('operator.backend:title-edit', { label: backend.label })
                            : t('operator.backend:title-new')}
                    </CardTitle>
                    <CardDescription>{t('operator.backend:description')}</CardDescription>
                </CardHeader>
                <CardContent>
                    <form className="grid gap-4" onSubmit={submit}>
                        <label className={field}>
                            {t('operator.backend:name')}
                            <Input
                                required
                                maxLength={80}
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder={t('operator.backend:name-placeholder')}
                            />
                        </label>
                        <label className={field}>
                            {t('operator.backend:base-url')}
                            <Input
                                required
                                type="url"
                                value={baseUrl}
                                onChange={(e) => setBaseUrl(e.target.value)}
                                placeholder={BASE_URL_EXAMPLE}
                            />
                        </label>
                        <label className={field}>
                            {t('operator.backend:model')}
                            <Input
                                required
                                maxLength={200}
                                value={model}
                                onChange={(e) => setModel(e.target.value)}
                                placeholder={MODEL_EXAMPLE}
                            />
                        </label>
                        <label className={field}>
                            {t('operator.backend:wire-api')}
                            <select
                                data-slot="native-select"
                                className={SELECT}
                                value={wireApi}
                                onChange={(e) => setWireApi(e.target.value as WireApi)}
                            >
                                <option value="responses">{t('operator.backend:wire-api-responses')}</option>
                                <option value="chat">{t('operator.backend:wire-api-chat')}</option>
                            </select>
                            <span className={hint}>{t('operator.backend:wire-api-hint')}</span>
                        </label>
                        <label className={field}>
                            {t('operator.backend:api-key')}
                            <Input
                                type="password"
                                autoComplete="off"
                                value={apiKey}
                                disabled={removeKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                placeholder={
                                    backend?.hasApiKey
                                        ? t('operator.backend:key-stored')
                                        : t('operator.backend:key-optional')
                                }
                            />
                        </label>
                        {backend?.hasApiKey && (
                            <label className="flex items-center gap-2 text-sm">
                                <Switch checked={removeKey} onCheckedChange={setRemoveKey} />
                                {t('operator.backend:remove-key')}
                            </label>
                        )}
                        <label className="flex items-center gap-2 text-sm">
                            <Switch checked={images} onCheckedChange={setImages} />
                            {t('operator.backend:images')}
                        </label>
                        {/* Only with images: a field that can't be used isn't shown. */}
                        {images && (
                            <label className={field}>
                                {t('operator.backend:max-images')}
                                <Input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={32}
                                    value={maxImages}
                                    onChange={(e) => setMaxImages(e.target.value)}
                                    placeholder={formatNumber(4)}
                                />
                            </label>
                        )}
                        <label className={field}>
                            {t('operator.backend:max-tokens')}
                            <Input
                                type="number"
                                inputMode="numeric"
                                min={1}
                                value={maxTokens}
                                onChange={(e) => setMaxTokens(e.target.value)}
                                placeholder={formatNumber(2200)}
                            />
                        </label>
                        <label className={field}>
                            {t('operator.backend:context')}
                            <Input
                                type="number"
                                inputMode="numeric"
                                min={1024}
                                value={contextWindow}
                                onChange={(e) => setContextWindow(e.target.value)}
                                placeholder={t('operator.backend:context-placeholder', {
                                    tokens: blankWindow.tokens,
                                    context: blankWindow.fromEnvironment ? 'environment' : undefined,
                                })}
                            />
                            <span className={hint}>
                                {t('operator.backend:context-hint', {
                                    tokens: blankWindow.tokens,
                                    context: contextWindow.trim()
                                        ? undefined
                                        : blankWindow.fromEnvironment
                                          ? 'environment'
                                          : 'default',
                                })}
                            </span>
                        </label>
                        <label className={field}>
                            {t('operator.backend:title-options')}
                            <Textarea
                                rows={2}
                                value={titleOptions}
                                onChange={(e) => setTitleOptions(e.target.value)}
                                placeholder={OPTIONS_EXAMPLE}
                            />
                        </label>
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="outline" asChild>
                                <Link to={PLATFORM_PATH}>{t('operator.backend:cancel')}</Link>
                            </Button>
                            <Button type="submit" disabled={saving}>
                                {saving
                                    ? t('operator.backend:saving')
                                    : backend
                                      ? t('operator.backend:save')
                                      : t('operator.backend:add')}
                            </Button>
                        </div>
                    </form>
                </CardContent>
            </Card>
        </SettingsLayout>
    );
}
