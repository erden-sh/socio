import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { DATE_KINDS, NUMBER_KINDS } from '@socio/shared/dataset-query/kinds';
import { OP_VALUE_SHAPE, type FilterOp } from '@socio/shared/dataset-query/operators';
import {
    DATE_BUCKETS,
    RELATIVE_UNITS,
    type FilterNode,
    type FilterValue,
    type QueryGroup,
    type QuerySort,
} from '@socio/shared/dataset-query/spec';
import type { FieldDisplay, ViewUser } from '@socio/shared/dataset-views/contract';
import type { ViewField } from '@socio/shared/dataset-views/definition';

import { fieldClass } from '../format';

import { PersonPicker } from './PersonPicker';
import {
    filterFrom,
    filterableFields,
    fromZonedInput,
    groupableFields,
    isComplete,
    newCondition,
    numberAdornment,
    operatorsOf,
    readFilter,
    sortableFields,
    toDisplay,
    toStored,
    toZonedInput,
    withMoved,
    withPriority,
    withOperator,
    withShown,
    withSort,
    type ConditionRow,
    type FilterReading,
    type Match,
} from './view-model';
import { viewerTimeZone } from './ViewTable';

import { Button } from '@/components/ui/button';

/** A field's name as the editors show it: its label. */
const labelOf = (fields: readonly FieldDisplay[], name: string) => fields.find((f) => f.field === name)?.label ?? name;

const ME = '$me';

/** The value of one condition, by its field's kind and its operator's shape. */
function ConditionValue({
    row,
    field,
    users,
    label,
    onChange,
}: {
    row: ConditionRow;
    field: FieldDisplay;
    users: Record<string, ViewUser>;
    label: string;
    onChange: (row: ConditionRow) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const unitId = useId();
    const shape = OP_VALUE_SHAPE[row.op];
    const kind = field.kind;
    const set = (value: FilterValue | undefined) =>
        onChange(value === undefined ? { field: row.field, op: row.op } : { ...row, value });
    if (shape === 'none') {
        return null;
    }
    const number = NUMBER_KINDS.includes(kind as never) || (kind === 'id' && field.fallback === 'number');
    const date = DATE_KINDS.includes(kind as never);
    const people = kind === 'person' || kind === 'people';
    const toItem = (id: string): string | { $me: true } => (id === ME ? { $me: true } : id);
    const fromItem = (item: unknown) =>
        typeof item === 'object' && item !== null && '$me' in item ? ME : String(item);
    // What the condition holds is always a choice, even an option since removed: shown by a
    // fallback name, never as an empty control.
    const held = row.value === undefined ? [] : (Array.isArray(row.value) ? row.value : [row.value]).map(fromItem);
    const listed: Array<{ id: string; label: string }> =
        kind === 'select' || kind === 'multi_select'
            ? (field.settings.options ?? []).map((o) => ({ id: o.id, label: o.label }))
            : [];
    const choices = listed.length
        ? [
              ...listed,
              ...[...new Set(held)]
                  .filter((id) => id !== '' && !listed.some((c) => c.id === id))
                  .map((id) => ({ id, label: t('dataspace.views:cell.unknown-option') })),
          ]
        : listed;
    // People are picked from the workspace's directory, the viewer first.
    if (people && (shape === 'list' || shape === 'one')) {
        return (
            <PersonPicker
                multiple={shape === 'list'}
                value={[...new Set(held)].filter((id) => id !== '')}
                users={users}
                label={label}
                extra={[{ id: ME, label: t('dataspace.views:filter.me') }]}
                onChange={(ids) =>
                    set(
                        !ids.length
                            ? undefined
                            : shape === 'list'
                              ? (ids.map(toItem) as FilterValue)
                              : (toItem(ids[0]!) as FilterValue),
                    )
                }
            />
        );
    }
    if (shape === 'list' && choices.length) {
        const chosen = Array.isArray(row.value) ? row.value.map(fromItem) : [];
        const toggle = (id: string) => {
            const next = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id];
            set(next.length ? (next.map(toItem) as FilterValue) : undefined);
        };
        return (
            <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
                <legend className="sr-only">{label}</legend>
                {choices.map((choice) => (
                    <label key={choice.id} className="flex items-center gap-1 text-sm">
                        <input
                            type="checkbox"
                            checked={chosen.includes(choice.id)}
                            onChange={() => toggle(choice.id)}
                        />
                        {choice.label}
                    </label>
                ))}
            </fieldset>
        );
    }
    if (shape === 'one' && (choices.length || kind === 'checkbox')) {
        const options =
            kind === 'checkbox'
                ? [
                      { id: 'true', label: t('dataspace.views:filter.checked') },
                      { id: 'false', label: t('dataspace.views:filter.unchecked') },
                  ]
                : choices;
        const current = row.value === undefined ? '' : kind === 'checkbox' ? String(row.value) : fromItem(row.value);
        return (
            <select
                aria-label={label}
                className={fieldClass}
                value={current}
                onChange={(event) => {
                    const v = event.target.value;
                    set(v === '' ? undefined : kind === 'checkbox' ? v === 'true' : toItem(v));
                }}
            >
                <option value="">{t('dataspace.views:filter.choose')}</option>
                {options.map((o) => (
                    <option key={o.id} value={o.id}>
                        {o.label}
                    </option>
                ))}
            </select>
        );
    }
    if (shape === 'range') {
        const v =
            typeof row.value === 'object' && row.value !== null && !Array.isArray(row.value) && 'relative' in row.value
                ? row.value
                : { relative: 'past' as const, count: 7, unit: 'day' as const };
        return (
            <span className="flex flex-wrap gap-1">
                <select
                    aria-label={t('dataspace.views:filter.direction-of', { label })}
                    className={fieldClass}
                    value={v.relative}
                    onChange={(event) => set({ ...v, relative: event.target.value as 'past' | 'next' })}
                >
                    <option value="past">{t('dataspace.views:filter.past')}</option>
                    <option value="next">{t('dataspace.views:filter.next')}</option>
                </select>
                <input
                    type="number"
                    min={1}
                    aria-label={t('dataspace.views:filter.count-of', { label })}
                    className={`${fieldClass} w-20`}
                    value={v.count}
                    onChange={(event) => {
                        const count = Math.max(1, Math.floor(Number(event.target.value) || 1));
                        set({ ...v, count });
                    }}
                />
                <select
                    aria-label={t('dataspace.views:filter.unit-of', { label })}
                    className={fieldClass}
                    value={v.unit}
                    onChange={(event) => set({ ...v, unit: event.target.value as (typeof RELATIVE_UNITS)[number] })}
                >
                    {RELATIVE_UNITS.map((unit) => (
                        <option key={unit} value={unit}>
                            {t(`dataspace.views:units.${unit}`)}
                        </option>
                    ))}
                </select>
                {row.value === undefined && (
                    <Button type="button" size="sm" variant="outline" onClick={() => set(v)}>
                        {t('dataspace.views:filter.apply')}
                    </Button>
                )}
            </span>
        );
    }
    // A `datetime` is an instant: typed and shown in the viewer's zone, kept as UTC.
    const instant = kind === 'datetime';
    const type = number ? 'number' : instant ? 'datetime-local' : date ? 'date' : 'text';
    // Numbers are typed and shown as people read them (dollars, percent) and kept as stored (cents, fractions).
    const parse = (text: string): string | number | undefined =>
        text === ''
            ? undefined
            : number
              ? Number.isFinite(Number(text))
                  ? toStored(field, Number(text))
                  : undefined
              : instant
                ? fromZonedInput(text, viewerTimeZone())
                : text;
    const shown = (item: unknown) =>
        instant
            ? toZonedInput(item, viewerTimeZone())
            : typeof item === 'number' && number
              ? String(toDisplay(field, item))
              : typeof item === 'string' || typeof item === 'number'
                ? String(item)
                : '';
    const adornment = number ? numberAdornment(field) : undefined;
    // The currency's symbol, `%` or the unit, beside the input and read with it.
    const withUnit = (input: React.ReactElement) =>
        adornment ? (
            <span className="flex min-w-0 items-center gap-1">
                <span id={unitId} className="text-sm text-muted-foreground" data-part="filter-unit">
                    {adornment}
                </span>
                {input}
            </span>
        ) : (
            input
        );
    if (shape === 'pair') {
        const pair = Array.isArray(row.value) ? row.value : [];
        const setEnd = (end: 0 | 1, text: string) => {
            const next = [pair[0], pair[1]];
            next[end] = parse(text) as never;
            set(next.every((x) => x !== undefined) ? (next as FilterValue) : (next.map((x) => x ?? '') as FilterValue));
        };
        return (
            <span className="flex flex-wrap items-center gap-1">
                {withUnit(
                    <TypedInput
                        type={type}
                        aria-label={t('dataspace.views:filter.from-of', { label })}
                        aria-describedby={adornment ? unitId : undefined}
                        className={`${fieldClass} min-w-0`}
                        value={shown(pair[0])}
                        reads={(text) => shown(parse(text))}
                        onText={(text) => setEnd(0, text)}
                    />,
                )}
                <span>{t('dataspace.views:filter.and')}</span>
                {withUnit(
                    <TypedInput
                        type={type}
                        aria-label={t('dataspace.views:filter.to-of', { label })}
                        aria-describedby={adornment ? unitId : undefined}
                        className={`${fieldClass} min-w-0`}
                        value={shown(pair[1])}
                        reads={(text) => shown(parse(text))}
                        onText={(text) => setEnd(1, text)}
                    />,
                )}
            </span>
        );
    }
    if (shape === 'list') {
        // A list of typed values, one per line, kept as each key is typed (a popover closed
        // with Escape never blurs it, so nothing waits for the blur).
        const text = Array.isArray(row.value) ? row.value.map(shown).join('\n') : '';
        const itemsOf = (typed: string) =>
            typed
                .split('\n')
                .map((line) => parse(line.trim()))
                .filter((x): x is string | number => x !== undefined);
        return (
            <TypedInput
                multiline
                aria-label={label}
                aria-describedby={adornment ? unitId : undefined}
                className={`${fieldClass} min-h-16`}
                placeholder={t('dataspace.views:filter.one-per-line')}
                value={text}
                reads={(typed) => itemsOf(typed).map(shown).join('\n')}
                onText={(typed) => {
                    const items = itemsOf(typed);
                    set(items.length ? items : undefined);
                }}
            />
        );
    }
    return withUnit(
        <TypedInput
            type={type}
            aria-label={label}
            aria-describedby={adornment ? unitId : undefined}
            className={`${fieldClass} min-w-0 flex-1`}
            value={shown(row.value)}
            reads={(text) => shown(parse(text))}
            onText={(text) => set(parse(text))}
        />,
    );
}

/**
 * A value input whose text is its own while typed: `1.` or `-` (on the way to `1.05` or
 * `-0.5`) stays as typed, not replaced by the value it reads as so far. A value from
 * elsewhere (a reset, another view) that the text doesn't read as replaces the text.
 */
function TypedInput({
    value,
    reads,
    onText,
    multiline,
    ...props
}: Omit<
    React.InputHTMLAttributes<HTMLInputElement> & React.TextareaHTMLAttributes<HTMLTextAreaElement>,
    'value' | 'onChange'
> & {
    value: string;
    /** What a text shows once read, to compare with `value`. */
    reads: (text: string) => string;
    onText: (text: string) => void;
    /** A textarea, one value per line. */
    multiline?: boolean;
}) {
    const [text, setText] = useState(value);
    const [was, setWas] = useState(value);
    if (was !== value) {
        setWas(value);
        if (reads(text) !== value) {
            setText(value);
        }
    }
    const change = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setText(event.target.value);
        onText(event.target.value);
    };
    return multiline ? (
        <textarea {...(props as React.TextareaHTMLAttributes<HTMLTextAreaElement>)} value={text} onChange={change} />
    ) : (
        <input {...(props as React.InputHTMLAttributes<HTMLInputElement>)} value={text} onChange={change} />
    );
}

/**
 * The filter editor: conditions joined by all or any. A change reaches
 * the view (`onChange`) once every condition has its value; one being
 * written stays here. A filter with groups inside it is shown as set and
 * left alone.
 */
export function FilterEditor({
    filter,
    fields,
    users,
    readOnly,
    onChange,
}: {
    filter: FilterNode | undefined;
    fields: readonly FieldDisplay[];
    users: Record<string, ViewUser>;
    /** Set in a newer version: shown, never changed. */
    readOnly?: boolean;
    onChange: (filter: FilterNode | undefined) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const reading: FilterReading = readOnly ? { nested: true, why: 'groups' } : readFilter(filter, fields);
    const [match, setMatch] = useState<Match>(reading.nested ? 'all' : reading.match);
    const [rows, setRows] = useState<ConditionRow[]>(reading.nested ? [] : reading.rows);
    const sent = useRef(JSON.stringify(filter ?? null));
    // A filter that came from elsewhere (a reset, another view) replaces what is here.
    useEffect(() => {
        const text = JSON.stringify(filter ?? null);
        if (text !== sent.current) {
            sent.current = text;
            const next = readFilter(filter, fields);
            if (!next.nested) {
                setMatch(next.match);
                setRows(next.rows);
            }
        }
    }, [filter, fields]);
    if (reading.nested) {
        return (
            <p className="text-sm text-muted-foreground" data-slot="filter-read-only">
                {readOnly
                    ? t('dataspace.views:filter.newer')
                    : reading.why === 'values'
                      ? t('dataspace.views:filter.fixed-values')
                      : t('dataspace.views:filter.nested')}
            </p>
        );
    }
    const usable = filterableFields(fields);
    const update = (nextMatch: Match, next: ConditionRow[]) => {
        setMatch(nextMatch);
        setRows(next);
        const made = filterFrom(nextMatch, next);
        const text = JSON.stringify(made ?? null);
        if (text !== sent.current) {
            sent.current = text;
            onChange(made);
        }
    };
    return (
        <div className="grid gap-2" data-slot="filter-editor">
            {rows.length > 1 && (
                <label className="flex items-center gap-2 text-sm">
                    {t('dataspace.views:filter.match')}
                    <select
                        className={fieldClass}
                        value={match}
                        onChange={(event) => update(event.target.value as Match, rows)}
                    >
                        <option value="all">{t('dataspace.views:filter.all')}</option>
                        <option value="any">{t('dataspace.views:filter.any')}</option>
                    </select>
                </label>
            )}
            {!rows.length && <p className="text-sm text-muted-foreground">{t('dataspace.views:filter.none')}</p>}
            <ul className="grid gap-2">
                {rows.map((row, index) => {
                    const field = fields.find((f) => f.field === row.field);
                    const n = index + 1;
                    // An edit makes the condition the person's: it is judged finished or not from then on.
                    const set = (next: ConditionRow) =>
                        update(
                            match,
                            rows.map((r) => (r === row ? { ...next, id: row.id, saved: false } : r)),
                        );
                    return (
                        <li
                            key={row.id ?? index}
                            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_auto] items-start gap-1"
                            data-slot="filter-condition"
                            data-complete={isComplete(row)}
                        >
                            <select
                                aria-label={t('dataspace.views:filter.field-of', { n })}
                                className={fieldClass}
                                value={row.field}
                                onChange={(event) => {
                                    const next = usable.find((f) => f.field === event.target.value);
                                    if (next) {
                                        set(newCondition(next));
                                    }
                                }}
                            >
                                {!field && <option value={row.field}>{row.field}</option>}
                                {usable.map((f) => (
                                    <option key={f.field} value={f.field}>
                                        {f.label}
                                    </option>
                                ))}
                            </select>
                            <select
                                aria-label={t('dataspace.views:filter.operator-of', { n })}
                                className={fieldClass}
                                value={row.op}
                                onChange={(event) => set(withOperator(row, event.target.value as FilterOp))}
                            >
                                {(field ? operatorsOf(field) : [row.op]).map((op) => (
                                    <option key={op} value={op}>
                                        {t(`dataspace.views:ops.${op}`)}
                                    </option>
                                ))}
                            </select>
                            {field && OP_VALUE_SHAPE[row.op] !== 'none' ? (
                                <ConditionValue
                                    row={row}
                                    field={field}
                                    users={users}
                                    label={t('dataspace.views:filter.value-of', { n })}
                                    onChange={set}
                                />
                            ) : (
                                <span />
                            )}
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={t('dataspace.views:filter.remove', { n })}
                                onClick={() =>
                                    update(
                                        match,
                                        rows.filter((r) => r !== row),
                                    )
                                }
                            >
                                <X />
                            </Button>
                        </li>
                    );
                })}
            </ul>
            {!!usable.length && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    onClick={() => update(match, [...rows, newCondition(usable[0]!)])}
                >
                    <Plus /> {t('dataspace.views:filter.add')}
                </Button>
            )}
        </div>
    );
}

/** The sort editor: fields in order, each ascending or descending. */
export function SortEditor({
    sort,
    fields,
    readOnly,
    onChange,
}: {
    sort: readonly QuerySort[] | undefined;
    fields: readonly FieldDisplay[];
    readOnly?: boolean;
    onChange: (sort: QuerySort[]) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    if (readOnly) {
        return <p className="text-sm text-muted-foreground">{t('dataspace.views:sort.newer')}</p>;
    }
    const sorts = sort ?? [];
    const usable = sortableFields(fields);
    const unused = usable.filter((f) => !sorts.some((s) => s.field === f.field));
    return (
        <div className="grid gap-2" data-slot="sort-editor">
            {!sorts.length && <p className="text-sm text-muted-foreground">{t('dataspace.views:sort.none')}</p>}
            <ul className="grid gap-2">
                {sorts.map((s, index) => {
                    const n = index + 1;
                    return (
                        <li
                            key={`${s.field}-${index}`}
                            className="flex flex-wrap items-center gap-1"
                            data-slot="sort-row"
                        >
                            <select
                                aria-label={t('dataspace.views:sort.field-of', { n })}
                                className={fieldClass}
                                value={s.field}
                                onChange={(event) =>
                                    onChange(withSort(sorts, index, { ...s, field: event.target.value }))
                                }
                            >
                                {!usable.some((f) => f.field === s.field) && <option value={s.field}>{s.field}</option>}
                                {usable
                                    .filter((f) => f.field === s.field || !sorts.some((o) => o.field === f.field))
                                    .map((f) => (
                                        <option key={f.field} value={f.field}>
                                            {f.label}
                                        </option>
                                    ))}
                            </select>
                            <select
                                aria-label={t('dataspace.views:sort.direction-of', { n })}
                                className={fieldClass}
                                value={s.dir}
                                onChange={(event) =>
                                    onChange(
                                        withSort(sorts, index, { ...s, dir: event.target.value as 'asc' | 'desc' }),
                                    )
                                }
                            >
                                <option value="asc">{t('dataspace.views:sort.asc')}</option>
                                <option value="desc">{t('dataspace.views:sort.desc')}</option>
                            </select>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={t('dataspace.views:sort.remove', { n })}
                                onClick={() => onChange(withSort(sorts, index, undefined))}
                            >
                                <X />
                            </Button>
                        </li>
                    );
                })}
            </ul>
            {!!unused.length && sorts.length < 5 && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    onClick={() => onChange([...sorts, { field: unused[0]!.field, dir: 'asc' }])}
                >
                    <Plus /> {t('dataspace.views:sort.add')}
                </Button>
            )}
        </div>
    );
}

/** The grouping editor: one field to group the rows by, a date by a period. */
export function GroupEditor({
    group,
    fields,
    readOnly,
    onChange,
}: {
    group: QueryGroup | undefined;
    fields: readonly FieldDisplay[];
    readOnly?: boolean;
    onChange: (group: QueryGroup | undefined) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    if (readOnly || (group && 'segment' in group)) {
        return <p className="text-sm text-muted-foreground">{t('dataspace.views:group.newer')}</p>;
    }
    const usable = groupableFields(fields);
    const field = group && 'field' in group ? fields.find((f) => f.field === group.field) : undefined;
    const bucket = group && 'field' in group && typeof group.bucket === 'string' ? group.bucket : undefined;
    const isDate = !!field && DATE_KINDS.includes(field.kind as never);
    return (
        <div className="grid gap-2" data-slot="group-editor">
            <label className="grid gap-1 text-sm">
                {t('dataspace.views:group.by')}
                <select
                    className={fieldClass}
                    value={group && 'field' in group ? group.field : ''}
                    onChange={(event) => {
                        const next = usable.find((f) => f.field === event.target.value);
                        onChange(
                            next
                                ? DATE_KINDS.includes(next.kind as never)
                                    ? { field: next.field, bucket: 'month' }
                                    : { field: next.field }
                                : undefined,
                        );
                    }}
                >
                    <option value="">{t('dataspace.views:group.none')}</option>
                    {usable.map((f) => (
                        <option key={f.field} value={f.field}>
                            {f.label}
                        </option>
                    ))}
                </select>
            </label>
            {isDate && (
                <label className="grid gap-1 text-sm">
                    {t('dataspace.views:group.period')}
                    <select
                        className={fieldClass}
                        value={bucket ?? ''}
                        onChange={(event) =>
                            onChange({
                                field: field.field,
                                ...(event.target.value
                                    ? { bucket: event.target.value as (typeof DATE_BUCKETS)[number] }
                                    : {}),
                            })
                        }
                    >
                        <option value="">{t('dataspace.views:group.exact')}</option>
                        {DATE_BUCKETS.map((b) => (
                            <option key={b} value={b}>
                                {t(`dataspace.views:units.${b}`)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
        </div>
    );
}

/** Which fields the table shows and in what order: a checkbox and Move up and down for each. */
export function FieldsEditor({
    entries,
    fields,
    onChange,
}: {
    /** Every field once, in view order (`fieldEntries`). */
    entries: readonly ViewField[];
    fields: readonly FieldDisplay[];
    onChange: (entries: ViewField[]) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    return (
        <ul
            className="grid max-h-80 gap-1 overflow-y-auto"
            data-slot="fields-editor"
            aria-label={t('dataspace.views:fields.label')}
        >
            {entries.map((entry, index) => {
                const label = labelOf(fields, entry.field);
                return (
                    <li key={entry.field} className="flex items-center gap-2 text-sm">
                        <label className="flex min-w-0 flex-1 items-center gap-2">
                            <input
                                type="checkbox"
                                checked={!entry.hidden}
                                onChange={(event) => onChange(withShown(entries, entry.field, event.target.checked))}
                            />
                            <span className="truncate">{label}</span>
                        </label>
                        {!entry.hidden && (
                            <label
                                className="flex items-center gap-1 text-xs text-muted-foreground"
                                title={t('dataspace.views:fields.priority')}
                            >
                                <input
                                    type="checkbox"
                                    data-part="priority"
                                    aria-label={t('dataspace.views:fields.priority-of', { label })}
                                    checked={typeof entry.priority === 'number'}
                                    onChange={(event) =>
                                        onChange(withPriority(entries, entry.field, event.target.checked))
                                    }
                                />
                                <span aria-hidden>
                                    {typeof entry.priority === 'number'
                                        ? t('dataspace.views:fields.priority-rank', { rank: entry.priority })
                                        : t('dataspace.views:fields.priority-short')}
                                </span>
                            </label>
                        )}
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={index === 0}
                            aria-label={t('dataspace.views:fields.up', { label })}
                            onClick={() => onChange(withMoved(entries, entry.field, -1))}
                        >
                            <ArrowUp />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={index === entries.length - 1}
                            aria-label={t('dataspace.views:fields.down', { label })}
                            onClick={() => onChange(withMoved(entries, entry.field, 1))}
                        >
                            <ArrowDown />
                        </Button>
                    </li>
                );
            })}
        </ul>
    );
}
