import type { AppNotice, ServerNoticeWords } from '../notifications/contract.js';

import type { OwnerChange } from './contract.js';

/**
 * What every admin is told when the workspace owner changes (CB-390): by the
 * running server (composition/http/auth.ts) and by `auth deactivate` from
 * the server's shell (cli.ts). `title` and `message` are the English;
 * `words` the same by key, written in each admin's language.
 */
export function ownerNotice({ to, from, how }: OwnerChange): Omit<AppNotice, 'userId'> {
    const [message, words]: [string, ServerNoticeWords['message']] =
        how === 'transferred'
            ? from
                ? [
                      `${from.name} made ${to.name} the workspace owner. ${from.name} stays an admin.`,
                      { key: 'notifications:app.owner.transferred', values: { from: from.name, to: to.name } },
                  ]
                : [
                      `The previous owner made ${to.name} the workspace owner. They stay an admin.`,
                      { key: 'notifications:app.owner.transferredUnknown', values: { to: to.name } },
                  ]
            : from
              ? [
                    `${to.name} is now the workspace owner: ${from.name} is no longer an active admin.`,
                    { key: 'notifications:app.owner.replaced', values: { from: from.name, to: to.name } },
                ]
              : [
                    `${to.name} is now the workspace owner.`,
                    { key: 'notifications:app.owner.made', values: { to: to.name } },
                ];
    return {
        trigger: 'workspace_owner',
        title: 'New workspace owner',
        message,
        words: { title: { key: 'notifications:app.owner.title' }, message: words } satisfies ServerNoticeWords,
        path: '/settings/people',
    };
}

/** What a person is told when a device signs in to their account through the app (CB-352). */
export function deviceSignInNotice(label: string): Omit<AppNotice, 'userId'> {
    return {
        trigger: 'device_sign_in',
        title: 'New device signed in',
        message: `The Socio app on ${label} signed in to your account. If this wasn't you, sign that device out in Settings.`,
        words: {
            title: { key: 'notifications:app.device.title' },
            message: { key: 'notifications:app.device.message', values: { device: label } },
        } satisfies ServerNoticeWords,
        path: '/settings',
    };
}
