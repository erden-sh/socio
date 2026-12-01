import { useEffect, useState } from 'react';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    CODING_RETENTION_DAYS,
    type CodingSandboxSettingsInput,
    type CodingSandboxSettingsView,
} from '@socio/shared/coding/coding-sessions';

import { useErrorText } from '../../i18n/error-text';
import { useOnDemand } from '../../i18n/on-demand';
import { api } from '../../lib/api';
import { SettingsCard } from '../settings/AccountSettings';
import { AutosaveHeader, SaveError, useAutosave } from '../settings/autosave';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/**
 * Settings → Coding → Sandboxes (CB-239), for admins: the package
 * registries a coding sandbox may read (download only, over
 * `CODING_EGRESS_ALLOW`) and how long an unused workspace is kept (over
 * `CODING_WORKSPACE_RETENTION_DAYS`). Each shows the server's default and
 * can go back to it. The server answers 404 while the flag
 * `coding-sessions` is off for the admin; then nothing shows.
 */

const lines = (registries: string) => registries.split(' ').join('\n');

export function CodingSandboxSection() {
    // Its words load on demand (below the fold), while its own request runs.
    const ready = useOnDemand(['coding.sandbox']);
    const [view, setView] = useState<CodingSandboxSettingsView>();
    useEffect(() => {
        const controller = new AbortController();
        api<CodingSandboxSettingsView>('/gateway/sandbox', 'GET', undefined, controller.signal)
            // Only a settings answer: anything else shows nothing.
            .then((next) => {
                if (typeof next?.registries === 'string') {
                    setView(next);
                }
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, []);
    if (!view || !ready) {
        return null;
    }
    return (
        <SettingsCard>
            <section className="grid gap-4" data-slot="coding-sandbox">
                {/* Saved values come in through the props (useAutosave follows them). */}
                <SandboxForm view={view} onChange={setView} />
            </section>
        </SettingsCard>
    );
}

/** One `name=host` a line, as the field shows them. */
const normalLines = (text: string) => text.split(/\s+/).filter(Boolean).join('\n');

/**
 * Saved as they change (CB-308), each field when it loses focus.
 * `registriesSet` and `daysSet`: saved here, over the server's default;
 * Undo of a first change goes back to the default rather than saving it.
 */
function SandboxForm({
    view,
    onChange,
}: {
    view: CodingSandboxSettingsView;
    onChange: (view: CodingSandboxSettingsView) => void;
}) {
    const { t } = useTranslation(['coding.sandbox']);
    const message = useErrorText(['coding', 'github']);
    const auto = useAutosave(
        {
            registries: lines(view.registries),
            registriesSet: view.registriesSaved,
            days: String(view.retentionDays),
            daysSet: view.retentionDaysSaved,
        },
        async (values) => {
            const input: CodingSandboxSettingsInput = {
                registries: values.registriesSet ? values.registries.split(/\s+/).filter(Boolean).join(' ') : null,
                retentionDays: values.daysSet ? Number(values.days) : null,
            };
            try {
                onChange(await api<CodingSandboxSettingsView>('/gateway/sandbox', 'PUT', input));
            } catch (problem) {
                throw new Error(message(problem, t('coding.sandbox:save-failed')));
            }
        },
    );
    const busy = auto.status === 'saving';
    const commit = () => {
        const saved = auto.saved();
        const registries = normalLines(auto.value.registries);
        const days = auto.value.days.trim();
        auto.edit({
            registries,
            registriesSet: registries === saved.registries ? saved.registriesSet : true,
            days,
            daysSet: days === saved.days ? saved.daysSet : true,
        });
        void auto.commit(
            (next, previous) =>
                next.days !== previous.days
                    ? t('coding.sandbox:retention-saved')
                    : t('coding.sandbox:registries-saved'),
            (value) => {
                const days = Number(value.days || NaN);
                const { min, max } = CODING_RETENTION_DAYS;
                if (!Number.isInteger(days) || days < min || days > max) {
                    return t('coding.sandbox:invalid-days', { min, max });
                }
            },
        );
    };
    return (
        <form
            className="grid gap-4"
            noValidate
            // Enter in the days saves too, like leaving the field.
            onSubmit={(event) => {
                event.preventDefault();
                commit();
            }}
        >
            <AutosaveHeader title={t('coding.sandbox:title')} status={auto.status}>
                {t('coding.sandbox:description')}
            </AutosaveHeader>
            <div className="grid gap-1.5">
                <label htmlFor="coding-registries" className="font-medium">
                    {t('coding.sandbox:registries')}
                </label>
                <Textarea
                    id="coding-registries"
                    rows={4}
                    spellCheck={false}
                    autoComplete="off"
                    className="font-mono"
                    aria-describedby="coding-registries-help"
                    value={auto.value.registries}
                    onChange={(event) => auto.edit({ registries: event.target.value })}
                    onBlur={commit}
                />
                <span id="coding-registries-help" className="text-xs text-muted-foreground">
                    <Trans
                        t={t}
                        i18nKey="coding.sandbox:registries-help"
                        context={view.registriesSaved ? undefined : 'in-use'}
                        values={{ value: view.registriesDefault }}
                        components={{
                            code: <code />,
                            value: <span className="font-mono [overflow-wrap:anywhere]" />,
                        }}
                    />
                </span>
                {view.registriesSaved && (
                    <div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                                void auto.change({ registriesSet: false }, t('coding.sandbox:registries-reset'))
                            }
                        >
                            {t('coding.sandbox:use-default')}
                        </Button>
                    </div>
                )}
            </div>
            <div className="grid gap-1.5">
                <label htmlFor="coding-retention" className="font-medium">
                    {t('coding.sandbox:retention')}
                </label>
                <Input
                    id="coding-retention"
                    type="number"
                    inputMode="numeric"
                    min={CODING_RETENTION_DAYS.min}
                    max={CODING_RETENTION_DAYS.max}
                    className="max-w-40"
                    aria-describedby="coding-retention-help"
                    value={auto.value.days}
                    onChange={(event) => auto.edit({ days: event.target.value })}
                    onBlur={commit}
                />
                <span id="coding-retention-help" className="text-xs text-muted-foreground">
                    {t('coding.sandbox:retention-help', {
                        days: view.retentionDaysDefault,
                        context: view.retentionDaysSaved ? undefined : 'in-use',
                    })}
                </span>
                {view.retentionDaysSaved && (
                    <div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => void auto.change({ daysSet: false }, t('coding.sandbox:retention-reset'))}
                        >
                            {t('coding.sandbox:use-default')}
                        </Button>
                    </div>
                )}
            </div>
            <SaveError error={auto.error} />
        </form>
    );
}
