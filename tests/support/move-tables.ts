import { DatabaseSync } from 'node:sqlite';

import type { DatasetView } from '@socio/shared/data-types';

import type { PreparedMove } from '../../src/server/dataspace/contract.js';
import { copyDataset } from '../../src/server/dataspace/dataset-copy.js';
import { prepareTarget, takeOut } from '../../src/server/dataspace/table-move.js';

/** A whole move, saved at once. */
export async function moved(move: Promise<PreparedMove>): Promise<DatasetView> {
    const prepared = await move;
    const view = prepared.save();
    await prepared.done();
    return view;
}

/** A dataset's copy that goes its own way, as a move makes it, with every table. */
export function copyOf(path: string, target: string) {
    copyDataset(path, target);
    prepareTarget(target);
}

/** Takes tables out of a dataset, as a move does. */
export function dropTables(path: string, tables: string[]) {
    const db = new DatabaseSync(path);
    try {
        db.exec('BEGIN IMMEDIATE');
        takeOut(db, tables);
        db.exec('COMMIT');
    } finally {
        db.close();
    }
}
