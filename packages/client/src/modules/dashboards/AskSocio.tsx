import { useContext, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { DataSpaceState, DatasetView } from '@socio/shared/data-types';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { CurrentUser } from '../../shell/current-user';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';
import { joinDraft, newChatDraft, readDraft, writeDraft } from '../chat/chat-drafts';
import { newChatPath } from '../chat/nav';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

const NONE = '__none';

/**
 * The first screen of a new dashboard: ask a socio to build it as a draft.
 * The main button opens a new chat with the chosen socio and the request in
 * its composer, unsent (the same per-Dot new-chat draft a chat keeps);
 * the JSON editor is behind "Advanced".
 */
export function AskSocio() {
    const { t } = useTranslation(['dashboards']);
    const navigate = useNavigate();
    const { workspace, homeDot } = useShell();
    const userId = useContext(CurrentUser)?.id;
    const socios = workspace.dots.filter((dot) => !dot.archivedAt);
    const [chosenId, setSocioId] = useState<string>();
    const [datasets, setDatasets] = useState<DatasetView[]>([]);
    // The datasets the chosen socio reaches in the person's chats, by socio id (from the server, as its tools see them).
    const [reach, setReach] = useState<Record<string, string[]>>({});
    const [giving, setGiving] = useState(false);
    // The socio and dataset access was just given for, to confirm it.
    const [given, setGiven] = useState<string>();
    const [failed, setFailed] = useState<string>();
    const message = useErrorText(['dataspace', 'common']);
    const [datasetId, setDatasetId] = useState(NONE);
    // Set once the person types: a later pick of a dataset no longer rewrites the text.
    const [typed, setTyped] = useState<string>();

    useEffect(() => {
        let live = true;
        api<DataSpaceState>('/data?files=false').then(
            (state) => live && setDatasets(state.datasets),
            () => {},
        );
        return () => {
            live = false;
        };
    }, []);

    const dataset = datasets.find((item) => item.id === datasetId);
    const text =
        typed ?? (dataset ? t('dashboards:ask.prompt-dataset', { dataset: dataset.name }) : t('dashboards:ask.prompt'));
    // The chosen socio while it's still available; otherwise the home socio, then the first.
    const socio =
        socios.find((dot) => dot.id === chosenId) ?? socios.find((dot) => dot.id === homeDot?.id) ?? socios[0];
    const socioId = socio?.id ?? '';

    useEffect(() => {
        if (!socioId) {
            return;
        }
        let live = true;
        api<{ datasets: string[] }>(`/dashboards/socio-datasets/${encodeURIComponent(socioId)}`).then(
            (answer) => live && setReach((known) => ({ ...known, [socioId]: answer.datasets })),
            () => {},
        );
        return () => {
            live = false;
        };
    }, [socioId]);
    // Until the server answers, say nothing rather than warn wrongly.
    const known = socio ? reach[socio.id] : undefined;
    const reaches = !dataset || !known || known.includes(dataset.id);
    // An older private scratch dataset of the socio's: it no longer reads it, and it can't be granted.
    const oldScratch = !!dataset && !!socio && dataset.scratchForDotId === socio.id;
    const canGive = dataset?.access === 'owner' && !oldScratch;

    const give = async () => {
        if (!dataset || !socio) {
            return;
        }
        setGiving(true);
        setFailed(undefined);
        try {
            await api('/data/grants', 'PUT', { dotId: socio.id, datasetId: dataset.id, access: 'read' });
            const answer = await api<{ datasets: string[] }>(
                `/dashboards/socio-datasets/${encodeURIComponent(socio.id)}`,
            );
            setReach((known) => ({ ...known, [socio.id]: answer.datasets }));
            setGiven(`${socio.id}:${dataset.id}`);
        } catch (e) {
            setFailed(message(e, t('dashboards:ask.give', { socio: socio.name })));
        } finally {
            setGiving(false);
        }
    };

    const ask = () => {
        if (!socio) {
            return;
        }
        if (userId) {
            // Keep any request the person already left unsent for this socio.
            const scope = newChatDraft(socio.id);
            writeDraft(userId, scope, joinDraft(readDraft(userId, scope).text, text));
        }
        void navigate(newChatPath(socio));
    };

    return (
        <WorkspacePage
            slot="dashboard-ask"
            module={MODULE_IDS.dashboards}
            measure="form"
            title={t('dashboards:editor.title-new')}
            description={t('dashboards:ask.subtitle')}
        >
            <div className="grid gap-4">
                {datasets.length > 0 && (
                    <label className="grid w-fit gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">{t('dashboards:ask.dataset')}</span>
                        <Select value={datasetId} onValueChange={setDatasetId}>
                            <SelectTrigger size="sm" className="w-64" data-slot="dashboard-ask-dataset">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NONE}>{t('dashboards:ask.no-dataset')}</SelectItem>
                                {datasets.map((item) => (
                                    <SelectItem key={item.id} value={item.id}>
                                        {item.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </label>
                )}
                {dataset && socio && !reaches && (
                    <div className="grid gap-2 text-sm" data-slot="dashboard-ask-reach" role="status">
                        <p>{t('dashboards:ask.no-reach', { socio: socio.name, dataset: dataset.name })}</p>
                        {canGive ? (
                            <div>
                                <Button variant="outline" size="sm" disabled={giving} onClick={() => void give()}>
                                    {giving
                                        ? t('dashboards:ask.giving')
                                        : t('dashboards:ask.give', { socio: socio.name })}
                                </Button>
                            </div>
                        ) : (
                            <p className="text-muted-foreground">
                                {oldScratch
                                    ? t('dashboards:ask.old-scratch', { socio: socio.name })
                                    : t('dashboards:ask.ask-owner', { socio: socio.name })}
                            </p>
                        )}
                        {failed && <p className="text-destructive">{failed}</p>}
                    </div>
                )}
                {dataset && socio && reaches && given === `${socio.id}:${dataset.id}` && (
                    <p className="text-sm text-muted-foreground" data-slot="dashboard-ask-given" role="status">
                        {t('dashboards:ask.given', { socio: socio.name, dataset: dataset.name })}
                    </p>
                )}
                <label className="grid gap-1">
                    <span className="text-xs text-muted-foreground">{t('dashboards:ask.request')}</span>
                    <Textarea
                        data-slot="dashboard-ask-text"
                        value={text}
                        rows={4}
                        onChange={(e) => setTyped(e.target.value)}
                    />
                </label>
                {socios.length > 1 && (
                    <label className="grid w-fit gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">{t('dashboards:ask.socio')}</span>
                        <Select value={socioId} onValueChange={setSocioId}>
                            <SelectTrigger size="sm" className="w-64" data-slot="dashboard-ask-socio">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {socios.map((dot) => (
                                    <SelectItem key={dot.id} value={dot.id}>
                                        {dot.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </label>
                )}
                <div className="flex flex-wrap items-center gap-4" data-slot="dashboard-ask-actions">
                    <Button disabled={!socio} onClick={ask}>
                        {t('dashboards:ask.submit')}
                    </Button>
                    <Link
                        to="?advanced"
                        replace
                        className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                        data-slot="dashboard-advanced"
                    >
                        {t('dashboards:ask.advanced')}
                    </Link>
                </div>
            </div>
        </WorkspacePage>
    );
}
