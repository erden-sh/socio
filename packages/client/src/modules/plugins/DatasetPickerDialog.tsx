import { useEffect, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    datasetPluginsPath,
    pluginShareableDatasetsPath,
    type PluginShareableDatasets,
    type ShareableDataset,
} from '@socio/shared/plugins/plugin-query';
import type { PluginPickedDataset } from '@socio/shared/plugins/plugins';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/**
 * How long **Share** stays off after the picker appears, so a click the
 * person meant for the plugin (which can raise the picker at any moment)
 * never lands on it. The same as the link confirmation's.
 */
export const DATASET_PICKER_ARM_MS = 500;

/**
 * The workspace's own picker for a plugin page's `request-dataset`
 * (CB-452, step 15f, owner decision 16). The host draws it, outside the
 * plugin's frame, so the frame can neither draw nor press it. It lists
 * only the datasets the person may share with the plugin (`GET
 * /api/data/plugins/:id/shareable-datasets`), and shares nothing until
 * they pick one and press **Share**, which makes the read-only grant
 * through `PUT /api/data/datasets/:id/plugins/:pluginId` on their own
 * session. The plugin's `need` is shown as plain text, never markup.
 * Cancel has the focus; **Share** stays off for half a second.
 */
export function DatasetPickerDialog({
    pluginId,
    pluginName,
    need,
    onPicked,
    onCancel,
}: {
    pluginId: string;
    pluginName: string;
    need?: string;
    onPicked: (dataset: PluginPickedDataset) => void;
    onCancel: () => void;
}) {
    const { t } = useTranslation(['plugins.frame']);
    const errorText = useErrorText(['dataspace', 'common']);
    const [datasets, setDatasets] = useState<ShareableDataset[]>();
    const [loadError, setLoadError] = useState<string>();
    const [choice, setChoice] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string>();
    const [armed, setArmed] = useState(false);
    useEffect(() => {
        const timer = window.setTimeout(() => setArmed(true), DATASET_PICKER_ARM_MS);
        return () => window.clearTimeout(timer);
    }, []);
    useEffect(() => {
        const controller = new AbortController();
        api<PluginShareableDatasets>(pluginShareableDatasetsPath(pluginId), 'GET', undefined, controller.signal)
            .then((body) => setDatasets(body.datasets))
            .catch((reason) => {
                if (!controller.signal.aborted) {
                    setLoadError(errorText(reason, t('plugins.frame:picker.load-failed')));
                }
            });
        return () => controller.abort();
    }, [pluginId, errorText, t]);
    const picked = datasets?.find((dataset) => dataset.id === choice);
    const share = async () => {
        if (!armed || !picked || saving) {
            return;
        }
        setSaving(true);
        setSaveError(undefined);
        try {
            await api(datasetPluginsPath(picked.id, pluginId), 'PUT');
            onPicked({ id: picked.id, name: picked.name });
        } catch (reason) {
            setSaveError(errorText(reason, t('plugins.frame:picker.share-failed')));
            setSaving(false);
        }
    };
    return (
        <AlertDialog open onOpenChange={(open) => !open && !saving && onCancel()}>
            <AlertDialogContent data-slot="plugin-dataset-picker">
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('plugins.frame:picker.title', { plugin: pluginName })}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t('plugins.frame:picker.description', { plugin: pluginName })}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {need && (
                    <div className="grid gap-1 text-sm">
                        <span className="text-muted-foreground">
                            {t('plugins.frame:picker.need', { plugin: pluginName })}
                        </span>
                        <p
                            className="rounded-md bg-muted px-3 py-2 break-words [unicode-bidi:isolate]"
                            dir="auto"
                            data-slot="plugin-dataset-need"
                        >
                            {need}
                        </p>
                    </div>
                )}
                {loadError ? (
                    <p className="text-sm text-destructive" role="alert">
                        {loadError}
                    </p>
                ) : !datasets ? (
                    <p className="text-sm text-muted-foreground" aria-busy="true">
                        {t('plugins.frame:picker.loading')}
                    </p>
                ) : datasets.length === 0 ? (
                    <p className="text-sm text-muted-foreground" data-slot="plugin-dataset-none">
                        {t('plugins.frame:picker.empty')}
                    </p>
                ) : (
                    <fieldset className="grid gap-1" disabled={saving}>
                        <legend className="sr-only">{t('plugins.frame:picker.list')}</legend>
                        <div className="grid max-h-64 gap-1 overflow-auto" data-slot="plugin-dataset-list">
                            {datasets.map((dataset) => (
                                <label
                                    key={dataset.id}
                                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                                >
                                    <input
                                        type="radio"
                                        name="plugin-dataset"
                                        value={dataset.id}
                                        checked={choice === dataset.id}
                                        onChange={() => setChoice(dataset.id)}
                                    />
                                    <span className="min-w-0 truncate">{dataset.name}</span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                )}
                {saveError && (
                    <p className="text-sm text-destructive" role="alert">
                        {saveError}
                    </p>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={saving} data-slot="plugin-dataset-cancel">
                        {t('plugins.frame:picker.cancel')}
                    </AlertDialogCancel>
                    <Button
                        type="button"
                        disabled={!armed || !picked || saving}
                        data-slot="plugin-dataset-share"
                        onClick={() => void share()}
                    >
                        {t('plugins.frame:picker.share')}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
