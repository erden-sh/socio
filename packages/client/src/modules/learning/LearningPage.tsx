import { useTranslation } from '@socio/i18n/react';
import { MODULE_IDS } from '@socio/shared/modules';

import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { LearningView, type LearningSeed } from './LearningView';

/** `/learning`: Learning for admins, Skills for members. */
export function LearningPage({ initial }: { initial?: LearningSeed } = {}) {
    const { admin } = useShell();
    const { t } = useTranslation(['learning']);
    return (
        <WorkspacePage
            slot="learning-page"
            module={MODULE_IDS.learning}
            title={admin ? t('learning:page.title') : t('learning:page.title-member')}
            description={admin ? t('learning:page.description') : t('learning:page.description-member')}
        >
            <LearningView initial={initial} />
        </WorkspacePage>
    );
}
