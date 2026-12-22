/**
 * X post preview. The card frame comes from `@socio/plugin-ui` (adapted
 * from vercel/react-tweet, MIT). This file is the planner's text: link
 * styling and the reminder that nothing is sent to X.
 */
import { useTranslation } from '@socio/i18n/react';
import { PreviewCard } from '@socio/plugin-ui';
import { formatZonedLabel } from '@socio/shared/planner';
import type { ThreadPart } from '@socio/shared/x-post';

const TOKEN = /(https?:\/\/\S+|www\.\S+|@\w+|#\w+)/g;
const IS_TOKEN = /^(?:https?:\/\/\S+|www\.\S+|@\w+|#\w+)$/;

export function PostPreview({
    account,
    parts,
    plannedAt,
}: {
    account: string;
    parts: ThreadPart[];
    plannedAt?: number;
}) {
    const { t } = useTranslation(['planner']);
    const handle = account || t('planner:preview.account');
    const shown = parts.length ? parts : [{ text: '' }];
    return (
        <div className="grid gap-3" aria-label={t('planner:preview.label')}>
            <p className="sr-only">{t('planner:preview.notice')}</p>
            {shown.map((part, index) => {
                const when = plannedAt ? formatZonedLabel(plannedAt) : t('planner:preview.unscheduled');
                return (
                    <PreviewCard
                        key={index}
                        name={handle}
                        handle={`@${handle}`}
                        thread={index > 0}
                        time={
                            shown.length > 1
                                ? t('planner:preview.time-in-thread', {
                                      time: when,
                                      number: index + 1,
                                      total: shown.length,
                                  })
                                : when
                        }
                    >
                        <TweetText text={part.text.trim() || t('planner:preview.empty')} />
                    </PreviewCard>
                );
            })}
        </div>
    );
}

function TweetText({ text }: { text: string }) {
    const bits = text.split(TOKEN);
    return (
        <p className="tweet-text">
            {bits.map((bit, index) =>
                IS_TOKEN.test(bit) ? (
                    <span key={index} className="tweet-link">
                        {bit}
                    </span>
                ) : (
                    <span key={index}>{bit}</span>
                ),
            )}
        </p>
    );
}
