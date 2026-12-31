import { ArrowLeft, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { DASHBOARD_ROUTE_CODES } from '@socio/shared/dashboards/api';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

import { Button } from '@/components/ui/button';

/** Whether there is no such dashboard for the person: deleted, no longer shared with them, or never there. */
const isUnavailable = (error: unknown) => error instanceof ApiError && error.code === DASHBOARD_ROUTE_CODES.notFound;

/**
 * A page of one dashboard that couldn't load it. Trying again helps against a failure; a dashboard that
 * isn't there for the person has only the way back to the others.
 */
export function LoadFailed({ error, fallback, onRetry }: { error: unknown; fallback: string; onRetry?: () => void }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const gone = isUnavailable(error);
    return (
        <>
            <p role="alert" className={gone ? 'text-sm' : 'text-sm text-destructive'}>
                {errorText(error, fallback)}
            </p>
            {gone ? (
                <Button variant="outline" className="mt-3" asChild>
                    <Link to="/dashboards">
                        <ArrowLeft />
                        {t('dashboards:page.to-list')}
                    </Link>
                </Button>
            ) : (
                onRetry && (
                    <Button variant="outline" className="mt-3" onClick={onRetry}>
                        <RefreshCw />
                        {t('dashboards:page.retry')}
                    </Button>
                )
            )}
        </>
    );
}
