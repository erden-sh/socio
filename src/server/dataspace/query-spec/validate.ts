/**
 * `POST /api/data/specs/validate` (CB-451): a query spec checked
 * for the person asking, against the live table of a dataset they may
 * read, with every problem at once. No query runs.
 */
import { DataError } from '@socio/foundation/dataspace/data-error';
import type { DatasetDetail } from '@socio/shared/data-types';
import type { FieldSetting } from '@socio/shared/dataset-query/kinds';
import type { SpecValidateBody, SpecValidation } from '@socio/shared/dataset-query/spec';
import { ianaTimeZone } from '@socio/shared/time-zone';

import { readerOf, type DataReader } from '../contract.js';

import { checkSpec, parseSpec, specFields } from './check.js';
import { compileSpec } from './compile.js';
import { DUCKDB } from './duckdb.js';
import { planColumns, readerDetail } from './run.js';

export interface SpecSources {
    /** The dataset and its tables, through the person's own read access (404 otherwise). */
    detailFor(userId: string, datasetId: string, options?: { counts?: boolean }): DatasetDetail;
    /** A socio's own reach: `SpecRunSources.socioReach`. */
    socioReach?(socio: Extract<DataReader, { kind: 'dot' }>, datasetId: string): void;
    /** The table's field settings; none without it. */
    fieldSettings?(datasetId: string, table: string): FieldSetting[];
}

/** A spec checked for a reader (a person's id, or a reader: `readerDetail`). */
export function validateSpec(sources: SpecSources, who: string | DataReader, body: SpecValidateBody): SpecValidation {
    const reader = readerOf(who);
    const { userId } = reader;
    const { spec, problems } = parseSpec(body.spec);
    if (!spec) {
        return { ok: false, problems };
    }
    const source = spec.source;
    if (!('dataset' in source)) {
        // Plugin data sources aren't built yet.
        return {
            ok: false,
            problems: [{ path: '$.source', message: 'Plugin data sources aren’t available yet; use a dataset table.' }],
        };
    }
    // Throws the data space's own 404 when the reader can't read it.
    const detail = readerDetail(sources, reader, source.dataset);
    const table = detail.tables.find((t) => t.name === source.table);
    if (!table) {
        return {
            ok: false,
            problems: [
                {
                    path: '$.source.table',
                    message: `Dataset "${detail.dataset.name}" has no table "${source.table.slice(0, 80)}".`,
                },
            ],
        };
    }
    const settings = sources.fieldSettings?.(source.dataset, source.table);
    const check = checkSpec(body.spec, { table, settings, params: body.params });
    if (!check.ok || !check.spec) {
        return { ok: false, problems: check.problems };
    }
    // A spec still holding parameters has no columns yet (a dashboard resolves them first);
    // one that names none compiles, whatever parameters its dashboard declares.
    if (holdsParams(body.spec)) {
        return { ok: true, problems: [], engine: check.engine };
    }
    // The answer's columns, as the compiler plans them. The compiler refuses
    // some specs the checks pass (a filled answer past the bucket cap): those
    // are problems with the spec, as the run would say.
    let planned;
    try {
        planned = planColumns(
            compileSpec({
                spec: check.spec,
                fields: specFields(table.columns, settings),
                table: { name: table.name, columns: table.columns },
                timeZone: (check.spec.timeZone && ianaTimeZone(check.spec.timeZone)) || 'UTC',
                now: Date.now(),
                me: userId,
                people: [],
                ...(check.engine === 'duckdb' ? { dialect: DUCKDB } : {}),
            }).plan,
        );
    } catch (error) {
        if (error instanceof DataError && error.status === 400) {
            const path = error.code === 'dataspace.spec_too_many_buckets' ? '$.time.bucket' : '$';
            return { ok: false, problems: [{ path, message: error.message }] };
        }
        throw error;
    }
    const timeColumn = planned.find((column) => column.role === 'time' && !column.window)?.name;
    return {
        ok: true,
        problems: [],
        engine: check.engine,
        columns: planned.map((column) => column.name),
        ...(timeColumn ? { timeColumn } : {}),
    };
}

/** Whether a spec still holds a dashboard parameter (`$param`) or a switch on one (`$switch`). */
function holdsParams(value: unknown): boolean {
    if (Array.isArray(value)) {
        return value.some(holdsParams);
    }
    if (value && typeof value === 'object') {
        return '$param' in value || '$switch' in value || Object.values(value).some(holdsParams);
    }
    return false;
}
