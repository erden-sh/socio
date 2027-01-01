import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    DASHBOARD_ROUTE_CODES,
    type DashboardDetailResponse,
    type UnsavedRunResponse,
} from '@socio/shared/dashboards/api';
import { tableRowKey } from '@socio/shared/dashboards/blocks';
import { readDashboardDefinition } from '@socio/shared/dashboards/definition';
import { usesMetrics, withoutEmptyMetrics } from '@socio/shared/dashboards/metric-refs';
import { unsavedDateless } from '@socio/shared/dashboards/range-lines';
import type { ParamValues } from '@socio/shared/dashboards/resolve';
import type { SpecResult, SpecRow } from '@socio/shared/dataset-query/result';

import { queryHost } from '../bridge';

import { BLOCK_NAMESPACES, BlockState } from './Block';
import { DashboardBlocks, type BlockErrorText, type DashboardAnswer } from './DashboardBlocks';

import { useInlinedOrOnDemand } from '@/i18n/on-demand';

/** A row's detail as `Dashboard` asks for it: the block, the row's key (`tableRowKey`) and the settings its totals ran with. */
export interface DashboardDetailRequest {
    block: string;
    row: string;
    params: ParamValues;
    /** When its table was read, if the run said rows open as of then (`rowsAsRead`): the day may have changed since. */
    at?: number;
}

/**
 * Where `Dashboard` runs its definition: the workspace's REST routes for a
 * saved dashboard, or a plugin page's host over the bridge
 * (`queryHostRunner`, the default).
 */
export interface DashboardRunner {
    run: (request: {
        params?: ParamValues;
        fresh?: boolean;
    }) => Promise<DashboardAnswer & Pick<UnsavedRunResponse, 'definition' | 'rowsAsRead'>>;
    detail: (request: DashboardDetailRequest) => Promise<Omit<DashboardDetailResponse, 'version'>>;
}

/**
 * A plugin page's runner: the definition inline, through `queryHost`
 * (`bridge.query` in the manifest), read as the person viewing the page
 * and only from the datasets the plugin reaches. Nothing is saved.
 */
export function queryHostRunner(definition: unknown): DashboardRunner {
    return {
        run: async ({ params, fresh }) =>
            (await queryHost({
                kind: 'dashboard',
                definition,
                ...(params ? { params } : {}),
                ...(fresh ? { fresh } : {}),
            })) as UnsavedRunResponse,
        detail: async (request) =>
            (await queryHost({ kind: 'detail', definition, ...request })) as Omit<DashboardDetailResponse, 'version'>,
    };
}

export interface DashboardProps {
    /** A dashboard definition (`@socio/shared/dashboards/definition`), as JSON. */
    definition: unknown;
    /** Parameter values; the definition's defaults fill in the rest. */
    params?: ParamValues;
    /** Where it runs: `queryHostRunner(definition)` when left out. */
    run?: DashboardRunner;
    /** A block's refusal in words; by default its English. */
    blockErrorText?: BlockErrorText;
}

/**
 * A dashboard that runs itself (CB-452, step 15d): its definition, run
 * through `run` (a plugin page's host by default) when it mounts and
 * whenever the definition or `params` change, drawn by `DashboardBlocks`,
 * the same blocks the workspace's dashboard page draws. Only the latest
 * run is shown; a failed run shows on every block, with a retry. A
 * table's rows open in place, for this page only.
 */
export function Dashboard({ definition, params, run, blockErrorText }: DashboardProps) {
    const worded = useInlinedOrOnDemand(DASHBOARD_NAMESPACES);
    const { t } = useTranslation(['dashboards']);
    // The definition and settings by value: a parent's new object with the same contents runs nothing again.
    const definitionKey = JSON.stringify(definition ?? null);
    const paramsKey = JSON.stringify(params ?? null);
    const asked = `${definitionKey}\n${paramsKey}`;
    const current = useMemo(
        () => ({
            definition: JSON.parse(definitionKey) as unknown,
            params: JSON.parse(paramsKey) as ParamValues | null,
        }),
        [definitionKey, paramsKey],
    );
    // One that names metrics is drawn from the server's answer, which has them filled in.
    const byServer = useMemo(() => usesMetrics(withoutEmptyMetrics(current.definition)), [current.definition]);
    const [filled, setFilled] = useState<{ of: string; definition: unknown }>();
    const drawn = !byServer ? current.definition : filled?.of === definitionKey ? filled.definition : undefined;
    const def = useMemo(() => (drawn === undefined ? null : readDashboardDefinition(drawn)), [drawn]);
    const runs = byServer || !!def;
    const runner = useMemo(() => run ?? queryHostRunner(current.definition), [run, current.definition]);
    const [answer, setAnswer] = useState<{ asked: string; run: Awaited<ReturnType<DashboardRunner['run']>> }>();
    const [failed, setFailed] = useState<{ asked: string; message: string }>();
    const [open, setOpen] = useState<Record<string, string[]>>({});
    const latest = useRef(0);
    const runNow = useCallback(() => {
        if (!runs) {
            return;
        }
        const n = ++latest.current;
        setFailed(undefined);
        runner.run(current.params ? { params: current.params } : {}).then(
            (next) => {
                if (n !== latest.current) {
                    return;
                }
                // The server puts a value the definition doesn't offer back to its
                // default: figures for other settings than the page asked for are
                // never shown under them.
                const refused = Object.entries(current.params ?? {}).flatMap(([name, value]) =>
                    sameValue(next.params[name], value) ? [] : [name],
                );
                if (refused.length) {
                    setFailed({ asked, message: t('dashboards:page.settings-refused', { names: refused.join(', ') }) });
                    return;
                }
                setFilled({ of: definitionKey, definition: next.definition ?? null });
                setAnswer({ asked, run: next });
            },
            (error: unknown) => {
                if (n === latest.current) {
                    setFailed({
                        asked,
                        message: (error instanceof Error && error.message) || t('dashboards:page.run-error'),
                    });
                }
            },
        );
    }, [asked, current.params, definitionKey, runs, runner, t]);
    useEffect(runNow, [runNow]);
    useEffect(() => () => void (latest.current += 1), []);
    // Only a run of the definition and settings shown is drawn.
    const shown = answer?.asked === asked ? answer.run : undefined;
    const loadDetail = async (block: string, row: SpecRow, label: string): Promise<SpecResult> => {
        const parent = shown?.blocks[block];
        if (!shown || parent?.status !== 'ok') {
            throw new Error(t('dashboards:page.run-error'));
        }
        const n = latest.current;
        const detail = await runner
            .detail({
                block,
                row: tableRowKey(parent.result, row, label),
                params: shown.params,
                ...(shown.rowsAsRead ? { at: shown.at } : {}),
            })
            .catch((error: unknown) => {
                const code = error instanceof Error && 'code' in error ? error.code : undefined;
                if (code === DASHBOARD_ROUTE_CODES.drawnTooLongAgo && n === latest.current) {
                    // The table is too old to open: it is read again, unless it is already, and then the row opens.
                    runNow();
                }
                throw error;
            });
        if (detail.answer.status !== 'ok') {
            const refusal =
                detail.answer.status === 'error'
                    ? (blockErrorText ?? ((_code, message) => message || undefined))(
                          detail.answer.code,
                          detail.answer.message,
                      )
                    : undefined;
            throw new Error(refusal ?? t('dashboards:page.run-error'));
        }
        return detail.answer.result;
    };
    if (!worded) {
        return null;
    }
    const failure = failed?.asked === asked ? { message: failed.message, retry: runNow } : undefined;
    if (!def) {
        const state = failure
            ? { status: 'error' as const, message: failure.message, onRetry: failure.retry }
            : byServer && !shown
              ? { status: 'loading' as const }
              : { status: 'error' as const, message: t('dashboards:page.unreadable') };
        return <BlockState state={state} />;
    }
    return (
        <>
            {/* Every layout shows a failed run once, text-only ones too, with its retry. */}
            {failure && (
                <div className="dashboard-failed" data-slot="dashboard-failed">
                    <BlockState state={{ status: 'error', message: failure.message, onRetry: failure.retry }} />
                </div>
            )}
            <DashboardBlocks
                def={def}
                {...(shown ? { run: shown } : {})}
                {...(failure ? { failed: failure } : {})}
                {...(byServer ? { dateless: unsavedDateless(current.definition, def), onlyNow: true } : {})}
                loadDetail={loadDetail}
                open={open}
                onOpen={(block, keys) => setOpen((current) => ({ ...current, [block]: keys }))}
                {...(blockErrorText ? { blockErrorText } : {})}
            />
        </>
    );
}

/**
 * Whether two parameter values are the same, whatever their keys' order:
 * the server writes a window's object in its own order.
 */
function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        return (
            Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]))
        );
    }
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
        return false;
    }
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = Object.keys(left);
    return (
        keys.length === Object.keys(right).length &&
        keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
    );
}

/** The words a dashboard uses: its own and every block's. */
const DASHBOARD_NAMESPACES = ['dashboards', ...BLOCK_NAMESPACES] as const;
