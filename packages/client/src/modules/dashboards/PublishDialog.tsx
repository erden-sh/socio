import { useEffect, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardReview } from '@socio/shared/dashboards/api';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import { PublishAudience } from './PublishAudience';

import { ConfirmDelete } from '@/components/confirm-delete';

/** Publishing a dashboard with nothing on it to look over: who will see it, then Publish. */
export function PublishDialog({
    id,
    onClose,
    onPublish,
}: {
    id: string;
    onClose: () => void;
    onPublish: (review: string) => Promise<void>;
}) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const [review, setReview] = useState<DashboardReview>();
    const [error, setError] = useState<unknown>();
    useEffect(() => {
        let live = true;
        api<DashboardReview>(`/dashboards/${encodeURIComponent(id)}/review`).then(
            (answer) => live && setReview(answer),
            (failure: unknown) => live && setError(failure),
        );
        return () => {
            live = false;
        };
    }, [id]);
    return (
        <ConfirmDelete
            slot="dashboard-publish"
            title={t('dashboards:publish.title')}
            action={t('dashboards:page.publish')}
            variant="default"
            disabled={!review}
            onClose={onClose}
            onConfirm={async () => {
                await onPublish(review!.review);
                onClose();
            }}
            field={
                <div aria-live="polite" className="grid gap-2 text-sm">
                    {review ? (
                        <PublishAudience spaceId={review.spaceId} audience={review.audience} />
                    ) : error ? (
                        <p className="text-destructive">{errorText(error, t('dashboards:publish.error'))}</p>
                    ) : (
                        <p>{t('dashboards:move.counting')}</p>
                    )}
                </div>
            }
        >
            {t('dashboards:publish.description')}
        </ConfirmDelete>
    );
}
