import type { ServerModule } from '../modules/contract.js';

import { erdenSchema } from './migrations.js';

/** Erden projects: their tables. Nothing reaches them yet. */
export const erdenModule: ServerModule = { ...erdenSchema };
