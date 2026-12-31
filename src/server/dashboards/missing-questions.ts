/**
 * Which rows a figure leaves out for having no amount, as one text (`MissingAmounts.question`): everything that
 * decides them. Two figures leave out the same rows when theirs is the same, never because as many are missing.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import type { MetricRead } from '@socio/shared/dashboards/metric-expand';
import { windowRange, type DateRange } from '@socio/shared/dataset-query/dates';
import type { BaseMeasure, QuerySpec } from '@socio/shared/dataset-query/spec';
import { canonicalJson } from '@socio/shared/metrics/definition';

/**
 * It goes to readers too, who aren't told what a figure is made of. It shows none of that, and nobody can check a
 * guess: the key is made when the server starts, and is never stored or sent. After a restart the same rows have
 * another text, and a page says it twice until it is refreshed.
 */
const KEY = randomBytes(32);

/**
 * By measure of `read` that works with amounts. `spec`: its query as it ran, `today` in its zone. `state`: that of
 * its data; undefined where that changed meanwhile, and then no other figure's rows are surely the same.
 */
export function missingQuestions(
    read: Pick<MetricRead, 'amounts'>,
    spec: Pick<QuerySpec, 'source' | 'measures' | 'filter' | 'time' | 'window' | 'timeZone'>,
    today: string,
    state: string | undefined,
): Record<string, string> {
    const range: DateRange | null = spec.window ? windowRange(spec.window, today) : null;
    // Its days as they came out, not how they were chosen. `today` too: a filter may go by it.
    const days = { by: range ? spec.time?.field : null, range, today, zone: spec.timeZone ?? null };
    return Object.fromEntries(
        (spec.measures as readonly BaseMeasure[])
            .filter(({ name }) => Object.hasOwn(read.amounts ?? {}, name))
            .map(({ name, field, where, verified }) => [
                name,
                state === undefined
                    ? randomUUID()
                    : createHmac('sha256', KEY)
                          .update(
                              canonicalJson({
                                  source: spec.source,
                                  field,
                                  where,
                                  verified,
                                  filter: spec.filter,
                                  days,
                                  state,
                              }),
                          )
                          .digest('hex')
                          .slice(0, 32),
            ]),
    );
}
