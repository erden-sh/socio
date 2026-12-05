import { relativeTimeFormat } from '@socio/shared/locale';

const relative = relativeTimeFormat({ numeric: 'auto' });

/** How long ago, in the reader's words: "now", "12 minutes ago", "yesterday". */
export function ago(at: number, now = Date.now()) {
    const seconds = Math.round((at - now) / 1000);
    if (Math.abs(seconds) < 60) {
        return relative.format(0, 'second');
    }
    const minutes = Math.round(seconds / 60);
    if (Math.abs(minutes) < 60) {
        return relative.format(minutes, 'minute');
    }
    const hours = Math.round(minutes / 60);
    return Math.abs(hours) < 24 ? relative.format(hours, 'hour') : relative.format(Math.round(hours / 24), 'day');
}
