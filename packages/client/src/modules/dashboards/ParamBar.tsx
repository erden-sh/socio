import { useTranslation } from '@socio/i18n/react';
import type { DashboardParam } from '@socio/shared/dashboards/definition';
import { offeredWindows } from '@socio/shared/dashboards/params';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';
import { QUERY_SPEC_LIMITS, RELATIVE_UNITS } from '@socio/shared/dataset-query/spec';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const segment =
    'h-7 shrink-0 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-input/50';
/** A choice with this many options or fewer is a row of buttons; more is a menu. */
const SEGMENTS = 4;
/** The menu's entries for a window the person sets themself: two dates, or the last few units. */
const DATES = '~dates';
const LAST = '~last';
type RelativeUnit = (typeof RELATIVE_UNITS)[number];
type CustomWindow = { between: [string, string] } | { last_n: { count: number; unit: RelativeUnit } };

const isoDay = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** A window value the person set themself, when it is one. */
function customWindow(value: ParamValue | undefined): CustomWindow | undefined {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if ('between' in value || 'last_n' in value) {
            return value as CustomWindow;
        }
    }
    return undefined;
}

/**
 * The row of settings above a dashboard: each parameter as buttons (a
 * few choices), a menu (more, and windows), or two dates. The line under
 * a choice is its selected option's help.
 */
export function ParamBar({
    parameters,
    values,
    onChange,
}: {
    parameters: readonly DashboardParam[];
    values: ParamValues;
    onChange: (name: string, value: ParamValue) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    if (!parameters.length) {
        return null;
    }
    return (
        <div role="group" aria-label={t('dashboards:page.parameters')} className="dashboard-params">
            {parameters.map((param) => {
                const value = Object.hasOwn(values, param.name) ? values[param.name] : param.default;
                const labelId = `param-${param.name}`;
                return (
                    <div key={param.name} className="dashboard-param" data-param={param.name}>
                        <span id={labelId} className="text-xs text-muted-foreground">
                            {param.label}
                        </span>
                        <ParamControl param={param} value={value} labelId={labelId} onChange={onChange} />
                    </div>
                );
            })}
        </div>
    );
}

function ParamControl({
    param,
    value,
    labelId,
    onChange,
}: {
    param: DashboardParam;
    value: ParamValue | undefined;
    labelId: string;
    onChange: (name: string, value: ParamValue) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    if (param.kind === 'date_range') {
        const [from, to] = Array.isArray(value) ? value : param.default;
        return (
            <div className="flex items-center gap-2">
                <Input
                    type="date"
                    className="h-8 w-36"
                    aria-label={t('dashboards:window.from')}
                    value={from}
                    max={to}
                    onChange={(e) => e.target.value && onChange(param.name, [e.target.value, to])}
                />
                <Input
                    type="date"
                    className="h-8 w-36"
                    aria-label={t('dashboards:window.to')}
                    value={to}
                    min={from}
                    onChange={(e) => e.target.value && onChange(param.name, [from, e.target.value])}
                />
            </div>
        );
    }
    const options =
        param.kind === 'choice'
            ? param.choices.map((choice) => ({ value: choice.value, label: choice.label, help: choice.help }))
            : offeredWindows(param, value).map((name) => ({
                  value: name,
                  label: t(`dashboards:window.${name}`),
                  help: undefined,
              }));
    // Any window (no choices): the person may also set two dates, or the last few units.
    const anyWindow = param.kind === 'window' && !param.choices;
    const custom = anyWindow ? customWindow(value) : undefined;
    const current = typeof value === 'string' ? value : custom ? ('between' in custom ? DATES : LAST) : undefined;
    if (param.kind === 'choice' && options.length <= SEGMENTS) {
        const help = options.find((option) => option.value === current)?.help;
        return (
            <>
                <div
                    role="group"
                    aria-labelledby={labelId}
                    className="flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-lg border bg-muted/60 p-0.5 dark:bg-input/20"
                >
                    {options.map((option) => (
                        <button
                            key={option.value}
                            type="button"
                            // A data-slot keeps style.css's base button off it, which paints every option as the chosen one.
                            data-slot="dashboard-choice"
                            className={segment}
                            aria-pressed={option.value === current}
                            onClick={() => onChange(param.name, option.value)}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>
                {help && <span className="text-xs text-muted-foreground">{help}</span>}
            </>
        );
    }
    const pick = (next: string) => {
        if (next === DATES) {
            // The last 30 days, to adjust.
            const to = new Date();
            const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 29);
            onChange(param.name, { between: [isoDay(from), isoDay(to)] } as ParamValue);
        } else if (next === LAST) {
            onChange(param.name, { last_n: { count: 30, unit: 'day' } } as ParamValue);
        } else {
            onChange(param.name, next);
        }
    };
    const menu = (
        <Select value={current ?? ''} onValueChange={pick}>
            <SelectTrigger size="sm" aria-labelledby={labelId} className="w-52">
                <SelectValue placeholder={t('dashboards:window.custom')} />
            </SelectTrigger>
            <SelectContent>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        {option.label}
                    </SelectItem>
                ))}
                {anyWindow && <SelectItem value={DATES}>{t('dashboards:window.dates')}</SelectItem>}
                {anyWindow && <SelectItem value={LAST}>{t('dashboards:window.last')}</SelectItem>}
            </SelectContent>
        </Select>
    );
    if (custom && 'between' in custom) {
        const [from, to] = custom.between;
        return (
            <div className="flex flex-wrap items-center gap-2">
                {menu}
                <Input
                    type="date"
                    className="h-8 w-36"
                    aria-label={t('dashboards:window.from')}
                    value={from}
                    max={to}
                    onChange={(e) =>
                        e.target.value && onChange(param.name, { between: [e.target.value, to] } as ParamValue)
                    }
                />
                <Input
                    type="date"
                    className="h-8 w-36"
                    aria-label={t('dashboards:window.to')}
                    value={to}
                    min={from}
                    onChange={(e) =>
                        e.target.value && onChange(param.name, { between: [from, e.target.value] } as ParamValue)
                    }
                />
            </div>
        );
    }
    if (custom && 'last_n' in custom) {
        const { count, unit } = custom.last_n;
        return (
            <div className="flex flex-wrap items-center gap-2">
                {menu}
                <Input
                    type="number"
                    className="h-8 w-20"
                    aria-label={t('dashboards:window.count')}
                    min={1}
                    max={QUERY_SPEC_LIMITS.relativeCount}
                    step={1}
                    value={count}
                    onChange={(e) => {
                        const next = Number(e.target.value);
                        if (Number.isInteger(next) && next >= 1 && next <= QUERY_SPEC_LIMITS.relativeCount) {
                            onChange(param.name, { last_n: { count: next, unit } } as ParamValue);
                        }
                    }}
                />
                <Select
                    value={unit}
                    onValueChange={(next) =>
                        onChange(param.name, { last_n: { count, unit: next as RelativeUnit } } as ParamValue)
                    }
                >
                    <SelectTrigger size="sm" aria-label={t('dashboards:window.unit-label')} className="w-28">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {RELATIVE_UNITS.map((name) => (
                            <SelectItem key={name} value={name}>
                                {t(`dashboards:window.unit.${name}`)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        );
    }
    return menu;
}
