// Types for i18n-types.mjs.
export const TYPES_FILE: string;
export const LOCALES_DIR: string;
export function typesOf(english: Record<string, unknown>): string;
export function readEnglish(localesDir?: string): Record<string, unknown>;
export function writeIfChanged(file: string, text: string): boolean;
export function writeTypes(options?: { localesDir?: string; typesFile?: string }): boolean;
