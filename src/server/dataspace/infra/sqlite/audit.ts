import type { DataAuditLog, DataAuditRecord } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { dataAudit } from './schema.js';

/** The data audit: rows written soon, in order (CB-110). */
export class SqliteDataAudit extends SqliteRepository implements DataAuditLog {
    record(entry: DataAuditRecord) {
        this.soon('data audit', () => {
            this.db.insert(dataAudit).values(entry).run();
        });
    }
    async recordNow(entry: DataAuditRecord) {
        if (this.data.uow.active) {
            throw new Error('An audit entry that must last can’t be stored inside a transaction.');
        }
        await this.write('data audit', async () => {
            this.db.insert(dataAudit).values(entry).run();
        });
    }
}
