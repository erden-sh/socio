import { ArrowDown, ArrowUp } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import type { FieldDisplay } from '@socio/shared/dataset-views/contract';
import { VIEW_LAYOUTS, type ViewDefinition, type ViewLayout } from '@socio/shared/dataset-views/definition';
import { boardColumns } from '@socio/shared/dataset-views/presentation';

import { fieldClass } from '../format';

import {
    boardSum,
    layoutAvailable,
    layoutFieldChoices,
    summableFields,
    withBoardSum,
    withLayout,
    withOption,
    type LayoutFieldOption,
} from './layouts';

import { Button } from '@/components/ui/button';

/** One select of a layout option that names a field; `optional` offers "None". */
function FieldOption({
    label,
    value,
    choices,
    optional,
    onChange,
}: {
    label: string;
    value: string | undefined;
    choices: readonly FieldDisplay[];
    optional?: boolean;
    onChange: (field: string | undefined) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    return (
        <label className="grid gap-1 text-sm">
            {label}
            <select
                className={fieldClass}
                value={value ?? ''}
                onChange={(event) => onChange(event.target.value || undefined)}
            >
                {(optional || !value) && <option value="">{t('dataspace.views:layout.none')}</option>}
                {choices.map((f) => (
                    <option key={f.field} value={f.field}>
                        {f.label}
                    </option>
                ))}
            </select>
        </label>
    );
}

/**
 * The view's layout and its options (CB-451, step 10): table, list, board,
 * calendar or gallery, each with the fields it reads. Every change is the
 * person's draft, as the other editors' are; a layout this table has no field
 * for (a board without a select, person or checkbox) can't be chosen.
 */
export function LayoutSettings({
    view,
    fields,
    personColumns,
    columnLabel,
    calendarModeReadOnly,
    onChange,
}: {
    view: ViewDefinition;
    /** Every field of the table. */
    fields: readonly FieldDisplay[];
    /** A person board's columns: the people its page named. */
    personColumns: readonly string[];
    columnLabel: (field: FieldDisplay, key: string | boolean | null) => string;
    /** The opening range is one from a newer version: shown, not edited. */
    calendarModeReadOnly: boolean;
    onChange: (view: ViewDefinition) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const present = fields.filter((f) => !f.missing);
    const set = (key: LayoutFieldOption | 'titleField', field: string | undefined) =>
        onChange(withOption(view, key, field));
    const layout = view.layout as ViewLayout;
    const group = present.find((f) => f.field === view.options.groupField);
    // A checkbox board's columns are true and false only: an empty box reads as false.
    const columns = group
        ? boardColumns(view, group, group.kind === 'person' ? [...personColumns] : undefined).filter(
              (c) => !(group.kind === 'checkbox' && c.value === null),
          )
        : undefined;
    const writeColumns = (next: NonNullable<typeof columns>) =>
        onChange(
            withOption(
                view,
                'columns',
                next.map((c) => (c.hidden ? { value: c.value, hidden: true } : { value: c.value })),
            ),
        );
    const title = (
        <FieldOption
            label={t('dataspace.views:layout.title-field')}
            value={view.options.titleField}
            choices={present.filter((f) => f.kind !== 'blob')}
            optional
            onChange={(field) => set('titleField', field)}
        />
    );
    return (
        <div className="grid gap-3" data-slot="layout-settings">
            <fieldset className="grid gap-1">
                <legend className="mb-1 text-sm">{t('dataspace.views:layout.label')}</legend>
                <div className="flex flex-wrap gap-1">
                    {VIEW_LAYOUTS.map((name) => {
                        const available = layoutAvailable(name, present);
                        return (
                            <label
                                key={name}
                                className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm has-[:checked]:border-primary has-[:disabled]:opacity-50"
                                title={
                                    available
                                        ? undefined
                                        : name === 'board'
                                          ? t('dataspace.views:layout.needs.board')
                                          : t('dataspace.views:layout.needs.calendar')
                                }
                            >
                                <input
                                    type="radio"
                                    name="view-layout"
                                    value={name}
                                    checked={layout === name}
                                    disabled={!available}
                                    onChange={() => onChange(withLayout(view, name, present))}
                                />
                                {t(`dataspace.views:layout.kinds.${name}`)}
                            </label>
                        );
                    })}
                </div>
            </fieldset>
            {(layout === 'list' || layout === 'gallery') && title}
            {layout === 'gallery' && (
                <FieldOption
                    label={t('dataspace.views:layout.cover')}
                    value={view.options.cardCover}
                    choices={layoutFieldChoices(present, 'cardCover')}
                    optional
                    onChange={(field) => set('cardCover', field)}
                />
            )}
            {layout === 'board' && (
                <>
                    <FieldOption
                        label={t('dataspace.views:layout.group-field')}
                        value={view.options.groupField}
                        choices={layoutFieldChoices(present, 'groupField')}
                        onChange={(field) =>
                            field && onChange(withOption(withOption(view, 'groupField', field), 'columns', undefined))
                        }
                    />
                    {title}
                    <FieldOption
                        label={t('dataspace.views:layout.sum')}
                        value={boardSum(view)}
                        choices={summableFields(present)}
                        optional
                        onChange={(field) => onChange(withBoardSum(view, field))}
                    />
                    {group && columns && (
                        <ul
                            className="grid max-h-60 gap-1 overflow-y-auto"
                            aria-label={t('dataspace.views:layout.columns')}
                        >
                            {columns.map((column, index) => {
                                const label = columnLabel(group, column.value);
                                const move = (by: -1 | 1) => {
                                    const next = [...columns];
                                    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
                                    writeColumns(next);
                                };
                                return (
                                    <li key={JSON.stringify(column.value)} className="flex items-center gap-2 text-sm">
                                        <label className="flex min-w-0 flex-1 items-center gap-2">
                                            <input
                                                type="checkbox"
                                                checked={!column.hidden}
                                                onChange={(event) =>
                                                    writeColumns(
                                                        columns.map((c, i) =>
                                                            i === index ? { ...c, hidden: !event.target.checked } : c,
                                                        ),
                                                    )
                                                }
                                            />
                                            <span className="truncate">{label}</span>
                                        </label>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            disabled={index === 0}
                                            aria-label={t('dataspace.views:fields.up', { label })}
                                            onClick={() => move(-1)}
                                        >
                                            <ArrowUp />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            disabled={index === columns.length - 1}
                                            aria-label={t('dataspace.views:fields.down', { label })}
                                            onClick={() => move(1)}
                                        >
                                            <ArrowDown />
                                        </Button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </>
            )}
            {layout === 'calendar' && (
                <>
                    <FieldOption
                        label={t('dataspace.views:layout.date-field')}
                        value={view.options.dateField}
                        choices={layoutFieldChoices(present, 'dateField')}
                        onChange={(field) => {
                            if (!field) {
                                return;
                            }
                            const next = withOption(view, 'dateField', field);
                            onChange(field === view.options.endField ? withOption(next, 'endField', undefined) : next);
                        }}
                    />
                    <FieldOption
                        label={t('dataspace.views:layout.end-field')}
                        value={view.options.endField}
                        choices={layoutFieldChoices(present, 'endField').filter(
                            (f) => f.field !== view.options.dateField,
                        )}
                        optional
                        onChange={(field) => set('endField', field)}
                    />
                    {title}
                    {calendarModeReadOnly ? (
                        <p className="text-sm text-muted-foreground">{t('dataspace.views:layout.mode-newer')}</p>
                    ) : (
                        <label className="grid gap-1 text-sm">
                            {t('dataspace.views:layout.mode')}
                            <select
                                className={fieldClass}
                                value={view.options.calendarMode ?? 'month'}
                                onChange={(event) => onChange(withOption(view, 'calendarMode', event.target.value))}
                            >
                                {(['month', 'week'] as const).map((mode) => (
                                    <option key={mode} value={mode}>
                                        {t(`dataspace.views:calendar.${mode}`)}
                                    </option>
                                ))}
                                {view.options.calendarMode !== undefined &&
                                    !['month', 'week'].includes(view.options.calendarMode) && (
                                        <option value={view.options.calendarMode}>
                                            {t(`dataspace.views:calendar.${view.options.calendarMode as 'day'}`)}
                                        </option>
                                    )}
                            </select>
                        </label>
                    )}
                </>
            )}
        </div>
    );
}
