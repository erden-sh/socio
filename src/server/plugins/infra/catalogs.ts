import type { DatabaseSync } from 'node:sqlite';

/** One catalog an admin added (plugins migration 6, socio-7). */
export interface AdminCatalogRow {
    id: string;
    position: number;
    url: string;
    /** The Socio Secret holding its bearer token, by name; never the token. */
    secretName: string | null;
    addedBy: string;
    addedAt: number;
}

/**
 * `plugin_catalogs`: the catalogs admins add, in their order. Writes run
 * inside the caller's `transaction()`. A database without the table (a test
 * without the plugins' migrations) has none.
 */
export class SqlitePluginCatalogs {
    constructor(private db: DatabaseSync) {}

    exists() {
        return !!this.db
            .prepare("SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name='plugin_catalogs'")
            .get();
    }

    list(): AdminCatalogRow[] {
        if (!this.exists()) {
            return [];
        }
        return this.db
            .prepare(
                'SELECT id, position, url, secretName, addedBy, addedAt FROM plugin_catalogs ORDER BY position, addedAt, id',
            )
            .all() as unknown as AdminCatalogRow[];
    }

    insert(row: AdminCatalogRow) {
        this.db
            .prepare(
                'INSERT INTO plugin_catalogs (id, position, url, secretName, addedBy, addedAt) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .run(row.id, row.position, row.url, row.secretName, row.addedBy, row.addedAt);
    }

    delete(id: string) {
        this.db.prepare('DELETE FROM plugin_catalogs WHERE id=?').run(id);
    }

    setPosition(id: string, position: number) {
        this.db.prepare('UPDATE plugin_catalogs SET position=? WHERE id=?').run(position, id);
    }
}
