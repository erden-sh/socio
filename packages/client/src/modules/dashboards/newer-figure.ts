import type { NewerFigureBody, NewerFigureResponse } from '@socio/shared/dashboards/recount';
import type { ParamValues } from '@socio/shared/dashboards/resolve';

import { api } from '../../lib/api';

/** What a figure of a dashboard comes to the way its metric is counted now. */
export const askNewerFigure = (
    dashboard: string,
    body: Omit<NewerFigureBody, 'params'> & { params: ParamValues },
    signal: AbortSignal,
) =>
    api<NewerFigureResponse>(`/dashboards/${encodeURIComponent(dashboard)}/newer/figure`, 'POST', body, signal).then(
        ({ figure }) => figure,
    );
