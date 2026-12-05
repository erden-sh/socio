import { Pencil, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import { StatusPill, tableRowKey } from '@socio/plugin-ui/blocks';
import type { DashboardDetailResponse, DashboardResponse, DashboardRunResponse } from '@socio/shared/dashboards/api';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';
import type { SpecResult, SpecRow } from '@socio/shared/dataset-query/result';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';
import { WorkspacePage } from '../../views/WorkspacePage';

import { DashboardBlocks } from './DashboardBlocks';
import { ago } from './format';
import { ParamBar } from './ParamBar';
import './dashboards.css';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** A value as the address keeps it: a choice or a named window as is, anything else as JSON. */
const toSearch = (value: ParamValue) => (typeof value === 'string' ? value : JSON.stringify(value));
function fromSearch(text: string): ParamValue {
    if (!/^[[{]/.test(text)) {
        return text;
    }
    try {
        return JSON.parse(text) as ParamValue;
    } catch {
        return text;
    }
}

/**
 * A dashboard: its settings, then its blocks, run as the viewer. A
 * setting kept for the person (`remember: "person"`, the default) is
 * saved to their state; one kept in the link (`url`) is in the address.
 * Open table rows are saved to their state too.
 */
export function DashboardPage({ id }: { id: string }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const [search, setSearch] = useSearchParams();
    const [loaded, setLoaded] = useState<DashboardResponse>();
    const [loadError, setLoadError] = useState<unknown>();
    const [chosen, setChosen] = useState<ParamValues>({});
    const [run, setRun] = useState<DashboardRunResponse>();
    const [runError, setRunError] = useState<unknown>();
    const [running, setRunning] = useState(false);
    const [open, setOpen] = useState<Record<string, string[]>>({});
    const latest = useRef(0);

    const load = useCallback(() => {
        api<DashboardResponse>(`/dashboards/${encodeURIComponent(id)}`).then(
            (answer) => {
                setLoaded(answer);
                setOpen(answer.state?.open ?? {});
            },
            (error: unknown) => setLoadError(error),
        );
    }, [id]);
    useEffect(load, [load]);

    const def = useMemo(() => (loaded ? readDashboardDefinition(loaded.dashboard.definition) : undefined), [loaded]);
    // The link's values, then this visit's choices; the server fills in the remembered ones and the defaults.
    const params = useMemo(() => {
        const out: ParamValues = {};
        for (const param of def?.parameters ?? []) {
            const text = param.remember === 'url' ? search.get(param.name) : null;
            if (text !== null) {
                out[param.name] = fromSearch(text);
            }
        }
        return { ...out, ...chosen };
    }, [def, search, chosen]);
    const paramsKey = JSON.stringify(params);

    const runNow = useCallback(
        (fresh: boolean) => {
            const n = ++latest.current;
            setRunning(true);
            api<DashboardRunResponse>(`/dashboards/${encodeURIComponent(id)}/run`, 'POST', {
                params: JSON.parse(paramsKey) as ParamValues,
                ...(fresh ? { fresh: true } : {}),
            }).then(
                (answer) => {
                    if (n === latest.current) {
                        setRun(answer);
                        setRunError(undefined);
                        setRunning(false);
                    }
                },
                (error: unknown) => {
                    if (n === latest.current) {
                        setRunError(error);
                        setRunning(false);
                    }
                },
            );
        },
        [id, paramsKey],
    );
    useEffect(() => {
        if (def) {
            runNow(false);
        }
    }, [def, runNow]);

    const saveState = (body: object) => {
        // Remembering is a convenience: a failed save leaves the page as it is.
        api(`/dashboards/${encodeURIComponent(id)}/state`, 'PUT', body).catch(() => undefined);
    };
    const change = (name: string, value: ParamValue) => {
        const param = def?.parameters?.find((p) => p.name === name);
        if (param?.remember === 'url') {
            setSearch(
                (current) => {
                    const next = new URLSearchParams(current);
                    next.set(name, toSearch(value));
                    return next;
                },
                { preventScrollReset: true },
            );
            return;
        }
        setChosen((current) => ({ ...current, [name]: value }));
        saveState({ params: { [name]: value } });
    };
    const openRows = (block: string, keys: string[]) => {
        setOpen((current) => ({ ...current, [block]: keys }));
        saveState({ open: { [block]: keys } });
    };
    const loadDetail = async (block: string, row: SpecRow, label: string): Promise<SpecResult> => {
        const parent = run?.blocks[block];
        if (parent?.status !== 'ok') {
            throw new Error(t('dashboards:page.run-error'));
        }
        const answer = await api<DashboardDetailResponse>(`/dashboards/${encodeURIComponent(id)}/detail`, 'POST', {
            block,
            row: tableRowKey(parent.result, row, label),
            params,
        });
        if (answer.answer.status !== 'ok') {
            throw new ApiError('', 200, answer.answer.status === 'error' ? answer.answer.code : undefined);
        }
        return answer.answer.result;
    };
    const publish = () => {
        api(`/dashboards/${encodeURIComponent(id)}/publish`, 'POST').then(
            () => {
                toast.success(t('dashboards:page.published'));
                load();
            },
            (error: unknown) => toast.error(errorText(error, t('dashboards:page.error'))),
        );
    };

    if (loadError || (loaded && !def)) {
        return (
            <WorkspacePage slot="dashboard-page" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                <p role="alert" className="text-sm text-destructive">
                    {loaded ? t('dashboards:page.unreadable') : errorText(loadError, t('dashboards:page.error'))}
                </p>
            </WorkspacePage>
        );
    }
    if (!loaded || !def) {
        return (
            <WorkspacePage slot="dashboard-page" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                <Skeleton className="h-40" />
            </WorkspacePage>
        );
    }
    const { dashboard } = loaded;
    // The header's pill counts the checks people act on, not the informational ones.
    const checks = (run?.checks ?? []).filter((check) => check.severity !== 'info');
    const checksBlock = Object.entries(def.blocks).find(([, block]) => block.type === 'checks')?.[0];
    return (
        <WorkspacePage
            slot="dashboard-page"
            module={MODULE_IDS.dashboards}
            title={def.title}
            description={
                <>
                    {def.description}{' '}
                    {run && (
                        <span className="text-muted-foreground">
                            <Trans
                                t={t}
                                i18nKey="dashboards:page.updated"
                                components={{ time: <LocalTime value={run.at} format={(at) => ago(at)} /> }}
                            />
                        </span>
                    )}
                </>
            }
            actions={
                <>
                    {checks.length > 0 && (
                        <StatusPill checks={checks} {...(checksBlock ? { href: `#block-${checksBlock}` } : {})} />
                    )}
                    <Button variant="outline" onClick={() => runNow(true)} disabled={running}>
                        <RefreshCw className={running ? 'animate-spin' : undefined} /> {t('dashboards:page.refresh')}
                    </Button>
                    {dashboard.canEdit && (
                        <Button variant="outline" asChild>
                            <Link to={`/dashboards/${encodeURIComponent(id)}/edit`}>
                                <Pencil /> {t('dashboards:page.edit')}
                            </Link>
                        </Button>
                    )}
                    {dashboard.canPublish && <Button onClick={publish}>{t('dashboards:page.publish')}</Button>}
                </>
            }
        >
            {dashboard.status === 'draft' && (
                <p data-slot="dashboard-draft" className="mb-4 rounded-md border bg-muted/50 px-3 py-2 text-sm">
                    {t('dashboards:page.draft')}
                </p>
            )}
            <ParamBar parameters={def.parameters ?? []} values={{ ...run?.params, ...params }} onChange={change} />
            <DashboardBlocks
                def={def}
                {...(run ? { run } : {})}
                {...(runError
                    ? {
                          failed: {
                              message: errorText(runError, t('dashboards:page.run-error')),
                              retry: () => runNow(false),
                          },
                      }
                    : {})}
                loadDetail={loadDetail}
                open={open}
                onOpen={openRows}
            />
        </WorkspacePage>
    );
}
