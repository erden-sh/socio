import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

import { openAsk } from '../ask/ask-context';

/**
 * A new dashboard is asked of a socio in the Ask panel, beside the page
 * the person is on: the panel opens with the request filled in and not
 * sent, for them to finish and send. The socio makes it as a draft only
 * they see. A dataset it can't read yet it asks access for in the chat,
 * which the person approves there for a dataset they own (or a plugin's,
 * for admins); otherwise the dataset's owner grants it.
 */
export function useNewDashboard() {
    const { t } = useTranslation(['dashboards']);
    return () => openAsk({ draft: t('dashboards:ask.prompt') });
}

/**
 * `/dashboards/new` without `?advanced`: the list, with the panel open as
 * New dashboard opens it, so older links still work.
 */
export function AskForDashboard() {
    const navigate = useNavigate();
    const ask = useNewDashboard();
    const done = useRef(false);
    useEffect(() => {
        if (done.current) {
            return;
        }
        done.current = true;
        void navigate('/dashboards', { replace: true });
        ask();
    }, [ask, navigate]);
    return null;
}
