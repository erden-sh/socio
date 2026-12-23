import { useRenderTool } from '@copilotkit/react-core/v2';
import { LayoutDashboard } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';

import { useTranslation } from '@socio/i18n/react';

import { onDemand } from '../../i18n/on-demand';
import type { ToolRenderProps } from '../types';

import { dashboardSaved } from './events';

import { Button } from '@/components/ui/button';

/** The socios' tools whose saved draft shows as a card in the chat (CB-452). */
export const DASHBOARD_CARD_TOOLS = ['create_dashboard', 'update_dashboard'] as const;
type CardTool = (typeof DASHBOARD_CARD_TOOLS)[number];

const parameters = z.object({}).passthrough();

/** A saved dashboard, as `create_dashboard` and `update_dashboard` answer it. */
export interface SavedDashboard {
    id: string;
    title: string;
    status: 'draft' | 'published';
}

/** The dashboard a tool result saved, if it is one (not a refusal, nor a result withheld from this viewer). */
export function savedDashboard(result: unknown): SavedDashboard | undefined {
    let value = result;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return undefined;
        }
    }
    const dashboard = value && typeof value === 'object' ? (value as { dashboard?: unknown }).dashboard : undefined;
    if (!dashboard || typeof dashboard !== 'object') {
        return undefined;
    }
    const { id, title, status } = dashboard as Record<string, unknown>;
    return typeof id === 'string' &&
        /^[A-Za-z0-9_-]{1,100}$/.test(id) &&
        typeof title === 'string' &&
        (status === 'draft' || status === 'published')
        ? { id, title, status }
        : undefined;
}

/** Whether a result is a refusal the socio may act on (`{ outcome, code, message }`). */
const refused = (result: unknown) => {
    let value = result;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return false;
        }
    }
    return !!value && typeof value === 'object' && typeof (value as { code?: unknown }).code === 'string';
};

/** A saved dashboard's card: its title, whether it's a draft only the person sees, and Open. */
export const DashboardSavedCard = onDemand(
    ['dashboards'],
    function DashboardSavedCard({ dashboard }: { dashboard: SavedDashboard }) {
        const { t } = useTranslation(['dashboards']);
        return (
            <div
                data-slot="dashboard-tool-card"
                className="flex min-w-0 items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-card-foreground"
            >
                <span
                    aria-hidden
                    className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                >
                    <LayoutDashboard className="size-4.5" />
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                    <p className="m-0 truncate text-sm font-medium">{dashboard.title}</p>
                    <p className="m-0 truncate text-xs text-muted-foreground">
                        {dashboard.status === 'draft' ? t('dashboards:card.draft') : t('dashboards:card.published')}
                    </p>
                </div>
                <Button asChild variant="outline" size="sm">
                    <Link
                        to={`/dashboards/${encodeURIComponent(dashboard.id)}`}
                        aria-label={t('dashboards:card.open-label', { title: dashboard.title })}
                    >
                        {t('dashboards:card.open')}
                    </Link>
                </Button>
            </div>
        );
    },
);

/** The line while the tool runs, or when its save was refused. */
const DashboardToolLine = onDemand(
    ['dashboards'],
    function DashboardToolLine({ tool, state }: { tool: CardTool; state: 'running' | 'refused' }) {
        const { t } = useTranslation(['dashboards']);
        return (
            <p className="m-0 text-sm text-muted-foreground" role="status" data-slot="dashboard-tool-line">
                {state === 'refused'
                    ? t('dashboards:card.not-saved')
                    : tool === 'create_dashboard'
                      ? t('dashboards:card.making')
                      : t('dashboards:card.changing')}
            </p>
        );
    },
);

/** A saved result's card; says once per tool call that the dashboard changed, for a list on screen. */
function SavedResult({ toolCallId, dashboard }: { toolCallId: string; dashboard: SavedDashboard }) {
    useEffect(() => {
        dashboardSaved(toolCallId, dashboard.id);
    }, [toolCallId, dashboard.id]);
    return <DashboardSavedCard dashboard={dashboard} />;
}

function OneTool({ name }: { name: CardTool }) {
    useRenderTool(
        {
            name,
            parameters,
            render: (props) => {
                if (props.status !== 'complete') {
                    return <DashboardToolLine tool={name} state="running" />;
                }
                const dashboard = savedDashboard(props.result);
                if (dashboard) {
                    return <SavedResult toolCallId={props.toolCallId} dashboard={dashboard} />;
                }
                return refused(props.result) ? <DashboardToolLine tool={name} state="refused" /> : null;
            },
        },
        [name],
    );
    return null;
}

/** Registers the dashboards' cards with the chat; shows nothing itself. */
export function DashboardToolRenderer(_props: ToolRenderProps) {
    return (
        <>
            {DASHBOARD_CARD_TOOLS.map((name) => (
                <OneTool key={name} name={name} />
            ))}
        </>
    );
}
