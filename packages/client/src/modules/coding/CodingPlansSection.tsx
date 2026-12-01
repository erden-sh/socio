import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { CodingOptionsView } from '@socio/shared/coding/coding-gateway';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { SettingsCard } from '../settings/AccountSettings';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

/**
 * Settings → Coding → Personal plans (CB-239), for admins:
 * whether people may run their own coding sessions on their own ChatGPT
 * plan (connected under Account → Inference) instead of a listed model.
 * Off by default (over `CODING_PERSONAL_PLANS`); only ever for the
 * person's own sessions in their private chats, never in rooms, never for
 * anyone else's work. The server answers 404 while the flag
 * `coding-sessions` is off for the admin; then nothing shows.
 */
export function CodingPlansSection() {
    const { t } = useTranslation(['coding.settings']);
    const message = useErrorText(['coding', 'github']);
    const [view, setView] = useState<CodingOptionsView>();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        api<CodingOptionsView>('/gateway/coding/options', 'GET', undefined, controller.signal)
            // Only a settings answer: anything else shows nothing.
            .then((next) => {
                if (typeof next?.personalPlans === 'boolean') {
                    setView(next);
                }
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, []);
    if (!view) {
        return null;
    }
    const save = async (personalPlans: boolean | null) => {
        setBusy(true);
        try {
            setView(
                await api<CodingOptionsView>('/gateway/coding/options', 'PUT', {
                    personalPlans,
                }),
            );
            toast.success(t('coding.settings:plans.saved'));
        } catch (error) {
            toast.error(message(error, t('coding.settings:plans.save-failed')));
        }
        setBusy(false);
    };
    return (
        <SettingsCard>
            <section className="grid gap-3" data-slot="coding-plans">
                <div className="grid gap-1">
                    <h3 className="font-medium">{t('coding.settings:plans.title')}</h3>
                    <p className="text-muted-foreground">{t('coding.settings:plans.description')}</p>
                </div>
                <label className="flex items-center gap-2" htmlFor="coding-personal-plans">
                    <Checkbox
                        id="coding-personal-plans"
                        checked={view.personalPlans}
                        disabled={busy}
                        onCheckedChange={(value) => void save(value === true)}
                    />
                    {t('coding.settings:plans.toggle')}
                </label>
                <p className="text-xs text-muted-foreground">
                    {t('coding.settings:plans.default', { context: view.personalPlansDefault ? 'on' : undefined })}
                    {view.personalPlansSaved ? ` · ${t('coding.settings:plans.changed')}` : ''}
                </p>
                {view.personalPlansSaved && (
                    <div>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(null)}>
                            {t('coding.settings:plans.use-default')}
                        </Button>
                    </div>
                )}
            </section>
        </SettingsCard>
    );
}
