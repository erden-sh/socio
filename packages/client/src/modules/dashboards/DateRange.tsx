import { CalendarDays, Check, ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { daysText, useRangeWords } from '@socio/plugin-ui/blocks';
import { encodeWindow } from '@socio/shared/dashboards/params';
import { rangeDays, sameDates, type RangeParam } from '@socio/shared/dashboards/range';
import type { QueryWindow } from '@socio/shared/dataset-query/spec';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const last = (count: number): QueryWindow => ({ last_n: { count, unit: 'day' } });
/** The ranges offered: up to today, then finished ones. */
const RANGES: readonly (readonly QueryWindow[])[] = [
    [last(7), last(30), last(90), 'this_month', 'ytd', 'trailing_12_months'],
    ['previous_month', 'previous_year'],
];

/**
 * The dashboard's date range, over its blocks: the range chosen and its
 * days, by today in the dashboard's time zone. The common ranges apply at
 * once; two dates only with Apply, so half a choice never runs.
 */
export function DateRange({
    param,
    value,
    shown,
    timeZone,
    onChange,
}: {
    param: RangeParam;
    /** The range asked for. */
    value: QueryWindow;
    /** The range of the figures on the page, while the ones asked for load. */
    shown?: QueryWindow | undefined;
    /** Known once the dashboard ran. */
    timeZone?: string | undefined;
    onChange: (window: QueryWindow) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const { name, within } = useRangeWords();
    const [open, setOpen] = useState(false);
    const labelId = useId();
    const own = typeof value === 'object' && 'between' in value;
    const days = !own && timeZone ? rangeDays(value, timeZone) : undefined;
    // The author's default and the range in use are offered too, when they are neither's usual one.
    const known = RANGES.flat();
    const extra = [param.default, value].filter(
        (window, i, all) =>
            !(typeof window === 'object' && 'between' in window) &&
            !known.some((one) => sameDates(one, window)) &&
            all.findIndex((one) => sameDates(one, window)) === i,
    );
    const pick = (window: QueryWindow) => {
        setOpen(false);
        onChange(window);
    };
    return (
        <div className="dashboard-range" data-slot="dashboard-range">
            <span id={labelId} className="sr-only">
                {param.label}
            </span>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button
                        id={`${labelId}-button`}
                        variant="outline"
                        className="max-w-full justify-start"
                        aria-labelledby={`${labelId} ${labelId}-button`}
                    >
                        <CalendarDays />
                        <span className="truncate">{name(value)}</span>
                        {days && (
                            <span className="truncate font-normal text-muted-foreground">
                                {daysText(days.from, days.to)}
                            </span>
                        )}
                        <ChevronDown className="text-muted-foreground" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    align="start"
                    className="max-h-(--radix-popover-content-available-height) w-84 max-w-[calc(100vw-2rem)] overflow-y-auto p-0"
                    aria-labelledby={labelId}
                >
                    <div className="p-1">
                        {[...RANGES, ...(extra.length ? [extra] : [])].map((group) => (
                            <div key={encodeWindow(group[0]!)} className="grid border-b py-1 last:border-b-0">
                                {group.map((window) => {
                                    const current = sameDates(window, value);
                                    return (
                                        <Button
                                            key={encodeWindow(window)}
                                            variant="ghost"
                                            size="sm"
                                            aria-current={current || undefined}
                                            className="w-full justify-between px-2 font-normal has-[>svg]:px-2 aria-[current]:font-medium"
                                            onClick={() => pick(window)}
                                        >
                                            {name(window)}
                                            {current && <Check />}
                                        </Button>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                    <OwnDates start={own ? { from: value.between[0], to: value.between[1] } : days} onApply={pick} />
                </PopoverContent>
            </Popover>
            {shown && (
                <span className="text-xs text-muted-foreground" data-slot="dashboard-range-shown">
                    {t('dashboards:range.still', { dates: within(shown) })}
                </span>
            )}
        </div>
    );
}

/** Two dates of the person's own, from the ones in use. */
function OwnDates({
    start,
    onApply,
}: {
    start: { from: string; to: string } | undefined;
    onApply: (window: QueryWindow) => void;
}) {
    const { t } = useTranslation(['dashboards']);
    const [from, setFrom] = useState(start?.from ?? '');
    const [to, setTo] = useState(start?.to ?? '');
    const backwards = !!from && !!to && from > to;
    const errorId = useId();
    return (
        <form
            className="grid gap-2 border-t p-3"
            onSubmit={(event) => {
                event.preventDefault();
                if (from && to && !backwards) {
                    onApply({ between: [from, to] });
                }
            }}
        >
            <span className="text-xs font-medium text-muted-foreground">{t('dashboards:range.own')}</span>
            <div className="grid grid-cols-2 gap-2">
                {(
                    [
                        ['from', from, setFrom],
                        ['to', to, setTo],
                    ] as const
                ).map(([key, value, set]) => (
                    <label key={key} className="grid gap-1 text-xs">
                        {t(`dashboards:window.${key}`)}
                        <Input
                            type="date"
                            className="h-8"
                            value={value}
                            aria-invalid={backwards || undefined}
                            aria-describedby={backwards ? errorId : undefined}
                            onChange={(event) => set(event.target.value)}
                        />
                    </label>
                ))}
            </div>
            {backwards && (
                <p id={errorId} role="alert" className="text-xs text-destructive">
                    {t('dashboards:range.backwards')}
                </p>
            )}
            <Button type="submit" size="sm" disabled={!from || !to || backwards}>
                {t('dashboards:range.apply')}
            </Button>
        </form>
    );
}
