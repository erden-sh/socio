import { useRenderTool } from '@copilotkit/react-core/v2';
import { LayoutGrid } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';

import { useTranslation } from '@socio/i18n/react';
import { arrangeHome, type HomeOp } from '@socio/shared/home/arrange';
import { defaultHomeLayout, HOME_LAYOUT_VERSION, type StoredHomeLayout } from '@socio/shared/home/layout';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import { onDemand } from '../../i18n/on-demand';
import { api, ApiError } from '../../lib/api';
import { ownerEpoch } from '../owner';

import { proposedOps } from './proposal';

import { Button } from '@/components/ui/button';

/** How much of a kept proposal still applied. */
export type Kept = 'kept' | 'partly' | 'nothing';

/** Replays the proposal on the Home as it is now, once more if it changed meanwhile. */
export async function keepProposal(operations: readonly HomeOp[]): Promise<Kept> {
    // Every write is this person's: another sign-in ends it (`shell/owner.ts`).
    const epoch = ownerEpoch();
    for (let attempt = 1; ; attempt += 1) {
        const stored = (await api<UserPreferences>('/preferences')).home;
        if (((stored?.layout?.version as number | undefined) ?? 0) > HOME_LAYOUT_VERSION) {
            throw new Error('newer');
        }
        const { layout, applied, refused } = arrangeHome(stored?.layout ?? defaultHomeLayout(), operations);
        if (!applied.length) {
            return 'nothing';
        }
        if (ownerEpoch() !== epoch) {
            throw new Error('signed over');
        }
        try {
            await api<StoredHomeLayout>('/home/layout', 'PUT', { expectedRevision: stored?.revision ?? 0, layout });
            return refused.length ? 'partly' : 'kept';
        } catch (error) {
            if (attempt >= 3 || !(error instanceof ApiError && error.code === 'workspace.home_layout_conflict')) {
                throw error;
            }
        }
    }
}

const HomeProposalCard = onDemand(['shell.home'], function HomeProposalCard({ operations }: { operations: HomeOp[] }) {
    const { t } = useTranslation(['shell.home']);
    const [state, setState] = useState<'open' | 'keeping' | 'failed' | Kept>('open');
    const done = state === 'kept' || state === 'partly' || state === 'nothing';
    return (
        <div
            data-slot="home-proposal"
            className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm text-card-foreground"
        >
            <LayoutGrid aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="mr-auto min-w-0">
                {state === 'open' || state === 'keeping'
                    ? t('shell.home:now.proposal.title', { count: operations.length })
                    : t(`shell.home:now.proposal.${state}`)}
            </span>
            {!done && (
                <Button
                    size="sm"
                    disabled={state === 'keeping'}
                    onClick={() => {
                        setState('keeping');
                        keepProposal(operations).then(setState, () => setState('failed'));
                    }}
                >
                    {t('shell.home:now.say.keep')}
                </Button>
            )}
            <Button size="sm" variant="ghost" asChild>
                <Link to="/">{t('shell.home:now.proposal.open')}</Link>
            </Button>
        </div>
    );
});

/** A chat's card for `arrange_home`: nothing changes until the person keeps it. */
export function HomeToolRenderer() {
    useRenderTool(
        {
            name: 'arrange_home',
            parameters: z.object({}).passthrough(),
            render: ({ result }) => {
                const operations = proposedOps(result);
                return operations?.length ? <HomeProposalCard operations={operations} /> : <></>;
            },
        },
        [],
    );
    return null;
}
