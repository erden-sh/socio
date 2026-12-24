/**
 * Each install's adopted manifests (socio-173), add-only: a row per install,
 * update and rollback, so **Roll back** can go back to the manifest an
 * install ran before its last update, and the plugins tick can roll back an
 * update the setting installed that isn't running. Rows are never changed or
 * deleted; every read is scoped to the install (`installedAt`), so a
 * reinstall never goes back to an earlier install's manifests. And the
 * plugins whose Install updates automatically was turned off after a second
 * automatic rollback within 7 days (`plugin_auto_update_stops`).
 */
import type { DatabaseSync } from 'node:sqlite';

import { PINNED_IMAGE } from '@socio/shared/plugins/plugin-service';
import type { PluginHistoryEntry } from '@socio/shared/plugins/plugin-update';
import type { PluginManifest } from '@socio/shared/plugins/plugins';

export type HistoryHow = PluginHistoryEntry['how'];

export interface HistoryRow {
    seq: number;
    pluginId: string;
    installedAt: number;
    version: string;
    image: string | null;
    revision: string;
    manifest: PluginManifest;
    how: HistoryHow;
    actor: string;
    /** The row it replaced: set on updates and rollbacks only. */
    fromSeq: number | null;
    /** The names (never the values) of the settings it deleted. */
    removedSettings: string[];
    /** Whether the version it replaced had a running task when it was adopted (updates the setting installed). */
    priorRunning: number | null;
    /** A rollback's why. */
    reason: string | null;
    adoptedAt: number;
}

export type HistoryInsert = Omit<HistoryRow, 'seq' | 'fromSeq' | 'removedSettings' | 'priorRunning' | 'reason'> &
    Partial<Pick<HistoryRow, 'fromSeq' | 'removedSettings' | 'priorRunning' | 'reason'>>;

/** The hows a rollback starts from: an update. A rollback is never rolled back. */
export const UPDATE_HOWS: ReadonlySet<HistoryHow> = new Set(['update', 'site', 'auto']);
export const ROLLBACK_HOWS: ReadonlySet<HistoryHow> = new Set(['rollback', 'auto-rollback']);

/** Two automatic rollbacks this close (inclusive) turn Install updates automatically off. */
export const AUTO_ROLLBACK_STOP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface RawRow extends Omit<HistoryRow, 'manifest' | 'removedSettings'> {
    manifest: string;
    removedSettings: string;
}

const parse = <T>(text: string, fallback: T): T => {
    try {
        return JSON.parse(text) as T;
    } catch {
        return fallback;
    }
};

const toRow = (raw: RawRow): HistoryRow => ({
    ...raw,
    manifest: parse(raw.manifest, {} as PluginManifest),
    removedSettings: parse(raw.removedSettings, [] as string[]),
});

/** The image digest (`sha256:…`) a ref pins, lowercased. */
export const pinnedDigest = (image: string | null | undefined) =>
    image && PINNED_IMAGE.test(image) ? image.slice(image.lastIndexOf('@') + 1).toLowerCase() : undefined;

export class PluginHistory {
    constructor(private db: DatabaseSync) {}

    /** False before the v9 migration (a test database without it). */
    exists() {
        return !!this.db
            .prepare("SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='plugin_manifest_history'")
            .get();
    }

    insert(row: HistoryInsert) {
        const result = this.db
            .prepare(
                'INSERT INTO plugin_manifest_history(pluginId, installedAt, version, image, revision, manifest, how, actor, fromSeq, removedSettings, priorRunning, reason, adoptedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            )
            .run(
                row.pluginId,
                row.installedAt,
                row.version,
                row.image,
                row.revision,
                JSON.stringify(row.manifest),
                row.how,
                row.actor,
                row.fromSeq ?? null,
                JSON.stringify(row.removedSettings ?? []),
                row.priorRunning ?? null,
                row.reason ?? null,
                row.adoptedAt,
            );
        return Number(result.lastInsertRowid);
    }

    latest(id: string, installedAt: number) {
        const raw = this.db
            .prepare(
                'SELECT * FROM plugin_manifest_history WHERE pluginId=? AND installedAt=? ORDER BY seq DESC LIMIT 1',
            )
            .get(id, installedAt) as RawRow | undefined;
        return raw && toRow(raw);
    }

    row(seq: number) {
        const raw = this.db.prepare('SELECT * FROM plugin_manifest_history WHERE seq=?').get(seq) as RawRow | undefined;
        return raw && toRow(raw);
    }

    recent(id: string, installedAt: number, limit = 10) {
        return (
            this.db
                .prepare(
                    'SELECT * FROM plugin_manifest_history WHERE pluginId=? AND installedAt=? ORDER BY seq DESC LIMIT ?',
                )
                .all(id, installedAt, limit) as unknown as RawRow[]
        ).map(toRow);
    }

    /**
     * The row for the manifest an install runs now (`revision`): the latest
     * one when it is that, else a new `observed` row (a change this build
     * didn't record: an older build's update, a registry move). Call it
     * inside a `transaction()`.
     */
    current(install: { id: string; installedAt: number; manifest: PluginManifest }, revision: string, at = Date.now()) {
        const latest = this.latest(install.id, install.installedAt);
        if (latest?.revision === revision) {
            return latest;
        }
        const seq = this.insert({
            pluginId: install.id,
            installedAt: install.installedAt,
            version: install.manifest.version,
            image: install.manifest.service?.image ?? null,
            revision,
            manifest: install.manifest,
            how: latest ? 'observed' : 'baseline',
            actor: 'system',
            adoptedAt: at,
        });
        return this.row(seq)!;
    }

    /**
     * The versions and image digests this install was rolled back from
     * (manually or not): the plugins tick never installs them again on its
     * own (socio-173).
     */
    rolledBackFrom(id: string, installedAt: number) {
        const rows = this.db
            .prepare(
                `SELECT old.version AS version, old.image AS image FROM plugin_manifest_history AS back
                 JOIN plugin_manifest_history AS old ON old.seq = back.fromSeq
                 WHERE back.pluginId=? AND back.installedAt=? AND back.how IN ('rollback','auto-rollback')`,
            )
            .all(id, installedAt) as Array<{ version: string; image: string | null }>;
        return rows;
    }

    /** Whether `manifest` is a version or an image this install was rolled back from. */
    isRolledBack(id: string, installedAt: number, manifest: PluginManifest) {
        const digest = pinnedDigest(manifest.service?.image);
        return this.rolledBackFrom(id, installedAt).some(
            (row) => row.version === manifest.version || (digest !== undefined && pinnedDigest(row.image) === digest),
        );
    }

    /** When this install was rolled back automatically, oldest first. */
    autoRollbacks(id: string, installedAt: number) {
        return (
            this.db
                .prepare(
                    "SELECT adoptedAt FROM plugin_manifest_history WHERE pluginId=? AND installedAt=? AND how='auto-rollback' ORDER BY seq",
                )
                .all(id, installedAt) as Array<{ adoptedAt: number }>
        ).map((row) => row.adoptedAt);
    }

    /** Install updates automatically, turned off by the second automatic rollback within 7 days; undefined otherwise. */
    stop(id: string) {
        return this.db.prepare('SELECT stoppedAt, reason FROM plugin_auto_update_stops WHERE pluginId=?').get(id) as
            | { stoppedAt: number; reason: string }
            | undefined;
    }

    /**
     * The 7-day guard, inside the automatic rollback's own transaction:
     * when this install's last two automatic rollbacks are at most 7 days
     * apart (inclusive), Install updates automatically is turned off and the
     * stop recorded, together, so neither a crash nor an admin's change can
     * leave one without the other. Answers the reason when it turned the
     * setting off; undefined when the guard didn't apply or it was off.
     */
    guardInTransaction(id: string, installedAt: number) {
        const times = this.autoRollbacks(id, installedAt);
        const last = times.at(-1);
        const before = times.at(-2);
        if (last === undefined || before === undefined || last - before > AUTO_ROLLBACK_STOP_WINDOW_MS) {
            return undefined;
        }
        const off = this.db.prepare('DELETE FROM plugin_update_policies WHERE pluginId=?').run(id);
        if (!Number(off.changes)) {
            return undefined;
        }
        const reason = `rolled back automatically twice within 7 days (${new Date(before).toISOString()}, ${new Date(last).toISOString()})`;
        this.db
            .prepare(
                'INSERT INTO plugin_auto_update_stops(pluginId, stoppedAt, reason) VALUES (?, ?, ?) ON CONFLICT(pluginId) DO UPDATE SET stoppedAt=excluded.stoppedAt, reason=excluded.reason',
            )
            .run(id, last, reason);
        return reason;
    }

    /**
     * For `/metrics` (socio-173): each installed plugin's last automatic
     * rollback (this install's), and whether the 7-day guard turned its
     * automatic updates off.
     */
    metrics(installed: ReadonlyArray<{ id: string; installedAt: number }>) {
        if (!this.exists()) {
            return [];
        }
        return installed.map((row) => {
            const last = this.db
                .prepare(
                    "SELECT MAX(adoptedAt) AS at FROM plugin_manifest_history WHERE pluginId=? AND installedAt=? AND how='auto-rollback'",
                )
                .get(row.id, row.installedAt) as { at: number | null } | undefined;
            return {
                pluginId: row.id,
                ...(typeof last?.at === 'number' ? { lastAutoRollbackAt: last.at } : {}),
                autoUpdateStopped: !!this.stop(row.id),
            };
        });
    }
}
