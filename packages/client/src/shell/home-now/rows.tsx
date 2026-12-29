import type { LucideIcon } from 'lucide-react';

import { dateTimeFormat, relativeTimeFormat } from '@socio/shared/locale';

import { toneTile } from '../tones';

import { cn } from '@/lib/utils';

/** "5 minutes ago", "2 days ago". */
export function ago(at: number, now = Date.now()) {
    const minutes = Math.round((at - now) / 60_000);
    const [value, unit]: [number, Intl.RelativeTimeFormatUnit] =
        Math.abs(minutes) < 60
            ? [minutes, 'minute']
            : Math.abs(minutes) < 60 * 24
              ? [Math.round(minutes / 60), 'hour']
              : [Math.round(minutes / 1440), 'day'];
    return relativeTimeFormat({ numeric: 'auto', style: 'short' }).format(value, unit);
}

/** A next run: "Tue 9:00 AM", or with the date when it is a week or more away. */
export function when(at: number, now = Date.now()) {
    const far = at - now >= 7 * 86_400_000;
    return dateTimeFormat({
        ...(far ? { month: 'short', day: 'numeric' } : { weekday: 'short' }),
        hour: 'numeric',
        minute: '2-digit',
    }).format(at);
}

export function IconTile({ icon: Icon, tone }: { icon: LucideIcon; tone: keyof typeof toneTile }) {
    return (
        <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', toneTile[tone])}>
            <Icon className="size-4" />
        </span>
    );
}
