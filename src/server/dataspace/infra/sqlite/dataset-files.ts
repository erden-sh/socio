import { and, eq, inArray } from 'drizzle-orm';

import type { DatasetFileRepository } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataDatasetFiles as d } from './schema.js';

/** SQLite's limit on bound parameters is far above this; a cell holds at most 500 ids. */
const CHUNK = 500;

/** Datasets' attachment namespaces (CB-451): the files uploaded to each. */
export class SqliteDatasetFiles extends SqliteRepository implements DatasetFileRepository {
    add(row: { datasetId: string; fileId: string; addedBy: string; addedAt: number }) {
        // Its own unit of work (or the caller's): never inside another request's transaction.
        return this.write('add dataset file', async () => {
            await this.db.insert(d).values(row).onConflictDoNothing();
        });
    }

    within(datasetId: string, fileIds: readonly string[]): Set<string> {
        const found = new Set<string>();
        const unique = [...new Set(fileIds)];
        for (let at = 0; at < unique.length; at += CHUNK) {
            const part = unique.slice(at, at + CHUNK);
            for (const row of this.db
                .select({ fileId: d.fileId })
                .from(d)
                .where(and(eq(d.datasetId, datasetId), inArray(d.fileId, part)))
                .all()) {
                found.add(row.fileId);
            }
        }
        return found;
    }
}
