import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type {
    ChannelPreference,
    NotificationChannelView,
    NotificationContent,
    NotificationPreferences,
    NotificationTarget,
} from '@socio/shared/notifications';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { useShell } from '../../shell/shell-context';
import { RoomNotificationsCard } from '../rooms/RoomNotifySettings';

import { SettingsCard } from './AccountSettings';
import { IssueSubscriptionsSection } from './IssueSubscriptionsSection';
import { settingsPath } from './sections';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

/** `GET /api/notifications/channels`. */
export interface ChannelsAnswer {
    channels: NotificationChannelView[];
    /** The server's key browsers subscribe with (base64url). */
    pushKey: string;
}
/** `POST /api/notifications/test`: per channel that's on and reaches somewhere. */
interface TestAnswer {
    channels: { channel: string; sent: number; failed: number }[];
}

/**
 * `localStorage` key: this browser's push subscription as the server knows
 * it (`{endpoint, id}`). The channel's targets carry no endpoints, so this
 * is how the page knows which device is this browser.
 */
export const PUSH_TARGET_KEY = 'socio:push-target';

const CONTENT_CHOICES = [
    {
        value: 'message',
        label: 'settings.notifications:content.message',
        note: 'settings.notifications:content.messageNote',
    },
    {
        value: 'private',
        label: 'settings.notifications:content.private',
        note: 'settings.notifications:content.privateNote',
    },
] as const satisfies readonly { value: NotificationContent; label: string; note: string }[];

/**
 * The channels this client has words for, by channel id: their names in the
 * reader's language. A channel a newer server adds (a module's own) keeps the
 * name the server gives it until it has words here.
 */
const CHANNEL_NAMES = {
    push: 'settings.notifications:channelName.push',
    telegram: 'settings.notifications:channelName.telegram',
} as const;
const knownChannel = (id: string): id is keyof typeof CHANNEL_NAMES => Object.hasOwn(CHANNEL_NAMES, id);

/** A channel's name: this client's words for a channel it knows, else the server's label. */
function useChannelName() {
    const { t } = useTranslation(['settings.notifications']);
    return (channel: Pick<NotificationChannelView, 'id' | 'label'>) =>
        knownChannel(channel.id) ? t(CHANNEL_NAMES[channel.id]) : channel.label;
}

/**
 * Why a channel reaches nowhere, by the server's code (`noteCode`): this
 * client's words for a code it knows, else the server's English `note`.
 */
const CHANNEL_NOTES = {
    'push.no_devices': 'settings.notifications:channelNote.noDevices',
    'telegram.not_linked': 'settings.notifications:channelNote.telegramNotLinked',
    'telegram.offline': 'settings.notifications:channelNote.telegramOffline',
} as const;
/** A target the server names in its own words (`labelCode`), by code. */
const TARGET_LABELS = {
    'telegram.unnamed': 'settings.notifications:targetName.telegramUnnamed',
} as const;

/** A channel's note and its targets' names in the reader's language, where this client has the words. */
function useChannelWords() {
    const { t } = useTranslation(['settings.notifications']);
    return {
        note: (channel: Pick<NotificationChannelView, 'note' | 'noteCode'>) =>
            channel.noteCode && Object.hasOwn(CHANNEL_NOTES, channel.noteCode)
                ? t(CHANNEL_NOTES[channel.noteCode])
                : channel.note,
        target: (target: NotificationTarget) =>
            target.labelCode && Object.hasOwn(TARGET_LABELS, target.labelCode)
                ? t(TARGET_LABELS[target.labelCode])
                : target.label,
    };
}

/** Where push can't be turned on here, and why; `ready` where it can. */
export type PushSupport = 'ready' | 'ios' | 'unsupported' | 'denied';

/** Why push can't be turned on here, by reason: keys of `settings.notifications`. */
export const PUSH_MESSAGES = {
    ios: 'settings.notifications:push.ios',
    unsupported: 'settings.notifications:push.unsupported',
    denied: 'settings.notifications:push.denied',
} as const satisfies Record<Exclude<PushSupport, 'ready'>, string>;

/** The page runs as the installed app (Home Screen, or installed from the browser). */
export const installedApp = () =>
    globalThis.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** An iPhone or iPad; iPadOS's Safari says it's a Mac with a touch screen. */
const appleMobile = () =>
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/**
 * Whether this browser can turn push on: iPhone and iPad only in the
 * installed app (Safari's tabs have no push), other browsers with a
 * service worker, `PushManager` and `Notification`, and not after the
 * person blocked the site's notifications.
 */
export function pushSupport(): PushSupport {
    const capable = 'serviceWorker' in navigator && 'PushManager' in globalThis && 'Notification' in globalThis;
    if (appleMobile() && (!installedApp() || !capable)) {
        return 'ios';
    }
    if (!capable) {
        return 'unsupported';
    }
    if (Notification.permission === 'denied') {
        return 'denied';
    }
    return 'ready';
}

/** A base64url key as bytes (`applicationServerKey`). */
export function keyBytes(base64url: string) {
    const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

const sameKey = (key: ArrayBuffer | null | undefined, want: Uint8Array) => {
    if (!key) {
        return false;
    }
    const have = new Uint8Array(key);
    return have.length === want.length && have.every((b, i) => b === want[i]);
};

function storedTarget(): { endpoint: string; id: string } | undefined {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(PUSH_TARGET_KEY) ?? 'null');
        const target = value as { endpoint?: unknown; id?: unknown } | null;
        return typeof target?.endpoint === 'string' && typeof target.id === 'string'
            ? { endpoint: target.endpoint, id: target.id }
            : undefined;
    } catch {
        return undefined;
    }
}
function storeTarget(target: { endpoint: string; id: string } | undefined) {
    try {
        if (target) {
            localStorage.setItem(PUSH_TARGET_KEY, JSON.stringify(target));
        } else {
            localStorage.removeItem(PUSH_TARGET_KEY);
        }
    } catch {
        // Without storage the page can't tell this browser apart; it still works.
    }
}

/** This browser's service worker registration: the one entry.client.tsx made, or a new one. */
async function registration() {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (!existing) {
        await navigator.serviceWorker.register('/sw.js');
    }
    return navigator.serviceWorker.ready;
}

/** This browser's push subscription now, if any (no prompt, no new worker). */
async function currentSubscription() {
    const existing = await navigator.serviceWorker.getRegistration('/');
    return (await existing?.pushManager.getSubscription()) ?? null;
}

/**
 * Turns push on in this browser: asks for permission, subscribes with the
 * server's key (again, if the browser's subscription was made for an
 * older one), and adds it to the person's devices. Returns the device.
 */
async function subscribeHere(pushKey: string, refusals: { denied: string; notAllowed: string }) {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
        throw new Error(permission === 'denied' ? refusals.denied : refusals.notAllowed);
    }
    const worker = await registration();
    const key = keyBytes(pushKey);
    let subscription = await worker.pushManager.getSubscription();
    if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = null;
    }
    subscription ??= await worker.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
    });
    const device = await api<{ id: string; label: string }>('/notifications/push/subscriptions', 'POST', {
        ...subscription.toJSON(),
        installed: installedApp(),
    });
    storeTarget({ endpoint: subscription.endpoint, id: device.id });
    return device;
}

/**
 * Settings → Account → Notifications (CB-114): where Dots' notifications
 * reach this person. Each channel is on or off and shows the message or
 * only "<Dot> needs you"; every change saves the whole choice at once
 * (`PATCH /api/preferences`, which replaces `notifications`). Push lists
 * the person's browsers and apps and turns push on in this one; Telegram
 * reaches the linked account. A test goes to every channel that's on.
 * Nothing is sent while the person is using the brain: then a Dot's
 * notification shows here as a toast instead (in-app-notices.ts).
 */
export function NotificationsSection({ telegram }: { telegram: boolean }) {
    const { t } = useTranslation(['settings.notifications']);
    const channelName = useChannelName();
    const { workspace, mutate } = useShell();
    const errorText = useErrorText(['notifications']);
    const [answer, setAnswer] = useState<ChannelsAnswer>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');
    // This browser: whether push can be turned on, and its subscription's
    // endpoint (null: none). Read after hydration; the server can't know.
    const [support, setSupport] = useState<PushSupport>();
    const [endpoint, setEndpoint] = useState<string | null>(null);
    const [pushError, setPushError] = useState('');
    const [tested, setTested] = useState<string>();
    const load = useCallback(
        () =>
            api<ChannelsAnswer>('/notifications/channels')
                .then((next) => {
                    setAnswer(next);
                    setError('');
                })
                .catch((e) => setError(errorText(e, t('settings.notifications:loadFailed')))),
        [t, errorText],
    );
    const readBrowser = useCallback(async () => {
        const next = pushSupport();
        setSupport(next);
        if (next !== 'ready') {
            return;
        }
        const subscription = await currentSubscription().catch(() => null);
        setEndpoint(subscription?.endpoint ?? null);
    }, []);
    useEffect(() => {
        void load();
        void readBrowser();
    }, [load, readBrowser]);

    /** Saves one channel's change with the rest as they are. */
    const save = async (channel: string, change: Partial<ChannelPreference>) => {
        if (!answer) {
            return;
        }
        const all: NotificationPreferences = {
            // Kept for channels this server doesn't list right now.
            ...workspace.preferences?.notifications,
            ...Object.fromEntries(
                answer.channels.map((item) => [item.id, { enabled: item.enabled, content: item.content }]),
            ),
        };
        all[channel] = { ...all[channel]!, ...change };
        const previous = answer;
        setAnswer({
            ...answer,
            channels: answer.channels.map((item) => (item.id === channel ? { ...item, ...change } : item)),
        });
        setBusy(`save:${channel}`);
        if (await mutate('/preferences', 'PATCH', { notifications: all })) {
            toast.success(t('settings.notifications:saved'));
        } else {
            setAnswer(previous);
        }
        setBusy('');
    };

    const turnOn = async () => {
        if (!answer) {
            return;
        }
        setBusy('push:on');
        setPushError('');
        try {
            await subscribeHere(answer.pushKey, {
                denied: t(PUSH_MESSAGES.denied),
                notAllowed: t('settings.notifications:push.notAllowed'),
            });
            toast.success(t('settings.notifications:push.turnedOn'));
        } catch (e) {
            // The server's refusals are ApiErrors, in the reader's language;
            // the browser's are DOMExceptions ("Registration failed …").
            const message = (e as { message?: unknown } | null)?.message;
            setPushError(
                e instanceof ApiError
                    ? errorText(e, t('settings.notifications:push.turnOnFailed'))
                    : typeof message === 'string' && message
                      ? message
                      : t('settings.notifications:push.turnOnFailed'),
            );
        }
        await readBrowser();
        await load();
        setBusy('');
    };

    const remove = async (id: string) => {
        setBusy(`remove:${id}`);
        try {
            await api(`/notifications/push/subscriptions/${encodeURIComponent(id)}`, 'DELETE');
            // This browser's own: stop its subscription too.
            if (storedTarget()?.id === id) {
                storeTarget(undefined);
                const subscription = await currentSubscription().catch(() => null);
                await subscription?.unsubscribe().catch(() => undefined);
                setEndpoint(null);
            }
            toast.success(t('settings.notifications:push.removed'));
        } catch (e) {
            setError(errorText(e, t('settings.notifications:push.removeFailed')));
        }
        await load();
        setBusy('');
    };

    const test = async () => {
        setBusy('test');
        setTested(undefined);
        try {
            const result = await api<TestAnswer>('/notifications/test', 'POST', {});
            const label = (id: string) => {
                const channel = answer?.channels.find((item) => item.id === id);
                return channelName(channel ?? { id, label: id });
            };
            const reached = result.channels.filter((report) => report.sent || report.failed);
            // "Push notifications (2 sent)", "Telegram (1 sent, 1 failed)".
            const line = (report: TestAnswer['channels'][number]) =>
                t('settings.notifications:test.channel', {
                    channel: label(report.channel),
                    counts: [
                        report.sent ? t('settings.notifications:test.sentCount', { count: report.sent }) : '',
                        report.failed ? t('settings.notifications:test.failedCount', { count: report.failed }) : '',
                    ].filter(Boolean),
                });
            setTested(
                reached.length
                    ? t('settings.notifications:test.sent', { channels: reached.map(line) })
                    : t('settings.notifications:test.none'),
            );
        } catch (e) {
            setTested(errorText(e, t('settings.notifications:test.failed')));
        }
        setBusy('');
    };

    if (!answer) {
        return (
            <SettingsCard>
                <section className="grid gap-2" data-slot="notifications">
                    <h3 className="font-medium">{t('settings.notifications:title')}</h3>
                    {error ? (
                        <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert">
                            {error}
                        </p>
                    ) : (
                        <p className="text-muted-foreground">{t('settings.notifications:loading')}</p>
                    )}
                </section>
            </SettingsCard>
        );
    }

    const mine = storedTarget();
    const pushOnHere = (channel: NotificationChannelView) =>
        !!endpoint && mine?.endpoint === endpoint && channel.targets.some((target) => target.id === mine.id);

    return (
        <>
            <SettingsCard>
                <section className="grid gap-2" data-slot="notifications-intro">
                    <h3 className="font-medium">{t('settings.notifications:title')}</h3>
                    <p className="text-muted-foreground">{t('settings.notifications:intro')}</p>
                    {error && (
                        <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert">
                            {error}
                        </p>
                    )}
                </section>
            </SettingsCard>
            {answer.channels.map((channel) => (
                <SettingsCard key={channel.id}>
                    <section className="grid gap-3" data-slot="notification-channel" data-channel={channel.id}>
                        <div className="flex items-center gap-3">
                            <h3 className="font-medium">{channelName(channel)}</h3>
                            <label className="ml-auto flex items-center gap-2 text-muted-foreground">
                                {channel.enabled
                                    ? t('settings.notifications:channel.on')
                                    : t('settings.notifications:channel.off')}
                                <Switch
                                    aria-label={t('settings.notifications:channel.switch', {
                                        channel: channelName(channel),
                                    })}
                                    checked={channel.enabled}
                                    disabled={!!busy}
                                    onCheckedChange={(enabled) => void save(channel.id, { enabled })}
                                />
                            </label>
                        </div>
                        <fieldset className="grid gap-2">
                            <legend className="mb-1 text-muted-foreground">
                                {t('settings.notifications:channel.shows')}
                            </legend>
                            {CONTENT_CHOICES.map((choice) => (
                                <label key={choice.value} className="flex items-start gap-2">
                                    <input
                                        type="radio"
                                        name={`notification-content-${channel.id}`}
                                        data-slot="radio"
                                        className="mt-1"
                                        value={choice.value}
                                        checked={channel.content === choice.value}
                                        disabled={!!busy}
                                        onChange={() => void save(channel.id, { content: choice.value })}
                                    />
                                    <span>
                                        <span className="font-medium">{t(choice.label)}</span>
                                        <span className="block text-muted-foreground">{t(choice.note)}</span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        {channel.id === 'push' ? (
                            <PushDevices
                                channel={channel}
                                support={support}
                                onHere={pushOnHere(channel)}
                                busy={busy}
                                error={pushError}
                                onTurnOn={() => void turnOn()}
                                onRemove={(id) => void remove(id)}
                            />
                        ) : (
                            <Targets channel={channel} telegram={telegram} />
                        )}
                    </section>
                </SettingsCard>
            ))}
            <SettingsCard>
                <section className="grid gap-2" data-slot="notification-test">
                    <h3 className="font-medium">{t('settings.notifications:test.title')}</h3>
                    <p className="text-muted-foreground">{t('settings.notifications:test.description')}</p>
                    <div>
                        <Button variant="outline" disabled={!!busy} onClick={() => void test()}>
                            {busy === 'test'
                                ? t('settings.notifications:test.sending')
                                : t('settings.notifications:test.send')}
                        </Button>
                    </div>
                    {tested && (
                        <p className="text-muted-foreground" data-slot="test-result">
                            {tested}
                        </p>
                    )}
                </section>
            </SettingsCard>
            <RoomNotificationsCard />
            <IssueSubscriptionsSection />
        </>
    );
}

/** Push's devices, each removable, and turning push on in this browser. */
function PushDevices({
    channel,
    support,
    onHere,
    busy,
    error,
    onTurnOn,
    onRemove,
}: {
    channel: NotificationChannelView;
    support: PushSupport | undefined;
    onHere: boolean;
    busy: string;
    error: string;
    onTurnOn: () => void;
    onRemove: (id: string) => void;
}) {
    const { t } = useTranslation(['settings.notifications']);
    const words = useChannelWords();
    return (
        <div className="grid gap-2" data-slot="push-devices">
            <h4 className="font-medium">{t('settings.notifications:push.devices')}</h4>
            {channel.targets.length ? (
                <ul className="grid gap-2">
                    {channel.targets.map((target) => (
                        <li key={target.id} className="flex items-center gap-2" data-slot="push-device">
                            <span className="min-w-0 flex-1 truncate">{target.label}</span>
                            <Button
                                variant="outline"
                                size="sm"
                                aria-label={t('settings.notifications:push.removeLabel', { device: target.label })}
                                disabled={!!busy}
                                onClick={() => onRemove(target.id)}
                            >
                                {t('settings.notifications:push.remove')}
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : (
                channel.note && <p className="text-muted-foreground">{words.note(channel)}</p>
            )}
            {support === undefined ? null : support !== 'ready' ? (
                <p
                    className="rounded-lg bg-muted p-3 text-muted-foreground"
                    data-slot="push-unavailable"
                    data-reason={support}
                >
                    {t(PUSH_MESSAGES[support])}
                </p>
            ) : onHere ? (
                <p className="text-muted-foreground" data-slot="push-here">
                    {t('settings.notifications:push.here')}
                </p>
            ) : (
                <div>
                    <Button disabled={!!busy} onClick={onTurnOn}>
                        {busy === 'push:on'
                            ? t('settings.notifications:push.turningOn')
                            : t('settings.notifications:push.turnOn')}
                    </Button>
                </div>
            )}
            {error && (
                <p className="rounded-lg bg-destructive/10 p-3 text-destructive" role="alert" data-slot="push-error">
                    {error}
                </p>
            )}
        </div>
    );
}

/** Another channel's targets, or why it reaches nowhere yet. */
function Targets({ channel, telegram }: { channel: NotificationChannelView; telegram: boolean }) {
    const { t } = useTranslation(['settings.notifications']);
    const words = useChannelWords();
    if (channel.targets.length) {
        return (
            <p className="text-muted-foreground">
                {t('settings.notifications:channel.goesTo', { targets: channel.targets.map(words.target) })}
            </p>
        );
    }
    return (
        <p className="text-muted-foreground" data-slot="channel-note">
            {words.note(channel) ?? t('settings.notifications:channel.nowhere')}
            {channel.id === 'telegram' && telegram && (
                <>
                    {' '}
                    <Link to={settingsPath('telegram')} className="text-foreground underline underline-offset-4">
                        {t('settings.notifications:channel.telegramSettings')}
                    </Link>
                </>
            )}
        </p>
    );
}
