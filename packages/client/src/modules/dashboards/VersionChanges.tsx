import { useTranslation } from '@socio/i18n/react';
import { formulaText, measureLabel } from '@socio/shared/dashboards/explain-lines';
import { filterText } from '@socio/shared/dashboards/explain-words';
import type { ComparedPart, Counted, VersionChange } from '@socio/shared/dashboards/newer-version';
import type { FilterNode } from '@socio/shared/dataset-query/spec';

import { useInlinedOrOnDemand } from '../../i18n/on-demand';

import { useUnitWords } from './unit-words';

/** A condition in the words the dataset views use; nothing until those are there. */
export function useFilterWords(): ((filter: FilterNode) => string) | undefined {
    const { t } = useTranslation(['dataspace.views']);
    const ready = useInlinedOrOnDemand(['dataspace.views']);
    return ready ? (filter) => filterText(filter, (op) => t(`dataspace.views:ops.${op}` as never)) : undefined;
}

/** What the newer definition says otherwise, a line each. */
export function VersionChanges({ changes }: { changes: readonly VersionChange[] }) {
    const { t } = useTranslation(['dashboards.newer', 'dashboards']);
    const unit = useUnitWords();
    const ready = useInlinedOrOnDemand(['dashboards.newer', 'dashboards']);
    const words = useFilterWords();
    if (!ready || !words) {
        return null;
    }
    /** Two metrics may have one name: then each with the one it has in code. */
    const parts = (from: ComparedPart, to: ComparedPart) => {
        const alike = from.metric !== to.metric && from.label === to.label;
        const said = ({ metric, label, version }: ComparedPart) =>
            t('dashboards.newer:changed.part-of', { label: alike ? `${label} (${metric})` : label, version });
        return { from: said(from), to: said(to) };
    };
    const quoted = (name: string) => t('dashboards.newer:quoted', { name });
    const dated = (fields: string[]) =>
        fields.length ? t('dashboards.newer:changed.fields', { names: fields }) : t('dashboards.newer:changed.no-date');
    const counted = ({ value, measures }: Counted) =>
        t('dashboards.newer:changed.formula', {
            formula: formulaText(value),
            measures: measures.map(({ name, op, field, where, verified }) => {
                const what = field ? t(`dashboards.newer:op.${op}`, { field }) : t('dashboards.newer:op.rows');
                const label = measureLabel(name);
                // Only rows that are both are counted.
                const only = where && verified ? { all: [where, verified] } : (where ?? verified);
                return only
                    ? t('dashboards.newer:changed.measure-where', { ...{ label, what }, where: words(only) })
                    : t('dashboards.newer:changed.measure', { label, what });
            }),
        });
    const lines = (change: VersionChange): string[] => {
        switch (change.what) {
            case 'label':
            case 'meaning':
                return [t(`dashboards.newer:changed.${change.what}`, { from: change.from, to: change.to })];
            case 'kind':
                return [
                    t('dashboards.newer:changed.kind', {
                        from: t(`dashboards.newer:kind.${change.from}`),
                        to: t(`dashboards.newer:kind.${change.to}`),
                    }),
                ];
            case 'unit': {
                const [from, to] = [unit(change.from), unit(change.to)];
                // The same money, in cents or in whole dollars.
                return [t(`dashboards.newer:changed.${from === to ? 'unit-scale' : 'unit'}`, { from, to })];
            }
            case 'verified': {
                const { from, to } = change;
                return [
                    to
                        ? t(`dashboards.newer:verified.${from ? 'other' : 'only'}`, {
                              to: words(to),
                              from: from ? words(from) : '',
                          })
                        : t('dashboards.newer:verified.all', { from: words(from!) }),
                ];
            }
            case 'table':
                if (change.from.dataset === change.to.dataset && change.from.table === change.to.table) {
                    return [t('dashboards.newer:changed.same-name', { name: change.to.dataset })];
                }
                return [
                    t('dashboards.newer:changed.table', {
                        from: t('dashboards:explain.table', { ...change.from }),
                        to: t('dashboards:explain.table', { ...change.to }),
                    }),
                ];
            case 'date':
                return [t('dashboards.newer:changed.date', { from: dated(change.from), to: dated(change.to) })];
            case 'figure': {
                const [from, to] = [counted(change.from), counted(change.to)];
                return [
                    from === to
                        ? t('dashboards.newer:changed.how')
                        : t('dashboards.newer:changed.figure', { from, to }),
                ];
            }
            case 'part':
                return [
                    t(
                        `dashboards.newer:changed.${change.place ? 'divides-by' : 'divided'}`,
                        parts(change.from, change.to),
                    ),
                ];
            case 'leaves_out':
                return (['added', 'removed', 'changed'] as const).flatMap((how) =>
                    change[how].length
                        ? [t(`dashboards.newer:leaves-out.${how}`, { names: change[how].map(quoted) })]
                        : [],
                );
            case 'splits':
                return (['added', 'removed'] as const).flatMap((how) =>
                    change[how].length ? [t(`dashboards.newer:splits.${how}`, { names: change[how] })] : [],
                );
        }
    };
    const all = changes.flatMap(lines);
    return all.length ? (
        <ul className="grid list-disc gap-1 pl-5">
            {all.map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    ) : (
        <p>{t('dashboards.newer:changed.none')}</p>
    );
}
