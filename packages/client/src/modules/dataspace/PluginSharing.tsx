import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { datasetPluginsPath, type DatasetPluginSharing } from '@socio/shared/plugins/plugin-query';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import { fieldClass } from './format';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * "Share with a plugin" (CB-452, step 15b): the person's own grants of a
 * dataset to plugins' pages, read-only. A plugin page reads only what the
 * person reads and shared with it, for them alone. Hidden while no
 * installed plugin reads workspace data and nothing is shared.
 */
export function PluginSharing({ datasetId }: { datasetId: string }) {
    const { t } = useTranslation(['dataspace.dataset']);
    const message = useErrorText(['dataspace', 'common']);
    const [sharing, setSharing] = useState<DatasetPluginSharing>();
    const [choice, setChoice] = useState('');
    const [busy, setBusy] = useState(false);
    const load = useCallback(
        () =>
            api<DatasetPluginSharing>(datasetPluginsPath(datasetId))
                .then(setSharing)
                .catch(() => setSharing(undefined)),
        [datasetId],
    );
    useEffect(() => {
        void load();
    }, [load]);
    if (!sharing || (!sharing.plugins.length && !sharing.grants.length)) {
        return null;
    }
    const shared = new Set(sharing.grants.map((grant) => grant.pluginId));
    const choices = sharing.plugins.filter((plugin) => !shared.has(plugin.id));
    const change = async (method: 'PUT' | 'DELETE', pluginId: string, failed: string) => {
        setBusy(true);
        try {
            setSharing(await api<DatasetPluginSharing>(datasetPluginsPath(datasetId, pluginId), method));
            setChoice('');
        } catch (e) {
            toast.error(message(e, failed));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Card data-slot="dataset-plugins">
            <CardHeader>
                <CardTitle>{t('dataspace.dataset:plugins.title')}</CardTitle>
                <CardDescription>{t('dataspace.dataset:plugins.description')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                {sharing.grants.length ? (
                    <ul className="grid gap-2">
                        {sharing.grants.map((grant) => (
                            <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2">
                                <span>
                                    {grant.name}
                                    {!grant.available && (
                                        <span className="ms-2 text-muted-foreground">
                                            {t('dataspace.dataset:plugins.unavailable')}
                                        </span>
                                    )}
                                </span>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() =>
                                        void change(
                                            'DELETE',
                                            grant.pluginId,
                                            t('dataspace.dataset:plugins.stop-failed'),
                                        )
                                    }
                                >
                                    {t('dataspace.dataset:plugins.stop', { plugin: grant.name })}
                                </Button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-muted-foreground">{t('dataspace.dataset:plugins.none')}</p>
                )}
                {choices.length > 0 && (
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="grid min-w-0 gap-1">
                            {t('dataspace.dataset:plugins.choose')}
                            <select
                                data-slot="dataset-plugin-choice"
                                className={`${fieldClass} w-full sm:w-auto`}
                                value={choice}
                                onChange={(event) => setChoice(event.target.value)}
                            >
                                <option value="">{t('dataspace.dataset:plugins.pick')}</option>
                                {choices.map((plugin) => (
                                    <option key={plugin.id} value={plugin.id}>
                                        {plugin.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <Button
                            size="sm"
                            disabled={!choice || busy}
                            onClick={() => void change('PUT', choice, t('dataspace.dataset:plugins.share-failed'))}
                        >
                            {t('dataspace.dataset:plugins.share')}
                        </Button>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
