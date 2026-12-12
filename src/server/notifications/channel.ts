import type { NotificationContent } from '@socio/shared/notifications';

import type { ServerT } from '../i18n/contract.js';

import type { NotificationContentInput, RenderedNotification } from './contract.js';

/**
 * The message as sent: "<title or Dot>", the message, its image; or in
 * private mode only "<Dot> needs you", which leaves the brain with no
 * message text and no image, encrypted or not. Private mode is the
 * person's choice for the channel, or the notice's own (`hideText`: the
 * workspace's policy); a `safeTitle` holds no message text, so it shows
 * there, alone. A `titleOnly` title names its sender already. Its
 * words are the recipient's (`t`: `ServerTextShape.tFor(userId, 'plain')`),
 * as plain text: every channel shows it as text (push, Telegram without a
 * parse mode), so a name like `A<b & *c_d*` arrives as it is.
 */
export function render(
    input: NotificationContentInput,
    content: NotificationContent,
    origin: string,
    t: ServerT,
): RenderedNotification {
    const absolute = (path: string) => `${origin.replace(/\/$/, '')}${path}`;
    const common = {
        path: input.path,
        url: absolute(input.path),
        ...(input.icon ? { icon: absolute(input.icon) } : {}),
        ...(input.tag ? { tag: input.tag } : {}),
    };
    if ((content === 'private' || input.hideText) && input.safeTitle && input.title) {
        return { ...common, title: input.title, body: '' };
    }
    if (content === 'private' || input.hideText) {
        return {
            ...common,
            title: t('notifications:private.title', { from: input.from }),
            body: t('notifications:private.body'),
        };
    }
    return {
        ...common,
        title: input.title
            ? input.titleOnly
                ? input.title
                : t('notifications:titled', { from: input.from, title: input.title })
            : input.from,
        body: input.message,
        ...(input.image ? { image: input.image } : {}),
    };
}
