import { useEffect, useState } from 'react';
import { useLoaderData, useParams, type LoaderFunctionArgs } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { OperatorInferenceState } from '@socio/shared/inference';

import { routeI18n } from '../../i18n/page-i18n';
import { api } from '../../lib/api';
import { revalidateOn } from '../../lib/page-loader';
import { web } from '../../lib/web-context';
import type { RouteHandle } from '../../shell/shell-context';
import { groupOf } from '../settings/sections';
import { SettingsLayout } from '../settings/SettingsLayout';

import { BackendEditor, PLATFORM_PATH } from './BackendEditor';

import { Skeleton } from '@/components/ui/skeleton';

export const handle: RouteHandle = {
    crumb: ({ params, t }) => [
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('settings:title'), to: '/settings' },
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: t('settings:sections.operator'), to: PLATFORM_PATH },
        // oxlint-disable-next-line socio/translate-in-components -- the header's t, passed at each render (CrumbContext)
        { label: params.backendId === 'new' ? t('operator.backend:crumb.new') : t('operator.backend:crumb.edit') },
    ],
};

/**
 * The backends (operators; the gate sends everyone else home), and the
 * editor's namespaces (route-namespaces.json), asked for together.
 */
export async function loader({ context }: LoaderFunctionArgs) {
    const { services } = web(context);
    const [i18n, initial] = await Promise.all([
        routeI18n(context, 'operator-backend'),
        services.user().then((user) => (user ? services.inference() : null)),
    ]);
    return { i18n, initial };
}
export const shouldRevalidate = revalidateOn();

/** `/settings/operator/backends/:backendId` (or `new`): BackendEditor. */
export default function BackendEditorRoute() {
    const { t } = useTranslation(['operator.backend']);
    const { initial } = useLoaderData<typeof loader>();
    const { backendId } = useParams();
    const [state, setState] = useState<OperatorInferenceState | null>(initial);
    useEffect(() => {
        if (!state) {
            void api<OperatorInferenceState>('/inference').then(setState, () => {});
        }
    }, [state]);
    if (backendId === 'new') {
        return <BackendEditor environmentWindow={state?.environmentContextWindow} />;
    }
    if (!state) {
        return <Skeleton className="m-6 h-64" />;
    }
    const backend = state.backends.find((b) => b.id === backendId);
    if (!backend) {
        return (
            <SettingsLayout group={groupOf('operator')}>
                <p className="text-sm text-muted-foreground">
                    <Trans t={t} i18nKey="operator.backend:gone" components={{ back: <a href={PLATFORM_PATH} /> }} />
                </p>
            </SettingsLayout>
        );
    }
    // Keyed, so going from one backend's page to another's starts fresh.
    return <BackendEditor key={backend.id} backend={backend} environmentWindow={state.environmentContextWindow} />;
}
