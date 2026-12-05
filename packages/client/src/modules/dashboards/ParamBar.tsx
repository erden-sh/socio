import { useTranslation } from '@socio/i18n/react';
import type { DashboardParam } from '@socio/shared/dashboards/definition';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';
import { NAMED_WINDOWS } from '@socio/shared/dataset-query/spec';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const segment =
    'h-7 shrink-0 rounded-md px-2.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-input/50';
/** A choice with this many options or fewer is a row of buttons; more is a menu. */
const SEGMENTS = 4;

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
            : (param.choices ?? NAMED_WINDOWS).map((name) => ({
                  value: name,
                  label: t(`dashboards:window.${name}`),
                  help: undefined,
              }));
    const current = typeof value === 'string' ? value : undefined;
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
    return (
        <Select value={current ?? ''} onValueChange={(next) => onChange(param.name, next)}>
            <SelectTrigger size="sm" aria-labelledby={labelId} className="w-52">
                <SelectValue placeholder={t('dashboards:window.custom')} />
            </SelectTrigger>
            <SelectContent>
                {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                        {option.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
