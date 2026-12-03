import { useTranslation } from '@socio/i18n/react';
import type { FilterNode, QueryGroup, QuerySort } from '@socio/shared/dataset-query/spec';
import type { FieldDisplay, ViewConflict, ViewFieldDiff } from '@socio/shared/dataset-views/contract';
import { dateTimeFormat, listFormat } from '@socio/shared/locale';

import { readFilter } from './view-model';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

const KNOWN_PARTS = new Set([
    'name',
    'layout',
    'filter',
    'sort',
    'groupBy',
    'segments',
    'fields',
    'options',
    'totals',
    'visibility',
]);

/** One side of a differing part, as words. */
function usePartText(fields: readonly FieldDisplay[]) {
    const { t } = useTranslation(['dataspace.views']);
    const label = (name: string) => fields.find((f) => f.field === name)?.label ?? name;
    const list = (items: string[]) =>
        items.length ? listFormat({ type: 'conjunction' }).format(items) : t('dataspace.views:conflict.nothing');
    const value = (v: unknown): string => {
        if (Array.isArray(v)) {
            return v.map(value).join(', ');
        }
        if (v && typeof v === 'object') {
            if ('$me' in v) {
                return t('dataspace.views:filter.me');
            }
            return JSON.stringify(v);
        }
        return String(v);
    };
    return (part: string, side: unknown): string => {
        if (side === null || side === undefined) {
            return t('dataspace.views:conflict.nothing');
        }
        switch (part) {
            case 'name':
            case 'layout':
                return String(side);
            case 'visibility':
                return side === 'personal'
                    ? t('dataspace.views:conflict.personal')
                    : t('dataspace.views:conflict.shared');
            case 'filter': {
                const reading = readFilter(side as FilterNode);
                if (reading.nested) {
                    return JSON.stringify(side);
                }
                const items = reading.rows.map((row) =>
                    [
                        label(row.field),
                        t(`dataspace.views:ops.${row.op}`),
                        row.value === undefined ? '' : value(row.value),
                    ]
                        .filter(Boolean)
                        .join(' '),
                );
                return reading.match === 'all' ? list(items) : listFormat({ type: 'disjunction' }).format(items);
            }
            case 'sort':
                return list(
                    (side as QuerySort[]).map((s) =>
                        t('dataspace.views:conflict.sorted', {
                            field: label(s.field),
                            context: s.dir === 'desc' ? 'desc' : undefined,
                        }),
                    ),
                );
            case 'groupBy':
                // With its period or step: by month and by year differ, and both must show.
                return list(
                    (side as QueryGroup[]).map((g) =>
                        !('field' in g)
                            ? g.segment
                            : g.bucket === undefined
                              ? label(g.field)
                              : typeof g.bucket === 'string'
                                ? t('dataspace.views:conflict.grouped', { field: label(g.field), context: g.bucket })
                                : t('dataspace.views:conflict.grouped', {
                                      field: label(g.field),
                                      context: 'step',
                                      step: g.bucket.step,
                                  }),
                    ),
                );
            default:
                return JSON.stringify(side);
        }
    };
}

/** One field entry's difference, as words. */
function useFieldText(fields: readonly FieldDisplay[]) {
    const { t } = useTranslation(['dataspace.views']);
    return (diff: ViewFieldDiff): string => {
        const label = fields.find((f) => f.field === diff.field)?.label ?? diff.field;
        const shown = (entry: ViewFieldDiff['mine']) => (entry ? !entry.hidden : false);
        const words: string[] = [];
        if (shown(diff.mine) !== shown(diff.theirs)) {
            words.push(
                shown(diff.mine)
                    ? t('dataspace.views:conflict.field-shown-mine', { label })
                    : t('dataspace.views:conflict.field-shown-theirs', { label }),
            );
        }
        if (diff.moved) {
            words.push(t('dataspace.views:conflict.field-moved', { label }));
        }
        if (!words.length) {
            words.push(t('dataspace.views:conflict.field-changed', { label }));
        }
        return words.join(' ');
    };
}

/**
 * Someone saved the shared view since this person's draft began
 * (decision 3): what differs, part by part, and three ways on. Nothing
 * is merged: keep mine overwrites theirs, take theirs drops the draft,
 * save mine as a new view keeps both.
 */
export function ConflictDialog({
    conflict,
    fields,
    busy,
    onKeepMine,
    onTakeTheirs,
    onSaveAsNew,
    onClose,
}: {
    conflict: ViewConflict | undefined;
    fields: readonly FieldDisplay[];
    busy?: boolean;
    onKeepMine: () => void;
    onTakeTheirs: () => void;
    onSaveAsNew: () => void;
    onClose: () => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const partText = usePartText(fields);
    const fieldText = useFieldText(fields);
    const who = conflict?.savedBy ? conflict.users[conflict.savedBy]?.name : undefined;
    const when = conflict ? dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(conflict.savedAt) : '';
    const partName = (part: string) =>
        KNOWN_PARTS.has(part) ? t(`dataspace.views:conflict.parts.${part as 'name'}`) : part;
    return (
        <Dialog open={!!conflict} onOpenChange={(open) => !open && onClose()}>
            <DialogContent data-slot="view-conflict" className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t('dataspace.views:conflict.title')}</DialogTitle>
                    <DialogDescription>
                        {who
                            ? t('dataspace.views:conflict.description-by', { name: who, when })
                            : t('dataspace.views:conflict.description', { when })}
                    </DialogDescription>
                </DialogHeader>
                {conflict && (
                    <div className="max-h-[50vh] overflow-y-auto">
                        <table className="w-full text-sm" aria-label={t('dataspace.views:conflict.table')}>
                            <thead>
                                <tr className="text-left">
                                    <th scope="col" className="py-1 pr-2">
                                        {t('dataspace.views:conflict.part')}
                                    </th>
                                    <th scope="col" className="py-1 pr-2">
                                        {t('dataspace.views:conflict.mine')}
                                    </th>
                                    <th scope="col" className="py-1">
                                        {t('dataspace.views:conflict.theirs')}
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {conflict.diff.parts
                                    .filter((p) => p.part !== 'fields')
                                    .map((p) => (
                                        <tr key={p.part} className="border-t align-top" data-part={p.part}>
                                            <th scope="row" className="py-1 pr-2 text-left font-medium">
                                                {partName(p.part)}
                                            </th>
                                            <td className="py-1 pr-2 break-words">{partText(p.part, p.mine)}</td>
                                            <td className="py-1 break-words">{partText(p.part, p.theirs)}</td>
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                        {!!conflict.diff.fields.length && (
                            <div className="mt-3">
                                <h3 className="text-sm font-medium">{t('dataspace.views:conflict.parts.fields')}</h3>
                                <ul className="list-disc ps-5 text-sm" data-slot="conflict-fields">
                                    {conflict.diff.fields.map((diff) => (
                                        <li key={diff.field}>{fieldText(diff)}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                )}
                <DialogFooter className="flex-wrap gap-2">
                    <Button variant="outline" disabled={busy} onClick={onTakeTheirs}>
                        {t('dataspace.views:conflict.take-theirs')}
                    </Button>
                    <Button variant="outline" disabled={busy} onClick={onSaveAsNew}>
                        {t('dataspace.views:conflict.save-as-new')}
                    </Button>
                    <Button disabled={busy} onClick={onKeepMine}>
                        {t('dataspace.views:conflict.keep-mine')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
