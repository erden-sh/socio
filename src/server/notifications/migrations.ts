import type { SchemaSet } from '@socio/data/migrate';
import { MODULE_IDS } from '@socio/shared/modules';

/**
 * Notifications (CB-114):
 * - `notification_push_subscriptions`: each browser a person turned push on
 *   in. `device` is a short label from its browser ("Edge on Windows").
 * - `notifications`: each one a Dot sent (or a person's test, without a
 *   Dot), what its limits count and its audit; `presence` is what the
 *   server judged: the person was looking at the chat, elsewhere in the
 *   brain, or away.
 * - `notification_deliveries`: per channel and target, how it went.
 * - `notification_in_app`: shown as a toast while the person is in the app;
 *   `words` (4) holds a notice from the app's words by key, written in the
 *   reader's language when it is shown.
 * - `notification_images`: an image's bytes behind a random token, for
 *   7 days.
 * - `notification_settings`: the sealed Web Push key pair.
 * - `notification_push_subscriptions.app` (5): the app a subscription
 *   belongs to when not Socio's own (`factory`): only that plugin's notices
 *   go to it.
 * - `notification_approval_pushes`: each approval's push to its person,
 *   claimed once: whether its waiting push went out (`pushedAt`) and how
 *   it was settled (`resolution`, `resolvedAt`), so a retry, a restart or
 *   a second runtime never sends either twice. Kept 30 days.
 */
export const notificationsSchema: SchemaSet = {
    id: MODULE_IDS.notifications,
    migrations: [
        {
            version: 1,
            name: 'notifications',
            up: `CREATE TABLE notification_push_subscriptions(id TEXT PRIMARY KEY, userId TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, device TEXT NOT NULL, createdAt INTEGER NOT NULL, lastSentAt INTEGER, failures INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX notification_push_subscriptions_user ON notification_push_subscriptions(userId);
      CREATE TABLE notifications(id TEXT PRIMARY KEY, userId TEXT NOT NULL, dotId TEXT, threadId TEXT, trigger TEXT NOT NULL, causeId TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, link TEXT NOT NULL, imageToken TEXT, presence TEXT NOT NULL CHECK(presence IN ('present','in_app','away')), createdAt INTEGER NOT NULL);
      CREATE INDEX notifications_dot ON notifications(dotId, userId, createdAt);
      CREATE INDEX notifications_user ON notifications(userId, createdAt);
      CREATE TABLE notification_deliveries(notificationId TEXT NOT NULL, channel TEXT NOT NULL, target TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('sent','gone','failed')), error TEXT, at INTEGER NOT NULL);
      CREATE INDEX notification_deliveries_notification ON notification_deliveries(notificationId);
      CREATE TABLE notification_in_app(id TEXT PRIMARY KEY, userId TEXT NOT NULL, notificationId TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, link TEXT NOT NULL, createdAt INTEGER NOT NULL, seenAt INTEGER);
      CREATE INDEX notification_in_app_unseen ON notification_in_app(userId, createdAt) WHERE seenAt IS NULL;
      CREATE TABLE notification_images(token TEXT PRIMARY KEY, userId TEXT NOT NULL, mediaType TEXT NOT NULL, bytes BLOB NOT NULL, expiresAt INTEGER NOT NULL);
      CREATE INDEX notification_images_expiry ON notification_images(expiresAt);
      CREATE TABLE notification_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
        },
        {
            version: 2,
            name: 'notification retention indexes',
            up: `CREATE INDEX notification_deliveries_time ON notification_deliveries(at);
        CREATE INDEX notifications_time ON notifications(createdAt);
        CREATE INDEX notification_in_app_time ON notification_in_app(createdAt);`,
        },
        {
            // The pushes for approvals waiting for their person, and the one
            // that replaces each when it is settled.
            version: 3,
            name: 'approval pushes',
            phase: 'expand',
            up: `CREATE TABLE notification_approval_pushes(approvalId TEXT PRIMARY KEY CHECK(length(approvalId) > 0), userId TEXT NOT NULL CHECK(length(userId) > 0), createdAt INTEGER NOT NULL, pushedAt INTEGER, resolution TEXT CHECK(resolution IN ('approved','denied','expired')), resolvedAt INTEGER);
        CREATE INDEX notification_approval_pushes_time ON notification_approval_pushes(createdAt);`,
        },
        {
            // A notice from the app keeps its words by key (`words.ts`), so it
            // is written in its reader's language when shown.
            version: 4,
            name: 'in-app notice words',
            phase: 'expand',
            compatible:
                'It adds a nullable column: an older build never reads it and still shows title and body, which the newer one keeps writing in the recipient’s language at the time.',
            up: `ALTER TABLE notification_in_app ADD COLUMN words TEXT;`,
        },
        {
            // A push subscription an app other than Socio's own made (the
            // Factory app): it gets only that plugin's notices.
            version: 5,
            name: 'push subscription app',
            phase: 'expand',
            compatible:
                'It adds a nullable column: an older build never reads it, so it sends every notice to every subscription, the Factory app’s included, as it did before.',
            up: `ALTER TABLE notification_push_subscriptions ADD COLUMN app TEXT;`,
        },
    ],
};
