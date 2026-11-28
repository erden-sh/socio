import type { CellValue } from '@socio/shared/data-types';
import { dateTimeFormat } from '@socio/shared/locale';

/**
 * 1.2 MB, 340 KB, 12 B, in English: other modules' (the data space's own
 * pages format sizes in their strings, `{{size, bytes}}`).
 */
export function formatBytes(bytes: number) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${Math.round(bytes / 102.4) / 10} KB`;
    }
    if (bytes < 1024 ** 3) {
        return `${Math.round(bytes / 104857.6) / 10} MB`;
    }
    return `${Math.round(bytes / 107374182.4) / 10} GB`;
}

/** A cell as a page's dataset view shows it (views/DatasetViewDisplay). */
export function formatCell(value: CellValue) {
    if (value === null) {
        return '';
    }
    if (typeof value === 'object') {
        return `BLOB (${Math.floor((value.$blob.length * 3) / 4)} bytes)`;
    }
    return String(value);
}

const time = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });

/** A time in the app's locale (it follows a language change), in the reader's zone. */
export const formatTime = (at: number) => time.format(at);

/** Native selects; `data-slot` keeps the legacy element styles off them. */
export const fieldClass = 'h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs dark:bg-input/30';
