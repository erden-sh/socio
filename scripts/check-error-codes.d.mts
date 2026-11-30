import type { API } from 'typescript/sync';

export const ROOTS: readonly string[];
export const BASELINE: string;

/** The change's or main's baseline: uncoded error answers by file. */
export interface ErrorCodeBaseline {
    files: Record<string, number>;
}
export type Reference =
    | { baseline: ErrorCodeBaseline; from: string; skip?: undefined }
    | { skip: string; baseline?: undefined; from?: undefined };

export function uncodedAnswers(api: API, path: string, text: string): number[];
export function scan(root: string): Map<string, number[]>;
export function countsOf(found: Map<string, number[]>): Record<string, number>;
export function parseBaseline(text: string, where: string): ErrorCodeBaseline;
export function totalOf(baseline: ErrorCodeBaseline): number;
export function formatBaseline(counts: Record<string, number>): string;
export function baselineProblems(found: Map<string, number[]>, baseline: ErrorCodeBaseline): string[];
export function historyProblems(baseline: ErrorCodeBaseline, reference: ErrorCodeBaseline): string[];
export function referenceBaseline(root: string): Reference;
export function readBaseline(root: string): ErrorCodeBaseline;
