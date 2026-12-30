import { useTranslation } from '@socio/i18n/react';

/** What each kind of block is called, and what it is for. */
export function usePlaceText() {
    const { t } = useTranslation(['shell.home']);
    const places: Record<string, () => { title: string; about: string }> = {
        ask: () => ({ title: t('shell.home:now.place.ask.title'), about: t('shell.home:now.place.ask.about') }),
        shortcuts: () => ({
            title: t('shell.home:now.place.shortcuts.title'),
            about: t('shell.home:now.place.shortcuts.about'),
        }),
        waiting: () => ({
            title: t('shell.home:now.place.waiting.title'),
            about: t('shell.home:now.place.waiting.about'),
        }),
        resume: () => ({
            title: t('shell.home:now.place.resume.title'),
            about: t('shell.home:now.place.resume.about'),
        }),
        'assigned-issues': () => ({
            title: t('shell.home:now.place.assigned-issues.title'),
            about: t('shell.home:now.place.assigned-issues.about'),
        }),
        upcoming: () => ({
            title: t('shell.home:now.place.upcoming.title'),
            about: t('shell.home:now.place.upcoming.about'),
        }),
        'issue-chart': () => ({
            title: t('shell.home:now.place.issue-chart.title'),
            about: t('shell.home:now.place.issue-chart.about'),
        }),
        socios: () => ({ title: t('shell.home:socios'), about: t('shell.home:now.place.socios.about') }),
        apps: () => ({ title: t('shell.home:apps'), about: t('shell.home:now.place.apps.about') }),
        glance: () => ({ title: t('shell.home:glance'), about: t('shell.home:now.place.glance.about') }),
        'recent-chats': () => ({ title: t('shell.home:recent'), about: t('shell.home:now.place.recent-chats.about') }),
        page: () => ({ title: t('shell.home:now.place.page.title'), about: t('shell.home:now.place.page.about') }),
        chat: () => ({ title: t('shell.home:now.place.chat.title'), about: t('shell.home:now.place.chat.about') }),
        space: () => ({ title: t('shell.home:now.place.space.title'), about: t('shell.home:now.place.space.about') }),
        link: () => ({ title: t('shell.home:now.place.link.title'), about: t('shell.home:now.place.link.about') }),
    };
    return (type: string) => places[type]?.() ?? { title: type, about: '' };
}
