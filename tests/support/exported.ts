import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';

import { type ExportFormat, makeExport } from '../../src/server/dataspace/dataset-copy.js';

/** An export's bytes, made here instead of in a process of its own. */
export function exported(source: string, format: ExportFormat, table?: string): Buffer {
    const files = { copy: `${source}.${randomUUID()}`, target: `${source}.${randomUUID()}` };
    try {
        makeExport({ source, ...files, format, table, reserve: 0 });
        return readFileSync(files.target);
    } finally {
        Object.values(files).forEach((file) => rmSync(file, { force: true }));
    }
}
