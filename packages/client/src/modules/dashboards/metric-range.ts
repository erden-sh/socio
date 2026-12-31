import type { QueryWindow } from '@socio/shared/dataset-query/spec';

/** The days a metric's figure is for where no dashboard says others. */
export const METRIC_RANGE: QueryWindow = { last_n: { count: 90, unit: 'day' } };
