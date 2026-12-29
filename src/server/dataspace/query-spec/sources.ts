/**
 * The datasets a reader may query with specs, and one dataset's tables
 * and fields (CB-452, step 13): what an agent's `list_data_sources` and
 * `describe_source` answer. Never rows. A socio reads only what both the
 * person and its own reach allow (`readerDetail`).
 */
import type { DatasetView } from '@socio/shared/data-types';
import { kindFitsColumn, type FieldKind, type FieldSetting } from '@socio/shared/dataset-query/kinds';

import type { DataReader, DataSourceDescription, DataSourceSummary } from '../contract.js';

import { specFields } from './check.js';
import { readerDetail, type SpecRunSources } from './run.js';

export interface ReaderSources extends Pick<SpecRunSources, 'detailFor' | 'socioReach' | 'pluginReach'> {
    /** The datasets a person reads (`DataSpace.datasetsFor`). */
    datasetsFor(userId: string): DatasetView[];
    /** The datasets a socio reaches: its scratch dataset and its grants (`DataSpace.list`). */
    list(socio: Extract<DataReader, { kind: 'dot' }>): ReadonlyArray<{ id: string }>;
    fieldSettings(datasetId: string, table: string): FieldSetting[];
}

/** Who a dataset belongs to, as a kind: the reader's own, a Space's, a socio's scratch, or the workspace's. */
function ownerOf(dataset: DatasetView, userId: string): DataSourceSummary['owner'] {
    if (dataset.kind === 'scratch') {
        return 'socio';
    }
    if (dataset.sharedSpaceId) {
        return 'space';
    }
    return dataset.ownerUserId === userId ? 'person' : 'workspace';
}

const summary = (dataset: DatasetView, userId: string): DataSourceSummary => ({
    id: dataset.id,
    name: dataset.name,
    description: dataset.description,
    owner: ownerOf(dataset, userId),
    spaceId: dataset.sharedSpaceId,
    tables: dataset.tableCount,
});

/** The datasets the reader reads, by name. */
export function readerSources(sources: ReaderSources, reader: DataReader): DataSourceSummary[] {
    return readerListing(sources, reader).sources;
}

/**
 * The datasets the reader reads, by name, and whether the reader is a socio
 * that reads nothing but its own scratch dataset (CB-645): another socio's
 * scratch dataset granted to it counts as another dataset. One listing, so
 * one data operation against the reader's budget.
 */
export function readerListing(
    sources: ReaderSources,
    reader: DataReader,
): { sources: DataSourceSummary[]; ownScratchOnly: boolean } {
    const datasets = readerDatasets(sources, reader);
    return {
        sources: datasets
            .map((dataset) => summary(dataset, reader.userId))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
        ownScratchOnly:
            reader.kind === 'dot' &&
            datasets.every((dataset) => dataset.kind === 'scratch' && dataset.scratchForDotId === reader.dotId),
    };
}

function readerDatasets(sources: ReaderSources, reader: DataReader): DatasetView[] {
    return reader.kind === 'dot'
        ? sources.list(reader).flatMap(({ id }) => {
              try {
                  return [readerDetail(sources, reader, id).dataset];
              } catch {
                  // A dataset the socio reaches but the person can't read.
                  return [];
              }
          })
        : sources.datasetsFor(reader.userId).filter(({ id }) => {
              if (reader.plugin === undefined) {
                  return true;
              }
              try {
                  readerDetail(sources, reader, id);
                  return true;
              } catch {
                  // A dataset the person reads but the plugin doesn't reach.
                  return false;
              }
          });
}

/** One dataset's tables, columns, kinds and settings as the reader reads them. Throws the data space's 404. */
export function describeSource(sources: ReaderSources, reader: DataReader, datasetId: string): DataSourceDescription {
    const detail = readerDetail(sources, reader, datasetId, true);
    return {
        ...summary(detail.dataset, reader.userId),
        tables: detail.tables.map((table) => {
            const settings = sources.fieldSettings(detail.dataset.id, table.name);
            const byColumn = new Map(settings.map((s) => [s.column, s]));
            return {
                name: table.name,
                rows: table.rowCount,
                analytical: table.kind === 'analytical',
                fields: [...specFields(table.columns, settings).values()].map((field) => {
                    const column = table.columns.find((c) => c.name === field.name);
                    const setting = byColumn.get(field.name);
                    return {
                        name: field.name,
                        type: field.type,
                        kind: field.kind,
                        ...(column?.primaryKey ? { key: true } : {}),
                        ...(setting?.label ? { label: setting.label } : {}),
                        ...(setting?.kind === field.kind && setting.settings ? { settings: setting.settings } : {}),
                    };
                }),
            };
        }),
    };
}

/** What each of a table's fields holds, as a query takes it: as it is set, else by its column's type. */
export function fieldKinds(
    sources: Pick<ReaderSources, 'detailFor' | 'socioReach' | 'pluginReach' | 'fieldSettings'>,
    reader: DataReader,
    datasetId: string,
    tableName: string,
): Map<string, FieldKind> {
    const detail = readerDetail(sources, reader, datasetId);
    const columns = detail.tables.find((t) => t.name === tableName)?.columns ?? [];
    const fields = specFields(columns, sources.fieldSettings(detail.dataset.id, tableName));
    return new Map([...fields.values()].map(({ name, kind }) => [name, kind]));
}

/** The settings people gave a table's fields that still fit their columns; none for a table that isn't there. */
export function declaredFields(
    sources: Pick<ReaderSources, 'detailFor' | 'socioReach' | 'pluginReach' | 'fieldSettings'>,
    reader: DataReader,
    datasetId: string,
    tableName: string,
): FieldSetting[] {
    const detail = readerDetail(sources, reader, datasetId);
    const table = detail.tables.find((t) => t.name === tableName);
    return sources.fieldSettings(detail.dataset.id, tableName).filter((setting) => {
        const column = table?.columns.find((c) => c.name === setting.column);
        return !!column && kindFitsColumn(setting.kind, column);
    });
}
