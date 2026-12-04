import type { NotificationChannelView, NotificationContent } from '@socio/shared/notifications';
import type { UserPreferences } from '@socio/shared/voice/dictation';

import { settings, type Words } from '../i18n/words';
import type { NotificationSettingsBlock, NotificationSettingsOutcome, TestReport } from '../sync/notification-settings';

// Settings → Notifications' words and rows, from the web's NotificationsSection
// and Rooms card:
// each channel on or off and what it shows, which applies to every device on
// it; whether rooms show the person; this phone's own "Show message text"; the
// test, which goes to every device and channel that's on. No quiet hours: the
// web has none. Every line is a key of `app.settings` (words.ts); a channel's
// label and its devices' names are the server's data, shown as they are. No
// React Native, so tests/shell runs it under Node.

const NOTIFICATIONS = 'notifications';
const line = (key: string, values?: Words['values']) => settings(`${NOTIFICATIONS}.${key}`, values);

export const NOTIFICATIONS_TITLE = line('title');

/** Settings' row to the screen. */
export const NOTIFICATIONS_ROW = {
    title: line('row'),
    subtitle: line('row-note'),
    testID: 'settings-notifications-screen',
} as const;

export const INTRO = line('intro');

/** Under the channels: what a channel's choice reaches. */
export const CHANNELS_NOTE = line('channels-note');

/** The screen's sections' titles. */
export const SECTION_TITLES = {
    thisPhone: line('this-phone'),
    rooms: line('rooms'),
    test: line('test.title'),
} as const;

/** A channel's switch: its state, and its name for screen readers. */
export const channelSwitch = (enabled: boolean) => line(enabled ? 'on' : 'off-switch');
export const channelOnLabel = (channel: string) => line('channel-on', { channel });
/** The name of a channel's group of choices, for screen readers. */
export const channelShowsLabel = (channel: string) => line('channel-shows', { channel });

export const CONTENT_CHOICES: readonly {
    readonly value: NotificationContent;
    readonly label: Words;
    readonly note: Words;
}[] = [
    { value: 'message', label: line('content.message'), note: line('content.message-note') },
    { value: 'private', label: line('content.private'), note: line('content.private-note') },
];

/** This phone's own setting: shown here, kept on the phone (registry migration 7). */
export const SHOW_TEXT_ROW = {
    title: line('show-text'),
    subtitle: line('show-text-note'),
    testID: 'notifications-show-text',
} as const;

export const PRESENCE_ROW = {
    title: line('presence'),
    subtitle: line('presence-note'),
    testID: 'notifications-hide-presence',
} as const;

export const TEST_COPY = {
    title: line('test.send'),
    note: line('test.note'),
    sending: line('test.sending'),
    nothing: line('test.nothing'),
    failed: line('test.failed'),
} as const;

/** The name the workspace lists this phone by, said in the workspace's devices. */
export const phoneLabelLine = (label: string, workspace: string) => line('phone-label', { label, workspace });

/**
 * Show-text was kept, but the phone's notifications didn't take it: they keep
 * the old setting until Socio next starts, which hands it over again.
 */
export const SHOW_TEXT_PENDING = line('show-text-pending');

export const LOADING = line('loading');
export const SAVE_FAILED = line('save-failed');
export const LOAD_FAILED = line('load-failed');
export const NO_ANSWER = settings('requests.no-answer');
export const TRY_AGAIN = line('try-again');

/** Why a request can't go now, in the screen's words (Settings' Language says them too). */
export const BLOCK_COPY: Readonly<Record<NotificationSettingsBlock, Words>> = {
    offline: settings('requests.offline'),
    away: settings('requests.offline'),
    'sign-in': settings('requests.sign-in'),
    update: settings('requests.update'),
};

/** What an outcome says on screen, or null when it worked (or another request is going). */
export function outcomeCopy(outcome: NotificationSettingsOutcome<unknown>, failed: Words): Words | null {
    switch (outcome.kind) {
        case 'done':
        case 'busy':
            return null;
        case 'blocked':
            return BLOCK_COPY[outcome.reason];
        case 'no-answer':
            return NO_ANSWER;
        case 'refused':
            return outcome.reason === 'http-401' ? BLOCK_COPY['sign-in'] : failed;
    }
}

/** One channel as the screen draws it. */
export interface ChannelRow {
    readonly id: string;
    readonly label: string;
    readonly enabled: boolean;
    readonly content: NotificationContent;
    /** Where it goes ("Goes to Pixel, Firefox on Mac."), or why it reaches nowhere (the server's note, as it is). */
    readonly reaches: Words | string;
    readonly testID: string;
}

/** The channels as listed, in the server's order. */
export function channelRows(channels: readonly NotificationChannelView[]): ChannelRow[] {
    return channels.map((channel) => ({
        id: channel.id,
        label: channel.label,
        enabled: channel.enabled,
        content: channel.content,
        reaches:
            channel.targets.length > 0
                ? line('goes-to', { targets: channel.targets.map((target) => target.label) })
                : (channel.note ?? line('nowhere')),
        testID: `notifications-channel-${channel.id}`,
    }));
}

/** The channels with one change shown at once, before the server answers. */
export function withChange(
    channels: readonly NotificationChannelView[],
    id: string,
    change: Partial<Pick<NotificationChannelView, 'enabled' | 'content'>>,
): NotificationChannelView[] {
    return channels.map((channel) => (channel.id === id ? { ...channel, ...change } : channel));
}

/** This phone's label as the server lists it on the push channel (its subscription), or null. */
export function thisPhoneLabel(
    channels: readonly NotificationChannelView[],
    subscriptionId: string | null,
): string | null {
    if (subscriptionId === null) {
        return null;
    }
    const push = channels.find((channel) => channel.id === 'push');
    return push?.targets.find((target) => target.id === subscriptionId)?.label ?? null;
}

/** Whether the person hides their presence in rooms (the web's `roomPresence`, shown unless 'hidden'). */
export const presenceHidden = (preferences: UserPreferences | undefined) => preferences?.roomPresence === 'hidden';

/** "Push notifications (2 sent)", "Telegram (1 failed)". */
const reportLine = (channel: string, sent: number, failed: number): Words =>
    line('test.report', {
        channel,
        counts: [
            ...(sent > 0 ? [line('test.sent-count', { count: sent })] : []),
            ...(failed > 0 ? [line('test.failed-count', { count: failed })] : []),
        ],
    });

/** What the test's answer says, the web's words. */
export function testLine(reports: readonly TestReport[], channels: readonly NotificationChannelView[]): Words {
    const label = (id: string) => channels.find((channel) => channel.id === id)?.label ?? id;
    const reached = reports.filter((report) => report.sent > 0 || report.failed > 0);
    return reached.length === 0
        ? TEST_COPY.nothing
        : line('test.sent', {
              reports: reached.map((report) => reportLine(label(report.channel), report.sent, report.failed)),
          });
}
