import type { ServerModule } from '../modules/contract.js';

import { metricsSchema } from './migrations.js';

/** Metrics: what a number means, defined once for the workspace. Their tables, for now. */
export const metricsModule: ServerModule = { ...metricsSchema };
